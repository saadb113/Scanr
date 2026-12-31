'use strict';

// Regression tests for the whole-app pages/API verification criticals
// (scanr-tier1/verify/pages.md C1–C5) + terminal close/cancel account
// binding (non-critical 12). Execution tests where the logic is pure /
// stubbable; source contracts for frontend payloads and route wiring.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const { checkCsrfRequest, isExemptPath } = require('../utils/csrfGuard');
const { adminSessionProblem } = require('../utils/authGuard');
const { publicAdminUserDetail } = require('../utils/adminDtos');
const demoRoutes = require('../demo_routes');
const { verifyProtectionAccount } = require('../utils/accountGuard');

function makeRes() {
    const out = { statusCode: 200, body: null };
    const res = {
        status(c) { out.statusCode = c; return { json(b) { out.body = b; return out; } }; },
        json(b) { out.body = b; return out; },
    };
    return { res, out };
}

// ── C3: CSRF exemption for bare TV webhook + affiliate payment webhook ──────
test('C3: signed/token webhooks are CSRF-exempt by exact path; everything else stays fail-closed', () => {
    const base = { method: 'POST', host: 'api.scanr.example', allowedOrigins: ['https://scanr1.vercel.app'] };
    // Server-to-server senders (TradingView / payment processor): no Origin.
    for (const p of [
        '/api/webhook/tradingview',           // BOT-37 header-token variant (was 403)
        '/api/webhook/tradingview/',          // Express trailing-slash twin
        '/api/webhook/tradingview/sometoken', // token-in-URL variant (already exempt)
        '/api/public/affiliate-webhook',      // signed payment webhook (was 403)
        '/api/public/affiliate-webhook/',
    ]) {
        assert.equal(checkCsrfRequest({ ...base, path: p }).ok, true, `${p} must be exempt`);
        assert.equal(isExemptPath(p), true, p);
    }
    // No broader hole: lookalikes, subpaths and ordinary mutations stay blocked.
    for (const p of [
        '/api/public/affiliate-webhook/extra',
        '/api/webhook/tradingviewXYZ',
        '/api/public/affiliate-apply',
        '/api/tradingview/webhook', // settings endpoint, NOT the alert webhook
        '/api/settings',
        '/api/admin/users',
        '/api/demo/terminal/order',
    ]) {
        const verdict = checkCsrfRequest({ ...base, path: p });
        assert.equal(verdict.ok, false, `${p} must stay CSRF-checked`);
        assert.equal(verdict.status, 403, p);
        assert.equal(verdict.reason, 'missing_origin', p);
    }
    // Cross-site origin on a non-exempt mutation is still rejected.
    assert.equal(
        checkCsrfRequest({ ...base, path: '/api/settings', origin: 'https://evil.example' }).ok,
        false,
    );
    // Non-mutating requests are unaffected.
    assert.equal(checkCsrfRequest({ ...base, method: 'GET', path: '/api/settings' }).ok, true);
});

// ── C5: admin user-detail DTO ────────────────────────────────────────────────
test('C5: admin user-detail DTO is an allow-list — no MFA/reset secrets, hashes or raw history', () => {
    const history = Array.from({ length: 25 }, (_, i) => ({
        ip: `203.0.113.${i}`, userAgent: 'UA/1.0', timestamp: new Date(),
        fingerprint: 'raw-fingerprint-value', fingerprintMatch: i % 2 === 0,
    }));
    const dto = publicAdminUserDetail({
        _id: 'u1', firstName: 'A', lastName: 'B', email: 'a@example.com', role: 'user',
        licenseStatus: 'active', licenseKey: 'deadbeef'.repeat(8), licenseKeyMasked: 'SCAN-••••-WXYZ',
        password: '$2b$10$hashhashhash', activeSessionToken: 'session-token-value',
        totpSecretEnc: 'enc-totp-secret', totpPendingSecretEnc: 'enc-pending-secret',
        totpRecoveryHashes: ['recovery-hash-1'], totpEnabledAt: new Date(),
        passwordResetTokenHash: 'reset-hash', passwordResetTokenExpiresAt: new Date(),
        emailVerifyTokenHash: 'verify-hash', emailVerifyTokenExpiresAt: new Date(),
        deviceFingerprint: 'raw-fingerprint-value', lastIp: '203.0.113.9', lastLogin: new Date(),
        loginHistory: history,
        blockedAttempts: [{ ip: '198.51.100.7', fingerprint: 'blocked-fp-value', timestamp: new Date() }],
        suspiciousActivity: true,
        onboarding: { required: false, completed: true, source: 'Other', sourceOther: 'friend', tradingFocus: 'Forex' },
        createdAt: new Date(),
    });
    for (const key of [
        'password', 'activeSessionToken', 'licenseKey', 'totpSecretEnc', 'totpPendingSecretEnc',
        'totpRecoveryHashes', 'passwordResetTokenHash', 'passwordResetTokenExpiresAt',
        'emailVerifyTokenHash', 'emailVerifyTokenExpiresAt', 'deviceFingerprint', 'lastIp',
        'sessionVersion', 'referredBy',
    ]) {
        assert.equal(key in dto, false, `DTO must not contain ${key}`);
    }
    const serialized = JSON.stringify(dto);
    for (const secret of [
        'enc-totp-secret', 'enc-pending-secret', 'recovery-hash-1', 'reset-hash',
        'verify-hash', 'session-token-value', 'raw-fingerprint-value', 'blocked-fp-value',
        '203.0.113.9', '198.51.100.7', '$2b$10$hashhashhash',
    ]) {
        assert.equal(serialized.includes(secret), false, `DTO leaked ${secret}`);
    }
    // Detail UI data survives, sanitized + bounded.
    assert.equal(dto.email, 'a@example.com');
    assert.equal(dto.mfaEnabled, true);
    assert.equal(dto.licenseKeyMasked, 'SCAN-••••-WXYZ');
    assert.equal(dto.hasDeviceFingerprint, true);
    assert.match(dto.deviceFingerprintMasked, /^••••/);
    assert.equal(dto.lastIpMasked, '203.0.113.x');
    assert.equal(dto.loginCount, 25);
    assert.equal(dto.loginHistory.length, 20, 'history is bounded to the last 20');
    assert.equal(dto.loginHistory[0].ipMasked, '203.0.113.x');
    assert.equal('ip' in dto.loginHistory[0], false);
    assert.equal('fingerprint' in dto.loginHistory[0], false);
    assert.equal(dto.blockedAttempts[0].ipMasked, '198.51.100.x');
    assert.match(dto.blockedAttempts[0].fingerprintMasked, /^••••/);
    assert.equal(dto.onboarding.source, 'Other');
    assert.equal(dto.onboarding.sourceOther, 'friend');
    assert.equal(publicAdminUserDetail(null), null);
});

test('C5 source contract: detail route uses the DTO, never loads secrets, keeps the audit log', () => {
    const server = read('backend/server.js');
    const route = server.slice(
        server.indexOf("app.get('/api/admin/users/:id/detail'"),
        server.indexOf("app.post('/api/admin/users/:id/clear-device-lock'"),
    );
    assert.match(route, /adminDtos\.publicAdminUserDetail\(user\)/);
    assert.doesNotMatch(route, /res\.json\(\{ user,/);
    for (const field of ['totpSecretEnc', 'totpRecoveryHashes', 'passwordResetTokenHash', 'emailVerifyTokenHash']) {
        assert.ok(route.includes(`-${field}`), `detail query must exclude ${field}`);
    }
    assert.match(route, /admin_view_user_detail/, 'audit log retained');
    const ui = read('frontend/src/pages/admin/AdminUsers.jsx');
    assert.match(ui, /deviceFingerprintMasked/);
    assert.doesNotMatch(ui, /u\.deviceFingerprint \|\|/);
    assert.doesNotMatch(ui, /last\.ip \|\|/);
    assert.doesNotMatch(ui, /h\.ip \|\|/);
    assert.doesNotMatch(ui, /b\.fingerprint \|\|/);
});

// ── C4: admin revocation ─────────────────────────────────────────────────────
test('C4: admin session checks mirror normal auth (version revocation + forced rotation)', () => {
    const admin = { role: 'admin', activeSessionToken: 'tok-1', sessionVersion: 3, mustChangePassword: false };
    const session = { sessionToken: 'tok-1', sessionVersion: 3 };
    assert.equal(adminSessionProblem(admin, session, '/api/admin/users'), null, 'valid admin session passes');
    // Password reset/change bumps sessionVersion → old admin cookie revoked.
    assert.deepEqual(
        adminSessionProblem(admin, { ...session, sessionVersion: 2 }, '/api/admin/users'),
        { status: 401, reason: 'session_revoked' },
    );
    assert.deepEqual(
        adminSessionProblem(admin, {}, '/api/admin/users'),
        { status: 401, reason: 'session_revoked' },
        'legacy session with no version stamp is revoked once version > 0',
    );
    // Bootstrap admin must rotate before using the admin API…
    const bootstrap = { ...admin, mustChangePassword: true };
    assert.deepEqual(
        adminSessionProblem(bootstrap, session, '/api/admin/licenses'),
        { status: 403, reason: 'must_change_password' },
    );
    // …but the rotation endpoints themselves stay reachable.
    assert.equal(adminSessionProblem(bootstrap, session, '/api/auth/change-password'), null);
    assert.equal(adminSessionProblem(bootstrap, session, '/api/auth/me'), null);
    // Single-session token check runs (non-admin shape) and missing user fails closed.
    assert.equal(
        adminSessionProblem({ role: 'user', activeSessionToken: 'tok-1', sessionVersion: 0 }, { sessionToken: 'other', sessionVersion: 0 }, '/api/admin/users').reason,
        'session_replaced',
    );
    assert.equal(adminSessionProblem(null, session, '/api/admin/users').reason, 'user_not_found');
});

test('C4 source contract: pre-mount requireAdmin runs the session checks on every admin route', () => {
    const server = read('backend/server.js');
    const guard = server.slice(server.indexOf('async function requireAdmin'), server.indexOf('// Session regeneration helper'));
    assert.match(guard, /adminSessionProblem\(user, req\.session, req\.originalUrl\)/);
    assert.match(guard, /select\('role activeSessionToken mustChangePassword sessionVersion'\)/);
    assert.match(guard, /mustChangePassword: true/);
    assert.match(guard, /req\.session\.destroy/);
    // Guard is defined before, and applied to, the pre-mount admin routes.
    assert.ok(server.indexOf('async function requireAdmin') < server.indexOf("app.get('/api/admin/licenses'"));
    assert.ok(server.indexOf("app.get('/api/admin/users/:id/detail', requireAdmin") > 0);
    assert.ok(server.indexOf("app.get('/api/admin/users/:id/detail'") < server.lastIndexOf("app.use('/api/', requireActiveAuth)"),
        'detail route is pre-mount, so requireAdmin itself must enforce revocation');
});

// ── C2: demo mode inference + account guard in the DASH-29 config ───────────
test('C2: inferDemoMode mirrors demo_broker assetClassFor', () => {
    const { inferDemoMode } = demoRoutes;
    assert.equal(inferDemoMode({ symbol: 'EUR_USD' }), 'forex', 'underscore symbol, no assetClass (old ForexOrderForm payload)');
    assert.equal(inferDemoMode({ symbol: 'XAU_USD', side: 'Buy' }), 'forex');
    assert.equal(inferDemoMode({ symbol: 'BTCUSDT', market: 'futures' }), 'crypto');
    assert.equal(inferDemoMode({ symbol: 'BTCUSDT', market: 'spot' }), 'crypto');
    assert.equal(inferDemoMode({ symbol: 'EUR_USD', assetClass: 'forex' }), 'forex');
    assert.equal(inferDemoMode({ symbol: 'BTCUSDT', assetClass: 'crypto' }), 'crypto');
    assert.equal(inferDemoMode({ symbol: 'EUR_USD', market: 'forex' }), 'forex');
    // Explicit assetClass wins over symbol shape (broker does the same).
    assert.equal(inferDemoMode({ symbol: 'EUR_USD', assetClass: 'crypto' }), 'crypto');
    assert.equal(inferDemoMode({ symbol: 'BTCUSDT', assetClass: 'forex' }), 'forex');
    // market spot/futures is not explicit in the broker: symbol decides.
    assert.equal(inferDemoMode({ symbol: 'EUR_USD', market: 'spot' }), 'forex');
    assert.equal(inferDemoMode({}), 'crypto');
    assert.equal(inferDemoMode(), 'crypto');
});

test('C2: DASH-29 config (crypto=Binance live, forex=demo) — demo forex passes, genuine mismatch 409s', async () => {
    const original = demoRoutes.resolveTradingAccounts;
    // Legitimate per-mode config from pages.md C2.
    demoRoutes.resolveTradingAccounts = async (_uid, mode) => ({
        active: mode === 'forex' ? 'demo:paper' : 'binance:mainnet',
    });
    try {
        const guard = (body) => {
            const { res, out } = makeRes();
            const mode = demoRoutes.inferDemoMode(body);
            return verifyProtectionAccount({ appUserId: 'u1', body }, res, { mode, allowed: ['demo:paper'] })
                .then((acct) => ({ acct, out, mode }));
        };
        // Demo forex order/protection as the forex callers send it: passes now.
        let r = await guard({ symbol: 'EUR_USD', side: 'Buy', units: 1000, accountId: 'demo:paper' });
        assert.equal(r.mode, 'forex');
        assert.deepEqual(r.acct, { active: 'demo:paper' });
        r = await guard({ symbol: 'EUR_USD', side: 'Buy', accountId: 'demo:paper', assetClass: 'forex', sl: 1.1 });
        assert.deepEqual(r.acct, { active: 'demo:paper' });
        // Fail-closed preserved: demo crypto order while crypto mode is live → 409.
        r = await guard({ symbol: 'BTCUSDT', side: 'Buy', qty: 0.1, accountId: 'demo:paper', market: 'futures' });
        assert.equal(r.mode, 'crypto');
        assert.equal(r.acct, null);
        assert.equal(r.out.statusCode, 409);
        // Genuine mismatch: live account id on the demo forex route → 409.
        r = await guard({ symbol: 'EUR_USD', side: 'Buy', units: 1000, accountId: 'binance:mainnet' });
        assert.equal(r.acct, null);
        assert.equal(r.out.statusCode, 409);
        // Missing accountId stays a strict 400 (C1 backend guard unchanged).
        r = await guard({ symbol: 'EUR_USD', side: 'Buy', sl: 1.1 });
        assert.equal(r.acct, null);
        assert.equal(r.out.statusCode, 400);
        assert.match(r.out.body.error, /accountId is required/);
    } finally {
        demoRoutes.resolveTradingAccounts = original;
    }
});

test('C2 source contract: demo order/protection/close/cancel all infer mode the same way', () => {
    const demo = read('backend/demo_routes.js');
    for (const route of ['/demo/terminal/order', '/demo/terminal/close', '/demo/terminal/cancel', '/demo/terminal/protection']) {
        const start = demo.indexOf(`router.post('${route}'`);
        assert.ok(start > 0, route);
        const slice = demo.slice(start, start + 900);
        assert.match(slice, /inferDemoMode\(req\.body \|\| \{\}\)/, `${route} must infer mode via inferDemoMode`);
        assert.match(slice, /verifyProtectionAccount\(req, res, \{ mode, allowed: \['demo:paper'\] \}\)/, route);
    }
    assert.doesNotMatch(demo, /includes\('forex'\) \? 'forex' : 'crypto'/, 'old payload-only inference is gone');
});

// ── C1 + frontend payload contracts ──────────────────────────────────────────
test('C1: forex dock sends accountId (+assetClass) and Terminal passes the active account', () => {
    const dock = read('frontend/src/components/trading/ForexDockPanel.jsx');
    assert.match(dock, /accountId = ''/, 'dock receives an accountId prop');
    assert.match(dock, /const body = \{ symbol: editProtection\.symbol, side: editProtection\.side, accountId, assetClass: 'forex' \}/);
    assert.match(dock, /if \(!accountId\) \{ toast\('No active trading account selected/);
    // Close/cancel bind to the same account (non-critical 12).
    assert.match(dock, /api\.post\(`\$\{base\}\/close`, \{ symbol: pos\.symbol, side: pos\.side, units, accountId, assetClass: 'forex' \}\)/);
    assert.match(dock, /api\.post\(`\$\{base\}\/cancel`, \{ orderId: o\.orderId, confirmProtection, accountId, assetClass: 'forex' \}\)/);

    const terminal = read('frontend/src/pages/Terminal.jsx');
    assert.match(terminal, /<ForexDockPanel[\s\S]{0,300}accountId=\{activeAccountId\}/);
    assert.match(terminal, /assetClass: 'forex', accountId: activeAccountId/, 'chart-drag forex protection names its market');
    assert.match(terminal, /assetClass: 'crypto', accountId: activeAccountId/, 'chart-drag crypto protection names its market');
    assert.match(terminal, /<PositionsList[\s\S]{0,400}accountId=\{activeAccountId\}/);
    assert.match(terminal, /<OrdersList[\s\S]{0,400}accountId=\{activeAccountId\}/);
});

test('C2 frontend contract: forex order/protection callers send assetClass explicitly', () => {
    const form = read('frontend/src/components/trading/ForexOrderForm.jsx');
    assert.match(form, /const payload = \{ symbol, side, orderType, units, accountId, assetClass: 'forex',/);
    const modal = read('frontend/src/components/trading/ModifyPositionModal.jsx');
    assert.match(modal, /payloadBody\.assetClass = position\.assetClass === 'forex'/);
    assert.match(modal, /exchange === 'oanda' \|\| String\(position\.symbol \|\| ''\)\.includes\('_'\) \? 'forex' : 'crypto'/);
    const positions = read('frontend/src/components/trading/PositionsList.jsx');
    assert.match(positions, /accountId, assetClass: demoClass \|\| 'crypto'/);
    const orders = read('frontend/src/components/trading/OrdersList.jsx');
    assert.match(orders, /accountId, assetClass: demoClass \|\| 'crypto'/);
});

test('non-critical 12 source contract: Binance/OANDA close+cancel verify accountId before mutating', () => {
    const server = read('backend/server.js');
    for (const route of ['/api/binance/terminal/close', '/api/binance/terminal/cancel']) {
        const slice = server.slice(server.indexOf(`app.post('${route}'`), server.indexOf(`app.post('${route}'`) + 700);
        assert.match(slice, /verifyProtectionAccount\(req, res, \{ mode: 'crypto', allowed: \['binance:mainnet'\] \}\)/, route);
    }
    const oanda = read('backend/oanda_routes.js');
    for (const route of ['/oanda/terminal/close', '/oanda/terminal/cancel']) {
        const slice = oanda.slice(oanda.indexOf(`router.post('${route}'`), oanda.indexOf(`router.post('${route}'`) + 700);
        assert.match(slice, /verifyProtectionAccount\(req, res, \{ mode: 'forex', allowed: \['oanda:live'\] \}\)/, route);
        assert.ok(slice.indexOf('verifyProtectionAccount') < slice.indexOf('connectedStore'), `${route} guards before venue access`);
    }
});
