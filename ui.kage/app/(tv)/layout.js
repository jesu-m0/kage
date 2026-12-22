import { RequireAuth } from '@/components/RequireAuth';
import { RemoteControlProvider } from '@/lib/remoteControl';
import { TvFocusProvider } from '@/lib/tvFocus';
import TvAutoLink from '@/components/tv/TvAutoLink';
import '@/styles/tv-app.css';
import '@/styles/tv-zap.css';

// Modo TV: everything under /tv/… is the 10-foot UI (the Android TV wrapper lives here) — no
// AppChrome, no search, no forms; the phone (/mando) does all of that. Same session gate and
// the same RemoteControlProvider as (app), so a linked TV obeys the phone from here too.
// TvFocusProvider owns the D-pad: rows × columns read from the DOM (lib/tvFocus.js). TvAutoLink
// links the APK to the phone's mando by itself, whatever /tv/… route it lands on.
// The canvas is 960×540 CSS px (a 1080p TV at DPR 2); styles/tv-app.css is scoped to
// .tv-root so nothing leaks into the phone/desktop app when Next bundles it globally.
export default function TvLayout({ children }) {
  return (
    <RequireAuth tvLogin>
      <RemoteControlProvider>
        <TvFocusProvider>
          <TvAutoLink />
          <div className="tv-root">{children}</div>
        </TvFocusProvider>
      </RemoteControlProvider>
    </RequireAuth>
  );
}
