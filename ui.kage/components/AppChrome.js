'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useSWRConfig } from 'swr';
import { useAuth } from '@/lib/auth';
import { useMando } from '@/lib/mando';
import Player from '@/components/Player';
import PasteModal from '@/components/PasteModal';
import ServerStatusDot from '@/components/ServerStatusDot';
import BottomSheet from '@/components/BottomSheet';
import { VpnNavButton, VpnMobileButton, VpnSheet } from '@/components/VpnSwitch';
import TvNowBar, { TV_NOW_BAR_H } from '@/components/TvNowBar';
import { useVpn } from '@/lib/vpn';
import { t } from '@/lib/i18n';
import { NavBar, TabBar, Button, IconButton, Icon } from '@/components/ds';

// The three content destinations. "Mis canales" (the 4th nav item in the Hi-fi) is deferred,
// so the nav stays Inicio · Explorar · Guía across desktop (NavBar) and mobile (TabBar).
const NAV_ITEMS = [
  { id: 'inicio', label: t('Inicio'), icon: 'home', href: '/' },
  { id: 'explorar', label: t('Explorar'), icon: 'grid', href: '/explorar' },
  { id: 'guia', label: t('Guía'), icon: 'clock', href: '/guia' },
];
// The mobile tab bar adds the Mando (the phone as the TV's remote). Only places live down there:
// the VPN is a switch, so it sits in the topbar (2026-10-09 — as a 4th tab it lit up green next to
// the active tab and read as a second "you are here").
const MANDO_ITEM = { id: 'mando', label: t('Mando'), icon: 'smartphone', href: '/mando' };
const ALL_ITEMS = [...NAV_ITEMS, MANDO_ITEM];

// Round avatar with the user's initial — accent gradient, matching the Hi-fi nav. Opens Ajustes.
function Avatar({ user, onClick }) {
  const initial = (user?.name || user?.username || '?').trim().charAt(0).toUpperCase() || '?';
  return (
    <button
      type="button"
      aria-label={t('Ajustes')}
      title={`${user?.name || user?.username || ''} · ${t('Ajustes')}`}
      onClick={onClick}
      style={{
        width: 36, height: 36, borderRadius: '50%', flexShrink: 0, padding: 0, border: 'none', cursor: 'pointer', fontFamily: 'inherit',
        background: 'var(--accent-gradient)', color: 'var(--on-accent)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-bold)',
      }}
    >
      {initial}
    </button>
  );
}

// The mobile topbar's «＋»: one filled green circle that opens the "Añadir" sheet, where each
// action says in words what it does (before, four unlabeled circles sat here and nobody could
// tell the link from the TV from the phone).
function AddButton({ onClick }) {
  return (
    <button
      type="button"
      aria-label={t('Añadir')}
      title={t('Añadir')}
      onClick={onClick}
      style={{
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 36, height: 36, flexShrink: 0,
        borderRadius: '50%', cursor: 'pointer', border: 'none',
        background: 'var(--accent)', color: 'var(--on-accent)',
        WebkitTapHighlightColor: 'transparent',
      }}
    >
      <Icon name="plus" size={20} strokeWidth={2.4} />
    </button>
  );
}

// One row of the "Añadir" sheet: icon, what it is, and what happens — in family words.
function AddRow({ icon, title, sub, onClick }) {
  return (
    <button type="button" onClick={onClick} style={ADD_ROW}>
      <span style={ADD_ICON}><Icon name={icon} size={20} /></span>
      <span style={{ flex: 1, minWidth: 0, textAlign: 'left' }}>
        <span style={{ display: 'block', fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)' }}>{title}</span>
        <span style={{ display: 'block', fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', marginTop: 2 }}>{sub}</span>
      </span>
      <Icon name="chevron-right" size={16} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
    </button>
  );
}

function AddSheet({ onClose, onPaste, onAdd }) {
  // Closing the sheet is a history.back(); the chosen action runs only once that popstate has
  // landed, or the editor's push / the paste modal would race the back() and get popped by it.
  const pending = useRef(null);
  const closed = () => {
    onClose();
    const fn = pending.current;
    pending.current = null;
    if (fn) fn();
  };
  return (
    <BottomSheet name="add" onClose={closed}>
      {(close) => {
        const then = (fn) => () => { pending.current = fn; close(); };
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
            <div style={ADD_EYEBROW}>{t('Añadir')}</div>
            <AddRow icon="link" title={t('Pegar un enlace')} sub={t('Un enlace de Acestream o IPTV: se ve al momento, no se guarda.')} onClick={then(onPaste)} />
            <AddRow icon="tv" title={t('Añadir un canal')} sub={t('Queda guardado en Kage para verlo cuando quieras.')} onClick={then(onAdd)} />
          </div>
        );
      }}
    </BottomSheet>
  );
}

// Shared application shell for the main screens (Inicio · Explorar · Guía · Mando): the sticky
// NavBar (desktop: nav + actions + search slot + avatar; mobile: VPN pill + «＋» + avatar), the
// mobile bottom TabBar, the paste modal and the ad-hoc (pasted-link) Player — so playback from a
// pasted link works from any screen. "Añadir canal" navigates to the full-page editor (/canal/nuevo).
// On mobile there is no search icon up top: Explorar and Guía carry their own search field.
//
// `active` is the current nav id; `search` is an optional node placed in the desktop NavBar.
// The page passes its <main> as children.
export default function AppChrome({ active, search, children }) {
  const router = useRouter();
  const { user, info } = useAuth();
  const { mutate } = useSWRConfig();
  // Linked-TV awareness: while a TV is online, the chrome says so — a green dot on the Mando tab
  // and, on desktop, a named chip — so "my taps go to the TV" is never a surprise. On mobile a
  // slim bar above the tabs (TvNowBar) says which TV and what is on it, on every screen but /mando.
  const { linked, device, view: tvState, send: tvSend } = useMando();
  const showTvBar = linked && active !== 'mando';

  const [addOpen, setAddOpen] = useState(false); // mobile «＋» sheet open?
  const [pasteOpen, setPasteOpen] = useState(false); // ad-hoc paste modal open?
  const [adhoc, setAdhoc] = useState(null); // ad-hoc (pasted) source being played, or null

  // VPN — the global switch (components/VpnSwitch.js). Desktop: a pill with a popover. Mobile: a
  // shorter pill that opens a sheet. Nothing at all until the server has a VPN configured.
  const vpnCtl = useVpn();
  const [vpnOpen, setVpnOpen] = useState(false);
  const tabItems = ALL_ITEMS.map((it) => (it.id === 'mando' && linked ? { ...it, dot: true } : it));

  const go = (id) => {
    const item = ALL_ITEMS.find((n) => n.id === id);
    if (item) router.push(item.href);
  };
  const addChannel = () => router.push('/canal/nuevo');

  // Desktop trailing: admin shortcut, the two add actions, the page's search, then the avatar.
  // Mobile trailing: the VPN pill and the «＋» (pegar enlace / añadir canal, explained in a sheet).
  const trailing = (
    <>
      <div className="only-desktop-flex" style={{ alignItems: 'center', gap: 'var(--space-4)' }}>
        <VpnNavButton ctl={vpnCtl} />
        {user?.role === 'admin' && (
          <IconButton icon="sliders" variant="ghost" label={t('Panel admin')} onClick={() => { window.location.href = '/admin'; }} />
        )}
        {linked && (
          <Button variant="secondary" size="sm" icon="cast" onClick={() => router.push('/mando')}>{device.name}</Button>
        )}
        <IconButton icon="cast" variant="ghost" label={t('Usar este navegador como TV')} onClick={() => router.push('/tv/vincular')} />
        <Button variant="secondary" size="sm" icon="tv" onClick={addChannel}>{t('Añadir canal')}</Button>
        <Button variant="secondary" size="sm" icon="link" onClick={() => setPasteOpen(true)}>{t('Pegar enlace')}</Button>
        {search && <div style={{ width: 300 }}>{search}</div>}
      </div>
      <div className="only-mobile-flex" style={{ alignItems: 'center', gap: 8, minWidth: 0 }}>
        <VpnMobileButton ctl={vpnCtl} onOpen={() => setVpnOpen(true)} />
        {/* With the hub, accounts are managed there: the phone's narrow bar stays as it was. */}
        {info && info.mode !== 'hub' && (
          <IconButton icon="user" variant="ghost" label={t('Ajustes')} active={active === 'ajustes'} onClick={() => router.push('/ajustes')} />
        )}
        <AddButton onClick={() => setAddOpen(true)} />
      </div>
      {/* Desktop only: on mobile it read as a second green button next to the «＋». */}
      <div className="only-desktop-flex"><Avatar user={user} onClick={() => router.push('/ajustes')} /></div>
    </>
  );

  return (
    <div style={{ minHeight: '100dvh' }}>
      <NavBar
        brand="kage"
        items={NAV_ITEMS}
        activeItem={active}
        onSelectItem={go}
        trailing={trailing}
        status={<ServerStatusDot />}
      />

      {children}

      {/* The pages pad their bottom for the TabBar only: the bar above it needs its own room. */}
      {showTvBar && <div className="only-mobile" aria-hidden style={{ height: TV_NOW_BAR_H }} />}

      {showTvBar && <TvNowBar device={device} state={tvState} send={tvSend} onOpen={() => router.push('/mando')} />}

      <div className="only-mobile" style={{ position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 40 }}>
        <TabBar items={tabItems} activeItem={active} onSelectItem={go} />
      </div>

      {vpnOpen && vpnCtl.vpn && <VpnSheet ctl={vpnCtl} onClose={() => setVpnOpen(false)} />}
      {addOpen && <AddSheet onClose={() => setAddOpen(false)} onPaste={() => setPasteOpen(true)} onAdd={addChannel} />}

      {pasteOpen && (
        <PasteModal
          onClose={() => setPasteOpen(false)}
          onResolved={(r) => { setPasteOpen(false); setAdhoc({ src: r.src, title: r.title, kind: r.type }); }}
        />
      )}

      {/* Ad-hoc (pasted-link) playback keeps the modal Player; catalog/user channels use /watch/[id]. */}
      {adhoc && <Player channel={adhoc} onClose={() => { setAdhoc(null); mutate('/recent'); }} />}
    </div>
  );
}

const ADD_EYEBROW = {
  fontFamily: 'var(--font-mono)', fontSize: 10, fontWeight: 600, color: 'var(--text-muted)',
  letterSpacing: '.06em', textTransform: 'uppercase', padding: '0 4px 2px',
};
const ADD_ROW = {
  display: 'flex', alignItems: 'center', gap: 14, width: '100%', padding: '14px 14px',
  border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-lg)', cursor: 'pointer',
  background: 'var(--surface-2)', WebkitTapHighlightColor: 'transparent',
};
const ADD_ICON = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 40, height: 40, flexShrink: 0,
  borderRadius: 'var(--radius-md)', background: 'var(--accent-subtle)', color: 'var(--text-accent)',
};
