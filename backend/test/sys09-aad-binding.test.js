'use strict';
// SYS-09 (Batch 5): AAD binding threaded through secretBox + stores,
// plaintext strict-mode honoured by secretBox, migration script coverage.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

process.env.CREDENTIALS_KEY = process.env.CREDENTIALS_KEY || 'sys09-test-key';
const credentials = require('../utils/credentials');
const secretBox = require('../utils/secretBox');

test('SYS-09: ciphertext transplanted to another user/field cannot decrypt', () => {
    const aadA = credentials.aadFor('user-a', 'binance', 'apiSecret');
    const blob = credentials.encrypt('live-secret', aadA);
    assert.ok(blob.startsWith('v3.'));
    assert.equal(credentials.decrypt(blob, aadA), 'live-secret');
    assert.equal(credentials.decrypt(blob, credentials.aadFor('user-b', 'binance', 'apiSecret')), '');
    assert.equal(credentials.decrypt(blob, credentials.aadFor('user-a', 'binance', 'apiKey')), '');
    assert.equal(credentials.decrypt(blob), '');
});

test('SYS-09: secretBox seal/open are AAD-bound and upgrade legacy blobs on keep', () => {
    const aad = credentials.aadFor('user-a', 'settings', 'ai.kimiApiKey');
    const sealed = secretBox.seal('sk-test', aad);
    assert.equal(secretBox.open(sealed, aad), 'sk-test');
    assert.equal(secretBox.open(sealed, credentials.aadFor('user-b', 'settings', 'ai.kimiApiKey')), '');
    // Legacy unbound v2 kept via sealFieldUpdate upgrades to bound v3.
    const legacy = credentials.encrypt('sk-legacy');
    const kept = secretBox.sealFieldUpdate('', legacy, aad);
    assert.ok(kept.startsWith('v3.'));
    assert.equal(secretBox.open(kept, aad), 'sk-legacy');
    // Legacy plaintext kept via sealFieldUpdate becomes bound ciphertext.
    const keptPlain = secretBox.sealFieldUpdate(undefined, 'plain-secret', aad);
    assert.ok(keptPlain.startsWith('v3.'));
    assert.equal(secretBox.open(keptPlain, aad), 'plain-secret');
});

test('SYS-09: secretBox.open honours CREDENTIALS_STRICT plaintext rejection', () => {
    const prev = process.env.CREDENTIALS_STRICT;
    try {
        delete process.env.CREDENTIALS_STRICT;
        assert.equal(secretBox.open('legacy-plaintext'), 'legacy-plaintext');
        process.env.CREDENTIALS_STRICT = '1';
        assert.equal(secretBox.open('legacy-plaintext'), '', 'plaintext rejected in strict mode via secretBox too');
        const aad = credentials.aadFor('u', 'settings', 'appPin');
        assert.equal(secretBox.open(secretBox.seal('1234', aad), aad), '1234', 'ciphertext unaffected');
    } finally {
        if (prev === undefined) delete process.env.CREDENTIALS_STRICT;
        else process.env.CREDENTIALS_STRICT = prev;
    }
});

test('SYS-09: bybit store update/doc round-trips AAD-bound per env+field', () => {
    const update = credentials.encryptBybitStoreUpdate(
        { activeEnv: 'mainnet', mainnet: { apiKey: 'k1', apiSecret: 's1' } },
        'user-a',
    );
    assert.ok(update.mainnet.apiKey.startsWith('v3.'));
    const doc = credentials.decryptBybitStoreDoc({ userId: 'user-a', ...update });
    assert.equal(doc.mainnet.apiKey, 'k1');
    assert.equal(doc.mainnet.apiSecret, 's1');
    const wrongUser = credentials.decryptBybitStoreDoc({ userId: 'user-b', ...update });
    assert.equal(wrongUser.mainnet.apiKey, '');
});

test('SYS-09: migration script covers payoutDetails, AAD contexts, refuses strict mode', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'migrate-credentials.js'), 'utf8');
    assert.match(src, /Affiliate\.payoutDetails/);
    assert.match(src, /aadFor\(doc\.userId, scope, f\)/);
    assert.match(src, /Refusing to migrate under CREDENTIALS_STRICT/);
    assert.match(src, /needsReencrypt\(current, aad\)/);
});
