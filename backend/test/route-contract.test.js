'use strict';

// SYS-11/SYS-27 route contract: every /api call site in the React frontend must have a real
// backend route (allow-list only for external/proxied API paths and dynamic template prefixes).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');
const backend = path.join(root, 'backend');
const frontendSrc = path.join(root, 'frontend', 'src');

function walk(dir, out = []) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'dist') walk(p, out); }
        else if (/\.(js|jsx)$/.test(e.name)) out.push(p);
    }
    return out;
}

function frontendCalls() {
    const calls = new Map();
    for (const f of walk(frontendSrc)) {
        // Strip block/line comments so documentation examples aren't treated as API calls.
        const s = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
        const re = /['"`](\/api\/[^'"`\s]*)/g; let m;
        while ((m = re.exec(s))) {
            let p = m[1];
            const idx = p.indexOf('${'); if (idx >= 0) p = p.slice(0, idx);
            p = p.split('?')[0];
            if (!p || p === '/api/' || p === '/api') continue;
            // strip trailing slash from dynamic template prefixes
            const base = p.replace(/\/+$/, '');
            if (!base || base === '/api') continue;
            if (!calls.has(base)) calls.set(base, path.relative(root, f));
        }
    }
    return calls;
}

function backendRoutes() {
    const serverSrc = fs.readFileSync(path.join(backend, 'server.js'), 'utf8');
    const requires = {};
    for (const m of serverSrc.matchAll(/const\s+(\w+)\s*=\s*require\('\.\/([^']+)'\)/g)) requires[m[1]] = m[2];
    const routes = [];
    for (const m of serverSrc.matchAll(/app\.(?:get|post|put|delete|all)\(\s*['"`](\/api[^'"`]+)['"`]/g)) routes.push(m[1]);
    for (const m of serverSrc.matchAll(/app\.use\(\s*['"`](\/api[^'"`]*)['"`]\s*,\s*([\w.]+)/g)) {
        if (m[2].startsWith('require')) continue; // middleware like requireActiveAuth, not a router mount
        const prefix = m[1].replace(/\/$/, '');
        const modFile = requires[m[2].split('.')[0]];
        if (!modFile) continue;
        const file = path.join(backend, modFile.endsWith('.js') ? modFile : `${modFile}.js`);
        if (!fs.existsSync(file)) continue;
        const src = fs.readFileSync(file, 'utf8');
        for (const r of src.matchAll(/\b(?:router|adminRouter|publicRouter)\.(?:get|post|put|delete|all)\(\s*['"`]([^'"`]+)['"`]/g)) {
            routes.push(prefix + (r[1].startsWith('/') ? r[1] : `/${r[1]}`));
        }
    }
    return [...new Set(routes)];
}

function routeRegex(r) {
    return new RegExp('^' + r.replace(/:[A-Za-z0-9_]+(\?)?/g, '[^/]+').replace(/\*/g, '.*').replace(/\//g, '\\/') + '$');
}

test('SYS-11: every frontend /api call has a matching backend route (or is an explicit external/dynamic allow-list entry)', () => {
    const calls = frontendCalls();
    const routes = backendRoutes();
    const compiled = routes.map((r) => ({ r, rx: routeRegex(r) }));
    // External Binance hosts / legacy comment paths — not backend routes.
    const allowExternal = new Set(['/api/v3/klines', '/api/proxy/binance']);
    const unmatched = [];
    for (const [p, file] of calls) {
        if (allowExternal.has(p)) continue;
        if (compiled.some((c) => c.rx.test(p))) continue;
        // Dynamic template prefix: e.g. `/api/strategy` used as `/api/strategy/${id}`, or `/api/chat/channels` -> `/api/chat/channels/:id/...`.
        if (compiled.some((c) => c.r.startsWith(`${p}/`) || c.r.startsWith(`${p}?`))) continue;
        // Param route prefix e.g. frontend builds `/api/oanda/terminal/` + endpoint.
        if (compiled.some((c) => c.r.includes(':') && (c.r.split('/:')[0] === p || p.startsWith(`${c.r.split('/:')[0]}/`)))) continue;
        unmatched.push(`${p}  <- ${file}`);
    }
    assert.deepEqual(unmatched, [], `frontend calls without backend routes:\n${unmatched.join('\n')}`);
    assert.ok(calls.size > 100, 'scanner found the frontend API surface');
    assert.ok(routes.length > 200, 'scanner found the backend routes');
});

test('SYS-11: dead calls to retired Agent/Autopilot endpoints are gone from the frontend', () => {
    for (const f of walk(frontendSrc)) {
        const s = fs.readFileSync(f, 'utf8');
        // Ignore comments; real call sites would contain api.post/get with these paths.
        assert.ok(!/api\.(get|post|put|del)\(\s*[`'"]\/api\/agent\//.test(s), `${path.relative(root, f)} still calls /api/agent`);
        assert.ok(!/api\.(get|post|put|del)\(\s*[`'"]\/api\/autopilot\//.test(s), `${path.relative(root, f)} still calls /api/autopilot`);
    }
    // OrderForm no longer has the dead autopilot start block or toggle.
    const orderForm = fs.readFileSync(path.join(frontendSrc, 'components', 'trading', 'OrderForm.jsx'), 'utf8');
    assert.ok(!/autopilot\/start|showAutopilotToggle|apMode|onAutopilotStarted/.test(orderForm));
    // Dead, never-imported settings tab and retired Autopilot terminal UI removed.
    assert.equal(fs.existsSync(path.join(frontendSrc, 'pages', 'settings', 'tabs', 'AgentTab.jsx')), false);
    assert.equal(fs.existsSync(path.join(frontendSrc, 'hooks', 'useAutopilot.js')), false);
    assert.equal(fs.existsSync(path.join(frontendSrc, 'components', 'trading', 'AutopilotPanel.jsx')), false);
    const terminal = fs.readFileSync(path.join(frontendSrc, 'pages', 'Terminal.jsx'), 'utf8');
    assert.ok(!/AutopilotPanel|useAutopilot|openTab\('autopilot'\)/.test(terminal), 'Terminal has no dead Autopilot tab/panel');
});

test('SYS-27: unreachable Autopilot handlers are removed — only explicit 410 Gone responses remain', () => {
    const server = fs.readFileSync(path.join(backend, 'server.js'), 'utf8');
    assert.ok(!/app\.(get|post|put|delete)\('\/api\/autopilot\/(status|start|stop)'/.test(server), 'dead autopilot handlers must be deleted');
    assert.match(server, /app\.all\('\/api\/autopilot\/\*', \(req, res\) => res\.status\(410\)/);
    assert.ok(!/autopilot\.apStart|autopilot\.getStatus|autopilot\.apStop/.test(server), 'no live references to the retired autopilot API');
});
