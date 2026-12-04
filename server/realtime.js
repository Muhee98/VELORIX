import { WebSocketServer } from 'ws';
import { all } from './db.js';
import { userFromToken } from './auth.js';

const clients = new Map(); // userId -> Set<WebSocket>
const streams = new Map(); // userId -> Set<express res> (SSE fallback)
const voiceStates = new Map(); // channelId -> Map(userId -> { joinedAt })
let wss = null;

function sseWrite(res, payload) {
  try {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  } catch {
    /* ignore broken stream */
  }
}

/**
 * Server-Sent Events transport. Reverse proxies commonly refuse the WebSocket
 * upgrade (answering the handshake with a plain 200), so the browser uses this
 * plain-HTTP stream as its primary realtime channel.
 */
export function attachSse(app) {
  app.get('/api/events', (req, res) => {
    const user = userFromToken(String(req.query.token || ''));
    if (!user) {
      res.status(401).json({ error: 'unauthorized', message: 'Sign in to receive realtime events.' });
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    if (!streams.has(user.id)) streams.set(user.id, new Set());
    streams.get(user.id).add(res);
    sseWrite(res, { t: 'ready', userId: user.id, voice: allVoiceSnapshot() });

    const keepAlive = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        /* ignore */
      }
    }, 25_000);
    if (typeof keepAlive.unref === 'function') keepAlive.unref();

    const cleanup = () => {
      clearInterval(keepAlive);
      const set = streams.get(user.id);
      if (!set) return;
      set.delete(res);
      if (set.size === 0) streams.delete(user.id);
    };
    req.on('close', cleanup);
    req.on('error', cleanup);
  });
}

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
  if (set) for (const ws of set) send(ws, payload);
  const live = streams.get(userId);
  if (live) for (const res of live) sseWrite(res, payload);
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
  return [...new Set([...clients.keys(), ...streams.keys()])];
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
