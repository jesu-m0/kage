'use client';

import { Icon, ThumbFill } from '@/components/ds';
import { t } from '@/lib/i18n';

// Un canal en una línea: miniatura, nombre y, debajo, lo que más ayude a reconocerlo — lo que echa
// ahora si la Guía lo sabe, y si no su sección. Es la fila de los resultados de búsqueda y de las
// listas (Explorar en modo lista, el Mando), para que un canal se vea igual en todas partes.
//
//   channel   el canal (forma pública de /catalog: id, title, thumbnail, probe, sources…)
//   sub       texto de la segunda línea; si no se pasa: «Ahora · <programa>» o la sección
//   now       título del programa en emisión (useChannels().nowTitle(id)), opcional
//   trailing  nodo a la derecha en lugar de la flecha (p. ej. «✓ enviado» en el Mando)
//   first     primera fila de una lista con separadores (sin borde arriba)
const isWorking = (it) => (it.probe?.alive || 0) > 0;

export default function ChannelRow({ channel, sub, now, trailing, first = false, onClick }) {
  const line = sub !== undefined ? sub : (now ? `${t('Ahora')} · ${now}` : t(channel.category) || null);
  return (
    <button type="button" onClick={onClick} style={{ ...ROW, borderTop: first ? 'none' : '1px solid var(--border-subtle)' }}>
      <span style={THUMB}>
        <ThumbFill thumbnail={channel.thumbnail} emptyIconSize={16} />
      </span>
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={TITLE}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{channel.title}</span>
          {isWorking(channel) && <span style={DOT} title={t('Comprobado hace poco: funciona')} />}
        </span>
        {line && <span style={SUB}>{line}</span>}
      </span>
      {trailing !== undefined ? trailing : <Icon name="chevron-right" size={18} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />}
    </button>
  );
}

const ROW = {
  display: 'flex', alignItems: 'center', gap: 12, width: '100%', minHeight: 60, textAlign: 'left',
  padding: '10px 12px', background: 'transparent', cursor: 'pointer', border: 'none',
  fontFamily: 'var(--font-sans)', WebkitTapHighlightColor: 'transparent',
};
const THUMB = {
  position: 'relative', width: 68, height: 40, borderRadius: 8, overflow: 'hidden', flexShrink: 0,
  background: 'var(--surface-2)', display: 'grid', placeItems: 'center',
};
const TITLE = {
  display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, whiteSpace: 'nowrap',
  fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-primary)',
};
const DOT = { width: 7, height: 7, borderRadius: '50%', background: 'var(--accent)', flexShrink: 0 };
const SUB = {
  display: 'block', marginTop: 2, fontSize: 'var(--text-xs)', color: 'var(--text-muted)',
  whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
};
