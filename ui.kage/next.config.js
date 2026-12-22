/** @type {import('next').NextConfig} */
const nextConfig = {
  // `standalone` only for the Docker image (its Dockerfile asks for it).
  ...(process.env.NEXT_OUTPUT === 'standalone' ? { output: 'standalone' } : null),
  reactStrictMode: true,

  // Next itself proxies /api and gives up after 30 s: too soon for an Acestream channel waking up
  // or a provider building its M3U list (up to 60 s each).
  experimental: { proxyTimeout: 120_000 },

  // Same-origin API: the browser only ever talks to the web's own address, no CORS. Rewrites are
  // fixed at build time; the default is the `api` service of docker-compose.yml.
  async rewrites() {
    const target = process.env.API_PROXY_TARGET || 'http://api:8080';
    return [{ source: '/api/:path*', destination: `${target.replace(/\/$/, '')}/:path*` }];
  },
};

module.exports = nextConfig;
