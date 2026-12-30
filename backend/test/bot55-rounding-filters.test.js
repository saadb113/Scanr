'use strict';
// BOT-55: side-aware tick rounding, pre-send filter enforcement
// (min/max qty, minNotional, price bounds, percent-price), filter cache TTL,
// and {code:200} success handling (with BOT-66).
const test = require('node:test');
const assert = require('node:assert/strict');
const binance = require('../binance');
const botBroker = require('../botBroker');
const { isBinanceErrorPayload } = require('../utils/binanceResult');

let seq = 0;
function mockBinance(handler, filters) {
    const origSigned = binance.signedRequest;
    const origFilters = binance.getExchangeFilters;
    const calls = [];
    binance.getExchangeFilters = async () => filters;
    binance.signedRequest = async (args) => { calls.push(args); return handler(args); };
    return { calls, restore() { binance.signedRequest = origSigned; binance.getExchangeFilters = origFilters; } };
}
const store = () => ({ apiKey: `bot55-${Date.now()}-${seq++}`, apiSecret: 'secret' });
const ok = (data) => ({ ok: true, status: 200, data });
const baseFilters = { stepSize: 0.001, minQty: 0.001, maxQty: 100, tickSize: 0.1, minNotional: 5, minPrice: 1, maxPrice: 1000000 };
const dualOk = ({ path, method }) => {
    if (path === '/fapi/v1/positionSide/dual') return ok({ dualSidePosition: false });
    if (path === '/fapi/v1/order' && method === 'POST') return ok({ orderId: 1, status: 'NEW', origQty: '1' });
    return ok({});
};

test('BOT-55: tick rounding is side-aware (buy limit down, sell limit up, stops protective)', async () => {
    assert.equal(binance.roundDownToTick(90.04, 0.1), '90.0');
    assert.equal(binance.roundUpToTick(90.04, 0.1), '90.1');
    assert.equal(binance.roundDownToTick(90.0, 0.1), '90.0');
    assert.equal(binance.roundUpToTick(90.0, 0.1), '90.0');

    const m = mockBinance(dualOk, baseFilters);
    try {
        const broker = botBroker.__test.makeBinanceBroker(store());
        await broker.placeLimit({ symbol: 'BTCUSDT', side: 'buy', price: 90.04, quantity: 1 });
        await broker.placeLimit({ symbol: 'BTCUSDT', side: 'sell', price: 90.04, quantity: 1, reduceOnly: true });
        await broker.placeStopMarket({ symbol: 'BTCUSDT', side: 'sell', stopPrice: 90.04, quantity: 1 });
        await broker.placeStopMarket({ symbol: 'BTCUSDT', side: 'buy', stopPrice: 90.06, quantity: 1 });
        const posts = m.calls.filter((c) => c.path === '/fapi/v1/order' && c.method === 'POST');
        assert.equal(posts[0].params.price, '90.0', 'buy limit rounds down');
        assert.equal(posts[1].params.price, '90.1', 'sell limit rounds up');
        assert.equal(posts[2].params.stopPrice, '90.1', 'sell stop rounds up (never triggers later than intended)');
        assert.equal(posts[3].params.stopPrice, '90.0', 'buy stop rounds down (never triggers later than intended)');
    } finally { m.restore(); }
});

test('BOT-55: minNotional / maxQty / price-bound violations are rejected pre-send', async () => {
    const m = mockBinance(dualOk, baseFilters);
    try {
        const broker = botBroker.__test.makeBinanceBroker(store());
        await assert.rejects(() => broker.placeLimit({ symbol: 'BTCUSDT', side: 'buy', price: 10, quantity: 0.1 }), /minimum notional|minNotional/i);
        await assert.rejects(() => broker.placeLimit({ symbol: 'BTCUSDT', side: 'buy', price: 100, quantity: 101 }), /maximum quantity|maxQty/i);
        await assert.rejects(() => broker.placeLimit({ symbol: 'BTCUSDT', side: 'buy', price: 0.5, quantity: 100 }), /price.*(below|minimum)|minPrice/i);
        await assert.rejects(() => broker.placeMarket({ symbol: 'BTCUSDT', side: 'buy', quantity: 101 }), /maximum quantity|maxQty/i);
        assert.equal(m.calls.some((c) => c.path === '/fapi/v1/order'), false, 'nothing sent');
    } finally { m.restore(); }
});

test('BOT-55: percent-price filter rejects limits too far from the reference price', async () => {
    const filters = { ...baseFilters, percentPriceMultiplierUp: 1.1, percentPriceMultiplierDown: 0.9 };
    const origLast = require('../strategyBot').getLastPrice;
    const m = mockBinance(dualOk, filters);
    // broker getPrice goes through strategyBot.getLastPrice; stub via publicRequest path is
    // complex, so instead verify the pure validator the broker uses.
    try {
        const { validateOrderFilters } = botBroker.__test;
        assert.throws(
            () => validateOrderFilters({ filters, qty: 1, price: 150, referencePrice: 100, symbol: 'BTCUSDT' }),
            /percent/i,
        );
        assert.doesNotThrow(() => validateOrderFilters({ filters, qty: 1, price: 105, referencePrice: 100, symbol: 'BTCUSDT' }));
    } finally { m.restore(); void origLast; }
});

test('BOT-55: {code:200} is success, negative codes are errors', () => {
    assert.equal(isBinanceErrorPayload({ code: 200, msg: 'success' }), false);
    assert.equal(isBinanceErrorPayload({ code: -2010, msg: 'rejected' }), true);
    assert.equal(isBinanceErrorPayload({}), false);
});

test('BOT-55: strategy protection triggers round side-aware (long up, short down)', async () => {
    const strategyBot = require('../strategyBot');
    const m = mockBinance(({ path, method }) => {
        if (path === '/fapi/v1/algoOrder' && method === 'POST') return ok({ algoId: 1 });
        return ok({});
    }, baseFilters);
    try {
        const st = { exchange: 'binance', apiKey: `bot55p-${Date.now()}`, apiSecret: 'secret', testnet: false };
        await strategyBot.__test.placeBinanceProtection(st, { symbol: 'BTCUSDT', side: 'Buy', qty: 1, dual: false, sl: 90.04, tp: 110.04, filters: baseFilters });
        await strategyBot.__test.placeBinanceProtection(st, { symbol: 'BTCUSDT', side: 'Sell', qty: 1, dual: false, sl: 110.06, tp: 90.06, filters: baseFilters });
        const posts = m.calls.filter((c) => c.path === '/fapi/v1/algoOrder');
        assert.deepEqual(posts.map((c) => c.params.triggerPrice), ['90.1', '110.1', '110.0', '90.0']);
    } finally { m.restore(); }
});
