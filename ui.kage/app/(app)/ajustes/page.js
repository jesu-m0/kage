'use client';

// Ajustes: my account for everyone; the M3U lists, the guide, Acestream, the VPN and the users for the admins. What an
// admin saves here lives in the server's database (api.kage core/settings.js) and applies at once.
// A setting fixed by an environment variable shows up locked, with the name of the variable.

import { useEffect, useState } from 'react';
import useSWR from 'swr';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import AppChrome from '@/components/AppChrome';
import TextField from '@/components/TextField';
import PlaylistsSection from '@/components/PlaylistsSection';
import VpnSection from '@/components/VpnSection';
import { Actions, Check, FORM, Locked, Note, PANEL, ROW, SMALL, STRONG, Section, useAction } from '@/components/SettingsKit';
import { Badge, Button, IconButton } from '@/components/ds';
import { LANGS, LANG_NAMES, lang, setLang, t, tServer } from '@/lib/i18n';

const fetcher = (path) => api(path);

export default function AjustesPage() {
  const { user, info } = useAuth();
  const isAdmin = user?.role === 'admin';
  const { data, error, mutate } = useSWR(isAdmin ? '/admin/settings' : null, fetcher, { revalidateOnFocus: false });
  const settings = data?.settings;
  const save = async (patch) => { await mutate(await api('/admin/settings', { method: 'PATCH', body: patch }), { revalidate: false }); };

  return (
    <AppChrome active="ajustes">
      <main style={{ maxWidth: 720, margin: '0 auto', padding: 'var(--space-7) var(--gutter-mobile) calc(var(--space-9) + 80px)' }}>
        <h1 style={{ fontSize: 'var(--text-xl)', fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)', margin: '0 0 var(--space-6)' }}>{t('Ajustes')}</h1>
        <Account user={user} info={info} />
        {isAdmin && error && <Section icon="alert" title={t('Servidor')}><Note error>{t('No se han podido cargar los ajustes del servidor.')}</Note></Section>}
        {settings && <PlaylistsSection />}
        {settings && <Guide setting={settings.epgFeeds} save={save} />}
        {settings && <Acestream url={settings.aceEngineUrl} max={settings.maxAcestreamStreams} save={save} />}
        {settings?.vpnProxyUrl && <VpnSection settings={settings} save={save} />}
        {isAdmin && info?.mode === 'local' && <Users />}
        {isAdmin && (
          <Button variant="secondary" icon="signal" onClick={() => { window.location.href = '/admin'; }}>{t('Panel: quién está viendo qué')}</Button>
        )}
      </main>
    </AppChrome>
  );
}

/* ------------------------------------------------------------------ sections */

function Account({ user, info }) {
  const { logout } = useAuth();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ current: '', password: '' });
  const change = useAction();
  const leave = useAction();
  const canLeave = info?.mode === 'local' || info?.mode === 'hub' || !!info?.logoutUrl;

  async function submit(e) {
    e.preventDefault();
    if (await change.run(() => api('/auth/password', { method: 'POST', body: form }))) {
      setForm({ current: '', password: '' });
      setOpen(false);
    }
  }

  return (
    <Section icon="user" title={t('Mi cuenta')}>
      <div style={ROW}>
        {/* On a phone the two buttons do not fit next to the name: they drop to their own line. */}
        <div style={{ flex: '1 1 140px', minWidth: 0 }}>
          <div style={STRONG}>{user?.name || user?.username || user?.email}</div>
          {user?.name && user?.username && <div style={SMALL}>{user.username}</div>}
        </div>
        <div style={{ display: 'flex', gap: 'var(--space-3)' }}>
          {info?.mode === 'local' && !open && <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>{t('Cambiar contraseña')}</Button>}
          {canLeave && <Button variant="ghost" size="sm" disabled={leave.busy} onClick={() => leave.run(logout)}>{t('Cerrar sesión')}</Button>}
        </div>
      </div>
      {leave.error && <Note error>{leave.error}</Note>}
      {change.done && <Note>{t('Contraseña cambiada. Se ha cerrado la sesión en tus otros dispositivos.')}</Note>}
      {open && (
        <form onSubmit={submit} style={FORM}>
          <TextField label={t('Contraseña actual')} type="password" autoComplete="current-password" required autoFocus
            value={form.current} onChange={(e) => setForm({ ...form, current: e.target.value })} />
          <TextField label={t('Contraseña nueva')} type="password" autoComplete="new-password" required minLength={8} hint={t('Al menos 8 caracteres.')}
            value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
          {change.error && <Note error>{change.error}</Note>}
          <Actions busy={change.busy} onCancel={() => setOpen(false)}>{t('Cambiar contraseña')}</Actions>
        </form>
      )}
      {/* Kept on this device, like the rest of its preferences: a TV and a phone may differ. */}
      <div style={ROW}>
        <span style={{ ...STRONG, flex: 1 }}>{t('Idioma')}</span>
        <div role="group" aria-label={t('Idioma')} style={{ display: 'flex', gap: 'var(--space-2)' }}>
          {LANGS.map((l) => (
            <Button key={l} variant={l === lang ? 'secondary' : 'ghost'} size="sm" aria-pressed={l === lang} onClick={() => { if (l !== lang) setLang(l); }}>{LANG_NAMES[l]}</Button>
          ))}
        </div>
      </div>
    </Section>
  );
}

// The XMLTV guides. The status line of each one comes from the last download.
function Guide({ setting, save }) {
  const [url, setUrl] = useState('');
  const [poll, setPoll] = useState(0);
  const { data } = useSWR('/admin/epg/channels', fetcher, { refreshInterval: poll });
  const action = useAction();
  const feeds = setting.value;
  const results = new Map((data?.status?.feeds || []).map((f) => [f.url, f]));
  const pending = !!data && feeds.some((f) => !results.has(f));
  useEffect(() => { setPoll(pending ? 2000 : 0); }, [pending]);

  async function add(e) {
    e.preventDefault();
    if (await action.run(() => save({ epgFeeds: [...feeds, url] }))) setUrl('');
  }

  return (
    <Section icon="clock" title={t('Guía de TV')} text={t('Qué echan ahora y luego en cada canal. Pega la dirección de una guía XMLTV (.xml o .xml.gz).')}>
      {feeds.map((feed) => {
        const r = results.get(feed);
        return (
          <div key={feed} style={ROW}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ ...STRONG, fontWeight: 'var(--weight-medium)', overflowWrap: 'anywhere' }}>{feed}</div>
              <div style={{ ...SMALL, color: r && !r.ok ? 'var(--danger-text)' : 'var(--text-muted)' }}>
                {!r ? t('Descargando…') : !r.ok ? t('No se ha podido leer: {error}', { error: tServer(r.error) }) : r.channels === 0 ? t('Leída, pero no trae canales: ¿es una guía XMLTV?') : t('{n} canales', { n: r.channels })}
              </div>
            </div>
            {!setting.locked && (
              <IconButton icon="x" label={t('Quitar esta guía')} disabled={action.busy} onClick={() => action.run(() => save({ epgFeeds: feeds.filter((f) => f !== feed) }))} />
            )}
          </div>
        );
      })}
      {setting.locked ? <Locked env={setting.env} /> : (
        <form onSubmit={add} style={{ display: 'flex', gap: 'var(--space-3)', marginTop: 'var(--space-3)' }}>
          <TextField aria-label={t('Dirección de la guía')} type="url" inputMode="url" required placeholder={t('https://…/guia.xml.gz')} style={{ flex: 1 }}
            value={url} onChange={(e) => setUrl(e.target.value)} />
          <Button type="submit" variant="secondary" disabled={action.busy}>{t('Añadir')}</Button>
        </form>
      )}
      {action.error && <Note error>{action.error}</Note>}
      {feeds.length > 0 && <Note>{t('Los canales de una lista suelen encontrar su programación solos. En los demás, elígela al editar el canal.')}</Note>}
    </Section>
  );
}

function Acestream({ url, max, save }) {
  const [form, setForm] = useState({ url: url.value, max: String(max.value) });
  const action = useAction();
  const dirty = form.url !== url.value || form.max !== String(max.value);

  async function submit(e) {
    e.preventDefault();
    await action.run(() => save({
      ...(url.locked ? {} : { aceEngineUrl: form.url }),
      ...(max.locked ? {} : { maxAcestreamStreams: Number(form.max) }),
    }));
  }
  // What was saved may come back tidier than what was typed (no trailing slash…).
  useEffect(() => { setForm({ url: url.value, max: String(max.value) }); }, [url.value, max.value]);

  return (
    <Section icon="share-2" title="Acestream" text={t('Opcional. Para ver canales P2P hace falta un motor de Acestream en marcha; sin dirección, está apagado.')}>
      <form onSubmit={submit} style={FORM}>
        <TextField label={t('Dirección del motor')} type="url" inputMode="url" placeholder="http://acestream:6878" disabled={url.locked}
          value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} />
        <TextField label={t('Canales Acestream a la vez')} type="number" inputMode="numeric" min={1} max={50} required disabled={max.locked}
          value={form.max} onChange={(e) => setForm({ ...form, max: e.target.value })} />
        {(url.locked || max.locked) && <Locked env={[url, max].filter((s) => s.locked).map((s) => s.env).join(', ')} />}
        {action.error && <Note error>{action.error}</Note>}
        {!(url.locked && max.locked) && (
          <div><Button type="submit" variant="secondary" disabled={!dirty || action.busy}>{action.busy ? t('Guardando…') : action.done && !dirty ? t('Guardado') : t('Guardar')}</Button></div>
        )}
      </form>
    </Section>
  );
}

const NEW_USER = { name: '', username: '', password: '', role: 'user' };
function Users() {
  const { data, mutate } = useSWR('/admin/users', fetcher);
  const [open, setOpen] = useState(null); // null | 'new' | user id being edited
  const action = useAction();
  const users = data?.users || [];

  const close = () => setOpen(null);
  const act = async (fn) => {
    if (await action.run(async () => { await fn(); await mutate(); })) close();
  };

  return (
    <Section icon="users" title={t('Usuarios')} text={t('Cada uno tiene sus favoritos y su «seguir viendo».')}>
      {users.map((u) => (
        <div key={u.id}>
          <div style={ROW}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={STRONG}>{u.name || u.username}{u.me ? ` ${t('(tú)')}` : ''}</div>
              <div style={SMALL}>{u.username}</div>
            </div>
            {u.role === 'admin' && <Badge variant="neutral">{t('Administrador')}</Badge>}
            <IconButton icon="edit" label={t('Editar a {name}', { name: u.name || u.username })} active={open === u.id} onClick={() => setOpen(open === u.id ? null : u.id)} />
          </div>
          {open === u.id && (
            <UserForm key={u.id} initial={{ name: u.name || '', password: '', role: u.role }} user={u} action={action} onCancel={close}
              onSubmit={(f) => act(() => api(`/admin/users/${u.id}`, { method: 'PATCH', body: { name: f.name, role: f.role, ...(f.password ? { password: f.password } : {}) } }))}
              onDelete={u.me ? null : () => act(() => api(`/admin/users/${u.id}`, { method: 'DELETE' }))} />
          )}
        </div>
      ))}
      {open === 'new' ? (
        <UserForm key="new" initial={NEW_USER} action={action} onCancel={close}
          onSubmit={(f) => act(() => api('/admin/users', { method: 'POST', body: f }))} />
      ) : (
        <div style={{ marginTop: 'var(--space-4)' }}>
          <Button variant="secondary" icon="plus" onClick={() => setOpen('new')}>{t('Añadir usuario')}</Button>
        </div>
      )}
    </Section>
  );
}

// New user (no `user`) or edit. The error shown is only the one of what was tried from this form.
function UserForm({ initial, user, action, onSubmit, onCancel, onDelete }) {
  const [form, setForm] = useState(initial);
  const [tried, setTried] = useState(false);
  const [sure, setSure] = useState(false); // «Borrar» asks once more, in place
  const field = (key) => ({ value: form[key], onChange: (e) => setForm({ ...form, [key]: e.target.value }) });

  return (
    <form onSubmit={(e) => { e.preventDefault(); setTried(true); onSubmit(form); }} style={PANEL}>
      <TextField label={t('Nombre')} maxLength={60} autoComplete="off" autoFocus {...field('name')} />
      {!user && <TextField label={t('Usuario')} required maxLength={32} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} {...field('username')} />}
      <TextField label={user ? t('Contraseña nueva') : t('Contraseña')} type="password" required={!user} minLength={8} autoComplete="new-password"
        hint={user ? t('Déjala vacía para no cambiarla. Si la cambias, se cierra su sesión en todas partes.') : t('Al menos 8 caracteres.')} {...field('password')} />
      <Check checked={form.role === 'admin'} onChange={(on) => setForm({ ...form, role: on ? 'admin' : 'user' })}>
        {t('Administrador: puede cambiar los ajustes, los canales y los usuarios')}
      </Check>
      {tried && action.error && <Note error>{action.error}</Note>}
      <Actions busy={action.busy} onCancel={onCancel} extra={onDelete && (
        <Button variant={sure ? 'danger' : 'ghost'} size="sm" disabled={action.busy} onClick={() => { if (sure) { setTried(true); onDelete(); } else setSure(true); }} type="button">
          {sure ? t('Sí, borrar a {name}', { name: user.name || user.username }) : t('Borrar')}
        </Button>
      )}>{user ? t('Guardar') : t('Añadir usuario')}</Actions>
    </form>
  );
}

