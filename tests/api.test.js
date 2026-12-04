import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = 3900 + Math.floor(Math.random() * 80);
const BASE = `http://127.0.0.1:${PORT}`;

let child = null;
const bits = new Map();

async function waitForServer() {
  for (let i = 0; i < 120; i += 1) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('server did not start');
}

test.before(async () => {
  child = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], {
    env: { ...process.env, PORT: String(PORT), VELORIX_DB: ':memory:', VELORIX_DATA_DIR: path.join(__dirname, '.tmp') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', (chunk) => process.stderr.write(`[server] ${chunk}`));
  await waitForServer();
  const { json: meta } = await api('GET', '/api/meta');
  for (const p of meta.permissions) bits.set(p.key, BigInt(p.bit));
});

test.after(() => {
  if (child) child.kill('SIGTERM');
});

async function api(method, url, { token, body, raw = false } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}${url}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  if (raw) return { status: res.status, json, res };
  return { status: res.status, json };
}

function mask(...keys) {
  return keys.reduce((acc, key) => acc | (bits.get(key) ?? 0n), 0n).toString();
}

async function register(username) {
  const { status, json } = await api('POST', '/api/auth/register', {
    body: { username, email: `${username}@velorix.test`, password: 'VelorixPass1', displayName: username.toUpperCase() },
  });
  assert.equal(status, 201, `register ${username}: ${JSON.stringify(json)}`);
  return { token: json.token, user: json.user };
}

const state = {};

test('meta exposes permission catalogue with bit values and bot marketplace', async () => {
  const { status, json } = await api('GET', '/api/meta');
  assert.equal(status, 200);
  assert.ok(json.permissions.length >= 20);
  for (const key of ['ADMINISTRATOR', 'MANAGE_ROLES', 'MANAGE_CHANNELS', 'MANAGE_MESSAGES', 'MANAGE_MEMBERS', 'BAN_MEMBERS', 'KICK_MEMBERS', 'MODERATE_MEMBERS']) {
    assert.ok(json.permissions.some((p) => p.key === key), `missing permission ${key}`);
  }
  assert.ok(json.bots.length >= 4, 'bot marketplace should ship a catalogue');
  assert.equal(json.boostCost, 500);
});

test('registration, login and profile updates work', async () => {
  state.alice = await register('alice');
  state.bob = await register('bob');
  state.carol = await register('carol');

  const login = await api('POST', '/api/auth/login', { body: { login: 'alice', password: 'VelorixPass1' } });
  assert.equal(login.status, 200);
  assert.ok(login.json.token);

  const badLogin = await api('POST', '/api/auth/login', { body: { login: 'alice', password: 'wrong-pass' } });
  assert.equal(badLogin.status, 401);

  const dup = await api('POST', '/api/auth/register', {
    body: { username: 'alice', email: 'other@velorix.test', password: 'VelorixPass1' },
  });
  assert.equal(dup.status, 409);

  const me = await api('GET', '/api/me', { token: state.alice.token });
  assert.equal(me.status, 200);
  assert.equal(me.json.wallet.balance, 500);

  const patched = await api('PATCH', '/api/me', { token: state.alice.token, body: { displayName: 'Alice Gold', bio: 'Founder' } });
  assert.equal(patched.status, 200);
  assert.equal(patched.json.user.displayName, 'Alice Gold');
  assert.equal(patched.json.user.bio, 'Founder');

  const unauthed = await api('GET', '/api/me');
  assert.equal(unauthed.status, 401);
});

test('server creation seeds roles, categories, channels and an invite', async () => {
  const { status, json } = await api('POST', '/api/servers', { token: state.alice.token, body: { name: 'VELORIX HQ' } });
  assert.equal(status, 201, JSON.stringify(json));
  const server = json.server ?? json;
  state.serverId = server.id;
  assert.ok(state.serverId);

  const detail = await api('GET', `/api/servers/${state.serverId}`, { token: state.alice.token });
  assert.equal(detail.status, 200);
  assert.ok(detail.json.roles.some((r) => r.isEveryone), 'default @everyone role missing');
  assert.ok(detail.json.roles.some((r) => r.isBooster), 'booster role missing');
  assert.ok(detail.json.categories.length >= 1);
  assert.ok(detail.json.channels.some((c) => c.type === 'text'));
  assert.ok(detail.json.channels.some((c) => c.type === 'voice'));
  state.generalChannelId = detail.json.channels.find((c) => c.type === 'text').id;
  state.everyoneRoleId = detail.json.roles.find((r) => r.isEveryone).id;

  const invites = await api('GET', `/api/servers/${state.serverId}/invites`, { token: state.alice.token });
  assert.equal(invites.status, 200);
  assert.ok(invites.json.invites.length >= 1);
  state.inviteCode = invites.json.invites[0].code;
  assert.match(invites.json.invites[0].url, /\/invite\//);
});

test('unique invite URLs can be previewed and joined', async () => {
  const preview = await api('GET', `/api/invites/${state.inviteCode}/preview`);
  assert.equal(preview.status, 200);
  assert.equal(preview.json.server.name, 'VELORIX HQ');

  const joined = await api('POST', `/api/servers/join/${state.inviteCode}`, { token: state.bob.token });
  assert.equal(joined.status, 201, JSON.stringify(joined.json));

  const again = await api('POST', `/api/servers/join/${state.inviteCode}`, { token: state.bob.token });
  assert.equal(again.status, 200, 're-joining should be idempotent');

  const bad = await api('POST', '/api/servers/join/does-not-exist', { token: state.carol.token });
  assert.equal(bad.status, 404);

  const created = await api('POST', `/api/servers/${state.serverId}/invites`, { token: state.alice.token, body: { maxUses: 5 } });
  assert.equal(created.status, 201);
  assert.notEqual(created.json.invite.code, state.inviteCode, 'each invite must have its own unique code');
});

test('non-members and unprivileged members are rejected by the backend', async () => {
  const outsider = await api('GET', `/api/servers/${state.serverId}`, { token: state.carol.token });
  assert.equal(outsider.status, 403);

  const channelRead = await api('GET', `/api/channels/${state.generalChannelId}/messages`, { token: state.carol.token });
  assert.equal(channelRead.status, 403);

  const createRole = await api('POST', `/api/servers/${state.serverId}/roles`, { token: state.bob.token, body: { name: 'Hacker' } });
  assert.equal(createRole.status, 403);
  assert.equal(createRole.json.permission, 'MANAGE_ROLES');

  const createChannel = await api('POST', `/api/servers/${state.serverId}/channels`, { token: state.bob.token, body: { name: 'nope' } });
  assert.equal(createChannel.status, 403);
});

test('roles with granular permissions grant exactly what they allow', async () => {
  // A low role created first so it sits below the actor's top role; used for the escalation check.
  const helperRes = await api('POST', `/api/servers/${state.serverId}/roles`, {
    token: state.alice.token,
    body: { name: 'Helper', color: '#9aa0aa', permissions: 0 },
  });
  assert.equal(helperRes.status, 201, JSON.stringify(helperRes.json));
  const helper = helperRes.json.roles.find((r) => r.name === 'Helper');
  assert.ok(helper);

  const roleRes = await api('POST', `/api/servers/${state.serverId}/roles`, {
    token: state.alice.token,
    body: { name: 'Moderator', color: '#c9a227', permissions: mask('VIEW_CHANNEL', 'MANAGE_CHANNELS', 'MANAGE_MESSAGES', 'KICK_MEMBERS', 'VIEW_AUDIT_LOG') },
  });
  assert.equal(roleRes.status, 201, JSON.stringify(roleRes.json));
  const role = roleRes.json.roles.find((r) => r.name === 'Moderator');
  assert.ok(role);
  state.modRoleId = role.id;

  const assign = await api('PUT', `/api/servers/${state.serverId}/members/${state.bob.user.id}/roles`, {
    token: state.alice.token,
    body: { roleIds: [role.id] },
  });
  assert.equal(assign.status, 200, JSON.stringify(assign.json));
  const bobMember = assign.json.members.find((m) => m.id === state.bob.user.id);
  assert.deepEqual(bobMember.roleIds, [role.id]);

  const nowAllowed = await api('POST', `/api/servers/${state.serverId}/channels`, {
    token: state.bob.token,
    body: { name: 'mod-desk', type: 'text' },
  });
  assert.equal(nowAllowed.status, 201);
  state.modChannelId = nowAllowed.json.channelId;

  const stillDenied = await api('POST', `/api/servers/${state.serverId}/roles`, {
    token: state.bob.token,
    body: { name: 'Escalation', permissions: mask('ADMINISTRATOR') },
  });
  assert.equal(stillDenied.status, 403, 'role creation requires MANAGE_ROLES');
  assert.equal(stillDenied.json.error, 'missing_permission');

  // Give the moderator MANAGE_ROLES but not Administrator: escalation must still be refused.
  const grantManageRoles = await api('PATCH', `/api/servers/${state.serverId}/roles/${role.id}`, {
    token: state.alice.token,
    body: { permissions: mask('VIEW_CHANNEL', 'MANAGE_CHANNELS', 'MANAGE_MESSAGES', 'KICK_MEMBERS', 'VIEW_AUDIT_LOG', 'MANAGE_ROLES') },
  });
  assert.equal(grantManageRoles.status, 200);

  const escalate = await api('PATCH', `/api/servers/${state.serverId}/roles/${helper.id}`, {
    token: state.bob.token,
    body: { permissions: mask('ADMINISTRATOR') },
  });
  assert.equal(escalate.status, 403);
  assert.equal(escalate.json.error, 'permission_escalation');

  const edited = await api('PATCH', `/api/servers/${state.serverId}/roles/${role.id}`, {
    token: state.alice.token,
    body: {
      name: 'Senior Moderator',
      color: '#f6d67a',
      permissions: mask('VIEW_CHANNEL', 'MANAGE_CHANNELS', 'MANAGE_MESSAGES', 'KICK_MEMBERS', 'VIEW_AUDIT_LOG'),
    },
  });
  assert.equal(edited.status, 200);
  assert.ok(edited.json.roles.some((r) => r.name === 'Senior Moderator' && r.color === '#f6d67a'));
});

test('categories and channels support create, reorder and drag-and-drop moves', async () => {
  const catA = await api('POST', `/api/servers/${state.serverId}/categories`, { token: state.alice.token, body: { name: 'Staff' } });
  assert.equal(catA.status, 201);
  const catB = await api('POST', `/api/servers/${state.serverId}/categories`, { token: state.alice.token, body: { name: 'Community' } });
  assert.equal(catB.status, 201);
  state.catA = catA.json.category.id;
  state.catB = catB.json.category.id;

  const text = await api('POST', `/api/servers/${state.serverId}/channels`, {
    token: state.alice.token,
    body: { name: 'announcements', type: 'text', categoryId: state.catB },
  });
  assert.equal(text.status, 201);
  state.announceId = text.json.channelId;

  const voice = await api('POST', `/api/servers/${state.serverId}/channels`, {
    token: state.alice.token,
    body: { name: 'Gold Lounge', type: 'voice', categoryId: state.catB },
  });
  assert.equal(voice.status, 201);
  state.voiceChannelId = voice.json.channelId;

  // Drag a channel from "Community" into "Staff" and reorder categories.
  const layout = await api('PUT', `/api/servers/${state.serverId}/layout`, {
    token: state.alice.token,
    body: {
      categories: [
        { id: state.catB, position: 0 },
        { id: state.catA, position: 1 },
      ],
      channels: [
        { id: state.announceId, categoryId: state.catA, position: 0 },
        { id: state.voiceChannelId, categoryId: state.catB, position: 0 },
      ],
    },
  });
  assert.equal(layout.status, 200, JSON.stringify(layout.json));
  const movedChannel = layout.json.channels.find((c) => c.id === state.announceId);
  assert.equal(movedChannel.categoryId, state.catA);
  const catOrder = layout.json.categories.map((c) => c.id);
  assert.ok(catOrder.indexOf(state.catB) < catOrder.indexOf(state.catA), 'category drag must persist the new order');
  assert.ok(catOrder.includes(state.catA) && catOrder.includes(state.catB));

  const layoutDenied = await api('PUT', `/api/servers/${state.serverId}/layout`, {
    token: state.carol.token,
    body: { categories: [], channels: [] },
  });
  assert.equal(layoutDenied.status, 403);

  const renamed = await api('PATCH', `/api/servers/${state.serverId}/categories/${state.catA}`, {
    token: state.alice.token,
    body: { name: 'Staff Only' },
  });
  assert.equal(renamed.status, 200);
  assert.ok(renamed.json.categories.some((c) => c.name === 'Staff Only'));
});

test('private channels are protected by real overwrite checks', async () => {
  const privateChannel = await api('POST', `/api/servers/${state.serverId}/channels`, {
    token: state.alice.token,
    body: { name: 'staff-room', type: 'text', categoryId: state.catA },
  });
  assert.equal(privateChannel.status, 201);
  state.privateChannelId = privateChannel.json.channelId;

  const needAllow = await api('PUT', `/api/servers/${state.serverId}/channels/${state.privateChannelId}/overwrites`, {
    token: state.alice.token,
    body: { isPrivate: true, overwrites: [{ targetType: 'role', targetId: state.everyoneRoleId, allow: '0', deny: mask('VIEW_CHANNEL') }] },
  });
  assert.equal(needAllow.status, 400, 'private channel must allow at least one target');

  const saved = await api('PUT', `/api/servers/${state.serverId}/channels/${state.privateChannelId}/overwrites`, {
    token: state.alice.token,
    body: {
      isPrivate: true,
      overwrites: [
        { targetType: 'role', targetId: state.everyoneRoleId, allow: '0', deny: mask('VIEW_CHANNEL') },
        { targetType: 'role', targetId: state.modRoleId, allow: mask('VIEW_CHANNEL', 'SEND_MESSAGES'), deny: '0' },
      ],
    },
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.equal(saved.json.channels.find((c) => c.id === state.privateChannelId).isPrivate, true);

  // Owner bypasses overwrites.
  const ownerRead = await api('GET', `/api/channels/${state.privateChannelId}/messages`, { token: state.alice.token });
  assert.equal(ownerRead.status, 200);

  // Moderator was explicitly allowed.
  const modRead = await api('GET', `/api/channels/${state.privateChannelId}/messages`, { token: state.bob.token });
  assert.equal(modRead.status, 200);

  // Regular member is blocked, and cannot post either.
  const outsider = await api('POST', `/api/servers/join/${state.inviteCode}`, { token: state.carol.token });
  assert.equal(outsider.status, 201);
  const deniedRead = await api('GET', `/api/channels/${state.privateChannelId}/messages`, { token: state.carol.token });
  assert.equal(deniedRead.status, 403);
  assert.equal(deniedRead.json.permission, 'VIEW_CHANNEL');
  const deniedPost = await api('POST', `/api/channels/${state.privateChannelId}/messages`, {
    token: state.carol.token,
    body: { content: 'let me in' },
  });
  assert.equal(deniedPost.status, 403);

  const hidden = await api('GET', `/api/servers/${state.serverId}`, { token: state.carol.token });
  assert.ok(!hidden.json.channels.some((c) => c.id === state.privateChannelId), 'private channel must be hidden from the member channel list');
});

test('messaging, editing, reactions, attachments and search are functional', async () => {
  const sent = await api('POST', `/api/channels/${state.generalChannelId}/messages`, {
    token: state.bob.token,
    body: { content: 'hello velorix world' },
  });
  assert.equal(sent.status, 201, JSON.stringify(sent.json));
  state.messageId = sent.json.message.id;
  assert.equal(sent.json.message.author.id, state.bob.user.id);

  const edited = await api('PATCH', `/api/channels/${state.generalChannelId}/messages/${state.messageId}`, {
    token: state.bob.token,
    body: { content: 'hello velorix world (edited)' },
  });
  assert.equal(edited.status, 200);
  assert.match(edited.json.message.content, /edited/);

  const notAuthor = await api('PATCH', `/api/channels/${state.generalChannelId}/messages/${state.messageId}`, {
    token: state.carol.token,
    body: { content: 'hijack' },
  });
  assert.equal(notAuthor.status, 403);

  const reaction = await api('PUT', `/api/channels/${state.generalChannelId}/messages/${state.messageId}/reactions`, {
    token: state.carol.token,
    body: { emoji: '🔥' },
  });
  assert.equal(reaction.status, 200);
  assert.deepEqual(reaction.json.message.reactions[0], { emoji: '🔥', count: 1, me: true });

  const unreact = await api('PUT', `/api/channels/${state.generalChannelId}/messages/${state.messageId}/reactions`, {
    token: state.carol.token,
    body: { emoji: '🔥' },
  });
  assert.equal(unreact.status, 200);
  assert.equal(unreact.json.message.reactions.length, 0);

  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
  const upload = await api('POST', '/api/files', {
    token: state.alice.token,
    body: { name: 'gold.png', mime: 'image/png', data: png, scope: 'channel', channelId: state.generalChannelId },
  });
  assert.equal(upload.status, 201, JSON.stringify(upload.json));

  const withFile = await api('POST', `/api/channels/${state.generalChannelId}/messages`, {
    token: state.alice.token,
    body: { content: 'look at this', attachmentId: upload.json.id },
  });
  assert.equal(withFile.status, 201);
  assert.equal(withFile.json.message.attachment.mime, 'image/png');

  const served = await api('GET', `/api/files/${upload.json.id}`, { token: state.bob.token, raw: true });
  assert.equal(served.status, 200);
  assert.equal(served.res.headers.get('content-type'), 'image/png');

  const fileLeak = await api('GET', `/api/files/${upload.json.id}`);
  assert.equal(fileLeak.status, 401, 'attachments require authentication');

  const search = await api('GET', `/api/servers/${state.serverId}/search?q=velorix`, { token: state.alice.token });
  assert.equal(search.status, 200);
  assert.ok(search.json.results.length >= 1);

  const deleted = await api('DELETE', `/api/channels/${state.generalChannelId}/messages/${withFile.json.message.id}`, { token: state.alice.token });
  assert.equal(deleted.status, 200);
  const after = await api('GET', `/api/channels/${state.generalChannelId}/messages`, { token: state.alice.token });
  assert.ok(!after.json.messages.some((m) => m.id === withFile.json.message.id));
});

test('voice presence tracks joins and leaves', async () => {
  const join = await api('POST', `/api/channels/${state.voiceChannelId}/voice/join`, { token: state.bob.token });
  assert.equal(join.status, 200);
  assert.equal(join.json.users.length, 1);
  assert.equal(join.json.users[0].id, state.bob.user.id);

  const state1 = await api('GET', `/api/channels/${state.voiceChannelId}/voice`, { token: state.alice.token });
  assert.equal(state1.json.users.length, 1);

  const leave = await api('POST', `/api/channels/${state.voiceChannelId}/voice/leave`, { token: state.bob.token });
  assert.equal(leave.status, 200);
  assert.equal(leave.json.users.length, 0);
});

test('V-Coins wallet, daily reward and transfers are transactional', async () => {
  const wallet = await api('GET', '/api/me/wallet', { token: state.bob.token });
  assert.equal(wallet.status, 200);
  assert.equal(wallet.json.balance, 500);

  const daily = await api('POST', '/api/me/wallet/daily', { token: state.bob.token });
  assert.equal(daily.status, 200);
  assert.equal(daily.json.balance, 750);
  const again = await api('POST', '/api/me/wallet/daily', { token: state.bob.token });
  assert.equal(again.status, 429);

  const transfer = await api('POST', '/api/me/wallet/transfer', { token: state.bob.token, body: { username: 'alice', amount: 250 } });
  assert.equal(transfer.status, 200, JSON.stringify(transfer.json));
  assert.equal(transfer.json.balance, 500);

  const aliceWallet = await api('GET', '/api/me/wallet', { token: state.alice.token });
  assert.equal(aliceWallet.json.balance, 750);
  assert.ok(aliceWallet.json.transactions.some((t) => t.kind === 'transfer_in'));

  const tooMuch = await api('POST', '/api/me/wallet/transfer', { token: state.bob.token, body: { username: 'alice', amount: 600 } });
  assert.equal(tooMuch.status, 402);
  const negative = await api('POST', '/api/me/wallet/transfer', { token: state.bob.token, body: { username: 'alice', amount: -50 } });
  assert.equal(negative.status, 400);
  const ghost = await api('POST', '/api/me/wallet/transfer', { token: state.bob.token, body: { username: 'nobody-here', amount: 10 } });
  assert.equal(ghost.status, 404);
});

test('server boosts cost V-Coins, level the server and grant the booster role', async () => {
  const boost = await api('POST', `/api/servers/${state.serverId}/boost`, { token: state.bob.token });
  assert.equal(boost.status, 200, JSON.stringify(boost.json));
  const boosted = boost.json.server ?? boost.json;
  assert.equal(boosted.boostLevel, 1);
  assert.equal(boost.json.boosts.length, 1);
  assert.equal(boost.json.boosts[0].user.id, state.bob.user.id);
  assert.ok(boost.json.members.find((m) => m.id === state.bob.user.id).roleIds.includes(boost.json.roles.find((r) => r.isBooster).id));

  const me = await api('GET', '/api/me', { token: state.bob.token });
  assert.ok(me.json.user.badges.includes('BOOSTER'));
  assert.equal(me.json.wallet.balance, 0);

  const duplicate = await api('POST', `/api/servers/${state.serverId}/boost`, { token: state.bob.token });
  assert.equal(duplicate.status, 409);

  // Drain Carol's wallet so the insufficient-funds path is exercised for real.
  const drain = await api('POST', '/api/me/wallet/transfer', { token: state.carol.token, body: { username: 'alice', amount: 500 } });
  assert.equal(drain.status, 200, JSON.stringify(drain.json));

  const poor = await api('POST', `/api/servers/${state.serverId}/boost`, { token: state.carol.token });
  assert.equal(poor.status, 402, 'boosting without funds must fail');
});

test('bot marketplace installs real bots that act on the server', async () => {
  const { json: meta } = await api('GET', '/api/meta');
  const guardian = meta.bots.find((b) => b.slug === 'guardian');
  assert.ok(guardian);

  const install = await api('POST', `/api/servers/${state.serverId}/bots`, { token: state.alice.token, body: { slug: 'guardian' } });
  assert.equal(install.status, 201, JSON.stringify(install.json));
  assert.ok(install.json.bots.some((b) => b.slug === 'guardian' && b.installed));
  assert.ok(install.json.members.some((m) => m.isBot && m.username === 'bot_guardian'), 'bot joins as a real member');

  const scan = await api('POST', `/api/servers/${state.serverId}/bots/${guardian.id}/run`, {
    token: state.alice.token,
    body: { action: 'scan' },
  });
  assert.equal(scan.status, 200, JSON.stringify(scan.json));
  assert.ok(scan.json.ok);

  const denied = await api('POST', `/api/servers/${state.serverId}/bots`, { token: state.carol.token, body: { slug: 'guardian' } });
  assert.equal(denied.status, 403);

  const botMessages = await api('GET', `/api/channels/${state.generalChannelId}/messages`, { token: state.alice.token });
  assert.ok(botMessages.json.messages.some((m) => m.author.isBot), 'bot must post into the channel');

  const uninstall = await api('DELETE', `/api/servers/${state.serverId}/bots/${guardian.id}`, { token: state.alice.token });
  assert.equal(uninstall.status, 200);
  assert.ok(!uninstall.json.bots.some((b) => b.slug === 'guardian' && b.installed));
});

test('moderation actions (timeout, kick, ban) and audit logs are enforced', async () => {
  const timeout = await api('POST', `/api/servers/${state.serverId}/members/${state.carol.user.id}/timeout`, {
    token: state.alice.token,
    body: { minutes: 5 },
  });
  assert.equal(timeout.status, 200, JSON.stringify(timeout.json));
  const muted = await api('POST', `/api/channels/${state.generalChannelId}/messages`, { token: state.carol.token, body: { content: 'can I talk?' } });
  assert.equal(muted.status, 403, 'timed out members cannot send messages');

  const cleared = await api('POST', `/api/servers/${state.serverId}/members/${state.carol.user.id}/timeout`, {
    token: state.alice.token,
    body: { minutes: 0 },
  });
  assert.equal(cleared.status, 200);
  const unmuted = await api('POST', `/api/channels/${state.generalChannelId}/messages`, { token: state.carol.token, body: { content: 'back online' } });
  assert.equal(unmuted.status, 201);

  const selfKick = await api('POST', `/api/servers/${state.serverId}/members/${state.alice.user.id}/kick`, { token: state.alice.token });
  assert.ok([400, 403].includes(selfKick.status), 'owner cannot kick themselves');

  const kickDenied = await api('POST', `/api/servers/${state.serverId}/members/${state.carol.user.id}/kick`, { token: state.carol.token });
  assert.equal(kickDenied.status, 403);

  const kick = await api('POST', `/api/servers/${state.serverId}/members/${state.carol.user.id}/kick`, { token: state.alice.token });
  assert.equal(kick.status, 200);
  const gone = await api('GET', `/api/servers/${state.serverId}`, { token: state.carol.token });
  assert.equal(gone.status, 403);

  const rejoin = await api('POST', `/api/servers/join/${state.inviteCode}`, { token: state.carol.token });
  assert.equal(rejoin.status, 201);

  const ban = await api('POST', `/api/servers/${state.serverId}/members/${state.carol.user.id}/ban`, { token: state.alice.token, body: { reason: 'testing' } });
  assert.equal(ban.status, 200, JSON.stringify(ban.json));
  const bannedJoin = await api('POST', `/api/servers/join/${state.inviteCode}`, { token: state.carol.token });
  assert.equal(bannedJoin.status, 403, 'banned users cannot rejoin');
  const banList = await api('GET', `/api/servers/${state.serverId}/bans`, { token: state.alice.token });
  assert.ok(banList.json.bans.some((b) => b.user.id === state.carol.user.id));
  const unban = await api('DELETE', `/api/servers/${state.serverId}/bans/${state.carol.user.id}`, { token: state.alice.token });
  assert.equal(unban.status, 200);

  const audit = await api('GET', `/api/servers/${state.serverId}/audit`, { token: state.alice.token });
  assert.equal(audit.status, 200);
  const actions = audit.json.logs.map((l) => l.action);
  for (const action of ['role_create', 'channel_create', 'member_kick', 'member_ban', 'boost_add', 'layout_update']) {
    assert.ok(actions.includes(action), `audit log missing ${action}`);
  }
  const auditDenied = await api('GET', `/api/servers/${state.serverId}/audit`, { token: state.bob.token });
  assert.equal(auditDenied.status, 200, 'moderator role has VIEW_AUDIT_LOG');
});

test('friends, notifications and user directory work', async () => {
  const request = await api('POST', '/api/friends/requests', { token: state.alice.token, body: { username: 'carol' } });
  assert.equal(request.status, 201, JSON.stringify(request.json));
  assert.equal(request.json.friendship.status, 'pending');

  const carolIncoming = await api('GET', '/api/friends', { token: state.carol.token });
  assert.equal(carolIncoming.json.incoming.length, 1);
  const accept = await api('POST', `/api/friends/requests/${carolIncoming.json.incoming[0].id}/accept`, { token: state.carol.token });
  assert.equal(accept.status, 200);
  assert.equal(accept.json.friendship.status, 'accepted');

  const aliceFriends = await api('GET', '/api/friends', { token: state.alice.token });
  assert.equal(aliceFriends.json.friends.length, 1);
  assert.equal(aliceFriends.json.friends[0].user.username, 'carol');

  const notes = await api('GET', '/api/notifications', { token: state.carol.token });
  assert.equal(notes.status, 200);
  assert.ok(notes.json.notifications.length >= 1);
  assert.ok(notes.json.unread >= 1);
  const read = await api('POST', '/api/notifications/read', { token: state.carol.token, body: {} });
  assert.equal(read.status, 200);
  const after = await api('GET', '/api/notifications', { token: state.carol.token });
  assert.equal(after.json.unread, 0);

  const search = await api('GET', '/api/users?q=ali', { token: state.carol.token });
  assert.ok(search.json.users.some((u) => u.username === 'alice'));

  const profile = await api('GET', `/api/users/${state.bob.user.id}`, { token: state.alice.token });
  assert.equal(profile.status, 200);
  assert.ok(profile.json.mutualServers.length >= 1);
});

test('leaving a server removes access but keeps the account', async () => {
  const leave = await api('POST', `/api/servers/${state.serverId}/leave`, { token: state.bob.token });
  assert.equal(leave.status, 200);
  const denied = await api('GET', `/api/servers/${state.serverId}`, { token: state.bob.token });
  assert.equal(denied.status, 403);

  const ownerLeave = await api('POST', `/api/servers/${state.serverId}/leave`, { token: state.alice.token });
  assert.equal(ownerLeave.status, 400, 'the owner must transfer or delete instead of leaving');

  const deleted = await api('DELETE', `/api/servers/${state.serverId}`, { token: state.alice.token });
  assert.equal(deleted.status, 200);
  const missing = await api('GET', `/api/servers/${state.serverId}`, { token: state.alice.token });
  assert.equal(missing.status, 404);
});

test('social routes: profile settings, DMs, safety tools, shop and discovery', async () => {
  /* profile, privacy and account security */
  const settings = await api('GET', '/api/social/me/settings', { token: state.alice.token });
  assert.equal(settings.status, 200);
  assert.ok(settings.json.profile, 'settings must include the profile');

  const profile = await api('PATCH', '/api/social/me/profile', {
    token: state.alice.token,
    body: { status: 'idle', customStatus: 'Building VELORIX', bio: 'Founder' },
  });
  assert.equal(profile.status, 200);
  assert.equal(profile.json.profile.status, 'idle');
  assert.equal(profile.json.profile.customStatus, 'Building VELORIX');

  const badStatus = await api('PATCH', '/api/social/me/profile', { token: state.alice.token, body: { status: 'invisible' } });
  assert.equal(badStatus.status, 400);

  const privacy = await api('PATCH', '/api/social/me/privacy', { token: state.alice.token, body: { allowDmsFrom: 'everyone' } });
  assert.equal(privacy.status, 200);
  assert.equal(privacy.json.privacy.allowDmsFrom, 'everyone');

  const wrongPassword = await api('POST', '/api/social/me/password', {
    token: state.alice.token,
    body: { currentPassword: 'nope', newPassword: 'VelorixPass2' },
  });
  assert.ok([401, 403].includes(wrongPassword.status), 'a wrong current password must be rejected');
  const sessions = await api('GET', '/api/social/me/sessions', { token: state.alice.token });
  assert.equal(sessions.status, 200);
  assert.ok(Array.isArray(sessions.json.sessions));

  /* direct messages — the recipient controls who may message them */
  const bobPrivacy = await api('PATCH', '/api/social/me/privacy', { token: state.bob.token, body: { allowDmsFrom: 'everyone' } });
  assert.equal(bobPrivacy.status, 200);
  const dm = await api('POST', '/api/social/dms', { token: state.alice.token, body: { userId: state.bob.user.id } });
  assert.ok(dm.status < 300, `open dm: ${JSON.stringify(dm.json)}`);
  const dmId = dm.json.dm?.id ?? dm.json.channel?.id ?? dm.json.id;
  assert.ok(dmId, 'dm id missing');

  const sent = await api('POST', `/api/social/dms/${dmId}/messages`, { token: state.alice.token, body: { content: 'Hey Bob' } });
  assert.ok(sent.status < 300, `send dm: ${JSON.stringify(sent.json)}`);

  const thread = await api('GET', `/api/social/dms/${dmId}/messages`, { token: state.bob.token });
  assert.equal(thread.status, 200);
  assert.ok(thread.json.messages.some((m) => m.content === 'Hey Bob'));

  const outsider = await api('GET', `/api/social/dms/${dmId}/messages`, { token: state.carol.token });
  assert.equal(outsider.status, 403, 'non-members must not read a DM thread');

  /* a fresh server for safety, integration and boost tooling */
  const created = await api('POST', '/api/servers', { token: state.alice.token, body: { name: 'Safety Lab' } });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const lab = created.json.server ?? created.json;
  const labId = lab.id;
  const detail = await api('GET', `/api/servers/${labId}`, { token: state.alice.token });
  const labChannelId = detail.json.channels.find((c) => c.type === 'text').id;
  const labEveryoneId = detail.json.roles.find((r) => r.isEveryone).id;

  const customized = await api('PATCH', `/api/servers/${labId}`, {
    token: state.alice.token,
    body: { welcomeMessage: 'Welcome {user}!', theme: 'gold', visibility: 'public', discoverable: true, verificationLevel: 1 },
  });
  assert.equal(customized.status, 200, JSON.stringify(customized.json));
  const reloaded = await api('GET', `/api/servers/${labId}`, { token: state.alice.token });
  assert.equal(reloaded.json.server.theme, 'gold');
  assert.equal(reloaded.json.server.welcomeMessage, 'Welcome {user}!');
  assert.equal(Number(reloaded.json.server.verificationLevel), 1);

  /* automod + warnings + reports */
  const automod = await api('PATCH', `/api/social/servers/${labId}/automod`, {
    token: state.alice.token,
    body: { spam: true, links: true, invites: true, blockedWords: ['badword'] },
  });
  assert.equal(automod.status, 200, JSON.stringify(automod.json));
  assert.equal(automod.json.automod.spam, true);

  const bobJoin = await api('POST', `/api/social/discover/${labId}/join`, { token: state.bob.token, body: {} });
  assert.ok(bobJoin.status < 300, `bob join: ${JSON.stringify(bobJoin.json)}`);

  const warn = await api('POST', `/api/social/servers/${labId}/warnings`, {
    token: state.alice.token,
    body: { userId: state.bob.user.id, reason: 'Spam test' },
  });
  assert.ok(warn.status < 300, `warn: ${JSON.stringify(warn.json)}`);

  const moderation = await api('GET', `/api/social/servers/${labId}/moderation`, { token: state.alice.token });
  assert.equal(moderation.status, 200);
  assert.ok(moderation.json.warnings.some((w) => w.reason === 'Spam test'));

  const report = await api('POST', `/api/social/servers/${labId}/reports`, {
    token: state.bob.token,
    body: { userId: state.alice.user.id, reason: 'Testing reports' },
  });
  assert.ok(report.status < 300, `report: ${JSON.stringify(report.json)}`);

  const forbiddenAutomod = await api('PATCH', `/api/social/servers/${labId}/automod`, { token: state.bob.token, body: { spam: false } });
  assert.equal(forbiddenAutomod.status, 403, 'members without permission cannot change automod');

  /* webhooks deliver real messages into a channel */
  const hook = await api('POST', `/api/social/servers/${labId}/webhooks`, {
    token: state.alice.token,
    body: { name: 'Deploy hook', channelId: labChannelId, kind: 'incoming' },
  });
  assert.ok(hook.status < 300, `webhook: ${JSON.stringify(hook.json)}`);
  const endpoint = hook.json.webhook?.endpoint;
  assert.ok(endpoint && endpoint.includes('/hooks/'), 'webhook endpoint missing');
  const hooks = await api('GET', `/api/social/servers/${labId}/webhooks`, { token: state.alice.token });
  assert.ok(hooks.json.webhooks.some((h) => h.name === 'Deploy hook'), 'created webhook not listed');
  assert.ok(!('token' in hooks.json.webhooks[0]), 'webhook tokens must not leak through the list');

  const delivered = await api('POST', endpoint, { body: { content: 'Deployed from CI' } });
  assert.ok(delivered.status < 300, `hook delivery: ${JSON.stringify(delivered.json)}`);
  const channelFeed = await api('GET', `/api/channels/${labChannelId}/messages`, { token: state.alice.token });
  assert.equal(channelFeed.status, 200, JSON.stringify(channelFeed.json));
  assert.ok(channelFeed.json.messages.some((m) => m.content.includes('Deployed from CI')), 'webhook message not stored');

  /* category permission overrides */
  const category = await api('POST', `/api/servers/${labId}/categories`, { token: state.alice.token, body: { name: 'Private zone', isPrivate: true } });
  assert.ok(category.status < 300, `category: ${JSON.stringify(category.json)}`);
  const categoryId = category.json.category?.id ?? category.json.id;
  const overwrites = await api('PUT', `/api/servers/${labId}/categories/${categoryId}/overwrites`, {
    token: state.alice.token,
    body: { overwrites: [{ targetType: 'role', targetId: labEveryoneId, allow: '0', deny: mask('VIEW_CHANNELS') }] },
  });
  assert.equal(overwrites.status, 200, JSON.stringify(overwrites.json));
  const storedOverwrites = await api('GET', `/api/servers/${labId}/categories/${categoryId}/overwrites`, { token: state.alice.token });
  assert.ok(storedOverwrites.json.overwrites.some((o) => o.targetId === labEveryoneId));

  /* boosts: explicit testing mode, real history */
  const boostTesting = await api('PATCH', `/api/social/servers/${labId}/boost-testing`, { token: state.alice.token, body: { enabled: true } });
  assert.equal(boostTesting.status, 200);
  const history = await api('GET', `/api/social/servers/${labId}/boost-history`, { token: state.alice.token });
  assert.equal(history.status, 200);
  assert.ok(Array.isArray(history.json.history), 'boost history must be listed');
  assert.equal(history.json.testing, true, 'testing mode must be reflected');

  /* V-Coins: rewards are idempotent per period, shop purchases are real */
  const reward = await api('POST', '/api/social/me/rewards/daily', { token: state.bob.token, body: {} });
  assert.equal(reward.status, 200, JSON.stringify(reward.json));
  const again = await api('POST', '/api/social/me/rewards/daily', { token: state.bob.token, body: {} });
  assert.ok(again.status !== 200, 'daily reward must not pay twice in one day');

  const shop = await api('GET', '/api/social/shop', { token: state.bob.token });
  assert.equal(shop.status, 200);
  assert.ok(shop.json.items.length >= 1, 'shop needs seeded items');
  const affordable = shop.json.items.filter((i) => i.price <= (shop.json.balance ?? 0)).sort((a, b) => a.price - b.price)[0];
  if (affordable) {
    const buy = await api('POST', `/api/social/shop/${affordable.slug}/buy`, { token: state.bob.token, body: {} });
    assert.ok(buy.status < 300, `buy: ${JSON.stringify(buy.json)}`);
    const inventory = await api('GET', '/api/social/me/inventory', { token: state.bob.token });
    assert.ok(inventory.json.items.some((i) => i.slug === affordable.slug), 'purchase missing from inventory');
    const broke = await api('POST', `/api/social/shop/${affordable.slug}/buy`, { token: state.carol.token, body: {} });
    assert.ok(broke.status >= 400, 'purchase without balance must fail');
  }

  /* discovery lists the public server and lets others join */
  const discover = await api('GET', '/api/social/discover?q=Safety', { token: state.carol.token });
  assert.equal(discover.status, 200);
  const listed = (discover.json.servers || discover.json.items || []).find((s) => s.id === labId);
  assert.ok(listed, 'public server missing from discovery');
  const joined = await api('POST', `/api/social/discover/${labId}/join`, { token: state.carol.token, body: {} });
  assert.ok(joined.status < 300, `discover join: ${JSON.stringify(joined.json)}`);
  const carolSees = await api('GET', `/api/servers/${labId}`, { token: state.carol.token });
  assert.equal(carolSees.status, 200);
});

test('realtime events are delivered over the SSE stream', async () => {
  const owner = await register('sseowner');
  const member = await register('ssemember');

  const created = await api('POST', '/api/servers', { token: owner.token, body: { name: 'Realtime Lab' } });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const server = created.json.server ?? created.json;

  const invites = await api('GET', `/api/servers/${server.id}/invites`, { token: owner.token });
  const code = invites.json.invites[0].code;
  const detail = await api('GET', `/api/servers/${server.id}`, { token: owner.token });
  const channelId = detail.json.channels.find((c) => c.type === 'text').id;

  const joined = await api('POST', `/api/servers/join/${code}`, { token: member.token });
  assert.ok(joined.status < 300, `join: ${JSON.stringify(joined.json)}`);

  const anon = await fetch(`${BASE}/api/events`);
  assert.equal(anon.status, 401);

  const controller = new AbortController();
  const res = await fetch(`${BASE}/api/events?token=${encodeURIComponent(owner.token)}`, { signal: controller.signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /text\/event-stream/);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const seen = [];

  const waitFor = async (predicate) => {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        for (const line of frame.split('\n')) {
          if (!line.startsWith('data:')) continue;
          const event = JSON.parse(line.slice(5).trim());
          seen.push(event.t);
          if (predicate(event)) return event;
        }
      }
    }
    return null;
  };

  try {
    const ready = await waitFor((e) => e.t === 'ready');
    assert.ok(ready, 'ready event missing from the SSE stream');
    assert.equal(ready.userId, owner.user.id);

    const posted = await api('POST', `/api/channels/${channelId}/messages`, {
      token: member.token,
      body: { content: 'hello over sse' },
    });
    assert.equal(posted.status, 201, JSON.stringify(posted.json));

    const live = await waitFor((e) => e.t === 'message_create' && e.message?.content === 'hello over sse');
    assert.ok(live, `message_create was not delivered; saw ${seen.join(', ') || 'no events'}`);
    assert.equal(live.channelId, channelId);
  } finally {
    controller.abort();
  }
});
