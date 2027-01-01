'use strict';

// AI Copilot matrix: simulated model JSON envelopes (no live LLM key in this
// environment) run through the REAL copilot parser/normalizer extracted from
// StrategyAI.jsx, then builder-schema validation, deterministic-candle
// backtest, chart marker/series data, and Pine export. Beginner -> advanced,
// normal + SMC/FVG, strategies + indicators.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const bt = require('../strategyBacktest');
const { __test: bot } = require('../strategyBot');
const { validateBlocks } = require('../utils/blockRegistry');
const engine = require('../utils/customIndicators');

// ── Extract copilot normalizer + Pine generator from frontend source ──────
function loadCopilot() {
    const blocksSrc = fs.readFileSync(path.join(root, 'frontend/src/utils/strategyBlocks.js'), 'utf8')
        .replace(/^export const /gm, 'const ')
        .replace(/^export function /gm, 'function ');
    const riskSrc = fs.readFileSync(path.join(root, 'frontend/src/utils/aiProposalRisk.js'), 'utf8')
        .replace(/^export const /gm, 'const ')
        .replace(/^export function /gm, 'function ');
    let ai = fs.readFileSync(path.join(root, 'frontend/src/pages/StrategyAI.jsx'), 'utf8');
    ai = ai.slice(ai.indexOf('const BLOCK_SPEC'), ai.indexOf('function renderInline'));
    const strat = fs.readFileSync(path.join(root, 'frontend/src/pages/Strategy.jsx'), 'utf8');
    const reg = strat.slice(strat.indexOf('const CUSTOM_BLOCK_PREFIX'), strat.indexOf('const LIB_CATEGORIES'));
    const gen = strat.slice(strat.indexOf('function pineOp'), strat.indexOf('\nexport default function Strategy()'));
    const code = `${blocksSrc}\n${riskSrc}\n${ai}\n${reg}\n${gen}\n`
        + 'module.exports = { normalizeProposal, parseAssistantJson, blockSummary, SYSTEM_PROMPT, generatePineScript };';
    const mod = { exports: {} };
    // eslint-disable-next-line no-new-func
    new Function('module', 'exports', code)(mod, mod.exports);
    return mod.exports;
}
const copilot = loadCopilot();

// Simulate one chat turn: model envelope JSON -> parse -> normalize.
function chatProposal(proposal) {
    const envelope = JSON.stringify({ reply: 'Here is the draft.', suggestions: [], proposal });
    const parsed = copilot.parseAssistantJson(envelope);
    assert.ok(parsed, 'envelope parses');
    const normalized = copilot.normalizeProposal(parsed.proposal);
    assert.ok(normalized, 'proposal normalizes');
    return normalized;
}

// ── Deterministic candles ──────────────────────────────────────────────────
function waveCandles(n = 700, tf = '1h') {
    let p = 100; const out = [];
    for (let i = 0; i < n; i += 1) {
        const open = p;
        const drift = Math.sin(i / 11) * 1.6 + Math.sin(i / 31) * 0.9 + 0.03;
        const close = Math.max(5, open + drift);
        out.push({
            time: i * bt.TF_MS[tf], open,
            high: Math.max(open, close) + 0.6, low: Math.min(open, close) - 0.6,
            close, volume: 1000 + ((i * 37) % 900),
        });
        p = close;
    }
    return out;
}
function randomCandles(n = 900, tf = '15m', seed = 987654321) {
    let s = seed;
    const rand = () => { s = (1664525 * s + 1013904223) >>> 0; return s / 0x100000000; };
    const out = []; let price = 100;
    for (let i = 0; i < n; i += 1) {
        const open = price;
        const drift = Math.sin(i / 9) * 0.5 + (rand() - 0.5) * 1.6 + 0.02;
        const close = Math.max(5, open + drift);
        out.push({
            time: i * bt.TF_MS[tf], open,
            high: Math.max(open, close) + rand() * 1.1,
            low: Math.min(open, close) - rand() * 1.1,
            close, volume: 500 + rand() * 3000,
        });
        price = close;
    }
    return out;
}

function preparedFor(canvas, tf, candles, trendCandles4h = null) {
    const primary = { tf, ms: bt.TF_MS[tf], candles, snapshots: new Map() };
    const all = [...(canvas.filters || []), ...(canvas.exitConditions || [])];
    const collect = (list) => {
        for (const b of list || []) { all.push(...(b.conditions || []), ...(b.actions || [])); collect(b.children); }
    };
    collect(canvas.ifBlocks);
    const needed = bot.getNeededPeriods(all);
    const trendSeries = {};
    if (trendCandles4h) {
        trendSeries['4h'] = {
            candles: trendCandles4h, ms: bt.TF_MS['4h'],
            trend: bt.buildTrendSeries(trendCandles4h),
            legacyTrend: bt.buildLegacyTrendSeries(trendCandles4h),
        };
    }
    return {
        primaryTf: tf, primaryMs: bt.TF_MS[tf], primary,
        data: new Map([[tf, primary]]), signalTimeframes: [tf],
        filters: canvas.filters || [], ifBlocks: canvas.ifBlocks,
        exitConditions: canvas.exitConditions || [], trendSeries,
        startIndex: 250, emaPeriods: needed.emaPeriods || [], smaPeriods: needed.smaPeriods || [],
        indicatorParams: needed.indicatorParams || {}, atrPeriods: needed.atrPeriods || [],
        snapshotWindow: bt.snapshotWindowFor(all), warnings: [],
        candleCount: candles.length - 250, symbol: 'BTCUSDT',
    };
}

const enter = (direction, extra = {}) => ({
    type: 'ENTER_POSITION',
    params: {
        direction, sizeType: 'pct_capital', sizeValue: 2, leverage: 1, slPnl: 25, tpPnl: 50, ...extra,
    },
});
const branch = (type, timeframe, conditions, actions, children = []) => ({
    type, timeframe, conditions, actions, children,
});

async function runStrategy(raw, candles, trend4h = null) {
    const prop = chatProposal(raw);
    assert.equal(prop.kind, undefined, 'strategy proposal');
    const validation = validateBlocks(prop.canvas);
    assert.deepEqual(validation.errors, [], `builder schema: ${JSON.stringify(validation.errors)}`);
    const result = await bt.simulate(
        preparedFor(prop.canvas, prop.timeframe, candles, trend4h),
        { maxTradesPerDay: 1000 },
        {
            startBalance: 10000, riskPct: 1, feeRate: 0, slippageRate: 0, maxTradesPerDay: 1000,
        },
    );
    // Chart markers: every trade maps to real candles, exit not before entry.
    for (const trade of result.trades) {
        assert.ok(candles[trade.entryBar], 'entry marker on a candle');
        assert.ok(trade.exitBar >= trade.entryBar, 'exit marker after entry');
        assert.equal(trade.entryTime, candles[trade.entryBar].time);
    }
    const pine = copilot.generatePineScript(prop.name, prop.canvas);
    assert.match(pine, /\/\/@version=/, 'Pine export generated');
    return { prop, result, pine };
}
const condTypes = (prop) => prop.canvas.ifBlocks.flatMap((b) => b.conditions.map((c) => c.type));

// ── Strategies: beginner ───────────────────────────────────────────────────
test('copilot S1 beginner EMA 9/21 cross long/short', async () => {
    const { prop, result, pine } = await runStrategy({
        name: 'EMA Cross', pairs: ['BTCUSDT'], market: 'futures', timeframe: '1h',
        blocks: {
            filters: [],
            ifBlocks: [
                branch('if', '1h', [{ type: 'EMA_CROSS', params: { maType: 'EMA', fastPeriod: 9, slowPeriod: 21, direction: 'above', mode: 'cross' } }], [enter('long')]),
                branch('elseif', '1h', [{ type: 'EMA_CROSS', params: { maType: 'EMA', fastPeriod: 9, slowPeriod: 21, direction: 'below', mode: 'cross' } }], [enter('short')]),
            ],
            exitConditions: [],
        },
    }, waveCandles(700, '1h'));
    assert.deepEqual(condTypes(prop), ['EMA_CROSS', 'EMA_CROSS']);
    assert.equal(prop.canvas.ifBlocks[0].conditions[0].params.fastPeriod, 9);
    assert.equal(prop.canvas.ifBlocks[1].actions[0].params.direction, 'short');
    assert.ok(result.stats.totalTrades > 0);
    assert.ok(result.trades.some((t) => t.direction === 'LONG'));
    assert.ok(result.trades.some((t) => t.direction === 'SHORT'));
    assert.match(pine, /ta\.ema\(close, 9\)/);
});

test('copilot S2 beginner RSI mean reversion + exit condition', async () => {
    const { prop, result } = await runStrategy({
        name: 'RSI Mean Reversion', pairs: ['ETHUSDT'], market: 'spot', timeframe: '4h',
        blocks: {
            filters: [],
            ifBlocks: [
                branch('if', '4h', [{ type: 'RSI', params: { period: 14, condition: '<', value: 30 } }], [enter('long')]),
                branch('elseif', '4h', [{ type: 'RSI', params: { period: 14, condition: '>', value: 70 } }], [enter('short')]),
            ],
            exitConditions: [{ type: 'RSI', params: { period: 14, condition: '>', value: 55 } }],
        },
    }, waveCandles(700, '4h'));
    assert.equal(prop.pair, 'ETHUSDT');
    assert.equal(prop.canvas.exitConditions[0].params.value, 55);
    assert.ok(result.stats.totalTrades > 0);
    assert.ok(result.trades.some((t) => t.closeReason === 'exit-conditions'));
});

// ── Strategies: intermediate ───────────────────────────────────────────────
test('copilot S3 MACD cross with EMA200 trend filter', async () => {
    const { prop, result } = await runStrategy({
        name: 'MACD Trend', pairs: ['BTCUSDT'], market: 'futures', timeframe: '4h',
        blocks: {
            filters: [{ type: 'PRICE_EMA', params: { maType: 'EMA', period: 200, direction: 'above' } }],
            ifBlocks: [branch('if', '4h',
                [{ type: 'MACD_CROSS', params: { fastPeriod: 12, slowPeriod: 26, signalPeriod: 9, direction: 'bullish' } }],
                [enter('long', { leverage: 3 })])],
            exitConditions: [],
        },
    }, waveCandles(700, '4h'));
    assert.equal(prop.canvas.filters[0].type, 'PRICE_EMA');
    assert.ok(result.stats.totalTrades > 0);
    assert.ok(result.trades.every((t) => t.direction === 'LONG' && t.leverage === 3));
});

test('copilot S4 Donchian breakout with volume confirmation', async () => {
    const { prop, result } = await runStrategy({
        name: 'Breakout', pairs: ['SOLUSDT'], market: 'futures', timeframe: '1h',
        blocks: {
            filters: [],
            ifBlocks: [branch('if', '1h', [
                { type: 'DONCHIAN', params: { period: 20, condition: 'breakout_high' } },
                { type: 'VOLUME_SPIKE', params: { multiplier: 1.2 } },
            ], [enter('long')])],
            exitConditions: [],
        },
    }, randomCandles(900, '1h'));
    assert.deepEqual(condTypes(prop), ['DONCHIAN', 'VOLUME_SPIKE']);
    assert.ok(result.stats.totalTrades > 0, JSON.stringify(result.warnings));
    assert.ok(result.trades.every((t) => t.direction === 'LONG'));
});

// ── Strategies: advanced ───────────────────────────────────────────────────
test('copilot S5 multi-timeframe trend filter + RSI cross entry', async () => {
    const candles = waveCandles(700, '15m');
    const end = candles.at(-1).time;
    const trend4h = []; let p = 50;
    for (let i = 0; i < 220; i += 1) {
        const open = p; p *= 1.004;
        trend4h.push({
            time: end - (219 - i) * bt.TF_MS['4h'], open,
            high: p * 1.001, low: open * 0.999, close: p, volume: 1000,
        });
    }
    const { prop, result } = await runStrategy({
        name: 'MTF RSI', pairs: ['BTCUSDT'], market: 'futures', timeframe: '15m',
        blocks: {
            filters: [{ type: 'TREND_MTF', params: { timeframe: '4h', direction: 'bullish' } }],
            ifBlocks: [branch('if', '15m',
                [{ type: 'RSI_CROSS', params: { period: 14, level: 50, direction: 'cross_above' } }],
                [enter('long')])],
            exitConditions: [],
        },
    }, candles, trend4h);
    assert.equal(prop.canvas.filters[0].params.timeframe, '4h');
    assert.ok(result.stats.totalTrades > 0);
});

test('copilot S6 SMC structure bias filter + price in bullish FVG', async () => {
    const { prop, result, pine } = await runStrategy({
        name: 'SMC FVG', pairs: ['BTCUSDT'], market: 'futures', timeframe: '15m',
        blocks: {
            filters: [{ type: 'SMC_STRUCTURE_BIAS', params: { bias: 'bullish', strength: 2 } }],
            ifBlocks: [branch('if', '15m',
                [{ type: 'SMC_FVG_PRICE', params: { direction: 'bullish' } }],
                [enter('long')])],
            exitConditions: [],
        },
    }, randomCandles(900, '15m'));
    assert.deepEqual(condTypes(prop), ['SMC_FVG_PRICE']);
    assert.ok(result.stats.totalTrades > 0);
    assert.match(pine, /WARNING: UNSUPPORTED in Pine export/, 'SMC Pine gap is honest');
});

test('copilot S7 SMC liquidity sweep / order block in discount', async () => {
    const { prop, result } = await runStrategy({
        name: 'SMC Sweep OB', pairs: ['BTCUSDT'], market: 'futures', timeframe: '15m',
        blocks: {
            filters: [{ type: 'SMC_PREMIUM_DISCOUNT', params: { zone: 'discount', strength: 2 } }],
            ifBlocks: [
                branch('if', '15m', [{ type: 'SMC_LIQUIDITY_SWEEP', params: { direction: 'bullish', strength: 2 } }], [enter('long')]),
                branch('elseif', '15m', [{ type: 'SMC_PRICE_IN_OB', params: { direction: 'bullish' } }], [enter('long')]),
            ],
            exitConditions: [],
        },
    }, randomCandles(900, '15m'));
    assert.deepEqual(condTypes(prop), ['SMC_LIQUIDITY_SWEEP', 'SMC_PRICE_IN_OB']);
    assert.ok(result.stats.totalTrades > 0);
});

test('copilot S8 SMC bearish CHoCH with risk_pct + ATR stop + RR target', async () => {
    const { prop, result } = await runStrategy({
        name: 'CHoCH Risk', pairs: ['BTCUSDT'], market: 'futures', timeframe: '15m',
        blocks: {
            filters: [],
            ifBlocks: [branch('if', '15m',
                [{ type: 'SMC_CHOCH', params: { direction: 'bearish', strength: 2 } }],
                [enter('short', {
                    sizeType: 'risk_pct', sizeValue: 1, leverage: 5,
                    stopMode: 'atr', atrPeriod: 14, atrMult: 2, tpMode: 'rr', tpRr: 2.5,
                })])],
            exitConditions: [],
        },
    }, randomCandles(900, '15m'));
    const action = prop.canvas.ifBlocks[0].actions[0].params;
    assert.equal(action.sizeType, 'risk_pct');
    assert.equal(action.stopMode, 'atr');
    assert.equal(action.tpRr, 2.5);
    assert.ok(result.stats.totalTrades > 0);
    assert.ok(result.trades.every((t) => t.direction === 'SHORT'));
    for (const t of result.trades) {
        if (t.sl != null && t.tp != null) {
            const rr = Math.abs(t.entryPrice - t.tp) / Math.abs(t.sl - t.entryPrice);
            assert.ok(Math.abs(rr - 2.5) < 0.05, `RR ${rr}`);
        }
    }
});

test('copilot S9 nested IF gate + ELSE alert branch validates and runs', async () => {
    const { prop, result } = await runStrategy({
        name: 'Nested Else', pairs: ['BTCUSDT'], market: 'spot', timeframe: '1h',
        blocks: {
            filters: [],
            ifBlocks: [
                branch('if', '1h',
                    [{ type: 'RSI', params: { period: 14, condition: '<', value: 35 } }],
                    [],
                    [branch('if', '1h',
                        [{ type: 'MACD_HIST', params: { fastPeriod: 12, slowPeriod: 26, signalPeriod: 9, condition: 'above' } }],
                        [enter('long')])]),
                branch('else', '1h', [], [{ type: 'ALERT_ONLY', params: {} }]),
            ],
            exitConditions: [],
        },
    }, waveCandles(700, '1h'));
    assert.equal(prop.canvas.ifBlocks[0].children[0].actions[0].type, 'ENTER_POSITION');
    assert.ok(result.stats.totalTrades > 0);
});

// ── Indicators ─────────────────────────────────────────────────────────────
function runIndicator(raw, candles = waveCandles(400, '1h')) {
    const prop = chatProposal(raw);
    assert.equal(prop.kind, 'indicator');
    const validation = engine.validateSteps(prop.steps);
    assert.equal(validation.ok, true, JSON.stringify(validation.errors));
    const secs = candles.map((c) => ({ ...c, time: c.time / 1000 }));
    const computed = engine.computeIndicator({ name: prop.name, steps: prop.steps }, secs);
    const pine = engine.generatePine({ name: prop.name, steps: prop.steps });
    assert.match(pine, /\/\/@version=6/);
    return { prop, computed, pine };
}

test('copilot I1 smoothed RSI oscillator', () => {
    const { computed } = runIndicator({
        kind: 'indicator', name: 'Smooth RSI', description: 'RSI14 smoothed',
        steps: [
            { id: 's1', type: 'BUILTIN', params: { indicator: 'RSI', period: 14 } },
            { id: 's2', type: 'EMA', params: { period: 3 }, inputs: { input: 's1' } },
            { id: 's3', type: 'OUTPUT', params: { style: 'oscillator', label: 'Smooth RSI', min: 0, max: 100 }, inputs: { input: 's2' } },
        ],
    });
    assert.equal(computed.style, 'oscillator');
    assert.ok(computed.series.length > 300);
    assert.ok(computed.values.at(-1) >= 0 && computed.values.at(-1) <= 100);
});

test('copilot I2 MACD histogram via macdOutput selector', () => {
    const { computed, pine } = runIndicator({
        kind: 'indicator', name: 'MACD Hist',
        steps: [
            { id: 's1', type: 'BUILTIN', params: { indicator: 'MACD', fast: 12, slow: 26, signal: 9, macdOutput: 'histogram' } },
            { id: 's2', type: 'OUTPUT', params: { style: 'histogram', label: 'MACD Hist' }, inputs: { input: 's1' } },
        ],
    });
    assert.equal(computed.style, 'histogram');
    assert.ok(computed.series.length > 300);
    assert.match(pine, /macd_1 =/);
});

test('copilot I3 EMA channel band', () => {
    const { computed } = runIndicator({
        kind: 'indicator', name: 'EMA Channel',
        steps: [
            { id: 's1', type: 'INPUT', params: { source: 'close' } },
            { id: 's2', type: 'EMA', params: { period: 20 }, inputs: { input: 's1' } },
            { id: 's3', type: 'CONSTANT', params: { value: 1.02 } },
            { id: 's4', type: 'MULTIPLY', params: {}, inputs: { a: 's2', b: 's3' } },
            { id: 's5', type: 'CONSTANT', params: { value: 0.98 } },
            { id: 's6', type: 'MULTIPLY', params: {}, inputs: { a: 's2', b: 's5' } },
            { id: 's7', type: 'OUTPUT', params: { style: 'band', label: 'EMA Channel' }, inputs: { upper: 's4', lower: 's6' } },
        ],
    });
    assert.equal(computed.style, 'band');
    assert.ok(computed.band.upper.series.length > 300);
    assert.ok(computed.band.upper.values.at(-1) > computed.band.lower.values.at(-1));
});

test('copilot I4 SMC FVG zone indicator (chart rectangles)', () => {
    const { prop, computed, pine } = runIndicator({
        kind: 'indicator', name: 'FVG Zones',
        steps: [
            { id: 's1', type: 'SMC_FVG', params: { minGapMode: 'atr', minGap: 0.1, fillPct: 100 } },
            { id: 's2', type: 'OUTPUT', params: { style: 'zone', label: 'FVG', projection: 'inZone' }, inputs: { input: 's1' } },
        ],
    }, randomCandles(900, '15m'));
    assert.deepEqual(prop.steps.map((s) => s.type), ['SMC_FVG', 'OUTPUT']);
    assert.equal(computed.style, 'zone');
    assert.ok(computed.zones.length > 0, 'FVG zones for chart');
    assert.ok(computed.zones.every((z) => z.topPrice > z.bottomPrice));
    assert.match(pine, /na/, 'SMC Pine stub is honest, not fake');
});

test('copilot I5 SMC BOS signal + I6 order-block zone', () => {
    const bos = runIndicator({
        kind: 'indicator', name: 'BOS Signal',
        steps: [
            { id: 's1', type: 'SMC_SWING', params: { strength: 2 } },
            { id: 's2', type: 'SMC_BOS', params: { event: 'bos', direction: 'bullish' }, inputs: { structure: 's1' } },
            { id: 's3', type: 'OUTPUT', params: { style: 'histogram', label: 'BOS' }, inputs: { input: 's2' } },
        ],
    }, randomCandles(900, '15m'));
    assert.ok(bos.computed.values.some((v) => v === 1), 'BOS events fire');
    const ob = runIndicator({
        kind: 'indicator', name: 'OB Zones',
        steps: [
            { id: 's1', type: 'SMC_OB', params: { impulseMult: 1.5, lookaheadBars: 2 } },
            { id: 's2', type: 'OUTPUT', params: { style: 'zone', label: 'OB', projection: 'activeCount' }, inputs: { input: 's1' } },
        ],
    }, randomCandles(900, '15m'));
    assert.equal(ob.computed.style, 'zone');
    assert.ok(ob.computed.zones.length > 0, 'OB zones for chart');
});

// ── Prompt / wiring guards ─────────────────────────────────────────────────
test('copilot prompt teaches SMC indicator vocabulary + output selectors', () => {
    for (const token of ['SMC_FVG', 'SMC_OB', 'SMC_SWING', 'SMC_ZONE_ENTER', 'SMC_BOS',
        'SMC_SWEEP', 'SMC_PREMIUM_DISCOUNT', 'macdOutput', 'bbOutput', '"zone"']) {
        assert.ok(copilot.SYSTEM_PROMPT.includes(token), `prompt missing ${token}`);
    }
    const ai = fs.readFileSync(path.join(root, 'frontend/src/pages/StrategyAI.jsx'), 'utf8');
    assert.match(ai, /let proposal = null;/, 'build() catch can read proposal');
    assert.match(ai, /proposal\?\.kind === 'indicator'/);
});

test('copilot synonyms never flip intent; context shape keeps filters/exits', () => {
    const prop = chatProposal({
        name: 'Synonyms', pairs: ['BTCUSDT'], timeframe: '1 hour',
        filters: [{ type: 'PRICE_EMA', params: { maType: 'EMA', period: 200, direction: 'above' } }],
        exitConditions: [{ type: 'RSI', params: { period: 14, condition: 'above', value: 60 } }],
        ifBlocks: [
            branch('if', '1h', [{ type: 'RSI', params: { period: 14, condition: 'below', value: 30 } }],
                [{ type: 'ENTER_POSITION', params: { direction: 'buy', sizeType: 'fixed', sizeValue: 500, leverage: 1, stopMode: 'percentage', slPct: 2, tpMode: 'r_multiple', tpRr: 2 } }]),
            branch('elseif', '1h', [{ type: 'RSI', params: { period: 14, condition: 'above', value: 70 } }],
                [{ type: 'ENTER_POSITION', params: { direction: 'sell', sizeType: 'pct_capital', sizeValue: 2, leverage: 1, slPnl: 25, tpPnl: 50 } }]),
            // elseif whose only condition is invalid must be dropped, not
            // converted into an unconditional else.
            branch('elseif', '1h', [{ type: 'NOPE_BLOCK', params: {} }], [enter('long')]),
        ],
    });
    assert.equal(prop.timeframe, '1h');
    assert.equal(prop.canvas.filters.length, 1, 'top-level filters kept');
    assert.equal(prop.canvas.exitConditions[0].params.condition, '>');
    assert.equal(prop.canvas.ifBlocks.length, 2, 'invalid elseif dropped');
    assert.equal(prop.canvas.ifBlocks[0].conditions[0].params.condition, '<');
    const first = prop.canvas.ifBlocks[0].actions[0].params;
    assert.equal(first.direction, 'long');
    assert.equal(first.sizeType, 'fixed_usdt');
    assert.equal(first.stopMode, 'percent');
    assert.equal(first.tpMode, 'rr');
    assert.equal(prop.canvas.ifBlocks[1].actions[0].params.direction, 'short');
    assert.deepEqual(validateBlocks(prop.canvas).errors, []);
});

test('copilot indicator: unknown steps do not eat the 20-step cap; one OUTPUT', () => {
    const junk = Array.from({ length: 5 }, (_, i) => ({ id: `j${i}`, type: 'WIDGET', params: {} }));
    const prop = chatProposal({
        kind: 'indicator', name: 'Cap Test',
        steps: [
            ...junk,
            { id: 's1', type: 'INPUT', params: { source: 'close' } },
            { id: 's2', type: 'OUTPUT', params: { style: 'line', label: 'early' }, inputs: { input: 's1' } },
            { id: 's3', type: 'EMA', params: { period: 10 }, inputs: { input: 's1' } },
            { id: 's4', type: 'OUTPUT', params: { style: 'line', label: 'final' }, inputs: { input: 's3' } },
        ],
    });
    assert.deepEqual(prop.steps.map((s) => s.type), ['INPUT', 'EMA', 'OUTPUT']);
    assert.equal(prop.steps.at(-1).params.label, 'final');
    assert.equal(engine.validateSteps(prop.steps).ok, true);
});
