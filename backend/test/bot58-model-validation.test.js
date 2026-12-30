'use strict';
// BOT-58: schema-level validation mirrors route validation so the DB enforces
// invariants even if a route forgets. Direct model validation, no DB needed.
const test = require('node:test');
const assert = require('node:assert/strict');
const models = require('../models');

async function invalid(doc, field) {
    const err = await doc.validate().then(() => null, (e) => e);
    assert.ok(err, `expected validation error for ${field}`);
    assert.ok(err.errors?.[field], `expected error on ${field}, got: ${Object.keys(err.errors || {})}`);
}
async function valid(doc) {
    const err = await doc.validate().then(() => null, (e) => e);
    assert.equal(err, null, err ? err.message : '');
}

test('BOT-58: DcaBot rejects negative sizes, unbounded leverage and oversized condition lists', async () => {
    const base = { userId: 'u1', symbol: 'BTCUSDT' };
    await valid(new models.DcaBot(base));
    await invalid(new models.DcaBot({ ...base, baseOrderSize: -10 }), 'baseOrderSize');
    await invalid(new models.DcaBot({ ...base, safetyOrderSize: -1 }), 'safetyOrderSize');
    await invalid(new models.DcaBot({ ...base, leverage: 500 }), 'leverage');
    await invalid(new models.DcaBot({ ...base, leverage: 0 }), 'leverage');
    await invalid(new models.DcaBot({ ...base, takeProfitPct: -1 }), 'takeProfitPct');
    await invalid(new models.DcaBot({ ...base, stopLossPct: 95 }), 'stopLossPct');
    await invalid(new models.DcaBot({ ...base, cooldownAfterCloseMinutes: -5 }), 'cooldownAfterCloseMinutes');
    await invalid(new models.DcaBot({ ...base, entryConditions: Array.from({ length: 13 }, () => ({ type: 'RSI' })) }), 'entryConditions');
});

test('BOT-58: GridBot rejects inverted range, negative investment and bad feeRate', async () => {
    const base = { userId: 'u1', symbol: 'BTCUSDT', lowerPrice: 90, upperPrice: 110 };
    await valid(new models.GridBot(base));
    await invalid(new models.GridBot({ ...base, lowerPrice: 120, upperPrice: 110 }), 'upperPrice');
    await invalid(new models.GridBot({ ...base, lowerPrice: -1 }), 'lowerPrice');
    await invalid(new models.GridBot({ ...base, investmentAmount: -100 }), 'investmentAmount');
    await invalid(new models.GridBot({ ...base, feeRate: -0.01 }), 'feeRate');
    await invalid(new models.GridBot({ ...base, feeRate: 0.5 }), 'feeRate');
    await invalid(new models.GridLevel({ gridBotId: 'g1', userId: 'u1', levelIndex: 0, price: -5 }), 'price');
    await invalid(new models.GridFill({ gridBotId: 'g1', userId: 'u1', buyPrice: 100, sellPrice: 110, qty: -1 }), 'qty');
    await invalid(new models.GridFill({ gridBotId: 'g1', userId: 'u1', buyPrice: 100, sellPrice: 110, qty: 1, side: 'sideways' }), 'side');
});

test('BOT-58: DcaDeal quantities/prices cannot be negative; one active deal per bot is a unique partial index', async () => {
    const base = { dcaBotId: 'b1', userId: 'u1', symbol: 'BTCUSDT' };
    await valid(new models.DcaDeal(base));
    await invalid(new models.DcaDeal({ ...base, totalQty: -1 }), 'totalQty');
    await invalid(new models.DcaDeal({ ...base, averageEntryPrice: -100 }), 'averageEntryPrice');
    await invalid(new models.DcaDeal({ ...base, fees: -1 }), 'fees');
    const indexes = models.DcaDeal.schema.indexes();
    const active = indexes.find(([, opts]) => opts.unique && opts.partialFilterExpression);
    assert.ok(active, 'unique partial index for one active deal per DCA bot exists');
    assert.deepEqual(Object.keys(active[0]), ['dcaBotId']);
});

test('BOT-58: BotLog enums, ChartPrefs userId required, TradeShare image capped', async () => {
    await valid(new models.BotLog({ userId: 'u1', botType: 'dca', level: 'warn', message: 'x' }));
    await invalid(new models.BotLog({ userId: 'u1', botType: 'martingale', message: 'x' }), 'botType');
    await invalid(new models.BotLog({ userId: 'u1', level: 'shout', message: 'x' }), 'level');
    await invalid(new models.ChartPrefs({ prefs: {} }), 'userId');
    await valid(new models.ChartPrefs({ userId: 'u1', prefs: {} }));
    const big = Buffer.alloc(2 * 1024 * 1024, 1);
    await invalid(new models.TradeShare({ _id: 'abc', userId: 'u1', trade: {}, image: big, imageSize: big.length }), 'image');
    await valid(new models.TradeShare({ _id: 'abc', userId: 'u1', trade: {}, image: Buffer.alloc(100, 1), imageSize: 100 }));
});

test('BOT-58: demo account/order/position numeric guards', async () => {
    await invalid(new models.DemoAccount({ userId: 'u1', startingBalance: -1 }), 'startingBalance');
    await invalid(new models.DemoAccount({ userId: 'u1', orderSeq: -1 }), 'orderSeq');
    await invalid(new models.DemoPosition({ userId: 'u1', symbol: 'BTCUSDT', side: 'Buy', qty: -1, entryPrice: 100 }), 'qty');
    await invalid(new models.DemoPosition({ userId: 'u1', symbol: 'BTCUSDT', side: 'Buy', qty: 1, entryPrice: 100, leverage: 500 }), 'leverage');
    await invalid(new models.DemoOrder({ userId: 'u1', orderId: 'o1', symbol: 'BTCUSDT', side: 'Buy', price: -1, qty: 1 }), 'price');
});
