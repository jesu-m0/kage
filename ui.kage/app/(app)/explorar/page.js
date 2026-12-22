'use client';

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import AppChrome from '@/components/AppChrome';
import { Carousel } from '@/components/Carousel';
import ChannelRow from '@/components/ChannelRow';
import SearchResults from '@/components/SearchResults';
import { useChannels } from '@/lib/useChannels';
import { searchChannels } from '@/lib/search';
import { useDestacados } from '@/lib/hero';
import { ChannelCard, SearchInput, Icon, Skeleton, EmptyState, StateMessage } from '@/components/ds';
import { t, tp } from '@/lib/i18n';

// Categories with more than this many channels get a "Ver todo" affordance (a small category
// already fits in its carousel, so the detail view adds nothing).
const SEE_ALL_MIN = 5;
// Cards a carousel draws; the rest are behind "Ver todo". An imported M3U list can bring a
// thousand channels, and drawing them all at once freezes a phone.
const ROW_MAX = 40;

// A channel "funciona" when the background prober saw one of its sources play recently, by
// either route (Directo or VPN) — the same signal as the card's «● Funciona».
const isWorking = (it) => (it.probe?.alive || 0) > 0 || (it.probe?.alt_alive || 0) > 0;

// ── Estado de la pantalla ⇄ URL ─────────────────────────────────────────────────────────────────
// Lo que se ve (búsqueda, vista, categoría, rejilla/lista) vive en la query: ?q=  ?view=favorites|
// working|recientes  ?cat=<nombre>  ?mode=list. Así «buscar cine → abrir un canal → Atrás» vuelve
// a la misma búsqueda, y los enlaces de Inicio (/explorar?view=recientes, ?cat=…) siguen valiendo.
// Se escribe con router.replace, no push: Atrás tiene que SALIR de Explorar, no pasear por cada
// tecla pulsada ni por cada chip.
const VIEWS = ['favorites', 'working', 'recientes'];
const parseState = (params) => {
  const cat = params.get('cat') || null;
  const v = params.get('view');
  return {
    q: params.get('q') || '',
    view: cat ? 'category' : VIEWS.includes(v) ? v : 'all',
    cat,
    mode: params.get('mode') === 'list' ? 'list' : 'grid',
  };
};
const toQuery = (st) => {
  const out = new URLSearchParams();
  if (st.q.trim()) out.set('q', st.q);
  if (st.view === 'category' && st.cat) out.set('cat', st.cat);
  else if (VIEWS.includes(st.view)) out.set('view', st.view);
  if (st.mode === 'list') out.set('mode', 'list');
  return out.toString();
};

// ── Scroll al volver ────────────────────────────────────────────────────────────────────────────
// Next NO restaura el scroll al volver con Atrás a una página que se pinta en el cliente (se
// comprobó: volvía arriba del todo), así que se guarda aquí, por URL, y se recupera solo cuando la
// entrada es un Atrás/Adelante (`popstate`). Una entrada nueva (tocar la pestaña) empieza arriba.
let lastPop = 0;
if (typeof window !== 'undefined') window.addEventListener('popstate', () => { lastPop = Date.now(); });
const scrollKey = (params) => `kage:explorar-scroll:${params.toString()}`;

// Explorar: the full browse. A chip bar (Todos · Favoritos · Recientes · each category) sticks
// under the navbar over per-category carousels; picking a chip or "Ver todo" opens that category's
// detail with a grid/list toggle. Typing in the search swaps everything for a flat list of results
// across all categories (the same search as Inicio — lib/search.js).
export default function ExplorarPage() {
  return (
    <Suspense fallback={<ExplorarBoot />}>
      <ExplorarInner />
    </Suspense>
  );
}

function ExplorarInner() {
  const router = useRouter();
  const params = useSearchParams();
  const {
    user, categories, favorites, recent, epg, nowTitle,
    error, isLoading, favError, favLoading,
    cardProps,
  } = useChannels();

  // La pantalla se pinta desde este estado (un toque responde al instante, sin esperar a que Next
  // pida nada) y la URL es su espejo. Arranca de la URL: es lo que hace que Atrás vuelva igual.
  const [st, setSt] = useState(() => parseState(params));
  const stRef = useRef(st);
  const { q, view, cat: selectedCat, mode } = st;
  const timer = useRef(null);
  // Lo que hemos escrito en la URL (con la hora): la URL tarda en actualizarse y nos llegan valores
  // viejos de nuestras propias escrituras; solo lo que NO hemos escrito nosotros es un cambio de
  // fuera (p. ej. tocar la pestaña «Explorar» estando aquí = empezar de cero).
  const written = useRef(new Map([[params.toString(), Date.now()]]));

  const mirror = ({ sync = false } = {}) => {
    clearTimeout(timer.current);
    timer.current = null;
    const qs = toQuery(stRef.current);
    const now = Date.now();
    for (const [k, at] of written.current) if (now - at > 3000) written.current.delete(k);
    written.current.set(qs, now);
    const url = qs ? `/explorar?${qs}` : '/explorar';
    // `sync`: we are about to navigate away (open a channel). A router.replace queued right before a
    // router.push can be swallowed by it and never reach the history entry, so Back would land on
    // a bare /explorar. history.replaceState is synchronous (Next 14 keeps useSearchParams in step).
    if (sync) window.history.replaceState(window.history.state, '', url);
    else router.replace(url, { scroll: false });
  };
  // `debounce`: mientras se teclea se espera a que pare (300 ms) en vez de reescribir la URL en
  // cada letra. Todo lo demás (chips, vistas) se refleja ya.
  const update = (patch, { debounce = false } = {}) => {
    stRef.current = { ...stRef.current, ...patch };
    setSt(stRef.current);
    if (debounce) {
      clearTimeout(timer.current);
      timer.current = setTimeout(mirror, 300);
    } else mirror();
  };
  // Si nos vamos de la pantalla con una escritura a medias, se descarta: ejecutarla ya en la página
  // del canal reescribiría la URL de la nueva ruta.
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    const now = Date.now();
    for (const [k, at] of written.current) if (now - at > 3000) written.current.delete(k);
    if (written.current.has(params.toString())) return;
    written.current = new Map([[params.toString(), now]]);
    stRef.current = parseState(params);
    setSt(stRef.current);
  }, [params]);

  // Scroll: se anota mientras se mueve y se vuelca al irse, bajo la URL de esta pantalla. NO se
  // guarda en cada evento de scroll: al navegar, Next sube la página a 0 y ese 0 pisaría el valor
  // bueno. Al desmontar ya no escuchamos, así que ese 0 no nos llega. Se lee al renderizar (una vez
  // por montaje) y no en un efecto: el desmontaje de prueba de StrictMode lo pisaría antes de leerlo.
  const pendingY = useRef(undefined);
  if (pendingY.current === undefined) {
    pendingY.current = null;
    try {
      if (typeof window !== 'undefined' && Date.now() - lastPop < 3000) {
        const v = sessionStorage.getItem(scrollKey(params));
        if (v != null) pendingY.current = Number(v);
      }
    } catch { /* sin sessionStorage: se empieza arriba */ }
  }
  const armed = useRef(false);
  const lastY = useRef(0);
  const keyRef = useRef('');
  keyRef.current = scrollKey(params);
  // Al pulsar algo (que puede ser «abrir un canal») se anota el scroll de ese instante y durante 3 s
  // se ignoran los eventos de scroll: Next sube la página a 0 al navegar y ese evento llega ANTES
  // del desmontaje, así que pisaría el valor bueno.
  const frozenUntil = useRef(0);
  useEffect(() => {
    const onScroll = () => { if (Date.now() >= frozenUntil.current) lastY.current = window.scrollY; };
    const onPress = (e) => {
      if (e.type === 'keydown' && e.key !== 'Enter') return;
      lastY.current = window.scrollY;
      frozenUntil.current = Date.now() + 3000;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('click', onPress, true);
    window.addEventListener('keydown', onPress, true);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('click', onPress, true);
      window.removeEventListener('keydown', onPress, true);
      if (!armed.current) return;
      try { sessionStorage.setItem(keyRef.current, String(Math.round(lastY.current))); } catch { /* idem */ }
    };
  }, []);
  // Hasta que no hay contenido la página es corta y el scroll no cabría: se espera a la carga.
  useEffect(() => {
    if (isLoading || error) return;
    if (pendingY.current != null) { window.scrollTo(0, pendingY.current); pendingY.current = null; }
    armed.current = true;
  }, [isLoading, error]);

  const searchInput = useRef(null);
  const searchInputMobile = useRef(null);
  useSlashFocus([searchInput, searchInputMobile]);

  const { items: destacados } = useDestacados();

  const query = q.trim();
  const browsing = !isLoading && !error && !query;

  const totalChannels = useMemo(
    () => categories.reduce((n, c) => n + (c.items?.length || 0), 0),
    [categories]
  );
  const archivedSources = useMemo(
    () => categories.reduce(
      (n, c) => n + (c.items || []).reduce((m, it) => m + (it.sources || []).filter((s) => s.archived).length, 0),
      0
    ),
    [categories]
  );

  const results = useMemo(() => (query ? searchChannels(categories, epg, query) : []), [categories, epg, query]);
  // Abrir un canal desde los resultados: antes se vuelca a la URL lo escrito (si no, Atrás volvería
  // a una búsqueda a medias) y Enter abre el primero.
  const openChannel = (it) => { if (timer.current) mirror({ sync: true }); router.push(`/watch/${it.id}`); };

  // «Funcionan ahora»: every section, keeping only the channels the prober saw play recently.
  const working = useMemo(
    () => categories.map((c) => ({ name: c.name, items: (c.items || []).filter(isWorking) })).filter((c) => c.items.length),
    [categories]
  );
  const workingCount = working.reduce((n, c) => n + c.items.length, 0);

  // Con la barra de chips pegada arriba se puede cambiar de vista desde muy abajo; la lista nueva
  // tiene que empezar en su principio, no donde estuviera el scroll de la anterior.
  const sentinel = useRef(null);
  const toListTop = () => {
    const el = sentinel.current;
    if (!el) return;
    const nav = document.querySelector('.kage-navbar')?.getBoundingClientRect().height || 0;
    const top = el.getBoundingClientRect().top + window.scrollY - nav;
    if (window.scrollY > top) window.scrollTo({ top: Math.max(0, top) });
  };
  const goView = (v) => { update({ view: v, cat: null, mode: 'grid' }); toListTop(); };
  const openCat = (name) => { update({ view: 'category', cat: name, mode: 'grid' }); toListTop(); };
  const backToAll = () => goView('all');
  const setMode = (m) => update({ mode: m });

  // En el móvil la barra de chips va de lado: el activo se trae al centro, o «Recientes» o una
  // categoría de la derecha quedarían seleccionadas fuera de la vista.
  const chipsRef = useRef(null);
  useEffect(() => {
    const bar = chipsRef.current;
    const el = bar?.querySelector('[data-active="true"]');
    if (!bar || !el || bar.scrollWidth <= bar.clientWidth) return;
    const b = bar.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    bar.scrollTo({ left: bar.scrollLeft + r.left - b.left - (b.width - r.width) / 2, behavior: 'smooth' });
  }, [view, selectedCat, isLoading, browsing]);

  const selected = categories.find((c) => c.name === selectedCat) || null;

  const searchProps = {
    value: q,
    onChange: (e) => update({ q: e.target.value }, { debounce: e.target.value.trim() !== '' }),
    onClear: () => update({ q: '' }),
    onKeyDown: (e) => { if (e.key === 'Enter' && results[0]) openChannel(results[0].it); },
    placeholder: t('Buscar canal…'),
    enterKeyHint: 'go',
    style: { width: '100%' },
  };

  return (
    <AppChrome active="explorar" search={<SearchInput {...searchProps} inputRef={searchInput} />}>
      <main
        style={{
          maxWidth: 'var(--max-content)',
          margin: '0 auto',
          padding: 'var(--space-7) var(--gutter-mobile) calc(var(--tabbar-h) + var(--space-9) + env(safe-area-inset-bottom, 0px))',
        }}
      >
        <div className="only-mobile" style={{ marginBottom: 'var(--space-3)' }}>
          <SearchInput {...searchProps} inputRef={searchInputMobile} />
        </div>

        {isLoading && <ExplorarBoot />}

        {error && (
          <StateMessage
            tone="error"
            icon="alert"
            title={t('No hemos podido cargar el catálogo')}
            message={t('Comprueba tu sesión e inténtalo de nuevo.')}
            actionLabel={t('Reintentar')}
            onAction={() => window.location.reload()}
          />
        )}

        {/* Search mode — a list of matches, no chips/carousels. Rows, not cards: finding ONE channel
            by name is faster to read as a list, and on a wide screen it stays at reading width. */}
        {!isLoading && !error && query && (
          <div style={{ maxWidth: 760 }}>
            <SectionTitle title={t('Resultados')} sub={results.length ? countLabel(results.length) : undefined} />
            <SearchResults results={results} query={query} onPick={openChannel} nowTitle={nowTitle} />
          </div>
        )}

        {/* Browse mode — chips + carousels / detail. */}
        {!isLoading && !error && !query && (
          <>
            <div ref={sentinel} />
            <div className="kage-chipbar">
              <div className="kage-chips" ref={chipsRef}>
                <Chip active={view === 'all'} onClick={backToAll}>{t('Todos')}</Chip>
                <Chip active={view === 'favorites'} onClick={() => goView('favorites')} icon="heart">{t('Favoritos')}</Chip>
                <Chip active={view === 'recientes'} onClick={() => goView('recientes')} icon="clock">{t('Recientes')}</Chip>
                {workingCount > 0 && (
                  <Chip active={view === 'working'} onClick={() => goView('working')} dot>{t('Funcionan ahora')}</Chip>
                )}
                {categories.map((c) => (
                  <Chip key={c.name} active={view === 'category' && selectedCat === c.name} onClick={() => openCat(c.name)}>
                    {t(c.name)}
                  </Chip>
                ))}
              </div>
            </div>

            {view === 'all' && (
              <>
                {destacados.length > 0 && (
                  <Carousel title={t('Destacados hoy')} titleIcon="star" subtitle={t('Hasta las 4:00')}>
                    {destacados.map((it) => {
                      const { key, ...p } = cardProps(it);
                      return <div key={key} className="kage-card-fixed"><ChannelCard {...p} /></div>;
                    })}
                  </Carousel>
                )}
                <SectionTitle title={t('Explora por categoría')} sub={`${countLabel(totalChannels)} · ${tp(archivedSources, '{n} fuente archivada', '{n} fuentes archivadas')}`} />
                {categories.length === 0 ? (
                  user?.role === 'admin'
                    ? <EmptyState icon="grid" title={t('Aún no hay canales')} message={t('Añade tu lista M3U y elige qué canales quieres.')} actionLabel={t('Añadir una lista')} onAction={() => router.push('/ajustes')} />
                    : <EmptyState icon="grid" title={t('Aún no hay canales')} message={t('Los añade quien administra este Kage.')} />
                ) : (
                  categories.map((c) => (
                    <Carousel
                      key={c.name}
                      title={t(c.name)}
                      subtitle={countLabel(c.items.length)}
                      onSeeAll={c.items.length > SEE_ALL_MIN ? () => openCat(c.name) : undefined}
                    >
                      {c.items.slice(0, ROW_MAX).map((it) => {
                        const { key, ...p } = cardProps(it);
                        return <div key={key} className="kage-card-fixed"><ChannelCard {...p} /></div>;
                      })}
                    </Carousel>
                  ))
                )}
              </>
            )}

            {view === 'category' && (
              selected ? (
                <Detail
                  title={t(selected.name)}
                  count={selected.items.length}
                  items={selected.items}
                  mode={mode}
                  setMode={setMode}
                  onBack={backToAll}
                  cardProps={cardProps}
                  nowTitle={nowTitle}
                  emptyIcon="grid"
                  emptyTitle={t('Categoría vacía')}
                />
              ) : (
                <EmptyState
                  icon="search"
                  title={t('Categoría no encontrada')}
                  message={t('Puede que ya no exista.')}
                  actionLabel={t('Ver todas')}
                  onAction={backToAll}
                />
              )
            )}

            {view === 'favorites' && (
              favLoading ? <ExplorarBoot /> :
              favError ? (
                <StateMessage tone="error" icon="alert" title={t('No hemos podido cargar tus favoritos')} message={t('Comprueba tu sesión e inténtalo de nuevo.')} actionLabel={t('Reintentar')} onAction={() => window.location.reload()} />
              ) : (
                <Detail
                  title={t('Favoritos')}
                  count={favorites.length}
                  items={favorites}
                  mode={mode}
                  setMode={setMode}
                  onBack={backToAll}
                  cardProps={cardProps}
                  nowTitle={nowTitle}
                  emptyIcon="heart"
                  emptyTitle={t('Aún no tienes favoritos')}
                  emptyMsg={t('Pulsa el corazón de cualquier canal para guardarlo aquí.')}
                />
              )
            )}

            {view === 'working' && (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', margin: '0 0 var(--space-6)' }}>
                  <button
                    onClick={backToAll}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: 5, background: 'none', border: 'none',
                      cursor: 'pointer', color: 'var(--text-secondary)', fontFamily: 'var(--font-sans)',
                      fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-semibold)',
                    }}
                  >
                    <Icon name="arrow-left" size={16} /> {t('Categorías')}
                  </button>
                  <h2 style={{ fontSize: 'var(--text-xl)', fontWeight: 'var(--weight-bold)', letterSpacing: 'var(--tracking-tight)', color: 'var(--text-primary)', margin: 0 }}>{t('Funcionan ahora')}</h2>
                  <span style={{ fontSize: 'var(--text-sm)', color: 'var(--text-muted)' }}>{countLabel(workingCount)} · {t('según la última comprobación')}</span>
                </div>
                {working.map((c) => (
                  <section key={c.name} style={{ marginBottom: 'var(--space-8)' }}>
                    <SectionTitle title={t(c.name)} sub={countLabel(c.items.length)} />
                    <div className="kage-grid">{c.items.map((it) => <ChannelCard {...cardProps(it)} />)}</div>
                  </section>
                ))}
              </>
            )}

            {view === 'recientes' && (
              <Detail
                title={t('Recientes')}
                count={recent.length}
                items={recent}
                mode={mode}
                setMode={setMode}
                onBack={backToAll}
                cardProps={cardProps}
                  nowTitle={nowTitle}
                emptyIcon="clock"
                emptyTitle={t('Nada reciente')}
                emptyMsg={t('Los canales que reproduzcas aparecerán aquí.')}
              />
            )}
          </>
        )}
      </main>
    </AppChrome>
  );
}

const countLabel = (n) => tp(n, '{n} canal', '{n} canales');

function SectionTitle({ title, sub }) {
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 11, flexWrap: 'wrap', margin: '0 0 var(--space-5)' }}>
      <h2 style={{ fontSize: 'var(--text-lg)', fontWeight: 'var(--weight-bold)', letterSpacing: 'var(--tracking-tight)', color: 'var(--text-primary)', margin: 0 }}>{title}</h2>
      {sub && <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>{sub}</span>}
    </div>
  );
}

function Chip({ active, onClick, icon, dot, children }) {
  return (
    <button
      onClick={onClick}
      data-active={active ? 'true' : undefined}
      style={{
        flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 6,
        height: 34, padding: '0 16px', borderRadius: 'var(--radius-pill)', cursor: 'pointer',
        border: `1px solid ${active ? 'transparent' : 'var(--border-default)'}`,
        background: active ? 'var(--accent)' : 'var(--surface-1)',
        color: active ? 'var(--on-accent)' : 'var(--text-secondary)',
        fontFamily: 'var(--font-sans)', fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-semibold)',
        whiteSpace: 'nowrap',
      }}
    >
      {icon && <Icon name={icon} size={14} fill={active && icon === 'heart' ? 'currentColor' : 'none'} />}
      {dot && <span style={{ width: 7, height: 7, borderRadius: '50%', background: active ? 'currentColor' : 'var(--accent)' }} />}
      {children}
    </button>
  );
}

function ViewToggle({ mode, onMode }) {
  const opt = (m, icon, label) => {
    const on = mode === m;
    return (
      <button
        onClick={() => onMode(m)}
        aria-pressed={on}
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 12px',
          border: 'none', cursor: 'pointer', fontFamily: 'var(--font-sans)',
          fontSize: 'var(--text-xs)', fontWeight: 'var(--weight-semibold)',
          background: on ? 'var(--accent)' : 'transparent',
          color: on ? 'var(--on-accent)' : 'var(--text-secondary)',
        }}
      >
        <Icon name={icon} size={15} />
        <span className="only-desktop">{label}</span>
      </button>
    );
  };
  return (
    <div style={{ display: 'inline-flex', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-md)', overflow: 'hidden', background: 'var(--surface-1)' }}>
      {opt('grid', 'grid', 'Grid')}
      {opt('list', 'list', t('Lista'))}
    </div>
  );
}

function Detail({ title, count, items, mode, setMode, onBack, cardProps, nowTitle, emptyIcon, emptyTitle, emptyMsg }) {
  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', margin: '0 0 var(--space-6)' }}>
        <button
          onClick={onBack}
          style={{
            display: 'inline-flex', alignItems: 'center', gap: 5, background: 'none', border: 'none',
            cursor: 'pointer', color: 'var(--text-secondary)', fontFamily: 'var(--font-sans)',
            fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-semibold)',
          }}
        >
          <Icon name="arrow-left" size={16} /> {t('Categorías')}
        </button>
        <h2 style={{ fontSize: 'var(--text-xl)', fontWeight: 'var(--weight-bold)', letterSpacing: 'var(--tracking-tight)', color: 'var(--text-primary)', margin: 0 }}>{title}</h2>
        <span style={{ fontSize: 'var(--text-sm)', color: 'var(--text-muted)' }}>{countLabel(count)}</span>
        <div style={{ flex: 1 }} />
        {items.length > 0 && <ViewToggle mode={mode} onMode={setMode} />}
      </div>

      {items.length === 0 ? (
        <EmptyState icon={emptyIcon} title={emptyTitle} message={emptyMsg} />
      ) : mode === 'grid' ? (
        <div className="kage-grid">{items.map((it) => <ChannelCard {...cardProps(it)} />)}</div>
      ) : (
        // List mode on a wide screen stays at reading width, like the search results.
        <div style={{ maxWidth: 760, border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-lg)', overflow: 'hidden', background: 'var(--surface-1)' }}>
          {items.map((it, i) => (
            <ChannelRow key={it.id} channel={it} now={nowTitle(it.id)} first={i === 0} onClick={cardProps(it).onClick} />
          ))}
        </div>
      )}
    </>
  );
}

// "/" jumps to the search field (desktop habit) unless you are already typing somewhere. Takes the
// refs of every copy of the field and focuses the one that is on screen.
// (Same helper lives in app/(app)/page.js — each page is self-contained on purpose.)
function useSlashFocus(refs) {
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      const on = e.target;
      if (on && (on.tagName === 'INPUT' || on.tagName === 'TEXTAREA' || on.tagName === 'SELECT' || on.isContentEditable)) return;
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

function ExplorarBoot() {
  return (
    <div>
      <div className="kage-chips" style={{ marginBottom: 'var(--space-6)' }}>
        {Array.from({ length: 5 }).map((_, i) => (
          <Skeleton key={i} variant="line" width={84} height={34} radius="var(--radius-pill)" />
        ))}
      </div>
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
