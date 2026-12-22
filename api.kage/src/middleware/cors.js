// Minimal CORS. With credentials we cannot use "*": echo the request Origin only
// when it is in the allowlist (or matches `pattern`, if there is one).

function corsMiddleware(allowedOrigins, pattern = null) {
  const allowed = new Set(allowedOrigins);

  return (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && (allowed.has(origin) || (pattern && pattern.test(origin)))) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    }
    res.setHeader('Vary', 'Origin');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  };
}

module.exports = corsMiddleware;
