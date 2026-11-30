/**
 * Menu do bot
 *
 * @author Dev Gui
 */
import pkg from "../package.json" with { type: "json" };
import { BOT_NAME } from "./config.js";
import { getPrefix } from "./utils/database.js";

export function menuMessage(groupJid) {
  const date = new Date();
  const prefix = getPrefix(groupJid);

  return `╭━━⪩ BEM VINDO! ⪨━━
▢
▢ • ${BOT_NAME}
▢ • Data: ${date.toLocaleDateString("pt-br")}
▢ • Hora: ${date.toLocaleTimeString("pt-br")}
▢ • Prefixo: ${prefix}
▢ • Versão: ${pkg.version}
▢
╰━━─「🪐」─━━

╭━━⪩ FIGURINHAS ⪨━━
▢
✨ • ${prefix}sticker
🎵 • ${prefix}sticker-audio
📝 • ${prefix}attp
📝 • ${prefix}ttp
🎭 • ${prefix}brat
🎬 • ${prefix}bratvid
🎨 • ${prefix}figurinhas
🤖 • ${prefix}ia-sticker
▢
╰━━─「🌌」─━━

╭━━⪩ ADMIN ⪨━━
▢
⚙️ • ${prefix}auto-sticker
⚙️ • ${prefix}autofiggrupo
🚫 • ${prefix}anti-sticker
▢
╰━━─「🌌」─━━

╭━━⪩ DONO ⪨━━
▢
🔑 • ${prefix}set-spider-api-token
▢
╰━━─「🌌」─━━`;
}

export function menuDono(groupJid) {
  const prefix = getPrefix(groupJid);

  return `╭━━⪩ MENU DONO ⪨━━
▢
🔑 • ${prefix}set-spider-api-token
▢
╰━━─「👑」─━━`;
}

export function menuAdmin(groupJid) {
  const prefix = getPrefix(groupJid);

  return `╭━━⪩ MENU ADMIN ⪨━━
▢
🏷️ • ${prefix}auto-sticker (1/0)
🎭 • ${prefix}autofiggrupo (on/off)
🚫 • ${prefix}anti-sticker (1/0)
▢
╰━━─「⭐」─━━`;
}
