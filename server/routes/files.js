import express from 'express';
import { get, run } from '../db.js';
import { requireAuth } from '../auth.js';
import { channelPermissions, has } from '../permissions.js';
import { cleanText, httpError } from '../core.js';

const router = express.Router();

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml', 'image/avif'];
const FILE_TYPES = [
  ...IMAGE_TYPES,
  'application/pdf',
  'application/zip',
  'text/plain',
  'text/markdown',
  'application/json',
  'audio/mpeg',
  'audio/ogg',
  'audio/wav',
  'video/mp4',
  'video/webm',
];
const MAX_BYTES = 8 * 1024 * 1024;

router.post('/', requireAuth, (req, res) => {
  const name = cleanText(req.body?.name, 120) || 'file';
  const mime = cleanText(req.body?.mime, 120) || 'application/octet-stream';
  const scope = req.body?.scope === 'channel' ? 'channel' : 'public';
  let data = String(req.body?.data || '');
  if (data.startsWith('data:')) data = data.slice(data.indexOf(',') + 1);
  if (!/^[A-Za-z0-9+/=\s]+$/.test(data.slice(0, 200))) throw httpError(400, 'invalid_data', 'Invalid file payload.');

  const allowed = scope === 'channel' ? FILE_TYPES : IMAGE_TYPES;
  if (!allowed.includes(mime)) throw httpError(415, 'unsupported_type', `Files of type ${mime} are not allowed.`);

  const buffer = Buffer.from(data, 'base64');
  if (!buffer.length) throw httpError(400, 'empty_file', 'The uploaded file is empty.');
  if (buffer.length > MAX_BYTES) throw httpError(413, 'file_too_large', 'Files must be 8 MB or smaller.');

  let serverId = null;
  let channelId = null;
  if (scope === 'channel') {
    channelId = Number(req.body?.channelId);
    const channel = get('SELECT * FROM channels WHERE id = ?', [channelId]);
    if (!channel) throw httpError(404, 'channel_not_found', 'Channel not found.');
    const { channelPerms, member } = channelPermissions(channel.server_id, req.user.id, channelId);
    if (!member || !has(channelPerms, 'ATTACH_FILES')) throw httpError(403, 'missing_permission', 'You cannot attach files in this channel.');
    serverId = channel.server_id;
  }

  const { lastId } = run(
    'INSERT INTO files (owner_id, name, mime, size, data, scope, server_id, channel_id, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    [req.user.id, name, mime, buffer.length, buffer.toString('base64'), scope, serverId, channelId, Date.now()]
  );
  res.status(201).json({ id: lastId, name, mime, size: buffer.length, url: `/api/files/${lastId}` });
});

router.get('/:id', requireAuth, (req, res) => {
  const file = get('SELECT * FROM files WHERE id = ?', [Number(req.params.id)]);
  if (!file) return res.status(404).json({ error: 'file_not_found' });
  if (file.scope === 'channel') {
    const { channelPerms, member } = channelPermissions(file.server_id, req.user.id, file.channel_id);
    if (!member || !has(channelPerms, 'VIEW_CHANNEL')) return res.status(403).json({ error: 'forbidden' });
  }
  const buffer = Buffer.from(file.data, 'base64');
  res.setHeader('Content-Type', file.mime);
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(file.name)}"`);
  res.send(buffer);
});

export default router;
