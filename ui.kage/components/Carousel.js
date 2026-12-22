'use client';

import { Icon } from '@/components/ds';
import { t } from '@/lib/i18n';

// A titled horizontal carousel: a section header (title + optional trailing icon, subtitle and
// "Ver todo" link) over a horizontally-scrolling row of cards. Children are the card slots —
// wrap each ChannelCard in a <div className="kage-card-fixed"> so it gets a fixed carousel width.
// Used by Inicio ("Continuar viendo", "Tus canales privados") and each Explorar category row.
export function Carousel({ title, titleIcon, subtitle, onSeeAll, children }) {
  return (
    <section style={{ marginBottom: 'var(--space-9)' }}>
      <SectionHead title={title} titleIcon={titleIcon} subtitle={subtitle} onSeeAll={onSeeAll} />
      <div className="kage-row">{children}</div>
    </section>
  );
}

// The section header on its own (title + optional icon, subtitle and "Ver todo"), so a section
// that is NOT a carousel — Inicio's Favoritos grid — reads exactly like the ones that are.
export function SectionHead({ title, titleIcon, subtitle, onSeeAll }) {
  return (
    <header
      style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        gap: 'var(--space-4)', margin: '0 0 var(--space-5)',
      }}
    >
      <h2
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 9, minWidth: 0,
          fontSize: 'var(--text-lg)', fontWeight: 'var(--weight-bold)',
          letterSpacing: 'var(--tracking-tight)', color: 'var(--text-primary)', margin: 0,
        }}
      >
        {title}
        {titleIcon && <Icon name={titleIcon} size={17} style={{ color: 'var(--text-muted)' }} />}
        {subtitle && (
          <span style={{ fontSize: 'var(--text-sm)', fontWeight: 500, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
            {subtitle}
          </span>
        )}
      </h2>
      {onSeeAll && (
        <button
          onClick={onSeeAll}
          style={{
            display: 'inline-flex', alignItems: 'center', gap: 3, flexShrink: 0,
            background: 'none', border: 'none', cursor: 'pointer',
            color: 'var(--text-secondary)', fontFamily: 'var(--font-sans)', fontSize: 'var(--text-sm)',
          }}
        >
          {t('Ver todo')} <Icon name="chevron-right" size={16} />
        </button>
      )}
    </header>
  );
}
