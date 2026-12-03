'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

process.env.CREDENTIALS_KEY = 'scanr-test-credentials-key';
const binance = require('../binance');
const credentials = require('../utils/credentials');

test('Binance API keys are masked and encrypted at rest', () => {
    assert.equal(binance.maskApiKey('ABCDEFGHIJKLMNOPQRSTUVWXYZ123456'), 'ABCD••••3456');
    assert.equal(binance.maskApiKey('short'), '••••');
    assert.equal(binance.maskApiKey(''), '');

    const plaintext = 'my-secret-api-key-value';
    const encrypted = credentials.encrypt(plaintext);
    assert.notEqual(encrypted, plaintext);
    assert.ok(encrypted.startsWith('v1.'));
    assert.equal(credentials.decrypt(encrypted), plaintext);

    // Legacy/plaintext values remain readable.
    assert.equal(credentials.decrypt(plaintext), plaintext);
    assert.equal(credentials.decrypt(''), '');
});

test('Binance test connection signs a futures account request', async () => {
    const originalFetch = global.fetch;
    let captured = null;
    global.fetch = async (url, options) => {
        captured = { url, options };
        return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ canTrade: true, totalWalletBalance: '123.45' }),
        };
    };

    try {
        const result = await binance.testBinanceCredentials({
            apiKey: 'A'.repeat(24),
            apiSecret: 'B'.repeat(24),
            testnet: true,
            scope: 'futures',
        });

        assert.equal(result.ok, true);
        assert.equal(result.futures.ok, true);
        assert.equal(result.futures.canTrade, true);
        assert.equal(result.futures.balance, 123.45);

        assert.ok(captured.url.startsWith('https://testnet.binancefuture.com/fapi/v2/account?'));
        assert.match(captured.url, /timestamp=\d+/);
        assert.match(captured.url, /recvWindow=5000/);
        assert.match(captured.url, /signature=[a-f0-9]{64}/);
        assert.equal(captured.options.headers['X-MBX-APIKEY'], 'A'.repeat(24));
    } finally {
        global.fetch = originalFetch;
    }
});

test('Binance permission errors map to a useful message', async () => {
    const originalFetch = global.fetch;
    global.fetch = async () => ({
        ok: false,
        status: 401,
        text: async () => JSON.stringify({ code: -2015, msg: 'Invalid API-key, IP, or permissions for action.' }),
    });

    try {
        const result = await binance.testBinanceCredentials({
            apiKey: 'A'.repeat(24),
            apiSecret: 'B'.repeat(24),
            scope: 'futures',
        });
        assert.equal(result.ok, false);
        assert.match(result.futures.error, /Invalid API key, IP, or permissions/i);
    } finally {
        global.fetch = originalFetch;
    }
});

test('Spot + Futures scope tests both Binance accounts', async () => {
    const originalFetch = global.fetch;
    const calls = [];
    global.fetch = async (url) => {
        calls.push(url);
        const spot = url.includes('/api/v3/account');
        return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify(spot
                ? { canTrade: true, balances: [] }
                : { canTrade: true, totalWalletBalance: '50', assets: [] }),
        };
    };

    try {
        const result = await binance.testBinanceCredentials({
            apiKey: 'A'.repeat(24),
            apiSecret: 'B'.repeat(24),
            scope: 'spot_futures',
            testnet: false,
        });
        assert.equal(result.ok, true);
        assert.equal(result.spot.ok, true);
        assert.equal(result.futures.ok, true);
        assert.equal(calls.length, 2);
        assert.ok(calls[0].startsWith('https://api.binance.com/api/v3/account?'));
        assert.ok(calls[1].startsWith('https://fapi.binance.com/fapi/v2/account?'));
    } finally {
        global.fetch = originalFetch;
    }
});
