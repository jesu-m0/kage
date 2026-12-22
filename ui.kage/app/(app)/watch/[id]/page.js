'use client';

// Channel page (/watch/[id]) — the redesign's replacement for the old fullscreen player modal
// It autostarts playback and lays out around it: channel
// meta, the "Programación" AHORA/LUEGO strip (from /epg/now, for admin-mapped channels),
// the per-source "Fuentes" list (use/try/archive),
// the archived sub-list, live metrics + a dynamic status line. Desktop: video left, sources right;
// mobile: video on top, the rest stacked. Ad-hoc (pasted) sources have no id, so they keep the
// modal — only catalog/user channels get this route.
//
// Mando (Phase 11.1) — this page now plays three roles depending on the device:
//  · plain browser: local playback, as always.
//  · linked TV (remote.enabled): the whole page IS the video — fullscreen stage, no chrome,
//    just a channel badge that fades out. The phone is the UI.
//  · phone with a TV linked (useMando().linked): playback is DELEGATED — opening the page
//    puts the channel on the TV, no local <video> mounts, and the stage area becomes a
//    remote (controls + status), while the sources/failover column drives the TV too.
//    "Ver aquí en el móvil" opts this visit out of delegation.

import { useEffect, useRef, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import useSWR from 'swr';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useRemoteControl } from '@/lib/remoteControl';
import { useMando, tvStatus } from '@/lib/mando';
import { usePlayback, statusLine } from '@/lib/usePlayback';
import { useVpn } from '@/lib/vpn';
import { useDayMark } from '@/lib/hero';
import { timeAgo } from '@/lib/time';
import MandoControls from '@/components/MandoControls';
import PlayerStage from '@/components/PlayerStage';
import NowNext from '@/components/NowNext';
import ChannelHop from '@/components/ChannelHop';
import { Icon, Badge, Toggle, LanguageFlag, StateMessage, Skeleton } from '@/components/ds';
import { lang, placeName, t, tp, tx } from '@/lib/i18n';

const fetcher = (path) => api(path);

// Telemetría P2P (peers/velocidad) del engine. El backend saca el stat_url de la MISMA sesión HLS del
// reproductor (manifest.m3u8?format=json con su pid) y solo lee ese stat_url: no abre una segunda
// sesión, que competiría con los segmentos. Si algún día se nota en el streaming, este es el
// interruptor.
const POLL_STATS = true;
const POLL_STATS_FIRST_DELAY_MS = 8000; // (solo si POLL_STATS) retrasar el 1er poll fuera de la ventana frágil del buffer
const POLL_STATS_INTERVAL_MS = 5000;

// No 'flaky'/"Puede fallar": a channel only shows a health badge when it's truly unusable (all
// sources down) or an admin labelled it (temp_down/vpn) — see core/health.js statusOf. Per-source
// failures still show as the fail count on each source row below, not as a relative channel badge.
const HEALTH_BADGE = {
  down: { variant: 'danger', text: t('Caído') },
  temp_down: { variant: 'danger', text: t('Caído') },
  vpn: { variant: 'outline', text: 'VPN' },
};

const fmtMbps = (kbps) => (kbps == null ? null : (kbps / 1000).toFixed(1).replace('.', lang === 'es' ? ',' : '.') + ' Mb/s');

export default function WatchPage() {
  const { id } = useParams();
  const router = useRouter();
  const { user } = useAuth();
  // While "Comprobar ahora" runs, the channel is re-read every few seconds so each source's marks
  // fill in as the checks land. A number held in state (an inline function would restart SWR's timer on every render),
  // switched on/off by the effect below when the backend stops reporting `probe_pending`.
  const [probeRefresh, setProbeRefresh] = useState(0);
  const { data, error, isLoading, mutate } = useSWR(id ? `/channels/${id}` : null, fetcher, { refreshInterval: probeRefresh });
  const { data: favData, mutate: mutateFav } = useSWR('/favorites', fetcher);
  // Guía: the same shared snapshot /guia polls (SWR dedupes across pages). Absence of this
  // channel's id ⇒ unmapped ⇒ the strip hides (admins get a hint instead).
  const { data: epgData } = useSWR('/epg/now', fetcher, { refreshInterval: 60 * 1000 });
  const epgEntry = epgData?.channels?.[id] || null;

  const channel = data?.channel || null;

  const remote = useRemoteControl();
  // Local playback (state, source in play, pick/retry/failover, mando handlers + reportState) is the
  // shared hook — the TV page (/tv/watch) mounts the same one. What stays here is the layout and the
  // phone's DELEGATED role below.
  const pb = usePlayback({ id, channel, remote });
  const { player, metrics, setMetrics, retryKey, media, stageRef, sources, order, activeList, archivedList, autoFailover, onPlayerState, onChangeActive, onMediaFlags } = pb;
  const [stats, setStats] = useState(null); // acestream peers/speed
  const [copied, setCopied] = useState(false);
  // «Destacar hoy»: this channel on Inicio's hero (and the Destacados rows) until 04:00.
  const dayMark = useDayMark(id);
  const { vpn } = useVpn(); // only for the status line ("· VPN Francia") — the switch lives in the navbar

  // Which of the three roles is this page playing? (see header comment)
  const tvMode = !!remote?.enabled; // this browser IS a linked TV → fullscreen stage
  const mando = useMando();
  const [watchHere, setWatchHere] = useState(false); // per-visit opt-out of delegation
  // Sticky latch: once this visit delegated to a TV, an offline blip must NOT auto-start
  // local playback (sudden sound on the phone) — going local is the user's call.
  const delegatedOnceRef = useRef(false);
  if (!tvMode && !watchHere && mando.linked) delegatedOnceRef.current = true;
  const delegated = !tvMode && !watchHere && (mando.linked || delegatedOnceRef.current);
  const tvState = delegated ? mando.view : null;

  // TV mode: surface the channel name for a few seconds after a (remote) channel change,
  // then get out of the way.
  const [tvBadge, setTvBadge] = useState(true);
  useEffect(() => {
    if (!tvMode) return undefined;
    setTvBadge(true);
    const timer = setTimeout(() => setTvBadge(false), 5000);
    return () => clearTimeout(timer);
  }, [tvMode, id]);

  const toggleFailover = (v) => {
    if (delegated) { mando.send('set_failover', { on: v }, { autoFailover: v }); return; }
    pb.setFailover(v);
  };

  // The source in play. Local: the hook's (explicit pick, else the best-ranked source). Delegated:
  // the TV's reported source (only trusted once the TV is on THIS channel), pending intents included.
  const currentIdx = delegated
    ? (tvState?.channelId === id && typeof tvState?.activeIdx === 'number' && order.includes(tvState.activeIdx)
      ? tvState.activeIdx
      : (order.length ? order[0] : 0))
    : pb.currentIdx;
  const isAcestream = sources[currentIdx]?.type === 'acestream';
  const isFav = (favData?.items || []).some((f) => f.id === id);

  // "Comprobar ahora": the prober checks this channel's sources next, with and without VPN.
  const pendingChecks = sources.reduce((n, s) => n + (s.probe_pending ? (s.probe_pending.direct ? 1 : 0) + (s.probe_pending.vpn ? 1 : 0) : 0), 0);
  useEffect(() => { setProbeRefresh(pendingChecks > 0 ? 4000 : 0); }, [pendingChecks > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  const [probeAsk, setProbeAsk] = useState(null); // null | 'sending' | 'error'
  const lastChecked = activeList.reduce((last, s) => Math.max(last, s.probe?.checked_at || 0, s.probe_alt?.checked_at || 0), 0);
  async function probeNow() {
    setProbeAsk('sending');
    // The re-reads may reorder the sources (a fresh result ranks them): pin the one in play first,
    // so the player never jumps to another source while someone is watching.
    if (!delegated && pb.activeIdx == null) pb.setActiveIdx(currentIdx);
    try {
      await api(`/channels/${id}/probe`, { method: 'POST' });
      await mutate();
      setProbeAsk(null);
    } catch {
      setProbeAsk('error');
    }
  }

  // Poll the engine for live P2P stats while an Acestream source is playing.
  useEffect(() => {
    if (!POLL_STATS || !isAcestream || player.phase !== 'playing') { setStats(null); return undefined; }
    let alive = true;
    let interval;
    const poll = async () => {
      try { const r = await api(`/stream/${id}/stats?src=${currentIdx}`); if (alive) setStats(r); }
      catch { if (alive) setStats(null); }
    };
    // Retrasar el primer poll fuera de la ventana frágil del buffer inicial (prudencia: el backend
    // ya no abre sesión, solo lee el stat_url de la del reproductor, que cachea).
    const first = setTimeout(() => {
      if (!alive) return;
      poll();
      interval = setInterval(poll, POLL_STATS_INTERVAL_MS);
    }, POLL_STATS_FIRST_DELAY_MS);
    return () => { alive = false; clearTimeout(first); clearInterval(interval); };
  }, [id, currentIdx, isAcestream, player.phase]);

  // Delegated: opening this page IS the remote action — put the channel on the TV, once
  // per channel id. If the TV is already on it (arriving from /mando), don't re-send:
  // that would needlessly restart playback.
  const sentToTvRef = useRef(null);
  useEffect(() => {
    if (!delegated || !channel) return;
    if (sentToTvRef.current === id) return;
    sentToTvRef.current = id;
    if (mando.view?.channelId !== id) {
      mando.send('open_channel', { channelId: id }, { channelId: id, channelTitle: channel.title });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [delegated, channel, id]);

  // Switch to a source (use / try / probar de nuevo). Local: the hook resets transient state and
  // forces a fresh attach. Delegated: it's the TV's attach, so it's just a command.
  const pick = (idx) => {
    if (idx === currentIdx) return;
    if (delegated) { mando.send('set_source', { idx }, { activeIdx: idx }); return; }
    setStats(null);
    pb.jumpTo(idx);
  };

  async function toggleFavorite() {
    try {
      await api(`/favorites/${id}`, { method: isFav ? 'DELETE' : 'POST' });
      mutateFav();
    } catch { /* next revalidation reflects reality */ }
  }

  async function archiveSource(idx) {
    try {
      await api(`/channels/${id}/sources/${idx}/archive`, { method: 'POST' });
      const res = await mutate();
      // If we just archived the source in play, jump to the best remaining active one.
      if (idx === currentIdx) {
        const newOrder = res?.channel?.source_order || [];
        if (delegated) {
          if (newOrder.length) mando.send('set_source', { idx: newOrder[0] }, { activeIdx: newOrder[0] });
        } else {
          setStats(null);
          pb.jumpTo(newOrder.length ? newOrder[0] : 0);
        }
      }
    } catch { /* ignore */ }
  }

  function share() {
    try { navigator.clipboard?.writeText(window.location.href); setCopied(true); setTimeout(() => setCopied(false), 1600); } catch { /* ignore */ }
  }

  // Manage = edit/delete a channel from its page (not from the card). A user channel: its creator or
  // any admin. A factory (catalog) channel: any admin — the catalog is editable now.
  const canManage = channel && (
    (channel.origin === 'user' && (channel.creator?.username === user?.username || user?.role === 'admin')) ||
    (channel.origin === 'system' && user?.role === 'admin')
  );

  async function deleteChannel() {
    if (!channel || !window.confirm(t('¿Borrar el canal «{channel}»?', { channel: channel.title }))) return;
    const path = channel.origin === 'system' ? `/admin/catalog/${id}` : `/channels/${id}`;
    try { await api(path, { method: 'DELETE' }); router.push('/'); } catch { /* next revalidation reflects reality */ }
  }

  if (isLoading) return <div style={PAGE}><Skeleton variant="card" style={{ aspectRatio: '16/9', borderRadius: 'var(--radius-lg)' }} /></div>;
  if (error || !channel) {
    return (
      <div style={PAGE}>
        <StateMessage icon="signal" title={t('Canal no encontrado')} message={t('Este canal ya no existe o no tienes acceso.')} actionLabel={t('Volver al catálogo')} onAction={() => router.push('/')} />
      </div>
    );
  }

  // Delegated: the honest line is the TV's reported phase (with "Cambiando…" while an
  // open_channel is still in flight), not anything measured locally.
  const status = delegated
    ? (mando.pending.has('channelId') ? { text: t('Cambiando de canal…'), tone: 'warn' } : tvStatus(tvState))
    : statusLine(player.phase, player.elapsed, isAcestream, stats, vpn);
  const failoverOn = delegated ? !!tvState?.autoFailover : autoFailover;
  const healthBadge = HEALTH_BADGE[channel.health?.status];

  // Linked TV: the page is just the video, edge to edge. The phone carries the UI, so
  // everything else (meta, sources, chrome) stays unmounted; a badge names the channel
  // right after a change and whenever the stream isn't cleanly playing.
  if (tvMode) {
    return (
      <div style={TV_FULL}>
        <PlayerStage
          ref={stageRef}
          channel={channel}
          activeIdx={currentIdx}
          order={order}
          autoFailover={autoFailover}
          onChangeActive={onChangeActive}
          onState={onPlayerState}
          onMetrics={setMetrics}
          onMediaFlags={onMediaFlags}
          retryKey={retryKey}
        />
        <div style={{ ...TV_BADGE, opacity: tvBadge || player.phase !== 'playing' ? 1 : 0 }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', flexShrink: 0, background: status.tone === 'ok' ? 'var(--accent)' : status.tone === 'error' ? 'var(--danger-text)' : '#E0A93B' }} />
          <span style={{ fontWeight: 'var(--weight-bold)' }}>{channel.title}</span>
          <span style={{ opacity: 0.75 }}>· {status.text}</span>
        </div>
      </div>
    );
  }

  return (
    <div style={PAGE}>
      {/* breadcrumb / back */}
      <button type="button" style={BACK} onClick={() => router.back()}>
        <Icon name="arrow-left" size={17} /> {t('Volver')}
      </button>

      <div style={LAYOUT}>
        {/* LEFT — player (or the delegated remote) + channel meta */}
        <div style={LEFT}>
          {delegated ? (
            <section style={TV_DELEGATED}>
              <div style={TV_DELEGATED_EYEBROW}>
                <Icon name="cast" size={15} style={{ color: 'var(--text-accent)' }} />
                {t('Reproduciendo en {tv}', { tv: mando.device?.name || t('la TV') })}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7, marginTop: 10, fontSize: 'var(--text-xs)', color: status.tone === 'ok' ? 'var(--text-accent)' : status.tone === 'error' ? 'var(--danger-text)' : 'var(--text-secondary)' }}>
                <span style={{ width: 6, height: 6, borderRadius: '50%', flexShrink: 0, background: status.tone === 'ok' ? 'var(--accent)' : status.tone === 'error' ? 'var(--danger-text)' : status.tone === 'warn' ? '#E0A93B' : 'var(--text-muted)' }} />
                {mando.linked ? status.text : t('La TV no responde · comprueba que sigue encendida')}
              </div>
              <MandoControls state={tvState} send={mando.send} disabled={!mando.linked || !tvState?.channelId} />
              <button type="button" style={WATCH_HERE} onClick={() => setWatchHere(true)}>
                <Icon name="smartphone" size={14} /> {t('Ver en este dispositivo')}
              </button>
            </section>
          ) : (
            <>
              <div style={STAGE_WRAP}>
                <PlayerStage
                  ref={stageRef}
                  channel={channel}
                  activeIdx={currentIdx}
                  order={order}
                  autoFailover={autoFailover}
                  onChangeActive={onChangeActive}
                  onState={onPlayerState}
                  onMetrics={setMetrics}
                  onMediaFlags={onMediaFlags}
                  retryKey={retryKey}
                />
              </div>
              {watchHere && mando.linked && (
                <div style={SEND_TV_ROW}>
                  <Icon name="smartphone" size={14} style={{ flexShrink: 0 }} /> {t('Viendo en este dispositivo')}
                  <button
                    type="button"
                    style={SEND_TV_BTN}
                    onClick={() => { sentToTvRef.current = null; setWatchHere(false); }}
                  >
                    <Icon name="cast" size={14} /> {t('Enviar a {tv}', { tv: mando.device?.name || t('la TV') })}
                  </button>
                </div>
              )}
            </>
          )}

          <div style={{ marginTop: 'var(--space-5)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <h1 style={H1}>{channel.title}</h1>
              {healthBadge && <Badge variant={healthBadge.variant}>{healthBadge.text}</Badge>}
            </div>
            <div style={META}>
              {tp(channel.source_count, '{n} fuente', '{n} fuentes')}
              {channel.origin === 'user' && channel.creator?.username && <> · {tx('creado por {who}', { who: <span style={{ color: 'var(--text-accent)' }}>@{channel.creator.username}</span> })}</>}
            </div>
            {channel.description && <p style={DESC}>{channel.description}</p>}

            {/* Programación (EPG) — AHORA/LUEGO from /epg/now. An unmapped channel shows nothing
                to regular users; an admin gets the hint that the mapping lives in «Editar canal»
                (only once the snapshot loaded — no "sin guía" flash on mapped channels). */}
            {(epgEntry || (user?.role === 'admin' && epgData)) && (
              <div style={EPG}>
                <div style={EPG_EYEBROW}>{t('Programación · guía')}</div>
                {epgEntry ? (
                  <NowNext entry={epgEntry} serverNow={epgData?.now} />
                ) : (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text-muted)', fontSize: 'var(--text-sm)' }}>
                    <Icon name="clock" size={16} /> {t('Sin guía asignada · elígela en «Editar canal»')}
                  </div>
                )}
              </div>
            )}

            {/* actions */}
            <div style={{ display: 'flex', gap: 'var(--space-3)', marginTop: 'var(--space-5)', flexWrap: 'wrap' }}>
              <button type="button" style={chip(isFav)} onClick={toggleFavorite}>
                <Icon name="heart" size={17} fill={isFav ? 'currentColor' : 'none'} /> {isFav ? t('En favoritos') : t('Favorito')}
              </button>
              <button
                type="button"
                style={chip(dayMark.marked)}
                onClick={dayMark.toggle}
                disabled={dayMark.busy}
                title={dayMark.marked ? t('Sale en Inicio hasta las 4:00 · pulsa para quitarlo') : t('Que salga arriba en Inicio el resto del día')}
              >
                <Icon name="star" size={17} fill={dayMark.marked ? 'currentColor' : 'none'} /> {dayMark.marked ? t('Destacado hoy') : t('Destacar hoy')}
              </button>
              <button type="button" style={chip(false)} onClick={share}>
                <Icon name="share-2" size={17} /> {copied ? t('Copiado') : t('Compartir')}
              </button>
              {canManage && (
                <button type="button" style={chip(false)} onClick={() => router.push(`/canal/${id}/editar`)}>
                  <Icon name="edit" size={17} /> {t('Editar canal')}
                </button>
              )}
              {canManage && (
                <button type="button" style={chip(false)} onClick={deleteChannel}>
                  <Icon name="x" size={17} /> {t('Borrar')}
                </button>
              )}
            </div>

            {/* Saltar a otro canal de la misma lista sin volver atrás (componente aparte: sus
                datos no deben re-renderizar el vídeo). */}
            <ChannelHop currentId={id} />
          </div>
        </div>

        {/* RIGHT — sources */}
        <aside style={RIGHT}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 'var(--space-3)' }}>
            <span style={{ fontSize: 'var(--text-lg)', fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)' }}>{t('Fuentes')}</span>
            <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>
              {tp(activeList.length, '{n} disponible', '{n} disponibles')}{archivedList.length > 0 && ` · ${tp(archivedList.length, '{n} archivada', '{n} archivadas')}`}
            </span>
          </div>

          {/* Comprobar ahora — the prober checks every source of this channel next, with and
              without VPN; the marks on each source fill in as the checks land. */}
          <div style={PROBE_ROW}>
            <button
              type="button"
              style={probeBtn(pendingChecks > 0 || probeAsk === 'sending')}
              disabled={pendingChecks > 0 || probeAsk === 'sending'}
              onClick={probeNow}
              title={vpn ? t('Kage prueba ahora todas las fuentes de este canal, con VPN y sin ella') : t('Kage prueba ahora todas las fuentes de este canal')}
            >
              {pendingChecks > 0
                ? <><span aria-hidden="true">⏳</span> {t('Comprobando · quedan {n}', { n: pendingChecks })}</>
                : probeAsk === 'sending'
                  ? <><span aria-hidden="true">⏳</span> {t('Pidiendo…')}</>
                  : <><Icon name="refresh" size={14} /> {t('Comprobar ahora')}</>}
            </button>
            <span style={{ fontSize: 'var(--text-xs)', color: probeAsk === 'error' ? 'var(--danger-text)' : 'var(--text-muted)', minWidth: 0 }}>
              {probeAsk === 'error'
                ? t('No se ha podido pedir. Prueba otra vez.')
                : pendingChecks > 0
                  ? (vpn ? t('Una a una, con y sin VPN') : t('Una a una'))
                  : lastChecked ? t('Comprobadas {ago}', { ago: timeAgo(lastChecked) }) : t('Aún sin comprobar')}
            </span>
          </div>

          {/* failover toggle — delegated, it reads and drives the TV's setting */}
          <div style={FAILOVER_ROW}>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)' }}>{t('Failover automático')}</div>
              <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)', marginTop: 2 }}>
                {failoverOn ? t('Kage prueba otra fuente al fallar') : t('Off · tú eliges qué fuente probar')}
              </div>
            </div>
            <Toggle checked={failoverOn} onChange={toggleFailover} label={t('Failover automático')} />
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
            {activeList.map((s) => (
              <SourceCard
                key={s.idx}
                s={s}
                playing={s.idx === currentIdx}
                status={status}
                metrics={delegated ? null : metrics}
                stats={delegated ? null : stats}
                isAcestream={s.type === 'acestream'}
                currentRoute={vpn ? vpn.route : null}
                onPick={() => pick(s.idx)}
                onArchive={() => archiveSource(s.idx)}
              />
            ))}
            {activeList.length === 0 && (
              <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-muted)', padding: 'var(--space-4) 0' }}>
                {t('Todas las fuentes están archivadas. Pulsa «Comprobar ahora» o pruébalas abajo.')}
              </div>
            )}
          </div>

          {archivedList.length > 0 && (
            <div style={{ marginTop: 'var(--space-6)', borderTop: '1px solid var(--border-subtle)', paddingTop: 'var(--space-5)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 9, marginBottom: 'var(--space-4)' }}>
                <span style={{ fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-bold)', color: 'var(--text-secondary)' }}>{t('Archivadas')}</span>
                <Badge variant="neutral">{archivedList.length}</Badge>
                <div style={{ flex: 1 }} />
                <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>{t('vuelven solas si funcionan')}</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                {archivedList.map((s) => (
                  <SourceCard key={s.idx} s={s} archived playing={s.idx === currentIdx} status={status} metrics={delegated ? null : metrics} stats={delegated ? null : stats} isAcestream={s.type === 'acestream'} currentRoute={vpn ? vpn.route : null} onPick={() => pick(s.idx)} />
                ))}
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

// One source row. The in-use row expands with a live metrics panel + status line and the
// "No funciona · archivar" link; the others show a use/try button; archived ones "Probar de nuevo".
function SourceCard({ s, playing, archived, status, metrics, stats, isAcestream, currentRoute, onPick, onArchive }) {
  const [copied, setCopied] = useState(false);
  // The raw url is only present when the backend exposes it (acestream for everyone, IPTV for
  // admins — see GET /channels/:id). Copy it to share/verify the source elsewhere (e.g. Ace Player).
  const copyLink = () => {
    if (!s.url) return;
    try { navigator.clipboard?.writeText(s.url); setCopied(true); setTimeout(() => setCopied(false), 1400); } catch { /* ignore */ }
  };
  const button = playing
    ? null
    : archived
      ? <button type="button" style={btn('try')} onClick={onPick}>{t('Probar de nuevo')}</button>
      : s.fail_streak > 0
        ? <button type="button" style={btn('try')} onClick={onPick}>{t('Probar fuente')}</button>
        : <button type="button" style={btn('use')} onClick={onPick}>{t('Usar esta fuente')}</button>;

  return (
    <div style={card(playing)}>
      <div style={{ padding: '12px 13px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={TYPE_BADGE}>{s.type === 'acestream' ? 'ACE' : 'IPTV'}</span>
          <span style={{ fontWeight: 'var(--weight-bold)', fontSize: 'var(--text-sm)', color: 'var(--text-primary)' }}>{s.label || t('Fuente {n}', { n: s.idx + 1 })}</span>
          {s.quality && <span style={QUALITY_BADGE} title={t('Calidad anunciada de la fuente · la real se ve en métricas')}>{s.quality}</span>}
          {s.language && <LanguageFlag code={s.language} />}
          {s.url && (
            <button
              type="button"
              onClick={copyLink}
              title={copied ? t('¡Copiado!') : s.url}
              aria-label={t('Copiar enlace de la fuente')}
              style={{ ...COPY_BTN, color: copied ? 'var(--accent)' : 'var(--text-muted)' }}
            >
              <Icon name={copied ? 'check' : 'link'} size={14} />
            </button>
          )}
        </div>
        <SourceStatus s={s} archived={archived} currentRoute={currentRoute} />
      </div>

      {playing && <MetricsPanel status={status} metrics={metrics} stats={stats} isAcestream={isAcestream} />}

      <div style={{ padding: '10px 13px', borderTop: playing ? 'none' : '1px solid var(--border-subtle)' }}>
        {playing ? (
          <>
            <div style={{ ...btn('inuse'), cursor: 'default' }}>
              <Icon name="play" size={13} /> {t('En uso ahora')}
            </div>
            {onArchive && (
              <button type="button" style={ARCHIVE_LINK} onClick={onArchive}>
                <Icon name="archive" size={13} /> {t('No funciona · archivar')}
              </button>
            )}
          </>
        ) : button}
      </div>
    </div>
  );
}

// The marks on each source — just two, one per way out, always "Sin VPN" then "Con VPN" so the eye
// reads them as two columns down the list — with what the comprobador (api.kage core/prober.js)
// saw the last time it tried that source that way:
//   ✅ Sin VPN · 12 min   ❌ Con VPN · 3 h   ⏳ Con VPN · probando   ➖ Con VPN · sin probar
// Everything else (peers, when it last worked, that it's the way Kage goes out now, why it's
// archived) is in the sentence each chip carries: its title on hover, and underneath on a tap
// (phones have no hover). Nothing more on the card on purpose: it has to be read at a glance.
// A ❌ is a hint, not a verdict: plenty of sources only broadcast at certain hours; the
// prober only archives one after 10 days without working either way, and it comes back by itself.
// A Kage without a VPN (currentRoute null) has nothing to compare: one chip, no name.
const ROUTE_CHIPS = [{ key: 'direct', name: t('Sin VPN') }, { key: 'vpn', name: t('Con VPN') }];
const ONLY_CHIP = [{ key: 'direct', name: null }];
function routeResult(s, key) {
  if (s.probe && s.probe.route === key) return s.probe;
  if (s.probe_alt && s.probe_alt.route === key) return s.probe_alt;
  return null;
}

function RouteChip({ s, route, current }) {
  const p = routeResult(s, route.key);
  const pending = !!(s.probe_pending && s.probe_pending[route.key]);
  const where = route.key === 'vpn' && p?.country ? `${route.name} (${placeName({ label: p.country })})` : route.name || t('Esta fuente');
  const nowTxt = current ? ` · ${t('así sale Kage ahora')}` : '';
  let emoji;
  let tail;
  let label;
  let color = 'var(--text-secondary)';
  let tint = null;
  if (pending) {
    emoji = '⏳'; tail = t('probando');
    label = `${where}: ${t('probándola ahora…')}${nowTxt}`;
  } else if (!p) {
    emoji = '➖'; tail = t('sin probar'); color = 'var(--text-muted)';
    label = `${where}: ${t('todavía sin probar')}${nowTxt}`;
  } else if (p.ok) {
    emoji = '✅'; tail = shortAgo(p.checked_at); color = 'var(--text-accent)'; tint = 'var(--accent)';
    label = `${where}: ${t('funciona · probada {ago}', { ago: timeAgo(p.checked_at) })}${p.peers > 0 ? ` · ${p.peers} peers` : ''}${nowTxt}`;
  } else {
    emoji = '❌'; tail = shortAgo(p.checked_at);
    label = `${where}: ${t('no va · probada {ago}', { ago: timeAgo(p.checked_at) })} · ${p.last_ok_at ? t('funcionó {ago}', { ago: timeAgo(p.last_ok_at) }) : t('nunca ha funcionado')}${nowTxt}`;
  }
  return (
    <Chip label={label} color={color} tint={tint} strong={current}>
      <span aria-hidden="true" style={EMOJI}>{emoji}</span>
      {route.name && <span style={{ fontFamily: 'var(--font-sans, inherit)' }}>{route.name}</span>}
      <span style={{ opacity: 0.8 }}>{route.name ? `· ${tail}` : tail}</span>
    </Chip>
  );
}

function archiveWhy(s) {
  const when = s.archived_at ? ` ${timeAgo(s.archived_at)}` : '';
  if (s.archived_by_prober) return t('Archivada sola{when}: 10 días sin funcionar. Vuelve sola si funciona', { when });
  if (s.archived_auto) return t('Archivada{when} tras fallar varias veces seguidas. Vuelve sola si funciona', { when });
  return t('Archivada a mano{when}. «Probar de nuevo» la recupera', { when });
}

function SourceStatus({ s, archived, currentRoute }) {
  const [said, setSaid] = useState(null); // tapped chip → its sentence underneath (phones have no hover)
  const chips = (currentRoute || routeResult(s, 'vpn') ? ROUTE_CHIPS : ONLY_CHIP).map((r) => <RouteChip key={r.key} s={s} route={r} current={r.key === currentRoute} />);
  if (archived) {
    chips.push(<Chip key="a" label={archiveWhy(s)}><span aria-hidden="true" style={EMOJI}>🗄️</span></Chip>);
  }
  return (
    <>
      <div style={STATUS_ROW} onClick={(e) => {
        const l = e.target.closest?.('[data-say]')?.dataset.say;
        if (l) setSaid((c) => (c === l ? null : l));
      }}>{chips}</div>
      {said && <div style={STATUS_SAID}>{said}</div>}
    </>
  );
}

function Chip({ label, color = 'var(--text-muted)', tint = null, strong = false, children }) {
  return (
    <button type="button" title={label} aria-label={label} data-say={label} style={{ ...statusChip(color, tint), ...(strong ? { borderColor: tint ? `color-mix(in srgb, ${tint} 55%, transparent)` : 'var(--border-default)' } : {}) }}>
      {children}
    </button>
  );
}

// "41 min", "3 h", "27 d", "2 mes" — the chip's number; the full "hace 27 días" lives in its title.
function shortAgo(ts) {
  if (!ts) return '—';
  const m = Math.floor((Date.now() - ts) / 60000);
  if (m < 1) return t('ahora');
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d} d`;
  const mo = Math.floor(d / 30);
  if (mo < 12) return t('{n} mes', { n: mo });
  return t('{n} a', { n: Math.max(1, Math.floor(d / 365)) });
}

// Live metrics for the in-use source. The status line is always shown; metric tiles appear as the
// data arrives (bitrate/fps/buffer from the browser, peers/speed from the Acestream engine).
function MetricsPanel({ status, metrics, stats, isAcestream }) {
  const dot = status.tone === 'ok' ? 'var(--accent)' : status.tone === 'error' ? 'var(--danger-text)' : '#E0A93B';
  const tiles = [];
  if (metrics?.bitrateKbps != null) tiles.push(['Bitrate', fmtMbps(metrics.bitrateKbps)]);
  if (metrics?.fps != null) tiles.push(['FPS', String(metrics.fps)]);
  if (metrics?.height != null) tiles.push([t('Calidad'), `${metrics.height}p`]);
  if (metrics?.bufferedAhead != null) tiles.push([t('Búfer'), `${Math.round(metrics.bufferedAhead)} s`]);
  if (isAcestream && stats?.available && stats.peers != null) tiles.push(['Peers', String(stats.peers)]);
  if (isAcestream && stats?.available && stats.speed_down != null) tiles.push(['P2P', fmtMbps(stats.speed_down * 8)]); // el engine da KB/s; fmtMbps, kbit/s

  return (
    <div style={METRICS}>
      <div style={{ fontSize: 'var(--text-xs)', color: status.tone === 'ok' ? 'var(--text-accent)' : 'var(--text-secondary)', marginBottom: 10, display: 'flex', alignItems: 'center', gap: 7 }}>
        <span style={{ width: 6, height: 6, borderRadius: '50%', background: dot, boxShadow: status.tone === 'ok' ? '0 0 6px var(--accent)' : 'none', flex: '0 0 auto' }} />
        {status.text}
      </div>
      {tiles.length > 0 && (
        <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
          {tiles.map(([k, v]) => (
            <div key={k}>
              <span style={{ display: 'block', fontSize: 9, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '.06em' }}>{k}</span>
              <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>{v}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---- styles ----
const PAGE = { maxWidth: 'var(--max-content)', margin: '0 auto', padding: 'calc(var(--space-6) + env(safe-area-inset-top, 0px)) var(--gutter-mobile) calc(var(--space-9) + env(safe-area-inset-bottom, 0px))' };
const BACK = {
  display: 'inline-flex', alignItems: 'center', gap: 6, background: 'transparent', border: 'none', cursor: 'pointer',
  color: 'var(--text-secondary)', fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-semibold)', padding: 0, marginBottom: 'var(--space-5)',
};
const LAYOUT = { display: 'flex', gap: 'var(--space-7)', alignItems: 'flex-start', flexWrap: 'wrap' };
const LEFT = { flex: '1 1 520px', minWidth: 0 };
const RIGHT = { flex: '0 1 380px', width: '100%', maxWidth: 420 };
const STAGE_WRAP = { position: 'relative', aspectRatio: '16 / 9', width: '100%', borderRadius: 'var(--radius-xl)', overflow: 'hidden', border: '1px solid var(--border-subtle)', background: '#000' };
// Linked TV: the stage takes the whole viewport (the /tv pairing tap already put the browser
// itself in fullscreen); zIndex above any chrome. The badge fades instead of unmounting.
const TV_FULL = { position: 'fixed', inset: 0, zIndex: 100, background: '#000' };
const TV_BADGE = {
  position: 'absolute', top: 22, left: 24, zIndex: 2, display: 'flex', alignItems: 'center', gap: 9,
  padding: '9px 16px', borderRadius: 'var(--radius-pill)', pointerEvents: 'none',
  background: 'rgba(8,7,10,.72)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)',
  color: 'var(--text-primary, #fff)', fontSize: 'var(--text-sm)', transition: 'opacity .6s ease',
};
// Delegated (phone with a linked TV): the stage area becomes the remote — no local <video>.
const TV_DELEGATED = {
  border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-xl)', background: 'var(--surface-1)',
  padding: 'var(--space-6) var(--space-5)', textAlign: 'center',
};
const TV_DELEGATED_EYEBROW = {
  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
  fontFamily: 'var(--font-mono)', fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)',
  letterSpacing: '.06em', textTransform: 'uppercase',
};
const WATCH_HERE = {
  display: 'inline-flex', alignItems: 'center', gap: 7, marginTop: 'var(--space-5)', padding: '9px 16px',
  borderRadius: 'var(--radius-pill)', cursor: 'pointer', background: 'transparent',
  border: '1px solid var(--border-default)', color: 'var(--text-secondary)',
  fontSize: 'var(--text-xs)', fontWeight: 'var(--weight-semibold)', WebkitTapHighlightColor: 'transparent',
};
const SEND_TV_ROW = {
  display: 'flex', alignItems: 'center', gap: 8, marginTop: 'var(--space-3)',
  fontSize: 'var(--text-xs)', color: 'var(--text-muted)',
};
const SEND_TV_BTN = {
  display: 'inline-flex', alignItems: 'center', gap: 6, marginLeft: 'auto', padding: '7px 13px',
  borderRadius: 'var(--radius-pill)', cursor: 'pointer', background: 'var(--accent-subtle)',
  border: '1px solid color-mix(in srgb, var(--accent) 40%, transparent)', color: 'var(--text-accent)',
  fontSize: 'var(--text-xs)', fontWeight: 'var(--weight-semibold)', WebkitTapHighlightColor: 'transparent',
};
const H1 = { fontSize: 'var(--text-2xl, 24px)', fontWeight: 'var(--weight-extrabold, 800)', letterSpacing: 'var(--tracking-tight)', color: 'var(--text-primary)', margin: 0 };
const META = { fontSize: 'var(--text-sm)', color: 'var(--text-muted)', marginTop: 5 };
const DESC = { fontSize: 'var(--text-sm)', color: 'var(--text-secondary)', marginTop: 'var(--space-4)', lineHeight: 1.5 };
const EPG = { marginTop: 'var(--space-5)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-lg)', padding: '13px 15px', background: 'var(--surface-1)' };
const EPG_EYEBROW = { fontFamily: 'var(--font-mono)', fontSize: 10, fontWeight: 600, color: 'var(--text-muted)', letterSpacing: '.06em', textTransform: 'uppercase', marginBottom: 9 };
const FAILOVER_ROW ={ display: 'flex', alignItems: 'center', gap: 12, border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-md)', padding: '12px 14px', marginBottom: 'var(--space-4)', background: 'var(--surface-1)' };
const TYPE_BADGE = { fontFamily: 'var(--font-mono)', fontSize: 10, fontWeight: 600, letterSpacing: '.03em', padding: '3px 7px', borderRadius: 6, background: 'var(--surface-3)', color: 'var(--text-secondary)' };
// Declared-quality hint on a source row. Visually distinct from the type badge (accent-tinted) and
// from the live "Calidad" tile in MetricsPanel, which shows the REAL playing height.
const QUALITY_BADGE = { fontFamily: 'var(--font-mono)', fontSize: 10, fontWeight: 700, letterSpacing: '.03em', padding: '3px 7px', borderRadius: 6, background: 'var(--accent-subtle)', color: 'var(--text-accent)' };
const STATUS_ROW = { display: 'flex', alignItems: 'center', gap: 6, marginTop: 10, flexWrap: 'wrap' };
const STATUS_SAID = { marginTop: 7, fontSize: 12, color: 'var(--text-secondary)' };
// The emoji inside a route chip: a fixed box so ✅ ❌ ⏳ ➖ line up whatever the font draws.
const EMOJI = { display: 'inline-block', width: 14, textAlign: 'center', fontSize: 12, lineHeight: 1, fontFamily: 'initial' };
const PROBE_ROW = { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 'var(--space-4)', flexWrap: 'wrap' };
function probeBtn(busy) {
  return {
    display: 'inline-flex', alignItems: 'center', gap: 7, height: 34, padding: '0 14px', borderRadius: 'var(--radius-pill)',
    fontSize: 13, fontWeight: 600, cursor: busy ? 'default' : 'pointer', whiteSpace: 'nowrap',
    background: busy ? 'var(--surface-2)' : 'var(--accent-subtle)', color: busy ? 'var(--text-secondary)' : 'var(--text-accent)',
    border: `1px solid ${busy ? 'var(--border-subtle)' : 'color-mix(in srgb, var(--accent) 35%, transparent)'}`,
  };
}
const statusChip = (color, tint) => ({
  display: 'inline-flex', alignItems: 'center', gap: 5, height: 24, padding: '0 8px', borderRadius: 'var(--radius-pill)',
  fontSize: 12, fontWeight: 600, fontFamily: 'var(--font-mono)', color, cursor: 'pointer',
  background: tint ? `color-mix(in srgb, ${tint} 14%, transparent)` : 'var(--surface-2, rgba(255,255,255,.05))',
  border: `1px solid ${tint ? `color-mix(in srgb, ${tint} 30%, transparent)` : 'var(--border-subtle)'}`,
});
const METRICS = { background: '#08070a', borderTop: '1px solid var(--border-subtle)', padding: '12px 14px', fontFamily: 'var(--font-mono)' };
const ARCHIVE_LINK = {
  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: 8, width: '100%',
  background: 'transparent', border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 600, color: 'var(--danger-text)', opacity: 0.85,
};
// Copy-source-link button on a source row. Pushed to the right edge of the header (marginLeft auto);
// the link itself is the tooltip (title) so you can see which one you're copying before you do.
const COPY_BTN = {
  marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
  width: 28, height: 28, padding: 0, borderRadius: 'var(--radius-md)', cursor: 'pointer',
  background: 'transparent', border: '1px solid var(--border-subtle)', flex: '0 0 auto',
};

function card(playing) {
  return {
    border: playing ? '1.5px solid var(--accent)' : '1px solid var(--border-subtle)',
    background: playing ? 'var(--accent-faint, color-mix(in srgb, var(--accent) 8%, var(--surface-1)))' : 'var(--surface-1)',
    borderRadius: 'var(--radius-lg)', overflow: 'hidden',
    boxShadow: playing ? '0 0 0 1px var(--accent-subtle), var(--glow-accent)' : 'none',
  };
}
function btn(kind) {
  const base = { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7, width: '100%', textAlign: 'center', fontSize: 13, fontWeight: 600, padding: 9, borderRadius: 'var(--radius-pill)', cursor: 'pointer', border: '1px solid transparent' };
  if (kind === 'use') return { ...base, background: 'var(--surface-2)', color: 'var(--text-primary)', borderColor: 'var(--border-default)' };
  if (kind === 'try') return { ...base, background: 'var(--accent)', color: 'var(--on-accent)' };
  return { ...base, background: 'transparent', color: 'var(--text-accent)', borderColor: 'var(--accent-subtle)' }; // inuse
}
function chip(active) {
  return {
    display: 'inline-flex', alignItems: 'center', gap: 8, height: 42, padding: '0 16px',
    border: `1px solid ${active ? 'var(--accent-subtle)' : 'var(--border-default)'}`, borderRadius: 'var(--radius-pill)',
    background: active ? 'var(--accent-subtle)' : 'var(--surface-1)', color: active ? 'var(--text-accent)' : 'var(--text-primary)',
    fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-semibold)', cursor: 'pointer',
  };
}
