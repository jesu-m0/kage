'use client';
import React from 'react';
import { Icon } from './Icon';

/** The 3-petal rose mark, drawn inline so it inherits color. */
export function RoseMark({ size = 24, color = 'var(--accent)' }) {
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" fill="none"
      stroke={color} strokeWidth="5" strokeLinejoin="round" strokeLinecap="round" style={{ display: 'block', flexShrink: 0 }}>
      <path d="M50 50 Q30 14 50 8 Q70 14 50 50" transform="rotate(0 50 50)" />
      <path d="M50 50 Q30 14 50 8 Q70 14 50 50" transform="rotate(120 50 50)" />
      <path d="M50 50 Q30 14 50 8 Q70 14 50 50" transform="rotate(240 50 50)" />
    </svg>
  );
}

/**
 * Top application bar. Frosted, sticky. Brand lockup on the left, optional
 * nav items, and a trailing slot (search, avatar, actions).
 * Ported from the Kage Design System (components/navigation/NavBar.jsx).
 */
export function NavBar({ brand = 'kage', items = [], activeItem, onSelectItem, trailing, status, style = {} }) {
  return (
    <header
      className="kage-navbar"
      style={{
        position: 'sticky',
        top: 0,
        zIndex: 50,
        display: 'flex',
        alignItems: 'center',
        gap: 24,
        // Instalada en iOS la app se pinta bajo el reloj: la barra crece por arriba lo que mida
        // esa franja (0 en un navegador normal) y su contenido queda debajo.
        height: 'calc(var(--navbar-h) + env(safe-area-inset-top, 0px))',
        padding: 'env(safe-area-inset-top, 0px) var(--gutter-mobile) 0',
        background: 'color-mix(in srgb, var(--bg-app) 78%, transparent)',
        backdropFilter: 'var(--blur-md)',
        WebkitBackdropFilter: 'var(--blur-md)',
        borderBottom: '1px solid var(--border-subtle)',
        ...style,
      }}
    >
      {/* Brand */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
        <RoseMark size={26} />
        <span style={{ fontSize: 'var(--text-lg)', fontWeight: 'var(--weight-bold)', letterSpacing: 'var(--tracking-tight)', color: 'var(--text-primary)' }}>
          {brand}
        </span>
        {status}
      </div>

      {/* Nav items. The `navbar-nav` class lets the app hide these on mobile
          (where a bottom TabBar takes over) — see ui.kage globals.css. */}
      {items.length > 0 && (
        <nav className="navbar-nav" style={{ display: 'flex', alignItems: 'center', gap: 4, marginLeft: 8 }}>
          {items.map((it) => {
            const on = it.id === activeItem;
            return (
              <button
                key={it.id}
                onClick={() => onSelectItem && onSelectItem(it.id)}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 8,
                  height: 38, padding: '0 14px', border: 'none',
                  borderRadius: 'var(--radius-pill)', cursor: 'pointer',
                  background: on ? 'var(--accent-subtle)' : 'transparent',
                  color: on ? 'var(--text-accent)' : 'var(--text-secondary)',
                  fontFamily: 'var(--font-sans)', fontSize: 'var(--text-sm)',
                  fontWeight: 'var(--weight-medium)',
                  transition: 'background var(--duration-fast) var(--ease-standard), color var(--duration-fast) var(--ease-standard)',
                }}
              >
                {it.icon && <Icon name={it.icon} size={17} />}
                {it.label}
              </button>
            );
          })}
        </nav>
      )}

      <div style={{ flex: 1 }} />
      {trailing && <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>{trailing}</div>}
    </header>
  );
}
