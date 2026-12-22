'use client';

// Crear / editar canal — the focused, full-page editor (replaces the old AddChannelModal). It
// mirrors the "Kage Crear canal" Hi-fi: a form (nombre, categoría, idioma, foto del set, fuentes
// con tipo autodetectado + calidad/idioma opcionales, visibilidad) next to a LIVE preview of the
// resulting card. Desktop lays the preview in a sticky right panel; mobile drops it below
// "Visibilidad" with a sticky "Guardar" at the bottom.
//
// Wiring: title / category / thumbnail / visibility and the per-source { url, language, quality }
// all go to the api.kage user-channel routes. Admins additionally manage a "miniatura por URL"
// (adminThumbUrl/adminThumbActive — see ThumbPicker's URL tab): an external image that, while
// active, replaces the foto/emoji on every card; a non-admin re-picking the miniatura deactivates
// it server-side without losing the url. Admins also map the channel to the Guía here (EpgPicker →
// `epgId`, an XMLTV channel id): that mapping is what makes /guia and the watch page's
// AHORA/LUEGO strip show programming for this channel. The API refuses epgId from non-admins. In edit mode sources are fully editable too: each
// existing source shows its history (fallos / último intento) and can be re-labelled, replaced or
// removed, plus new links added. The backend never returns a source's url (origins stay server-side),
// so a kept source is referenced by index ({ keep: i }) and only a REPLACE re-enters a url — which
// resets that source's history (PATCH → health.remapSourcesHealth). Untouched sources keep theirs.
// Photo upload (the "Subir" tile) is deferred — TODO, see public/channel-photos/README.md.

import { useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import useSWR, { useSWRConfig } from 'swr';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Icon, Button, RoseMark, LANG_NAMES, ThumbFill } from '@/components/ds';
import ThumbPicker from '@/components/ThumbPicker';
import EpgPicker from '@/components/EpgPicker';
import { timeAgo } from '@/lib/time';
import { t, tp, tx } from '@/lib/i18n';

// Stored as written here (it's the section's id); shown through t().
const CATEGORIES = ['Deportes', 'Películas', 'Series', 'Noticias', 'Infantil', 'Música', 'Documentales', 'Cultura', 'Generalista', 'Entretenimiento', 'Estilo de vida', 'Otros'];
const QUALITIES = ['4K', '1080p', '720p', '480p', 'SD'];
const LANG_OPTIONS = Object.entries(LANG_NAMES); // [['es','Español'], …]

const fetcher = (path) => api(path);
const ft = (n) => tp(n, '{n} fuente', '{n} fuentes');

// Client-side guess of a source's type from its url, for the badge + "Detección" panel ("el tipo
// lo detectamos"). The backend re-classifies and validates authoritatively on save.
function detectType(url) {
  const s = (url || '').trim();
  if (!s) return null;
  if (/^acestream:\/\//i.test(s) || /^[0-9a-f]{40}$/i.test(s)) return 'ACE';
  if (/^https?:\/\//i.test(s)) return 'IPTV';
  return null;
}

export default function ChannelEditor({ photos = [], channelId = null, catalog = false }) {
  // Edit mode loads the existing channel; each source arrives url-free but with its history.
  const { data, error: loadError, isLoading } = useSWR(channelId ? `/channels/${channelId}` : null, fetcher);
  const channel = data?.channel || null;

  if (channelId && isLoading) return <EditorShell><CenterNote>{t('Cargando canal…')}</CenterNote></EditorShell>;
  if (channelId && (loadError || !channel)) {
    return <EditorShell><CenterNote tone="error">{t('No hemos podido cargar este canal.')}</CenterNote></EditorShell>;
  }
  // Remount the form per channel id so initial state is derived cleanly from the loaded channel.
  return <EditorForm key={channelId || 'new'} photos={photos} channel={channel} catalog={catalog} />;
}

function EditorForm({ photos, channel, catalog = false }) {
  const editing = !!channel;
  // Admin editing/creating a FACTORY (catalog) channel vs a user channel. Catalog channels are
  // inherently public (no visibility toggle), carry a free-text section `category` + a `description`,
  // and save through the /admin/catalog routes.
  const isCatalog = editing ? channel.origin === 'system' : catalog;
  const router = useRouter();
  const { mutate } = useSWRConfig();
  const { user, info } = useAuth();
  const isAdmin = user?.role === 'admin';
  // Private channels are optional in the backend (PRIVATE_CHANNELS); one that doesn't say has them.
  const canHide = info?.privateChannels !== false;

  // Catalog section names for the picker (only fetched in catalog mode).
  const { data: catCats } = useSWR(isCatalog ? '/admin/catalog/categories' : null, fetcher);
  const catalogCategories = catCats?.categories || [];

  const [title, setTitle] = useState(channel?.title || '');
  const [category, setCategory] = useState(channel?.category || '');
  const [description, setDescription] = useState(channel?.description || '');
  // Channel-level language: in create it seeds sources that don't set their own. Defaults to the
  // channel's first source language when editing (each source also has its own editable chip).
  const [channelLang, setChannelLang] = useState(channel?.sources?.[0]?.language || '');
  // The channel's `thumbnail` is the EFFECTIVE one (an active admin url wins); the picker edits the
  // base foto/emoji, which rides apart as `thumbnail_base` whenever an admin url exists.
  const origBase = channel ? (channel.thumbnail_base !== undefined ? channel.thumbnail_base : (channel.thumbnail || '')) : '';
  const [thumbnail, setThumbnail] = useState(origBase);
  // Miniatura por URL (solo admins). Stored apart from the foto/emoji: when another user changes
  // the miniatura the url deactivates but is kept, so an admin can re-activate it here.
  const [adminUrl, setAdminUrl] = useState(channel?.admin_thumb?.url || '');
  const [adminUrlOn, setAdminUrlOn] = useState(!!channel?.admin_thumb?.active);
  // Guía (EPG) mapping — the XMLTV channel id this channel's programming comes from ('' = none).
  const [epgId, setEpgId] = useState(channel?.epg_id || '');
  const [visibility, setVisibility] = useState(channel?.visibility || (canHide ? 'private' : 'public'));

  // Stable keys for source rows so removing one mid-list doesn't reassociate inputs.
  const idRef = useRef(0);
  const nextId = () => { idRef.current += 1; return idRef.current; };
  // A source slot. `keepIdx` is the existing source's declared index (null for a brand-new one);
  // a kept slot has no url (the backend never sent it) and shows its history. `replacing` reveals a
  // url input on a kept slot — pasting a new link resets that source's history on save.
  const newSlot = () => ({ _id: nextId(), keepIdx: null, type: null, url: '', language: '', quality: '', replacing: false });
  const [sources, setSources] = useState(() => (editing
    ? (channel.sources || []).map((s, i) => ({
        _id: nextId(), keepIdx: i, type: s.type, label: s.label || null,
        language: s.language || '', quality: s.quality || '', url: '', replacing: false,
        fail_streak: s.fail_streak || 0, last_attempt_at: s.last_attempt_at || null, archived: !!s.archived,
      }))
    : [newSlot()]));

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [warning, setWarning] = useState(null); // soft duplicate (409)

  const dirty = () => { if (error) setError(null); if (warning) setWarning(null); };
  // Typing the first character of a url turns it on (that's why you're typing it); emptying the
  // field turns it off (nothing left to show). The Toggle in the picker overrides either way.
  const changeAdminUrl = (u) => {
    if (u.trim() && !adminUrl.trim()) setAdminUrlOn(true);
    else if (!u.trim()) setAdminUrlOn(false);
    setAdminUrl(u);
    dirty();
  };
  const setSource = (i, patch) => { setSources((arr) => arr.map((s, k) => (k === i ? { ...s, ...patch } : s))); dirty(); };
  const addSource = () => { setSources((arr) => [...arr, newSlot()]); dirty(); };
  const removeSource = (i) => { setSources((arr) => arr.filter((_, k) => k !== i)); dirty(); };
  const replaceSource = (i) => setSource(i, { replacing: true, url: '' });   // kept → re-enter a url (resets history)
  const cancelReplace = (i) => setSource(i, { replacing: false, url: '' });

  // A slot keeps its existing source when it's kept and not being replaced; otherwise it needs a url.
  const isKept = (s) => s.keepIdx != null && !s.replacing;

  // Create-mode detection list (only new urls). Final source count drives the live preview.
  const filled = useMemo(() => sources.filter((s) => s.url.trim()), [sources]);
  const sourceCount = useMemo(() => sources.filter((s) => isKept(s) || s.url.trim()).length, [sources]);

  async function submit(force = false) {
    if (busy) return;
    const name = title.trim();
    if (!name) { setError(t('Ponle un nombre al canal.')); return; }
    if (isCatalog && !category.trim()) { setError(t('Elige una categoría.')); return; }

    // A kept-but-being-replaced slot left empty is a half-finished edit — make the user finish it.
    if (sources.some((s) => s.keepIdx != null && s.replacing && !s.url.trim())) {
      setError(t('Pega el enlace nuevo o cancela el reemplazo.')); return;
    }
    const clean = sources
      .map((s) => (isKept(s)
        ? { keep: s.keepIdx, language: s.language || null, quality: s.quality || null }
        : (s.url.trim() ? { url: s.url.trim(), language: s.language || channelLang || null, quality: s.quality || null } : null)))
      .filter(Boolean);
    if (!clean.length) { setError(editing ? t('Un canal necesita al menos una fuente.') : t('Añade al menos una fuente.')); return; }

    setBusy(true);
    setError(null);
    try {
      // Navegación tras guardar. Al EDITAR, este editor se empujó SOBRE /watch/[id], así que volvemos
      // con router.back() (los datos ya se revalidaron arriba) y el formulario sale del historial — el
      // botón "Volver" de /watch lleva entonces a Inicio/Explorar y no de vuelta a este formulario. Al
      // CREAR usamos router.replace para cambiar el formulario por la página del canal nuevo (mismo
      // efecto: el formulario no queda en el historial).
      // Miniatura por URL + mapeo de la Guía — only an admin's save carries these fields (the API
      // refuses them from anyone else). Sent explicitly on every admin save so the backend never
      // has to guess: the picker's state IS the stored state ('' unmaps the EPG).
      const adminFields = isAdmin ? { adminThumbUrl: adminUrl.trim(), adminThumbActive: adminUrlOn && !!adminUrl.trim(), epgId } : {};
      if (isCatalog) {
        // Admin: factory catalog channel. Saved via the /admin/catalog routes (no visibility; carries
        // a section category + description). Editor reuse keeps the same source/duplicate handling.
        const body = { title: name, category, description: description || '', thumbnail: thumbnail || '', ...adminFields, sources: clean, force };
        if (editing) {
          await api(`/admin/catalog/${channel.id}`, { method: 'PATCH', body });
          await Promise.all([mutate(`/channels/${channel.id}`), mutate('/catalog'), mutate('/epg/now')]);
          router.back();
        } else {
          const res = await api('/admin/catalog', { method: 'POST', body });
          await mutate('/catalog');
          router.replace(res?.id ? `/watch/${res.id}` : '/');
        }
      } else if (editing) {
        await api(`/channels/${channel.id}`, { method: 'PATCH', body: { title: name, category: category || null, thumbnail: thumbnail || '', ...adminFields, visibility, sources: clean, force } });
        await Promise.all([mutate(`/channels/${channel.id}`), mutate('/catalog'), mutate('/epg/now')]);
        router.back();
      } else {
        const res = await api('/channels', { method: 'POST', body: { title: name, category: category || null, thumbnail: thumbnail || undefined, ...adminFields, visibility, sources: clean, force } });
        await mutate('/catalog');
        router.replace(res?.id ? `/watch/${res.id}` : '/');
      }
    } catch (e) {
      if (e?.status === 409 && e?.data?.warning) {
        setWarning(e.data.warning);
      } else {
        setError((e && e.data && e.data.error) || t('No hemos podido guardar el canal.'));
      }
      setBusy(false);
    }
  }

  const saveLabel = busy
    ? (editing ? t('Guardando…') : t('Creando…'))
    : warning ? t('Guardar de todas formas') : (editing ? t('Guardar cambios') : t('Crear canal'));
  const onSave = () => submit(!!warning);

  // The live preview shows the EFFECTIVE thumbnail, mirroring what the card will show after this
  // save: for an admin, their url (when on and plausible); for a normal user, the admin's active
  // image — until they pick a different foto/emoji, which is exactly when the save deactivates it.
  const adminUrlClean = adminUrl.trim();
  const previewThumb = isAdmin
    ? (adminUrlOn && /^https?:\/\//i.test(adminUrlClean) ? adminUrlClean : thumbnail)
    : (channel?.admin_thumb?.active && thumbnail === origBase ? channel.admin_thumb.url : thumbnail);
  const preview = (
    <PreviewCard title={title} category={category} thumbnail={previewThumb} visibility={isCatalog ? 'public' : visibility} count={sourceCount} />
  );
  const detection = !editing && (
    <DetectionBox sources={filled} channelLang={channelLang} />
  );

  return (
    <EditorShell
      title={isCatalog
        ? (editing ? t('Editar canal del catálogo') : t('Nuevo canal del catálogo'))
        : (editing ? t('Editar canal') : t('Nuevo canal'))}
      onBack={() => router.back()}
    >
      <div className="kage-editor">
        {/* FORM */}
        <div className="kage-editor-main" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
          <Field label={t('Nombre del canal')}>
            <input
              className="kage-field-input"
              value={title}
              maxLength={80}
              autoFocus
              placeholder={t('p. ej. Canal 24 horas')}
              onChange={(e) => { setTitle(e.target.value); dirty(); }}
            />
          </Field>

          <div style={{ display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
            <Field label={t('Categoría')} style={{ flex: 1, minWidth: 150 }}>
              <select className="kage-field-select" value={category} required onChange={(e) => { setCategory(e.target.value); dirty(); }}>
                <option value="" disabled hidden>{t('Elige una…')}</option>
                {(isCatalog ? Array.from(new Set([category, ...catalogCategories].filter(Boolean))) : CATEGORIES).map((c) => <option key={c} value={c}>{t(c)}</option>)}
              </select>
            </Field>
            {!editing && !isCatalog && (
              <Field label={t('Idioma')} hint={t('principal')} style={{ flex: 1, minWidth: 150 }}>
                <select className="kage-field-select" value={channelLang} required onChange={(e) => { setChannelLang(e.target.value); dirty(); }}>
                  <option value="" disabled hidden>{t('Cualquiera')}</option>
                  {LANG_OPTIONS.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
                </select>
              </Field>
            )}
          </div>

          {isCatalog && (
            <Field label={t('Descripción')} hint={t('opcional')}>
              <input
                className="kage-field-input"
                value={description}
                maxLength={500}
                placeholder={t('p. ej. Noticias en directo, todo el día')}
                onChange={(e) => { setDescription(e.target.value); dirty(); }}
              />
            </Field>
          )}

          <ThumbPicker
            photos={photos}
            value={thumbnail}
            onChange={(v) => { setThumbnail(v); dirty(); }}
            admin={isAdmin}
            adminUrl={adminUrl}
            adminUrlOn={adminUrlOn}
            onAdminUrl={changeAdminUrl}
            onAdminUrlOn={(v) => { setAdminUrlOn(v); dirty(); }}
            adminOverrideNote={!isAdmin && !!channel?.admin_thumb?.active}
          />

          {/* GUÍA (EPG) — solo admins. Mapea este canal a un canal del feed XMLTV; la página /guia
              y la tira AHORA/LUEGO de /watch leen de este mapeo. No es un <label> (Field) porque el
              combobox lleva varios controles dentro y un label los re-enrutaría al primero. */}
          {isAdmin && (
            <div>
              <span style={LABEL}>
                {t('Guía de programación')}<span style={{ fontWeight: 500, color: 'var(--text-muted)' }}> · {t('qué dan ahora y luego · solo admins')}</span>
              </span>
              <EpgPicker value={epgId} onChange={(v) => { setEpgId(v); dirty(); }} />
            </div>
          )}

          {/* FUENTES */}
          <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 11 }}>
              <span style={LABEL}>{t('Fuentes (enlaces)')}</span>
              <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)', textAlign: 'right' }}>
                {editing ? t('Reemplaza o añade enlaces · cambiar uno reinicia su historial') : t('El tipo lo detectamos · calidad e idioma opcionales')}
              </span>
            </div>

            {channel?.playlist && (
              <p style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', lineHeight: 1.5, margin: '0 0 11px' }}>
                {t('Los enlaces los pone la lista «{list}»: cuando cambien allí, se cambian aquí. El nombre, la categoría, la foto y la guía son tuyos.', { list: channel.playlist.name })}
              </p>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
              {sources.map((s, i) => (
                <SourceRow
                  key={s._id}
                  s={s}
                  index={i}
                  canRemove={sources.length > 1}
                  onChange={(patch) => setSource(i, patch)}
                  onRemove={() => removeSource(i)}
                  onReplace={() => replaceSource(i)}
                  onCancelReplace={() => cancelReplace(i)}
                />
              ))}
              <button type="button" style={DASH} onClick={addSource}>+ {t('Pegar otro enlace')}</button>
            </div>
          </div>

          {/* VISIBILIDAD — solo para canales de usuario; los del catálogo son siempre públicos. */}
          {!isCatalog && canHide && (
            <div style={VIS}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 13 }}>
                <Icon name="lock" size={17} style={{ color: 'var(--text-secondary)' }} />
                <span style={{ fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)' }}>{t('Visibilidad')}</span>
              </div>
              <div style={SEG}>
                <SegOpt on={visibility === 'private'} icon="lock" onClick={() => { setVisibility('private'); dirty(); }}>{t('Privado')}</SegOpt>
                <SegOpt on={visibility === 'public'} onClick={() => { setVisibility('public'); dirty(); }}>{t('Público')}</SegOpt>
              </div>
              <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)', marginTop: 12, lineHeight: 1.5 }}>
                {visibility === 'private'
                  ? tx('{private} solo tú ves este canal. Cámbialo a {public} para que lo encuentren todos.', {
                      private: <b style={{ color: 'var(--text-primary)' }}>{t('Privado')}:</b>,
                      public: <b style={{ color: 'var(--text-primary)' }}>{t('Público')}</b>,
                    })
                  : tx('{public} lo ven todos, con tu nombre.', { public: <b style={{ color: 'var(--text-primary)' }}>{t('Público')}:</b> })}
              </div>
            </div>
          )}

          {warning && !busy && <WarningBox warning={warning} />}
          {error && !busy && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--text-sm)', color: 'var(--danger-text)' }}>
              <Icon name="alert" size={15} /><span>{error}</span>
            </div>
          )}

          {/* MÓVIL: la vista previa va aquí, debajo de Visibilidad. */}
          <div className="kage-editor-mobileprev">
            <div style={EYEBROW}>{t('Vista previa')}</div>
            {preview}
            <div style={PREV_NOTE}>{t('Así se verá la tarjeta en Inicio.')}</div>
          </div>
        </div>

        {/* ESCRITORIO: panel de vista previa en vivo, fijo a la derecha. */}
        <aside className="kage-editor-aside">
          <div style={EYEBROW}>{t('Vista previa')}</div>
          {preview}
          <div style={PREV_NOTE}>{t('Así se verá la tarjeta en Inicio. Cambia en vivo con lo que escribes.')}</div>
          {detection}
          <Button variant="primary" full disabled={busy} onClick={onSave} icon={busy ? undefined : (warning ? 'alert' : undefined)} style={{ marginTop: 'var(--space-5)' }}>
            {saveLabel}
          </Button>
        </aside>
      </div>

      {/* MÓVIL: barra de guardar fija abajo. */}
      <div className="kage-editor-savebar" style={SAVEBAR}>
        <Button variant="primary" full disabled={busy} onClick={onSave} icon={busy ? undefined : (warning ? 'alert' : undefined)}>
          {saveLabel}
        </Button>
      </div>
    </EditorShell>
  );
}

// ---- focused editor chrome (header + page container) ----
function EditorShell({ title, onBack, children }) {
  return (
    <div style={{ minHeight: '100dvh' }}>
      <header style={EDHEAD}>
        {onBack && (
          <button type="button" aria-label={t('Volver')} style={BACK_BTN} onClick={onBack}>
            <Icon name="arrow-left" size={20} />
          </button>
        )}
        <div style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
          <RoseMark size={22} />
          <span style={{ fontSize: 'var(--text-lg)', fontWeight: 'var(--weight-black)', letterSpacing: 'var(--tracking-tighter)', color: 'var(--text-primary)' }}>{title || t('Canal')}</span>
        </div>
        <div style={{ flex: 1 }} />
        {onBack && (
          <span className="only-desktop">
            <button type="button" style={GHOST_BTN} onClick={onBack}>{t('Cancelar')}</button>
          </span>
        )}
      </header>
      <main style={{ maxWidth: 1100, margin: '0 auto', padding: 'var(--space-7) var(--gutter-mobile) var(--space-9)' }}>
        {children}
      </main>
    </div>
  );
}

function CenterNote({ tone, children }) {
  return (
    <div style={{ display: 'grid', placeItems: 'center', minHeight: '40vh', color: tone === 'error' ? 'var(--danger-text)' : 'var(--text-muted)', fontSize: 'var(--text-sm)' }}>
      {children}
    </div>
  );
}

function Field({ label, hint, style, children }) {
  return (
    <label style={{ display: 'block', ...style }}>
      <span style={LABEL}>
        {label}{hint && <span style={{ fontWeight: 500, color: 'var(--text-muted)' }}> · {hint}</span>}
      </span>
      {children}
    </label>
  );
}

// ---- editable source row (create + edit) ----
// Handles three shapes off one slot: a brand-new source (url input), an existing source kept as-is
// (masked "enlace guardado" + its history), and an existing source being replaced (url input + a
// "se reinicia el historial" warning). Quality/idioma are always editable; the type badge is the
// known type for a kept source, else detected from the url being typed.
function SourceRow({ s, index, canRemove, onChange, onRemove, onReplace, onCancelReplace }) {
  const kept = s.keepIdx != null && !s.replacing;
  const type = kept ? (s.type === 'acestream' ? 'ACE' : 'IPTV') : detectType(s.url);
  return (
    <div style={SRCCARD}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <span style={{ ...TYPE_BADGE, opacity: type ? 1 : 0.5 }}>{type || '—'}</span>
        {kept ? (
          <span style={{ flex: 1, minWidth: 0, fontFamily: 'var(--font-mono)', fontSize: 'var(--text-sm)', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {s.label || t('Fuente {n}', { n: index + 1 })} · {t('enlace guardado')} ••••
          </span>
        ) : (
          <input
            value={s.url}
            onChange={(e) => onChange({ url: e.target.value })}
            placeholder={t('URL .m3u8 · acestream://… · ID de 40 caracteres')}
            style={URLIN}
            autoFocus={s.replacing}
          />
        )}
        {canRemove && (
          <button type="button" aria-label={t('Quitar fuente')} onClick={onRemove} style={RM_BTN}>
            <Icon name="x" size={17} />
          </button>
        )}
      </div>

      {/* History line for existing sources: kept shows fallos / último intento; replacing warns it resets. */}
      {s.keepIdx != null && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginTop: 9, fontSize: 12, fontFamily: 'var(--font-mono)', color: 'var(--text-muted)', flexWrap: 'wrap' }}>
          {s.replacing ? (
            <span style={{ color: '#E0A93B' }}>{t('Enlace nuevo · se reinicia el historial de esta fuente')}</span>
          ) : (
            <>
              <span style={{ color: s.fail_streak ? '#E0A93B' : 'var(--text-muted)', fontWeight: 600 }}>
                {s.fail_streak ? tp(s.fail_streak, '{n} fallo', '{n} fallos') : t('sin fallos')}
              </span>
              <span>·</span>
              <span>{s.last_attempt_at ? t('último intento {ago}', { ago: timeAgo(s.last_attempt_at) }) : t('sin probar')}</span>
              {s.archived && <><span>·</span><span style={{ color: 'var(--danger-text)' }}>{t('archivada')}</span></>}
            </>
          )}
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <ChipSelect value={s.quality} label={t('Calidad')} options={QUALITIES.map((q) => [q, q])} onChange={(v) => onChange({ quality: v })} />
        <ChipSelect value={s.language} label={t('Idioma')} options={LANG_OPTIONS} onChange={(v) => onChange({ language: v })} />
        {kept && <button type="button" style={LINKBTN} onClick={onReplace}>{t('Reemplazar enlace')}</button>}
        {s.keepIdx != null && s.replacing && <button type="button" style={LINKBTN} onClick={onCancelReplace}>{t('Cancelar')}</button>}
      </div>
    </div>
  );
}

// A compact select styled as a chip: dashed "+ Calidad" while empty, filled (showing the value)
// once set. The native select renders the selected option text, so no overlay is needed.
function ChipSelect({ value, label, options, onChange }) {
  const set = !!value;
  return (
    <select
      className={`kage-chip-select ${set ? 'set' : 'empty'}`}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      aria-label={label}
    >
      <option value="">{`+ ${label}`}</option>
      {options.map(([v, name]) => <option key={v} value={v}>{name}</option>)}
    </select>
  );
}

// ---- live preview card (matches ChannelCard) ----
function PreviewCard({ title, category, thumbnail, visibility, count }) {
  const meta = `${category ? t(category) : t('Sin categoría')} · ${ft(count)}`;
  return (
    <div style={PREV_CARD}>
      <div style={{ position: 'relative', aspectRatio: '16 / 9', background: 'var(--surface-2)' }}>
        <ThumbFill thumbnail={thumbnail} emptyIconSize={30} />
        <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(to top, rgba(13,10,11,.7), rgba(13,10,11,0) 55%)', pointerEvents: 'none' }} />
        {visibility === 'private' && (
          <span style={PREV_LOCK}><Icon name="lock" size={11} strokeWidth={2.5} />{t('Privado')}</span>
        )}
      </div>
      <div style={{ padding: '12px 14px' }}>
        <div style={{ fontSize: 'var(--text-base)', fontWeight: 'var(--weight-semibold)', letterSpacing: 'var(--tracking-tight)', color: title ? 'var(--text-primary)' : 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {title || t('Nombre del canal')}
        </div>
        <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)', marginTop: 4 }}>{meta}</div>
      </div>
    </div>
  );
}

function DetectionBox({ sources, channelLang }) {
  const langName = (code) => (code ? (LANG_NAMES[code] || code.toUpperCase()) : null);
  return (
    <div style={DETECT}>
      <div style={EYEBROW}>{t('Detección')}</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 9, marginTop: 11, fontSize: 12.5, color: 'var(--text-secondary)' }}>
        {sources.length === 0 && <span style={{ color: 'var(--text-muted)' }}>{t('Pega un enlace para detectar su tipo.')}</span>}
        {sources.map((s, i) => {
          const type = detectType(s.url);
          const lang = langName(s.language || channelLang);
          const parts = [type === 'ACE' ? 'Acestream' : type === 'IPTV' ? 'IPTV (m3u8)' : t('Tipo desconocido'), s.quality || null, lang || null].filter(Boolean);
          return (
            <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ width: 7, height: 7, borderRadius: '50%', background: type ? 'var(--accent)' : 'var(--border-strong)', flex: '0 0 auto' }} />
              {parts.join(' · ')}{!s.quality && !lang ? ` · ${t('sin etiquetar')}` : ''}
            </div>
          );
        })}
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, color: 'var(--text-muted)' }}>
          <span style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--border-strong)', flex: '0 0 auto', marginTop: 5 }} />
          <span style={{ lineHeight: 1.45 }}>{t('Calidad e idioma son opcionales; no se comprueban hasta abrir el canal.')}</span>
        </div>
      </div>
    </div>
  );
}

// The soft duplicate warning (names the channel(s) that already use the title / a source).
function WarningBox({ warning }) {
  return (
    <div style={WARN}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 'var(--weight-bold)', color: '#E0A93B' }}>
        <Icon name="alert" size={15} /> {t('Puede que sea un duplicado')}
      </div>
      <ul style={{ margin: '8px 0 0', paddingLeft: 18, fontSize: 'var(--text-sm)', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
        {warning.duplicateTitle && <li>{t('Ya existe un canal «{channel}».', { channel: warning.duplicateTitle.title })}</li>}
        {(warning.duplicateSources || []).map((d) => (
          <li key={d.index}>{t('La fuente {n} ya está en «{channel}».', { n: d.index + 1, channel: d.channel })}</li>
        ))}
      </ul>
    </div>
  );
}

function SegOpt({ on, icon, onClick, children }) {
  return (
    <button type="button" onClick={onClick} style={{
      flex: 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 7,
      padding: 9, border: 'none', borderRadius: 'var(--radius-sm)', cursor: 'pointer',
      fontFamily: 'var(--font-sans)', fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-semibold)',
      background: on ? 'var(--accent)' : 'transparent', color: on ? 'var(--on-accent)' : 'var(--text-secondary)',
      transition: 'background var(--duration-fast) var(--ease-standard), color var(--duration-fast) var(--ease-standard)',
    }}>
      {icon && <Icon name={icon} size={15} strokeWidth={2.2} />}{children}
    </button>
  );
}

// ---- styles ----
const EDHEAD = {
  position: 'sticky', top: 0, zIndex: 30, display: 'flex', alignItems: 'center', gap: 16,
  height: 'calc(var(--navbar-h) + env(safe-area-inset-top, 0px))', padding: 'env(safe-area-inset-top, 0px) var(--gutter-mobile) 0',
  background: 'color-mix(in srgb, var(--bg-app) 80%, transparent)',
  backdropFilter: 'var(--blur-md)', WebkitBackdropFilter: 'var(--blur-md)',
  borderBottom: '1px solid var(--border-subtle)',
};
const BACK_BTN = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 38, height: 38, flex: '0 0 auto',
  borderRadius: 'var(--radius-md)', border: '1px solid var(--border-default)', background: 'var(--surface-1)',
  color: 'var(--text-secondary)', cursor: 'pointer',
};
const GHOST_BTN = {
  display: 'inline-flex', alignItems: 'center', height: 42, padding: '0 18px', borderRadius: 'var(--radius-md)',
  border: '1px solid var(--border-default)', background: 'transparent', color: 'var(--text-secondary)',
  fontFamily: 'var(--font-sans)', fontSize: 'var(--text-base)', fontWeight: 'var(--weight-semibold)', cursor: 'pointer',
};
const LABEL = { display: 'block', fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-bold)', color: 'var(--text-secondary)', marginBottom: 9, letterSpacing: 'var(--tracking-tight)' };
const EYEBROW = { fontSize: 'var(--text-2xs)', fontWeight: 'var(--weight-bold)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 'var(--tracking-wider)', marginBottom: 13 };
const SRCCARD ={ border: '1px solid var(--border-default)', borderRadius: 'var(--radius-md)', background: 'var(--surface-1)', padding: '12px 13px' };
const TYPE_BADGE = { fontFamily: 'var(--font-mono)', fontSize: 'var(--text-2xs)', fontWeight: 700, color: 'var(--text-primary)', background: 'var(--surface-3)', border: '1px solid var(--border-subtle)', padding: '4px 8px', borderRadius: 'var(--radius-xs)', letterSpacing: '.02em', flex: '0 0 auto' };
// Secondary text button used for "Reemplazar enlace" / "Cancelar" on a source row.
const LINKBTN = { display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 12px', borderRadius: 'var(--radius-pill)', border: '1px solid var(--border-default)', background: 'var(--surface-2)', color: 'var(--text-secondary)', fontFamily: 'var(--font-sans)', fontSize: 12, fontWeight: 600, cursor: 'pointer' };
const URLIN = {
  flex: 1, minWidth: 0, fontFamily: 'var(--font-mono)', fontSize: 'var(--text-sm)', color: 'var(--text-primary)',
  background: 'var(--bg-app)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-sm)',
  padding: '7px 11px', outline: 'none',
};
const RM_BTN = { display: 'inline-flex', flex: '0 0 auto', padding: 4, background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' };
const DASH = {
  border: '1.5px dashed var(--border-default)', borderRadius: 'var(--radius-md)', background: 'transparent',
  padding: 13, textAlign: 'center', fontSize: 'var(--text-sm)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-secondary)',
  cursor: 'pointer', fontFamily: 'var(--font-sans)',
};
const VIS = { border: '1px solid var(--border-default)', borderRadius: 'var(--radius-lg)', background: 'var(--surface-1)', padding: 18 };
const SEG = { display: 'flex', background: 'var(--bg-app)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-md)', padding: 4, gap: 4 };
const PREV_CARD = { border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-lg)', overflow: 'hidden', background: 'var(--surface-2)', boxShadow: 'var(--shadow-sm)' };
const PREV_LOCK = {
  position: 'absolute', top: 9, left: 9, display: 'inline-flex', alignItems: 'center', gap: 5,
  background: 'rgba(13,10,11,.72)', backdropFilter: 'var(--blur-sm)', WebkitBackdropFilter: 'var(--blur-sm)',
  color: 'var(--text-primary)', fontSize: 'var(--text-2xs)', fontWeight: 700, letterSpacing: 'var(--tracking-wider)',
  textTransform: 'uppercase', padding: '4px 9px 4px 7px', borderRadius: 'var(--radius-pill)',
};
const PREV_NOTE = { fontSize: 'var(--text-xs)', color: 'var(--text-muted)', marginTop: 14, lineHeight: 1.5 };
const DETECT = { marginTop: 18, border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-md)', background: 'var(--bg-app)', padding: 14 };
const WARN = { border: '1px solid color-mix(in srgb, #E0A93B 40%, transparent)', background: 'color-mix(in srgb, #E0A93B 10%, transparent)', borderRadius: 'var(--radius-md)', padding: '12px 14px' };
const SAVEBAR = {
  position: 'sticky', bottom: 0, marginTop: 'var(--space-6)', padding: 'var(--space-4) 0 calc(var(--space-5) + env(safe-area-inset-bottom, 0px))',
  background: 'color-mix(in srgb, var(--bg-app) 92%, transparent)', backdropFilter: 'var(--blur-md)', WebkitBackdropFilter: 'var(--blur-md)',
  borderTop: '1px solid var(--border-subtle)',
};
