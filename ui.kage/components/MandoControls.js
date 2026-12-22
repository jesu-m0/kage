'use client';

// The mando's control cluster (phone side, Phase 11.1), shared by /mando and the
// delegated watch page. Everything renders from the MERGED view state (useMando:
// TV report + pending intents), so a tap flips its button instantly and the TV's
// report confirms it a poll later — no flip-flopping while a command is in flight.
//
// Volume is sent as an ABSOLUTE set_volume computed from the displayed value, not
// a delta: what the phone shows after the tap is exactly what the TV is about to
// be, and rapid taps stack predictably (50 → 60 → 70). The mute button always
// wears the muted-speaker icon (it used to share volume-2 with "subir volumen")
// and lights up while muted; vol ± are plain −/+ next to a live percentage bar.
//
// `zap` ({ prev, next }, each a function or null) adds «Canal anterior / Canal siguiente» above the
// transport row — the most basic thing a remote does. They carry WORDS, not bare icons: not everyone
// decodes unlabeled icons. Omitted (the delegated watch page) → no such row.

import { Icon } from '@/components/ds';
import { t } from '@/lib/i18n';

const STEP = 0.1;
const clamp01 = (x) => Math.min(1, Math.max(0, x));

export default function MandoControls({ state, send, disabled = false, zap = null }) {
  const paused = !!state?.paused;
  const muted = !!state?.muted;
  const volume = typeof state?.volume === 'number' ? clamp01(state.volume) : null;

  const stepVolume = (dir) => {
    const from = volume == null ? 1 : volume;
    const target = clamp01(Math.round((from + dir * STEP) * 100) / 100);
    if (muted) send('set_muted', { muted: false }, { muted: false }); // vol keys unmute, like a real TV
    send('set_volume', { value: target }, { volume: target });
  };

  return (
    <div>
      {zap && (
        <div style={ZAP_ROW}>
          <ZapBtn label={t('Canal anterior')} onClick={zap.prev} disabled={disabled || !zap.prev} />
          <ZapBtn label={t('Canal siguiente')} next onClick={zap.next} disabled={disabled || !zap.next} />
        </div>
      )}
      <div style={ROW}>
        <ControlBtn icon="volume-x" label={muted ? t('Quitar el silencio') : t('Silenciar')}active={muted}
          disabled={disabled} onClick={() => send('set_muted', { muted: !muted }, { muted: !muted })} />
        <ControlBtn icon="minus" label={t('Bajar volumen')}disabled={disabled || volume === 0} onClick={() => stepVolume(-1)} />
        <ControlBtn icon={paused ? 'play' : 'pause'} label={paused ? t('Reproducir') : t('Pausar')}big
          disabled={disabled} onClick={() => send('toggle_play', {}, { paused: !paused })} />
        <ControlBtn icon="plus" label={t('Subir volumen')}disabled={disabled || volume === 1} onClick={() => stepVolume(1)} />
        <ControlBtn icon="refresh" label={t('Reintentar')}disabled={disabled} onClick={() => send('retry')} />
      </div>

      {volume != null && !disabled && (
        <div style={VOL_ROW}>
          <Icon name={muted ? 'volume-x' : volume > 0.5 ? 'volume-2' : 'volume-1'} size={14}
            style={{ color: muted ? 'var(--text-muted)' : 'var(--text-secondary)' }} />
          <div style={TRACK} role="meter" aria-label={t('Volumen de la TV')}aria-valuenow={Math.round(volume * 100)} aria-valuemin={0} aria-valuemax={100}>
            <div style={{ ...FILL, width: `${volume * 100}%`, background: muted ? 'var(--text-muted)' : 'var(--accent)', opacity: muted ? 0.45 : 1 }} />
          </div>
          <span style={VOL_TEXT}>{muted ? t('silencio') : `${Math.round(volume * 100)}%`}</span>
        </div>
      )}
    </div>
  );
}

function ControlBtn({ icon, label, onClick, big = false, active = false, disabled = false }) {
  const size = big ? 68 : 52;
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={big ? undefined : active}
      title={label}
      disabled={disabled}
      onClick={onClick}
      style={{
        width: size, height: size, borderRadius: '50%', flexShrink: 0,
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.4 : 1,
        background: big ? 'var(--accent)' : active ? 'var(--accent-subtle)' : 'var(--surface-2)',
        color: big ? 'var(--on-accent)' : active ? 'var(--text-accent)' : 'var(--text-primary)',
        border: big ? 'none' : `1px solid ${active ? 'color-mix(in srgb, var(--accent) 45%, transparent)' : 'var(--border-default)'}`,
        WebkitTapHighlightColor: 'transparent',
      }}
    >
      <Icon name={icon} size={big ? 28 : 20} />
    </button>
  );
}

// «‹ Canal anterior» / «Canal siguiente ›». There is no left chevron in the icon set: the right one,
// turned around.
function ZapBtn({ label, next = false, onClick, disabled }) {
  const chev = <Icon name="chevron-right" size={18} style={next ? undefined : { transform: 'rotate(180deg)' }} />;
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      style={{
        flex: 1, minWidth: 0, height: 48, padding: '0 10px', borderRadius: 'var(--radius-pill)',
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6,
        cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.4 : 1,
        background: 'var(--surface-2)', color: 'var(--text-primary)', border: '1px solid var(--border-default)',
        fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-semibold)', whiteSpace: 'nowrap',
        WebkitTapHighlightColor: 'transparent',
      }}
    >
      {!next && chev}
      {label}
      {next && chev}
    </button>
  );
}

const ZAP_ROW = { display: 'flex', gap: 10, marginTop: 'var(--space-5)' };
const ROW = { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, marginTop: 'var(--space-5)' };
const VOL_ROW = { display: 'flex', alignItems: 'center', gap: 10, marginTop: 'var(--space-4)', padding: '0 6px' };
const TRACK = { flex: 1, height: 5, borderRadius: 3, background: 'var(--surface-3)', overflow: 'hidden' };
const FILL = { height: '100%', borderRadius: 3, transition: 'width .25s ease, background .25s ease' };
const VOL_TEXT = { fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text-secondary)', minWidth: 52, textAlign: 'right' };
