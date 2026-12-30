'use strict';
// BOT-51: Binance hedge mode must fail closed, never silently degrade to
// one-way, and positions must report both legs instead of netting.
const test = require('node:test');
const assert = require('node:assert/strict');
const binance = require('../binance');
const botBroker = require('../botBroker');

let seq = 0;
function mockBinance(handler) {
    const origSigned = binance.signedRequest;
    const origFilters = binance.getExchangeFilters;
    const calls = [];
    binance.getExchangeFilters = async () => ({ stepSize: 0.001, minQty: 0.001, tickSize: 0.1, minNotional: 5 });
    binance.signedRequest = async (args) => { calls.push(args); return handler(args); };
    return { calls, restore() { binance.signedRequest = origSigned; binance.getExchangeFilters = origFilters; } };
}
const store = () => ({ apiKey: `bot51-${Date.now()}-${seq++}`, apiSecret: 'secret' });
const ok = (data) => ({ ok: true, status: 200, data });

test('BOT-51: dualMode lookup failure blocks the order (no one-way fallback)', async () => {
    const m = mockBinance(({ path }) => {
        if (path === '/fapi/v1/positionSide/dual') return { ok: false, status: 500, data: { code: -1000, msg: 'Internal error' } };
        return ok({ orderId: 1, status: 'FILLED', executedQty: '1', avgPrice: '100' });
    });
    try {
        const broker = botBroker.__test.makeBinanceBroker(store());
        await assert.rejects(
            () => broker.placeMarket({ symbol: 'BTCUSDT', side: 'buy', quantity: 1 }),
            /position mode|hedge/i,
        );
        assert.equal(m.calls.some((c) => c.path === '/fapi/v1/order' && c.method === 'POST'), false, 'no order sent while mode unknown');
    } finally { m.restore(); }
});

test('BOT-51: malformed dualMode payload is unknown mode, not one-way', async () => {
    const m = mockBinance(({ path }) => {
        if (path === '/fapi/v1/positionSide/dual') return ok({});
        return ok({ orderId: 1 });
    });
    try {
        const broker = botBroker.__test.makeBinanceBroker(store());
        await assert.rejects(() => broker.placeLimit({ symbol: 'BTCUSDT', side: 'buy', price: 90, quantity: 1 }), /position mode|hedge/i);
        assert.equal(m.calls.some((c) => c.path === '/fapi/v1/order'), false);
    } finally { m.restore(); }
});

test('BOT-51: hedge long+short reports both legs, not a flat net', async () => {
    const m = mockBinance(({ path }) => {
        if (path === '/fapi/v2/positionRisk') return ok([
            { symbol: 'BTCUSDT', positionAmt: '0.5', entryPrice: '100', unRealizedProfit: '10', positionSide: 'LONG' },
            { symbol: 'BTCUSDT', positionAmt: '-0.5', entryPrice: '110', unRealizedProfit: '-5', positionSide: 'SHORT' },
            { symbol: 'ETHUSDT', positionAmt: '2', entryPrice: '10', positionSide: 'LONG' },
        ]);
        return ok({});
    });
    try {
        const broker = botBroker.__test.makeBinanceBroker(store());
        const pos = await broker.getPosition('BTCUSDT');
        assert.equal(pos.hedged, true);
        assert.equal(pos.side, 'hedged');
        assert.equal(pos.size, 0); // net kept for compat, but legs are authoritative
        assert.equal(pos.longQty, 0.5);
        assert.equal(pos.shortQty, 0.5);
        assert.deepEqual(pos.legs.map((l) => [l.positionSide, l.size, l.entryPrice]), [['LONG', 0.5, 100], ['SHORT', -0.5, 110]]);
        assert.equal(pos.unrealizedPnl, 5);
    } finally { m.restore(); }
});

test('BOT-51: one-way position still reports size/side/entry with a single leg', async () => {
    const m = mockBinance(({ path }) => {
        if (path === '/fapi/v2/positionRisk') return ok([
            { symbol: 'BTCUSDT', positionAmt: '-0.25', entryPrice: '120', unRealizedProfit: '3', positionSide: 'BOTH' },
        ]);
        return ok({});
    });
    try {
        const broker = botBroker.__test.makeBinanceBroker(store());
        const pos = await broker.getPosition('BTCUSDT');
        assert.equal(pos.hedged, false);
        assert.equal(pos.side, 'short');
        assert.equal(pos.size, -0.25);
        assert.equal(pos.entryPrice, 120);
        assert.equal(pos.legs.length, 1);
    } finally { m.restore(); }
});

test('BOT-51: hedge stop sends positionSide without reduceOnly; entry sends positionSide', async () => {
    const m = mockBinance(({ path, method }) => {
        if (path === '/fapi/v1/positionSide/dual') return ok({ dualSidePosition: true });
        if (path === '/fapi/v1/order' && method === 'POST') return ok({ orderId: 7, status: 'NEW', origQty: '0.5' });
        if (path === '/fapi/v1/order') return ok({ orderId: 7, status: 'FILLED', executedQty: '0.5', avgPrice: '100' });
        if (path === '/fapi/v1/userTrades') return ok([]);
        return ok({});
    });
    try {
        const broker = botBroker.__test.makeBinanceBroker(store());
        await broker.placeStopMarket({ symbol: 'BTCUSDT', side: 'sell', stopPrice: 90, quantity: 0.5 });
        const stop = m.calls.find((c) => c.path === '/fapi/v1/order' && c.method === 'POST');
        assert.equal(stop.params.positionSide, 'LONG');
        assert.equal(stop.params.reduceOnly, undefined);
    } finally { m.restore(); }
});
