'use client';

// usePlayback — lo que comparten las dos páginas que montan un <PlayerStage> con un canal del
// catálogo: la de escritorio/móvil (/watch/[id]) y la de la tele (/tv/watch/[id]) (Modo TV,
// fase 3). Extraído de la página de watch para no duplicar 80 líneas que se desincronizarían:
//
//   · estado del player (phase/elapsed), métricas del navegador, flags del <video> (paused/
//     muted/volume), fuente activa y clave de reintento;
//   · la fuente en juego: la elegida a mano o la mejor del `source_order`, derivada (sin flash
//     de src=0 antes de que corra un efecto);
//   · pick / retry / jumpTo / setFailover (preferencia persistida en localStorage);
//   · los callbacks ESTABLES que PlayerStage (React.memo) necesita para no re-renderizar el
//     subtree del vídeo con cada métrica — ver el comentario en PlayerStage;
//   · el lado "esta ventana es una TV" del mando (Phase 11): registra los handlers de
//     toggle_play/set_source/… y publica el estado que ve el móvil. Inerte si el provider no
//     está o la ventana no está vinculada: el provider solo invoca handlers en una TV vinculada.
//
// Lo que NO vive aquí: el rol "delegado" del móvil (mandar el canal a la TV en vez de
// reproducirlo), que es solo de la página de escritorio y se apoya en estos mismos valores.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { vpnName } from '@/lib/vpn';
import { t } from '@/lib/i18n';

export const FAILOVER_KEY = 'kage:autoFailover';
// Referencia estable para el `order` vacío: `|| []` inline crearía un array nuevo por render y
// rompería el React.memo de <PlayerStage>.
const EMPTY_ORDER = [];

// Línea de estado a partir de la fase (+ peers de acestream cuando los hay). Honesta: cada línea
// refleja un evento real del ciclo, no un porcentaje medido. Con la VPN puesta (y de verdad en uso:
// `route`, no lo elegido) lo dice al final — la página de canal y la tele no tienen navbar.
export function statusLine(phase, elapsed, isAcestream, stats, vpn) {
  const line = statusCore(phase, elapsed, isAcestream, stats);
  if (line.tone === 'ok' && vpn && vpn.route === 'vpn') line.text += ` · ${vpnName(vpn)}`;
  return line;
}

function statusCore(phase, elapsed, isAcestream, stats) {
  if (phase === 'error') return { text: t('Sin conexión con la fuente'), tone: 'error' };
  if (phase === 'reconnecting') return { text: t('Reconectando…'), tone: 'warn' };
  if (phase === 'loading') {
    if (isAcestream) return { text: elapsed < 4 ? t('Arrancando el motor…') : t('Conectando a la red P2P…'), tone: 'warn' };
    return { text: t('Conectando…'), tone: 'warn' };
  }
  // playing
  if (isAcestream && stats && stats.available && stats.peers != null) {
    return { text: `${t('Conectado · estable')} · ${stats.peers} peers`, tone: 'ok' };
  }
  return { text: t('Conectado · estable'), tone: 'ok' };
}

export function usePlayback({ id, channel, remote }) {
  // La fuente elegida a mano, ATADA al canal para el que se eligió: la tele zapea con
  // router.replace sobre la misma ruta (la página no se remonta) y la elección del canal anterior
  // no debe aplicarse ni un render al siguiente. Derivado, no reseteado por efecto: así el primer
  // attach del canal nuevo ya sale con su mejor fuente, sin un attach intermedio con src equivocado.
  const [picked, setPicked] = useState(null); // { id, idx } | null
  const idRef = useRef(id);
  idRef.current = id;
  const activeIdx = picked && picked.id === id ? picked.idx : null;
  const setActiveIdx = useCallback((idx) => setPicked(idx == null ? null : { id: idRef.current, idx }), []);
  const [autoFailover, setAutoFailover] = useState(false);
  const [player, setPlayer] = useState({ phase: 'loading', elapsed: 0 });
  const [metrics, setMetrics] = useState(null);
  const [retryKey, setRetryKey] = useState(0);
  const [media, setMedia] = useState(null); // { paused, muted, volume } desde PlayerStage (feedback del mando)
  const stageRef = useRef(null); // handle imperativo de PlayerStage (play/pause/volume) para el mando

  // Preferencia de failover, una vez.
  useEffect(() => {
    try { setAutoFailover(localStorage.getItem(FAILOVER_KEY) === '1'); } catch { /* ignore */ }
  }, []);

  // Otro canal, estado transitorio limpio (métricas, flags, fase) — ver `picked` arriba.
  useEffect(() => {
    setMetrics(null); setMedia(null); setPlayer({ phase: 'loading', elapsed: 0 });
  }, [id]);
  const setFailover = useCallback((v) => {
    setAutoFailover(!!v);
    try { localStorage.setItem(FAILOVER_KEY, v ? '1' : '0'); } catch { /* ignore */ }
  }, []);

  const sources = channel?.sources || [];
  const order = channel?.source_order || EMPTY_ORDER;
  const currentIdx = activeIdx != null ? activeIdx : (order.length ? order[0] : 0);
  const activeList = useMemo(() => order.map((i) => ({ ...sources[i], idx: i })).filter((s) => s.type), [order, sources]);
  const archivedList = useMemo(() => sources.map((s, i) => ({ ...s, idx: i })).filter((s) => s.archived), [sources]);
  const isAcestream = sources[currentIdx]?.type === 'acestream';

  // Cambiar a una fuente (usar / probar / probar de nuevo): estado transitorio fuera y attach nuevo.
  const jumpTo = useCallback((idx) => { setMetrics(null); setActiveIdx(idx); setRetryKey((n) => n + 1); }, [setActiveIdx]);
  const pick = useCallback((idx) => { if (idx !== currentIdx) jumpTo(idx); }, [currentIdx, jumpTo]);
  const retry = useCallback(() => { setMetrics(null); setRetryKey((n) => n + 1); }, []);

  // Callbacks estables (los setState lo son) para que <PlayerStage> (React.memo) no se re-renderice
  // por una métrica: si fueran arrows inline, su referencia cambiaría en cada render y rompería memo.
  const onPlayerState = useCallback((s) => setPlayer(s), []);
  const onChangeActive = useCallback((idx) => setActiveIdx(idx), [setActiveIdx]);
  const onMediaFlags = useCallback((f) => setMedia(f), []);

  // Mando — handlers para el móvil. Registrados una vez vía ref (mismo idioma que `cbs` en
  // PlayerStage) para que el provider siempre llame al pick/setFailover ACTUALES sin que el efecto
  // de registro se re-ejecute en cada render.
  const handlers = useRef({});
  handlers.current = {
    toggle_play: () => stageRef.current?.toggle(),
    play: () => stageRef.current?.play(),
    pause: () => stageRef.current?.pause(),
    set_muted: (p) => stageRef.current?.setMuted(!!p.muted),
    set_volume: (p) => stageRef.current?.setVolume(p.value),
    volume_step: (p) => { const m = stageRef.current?.getMedia(); if (m) stageRef.current.setVolume(m.volume + (Number(p.delta) || 0)); },
    set_source: (p) => { const idx = Number(p.idx); if (order.includes(idx)) pick(idx); },
    retry,
    set_failover: (p) => setFailover(!!p.on),
    fullscreen: () => { try { document.documentElement.requestFullscreen?.().catch(() => {}); } catch { /* sin gesto no hay fullscreen */ } },
  };
  useEffect(() => {
    if (!remote) return undefined;
    const proxy = {};
    for (const type of Object.keys(handlers.current)) proxy[type] = (payload) => handlers.current[type]?.(payload || {});
    remote.registerControls(proxy);
    return () => remote.unregisterControls();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Mando — lo que ve el móvil: canal, fase, fuentes, flags del <video>. El provider lo une a la
  // ruta actual y lo manda en cada tick de sync.
  useEffect(() => {
    if (!remote) return;
    remote.reportState({
      channelId: id,
      channelTitle: channel?.title || null,
      phase: player.phase,
      activeIdx: currentIdx,
      sourceCount: activeList.length,
      sources: activeList.map((s) => ({ idx: s.idx, label: s.label || t('Fuente {n}', { n: s.idx + 1 }), type: s.type })),
      autoFailover,
      ...(media || {}),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remote, id, channel?.title, player.phase, currentIdx, activeList, autoFailover, media]);

  return {
    activeIdx, setActiveIdx,
    autoFailover, setFailover,
    player, metrics, setMetrics, retryKey, media,
    stageRef,
    sources, order, currentIdx, activeList, archivedList, isAcestream,
    pick, retry, jumpTo,
    onPlayerState, onChangeActive, onMediaFlags,
  };
}
