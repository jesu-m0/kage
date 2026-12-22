'use client';
import React from 'react';
import { Icon } from './Icon';
import { Badge } from './Badge';
import { ThumbFill } from './ThumbFill';
import { t } from '@/lib/i18n';

// Health chip shown top-left when a channel isn't healthy (Phase 6). Takes precedence over
// the LIVE badge — a "Caído" channel shouldn't also claim "EN DIRECTO". Healthy → no chip.
// No 'flaky'/"Puede fallar": a channel is only flagged when it's truly unusable (all sources down)
// or an admin labelled it — see core/health.js statusOf. A single transient source blip never badges.
const HEALTH_BADGE = {
  down: { variant: 'danger', text: t('Caído') },
  temp_down: { variant: 'danger', text: t('Caído') },
  vpn: { variant: 'outline', text: 'VPN' },
};

// "Funciona": the background prober (api.kage core/prober.js) saw one of the channel's sources
// play in its last check. Same dark pill as "Privado", with a green dot. `workingVia` ('vpn' |
// 'direct') = it only works the OTHER way → "Con VPN" / "Sin VPN" with an amber dot. Only ever a
// positive mark — a channel it couldn't open just shows no pill (it may only broadcast at certain hours).
const VIA = {
  vpn: { text: t('Con VPN'), title: t('Ahora no, pero con la VPN puesta funcionaba') },
  direct: { text: t('Sin VPN'), title: t('Con la VPN no, pero sin ella funcionaba') },
};
const DOT = (bg, glow) => ({ width: 7, height: 7, borderRadius: '50%', background: bg, boxShadow: glow ? `0 0 6px ${bg}` : 'none', margin: '0 1px' });
const PILL = {
  display: 'inline-flex', alignItems: 'center', gap: 5,
  background: 'rgba(13,10,11,0.72)',
  backdropFilter: 'var(--blur-sm)', WebkitBackdropFilter: 'var(--blur-sm)',
  color: 'var(--text-primary)', fontSize: 'var(--text-2xs)', fontWeight: 700,
  letterSpacing: 'var(--tracking-wide)', textTransform: 'uppercase',
  padding: '4px 9px 4px 7px', borderRadius: 'var(--radius-pill)',
};

// Meta-line pieces. Inline (not flex) so the whole line can ellipsize as one.
const DOT_SEP = { margin: '0 7px', opacity: 0.5 };
const NOW_TAG = {
  display: 'inline-block', marginRight: 6, verticalAlign: 1,
  fontFamily: 'var(--font-mono)', fontSize: 9, fontWeight: 700, letterSpacing: '.08em', textTransform: 'uppercase',
  color: 'var(--text-accent)', background: 'var(--accent-subtle)', padding: '2px 6px', borderRadius: 'var(--radius-sm)',
};

/**
 * Catalog channel tile. 16:9 thumbnail with protection gradient, a LIVE, health or
 * "Funciona" badge, channel name, and meta line. Hover lifts; `active` shows the green
 * "currently playing" ring. When `onToggleFavorite` is given, a heart toggle sits
 * in the top-right corner (filled accent when `favorite`). `now` = the programme on air (from the
 * Guía): when given, the line under the name shows it instead of the technical source line.
 * Ported from the Kage Design System (components/media/ChannelCard.jsx).
 */
export function ChannelCard({
  name,
  meta,
  thumbnail,
  source = 'IPTV',
  live = false,
  working = false,
  workingVia = null,
  health = 'ok',
  active = false,
  favorite = false,
  onToggleFavorite,
  creatorHandle,
  now,
  private: isPrivate = false,
  number,
  onClick,
  style = {},
}) {
  const [hover, setHover] = React.useState(false);
  const healthBadge = HEALTH_BADGE[health];

  // The card is a <button>, so the favorite control can't be a nested <button>; it's a
  // role="button" span that stops propagation so it never opens the player.
  const toggleFavorite = (e) => { e.stopPropagation(); onToggleFavorite && onToggleFavorite(); };

  return (
    <button
      onClick={onClick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        display: 'flex',
        flexDirection: 'column',
        // The browser's own <button> style says `align-items: flex-start`, so the text lines
        // below did NOT take the card's width: they were as wide as their text and painted past
        // the card into its neighbour. Stretch makes them the card's width (and ellipsize).
        alignItems: 'stretch',
        gap: 10,
        padding: 0,
        width: '100%',
        minWidth: 0,
        textAlign: 'left',
        background: 'transparent',
        border: 'none',
        cursor: 'pointer',
        transform: hover ? 'translateY(-3px)' : 'none',
        transition: 'transform var(--duration-base) var(--ease-out)',
        WebkitTapHighlightColor: 'transparent',
        ...style,
      }}
    >
      {/* Thumbnail */}
      <div
        style={{
          position: 'relative',
          aspectRatio: '16 / 9',
          width: '100%',
          borderRadius: 'var(--radius-lg)',
          overflow: 'hidden',
          background: 'var(--surface-2)',
          border: `1px solid ${active ? 'var(--accent)' : 'var(--border-subtle)'}`,
          boxShadow: active
            ? 'var(--glow-accent)'
            : hover ? 'var(--shadow-lg)' : 'var(--shadow-sm)',
          transition: 'box-shadow var(--duration-base) var(--ease-out), border-color var(--duration-base) var(--ease-out)',
        }}
      >
        <ThumbFill thumbnail={thumbnail} hover={hover} />

        {/* protection gradient */}
        <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(to top, rgba(13,10,11,0.78) 0%, rgba(13,10,11,0) 52%)', pointerEvents: 'none' }} />

        {/* top row: health/live badge + number */}
        <div style={{ position: 'absolute', top: 10, left: 10, right: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          {healthBadge
            ? <Badge variant={healthBadge.variant}>{healthBadge.text}</Badge>
            : isPrivate
              ? <span style={PILL}>
                  <Icon name="lock" size={11} strokeWidth={2.5} />{t('Privado')}
                </span>
              : working
                ? <span style={PILL} title={t('Comprobado hace poco: al menos una fuente funciona')}>
                    <span style={DOT('var(--accent)', true)} />{t('Funciona')}
                  </span>
                : VIA[workingVia]
                  ? <span style={PILL} title={VIA[workingVia].title}>
                      <span style={DOT('#E0A93B')} />{VIA[workingVia].text}
                    </span>
                  : live ? <Badge variant="live">{t('EN DIRECTO')}</Badge> : <span />}
          {number != null && (
            <span style={{
              fontFamily: 'var(--font-mono)', fontSize: 'var(--text-2xs)', fontWeight: 600,
              color: 'var(--text-primary)', background: 'rgba(13,10,11,0.55)',
              backdropFilter: 'var(--blur-sm)', WebkitBackdropFilter: 'var(--blur-sm)',
              padding: '3px 7px', borderRadius: 'var(--radius-sm)',
            }}>{number}</span>
          )}
        </div>

        {/* hover play affordance. `kage-card-play`: TV mode (styles/tv.css) also shows it
            while the card has D-pad focus — the focused card reads as "OK = play". */}
        <div className="kage-card-play" style={{
          position: 'absolute', inset: 0, display: 'grid', placeItems: 'center',
          opacity: hover || active ? 1 : 0,
          transition: 'opacity var(--duration-base) var(--ease-standard)',
        }}>
          <span style={{
            display: 'grid', placeItems: 'center', width: 48, height: 48,
            borderRadius: '50%', background: 'var(--accent)', color: 'var(--on-accent)',
            boxShadow: 'var(--glow-accent)', paddingLeft: 2,
          }}>
            <Icon name="play" size={20} />
          </span>
        </div>

        {/* favorite toggle (top-right). Always visible when favorited; otherwise dimmed
            until hover. Filled accent heart = favorited.
            `kage-card-fav`: TV mode (styles/tv.css) hides it — a focusable nested inside
            the card button steals the D-pad focus and the card itself never gets it. */}
        {onToggleFavorite && (
          <span
            className="kage-card-fav"
            role="button"
            tabIndex={0}
            aria-pressed={favorite}
            aria-label={favorite ? t('Quitar de favoritos') : t('Añadir a favoritos')}
            onClick={toggleFavorite}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleFavorite(e); } }}
            style={{
              position: 'absolute', top: 10, right: 10, zIndex: 2,
              display: 'grid', placeItems: 'center', width: 34, height: 34,
              borderRadius: '50%', cursor: 'pointer',
              background: 'rgba(13,10,11,0.55)',
              backdropFilter: 'var(--blur-sm)', WebkitBackdropFilter: 'var(--blur-sm)',
              color: favorite ? 'var(--accent)' : 'var(--text-primary)',
              opacity: favorite || hover ? 1 : 0.7,
              transition: 'opacity var(--duration-base) var(--ease-standard), color var(--duration-base) var(--ease-standard)',
            }}
          >
            <Icon name="heart" size={18} fill={favorite ? 'currentColor' : 'none'} />
          </span>
        )}
        {/* The thumbnail carries ONLY the favorite heart. Editing/deleting a channel lives on the
            channel page (/watch/[id]), next to like/share — not as overlay controls on the card. */}
      </div>

      {/* Meta. `minWidth: 0` + `overflow: hidden` on every level: the carousel slot is a fixed
          150 px and a long line ("ACESTREAM • hace 3 días") used to paint past it, over the
          neighbouring card. The line is ONE ellipsized run of text, never a row of flex pieces. */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 3, paddingInline: 2, minWidth: 0, width: '100%', boxSizing: 'border-box', overflow: 'hidden' }}>
        <span style={{
          fontSize: 'var(--text-base)', fontWeight: 'var(--weight-semibold)',
          color: active ? 'var(--text-accent)' : 'var(--text-primary)',
          letterSpacing: 'var(--tracking-tight)',
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        }}>{name}</span>
        {now ? (
          // What's on right now: the thing that actually helps pick a channel. Same quiet "AHORA"
          // tag as NowNext, then the programme, ellipsized.
          <span style={{ display: 'block', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
            <span style={NOW_TAG}>{t('Ahora')}</span>{now}
          </span>
        ) : (
          <span style={{ display: 'block', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>
            <span style={{ textTransform: 'uppercase', letterSpacing: 'var(--tracking-wide)', fontWeight: 600 }}>{source}</span>
            {meta && <><span style={DOT_SEP}>•</span>{meta}</>}
            {creatorHandle && <><span style={DOT_SEP}>•</span><span style={{ color: 'var(--text-accent)' }}>{creatorHandle}</span></>}
          </span>
        )}
      </div>
    </button>
  );
}
