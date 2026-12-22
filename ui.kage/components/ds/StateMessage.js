'use client';
import React from 'react';
import { Icon } from './Icon';
import { Button } from './Button';
import { t } from '@/lib/i18n';

/**
 * Centered message for an empty or errored region. `tone="error"` tints the
 * icon red (e.g. "stream no disponible"); `tone="muted"` is for empty states.
 * Ported from the Kage Design System (components/feedback/StateMessage.jsx).
 */
export function StateMessage({
  icon = 'inbox',
  title,
  message,
  tone = 'muted',
  actionLabel,
  onAction,
  secondaryLabel,
  onSecondary,
  style = {},
}) {
  const ring = tone === 'error'
    ? { color: 'var(--danger-text)', bg: 'var(--danger-subtle)', border: 'color-mix(in srgb, var(--danger) 32%, transparent)' }
    : { color: 'var(--text-secondary)', bg: 'var(--surface-2)', border: 'var(--border-subtle)' };

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        textAlign: 'center',
        gap: 16,
        padding: '48px 24px',
        maxWidth: 380,
        marginInline: 'auto',
        ...style,
      }}
    >
      <span style={{
        display: 'grid', placeItems: 'center', width: 64, height: 64,
        borderRadius: 'var(--radius-xl)', color: ring.color,
        background: ring.bg, border: `1px solid ${ring.border}`,
      }}>
        <Icon name={icon} size={28} />
      </span>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
        <h3 style={{ fontSize: 'var(--text-lg)', fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)' }}>{title}</h3>
        {message && <p style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)', lineHeight: 'var(--leading-normal)' }}>{message}</p>}
      </div>
      {(actionLabel || secondaryLabel) && (
        <div style={{ display: 'flex', gap: 10, marginTop: 4 }}>
          {secondaryLabel && <Button variant="ghost" onClick={onSecondary}>{secondaryLabel}</Button>}
          {actionLabel && (
            <Button variant={tone === 'error' ? 'primary' : 'secondary'} icon={tone === 'error' ? 'refresh' : undefined} onClick={onAction}>
              {actionLabel}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** Error specialization — red tone, alert icon, retry-first defaults. */
export function ErrorState({ title = t('Canal no disponible'), message = t('No hemos podido conectar con este canal. Puede que la fuente esté caída o el enlace haya caducado.'), actionLabel = t('Reintentar'),...rest }) {
  return <StateMessage icon="alert" tone="error" title={title} message={message} actionLabel={actionLabel} {...rest} />;
}

/** Empty specialization — muted tone. */
export function EmptyState({ icon = 'inbox', title = t('Nada por aquí todavía'),message, actionLabel, ...rest }) {
  return <StateMessage icon={icon} tone="muted" title={title} message={message} actionLabel={actionLabel} {...rest} />;
}
