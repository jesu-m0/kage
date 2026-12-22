'use client';

// Guía (EPG) — the admin-only mapping combobox in the channel editor. The XMLTV feeds
// carry hundreds of channels, so a plain <select> is unusable: closed, it's a field
// showing the current mapping; open, it's a search box over the feed-channel list
// (GET /admin/epg/channels — name, icon and id per channel), accent-insensitive.
// Picking one maps this kage channel to that XMLTV id (rides the form as `epgId`);
// the field's × unmaps. A mapping whose id no longer appears in the feeds still
// renders (as the raw id) so it can be seen and cleared instead of silently lost.

import { useEffect, useMemo, useRef, useState } from 'react';
import useSWR from 'swr';
import { api } from '@/lib/api';
import { Icon } from '@/components/ds';
import { t, tp } from '@/lib/i18n';

const fetcher = (path) => api(path);
const LIST_MAX = 60; // render cap — the search narrows, nobody scrolls 800 rows

// Accent-insensitive fold ("la 1" finds "La 1", "antena" finds "Antena 3").
const fold = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

export default function EpgPicker({ value, onChange }) {
  const { data, error } = useSWR('/admin/epg/channels', fetcher);
  const channels = data?.channels || [];

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [hi, setHi] = useState(0); // keyboard-highlighted option
  const rootRef = useRef(null);
  const inputRef = useRef(null);

  const selected = useMemo(() => channels.find((c) => c.id === value) || null, [channels, value]);
  const filtered = useMemo(() => {
    const q = fold(query.trim());
    const list = q ? channels.filter((c) => fold(c.name).includes(q) || fold(c.id).includes(q)) : channels;
    return list.slice(0, LIST_MAX);
  }, [channels, query]);

  // Close on any press outside the combobox (capture — before the target handles it).
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('touchstart', onDown, true);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('touchstart', onDown, true);
    };
  }, [open]);

  const openList = () => { setQuery(''); setHi(0); setOpen(true); setTimeout(() => inputRef.current?.focus(), 0); };
  const pick = (id) => { onChange(id); setOpen(false); };

  const onKeyDown = (e) => {
    if (e.key === 'Escape') { setOpen(false); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(h + 1, filtered.length - 1)); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); return; }
    if (e.key === 'Enter') { e.preventDefault(); if (filtered[hi]) pick(filtered[hi].id); }
  };

  return (
    <div ref={rootRef} style={{ position: 'relative' }}>
      {/* Closed field: current mapping (or "Sin programación") + clear × + chevron. */}
      <button type="button" onClick={() => (open ? setOpen(false) : openList())} style={FIELD} aria-expanded={open} aria-haspopup="listbox">
        {value ? (
          <>
            {selected?.icon && <ChannelIcon src={selected.icon} />}
            <span style={{ flex: 1, minWidth: 0, textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text-primary)' }}>
              {selected ? selected.name : value}
            </span>
            {!selected && data && <span style={GONE}>{t('ya no está en la guía')}</span>}
            <span
              role="button"
              aria-label={t('Quitar programación')}
              title={t('Quitar programación')}
              onClick={(e) => { e.stopPropagation(); onChange(''); setOpen(false); }}
              style={CLEAR}
            >
              <Icon name="x" size={14} />
            </span>
          </>
        ) : (
          <span style={{ flex: 1, textAlign: 'left', color: 'var(--text-muted)' }}>{t('Sin programación · elegir canal de la guía…')}</span>
        )}
        <Icon name="chevron-down" size={16} style={{ color: 'var(--text-muted)', flexShrink: 0, transform: open ? 'rotate(180deg)' : 'none', transition: 'transform var(--duration-fast) var(--ease-standard)' }} />
      </button>

      {open && (
        <div style={POP}>
          <div style={{ padding: 10, borderBottom: '1px solid var(--border-subtle)' }}>
            <div style={SEARCH_ROW}>
              <Icon name="search" size={15} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => { setQuery(e.target.value); setHi(0); }}
                onKeyDown={onKeyDown}
                placeholder={t('Buscar canal en la guía…')}
                style={SEARCH_IN}
              />
            </div>
          </div>

          <div role="listbox" style={{ maxHeight: 280, overflowY: 'auto', padding: 6 }}>
            {error && <div style={NOTE}>{t('No hemos podido cargar la lista de la guía.')}</div>}
            {!error && !data && <div style={NOTE}>{t('Cargando los canales de la guía…')}</div>}
            {data && channels.length === 0 && (
              <div style={NOTE}>{t('Aún no hay ninguna guía. Añádela en Ajustes; si acabas de hacerlo, prueba en un minuto.')}</div>
            )}
            {data && channels.length > 0 && filtered.length === 0 && (
              <div style={NOTE}>{t('Nada coincide con «{query}».', { query })}</div>
            )}
            {filtered.map((c, i) => (
              <button
                key={c.id}
                type="button"
                role="option"
                aria-selected={c.id === value}
                onClick={() => pick(c.id)}
                onMouseEnter={() => setHi(i)}
                style={{ ...OPT, background: i === hi ? 'var(--surface-2)' : 'transparent' }}
              >
                {c.icon ? <ChannelIcon src={c.icon} /> : <span style={ICON_HOLE}><Icon name="tv" size={13} /></span>}
                <span style={{ flex: 1, minWidth: 0, textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.name}</span>
                <span style={OPT_ID}>{c.id}</span>
                {c.id === value && <Icon name="check" size={15} style={{ color: 'var(--text-accent)', flexShrink: 0 }} />}
              </button>
            ))}
          </div>

          {data && channels.length > 0 && (
            <div style={FOOT}>
              {tp(data.status?.feeds?.length || 0, '{channels} canales en {n} guía', '{channels} canales en {n} guías', { channels: channels.length })}
              {filtered.length === LIST_MAX && ` · ${t('escribe para afinar')}`}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// Feed-channel logo. Broken/blocked urls just disappear (no broken-image glyph).
function ChannelIcon({ src }) {
  const [ok, setOk] = useState(true);
  if (!ok) return <span style={ICON_HOLE}><Icon name="tv" size={13} /></span>;
  return <img src={src} alt="" onError={() => setOk(false)} style={{ width: 22, height: 22, borderRadius: 5, objectFit: 'contain', background: 'var(--surface-3)', flexShrink: 0 }} />;
}

// ---- styles ----
const FIELD = {
  display: 'flex', alignItems: 'center', gap: 9, width: '100%', height: 46, padding: '0 13px 0 15px',
  boxSizing: 'border-box', background: 'var(--surface-1)', border: '1px solid var(--border-default)',
  borderRadius: 'var(--radius-md)', cursor: 'pointer',
  fontFamily: 'var(--font-sans)', fontSize: 'var(--text-base)', color: 'var(--text-primary)',
};
const GONE = { fontSize: 'var(--text-2xs)', color: '#E0A93B', whiteSpace: 'nowrap', flexShrink: 0 };
const CLEAR = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 26, height: 26, flexShrink: 0,
  borderRadius: '50%', background: 'var(--surface-3)', color: 'var(--text-secondary)', cursor: 'pointer',
};
const POP = {
  position: 'absolute', top: 'calc(100% + 6px)', left: 0, right: 0, zIndex: 40,
  background: 'var(--surface-1)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-lg)',
  boxShadow: 'var(--shadow-lg)', overflow: 'hidden',
};
const SEARCH_ROW = {
  display: 'flex', alignItems: 'center', gap: 9, height: 38, padding: '0 12px',
  background: 'var(--bg-app)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-md)',
};
const SEARCH_IN = {
  flex: 1, minWidth: 0, background: 'transparent', border: 'none', outline: 'none',
  color: 'var(--text-primary)', fontFamily: 'var(--font-sans)', fontSize: 'var(--text-sm)',
};
const OPT = {
  display: 'flex', alignItems: 'center', gap: 10, width: '100%', padding: '8px 10px',
  border: 'none', borderRadius: 'var(--radius-sm)', cursor: 'pointer', background: 'transparent',
  fontFamily: 'var(--font-sans)', fontSize: 'var(--text-sm)', color: 'var(--text-primary)',
};
const OPT_ID = { fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-muted)', flexShrink: 0, maxWidth: 130, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const ICON_HOLE = { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 22, height: 22, borderRadius: 5, background: 'var(--surface-3)', color: 'var(--text-muted)', flexShrink: 0 };
const NOTE = { padding: '14px 12px', fontSize: 'var(--text-sm)', color: 'var(--text-muted)' };
const FOOT = { padding: '8px 14px', borderTop: '1px solid var(--border-subtle)', fontSize: 'var(--text-2xs)', color: 'var(--text-muted)' };
