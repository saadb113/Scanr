'use strict';

// Fail-closed CSRF origin policy for cookie-authenticated API mutations [SYS-08].
// Every POST/PUT/PATCH/DELETE under /api/ must carry an Origin (or Referer) that is
// one of: the allowed frontend origins, the request's own host, or (dev only) a local
// dev origin. Requests with NO Origin/Referer are rejected unless they present a
// non-simple custom header (X-Requested-With) — browsers must CORS-preflight that,
// which our allow-list controls. Server-to-server webhooks are exempt by exact path.
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const EXEMPT_PREFIXES = ['/api/webhook/tradingview/'];
// C3: exact server-to-server webhook paths with no Origin/Referer. Both are
// independently authenticated (hashed header token / timing-safe shared
// secret), so exempting the exact path opens no broader hole: subpaths and
// lookalike prefixes stay CSRF-checked.
const EXEMPT_EXACT = new Set(['/api/webhook/tradingview', '/api/public/affiliate-webhook']);
const LOCAL_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+)(:\d+)?$/i;

function originOf(value) {
    try { const u = new URL(String(value || '').trim()); return ['http:', 'https:'].includes(u.protocol) ? u.origin : ''; } catch (_) { return ''; }
}

function isExemptPath(path) {
    const p = String(path || '');
    if (EXEMPT_PREFIXES.some((prefix) => p.startsWith(prefix))) return true;
    // Express also routes a single trailing slash to the same handler.
    const exact = p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p;
    return EXEMPT_EXACT.has(exact);
}

function checkCsrfRequest({ method, path, origin, referer, host, forwardedHost, allowedOrigins = [], isProduction = true, requestedWith = '' } = {}) {
    if (!MUTATING.has(String(method || '').toUpperCase())) return { ok: true };
    if (!String(path || '').startsWith('/api/')) return { ok: true };
    if (isExemptPath(path)) return { ok: true };

    let source = String(origin || '').trim();
    if (!source && referer) {
        source = originOf(referer);
        if (!source) return { ok: false, status: 403, reason: 'bad_referer' };
    }
    if (!source) {
        // Explicit opt-in for non-browser API clients. A cross-site browser cannot set
        // this header without a CORS preflight, which only allow-listed origins pass.
        if (String(requestedWith || '').toLowerCase() === 'xmlhttprequest') return { ok: true };
        return { ok: false, status: 403, reason: 'missing_origin' };
    }
    const normalized = originOf(source);
    if (!normalized) return { ok: false, status: 403, reason: 'bad_origin' };

    const allowed = (allowedOrigins || []).map(originOf).filter(Boolean);
    if (allowed.includes(normalized)) return { ok: true };

    const originHost = (() => { try { return new URL(normalized).host.toLowerCase(); } catch (_) { return ''; } })();
    const requestHost = String((Array.isArray(forwardedHost) ? forwardedHost[0] : forwardedHost) || host || '').split(',')[0].trim().toLowerCase();
    if (originHost && requestHost && originHost === requestHost) return { ok: true };

    if (!isProduction && LOCAL_ORIGIN_RE.test(normalized)) return { ok: true };
    return { ok: false, status: 403, reason: 'origin_not_allowed' };
}

module.exports = { checkCsrfRequest, isExemptPath, originOf, MUTATING, EXEMPT_PREFIXES, EXEMPT_EXACT, LOCAL_ORIGIN_RE };
