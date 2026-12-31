'use strict';

// SYS-28: env-seeded admins need a strong password and must rotate it at first sign-in.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const bcrypt = require('bcrypt');
const policy = require('../utils/passwordPolicy');

const STRONG = 'Str0ng!Passw0rd#2026';

test('SYS-28: admin seeding refuses weak passwords and invalid emails with clear errors', () => {
    assert.equal(policy.evaluateAdminSeed({}), null);
    assert.equal(policy.evaluateAdminSeed({ ADMIN_EMAIL: 'admin@scanr.app' }), null);
    assert.equal(policy.evaluateAdminSeed({ ADMIN_PASSWORD: STRONG }), null);
    assert.deepEqual(policy.evaluateAdminSeed({ ADMIN_EMAIL: ' Admin@Scanr.app ', ADMIN_PASSWORD: STRONG }), { email: 'admin@scanr.app', password: STRONG });

    const weak = [
        ['short1!A', /at least 12 characters/],
        ['alllowercase123!', /uppercase letter/],
        ['ALLUPPERCASE123!', /lowercase letter/],
        ['NoNumbersHere!!', /include a number/],
        ['NoSymbolsHere123', /include a symbol/],
        ['Admin123456!x', /too common or predictable/],
        ['Password!2026x', /too common or predictable/],
    ];
    for (const [pw, rx] of weak) {
        assert.throws(() => policy.assertStrongPassword(pw, { email: 'admin@scanr.app' }), rx, `expected weak rejection for ${pw}`);
        assert.throws(() => policy.evaluateAdminSeed({ ADMIN_EMAIL: 'admin@scanr.app', ADMIN_PASSWORD: pw }), rx);
    }
    // Password containing the email local part is rejected.
    assert.throws(() => policy.assertStrongPassword('MyScanrAdmin!2026', { email: 'scanradmin@scanr.app' }), /must not contain the account email name/);
    // Invalid email is rejected.
    assert.throws(() => policy.evaluateAdminSeed({ ADMIN_EMAIL: 'not-an-email', ADMIN_PASSWORD: STRONG }), /ADMIN_EMAIL is not a valid email/);
});

test('SYS-28: password rotation verifies the current password, enforces strength, and clears mustChangePassword', async () => {
    const hash = await bcrypt.hash(STRONG, 4);
    const state = { user: { _id: 'u-admin', email: 'boss@scanr.app', password: hash, mustChangePassword: true }, updates: [] };
    const FakeUser = {
        findById: () => ({ lean: async () => ({ ...state.user }) }),
        updateOne: async (filter, update) => { state.updates.push({ filter, update }); Object.assign(state.user, update.$set); return { modifiedCount: 1 }; },
    };
    const args = { User: FakeUser, bcrypt, userId: 'u-admin' };
    // Wrong current password → rejected, nothing changed.
    await assert.rejects(() => policy.changePasswordForUser({ ...args, currentPassword: 'Wrong!Pass12345', newPassword: 'N3w!StrongPass#2026' }), /Current password is incorrect/);
    assert.equal(state.updates.length, 0);
    // Weak new password → rejected.
    await assert.rejects(() => policy.changePasswordForUser({ ...args, currentPassword: STRONG, newPassword: 'weakpass' }), /at least 12 characters/);
    // Same password → rejected.
    await assert.rejects(() => policy.changePasswordForUser({ ...args, currentPassword: STRONG, newPassword: STRONG }), /must be different from the current password/);
    // Valid rotation → hash replaced, mustChangePassword cleared, timestamp set.
    const next = 'N3w!StrongPass#2026';
    const out = await policy.changePasswordForUser({ ...args, currentPassword: STRONG, newPassword: next });
    assert.equal(out.ok, true);
    assert.equal(state.updates.length, 1);
    assert.equal(state.updates[0].update.$set.mustChangePassword, false);
    assert.ok(state.updates[0].update.$set.passwordChangedAt instanceof Date);
    assert.notEqual(state.updates[0].update.$set.password, next);
    assert.equal(await bcrypt.compare(next, state.updates[0].update.$set.password), true);
});

test('SYS-28: server seeds admins with forced rotation, blocks other routes until rotated, and logs no email', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const seedStart = src.indexOf('async function createAdminIfNeeded()');
    const seedBlock = src.slice(seedStart, seedStart + 1400);
    assert.match(seedBlock, /passwordPolicy\.evaluateAdminSeed\(process\.env\)/);
    assert.match(seedBlock, /mustChangePassword: true/);
    assert.match(seedBlock, /Refusing to create admin account/);
    assert.ok(!/Admin account created: \$\{email\}/.test(seedBlock), 'must not log the admin email');
    // Login reports the flag.
    const loginStart = src.indexOf("app.post('/api/auth/login'");
    const loginBlock = src.slice(loginStart, src.indexOf("app.post('/api/auth/logout'", loginStart));
    assert.match(loginBlock, /mustChangePassword: user\.mustChangePassword === true/);
    // Both auth middlewares block other routes while rotation is pending.
    const authStart = src.indexOf('async function requireAuth(');
    const activeStart = src.indexOf('async function requireActiveAuth(');
    assert.match(src.slice(authStart, activeStart), /user\.mustChangePassword && !_passwordChangeAllowed\(req\.originalUrl\)/);
    assert.match(src.slice(activeStart, activeStart + 2600), /user\.mustChangePassword && !_passwordChangeAllowed\(req\.originalUrl\)/);
    assert.ok(src.includes("app.post('/api/auth/change-password', requireAuth"), 'change-password route exists');
    // C4: the allow-list lives in utils/authGuard (shared with requireAdmin).
    const authGuard = fs.readFileSync(path.join(__dirname, '..', 'utils', 'authGuard.js'), 'utf8');
    assert.ok(authGuard.includes("path === '/api/auth/change-password'"), 'change-password route is allowed while rotation is pending');
    assert.match(src, /const _passwordChangeAllowed = passwordChangeAllowed;/);
});

test('SYS-28: login screen intercepts mustChangePassword and submits the forced password change', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'pages', 'Login.jsx'), 'utf8');
    assert.match(src, /if \(result\?\.mustChangePassword\)/);
    assert.match(src, /api\.post\('\/api\/auth\/change-password', \{ currentPassword: password, newPassword \}\)/);
    assert.match(src, /if \(!authLoading && user && !forcedChange\) navigate/);
    assert.match(src, /Choose a new password/);
});
