// Kage's VPN — the global switch in the navbar ("Directo" / "VPN · Francia").
// ONE choice for the whole app: whoever flips it flips it for everyone, every player
// reloads onto the new route, and it stays until someone changes it. No per-channel or per-user
// routing on purpose — it is the server that goes out, identically for every viewer.
//
// Two ways to have one, both set in Ajustes or by environment (config.js):
//   · managed  — a gluetun container next to Kage, any provider, plus its control server: Kage picks
//                the country, starts and stops the tunnel, and restarts it when it dies.
//   · external — just an HTTP proxy that goes out through some VPN. Kage only decides whether to use
//                it: no country, nothing to start or restart; it checks that the proxy works.
//
// Plumbing. A gluetun container (`kage-vpn`) owns the tunnel; this module drives it over its HTTP
// control server (API key) and never needs the Docker socket. "Route" is how Kage reaches sources:
//   · direct — what Kage always did: the `acestream` engine, plain fetch for IPTV.
//   · vpn    — the SECOND engine (`acestream-vpn`, inside gluetun's network namespace, so all its
//              P2P goes through the tunnel or nowhere) and IPTV through gluetun's HTTP proxy, with
//              names resolved by gluetun's DNS (inside the tunnel; the ISP's DNS can lie).
// Two engines because the engine has no proxy support and its network is fixed at creation: a
// switch can't move it, but it can choose which one to talk to.
//
// What someone CHOSE (mode + country + who/when) is persisted (vpn_state). What is HAPPENING is
// live state reconciled against gluetun every few seconds: connecting, up (exit ip), or failed.
// The effective route only becomes 'vpn' once the tunnel is really up — while a switch connects,
// viewers keep playing on the old route — and a chosen VPN that stays down for vpnFallbackMs falls
// back to direct (and says so): here the VPN is about REACHING sources, not hiding, so a dead tunnel
// must not take the TV with it. Players poll GET /vpn and reload when `routeKey` changes.
// With config.vpnStrict it is the other way round (whoever uses the VPN for privacy): from the
// moment someone chooses the VPN nothing goes out directly, so while it's down no channel opens.

const fs = require('fs');
const dns = require('dns');
const { ProxyAgent, fetch: undiciFetch } = require('undici');
const { buildPlaces, factsOf, spanishName } = require('./vpnPlaces');

const CTL_TIMEOUT_MS = 6000; // gluetun's control server is local; anything slower means trouble
const CTL_APPLY_TIMEOUT_MS = 20000; // a settings/status PUT waits for the tunnel to stop and start
const TICK_FAST_MS = 2000; // while something is changing (booting, connecting, switching)
const TICK_SLOW_MS = 15000; // steady: notice a tunnel that died or changed server on its own
// kage-api supervises the tunnel itself (gluetun runs with HEALTH_RESTART_VPN=off, see reconcileOnce):
const START_GRACE_MS = 20000; // a (re)started tunnel gets this long before its traffic is judged
const DEAD_AFTER_MS = 10000; // past the grace, this long without traffic = dead → another server
const STUCK_STOPPING_MS = 60000; // "stopping" this long = gluetun hung; only a container restart helps
const FACTS_TTL_MS = 10 * 60000; // which provider gluetun has: re-read now and then (it may be recreated)
const NO_DNS_MS = 10 * 60000; // an external proxy whose host has no DNS server: don't ask it again for a while

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

// What the VPN route hands to safeFetch while nothing may go out (config.vpnStrict).
const BLOCKED = { blocked: true };

function createVpn({ db, config, events }) {
  // Read from config every time: an admin can set the VPN up from Ajustes while Kage runs.
  // A control server without its key is a VPN half set up (our compose always passes the urls; the
  // switch appears once the key is in .env), not an external one.
  const managed = () => !!(config.vpnProxyUrl && config.vpnControlUrl && config.vpnControlApiKey);
  const enabled = () => !!config.vpnProxyUrl && (managed() || !config.vpnControlUrl);

  db.prepare("INSERT OR IGNORE INTO vpn_state (id, mode) VALUES (1, 'direct')").run();
  const readChoice = () => db.prepare('SELECT mode, country, changed_by, changed_at FROM vpn_state WHERE id = 1').get();
  let choice = readChoice();

  // ---- countries (gluetun's servers.json, re-read only when it changes) ----------------------
  // "Country" is whatever the provider goes by: a few only have regions or cities (vpnPlaces.js).
  // Empty = nothing to choose: an external proxy, a custom WireGuard server, or a gluetun whose
  // folder isn't shared with Kage. Then the switch is just on or off.
  let facts = null; // the provider gluetun is set up with, once it has told us
  let factsAt = 0;
  const NO_PLACES = { axis: 'countries', list: [] };
  let placesCache = { mtimeMs: -1, places: NO_PLACES };
  function places() {
    if (!managed() || !facts) return NO_PLACES;
    let st;
    try {
      st = fs.statSync(config.vpnServersFile);
    } catch {
      return placesCache.places;
    }
    if (st.mtimeMs === placesCache.mtimeMs) return placesCache.places;
    try {
      const data = JSON.parse(fs.readFileSync(config.vpnServersFile, 'utf8'));
      const servers = (data[facts.provider] && data[facts.provider].servers) || [];
      placesCache = { mtimeMs: st.mtimeMs, places: buildPlaces(servers, facts) };
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error('[kage] vpn: unreadable servers file', config.vpnServersFile, '-', e.message);
    }
    return placesCache.places;
  }
  const countries = () => places().list;
  function learnFacts(settings) {
    const next = factsOf(settings);
    factsAt = Date.now();
    if (JSON.stringify(next) === JSON.stringify(facts)) return;
    facts = next;
    placesCache = { mtimeMs: -1, places: NO_PLACES };
  }
  const findCountry = (name) => {
    if (!name) return null;
    const n = String(name).toLowerCase();
    return countries().find((c) => c.name.toLowerCase() === n) || null;
  };
  // Display shape of a country name, even if it vanished from the list (label = the raw name).
  const countryInfo = (name) => {
    if (!name) return null;
    const c = findCountry(name);
    return c ? { name: c.name, code: c.code, label: c.label } : { name, code: null, label: name };
  };
  const defaultCountry = () => {
    for (const f of config.vpnFeatured) if (findCountry(f)) return findCountry(f).name;
    const all = countries();
    return all.length ? all[0].name : null;
  };
  // Where the tunnel should come out, or null when there's nothing to choose. One chosen with
  // another provider that this one doesn't have doesn't count.
  function place() {
    if (!managed()) return null;
    if (!countries().length) return facts && facts.provider === 'custom' ? null : choice.country;
    return findCountry(choice.country) ? findCountry(choice.country).name : defaultCountry();
  }
  // "VPN · Francia", or just "VPN" when there's no place to name.
  const vpnName = (info = shownCountry()) => (info ? `VPN · ${info.label}` : 'VPN');
  // The place on screen: the chosen one or, with nothing to choose, where the proxy comes out.
  function shownCountry() {
    const chosen = place();
    if (chosen) return countryInfo(chosen);
    const code = exit && exit.code;
    return code ? { name: code, code, label: spanishName(code, code) } : null;
  }

  // ---- gluetun's control server ----------------------------------------------------------------
  async function ctl(method, path, body, timeoutMs = CTL_TIMEOUT_MS) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(`${config.vpnControlUrl}${path}`, {
        method,
        signal: ctrl.signal,
        headers: {
          'X-API-Key': config.vpnControlApiKey,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      if (!res.ok) throw httpError(res.status, `gluetun ${method} ${path} → ${res.status} ${text.slice(0, 160).trim()}`);
      try {
        return JSON.parse(text);
      } catch {
        return text.trim(); // PUT /v1/vpn/settings answers plain text ("running", "settings left unchanged")
      }
    } finally {
      clearTimeout(t);
    }
  }

  // ---- DNS inside the tunnel ---------------------------------------------------------------------
  // gluetun runs a DNS forwarder (DNS over TLS through the tunnel, rebinding protection on) on :53.
  // The SSRF guard asks it instead of the host's resolver while the route is vpn, so it judges the
  // same address the proxy will connect to. If it can't be reached at all, fall back to the system
  // resolver (today's behaviour) rather than fail every channel.
  // Behind an external proxy there may be no DNS server at all: that is remembered for a while,
  // or every fetch would wait for it.
  let dnsServer = null;
  let noDnsUntil = 0;
  const resolveHere = async (host) => (await dns.promises.lookup(host, { all: true })).map((x) => x.address);
  async function resolveViaVpn(host) {
    if (Date.now() < noDnsUntil) return resolveHere(host);
    try {
      if (!dnsServer) dnsServer = (await dns.promises.lookup(new URL(config.vpnProxyUrl).hostname, { family: 4 })).address;
      const r = new dns.promises.Resolver(managed() ? { timeout: 3000, tries: 2 } : { timeout: 1500, tries: 1 });
      r.setServers([dnsServer]);
      const [a, aaaa] = await Promise.allSettled([r.resolve4(host), r.resolve6(host)]);
      const out = [...(a.status === 'fulfilled' ? a.value : []), ...(aaaa.status === 'fulfilled' ? aaaa.value : [])];
      if (out.length) return out;
      const err = a.reason || aaaa.reason || new Error('no addresses');
      if (err.code === 'ECONNREFUSED' || err.code === 'ETIMEOUT') throw Object.assign(err, { unreachable: true });
      throw err;
    } catch (e) {
      if (!e.unreachable) throw e;
      dnsServer = null; // gluetun may have been recreated with another ip
      if (!managed()) noDnsUntil = Date.now() + NO_DNS_MS;
      return resolveHere(host);
    }
  }

  // ---- live state ---------------------------------------------------------------------------------
  let dispatcher = null; // undici ProxyAgent → gluetun's HTTP proxy; renewed when the exit changes
  let route = 'direct'; // effective route right now
  let routeKey = 'direct'; // 'direct' | 'vpn:<exit ip>' — players reload when it changes
  let exit = null; // { ip, city, region, country, code, org } of the tunnel while route is vpn
  let lastChange = null; // { text, at } — why the route last changed (the players' banner)
  let pending = null; // { text, route } a user action whose effect is still on its way
  let gluetunStatus = 'unknown';
  let downSince = null; // since when the chosen VPN has not been up
  let failed = false; // the chosen VPN gave up → fallen back to direct
  let ctlError = null; // why gluetun refused or didn't answer, in plain words
  let booted = !enabled(); // first reconcile done (nothing to reconcile without a VPN)
  let setup = 0; // +1 every time the VPN is set up differently (reconfigure)
  let rotating = false; // "Otro servidor" asked and the new server is not up yet
  let restartPending = false; // stop the running tunnel at the next safe pass (rotate)
  let lastStartAt = Date.now(); // last time the tunnel was (re)started — boot counts
  let badSince = null; // since when a running tunnel passes no traffic
  let stoppingSince = null; // since when gluetun says "stopping"
  let lastLoggedError = null;
  // The prober's lease on the tunnel (2026-12-17): with Kage in Direct it may ask for the tunnel to
  // check sources through the VPN too. This module still starts and stops it — the prober only
  // asks, so there is still ONE actor driving gluetun (§6). The route stays Direct the whole time:
  // nobody's player reloads, nothing in the navbar changes.
  let holdUntil = 0;
  let tunnelExit = null; // the exit while the tunnel passes traffic, whatever the route
  let tunnelExitIp = null; // last exit ip seen (kept over a blip, cleared when the tunnel stops)
  let tunnelUpSince = 0; // when the current exit first passed traffic (the VPN engine restarts on it)
  let probeDispatcher = null; // the prober's own pool through gluetun's proxy

  // Whether someone CHOSE the VPN (the route), and whether the tunnel should run at all (the route,
  // or the prober's lease — in that case on the last country used, so its results are about it).
  const wanted = () => enabled() && choice.mode === 'vpn';
  const holding = () => enabled() && config.probeVpnInDirect !== false && holdUntil > Date.now();
  const tunnelWanted = () => wanted() || holding();
  // Someone chose the VPN, it isn't up, and going out without it is not allowed.
  const blocked = () => wanted() && config.vpnStrict && route !== 'vpn';

  // `quiet` = the first pass after boot re-discovering the route that was already in place (a
  // kage-api restart is not a change: no banner, no event, and no player reloads over it).
  function setRoute(next, nextExit, autoText, quiet = false) {
    const key = next === 'vpn' && nextExit ? `vpn:${nextExit.ip}` : 'direct';
    exit = next === 'vpn' ? nextExit : null;
    route = next === 'vpn' && nextExit ? 'vpn' : 'direct';
    if (key === routeKey) return;
    const prev = routeKey;
    routeKey = key;
    if (route === 'vpn') {
      // Fresh pool: tunnels CONNECTed through the previous exit are dead.
      if (dispatcher) dispatcher.close().catch(() => {});
      dispatcher = new ProxyAgent(config.vpnProxyUrl);
    }
    // eslint-disable-next-line no-console
    console.log(`[kage] vpn route ${prev} → ${key}${exit && exit.city ? ` (${exit.city})` : ''}${quiet ? ' (boot)' : ''}`);
    if (quiet) return;
    // The user's words only if the route went where they asked; a VPN that fell back to direct
    // instead is the automatic message, not "Ana ha activado VPN".
    const text = pending && pending.route === route ? pending.text : autoText;
    pending = null;
    lastChange = { text, at: Date.now() };
    events.record({ level: route === 'vpn' || !failed ? 'info' : 'warn', type: 'vpn', text: `🛡 ${text}` });
  }

  // Is the tunnel REALLY up? Asked through it: gluetun's proxy → its DNS → Cloudflare. gluetun's own
  // verdict is not enough: its periodic check is a ping a minute and a TLS dial every 5 min, and on
  // 2026-10-13 tunnels sat "healthy" for minutes passing nothing; its ip lookup also fails on working
  // tunnels ("all fetchers failed") and never retries. A fresh agent each time: a pooled CONNECT
  // through a tunnel that was just restarted would hang and read as dead.
  async function probeExit() {
    let agent = null;
    try {
      agent = new ProxyAgent(config.vpnProxyUrl);
      return await whereAmI(agent);
    } catch {
      return null;
    } finally {
      if (agent) agent.close().catch(() => {});
    }
  }
  // The public address that a way out shows (config.vpnCheckUrl answers "ip=…" and "loc=XX").
  async function whereAmI(dispatcher) {
    const res = await undiciFetch(config.vpnCheckUrl, { ...(dispatcher ? { dispatcher } : {}), signal: AbortSignal.timeout(5000) });
    const text = await res.text();
    const ip = (/^ip=(.+)$/m.exec(text) || [])[1];
    if (!ip) return null;
    const loc = (/^loc=([A-Z]{2})$/m.exec(text) || [])[1] || null;
    return { ip, city: null, region: null, country: loc ? spanishName(loc, loc) : null, code: loc, org: null };
  }

  // The exit while the tunnel passes traffic (null otherwise); gluetun's details when they match.
  async function readExit() {
    const seen = await probeExit();
    if (!seen || !managed()) return seen;
    try {
      const ip = await ctl('GET', '/v1/publicip/ip');
      if (ip && ip.public_ip === seen.ip) return { ...seen, city: ip.city || null, region: ip.region || null, country: ip.country || null, org: ip.organization || null };
    } catch { /* details are optional */ }
    return seen;
  }

  // gluetun's settings, keeping only what we need of them (they carry the private key: factsOf).
  async function readSettings() {
    const settings = await ctl('GET', '/v1/vpn/settings');
    learnFacts(settings);
    return settings;
  }
  const sameCountry = (settings, want) => {
    if (!want) return true;
    const have = (settings && settings.provider && settings.provider.server_selection && settings.provider.server_selection[places().axis]) || [];
    return have.length === 1 && have[0].toLowerCase() === want.toLowerCase();
  };

  // One pass: push the chosen state into gluetun, read back what's real, derive the route.
  //
  // kage-api is the ONLY one that restarts the tunnel. gluetun runs with HEALTH_RESTART_VPN=off
  // because v3.41.3 restarts on its own when a check fails, and a control PUT landing during that
  // first check makes the two restarts cancel each other in a loop (~5/s) until it hangs in
  // "stopping" for good (qdm12/gluetun#3485, fixed upstream 2026-09-23, unreleased; it hit us
  // 2026-10-13). With one actor there is nothing to race. So this pass:
  //   · stopped → set the country (the one safe moment to change it) and start;
  //   · running → judge it by real traffic (probeExit). Dead for DEAD_AFTER_MS past the
  //     START_GRACE_MS of its start, or the wrong country, or "Otro servidor" → stop it; the next
  //     pass starts it again and gluetun picks another server of the country.
  // With an external proxy there is nothing to drive: it only looks whether the proxy works.
  async function reconcileOnce() {
    const mine = setup;
    const on = tunnelWanted(); // whether the TUNNEL should run
    const routeWant = wanted(); // whether the ROUTE should be the VPN (only a person's choice)
    const now = Date.now();
    let want = null; // where it should come out (null = nothing to choose)
    let st = 'unreachable';
    let up = null;
    if (!managed()) {
      st = 'external';
      if (on) up = await probeExit();
      ctlError = on && !up ? 'el proxy de la VPN no responde' : null;
    } else try {
      st = (await ctl('GET', '/v1/vpn/status')).status;
      if (!facts || now - factsAt > FACTS_TTL_MS) await readSettings();
      want = place();
      if (st !== 'stopping') stoppingSince = null;
      if (!on) {
        restartPending = false;
        if (st === 'running' || st === 'starting') {
          await ctl('PUT', '/v1/vpn/status', { status: 'stopped' }, CTL_APPLY_TIMEOUT_MS);
          st = 'stopped';
        }
      } else if (st === 'stopping') {
        if (stoppingSince === null) stoppingSince = now;
        if (now - stoppingSince >= STUCK_STOPPING_MS && lastLoggedError !== 'stuck') {
          lastLoggedError = 'stuck';
          // eslint-disable-next-line no-console
          console.error('[kage] vpn: gluetun lleva', Math.round((now - stoppingSince) / 1000), 's en "stopping" — atascado; lo reinicia vpn-watchdog.sh');
        }
      } else if (st === 'stopped' || st === 'crashed') {
        if (!routeWant) {
          // eslint-disable-next-line no-console
          console.log(`[kage] vpn: enciendo el túnel para comprobar fuentes${want ? ` (${want})` : ''}; Kage sigue en Directo`);
        }
        if (!sameCountry(await readSettings(), want)) {
          await ctl('PUT', '/v1/vpn/settings', { provider: { server_selection: { [places().axis]: [want] } } }, CTL_APPLY_TIMEOUT_MS);
        }
        // A settings PUT may have started it already.
        const after = (await ctl('GET', '/v1/vpn/status')).status;
        if (after === 'stopped' || after === 'crashed') await ctl('PUT', '/v1/vpn/status', { status: 'running' }, CTL_APPLY_TIMEOUT_MS);
        restartPending = false;
        lastStartAt = Date.now();
        badSince = null;
        st = 'starting';
      } else {
        // running / starting
        const wrongCountry = !sameCountry(await readSettings(), want);
        if (st === 'running') up = await readExit();
        const graceOver = now - lastStartAt >= START_GRACE_MS;
        if (up) badSince = null;
        else if (graceOver && badSince === null) badSince = now;
        const dead = !up && graceOver && badSince !== null && now - badSince >= DEAD_AFTER_MS;
        let why = null;
        if (wrongCountry && (up || graceOver)) why = `cambio de país a ${want}`;
        else if (restartPending && (up || graceOver)) why = 'otro servidor';
        else if (dead) why = `sin tráfico desde hace ${Math.round((now - badSince) / 1000)} s`;
        if (why) {
          // eslint-disable-next-line no-console
          console.log(`[kage] vpn: reinicio el túnel (${why})`);
          if (dead && routeWant) events.record({ level: 'warn', type: 'vpn', text: '🛡 La VPN no pasaba tráfico · cambiando de servidor' });
          await ctl('PUT', '/v1/vpn/status', { status: 'stopped' }, CTL_APPLY_TIMEOUT_MS);
          st = 'stopped';
          up = null;
          again = true; // start it right away, on the next pass
        }
      }
      if (lastLoggedError !== 'stuck' || st !== 'stopping') lastLoggedError = null;
      ctlError = st === 'stopping' && stoppingSince !== null && now - stoppingSince >= STUCK_STOPPING_MS ? 'la VPN se ha atascado; se reinicia sola en un minuto' : null;
    } catch (e) {
      ctlError = e.status === 400 ? 'ese país no está disponible ahora mismo'
        : e.status === 401 || e.status === 403 ? 'gluetun no acepta la clave de su mando'
          : 'el contenedor de la VPN no responde';
      if (lastLoggedError !== e.message) {
        lastLoggedError = e.message;
        // eslint-disable-next-line no-console
        console.error('[kage] vpn:', e.message);
      }
    }
    // Set up differently while this pass was on its way: what it saw is about the old one.
    if (mine !== setup) return;

    // The tunnel as the prober sees it: up = passing traffic now. A new exit ip = the tunnel came up
    // (again): gluetun forwards a new port and the VPN engine restarts on it (vpn-engine-entry.sh),
    // so the prober waits a little after tunnelUpSince before opening Acestream sessions there.
    if (up) {
      if (up.ip !== tunnelExitIp) {
        tunnelUpSince = now;
        tunnelExitIp = up.ip;
        if (probeDispatcher) probeDispatcher.close().catch(() => {});
        probeDispatcher = new ProxyAgent(config.vpnProxyUrl);
      }
    } else if (st !== 'running') {
      tunnelExitIp = null;
    }
    tunnelExit = up;
    if (!on && st === 'stopped' && !routeWant && holdUntil && holdUntil <= now) {
      holdUntil = 0;
      // eslint-disable-next-line no-console
      console.log('[kage] vpn: túnel de comprobar apagado; Kage sigue en Directo');
    }

    if (up && rotating && lastStartAt > rotateAt) rotating = false;
    if (rotating && now - rotateAt > 60000) rotating = false;
    gluetunStatus = st;

    const quiet = !booted;
    if (!routeWant) {
      downSince = null;
      failed = false;
      setRoute('direct', null, 'Kage vuelve a Directo', quiet);
    } else if (up) {
      downSince = null;
      const wasFailed = failed;
      failed = false;
      const name = want ? ` · ${vpnName(countryInfo(want))}` : '';
      setRoute('vpn', up, (wasFailed ? 'La VPN vuelve a funcionar' : 'La VPN ha cambiado de servidor') + name, quiet);
    } else {
      if (downSince === null) downSince = now;
      if (now - downSince >= config.vpnFallbackMs) {
        failed = true;
        setRoute('direct', null, config.vpnStrict ? 'La VPN no conecta' : 'La VPN no conecta · Kage sigue en Directo');
      }
      // else: inside the grace period — keep whatever route we had (a blip, or a switch connecting)
    }
    booted = true;
  }

  // Serialised loop: one reconcile at a time; kick() asks for another pass as soon as possible.
  let running = false;
  let again = false;
  let timer = null;
  const settledNow = () => booted && !rotating && !(wanted() && route !== 'vpn' && !failed) && !(wanted() && downSince !== null && !failed);
  async function loop() {
    if (!enabled()) { clearTimeout(timer); return; }
    if (running) { again = true; return; }
    running = true;
    clearTimeout(timer);
    try {
      do {
        again = false;
        await reconcileOnce(); // never throws (errors are state)
      } while (again);
    } finally {
      running = false;
      // Fast while a chosen VPN is not up (even fallen back to direct): the supervisor in
      // reconcileOnce is what brings it back, ~30 s per dead server instead of ~1 min.
      const vpnDown = (wanted() && route !== 'vpn') || (tunnelWanted() && !tunnelExit);
      timer = setTimeout(loop, settledNow() && !vpnDown ? TICK_SLOW_MS : TICK_FAST_MS);
      if (timer.unref) timer.unref();
    }
  }
  const kick = () => { loop(); };

  // ---- actions ------------------------------------------------------------------------------------
  const userLabel = (u) => (u && (u.name || u.username || u.email)) || 'alguien';

  // Flip the switch for everyone. { mode:'direct' } or { mode:'vpn', country? } (no country →
  // the last one used, else the first featured). Returns the new public state right away; the
  // tunnel connects in the background and the UI polls GET /vpn.
  function set(body, user) {
    if (!enabled()) throw httpError(503, 'la VPN no está configurada en el servidor');
    const mode = body && body.mode;
    if (mode !== 'direct' && mode !== 'vpn') throw httpError(400, 'modo no válido');
    let country = choice.country;
    if (mode === 'vpn') {
      const asked = body.country ? findCountry(body.country) : null;
      if (body.country && !asked) throw httpError(400, 'ese país no está en la lista de la VPN');
      country = asked ? asked.name : (place() || choice.country); // may be none: nothing to choose
    }
    if (mode === choice.mode && (mode === 'direct' || country === choice.country)) {
      // Same choice again. After a failure that's "try again"; otherwise there's nothing to do.
      if (mode === 'vpn' && failed) {
        failed = false;
        downSince = Date.now();
        kick();
      }
      return publicState();
    }

    const who = userLabel(user);
    const to = countries().length || (managed() && country) ? countryInfo(country) : null;
    const text = mode === 'direct'
      ? `${who} ha vuelto a Directo`
      : choice.mode === 'vpn' && to ? `${who} ha cambiado la VPN a ${to.label}` : `${who} ha activado ${to ? vpnName(to) : 'la VPN'}`;
    db.prepare('UPDATE vpn_state SET mode = ?, country = ?, changed_by = ?, changed_at = ? WHERE id = 1')
      .run(mode, country, who, Date.now());
    choice = readChoice();
    pending = { text, route: mode };
    failed = false;
    ctlError = null;
    if (mode === 'direct') {
      downSince = null;
      setRoute('direct', null, text); // nothing to wait for
      pending = null; // already direct (a VPN that had fallen back): no route change to announce
    } else {
      downSince = Date.now(); // a tunnel is (re)connecting from now on: unsettled, and the fallback clock runs
    }
    kick();
    return publicState();
  }

  // "Otro servidor": same country, another random server (gluetun picks among the country's on
  // every start). The loop does it — stop at the next safe pass, start right after.
  let rotateAt = 0;
  function rotate(user) {
    if (!enabled()) throw httpError(503, 'la VPN no está configurada en el servidor');
    if (!managed()) throw httpError(409, 'esta VPN no se maneja desde Kage');
    if (choice.mode !== 'vpn') throw httpError(409, 'la VPN no está activada');
    if (rotating) return publicState();
    rotating = true;
    rotateAt = Date.now();
    restartPending = true;
    pending = { text: `${userLabel(user)} ha cambiado de servidor · ${vpnName()}`, route: 'vpn' };
    kick();
    return publicState();
  }

  // An admin has set the VPN up differently (Ajustes): forget everything known about the old one and
  // start again. Quietly — if it comes up, its own route change reloads the players.
  function reconfigure() {
    setup += 1;
    facts = null;
    placesCache = { mtimeMs: -1, places: NO_PLACES };
    dnsServer = null;
    noDnsUntil = 0;
    setRoute('direct', null, null, true);
    for (const d of [dispatcher, probeDispatcher]) if (d) d.close().catch(() => {});
    dispatcher = null;
    probeDispatcher = null;
    tunnelExit = null;
    tunnelExitIp = null;
    rotating = false;
    restartPending = false;
    badSince = null;
    stoppingSince = null;
    pending = null;
    ctlError = null;
    failed = false;
    gluetunStatus = 'unknown';
    lastStartAt = Date.now();
    downSince = wanted() ? Date.now() : null;
    booted = true;
    kick();
  }

  // What Ajustes says right after saving: does it work? `home` = the proxy comes out with the same
  // address as the server itself, so whatever it is, it isn't a VPN. A managed tunnel is stopped in
  // Directo, so there it's gluetun's word that counts.
  async function test() {
    const out = { enabled: enabled(), managed: managed(), exit: null, home: false, countries: 0, provider: null, error: null };
    if (!out.enabled) {
      if (config.vpnControlUrl && config.vpnProxyUrl) out.error = 'falta la clave del mando de gluetun';
      else if (config.vpnControlUrl) out.error = 'falta la dirección del proxy';
      return out;
    }
    let running = true;
    if (managed()) {
      try {
        await readSettings();
        running = (await ctl('GET', '/v1/vpn/status')).status === 'running';
        out.countries = countries().length;
        out.provider = facts.provider;
      } catch (e) {
        out.error = e.status === 401 || e.status === 403 ? 'gluetun no acepta esa clave' : 'el mando de gluetun no responde en esa dirección';
        return out;
      }
    }
    const [seen, own] = await Promise.all([probeExit(), whereAmI(null).catch(() => null)]);
    if (seen) {
      out.exit = { ip: seen.ip, country: seen.country };
      out.home = !!own && own.ip === seen.ip;
    } else if (!managed()) out.error = 'ese proxy no responde o no llega a internet';
    else if (running && wanted()) out.error = 'el túnel está encendido, pero no pasa tráfico';
    return out;
  }

  // ---- what the rest of Kage asks ------------------------------------------------------------------
  // The route for a fetch happening NOW. `via` goes to safeFetch (proxy + resolver) for public
  // urls; engineUrl is the Acestream engine to resolve content ids with — empty through a VPN with
  // no engine of its own: Acestream then doesn't open, rather than go out directly unannounced.
  // `blocked` = nothing may go out right now (see config.vpnStrict).
  function current() {
    if (blocked()) return { vpn: true, blocked: true, engineUrl: '', via: BLOCKED };
    if (route === 'vpn' && dispatcher) {
      return { vpn: true, engineUrl: config.aceEngineVpnUrl, via: { dispatcher, resolveHost: resolveViaVpn } };
    }
    return { vpn: false, engineUrl: config.aceEngineUrl, via: null };
  }

  // ---- the prober's lease ------------------------------------------------------------------------
  // "Keep the tunnel up for the next `ms`": renewed by the prober while it has VPN checks to do. In
  // Direct the first call starts it (next pass); when the lease lapses the supervisor stops it
  // again. With the VPN chosen it changes nothing — the tunnel is up anyway.
  function holdTunnel(ms) {
    if (!enabled() || config.probeVpnInDirect === false) return false;
    const was = holding();
    holdUntil = Math.max(holdUntil, Date.now() + ms);
    if (!was && !wanted()) kick();
    return true;
  }

  // The VPN way out for the prober, whatever the route: the VPN engine, IPTV through gluetun's
  // proxy and DNS, the exit country (recorded with each result) and since when the tunnel is up.
  // null while the tunnel passes no traffic.
  function probeRoute() {
    if (!enabled() || !tunnelExit || !probeDispatcher) return null;
    const country = place() ? countryInfo(place()) : tunnelExit.code ? { label: spanishName(tunnelExit.code, tunnelExit.code) } : null;
    return {
      engineUrl: config.aceEngineVpnUrl,
      via: { dispatcher: probeDispatcher, resolveHost: resolveViaVpn },
      country: country ? country.label : null,
      upSince: tunnelUpSince,
    };
  }

  function phase() {
    if (!wanted()) return 'off';
    if (failed) return 'error';
    if (route === 'vpn' && downSince === null && !rotating) return 'on';
    return 'connecting';
  }

  function publicState() {
    return {
      available: enabled(),
      managed: managed(), // can Kage change its server, or only use it or not
      strict: config.vpnStrict, // no VPN, no channels (instead of falling back to direct)
      acestream: !!config.aceEngineVpnUrl, // has an engine of its own; without it Acestream doesn't open
      mode: enabled() ? choice.mode : 'direct',
      country: shownCountry(),
      phase: phase(),
      route,
      routeKey,
      settled: settledNow(),
      exit: route === 'vpn' && exit ? { ip: exit.ip, city: exit.city, region: exit.region } : null,
      changedBy: choice.changed_by || null,
      changedAt: choice.changed_at || null,
      change: lastChange,
      error: failed ? (ctlError || 'no consigue conectar') : null,
      gluetun: gluetunStatus,
    };
  }

  function countryList() {
    const all = countries();
    const featured = config.vpnFeatured.map((f) => all.find((c) => c.name.toLowerCase() === f.toLowerCase())).filter(Boolean);
    return { axis: places().axis, featured, all };
  }

  // Boot: unsettled until the first pass has found the route already in place (see setRoute).
  kick();

  return { get enabled() { return enabled(); }, current, set, rotate, publicState, countryList, reconfigure, test, holdTunnel, probeRoute };
}

module.exports = { createVpn };
