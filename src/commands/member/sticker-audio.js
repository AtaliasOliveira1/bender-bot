/**
 * #stickeraudio — figurinha com áudio.
 * Portado do Takeshi Bot v9 (zapo) para o DeadBoT (Baileys).
 *
 * Modos:
 *  1) imagem com legenda #stickeraudio, respondendo a um áudio
 *  2) vídeo (anexado ou respondido) com som, de qualquer duração até o limite
 *     MAX_VIDEO_SECONDS; a figurinha tem a duração do vídeo e a melhor
 *     qualidade que cabe no limite de tamanho
 *  3) #stickeraudio <música ou link do YouTube>, respondendo a uma figurinha
 *     ou enviando uma imagem com o comando na legenda
 *
 * Se o upload for recusado por tamanho, tenta de novo com uma figurinha
 * animada menor ou com o áudio mais comprimido.
 */
import { readFile, stat } from "node:fs/promises";
import { BOT_EMOJI, BOT_NAME, PREFIX } from "../../config.js";
import {
  AudioStickerUploadTooLargeError,
  InvalidParameterError,
  WarningError,
} from "../../errors/index.js";
import {
  createVoiceBuffer,
  estimateAnimatedStickerBytes,
  hasAudioStream,
  sendAudioSticker,
} from "../../services/audioSticker.js";
import { download, play } from "../../services/spider-x-api.js";
import {
  processAnimatedGifToSticker,
  processAnimatedSticker,
  processStaticSticker,
} from "../../services/sticker.js";
import {
  getRandomName,
  getUserName,
  removeFileIfExists,
} from "../../utils/index.js";
import { errorLog } from "../../utils/logger.js";
import {
  getStickerAuthor,
  addPendingStickerAuthorRegistration,
} from "../../utils/database.js";
import stickerCommand from "./sticker.js";

// Limite de segurança (CPU do bot e tamanho da figurinha animada).
const MAX_VIDEO_SECONDS = 28;
const MAX_MUSIC_SECONDS = 30;
// Tamanho máximo da figurinha animada (limite do WhatsApp ~1 MB). Para testar
// outro valor sem editar o código:  AUDIO_STICKER_MAX_BYTES=499000 npm start
const ANIMATED_STICKER_MAX_BYTES =
  Number(process.env.AUDIO_STICKER_MAX_BYTES) || 990_000;
const ANIMATED_STICKER_RETRY_MAX_BYTES = Math.min(
  ANIMATED_STICKER_MAX_BYTES,
  499_000,
);
const COMPRESSED_AUDIO_KBPS = 24;

// Perfis de encode da figurinha animada, do mais pesado (melhor qualidade)
// para o mais leve. O comando mede um trecho do vídeo e escolhe o melhor
// perfil que cabe no limite de tamanho (veja pickProfileIndex).
const STICKER_PROFILES = [
  { fps: 15, size: 350, quality: 30 },
  { fps: 10, size: 350, quality: 30 },
  { fps: 10, size: 350, quality: 8 },
  { fps: 8, size: 320, quality: 20 },
  { fps: 8, size: 256, quality: 30 },
  { fps: 5, size: 320, quality: 30 },
  { fps: 5, size: 256, quality: 40 },
  { fps: 5, size: 256, quality: 25 },
  { fps: 5, size: 256, quality: 8 },
  { fps: 3, size: 200, quality: 8 },
  { fps: 2, size: 160, quality: 8 },
  { fps: 1, size: 128, quality: 8 },
];

// Margem de segurança: o trecho medido pode não representar o vídeo todo.
const ESTIMATE_SAFETY = 0.9;

/**
 * Busca binária pelo perfil mais pesado cujo tamanho estimado cabe no limite.
 * O último perfil é assumido como sempre cabendo.
 */
async function pickProfileIndex(videoPath, seconds) {
  let low = 0;
  let high = STICKER_PROFILES.length - 1;

  while (low < high) {
    const mid = (low + high) >> 1;

    const estimate = await estimateAnimatedStickerBytes(
      videoPath,
      seconds,
      STICKER_PROFILES[mid],
    ).catch(() => Number.POSITIVE_INFINITY);

    if (estimate <= ANIMATED_STICKER_MAX_BYTES * ESTIMATE_SAFETY) {
      high = mid;
    } else {
      low = mid + 1;
    }
  }

  return low;
}

/** Extrai o id do vídeo de links do YouTube; undefined se o link não for válido. */
function getYoutubeVideoId(search) {
  const url = URL.parse(search);

  if (!url || !/^https?:$/.test(url.protocol)) {
    return undefined;
  }

  let videoId;

  if (/^(www\.)?youtu\.be$/.test(url.hostname)) {
    videoId = url.pathname.match(/^\/([\w-]{11})\/?$/)?.[1];
  } else if (/(^|\.)youtube\.com$/.test(url.hostname)) {
    videoId =
      url.pathname === "/watch"
        ? url.searchParams.get("v")
        : url.pathname.match(/^\/(?:shorts|embed|live|v)\/([\w-]{11})\/?$/)?.[1];
  }

  return videoId && /^[\w-]{11}$/.test(videoId) ? videoId : undefined;
}

export default {
  name: "sticker-audio",
  description: "Envia uma figurinha com áudio.",
  commands: ["sa", "audiosticker"],
  usage: `Envie uma imagem com a legenda ${PREFIX}stickeraudio Evidências ou ${PREFIX}stickeraudio https://youtu.be/mW8o_WDL91o. Os mesmos comandos funcionam ao responder a uma figurinha.
Use só ${PREFIX}stickeraudio na legenda se a imagem responder a um áudio. Também dá para enviar ou responder a um vídeo com som (até ${MAX_VIDEO_SECONDS} segundos).`,
  /**
   * @param {CommandHandleProps} params
   */
  handle: async (params) => {
    const {
      socket,
      remoteJid,
      webMessage,
      userLid,
      fullArgs,
      downloadAudio,
      downloadImage,
      downloadSticker,
      downloadVideo,
      sendWaitReact,
      sendSuccessReact,
      sendReply,
      isGroup,
      getGroupName,
    } = params;

    const userId = userLid.replace(/:[0-9][0-9]|:[0-9]/g, "");
    const existingAuthor = getStickerAuthor(userId);

    if (!existingAuthor) {
      await sendReply(
        `Opa! É sua primeira vez criando figurinha por aqui. Como você quer assinar suas figurinhas? Responda com 1 para usar seu nome do WhatsApp ou digite o nome/apelido que quer usar como autor:`
      );

      addPendingStickerAuthorRegistration(userId, remoteJid);

      return;
    }

    const search = (fullArgs || "").trim();
    const image = webMessage.message?.imageMessage;

    if (image?.viewOnce) {
      throw new InvalidParameterError("Envie uma imagem sem visualização única.");
    }

    // Busca nome do grupo se disponível
    let groupName = "";
    if (isGroup && typeof getGroupName === "function") {
      try {
        groupName = (await getGroupName()) || "";
      } catch (_) {
        groupName = "";
      }
    }

    const username = getUserName(webMessage, userLid);

    const getMetadata = () => ({
      username: isGroup && groupName
        ? `⚙️ Criada por: ${username}\n🪀 Grupo: ${groupName}\n💚 By`
        : `⚙️ Criada por: ${username}\n💚 By`,
      botName: BOT_NAME,
    });

    /**
     * Envia a figurinha e, se o upload for recusado por tamanho, tenta de
     * novo: figurinha menor (nextSticker) e/ou áudio mais comprimido.
     */
    const sendSticker = async (sticker, audio, nextSticker) => {
      let compressedAudio = false;

      for (;;) {
        try {
          await sendAudioSticker(socket, remoteJid, sticker, audio);
          return;
        } catch (error) {
          if (!(error instanceof AudioStickerUploadTooLargeError)) {
            throw error;
          }

          if (error.media === "sticker" && nextSticker) {
            sticker = await nextSticker(ANIMATED_STICKER_RETRY_MAX_BYTES);
          } else if (error.media === "ptt" && !compressedAudio) {
            audio = await createVoiceBuffer(audio, undefined, COMPRESSED_AUDIO_KBPS);
            compressedAudio = true;
          } else {
            throw error;
          }
        }
      }
    };

    // ── Modo 1: imagem (legenda) respondendo a um áudio ─────────────────
    if (!search && image) {
      const quotedAudioSource = image.contextInfo?.quotedMessage;
      const audio = quotedAudioSource?.audioMessage;

      if (!audio || audio.viewOnce) {
        throw new InvalidParameterError(
          "Responda a um áudio com a imagem e o comando na legenda.",
        );
      }

      await sendWaitReact();

      let imagePath;
      let audioPath;
      let stickerPath;

      try {
        imagePath = await downloadImage(webMessage, getRandomName());
        stickerPath = await processStaticSticker(imagePath, getMetadata());

        audioPath = await downloadAudio(
          { ...webMessage, message: quotedAudioSource },
          getRandomName(),
        );

        if (!imagePath || !audioPath) {
          throw new WarningError(
            "Não consegui baixar a imagem ou o áudio. Tente novamente.",
          );
        }

        const voice = await createVoiceBuffer(await readFile(audioPath));

        await sendSticker(stickerPath, voice);
      } finally {
        removeFileIfExists(imagePath);
        removeFileIfExists(audioPath);
        removeFileIfExists(stickerPath);
      }

      await sendSuccessReact();
      return;
    }

    // ── Modo 2: vídeo anexado ou respondido ─────────────────────────────
    const quoted =
      webMessage.message?.extendedTextMessage?.contextInfo?.quotedMessage;
    const video = webMessage.message?.videoMessage || quoted?.videoMessage;

    if (!search && video) {
      if (video.viewOnce) {
        throw new InvalidParameterError("Envie um vídeo sem visualização única.");
      }

      if (!video.seconds || video.seconds > MAX_VIDEO_SECONDS) {
        throw new InvalidParameterError(
          `Envie um vídeo de até ${MAX_VIDEO_SECONDS} segundos.`,
        );
      }

      await sendWaitReact();

      let videoPath;
      const stickerPaths = [];

      try {
        videoPath = await downloadVideo(webMessage, getRandomName());

        if (!videoPath) {
          throw new WarningError("Não consegui baixar o vídeo. Tente novamente.");
        }

        let audioBuffer;

        try {
          audioBuffer = await createVoiceBuffer(await readFile(videoPath));
        } catch {
          // Vídeo mudo: vira figurinha animada comum.
          if ((await hasAudioStream(videoPath).catch(() => undefined)) === false) {
            return await stickerCommand.handle({
              ...params,
              isImage: false,
              isVideo: true,
              sendWaitReact: async () => {},
              downloadVideo: async () => videoPath,
            });
          }

          throw new WarningError(
            "Não consegui extrair o áudio do vídeo. Verifique se ele tem som.",
          );
        }

        const metadata = getMetadata();

        let profileIndex = await pickProfileIndex(videoPath, video.seconds);

        const encodeSticker = async (profile) => {
          const stickerPath = await processAnimatedGifToSticker(
            videoPath,
            metadata,
            profile,
          );
          stickerPaths.push(stickerPath);
          return stickerPath;
        };

        const nextSticker = async (maxBytes) => {
          while (++profileIndex < STICKER_PROFILES.length) {
            const candidate = await encodeSticker(STICKER_PROFILES[profileIndex]);

            if ((await stat(candidate)).size <= maxBytes) {
              return candidate;
            }
          }

          throw new AudioStickerUploadTooLargeError("sticker");
        };

        let stickerPath = await encodeSticker(STICKER_PROFILES[profileIndex]);

        if ((await stat(stickerPath)).size > ANIMATED_STICKER_MAX_BYTES) {
          stickerPath = await nextSticker(ANIMATED_STICKER_MAX_BYTES);
        }

        if (process.env.DEBUG_AUDIO_STICKER === "1") {
          errorLog(
            `[AUDIO-STICKER] perfil ${JSON.stringify({
              profile: STICKER_PROFILES[profileIndex],
              limitBytes: ANIMATED_STICKER_MAX_BYTES,
              stickerBytes: (await stat(stickerPath)).size,
              audioBytes: audioBuffer.length,
            })}`
          );
        }

        await sendSticker(stickerPath, audioBuffer, nextSticker);
      } finally {
        removeFileIfExists(videoPath);

        for (const stickerPath of stickerPaths) {
          removeFileIfExists(stickerPath);
        }
      }

      await sendSuccessReact();
      return;
    }

    // ── Modo 3: música (nome ou link do YouTube) + figurinha/imagem ─────
    if (!search) {
      throw new InvalidParameterError(
        "Envie uma imagem respondendo a um áudio ou envie/responda a um vídeo com som.",
      );
    }

    const quotedSticker = quoted?.stickerMessage;

    if (!quotedSticker && !image) {
      throw new InvalidParameterError(
        "Responda a uma figurinha ou envie uma imagem com o comando na legenda para usar a música.",
      );
    }

    let videoId;

    if (/https?:\/\//i.test(search)) {
      videoId = getYoutubeVideoId(search);

      if (!videoId) {
        throw new InvalidParameterError("Informe um link válido do YouTube.");
      }
    }

    await sendWaitReact();

    const data = videoId
      ? await download("yt-mp3", `https://www.youtube.com/watch?v=${videoId}`)
      : await play("audio", search);

    if (!data?.url) {
      throw new WarningError("Nenhum resultado encontrado!");
    }

    const response = await fetch(data.url, {
      signal: AbortSignal.timeout(60_000),
    });

    if (!response.ok) {
      throw new WarningError("Não consegui baixar o áudio dessa música.");
    }

    const source = Buffer.from(await response.arrayBuffer());

    let imagePath;
    let stickerPath;
    let quotedStickerPath;
    let sticker;
    let nextSticker;

    try {
      const metadata = getMetadata();

      if (image) {
        imagePath = await downloadImage(webMessage, getRandomName());
        stickerPath = await processStaticSticker(imagePath, metadata);
        sticker = stickerPath;
      } else {
        // Reaproveita a figurinha respondida: baixa o .webp e troca pack/autor.
        quotedStickerPath = await downloadSticker(webMessage, getRandomName());

        if (!quotedStickerPath) {
          throw new WarningError(
            "Não consegui baixar a figurinha respondida. Tente novamente.",
          );
        }

        sticker = quotedStickerPath;

        try {
          // Só grava o EXIF, sem recodificar: serve para figurinha estática e animada.
          stickerPath = await processAnimatedSticker(quotedStickerPath, metadata);
          sticker = stickerPath;

          // Se o upload recusar por tamanho, tenta a original (uma única vez).
          let usedOriginal = false;
          nextSticker = async () => {
            if (usedOriginal) {
              throw new AudioStickerUploadTooLargeError("sticker");
            }

            usedOriginal = true;
            return quotedStickerPath;
          };
        } catch {
          // Não deu para renomear: segue com a figurinha original.
        }
      }

      const audioBuffer = await createVoiceBuffer(source, MAX_MUSIC_SECONDS);

      await sendSticker(sticker, audioBuffer, nextSticker);
    } finally {
      removeFileIfExists(imagePath);
      removeFileIfExists(stickerPath);
      removeFileIfExists(quotedStickerPath);
    }

    await sendSuccessReact();
  },
};
