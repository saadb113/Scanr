'use strict';

// DCA bot indicator entry-trigger: config validation + real indicator evaluation
// against deterministic synthetic candles (the same engine strategies use).

const test = require('node:test');
const assert = require('node:assert/strict');
const triggerCfg = require('../utils/dcaTrigger');
const strategyBot = require('../strategyBot');

// Synthesize `limit` candles in a steady uptrend or downtrend. The indicator
// engine drops the last (still open) candle, so the trend is always present in
// the closed-candle snapshot it evaluates.
function makeCandles(limit, mode) {
    const out = [];
    const n = Number(limit) || 500;
    const start = 1700000000000;
    for (let i = 0; i < n; i += 1) {
        // Accelerating curve so MACD's histogram is clearly signed in each direction.
        const base = mode === 'down' ? 5000 - i * i * 0.002 : 100 + i * i * 0.002;
        const open = base - 0.1;
        const close = base + 0.15;
        out.push({
            time: start + i * 300000, open, high: Math.max(open, close) + 0.25, low: Math.min(open, close) - 0.25,
            close, volume: 1000 + i,
        });
    }
    return out;
}
function fetcherFor(state) {
    return async (_symbol, _interval, limit) => makeCandles(limit, state.mode);
}
const evaluate = (conditions, state, timeframe = '15m') => strategyBot.evaluateIndicatorConditions({
    userId: 'test-user', symbol: 'BTCUSDT', timeframe, conditions, candlesFetcherOverride: fetcherFor(state),
});

test('normalizeEntryTriggerConfig: defaults to Immediate and ignores leftover conditions', () => {
    const cfg = triggerCfg.normalizeEntryTriggerConfig({});
    assert.deepEqual(cfg, { entryTrigger: 'immediate', entryTimeframe: '15m', entryConditions: [] });
    const cfg2 = triggerCfg.normalizeEntryTriggerConfig({ entryTrigger: 'immediate', entryConditions: [{ type: 'RSI', params: { period: 14, condition: '<', value: 30 } }] });
    assert.equal(cfg2.entryTrigger, 'immediate');
    assert.deepEqual(cfg2.entryConditions, []);
    const cfg3 = triggerCfg.normalizeEntryTriggerConfig({ entryTrigger: 'bogus' });
    assert.equal(cfg3.entryTrigger, 'immediate');
});

test('normalizeEntryTriggerConfig: accepts indicator conditions with timeframe, labels and sanitized params', () => {
    const cfg = triggerCfg.normalizeEntryTriggerConfig({
        entryTrigger: 'indicator',
        entryTimeframe: '1h',
        entryConditions: [
            { id: 'c1', type: 'RSI', params: { period: 14, condition: '<', value: 30, junk: { nested: true }, badKey: 'x' }, label: 'RSI Value', summary: 'RSI(14) is below 30' },
            { type: 'CUSTOM:ABCDEF0123456789ABCDEF01', params: { condition: 'cross_above', value: 12.5 } },
            { type: 'SMC_BOS', params: { direction: 'bullish', strength: 2 } },
            { type: 'PRICE_EMA', params: { maType: 'EMA', period: 200, direction: 'above' } },
        ],
    });
    assert.equal(cfg.entryTrigger, 'indicator');
    assert.equal(cfg.entryTimeframe, '1h');
    assert.equal(cfg.entryConditions.length, 4);
    assert.deepEqual(cfg.entryConditions[0], { id: 'c1', type: 'RSI', params: { period: 14, condition: '<', value: 30, badKey: 'x' }, label: 'RSI Value', summary: 'RSI(14) is below 30' });
    assert.equal(cfg.entryConditions[1].type, 'CUSTOM:ABCDEF0123456789ABCDEF01');
    assert.equal(cfg.entryConditions[1].id, 'cond_2');
    assert.equal(cfg.entryConditions[2].type, 'SMC_BOS');
    assert.equal(cfg.entryConditions[3].params.period, 200);
    assert.deepEqual(triggerCfg.customIndicatorIdsFromConditions(cfg.entryConditions), ['abcdef0123456789abcdef01']);
});

test('normalizeEntryTriggerConfig: timeframe falls back to 15m when unknown', () => {
    const cfg = triggerCfg.normalizeEntryTriggerConfig({ entryTrigger: 'indicator', entryTimeframe: '7m', entryConditions: [{ type: 'RSI', params: {} }] });
    assert.equal(cfg.entryTimeframe, '15m');
});

test('normalizeEntryTriggerConfig: rejects indicator mode without conditions, unsupported blocks and malformed custom ids', () => {
    assert.throws(() => triggerCfg.normalizeEntryTriggerConfig({ entryTrigger: 'indicator', entryConditions: [] }), /at least one indicator condition/i);
    assert.throws(() => triggerCfg.normalizeEntryTriggerConfig({ entryTrigger: 'indicator', entryTimeframe: '15m' }), /at least one indicator condition/i);
    assert.throws(() => triggerCfg.normalizeEntryTriggerConfig({ entryTrigger: 'indicator', entryConditions: [{ type: 'TRADING_HOURS', params: {} }] }), /not a supported entry indicator/i);
    assert.throws(() => triggerCfg.normalizeEntryTriggerConfig({ entryTrigger: 'indicator', entryConditions: [{ type: 'TRADINGVIEW_SIGNAL', params: {} }] }), /not a supported entry indicator/i);
    assert.throws(() => triggerCfg.normalizeEntryTriggerConfig({ entryTrigger: 'indicator', entryConditions: [{ type: 'CUSTOM:not-an-id', params: {} }] }), /not a supported entry indicator/i);
    assert.throws(() => triggerCfg.normalizeEntryTriggerConfig({ entryTrigger: 'indicator', entryConditions: [{ type: 'ENTER_LONG', params: {} }] }), /not a supported entry indicator/i);
    const many = Array.from({ length: 13 }, (_, i) => ({ type: 'RSI', params: { period: 14 + i } }));
    assert.throws(() => triggerCfg.normalizeEntryTriggerConfig({ entryTrigger: 'indicator', entryConditions: many }), /maximum of 12/i);
});

test('currentTriggerCandleOpenTs buckets time into the open time of the candle in progress', () => {
    const t = Date.UTC(2026, 11, 28, 21, 47, 30);
    assert.equal(triggerCfg.currentTriggerCandleOpenTs(t, '15m'), Date.UTC(2026, 11, 28, 21, 45, 0));
    assert.equal(triggerCfg.currentTriggerCandleOpenTs(t, '1h'), Date.UTC(2026, 11, 28, 21, 0, 0));
    assert.equal(triggerCfg.currentTriggerCandleOpenTs(t + 15 * 60000, '15m'), Date.UTC(2026, 11, 28, 22, 0, 0));
    assert.equal(triggerCfg.triggerTimeframeMs('4h'), 4 * 3600000);
    assert.equal(triggerCfg.triggerTimeframeMs('nonsense'), 15 * 60000);
});

test('evaluateIndicatorConditions: RSI above/below thresholds flip with the trend (real engine)', async () => {
    const state = { mode: 'up' };
    const above = [{ id: 'c1', type: 'RSI', params: { period: 14, condition: '>', value: 70 } }];
    const below = [{ id: 'c2', type: 'RSI', params: { period: 14, condition: '<', value: 30 } }];
    const up = await evaluate(above, state);
    assert.equal(up.matched, true);
    assert.match(up.detail, /RSI\(14\)/);
    assert.ok(up.logs.some((l) => l.includes('✓')));
    assert.ok(up.price > 0);
    assert.equal((await evaluate(below, state)).matched, false);
    state.mode = 'down';
    assert.equal((await evaluate(above, state)).matched, false);
    assert.equal((await evaluate(below, state)).matched, true);
});

test('evaluateIndicatorConditions: RSI_CROSS, MA_CROSS, PRICE_EMA, MACD_HIST and TREND_4H evaluate on the same snapshot', async () => {
    const state = { mode: 'up' };
    assert.equal((await evaluate([{ type: 'RSI_CROSS', params: { period: 14, level: 50, direction: 'cross_above' } }], state)).matched, false, 'steady uptrend is above 50 but not crossing it now');
    assert.equal((await evaluate([{ type: 'EMA_CROSS', params: { maType: 'EMA', fastPeriod: 5, slowPeriod: 20, direction: 'above' } }], state)).matched, true);
    assert.equal((await evaluate([{ type: 'PRICE_EMA', params: { maType: 'EMA', period: 200, direction: 'above' } }], state)).matched, true);
    assert.equal((await evaluate([{ type: 'MACD_HIST', params: { condition: 'above' } }], state)).matched, true);
    assert.equal((await evaluate([{ type: 'TREND_4H', params: { direction: 'bullish' } }], state)).matched, true);
    state.mode = 'down';
    assert.equal((await evaluate([{ type: 'EMA_CROSS', params: { maType: 'EMA', fastPeriod: 5, slowPeriod: 20, direction: 'above' } }], state)).matched, false);
    assert.equal((await evaluate([{ type: 'PRICE_EMA', params: { maType: 'EMA', period: 200, direction: 'above' } }], state)).matched, false);
    assert.equal((await evaluate([{ type: 'MACD_HIST', params: { condition: 'above' } }], state)).matched, false);
    assert.equal((await evaluate([{ type: 'TREND_4H', params: { direction: 'bullish' } }], state)).matched, false);
    assert.equal((await evaluate([{ type: 'EMA_CROSS', params: { maType: 'EMA', fastPeriod: 5, slowPeriod: 20, direction: 'below' } }], state)).matched, true);
});

test('evaluateIndicatorConditions: multiple conditions are combined with AND', async () => {
    const state = { mode: 'up' };
    const both = [
        { type: 'RSI', params: { period: 14, condition: '>', value: 70 } },
        { type: 'PRICE_EMA', params: { maType: 'EMA', period: 100, direction: 'above' } },
    ];
    const r1 = await evaluate(both, state);
    assert.equal(r1.matched, true);
    assert.match(r1.detail, / AND /);
    const impossible = [
        { type: 'RSI', params: { period: 14, condition: '>', value: 70 } },
        { type: 'RSI', params: { period: 14, condition: '<', value: 30 } },
    ];
    assert.equal((await evaluate(impossible, state)).matched, false);
    state.mode = 'down';
    assert.equal((await evaluate(both, state)).matched, false);
});

test('evaluateIndicatorConditions: timeframes are evaluated on the requested candle size', async () => {
    // Use a fetcher that records the interval it was asked for and serves very
    // different trends per interval: 15m falls, 1h rises.
    const calls = [];
    const fetcher = async (_symbol, interval, limit) => {
        calls.push(interval);
        return makeCandles(limit, interval === '1h' ? 'up' : 'down');
    };
    const cond = [{ type: 'RSI', params: { period: 14, condition: '>', value: 70 } }];
    const on15 = await strategyBot.evaluateIndicatorConditions({ userId: 'u', symbol: 'BTCUSDT', timeframe: '15m', conditions: cond, candlesFetcherOverride: fetcher });
    const on1h = await strategyBot.evaluateIndicatorConditions({ userId: 'u', symbol: 'BTCUSDT', timeframe: '1h', conditions: cond, candlesFetcherOverride: fetcher });
    assert.equal(on15.matched, false);
    assert.equal(on1h.matched, true);
    assert.ok(calls.includes('15m') && calls.includes('1h'));
});

test('evaluateIndicatorConditions: empty conditions are safely false', async () => {
    const res = await strategyBot.evaluateIndicatorConditions({ userId: 'u', symbol: 'BTCUSDT', timeframe: '15m', conditions: [] });
    assert.equal(res.matched, false);
    assert.match(res.detail, /No entry conditions/);
});
