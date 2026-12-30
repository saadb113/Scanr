'use strict';
// BOT-54: fill reporting must be evidence-based — no invented executedQty /
// avgPrice / FILLED status, and non-quote commission (e.g. BNB) must never be
// counted as USDT fees.
const test = require('node:test');
const assert = require('node:assert/strict');
const binance = require('../binance');
const botBroker = require('../botBroker');

let seq = 0;
function mockBinance(handler) {
    const origSigned = binance.signedRequest;
    const origFilters = binance.getExchangeFilters;
    const origPublic = binance.publicRequest;
    const calls = [];
    binance.getExchangeFilters = async () => ({ stepSize: 0.001, minQty: 0.001, tickSize: 0.1, minNotional: 5 });
    binance.signedRequest = async (args) => { calls.push(args); return handler(args); };
    binance.publicRequest = async () => ({ price: '999' });
    return { calls, restore() { binance.signedRequest = origSigned; binance.getExchangeFilters = origFilters; binance.publicRequest = origPublic; } };
}
const store = () => ({ apiKey: `bot54-${Date.now()}-${seq++}`, apiSecret: 'secret' });
const ok = (data) => ({ ok: true, status: 200, data });

test('BOT-54: futures market fill with missing fields is flagged unknown, not invented', async () => {
    const m = mockBinance(({ path, method }) => {
        if (path === '/fapi/v1/positionSide/dual') return ok({ dualSidePosition: false });
        if (path === '/fapi/v1/order' && method === 'POST') return ok({ orderId: 5 });
        if (path === '/fapi/v1/order') return ok({ orderId: 5 });
        if (path === '/fapi/v1/userTrades') return ok([]);
        return ok({});
    });
    try {
        const broker = botBroker.__test.makeBinanceBroker(store());
        const res = await broker.placeMarket({ symbol: 'BTCUSDT', side: 'buy', quantity: 1 });
        assert.equal(res.status, 'UNKNOWN');
        assert.equal(res.executedQty, 0);
        assert.equal(res.avgPrice, 0);
        assert.equal(res.fillUnknown, true);
    } finally { m.restore(); }
});

test('BOT-54: BNB commission is reported by asset, not counted as USDT', async () => {
    const m = mockBinance(({ path, method }) => {
        if (path === '/fapi/v1/positionSide/dual') return ok({ dualSidePosition: false });
        if (path === '/fapi/v1/order' && method === 'POST') return ok({ orderId: 6, status: 'FILLED', executedQty: '1', avgPrice: '100' });
        if (path === '/fapi/v1/order') return ok({ orderId: 6, status: 'FILLED', executedQty: '1', avgPrice: '100' });
        if (path === '/fapi/v1/userTrades') return ok([
            { commission: '0.01', commissionAsset: 'BNB' },
            { commission: '0.04', commissionAsset: 'USDT' },
        ]);
        return ok({});
    });
    try {
        const broker = botBroker.__test.makeBinanceBroker(store());
        const res = await broker.placeMarket({ symbol: 'BTCUSDT', side: 'buy', quantity: 1 });
        assert.equal(res.commission, 0.04);
        assert.deepEqual(res.commissionByAsset, { BNB: 0.01, USDT: 0.04 });
        assert.equal(res.feesIgnoredNonQuote, true);
        assert.equal(res.fillUnknown, false);
    } finally { m.restore(); }
});

test('BOT-54: getOrder reports partial-fill commission from fills', async () => {
    const m = mockBinance(({ path }) => {
        if (path === '/fapi/v1/order') return ok({ orderId: 7, status: 'PARTIALLY_FILLED', executedQty: '0.4', origQty: '1', avgPrice: '100', side: 'BUY', type: 'LIMIT' });
        if (path === '/fapi/v1/userTrades') return ok([{ commission: '0.016', commissionAsset: 'USDT' }]);
        return ok({});
    });
    try {
        const broker = botBroker.__test.makeBinanceBroker(store());
        const res = await broker.getOrder('BTCUSDT', 7);
        assert.equal(res.status, 'PARTIALLY_FILLED');
        assert.equal(res.executedQty, 0.4);
        assert.equal(res.commission, 0.016);
    } finally { m.restore(); }
});

test('BOT-54: spot limit reports no avgPrice before fill; spot market does not invent price/commission', async () => {
    const m = mockBinance(({ path, method }) => {
        if (path === '/api/v3/order' && method === 'POST') return ok({ orderId: 8, status: 'NEW', price: '90', origQty: '1', executedQty: '0', symbol: 'BTCUSDT', side: 'BUY' });
        return ok({});
    });
    try {
        const broker = botBroker.__test.makeBinanceSpotBroker(store());
        const res = await broker.placeLimit({ symbol: 'BTCUSDT', side: 'buy', price: 90, quantity: 1 });
        assert.equal(res.avgPrice, 0);
        assert.equal(res.executedQty, 0);
    } finally { m.restore(); }

    const m2 = mockBinance(({ path, method }) => {
        if (path === '/api/v3/order' && method === 'POST') return ok({
            orderId: 9, status: 'FILLED', symbol: 'BTCUSDT', side: 'BUY', origQty: '1', executedQty: '1',
            cummulativeQuoteQty: '100', fills: [{ price: '100', qty: '1', commission: '0.001', commissionAsset: 'BNB' }],
        });
        return ok({});
    });
    try {
        const broker = botBroker.__test.makeBinanceSpotBroker(store());
        const res = await broker.placeMarket({ symbol: 'BTCUSDT', side: 'buy', quantity: 1 });
        assert.equal(res.avgPrice, 100);
        assert.equal(res.commission, 0); // BNB fee is not USDT
        assert.deepEqual(res.commissionByAsset, { BNB: 0.001 });
        assert.equal(res.feesIgnoredNonQuote, true);
    } finally { m2.restore(); }
});
