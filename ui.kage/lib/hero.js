'use client';

// El hero de Inicio: "¿qué destaco ahora mismo?", resuelto desde la Guía. Un usuario
// señala programas para el hero desde /guia (POST /epg/hero); esta lógica decide cuáles
// de sus señalados —y con qué badge— aparecen en la portada, reevaluándose sola cada tick.
//
// Reglas (de mayor a menor prioridad):
//   1. Señalados EN DIRECTO ahora mismo → toman el hero (hasta dos). Más de dos en directo
//      → dos al azar, pero ESTABLE: solo rebaraja cuando cambia el conjunto de directos.
//   2. Exactamente uno en directo + el próximo señalado empieza en <1h → los dos, pero el
//      futuro lleva "Empieza · HH:MM" en vez de EN DIRECTO hasta que, de hecho, empieza.
//   3. Ningún señalado en directo → el próximo señalado, solo.
//   4. Nada señalado → lo que echan AHORA en el último canal visto (/recent); si ese canal
//      no tiene guía (o no dan nada), no hay hero.
//
// Un señalado puede ser un PROGRAMA (la estrella de /guia, kind 'prog') o un CANAL entero hasta
// que acaba el día de tele a las 04:00 («Destacar hoy» en la página del canal, kind 'day'). Los
// de día cuentan como en directo todo ese rato; si el canal tiene guía, el hero enseña lo que
// echan ahora, y si no, el nombre del canal. Un canal con los dos sale una vez (gana el programa).

import { useEffect, useMemo, useRef, useState } from 'react';
import useSWR from 'swr';
import { api } from './api';

const HOUR = 3600 * 1000;
const SCHED_POLL_MS = 5 * 60 * 1000;
const HERO_POLL_MS = 60 * 1000;
const TICK_MS = 30 * 1000;

const fetcher = (path) => api(path);
export const markKey = (channelId, start) => `${channelId}:${start}`;

// Fisher–Yates over a copy — used only when there are >2 live marks.
function pickTwo(marks) {
  const a = [...marks];
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, 2).map((m) => markKey(m.channelId, m.start));
}

// The composed hero for Inicio. `channelsById` resolves a marked/recent channel id to its
// full catalog item (title + thumbnail); pass it from useChannels()'s categories.
export function useHeroSlots(channelsById) {
  const { data: sched } = useSWR('/epg/schedule', fetcher, { refreshInterval: SCHED_POLL_MS });
  const { data: heroData, mutate: mutateHero } = useSWR('/epg/hero', fetcher, { refreshInterval: HERO_POLL_MS });
  const { data: recentData } = useSWR('/recent', fetcher);

  // Server-clock-corrected now, advanced by a slow tick so badges flip on their own.
  const offsetRef = useRef(0);
  useMemo(() => { if (sched?.now) offsetRef.current = sched.now - Date.now(); }, [sched]);
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  const now = Date.now() + offsetRef.current;

  const marks = heroData?.items || [];
  const usable = marks.filter((m) => m.stop > now);
  const liveProgChannels = new Set(usable.filter((m) => m.kind !== 'day' && m.start <= now).map((m) => m.channelId));
  const liveMarks = usable.filter((m) => m.start <= now && !(m.kind === 'day' && liveProgChannels.has(m.channelId)));
  const futureMarks = usable.filter((m) => m.start > now).sort((a, b) => a.start - b.start);

  // Stable random pick when >2 live: reshuffle only when the live set changes.
  const liveSetKey = liveMarks.map((m) => markKey(m.channelId, m.start)).sort().join('|');
  const pickRef = useRef({ key: null, keys: [] });
  if (pickRef.current.key !== liveSetKey) {
    pickRef.current = { key: liveSetKey, keys: liveMarks.length > 2 ? pickTwo(liveMarks) : [] };
  }

  const slotOf = (m, live) => {
    const channel = (channelsById && channelsById[m.channelId]) || m.channel;
    if (m.kind === 'day') {
      const cur = (sched?.channels?.[m.channelId] || []).find((p) => p.start <= now && now < p.stop);
      return { channel, prog: cur || { title: channel.title, start: m.start, stop: m.stop }, live, mark: m, day: true, guide: !!cur };
    }
    return { channel, prog: { title: m.title, start: m.start, stop: m.stop }, live, mark: m };
  };

  let slots = [];
  if (liveMarks.length > 2) {
    slots = liveMarks
      .filter((m) => pickRef.current.keys.includes(markKey(m.channelId, m.start)))
      .map((m) => slotOf(m, true));
  } else if (liveMarks.length >= 1) {
    slots = liveMarks.map((m) => slotOf(m, true));
    if (liveMarks.length === 1) {
      const soon = futureMarks[0];
      if (soon && soon.start - now < HOUR) slots.push(slotOf(soon, false));
    }
  } else if (futureMarks.length) {
    slots = [slotOf(futureMarks[0], false)];
  } else {
    const last = (recentData?.items || [])[0];
    const progs = last && sched?.channels?.[last.id];
    const cur = progs && progs.find((p) => p.start <= now && now < p.stop);
    if (cur) slots = [{ channel: (channelsById && channelsById[last.id]) || last, prog: cur, live: true, mark: null }];
  }

  // Remove a mark straight from the hero ("Quitar del hero" on a card).
  const unmark = async (mark) => {
    if (!mark) return;
    try {
      await api(`/epg/hero/${mark.channelId}/${mark.start}`, { method: 'DELETE' });
      await mutateHero();
    } catch { /* next poll re-syncs */ }
  };

  return { slots, now, unmark };
}

// Canales destacados ahora mismo (los de «Destacar hoy» y los de un programa señalado que está
// en directo), sin repetir y en el orden en que se destacaron. Para la fila «Destacados» de
// Explorar y de la tele; el hero de Inicio sigue siendo useHeroSlots. `loading` cuenta para el
// foco inicial de /tv, que espera a TODAS las filas (si no, esta aparecería encima después).
export function useDestacados() {
  const { data, isLoading } = useSWR('/epg/hero', fetcher, { refreshInterval: HERO_POLL_MS });
  const items = useMemo(() => {
    const now = Date.now();
    const seen = new Set();
    const out = [];
    for (const m of data?.items || []) {
      if (m.start > now || m.stop <= now || seen.has(m.channelId)) continue;
      seen.add(m.channelId);
      out.push(m.channel);
    }
    return out;
  }, [data]);
  return { items, loading: isLoading };
}

// «Destacar hoy» de un canal: si ya lo está y el interruptor. Comparte la clave SWR con el hero,
// así Inicio y Explorar se enteran solos.
export function useDayMark(channelId) {
  const { data, mutate } = useSWR(channelId ? '/epg/hero' : null, fetcher, { refreshInterval: HERO_POLL_MS });
  const now = Date.now();
  const mark = (data?.items || []).find((m) => m.kind === 'day' && m.channelId === channelId && m.stop > now) || null;
  const [busy, setBusy] = useState(false);
  const toggle = async () => {
    if (!channelId || busy) return;
    setBusy(true);
    try {
      if (mark) await api(`/epg/hero/${channelId}/${mark.start}`, { method: 'DELETE' });
      else await api('/epg/hero', { method: 'POST', body: { channelId, day: true } });
      await mutate();
    } catch { /* la siguiente sincronización enseña la verdad */ }
    setBusy(false);
  };
  return { marked: !!mark, until: mark?.stop || null, busy, toggle };
}
