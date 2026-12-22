'use client';

import { useMemo, useRef } from 'react';
import { clock as fmtClock, t } from '@/lib/i18n';

// AHORA/LUEGO strip content: current programme (title · horario + thin progress) and the next
// one. Times come from the snapshot's server clock; the offset vs Date.now() is sampled per
// payload (same idiom as /guia) so a device with a skewed clock still paints honest progress.
// Shared by the channel page (/watch/[id]) and the TV overlay (/tv/watch/[id], `large`).
export default function NowNext({ entry, serverNow, large = false }) {
  const offsetRef = useRef(0);
  useMemo(() => { if (serverNow) offsetRef.current = serverNow - Date.now(); }, [serverNow]);
  const now = Date.now() + offsetRef.current;
  const cur = entry.now;
  const next = entry.next;
  const progress = cur ? Math.max(0, Math.min(1, (now - cur.start) / (cur.stop - cur.start))) : 0;
  const size = large ? SIZES.large : SIZES.base;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: large ? 10 : 9 }}>
      {cur ? (
        <>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 9, minWidth: 0 }}>
            <span style={{ ...EPG_TAG, fontSize: size.tag }}>{t('Ahora')}</span>
            <span style={{ flex: 1, minWidth: 0, fontSize: size.title, fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{cur.title}</span>
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: size.time, color: 'var(--text-secondary)', whiteSpace: 'nowrap', flexShrink: 0 }}>{fmtClock(cur.start)}–{fmtClock(cur.stop)}</span>
          </div>
          <div style={{ height: large ? 4 : 3, borderRadius: 'var(--radius-pill)', background: 'var(--surface-3)', overflow: 'hidden' }}>
            <div style={{ height: '100%', width: `${Math.round(progress * 100)}%`, background: 'var(--accent)' }} />
          </div>
        </>
      ) : (
        <div style={{ fontSize: size.title, color: 'var(--text-muted)' }}>
          {next ? t('Ahora nada programado') : t('Sin programación en la guía')}
        </div>
      )}
      {next && (
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 9, minWidth: 0 }}>
          <span style={{ ...EPG_TAG_NEXT, fontSize: size.tag }}>{t('Luego')}</span>
          <span style={{ flex: 1, minWidth: 0, fontSize: size.title, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{next.title}</span>
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: size.time, color: 'var(--text-muted)', whiteSpace: 'nowrap', flexShrink: 0 }}>{fmtClock(next.start)}</span>
        </div>
      )}
    </div>
  );
}

// `large` is the TV overlay (960×540 canvas read from the sofa): one step up on every size.
const SIZES = {
  base: { tag: 9, title: 'var(--text-sm)', time: 'var(--text-xs)' },
  large: { tag: 11, title: 17, time: 14 },
};

// AHORA/LUEGO pills — accent for the live one, muted for the next.
const EPG_TAG = { fontFamily: 'var(--font-mono)', fontWeight: 700, letterSpacing: '.08em', textTransform: 'uppercase', color: 'var(--text-accent)', background: 'var(--accent-subtle)', padding: '3px 8px', borderRadius: 'var(--radius-sm)', flexShrink: 0 };
const EPG_TAG_NEXT = { ...EPG_TAG, color: 'var(--text-muted)', background: 'var(--surface-3)' };
