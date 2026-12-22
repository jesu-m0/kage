'use client';

import { useEffect } from 'react';
import { useRemoteControl } from '@/lib/remoteControl';
import { isTvShell } from '@/lib/tvShell';
import { t } from '@/lib/i18n';

const DEFAULT_TV_NAME = t('TV salón');

// Vinculación automática con el mando del móvil bajo el APK (html[data-tv]), desde CUALQUIER
// ruta de /tv/…: el APK no necesita gesto para autoplay ni fullscreen, así que no hay motivo
// para hacer pulsar "Vincular" a nadie. Si localStorage ya dice "vinculada", el provider la
// reanuda solo (su efecto corre justo después de este) y no hay que registrar dos veces. Un
// navegador de escritorio sigue pasando por /tv/vincular (ahí sí hace falta el gesto).
export default function TvAutoLink() {
  const remote = useRemoteControl();
  useEffect(() => {
    if (!remote || remote.enabled || !isTvShell()) return;
    let already = false;
    let name = DEFAULT_TV_NAME;
    try {
      already = localStorage.getItem('kage:tv:enabled') === '1' && !!localStorage.getItem('kage:tv:deviceId');
      name = localStorage.getItem('kage:tv:name') || name;
    } catch { /* sin localStorage no hay identidad que reanudar */ }
    if (already) return;
    remote.enable(name).catch(() => { /* el siguiente montaje lo reintenta */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remote?.enabled]);
  return null;
}
