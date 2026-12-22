'use client';

import { Icon } from '@/components/ds';
import { t } from '@/lib/i18n';

// La tele vinculada, visible en TODAS las pantallas del móvil (menos /mando, que ya es el mando).
// Antes la única pista era un punto verde en la pestaña Mando: la gente navegaba por Inicio o
// Explorar, tocaba un canal y se sorprendía de que saliera en la tele — o no sabía que podía.
//
// Una barra fina pegada JUSTO encima de la TabBar. No es una quinta pestaña: no lleva icono de
// sitio ni etiqueta de pestaña, es una línea de estado (el verde solo en el puntito y el
// sobretítulo). Tocarla lleva al mando; el play/pausa es un botón aparte, hermano y no hijo, para
// no anidar botones (y para que pausar no navegue).
//
// Solo móvil (`.only-mobile`): en escritorio la barra de arriba ya enseña el nombre de la tele.
// AppChrome le pasa su propio useMando() — un segundo bucle de sondeo con otras opciones no.
//
// La TabBar suma su franja de seguridad a su altura (la app instalada en un iPhone llega hasta el borde), así
// que esta se apoya en esa misma suma. Y como las páginas solo reservan sitio para la TabBar,
// AppChrome reserva debajo de `children` el alto de esta (TV_NOW_BAR_H) mientras se ve.
export const TV_NOW_BAR_H = 52;

export default function TvNowBar({ device, state, send, onOpen }) {
  const hasChannel = !!state?.channelId;
  const paused = !!state?.paused;

  return (
    <div
      className="only-mobile"
      style={{
        position: 'fixed', left: 0, right: 0, zIndex: 39,
        bottom: 'calc(var(--tabbar-h) + env(safe-area-inset-bottom, 0px))',
        height: TV_NOW_BAR_H, display: 'flex', alignItems: 'stretch',
        background: 'color-mix(in srgb, var(--bg-app) 82%, transparent)',
        backdropFilter: 'var(--blur-md)', WebkitBackdropFilter: 'var(--blur-md)',
        borderTop: '1px solid var(--border-subtle)',
      }}
    >
      <button type="button" data-tv-now-bar onClick={onOpen} aria-label={t('Abrir el mando de {tv}', { tv: device.name })} style={MAIN}>
        <Icon name="cast" size={18} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
        <span style={{ flex: 1, minWidth: 0 }}>
          <span style={EYEBROW}>
            <span style={DOT} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{t('En {tv}', { tv: device.name })}</span>
          </span>
          <span style={TITLE}>
            {hasChannel ? (state.channelTitle || t('Canal')) : t('En el inicio · lo que abras se verá en la tele')}
          </span>
        </span>
      </button>
      {hasChannel && (
        <button
          type="button"
          aria-label={paused ? t('Reproducir en la TV') : t('Pausar la TV')}
          onClick={(e) => { e.stopPropagation(); send('toggle_play', {}, { paused: !paused }); }}
          style={PLAY}
        >
          <Icon name={paused ? 'play' : 'pause'} size={20} />
        </button>
      )}
    </div>
  );
}

const MAIN = {
  flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 12, padding: '0 6px 0 var(--gutter-mobile)',
  background: 'transparent', border: 'none', cursor: 'pointer', textAlign: 'left', fontFamily: 'var(--font-sans)',
  WebkitTapHighlightColor: 'transparent',
};
const EYEBROW = {
  display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, whiteSpace: 'nowrap',
  fontFamily: 'var(--font-mono)', fontSize: 10, fontWeight: 600, letterSpacing: '.06em',
  textTransform: 'uppercase', color: 'var(--text-accent)',
};
const DOT = { width: 6, height: 6, borderRadius: '50%', flexShrink: 0, background: 'var(--accent)', boxShadow: '0 0 6px var(--accent)' };
const TITLE = {
  display: 'block', marginTop: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
  fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-primary)',
};
const PLAY = {
  width: 52, flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
  background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--text-primary)',
  WebkitTapHighlightColor: 'transparent',
};
