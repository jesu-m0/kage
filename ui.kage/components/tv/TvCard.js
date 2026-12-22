'use client';

import { memo } from 'react';
import { ThumbFill } from '@/components/ds';
import { t } from '@/lib/i18n';

// Tarjeta de canal para la tele (Modo TV). Deliberadamente mucho menos que ChannelCard:
// miniatura, nombre, una línea de meta y una marca de estado: «Caído», o «● Funciona» si el
// comprobador de fuentes lo vio emitir hace poco, o «● Con VPN» / «● Sin VPN» si solo funciona
// por la otra salida, como en el móvil. Sin corazón, sin creador, sin nada enfocable dentro — un
// ÚNICO <button> con `data-tv-item`, que es lo que el modelo de foco (lib/tvFocus.js) entiende
// por "un ítem": OK = abrir. Favoritos, editar y demás se hacen desde el móvil.
//
// La línea de meta enseña LO QUE ECHAN AHORA si la Guía lo sabe (`now`, lo calcula la página: aquí
// no se llaman hooks por tarjeta) — es lo que ayuda a elegir canal desde el sofá. Si no, el tipo
// (Acestream / IPTV) como siempre. `meta` va detrás («hace 3 días» en Continuar viendo) y no se
// recorta nunca: lo que se recorta con «…» es el programa.
//
// memo + props estables (onOpen(channel, rowId) es el mismo para toda la página): moverse por la
// lista no repinta cientos de tarjetas en un Fire Stick. Estilos en styles/tv-app.css.

const FLAG = {
  down: { tone: 'down', text: t('Caído') },
  temp_down: { tone: 'down', text: t('Caído') },
  vpn: { tone: 'via', text: 'VPN' },
};

function flagOf(channel) {
  const f = FLAG[channel.health?.status];
  if (f) return f;
  if ((channel.probe?.alive || 0) > 0) return { tone: 'ok', text: t('Funciona') };
  if (channel.probe?.alt_alive > 0) return { tone: 'via', text: channel.probe.alt_route === 'vpn' ? t('Con VPN') : t('Sin VPN') };
  return null;
}

export const TvCard = memo(function TvCard({ channel, rowId, meta, now, onOpen }) {
  const flag = flagOf(channel);
  const type = channel.sources?.[0]?.type === 'acestream' ? 'Acestream' : 'IPTV';
  return (
    <button type="button" className="tv-card" data-tv-item onClick={() => onOpen(channel, rowId)}>
      <div className="tv-card-thumb">
        <ThumbFill thumbnail={channel.thumbnail} emptyIconSize={28} />
        {flag && <span className={`tv-card-flag ${flag.tone}`}><i />{flag.text}</span>}
      </div>
      <span className="tv-card-name">{channel.title}</span>
      <span className="tv-card-meta">
        {now ? <span className="tv-card-now">{now}</span> : <b>{type}</b>}
        {meta && <span className="tv-card-ago">&nbsp;· {meta}</span>}
      </span>
    </button>
  );
});
