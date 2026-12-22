'use client';

// Foco para el mando de la tele (Modo TV). El D-pad es el único puntero que tiene una
// TV: el foco ES el cursor, y aquí lo movemos nosotros en vez de dejar que el WebView
// lo adivine con su navegación espacial (que sobre un layout hecho para dedo y ratón
// salta a donde no esperas o se queda atascada).
//
// Modelo: filas × columnas, leído del DOM en cada pulsación. Una fila es cualquier
// elemento con `data-tv-row="<id>"`; sus ítems son los `[data-tv-item]` que contiene
// (en orden de documento). No hay registro por React: leer el DOM en el momento de la
// tecla (un querySelectorAll, nada) evita todo el ciclo de vida de alta/baja y
// funciona con cualquier render.
//
//   ↑ ↓   fila anterior / siguiente, recordando la columna donde estabas en cada fila
//   ← →   ítem anterior / siguiente dentro de la fila (sin dar la vuelta)
//   OK    click() en el ítem enfocado (Enter; en el APK el DPAD_CENTER llega como Enter)
//   Esc   `back` para el navegador de escritorio (en el APK Atrás lo intercepta Java)
//
// Las flechas se `preventDefault` SIEMPRE que haya filas en pantalla: si no, la
// navegación espacial del WebView movería el foco por su cuenta encima del nuestro.
// Una página puede pedir las teclas antes que el modelo (useTvKeys) — es lo que hace
// el reproductor para el zapping y la capa de info.
//
// Se prueba en un navegador de escritorio con las flechas del teclado: mismo código.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { isTvShell } from '@/lib/tvShell';

const Ctx = createContext(null);

const ROW_SEL = '[data-tv-row]';
const ITEM_SEL = '[data-tv-item]';
const STORAGE_KEY = 'kage:tv:focus'; // { [pathname]: { row, col } } — dónde estabas al salir

function readRows() {
  return Array.from(document.querySelectorAll(ROW_SEL))
    .map((el) => ({ id: el.getAttribute('data-tv-row'), el, items: Array.from(el.querySelectorAll(ITEM_SEL)) }))
    .filter((r) => r.items.length > 0);
}

function locate(rows, el) {
  for (let r = 0; r < rows.length; r++) {
    const c = rows[r].items.indexOf(el);
    if (c >= 0) return { r, c };
  }
  return null;
}

function isTextInput(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

function focusEl(el) {
  if (!el) return;
  el.focus({ preventScroll: true });
  // El ítem enfocado nunca pegado al borde: centrado en su fila (scroll horizontal) y la
  // fila centrada en pantalla (scroll vertical). Un solo scrollIntoView hace los dos.
  // En la tele de verdad el scroll es instantáneo: en un Fire Stick el suave pierde
  // frames y, encima, una pulsación rápida cancela la animación a medias.
  if (typeof el.scrollIntoView !== 'function') return;
  const behavior = isTvShell() ? 'auto' : 'smooth';
  try { el.scrollIntoView({ block: 'center', inline: 'center', behavior }); } catch { el.scrollIntoView(); }
}

function loadMemory() {
  try { return JSON.parse(sessionStorage.getItem(STORAGE_KEY) || '{}') || {}; } catch { return {}; }
}
function saveMemory(mem) {
  try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(mem)); } catch { /* ignore */ }
}

export function TvFocusProvider({ children }) {
  const pathname = usePathname();
  const pathRef = useRef('/tv');
  pathRef.current = pathname || '/tv';

  const colByRow = useRef(new Map()); // rowId → última columna visitada en esa fila
  const pageHandler = useRef(null);   // useTvKeys: la página puede consumir la tecla antes

  // Recordar dónde está el foco (por ruta) para volver al mismo sitio tras un canal.
  useEffect(() => {
    const onFocusIn = (e) => {
      const rows = readRows();
      const pos = locate(rows, e.target);
      if (!pos) return;
      const row = rows[pos.r];
      colByRow.current.set(row.id, pos.c);
      const mem = loadMemory();
      mem[pathRef.current] = { row: row.id, col: pos.c };
      saveMemory(mem);
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, []);

  const move = useCallback((key) => {
    const rows = readRows();
    if (!rows.length) return false;
    const active = document.activeElement;
    const pos = locate(rows, active);
    // Sin foco en ningún ítem (p. ej. tras un click de ratón fuera): cualquier flecha
    // aterriza en el primer ítem, que es lo que espera quien tiene el mando en la mano.
    if (!pos) { focusEl(rows[0].items[0]); return true; }
    const { r, c } = pos;
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      const nc = c + (key === 'ArrowRight' ? 1 : -1);
      if (nc < 0 || nc >= rows[r].items.length) return true; // borde: consumida, sin mover
      focusEl(rows[r].items[nc]);
      return true;
    }
    const nr = r + (key === 'ArrowDown' ? 1 : -1);
    if (nr < 0 || nr >= rows.length) return true;
    const row = rows[nr];
    const remembered = colByRow.current.get(row.id);
    const nc = Math.min(remembered != null ? remembered : c, row.items.length - 1);
    focusEl(row.items[nc]);
    return true;
  }, []);

  useEffect(() => {
    const onKey = (e) => {
      if (e.defaultPrevented) return;
      const { key } = e;
      const isArrow = key === 'ArrowUp' || key === 'ArrowDown' || key === 'ArrowLeft' || key === 'ArrowRight';
      if (!isArrow && key !== 'Enter' && key !== 'Escape') return;
      // Un campo de texto se queda con sus flechas (el nombre de la TV en /tv/vincular).
      if (isTextInput(e.target)) return;

      // La página primero (zapping, capa del reproductor): si devuelve true, hemos acabado.
      if (pageHandler.current && pageHandler.current(key, e) === true) { e.preventDefault(); return; }

      if (key === 'Enter') {
        const rows = readRows();
        if (locate(rows, document.activeElement)) { e.preventDefault(); document.activeElement.click(); }
        return;
      }
      if (key === 'Escape') return; // sin capa ni página que lo quiera, Esc no hace nada
      if (move(key)) e.preventDefault();
    };
    // Captura: por delante de cualquier listener de los componentes y del WebView.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [move]);

  // Foco inicial de una página: donde estaba al salir (si esa fila/columna sigue existiendo),
  // si no el primer ítem — o el primero de `fallbackRowId`, para una página cuya primera fila no
  // es por donde se empieza (en /tv, la píldora de la VPN de la cabecera va encima de los canales).
  // La página lo llama cuando sus filas ya están pintadas.
  const focusRestore = useCallback((fallbackRowId) => {
    const rows = readRows();
    if (!rows.length) return false;
    const saved = loadMemory()[pathRef.current];
    const row = saved ? rows.find((r) => r.id === saved.row) : null;
    const fallback = (fallbackRowId && rows.find((r) => r.id === fallbackRowId)) || rows[0];
    const el = row ? row.items[Math.min(saved.col, row.items.length - 1)] : fallback.items[0];
    focusEl(el);
    return true;
  }, []);

  const focusItem = useCallback((rowId, col = 0) => {
    const row = readRows().find((r) => r.id === rowId);
    if (!row) return false;
    focusEl(row.items[Math.min(col, row.items.length - 1)]);
    return true;
  }, []);

  const setPageHandler = useCallback((fn) => { pageHandler.current = fn || null; }, []);

  // La última columna visitada en una fila (o undefined si no se ha entrado nunca). Solo lectura:
  // /tv la usa para volver desde el raíl de secciones a la tarjeta donde estabas en esa fila.
  const lastCol = useCallback((rowId) => colByRow.current.get(rowId), []);

  // Identidad estable: los efectos de las páginas dependen de este objeto.
  const value = useMemo(
    () => ({ focusRestore, focusItem, setPageHandler, lastCol }),
    [focusRestore, focusItem, setPageHandler, lastCol],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useTvFocus() {
  return useContext(Ctx);
}

// Una página toma las teclas antes que el modelo de filas. `handler(key, event)` devuelve
// true para consumir la tecla (Arrow*, Enter, Escape); cualquier otra cosa la deja seguir.
// Se registra por ref para que la página siempre vea su estado actual sin re-suscribirse.
export function useTvKeys(handler) {
  const ctx = useContext(Ctx);
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!ctx) return undefined;
    ctx.setPageHandler((key, e) => ref.current?.(key, e));
    return () => ctx.setPageHandler(null);
  }, [ctx]);
}
