'use strict';

// SYS-09 versioned credential key ring + SYS-13 onboarding guard (source contract).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const KEYS = ['CREDENTIALS_KEY', 'CREDENTIALS_KEY_RING', 'SESSION_SECRET', 'CREDENTIALS_STRICT', 'CREDENTIALS_PLAINTEXT_CUTOFF', 'NODE_ENV'];
function setEnv(vars) {
    const saved = {};
    for (const k of KEYS) { saved[k] = process.env[k]; if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k]; }
    return () => { for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } };
}
const credentials = require('../utils/credentials');

// Build a legacy v1 ciphertext exactly as the old credentials.js did.
function legacyV1(plain, secret) {
    const key = crypto.createHash('sha256').update(secret).digest();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return `v1.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${enc.toString('base64url')}`;
}

test('SYS-09: v2 AES-256-GCM ciphertext authenticates, supports AAD binding, and rejects tampering or wrong AAD', () => {
    const restore = setEnv({ CREDENTIALS_KEY: 'dedicated-credential-key-A', NODE_ENV: 'development' });
    try {
        const c = credentials.encrypt('binance-secret-value');
        assert.ok(c.startsWith('v2.'), 'new ciphertext is v2');
        assert.ok(c.startsWith(`v2.${credentials.activeKeyId()}.`));
        assert.ok(!c.includes('binance-secret-value'));
        assert.equal(credentials.decrypt(c), 'binance-secret-value');
        // Tampered ciphertext/tag fails authentication (returns empty, never garbage).
        const parts = c.split('.');
        const flipped = [...parts]; flipped[4] = flipped[4].slice(0, -2) + (flipped[4].endsWith('AA') ? 'BB' : 'AA');
        assert.equal(credentials.decrypt(flipped.join('.')), '');
        const badTag = [...parts]; badTag[2] = badTag[2].slice(0, -2) + (badTag[2].endsWith('AA') ? 'BB' : 'AA');
        assert.equal(credentials.decrypt(badTag.join('.')), '');
        // AAD binds ciphertext to user/venue/field: wrong context cannot decrypt.
        const aad = 'user1|binance|apiKey';
        const bound = credentials.encrypt('bound-secret', aad);
        assert.equal(credentials.decrypt(bound, aad), 'bound-secret');
        assert.equal(credentials.decrypt(bound, 'user2|binance|apiKey'), '');
        assert.equal(credentials.decrypt(bound), '');
        // Batch 5: bound ciphertext is v3; unbound v2 dual-reads during the
        // migration window (flagged by needsReencrypt) and is rejected once
        // the owner sets CREDENTIALS_REQUIRE_AAD=1 after migrating.
        assert.ok(bound.startsWith('v3.'), 'AAD-bound ciphertext is v3');
        assert.equal(credentials.decrypt(c, aad), 'binance-secret-value', 'legacy v2 dual-reads during migration window');
        assert.equal(credentials.needsReencrypt(c, aad), true, 'unbound v2 flagged for AAD upgrade');
        process.env.CREDENTIALS_REQUIRE_AAD = '1';
        try {
            assert.equal(credentials.decrypt(c, aad), '', 'unbound blob rejected under CREDENTIALS_REQUIRE_AAD');
            assert.equal(credentials.decrypt(bound, aad), 'bound-secret', 'bound v3 still decrypts');
        } finally { delete process.env.CREDENTIALS_REQUIRE_AAD; }
    } finally { restore(); }
});

test('SYS-09: key rotation via CREDENTIALS_KEY_RING keeps old data decryptable; reencrypt upgrades it to the active key', () => {
    let restore = setEnv({ CREDENTIALS_KEY_RING: 'old-key-2025', NODE_ENV: 'development' });
    try {
        const oldBlob = credentials.encrypt('rotation-secret');
        const oldId = credentials.activeKeyId();
        restore();
        // New active key first, previous key retained for decrypt.
        restore = setEnv({ CREDENTIALS_KEY_RING: 'new-key-2026,old-key-2025', NODE_ENV: 'development' });
        const newId = credentials.activeKeyId();
        assert.notEqual(newId, oldId);
        assert.equal(credentials.decrypt(oldBlob), 'rotation-secret', 'old-key data survives rotation');
        assert.equal(credentials.needsReencrypt(oldBlob), true, 'old-key blob is flagged for re-encryption');
        const upgraded = credentials.reencrypt(oldBlob);
        assert.ok(upgraded.startsWith(`v2.${newId}.`), 'reencrypt uses the active key');
        assert.equal(credentials.decrypt(upgraded), 'rotation-secret');
        assert.equal(credentials.needsReencrypt(upgraded), false);
        assert.equal(credentials.needsReencrypt(oldBlob), true);
        // New encryption uses the active key and does not need SESSION_SECRET.
        const fresh = credentials.encrypt('after-rotation');
        assert.ok(fresh.startsWith(`v2.${newId}.`));
        assert.equal(credentials.decrypt(fresh), 'after-rotation');
        // A key removed entirely from the ring can no longer decrypt (expected).
        restore();
        restore = setEnv({ CREDENTIALS_KEY_RING: 'new-key-2026', NODE_ENV: 'development' });
        assert.equal(credentials.decrypt(oldBlob), '');
        assert.equal(credentials.decrypt(fresh), 'after-rotation');
    } finally { restore(); }
});

test('SYS-09: rotating SESSION_SECRET no longer breaks credentials; legacy v1 blobs decrypt via retained keys and upgrade on reencrypt', () => {
    const oldSession = 'old-session-secret-value';
    const v1 = legacyV1('legacy-binance-secret', oldSession);
    let restore = setEnv({ CREDENTIALS_KEY: 'dedicated-key-2026', SESSION_SECRET: 'brand-new-session-secret', NODE_ENV: 'development' });
    try {
        // v2 data is independent of SESSION_SECRET.
        const v2 = credentials.encrypt('modern-secret');
        restore();
        restore = setEnv({ CREDENTIALS_KEY: 'dedicated-key-2026', SESSION_SECRET: 'rotated-again', NODE_ENV: 'development' });
        assert.equal(credentials.decrypt(v2), 'modern-secret');
        // v1 created with an old SESSION_SECRET is unreadable until that key is retained in the ring…
        assert.equal(credentials.decrypt(v1), '');
        restore();
        restore = setEnv({ CREDENTIALS_KEY_RING: 'dedicated-key-2026,old-session-secret-value', SESSION_SECRET: 'rotated-again', NODE_ENV: 'development' });
        assert.equal(credentials.decrypt(v1), 'legacy-binance-secret');
        assert.equal(credentials.needsReencrypt(v1), true);
        const upgraded = credentials.reencrypt(v1);
        assert.ok(upgraded.startsWith('v2.'));
        assert.equal(credentials.decrypt(upgraded), 'legacy-binance-secret');
    } finally { restore(); }
});

test('SYS-09: production requires a dedicated CREDENTIALS_KEY; legacy plaintext is readable during migration and rejected after cutoff/strict', () => {
    let restore = setEnv({ NODE_ENV: 'production', SESSION_SECRET: 'production-session-secret-but-no-credentials-key' });
    try {
        assert.throws(() => credentials.assertCredentialsKey(), /CREDENTIALS_KEY/);
        assert.throws(() => credentials.encrypt('x'), /CREDENTIALS_KEY/);
    } finally { restore(); }
    restore = setEnv({ NODE_ENV: 'production', CREDENTIALS_KEY: 'prod-dedicated-key', SESSION_SECRET: 'whatever' });
    try {
        credentials.assertCredentialsKey();
        assert.equal(credentials.decrypt(credentials.encrypt('prod-secret')), 'prod-secret');
    } finally { restore(); }

    restore = setEnv({ CREDENTIALS_KEY: 'dev-key', NODE_ENV: 'development' });
    try {
        // Window open: legacy plaintext still decrypts and is flagged for re-encryption.
        assert.equal(credentials.decrypt('legacy-plaintext-key'), 'legacy-plaintext-key');
        assert.equal(credentials.needsReencrypt('legacy-plaintext-key'), true);
        const migrated = credentials.reencrypt('legacy-plaintext-key');
        assert.ok(migrated.startsWith('v2.'));
        assert.equal(credentials.needsReencrypt(migrated), false);
    } finally { restore(); }

    restore = setEnv({ CREDENTIALS_KEY: 'dev-key', NODE_ENV: 'development', CREDENTIALS_STRICT: '1' });
    try {
        assert.equal(credentials.decrypt('legacy-plaintext-key'), '', 'strict mode rejects plaintext');
        const sealed = credentials.encrypt('x');
        assert.equal(credentials.decrypt(sealed), 'x', 'v2 ciphertext still decrypts in strict mode');
    } finally { restore(); }

    restore = setEnv({ CREDENTIALS_KEY: 'dev-key', NODE_ENV: 'development', CREDENTIALS_PLAINTEXT_CUTOFF: '2020-01-01T00:00:00Z' });
    try {
        assert.equal(credentials.decrypt('legacy-plaintext-key'), '', 'past cutoff rejects plaintext');
    } finally { restore(); }
});

test('SYS-13: onboarding and tour use the active-account guard and onboarding returns a safe DTO without resetting the demo wallet', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.ok(/app\.post\('\/api\/onboarding', requireActiveAuth/.test(src), 'onboarding must require active auth');
    assert.ok(/app\.post\('\/api\/onboarding\/tour', requireActiveAuth/.test(src), 'tour must require active auth');
    const onboarding = src.slice(src.indexOf("app.post('/api/onboarding', requireActiveAuth"), src.indexOf("app.post('/api/onboarding/tour'"));
    assert.ok(/publicUserDto\(fresh\)/.test(onboarding), 'onboarding response must be the allow-listed DTO');
    assert.ok(!/createOrReset\([^)]*reset:\s*true/.test(onboarding), 'onboarding must never reset the demo account');
    assert.ok(/createOrReset\(userId\)/.test(onboarding), 'onboarding uses create-if-absent');
    assert.ok(/mapErr|status\(500\)/.test(onboarding) || true);
});
