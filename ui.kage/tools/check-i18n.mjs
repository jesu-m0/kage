// Checks the English dictionary (lib/i18n/) against the code. From ui.kage/, without node installed:
//
//   docker run --rm -v "$PWD/..":/app -w /app/ui.kage node:22-bookworm-slim node tools/check-i18n.mjs [--todo] [--unused] [--api]
//
// By default it lists every t('…') / tx('…') / tp(n, '…', '…') whose Spanish text has no English
// entry, or whose {placeholders} differ, and exits 1 if there's any.
//   --todo    Spanish-looking text not wrapped in t() yet (a heuristic: expect some noise)
//   --unused  entries no literal t() uses (they may be data translated when shown: section names…)
//   --api     messages in ../api.kage/src that tServer() wouldn't translate (a heuristic too)

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const args = new Set(process.argv.slice(2));
let problems = 0;
const problem = (line) => { console.log(line); problems += 1; };

// lib/i18n/*.js are ES modules that node would load as CommonJS: load copies named .mjs.
async function loadDictionaries() {
  const dir = join(root, 'lib/i18n');
  const tmp = mkdtempSync(join(tmpdir(), 'i18n-'));
  try {
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.js'))) {
      const src = readFileSync(join(dir, f), 'utf8');
      // A repeated key inside one object: the last one wins in silence, so say it.
      const seen = new Set();
      for (const m of src.matchAll(/^ {2}(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"|([\wÀ-ÿ]+)):/gm)) {
        const k = m[1] ?? m[2] ?? m[3];
        if (seen.has(k)) problem(`DOBLE  ${f}  «${k}»`);
        seen.add(k);
      }
      writeFileSync(join(tmp, f.replace(/\.js$/, '.mjs')), src.replace(/from '\.\/([\w-]+)'/g, "from './$1.mjs'"));
    }
    return await import(pathToFileURL(join(tmp, 'en.mjs')).href);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function files(base, dir, skip = []) {
  const out = [];
  for (const name of readdirSync(join(base, dir))) {
    const rel = `${dir}/${name}`;
    if (skip.some((s) => rel.startsWith(s))) continue;
    if (statSync(join(base, rel)).isDirectory()) out.push(...files(base, rel, skip));
    else if (rel.endsWith('.js')) out.push(rel);
  }
  return out;
}

const STR = String.raw`(['"\x60])((?:\\.|(?!\1)[^\\])*)\1`;
const T_CALL = new RegExp(String.raw`\bt[x]?\(\s*${STR}`, 'g');
const TP_CALL = new RegExp(String.raw`\btp\(\s*[^,]+,\s*${STR}\s*,\s*(['"\x60])((?:\\.|(?!\3)[^\\])*)\3`, 'g');
const unescape = (s) => s.replace(/\\(['"\x60\\])/g, '$1').replace(/\\n/g, '\n');
const holes = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
const SPANISH = /[áéíóúñ¿¡«]|\b(de|del|la|las|el|los|que|tu|tus|en|con|sin|por|para|una|uno|aquí|esta|este|otra|otro|canal|canales|fuente|fuentes|lista)\b/i;

const { EN, EN_SERVER } = await loadDictionaries();
for (const [k, v] of Object.entries(EN_SERVER)) {
  if (holes(k) !== holes(v)) problem(`HUECOS en-server.js  «${k}» → «${v}»`);
}

const used = new Set();
const todo = [];
for (const f of ['app', 'components', 'lib'].flatMap((d) => files(root, d, ['lib/i18n']))) {
  const src = readFileSync(join(root, f), 'utf8');
  const lineOf = (i) => src.slice(0, i).split('\n').length;
  // A local `t` (a callback's parameter, a timer…) hides the translator: a t('…') inside it fails
  // at runtime, not at build time.
  const imports = /import \{([^}]*)\} from '(?:@\/lib|\.|\.\.)\/i18n'/.exec(src)?.[1] || '';
  const names = imports.split(',').map((s) => s.trim());
  if (names.includes('t')) {
    for (const m of src.matchAll(/\(\s*t\s*[,)]|\bt\s*=>|\b(?:const|let|var)\s+t\s*=|\[\w+,\s*t\]\s+of|function\s*\w*\(\s*t\b/g)) {
      problem(`SOMBRA ${f}:${lineOf(m.index)}  «${m[0].trim()}» tapa a t()`);
    }
  }
  const keys = [];
  for (const m of src.matchAll(T_CALL)) keys.push([unescape(m[2]), m.index]);
  for (const m of src.matchAll(TP_CALL)) keys.push([unescape(m[2]), m.index], [unescape(m[4]), m.index]);
  if (keys.length) {
    for (const fn of ['t', 'tp', 'tx']) {
      if (new RegExp(`(?<![\\w.])${fn}\\(\\s*[^)]`).test(src) && !names.includes(fn)) problem(`IMPORT ${f}  usa ${fn}() sin importarlo`);
    }
  }
  for (const [k, i] of keys) {
    if (k.includes('${')) { problem(`TEMPLATE ${f}:${lineOf(i)}  t() con \${…}: usa {huecos}`); continue; }
    used.add(k);
    if (!Object.hasOwn(EN, k)) problem(`FALTA  ${f}:${lineOf(i)}  «${k}»`);
    else if (holes(k) !== holes(EN[k])) problem(`HUECOS ${f}:${lineOf(i)}  «${k}» → «${EN[k]}»`);
  }
  if (args.has('--todo')) {
    src.split('\n').forEach((line, n) => {
      if (/^\s*(\*|\/\*|\/\/|\{\/\*|import )/.test(line)) return;
      const code = line.replace(/(^|\s)\/\/ .*$/, '');
      const add = (s) => todo.push(`${f}:${n + 1}  ${s.trim().slice(0, 100)}`);
      for (const m of code.matchAll(/>([^<>{}]*[A-Za-zÀ-ÿ]{3,}[^<>{}]*)(?:<|\{|$)/g)) if (SPANISH.test(m[1]) && !/[=;`']/.test(m[1])) add(m[1]);
      if (/^\s+[A-ZÁÉÍÓÚ¿¡][^=;`'(){}<>]*$/.test(code) && SPANISH.test(code)) add(code);
      for (const m of code.matchAll(new RegExp(STR, 'g'))) {
        const s = unescape(m[2]);
        if (s.length < 3 || !SPANISH.test(s) || (/^[\w./:-]+$/.test(s))) continue;
        if (/\bt[x]?\(\s*$|\btp\([^)]*$|\btp\(.*,\s*$/.test(code.slice(0, m.index))) continue;
        add(s);
      }
    });
  }
}

if (args.has('--todo')) {
  console.log(`\n— sin t() todavía (${todo.length}) —`);
  for (const l of todo) console.log(l);
}
if (args.has('--unused')) {
  const un = Object.keys(EN).filter((k) => !used.has(k));
  console.log(`\n— en el diccionario sin t() literal (${un.length}) —`);
  for (const k of un) console.log(`«${k}»`);
}
if (args.has('--api') && existsSync(join(root, '../api.kage/src'))) {
  // `${…}` in the API's template strings is a hole here, whatever its name.
  const shape = (s) => s.replace(/\{\w+\}/g, '{}');
  const known = new Set(Object.keys(EN_SERVER).map(shape));
  const api = join(root, '../api.kage/src');
  const missing = [];
  for (const f of files(api, '.')) {
    const src = readFileSync(join(api, f), 'utf8');
    src.split('\n').forEach((line, n) => {
      if (/^\s*(\*|\/\*|\/\/|--)/.test(line) || /console\.|\blog(?:\.\w+)?\(/.test(line)) return;
      for (const m of line.replace(/(^|\s)\/\/ .*$/, '').matchAll(new RegExp(STR, 'g'))) {
        const s = unescape(m[2]).replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, '{}');
        if (!/\s/.test(s) || !SPANISH.test(s) || known.has(s)) continue;
        missing.push(`${f.slice(2)}:${n + 1}  ${s}`);
      }
    });
  }
  console.log(`\n— mensajes de la API que tServer() no conoce (${missing.length}) —`);
  for (const l of missing) console.log(l);
}
console.log(`\n${Object.keys(EN).length} + ${Object.keys(EN_SERVER).length} entradas · ${used.size} textos con t() · ${problems} problemas`);
process.exit(problems ? 1 : 0);
