/**
 * Middleware customizado para adicionar lógica personalizada
 * sem modificar os arquivos principais do bot.
 *
 * Este middleware é chamado em dois momentos:
 * 1. Antes de processar qualquer mensagem (type: "message")
 * 2. Antes de processar eventos de participantes add/remove (type: "participant")
 *
 * @param {CustomMiddlewareProps} params - Parâmetros do middleware
 *
 * Para exemplos de uso, consulte:
 * - README.md (seção "Custom Middleware")
 *
 * @author Dev Gui
 */
import {
  getPendingStickerAuthorRegistration,
  setStickerAuthor,
  removePendingStickerAuthorRegistration,
} from "../utils/database.js";
import { getUserName } from "../utils/index.js";
import { errorLog } from "../utils/logger.js";

export async function customMiddleware({
  socket,
  webMessage,
  type,
  commonFunctions,
  action,
  data,
}) {
  try {
    // Processar registro de autor de figurinha
    if (type === "message" && commonFunctions) {
      const { fullMessage, remoteJid, userLid, sendReply } = commonFunctions;

      if (!userLid) return;

      const userId = userLid.replace(/:[0-9][0-9]|:[0-9]/g, "");
      const pendingRegistration = getPendingStickerAuthorRegistration(userId);

      if (pendingRegistration && pendingRegistration.remoteJid === remoteJid) {
        let authorName = null;

        if (fullMessage.trim() === "1") {
          authorName = getUserName(webMessage, userLid);
        } else {
          authorName = fullMessage.trim();
        }

        if (authorName) {
          setStickerAuthor(userId, authorName);
          removePendingStickerAuthorRegistration(userId);

          await sendReply(
            `✅ Registro concluído! Suas figurinhas agora serão assinadas como: ${authorName}`
          );
        }
      }
    }

    // Adicione sua lógica customizada aqui
    // Este arquivo é SEU - modifique à vontade!
  } catch (error) {
    errorLog(`Erro no customMiddleware: ${error.message}`);
  }
}
