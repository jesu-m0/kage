'use client';

// La parrilla de la Guía (wireframe "Guía EPG"): filas canal × eje de horas, bloques
// posicionados por su horario real y una línea vertical AHORA que avanza con el reloj.
// Regla y filas comparten UN scroll horizontal; la anchura de una hora vive en la custom
// property --epg-ph (y la columna de canal en --epg-ch), so every position is a CSS
// calc() and the whole grid resizes between mobile and desktop without JS measurements.
// The page owns the data (sections → channels → programmes) and the window; this
// component only lays it out and reports clicks (block → onProgram, channel → onChannel).

import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { Icon, ThumbFill } from '@/components/ds';
import { clock as fmtTime, t } from '@/lib/i18n';

const HOUR = 3600 * 1000;
const fold = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

// hours → a CSS length on the hour scale
const w = (hours) => `calc(var(--epg-ph) * ${hours})`;

function Block({ ch, p, now, windowStart, windowEnd, marked, highlight, onProgram }) {
  const start = Math.max(p.start, windowStart);
  const stop = Math.min(p.stop, windowEnd);
  if (stop <= start) return null;
  const live = p.start <= now && now < p.stop;
  const past = p.stop <= now;
  const cls = ['kg-epg-block', live && 'live', past && 'past', marked && 'marked', highlight && 'hl']
    .filter(Boolean)
    .join(' ');
  return (
    <div
      role="button"
      tabIndex={0}
      className={cls}
      style={{ left: w((start - windowStart) / HOUR), width: `max(${w((stop - start) / HOUR)} - 4px, 34px)` }}
      onClick={() => onProgram(ch, p)}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onProgram(ch, p); } }}
    >
      <span className="kg-epg-bt">
        {marked && <Icon name="star" size={11} style={{ color: 'var(--text-accent)', flexShrink: 0 }} />}
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.title}</span>
      </span>
      <span className="kg-epg-bh">{fmtTime(p.start)}–{fmtTime(p.stop)}</span>
    </div>
  );
}

const GuiaTimeline = forwardRef(function GuiaTimeline(
  { sections, now, windowStart, windowEnd, markedKeys, query, onProgram, onChannel },
  ref
) {
  const scrollerRef = useRef(null);
  const cornerRef = useRef(null);
  const didAutoScroll = useRef(false);

  const totalHours = Math.max(1, (windowEnd - windowStart) / HOUR);
  const nowH = (now - windowStart) / HOUR;
  const ticks = [];
  for (let i = 0; i <= Math.floor(totalHours); i += 1) {
    ticks.push({ i, label: fmtTime(windowStart + i * HOUR) });
  }

  // Put the AHORA line at ~1/5 of the viewport (a bit of past for context, the future ahead).
  const scrollToNow = (smooth = true) => {
    const scroller = scrollerRef.current;
    const corner = cornerRef.current;
    if (!scroller || !corner) return;
    const ph = (scroller.scrollWidth - corner.offsetWidth) / totalHours;
    const target = corner.offsetWidth + nowH * ph - scroller.clientWidth * 0.2;
    scroller.scrollTo({ left: Math.max(0, target), behavior: smooth ? 'smooth' : 'auto' });
  };
  useImperativeHandle(ref, () => ({ scrollToNow }));

  // First paint with data → jump to now (no animation).
  useEffect(() => {
    if (didAutoScroll.current || !sections.length) return;
    didAutoScroll.current = true;
    scrollToNow(false);
  });

  return (
    <div className="kg-epg" ref={scrollerRef}>
      <div className="kg-epg-canvas" style={{ width: `calc(var(--epg-ch) + ${w(totalHours)})` }}>
        {/* time ruler */}
        <div className="kg-epg-ruler">
          <div className="kg-epg-corner" ref={cornerRef}>{t('Canal')}</div>
          <div className="kg-epg-ruler-lane" style={{ width: w(totalHours) }}>
            {ticks.map((tick) => (
              <span key={tick.i} className="kg-epg-tick" style={{ left: w(tick.i) }}>{tick.label}</span>
            ))}
          </div>
        </div>

        {sections.map((sec) => (
          <div key={sec.name}>
            {sec.name && (
              <div className="kg-epg-secrow">
                <span className="kg-epg-secname">{sec.name}</span>
              </div>
            )}
            {sec.items.map((ch) => {
              const progs = ch.programs.filter((p) => p.stop > windowStart && p.start < windowEnd);
              return (
                <div key={ch.id} className="kg-epg-row">
                  <div
                    role="button"
                    tabIndex={0}
                    className="kg-epg-ch"
                    onClick={() => onChannel(ch)}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onChannel(ch); } }}
                  >
                    <div className="kg-epg-thumb"><ThumbFill thumbnail={ch.thumbnail} emptyIconSize={14} /></div>
                    <span className="kg-epg-chname">{ch.title}</span>
                  </div>
                  <div className="kg-epg-lane" style={{ width: w(totalHours) }}>
                    {progs.length ? (
                      progs.map((p) => (
                        <Block
                          key={p.start}
                          ch={ch}
                          p={p}
                          now={now}
                          windowStart={windowStart}
                          windowEnd={windowEnd}
                          marked={markedKeys.has(`${ch.id}:${p.start}`)}
                          highlight={!!query && fold(p.title).includes(query)}
                          onProgram={onProgram}
                        />
                      ))
                    ) : (
                      <span className="kg-epg-empty">{t('Sin programación en la guía')}</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ))}

        {/* AHORA — advances with the (server-corrected) clock */}
        {now >= windowStart && now <= windowEnd && (
          <div className="kg-epg-now" style={{ left: `calc(var(--epg-ch) + ${w(nowH)})` }}>
            <span className="kg-epg-now-dot" />
          </div>
        )}
      </div>

      <style>{`
        .kg-epg {
          --epg-ph: 150px; --epg-ch: 118px;
          overflow-x: auto; border: 1px solid var(--border-subtle);
          border-radius: var(--radius-lg);
        }
        @media (min-width: 768px) { .kg-epg { --epg-ph: 220px; --epg-ch: 200px; } }
        .kg-epg-canvas { position: relative; }

        .kg-epg-ruler { display: flex; border-bottom: 1px solid var(--border-subtle); }
        .kg-epg-corner {
          position: sticky; left: 0; z-index: 3; flex: 0 0 var(--epg-ch);
          padding: 9px 12px; background: var(--surface-1);
          font-size: var(--text-2xs); font-weight: 700; letter-spacing: var(--tracking-wider);
          text-transform: uppercase; color: var(--text-muted);
          border-right: 1px solid var(--border-subtle);
        }
        .kg-epg-ruler-lane { position: relative; flex: 0 0 auto; background: var(--surface-1); }
        .kg-epg-tick {
          position: absolute; top: 9px; padding-left: 8px;
          font-family: var(--font-mono); font-size: var(--text-2xs); color: var(--text-muted);
          border-left: 1px solid var(--border-default); line-height: 1.4; height: 60%;
        }

        .kg-epg-secrow { padding: 10px 0 4px; }
        .kg-epg-secname {
          position: sticky; left: 12px; display: inline-block;
          font-size: var(--text-xs); font-weight: 700; letter-spacing: var(--tracking-wide);
          text-transform: uppercase; color: var(--text-secondary);
        }

        .kg-epg-row { display: flex; align-items: stretch; }
        .kg-epg-ch {
          position: sticky; left: 0; z-index: 2; flex: 0 0 var(--epg-ch);
          display: flex; align-items: center; gap: 9px; padding: 8px 10px;
          background: var(--bg-app); border-right: 1px solid var(--border-subtle);
          cursor: pointer; min-width: 0;
        }
        .kg-epg-ch:hover .kg-epg-chname { color: var(--text-accent); }
        .kg-epg-thumb {
          position: relative; width: 40px; height: 24px; flex-shrink: 0; overflow: hidden;
          border-radius: var(--radius-sm); background: var(--surface-2);
          border: 1px solid var(--border-subtle);
        }
        .kg-epg-chname {
          font-size: var(--text-xs); font-weight: 700; color: var(--text-primary);
          letter-spacing: var(--tracking-tight); overflow: hidden; text-overflow: ellipsis;
          white-space: nowrap; transition: color var(--duration-fast) var(--ease-standard);
        }

        .kg-epg-lane {
          position: relative; flex: 0 0 auto; height: 56px;
          background: repeating-linear-gradient(90deg,
            transparent 0, transparent calc(var(--epg-ph) - 1px),
            var(--border-subtle) calc(var(--epg-ph) - 1px), var(--border-subtle) var(--epg-ph));
        }
        .kg-epg-block {
          position: absolute; top: 4px; bottom: 4px; overflow: hidden; cursor: pointer;
          display: flex; flex-direction: column; justify-content: center; gap: 2px;
          padding: 4px 9px; border-radius: var(--radius-md);
          background: var(--surface-1); border: 1px solid var(--border-subtle);
          transition: background var(--duration-fast) var(--ease-standard);
        }
        .kg-epg-block:hover { background: var(--surface-2); }
        .kg-epg-block.live {
          background: color-mix(in srgb, var(--accent) 14%, var(--surface-1));
          border-color: color-mix(in srgb, var(--accent) 45%, transparent);
        }
        .kg-epg-block.live:hover { background: color-mix(in srgb, var(--accent) 22%, var(--surface-1)); }
        .kg-epg-block.past { opacity: 0.5; }
        .kg-epg-block.marked { border-color: color-mix(in srgb, var(--accent) 60%, transparent); }
        .kg-epg-block.hl { box-shadow: 0 0 0 1.5px var(--accent); }
        .kg-epg-bt {
          display: flex; align-items: center; gap: 5px; min-width: 0;
          font-size: var(--text-xs); font-weight: 600; color: var(--text-primary);
        }
        .kg-epg-block.past .kg-epg-bt { font-weight: 500; }
        .kg-epg-bh { font-family: var(--font-mono); font-size: 10px; color: var(--text-muted); white-space: nowrap; }

        .kg-epg-empty {
          position: sticky; left: calc(var(--epg-ch) + 12px); display: inline-block;
          padding: 18px 0; font-size: var(--text-xs); color: var(--text-muted);
        }

        .kg-epg-now {
          position: absolute; top: 34px; bottom: 0; width: 2px; z-index: 1; pointer-events: none;
          background: var(--accent); box-shadow: 0 0 8px color-mix(in srgb, var(--accent) 60%, transparent);
        }
        .kg-epg-now-dot {
          position: absolute; top: -3px; left: 50%; transform: translateX(-50%);
          width: 8px; height: 8px; border-radius: 50%; background: var(--accent);
        }
      `}</style>
    </div>
  );
});

export default GuiaTimeline;
