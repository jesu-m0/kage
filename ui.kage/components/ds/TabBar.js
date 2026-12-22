'use client';
import React from 'react';
import { Icon } from './Icon';

/**
 * Mobile bottom tab bar. Frosted, fixed to the bottom. Active tab is green.
 * Items: { id, label, icon, dot? }. `dot` puts a small green dot on the icon — a status on a
 * place (Kage's Mando tab while a TV is linked) — without painting the tab as the active one:
 * only one tab is ever green.
 * Ported from the Kage Design System (components/navigation/TabBar.jsx).
 */
export function TabBar({ items = [], activeItem, onSelectItem, style = {} }) {
  return (
    <nav
      style={{
        display: 'flex',
        alignItems: 'stretch',
        // La franja de la barra de inicio va SUMADA a la altura: restada (border-box) dejaba
        // 30 px para iconos y textos en un iPhone con la app instalada.
        height: 'calc(var(--tabbar-h) + env(safe-area-inset-bottom, 0px))',
        paddingBottom: 'env(safe-area-inset-bottom, 0px)',
        background: 'color-mix(in srgb, var(--bg-app) 82%, transparent)',
        backdropFilter: 'var(--blur-md)',
        WebkitBackdropFilter: 'var(--blur-md)',
        borderTop: '1px solid var(--border-subtle)',
        ...style,
      }}
    >
      {items.map((it) => {
        const on = it.id === activeItem;
        return (
          <button
            key={it.id}
            onClick={() => onSelectItem && onSelectItem(it.id)}
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 4,
              border: 'none',
              background: 'transparent',
              cursor: 'pointer',
              color: on ? 'var(--text-accent)' : 'var(--text-muted)',
              transition: 'color var(--duration-fast) var(--ease-standard)',
              WebkitTapHighlightColor: 'transparent',
            }}
          >
            <span style={{ position: 'relative', display: 'inline-flex' }}>
              <Icon name={it.icon} size={22} strokeWidth={on ? 2.4 : 2} />
              {it.dot && (
                <span style={{
                  position: 'absolute', top: -2, right: -4, width: 9, height: 9, borderRadius: '50%',
                  background: 'var(--accent)', boxShadow: '0 0 0 2px var(--bg-app)',
                }} />
              )}
            </span>
            <span style={{ fontSize: 'var(--text-2xs)', fontWeight: on ? 'var(--weight-semibold)' : 'var(--weight-medium)', letterSpacing: 'var(--tracking-wide)' }}>
              {it.label}
            </span>
          </button>
        );
      })}
    </nav>
  );
}
