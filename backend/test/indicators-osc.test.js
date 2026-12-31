'use strict';
// Family B chart indicators (oscillators/momentum): hand-known values,
// bounds, and NaN-freedom on flat / forex-scale / random data.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..', '..');
let IND;
test.before(async () => {
  const mod = await import(pathToFileURL(
    path.join(root, 'frontend/src/components/chart/indicatorsOsc.js'),
  ).href);
  IND = mod.INDICATORS_OSC;
});

const candle = (i, open, high, low, close, volume = 1000) => ({
  time: i * 60000, open, high, low, close, volume,
});
const flat = (n = 300, price = 100, volume = 1000) => Array.from(
  { length: n }, (_, i) => candle(i, price, price, price, price, volume),
);
// o=h=l=c following fn(i)
const line = (n, fn, volume = 1000) => Array.from({ length: n }, (_, i) => {
  const p = fn(i);
  return candle(i, p, p, p, p, volume);
});
// deterministic random walk with wicks
const walk = (n = 300, start = 100, scale = 1, volume = 1000) => {
  let seed = 987654321;
  const rnd = () => { seed = (1664525 * seed + 1013904223) >>> 0; return seed / 0x100000000; };
  const out = [];
  let price = start;
  for (let i = 0; i < n; i += 1) {
    const open = price;
    const close = Math.max(scale * 0.01, open + (rnd() - 0.48) * 2 * scale);
    out.push(candle(i, open, Math.max(open, close) + rnd() * scale,
      Math.min(open, close) - rnd() * scale, close, volume === 0 ? 0 : volume * (0.5 + rnd())));
    price = close;
  }
  return out;
};

function run(id, candles, overrides = {}) {
  const def = IND[id];
  assert.ok(def, `missing indicator ${id}`);
  const inputs = {};
  for (const input of def.inputs) inputs[input.key] = input.def;
  return def.compute(candles, { ...inputs, ...overrides }, { compareCandles: candles });
}
const series = (id, candles, overrides, key) => {
  const out = run(id, candles, overrides);
  const s = key ? out.series.find((x) => x.key === key) : out.series[0];
  assert.ok(s, `${id} missing series ${key}`);
  return s;
};
const last = (arr) => [...arr].reverse().find((v) => v != null);
const approx = (actual, expected, tol = 1e-9, label = '') => {
  assert.ok(actual != null && Number.isFinite(actual), `${label} not finite: ${actual}`);
  assert.ok(Math.abs(actual - expected) <= tol, `${label} actual=${actual} expected=${expected}`);
};

const EXPECTED_IDS = [
  'ao', 'bop', 'bbPercentB', 'bbWidth', 'cmf', 'chaikinOsc', 'chande',
  'chopZone', 'connorsRsi', 'coppock', 'correlation', 'dpo', 'elderForce',
  'eom', 'fisher', 'histVol', 'klinger', 'kst', 'momentum', 'priceOsc',
  'pvt', 'roc', 'rsiMa', 'rsiDiv', 'schaff', 'trix', 'tsi', 'ultimate',
  'vortex', 'relativeVigor',
];

test('registry shape: ids, pane, aligned finite-or-null series', () => {
  assert.deepEqual(Object.keys(IND).sort(), [...EXPECTED_IDS].sort());
  const candles = walk(300);
  for (const [id, def] of Object.entries(IND)) {
    assert.equal(def.pane, true, id);
    assert.ok(def.label && def.short && def.category && def.description, id);
    assert.ok(Array.isArray(def.inputs), id);
    const out = run(id, candles);
    assert.ok(Array.isArray(out.series) && out.series.length >= 1, id);
    assert.ok(Array.isArray(out.guides), id);
    assert.ok(out.range === null || (Array.isArray(out.range) && out.range.length === 2), id);
    for (const s of out.series) {
      assert.equal(s.data.length, candles.length, `${id}/${s.key} alignment`);
      assert.ok(s.data.some((v) => v != null), `${id}/${s.key} never valid on 300 bars`);
      if (s.colors) assert.equal(s.colors.length, candles.length, `${id}/${s.key} colors alignment`);
    }
  }
});

test('ao: linear slope 1 gives SMA5-SMA34 = 14.5, hist colors follow direction', () => {
  const up = series('ao', line(100, (i) => 100 + i));
  assert.equal(up.data[32], null);
  approx(up.data[33], 14.5, 1e-9, 'ao first');
  approx(last(up.data), 14.5, 1e-9, 'ao last');
  assert.equal(up.kind, 'hist');
  assert.equal(last(up.colors), '#089981');
  // accelerating decline -> AO falling bar to bar -> red
  const down = series('ao', line(100, (i) => 10000 - i * i));
  assert.equal(last(down.colors), '#F23645');
  approx(last(series('ao', flat(100)).data), 0, 1e-12, 'ao flat');
});

test('bop: (11-10)/(12-9)=1/3 at smoothing 1; flat = 0', () => {
  const candles = Array.from({ length: 30 }, (_, i) => candle(i, 10, 12, 9, 11));
  approx(series('bop', candles, { length: 1 }).data[0], 1 / 3, 1e-12, 'bop');
  approx(last(series('bop', flat(50)).data), 0, 1e-12, 'bop flat');
});

test('bbPercentB / bbWidth: exact on [10,20] window, flat conventions', () => {
  const candles = line(10, (i) => (i % 2 === 0 ? 10 : 20));
  // window [10,20]: mid 15, sd 5, bands 5..25
  approx(series('bbPercentB', candles, { length: 2 }).data[1], 0.75, 1e-12, '%B');
  approx(series('bbWidth', candles, { length: 2 }).data[1], (20 / 15) * 100, 1e-9, 'BBW');
  approx(last(series('bbPercentB', flat(50)).data), 0.5, 1e-12, '%B flat');
  approx(last(series('bbWidth', flat(50)).data), 0, 1e-12, 'BBW flat');
});

test('cmf: flat = 0, closes at high = 1; chaikinOsc flat = 0', () => {
  approx(last(series('cmf', flat(50)).data), 0, 1e-12, 'cmf flat');
  const atHigh = Array.from({ length: 50 }, (_, i) => candle(i, 10, 11, 9, 11));
  approx(last(series('cmf', atHigh).data), 1, 1e-12, 'cmf at high');
  approx(last(series('chaikinOsc', flat(50)).data), 0, 1e-12, 'chaikin flat');
});

test('chande: strictly rising = 100, flat = 0', () => {
  approx(last(series('chande', line(50, (i) => 100 + i)).data), 100, 1e-12, 'cmo up');
  approx(last(series('chande', flat(50)).data), 0, 1e-12, 'cmo flat');
});

test('chopZone: strong linear trend positive degrees, flat = 0', () => {
  const up = series('chopZone', line(200, (i) => 100 + i));
  assert.ok(last(up.data) > 0.5, `chopZone up ${last(up.data)}`);
  approx(last(series('chopZone', flat(200)).data), 0, 1e-12, 'chopZone flat');
  for (const v of series('chopZone', walk(300)).data) {
    if (v != null) assert.ok(v >= -1 && v <= 1, `chopZone bound ${v}`);
  }
});

test('connorsRsi: bounded 0..100, flat = (50+50+0)/3', () => {
  for (const v of series('connorsRsi', walk(300)).data) {
    if (v != null) assert.ok(v >= 0 && v <= 100, `crsi bound ${v}`);
  }
  approx(last(series('connorsRsi', flat(200)).data), 100 / 3, 1e-9, 'crsi flat');
});

test('coppock: sign follows trend', () => {
  assert.ok(last(series('coppock', line(100, (i) => 100 + i)).data) > 0);
  assert.ok(last(series('coppock', line(100, (i) => 300 - i)).data) < 0);
  approx(last(series('coppock', flat(100)).data), 0, 1e-12, 'coppock flat');
});

test('correlation: vs compare symbol, same = 1, inverse = -1, flat = null', () => {
  const up = line(100, (i) => 100 + i);
  const down = line(100, (i) => 300 - i);
  const corr = (a, b) => IND.correlation.compute(a, { length: 20, source: 'close' }, { compareCandles: b }).series[0].data;
  approx(last(corr(up, up)), 1, 1e-12, 'corr same');
  approx(last(corr(up, down)), -1, 1e-12, 'corr inverse');
  assert.equal(last(corr(flat(100), up)), undefined, 'corr flat null');
});

test('dpo: linear slope 1, length 21 -> 21, warmup until bar 31', () => {
  const dpo = series('dpo', line(100, (i) => 100 + i));
  assert.equal(dpo.data[30], null);
  approx(dpo.data[31], 21, 1e-9, 'dpo first');
  approx(last(dpo.data), 21, 1e-9, 'dpo last');
});

test('elderForce / eom / histVol: flat = 0; constant log-return vol = 0', () => {
  approx(last(series('elderForce', flat(100)).data), 0, 1e-12, 'efi flat');
  approx(last(series('eom', flat(100)).data), 0, 1e-12, 'eom flat');
  approx(last(series('histVol', flat(100)).data), 0, 1e-12, 'histVol flat');
  approx(last(series('histVol', line(100, (i) => 100 * 1.01 ** i)).data), 0, 1e-9, 'histVol const growth');
  assert.ok(last(series('histVol', walk(300)).data) > 0);
});

test('fisher: bounded, trigger is prior fisher, flat = 0', () => {
  const out = run('fisher', walk(300));
  const [fish, trigger] = out.series;
  for (let i = 0; i < fish.data.length; i += 1) {
    if (fish.data[i] != null) assert.ok(Math.abs(fish.data[i]) < 10, `fisher bound ${fish.data[i]}`);
    if (i > 0) assert.equal(trigger.data[i], fish.data[i - 1]);
  }
  approx(last(series('fisher', flat(100)).data), 0, 1e-12, 'fisher flat');
});

test('momentum / roc: exact values and length override', () => {
  const mom = series('momentum', line(50, (i) => 100 + 2 * i));
  assert.equal(mom.data[9], null);
  approx(mom.data[10], 20, 1e-12, 'momentum 10');
  approx(series('momentum', line(50, (i) => 100 + 2 * i), { length: 5 }).data[5], 10, 1e-12, 'momentum 5');
  const jump = line(20, (i) => (i < 9 ? 100 : 110));
  approx(series('roc', jump).data[9], 10, 1e-12, 'roc 9');
});

test('pvt: exact cumulative values', () => {
  const candles = [candle(0, 100, 100, 100, 100, 0), candle(1, 100, 110, 100, 110, 1000),
    candle(2, 110, 110, 99, 99, 1000)];
  const pvt = series('pvt', candles);
  approx(pvt.data[0], 0, 1e-12, 'pvt0');
  approx(pvt.data[1], 100, 1e-12, 'pvt1');
  approx(pvt.data[2], 0, 1e-9, 'pvt2');
});

test('tsi / trix: constant price = 0', () => {
  const tsi = series('tsi', flat(300, 50));
  assert.ok(tsi.data.some((v) => v != null));
  for (const v of tsi.data) if (v != null) approx(v, 0, 1e-12, 'tsi const');
  const trix = series('trix', flat(300, 50));
  assert.ok(trix.data.some((v) => v != null));
  for (const v of trix.data) if (v != null) approx(v, 0, 1e-12, 'trix const');
});

test('ultimate: bounded 0..100, flat = 50', () => {
  for (const v of series('ultimate', walk(300)).data) {
    if (v != null) assert.ok(v >= 0 && v <= 100, `uo bound ${v}`);
  }
  approx(last(series('ultimate', flat(100)).data), 50, 1e-12, 'uo flat');
});

test('vortex: exact on wick linear candles, flat = 1/1', () => {
  // close rises 1/bar, high=close+1, low=close-1:
  // VM+ = |h - prevLow| = 3, VM- = |l - prevHigh| = 1, TR = 2
  const candles = Array.from({ length: 50 }, (_, i) => candle(i, 100 + i, 101 + i, 99 + i, 100 + i));
  const out = run('vortex', candles);
  approx(last(out.series[0].data), 1.5, 1e-12, '+VI');
  approx(last(out.series[1].data), 0.5, 1e-12, '-VI');
  const flatOut = run('vortex', flat(50));
  approx(last(flatOut.series[0].data), 1, 1e-12, '+VI flat');
  approx(last(flatOut.series[1].data), 1, 1e-12, '-VI flat');
});

test('rsiMa: every MA type produces a bounded RSI and MA', () => {
  for (const maType of ['SMA', 'EMA', 'SMMA', 'WMA']) {
    const out = run('rsiMa', walk(300), { maType });
    assert.equal(out.series.length, 2, maType);
    for (const s of out.series) {
      assert.ok(s.data.some((v) => v != null), `${maType}/${s.key}`);
      for (const v of s.data) if (v != null) assert.ok(v >= 0 && v <= 100, `${maType} bound ${v}`);
    }
  }
});

test('rsiDiv: markers at RSI value and bearish divergence is detected', () => {
  const closes = [100];
  for (let i = 0; i < 15; i += 1) closes.push(closes[closes.length - 1] + 2); // to 130, RSI 100
  for (let i = 0; i < 10; i += 1) closes.push(closes[closes.length - 1] - 2); // to 110
  for (let i = 0; i < 30; i += 1) { // weaker rise (+3/-2) past 130, RSI well below 100
    closes.push(closes[closes.length - 1] + 3);
    closes.push(closes[closes.length - 1] - 2);
  }
  for (let i = 0; i < 10; i += 1) closes.push(closes[closes.length - 1] - 2);
  const candles = closes.map((c, i) => candle(i, c, c + 0.5, c - 0.5, c));
  const markers = series('rsiDiv', candles, {}, 'divergence');
  for (const v of markers.data) assert.ok(v === null || (v >= 0 && v <= 100), `marker ${v}`);
  assert.ok(markers.data.some((v) => v != null), 'expected a bearish divergence marker');
  const flatMarkers = series('rsiDiv', flat(200), {}, 'divergence');
  assert.ok(flatMarkers.data.every((v) => v === null), 'no markers on flat');
});

test('schaff / priceOsc / klinger / kst / relativeVigor: sane on trend and flat', () => {
  for (const v of series('schaff', walk(400)).data) {
    if (v != null) assert.ok(v >= 0 && v <= 100, `stc bound ${v}`);
  }
  approx(last(series('schaff', flat(400)).data), 0, 1e-9, 'stc flat');
  assert.ok(last(series('priceOsc', line(200, (i) => 100 + i)).data) > 0);
  approx(last(series('priceOsc', flat(200)).data), 0, 1e-12, 'priceOsc flat');
  approx(last(series('klinger', flat(300)).data), 0, 1e-12, 'klinger flat');
  assert.ok(last(series('kst', line(300, (i) => 100 + i)).data) > 0);
  approx(last(series('kst', flat(300)).data), 0, 1e-12, 'kst flat');
  approx(last(series('relativeVigor', flat(100)).data), 0, 1e-12, 'rvi flat');
  const upCandles = Array.from({ length: 100 }, (_, i) => candle(i, 100 + i, 102 + i, 99 + i, 101 + i));
  approx(last(series('relativeVigor', upCandles).data), 1 / 3, 1e-9, 'rvi up');
});

test('NaN-free: flat, forex-scale zero-volume, and random data for every indicator', () => {
  const datasets = {
    flat: flat(300),
    forex: walk(300, 1.085, 0.0004, 0),
    random: walk(300),
    tiny: walk(5),
    empty: [],
  };
  for (const [name, candles] of Object.entries(datasets)) {
    for (const id of EXPECTED_IDS) {
      const out = run(id, candles);
      for (const s of out.series) {
        assert.equal(s.data.length, candles.length, `${name}/${id}/${s.key} alignment`);
        for (const v of s.data) {
          assert.ok(v === null || Number.isFinite(v), `${name}/${id}/${s.key} value ${v}`);
        }
        if (s.colors) assert.equal(s.colors.length, candles.length, `${name}/${id} colors`);
      }
    }
  }
});
