'use client';

import ChannelRow from '@/components/ChannelRow';
import { EmptyState } from '@/components/ds';
import { t } from '@/lib/i18n';

// Los resultados de buscar un canal, iguales en Inicio, Explorar y el Mando: una lista de filas
// (más rápida de leer que una rejilla de tarjetas cuando buscas UN canal por su nombre).
//
//   results   lo que devuelve searchChannels() de lib/search.js: [{ it, why, meta }]
//   query     lo escrito, para el mensaje de «sin resultados»
//   onPick    (canal) => void — abrirlo, o mandarlo a la tele
//   nowTitle  (id) => título en emisión | undefined   (useChannels().nowTitle)
//   trailing  (canal) => nodo | undefined — sustituye la flecha de esa fila
//   limit     máximo de filas (por defecto todas)
export default function SearchResults({ results, query, onPick, nowTitle, trailing, limit }) {
  if (!results.length) {
    return <EmptyState icon="search" title={t('Sin resultados')} message={t('No hay ningún canal que coincida con «{query}».', { query })} />;
  }
  const shown = limit ? results.slice(0, limit) : results;
  return (
    <div style={{ border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-lg)', overflow: 'hidden', background: 'var(--surface-1)' }}>
      {shown.map(({ it, meta }, i) => (
        <ChannelRow
          key={it.id}
          channel={it}
          sub={meta}
          now={nowTitle ? nowTitle(it.id) : undefined}
          first={i === 0}
          trailing={trailing ? trailing(it) : undefined}
          onClick={() => onPick(it)}
        />
      ))}
    </div>
  );
}
