// Tiny in-memory fixed-window rate limiter. No dependency.
//
// Behind the Cloudflare Tunnel the socket IP is always 127.0.0.1, so we key on
// the real client via CF-Connecting-IP, falling back to the socket address.

function clientKey(req) {
  return req.headers['cf-connecting-ip'] || req.socket.remoteAddress || 'unknown';
}

function rateLimit({ windowMs, max }) {
  const hits = new Map();

  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) {
      if (entry.resetAt <= now) hits.delete(key);
    }
  }, windowMs);
  timer.unref();

  return (req, res, next) => {
    const now = Date.now();
    const key = clientKey(req);
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > max) {
      const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({ error: 'Demasiadas peticiones, prueba en un momento' });
    }
    next();
  };
}

module.exports = { rateLimit, clientKey };
