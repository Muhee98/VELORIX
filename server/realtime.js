import { WebSocketServer } from 'ws';
import { all } from './db.js';
import { userFromToken } from './auth.js';

const clients = new Map(); // userId -> Set<WebSocket>
const voiceStates = new Map(); // channelId -> Map(userId -> { joinedAt })
let wss = null;

function send(ws, payload) {
  if (ws.readyState === 1) {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      /* ignore broken socket */
    }
  }
}

export function attachRealtime(httpServer) {
  wss = new WebSocketServer({ server: httpServer, path: '/ws' });
  wss.on('connection', (ws, req) => {
    const url = new URL(req.url, 'http://localhost');
    const user = userFromToken(url.searchParams.get('token'));
    if (!user) {
      send(ws, { t: 'error', code: 'unauthorized' });
      ws.close(4001, 'unauthorized');
      return;
    }
    ws.userId = user.id;
    if (!clients.has(user.id)) clients.set(user.id, new Set());
    clients.get(user.id).add(ws);
    send(ws, { t: 'ready', userId: user.id, voice: allVoiceSnapshot() });

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (msg && msg.t === 'ping') send(ws, { t: 'pong', ts: Date.now() });
    });

    ws.on('close', () => {
      const set = clients.get(user.id);
      if (!set) return;
      set.delete(ws);
      if (set.size === 0) clients.delete(user.id);
    });
    ws.on('error', () => {});
  });
  const heartbeat = setInterval(() => {
    if (!wss) return;
    for (const set of clients.values()) for (const ws of set) send(ws, { t: 'pong', ts: Date.now() });
  }, 30_000);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();
  return wss;
}

export function emitToUser(userId, payload) {
  const set = clients.get(userId);
  if (!set) return;
  for (const ws of set) send(ws, payload);
}

export function emitToUsers(userIds, payload) {
  for (const id of userIds) emitToUser(id, payload);
}

export function emitToServer(serverId, payload) {
  const members = all('SELECT user_id FROM server_members WHERE server_id = ?', [serverId]);
  emitToUsers(
    members.map((m) => m.user_id),
    { ...payload, serverId }
  );
}

export function onlineUserIds() {
  return [...clients.keys()];
}

export function joinVoice(channelId, userId) {
  if (!voiceStates.has(channelId)) voiceStates.set(channelId, new Map());
  voiceStates.get(channelId).set(userId, { joinedAt: Date.now() });
  return getVoiceUsers(channelId);
}

export function leaveVoice(channelId, userId) {
  const map = voiceStates.get(channelId);
  if (map) {
    map.delete(userId);
    if (map.size === 0) voiceStates.delete(channelId);
  }
  return getVoiceUsers(channelId);
}

export function leaveAllVoice(userId) {
  const left = [];
  for (const [channelId, map] of voiceStates.entries()) {
    if (map.delete(userId)) left.push(channelId);
    if (map.size === 0) voiceStates.delete(channelId);
  }
  return left;
}

export function getVoiceUsers(channelId) {
  const map = voiceStates.get(channelId);
  if (!map || map.size === 0) return [];
  const ids = [...map.keys()];
  const rows = all(
    `SELECT id, username, display_name, avatar_file_id FROM users WHERE id IN (${ids.map(() => '?').join(',')})`,
    ids
  );
  return rows.map((row) => ({
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    avatarFileId: row.avatar_file_id,
    joinedAt: map.get(row.id)?.joinedAt || null,
  }));
}

export function allVoiceSnapshot() {
  const out = {};
  for (const [channelId, map] of voiceStates.entries()) out[channelId] = [...map.keys()];
  return out;
}
