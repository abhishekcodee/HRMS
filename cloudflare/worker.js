/**
 * Cloudflare Worker for the HRMS web app (same behaviour as vercel.json):
 * - /api, /socket.io and /uploads go to the backend on Render
 * - everything else is the built web app (web/dist), with SPA fallback to index.html
 */
const BACKEND = 'https://hrms-backend-dlez.onrender.com';
const PROXIED = ['/api/', '/socket.io/', '/uploads/'];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (PROXIED.some((p) => url.pathname.startsWith(p))) {
      const target = new URL(url.pathname + url.search, env.BACKEND_URL || BACKEND);
      // Pass the request through unchanged (method, headers, body, WebSocket upgrade)
      return fetch(new Request(target, request));
    }
    return env.ASSETS.fetch(request);
  },
};
