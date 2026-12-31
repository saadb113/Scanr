'use strict';

// Regression tests for the 7 block-calculation audit fixes (Dec 2026):
//  1. FVG min-gap filter rejects gaps while ATR is still warming up
//  2. Stochastic flat window = 50 in both builders
//  3. MFI flat window = 50 in both builders (never null)
//  4. Single shared TradingView-exact Supertrend series for both builders
//  5. No Supertrend flip on the first computable bar
//  6. Strategy BB block has a configurable std-dev multiplier (default 2)
//  7. compareValue "=" has an absolute tolerance floor around zero

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const utils = require('../utils/indicators');
const engine = require('../utils/customIndicators');
const smc = require('../utils/smc');
const strategyBot = require('../strategyBot');

const { evaluateBlock } = strategyBot.__test;

const STEP_MS = 60000;

function builtinPipeline(indicator, params = {}, out = {}) {
  return {
    name: 'Calc Fix Test',
    steps: [
      { id: 'b', type: 'BUILTIN', params: { indicator, ...params }, inputs: {} },
      { id: 'o', type: 'OUTPUT', params: { style: 'oscillator', label: 'Test', ...out }, inputs: { input: 'b' } },
    ],
  };
}

function makeCandles(count, seed = 20261225) {
  let s = seed >>> 0;
  const rand = () => { s = (1664525 * s + 1013904223) >>> 0; return s / 0x100000000; };
  const out = [];
  let price = 100;
  for (let i = 0; i < count; i += 1) {
    const open = price;
    const drift = Math.sin(i / 9) * 0.55 + (rand() - 0.5) * 1.7;
    const close = Math.max(5, open + drift);
    const high = Math.max(open, close) + rand() * 1.2;
    const low = Math.min(open, close) - rand() * 1.2;
    out.push({ time: 1700000000000 + i * STEP_MS, open, high, low, close, volume: 500 + rand() * 3000 });
    price = close;
  }
  return out;
}

function flatCandles(count = 40, price = 100) {
  return Array.from({ length: count }, (_, i) => ({
    time: 1700000000000 + i * STEP_MS, open: price, high: price, low: price, close: price, volume: 100,
  }));
}

function approx(a, b, msg) {
  assert.ok(a != null && b != null && Math.abs(a - b) < 1e-9, `${msg}: ${a} vs ${b}`);
}

// ���� Fix 1 ��������������������������������������������������������������������������������������������������������������������������������

test('Fix 1 � FVG min-gap (ATR) rejects micro-gaps during ATR warm-up', () => {
  // 6 bars, ATR(14) not ready yet. Gap = 10.05 �� 10.00 = 0.05 (tiny).
  const rows = [
    [9.0, 10.0, 8.0, 9.5],
    [10.0, 10.5, 9.8, 10.2],
    [10.2, 10.6, 10.05, 10.4], // high[0]=10.0 < low[2]=10.05 �  gap at bar 2
    [10.4, 10.7, 10.1, 10.5],
    [10.5, 10.8, 10.2, 10.6],
    [10.6, 10.9, 10.3, 10.7],
  ];
  const candles = rows.map((r, i) => ({ time: 1700000000000 + i * STEP_MS, open: r[0], high: r[1], low: r[2], close: r[3], volume: 1000 }));
  // Warm-up: ATR(14) is null for every bar of this short array.
  const atr = smc.atrArray(candles, 14);
  assert.ok(atr.every((v) => v == null), 'ATR must still be warming up');
  // With the filter on, nothing is created while ATR is unavailable.
  const filtered = smc.detectFVG(candles, { minGapMode: 'atr', minGap: 0.1, atrPeriod: 14 });
  assert.equal(filtered.zones.filter((z) => z.kind === 'fvg' && z.direction === 'bullish').length, 0, 'no FVG during ATR warm-up when min gap uses ATR');
  // Control: minGap 0 (no filter) still detects the same gap.
  const unfiltered = smc.detectFVG(candles, { minGapMode: 'atr', minGap: 0, atrPeriod: 14 });
  assert.equal(unfiltered.zones.filter((z) => z.kind === 'fvg' && z.direction === 'bullish').length, 1, 'control: gap exists when filter is disabled');
  // And with a long prelude (ATR ready) the same tiny gap is filtered by 0.1�ATR.
  const preludeRows = Array.from({ length: 20 }, () => [10, 10.4, 9.6, 10]);
  const shiftedRows = [...preludeRows, ...rows];
  const long = shiftedRows.map((r, i) => ({ time: 1700000000000 + i * STEP_MS, open: r[0], high: r[1], low: r[2], close: r[3], volume: 1000 }));
  const late = smc.detectFVG(long, { minGapMode: 'atr', minGap: 0.1, atrPeriod: 14 });
  const gapStartTime = long[20 + 1].time;
  // With ATR �0� 0.7 the 0.05 gap is far below 0.1�ATR �  still rejected.
  assert.equal(late.zones.filter((z) => z.startTime === gapStartTime).length, 0, 'micro-gap filtered once ATR is available');
  const lateLoose = smc.detectFVG(long, { minGapMode: 'atr', minGap: 0.01, atrPeriod: 14 });
  assert.equal(lateLoose.zones.filter((z) => z.startTime === gapStartTime).length, 1, 'control: tiny min gap keeps it once ATR is ready');
});

// ���� Fix 2 ��������������������������������������������������������������������������������������������������������������������������������

test('Fix 2 — Stochastic flat window returns null in custom indicator and native strategy block [STRAT-01]', () => {
  const flat = flatCandles(40);
  const custom = engine.computeIndicator(builtinPipeline('Stochastic', { k: 14, d: 3 }), flat);
  const last = custom.values.at(-1);
  assert.equal(last, null, 'custom BUILTIN Stochastic must be null on a flat window (no sentinel)');
  assert.ok(custom.values.slice(-10).every((v) => v === null), 'flat window stays null after warm-up');

  const native = utils.calcStochastic(flat, 14, 3);
  assert.equal(native.d, null);
  assert.equal(native.k, null);
  assert.equal(last, native.d, 'custom and native agree');

  const ind = { price: 100, stoch: native, indicatorParams: { stochKPeriod: 14, stochDPeriod: 3 }, _logMsgs: [] };
  // Null never satisfies a condition.
  assert.equal(evaluateBlock({ type: 'STOCHASTIC', params: { kPeriod: 14, dPeriod: 3, condition: 'k_below', value: 60 } }, ind), false);
  assert.equal(evaluateBlock({ type: 'STOCHASTIC', params: { kPeriod: 14, dPeriod: 3, condition: 'k_above', value: 60 } }, ind), false);
  assert.equal(evaluateBlock({ type: 'STOCHASTIC', params: { kPeriod: 14, dPeriod: 3, condition: 'kd_both_above', value: 60 } }, ind), false);
});

// ���� Fix 3 ��������������������������������������������������������������������������������������������������������������������������������

test('Fix 3 — MFI flat window returns null in custom indicator and native strategy block [STRAT-01]', () => {
  const flat = flatCandles(40);
  const custom = engine.computeIndicator(builtinPipeline('MFI', { period: 14 }), flat);
  const last = custom.values.at(-1);
  assert.equal(last, null, 'custom BUILTIN MFI must be null on a flat window (no sentinel)');
  assert.ok(custom.values.slice(-10).every((v) => v === null), 'flat window stays null after warm-up');

  const native = utils.calcMFI(flat, 14);
  assert.equal(native.value, null);
  assert.equal(last, native.value, 'custom and native agree');

  const ind = { price: 100, mfi: native, indicatorParams: { mfiPeriod: 14 }, _logMsgs: [] };
  assert.equal(evaluateBlock({ type: 'MFI', params: { period: 14, condition: 'above', value: 40 } }, ind), false);
  assert.equal(evaluateBlock({ type: 'MFI', params: { period: 14, condition: 'below', value: 40 } }, ind), false);
});

// ���� Fix 4 ��������������������������������������������������������������������������������������������������������������������������������

test('Fix 4 � one shared TradingView-exact Supertrend series drives custom indicator and native block at every bar', () => {
  const candles = makeCandles(260);
  const shared = utils.calcSupertrendSeries(candles, 10, 3);
  assert.ok(shared.firstValidBar >= 0, 'series computed');
  const custom = engine.computeIndicator(builtinPipeline('Supertrend', { period: 10, mult: 3 }), candles).values;
  for (let i = 0; i < candles.length; i += 1) {
    if (shared.values[i] == null) assert.equal(custom[i], null, `warm-up bar ${i}`);
    else approx(custom[i], shared.values[i], `custom vs shared Supertrend at bar ${i}`);
  }
  // Native SUPERTREND block over pandas [0..i] for each bar: direction must match the series every bar.
  let checked = 0;
  for (let i = shared.firstValidBar; i < Math.min(candles.length, shared.firstValidBar + 60); i += 1) {
    const slice = candles.slice(0, i + 1);
    // indicatorParams mismatch forces on-demand recalculation through the shared function.
    const ind = { candles5m: slice, indicatorParams: { supertrendPeriod: 0 }, _logMsgs: [] };
    const wantBull = shared.directions[i] === 'bullish';
    const wantBear = shared.directions[i] === 'bearish';
    assert.equal(evaluateBlock({ type: 'SUPERTREND', params: { period: 10, multiplier: 3, condition: 'bullish' } }, ind), wantBull, `native bullish at bar ${i}`);
    assert.equal(evaluateBlock({ type: 'SUPERTREND', params: { period: 10, multiplier: 3, condition: 'bearish' } }, ind), wantBear, `native bearish at bar ${i}`);
    checked += 1;
  }
  assert.ok(checked >= 50, 'compared a meaningful span of bars');
  // The last-value wrapper and the shared series agree on direction/value.
  const lastView = utils.calcSupertrend(candles, 10, 3);
  assert.equal(lastView.direction, shared.directions[candles.length - 1]);
  approx(lastView.value, shared.values[candles.length - 1], 'calcSupertrend latest value');
});

// ���� Fix 5 ��������������������������������������������������������������������������������������������������������������������������������

test('Fix 5 � Supertrend flip conditions never fire on the first computable bar', () => {
  const candles = makeCandles(80);
  const period = 10;
  const shared = utils.calcSupertrendSeries(candles, period, 3);
  const first = shared.firstValidBar;
  assert.equal(first, period, 'first valid bar = ATR warm-up bar (IND-17 TR from bar 1)');

  // With exactly one computed bar no flip can be true.
  const oneBar = utils.calcSupertrend(candles.slice(0, period + 1), period, 3);
  assert.equal(oneBar.computedBars, 1);
  assert.equal(oneBar.hasPriorRealBar, false);
  assert.equal(oneBar.prevDirection, 'neutral');
  const indOne = { candles5m: candles.slice(0, period + 1), indicatorParams: { supertrendPeriod: 0 }, _logMsgs: [] };
  assert.equal(evaluateBlock({ type: 'SUPERTREND', params: { period, multiplier: 3, condition: 'flip_bullish' } }, indOne), false, 'no flip_bullish on first bar');
  assert.equal(evaluateBlock({ type: 'SUPERTREND', params: { period, multiplier: 3, condition: 'flip_bearish' } }, indOne), false, 'no flip_bearish on first bar');

  // Even a snapshot claiming the opposite previous direction is suppressed until a real prior bar exists.
  const fakeInd = {
    candles5m: candles.slice(0, period),
    indicatorParams: { supertrendPeriod: period, supertrendMultiplier: 3 },
    supertrend: { direction: 'bullish', prevDirection: 'bearish', value: 100, hasPriorRealBar: false },
    _logMsgs: [],
  };
  assert.equal(evaluateBlock({ type: 'SUPERTREND', params: { period, multiplier: 3, condition: 'flip_bullish' } }, fakeInd), false);
  fakeInd.supertrend.hasPriorRealBar = true;
  assert.equal(evaluateBlock({ type: 'SUPERTREND', params: { period, multiplier: 3, condition: 'flip_bullish' } }, fakeInd), true, 'control: real prior bar allows flip');

  // From the second computed bar onward flips equal actual direction changes in the shared series.
  for (let i = first; i < Math.min(candles.length, first + 40); i += 1) {
    const slice = candles.slice(0, i + 1);
    const ind = { candles5m: slice, indicatorParams: { supertrendPeriod: 0 }, _logMsgs: [] };
    const prevDir = i > first ? shared.directions[i - 1] : null;
    const dir = shared.directions[i];
    const expectFlipBull = i > first && prevDir === 'bearish' && dir === 'bullish';
    const expectFlipBear = i > first && prevDir === 'bullish' && dir === 'bearish';
    assert.equal(evaluateBlock({ type: 'SUPERTREND', params: { period, multiplier: 3, condition: 'flip_bullish' } }, ind), expectFlipBull, `flip_bullish at bar ${i}`);
    assert.equal(evaluateBlock({ type: 'SUPERTREND', params: { period, multiplier: 3, condition: 'flip_bearish' } }, ind), expectFlipBear, `flip_bearish at bar ${i}`);
  }
});

// ���� Fix 6 ��������������������������������������������������������������������������������������������������������������������������������

test('Fix 6 � BB multiplier is configurable and defaults to 2 (uses 2.5ϒ bands when set)', () => {
  // Deterministically find a 20-close window whose last close sits between the 2ϒ and 2.5ϒ upper bands.
  let s = 987654321 >>> 0;
  const rand = () => { s = (1664525 * s + 1013904223) >>> 0; return s / 0x100000000; };
  const walk = [];
  let target = null;
  let p = 100;
  for (let i = 0; i < 4000 && !target; i += 1) {
    p = Math.max(5, p + (rand() - 0.5) * 3.2);
    walk.push(p);
    if (walk.length >= 20) {
      const w = walk.slice(-20);
      const bb2 = utils.calcBollingerBands(w, 20, 2);
      const bb25 = utils.calcBollingerBands(w, 20, 2.5);
      if (w[19] > bb2.upper && w[19] < bb25.upper) target = w.slice();
    }
  }
  assert.ok(target, 'found a window between 2ϒ and 2.5ϒ upper band');
  const candles = target.map((c, i) => ({
    time: 1700000000000 + i * STEP_MS, open: c - 0.1, high: c + 0.2, low: c - 0.2, close: c, volume: 1000,
  }));
  const price = target[19];
  const ind = {
    price,
    candles5m: candles,
    indicatorParams: { bbPeriod: 20, bbStdDev: 2 },
    bb: utils.calcBollingerBands(target, 20, 2),
    _logMsgs: [],
  };
  // With mult 2.5 the price is still below the upper band �  above_upper is false.
  assert.equal(evaluateBlock({ type: 'BB', params: { period: 20, mult: 2.5, condition: 'above_upper' } }, ind), false, '2.5ϒ upper band rejects the price');
  // With mult 2 the same price is above the 2ϒ upper band �  true (proves the parameter drives the bands).
  assert.equal(evaluateBlock({ type: 'BB', params: { period: 20, mult: 2, condition: 'above_upper' } }, ind), true, '2ϒ upper band accepts the price');
  assert.equal(evaluateBlock({ type: 'BB', params: { period: 20, condition: 'above_upper' } }, ind), true, 'mult defaults to 2 when omitted');

  // Default mult=2 must still use the precomputed snapshot when its params match (bbStdDev: 2).
  const preInd = {
    price: price,
    indicatorParams: { bbPeriod: 20, bbStdDev: 2 },
    bb: { upper: price - 1, mid: 100, lower: 0 },
    candles5m: candles,
    _logMsgs: [],
  };
  assert.equal(evaluateBlock({ type: 'BB', params: { period: 20, condition: 'above_upper' } }, preInd), true, 'default mult hits the precomputed snapshot (artificial upper below price)');
  assert.equal(evaluateBlock({ type: 'BB', params: { period: 20, mult: 2.5, condition: 'above_upper' } }, preInd), false, 'non-default mult ignores the snapshot and recalculates the 2.5ϒ band');

  // Frontend definition exposes the param and default.
  const strategySrc = fs.readFileSync(path.join(__dirname, '../../frontend/src/utils/strategyBlocks.js'), 'utf8');
  const start = strategySrc.indexOf('  BB: {');
  const end = strategySrc.indexOf('  DONCHIAN: {', start);
  const def = strategySrc.slice(start, end);
  assert.match(def, /defaults:\s*\{[^}]*mult:\s*2/, 'Strategy.jsx BB defaults include mult: 2');
  assert.match(def, /key:\s*'mult'[^}]*min:\s*0\.1[^}]*max:\s*20/, 'Strategy.jsx BB mult param range 0.1�20');
});

// ���� Fix 7 ��������������������������������������������������������������������������������������������������������������������������������

test('Fix 7 � compareValue "=" keeps an absolute tolerance floor around zero', () => {
  const ind = { rsi: 0.0000001, indicatorParams: { rsiPeriod: 14 }, _logMsgs: [] };
  // Zero threshold: previously |val �� 0| < 0 was always false.
  assert.equal(evaluateBlock({ type: 'RSI', params: { period: 14, condition: '=', value: 0 } }, ind), true, 'value 1e-7 equals 0 within the floor');
  assert.equal(evaluateBlock({ type: 'RSI', params: { period: 14, condition: '=', value: 0 } }, { ...ind, rsi: 0 }), true, 'exact zero equals zero');
  assert.equal(evaluateBlock({ type: 'RSI', params: { period: 14, condition: '=', value: 0 } }, { ...ind, rsi: 0.001 }), false, 'clearly non-zero is not equal to zero');
  // Non-zero thresholds still use the relative 0.5% tolerance.
  assert.equal(evaluateBlock({ type: 'RSI', params: { period: 14, condition: '=', value: 50 } }, { ...ind, rsi: 50.1 }), true, '50.1 �0� 50 within 0.5%');
  assert.equal(evaluateBlock({ type: 'RSI', params: { period: 14, condition: '=', value: 50 } }, { ...ind, rsi: 51 }), false, '51 is not �0� 50');
});

test('Fix 6 — every snapshot builder populates indicatorParams.bbStdDev (default BB hits the precomputed snapshot)', async () => {
  // 1. Strategy backtest snapshot (makeIndicatorParams inside strategyBacktest.js).
  const backtest = require('../strategyBacktest');
  const candles = makeCandles(120);
  const btSnap = backtest.buildIndicatorSnapshot(candles, {});
  assert.equal(btSnap.indicatorParams.bbPeriod, 20, 'backtest snapshot bbPeriod default');
  assert.equal(btSnap.indicatorParams.bbStdDev, 2, 'backtest snapshot bbStdDev default');
  assert.ok(btSnap.bb && Number.isFinite(btSnap.bb.upper) && Number.isFinite(btSnap.bb.lower), 'backtest snapshot has BB bands');
  assert.equal(evaluateBlock({ type: 'BB', params: { period: 20, mult: 2, condition: 'above_upper' } }, { ...btSnap, _logMsgs: [] }), btSnap.price > btSnap.bb.upper, 'default mult uses backtest snapshot bands');

  // 2. Live bot snapshot (calcIndicators in strategyBot.js).
  const fetchMock = async (symbol, interval, limit) => makeCandles(limit || 100);
  const needed = strategyBot.__test.getNeededPeriods([{ type: 'BB', params: { period: 20, mult: 2.5 } }]);
  assert.deepEqual(needed.indicatorParams, { bbPeriod: 20, bbStdDev: 2.5 }, 'getNeededPeriods propagates period and custom mult');
  const neededDefault = strategyBot.__test.getNeededPeriods([{ type: 'BB', params: { period: 20 } }]);
  assert.deepEqual(neededDefault.indicatorParams, { bbPeriod: 20, bbStdDev: 2 }, 'getNeededPeriods defaults bbStdDev to 2');
  const liveSnap = await strategyBot.__test.calcIndicators('BTCUSDT', '5m', [], [], [], {}, fetchMock);
  assert.equal(liveSnap.indicatorParams.bbPeriod, 20, 'live snapshot bbPeriod default');
  assert.equal(liveSnap.indicatorParams.bbStdDev, 2, 'live snapshot bbStdDev default');
  assert.ok(liveSnap.bb && Number.isFinite(liveSnap.bb.upper), 'live snapshot has BB bands');
  const live25 = await strategyBot.__test.calcIndicators('BTCUSDT', '5m', [], [], [], { bbPeriod: 20, bbStdDev: 2.5 }, fetchMock);
  assert.equal(live25.indicatorParams.bbStdDev, 2.5, 'custom mult reaches the live snapshot');
  approx(live25.bb.upper, utils.calcBollingerBands(makeCandles(1200).slice(0, -1).map((c) => c.close), 20, 2.5).upper, 'live snapshot 2.5σ upper band');
  assert.ok(live25.bb.upper > liveSnap.bb.upper, '2.5σ band is wider than 2σ');
  // Default block against that real live snapshot takes the precomputed path (same values as ind.bb).
  assert.equal(evaluateBlock({ type: 'BB', params: { period: 20, mult: 2, condition: 'above_upper' } }, { ...liveSnap, _logMsgs: [] }), liveSnap.price > liveSnap.bb.upper);
});

test.after(() => smc.clearSmcCache());
