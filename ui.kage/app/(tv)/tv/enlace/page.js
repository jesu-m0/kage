'use client';

// /tv/enlace — un enlace pegado en el móvil, reproduciéndose en la tele. No hay canal detrás:
// la fuente llega ya resuelta y FIRMADA por el backend (POST /stream/resolve, que es quien
// clasifica y comprueba el anti-SSRF), viaja por el mando como `open_adhoc` y aterriza aquí en
// la query. Por eso la página no pide nada a /channels: pinta lo que le dan y reproduce.
//
//   OK ← →  con la capa oculta: enseñarla. Con la capa: moverse por los botones
//   Atrás    con la capa: esconderla. Sin capa: volver a la lista de canales
//
// La capa es la del reproductor de canales en pequeño: título, estado y dos botones. Sin
// columna de fuentes (un enlace pegado tiene una sola) y sin zapping (no pertenece a ninguna
// fila). El resto —reproducción, handlers del mando, reportState— es `usePlayback`, el mismo
// hook que /watch/[id] y /tv/watch/[id]: así el móvil sigue viendo el estado y pudiendo pausar
// y subir el volumen de un enlace pegado exactamente igual que de un canal.

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useRemoteControl } from '@/lib/remoteControl';
import { usePlayback, statusLine } from '@/lib/usePlayback';
import { useVpn } from '@/lib/vpn';
import { useTvFocus, useTvKeys } from '@/lib/tvFocus';
import PlayerStage from '@/components/PlayerStage';
import { Badge } from '@/components/ds';
import { placeName, t, tServer, tx } from '@/lib/i18n';

// El mismo filtro que aplica el mando al recibir el comando (lib/remoteControl.js): una fuente
// ad-hoc es SIEMPRE una ruta same-origin bajo /stream/. Se repite aquí porque a esta página
// también se llega por URL escrita a mano o recargando, sin pasar por runCommand.
const ADHOC_SRC = /^\/stream\/[\w.-]+(?:\?[\w=&%.~+-]*)?$/;
const HIDE_AFTER_MS = 4000;

export default function TvLinkPage() {
  return (
    <Suspense fallback={<div className="tv-watch" />}>
      <TvLink />
    </Suspense>
  );
}

function TvLink() {
  const router = useRouter();
  const params = useSearchParams();
  const remote = useRemoteControl();
  const focus = useTvFocus();

  const src = params.get('src') || '';
  const title = tServer(params.get('t') || 'Enlace');
  const kind = params.get('k') === 'acestream' ? 'acestream' : 'hls';
  const valid = ADHOC_SRC.test(src);

  // Identidad estable o <PlayerStage> (React.memo) se re-renderizaría con el subtree del vídeo
  // en cada render — el mismo motivo por el que las métricas estaban apagadas (ver PlayerStage).
  const channel = useMemo(() => ({ src, title, kind }), [src, title, kind]);

  const pb = usePlayback({ id: 'adhoc', channel: valid ? channel : null, remote });
  const { player, retryKey, stageRef, setMetrics, onPlayerState, onMediaFlags, order, currentIdx } = pb;
  // VPN: como en /tv/watch — "· VPN Francia" en la línea de estado y, si falla en Directo, una
  // píldora para activarla (el botón del PlayerStage no se alcanza con el D-pad).
  const vpnCtl = useVpn();
  const vpn = vpnCtl.vpn;
  const status = statusLine(player.phase, player.elapsed, kind === 'acestream', null, vpn);

  // ── La capa ──────────────────────────────────────────────────────────────
  const [overlay, setOverlay] = useState(true);
  const overlayRef = useRef(true);
  overlayRef.current = overlay;
  const [touched, setTouched] = useState(0);

  const show = useCallback(() => { setOverlay(true); setTouched(Date.now()); }, []);
  const hide = useCallback(() => {
    setOverlay(false);
    try { document.activeElement?.blur?.(); } catch { /* ignore */ }
  }, []);

  useEffect(() => { if (player.phase === 'error') show(); }, [player.phase, show]);

  // Se esconde sola con el vídeo en marcha; cargando o en error se queda, que es cuando hace
  // falta leerla (y poder reintentar).
  useEffect(() => {
    if (!overlay || player.phase !== 'playing') return undefined;
    const timer = setTimeout(hide, HIDE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [overlay, touched, player.phase, hide]);

  // Al enseñarse, el foco cae en el primer botón: el D-pad no tiene puntero.
  useEffect(() => {
    if (!overlay || !focus) return undefined;
    const raf = requestAnimationFrame(() => focus.focusItem('acciones', 0));
    return () => cancelAnimationFrame(raf);
  }, [overlay, focus]);

  const back = useCallback(() => router.push('/tv'), [router]);

  useTvKeys((key) => {
    if (key === 'Escape') {
      if (overlay) { hide(); return true; }
      back();
      return true;
    }
    if (!overlay) { show(); return true; } // cualquier tecla con la capa oculta: enseñarla
    setTouched(Date.now());
    if (!document.activeElement?.hasAttribute?.('data-tv-item')) { focus?.focusItem('acciones', 0); return true; }
    return false; // ← → OK las maneja el modelo de filas
  });

  // Atrás del APK (Java pregunta aquí antes de hacer history.back()) y tecla Menú del Fire TV.
  useEffect(() => {
    window.KageTV = {
      onBack: () => { if (overlayRef.current) { hide(); return true; } return false; },
      onMenu: () => { if (overlayRef.current) hide(); else show(); },
    };
    return () => { delete window.KageTV; };
  }, [hide, show]);

  if (!valid) {
    return (
      <div className="tv-watch">
        <div className="tv-watch-state">
          {t('Enlace no válido')}
          <p>{tx('Vuelve a pegarlo desde el móvil · {back} para volver a la lista', { back: <b>{t('Atrás')}</b> })}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="tv-watch">
      <PlayerStage
        ref={stageRef}
        channel={channel}
        activeIdx={currentIdx}
        order={order}
        onState={onPlayerState}
        onMetrics={setMetrics}
        onMediaFlags={onMediaFlags}
        retryKey={retryKey}
        nativeControls={false}
        vpnCta={false}
      />

      <div className={`tv-overlay${overlay ? '' : ' hidden'}`} aria-hidden={!overlay}>
        <div className="tv-overlay-head">
          <span className="tv-overlay-title">{title}</span>
          <Badge variant="neutral">{kind === 'acestream' ? 'ACE' : 'IPTV'}</Badge>
          <span className={`tv-overlay-status tone-${status.tone}`}>
            <span className="tv-dot" />
            {status.text}
          </span>
          <span className="tv-overlay-pos">{t('Enlace pegado desde el móvil')}</span>
        </div>

        <div className="tv-pills" data-tv-row="acciones">
          <button type="button" className="tv-pill" data-tv-item onClick={() => pb.retry()}>
            ↻ {t('Reintentar')}
          </button>
          <button type="button" className="tv-pill" data-tv-item onClick={back}>
            ← {t('Canales')}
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
          <kbd>OK</kbd> {t('usar')} · <kbd>{t('Atrás')}</kbd> {t('ocultar')} · {t('el móvil manda pausa y volumen')}
        </div>
      </div>
    </div>
  );
}
