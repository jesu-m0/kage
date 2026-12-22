import ChannelEditor from '@/components/ChannelEditor';
import { getChannelPhotos } from '@/lib/channelPhotos';

// Nuevo canal del catálogo (admin). The same focused editor in catalog mode: a section `category`
// + an optional `description`, no visibility toggle, saved via the /admin/catalog routes. Access is
// admin-gated by the backend (POST /admin/catalog requires role admin). Server component for the
// photo set, like the user crear-canal page.
export const dynamic = 'force-dynamic';

export default function NuevoCanalCatalogoPage() {
  return <ChannelEditor catalog photos={getChannelPhotos()} />;
}
