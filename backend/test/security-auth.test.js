'use strict';

// SYS-07 fail-closed single-session guard + /api/auth/me allow-list DTO, plus SYS-01 appPin masking.
process.env.CREDENTIALS_KEY = 'scanr-audit-auth-test-key';
const test = require('node:test');
const assert = require('node:assert/strict');
const { sessionTokenProblem, publicUserDto } = require('../utils/authGuard');
const secretBox = require('../utils/secretBox');

test('SYS-07: single-session check is fail-closed — missing token on either side forces re-login; mismatch ends the older session', () => {
    const user = { _id: 'u1', role: 'user', activeSessionToken: 'tok-current' };
    assert.equal(sessionTokenProblem(null, 'tok-current').reason, 'user_not_found');
    // Valid session.
    assert.equal(sessionTokenProblem(user, 'tok-current'), null);
    // Tokenless/legacy session (session token missing) is rejected, not waved through.
    assert.deepEqual(sessionTokenProblem(user, undefined), { status: 401, reason: 'reauth_required' });
    assert.deepEqual(sessionTokenProblem(user, ''), { status: 401, reason: 'reauth_required' });
    // User has no active session token stored → re-login required.
    assert.deepEqual(sessionTokenProblem({ _id: 'u1', role: 'user', activeSessionToken: null }, 'tok-current'), { status: 401, reason: 'reauth_required' });
    // Another device replaced the session.
    assert.deepEqual(sessionTokenProblem(user, 'tok-old'), { status: 401, reason: 'session_replaced' });
    // Admin bypass is explicit only for admins.
    assert.equal(sessionTokenProblem({ _id: 'a1', role: 'admin', activeSessionToken: null }, undefined), null);
    assert.equal(sessionTokenProblem({ _id: 'u1', role: 'user', activeSessionToken: null }, undefined).reason, 'reauth_required');
});

test('SYS-07: /api/auth/me DTO returns only allow-listed profile fields — never password, session token, license key, IPs, fingerprints or login history', () => {
    const user = {
        _id: '64b7f0a1c2d3e4f5a6b7c8d9', firstName: 'Saad', lastName: 'Baig', email: 'saad@example.com', phone: '+920000000000',
        role: 'user', licenseStatus: 'active', licenseActivatedAt: new Date('2026-01-01'), licenseExpiresAt: new Date('2027-01-01'),
        licenseKey: 'SCANR-LIFETIME-SECRET-KEY', password: '$2b$10$hashhashhash', activeSessionToken: 'tok-current', activeSessionAt: new Date(),
        deviceFingerprint: 'fp-secret-123', lastIp: '203.0.113.7', loginHistory: [{ ip: '203.0.113.7', userAgent: 'UA', timestamp: new Date() }],
        blockedAttempts: [{ ip: '198.51.100.9' }], referredBy: 'referrer-id', suspiciousActivity: false,
        onboarding: { required: false, completed: true, source: 'YouTube' }, createdAt: new Date('2025-12-01'),
    };
    const settings = { firstName: 'Saad S', lastName: '', displayName: 'Saad', profilePicture: '/uploads/x.png', activeMode: 'forex' };
    const dto = publicUserDto(user, settings);
    const flat = JSON.stringify(dto);
    for (const secret of ['SCANR-LIFETIME-SECRET-KEY', '$2b$10$hashhashhash', 'tok-current', 'fp-secret-123', '203.0.113.7', '198.51.100.9', 'UA', 'referrer-id']) {
        assert.ok(!flat.includes(secret), `private field leaked in /me DTO: ${secret}`);
    }
    for (const key of ['password', 'activeSessionToken', 'activeSessionAt', 'licenseKey', 'loginHistory', 'blockedAttempts', 'lastIp', 'deviceFingerprint', 'referredBy']) {
        assert.equal(Object.prototype.hasOwnProperty.call(dto, key), false, `${key} must not be present`);
    }
    // Fields the UI actually needs are present and merged from Settings.
    assert.equal(dto._id, user._id);
    assert.equal(dto.firstName, 'Saad S');
    assert.equal(dto.lastName, 'Baig');
    assert.equal(dto.email, 'saad@example.com');
    assert.equal(dto.displayName, 'Saad');
    assert.equal(dto.profilePicture, '/uploads/x.png');
    assert.equal(dto.activeMode, 'forex');
    assert.equal(dto.role, 'user');
    assert.equal(dto.licenseStatus, 'active');
    assert.equal(dto.onboarding.source, 'YouTube');
    assert.equal(publicUserDto(null), null);
});

test('SYS-01: appPin is masked in public settings; sealed on write; masked/blank save keeps the existing PIN', () => {
    const stored = secretBox.seal('4829');
    assert.ok(stored.startsWith('v1.'));
    assert.equal(secretBox.open(stored), '4829');
    const pub = secretBox.publicSettings({ appPin: stored, appPassword: 'legacy-password-value', firstName: 'Saad' });
    assert.equal(pub.appPin, '••••••••');
    assert.equal(pub.hasAppPin, true);
    assert.equal(pub.hasAppPassword, true);
    assert.ok(!JSON.stringify(pub).includes('4829'));
    assert.ok(!JSON.stringify(pub).includes('legacy-password-value'));
    assert.equal(pub.firstName, 'Saad');
    // Writing the masked placeholder or blank must keep (and re-seal) the current PIN.
    const kept = secretBox.sealFieldUpdate(pub.appPin, stored);
    assert.equal(secretBox.open(kept), '4829');
    assert.equal(secretBox.open(secretBox.sealFieldUpdate('', stored)), '4829');
    const changed = secretBox.sealFieldUpdate('9137', stored);
    assert.equal(secretBox.open(changed), '9137');
    assert.notEqual(changed, stored);
});
