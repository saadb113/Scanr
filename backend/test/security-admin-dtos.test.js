'use strict';

// SYS-12 admin listing helpers: bounded pagination/search, allow-list DTOs, per-currency revenue.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const a = require('../utils/adminDtos');

test('SYS-12: parsePaging bounds page/limit, caps at maxLimit and sanitizes search input', () => {
    assert.deepEqual(a.parsePaging({}), { page: 1, limit: 50, skip: 0, search: '' });
    assert.deepEqual(a.parsePaging({ page: '3', limit: '20' }), { page: 3, limit: 20, skip: 40, search: '' });
    // Huge/invalid limits are clamped — no unbounded collection dumps.
    assert.equal(a.parsePaging({ limit: '999999' }).limit, 200);
    assert.equal(a.parsePaging({ limit: '999999' }, { maxLimit: 100 }).limit, 100);
    assert.equal(a.parsePaging({ limit: '0' }).limit, 50);
    assert.equal(a.parsePaging({ page: '-4' }).page, 1);
    assert.equal(a.parsePaging({ page: 'abc' }).page, 1);
    assert.equal(a.parsePaging({ search: '  saad  ' }).search, 'saad');
    assert.equal(a.parsePaging({ q: 'x'.repeat(500) }).search.length, 120);
    // Search text is regex-escaped by the caller helper and cannot inject regex operators.
    const re = new RegExp(a.escapeRegex('a+b(.*)['), 'i');
    assert.equal(re.test('xxa+b(.*)[yy'), true);
    assert.equal(re.test('aab'), false);
});

test('SYS-12: publicAdminUser excludes password, session token, device fingerprint, full license key, raw IP and login history', () => {
    const raw = {
        _id: 'u1', password: '$2b$10$hash', activeSessionToken: 'secret-token', activeSessionAt: new Date(),
        deviceFingerprint: 'fingerprint-secret', loginHistory: [{ ip: '203.0.113.7', userAgent: 'UA', fingerprint: 'fp' }, { ip: '1.2.3.4', fingerprint: 'fp2' }],
        blockedAttempts: [{ ip: '198.51.100.9' }], referredBy: 'refid',
        firstName: 'Saad', lastName: 'Baig', email: 'saad@example.com', phone: '+92', role: 'user', licenseStatus: 'active',
        licenseKey: 'SCAN-AAAA-BBBB-CCCC-DDDD', licenseActivatedAt: new Date('2026-01-01'), licenseExpiresAt: new Date('2027-01-01'),
        suspiciousActivity: true, lastLogin: new Date('2026-12-30'), lastIp: '203.0.113.7', createdAt: new Date('2025-12-01'),
        onboarding: { required: false, completed: true, source: 'YouTube', tradingFocus: 'Crypto', experience: 'Beginner', goal: 'Learn & practice', accountChoice: 'Scanr demo', secretInternal: 'x' },
    };
    const dto = a.publicAdminUser(raw);
    const flat = JSON.stringify(dto);
    for (const secret of ['$2b$10$hash', 'secret-token', 'fingerprint-secret', '203.0.113.7', '198.51.100.9', 'refid', 'SCAN-AAAA-BBBB-CCCC-DDDD']) {
        assert.ok(!flat.includes(secret), `admin user list leaked: ${secret}`);
    }
    for (const key of ['password', 'activeSessionToken', 'deviceFingerprint', 'loginHistory', 'blockedAttempts', 'licenseKey', 'lastIp', 'referredBy']) {
        assert.equal(Object.prototype.hasOwnProperty.call(dto, key), false, `${key} must not be in list DTO`);
    }
    assert.equal(dto.licenseKeyMasked, '••••DDDD');
    assert.equal(dto.lastIpMasked, '203.0.113.x');
    assert.equal(dto.loginCount, 2);
    assert.equal(dto.email, 'saad@example.com');
    assert.equal(dto.onboarding.tradingFocus, 'Crypto');
    assert.equal(dto.onboarding.secretInternal, undefined);
    assert.equal(a.publicAdminUser(null), null);
});

test('SYS-12: contact and license DTOs keep only safe fields (no ipHistory, transfer internals or device fingerprint)', () => {
    const contact = a.publicAdminContact({ _id: 'c1', name: 'Ali', email: 'ali@example.com', phone: '1', message: 'hi', read: false, createdAt: new Date(), internalIp: '10.0.0.1', __v: 0 });
    assert.deepEqual(Object.keys(contact).sort(), ['_id', 'createdAt', 'email', 'message', 'name', 'phone', 'read'].sort());
    assert.equal(contact.internalIp, undefined);

    const lic = a.publicAdminLicense({
        _id: 'l1', licenseKey: 'SCAN-1111-2222-3333-4444', buyerName: 'Buyer', buyerContact: 'b@example.com', purchaseDate: new Date(), price: 49, currency: 'usd',
        status: 'active', activatedByUserId: { _id: 'u1', firstName: 'Saad', lastName: 'Baig', email: 'saad@example.com', password: 'nope' },
        activatedAt: new Date(), expiresAt: null, transferCount: 1, maxTransfers: 2, deviceFingerprint: 'fp-secret', ipHistory: ['203.0.113.7'],
        transferHistory: [{ adminId: 'admin1', oldFingerprint: 'fp' }], notes: 'vip', createdAt: new Date(),
    });
    const flat = JSON.stringify(lic);
    assert.ok(!flat.includes('203.0.113.7'));
    assert.ok(!flat.includes('fp-secret'));
    assert.ok(!flat.includes('admin1'));
    assert.ok(!flat.includes('nope'));
    assert.equal(lic.ipHistory, undefined); assert.equal(lic.transferHistory, undefined); assert.equal(lic.deviceFingerprint, undefined);
    assert.equal(lic.deviceLocked, true);
    assert.equal(lic.currency, 'USD');
    assert.equal(lic.activatedByUserId.email, 'saad@example.com');
});

test('SYS-12: revenue is grouped per currency — USD and PKR are never summed together; legacy $ fields are USD-only', () => {
    const summary = a.revenueSummary([
        { price: 100, currency: 'USD', status: 'active', purchaseDate: new Date('2026-01-15T00:00:00Z') },
        { price: 50, currency: 'usd', status: 'inactive', purchaseDate: new Date('2026-01-20T00:00:00Z') },
        { price: 10000, currency: 'PKR', status: 'active', purchaseDate: new Date('2026-02-02T00:00:00Z') },
        { price: 25000, currency: 'PKR', status: 'suspended', purchaseDate: new Date('2026-02-10T00:00:00Z') },
    ]);
    assert.equal(summary.total, 4);
    assert.equal(summary.active, 2); assert.equal(summary.inactive, 1); assert.equal(summary.suspended, 1);
    // Per-currency buckets.
    assert.equal(summary.byCurrency.USD.count, 2); assert.equal(summary.byCurrency.USD.revenue, 150);
    assert.equal(summary.byCurrency.USD.active, 1); assert.equal(summary.byCurrency.USD.inactive, 1);
    assert.equal(summary.byCurrency.PKR.count, 2); assert.equal(summary.byCurrency.PKR.revenue, 35000);
    assert.equal(summary.byCurrency.PKR.active, 1); assert.equal(summary.byCurrency.PKR.suspended, 1);
    assert.deepEqual(summary.revenueByCurrency, { USD: 150, PKR: 35000 });
    // Legacy top-level revenue is USD only (not 35150) so the existing $ card is honest.
    assert.equal(summary.revenue, 150);
    assert.deepEqual(Object.keys(summary.monthly), ['2026-01']);
    assert.equal(summary.monthly['2026-01'].revenue, 150);
    assert.equal(summary.monthly['2026-01'].currency, undefined, 'month bucket is not mislabelled with a single currency');
    assert.equal(summary.monthlyByCurrency.PKR['2026-02'].revenue, 35000);
    assert.equal(summary.monthlyByCurrency.USD['2026-02'], undefined, 'PKR February must not appear in the USD monthly table');
    // Empty input is safe.
    const empty = a.revenueSummary([]);
    assert.equal(empty.total, 0); assert.equal(empty.revenue, 0); assert.deepEqual(empty.byCurrency, {});
});

test('SYS-12: admin routes use bounded pagination/DTO helpers and revenueSummary (source contract)', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    for (const route of ["app.get('/api/admin/users'", "app.get('/api/admin/licenses'", "app.get('/api/admin/contacts'"]) {
        const start = src.indexOf(route);
        assert.ok(start >= 0, `${route} exists`);
        const block = src.slice(start, start + 1400);
        assert.match(block, /adminDtos\.parsePaging/, `${route} must paginate/search`);
        assert.match(block, /items:/, `${route} must return a bounded envelope`);
        assert.match(block, /\.limit\(limit\)/, `${route} must limit the DB query`);
    }
    const rev = src.slice(src.indexOf("app.get('/api/admin/revenue'"), src.indexOf("app.get('/api/admin/settings'"));
    assert.match(rev, /adminDtos\.revenueSummary/);
    assert.ok(!/licenses\.reduce\(/.test(rev), 'no cross-currency sum in the route');
    const users = src.slice(src.indexOf("app.get('/api/admin/users',"), src.indexOf("app.post('/api/admin/users/suspend"));
    assert.match(users, /publicAdminUser/);
    assert.match(users, /select\('-password -activeSessionToken'\)/);
});
