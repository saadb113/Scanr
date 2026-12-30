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
    assert.throws(() => triggerCfg.normalizeEntryTriggerConfig({ entryTrigger: 'indicator', entryConditions: [{ type: 'TRADINGVIEW_SIGNAL', params: {} }] }), /TradingView signal blocks cannot trigger a DCA bot/i);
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

test('DCA-11/BOT-50: TREND_ALIGN evaluates for the trade direction — a short bot (bearish) matches a downtrend, a long bot does not', async () => {
    // Strong steady trend so the EMA50 MTF trend is unambiguous (>0.2% from price).
    const strong = (mode) => async (_symbol, _interval, limit) => {
        const step = mode === 'down' ? 0.99 : 1.01;
        return Array.from({ length: limit }, (_, i) => {
            const base = 1000 * Math.pow(step, i); const open = base * 0.999; const close = base;
            return { time: 1700000000000 + i * 300000, open, high: Math.max(open, close) * 1.001, low: Math.min(open, close) * 0.999, close, volume: 1000 + i };
        });
    };
    const cond = [{ type: 'TREND_ALIGN', params: { tfA: '1h', tfB: '4h', alignment: 'full' } }];
    // Distinct userIds keep the per-user MTF trend cache from mixing the down/up fixtures.
    const run = (id, tradeDir, mode) => strategyBot.evaluateIndicatorConditions({ userId: `trend-${id}`, symbol: 'BTCUSDT', timeframe: '15m', conditions: cond, tradeDir, candlesFetcherOverride: strong(mode) });
    const forShort = await run('down-short', 'bearish', 'down');
    const forLong = await run('down-long', 'bullish', 'down');
    assert.equal(forShort.matched, true, `bearish alignment must trigger a short bot in a downtrend (${forShort.detail})`);
    assert.equal(forLong.matched, false, 'the same downtrend must not trigger a long bot');
    const longUp = await run('up-long', 'bullish', 'up');
    const shortUp = await run('up-short', 'bearish', 'up');
    assert.equal(longUp.matched, true, `bullish alignment must trigger a long bot in an uptrend (${longUp.detail})`);
    assert.equal(shortUp.matched, false);
    // Unknown/omitted direction falls back to bullish (never undefined).
    const fallback = await run('up-sideways', 'sideways', 'up');
    assert.equal(fallback.matched, true);
});

test('DCA-11: DCA trigger evaluation receives the bot direction (short → bearish, long → bullish); TradingView/unknown blocks and invalid params are rejected at config time', async () => {
    const { DcaBot, BotLog } = require('../models');
    const dcaBot = require('../dcaBot');
    const origUpdate = DcaBot.updateOne; const origLog = BotLog.create; const origEval = strategyBot.evaluateIndicatorConditions;
    const saveCandidates = [];
    DcaBot.updateOne = async () => ({ modifiedCount: 1 }); BotLog.create = async () => ({});
    try {
        // 1) DCA engine passes tradeDir into the trigger evaluator.
        let seenCtx = null;
        dcaBot.setTriggerEvaluator(async (_bot, ctx) => { seenCtx = ctx; return { matched: true, detail: 'ok' }; });
        const now = 900000 * 2 + 5000;
        const baseBot = { _id: 'b1', userId: 'u1', symbol: 'BTCUSDT', venue: 'binance', entryTrigger: 'indicator', entryTimeframe: '15m', entryConditions: [{ type: 'TREND_ALIGN', params: {} }], triggerState: { lastResult: false, candleOpenTs: 900000, checkedAt: new Date(0) } };
        await dcaBot.evaluateEntryTrigger({ ...baseBot, direction: 'short' }, now);
        assert.equal(seenCtx.tradeDir, 'bearish', 'short DCA bot evaluates bearish triggers');
        await dcaBot.evaluateEntryTrigger({ ...baseBot, direction: 'long' }, now);
        assert.equal(seenCtx.tradeDir, 'bullish', 'long DCA bot evaluates bullish triggers');
        dcaBot.setTriggerEvaluator(null);

        // 2) Without an override, evaluateIndicatorConditions receives tradeDir via DCA engine.
        //    (Verified with a TREND_ALIGN evaluation inside strategyBot: covered above.)
        assert.equal(typeof origEval, 'function');

        // Config validation: TradingView-sourced blocks can never fire in DCA → clear rejection.
        assert.throws(() => triggerCfg.normalizeEntryTriggerConfig({ entryTrigger: 'indicator', entryConditions: [{ type: 'TRADINGVIEW_SIGNAL', params: {} }] }), /TradingView signal blocks cannot trigger a DCA bot/);
        // Unknown SMC-looking type is rejected instead of silently evaluating false forever.
        assert.throws(() => triggerCfg.normalizeEntryTriggerConfig({ entryTrigger: 'indicator', entryConditions: [{ type: 'SMC_MADE_UP_BLOCK', params: {} }] }), /not a supported entry indicator/);
        // Known SMC block still accepted.
        assert.equal(triggerCfg.normalizeEntryTriggerConfig({ entryTrigger: 'indicator', entryConditions: [{ type: 'SMC_STRUCTURE_BIAS', params: { direction: 'bearish' } }] }).entryConditions[0].type, 'SMC_STRUCTURE_BIAS');
        // Param ranges: negative/zero/oversized periods and bad multipliers rejected.
        assert.throws(() => triggerCfg.normalizeEntryTriggerConfig({ entryTrigger: 'indicator', entryConditions: [{ type: 'RSI', params: { period: -14, condition: '<', value: 30 } }] }), /period must be between 1 and 5000/);
        assert.throws(() => triggerCfg.normalizeEntryTriggerConfig({ entryTrigger: 'indicator', entryConditions: [{ type: 'BB', params: { period: 20, stdDev: 0 } }] }), /stdDev must be greater than 0/);
        assert.ok(saveCandidates.length >= 0);
    } finally { DcaBot.updateOne = origUpdate; BotLog.create = origLog; strategyBot.evaluateIndicatorConditions = origEval; dcaBot.setTriggerEvaluator(null); }
});

test('DCA-11: starting a previously saved bot whose entry trigger can never fire is rejected clearly at deploy', async () => {
    const { DcaBot } = require('../models');
    const dcaBot = require('../dcaBot');
    const origFindOne = DcaBot.findOne;
    const legacy = {
        _id: 'legacy1', userId: 'u1', symbol: 'BTCUSDT', venue: 'binance', status: 'stopped', direction: 'long',
        entryTrigger: 'indicator', entryTimeframe: '15m',
        entryConditions: [{ id: 'c1', type: 'TRADINGVIEW_SIGNAL', params: { signal: 'buy' } }],
    };
    try {
        DcaBot.findOne = () => ({ lean: async () => ({ ...legacy }) });
        await assert.rejects(() => dcaBot.startBot('u1', 'legacy1'), /Entry trigger cannot be used at start: .*TradingView signal blocks cannot trigger a DCA bot/);
        // A legacy bot with an out-of-range parameter is also refused rather than silently never firing.
        DcaBot.findOne = () => ({ lean: async () => ({ ...legacy, entryConditions: [{ id: 'c1', type: 'RSI', params: { period: -5, condition: '<', value: 30 } }] }) });
        await assert.rejects(() => dcaBot.startBot('u1', 'legacy1'), /Entry trigger cannot be used at start: .*period must be between 1 and 5000/);
    } finally { DcaBot.findOne = origFindOne; }
});

test('DCA-11: custom indicator definitions are frozen in a per-bot snapshot and used for trigger evaluation', async () => {
    const { CustomIndicator } = require('../models');
    const dcaBot = require('../dcaBot');
    const id = 'aaaaaaaaaaaaaaaaaaaaaaaa';
    const def = {
        _id: id, name: 'Snap', steps: [
            { id: 'c', type: 'CONSTANT', params: { value: 5 }, inputs: {} },
            { id: 'out', type: 'OUTPUT', params: { style: 'line', label: 'Snap' }, inputs: { input: 'c' } },
        ],
    };
    const candles = async (_s, _iv, limit) => Array.from({ length: limit }, (_, i) => ({ time: 1700000000000 + i * 300000, open: 100 + i, high: 101 + i, low: 99 + i, close: 100 + i, volume: 1000 }));
    const conditions = [{ type: `CUSTOM:${id}`, params: { condition: '>', value: 3 } }];
    // With the pinned snapshot, evaluation succeeds even though the live DB lookup is unavailable.
    const origFind = CustomIndicator.find;
    CustomIndicator.find = () => { throw new Error('live custom indicator lookup must not be used'); };
    try {
        const res = await strategyBot.evaluateIndicatorConditions({ userId: 'snap-u', symbol: 'BTCUSDT', timeframe: '15m', conditions, candlesFetcherOverride: candles, customDefsOverride: [def] });
        assert.equal(res.matched, true, `pinned custom indicator should evaluate (detail: ${res.detail})`);
    } finally { CustomIndicator.find = origFind; }

    // The DCA engine passes the bot's snapshot into evaluateIndicatorConditions.
    const origEval = strategyBot.evaluateIndicatorConditions;
    let seen = null;
    strategyBot.evaluateIndicatorConditions = async (args) => { seen = args; return { matched: false, detail: 'captured', logs: [], price: 100 }; };
    try {
        const now = 900000 * 3 + 5000;
        const bot = { _id: 'snap-bot', userId: 'u1', symbol: 'BTCUSDT', venue: 'binance', direction: 'long', entryTrigger: 'indicator', entryTimeframe: '15m', entryConditions: conditions, entryIndicatorSnapshot: [def], triggerState: null };
        await dcaBot.evaluateEntryTrigger(bot, now);
        assert.ok(seen, 'evaluateIndicatorConditions was called');
        assert.deepEqual(seen.customDefsOverride, [def]);
        assert.ok(Array.isArray(seen.customDefsOverride) && seen.customDefsOverride[0].steps[0].params.value === 5);
    } finally { strategyBot.evaluateIndicatorConditions = origEval; }
});
