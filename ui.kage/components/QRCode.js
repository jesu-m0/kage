'use client';

// Inline-SVG QR code over the vendored generator in lib/qr.js. SVG (not canvas):
// SSR-safe, crisp at TV-viewing distance, no paint cycle. Always dark-on-white —
// a QR must keep its own contrast in dark mode, so no theme tokens here.

import { useMemo } from 'react';
import qrcode from '@/lib/qr';
import { t } from '@/lib/i18n';

const QUIET = 4; // quiet-zone modules around the symbol, per the QR spec

export default function QRCode({ value, size = 220, style }) {
  const { total, path } = useMemo(() => {
    const qr = qrcode(0, 'M'); // typeNumber 0 = auto-fit, error correction M
    qr.addData(String(value));
    qr.make();
    const count = qr.getModuleCount();
    let d = '';
    for (let row = 0; row < count; row += 1) {
      for (let col = 0; col < count; col += 1) {
        if (qr.isDark(row, col)) d += `M${col + QUIET} ${row + QUIET}h1v1h-1z`;
      }
    }
    return { total: count + QUIET * 2, path: d };
  }, [value]);

  return (
    <svg
      viewBox={`0 0 ${total} ${total}`}
      width={size}
      height={size}
      role="img"
      aria-label={t('Código QR')}
      shapeRendering="crispEdges"
      style={{ borderRadius: 'var(--radius-md)', ...style }}
    >
      <rect width={total} height={total} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
