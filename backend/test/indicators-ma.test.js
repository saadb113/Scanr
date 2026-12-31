'use strict';

// Chart indicators family A (indicatorsMA.js): moving averages, bands,
// Alligator, Zig Zag, ADR Projection, pivots, Volatility Stop.
// Frontend ESM is loaded via dynamic import, same as chart-ui-part2.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const CHART = path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'chart');

let MA;
test.before(async () => {
  MA = (await import(pathToFileURL(path.join(CHART, 'indicatorsMA.js')).href)).INDICATORS_MA;
});

const T0 = Date.UTC(2026, 0, 5) / 1000; // a Monday, UTC midnight
// Candles from closes; high/low default to close +/- spread.
const mk = (closes, { spread = 0, volume = 100, step = 3600, start = T0 } = {}) => closes.map((c, i) => ({
  time: start + i * step, open: c, high: c + spread, low: c - spread, close: c,
  volume: Array.isArray(volume) ? volume[i] : volume,
}));
const series = (id, candles, inputs) => MA[id].compute(candles, inputs).series;
const data = (id, candles, inputs, key) => {
  const s = series(id, candles, inputs);
  return (key ? s.find((x) => x.key === key) : s[0]).data;
};
const approx = (actual, expected, eps = 1e-9) => assert.ok(
  actual != null && Math.abs(actual - expected) <= eps,
  `expected ${expected}, got ${actual}`,
);

test('registry shape: every def is complete and overlay (pane false)', () => {
  const expected = ['ma', 'sma', 'ema', 'wma', 'hma', 'alma', 'dema', 'tema', 'vwma',
    'vidya', 'lsma', 'smma', 'guppy', 'emaCross', 'envelope', 'keltner',
    'linregChannel', 'maRibbon', 'alligator', 'zigzag', 'adrProjection',
    'pivotsStandard', 'pivotsHL', 'volatilityStop'];
  assert.deepEqual(Object.keys(MA).sort(), expected.sort());
  for (const [id, def] of Object.entries(MA)) {
    assert.ok(def.label && def.short && def.category && def.description, id);
    assert.equal(def.pane, false, id);
    assert.ok(Array.isArray(def.inputs), id);
    for (const inp of def.inputs) {
      assert.ok(inp.key && inp.label && inp.type && 'def' in inp, `${id}.${inp.key}`);
    }
  }
  assert.equal(MA.linregChannel.label, 'Linear Regression');
  // Screenshot defaults: MA 9 close offset 0 smoothing None length 14.
  const maDefs = Object.fromEntries(MA.ma.inputs.map((i) => [i.key, i.def]));
  assert.deepEqual(maDefs, {
    length: 9, source: 'close', offset: 0, smoothingType: 'None', smoothingLength: 14,
  });
});

test('sma/ema/wma/smma hand-known values on 1..5', () => {
  const c = mk([1, 2, 3, 4, 5]);
  assert.deepEqual(data('sma', c, { length: 3 }), [null, null, 2, 3, 4]);
  // EMA3 TV seeding: seed=1, k=0.5 -> 1, 1.5, 2.25, 3.125, 4.0625.
  assert.deepEqual(data('ema', c, { length: 3 }), [1, 1.5, 2.25, 3.125, 4.0625]);
  // WMA3: (1+4+9)/6, (2+6+12)/6, (3+8+15)/6.
  const w = data('wma', c, { length: 3 });
  assert.equal(w[1], null);
  approx(w[2], 14 / 6); approx(w[3], 20 / 6); approx(w[4], 26 / 6);
  // SMMA3 on 3,6,9,12: seed 6, then (12 + 2*6)/3 = 8.
  assert.deepEqual(data('smma', mk([3, 6, 9, 12]), { length: 3 }), [null, null, 6, 8]);
  // Offset shifts right.
  assert.deepEqual(data('sma', c, { length: 3, offset: 1 }), [null, null, null, 2, 3]);
});

test('generic ma: None = SMA, smoothing pass applies on top', () => {
  const c = mk([1, 2, 3, 4, 5]);
  assert.deepEqual(data('ma', c, { length: 3 }), data('sma', c, { length: 3 }));
  // SMA2 base [_,1.5,2.5,3.5,4.5], SMA2 smoothing -> 2,3,4 from idx2.
  assert.deepEqual(
    data('ma', c, { length: 2, smoothingType: 'SMA', smoothingLength: 2 }),
    [null, null, 2, 3, 4],
  );
  for (const t of ['EMA', 'SMMA', 'WMA']) {
    const d = data('ma', mk(Array.from({ length: 60 }, (_, i) => 100 + i)), { smoothingType: t });
    assert.ok(d.at(-1) > 100 && d.at(-1) < 159, t);
  }
});

test('hma on a linear series equals price once warmed up', () => {
  // Slope-1 series: 2*WMA4 - WMA9 leads by 2/3, WMA3 lags 2/3 -> exact.
  const c = mk(Array.from({ length: 20 }, (_, i) => i + 1));
  const d = data('hma', c, { length: 9 });
  assert.equal(d[9], null); // WMA9 from idx8, outer WMA3 needs 3 diffs
  approx(d[10], 11); approx(d[19], 20);
});

test('alma: constant in = constant out; offset 0.85 hugs recent bars', () => {
  const flat = data('alma', mk(Array(30).fill(50)), {});
  approx(flat.at(-1), 50);
  const rising = mk(Array.from({ length: 30 }, (_, i) => i + 1));
  const front = data('alma', rising, { length: 9, offset: 0.85, sigma: 6 }).at(-1);
  const back = data('alma', rising, { length: 9, offset: 0, sigma: 6 }).at(-1);
  const sma9 = data('sma', rising, { length: 9 }).at(-1);
  assert.ok(front > sma9 && sma9 > back, `front ${front} sma ${sma9} back ${back}`);
  // Independent weight check (Gaussian, m = 0.85*8, s = 9/6).
  const closes = rising.map((x) => x.close).slice(-9);
  const w = closes.map((_, i) => Math.exp(-(((i - 0.85 * 8) ** 2) / (2 * 1.5 ** 2))));
  approx(front, closes.reduce((a, v, i) => a + v * w[i], 0) / w.reduce((a, b) => a + b, 0));
});

test('dema/tema/vidya/lsma: constant series stays constant', () => {
  const c = mk(Array(60).fill(42));
  for (const id of ['dema', 'tema', 'vidya', 'lsma', 'vwma']) {
    const d = data(id, c, {});
    assert.ok(d[0] === null || Math.abs(d[0] - 42) < 1e-9, id);
    approx(d.at(-1), 42, 1e-9);
  }
  // LSMA endpoint on a linear series is the last price.
  const lin = mk(Array.from({ length: 30 }, (_, i) => 10 + 2 * i));
  approx(data('lsma', lin, { length: 5 }).at(-1), 68);
  // VIDYA on a strong trend tracks closer than a plain EMA9 (alpha -> max).
  const vid = data('vidya', lin, { length: 9, cmoLength: 9 }).at(-1);
  const ema9 = data('ema', lin, { length: 9 }).at(-1);
  assert.ok(vid > ema9 && vid <= 68, `vidya ${vid} ema ${ema9}`);
});

test('vwma weights by volume; zero volume is null, never NaN', () => {
  const c = mk([10, 20], { volume: [1, 3] });
  approx(data('vwma', c, { length: 2 })[1], 17.5);
  const zero = data('vwma', mk([10, 20, 30], { volume: 0 }), { length: 2 });
  assert.deepEqual(zero, [null, null, null]);
});

test('envelope percent bands around basis', () => {
  const c = mk(Array(10).fill(100));
  approx(data('envelope', c, { length: 3, percent: 10 }, 'basis').at(-1), 100);
  approx(data('envelope', c, { length: 3, percent: 10 }, 'upper').at(-1), 110);
  approx(data('envelope', c, { length: 3, percent: 10 }, 'lower').at(-1), 90);
});

test('keltner width = 2 * multiplier * ATR', () => {
  // Flat close 100, high/low +/-1 -> TR = 2, ATR = 2, basis EMA = 100.
  const c = mk(Array(30).fill(100), { spread: 1 });
  const inp = { length: 3, multiplier: 2, atrLength: 2 };
  approx(data('keltner', c, inp, 'basis').at(-1), 100);
  approx(data('keltner', c, inp, 'upper').at(-1), 104);
  approx(data('keltner', c, inp, 'lower').at(-1), 96);
});

test('linregChannel: linear series -> bands collapse onto basis', () => {
  const c = mk(Array.from({ length: 120 }, (_, i) => 50 + i));
  approx(data('linregChannel', c, { length: 100 }, 'basis').at(-1), 169);
  approx(data('linregChannel', c, { length: 100 }, 'upper').at(-1), 169);
  approx(data('linregChannel', c, { length: 100 }, 'lower').at(-1), 169);
  const noisy = mk(Array.from({ length: 120 }, (_, i) => 50 + i + (i % 2 ? 3 : -3)));
  const up = data('linregChannel', noisy, { length: 100 }, 'upper').at(-1);
  const mid = data('linregChannel', noisy, { length: 100 }, 'basis').at(-1);
  const dn = data('linregChannel', noisy, { length: 100 }, 'lower').at(-1);
  assert.ok(up > mid && mid > dn);
  approx(up - mid, mid - dn); // symmetric default deviations
});

test('guppy has 12 EMA lines, ribbon has 8 (20..55 step 5)', () => {
  const c = mk(Array.from({ length: 100 }, (_, i) => 100 + Math.sin(i / 5) * 5));
  const g = series('guppy', c, {});
  assert.equal(g.length, 12);
  assert.deepEqual(g.map((s) => s.label),
    [3, 5, 8, 10, 12, 15, 30, 35, 40, 45, 50, 60].map((p) => `EMA ${p}`));
  const r = series('maRibbon', c, {});
  assert.equal(r.length, 8);
  assert.deepEqual(r.map((s) => s.label),
    [20, 25, 30, 35, 40, 45, 50, 55].map((p) => `EMA ${p}`));
});

test('emaCross marks the cross bar only', () => {
  const closes = [...Array(30)].map((_, i) => 100 - i)
    .concat([...Array(30)].map((_, i) => 71 + i * 2));
  const c = mk(closes);
  const up = data('emaCross', c, {}, 'crossUp');
  const down = data('emaCross', c, {}, 'crossDown');
  const upIdx = up.findIndex((v) => v != null);
  assert.ok(upIdx > 30, `cross up at ${upIdx}`);
  assert.equal(up.filter((v) => v != null).length, 1);
  assert.ok(down.filter((v) => v != null).length <= 1);
  approx(up[upIdx], data('emaCross', c, {}, 'fast')[upIdx]);
});

test('alligator: SMMA hl2 displaced by jaw/teeth/lips offsets', () => {
  const c = mk(Array(40).fill(100), { spread: 2 }); // hl2 = 100
  const jaw = data('alligator', c, {}, 'jaw');
  const teeth = data('alligator', c, {}, 'teeth');
  const lips = data('alligator', c, {}, 'lips');
  // RMA13 seeds at idx12, +8 offset -> first jaw value idx20.
  assert.equal(jaw[19], null); approx(jaw[20], 100);
  assert.equal(teeth[11], null); approx(teeth[12], 100); // RMA8 idx7 + 5
  assert.equal(lips[6], null); approx(lips[7], 100); // RMA5 idx4 + 3
});

// Two UTC days: day1 O100 H120 L100 C110 (two bars), day2 flat at 110.
function twoDays() {
  const day = 86400;
  return [
    { time: T0, open: 100, high: 120, low: 105, close: 115, volume: 1 },
    { time: T0 + 3600, open: 115, high: 118, low: 100, close: 110, volume: 1 },
    { time: T0 + day, open: 110, high: 112, low: 108, close: 111, volume: 1 },
    { time: T0 + day + 3600, open: 111, high: 113, low: 109, close: 112, volume: 1 },
  ];
}

test('pivotsStandard from known previous day, all five types', () => {
  const c = twoDays();
  const at = (type, key) => data('pivotsStandard', c, { type }, key);
  // Day 1 has no previous day.
  assert.equal(at('Traditional', 'p')[0], null);
  // Traditional: P=(120+100+110)/3=110, R1=120 S1=100 R2=130 S2=90 R3=140 S3=80.
  approx(at('Traditional', 'p')[2], 110); approx(at('Traditional', 'r1')[2], 120);
  approx(at('Traditional', 's1')[2], 100); approx(at('Traditional', 'r2')[2], 130);
  approx(at('Traditional', 's2')[2], 90); approx(at('Traditional', 'r3')[2], 140);
  approx(at('Traditional', 's3')[2], 80);
  approx(at('Traditional', 'r4')[2], 160); approx(at('Traditional', 'r5')[2], 180);
  // Fibonacci: R1 = 110 + 0.382*20, R3 = 110 + 20.
  approx(at('Fibonacci', 'r1')[2], 117.64); approx(at('Fibonacci', 'r3')[2], 130);
  approx(at('Fibonacci', 's2')[2], 110 - 0.618 * 20);
  // Camarilla: R1 = 110 + 20*1.1/12, R4 = 110 + 20*1.1/2 = 121.
  approx(at('Camarilla', 'r1')[2], 110 + 22 / 12); approx(at('Camarilla', 'r4')[2], 121);
  approx(at('Camarilla', 's4')[2], 99);
  // Woodie: P = (120+100+220)/4 = 110, R1 = 120, S1 = 100.
  approx(at('Woodie', 'p')[2], 110); approx(at('Woodie', 'r1')[2], 120);
  // DM (close > open): X = 2*120+100+110 = 450, P = 112.5, R1 = 125, S1 = 105.
  approx(at('DM', 'p')[2], 112.5); approx(at('DM', 'r1')[2], 125);
  approx(at('DM', 's1')[2], 105); assert.equal(at('DM', 'r2')[2], null);
  // pivotsHL: previous day high/low.
  approx(data('pivotsHL', c, {}, 'high')[3], 120);
  approx(data('pivotsHL', c, {}, 'low')[3], 100);
  assert.equal(data('pivotsHL', c, {}, 'high')[0], null);
});

test('adrProjection: day open +/- ADR of prior 14 days, null before', () => {
  const candles = [];
  for (let d = 0; d < 16; d += 1) {
    // Each day: open 100, range 10 (95..105).
    candles.push({ time: T0 + d * 86400, open: 100, high: 105, low: 98, close: 102, volume: 1 });
    candles.push({ time: T0 + d * 86400 + 3600, open: 102, high: 104, low: 95, close: 100, volume: 1 });
  }
  const upper = data('adrProjection', candles, {}, 'upper');
  const lower = data('adrProjection', candles, {}, 'lower');
  assert.equal(upper[13 * 2], null); // only 13 prior days
  approx(upper[14 * 2], 110); approx(lower[14 * 2], 90);
  approx(data('adrProjection', candles, {}, 'open')[14 * 2], 100);
});

test('zigzag keeps confirmed pivots beyond deviation, nulls between', () => {
  const c = mk([100, 110, 120, 110, 100, 110, 120, 110, 100, 110, 120]);
  const d = data('zigzag', c, { deviation: 5, depth: 2 });
  approx(d[2], 120); approx(d[4], 100); approx(d[6], 120); approx(d[8], 100);
  assert.equal(d[3], null); assert.equal(d[5], null);
  // A 3% wiggle never reaches 5% deviation: only the first pivot stands.
  const small = mk([100, 101.5, 103, 101.5, 100, 101.5, 103, 101.5, 100]);
  const sd = data('zigzag', small, { deviation: 5, depth: 2 });
  assert.equal(sd.filter((v) => v != null).length, 1);
  approx(sd[2], 103);
});

test('volatilityStop trails below an uptrend and flips above after a crash', () => {
  const closes = [...Array(40)].map((_, i) => 100 + i)
    .concat([...Array(20)].map((_, i) => 139 - i * 3));
  const c = mk(closes, { spread: 0.5 });
  const stop = data('volatilityStop', c, { length: 20, multiplier: 2 }, 'stop');
  const trend = data('volatilityStop', c, { length: 20, multiplier: 2 }, 'trend');
  assert.ok(stop[39] < closes[39] && trend[39] === 1, `stop ${stop[39]}`);
  assert.ok(stop.at(-1) > closes.at(-1) && trend.at(-1) === -1, `stop ${stop.at(-1)}`);
});

test('NaN-free and aligned on flat, forex 5-decimal, empty and 1-bar input', () => {
  const flat = mk(Array(200).fill(100), { spread: 0, volume: 0 });
  const forex = mk(
    Array.from({ length: 200 }, (_, i) => 1.085 + Math.sin(i / 7) * 0.00123),
    { spread: 0.00021, volume: 1000 },
  );
  for (const [id, def] of Object.entries(MA)) {
    for (const candles of [flat, forex, [], mk([100])]) {
      const { series: out } = def.compute(candles, {});
      assert.ok(Array.isArray(out) && out.length >= 1, id);
      for (const s of out) {
        assert.ok(s.key && s.label && s.color && s.kind, `${id}.${s.key}`);
        assert.equal(s.data.length, candles.length, `${id}.${s.key} alignment`);
        for (const v of s.data) {
          assert.ok(v === null || Number.isFinite(v), `${id}.${s.key} value ${v}`);
        }
      }
    }
    // No inputs argument at all must also work.
    assert.ok(def.compute(forex).series.length >= 1, id);
  }
});
