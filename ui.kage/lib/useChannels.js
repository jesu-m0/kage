'use client';

import { useMemo } from 'react';
import { useRouter } from 'next/navigation';
import useSWR from 'swr';
import { api } from './api';
import { useAuth } from './auth';
import { timeAgo } from './time';
import { flatten } from './search';
import { t, tp } from './i18n';

const fetcher = (path) => api(path);

// Re-exportada por compatibilidad: quien ya la importaba de aquí sigue funcionando.
export { timeAgo };

// Shared data + actions for the catalog-driven screens (Inicio + Explorar). Both pull the same
// three lists (catalog / favorites / recent) and render channels the same way, so the SWR keys,
// the optimistic favorite toggle, the user-channel delete and the ChannelCard prop mapping all
// live here — keyed by path, SWR dedupes them across pages. `cardProps` produces the props a
// ChannelCard needs from a public channel; browse cards never claim "EN DIRECTO" (Hi-Fi:
// cards show only what we know — sources + creator), but a private user channel gets a lock badge.
export function useChannels() {
  const router = useRouter();
  const { user } = useAuth();

  const { data, error, isLoading, mutate: mutateCatalog } = useSWR('/catalog', fetcher);
  const { data: favData, error: favError, isLoading: favLoading, mutate: mutateFav } = useSWR('/favorites', fetcher);
  const { data: recentData, isLoading: recentLoading, mutate: mutateRecent } = useSWR('/recent', fetcher);
  // Guía: qué echa cada canal ahora y después (solo los que un admin ha enlazado a la guía). Es un
  // extra — las tarjetas lo enseñan si está y la búsqueda lo mira —, así que NO cuenta para
  // `isLoading`: nada espera por él. Misma clave e intervalo que /guia y /watch (SWR lo comparte).
  const { data: epg } = useSWR('/epg/now', fetcher, { refreshInterval: 60 * 1000 });

  // /catalog dedupes thumbnails into a `thumbs` dictionary keyed by each channel's `thumb`. Resolve
  // it back to an inline `thumbnail` here, once, so every downstream consumer (cardProps, Inicio,
  // Explorar) keeps reading `it.thumbnail` unchanged. (/favorites and /recent stay inline.)
  const categories = useMemo(() => {
    const thumbs = data?.thumbs || {};
    return (data?.categories || []).map((cat) => ({
      name: cat.name,
      items: cat.items.map((it) => ({
        ...it,
        thumbnail: it.thumb != null ? (thumbs[it.thumb] || '') : (it.thumbnail || ''),
      })),
    }));
  }, [data]);
  // Todos los canales en una lista plana sin repetir, con su sección (`category`) — para buscar.
  const all = useMemo(() => flatten(categories), [categories]);
  const favorites = favData?.items || [];
  const recent = recentData?.items || [];
  const favoriteIds = useMemo(() => new Set(favorites.map((f) => f.id)), [favorites]);

  // Who can manage (edit/delete) a channel: a user channel's creator or any admin; and — now that
  // the catalog is editable — any factory channel if you're an admin. The backend enforces this too.
  const canManage = (it) =>
    (it.origin === 'user' && (it.creator?.username === user?.username || user?.role === 'admin')) ||
    (it.origin === 'system' && user?.role === 'admin');

  // Add/remove a favorite optimistically: flip the cached list now, POST/DELETE in the
  // background, and roll back if the request fails (SWR restores the previous data).
  async function toggleFavorite(item) {
    const isFav = favoriteIds.has(item.id);
    const next = isFav ? favorites.filter((f) => f.id !== item.id) : [item, ...favorites];
    try {
      await mutateFav(
        async () => {
          await api(`/favorites/${item.id}`, { method: isFav ? 'DELETE' : 'POST' });
          return { items: next };
        },
        { optimisticData: { items: next }, rollbackOnError: true, revalidate: false }
      );
    } catch {
      /* rolled back by SWR — the heart returns to its previous state */
    }
  }

  // Delete a channel (after a confirm), then refresh the catalog and favorites. Factory channels go
  // through the admin route; user channels through the owner/admin route.
  async function deleteChannel(it) {
    if (!window.confirm(t('¿Borrar el canal "{title}"?', { title: it.title }))) return;
    const path = it.origin === 'system' ? `/admin/catalog/${it.id}` : `/channels/${it.id}`;
    try {
      await api(path, { method: 'DELETE' });
      await Promise.all([mutateCatalog(), mutateFav()]);
    } catch {
      /* the next revalidation reflects reality */
    }
  }

  // El título del programa en emisión de un canal, o undefined si la Guía no lo conoce.
  const nowTitle = (id) => epg?.channels?.[id]?.now?.title || undefined;

  // Shared ChannelCard props for a v2 channel. `metaText` overrides the default meta line
  // ("N fuentes") — the "Continuar viendo" row passes a relative time ("hace 2 h") instead.
  const cardProps = (it, metaText) => ({
    key: it.id,
    name: it.title,
    thumbnail: it.thumbnail,
    source: it.sources?.[0]?.type === 'acestream' ? 'ACESTREAM' : 'IPTV',
    meta: metaText !== undefined ? metaText : (it.source_count > 1 ? tp(it.source_count, '{n} fuente', '{n} fuentes') : undefined),
    // Lo que echa ahora, si la Guía lo sabe: es lo que de verdad ayuda a elegir canal.
    now: nowTitle(it.id),
    live: false,
    // The background prober saw a source of this channel play recently (api.kage core/prober.js)
    // on the way Kage goes out now → "Funciona"; or only on the other one → "Con VPN" / "Sin VPN".
    working: (it.probe?.alive || 0) > 0,
    workingVia: !(it.probe?.alive > 0) && it.probe?.alt_alive > 0 ? it.probe.alt_route : null,
    health: it.health?.status,
    private: it.origin === 'user' && it.visibility === 'private',
    creatorHandle: it.origin === 'user' ? `@${it.creator?.username || '—'}` : undefined,
    active: false,
    favorite: favoriteIds.has(it.id),
    onToggleFavorite: () => toggleFavorite(it),
    // No edit/delete on the card — the thumbnail only carries the favorite heart. Managing a channel
    // (edit/delete) lives on its page (/watch/[id]), next to like/share. See canManage there.
    onClick: () => router.push(`/watch/${it.id}`),
  });

  return {
    user,
    error, isLoading,
    categories, favorites, recent, all,
    epg, nowTitle,
    favError, favLoading, recentLoading,
    favoriteIds, canManage,
    toggleFavorite, deleteChannel, cardProps,
    mutateCatalog, mutateFav, mutateRecent,
  };
}
