'use client';

import { useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { useChannels } from '@/lib/useChannels';
import { buildTvRows, zapList } from '@/lib/tvRows';
import ChannelTile from '@/components/ChannelTile';
import { t } from '@/lib/i18n';

// «Cambiar de canal»: una tira de canales en la propia página del canal, para saltar a otro sin
// volver atrás a buscarlo. Enseña la lista a la que pertenece el canal — Favoritos si es uno de
// ellos, si no su categoría: las mismas listas por las que zapea la tele (lib/tvRows.js) —
// empezando por el siguiente, como si siguieras bajando por la lista.
//
// Componente aparte A PROPÓSITO: sus datos (catálogo, favoritos, guía) se refrescan solos, y si
// vivieran en la página re-renderizarían el subárbol del vídeo (eso daba microcortes).
// Aquí el repintado se queda en la tira.
//
// Cambia con `replace`: «Volver» desde el canal lleva a donde estabas antes de abrir el primero,
// no al canal anterior (lo mismo que hace la tele al zapear). Con una TV vinculada no hay que hacer
// nada especial: la página manda el canal nuevo a la tele al cambiar de id.
export default function ChannelHop({ currentId }) {
  const router = useRouter();
  const { favorites, recent, categories, nowTitle } = useChannels();

  const list = useMemo(() => {
    const rows = buildTvRows({ favorites, recent, categories });
    return zapList(rows, 'fav', currentId) || rows.find((r) => r.id === 'fav') || null;
  }, [favorites, recent, categories, currentId]);

  const items = useMemo(() => {
    if (!list) return [];
    const at = list.items.findIndex((it) => it.id === currentId);
    const rotated = at >= 0 ? [...list.items.slice(at + 1), ...list.items.slice(0, at)] : list.items;
    return rotated.filter((it) => it.id !== currentId);
  }, [list, currentId]);

  if (!items.length) return null;

  return (
    <section style={{ marginTop: 'var(--space-7)' }}>
      <div style={HEAD}>
        <span style={TITLE}>{t('Cambiar de canal')}</span>
        <span style={SUB}>{list.title}</span>
      </div>
      <div className="kage-row">
        {items.map((it) => (
          <div key={it.id} style={SLOT}>
            <ChannelTile channel={it} now={nowTitle(it.id)} onClick={() => router.replace(`/watch/${it.id}`)} />
          </div>
        ))}
      </div>
    </section>
  );
}

const HEAD = { display: 'flex', alignItems: 'baseline', gap: 10, margin: '0 0 var(--space-4)' };
const TITLE = { fontSize: 'var(--text-md)', fontWeight: 'var(--weight-bold)', letterSpacing: 'var(--tracking-tight)', color: 'var(--text-primary)' };
const SUB = { fontSize: 'var(--text-xs)', color: 'var(--text-muted)' };
const SLOT = { flex: '0 0 132px', width: 132 };
