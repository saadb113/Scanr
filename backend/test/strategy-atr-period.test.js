'use strict';

// BOT-30: ATR blocks / ATR-based entries with different periods each read their own series.
const test = require('node:test');
const assert = require('node:assert/strict');
const utils = require('../utils/indicators');
const { __test } = require('../strategyBot');

function makeCandles(count = 400) {
    const candles = [];
    let price = 100;
    for (let i = 0; i < count; i++) {
        const volatile = i >= count - 18; // last closed candles are much wider
        const range = volatile ? 8 : 0.6;
        const open = price;
        const close = open + (volatile ? (i % 2 === 0 ? 1.5 : -1.2) : 0.05);
        candles.push({
            time: i * 300000, open, high: Math.max(open, close) + range, low: Math.min(open, close) - range, close, volume: 1000,
        });
        price = close;
    }
    return candles;
}

test('BOT-30: getNeededPeriods collects every ATR period used by ATR blocks and ATR entries', () => {
    const needed = __test.getNeededPeriods([
        { type: 'ATR', params: { period: 7, condition: '>', value: 1 } },
        { type: 'ATR', params: { period: 21, condition: '<', value: 50 } },
        { type: 'ENTER_POSITION', params: { stopMode: 'atr', atrPeriod: 10, tpMode: 'rr' } },
        { type: 'ENTER_POSITION', params: { stopMode: 'percent', slPct: 1, tpMode: 'atr', atrPeriod: 30 } },
    ]);
    assert.deepEqual([...needed.atrPeriods].sort((a, b) => a - b), [7, 10, 21, 30]);
    assert.deepEqual([...needed.indicatorParams.atrPeriods].sort((a, b) => a - b), [7, 10, 21, 30]);
});

test('BOT-30: calcIndicators precomputes ATR per period, matching calcATR for each block period', async () => {
    const candles = makeCandles();
    const closed = candles.slice(0, -1);
    const fetcher = async () => candles;
    const ind = await __test.calcIndicators('BTCUSDT', '5m', [], [], [], { atrPeriod: 21, atrPeriods: [7, 21] }, fetcher);
    const expected7 = utils.calcATR(closed, 7);
    const expected21 = utils.calcATR(closed, 21);
    assert.ok(Math.abs(ind.atrByPeriod[7] - expected7) < 1e-9, 'ATR(7) matches its own series');
    assert.ok(Math.abs(ind.atrByPeriod[21] - expected21) < 1e-9, 'ATR(21) matches its own series');
    assert.equal(ind.atr, ind.atrByPeriod[21], 'ind.atr is the default precomputed period');
    assert.notEqual(Number(ind.atrByPeriod[7].toFixed(4)), Number(ind.atrByPeriod[21].toFixed(4)), 'the two periods actually differ on this data');
});

test('BOT-30: two ATR blocks (7 and 21) in one strategy each evaluate with their own ATR value', async () => {
    const candles = makeCandles();
    const ind = await __test.calcIndicators('BTCUSDT', '5m', [], [], [], { atrPeriod: 21, atrPeriods: [7, 21] }, async () => candles);
    const atr7 = Number(ind.atrByPeriod[7].toFixed(4));
    const atr21 = Number(ind.atrByPeriod[21].toFixed(4));
    assert.ok(atr7 > atr21, 'short-period ATR reacts to the recent wider candles more than the long one');
    const threshold = (atr7 + atr21) / 2;

    ind._logMsgs = [];
    const block7 = { type: 'ATR', params: { period: 7, condition: '>', value: threshold } };
    assert.equal(__test.evaluateBlock(block7, ind), true, 'ATR(7) is above the midpoint threshold');
    assert.ok(ind._logMsgs.some((m) => m.startsWith('ATR(7) ') && m.includes(atr7.toFixed(2))), `log shows ATR(7) value: ${ind._logMsgs}`);

    ind._logMsgs = [];
    const block21 = { type: 'ATR', params: { period: 21, condition: '>', value: threshold } };
    assert.equal(__test.evaluateBlock(block21, ind), false, 'ATR(21) is below the midpoint threshold');
    assert.ok(ind._logMsgs.some((m) => m.startsWith('ATR(21) ') && m.includes(atr21.toFixed(2))), `log shows ATR(21) value: ${ind._logMsgs}`);
});

test('BOT-30: evaluateBlock honours atrByPeriod and falls back to ind.atr for legacy snapshots without it', () => {
    const base = { price: 100, rsi: 50, atr: 5, indicatorParams: { atrPeriod: 21 } };
    const ind = { ...base, atrByPeriod: { 7: 2, 21: 5 } };
    assert.equal(__test.evaluateBlock({ type: 'ATR', params: { period: 7, condition: '>', value: 3 } }, { ...ind }), false);
    assert.equal(__test.evaluateBlock({ type: 'ATR', params: { period: 21, condition: '>', value: 3 } }, { ...ind }), true);
    // Legacy snapshot (no atrByPeriod) keeps the previous behaviour.
    assert.equal(__test.evaluateBlock({ type: 'ATR', params: { period: 21, condition: '>', value: 3 } }, { ...base }), true);
});

test('BOT-30: resolveEntryAtr returns the ATR of the entry block own atrPeriod, not the last precomputed one', () => {
    const ind = { atr: 9, atrByPeriod: { 7: 2, 10: 3.5, 20: 7, 21: 9 } };
    const entryAtr7 = [{ type: 'ENTER_POSITION', params: { direction: 'long', stopMode: 'atr', atrPeriod: 7, atrMult: 2, tpMode: 'rr', tpRr: 2 } }];
    const entryAtrDefault = [{ type: 'ENTER_POSITION', params: { direction: 'long', stopMode: 'atr', atrMult: 2 } }]; // default atrPeriod 20
    const entryPercent = [{ type: 'ENTER_POSITION', params: { direction: 'long', stopMode: 'percent', slPct: 1, tpMode: 'rr', tpRr: 2 } }];
    assert.equal(__test.resolveEntryAtr(entryAtr7, ind), 2, 'entry with atrPeriod 7 uses ATR(7)');
    assert.equal(__test.resolveEntryAtr(entryAtrDefault, ind), 7, 'entry without atrPeriod defaults to ATR(20)');
    assert.equal(__test.resolveEntryAtr(entryPercent, ind), 9, 'non-ATR entry keeps the snapshot ATR');
    assert.equal(__test.resolveEntryAtr(entryAtr7, { atr: 9 }), 9, 'legacy snapshot without atrByPeriod falls back to ind.atr');
});
