import express from 'express';
import { all, get, run, transaction } from '../db.js';
import { requireAuth } from '../auth.js';
import { channelPermissions, has } from '../permissions.js';
import { cleanText, httpError, messagePayload, notifyUser, writeAudit } from '../core.js';
import { emitToServer, getVoiceUsers, joinVoice, leaveVoice } from '../realtime.js';
import { guardianCheck, handleBotEvent } from '../bots.js';

const router = express.Router();
router.use(requireAuth);

const MAX_CONTENT = 4000;
const ALLOWED_EMOJI = /^(?:[\p{Extended_Pictographic}\p{Emoji_Component}\u200d\ufe0f]{1,8})$/u;

function loadChannel(permission = null) {
  return (req, res, next) => {
    const channelId = Number(req.params.id);
    const channel = get('SELECT * FROM channels WHERE id = ?', [channelId]);
    if (!channel) return res.status(404).json({ error: 'channel_not_found', message: 'Channel not found.' });
    const { member, channelPerms, server, isOwner } = channelPermissions(channel.server_id, req.user.id, channelId);
    if (!member) return res.status(403).json({ error: 'not_a_member', message: 'You are not a member of this server.' });
    if (!has(channelPerms, 'VIEW_CHANNEL')) {
      return res.status(403).json({ error: 'missing_permission', permission: 'VIEW_CHANNEL', message: 'You cannot view this private channel.' });
    }
    if (permission && !has(channelPerms, permission)) {
      return res.status(403).json({ error: 'missing_permission', permission, message: `Missing permission: ${permission}` });
    }
    req.channel = channel;
    req.channelPerms = channelPerms;
    req.server = server;
    req.isOwner = isOwner;
    next();
  };
}

function assertNotTimedOut(channelPerms) {
  // serverPermissions already strips send bits during a timeout, so this is a
  // friendly, explicit message for the common case.
  if (!has(channelPerms, 'SEND_MESSAGES')) {
    throw httpError(403, 'missing_permission', 'Missing permission: SEND_MESSAGES');
  }
}

/* --------------------------------- messages -------------------------------- */

router.get('/:id/messages', loadChannel(), (req, res) => {
  const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 50));
  const before = Number(req.query.before) || 0;
  const rows = before
    ? all('SELECT * FROM messages WHERE channel_id = ? AND deleted = 0 AND id < ? ORDER BY id DESC LIMIT ?', [req.channel.id, before, limit])
    : all('SELECT * FROM messages WHERE channel_id = ? AND deleted = 0 ORDER BY id DESC LIMIT ?', [req.channel.id, limit]);
  const messages = rows.reverse().map((row) => messagePayload(row, req.user.id));
  res.json({
    messages,
    channel: {
      id: req.channel.id,
      name: req.channel.name,
      type: req.channel.type,
      topic: req.channel.topic,
      isPrivate: !!req.channel.is_private,
      canSend: has(req.channelPerms, 'SEND_MESSAGES'),
      canReact: has(req.channelPerms, 'ADD_REACTIONS'),
      canAttach: has(req.channelPerms, 'ATTACH_FILES'),
      canManage: has(req.channelPerms, 'MANAGE_MESSAGES'),
      voiceUsers: getVoiceUsers(req.channel.id),
    },
  });
});

router.post('/:id/messages', loadChannel(), (req, res) => {
  if (req.channel.type !== 'text') throw httpError(400, 'not_text_channel', 'Messages can only be sent to text channels.');
  assertNotTimedOut(req.channelPerms);
  const content = cleanText(req.body?.content, MAX_CONTENT);
  const attachmentId = req.body?.attachmentId ? Number(req.body.attachmentId) : null;
  if (!content && !attachmentId) throw httpError(400, 'empty_message', 'Write a message or attach a file.');

  let attachment = null;
  if (attachmentId) {
    if (!has(req.channelPerms, 'ATTACH_FILES')) throw httpError(403, 'missing_permission', 'Missing permission: ATTACH_FILES');
    attachment = get('SELECT * FROM files WHERE id = ?', [attachmentId]);
    if (!attachment) throw httpError(400, 'file_not_found', 'Attachment was not found.');
    if (attachment.owner_id !== req.user.id) throw httpError(403, 'file_not_owned', 'You can only attach files you uploaded.');
  }

  const ts = Date.now();
  const { lastId } = run(
    'INSERT INTO messages (channel_id, server_id, user_id, content, attachment_file_id, created_at, deleted) VALUES (?,?,?,?,?,?,0)',
    [req.channel.id, req.channel.server_id, req.user.id, content, attachmentId, ts]
  );
  const row = get('SELECT * FROM messages WHERE id = ?', [lastId]);
  const payload = messagePayload(row, req.user.id);
  emitToServer(req.channel.server_id, { t: 'message_create', channelId: req.channel.id, message: payload });

  // Real mention notifications for members that can actually see the channel.
  const mentioned = [...content.matchAll(/<@(\d+)>/g)].map((m) => Number(m[1]));
  const everyone = /@everyone/.test(content) && has(req.channelPerms, 'MENTION_EVERYONE');
  const memberIds = new Set(all('SELECT user_id FROM server_members WHERE server_id = ?', [req.channel.server_id]).map((m) => m.user_id));
  if (everyone) {
    for (const id of memberIds) {
      if (id === req.user.id) continue;
      notifyUser(id, {
        kind: 'mention',
        title: `${req.user.display_name} mentioned @everyone`,
        body: content.slice(0, 160),
        serverId: req.channel.server_id,
      });
    }
  } else {
    for (const id of new Set(mentioned)) {
      if (id === req.user.id || !memberIds.has(id)) continue;
      if (!has(channelPermissions(req.channel.server_id, id, req.channel.id).channelPerms, 'VIEW_CHANNEL')) continue;
      notifyUser(id, {
        kind: 'mention',
        title: `${req.user.display_name} mentioned you in #${req.channel.name}`,
        body: content.slice(0, 160),
        serverId: req.channel.server_id,
      });
    }
  }

  guardianCheck(req.channel.server_id, req.channel.id, req.user.id, content);
  if (content.startsWith('!')) {
    handleBotEvent(req.channel.server_id, 'command', { text: content, channelId: req.channel.id });
  }
  res.status(201).json({ message: payload });
});

router.patch('/:id/messages/:messageId', loadChannel(), (req, res) => {
  const message = get('SELECT * FROM messages WHERE id = ? AND channel_id = ? AND deleted = 0', [
    Number(req.params.messageId),
    req.channel.id,
  ]);
  if (!message) throw httpError(404, 'message_not_found', 'Message not found.');
  const canManage = has(req.channelPerms, 'MANAGE_MESSAGES');
  if (message.user_id !== req.user.id && !canManage) throw httpError(403, 'not_author', 'You can only edit your own messages.');
  const content = cleanText(req.body?.content, MAX_CONTENT);
  if (!content) throw httpError(400, 'empty_message', 'Message cannot be empty.');
  run('UPDATE messages SET content = ?, edited_at = ? WHERE id = ?', [content, Date.now(), message.id]);
  const row = get('SELECT * FROM messages WHERE id = ?', [message.id]);
  emitToServer(req.channel.server_id, { t: 'message_update', channelId: req.channel.id, message: messagePayload(row, req.user.id) });
  res.json({ message: messagePayload(row, req.user.id) });
});

router.delete('/:id/messages/:messageId', loadChannel(), (req, res) => {
  const message = get('SELECT * FROM messages WHERE id = ? AND channel_id = ? AND deleted = 0', [
    Number(req.params.messageId),
    req.channel.id,
  ]);
  if (!message) throw httpError(404, 'message_not_found', 'Message not found.');
  const canManage = has(req.channelPerms, 'MANAGE_MESSAGES');
  if (message.user_id !== req.user.id && !canManage) throw httpError(403, 'not_author', 'You can only delete your own messages.');
  run('UPDATE messages SET deleted = 1 WHERE id = ?', [message.id]);
  if (canManage && message.user_id !== req.user.id) {
    writeAudit(req.channel.server_id, req.user.id, 'message_delete', `#${req.channel.name}`, { messageId: message.id });
  }
  emitToServer(req.channel.server_id, { t: 'message_delete', channelId: req.channel.id, messageId: message.id });
  res.json({ ok: true });
});

router.put('/:id/messages/:messageId/reactions', loadChannel('ADD_REACTIONS'), (req, res) => {
  const message = get('SELECT * FROM messages WHERE id = ? AND channel_id = ? AND deleted = 0', [
    Number(req.params.messageId),
    req.channel.id,
  ]);
  if (!message) throw httpError(404, 'message_not_found', 'Message not found.');
  const emoji = cleanText(req.body?.emoji, 16);
  if (!emoji || !ALLOWED_EMOJI.test(emoji)) throw httpError(400, 'invalid_emoji', 'Pick a valid emoji reaction.');
  const existing = get('SELECT * FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?', [message.id, req.user.id, emoji]);
  if (existing) run('DELETE FROM reactions WHERE id = ?', [existing.id]);
  else run('INSERT INTO reactions (message_id, user_id, emoji, created_at) VALUES (?,?,?,?)', [message.id, req.user.id, emoji, Date.now()]);
  const row = get('SELECT * FROM messages WHERE id = ?', [message.id]);
  const payload = messagePayload(row, req.user.id);
  emitToServer(req.channel.server_id, { t: 'message_update', channelId: req.channel.id, message: payload });
  res.json({ message: payload, toggled: existing ? 'removed' : 'added' });
});

/* ----------------------------------- voice --------------------------------- */

router.post('/:id/voice/join', loadChannel('CONNECT'), (req, res) => {
  if (req.channel.type !== 'voice') throw httpError(400, 'not_voice_channel', 'This is not a voice channel.');
  const users = joinVoice(req.channel.id, req.user.id);
  emitToServer(req.channel.server_id, { t: 'voice', channelId: req.channel.id, users });
  handleBotEvent(req.channel.server_id, 'voice_join', { channelName: req.channel.name });
  res.json({ channelId: req.channel.id, users });
});

router.post('/:id/voice/leave', loadChannel(), (req, res) => {
  const users = leaveVoice(req.channel.id, req.user.id);
  emitToServer(req.channel.server_id, { t: 'voice', channelId: req.channel.id, users });
  res.json({ channelId: req.channel.id, users });
});

router.get('/:id/voice', loadChannel(), (req, res) => {
  res.json({ channelId: req.channel.id, users: getVoiceUsers(req.channel.id) });
});

export default router;
