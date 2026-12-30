'use strict';

// Small, dependency-free security helpers shared by the API routes.

const dns = require('dns').promises;
const net = require('net');

// ── Network address classification (SSRF guard) ─────────────────────────
const BLOCKED_V4 = [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
    ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
    ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
    ['224.0.0.0', 4], ['240.0.0.0', 4],
];
function ipv4ToInt(ip) {
    return ip.split('.').reduce((acc, part) => ((acc << 8) + Number(part)) >>> 0, 0);
}
function isBlockedV4(ip) {
    const n = ipv4ToInt(ip);
    return BLOCKED_V4.some(([base, bits]) => {
        const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
        return (n & mask) === (ipv4ToInt(base) & mask);
    });
}
function isBlockedIPv6(ip) {
    const lower = ip.toLowerCase();
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isBlockedV4(mapped[1]);
    const mappedHex = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) {
        const hi = parseInt(mappedHex[1], 16), lo = parseInt(mappedHex[2], 16);
        return isBlockedV4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    if (lower === '::' || lower === '::1') return true;
    if (/^fe[89ab]/.test(lower)) return true;   // fe80::/10 link-local
    if (/^f[cd]/.test(lower)) return true;      // fc00::/7 unique local
    if (/^ff/.test(lower)) return true;         // multicast
    return false;
}
function isPrivateAddress(ip) {
    const family = net.isIP(ip);
    if (family === 4) return isBlockedV4(ip);
    if (family === 6) return isBlockedIPv6(ip);
    return true;
}

/**
 * Validate a user-supplied URL and return the exact resolved addresses so the HTTP
 * client can PIN the connection to them (closing the DNS-rebinding window).
 * Rejects non-http(s), credentials in URL, and hosts resolving to private,
 * loopback, link-local or metadata addresses (unless allowLocalhost).
 */
async function resolveOutboundTarget(raw, { allowLocalhost = false } = {}) {
    let url;
    try {
        url = new URL(String(raw || '').trim());
    } catch (_) {
        return { ok: false, error: 'Invalid URL.' };
    }
    if (!['http:', 'https:'].includes(url.protocol)) {
        return { ok: false, error: 'Only http:// and https:// URLs are allowed.' };
    }
    if (url.username || url.password) {
        return { ok: false, error: 'URLs with embedded credentials are not allowed.' };
    }
    const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
    if (!hostname) return { ok: false, error: 'URL has no host.' };

    const isLocalName = hostname === 'localhost'
        || hostname.endsWith('.localhost')
        || hostname === 'localhost.localdomain';
    const isLoopbackIp = hostname === '::1' || /^127\./.test(hostname);
    if (allowLocalhost && (isLocalName || isLoopbackIp)) {
        return { ok: true, url: url.toString(), hostname, localAllowed: true, addresses: net.isIP(hostname) ? [{ address: hostname, family: net.isIP(hostname) }] : null };
    }
    if (isLocalName || hostname === 'metadata.google.internal' || hostname.endsWith('.internal')) {
        return { ok: false, error: 'That URL points to a private or internal address.' };
    }

    if (net.isIP(hostname)) {
        if (isPrivateAddress(hostname)) {
            return { ok: false, error: 'That URL points to a private or internal address.' };
        }
        return { ok: true, url: url.toString(), hostname, addresses: [{ address: hostname, family: net.isIP(hostname) }] };
    }

    let addresses;
    try {
        addresses = await dns.lookup(hostname, { all: true, verbatim: true });
    } catch (_) {
        return { ok: false, error: 'Could not resolve that host name.' };
    }
    if (!addresses.length) return { ok: false, error: 'Could not resolve that host name.' };
    if (addresses.some((entry) => isPrivateAddress(entry.address))) {
        return { ok: false, error: 'That URL resolves to a private or internal address.' };
    }
    return { ok: true, url: url.toString(), hostname, addresses };
}

async function validateOutboundUrl(raw, opts = {}) {
    const target = await resolveOutboundTarget(raw, opts);
    return target.ok ? { ok: true, url: target.url } : { ok: false, error: target.error };
}

// ── Discord webhook validation ─────────────────────────────────────────
const DISCORD_WEBHOOK_HOSTS = new Set(['discord.com', 'discordapp.com', 'canary.discord.com', 'ptb.discord.com']);
function isDiscordWebhookUrl(raw) {
    try {
        const url = new URL(String(raw || '').trim());
        return url.protocol === 'https:'
            && DISCORD_WEBHOOK_HOSTS.has(url.hostname.toLowerCase())
            && /^\/api\/webhooks\/\d+\/[\w-]+\/?$/.test(url.pathname);
    } catch (_) {
        return false;
    }
}

// ── Tiny in-memory rate limiter ────────────────────────────────────────
function createRateLimiter({ windowMs, max, message = 'Too many requests. Try again later.' }) {
    const hits = new Map();
    function prune(now) {
        if (hits.size < 5000) return;
        for (const [key, list] of hits) {
            const kept = list.filter((stamp) => now - stamp < windowMs);
            if (!kept.length) hits.delete(key);
            else hits.set(key, kept);
        }
    }
    function middleware(keyFn) {
        return (req, res, next) => {
            const now = Date.now();
            prune(now);
            let key;
            try { key = typeof keyFn === 'function' ? keyFn(req) : (keyFn || req.ip || req.socket?.remoteAddress || 'unknown'); }
            catch (_) { key = req.socket?.remoteAddress || 'unknown'; }
            const list = (hits.get(key) || []).filter((stamp) => now - stamp < windowMs);
            if (list.length >= max) {
                res.setHeader('Retry-After', String(Math.ceil(windowMs / 1000)));
                return res.status(429).json({ ok: false, error: message });
            }
            list.push(now);
            hits.set(key, list);
            return next();
        };
    }
    middleware.reset = (key) => hits.delete(key);
    middleware._hits = hits;
    return middleware;
}

module.exports = {
    isPrivateAddress,
    resolveOutboundTarget,
    validateOutboundUrl,
    isDiscordWebhookUrl,
    createRateLimiter,
    DISCORD_WEBHOOK_HOSTS,
};
