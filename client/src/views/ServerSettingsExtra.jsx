import { useCallback, useEffect, useState } from 'react';
import { useI18n } from '../i18n.js';
import { get, post, patch, put, del, uploadFile } from '../api.js';
import { Icon, Avatar, Switch, Spinner, timeAgo } from '../components/ui.jsx';
import './social.css';

function useTx() {
  const { t, lang } = useI18n();
  const tx = useCallback((en, ar) => (lang === 'ar' ? ar : en), [lang]);
  return { t, lang, tx };
}

const THEMES = ['midnight', 'obsidian', 'gold', 'ivory'];
const INVITE_LOOKS = ['classic', 'banner', 'minimal'];

/* ------------------------------ customization ------------------------------ */

export function CustomizationTab({ server, notify, onRefresh }) {
  const { tx } = useTx();
  const srv = server.server;
  const [form, setForm] = useState({
    welcomeMessage: srv.welcomeMessage || '',
    goodbyeMessage: srv.goodbyeMessage || '',
    welcomeChannelId: srv.welcomeChannelId ?? '',
    theme: srv.theme || 'midnight',
    inviteAppearance: srv.inviteAppearance || 'classic',
    backgroundFileId: null,
  });
  const [busy, setBusy] = useState(false);

  const textChannels = (server.channels || []).filter((c) => c.type === 'text');

  const save = async () => {
    setBusy(true);
    try {
      const body = {
        welcomeMessage: form.welcomeMessage,
        goodbyeMessage: form.goodbyeMessage,
        welcomeChannelId: form.welcomeChannelId ? Number(form.welcomeChannelId) : null,
        theme: form.theme,
        inviteAppearance: form.inviteAppearance,
      };
      if (form.backgroundFileId) body.backgroundFileId = form.backgroundFileId;
      await patch(`/api/servers/${srv.id}`, body);
      notify(tx('Customization saved', 'تم حفظ التخصيص'), 'ok');
      await onRefresh?.();
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const pickBackground = async (file) => {
    if (!file) return;
    try {
      const res = await uploadFile(file, { scope: 'server-background' });
      setForm((prev) => ({ ...prev, backgroundFileId: res.id ?? res.file?.id }));
      notify(tx('Background uploaded — save to apply', 'تم رفع الخلفية — احفظ للتطبيق'), 'ok');
    } catch (err) {
      notify(err.message, 'err');
    }
  };

  return (
    <div className="stack">
      <div className="settings-title">{tx('Customization', 'التخصيص')}</div>
      <label className="field">
        <span>{tx('Welcome message', 'رسالة الترحيب')}</span>
        <textarea
          className="input"
          rows={2}
          value={form.welcomeMessage}
          onChange={(e) => setForm({ ...form, welcomeMessage: e.target.value })}
          placeholder={tx('Welcome {user} to {server}!', 'مرحباً {user} في {server}!')}
        />
      </label>
      <label className="field">
        <span>{tx('Goodbye message', 'رسالة الوداع')}</span>
        <textarea
          className="input"
          rows={2}
          value={form.goodbyeMessage}
          onChange={(e) => setForm({ ...form, goodbyeMessage: e.target.value })}
        />
      </label>
      <label className="field">
        <span>{tx('System messages channel', 'قناة الرسائل النظامية')}</span>
        <select
          className="input"
          value={form.welcomeChannelId}
          onChange={(e) => setForm({ ...form, welcomeChannelId: e.target.value })}
        >
          <option value="">{tx('None', 'بدون')}</option>
          {textChannels.map((c) => (
            <option key={c.id} value={c.id}>
              #{c.name}
            </option>
          ))}
        </select>
      </label>
      <div className="field">
        <span>{tx('Server theme', 'ثيم السيرفر')}</span>
        <div className="row wrap gap-xs">
          {THEMES.map((theme) => (
            <button
              key={theme}
              type="button"
              className={`btn sm ${form.theme === theme ? 'gold' : 'ghost'}`}
              onClick={() => setForm({ ...form, theme })}
            >
              {theme}
            </button>
          ))}
        </div>
      </div>
      <div className="field">
        <span>{tx('Invite appearance', 'شكل الدعوة')}</span>
        <div className="row wrap gap-xs">
          {INVITE_LOOKS.map((look) => (
            <button
              key={look}
              type="button"
              className={`btn sm ${form.inviteAppearance === look ? 'gold' : 'ghost'}`}
              onClick={() => setForm({ ...form, inviteAppearance: look })}
            >
              {look}
            </button>
          ))}
        </div>
      </div>
      <div className="row gap-sm">
        <label className="btn sm ghost" style={{ cursor: 'pointer' }}>
          <Icon name="upload" size={14} />
          {tx('Server background', 'خلفية السيرفر')}
          <input type="file" accept="image/*" hidden onChange={(e) => pickBackground(e.target.files?.[0])} />
        </label>
        {srv.backgroundUrl ? (
          <span className="tiny muted">{tx('Background set', 'الخلفية محددة')}</span>
        ) : null}
      </div>
      <button type="button" className="btn gold sm" disabled={busy} onClick={save}>
        {busy ? <Spinner /> : <Icon name="check" size={14} />}
        {tx('Save changes', 'حفظ التغييرات')}
      </button>
    </div>
  );
}

/* ------------------------------- integrations ------------------------------ */

export function IntegrationsTab({ server, notify }) {
  const { tx } = useTx();
  const srv = server.server;
  const [webhooks, setWebhooks] = useState([]);
  const [integrations, setIntegrations] = useState([]);
  const [draft, setDraft] = useState({ name: '', channelId: '', url: '' });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [hooks, integ] = await Promise.all([
        get(`/api/social/servers/${srv.id}/webhooks`),
        get(`/api/social/servers/${srv.id}/integrations`),
      ]);
      setWebhooks(hooks.webhooks || []);
      setIntegrations(integ.integrations || []);
    } catch (err) {
      notify(err.message, 'err');
    }
  }, [srv.id, notify]);

  useEffect(() => {
    load();
  }, [load]);

  const textChannels = (server.channels || []).filter((c) => c.type === 'text');

  const createHook = async () => {
    if (!draft.name.trim()) return;
    setBusy(true);
    try {
      await post(`/api/social/servers/${srv.id}/webhooks`, {
        name: draft.name.trim(),
        channelId: draft.channelId ? Number(draft.channelId) : null,
        url: draft.url.trim() || null,
      });
      setDraft({ name: '', channelId: '', url: '' });
      notify(tx('Webhook created', 'تم إنشاء الويب هوك'), 'ok');
      await load();
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const removeHook = async (id) => {
    try {
      await del(`/api/social/servers/${srv.id}/webhooks/${id}`);
      await load();
    } catch (err) {
      notify(err.message, 'err');
    }
  };

  const removeIntegration = async (id) => {
    try {
      await del(`/api/social/servers/${srv.id}/integrations/${id}`);
      await load();
    } catch (err) {
      notify(err.message, 'err');
    }
  };

  return (
    <div className="stack">
      <div className="settings-title">{tx('Integrations', 'التكاملات')}</div>

      <div className="panel stack">
        <b>{tx('Webhooks', 'الويب هوكس')}</b>
        <p className="tiny muted">
          {tx('Send messages into a channel from external services.', 'أرسل رسائل إلى قناة من خدمات خارجية.')}
        </p>
        <div className="row gap-xs">
          <input
            className="input sm"
            placeholder={tx('Webhook name', 'اسم الويب هوك')}
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
          <select className="input sm" value={draft.channelId} onChange={(e) => setDraft({ ...draft, channelId: e.target.value })}>
            <option value="">{tx('Channel', 'القناة')}</option>
            {textChannels.map((c) => (
              <option key={c.id} value={c.id}>
                #{c.name}
              </option>
            ))}
          </select>
        </div>
        <button type="button" className="btn gold sm" disabled={busy || !draft.name.trim()} onClick={createHook}>
          <Icon name="plus" size={14} />
          {tx('Create webhook', 'إنشاء ويب هوك')}
        </button>
        {webhooks.map((hook) => (
          <div key={hook.id} className="switch-row">
            <span>
              <b>{hook.name}</b>
              <span className="tiny muted"> · {hook.channelName ? `#${hook.channelName}` : tx('no channel', 'بدون قناة')}</span>
              {hook.token ? (
                <button
                  type="button"
                  className="btn ghost sm"
                  onClick={() => {
                    navigator.clipboard?.writeText(`${window.location.origin}/api/social/hooks/${hook.token}`);
                    notify(tx('Webhook URL copied', 'تم نسخ رابط الويب هوك'), 'ok');
                  }}
                >
                  <Icon name="copy" size={12} />
                </button>
              ) : null}
            </span>
            <button type="button" className="btn ghost sm" onClick={() => removeHook(hook.id)}>
              <Icon name="trash" size={13} />
            </button>
          </div>
        ))}
      </div>

      <div className="panel stack">
        <b>{tx('Connected services', 'الخدمات المتصلة')}</b>
        {integrations.map((item) => (
          <div key={item.id} className="switch-row">
            <span>
              <b>{item.name || item.kind}</b>
              <span className="tiny muted"> · {item.createdAt ? timeAgo(item.createdAt) : ''}</span>
            </span>
            <button type="button" className="btn ghost sm" onClick={() => removeIntegration(item.id)}>
              <Icon name="trash" size={13} />
            </button>
          </div>
        ))}
        {!integrations.length ? <p className="hint">{tx('No connected services yet.', 'لا توجد خدمات متصلة بعد.')}</p> : null}
      </div>
    </div>
  );
}

/* --------------------------------- security -------------------------------- */

export function SecurityTab({ server, me, notify, onRefresh, onServerGone }) {
  const { tx } = useTx();
  const srv = server.server;
  const [verificationLevel, setVerificationLevel] = useState(srv.verificationLevel ?? 0);
  const [visibility, setVisibility] = useState(srv.visibility || 'private');
  const [discoverable, setDiscoverable] = useState(!!srv.discoverable);
  const [transferId, setTransferId] = useState('');
  const [busy, setBusy] = useState(false);
  const isOwner = !!server.me?.isOwner || srv.ownerId === me?.id;

  const save = async (patchBody) => {
    setBusy(true);
    try {
      await patch(`/api/servers/${srv.id}`, patchBody);
      notify(tx('Saved', 'تم الحفظ'), 'ok');
      await onRefresh?.();
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const transfer = async () => {
    const target = Number(transferId);
    if (!target) return;
    setBusy(true);
    try {
      await post(`/api/servers/${srv.id}/transfer`, { userId: target });
      notify(tx('Ownership transferred', 'تم نقل الملكية'), 'ok');
      await onRefresh?.();
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const deleteServer = async () => {
    if (!isOwner) return;
    setBusy(true);
    try {
      await del(`/api/servers/${srv.id}`);
      notify(tx('Server deleted', 'تم حذف السيرفر'), 'ok');
      await onServerGone?.();
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <div className="settings-title">{tx('Security', 'الأمان')}</div>

      <div className="panel stack">
        <b>{tx('Verification level', 'مستوى التحقق')}</b>
        <select
          className="input sm"
          value={verificationLevel}
          onChange={(e) => {
            const value = Number(e.target.value);
            setVerificationLevel(value);
            save({ verificationLevel: value });
          }}
        >
          <option value={0}>{tx('None', 'بدون')}</option>
          <option value={1}>{tx('Verified account required', 'حساب موثّق مطلوب')}</option>
          <option value={2}>{tx('Account older than 5 minutes', 'حساب أقدم من 5 دقائق')}</option>
          <option value={3}>{tx('Member for 10 minutes', 'عضو منذ 10 دقائق')}</option>
        </select>

        <b>{tx('Visibility', 'الظهور')}</b>
        <select
          className="input sm"
          value={visibility}
          onChange={(e) => {
            setVisibility(e.target.value);
            save({ visibility: e.target.value });
          }}
        >
          <option value="private">{tx('Private (invite only)', 'خاص (بالدعوة فقط)')}</option>
          <option value="public">{tx('Public', 'عام')}</option>
        </select>
        <div className="switch-row">
          <span>{tx('List in server discovery', 'إظهار في اكتشاف السيرفرات')}</span>
          <Switch
            on={discoverable}
            disabled={visibility !== 'public'}
            onChange={(v) => {
              setDiscoverable(v);
              save({ discoverable: v });
            }}
            label="discoverable"
          />
        </div>
      </div>

      <div className="panel stack">
        <b>{tx('Role hierarchy protection', 'حماية تسلسل الرتب')}</b>
        <p className="tiny muted">
          {tx(
            'Members can only edit roles below their highest role. Administrator grants every permission.',
            'يمكن للأعضاء تعديل الرتب الأدنى فقط. صلاحية المدير تمنح كل الصلاحيات.'
          )}
        </p>
      </div>

      {isOwner ? (
        <div className="panel stack">
          <b>{tx('Transfer ownership', 'نقل الملكية')}</b>
          <p className="tiny muted">{tx('The new owner must already be a member.', 'المالك الجديد يجب أن يكون عضواً.')}</p>
          <div className="row gap-xs">
            <select className="input sm grow" value={transferId} onChange={(e) => setTransferId(e.target.value)}>
              <option value="">{tx('Choose a member', 'اختر عضواً')}</option>
              {(server.members || [])
                .filter((m) => (m.user?.id ?? m.id) !== me?.id)
                .map((m) => {
                  const person = m.user || m;
                  return (
                    <option key={person.id} value={person.id}>
                      {person.displayName || person.username}
                    </option>
                  );
                })}
            </select>
            <button type="button" className="btn gold sm" disabled={busy || !transferId} onClick={transfer}>
              {tx('Transfer', 'نقل')}
            </button>
          </div>
          <div className="divider" />
          <b style={{ color: '#f87171' }}>{tx('Danger zone', 'منطقة الخطر')}</b>
          <button type="button" className="btn sm" style={{ borderColor: '#7f1d1d', color: '#fca5a5' }} disabled={busy} onClick={deleteServer}>
            <Icon name="trash" size={14} />
            {tx('Delete server permanently', 'حذف السيرفر نهائياً')}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/* ------------------------------ boost rewards ------------------------------ */

export function BoostRewardsTab({ server, notify, onRefresh }) {
  const { tx } = useTx();
  const srv = server.server;
  const [history, setHistory] = useState([]);
  const [testing, setTesting] = useState(!!srv.boostTesting);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await get(`/api/social/servers/${srv.id}/boost-history`);
      setHistory(data.boosts || []);
    } catch (err) {
      notify(err.message, 'err');
    }
  }, [srv.id, notify]);

  useEffect(() => {
    load();
  }, [load]);

  const toggleTesting = async (value) => {
    setTesting(value);
    setBusy(true);
    try {
      await patch(`/api/social/servers/${srv.id}/boost-testing`, { enabled: value });
      notify(tx('Testing mode updated', 'تم تحديث وضع الاختبار'), 'ok');
      await onRefresh?.();
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const rewards = [
    { level: 1, label: tx('Booster role, custom invite background', 'رتبة الداعم وخلفية دعوة مخصصة') },
    { level: 2, label: tx('Server banner, 1080p uploads, custom emoji', 'غلاف السيرفر ورفع 1080p وإيموجي مخصص') },
    { level: 3, label: tx('Animated icon, vanity invite URL, priority support', 'أيقونة متحركة ورابط دعوة مميز ودعم أولوية') },
  ];

  return (
    <div className="stack">
      <div className="settings-title">{tx('Boost rewards', 'مكافآت التعزيز')}</div>

      <div className="panel stack">
        <div className="row between">
          <b>{tx('Current level', 'المستوى الحالي')}</b>
          <span className="pill gold">{srv.boostLevel ?? 0} / 3</span>
        </div>
        <div className="tiny muted">
          {srv.boostCount ?? 0} {tx('boosts', 'تعزيز')}
        </div>
        {rewards.map((r) => (
          <div key={r.level} className="switch-row">
            <span>
              <b>{tx('Level', 'المستوى')} {r.level}</b>
              <span className="tiny muted"> · {r.label}</span>
            </span>
            {Number(srv.boostLevel ?? 0) >= r.level ? <Icon name="check" size={16} /> : <Icon name="lock" size={16} />}
          </div>
        ))}
      </div>

      <div className="panel stack">
        <div className="switch-row">
          <span>
            <b>{tx('Testing mode', 'وضع الاختبار')}</b>
            <span className="tiny muted">
              {' '}
              · {tx('Boosts granted here are labelled as tests and are never charged.', 'التعزيزات هنا تُسجل كاختبار ولا يتم تحصيل أي مبلغ.')}
            </span>
          </span>
          <Switch on={testing} disabled={busy} onChange={toggleTesting} label="testing mode" />
        </div>
      </div>

      <div className="panel stack">
        <b>{tx('Boost history', 'سجل التعزيز')}</b>
        {history.map((b) => (
          <div key={b.id} className="switch-row">
            <span className="tiny">
              {b.displayName || b.username || `#${b.userId}`} · {b.createdAt ? timeAgo(b.createdAt) : ''}
            </span>
            <span className="pill">{b.isTest ? tx('test', 'اختبار') : `+${b.weight ?? 1}`}</span>
          </div>
        ))}
        {!history.length ? <p className="hint">{tx('No boosts yet.', 'لا توجد تعزيزات بعد.')}</p> : null}
      </div>
    </div>
  );
}
