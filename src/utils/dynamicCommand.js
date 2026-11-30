/**
 * Direcionador
 * de comandos.
 *
 * @author Dev Gui
 */
import { BOT_EMOJI, ONLY_GROUP_ID } from "../config.js";
import {
  DangerError,
  InvalidParameterError,
  WarningError,
} from "../errors/index.js";
import {
  checkPermission,
  hasTypeAndCommand,
  isAdmin,
  isBotOwner,
  isLink,
  verifyPrefix,
} from "../middlewares/index.js";
import { processAutoSticker } from "../services/sticker.js";
import { badMacHandler } from "./badMacHandler.js";
import {
  getPrefix,
  isActiveAntiLinkGroup,
  isActiveAutoStickerGroup,
  isActiveGroup,
  isActiveOnlyAdmins,
} from "./database.js";
import { findCommandImport } from "./index.js";
import { errorLog, commandLog } from "./logger.js";

/**
 * @param {CommandHandleProps} paramsHandler
 * @param {number} startProcess
 */
export async function dynamicCommand(paramsHandler, startProcess) {
  const {
    commandName,
    fullMessage,
    fullArgs,
    prefix,
    remoteJid,
    sendErrorReply,
    sendReact,
    sendReply,
    sendWarningReply,
    socket,
    userLid,
    webMessage,
  } = paramsHandler;

  const activeGroup = isActiveGroup(remoteJid);

  // Busca o comando ANTES do anti-link para não punir comandos legítimos
  // que recebem links como argumento (ex: #instagram <url>, #tiktok <url>).
  const { type, command } = await findCommandImport(commandName);

  // Se o bot reconhece o comando (ex: #instagram, #tiktok), não é link solto —
  // verifyPrefix é omitido aqui pois pode retornar false mesmo com prefixo válido.
  const isRecognizedCommand = hasTypeAndCommand({ type, command });

  // includeQuoted: false — anti-link só analisa o que a pessoa escreveu ela
  // mesma. Citar/responder uma mensagem que tem link não é enviar um link.
  const messageHasLink = isLink(fullMessage);

  if (
    activeGroup &&
    isActiveAntiLinkGroup(remoteJid) &&
    messageHasLink &&
    !isRecognizedCommand
  ) {
    if (!userLid) {
      return;
    }

    if (!(await isAdmin({ remoteJid, userLid, socket }))) {
      // Marca a remoção como automatizada ANTES de remover, no mesmo padrão
      // do sistema de lista negra — garante que o EXIT2 nunca dispare
      // mensagem de "saída voluntária" para esse ban.
      global.removedByAdmin ??= new Set();
      global.removedByAdmin.add(userLid);
      setTimeout(() => {
        global.removedByAdmin.delete(userLid);
      }, 15000);

      try {
        await socket.groupParticipantsUpdate(remoteJid, [userLid], "remove");
      } catch (error) {
        errorLog(`[ANTILINK] Erro ao remover usuário: ${error.message}`);
      }

      try {
        await sendReply(
          "Anti-link ativado! Você foi removido por enviar um link!"
        );
      } catch (error) {
        errorLog(`[ANTILINK] Erro ao enviar mensagem de aviso: ${error.message}`);
      }

      try {
        await socket.sendMessage(remoteJid, {
          delete: {
            remoteJid,
            fromMe: false,
            id: webMessage.key.id,
            participant: webMessage.key.participant,
          },
        });
      } catch (error) {
        errorLog(`[ANTILINK] Erro ao apagar mensagem: ${error.message}`);
      }

      return;
    }
  }

  if (
  activeGroup &&
  isActiveAutoStickerGroup(remoteJid) &&
  command?.name !== "sticker-audio"
) {
  const processed = await processAutoSticker(paramsHandler);

  if (processed) {
    return;
  }
}

  if (ONLY_GROUP_ID && ONLY_GROUP_ID !== remoteJid) {
  return;
}


  if (activeGroup) {
    if (
      !verifyPrefix(prefix, remoteJid) ||
      !hasTypeAndCommand({ type, command })
    ) {
      if (fullMessage.toLocaleLowerCase().includes("prefixo")) {
        await sendReact(BOT_EMOJI);
        const groupPrefix = getPrefix(remoteJid);
        await sendReply(
          `O padrão é: ${groupPrefix}\nUse ${groupPrefix}menu para ver os comandos disponíveis!`
        );
      }

      return;
    }

    if (!(await checkPermission({ type, ...paramsHandler }))) {
      await sendReact("❌");
      return;
    }

    if (
      isActiveOnlyAdmins(remoteJid) &&
      !(await isAdmin({ remoteJid, userLid, socket }))
    ) {
      await sendReact("❌");
      return;
    }
  }

  if (!verifyPrefix(prefix, remoteJid)) {
    return;
  }

  const groupPrefix = getPrefix(remoteJid);

  if (fullMessage === groupPrefix) {
    await sendReact("❓");
    return;
  }

  if (!hasTypeAndCommand({ type, command })) {
    await sendReact("❓");
    return;
  }

  try {
    commandLog(
      `📝 Comando: ${command.name} | Usuário: ${userLid} | Grupo: ${remoteJid} | Args: ${fullArgs || "nenhum"}`
    );

    await command.handle({
      ...paramsHandler,
      type,
      startProcess,
    });
  } catch (error) {
    errorLog(`Erro ao executar comando ${command?.name}: ${error.message}`);

    await sendReact("❌");
  }
}
