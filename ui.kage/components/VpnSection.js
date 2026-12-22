'use client';

// Ajustes → «VPN»: which VPN Kage can go out through. The tunnel itself lives in another container
// (normally gluetun, any provider): here only how to reach it. After saving, the server tries it for
// real and says what happened. See api.kage core/vpn.js.

import { useEffect, useState } from 'react';
import { useSWRConfig } from 'swr';
import { api } from '@/lib/api';
import TextField from '@/components/TextField';
import { Button } from '@/components/ds';
import { Check, FORM, Locked, Note, Section, useAction } from '@/components/SettingsKit';
import { t, tServer } from '@/lib/i18n';

const KEYS = ['vpnProxyUrl', 'vpnControlUrl', 'vpnControlApiKey', 'aceEngineVpnUrl', 'vpnStrict'];

// What the test found, in one sentence. { error } = it doesn't work.
function verdict(r) {
  const says = (text) => ({ error: true, text });
  if (r.error) return says(t('No funciona: {error}.', { error: tServer(r.error) }));
  if (!r.enabled) return null;
  if (r.home) return says(t('Ese proxy sale con la misma dirección que tu casa: no está pasando por ninguna VPN.'));
  return {
    error: false,
    text: [
      t('Funciona.'),
      r.exit && t('Sale por {exit}.', { exit: `${r.exit.country ? `${r.exit.country} · ` : ''}${r.exit.ip}` }),
      r.countries > 0 && t('Puedes elegir entre {n} sitios.', { n: r.countries }),
      t('Se enciende con el botón del escudo, arriba.'),
    ].filter(Boolean).join(' '),
  };
}

export default function VpnSection({ settings, save }) {
  const { mutate } = useSWRConfig();
  const initial = () => Object.fromEntries(KEYS.map((k) => [k, settings[k].value]));
  const [form, setForm] = useState(initial);
  const [manage, setManage] = useState(!!settings.vpnControlUrl.value);
  const [result, setResult] = useState(null);
  const action = useAction();
  const saved = JSON.stringify(KEYS.map((k) => [settings[k].value, settings[k].set]));
  // What was saved may come back tidier than what was typed (no trailing slash…).
  useEffect(() => { setForm(initial()); setManage(!!settings.vpnControlUrl.value); }, [saved]);

  const locked = KEYS.filter((k) => settings[k].locked);
  const wanted = manage || settings.vpnControlUrl.locked ? form : { ...form, vpnControlUrl: '' };
  const patch = Object.fromEntries(KEYS
    .filter((k) => !settings[k].locked && wanted[k] !== settings[k].value)
    .map((k) => [k, wanted[k]]));
  const dirty = Object.keys(patch).length > 0;
  const field = (key) => ({ value: form[key], disabled: settings[key].locked, onChange: (e) => setForm({ ...form, [key]: e.target.value }) });

  const test = async () => setResult(verdict(await api('/admin/vpn/test', { method: 'POST' })));
  async function submit(e) {
    e.preventDefault();
    setResult(null);
    await action.run(async () => {
      if (dirty) await save(patch);
      setForm((f) => ({ ...f, vpnControlApiKey: '' })); // saved, and it never comes back to be shown
      await test();
      await Promise.all([mutate('/vpn'), mutate('/vpn/countries')]);
    });
  }

  return (
    <Section icon="shield" title="VPN" text={t('Opcional. Para que Kage salga a internet por una VPN hace falta su contenedor al lado: lo normal es gluetun, que vale para casi todos los proveedores.')}>
      <form onSubmit={submit} style={FORM}>
        <TextField label={t('Dirección de su proxy HTTP')} type="url" inputMode="url" placeholder="http://gluetun:8888" {...field('vpnProxyUrl')} />
        {form.vpnProxyUrl && (
          <>
            {!settings.vpnControlUrl.locked && (
              <Check checked={manage} onChange={setManage}>{t('Es gluetun: elegir el país y encenderla desde Kage')}</Check>
            )}
            {manage && (
              <>
                <TextField label={t('Dirección del mando de gluetun')} type="url" inputMode="url" placeholder="http://gluetun:8000" required {...field('vpnControlUrl')} />
                <TextField label={t('Clave del mando')} type="password" autoComplete="off" required={!settings.vpnControlApiKey.set && !settings.vpnControlApiKey.locked}
                  placeholder={settings.vpnControlApiKey.set ? t('Guardada') : ''} hint={t('La misma que le has puesto a gluetun.')} {...field('vpnControlApiKey')} />
              </>
            )}
            {settings.aceEngineUrl.value && (
              <TextField label={t('Motor de Acestream dentro de la VPN')} type="url" inputMode="url" placeholder="http://gluetun:6878"
                hint={t('Sin él, los canales Acestream no se abren con la VPN puesta.')} {...field('aceEngineVpnUrl')} />
            )}
            {settings.vpnStrict.locked ? null : (
              <Check checked={form.vpnStrict} onChange={(on) => setForm({ ...form, vpnStrict: on })}>{t('Si la VPN se cae, no abrir canales hasta que vuelva')}</Check>
            )}
          </>
        )}
        {locked.length > 0 && <Locked env={locked.map((k) => settings[k].env).join(', ')} />}
        {action.error && <Note error>{action.error}</Note>}
        {result && !dirty && <Note error={result.error}>{result.text}</Note>}
        {(dirty || form.vpnProxyUrl) && (
          <div><Button type="submit" variant="secondary" disabled={action.busy}>{action.busy ? t('Probando…') : dirty ? t('Guardar y probar') : t('Probar')}</Button></div>
        )}
      </form>
    </Section>
  );
}
