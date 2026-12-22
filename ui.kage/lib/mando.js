'use client';

// Mando — the PHONE side of the remote (Phase 11.1), as a shared hook. remoteControl.js
// is the TV obeying; this is every screen that can drive it: /mando itself, the watch
// page (delegated playback) and the AppChrome indicator. One SWR poll of /remote/devices
// (slow while there is nothing to control, 2s while a TV is around; SWR dedupes the key
// across screens) plus a "pending intents" overlay that keeps the buttons honest: a tap
// shows its intended state immediately, the TV's next report confirms it (clearing the
// intent), and if the TV never obeys — offline, or a browser that ignores video.volume —
// the intent expires and the UI snaps back to the truth. Without this the 2s poll would
// overwrite a tap with the TV's stale state and the button would visibly flip-flop.
//
// Selection (kage:mando:device): an explicit pick wins; '' means "control nothing";
// absent means auto — a lone TV (or the only one online) is the obvious target, so linking the TV and tapping a
// channel on the phone just works without ever visiting /mando. This browser's own TV
// identity (kage:tv:deviceId) is filtered out: a TV must never try to control itself.

import { useCallback, useReducer, useEffect, useRef, useState } from 'react';
import useSWR from 'swr';
import { api } from '@/lib/api';
import { t } from '@/lib/i18n';

const DEVICE_KEY = 'kage:mando:device';
const PENDING_MS = 5000; // send → TV sync (~1.2s) → phone poll (2s) + margin
const fetcher = (path) => api(path);

// A pending intent is confirmed when the TV reports it back; volume is a float from
// the <video>, so it confirms within an epsilon instead of exact equality.
const confirms = (reported, wanted) =>
  typeof wanted === 'number' && typeof reported === 'number'
    ? Math.abs(reported - wanted) < 0.015
    : reported === wanted;

// Same honest copy as the watch page's status line, driven by the TV's reported phase.
// Exported so /mando and the delegated watch page tell the exact same story.
export function tvStatus(state) {
  if (!state || !state.channelId) return { text: t('En el inicio'), tone: 'idle' };
  if (state.phase === 'error') return { text: t('Sin conexión con la fuente'), tone: 'error' };
  if (state.phase === 'reconnecting') return { text: t('Reconectando…'), tone: 'warn' };
  if (state.phase === 'loading') return { text: t('Conectando…'), tone: 'warn' };
  if (state.paused) return { text: t('En pausa'), tone: 'idle' };
  return { text: t('Conectado · estable'), tone: 'ok' };
}

// Sin elección explícita, ¿a qué tele se manda? A la única que haya; y si hay varias, a la única
// ENCENDIDA. Una tele vieja que quedó en la lista (apagada, o la misma tele registrada otra vez
// con otro id) no debe obligar a nadie a pasar por un selector: antes, con dos entradas, el móvil
// dejaba de mandar a la tele sin decir por qué.
function autoDevice(devices) {
  if (devices.length === 1) return devices[0];
  const online = devices.filter((d) => d.online);
  return online.length === 1 ? online[0] : null;
}

export function useMando({ poll = true } = {}) {
  // undefined until localStorage is read (one effect tick) so SSR/hydration never differ.
  const [sel, setSel] = useState(undefined);
  useEffect(() => {
    try { setSel(localStorage.getItem(DEVICE_KEY)); } catch { setSel(null); }
  }, []);

  // If this browser is itself an enrolled TV, hide it from the controllable list.
  const [ownTvId] = useState(() => {
    try { return localStorage.getItem('kage:tv:deviceId'); } catch { return null; }
  });

  const { data, mutate } = useSWR(sel !== undefined && poll ? '/remote/devices' : null, fetcher, {
    // Idle phones (no TV linked) heartbeat gently; once a TV shows up, tighten to 2s
    // so its reported state doubles as live feedback.
    refreshInterval: (latest) => ((latest?.items || []).length ? 2000 : 15000),
  });
  const devices = (data?.items || []).filter((d) => d.deviceId !== ownTvId);

  const device = sel
    ? devices.find((d) => d.deviceId === sel) || null
    : sel === '' ? null : autoDevice(devices);
  const linked = !!device && device.online;

  const selectDevice = useCallback((id) => {
    setSel(id ?? null);
    try {
      if (id == null) localStorage.removeItem(DEVICE_KEY);
      else localStorage.setItem(DEVICE_KEY, id);
    } catch { /* no localStorage */ }
  }, []);

  // Pending intents: stateKey -> { value, until }. A ref (no re-render per entry) +
  // a manual bump: the poll repaints every 2s anyway, the bump covers expiry when the
  // TV is offline and the poll data stops changing.
  const pendingRef = useRef(new Map());
  const [, bump] = useReducer((x) => x + 1, 0);
  const deviceRef = useRef(null);
  deviceRef.current = device;

  // Devuelve si el comando ha entrado en la cola de la TV. Casi todos los botones lo ignoran
  // (el poll de 2s ya cuenta la verdad), pero quien anuncia "enviado" antes de que la TV haga
  // nada necesita saberlo: una API sin ese comando responde 400 y el anuncio sería mentira.
  const send = useCallback(async (type, payload = {}, expect = null) => {
    const target = deviceRef.current;
    if (!target) return false;
    if (expect) {
      const until = Date.now() + PENDING_MS;
      for (const [k, v] of Object.entries(expect)) pendingRef.current.set(k, { value: v, until });
      bump();
      setTimeout(bump, PENDING_MS + 100);
    }
    try {
      await api(`/remote/devices/${target.deviceId}/command`, { method: 'POST', body: { type, payload } });
      return true;
    } catch (e) {
      // 404 = the API restarted and the TV hasn't re-registered yet; drop back to auto
      // so the re-registered device gets picked right up. Any failure voids the intents.
      if (e.status === 404) selectDevice(null);
      pendingRef.current.clear();
      bump();
      mutate();
      return false;
    }
  }, [mutate, selectDevice]);

  // What the phone should DISPLAY: the TV's last report overlaid with the still-pending
  // intents. Confirmed/expired intents are pruned here, on every render (each poll).
  const reported = device?.state || null;
  let view = reported;
  const pending = new Set();
  if (pendingRef.current.size) {
    const now = Date.now();
    const merged = { ...(reported || {}) };
    for (const [k, p] of pendingRef.current) {
      if (now > p.until || (reported && confirms(reported[k], p.value))) { pendingRef.current.delete(k); continue; }
      merged[k] = p.value;
      pending.add(k);
    }
    if (pending.size) view = merged;
  }

  return {
    ready: !!data,        // first device list arrived (or cache hit)
    devices,              // the user's TVs, own identity excluded
    device,               // the selected/auto TV, or null
    linked,               // device exists AND is online → delegation applies
    view,                 // state to render: last report + pending intents
    pending,              // Set of state keys still in flight ('volume', 'channelId'…)
    send,                 // async send(type, payload, expect?) → ¿encolado? — expect = parche optimista
    selectDevice,         // persist an explicit pick ('' = control nothing, null = auto)
    mutate,
  };
}
