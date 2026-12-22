'use client';
import React from 'react';

/**
 * Small on/off switch. Used for opt-in toggles like "Failover automático".
 * Off = muted track + left knob; on = accent track + right knob.
 * Ported from the Kage Design System (components/forms/Toggle.jsx).
 */
export function Toggle({ checked = false, onChange, disabled = false, label, style = {}, ...rest }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => { if (!disabled && onChange) onChange(!checked); }}
      style={{
        position: 'relative',
        width: 42,
        height: 24,
        flex: '0 0 auto',
        padding: 0,
        borderRadius: 'var(--radius-pill)',
        border: `1px solid ${checked ? 'transparent' : 'var(--border-default)'}`,
        background: checked ? 'var(--accent)' : 'var(--surface-3)',
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.5 : 1,
        transition: 'background var(--duration-fast, .14s), border-color .14s',
        ...style,
      }}
      {...rest}
    >
      <span
        style={{
          position: 'absolute',
          top: 2,
          left: checked ? 20 : 2,
          width: 18,
          height: 18,
          borderRadius: '50%',
          background: checked ? 'var(--on-accent)' : 'var(--text-secondary)',
          transition: 'left .16s var(--ease-out, ease), background .16s',
        }}
      />
    </button>
  );
}
