import crypto from 'node:crypto';
import { get, run } from './db.js';

const SESSION_TTL = 1000 * 60 * 60 * 24 * 30; // 30 days

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password, stored) {
  if (!stored || typeof stored !== 'string') return false;
  const [scheme, salt, hash] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const candidate = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(hash, 'hex');
  if (candidate.length !== expected.length) return false;
  return crypto.timingSafeEqual(candidate, expected);
}

export function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const ts = Date.now();
  run('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?,?,?,?)', [token, userId, ts, ts + SESSION_TTL]);
  return token;
}

export function destroySession(token) {
  if (!token) return;
  run('DELETE FROM sessions WHERE token = ?', [token]);
}

export function tokenFromRequest(req) {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) return header.slice(7).trim();
  const cookie = req.headers.cookie || '';
  const match = cookie.match(/(?:^|;\s*)velorix_token=([^;]+)/);
  if (match) return decodeURIComponent(match[1]);
  if (req.query && typeof req.query.token === 'string') return req.query.token;
  return null;
}

export function userFromToken(token) {
  if (!token) return null;
  const session = get('SELECT * FROM sessions WHERE token = ?', [token]);
  if (!session) return null;
  if (session.expires_at < Date.now()) {
    run('DELETE FROM sessions WHERE token = ?', [token]);
    return null;
  }
  const user = get('SELECT * FROM users WHERE id = ?', [session.user_id]);
  return user || null;
}

export function requireAuth(req, res, next) {
  const token = tokenFromRequest(req);
  const user = userFromToken(token);
  if (!user) return res.status(401).json({ error: 'unauthorized', message: 'Authentication required.' });
  req.user = user;
  req.token = token;
  next();
}

export function publicUser(row) {
  if (!row) return null;
  let badges = [];
  try {
    badges = JSON.parse(row.badges || '[]');
  } catch {
    badges = [];
  }
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    bio: row.bio || '',
    avatarUrl: row.avatar_file_id ? `/api/files/${row.avatar_file_id}` : null,
    bannerUrl: row.banner_file_id ? `/api/files/${row.banner_file_id}` : null,
    locale: row.locale || 'en',
    isBot: !!row.is_bot,
    badges,
    createdAt: row.created_at,
  };
}

// Basic in-memory brute-force protection for credential endpoints.
const attempts = new Map();

export function throttle(key, limit = 12, windowMs = 60_000) {
  const ts = Date.now();
  const entry = attempts.get(key);
  if (!entry || ts - entry.start > windowMs) {
    attempts.set(key, { start: ts, count: 1 });
    return true;
  }
  entry.count += 1;
  return entry.count <= limit;
}
