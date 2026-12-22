'use client';

// Fullscreen player modal — now a thin shell around <PlayerStage> (Phase 10). Catalog/user
// channels open the channel PAGE (/watch/[id]); this modal stays for AD-HOC playback (a pasted
// link/ID, which has no id and so no page). It keeps the modal-specific bits the page doesn't
// need: the pushState/popstate close trick (so the hardware/browser back closes it) and a retry
// affordance. The actual playback (video + hls.js + phase machine) lives in PlayerStage.

import { useEffect, useRef, useState } from 'react';
import { IconButton } from '@/components/ds';
import PlayerStage from '@/components/PlayerStage';
import { t } from '@/lib/i18n';

export default function Player({ channel, onClose }) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [retryKey, setRetryKey] = useState(0);
  const [phase, setPhase] = useState('loading');

  // A history entry is pushed on open so the back button/gesture pops it; popstate is the single
  // close path. The back button and Escape just call history.back(), which fires popstate.
  useEffect(() => {
    window.history.pushState({ kagePlayer: true }, '');
    const onPop = () => onCloseRef.current();
    const onKey = (e) => { if (e.key === 'Escape') window.history.back(); };
    window.addEventListener('popstate', onPop);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  return (
    <div style={SHELL}>
      <header style={BAR}>
        <IconButton icon="arrow-left" variant="glass" label={t('Atrás')} onClick={() => window.history.back()} />
        <span style={TITLE}>{channel.title}</span>
      </header>
      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        <PlayerStage channel={channel} retryKey={retryKey} onState={({ phase: p }) => setPhase(p)} />
        {phase === 'error' && (
          <button type="button" style={RETRY_BTN} onClick={() => setRetryKey((n) => n + 1)}>{t('Reintentar')}</button>
        )}
      </div>
    </div>
  );
}

const SHELL = { position: 'fixed', inset: 0, zIndex: 60, display: 'flex', flexDirection: 'column', background: 'var(--bg-app)' };
const BAR = { display: 'flex', alignItems: 'center', gap: 'var(--space-4)', padding: 'calc(var(--space-4) + env(safe-area-inset-top, 0px)) var(--gutter-mobile) var(--space-4)' };
const TITLE = {
  fontSize: 'var(--text-md)', fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)',
  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
};
const RETRY_BTN = {
  position: 'absolute', left: '50%', bottom: '32%', transform: 'translateX(-50%)',
  display: 'inline-flex', alignItems: 'center', height: 40, padding: '0 18px',
  borderRadius: 'var(--radius-pill)', border: 'none', cursor: 'pointer',
  background: 'var(--accent)', color: 'var(--on-accent)',
  fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-semibold)',
};
