import express from 'express';
import { all, get, run, transaction } from '../db.js';
import { hashPassword, publicUser, requireAuth, verifyPassword } from '../auth.js';
import { cleanText, httpError, notifyUser, serverSummary, transferCoins, walletBalance } from '../core.js';
import { ensureWallet, creditWallet } from '../core.js';
import { onlineUserIds } from '../realtime.js';

const router = express.Router();
router.use(requireAuth);

const DAILY_AMOUNT = 250;
const DAILY_COOLDOWN = 22 * 60 * 60 * 1000;
const USERNAME_RE = /^[a-zA-Z0-9._-]{3,32}$/;

function friendRow(a, b) {
  return get(
    'SELECT * FROM friendships WHERE (requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?)',
    [a, b, b, a]
  );
}

function friendshipPayload(row, viewerId) {
  const otherId = row.requester_id === viewerId ? row.addressee_id : row.requester_id;
  const other = get('SELECT * FROM users WHERE id = ?', [otherId]);
  return {
    id: row.id,
    status: row.status,
    direction: row.requester_id === viewerId ? 'outgoing' : 'incoming',
    createdAt: row.created_at,
    user: publicUser(other),
  };
}

/* --------------------------------- profile --------------------------------- */

router.get('/me', (req, res) => {
  const unread = get('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read = 0', [req.user.id]);
  const memberships = all('SELECT server_id FROM server_members WHERE user_id = ? ORDER BY joined_at ASC', [req.user.id]);
  const friends = get("SELECT COUNT(*) AS c FROM friendships WHERE status = 'accepted' AND (requester_id = ? OR addressee_id = ?)", [
    req.user.id,
    req.user.id,
  ]);
  res.json({
    user: publicUser(req.user),
    wallet: { balance: walletBalance(req.user.id) },
    servers: memberships.map((m) => serverSummary(m.server_id, req.user.id)).filter(Boolean),
    unreadNotifications: Number(unread.c),
    friendsCount: Number(friends.c),
  });
});

router.patch('/me', (req, res) => {
  const fields = [];
  const params = [];
  if (req.body?.displayName !== undefined) {
    const displayName = cleanText(req.body.displayName, 40);
    if (!displayName) throw httpError(400, 'invalid_name', 'Display name cannot be empty.');
    fields.push('display_name = ?');
    params.push(displayName);
  }
  if (req.body?.bio !== undefined) {
    fields.push('bio = ?');
    params.push(cleanText(req.body.bio, 300));
  }
  if (req.body?.locale !== undefined) {
    fields.push('locale = ?');
    params.push(req.body.locale === 'ar' ? 'ar' : 'en');
  }
  for (const [key, column] of [
    ['avatarFileId', 'avatar_file_id'],
    ['bannerFileId', 'banner_file_id'],
  ]) {
    if (req.body?.[key] === undefined) continue;
    if (req.body[key] === null) {
      fields.push(`${column} = NULL`);
      continue;
    }
    const file = get('SELECT * FROM files WHERE id = ?', [Number(req.body[key])]);
    if (!file || file.owner_id !== req.user.id) throw httpError(403, 'file_not_owned', 'You can only use images you uploaded.');
    fields.push(`${column} = ?`);
    params.push(file.id);
  }
  if (!fields.length) return res.json({ user: publicUser(req.user) });
  params.push(req.user.id);
  run(`UPDATE users SET ${fields.join(', ')} WHERE id = ?`, params);
  res.json({ user: publicUser(get('SELECT * FROM users WHERE id = ?', [req.user.id])) });
});

router.post('/me/password', (req, res) => {
  const current = String(req.body?.currentPassword || '');
  const next = String(req.body?.newPassword || '');
  if (!verifyPassword(current, req.user.password_hash)) throw httpError(401, 'invalid_password', 'Current password is incorrect.');
  if (next.length < 8) throw httpError(400, 'weak_password', 'New password must be at least 8 characters.');
  run('UPDATE users SET password_hash = ? WHERE id = ?', [hashPassword(next), req.user.id]);
  run('DELETE FROM sessions WHERE user_id = ?', [req.user.id]);
  res.json({ ok: true, message: 'Password updated. Please sign in again.' });
});

/* ---------------------------------- wallet --------------------------------- */

router.get('/me/wallet', (req, res) => {
  ensureWallet(req.user.id);
  const transactions = all('SELECT * FROM transactions WHERE user_id = ? ORDER BY id DESC LIMIT 60', [req.user.id]);
  const claim = get('SELECT * FROM daily_claims WHERE user_id = ?', [req.user.id]);
  const lastClaim = claim ? Number(claim.last_claim) : 0;
  res.json({
    balance: walletBalance(req.user.id),
    transactions: transactions.map((t) => ({
      id: t.id,
      amount: t.amount,
      kind: t.kind,
      description: t.description,
      serverId: t.server_id,
      createdAt: t.created_at,
    })),
    daily: {
      amount: DAILY_AMOUNT,
      available: !lastClaim || Date.now() - lastClaim >= DAILY_COOLDOWN,
      nextAt: lastClaim ? lastClaim + DAILY_COOLDOWN : 0,
    },
  });
});

router.post('/me/wallet/daily', (req, res) => {
  const claim = get('SELECT * FROM daily_claims WHERE user_id = ?', [req.user.id]);
  const lastClaim = claim ? Number(claim.last_claim) : 0;
  if (lastClaim && Date.now() - lastClaim < DAILY_COOLDOWN) {
    throw httpError(429, 'already_claimed', 'You already claimed today. Come back later.');
  }
  const balance = transaction(() => {
    run('INSERT OR REPLACE INTO daily_claims (user_id, last_claim) VALUES (?,?)', [req.user.id, Date.now()]);
    return creditWallet(req.user.id, DAILY_AMOUNT, 'daily_reward', 'Daily V-Coins reward');
  });
  res.json({ balance, amount: DAILY_AMOUNT });
});

router.post('/me/wallet/transfer', (req, res) => {
  const target = String(req.body?.username || '').trim();
  const amount = Math.trunc(Number(req.body?.amount));
  if (!target) throw httpError(400, 'invalid_target', 'Enter the username of the recipient.');
  if (!Number.isFinite(amount) || amount <= 0) throw httpError(400, 'invalid_amount', 'Enter a valid amount.');
  if (amount > 100_000) throw httpError(400, 'amount_too_large', 'Single transfers are limited to 100,000 V-Coins.');
  const user = get('SELECT * FROM users WHERE username = ? AND is_bot = 0', [target]);
  if (!user) throw httpError(404, 'user_not_found', 'Recipient not found.');
  const result = transferCoins(req.user.id, user.id, amount);
  res.json(result);
});

/* --------------------------------- friends --------------------------------- */

router.get('/friends', (req, res) => {
  const rows = all(
    'SELECT * FROM friendships WHERE requester_id = ? OR addressee_id = ? ORDER BY updated_at DESC',
    [req.user.id, req.user.id]
  );
  const payload = rows.map((row) => friendshipPayload(row, req.user.id));
  const online = new Set(onlineUserIds());
  res.json({
    friends: payload.filter((f) => f.status === 'accepted').map((f) => ({ ...f, online: online.has(f.user.id) })),
    incoming: payload.filter((f) => f.status === 'pending' && f.direction === 'incoming'),
    outgoing: payload.filter((f) => f.status === 'pending' && f.direction === 'outgoing'),
  });
});

router.post('/friends/requests', (req, res) => {
  const username = String(req.body?.username || '').trim();
  if (!USERNAME_RE.test(username)) throw httpError(400, 'invalid_username', 'Enter a valid username.');
  const target = get('SELECT * FROM users WHERE username = ? AND is_bot = 0', [username]);
  if (!target) throw httpError(404, 'user_not_found', 'No VELORIX user with that username.');
  if (target.id === req.user.id) throw httpError(400, 'invalid_target', 'You cannot add yourself.');
  const existing = friendRow(req.user.id, target.id);
  if (existing) {
    if (existing.status === 'accepted') throw httpError(409, 'already_friends', 'You are already friends.');
    if (existing.requester_id === req.user.id) throw httpError(409, 'request_pending', 'Request already sent.');
    run("UPDATE friendships SET status = 'accepted', updated_at = ? WHERE id = ?", [Date.now(), existing.id]);
    notifyUser(target.id, { kind: 'friend', title: 'Friend request accepted', body: `${req.user.display_name} accepted your friend request.` });
    return res.json({ friendship: friendshipPayload(get('SELECT * FROM friendships WHERE id = ?', [existing.id]), req.user.id) });
  }
  const ts = Date.now();
  const { lastId } = run(
    "INSERT INTO friendships (requester_id, addressee_id, status, created_at, updated_at) VALUES (?,?,'pending',?,?)",
    [req.user.id, target.id, ts, ts]
  );
  notifyUser(target.id, {
    kind: 'friend',
    title: 'New friend request',
    body: `${req.user.display_name} (@${req.user.username}) wants to be friends.`,
  });
  res.status(201).json({ friendship: friendshipPayload(get('SELECT * FROM friendships WHERE id = ?', [lastId]), req.user.id) });
});

router.post('/friends/requests/:id/accept', (req, res) => {
  const row = get('SELECT * FROM friendships WHERE id = ?', [Number(req.params.id)]);
  if (!row) throw httpError(404, 'request_not_found', 'Friend request not found.');
  if (row.addressee_id !== req.user.id) throw httpError(403, 'not_addressee', 'You cannot accept this request.');
  if (row.status === 'accepted') return res.json({ friendship: friendshipPayload(row, req.user.id) });
  run("UPDATE friendships SET status = 'accepted', updated_at = ? WHERE id = ?", [Date.now(), row.id]);
  notifyUser(row.requester_id, {
    kind: 'friend',
    title: 'Friend request accepted',
    body: `${req.user.display_name} accepted your friend request.`,
  });
  res.json({ friendship: friendshipPayload(get('SELECT * FROM friendships WHERE id = ?', [row.id]), req.user.id) });
});

router.post('/friends/requests/:id/decline', (req, res) => {
  const row = get('SELECT * FROM friendships WHERE id = ?', [Number(req.params.id)]);
  if (!row) throw httpError(404, 'request_not_found', 'Friend request not found.');
  if (row.addressee_id !== req.user.id) throw httpError(403, 'not_addressee', 'You cannot decline this request.');
  run('DELETE FROM friendships WHERE id = ?', [row.id]);
  res.json({ ok: true });
});

router.delete('/friends/:id', (req, res) => {
  const row = get('SELECT * FROM friendships WHERE id = ?', [Number(req.params.id)]);
  if (!row) throw httpError(404, 'request_not_found', 'Friend link not found.');
  if (row.requester_id !== req.user.id && row.addressee_id !== req.user.id) throw httpError(403, 'forbidden');
  run('DELETE FROM friendships WHERE id = ?', [row.id]);
  res.json({ ok: true });
});

/* ------------------------------ notifications ------------------------------ */

router.get('/notifications', (req, res) => {
  const rows = all('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 60', [req.user.id]);
  const unread = get('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read = 0', [req.user.id]);
  res.json({
    notifications: rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      title: r.title,
      body: r.body,
      serverId: r.server_id,
      read: !!r.read,
      createdAt: r.created_at,
    })),
    unread: Number(unread.c),
  });
});

router.post('/notifications/read', (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter(Number.isFinite) : [];
  if (ids.length) {
    run(`UPDATE notifications SET read = 1 WHERE user_id = ? AND id IN (${ids.map(() => '?').join(',')})`, [req.user.id, ...ids]);
  } else {
    run('UPDATE notifications SET read = 1 WHERE user_id = ?', [req.user.id]);
  }
  res.json({ ok: true });
});

router.delete('/notifications/:id', (req, res) => {
  run('DELETE FROM notifications WHERE id = ? AND user_id = ?', [Number(req.params.id), req.user.id]);
  res.json({ ok: true });
});

/* ---------------------------------- users ---------------------------------- */

router.get('/users', (req, res) => {
  const query = cleanText(req.query.q, 40);
  if (query.length < 2) return res.json({ users: [] });
  const rows = all('SELECT * FROM users WHERE is_bot = 0 AND (username LIKE ? OR display_name LIKE ?) ORDER BY username ASC LIMIT 12', [
    `%${query}%`,
    `%${query}%`,
  ]);
  res.json({ users: rows.map(publicUser) });
});

router.get('/users/:id', (req, res) => {
  const user = get('SELECT * FROM users WHERE id = ?', [Number(req.params.id)]);
  if (!user) throw httpError(404, 'user_not_found', 'User not found.');
  const link = friendRow(req.user.id, user.id);
  const mutual = all(
    `SELECT sm.server_id FROM server_members sm
     JOIN server_members me ON me.server_id = sm.server_id AND me.user_id = ?
     WHERE sm.user_id = ?`,
    [req.user.id, user.id]
  ).map((row) => serverSummary(row.server_id, req.user.id)).filter(Boolean);
  res.json({
    user: publicUser(user),
    friendship: link ? friendshipPayload(link, req.user.id) : null,
    mutualServers: mutual,
  });
});

export default router;
