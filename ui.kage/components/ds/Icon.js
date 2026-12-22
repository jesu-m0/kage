'use client';
import React from 'react';

/**
 * Curated icon set for Kage. Paths are from Lucide (ISC licensed),
 * which shares the clean, rounded monoline language of the rose mark.
 * Stroke icons inherit `currentColor`; `play` is rendered filled.
 *
 * Ported verbatim from the Kage Design System (components/core/Icon.jsx).
 */
const PATHS = {
  search:      ['M21 21l-4.34-4.34', 'circle:11,11,8'],
  home:        ['M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', 'M9 22V12h6v10'],
  play:        ['fill:M6 4.5v15l13-7.5z'],
  pause:       ['M9 4.5h2.5v15H9z', 'M14.5 4.5H17v15h-2.5z'],
  'arrow-left':['M19 12H5', 'M12 19l-7-7 7-7'],
  plus:        ['M5 12h14', 'M12 5v14'],
  minus:       ['M5 12h14'],
  link:        ['M9 17H7A5 5 0 0 1 7 7h2', 'M15 7h2a5 5 0 0 1 0 10h-2', 'M8 12h8'],
  check:       ['M20 6 9 17l-5-5'],
  x:           ['M18 6 6 18', 'M6 6l12 12'],
  tv:          ['rect:2,7,20,15,2', 'M17 2l-5 5-5-5'],
  grid:        ['rect:3,3,7,7,1', 'rect:14,3,7,7,1', 'rect:14,14,7,7,1', 'rect:3,14,7,7,1'],
  list:        ['M8 6h13', 'M8 12h13', 'M8 18h13', 'M3.5 6h.01', 'M3.5 12h.01', 'M3.5 18h.01'],
  'more-vertical': ['circle:12,5,1', 'circle:12,12,1', 'circle:12,19,1'],
  'chevron-right': ['M9 18l6-6-6-6'],
  'chevron-down':  ['M6 9l6 6 6-6'],
  clock:       ['circle:12,12,9', 'M12 7v5l3.5 2'],
  heart:       ['M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.29 1.49 4.04 3 5.5l7 7z'],
  star:        ['M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z'],
  maximize:    ['M8 3H5a2 2 0 0 0-2 2v3', 'M21 8V5a2 2 0 0 0-2-2h-3', 'M3 16v3a2 2 0 0 0 2 2h3', 'M16 21h3a2 2 0 0 0 2-2v-3'],
  alert:       ['M21.73 18l-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3z', 'M12 9.5v4', 'M12 17h.01'],
  refresh:     ['M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8', 'M21 3v5h-5', 'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16', 'M8 16H3v5'],
  user:        ['M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2', 'circle:12,7,4'],
  lock:        ['rect:3,11,18,11,2', 'M7 11V7a5 5 0 0 1 10 0v4'],
  shield:      ['M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z'],
  sliders:     ['M4 21v-7', 'M4 10V3', 'M12 21v-9', 'M12 8V3', 'M20 21v-5', 'M20 12V3', 'M1.5 14h5', 'M9.5 8h5', 'M17.5 16h5'],
  inbox:       ['M22 12h-6l-2 3h-4l-2-3H2', 'M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z'],
  users:       ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', 'circle:9,7,4', 'M22 21v-2a4 4 0 0 0-3-3.87', 'M16 3.13a4 4 0 0 1 0 7.75'],
  'shield-check': ['M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z', 'M9 12l2 2 4-4'],
  signal:      ['M2 20h.01', 'M7 20v-4', 'M12 20v-8', 'M17 20V8', 'M22 4v16'],
  loader:      ['M12 3a9 9 0 1 0 9 9'],
  archive:     ['rect:2,3,20,5,1', 'M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8', 'M10 12h4'],
  'share-2':   ['circle:18,5,3', 'circle:6,12,3', 'circle:18,19,3', 'M8.59 13.51l6.83 3.98', 'M15.41 6.51l-6.82 3.98'],
  edit:        ['M12 20h9', 'M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4z'],
  smartphone:  ['rect:5,2,14,20,2', 'M12 18h.01'],
  cast:        ['M2 8V6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-6', 'M2 12a9 9 0 0 1 8 8', 'M2 16a5 5 0 0 1 4 4', 'M2 20h.01'],
  'volume-2':  ['M11 5 6 9H2v6h4l5 4V5z', 'M15.54 8.46a5 5 0 0 1 0 7.07', 'M19.07 4.93a10 10 0 0 1 0 14.14'],
  'volume-1':  ['M11 5 6 9H2v6h4l5 4V5z', 'M15.54 8.46a5 5 0 0 1 0 7.07'],
  'volume-x':  ['M11 5 6 9H2v6h4l5 4V5z', 'M22 9l-6 6', 'M16 9l6 6'],
};

const FILLED = new Set(['play']);

export function Icon({ name, size = 20, strokeWidth = 2, className = '', style = {}, ...rest }) {
  const entries = PATHS[name];
  if (!entries) return null;
  const filled = FILLED.has(name);

  const nodes = entries.map((spec, i) => {
    if (spec.startsWith('circle:')) {
      const [cx, cy, r] = spec.slice(7).split(',');
      return <circle key={i} cx={cx} cy={cy} r={r} />;
    }
    if (spec.startsWith('rect:')) {
      const [x, y, w, h, rx] = spec.slice(5).split(',');
      return <rect key={i} x={x} y={y} width={w} height={h} rx={rx} />;
    }
    if (spec.startsWith('fill:')) {
      return <path key={i} d={spec.slice(5)} fill="currentColor" stroke="none" />;
    }
    return <path key={i} d={spec} />;
  });

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke={filled ? 'none' : 'currentColor'}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={{ flexShrink: 0, display: 'block', ...style }}
      aria-hidden="true"
      {...rest}
    >
      {nodes}
    </svg>
  );
}
