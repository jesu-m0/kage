// Device pairing codes (the TV sign-in path with AUTH_MODE=local, OAuth-style device flow). A TV with
// no session calls start() and shows the short user code (+ QR); the user approves
// it from an already-signed-in phone; the TV polls with its long device code and
// receives the session exactly once. Codes are hashed in memory (never plaintext,
// never written to disk), single use, expiring. Ephemeral: a process
// restart just means the TV shows a fresh code.

const crypto = require('crypto');

const CODE_TTL_MS = 10 * 60 * 1000; // a pending pairing is valid for 10 minutes
const POLL_INTERVAL_S = 5; // suggested TV polling cadence, returned by start()
const MIN_POLL_GAP_MS = 4 * 1000; // polling faster than this gets slow_down

// Short code the human relays from TV to phone. Unambiguous alphabet (no 0/O/1/I/L),
// 8 chars ≈ 40 bits — unguessable within the 10-minute TTL, easy to read aloud.
const USER_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const USER_CODE_LEN = 8;

const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
// The bearer secret the TV polls with. Never displayed, only ever seen by the TV.
const genDeviceCode = () => crypto.randomBytes(32).toString('base64url');

function genUserCode() {
  let out = '';
  for (let i = 0; i < USER_CODE_LEN; i += 1) out += USER_CODE_ALPHABET[crypto.randomInt(USER_CODE_ALPHABET.length)];
  return `${out.slice(0, 4)}-${out.slice(4)}`; // XXXX-XXXX
}

// Uppercase and strip separators so "abcd efgh" / "ABCD-EFGH" both match.
const normalizeUserCode = (c) => String(c || '').toUpperCase().replace(/[\s-]/g, '');

function createDeviceCodes() {
  const rows = new Map(); // hash(deviceCode) -> row
  const byUserCode = new Map(); // normalized user code -> hash(deviceCode)

  const timer = setInterval(() => {
    const now = Date.now();
    for (const [k, r] of rows) {
      if (r.expiresAt <= now) {
        rows.delete(k);
        byUserCode.delete(r.userCodeNorm);
      }
    }
  }, CODE_TTL_MS);
  timer.unref();

  const live = (r) => r && Date.now() <= r.expiresAt;

  return {
    // Open a pairing: returns both codes in plaintext exactly once.
    start({ deviceLabel } = {}) {
      const deviceCode = genDeviceCode();
      let userCode = genUserCode();
      while (byUserCode.has(normalizeUserCode(userCode))) userCode = genUserCode(); // collision ≈ never
      const userCodeNorm = normalizeUserCode(userCode);
      const key = hash(deviceCode);
      rows.set(key, {
        status: 'pending', // pending | approved | denied | consumed
        sub: null,
        deviceLabel: String(deviceLabel || 'TV').trim().slice(0, 40) || 'TV',
        userCodeNorm,
        createdAt: Date.now(),
        expiresAt: Date.now() + CODE_TTL_MS,
        lastPolledAt: 0,
        approvedAt: null,
      });
      byUserCode.set(userCodeNorm, key);
      return { deviceCode, userCode, expiresIn: Math.floor(CODE_TTL_MS / 1000), interval: POLL_INTERVAL_S };
    },

    // The TV's poll. Returns { status } — 'approved' carries the sub and is
    // returned exactly ONCE (the row flips to consumed; replays read 'expired').
    poll(deviceCode) {
      const key = hash(deviceCode);
      const r = rows.get(key);
      if (!r || !live(r) || r.status === 'consumed') {
        if (r) { rows.delete(key); byUserCode.delete(r.userCodeNorm); }
        return { status: 'expired' };
      }
      const now = Date.now();
      if (r.status === 'pending' && now - r.lastPolledAt < MIN_POLL_GAP_MS) {
        r.lastPolledAt = now;
        return { status: 'slow_down' };
      }
      r.lastPolledAt = now;
      if (r.status === 'approved') {
        r.status = 'consumed';
        return { status: 'approved', sub: r.sub };
      }
      if (r.status === 'denied') {
        rows.delete(key);
        byUserCode.delete(r.userCodeNorm);
        return { status: 'denied' };
      }
      return { status: 'pending' };
    },

    // What the phone's consent screen shows BEFORE approving: which device asked.
    lookupByUserCode(userCode) {
      const key = byUserCode.get(normalizeUserCode(userCode));
      const r = key && rows.get(key);
      if (!live(r) || r.status !== 'pending') return null;
      return { deviceLabel: r.deviceLabel, expiresIn: Math.floor((r.expiresAt - Date.now()) / 1000) };
    },

    // The phone's decision. Binds the approving user's sub to the pending row.
    // Returns { ok:true, deviceLabel } | { ok:false, reason:'invalid'|'used' }.
    approve(userCode, sub, decision) {
      const key = byUserCode.get(normalizeUserCode(userCode));
      const r = key && rows.get(key);
      if (!live(r)) return { ok: false, reason: 'invalid' };
      if (r.status !== 'pending') return { ok: false, reason: 'used' };
      if (decision === 'deny') {
        r.status = 'denied';
      } else {
        r.status = 'approved';
        r.sub = sub;
        r.approvedAt = Date.now();
      }
      return { ok: true, deviceLabel: r.deviceLabel };
    },
  };
}

module.exports = { createDeviceCodes, genUserCode, normalizeUserCode, CODE_TTL_MS, POLL_INTERVAL_S, MIN_POLL_GAP_MS };
