'use strict';

// DASH-01: protection edits are bound to the active trading account.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const demoRoutes = require('../demo_routes');
const { verifyProtectionAccount } = require('../utils/accountGuard');

function makeRes() {
    const out = { statusCode: 200, body: null };
    const res = { status(c) { out.statusCode = c; return { json(b) { out.body = b; return out; } }; }, json(b) { out.body = b; return out; } };
    return { res, out };
}

test('DASH-01: protection account guard requires accountId, rejects mismatches/stale ids and wrong-kind active accounts', async () => {
    const originalResolve = demoRoutes.resolveTradingAccounts;
    let active = 'demo:paper';
    demoRoutes.resolveTradingAccounts = async (_uid, mode) => ({ active, accounts: [{ id: active, kind: active.startsWith('demo') ? 'demo' : mode === 'forex' ? 'oanda' : 'binance' }] });
    try {
        // Demo active: demo endpoint with matching accountId succeeds.
        let { res, out } = makeRes();
        const ok = await verifyProtectionAccount({ appUserId: 'u1', body: { accountId: 'demo:paper' } }, res, { mode: 'forex', allowed: ['demo:paper'] });
        assert.deepEqual(ok, { active: 'demo:paper' });

        // Stale/mismatched accountId (live OANDA id while demo is active) → 409 and nothing mutated.
        ({ res, out } = makeRes());
        assert.equal(await verifyProtectionAccount({ appUserId: 'u1', body: { accountId: 'oanda:live' } }, res, { mode: 'forex', allowed: ['demo:paper'] }), null);
        assert.equal(out.statusCode, 409);
        assert.match(out.body.error, /active trading account changed/i);

        // Missing accountId → 400 (explicit binding required, not defaulted).
        ({ res, out } = makeRes());
        assert.equal(await verifyProtectionAccount({ appUserId: 'u1', body: {} }, res, { mode: 'forex', allowed: ['demo:paper'] }), null);
        assert.equal(out.statusCode, 400);
        assert.match(out.body.error, /accountId is required/i);

        // Live protection endpoint while Scanr Demo is active → 409 (cannot touch live OANDA/Binance).
        ({ res, out } = makeRes());
        assert.equal(await verifyProtectionAccount({ appUserId: 'u1', body: { accountId: 'demo:paper' } }, res, { mode: 'forex', allowed: ['oanda:live'] }), null);
        assert.equal(out.statusCode, 409);
        assert.match(out.body.error, /Scanr Demo/i);

        // Live active accounts match their own endpoint only.
        active = 'oanda:live';
        ({ res, out } = makeRes());
        assert.deepEqual(await verifyProtectionAccount({ appUserId: 'u1', body: { accountId: 'oanda:live' } }, res, { mode: 'forex', allowed: ['oanda:live'] }), { active: 'oanda:live' });
        ({ res, out } = makeRes());
        assert.equal(await verifyProtectionAccount({ appUserId: 'u1', body: { accountId: 'demo:paper' } }, res, { mode: 'forex', allowed: ['demo:paper'] }), null);
        assert.equal(out.statusCode, 409);

        active = 'binance:mainnet';
        ({ res, out } = makeRes());
        assert.deepEqual(await verifyProtectionAccount({ appUserId: 'u1', body: { accountId: 'binance:mainnet' } }, res, { mode: 'crypto', allowed: ['binance:mainnet'] }), { active: 'binance:mainnet' });

        // No active account for the market → 400.
        active = '';
        ({ res, out } = makeRes());
        assert.equal(await verifyProtectionAccount({ appUserId: 'u1', body: { accountId: 'demo:paper' } }, res, { mode: 'crypto', allowed: ['demo:paper'] }), null);
        assert.equal(out.statusCode, 400);

        // Account resolution failure → 503 fail closed.
        demoRoutes.resolveTradingAccounts = async () => { throw new Error('db down'); };
        ({ res, out } = makeRes());
        assert.equal(await verifyProtectionAccount({ appUserId: 'u1', body: { accountId: 'demo:paper' } }, res, { mode: 'crypto', allowed: ['demo:paper'] }), null);
        assert.equal(out.statusCode, 503);
    } finally { demoRoutes.resolveTradingAccounts = originalResolve; }
});

test('DASH-01 source contract: all three protection routes verify accountId before mutating; all frontend callers send the active accountId', () => {
    const root = path.join(__dirname, '..', '..');
    const server = fs.readFileSync(path.join(root, 'backend', 'server.js'), 'utf8');
    const binance = server.slice(server.indexOf("app.post('/api/binance/terminal/protection'"), server.indexOf('app.post(\'/api/binance/terminal/amend\''));
    assert.match(binance, /verifyProtectionAccount\(req, res, \{ mode: 'crypto', allowed: \['binance:mainnet'\] \}\)/);
    assert.ok(binance.indexOf('verifyProtectionAccount') < binance.indexOf('terminalOps.replaceProtection'), 'verify runs before the Binance mutation');
    const oanda = fs.readFileSync(path.join(root, 'backend', 'oanda_routes.js'), 'utf8');
    const oandaRoute = oanda.slice(oanda.indexOf("router.post('/oanda/terminal/protection'"), oanda.indexOf('module.exports = router'));
    assert.match(oandaRoute, /verifyProtectionAccount\(req, res, \{ mode: 'forex', allowed: \['oanda:live'\] \}\)/);
    assert.ok(oandaRoute.indexOf('verifyProtectionAccount') < oandaRoute.indexOf('oanda.setProtection'), 'verify runs before the OANDA mutation');
    const demo = fs.readFileSync(path.join(root, 'backend', 'demo_routes.js'), 'utf8');
    const demoRoute = demo.slice(demo.indexOf("router.post('/demo/terminal/protection'"), demo.indexOf('module.exports = router'));
    assert.match(demoRoute, /verifyProtectionAccount\(req, res, \{ mode, allowed: \['demo:paper'\] \}\)/);
    assert.ok(demoRoute.indexOf('verifyProtectionAccount') < demoRoute.indexOf('demo.setProtection'), 'verify runs before the Demo mutation');

    const modal = fs.readFileSync(path.join(root, 'frontend', 'src', 'components', 'trading', 'ModifyPositionModal.jsx'), 'utf8');
    assert.match(modal, /accountId = ''/);
    assert.match(modal, /const payloadBody = \{ symbol: position\.symbol, side: position\.side, accountId, sl, tp \}/);
    const terminal = fs.readFileSync(path.join(root, 'frontend', 'src', 'pages', 'Terminal.jsx'), 'utf8');
    assert.match(terminal, /accountId: activeAccountId \};/); // TERM-38: only provided legs are sent
    assert.match(terminal, /if \(sl !== undefined\) body\.sl = sl;/);
    assert.match(terminal, /<ModifyPositionModal[\s\S]{0,220}accountId=\{activeAccountId\}/);
    const details = fs.readFileSync(path.join(root, 'frontend', 'src', 'pages', 'DashboardDetails.jsx'), 'utf8');
    assert.match(details, /<ModifyPositionModal[\s\S]{0,260}accountId=\{activeAccountId\}/);
});
