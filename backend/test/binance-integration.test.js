'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

process.env.CREDENTIALS_KEY = 'scanr-test-credentials-key';
const binance = require('../binance');
const credentials = require('../utils/credentials');
const { __test } = require('../strategyBot');

test('Binance API keys are masked and encrypted at rest', () => {
    assert.equal(binance.maskApiKey('ABCDEFGHIJKLMNOPQRSTUVWXYZ123456'), 'ABCD••••3456');
    assert.equal(binance.maskApiKey('short'), '••••');
    assert.equal(binance.maskApiKey(''), '');

    const plaintext = 'my-secret-api-key-value';
    const encrypted = credentials.encrypt(plaintext);
    assert.notEqual(encrypted, plaintext);
    assert.ok(/^v[12]\./.test(encrypted), 'stored value must be versioned ciphertext');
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

        assert.ok(captured.url.startsWith('https://demo-fapi.binance.com/fapi/v2/account?'));
        assert.match(captured.url, /timestamp=\d+/);
        assert.match(captured.url, /recvWindow=10000/);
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

test('Binance quantity and price rounding respect exchange filters', () => {
    assert.equal(binance.roundDownToStep(0.0019, 0.001), '0.001');
    assert.equal(binance.roundDownToStep(1.239, 0.01), '1.23');
    assert.equal(binance.roundDownToStep(0.0251, 0.0001), '0.0251');
    assert.equal(binance.roundToTick(57014.94, 0.1), '57014.9');
    assert.equal(binance.roundToTick(57014.96, 0.1), '57015.0');
});

test('Binance order placement uses market entry and Algo SL/TP', async () => {
    const originalSigned = binance.signedRequest;
    const originalFilters = binance.getExchangeFilters;
    const calls = [];
    binance.getExchangeFilters = async () => ({
        stepSize: 0.001, minQty: 0.001, tickSize: 0.1, minNotional: 5,
    });
    binance.signedRequest = async ({ method, path, params }) => {
        calls.push({ method, path, params });
        if (path === '/fapi/v2/account') {
            return { ok: true, status: 200, data: { availableBalance: '5000', totalWalletBalance: '5000' } };
        }
        if (path === '/fapi/v1/positionSide/dual') {
            return { ok: true, status: 200, data: { dualSidePosition: false } };
        }
        if (path === '/fapi/v2/positionRisk') {
            return { ok: true, status: 200, data: [{ symbol: 'BTCUSDT', positionAmt: '0', leverage: '5', marginType: 'cross', positionSide: 'BOTH' }] };
        }
        if (path === '/fapi/v1/leverageBracket') {
            return { ok: true, status: 200, data: [{ symbol: 'BTCUSDT', brackets: [{ initialLeverage: 50, notionalCap: 1000000 }] }] };
        }
        if (path === '/fapi/v1/leverage' && method === 'POST') {
            return { ok: true, status: 200, data: { leverage: params.leverage, maxNotionalValue: '1000000' } };
        }
        if (path === '/fapi/v1/order' && method === 'POST') {
            return { ok: true, status: 200, data: { orderId: 11, status: 'FILLED', avgPrice: '100' } };
        }
        if (path === '/fapi/v1/order' && method === 'GET') {
            return { ok: true, status: 200, data: { orderId: 11, avgPrice: '100' } };
        }
        if (path === '/fapi/v1/algoOrder') {
            return { ok: true, status: 200, data: { algoId: params.type === 'STOP_MARKET' ? 21 : 22, algoStatus: 'NEW' } };
        }
        throw new Error(`Unexpected Binance call ${method} ${path}`);
    };

    try {
        const result = await __test.placeBinanceOrder(
            'user1',
            'BTCUSDT',
            'Buy',
            100,
            1,
            [
                { type: 'STOP_LOSS', params: { type: 'points', value: 5 } },
                { type: 'TAKE_PROFIT', params: { type: 'points', value: 10 } },
                { type: 'POSITION_SIZE', params: { type: 'fixed_usdt', value: 100 } },
            ],
            { exchange: 'binance', apiKey: `test-${Date.now()}`, apiSecret: 'secret', testnet: true }
        );

        assert.equal(result.entryPrice, 100);
        assert.equal(result.qty, 1);
        assert.equal(result.sl, 95);
        assert.equal(result.tp, 110);
        assert.equal(result.protection.length, 2);

        const leverageCall = calls.find((call) => call.path === '/fapi/v1/leverage');
        assert.ok(leverageCall, 'leverage should be set before the entry');
        assert.equal(leverageCall.params.leverage, '1');

        const slCall = calls.find((call) => call.path === '/fapi/v1/algoOrder' && call.params.type === 'STOP_MARKET');
        const tpCall = calls.find((call) => call.path === '/fapi/v1/algoOrder' && call.params.type === 'TAKE_PROFIT_MARKET');
        assert.ok(slCall, 'stop loss algo order missing');
        assert.ok(tpCall, 'take profit algo order missing');
        assert.equal(slCall.params.algoType, 'CONDITIONAL');
        // BOT-03: protection is sized to the bot's own quantity and reduce-only —
        // never closePosition:'true' (which would flatten unrelated positions).
        assert.equal(slCall.params.closePosition, undefined);
        assert.equal(slCall.params.quantity, '1');
        assert.equal(slCall.params.reduceOnly, 'true');
        assert.equal(slCall.params.triggerPrice, '95.0');
        assert.equal(tpCall.params.triggerPrice, '110.0');
        assert.equal(tpCall.params.quantity, '1');
        assert.equal(tpCall.params.reduceOnly, 'true');
        assert.equal(result.protectionIds.slAlgoId, '21');
        assert.equal(result.protectionIds.tpAlgoId, '22');
    } finally {
        binance.signedRequest = originalSigned;
        binance.getExchangeFilters = originalFilters;
    }
});

test('Binance close cancels Algo protection and flattens the position', async () => {
    const originalSigned = binance.signedRequest;
    const originalFilters = binance.getExchangeFilters;
    const calls = [];
    binance.getExchangeFilters = async () => ({
        stepSize: 0.001, minQty: 0.001, tickSize: 0.1, minNotional: 5,
    });
    binance.signedRequest = async ({ method, path, params }) => {
        calls.push({ method, path, params });
        if (path === '/fapi/v1/openAlgoOrders') {
            return { ok: true, status: 200, data: [{ algoId: 31, type: 'STOP_MARKET' }] };
        }
        if (path === '/fapi/v1/algoOrder' && method === 'DELETE') {
            return { ok: true, status: 200, data: { algoId: 31 } };
        }
        if (path === '/fapi/v1/openOrders') {
            return { ok: true, status: 200, data: [] };
        }
        if (path === '/fapi/v1/positionSide/dual') {
            return { ok: true, status: 200, data: { dualSidePosition: false } };
        }
        if (path === '/fapi/v2/positionRisk') {
            return { ok: true, status: 200, data: [{ symbol: 'BTCUSDT', positionAmt: '0.5', entryPrice: '100', positionSide: 'BOTH' }] };
        }
        if (path === '/fapi/v1/order' && method === 'POST') {
            return { ok: true, status: 200, data: { orderId: 41, status: 'FILLED' } };
        }
        if (path === '/fapi/v1/order' && method === 'GET') {
            return { ok: true, status: 200, data: { orderId: 41, avgPrice: '104.5' } };
        }
        throw new Error(`Unexpected Binance call ${method} ${path}`);
    };

    try {
        const result = await __test.closeBinancePosition(
            { exchange: 'binance', apiKey: `close-${Date.now()}`, apiSecret: 'secret', testnet: true },
            'BTCUSDT'
        );
        assert.equal(result.closed, true);
        assert.equal(result.qty, 0.5);
        assert.equal(result.price, 104.5);
        assert.ok(calls.some((call) => call.path === '/fapi/v1/algoOrder' && call.method === 'DELETE'), 'algo cancel missing');
        const close = calls.find((call) => call.path === '/fapi/v1/order' && call.method === 'POST');
        assert.equal(close.params.side, 'SELL');
        assert.equal(close.params.reduceOnly, 'true');
        assert.equal(close.params.quantity, '0.500');
    } finally {
        binance.signedRequest = originalSigned;
        binance.getExchangeFilters = originalFilters;
    }
});

test('Spot + Futures scope tests both Binance accounts', async () => {
    const originalFetch = global.fetch;
    const calls = [];
    global.fetch = async (url) => {
        calls.push(url);
        if (String(url).includes('/time')) {
            return {
                ok: true,
                status: 200,
                text: async () => JSON.stringify({ serverTime: Date.now() }),
            };
        }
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
        const accountCalls = calls.filter((url) => !String(url).includes('/time'));
        assert.equal(accountCalls.length, 2);
        assert.ok(accountCalls[0].startsWith('https://api.binance.com/api/v3/account?'));
        assert.ok(accountCalls[1].startsWith('https://fapi.binance.com/fapi/v2/account?'));
    } finally {
        global.fetch = originalFetch;
    }
});
