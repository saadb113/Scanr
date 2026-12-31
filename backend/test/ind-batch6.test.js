'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../utils/customIndicators');
const smc = require('../utils/smc');
const ind = require('../utils/indicators');

const C = (i, o, h, l, c, v = 100) => ({ time: 1700000000000 + i * 60000, open: o, high: h, low: l, close: c, volume: v });
const series = (closes, vol = 100) => closes.map((c, i) => C(i, c, c + 0.5, c - 0.5, c, vol));
const wave = (n, base = 100, amp = 5) => series(Array.from({ length: n }, (_, i) => base + Math.sin(i / 3) * amp + i * 0.05));
const def = (steps) => ({ name: 't', steps });
const out = (input, params = {}) => ({ id: 'out', type: 'OUTPUT', params: { style: 'line', ...params }, inputs: { input } });
const builtin = (params) => ({ id: 'b', type: 'BUILTIN', params, inputs: {} });

test('IND-01/02 NOT/AND/OR/comparison propagate null warmup', () => {
  const steps = [
    builtin({ indicator: 'RSI', period: 14 }),
    { id: 'c', type: 'CONSTANT', params: { value: 70 }, inputs: {} },
    { id: 'gt', type: 'GREATER_THAN', params: {}, inputs: { a: 'b', b: 'c' } },
    { id: 'not', type: 'NOT', params: {}, inputs: { input: 'gt' } },
    out('not'),
  ];
  const short = engine.computeIndicator(def(steps), wave(10)).values;
  assert.ok(short.every((v) => v === null), `warmup must be null, got ${short}`);
  const long = engine.computeIndicator(def(steps), wave(100)).values;
  assert.ok(long.slice(0, 14).every((v) => v === null));
  assert.ok(long.slice(20).every((v) => v === 0 || v === 1));
  // BIAS neutral unknown before first swing
  const biasSteps = [
    { id: 'sw', type: 'SMC_SWING', params: { strength: 2, structureLookback: 5 }, inputs: {} },
    { id: 'bias', type: 'SMC_BIAS', params: { bias: 'neutral' }, inputs: { structure: 'sw' } },
    out('bias'),
  ];
  const flat = engine.computeIndicator(def(biasSteps), series(Array(10).fill(100))).values;
  assert.ok(flat.every((v) => v === null), `bias unknown on flat: ${flat}`);
});

test('IND-04/05 BB and MACD output selectors (hand-calculated)', () => {
  // closes 1..20: SMA=10.5, population sd = sqrt(33.25)=5.76628; lower=10.5-2sd
  const closes = Array.from({ length: 20 }, (_, i) => i + 1);
  const lower = engine.computeIndicator(def([builtin({ indicator: 'BB', period: 20, mult: 2, bbOutput: 'lower' }), out('b')]), series(closes)).values;
  assert.ok(Math.abs(lower[19] - (10.5 - 2 * Math.sqrt(33.25))) < 1e-9);
  const upper = engine.computeIndicator(def([builtin({ indicator: 'BB', period: 20, mult: 2 }), out('b')]), series(closes)).values;
  assert.ok(Math.abs(upper[19] - (10.5 + 2 * Math.sqrt(33.25))) < 1e-9, 'default stays upper');
  const pctB = engine.computeIndicator(def([builtin({ indicator: 'BB', period: 20, mult: 2, bbOutput: 'percentB' }), out('b')]), series(closes)).values;
  assert.ok(pctB[19] > 80 && pctB[19] < 95);
  const candles = wave(80);
  const line = engine.computeIndicator(def([builtin({ indicator: 'MACD', macdOutput: 'line' }), out('b')]), candles).values;
  const sig = engine.computeIndicator(def([builtin({ indicator: 'MACD', macdOutput: 'signal' }), out('b')]), candles).values;
  const hist = engine.computeIndicator(def([builtin({ indicator: 'MACD' }), out('b')]), candles).values;
  const i = 79;
  assert.ok(Math.abs(hist[i] - (line[i] - sig[i])) < 1e-9);
});

test('IND-06/07 Stochastic %K obtainable, StochRSI %K, legacy defaults unchanged', () => {
  const candles = wave(60);
  const k = engine.computeIndicator(def([builtin({ indicator: 'Stochastic', k: 14, kSmooth: 3, d: 3, stochOutput: 'k' }), out('b')]), candles).values;
  const d = engine.computeIndicator(def([builtin({ indicator: 'Stochastic', k: 14, kSmooth: 3, d: 3, stochOutput: 'd' }), out('b')]), candles).values;
  assert.notDeepEqual(k.slice(-5), d.slice(-5));
  const legacy = engine.computeIndicator(def([builtin({ indicator: 'Stochastic', k: 14, d: 3 }), out('b')]), candles).values;
  const legacyExplicit = engine.computeIndicator(def([builtin({ indicator: 'Stochastic', k: 14, kSmooth: 1, d: 3, stochOutput: 'd' }), out('b')]), candles).values;
  assert.deepEqual(legacy, legacyExplicit);
  const srK = engine.computeIndicator(def([builtin({ indicator: 'Stoch RSI', k: 3, d: 3, stochRsiOutput: 'k' }), out('b')]), candles).values;
  assert.ok(srK.some((v) => v != null));
  assert.match(engine.stepSummaryText(builtin({ indicator: 'Stochastic', k: 14 })), /lookback 14/);
});

test('IND-08 Ichimoku senkou displaced by kijun', () => {
  const candles = wave(120);
  const a = engine.computeIndicator(def([builtin({ indicator: 'Ichimoku', ichimokuLine: 'senkouA' }), out('b')]), candles).values;
  assert.ok(a.slice(0, 26).every((v) => v === null) || a[25] === null);
  // senkouA[60] = (tenkan[34]+kijun[34])/2
  const t = engine.computeIndicator(def([builtin({ indicator: 'Ichimoku', ichimokuLine: 'tenkan' }), out('b')]), candles).values;
  const kj = engine.computeIndicator(def([builtin({ indicator: 'Ichimoku', ichimokuLine: 'kijun' }), out('b')]), candles).values;
  assert.ok(Math.abs(a[60] - (t[34] + kj[34]) / 2) < 1e-9);
  assert.match(engine.generatePine(def([builtin({ indicator: 'Ichimoku', ichimokuLine: 'senkouA' }), out('b')])), /\)\[26\]/);
});

test('IND-09 cache key distinguishes wick-only differences; clone isolation', () => {
  engine.clearCache();
  const steps = [builtin({ indicator: 'ATR', period: 14 }), out('b')];
  const a = wave(40);
  const b = a.map((c, i) => (i === 39 ? { ...c, high: c.high + 10 } : c));
  const va = engine.computeIndicatorCached(def(steps), a).values.at(-1);
  const vb = engine.computeIndicatorCached(def(steps), b).values.at(-1);
  assert.notEqual(va, vb);
  const zSteps = [
    { id: 'f', type: 'SMC_FVG', params: { minGapMode: 'percent', minGap: 0 }, inputs: {} },
    { id: 'o', type: 'OUTPUT', params: { style: 'zone' }, inputs: { input: 'f' } },
  ];
  const gap = [C(0, 100, 100.5, 99.5, 100), C(1, 101, 102, 100.8, 101.8), C(2, 103, 103.5, 102.5, 103)];
  const r1 = engine.computeIndicatorCached(def(zSteps), gap);
  const count = r1.zones.length;
  r1.zones.length = 0;
  const r2 = engine.computeIndicatorCached(def(zSteps), gap);
  assert.equal(r2.zones.length, count);
});

test('IND-11/12/31 validation: hidden params, cross-param, count=0, period cap', () => {
  const bad = (params) => engine.validateSteps([builtin(params), out('b')]);
  assert.equal(bad({ indicator: 'Supertrend', period: -1 }).ok, false);
  assert.equal(bad({ indicator: 'Supertrend', period: 99999 }).ok, false);
  assert.equal(bad({ indicator: 'Supertrend', period: 10, mult: 3 }).ok, true);
  assert.equal(bad({ indicator: 'MACD', fast: 26, slow: 12 }).ok, false);
  assert.equal(bad({ indicator: 'Ichimoku', tenkan: 26, kijun: 9, senkouB: 52 }).ok, false);
  assert.equal(bad({ indicator: 'PSAR', step: 0.5, max: 0.2 }).ok, false);
  const zc = engine.validateSteps([
    { id: 'f', type: 'SMC_FVG', params: {}, inputs: {} },
    { id: 'z', type: 'SMC_ZONE_COUNT', params: { count: 0, condition: '>=' }, inputs: { zone: 'f' } },
    out('z'),
  ]);
  assert.equal(zc.ok, true, zc.errors.join(';'));
  assert.match(engine.stepSummaryText(builtin({ indicator: 'Supertrend', period: 10, mult: 3 })), /Supertrend\(10,3\)/);
  assert.equal(engine.stepSummaryText(builtin({ indicator: 'OBV', period: 99 })), 'OBV');
});

test('IND-13/14 zone projection and band read', () => {
  const gap = [C(0, 100, 100.5, 99.5, 100), C(1, 101, 102, 100.8, 101.8), C(2, 103, 103.5, 102.5, 103), C(3, 102, 102.4, 101.5, 102)];
  const proj = engine.computeIndicator(def([
    { id: 'f', type: 'SMC_FVG', params: { minGapMode: 'percent', minGap: 0 }, inputs: {} },
    { id: 'o', type: 'OUTPUT', params: { style: 'zone', projection: 'activeCount' }, inputs: { input: 'f' } },
  ]), gap);
  assert.equal(proj.meta.projection, 'activeCount');
  assert.ok(proj.values.some((v) => v >= 1));
  const band = engine.computeIndicator(def([
    builtin({ indicator: 'BB', period: 5, bbOutput: 'upper' }),
    { id: 'b2', type: 'BUILTIN', params: { indicator: 'BB', period: 5, bbOutput: 'lower' }, inputs: {} },
    { id: 'o', type: 'OUTPUT', params: { style: 'band', bandRead: 'lower' }, inputs: { upper: 'b', lower: 'b2' } },
  ]), wave(30));
  assert.deepEqual(band.values, band.band.lower.values);
  assert.equal(band.meta.bandRead, 'lower');
});

test('IND-15 boolean cross semantics in engine', () => {
  const steps = [
    { id: 'in', type: 'INPUT', params: { source: 'close' }, inputs: {} },
    { id: 'c', type: 'CONSTANT', params: { value: 0 }, inputs: {} },
    { id: 'x', type: 'CROSS_ABOVE', params: {}, inputs: { a: 'in', b: 'c' } },
    out('x'),
  ];
  // closes 0,0,1 -> cross above 0 once at index 2 (prev<=0<now)
  const v = engine.computeIndicator(def(steps), series([0, 0, 1, 1])).values;
  assert.deepEqual(v, [null, 0, 1, 0]);
});

test('IND-16 dead SHIFT_AHEAD does not break compute; reachable flagged', () => {
  const steps = [
    { id: 'in', type: 'INPUT', params: { source: 'close' }, inputs: {} },
    { id: 'dead', type: 'SHIFT_AHEAD', params: { offset: 1 }, inputs: { input: 'in' } },
    out('in'),
  ];
  assert.equal(engine.hasReachableLookAhead(steps), false);
  assert.ok(engine.computeIndicator(def(steps), wave(10)).values.some((v) => v != null));
  const live = [
    { id: 'in', type: 'INPUT', params: { source: 'close' }, inputs: {} },
    { id: 'lead', type: 'SHIFT_AHEAD', params: { offset: 1 }, inputs: { input: 'in' } },
    out('lead'),
  ];
  assert.equal(engine.hasReachableLookAhead(live), true);
  assert.throws(() => engine.computeIndicator(def(live), wave(10)), /look-ahead/i);
});

test('IND-17 ATR identical across builder, snapshot and SMC', () => {
  const candles = wave(60);
  const builder = engine.computeIndicator(def([builtin({ indicator: 'ATR', period: 14 }), out('b')]), candles).values.at(-1);
  const snapshot = ind.calcATR(candles, 14);
  const smcAtr = smc.atrArray(candles, 14).at(-1);
  assert.ok(Math.abs(builder - snapshot) < 1e-9, `${builder} vs ${snapshot}`);
  assert.ok(Math.abs(builder - smcAtr) < 1e-9, `${builder} vs ${smcAtr}`);
});

test('IND-18/34 flat market is null, never sentinel extremes', () => {
  const flat = Array.from({ length: 60 }, (_, i) => C(i, 100, 100, 100, 100));
  for (const params of [
    { indicator: 'RSI' }, { indicator: 'Stochastic' }, { indicator: 'Williams %R' },
    { indicator: 'CCI' }, { indicator: 'MFI' }, { indicator: 'Stoch RSI', k: 3 },
  ]) {
    const v = engine.computeIndicator(def([builtin(params), out('b')]), flat).values;
    assert.ok(v.every((x) => x === null), `${params.indicator} flat: ${v.slice(-3)}`);
  }
  assert.equal(ind.calcRSI(Array(60).fill(100)), null);
  const ichi = ind.calcIchimoku(wave(20));
  assert.notEqual(ichi.tenkan, null, 'tenkan available before cloud warmup');
  assert.equal(ichi.cloudA, null);
});

test('IND-23/24 bad candles rejected; NaN values do not poison SMA', () => {
  const bad = wave(10); bad[5] = { ...bad[5], close: NaN };
  assert.throws(() => engine.computeIndicator(def([builtin({ indicator: 'RSI' }), out('b')]), bad), /Invalid candle at index 5/);
  assert.throws(() => smc.detectFVG(bad, {}), /Invalid candle/);
  const steps = [
    builtin({ indicator: 'RSI', period: 2 }),
    { id: 's', type: 'SMA', params: { period: 3 }, inputs: { input: 'b' } },
    out('s'),
  ];
  const v = engine.computeIndicator(def(steps), wave(40)).values;
  assert.ok(v.every((x) => x === null || Number.isFinite(x)));
});

test('IND-26 zero-volume OBV is null, not flat fake', () => {
  const v = engine.computeIndicator(def([builtin({ indicator: 'OBV' }), out('b')]), series([1, 2, 3, 4], 0)).values;
  assert.ok(v.every((x) => x === null));
});

test('IND-03 sweep direction honoured in builder', () => {
  // swing high 12.5 confirmed, then bearish sweep bar
  const candles = [
    C(0, 10, 10.5, 9.5, 10), C(1, 10.5, 11, 10, 10.8), C(2, 11, 12.5, 10.8, 11.5),
    C(3, 11.5, 12, 11, 11.8), C(4, 11.8, 12.2, 11.4, 12), C(5, 12, 13, 11.6, 12),
  ];
  const mk = (direction) => engine.computeIndicator(def([
    { id: 'sw', type: 'SMC_SWING', params: { strength: 2, structureLookback: 5 }, inputs: {} },
    { id: 'sweep', type: 'SMC_SWEEP', params: { direction }, inputs: { structure: 'sw' } },
    out('sweep'),
  ]), candles).values.at(-1);
  assert.equal(mk('bearish'), 1);
  assert.equal(mk('bullish'), 0);
  assert.equal(mk('both'), 1);
});

test('IND-19 swing consumption and lookback expiry', () => {
  const candles = [
    C(0, 10, 10.5, 9.5, 10), C(1, 10.5, 11, 10, 10.8), C(2, 11, 12.5, 10.8, 11.5),
    C(3, 11.5, 12, 11, 11.8), C(4, 11.8, 12.2, 11.4, 12),
    C(5, 12, 13, 11.9, 12.8), // break 12.5
    C(6, 12.8, 13, 12, 12.2), // back below
    C(7, 12.2, 13.2, 12.1, 12.9), // re-cross same swing: must not re-fire
  ];
  const d = smc.detectSwingStructure(candles, { strength: 2, structureLookback: 5 });
  const events = d.series.bosBull.reduce((a, b) => a + b, 0) + d.series.chochBull.reduce((a, b) => a + b, 0);
  assert.equal(events, 1, JSON.stringify(d.series));
  assert.equal(d.series.chochBull[5], 1, 'first break from neutral is CHoCH');
});

test('IND-20/21 one OB per impulse, enter on confirmation bar', () => {
  const quiet = Array.from({ length: 20 }, (_, i) => C(i, 100, 100.4, 99.6, 100.1));
  const candles = [
    ...quiet,
    C(20, 100.2, 100.5, 99.7, 99.9), // bearish
    C(21, 100.1, 100.4, 99.6, 99.8), // bearish
    C(22, 100, 100.3, 99.5, 99.7), // bearish (last opposing)
    C(23, 100.5, 102, 100.4, 101.8), // impulse
    C(24, 101.8, 103, 101.5, 102.8), // confirmation for ci=22 (L=2)
  ];
  const d = smc.detectOrderBlocks(candles, { impulseMult: 1.5, lookaheadBars: 2, atrPeriod: 14 });
  const bull = d.zones.filter((z) => z.direction === 'bullish');
  assert.equal(bull.length, 1, JSON.stringify(bull));
  assert.equal(bull[0].originBar, 22);
  assert.equal(bull[0].createdBar, 24);
});

test('IND-10 SMC cache TTL/clone behaviour via signature', () => {
  const a = wave(30);
  const b = a.map((c, i) => (i === 3 ? { ...c, time: c.time + 1 } : c));
  assert.notEqual(smc.candlesSignature(a), smc.candlesSignature(b));
});
