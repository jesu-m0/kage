'use client';

// La VPN en la tele (Modo TV). La misma elección global que la píldora de la navbar y la pestaña
// del móvil (lib/vpn.js), aquí con el D-pad y sin modal: en la cabecera de /tv, una píldora que ES
// el estado («Directo», «VPN · España»); OK despliega debajo una fila con «Directo» y los países
// destacados; OK en uno lo aplica para todos y la fila se cierra. Atrás, o salir de la fila con ↓,
// también la cierra. Es una fila más del modelo de foco (lib/tvFocus.js): nada de teclas propias.
// Sin buscador: escribir en la tele es del móvil — el resto de países, desde su panel.

import { useEffect, useRef } from 'react';
import { Icon } from '@/components/ds';
import { useVpnCountries, vpnName } from '@/lib/vpn';
import { placeName, t } from '@/lib/i18n';

const ANY = '*'; // «VPN» a secas: no hay país que elegir

export function TvVpnPill({ vpn, open, onToggle }) {
  if (!vpn) return null;
  const name = placeName(vpn.country) || 'VPN';
  const on = vpn.mode === 'vpn' && vpn.phase === 'on';
  const err = vpn.mode === 'vpn' && vpn.phase === 'error';
  const label = vpn.mode !== 'vpn' ? t('Directo')
    : vpn.phase === 'connecting' ? t('Conectando · {name}…', { name })
      : err ? t('{name} no conecta', { name }) : vpnName(vpn);
  return (
    <span data-tv-row="vpn">
      <button
        type="button"
        data-tv-item
        className={`tv-pill tv-vpn${on ? ' active' : ''}${err ? ' err' : ''}`}
        onClick={onToggle}
        aria-expanded={open}
      >
        <Icon name="shield" size={16} />
        {label}
      </button>
    </span>
  );
}

export function TvVpnPicker({ ctl, onClose }) {
  const { vpn } = ctl;
  const countries = useVpnCountries(true);
  const rootRef = useRef(null);

  const featured = countries?.featured || [];
  const options = [{ id: '', label: t('Directo') }, ...featured.map((c) => ({ id: c.name, label: placeName(c) }))];
  // El país en uso aunque no sea destacado (se eligió en el móvil): que se vea cuál es.
  const noChoice = vpn?.managed === false || (countries && countries.all.length === 0);
  if (noChoice) options.push({ id: ANY, label: 'VPN' });
  else if (vpn?.mode === 'vpn' && vpn.country && !featured.some((c) => c.name === vpn.country.name)) {
    options.push({ id: vpn.country.name, label: placeName(vpn.country) });
  } else if (countries && !featured.length) {
    // Un proveedor que va por regiones o ciudades: sin destacados, las primeras de su lista.
    options.push(...countries.all.slice(0, 8).map((c) => ({ id: c.name, label: placeName(c) })));
  }
  const current = vpn?.mode !== 'vpn' ? '' : noChoice ? ANY : vpn.country?.name;

  // Al abrirse (y cuando llegan los países), el foco cae en la opción en uso.
  useEffect(() => {
    const root = rootRef.current;
    if (!root || root.contains(document.activeElement)) return;
    const el = root.querySelector('.tv-pill.active') || root.querySelector('[data-tv-item]');
    if (el) {
      el.focus({ preventScroll: true });
      try { el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'auto' }); } catch { /* viejo */ }
    }
  }, [options.length]);

  if (!vpn) return null;
  const choose = (o) => {
    (o.id === ANY ? ctl.activate() : o.id ? ctl.setCountry(o.id) : ctl.setDirect()).catch(() => {});
    onClose();
  };
  // Salir de la fila con el D-pad (↓ a los canales) la cierra; volver a la píldora, no.
  const onBlur = (e) => {
    const to = e.relatedTarget;
    if (to && (e.currentTarget.contains(to) || to.closest('[data-tv-row="vpn"]'))) return;
    if (to) onClose(false);
  };

  return (
    <section className="tv-vpn-picker" ref={rootRef} onBlur={onBlur}>
      <h2 className="tv-row-title">
        {t('Conexión de Kage')}
        <small>{t('cambia para todos · quien esté viendo algo se recarga')}</small>
      </h2>
      <div className="tv-pills" data-tv-row="vpn-picker">
        {options.map((o) => (
          <button
            key={o.id || 'direct'}
            type="button"
            data-tv-item
            className={`tv-pill${o.id === current ? ' active' : ''}`}
            onClick={() => choose(o)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </section>
  );
}
