'use strict';

// Hand-known tests for chart indicators family D (remaining standard
// Altrady catalogue) in frontend/src/components/chart/indicatorsStd2.js.
// The module is frontend ESM, imported dynamically (same style as
// indicators-vol.test.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const FRONTEND = path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'chart');
const importFrontend = (file) => import(pathToFileURL(path.join(FRONTEND, file)).href);

let M; // indicatorsStd2
test.before(async () => {
  M = await importFrontend('indicatorsStd2.js');
});

const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const DAY = Date.UTC(2024, 0, 2) / 1000; // a UTC midnight, unix seconds
const bar = (i, o, h, l, c, v = 100) => ({ time: DAY + i * 3600, open: o, high: h, low: l, close: c, volume: v });
const flatBar = (i, price, v = 0) => bar(i, price, price, price, price, v);
const closeBar = (i, c, v = 100) => bar(i, c, c, c, c, v);
const series = (out, key) => {
  const s = out.series.find((x) => x.key === key);
  assert.ok(s, `series ${key} exists`);
  return s;
};
const compute = (id, candles, inputs) => M.INDICATORS_STD2[id].compute(candles, inputs);

// ── registry shape ──────────────────────────────────────────────────────────

test('registry: expected ids, def shape, categories from the catalog list', () => {
  const expected = [
    'maCross', 'maEmaCross', 'mcginley', 'maAdaptive', 'maChannel', 'maDouble',
    'maHamming', 'maMultiple', 'maTriple', 'averagePrice', 'chandeKrollStop',
    'linregSlope', 'rankCorrelation', 'regressionTrendInd', 'trendStrength',
    'volatilityIndex', 'bullBearPower', 'ppo', 'chandeForecast',
    'detrendedSyntheticPrice', 'prettyGoodOsc', 'accumulativeSwing',
    'advanceDecline', 'chaikinVolatility', 'netVolume', 'pvo', 'swingIndex',
    'tradeVolumeIndex', 'twiggsMF', 'volumeDelta', 'massIndex',
    'rviVolatility', 'stdError', 'stdErrorBands', 'volCloseClose', 'volOHLC',
    'volZeroTrend', 'highLow52w', 'sessionsInd', 'priceChannel',
  ];
  assert.deepEqual(Object.keys(M.INDICATORS_STD2).sort(), expected.sort());
  const categories = [
    'Moving Average', 'Oscillators', 'Trend', 'Volatility', 'Volume', 'Cycle',
    'Support & Resistance', 'Pattern Recognition', 'Trend & Momentum',
    'Price Action', 'Volatility & Bands', 'Volume & Order Flow',
    'Options & Derivatives', 'Seasonality', 'Liquidity',
  ];
  for (const [id, def] of Object.entries(M.INDICATORS_STD2)) {
    assert.ok(def.label && def.short && def.description, `${id} label/short/description`);
    assert.ok(categories.includes(def.category), `${id} category ${def.category}`);
    assert.equal(typeof def.pane, 'boolean', `${id} pane`);
    assert.ok(Array.isArray(def.inputs), `${id} inputs`);
    for (const input of def.inputs) {
      assert.ok(input.key && input.label && input.type && 'def' in input, `${id} input ${input.key}`);
    }
    assert.equal(typeof def.compute, 'function', `${id} compute`);
  }
  assert.equal(M.INDICATORS_STD2.regressionTrendInd.label, 'Regression Trend');
  // Specified / Altrady defaults pinned in the input definitions.
  const defOf = (id, key) => M.INDICATORS_STD2[id].inputs.find((i) => i.key === key).def;
  assert.equal(defOf('maCross', 'fastLength'), 9);
  assert.equal(defOf('maCross', 'slowLength'), 26);
  assert.equal(defOf('maEmaCross', 'maLength'), 10);
  assert.equal(defOf('maEmaCross', 'emaLength'), 10);
  assert.equal(defOf('mcginley', 'length'), 14);
  assert.equal(defOf('maAdaptive', 'length'), 10);
  assert.equal(defOf('maAdaptive', 'fastLength'), 2);
  assert.equal(defOf('maAdaptive', 'slowLength'), 30);
  assert.equal(defOf('chandeKrollStop', 'length'), 10);
  assert.equal(defOf('chandeKrollStop', 'mult'), 1);
  assert.equal(defOf('chandeKrollStop', 'smoothingLength'), 9);
  assert.equal(defOf('linregSlope', 'length'), 14);
  assert.equal(defOf('rankCorrelation', 'length'), 14);
  assert.equal(defOf('volatilityIndex', 'length'), 22);
  assert.equal(defOf('bullBearPower', 'length'), 13);
  assert.equal(defOf('ppo', 'fastLength'), 12);
  assert.equal(defOf('ppo', 'slowLength'), 26);
  assert.equal(defOf('ppo', 'signalLength'), 9);
  assert.equal(defOf('chandeForecast', 'length'), 14);
  assert.equal(defOf('prettyGoodOsc', 'length'), 14);
  assert.equal(defOf('chaikinVolatility', 'emaLength'), 10);
  assert.equal(defOf('chaikinVolatility', 'rocLength'), 10);
  assert.equal(defOf('pvo', 'fastLength'), 12);
  assert.equal(defOf('pvo', 'slowLength'), 26);
  assert.equal(defOf('pvo', 'signalLength'), 9);
  assert.equal(defOf('twiggsMF', 'length'), 21);
  assert.equal(defOf('massIndex', 'emaLength'), 9);
  assert.equal(defOf('massIndex', 'sumLength'), 25);
  assert.equal(defOf('rviVolatility', 'length'), 14);
  assert.equal(defOf('stdError', 'length'), 21);
  assert.equal(defOf('stdErrorBands', 'length'), 21);
  assert.equal(defOf('stdErrorBands', 'mult'), 2);
  assert.equal(defOf('highLow52w', 'length'), 252);
});

test('every indicator: aligned, finite-or-null, guides numbers, range shape, empty-safe', () => {
  const candles = Array.from({ length: 320 }, (_, i) => {
    const c = 100 + 10 * Math.sin(i / 5) + i * 0.1;
    return bar(i, c - 1, c + 2, c - 2, c, 100 + (i % 7) * 30);
  });
  for (const [id, def] of Object.entries(M.INDICATORS_STD2)) {
    for (const inputs of [undefined, {}, { length: 'junk' }]) {
      const out = def.compute(candles, inputs);
      assert.ok(Array.isArray(out.series) && out.series.length > 0, `${id} series`);
      assert.ok(Array.isArray(out.guides), `${id} guides`);
      for (const g of out.guides) assert.equal(typeof g, 'number', `${id} guide is a number`);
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

test('flat zero-volume (forex-style) feed: NaN-free with neutral fallbacks', () => {
  const candles = Array.from({ length: 300 }, (_, i) => flatBar(i, 1.1, 0));
  for (const [id, def] of Object.entries(M.INDICATORS_STD2)) {
    const out = def.compute(candles, {});
    for (const s of out.series) {
      for (const v of s.data) assert.ok(v === null || Number.isFinite(v), `${id}/${s.key} finite`);
    }
  }
  const last = (id, key, inputs) => series(compute(id, candles, inputs), key).data[299];
  assert.ok(near(last('maCross', 'fast'), 1.1));
  assert.ok(near(last('maCross', 'slow'), 1.1));
  assert.ok(near(last('mcginley', 'mcginley'), 1.1));
  assert.ok(near(last('maAdaptive', 'kama'), 1.1));
  assert.ok(near(last('maChannel', 'upper'), 1.1 * 1.02));
  assert.ok(near(last('maChannel', 'lower'), 1.1 * 0.98));
  assert.ok(near(last('maHamming', 'hamming'), 1.1));
  assert.ok(near(last('averagePrice', 'averagePrice'), 1.1));
  assert.ok(near(last('chandeKrollStop', 'stopLong'), 1.1));
  assert.ok(near(last('chandeKrollStop', 'stopShort'), 1.1));
  assert.ok(near(last('linregSlope', 'slope'), 0));
  assert.equal(last('rankCorrelation', 'rankCorrelation'), 0);
  assert.ok(near(last('regressionTrendInd', 'basis'), 1.1));
  assert.ok(near(last('regressionTrendInd', 'upper'), 1.1));
  assert.equal(last('trendStrength', 'trendStrength'), 0);
  assert.equal(last('trendStrength', 'plusDI'), 0);
  assert.equal(last('volatilityIndex', 'vixFix'), 0);
  assert.equal(last('bullBearPower', 'bullPower'), 0);
  assert.equal(last('bullBearPower', 'bearPower'), 0);
  assert.ok(near(last('ppo', 'ppo'), 0));
  assert.ok(near(last('chandeForecast', 'cfo'), 0));
  assert.ok(near(last('detrendedSyntheticPrice', 'dsp'), 0));
  assert.equal(last('prettyGoodOsc', 'pgo'), 0);
  assert.equal(last('accumulativeSwing', 'asi'), 0);
  assert.equal(last('advanceDecline', 'advanceDecline'), 0);
  assert.equal(last('chaikinVolatility', 'chaikinVolatility'), 0);
  assert.equal(last('netVolume', 'netVolume'), 0);
  assert.equal(last('pvo', 'pvo'), 0);
  assert.equal(last('swingIndex', 'swingIndex'), 0);
  assert.equal(last('tradeVolumeIndex', 'tvi'), 0);
  assert.equal(last('twiggsMF', 'twiggsMF'), 0);
  assert.equal(last('volumeDelta', 'volumeDelta'), 0);
  assert.equal(last('massIndex', 'massIndex'), 25); // ratio defined as 1 when flat
  assert.equal(last('rviVolatility', 'rviVolatility'), 50);
  assert.ok(near(last('stdError', 'stdError'), 0));
  assert.ok(near(last('stdErrorBands', 'upper'), 1.1));
  assert.ok(near(last('stdErrorBands', 'lower'), 1.1));
  assert.equal(last('volCloseClose', 'volCloseClose'), 0);
  assert.equal(last('volOHLC', 'volOHLC'), 0);
  assert.equal(last('volZeroTrend', 'volZeroTrend'), 0);
  assert.ok(near(last('highLow52w', 'high52w'), 1.1));
  assert.ok(near(last('sessionsInd', 'dayHigh'), 1.1));
  assert.ok(near(last('priceChannel', 'upper'), 1.1));
  assert.ok(near(last('priceChannel', 'lower'), 1.1));
});

// ── moving averages ─────────────────────────────────────────────────────────

test('maCross / maDouble / maTriple / maMultiple: SMA values and type select', () => {
  const candles = [10, 12, 14, 16].map((c, i) => closeBar(i, c));
  const cross = compute('maCross', candles, { fastLength: 2, slowLength: 4 });
  assert.deepEqual(series(cross, 'fast').data, [null, 11, 13, 15]);
  assert.deepEqual(series(cross, 'slow').data, [null, null, null, 13]);
  // EMA type: EMA2 seeds at SMA(10,12)=11 then k=2/3: 11+2/3*(14-11)=13.
  const emaCross = compute('maCross', candles, { fastLength: 2, slowLength: 4, maType: 'EMA' });
  assert.ok(near(series(emaCross, 'fast').data[2], 13));
  const dbl = compute('maDouble', candles, { length1: 2, length2: 4 });
  assert.equal(series(dbl, 'ma1').data[3], 15);
  assert.equal(series(dbl, 'ma2').data[3], 13);
  const triple = compute('maTriple', candles, { length1: 1, length2: 2, length3: 4 });
  assert.equal(series(triple, 'ma1').data[3], 16);
  assert.equal(series(triple, 'ma2').data[3], 15);
  assert.equal(series(triple, 'ma3').data[3], 13);
  const multiple = compute('maMultiple', candles, { length1: 1, length2: 2, length3: 3, length4: 4, length5: 4 });
  assert.equal(multiple.series.length, 5);
  assert.equal(series(multiple, 'ma3').data[3], 14); // (12+14+16)/3
  assert.equal(series(multiple, 'ma5').data[3], 13);
});

test('maEmaCross: SMA vs EMA both seeded, EMA reacts faster after a jump', () => {
  const candles = Array.from({ length: 11 }, (_, i) => closeBar(i, i < 10 ? 10 : 20));
  const out = compute('maEmaCross', candles, {});
  assert.equal(series(out, 'ma').data[9], 10);
  assert.equal(series(out, 'ema').data[9], 10);
  assert.equal(series(out, 'ma').data[10], 11); // (9*10+20)/10
  assert.ok(near(series(out, 'ema').data[10], 10 + (2 / 11) * 10));
});

test('mcginley: SMA seed then dynamic recursion', () => {
  const candles = [10, 12, 14].map((c, i) => closeBar(i, c));
  const data = series(compute('mcginley', candles, { length: 2 }), 'mcginley').data;
  assert.equal(data[0], null);
  assert.equal(data[1], 11);
  // 11 + (14-11) / (0.6*2*(14/11)^4)
  assert.ok(near(data[2], 11 + 3 / (1.2 * (14 / 11) ** 4)));
});

test('maAdaptive (KAMA): efficiency ratio 1 on a straight ramp', () => {
  const candles = [10, 12, 14].map((c, i) => closeBar(i, c));
  const data = series(compute('maAdaptive', candles, { length: 2 }), 'kama').data;
  assert.equal(data[1], 11); // SMA seed
  // ER = |14-10|/(2+2) = 1, SC = (2/3)^2 = 4/9, KAMA = 11 + 4/9*(14-11).
  assert.ok(near(data[2], 11 + 4 / 3));
});

test('maChannel: percent bands around the MA', () => {
  const candles = [100, 100, 100].map((c, i) => closeBar(i, c));
  const out = compute('maChannel', candles, { length: 2, percent: 2.5 });
  assert.equal(series(out, 'basis').data[2], 100);
  assert.equal(series(out, 'upper').data[2], 102.5);
  assert.equal(series(out, 'lower').data[2], 97.5);
});

test('maHamming: Hamming weights 0.08 / 1 / 0.08 for length 3', () => {
  const candles = [0, 10, 0].map((c, i) => closeBar(i, c));
  const data = series(compute('maHamming', candles, { length: 3 }), 'hamming').data;
  assert.deepEqual(data.slice(0, 2), [null, null]);
  assert.ok(near(data[2], 10 / 1.16));
  const one = series(compute('maHamming', candles, { length: 1 }), 'hamming').data;
  assert.deepEqual(one, [0, 10, 0]);
});

test('averagePrice: ohlc4', () => {
  const out = compute('averagePrice', [bar(0, 10, 14, 8, 12)], {});
  assert.equal(series(out, 'averagePrice').data[0], 11);
});

// ── trend / regression ──────────────────────────────────────────────────────

test('chandeKrollStop: hand-worked stops, smoothing warmup', () => {
  const candles = [
    bar(0, 9, 10, 8, 9),
    bar(1, 10, 11, 9, 10),
    bar(2, 11, 12, 10, 11),
  ];
  const out = compute('chandeKrollStop', candles, { length: 2, mult: 1, smoothingLength: 2 });
  // ATR2 = 2 throughout; firstLong = [null, 11-2, 12-2], firstShort = [null, 8+2, 9+2].
  // Smoothed over 2: stopLong[2] = max(9,10) = 10, stopShort[2] = min(10,11) = 10.
  assert.deepEqual(series(out, 'stopLong').data.slice(0, 2), [null, null]);
  assert.equal(series(out, 'stopLong').data[2], 10);
  assert.equal(series(out, 'stopShort').data[2], 10);
});

test('linregSlope: exact slope of a linear series, 0 when flat', () => {
  const candles = [10, 12, 14, 16].map((c, i) => closeBar(i, c));
  const data = series(compute('linregSlope', candles, { length: 3 }), 'slope').data;
  assert.deepEqual(data.slice(0, 2), [null, null]);
  assert.ok(near(data[2], 2));
  assert.ok(near(data[3], 2));
});

test('rankCorrelation: monotonic +1/-1, hand-ranked 0.5', () => {
  const up = [10, 20, 30].map((c, i) => closeBar(i, c));
  assert.ok(near(series(compute('rankCorrelation', up, { length: 3 }), 'rankCorrelation').data[2], 1));
  const down = [30, 20, 10].map((c, i) => closeBar(i, c));
  assert.ok(near(series(compute('rankCorrelation', down, { length: 3 }), 'rankCorrelation').data[2], -1));
  // Ranks [1,3,2] vs time [1,2,3]: Pearson = 1/sqrt(2*2) = 0.5.
  const mixed = [10, 30, 20].map((c, i) => closeBar(i, c));
  assert.ok(near(series(compute('rankCorrelation', mixed, { length: 3 }), 'rankCorrelation').data[2], 0.5));
});

test('regressionTrendInd: endpoint +/- deviation * residual stdev', () => {
  const candles = [10, 12, 11].map((c, i) => closeBar(i, c));
  const out = compute('regressionTrendInd', candles, { length: 3, deviation: 2 });
  // Fit slope 0.5 intercept 10.5, endpoint 11.5; residuals -0.5/1/-0.5,
  // population residual stdev = sqrt(1.5/3) = sqrt(0.5).
  assert.ok(near(series(out, 'basis').data[2], 11.5));
  assert.ok(near(series(out, 'upper').data[2], 11.5 + 2 * Math.sqrt(0.5)));
  assert.ok(near(series(out, 'lower').data[2], 11.5 - 2 * Math.sqrt(0.5)));
});

test('trendStrength: ADX 100 on a clean ramp, DI warmup before ADX', () => {
  const candles = Array.from({ length: 6 }, (_, i) => {
    const c = 10 + i;
    return bar(i, c, c + 0.5, c - 0.5, c);
  });
  const out = compute('trendStrength', candles, { length: 2 });
  // +DM = 1, -DM = 0, TR = 1.5 each bar: +DI = 100*2/3, -DI = 0, DX = 100.
  assert.ok(near(series(out, 'plusDI').data[2], 200 / 3));
  assert.equal(series(out, 'minusDI').data[2], 0);
  assert.equal(series(out, 'trendStrength').data[2], null); // ADX seeds from 2 DX values
  assert.ok(near(series(out, 'trendStrength').data[3], 100));
  assert.deepEqual(out.range, { minValue: 0, maxValue: 100 });
});

test('volatilityIndex: Williams VIX Fix exact value', () => {
  const candles = [bar(0, 10, 10, 10, 10), bar(1, 20, 20, 20, 20), bar(2, 10, 10, 5, 10)];
  const data = series(compute('volatilityIndex', candles, { length: 3 }), 'vixFix').data;
  assert.equal(data[2], 75); // 100*(20-5)/20
});

// ── oscillators ─────────────────────────────────────────────────────────────

test('bullBearPower: high/low minus EMA of close', () => {
  const candles = [bar(0, 10, 12, 9, 10), bar(1, 10, 13, 8, 11)];
  const out = compute('bullBearPower', candles, { length: 1 }); // EMA1 = close
  assert.deepEqual(series(out, 'bullPower').data, [2, 2]);
  assert.deepEqual(series(out, 'bearPower').data, [-1, -3]);
});

test('ppo / pvo: percent oscillator, signal and histogram', () => {
  const candles = [closeBar(0, 10, 10), closeBar(1, 20, 20)];
  const ppo = compute('ppo', candles, { fastLength: 1, slowLength: 2, signalLength: 1 });
  // EMA1 = 20, EMA2 seed = 15: PPO = 100*5/15; signal (EMA1) = PPO, hist 0.
  assert.ok(near(series(ppo, 'ppo').data[1], 100 / 3));
  assert.ok(near(series(ppo, 'signal').data[1], 100 / 3));
  assert.ok(near(series(ppo, 'histogram').data[1], 0));
  const pvo = compute('pvo', candles, { fastLength: 1, slowLength: 2, signalLength: 1 });
  assert.ok(near(series(pvo, 'pvo').data[1], 100 / 3)); // same shape on volume 10 -> 20
});

test('chandeForecast: percent deviation from regression endpoint', () => {
  const candles = [10, 12, 11].map((c, i) => closeBar(i, c));
  const data = series(compute('chandeForecast', candles, { length: 3 }), 'cfo').data;
  assert.ok(near(data[2], (100 * (11 - 11.5)) / 11));
  const linear = [10, 12, 14].map((c, i) => closeBar(i, c));
  assert.ok(near(series(compute('chandeForecast', linear, { length: 3 }), 'cfo').data[2], 0));
});

test('detrendedSyntheticPrice: quarter-cycle EMA minus half-cycle EMA', () => {
  // Length 20 -> fast EMA5, slow EMA10. Flat 10 then a jump to 20.
  const candles = Array.from({ length: 11 }, (_, i) => closeBar(i, i < 10 ? 10 : 20));
  const data = series(compute('detrendedSyntheticPrice', candles, { length: 20, source: 'close' }), 'dsp').data;
  assert.equal(data[8], null); // slow EMA10 still warming up
  assert.ok(near(data[9], 0));
  // EMA5 = 10 + 10/3, EMA10 = 10 + 20/11, DSP = 10/3 - 20/11.
  assert.ok(near(data[10], 10 / 3 - 20 / 11));
});

test('prettyGoodOsc: distance from SMA in EMA-of-true-range units', () => {
  const candles = [bar(0, 10, 11, 9, 10), bar(1, 12, 13, 11, 12)];
  const data = series(compute('prettyGoodOsc', candles, { length: 2 }), 'pgo').data;
  // SMA2 = 11; TR = [2, 3], EMA2 seed = 2.5; PGO = (12-11)/2.5 = 0.4.
  assert.ok(near(data[1], 0.4));
});

test('swingIndex / accumulativeSwing: Wilder hand-worked bar', () => {
  const candles = [bar(0, 10, 11, 9, 10), bar(1, 10, 13, 10, 12), bar(2, 12, 12, 12, 12)];
  // Bar 1: A=3 B=0 range=3 D=0 K=3 R=3, numerator 2 + 1 + 0 = 3,
  // SI = 50 * (3/3) * (3/10) = 15. Bar 2: A=0 B=0 range=0 D=2, R=0.5,
  // numerator 0 + 0 + 0.25*2 = 0.5, K=0 so SI = 0.
  const si = series(compute('swingIndex', candles, {}), 'swingIndex').data;
  assert.equal(si[0], null);
  assert.ok(near(si[1], 15));
  assert.ok(near(si[2], 0));
  const asi = series(compute('accumulativeSwing', candles, {}), 'asi').data;
  assert.deepEqual(asi, [0, 15, 15]);
  // Halving the limit move doubles the scale.
  const si5 = series(compute('swingIndex', candles, { limitMove: 5 }), 'swingIndex').data;
  assert.ok(near(si5[1], 30));
});

// ── volume ──────────────────────────────────────────────────────────────────

test('advanceDecline: up/down volume approximation, bounded', () => {
  const candles = [closeBar(0, 10, 999), closeBar(1, 11, 100), closeBar(2, 10, 50)];
  const data = series(compute('advanceDecline', candles, { length: 2 }), 'advanceDecline').data;
  assert.equal(data[0], null);
  assert.equal(data[1], 1); // only up volume in window (first bar neutral)
  assert.ok(near(data[2], (100 - 50) / 150));
});

test('chaikinVolatility: percent change of EMA of range', () => {
  const candles = [
    bar(0, 10, 11, 9, 10), // range 2
    bar(1, 10, 11, 9, 10), // range 2
    bar(2, 10, 12, 8, 10), // range 4
  ];
  const data = series(compute('chaikinVolatility', candles, { emaLength: 1, rocLength: 2 }), 'chaikinVolatility').data;
  assert.deepEqual(data.slice(0, 2), [null, null]);
  assert.equal(data[2], 100); // (4-2)/2 * 100
});

test('netVolume: signed by close direction', () => {
  const candles = [closeBar(0, 10, 5), closeBar(1, 11, 100), closeBar(2, 11, 40), closeBar(3, 9, 30)];
  const data = series(compute('netVolume', candles, {}), 'netVolume').data;
  assert.deepEqual(data, [null, 100, 0, -30]);
});

test('tradeVolumeIndex: direction persists inside the minimum tick', () => {
  const candles = [closeBar(0, 10, 100), closeBar(1, 11, 10), closeBar(2, 10.8, 20), closeBar(3, 10, 30)];
  const data = series(compute('tradeVolumeIndex', candles, { minTick: 0.5 }), 'tvi').data;
  // +10 (up), +20 (move -0.2 inside tick, still accumulation), -30 (down).
  assert.deepEqual(data, [0, 10, 30, 0]);
});

test('twiggsMF: close at true high scores +1, at true low -1', () => {
  const candles = [bar(0, 10, 10, 10, 10, 100), bar(1, 11, 12, 10, 12, 100), bar(2, 11, 12, 10, 10, 100)];
  const data = series(compute('twiggsMF', candles, { length: 1 }), 'twiggsMF').data;
  assert.equal(data[0], null);
  assert.equal(data[1], 1); // true range 10..12, close 12
  assert.equal(data[2], -1); // true range 10..12 (prev close 12), close 10
});

test('volumeDelta: close-location approximation', () => {
  const candles = [bar(0, 11, 12, 10, 11.5, 100), bar(1, 10, 12, 10, 10, 100), bar(2, 10, 10, 10, 10, 100)];
  const data = series(compute('volumeDelta', candles, {}), 'volumeDelta').data;
  assert.deepEqual(data, [50, -100, 0]);
});

// ── volatility ──────────────────────────────────────────────────────────────

test('massIndex: constant range gives ratio 1 per bar', () => {
  const candles = Array.from({ length: 6 }, (_, i) => bar(i, 10, 11, 9, 10));
  const data = series(compute('massIndex', candles, { emaLength: 2, sumLength: 3 }), 'massIndex').data;
  // EMA2 of range seeds at bar 1, double EMA at bar 2, sum of 3 ratios at bar 4.
  assert.deepEqual(data.slice(0, 4), [null, null, null, null]);
  assert.ok(near(data[4], 3));
  assert.ok(near(data[5], 3));
});

test('rviVolatility: up-stdev vs down-stdev extremes', () => {
  const candles = [10, 11, 10].map((c, i) => closeBar(i, c));
  const data = series(compute('rviVolatility', candles, { length: 1, stdevLength: 2 }), 'rviVolatility').data;
  assert.equal(data[0], null);
  assert.equal(data[1], 100); // stdev assigned to up side only
  assert.equal(data[2], 0); // assigned to down side only
});

test('stdError / stdErrorBands: residual scatter around the fit', () => {
  const candles = [10, 12, 11].map((c, i) => closeBar(i, c));
  const se = series(compute('stdError', candles, { length: 3 }), 'stdError').data;
  assert.ok(near(se[2], Math.sqrt(1.5))); // SSE 1.5 / (3-2)
  const bands = compute('stdErrorBands', candles, { length: 3, mult: 2, smoothingLength: 1 });
  assert.ok(near(series(bands, 'basis').data[2], 11.5));
  assert.ok(near(series(bands, 'upper').data[2], 11.5 + 2 * Math.sqrt(1.5)));
  assert.ok(near(series(bands, 'lower').data[2], 11.5 - 2 * Math.sqrt(1.5)));
  // Perfectly linear prices have zero standard error.
  const linear = [10, 12, 14, 16].map((c, i) => closeBar(i, c));
  assert.ok(near(series(compute('stdError', linear, { length: 3 }), 'stdError').data[3], 0));
});

test('volCloseClose vs volZeroTrend: demeaned stdev vs RMS log return', () => {
  const candles = [100, 110, 99].map((c, i) => closeBar(i, c));
  const inputs = { length: 2, periodsPerYear: 1 };
  const cc = series(compute('volCloseClose', candles, inputs), 'volCloseClose').data;
  const zt = series(compute('volZeroTrend', candles, inputs), 'volZeroTrend').data;
  const a = Math.log(1.1);
  const b = Math.log(0.9);
  assert.ok(near(cc[2], (Math.abs(a - b) / 2) * 100));
  assert.ok(near(zt[2], Math.sqrt((a * a + b * b) / 2) * 100));
  // Steady +10% bars: demeaned vol is 0, zero-trend vol is the drift itself.
  const ramp = [100, 110, 121].map((c, i) => closeBar(i, c));
  assert.ok(near(series(compute('volCloseClose', ramp, inputs), 'volCloseClose').data[2], 0));
  assert.ok(near(series(compute('volZeroTrend', ramp, inputs), 'volZeroTrend').data[2], Math.log(1.1) * 100));
});

test('volOHLC: Garman-Klass variance, annualised percent', () => {
  const candles = [bar(0, 10, 11, 10, 10)];
  const data = series(compute('volOHLC', candles, { length: 1, periodsPerYear: 1 }), 'volOHLC').data;
  // C = O so the body term vanishes: sqrt(0.5 * ln(1.1)^2) * 100.
  assert.ok(near(data[0], (Math.log(1.1) / Math.sqrt(2)) * 100));
});

// ── levels / sessions / channels ────────────────────────────────────────────

test('highLow52w: rolling extremes with full warmup', () => {
  const candles = [bar(0, 10, 12, 9, 10), bar(1, 10, 15, 8, 10), bar(2, 10, 11, 7, 10), bar(3, 10, 10, 9, 10)];
  const out = compute('highLow52w', candles, { length: 3 });
  assert.deepEqual(series(out, 'high52w').data, [null, null, 15, 15]);
  assert.deepEqual(series(out, 'low52w').data, [null, null, 7, 7]);
});

test('sessionsInd: UTC day lines, session ranges carried forward, daily reset', () => {
  const at = (dayOffset, hour, o, h, l, c) => ({
    time: DAY + dayOffset * 86400 + hour * 3600, open: o, high: h, low: l, close: c, volume: 100,
  });
  const candles = [
    at(0, 1, 9.5, 10, 9, 9.5), // Asia
    at(0, 2, 10, 11, 9.5, 10.5), // Asia extends
    at(0, 9, 10.5, 12, 10, 11), // London
    at(0, 14, 11, 13, 10.5, 12), // London + New York overlap
    at(1, 1, 12, 12.5, 11.5, 12), // next UTC day, Asia resets
  ];
  const out = compute('sessionsInd', candles, {});
  assert.deepEqual(series(out, 'dayOpen').data, [9.5, 9.5, 9.5, 9.5, 12]);
  assert.deepEqual(series(out, 'dayHigh').data, [10, 11, 12, 13, 12.5]);
  assert.deepEqual(series(out, 'dayLow').data, [9, 9, 9, 9, 11.5]);
  assert.deepEqual(series(out, 'asiaHigh').data, [10, 11, 11, 11, 12.5]); // carried, then reset
  assert.deepEqual(series(out, 'asiaLow').data, [9, 9, 9, 9, 11.5]);
  assert.deepEqual(series(out, 'londonHigh').data, [null, null, 12, 13, 13]);
  assert.deepEqual(series(out, 'londonLow').data, [null, null, 10, 10, 10]);
  assert.deepEqual(series(out, 'newYorkHigh').data, [null, null, null, 13, 13]);
  assert.deepEqual(series(out, 'newYorkLow').data, [null, null, null, 10.5, 10.5]);
  const dayOnly = compute('sessionsInd', candles, { showAsia: false, showLondon: false, showNewYork: false });
  assert.deepEqual(dayOnly.series.map((s) => s.key), ['dayOpen', 'dayHigh', 'dayLow']);
});

test('priceChannel: Donchian-style channel with midpoint and offset', () => {
  const candles = [bar(0, 10, 12, 9, 10), bar(1, 10, 15, 8, 10), bar(2, 10, 11, 7, 10)];
  const out = compute('priceChannel', candles, { length: 3 });
  assert.equal(series(out, 'upper').data[2], 15);
  assert.equal(series(out, 'lower').data[2], 7);
  assert.equal(series(out, 'basis').data[2], 11);
  const shifted = compute('priceChannel', [...candles, bar(3, 10, 10, 9, 10)], { length: 3, offset: 1 });
  assert.equal(series(shifted, 'upper').data[2], null);
  assert.equal(series(shifted, 'upper').data[3], 15);
});
