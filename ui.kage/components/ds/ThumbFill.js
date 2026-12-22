'use client';
import React from 'react';
import { Icon } from './Icon';
import { parseThumb, thumbBg } from '@/lib/thumb';

// Renders the FILL of a channel thumbnail box (the parent owns size, aspect-ratio, radius and
// overflow). Three shapes, from the one thumbnail string:
//   - photo  → <img cover> (with an optional hover zoom, matching ChannelCard). A url that fails
//              to load (bad link, not an image, host down — admin URL thumbnails are pasted urls)
//              falls back to the empty-state tile instead of the browser's broken-image glyph.
//   - emoji  → the chosen background color as a frame + a centered BLACK rounded plate the emoji
//              sits on, so the color never clashes with the emoji's own colors. The plate + emoji
//              are an inline SVG, so they scale crisply with the tile at any card size.
//   - none   → the empty-state (radial wash + a tv glyph)
// Shared by ChannelCard, the editor's live preview and the ThumbPicker preview so every surface
// paints a thumbnail identically.
export function ThumbFill({ thumbnail, hover = false, emptyIconSize = 32 }) {
  const t = parseThumb(thumbnail);
  // Remember WHICH src failed (not just that one did), so switching to another url retries.
  const [brokenSrc, setBrokenSrc] = React.useState(null);

  if (t.kind === 'photo' && t.src !== brokenSrc) {
    return (
      <img
        src={t.src}
        alt=""
        loading="lazy"
        decoding="async"
        onError={() => setBrokenSrc(t.src)}
        style={{
          width: '100%', height: '100%', objectFit: 'cover',
          transform: hover ? 'scale(1.05)' : 'scale(1)',
          transition: 'transform var(--duration-slow) var(--ease-out)',
        }}
      />
    );
  }

  if (t.kind === 'emoji') {
    return (
      <div style={{ position: 'absolute', inset: 0, background: thumbBg(t.color), display: 'grid', placeItems: 'center' }}>
        <svg
          viewBox="0 0 100 100"
          width="46%"
          height="46%"
          role="img"
          style={{ display: 'block', filter: 'drop-shadow(0 3px 8px rgba(0,0,0,0.4))' }}
        >
          <rect x="1.5" y="1.5" width="97" height="97" rx="18" fill="#0D0A0B" stroke="rgba(255,255,255,0.08)" strokeWidth="1.5" />
          <text x="50" y="52" textAnchor="middle" dominantBaseline="central" fontSize="58">{t.emoji}</text>
        </svg>
      </div>
    );
  }

  return (
    <div style={{
      position: 'absolute', inset: 0, display: 'grid', placeItems: 'center',
      color: 'var(--text-muted)',
      background: 'radial-gradient(120% 120% at 50% 0%, var(--surface-3), var(--surface-1))',
    }}>
      <Icon name="tv" size={emptyIconSize} />
    </div>
  );
}
