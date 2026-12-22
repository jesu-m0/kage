'use client';
import React from 'react';
import { t } from '@/lib/i18n';

/**
 * Tiny flag for a source's optional language (ISO-639-1 code). Simple stripe flags for the
 * common cases; anything else (or an unknown code) falls back to a mono 2-letter chip — never
 * an emoji (off-brand). `title` gives the language's name as a tooltip.
 * Ported from the Kage Design System (components/media/LanguageFlag.jsx).
 */
export const LANG_NAMES = {
  es: t('Español'), en: t('Inglés'), fr: t('Francés'), pt: t('Portugués'), it: t('Italiano'),
  de: t('Alemán'), ar: t('Árabe'), ca: t('Catalán'), gl: t('Gallego'), eu: t('Euskera'),
};

// width 16, height 12, rounded — drawn as plain rects so they stay crisp at small sizes.
const FLAGS = {
  es: (<><rect width="16" height="12" fill="#C60B1E" /><rect y="3" width="16" height="6" fill="#FFC400" /></>),
  fr: (<><rect width="16" height="12" fill="#fff" /><rect width="5.33" height="12" fill="#0055A4" /><rect x="10.67" width="5.33" height="12" fill="#EF4135" /></>),
  it: (<><rect width="16" height="12" fill="#fff" /><rect width="5.33" height="12" fill="#009246" /><rect x="10.67" width="5.33" height="12" fill="#CE2B37" /></>),
  de: (<><rect width="16" height="4" fill="#000" /><rect y="4" width="16" height="4" fill="#DD0000" /><rect y="8" width="16" height="4" fill="#FFCE00" /></>),
  pt: (<><rect width="16" height="12" fill="#DA291C" /><rect width="6.4" height="12" fill="#046A38" /></>),
  ca: (<><rect width="16" height="12" fill="#FCDD09" /><rect y="2" width="16" height="1.5" fill="#DA121A" /><rect y="5" width="16" height="1.5" fill="#DA121A" /><rect y="8" width="16" height="1.5" fill="#DA121A" /></>),
};

export function LanguageFlag({ code, style = {}, ...rest }) {
  const c = String(code || '').toLowerCase();
  if (!c) return null;
  const title = LANG_NAMES[c] || c.toUpperCase();
  const flag = FLAGS[c];

  if (flag) {
    return (
      <svg width="16" height="12" viewBox="0 0 16 12" role="img" aria-label={title}
        style={{ borderRadius: 3, flex: '0 0 auto', boxShadow: 'inset 0 0 0 1px rgba(0,0,0,.15)', ...style }} {...rest}>
        <title>{title}</title>
        {flag}
      </svg>
    );
  }

  // Fallback: a small mono code chip (e.g. "EN", "AR").
  return (
    <span
      title={title}
      style={{
        fontFamily: 'var(--font-mono)', fontSize: 9, fontWeight: 700, lineHeight: 1,
        padding: '2px 4px', borderRadius: 3, letterSpacing: '.02em',
        background: 'var(--surface-3)', color: 'var(--text-secondary)', flex: '0 0 auto', ...style,
      }}
      {...rest}
    >
      {c.toUpperCase()}
    </span>
  );
}
