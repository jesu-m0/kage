'use client';

// /tv — la lista de canales de la tele (Modo TV). Dos columnas bajo la cabecera:
//   · a la izquierda el raíl de SECCIONES (components/tv/TvRail.js): todas las filas de la página
//     con su número, para ver de un vistazo qué hay y saltar directo a una;
//   · a la derecha las filas de tarjetas (Destacados · Favoritos · Continuar viendo · una por
//     categoría — lib/tvRows.js), que hacen scroll por su cuenta; la cabecera no se mueve.
// Buscar, favoritos, pegar enlaces… todo eso es del móvil.
//
// Teclas (las de las tarjetas son el modelo de siempre, lib/tvFocus.js; el resto, useTvKeys aquí):
//   tarjetas  ↑↓ fila · ←→ canal · OK abre · ← en la PRIMERA tarjeta → raíl (entrada de esa fila)
//             Atrás → raíl (entrada de esa fila)
//   raíl      ↑↓ sección (sin dar la vuelta) y las tarjetas se colocan en esa fila (vista previa)
//             → u OK entra en la fila (en la tarjeta donde estabas en ella, si no la primera)
//             ← nada · Atrás sale de la app (como siempre)
//   VPN       ↑ desde la primera fila de tarjetas llega a la píldora (cabecera); OK despliega los
//             países debajo (otra fila); Atrás con los países abiertos los cierra — y eso va antes
//             que todo lo demás. Atrás en la píldora (cerrada) sale, como en el raíl: es "arriba".
//             El raíl no conecta con la cabecera: ↑ en su primera entrada no hace nada.
//
// Bajo el APK la vinculación con el mando del móvil es automática (TvAutoLink, en el layout).
// La fila desde la que se abre un canal viaja en `?from=`: es la lista por la que el
// reproductor (/tv/watch) zapea con ↑↓ (lib/tvRows.js, compartido con él).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useChannels } from '@/lib/useChannels';
import { buildTvRows } from '@/lib/tvRows';
import { useDestacados } from '@/lib/hero';
import { useRemoteControl } from '@/lib/remoteControl';
import { useTvFocus, useTvKeys } from '@/lib/tvFocus';
import { useVpn, useVpnCountries } from '@/lib/vpn';
import { RoseMark } from '@/components/ds';
import { TvCard } from '@/components/tv/TvCard';
import { TvRail, focusRailEntry, previewRow } from '@/components/tv/TvRail';
import { TvVpnPill, TvVpnPicker } from '@/components/tv/TvVpn';
import { clock, t, tx } from '@/lib/i18n';

const ARROWS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

export default function TvHomePage() {
  const router = useRouter();
  const remote = useRemoteControl();
  const focus = useTvFocus();
  const { categories, favorites, recent, error, isLoading, favLoading, recentLoading, nowTitle } = useChannels();
  const { items: destacados, loading: destLoading } = useDestacados();

  const rows = useMemo(() => buildTvRows({ destacados, favorites, recent, categories }), [destacados, favorites, recent, categories]);
  const railRows = useMemo(() => rows.map((r) => ({ id: r.id, title: r.title, count: r.items.length })), [rows]);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;

  // Foco inicial: donde estaba al salir (misma fila y columna si siguen ahí), si no la
  // primera tarjeta. Una vez por montaje, y solo cuando las TRES cargas (catálogo,
  // favoritos, recientes) han terminado: son tres useSWR distintos, y si el foco se pone
  // con el catálogo aún sin Favoritos, esa fila aparece encima después y la "primera
  // tarjeta" resulta ser la de la tercera fila. Nunca en el raíl ni en la VPN.
  const loading = isLoading || favLoading || recentLoading || destLoading;
  const focusedOnce = useRef(false);
  useEffect(() => {
    if (focusedOnce.current || loading || !rows.length || !focus) return;
    focusedOnce.current = true;
    focus.focusRestore(rows[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, rows.length, focus]);

  // VPN: píldora en la cabecera + fila de países que se despliega debajo. Los países se piden ya
  // (una vez) para que la fila salga entera al abrirla, sin un primer pintado solo con «Directo».
  const vpnCtl = useVpn();
  useVpnCountries(!!vpnCtl.vpn);
  const [vpnOpen, setVpnOpen] = useState(false);
  const vpnOpenRef = useRef(false);
  vpnOpenRef.current = vpnOpen;
  const closeVpn = useCallback((refocus = true) => {
    setVpnOpen(false);
    if (refocus) requestAnimationFrame(() => focus?.focusItem('vpn', 0));
  }, [focus]);

  // ── Raíl ──────────────────────────────────────────────────────────────────────────────────
  const isChannelRow = (id) => rowsRef.current.some((r) => r.id === id);
  // La fila de tarjetas del elemento enfocado, si es una tarjeta de canal (no la VPN).
  const cardRowOf = (el) => {
    if (!el?.hasAttribute?.('data-tv-item')) return null;
    const rowEl = el.closest('[data-tv-row]');
    const id = rowEl?.getAttribute('data-tv-row');
    return id != null && isChannelRow(id) ? { id, rowEl } : null;
  };
  const enterRow = useCallback((id) => {
    if (!focus) return;
    focus.focusItem(id, focus.lastCol(id) ?? 0);
  }, [focus]);
  // Atrás desde las tarjetas: al raíl, en la entrada de la fila donde estabas. La fila ya está a
  // la vista (centrada, como la deja el modelo); la cabecera no se ha movido nunca de arriba.
  const backToRail = () => {
    const at = cardRowOf(document.activeElement);
    if (!at) return false;
    return focusRailEntry(at.id);
  };
  // Atrás, en este orden: la fila de países (si está abierta) → de las tarjetas al raíl → nada
  // (false: el APK sale de la app; en escritorio Escape no hace nada).
  const onBack = () => {
    if (vpnOpenRef.current) { closeVpn(); return true; }
    return backToRail();
  };
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  useTvKeys((key) => {
    if (key === 'Escape') return onBack();
    const active = document.activeElement;
    const railId = active?.getAttribute?.('data-tv-rail');
    if (railId != null) {
      const list = rowsRef.current;
      const i = list.findIndex((r) => r.id === railId);
      if (key === 'ArrowUp' || key === 'ArrowDown') {
        const next = list[i + (key === 'ArrowDown' ? 1 : -1)];
        if (next) {
          focusRailEntry(next.id);
          previewRow(next.id, focus?.lastCol(next.id) ?? 0);
        }
        return true;
      }
      if (key === 'ArrowRight' || key === 'Enter') { enterRow(railId); return true; }
      return true; // ←: nada, pero consumida (que el WebView no mueva el foco)
    }
    if (key === 'ArrowLeft') {
      const at = cardRowOf(active);
      if (at && at.rowEl.querySelector('[data-tv-item]') === active) return focusRailEntry(at.id);
    }
    // Foco perdido (en ningún ítem ni en el raíl): cualquier flecha vuelve a las tarjetas — donde
    // estabas, si no la primera fila de canales —, nunca a la VPN ni al raíl por su cuenta.
    if (ARROWS.has(key) && !active?.hasAttribute?.('data-tv-item') && rowsRef.current.length && focus) {
      focus.focusRestore(rowsRef.current[0].id);
      return true;
    }
    return false;
  });

  // Atrás del APK: Java pregunta a window.KageTV.onBack() antes de salir. Un solo objeto para toda
  // la página (la fila de países tiene preferencia dentro de onBack); se quita al desmontar, y
  // solo si sigue siendo el nuestro.
  useEffect(() => {
    const mine = { onBack: () => onBackRef.current() };
    window.KageTV = mine;
    return () => { if (window.KageTV === mine) delete window.KageTV; };
  }, []);

  const open = useCallback(
    (it, rowId) => router.push(`/tv/watch/${it.id}?from=${encodeURIComponent(rowId)}`),
    [router],
  );

  const ready = !loading && rows.length > 0;

  return (
    <main className="tv-page tv-home">
      <header className="tv-header">
        <div className="tv-brand"><RoseMark size={26} />Kage</div>
        {ready && (
          <p className="tv-hint">
            {tx('{left} o {back} secciones · {ok} abre · móvil: {address}', {
              left: <b>←</b>, back: <b>{t('Atrás')}</b>, ok: <b>OK</b>, address: <b>{window.location.host}/mando</b>,
            })}
          </p>
        )}
        <div className="tv-header-right">
          <TvVpnPill vpn={vpnCtl.vpn} open={vpnOpen} onToggle={() => (vpnOpen ? closeVpn() : setVpnOpen(true))} />
          <span className="tv-linked">
            <span className={`tv-linked-dot${remote?.enabled ? ' on' : ''}`} />
            {remote?.enabled ? remote.deviceName : t('Sin mando')}
          </span>
          <Clock />
        </div>
      </header>

      {vpnOpen && vpnCtl.vpn && <TvVpnPicker ctl={vpnCtl} onClose={closeVpn} />}

      {loading && <div className="tv-state">{t('Cargando canales…')}</div>}

      {!loading && error && rows.length === 0 && (
        <div className="tv-state">
          {t('No hemos podido cargar los canales')}
          <p>{t('Comprueba la conexión. La tele lo reintenta sola.')}</p>
        </div>
      )}

      {!loading && !error && rows.length === 0 && (
        <div className="tv-state">
          {t('Aún no hay canales')}
          <p>{t('Añádelos desde el móvil en {address}', { address: window.location.host })}</p>
        </div>
      )}

      {ready && (
        <div className="tv-home-body">
          <TvRail rows={railRows} onEnter={enterRow} />
          <div className="tv-home-rows">
            {rows.map((row) => (
              <section key={row.id} className="tv-row" data-tv-row={row.id}>
                <h2 className="tv-row-title">
                  {row.title}
                  <small>{row.items.length}</small>
                </h2>
                <div className="tv-row-items">
                  {/* A Fire Stick can't draw a whole imported M3U group; the rest are reached by
                      zapping (↑↓), as favourites or from the phone. */}
                  {row.items.slice(0, 60).map((it) => (
                    <TvCard
                      key={it.id}
                      channel={it}
                      rowId={row.id}
                      meta={row.meta ? row.meta(it) : undefined}
                      now={nowTitle(it.id)}
                      onOpen={open}
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>
        </div>
      )}
    </main>
  );
}

// Hora en la cabecera: la tele es el reloj del salón. Un tick por minuto basta.
// Arranca vacío y se rellena en el cliente: pintarla en el servidor daría otra hora y
// React protestaría por la hidratación.
function Clock() {
  const [now, setNow] = useState(null);
  useEffect(() => {
    setNow(new Date());
    const id = setInterval(() => setNow(new Date()), 30 * 1000);
    return () => clearInterval(id);
  }, []);
  return <span className="tv-clock">{now ? clock(now) : ''}</span>;
}
