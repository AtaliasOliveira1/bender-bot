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
  getAutoResponderResponse,
  getPrefix,
  isActiveAntiLinkGroup,
  isActiveAutoResponderGroup,
  isActiveAutoStickerGroup,
  isActiveGroup,
  isActiveOnlyAdmins,
} from "./database.js";
import { findCommandImport } from "./index.js";
import { errorLog } from "./logger.js";
import { obterAluguelDoGrupo, temAluguelAtivo } from "./aluguel.js";
import { extractMessageLinks } from "./extractMessageLinks.js";
import { isCommandBlocked } from "./commandBlockSystem.js";

/**
 * Monta e envia a mensagem de status do aluguel para o grupo
 * (usada quando o aluguel do grupo está registrado e expirou)
 */
async function enviarStatusAluguelDesativado({ remoteJid, socket, sendReply }) {
  try {
    const aluguel = obterAluguelDoGrupo(remoteJid);

    // Busca nome do grupo
    let nomeGrupo = "Grupo";
    try {
      const meta = await socket.groupMetadata(remoteJid);
      nomeGrupo = meta?.subject || "Grupo";
    } catch (_) {}

    const sep = "━━━━━━━━━━━━━━━━━━";

    if (!aluguel) {
      // Grupo sem aluguel cadastrado
      await sendReply(
        `⚠️  *ALUGUEL STATUS*\n\n` +
        `${sep}\n🔴 *SEM ALUGUEL*\n${sep}\n\n` +
        `🪀 *${nomeGrupo}*\n` +
        `🆔 *ID grupo:* ${remoteJid}\n` +
        `💢 *Status:* 🔴 DESATIVADO\n` +
        `${sep}\n\n` +
        `💡 *Entre em contato com o dono do BoT*`
      );
      return;
    }

    // Grupo com aluguel expirado
    await sendReply(
      `⚠️  *ALUGUEL STATUS*\n\n` +
      `${sep}\n🔴 *EXPIRADO*\n${sep}\n\n` +
      `🪀 *${nomeGrupo}*\n` +
      `🆔 *ID grupo:* ${remoteJid}\n` +
      `🔑 *ID aluguel:* \`\`\`${aluguel.id}\`\`\`\n` +
      `⏱️ *Contratado:* ${aluguel.duracao}\n` +
      `📅 *Vencimento:* ${aluguel.expira}\n` +
      `💢 *Status:* 🔴 EXPIRADO\n` +
      `${sep}\n\n` +
      `💡 *Entre em contato com o dono do BoT*`
    );
  } catch (_) {
    await sendReply(
      "⚠️ Este grupo está desativado! Entre em contato com o dono do bot para renovar o aluguel."
    );
  }
}

/**
 * Mensagem fixa e simples para grupo desativado manualmente via #off
 * (sem aluguel expirado envolvido).
 */
async function enviarStatusOffDesativado({ sendReply }) {
  await sendReply("🚫 DeadBoT está desativado neste grupo.");
}

/**
 * @param {CommandHandleProps} paramsHandler
 * @param {number} startProcess
 */
export async function dynamicCommand(paramsHandler, startProcess) {
  const {
    commandName,
    fullMessage,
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

  // Usuário bloqueado via #block: não executa nenhum comando reconhecido,
  // em nenhum grupo. Checado antes de tudo, então nem entra no fluxo de
  // permissão/anti-link/etc.
  if (userLid && hasTypeAndCommand({ type, command }) && isCommandBlocked(userLid)) {
    await sendReply("🚫 Usuário bloqueado para usar o DeadBoT");
    return;
  }

  // Se o bot reconhece o comando (ex: #instagram, #tiktok), não é link solto —
  // verifyPrefix é omitido aqui pois pode retornar false mesmo com prefixo válido.
  const isRecognizedCommand = hasTypeAndCommand({ type, command });

  // includeQuoted: false — anti-link só analisa o que a pessoa escreveu ela
  // mesma. Citar/responder uma mensagem que tem link não é enviar um link.
  const messageHasLink =
    isLink(fullMessage) ||
    extractMessageLinks(webMessage?.message, { includeQuoted: false }).length > 0;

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
      if (isActiveAutoResponderGroup(remoteJid)) {
        const response = getAutoResponderResponse(fullMessage);

        if (response) {
          await sendReply(response);
        }
      }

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
      await sendErrorReply(
        "Você não tem permissão para executar este comando!"
      );
      return;
    }

    if (
      isActiveOnlyAdmins(remoteJid) &&
      !(await isAdmin({ remoteJid, userLid, socket }))
    ) {
      await sendWarningReply(
        "Somente administradores podem executar comandos!"
      );
      return;
    }
  }

  // Comandos liberados mesmo com grupo desativado ou aluguel expirado
  const COMANDOS_LIBERADOS = ["on", "off", "get-group-id", "get-id", "key-id", "aluguel-status"];

  // Bloqueia se: grupo desativado (#off) OU aluguel expirado
  const _semAluguel = remoteJid?.endsWith("@g.us") && !temAluguelAtivo(remoteJid);

  if (!isBotOwner({ userLid }) && (!activeGroup || _semAluguel)) {
    if (
      verifyPrefix(prefix, remoteJid) &&
      hasTypeAndCommand({ type, command })
    ) {
      if (!COMANDOS_LIBERADOS.includes(command.name) && !COMANDOS_LIBERADOS.includes(commandName)) {
        // ⭐ Se há aluguel registrado e ele expirou, mostra o status completo;
        // caso contrário, o grupo foi desativado manualmente via #off.
        const aluguel = obterAluguelDoGrupo(remoteJid);
        const aluguelExpirado = !!aluguel && aluguel.expiraTimestamp <= Date.now();

        if (aluguelExpirado) {
          await enviarStatusAluguelDesativado({ remoteJid, socket, sendReply });
        } else {
          await enviarStatusOffDesativado({ sendReply });
        }
        return;
      }

      if (!(await checkPermission({ type, ...paramsHandler }))) {
        await sendErrorReply(
          "Você não tem permissão para executar este comando!"
        );
        return;
      }
    } else {
      return;
    }
  }

  if (!verifyPrefix(prefix, remoteJid)) {
    return;
  }

  const groupPrefix = getPrefix(remoteJid);

  if (fullMessage === groupPrefix) {
    await sendReact(BOT_EMOJI);
    await sendReply(
      `Este é meu prefixo! Use ${groupPrefix}menu para ver os comandos disponíveis!`
    );

    return;
  }

  if (!hasTypeAndCommand({ type, command })) {
    await sendWarningReply(
      `Comando não encontrado! Use ${groupPrefix}menu para ver os comandos disponíveis!`
    );

    return;
  }

  try {
    await command.handle({
      ...paramsHandler,
      type,
      startProcess,
    });
  } catch (error) {
    if (badMacHandler.handleError(error, `command:${command?.name}`)) {
      await sendWarningReply(
        "Erro temporário de sincronização. Tente novamente em alguns segundos."
      );
      return;
    }

    if (badMacHandler.isSessionError(error)) {
      errorLog(
        `Erro de sessão durante execução de comando ${command?.name}: ${error.message}`
      );
      await sendWarningReply(
        "Erro de comunicação. Tente executar o comando novamente."
      );
      return;
    }

    if (error instanceof InvalidParameterError) {
      await sendWarningReply(`Parâmetros inválidos! ${error.message}`);
    } else if (error instanceof WarningError) {
      await sendWarningReply(error.message);
    } else if (error instanceof DangerError) {
      await sendErrorReply(error.message);
    } else if (error.isAxiosError) {
      const messageText = error.response?.data?.message || error.message;
      const url = error.config?.url || "URL não disponível";

      const isSpiderAPIError = url.includes("api.spiderx.com.br");

      await sendErrorReply(
        `Ocorreu um erro ao executar uma chamada remota para ${
          isSpiderAPIError ? "a Spider X API" : url
        } no comando ${command.name}!
      
📄 *Detalhes*: ${messageText}`
      );
    } else {
      errorLog("Erro ao executar comando", error);
      await sendErrorReply(
        `Ocorreu um erro ao executar o comando ${command.name}!
      
📄 *Detalhes*: ${error.message}`
      );
    }
  }
}
