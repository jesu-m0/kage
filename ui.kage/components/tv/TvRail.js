'use client';

// El raíl de secciones de /tv (Modo TV): la lista de TODAS las filas de la página a la izquierda,
// con su número de canales. Es el índice (se ven todas las secciones de un vistazo) y el atajo
// (↑↓ por el raíl y → u OK entra en esa fila), y además el «estás aquí»: la entrada de la fila que
// tiene (o tuvo la última) el foco va marcada aunque el foco esté en las tarjetas.
//
// Decisión de foco: el raíl NO es parte del modelo de filas × columnas de lib/tvFocus.js. Sus
// entradas son <button data-tv-rail="<id de fila>"> sin `data-tv-item` y fuera de cualquier
// `[data-tv-row]`, así que el modelo no las ve; las teclas del raíl (y el ← de la primera tarjeta,
// y Atrás) las lleva la página con useTvKeys. Por qué así y no un "grupo vertical" en tvFocus: el
// raíl es una pieza de UNA página y su comportamiento (vista previa al moverse, volver a la
// columna recordada) es de esta página; meterlo en el modelo compartido cambiaría el contrato de
// /tv/watch, /tv/enlace y /tv/vincular para nada. tvFocus solo gana un getter de solo lectura
// (`lastCol`). Las flechas siguen consumiéndose siempre (la página devuelve true y el modelo hace
// el preventDefault), así que el WebView no mueve nada por su cuenta.
//
// Aquí van también los helpers de DOM que usa la página (enfocar una entrada, vista previa de una
// fila): todo se lee del DOM en el momento, como en tvFocus. El scroll es instantáneo — scrollTop
// a pelo —: en un Fire Stick el suave pierde frames.

import { memo, useEffect, useState } from 'react';
import { t } from '@/lib/i18n';

const RAIL_SEL = '[data-tv-rail]';

export function railEntries() {
  return Array.from(document.querySelectorAll(RAIL_SEL));
}

export function railEntry(rowId) {
  return railEntries().find((el) => el.getAttribute('data-tv-rail') === rowId) || null;
}

// La fila de tarjetas con ese id (o null). Se compara el atributo a mano: los ids de categoría
// llevan el nombre tal cual (`cat:Cine "en abierto"`), mejor no meterlos en un selector.
export function cardRow(rowId) {
  return Array.from(document.querySelectorAll('[data-tv-row]')).find((el) => el.getAttribute('data-tv-row') === rowId) || null;
}

// El raíl se desplaza solo para que `el` quede a la vista, con una entrada de aire por arriba y
// por abajo (que se vea que hay más). No uso scrollIntoView: tv.css le pone a todo botón un
// scroll-margin de 120 px bajo data-tv y con 'nearest' saltaría media pantalla.
function keepInRail(el) {
  const rail = el?.closest('.tv-rail-list');
  if (!rail) return;
  const r = rail.getBoundingClientRect();
  const e = el.getBoundingClientRect();
  const pad = e.height;
  if (e.top - pad < r.top) rail.scrollTop += e.top - pad - r.top;
  else if (e.bottom + pad > r.bottom) rail.scrollTop += e.bottom + pad - r.bottom;
}

export function focusRailEntry(rowId) {
  const el = railEntry(rowId);
  if (!el) return false;
  el.focus({ preventScroll: true });
  keepInRail(el);
  return true;
}

// Vista previa: la columna de tarjetas se coloca como lo haría tvFocus al enfocar la tarjeta `col`
// de esa fila (centrada en vertical), así que al entrar con → no hay salto.
export function previewRow(rowId, col = 0) {
  const row = cardRow(rowId);
  const scroller = row?.closest('.tv-home-rows');
  if (!scroller) return;
  const items = row.querySelectorAll('[data-tv-item]');
  const card = items[Math.min(col, items.length - 1)] || row;
  const s = scroller.getBoundingClientRect();
  const c = card.getBoundingClientRect();
  scroller.scrollTop += (c.top + c.height / 2) - (s.top + s.height / 2);
}

// rows: [{ id, title, count }] — en el mismo orden que las filas de tarjetas.
// onEnter(rowId): click con ratón en una entrada (en la tele se entra con → u OK, por la página).
export const TvRail = memo(function TvRail({ rows, onEnter }) {
  // La fila «actual»: la última fila de tarjetas que tuvo el foco. Vive aquí y no en la página
  // para que moverse de fila no repinte todas las tarjetas (en un Fire Stick se nota).
  const [current, setCurrent] = useState(null);

  useEffect(() => {
    const ids = new Set(rows.map((r) => r.id));
    const track = (target) => {
      if (!target?.hasAttribute?.('data-tv-item')) return;
      const id = target.closest('[data-tv-row]')?.getAttribute('data-tv-row');
      if (id != null && ids.has(id)) setCurrent(id);
    };
    track(document.activeElement);
    const onFocusIn = (e) => track(e.target);
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, [rows]);

  // Con el foco en las tarjetas, la entrada actual siempre a la vista en el raíl.
  useEffect(() => {
    if (current == null) return;
    const el = railEntry(current);
    if (el && document.activeElement !== el && !el.parentElement.contains(document.activeElement)) keepInRail(el);
  }, [current]);

  return (
    <nav className="tv-rail" aria-label={t('Secciones')}>
      <p className="tv-rail-label">{t('Secciones')}</p>
      <div className="tv-rail-list">
        {rows.map((r) => (
          <button
            key={r.id}
            type="button"
            tabIndex={-1}
            className="tv-rail-item"
            data-tv-rail={r.id}
            aria-current={r.id === current ? 'true' : undefined}
            onClick={() => onEnter(r.id)}
          >
            <span className="tv-rail-name">{r.title}</span>
            <span className="tv-rail-count">{r.count}</span>
          </button>
        ))}
      </div>
    </nav>
  );
});
