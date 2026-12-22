'use client';

// Subtle "is the server up?" indicator (Phase 8). A small dot next to the brand, for everyone.
// Polls the public /status every ~25s: green = todo bien, amber = server up but the Acestream
// engine is down (IPTV works, P2P channels won't), red = no reachamos el server. Friendly tooltip.

import useSWR from 'swr';
import { api } from '@/lib/api';
import { t } from '@/lib/i18n';

const fetcher = (p) => api(p);

export default function ServerStatusDot() {
  const { data, error } = useSWR('/status', fetcher, { refreshInterval: 25000, revalidateOnFocus: true });

  let color = 'var(--text-muted)';
  let label = t('Comprobando el servidor…');
  if (error) {
    color = 'var(--danger)';
    label = t('Sin conexión con el servidor');
  } else if (data) {
    if (data.engine_configured && !data.engine_reachable) {
      color = '#E0A33E'; // amber (no warning token in the palette)
      label = t('Servidor disponible · Acestream no disponible');
    } else {
      color = 'var(--accent)';
      label = t('Servidor disponible');
    }
  }

  return (
    <span title={label} aria-label={label} style={{ display: 'inline-flex', alignItems: 'center', marginLeft: 4, cursor: 'default' }}>
      <span style={{ width: 8, height: 8, borderRadius: '50%', background: color, boxShadow: `0 0 6px ${color}` }} />
    </span>
  );
}
