'use client';

import { useId, useState } from 'react';

// A labelled one-line text field, for the login and Ajustes. 16px on purpose: with anything
// smaller iOS zooms the page in on focus.
export default function TextField({ label, hint, style, ...input }) {
  const id = useId();
  const [focused, setFocused] = useState(false);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, textAlign: 'left', minWidth: 0, ...style }}>
      {label && (
        <label htmlFor={id} style={{ fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-medium)', color: 'var(--text-secondary)' }}>
          {label}
        </label>
      )}
      <input
        id={id}
        aria-describedby={hint ? `${id}-hint` : undefined}
        {...input}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={{
          width: '100%', height: 44, padding: '0 14px', boxSizing: 'border-box',
          fontFamily: 'var(--font-sans)', fontSize: 16, color: 'var(--text-primary)',
          background: 'var(--surface-2)', borderRadius: 'var(--radius-md)', outline: 'none',
          border: `1px solid ${focused ? 'var(--accent)' : 'var(--border-default)'}`,
          opacity: input.disabled ? 0.6 : 1,
        }}
      />
      {hint && <span id={`${id}-hint`} style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)', lineHeight: 1.5 }}>{hint}</span>}
    </div>
  );
}
