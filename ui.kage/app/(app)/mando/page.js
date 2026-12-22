'use client';

// Mando (/mando) — the phone side of the remote (Phase 11). All the controller
// mechanics (device poll, selection, optimistic "pending intents") live in
// useMando()/MandoControls, shared with the delegated watch page — this page is
// the dedicated remote: device picker, now-playing card (with channel − / +), and
// "Poner en la TV".
//
// Order matters: what you do most — pick a channel — comes right under the card; what
// you touch once in a while (failover, source chips) is a collapsed disclosure INSIDE the card,
// and the paste-a-link row and the explanatory hint sit below the picker. Before, the picker was
// the last thing on a page two screens tall.

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import AppChrome from '@/components/AppChrome';
import { useChannels } from '@/lib/useChannels';
import { searchChannels } from '@/lib/search';
import { buildTvRows, zapList } from '@/lib/tvRows';
import { timeAgo } from '@/lib/time';
import { useMando, tvStatus } from '@/lib/mando';
import MandoControls from '@/components/MandoControls';
import SearchResults from '@/components/SearchResults';
import ChannelRow from '@/components/ChannelRow';
import ChannelTile from '@/components/ChannelTile';
import PasteModal from '@/components/PasteModal';
import Player from '@/components/Player';
import { useVpn } from '@/lib/vpn';
import { Icon, Badge, Toggle, SearchInput, StateMessage, Skeleton } from '@/components/ds';
import { placeName, t } from '@/lib/i18n';

// A tab of the mobile bar (AppChrome): a bare phone icon in the topbar didn't read as "remote" to
// anybody. The VPN lives in the topbar pill like everywhere else.
export default function MandoPage() {
  const { ready, devices, device, linked, view: state, pending, send, selectDevice } = useMando();
  const [pickerOpen, setPickerOpen] = useState(false);
  // Pegar un enlace es parte de mandar: el modal lo manda a la TV por sí solo, y solo cae aquí
  // (Player local) si el usuario elige verlo en el móvil o la TV se ha caído entre medias.
  const [pasteOpen, setPasteOpen] = useState(false);
  const [adhoc, setAdhoc] = useState(null);
  // VPN: global (la tele recarga sola al cambiarla). El interruptor está en la barra de arriba;
  // aquí solo el atajo «Activar VPN» cuando el canal de la TV falla en Directo.
  const vpnCtl = useVpn();
  const vpn = vpnCtl.vpn;
  // Catalog / favorites / recent / guide: the same lists the rest of the app (and the TV) use.
  const ch = useChannels();

  function pickDevice(id) {
    selectDevice(id);
    setPickerOpen(false);
  }

  // "Cambiando de canal" beats the stale phase while an open_channel is in flight.
  const status = pending.has('channelId')
    ? { text: t('Cambiando de canal…'), tone: 'warn' }
    : tvStatus(state);
  const hasChannel = !!state?.channelId;

  // Canal − / +: step through the list the current channel belongs to — the very lists the TV
  // zaps through (favourites first, else its category), wrapping around.
  const rows = useMemo(
    () => buildTvRows({ favorites: ch.favorites, recent: ch.recent, categories: ch.categories }),
    [ch.favorites, ch.recent, ch.categories],
  );
  const zapItems = hasChannel ? zapList(rows, 'fav', state.channelId)?.items || [] : [];
  const zapAt = zapItems.findIndex((it) => it.id === state?.channelId);
  const canZap = hasChannel && zapAt >= 0 && zapItems.length > 1;
  const openChannel = (it) => send('open_channel', { channelId: it.id }, { channelId: it.id, channelTitle: it.title });
  const zap = (dir) => () => openChannel(zapItems[(zapAt + dir + zapItems.length) % zapItems.length]);
  const programme = hasChannel ? ch.nowTitle(state.channelId) : undefined;

  return (
    <AppChrome active="mando">
      <main style={PAGE}>
        {/* header */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 'var(--space-5)' }}>
          <h1 style={H1}>{t('Mando')}</h1>
          <div style={{ flex: 1 }} />
          {device && (
            <button type="button" style={DEVICE_CHIP} onClick={() => setPickerOpen((v) => !v)}>
              <span style={{ width: 8, height: 8, borderRadius: '50%', flexShrink: 0, background: device.online ? 'var(--accent)' : 'var(--text-muted)', boxShadow: device.online ? '0 0 6px var(--accent)' : 'none' }} />
              <Icon name="tv" size={15} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 120 }}>{device.name}</span>
              <Icon name="chevron-down" size={14} />
            </button>
          )}
        </div>

        {/* device picker / empty / loading */}
        {!ready && <Skeleton variant="card" style={{ height: 120, borderRadius: 'var(--radius-lg)' }} />}

        {ready && devices.length === 0 && (
          <StateMessage
            icon="tv"
            title={t('Ninguna TV vinculada')}
            message={t('Abre Kage en la TV, entra en Modo TV y toca «Vincular con el móvil». Aparecerá aquí al momento.')}
          />
        )}

        {(pickerOpen || (!device && devices.length > 0)) && devices.length > 0 && (
          <div style={PICKER}>
            <div style={EYEBROW}>{t('Tus pantallas')}</div>
            {devices.map((d) => (
              <button key={d.deviceId} type="button" style={PICK_ROW} onClick={() => pickDevice(d.deviceId)}>
                <span style={{ width: 8, height: 8, borderRadius: '50%', flexShrink: 0, background: d.online ? 'var(--accent)' : 'var(--text-muted)' }} />
                <span style={{ fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)' }}>{d.name}</span>
                <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)', marginLeft: 'auto' }}>
                  {d.online ? t('en línea') : t('desconectada')}
                </span>
              </button>
            ))}
            {device && (
              <button type="button" style={{ ...PICK_ROW, color: 'var(--text-muted)' }} onClick={() => pickDevice('')}>
                <Icon name="x" size={14} />
                <span style={{ fontSize: 'var(--text-xs)' }}>{t('Dejar de controlar · ver solo en este dispositivo')}</span>
              </button>
            )}
          </div>
        )}

        {device && (
          <>
            {/* now playing */}
            <section style={CARD}>
              <div style={EYEBROW}>{device.online ? t('Reproduciendo en la TV') : t('TV desconectada')}</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span style={NOW_TITLE}>{hasChannel ? (state.channelTitle || t('Canal')) : t('En el inicio')}</span>
                {hasChannel && state.sources?.[0] && (
                  <Badge variant="neutral">{state.sources.find((s) => s.idx === state.activeIdx)?.type === 'acestream' ? 'ACE' : 'IPTV'}</Badge>
                )}
              </div>
              {programme && <div style={PROGRAMME}>{t('Ahora')} · {programme}</div>}
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginTop: 8, fontSize: 'var(--text-xs)', color: status.tone === 'ok' ? 'var(--text-accent)' : status.tone === 'error' ? 'var(--danger-text)' : 'var(--text-secondary)' }}>
                <span style={{ width: 6, height: 6, borderRadius: '50%', flexShrink: 0, background: status.tone === 'ok' ? 'var(--accent)' : status.tone === 'error' ? 'var(--danger-text)' : status.tone === 'warn' ? '#E0A93B' : 'var(--text-muted)' }} />
                {device.online ? status.text : t('La TV no responde · comprueba que sigue encendida')}
              </div>

              {/* El canal de la TV no carga y estamos en Directo: lo más probable es un bloqueo. */}
              {hasChannel && state?.phase === 'error' && vpn && vpn.mode !== 'vpn' && (
                <div style={VPN_HINT}>
                  <span style={{ flex: 1 }}>{t('¿Está bloqueado? Prueba con la VPN.')}</span>
                  <button type="button" style={VPN_CTA} onClick={() => { vpnCtl.activate().catch(() => {}); }}>
                    <Icon name="shield" size={14} /> {t('Activar VPN')}{vpn.country ? ` · ${placeName(vpn.country)}` : ''}
                  </button>
                </div>
              )}

              <MandoControls
                state={state}
                send={send}
                disabled={!hasChannel || !linked}
                zap={{ prev: canZap ? zap(-1) : null, next: canZap ? zap(1) : null }}
              />

              {/* failover + fuentes: lo que se toca de vez en cuando, plegado. */}
              {hasChannel && <SourcesDisclosure state={state} send={send} />}
            </section>

            {/* channel picker */}
            <ChannelPicker
              ch={ch}
              currentId={state?.channelId || null}
              onOpen={openChannel}
              goHome={() => send('go_home', {}, { channelId: null, channelTitle: null })}
              hasChannel={hasChannel}
            />

            <button type="button" style={PASTE_ROW} onClick={() => setPasteOpen(true)}>
              <Icon name="link" size={16} />
              <span style={{ fontWeight: 'var(--weight-semibold)', color: 'var(--text-primary)' }}>{t('Pegar un enlace')}</span>
              <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)', marginLeft: 'auto' }}>{t('lo abre la TV')}</span>
            </button>

            {/* The habit to build: browse normally, the TV follows. */}
            <p style={HINT}>
              <Icon name="cast" size={14} style={{ flexShrink: 0, marginTop: 1 }} />
              {t('Mientras esta TV esté vinculada, navega por Kage con normalidad: cualquier canal que abras en el móvil se pondrá en la TV.')}
            </p>
          </>
        )}

        {pasteOpen && (
          <PasteModal
            onClose={() => setPasteOpen(false)}
            onResolved={(r) => { setPasteOpen(false); setAdhoc({ src: r.src, title: r.title, kind: r.type }); }}
          />
        )}
        {adhoc && <Player channel={adhoc} onClose={() => setAdhoc(null)} />}
      </main>
    </AppChrome>
  );
}

// Failover + source chips, folded away: you only need them when a channel misbehaves. It opens by
// itself while the TV reports `error` (that is the moment you want another source); a tap by the
// user wins over that until the phase changes again.
function SourcesDisclosure({ state, send }) {
  const sources = state?.sources || [];
  const failing = state?.phase === 'error';
  const [chosen, setChosen] = useState(null); // null = follow the TV's phase
  useEffect(() => { setChosen(null); }, [failing]);
  const open = chosen ?? failing;
  const at = sources.findIndex((s) => s.idx === state?.activeIdx) + 1;

  return (
    <div style={DISCLOSURE}>
      <button type="button" aria-expanded={open} aria-controls="mando-sources" style={DISCLOSURE_BTN} onClick={() => setChosen(!open)}>
        <span style={{ flex: 1, textAlign: 'left' }}>
          {t('Fuentes')}{sources.length > 0 ? ` · ${t('Fuente {i} de {n}', { i: at || 1, n: sources.length })}` : ''}
        </span>
        <Icon name="chevron-down" size={16} style={{ color: 'var(--text-muted)', transform: open ? 'rotate(180deg)' : 'none', transition: 'transform var(--duration-fast) var(--ease-standard)' }} />
      </button>
      {open && (
        <div id="mando-sources" style={{ paddingTop: 'var(--space-3)' }}>
          <div style={FAILOVER_ROW}>
            <span style={{ fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-primary)', flex: 1 }}>{t('Failover automático')}</span>
            <Toggle checked={!!state?.autoFailover} onChange={(v) => send('set_failover', { on: v }, { autoFailover: v })} label={t('Failover automático')} />
          </div>
          {sources.length > 1 && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 'var(--space-4)' }}>
              {sources.map((s) => (
                <button key={s.idx} type="button" style={sourceChip(s.idx === state.activeIdx)}
                  onClick={() => send('set_source', { idx: s.idx }, { activeIdx: s.idx })}>
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10, fontWeight: 700 }}>{s.type === 'acestream' ? 'ACE' : 'IPTV'}</span>
                  {s.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// "Poner en la TV": the shared search, or — with nothing typed — favourites as a thumbnail grid and
// the recents as rows. Tapping anything sends the TV to that channel (the page's `onOpen`).
function ChannelPicker({ ch, currentId, onOpen, goHome, hasChannel }) {
  const { categories, favorites, recent, epg, nowTitle, isLoading } = ch;
  const [query, setQuery] = useState('');
  const [sentId, setSentId] = useState(null); // transient "enviado" on the channel just sent
  const sentTimer = useRef(null);
  useEffect(() => () => clearTimeout(sentTimer.current), []);

  const q = query.trim();
  const results = useMemo(() => (q ? searchChannels(categories, epg, q) : []), [categories, epg, q]);
  // Recents that are not already a favourite tile above.
  const recents = useMemo(() => {
    const fav = new Set(favorites.map((f) => f.id));
    return recent.filter((it) => !fav.has(it.id)).slice(0, 8);
  }, [favorites, recent]);

  // «enviado» only if the command really entered the TV's queue (send() says so).
  async function open(it) {
    const ok = await onOpen(it);
    if (!ok) return;
    setSentId(it.id);
    clearTimeout(sentTimer.current);
    sentTimer.current = setTimeout(() => setSentId(null), 1800);
  }
  const sentMark = (
    <span style={SENT}><Icon name="check" size={14} /> {t('enviado')}</span>
  );

  return (
    <section style={{ marginTop: 'var(--space-6)', marginBottom: 'var(--space-6)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 'var(--space-4)' }}>
        <h2 style={H2}>{t('Poner en la TV')}</h2>
        <div style={{ flex: 1 }} />
        {hasChannel && (
          <button type="button" style={HOME_LINK} onClick={goHome}>
            <Icon name="home" size={14} /> {t('Inicio de la TV')}
          </button>
        )}
      </div>
      <SearchInput value={query} onChange={(e) => setQuery(e.target.value)} onClear={() => setQuery('')} placeholder={t('Buscar un canal…')} />

      {isLoading && <Skeleton variant="card" style={{ height: 100, marginTop: 'var(--space-4)', borderRadius: 'var(--radius-lg)' }} />}

      {q ? (
        !isLoading && (
          <div data-mando="results" style={{ marginTop: 'var(--space-4)' }}>
            <SearchResults
              results={results}
              query={q}
              limit={20}
              nowTitle={nowTitle}
              onPick={open}
              trailing={(it) => (sentId === it.id ? sentMark : undefined)}
            />
          </div>
        )
      ) : (
        !isLoading && (
          <>
            {favorites.length > 0 && (
              <div style={{ marginTop: 'var(--space-5)' }}>
                <div style={EYEBROW}>{t('Favoritos')}</div>
                <div data-mando="favorites" style={GRID}>
                  {favorites.map((it) => (
                    <ChannelTile
                      key={it.id}
                      channel={it}
                      now={nowTitle(it.id)}
                      active={it.id === currentId}
                      note={sentId === it.id ? t('enviado') : undefined}
                      onClick={() => open(it)}
                    />
                  ))}
                </div>
              </div>
            )}

            {recents.length > 0 && (
              <div style={{ marginTop: 'var(--space-5)' }}>
                <div style={EYEBROW}>{t('Vistos hace poco')}</div>
                <div data-mando="recent" style={LIST_BOX}>
                  {recents.map((it, i) => {
                    const now = nowTitle(it.id);
                    return (
                      <ChannelRow
                        key={it.id}
                        channel={it}
                        sub={[timeAgo(it.watched_at), now && `${t('Ahora')} · ${now}`].filter(Boolean).join(' · ') || undefined}
                        first={i === 0}
                        trailing={sentId === it.id ? sentMark : undefined}
                        onClick={() => open(it)}
                      />
                    );
                  })}
                </div>
              </div>
            )}

            {favorites.length === 0 && recents.length === 0 && (
              <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-muted)', padding: 'var(--space-5) 2px 0' }}>
                {t('Busca un canal por su nombre o por lo que echa, o mira el catálogo entero.')}
              </div>
            )}

            <Link href="/explorar" style={CATALOG_LINK}>
              {t('Ver todo el catálogo')} <Icon name="chevron-right" size={16} />
            </Link>
          </>
        )
      )}
    </section>
  );
}

// ---- styles ----
const PAGE = { maxWidth: 560, margin: '0 auto', padding: 'var(--space-6) var(--gutter-mobile) calc(var(--tabbar-h) + var(--space-9) + env(safe-area-inset-bottom, 0px))' };
const H1 = { fontSize: 'var(--text-xl, 20px)', fontWeight: 'var(--weight-extrabold, 800)', letterSpacing: 'var(--tracking-tight)', color: 'var(--text-primary)', margin: 0 };
const H2 = { fontSize: 'var(--text-md, 16px)', fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)', margin: 0 };
const DEVICE_CHIP = {
  display: 'inline-flex', alignItems: 'center', gap: 8, height: 36, padding: '0 12px', cursor: 'pointer',
  borderRadius: 'var(--radius-pill)', background: 'var(--surface-1)', border: '1px solid var(--border-default)',
  color: 'var(--text-primary)', fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-semibold)',
};
const PICKER = { border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-lg)', padding: 'var(--space-4)', background: 'var(--surface-1)', marginBottom: 'var(--space-5)' };
const PICK_ROW = {
  display: 'flex', alignItems: 'center', gap: 10, width: '100%', padding: '11px 10px', cursor: 'pointer',
  background: 'transparent', border: 'none', borderRadius: 'var(--radius-md)', fontSize: 'var(--text-sm)',
};
const CARD = { border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-xl)', padding: 'var(--space-5)', background: 'var(--surface-1)' };
const EYEBROW = { fontFamily: 'var(--font-mono)', fontSize: 10, fontWeight: 600, color: 'var(--text-muted)', letterSpacing: '.06em', textTransform: 'uppercase', marginBottom: 10 };
const NOW_TITLE = { fontSize: 'var(--text-lg, 18px)', fontWeight: 'var(--weight-extrabold, 800)', color: 'var(--text-primary)', letterSpacing: 'var(--tracking-tight)' };
const PROGRAMME = { marginTop: 4, fontSize: 'var(--text-sm)', color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const DISCLOSURE = { marginTop: 'var(--space-5)', paddingTop: 'var(--space-2)', borderTop: '1px solid var(--border-subtle)' };
const DISCLOSURE_BTN = {
  display: 'flex', alignItems: 'center', gap: 10, width: '100%', minHeight: 44, padding: 0, cursor: 'pointer',
  background: 'transparent', border: 'none', color: 'var(--text-secondary)',
  fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-semibold)', WebkitTapHighlightColor: 'transparent',
};
const FAILOVER_ROW = { display: 'flex', alignItems: 'center', gap: 12 };
const GRID = { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '14px 10px' };
const LIST_BOX = { border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-lg)', overflow: 'hidden', background: 'var(--surface-1)' };
const SENT = { display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 'var(--text-xs)', color: 'var(--text-accent)', flexShrink: 0 };
const CATALOG_LINK = {
  display: 'inline-flex', alignItems: 'center', gap: 4, marginTop: 'var(--space-5)', minHeight: 44,
  color: 'var(--text-accent)', fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-semibold)', textDecoration: 'none',
};
const PASTE_ROW = {
  display: 'flex', alignItems: 'center', gap: 10, width: '100%',
  padding: 'var(--space-4) var(--space-5)',
  background: 'var(--surface-1)', border: '1px solid var(--border-subtle)',
  borderRadius: 'var(--radius-lg)', color: 'var(--text-secondary)', cursor: 'pointer',
  fontSize: 'var(--text-sm)', textAlign: 'left',
};

const VPN_HINT = {
  display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 'var(--space-4)',
  padding: '10px 12px', borderRadius: 'var(--radius-md)', background: 'var(--surface-2)',
  border: '1px solid var(--border-subtle)', fontSize: 'var(--text-xs)', color: 'var(--text-secondary)',
};
const VPN_CTA = {
  display: 'inline-flex', alignItems: 'center', gap: 6, height: 32, padding: '0 13px', cursor: 'pointer',
  borderRadius: 'var(--radius-pill)', border: 'none', background: 'var(--accent)', color: 'var(--on-accent)',
  fontSize: 'var(--text-xs)', fontWeight: 'var(--weight-semibold)', WebkitTapHighlightColor: 'transparent',
};

const HINT = {
  display: 'flex', gap: 8, alignItems: 'flex-start', margin: 'var(--space-4) 2px 0',
  fontSize: 'var(--text-xs)', color: 'var(--text-muted)', lineHeight: 1.5,
};
const HOME_LINK = {
  display: 'inline-flex', alignItems: 'center', gap: 6, background: 'transparent', border: 'none', cursor: 'pointer',
  color: 'var(--text-accent)', fontSize: 'var(--text-xs)', fontWeight: 'var(--weight-semibold)', padding: 0,
};

function sourceChip(active) {
  return {
    display: 'inline-flex', alignItems: 'center', gap: 7, height: 36, padding: '0 13px', cursor: 'pointer',
    borderRadius: 'var(--radius-pill)', fontSize: 'var(--text-xs)', fontWeight: 'var(--weight-semibold)',
    background: active ? 'var(--accent-subtle)' : 'var(--surface-2)',
    color: active ? 'var(--text-accent)' : 'var(--text-primary)',
    border: `1px solid ${active ? 'color-mix(in srgb, var(--accent) 40%, transparent)' : 'var(--border-default)'}`,
    WebkitTapHighlightColor: 'transparent',
  };
}
