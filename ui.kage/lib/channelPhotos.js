// Server-only helper: the bundled "set de fotos de canal". Reads the files dropped into
// public/channel-photos/ and returns them as selectable options for the crear/editar form.
// Read from the real directory (not a hand-maintained index) so adding a photo is just "drop
// the file + rebuild" — see public/channel-photos/README.md. Import ONLY from server
// components (it touches the filesystem); the route pages pass the result down as a prop.

import fs from 'node:fs';
import path from 'node:path';

const DIR = path.join(process.cwd(), 'public', 'channel-photos');
const IMAGE_RE = /\.(jpe?g|png|webp|avif|gif|svg)$/i;

// A filename → a friendly alt label: drop the extension, turn separators into spaces.
function labelOf(file) {
  return file.replace(IMAGE_RE, '').replace(/[-_]+/g, ' ').trim();
}

// The available photos as [{ src, name }], sorted by filename. Empty (no throw) until the
// user starts dropping images in — the form then shows just the "Subir" tile + a hint.
export function getChannelPhotos() {
  let files = [];
  try {
    files = fs.readdirSync(DIR);
  } catch {
    return []; // folder missing or unreadable → no photos yet
  }
  return files
    .filter((f) => IMAGE_RE.test(f))
    .sort((a, b) => a.localeCompare(b, 'es'))
    .map((f) => ({ src: `/channel-photos/${encodeURIComponent(f)}`, name: labelOf(f) }));
}
