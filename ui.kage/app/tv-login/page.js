'use client';

// TV sign-in (/tv-login) — the pre-auth pairing screen (device flow). Lives OUTSIDE
// the (app) group on purpose: RequireAuth would bounce an anonymous TV to the typed
// login, which is exactly what this screen replaces. The TV asks for a pairing (to the
// hub or to Kage itself: lib/auth.js, deviceApi), shows the short code + QR, and polls until someone approves from a phone
// at /link. The approved poll response sets the 90-day session cookie; a hard
// navigation to / then remounts AuthProvider with the fresh cookie.

import { useCallback, useEffect, useRef, useState } from 'react';
import { deviceApi, loginUrl, useAuth } from '@/lib/auth';
import { homePath } from '@/lib/tvShell';
import { Icon, Button } from '@/components/ds';
import QRCode from '@/components/QRCode';
import { t, tx } from '@/lib/i18n';

export default function TvLoginPage() {
  const auth = useAuth();
  const base = deviceApi(auth.info);
  const canPair = auth.status === 'anon' && (auth.info?.mode === 'hub' || auth.info?.mode === 'local') && !auth.info.setup;
  const [pairing, setPairing] = useState(null); // { deviceCode, userCode, interval }
  const [phase, setPhase] = useState('starting'); // starting | waiting | denied | error
  const [remaining, setRemaining] = useState(0); // seconds until the code expires
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true; // reset on remount (StrictMode double-mounts in dev)
    return () => { aliveRef.current = false; };
  }, []);

  // Already signed in (or just approved): the TV doesn't need pairing, go home — the
  // TV list (/tv) on a TV, the web's Inicio anywhere else. `replace`, not `href`: this
  // screen must not stay in the history, or Atrás on the TV list would land here and
  // bounce straight back to the list (the APK's Atrás is a plain history goBack()).
  useEffect(() => {
    if (auth.status === 'authed') window.location.replace(homePath());
  }, [auth.status]);

  const start = useCallback(async () => {
    setPhase('starting');
    let label = 'TV';
    try { label = localStorage.getItem('kage:tv:name') || 'TV'; } catch { /* ignore */ }
    try {
      const res = await fetch(`${base}/auth/device/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ device_label: label }),
      });
      if (!res.ok) throw new Error('start failed');
      const body = await res.json();
      if (!aliveRef.current) return;
      setPairing({ deviceCode: body.device_code, userCode: body.user_code, interval: body.interval || 5 });
      setRemaining(body.expires_in || 600);
      setPhase('waiting');
    } catch {
      if (aliveRef.current) setPhase('error');
    }
  }, [base]);

  // Not before knowing who to ask (and that there is something to pair with).
  useEffect(() => { if (canPair) start(); }, [canPair, start]);

  // Countdown; a code about to die is replaced seamlessly with a fresh one.
  useEffect(() => {
    if (phase !== 'waiting') return undefined;
    const timer = setInterval(() => setRemaining((s) => s - 1), 1000);
    return () => clearInterval(timer);
  }, [phase]);
  useEffect(() => {
    if (phase === 'waiting' && remaining <= 3) start();
  }, [phase, remaining, start]);

  // The poll loop: a setTimeout chain (like lib/remoteControl.js), never setInterval,
  // so a slow response can't pile requests up.
  useEffect(() => {
    if (phase !== 'waiting' || !pairing) return undefined;
    let alive = true;
    let timer = null;
    const tick = async () => {
      let waitS = pairing.interval;
      try {
        const res = await fetch(`${base}/auth/device/poll`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ device_code: pairing.deviceCode }),
        });
        const body = await res.json().catch(() => ({}));
        if (!alive) return;
        if (body.status === 'approved') {
          window.location.replace(homePath()); // cookie is set — remount the app authed
          return;
        }
        if (body.status === 'denied') { setPhase('denied'); return; }
        if (res.status === 410) { start(); return; } // expired server-side: fresh code
        if (body.status === 'slow_down') waitS = pairing.interval + 2;
      } catch { /* transient network error: just poll again */ }
      if (alive) timer = setTimeout(tick, waitS * 1000);
    };
    timer = setTimeout(tick, pairing.interval * 1000);
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, [phase, pairing, start, base]);

  const linkHost = typeof window !== 'undefined' ? window.location.host : '';
  const linkUrl = typeof window !== 'undefined'
    ? `${window.location.origin}/link?code=${encodeURIComponent(pairing?.userCode || '')}`
    : '';

  return (
    <main style={PAGE}>
      <div style={CARD}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 14 }}>
          <Icon name="smartphone" size={34} style={{ color: 'var(--text-secondary)' }} />
          <Icon name="link" size={22} style={{ color: 'var(--text-muted)' }} />
          <Icon name="tv" size={40} style={{ color: 'var(--text-accent)' }} />
        </div>

        <h1 suppressHydrationWarning style={H1}>{t('Entrar en esta TV')}</h1>

        {(phase === 'error' || auth.status === 'offline') && (
          <>
            <p style={LEAD}>{t('Kage no responde. Comprueba la conexión de la TV.')}</p>
            <Button size="lg" icon="refresh" onClick={canPair ? start : auth.refresh} full>{t('Reintentar')}</Button>
          </>
        )}

        {/* A brand-new Kage: nobody could approve this TV yet. */}
        {auth.info?.setup && (
          <>
            <p style={LEAD}>
              {tx('Kage está recién instalado. Abre {address} en el móvil o el ordenador, crea tu cuenta y vuelve aquí.', {
                address: <strong style={{ color: 'var(--text-primary)' }}>{linkHost}</strong>,
              })}
            </p>
            <Button size="lg" icon="check" onClick={auth.refresh} full>{t('Ya está')}</Button>
          </>
        )}

        {auth.status === 'anon' && auth.info?.mode === 'proxy' && (
          <p style={LEAD}>{t('El proxy que protege Kage no ha enviado tu usuario. Entra por su dirección, no directamente.')}</p>
        )}

        {phase === 'denied' && (
          <>
            <p style={LEAD}>{t('El acceso se ha rechazado desde el móvil.')}</p>
            <Button size="lg" icon="refresh" onClick={start} full>{t('Generar nuevo código')}</Button>
          </>
        )}

        {phase === 'starting' && (canPair || auth.status === 'loading') && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: 'var(--text-muted)' }}>
            <div className="kage-spinner" />
            <span suppressHydrationWarning>{t('Generando código…')}</span>
          </div>
        )}

        {phase === 'waiting' && pairing && (
          <>
            <p style={LEAD}>
              {tx('Escanea el QR con tu móvil, o abre {address} y escribe el código.', {
                address: <strong style={{ color: 'var(--text-primary)' }}>{linkHost}/link</strong>,
              })}
            </p>

            <QRCode value={linkUrl} size={200} />

            <div style={CODE} data-testid="user-code">{pairing.userCode}</div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: 'var(--text-muted)', fontSize: 'var(--text-sm)' }}>
              <div className="kage-spinner" />
              <span>{t('Esperando confirmación · caduca en {time}', { time: formatRemaining(remaining) })}</span>
            </div>
          </>
        )}

        {canPair && (
          <button type="button" style={FALLBACK} onClick={() => { window.location.href = auth.info.mode === 'local' ? '/login?teclado=1' : loginUrl(auth.info); }}>
            {t('Prefiero iniciar sesión aquí con mi cuenta')}
          </button>
        )}
      </div>
    </main>
  );
}

function formatRemaining(s) {
  const clamped = Math.max(0, s | 0);
  return `${Math.floor(clamped / 60)}:${String(clamped % 60).padStart(2, '0')}`;
}

const PAGE = {
  minHeight: '100dvh', display: 'flex', alignItems: 'center', justifyContent: 'center',
  padding: 'var(--space-6) var(--gutter-mobile)',
};
const CARD = {
  width: '100%', maxWidth: 460, display: 'flex', flexDirection: 'column', alignItems: 'center',
  gap: 'var(--space-5)', padding: 'var(--space-8) var(--space-6)', textAlign: 'center',
  background: 'var(--surface-1)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-xl)',
};
const H1 = { fontSize: 'var(--text-2xl, 24px)', fontWeight: 'var(--weight-extrabold, 800)', letterSpacing: 'var(--tracking-tight)', color: 'var(--text-primary)', margin: 0 };
const LEAD = { fontSize: 'var(--text-sm)', color: 'var(--text-secondary)', lineHeight: 1.55, margin: 0, maxWidth: 380 };
const CODE = {
  fontFamily: 'var(--font-mono, ui-monospace, monospace)', fontSize: 'clamp(28px, 6vw, 44px)',
  fontWeight: 'var(--weight-extrabold, 800)', letterSpacing: '.14em', color: 'var(--text-primary)',
  padding: '10px 18px', borderRadius: 'var(--radius-md)', background: 'var(--surface-2)',
  border: '1px solid var(--border-default)',
};
const FALLBACK = {
  background: 'none', border: 'none', cursor: 'pointer', padding: 4,
  color: 'var(--text-muted)', fontSize: 'var(--text-xs)', textDecoration: 'underline',
};
