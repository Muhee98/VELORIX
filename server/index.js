import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { all, get, initDb } from './db.js';
import { attachRealtime, attachSse } from './realtime.js';
import authRouter from './routes/auth.js';
import filesRouter from './routes/files.js';
import serversRouter, { publicRouter as invitesPublicRouter } from './routes/servers.js';
import channelsRouter from './routes/channels.js';
import meRouter from './routes/me.js';
import socialRouter, { publicRouter as socialPublicRouter } from './routes/social.js';
import { PERMISSION_LIST } from './permissions.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '12mb' }));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  if (req.path.startsWith('/api')) res.setHeader('Cache-Control', 'no-store');
  next();
});

app.get('/api/health', (req, res) => {
  // `status` mirrors the HTTP status code so probes that only read the body
  // still get a machine-readable liveness signal.
  res.json({ ok: true, status: res.statusCode, app: 'VELORIX', time: Date.now() });
});

app.get('/api/meta', (req, res) => {
  const bots = all('SELECT * FROM bots ORDER BY price ASC, name ASC').map((bot) => ({
    id: bot.id,
    slug: bot.slug,
    name: bot.name,
    description: bot.description,
    descriptionAr: bot.description_ar,
    category: bot.category,
    icon: bot.icon,
    price: bot.price,
    features: JSON.parse(bot.features || '[]'),
    installs: Number(get('SELECT COUNT(*) AS c FROM server_bots WHERE bot_id = ?', [bot.id]).c),
  }));
  res.json({
    app: 'VELORIX',
    permissions: PERMISSION_LIST.map((p) => ({ key: p.key, bit: p.bit.toString(), group: p.group, en: p.en, ar: p.ar, hint: p.hint || '' })),
    bots,
    boostCost: 500,
    dailyReward: 250,
  });
});

app.use('/api/auth', authRouter);
app.use('/api/invites', invitesPublicRouter);
app.use('/api/social', socialPublicRouter);
app.use('/api/files', filesRouter);
app.use('/api/servers', serversRouter);
app.use('/api/channels', channelsRouter);
app.use('/api', meRouter);
app.use('/api/social', socialRouter);
attachSse(app);

app.use('/api', (req, res) => res.status(404).json({ error: 'not_found', message: 'Unknown API endpoint.' }));

if (fs.existsSync(DIST)) {
  app.use(express.static(DIST, { index: false, maxAge: '1h', setHeaders: (res, filePath) => {
    if (filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
  } }));
  app.get(/.*/, (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    res.sendFile(path.join(DIST, 'index.html'));
  });
} else {
  app.get('/', (req, res) => {
    res.status(503).type('text/plain').send('VELORIX client is not built yet. Run: npm run build');
  });
}

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || 500;
  if (status >= 500) console.error('[velorix]', err);
  res.status(status).json({
    error: err.code || (status === 500 ? 'internal_error' : 'request_failed'),
    message: status === 500 && !err.code ? 'Something went wrong on the server.' : err.message,
  });
});

async function main() {
  await initDb();
  const server = http.createServer(app);
  attachRealtime(server);
  server.listen(PORT, HOST, () => {
    console.log(`VELORIX listening on http://${HOST}:${PORT}`);
  });
}

main().catch((err) => {
  console.error('[velorix] failed to start', err);
  process.exit(1);
});
