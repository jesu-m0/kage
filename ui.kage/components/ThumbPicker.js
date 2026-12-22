'use client';

// Miniatura picker: a segmented toggle between FOTO (the bundled /channel-photos/ set, as before)
// and EMOJI (a curated emoji on a curated background color). Used by ChannelEditor for both user
// channels and — when an admin edits a factory channel — catalog channels. Emits a single
// `thumbnail` string upward (''/photo-src/`emoji://<e>?c=<token>`); the live preview in the editor
// renders it via <ThumbFill>. Switching tabs is non-destructive: the current value only changes
// when the user actually picks something, so peeking at the other tab never wipes a choice.
//
// Admins get a third tab, URL: an external image url stored APART from the foto/emoji (adminUrl +
// adminUrlOn, wired by ChannelEditor to the admin-only API fields). While active it's what the
// card shows; when any user re-picks a foto/emoji it deactivates but the url is kept, so it can be
// re-activated here. The tab previews the image and warns — without blocking the save — when the
// link doesn't load (wrong format, dead host…): the card then just paints the empty tile.

import { useState } from 'react';
import { Icon, Toggle } from '@/components/ds';
import { EMOJIS, COLORS, parseThumb, buildEmojiThumb, thumbBg, colorHex } from '@/lib/thumb';
import { t } from '@/lib/i18n';

export default function ThumbPicker({
  value, onChange, photos = [],
  admin = false, adminUrl = '', adminUrlOn = false, onAdminUrl, onAdminUrlOn,
  adminOverrideNote = false,
}) {
  const parsed = parseThumb(value);
  // An admin opening a channel that carries a url lands on the URL tab — that's what they came for.
  const [mode, setMode] = useState(admin && adminUrl ? 'url' : parsed.kind === 'emoji' ? 'emoji' : 'foto');
  // Pending color while no emoji is chosen yet (so the row shows a selection); once an emoji is set,
  // the live color is the one encoded in `value`.
  const [pendColor, setPendColor] = useState(parsed.kind === 'emoji' ? parsed.color : 'c1');

  const curEmoji = parsed.kind === 'emoji' ? parsed.emoji : '';
  const curColor = parsed.kind === 'emoji' ? parsed.color : pendColor;
  const photoSrc = parsed.kind === 'photo' ? parsed.src : '';

  const pickPhoto = (src) => onChange(photoSrc === src ? '' : src);
  const pickEmoji = (e) => onChange(curEmoji === e ? '' : buildEmojiThumb(e, curColor));
  const pickColor = (c) => { setPendColor(c); if (curEmoji) onChange(buildEmojiThumb(curEmoji, c)); };
  const clear = () => onChange('');

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 9 }}>
        <span style={LABEL}>{t('Miniatura')}<span style={{ fontWeight: 500, color: 'var(--text-muted)' }}> · {admin ? t('foto, emoji o URL') : t('foto o emoji')}</span></span>
        {value && <button type="button" style={CLEARBTN} onClick={clear}>{t('Quitar')}</button>}
      </div>

      {/* A non-admin editing a channel whose card shows an admin-pinned image: warn that picking
          another miniatura hides it (it isn't deleted — an admin can bring it back). */}
      {adminOverrideNote && (
        <p style={NOTE_INFO}>
          {t('Este canal muestra una imagen puesta por un admin. Si eliges otra miniatura, esa imagen se dejará de mostrar (no se borra).')}
        </p>
      )}

      {/* FOTO | EMOJI (| URL for admins) toggle */}
      <div style={SEG}>
        <SegOpt on={mode === 'foto'} onClick={() => setMode('foto')}>{t('Foto')}</SegOpt>
        <SegOpt on={mode === 'emoji'} onClick={() => setMode('emoji')}><span style={{ marginRight: 6 }}>😀</span>Emoji</SegOpt>
        {admin && <SegOpt on={mode === 'url'} onClick={() => setMode('url')}>URL</SegOpt>}
      </div>

      {mode === 'url' && admin ? (
        <UrlTab url={adminUrl} on={adminUrlOn} onUrl={onAdminUrl} onOn={onAdminUrlOn} />
      ) : mode === 'foto' ? (
        <div className="kage-photo-grid" style={{ marginTop: 12 }}>
          {photos.map((p) => {
            const on = photoSrc === p.src;
            return (
              <button
                key={p.src}
                type="button"
                onClick={() => pickPhoto(p.src)}
                aria-pressed={on}
                title={p.name}
                style={{ ...TILE, border: on ? '2px solid var(--accent)' : '1px solid var(--border-subtle)', boxShadow: on ? RING : 'none' }}
              >
                <img src={p.src} alt={p.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                {on && <span style={CHK}><Icon name="check" size={12} strokeWidth={3} /></span>}
              </button>
            );
          })}
          {/* Subir — diferido (TODO: subida de foto propia). */}
          <button type="button" disabled title={t('Subir foto · próximamente')} style={{ ...TILE, ...UP }}>
            <Icon name="plus" size={18} />
            <span style={{ fontSize: 10 }}>{t('Subir')}</span>
          </button>
          {photos.length === 0 && (
            <span style={{ gridColumn: '1 / -1', fontSize: 'var(--text-xs)', color: 'var(--text-muted)', marginTop: 4 }}>
              {t('Todavía no hay fotos en el set — se irán añadiendo. Puedes usar un emoji o dejarla vacía.')}
            </span>
          )}
        </div>
      ) : (
        <div style={{ marginTop: 12 }}>
          {/* Emoji set */}
          <div className="kage-emoji-grid">
            {EMOJIS.map((e) => {
              const on = curEmoji === e;
              return (
                <button
                  key={e}
                  type="button"
                  onClick={() => pickEmoji(e)}
                  aria-pressed={on}
                  style={{ ...EMOJI_TILE, border: on ? '2px solid var(--accent)' : '1px solid var(--border-subtle)', background: on ? 'var(--surface-3)' : 'var(--surface-1)', boxShadow: on ? RING : 'none' }}
                >
                  <span style={{ fontSize: 22, lineHeight: 1 }}>{e}</span>
                </button>
              );
            })}
          </div>

          {/* Color set */}
          <div style={{ marginTop: 14 }}>
            <span style={{ ...LABEL, fontSize: 'var(--text-xs)', marginBottom: 8 }}>{t('Color de fondo')}</span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 9 }}>
              {COLORS.map((c) => {
                const on = curColor === c.token;
                return (
                  <button
                    key={c.token}
                    type="button"
                    onClick={() => pickColor(c.token)}
                    aria-pressed={on}
                    title={c.name}
                    style={{
                      width: 34, height: 34, borderRadius: '50%', cursor: 'pointer', padding: 0,
                      background: thumbBg(c.token),
                      border: on ? '2px solid var(--text-primary)' : '1px solid rgba(255,255,255,0.12)',
                      boxShadow: on ? `0 0 0 3px color-mix(in srgb, ${colorHex(c.token)} 35%, transparent)` : 'none',
                      display: 'grid', placeItems: 'center',
                    }}
                  >
                    {on && <Icon name="check" size={15} strokeWidth={3} style={{ color: '#fff' }} />}
                  </button>
                );
              })}
            </div>
            {!curEmoji && (
              <p style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)', marginTop: 11, lineHeight: 1.5 }}>
                {t('Elige un emoji y un color. El emoji va sobre una placa oscura, así el color no interfiere.')}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// URL tab (admins). The input takes any pasted url; a live 16:9 preview tries to LOAD it — the
// only real test of "is this an image" — and shows a warning when it doesn't, without blocking the
// save (the card degrades to the empty tile, see ThumbFill). The Toggle drives adminUrlOn: active
// → the image replaces the foto/emoji everywhere; inactive → the url is kept but not shown.
function UrlTab({ url, on, onUrl, onOn }) {
  const trimmed = (url || '').trim();
  const validScheme = /^https?:\/\//i.test(trimmed);
  return (
    <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <input
        className="kage-field-input"
        type="url"
        inputMode="url"
        value={url}
        maxLength={500}
        placeholder="https://…/logo.png"
        onChange={(e) => onUrl(e.target.value)}
        style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--text-sm)' }}
      />
      {trimmed && !validScheme && (
        <p style={NOTE_WARN}>{t('La URL debe empezar por http:// o https://')}</p>
      )}

      {validScheme && <UrlImagePreview key={trimmed} src={trimmed} />}

      {trimmed && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Toggle checked={on} onChange={onOn} label={t('Mostrar esta imagen')} />
          <span style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
            {on ? t('Activa — se muestra en lugar de la foto/emoji.') : t('Desactivada — la URL se guarda pero no se muestra.')}
          </span>
        </div>
      )}

      <p style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)', lineHeight: 1.5, margin: 0 }}>
        {t('Si alguien elige otra miniatura para este canal, esta imagen se desactiva sola — la URL no se pierde y puedes reactivarla aquí.')}
      </p>
    </div>
  );
}

// Tries to load the url as an image and reports what happened. Keyed by src from the parent, so a
// corrected url starts a fresh attempt.
function UrlImagePreview({ src }) {
  const [state, setState] = useState('loading'); // loading | ok | error
  return (
    <div>
      <div style={URLPREV}>
        {state !== 'error' && (
          <img
            src={src}
            alt=""
            onLoad={() => setState('ok')}
            onError={() => setState('error')}
            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', opacity: state === 'ok' ? 1 : 0 }}
          />
        )}
        {state !== 'ok' && (
          <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>
            {state === 'loading' ? t('Cargando imagen…') : <Icon name="alert" size={18} />}
          </span>
        )}
      </div>
      {state === 'error' && (
        <p style={{ ...NOTE_WARN, marginTop: 8 }}>
          {t('No se ha podido cargar la imagen — puede que el enlace no sea una imagen o el formato no valga. Se puede guardar igualmente, pero la tarjeta saldrá vacía.')}
        </p>
      )}
    </div>
  );
}

function SegOpt({ on, onClick, children }) {
  return (
    <button type="button" onClick={onClick} style={{
      flex: 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
      padding: 9, border: 'none', borderRadius: 'var(--radius-sm)', cursor: 'pointer',
      fontFamily: 'var(--font-sans)', fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-semibold)',
      background: on ? 'var(--accent)' : 'transparent', color: on ? 'var(--on-accent)' : 'var(--text-secondary)',
      transition: 'background var(--duration-fast) var(--ease-standard), color var(--duration-fast) var(--ease-standard)',
    }}>{children}</button>
  );
}

const LABEL = { display: 'block', fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-bold)', color: 'var(--text-secondary)', letterSpacing: 'var(--tracking-tight)' };
const CLEARBTN = { background: 'transparent', border: 'none', color: 'var(--text-muted)', fontSize: 'var(--text-xs)', fontWeight: 600, cursor: 'pointer', padding: '2px 4px', fontFamily: 'var(--font-sans)' };
const SEG = { display: 'flex', background: 'var(--bg-app)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-md)', padding: 4, gap: 4 };
const TILE = { position: 'relative', aspectRatio: '1', borderRadius: 'var(--radius-md)', overflow: 'hidden', padding: 0, background: 'var(--surface-2)', cursor: 'pointer', WebkitTapHighlightColor: 'transparent' };
const UP = { display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 4, border: '1.5px dashed var(--border-default)', background: 'transparent', color: 'var(--text-muted)', cursor: 'not-allowed' };
const CHK = { position: 'absolute', right: 6, bottom: 6, width: 20, height: 20, borderRadius: '50%', background: 'var(--accent)', color: 'var(--on-accent)', display: 'grid', placeItems: 'center' };
const RING = '0 0 0 3px color-mix(in srgb, var(--accent) 20%, transparent)';
const EMOJI_TILE = { display: 'grid', placeItems: 'center', aspectRatio: '1', borderRadius: 'var(--radius-md)', cursor: 'pointer', padding: 0, WebkitTapHighlightColor: 'transparent' };
const NOTE_INFO = { fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', lineHeight: 1.5, margin: '0 0 10px', padding: '9px 12px', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-md)', background: 'var(--surface-1)' };
const NOTE_WARN = { fontSize: 'var(--text-xs)', color: '#E0A93B', lineHeight: 1.5, margin: 0 };
const URLPREV = { position: 'relative', aspectRatio: '16 / 9', maxWidth: 280, borderRadius: 'var(--radius-md)', overflow: 'hidden', border: '1px solid var(--border-subtle)', background: 'var(--surface-2)', display: 'grid', placeItems: 'center' };
