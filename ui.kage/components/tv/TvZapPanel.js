'use client';

// El panel de zapping del reproductor de la tele (/tv/watch/[id]): una lista compacta de canales
// pegada al borde izquierdo, encima del vídeo. Lo abre ↑/↓ desde el reproductor (lo llama la
// página por el ref: open / handleKey / close / isOpen).
//
//   ↑ ↓    mover el resaltado por la lista (da la vuelta). No carga nada todavía.
//   ← →    lista anterior / siguiente (las filas de lib/tvRows.js, en orden, dando la vuelta) →
//          modo "explorar": ya no se abre solo, hay que pulsar OK. Se cierra solo a los 10 s.
//   OK     abrir el resaltado ya (en el que está sonando: solo cerrar).
//   Atrás  cerrar sin cambiar de canal (la página lo enruta aquí: Escape y KageTV.onBack).
//
// Zapping puro (solo ↑/↓ desde que se abrió): el resaltado se abre solo ZAP_COMMIT_MS después de
// la última pulsación — así zapear rápido sigue pareciendo una tele, pero los canales por los que
// se pasa NUNCA se cargan (cada uno sería una sesión de engine de Acestream).
//
// El estado vive aquí y no en la página: cada flecha re-renderiza solo este panel, nunca el
// subtree del vídeo (eso da microcortes). La verdad está en refs (stateRef) para que una ráfaga de
// pulsaciones se sume sobre el resaltado PENDIENTE aunque React aún no haya pintado; el estado
// de React es solo su espejo para pintar. Tras abrir un canal, mientras la URL no ha llegado a él
// (`pending`), el panel cuenta desde ese canal, no desde el que todavía se ve.

import { forwardRef, memo, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { zapList } from '@/lib/tvRows';
import { t } from '@/lib/i18n';

export const ZAP_COMMIT_MS = 900;     // zapping puro: se abre el resaltado tras esto sin teclas
export const BROWSE_IDLE_MS = 10000;  // explorar: se cierra solo (sin cambiar) tras esto sin teclas
const VISIBLE = 7;                    // filas a la vista

function TvZapPanel({ rows, channelId, from, epg, onOpen, onCommit, onClose }, ref) {
  const [view, setView] = useState(null); // { listId, hlId, browse, tick } | null (cerrado)
  const stateRef = useRef(null);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const here = useRef({ id: channelId, from });
  here.current = { id: channelId, from };
  const cbs = useRef({});
  cbs.current = { onOpen, onCommit, onClose };
  const pending = useRef([]); // [{ id, from }] pedidos con router.replace y aún no llegados
  const timer = useRef(null);

  const clearTimer = () => { if (timer.current) { clearTimeout(timer.current); timer.current = null; } };
  const set = (next) => { stateRef.current = next; setView(next); };
  // "El canal en el que estoy": el último pedido si aún no ha llegado, si no el de la URL.
  const base = () => pending.current[pending.current.length - 1] || here.current;

  const close = (reason) => {
    clearTimer();
    if (!stateRef.current) return;
    set(null);
    cbs.current.onClose?.(reason);
  };

  const commit = () => {
    const s = stateRef.current;
    if (!s) return;
    const cur = base();
    clearTimer();
    set(null);
    if (s.hlId === cur.id) {
      // El que ya suena: solo cerrar. Si se eligió desde otra sección, el zapping sigue en ella.
      if (s.listId !== cur.from) cbs.current.onCommit?.(s.hlId, s.listId);
      cbs.current.onClose?.('same');
      return;
    }
    pending.current = [...pending.current, { id: s.hlId, from: s.listId }];
    cbs.current.onCommit?.(s.hlId, s.listId);
    cbs.current.onClose?.('commit');
  };

  // Un solo temporizador: en zapping, abrir el resaltado; explorando, cerrar por inactividad.
  const arm = () => {
    clearTimer();
    const s = stateRef.current;
    if (!s) return;
    timer.current = s.browse
      ? setTimeout(() => close('idle'), BROWSE_IDLE_MS)
      : setTimeout(commit, ZAP_COMMIT_MS);
  };

  const open = (delta) => {
    const rs = rowsRef.current;
    if (!rs.length) return false;
    const cur = base();
    const z = zapList(rs, cur.from, cur.id);
    let next;
    if (z) {
      const n = z.items.length;
      const i = Math.max(0, z.items.findIndex((it) => it.id === cur.id));
      next = { listId: z.id, hlId: z.items[(i + delta + n) % n].id, browse: false, tick: 1 };
    } else {
      // Sin lista de zapping (canal suelto, p. ej. uno privado abierto desde el móvil): la
      // primera sección, explorando — sin abrirse solo, que no hay "siguiente" que adivinar.
      const r = rs[0];
      const i = r.items.findIndex((it) => it.id === cur.id);
      next = { listId: r.id, hlId: r.items[Math.max(0, i)].id, browse: true, tick: 1 };
    }
    set(next);
    cbs.current.onOpen?.();
    arm();
    return true;
  };

  const handleKey = (key) => {
    const s = stateRef.current;
    if (!s) return false;
    const rs = rowsRef.current;
    const li = rs.findIndex((r) => r.id === s.listId);
    if (li < 0) { close('cancel'); return true; } // la sección desapareció (p. ej. sin favoritos)
    const list = rs[li];
    const n = list.items.length;
    const pos = Math.max(0, list.items.findIndex((it) => it.id === s.hlId));
    if (key === 'ArrowUp' || key === 'ArrowDown') {
      const d = key === 'ArrowDown' ? 1 : -1;
      set({ ...s, hlId: list.items[(pos + d + n) % n].id, tick: s.tick + 1 });
      arm();
      return true;
    }
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      const d = key === 'ArrowRight' ? 1 : -1;
      const nl = rs[(li + d + rs.length) % rs.length];
      const curId = base().id;
      const has = nl.items.some((it) => it.id === curId);
      set({ listId: nl.id, hlId: has ? curId : nl.items[0].id, browse: true, tick: s.tick + 1 });
      arm();
      return true;
    }
    if (key === 'Enter') { commit(); return true; }
    if (key === 'Escape') { close('cancel'); return true; }
    return true; // con el panel abierto, ninguna tecla del mando sigue hacia la capa
  };

  useImperativeHandle(ref, () => ({
    isOpen: () => !!stateRef.current,
    open,
    handleKey,
    close: () => close('cancel'),
  }));

  // Cambió el canal de la URL. Si es el que pedimos nosotros, ha llegado: el panel (quizá ya
  // reabierto para seguir zapeando) se queda. Si es otro (el móvil abrió un canal), se cierra.
  useEffect(() => {
    const i = pending.current.findIndex((p) => p.id === channelId);
    if (i >= 0) { pending.current = pending.current.slice(i + 1); return; }
    pending.current = [];
    close('external');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channelId]);

  useEffect(() => () => clearTimer(), []);

  if (!view) return null;
  const li = rows.findIndex((r) => r.id === view.listId);
  if (li < 0) return null;
  const list = rows[li];
  const n = list.items.length;
  const pos = Math.max(0, list.items.findIndex((it) => it.id === view.hlId));
  const count = Math.min(VISIBLE, n);
  const start = Math.min(Math.max(0, pos - Math.floor(count / 2)), n - count);
  const shown = list.items.slice(start, start + count);

  return (
    <div className={`tv-zap${view.browse ? ' browse' : ''}`} data-list={list.id} role="dialog" aria-label={`${t('Canales')} · ${list.title}`}>
      <div className="tv-zap-head">
        <div className="tv-zap-title">
          <span className="tv-zap-name">{list.title}</span>
          <span className="tv-zap-pos">{pos + 1}/{n}</span>
        </div>
        <div className="tv-zap-hint">
          <kbd>←</kbd><kbd>→</kbd> {t('otra sección')}{view.browse ? <> · <kbd>OK</kbd> {t('ver')}</> : null}
        </div>
      </div>
      <ul className="tv-zap-list">
        {shown.map((it) => {
          const hl = it.id === view.hlId;
          const playing = it.id === channelId;
          const now = epg?.channels?.[it.id]?.now?.title;
          return (
            <li key={it.id} data-id={it.id} className={`tv-zap-item${hl ? ' hl' : ''}${playing ? ' playing' : ''}`}>
              <div className="tv-zap-line">
                {(it.probe?.alive || 0) > 0 && <span className="tv-zap-ok" title={t('Funciona')} />}
                <span className="tv-zap-ch">{it.title}</span>
                {playing && <span className="tv-zap-tag">{t('Viendo')}</span>}
              </div>
              {now && <div className="tv-zap-now">{t('Ahora')} · {now}</div>}
              {hl && !view.browse && (
                <span key={view.tick} className="tv-zap-fill" style={{ animationDuration: `${ZAP_COMMIT_MS}ms` }} />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export default memo(forwardRef(TvZapPanel));
