'use client';

import { useEffect } from 'react';
import { SWRConfig } from 'swr';
import { AuthProvider } from '@/lib/auth';
import { lang } from '@/lib/i18n';

export function Providers({ children }) {
  // The page came out in the server's language (lib/i18n.js): say which one it's really in.
  useEffect(() => { document.documentElement.lang = lang; }, []);
  return (
    <SWRConfig value={{ revalidateOnFocus: true, dedupingInterval: 3000 }}>
      <AuthProvider>{children}</AuthProvider>
    </SWRConfig>
  );
}
