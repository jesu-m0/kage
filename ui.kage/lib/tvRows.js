// Las filas de la tele (Modo TV): Destacados hoy · Favoritos · Continuar viendo · una por
// categoría, sin las vacías. Las usa /tv para pintar la lista y /tv/watch como lista de zapping
// (↑↓), así las dos ven EXACTAMENTE el mismo orden — el id de fila (`dest`, `fav`, `recent`,
// `cat:<nombre>`) viaja en `?from=` de la lista al reproductor.
import { timeAgo } from '@/lib/useChannels';
import { t } from '@/lib/i18n';

export function buildTvRows({ destacados = [], favorites = [], recent = [], categories = [] }) {
  const rows = [];
  if (destacados.length) rows.push({ id: 'dest', title: t('Destacados hoy'), items: destacados });
  if (favorites.length) rows.push({ id: 'fav', title: t('Favoritos'), items: favorites });
  if (recent.length) rows.push({ id: 'recent', title: t('Continuar viendo'), items: recent, meta: (it) => timeAgo(it.watched_at) });
  for (const cat of categories) {
    if (cat.items?.length) rows.push({ id: `cat:${cat.name}`, title: t(cat.name), items: cat.items });
  }
  return rows;
}

// La lista por la que se zapea desde un canal: la fila de origen si el canal está en ella;
// si no, Favoritos; si no, la primera categoría que lo contenga. Devuelve null si no hay
// ninguna (canal suelto, p. ej. llegado por el mando a un canal privado de otro).
export function zapList(rows, from, channelId) {
  const has = (row) => row && row.items.some((it) => it.id === channelId);
  const origin = rows.find((r) => r.id === from);
  if (has(origin)) return origin;
  const fav = rows.find((r) => r.id === 'fav');
  if (has(fav)) return fav;
  return rows.find((r) => r.id.startsWith('cat:') && has(r)) || null;
}
