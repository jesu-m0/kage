'use client';

// PlayerStage — the playback engine, extracted from the old Player modal so both the channel
// page (/watch/[id]) and the ad-hoc paste modal mount the SAME machinery (Phase 10). It owns the
// <video> + hls.js (native HLS on Safari/iOS) attach/teardown, the loading→playing→reconnecting→
// error phase machine, the per-source recovery budget, and the adaptive loading copy. What it does
// NOT own: which source is active (the page controls `activeIdx`) and how the page lays out around
// it. It reports outward via callbacks: onState({phase,elapsed}), onMetrics(browser stats) and
// onChangeActive(idx) when an auto-failover advances the source. No history/back trick lives here —
// on a route the browser handles back; the ad-hoc modal wraps this and adds its own close path.

import { forwardRef, memo, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Icon } from '@/components/ds';
import { STREAM_BASE, STREAM_CROSS_ORIGIN } from '@/lib/api';
import { useVpn, reloadNotice } from '@/lib/vpn';
import { placeName, t } from '@/lib/i18n';

const MAX_RECOVERS = 3; // fatal-error recovery attempts before this source is declared dead
// A source that already PLAYED in this attach gets this many full reloads (fresh manifest from the
// engine, same pid → same session) before it's given up. A live Acestream link has P2P dips of
// 20–60 s; abandoning it for the next source — which then has to bootstrap from zero, and often
// can't — is what turned a dip into a cut.
const MAX_RELOADS = 2;

// Acestream only: hls.js's default load policies give up after ~10 s per request and 2 playlist
// retries, so a ~30 s engine dip became a fatal error. These are RETRY policies, not buffer tuning
// (the buffer/engine-flag combo that crash-looped the engine's segmenter is still out):
// wait up to 35 s for the first byte (the backend waits 30 s on the engine, ACE_SEGMENT_TIMEOUT_MS)
// and keep retrying with backoff, so a dip shows "Reconectando…" for a minute instead of failing.
const ACE_RETRY = { maxNumRetry: 8, retryDelayMs: 1000, maxRetryDelayMs: 8000 };
const ACE_HLS_POLICIES = {
  playlistLoadPolicy: { default: { maxTimeToFirstByteMs: 35000, maxLoadTimeMs: 40000, timeoutRetry: { maxNumRetry: 3, retryDelayMs: 0, maxRetryDelayMs: 0 }, errorRetry: ACE_RETRY } },
  fragLoadPolicy: { default: { maxTimeToFirstByteMs: 35000, maxLoadTimeMs: 120000, timeoutRetry: { maxNumRetry: 4, retryDelayMs: 0, maxRetryDelayMs: 0 }, errorRetry: ACE_RETRY } },
};

// Muestreo de métricas del navegador cada 1,5s (buffer/bitrate/fps/calidad). Antes causaba
// microcortes porque su re-render llegaba hasta el subtree del <video>; ahora es seguro: PlayerStage
// está envuelto en React.memo con props estables (WatchPage usa useCallback/refs estables), de modo
// que una métrica re-renderiza SOLO el MetricsPanel y NUNCA este componente.
const SAMPLE_METRICS = true;

// Depuración: a true, vuelca en consola los eventos/errores de hls.js y del <video> para VER por qué
// se queda cargando en vez de adivinar. Prefijo: [kage-hls].
const HLS_DEBUG = false;
const hlog = (...a) => { if (HLS_DEBUG) console.debug('[kage-hls]', ...a); };
const buffered = (v) => { try { const b = v.buffered; return b.length ? +(b.end(b.length - 1) - v.currentTime).toFixed(2) : 0; } catch { return '?'; } };

// Loading copy that adapts to the stream kind and how long we've waited. IPTV is usually instant;
// Acestream's P2P bootstrap is slow (10–30s), so we set that expectation. `elapsed` is whole
// seconds since this wait began. Returns { title, hint? }.
function loadingText(phase, isAcestream, elapsed) {
  if (phase === 'reconnecting') {
    return { title: t('Reconectando…'), hint: elapsed >= 6 ? t('Recuperando la conexión…') : null };
  }
  if (isAcestream) {
    if (elapsed < 4) return { title: t('Arrancando el motor…'), hint: null };
    if (elapsed < 20) return { title: t('Conectando a la red P2P…'), hint: t('Los canales Acestream tardan unos segundos en empezar.') };
    return { title: t('Sigue arrancando…'), hint: t('La red P2P está tardando más de lo normal; dale un poco más.') };
  }
  if (elapsed < 8) return { title: t('Conectando…'), hint: null };
  return { title: t('Tardando más de lo normal…'), hint: t('Comprobando la fuente.') };
}

function PlayerStage({
  channel,
  activeIdx = 0,        // declared source index to play (ignored for ad-hoc)
  order = [],           // declared indices in failover order (source_order); [] for ad-hoc
  autoFailover = false, // walk `order` on failure when true; otherwise stop at 'error'
  onChangeActive,       // (declaredIdx) => void — an auto-failover wants to switch source
  onState,              // ({ phase, elapsed }) => void
  onMetrics,            // (metrics | null) => void  (browser-derived; null when not playing)
  onMediaFlags,         // ({ paused, muted, volume }) => void — for the remote's live feedback (Phase 11)
  retryKey = 0,         // bump to force a fresh attach (manual "Reintentar")
  nativeControls = true, // the browser's own <video> bar; off on the TV (unreachable with a D-pad, and a bar)
  vpnCta = true,         // "Prueba a activar la VPN" button on error; off on the TV, which has its own pill
  videoStyle = {},
}, ref) {
  const videoRef = useRef(null);
  const hlsRef = useRef(null);
  // Keep the outward callbacks in refs so the attach effect doesn't churn when the page re-renders.
  const cbs = useRef({});
  cbs.current = { onChangeActive, onState, onMetrics, onMediaFlags };

  // Imperative controls for the remote (Phase 11): the phone's mando drives play/pause/volume
  // through this handle instead of the native <video> controls. Ref-only — no new renders, so
  // the React.memo micro-stutter guarantee below is untouched.
  useImperativeHandle(ref, () => ({
    play: () => videoRef.current?.play?.().catch(() => {}),
    pause: () => videoRef.current?.pause?.(),
    toggle: () => { const v = videoRef.current; if (!v) return; if (v.paused) v.play?.().catch(() => {}); else v.pause(); },
    setMuted: (m) => { const v = videoRef.current; if (v) v.muted = !!m; },
    setVolume: (x) => { const v = videoRef.current; if (v) v.volume = Math.min(1, Math.max(0, Number(x) || 0)); },
    getMedia: () => { const v = videoRef.current; return v ? { paused: v.paused, muted: v.muted, volume: v.volume } : null; },
  }), []);
  // Same trick for the failover inputs: failSource (created inside the attach effect) must read the
  // CURRENT autoFailover/order, not whatever they were when the effect last ran — otherwise toggling
  // "Failover automático" mid-playback has no effect until the next re-attach.
  const fo = useRef({});
  fo.current = { autoFailover, order, activeIdx };
  // The last source that actually played on this channel, and whether the failover already went
  // back to it once since. When the walk runs off the end of `order`, it returns there instead of
  // stopping at "Sin conexión": that link was fine a minute ago, the others weren't.
  const lastGood = useRef({ channel: null, idx: null, wrapped: false });
  if (lastGood.current.channel !== (channel.id || channel.src)) lastGood.current = { channel: channel.id || channel.src, idx: null, wrapped: false };

  const [phase, setPhase] = useState('loading');
  const [elapsed, setElapsed] = useState(0);

  // VPN (lib/vpn.js): the switch is global, so when the route Kage uses changes (someone turned the
  // VPN on/off, another country, the VPN fell back to Directo) every player reloads onto it — after
  // 3 s with a banner saying who/what, so nobody wonders why their channel blinked. The reload is
  // just another attach (vpnReload in the attach deps). attachedKeyRef = the route this attach
  // started on; only a SETTLED different route triggers it (never mid-connection), and a pending
  // reload survives a blip because the ref only moves when the attach really happens.
  const vpnCtl = useVpn();
  const vpn = vpnCtl.vpn;
  const [vpnReload, setVpnReload] = useState(0);
  const [vpnNotice, setVpnNotice] = useState(null);
  const [vpnAsking, setVpnAsking] = useState(false);
  const latestKeyRef = useRef(null);
  latestKeyRef.current = vpn ? vpn.routeKey : null;
  const attachedKeyRef = useRef(null);

  // Ad-hoc carries { src, title, kind } (an already-signed same-origin path); a catalog/user
  // channel carries { id, sources:[{type,…}] } and plays via /stream/:id.m3u8?src=N.
  // El media se sirve desde STREAM_BASE (puede ser otra dirección que la de la API). Las llamadas
  // JSON siguen usando API_BASE; aquí solo construimos la URL de reproducción.
  const isAdhoc = !!channel.src;
  const streamUrl = isAdhoc
    ? `${STREAM_BASE}${channel.src}`
    : `${STREAM_BASE}/stream/${channel.id}.m3u8?src=${activeIdx}`;
  const isPlayable = isAdhoc || (channel.source_count || channel.sources?.length || 0) > 0;
  const currentType = isAdhoc ? channel.kind : channel.sources?.[activeIdx]?.type;
  const isAcestream = currentType === 'acestream';
  // Which source the loading overlay is waiting on. Only when there is something to choose from
  // (≥ 2 sources): after "Usar esta fuente" the overlay itself names the new one, so the switch is
  // visible on the video, not just in the sources column. Ad-hoc / single-source: nothing extra.
  const sourceCount = isAdhoc ? 0 : (channel.sources?.length || 0);
  const sourceLabel = sourceCount > 1 ? (channel.sources?.[activeIdx]?.label || t('Fuente {n}', { n: activeIdx + 1 })) : null;

  // Report phase/elapsed upward whenever they change (status line + log live on the page).
  useEffect(() => { cbs.current.onState && cbs.current.onState({ phase, elapsed }); }, [phase, elapsed]);

  // Attach the stream. Re-runs when the source (streamUrl) or the manual retry key changes.
  useEffect(() => {
    if (!isPlayable) return undefined;
    const video = videoRef.current;
    if (!video) return undefined;

    attachedKeyRef.current = latestKeyRef.current;
    setVpnNotice(null);
    setPhase('loading');
    let hls;
    let cleanupNative;
    let cancelled = false;
    let recovers = 0;
    let played = false; // this source showed picture in this attach → worth reloading before giving up
    let reloads = 0;

    // This source is dead (recovery exhausted or unrecoverable). With autoFailover, ask the page to
    // advance to the next source in `order` — and past the end, back once to the last one that
    // played; otherwise stop at the error state and let the user pick.
    const failSource = () => {
      if (cancelled) return;
      const { autoFailover: af, order: ord, activeIdx: cur } = fo.current;
      const pos = ord.indexOf(cur);
      const good = lastGood.current;
      // Back on the good one after a full lap and it failed too: stop, don't walk the lap again.
      let next = af && pos >= 0 && pos + 1 < ord.length && !(good.wrapped && cur === good.idx) ? ord[pos + 1] : null;
      if (next == null && af && good.idx != null && good.idx !== cur && !good.wrapped) {
        good.wrapped = true;
        next = good.idx;
      }
      if (next != null && cbs.current.onChangeActive) cbs.current.onChangeActive(next);
      else setPhase('error');
    };
    const onPlaying = () => {
      if (cancelled) return;
      hlog('video: playing, buffered=', buffered(video));
      recovers = 0;
      played = true;
      if (!isAdhoc) lastGood.current = { ...lastGood.current, idx: fo.current.activeIdx, wrapped: false };
      setPhase('playing');
    };
    // 'waiting' = the picture actually froze (buffer underrun, playhead stopped) → show reconnecting.
    const onWaiting = () => { if (!cancelled) { hlog('video: waiting, buffered=', buffered(video)); setPhase((p) => (p === 'playing' ? 'reconnecting' : p)); } };
    // Playhead advancing = we're really playing. Clears a 'reconnecting' raised by a transient event
    // while the picture never froze (common at the live edge). setPhase bails out when already
    // 'playing', so this is free on the timeupdate firehose, and it never touches loading/error.
    const onProgress = () => { if (!cancelled) setPhase((p) => (p === 'reconnecting' ? 'playing' : p)); };
    // 'stalled' is deliberately NOT a stall: it fires when the network fetch stalls momentarily even
    // though playback keeps running from buffer. Treating it as a stall stuck the spinner/'Reconectando'
    // on while the stream played fine. Log only (HLS_DEBUG); recovery is driven by waiting/playing.
    const onStalled = () => hlog('video: stalled (ignored), buffered=', buffered(video));
    // paused/muted/volume snapshot for the remote's live feedback (Phase 11). Reported on the
    // media events themselves (not polled) and read back by the page's reportState.
    const onFlags = () => { if (!cancelled && cbs.current.onMediaFlags) cbs.current.onMediaFlags({ paused: video.paused, muted: video.muted, volume: video.volume }); };
    video.addEventListener('playing', onPlaying);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('timeupdate', onProgress);
    video.addEventListener('stalled', onStalled);
    video.addEventListener('play', onFlags);
    video.addEventListener('pause', onFlags);
    video.addEventListener('volumechange', onFlags);
    onFlags();

    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      // Safari's own HLS stack has no retry knobs: an `error` used to fail the source on the spot,
      // so one bad segment on iPhone jumped to the next source. Give it the same budget as hls.js —
      // a few re-attaches of the same url (the engine keeps the session), then fail over.
      const onNativeError = () => {
        if (cancelled) return;
        if (recovers >= MAX_RECOVERS) { failSource(); return; }
        recovers += 1;
        setPhase('reconnecting');
        setTimeout(() => {
          if (cancelled) return;
          video.src = streamUrl;
          video.play?.().catch(() => {});
        }, 2000 * recovers);
      };
      video.addEventListener('error', onNativeError);
      // Cuando el media es cross-origin (STREAM_BASE absoluto) Safari debe enviar la cookie de
      // sesión en el .m3u8 y sus segmentos; con los dos hosts bajo el mismo dominio viaja sin tocar
      // SameSite.
      if (STREAM_CROSS_ORIGIN) video.crossOrigin = 'use-credentials';
      video.src = streamUrl;
      video.play?.().catch(() => {});
      cleanupNative = () => video.removeEventListener('error', onNativeError);
    } else {
      import('hls.js')
        .then(({ default: Hls }) => {
          if (cancelled) return;
          if (!Hls.isSupported()) { setPhase('error'); return; }
          // Both IPTV and Acestream play on hls.js defaults. Acestream-specific buffer tuning was
          // removed: it was paired with engine flags that crash-looped the segmenter, and defaults
          // are the known-good baseline. Re-introduce tweaks one at a time if Acestream stalls.
          // withCredentials manda la cookie SSO cuando el media es cross-origin (STREAM_BASE
          // absoluto). hls.js usa el loader XHR por defecto, así que xhrSetup basta.
          hls = new Hls({
            enableWorker: true,
            ...(isAcestream ? ACE_HLS_POLICIES : {}),
            ...(STREAM_CROSS_ORIGIN ? { xhrSetup: (xhr) => { xhr.withCredentials = true; } } : {}),
          });
          hlsRef.current = hls;
          if (HLS_DEBUG) {
            hls.on(Hls.Events.MANIFEST_PARSED, (_e, d) => hlog('manifest parsed, levels=', d.levels?.length));
            hls.on(Hls.Events.LEVEL_LOADED, (_e, d) => hlog('level loaded live=', d.details?.live, 'frags=', d.details?.fragments?.length, 'startSN=', d.details?.startSN, 'target=', d.details?.targetduration));
            hls.on(Hls.Events.FRAG_LOADED, (_e, d) => hlog('frag', d.frag?.sn, 'loaded', +(d.frag?.duration || 0).toFixed(2) + 's'));
          }
          hls.loadSource(streamUrl);
          hls.attachMedia(video);
          hls.on(Hls.Events.ERROR, (_evt, data) => {
            hlog('ERROR', data?.type, data?.details, 'fatal=', data?.fatal);
            if (cancelled || !data || !data.fatal) return; // non-fatal: hls.js self-heals
            if (recovers >= MAX_RECOVERS) {
              // It played a moment ago: reload it from scratch (fresh manifest, same engine session)
              // before trying a source that has to bootstrap from zero. See MAX_RELOADS.
              if (played && reloads < MAX_RELOADS) {
                reloads += 1;
                recovers = 0;
                setPhase('reconnecting');
                hls.stopLoad();
                hls.loadSource(streamUrl);
                return;
              }
              failSource();
              return;
            }
            recovers += 1;
            setPhase('reconnecting');
            // Manifiesto muerto (404/502 del .m3u8, o basura): startLoad() NO lo vuelve a pedir —
            // en hls.js 1.6, sin niveles cargados se queda en STOPPED y no dispara nada más, así
            // que el player se quedaba en "Reconectando…" para siempre en vez de llegar a "Sin
            // conexión con la fuente". Volver a pedir el
            // manifiesto con loadSource() sí reintenta, y tras MAX_RECOVERS se declara la fuente.
            const manifestDead = data.details === Hls.ErrorDetails.MANIFEST_LOAD_ERROR
              || data.details === Hls.ErrorDetails.MANIFEST_LOAD_TIMEOUT
              || data.details === Hls.ErrorDetails.MANIFEST_PARSING_ERROR;
            if (manifestDead) hls.loadSource(streamUrl);
            else if (data.type === Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
            else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
            else failSource();
          });
        })
        .catch(() => { if (!cancelled) setPhase('error'); });
    }

    return () => {
      cancelled = true;
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('timeupdate', onProgress);
      video.removeEventListener('stalled', onStalled);
      video.removeEventListener('play', onFlags);
      video.removeEventListener('pause', onFlags);
      video.removeEventListener('volumechange', onFlags);
      if (cleanupNative) cleanupNative();
      if (hls) hls.destroy();
      hlsRef.current = null;
      video.removeAttribute('src');
      try { video.load(); } catch { /* ignore */ }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streamUrl, isPlayable, retryKey, vpnReload]);

  // The route changed under this player → banner, then reload (see vpnReload above).
  useEffect(() => {
    if (!vpn || !isPlayable) return undefined;
    if (attachedKeyRef.current === null) { attachedKeyRef.current = vpn.routeKey; return undefined; } // first /vpn after attach
    if (!vpn.settled || vpn.routeKey === attachedKeyRef.current) return undefined;
    setVpnNotice(reloadNotice(vpn));
    const timer = setTimeout(() => setVpnReload((n) => n + 1), 3000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vpn?.routeKey, vpn?.settled, isPlayable]);

  const askVpn = async () => {
    setVpnAsking(true);
    try { await vpnCtl.activate(); } catch { /* the navbar/panel shows the VPN's own state */ }
    setVpnAsking(false);
  };

  // Tick a seconds counter while waiting (loading/reconnecting); reset to 0 once playing/idle.
  // Keyed on the attach inputs too (streamUrl/retryKey): switching source or hitting "Reintentar"
  // while STILL loading re-attaches but leaves `phase` at 'loading' (setPhase is a no-op), so on
  // [phase] alone the counter and the loading copy carried on from the previous source and the
  // switch looked like nothing had happened. Now every attach starts at 0s.
  useEffect(() => {
    setElapsed(0);
    if (!isPlayable || (phase !== 'loading' && phase !== 'reconnecting')) return undefined;
    const start = Date.now();
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 500);
    return () => clearInterval(id);
  }, [phase, isPlayable, streamUrl, retryKey, vpnReload]);

  // Browser-derived metrics (buffer/bitrate/fps/resolution/dropped frames), sampled while playing.
  // hls.js gives bandwidth + the current level's bitrate/size/framerate; native HLS (Safari) only
  // exposes the <video> playback quality + intrinsic size. Null while not playing so the UI hides it.
  useEffect(() => {
    if (!SAMPLE_METRICS || phase !== 'playing') { cbs.current.onMetrics && cbs.current.onMetrics(null); return undefined; }
    const sample = () => {
      const video = videoRef.current;
      const hls = hlsRef.current;
      if (!video) return;
      let bufferedAhead = null;
      try {
        const b = video.buffered;
        if (b && b.length) bufferedAhead = Math.max(0, b.end(b.length - 1) - video.currentTime);
      } catch { /* ignore */ }
      const q = video.getVideoPlaybackQuality ? video.getVideoPlaybackQuality() : null;
      const level = hls && hls.levels && hls.currentLevel >= 0 ? hls.levels[hls.currentLevel] : null;
      const frameRate = level && (level.frameRate || (level.attrs && Number(level.attrs['FRAME-RATE']))) || null;
      cbs.current.onMetrics && cbs.current.onMetrics({
        bufferedAhead,                                              // seconds ahead of playhead
        bitrateKbps: hls && hls.bandwidthEstimate ? Math.round(hls.bandwidthEstimate / 1000) : (level ? Math.round(level.bitrate / 1000) : null),
        height: level?.height || video.videoHeight || null,
        fps: frameRate ? Math.round(frameRate) : null,
        droppedFrames: q ? q.droppedVideoFrames : null,
        totalFrames: q ? q.totalVideoFrames : null,
      });
    };
    sample();
    const id = setInterval(sample, 1500);
    return () => clearInterval(id);
  }, [phase]);

  const load = (phase === 'loading' || phase === 'reconnecting') ? loadingText(phase, isAcestream, elapsed) : null;

  return (
    <div style={STAGE}>
      {isPlayable ? (
        <>
          <video ref={videoRef} controls={nativeControls} autoPlay playsInline style={{ width: '100%', height: '100%', objectFit: 'contain', background: '#000', ...videoStyle }} />
          {load && (
            <div style={CENTER}>
              <Icon name="loader" size={34} className="kage-spin" style={{ color: 'var(--accent)' }} />
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
                {sourceLabel && <span style={SOURCE_EYEBROW}>{sourceLabel}</span>}
                <span style={{ color: 'var(--text-secondary)', fontSize: 'var(--text-sm)' }}>{load.title}</span>
                {load.hint && <span style={{ color: 'var(--text-muted)', fontSize: 'var(--text-xs)', maxWidth: 300, textAlign: 'center' }}>{load.hint}</span>}
                {elapsed >= 3 && <span style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', fontSize: 'var(--text-2xs)', opacity: 0.65 }}>{elapsed}s</span>}
              </div>
            </div>
          )}
          {phase === 'error' && (
            <div style={{ ...CENTER, pointerEvents: 'auto' }}>
              <Icon name="signal" size={30} style={{ color: 'var(--danger-text)' }} />
              <span style={{ color: 'var(--text-secondary)', fontSize: 'var(--text-sm)', textAlign: 'center', maxWidth: 320 }}>
                {isAdhoc ? t('No hemos podido conectar con este enlace.') : t('No hemos podido conectar con esta fuente. Prueba con otra.')}
              </span>
              {/* En Directo, lo que más a menudo falla son los bloqueos del operador: la VPN es la salida. */}
              {vpnCta && vpn && vpn.mode !== 'vpn' && (
                <>
                  <span style={{ color: 'var(--text-muted)', fontSize: 'var(--text-xs)' }}>{t('¿Está bloqueado? Prueba a activar la VPN.')}</span>
                  <button type="button" style={VPN_CTA} onClick={askVpn} disabled={vpnAsking}>
                    <Icon name={vpnAsking ? 'loader' : 'shield'} size={15} className={vpnAsking ? 'kage-spin' : undefined} />
                    {t('Activar VPN')}{vpn.country ? ` · ${placeName(vpn.country)}` : ''}
                  </button>
                </>
              )}
              {vpnCta && vpn && vpn.mode === 'vpn' && vpn.phase === 'connecting' && (
                <span style={{ color: 'var(--text-accent)', fontSize: 'var(--text-xs)', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Icon name="loader" size={13} className="kage-spin" /> {t('Conectando la VPN')}{vpn.country ? ` · ${placeName(vpn.country)}` : ''} — {t('el canal se recargará solo')}
                </span>
              )}
              {vpnCta && vpn && vpn.mode === 'vpn' && vpn.phase === 'error' && (
                <span style={{ color: 'var(--text-muted)', fontSize: 'var(--text-xs)' }}>
                  {[
                    t('La VPN no conecta ahora mismo.'),
                    vpn.managed !== false && t('Prueba otro país.'),
                    vpn.strict && t('También puedes volver a Directo.'),
                  ].filter(Boolean).join(' ')}
                </span>
              )}
              {isAcestream && vpn && vpn.phase === 'on' && vpn.acestream === false && (
                <span style={{ color: 'var(--text-muted)', fontSize: 'var(--text-xs)' }}>{t('Acestream no pasa por esta VPN: vuelve a Directo para verlo.')}</span>
              )}
            </div>
          )}
          {vpnNotice && (
            <div style={VPN_BANNER} role="status">
              <Icon name="shield" size={15} style={{ color: 'var(--text-accent)', flexShrink: 0 }} />
              <span>{vpnNotice} — {t('recargando…')}</span>
            </div>
          )}
        </>
      ) : (
        <div style={{ ...CENTER, pointerEvents: 'auto' }}>
          <Icon name="signal" size={30} style={{ color: 'var(--text-muted)' }} />
          <span style={{ color: 'var(--text-secondary)', fontSize: 'var(--text-sm)', textAlign: 'center', maxWidth: 320 }}>
            {t('Este canal usa un formato que Kage todavía no sabe reproducir.')}
          </span>
        </div>
      )}
      <style>{SPIN_KEYFRAMES}</style>
    </div>
  );
}

const STAGE = { position: 'relative', width: '100%', height: '100%', background: '#000', display: 'flex', flexDirection: 'column' };
const CENTER = {
  position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column',
  alignItems: 'center', justifyContent: 'center', gap: 'var(--space-3)', pointerEvents: 'none',
  background: 'radial-gradient(60% 60% at 50% 42%, rgba(13,10,11,.35), rgba(0,0,0,.7))',
};
const SPIN_KEYFRAMES = `@keyframes kage-spin { to { transform: rotate(360deg); } } .kage-spin { animation: kage-spin 0.8s linear infinite; }`;
// "Activar VPN" on the error overlay — the accent CTA, same pill as the rest of the app.
const VPN_CTA = {
  display: 'inline-flex', alignItems: 'center', gap: 7, height: 38, padding: '0 16px', marginTop: 2,
  borderRadius: 'var(--radius-pill)', border: 'none', cursor: 'pointer',
  background: 'var(--accent)', color: 'var(--on-accent)',
  fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-semibold)',
};
// The "someone changed the VPN — recargando…" banner, top of the stage, above everything.
const VPN_BANNER = {
  position: 'absolute', top: 14, left: '50%', transform: 'translateX(-50%)', zIndex: 3,
  display: 'flex', alignItems: 'center', gap: 8, maxWidth: 'calc(100% - 28px)',
  padding: '8px 14px', borderRadius: 'var(--radius-pill)', pointerEvents: 'none',
  background: 'rgba(8,7,10,.78)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)',
  border: '1px solid color-mix(in srgb, var(--accent) 35%, transparent)',
  color: 'var(--text-primary)', fontSize: 'var(--text-xs)', fontWeight: 'var(--weight-semibold)',
};
// Source name above the loading copy (multi-source channels only): accent pill, same idiom as the
// watch page's TYPE_BADGE so it reads as "which source", not as a second status line.
const SOURCE_EYEBROW = {
  display: 'inline-flex', alignItems: 'center', height: 20, padding: '0 9px', marginBottom: 2,
  borderRadius: 'var(--radius-pill)', background: 'var(--accent-subtle)', color: 'var(--text-accent)',
  fontSize: 'var(--text-2xs)', fontWeight: 'var(--weight-bold)', letterSpacing: '0.04em', textTransform: 'uppercase',
  maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
};

// React.memo: con props estables desde WatchPage (useCallback + refs estables), una métrica que cae
// cada 1,5–3s re-renderiza el MetricsPanel pero NO reconcilia este subtree (ni el <video>), que es
// lo que provocaba los microcortes. El attach del stream ya depende solo de [streamUrl, isPlayable,
// retryKey], así que el vídeo no se re-monta; memo evita además que ni siquiera reconcilie.
// forwardRef (mando, Phase 11) compone con memo sin romperlo: el ref no es una prop y no reconcilia.
export default memo(forwardRef(PlayerStage));
