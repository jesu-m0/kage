'use client';
import React from 'react';

/**
 * Loading placeholder with a soft shimmer. Use `variant="card"` for a
 * channel-tile skeleton, or set width/height/radius for an arbitrary block.
 * Ported from the Kage Design System (components/feedback/Skeleton.jsx).
 */
export function Skeleton({ variant = 'block', width, height, radius, style = {} }) {
  const shimmer = {
    background: 'linear-gradient(100deg, var(--surface-2) 30%, var(--surface-3) 50%, var(--surface-2) 70%)',
    backgroundSize: '200% 100%',
    animation: 'kage-shimmer 1.4s linear infinite',
    borderRadius: radius || 'var(--radius-sm)',
  };

  const keyframes = <style>{`@keyframes kage-shimmer { 0% { background-position: 200% 0; } 100% { background-position: -200% 0; } } @media (prefers-reduced-motion: reduce) { .kage-skel { animation: none !important; } }`}</style>;

  if (variant === 'card') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, ...style }}>
        {keyframes}
        <div className="kage-skel" style={{ ...shimmer, aspectRatio: '16 / 9', width: '100%', borderRadius: 'var(--radius-lg)' }} />
        <div className="kage-skel" style={{ ...shimmer, height: 14, width: '70%', borderRadius: 'var(--radius-pill)' }} />
        <div className="kage-skel" style={{ ...shimmer, height: 11, width: '42%', borderRadius: 'var(--radius-pill)' }} />
      </div>
    );
  }

  if (variant === 'circle') {
    const d = width || height || 40;
    return <><div className="kage-skel" style={{ ...shimmer, width: d, height: d, borderRadius: '50%', ...style }} />{keyframes}</>;
  }

  if (variant === 'line') {
    return <><div className="kage-skel" style={{ ...shimmer, height: height || 12, width: width || '100%', borderRadius: 'var(--radius-pill)', ...style }} />{keyframes}</>;
  }

  return <><div className="kage-skel" style={{ ...shimmer, width: width || '100%', height: height || 80, ...style }} />{keyframes}</>;
}
