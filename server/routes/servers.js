import express from 'express';
import { all, get, run, transaction } from '../db.js';
import { publicUser, requireAuth } from '../auth.js';
import {
  P,
  PERMISSION_LIST,
  canActOnMember,
  channelPermissions,
  has,
  highestRolePosition,
  memberRoleIds,
  parsePermissions,
  serverPermissions,
  toBig,
} from '../permissions.js';
import {
  auditPayload,
  buildServerPayload,
  canGrantPermissions,
  cleanText,
  createInvite,
  createServerForUser,
  creditWallet,
  debitWallet,
  firstTextChannelId,
  httpError,
  invitePayload,
  messagePayload,
  notifyUser,
  primaryInvite,
  recalcBoostLevel,
  serverSummary,
  writeAudit,
} from '../core.js';
import { botCommands, handleBotEvent, installBot, runBotCommand, uninstallBot } from '../bots.js';
import { emitToServer, leaveAllVoice, leaveVoice } from '../realtime.js';

const router = express.Router();
export const publicRouter = express.Router();

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const BOOST_COST = 500;

function loadServer(permission = null) {
  return (req, res, next) => {
    const serverId = Number(req.params.id);
    const server = get('SELECT * FROM servers WHERE id = ?', [serverId]);
    if (!server) return res.status(404).json({ error: 'server_not_found', message: 'Server not found.' });
    const { perms, member, isOwner } = serverPermissions(serverId, req.user.id);
    if (!member) return res.status(403).json({ error: 'not_a_member', message: 'You are not a member of this server.' });
    if (permission && !has(perms, permission)) {
      return res.status(403).json({ error: 'missing_permission', permission, message: `Missing permission: ${permission}` });
    }
    req.serverRow = server;
    req.perms = perms;
    req.memberRow = member;
    req.isOwner = isOwner;
    next();
  };
}

function badgeSet(userId) {
  const user = get('SELECT badges FROM users WHERE id = ?', [userId]);
  try {
    return new Set(JSON.parse((user && user.badges) || '[]'));
  } catch {
    return new Set();
  }
}

function setBadge(userId, badge, on) {
  const badges = badgeSet(userId);
  if (on) badges.add(badge);
  else badges.delete(badge);
  run('UPDATE users SET badges = ? WHERE id = ?', [JSON.stringify([...badges]), userId]);
}

function resolveFileId(value, userId) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const id = Number(value);
  const file = get('SELECT * FROM files WHERE id = ?', [id]);
  if (!file) throw httpError(400, 'file_not_found', 'Uploaded image was not found.');
  if (file.owner_id !== userId) throw httpError(403, 'file_not_owned', 'You can only use images you uploaded.');
  return id;
}

function requireMemberRow(serverId, userId) {
  const row = get('SELECT * FROM server_members WHERE server_id = ? AND user_id = ?', [serverId, userId]);
  if (!row) throw httpError(404, 'member_not_found', 'That user is not a member of this server.');
  return row;
}

function removeMembership(serverId, userId) {
  run('DELETE FROM server_members WHERE server_id = ? AND user_id = ?', [serverId, userId]);
  run('DELETE FROM member_roles WHERE server_id = ? AND user_id = ?', [serverId, userId]);
  for (const channelId of leaveAllVoice(userId)) {
    emitToServer(serverId, { t: 'voice', channelId });
  }
}


function categoryOverwritePayload(categoryId) {
  return all('SELECT target_type, target_id, allow, deny FROM category_overwrites WHERE category_id = ?', [categoryId]).map((o) => ({
    targetType: o.target_type,
    targetId: o.target_id,
    allow: String(o.allow),
    deny: String(o.deny),
  }));
}

function applyOverwriteSet({ categoryId, serverId, body, perms }) {
  const incoming = Array.isArray(body?.overwrites) ? body.overwrites : [];
  const roleIds = new Set(all('SELECT id FROM roles WHERE server_id = ?', [serverId]).map((r) => r.id));
  const memberIds = new Set(all('SELECT user_id FROM server_members WHERE server_id = ?', [serverId]).map((r) => r.user_id));
  const rows = [];
  for (const entry of incoming) {
    const targetType = entry?.targetType === 'member' ? 'member' : 'role';
    const targetId = Number(entry?.targetId);
    if (!Number.isFinite(targetId)) throw httpError(400, 'invalid_target', 'Invalid permission target.');
    if (targetType === 'role' && !roleIds.has(targetId)) throw httpError(400, 'invalid_target', 'Unknown role.');
    if (targetType === 'member' && !memberIds.has(targetId)) throw httpError(400, 'invalid_target', 'Unknown member.');
    const allow = parsePermissions(entry?.allow ?? 0);
    const deny = parsePermissions(entry?.deny ?? 0);
    if ((allow & deny) !== 0n) throw httpError(400, 'invalid_overwrite', 'A permission cannot be both allowed and denied.');
    if ((allow & ~perms) !== 0n) throw httpError(403, 'permission_escalation', 'You cannot grant permissions you do not have.');
    rows.push({ targetType, targetId, allow: String(allow), deny: String(deny) });
  }
  transaction(() => {
    run('DELETE FROM category_overwrites WHERE category_id = ?', [categoryId]);
    for (const row of rows) {
      run('INSERT INTO category_overwrites (category_id, target_type, target_id, allow, deny) VALUES (?,?,?,?,?)', [
        categoryId, row.targetType, row.targetId, row.allow, row.deny,
      ]);
    }
  });
}

/* ---------------------------------- servers -------------------------------- */

router.use(requireAuth);

router.get('/', (req, res) => {
  const memberships = all('SELECT server_id FROM server_members WHERE user_id = ? ORDER BY joined_at ASC', [req.user.id]);
  res.json({ servers: memberships.map((m) => serverSummary(m.server_id, req.user.id)).filter(Boolean) });
});

router.post('/', (req, res) => {
  const name = cleanText(req.body?.name, 60);
  if (!name) return res.status(400).json({ error: 'invalid_name', message: 'Server name is required.' });
  const iconFileId = resolveFileId(req.body?.iconFileId, req.user.id) ?? null;
  const bannerFileId = resolveFileId(req.body?.bannerFileId, req.user.id) ?? null;
  const { serverId } = createServerForUser(req.user.id, { name, iconFileId, bannerFileId });
  res.status(201).json(buildServerPayload(serverId, req.user.id));
});

router.get('/:id', loadServer(), (req, res) => {
  const payload = buildServerPayload(req.serverRow.id, req.user.id);
  res.json({ ...payload, permissionCatalogue: PERMISSION_LIST.map((p) => ({ key: p.key, group: p.group, en: p.en, ar: p.ar })) });
});

router.patch('/:id', loadServer('MANAGE_SERVER'), (req, res) => {
  const fields = [];
  const params = [];
  if (req.body?.name !== undefined) {
    const name = cleanText(req.body.name, 60);
    if (!name) throw httpError(400, 'invalid_name', 'Server name cannot be empty.');
    fields.push('name = ?');
    params.push(name);
  }
  if (req.body?.description !== undefined) {
    fields.push('description = ?');
    params.push(cleanText(req.body.description, 500));
  }
  const icon = resolveFileId(req.body?.iconFileId, req.user.id);
  if (icon !== undefined) {
    fields.push('icon_file_id = ?');
    params.push(icon);
  }
  const banner = resolveFileId(req.body?.bannerFileId, req.user.id);
  if (banner !== undefined) {
    fields.push('banner_file_id = ?');
    params.push(banner);
  }
  if (req.body?.language !== undefined) {
    fields.push('language = ?');
    params.push(String(req.body.language) === 'ar' ? 'ar' : 'en');
  }
  if (req.body?.region !== undefined) {
    fields.push('region = ?');
    params.push(cleanText(req.body.region, 30) || 'auto');
  }
  if (req.body?.visibility !== undefined) {
    const visibility = String(req.body.visibility) === 'public' ? 'public' : 'private';
    fields.push('visibility = ?');
    params.push(visibility);
  }
  if (req.body?.discoverable !== undefined) {
    fields.push('discoverable = ?');
    params.push(req.body.discoverable ? 1 : 0);
  }
  if (req.body?.verificationLevel !== undefined) {
    const level = Math.trunc(Number(req.body.verificationLevel));
    if (!Number.isFinite(level) || level < 0 || level > 3) {
      throw httpError(400, 'invalid_verification', 'Verification level must be 0-3.');
    }
    fields.push('verification_level = ?');
    params.push(level);
  }
  if (req.body?.welcomeMessage !== undefined) {
    fields.push('welcome_message = ?');
    params.push(cleanText(req.body.welcomeMessage, 300));
  }
  if (req.body?.goodbyeMessage !== undefined) {
    fields.push('goodbye_message = ?');
    params.push(cleanText(req.body.goodbyeMessage, 300));
  }
  if (req.body?.welcomeChannelId !== undefined) {
    const channelId = req.body.welcomeChannelId === null ? null : Number(req.body.welcomeChannelId);
    if (channelId !== null && !get('SELECT id FROM channels WHERE id = ? AND server_id = ?', [channelId, req.serverRow.id])) {
      throw httpError(400, 'invalid_channel', 'Welcome channel not found.');
    }
    fields.push('welcome_channel_id = ?');
    params.push(channelId);
  }
  if (req.body?.theme !== undefined) {
    fields.push('theme = ?');
    params.push(cleanText(req.body.theme, 30) || 'gold');
  }
  const background = resolveFileId(req.body?.backgroundFileId, req.user.id);
  if (background !== undefined) {
    fields.push('background_file_id = ?');
    params.push(background);
  }
  if (req.body?.inviteAppearance !== undefined) {
    const appearance = req.body.inviteAppearance && typeof req.body.inviteAppearance === 'object' ? req.body.inviteAppearance : {};
    fields.push('invite_appearance = ?');
    params.push(JSON.stringify(appearance).slice(0, 2000));
  }
  if (!fields.length) return res.json(buildServerPayload(req.serverRow.id, req.user.id));
  params.push(req.serverRow.id);
  run(`UPDATE servers SET ${fields.join(', ')} WHERE id = ?`, params);
  writeAudit(req.serverRow.id, req.user.id, 'server_update', req.body?.name || '', { fields: fields.length });
  emitToServer(req.serverRow.id, { t: 'server_update' });
  res.json(buildServerPayload(req.serverRow.id, req.user.id));
});

router.delete('/:id', loadServer(), (req, res) => {
  if (req.serverRow.owner_id !== req.user.id) throw httpError(403, 'owner_only', 'Only the server owner can delete the server.');
  const serverId = req.serverRow.id;
  transaction(() => {
    run('DELETE FROM reactions WHERE message_id IN (SELECT id FROM messages WHERE server_id = ?)', [serverId]);
    run('DELETE FROM messages WHERE server_id = ?', [serverId]);
    run('DELETE FROM channel_overwrites WHERE channel_id IN (SELECT id FROM channels WHERE server_id = ?)', [serverId]);
    run('DELETE FROM channels WHERE server_id = ?', [serverId]);
    run('DELETE FROM categories WHERE server_id = ?', [serverId]);
    run('DELETE FROM member_roles WHERE server_id = ?', [serverId]);
    run('DELETE FROM roles WHERE server_id = ?', [serverId]);
    run('DELETE FROM server_members WHERE server_id = ?', [serverId]);
    run('DELETE FROM invites WHERE server_id = ?', [serverId]);
    run('DELETE FROM bans WHERE server_id = ?', [serverId]);
    run('DELETE FROM boosts WHERE server_id = ?', [serverId]);
    run('DELETE FROM server_bots WHERE server_id = ?', [serverId]);
    run('DELETE FROM audit_logs WHERE server_id = ?', [serverId]);
    run('DELETE FROM notifications WHERE server_id = ?', [serverId]);
    run('DELETE FROM servers WHERE id = ?', [serverId]);
  });
  emitToServer(serverId, { t: 'server_deleted' });
  res.json({ ok: true });
});

router.post('/:id/leave', loadServer(), (req, res) => {
  const serverId = req.serverRow.id;
  if (req.serverRow.owner_id === req.user.id) {
    throw httpError(400, 'owner_cannot_leave', 'Transfer or delete the server before leaving it.');
  }
  removeMembership(serverId, req.user.id);
  writeAudit(serverId, req.user.id, 'member_leave', req.user.username, {});
  emitToServer(serverId, { t: 'member_update' });
  res.json({ ok: true });
});

/* ---------------------------------- invites -------------------------------- */

publicRouter.get('/:code/preview', (req, res) => {
  const invite = get('SELECT * FROM invites WHERE code = ?', [String(req.params.code)]);
  if (!invite) return res.status(404).json({ error: 'invite_not_found', message: 'This invite link is invalid.' });
  if (invite.expires_at && invite.expires_at < Date.now()) {
    return res.status(410).json({ error: 'invite_expired', message: 'This invite link has expired.' });
  }
  if (invite.max_uses && invite.uses >= invite.max_uses) {
    return res.status(410).json({ error: 'invite_exhausted', message: 'This invite link reached its usage limit.' });
  }
  const server = get('SELECT * FROM servers WHERE id = ?', [invite.server_id]);
  if (!server) return res.status(404).json({ error: 'server_not_found' });
  const count = get('SELECT COUNT(*) AS c FROM server_members WHERE server_id = ?', [server.id]);
  res.json({
    code: invite.code,
    server: {
      id: server.id,
      name: server.name,
      description: server.description,
      iconUrl: server.icon_file_id ? `/api/files/${server.icon_file_id}` : null,
      bannerUrl: server.banner_file_id ? `/api/files/${server.banner_file_id}` : null,
      memberCount: Number(count.c),
      boostLevel: server.boost_level,
    },
  });
});

router.post('/join/:code', (req, res) => {
  const code = String(req.params.code);
  const invite = get('SELECT * FROM invites WHERE code = ?', [code]);
  if (!invite) throw httpError(404, 'invite_not_found', 'This invite link is invalid.');
  if (invite.expires_at && invite.expires_at < Date.now()) throw httpError(410, 'invite_expired', 'This invite link has expired.');
  if (invite.max_uses && invite.uses >= invite.max_uses) throw httpError(410, 'invite_exhausted', 'This invite link reached its usage limit.');
  const serverId = invite.server_id;
  const server = get('SELECT * FROM servers WHERE id = ?', [serverId]);
  if (!server) throw httpError(404, 'server_not_found');
  if (get('SELECT id FROM bans WHERE server_id = ? AND user_id = ?', [serverId, req.user.id])) {
    throw httpError(403, 'banned', 'You are banned from this server.');
  }
  if (get('SELECT id FROM server_members WHERE server_id = ? AND user_id = ?', [serverId, req.user.id])) {
    return res.json({ alreadyMember: true, ...buildServerPayload(serverId, req.user.id) });
  }
  transaction(() => {
    run('INSERT INTO server_members (server_id, user_id, nickname, joined_at, timeout_until) VALUES (?,?,?,?,0)', [
      serverId,
      req.user.id,
      '',
      Date.now(),
    ]);
    const memberRole = get('SELECT id FROM roles WHERE server_id = ? AND name = ? AND is_everyone = 0', [serverId, 'Member']);
    if (memberRole) run('INSERT OR IGNORE INTO member_roles (server_id, user_id, role_id) VALUES (?,?,?)', [serverId, req.user.id, memberRole.id]);
    run('UPDATE invites SET uses = uses + 1 WHERE id = ?', [invite.id]);
    writeAudit(serverId, req.user.id, 'member_join', req.user.username, { invite: code });
  });
  notifyUser(server.owner_id, {
    kind: 'server',
    title: 'New member joined',
    body: `${req.user.display_name} joined ${server.name}.`,
    serverId,
  });
  emitToServer(serverId, { t: 'member_update' });
  handleBotEvent(serverId, 'member_join', { mention: `<@${req.user.id}>`, serverName: server.name });
  res.status(201).json(buildServerPayload(serverId, req.user.id));
});

router.get('/:id/invites', loadServer(), (req, res) => {
  if (!has(req.perms, 'MANAGE_INVITES') && !has(req.perms, 'CREATE_INVITES') && !req.isOwner) {
    throw httpError(403, 'missing_permission', 'Missing permission: CREATE_INVITES');
  }
  const rows = all('SELECT * FROM invites WHERE server_id = ? ORDER BY id ASC', [req.serverRow.id]);
  res.json({ invites: rows.map(invitePayload) });
});

router.post('/:id/invites', loadServer('CREATE_INVITES'), (req, res) => {
  const maxUses = Math.max(0, Math.min(1000, Math.trunc(Number(req.body?.maxUses) || 0)));
  const hours = Math.max(0, Math.min(720, Math.trunc(Number(req.body?.expiresInHours) || 0)));
  const invite = createInvite(req.serverRow.id, req.user.id, { maxUses, expiresInMs: hours ? hours * 3600_000 : 0 });
  writeAudit(req.serverRow.id, req.user.id, 'invite_create', invite.code, { maxUses, hours });
  emitToServer(req.serverRow.id, { t: 'invite_update' });
  res.status(201).json({ invite: invitePayload(invite) });
});

router.delete('/:id/invites/:inviteId', loadServer('MANAGE_INVITES'), (req, res) => {
  const invite = get('SELECT * FROM invites WHERE id = ? AND server_id = ?', [Number(req.params.inviteId), req.serverRow.id]);
  if (!invite) throw httpError(404, 'invite_not_found');
  run('DELETE FROM invites WHERE id = ?', [invite.id]);
  if (!primaryInvite(req.serverRow.id)) createInvite(req.serverRow.id, req.user.id, {});
  writeAudit(req.serverRow.id, req.user.id, 'invite_delete', invite.code, {});
  emitToServer(req.serverRow.id, { t: 'invite_update' });
  res.json({ ok: true });
});

/* ----------------------------------- roles --------------------------------- */

router.get('/:id/roles', loadServer(), (req, res) => {
  res.json({ roles: buildServerPayload(req.serverRow.id, req.user.id).roles });
});

router.post('/:id/roles', loadServer('MANAGE_ROLES'), (req, res) => {
  const name = cleanText(req.body?.name, 40);
  if (!name) throw httpError(400, 'invalid_name', 'Role name is required.');
  const color = COLOR_RE.test(String(req.body?.color || '')) ? String(req.body.color) : '#c9a227';
  const requested = parsePermissions(req.body?.permissions ?? 0);
  if (!canGrantPermissions(req.perms, requested)) {
    throw httpError(403, 'permission_escalation', 'You cannot grant permissions you do not have.');
  }
  const maxPos = Number(get('SELECT COALESCE(MAX(position),0) AS p FROM roles WHERE server_id = ?', [req.serverRow.id]).p);
  const actorTop = highestRolePosition(req.serverRow.id, req.user.id);
  const position = req.isOwner ? maxPos + 1 : Math.max(1, Math.min(actorTop - 1, maxPos + 1) || 1);
  const { lastId } = run(
    'INSERT INTO roles (server_id, name, color, position, permissions, is_everyone, is_booster, created_at) VALUES (?,?,?,?,?,0,0,?)',
    [req.serverRow.id, name, color, position, String(requested), Date.now()]
  );
  writeAudit(req.serverRow.id, req.user.id, 'role_create', name, { permissions: String(requested) });
  emitToServer(req.serverRow.id, { t: 'role_update' });
  res.status(201).json(buildServerPayload(req.serverRow.id, req.user.id));
});

router.patch('/:id/roles/:roleId', loadServer('MANAGE_ROLES'), (req, res) => {
  const role = get('SELECT * FROM roles WHERE id = ? AND server_id = ?', [Number(req.params.roleId), req.serverRow.id]);
  if (!role) throw httpError(404, 'role_not_found', 'Role not found.');
  const actorTop = highestRolePosition(req.serverRow.id, req.user.id);
  if (!req.isOwner && role.position >= actorTop) throw httpError(403, 'role_hierarchy', 'You cannot edit a role equal to or above your highest role.');

  const fields = [];
  const params = [];
  if (req.body?.name !== undefined && !role.is_everyone) {
    const name = cleanText(req.body.name, 40);
    if (!name) throw httpError(400, 'invalid_name', 'Role name cannot be empty.');
    fields.push('name = ?');
    params.push(name);
  }
  if (req.body?.color !== undefined && !role.is_everyone) {
    if (!COLOR_RE.test(String(req.body.color))) throw httpError(400, 'invalid_color', 'Color must be a hex value like #c9a227.');
    fields.push('color = ?');
    params.push(String(req.body.color));
  }
  if (req.body?.permissions !== undefined) {
    const requested = parsePermissions(req.body.permissions);
    if (!canGrantPermissions(req.perms, requested) || !canGrantPermissions(req.perms, toBig(role.permissions))) {
      throw httpError(403, 'permission_escalation', 'You cannot grant or change permissions you do not have.');
    }
    fields.push('permissions = ?');
    params.push(String(requested));
  }
  if (req.body?.icon !== undefined && !role.is_everyone) {
    fields.push('icon = ?');
    params.push(cleanText(req.body.icon, 8));
  }
  if (req.body?.mentionable !== undefined) {
    fields.push('mentionable = ?');
    params.push(req.body.mentionable ? 1 : 0);
  }
  if (req.body?.position !== undefined && !role.is_everyone) {
    const pos = Math.trunc(Number(req.body.position));
    if (!Number.isFinite(pos) || pos < 0 || pos > 999) throw httpError(400, 'invalid_position');
    if (!req.isOwner && pos >= actorTop) throw httpError(403, 'role_hierarchy', 'You cannot move a role above your own.');
    fields.push('position = ?');
    params.push(pos);
  }
  if (!fields.length) return res.json(buildServerPayload(req.serverRow.id, req.user.id));
  params.push(role.id);
  run(`UPDATE roles SET ${fields.join(', ')} WHERE id = ?`, params);
  writeAudit(req.serverRow.id, req.user.id, 'role_update', role.name, { fields: fields.length });
  emitToServer(req.serverRow.id, { t: 'role_update' });
  if (fields.some((f) => f.startsWith('permissions'))) {
    handleBotEvent(req.serverRow.id, 'permission_change', { summary: `role ${role.name} updated` });
  }
  res.json(buildServerPayload(req.serverRow.id, req.user.id));
});

router.delete('/:id/roles/:roleId', loadServer('MANAGE_ROLES'), (req, res) => {
  const role = get('SELECT * FROM roles WHERE id = ? AND server_id = ?', [Number(req.params.roleId), req.serverRow.id]);
  if (!role) throw httpError(404, 'role_not_found', 'Role not found.');
  if (role.is_everyone) throw httpError(400, 'protected_role', 'The @everyone role cannot be deleted.');
  if (role.is_booster) throw httpError(400, 'protected_role', 'The Booster role is managed by VELORIX boosts.');
  const actorTop = highestRolePosition(req.serverRow.id, req.user.id);
  if (!req.isOwner && role.position >= actorTop) throw httpError(403, 'role_hierarchy', 'You cannot delete a role equal to or above your highest role.');
  transaction(() => {
    run('DELETE FROM member_roles WHERE role_id = ?', [role.id]);
    run('DELETE FROM channel_overwrites WHERE target_type = ? AND target_id = ?', ['role', role.id]);
    run('DELETE FROM roles WHERE id = ?', [role.id]);
    writeAudit(req.serverRow.id, req.user.id, 'role_delete', role.name, {});
  });
  emitToServer(req.serverRow.id, { t: 'role_update' });
  res.json(buildServerPayload(req.serverRow.id, req.user.id));
});

/* ---------------------------------- members -------------------------------- */

router.put('/:id/members/:userId/roles', loadServer('MANAGE_ROLES'), (req, res) => {
  const targetId = Number(req.params.userId);
  requireMemberRow(req.serverRow.id, targetId);
  if (!canActOnMember(req.serverRow.id, req.user.id, targetId)) {
    throw httpError(403, 'role_hierarchy', 'You cannot manage roles for a member at or above your level.');
  }
  const requested = Array.isArray(req.body?.roleIds) ? [...new Set(req.body.roleIds.map(Number))] : [];
  const actorTop = highestRolePosition(req.serverRow.id, req.user.id);
  const serverRoles = all('SELECT * FROM roles WHERE server_id = ?', [req.serverRow.id]);
  const byId = new Map(serverRoles.map((r) => [r.id, r]));
  for (const roleId of requested) {
    const role = byId.get(roleId);
    if (!role || role.is_everyone) throw httpError(400, 'invalid_role', 'One of the selected roles is invalid.');
    if (!req.isOwner && role.position >= actorTop) throw httpError(403, 'role_hierarchy', 'You cannot assign a role at or above your own.');
    if (!canGrantPermissions(req.perms, toBig(role.permissions))) {
      throw httpError(403, 'permission_escalation', 'You cannot assign a role with permissions you do not have.');
    }
  }
  transaction(() => {
    run('DELETE FROM member_roles WHERE server_id = ? AND user_id = ?', [req.serverRow.id, targetId]);
    for (const roleId of requested) {
      run('INSERT OR IGNORE INTO member_roles (server_id, user_id, role_id) VALUES (?,?,?)', [req.serverRow.id, targetId, roleId]);
    }
    writeAudit(req.serverRow.id, req.user.id, 'member_roles_update', `user:${targetId}`, { roleIds: requested });
  });
  emitToServer(req.serverRow.id, { t: 'member_update' });
  const target = get('SELECT * FROM users WHERE id = ?', [targetId]);
  notifyUser(targetId, {
    kind: 'role',
    title: 'Your roles changed',
    body: `${req.user.display_name} updated your roles in ${req.serverRow.name}.`,
    serverId: req.serverRow.id,
  });
  res.json(buildServerPayload(req.serverRow.id, req.user.id));
});

router.patch('/:id/members/:userId', loadServer(), (req, res) => {
  const targetId = Number(req.params.userId);
  requireMemberRow(req.serverRow.id, targetId);
  const self = targetId === req.user.id;
  if (!self && !has(req.perms, 'MANAGE_MEMBERS')) throw httpError(403, 'missing_permission', 'Missing permission: MANAGE_MEMBERS');
  if (!self && !canActOnMember(req.serverRow.id, req.user.id, targetId)) {
    throw httpError(403, 'role_hierarchy', 'You cannot manage a member at or above your level.');
  }
  if (req.body?.nickname === undefined) return res.json(buildServerPayload(req.serverRow.id, req.user.id));
  const nickname = cleanText(req.body.nickname, 32);
  run('UPDATE server_members SET nickname = ? WHERE server_id = ? AND user_id = ?', [nickname, req.serverRow.id, targetId]);
  if (!self) writeAudit(req.serverRow.id, req.user.id, 'member_nickname', `user:${targetId}`, { nickname });
  emitToServer(req.serverRow.id, { t: 'member_update' });
  res.json(buildServerPayload(req.serverRow.id, req.user.id));
});

router.post('/:id/members/:userId/kick', loadServer('KICK_MEMBERS'), (req, res) => {
  const targetId = Number(req.params.userId);
  requireMemberRow(req.serverRow.id, targetId);
  if (targetId === req.user.id) throw httpError(400, 'invalid_target', 'You cannot kick yourself.');
  if (!canActOnMember(req.serverRow.id, req.user.id, targetId)) throw httpError(403, 'role_hierarchy', 'You cannot kick this member.');
  removeMembership(req.serverRow.id, targetId);
  writeAudit(req.serverRow.id, req.user.id, 'member_kick', `user:${targetId}`, { reason: cleanText(req.body?.reason, 200) });
  emitToServer(req.serverRow.id, { t: 'member_update' });
  notifyUser(targetId, { kind: 'moderation', title: 'You were kicked', body: `You were removed from ${req.serverRow.name}.`, serverId: req.serverRow.id });
  res.json(buildServerPayload(req.serverRow.id, req.user.id));
});

router.post('/:id/members/:userId/ban', loadServer('BAN_MEMBERS'), (req, res) => {
  const targetId = Number(req.params.userId);
  requireMemberRow(req.serverRow.id, targetId);
  if (targetId === req.user.id) throw httpError(400, 'invalid_target', 'You cannot ban yourself.');
  if (!canActOnMember(req.serverRow.id, req.user.id, targetId)) throw httpError(403, 'role_hierarchy', 'You cannot ban this member.');
  const reason = cleanText(req.body?.reason, 300);
  transaction(() => {
    run('INSERT OR REPLACE INTO bans (server_id, user_id, moderator_id, reason, created_at) VALUES (?,?,?,?,?)', [
      req.serverRow.id,
      targetId,
      req.user.id,
      reason,
      Date.now(),
    ]);
    if (req.body?.deleteMessages) {
      run('UPDATE messages SET deleted = 1 WHERE server_id = ? AND user_id = ?', [req.serverRow.id, targetId]);
    }
    removeMembership(req.serverRow.id, targetId);
    writeAudit(req.serverRow.id, req.user.id, 'member_ban', `user:${targetId}`, { reason });
  });
  emitToServer(req.serverRow.id, { t: 'member_update' });
  notifyUser(targetId, { kind: 'moderation', title: 'You were banned', body: `You were banned from ${req.serverRow.name}. ${reason}`.trim(), serverId: req.serverRow.id });
  res.json(buildServerPayload(req.serverRow.id, req.user.id));
});

router.delete('/:id/bans/:userId', loadServer('BAN_MEMBERS'), (req, res) => {
  const targetId = Number(req.params.userId);
  run('DELETE FROM bans WHERE server_id = ? AND user_id = ?', [req.serverRow.id, targetId]);
  writeAudit(req.serverRow.id, req.user.id, 'member_unban', `user:${targetId}`, {});
  emitToServer(req.serverRow.id, { t: 'member_update' });
  res.json({ ok: true });
});

router.post('/:id/members/:userId/timeout', loadServer('MODERATE_MEMBERS'), (req, res) => {
  const targetId = Number(req.params.userId);
  requireMemberRow(req.serverRow.id, targetId);
  if (!canActOnMember(req.serverRow.id, req.user.id, targetId)) throw httpError(403, 'role_hierarchy', 'You cannot time out this member.');
  const minutes = Math.trunc(Number(req.body?.minutes ?? 0));
  if (!Number.isFinite(minutes) || minutes < 0 || minutes > 40_320) throw httpError(400, 'invalid_duration', 'Timeout must be between 0 and 40320 minutes.');
  const until = minutes > 0 ? Date.now() + minutes * 60_000 : 0;
  run('UPDATE server_members SET timeout_until = ? WHERE server_id = ? AND user_id = ?', [until, req.serverRow.id, targetId]);
  writeAudit(req.serverRow.id, req.user.id, 'member_timeout', `user:${targetId}`, { minutes });
  emitToServer(req.serverRow.id, { t: 'member_update' });
  if (minutes > 0) {
    notifyUser(targetId, {
      kind: 'moderation',
      title: 'You were timed out',
      body: `You are muted in ${req.serverRow.name} for ${minutes} minutes.`,
      serverId: req.serverRow.id,
    });
  }
  res.json(buildServerPayload(req.serverRow.id, req.user.id));
});

router.get('/:id/bans', loadServer('BAN_MEMBERS'), (req, res) => {
  const bans = all('SELECT b.*, u.username, u.display_name FROM bans b JOIN users u ON u.id = b.user_id WHERE b.server_id = ? ORDER BY b.id DESC', [
    req.serverRow.id,
  ]);
  res.json({
    bans: bans.map((b) => ({
      userId: b.user_id,
      username: b.username,
      displayName: b.display_name,
      reason: b.reason,
      createdAt: b.created_at,
      user: publicUser(get('SELECT * FROM users WHERE id = ?', [b.user_id])),
    })),
  });
});

/* -------------------------------- categories ------------------------------- */

router.post('/:id/categories', loadServer('MANAGE_CHANNELS'), (req, res) => {
  const name = cleanText(req.body?.name, 60);
  if (!name) throw httpError(400, 'invalid_name', 'Category name is required.');
  const pos = Number(get('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM categories WHERE server_id = ?', [req.serverRow.id]).p);
  const { lastId } = run('INSERT INTO categories (server_id, name, position) VALUES (?,?,?)', [req.serverRow.id, name, pos]);
  writeAudit(req.serverRow.id, req.user.id, 'category_create', name, {});
  emitToServer(req.serverRow.id, { t: 'channel_update' });
  res.status(201).json({ category: { id: lastId, name, position: pos }, ...buildServerPayload(req.serverRow.id, req.user.id) });
});

router.patch('/:id/categories/:categoryId', loadServer('MANAGE_CHANNELS'), (req, res) => {
  const category = get('SELECT * FROM categories WHERE id = ? AND server_id = ?', [Number(req.params.categoryId), req.serverRow.id]);
  if (!category) throw httpError(404, 'category_not_found');
  const fields = [];
  const params = [];
  if (req.body?.name !== undefined) {
    const name = cleanText(req.body.name, 60);
    if (!name) throw httpError(400, 'invalid_name', 'Category name is required.');
    fields.push('name = ?');
    params.push(name);
  }
  if (req.body?.icon !== undefined) {
    fields.push('icon = ?');
    params.push(cleanText(req.body.icon, 8));
  }
  if (req.body?.isPrivate !== undefined) {
    fields.push('is_private = ?');
    params.push(req.body.isPrivate ? 1 : 0);
  }
  if (!fields.length) return res.json(buildServerPayload(req.serverRow.id, req.user.id));
  params.push(category.id);
  run(`UPDATE categories SET ${fields.join(', ')} WHERE id = ?`, params);
  writeAudit(req.serverRow.id, req.user.id, 'category_update', req.body?.name || category.name, { fields: fields.length });
  emitToServer(req.serverRow.id, { t: 'channel_update' });
  res.json(buildServerPayload(req.serverRow.id, req.user.id));
});

router.delete('/:id/categories/:categoryId', loadServer('MANAGE_CHANNELS'), (req, res) => {
  const category = get('SELECT * FROM categories WHERE id = ? AND server_id = ?', [Number(req.params.categoryId), req.serverRow.id]);
  if (!category) throw httpError(404, 'category_not_found');
  transaction(() => {
    run('UPDATE channels SET category_id = NULL WHERE category_id = ?', [category.id]);
    run('DELETE FROM categories WHERE id = ?', [category.id]);
    writeAudit(req.serverRow.id, req.user.id, 'category_delete', category.name, {});
  });
  emitToServer(req.serverRow.id, { t: 'channel_update' });
  res.json(buildServerPayload(req.serverRow.id, req.user.id));
});

/* --------------------------------- channels -------------------------------- */

router.post('/:id/channels', loadServer('MANAGE_CHANNELS'), (req, res) => {
  const type = req.body?.type === 'voice' ? 'voice' : 'text';
  const name = cleanText(req.body?.name, 60).replace(/\s+/g, type === 'text' ? '-' : ' ');
  if (!name) throw httpError(400, 'invalid_name', 'Channel name is required.');
  let categoryId = req.body?.categoryId === null || req.body?.categoryId === undefined ? null : Number(req.body.categoryId);
  if (categoryId !== null) {
    const category = get('SELECT * FROM categories WHERE id = ? AND server_id = ?', [categoryId, req.serverRow.id]);
    if (!category) throw httpError(400, 'invalid_category', 'Category not found.');
  }
  const pos = Number(
    get('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM channels WHERE server_id = ? AND category_id IS ?', [req.serverRow.id, categoryId]).p
  );
  const { lastId } = run(
    'INSERT INTO channels (server_id, category_id, name, type, position, topic, is_private, created_at) VALUES (?,?,?,?,?,?,0,?)',
    [req.serverRow.id, categoryId, name, type, pos, cleanText(req.body?.topic, 200), Date.now()]
  );
  writeAudit(req.serverRow.id, req.user.id, 'channel_create', name, { type });
  emitToServer(req.serverRow.id, { t: 'channel_update' });
  res.status(201).json({ channelId: lastId, ...buildServerPayload(req.serverRow.id, req.user.id) });
});

router.patch('/:id/channels/:channelId', loadServer('MANAGE_CHANNELS'), (req, res) => {
  const channel = get('SELECT * FROM channels WHERE id = ? AND server_id = ?', [Number(req.params.channelId), req.serverRow.id]);
  if (!channel) throw httpError(404, 'channel_not_found', 'Channel not found.');
  const fields = [];
  const params = [];
  if (req.body?.name !== undefined) {
    const name = cleanText(req.body.name, 60).replace(/\s+/g, channel.type === 'text' ? '-' : ' ');
    if (!name) throw httpError(400, 'invalid_name', 'Channel name is required.');
    fields.push('name = ?');
    params.push(name);
  }
  if (req.body?.topic !== undefined) {
    fields.push('topic = ?');
    params.push(cleanText(req.body.topic, 200));
  }
  if (req.body?.categoryId !== undefined) {
    const categoryId = req.body.categoryId === null ? null : Number(req.body.categoryId);
    if (categoryId !== null && !get('SELECT id FROM categories WHERE id = ? AND server_id = ?', [categoryId, req.serverRow.id])) {
      throw httpError(400, 'invalid_category', 'Category not found.');
    }
    fields.push('category_id = ?');
    params.push(categoryId);
  }
  if (req.body?.isPrivate !== undefined) {
    fields.push('is_private = ?');
    params.push(req.body.isPrivate ? 1 : 0);
  }
  if (req.body?.icon !== undefined) {
    fields.push('icon = ?');
    params.push(cleanText(req.body.icon, 8));
  }
  if (req.body?.description !== undefined) {
    fields.push('description = ?');
    params.push(cleanText(req.body.description, 300));
  }
  if (req.body?.slowmode !== undefined) {
    const slowmode = Math.trunc(Number(req.body.slowmode));
    if (!Number.isFinite(slowmode) || slowmode < 0 || slowmode > 21600) {
      throw httpError(400, 'invalid_slowmode', 'Slow mode must be between 0 and 21600 seconds.');
    }
    fields.push('slowmode = ?');
    params.push(slowmode);
  }
  if (!fields.length) return res.json(buildServerPayload(req.serverRow.id, req.user.id));
  params.push(channel.id);
  run(`UPDATE channels SET ${fields.join(', ')} WHERE id = ?`, params);
  writeAudit(req.serverRow.id, req.user.id, 'channel_update', channel.name, { fields: fields.length });
  emitToServer(req.serverRow.id, { t: 'channel_update' });
  res.json(buildServerPayload(req.serverRow.id, req.user.id));
});

router.delete('/:id/channels/:channelId', loadServer('MANAGE_CHANNELS'), (req, res) => {
  const channel = get('SELECT * FROM channels WHERE id = ? AND server_id = ?', [Number(req.params.channelId), req.serverRow.id]);
  if (!channel) throw httpError(404, 'channel_not_found', 'Channel not found.');
  transaction(() => {
    run('DELETE FROM reactions WHERE message_id IN (SELECT id FROM messages WHERE channel_id = ?)', [channel.id]);
    run('DELETE FROM messages WHERE channel_id = ?', [channel.id]);
    run('DELETE FROM channel_overwrites WHERE channel_id = ?', [channel.id]);
    run('DELETE FROM channels WHERE id = ?', [channel.id]);
    writeAudit(req.serverRow.id, req.user.id, 'channel_delete', channel.name, {});
  });
  emitToServer(req.serverRow.id, { t: 'channel_update' });
  res.json(buildServerPayload(req.serverRow.id, req.user.id));
});

router.put('/:id/layout', loadServer('MANAGE_CHANNELS'), (req, res) => {
  const categories = Array.isArray(req.body?.categories) ? req.body.categories : [];
  const channels = Array.isArray(req.body?.channels) ? req.body.channels : [];
  const validCategories = new Set(all('SELECT id FROM categories WHERE server_id = ?', [req.serverRow.id]).map((c) => c.id));
  const validChannels = new Set(all('SELECT id FROM channels WHERE server_id = ?', [req.serverRow.id]).map((c) => c.id));
  transaction(() => {
    categories.forEach((entry, index) => {
      const id = Number(entry?.id);
      if (!validCategories.has(id)) throw httpError(400, 'invalid_category', 'Unknown category in layout.');
      const position = Number.isFinite(Number(entry?.position)) ? Math.trunc(Number(entry.position)) : index;
      run('UPDATE categories SET position = ? WHERE id = ?', [position, id]);
    });
    channels.forEach((entry, index) => {
      const id = Number(entry?.id);
      if (!validChannels.has(id)) throw httpError(400, 'invalid_channel', 'Unknown channel in layout.');
      const categoryId = entry?.categoryId === null || entry?.categoryId === undefined ? null : Number(entry.categoryId);
      if (categoryId !== null && !validCategories.has(categoryId)) throw httpError(400, 'invalid_category', 'Unknown category for channel.');
      const position = Number.isFinite(Number(entry?.position)) ? Math.trunc(Number(entry.position)) : index;
      run('UPDATE channels SET category_id = ?, position = ? WHERE id = ?', [categoryId, position, id]);
    });
    writeAudit(req.serverRow.id, req.user.id, 'layout_update', '', { categories: categories.length, channels: channels.length });
  });
  emitToServer(req.serverRow.id, { t: 'channel_update' });
  res.json(buildServerPayload(req.serverRow.id, req.user.id));
});

router.put('/:id/channels/:channelId/overwrites', loadServer(), (req, res) => {
  if (!has(req.perms, 'MANAGE_ROLES') && !has(req.perms, 'MANAGE_CHANNELS')) {
    throw httpError(403, 'missing_permission', 'Missing permission: MANAGE_ROLES');
  }
  const channel = get('SELECT * FROM channels WHERE id = ? AND server_id = ?', [Number(req.params.channelId), req.serverRow.id]);
  if (!channel) throw httpError(404, 'channel_not_found', 'Channel not found.');
  const incoming = Array.isArray(req.body?.overwrites) ? req.body.overwrites : [];
  const isPrivate = req.body?.isPrivate === undefined ? !!channel.is_private : !!req.body.isPrivate;
  const roleIds = new Set(all('SELECT id FROM roles WHERE server_id = ?', [req.serverRow.id]).map((r) => r.id));
  const memberIds = new Set(all('SELECT user_id FROM server_members WHERE server_id = ?', [req.serverRow.id]).map((m) => m.user_id));

  const rows = [];
  for (const ow of incoming) {
    const targetType = ow?.targetType === 'member' ? 'member' : ow?.targetType === 'role' ? 'role' : null;
    if (!targetType) throw httpError(400, 'invalid_overwrite', 'Overwrite target must be a role or a member.');
    const targetId = Number(ow?.targetId);
    if (targetType === 'role' && !roleIds.has(targetId)) throw httpError(400, 'invalid_role', 'Role not found in this server.');
    if (targetType === 'member' && !memberIds.has(targetId)) throw httpError(400, 'invalid_member', 'Member not found in this server.');
    const allow = parsePermissions(ow?.allow ?? 0);
    const deny = parsePermissions(ow?.deny ?? 0);
    if (!canGrantPermissions(req.perms, allow)) throw httpError(403, 'permission_escalation', 'You cannot allow permissions you do not have.');
    if ((allow & deny) !== 0n) throw httpError(400, 'conflicting_overwrite', 'A permission cannot be both allowed and denied.');
    rows.push({ targetType, targetId, allow: String(allow), deny: String(deny) });
  }
  if (isPrivate && !rows.some((r) => (toBig(r.allow) & P.VIEW_CHANNEL) !== 0n)) {
    throw httpError(400, 'private_requires_allow', 'Private channels need at least one role or member allowed to view them.');
  }
  transaction(() => {
    run('DELETE FROM channel_overwrites WHERE channel_id = ?', [channel.id]);
    for (const row of rows) {
      run('INSERT INTO channel_overwrites (channel_id, target_type, target_id, allow, deny) VALUES (?,?,?,?,?)', [
        channel.id,
        row.targetType,
        row.targetId,
        row.allow,
        row.deny,
      ]);
    }
    run('UPDATE channels SET is_private = ? WHERE id = ?', [isPrivate ? 1 : 0, channel.id]);
    writeAudit(req.serverRow.id, req.user.id, 'channel_permissions', channel.name, { isPrivate, targets: rows.length });
  });
  emitToServer(req.serverRow.id, { t: 'channel_update' });
  handleBotEvent(req.serverRow.id, 'permission_change', { summary: `channel ${channel.name} permissions changed` });
  res.json(buildServerPayload(req.serverRow.id, req.user.id));
});

/* ---------------------------------- audit ---------------------------------- */

router.get('/:id/audit', loadServer('VIEW_AUDIT_LOG'), (req, res) => {
  const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 100));
  const rows = all('SELECT * FROM audit_logs WHERE server_id = ? ORDER BY id DESC LIMIT ?', [req.serverRow.id, limit]);
  res.json({ logs: rows.map(auditPayload) });
});

/* ---------------------------------- boosts --------------------------------- */

function boostResponse(serverId, viewerId) {
  const payload = buildServerPayload(serverId, viewerId);
  const boosts = all(
    'SELECT b.id, b.created_at, u.id AS user_id FROM boosts b JOIN users u ON u.id = b.user_id WHERE b.server_id = ? ORDER BY b.id ASC',
    [serverId]
  ).map((row) => ({ id: row.id, createdAt: row.created_at, user: publicUser(get('SELECT * FROM users WHERE id = ?', [row.user_id])) }));
  return { ...payload, boosts, boostLevel: payload?.boosts?.level || 0 };
}

router.post('/:id/boost', loadServer(), (req, res) => {
  if (get('SELECT id FROM boosts WHERE server_id = ? AND user_id = ?', [req.serverRow.id, req.user.id])) {
    throw httpError(409, 'already_boosting', 'You are already boosting this server.');
  }
  const boosterRole = get('SELECT * FROM roles WHERE server_id = ? AND is_booster = 1', [req.serverRow.id]);
  transaction(() => {
    debitWallet(req.user.id, BOOST_COST, 'boost', `Boosted ${req.serverRow.name}`, req.serverRow.id);
    run('INSERT INTO boosts (server_id, user_id, created_at) VALUES (?,?,?)', [req.serverRow.id, req.user.id, Date.now()]);
    if (boosterRole) run('INSERT OR IGNORE INTO member_roles (server_id, user_id, role_id) VALUES (?,?,?)', [req.serverRow.id, req.user.id, boosterRole.id]);
    setBadge(req.user.id, 'BOOSTER', true);
    recalcBoostLevel(req.serverRow.id);
    writeAudit(req.serverRow.id, req.user.id, 'boost_add', req.user.username, { cost: BOOST_COST });
  });
  emitToServer(req.serverRow.id, { t: 'server_update' });
  notifyUser(req.user.id, {
    kind: 'boost',
    title: 'Boost applied',
    body: `${req.serverRow.name} received your boost and you earned the Booster badge.`,
    serverId: req.serverRow.id,
  });
  res.json(boostResponse(req.serverRow.id, req.user.id));
});

router.delete('/:id/boost', loadServer(), (req, res) => {
  if (!get('SELECT id FROM boosts WHERE server_id = ? AND user_id = ?', [req.serverRow.id, req.user.id])) {
    throw httpError(404, 'not_boosting', 'You are not boosting this server.');
  }
  const boosterRole = get('SELECT * FROM roles WHERE server_id = ? AND is_booster = 1', [req.serverRow.id]);
  transaction(() => {
    run('DELETE FROM boosts WHERE server_id = ? AND user_id = ?', [req.serverRow.id, req.user.id]);
    if (boosterRole) run('DELETE FROM member_roles WHERE server_id = ? AND user_id = ? AND role_id = ?', [req.serverRow.id, req.user.id, boosterRole.id]);
    const other = get('SELECT id FROM boosts WHERE user_id = ?', [req.user.id]);
    if (!other) setBadge(req.user.id, 'BOOSTER', false);
    recalcBoostLevel(req.serverRow.id);
    writeAudit(req.serverRow.id, req.user.id, 'boost_remove', req.user.username, {});
  });
  emitToServer(req.serverRow.id, { t: 'server_update' });
  res.json(boostResponse(req.serverRow.id, req.user.id));
});

/* ----------------------------------- bots ---------------------------------- */

router.post('/:id/bots', loadServer('MANAGE_BOTS'), (req, res) => {
  const slug = cleanText(req.body?.slug, 40);
  const bot = installBot(req.serverRow.id, slug, req.user.id);
  res.status(201).json({ bot, ...buildServerPayload(req.serverRow.id, req.user.id) });
});

router.delete('/:id/bots/:botId', loadServer('MANAGE_BOTS'), (req, res) => {
  uninstallBot(req.serverRow.id, Number(req.params.botId), req.user.id);
  emitToServer(req.serverRow.id, { t: 'member_update' });
  res.json(buildServerPayload(req.serverRow.id, req.user.id));
});

router.post('/:id/bots/:botId/run', loadServer('MANAGE_BOTS'), (req, res) => {
  const bot = get('SELECT * FROM bots WHERE id = ?', [Number(req.params.botId)]);
  if (!bot) throw httpError(404, 'bot_not_found');
  const action = cleanText(req.body?.action, 40);
  const result = runBotCommand(req.serverRow.id, bot.slug, action, req.user.id);
  res.json(result);
});

/* ---------------------------------- search --------------------------------- */

router.get('/:id/search', loadServer(), (req, res) => {
  const query = cleanText(req.query.q, 80);
  if (query.length < 2) return res.json({ results: [] });
  const visible = all('SELECT id FROM channels WHERE server_id = ?', [req.serverRow.id])
    .filter((ch) => has(channelPermissions(req.serverRow.id, req.user.id, ch.id).channelPerms, 'VIEW_CHANNEL'))
    .map((ch) => ch.id);
  if (!visible.length) return res.json({ results: [] });
  const rows = all(
    `SELECT * FROM messages WHERE server_id = ? AND deleted = 0 AND content LIKE ?
     AND channel_id IN (${visible.map(() => '?').join(',')}) ORDER BY id DESC LIMIT 30`,
    [req.serverRow.id, `%${query}%`, ...visible]
  );
  res.json({
    results: rows.map((row) => {
      const channel = get('SELECT name FROM channels WHERE id = ?', [row.channel_id]);
      return { channelId: row.channel_id, channelName: channel ? channel.name : '', message: messagePayload(row, req.user.id) };
    }),
  });
});


/* --------------------------- ownership and extras -------------------------- */

router.post('/:id/transfer', loadServer(), (req, res) => {
  if (req.serverRow.owner_id !== req.user.id) {
    throw httpError(403, 'owner_only', 'Only the server owner can transfer ownership.');
  }
  const targetId = Number(req.body?.userId);
  if (!Number.isFinite(targetId) || targetId === req.user.id) {
    throw httpError(400, 'invalid_target', 'Choose another member to transfer ownership to.');
  }
  const member = get('SELECT * FROM server_members WHERE server_id = ? AND user_id = ?', [req.serverRow.id, targetId]);
  if (!member) throw httpError(404, 'member_not_found', 'That user is not a member of this server.');
  transaction(() => {
    run('UPDATE servers SET owner_id = ? WHERE id = ?', [targetId, req.serverRow.id]);
    writeAudit(req.serverRow.id, req.user.id, 'ownership_transfer', '', { to: targetId });
  });
  notifyUser(targetId, {
    kind: 'ownership',
    title: 'Server ownership transferred',
    body: `You now own ${req.serverRow.name}.`,
    serverId: req.serverRow.id,
  });
  emitToServer(req.serverRow.id, { t: 'server_update' });
  res.json(buildServerPayload(req.serverRow.id, req.user.id));
});

router.post('/:id/channels/:channelId/duplicate', loadServer('MANAGE_CHANNELS'), (req, res) => {
  const channel = get('SELECT * FROM channels WHERE id = ? AND server_id = ?', [Number(req.params.channelId), req.serverRow.id]);
  if (!channel) throw httpError(404, 'channel_not_found', 'Channel not found.');
  const pos = Number(
    get('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM channels WHERE server_id = ? AND category_id IS ?', [req.serverRow.id, channel.category_id]).p
  );
  const name = cleanText(`${channel.name}-copy`, 60);
  let newId = null;
  transaction(() => {
    const result = run(
      `INSERT INTO channels (server_id, category_id, name, type, position, topic, is_private, icon, description, slowmode, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [req.serverRow.id, channel.category_id, name, channel.type, pos, channel.topic, channel.is_private, channel.icon || '', channel.description || '', channel.slowmode || 0, Date.now()]
    );
    newId = result.lastId;
    for (const o of all('SELECT * FROM channel_overwrites WHERE channel_id = ?', [channel.id])) {
      run('INSERT INTO channel_overwrites (channel_id, target_type, target_id, allow, deny) VALUES (?,?,?,?,?)', [
        newId, o.target_type, o.target_id, o.allow, o.deny,
      ]);
    }
    writeAudit(req.serverRow.id, req.user.id, 'channel_duplicate', channel.name, {});
  });
  emitToServer(req.serverRow.id, { t: 'channel_update' });
  res.status(201).json({ channelId: newId, ...buildServerPayload(req.serverRow.id, req.user.id) });
});

/* ------------------------- category permission sets ------------------------ */

router.get('/:id/categories/:categoryId/overwrites', loadServer('MANAGE_CHANNELS'), (req, res) => {
  const category = get('SELECT * FROM categories WHERE id = ? AND server_id = ?', [Number(req.params.categoryId), req.serverRow.id]);
  if (!category) throw httpError(404, 'category_not_found');
  res.json({ overwrites: categoryOverwritePayload(category.id) });
});

router.put('/:id/categories/:categoryId/overwrites', loadServer('MANAGE_CHANNELS'), (req, res) => {
  const category = get('SELECT * FROM categories WHERE id = ? AND server_id = ?', [Number(req.params.categoryId), req.serverRow.id]);
  if (!category) throw httpError(404, 'category_not_found');
  applyOverwriteSet({ categoryId: category.id, serverId: req.serverRow.id, body: req.body, perms: req.perms });
  writeAudit(req.serverRow.id, req.user.id, 'category_overwrite', category.name, {});
  emitToServer(req.serverRow.id, { t: 'channel_update' });
  res.json({ overwrites: categoryOverwritePayload(category.id), ...buildServerPayload(req.serverRow.id, req.user.id) });
});

router.post('/:id/categories/:categoryId/sync', loadServer('MANAGE_CHANNELS'), (req, res) => {
  const category = get('SELECT * FROM categories WHERE id = ? AND server_id = ?', [Number(req.params.categoryId), req.serverRow.id]);
  if (!category) throw httpError(404, 'category_not_found');
  const children = all('SELECT id FROM channels WHERE server_id = ? AND category_id = ?', [req.serverRow.id, category.id]);
  const rows = all('SELECT * FROM category_overwrites WHERE category_id = ?', [category.id]);
  transaction(() => {
    for (const child of children) {
      run('DELETE FROM channel_overwrites WHERE channel_id = ?', [child.id]);
      for (const o of rows) {
        run('INSERT INTO channel_overwrites (channel_id, target_type, target_id, allow, deny) VALUES (?,?,?,?,?)', [
          child.id, o.target_type, o.target_id, o.allow, o.deny,
        ]);
      }
    }
    writeAudit(req.serverRow.id, req.user.id, 'category_sync', category.name, { channels: children.length });
  });
  emitToServer(req.serverRow.id, { t: 'channel_update' });
  res.json({ synced: children.length, ...buildServerPayload(req.serverRow.id, req.user.id) });
});

/* ---------------------------- invite usage view --------------------------- */

router.get('/:id/invites/history', loadServer('MANAGE_INVITES'), (req, res) => {
  const rows = all(
    `SELECT i.*, u.username AS creator_username, u.display_name AS creator_name
     FROM invites i LEFT JOIN users u ON u.id = i.created_by
     WHERE i.server_id = ? ORDER BY i.id DESC`,
    [req.serverRow.id]
  );
  res.json({
    invites: rows.map((row) => ({
      ...invitePayload(row),
      creator: row.creator_username ? { username: row.creator_username, displayName: row.creator_name } : null,
    })),
  });
});

export default router;
