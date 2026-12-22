// In-memory registry of remote-controllable devices (a TV browser session that
// opted into "modo TV"), each with a small queued command inbox. The TV POSTs a
// `sync` every ~1.2s — that single call is heartbeat, state report and command
// delivery — and the phone (`/mando`) lists the devices of its own user and
// pushes commands into their queues. Devices are scoped to the user's `sub`,
// so a user can only ever see/drive their own TVs.
//
// Like streamSessions/events beside it, this is process-local and NOT durable:
// an API restart forgets every device. That's fine — the TV keeps its deviceId
// in localStorage, gets a 404 on its next sync and transparently re-registers.
// Commands older than `staleCmdMs` are dropped at delivery time so a TV waking
// from a long sleep doesn't replay a pile of stale channel hops.

// The only command types a phone may push; the TV ignores anything it doesn't
// know, but rejecting here keeps the queue honest and errors visible.
// `open_adhoc` carries a pasted link that the phone already had resolved by
// POST /stream/resolve — a same-origin, signed /stream/… path, never raw user
// input: the classification and the anti-SSRF check stay on this side.
const COMMAND_TYPES = new Set([
  'open_channel',
  'open_adhoc',
  'go_home',
  'toggle_play',
  'play',
  'pause',
  'set_muted',
  'set_volume',
  'volume_step',
  'set_source',
  'retry',
  'set_failover',
  'fullscreen',
]);

function createRemoteDevices({ ttlMs = 70000, sweepMs = 30000, staleCmdMs = 10000, maxQueue = 20 } = {}) {
  const devices = new Map(); // deviceId -> { deviceId, userSub, name, createdAt, lastSeen, state, queue }
  let seq = 0;

  // A device, but only if it belongs to this user — everything below goes through
  // this so cross-user access is indistinguishable from "no such device".
  function ownedBy(userSub, deviceId) {
    const d = devices.get(deviceId);
    return d && d.userSub === userSub ? d : null;
  }

  // Create or renew a device (idempotent). A re-register after an API restart or a
  // TV refresh keeps the same deviceId; an existing entry keeps its queue and name
  // unless a new name is given.
  function register(userSub, deviceId, name) {
    const prev = ownedBy(userSub, deviceId);
    const d = prev || {
      deviceId,
      userSub,
      name: name || 'TV',
      createdAt: Date.now(),
      lastSeen: Date.now(),
      state: null,
      queue: [],
    };
    if (name) d.name = String(name).slice(0, 40);
    d.lastSeen = Date.now();
    devices.set(deviceId, d);
    return { deviceId: d.deviceId, name: d.name, created: !prev };
  }

  // The TV's heartbeat: store its state snapshot, drain and return the pending
  // commands (dropping the stale ones). Null when the device is unknown or belongs
  // to someone else — the route turns that into a 404 and the TV re-registers.
  function sync(userSub, deviceId, state) {
    const d = ownedBy(userSub, deviceId);
    if (!d) return null;
    d.lastSeen = Date.now();
    if (state && typeof state === 'object') d.state = state;
    const fresh = Date.now() - staleCmdMs;
    const commands = d.queue.filter((c) => c.ts >= fresh);
    d.queue = [];
    return commands;
  }

  // Enqueue a command from the phone. Returns the queued command, or a string
  // error code: 'unknown_device' | 'unknown_type'.
  function push(userSub, deviceId, { type, payload } = {}) {
    const d = ownedBy(userSub, deviceId);
    if (!d) return 'unknown_device';
    if (!COMMAND_TYPES.has(type)) return 'unknown_type';
    const cmd = { id: ++seq, ts: Date.now(), type, payload: payload && typeof payload === 'object' ? payload : {} };
    d.queue.push(cmd);
    if (d.queue.length > maxQueue) d.queue.shift();
    return cmd;
  }

  function listFor(userSub) {
    const out = [];
    for (const d of devices.values()) {
      if (d.userSub === userSub) {
        out.push({ deviceId: d.deviceId, name: d.name, lastSeen: d.lastSeen, state: d.state });
      }
    }
    return out.sort((a, b) => b.lastSeen - a.lastSeen);
  }

  function remove(userSub, deviceId) {
    const d = ownedBy(userSub, deviceId);
    if (d) devices.delete(deviceId);
    return !!d;
  }

  function reap() {
    const cutoff = Date.now() - ttlMs;
    for (const [id, d] of devices) {
      if (d.lastSeen < cutoff) devices.delete(id);
    }
  }

  const timer = setInterval(reap, sweepMs);
  if (timer.unref) timer.unref(); // don't keep the process alive just for the reaper

  return {
    register,
    sync,
    push,
    listFor,
    remove,
    count: () => devices.size,
    stop: () => clearInterval(timer), // for tests
  };
}

module.exports = { createRemoteDevices, COMMAND_TYPES };
