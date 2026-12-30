'use strict';

// SSRF-hardened outbound HTTP client [SYS-10].
//  • Every redirect hop is re-validated (manual redirects, max 5).
//  • The connection is PINNED to the addresses returned by the validation DNS lookup,
//    so a hostname cannot resolve to a public IP for validation and then rebind to
//    localhost/metadata for the actual request.
//  • Private, loopback, link-local, CGNAT, multicast and metadata ranges are blocked
//    on every hop unless the caller explicitly allows localhost for dev AI providers.
//  • Hard timeout and response-size cap.
const http = require('http');
const https = require('https');
const net = require('net');
const { resolveOutboundTarget } = require('./security');

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
function abortError(message) { const e = new Error(message); e.name = 'AbortError'; return e; }

function pinnedRequest(target, { method, headers, body, timeoutMs, maxBytes }) {
    const u = new URL(target.url);
    const lib = u.protocol === 'https:' ? https : http;
    const hostname = u.hostname.replace(/^\[|\]$/g, '');
    const hdrs = { ...headers };
    if (!Object.keys(hdrs).some((k) => k.toLowerCase() === 'host')) hdrs.Host = u.host;
    const options = {
        protocol: u.protocol, hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: `${u.pathname}${u.search}`, method, headers: hdrs, agent: false,
    };
    if (u.protocol === 'https:') options.servername = hostname;
    if (Array.isArray(target.addresses) && target.addresses.length) {
        // Pin to the exact address(es) validated above — no second DNS lookup.
        options.lookup = (_host, lookupOpts, cb) => {
            const list = target.addresses.map((a) => ({ address: a.address, family: a.family }));
            if (lookupOpts && lookupOpts.all) return cb(null, list);
            return cb(null, list[0].address, list[0].family);
        };
    }
    return new Promise((resolve, reject) => {
        let settled = false;
        const settle = (fn, value) => { if (settled) return; settled = true; fn(value); };
        const req = lib.request(options, (res) => {
            const chunks = []; let size = 0;
            res.on('data', (chunk) => {
                if (settled) return;
                size += chunk.length;
                if (size > maxBytes) {
                    const err = Object.assign(new Error('Response exceeds the size limit.'), { code: 'RESPONSE_TOO_LARGE' });
                    settle(reject, err); req.destroy();
                    return;
                }
                chunks.push(chunk);
            });
            res.on('end', () => settle(resolve, { status: res.statusCode || 0, headers: res.headers || {}, body: Buffer.concat(chunks) }));
            res.on('error', (e) => settle(reject, e));
        });
        req.setTimeout(timeoutMs, () => { const err = abortError('The outbound request timed out.'); settle(reject, err); req.destroy(); });
        req.on('error', (e) => settle(reject, e));
        if (body != null && method !== 'GET' && method !== 'HEAD') req.write(body);
        req.end();
    });
}

async function safeFetch(rawUrl, options = {}, cfg = {}) {
    const maxRedirects = Number.isFinite(Number(cfg.maxRedirects)) ? Math.max(0, Number(cfg.maxRedirects)) : 5;
    const timeoutMs = Number.isFinite(Number(cfg.timeoutMs)) ? Math.max(100, Number(cfg.timeoutMs)) : 20000;
    const maxBytes = Number.isFinite(Number(cfg.maxBytes)) ? Math.max(1, Number(cfg.maxBytes)) : 2 * 1024 * 1024;
    const allowLocalhost = cfg.allowLocalhost === true;
    let current = String(rawUrl || '');
    let method = String(options.method || 'GET').toUpperCase();
    let headers = { ...(options.headers || {}) };
    let body = options.body;

    for (let hop = 0; hop <= maxRedirects; hop += 1) {
        const target = await resolveOutboundTarget(current, { allowLocalhost });
        if (!target.ok) {
            const err = new Error(target.error || 'Blocked outbound address.');
            err.code = 'SSRF_BLOCKED';
            throw err;
        }
        const res = await pinnedRequest(target, { method, headers, body, timeoutMs, maxBytes });
        if (REDIRECTS.has(res.status) && res.headers.location) {
            if (hop === maxRedirects) { const e = new Error('Too many redirects.'); e.code = 'TOO_MANY_REDIRECTS'; throw e; }
            let next;
            try { next = new URL(String(res.headers.location), current).toString(); } catch (_) { throw new Error('Invalid redirect location.'); }
            if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
                method = 'GET'; body = undefined;
                for (const k of Object.keys(headers)) if (/^(content-type|content-length)$/i.test(k)) delete headers[k];
            }
            current = next;
            continue;
        }
        const text = async () => res.body.toString('utf8');
        return {
            ok: res.status >= 200 && res.status < 300, status: res.status, headers: res.headers,
            text, json: async () => JSON.parse(await text()), buffer: async () => res.body,
        };
    }
    throw new Error('Too many redirects.');
}

module.exports = { safeFetch, pinnedRequest };
