'use client';

// The pieces every block of Ajustes is made of.

import { useState } from 'react';
import { Button, Icon } from '@/components/ds';
import { t } from '@/lib/i18n';

// One action at a time: { busy, error, done } around an async call.
export function useAction() {
  const [state, setState] = useState({ busy: false, error: null, done: false });
  const run = async (fn) => {
    setState({ busy: true, error: null, done: false });
    try {
      await fn();
      setState({ busy: false, error: null, done: true });
      return true;
    } catch (e) {
      setState({ busy: false, error: e.status ? e.message : t('Kage no responde. Prueba otra vez.'), done: false });
      return false;
    }
  };
  return { ...state, run };
}

export function Section({ icon, title, text, children }) {
  return (
    <section style={{ marginBottom: 'var(--space-6)', padding: 'var(--space-5)', background: 'var(--surface-1)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-lg)' }}>
      <h2 style={{ display: 'flex', alignItems: 'center', gap: 9, margin: 0, fontSize: 'var(--text-md)', fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)' }}>
        <Icon name={icon} size={18} style={{ color: 'var(--text-accent)' }} />{title}
      </h2>
      {text && <p style={{ ...SMALL, fontSize: 'var(--text-sm)', color: 'var(--text-secondary)', margin: '6px 0 0' }}>{text}</p>}
      <div style={{ marginTop: 'var(--space-3)' }}>{children}</div>
    </section>
  );
}

export function Actions({ busy, disabled = false, onCancel, extra, children }) {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)' }}>
      <Button type="submit" size="sm" disabled={busy || disabled}>{busy ? t('Guardando…') : children}</Button>
      <Button type="button" variant="ghost" size="sm" onClick={onCancel}>{t('Cancelar')}</Button>
      {extra && <><div style={{ flex: 1 }} />{extra}</>}
    </div>
  );
}

export function Note({ error = false, children }) {
  return <p role={error ? 'alert' : undefined} style={{ ...SMALL, margin: 'var(--space-3) 0 0', color: error ? 'var(--danger-text)' : 'var(--text-muted)' }}>{children}</p>;
}

export const Locked = ({ env }) => (
  <p style={{ ...SMALL, display: 'flex', alignItems: 'center', gap: 6, margin: 'var(--space-2) 0 0' }}>
    <Icon name="lock" size={13} />{t('Fijado en el servidor ({env}).', { env })}
  </p>
);

export function Check({ checked, onChange, children }) {
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, fontSize: 'var(--text-sm)', color: 'var(--text-primary)', cursor: 'pointer' }}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} style={{ width: 18, height: 18, flexShrink: 0, accentColor: 'var(--accent)' }} />
      {children}
    </label>
  );
}

export const ROW = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 'var(--space-3)', padding: 'var(--space-3) 0' };
export const FORM = { display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', marginTop: 'var(--space-2)' };
export const PANEL = { ...FORM, padding: 'var(--space-4)', background: 'var(--surface-2)', borderRadius: 'var(--radius-md)' };
export const STRONG = { fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-primary)' };
export const SMALL = { fontSize: 'var(--text-xs)', color: 'var(--text-muted)', lineHeight: 1.5 };
