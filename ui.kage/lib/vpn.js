'use client';

// La VPN de Kage — el interruptor global (una píldora en la barra de arriba, en escritorio y en el
// móvil): UNA elección para toda la app. Quien la cambia la cambia para todos, y todos
// los reproductores se recargan solos sobre la ruta nueva (PlayerStage). El backend decide todo
// (api.kage/src/core/vpn.js): aquí solo se lee GET /vpn y se pide el cambio.
//
// GET /vpn → { available, mode, country:{name,code,label}, phase:'off'|'connecting'|'on'|'error',
//              route, routeKey, settled, exit:{ip,city}, changedBy, changedAt, change:{text,at}, error,
//              managed, strict, acestream }
//   · `managed` = Kage maneja el túnel (gluetun): hay «Otro servidor». Si no, es un proxy ajeno.
//   · `strict` = con la VPN caída no se abre nada, en vez de seguir en Directo.
//   · `acestream` = la VPN tiene su propio motor; si no, Acestream no se abre con ella puesta.
//   (Un backend de antes no manda estos tres: entonces es la VPN de siempre.)
//   · `routeKey` cambia cuando de verdad cambia por dónde sale Kage → los players recargan.
//   · `settled` es false mientras algo está cambiando (conectando, cambiando de servidor): durante
//     ese rato nadie recarga, y la petición se repite cada 2 s en vez de cada 15.

import { useEffect, useState } from 'react';
import useSWR from 'swr';
import { api } from '@/lib/api';
import { clock, localeOf, placeName, t, tServer } from '@/lib/i18n';

const fetcher = (path) => api(path);

// Cada cuánto se pregunta. Sin VPN configurada: una vez por minuto (aparece sola cuando
// alguien la configura). Cambiando: cada 2 s, para que "Conectando…" pase a "VPN · Francia" en cuanto sea
// verdad. Estable: cada 15 s.
const intervalFor = (d) => (!d || !d.available ? 60000 : d.settled ? 15000 : 2000);

export function useVpn() {
  // OJO con refreshInterval: SWR reinicia su temporizador cada vez que cambia la opción. Una flecha
  // inline cambia en CADA render, y el PlayerStage se re-renderiza cada 500 ms mientras carga: el
  // sondeo no llegaba a dispararse nunca. Una función fija tampoco vale (SWR la evalúa al programar
  // el tick, con los datos de entonces). Un número que solo cambia cuando cambia el estado, sí.
  const [every, setEvery] = useState(15000);
  const { data, mutate } = useSWR('/vpn', fetcher, { refreshInterval: every, revalidateOnFocus: true });
  const want = intervalFor(data);
  useEffect(() => { setEvery(want); }, [want]);

  const apply = async (path, body) => {
    const s = await api(path, { method: 'POST', body: body || {} });
    mutate(s, { revalidate: false });
    return s;
  };

  return {
    vpn: data && data.available ? data : null, // null = no hay VPN que enseñar
    setDirect: () => apply('/vpn', { mode: 'direct' }),
    setCountry: (country) => apply('/vpn', { mode: 'vpn', country }),
    activate: () => apply('/vpn', { mode: 'vpn' }), // el último país usado (o el primero destacado)
    rotate: () => apply('/vpn/rotate'),
  };
}

// La lista de países solo hace falta con el panel abierto: no se pide hasta entonces.
export function useVpnCountries(enabled) {
  const { data } = useSWR(enabled ? '/vpn/countries' : null, fetcher, { revalidateOnFocus: false });
  return data || null;
}

// Etiqueta corta del estado, para el botón.
export function vpnShortLabel(vpn) {
  if (!vpn) return '';
  if (vpn.mode !== 'vpn') return t('Directo');
  if (vpn.phase === 'connecting') return t('Conectando…');
  return vpn.phase === 'error' ? `${placeName(vpn.country) || 'VPN'} · ${t('no conecta')}` : vpnName(vpn);
}

// «VPN · Francia», o «VPN» a secas cuando no hay país que elegir (un proxy, un servidor propio).
export const vpnName = (vpn) => (vpn?.country ? `VPN · ${placeName(vpn.country)}` : 'VPN');

// "a las 21:03" hoy, "el 2 oct a las 21:03" otro día.
export function whenText(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const time = clock(ts);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return t('a las {time}', { time });
  return t('el {day} a las {time}', { day: d.toLocaleDateString(localeOf(), { day: 'numeric', month: 'short' }), time });
}

// El aviso que ven los reproductores al recargar por un cambio de ruta.
export function reloadNotice(vpn) {
  const recent = vpn?.change && Date.now() - vpn.change.at < 2 * 60 * 1000;
  if (recent) return tServer(vpn.change.text);
  return vpn?.route === 'vpn' ? t('Kage sale ahora por {vpn}', { vpn: vpnName(vpn) }) : t('Kage vuelve a Directo');
}
