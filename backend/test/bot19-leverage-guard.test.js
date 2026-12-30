'use strict';
// BOT-19: setting leverage before an entry must never silently mutate an
// existing position's liquidation price. Mocked Binance only — no live calls.
const test = require('node:test');
const assert = require('node:assert/strict');
const binance = require('../binance');
const botBroker = require('../botBroker');
const strategyBot = require('../strategyBot');

let seq = 0;
function mockBinance(handler) {
    const origSigned = binance.signedRequest;
    const origFilters = binance.getExchangeFilters;
    const calls = [];
    binance.getExchangeFilters = async () => ({ stepSize: 0.001, minQty: 0.001, tickSize: 0.1, minNotional: 5 });
    binance.signedRequest = async (args) => { calls.push(args); return handler(args); };
    return { calls, restore() { binance.signedRequest = origSigned; binance.getExchangeFilters = origFilters; } };
}
const store = () => ({ exchange: 'binance', apiKey: `bot19-${Date.now()}-${seq++}`, apiSecret: 'secret', testnet: false });
const ok = (data) => ({ ok: true, status: 200, data });

test('BOT-19: botBroker setLeverage refuses to change leverage under an open position', async () => {
    const m = mockBinance(({ path }) => {
        if (path === '/fapi/v2/positionRisk') return ok([{ symbol: 'BTCUSDT', positionAmt: '0.5', leverage: '5', marginType: 'cross', positionSide: 'BOTH' }]);
        return ok({});
    });
    try {
        const broker = botBroker.__test.makeBinanceBroker(store());
        await assert.rejects(() => broker.setLeverage('BTCUSDT', 10), /open position.*5x|leverage.*existing/i);
        assert.equal(m.calls.some((c) => c.path === '/fapi/v1/leverage' && c.method === 'POST'), false);
    } finally { m.restore(); }
});

test('BOT-19: same leverage as the open position is a no-op (no POST)', async () => {
    const m = mockBinance(({ path }) => {
        if (path === '/fapi/v2/positionRisk') return ok([{ symbol: 'BTCUSDT', positionAmt: '-0.5', leverage: '5', marginType: 'isolated', positionSide: 'SHORT' }]);
        return ok({});
    });
    try {
        const broker = botBroker.__test.makeBinanceBroker(store());
        const res = await broker.setLeverage('BTCUSDT', 5);
        assert.equal(res.changed, false);
        assert.equal(res.leverage, 5);
        assert.equal(res.marginType, 'isolated');
        assert.equal(m.calls.some((c) => c.path === '/fapi/v1/leverage'), false);
    } finally { m.restore(); }
});

test('BOT-19: flat symbol checks the leverage bracket and rejects above the max', async () => {
    const m = mockBinance(({ path }) => {
        if (path === '/fapi/v2/positionRisk') return ok([{ symbol: 'BTCUSDT', positionAmt: '0', leverage: '5', marginType: 'cross', positionSide: 'BOTH' }]);
        if (path === '/fapi/v1/leverageBracket') return ok([{ symbol: 'BTCUSDT', brackets: [{ bracket: 1, initialLeverage: 20, notionalCap: 50000 }, { bracket: 2, initialLeverage: 10, notionalCap: 250000 }] }]);
        return ok({});
    });
    try {
        const broker = botBroker.__test.makeBinanceBroker(store());
        await assert.rejects(() => broker.setLeverage('BTCUSDT', 50), /bracket|maximum.*20/i);
        assert.equal(m.calls.some((c) => c.path === '/fapi/v1/leverage' && c.method === 'POST'), false);
        const res = await broker.setLeverage('BTCUSDT', 10);
        assert.equal(res.changed, true);
        assert.equal(m.calls.filter((c) => c.path === '/fapi/v1/leverage' && c.method === 'POST').length, 1);
    } finally { m.restore(); }
});

test('BOT-19: concurrent setLeverage calls for one symbol serialize', async () => {
    let active = 0; let maxActive = 0;
    const m = mockBinance(async ({ path }) => {
        if (path === '/fapi/v2/positionRisk') {
            active += 1; maxActive = Math.max(maxActive, active);
            await new Promise((r) => setTimeout(r, 25));
            active -= 1;
            return ok([{ symbol: 'BTCUSDT', positionAmt: '0', leverage: '5', marginType: 'cross' }]);
        }
        if (path === '/fapi/v1/leverageBracket') return ok([{ symbol: 'BTCUSDT', brackets: [{ initialLeverage: 50, notionalCap: 1000000 }] }]);
        return ok({ leverage: 10 });
    });
    try {
        const broker = botBroker.__test.makeBinanceBroker(store());
        await Promise.all([broker.setLeverage('BTCUSDT', 10), broker.setLeverage('BTCUSDT', 10)]);
        assert.equal(maxActive, 1);
    } finally { m.restore(); }
});

test('BOT-19: strategy entry with different leverage than an open position is blocked, no order sent', async () => {
    const m = mockBinance(({ path }) => {
        if (path === '/fapi/v2/account') return ok({ availableBalance: '5000', totalWalletBalance: '5000' });
        if (path === '/fapi/v1/positionSide/dual') return ok({ dualSidePosition: false });
        if (path === '/fapi/v2/positionRisk') return ok([{ symbol: 'BTCUSDT', positionAmt: '0.5', leverage: '5', marginType: 'cross', positionSide: 'BOTH' }]);
        if (path === '/fapi/v1/leverageBracket') return ok([{ symbol: 'BTCUSDT', brackets: [{ initialLeverage: 50, notionalCap: 1000000 }] }]);
        return ok({});
    });
    try {
        const actions = [{ type: 'ENTER_POSITION', params: { direction: 'long', sizeType: 'fixed_usdt', sizeValue: 100, leverage: 10, stopMode: 'percent', slPct: 1, tpMode: 'rr', tpRr: 2 } }];
        await assert.rejects(
            () => strategyBot.__test.placeBinanceOrder('u-bot19', 'BTCUSDT', 'Buy', 100, 1, actions, store()),
            /open position|existing/i,
        );
        assert.equal(m.calls.some((c) => c.path === '/fapi/v1/leverage' && c.method === 'POST'), false);
        assert.equal(m.calls.some((c) => c.path === '/fapi/v1/order' && c.method === 'POST'), false);
    } finally { m.restore(); }
});
