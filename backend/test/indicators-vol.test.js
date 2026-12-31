'use strict';

// Hand-known tests for chart indicators family C (volume / volatility /
// trend extras) in frontend/src/components/chart/indicatorsVol.js.
// The module is frontend ESM, imported dynamically (same style as
// drawing-geometry.test.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const FRONTEND = path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'chart');
const importFrontend = (file) => import(pathToFileURL(path.join(FRONTEND, file)).href);

let V; // indicatorsVol
test.before(async () => {
  V = await importFrontend('indicatorsVol.js');
});

const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const DAY = Date.UTC(2024, 0, 2) / 1000; // a UTC midnight, unix seconds
const bar = (i, o, h, l, c, v = 100) => ({ time: DAY + i * 3600, open: o, high: h, low: l, close: c, volume: v });
const flatBar = (i, price, v = 0) => bar(i, price, price, price, price, v);
const series = (out, key) => {
  const s = out.series.find((x) => x.key === key);
  assert.ok(s, `series ${key} exists`);
  return s;
};
const compute = (id, candles, inputs) => V.INDICATORS_VOL[id].compute(candles, inputs);

// ── registry shape ──────────────────────────────────────────────────────────

test('registry: expected ids, def shape, categories from the catalog list', () => {
  const expected = [
    'volumeOsc', 'vwapSession', 'volumeProfileVisible', 'volumeProfileFixed',
    'accumDist', 'relativeVolume', 'aroon', 'fractal', 'accelerator', 'gator',
    'marketFacilitation', 'squeeze', 'choppiness', 'trueRange',
    'normalizedAtr', 'stdDev', 'medianPrice', 'typicalPrice', 'weightedClose',
  ];
  assert.deepEqual(Object.keys(V.INDICATORS_VOL).sort(), expected.sort());
  const categories = [
    'Moving Average', 'Oscillators', 'Trend', 'Volatility', 'Volume', 'Cycle',
    'Support & Resistance', 'Pattern Recognition', 'Trend & Momentum',
    'Price Action', 'Volatility & Bands', 'Volume & Order Flow',
    'Options & Derivatives', 'Seasonality', 'Liquidity',
  ];
  for (const [id, def] of Object.entries(V.INDICATORS_VOL)) {
    assert.ok(def.label && def.short && def.description, `${id} label/short/description`);
    assert.ok(categories.includes(def.category), `${id} category ${def.category}`);
    assert.equal(typeof def.pane, 'boolean', `${id} pane`);
    assert.ok(Array.isArray(def.inputs), `${id} inputs`);
    for (const input of def.inputs) {
      assert.ok(input.key && input.label && input.type && 'def' in input, `${id} input ${input.key}`);
    }
    assert.equal(typeof def.compute, 'function', `${id} compute`);
  }
  // TV/Altrady defaults pinned in the input definitions.
  const defOf = (id, key) => V.INDICATORS_VOL[id].inputs.find((i) => i.key === key).def;
  assert.equal(defOf('volumeOsc', 'fastLength'), 5);
  assert.equal(defOf('volumeOsc', 'slowLength'), 10);
  assert.equal(V.INDICATORS_VOL.vwapSession.label, 'VWAP');
  assert.equal(defOf('vwapSession', 'source'), 'hlc3');
  assert.equal(defOf('volumeProfileVisible', 'rows'), 24);
  assert.equal(defOf('volumeProfileVisible', 'valueArea'), 70);
  assert.equal(defOf('volumeProfileFixed', 'length'), 100);
  assert.equal(defOf('relativeVolume', 'length'), 20);
  assert.equal(defOf('aroon', 'length'), 14);
  assert.equal(defOf('choppiness', 'length'), 14);
  assert.equal(defOf('normalizedAtr', 'length'), 14);
  assert.equal(defOf('stdDev', 'length'), 20);
});

test('every indicator: aligned, finite-or-null, colours aligned, empty-safe', () => {
  const candles = Array.from({ length: 80 }, (_, i) => {
    const c = 100 + 10 * Math.sin(i / 5) + i * 0.1;
    return bar(i, c - 1, c + 2, c - 2, c, 100 + (i % 7) * 30);
  });
  for (const [id, def] of Object.entries(V.INDICATORS_VOL)) {
    for (const inputs of [undefined, {}, { length: 'junk' }]) {
      const out = def.compute(candles, inputs);
      assert.ok(Array.isArray(out.series) && out.series.length > 0, `${id} series`);
      assert.ok(Array.isArray(out.guides), `${id} guides`);
      assert.ok(out.range === null || out.range.minValue < out.range.maxValue, `${id} range`);
      for (const s of out.series) {
        assert.equal(s.data.length, candles.length, `${id}/${s.key} aligned`);
        assert.ok(s.key && s.label && s.color && s.kind, `${id}/${s.key} meta`);
        for (const v of s.data) assert.ok(v === null || Number.isFinite(v), `${id}/${s.key} no NaN`);
        if (s.colors) {
          assert.equal(s.colors.length, candles.length, `${id}/${s.key} colours aligned`);
          s.colors.forEach((col, i) => assert.equal(col === null, s.data[i] === null, `${id}/${s.key} colour null iff data null`));
        }
      }
    }
    const empty = def.compute([], {});
    for (const s of empty.series) assert.deepEqual(s.data, [], `${id} empty`);
  }
});

test('flat zero-volume (forex-style) feed: NaN-free with sane fallbacks', () => {
  const candles = Array.from({ length: 60 }, (_, i) => flatBar(i, 1.1, 0));
  for (const [id, def] of Object.entries(V.INDICATORS_VOL)) {
    const out = def.compute(candles, {});
    for (const s of out.series) {
      for (const v of s.data) assert.ok(v === null || Number.isFinite(v), `${id}/${s.key} finite`);
    }
  }
  assert.ok(series(compute('volumeOsc', candles), 'volumeOsc').data.every((v) => v === null));
  assert.ok(series(compute('volumeProfileVisible', candles), 'poc').data.every((v) => v === null));
  assert.ok(series(compute('relativeVolume', candles), 'relativeVolume').data.every((v) => v === null));
  assert.ok(series(compute('marketFacilitation', candles), 'marketFacilitation').data.every((v) => v === null));
  assert.ok(series(compute('choppiness', candles), 'choppiness').data.every((v) => v === null));
  assert.ok(series(compute('accumDist', candles), 'accumDist').data.every((v) => v === 0));
  assert.ok(series(compute('vwapSession', candles), 'vwap').data.every((v) => near(v, 1.1)));
  assert.equal(series(compute('stdDev', candles), 'stdDev').data[59], 0);
  assert.equal(series(compute('normalizedAtr', candles), 'normalizedAtr').data[59], 0);
  // Ties resolve to the most recent extreme: both Aroon lines pin at 100.
  const aroon = compute('aroon', candles);
  assert.equal(series(aroon, 'aroonUp').data[59], 100);
  assert.equal(series(aroon, 'aroonDown').data[59], 100);
  assert.equal(series(aroon, 'aroonOsc').data[59], 0);
});

// ── volume family ───────────────────────────────────────────────────────────

test('volumeOsc: exact % of slow SMA, warmup nulls', () => {
  // Volumes 10x5 then 30x5: at bar 9 fast SMA5 = 30, slow SMA10 = 20,
  // oscillator = 100*(30-20)/20 = 50.
  const candles = Array.from({ length: 10 }, (_, i) => flatBar(i, 100, i < 5 ? 10 : 30));
  const data = series(compute('volumeOsc', candles), 'volumeOsc').data;
  assert.deepEqual(data.slice(0, 9), new Array(9).fill(null));
  assert.equal(data[9], 50);
  // Custom lengths: fast 2 / slow 4 on [0,0,10,10] -> fast 10, slow 5 -> 100.
  const custom = [0, 0, 10, 10].map((v, i) => flatBar(i, 100, v));
  assert.equal(series(compute('volumeOsc', custom, { fastLength: 2, slowLength: 4 }), 'volumeOsc').data[3], 100);
});

test('vwapSession: hlc3 value, SD bands, resets on the UTC day', () => {
  const candles = [
    bar(0, 11, 12, 10, 11, 100), // tp 11
    bar(1, 14, 15, 13, 14, 300), // tp 14 -> vwap (1100+4200)/400 = 13.25
    { time: DAY + 86400, open: 21, high: 22, low: 20, close: 21, volume: 50 }, // next UTC day, tp 21
  ];
  const out = compute('vwapSession', candles);
  const vwap = series(out, 'vwap').data;
  assert.equal(vwap[0], 11);
  assert.equal(vwap[1], 13.25);
  assert.equal(vwap[2], 21); // reset: only the new session counts
  // Volume-weighted SD at bar 1: E[x^2]=177.25, var=177.25-13.25^2=1.6875.
  const sd = Math.sqrt(1.6875);
  assert.ok(near(series(out, 'upper1').data[1], 13.25 + sd));
  assert.ok(near(series(out, 'lower2').data[1], 13.25 - 2 * sd));
  assert.equal(series(out, 'upper1').data[2], 21); // zero SD on first bar of session
  // Band 3 hidden by default, shown on toggle.
  assert.ok(!out.series.some((s) => s.key === 'upper3'));
  const with3 = compute('vwapSession', candles, { band3: true, band1: false });
  assert.ok(with3.series.some((s) => s.key === 'upper3'));
  assert.ok(!with3.series.some((s) => s.key === 'upper1'));
  assert.ok(near(series(with3, 'upper3').data[1], 13.25 + 3 * sd));
});

test('volume profile: known POC/VAH/VAL, visible vs fixed window', () => {
  // Range 0..10, 10 rows of width 1. Volume: bucket0=10, bucket5=100,
  // bucket9=10. POC is bucket5 (mid 5.5); it alone holds >70% of 120,
  // so the value area is just that bucket: VAH 6, VAL 5.
  const candles = [
    bar(0, 0, 1, 0, 1, 10),
    bar(1, 5, 6, 5, 6, 100),
    bar(2, 9, 10, 9, 10, 10),
  ];
  const vis = compute('volumeProfileVisible', candles, { rows: 10, valueArea: 70 });
  assert.deepEqual(series(vis, 'poc').data, [5.5, 5.5, 5.5]); // constant lines
  assert.deepEqual(series(vis, 'vah').data, [6, 6, 6]);
  assert.deepEqual(series(vis, 'val').data, [5, 5, 5]);
  // Fixed over the last 2 bars only (range 5..10, 5 rows of width 1):
  // POC bucket 5..6 again, but the first bar is outside the window -> null.
  const fixed = compute('volumeProfileFixed', candles, { length: 2, rows: 5, valueArea: 70 });
  assert.deepEqual(series(fixed, 'poc').data, [null, 5.5, 5.5]);
  assert.deepEqual(series(fixed, 'vah').data, [null, 6, 6]);
  assert.deepEqual(series(fixed, 'val').data, [null, 5, 5]);
});

test('accumDist: exact money-flow accumulation, flat bar adds 0', () => {
  const candles = [
    bar(0, 5, 10, 0, 10, 100), // MFM +1 -> +100
    bar(1, 5, 10, 0, 0, 50), //   MFM -1 -> 50
    bar(2, 5, 10, 0, 5, 40), //   MFM 0  -> 50
    bar(3, 5, 5, 5, 5, 999), //   flat   -> 50
  ];
  assert.deepEqual(series(compute('accumDist', candles), 'accumDist').data, [100, 50, 50, 50]);
});

test('relativeVolume: ratio vs SMA and SMA of the ratio', () => {
  // Volumes [10,10,10,10,30], length 4: ratio bar3 = 10/10 = 1,
  // bar4 = 30/15 = 2; SMA(ratio,2) at bar4 = 1.5.
  const candles = [10, 10, 10, 10, 30].map((v, i) => flatBar(i, 100, v));
  const out = compute('relativeVolume', candles, { length: 4, maLength: 2 });
  const ratio = series(out, 'relativeVolume').data;
  assert.deepEqual(ratio.slice(0, 3), [null, null, null]);
  assert.equal(ratio[3], 1);
  assert.equal(ratio[4], 2);
  assert.equal(series(out, 'relativeVolumeMa').data[4], 1.5);
});

// ── trend extras ────────────────────────────────────────────────────────────

test('aroon: exact up/down/oscillator, warmup = length', () => {
  // Length 4, window of 5: highest high is bar0 (4 bars ago) -> Up 0;
  // lowest low is bar2 (2 bars ago) -> Down 50; oscillator -50.
  const candles = [
    bar(0, 9, 10, 9, 9), bar(1, 8, 9, 8, 8), bar(2, 8, 8, 1, 8),
    bar(3, 6, 7, 6, 6), bar(4, 5, 6, 5, 5),
  ];
  const out = compute('aroon', candles, { length: 4 });
  assert.deepEqual(series(out, 'aroonUp').data.slice(0, 4), [null, null, null, null]);
  assert.equal(series(out, 'aroonUp').data[4], 0);
  assert.equal(series(out, 'aroonDown').data[4], 50);
  assert.equal(series(out, 'aroonOsc').data[4], -50);
  // Steady rise: newest bar is the highest high, oldest the lowest low.
  const rising = Array.from({ length: 20 }, (_, i) => bar(i, i, i + 1, i, i + 1));
  const up = compute('aroon', rising);
  assert.equal(series(up, 'aroonUp').data[19], 100);
  assert.equal(series(up, 'aroonDown').data[19], 0);
  assert.equal(series(up, 'aroonOsc').data[19], 100);
});

test('fractal: strict pivot markers on the pivot bar only', () => {
  const highs = [1, 2, 10, 2, 1, 2, 3];
  const lows = [5, 4, 1, 4, 5, 4, 3];
  const candles = highs.map((h, i) => bar(i, h, h, lows[i], h));
  const out = compute('fractal', candles);
  assert.deepEqual(series(out, 'fractalUp').data, [null, null, 10, null, null, null, null]);
  assert.deepEqual(series(out, 'fractalDown').data, [null, null, 1, null, null, null, null]);
  // Equal highs are not a fractal (strictly greater required).
  const tied = [1, 10, 10, 2, 1].map((h, i) => bar(i, h, h, 0, h));
  assert.ok(series(compute('fractal', tied), 'fractalUp').data.every((v) => v === null));
});

// Naive independent SMA / SMMA for relation checks.
const naiveSma = (vals, p) => vals.map((_, i) => (i < p - 1 || vals.slice(i - p + 1, i + 1).some((v) => v == null)
  ? null
  : vals.slice(i - p + 1, i + 1).reduce((a, b) => a + b, 0) / p));
const naiveSmma = (vals, p) => {
  const out = new Array(vals.length).fill(null);
  let prev = null;
  vals.forEach((v, i) => {
    if (prev == null) {
      if (i === p - 1) { prev = vals.slice(0, p).reduce((a, b) => a + b, 0) / p; out[i] = prev; }
    } else { prev = (v + prev * (p - 1)) / p; out[i] = prev; }
  });
  return out;
};

test('accelerator = AO - SMA5(AO); gator = Alligator gaps', () => {
  const candles = Array.from({ length: 60 }, (_, i) => {
    const c = 100 + i * i * 0.01 + Math.sin(i);
    return bar(i, c, c, c, c, 10);
  });
  const hl2 = candles.map((c) => c.close);
  const ao = naiveSma(hl2, 5).map((v, i) => (v == null || naiveSma(hl2, 34)[i] == null ? null : v - naiveSma(hl2, 34)[i]));
  const acExpected = ao.map((v, i) => (v == null || naiveSma(ao, 5)[i] == null ? null : v - naiveSma(ao, 5)[i]));
  const ac = series(compute('accelerator', candles), 'accelerator').data;
  ac.forEach((v, i) => {
    if (acExpected[i] == null) assert.equal(v, null, `ac warmup ${i}`);
    else assert.ok(near(v, acExpected[i], 1e-9), `ac ${i}`);
  });
  assert.equal(ac.findIndex((v) => v != null), 37); // 34-bar AO + 5-bar signal - 2

  const jaw = naiveSmma(hl2, 13); const teeth = naiveSmma(hl2, 8); const lips = naiveSmma(hl2, 5);
  const gator = compute('gator', candles);
  const upper = series(gator, 'gatorUpper').data;
  const lower = series(gator, 'gatorLower').data;
  for (let i = 0; i < candles.length; i += 1) {
    const expUp = i >= 8 && jaw[i - 8] != null && i >= 5 && teeth[i - 5] != null
      ? Math.abs(jaw[i - 8] - teeth[i - 5]) : null;
    const expLo = i >= 5 && teeth[i - 5] != null && i >= 3 && lips[i - 3] != null
      ? -Math.abs(teeth[i - 5] - lips[i - 3]) : null;
    if (expUp == null) assert.equal(upper[i], null, `gator upper warmup ${i}`);
    else assert.ok(near(upper[i], expUp), `gator upper ${i}`);
    if (expLo == null) assert.equal(lower[i], null, `gator lower warmup ${i}`);
    else assert.ok(near(lower[i], expLo), `gator lower ${i}`);
    if (upper[i] != null) assert.ok(upper[i] >= 0);
    if (lower[i] != null) assert.ok(lower[i] <= 0);
  }
});

test('marketFacilitation: (high-low)/volume, null on zero volume', () => {
  const candles = [bar(0, 5, 10, 0, 5, 100), bar(1, 5, 10, 0, 5, 0), bar(2, 5, 6, 4, 5, 50)];
  const data = series(compute('marketFacilitation', candles), 'marketFacilitation').data;
  assert.equal(data[0], 0.1);
  assert.equal(data[1], null);
  assert.equal(data[2], 0.04);
});

test('squeeze: on in compression, off in a strong trend, momentum sign', () => {
  // Constant close, 2-wide bars: BB width 0 inside KC (100 +/- 1.5*2) -> on.
  const compressed = Array.from({ length: 40 }, (_, i) => bar(i, 100, 101, 99, 100, 10));
  const on = compute('squeeze', compressed);
  const state = series(on, 'squeezeState');
  assert.equal(state.data[19], 0);
  assert.equal(state.colors[19], '#ef5350'); // red dot = squeeze on
  assert.ok(near(series(on, 'squeezeMomentum').data[39], 0));
  // Steady 10/bar rise: BB far wider than KC -> off (green), momentum > 0.
  const trending = Array.from({ length: 40 }, (_, i) => bar(i, i * 10, i * 10 + 1, i * 10 - 1, i * 10, 10));
  const off = compute('squeeze', trending);
  assert.equal(series(off, 'squeezeState').colors[19], '#26a69a');
  assert.ok(series(off, 'squeezeMomentum').data[39] > 0);
});

// ── volatility ──────────────────────────────────────────────────────────────

test('choppiness: exact 100 choppy / 0 trending, bounded 0..100', () => {
  const choppy = [bar(0, 5, 10, 0, 5), bar(1, 5, 10, 0, 5)];
  assert.ok(near(series(compute('choppiness', choppy, { length: 2 }), 'choppiness').data[1], 100));
  const trending = [bar(0, 0, 1, 0, 1), bar(1, 10, 11, 10, 11)];
  assert.ok(near(series(compute('choppiness', trending, { length: 2 }), 'choppiness').data[1], 0));
  const candles = Array.from({ length: 60 }, (_, i) => {
    const c = 100 + 15 * Math.sin(i / 3);
    return bar(i, c, c + 3, c - 3, c, 10);
  });
  for (const v of series(compute('choppiness', candles), 'choppiness').data) {
    if (v != null) assert.ok(v >= 0 && v <= 100, `choppiness bound ${v}`);
  }
});

test('trueRange / normalizedAtr / stdDev: exact values', () => {
  const gap = [bar(0, 10, 11, 9, 10), bar(1, 20, 21, 19, 20)];
  assert.deepEqual(series(compute('trueRange', gap), 'trueRange').data, [2, 11]); // gap to prev close
  // Constant 2-wide bars around close 100: ATR = 2, NATR = 2%.
  const steady = Array.from({ length: 20 }, (_, i) => bar(i, 100, 101, 99, 100, 10));
  const natr = series(compute('normalizedAtr', steady), 'normalizedAtr').data;
  assert.deepEqual(natr.slice(0, 13), new Array(13).fill(null));
  assert.ok(near(natr[13], 2));
  assert.ok(near(natr[19], 2));
  // Population SD of 1..20: variance (20^2-1)/12 = 33.25.
  const ramp = Array.from({ length: 20 }, (_, i) => flatBar(i, i + 1, 10));
  assert.ok(near(series(compute('stdDev', ramp), 'stdDev').data[19], Math.sqrt(33.25)));
  const pair = [flatBar(0, 3, 10), flatBar(1, 5, 10)];
  assert.equal(series(compute('stdDev', pair, { length: 2 }), 'stdDev').data[1], 1);
});

test('median / typical / weighted close: exact overlay values', () => {
  const candles = [bar(0, 6, 12, 3, 9)];
  assert.equal(series(compute('medianPrice', candles), 'medianPrice').data[0], 7.5);
  assert.equal(series(compute('typicalPrice', candles), 'typicalPrice').data[0], 8);
  assert.equal(series(compute('weightedClose', candles), 'weightedClose').data[0], 8.25);
  for (const id of ['medianPrice', 'typicalPrice', 'weightedClose', 'vwapSession', 'fractal']) {
    assert.equal(V.INDICATORS_VOL[id].pane, false, `${id} overlay`);
  }
});
