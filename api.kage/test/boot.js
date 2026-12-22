// Starts the real server on a throwaway database and a free port. For the *.test.js files.
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});

async function boot(t, env, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kage-test-'))) {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(__dirname, '../src/server.js')], {
    env: { PATH: process.env.PATH, PORT: port, DATA_DIR: dir, PROBE_EVERY_MS: '0', ...env }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  t.after(() => child.kill());
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i += 1) {
    if (child.exitCode !== null || i > 100) throw new Error(`the server did not start: ${log}`);
    try { await fetch(`${url}/health`); break; } catch { await wait(50); }
  }
  // A browser: keeps its cookie between calls. A string body goes as text/plain, the rest as JSON.
  const browser = (headers = {}) => {
    let cookie = '';
    return async (method, p, body, extra = {}) => {
      const text = typeof body === 'string';
      const res = await fetch(url + p, {
        method,
        headers: { ...headers, ...extra, ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': text ? 'text/plain' : 'application/json' } : {}) },
        body: body && !text ? JSON.stringify(body) : body,
      });
      const set = res.headers.get('set-cookie');
      if (set) cookie = /^kage_session=;/.test(set) ? '' : set.split(';')[0];
      const raw = await res.text();
      let json = null;
      try { json = JSON.parse(raw); } catch { /* not json */ }
      return { status: res.status, set, body: json, raw };
    };
  };
  return { browser, dir, log: () => log, stop: () => new Promise((r) => { child.once('exit', r); child.kill(); }) };
}

module.exports = { boot, wait };
