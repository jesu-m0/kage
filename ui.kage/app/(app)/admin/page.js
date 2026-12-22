'use client';

import { useEffect, useState } from 'react';
import useSWR from 'swr';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { NavBar, Badge, Button, StateMessage, Icon } from '@/components/ds';
import ServerStatusDot from '@/components/ServerStatusDot';
import { clock as fmtTime, lang, localeOf, placeName, t, tp, tServer } from '@/lib/i18n';

const fetcher = (path) => api(path);

// Re-render every `ms` so values derived from the wall clock (the live watch-time counter,
// the "actualizado hace X" indicator) advance smoothly between the 5s data polls.
function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}

// Admin-only operational panel (Phase 4). RequireAuth (the (app) layout) already guarantees
// a signed-in user; here we additionally gate on role `admin`. The backend gates the
// same way — this client check just avoids a pointless fetch and shows a friendly notice.
// Polls /admin/status every 5s for a live view of who's watching what, the Acestream engine
// state and slot usage, recent backend events, and lets the admin cut a stuck session.
export default function AdminPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';

  const [updatedAt, setUpdatedAt] = useState(null); // client time of the last successful poll
  const { data, error, isLoading, mutate } = useSWR(
    isAdmin ? '/admin/status' : null,
    fetcher,
    { refreshInterval: 5000, revalidateOnFocus: true, onSuccess: () => setUpdatedAt(Date.now()) }
  );

  // Channel health is heavier (it scans the catalog) and changes slowly, so poll it less often
  // than the live status. Read-mostly: the only writes are the optional admin labels.
  const { data: healthData, mutate: mutateHealth } = useSWR(
    isAdmin ? '/admin/health' : null,
    fetcher,
    { refreshInterval: 15000, revalidateOnFocus: true }
  );

  // Usage metrics (friendly daily numbers). Changes slowly; poll gently.
  const { data: metricsData } = useSWR(
    isAdmin ? '/admin/metrics' : null,
    fetcher,
    { refreshInterval: 15000, revalidateOnFocus: true }
  );

  // Comprobador de fuentes: its own light endpoint, polled fast only while a "Comprobar todo" is
  // queued (a number in state: an inline function would restart SWR's timer on every render).
  const [probeRefresh, setProbeRefresh] = useState(30000);
  const { data: probeData, mutate: mutateProbe } = useSWR(
    isAdmin ? '/admin/probe' : null,
    fetcher,
    { refreshInterval: probeRefresh, revalidateOnFocus: true }
  );
  const probeQueued = probeData ? Object.values(probeData.routes || {}).reduce((n, r) => n + (r.queued || 0), 0) : 0;
  useEffect(() => { setProbeRefresh(probeQueued > 0 ? 4000 : 30000); }, [probeQueued > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  const [probeAsk, setProbeAsk] = useState(null); // null | 'sending' | 'error'
  async function runProbe() {
    setProbeAsk('sending');
    try {
      const r = await api('/admin/probe/run', { method: 'POST' });
      await mutateProbe(r.status, { revalidate: false });
      setProbeAsk(null);
    } catch {
      setProbeAsk('error');
    }
  }

  const [killing, setKilling] = useState(null); // `${userSub}:${channelId}` being cut
  const [labeling, setLabeling] = useState(null); // channel id whose label is being changed

  async function setLabel(id, label) {
    setLabeling(id);
    try {
      await api(`/admin/channels/${id}/label`, { method: 'POST', body: { label } });
      await mutateHealth();
    } catch {
      /* next poll reflects reality */
    } finally {
      setLabeling(null);
    }
  }

  async function kill(s) {
    const key = `${s.userSub}:${s.channelId}`;
    setKilling(key);
    try {
      await api('/admin/sessions/kill', { method: 'POST', body: { userSub: s.userSub, channelId: s.channelId } });
      await mutate();
    } catch {
      /* leave the row; the next poll reflects reality */
    } finally {
      setKilling(null);
    }
  }

  const back = (
    <Button variant="ghost" size="sm" icon="arrow-left" onClick={() => { window.location.href = '/'; }}>
      {t('Catálogo')}
    </Button>
  );

  return (
    <div style={{ minHeight: '100dvh' }}>
      <NavBar brand="kage" trailing={back} status={<ServerStatusDot />} />

      <main style={{ maxWidth: 'var(--max-content)', margin: '0 auto', padding: 'var(--space-7) var(--gutter-mobile) var(--space-9)' }}>
        <header style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 'var(--space-4)', flexWrap: 'wrap', marginBottom: 'var(--space-7)' }}>
          <div>
            <h1 style={{ fontSize: 'var(--text-xl)', fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)', margin: 0 }}>
              {t('Panel de administración')}
            </h1>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', margin: '6px 0 0' }}>
              <span style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>{t('Estado en vivo de Kage')}</span>
              {isAdmin && <LastUpdated at={updatedAt} error={error} />}
            </div>
          </div>
          {isAdmin && (
            <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
              <Button variant="secondary" size="sm" icon="sliders" onClick={() => { window.location.href = '/ajustes'; }}>{t('Ajustes')}</Button>
              <Button variant="secondary" size="sm" icon="tv" onClick={() => { window.location.href = '/canal/catalogo/nuevo'; }}>
                {t('Nuevo canal del catálogo')}
              </Button>
            </div>
          )}
        </header>

        {!isAdmin && (
          <StateMessage
            icon="lock"
            tone="error"
            title={t('Solo para administradores')}
            message={t('Tu cuenta no tiene permiso para ver el panel.')}
            actionLabel={t('Volver al catálogo')}
            onAction={() => { window.location.href = '/'; }}
          />
        )}

        {isAdmin && error && (
          <StateMessage
            icon="alert"
            tone="error"
            title={t('No hemos podido cargar el panel')}
            message={t('Comprueba tu sesión e inténtalo de nuevo.')}
            actionLabel={t('Reintentar')}
            onAction={() => mutate()}
          />
        )}

        {isAdmin && !error && (
          <>
            <StatCards data={data} loading={isLoading && !data} />
            <Metrics data={metricsData} />
            <Sessions data={data} loading={isLoading && !data} killing={killing} onKill={kill} updatedAt={updatedAt} />
            <Prober data={probeData} queued={probeQueued} ask={probeAsk} onRun={runProbe} />
            <Health data={healthData} labeling={labeling} onLabel={setLabel} />
            <Events data={data} loading={isLoading && !data} />
          </>
        )}
      </main>
    </div>
  );
}

/* ------------------------------------------------------------------ sections */

// Comprobador de fuentes (api.kage core/prober.js): one line per way out — how many sources work,
// what's left, what it's doing — and "Comprobar todo ahora", which puts every active source at the
// front of both queues. It runs one Acestream check at a time per engine, so a full run takes a
// while (~30 s per source); the line counts down as it goes.
const ROUTE_NAME = { direct: t('Sin VPN'), vpn: t('Con VPN') };
function Prober({ data, queued, ask, onRun }) {
  const mins = (ms) => (ms >= 3600000 ? `${+(ms / 3600000).toFixed(1)} h`.replace('.', lang === 'es' ? ',' : '.') :`${Math.round(ms / 60000)} min`);
  const routes = data ? Object.entries(data.routes || {}) : [];
  return (
    <section style={{ marginBottom: 'var(--space-7)' }}>
      <SectionTitle icon="search">{t('Comprobador de fuentes')}</SectionTitle>
      <div style={{ background: 'var(--surface-1)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-lg)', overflow: 'hidden' }}>
        {!data ? (
          <Pad><Dim>{t('Cargando…')}</Dim></Pad>
        ) : !data.enabled ? (
          <Pad><Dim>{t('Apagado (PROBE_EVERY_MS=0).')}</Dim></Pad>
        ) : (
          <>
            <div style={{ padding: 'var(--space-4) var(--space-5)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
              <div style={{ flex: 1, minWidth: 220, fontSize: 'var(--text-xs)', color: 'var(--text-muted)', lineHeight: 1.5 }}>
                {t('Prueba cada fuente sola, con y sin VPN. Las de vuestros canales (favoritos o vistos en 30 días) cada {hot}, el resto cada {normal}; las archivadas, cada {archivedHot} si son de vuestros canales y cada {archived} las demás.', {
                  hot: mins(data.every_ms.hot),
                  normal: mins(data.every_ms.normal),
                  archivedHot: mins(data.every_ms.archived_hot ?? data.every_ms.archived),
                  archived: mins(data.every_ms.archived),
                })}
                {data.night && data.night.factor > 1 && ` ${t('De {from}:00 a {to}:00, {n} veces más despacio.', { from: data.night.from_h, to: data.night.to_h, n: data.night.factor })}`}
                {data.archive_after_ms > 0 && ` ${t('Archiva sola la que lleva {n} días sin funcionar por ninguna salida (nunca la última de un canal) y la recupera en cuanto funciona.', { n: Math.round(data.archive_after_ms / 86400000) })}`}
              </div>
              <Button variant="secondary" size="sm" icon="refresh" disabled={queued > 0 || ask === 'sending'} onClick={onRun}>
                {queued > 0 ? t('Comprobando · quedan {n}', { n: queued }) : ask === 'sending' ? t('Pidiendo…') : t('Comprobar todo ahora')}
              </Button>
            </div>
            {ask === 'error' && <Pad><span style={{ fontSize: 'var(--text-sm)', color: 'var(--danger-text)' }}>{t('No se ha podido pedir. Prueba otra vez.')}</span></Pad>}
            {routes.map(([key, r]) => {
              const what = !r.up
                ? (key === 'vpn' ? (data.vpn_backoff_until ? t('la VPN no se levanta · reintenta a las {time}', { time: fmtTime(data.vpn_backoff_until) }) : t('túnel apagado · se enciende solo cuando toca comprobar')) : t('sin salida'))
                : r.checking ? t('comprobando «{channel}» · fuente {n}', { channel: r.checking.title, n: r.checking.source })
                  : r.ace_paused_until ? t('Acestream en pausa: el engine no contestaba (hasta las {time})', { time: fmtTime(r.ace_paused_until) })
                    : r.busy ? t('alguien está viendo por aquí: solo IPTV, salvo lo que se pida a mano')
                      : r.due > 0 ? t('esperando turno') : t('al día');
              return (
                <div key={key} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', flexWrap: 'wrap', padding: 'var(--space-4) var(--space-5)', borderTop: '1px solid var(--border-subtle)' }}>
                  <div style={{ flex: 1, minWidth: 200 }}>
                    <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-primary)', fontWeight: 'var(--weight-medium)' }}>
                      {key === 'vpn' ? '🛡️' : '🌐'} {ROUTE_NAME[key] || key}{key === 'vpn' && r.country ? ` · ${placeName({ label: r.country })}` : ''}
                    </div>
                    <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>{what}</div>
                  </div>
                  <span title={t('Fuentes que funcionaron en su última comprobación por esta salida')} style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
                    ✅ {t('{n} de {total}', { n: r.ok, total: data.sources })}
                  </span>
                  <span title={t('Comprobaciones que ya tocan (o pedidas a mano)')} style={{ fontSize: 'var(--text-sm)', color: 'var(--text-muted)' }}>
                    ⏳ {Math.max(r.due, r.queued)}
                  </span>
                </div>
              );
            })}
            <div style={{ padding: 'var(--space-3) var(--space-5)', borderTop: '1px solid var(--border-subtle)', fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>
              🗄️ {t('{n} archivadas de {total}', { n: data.archived, total: data.sources })}
              {(data.archived_since_boot > 0 || data.unarchived_since_boot > 0) && ` · ${t('desde el último arranque: {archived} archivadas, {back} recuperadas', { archived: data.archived_since_boot, back: data.unarchived_since_boot })}`}
              {' · '}{t('{n} fuentes de vuestros canales', { n: data.hot })}
            </div>
          </>
        )}
      </div>
    </section>
  );
}

function StatCards({ data, loading }) {
  const engine = data?.engine;
  const ace = data?.acestream;

  // Engine pill: not configured → neutral; configured & reachable → live; configured & down → danger.
  let engineBadge = <Badge variant="neutral">—</Badge>;
  if (engine) {
    if (!engine.configured) engineBadge = <Badge variant="neutral">{t('No configurado')}</Badge>;
    else if (engine.reachable) engineBadge = <Badge variant="live">{t('Activo')}</Badge>;
    else engineBadge = <Badge variant="danger" dot>{t('Caído')}</Badge>;
  }

  const pct = ace && ace.max > 0 ? Math.min(100, Math.round((ace.active / ace.max) * 100)) : 0;
  const full = ace && ace.active >= ace.max;

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 'var(--space-4)', marginBottom: 'var(--space-7)' }}>
      <Card label={t('Motor Acestream')}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {loading ? <Dim>{t('cargando…')}</Dim> : engineBadge}
        </div>
      </Card>

      <Card label={t('Slots Acestream')}>
        {loading || !ace ? (
          <Dim>{t('cargando…')}</Dim>
        ) : (
          <>
            <div style={{ fontSize: 'var(--text-xl)', fontWeight: 'var(--weight-bold)', color: full ? 'var(--danger-text)' : 'var(--text-primary)' }}>
              {ace.active} <span style={{ fontSize: 'var(--text-md)', color: 'var(--text-muted)', fontWeight: 'var(--weight-medium)' }}>/ {ace.max}</span>
            </div>
            <div style={{ marginTop: 8, height: 6, borderRadius: 'var(--radius-pill)', background: 'var(--surface-3)', overflow: 'hidden' }}>
              <div style={{ width: `${pct}%`, height: '100%', borderRadius: 'var(--radius-pill)', background: full ? 'var(--danger)' : 'var(--accent)', transition: 'width var(--duration-fast) var(--ease-standard)' }} />
            </div>
          </>
        )}
      </Card>

      <Card label={t('Sesiones activas')}>
        {loading || !data ? (
          <Dim>{t('cargando…')}</Dim>
        ) : (
          <div style={{ fontSize: 'var(--text-xl)', fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)' }}>
            {data.sessions.length}
          </div>
        )}
      </Card>
    </div>
  );
}

// Friendly usage numbers for today (Phase 8) + the most-watched channels. Derived server-side
// from persisted counters, so they survive restarts.
function Metrics({ data }) {
  const top = data?.top || [];
  const maxTop = top.reduce((m, ch) => Math.max(m, ch.count), 0) || 1;

  return (
    <section style={{ marginBottom: 'var(--space-7)' }}>
      <SectionTitle icon="signal">{t('Hoy en Kage')}</SectionTitle>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 'var(--space-4)', marginBottom: 'var(--space-4)' }}>
        <Card label={t('Reproducciones')}><Stat>{data ? data.plays : '—'}</Stat></Card>
        <Card label={t('Usuarios')}><Stat>{data ? data.users : '—'}</Stat></Card>
        <Card label={t('Pico simultáneo')}><Stat>{data ? data.peak : '—'}</Stat></Card>
        <Card label={t('Errores')}><Stat tone={data && data.errors > 0 ? 'danger' : undefined}>{data ? data.errors : '—'}</Stat></Card>
      </div>

      <div style={{ background: 'var(--surface-1)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-lg)', overflow: 'hidden' }}>
        <div style={{ padding: 'var(--space-3) var(--space-5)', borderBottom: '1px solid var(--border-subtle)', fontSize: 'var(--text-2xs)', fontWeight: 'var(--weight-bold)', letterSpacing: 'var(--tracking-wider)', textTransform: 'uppercase', color: 'var(--text-muted)' }}>
          {t('Más vistos hoy')}
        </div>
        {!data ? (
          <Pad><Dim>{t('Cargando…')}</Dim></Pad>
        ) : top.length === 0 ? (
          <Pad><Dim>{t('Todavía nadie ha visto nada hoy.')}</Dim></Pad>
        ) : (
          top.map((ch, i) => (
            <div key={ch.id} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', padding: 'var(--space-3) var(--space-5)', borderTop: i === 0 ? 'none' : '1px solid var(--border-subtle)' }}>
              <span style={{ flex: 1, fontSize: 'var(--text-sm)', color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{ch.title}</span>
              <div style={{ width: 120, height: 6, borderRadius: 'var(--radius-pill)', background: 'var(--surface-3)', overflow: 'hidden' }}>
                <div style={{ width: `${Math.round((ch.count / maxTop) * 100)}%`, height: '100%', background: 'var(--accent)', borderRadius: 'var(--radius-pill)' }} />
              </div>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)', color: 'var(--text-muted)', minWidth: 28, textAlign: 'right' }}>{ch.count}</span>
            </div>
          ))
        )}
      </div>
    </section>
  );
}

function Sessions({ data, loading, killing, onKill, updatedAt }) {
  const rows = data?.sessions || [];
  const now = useNow(1000); // tick so the watch-time counter advances between polls

  return (
    <section style={{ marginBottom: 'var(--space-7)' }}>
      <SectionTitle icon="signal">{t('Sesiones activas')}</SectionTitle>

      <div style={{ background: 'var(--surface-1)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-lg)', overflow: 'hidden' }}>
        {loading && !data ? (
          <Pad><Dim>{t('Cargando…')}</Dim></Pad>
        ) : rows.length === 0 ? (
          <Pad><Dim>{t('No hay nadie viendo nada ahora mismo.')}</Dim></Pad>
        ) : (
          rows.map((s, i) => {
            const key = `${s.userSub}:${s.channelId}`;
            const isAce = s.kind === 'acestream';
            // Live watch time: server-measured duration at the last poll, advanced by the
            // client clock since then (skew-free — both terms are client-relative deltas).
            const liveMs = (s.durationMs ?? 0) + (updatedAt ? Math.max(0, now - updatedAt) : 0);
            const startTip = updatedAt ? t('Activa desde {time}', { time: fmtTime(updatedAt - s.durationMs) }) : undefined;
            return (
              <div
                key={key}
                style={{
                  display: 'flex', alignItems: 'center', gap: 'var(--space-4)', flexWrap: 'wrap',
                  padding: 'var(--space-4) var(--space-5)',
                  borderTop: i === 0 ? 'none' : '1px solid var(--border-subtle)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 120 }}>
                  <Icon name="user" size={16} style={{ color: 'var(--text-muted)' }} />
                  <span style={{ fontSize: 'var(--text-sm)', color: 'var(--text-primary)', fontWeight: 'var(--weight-medium)' }}>{s.user}</span>
                </div>
                <span style={{ flex: 1, minWidth: 140, fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>{s.channel}</span>
                <Badge variant={isAce ? 'outline' : 'neutral'}>{isAce ? 'Acestream' : 'IPTV'}</Badge>
                <span title={startTip} style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)', color: 'var(--text-muted)', minWidth: 56, textAlign: 'right', cursor: startTip ? 'default' : undefined }}>{fmtDuration(liveMs)}</span>
                <Button
                  variant="danger"
                  size="sm"
                  icon="x"
                  disabled={killing === key}
                  onClick={() => onKill(s)}
                >
                  {killing === key ? t('Cortando…') : t('Cortar')}
                </Button>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}

// Channel health (Phase 6). Read-mostly: a worst-first list of channels that aren't healthy
// or have user reports. The system self-heals, so this needs no babysitting; the only actions
// are tagging the two states a machine can't infer — "caído temporal" (auto-expires) and
// "solo VPN" (sticky) — or clearing a tag.
const HEALTH_STATUS = {
  down: { variant: 'danger', text: t('Caído') },
  temp_down: { variant: 'danger', text: t('Caído (temporal)') },
  vpn: { variant: 'outline', text: t('Solo VPN') },
  flaky: { variant: 'neutral', text: t('Puede fallar') },
};

function Health({ data, labeling, onLabel }) {
  const rows = data?.items || [];

  return (
    <section style={{ marginBottom: 'var(--space-7)' }}>
      <SectionTitle icon="alert">{t('Salud de canales')}</SectionTitle>

      <div style={{ background: 'var(--surface-1)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-lg)', overflow: 'hidden' }}>
        {!data ? (
          <Pad><Dim>{t('Cargando…')}</Dim></Pad>
        ) : rows.length === 0 ? (
          <Pad><Dim>{t('Todo en orden — ningún canal con problemas.')}</Dim></Pad>
        ) : (
          rows.map((c, i) => {
            const st = HEALTH_STATUS[c.status] || { variant: 'neutral', text: c.status };
            const busy = labeling === c.id;
            return (
              <div
                key={c.id}
                style={{
                  display: 'flex', alignItems: 'center', gap: 'var(--space-4)', flexWrap: 'wrap',
                  padding: 'var(--space-4) var(--space-5)',
                  borderTop: i === 0 ? 'none' : '1px solid var(--border-subtle)',
                }}
              >
                <div style={{ flex: 1, minWidth: 160 }}>
                  <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-primary)', fontWeight: 'var(--weight-medium)' }}>{c.title}</div>
                  <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>
                    {t(c.category || '')}
                    {c.reports > 0 && ` · ${tp(c.reports, '{n} aviso', '{n} avisos')}`}
                  </div>
                </div>
                <Badge variant={st.variant}>{st.text}</Badge>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => onLabel(c.id, 'temp_down')}>{t('Caído temporal')}</Button>
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => onLabel(c.id, 'vpn')}>{t('Solo VPN')}</Button>
                  {c.label && <Button variant="ghost" size="sm" disabled={busy} onClick={() => onLabel(c.id, null)}>{t('Quitar etiqueta')}</Button>}
                </div>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}

function Events({ data, loading }) {
  const rows = data?.events || [];

  return (
    <section>
      <SectionTitle icon="list">{t('Eventos recientes')}</SectionTitle>

      <div style={{ background: 'var(--surface-1)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-lg)', overflow: 'hidden' }}>
        {loading && !data ? (
          <Pad><Dim>{t('Cargando…')}</Dim></Pad>
        ) : rows.length === 0 ? (
          <Pad><Dim>{t('Sin eventos todavía.')}</Dim></Pad>
        ) : (
          rows.map((e, i) => (
            <div
              key={e.id}
              style={{
                display: 'flex', alignItems: 'baseline', gap: 'var(--space-4)',
                padding: 'var(--space-3) var(--space-5)',
                borderTop: i === 0 ? 'none' : '1px solid var(--border-subtle)',
              }}
            >
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)', color: 'var(--text-muted)', flexShrink: 0 }}>{fmtTime(e.ts)}</span>
              <span style={{ width: 8, height: 8, borderRadius: '50%', background: LEVEL_COLOR[e.level] || 'var(--text-muted)', flexShrink: 0, alignSelf: 'center' }} />
              <span style={{ flex: 1, fontSize: 'var(--text-sm)', color: 'var(--text-primary)' }}>{tServer(e.text)}</span>
              {e.user && <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)', flexShrink: 0 }}>{e.user}</span>}
            </div>
          ))
        )}
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------- pieces */

function Card({ label, children }) {
  return (
    <div style={{ background: 'var(--surface-1)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-lg)', padding: 'var(--space-5)' }}>
      <div style={{ fontSize: 'var(--text-2xs)', fontWeight: 'var(--weight-bold)', letterSpacing: 'var(--tracking-wider)', textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 10 }}>
        {label}
      </div>
      {children}
    </div>
  );
}

function Stat({ children, tone }) {
  return (
    <div style={{ fontSize: 'var(--text-xl)', fontWeight: 'var(--weight-bold)', color: tone === 'danger' ? 'var(--danger-text)' : 'var(--text-primary)' }}>
      {children}
    </div>
  );
}

function SectionTitle({ icon, children }) {
  return (
    <h2 style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--text-md)', fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)', margin: '0 0 var(--space-4)' }}>
      <Icon name={icon} size={18} style={{ color: 'var(--text-secondary)' }} />
      {children}
    </h2>
  );
}

// Freshness pill: a colored status dot + "actualizado hace X", ticking every second, with the
// exact timestamp in a hover tooltip. Green while fresh, amber if a poll is overdue, red on error.
function LastUpdated({ at, error }) {
  const now = useNow(1000);
  if (error) return <Freshness color="var(--danger)" label={t('Error al actualizar')} title={t('La última actualización falló')} />;
  if (!at) return <Freshness color="var(--text-muted)" label={t('Conectando…')} />;
  const ageMs = Math.max(0, now - at); // `now` ticks once a second: right after a refresh it's behind
  const color = ageMs < 8000 ? 'var(--accent)' : ageMs < 20000 ? '#E0A33E' : 'var(--danger)';
  return (
    <Freshness
      color={color}
      label={t('Actualizado hace {age}', { age: fmtAge(ageMs) })}
      title={t('Última actualización: {when}', { when: new Date(at).toLocaleString(localeOf()) })}
    />
  );
}

function Freshness({ color, label, title }) {
  return (
    <span title={title} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 'var(--text-sm)', color: 'var(--text-secondary)', cursor: title ? 'default' : undefined }}>
      <span style={{ width: 8, height: 8, borderRadius: '50%', background: color, flexShrink: 0 }} />
      {label}
    </span>
  );
}

const Pad = ({ children }) => <div style={{ padding: 'var(--space-6) var(--space-5)' }}>{children}</div>;
const Dim = ({ children }) => <span style={{ fontSize: 'var(--text-sm)', color: 'var(--text-muted)' }}>{children}</span>;

const LEVEL_COLOR = {
  info: 'var(--text-muted)',
  warn: '#E0A33E', // no warning token in the palette (green/red only); a one-off amber
  error: 'var(--danger-text)',
};

/* -------------------------------------------------------------------- format */

// "18s" / "3m" / "1h" — compact age (used for the "actualizado hace X" indicator).
function fmtAge(ms) {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h`;
}

// "3:05" (m:ss) / "1:02:30" (h:mm:ss) — clock-style watch time of a live session.
function fmtDuration(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}