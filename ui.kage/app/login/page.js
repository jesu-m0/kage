'use client';

// Sign in with one of Kage's own accounts (AUTH_MODE=local). On a brand-new Kage the same page is
// the first run: it creates the administrator. Outside the (app) group, like /tv-login: RequireAuth
// would bounce an anonymous visitor right back here.

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useAuth, loginUrl } from '@/lib/auth';
import { homePath, isTvShell } from '@/lib/tvShell';
import { Button, RoseMark } from '@/components/ds';
import TextField from '@/components/TextField';
import { t } from '@/lib/i18n';

// Back to where they were going (?next=), but never out of this Kage.
function destination() {
  const next = new URLSearchParams(window.location.search).get('next');
  if (!next) return homePath();
  try {
    const url = new URL(next, window.location.origin);
    return url.origin === window.location.origin ? url.pathname + url.search : homePath();
  } catch {
    return homePath();
  }
}

export default function LoginPage() {
  const { status, info, refresh } = useAuth();
  const [form, setForm] = useState({ name: '', username: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const setup = !!info?.setup;

  useEffect(() => {
    if (status === 'authed') window.location.replace(destination());
    if (status !== 'anon') return;
    // A TV pairs with the phone instead, unless it asked for this page («iniciar sesión aquí»).
    const typed = new URLSearchParams(window.location.search).has('teclado');
    if (info?.mode === 'hub') window.location.replace(loginUrl(info));
    else if (info?.mode !== 'local') window.location.replace('/'); // RequireAuth says what's wrong
    else if (isTvShell() && !typed) window.location.replace('/tv-login');
  }, [status, info]);

  const field = (key) => ({ value: form[key], onChange: (e) => setForm({ ...form, [key]: e.target.value }) });

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(setup ? '/auth/setup' : '/auth/login', { method: 'POST', body: form });
      window.location.replace(destination()); // a full load: everything remounts signed in
    } catch (err) {
      setBusy(false);
      setError(err.status ? err.message : t('Kage no responde. Prueba otra vez.'));
      if (setup && err.status === 409) refresh(); // someone else finished the setup: now it's a login
    }
  }

  const ready = status === 'anon' && info?.mode === 'local';

  return (
    <main style={PAGE}>
      <div style={CARD}>
        <RoseMark size={44} />
        {!ready && status !== 'offline' && <div className="kage-spinner" />}
        {status === 'offline' && (
          <>
            <p style={LEAD}>{t('Kage no responde. Puede que el servidor se esté reiniciando.')}</p>
            <Button icon="refresh" onClick={refresh} full>{t('Reintentar')}</Button>
          </>
        )}
        {ready && (
          <>
            <div>
              <h1 style={H1}>{setup ? t('Te damos la bienvenida a Kage') : t('Entrar en Kage')}</h1>
              {setup && <p style={{ ...LEAD, marginTop: 8 }}>{t('Crea tu cuenta de administrador. A los demás los añades después, en Ajustes.')}</p>}
            </div>
            <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', width: '100%' }}>
              {setup && <TextField label={t('Tu nombre')} autoComplete="name" maxLength={60} autoFocus {...field('name')} />}
              <TextField
                label={t('Usuario')} autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                required maxLength={32} autoFocus={!setup} {...field('username')}
              />
              <TextField
                label={t('Contraseña')} type="password" required {...field('password')}
                autoComplete={setup ? 'new-password' : 'current-password'}
                minLength={setup ? 8 : undefined} hint={setup ? t('Al menos 8 caracteres.') : undefined}
              />
              {error && <p role="alert" style={ERROR}>{error}</p>}
              <Button type="submit" size="lg" disabled={busy} full>
                {busy ? t('Un momento…') : setup ? t('Crear cuenta y empezar') : t('Entrar')}
              </Button>
            </form>
          </>
        )}
      </div>
    </main>
  );
}

const PAGE = {
  minHeight: '100dvh', display: 'flex', alignItems: 'center', justifyContent: 'center',
  padding: 'var(--space-6) var(--gutter-mobile)',
};
const CARD = {
  width: '100%', maxWidth: 420, display: 'flex', flexDirection: 'column', alignItems: 'center',
  gap: 'var(--space-5)', padding: 'var(--space-8) var(--space-6)', textAlign: 'center',
  background: 'var(--surface-1)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-xl)',
};
const H1 = { fontSize: 'var(--text-2xl, 24px)', fontWeight: 'var(--weight-extrabold, 800)', letterSpacing: 'var(--tracking-tight)', color: 'var(--text-primary)', margin: 0 };
const LEAD = { fontSize: 'var(--text-sm)', color: 'var(--text-secondary)', lineHeight: 1.55, margin: 0 };
const ERROR = { margin: 0, fontSize: 'var(--text-sm)', color: 'var(--danger-text)', textAlign: 'left' };
