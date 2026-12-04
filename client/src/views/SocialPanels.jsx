import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n.js';
import { get, post, patch, del, uploadFile } from '../api.js';
import { Modal, Icon, Avatar, Switch, Spinner, Empty, timeAgo, clockTime } from '../components/ui.jsx';
import './social.css';

function useTx() {
  const { t, lang } = useI18n();
  const tx = useCallback((en, ar) => (lang === 'ar' ? ar : en), [lang]);
  return { t, lang, tx };
}

const STATUS_OPTIONS = ['online', 'idle', 'dnd', 'offline'];

function StatusDot({ status }) {
  return <i className={`status-dot ${status || 'online'}`} title={status || 'online'} />;
}

/* --------------------------- direct messages ------------------------------- */

export function DmPanel({ me, onClose, notify, initialDmId = null }) {
  const { tx } = useTx();
  const [dms, setDms] = useState([]);
  const [activeId, setActiveId] = useState(initialDmId);
  const [thread, setThread] = useState(null);
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState(false);
  const [people, setPeople] = useState([]);
  const [groupName, setGroupName] = useState('');
  const [selected, setSelected] = useState([]);
  const bottomRef = useRef(null);

  const loadDms = useCallback(async () => {
    try {
      const data = await get('/api/social/dms');
      setDms(data.dms || []);
      if (!activeId && data.dms?.length) setActiveId(data.dms[0].id);
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setLoading(false);
    }
  }, [activeId, notify]);

  useEffect(() => {
    loadDms();
  }, [loadDms]);

  const loadThread = useCallback(
    async (id) => {
      if (!id) return;
      try {
        const data = await get(`/api/social/dms/${id}/messages`);
        setThread(data);
        await post(`/api/social/dms/${id}/read`, {}).catch(() => {});
      } catch (err) {
        notify(err.message, 'err');
      }
    },
    [notify]
  );

  useEffect(() => {
    if (activeId) loadThread(activeId);
  }, [activeId, loadThread]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [thread?.messages?.length]);

  const send = async () => {
    const content = draft.trim();
    if (!content || !activeId) return;
    setBusy(true);
    try {
      await post(`/api/social/dms/${activeId}/messages`, { content });
      setDraft('');
      await loadThread(activeId);
      await loadDms();
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const removeMessage = async (mid) => {
    try {
      await del(`/api/social/dms/${activeId}/messages/${mid}`);
      await loadThread(activeId);
    } catch (err) {
      notify(err.message, 'err');
    }
  };

  const openPicker = async () => {
    setPicker(true);
    try {
      const data = await get('/api/users?q=');
      setPeople(data.users || []);
    } catch (err) {
      notify(err.message, 'err');
    }
  };

  const startConversation = async () => {
    if (!selected.length) return;
    setBusy(true);
    try {
      const body = selected.length === 1 ? { userId: selected[0] } : { userIds: selected, name: groupName };
      const data = await post('/api/social/dms', body);
      setPicker(false);
      setSelected([]);
      setGroupName('');
      await loadDms();
      if (data.dm?.id) setActiveId(data.dm.id);
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const titleFor = (dm) =>
    dm.kind === 'group'
      ? dm.name || tx('Group chat', 'محادثة جماعية')
      : dm.members.filter((m) => m.id !== me?.id).map((m) => m.displayName || m.username).join(', ') || 'Direct';

  return (
    <Modal
      title={tx('Direct messages', 'الرسائل المباشرة')}
      subtitle={tx('Private conversations and group chats', 'محادثات خاصة وجماعية')}
      onClose={onClose}
      wide
      headExtra={
        <button type="button" className="btn gold sm" onClick={openPicker}>
          <Icon name="plus" size={14} />
          {tx('New', 'جديد')}
        </button>
      }
    >
      {picker ? (
        <div className="dm-picker">
          <div className="row between">
            <b>{tx('Start a conversation', 'ابدأ محادثة')}</b>
            <button type="button" className="btn ghost sm" onClick={() => setPicker(false)}>
              {tx('Cancel', 'إلغاء')}
            </button>
          </div>
          <div className="dm-people">
            {people.map((person) => {
              const on = selected.includes(person.id);
              return (
                <button
                  key={person.id}
                  type="button"
                  className={`dm-person ${on ? 'on' : ''}`}
                  onClick={() =>
                    setSelected((prev) => (on ? prev.filter((id) => id !== person.id) : [...prev, person.id]))
                  }
                >
                  <Avatar user={person} size={30} />
                  <span className="grow">
                    <b>{person.displayName || person.username}</b>
                    <small>@{person.username}</small>
                  </span>
                  {on ? <Icon name="check" size={16} /> : null}
                </button>
              );
            })}
            {!people.length ? <p className="hint pad">{tx('No other users yet.', 'لا يوجد مستخدمون آخرون بعد.')}</p> : null}
          </div>
          {selected.length > 1 ? (
            <input
              className="input sm"
              placeholder={tx('Group name', 'اسم المجموعة')}
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
            />
          ) : null}
          <button type="button" className="btn gold full" disabled={!selected.length || busy} onClick={startConversation}>
            {busy ? <Spinner /> : <Icon name="send" size={15} />}
            {tx('Open conversation', 'فتح المحادثة')}
          </button>
        </div>
      ) : (
        <div className="dm-layout">
          <div className="dm-list">
            {loading ? <Spinner /> : null}
            {!loading && !dms.length ? (
              <p className="hint pad">{tx('No conversations yet.', 'لا توجد محادثات بعد.')}</p>
            ) : null}
            {dms.map((dm) => (
              <button
                key={dm.id}
                type="button"
                className={`dm-row ${dm.id === activeId ? 'active' : ''}`}
                onClick={() => setActiveId(dm.id)}
              >
                <Avatar
                  user={dm.kind === 'group' ? null : dm.members.find((m) => m.id !== me?.id)}
                  name={titleFor(dm)}
                  url={dm.iconUrl}
                  size={32}
                />
                <span className="grow">
                  <b>{titleFor(dm)}</b>
                  <small>{dm.lastMessage?.content?.slice(0, 38) || tx('No messages yet', 'لا رسائل بعد')}</small>
                </span>
                {dm.unread ? <span className="pill gold">{dm.unread}</span> : null}
              </button>
            ))}
          </div>

          <div className="dm-thread">
            {!thread ? (
              <Empty icon="send" title={tx('Pick a conversation', 'اختر محادثة')} body={tx('Your private messages appear here.', 'تظهر رسائلك الخاصة هنا.')} />
            ) : (
              <>
                <div className="dm-thread-head">
                  <b>{titleFor(thread.dm)}</b>
                  <span className="tiny muted">{thread.dm.members.length} {tx('members', 'أعضاء')}</span>
                </div>
                <div className="dm-messages">
                  {(thread.messages || []).map((msg) => {
                    const mine = msg.author?.id === me?.id;
                    return (
                      <div key={msg.id} className={`dm-msg ${mine ? 'mine' : ''}`}>
                        <Avatar user={msg.author} size={26} />
                        <div className="dm-bubble">
                          <div className="dm-meta">
                            <b>{msg.author?.displayName || msg.author?.username}</b>
                            <span className="tiny muted">{clockTime(msg.createdAt)}</span>
                            {mine ? (
                              <button type="button" className="icon-btn tiny" onClick={() => removeMessage(msg.id)} title={tx('Delete', 'حذف')}>
                                <Icon name="trash" size={12} />
                              </button>
                            ) : null}
                          </div>
                          <div className="dm-text">{msg.content}</div>
                          {msg.attachment ? (
                            <a className="dm-attach" href={msg.attachment.url} target="_blank" rel="noreferrer">
                              <Icon name="paperclip" size={13} />
                              {msg.attachment.name}
                            </a>
                          ) : null}
                          {msg.editedAt ? <span className="tiny muted">{tx('edited', 'معدّل')}</span> : null}
                        </div>
                      </div>
                    );
                  })}
                  <div ref={bottomRef} />
                </div>
                <div className="dm-compose">
                  <input
                    className="input sm"
                    placeholder={tx('Write a message…', 'اكتب رسالة…')}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') send();
                    }}
                  />
                  <button type="button" className="btn gold sm" disabled={busy || !draft.trim()} onClick={send}>
                    <Icon name="send" size={15} />
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

/* -------------------------------- discovery -------------------------------- */

export function DiscoverPanel({ onClose, notify, onJoined }) {
  const { tx } = useTx();
  const [query, setQuery] = useState('');
  const [servers, setServers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await get(`/api/social/discover${query.trim() ? `?q=${encodeURIComponent(query.trim())}` : ''}`);
      setServers(data.servers || []);
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setLoading(false);
    }
  }, [query, notify]);

  useEffect(() => {
    load();
  }, [load]);

  const join = async (server) => {
    setBusyId(server.id);
    try {
      await post(`/api/social/discover/${server.id}/join`, {});
      notify(tx('Joined the server', 'تم الانضمام للسيرفر'), 'ok');
      await onJoined?.();
      await load();
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Modal
      title={tx('Discover servers', 'اكتشف السيرفرات')}
      subtitle={tx('Public communities you can join', 'مجتمعات عامة يمكنك الانضمام إليها')}
      onClose={onClose}
      wide
    >
      <div className="row gap-sm" style={{ marginBottom: 12 }}>
        <input
          className="input sm grow"
          placeholder={tx('Search public servers…', 'ابحث في السيرفرات العامة…')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && load()}
        />
        <button type="button" className="btn ghost sm" onClick={load}>
          <Icon name="search" size={14} />
        </button>
      </div>
      {loading ? <Spinner /> : null}
      {!loading && !servers.length ? (
        <Empty icon="globe" title={tx('No public servers found', 'لا توجد سيرفرات عامة')} body={tx('Try another search term.', 'جرّب كلمة بحث أخرى.')} />
      ) : null}
      <div className="discover-grid">
        {servers.map((s) => (
          <div key={s.id} className="discover-card">
            <div className="discover-banner">
              {s.bannerUrl ? <img src={s.bannerUrl} alt={s.name} /> : <span className="brand-mark">V</span>}
            </div>
            <div className="discover-body">
              <div className="row gap-sm">
                <Avatar name={s.name} url={s.iconUrl} size={38} square />
                <div className="grow">
                  <b>{s.name}</b>
                  <div className="tiny muted">
                    {s.memberCount ?? 0} {tx('members', 'أعضاء')}
                    {s.boostLevel ? ` · ${tx('Level', 'المستوى')} ${s.boostLevel}` : ''}
                  </div>
                </div>
              </div>
              <p className="tiny muted clamp-2">{s.description || tx('No description yet.', 'لا يوجد وصف بعد.')}</p>
              <button
                type="button"
                className="btn gold sm full"
                disabled={s.isMember || busyId === s.id}
                onClick={() => join(s)}
              >
                {s.isMember ? tx('Joined', 'منضم') : tx('Join server', 'انضم للسيرفر')}
              </button>
            </div>
          </div>
        ))}
      </div>
    </Modal>
  );
}

/* ----------------------------------- shop ---------------------------------- */

export function ShopPanel({ onClose, notify, onChanged }) {
  const { tx } = useTx();
  const [items, setItems] = useState([]);
  const [inventory, setInventory] = useState([]);
  const [balance, setBalance] = useState(null);
  const [busy, setBusy] = useState(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const [shop, inv, wallet] = await Promise.all([
        get('/api/social/shop'),
        get('/api/social/me/inventory').catch(() => ({ items: [] })),
        get('/api/me/wallet').catch(() => null),
      ]);
      setItems(shop.items || []);
      setInventory(inv.items || []);
      setBalance(wallet?.balance ?? shop.balance ?? null);
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    load();
  }, [load]);

  const buy = async (item) => {
    setBusy(item.slug);
    try {
      const res = await post(`/api/social/shop/${item.slug}/buy`, {});
      notify(res.message || tx('Purchase complete', 'تم الشراء'), 'ok');
      await load();
      await onChanged?.();
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setBusy(null);
    }
  };

  const claim = async (kind) => {
    try {
      const res = await post(`/api/social/me/rewards/${kind}`, {});
      notify(`${tx('Claimed', 'تم استلام')} ${res.amount ?? ''} V`, 'ok');
      await load();
      await onChanged?.();
    } catch (err) {
      notify(err.message, 'err');
    }
  };

  const owned = useMemo(() => new Set(inventory.map((i) => i.slug)), [inventory]);

  return (
    <Modal
      title={tx('V-Coins shop', 'متجر V-Coins')}
      subtitle={`${tx('Balance', 'الرصيد')}: ${balance ?? '—'} V`}
      onClose={onClose}
      wide
      headExtra={
        <div className="row gap-xs">
          <button type="button" className="btn ghost sm" onClick={() => claim('daily')}>
            {tx('Daily', 'يومي')}
          </button>
          <button type="button" className="btn ghost sm" onClick={() => claim('weekly')}>
            {tx('Weekly', 'أسبوعي')}
          </button>
        </div>
      }
    >
      {loading ? <Spinner /> : null}
      {!loading && !items.length ? <Empty icon="coin" title={tx('Shop is empty', 'المتجر فارغ')} /> : null}
      <div className="shop-grid">
        {items.map((item) => (
          <div key={item.slug} className="shop-card">
            <div className="shop-kind">{item.kind || 'cosmetic'}</div>
            <b>{item.name}</b>
            <p className="tiny muted">{item.description}</p>
            <div className="row between">
              <span className="pill gold">
                <Icon name="coin" size={12} /> {item.price} V
              </span>
              <button
                type="button"
                className="btn gold sm"
                disabled={owned.has(item.slug) || busy === item.slug}
                onClick={() => buy(item)}
              >
                {owned.has(item.slug) ? tx('Owned', 'مملوك') : busy === item.slug ? <Spinner /> : tx('Buy', 'شراء')}
              </button>
            </div>
          </div>
        ))}
      </div>
      {inventory.length ? (
        <>
          <div className="divider" />
          <b className="tiny">{tx('Your inventory', 'مقتنياتك')}</b>
          <div className="row wrap gap-xs" style={{ marginTop: 8 }}>
            {inventory.map((inv) => (
              <span key={inv.id || inv.slug} className="pill">
                {inv.name || inv.slug}
              </span>
            ))}
          </div>
        </>
      ) : null}
    </Modal>
  );
}

/* --------------------------- profile & security ---------------------------- */

export function ProfileSettingsPanel({ me, onClose, notify, onSaved }) {
  const { tx } = useTx();
  const [settings, setSettings] = useState(null);
  const [profile, setProfile] = useState({ displayName: '', bio: '', customStatus: '', status: 'online' });
  const [passwords, setPasswords] = useState({ currentPassword: '', newPassword: '' });
  const [sessions, setSessions] = useState([]);
  const [busy, setBusy] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const fileRef = useRef(null);

  const load = useCallback(async () => {
    try {
      const data = await get('/api/social/me/settings');
      setSettings(data);
      setProfile({
        displayName: data.profile?.displayName || '',
        bio: data.profile?.bio || '',
        customStatus: data.profile?.customStatus || '',
        status: data.profile?.status || 'online',
      });
      const list = await get('/api/social/me/sessions').catch(() => ({ sessions: [] }));
      setSessions(list.sessions || []);
    } catch (err) {
      notify(err.message, 'err');
    }
  }, [notify]);

  useEffect(() => {
    load();
  }, [load]);

  const saveProfile = async () => {
    setBusy(true);
    try {
      const data = await patch('/api/social/me/profile', profile);
      setSettings((prev) => ({ ...prev, profile: data.profile || prev?.profile }));
      notify(tx('Profile updated', 'تم تحديث الملف'), 'ok');
      await onSaved?.();
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const pickAvatar = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setAvatarBusy(true);
    try {
      const uploaded = await uploadFile(file, { scope: 'avatar' });
      await patch('/api/social/me/profile', { avatarFileId: uploaded.id });
      await load();
      notify(tx('Picture updated', 'تم تحديث الصورة'), 'ok');
      await onSaved?.();
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setAvatarBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const setPref = async (group, key, value) => {
    const next = { ...(settings?.[group] || {}), [key]: value };
    setSettings((prev) => ({ ...prev, [group]: next }));
    try {
      const path = group === 'privacy' ? '/api/social/me/privacy' : '/api/social/me/notifications';
      await patch(path, next);
    } catch (err) {
      notify(err.message, 'err');
    }
  };

  const changePassword = async () => {
    if (!passwords.currentPassword || passwords.newPassword.length < 8) {
      notify(tx('New password must be at least 8 characters', 'كلمة المرور الجديدة يجب أن تكون 8 أحرف على الأقل'), 'err');
      return;
    }
    setBusy(true);
    try {
      await post('/api/social/me/password', passwords);
      setPasswords({ currentPassword: '', newPassword: '' });
      notify(tx('Password changed', 'تم تغيير كلمة المرور'), 'ok');
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id) => {
    try {
      await del(`/api/social/me/sessions/${id}`);
      setSessions((prev) => prev.filter((s) => s.id !== id));
    } catch (err) {
      notify(err.message, 'err');
    }
  };

  const unblock = async (id) => {
    try {
      const data = await del(`/api/social/users/${id}/block`);
      setSettings((prev) => ({ ...prev, blocked: data.blocked || [] }));
    } catch (err) {
      notify(err.message, 'err');
    }
  };

  const privacy = settings?.privacy || {};
  const notif = settings?.notifications || {};

  return (
    <Modal
      title={tx('Profile & account settings', 'إعدادات الملف والحساب')}
      subtitle={tx('Status, privacy, notifications and security', 'الحالة والخصوصية والإشعارات والأمان')}
      onClose={onClose}
      wide
    >
      {!settings ? (
        <Spinner />
      ) : (
        <div className="settings-stack">
          <section className="settings-block">
            <h4>{tx('Profile', 'الملف الشخصي')}</h4>
            <div className="row gap-sm">
              <Avatar user={settings.profile} size={56} />
              <div className="grow">
                <input ref={fileRef} type="file" accept="image/*" hidden onChange={pickAvatar} />
                <button type="button" className="btn ghost sm" disabled={avatarBusy} onClick={() => fileRef.current?.click()}>
                  <Icon name="upload" size={14} />
                  {avatarBusy ? tx('Uploading…', 'جارٍ الرفع…') : tx('Change picture', 'تغيير الصورة')}
                </button>
                <div className="tiny muted" style={{ marginTop: 6 }}>
                  @{settings.profile?.username}
                </div>
              </div>
            </div>
            <label className="field">
              <span>{tx('Display name', 'الاسم الظاهر')}</span>
              <input className="input sm" value={profile.displayName} onChange={(e) => setProfile({ ...profile, displayName: e.target.value })} />
            </label>
            <label className="field">
              <span>{tx('Bio', 'نبذة')}</span>
              <textarea className="input sm" rows={3} value={profile.bio} onChange={(e) => setProfile({ ...profile, bio: e.target.value })} />
            </label>
            <label className="field">
              <span>{tx('Custom status', 'حالة مخصصة')}</span>
              <input className="input sm" value={profile.customStatus} onChange={(e) => setProfile({ ...profile, customStatus: e.target.value })} />
            </label>
            <div className="field">
              <span>{tx('Online status', 'حالة الاتصال')}</span>
              <div className="row wrap gap-xs">
                {STATUS_OPTIONS.map((status) => (
                  <button
                    key={status}
                    type="button"
                    className={`btn sm ${profile.status === status ? 'gold' : 'ghost'}`}
                    onClick={() => setProfile({ ...profile, status })}
                  >
                    <StatusDot status={status} />
                    {status}
                  </button>
                ))}
              </div>
            </div>
            <button type="button" className="btn gold sm" disabled={busy} onClick={saveProfile}>
              {busy ? <Spinner /> : <Icon name="check" size={14} />}
              {tx('Save profile', 'حفظ الملف')}
            </button>
          </section>

          <section className="settings-block">
            <h4>{tx('Privacy', 'الخصوصية')}</h4>
            <div className="switch-row">
              <span>{tx('Show my online status', 'إظهار حالة الاتصال')}</span>
              <Switch on={privacy.showOnlineStatus !== false} onChange={(v) => setPref('privacy', 'showOnlineStatus', v)} label="online status" />
            </div>
            <div className="switch-row">
              <span>{tx('Allow friend requests', 'السماح بطلبات الصداقة')}</span>
              <Switch on={privacy.allowFriendRequests !== false} onChange={(v) => setPref('privacy', 'allowFriendRequests', v)} label="friend requests" />
            </div>
            <label className="field">
              <span>{tx('Who can message me', 'من يمكنه مراسلتي')}</span>
              <select className="input sm" value={privacy.allowDmsFrom || 'friends'} onChange={(e) => setPref('privacy', 'allowDmsFrom', e.target.value)}>
                <option value="everyone">{tx('Everyone', 'الجميع')}</option>
                <option value="friends">{tx('Friends only', 'الأصدقاء فقط')}</option>
                <option value="none">{tx('Nobody', 'لا أحد')}</option>
              </select>
            </label>
            {settings.blocked?.length ? (
              <div>
                <b className="tiny">{tx('Blocked users', 'المستخدمون المحظورون')}</b>
                {settings.blocked.map((b) => (
                  <div key={b.id} className="switch-row">
                    <span>{b.displayName || b.username}</span>
                    <button type="button" className="btn ghost sm" onClick={() => unblock(b.id)}>
                      {tx('Unblock', 'إلغاء الحظر')}
                    </button>
                  </div>
                ))}
              </div>
            ) : null}
          </section>

          <section className="settings-block">
            <h4>{tx('Notifications', 'الإشعارات')}</h4>
            {[
              ['messages', tx('Messages', 'الرسائل')],
              ['mentions', tx('Mentions', 'الإشارات')],
              ['roleMentions', tx('Role mentions', 'إشارات الأدوار')],
              ['friendRequests', tx('Friend requests', 'طلبات الصداقة')],
              ['invites', tx('Invitations', 'الدعوات')],
              ['boosts', tx('Boosts', 'البوستات')],
              ['moderation', tx('Moderation actions', 'إجراءات الإشراف')],
              ['announcements', tx('Announcements', 'الإعلانات')],
            ].map(([key, label]) => (
              <div key={key} className="switch-row">
                <span>{label}</span>
                <Switch on={notif[key] !== false} onChange={(v) => setPref('notifications', key, v)} label={key} />
              </div>
            ))}
          </section>

          <section className="settings-block">
            <h4>{tx('Account security', 'أمان الحساب')}</h4>
            <label className="field">
              <span>{tx('Current password', 'كلمة المرور الحالية')}</span>
              <input
                className="input sm"
                type="password"
                value={passwords.currentPassword}
                onChange={(e) => setPasswords({ ...passwords, currentPassword: e.target.value })}
              />
            </label>
            <label className="field">
              <span>{tx('New password', 'كلمة المرور الجديدة')}</span>
              <input
                className="input sm"
                type="password"
                value={passwords.newPassword}
                onChange={(e) => setPasswords({ ...passwords, newPassword: e.target.value })}
              />
            </label>
            <button type="button" className="btn gold sm" disabled={busy} onClick={changePassword}>
              <Icon name="shield" size={14} />
              {tx('Change password', 'تغيير كلمة المرور')}
            </button>
            <div className="divider" />
            <b className="tiny">{tx('Active sessions', 'الجلسات النشطة')}</b>
            {sessions.map((s) => (
              <div key={s.id} className="switch-row">
                <span className="tiny">
                  {s.current ? `${tx('This device', 'هذا الجهاز')} · ` : ''}
                  {s.label || s.userAgent?.slice(0, 40) || tx('Session', 'جلسة')} · {timeAgo(s.createdAt)}
                </span>
                <button type="button" className="btn ghost sm" onClick={() => revoke(s.id)}>
                  {tx('Revoke', 'إنهاء')}
                </button>
              </div>
            ))}
            {!sessions.length ? <p className="hint">{tx('No other sessions.', 'لا جلسات أخرى.')}</p> : null}
          </section>
        </div>
      )}
    </Modal>
  );
}

/* ----------------------------- public profile ------------------------------ */

export function PublicProfilePanel({ userId, me, onClose, notify, onOpenDm }) {
  const { tx } = useTx();
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await get(`/api/users/${userId}`);
        if (alive) setData(res.user || res);
      } catch (err) {
        notify(err.message, 'err');
      }
    })();
    return () => {
      alive = false;
    };
  }, [userId, notify]);

  const startDm = async () => {
    setBusy(true);
    try {
      const res = await post('/api/social/dms', { userId });
      onOpenDm?.(res.dm?.id);
      onClose?.();
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const toggleBlock = async () => {
    setBusy(true);
    try {
      await post(`/api/social/users/${userId}/block`, {});
      notify(tx('User blocked', 'تم حظر المستخدم'), 'ok');
      onClose?.();
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={tx('Profile', 'الملف الشخصي')} onClose={onClose}>
      {!data ? (
        <Spinner />
      ) : (
        <div className="profile-card">
          <div className="profile-hero">
            {data.bannerUrl ? <img src={data.bannerUrl} alt="" /> : null}
            <Avatar user={data} size={72} />
          </div>
          <div className="row between">
            <div>
              <h3 style={{ margin: 0 }}>{data.displayName || data.username}</h3>
              <div className="tiny muted">@{data.username}</div>
            </div>
            <StatusDot status={data.status} />
          </div>
          {data.customStatus ? <div className="pill gold">{data.customStatus}</div> : null}
          <p className="tiny muted">{data.bio || tx('No bio yet.', 'لا توجد نبذة.')}</p>
          <div className="tiny muted">
            {tx('Joined', 'انضم')} {data.createdAt ? new Date(data.createdAt).toLocaleDateString() : '—'}
          </div>
          {data.id !== me?.id ? (
            <div className="row gap-xs">
              <button type="button" className="btn gold sm grow" disabled={busy} onClick={startDm}>
                <Icon name="send" size={14} />
                {tx('Message', 'مراسلة')}
              </button>
              <button type="button" className="btn ghost sm" disabled={busy} onClick={toggleBlock}>
                <Icon name="ban" size={14} />
                {tx('Block', 'حظر')}
              </button>
            </div>
          ) : null}
        </div>
      )}
    </Modal>
  );
}
