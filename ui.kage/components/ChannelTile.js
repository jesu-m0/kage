'use client';

import { ThumbFill } from '@/components/ds';
import { t } from '@/lib/i18n';

// Un canal en pequeño, para rejillas donde caben muchos de un vistazo (Favoritos en Inicio y en el
// Mando): miniatura 16:9, nombre y, si se sabe, lo que echa ahora. Es la hermana menor de
// ChannelCard — sin corazón ni píldoras, que a 110 px de ancho no caben; «funciona» es un punto
// verde en la esquina. Un único <button>.
//
//   channel   el canal (forma pública: id, title, thumbnail, probe…)
//   now       título del programa en emisión (useChannels().nowTitle(id)), opcional
//   active    es el que está puesto ahora (p. ej. en la tele): borde y nombre en verde
//   note      texto que sustituye a la línea de programa (p. ej. «enviado»)
export default function ChannelTile({ channel, now, active = false, note, onClick }) {
  const working = (channel.probe?.alive || 0) > 0;
  const line = note || now || null;
  return (
    <button type="button" onClick={onClick} style={TILE} aria-pressed={active}>
      <span style={{ ...THUMB, borderColor: active ? 'var(--accent)' : 'var(--border-subtle)' }}>
        <ThumbFill thumbnail={channel.thumbnail} emptyIconSize={20} />
        {working && <span style={DOT} title={t('Comprobado hace poco: funciona')} />}
      </span>
      <span style={{ ...NAME, color: active ? 'var(--text-accent)' : 'var(--text-primary)' }}>{channel.title}</span>
      {line && <span style={{ ...LINE, color: note ? 'var(--text-accent)' : 'var(--text-muted)' }}>{line}</span>}
    </button>
  );
}

const TILE = {
  display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: 6, width: '100%', minWidth: 0, padding: 0,
  overflow: 'hidden', // + stretch: sin él las líneas miden lo que su texto y pisan la tesela de al lado
  background: 'transparent', border: 'none', cursor: 'pointer', textAlign: 'left',
  fontFamily: 'var(--font-sans)', WebkitTapHighlightColor: 'transparent',
};
const THUMB = {
  position: 'relative', display: 'block', width: '100%', aspectRatio: '16 / 9', overflow: 'hidden',
  borderRadius: 'var(--radius-md)', background: 'var(--surface-2)', border: '1px solid var(--border-subtle)',
};
const DOT = {
  position: 'absolute', top: 7, left: 7, width: 8, height: 8, borderRadius: '50%',
  background: 'var(--accent)', boxShadow: '0 0 0 2px rgba(13,10,11,0.72)',
};
const NAME = {
  display: 'block', fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-semibold)', letterSpacing: 'var(--tracking-tight)',
  whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', paddingInline: 2,
};
const LINE = {
  display: 'block', marginTop: -3, fontSize: 'var(--text-xs)',
  whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', paddingInline: 2,
};
