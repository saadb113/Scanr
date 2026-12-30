'use strict';

// BOT-28: entry filters and exit conditions evaluate on the strategy timeframe
// (or a block's own `timeframe`), never on the IF branch's timeframe.
const test = require('node:test');
const assert = require('node:assert/strict');
const { __test } = require('../strategyBot');
const registry = require('../utils/blockRegistry');

function frame(rsi) {
    return {
        price: 110, rsi, prevRsi: rsi + 5, macd: { hist: 1, histPrev: -1 },
        emas: { 12: 100, 26: 90, 200: 80 }, smas: {}, bb: { upper: 120, mid: 100, lower: 80 },
        volumeRatio: 1, atr: 5, stoch: { k: 50, d: 50, prevK: 50, prevD: 50 }, adx: { adx: 20, plusDI: 20, minusDI: 20 },
        supertrend: { direction: 'bullish' }, ichimoku: {}, vwap: { value: 110 }, stochRsi: { k: 50, d: 50 },
        cci: { value: 0 }, williamsR: { value: -50 }, mfi: { value: 50 }, obv: {}, psar: {},
        trend4h: 'bullish', trend1h: 'bullish', trendMtf: {}, tradeDir: 'bullish',
    };
}

// Primary (strategy) timeframe 5m: RSI 50. 15m frame: RSI 20 (oversold). 1h frame: RSI 80 (overbought).
function makeInd() {
    const primary = frame(50);
    primary.byTimeframe = { '5m': frame(50), '15m': frame(20), '1h': frame(80) };
    primary.byTimeframe['5m'].byTimeframe = primary.byTimeframe;
    return primary;
}

const rsi = (condition, value, timeframe) => ({ type: 'RSI', params: { period: 14, condition, value }, ...(timeframe ? { timeframe } : {}) });

test('BOT-28: a filter without its own timeframe uses the STRATEGY timeframe, not the IF branch timeframe', () => {
    const ind = makeInd();
    // Branch runs on 15m (RSI 20) and its IF condition (RSI < 30) is true on 15m.
    // The filter RSI < 30 is FALSE on the strategy timeframe (5m, RSI 50) and would have
    // been TRUE on the branch timeframe (15m) under the old behaviour.
    const ifBlocks = [{ type: 'if', timeframe: '15m', conditions: [rsi('<', 30)], actions: [{ type: 'ENTER_LONG', params: {} }] }];
    const filters = [rsi('<', 30)];
    assert.equal(__test.findMatchingIfBranch(ifBlocks, ind, { filters, depth: 1 }), null,
        'filter is evaluated on the strategy timeframe (false) → branch does not match');

    // Same branch/filters but the strategy-timeframe filter is TRUE (RSI > 40 on 5m).
    const ind2 = makeInd();
    const match = __test.findMatchingIfBranch(ifBlocks, ind2, { filters: [rsi('>', 40)], depth: 1 });
    assert.ok(match, 'filter true on the strategy timeframe passes the branch');
    assert.equal(match.ifBlock.timeframe, '15m');
});

test('BOT-28: a filter with its own timeframe uses that timeframe regardless of branch or strategy timeframe', () => {
    const ifBlocks = [{ type: 'if', timeframe: '15m', conditions: [rsi('<', 30)], actions: [{ type: 'ENTER_LONG', params: {} }] }];

    // Filter timeframe 1h: RSI > 70 is true on 1h (80) → passes even though it is false on 5m (50).
    let match = __test.findMatchingIfBranch(ifBlocks, makeInd(), { filters: [rsi('>', 70, '1h')], depth: 1 });
    assert.ok(match, 'filter evaluated on its own 1h timeframe (true) → branch matches');

    // Filter timeframe 1h: RSI < 30 is false on 1h (80) → blocks the entry even though 15m/5m differ.
    match = __test.findMatchingIfBranch(ifBlocks, makeInd(), { filters: [rsi('<', 30, '1h')], depth: 1 });
    assert.equal(match, null, 'filter evaluated on its own 1h timeframe (false) → branch does not match');

    // Filter timeframe 15m: RSI < 30 is true on 15m → passes (explicitly asking for the branch timeframe is honoured).
    match = __test.findMatchingIfBranch(ifBlocks, makeInd(), { filters: [rsi('<', 30, '15m')], depth: 1 });
    assert.ok(match, 'explicit filter timeframe 15m is honoured');
});

test('BOT-28: mixed filters — every filter must pass on its own timeframe (strategy default or explicit)', () => {
    const ifBlocks = [{ type: 'if', timeframe: '15m', conditions: [rsi('<', 30)], actions: [{ type: 'ENTER_LONG', params: {} }] }];
    // Strategy-timeframe filter (RSI > 40 on 5m → true) AND 1h filter (RSI > 70 → true) → passes.
    let match = __test.findMatchingIfBranch(ifBlocks, makeInd(), { filters: [rsi('>', 40), rsi('>', 70, '1h')], depth: 1 });
    assert.ok(match);
    // Same plus a 1h filter that fails (RSI < 30 on 1h → false) → blocked.
    match = __test.findMatchingIfBranch(ifBlocks, makeInd(), { filters: [rsi('>', 40), rsi('<', 30, '1h')], depth: 1 });
    assert.equal(match, null);
});

test('BOT-28: exit conditions use the strategy timeframe or the block own timeframe', () => {
    const ind = makeInd();
    // No timeframe on the exit condition → strategy timeframe 5m: RSI < 30 is false (50) but true on 15m.
    assert.equal(__test.evaluateConditionBlocks([rsi('<', 30)], ind), false, 'exit condition defaults to the strategy timeframe');
    assert.equal(__test.evaluateConditionBlocks([rsi('>', 40)], ind), true, 'true on the strategy timeframe');
    // Own timeframe: 15m oversold → exit fires; 1h overbought → exit fires.
    assert.equal(__test.evaluateConditionBlocks([rsi('<', 30, '15m')], ind), true, 'exit condition with timeframe 15m');
    assert.equal(__test.evaluateConditionBlocks([rsi('>', 70, '1h')], ind), true, 'exit condition with timeframe 1h');
    assert.equal(__test.evaluateConditionBlocks([rsi('<', 30, '1h')], ind), false, 'exit condition with a failing own timeframe');
});

test('BOT-28: an EXIT_POSITION branch is still found below a matching entry branch and evaluates on its own branch timeframe', () => {
    const ind = makeInd();
    const ifBlocks = [
        { type: 'if', timeframe: '15m', conditions: [rsi('<', 30)], actions: [{ type: 'ENTER_LONG', params: {} }] },
        { type: 'if', timeframe: '1h', conditions: [rsi('>', 70)], actions: [{ type: 'EXIT_POSITION', params: {} }] },
    ];
    const exit = __test.findExitAction(ifBlocks, ind, 'bullish');
    assert.ok(exit, 'exit branch on 1h (RSI 80 > 70) is found while a 15m entry branch is above it');
});

test('BOT-28: block registry validates the optional per-block timeframe on filters / exit conditions', () => {
    const ok = registry.validateBlocks({
        filters: [rsi('<', 30, '1h')],
        ifBlocks: [{ type: 'if', conditions: [rsi('<', 30)], actions: [{ type: 'ENTER_LONG', params: {} }] }],
        exitConditions: [rsi('>', 70, '4h')],
    });
    assert.deepEqual(ok.errors, []);
    const bad = registry.validateBlocks({
        filters: [rsi('<', 30, '7h')],
        ifBlocks: [{ type: 'if', conditions: [rsi('<', 30)], actions: [{ type: 'ENTER_LONG', params: {} }] }],
        exitConditions: [],
    });
    assert.ok(bad.errors.some((e) => /Unknown timeframe "7h"/.test(e.message) && e.path === 'blocks.filters[0]'));
});
