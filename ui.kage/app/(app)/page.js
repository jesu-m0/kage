'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import AppChrome from '@/components/AppChrome';
import GuiaHero from '@/components/GuiaHero';
import { Carousel, SectionHead } from '@/components/Carousel';
import ChannelTile from '@/components/ChannelTile';
import SearchResults from '@/components/SearchResults';
import { useChannels } from '@/lib/useChannels';
import { timeAgo } from '@/lib/time';
import { searchChannels } from '@/lib/search';
import { useHeroSlots } from '@/lib/hero';
import { t } from '@/lib/i18n';
import { ChannelCard, SearchInput, Skeleton, EmptyState, StateMessage, Button, Icon } from '@/components/ds';

// Inicio (home): the place you LAUNCH a channel from. Top to bottom: the HERO band (what to watch
// right now, resolved from the Guía — lib/hero.js), Favoritos (every one visible, no scrolling —
// they are the channels people actually open), "Continuar viendo", "Tus canales privados", and a
// link to the full catalogue in Explorar. A real search field sits on top (mobile: in the page;
// desktop: in the navbar); while it has text the sections give way to the results.
// Programmes are pinned to the hero from /guia (the star on a parrilla block); this page only renders them.
export default function InicioPage() {
  const router = useRouter();
  const { categories, all, favorites, favLoading, recent, recentLoading, epg, nowTitle, error, isLoading, cardProps } = useChannels();

  // id → full catalog item (title + resolved thumbnail), so the hero can paint a marked or
  // last-watched channel the same as everywhere else.
  const channelsById = useMemo(() => {
    const byId = {};
    for (const cat of categories) for (const it of cat.items || []) if (!byId[it.id]) byId[it.id] = it;
    return byId;
  }, [categories]);
  const { slots: heroSlots, now, unmark } = useHeroSlots(channelsById);

  // "Tus canales privados": from the catalog's "Mis canales" section (your own channels),
  // keep only the private ones — the ones only you can see.
  const privados = useMemo(() => {
    const mine = categories.find((c) => c.name === 'Mis canales');
    return (mine?.items || []).filter((it) => it.visibility === 'private');
  }, [categories]);

  // Search. Local state, not the URL: Inicio is a launchpad, and the persistent search (the one
  // you come Back to) lives in Explorar. The field exists twice — in the page on mobile and in the
  // navbar on desktop — both controlled by the same state; only the visible one is ever focused.
  const [q, setQ] = useState('');
  const mobileInput = useRef(null);
  const desktopInput = useRef(null);
  useSlashFocus([desktopInput, mobileInput]);
  const searching = q.trim() !== '';
  const results = useMemo(() => (searching ? searchChannels(categories, epg, q) : []), [categories, epg, q, searching]);
  const open = (it) => router.push(`/watch/${it.id}`);
  const searchProps = {
    value: q,
    onChange: (e) => setQ(e.target.value),
    onClear: () => setQ(''),
    // Enter = "the first one is what I meant" — type a name, press Enter, watch.
    onKeyDown: (e) => { if (e.key === 'Enter' && results[0]) open(results[0].it); },
    placeholder: t('Buscar canal…'),
    enterKeyHint: 'go',
    style: { width: '100%' },
  };
  const search = <SearchInput {...searchProps} inputRef={desktopInput} />;

  const goExplorar = () => router.push('/explorar');
  const total = all.length;

  // Nothing to show only when there's no hero, no favourites and nothing watched — a señalado alone
  // (or a single favourite) is still a reason to land here.
  const ready = !isLoading && !error;
  const nothing = ready && !favLoading && !recentLoading && favorites.length === 0 && recent.length === 0 && privados.length === 0 && heroSlots.length === 0;

  return (
    <AppChrome active="inicio" search={search}>
      <main
        style={{
          maxWidth: 'var(--max-content)',
          margin: '0 auto',
          padding: 'var(--space-7) var(--gutter-mobile) calc(var(--tabbar-h) + var(--space-9) + env(safe-area-inset-bottom, 0px))',
        }}
      >
        <div className="only-mobile" style={{ marginBottom: 'var(--space-6)' }}>
          <SearchInput {...searchProps} inputRef={mobileInput} />
        </div>

        {isLoading && <InicioSkeleton />}

        {error && (
          <StateMessage
            tone="error"
            icon="alert"
            title={t('No hemos podido cargar tus canales')}
            message={t('Comprueba tu sesión e inténtalo de nuevo.')}
            actionLabel={t('Reintentar')}
            onAction={() => window.location.reload()}
          />
        )}

        {/* Search mode: the sections give way to a plain list of matches (a list reads faster than
            cards when you are looking for ONE channel by name). Same results as Explorar. */}
        {ready && searching && (
          <div style={{ maxWidth: 760 }}>
            <SearchResults results={results} query={q.trim()} onPick={open} nowTitle={nowTitle} />
          </div>
        )}

        {ready && !searching && heroSlots.length > 0 && (
          <div style={{ marginBottom: 'var(--space-8)' }}>
            <GuiaHero slots={heroSlots} now={now} onPlay={(id) => router.push(`/watch/${id}`)} onUnmark={unmark} />
          </div>
        )}

        {nothing && !searching && (
          <EmptyState
            icon="grid"
            title={t('Aún no hay nada por aquí')}
            message={t('Busca un canal y pulsa su corazón para tenerlo siempre aquí. Lo que veas saldrá en Continuar viendo.')}
            actionLabel={t('Explorar canales')}
            onAction={goExplorar}
          />
        )}

        {/* Favoritos: ALL of them, in a grid — they are the channels people actually open, so no
            horizontal scrolling and no hunting through Explorar. */}
        {ready && !searching && !nothing && (
          <section style={{ marginBottom: 'var(--space-9)' }}>
            {favLoading ? (
              <div className="kage-fav-grid">
                {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} variant="card" />)}
              </div>
            ) : favorites.length > 0 ? (
              <>
                <SectionHead title={t('Favoritos')} subtitle={favorites.length} />
                <div className="kage-fav-grid">
                  {favorites.map((it) => (
                    <ChannelTile key={it.id} channel={it} now={nowTitle(it.id)} onClick={() => open(it)} />
                  ))}
                </div>
              </>
            ) : (
              <>
                <SectionHead title={t('Favoritos')} />
                <div style={HINT}>
                  <Icon name="heart" size={18} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                  <span style={{ flex: 1, minWidth: 0 }}>{t('Pulsa el corazón de un canal para tenerlo siempre aquí')}</span>
                  <Button variant="secondary" size="sm" onClick={goExplorar}>{t('Explorar')}</Button>
                </div>
              </>
            )}
          </section>
        )}

        {ready && !searching && recent.length > 0 && (
          <Carousel title={t('Continuar viendo')}onSeeAll={() => router.push('/explorar?view=recientes')}>
            {recent.map((it) => {
              const { key, ...p } = cardProps(it, timeAgo(it.watched_at));
              return <div key={key} className="kage-card-fixed"><ChannelCard {...p} /></div>;
            })}
          </Carousel>
        )}

        {ready && !searching && privados.length > 0 && (
          <Carousel
            title={t('Tus canales privados')}
            titleIcon="lock"
            subtitle={t('Solo tú los ves')}
            onSeeAll={() => router.push(`/explorar?cat=${encodeURIComponent('Mis canales')}`)}
          >
            {privados.map((it) => {
              const { key, ...p } = cardProps(it);
              return <div key={key} className="kage-card-fixed"><ChannelCard {...p} /></div>;
            })}
          </Carousel>
        )}

        {/* The way on to the whole catalogue — says how big it is, so it reads as "there is more". */}
        {ready && !searching && !nothing && total > 0 && (
          <div style={{ display: 'flex', justifyContent: 'center' }}>
            <Button variant="secondary" iconRight="chevron-right" onClick={goExplorar}>{t('Ver los {total} canales', { total })}</Button>
          </div>
        )}
      </main>
    </AppChrome>
  );
}

// "/" jumps to the search field (desktop habit, like GitHub/YouTube) unless you are already typing
// somewhere. Takes the refs of every copy of the field and focuses the one that is on screen.
// (Same helper lives in explorar/page.js — each page is self-contained on purpose.)
function useSlashFocus(refs) {
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      const at = e.target;
      if (at && (at.tagName === 'INPUT' || at.tagName === 'TEXTAREA' || at.tagName === 'SELECT' || at.isContentEditable)) return;
      const el = refs.map((r) => r.current).find((x) => x && x.offsetParent !== null);
      if (!el) return;
      e.preventDefault();
      el.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

const HINT = {
  display: 'flex', alignItems: 'center', gap: 12, padding: '10px 10px 10px 14px',
  border: '1px dashed var(--border-default)', borderRadius: 'var(--radius-lg)',
  fontSize: 'var(--text-sm)', color: 'var(--text-secondary)',
};

function InicioSkeleton() {
  return (
    <div>
      <Skeleton variant="card" style={{ width: '100%', aspectRatio: '23 / 8', borderRadius: 'var(--radius-2xl)', marginBottom: 'var(--space-8)' }} />
      {[0, 1].map((s) => (
        <section key={s} style={{ marginBottom: 'var(--space-9)' }}>
          <Skeleton variant="line" width={160} height={18} style={{ marginBottom: 'var(--space-5)' }} />
          <div className="kage-row">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="kage-card-fixed"><Skeleton variant="card" /></div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
