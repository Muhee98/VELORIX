import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n.js';
import { get, post, patch, put, del, uploadFile } from '../api.js';
import { Modal, Icon, Avatar, Spinner, Empty, Switch, timeAgo } from '../components/ui.jsx';
import { CustomizationTab, IntegrationsTab, SecurityTab, BoostRewardsTab } from './ServerSettingsExtra.jsx';

const toBig = (v) => {
  try {
    return BigInt(typeof v === 'bigint' ? v : String(v ?? 0));
  } catch {
    return 0n;
  }
};
const hasBit = (mask, bit) => (toBig(mask) & toBig(bit)) !== 0n;

const GROUP_LABELS = {
  general: ['General', 'عام'],
  membership: ['Membership', 'العضوية'],
  members: ['Members', 'الأعضاء'],
  moderation: ['Moderation', 'الإشراف'],
  text: ['Text channels', 'القنوات النصية'],
  voice: ['Voice channels', 'القنوات الصوتية'],
  channels: ['Channels', 'القنوات'],
  messages: ['Messages', 'الرسائل'],
  bots: ['Bots & boosts', 'البوتات والتعزيزات'],
  other: ['Other', 'أخرى'],
};

function PermEditor({ value, meta, disabled, onChange, tx }) {
  const perms = meta?.permissions || [];
  const groups = useMemo(() => {
    const map = new Map();
    for (const p of perms) {
      const key = p.group || 'other';
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(p);
    }
    return [...map.entries()];
  }, [perms]);

  const toggle = (p) => {
    const mask = toBig(value);
    const bit = toBig(p.bit);
    const next = hasBit(mask, bit) ? mask & ~bit : mask | bit;
    onChange(String(next));
  };

  if (!perms.length) return <div className="tiny muted">{tx('Permission catalogue unavailable', 'قائمة الصلاحيات غير متوفرة')}</div>;

  return (
    <div className="stack" style={{ gap: 10 }}>
      {groups.map(([group, list]) => (
        <div className="perm-group" key={group}>
          <div className="perm-group-head">
            {GROUP_LABELS[group] ? tx(GROUP_LABELS[group][0], GROUP_LABELS[group][1]) : group}
          </div>
          <div className="perm-grid">
            {list.map((p) => {
              const on = hasBit(value, p.bit);
              const locked = p.key === 'ADMINISTRATOR' && disabled;
              return (
                <button
                  key={p.key}
                  type="button"
                  className={`perm-item${on ? ' on' : ''}`}
                  disabled={disabled || locked}
                  onClick={() => toggle(p)}
                >
                  <span className={`check${on ? ' on' : ''}`}>{on ? <Icon name="check" size={12} /> : null}</span>
                  <span className="label">{tx(p.en, p.ar)}</span>
                  <span className={`tri${on ? ' on' : ''}`} />
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

export default function ServerSettings({ server, meta, me, onClose, onRefresh, onServerGone, notify, initialTab = 'general' }) {
  const { t, lang } = useI18n();
  const tx = useCallback((en, ar) => (lang === 'ar' ? ar : en), [lang]);
  const srv = server?.server;
  const mine = server?.me || {};
  const [tab, setTab] = useState(initialTab || 'general');
  const [busy, setBusy] = useState(false);
  const [selectedRole, setSelectedRole] = useState(null);

  const run = async (fn, message, refresh = true) => {
    setBusy(true);
    try {
      const res = await fn();
      if (message) notify(message, 'ok');
      if (refresh) await onRefresh?.();
      return res;
    } catch (err) {
      notify(err.message, 'err');
      return null;
    } finally {
      setBusy(false);
    }
  };

  const tabs = [
    { id: 'general', label: tx('Overview', 'نظرة عامة'), icon: 'settings' },
    { id: 'roles', label: tx('Roles', 'الرتب'), icon: 'shield' },
    { id: 'channels', label: tx('Channels', 'القنوات'), icon: 'hash' },
    { id: 'invites', label: tx('Invites', 'الدعوات'), icon: 'mail' },
    { id: 'boosts', label: tx('Boosts', 'التعزيز'), icon: 'star' },
    { id: 'bots', label: tx('Bots', 'البوتات'), icon: 'bot' },
    { id: 'moderation', label: tx('Moderation', 'الإشراف'), icon: 'ban' },
    { id: 'customization', label: tx('Customization', 'التخصيص'), icon: 'image' },
    { id: 'integrations', label: tx('Integrations', 'التكاملات'), icon: 'link' },
    { id: 'security', label: tx('Security', 'الأمان'), icon: 'lock' },
    { id: 'boostRewards', label: tx('Boost rewards', 'مكافآت التعزيز'), icon: 'boost' },
    { id: 'audit', label: tx('Audit log', 'سجل التدقيق'), icon: 'list' },
  ];

  const canManage = !!mine.canManageServer;
  const canRoles = canManage || !!mine.canManageRoles;
  const visibleTabs = tabs.filter((item) => {
    if (item.id === 'boosts') return true;
    if (item.id === 'roles') return canRoles;
    return canManage;
  });

  useEffect(() => {
    if (!visibleTabs.some((item) => item.id === tab)) setTab(visibleTabs[0].id);
  }, [tab, visibleTabs]);

  return (
    <div className="settings-shell" role="dialog" aria-modal="true">
      <aside className="settings-nav">
        <div className="row" style={{ padding: '4px 6px 12px', gap: 10 }}>
          <Avatar url={srv?.iconUrl} name={srv?.name} size={34} square />
          <div className="grow">
            <div style={{ fontWeight: 700, fontSize: 13 }}>{srv?.name}</div>
            <div className="tiny muted">{tx('Server settings', 'إعدادات السيرفر')}</div>
          </div>
        </div>
        {visibleTabs.map((item) => (
          <button key={item.id} type="button" className={`rail-btn wide${tab === item.id ? ' on' : ''}`} onClick={() => setTab(item.id)}>
            <Icon name={item.icon} size={16} />
            <span className="grow" style={{ textAlign: 'start' }}>{item.label}</span>
          </button>
        ))}
        <div className="divider" />
        <button type="button" className="rail-btn wide" onClick={onClose}>
          <Icon name="x" size={16} />
          <span className="grow" style={{ textAlign: 'start' }}>{tx('Close', 'إغلاق')}</span>
        </button>
      </aside>

      <section className="settings-body scroll-y">
        {!srv ? <div className="center-pad"><Spinner /></div> : null}

        {srv && tab === 'general' ? <GeneralTab server={server} run={run} busy={busy} notify={notify} tx={tx} onServerGone={onServerGone} /> : null}
        {srv && tab === 'roles' ? (
          <RolesTab server={server} meta={meta} run={run} busy={busy} selectedRole={selectedRole} setSelectedRole={setSelectedRole} tx={tx} mine={mine} />
        ) : null}
        {srv && tab === 'channels' ? <ChannelsTab server={server} meta={meta} run={run} busy={busy} tx={tx} /> : null}
        {srv && tab === 'invites' ? <InvitesTab server={server} run={run} busy={busy} tx={tx} /> : null}
        {srv && tab === 'boosts' ? <BoostsTab server={server} run={run} busy={busy} tx={tx} /> : null}
        {srv && tab === 'bots' ? <BotsTab server={server} run={run} busy={busy} tx={tx} mine={mine} /> : null}
        {srv && tab === 'customization' ? <CustomizationTab server={server} notify={notify} onRefresh={onRefresh} /> : null}
        {srv && tab === 'integrations' ? <IntegrationsTab server={server} notify={notify} /> : null}
        {srv && tab === 'security' ? (
          <SecurityTab server={server} me={me} notify={notify} onRefresh={onRefresh} onServerGone={onServerGone} />
        ) : null}
        {srv && tab === 'boostRewards' ? <BoostRewardsTab server={server} notify={notify} onRefresh={onRefresh} /> : null}
        {srv && tab === 'moderation' ? <ModerationTab server={server} run={run} busy={busy} tx={tx} /> : null}
        {srv && tab === 'audit' ? <AuditTab serverId={srv.id} tx={tx} notify={notify} /> : null}
      </section>
    </div>
  );
}

/* -------------------------------- overview -------------------------------- */

function GeneralTab({ server, run, busy, notify, tx, onServerGone }) {
  const srv = server.server;
  const [name, setName] = useState(srv.name);
  const [description, setDescription] = useState(srv.description || '');
  const [iconFileId, setIconFileId] = useState(null);
  const [bannerFileId, setBannerFileId] = useState(null);
  const [iconPreview, setIconPreview] = useState(srv.iconUrl || '');
  const [bannerPreview, setBannerPreview] = useState(srv.bannerUrl || '');

  const pick = async (file, kind) => {
    if (!file) return;
    try {
      const res = await uploadFile(file, { scope: kind });
      const id = res.id ?? res.file?.id;
      const url = res.url ?? res.file?.url ?? URL.createObjectURL(file);
      if (kind === 'server-icon') {
        setIconFileId(id);
        setIconPreview(url);
      } else {
        setBannerFileId(id);
        setBannerPreview(url);
      }
      notify(tx('Image uploaded — save to apply', 'تم رفع الصورة — احفظ للتطبيق'), 'ok');
    } catch (err) {
      notify(err.message, 'err');
    }
  };

  return (
    <div className="stack">
      <div className="settings-title">{tx('Overview', 'نظرة عامة')}</div>

      <div className="panel" style={{ padding: 0, overflow: 'hidden' }}>
        <div style={{ height: 110, background: bannerPreview ? `center/cover url(${bannerPreview})` : 'linear-gradient(120deg, rgba(201,162,39,0.35), var(--panel-3))' }} />
        <div className="row" style={{ padding: 12, gap: 12, marginTop: -24, alignItems: 'flex-end' }}>
          <Avatar url={iconPreview} name={name} size={54} square />
          <div className="grow" />
          <label className="btn sm ghost" style={{ cursor: 'pointer' }}>
            <Icon name="image" size={14} />
            {tx('Icon', 'الأيقونة')}
            <input type="file" accept="image/*" hidden onChange={(e) => pick(e.target.files?.[0], 'server-icon')} />
          </label>
          <label className="btn sm ghost" style={{ cursor: 'pointer' }}>
            <Icon name="image" size={14} />
            {tx('Banner', 'الغلاف')}
            <input type="file" accept="image/*" hidden onChange={(e) => pick(e.target.files?.[0], 'server-banner')} />
          </label>
        </div>
      </div>

      <label className="field">
        <span>{tx('Server name', 'اسم السيرفر')}</span>
        <input className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="field">
        <span>{tx('Description', 'الوصف')}</span>
        <textarea className="input" rows={3} maxLength={300} value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>
      <button
        className="btn gold"
        type="button"
        disabled={busy || name.trim().length < 2}
        onClick={() =>
          run(
            () => patch(`/api/servers/${srv.id}`, { name: name.trim(), description, iconFileId, bannerFileId }),
            tx('Server updated', 'تم تحديث السيرفر')
          )
        }
      >
        <Icon name="check" size={16} />
        {tx('Save changes', 'حفظ التغييرات')}
      </button>

      <div className="divider" />

      <div className="row spread">
        <div>
          <div style={{ fontWeight: 600 }}>{tx('Leave server', 'مغادرة السيرفر')}</div>
          <div className="tiny muted">{tx('You can rejoin later with an invite.', 'يمكنك العودة لاحقاً عبر دعوة.')}</div>
        </div>
        <button
          className="btn danger"
          type="button"
          disabled={busy}
          onClick={async () => {
            const res = await run(() => post(`/api/servers/${srv.id}/leave`), tx('You left the server', 'لقد غادرت السيرفر'), false);
            if (res !== null) onServerGone?.();
          }}
        >
          <Icon name="logout" size={16} />
          {tx('Leave', 'مغادرة')}
        </button>
      </div>

      <div className="row spread">
        <div>
          <div style={{ fontWeight: 600 }}>{tx('Delete server', 'حذف السيرفر')}</div>
          <div className="tiny muted">{tx('Owner only. This cannot be undone.', 'للمالك فقط. لا يمكن التراجع.')}</div>
        </div>
        <button
          className="btn danger"
          type="button"
          disabled={busy}
          onClick={async () => {
            const res = await run(() => del(`/api/servers/${srv.id}`), tx('Server deleted', 'تم حذف السيرفر'), false);
            if (res !== null) onServerGone?.();
          }}
        >
          <Icon name="trash" size={16} />
          {tx('Delete', 'حذف')}
        </button>
      </div>
    </div>
  );
}

/* ---------------------------------- roles --------------------------------- */

function RolesTab({ server, meta, run, busy, selectedRole, setSelectedRole, tx, mine }) {
  const srv = server.server;
  const roles = server.roles || [];
  const [newRole, setNewRole] = useState('');
  const role = roles.find((r) => r.id === selectedRole) || null;
  const [draft, setDraft] = useState(null);

  useEffect(() => {
    if (role) setDraft({ name: role.name, color: role.color || '', permissions: role.permissions });
    else setDraft(null);
  }, [role?.id, role?.name, role?.color, role?.permissions]);

  const canEdit = !!mine.canManageRoles;

  return (
    <div className="stack">
      <div className="settings-title">{tx('Roles', 'الرتب')}</div>
      <div className="create-inline" style={{ padding: 0 }}>
        <input className="input grow" value={newRole} onChange={(e) => setNewRole(e.target.value)} placeholder={tx('New role name', 'اسم الرتبة الجديدة')} />
        <button
          className="btn gold"
          type="button"
          disabled={busy || !canEdit || newRole.trim().length < 2}
          onClick={async () => {
            const res = await run(() => post(`/api/servers/${srv.id}/roles`, { name: newRole.trim(), color: '#c9a227', permissions: '0' }), tx('Role created', 'تم إنشاء الرتبة'));
            setNewRole('');
            if (res?.roleId) setSelectedRole(res.roleId);
          }}
        >
          <Icon name="plus" size={16} />
          {tx('Create', 'إنشاء')}
        </button>
      </div>

      <div className="role-layout">
        <div className="role-list">
          {roles.map((r) => (
            <button key={r.id} type="button" className={`role-item${r.id === selectedRole ? ' on' : ''}`} onClick={() => setSelectedRole(r.id)}>
              <span className="swatch" style={{ background: r.color || 'var(--panel-3)' }} />
              <span className="grow" style={{ textAlign: 'start' }}>
                <span style={{ display: 'block', fontSize: 12.5, fontWeight: 600 }}>{r.name}</span>
                <span className="tiny muted">{r.memberCount} {tx('members', 'عضو')}</span>
              </span>
              {r.isBooster ? <Icon name="star" size={13} /> : null}
            </button>
          ))}
        </div>

        <div className="grow stack">
          {!role ? (
            <Empty icon="shield" title={tx('Select a role', 'اختر رتبة')} body={tx('Pick a role to edit its permissions.', 'اختر رتبة لتعديل صلاحياتها.')} />
          ) : !draft ? null : (
            <>
              <div className="row" style={{ gap: 8 }}>
                <input className="input grow" value={draft.name} maxLength={40} disabled={!canEdit || role.isEveryone} onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))} />
                <input
                  type="color"
                  className="role-color"
                  value={draft.color || '#c9a227'}
                  disabled={!canEdit}
                  onChange={(e) => setDraft((d) => ({ ...d, color: e.target.value }))}
                  aria-label={tx('Role colour', 'لون الرتبة')}
                />
              </div>

              <PermEditor
                value={draft.permissions}
                meta={meta}
                disabled={!canEdit}
                tx={tx}
                onChange={(permissions) => setDraft((d) => ({ ...d, permissions }))}
              />

              <div className="row" style={{ gap: 8 }}>
                <button
                  className="btn gold grow"
                  type="button"
                  disabled={busy || !canEdit}
                  onClick={() =>
                    run(
                      () =>
                        patch(`/api/servers/${srv.id}/roles/${role.id}`, {
                          name: draft.name.trim(),
                          color: draft.color || null,
                          permissions: draft.permissions,
                        }),
                      tx('Role saved', 'تم حفظ الرتبة')
                    )
                  }
                >
                  <Icon name="check" size={16} />
                  {tx('Save role', 'حفظ الرتبة')}
                </button>
                <button
                  className="btn danger"
                  type="button"
                  disabled={busy || !canEdit || role.isEveryone || role.isBooster}
                  onClick={async () => {
                    const res = await run(() => del(`/api/servers/${srv.id}/roles/${role.id}`), tx('Role deleted', 'تم حذف الرتبة'));
                    if (res !== null) setSelectedRole(null);
                  }}
                >
                  <Icon name="trash" size={16} />
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/* --------------------------------- channels -------------------------------- */

function ChannelsTab({ server, meta, run, busy, tx }) {
  const srv = server.server;
  const [categoryName, setCategoryName] = useState('');
  const [channelName, setChannelName] = useState('');
  const [channelType, setChannelType] = useState('text');
  const [channelCategory, setChannelCategory] = useState('');
  const [editing, setEditing] = useState(null);
  const categories = server.categories || [];
  const channels = server.channels || [];
  const canManage = !!server.me?.canManageChannels || !!server.me?.canManageRoles;

  const byCategory = (catId) => channels.filter((c) => (c.categoryId ?? null) === catId);

  const createChannel = async () => {
    if (channelName.trim().length < 1) return;
    await run(
      () => post(`/api/servers/${srv.id}/channels`, { name: channelName.trim(), type: channelType, categoryId: channelCategory ? Number(channelCategory) : null }),
      tx('Channel created', 'تم إنشاء القناة')
    );
    setChannelName('');
  };

  return (
    <div className="stack">
      <div className="settings-title">{tx('Channels & categories', 'القنوات والأقسام')}</div>

      <div className="panel">
        <div className="section-title">{tx('Create category', 'إنشاء قسم')}</div>
        <div className="create-inline" style={{ padding: 0 }}>
          <input className="input grow" value={categoryName} onChange={(e) => setCategoryName(e.target.value)} placeholder={tx('Category name', 'اسم القسم')} />
          <button
            className="btn ghost"
            type="button"
            disabled={busy || !canManage || categoryName.trim().length < 1}
            onClick={async () => {
              await run(() => post(`/api/servers/${srv.id}/categories`, { name: categoryName.trim() }), tx('Category created', 'تم إنشاء القسم'));
              setCategoryName('');
            }}
          >
            <Icon name="plus" size={16} />
            {tx('Add', 'إضافة')}
          </button>
        </div>
      </div>

      <div className="panel">
        <div className="section-title">{tx('Create channel', 'إنشاء قناة')}</div>
        <div className="grid-2">
          <label className="field">
            <span>{tx('Name', 'الاسم')}</span>
            <input className="input" value={channelName} onChange={(e) => setChannelName(e.target.value)} placeholder="general" />
          </label>
          <label className="field">
            <span>{tx('Type', 'النوع')}</span>
            <select className="input" value={channelType} onChange={(e) => setChannelType(e.target.value)}>
              <option value="text">{tx('Text', 'نصية')}</option>
              <option value="voice">{tx('Voice', 'صوتية')}</option>
            </select>
          </label>
        </div>
        <label className="field" style={{ marginTop: 8 }}>
          <span>{tx('Category', 'القسم')}</span>
          <select className="input" value={channelCategory} onChange={(e) => setChannelCategory(e.target.value)}>
            <option value="">{tx('No category', 'بدون قسم')}</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </label>
        <button className="btn gold full" type="button" disabled={busy || !canManage || !channelName.trim()} onClick={createChannel} style={{ marginTop: 8 }}>
          <Icon name="plus" size={16} />
          {tx('Create channel', 'إنشاء القناة')}
        </button>
      </div>

      {[{ id: null, name: tx('No category', 'بدون قسم') }, ...categories].map((cat) => {
        const list = byCategory(cat.id);
        return (
          <div className="panel" key={cat.id ?? 'none'}>
            <div className="row spread">
              <div className="section-title" style={{ margin: 0 }}>{cat.name}</div>
              {cat.id ? (
                <button
                  className="btn sm ghost"
                  type="button"
                  disabled={busy || !canManage}
                  onClick={() => run(() => del(`/api/servers/${srv.id}/categories/${cat.id}`), tx('Category deleted', 'تم حذف القسم'))}
                >
                  <Icon name="trash" size={13} />
                </button>
              ) : null}
            </div>
            {list.length === 0 ? (
              <div className="tiny muted" style={{ marginTop: 6 }}>{tx('Empty', 'فارغ')}</div>
            ) : (
              <div className="stack" style={{ gap: 6, marginTop: 8 }}>
                {list.map((ch) => (
                  <div key={ch.id} className="list-item" style={{ alignItems: 'flex-start' }}>
                    <Icon name={ch.type === 'voice' ? 'volume' : ch.isPrivate ? 'lock' : 'hash'} size={15} />
                    <div className="grow">
                      <input
                        className="input flat"
                        value={editing?.id === ch.id ? editing.name : ch.name}
                        disabled={!canManage}
                        onChange={(e) => setEditing({ id: ch.id, name: e.target.value })}
                        onBlur={() => {
                          if (editing?.id === ch.id && editing.name.trim() && editing.name !== ch.name) {
                            run(() => patch(`/api/servers/${srv.id}/channels/${ch.id}`, { name: editing.name.trim() }), tx('Channel renamed', 'تمت إعادة تسمية القناة'));
                          }
                          setEditing(null);
                        }}
                      />
                      <div className="tiny muted">
                        {ch.type === 'voice' ? tx('Voice', 'صوتية') : tx('Text', 'نصية')}
                        {ch.isPrivate ? ` · ${tx('Private', 'خاصة')}` : ''}
                      </div>
                    </div>
                    <button className="btn sm ghost" type="button" disabled={busy || !canManage} onClick={() => setEditing({ id: ch.id, name: ch.name })}>
                      <Icon name="edit" size={13} />
                    </button>
                    <button
                      className="btn sm ghost"
                      type="button"
                      disabled={busy || !canManage}
                      onClick={() => run(() => del(`/api/servers/${srv.id}/channels/${ch.id}`), tx('Channel deleted', 'تم حذف القناة'))}
                    >
                      <Icon name="trash" size={13} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}

      <div className="panel">
        <div className="section-title">{tx('Per-channel permissions', 'صلاحيات كل قناة')}</div>
        <div className="tiny muted" style={{ marginBottom: 8 }}>
          {tx('Pick a channel to allow or deny roles individually.', 'اختر قناة للسماح أو المنع لكل رتبة على حدة.')}
        </div>
        <ChannelOverwrites server={server} meta={meta} run={run} busy={busy} tx={tx} canManage={canManage} />
      </div>
    </div>
  );
}

function ChannelOverwrites({ server, meta, run, busy, tx, canManage }) {
  const srv = server.server;
  const channels = (server.channels || []).filter((c) => c.type === 'text');
  const roles = server.roles || [];
  const [channelId, setChannelId] = useState('');
  const channel = channels.find((c) => c.id === Number(channelId)) || null;
  const perms = meta?.permissions || [];
  const viewBit = perms.find((p) => p.key === 'VIEW_CHANNEL')?.bit ?? 0;
  const sendBit = perms.find((p) => p.key === 'SEND_MESSAGES')?.bit ?? 0;

  const overwrites = channel?.overwrites || [];
  const forRole = (roleId) => overwrites.find((o) => o.targetType === 'role' && o.targetId === roleId);

  const setOverwrite = async (roleId, next) => {
    const keep = overwrites.filter((o) => !(o.targetType === 'role' && o.targetId === roleId));
    const rows = [...keep, { targetType: 'role', targetId: roleId, allow: String(next.allow), deny: String(next.deny) }];
    await run(
      () =>
        put(`/api/servers/${srv.id}/channels/${channel.id}/overwrites`, {
          overwrites: rows.map((o) => ({ targetType: o.targetType, targetId: o.targetId, allow: o.allow, deny: o.deny })),
          isPrivate: rows.some((o) => hasBit(o.allow, viewBit)) || !!channel.isPrivate,
        }),
      tx('Channel permissions saved', 'تم حفظ صلاحيات القناة')
    );
  };

  const toggle = (roleId, kind) => {
    const current = forRole(roleId) || { allow: '0', deny: '0' };
    const bit = toBig(kind === 'view' ? viewBit : sendBit);
    let allow = toBig(current.allow);
    let deny = toBig(current.deny);
    const isAllowed = (allow & bit) !== 0n;
    const isDenied = (deny & bit) !== 0n;
    if (!isAllowed && !isDenied) allow |= bit;
    else if (isAllowed) {
      allow &= ~bit;
      deny |= bit;
    } else deny &= ~bit;
    setOverwrite(roleId, { allow, deny });
  };

  return (
    <div className="stack">
      <select className="input" value={channelId} onChange={(e) => setChannelId(e.target.value)}>
        <option value="">{tx('Select channel', 'اختر القناة')}</option>
        {channels.map((c) => (
          <option key={c.id} value={c.id}>#{c.name}</option>
        ))}
      </select>
      {channel ? (
        <div className="stack" style={{ gap: 6 }}>
          {roles.map((r) => {
            const ow = forRole(r.id);
            const allow = toBig(ow?.allow);
            const deny = toBig(ow?.deny);
            const state = (bit) => ((allow & toBig(bit)) !== 0n ? 'allow' : (deny & toBig(bit)) !== 0n ? 'deny' : 'inherit');
            return (
              <div className="overwrite-row" key={r.id}>
                <span className="swatch" style={{ background: r.color || 'var(--panel-3)' }} />
                <span className="grow" style={{ fontSize: 12.5 }}>{r.name}</span>
                {[
                  { key: 'view', label: tx('View', 'عرض'), bit: viewBit },
                  { key: 'send', label: tx('Send', 'إرسال'), bit: sendBit },
                ].map((k) => (
                  <button
                    key={k.key}
                    type="button"
                    className={`chip ${state(k.bit)}`}
                    disabled={busy || !canManage}
                    onClick={() => toggle(r.id, k.key)}
                  >
                    {k.label}: {state(k.bit) === 'allow' ? tx('allow', 'سماح') : state(k.bit) === 'deny' ? tx('deny', 'منع') : tx('inherit', 'وراثة')}
                  </button>
                ))}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

/* --------------------------------- invites -------------------------------- */

function InvitesTab({ server, run, busy, tx }) {
  const srv = server.server;
  const [maxUses, setMaxUses] = useState('');
  const [hours, setHours] = useState('');
  const [copied, setCopied] = useState('');
  const invites = server.invites || [];

  const copy = async (url) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(url);
      setTimeout(() => setCopied(''), 1500);
    } catch {
      setCopied('');
    }
  };

  return (
    <div className="stack">
      <div className="settings-title">{tx('Invitations', 'الدعوات')}</div>
      <div className="panel">
        <div className="grid-2">
          <label className="field">
            <span>{tx('Max uses (0 = unlimited)', 'أقصى استخدام (0 = غير محدود)')}</span>
            <input className="input" value={maxUses} inputMode="numeric" onChange={(e) => setMaxUses(e.target.value.replace(/[^\d]/g, ''))} />
          </label>
          <label className="field">
            <span>{tx('Expires in hours (0 = never)', 'ينتهي بعد ساعات (0 = أبداً)')}</span>
            <input className="input" value={hours} inputMode="numeric" onChange={(e) => setHours(e.target.value.replace(/[^\d]/g, ''))} />
          </label>
        </div>
        <button
          className="btn gold full"
          type="button"
          disabled={busy || !server.me?.canManageInvites}
          style={{ marginTop: 8 }}
          onClick={() =>
            run(
              () => post(`/api/servers/${srv.id}/invites`, { maxUses: Number(maxUses) || 0, expiresInHours: Number(hours) || 0 }),
              tx('Invite created', 'تم إنشاء الدعوة')
            )
          }
        >
          <Icon name="plus" size={16} />
          {tx('Create invite link', 'إنشاء رابط دعوة')}
        </button>
      </div>

      <div className="stack" style={{ gap: 6 }}>
        {invites.length === 0 ? (
          <Empty icon="mail" title={tx('No invites yet', 'لا توجد دعوات')} body={tx('Create a link to invite people.', 'أنشئ رابطاً لدعوة الآخرين.')} />
        ) : (
          invites.map((inv) => {
            const full = `${window.location.origin}${inv.path || `/invite/${inv.code}`}`;
            return (
              <div className="invite-row" key={inv.id}>
                <Icon name="link" size={15} />
                <div className="grow">
                  <div className="mono" style={{ fontSize: 12.5 }}>{inv.code}</div>
                  <div className="tiny muted">
                    {inv.uses}{inv.maxUses ? `/${inv.maxUses}` : ''} {tx('uses', 'استخدام')}
                    {inv.expiresAt ? ` · ${tx('expires', 'ينتهي')} ${timeAgo(inv.expiresAt, 'en')}` : ''}
                  </div>
                </div>
                <button className="btn sm ghost" type="button" onClick={() => copy(full)}>
                  <Icon name={copied === full ? 'check' : 'copy'} size={13} />
                  {copied === full ? tx('Copied', 'تم النسخ') : tx('Copy', 'نسخ')}
                </button>
                <button
                  className="btn sm ghost"
                  type="button"
                  disabled={busy || !server.me?.canManageInvites}
                  onClick={() => run(() => del(`/api/servers/${srv.id}/invites/${inv.id}`), tx('Invite revoked', 'تم إلغاء الدعوة'))}
                >
                  <Icon name="trash" size={13} />
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

/* ---------------------------------- boosts -------------------------------- */

function BoostsTab({ server, run, busy, tx }) {
  const srv = server.server;
  const boosts = server.boosts || { count: 0, level: 0, boosters: [], meBoosting: false };
  const tiers = [
    { level: 0, at: 0, perks: tx('Standard audio and upload limits', 'حدود الصوت والرفع القياسية') },
    { level: 1, at: 2, perks: tx('Better audio quality, animated icon', 'جودة صوت أفضل وأيقونة متحركة') },
    { level: 2, at: 7, perks: tx('1080p streaming, bigger uploads', 'بث 1080p ورفع أكبر') },
    { level: 3, at: 14, perks: tx('Maximum quality and perks', 'أقصى جودة ومزايا') },
  ];
  const next = tiers.find((tier) => tier.level === (boosts.level || 0) + 1);

  return (
    <div className="stack">
      <div className="settings-title">{tx('Server boosts', 'تعزيز السيرفر')}</div>
      <div className="boost-hero">
        <div className="row" style={{ gap: 10 }}>
          <span className="badge-gold"><Icon name="star" size={14} /> {tx(`Level ${boosts.level}`, `المستوى ${boosts.level}`)}</span>
          <span className="tiny muted">{tx(`${boosts.count} boosts`, `${boosts.count} تعزيز`)}</span>
        </div>
        <div className="boost-meter">
          {[1, 2, 3].map((lv) => (
            <span key={lv} className={`boost-pip${boosts.level >= lv ? ' on' : ''}`} />
          ))}
        </div>
        <div className="tiny muted">
          {next ? tx(`${Math.max(0, next.at - boosts.count)} more boosts to level ${next.level}`, `${Math.max(0, next.at - boosts.count)} تعزيز آخر للمستوى ${next.level}`) : tx('Maximum level reached', 'تم الوصول لأعلى مستوى')}
        </div>
        <button
          className={`btn ${boosts.meBoosting ? 'ghost' : 'gold'} full`}
          type="button"
          disabled={busy || !server.me?.canManageBoosts}
          style={{ marginTop: 10 }}
          onClick={() =>
            run(
              () => (boosts.meBoosting ? del(`/api/servers/${srv.id}/boost`) : post(`/api/servers/${srv.id}/boost`)),
              boosts.meBoosting ? tx('Boost removed', 'تم إلغاء التعزيز') : tx('Server boosted!', 'تم تعزيز السيرفر!')
            )
          }
        >
          <Icon name="star" size={16} />
          {boosts.meBoosting ? tx('Remove my boost', 'إلغاء تعزيزي') : tx('Boost this server', 'عزّز هذا السيرفر')}
        </button>
      </div>

      <div className="panel">
        <div className="section-title">{tx('Level perks', 'مزايا المستويات')}</div>
        <div className="stack" style={{ gap: 6 }}>
          {tiers.map((tier) => (
            <div className={`boost-level${boosts.level >= tier.level ? ' on' : ''}`} key={tier.level}>
              <span className="badge-gold">L{tier.level}</span>
              <div className="grow">
                <div style={{ fontSize: 12.5 }}>{tier.perks}</div>
                <div className="tiny muted">{tier.at ? tx(`${tier.at}+ boosts`, `${tier.at}+ تعزيز`) : tx('Default', 'افتراضي')}</div>
              </div>
              {boosts.level >= tier.level ? <Icon name="check" size={14} /> : null}
            </div>
          ))}
        </div>
      </div>

      <div className="panel">
        <div className="section-title">{tx('Boosters', 'المعززون')}</div>
        {boosts.boosters.length === 0 ? (
          <div className="tiny muted">{tx('No boosters yet.', 'لا يوجد معززون بعد.')}</div>
        ) : (
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {boosts.boosters.map((b) => (
              <span className="pill gold" key={b.userId}>
                <Icon name="star" size={12} /> {b.displayName}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* ----------------------------------- bots --------------------------------- */

function BotsTab({ server, run, busy, tx, mine }) {
  const srv = server.server;
  const [filter, setFilter] = useState('all');
  const bots = server.bots || [];
  const categories = ['all', ...new Set(bots.map((b) => b.category).filter(Boolean))];
  const shown = filter === 'all' ? bots : bots.filter((b) => b.category === filter);

  return (
    <div className="stack">
      <div className="settings-title">{tx('Bot marketplace', 'متجر البوتات')}</div>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        {categories.map((c) => (
          <button key={c} type="button" className={`chip${filter === c ? ' on' : ''}`} onClick={() => setFilter(c)}>
            {c === 'all' ? tx('All', 'الكل') : c}
          </button>
        ))}
      </div>

      <div className="stack" style={{ gap: 8 }}>
        {shown.map((bot) => (
          <div className="bot-card" key={bot.id}>
            <div className="bot-icon" style={{ background: 'var(--panel-3)' }}>
              <Icon name={bot.icon === 'shield' ? 'shield' : 'bot'} size={18} />
            </div>
            <div className="grow">
              <div className="row" style={{ gap: 6 }}>
                <span style={{ fontWeight: 700, fontSize: 13 }}>{bot.name}</span>
                {bot.installed ? <span className="pill gold">{tx('Installed', 'مثبت')}</span> : null}
              </div>
              <div className="tiny muted" style={{ marginTop: 2 }}>{bot.description}</div>
              {bot.features?.length ? (
                <div className="row" style={{ gap: 4, flexWrap: 'wrap', marginTop: 6 }}>
                  {bot.features.slice(0, 4).map((f) => (
                    <span className="pill" key={f}>{f}</span>
                  ))}
                </div>
              ) : null}
            </div>
            <button
              className={`btn sm ${bot.installed ? 'ghost' : 'gold'}`}
              type="button"
              disabled={busy || !mine.canManageBots}
              onClick={() =>
                run(
                  () => (bot.installed ? del(`/api/servers/${srv.id}/bots/${bot.installId}`) : post(`/api/servers/${srv.id}/bots`, { slug: bot.slug })),
                  bot.installed ? tx('Bot removed', 'تم إزالة البوت') : tx('Bot installed', 'تم تثبيت البوت')
                )
              }
            >
              <Icon name={bot.installed ? 'x' : 'plus'} size={13} />
              {bot.installed ? tx('Remove', 'إزالة') : tx('Install', 'تثبيت')}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

/* -------------------------------- moderation ------------------------------ */

function ModerationTab({ server, run, busy, tx }) {
  const srv = server.server;
  const bans = server.bans || [];
  return (
    <div className="stack">
      <div className="settings-title">{tx('Moderation', 'الإشراف')}</div>
      <div className="panel">
        <div className="section-title">{tx(`Banned users (${bans.length})`, `المحظورون (${bans.length})`)}</div>
        {bans.length === 0 ? (
          <div className="tiny muted">{tx('No banned users.', 'لا يوجد محظورون.')}</div>
        ) : (
          <div className="stack" style={{ gap: 6 }}>
            {bans.map((b) => (
              <div className="list-item" key={b.userId}>
                <Avatar name={b.displayName} size={28} />
                <div className="grow">
                  <div style={{ fontSize: 12.5, fontWeight: 600 }}>{b.displayName}</div>
                  <div className="tiny muted">@{b.username}{b.reason ? ` · ${b.reason}` : ''}</div>
                </div>
                <button
                  className="btn sm ghost"
                  type="button"
                  disabled={busy || !server.me?.canBan}
                  onClick={() => run(() => del(`/api/servers/${srv.id}/bans/${b.userId}`), tx('Ban lifted', 'تم رفع الحظر'))}
                >
                  <Icon name="check" size={13} />
                  {tx('Unban', 'رفع الحظر')}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="panel">
        <div className="section-title">{tx('Members', 'الأعضاء')}</div>
        <div className="stack" style={{ gap: 6 }}>
          {(server.members || []).slice(0, 60).map((m) => (
            <div className="list-item" key={m.id}>
              <Avatar user={m} size={28} />
              <div className="grow">
                <div style={{ fontSize: 12.5, fontWeight: 600 }}>{m.displayName}</div>
                <div className="tiny muted">@{m.username}{m.timeoutUntil > Date.now() ? ` · ${tx('timed out', 'مكتوم')}` : ''}</div>
              </div>
              {m.id !== srv.ownerId ? (
                <button
                  className="btn sm ghost"
                  type="button"
                  disabled={busy || !server.me?.canKick}
                  onClick={() => run(() => post(`/api/servers/${srv.id}/members/${m.id}/kick`), tx('Member kicked', 'تم طرد العضو'))}
                >
                  <Icon name="logout" size={13} />
                </button>
              ) : (
                <span className="pill gold">{tx('Owner', 'المالك')}</span>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/* --------------------------------- audit ---------------------------------- */

function AuditTab({ serverId, tx, notify }) {
  const [entries, setEntries] = useState(null);

  useEffect(() => {
    let alive = true;
    get(`/api/servers/${serverId}/audit?limit=100`)
      .then((res) => {
        if (alive) setEntries(res.entries || res.audit || []);
      })
      .catch((err) => {
        if (alive) {
          setEntries([]);
          notify(err.message, 'err');
        }
      });
    return () => {
      alive = false;
    };
  }, [serverId, notify]);

  if (!entries) return <div className="center-pad"><Spinner /></div>;
  if (entries.length === 0) return <Empty icon="list" title={tx('Audit log is empty', 'سجل التدقيق فارغ')} body={tx('Actions will appear here.', 'ستظهر الإجراءات هنا.')} />;

  return (
    <div className="stack">
      <div className="settings-title">{tx('Audit log', 'سجل التدقيق')}</div>
      {entries.map((e) => (
        <div className="audit-row" key={e.id}>
          <Icon name="list" size={14} />
          <div className="grow">
            <div style={{ fontSize: 12.5 }}>
              <strong>{e.actorName || e.actorUsername || tx('Someone', 'شخص')}</strong> · {e.action}
              {e.target ? ` · ${e.target}` : ''}
            </div>
            <div className="tiny muted">{new Date(e.createdAt).toLocaleString()}</div>
          </div>
        </div>
      ))}
    </div>
  );
}
