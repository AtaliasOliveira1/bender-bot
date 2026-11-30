import DangerError from "./DangerError.js";
import InvalidParameterError from "./InvalidParameterError.js";
import WarningError from "./WarningError.js";

/**
 * Upload da figurinha/áudio recusado por tamanho.
 * `media` é "sticker" ou "ptt" e indica qual parte ficou grande demais.
 */
class AudioStickerUploadTooLargeError extends WarningError {
  constructor(media) {
    super(
      media === "sticker"
        ? "A figurinha ficou grande demais para enviar. Tente um vídeo mais curto ou outra mídia."
        : "O áudio ficou grande demais para enviar. Tente um trecho mais curto.",
    );
    this.name = media === "sticker" ? "StickerUploadTooLarge" : "AudioUploadTooLarge";
    this.media = media;
  }
}

export {
  AudioStickerUploadTooLargeError,
  DangerError,
  InvalidParameterError,
  WarningError,
};
