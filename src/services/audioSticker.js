/**
 * Figurinha com áudio (#sticker-audio) para o DeadBoT (Baileys).
 *
 * No Takeshi v9 (zapo) o envio usa `$unknowns` do protobuf. O Baileys não
 * preserva campos desconhecidos no encode, então aqui os dois campos novos
 * são acrescentados "na mão" ao final do encode do protobuf:
 *
 *  - StickerMessage, campo 26  -> AudioMessage (o áudio da figurinha)
 *  - Message,        campo 134 -> FutureProofMessage { message: { stickerMessage } }
 *
 * O patch só age em objetos marcados com `__rawFields`; qualquer outra
 * mensagem do bot é codificada exatamente como antes.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import * as Baileys from "baileys";
import { TEMP_DIR } from "../config.js";
import { AudioStickerUploadTooLargeError } from "../errors/index.js";
import { getRandomName, removeFileIfExists } from "../utils/index.js";
import { errorLog } from "../utils/logger.js";

const runFile = promisify(execFile);

const { proto, generateWAMessageContent } = Baileys;

const RAW_KEY = "__rawFields";
const PATCHED_FLAG = Symbol.for("deadbot.audioSticker.patched");

const STICKER_AUDIO_FIELD = 26;
const FUTURE_PROOF_FIELD = 134;

// O áudio é sempre OGG/Opus (createVoiceBuffer) e o mimetype declarado precisa
// ser o do OGG. Testado no WhatsApp: com "audio/mp4" a figurinha chega, mas o
// som não toca ("Não foi possível reproduzir o som da figurinha").
// Para testar outro valor sem editar o código:
//   AUDIO_STICKER_MIMETYPE="..." npm start
const AUDIO_MIMETYPE =
  process.env.AUDIO_STICKER_MIMETYPE || "audio/ogg; codecs=opus";

// Diagnóstico: DEBUG_AUDIO_STICKER=1 npm start
const DEBUG = process.env.DEBUG_AUDIO_STICKER === "1";

// Erros de upload que indicam tamanho acima do limite (HTTP 413).
const TOO_LARGE_PATTERN = /413|too large|payload/i;

function wrapEncode(Type) {
  const original = Type.encode;

  if (original[PATCHED_FLAG]) {
    return;
  }

  const patched = function encode(message, writer) {
    const result = original.call(this, message, writer);
    const rawFields = message?.[RAW_KEY];

    if (rawFields?.length) {
      for (const { field, bytes } of rawFields) {
        result.uint32((field << 3) | 2).bytes(bytes);
      }
    }

    return result;
  };

  patched[PATCHED_FLAG] = true;
  Type.encode = patched;
}

function installEncodePatch() {
  wrapEncode(proto.Message);
  wrapEncode(proto.Message.StickerMessage);
}

/**
 * Converte qualquer áudio/vídeo (buffer) em voz Opus/OGG mono.
 * Lança erro se a fonte não tiver faixa de áudio.
 *
 * @param {Buffer} source
 * @param {number} [maxSeconds] corta o áudio nesse tempo
 * @param {number} [bitrateKbps] bitrate do opus (padrão 48)
 * @returns {Promise<Buffer>}
 */
export async function createVoiceBuffer(source, maxSeconds, bitrateKbps = 48) {
  fs.mkdirSync(TEMP_DIR, { recursive: true });

  const inputPath = path.resolve(TEMP_DIR, getRandomName("bin"));
  const outputPath = path.resolve(TEMP_DIR, getRandomName("ogg"));

  try {
    await fs.promises.writeFile(inputPath, source);

    await runFile(
      "ffmpeg",
      [
        "-i",
        inputPath,
        "-vn",
        ...(maxSeconds ? ["-t", String(maxSeconds)] : []),
        "-c:a",
        "libopus",
        "-f",
        "ogg",
        "-b:a",
        `${bitrateKbps}k`,
        "-ac",
        "1",
        "-y",
        outputPath,
      ],
      { windowsHide: true, timeout: 60_000 },
    );

    return await fs.promises.readFile(outputPath);
  } finally {
    removeFileIfExists(inputPath);
    removeFileIfExists(outputPath);
  }
}

/**
 * Diz se o arquivo de mídia tem faixa de áudio.
 *
 * @param {string} filePath
 * @returns {Promise<boolean>}
 */
export async function hasAudioStream(filePath) {
  const { stdout } = await runFile(
    "ffprobe",
    [
      "-v",
      "error",
      "-select_streams",
      "a:0",
      "-show_entries",
      "stream=index",
      "-of",
      "csv=p=0",
      filePath,
    ],
    { timeout: 5000, windowsHide: true },
  );

  return stdout.trim().length > 0;
}

/**
 * Estima o tamanho final (bytes) da figurinha animada de um vídeo num perfil,
 * codificando só um trecho do meio (até 4s) e extrapolando para a duração toda.
 *
 * @param {string} videoPath
 * @param {number} totalSeconds duração do vídeo
 * @param {{ fps: number, size: number, quality: number }} profile
 * @returns {Promise<number>}
 */
export async function estimateAnimatedStickerBytes(
  videoPath,
  totalSeconds,
  { fps, size, quality },
) {
  fs.mkdirSync(TEMP_DIR, { recursive: true });

  const outputPath = path.resolve(TEMP_DIR, getRandomName("webp"));
  const sampleSeconds = Math.min(4, totalSeconds);
  const start = Math.max(0, (totalSeconds - sampleSeconds) / 2);

  try {
    await runFile(
      "ffmpeg",
      [
        "-ss",
        String(start),
        "-t",
        String(sampleSeconds),
        "-i",
        videoPath,
        "-vf",
        `scale=${size}:${size},fps=${fps}`,
        "-c:v",
        "libwebp",
        "-loop",
        "0",
        "-quality",
        String(quality),
        "-compression_level",
        "6",
        "-method",
        "6",
        "-preset",
        "picture",
        "-an",
        "-f",
        "webp",
        "-y",
        outputPath,
      ],
      { windowsHide: true, timeout: 60_000 },
    );

    const { size: bytes } = await fs.promises.stat(outputPath);

    return (bytes / sampleSeconds) * totalSeconds;
  } finally {
    removeFileIfExists(outputPath);
  }
}

const WAVEFORM_SAMPLES = 64;

/**
 * Gera o waveform (64 barras de 0 a 100) que o WhatsApp mostra nas mensagens
 * de voz. O Baileys só calcula isso se o pacote opcional `audio-decode`
 * estiver instalado; aqui é feito com o ffmpeg. Se falhar, devolve undefined.
 *
 * @param {Buffer} audio
 * @returns {Promise<Uint8Array | undefined>}
 */
export async function createWaveform(audio) {
  fs.mkdirSync(TEMP_DIR, { recursive: true });

  const inputPath = path.resolve(TEMP_DIR, getRandomName("bin"));
  const outputPath = path.resolve(TEMP_DIR, getRandomName("raw"));

  try {
    await fs.promises.writeFile(inputPath, audio);

    await runFile(
      "ffmpeg",
      ["-i", inputPath, "-vn", "-f", "s16le", "-ac", "1", "-ar", "8000", "-y", outputPath],
      { windowsHide: true, timeout: 30_000 },
    );

    const raw = await fs.promises.readFile(outputPath);
    const total = raw.length >> 1;
    const blockSize = Math.floor(total / WAVEFORM_SAMPLES);

    if (blockSize < 1) {
      return undefined;
    }

    const averages = [];

    for (let i = 0; i < WAVEFORM_SAMPLES; i++) {
      let sum = 0;

      for (let j = 0; j < blockSize; j++) {
        sum += Math.abs(raw.readInt16LE((i * blockSize + j) * 2)) / 32768;
      }

      averages.push(sum / blockSize);
    }

    const max = Math.max(...averages);

    if (!max) {
      return undefined;
    }

    return Uint8Array.from(averages, (value) => Math.floor((100 * value) / max));
  } catch {
    return undefined;
  } finally {
    removeFileIfExists(inputPath);
    removeFileIfExists(outputPath);
  }
}

async function generateMedia(content, options, type) {
  try {
    return await generateWAMessageContent(content, options);
  } catch (error) {
    if (TOO_LARGE_PATTERN.test(error?.message ?? "")) {
      throw new AudioStickerUploadTooLargeError(type);
    }
    throw error;
  }
}

/**
 * Envia uma figurinha com áudio.
 *
 * Lança AudioStickerUploadTooLargeError (com `media` = "sticker" ou "ptt")
 * quando o upload é recusado por tamanho, para o chamador tentar de novo
 * com uma versão menor.
 *
 * @param {object} socket socket do Baileys
 * @param {string} jid
 * @param {string | Buffer} sticker caminho do .webp ou buffer
 * @param {Buffer} audio áudio já convertido (createVoiceBuffer)
 * @param {object} [options] usado só para diagnóstico (#sticker-audio-debug)
 * @param {string} [options.mimetype] mimetype declarado do áudio
 * @param {boolean} [options.ptt] marca o áudio como mensagem de voz
 * @param {boolean} [options.waveform] preenche o waveform
 * @param {boolean} [options.seconds] mantém o campo `seconds` do áudio
 * @param {boolean} [options.wrapper] inclui o wrapper (campo 134)
 */
export async function sendAudioSticker(socket, jid, sticker, audio, options = {}) {
  const {
    mimetype = AUDIO_MIMETYPE,
    ptt = true,
    waveform = true,
    seconds = true,
    wrapper = true,
  } = options;

  installEncodePatch();

  const upload = socket.waUploadToServer;

  const stickerBuffer =
    typeof sticker === "string" ? await fs.promises.readFile(sticker) : sticker;

  // O áudio sobe primeiro: se for o recusado, a figurinha nem é enviada.
  const { audioMessage } = await generateMedia(
    { audio, ptt, mimetype },
    { upload },
    "ptt",
  );

  const { stickerMessage } = await generateMedia(
    { sticker: stickerBuffer },
    { upload },
    "sticker",
  );

  if (!stickerMessage || !audioMessage) {
    throw new Error("Falha ao preparar a mídia da figurinha com áudio.");
  }

  if (!seconds) {
    audioMessage.seconds = undefined;
  }

  if (!waveform) {
    audioMessage.waveform = undefined;
  } else if (!audioMessage.waveform?.length) {
    // Mensagem de voz sem waveform é o que o Baileys gera sem o `audio-decode`.
    const generated = await createWaveform(audio);

    if (generated) {
      audioMessage.waveform = generated;
    }
  }

  if (DEBUG) {
    errorLog(
      `[AUDIO-STICKER] ${JSON.stringify({
        audioMimetype: audioMessage.mimetype,
        audioSeconds: audioMessage.seconds,
        audioBytes: Number(audioMessage.fileLength),
        ptt: audioMessage.ptt,
        waveform: audioMessage.waveform?.length ?? 0,
        stickerMimetype: stickerMessage.mimetype,
        stickerBytes: Number(stickerMessage.fileLength),
      })}`
    );
  }

  stickerMessage.contextInfo = undefined;

  const encodedAudio = proto.Message.AudioMessage.encode(audioMessage).finish();

  // 1) campo 26 dentro do stickerMessage
  stickerMessage[RAW_KEY] = [{ field: STICKER_AUDIO_FIELD, bytes: encodedAudio }];

  // 2) campo 134 no Message (wrapper com a mesma figurinha, já com o áudio)
  const message = { stickerMessage };

  if (wrapper) {
    const wrapperBytes = proto.Message.FutureProofMessage.encode({
      message: { stickerMessage },
    }).finish();

    message[RAW_KEY] = [{ field: FUTURE_PROOF_FIELD, bytes: wrapperBytes }];
  }

  const generateId = Baileys.generateMessageIDV2 ?? Baileys.generateMessageID;
  const messageId = generateId(socket.user?.id);

  await socket.relayMessage(jid, message, { messageId });

  return messageId;
}
