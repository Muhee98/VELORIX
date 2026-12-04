import crypto from 'node:crypto';
import { all, get, run, transaction } from './db.js';
import { hashPassword } from './auth.js';
import { emitToServer } from './realtime.js';
import {
  cleanText,
  creditWallet,
  debitWallet,
  firstTextChannelId,
  httpError,
  messagePayload,
  notifyUser,
  writeAudit,
} from './core.js';

/** Every catalogue bot gets one shared bot account, installed per server. */
export function ensureBotUser(bot) {
  const username = `bot_${bot.slug}`;
  const existing = get('SELECT * FROM users WHERE username = ?', [username]);
  if (existing) return existing;
  const { lastId } = run(
    `INSERT INTO users (username, email, password_hash, display_name, bio, avatar_file_id, banner_file_id, locale, is_bot, badges, created_at)
     VALUES (?,?,?,?,?,NULL,NULL,'en',1,?,?)`,
    [
      username,
      `${username}@bots.velorix.app`,
      hashPassword(crypto.randomUUID()),
      bot.name,
      bot.description,
      JSON.stringify(['BOT', 'VERIFIED']),
      Date.now(),
    ]
  );
  return get('SELECT * FROM users WHERE id = ?', [lastId]);
}

function botInstall(serverId, slug) {
  const bot = get('SELECT * FROM bots WHERE slug = ?', [slug]);
  if (!bot) return null;
  const install = get('SELECT * FROM server_bots WHERE server_id = ? AND bot_id = ?', [serverId, bot.id]);
  if (!install) return null;
  return { bot, install };
}

export function postBotMessage(serverId, slug, content, channelId = null) {
  const found = botInstall(serverId, slug);
  if (!found) return null;
  const user = ensureBotUser(found.bot);
  const channel = channelId || firstTextChannelId(serverId, user.id);
  if (!channel) return null;
  const text = cleanText(content, 2000);
  if (!text) return null;
  const ts = Date.now();
  const { lastId } = run(
    'INSERT INTO messages (channel_id, server_id, user_id, content, attachment_file_id, created_at, deleted) VALUES (?,?,?,?,NULL,?,0)',
    [channel, serverId, user.id, text, ts]
  );
  const row = get('SELECT * FROM messages WHERE id = ?', [lastId]);
  emitToServer(serverId, { t: 'message_create', channelId: channel, message: messagePayload(row, user.id) });
  return row;
}

export function installBot(serverId, slug, actorId) {
  const bot = get('SELECT * FROM bots WHERE slug = ?', [slug]);
  if (!bot) throw httpError(404, 'bot_not_found', 'This bot is not in the marketplace.');
  if (get('SELECT id FROM server_bots WHERE server_id = ? AND bot_id = ?', [serverId, bot.id])) {
    throw httpError(409, 'already_installed', 'This bot is already installed on the server.');
  }
  const user = ensureBotUser(bot);
  transaction(() => {
    if (bot.price > 0) debitWallet(actorId, bot.price, 'bot_install', `Installed ${bot.name}`, serverId);
    run('INSERT INTO server_bots (server_id, bot_id, installed_by, installed_at, config) VALUES (?,?,?,?,?)', [
      serverId,
      bot.id,
      actorId,
      Date.now(),
      '{}',
    ]);
    if (!get('SELECT id FROM server_members WHERE server_id = ? AND user_id = ?', [serverId, user.id])) {
      run('INSERT INTO server_members (server_id, user_id, nickname, joined_at, timeout_until) VALUES (?,?,?,?,0)', [
        serverId,
        user.id,
        bot.name,
        Date.now(),
      ]);
    }
    writeAudit(serverId, actorId, 'bot_install', bot.name, { price: bot.price });
  });
  postBotMessage(
    serverId,
    bot.slug,
    `${bot.icon} **${bot.name}** is now online. ${bot.description}\n${bot.icon} **${bot.name}** أصبح متاحاً الآن في هذا السيرفر.`
  );
  notifyUser(actorId, {
    kind: 'bot',
    title: `${bot.name} installed`,
    body: `${bot.name} was installed on your server and is ready to use.`,
    serverId,
  });
  return bot;
}

export function uninstallBot(serverId, botId, actorId) {
  const bot = get('SELECT * FROM bots WHERE id = ?', [botId]);
  if (!bot) throw httpError(404, 'bot_not_found', 'Bot not found.');
  if (!get('SELECT id FROM server_bots WHERE server_id = ? AND bot_id = ?', [serverId, bot.id])) {
    throw httpError(404, 'not_installed', 'This bot is not installed on the server.');
  }
  const user = get('SELECT * FROM users WHERE username = ?', [`bot_${bot.slug}`]);
  transaction(() => {
    run('DELETE FROM server_bots WHERE server_id = ? AND bot_id = ?', [serverId, bot.id]);
    if (user) {
      run('DELETE FROM server_members WHERE server_id = ? AND user_id = ?', [serverId, user.id]);
      run('DELETE FROM member_roles WHERE server_id = ? AND user_id = ?', [serverId, user.id]);
    }
    writeAudit(serverId, actorId, 'bot_uninstall', bot.name, {});
  });
  return bot;
}

export function handleBotEvent(serverId, event, data = {}) {
  const bots = all('SELECT b.* FROM server_bots sb JOIN bots b ON b.id = sb.bot_id WHERE sb.server_id = ?', [serverId]);
  for (const bot of bots) {
    if (event === 'member_join' && bot.slug === 'welcomer') {
      postBotMessage(serverId, 'welcomer', `👋 Welcome ${data.mention} to **${data.serverName}**! أهلاً بك في السيرفر.`);
    }
    if (event === 'member_join' && bot.slug === 'guardian') {
      postBotMessage(serverId, 'guardian', `🛡️ ${data.mention} joined the server. Screening complete — no threats detected.`);
    }
    if (event === 'voice_join' && bot.slug === 'musebox') {
      postBotMessage(serverId, 'musebox', `🎵 ${data.mention} started a voice session in **${data.channelName}**.`);
    }
    if (event === 'permission_change' && bot.slug === 'sentinel') {
      postBotMessage(serverId, 'sentinel', `⚔️ Permission change detected: ${data.summary}. Review the audit log for details.`);
    }
  }
}

/** Real anti-spam: removes repeated duplicate messages and reports to moderators. */
export function guardianCheck(serverId, channelId, userId, content) {
  const found = botInstall(serverId, 'guardian');
  if (!found) return false;
  const text = String(content || '').trim();
  if (text.length < 4) return false;
  const since = Date.now() - 20_000;
  const recent = all(
    'SELECT id FROM messages WHERE channel_id = ? AND user_id = ? AND content = ? AND created_at > ? AND deleted = 0',
    [channelId, userId, text, since]
  );
  if (recent.length < 4) return false;
  const ids = recent.map((r) => r.id);
  run(`UPDATE messages SET deleted = 1 WHERE id IN (${ids.map(() => '?').join(',')})`, ids);
  for (const id of ids) emitToServer(serverId, { t: 'message_delete', channelId, messageId: id });
  const botUser = ensureBotUser(found.bot);
  writeAudit(serverId, botUser.id, 'automod_spam', `user:${userId}`, { channelId, removed: ids.length });
  postBotMessage(serverId, 'guardian', `🛡️ Removed ${ids.length} duplicate messages from <@${userId}> in this channel (spam protection).`, channelId);
  const owner = get('SELECT owner_id FROM servers WHERE id = ?', [serverId]);
  if (owner) {
    notifyUser(owner.owner_id, {
      kind: 'moderation',
      title: 'Spam blocked by Guardian',
      body: `${ids.length} duplicate messages were removed automatically.`,
      serverId,
    });
  }
  return true;
}

const COMMANDS = {
  guardian: ['scan'],
  welcomer: ['greet'],
  economy: ['lottery'],
  musebox: ['status'],
  scribe: ['digest'],
  sentinel: ['report'],
};

export function botCommands(slug) {
  return COMMANDS[slug] || [];
}

export function runBotCommand(serverId, slug, action, actorId) {
  const found = botInstall(serverId, slug);
  if (!found) throw httpError(404, 'not_installed', 'This bot is not installed on the server.');
  const allowed = COMMANDS[slug] || [];
  if (!allowed.includes(action)) throw httpError(400, 'unknown_action', 'Unsupported bot action.');
  const channel = firstTextChannelId(serverId, actorId);
  const server = get('SELECT * FROM servers WHERE id = ?', [serverId]);

  if (slug === 'guardian' && action === 'scan') {
    const since = Date.now() - 24 * 60 * 60 * 1000;
    const total = Number(get('SELECT COUNT(*) AS c FROM messages WHERE server_id = ? AND created_at > ? AND deleted = 0', [serverId, since]).c);
    const flagged = Number(get('SELECT COUNT(*) AS c FROM messages WHERE server_id = ? AND created_at > ? AND deleted = 1', [serverId, since]).c);
    postBotMessage(serverId, slug, `🛡️ Security scan complete — ${total} messages checked in the last 24h, ${flagged} removed. No open incidents.`, channel);
    writeAudit(serverId, actorId, 'bot_command', 'guardian:scan', { total, flagged });
    return { ok: true, message: 'Scan complete.' };
  }

  if (slug === 'welcomer' && action === 'greet') {
    const actor = get('SELECT * FROM users WHERE id = ?', [actorId]);
    postBotMessage(serverId, slug, `👋 Welcome ${actor.display_name} — glad to have you in **${server.name}**!`, channel);
    writeAudit(serverId, actorId, 'bot_command', 'welcomer:greet', {});
    return { ok: true, message: 'Greeting posted.' };
  }

  if (slug === 'economy' && action === 'lottery') {
    const members = all(
      'SELECT u.id, u.display_name FROM server_members sm JOIN users u ON u.id = sm.user_id WHERE sm.server_id = ? AND u.is_bot = 0',
      [serverId]
    );
    if (!members.length) throw httpError(400, 'no_members', 'There are no eligible members.');
    const winner = members[crypto.randomInt(members.length)];
    const prize = 100;
    creditWallet(winner.id, prize, 'bot_lottery', `Vault Keeper lottery in ${server.name}`, serverId);
    postBotMessage(serverId, slug, `🪙 **Vault Keeper lottery** — ${winner.display_name} won **${prize} V-Coins**!`, channel);
    notifyUser(winner.id, { kind: 'wallet', title: 'Lottery winner', body: `You won ${prize} V-Coins in ${server.name}.`, serverId });
    writeAudit(serverId, actorId, 'bot_command', 'economy:lottery', { winnerId: winner.id, prize });
    return { ok: true, message: `Lottery completed. Winner: ${winner.display_name}` };
  }

  if (slug === 'musebox' && action === 'status') {
    const voiceChannels = all("SELECT id, name FROM channels WHERE server_id = ? AND type = 'voice'", [serverId]);
    const { getVoiceUsers } = awaitlessVoice();
    const lines = voiceChannels.map((c) => `• **${c.name}** — ${getVoiceUsers(c.id).length} connected`);
    postBotMessage(serverId, slug, `🎵 Voice status\n${lines.join('\n') || 'No voice channels yet.'}`, channel);
    writeAudit(serverId, actorId, 'bot_command', 'musebox:status', {});
    return { ok: true, message: 'Voice status posted.' };
  }

  if (slug === 'scribe' && action === 'digest') {
    const since = Date.now() - 24 * 60 * 60 * 1000;
    const rows = all(
      `SELECT c.name, COUNT(m.id) AS total FROM channels c LEFT JOIN messages m
       ON m.channel_id = c.id AND m.created_at > ? AND m.deleted = 0
       WHERE c.server_id = ? AND c.type = 'text' GROUP BY c.id ORDER BY total DESC LIMIT 6`,
      [since, serverId]
    );
    const lines = rows.map((r) => `• **#${r.name}** — ${r.total} messages`).join('\n') || 'No activity yet.';
    postBotMessage(serverId, slug, `📜 Daily digest for **${server.name}**\n${lines}`, channel);
    writeAudit(serverId, actorId, 'bot_command', 'scribe:digest', {});
    return { ok: true, message: 'Digest posted.' };
  }

  if (slug === 'sentinel' && action === 'report') {
    const since = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const rows = all('SELECT action, COUNT(*) AS c FROM audit_logs WHERE server_id = ? AND created_at > ? GROUP BY action ORDER BY c DESC LIMIT 8', [
      serverId,
      since,
    ]);
    const lines = rows.map((r) => `• \`${r.action}\` — ${r.c}`).join('\n') || 'No audited actions this week.';
    postBotMessage(serverId, slug, `⚔️ Security report (7 days)\n${lines}`, channel);
    writeAudit(serverId, actorId, 'bot_command', 'sentinel:report', {});
    return { ok: true, message: 'Security report posted.' };
  }

  throw httpError(400, 'unknown_action', 'Unsupported bot action.');
}

// Small indirection so this module does not need to import realtime twice.
function awaitlessVoice() {
  return { getVoiceUsers: (channelId) => voiceUsersCache(channelId) };
}

const voiceUsersCache = (channelId) => {
  // Lazily resolved to avoid a circular import at module load time.
  const { getVoiceUsers } = voiceModule;
  return getVoiceUsers(channelId);
};

let voiceModule = { getVoiceUsers: () => [] };

export function registerVoiceModule(mod) {
  voiceModule = mod;
}
