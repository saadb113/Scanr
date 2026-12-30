'use strict';
// BOT-68: Binance getOpenOrders must surface algo/conditional orders too, so
// engines reconciling open orders can see their own SL/TP protection.
const test = require('node:test');
const assert = require('node:assert/strict');
const binance = require('../binance');
const botBroker = require('../botBroker');

let seq = 0;
function mockBinance(handler) {
    const origSigned = binance.signedRequest;
    const calls = [];
    binance.signedRequest = async (args) => { calls.push(args); return handler(args); };
    return { calls, restore() { binance.signedRequest = origSigned; } };
}
const store = () => ({ apiKey: `bot68-${Date.now()}-${seq++}`, apiSecret: 'secret' });
const ok = (data) => ({ ok: true, status: 200, data });

test('BOT-68: getOpenOrders merges regular and algo orders with type tagging', async () => {
    const m = mockBinance(({ path }) => {
        if (path === '/fapi/v1/openOrders') return ok([
            { orderId: 1, symbol: 'BTCUSDT', side: 'BUY', price: '90', origQty: '1', executedQty: '0', type: 'LIMIT', status: 'NEW', clientOrderId: 'a' },
            { orderId: 2, symbol: 'BTCUSDT', side: 'SELL', price: '0', stopPrice: '80', origQty: '1', executedQty: '0', type: 'STOP_MARKET', status: 'NEW', clientOrderId: 'b' },
        ]);
        if (path === '/fapi/v1/openAlgoOrders') return ok([
            { algoId: 99, clientAlgoId: 'sl-1', symbol: 'BTCUSDT', side: 'SELL', orderType: 'STOP_MARKET', quantity: '1', triggerPrice: '85', algoStatus: 'NEW' },
            { algoId: 2, clientAlgoId: 'dup', symbol: 'BTCUSDT', side: 'SELL', orderType: 'STOP_MARKET', quantity: '1', triggerPrice: '80', algoStatus: 'NEW' },
        ]);
        return ok({});
    });
    try {
        const broker = botBroker.__test.makeBinanceBroker(store());
        const orders = await broker.getOpenOrders('BTCUSDT');
        assert.equal(orders.length, 3, 'algo stop visible, duplicate id deduped');
        const algo = orders.find((o) => o.orderId === '99');
        assert.ok(algo);
        assert.equal(algo.isAlgo, true);
        assert.equal(algo.source, 'algo');
        assert.equal(algo.type, 'STOP_MARKET');
        assert.equal(algo.stopPrice, 85);
        assert.equal(algo.clientOrderId, 'sl-1');
        assert.equal(algo.side, 'sell');
        const regular = orders.find((o) => o.orderId === '1');
        assert.equal(regular.isAlgo, false);
        assert.equal(regular.source, 'regular');
    } finally { m.restore(); }
});

test('BOT-68: algo lookup failure fails closed instead of hiding protection', async () => {
    const m = mockBinance(({ path }) => {
        if (path === '/fapi/v1/openOrders') return ok([]);
        if (path === '/fapi/v1/openAlgoOrders') return { ok: false, status: 500, data: { code: -1000, msg: 'Internal error' } };
        return ok({});
    });
    try {
        const broker = botBroker.__test.makeBinanceBroker(store());
        await assert.rejects(() => broker.getOpenOrders('BTCUSDT'), /algo|conditional/i);
    } finally { m.restore(); }
});
