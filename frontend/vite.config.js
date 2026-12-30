import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    allowedHosts: true,
    proxy: {
      // Express backend stays the API + session-cookie owner during migration.
      '/api': { target: 'http://localhost:3000', changeOrigin: true },
      '/socket.io': { target: 'http://localhost:3000', changeOrigin: true, ws: true },
      // Public P&L share cards (/s/:id page + /s/:id/image.png) live on the
      // backend so social crawlers get server-rendered OG/Twitter meta tags.
      // Regex key: a bare '/s' prefix would also swallow Vite's /src/* modules.
      // Keep the original Host header so the server-rendered share page points
      // its og:image / social links at the frontend origin (localhost:5173).
      '^/s/': { target: 'http://localhost:3000' },
      // Affiliate link redirect (/r/:slug): keeps the backend's Set-Cookie and
      // 302 on the frontend origin so attribution lands on /register?aff=slug.
      '^/r/': { target: 'http://localhost:3000' },
      // /payment is the only page not yet ported to React (left unmigrated —
      // its backend is entirely dead, a deliberate decision made earlier in
      // this migration). It's fully self-contained (inline style/script),
      // proxied through so the link behaves the same in dev as it will once
      // this app is the single deployed origin.
      '/payment': 'http://localhost:3000',
      // Journal screenshots (and any other uploaded files) are served by the
      // backend from /uploads — proxy them in dev so <img> tags load.
      '/uploads': { target: 'http://localhost:3000', changeOrigin: true },
    },
  },
  // Default build.outDir ('dist') — the frontend is deployed on its own
  // (e.g. Vercel, building straight from this directory) against the
  // backend's API (e.g. Render), not bundled together. For local
  // single-origin testing, point this at '../backend/public-react' instead
  // and the backend will pick it up automatically if present.
})
