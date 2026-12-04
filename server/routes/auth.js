import express from 'express';
import { all, get, run } from '../db.js';
import { createSession, destroySession, hashPassword, publicUser, requireAuth, throttle, verifyPassword } from '../auth.js';
import { creditWallet, ensureWallet, notifyUser, walletBalance } from '../core.js';
import { serverSummary } from '../core.js';

const router = express.Router();

const USERNAME_RE = /^[a-zA-Z0-9._-]{3,32}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

router.post('/register', (req, res) => {
  const ip = req.ip || 'unknown';
  if (!throttle(`register:${ip}`, 20, 60_000)) return res.status(429).json({ error: 'rate_limited' });
  const username = String(req.body?.username || '').trim();
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const displayName = String(req.body?.displayName || username).trim().slice(0, 40) || username;

  if (!USERNAME_RE.test(username)) {
    return res.status(400).json({ error: 'invalid_username', message: 'Username must be 3-32 characters (letters, numbers, dot, dash, underscore).' });
  }
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'invalid_email', message: 'Enter a valid email address.' });
  if (password.length < 8) return res.status(400).json({ error: 'weak_password', message: 'Password must be at least 8 characters.' });
  if (get('SELECT id FROM users WHERE username = ?', [username])) {
    return res.status(409).json({ error: 'username_taken', message: 'This username is already taken.' });
  }
  if (get('SELECT id FROM users WHERE email = ?', [email])) {
    return res.status(409).json({ error: 'email_taken', message: 'This email is already registered.' });
  }

  const ts = Date.now();
  const { lastId } = run(
    `INSERT INTO users (username, email, password_hash, display_name, bio, avatar_file_id, banner_file_id, locale, is_bot, badges, created_at)
     VALUES (?,?,?,?, '', NULL, NULL, ?, 0, '[]', ?)`,
    [username, email, hashPassword(password), displayName, String(req.body?.locale || 'en') === 'ar' ? 'ar' : 'en', ts]
  );
  ensureWallet(lastId);
  creditWallet(lastId, 500, 'welcome_bonus', 'Welcome to VELORIX');
  notifyUser(lastId, { kind: 'system', title: 'Welcome to VELORIX', body: 'Your account is ready. Create a server to get started.' });
  const token = createSession(lastId);
  const user = get('SELECT * FROM users WHERE id = ?', [lastId]);
  res.status(201).json({ token, user: publicUser(user), wallet: { balance: walletBalance(lastId) } });
});

router.post('/login', (req, res) => {
  const login = String(req.body?.login || req.body?.email || req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  const ip = req.ip || 'unknown';
  if (!throttle(`login:${ip}:${login.toLowerCase()}`, 10, 60_000)) return res.status(429).json({ error: 'rate_limited' });
  if (!login || !password) return res.status(400).json({ error: 'missing_credentials' });
  const user = get('SELECT * FROM users WHERE email = ? OR username = ?', [login.toLowerCase(), login]);
  if (!user || !verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ error: 'invalid_credentials', message: 'Incorrect username or password.' });
  }
  if (user.is_bot) return res.status(403).json({ error: 'bot_account' });
  const token = createSession(user.id);
  res.json({ token, user: publicUser(user), wallet: { balance: walletBalance(user.id) } });
});

router.post('/logout', requireAuth, (req, res) => {
  destroySession(req.token);
  res.json({ ok: true });
});

router.get('/me', requireAuth, (req, res) => {
  const memberships = all('SELECT server_id FROM server_members WHERE user_id = ? ORDER BY joined_at ASC', [req.user.id]);
  const servers = memberships.map((m) => serverSummary(m.server_id, req.user.id)).filter(Boolean);
  const unread = get('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read = 0', [req.user.id]);
  const friends = get("SELECT COUNT(*) AS c FROM friendships WHERE status = 'accepted' AND (requester_id = ? OR addressee_id = ?)", [
    req.user.id,
    req.user.id,
  ]);
  res.json({
    user: publicUser(req.user),
    servers,
    wallet: { balance: walletBalance(req.user.id) },
    unreadNotifications: Number(unread.c),
    friendsCount: Number(friends.c),
  });
});

export default router;
