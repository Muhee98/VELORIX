import { useState } from 'react';
import { useI18n, LANGS } from '../i18n.js';
import { post, setToken } from '../api.js';
import { Icon, Spinner } from '../components/ui.jsx';

export default function AuthView({ onAuthed, inviteCode }) {
  const { t, lang, setLang } = useI18n();
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ login: '', username: '', email: '', password: '', displayName: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const set = (key) => (e) => setForm((prev) => ({ ...prev, [key]: e.target.value }));

  const submit = async (event) => {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const payload =
        mode === 'login'
          ? { login: form.login.trim(), password: form.password }
          : {
              username: form.username.trim(),
              email: form.email.trim(),
              password: form.password,
              displayName: form.displayName.trim() || form.username.trim(),
              locale: lang,
            };
      const result = await post(mode === 'login' ? '/api/auth/login' : '/api/auth/register', payload);
      setToken(result.token);
      await onAuthed();
    } catch (err) {
      setError(err.message || t('somethingWrong'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth">
      <div className="auth-hero">
        <div className="spread">
          <div className="brand-lockup">
            <div className="brand-mark">V</div>
            <div>
              <div className="brand-name">VELORIX</div>
              <div className="brand-sub">Premium Communities</div>
            </div>
          </div>
          <div className="lang-switch">
            {LANGS.map((l) => (
              <button key={l.code} type="button" className={lang === l.code ? 'on' : ''} onClick={() => setLang(l.code)}>
                {l.code === 'ar' ? 'العربية' : 'EN'}
              </button>
            ))}
          </div>
        </div>

        <div className="hero-copy">
          <h1>
            {t('heroLine1')}
            <br />
            <span>{t('heroLine2')}</span>
          </h1>
          <p>{t('heroBody')}</p>
        </div>

        <div className="hero-stats">
          <div className="hero-stat">
            <b>∞</b>
            <span>{t('categories')}</span>
          </div>
          <div className="hero-stat">
            <b>19</b>
            <span>{t('permissionGroups')}</span>
          </div>
          <div className="hero-stat">
            <b>V</b>
            <span>{t('wallet')}</span>
          </div>
        </div>
      </div>

      <div className="auth-panel">
        <form className="auth-card" onSubmit={submit}>
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
            <div className="brand-lockup">
              <div className="brand-mark" style={{ width: 36, height: 36, borderRadius: 11, fontSize: 17 }}>
                V
              </div>
              <div className="brand-name" style={{ fontSize: 15, letterSpacing: '0.18em' }}>
                VELORIX
              </div>
            </div>
            <div className="lang-switch">
              {LANGS.map((l) => (
                <button key={l.code} type="button" className={lang === l.code ? 'on' : ''} onClick={() => setLang(l.code)}>
                  {l.code === 'ar' ? 'ع' : 'EN'}
                </button>
              ))}
            </div>
          </div>

          <h2>{mode === 'login' ? t('welcomeBack') : t('signUp')}</h2>
          <div className="tiny muted">{mode === 'login' ? t('authSub') : t('authSubNew')}</div>

          {inviteCode ? (
            <div className="panel" style={{ marginTop: 16, padding: 12 }}>
              <div className="row">
                <Icon name="link" size={16} />
                <div className="grow tiny">
                  {t('invitePreview')} · <b className="gold-text">{inviteCode}</b>
                </div>
              </div>
            </div>
          ) : null}

          <div className="auth-tabs">
            <button type="button" className={mode === 'login' ? 'on' : ''} onClick={() => setMode('login')}>
              {t('signIn')}
            </button>
            <button type="button" className={mode === 'signup' ? 'on' : ''} onClick={() => setMode('signup')}>
              {t('signUp')}
            </button>
          </div>

          {mode === 'login' ? (
            <>
              <div className="field">
                <label htmlFor="login-id">{t('login')}</label>
                <input
                  id="login-id"
                  className="input"
                  autoComplete="username"
                  value={form.login}
                  onChange={set('login')}
                  placeholder="alice"
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="login-pass">{t('password')}</label>
                <input
                  id="login-pass"
                  className="input"
                  type="password"
                  autoComplete="current-password"
                  value={form.password}
                  onChange={set('password')}
                  placeholder="••••••••"
                  required
                />
              </div>
            </>
          ) : (
            <>
              <div className="field">
                <label htmlFor="su-user">{t('username')}</label>
                <input
                  id="su-user"
                  className="input"
                  value={form.username}
                  onChange={set('username')}
                  placeholder="alice"
                  pattern="[A-Za-z0-9_.]{3,24}"
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="su-email">{t('email')}</label>
                <input
                  id="su-email"
                  className="input"
                  type="email"
                  value={form.email}
                  onChange={set('email')}
                  placeholder="you@velorix.app"
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="su-name">{t('displayName')}</label>
                <input id="su-name" className="input" value={form.displayName} onChange={set('displayName')} placeholder="Alice" />
              </div>
              <div className="field">
                <label htmlFor="su-pass">{t('password')}</label>
                <input
                  id="su-pass"
                  className="input"
                  type="password"
                  autoComplete="new-password"
                  value={form.password}
                  onChange={set('password')}
                  placeholder="8+ characters"
                  minLength={8}
                  required
                />
              </div>
            </>
          )}

          {error ? <div className="error-text" style={{ marginBottom: 12 }}>{error}</div> : null}

          <button className="btn gold block" type="submit" disabled={busy} style={{ marginTop: 4 }}>
            {busy ? <Spinner /> : <Icon name={mode === 'login' ? 'arrowRight' : 'star'} size={16} />}
            {mode === 'login' ? t('loginAction') : t('registerAction')}
          </button>

          <div className="tiny muted" style={{ textAlign: 'center', marginTop: 14 }}>
            {mode === 'login' ? t('noAccount') : t('haveAccount')}{' '}
            <button
              type="button"
              className="gold-text"
              style={{ fontWeight: 700 }}
              onClick={() => setMode(mode === 'login' ? 'signup' : 'login')}
            >
              {mode === 'login' ? t('createOne') : t('haveOne')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
