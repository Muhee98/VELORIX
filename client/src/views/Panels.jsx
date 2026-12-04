import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n.js';
import { get, post, patch, put, del, uploadFile } from '../api.js';
import { Modal, Icon, Avatar, Spinner, Empty, timeAgo } from '../components/ui.jsx';

function useTx() {
  const { t, lang } = useI18n();
  const tx = useCallback((en, ar) => (lang === 'ar' ? ar : en), [lang]);
  return { t, lang, tx };
}

function money(n) {
  return Number(n || 0).toLocaleString('en-US');
}

/* -------------------------------- wallet ---------------------------------- */

export function WalletPanel({ onClose, onChanged, notify }) {
  const { t, lang, tx } = useTx();
  const [wallet, setWallet] = useState(null);
  const [recipient, setRecipient] = useState('');
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setWallet(await get('/api/me/wallet'));
    } catch (err) {
      notify(err.message, 'err');
    }
  }, [notify]);

  useEffect(() => {
    load();
  }, [load]);

  const claimDaily = async () => {
    setBusy(true);
    try {
      const res = await post('/api/me/wallet/daily');
      notify(`+${money(res.amount)} V-Coins`, 'ok');
      await load();
      onChanged?.();
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const transfer = async () => {
    setBusy(true);
    try {
      const res = await post('/api/me/wallet/transfer', { username: recipient.trim(), amount: Number(amount) });
      notify(tx(`Sent ${money(amount)} V-Coins`, `تم إرسال ${money(amount)} عملة`), 'ok');
      setAmount('');
      setRecipient('');
      if (res?.balance !== undefined) setWallet((w) => ({ ...(w || {}), balance: res.balance }));
      await load();
      onChanged?.();
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const daily = wallet?.daily;

  return (
    <Modal title={t('wallet')} subtitle={tx('V-Coins wallet and transaction history', 'محفظة V-Coins وسجل العمليات')} onClose={onClose}>
      <div className="stack">
        <div className="wallet-hero">
          <div>
            <div className="tiny muted">{tx('Available balance', 'الرصيد المتاح')}</div>
            <div className="amount">{money(wallet?.balance)}</div>
            <div className="tiny muted">V-Coins</div>
          </div>
          <button className="btn gold" type="button" disabled={busy || !daily?.available} onClick={claimDaily}>
            <Icon name="star" size={16} />
            {daily?.available ? tx(`Claim ${money(daily?.amount || 0)} daily`, 'استلام المكافأة اليومية') : tx('Claimed today', 'تم الاستلام اليوم')}
          </button>
        </div>

        <div className="panel">
          <div className="section-title">{tx('Send V-Coins', 'إرسال عملات')}</div>
          <div className="grid-2">
            <label className="field">
              <span>{tx('Recipient username', 'اسم المستخدم')}</span>
              <input className="input" value={recipient} onChange={(e) => setRecipient(e.target.value)} placeholder="username" />
            </label>
            <label className="field">
              <span>{tx('Amount', 'المبلغ')}</span>
              <input className="input" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d]/g, ''))} inputMode="numeric" placeholder="100" />
            </label>
          </div>
          <button className="btn gold full" type="button" disabled={busy || !recipient.trim() || !amount} onClick={transfer} style={{ marginTop: 10 }}>
            <Icon name="send" size={16} />
            {tx('Transfer', 'تحويل')}
          </button>
        </div>

        <div>
          <div className="section-title">{tx('Transaction history', 'سجل العمليات')}</div>
          {!wallet ? (
            <div className="center-pad"><Spinner /></div>
          ) : wallet.transactions.length === 0 ? (
            <Empty icon="wallet" title={tx('No transactions yet', 'لا توجد عمليات بعد')} body={tx('Claim your daily reward to get started.', 'استلم مكافأتك اليومية للبدء.')} />
          ) : (
            <div className="stack" style={{ gap: 6 }}>
              {wallet.transactions.map((trx) => (
                <div className="tx-row" key={trx.id}>
                  <Icon name={trx.amount >= 0 ? 'arrowUp' : 'arrowDown'} size={16} />
                  <div className="grow">
                    <div style={{ fontSize: 12.5 }}>{trx.description || trx.kind}</div>
                    <div className="tiny muted">{timeAgo(trx.createdAt, lang)}</div>
                  </div>
                  <span className={`amt ${trx.amount >= 0 ? 'plus' : 'minus'}`}>
                    {trx.amount >= 0 ? '+' : '−'}
                    {money(Math.abs(trx.amount))}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

/* -------------------------------- friends --------------------------------- */

export function FriendsPanel({ onClose, notify, onChanged }) {
  const { t, lang, tx } = useTx();
  const [data, setData] = useState(null);
  const [username, setUsername] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await get('/api/friends'));
    } catch (err) {
      notify(err.message, 'err');
    }
  }, [notify]);

  useEffect(() => {
    load();
  }, [load]);

  const act = async (fn, okMessage) => {
    setBusy(true);
    try {
      await fn();
      if (okMessage) notify(okMessage, 'ok');
      await load();
      onChanged?.();
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t('friends')} subtitle={tx('Add friends and manage requests', 'أضف أصدقاء وأدر الطلبات')} onClose={onClose}>
      <div className="stack">
        <div className="create-inline" style={{ padding: 0 }}>
          <input className="input grow" value={username} onChange={(e) => setUsername(e.target.value)} placeholder={tx('Username', 'اسم المستخدم')} />
          <button
            className="btn gold"
            type="button"
            disabled={busy || !username.trim()}
            onClick={() =>
              act(async () => {
                await post('/api/friends/requests', { username: username.trim() });
                setUsername('');
              }, tx('Friend request sent', 'تم إرسال طلب الصداقة'))
            }
          >
            <Icon name="userPlus" size={16} />
            {tx('Add', 'إضافة')}
          </button>
        </div>

        {!data ? (
          <div className="center-pad"><Spinner /></div>
        ) : (
          <>
            {data.incoming.length > 0 ? (
              <div>
                <div className="section-title">{tx('Incoming requests', 'الطلبات الواردة')}</div>
                <div className="stack" style={{ gap: 6 }}>
                  {data.incoming.map((f) => (
                    <div className="friend-row" key={f.id}>
                      <Avatar user={f.user} size={30} />
                      <div className="grow">
                        <div style={{ fontSize: 12.5, fontWeight: 600 }}>{f.user.displayName}</div>
                        <div className="tiny muted">@{f.user.username}</div>
                      </div>
                      <button className="btn sm gold" type="button" disabled={busy} onClick={() => act(() => post(`/api/friends/requests/${f.id}/accept`), tx('Request accepted', 'تم قبول الطلب'))}>
                        {tx('Accept', 'قبول')}
                      </button>
                      <button className="btn sm ghost" type="button" disabled={busy} onClick={() => act(() => del(`/api/friends/requests/${f.id}`))}>
                        {tx('Decline', 'رفض')}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {data.outgoing.length > 0 ? (
              <div>
                <div className="section-title">{tx('Sent requests', 'الطلبات المرسلة')}</div>
                <div className="stack" style={{ gap: 6 }}>
                  {data.outgoing.map((f) => (
                    <div className="friend-row" key={f.id}>
                      <Avatar user={f.user} size={30} />
                      <div className="grow">
                        <div style={{ fontSize: 12.5, fontWeight: 600 }}>{f.user.displayName}</div>
                        <div className="tiny muted">@{f.user.username}</div>
                      </div>
                      <span className="pill">{tx('Pending', 'قيد الانتظار')}</span>
                      <button className="btn sm ghost" type="button" disabled={busy} onClick={() => act(() => del(`/api/friends/requests/${f.id}`))}>
                        <Icon name="x" size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            <div>
              <div className="section-title">{tx(`Friends (${data.friends.length})`, `الأصدقاء (${data.friends.length})`)}</div>
              {data.friends.length === 0 ? (
                <Empty icon="users" title={tx('No friends yet', 'لا يوجد أصدقاء بعد')} body={tx('Send a request using a username.', 'أرسل طلباً باستخدام اسم المستخدم.')} />
              ) : (
                <div className="stack" style={{ gap: 6 }}>
                  {data.friends.map((f) => (
                    <div className={`friend-row${f.online ? ' online' : ''}`} key={f.id}>
                      <Avatar user={f.user} size={30} />
                      <div className="grow">
                        <div style={{ fontSize: 12.5, fontWeight: 600 }}>{f.user.displayName}</div>
                        <div className="tiny muted">@{f.user.username}</div>
                      </div>
                      <span className="dot" style={{ background: f.online ? 'var(--ok)' : 'var(--muted-2)' }} />
                      <span className="tiny muted">{f.online ? t('online') : t('offline')}</span>
                      <button className="btn sm ghost" type="button" disabled={busy} onClick={() => act(() => del(`/api/friends/${f.id}`))}>
                        <Icon name="trash" size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

/* ----------------------------- notifications ------------------------------ */

export function NotificationsPanel({ onClose, notify, onChanged, onOpenServer }) {
  const { t, lang, tx } = useTx();
  const [data, setData] = useState(null);

  const load = useCallback(async () => {
    try {
      setData(await get('/api/notifications'));
    } catch (err) {
      notify(err.message, 'err');
    }
  }, [notify]);

  useEffect(() => {
    load();
  }, [load]);

  const markAll = async () => {
    try {
      await post('/api/notifications/read');
      await load();
      onChanged?.();
    } catch (err) {
      notify(err.message, 'err');
    }
  };

  const items = data?.notifications || [];

  return (
    <Modal
      title={t('notifications')}
      subtitle={tx(`${data?.unread ?? 0} unread`, `${data?.unread ?? 0} غير مقروء`)}
      onClose={onClose}
      headExtra={
        <button className="btn sm ghost" type="button" onClick={markAll} disabled={!items.length}>
          {tx('Mark all read', 'تحديد الكل كمقروء')}
        </button>
      }
    >
      {!data ? (
        <div className="center-pad"><Spinner /></div>
      ) : items.length === 0 ? (
        <Empty icon="bell" title={tx('Nothing here yet', 'لا يوجد شيء بعد')} body={tx('Invites, boosts and mentions show up here.', 'الدعوات والتعزيزات والإشارات تظهر هنا.')} />
      ) : (
        <div className="stack" style={{ gap: 6 }}>
          {items.map((n) => (
            <button
              key={n.id}
              type="button"
              className={`notif-row${n.read ? '' : ' unread'}`}
              onClick={() => {
                if (n.serverId) onOpenServer?.(n.serverId);
              }}
              style={{ cursor: n.serverId ? 'pointer' : 'default', textAlign: 'start', width: '100%' }}
            >
              <Icon name={n.kind === 'invite' ? 'mail' : n.kind === 'boost' ? 'star' : 'bell'} size={16} />
              <div className="grow">
                <div style={{ fontSize: 12.5 }}>{n.body || n.title}</div>
                <div className="tiny muted">{timeAgo(n.createdAt, lang)}</div>
              </div>
              {!n.read ? <span className="dot" style={{ background: 'var(--gold-2)' }} /> : null}
            </button>
          ))}
        </div>
      )}
    </Modal>
  );
}

/* -------------------------------- profile --------------------------------- */

export function ProfilePanel({ me, onClose, onSaved, notify }) {
  const { t, tx } = useTx();
  const [displayName, setDisplayName] = useState(me?.displayName || '');
  const [bio, setBio] = useState(me?.bio || '');
  const [avatarFileId, setAvatarFileId] = useState(me?.avatarFileId || null);
  const [bannerFileId, setBannerFileId] = useState(me?.bannerFileId || null);
  const [avatarPreview, setAvatarPreview] = useState(me?.avatarUrl || '');
  const [bannerPreview, setBannerPreview] = useState(me?.bannerUrl || '');
  const [passwords, setPasswords] = useState({ currentPassword: '', newPassword: '' });
  const [busy, setBusy] = useState(false);

  const pick = async (file, kind) => {
    if (!file) return;
    setBusy(true);
    try {
      const res = await uploadFile(file, { scope: kind });
      const id = res.id ?? res.file?.id;
      const url = res.url ?? res.file?.url;
      if (kind === 'avatar') {
        setAvatarFileId(id);
        setAvatarPreview(url || URL.createObjectURL(file));
      } else {
        setBannerFileId(id);
        setBannerPreview(url || URL.createObjectURL(file));
      }
      notify(tx('Image uploaded — save to apply', 'تم رفع الصورة — احفظ للتطبيق'), 'ok');
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    setBusy(true);
    try {
      await patch('/api/me', {
        displayName: displayName.trim(),
        bio,
        avatarFileId,
        bannerFileId,
      });
      await onSaved?.();
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const changePassword = async () => {
    setBusy(true);
    try {
      const res = await post('/api/me/password', passwords);
      notify(res.message || tx('Password updated', 'تم تحديث كلمة المرور'), 'ok');
      setPasswords({ currentPassword: '', newPassword: '' });
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t('profile')} subtitle={tx('Your VELORIX identity', 'هويتك في VELORIX')} onClose={onClose}>
      <div className="stack">
        <div
          className="panel"
          style={{ padding: 0, overflow: 'hidden' }}
        >
          <div
            style={{
              height: 96,
              background: bannerPreview ? `center/cover url(${bannerPreview})` : 'linear-gradient(120deg, rgba(201,162,39,0.35), var(--panel-3))',
            }}
          />
          <div className="row" style={{ padding: 12, gap: 12, alignItems: 'flex-end', marginTop: -26 }}>
            <Avatar url={avatarPreview} user={me} size={56} />
            <div className="grow">
              <div style={{ fontWeight: 700 }}>{me?.displayName}</div>
              <div className="tiny muted">@{me?.username}</div>
            </div>
          </div>
          <div className="row" style={{ padding: '0 12px 12px', gap: 8 }}>
            <label className="btn sm ghost" style={{ cursor: 'pointer' }}>
              <Icon name="image" size={14} />
              {tx('Avatar', 'الصورة')}
              <input type="file" accept="image/*" hidden onChange={(e) => pick(e.target.files?.[0], 'avatar')} />
            </label>
            <label className="btn sm ghost" style={{ cursor: 'pointer' }}>
              <Icon name="image" size={14} />
              {tx('Banner', 'الغلاف')}
              <input type="file" accept="image/*" hidden onChange={(e) => pick(e.target.files?.[0], 'banner')} />
            </label>
          </div>
        </div>

        <label className="field">
          <span>{t('displayName')}</span>
          <input className="input" value={displayName} maxLength={40} onChange={(e) => setDisplayName(e.target.value)} />
        </label>
        <label className="field">
          <span>{tx('Bio', 'نبذة')}</span>
          <textarea className="input" rows={3} maxLength={300} value={bio} onChange={(e) => setBio(e.target.value)} />
        </label>
        <button className="btn gold full" type="button" disabled={busy} onClick={save}>
          <Icon name="check" size={16} />
          {tx('Save profile', 'حفظ الملف')}
        </button>

        <div className="divider" />

        <div className="section-title">{tx('Change password', 'تغيير كلمة المرور')}</div>
        <div className="grid-2">
          <label className="field">
            <span>{tx('Current password', 'كلمة المرور الحالية')}</span>
            <input className="input" type="password" value={passwords.currentPassword} onChange={(e) => setPasswords((p) => ({ ...p, currentPassword: e.target.value }))} />
          </label>
          <label className="field">
            <span>{tx('New password', 'كلمة المرور الجديدة')}</span>
            <input className="input" type="password" value={passwords.newPassword} onChange={(e) => setPasswords((p) => ({ ...p, newPassword: e.target.value }))} />
          </label>
        </div>
        <button className="btn ghost full" type="button" disabled={busy || !passwords.currentPassword || passwords.newPassword.length < 8} onClick={changePassword}>
          {tx('Update password', 'تحديث كلمة المرور')}
        </button>
      </div>
    </Modal>
  );
}

/* ------------------------------ create / join ----------------------------- */

export function CreateServerModal({ onClose, notify, onCreated }) {
  const { tx } = useTx();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    try {
      const res = await post('/api/servers', { name: name.trim(), description: description.trim() });
      const id = res?.server?.id ?? res?.id;
      if (!id) throw new Error(tx('Server was not created', 'لم يتم إنشاء السيرفر'));
      notify(tx('Server created', 'تم إنشاء السيرفر'), 'ok');
      await onCreated?.(id);
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={tx('Create a server', 'إنشاء سيرفر')}
      subtitle={tx('Your community, your rules.', 'مجتمعك، وقواعدك.')}
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" type="button" onClick={onClose}>{tx('Cancel', 'إلغاء')}</button>
          <button className="btn gold" type="button" disabled={busy || name.trim().length < 2} onClick={submit}>
            {busy ? <Spinner /> : <Icon name="plus" size={16} />}
            {tx('Create', 'إنشاء')}
          </button>
        </>
      }
    >
      <div className="stack">
        <label className="field">
          <span>{tx('Server name', 'اسم السيرفر')}</span>
          <input className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="VELORIX HQ" />
        </label>
        <label className="field">
          <span>{tx('Description', 'الوصف')}</span>
          <textarea className="input" rows={3} maxLength={300} value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
      </div>
    </Modal>
  );
}

export function JoinServerModal({ onClose, notify, onJoined }) {
  const { tx } = useTx();
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const code = value.trim().split('/').filter(Boolean).pop();
    if (!code) return;
    setBusy(true);
    try {
      const res = await post(`/api/servers/join/${encodeURIComponent(code)}`);
      const id = res?.server?.id ?? res?.serverId ?? res?.id;
      notify(tx('Joined server', 'تم الانضمام'), 'ok');
      await onJoined?.(id);
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={tx('Join a server', 'الانضمام إلى سيرفر')}
      subtitle={tx('Paste an invite link or code', 'الصق رابط الدعوة أو الرمز')}
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" type="button" onClick={onClose}>{tx('Cancel', 'إلغاء')}</button>
          <button className="btn gold" type="button" disabled={busy || !value.trim()} onClick={submit}>
            {busy ? <Spinner /> : <Icon name="login" size={16} />}
            {tx('Join', 'انضمام')}
          </button>
        </>
      }
    >
      <label className="field">
        <span>{tx('Invite link or code', 'رابط الدعوة أو الرمز')}</span>
        <input className="input" value={value} onChange={(e) => setValue(e.target.value)} placeholder="https://…/invite/ABC123" />
      </label>
    </Modal>
  );
}

export function InviteLanding({ code, onJoined, onCancel }) {
  const { t, tx } = useTx();
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    get(`/api/servers/invite/${encodeURIComponent(code)}`)
      .then((res) => {
        if (alive) setPreview(res);
      })
      .catch((err) => {
        if (alive) setError(err.message);
      });
    return () => {
      alive = false;
    };
  }, [code]);

  const join = async () => {
    setBusy(true);
    try {
      const res = await post(`/api/servers/join/${encodeURIComponent(code)}`);
      const id = res?.server?.id ?? res?.serverId ?? res?.id;
      await onJoined?.(id);
    } catch (err) {
      notifySafe(err);
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const notifySafe = (err) => setError(err.message);
  const srv = preview?.server || preview || null;

  return (
    <div className="auth">
      <div className="auth-card" style={{ maxWidth: 440 }}>
        <div className="brand-lockup">
          <span className="brand-mark">V</span>
          <div>
            <div className="brand-name">VELORIX</div>
            <div className="brand-sub">{t('tagline')}</div>
          </div>
        </div>

        {error ? (
          <div className="stack">
            <div className="error-text">{error}</div>
            <button className="btn ghost full" type="button" onClick={onCancel}>{tx('Back to app', 'العودة للتطبيق')}</button>
          </div>
        ) : !srv ? (
          <div className="center-pad"><Spinner size={22} /></div>
        ) : (
          <div className="stack">
            <div className="row" style={{ gap: 12 }}>
              <Avatar url={srv.iconUrl} name={srv.name} size={52} square />
              <div>
                <div style={{ fontWeight: 700, fontSize: 16 }}>{srv.name}</div>
                <div className="tiny muted">
                  {tx(`${srv.memberCount ?? preview?.memberCount ?? 0} members`, `${srv.memberCount ?? preview?.memberCount ?? 0} عضو`)}
                </div>
              </div>
            </div>
            {srv.description ? <p className="muted" style={{ fontSize: 13, lineHeight: 1.6 }}>{srv.description}</p> : null}
            <button className="btn gold full" type="button" disabled={busy} onClick={join}>
              {busy ? <Spinner /> : <Icon name="login" size={16} />}
              {tx('Accept invite', 'قبول الدعوة')}
            </button>
            <button className="btn ghost full" type="button" onClick={onCancel}>{tx('Not now', 'ليس الآن')}</button>
          </div>
        )}
      </div>
    </div>
  );
}

/* ------------------------------- user card -------------------------------- */

export function UserCardModal({ member, server, me, onClose, onRefresh, notify, onFriendRequest }) {
  const { tx } = useTx();
  const [roleIds, setRoleIds] = useState(member?.roleIds || []);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');
  const [minutes, setMinutes] = useState('10');

  useEffect(() => {
    setRoleIds(member?.roleIds || []);
  }, [member]);

  const canManage = server?.me?.canManageRoles && !server?.me?.isOwner ? true : server?.me?.canManageRoles;
  const isSelf = member?.id === me?.id;
  const isOwnerTarget = member?.id === server?.server?.ownerId;
  const roles = useMemo(
    () => (server?.roles || []).filter((r) => !r.isDefault && r.name !== '@everyone'),
    [server]
  );

  const run = async (fn, message) => {
    setBusy(true);
    try {
      await fn();
      if (message) notify(message, 'ok');
      await onRefresh?.();
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const toggleRole = async (roleId) => {
    const next = roleIds.includes(roleId) ? roleIds.filter((id) => id !== roleId) : [...roleIds, roleId];
    setRoleIds(next);
    await run(() => put(`/api/servers/${server.server.id}/members/${member.id}/roles`, { roleIds: next }));
  };

  return (
    <Modal title={member?.displayName || member?.username} subtitle={`@${member?.username}`} onClose={onClose}>
      <div className="stack">
        <div className="row" style={{ gap: 12 }}>
          <Avatar user={member} size={54} />
          <div className="grow">
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {(server?.roles || [])
                .filter((r) => (member?.roleIds || []).includes(r.id))
                .map((r) => (
                  <span className="pill gold" key={r.id} style={{ borderColor: r.color || undefined, color: r.color || undefined }}>
                    {r.name}
                  </span>
                ))}
            </div>
            <div className="tiny muted" style={{ marginTop: 4 }}>
              {member?.isBot ? tx('Bot', 'بوت') : tx('Member', 'عضو')}
              {member?.badges?.length ? ` · ${member.badges.join(', ')}` : ''}
            </div>
          </div>
        </div>

        {!isSelf ? (
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button className="btn sm ghost" type="button" disabled={busy} onClick={onFriendRequest}>
              <Icon name="userPlus" size={14} />
              {tx('Add friend', 'إضافة صديق')}
            </button>
            {server?.me?.canKick && !isOwnerTarget ? (
              <button
                className="btn sm danger"
                type="button"
                disabled={busy}
                onClick={() => run(() => post(`/api/servers/${server.server.id}/members/${member.id}/kick`), tx('Member kicked', 'تم الطرد'))}
              >
                <Icon name="logout" size={14} />
                {tx('Kick', 'طرد')}
              </button>
            ) : null}
          </div>
        ) : null}

        {canManage && roles.length > 0 && !isSelf ? (
          <div>
            <div className="section-title">{tx('Roles', 'الرتب')}</div>
            <div className="stack" style={{ gap: 6 }}>
              {roles.map((r) => {
                const on = roleIds.includes(r.id);
                return (
                  <button
                    key={r.id}
                    type="button"
                    className={`perm-item${on ? ' on' : ''}`}
                    onClick={() => !busy && toggleRole(r.id)}
                    style={{ cursor: 'pointer', borderColor: on ? 'rgba(201,162,39,0.45)' : undefined }}
                  >
                    <span className="swatch" style={{ background: r.color || 'var(--panel-3)' }} />
                    <span className="label">{r.name}</span>
                    <span className={`pill${on ? ' gold' : ''}`}>{on ? tx('Assigned', 'ممنوحة') : tx('Assign', 'منح')}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        {server?.me?.canBan && !isSelf && !isOwnerTarget ? (
          <div className="panel">
            <div className="section-title">{tx('Moderation', 'الإشراف')}</div>
            <label className="field">
              <span>{tx('Reason', 'السبب')}</span>
              <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
            </label>
            <div className="grid-2" style={{ marginTop: 8 }}>
              <button
                className="btn sm danger"
                type="button"
                disabled={busy}
                onClick={() =>
                  run(() => post(`/api/servers/${server.server.id}/members/${member.id}/ban`, { reason: reason.trim() }), tx('Member banned', 'تم الحظر'))
                }
              >
                <Icon name="shield" size={14} />
                {tx('Ban', 'حظر')}
              </button>
              <div className="row" style={{ gap: 6 }}>
                <input className="input" value={minutes} onChange={(e) => setMinutes(e.target.value.replace(/[^\d]/g, ''))} style={{ width: 70 }} />
                <button
                  className="btn sm ghost grow"
                  type="button"
                  disabled={busy || !minutes}
                  onClick={() =>
                    run(() => post(`/api/servers/${server.server.id}/members/${member.id}/timeout`, { minutes: Number(minutes) }), tx('Timeout applied', 'تم تطبيق الكتم'))
                  }
                >
                  <Icon name="clock" size={14} />
                  {tx('Timeout (min)', 'كتم (دقيقة)')}
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
