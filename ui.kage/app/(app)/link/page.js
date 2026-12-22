'use client';

// Approve a TV sign-in (/link) — the phone half of the device flow started at
// /tv-login. Inside (app) on purpose: RequireAuth guarantees whoever lands here is
// signed in (an anonymous phone bounces to the login and comes back with the ?code
// intact, since loginUrl() returns to the full current URL). The consent
// screen always shows WHICH device asked and echoes the code so the user can check
// it against the TV — approving blindly would hand a 90-day session to a stranger.

import { Suspense, useCallback, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { deviceApi, useAuth } from '@/lib/auth';
import { Icon, Button } from '@/components/ds';
import { t, tx } from '@/lib/i18n';

export default function LinkPage() {
  return (
    // Next 14 requires a Suspense boundary around useSearchParams to build.
    <Suspense fallback={<main style={PAGE}><div className="kage-spinner" /></main>}>
      <LinkInner />
    </Suspense>
  );
}

function LinkInner() {
  const router = useRouter();
  const params = useSearchParams();
  const base = deviceApi(useAuth().info);
  const urlCode = params.get('code') || '';

  const [code, setCode] = useState(urlCode);
  const [phase, setPhase] = useState(urlCode ? 'checking' : 'input');
  // input | checking | confirm | busy | approved | denied | notfound | used | error
  const [device, setDevice] = useState(null); // { label }

  const lookup = useCallback(async (c) => {
    setPhase('checking');
    try {
      const res = await fetch(`${base}/auth/device?user_code=${encodeURIComponent(c)}`, { credentials: 'include' });
      if (res.status === 404) { setPhase('notfound'); return; }
      if (!res.ok) throw new Error('lookup failed');
      const body = await res.json();
      setDevice({ label: body.device_label });
      setPhase('confirm');
    } catch {
      setPhase('error');
    }
  }, [base]);

  useEffect(() => { if (urlCode) lookup(urlCode); }, [urlCode, lookup]);

  async function decide(decision) {
    setPhase('busy');
    try {
      const res = await fetch(`${base}/auth/device/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ user_code: code, decision }),
      });
      if (res.status === 409) { setPhase('used'); return; }
      if (res.status === 404 || res.status === 410) { setPhase('notfound'); return; }
      if (!res.ok) throw new Error('approve failed');
      setPhase(decision === 'deny' ? 'denied' : 'approved');
    } catch {
      setPhase('error');
    }
  }

  return (
    <main style={PAGE}>
      <div style={CARD}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 14 }}>
          <Icon name="smartphone" size={34} style={{ color: 'var(--text-secondary)' }} />
          <Icon name="link" size={22} style={{ color: 'var(--text-muted)' }} />
          <Icon name="tv" size={40} style={{ color: 'var(--text-accent)' }} />
        </div>

        <h1 style={H1}>{t('Autorizar una TV')}</h1>

        {phase === 'input' && (
          <>
            <p style={LEAD}>{t('Escribe el código que muestra la TV.')}</p>
            <input
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="XXXX-XXXX"
              maxLength={9}
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              style={CODE_INPUT}
              data-testid="code-input"
            />
            <Button size="lg" icon="check" onClick={() => code.trim() && lookup(code.trim())} disabled={!code.trim()} full>
              {t('Buscar la TV')}
            </Button>
          </>
        )}

        {(phase === 'checking' || phase === 'busy') && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: 'var(--text-muted)' }}>
            <div className="kage-spinner" />
            <span>{phase === 'checking' ? t('Comprobando el código…') : t('Enviando…')}</span>
          </div>
        )}

        {phase === 'confirm' && device && (
          <>
            <p style={LEAD}>
              {tx('{device} quiere entrar en Kage con tu cuenta. Comprueba que este código es el que muestra la TV:', {
                device: <strong style={{ color: 'var(--text-primary)' }}>«{device.label}»</strong>,
              })}
            </p>
            <div style={CODE_ECHO} data-testid="code-echo">{code}</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', width: '100%' }}>
              <Button size="lg" icon="check" onClick={() => decide('approve')} full>{t('Autorizar esta TV')}</Button>
              <Button size="lg" variant="secondary" icon="x" onClick={() => decide('deny')} full>{t('No es mi TV')}</Button>
            </div>
          </>
        )}

        {phase === 'approved' && (
          <>
            <div style={STATUS_ROW}>
              <span style={DOT} />
              <span style={{ color: 'var(--text-accent)', fontWeight: 'var(--weight-bold)' }}>{t('TV autorizada')}</span>
            </div>
            <p style={LEAD}>{t('Listo — la TV entrará sola en unos segundos. Ya puedes volver al sofá.')}</p>
            <Button size="lg" icon="home" onClick={() => router.push('/')} full>{t('Ir al inicio')}</Button>
          </>
        )}

        {phase === 'denied' && (
          <>
            <p style={LEAD}>{t('Acceso rechazado. La TV mostrará que se ha cancelado.')}</p>
            <Button size="lg" icon="home" onClick={() => router.push('/')} full>{t('Ir al inicio')}</Button>
          </>
        )}

        {phase === 'notfound' && (
          <>
            <p style={LEAD}>{t('Ese código no existe o ha caducado. Genera uno nuevo en la TV y vuelve a intentarlo.')}</p>
            <Button size="lg" icon="refresh" onClick={() => { setCode(''); setPhase('input'); }} full>{t('Probar con otro código')}</Button>
          </>
        )}

        {phase === 'used' && (
          <>
            <p style={LEAD}>{t('Ese código ya se ha usado. Si la TV sigue sin entrar, genera uno nuevo desde ella.')}</p>
            <Button size="lg" icon="refresh" onClick={() => { setCode(''); setPhase('input'); }} full>{t('Probar con otro código')}</Button>
          </>
        )}

        {phase === 'error' && (
          <>
            <p style={LEAD}>{t('No se ha podido comprobar el código. Inténtalo de nuevo.')}</p>
            <Button size="lg" icon="refresh" onClick={() => (device ? setPhase('confirm') : lookup(code))} full>{t('Reintentar')}</Button>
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
  width: '100%', maxWidth: 460, display: 'flex', flexDirection: 'column', alignItems: 'center',
  gap: 'var(--space-5)', padding: 'var(--space-8) var(--space-6)', textAlign: 'center',
  background: 'var(--surface-1)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-xl)',
};
const H1 = { fontSize: 'var(--text-2xl, 24px)', fontWeight: 'var(--weight-extrabold, 800)', letterSpacing: 'var(--tracking-tight)', color: 'var(--text-primary)', margin: 0 };
const LEAD = { fontSize: 'var(--text-sm)', color: 'var(--text-secondary)', lineHeight: 1.55, margin: 0, maxWidth: 380 };
const CODE_INPUT = {
  height: 54, width: '100%', padding: '0 14px', textAlign: 'center',
  fontFamily: 'var(--font-mono, ui-monospace, monospace)', fontSize: 'var(--text-xl, 20px)',
  fontWeight: 'var(--weight-bold, 700)', letterSpacing: '.14em', textTransform: 'uppercase',
  borderRadius: 'var(--radius-md)', border: '1px solid var(--border-default)',
  background: 'var(--surface-2)', color: 'var(--text-primary)', outline: 'none',
};
const CODE_ECHO = {
  fontFamily: 'var(--font-mono, ui-monospace, monospace)', fontSize: 'var(--text-xl, 20px)',
  fontWeight: 'var(--weight-extrabold, 800)', letterSpacing: '.14em', color: 'var(--text-primary)',
  padding: '8px 16px', borderRadius: 'var(--radius-md)', background: 'var(--surface-2)',
  border: '1px solid var(--border-default)',
};
const STATUS_ROW = { display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--text-base)' };
const DOT = { width: 9, height: 9, borderRadius: '50%', background: 'var(--accent)', boxShadow: '0 0 8px var(--accent)' };
