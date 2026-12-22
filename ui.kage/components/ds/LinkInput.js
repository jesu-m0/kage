'use client';
import React from 'react';
import { Icon } from './Icon';
import { Button } from './Button';
import { t } from '@/lib/i18n';

/**
 * Ad-hoc link / ID entry. Monospace field for pasting an IPTV URL or
 * Acestream ID, with a primary play action. Detects type for the hint.
 * Ported from the Kage Design System (components/forms/LinkInput.jsx).
 */
export function LinkInput({
  value = '',
  onChange,
  onSubmit,
  placeholder = t('https://… o ID Acestream'),
  buttonLabel = t('Reproducir'),
  disabled = false,
  autoFocus = false,
  style = {},
}) {
  const [focused, setFocused] = React.useState(false);

  const detect = (v) => {
    const s = (v || '').trim();
    if (!s) return null;
    if (/^[0-9a-f]{40}$/i.test(s)) return { label: t('ID Acestream detectado'), ok: true };
    if (/^acestream:\/\//i.test(s)) return { label: t('Enlace Acestream'), ok: true };
    if (/^https?:\/\/.+/i.test(s)) return { label: t('Enlace IPTV (HTTP)'), ok: true };
    return { label: t('Pega una URL http(s), acestream:// o un ID de 40 caracteres'), ok: false };
  };
  const detected = detect(value);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, ...style }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          padding: '0 8px 0 14px',
          height: 52,
          background: 'var(--surface-1)',
          border: `1px solid ${focused ? 'var(--accent)' : 'var(--border-default)'}`,
          borderRadius: 'var(--radius-md)',
          boxShadow: focused ? '0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent)' : 'none',
          opacity: disabled ? 0.6 : 1,
          transition: 'border-color var(--duration-fast) var(--ease-standard), box-shadow var(--duration-fast) var(--ease-standard)',
        }}
      >
        <Icon name="link" size={18} style={{ color: 'var(--text-muted)' }} />
        <input
          value={value}
          onChange={onChange}
          placeholder={placeholder}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          // eslint-disable-next-line jsx-a11y/no-autofocus
          autoFocus={autoFocus}
          disabled={disabled}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={(e) => { if (e.key === 'Enter' && onSubmit) onSubmit(value); }}
          style={{
            flex: 1,
            minWidth: 0,
            background: 'transparent',
            border: 'none',
            outline: 'none',
            color: 'var(--text-primary)',
            fontFamily: 'var(--font-mono)',
            fontSize: 'var(--text-sm)',
          }}
        />
        <Button
          size="sm"
          icon="play"
          disabled={disabled}
          onClick={() => onSubmit && onSubmit(value)}
          style={{ flexShrink: 0 }}
        >
          {buttonLabel}
        </Button>
      </div>
      {detected && (
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 'var(--text-xs)',
            color: detected.ok ? 'var(--text-accent)' : 'var(--text-muted)',
          }}
        >
          {detected.ok && <Icon name="signal" size={13} />}
          {detected.label}
        </span>
      )}
    </div>
  );
}
