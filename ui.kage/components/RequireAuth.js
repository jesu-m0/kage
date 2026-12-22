'use client';

import { useEffect } from 'react';
import { useAuth, loginUrl } from '@/lib/auth';
import { isTvShell } from '@/lib/tvShell';
import { t } from '@/lib/i18n';
import { Button } from '@/components/ds';

// Gate for the authenticated app. Anonymous visitors are sent to wherever this Kage signs people
// in (lib/auth.js) and bounced back here. A signed-in user who can't use Kage sees a "no access"
// notice instead of a redirect loop.
// `tvLogin`: under the (tv) layout an anonymous TV (html[data-tv]) goes to /tv-login
// (code + QR) instead — a typed login is useless on a TV. That lets the APK start
// straight at /tv (one page load when already signed in, not /tv-login → /tv).
export function RequireAuth({ children, tvLogin = false }) {
  const { status, info, refresh } = useAuth();

  useEffect(() => {
    if (status !== 'anon') return;
    const url = loginUrl(info);
    if (!url) return;
    if (tvLogin && isTvShell()) window.location.replace('/tv-login');
    else window.location.href = url;
  }, [status, info, tvLogin]);

  if (status === 'authed') return children;

  if (status === 'forbidden') {
    return <Notice title={t('No tienes acceso a Kage')}>{t('Tu cuenta no tiene permiso para esta app.')}</Notice>;
  }
  if (status === 'offline') {
    return <Notice title={t('Kage no responde')} onRetry={refresh}>{t('Puede que el servidor se esté reiniciando.')}</Notice>;
  }
  if (status === 'anon' && info?.mode === 'proxy') {
    return (
      <Notice title={t('No sabemos quién eres')} onRetry={refresh}>
        {t('El proxy que protege Kage no ha enviado tu usuario. Entra por su dirección, no directamente.')}
      </Notice>
    );
  }
  return (
    <div style={centerScreen}>
      <div className="kage-spinner" />
      <span suppressHydrationWarning style={{ color: 'var(--text-muted)' }}>{t('Cargando…')}</span>
    </div>
  );
}

function Notice({ title, children, onRetry }) {
  return (
    <div style={centerScreen}>
      <div style={{ textAlign: 'center', maxWidth: 360, padding: 'var(--space-8)' }}>
        <h1 style={{ fontSize: 'var(--text-xl)', color: 'var(--text-primary)' }}>{title}</h1>
        <p style={{ margin: '8px 0 0', color: 'var(--text-secondary)' }}>{children}</p>
        {onRetry && (
          <div style={{ marginTop: 'var(--space-5)' }}>
            <Button icon="refresh" autoFocus onClick={onRetry}>{t('Reintentar')}</Button>
          </div>
        )}
      </div>
    </div>
  );
}

const centerScreen = {
  minHeight: '100dvh',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 12,
};
