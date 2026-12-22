import ChannelEditor from '@/components/ChannelEditor';
import { getChannelPhotos } from '@/lib/channelPhotos';

// Editar canal — same focused editor, prefilled from the channel (loaded client-side). Sources
// arrive url-free from the backend but are editable: kept by index, replaced by re-pasting a link
// (which resets that source's history). Server component for the photo set.
export const dynamic = 'force-dynamic';

export default function EditarCanalPage({ params }) {
  return <ChannelEditor photos={getChannelPhotos()} channelId={params.id} />;
}
