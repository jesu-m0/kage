'use client';

// Guía (EPG) — the wireframe's Guía screen for real: the canal × hora parrilla with an
// advancing AHORA line (GuiaTimeline). Data: GET /epg/schedule (full stored programmes per
// mapped channel, joined against the catalog for sections/thumbnails) + GET /epg/hero (my
// señalados, shown here only as a star on their block). Clicking a programme opens a sheet:
// play the channel, or señalar/quitar it for the Inicio hero (the hero itself lives on "/").

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import useSWR from 'swr';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { markKey } from '@/lib/hero';
import AppChrome from '@/components/AppChrome';
import { useChannels } from '@/lib/useChannels';
import GuiaTimeline from '@/components/GuiaTimeline';
import { Badge, Button, IconButton, SearchInput, Skeleton, StateMessage, EmptyState } from '@/components/ds';
import { clock as fmtTime, localeOf, t } from '@/lib/i18n';

const fetcher = (path) => api(path);
const HOUR = 3600 * 1000;
const SCHED_POLL_MS = 5 * 60 * 1000; // the parrilla ticks locally; refetch is for feed changes
const HERO_POLL_MS = 60 * 1000; // marks are tiny — keep them fresh across devices
const TICK_MS = 30 * 1000; // advance the AHORA line between refetches

// Accent-insensitive fold, same as EpgPicker's ("musica" finds "Música").
const fold = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

export default function GuiaPage() {
  const router = useRouter();
  const { user } = useAuth();
  const { categories, error: catError, isLoading: catLoading } = useChannels();
  const { data: sched, error: schedError, isLoading: schedLoading } = useSWR('/epg/schedule', fetcher, { refreshInterval: SCHED_POLL_MS });
  const { data: heroData, mutate: mutateHero } = useSWR('/epg/hero', fetcher, { refreshInterval: HERO_POLL_MS });

  const [q, setQ] = useState('');
  const [sel, setSel] = useState(null); // { channel, prog } — the programme sheet
  const [selError, setSelError] = useState('');
  const [selBusy, setSelBusy] = useState(false);
  const timelineRef = useRef(null);

  // Server-clock-corrected now: sample the offset when a snapshot arrives, then a slow tick
  // advances the AHORA line without waiting for a refetch.
  const offsetRef = useRef(0);
  useMemo(() => { if (sched?.now) offsetRef.current = sched.now - Date.now(); }, [sched]);
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  const now = Date.now() + offsetRef.current;

  // Catalog ∩ schedule, grouped by catalog section and deduped across them — each channel
  // carries its full programme list for the parrilla.
  const query = fold(q.trim());
  const { sections, mappedTotal } = useMemo(() => {
    const map = sched?.channels || {};
    const seen = new Set();
    const out = [];
    let total = 0;
    for (const cat of categories) {
      const items = [];
      for (const it of cat.items || []) {
        if (!map[it.id] || seen.has(it.id)) continue;
        seen.add(it.id);
        total += 1;
        const programs = map[it.id];
        const matches = !query
          || fold(it.title).includes(query)
          || programs.some((p) => fold(p.title).includes(query));
        if (matches) items.push({ id: it.id, title: it.title, thumbnail: it.thumbnail, programs });
      }
      if (items.length) out.push({ name: t(cat.name), items });
    }
    return { sections: out, mappedTotal: total };
  }, [categories, sched, query]);

  // While searching, matches show flat wherever they live (name: '' hides the header).
  const shownSections = useMemo(
    () => (query ? (sections.length ? [{ name: '', items: sections.flatMap((s) => s.items) }] : []) : sections),
    [sections, query]
  );

  const marks = heroData?.items || [];
  // Only programme marks light a star on the parrilla — a «Destacar hoy» (kind 'day') is the
  // whole channel and its key would otherwise match whatever programme starts at 04:00.
  const markedKeys = useMemo(() => new Set(marks.filter((m) => m.kind !== 'day').map((m) => markKey(m.channelId, m.start))), [marks]);

  // The parrilla window: anchored on the payload's clock (NOT the tick — blocks must not
  // drift between refetches), from two hours back to the end of what the feed carries.
  const { windowStart, windowEnd } = useMemo(() => {
    const base = sched?.now ?? Date.now();
    const start = Math.floor((base - 2 * HOUR) / HOUR) * HOUR;
    let end = base + 6 * HOUR;
    for (const arr of Object.values(sched?.channels || {})) {
      for (const p of arr) if (p.stop > end) end = p.stop;
    }
    return { windowStart: start, windowEnd: Math.ceil(end / HOUR) * HOUR };
  }, [sched]);

  // ── actions ──────────────────────────────────────────────────────────────────
  const play = (channelId) => router.push(`/watch/${channelId}`);

  const toggleMark = async (channel, prog) => {
    const marked = markedKeys.has(markKey(channel.id, prog.start));
    setSelBusy(true);
    setSelError('');
    try {
      if (marked) await api(`/epg/hero/${channel.id}/${prog.start}`, { method: 'DELETE' });
      else await api('/epg/hero', { method: 'POST', body: { channelId: channel.id, start: prog.start } });
      await mutateHero();
      setSel(null);
    } catch (err) {
      setSelError(err.message || t('No se ha podido guardar'));
    } finally {
      setSelBusy(false);
    }
  };

  const isLoading = catLoading || schedLoading;
  const error = catError || schedError;
  const isAdmin = user?.role === 'admin';

  // Search wiring, same shape as Explorar: desktop field in the NavBar slot, inline field
  // on mobile above the content.
  const searchProps = {
    value: q,
    onChange: (e) => setQ(e.target.value),
    onClear: () => setQ(''),
    placeholder: t('Buscar canal o programa…'),
    style: { width: '100%' },
  };

  const dateLabel = new Date(now).toLocaleDateString(localeOf(), { weekday: 'long', day: 'numeric', month: 'short' });

  return (
    <AppChrome active="guia" search={<SearchInput {...searchProps} />}>
      <main style={{ maxWidth: 'var(--max-content)', margin: '0 auto', padding: 'var(--space-7) var(--gutter-mobile) calc(var(--tabbar-h) + var(--space-9) + env(safe-area-inset-bottom, 0px))' }}>
        <div className="only-mobile" style={{ marginBottom: 'var(--space-6)' }}>
          <SearchInput {...searchProps} />
        </div>

        {isLoading && <GuiaSkeleton />}

        {!isLoading && error && (
          <StateMessage
            tone="error"
            icon="alert"
            title={t('No hemos podido cargar la guía')}
            message={t('Comprueba tu sesión e inténtalo de nuevo.')}
            actionLabel={t('Reintentar')}
            onAction={() => window.location.reload()}
          />
        )}

        {!isLoading && !error && mappedTotal === 0 && (
          <EmptyState
            icon="clock"
            title={t('La guía está vacía')}
            message={isAdmin
              ? t('Ningún canal tiene programación asignada todavía. Abre «Editar canal» y asígnala en «Guía de programación».')
              : t('Aún no hay canales con programación. En cuanto se asignen, aquí verás qué dan ahora y luego.')}
          />
        )}

        {!isLoading && !error && mappedTotal > 0 && (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, margin: '0 0 var(--space-5)' }}>
              <span style={{ fontSize: 'var(--text-base)', fontWeight: 700, color: 'var(--text-primary)', letterSpacing: 'var(--tracking-tight)', textTransform: 'capitalize' }}>
                {dateLabel}
              </span>
              <span style={{ flex: 1 }} />
              <Button variant="secondary" size="sm" icon="clock" onClick={() => timelineRef.current?.scrollToNow()}>
                {t('Ahora')}
              </Button>
            </div>

            {shownSections.length === 0 ? (
              <EmptyState
                icon="search"
                title={t('Sin resultados')}
                message={t('Ningún canal ni programa coincide con «{query}».', { query: q.trim() })}
                actionLabel={t('Limpiar búsqueda')}
                onAction={() => setQ('')}
              />
            ) : (
              <GuiaTimeline
                ref={timelineRef}
                sections={shownSections}
                now={now}
                windowStart={windowStart}
                windowEnd={windowEnd}
                markedKeys={markedKeys}
                query={query}
                onProgram={(channel, prog) => { setSelError(''); setSel({ channel, prog }); }}
                onChannel={(channel) => play(channel.id)}
              />
            )}
          </>
        )}

        {sel && (
          <ProgramSheet
            sel={sel}
            now={now}
            marked={markedKeys.has(markKey(sel.channel.id, sel.prog.start))}
            busy={selBusy}
            error={selError}
            onClose={() => setSel(null)}
            onPlay={() => play(sel.channel.id)}
            onToggleMark={() => toggleMark(sel.channel, sel.prog)}
          />
        )}
      </main>
    </AppChrome>
  );
}

// The programme sheet: what a block opens. Play the channel, or señalar/quitar the
// programme for the Inicio hero (past programmes can only be "Ver canal").
function ProgramSheet({ sel, now, marked, busy, error, onClose, onPlay, onToggleMark }) {
  const { channel, prog } = sel;
  const live = prog.start <= now && now < prog.stop;
  const past = prog.stop <= now;

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const day = new Date(prog.start).toLocaleDateString(localeOf(), { weekday: 'long', day: 'numeric' });

  return (
    <div style={SHEET_OVERLAY} onClick={onClose}>
      <div className="kg-progsheet" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={SHEET_EYEBROW}>{channel.title}</span>
          <span style={{ flex: 1 }} />
          <IconButton icon="x" label={t('Cerrar')} size="sm" onClick={onClose} />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {live && <Badge variant="live">{t('En directo')}</Badge>}
          {past && <Badge>{t('Finalizado')}</Badge>}
          {!live && !past && <Badge variant="outline">{t('Empieza · {time}', { time: fmtTime(prog.start) })}</Badge>}
          {marked && <Badge variant="outline">{t('En el hero')}</Badge>}
        </div>

        <h3 style={SHEET_TITLE}>{prog.title}</h3>
        <div style={SHEET_TIME}>
          <span style={{ textTransform: 'capitalize' }}>{day}</span> · {fmtTime(prog.start)}–{fmtTime(prog.stop)}
        </div>
        {prog.description && <p style={SHEET_DESC}>{prog.description}</p>}

        {error && <div style={{ fontSize: 'var(--text-sm)', color: 'var(--danger-text)' }}>{error}</div>}

        <div style={{ display: 'flex', gap: 10, marginTop: 'var(--space-2)', flexWrap: 'wrap' }}>
          {live && (
            <>
              <Button icon="play" onClick={onPlay}>{t('Reproducir')}</Button>
              <Button variant="secondary" icon="star" disabled={busy} onClick={onToggleMark}>
                {marked ? t('Quitar del hero') : t('Destacar en Inicio')}
              </Button>
            </>
          )}
          {!live && !past && (
            <>
              <Button icon="star" disabled={busy} onClick={onToggleMark}>
                {marked ? t('Quitar del hero') : t('Destacar en Inicio')}
              </Button>
              <Button variant="secondary" icon="play" onClick={onPlay}>{t('Ver canal')}</Button>
            </>
          )}
          {past && <Button icon="play" onClick={onPlay}>{t('Ver canal')}</Button>}
        </div>
        <style>{`
          .kg-progsheet {
            position: fixed; z-index: 71; left: 0; right: 0; bottom: 0;
            display: flex; flex-direction: column; gap: 12px;
            background: var(--surface-2); border: 1px solid var(--border-subtle);
            border-radius: var(--radius-xl) var(--radius-xl) 0 0; padding: 18px 18px calc(18px + env(safe-area-inset-bottom));
            box-shadow: var(--shadow-lg);
          }
          @media (min-width: 768px) {
            .kg-progsheet {
              left: 50%; right: auto; bottom: auto; top: 50%;
              transform: translate(-50%, -50%);
              width: min(460px, calc(100vw - 48px)); border-radius: var(--radius-xl);
              padding: 22px;
            }
          }
        `}</style>
      </div>
    </div>
  );
}

function GuiaSkeleton() {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <Skeleton variant="line" width={180} height={16} />
      <div style={{ border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-lg)', padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
            <Skeleton variant="card" style={{ width: 40, height: 24, borderRadius: 'var(--radius-sm)', flexShrink: 0 }} />
            <Skeleton variant="line" width="30%" height={12} />
            <Skeleton variant="line" width="55%" height={26} style={{ borderRadius: 'var(--radius-md)' }} />
          </div>
        ))}
      </div>
    </div>
  );
}

// ---- styles ----
const SHEET_OVERLAY = {
  position: 'fixed', inset: 0, zIndex: 70,
  background: 'rgba(13,10,11,0.6)', backdropFilter: 'blur(6px)',
};
const SHEET_EYEBROW = {
  fontSize: 'var(--text-2xs)', fontWeight: 700, letterSpacing: 'var(--tracking-wider)',
  textTransform: 'uppercase', color: 'var(--text-muted)',
  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
};
const SHEET_TITLE = {
  margin: 0, fontSize: 'var(--text-lg)', fontWeight: 800,
  letterSpacing: 'var(--tracking-tight)', color: 'var(--text-primary)', lineHeight: 1.2,
};
const SHEET_TIME = { fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' };
const SHEET_DESC = { margin: 0, fontSize: 'var(--text-sm)', color: 'var(--text-secondary)', lineHeight: 1.5 };
