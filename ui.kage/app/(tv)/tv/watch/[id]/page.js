'use client';

// /tv/watch/[id] — el reproductor de la tele (Modo TV, fase 3). El vídeo a pantalla completa,
// una CAPA de información que se enseña con OK y se esconde sola, y el PANEL de zapping
// (components/tv/TvZapPanel.js) a la izquierda. Nunca los dos a la vez. Sin controles nativos
// (el D-pad no los alcanza), sin columna de fuentes, sin métricas: eso es del móvil.
//
//   ↑ ↓     abrir el panel de zapping en la fila de origen (`?from=`, lib/tvRows.js) con el
//           anterior / siguiente resaltado — con o sin capa (la capa se esconde). Lo que pasa
//           con el panel abierto lo cuenta el propio panel; esta página solo le pasa las teclas.
//   OK ← →  con la capa oculta: enseñarla. Con la capa: ← → elige fuente, OK la usa
//   Atrás   panel abierto: cerrarlo. Con la capa: esconderla. Si no: volver a la lista. En el APK
//           Atrás lo intercepta Java, que antes pregunta a window.KageTV.onBack(); en escritorio
//           es Escape.
//
// La reproducción en sí (fuente en juego, pick/retry, handlers del mando, reportState) es el
// hook compartido con /watch/[id]: el móvil sigue viendo y mandando a esta página igual que a
// la de siempre. Zapear va con router.replace: Atrás desde un canal vuelve SIEMPRE a /tv.

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import useSWR from 'swr';
import { api } from '@/lib/api';
import { useRemoteControl } from '@/lib/remoteControl';
import { usePlayback, statusLine } from '@/lib/usePlayback';
import { useVpn } from '@/lib/vpn';
import { useChannels } from '@/lib/useChannels';
import { buildTvRows, zapList } from '@/lib/tvRows';
import { useDestacados } from '@/lib/hero';
import { useTvFocus, useTvKeys } from '@/lib/tvFocus';
import PlayerStage from '@/components/PlayerStage';
import TvZapPanel from '@/components/tv/TvZapPanel';
import NowNext from '@/components/NowNext';
import { Badge } from '@/components/ds';
import { placeName, t, tp, tx } from '@/lib/i18n';

const fetcher = (path) => api(path);
const HIDE_AFTER_MS = 4000; // la capa se esconde sola pasado esto sin tocar nada, si el vídeo va

const HEALTH_BADGE = {
  down: { variant: 'danger', text: t('Caído') },
  temp_down: { variant: 'danger', text: t('Caído') },
  vpn: { variant: 'outline', text: 'VPN' },
};

export default function TvWatchPage() {
  // useSearchParams pide un límite de Suspense por encima en Next 14.
  return (
    <Suspense fallback={<div className="tv-watch" />}>
      <TvWatch />
    </Suspense>
  );
}

function TvWatch() {
  const { id } = useParams();
  const router = useRouter();
  const from = useSearchParams().get('from') || '';
  const remote = useRemoteControl();
  const focus = useTvFocus();

  const { data, error, isLoading } = useSWR(id ? `/channels/${id}` : null, fetcher);
  const channel = data?.channel || null;
  // Guía: el mismo snapshot que /guia (SWR lo comparte). Sin entrada para este id ⇒ sin AHORA/LUEGO.
  const { data: epgData } = useSWR('/epg/now', fetcher, { refreshInterval: 60 * 1000 });
  const epgEntry = epgData?.channels?.[id] || null;

  // La lista de zapping: las mismas filas que /tv, elegida por `from` (lib/tvRows.js).
  const { favorites, recent, categories } = useChannels();
  const { items: destacados } = useDestacados();
  const rows = useMemo(() => buildTvRows({ destacados, favorites, recent, categories }), [destacados, favorites, recent, categories]);
  const zap = useMemo(() => zapList(rows, from, id), [rows, from, id]);
  const zapPos = zap ? zap.items.findIndex((it) => it.id === id) : -1;

  const pb = usePlayback({ id, channel, remote });
  const { player, currentIdx, activeList, isAcestream, retryKey, stageRef, autoFailover, order, setMetrics, onPlayerState, onChangeActive, onMediaFlags } = pb;
  // VPN: la línea de estado lo dice ("· VPN Francia"), y si el canal falla en Directo la capa ofrece
  // activarla con una píldora más (alcanzable con el D-pad; el botón del PlayerStage no lo es).
  const vpnCtl = useVpn();
  const vpn = vpnCtl.vpn;
  const status = statusLine(player.phase, player.elapsed, isAcestream, null, vpn);
  const healthBadge = HEALTH_BADGE[channel?.health?.status];

  // ── La capa ──────────────────────────────────────────────────────────────
  const [overlay, setOverlay] = useState(true);
  const overlayRef = useRef(true);
  overlayRef.current = overlay;
  const [touched, setTouched] = useState(0); // última tecla: reinicia el temporizador de ocultar

  const show = useCallback(() => { setOverlay(true); setTouched(Date.now()); }, []);
  const hide = useCallback(() => {
    setOverlay(false);
    // Nada enfocado bajo una capa invisible: las teclas vuelven al manejador de la página.
    try { document.activeElement?.blur?.(); } catch { /* ignore */ }
  }, []);

  // Se enseña al llegar a un canal (también al zapear) y cuando la fuente falla — salvo con el
  // panel de zapping abierto: capa y panel nunca a la vez. (Si el canal lo cambió el móvil, el
  // panel ya se ha cerrado: sus efectos corren antes que los de la página.)
  const panelRef = useRef(null);
  const panelOpen = () => !!panelRef.current?.isOpen();
  useEffect(() => { if (!panelOpen()) show(); }, [id, show]);
  useEffect(() => { if (player.phase === 'error' && !panelOpen()) show(); }, [player.phase, show]);

  // Y se esconde sola a los 4 s de la última tecla — solo si el vídeo va; cargando o en error
  // se queda, que es cuando hace falta leerla y elegir otra fuente.
  useEffect(() => {
    if (!overlay || player.phase !== 'playing') return undefined;
    const timer = setTimeout(hide, HIDE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [overlay, touched, player.phase, hide]);

  // Al enseñarse, el foco cae en la fuente en juego. No depende de currentIdx a propósito:
  // elegir una fuente no debe mover el foco de donde lo dejó el usuario.
  const focusCurrentSource = useCallback(() => {
    if (!focus) return;
    const pos = Math.max(0, activeList.findIndex((s) => s.idx === currentIdx));
    focus.focusItem('sources', pos);
  }, [focus, activeList, currentIdx]);
  useEffect(() => {
    if (!overlay) return undefined;
    const raf = requestAnimationFrame(focusCurrentSource);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overlay, channel]);

  // ── Zapping: el panel ────────────────────────────────────────────────────
  // Cambiar de canal = router.replace sobre la misma ruta (no remonta la página). `from` pasa a
  // ser la sección desde la que se eligió: el zapping siguiente sigue en ella. Callbacks estables:
  // el panel va con memo y no debe re-renderizarse por cada render de la página.
  const phaseRef = useRef(player.phase);
  phaseRef.current = player.phase;
  const onPanelOpen = hide;
  const onPanelCommit = useCallback((cid, listId) => {
    router.replace(`/tv/watch/${cid}?from=${encodeURIComponent(listId)}`);
  }, [router]);
  // Cerrado sin cambiar de canal: la capa vuelve si el vídeo no va (cargando / error es cuando
  // hace falta leerla); con el vídeo en marcha, imagen limpia. Al cambiar de canal ya la enseña
  // el efecto de `id`.
  const onPanelClose = useCallback((reason) => {
    if (reason === 'commit' || reason === 'external') return;
    if (phaseRef.current !== 'playing') show();
  }, [show]);

  useTvKeys((key) => {
    const panel = panelRef.current;
    if (panel?.isOpen()) return panel.handleKey(key);
    if (key === 'ArrowUp' || key === 'ArrowDown') { panel?.open(key === 'ArrowDown' ? 1 : -1); return true; }
    if (key === 'Escape') {
      if (overlay) { hide(); return true; }
      router.push('/tv');
      return true;
    }
    if (!overlay) { show(); return true; } // ← → OK con la capa oculta: enseñarla
    // Capa visible: ← → OK son del modelo de filas (elegir fuente / usarla). Si el foco no está
    // en una píldora (p. ej. tras un click de ratón), lo devolvemos a la fuente en juego.
    setTouched(Date.now());
    if (!document.activeElement?.hasAttribute?.('data-tv-item')) { focusCurrentSource(); return true; }
    return false;
  });

  // Atrás en el APK: Java pregunta aquí antes de hacer history.back(). true = nos lo quedamos.
  // Menú (la tecla ☰ del mando del Fire TV): enseña/esconde la capa; con el panel, lo cierra.
  useEffect(() => {
    window.KageTV = {
      onBack: () => {
        if (panelRef.current?.isOpen()) { panelRef.current.close(); return true; }
        if (overlayRef.current) { hide(); return true; }
        return false;
      },
      onMenu: () => {
        if (panelRef.current?.isOpen()) { panelRef.current.close(); return; }
        if (overlayRef.current) hide(); else show();
      },
    };
    return () => { delete window.KageTV; };
  }, [hide, show]);

  // ── Render ───────────────────────────────────────────────────────────────
  // El panel va el PRIMERO en los tres casos: misma posición ⇒ no se remonta mientras el canal
  // nuevo carga, y se puede seguir zapeando desde "Cargando…" o desde un canal que ya no existe.
  const panel = (
    <TvZapPanel
      ref={panelRef}
      rows={rows}
      channelId={id}
      from={from}
      epg={epgData}
      onOpen={onPanelOpen}
      onCommit={onPanelCommit}
      onClose={onPanelClose}
    />
  );
  if (isLoading) return <div className="tv-watch">{panel}<div className="tv-watch-state">{t('Cargando…')}</div></div>;
  if (error || !channel) {
    return (
      <div className="tv-watch">
        {panel}
        <div className="tv-watch-state">
          {t('Canal no encontrado')}
          <p>{tx('Este canal ya no existe o no tienes acceso · {back} para volver a la lista', { back: <b>{t('Atrás')}</b> })}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="tv-watch">
      {panel}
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
        nativeControls={false}
        vpnCta={false}
      />

      <div className={`tv-overlay${overlay ? '' : ' hidden'}`} aria-hidden={!overlay}>
        <div className="tv-overlay-head">
          <span className="tv-overlay-title">{channel.title}</span>
          {healthBadge && <Badge variant={healthBadge.variant}>{healthBadge.text}</Badge>}
          <span className={`tv-overlay-status tone-${status.tone}`}>
            <span className="tv-dot" />
            {status.text}
          </span>
          {zap && zapPos >= 0 && (
            <span className="tv-overlay-pos">{zap.title} · {zapPos + 1}/{zap.items.length}</span>
          )}
        </div>

        {epgEntry && (
          <div className="tv-overlay-epg">
            <NowNext entry={epgEntry} serverNow={epgData?.now} large />
          </div>
        )}

        <div className="tv-pills" data-tv-row="sources">
          {activeList.map((s) => (
            <button
              key={s.idx}
              type="button"
              className={`tv-pill${s.idx === currentIdx ? ' active' : ''}`}
              data-tv-item
              onClick={() => pb.pick(s.idx)}
            >
              {(s.probe || s.probe_alt) && (
                <span className={`tv-pill-dot${s.probe?.ok ? ' ok' : s.probe_alt?.ok ? ' via' : ''}`} />
              )}
              <span className="tv-pill-type">{s.type === 'acestream' ? 'ACE' : 'IPTV'}</span>
              {s.label || t('Fuente {n}', { n: s.idx + 1 })}
              {s.fail_streak > 0 && <span className="tv-pill-fails">{tp(s.fail_streak, '{n} fallo', '{n} fallos')}</span>}
            </button>
          ))}
          <button type="button" className="tv-pill" data-tv-item onClick={() => pb.retry()}>
            ↻ {t('Reintentar')}
          </button>
          {player.phase === 'error' && vpn && vpn.mode !== 'vpn' && (
            <button type="button" className="tv-pill" data-tv-item onClick={() => { vpnCtl.activate().catch(() => {}); }}>
              {t('Activar VPN')}{vpn.country ? ` · ${placeName(vpn.country)}` : ''}
            </button>
          )}
          {vpn && vpn.mode === 'vpn' && vpn.phase === 'connecting' && (
            <span className="tv-pill-note">{t('Conectando la VPN')}{vpn.country ? ` · ${placeName(vpn.country)}` : ''}…</span>
          )}
        </div>

        <div className="tv-overlay-hint">
          <kbd>↑</kbd><kbd>↓</kbd> {t('canales')} · <kbd>←</kbd><kbd>→</kbd> {t('fuente')} · <kbd>OK</kbd> {t('usar')} · <kbd>{t('Atrás')}</kbd> {t('ocultar')}
        </div>
      </div>
    </div>
  );
}
