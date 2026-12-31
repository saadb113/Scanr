'use strict';

// Batch 4 TERM OANDA: TERM-07 (priceBound/client id), TERM-11 (executable
// SL/TP validation), TERM-19 (contract sizes), TERM-20 (pricing shape),
// TERM-49 (close/protection-reject parsing), TERM-50 (side-scoped close),
// plus the shared idempotency claim/replay semantics.

const test = require('node:test');
const assert = require('node:assert/strict');
const oanda = require('../oanda');
const idempotency = require('../utils/idempotency');
const { lotsToUnits } = require('../utils/forexMath');

const EUR = { symbol: 'EUR_USD', assetClass: 'forex', pipSize: 0.0001, tickSize: 0.00001, displayPrecision: 5, contractSize: 100000 };
const store = { apiToken: 'tok', accountId: '001-001', practice: false };

function mockFetch(handler) {
    const original = global.fetch;
    const calls = [];
    global.fetch = async (url, options = {}) => {
        const call = { url: String(url), method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null };
        calls.push(call);
        const payload = handler(call);
        return { ok: true, status: 200, text: async () => JSON.stringify(payload) };
    };
    return { calls, restore: () => { global.fetch = original; } };
}

test('TERM-20: normalizePrice parses real OANDA bids/asks and closeout shape', () => {
    const { normalizePrice } = oanda._internal;
    const p = normalizePrice({
        instrument: 'EUR_USD',
        bids: [{ price: '1.08000', liquidity: 1000000 }],
        asks: [{ price: '1.08012', liquidity: 1000000 }],
        closeoutBid: '1.07998', closeoutAsk: '1.08014',
    }, EUR);
    assert.equal(p.bid, 1.08);
    assert.equal(p.ask, 1.08012);
    assert.ok(Math.abs(p.spread - 0.00012) < 1e-12);
    assert.ok(Math.abs(p.spreadPips - 1.2) < 1e-9);
    // Closeout-only still yields executable bid/ask, not just a mid.
    const c = normalizePrice({ instrument: 'EUR_USD', closeoutBid: '1.07998', closeoutAsk: '1.08014' }, EUR);
    assert.equal(c.bid, 1.07998);
    assert.equal(c.ask, 1.08014);
    assert.ok(c.spread > 0);
    // Legacy stream shape still works.
    const legacy = normalizePrice({ instrument: 'EUR_USD', bid: '1.08000', ask: '1.08012' }, EUR);
    assert.equal(legacy.bid, 1.08);
    // Crossed quote: spread is null, never masked to 0.
    const crossed = normalizePrice({ instrument: 'EUR_USD', bids: [{ price: '1.08100' }], asks: [{ price: '1.08000' }] }, EUR);
    assert.equal(crossed.spread, null);
});

test('TERM-19: metals contract sizes are authoritative and lots convert per instrument', () => {
    const poisoned = oanda.normalizeOandaInstrument(
        { name: 'XAU_USD', type: 'METAL', displayPrecision: 2, pipLocation: -1, marginRate: '0.05' },
        { contractSize: 100000 },
    );
    assert.equal(poisoned.contractSize, 100, 'poisoned XAU row heals to 100');
    const silver = oanda.normalizeOandaInstrument(
        { name: 'XAG_USD', type: 'METAL', displayPrecision: 3, pipLocation: -3, marginRate: '0.1' },
        { contractSize: 100000 },
    );
    assert.equal(silver.contractSize, 5000);
    assert.equal(lotsToUnits(0.01, { contractSize: 100 }), 1, '0.01 lot gold = 1 unit');
    assert.equal(lotsToUnits(0.01, EUR), 1000);
    assert.equal(lotsToUnits(0.01, {}), null, 'unknown contract size never assumes 100000');
});

test('TERM-11: validateProtectionSide rejects wrong side, one-tick distance and crossed legs', () => {
    const v = oanda._internal.validateProtectionSide;
    // Long, executable bid 1.10000: SL above bid and TP below bid both reject.
    assert.throws(() => v({ side: 'buy', sl: 1.10010, reference: 1.1, tickSize: 0.00001 }), /Stop-loss must be below/);
    assert.throws(() => v({ side: 'buy', tp: 1.09990, reference: 1.1, tickSize: 0.00001 }), /Take-profit must be above/);
    // Short mirrored against ask.
    assert.throws(() => v({ side: 'sell', sl: 1.09990, reference: 1.10012, tickSize: 0.00001 }), /Stop-loss must be above/);
    assert.throws(() => v({ side: 'sell', tp: 1.10020, reference: 1.10012, tickSize: 0.00001 }), /Take-profit must be below/);
    // Within one tick rejects even on the correct side.
    assert.throws(() => v({ side: 'buy', sl: 1.09999, reference: 1.1, tickSize: 0.00001 }), /within one tick/);
    // No reference rejects instead of skipping.
    assert.throws(() => v({ side: 'buy', sl: 1.09, reference: 0 }), /no current executable price/);
    // Crossed legs reject.
    assert.throws(() => v({ side: 'buy', sl: 1.105, tp: 1.102, reference: 1.1 }), /Stop-loss must be below|crossed/);
    // Valid long protection passes.
    v({ side: 'buy', sl: 1.09, tp: 1.11, reference: 1.1, tickSize: 0.00001 });
});

test('TERM-07/11: placeOrder sends priceBound + client id and validates rounded SL/TP', async () => {
    const { calls, restore } = mockFetch(() => ({
        orderFillTransaction: { id: '1', orderID: '2', units: '1000', price: '1.10010', pl: '0', tradeOpened: { tradeID: '3' } },
    }));
    try {
        const out = await oanda.placeOrder(store, {
            symbol: 'EUR_USD', side: 'Buy', type: 'MARKET', units: 1000,
            sl: 1.09, tp: 1.11, instrument: EUR,
            clientOrderId: 'intent-1234', priceBound: 1.10112, referencePrice: 1.10012,
        });
        assert.equal(out.status, 'FILLED');
        const order = calls[0].body.order;
        assert.equal(order.priceBound, '1.10112');
        assert.equal(order.clientExtensions.id, 'intent-1234');
        // SL that rounds onto the reference rejects before any venue call.
        const before = calls.length;
        await assert.rejects(() => oanda.placeOrder(store, {
            symbol: 'EUR_USD', side: 'Buy', type: 'MARKET', units: 1000,
            sl: 1.100116, instrument: EUR, referencePrice: 1.10012,
        }), /Stop-loss/);
        assert.equal(calls.length, before, 'no venue call for invalid protection');
    } finally { restore(); }
});

test('TERM-49: long/short close fills parse price, units and PnL', async () => {
    const { calls, restore } = mockFetch((call) => {
        if (call.url.includes('/openTrades')) {
            return { trades: [{ id: '9', instrument: 'EUR_USD', currentUnits: '1000', initialUnits: '1000', price: '1.09000' }] };
        }
        return {
            longOrderCreateTransaction: { id: '10' },
            longOrderFillTransaction: {
                id: '11', orderID: '10', units: '-1000', price: '1.10000', pl: '10.00',
                tradesClosed: [{ tradeID: '9', units: '-1000', price: '1.10000', realizedPL: '10.00' }],
            },
        };
    });
    try {
        const out = await oanda.closePosition(store, 'EUR_USD', { units: 'ALL' });
        assert.equal(out.closed, true);
        assert.equal(out.price, 1.1);
        assert.equal(out.units, 1000);
        assert.equal(out.pnl, 10);
        const put = calls.find((c) => c.method === 'PUT');
        assert.deepEqual(put.body, { longUnits: 'ALL' }, 'only the existing side is sent');
    } finally { restore(); }
});

test('TERM-49: close reject and empty close response are failures, never closed:true', async () => {
    let mode = 'reject';
    const { restore } = mockFetch((call) => {
        if (call.url.includes('/openTrades')) {
            return { trades: [{ id: '9', instrument: 'EUR_USD', currentUnits: '-500', initialUnits: '-500', price: '1.09000' }] };
        }
        if (mode === 'reject') return { shortOrderRejectTransaction: { reason: 'POSITION_CLOSEOUT_FAILED' } };
        return {};
    });
    try {
        await assert.rejects(() => oanda.closePosition(store, 'EUR_USD', {}), /POSITION_CLOSEOUT_FAILED/);
        mode = 'empty';
        await assert.rejects(() => oanda.closePosition(store, 'EUR_USD', {}), /did not confirm/);
    } finally { restore(); }
});

test('TERM-49: filled entry with rejected on-fill protection is an explicit partial failure', () => {
    const parsed = oanda._internal.parseFillResult({
        orderFillTransaction: { id: '1', orderID: '2', units: '1000', price: '1.10000', pl: '0', tradeOpened: { tradeID: '3' } },
        stopLossOrderRejectTransaction: { reason: 'STOP_LOSS_ON_FILL_LOSS' },
    });
    assert.equal(parsed.filled, true);
    assert.equal(parsed.protectionFailed, true);
    assert.equal(parsed.status, 'FILLED_PROTECTION_REJECTED');
    assert.equal(parsed.units, 1000, 'fill data is preserved, not thrown away');
});

test('TERM-50: explicit wrong side, bad units and over-size partial reject before any PUT', async () => {
    const { calls, restore } = mockFetch((call) => {
        if (call.url.includes('/openTrades')) {
            return { trades: [{ id: '9', instrument: 'EUR_USD', currentUnits: '-500', initialUnits: '-500', price: '1.09000' }] };
        }
        return {};
    });
    try {
        await assert.rejects(() => oanda.closePosition(store, 'EUR_USD', { side: 'buy' }), /No open long/);
        await assert.rejects(() => oanda.closePosition(store, 'EUR_USD', { units: 'abc' }), /positive whole number/);
        await assert.rejects(() => oanda.closePosition(store, 'EUR_USD', { units: -5 }), /positive whole number/);
        await assert.rejects(() => oanda.closePosition(store, 'EUR_USD', { side: 'sell', units: 501 }), /exceed the open short/);
        assert.equal(calls.filter((c) => c.method === 'PUT').length, 0);
    } finally { restore(); }
});

test('TERM-50: hedge with no side rejects; named side closes only that leg', async () => {
    const { calls, restore } = mockFetch((call) => {
        if (call.url.includes('/openTrades')) {
            return {
                trades: [
                    { id: '9', instrument: 'EUR_USD', currentUnits: '1000', initialUnits: '1000', price: '1.09000' },
                    { id: '10', instrument: 'EUR_USD', currentUnits: '-400', initialUnits: '-400', price: '1.09500' },
                ],
            };
        }
        return {
            shortOrderFillTransaction: {
                id: '11', orderID: '12', units: '400', price: '1.10000', pl: '-2.00',
                tradesClosed: [{ tradeID: '10', units: '400', price: '1.10000', realizedPL: '-2.00' }],
            },
        };
    });
    try {
        await assert.rejects(() => oanda.closePosition(store, 'EUR_USD', { units: 100 }), /Both long and short/);
        const out = await oanda.closePosition(store, 'EUR_USD', { side: 'sell', units: 'ALL' });
        assert.equal(out.pnl, -2);
        const put = calls.find((c) => c.method === 'PUT');
        assert.deepEqual(put.body, { shortUnits: 'ALL' });
    } finally { restore(); }
});

test('TERM-07: idempotency claim replays result, rejects payload change and unknown outcome', async () => {
    const records = new Map();
    const model = {
        create: async (doc) => {
            const k = `${doc.userId}:${doc.scope}:${doc.key}`;
            if (records.has(k)) { const e = new Error('dup'); e.code = 11000; throw e; }
            const rec = { _id: k, ...doc };
            records.set(k, rec);
            return rec;
        },
        findOne: (q) => ({ lean: async () => records.get(`${q.userId}:${q.scope}:${q.key}`) || null }),
        updateOne: async (q, update) => { Object.assign(records.get(q._id), update.$set); },
    };
    const args = { userId: 'u1', key: 'intent-abcdef', scope: 'test', payload: { symbol: 'EUR_USD', units: 1000 }, model };
    const first = await idempotency.claim(args);
    assert.equal(first.claimed, true);
    const dupPending = await idempotency.claim(args);
    assert.equal(dupPending.claimed, false);
    assert.equal(idempotency.duplicateOutcome(dupPending.record).statusCode, 409);
    await idempotency.complete({ record: first.record, result: { ok: true, orderId: '42' }, model });
    const dupDone = await idempotency.claim(args);
    const outcome = idempotency.duplicateOutcome(dupDone.record);
    assert.equal(outcome.kind, 'result');
    assert.equal(outcome.result.orderId, '42');
    assert.equal(outcome.result.duplicate, true);
    await assert.rejects(
        () => idempotency.claim({ ...args, payload: { symbol: 'EUR_USD', units: 2000 } }),
        /different order/,
    );
    assert.throws(() => idempotency.normalizeKey('x'), /idempotencyKey/);
    assert.equal(idempotency.normalizeKey(''), null);
});
