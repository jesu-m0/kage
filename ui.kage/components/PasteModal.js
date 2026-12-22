'use client';

// Ad-hoc paste sheet (Phase 3). A small modal over the catalog where the user pastes an
// IPTV URL or an Acestream link/ID. The LinkInput auto-detects the type (no manual
// picker). On submit it asks the backend to classify + validate (anti-SSRF lives there,
// never trust the client) and, on success, hands the playable source up to open the
// Player. App-level composition, so it lives here rather than in components/ds.
//
// Con una TV vinculada el enlace VA A LA TELE (`open_adhoc`), igual que un canal: es la misma
// promesa que hace el resto de la app mientras hay mando ("lo que abro en el móvil sale en la
// tele"), y un enlace pegado era el único sitio donde no se cumplía. Lo que viaja es la fuente
// ya resuelta por el backend, nunca el texto pegado. "Ver aquí en el móvil" renuncia a la tele
// solo para esta pegada, el mismo escape que ofrece la página de canal.

import { useEffect, useRef, useState } from 'react';
import { Icon, IconButton, LinkInput } from '@/components/ds';
import { api } from '@/lib/api';
import { useMando } from '@/lib/mando';
import { t, tServer, tx } from '@/lib/i18n';

export default function PasteModal({ onClose, onResolved }) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [here, setHere] = useState(false); // renuncia a la tele en esta pegada
  const [sentTo, setSentTo] = useState(null); // nombre de la TV a la que ya se ha mandado
  const mando = useMando();
  const toTv = mando.linked && !here;
  const closeTimer = useRef(null);
  useEffect(() => () => clearTimeout(closeTimer.current), []);

  // Escape closes (unless we're mid-resolve). Runs once.
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const submit = async (raw) => {
    const input = (raw || '').trim();
    if (!input || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api('/stream/resolve', { method: 'POST', body: { input } });
      // La TV puede haberse caído mientras el backend resolvía; entonces no se anuncia un envío
      // que no va a ocurrir (send sería un no-op silencioso): se reproduce aquí y ya.
      if (toTv && mando.device) {
        // El estado optimista (`expect`) evita que el poll de 2s repinte el canal anterior
        // durante el segundo que tarda la tele en obedecer — igual que abrir un canal.
        const sent = await mando.send(
          'open_adhoc',
          { src: result.src, title: result.title, kind: result.type },
          { channelId: 'adhoc', channelTitle: result.title },
        );
        setBusy(false);
        // Nunca anunciar un envío que la TV no ha recibido: si la API rechaza el comando
        // (una versión sin `open_adhoc`, por ejemplo) se dice, y queda la salida del móvil.
        if (!sent) {
          setError(t('No hemos podido mandarlo a la TV. Puedes verlo aquí en el móvil.'));
          setHere(true);
          return;
        }
        setSentTo(mando.device.name);
        closeTimer.current = setTimeout(onClose, 1600);
        return;
      }
      onResolved({ ...result, title: tServer(result.title) }); // { type, src, title }
    } catch (e) {
      setError((e && e.data && e.data.error) || t('No hemos podido abrir ese enlace.'));
      setBusy(false);
    }
  };

  return (
    <div style={BACKDROP} onMouseDown={() => { if (!busy) onClose(); }}>
      <style>{SPIN_KEYFRAMES}</style>
      <div style={CARD} onMouseDown={(e) => e.stopPropagation()}>
        <header style={HEAD}>
          <span style={TITLE}>{t('Pegar enlace')}</span>
          <IconButton icon="x" variant="ghost" size="sm" label={t('Cerrar')} onClick={onClose} disabled={busy} />
        </header>

        {sentTo ? (
          <div style={{ ...NOTE, color: 'var(--text-accent)' }}>
            <Icon name="cast" size={16} />
            <span>{tx('Enviado a {tv}', { tv: <b>{sentTo}</b> })}</span>
          </div>
        ) : (
          <p style={HINT}>
            {t('Pega un enlace IPTV (.m3u8), un enlace acestream:// o un ID de Acestream.')}
            {toTv && <> {tx('Se abrirá en {tv}.', { tv: <b style={{ color: 'var(--text-accent)' }}>{mando.device.name}</b> })}</>}
          </p>
        )}

        {!sentTo && <LinkInput
          value={value}
          onChange={(e) => { setValue(e.target.value); if (error) setError(null); }}
          onSubmit={submit}
          disabled={busy}
          autoFocus
        />}

        {busy && (
          <div style={NOTE}>
            <Icon name="loader" size={15} className="kage-spin" style={{ color: 'var(--accent)' }} />
            <span style={{ color: 'var(--text-secondary)' }}>{t('Resolviendo…')}</span>
          </div>
        )}

        {error && !busy && (
          <div style={{ ...NOTE, color: 'var(--danger-text)' }}>
            <Icon name="alert" size={15} />
            <span>{error}</span>
          </div>
        )}

        {mando.linked && !sentTo && !busy && (
          <button type="button" style={OPT_OUT} onClick={() => setHere((v) => !v)}>
            <Icon name={here ? 'cast' : 'smartphone'} size={14} />
            {here ? t('Mandarlo a {tv}', { tv: mando.device.name }) : t('Ver aquí en el móvil')}
          </button>
        )}
      </div>
    </div>
  );
}

const BACKDROP = {
  position: 'fixed',
  inset: 0,
  zIndex: 70,
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'center',
  padding: 'calc(var(--space-7) + env(safe-area-inset-top, 0px)) var(--gutter-mobile) var(--space-7)',
  background: 'color-mix(in srgb, var(--bg-app) 70%, transparent)',
  backdropFilter: 'blur(6px)',
};

const CARD = {
  width: '100%',
  maxWidth: 460,
  marginTop: '8vh',
  display: 'flex',
  flexDirection: 'column',
  gap: 'var(--space-4)',
  padding: 'var(--space-6)',
  background: 'var(--surface-1)',
  border: '1px solid var(--border-default)',
  borderRadius: 'var(--radius-lg)',
  boxShadow: 'var(--shadow-lg, 0 24px 60px rgba(0,0,0,0.5))',
};

const HEAD = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 'var(--space-4)',
};

const TITLE = {
  fontSize: 'var(--text-md)',
  fontWeight: 'var(--weight-bold)',
  color: 'var(--text-primary)',
};

const HINT = {
  margin: 0,
  fontSize: 'var(--text-sm)',
  color: 'var(--text-secondary)',
};

const NOTE = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  fontSize: 'var(--text-sm)',
};

const OPT_OUT = {
  alignSelf: 'flex-start',
  display: 'inline-flex', alignItems: 'center', gap: 7,
  padding: 0, border: 'none', background: 'none', cursor: 'pointer',
  fontSize: 'var(--text-xs)', color: 'var(--text-muted)', textDecoration: 'underline',
};

const SPIN_KEYFRAMES = `@keyframes kage-spin { to { transform: rotate(360deg); } } .kage-spin { animation: kage-spin 0.8s linear infinite; }`;
