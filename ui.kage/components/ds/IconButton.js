'use client';
import React from 'react';
import { Icon } from './Icon';

/**
 * Square icon-only button. For back, more, fullscreen, close, favourite, etc.
 * Variants: solid (elevated surface), ghost (transparent), glass (frosted, for player chrome).
 * Ported from the Kage Design System (components/core/IconButton.jsx).
 */
export function IconButton({
  icon,
  variant = 'ghost',
  size = 'md',
  label,
  active = false,
  disabled = false,
  style = {},
  ...rest
}) {
  const sizes = { sm: 32, md: 40, lg: 48 };
  const iconSizes = { sm: 16, md: 20, lg: 22 };
  const dim = sizes[size] || sizes.md;

  const variants = {
    solid: { background: 'var(--surface-2)', color: 'var(--text-primary)', border: '1px solid var(--border-default)' },
    ghost: { background: 'transparent', color: 'var(--text-secondary)', border: '1px solid transparent' },
    glass: { background: 'rgba(13,10,11,0.55)', color: 'var(--text-primary)', border: '1px solid rgba(243,239,245,0.12)', backdropFilter: 'var(--blur-sm)', WebkitBackdropFilter: 'var(--blur-sm)' },
  };

  const base = {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: dim,
    height: dim,
    borderRadius: 'var(--radius-md)',
    cursor: disabled ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.4 : 1,
    transition: 'background var(--duration-fast) var(--ease-standard), color var(--duration-fast) var(--ease-standard), transform var(--duration-fast) var(--ease-standard)',
    WebkitTapHighlightColor: 'transparent',
    flexShrink: 0,
  };

  const activeStyle = active
    ? { color: 'var(--accent)', background: 'var(--accent-subtle)' }
    : {};

  const onEnter = (e) => { if (!disabled && !active) { e.currentTarget.style.background = variant === 'glass' ? 'rgba(13,10,11,0.72)' : 'var(--surface-3)'; e.currentTarget.style.color = 'var(--text-primary)'; } };
  const onLeave = (e) => { if (!disabled) Object.assign(e.currentTarget.style, variants[variant], activeStyle, { transform: 'none' }); };
  const onDown  = (e) => { if (!disabled) e.currentTarget.style.transform = 'scale(0.92)'; };
  const onUp    = (e) => { if (!disabled) e.currentTarget.style.transform = 'none'; };

  return (
    <button
      aria-label={label}
      title={label}
      disabled={disabled}
      style={{ ...base, ...variants[variant], ...activeStyle, ...style }}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      onMouseDown={onDown}
      onMouseUp={onUp}
      {...rest}
    >
      <Icon name={icon} size={iconSizes[size] || 20} />
    </button>
  );
}
