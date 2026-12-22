'use client';
import React from 'react';

/**
 * Small status / metadata badge. Default neutral; `live` is the green
 * "EN DIRECTO" pill with a pulsing dot.
 * Ported from the Kage Design System (components/core/Badge.jsx).
 */
export function Badge({ children, variant = 'neutral', dot = false, style = {}, ...rest }) {
  const variants = {
    neutral: { background: 'var(--surface-3)', color: 'var(--text-secondary)', border: '1px solid var(--border-subtle)' },
    live:    { background: 'var(--accent)', color: 'var(--on-accent)', border: '1px solid transparent' },
    outline: { background: 'transparent', color: 'var(--text-accent)', border: '1px solid color-mix(in srgb, var(--accent) 45%, transparent)' },
    danger:  { background: 'var(--danger-subtle)', color: 'var(--danger-text)', border: '1px solid color-mix(in srgb, var(--danger) 35%, transparent)' },
  };

  const showDot = dot || variant === 'live';

  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        height: 22,
        padding: showDot ? '0 10px 0 8px' : '0 10px',
        borderRadius: 'var(--radius-pill)',
        fontFamily: 'var(--font-sans)',
        fontSize: 'var(--text-2xs)',
        fontWeight: 'var(--weight-bold)',
        letterSpacing: 'var(--tracking-wider)',
        textTransform: 'uppercase',
        lineHeight: 1,
        whiteSpace: 'nowrap',
        ...variants[variant],
        ...style,
      }}
      {...rest}
    >
      {showDot && (
        <span
          style={{
            width: 6,
            height: 6,
            borderRadius: '50%',
            background: variant === 'live' ? 'var(--on-accent)' : 'currentColor',
            animation: variant === 'live' ? 'kage-pulse 1.6s var(--ease-standard) infinite' : 'none',
          }}
        />
      )}
      {children}
      <style>{`@keyframes kage-pulse { 0%,100% { opacity: 1; } 50% { opacity: 0.35; } }`}</style>
    </span>
  );
}
