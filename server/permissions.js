import { all, get } from './db.js';

/**
 * Permission catalogue. Bits are stored as decimal strings so they survive
 * SQLite numeric limits and are never trusted from the client.
 */
export const PERMISSION_LIST = [
  { key: 'ADMINISTRATOR', bit: 1n << 0n, group: 'general', en: 'Administrator', ar: 'مدير عام', hint: 'Grants every permission and bypasses channel overwrites.' },
  { key: 'VIEW_AUDIT_LOG', bit: 1n << 1n, group: 'general', en: 'View Audit Log', ar: 'عرض سجل التدقيق' },
  { key: 'MANAGE_SERVER', bit: 1n << 2n, group: 'general', en: 'Manage Server', ar: 'إدارة السيرفر' },
  { key: 'MANAGE_ROLES', bit: 1n << 3n, group: 'general', en: 'Manage Roles', ar: 'إدارة الرتب' },
  { key: 'MANAGE_CHANNELS', bit: 1n << 4n, group: 'general', en: 'Manage Channels', ar: 'إدارة القنوات' },
  { key: 'MANAGE_BOTS', bit: 1n << 5n, group: 'general', en: 'Manage Bots', ar: 'إدارة البوتات' },
  { key: 'MANAGE_BOOSTS', bit: 1n << 6n, group: 'general', en: 'Manage Boosts', ar: 'إدارة الدعم' },
  { key: 'MANAGE_INVITES', bit: 1n << 7n, group: 'general', en: 'Manage Invites', ar: 'إدارة الدعوات' },
  { key: 'MANAGE_MEMBERS', bit: 1n << 8n, group: 'moderation', en: 'Manage Members', ar: 'إدارة الأعضاء' },
  { key: 'KICK_MEMBERS', bit: 1n << 9n, group: 'moderation', en: 'Kick Members', ar: 'طرد الأعضاء' },
  { key: 'BAN_MEMBERS', bit: 1n << 10n, group: 'moderation', en: 'Ban Members', ar: 'حظر الأعضاء' },
  { key: 'MANAGE_MESSAGES', bit: 1n << 11n, group: 'moderation', en: 'Manage Messages', ar: 'إدارة الرسائل' },
  { key: 'MODERATE_MEMBERS', bit: 1n << 12n, group: 'moderation', en: 'Timeout Members', ar: 'إسكات الأعضاء مؤقتاً' },
  { key: 'VIEW_CHANNEL', bit: 1n << 13n, group: 'text', en: 'View Channels', ar: 'عرض القنوات' },
  { key: 'SEND_MESSAGES', bit: 1n << 14n, group: 'text', en: 'Send Messages', ar: 'إرسال الرسائل' },
  { key: 'ATTACH_FILES', bit: 1n << 15n, group: 'text', en: 'Attach Files', ar: 'إرفاق الملفات' },
  { key: 'ADD_REACTIONS', bit: 1n << 16n, group: 'text', en: 'Add Reactions', ar: 'إضافة التفاعلات' },
  { key: 'MENTION_EVERYONE', bit: 1n << 17n, group: 'text', en: 'Mention Everyone', ar: 'منشن الجميع' },
  { key: 'EMBED_LINKS', bit: 1n << 18n, group: 'text', en: 'Embed Links', ar: 'تضمين الروابط' },
  { key: 'CONNECT', bit: 1n << 19n, group: 'voice', en: 'Connect to Voice', ar: 'الاتصال بالصوت' },
  { key: 'SPEAK', bit: 1n << 20n, group: 'voice', en: 'Speak', ar: 'التحدث' },
  { key: 'CREATE_INVITES', bit: 1n << 21n, group: 'general', en: 'Create Invites', ar: 'إنشاء الدعوات' },
  { key: 'MANAGE_INTEGRATIONS', bit: 1n << 22n, group: 'general', en: 'Manage Integrations', ar: 'إدارة التكاملات' },
  { key: 'MANAGE_WEBHOOKS', bit: 1n << 23n, group: 'general', en: 'Manage Webhooks', ar: 'إدارة الويب هوك' },
  { key: 'MANAGE_EVENTS', bit: 1n << 24n, group: 'general', en: 'Manage Events', ar: 'إدارة الأحداث' },
  { key: 'CHANGE_NICKNAME', bit: 1n << 25n, group: 'moderation', en: 'Change Nickname', ar: 'تغيير اللقب' },
  { key: 'MANAGE_NICKNAMES', bit: 1n << 26n, group: 'moderation', en: 'Manage Nicknames', ar: 'إدارة الألقاب' },
  { key: 'DELETE_MESSAGES', bit: 1n << 27n, group: 'moderation', en: 'Delete Messages', ar: 'حذف الرسائل' },
  { key: 'USE_EXTERNAL_EMOJIS', bit: 1n << 28n, group: 'text', en: 'Use External Emojis', ar: 'استخدام إيموجي خارجي' },
  { key: 'MANAGE_THREADS', bit: 1n << 29n, group: 'text', en: 'Manage Threads', ar: 'إدارة المواضيع' },
  { key: 'READ_MESSAGE_HISTORY', bit: 1n << 30n, group: 'text', en: 'Read Message History', ar: 'قراءة سجل الرسائل' },
  { key: 'VIDEO', bit: 1n << 31n, group: 'voice', en: 'Video', ar: 'الفيديو' },
  { key: 'MUTE_MEMBERS', bit: 1n << 32n, group: 'voice', en: 'Mute Members', ar: 'كتم الأعضاء' },
  { key: 'DEAFEN_MEMBERS', bit: 1n << 33n, group: 'voice', en: 'Deafen Members', ar: 'إصمام الأعضاء' },
  { key: 'MOVE_MEMBERS', bit: 1n << 34n, group: 'voice', en: 'Move Members', ar: 'نقل الأعضاء' },
  { key: 'MANAGE_VOICE_CHANNELS', bit: 1n << 35n, group: 'voice', en: 'Manage Voice Channels', ar: 'إدارة القنوات الصوتية' },
];

export const P = Object.fromEntries(PERMISSION_LIST.map((p) => [p.key, p.bit]));

export const ALL_PERMISSIONS = PERMISSION_LIST.reduce((acc, p) => acc | p.bit, 0n);

export const DEFAULT_EVERYONE_PERMISSIONS =
  P.VIEW_CHANNEL |
  P.SEND_MESSAGES |
  P.ATTACH_FILES |
  P.ADD_REACTIONS |
  P.EMBED_LINKS |
  P.CONNECT |
  P.SPEAK |
  P.CREATE_INVITES |
  P.READ_MESSAGE_HISTORY |
  P.USE_EXTERNAL_EMOJIS |
  P.CHANGE_NICKNAME;

export const DEFAULT_BOOSTER_PERMISSIONS = P.VIEW_CHANNEL | P.SEND_MESSAGES | P.ATTACH_FILES | P.ADD_REACTIONS | P.CONNECT | P.SPEAK;

const TIMEOUT_BLOCKED = P.SEND_MESSAGES | P.ATTACH_FILES | P.ADD_REACTIONS | P.SPEAK;

export function toBig(value) {
  if (typeof value === 'bigint') return value;
  if (value === null || value === undefined || value === '') return 0n;
  try {
    return BigInt(String(value));
  } catch {
    return 0n;
  }
}

export function has(perms, key) {
  const bit = typeof key === 'bigint' ? key : P[key];
  if (!bit) return false;
  const p = toBig(perms);
  return (p & P.ADMINISTRATOR) !== 0n || (p & bit) !== 0n;
}

export function hasAny(perms, keys) {
  return keys.some((k) => has(perms, k));
}

export function parsePermissions(input) {
  if (input === undefined || input === null) return 0n;
  if (typeof input === 'bigint') return input;
  if (Array.isArray(input)) {
    let bits = 0n;
    for (const key of input) {
      if (typeof key === 'string' && P[key]) bits |= P[key];
      else if (/^\d+$/.test(String(key))) bits |= BigInt(key);
    }
    return bits;
  }
  if (typeof input === 'object') {
    let bits = 0n;
    for (const [key, on] of Object.entries(input)) {
      if (on && P[key]) bits |= P[key];
    }
    return bits;
  }
  return toBig(input);
}

export function permissionKeys(perms) {
  const p = toBig(perms);
  return PERMISSION_LIST.filter((item) => (p & item.bit) !== 0n).map((item) => item.key);
}

export function getMember(serverId, userId) {
  return get('SELECT * FROM server_members WHERE server_id = ? AND user_id = ?', [serverId, userId]);
}

export function getServer(serverId) {
  return get('SELECT * FROM servers WHERE id = ?', [serverId]);
}

export function everyoneRole(serverId) {
  return get('SELECT * FROM roles WHERE server_id = ? AND is_everyone = 1', [serverId]);
}

export function memberRoleIds(serverId, userId) {
  return all('SELECT role_id FROM member_roles WHERE server_id = ? AND user_id = ?', [serverId, userId]).map((r) => r.role_id);
}

export function memberRoles(serverId, userId) {
  return all(
    `SELECT r.* FROM roles r JOIN member_roles mr ON mr.role_id = r.id
     WHERE mr.server_id = ? AND mr.user_id = ? ORDER BY r.position DESC`,
    [serverId, userId]
  );
}

export function highestRolePosition(serverId, userId) {
  const roles = memberRoles(serverId, userId);
  const everyone = everyoneRole(serverId);
  const positions = roles.filter((r) => !r.is_everyone).map((r) => r.position);
  return positions.length ? Math.max(...positions) : everyone ? everyone.position : 0;
}

/** Base guild permissions for a member (no channel overwrites applied). */
export function serverPermissions(serverId, userId) {
  const server = getServer(serverId);
  if (!server) return { perms: 0n, member: null, server: null, isOwner: false };
  if (server.owner_id === userId) return { perms: ALL_PERMISSIONS, member: getMember(serverId, userId), server, isOwner: true };
  const member = getMember(serverId, userId);
  if (!member) return { perms: 0n, member: null, server, isOwner: false };

  const everyone = everyoneRole(serverId);
  let perms = everyone ? toBig(everyone.permissions) : 0n;
  for (const role of memberRoles(serverId, userId)) {
    if (role.is_everyone) continue;
    perms |= toBig(role.permissions);
  }
  if ((perms & P.ADMINISTRATOR) !== 0n) perms = ALL_PERMISSIONS;
  if (member.timeout_until && member.timeout_until > Date.now()) {
    perms &= ~TIMEOUT_BLOCKED;
  }
  return { perms, member, server, isOwner: false };
}

/** Effective permissions inside a specific channel, applying overwrites in order. */
export function channelPermissions(serverId, userId, channelId) {
  const base = serverPermissions(serverId, userId);
  if (!base.member) return { ...base, channelPerms: 0n };
  if (base.isOwner || (base.perms & P.ADMINISTRATOR) !== 0n) {
    return { ...base, channelPerms: ALL_PERMISSIONS };
  }
  const channel = get('SELECT * FROM channels WHERE id = ? AND server_id = ?', [channelId, serverId]);
  if (!channel) return { ...base, channelPerms: 0n, channel: null };

  const categoryOverwrites = channel.category_id
    ? all('SELECT * FROM category_overwrites WHERE category_id = ?', [channel.category_id])
    : [];
  const channelOverwrites = all('SELECT * FROM channel_overwrites WHERE channel_id = ?', [channelId]);
  const overwrites = [...categoryOverwrites, ...channelOverwrites];
  let perms = base.perms;
  const everyone = everyoneRole(serverId);
  if (everyone) {
    for (const ow of overwrites) {
      if (ow.target_type === 'role' && ow.target_id === everyone.id) perms = (perms & ~toBig(ow.deny)) | toBig(ow.allow);
    }
  }
  const roleIds = new Set(memberRoleIds(serverId, userId));
  for (const ow of overwrites) {
    if (ow.target_type !== 'role' || !roleIds.has(ow.target_id)) continue;
    perms = (perms & ~toBig(ow.deny)) | toBig(ow.allow);
  }
  for (const ow of overwrites) {
    if (ow.target_type !== 'member' || ow.target_id !== userId) continue;
    perms = (perms & ~toBig(ow.deny)) | toBig(ow.allow);
  }

  const category = channel.category_id ? get('SELECT is_private FROM categories WHERE id = ?', [channel.category_id]) : null;
  if (channel.is_private || (category && category.is_private)) {
    // Private channels/categories require an explicit allow from a role or the member.
    const allowBits = overwrites.reduce((acc, o) => acc | toBig(o.allow), 0n);
    if ((allowBits & P.VIEW_CHANNEL) === 0n) perms &= ~P.VIEW_CHANNEL;
  }
  return { ...base, channel, channelPerms: perms };
}

export function can(serverId, userId, permission) {
  const { perms } = serverPermissions(serverId, userId);
  return has(perms, permission);
}

export function canInChannel(serverId, userId, channelId, permission) {
  const { channelPerms, member } = channelPermissions(serverId, userId, channelId);
  if (!member) return false;
  return has(channelPerms, permission);
}

/** Higher role position required to modify a target member (owner always wins). */
export function canActOnMember(serverId, actorId, targetId) {
  const server = getServer(serverId);
  if (!server) return false;
  if (server.owner_id === actorId) return true;
  if (server.owner_id === targetId) return false;
  const actor = highestRolePosition(serverId, actorId);
  const target = highestRolePosition(serverId, targetId);
  return actor > target;
}
