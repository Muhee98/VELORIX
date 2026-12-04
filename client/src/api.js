const TOKEN_KEY = 'velorix.token';

export function getToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

export function setToken(token) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage can be blocked; session simply won't persist */
  }
}

export class ApiError extends Error {
  constructor(status, payload) {
    super(payload?.message || payload?.error || `Request failed (${status})`);
    this.status = status;
    this.code = payload?.error || 'request_failed';
    this.payload = payload || {};
  }
}

export async function api(path, { method = 'GET', body, token = getToken(), raw = false } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
  });
  if (raw) return res;
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { message: text.slice(0, 200) };
    }
  }
  if (!res.ok) throw new ApiError(res.status, data);
  return data ?? {};
}

export const get = (path) => api(path);
export const post = (path, body) => api(path, { method: 'POST', body });
export const patch = (path, body) => api(path, { method: 'PATCH', body });
export const put = (path, body) => api(path, { method: 'PUT', body });
export const del = (path) => api(path, { method: 'DELETE' });

/** Uploads a picked image/file through /api/files and returns the stored file record. */
export async function uploadFile(file, { scope = 'public', channelId = null } = {}) {
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read that file.'));
    reader.readAsDataURL(file);
  });
  const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : '';
  const payload = { name: file.name, mime: file.type || 'application/octet-stream', data: base64, scope };
  if (channelId) payload.channelId = channelId;
  return post('/api/files', payload);
}

/** Opens the authenticated realtime stream with auto-reconnect. */
export function openSocket(onEvent) {
  let socket = null;
  let stream = null;
  let closed = false;
  let retry = 0;
  let timer = null;

  const dispatch = (event) => {
    try {
      const payload = JSON.parse(event.data);
      onEvent(payload);
    } catch {
      /* ignore malformed frames */
    }
  };

  const connectWebSocket = () => {
    if (closed) return;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const token = encodeURIComponent(getToken());
    socket = new WebSocket(`${proto}://${location.host}/ws?token=${token}`);
    socket.onopen = () => {
      retry = 0;
    };
    socket.onmessage = dispatch;
    socket.onclose = () => {
      if (closed) return;
      retry += 1;
      timer = setTimeout(connectWebSocket, Math.min(8000, 500 * 2 ** Math.min(retry, 4)));
    };
    socket.onerror = () => {
      try {
        socket.close();
      } catch {
        /* noop */
      }
    };
  };

  const connect = () => {
    if (closed) return;
    // Server-Sent Events ride on plain HTTP, so they survive proxies that reject
    // the WebSocket upgrade. The client never sends frames, so this is enough.
    if (typeof EventSource === 'function') {
      const token = encodeURIComponent(getToken());
      stream = new EventSource(`/api/events?token=${token}`);
      stream.onopen = () => {
        retry = 0;
      };
      stream.onmessage = dispatch;
      stream.onerror = () => {
        if (!stream) return;
        // A permanently closed stream means the transport is unusable here.
        if (stream.readyState === 2) {
          try {
            stream.close();
          } catch {
            /* noop */
          }
          stream = null;
          connectWebSocket();
        }
      };
      return;
    }
    connectWebSocket();
  };

  connect();

  return {
    send: (payload) => {
      if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload));
    },
    close: () => {
      closed = true;
      if (timer) clearTimeout(timer);
      if (stream) {
        try {
          stream.close();
        } catch {
          /* noop */
        }
        stream = null;
      }
      if (socket) socket.close();
    },
  };
}
