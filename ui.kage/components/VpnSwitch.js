'use client';

// El selector de la VPN. Un solo estado para todo Kage:
//   · escritorio → <VpnNavButton>: una píldora en la navbar que ES el estado ("Directo",
//     "VPN · Francia", "Conectando…") y abre un popover debajo;
//   · móvil → <VpnMobileButton>, la píldora de la barra de arriba (AppChrome), abre <VpnSheet>,
//     una hoja desde abajo. No es una pestaña: abajo solo van sitios, y un interruptor encendido
//     junto a la pestaña activa parecían dos «estás aquí».
// Los dos enseñan el mismo <VpnPanel>: el estado de verdad (por dónde sale, IP, quién lo cambió),
// "Directo" y los países (destacados + todos con buscador). Tocar una fila lo aplica al momento,
// para todos — el backend se encarga de conectar y los reproductores de recargarse.

import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon, IconButton, SearchInput } from '@/components/ds';
import BottomSheet from '@/components/BottomSheet';
import { useVpnCountries, vpnName, vpnShortLabel, whenText } from '@/lib/vpn';
import { placeName, t } from '@/lib/i18n';

// Sin tildes ni mayúsculas, para buscar "espana" o "reino".
const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// Casi todos los proveedores van por países; unos pocos, por regiones o por ciudades.
const PLACES = {
  countries: { many: t('Países'), all: t('Todos los países'), search: t('Buscar país…'), none: t('Ningún país se llama así.') },
  regions: { many: t('Regiones'), all: t('Todas las regiones'), search: t('Buscar región…'), none: t('Ninguna región se llama así.') },
  cities: { many: t('Ciudades'), all: t('Todas las ciudades'), search: t('Buscar ciudad…'), none: t('Ninguna ciudad se llama así.') },
};

// Chip de país: el código ISO en mono, como el fallback de LanguageFlag (nada de emojis).
function CountryCode({ code }) {
  return <span style={CODE}>{(code || '··').toUpperCase()}</span>;
}

function Row({ selected, busy, lead, title, sub, onClick }) {
  return (
    <button type="button" role="radio" aria-checked={selected} onClick={onClick} style={row(selected)}>
      {lead}
      <span style={{ flex: 1, minWidth: 0, textAlign: 'left' }}>
        <span style={{ display: 'block', fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-semibold)', color: selected ? 'var(--text-accent)' : 'var(--text-primary)' }}>{title}</span>
        {sub && <span style={{ display: 'block', fontSize: 'var(--text-xs)', color: 'var(--text-muted)', marginTop: 1 }}>{sub}</span>}
      </span>
      {busy
        ? <Icon name="loader" size={16} className="kage-spin" style={{ color: 'var(--accent)' }} />
        : selected && <Icon name="check" size={16} style={{ color: 'var(--accent)' }} />}
    </button>
  );
}

// Lo que está pasando ahora, en palabras corrientes.
function StatusCard({ vpn, onRotate, onRetry, busy }) {
  const place = placeName(vpn.country);
  const managed = vpn.managed !== false;
  let icon = 'shield';
  let tone = 'var(--text-muted)';
  let title = t('Directo · sin VPN');
  let sub = t('Kage sale por la conexión de casa.');
  if (vpn.mode === 'vpn' && vpn.phase === 'connecting') {
    icon = 'loader'; tone = 'var(--accent)';
    title = place ? t('Conectando con {place}…', { place }) : t('Conectando con la VPN…');
    sub = vpn.strict ? t('Los canales se abren en cuanto conecte.') : t('Mientras tanto, todo sigue funcionando como antes.');
  } else if (vpn.phase === 'on') {
    tone = 'var(--accent)';
    title = vpnName(vpn);
    sub = vpn.exit ? t('Sale por {exit}', { exit: [vpn.exit.city, vpn.exit.ip].filter(Boolean).join(' · ') }) : null;
  } else if (vpn.phase === 'error') {
    icon = 'alert'; tone = 'var(--danger-text)';
    title = place ? t('{place} no conecta', { place }) : t('La VPN no conecta');
    sub = `${vpn.strict ? t('Los canales no se abren hasta que vuelva.') : t('Kage sigue en Directo mientras tanto.')} ${managed ? t('Prueba otro país u otro servidor.') : t('Comprueba que su contenedor está en marcha.')}`;
  }
  return (
    <div style={CARD}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
        <Icon name={icon} size={20} className={icon === 'loader' ? 'kage-spin' : undefined} style={{ color: tone, marginTop: 1, flexShrink: 0 }} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-bold)', color: vpn.phase === 'on' ? 'var(--text-accent)' : 'var(--text-primary)' }}>{title}</div>
          {sub && <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', marginTop: 2, fontFamily: vpn.phase === 'on' ? 'var(--font-mono)' : undefined }}>{sub}</div>}
          {vpn.changedBy && vpn.changedAt && (
            <div style={{ fontSize: 'var(--text-2xs)', color: 'var(--text-muted)', marginTop: 6 }}>
              {t('Lo cambió {who} {when}', { who: vpn.changedBy, when: whenText(vpn.changedAt) })}
            </div>
          )}
        </div>
      </div>
      {(vpn.phase === 'error' || (vpn.phase === 'on' && managed)) && (
        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
          {vpn.phase === 'error' && <button type="button" style={SMALL_BTN} onClick={onRetry} disabled={busy}>{t('Reintentar')}</button>}
          {managed && (
            <button type="button" style={SMALL_BTN} onClick={onRotate} disabled={busy}>
              <Icon name="refresh" size={13} /> {t('Otro servidor')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function VpnPanel({ ctl, onClose }) {
  const { vpn } = ctl;
  const countries = useVpnCountries(true);
  const [showAll, setShowAll] = useState(false);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const run = async (fn) => {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError((e && e.data && e.data.error) || t('No se ha podido cambiar la VPN.')); }
    setBusy(false);
  };

  const featured = countries?.featured || [];
  const filtered = useMemo(() => {
    const all = countries?.all || [];
    const f = fold(q.trim());
    return f ? all.filter((c) => [c.label, c.name, placeName(c)].some((s) => fold(s).includes(f))) : all;
  }, [countries, q]);

  if (!vpn) return null;
  // Nada que elegir: un proxy ajeno, un servidor propio, o gluetun sin su lista de servidores.
  const noChoice = vpn.managed === false || (countries && countries.all.length === 0);
  const places = PLACES[countries?.axis] || PLACES.countries;
  const isOn = (c) => vpn.mode === 'vpn' && vpn.country?.name === c.name;
  const connecting = vpn.mode === 'vpn' && vpn.phase === 'connecting';
  const countryRow = (c) => (
    <Row
      key={c.name}
      selected={isOn(c)}
      busy={isOn(c) && connecting}
      lead={<CountryCode code={c.code} />}
      title={placeName(c)}
      onClick={() => run(() => ctl.setCountry(c.name))}
    />
  );

  return (
    <div style={PANEL}>
      <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span style={{ fontSize: 'var(--text-md)', fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)' }}>{t('Conexión de Kage')}</span>
        {onClose && <IconButton icon="x" variant="ghost" size="sm" label={t('Cerrar')} onClick={onClose} />}
      </header>
      <p style={HINT}>{t('Por dónde sale Kage a buscar los canales. Cambia para todos: quien esté viendo algo se recargará solo.')}</p>

      <StatusCard vpn={vpn} busy={busy} onRotate={() => run(ctl.rotate)} onRetry={() => run(ctl.activate)} />

      {error && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 'var(--text-xs)', color: 'var(--danger-text)' }}>
          <Icon name="alert" size={14} /> {error}
        </div>
      )}

      <div role="radiogroup" aria-label={t('Conexión de Kage')} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <Row
          selected={vpn.mode !== 'vpn'}
          lead={<span style={{ ...CODE, padding: '2px 3px' }}><Icon name="home" size={11} strokeWidth={2.4} /></span>}
          title={t('Directo')}
          sub={t('Sin VPN · la conexión de casa')}
          onClick={() => run(ctl.setDirect)}
        />
        {noChoice ? (
          <Row
            selected={vpn.mode === 'vpn'}
            busy={connecting}
            lead={<span style={{ ...CODE, padding: '2px 3px' }}><Icon name="shield" size={11} strokeWidth={2.4} /></span>}
            title="VPN"
            sub={t('Kage sale por tu VPN')}
            onClick={() => run(ctl.activate)}
          />
        ) : (
          <>
            <div style={SECTION}>{places.many}</div>
            {!countries && <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)', padding: '6px 10px' }}>{t('Cargando países…')}</div>}
            {featured.map(countryRow)}
            {countries && (
              <button type="button" style={MORE} onClick={() => setShowAll((v) => !v)} aria-expanded={showAll}>
                <Icon name="chevron-down" size={15} style={{ transform: showAll ? 'rotate(180deg)' : 'none', transition: 'transform var(--duration-fast) var(--ease-standard)' }} />
                {places.all} ({countries.all.length})
              </button>
            )}
            {showAll && (
              <>
                <div style={{ padding: '4px 2px 6px' }}>
                  <SearchInput value={q} onChange={(e) => setQ(e.target.value)} onClear={() => setQ('')} placeholder={places.search} style={{ height: 38 }} />
                </div>
                {filtered.map(countryRow)}
                {filtered.length === 0 && <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)', padding: '6px 10px' }}>{places.none}</div>}
              </>
            )}
          </>
        )}
      </div>
      <style>{SPIN_KEYFRAMES}</style>
    </div>
  );
}

// Escritorio: la píldora de la navbar + el popover anclado debajo.
export function VpnNavButton({ ctl }) {
  const { vpn } = ctl;
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey); };
  }, [open]);

  if (!vpn) return null;
  const on = vpn.mode === 'vpn' && vpn.phase === 'on';
  const err = vpn.mode === 'vpn' && vpn.phase === 'error';
  const connecting = vpn.mode === 'vpn' && vpn.phase === 'connecting';
  return (
    <div ref={wrapRef} style={{ position: 'relative' }}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title={t('Conexión de Kage: Directo o VPN')}
        style={pill(on, err)}
      >
        <Icon name={connecting ? 'loader' : err ? 'alert' : 'shield'} size={15} className={connecting ? 'kage-spin' : undefined} />
        {vpnShortLabel(vpn)}
        <Icon name="chevron-down" size={14} style={{ opacity: 0.7 }} />
      </button>
      {open && (
        <div style={POPOVER}>
          <VpnPanel ctl={ctl} />
        </div>
      )}
      <style>{SPIN_KEYFRAMES}</style>
    </div>
  );
}

// Móvil: la píldora de la barra de arriba. Más corta que la de escritorio (sin flecha, el país se
// recorta si no cabe) y dice «VPN» en vez de «Directo»: suelto en la barra de una app de tele,
// «Directo» se lee como «en directo». Dentro del panel sí se llama Directo.
export function VpnMobileButton({ ctl, onOpen }) {
  const { vpn } = ctl;
  if (!vpn) return null;
  const on = vpn.mode === 'vpn' && vpn.phase === 'on';
  const err = vpn.mode === 'vpn' && vpn.phase === 'error';
  const connecting = vpn.mode === 'vpn' && vpn.phase === 'connecting';
  const label = connecting ? t('Conectando…') : on ? `VPN · ${placeName(vpn.country) || t('activa')}` : 'VPN';
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`${t('Conexión de Kage')}: ${vpnShortLabel(vpn)}`}
      style={{ ...pill(on, err), height: 36, padding: '0 12px 0 10px', gap: 6, fontSize: 'var(--text-xs)', minWidth: 0, maxWidth: 'min(160px, 40vw)' }}
    >
      <Icon name={connecting ? 'loader' : err ? 'alert' : 'shield'} size={15} className={connecting ? 'kage-spin' : undefined} style={{ flexShrink: 0 }} />
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</span>
      <style>{SPIN_KEYFRAMES}</style>
    </button>
  );
}

// Móvil: hoja desde abajo con el mismo panel. Atrás (gesto o botón del sistema) la cierra.
export function VpnSheet({ ctl, onClose }) {
  return (
    <BottomSheet name="vpn" onClose={onClose}>
      {(close) => <VpnPanel ctl={ctl} onClose={close} />}
    </BottomSheet>
  );
}

// ---- styles ----
const PANEL = { display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' };
const HINT = { margin: 0, fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', lineHeight: 'var(--leading-snug, 1.4)' };
const CARD = { border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-md)', background: 'var(--surface-2)', padding: '12px 13px' };
const SECTION = { fontFamily: 'var(--font-mono)', fontSize: 10, fontWeight: 600, color: 'var(--text-muted)', letterSpacing: '.06em', textTransform: 'uppercase', padding: '12px 10px 4px' };
const CODE = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', minWidth: 22,
  fontFamily: 'var(--font-mono)', fontSize: 10, fontWeight: 700, lineHeight: 1,
  padding: '3px 4px', borderRadius: 4, letterSpacing: '.02em',
  background: 'var(--surface-3)', color: 'var(--text-secondary)', flex: '0 0 auto',
};
const MORE = {
  display: 'flex', alignItems: 'center', gap: 7, padding: '10px 10px', marginTop: 2,
  border: 'none', background: 'transparent', cursor: 'pointer', borderRadius: 'var(--radius-md)',
  fontSize: 'var(--text-xs)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-secondary)',
};
const SMALL_BTN = {
  display: 'inline-flex', alignItems: 'center', gap: 6, height: 30, padding: '0 12px',
  borderRadius: 'var(--radius-pill)', cursor: 'pointer', background: 'var(--surface-1)',
  border: '1px solid var(--border-default)', color: 'var(--text-primary)',
  fontSize: 'var(--text-xs)', fontWeight: 'var(--weight-semibold)',
};
const POPOVER = {
  position: 'absolute', top: 'calc(100% + 10px)', right: 0, zIndex: 60, width: 360,
  maxHeight: 'min(70vh, 640px)', overflowY: 'auto', padding: 'var(--space-5)',
  background: 'var(--surface-1)', border: '1px solid var(--border-default)',
  borderRadius: 'var(--radius-lg)', boxShadow: 'var(--shadow-lg)',
};
const SPIN_KEYFRAMES = `@keyframes kage-spin { to { transform: rotate(360deg); } } .kage-spin { animation: kage-spin 0.8s linear infinite; }`;

function row(selected) {
  return {
    display: 'flex', alignItems: 'center', gap: 11, width: '100%', padding: '9px 10px',
    border: 'none', borderRadius: 'var(--radius-md)', cursor: 'pointer',
    background: selected ? 'var(--accent-subtle)' : 'transparent',
    WebkitTapHighlightColor: 'transparent',
  };
}
function pill(on, err) {
  return {
    display: 'inline-flex', alignItems: 'center', gap: 7, height: 34, padding: '0 12px 0 11px',
    borderRadius: 'var(--radius-pill)', cursor: 'pointer', whiteSpace: 'nowrap',
    fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-semibold)',
    background: on ? 'var(--accent-subtle)' : 'var(--surface-1)',
    color: on ? 'var(--text-accent)' : err ? 'var(--danger-text)' : 'var(--text-secondary)',
    border: `1px solid ${on ? 'color-mix(in srgb, var(--accent) 45%, transparent)' : 'var(--border-default)'}`,
  };
}
