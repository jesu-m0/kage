'use client';

// Vincular (/tv/vincular) — the pairing screen for a DESKTOP browser acting as a TV
// (Phase 11; moved from /tv when /tv became the TV home, Modo TV fase 1). One big tap
// links this browser as a controllable device: that tap is ALSO the user gesture that
// lets us go fullscreen and unlocks autoplay for later remote-driven video.play().
// The APK doesn't come here: it needs no gesture, so /tv links it automatically.
// While linked, the RemoteControlProvider (mounted at the (tv) layout) keeps obeying
// the phone from every page, so this screen is just enrol/status/unlink — not a player.

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useRemoteControl } from '@/lib/remoteControl';
import { Icon, Button } from '@/components/ds';
import { t, tx } from '@/lib/i18n';

const DEFAULT_NAME = t('TV salón');

export default function TvPage() {
  const router = useRouter();
  const remote = useRemoteControl();
  const [name, setName] = useState(DEFAULT_NAME);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  // Prefill with the name of a previous link so re-enrolling keeps the identity.
  useEffect(() => {
    try { const prev = localStorage.getItem('kage:tv:name'); if (prev) setName(prev); } catch { /* ignore */ }
  }, []);

  async function link() {
    setBusy(true); setError(null);
    // The one real user gesture on the TV: spend it on fullscreen before anything async.
    try { document.documentElement.requestFullscreen?.().catch(() => {}); } catch { /* ignore */ }
    try {
      await remote.enable(name);
    } catch {
      setError(t('No se ha podido vincular. Comprueba la conexión e inténtalo otra vez.'));
    } finally {
      setBusy(false);
    }
  }

  async function unlink() {
    setBusy(true);
    try { await remote.disable(); } finally { setBusy(false); }
    try { document.exitFullscreen?.().catch(() => {}); } catch { /* ignore */ }
  }

  return (
    <main style={PAGE}>
      <div style={CARD}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 14 }}>
          <Icon name="tv" size={40} style={{ color: 'var(--text-accent)' }} />
          <Icon name="link" size={22} style={{ color: 'var(--text-muted)' }} />
          <Icon name="smartphone" size={34} style={{ color: 'var(--text-secondary)' }} />
        </div>

        <h1 style={H1}>{t('Modo TV')}</h1>

        {!remote?.enabled ? (
          <>
            <p style={LEAD}>
              {t('Vincula esta pantalla con tu móvil y úsalo como mando: cambia de canal, pausa y ajusta el volumen sin tocar el navegador de la TV.')}
            </p>
            <label style={LABEL}>
              {t('Nombre de esta TV')}
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={40}
                style={INPUT}
              />
            </label>
            <Button size="lg" icon="link" onClick={link} disabled={busy} full>
              {busy ? t('Vinculando…') : t('Vincular con el móvil')}
            </Button>
            {error && <p style={{ color: 'var(--danger-text)', fontSize: 'var(--text-sm)', margin: 0 }}>{error}</p>}
          </>
        ) : (
          <>
            <div style={STATUS_ROW}>
              <span style={DOT} />
              <span style={{ color: 'var(--text-accent)', fontWeight: 'var(--weight-bold)' }}>{t('Vinculada')}</span>
              <span style={{ color: 'var(--text-muted)' }}>· {remote.deviceName}</span>
            </div>
            <p style={LEAD}>
              {tx('Abre {address} en tu móvil para tomar el control. Esta TV seguirá obedeciendo al mando desde cualquier pantalla.', {
                address: <strong style={{ color: 'var(--text-primary)' }}>{window.location.host}/mando</strong>,
              })}
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', width: '100%' }}>
              <Button size="lg" icon="home" onClick={() => router.push('/tv')} full>
                {t('Ir a la lista de canales')}
              </Button>
              <Button size="lg" variant="secondary" icon="x" onClick={unlink} disabled={busy} full>
                {t('Desvincular')}
              </Button>
            </div>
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
const LABEL = {
  display: 'flex', flexDirection: 'column', gap: 8, width: '100%', textAlign: 'left',
  fontSize: 'var(--text-xs)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-muted)',
  textTransform: 'uppercase', letterSpacing: '.06em',
};
const INPUT = {
  height: 46, padding: '0 14px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-default)',
  background: 'var(--surface-2)', color: 'var(--text-primary)', fontSize: 'var(--text-base)', outline: 'none', width: '100%',
};
const STATUS_ROW = { display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--text-base)' };
const DOT = { width: 9, height: 9, borderRadius: '50%', background: 'var(--accent)', boxShadow: '0 0 8px var(--accent)' };
