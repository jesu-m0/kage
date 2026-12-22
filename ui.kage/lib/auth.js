'use client';

import { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { api, API_BASE } from './api';
import { HUB_URL, HUB_API } from './hub';

// Who is using Kage. The backend decides how people get in (AUTH_MODE in api.kage) and says so in
// /me and /auth/info; here we only follow:
//   local — Kage's own accounts: /login (which is also the first-run screen);
//   proxy — an authenticating proxy in front: nothing to show, its logout page if it has one;
//   none  — no login;
//   hub   — a private single sign-on on a sibling domain (lib/hub.js): the login happens there.

// What a backend from before AUTH_MODE amounts to.
const HUB = { mode: 'hub', setup: false, logoutUrl: null };

// Where the TV pairing endpoints (/auth/device/*) live: the hub answers them itself — same-site
// with Kage, so its cookie flows both ways — and otherwise Kage does.
export const deviceApi = (info) => (info?.mode === 'hub' ? HUB_API : API_BASE);

// Where to send anonymous visitors to sign in once, returning here afterwards. null = nowhere:
// the proxy in front should have signed them in already.
export function loginUrl(info) {
  if (typeof window === 'undefined') return null;
  if (info?.mode === 'hub') return `${HUB_URL}/?return=${encodeURIComponent(window.location.href)}`;
  if (info?.mode === 'local') {
    const here = window.location.pathname + window.location.search;
    return here === '/' ? '/login' : `/login?next=${encodeURIComponent(here)}`;
  }
  return null;
}

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [info, setInfo] = useState(null); // { mode, setup, logoutUrl } — known once status isn't 'loading'
  const [status, setStatus] = useState('loading'); // loading | authed | anon | forbidden | offline

  const refresh = useCallback(async () => {
    try {
      const { user: me, auth } = await api('/me');
      setUser(me);
      setInfo({ ...HUB, ...auth });
      setStatus('authed');
    } catch (e) {
      setUser(null);
      // 403 = signed in, but this account may not use Kage.
      if (e.status === 403) { setStatus('forbidden'); return; }
      // Anything but a clear "nobody is signed in" is Kage not answering: a login can't fix that.
      if (e.status !== 401) { setStatus('offline'); return; }
      try {
        setInfo(await api('/auth/info'));
      } catch (e2) {
        if (e2.status !== 404) { setStatus('offline'); return; }
        setInfo(HUB);
      }
      setStatus('anon');
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  // hub: leaves the whole shared session. local: this browser only. proxy: its own logout page.
  const logout = useCallback(async () => {
    const mode = info?.mode;
    if (mode === 'local') {
      await api('/auth/logout', { method: 'POST' }); // throws if it didn't happen: don't pretend
      window.location.href = '/login';
    } else if (mode === 'proxy') {
      if (info.logoutUrl) window.location.href = info.logoutUrl;
    } else if (mode === 'hub') {
      try { await fetch(`${HUB_API}/auth/logout`, { method: 'POST', credentials: 'include' }); } catch {}
      window.location.href = HUB_URL;
    }
  }, [info]);

  return (
    <AuthContext.Provider value={{ user, status, info, logout, refresh, setUser }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
