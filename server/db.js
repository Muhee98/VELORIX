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
  status TEXT NOT NULL DEFAULT 'online',
  custom_status TEXT NOT NULL DEFAULT '',
  privacy TEXT NOT NULL DEFAULT '{}',
  notification_prefs TEXT NOT NULL DEFAULT '{}',
  decoration TEXT NOT NULL DEFAULT '',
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
  language TEXT NOT NULL DEFAULT 'en',
  region TEXT NOT NULL DEFAULT 'auto',
  visibility TEXT NOT NULL DEFAULT 'private',
  discoverable INTEGER NOT NULL DEFAULT 0,
  verified INTEGER NOT NULL DEFAULT 0,
  verification_level INTEGER NOT NULL DEFAULT 0,
  welcome_message TEXT NOT NULL DEFAULT '',
  goodbye_message TEXT NOT NULL DEFAULT '',
  welcome_channel_id INTEGER,
  theme TEXT NOT NULL DEFAULT 'gold',
  background_file_id INTEGER,
  invite_appearance TEXT NOT NULL DEFAULT '{}',
  boost_testing INTEGER NOT NULL DEFAULT 1,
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
  icon TEXT NOT NULL DEFAULT '',
  mentionable INTEGER NOT NULL DEFAULT 1,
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
  position INTEGER NOT NULL DEFAULT 0,
  icon TEXT NOT NULL DEFAULT '',
  is_private INTEGER NOT NULL DEFAULT 0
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
  icon TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  slowmode INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS category_overwrites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id INTEGER NOT NULL,
  target_type TEXT NOT NULL,
  target_id INTEGER NOT NULL,
  allow TEXT NOT NULL DEFAULT '0',
  deny TEXT NOT NULL DEFAULT '0'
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
  reply_to INTEGER,
  pinned INTEGER NOT NULL DEFAULT 0,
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

CREATE TABLE IF NOT EXISTS user_blocks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  blocked_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(user_id, blocked_id)
);

CREATE TABLE IF NOT EXISTS dm_channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL DEFAULT 'direct',
  name TEXT NOT NULL DEFAULT '',
  owner_id INTEGER NOT NULL,
  icon_file_id INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS dm_members (
  channel_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (channel_id, user_id)
);

CREATE TABLE IF NOT EXISTS dm_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  attachment_file_id INTEGER,
  reply_to INTEGER,
  created_at INTEGER NOT NULL,
  edited_at INTEGER,
  deleted INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS dm_reads (
  channel_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  last_read INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (channel_id, user_id)
);

CREATE TABLE IF NOT EXISTS warnings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  moderator_id INTEGER NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_id INTEGER NOT NULL,
  reporter_id INTEGER NOT NULL,
  target_user_id INTEGER,
  message_id INTEGER,
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  resolved_by INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS automod_config (
  server_id INTEGER PRIMARY KEY,
  spam INTEGER NOT NULL DEFAULT 1,
  links INTEGER NOT NULL DEFAULT 0,
  invites INTEGER NOT NULL DEFAULT 1,
  caps INTEGER NOT NULL DEFAULT 1,
  spam_window INTEGER NOT NULL DEFAULT 10,
  spam_limit INTEGER NOT NULL DEFAULT 6,
  blocked_words TEXT NOT NULL DEFAULT '[]',
  blocked_links TEXT NOT NULL DEFAULT '[]',
  action TEXT NOT NULL DEFAULT 'delete',
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS webhooks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_id INTEGER NOT NULL,
  channel_id INTEGER,
  name TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  url TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'outgoing',
  created_by INTEGER NOT NULL,
  last_used INTEGER NOT NULL DEFAULT 0,
  uses INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS integrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  config TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS boost_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  level INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'vcoins',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS shop_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  name_ar TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'cosmetic',
  price INTEGER NOT NULL DEFAULT 0,
  value TEXT NOT NULL DEFAULT '',
  icon TEXT NOT NULL DEFAULT '✨',
  min_boost_level INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS purchases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  item_id INTEGER NOT NULL,
  server_id INTEGER,
  price INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS member_activity (
  server_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  last_seen INTEGER NOT NULL DEFAULT 0,
  message_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (server_id, user_id)
);

CREATE TABLE IF NOT EXISTS moderation_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_id INTEGER NOT NULL,
  actor_id INTEGER,
  target_id INTEGER,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_channel ON messages(channel_id, id);
CREATE INDEX IF NOT EXISTS idx_dm_messages ON dm_messages(channel_id, id);
CREATE INDEX IF NOT EXISTS idx_dm_members ON dm_members(user_id);
CREATE INDEX IF NOT EXISTS idx_warnings ON warnings(server_id, user_id);
CREATE INDEX IF NOT EXISTS idx_reports ON reports(server_id, status);
CREATE INDEX IF NOT EXISTS idx_blocks ON user_blocks(user_id);
CREATE INDEX IF NOT EXISTS idx_boost_history ON boost_history(server_id, id);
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
  migrateColumns();
  seed();
  seedShop();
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

function columnExists(table, column) {
  const rows = all(`PRAGMA table_info(${table})`);
  return rows.some((r) => String(r.name) === column);
}

/**
 * Adds columns introduced after the first release so an existing sqlite file
 * keeps working. New tables are covered by CREATE TABLE IF NOT EXISTS above.
 */
const COLUMN_MIGRATIONS = [
  ['users', 'status', "TEXT NOT NULL DEFAULT 'online'"],
  ['users', 'is_admin', 'INTEGER NOT NULL DEFAULT 0'],
  ['users', 'custom_status', "TEXT NOT NULL DEFAULT ''"],
  ['users', 'privacy', "TEXT NOT NULL DEFAULT '{}'"],
  ['users', 'notification_prefs', "TEXT NOT NULL DEFAULT '{}'"],
  ['users', 'decoration', "TEXT NOT NULL DEFAULT ''"],
  ['servers', 'language', "TEXT NOT NULL DEFAULT 'en'"],
  ['servers', 'region', "TEXT NOT NULL DEFAULT 'auto'"],
  ['servers', 'visibility', "TEXT NOT NULL DEFAULT 'private'"],
  ['servers', 'discoverable', 'INTEGER NOT NULL DEFAULT 0'],
  ['servers', 'verified', 'INTEGER NOT NULL DEFAULT 0'],
  ['servers', 'verification_level', 'INTEGER NOT NULL DEFAULT 0'],
  ['servers', 'welcome_message', "TEXT NOT NULL DEFAULT ''"],
  ['servers', 'goodbye_message', "TEXT NOT NULL DEFAULT ''"],
  ['servers', 'welcome_channel_id', 'INTEGER'],
  ['servers', 'theme', "TEXT NOT NULL DEFAULT 'gold'"],
  ['servers', 'background_file_id', 'INTEGER'],
  ['servers', 'invite_appearance', "TEXT NOT NULL DEFAULT '{}'"],
  ['servers', 'boost_testing', 'INTEGER NOT NULL DEFAULT 1'],
  ['roles', 'icon', "TEXT NOT NULL DEFAULT ''"],
  ['roles', 'mentionable', 'INTEGER NOT NULL DEFAULT 1'],
  ['categories', 'icon', "TEXT NOT NULL DEFAULT ''"],
  ['categories', 'is_private', 'INTEGER NOT NULL DEFAULT 0'],
  ['channels', 'icon', "TEXT NOT NULL DEFAULT ''"],
  ['channels', 'description', "TEXT NOT NULL DEFAULT ''"],
  ['channels', 'slowmode', 'INTEGER NOT NULL DEFAULT 0'],
  ['messages', 'reply_to', 'INTEGER'],
  ['messages', 'pinned', 'INTEGER NOT NULL DEFAULT 0'],
];

function migrateColumns() {
  for (const [table, column, ddl] of COLUMN_MIGRATIONS) {
    if (!columnExists(table, column)) {
      raw.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
    }
  }
}

function seedShop() {
  const count = get('SELECT COUNT(*) AS c FROM shop_items');
  if (count && count.c > 0) return;
  const items = [
    { slug: 'badge-gold', name: 'Gold Laurel Badge', name_ar: 'شارة الغار الذهبية', kind: 'badge', price: 400, value: 'GOLD_LAUREL', icon: '🏅' },
    { slug: 'badge-founder', name: 'Founder Badge', name_ar: 'شارة المؤسس', kind: 'badge', price: 1200, value: 'FOUNDER', icon: '👑' },
    { slug: 'deco-aurum', name: 'Aurum Profile Frame', name_ar: 'إطار أوروم', kind: 'decoration', price: 650, value: 'aurum', icon: '🖼️' },
    { slug: 'deco-noir', name: 'Noir Profile Frame', name_ar: 'إطار نوار', kind: 'decoration', price: 650, value: 'noir', icon: '🌑' },
    { slug: 'effect-shimmer', name: 'Shimmer Name Effect', name_ar: 'تأثير اللمعان', kind: 'effect', price: 900, value: 'shimmer', icon: '✨' },
    { slug: 'theme-obsidian', name: 'Obsidian Server Theme', name_ar: 'ثيم أوبسيديان', kind: 'theme', price: 1500, value: 'obsidian', icon: '🎨', min_boost_level: 1 },
    { slug: 'theme-royal', name: 'Royal Gold Server Theme', name_ar: 'ثيم الذهب الملكي', kind: 'theme', price: 2500, value: 'royal', icon: '👑', min_boost_level: 2 },
    { slug: 'deco-server-banner', name: 'Server Banner Frame', name_ar: 'إطار بانر السيرفر', kind: 'server', price: 1100, value: 'banner-frame', icon: '🏰', min_boost_level: 1 },
  ];
  const ts = now();
  for (const item of items) {
    run(
      'INSERT INTO shop_items (slug, name, name_ar, kind, price, value, icon, min_boost_level, active) VALUES (?,?,?,?,?,?,?,?,1)',
      [item.slug, item.name, item.name_ar, item.kind, item.price, item.value, item.icon, item.min_boost_level || 0]
    );
  }
  void ts;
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
