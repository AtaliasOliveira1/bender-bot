/**
 * Serviços para processar figurinhas (stickers) no ffmpeg.
 *
 * @author MRX
 */
import { exec } from "child_process";
import webp from "node-webpmux";
import fs from "node:fs";
import path from "node:path";
import { BOT_EMOJI, BOT_NAME, TEMP_DIR } from "../config.js";
import { getRandomName, getRandomNumber, getUserName } from "../utils/index.js";
import { errorLog } from "../utils/logger.js";

// Garante que a pasta temporária existe antes de qualquer operação de escrita.
function ensureTempDir() {
  if (!fs.existsSync(TEMP_DIR)) {
    fs.mkdirSync(TEMP_DIR, { recursive: true });
  }
}

/**
 * Mede a duração REAL de um vídeo decodificando-o com ffmpeg, em vez de
 * confiar na metadata do container (que pode vir incorreta em vídeos
 * baixados de redes sociais como Twitter/X, Instagram, TikTok etc.).
 *
 * O ffmpeg decodifica o arquivo até o fim e imprime o tempo decodificado
 * real (baseado nos frames de fato) na última linha de progresso — o mesmo
 * valor que o player do WhatsApp mostra ao tocar o vídeo.
 *
 * @param {string} filePath
 * @returns {Promise<number|null>} duração em segundos (arredondada) ou null se não foi possível medir
 */
function getActualVideoDuration(filePath) {
  return new Promise((resolve) => {
    const cmd = `ffmpeg -i "${filePath}" -f null - 2>&1`;

    exec(cmd, { maxBuffer: 1024 * 1024 * 10 }, (error, stdout, stderr) => {
      const output = `${stdout || ""}${stderr || ""}${error?.message || ""}`;

      const matches = [
        ...output.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g),
      ];

      if (!matches.length) {
        resolve(null);
        return;
      }

      const [, h, m, s] = matches[matches.length - 1];
      const totalSeconds = Number(h) * 3600 + Number(m) * 60 + Number(s);

      resolve(Number.isFinite(totalSeconds) ? Math.round(totalSeconds) : null);
    });
  });
}

export async function addStickerMetadata(media, metadata) {
  const tmpFileIn = getRandomName("webp");
  const tmpFileOut = getRandomName("webp");

  await fs.promises.writeFile(tmpFileIn, media);

  const img = new webp.Image();

  const json = {
    "sticker-pack-id": `${getRandomNumber(10_000, 99_999)}`,
    "sticker-pack-name": metadata.username,
    "sticker-pack-publisher": metadata.botName,
    emojis: metadata.categories ? metadata.categories : [""],
  };

  const exifAttr = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57,
    0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00,
  ]);

  const jsonBuff = Buffer.from(JSON.stringify(json), "utf-8");
  const exif = Buffer.concat([exifAttr, jsonBuff]);
  exif.writeUIntLE(jsonBuff.length, 14, 4);

  try {
    await img.load(tmpFileIn);
  } catch (loadError) {
    errorLog(`[addStickerMetadata] Falha ao carregar webp: ${loadError.message}`);
    if (fs.existsSync(tmpFileIn)) {
      await fs.promises.unlink(tmpFileIn);
    }
    throw new Error(`Erro ao carregar imagem webp para metadata: ${loadError.message}`);
  }

  await fs.promises.unlink(tmpFileIn);
  img.exif = exif;

  try {
    await img.save(tmpFileOut);
  } catch (saveError) {
    errorLog(`[addStickerMetadata] Falha ao salvar webp: ${saveError.message}`);
    throw new Error(`Erro ao salvar imagem webp com metadata: ${saveError.message}`);
  }

  return tmpFileOut;
}

export async function isAnimatedSticker(filePath) {
  try {
    const buffer = fs.readFileSync(filePath);

    const hasAnim = buffer.includes(Buffer.from("ANIM"));
    const hasFrame = buffer.includes(Buffer.from("ANMF"));

    return hasAnim || hasFrame;
  } catch (err) {
    return false;
  }
}

export async function processStaticSticker(inputPath, metadata) {
  ensureTempDir();

  return new Promise((resolve, reject) => {
    const tempOutputPath = path.resolve(TEMP_DIR, getRandomName("webp"));

    const cmd = `ffmpeg -y -i "${inputPath}" -vf "scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000" -f webp -quality 90 "${tempOutputPath}"`;

    exec(cmd, async (error, stdout, stderr) => {
      try {
        if (error) {
          errorLog(`[processStaticSticker] Comando: ${cmd}`);
          errorLog(`[processStaticSticker] FFmpeg error: ${error.message}`);
          errorLog(`[processStaticSticker] FFmpeg stderr: ${stderr}`);
          reject(
            new Error(
              `Erro ao processar figurinha estática: ${
                stderr ? stderr.split("\n").slice(-3).join(" ") : error.message
              }`
            )
          );
          return;
        }

        if (!fs.existsSync(tempOutputPath)) {
          errorLog(`[processStaticSticker] Arquivo de saída não criado. stderr: ${stderr}`);
          reject(new Error("Erro ao processar figurinha estática: arquivo de saída não foi gerado pelo ffmpeg."));
          return;
        }

        const processedBuffer = await fs.promises.readFile(tempOutputPath);
        const finalPath = await addStickerMetadata(processedBuffer, metadata);

        if (fs.existsSync(tempOutputPath)) {
          fs.unlinkSync(tempOutputPath);
        }

        resolve(finalPath);
      } catch (innerError) {
        errorLog(`[processStaticSticker] Erro interno: ${innerError.message}`);
        if (fs.existsSync(tempOutputPath)) {
          fs.unlinkSync(tempOutputPath);
        }
        reject(innerError);
      }
    });
  });
}

export async function processAnimatedSticker(inputPath, metadata) {
  try {
    const img = new webp.Image();
    await img.load(inputPath);

    const json = {
      "sticker-pack-id": `${getRandomNumber(10_000, 99_999)}`,
      "sticker-pack-name": metadata.username,
      "sticker-pack-publisher": metadata.botName,
      emojis: metadata.categories ? metadata.categories : [""],
    };

    const exifAttr = Buffer.from([
      0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57,
      0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00,
    ]);

    const jsonBuff = Buffer.from(JSON.stringify(json), "utf-8");
    const exif = Buffer.concat([exifAttr, jsonBuff]);
    exif.writeUIntLE(jsonBuff.length, 14, 4);

    img.exif = exif;

    const finalPath = inputPath.replace(".webp", "_done.webp");
    await img.save(finalPath);

    return finalPath;
  } catch (err) {
    errorLog(`[processAnimatedSticker] Erro: ${err.message}`);
    throw new Error(`Erro ao processar sticker animado sem FFmpeg: ${err.message}`);
  }
}

export async function processAnimatedGifToSticker(
  inputPath,
  metadata,
  { fps = 15, size = 350, outputSize = size, quality = 8 } = {}
) {
  ensureTempDir();

  return new Promise((resolve, reject) => {
    const tempOutputPath = path.resolve(TEMP_DIR, getRandomName("webp"));

    const filter =
      outputSize === size
        ? `scale=${size}:${size},fps=${fps}`
        : `fps=${fps},scale=${size}:${size},scale=${outputSize}:${outputSize}`;

    const cmd = `ffmpeg -y -i "${inputPath}" -vf "${filter}" -c:v libwebp -loop 0 -quality ${quality} -compression_level 6 -method 6 -preset picture -an -f webp "${tempOutputPath}"`;

    exec(cmd, async (error, _, stderr) => {
      try {
        if (error) {
          errorLog(`[processAnimatedGifToSticker] FFmpeg error: ${error.message}`);
          errorLog(`[processAnimatedGifToSticker] FFmpeg stderr: ${stderr}`);
          reject(
            new Error(
              `Erro ao processar figurinha animada: ${
                stderr ? stderr.split("\n").slice(-3).join(" ") : error.message
              }`
            )
          );
          return;
        }

        const processedBuffer = await fs.promises.readFile(tempOutputPath);
        const finalPath = await addStickerMetadata(processedBuffer, metadata);

        if (fs.existsSync(tempOutputPath)) {
          fs.unlinkSync(tempOutputPath);
        }

        resolve(finalPath);
      } catch (innerError) {
        if (fs.existsSync(tempOutputPath)) {
          fs.unlinkSync(tempOutputPath);
        }
        reject(innerError);
      }
    });
  });
}

export async function createSticker(paramsHandler) {
  const {
    isImage,
    isVideo,
    downloadImage,
    downloadVideo,
    webMessage,
    sendStickerFromFile,
    userLid,
    isGroup,
    getGroupName,
  } = paramsHandler;

  ensureTempDir();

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

  const metadata = {
    username: isGroup && groupName
      ? `⚙️ Criada por: ${username}\n🪀 Grupo: ${groupName}\n💚 By`
      : `⚙️ Criada por: ${username}\n💚 By`,
    botName: BOT_NAME,
  };

  const outputTempPath = path.resolve(TEMP_DIR, getRandomName("webp"));
  let inputPath = null;

  try {
    if (isImage) {
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const downloaded = await downloadImage(webMessage, getRandomName());

          if (!downloaded || !fs.existsSync(downloaded)) {
            throw new Error(
              "downloadImage retornou vazio ou o arquivo não existe no disco",
            );
          }

          inputPath = downloaded;
          break;
        } catch (downloadError) {
          if (attempt === 3) {
            throw new Error(
              `Falha ao baixar imagem após 3 tentativas: ${downloadError.message}`,
            );
          }

          await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
        }
      }

      await new Promise((resolve, reject) => {
        const cmd = `ffmpeg -y -i "${inputPath}" -vf "scale=512:512:force_original_aspect_ratio=decrease" -f webp -quality 90 "${outputTempPath}"`;

        exec(cmd, (error, _, stderr) => {
          if (error) {
            errorLog(`[createSticker:image] FFmpeg error: ${error.message}`);
            errorLog(`[createSticker:image] FFmpeg stderr: ${stderr}`);
            reject(new Error(`FFmpeg: ${stderr ? stderr.split("\n").slice(-3).join(" ") : error.message}`));
          } else {
            resolve();
          }
        });
      });
    } else if (isVideo) {
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const downloaded = await downloadVideo(webMessage, getRandomName());

          if (!downloaded || !fs.existsSync(downloaded)) {
            throw new Error(
              "downloadVideo retornou vazio ou o arquivo não existe no disco",
            );
          }

          inputPath = downloaded;
          break;
        } catch (downloadError) {
          if (attempt === 3) {
            throw new Error(
              `Falha ao baixar vídeo após 3 tentativas. Problema de conexão com WhatsApp.`,
            );
          }

          await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
        }
      }

      const maxDuration = 10;

      // A duração do WhatsApp (videoMessage.seconds) reflete o cabeçalho do
      // arquivo no momento em que ele foi ENVIADO. Em vídeos baixados de
      // redes sociais (Twitter/X, etc.) esse valor às vezes vem incorreto,
      // herdado da fonte original — mesmo o vídeo tocando certinho em poucos
      // segundos. Por isso medimos a duração real decodificando o próprio
      // arquivo que acabou de ser baixado.
      let seconds = await getActualVideoDuration(inputPath);

      if (!seconds) {
        // Fallback: metadata do WhatsApp, caso o ffmpeg não consiga medir
        seconds =
          webMessage.message?.videoMessage?.seconds ||
          webMessage.message?.extendedTextMessage?.contextInfo?.quotedMessage
            ?.videoMessage?.seconds;
      }

      if (!seconds || seconds > maxDuration) {
        if (inputPath && fs.existsSync(inputPath)) {
          fs.unlinkSync(inputPath);
        }
        throw new Error(
          `O vídeo enviado tem mais de ${maxDuration} segundos! Envie um vídeo menor.`,
        );
      }

      await new Promise((resolve, reject) => {
        const cmd = `ffmpeg -y -i "${inputPath}" -vf "scale=350:350,fps=15" -c:v libwebp -loop 0 -quality 8 -compression_level 6 -method 6 -preset picture -an -f webp "${outputTempPath}"`;

        exec(cmd, (error, _, stderr) => {
          if (error) {
            errorLog(`[createSticker:video] FFmpeg error: ${error.message}`);
            errorLog(`[createSticker:video] FFmpeg stderr: ${stderr}`);
            reject(new Error(`FFmpeg: ${stderr ? stderr.split("\n").slice(-3).join(" ") : error.message}`));
          } else {
            resolve();
          }
        });
      });
    }

    if (inputPath && fs.existsSync(inputPath)) {
      fs.unlinkSync(inputPath);
      inputPath = null;
    }

    if (!fs.existsSync(outputTempPath)) {
      throw new Error("Arquivo de saída não foi criado pelo FFmpeg");
    }

    const stickerPath = await addStickerMetadata(
      await fs.promises.readFile(outputTempPath),
      metadata,
    );

    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await sendStickerFromFile(stickerPath, true);
        break;
      } catch (stickerError) {
        if (attempt === 3) {
          throw new Error(
            `Falha ao enviar figurinha após 3 tentativas: ${stickerError.message}`,
          );
        }

        await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
      }
    }

    if (fs.existsSync(outputTempPath)) {
      fs.unlinkSync(outputTempPath);
    }

    if (fs.existsSync(stickerPath)) {
      fs.unlinkSync(stickerPath);
    }
  } catch (error) {
    if (inputPath && fs.existsSync(inputPath)) {
      fs.unlinkSync(inputPath);
    }
    if (fs.existsSync(outputTempPath)) {
      fs.unlinkSync(outputTempPath);
    }

    if (
      error.message.includes("ETIMEDOUT") ||
      error.message.includes("AggregateError") ||
      error.message.includes("getaddrinfo ENOTFOUND") ||
      error.message.includes("connect ECONNREFUSED") ||
      error.message.includes("mmg.whatsapp.net")
    ) {
      throw new Error(
        `Erro de conexão ao baixar mídia do WhatsApp. Tente novamente em alguns segundos.`,
      );
    }

    if (error.message.includes("FFmpeg")) {
      throw new Error(
        `Erro ao processar mídia com FFmpeg. Verifique se o arquivo não está corrompido.`,
      );
    }

    throw error;
  }
}

/**
 * Mídia de visualização única recebida diretamente (não citada).
 * Essas mídias nunca devem virar figurinha sozinhas: só com #s / #revelar.
 */
function isDirectViewOnce(webMessage) {
  const raw = webMessage?.message;

  if (!raw) {
    return false;
  }

  const message = raw.ephemeralMessage?.message ?? raw;

  if (
    message.viewOnceMessage ||
    message.viewOnceMessageV2 ||
    message.viewOnceMessageV2Extension
  ) {
    return true;
  }

  return Boolean(
    message.imageMessage?.viewOnce ||
      message.videoMessage?.viewOnce ||
      message.audioMessage?.viewOnce,
  );
}

export async function processAutoSticker(paramsHandler) {
  const {
    isImage,
    isVideo,
    sendSuccessReact,
    fullMessage,
    webMessage,
  } = paramsHandler;

  if (!isImage && !isVideo) {
    return false;
  }

  // Visualização única nunca vira figurinha automática
  if (isDirectViewOnce(webMessage)) {
    return false;
  }

  // Se existe texto junto da mídia, não transforma em figurinha
  if (
    fullMessage &&
    fullMessage !== "#auto-command" &&
    fullMessage.trim() !== ""
  ) {
    return false;
  }

  try {
    await createSticker(paramsHandler);
    await sendSuccessReact();

    return true;
  } catch (error) {
    return false;
  }
}
