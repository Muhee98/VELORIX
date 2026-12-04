import crypto from 'node:crypto';
import { all, get, run, transaction } from './db.js';
import { emitToServer, emitToUser, getVoiceUsers } from './realtime.js';
import {
  ALL_PERMISSIONS,
  DEFAULT_BOOSTER_PERMISSIONS,
  DEFAULT_EVERYONE_PERMISSIONS,
  P,
  channelPermissions,
  has,
  memberRoleIds,
  serverPermissions,
  toBig,
} from './permissions.js';
import { publicUser } from './auth.js';

export function httpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

export function safeJson(value, fallback = {}) {
  try {
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

export function cleanText(value, max = 200) {
  if (value === undefined || value === null) return '';
  return String(value).replace(/\u0000/g, '').slice(0, max).trim();
}

const CODE_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';

export function generateCode(length = 9) {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

export function uniqueInviteCode() {
  for (let i = 0; i < 12; i += 1) {
    const code = generateCode();
    if (!get('SELECT id FROM invites WHERE code = ?', [code])) return code;
  }
  throw httpError(500, 'code_generation_failed', 'Could not generate an invite code.');
}

export function createInvite(serverId, createdBy, { maxUses = 0, expiresInMs = 0 } = {}) {
  const code = uniqueInviteCode();
  const ts = Date.now();
  const { lastId } = run(
    'INSERT INTO invites (code, server_id, created_by, max_uses, uses, expires_at, created_at) VALUES (?,?,?,?,0,?,?)',
    [code, serverId, createdBy, maxUses, expiresInMs ? ts + expiresInMs : 0, ts]
  );
  return get('SELECT * FROM invites WHERE id = ?', [lastId]);
}

export function inviteUrl(code) {
  const base = process.env.PUBLIC_BASE_URL || '';
  return `${base}/invite/${code}`;
}

export function invitePayload(row) {
  if (!row) return null;
  return {
    id: row.id,
    code: row.code,
    uses: row.uses,
    maxUses: row.max_uses,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    url: inviteUrl(row.code),
    path: `/invite/${row.code}`,
  };
}

export function primaryInvite(serverId) {
  const row = get('SELECT * FROM invites WHERE server_id = ? ORDER BY id ASC LIMIT 1', [serverId]);
  return row || null;
}

/* ---------------------------------- wallet --------------------------------- */

export function ensureWallet(userId) {
  if (!get('SELECT user_id FROM wallets WHERE user_id = ?', [userId])) {
    run('INSERT INTO wallets (user_id, balance) VALUES (?, 0)', [userId]);
  }
}

export function walletBalance(userId) {
  const row = get('SELECT balance FROM wallets WHERE user_id = ?', [userId]);
  return row ? Number(row.balance) : 0;
}

function recordTransaction(userId, amount, kind, description, serverId = null) {
  run('INSERT INTO transactions (user_id, amount, kind, description, server_id, created_at) VALUES (?,?,?,?,?,?)', [
    userId,
    amount,
    kind,
    cleanText(description, 200),
    serverId,
    Date.now(),
  ]);
}

export function creditWallet(userId, amount, kind, description, serverId = null) {
  const value = Math.trunc(Number(amount));
  if (!Number.isFinite(value) || value <= 0) throw httpError(400, 'invalid_amount', 'Amount must be a positive number of V-Coins.');
  ensureWallet(userId);
  run('UPDATE wallets SET balance = balance + ? WHERE user_id = ?', [value, userId]);
  recordTransaction(userId, value, kind, description, serverId);
  const balance = walletBalance(userId);
  emitToUser(userId, { t: 'wallet', balance });
  return balance;
}

export function debitWallet(userId, amount, kind, description, serverId = null) {
  const value = Math.trunc(Number(amount));
  if (!Number.isFinite(value) || value <= 0) throw httpError(400, 'invalid_amount', 'Amount must be a positive number of V-Coins.');
  ensureWallet(userId);
  const balance = walletBalance(userId);
  if (balance < value) throw httpError(402, 'insufficient_funds', 'Not enough V-Coins in your wallet.');
  run('UPDATE wallets SET balance = balance - ? WHERE user_id = ?', [value, userId]);
  recordTransaction(userId, -value, kind, description, serverId);
  const next = walletBalance(userId);
  emitToUser(userId, { t: 'wallet', balance: next });
  return next;
}

export function transferCoins(fromUserId, toUserId, amount, serverId = null) {
  const value = Math.trunc(Number(amount));
  if (!Number.isFinite(value) || value <= 0) throw httpError(400, 'invalid_amount', 'Amount must be a positive number of V-Coins.');
  if (fromUserId === toUserId) throw httpError(400, 'invalid_target', 'You cannot transfer V-Coins to yourself.');
  const target = get('SELECT id, display_name FROM users WHERE id = ?', [toUserId]);
  if (!target) throw httpError(404, 'user_not_found', 'Recipient not found.');
  return transaction(() => {
    debitWallet(fromUserId, value, 'transfer_out', `Transfer to ${target.display_name}`, serverId);
    creditWallet(toUserId, value, 'transfer_in', `Transfer from ${get('SELECT display_name FROM users WHERE id = ?', [fromUserId]).display_name}`, serverId);
    notifyUser(toUserId, {
      kind: 'wallet',
      title: 'V-Coins received',
      body: `${value} V-Coins were transferred to your wallet.`,
      serverId,
    });
    return { balance: walletBalance(fromUserId) };
  });
}

/* -------------------------------- audit/notify ------------------------------ */

export function writeAudit(serverId, actorId, action, target = '', meta = {}) {
  run('INSERT INTO audit_logs (server_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?)', [
    serverId,
    actorId,
    action,
    cleanText(target, 120),
    JSON.stringify(meta || {}),
    Date.now(),
  ]);
  emitToServer(serverId, { t: 'audit', action });
}

export function auditPayload(row) {
  const actor = get('SELECT * FROM users WHERE id = ?', [row.actor_id]);
  let meta = {};
  try {
    meta = JSON.parse(row.meta || '{}');
  } catch {
    meta = {};
  }
  return {
    id: row.id,
    action: row.action,
    target: row.target,
    meta,
    createdAt: row.created_at,
    actor: actor ? { id: actor.id, displayName: actor.display_name, username: actor.username, avatarUrl: actor.avatar_file_id ? `/api/files/${actor.avatar_file_id}` : null } : null,
  };
}

export function notifyUser(userId, { kind, title, body, serverId = null }) {
  const { lastId } = run('INSERT INTO notifications (user_id, kind, title, body, server_id, read, created_at) VALUES (?,?,?,?,?,0,?)', [
    userId,
    kind,
    cleanText(title, 140),
    cleanText(body, 400),
    serverId,
    Date.now(),
  ]);
  const row = get('SELECT * FROM notifications WHERE id = ?', [lastId]);
  emitToUser(userId, { t: 'notification', notification: notificationPayload(row) });
  return row;
}

export function notificationPayload(row) {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    serverId: row.server_id,
    read: !!row.read,
    createdAt: row.created_at,
  };
}

/* --------------------------------- payloads -------------------------------- */

export function firstTextChannelId(serverId, viewerId) {
  const rows = all("SELECT id FROM channels WHERE server_id = ? AND type = 'text' ORDER BY position ASC, id ASC", [serverId]);
  for (const row of rows) {
    const { channelPerms } = channelPermissions(serverId, viewerId, row.id);
    if (has(channelPerms, 'VIEW_CHANNEL')) return row.id;
  }
  return null;
}

export function channelPayload(row, viewerId, { includeOverwrites = false } = {}) {
  const { channelPerms } = channelPermissions(row.server_id, viewerId, row.id);
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    categoryId: row.category_id ?? null,
    position: row.position,
    topic: row.topic || '',
    icon: row.icon || '',
    description: row.description || '',
    slowmode: row.slowmode || 0,
    isPrivate: !!row.is_private,
    canView: has(channelPerms, 'VIEW_CHANNEL'),
    canSend: has(channelPerms, 'SEND_MESSAGES'),
    canConnect: has(channelPerms, 'CONNECT'),
    overwrites: includeOverwrites
      ? all('SELECT target_type, target_id, allow, deny FROM channel_overwrites WHERE channel_id = ?', [row.id]).map((o) => ({
          targetType: o.target_type,
          targetId: o.target_id,
          allow: String(o.allow),
          deny: String(o.deny),
        }))
      : [],
    voiceUsers: getVoiceUsers(row.id),
  };
}

export function messagePayload(row, viewerId) {
  const author = get('SELECT * FROM users WHERE id = ?', [row.user_id]);
  let attachment = null;
  if (row.attachment_file_id) {
    const file = get('SELECT * FROM files WHERE id = ?', [row.attachment_file_id]);
    if (file) {
      attachment = { id: file.id, name: file.name, mime: file.mime, size: file.size, url: `/api/files/${file.id}` };
    }
  }
  const reactions = all('SELECT emoji, COUNT(*) AS count FROM reactions WHERE message_id = ? GROUP BY emoji ORDER BY MIN(id)', [row.id]);
  const mine = new Set(all('SELECT emoji FROM reactions WHERE message_id = ? AND user_id = ?', [row.id, viewerId]).map((r) => r.emoji));
  return {
    id: row.id,
    channelId: row.channel_id,
    content: row.content,
    createdAt: row.created_at,
    editedAt: row.edited_at || null,
    replyTo: row.reply_to || null,
    pinned: !!row.pinned,
    author: publicUser(author),
    attachment,
    reactions: reactions.map((r) => ({ emoji: r.emoji, count: Number(r.count), me: mine.has(r.emoji) })),
  };
}

export function memberPayload(serverId, row) {
  const user = get('SELECT * FROM users WHERE id = ?', [row.user_id]);
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    displayName: row.nickname || user.display_name,
    globalName: user.display_name,
    avatarUrl: user.avatar_file_id ? `/api/files/${user.avatar_file_id}` : null,
    nickname: row.nickname || '',
    isBot: !!user.is_bot,
    badges: JSON.parse(user.badges || '[]'),
    bio: user.bio || '',
    roleIds: memberRoleIds(serverId, row.user_id),
    timeoutUntil: row.timeout_until || 0,
    status: user.status || 'offline',
    customStatus: user.custom_status || '',
    decoration: user.decoration || '',
    joinedAt: row.joined_at,
  };
}

export function serverSummary(serverId, userId) {
  const server = get('SELECT * FROM servers WHERE id = ?', [serverId]);
  if (!server) return null;
  const memberCount = get('SELECT COUNT(*) AS c FROM server_members WHERE server_id = ?', [serverId]);
  return {
    id: server.id,
    name: server.name,
    iconUrl: server.icon_file_id ? `/api/files/${server.icon_file_id}` : null,
    bannerUrl: server.banner_file_id ? `/api/files/${server.banner_file_id}` : null,
    ownerId: server.owner_id,
    boostLevel: server.boost_level,
    memberCount: Number(memberCount.c),
    isOwner: server.owner_id === userId,
  };
}

export function buildServerPayload(serverId, viewerId) {
  const server = get('SELECT * FROM servers WHERE id = ?', [serverId]);
  if (!server) return null;
  const { perms, member, isOwner } = serverPermissions(serverId, viewerId);
  if (!member) return null;

  const includeOverwrites = has(perms, 'MANAGE_CHANNELS') || has(perms, 'MANAGE_ROLES');
  const channels = all('SELECT * FROM channels WHERE server_id = ? ORDER BY position ASC, id ASC', [serverId])
    .map((row) => channelPayload(row, viewerId, { includeOverwrites }))
    .filter((ch) => ch.canView || includeOverwrites);

  const roleMemberCounts = new Map(
    all('SELECT role_id, COUNT(*) AS c FROM member_roles WHERE server_id = ? GROUP BY role_id', [serverId]).map((r) => [r.role_id, Number(r.c)])
  );
  const roles = all('SELECT * FROM roles WHERE server_id = ? ORDER BY position DESC, id ASC', [serverId]).map((r) => ({
    id: r.id,
    name: r.name,
    color: r.color,
    position: r.position,
    permissions: String(r.permissions),
    isEveryone: !!r.is_everyone,
    isBooster: !!r.is_booster,
    icon: r.icon || '',
    mentionable: !!r.mentionable,
    memberCount: r.is_everyone
      ? Number(get('SELECT COUNT(*) AS c FROM server_members WHERE server_id = ?', [serverId]).c)
      : roleMemberCounts.get(r.id) || 0,
  }));

  const categories = all('SELECT * FROM categories WHERE server_id = ? ORDER BY position ASC, id ASC', [serverId]).map((c) => ({
    id: c.id,
    name: c.name,
    position: c.position,
    icon: c.icon || '',
    isPrivate: !!c.is_private,
  }));

  const members = all('SELECT * FROM server_members WHERE server_id = ? ORDER BY joined_at ASC', [serverId])
    .map((row) => memberPayload(serverId, row))
    .filter(Boolean);

  const boostRows = all('SELECT b.user_id, u.display_name, u.username FROM boosts b JOIN users u ON u.id = b.user_id WHERE b.server_id = ?', [serverId]);

  const installedRows = all('SELECT bot_id, id AS install_id, installed_at FROM server_bots WHERE server_id = ?', [serverId]);
  const installedMap = new Map(installedRows.map((r) => [r.bot_id, r]));
  const botCatalogue = all('SELECT * FROM bots ORDER BY category ASC, name ASC').map((b) => ({
    id: b.id,
    slug: b.slug,
    name: b.name,
    icon: b.icon,
    description: b.description,
    category: b.category,
    features: JSON.parse(b.features || '[]'),
    installed: installedMap.has(b.id),
    installId: installedMap.get(b.id)?.install_id ?? null,
    installedAt: installedMap.get(b.id)?.installed_at ?? null,
  }));

  const invites = has(perms, 'MANAGE_INVITES') || has(perms, 'CREATE_INVITES') || isOwner
    ? all('SELECT * FROM invites WHERE server_id = ? ORDER BY id ASC', [serverId]).map(invitePayload)
    : [invitePayload(primaryInvite(serverId))].filter(Boolean);

  const bans = has(perms, 'BAN_MEMBERS')
    ? all('SELECT b.*, u.username, u.display_name FROM bans b JOIN users u ON u.id = b.user_id WHERE b.server_id = ? ORDER BY b.id DESC', [serverId]).map((b) => ({
        userId: b.user_id,
        username: b.username,
        displayName: b.display_name,
        reason: b.reason,
        createdAt: b.created_at,
      }))
    : [];

  return {
    server: {
      id: server.id,
      name: server.name,
      description: server.description,
      iconUrl: server.icon_file_id ? `/api/files/${server.icon_file_id}` : null,
      bannerUrl: server.banner_file_id ? `/api/files/${server.banner_file_id}` : null,
      ownerId: server.owner_id,
      boostLevel: server.boost_level,
      boostCount: boostRows.length,
      memberCount: members.length,
      createdAt: server.created_at,
      invite: invitePayload(primaryInvite(serverId)),
      language: server.language || 'en',
      region: server.region || 'auto',
      visibility: server.visibility || 'private',
      discoverable: !!server.discoverable,
      verified: !!server.verified,
      verificationLevel: server.verification_level || 0,
      welcomeMessage: server.welcome_message || '',
      goodbyeMessage: server.goodbye_message || '',
      welcomeChannelId: server.welcome_channel_id ?? null,
      theme: server.theme || 'gold',
      backgroundUrl: server.background_file_id ? `/api/files/${server.background_file_id}` : null,
      inviteAppearance: safeJson(server.invite_appearance),
      boostTesting: !!server.boost_testing,
    },
    me: {
      id: viewerId,
      permissions: String(perms),
      isOwner,
      nickname: member.nickname || '',
      timeoutUntil: member.timeout_until || 0,
      roleIds: memberRoleIds(serverId, viewerId),
      canManageServer: has(perms, 'MANAGE_SERVER'),
      canManageRoles: has(perms, 'MANAGE_ROLES'),
      canManageChannels: has(perms, 'MANAGE_CHANNELS'),
      canManageMembers: has(perms, 'MANAGE_MEMBERS'),
      canKick: has(perms, 'KICK_MEMBERS'),
      canBan: has(perms, 'BAN_MEMBERS'),
      canModerateMembers: has(perms, 'MODERATE_MEMBERS'),
      canManageMessages: has(perms, 'MANAGE_MESSAGES'),
      canManageBots: has(perms, 'MANAGE_BOTS'),
      canManageInvites: has(perms, 'MANAGE_INVITES') || has(perms, 'CREATE_INVITES'),
      canManageBoosts: has(perms, 'MANAGE_BOOSTS'),
      canViewAudit: has(perms, 'VIEW_AUDIT_LOG'),
      isAdmin: has(perms, 'ADMINISTRATOR'),
    },
    roles,
    categories,
    channels,
    members,
    bots: botCatalogue,
    boosts: {
      count: boostRows.length,
      level: server.boost_level,
      boosters: boostRows.map((b) => ({ userId: b.user_id, displayName: b.display_name, username: b.username })),
      meBoosting: boostRows.some((b) => b.user_id === viewerId),
    },
    invites,
    bans,
  };
}

/* ------------------------------ server scaffolding ------------------------- */

export function createServerForUser(userId, { name, iconFileId = null, bannerFileId = null }) {
  const ts = Date.now();
  return transaction(() => {
    const { lastId: serverId } = run(
      'INSERT INTO servers (name, description, owner_id, icon_file_id, banner_file_id, boost_level, created_at) VALUES (?,?,?,?,?,0,?)',
      [cleanText(name, 60) || 'VELORIX Server', '', userId, iconFileId, bannerFileId, ts]
    );
    run('INSERT INTO server_members (server_id, user_id, nickname, joined_at, timeout_until) VALUES (?,?,?,?,0)', [serverId, userId, '', ts]);
    const { lastId: everyoneId } = run(
      'INSERT INTO roles (server_id, name, color, position, permissions, is_everyone, is_booster, created_at) VALUES (?,?,?,?,?,1,0,?)',
      [serverId, '@everyone', '#9aa0aa', 0, String(DEFAULT_EVERYONE_PERMISSIONS), ts]
    );
    run(
      'INSERT INTO roles (server_id, name, color, position, permissions, is_everyone, is_booster, created_at) VALUES (?,?,?,?,?,0,0,?)',
      [serverId, 'Moderator', '#c9a227', 2, String(P.VIEW_CHANNEL | P.SEND_MESSAGES | P.MANAGE_MESSAGES | P.KICK_MEMBERS | P.MODERATE_MEMBERS | P.VIEW_AUDIT_LOG | P.ADD_REACTIONS | P.CONNECT | P.SPEAK), ts]
    );
    run(
      'INSERT INTO roles (server_id, name, color, position, permissions, is_everyone, is_booster, created_at) VALUES (?,?,?,?,?,0,0,?)',
      [serverId, 'Member', '#e8e8ec', 1, String(DEFAULT_EVERYONE_PERMISSIONS), ts]
    );
    const { lastId: boosterRoleId } = run(
      'INSERT INTO roles (server_id, name, color, position, permissions, is_everyone, is_booster, created_at) VALUES (?,?,?,?,?,0,1,?)',
      [serverId, 'Booster', '#f6d67a', 1, String(DEFAULT_BOOSTER_PERMISSIONS), ts]
    );
    const { lastId: categoryId } = run('INSERT INTO categories (server_id, name, position) VALUES (?,?,0)', [serverId, 'General']);
    run('INSERT INTO channels (server_id, category_id, name, type, position, topic, is_private, created_at) VALUES (?,?,?,?,?,?,0,?)', [
      serverId,
      categoryId,
      'general',
      'text',
      0,
      'Welcome to VELORIX',
      ts,
    ]);
    run('INSERT INTO channels (server_id, category_id, name, type, position, topic, is_private, created_at) VALUES (?,?,?,?,?,?,0,?)', [
      serverId,
      categoryId,
      'Lounge',
      'voice',
      1,
      '',
      ts,
    ]);
    const code = uniqueInviteCode();
    run('INSERT INTO invites (code, server_id, created_by, max_uses, uses, expires_at, created_at) VALUES (?,?,?,0,0,0,?)', [code, serverId, userId, ts]);
    const memberRole = get('SELECT id FROM roles WHERE server_id = ? AND name = ? AND is_everyone = 0', [serverId, 'Member']);
    if (memberRole) run('INSERT INTO member_roles (server_id, user_id, role_id) VALUES (?,?,?)', [serverId, userId, memberRole.id]);
    writeAudit(serverId, userId, 'server_create', cleanText(name, 60), {});
    return { serverId, boosterRoleId, everyoneId, categoryId };
  });
}

export function recalcBoostLevel(serverId) {
  const count = Number(get('SELECT COUNT(*) AS c FROM boosts WHERE server_id = ?', [serverId]).c);
  const level = Math.min(3, count);
  run('UPDATE servers SET boost_level = ? WHERE id = ?', [level, serverId]);
  return { count, level };
}

export function bumpServer(serverId, type = 'server_update') {
  emitToServer(serverId, { t: type });
}

export function canGrantPermissions(actorPerms, requested) {
  const perms = toBig(actorPerms);
  if ((perms & P.ADMINISTRATOR) !== 0n) return true;
  return (toBig(requested) & ~perms) === 0n;
}

export { ALL_PERMISSIONS, P };
