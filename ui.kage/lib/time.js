// «Hace cuánto», siempre como distancia: "hace 3 días", "hace 2 meses". Nunca "ayer", "el domingo"
// ni una fecha suelta ("4 nov") — obligan a echar la cuenta y en la tele, de lejos, se leen peor.
// La usan las tarjetas de «Continuar viendo» (móvil y tele), la página del canal y el editor.
import { t, tp } from './i18n';

export function timeAgo(ts) {
  if (!ts) return null;
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return t('hace un momento');
  const m = Math.floor(s / 60);
  if (m < 60) return t('hace {n} min', { n: m });
  const h = Math.floor(m / 60);
  if (h < 24) return t('hace {n} h', { n: h });
  const d = Math.floor(h / 24);
  if (d < 30) return tp(d, 'hace {n} día', 'hace {n} días');
  const mo = Math.floor(d / 30);
  if (mo < 12) return tp(mo, 'hace {n} mes', 'hace {n} meses');
  const y = Math.max(1, Math.floor(d / 365)); // 360 days are 12 of these months, not yet a year
  return tp(y, 'hace {n} año', 'hace {n} años');
}
