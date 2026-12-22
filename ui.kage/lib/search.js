// Buscar un canal: UNA sola forma de buscar para toda la app (Inicio, Explorar, Mando). Antes cada
// pantalla tenía la suya y no encontraban lo mismo: Explorar perdonaba acentos y miraba la Guía,
// el Mando no. Es todo en cliente: el catálogo ya está cargado.
//
// Perdona mayúsculas y acentos ("campeon" encuentra "Campeones") y mira también lo que el canal echa
// ahora o después según la Guía ("cocina" encuentra el canal que da ese programa, no solo "Canal
// Cocina").

import { clock, t } from './i18n';
import { ALIASES } from './aliases';

export const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

const expand = (q) => {
  const out = [q];
  for (const [a, b] of ALIASES) {
    if (q.includes(a)) out.push(q.replace(a, b));
    if (q.includes(b)) out.push(q.replace(b, a));
  }
  return out;
};

export const fmtClock = clock;

// Todos los canales en una lista plana, sin repetir (un canal propio sale en «Mis canales» y en su
// categoría), cada uno con el nombre de su sección.
export function flatten(categories) {
  const out = [];
  const seen = new Set();
  for (const c of categories || []) {
    for (const it of c.items || []) {
      if (seen.has(it.id)) continue;
      seen.add(it.id);
      out.push({ ...it, category: c.name });
    }
  }
  return out;
}

// Resultados ordenados: primero los que EMPIEZAN por lo escrito, luego los que lo contienen en el
// nombre, luego por lo que echan (ahora antes que después) y al final por sección o descripción.
// Cada uno dice por qué ha salido (`why`): un resultado que solo coincide por el programa parecería
// aleatorio si la fila no lo contara ("Ahora · Cocina fácil").
//   → [{ it, why: 'name' | 'now' | 'next' | 'section', meta }]   (meta = texto para la fila, o undefined)
export function searchChannels(categories, epg, rawQuery) {
  const query = fold(String(rawQuery || '').trim());
  if (!query) return [];
  const terms = expand(query);
  const has = (s) => { const f = fold(s); return terms.some((x) => f.includes(x)); };
  const starts = (s) => {
    const f = fold(s);
    // "la 1" empieza por "la"; "canal cocina" también cuenta como que empieza por "cocina".
    return terms.some((x) => f.startsWith(x) || f.split(/[\s·\-—/]+/).some((w) => w.startsWith(x)));
  };
  const buckets = { starts: [], name: [], now: [], next: [], section: [] };
  for (const it of flatten(categories)) {
    const guide = epg?.channels?.[it.id];
    if (has(it.title)) buckets[starts(it.title) ? 'starts' : 'name'].push({ it, why: 'name', meta: undefined });
    else if (guide?.now && has(guide.now.title)) buckets.now.push({ it, why: 'now', meta: `${t('Ahora')} · ${guide.now.title}` });
    else if (guide?.next && has(guide.next.title)) buckets.next.push({ it, why: 'next', meta: `${fmtClock(guide.next.start)} · ${guide.next.title}` });
    else if (has(it.category) || has(t(it.category)) || has(it.description)) buckets.section.push({ it, why: 'section', meta: undefined });
  }
  return [...buckets.starts, ...buckets.name, ...buckets.now, ...buckets.next, ...buckets.section];
}
