// El manifest de la app instalada: lo que hace que «Añadir a pantalla de inicio»
// abra Kage sin barra de navegador (iOS y Android) y que Chrome ofrezca
// instalarla. Next lo sirve en /manifest.webmanifest y mete el <link> él solo.
//
// Sin `orientation`: es una app de tele y en el móvil se gira para ver.
// Sin service worker, a propósito: sin red no hay tele que ver, y un SW
// cacheando de más es justo lo que no quieres delante de un stream en directo.
// Los PNG salen de tools/gen-icons.sh.
import { SERVER_LANG, t } from '@/lib/i18n';

export default function manifest() {
  return {
    id: '/',
    name: 'Kage',
    short_name: 'Kage',
    description: t('TV en directo — IPTV y Acestream.'),
    lang: SERVER_LANG,
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#0D0A0B',
    theme_color: '#0D0A0B',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
