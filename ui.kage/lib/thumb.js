// Channel thumbnail model (front side). A thumbnail is a single string, one of:
//   ''  / null              → no thumbnail (empty-state tile)
//   'http(s)://…' | '/path' → a photo (external or the bundled /channel-photos/ set)
//   'emoji://<e>?c=<token>' → a curated emoji on a curated background color, rendered client-side
//
// The two sets (20 emojis, 8 colors) are CLOSED and MUST match the backend's in
// api.kage/src/core/thumb.js — the picker offers exactly these and the API re-validates them.
// See components/ds/ThumbFill.js for the renderer and components/ThumbPicker.js for the picker.

import { t } from './i18n';

// 20 emojis spanning the catalog's themes (deporte, cine/entretenimiento, TV/señal, noticias/mundo,
// música, gaming, infantil, ciencia/naturaleza, cocina/viajes, cultura, destacado, radio).
export const EMOJIS = ['⚽', '🏀', '🏎️', '🎬', '🍿', '📺', '📡', '📰', '🌍', '🎵', '🎸', '🎮', '🧸', '🔬', '🐾', '🍳', '✈️', '🎭', '⭐', '🎙️'];

// 8 background colors — mid-dark, saturated but at home on the dark theme. The emoji never sits
// directly on these (it gets a black plate), so the color only ever acts as the frame.
export const COLORS = [
  { token: 'c1', name: t('Verde'), hex: '#3F7D20' },
  { token: 'c2', name: t('Azul'), hex: '#2E5E8C' },
  { token: 'c3', name: t('Morado'), hex: '#6B4E9E' },
  { token: 'c4', name: t('Granate'), hex: '#A23B43' },
  { token: 'c5', name: t('Ámbar'), hex: '#B5701E' },
  { token: 'c6', name: 'Teal', hex: '#1E7E7A' },
  { token: 'c7', name: 'Magenta', hex: '#9E3F73' },
  { token: 'c8', name: t('Pizarra'), hex: '#454955' },
];

const HEX = Object.fromEntries(COLORS.map((c) => [c.token, c.hex]));

// The hex for a color token (falls back to pizarra for an unknown token).
export function colorHex(token) {
  return HEX[token] || HEX.c8;
}

// A subtle top-lit wash of the color, so the tile isn't flat.
export function thumbBg(token) {
  const h = colorHex(token);
  return `radial-gradient(120% 110% at 50% 0%, color-mix(in srgb, ${h} 80%, #ffffff 20%), ${h})`;
}

// Parse a thumbnail string → { kind:'emoji', emoji, color } | { kind:'photo', src } | { kind:'none' }.
export function parseThumb(s) {
  const v = (s || '').trim();
  if (!v) return { kind: 'none' };
  const m = /^emoji:\/\/([^?]+)\?c=([a-z0-9]+)$/i.exec(v);
  if (m) return { kind: 'emoji', emoji: m[1], color: m[2] };
  return { kind: 'photo', src: v };
}

// Compose the emoji form from an emoji + a color token.
export function buildEmojiThumb(emoji, token) {
  return `emoji://${emoji}?c=${token}`;
}
