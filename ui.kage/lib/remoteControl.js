'use client';

// Remote control ("mando", Phase 11) — the TV side. Mounted once under (app) so a
// linked TV obeys the phone from ANY page: the provider runs the sync loop (a POST
// to /remote/devices/:id/sync every ~1.2s that reports state and brings back the
// queued commands) and executes what arrives. Navigation commands (open_channel,
// go_home) are handled here with the router; playback commands are forwarded to
// whatever page registered controls (the watch page) and silently dropped when
// nobody did — the phone's own state poll shows reality, so no ack protocol.
//
// The device identity (kage:tv:*) lives in localStorage: a refresh auto-resumes
// the link, and an API restart just 404s the next sync, upon which we re-register
// with the same deviceId. Everything is a no-op while the TV isn't linked.

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import { isTvShell } from '@/lib/tvShell';

const SYNC_MS = 1200;
// Una fuente ad-hoc aceptable: la ruta same-origin que YA devolvió /stream/resolve
// (`/stream/ace-<id>.m3u8` o `/stream/proxy?u=…&s=…`). El filtro no es cosmético: sin él,
// un `src` con `//otra-cosa` o un `http://…` metido en la cola haría que la tele cargase
// vídeo de fuera del proxy firmado, que es justo lo que el backend evita.
const ADHOC_SRC = /^\/stream\/[\w.-]+(?:\?[\w=&%.~+-]*)?$/;
const KEYS = { id: 'kage:tv:deviceId', name: 'kage:tv:name', enabled: 'kage:tv:enabled' };

const RemoteControlContext = createContext(null);

function newDeviceId() {
  try { return crypto.randomUUID(); } catch { /* older WebViews */ }
  return 'tv-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

export function RemoteControlProvider({ children }) {
  const router = useRouter();
  const pathname = usePathname();

  const [enabled, setEnabled] = useState(false);
  const [deviceName, setDeviceName] = useState('');

  // Refs, not state: the sync loop reads these every tick without re-rendering the app.
  const controlsRef = useRef(null); // handlers registered by the watch page (or null)
  const pageStateRef = useRef(null); // playback snapshot pushed by the watch page (or null)
  const pathRef = useRef('/');
  pathRef.current = pathname || '/';

  // Modo TV: una tele (html[data-tv], o un navegador que ya está bajo /tv/…) nunca sale de
  // /tv/… — "inicio" es la lista de canales y un canal se abre en /tv/watch, no en la web
  // grande. Canal sobre canal va con replace: Atrás desde un canal vuelve SIEMPRE a la lista,
  // no al canal anterior (es lo que espera quien tiene el mando de una tele en la mano).
  const runCommand = useCallback((cmd) => {
    if (!cmd || typeof cmd.type !== 'string') return;
    const path = pathRef.current;
    const tv = isTvShell() || path.startsWith('/tv');
    if (cmd.type === 'open_channel') {
      const id = cmd.payload?.channelId;
      if (typeof id !== 'string' || !/^[\w-]+$/.test(id)) return;
      const url = tv ? `/tv/watch/${id}` : `/watch/${id}`;
      if (tv && path.startsWith('/tv/watch/')) router.replace(url); else router.push(url);
      return;
    }
    // Enlace pegado en el móvil (ad-hoc): no hay canal que abrir, así que lo que viaja es la
    // fuente ya resuelta y firmada por el backend. Se reproduce en /tv/enlace, una página
    // completa: un navegador vinculado que no es tele va también ahí, porque en (app) el
    // equivalente es un modal y un modal no se abre desde una URL.
    if (cmd.type === 'open_adhoc') {
      const { src, title, kind } = cmd.payload || {};
      if (typeof src !== 'string' || !ADHOC_SRC.test(src)) return;
      const q = new URLSearchParams({ src, t: title || 'Enlace', k: kind === 'acestream' ? 'acestream' : 'hls' });
      const url = `/tv/enlace?${q.toString()}`;
      if (path.startsWith('/tv/enlace')) router.replace(url); else router.push(url);
      return;
    }
    if (cmd.type === 'go_home') { router.push(tv ? '/tv' : '/'); return; }
    const handler = controlsRef.current?.[cmd.type];
    if (handler) { try { handler(cmd.payload || {}); } catch { /* a broken command must not kill the loop */ } }
  }, [router]);

  // The sync loop. setTimeout chain (not setInterval) so a slow request through the
  // web's proxy can never pile ticks up; a failed tick just waits for the next one.
  useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    let timer;

    const tick = async () => {
      const deviceId = localStorage.getItem(KEYS.id);
      if (!deviceId) return; // disabled mid-flight
      const state = { path: pathRef.current, ...(pageStateRef.current || {}) };
      try {
        const r = await api(`/remote/devices/${deviceId}/sync`, { method: 'POST', body: { state } });
        if (alive) for (const cmd of r.commands || []) runCommand(cmd);
      } catch (e) {
        // 404 = the API restarted and forgot us: re-register with the same identity.
        if (e.status === 404) {
          try { await api('/remote/devices', { method: 'POST', body: { deviceId, name: localStorage.getItem(KEYS.name) || 'TV' } }); } catch { /* retry next tick */ }
        }
        // Anything else (network blip): keep trying — the loop IS the retry.
      }
      if (alive) timer = setTimeout(tick, SYNC_MS);
    };
    timer = setTimeout(tick, 0);

    // Best-effort goodbye so the phone sees the TV go offline immediately instead of
    // after the heartbeat window. sendBeacon survives the page teardown; cookies ride
    // along because it's same-origin.
    const bye = () => {
      const deviceId = localStorage.getItem(KEYS.id);
      if (deviceId && localStorage.getItem(KEYS.enabled) === '1') {
        try { navigator.sendBeacon(`${process.env.NEXT_PUBLIC_API_BASE || ''}/remote/devices/${deviceId}/bye`); } catch { /* ignore */ }
      }
    };
    window.addEventListener('pagehide', bye);

    return () => { alive = false; clearTimeout(timer); window.removeEventListener('pagehide', bye); };
  }, [enabled, runCommand]);

  // Auto-resume after a refresh: the TV stays linked until it's explicitly unlinked.
  useEffect(() => {
    try {
      if (localStorage.getItem(KEYS.enabled) === '1' && localStorage.getItem(KEYS.id)) {
        setDeviceName(localStorage.getItem(KEYS.name) || 'TV');
        setEnabled(true);
        api('/remote/devices', { method: 'POST', body: { deviceId: localStorage.getItem(KEYS.id), name: localStorage.getItem(KEYS.name) || 'TV' } }).catch(() => { /* first tick re-registers */ });
      }
    } catch { /* no localStorage */ }
  }, []);

  const enable = useCallback(async (name) => {
    const deviceId = localStorage.getItem(KEYS.id) || newDeviceId();
    const finalName = (name || '').trim() || 'TV';
    const r = await api('/remote/devices', { method: 'POST', body: { deviceId, name: finalName } });
    localStorage.setItem(KEYS.id, r.deviceId);
    localStorage.setItem(KEYS.name, r.name);
    localStorage.setItem(KEYS.enabled, '1');
    setDeviceName(r.name);
    setEnabled(true);
  }, []);

  const disable = useCallback(async () => {
    const deviceId = localStorage.getItem(KEYS.id);
    localStorage.setItem(KEYS.enabled, '0');
    setEnabled(false);
    if (deviceId) { try { await api(`/remote/devices/${deviceId}/bye`, { method: 'POST' }); } catch { /* reaper will get it */ } }
  }, []);

  const registerControls = useCallback((handlers) => { controlsRef.current = handlers; }, []);
  const unregisterControls = useCallback(() => { controlsRef.current = null; pageStateRef.current = null; }, []);
  const reportState = useCallback((partial) => { pageStateRef.current = partial; }, []);

  return (
    <RemoteControlContext.Provider value={{ enabled, deviceName, enable, disable, registerControls, unregisterControls, reportState }}>
      {children}
    </RemoteControlContext.Provider>
  );
}

export function useRemoteControl() {
  return useContext(RemoteControlContext);
}
