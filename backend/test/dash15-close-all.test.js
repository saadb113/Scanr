'use strict';
// DASH-15: server-side close-all — duplicate hedge legs, partial failure,
// partial fills, exact per-position report, no double-close attempts.
const test = require('node:test');
const assert = require('node:assert/strict');
const { closeAllPositions } = require('../utils/closeAll');

test('DASH-15: hedge duplicate symbol (long+short) both close exactly once', async () => {
    const calls = [];
    const positions = [
        { symbol: 'BTCUSDT', side: 'Buy', positionSide: 'LONG', size: 0.5 },
        { symbol: 'BTCUSDT', side: 'Sell', positionSide: 'SHORT', size: 0.3 },
    ];
    const out = await closeAllPositions(positions, async (p) => {
        calls.push(`${p.symbol}|${p.side}|${p.size}`);
        return { executedQty: p.size, price: 100, pnl: 1 };
    });
    assert.deepEqual(calls, ['BTCUSDT|Buy|0.5', 'BTCUSDT|Sell|0.3']);
    assert.equal(out.closed, 2);
    assert.equal(out.failed, 0);
    assert.deepEqual(out.results.map((r) => r.status), ['closed', 'closed']);
});

test('DASH-15: one failing close does not stop others; report is exact', async () => {
    const positions = [
        { symbol: 'BTCUSDT', side: 'Buy', size: 1 },
        { symbol: 'ETHUSDT', side: 'Buy', size: 2 },
        { symbol: 'SOLUSDT', side: 'Sell', size: 3 },
    ];
    const out = await closeAllPositions(positions, async (p) => {
        if (p.symbol === 'ETHUSDT') throw new Error('venue rejected');
        return { executedQty: p.size };
    });
    assert.equal(out.closed, 2);
    assert.equal(out.failed, 1);
    assert.equal(out.results[1].status, 'failed');
    assert.match(out.results[1].error, /venue rejected/);
    assert.equal(out.results[2].status, 'closed');
});

test('DASH-15: partial fill is reported partial, never counted closed', async () => {
    const out = await closeAllPositions(
        [{ symbol: 'BTCUSDT', side: 'Buy', size: 2 }],
        async () => ({ executedQty: 1.5, price: 100 }),
    );
    assert.equal(out.closed, 0);
    assert.equal(out.partial, 1);
    assert.equal(out.results[0].executedQty, 1.5);
    assert.equal(out.results[0].requestedQty, 2);
});

test('DASH-15: duplicate identity rows are never double-closed', async () => {
    let calls = 0;
    const row = { id: 'demo-1', symbol: 'BTCUSDT', side: 'Buy', size: 1 };
    const out = await closeAllPositions([row, { ...row }], async () => { calls += 1; return { executedQty: 1 }; });
    assert.equal(calls, 1);
    assert.equal(out.closed, 1);
    assert.equal(out.skipped, 1);
});

test('DASH-15: empty list and zero-executed close', async () => {
    const empty = await closeAllPositions([], async () => ({ executedQty: 1 }));
    assert.deepEqual([empty.total, empty.closed, empty.failed], [0, 0, 0]);
    const zero = await closeAllPositions(
        [{ symbol: 'BTCUSDT', side: 'Buy', size: 1 }],
        async () => ({ executedQty: 0 }),
    );
    assert.equal(zero.failed, 1);
    assert.equal(zero.closed, 0);
});

test('DASH-15: venue full-close without reported qty counts closed at requested qty', async () => {
    const out = await closeAllPositions(
        [{ symbol: 'EUR_USD', side: 'Buy', size: 10000 }],
        async () => ({ price: 1.1, pnl: 5 }),
    );
    assert.equal(out.closed, 1);
    assert.equal(out.results[0].executedQty, 10000);
});
