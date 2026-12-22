// Thin fetch wrapper around the api.kage backend. Auth is a cookie, so every call sends
// credentials; there is no token to attach. Throws an Error carrying { status, data } on non-2xx,
// with the API's message already in the reader's language.

import { tServer } from './i18n';

export const API_BASE = process.env.NEXT_PUBLIC_API_BASE || '';

// El media (m3u8 + segmentos) puede servirse desde un host distinto al de la API JSON, para que los
// bytes pesados del streaming no pasen por donde está alojada la web (p. ej. una CDN que cobra el
// tráfico). Sin definir cae a API_BASE. Como el backend reescribe los segmentos a URLs relativas,
// mover de aquí el .m3u8 mueve todo el vídeo.
export const STREAM_BASE = process.env.NEXT_PUBLIC_STREAM_BASE || API_BASE;

// STREAM_BASE cross-origin (absoluto) => el player debe mandar la cookie de sesión en las peticiones de
// media: withCredentials en hls.js y crossOrigin='use-credentials' en el HLS nativo de Safari.
export const STREAM_CROSS_ORIGIN = /^https?:\/\//i.test(STREAM_BASE);

// `body` goes as JSON; a string goes as it is (text/plain: an uploaded M3U file).
export async function api(path, { method = 'GET', body } = {}) {
  const text = typeof body === 'string';
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    credentials: 'include',
    headers: {
      ...(body != null ? { 'Content-Type': text ? 'text/plain' : 'application/json' } : {}),
    },
    body: body != null && !text ? JSON.stringify(body) : body ?? undefined,
  });

  let data = null;
  try { data = await res.json(); } catch { /* no body */ }

  if (!res.ok) {
    if (data && data.error) data.error = tServer(data.error);
    const err = new Error((data && data.error) || `HTTP ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}
