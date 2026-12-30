'use strict';

// SYS-10 SSRF-hardened fetch + SYS-08 fail-closed CSRF origin policy.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { checkCsrfRequest } = require('../utils/csrfGuard');
const { validateOutboundUrl, resolveOutboundTarget } = require('../utils/security');
const { safeFetch } = require('../utils/safeFetch');

test('SYS-08: state-changing API calls without Origin/Referer are rejected unless they opt in as an API client', () => {
    const base = { host: 'scanr1.vercel.app', allowedOrigins: ['https://scanr1.vercel.app'], isProduction: true };
    // Safe methods and non-API paths are unaffected.
    assert.equal(checkCsrfRequest({ ...base, method: 'GET', path: '/api/settings' }).ok, true);
    assert.equal(checkCsrfRequest({ ...base, method: 'POST', path: '/payment/notify' }).ok, true);
    // Missing Origin/Referer on a mutation → fail closed.
    const missing = checkCsrfRequest({ ...base, method: 'POST', path: '/api/settings' });
    assert.equal(missing.ok, false); assert.equal(missing.reason, 'missing_origin');
    assert.equal(checkCsrfRequest({ ...base, method: 'DELETE', path: '/api/dca/1' }).ok, false);
    // Explicit non-browser API client header is accepted (cross-origin browsers must preflight it via CORS).
    assert.equal(checkCsrfRequest({ ...base, method: 'POST', path: '/api/settings', requestedWith: 'XMLHttpRequest' }).ok, true);
    // Token-authenticated TradingView webhook is the only server-to-server exemption.
    assert.equal(checkCsrfRequest({ ...base, method: 'POST', path: '/api/webhook/tradingview/abc' }).ok, true);
});

test('SYS-08: allowed frontend origins and same-host origins pass; other origins and local origins in production are blocked', () => {
    const base = { method: 'POST', path: '/api/settings', host: 'scanr1.vercel.app', allowedOrigins: ['https://scanr1.vercel.app', 'https://preview.example.com/'], isProduction: true };
    assert.equal(checkCsrfRequest({ ...base, origin: 'https://scanr1.vercel.app' }).ok, true);
    assert.equal(checkCsrfRequest({ ...base, origin: 'https://preview.example.com' }).ok, true, 'trailing slash in configured origin is normalized');
    assert.equal(checkCsrfRequest({ ...base, origin: 'https://scanr1.vercel.app', host: 'internal:3000' }).ok, true, 'allow-listed frontend origin works across hosts');
    // Same-origin request (Origin host equals request Host).
    assert.equal(checkCsrfRequest({ ...base, origin: 'http://100.115.94.1:3000', host: '100.115.94.1:3000', allowedOrigins: [] }).ok, true);
    // Evil origin rejected.
    const evil = checkCsrfRequest({ ...base, origin: 'https://evil.example' });
    assert.equal(evil.ok, false); assert.equal(evil.reason, 'origin_not_allowed');
    // Local dev origins are allowed only when not in production.
    assert.equal(checkCsrfRequest({ ...base, origin: 'http://localhost:5173' }).ok, false);
    assert.equal(checkCsrfRequest({ ...base, isProduction: false, origin: 'http://localhost:5173' }).ok, true);
    assert.equal(checkCsrfRequest({ ...base, isProduction: false, origin: 'https://evil.example' }).ok, false);
    // Referer fallback works; malformed Origin/Referer rejected.
    assert.equal(checkCsrfRequest({ ...base, referer: 'https://scanr1.vercel.app/bots?x=1' }).ok, true);
    assert.equal(checkCsrfRequest({ ...base, referer: 'https://evil.example/page' }).ok, false);
    assert.equal(checkCsrfRequest({ ...base, origin: 'not a url' }).reason, 'bad_origin');
    assert.equal(checkCsrfRequest({ ...base, origin: 'javascript:alert(1)' }).reason, 'bad_origin');
});

test('SYS-10: outbound URL validation blocks metadata/private/loopback addresses and reports the pinned target', async () => {
    for (const url of ['http://169.254.169.254/latest/meta-data', 'http://127.0.0.1:3000/api', 'http://[::1]/', 'http://10.0.0.5/', 'http://192.168.1.1/', 'http://100.64.0.1/', 'http://metadata.google.internal/computeMetadata/v1/']) {
        const r = await validateOutboundUrl(url);
        assert.equal(r.ok, false, `${url} must be blocked`);
    }
    // Localhost is allowed only on explicit dev opt-in.
    assert.equal((await validateOutboundUrl('http://127.0.0.1:3000', { allowLocalhost: true })).ok, true);
    assert.equal((await validateOutboundUrl('http://127.0.0.1:3000', { allowLocalhost: false })).ok, false);
    const target = await resolveOutboundTarget('http://93.184.216.34/path');
    assert.equal(target.ok, true);
    assert.deepEqual(target.addresses, [{ address: '93.184.216.34', family: 4 }], 'resolved address list is returned for connection pinning');
    // Non-http schemes / credentials rejected.
    assert.equal((await validateOutboundUrl('file:///etc/passwd')).ok, false);
    assert.equal((await validateOutboundUrl('gopher://127.0.0.1/')).ok, false);
    assert.equal((await validateOutboundUrl('http://user:pass@example.com/')).ok, false);
});

test('SYS-10: safeFetch blocks localhost by default, re-validates redirect hops, caps redirects/size/time and pins requests', async () => {
    let hits = 0;
    const server = http.createServer((req, res) => {
        hits += 1;
        if (req.url === '/ok') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('hello'); return; }
        if (req.url === '/redirect-local') { res.writeHead(302, { Location: '/ok' }); res.end(); return; }
        if (req.url === '/redirect-meta') { res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data' }); res.end(); return; }
        if (req.url === '/redirect-loop') { res.writeHead(302, { Location: '/redirect-loop' }); res.end(); return; }
        if (req.url === '/big') { res.writeHead(200); res.end('x'.repeat(5000)); return; }
        if (req.url === '/slow') { setTimeout(() => { res.writeHead(200); res.end('late'); }, 300); return; }
        if (req.url.startsWith('/echo-host')) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ host: req.headers.host, url: req.url, method: req.method, body: req.headers['x-test'] || '' })); return; }
        res.writeHead(404); res.end();
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const local = `http://127.0.0.1:${port}`;
    const allow = { allowLocalhost: true, timeoutMs: 2000, maxBytes: 1024 };
    try {
        // Default (no explicit localhost opt-in): SSRF-blocked before any socket opens.
        const before = hits;
        await assert.rejects(() => safeFetch(`${local}/ok`), (e) => e.code === 'SSRF_BLOCKED');
        assert.equal(hits, before, 'blocked request never reached the server');

        const ok = await safeFetch(`${local}/ok`, {}, allow);
        assert.equal(ok.status, 200); assert.equal(await ok.text(), 'hello');

        // Allowed local redirect is followed (each hop re-validated).
        const redir = await safeFetch(`${local}/redirect-local`, {}, allow);
        assert.equal(redir.status, 200); assert.equal(await redir.text(), 'hello');

        // Redirect to the cloud metadata address is blocked on the second hop.
        await assert.rejects(() => safeFetch(`${local}/redirect-meta`, {}, allow), (e) => e.code === 'SSRF_BLOCKED');

        // Redirect loop is capped.
        await assert.rejects(() => safeFetch(`${local}/redirect-loop`, {}, { ...allow, maxRedirects: 3 }), (e) => e.code === 'TOO_MANY_REDIRECTS');

        // Response-size cap.
        await assert.rejects(() => safeFetch(`${local}/big`, {}, { ...allow, maxBytes: 100 }), (e) => e.code === 'RESPONSE_TOO_LARGE' || /size limit/i.test(e.message));

        // Timeout maps to AbortError (callers show "took too long").
        await assert.rejects(() => safeFetch(`${local}/slow`, {}, { ...allow, timeoutMs: 50 }), (e) => e.name === 'AbortError');

        // Host header + path preserved with the pinned lookup, POST body reaches the server.
        const echo = await safeFetch(`${local}/echo-host?x=1`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Test': 'kept' }, body: '{"a":1}' }, allow);
        const j = await echo.json();
        assert.equal(j.host, `127.0.0.1:${port}`);
        assert.equal(j.url, '/echo-host?x=1');
        assert.equal(j.method, 'POST');
        assert.equal(j.body, 'kept');
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});
