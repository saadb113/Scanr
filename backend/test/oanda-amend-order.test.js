'use strict';

// TERM-15: OANDA order amend preserves every carry-over field, formats prices to
// the instrument precision, and treats a successful replace as success.
const test = require('node:test');
const assert = require('node:assert/strict');
const oanda = require('../oanda');
const instruments = require('../instruments');

const EUR_USD = {
    symbol: 'EUR_USD', assetClass: 'forex', venue: 'oanda', base: 'EUR', quote: 'USD',
    pipSize: 0.0001, tickSize: 0.00001, lotStep: 1, minSize: 1, marginRate: 0.02, maxLeverage: 50,
    displayPrecision: 5, contractSize: 100000,
};

const STORE = { apiToken: 'tok', accountId: '001-001', practice: false };

function installFetch(order, putReply) {
    const calls = [];
    global.fetch = async (url, options = {}) => {
        const body = options.body ? JSON.parse(options.body) : null;
        calls.push({ url: String(url), method: options.method, body });
        const reply = options.method === 'PUT' ? putReply : { order };
        return { ok: true, status: 200, text: async () => JSON.stringify(reply) };
    };
    return calls;
}

const EXISTING = {
    id: '77', type: 'LIMIT', instrument: 'EUR_USD', units: '-1000', price: '1.10000', priceBound: '1.11000',
    timeInForce: 'GTC', positionFill: 'DEFAULT', triggerCondition: 'DEFAULT',
    clientExtensions: { id: 'scanr-order-77', tag: 'grid-l3' },
    // Short order: SL above entry, TP below (TERM-11 amend validation).
    stopLossOnFill: { price: '1.13000', timeInForce: 'GTC' },
    takeProfitOnFill: { price: '1.08000', timeInForce: 'GTC' },
};

test('TERM-15: amendOrder carries over every order field, formats the new price and treats REPLACED as success', async () => {
    const originalFetch = global.fetch;
    const originalGetInstrument = instruments.getInstrument;
    instruments.getInstrument = async (sym) => (String(sym).toUpperCase() === 'EUR_USD' ? { ...EUR_USD } : null);
    const calls = installFetch(EXISTING, {
        orderCancelTransaction: { id: 'C1', reason: 'REPLACED', replacesOrderID: '77' },
        orderCreateTransaction: { id: 'NEW-1', type: 'LIMIT_ORDER', instrument: 'EUR_USD', units: '-2500', price: '1.12346' },
        relatedTransactionIDs: ['C1', 'NEW-1'],
    });
    try {
        const res = await oanda.amendOrder(STORE, '77', { price: 1.123456789, units: 2500 });
        assert.equal(res.ok, true);
        assert.equal(res.orderId, 'NEW-1');
        assert.equal(res.replaced, true);
        assert.equal(res.price, 1.12346);
        assert.equal(res.units, '-2500', 'sign of the existing order is preserved');
        const put = calls.find((c) => c.method === 'PUT');
        assert.ok(put, 'replace request sent');
        assert.match(put.url, /\/v3\/accounts\/001-001\/orders\/77$/);
        const sent = put.body.order;
        // New values: price rounded to the instrument 5-decimal precision, units signed.
        assert.equal(sent.price, '1.12346', 'new price formatted to instrument precision (not raw 1.123456789)');
        assert.equal(sent.units, '-2500');
        // Carry-over fields are all present.
        assert.deepEqual(sent.clientExtensions, { id: 'scanr-order-77', tag: 'grid-l3' }, 'client extensions preserved');
        assert.equal(sent.priceBound, '1.11000', 'price bound preserved');
        assert.equal(sent.type, 'LIMIT');
        assert.equal(sent.instrument, 'EUR_USD');
        assert.equal(sent.timeInForce, 'GTC');
        assert.equal(sent.positionFill, 'DEFAULT');
        assert.equal(sent.triggerCondition, 'DEFAULT');
        assert.deepEqual(sent.stopLossOnFill, { price: '1.13000', timeInForce: 'GTC' });
        assert.deepEqual(sent.takeProfitOnFill, { price: '1.08000', timeInForce: 'GTC' });
    } finally {
        global.fetch = originalFetch;
        instruments.getInstrument = originalGetInstrument;
    }
});

test('TERM-15: amendOrder rejects invalid price/units before sending and surfaces reject transactions', async () => {
    const originalFetch = global.fetch;
    const originalGetInstrument = instruments.getInstrument;
    instruments.getInstrument = async () => ({ ...EUR_USD });
    let calls = installFetch(EXISTING, { orderCreateTransaction: { id: 'X' } });
    try {
        await assert.rejects(() => oanda.amendOrder(STORE, '77', { price: 'abc' }), /price must be a positive number/);
        assert.equal(calls.filter((c) => c.method === 'PUT').length, 0, 'no replace sent for an invalid price');
        await assert.rejects(() => oanda.amendOrder(STORE, '77', { price: -5 }), /price must be a positive number/);
        await assert.rejects(() => oanda.amendOrder(STORE, '77', { units: 1.5 }), /units must be a whole number/);
        await assert.rejects(() => oanda.amendOrder(STORE, '77', { units: 0 }), /units must be a whole number/);
        assert.equal(calls.filter((c) => c.method === 'PUT').length, 0);

        // Venue reject transaction is a real failure.
        calls = installFetch(EXISTING, { orderRejectTransaction: { id: 'R1', rejectReason: 'PRICE_PRECISION_EXCEEDED' } });
        await assert.rejects(() => oanda.amendOrder(STORE, '77', { price: 1.125 }), /PRICE_PRECISION_EXCEEDED/);
    } finally {
        global.fetch = originalFetch;
        instruments.getInstrument = originalGetInstrument;
    }
});
