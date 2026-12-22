'use client';

// Guía hero — the featured band on top of /guia, in the Home Hi-fi's hero language
// (image + dark wash + eyebrow badge + big title + CTAs). Shows ONE or TWO programme
// slots: two halves side by side on desktop, stacked on mobile. What goes in the slots
// (señalados en directo > próximo señalado > último canal visto) is the page's job —
// this component only renders what it's given.

import { useState } from 'react';
import { Badge, Button, Icon, ThumbFill } from '@/components/ds';
import { clock as fmtTime, localeOf, t } from '@/lib/i18n';

// "EMPIEZA · 21:30" for a future slot — or MAÑANA / weekday when it isn't today.
function startLabel(start, now) {
  const d = new Date(start);
  const n = new Date(now);
  const time = fmtTime(start);
  if (d.toDateString() === n.toDateString()) return `${t('Empieza')} · ${time}`;
  const tomorrow = new Date(n);
  tomorrow.setDate(n.getDate() + 1);
  if (d.toDateString() === tomorrow.toDateString()) return `${t('Mañana')} · ${time}`;
  return `${d.toLocaleDateString(localeOf(),{ weekday: 'short' }).replace('.', '')} · ${time}`;
}

// One slot: { channel, prog, live, mark, day?, guide? } — mark is null for the last-watched
// fallback; `day` = a channel destacado for the rest of the day («Destacar hoy»), whose `prog` is
// what's on now if the channel has a guide (`guide`) or just the channel's name if it hasn't.
function HeroCard({ slot, single, now, onPlay, onUnmark }) {
  const [hover, setHover] = useState(false);
  const { channel, prog, live, mark, day, guide } = slot;

  return (
    <div
      className={`kg-ghero-card${single ? ' single' : ''}`}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <div style={{ position: 'absolute', inset: 0 }}>
        <ThumbFill thumbnail={channel.thumbnail} hover={hover} emptyIconSize={44} />
      </div>
      <div className="kg-ghero-ovl" />
      <div className="kg-ghero-body">
        {day && !guide ? (
          // Solid, not outline: a channel thumbnail can be any colour (outline vanished on yellow).
          <Badge variant="neutral" style={{ background: 'rgba(13,10,11,.78)', color: 'var(--text-accent)' }}>{t('Destacado hoy')}</Badge>
        ) : live ? (
          <Badge variant="live">{t('En directo')}</Badge>
        ) : (
          <Badge variant="outline">{startLabel(prog.start, now)}</Badge>
        )}
        <h2 className="kg-ghero-title">{prog.title}</h2>
        <div className="kg-ghero-meta">
          {day && !guide
            ? (channel.description || t('Lo has destacado para hoy'))
            : <>{channel.title} · {fmtTime(prog.start)}–{fmtTime(prog.stop)}</>}
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <Button icon="play" size={single ? 'md' : 'sm'} onClick={() => onPlay(channel.id)}>
            {live ? t('Reproducir') : t('Ver canal')}
          </Button>
          {mark && onUnmark && (
            <button className="kg-ghero-glass" onClick={() => onUnmark(mark)}>
              <Icon name="star" size={15} style={{ color: 'var(--text-accent)' }} />
              {day ? t('Quitar destacado') : t('Quitar del hero')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export default function GuiaHero({ slots, now, onPlay, onUnmark }) {
  if (!slots || !slots.length) return null;
  const single = slots.length === 1;

  return (
    <div className={`kg-ghero${single ? '' : ' two'}`}>
      {slots.map((slot) => (
        <HeroCard
          key={`${slot.channel.id}:${slot.mark ? slot.mark.start : slot.prog.start}`}
          slot={slot}
          single={single}
          now={now}
          onPlay={onPlay}
          onUnmark={onUnmark}
        />
      ))}
      <style>{`
        .kg-ghero { display: grid; grid-template-columns: 1fr; gap: 12px; }
        .kg-ghero-card {
          position: relative; overflow: hidden; border-radius: var(--radius-xl);
          border: 1px solid var(--border-subtle); box-shadow: var(--shadow-lg);
          aspect-ratio: 16 / 10; background: var(--surface-1);
        }
        .kg-ghero.two .kg-ghero-card { aspect-ratio: 2 / 1; }
        /* Dark wash so the text always reads over any thumbnail. */
        .kg-ghero-ovl {
          position: absolute; inset: 0; pointer-events: none;
          background: linear-gradient(0deg, rgba(13,10,11,.94) 8%, rgba(13,10,11,.42) 58%, rgba(13,10,11,.08) 100%);
        }
        .kg-ghero-body {
          position: absolute; inset: 0; display: flex; flex-direction: column;
          align-items: flex-start; justify-content: flex-end; gap: 10px; padding: 18px;
        }
        .kg-ghero-title {
          margin: 0; color: var(--text-primary); font-size: 19px; font-weight: 800;
          letter-spacing: var(--tracking-tighter); line-height: 1.12;
          display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
        }
        .kg-ghero-meta { color: var(--text-secondary); font-size: var(--text-xs); margin-bottom: 4px; }
        .kg-ghero-glass {
          display: inline-flex; align-items: center; gap: 8px; height: 36px; padding: 0 14px;
          border: 1px solid rgba(243,239,245,.18); border-radius: var(--radius-md);
          background: rgba(13,10,11,.5); backdrop-filter: blur(8px);
          color: var(--text-primary); font-family: var(--font-sans);
          font-size: var(--text-sm); font-weight: 600; cursor: pointer; white-space: nowrap;
        }
        @media (min-width: 768px) {
          .kg-ghero { gap: 16px; }
          .kg-ghero.two { grid-template-columns: 1fr 1fr; }
          .kg-ghero-card { border-radius: var(--radius-2xl); aspect-ratio: 23 / 8; }
          .kg-ghero.two .kg-ghero-card { aspect-ratio: 21 / 10; }
          .kg-ghero-body { padding: 26px 30px; gap: 12px; }
          .kg-ghero-title { font-size: 24px; }
          .kg-ghero-card.single .kg-ghero-title { font-size: 34px; max-width: 620px; }
          .kg-ghero-meta { font-size: var(--text-sm); }
          .kg-ghero-card.single .kg-ghero-ovl {
            background: linear-gradient(90deg, rgba(13,10,11,.93) 0%, rgba(13,10,11,.55) 46%, rgba(13,10,11,.08) 100%);
          }
          .kg-ghero-glass { height: 44px; padding: 0 18px; font-size: var(--text-base); }
        }
      `}</style>
    </div>
  );
}
