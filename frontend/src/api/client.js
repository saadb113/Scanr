// Thin fetch wrapper. The Express backend still owns auth via session cookies,
// so every request must carry credentials for the proxy (dev) / cross-origin
// (prod, when the frontend and backend are on different hosts — e.g.
// Vercel + Render) cookie to work.
//
// VITE_API_URL points at the backend's own origin when it's deployed
// separately (set in Vercel's project env vars). Left unset, requests stay
// relative — same-origin in a single-origin deploy, or proxied by Vite in
// local dev (see vite.config.js).
//
// SYS-21: every request has a hard timeout + abort support, GET de-duplication
// is scoped to the current auth generation (cleared on login/logout), and a
// 401 from an authenticated endpoint broadcasts a global sign-out event.
export const API_BASE = import.meta.env.VITE_API_URL || '';
export const DEFAULT_TIMEOUT_MS = 20000;

let generation = 0;
const inflightGets = new Map();

async function request(path, options = {}) {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, signal: externalSignal, ...fetchOptions } = options;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, Math.max(1, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));
  const onAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onAbort, { once: true });
  }

  let res;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      credentials: 'include',
      headers: fetchOptions.headers || (fetchOptions.body ? { 'Content-Type': 'application/json' } : undefined),
      ...fetchOptions,
      signal: controller.signal,
    });
  } catch (e) {
    if (e?.name === 'AbortError') {
      const err = new Error(timedOut ? 'Request timed out. Check your connection and try again.' : 'Request was cancelled.');
      err.code = timedOut ? 'TIMEOUT' : 'ABORTED';
      err.status = 0;
      throw err;
    }
    const err = new Error('Could not reach the server. Check your connection and try again.');
    err.code = 'NETWORK';
    err.status = 0;
    throw err;
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onAbort);
  }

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
    // Global sign-out for an expired/replaced session. Login/register failures are
    // local form errors, and session-check is handled by AuthContext itself.
    if (res.status === 401 && !/^\/api\/auth\/(login|register|session-check)/.test(path)) {
      try { window.dispatchEvent(new CustomEvent('scanr:unauthorized', { detail: { path, reason: data?.reason || data?.error || '' } })); } catch { /* SSR/non-browser */ }
    }
    throw error;
  }
  return data;
}

// Clear in-flight GET sharing and start a new auth generation (called on login,
// register and logout so one account's cached promise can never satisfy another).
export function resetApiCache() {
  generation += 1;
  inflightGets.clear();
}

export const api = {
  get: (path, options = {}) => {
    const key = `${generation}|${API_BASE}|${path}`;
    if (inflightGets.has(key)) return inflightGets.get(key);
    const promise = request(path, options).finally(() => { inflightGets.delete(key); });
    inflightGets.set(key, promise);
    return promise;
  },
  post: (path, body, options = {}) => request(path, { method: 'POST', body: body ? JSON.stringify(body) : undefined, ...options }),
  put: (path, body, options = {}) => request(path, { method: 'PUT', body: body ? JSON.stringify(body) : undefined, ...options }),
  patch: (path, body, options = {}) => request(path, { method: 'PATCH', body: body ? JSON.stringify(body) : undefined, ...options }),
  del: (path, body, options = {}) => request(path, { method: 'DELETE', body: body ? JSON.stringify(body) : undefined, ...options }),
  reset: resetApiCache,
};
