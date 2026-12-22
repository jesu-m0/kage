'use client';
import React from 'react';
import { Icon } from './Icon';
import { t } from '@/lib/i18n';

/**
 * Search field for the catalog. Pill shaped, leading search glyph, optional
 * clear button. Controlled or uncontrolled.
 * Ported from the Kage Design System (components/forms/SearchInput.jsx).
 */
export function SearchInput({
  value,
  onChange,
  onClear,
  inputRef,
  placeholder = t('Buscar canales…'),
  style = {},
  ...rest
}) {
  const [focused, setFocused] = React.useState(false);
  const hasValue = value != null && value !== '';

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        height: 44,
        padding: '0 8px 0 16px',
        background: 'var(--surface-1)',
        border: `1px solid ${focused ? 'var(--accent)' : 'var(--border-default)'}`,
        borderRadius: 'var(--radius-pill)',
        boxShadow: focused ? '0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent)' : 'none',
        transition: 'border-color var(--duration-fast) var(--ease-standard), box-shadow var(--duration-fast) var(--ease-standard)',
        ...style,
      }}
    >
      <Icon name="search" size={18} style={{ color: focused ? 'var(--text-accent)' : 'var(--text-muted)' }} />
      <input
        ref={inputRef}
        value={value}
        onChange={onChange}
        placeholder={placeholder}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        {...rest}
        style={{
          flex: 1,
          minWidth: 0,
          background: 'transparent',
          border: 'none',
          outline: 'none',
          color: 'var(--text-primary)',
          fontFamily: 'var(--font-sans)',
          fontSize: 'var(--text-base)',
        }}
      />
      {hasValue && (
        <button
          type="button"
          aria-label={t('Limpiar búsqueda')}
          onClick={onClear}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 28,
            height: 28,
            border: 'none',
            background: 'var(--surface-3)',
            color: 'var(--text-secondary)',
            borderRadius: '50%',
            cursor: 'pointer',
            flexShrink: 0,
          }}
        >
          <Icon name="x" size={15} />
        </button>
      )}
    </div>
  );
}
