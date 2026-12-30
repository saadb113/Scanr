// Thin fetch wrapper. The Express backend still owns auth via session cookies,
// so every request must carry credentials for the proxy (dev) / cross-origin
// (prod, when the frontend and backend are on different hosts — e.g.
// Vercel + Render) cookie to work.
//
// VITE_API_URL points at the backend's own origin when it's deployed
// separately (set in Vercel's project env vars). Left unset, requests stay
// relative — same-origin in a single-origin deploy, or proxied by Vite in
// local dev (see vite.config.js).
export const API_BASE = import.meta.env.VITE_API_URL || '';

async function request(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    ...options,
  });

  let data = null;
  try {
    data = await res.json();
  } catch {
    // some endpoints (e.g. logout) may return empty bodies
  }

  if (!res.ok) {
    const error = new Error(data?.error || `Request failed (${res.status})`);
    error.status = res.status;
    error.data = data;
    error.data = data;
    throw error;
  }
  return data;
}

// GET requests that are already in flight are shared, so sibling components
// mounting together (e.g. Dashboard + DashboardDetails) don't fetch the same
// endpoint twice at once. The entry is removed as soon as it settles, so a
// later manual refresh always gets fresh data.
const inflightGets = new Map();

export const api = {
  get: (path) => {
    if (inflightGets.has(path)) return inflightGets.get(path);
    const promise = request(path).finally(() => { inflightGets.delete(path); });
    inflightGets.set(path, promise);
    return promise;
  },
  post: (path, body) => request(path, { method: 'POST', body: body ? JSON.stringify(body) : undefined }),
  put: (path, body, options = {}) => request(path, { method: 'PUT', body: body ? JSON.stringify(body) : undefined, ...options }),
  del: (path, body) => request(path, { method: 'DELETE', body: body ? JSON.stringify(body) : undefined }),
};
