'use client';
import React from 'react';
import { Icon } from './Icon';

/**
 * Primary action button for Kage. Pill-ish rounded, green accent.
 * Variants: primary (green), secondary (elevated surface), ghost (text), danger.
 * Ported from the Kage Design System (components/core/Button.jsx).
 */
export function Button({
  children,
  variant = 'primary',
  size = 'md',
  icon,
  iconRight,
  full = false,
  disabled = false,
  style = {},
  ...rest
}) {
  const sizes = {
    sm: { height: 36, padding: '0 14px', font: 'var(--text-sm)', gap: 7, icon: 16 },
    md: { height: 44, padding: '0 20px', font: 'var(--text-base)', gap: 8, icon: 18 },
    lg: { height: 52, padding: '0 26px', font: 'var(--text-md)', gap: 10, icon: 20 },
  };
  const s = sizes[size] || sizes.md;

  const base = {
    display: full ? 'flex' : 'inline-flex',
    width: full ? '100%' : undefined,
    alignItems: 'center',
    justifyContent: 'center',
    gap: s.gap,
    height: s.height,
    padding: s.padding,
    fontFamily: 'var(--font-sans)',
    fontSize: s.font,
    fontWeight: 'var(--weight-semibold)',
    letterSpacing: 'var(--tracking-tight)',
    border: '1px solid transparent',
    borderRadius: 'var(--radius-md)',
    cursor: disabled ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.45 : 1,
    transition: 'background var(--duration-fast) var(--ease-standard), border-color var(--duration-fast) var(--ease-standard), transform var(--duration-fast) var(--ease-standard)',
    whiteSpace: 'nowrap',
    WebkitTapHighlightColor: 'transparent',
  };

  const variants = {
    primary:   { background: 'var(--accent)', color: 'var(--on-accent)' },
    secondary: { background: 'var(--surface-2)', color: 'var(--text-primary)', borderColor: 'var(--border-default)' },
    ghost:     { background: 'transparent', color: 'var(--text-secondary)' },
    danger:    { background: 'var(--danger-subtle)', color: 'var(--danger-text)', borderColor: 'color-mix(in srgb, var(--danger) 40%, transparent)' },
  };

  const hover = {
    primary:   { background: 'var(--accent-hover)' },
    secondary: { background: 'var(--surface-3)', borderColor: 'var(--border-strong)' },
    ghost:     { background: 'var(--surface-2)', color: 'var(--text-primary)' },
    danger:    { background: 'color-mix(in srgb, var(--danger) 22%, var(--danger-subtle))' },
  };
  const press = {
    primary:   { background: 'var(--accent-pressed)' },
    secondary: { background: 'var(--surface-2)' },
    ghost:     { background: 'var(--surface-3)' },
    danger:    { background: 'var(--danger-subtle)' },
  };

  const onEnter = (e) => { if (!disabled) Object.assign(e.currentTarget.style, hover[variant]); };
  const onLeave = (e) => { if (!disabled) Object.assign(e.currentTarget.style, variants[variant], { transform: 'none' }); };
  const onDown  = (e) => { if (!disabled) Object.assign(e.currentTarget.style, press[variant], { transform: 'scale(0.97)' }); };
  const onUp    = (e) => { if (!disabled) Object.assign(e.currentTarget.style, hover[variant], { transform: 'none' }); };

  return (
    <button
      style={{ ...base, ...variants[variant], ...style }}
      disabled={disabled}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      onMouseDown={onDown}
      onMouseUp={onUp}
      {...rest}
    >
      {icon && <Icon name={icon} size={s.icon} />}
      {children}
      {iconRight && <Icon name={iconRight} size={s.icon} />}
    </button>
  );
}
