import { RequireAuth } from '@/components/RequireAuth';
import { RemoteControlProvider } from '@/lib/remoteControl';

// Everything under (app) requires a session. Anonymous visitors are bounced to the
// login (lib/auth.js) and back. RemoteControlProvider makes a linked TV obey
// the phone's mando from any page (it's inert unless this browser enabled TV mode).
export default function AppLayout({ children }) {
  return (
    <RequireAuth>
      <RemoteControlProvider>{children}</RemoteControlProvider>
    </RequireAuth>
  );
}
