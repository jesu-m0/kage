'use client';

// Ajustes → «Listas de canales»: import M3U lists. Two steps: give the address (or the file), then
// choose what goes in from what the server found. See api.kage core/playlists.js.

import { useRef, useState } from 'react';
import useSWR, { useSWRConfig } from 'swr';
import { api } from '@/lib/api';
import { timeAgo } from '@/lib/time';
import TextField from '@/components/TextField';
import { Button, IconButton } from '@/components/ds';
import { Actions, Check, Note, PANEL, ROW, SMALL, STRONG, Section, useAction } from '@/components/SettingsKit';
import { localeOf, t, tp, tServer } from '@/lib/i18n';

const num = (count) => count.toLocaleString(localeOf());
const channels = (count) => tp(count, '{count} canal', '{count} canales', { count: num(count) });

export default function PlaylistsSection() {
  const { mutate: mutateAny } = useSWRConfig();
  const { data, mutate } = useSWR('/admin/playlists', (path) => api(path));
  const [url, setUrl] = useState('');
  const [found, setFound] = useState(null); // the preview being decided on
  const [refreshing, setRefreshing] = useState(null);
  const open = useAction();
  const act = useAction();
  const file = useRef(null);
  const fileFor = useRef(null); // which list the picked file replaces (null = a new one)
  const lists = data?.playlists || [];

  const changed = () => Promise.all([mutate(), mutateAny('/catalog'), mutateAny('/favorites'), mutateAny('/admin/settings'), mutateAny('/epg/now')]);

  const preview = (path, body, id = null) => open.run(async () => {
    setFound(null);
    setFound({ ...(await api(path, { method: 'POST', body })), id });
  });
  const pickFile = (id = null) => { fileFor.current = id; file.current.click(); };
  async function readFile(e) {
    const picked = e.target.files[0];
    e.target.value = ''; // so that picking the same file again fires
    if (!picked) return;
    const id = fileFor.current;
    const query = new URLSearchParams({ name: picked.name, ...(id ? { id } : {}) });
    await preview(`/admin/playlists/preview?${query}`, await picked.text(), id);
  }

  const refresh = async (p) => {
    setRefreshing(p.id);
    // A failed refresh is told by the list's own line, which survives a reload.
    await api(`/admin/playlists/${p.id}/refresh`, { method: 'POST' }).catch(() => {});
    await changed().catch(() => {});
    setRefreshing(null);
  };
  const remove = (p) => {
    if (!window.confirm(t('¿Quitar la lista «{name}» y sus {channels}?', { name: p.name, channels: channels(p.channels) }))) return;
    act.run(async () => { await api(`/admin/playlists/${p.id}`, { method: 'DELETE' }); await changed(); });
  };

  const chooser = found && (
    <Chooser key={found.token} found={found} onCancel={() => setFound(null)} onSaved={async () => { setFound(null); setUrl(''); await changed(); }} />
  );

  return (
    <Section icon="list" title={t('Listas de canales')} text={t('Pega la dirección de tu lista M3U y elige qué canales quieres. Se actualiza sola cada día.')}>
      {lists.map((p) => (
        <div key={p.id}>
          <div style={ROW}>
            <div style={{ flex: '1 1 160px', minWidth: 0 }}>
              <div style={{ ...STRONG, overflowWrap: 'anywhere' }}>{p.name}</div>
              <div style={{ ...SMALL, color: p.error ? 'var(--danger-text)' : 'var(--text-muted)' }}>
                {refreshing === p.id ? t('Actualizando…')
                  : p.error ? t('No se ha podido actualizar: {error}. Sus canales siguen como estaban.', { error: tServer(p.error) })
                    : `${channels(p.channels)} · ${p.host ? t('actualizada {ago}', { ago: timeAgo(p.ok_at) }) : t('desde un archivo')}`}
              </div>
            </div>
            <div style={{ display: 'flex' }}>
              {p.host && <IconButton icon="refresh" label={t('Actualizar {name}', { name: p.name })} disabled={!!refreshing} onClick={() => refresh(p)} />}
              <IconButton icon="edit" label={p.host ? t('Elegir los canales de {name}', { name: p.name }) : t('Subir otra versión de {name}', { name: p.name })} disabled={open.busy} active={found?.id === p.id}
                onClick={() => (p.host ? preview('/admin/playlists/preview', { id: p.id }, p.id) : pickFile(p.id))} />
              <IconButton icon="x" label={t('Quitar {name}', { name: p.name })} disabled={act.busy} onClick={() => remove(p)} />
            </div>
          </div>
          {found?.id === p.id && chooser}
        </div>
      ))}
      {act.error && <Note error>{act.error}</Note>}

      {found && !found.id ? chooser : (
        <>
          <form onSubmit={(e) => { e.preventDefault(); preview('/admin/playlists/preview', { url }); }} style={{ display: 'flex', gap: 'var(--space-3)', marginTop: 'var(--space-3)' }}>
            <TextField aria-label={t('Dirección de la lista')} type="url" inputMode="url" required placeholder={t('https://…/lista.m3u')} style={{ flex: 1 }}
              value={url} onChange={(e) => setUrl(e.target.value)} />
            <Button type="submit" variant="secondary" disabled={open.busy}>{open.busy ? t('Leyendo…') : t('Añadir')}</Button>
          </form>
          <div style={{ marginTop: 'var(--space-3)' }}>
            <Button variant="ghost" size="sm" disabled={open.busy} onClick={() => pickFile()}>{t('O sube un archivo .m3u')}</Button>
          </div>
        </>
      )}
      <input ref={file} type="file" accept=".m3u,.m3u8,.txt,audio/x-mpegurl,application/vnd.apple.mpegurl" hidden onChange={readFile} />
      {open.error && <Note error>{open.error.charAt(0).toUpperCase() + open.error.slice(1)}.</Note>}
    </Section>
  );
}

// What the list has, and what to do with it.
function Chooser({ found, onSaved, onCancel }) {
  const names = found.groups.map((g) => g.name);
  const [name, setName] = useState(found.name);
  // Everything when it fits; when it doesn't, nothing: choosing 3 groups beats removing 80.
  const [on, setOn] = useState(() => new Set(found.chosen ? names.filter((g) => found.chosen.includes(g)) : found.channels <= found.max ? names : []));
  const [filter, setFilter] = useState('');
  const [guides, setGuides] = useState(true);
  const [allowHome, setAllowHome] = useState(false);
  const action = useAction();

  const total = found.groups.reduce((sum, g) => sum + (on.has(g.name) ? g.count : 0), 0);
  const shown = found.groups.filter((g) => g.name.toLowerCase().includes(filter.trim().toLowerCase()));
  const toggle = (list, value) => setOn((prev) => {
    const next = new Set(prev);
    for (const g of list) if (value) next.add(g); else next.delete(g);
    return next;
  });
  const allShown = shown.length > 0 && shown.every((g) => on.has(g.name));
  const left = [
    found.skipped.vod && tp(found.skipped.vod, '{count} película o episodio', '{count} películas y episodios', { count: num(found.skipped.vod) }),
    found.skipped.format && tp(found.skipped.format, '{count} enlace que un navegador no puede reproducir', '{count} enlaces que un navegador no puede reproducir', { count: num(found.skipped.format) }),
  ].filter(Boolean);

  async function submit(e) {
    e.preventDefault();
    await action.run(async () => {
      await api('/admin/playlists', { method: 'POST', body: { token: found.token, name, groups: on.size === names.length ? null : [...on], guides, allowHome } });
      await onSaved();
    });
  }

  return (
    <form onSubmit={submit} style={{ ...PANEL, marginTop: 'var(--space-3)' }}>
      <TextField label={t('Nombre de la lista')}required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />

      {names.length > 1 && (
        <div role="group" aria-label={t('Grupos')}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-3)', marginBottom: 'var(--space-2)' }}>
            <span style={{ ...STRONG, color: 'var(--text-secondary)' }}>{t('Grupos')}</span>
            <Button type="button" variant="ghost" size="sm" onClick={() => toggle(shown.map((g) => g.name), !allShown)}>{allShown ? t('Quitar todos') : t('Marcar todos')}</Button>
          </div>
          {names.length > 12 && (
            <TextField aria-label={t('Buscar grupo')} placeholder={t('Buscar grupo…')} value={filter} onChange={(e) => setFilter(e.target.value)} style={{ marginBottom: 'var(--space-3)' }} />
          )}
          <div style={{ display: 'flex', flexDirection: 'column', maxHeight: 280, overflowY: 'auto' }}>
            {shown.map((g) => (
              <div key={g.name} style={{ padding: '7px 0' }}>
                <Check checked={on.has(g.name)} onChange={(v) => toggle([g.name], v)}>
                  <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{g.name || t('Sin grupo')}</span>
                  <span style={{ ...SMALL, paddingRight: 8 }}>{num(g.count)}</span>
                </Check>
              </div>
            ))}
          </div>
        </div>
      )}

      {found.guides.length > 0 && <Check checked={guides} onChange={setGuides}>{t('Usar también su guía de TV')}</Check>}
      {found.askHosts.length > 0 && (
        <Check checked={allowHome} onChange={setAllowHome}>
          <span>{t('Dejar que abra aparatos de tu red ({hosts}). Márcalo solo si los reconoces.', { hosts: found.askHosts.slice(0, 3).join(', ') + (found.askHosts.length > 3 ? '…' : '') })}</span>
        </Check>
      )}

      <div style={SMALL}>
        <div style={{ color: total > found.max ? 'var(--danger-text)' : 'var(--text-secondary)', fontSize: 'var(--text-sm)' }}>
          {total > found.max ? t('Son {total} canales y caben {max} por lista: quita algún grupo.', { total: num(total), max: num(found.max) })
            : total ? t('Vas a tener {channels}.', { channels: channels(total) }) : t('Marca los grupos que quieras.')}
        </div>
        {left.length > 0 && <div>{t('Se quedan fuera {what}.', { what: left.length > 1 ? t('{a} y {b}', { a: left[0], b: left[1] }) : left[0] })}</div>}
      </div>
      {action.error && <Note error>{action.error}</Note>}
      <Actions busy={action.busy} disabled={!total || total > found.max} onCancel={onCancel}>{found.id ? t('Guardar') : t('Añadir lista')}</Actions>
    </form>
  );
}
