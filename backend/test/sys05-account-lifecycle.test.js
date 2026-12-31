'use strict';
// SYS-05: hashed single-use tokens, TOTP MFA, shared login throttling,
// session revocation, settings password bypass removed, generic register.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const authTokens = require('../utils/authTokens');
const mailer = require('../utils/mailer');
const loginRateLimit = require('../utils/loginRateLimit');
const { sessionVersionProblem, publicUserDto } = require('../utils/authGuard');
const passwordPolicy = require('../utils/passwordPolicy');

test('SYS-05: reset/verify tokens are hashed, expiring, purpose-scoped by storage', () => {
    const token = authTokens.generateToken();
    const hash = authTokens.hashToken(token);
    assert.notEqual(hash, token);
    assert.equal(authTokens.tokenValid(token, hash, new Date(Date.now() + 3600000)), true);
    assert.equal(authTokens.tokenValid(token, hash, new Date(Date.now() - 1000)), false, 'expired rejected');
    assert.equal(authTokens.tokenValid('wrong-token', hash, new Date(Date.now() + 3600000)), false);
    assert.equal(authTokens.tokenValid(token, authTokens.hashToken(authTokens.generateToken()), new Date(Date.now() + 3600000)), false);
});

test('SYS-05: TOTP matches RFC 4226 vectors and verifies ±1 step only', () => {
    // RFC 4226 test secret "12345678901234567890" in base32.
    const secret = authTokens.base32Encode(Buffer.from('12345678901234567890', 'ascii'));
    assert.equal(secret, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    assert.equal(authTokens.hotp(secret, 0, 8), '84755224');
    assert.equal(authTokens.hotp(secret, 1, 8), '94287082');
    const now = 1700000000000;
    const code = authTokens.totpAt(secret, now);
    assert.equal(authTokens.verifyTotp(secret, code, now), true);
    assert.equal(authTokens.verifyTotp(secret, code, now + 30000), true, 'one step skew');
    assert.equal(authTokens.verifyTotp(secret, code, now + 5 * 60000), false, 'stale code rejected');
    assert.equal(authTokens.verifyTotp(secret, '000000', now), code === '000000');
    const codes = authTokens.generateRecoveryCodes(8);
    assert.equal(new Set(codes).size, 8);
    assert.equal(authTokens.hashRecoveryCode(codes[0].toLowerCase()), authTokens.hashRecoveryCode(codes[0]));
});

test('SYS-05: mailer fails closed in production when unconfigured, logs in dev', async () => {
    const prod = await mailer.sendMail({ to: 'a@b.c', subject: 's', text: 't' }, { NODE_ENV: 'production' });
    assert.deepEqual(prod, { sent: false, reason: 'mail_not_configured' });
    const dev = await mailer.sendMail({ to: 'a@b.c', subject: 's', text: 't' }, { NODE_ENV: 'development' });
    assert.equal(dev.sent, true);
    let seen = null;
    const viaApi = await mailer.sendMail(
        { to: 'a@b.c', subject: 's', text: 't' },
        { NODE_ENV: 'production', MAIL_API_URL: 'https://mail.example/send', MAIL_API_KEY: 'k', MAIL_FROM: 'no-reply@scanr.example' },
        async (url, opts) => { seen = { url, opts }; return { ok: true, status: 200 }; },
    );
    assert.equal(viaApi.sent, true);
    assert.equal(JSON.parse(seen.opts.body).from, 'no-reply@scanr.example');
});

function fakeAttemptModel() {
    const docs = new Map();
    return {
        docs,
        findOne: ({ key }) => ({ lean: async () => docs.get(key) || null }),
        findOneAndUpdate: async (filter, update, opts) => {
            const key = filter.key;
            let doc = docs.get(key);
            if (!doc) { doc = { key, count: 0, windowStart: new Date(), expiresAt: new Date() }; docs.set(key, doc); }
            if (update.$set) Object.assign(doc, update.$set);
            if (update.$inc) doc.count += update.$inc.count;
            return { lean: async () => ({ ...doc }) };
        },
        deleteMany: async ({ key }) => { for (const k of key.$in) docs.delete(k); },
    };
}

test('SYS-05: per-account throttle triggers across IPs and clears on success', async () => {
    const Model = fakeAttemptModel();
    const now = Date.now();
    for (let i = 0; i < loginRateLimit.ACCOUNT_MAX; i += 1) {
        await loginRateLimit.recordLoginFailure(Model, { ip: `10.0.0.${i}`, email: 'victim@example.com' }, now);
    }
    const blocked = await loginRateLimit.checkLoginAllowed(Model, { ip: '192.168.1.1', email: 'victim@example.com' }, now);
    assert.deepEqual(blocked, { blocked: true, scope: 'account' });
    const other = await loginRateLimit.checkLoginAllowed(Model, { ip: '192.168.1.1', email: 'other@example.com' }, now);
    assert.equal(other.blocked, false);
    // Window expiry unblocks (delay, not permanent lockout).
    const later = await loginRateLimit.checkLoginAllowed(Model, { ip: '192.168.1.1', email: 'victim@example.com' }, now + loginRateLimit.WINDOW_MS + 1);
    assert.equal(later.blocked, false);
    await loginRateLimit.clearLoginFailures(Model, { ip: '10.0.0.1', email: 'victim@example.com' });
    const cleared = await loginRateLimit.checkLoginAllowed(Model, { ip: '192.168.1.1', email: 'victim@example.com' }, now);
    assert.equal(cleared.blocked, false);
});

test('SYS-05: sessionVersion revokes old sessions including admins; legacy = v0', () => {
    assert.equal(sessionVersionProblem({ role: 'admin', sessionVersion: 3 }, 2).reason, 'session_revoked');
    assert.equal(sessionVersionProblem({ role: 'admin', sessionVersion: 3 }, 3), null);
    assert.equal(sessionVersionProblem({ sessionVersion: 0 }, undefined), null, 'legacy session survives until first change');
    assert.equal(sessionVersionProblem({ sessionVersion: 1 }, undefined).reason, 'session_revoked');
});

test('SYS-05: password change bumps sessionVersion and rotates token', async () => {
    let update = null;
    const User = {
        findById: () => ({ lean: async () => ({ _id: 'u1', email: 'a@b.c', password: 'hash-old', sessionVersion: 2 }) }),
        updateOne: async (filter, u) => { update = u; },
    };
    const bcrypt = {
        compare: async (pw, hash) => (pw === 'OldPass1!x' && hash === 'hash-old'),
        hash: async () => 'hash-new',
    };
    await assert.rejects(
        passwordPolicy.changePasswordForUser({ User, bcrypt, userId: 'u1', currentPassword: 'wrong', newPassword: 'NewPass1!xyz' }),
        /Current password is incorrect/,
    );
    const changed = await passwordPolicy.changePasswordForUser({ User, bcrypt, userId: 'u1', currentPassword: 'OldPass1!x', newPassword: 'NewPass1!xyz' });
    assert.equal(changed.sessionVersion, 3);
    assert.equal(update.$set.sessionVersion, 3);
    assert.ok(update.$set.activeSessionToken);
    assert.equal(update.$set.password, 'hash-new');
});

test('SYS-05: DTO exposes verification/MFA state without secrets; source contracts', () => {
    const dto = publicUserDto({ _id: 'u1', email: 'a@b.c', emailVerificationRequired: true, emailVerifiedAt: null, totpEnabledAt: new Date(), totpSecretEnc: 'v3.secret' });
    assert.equal(dto.emailVerificationRequired, true);
    assert.equal(dto.mfaEnabled, true);
    assert.equal(JSON.stringify(dto).includes('v3.secret'), false);
    const legacy = publicUserDto({ _id: 'u2', email: 'b@b.c' });
    assert.equal(legacy.emailVerified, true, 'legacy users grandfathered');

    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /Use the Security section to change your password/);
    assert.doesNotMatch(server, /User\.findByIdAndUpdate\(req\.appUserId, \{ password: hash \}\)/);
    assert.match(server, /Could not create account\. If you already have an account/);
    assert.doesNotMatch(server, /An account with this email already exists/);
    assert.match(server, /assertStrongPassword\(password, \{ email: cleanEmail \}\)/);
    assert.match(server, /mfaRequired: true/);
    assert.match(server, /forgot-password/);
    assert.match(server, /reset-password/);
});
