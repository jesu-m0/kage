// The interface in English and Spanish. Spanish is the source: every text is written in Spanish in
// the code and wrapped in t(), and lib/i18n/en-*.js maps it to English (gettext style: the Spanish
// text IS the key). A text with no English entry still shows, in Spanish, instead of a blank.
// tools/check-i18n.mjs lists what's missing.
//
// Rules, for whoever adds a text:
//   · Numbers and names go in as {placeholders}, never glued with + or `${}`: word order changes
//     between languages. t('Hace {n} min', { n }).
//   · Singular/plural: tp(n, '{n} canal', '{n} canales'), two keys.
//   · Never split a sentence across JSX elements to bold a part of it: in the other language that
//     part lands somewhere else. tx('Pulsa {key} para abrir', { key: <kbd>OK</kbd> }).
//   · What the API says (errors, the event log, the VPN's notices) arrives in Spanish: tServer().
//   · Never call a local variable `t` in a file that imports it.
//
// The language is fixed for the whole page load (changing it reloads), so constants at the top of a
// client module can use t() too. The server renders in DEFAULT_LANG and that's fine: before the
// session is known there is nothing on screen but «Cargando…» (marked suppressHydrationWarning).

import { createElement, Fragment } from 'react';
import { EN, EN_SERVER } from './i18n/en';

// 'es' | 'en' | 'auto' (the browser's language, else English).
const DEFAULT_LANG = 'auto';

export const LANGS = ['es', 'en'];
// Each in its own language: that's how someone who can't read the current one finds theirs.
export const LANG_NAMES = { es: 'Español', en: 'English' };
const LOCALES = { es: 'es-ES', en: 'en-GB' };
const KEY = 'kage:lang';

function pick() {
  if (typeof window === 'undefined') return SERVER_LANG;
  try {
    const saved = localStorage.getItem(KEY);
    if (LANGS.includes(saved)) return saved;
  } catch { /* no localStorage */ }
  if (DEFAULT_LANG !== 'auto') return DEFAULT_LANG;
  for (const l of navigator.languages || [navigator.language]) {
    const code = String(l || '').slice(0, 2).toLowerCase();
    if (LANGS.includes(code)) return code;
  }
  return 'en';
}

export const SERVER_LANG = DEFAULT_LANG === 'auto' ? 'en' : DEFAULT_LANG;
export const lang = pick();
export const localeOf = () => LOCALES[lang];

export function setLang(next) {
  try { localStorage.setItem(KEY, next); } catch { /* no localStorage: this load only */ }
  window.location.reload();
}

const fill = (s, vars) => (vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s);
const lookup = (s) => (lang === 'en' && Object.hasOwn(EN, s) ? EN[s] : s);

export const t = (s, vars) => fill(lookup(s), vars);
export const tp = (n, one, many, vars) => t(n === 1 ? one : many, { n, ...vars });

// Like t(), but the holes take React nodes (a <b>, a <kbd>, a link).
export function tx(s, vars) {
  const parts = lookup(s).split(/(\{\w+\})/).map((p) => {
    const m = /^\{(\w+)\}$/.exec(p);
    return m && m[1] in vars ? vars[m[1]] : p;
  });
  return createElement(Fragment, null, ...parts);
}

export const clock = (ms) => new Date(ms).toLocaleTimeString(localeOf(), { hour: '2-digit', minute: '2-digit' });

// ---- What the API says ----------------------------------------------------------------------------
// The API writes Spanish. Most of it is fixed text; the rest are templates («Lista «{name}»: {n}
// canales») matched by turning the holes into wildcards. {msg} holds another API text and {place} a
// country, so those are translated in turn; the other holes (names, numbers) stay as they are.

let templates = null;
function compile() {
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return Object.entries(EN_SERVER)
    .filter(([es]) => /\{\w+\}/.test(es))
    // The most literal text first: a loose template must not eat what a precise one says better.
    .sort(([a], [b]) => b.replace(/\{\w+\}/g, '').length - a.replace(/\{\w+\}/g, '').length)
    .map(([es, en]) => {
      const names = [];
      const re = es.split(/(\{\w+\})/).map((p) => {
        const m = /^\{(\w+)\}$/.exec(p);
        if (!m) return esc(p);
        names.push(m[1]);
        return '(.+?)';
      }).join('');
      return { re: new RegExp(`^${re}$`, 's'), names, en };
    });
}

let places = null;
function placeInEnglish(label) {
  if (!places) {
    places = new Map();
    const es = new Intl.DisplayNames(['es'], { type: 'region' });
    const en = new Intl.DisplayNames(['en-GB'], { type: 'region' });
    for (let i = 0; i < 26 * 26; i += 1) {
      const code = String.fromCharCode(65 + Math.floor(i / 26), 65 + (i % 26));
      const name = es.of(code);
      if (name && name !== code && !places.has(name)) places.set(name, en.of(code));
    }
  }
  return places.get(label) || label;
}

export function tServer(s) {
  if (lang !== 'en' || typeof s !== 'string' || !s) return s;
  if (Object.hasOwn(EN_SERVER, s)) return EN_SERVER[s];
  templates ||= compile();
  for (const { re, names, en } of templates) {
    const m = re.exec(s);
    if (!m) continue;
    const vars = {};
    names.forEach((k, i) => {
      vars[k] = k === 'msg' ? tServer(m[i + 1]) : k === 'place' ? placeInEnglish(m[i + 1]) : m[i + 1];
    });
    return fill(en, vars);
  }
  return s;
}

// A VPN place ({ name, label }): the label is the country in Spanish, the name what the provider
// calls it, in English.
export const placeName = (c) => (c ? (lang === 'en' ? placeInEnglish(c.label) : c.label) : '');
