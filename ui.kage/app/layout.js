import { Schibsted_Grotesk, JetBrains_Mono } from 'next/font/google';
import { Providers } from './providers';
import PreviewBadge from '@/components/PreviewBadge';
import { SERVER_LANG, t } from '@/lib/i18n';
import './globals.css';

// Brand fonts loaded via next/font (self-hosted, no layout shift). Wired into the
// design tokens --font-sans / --font-mono in globals.css.
const sans = Schibsted_Grotesk({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700', '800'],
  variable: '--font-schibsted',
  display: 'swap',
});
const mono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-jetbrains',
  display: 'swap',
});

export const metadata = {
  title: 'Kage',
  description: t('TV en directo — IPTV y Acestream.'),
  // iOS no acepta SVG en la pantalla de inicio: sin el PNG pone una captura de la página.
  icons: { icon: '/rose.svg', apple: { url: '/icons/apple-touch-icon.png', sizes: '180x180' } },
  // black-translucent + viewportFit 'cover': la app se pinta DEBAJO del reloj y de la barra
  // de inicio. Todo lo pegado a un borde lleva su env(safe-area-inset-*) o queda tapado.
  appleWebApp: { capable: true, title: 'Kage', statusBarStyle: 'black-translucent' },
  other: { 'mobile-web-app-capable': 'yes' },
};

export const viewport = {
  themeColor: '#0D0A0B',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default function RootLayout({ children }) {
  return (
    // suppressHydrationWarning: Providers sets `lang` to the reader's language, and the script below data-tv.
    <html lang={SERVER_LANG} suppressHydrationWarning className={`${sans.variable} ${mono.variable}`}>
      <body>
        {/* Modo TV (styles/tv.css): inline y síncrono para marcar el <html>
            antes del primer pintado. "KageTV" es la app de Android TV; el resto,
            navegadores de TV conocidos. */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              "if(/KageTV|Chromecast|CrKey|Android TV|AFT[A-Z]|SMART-TV|BRAVIA/.test(navigator.userAgent))document.documentElement.setAttribute('data-tv','1');",
          }}
        />
        <Providers>{children}</Providers>
        {/* Solo en la vista previa de Vercel (rama `preview`): que no se confunda con la de verdad. */}
        {process.env.VERCEL_ENV === 'preview' && (
          <PreviewBadge commit={(process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 7)} />
        )}
      </body>
    </html>
  );
}
