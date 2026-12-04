import crypto from 'node:crypto';
import express from 'express';
import { all, get, run, transaction } from '../db.js';
import { hashPassword, publicUser, requireAuth, verifyPassword } from '../auth.js';
import {
  auditPayload,
  cleanText,
  creditWallet,
  debitWallet,
  httpError,
  notifyUser,
  walletBalance,
  writeAudit,
} from '../core.js';
import { has, memberRoleIds, serverPermissions } from '../permissions.js';
import { emitToServer, emitToUser } from '../realtime.js';

const router = express.Router();
export const publicRouter = express.Router();

const STATUSES = new Set(['online', 'idle', 'dnd', 'offline']);
const MAX_GROUP = 10;

/* ------------------------------- helpers ---------------------------------- */

function parseJson(value, fallback) {
  try {
    const parsed = JSON.parse(value || '');
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

/**
 * The earliest registered account owns platform administration so the admin
 * tools are usable without a separate provisioning step.
 */
export function ensureFounderAdmin() {
  const existing = get('SELECT id FROM users WHERE is_admin = 1 LIMIT 1');
  if (existing) return existing.id;
  const founder = get('SELECT id FROM users ORDER BY id ASC LIMIT 1');
  if (!founder) return null;
  run('UPDATE users SET is_admin = 1 WHERE id = ?', [founder.id]);
  return founder.id;
}

function requireServer(serverId, userId, permission = null) {
  const id = Number(serverId);
  if (!Number.isInteger(id)) throw httpError(400, 'invalid_server', 'Invalid server id.');
  const ctx = serverPermissions(id, userId);
  if (!ctx.member) throw httpError(403, 'not_a_member', 'You are not a member of this server.');
  if (permission && !has(ctx.perms, permission) && !ctx.isOwner) {
    throw httpError(403, 'missing_permission', 'You do not have permission to do that.');
  }
  return { ...ctx, server: get('SELECT * FROM servers WHERE id = ?', [id]) };
}

function isBlocked(a, b) {
  return !!get('SELECT id FROM user_blocks WHERE (user_id = ? AND blocked_id = ?) OR (user_id = ? AND blocked_id = ?)', [a, b, b, a]);
}

function blockedIds(userId) {
  return new Set(
    all('SELECT blocked_id AS id FROM user_blocks WHERE user_id = ? UNION SELECT user_id AS id FROM user_blocks WHERE blocked_id = ?', [
      userId,
      userId,
    ]).map((r) => Number(r.id))
  );
}

function settingsPayload(userId) {
  const row = get('SELECT * FROM users WHERE id = ?', [userId]);
  if (!row) throw httpError(404, 'user_not_found', 'User not found.');
  return {
    profile: {
      ...publicUser(row),
      status: row.status || 'online',
      customStatus: row.custom_status || '',
      decoration: row.decoration || '',
    },
    privacy: {
      allowFriendRequests: true,
      allowDmsFrom: 'friends',
      showOnlineStatus: true,
      ...parseJson(row.privacy, {}),
    },
    notifications: {
      messages: true,
      mentions: true,
      roleMentions: true,
      friendRequests: true,
      invites: true,
      boosts: true,
      moderation: true,
      announcements: true,
      ...parseJson(row.notification_prefs, {}),
    },
    isAdmin: !!row.is_admin,
    blocked: all(
      'SELECT u.id, u.username, u.display_name FROM user_blocks b JOIN users u ON u.id = b.blocked_id WHERE b.user_id = ?',
      [userId]
    ).map((b) => ({ id: b.id, username: b.username, displayName: b.display_name })),
  };
}

function dmPayload(channel, viewerId) {
  const members = all('SELECT u.* FROM dm_members m JOIN users u ON u.id = m.user_id WHERE m.channel_id = ? ORDER BY m.joined_at ASC', [
    channel.id,
  ]).map((u) => publicUser(u));
  const last = get('SELECT * FROM dm_messages WHERE channel_id = ? AND deleted = 0 ORDER BY id DESC LIMIT 1', [channel.id]);
  const read = get('SELECT last_read FROM dm_reads WHERE channel_id = ? AND user_id = ?', [channel.id, viewerId]);
  const unread = get(
    'SELECT COUNT(*) AS c FROM dm_messages WHERE channel_id = ? AND deleted = 0 AND id > ? AND user_id <> ?',
    [channel.id, read ? Number(read.last_read) : 0, viewerId]
  );
  return {
    id: channel.id,
    kind: channel.kind,
    name: channel.name || '',
    ownerId: channel.owner_id,
    iconUrl: channel.icon_file_id ? `/api/files/${channel.icon_file_id}` : null,
    createdAt: channel.created_at,
    members,
    lastMessage: last ? { id: last.id, content: last.content, createdAt: last.created_at, userId: last.user_id } : null,
    unread: Number(unread.c),
  };
}

function requireDmMember(channelId, userId) {
  const channel = get('SELECT * FROM dm_channels WHERE id = ?', [Number(channelId)]);
  if (!channel) throw httpError(404, 'dm_not_found', 'Conversation not found.');
  const member = get('SELECT * FROM dm_members WHERE channel_id = ? AND user_id = ?', [channel.id, userId]);
  if (!member) throw httpError(403, 'not_a_member', 'You are not part of this conversation.');
  return channel;
}

function dmMessagePayload(row) {
  const author = get('SELECT * FROM users WHERE id = ?', [row.user_id]);
  let attachment = null;
  if (row.attachment_file_id) {
    const file = get('SELECT * FROM files WHERE id = ?', [row.attachment_file_id]);
    if (file) attachment = { id: file.id, name: file.name, mime: file.mime, size: file.size, url: `/api/files/${file.id}` };
  }
  return {
    id: row.id,
    channelId: row.channel_id,
    content: row.content,
    createdAt: row.created_at,
    editedAt: row.edited_at || null,
    replyTo: row.reply_to || null,
    author: publicUser(author),
    attachment,
  };
}

function logModeration(serverId, actorId, targetId, kind, detail) {
  run('INSERT INTO moderation_logs (server_id, actor_id, target_id, kind, detail, created_at) VALUES (?,?,?,?,?,?)', [
    serverId,
    actorId,
    targetId,
    kind,
    cleanText(detail, 300),
    Date.now(),
  ]);
}

/* ------------------------- profile & account settings ---------------------- */

router.get('/me/settings', requireAuth, (req, res) => {
  ensureFounderAdmin();
  res.json(settingsPayload(req.user.id));
});

router.patch('/me/profile', requireAuth, (req, res) => {
  const body = req.body || {};
  const sets = [];
  const params = [];
  if (body.displayName !== undefined) {
    const name = cleanText(body.displayName, 40);
    if (name.length < 2) throw httpError(400, 'invalid_display_name', 'Display name must be at least 2 characters.');
    sets.push('display_name = ?');
    params.push(name);
  }
  if (body.username !== undefined) {
    const username = cleanText(body.username, 32).toLowerCase();
    if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
      throw httpError(400, 'invalid_username', 'Username must be 3-32 characters (a-z, 0-9, . _ -).');
    }
    if (get('SELECT id FROM users WHERE username = ? AND id <> ?', [username, req.user.id])) {
      throw httpError(409, 'username_taken', 'That username is already taken.');
    }
    sets.push('username = ?');
    params.push(username);
  }
  if (body.bio !== undefined) {
    sets.push('bio = ?');
    params.push(cleanText(body.bio, 500));
  }
  if (body.status !== undefined) {
    const status = String(body.status);
    if (!STATUSES.has(status)) throw httpError(400, 'invalid_status', 'Unknown presence status.');
    sets.push('status = ?');
    params.push(status);
  }
  if (body.customStatus !== undefined) {
    sets.push('custom_status = ?');
    params.push(cleanText(body.customStatus, 120));
  }
  if (body.locale !== undefined) {
    sets.push('locale = ?');
    params.push(String(body.locale) === 'ar' ? 'ar' : 'en');
  }
  if (body.avatarFileId !== undefined) {
    sets.push('avatar_file_id = ?');
    params.push(body.avatarFileId ? Number(body.avatarFileId) : null);
  }
  if (body.bannerFileId !== undefined) {
    sets.push('banner_file_id = ?');
    params.push(body.bannerFileId ? Number(body.bannerFileId) : null);
  }
  if (body.decoration !== undefined) {
    sets.push('decoration = ?');
    params.push(cleanText(body.decoration, 40));
  }
  if (!sets.length) return res.json(settingsPayload(req.user.id));
  params.push(req.user.id);
  run(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, params);
  if (body.status !== undefined) emitToUser(req.user.id, { t: 'presence', status: body.status });
  res.json(settingsPayload(req.user.id));
});

router.patch('/me/privacy', requireAuth, (req, res) => {
  const body = req.body || {};
  const current = { ...parseJson(req.user.privacy, {}) };
  for (const key of ['allowFriendRequests', 'showOnlineStatus']) {
    if (body[key] !== undefined) current[key] = typeof body[key] === 'boolean' ? body[key] : body[key] === 'true';
  }
  if (body.allowDmsFrom !== undefined) {
    const value = String(body.allowDmsFrom);
    if (!['everyone', 'friends', 'none'].includes(value)) throw httpError(400, 'invalid_dm_privacy', 'Choose everyone, friends or none.');
    current.allowDmsFrom = value;
  }
  if (current.allowDmsFrom && !['everyone', 'friends', 'none'].includes(current.allowDmsFrom)) current.allowDmsFrom = 'friends';
  run('UPDATE users SET privacy = ? WHERE id = ?', [JSON.stringify(current), req.user.id]);
  res.json(settingsPayload(req.user.id));
});

router.patch('/me/notifications', requireAuth, (req, res) => {
  const body = req.body || {};
  const current = { ...parseJson(req.user.notification_prefs, {}) };
  for (const key of ['messages', 'mentions', 'roleMentions', 'friendRequests', 'invites', 'boosts', 'moderation', 'announcements']) {
    if (body[key] !== undefined) current[key] = !!body[key];
  }
  run('UPDATE users SET notification_prefs = ? WHERE id = ?', [JSON.stringify(current), req.user.id]);
  res.json(settingsPayload(req.user.id));
});

router.post('/me/password', requireAuth, (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!verifyPassword(currentPassword, req.user.password_hash)) {
    throw httpError(403, 'invalid_password', 'Your current password is incorrect.');
  }
  if (!newPassword || String(newPassword).length < 8) {
    throw httpError(400, 'weak_password', 'New password must be at least 8 characters.');
  }
  run('UPDATE users SET password_hash = ? WHERE id = ?', [hashPassword(newPassword), req.user.id]);
  run('DELETE FROM sessions WHERE user_id = ? AND token <> ?', [req.user.id, req.token]);
  writeAudit(null, req.user.id, 'password_change', req.user.username, {});
  res.json({ ok: true, sessionsRevoked: true });
});

router.get('/me/sessions', requireAuth, (req, res) => {
  const rows = all('SELECT token, created_at, expires_at FROM sessions WHERE user_id = ? ORDER BY created_at DESC', [req.user.id]);
  res.json({
    sessions: rows.map((r) => ({
      id: crypto.createHash('sha256').update(r.token).digest('hex').slice(0, 12),
      current: r.token === req.token,
      createdAt: r.created_at,
      expiresAt: r.expires_at,
    })),
  });
});

router.delete('/me/sessions', requireAuth, (req, res) => {
  run('DELETE FROM sessions WHERE user_id = ? AND token <> ?', [req.user.id, req.token]);
  res.json({ ok: true });
});

/* ------------------------------- blocking --------------------------------- */

router.post('/users/:id/block', requireAuth, (req, res) => {
  const targetId = Number(req.params.id);
  if (targetId === req.user.id) throw httpError(400, 'invalid_target', 'You cannot block yourself.');
  if (!get('SELECT id FROM users WHERE id = ?', [targetId])) throw httpError(404, 'user_not_found', 'User not found.');
  if (!get('SELECT id FROM user_blocks WHERE user_id = ? AND blocked_id = ?', [req.user.id, targetId])) {
    run('INSERT INTO user_blocks (user_id, blocked_id, created_at) VALUES (?,?,?)', [req.user.id, targetId, Date.now()]);
  }
  run(
    "UPDATE friendships SET status = 'blocked' WHERE (requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?)",
    [req.user.id, targetId, targetId, req.user.id]
  );
  res.json(settingsPayload(req.user.id));
});

router.delete('/users/:id/block', requireAuth, (req, res) => {
  run('DELETE FROM user_blocks WHERE user_id = ? AND blocked_id = ?', [req.user.id, Number(req.params.id)]);
  res.json(settingsPayload(req.user.id));
});

/* ----------------------------- direct messages ---------------------------- */

router.get('/dms', requireAuth, (req, res) => {
  const rows = all(
    'SELECT c.* FROM dm_channels c JOIN dm_members m ON m.channel_id = c.id WHERE m.user_id = ? ORDER BY c.id DESC',
    [req.user.id]
  );
  res.json({ dms: rows.map((c) => dmPayload(c, req.user.id)) });
});

router.post('/dms', requireAuth, (req, res) => {
  const body = req.body || {};
  const ids = Array.isArray(body.userIds)
    ? [...new Set(body.userIds.map(Number).filter((n) => Number.isInteger(n) && n !== req.user.id))]
    : [];
  const single = Number(body.userId);
  if (Number.isInteger(single) && single !== req.user.id && !ids.includes(single)) ids.push(single);
  if (!ids.length) throw httpError(400, 'no_recipients', 'Choose at least one person to message.');
  if (ids.length > MAX_GROUP) throw httpError(400, 'too_many_members', `Group conversations support up to ${MAX_GROUP} people.`);

  for (const id of ids) {
    const target = get('SELECT * FROM users WHERE id = ?', [id]);
    if (!target) throw httpError(404, 'user_not_found', 'One of the selected users no longer exists.');
    if (isBlocked(req.user.id, id)) throw httpError(403, 'blocked', 'You cannot message this user.');
    if (ids.length === 1) {
      const privacy = parseJson(target.privacy, {});
      const allow = privacy.allowDmsFrom || 'friends';
      if (allow === 'none') throw httpError(403, 'dms_disabled', 'This user does not accept direct messages.');
      if (allow === 'friends') {
        const friendship = get(
          "SELECT id FROM friendships WHERE status = 'accepted' AND ((requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?))",
          [req.user.id, id, id, req.user.id]
        );
        if (!friendship) throw httpError(403, 'friends_only', 'This user only accepts messages from friends.');
      }
    }
  }

  if (ids.length === 1) {
    const existing = get(
      `SELECT c.* FROM dm_channels c
        JOIN dm_members a ON a.channel_id = c.id AND a.user_id = ?
        JOIN dm_members b ON b.channel_id = c.id AND b.user_id = ?
       WHERE c.kind = 'direct' LIMIT 1`,
      [req.user.id, ids[0]]
    );
    if (existing) return res.json({ dm: dmPayload(existing, req.user.id) });
  }

  const ts = Date.now();
  const channel = transaction(() => {
    const { lastId } = run('INSERT INTO dm_channels (kind, name, owner_id, created_at) VALUES (?,?,?,?)', [
      ids.length === 1 ? 'direct' : 'group',
      ids.length === 1 ? '' : cleanText(body.name, 60) || 'Group chat',
      req.user.id,
      ts,
    ]);
    run('INSERT INTO dm_members (channel_id, user_id, joined_at) VALUES (?,?,?)', [lastId, req.user.id, ts]);
    for (const id of ids) run('INSERT INTO dm_members (channel_id, user_id, joined_at) VALUES (?,?,?)', [lastId, id, ts]);
    return get('SELECT * FROM dm_channels WHERE id = ?', [lastId]);
  });

  for (const id of ids) emitToUser(id, { t: 'dm_new', dmId: channel.id });
  res.status(201).json({ dm: dmPayload(channel, req.user.id) });
});

router.get('/dms/:id/messages', requireAuth, (req, res) => {
  const channel = requireDmMember(req.params.id, req.user.id);
  const rows = all('SELECT * FROM dm_messages WHERE channel_id = ? AND deleted = 0 ORDER BY id ASC LIMIT 200', [channel.id]);
  res.json({ dm: dmPayload(channel, req.user.id), messages: rows.map(dmMessagePayload) });
});

router.post('/dms/:id/messages', requireAuth, (req, res) => {
  const channel = requireDmMember(req.params.id, req.user.id);
  const content = cleanText(req.body?.content, 4000);
  const attachmentFileId = req.body?.attachmentFileId ? Number(req.body.attachmentFileId) : null;
  if (!content && !attachmentFileId) throw httpError(400, 'empty_message', 'Write a message first.');
  const members = all('SELECT user_id FROM dm_members WHERE channel_id = ?', [channel.id]).map((m) => Number(m.user_id));
  for (const memberId of members) {
    if (memberId !== req.user.id && isBlocked(req.user.id, memberId)) {
      throw httpError(403, 'blocked', 'This conversation is blocked.');
    }
  }
  const { lastId } = run(
    'INSERT INTO dm_messages (channel_id, user_id, content, attachment_file_id, reply_to, created_at) VALUES (?,?,?,?,?,?)',
    [channel.id, req.user.id, content, attachmentFileId, req.body?.replyTo ? Number(req.body.replyTo) : null, Date.now()]
  );
  run('INSERT INTO dm_reads (channel_id, user_id, last_read) VALUES (?,?,?) ON CONFLICT(channel_id, user_id) DO UPDATE SET last_read = ?', [
    channel.id,
    req.user.id,
    lastId,
    lastId,
  ]);
  const payload = dmMessagePayload(get('SELECT * FROM dm_messages WHERE id = ?', [lastId]));
  for (const memberId of members) {
    emitToUser(memberId, { t: 'dm_message', dmId: channel.id, message: payload });
    if (memberId !== req.user.id) {
      const prefs = parseJson(get('SELECT notification_prefs FROM users WHERE id = ?', [memberId])?.notification_prefs, {});
      if (prefs.messages !== false) {
        notifyUser(memberId, { kind: 'message', title: req.user.display_name, body: content.slice(0, 140) || 'Sent an attachment' });
      }
    }
  }
  res.status(201).json({ message: payload });
});

router.patch('/dms/:id/messages/:mid', requireAuth, (req, res) => {
  const channel = requireDmMember(req.params.id, req.user.id);
  const row = get('SELECT * FROM dm_messages WHERE id = ? AND channel_id = ? AND deleted = 0', [
    Number(req.params.mid),
    channel.id,
  ]);
  if (!row) throw httpError(404, 'message_not_found', 'Message not found.');
  if (row.user_id !== req.user.id) throw httpError(403, 'not_author', 'You can only edit your own messages.');
  const content = cleanText(req.body?.content, 4000);
  if (!content) throw httpError(400, 'empty_message', 'Message cannot be empty.');
  run('UPDATE dm_messages SET content = ?, edited_at = ? WHERE id = ?', [content, Date.now(), row.id]);
  const payload = dmMessagePayload(get('SELECT * FROM dm_messages WHERE id = ?', [row.id]));
  for (const m of all('SELECT user_id FROM dm_members WHERE channel_id = ?', [channel.id])) {
    emitToUser(m.user_id, { t: 'dm_edit', dmId: channel.id, message: payload });
  }
  res.json({ message: payload });
});

router.delete('/dms/:id/messages/:mid', requireAuth, (req, res) => {
  const channel = requireDmMember(req.params.id, req.user.id);
  const row = get('SELECT * FROM dm_messages WHERE id = ? AND channel_id = ? AND deleted = 0', [
    Number(req.params.mid),
    channel.id,
  ]);
  if (!row) throw httpError(404, 'message_not_found', 'Message not found.');
  if (row.user_id !== req.user.id && channel.owner_id !== req.user.id) {
    throw httpError(403, 'not_author', 'You can only delete your own messages.');
  }
  run('UPDATE dm_messages SET deleted = 1, content = ? WHERE id = ?', ['', row.id]);
  for (const m of all('SELECT user_id FROM dm_members WHERE channel_id = ?', [channel.id])) {
    emitToUser(m.user_id, { t: 'dm_delete', dmId: channel.id, messageId: row.id });
  }
  res.json({ ok: true });
});

router.post('/dms/:id/read', requireAuth, (req, res) => {
  const channel = requireDmMember(req.params.id, req.user.id);
  const last = get('SELECT id FROM dm_messages WHERE channel_id = ? ORDER BY id DESC LIMIT 1', [channel.id]);
  const lastId = last ? Number(last.id) : 0;
  run('INSERT INTO dm_reads (channel_id, user_id, last_read) VALUES (?,?,?) ON CONFLICT(channel_id, user_id) DO UPDATE SET last_read = ?', [
    channel.id,
    req.user.id,
    lastId,
    lastId,
  ]);
  res.json({ ok: true, lastRead: lastId });
});

router.post('/dms/:id/members', requireAuth, (req, res) => {
  const channel = requireDmMember(req.params.id, req.user.id);
  if (channel.kind !== 'group') throw httpError(400, 'not_group', 'Only group conversations can gain members.');
  if (channel.owner_id !== req.user.id) throw httpError(403, 'not_owner', 'Only the conversation owner can add members.');
  const addId = Number(req.body?.userId);
  if (!Number.isInteger(addId)) throw httpError(400, 'invalid_user', 'Choose a user to add.');
  const count = Number(get('SELECT COUNT(*) AS c FROM dm_members WHERE channel_id = ?', [channel.id]).c);
  if (count >= MAX_GROUP) throw httpError(400, 'group_full', `Group conversations support up to ${MAX_GROUP} people.`);
  if (!get('SELECT id FROM dm_members WHERE channel_id = ? AND user_id = ?', [channel.id, addId])) {
    run('INSERT INTO dm_members (channel_id, user_id, joined_at) VALUES (?,?,?)', [channel.id, addId, Date.now()]);
    emitToUser(addId, { t: 'dm_new', dmId: channel.id });
  }
  res.json({ dm: dmPayload(channel, req.user.id) });
});

router.post('/dms/:id/leave', requireAuth, (req, res) => {
  const channel = requireDmMember(req.params.id, req.user.id);
  run('DELETE FROM dm_members WHERE channel_id = ? AND user_id = ?', [channel.id, req.user.id]);
  run('DELETE FROM dm_reads WHERE channel_id = ? AND user_id = ?', [channel.id, req.user.id]);
  if (channel.kind === 'group' && channel.owner_id === req.user.id) {
    const next = get('SELECT user_id FROM dm_members WHERE channel_id = ? ORDER BY joined_at ASC LIMIT 1', [channel.id]);
    if (next) run('UPDATE dm_channels SET owner_id = ? WHERE id = ?', [next.user_id, channel.id]);
  }
  res.json({ ok: true });
});

/* -------------------------------- discovery -------------------------------- */

router.get('/discover', requireAuth, (req, res) => {
  const q = cleanText(req.query.q, 60).toLowerCase();
  const rows = all(
    "SELECT * FROM servers WHERE discoverable = 1 AND visibility = 'public' ORDER BY verified DESC, boost_level DESC, id ASC LIMIT 60"
  ).filter(
    (s) => !q || s.name.toLowerCase().includes(q) || (s.description || '').toLowerCase().includes(q)
  );
  const blocked = blockedIds(req.user.id);
  res.json({
    servers: rows.map((s) => {
      const memberCount = Number(get('SELECT COUNT(*) AS c FROM server_members WHERE server_id = ?', [s.id]).c);
      const online = all(
        "SELECT u.id FROM server_members m JOIN users u ON u.id = m.user_id WHERE m.server_id = ? AND u.status <> 'offline'",
        [s.id]
      ).filter((u) => !blocked.has(Number(u.id))).length;
      return {
        id: s.id,
        name: s.name,
        description: s.description || '',
        iconUrl: s.icon_file_id ? `/api/files/${s.icon_file_id}` : null,
        bannerUrl: s.banner_file_id ? `/api/files/${s.banner_file_id}` : null,
        language: s.language,
        verified: !!s.verified,
        boostLevel: s.boost_level,
        memberCount,
        onlineCount: online,
        joined: !!get('SELECT id FROM server_members WHERE server_id = ? AND user_id = ?', [s.id, req.user.id]),
      };
    }),
  });
});

router.post('/discover/:id/join', requireAuth, (req, res) => {
  const serverId = Number(req.params.id);
  const server = get("SELECT * FROM servers WHERE id = ? AND discoverable = 1 AND visibility = 'public'", [serverId]);
  if (!server) throw httpError(404, 'server_not_found', 'This server is not publicly discoverable.');
  if (get('SELECT id FROM bans WHERE server_id = ? AND user_id = ?', [serverId, req.user.id])) {
    throw httpError(403, 'banned', 'You are banned from this server.');
  }
  if (!get('SELECT id FROM server_members WHERE server_id = ? AND user_id = ?', [serverId, req.user.id])) {
    run('INSERT INTO server_members (server_id, user_id, nickname, joined_at, timeout_until) VALUES (?,?,?,?,0)', [
      serverId,
      req.user.id,
      '',
      Date.now(),
    ]);
    const everyone = get('SELECT id FROM roles WHERE server_id = ? AND is_everyone = 1', [serverId]);
    if (everyone) run('INSERT INTO member_roles (server_id, user_id, role_id) VALUES (?,?,?)', [serverId, req.user.id, everyone.id]);
    writeAudit(serverId, req.user.id, 'member_join_discovery', req.user.username, {});
    emitToServer(serverId, { t: 'member_join', userId: req.user.id });
  }
  res.json({ ok: true, serverId });
});

/* -------------------------- members: search & activity --------------------- */

router.get('/servers/:id/members', requireAuth, (req, res) => {
  const { server } = requireServer(req.params.id, req.user.id);
  const q = cleanText(req.query.q, 60).toLowerCase();
  const rows = all('SELECT * FROM server_members WHERE server_id = ? ORDER BY joined_at ASC', [server.id]);
  const blocked = blockedIds(req.user.id);
  const members = rows
    .map((row) => {
      const user = get('SELECT * FROM users WHERE id = ?', [row.user_id]);
      if (!user || blocked.has(Number(user.id))) return null;
      if (q && !user.username.toLowerCase().includes(q) && !user.display_name.toLowerCase().includes(q)) return null;
      const activity = get('SELECT last_seen, message_count FROM member_activity WHERE server_id = ? AND user_id = ?', [
        server.id,
        user.id,
      ]);
      return {
        id: user.id,
        username: user.username,
        displayName: row.nickname || user.display_name,
        nickname: row.nickname || '',
        avatarUrl: user.avatar_file_id ? `/api/files/${user.avatar_file_id}` : null,
        status: user.status || 'offline',
        customStatus: user.custom_status || '',
        isBot: !!user.is_bot,
        bio: user.bio || '',
        badges: parseJson(user.badges, []),
        roleIds: memberRoleIds(server.id, user.id),
        joinedAt: row.joined_at,
        timeoutUntil: row.timeout_until || 0,
        warnings: Number(get('SELECT COUNT(*) AS c FROM warnings WHERE server_id = ? AND user_id = ?', [server.id, user.id]).c),
        lastSeen: activity ? activity.last_seen : 0,
        messageCount: activity ? Number(activity.message_count) : 0,
        isOwner: server.owner_id === user.id,
      };
    })
    .filter(Boolean);
  res.json({ members });
});

/* --------------------------- moderation & automod -------------------------- */

function automodPayload(serverId) {
  let row = get('SELECT * FROM automod_config WHERE server_id = ?', [serverId]);
  if (!row) {
    run('INSERT INTO automod_config (server_id, updated_at) VALUES (?,?)', [serverId, Date.now()]);
    row = get('SELECT * FROM automod_config WHERE server_id = ?', [serverId]);
  }
  return {
    spam: !!row.spam,
    links: !!row.links,
    invites: !!row.invites,
    caps: !!row.caps,
    spamWindow: Number(row.spam_window),
    spamLimit: Number(row.spam_limit),
    blockedWords: parseJson(row.blocked_words, []),
    blockedLinks: parseJson(row.blocked_links, []),
    action: row.action,
  };
}

router.get('/servers/:id/moderation', requireAuth, (req, res) => {
  const { server, perms, isOwner } = requireServer(req.params.id, req.user.id);
  if (!has(perms, 'MANAGE_MESSAGES') && !has(perms, 'VIEW_AUDIT_LOG') && !isOwner) {
    throw httpError(403, 'missing_permission', 'You cannot view moderation data.');
  }
  const warnings = all(
    'SELECT w.*, u.username, u.display_name FROM warnings w JOIN users u ON u.id = w.user_id WHERE w.server_id = ? ORDER BY w.id DESC LIMIT 100',
    [server.id]
  ).map((w) => ({
    id: w.id,
    userId: w.user_id,
    username: w.username,
    displayName: w.display_name,
    moderatorId: w.moderator_id,
    reason: w.reason,
    createdAt: w.created_at,
  }));
  const reports = all('SELECT * FROM reports WHERE server_id = ? ORDER BY id DESC LIMIT 100', [server.id]).map((r) => {
    const reporter = get('SELECT username, display_name FROM users WHERE id = ?', [r.reporter_id]);
    const target = r.target_user_id ? get('SELECT username, display_name FROM users WHERE id = ?', [r.target_user_id]) : null;
    return {
      id: r.id,
      reason: r.reason,
      status: r.status,
      messageId: r.message_id,
      createdAt: r.created_at,
      reporter: reporter ? { username: reporter.username, displayName: reporter.display_name } : null,
      target: target ? { username: target.username, displayName: target.display_name } : null,
    };
  });
  const logs = all('SELECT * FROM moderation_logs WHERE server_id = ? ORDER BY id DESC LIMIT 100', [server.id]).map((r) => ({
    id: r.id,
    actorId: r.actor_id,
    targetId: r.target_id,
    kind: r.kind,
    detail: r.detail,
    createdAt: r.created_at,
  }));
  const audit =
    has(perms, 'VIEW_AUDIT_LOG') || isOwner
      ? all('SELECT * FROM audit_logs WHERE server_id = ? ORDER BY id DESC LIMIT 100', [server.id]).map(auditPayload)
      : [];
  res.json({
    warnings,
    reports,
    timeoutHistory: logs.filter((l) => l.kind === 'timeout'),
    logs,
    audit,
    automod: automodPayload(server.id),
  });
});

router.post('/servers/:id/warnings', requireAuth, (req, res) => {
  const { server, perms, isOwner } = requireServer(req.params.id, req.user.id);
  if (!has(perms, 'MODERATE_MEMBERS') && !isOwner) throw httpError(403, 'missing_permission', 'You cannot warn members.');
  const userId = Number(req.body?.userId);
  const reason = cleanText(req.body?.reason, 300);
  if (!get('SELECT id FROM server_members WHERE server_id = ? AND user_id = ?', [server.id, userId])) {
    throw httpError(404, 'member_not_found', 'That user is not a member of this server.');
  }
  if (userId === server.owner_id) throw httpError(403, 'cannot_warn_owner', 'The server owner cannot be warned.');
  if (!reason) throw httpError(400, 'reason_required', 'Provide a reason for the warning.');
  const { lastId } = run('INSERT INTO warnings (server_id, user_id, moderator_id, reason, created_at) VALUES (?,?,?,?,?)', [
    server.id,
    userId,
    req.user.id,
    reason,
    Date.now(),
  ]);
  logModeration(server.id, req.user.id, userId, 'warning', reason);
  writeAudit(server.id, req.user.id, 'member_warn', String(userId), { reason });
  notifyUser(userId, { kind: 'moderation', title: 'You received a warning', body: reason, serverId: server.id });
  res.status(201).json({ id: lastId });
});

router.delete('/servers/:id/warnings/:wid', requireAuth, (req, res) => {
  const { server, perms, isOwner } = requireServer(req.params.id, req.user.id);
  if (!has(perms, 'MODERATE_MEMBERS') && !isOwner) throw httpError(403, 'missing_permission', 'You cannot manage warnings.');
  const row = get('SELECT * FROM warnings WHERE id = ? AND server_id = ?', [Number(req.params.wid), server.id]);
  if (!row) throw httpError(404, 'warning_not_found', 'Warning not found.');
  run('DELETE FROM warnings WHERE id = ?', [row.id]);
  writeAudit(server.id, req.user.id, 'member_warning_delete', String(row.user_id), {});
  res.json({ ok: true });
});

router.post('/servers/:id/reports', requireAuth, (req, res) => {
  const { server } = requireServer(req.params.id, req.user.id);
  const reason = cleanText(req.body?.reason, 300);
  const targetUserId = req.body?.userId ? Number(req.body.userId) : null;
  const messageId = req.body?.messageId ? Number(req.body.messageId) : null;
  if (!reason) throw httpError(400, 'reason_required', 'Describe what you are reporting.');
  if (!targetUserId && !messageId) throw httpError(400, 'invalid_report', 'Choose a member or message to report.');
  const { lastId } = run(
    'INSERT INTO reports (server_id, reporter_id, target_user_id, message_id, reason, status, created_at) VALUES (?,?,?,?,?,?,?)',
    [server.id, req.user.id, targetUserId, messageId, reason, 'open', Date.now()]
  );
  for (const id of new Set(all('SELECT user_id FROM member_roles WHERE server_id = ?', [server.id]).map((s) => Number(s.user_id)))) {
    const { perms } = serverPermissions(server.id, id);
    if (has(perms, 'MANAGE_MESSAGES') || has(perms, 'VIEW_AUDIT_LOG')) {
      notifyUser(id, { kind: 'moderation', title: 'New report', body: reason.slice(0, 140), serverId: server.id });
    }
  }
  res.status(201).json({ id: lastId });
});

router.post('/servers/:id/reports/:rid/resolve', requireAuth, (req, res) => {
  const { server, perms, isOwner } = requireServer(req.params.id, req.user.id);
  if (!has(perms, 'MANAGE_MESSAGES') && !isOwner) throw httpError(403, 'missing_permission', 'You cannot resolve reports.');
  const row = get('SELECT * FROM reports WHERE id = ? AND server_id = ?', [Number(req.params.rid), server.id]);
  if (!row) throw httpError(404, 'report_not_found', 'Report not found.');
  const status = String(req.body?.status) === 'dismissed' ? 'dismissed' : 'resolved';
  run('UPDATE reports SET status = ?, resolved_by = ? WHERE id = ?', [status, req.user.id, row.id]);
  writeAudit(server.id, req.user.id, 'report_resolve', String(row.id), { status });
  res.json({ ok: true, status });
});

router.patch('/servers/:id/automod', requireAuth, (req, res) => {
  const { server, perms, isOwner } = requireServer(req.params.id, req.user.id);
  if (!has(perms, 'MANAGE_SERVER') && !isOwner) throw httpError(403, 'missing_permission', 'You cannot change auto moderation.');
  const body = req.body || {};
  const next = automodPayload(server.id);
  for (const key of ['spam', 'links', 'invites', 'caps']) if (body[key] !== undefined) next[key] = !!body[key];
  if (body.spamWindow !== undefined) next.spamWindow = Math.max(3, Math.min(60, Number(body.spamWindow) || 10));
  if (body.spamLimit !== undefined) next.spamLimit = Math.max(2, Math.min(30, Number(body.spamLimit) || 6));
  if (body.action !== undefined) next.action = ['delete', 'warn', 'timeout'].includes(body.action) ? body.action : 'delete';
  if (Array.isArray(body.blockedWords)) next.blockedWords = body.blockedWords.map((w) => cleanText(w, 40)).filter(Boolean).slice(0, 200);
  if (Array.isArray(body.blockedLinks)) next.blockedLinks = body.blockedLinks.map((w) => cleanText(w, 120)).filter(Boolean).slice(0, 100);
  run(
    'UPDATE automod_config SET spam = ?, links = ?, invites = ?, caps = ?, spam_window = ?, spam_limit = ?, blocked_words = ?, blocked_links = ?, action = ?, updated_at = ? WHERE server_id = ?',
    [
      next.spam ? 1 : 0,
      next.links ? 1 : 0,
      next.invites ? 1 : 0,
      next.caps ? 1 : 0,
      next.spamWindow,
      next.spamLimit,
      JSON.stringify(next.blockedWords),
      JSON.stringify(next.blockedLinks),
      next.action,
      Date.now(),
      server.id,
    ]
  );
  writeAudit(server.id, req.user.id, 'automod_update', '', {});
  res.json({ automod: automodPayload(server.id) });
});

/* --------------------------- webhooks & integrations ----------------------- */

router.get('/servers/:id/webhooks', requireAuth, (req, res) => {
  const { server, perms, isOwner } = requireServer(req.params.id, req.user.id);
  if (!has(perms, 'MANAGE_WEBHOOKS') && !isOwner) throw httpError(403, 'missing_permission', 'You cannot view webhooks.');
  const rows = all('SELECT * FROM webhooks WHERE server_id = ? ORDER BY id DESC', [server.id]);
  res.json({
    webhooks: rows.map((w) => ({
      id: w.id,
      name: w.name,
      channelId: w.channel_id,
      kind: w.kind,
      url: w.url,
      endpoint: `/api/social/hooks/${w.token}`,
      uses: w.uses,
      lastUsed: w.last_used,
      createdAt: w.created_at,
    })),
  });
});

router.post('/servers/:id/webhooks', requireAuth, (req, res) => {
  const { server, perms, isOwner } = requireServer(req.params.id, req.user.id);
  if (!has(perms, 'MANAGE_WEBHOOKS') && !isOwner) throw httpError(403, 'missing_permission', 'You cannot create webhooks.');
  const name = cleanText(req.body?.name, 60) || 'VELORIX webhook';
  const channel = get('SELECT * FROM channels WHERE id = ? AND server_id = ?', [Number(req.body?.channelId), server.id]);
  if (!channel) throw httpError(404, 'channel_not_found', 'Choose a channel for the webhook.');
  const kind = String(req.body?.kind) === 'incoming' ? 'incoming' : 'outgoing';
  const url = kind === 'outgoing' ? cleanText(req.body?.url, 400) : '';
  if (kind === 'outgoing' && !/^https?:\/\//i.test(url)) throw httpError(400, 'invalid_url', 'Enter a valid http(s) URL.');
  const token = crypto.randomBytes(20).toString('hex');
  const { lastId } = run(
    'INSERT INTO webhooks (server_id, channel_id, name, token, url, kind, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)',
    [server.id, channel.id, name, token, url, kind, req.user.id, Date.now()]
  );
  writeAudit(server.id, req.user.id, 'webhook_create', name, { kind });
  const row = get('SELECT * FROM webhooks WHERE id = ?', [lastId]);
  res.status(201).json({
    webhook: { id: row.id, name: row.name, kind, endpoint: `/api/social/hooks/${row.token}`, channelId: row.channel_id },
  });
});

router.delete('/servers/:id/webhooks/:wid', requireAuth, (req, res) => {
  const { server, perms, isOwner } = requireServer(req.params.id, req.user.id);
  if (!has(perms, 'MANAGE_WEBHOOKS') && !isOwner) throw httpError(403, 'missing_permission', 'You cannot delete webhooks.');
  const row = get('SELECT * FROM webhooks WHERE id = ? AND server_id = ?', [Number(req.params.wid), server.id]);
  if (!row) throw httpError(404, 'webhook_not_found', 'Webhook not found.');
  run('DELETE FROM webhooks WHERE id = ?', [row.id]);
  writeAudit(server.id, req.user.id, 'webhook_delete', row.name, {});
  res.json({ ok: true });
});

// Incoming webhook execution: the opaque token authenticates the call.
publicRouter.post('/hooks/:token', (req, res) => {
  const hook = get('SELECT * FROM webhooks WHERE token = ?', [String(req.params.token || '')]);
  if (!hook || hook.kind !== 'incoming') throw httpError(404, 'webhook_not_found', 'Unknown webhook.');
  const content = cleanText(req.body?.content ?? req.body?.text, 2000);
  if (!content) throw httpError(400, 'empty_message', 'Send a content field.');
  const ts = Date.now();
  const { lastId } = run('INSERT INTO messages (channel_id, server_id, user_id, content, created_at) VALUES (?,?,?,?,?)', [
    hook.channel_id,
    hook.server_id,
    hook.created_by,
    `**${hook.name}** — ${content}`,
    ts,
  ]);
  run('UPDATE webhooks SET uses = uses + 1, last_used = ? WHERE id = ?', [ts, hook.id]);
  emitToServer(hook.server_id, { t: 'message', channelId: hook.channel_id, messageId: lastId });
  res.status(201).json({ ok: true, messageId: lastId });
});

router.get('/servers/:id/integrations', requireAuth, (req, res) => {
  const { server, perms, isOwner } = requireServer(req.params.id, req.user.id);
  if (!has(perms, 'MANAGE_INTEGRATIONS') && !isOwner) throw httpError(403, 'missing_permission', 'You cannot view integrations.');
  const rows = all('SELECT * FROM integrations WHERE server_id = ? ORDER BY id DESC', [server.id]);
  const bots = all(
    'SELECT sb.id, b.name, b.icon, sb.installed_at FROM server_bots sb JOIN bots b ON b.id = sb.bot_id WHERE sb.server_id = ?',
    [server.id]
  );
  res.json({
    integrations: rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      name: r.name,
      config: parseJson(r.config, {}),
      enabled: !!r.enabled,
      createdAt: r.created_at,
    })),
    bots: bots.map((b) => ({ installId: b.id, name: b.name, icon: b.icon, installedAt: b.installed_at })),
  });
});

router.post('/servers/:id/integrations', requireAuth, (req, res) => {
  const { server, perms, isOwner } = requireServer(req.params.id, req.user.id);
  if (!has(perms, 'MANAGE_INTEGRATIONS') && !isOwner) throw httpError(403, 'missing_permission', 'You cannot manage integrations.');
  const kind = cleanText(req.body?.kind, 40);
  const name = cleanText(req.body?.name, 60);
  if (!kind || !name) throw httpError(400, 'invalid_integration', 'Provide a type and a name.');
  const config = req.body?.config && typeof req.body.config === 'object' ? req.body.config : {};
  const { lastId } = run(
    'INSERT INTO integrations (server_id, kind, name, config, enabled, created_by, created_at) VALUES (?,?,?,?,1,?,?)',
    [server.id, kind, name, JSON.stringify(config).slice(0, 4000), req.user.id, Date.now()]
  );
  writeAudit(server.id, req.user.id, 'integration_add', name, { kind });
  res.status(201).json({ id: lastId });
});

router.patch('/servers/:id/integrations/:iid', requireAuth, (req, res) => {
  const { server, perms, isOwner } = requireServer(req.params.id, req.user.id);
  if (!has(perms, 'MANAGE_INTEGRATIONS') && !isOwner) throw httpError(403, 'missing_permission', 'You cannot manage integrations.');
  const row = get('SELECT * FROM integrations WHERE id = ? AND server_id = ?', [Number(req.params.iid), server.id]);
  if (!row) throw httpError(404, 'integration_not_found', 'Integration not found.');
  if (req.body?.enabled !== undefined) run('UPDATE integrations SET enabled = ? WHERE id = ?', [req.body.enabled ? 1 : 0, row.id]);
  res.json({ ok: true });
});

router.delete('/servers/:id/integrations/:iid', requireAuth, (req, res) => {
  const { server, perms, isOwner } = requireServer(req.params.id, req.user.id);
  if (!has(perms, 'MANAGE_INTEGRATIONS') && !isOwner) throw httpError(403, 'missing_permission', 'You cannot manage integrations.');
  const row = get('SELECT * FROM integrations WHERE id = ? AND server_id = ?', [Number(req.params.iid), server.id]);
  if (!row) throw httpError(404, 'integration_not_found', 'Integration not found.');
  run('DELETE FROM integrations WHERE id = ?', [row.id]);
  writeAudit(server.id, req.user.id, 'integration_remove', row.name, {});
  res.json({ ok: true });
});

/* ------------------------------ boost history ------------------------------ */

router.get('/servers/:id/boost-history', requireAuth, (req, res) => {
  const { server } = requireServer(req.params.id, req.user.id);
  const rows = all('SELECT * FROM boost_history WHERE server_id = ? ORDER BY id DESC LIMIT 100', [server.id]);
  const rewards = [
    { level: 1, en: 'Booster role, 10 emoji slots, 128kbps audio', ar: 'رتبة الداعم، ١٠ إيموجي، صوت ١٢٨ كيلوبت' },
    { level: 2, en: 'Server banner, 50 emoji slots, 256kbps audio', ar: 'بانر السيرفر، ٥٠ إيموجي، صوت ٢٥٦ كيلوبت' },
    { level: 3, en: 'Animated icon, custom invite, 100 emoji slots', ar: 'أيقونة متحركة، دعوة مخصصة، ١٠٠ إيموجي' },
  ];
  res.json({
    history: rows.map((r) => {
      const user = get('SELECT username, display_name FROM users WHERE id = ?', [r.user_id]);
      return {
        id: r.id,
        userId: r.user_id,
        displayName: user ? user.display_name : 'Unknown',
        username: user ? user.username : 'unknown',
        action: r.action,
        level: r.level,
        source: r.source,
        createdAt: r.created_at,
      };
    }),
    rewards,
    testing: !!server.boost_testing,
    count: Number(get('SELECT COUNT(*) AS c FROM boosts WHERE server_id = ?', [server.id]).c),
    level: server.boost_level,
  });
});

router.patch('/servers/:id/boost-testing', requireAuth, (req, res) => {
  const { server, perms, isOwner } = requireServer(req.params.id, req.user.id);
  if (!has(perms, 'MANAGE_BOOSTS') && !isOwner) throw httpError(403, 'missing_permission', 'You cannot change boost settings.');
  const enabled = req.body?.enabled !== false;
  run('UPDATE servers SET boost_testing = ? WHERE id = ?', [enabled ? 1 : 0, server.id]);
  writeAudit(server.id, req.user.id, 'boost_testing_toggle', '', { enabled });
  res.json({ testing: enabled });
});

/* ------------------------------ V-Coins shop ------------------------------- */

router.get('/shop', requireAuth, (req, res) => {
  const items = all('SELECT * FROM shop_items WHERE active = 1 ORDER BY price ASC').map((i) => ({
    id: i.id,
    slug: i.slug,
    name: i.name,
    nameAr: i.name_ar,
    kind: i.kind,
    price: i.price,
    value: i.value,
    icon: i.icon,
    minBoostLevel: i.min_boost_level,
  }));
  const owned = all('SELECT item_id FROM purchases WHERE user_id = ?', [req.user.id]).map((p) => Number(p.item_id));
  res.json({ items, owned, balance: walletBalance(req.user.id) });
});

router.post('/shop/:slug/buy', requireAuth, (req, res) => {
  const item = get('SELECT * FROM shop_items WHERE slug = ? AND active = 1', [String(req.params.slug)]);
  if (!item) throw httpError(404, 'item_not_found', 'That shop item is unavailable.');
  if (get('SELECT id FROM purchases WHERE user_id = ? AND item_id = ?', [req.user.id, item.id]) && item.kind !== 'server') {
    throw httpError(409, 'already_owned', 'You already own this item.');
  }
  const serverId = req.body?.serverId ? Number(req.body.serverId) : null;
  if (item.min_boost_level > 0) {
    const server = serverId ? get('SELECT * FROM servers WHERE id = ?', [serverId]) : null;
    if (!server) throw httpError(400, 'server_required', 'Choose a server for this item.');
    if (!serverPermissions(server.id, req.user.id).member) throw httpError(403, 'not_a_member', 'You are not a member of that server.');
    if (server.boost_level < item.min_boost_level) {
      throw httpError(403, 'boost_level_required', `This item requires server boost level ${item.min_boost_level}.`);
    }
  }
  const result = transaction(() => {
    const balance = debitWallet(req.user.id, item.price, 'purchase', `Purchased ${item.name}`, serverId);
    run('INSERT INTO purchases (user_id, item_id, server_id, price, created_at) VALUES (?,?,?,?,?)', [
      req.user.id,
      item.id,
      serverId,
      item.price,
      Date.now(),
    ]);
    if (item.kind === 'decoration') run('UPDATE users SET decoration = ? WHERE id = ?', [item.value, req.user.id]);
    if (item.kind === 'badge') {
      const user = get('SELECT badges FROM users WHERE id = ?', [req.user.id]);
      const badges = new Set(parseJson(user.badges, []));
      badges.add(item.value);
      run('UPDATE users SET badges = ? WHERE id = ?', [JSON.stringify([...badges]), req.user.id]);
    }
    return { balance };
  });
  writeAudit(null, req.user.id, 'shop_purchase', item.name, { price: item.price });
  res.status(201).json({ ok: true, ...result, item: { slug: item.slug, kind: item.kind, value: item.value } });
});

router.get('/me/inventory', requireAuth, (req, res) => {
  const rows = all(
    'SELECT p.*, i.slug, i.name, i.name_ar, i.kind, i.value, i.icon FROM purchases p JOIN shop_items i ON i.id = p.item_id WHERE p.user_id = ? ORDER BY p.id DESC',
    [req.user.id]
  );
  res.json({
    items: rows.map((r) => ({
      id: r.id,
      slug: r.slug,
      name: r.name,
      nameAr: r.name_ar,
      kind: r.kind,
      value: r.value,
      icon: r.icon,
      serverId: r.server_id,
      price: r.price,
      createdAt: r.created_at,
    })),
    balance: walletBalance(req.user.id),
  });
});

router.post('/me/rewards/:kind', requireAuth, (req, res) => {
  const kind = String(req.params.kind);
  const config = {
    daily: { amount: 250, windowMs: 24 * 60 * 60 * 1000, label: 'Daily reward' },
    weekly: { amount: 1200, windowMs: 7 * 24 * 60 * 60 * 1000, label: 'Weekly reward' },
  }[kind];
  if (!config) throw httpError(400, 'invalid_reward', 'Unknown reward type.');
  const last = get('SELECT created_at FROM transactions WHERE user_id = ? AND kind = ? ORDER BY id DESC LIMIT 1', [
    req.user.id,
    `reward_${kind}`,
  ]);
  const now = Date.now();
  if (last && now - Number(last.created_at) < config.windowMs) {
    throw httpError(429, 'reward_not_ready', `You already claimed your ${kind} reward.`);
  }
  const balance = creditWallet(req.user.id, config.amount, `reward_${kind}`, config.label);
  res.json({ ok: true, amount: config.amount, balance, nextAt: now + config.windowMs });
});

router.post('/admin/coins', requireAuth, (req, res) => {
  ensureFounderAdmin();
  const me = get('SELECT is_admin FROM users WHERE id = ?', [req.user.id]);
  if (!me || !me.is_admin) throw httpError(403, 'not_admin', 'Administrator access required.');
  const userId = Number(req.body?.userId);
  const amount = Math.trunc(Number(req.body?.amount));
  const reason = cleanText(req.body?.reason, 200) || 'Administrator adjustment';
  if (!get('SELECT id FROM users WHERE id = ?', [userId])) throw httpError(404, 'user_not_found', 'User not found.');
  if (!Number.isFinite(amount) || amount === 0) throw httpError(400, 'invalid_amount', 'Amount cannot be zero.');
  const balance =
    amount > 0 ? creditWallet(userId, amount, 'admin_credit', reason) : debitWallet(userId, Math.abs(amount), 'admin_debit', reason);
  writeAudit(null, req.user.id, 'admin_coin_adjust', String(userId), { amount, reason });
  notifyUser(userId, { kind: 'wallet', title: 'Wallet updated', body: `${amount > 0 ? '+' : ''}${amount} V-Coins — ${reason}` });
  res.json({ ok: true, balance });
});

router.get('/admin/transactions', requireAuth, (req, res) => {
  ensureFounderAdmin();
  const me = get('SELECT is_admin FROM users WHERE id = ?', [req.user.id]);
  if (!me || !me.is_admin) throw httpError(403, 'not_admin', 'Administrator access required.');
  const rows = all('SELECT t.*, u.username, u.display_name FROM transactions t JOIN users u ON u.id = t.user_id ORDER BY t.id DESC LIMIT 200', []);
  const suspicious = all(
    "SELECT user_id, COUNT(*) AS c, SUM(ABS(amount)) AS total FROM transactions WHERE kind = 'transfer_out' AND created_at > ? GROUP BY user_id HAVING c >= 10",
    [Date.now() - 60 * 60 * 1000]
  ).map((r) => ({ userId: r.user_id, transfers: Number(r.c), total: Number(r.total) }));
  res.json({
    transactions: rows.map((t) => ({
      id: t.id,
      userId: t.user_id,
      username: t.username,
      displayName: t.display_name,
      amount: Number(t.amount),
      kind: t.kind,
      description: t.description,
      createdAt: t.created_at,
    })),
    suspicious,
  });
});

/* -------------------------------- billing --------------------------------- */

router.get('/billing/status', requireAuth, (req, res) => {
  res.json({ paymentsConfigured: !!process.env.STRIPE_SECRET_KEY, webhookConfigured: !!process.env.STRIPE_WEBHOOK_SECRET });
});

router.post('/billing/boost-checkout', requireAuth, (req, res) => {
  const { server } = requireServer(req.body?.serverId, req.user.id);
  if (!process.env.STRIPE_SECRET_KEY) {
    throw httpError(
      501,
      'payments_not_configured',
      'Real boost payments need STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET in Settings → Environment variables. Use testing mode to exercise boosts meanwhile.'
    );
  }
  res.json({
    configured: true,
    serverId: server.id,
    provider: 'stripe',
    amount: 499,
    currency: 'usd',
    checkoutSession: { mode: 'payment', metadata: { serverId: String(server.id), userId: String(req.user.id) } },
  });
});

export default router;
