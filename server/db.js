import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import initSqlJs from 'sql.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.VELORIX_DATA_DIR || path.join(__dirname, '..', 'data');
const DB_FILE = process.env.VELORIX_DB || path.join(DATA_DIR, 'velorix.sqlite');
const PERSIST = !DB_FILE.startsWith(':memory:');

let SQL = null;
let raw = null;
let saveTimer = null;
let dirty = false;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  bio TEXT NOT NULL DEFAULT '',
  avatar_file_id INTEGER,
  banner_file_id INTEGER,
  locale TEXT NOT NULL DEFAULT 'en',
  is_bot INTEGER NOT NULL DEFAULT 0,
  badges TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id INTEGER,
  name TEXT NOT NULL DEFAULT 'file',
  mime TEXT NOT NULL DEFAULT 'application/octet-stream',
  size INTEGER NOT NULL DEFAULT 0,
  data TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'public',
  server_id INTEGER,
  channel_id INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS servers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  owner_id INTEGER NOT NULL,
  icon_file_id INTEGER,
  banner_file_id INTEGER,
  boost_level INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS invites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  server_id INTEGER NOT NULL,
  created_by INTEGER NOT NULL,
  max_uses INTEGER NOT NULL DEFAULT 0,
  uses INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS server_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  nickname TEXT NOT NULL DEFAULT '',
  joined_at INTEGER NOT NULL,
  timeout_until INTEGER NOT NULL DEFAULT 0,
  UNIQUE(server_id, user_id)
);

CREATE TABLE IF NOT EXISTS roles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#c9a227',
  position INTEGER NOT NULL DEFAULT 1,
  permissions TEXT NOT NULL DEFAULT '0',
  is_everyone INTEGER NOT NULL DEFAULT 0,
  is_booster INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS member_roles (
  server_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  role_id INTEGER NOT NULL,
  PRIMARY KEY (server_id, user_id, role_id)
);

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_id INTEGER NOT NULL,
  category_id INTEGER,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'text',
  position INTEGER NOT NULL DEFAULT 0,
  topic TEXT NOT NULL DEFAULT '',
  is_private INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS channel_overwrites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id INTEGER NOT NULL,
  target_type TEXT NOT NULL,
  target_id INTEGER NOT NULL,
  allow TEXT NOT NULL DEFAULT '0',
  deny TEXT NOT NULL DEFAULT '0',
  UNIQUE(channel_id, target_type, target_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id INTEGER NOT NULL,
  server_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  attachment_file_id INTEGER,
  created_at INTEGER NOT NULL,
  edited_at INTEGER,
  deleted INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS reactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  emoji TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(message_id, user_id, emoji)
);

CREATE TABLE IF NOT EXISTS bans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  moderator_id INTEGER NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  UNIQUE(server_id, user_id)
);

CREATE TABLE IF NOT EXISTS boosts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(server_id, user_id)
);

CREATE TABLE IF NOT EXISTS wallets (
  user_id INTEGER PRIMARY KEY,
  balance INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  amount INTEGER NOT NULL,
  kind TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  server_id INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_id INTEGER NOT NULL,
  actor_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  meta TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS friendships (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  requester_id INTEGER NOT NULL,
  addressee_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(requester_id, addressee_id)
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  server_id INTEGER,
  read INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS bots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  description_ar TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'utility',
  icon TEXT NOT NULL DEFAULT '🤖',
  price INTEGER NOT NULL DEFAULT 0,
  features TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS server_bots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_id INTEGER NOT NULL,
  bot_id INTEGER NOT NULL,
  installed_by INTEGER NOT NULL,
  installed_at INTEGER NOT NULL,
  config TEXT NOT NULL DEFAULT '{}',
  UNIQUE(server_id, bot_id)
);

CREATE TABLE IF NOT EXISTS daily_claims (
  user_id INTEGER PRIMARY KEY,
  last_claim INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_channel ON messages(channel_id, id);
CREATE INDEX IF NOT EXISTS idx_members_server ON server_members(server_id);
CREATE INDEX IF NOT EXISTS idx_member_roles_server ON member_roles(server_id, user_id);
CREATE INDEX IF NOT EXISTS idx_roles_server ON roles(server_id);
CREATE INDEX IF NOT EXISTS idx_channels_server ON channels(server_id);
CREATE INDEX IF NOT EXISTS idx_audit_server ON audit_logs(server_id, id);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read);
CREATE INDEX IF NOT EXISTS idx_transactions_user ON transactions(user_id, id);
`;

export function now() {
  return Date.now();
}

function scheduleSave() {
  dirty = true;
  if (!PERSIST) return;
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveNow();
  }, 150);
  if (typeof saveTimer.unref === 'function') saveTimer.unref();
}

export function saveNow() {
  if (!PERSIST || !raw || !dirty) return;
  try {
    fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
    const bytes = raw.export();
    const tmp = `${DB_FILE}.tmp`;
    fs.writeFileSync(tmp, Buffer.from(bytes));
    fs.renameSync(tmp, DB_FILE);
    dirty = false;
  } catch (err) {
    console.error('[velorix] failed to persist database', err.message);
  }
}

export async function initDb() {
  SQL = await initSqlJs({
    locateFile: (file) => path.join(__dirname, '..', 'node_modules', 'sql.js', 'dist', file),
  });
  if (PERSIST && fs.existsSync(DB_FILE)) {
    raw = new SQL.Database(fs.readFileSync(DB_FILE));
  } else {
    raw = new SQL.Database();
  }
  raw.exec(SCHEMA);
  seed();
  saveNow();
  return api;
}

function seed() {
  const count = get('SELECT COUNT(*) AS c FROM bots');
  if (count && count.c > 0) return;
  const bots = [
    {
      slug: 'guardian',
      name: 'Guardian',
      icon: '🛡️',
      category: 'moderation',
      price: 500,
      description: 'Automated anti-spam, raid shield and instant moderation actions with full audit entries.',
      description_ar: 'حماية تلقائية من السبام والغزو مع إجراءات إشراف فورية وسجل تدقيق كامل.',
      features: ['Spam shield', 'Raid detection', 'Auto moderation log'],
    },
    {
      slug: 'welcomer',
      name: 'Welcomer',
      icon: '👋',
      category: 'community',
      price: 300,
      description: 'Greets every new member in your welcome channel and assigns the arrival badge.',
      description_ar: 'يرحّب بكل عضو جديد في قناة الترحيب ويمنح شارة الوصول.',
      features: ['Join greetings', 'Auto welcome message', 'Member milestones'],
    },
    {
      slug: 'economy',
      name: 'Vault Keeper',
      icon: '🪙',
      category: 'economy',
      price: 750,
      description: 'Runs V-Coin lotteries, weekly payouts and economy leaderboards.',
      description_ar: 'يدير سحوبات V-Coins والمدفوعات الأسبوعية ولوحات الصدارة الاقتصادية.',
      features: ['Lotteries', 'Weekly payouts', 'Leaderboards'],
    },
    {
      slug: 'musebox',
      name: 'Musebox',
      icon: '🎵',
      category: 'voice',
      price: 900,
      description: 'Announces voice sessions, queues and playback status in your music channel.',
      description_ar: 'يعلن جلسات الصوت وقوائم التشغيل في قناة الموسيقى.',
      features: ['Session announcements', 'Queue posts', 'Voice stats'],
    },
    {
      slug: 'scribe',
      name: 'Scribe',
      icon: '📜',
      category: 'utility',
      price: 400,
      description: 'Publishes searchable channel digests and moderation summaries on demand.',
      description_ar: 'ينشر ملخصات قابلة للبحث للقنوات وملخصات الإشراف عند الطلب.',
      features: ['Channel digest', 'Mod summaries', 'Archive posts'],
    },
    {
      slug: 'sentinel',
      name: 'Sentinel',
      icon: '⚔️',
      category: 'security',
      price: 1200,
      description: 'Audits role changes, tracks permission escalations and reports suspicious activity.',
      description_ar: 'يدقق تغييرات الرتب ويتتبع تصعيد الصلاحيات ويبلّغ عن النشاط المشبوه.',
      features: ['Permission audits', 'Escalation alerts', 'Security report'],
    },
  ];
  const ts = now();
  for (const b of bots) {
    run(
      `INSERT INTO bots (slug, name, description, description_ar, category, icon, price, features, created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [b.slug, b.name, b.description, b.description_ar, b.category, b.icon, b.price, JSON.stringify(b.features), ts]
    );
  }
}

function bindable(params) {
  return params.map((p) => {
    if (p === undefined || p === null) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    if (typeof p === 'bigint') return p.toString();
    if (typeof p === 'number') return Number.isInteger(p) ? p : p;
    if (p instanceof Date) return p.getTime();
    return p;
  });
}

export function all(sql, params = []) {
  const stmt = raw.prepare(sql);
  try {
    stmt.bind(bindable(params));
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    return rows;
  } finally {
    stmt.free();
  }
}

export function get(sql, params = []) {
  const rows = all(sql, params);
  return rows.length ? rows[0] : null;
}

export function run(sql, params = []) {
  raw.run(sql, bindable(params));
  const changes = raw.getRowsModified();
  const row = get('SELECT last_insert_rowid() AS id');
  scheduleSave();
  return { changes, lastId: row ? row.id : null };
}

export function transaction(fn) {
  raw.exec('BEGIN');
  try {
    const result = fn();
    raw.exec('COMMIT');
    scheduleSave();
    return result;
  } catch (err) {
    try {
      raw.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  }
}

export const api = { all, get, run, transaction, initDb, saveNow, now, DB_FILE };

process.on('SIGTERM', () => {
  saveNow();
  process.exit(0);
});
process.on('SIGINT', () => {
  saveNow();
  process.exit(0);
});
process.on('exit', () => saveNow());
