import ChannelEditor from '@/components/ChannelEditor';
import { getChannelPhotos } from '@/lib/channelPhotos';

// Crear canal — the focused full-page editor. Server component so it can read the bundled photo
// set (public/channel-photos/) straight off disk and hand it to the client editor as options.
// force-dynamic: read the folder per request (auth-gated anyway), so a freshly-dropped photo
// shows up on the next visit without a full rebuild.
export const dynamic = 'force-dynamic';

export default function NuevoCanalPage() {
  return <ChannelEditor photos={getChannelPhotos()} />;
}
