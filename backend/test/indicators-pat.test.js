'use strict';
// Family F chart indicators (patterns / sessions / comparison): crafted
// pattern candles, exact comparison maths, session lines, confluence
// bounds, honest nulls without compare data, and NaN-freedom.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..', '..');
let IND;
test.before(async () => {
  const mod = await import(pathToFileURL(
    path.join(root, 'frontend/src/components/chart/indicatorsPat.js'),
  ).href);
  IND = mod.INDICATORS_PAT;
});

const HOUR = 3600;
const T0 = Date.UTC(2024, 0, 1) / 1000; // Monday 00:00 UTC
const candle = (i, open, high, low, close, volume = 1000) => ({
  time: T0 + i * HOUR, open, high, low, close, volume,
});
const flat = (n = 300, price = 100, volume = 1000) => Array.from(
  { length: n }, (_, i) => candle(i, price, price, price, price, volume),
);
const line = (n, fn, volume = 1000) => Array.from({ length: n }, (_, i) => {
  const p = fn(i);
  return candle(i, p, p + 0.5, p - 0.5, p, volume);
});
// Piecewise-linear closes through [index, price] points; small wicks.
function zigzag(points, volume = 1000) {
  const n = points[points.length - 1][0] + 1;
  const closes = new Array(n);
  for (let s = 0; s + 1 < points.length; s += 1) {
    const [i0, p0] = points[s];
    const [i1, p1] = points[s + 1];
    for (let i = i0; i <= i1; i += 1) closes[i] = p0 + ((p1 - p0) * (i - i0)) / (i1 - i0);
  }
  return closes.map((c, i) => candle(i, c, c + 0.1, c - 0.1, c, volume));
}
const walk = (n = 300, start = 100, scale = 1, volume = 1000) => {
  let seed = 123456789;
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

function run(id, candles, overrides = {}, ctx) {
  const def = IND[id];
  assert.ok(def, `missing indicator ${id}`);
  const inputs = {};
  for (const input of def.inputs) inputs[input.key] = input.def;
  return def.compute(candles, { ...inputs, ...overrides }, ctx);
}
const series = (id, candles, overrides, key, ctx) => {
  const out = run(id, candles, overrides, ctx);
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
  'continuationPatterns', 'reversalPatterns', 'harmonicPatterns',
  'ictSessions', 'sessionLevels', 'sessionProfile', 'sessionStatistics',
  'fibTimeZonesInd', 'confluenceScorer', 'cryptoBaseScanner',
  'liquidationsProxy', 'mtfStructure', 'smtDivergence', 'wyckoff',
  'comparisonRatio', 'comparisonSpread', 'comparisonBeta',
  'comparisonCorrelation',
];

test('registry shape: ids, guides numbers, range object|null, aligned series', () => {
  assert.deepEqual(Object.keys(IND).sort(), [...EXPECTED_IDS].sort());
  const candles = walk(300);
  for (const [id, def] of Object.entries(IND)) {
    assert.equal(typeof def.pane, 'boolean', id);
    assert.ok(def.label && def.short && def.category && def.description, id);
    assert.ok(Array.isArray(def.inputs), id);
    const out = run(id, candles);
    assert.ok(Array.isArray(out.series) && out.series.length >= 1, id);
    assert.ok(Array.isArray(out.guides), id);
    for (const g of out.guides) assert.equal(typeof g, 'number', `${id} guide ${g}`);
    assert.ok(out.range === null
      || (typeof out.range === 'object'
        && Number.isFinite(out.range.minValue)
        && Number.isFinite(out.range.maxValue)), `${id} range`);
    for (const s of out.series) {
      assert.equal(s.data.length, candles.length, `${id}/${s.key} alignment`);
      if (s.colors) assert.equal(s.colors.length, candles.length, `${id}/${s.key} colors`);
    }
  }
});

test('honesty labels: proxy / not proprietary / approximation wording', () => {
  assert.equal(IND.liquidationsProxy.label, 'Liquidations (proxy)');
  assert.match(IND.liquidationsProxy.description, /NO liquidation feed/);
  assert.match(IND.confluenceScorer.description, /NOT Altrady proprietary/);
  assert.match(IND.cryptoBaseScanner.description, /single loaded symbol/);
  for (const id of ['continuationPatterns', 'reversalPatterns', 'harmonicPatterns',
    'sessionProfile', 'fibTimeZonesInd', 'mtfStructure', 'smtDivergence', 'wyckoff']) {
    assert.match(IND[id].description, /[Aa]pproximation/, id);
  }
  for (const id of ['comparisonRatio', 'comparisonSpread', 'comparisonBeta',
    'comparisonCorrelation', 'smtDivergence']) {
    const input = IND[id].inputs.find((x) => x.key === 'compareSymbol');
    assert.deepEqual(input, {
      key: 'compareSymbol', label: 'Compare Symbol', type: 'text', def: 'BTCUSDT',
    }, id);
  }
});

test('continuationPatterns: bull flag breakout and triangle breakout markers', () => {
  const closes = [];
  for (let i = 0; i <= 10; i += 1) closes.push(100 + 2 * i); // impulse to 120
  for (let i = 11; i <= 20; i += 1) closes.push(i % 2 ? 119 : 118); // tight base
  closes.push(122); // breakout bar 21
  closes.push(123);
  const flag = closes.map((c, i) => candle(i, c, c + 0.1, c - 0.1, c));
  const flagMarkers = series('continuationPatterns', flag).data;
  assert.equal(flagMarkers[21], 1, 'bull flag breakout');
  assert.ok(flagMarkers.slice(0, 21).every((v) => v === null), 'no early flag markers');

  const tri = [];
  for (let i = 0; i < 30; i += 1) {
    const high = 120 - (10 * i) / 29;
    const low = 100 + (8 * i) / 29;
    tri.push(candle(i, (high + low) / 2, high, low, (high + low) / 2));
  }
  tri.push(candle(30, 114, 115.5, 113.5, 115)); // close above recent highs
  assert.equal(series('continuationPatterns', tri).data[30], 1, 'triangle breakout');
  assert.ok(series('continuationPatterns', flat(100)).data.every((v) => v === null));
});

test('reversalPatterns: double top/bottom and head-and-shoulders neckline breaks', () => {
  const doubleTop = zigzag([[0, 100], [10, 120], [20, 110], [30, 119.5], [45, 100]]);
  const dt = series('reversalPatterns', doubleTop).data;
  assert.ok(dt.includes(-1), 'double top confirmed');
  assert.ok(dt.indexOf(-1) > 30, 'marker after second top, on neckline break');
  assert.ok(!dt.includes(1));

  const doubleBottom = zigzag([[0, 120], [10, 100], [20, 110], [30, 100.5], [45, 120]]);
  const db = series('reversalPatterns', doubleBottom).data;
  assert.ok(db.includes(1), 'double bottom confirmed');
  assert.ok(!db.includes(-1));

  const hs = zigzag([[0, 100], [10, 115], [18, 105], [28, 125], [36, 105], [46, 114], [60, 92]]);
  const hsMarkers = series('reversalPatterns', hs).data;
  assert.ok(hsMarkers.includes(-1), 'head-and-shoulders confirmed');
  assert.ok(hsMarkers.indexOf(-1) > 46, 'marker after right shoulder');
  assert.ok(series('reversalPatterns', flat(100)).data.every((v) => v === null));
});

test('harmonicPatterns: crafted bullish Gartley marks D pivot +1', () => {
  // X=100 A=200 (XA=100), B=138.2 (AB/XA=.618), C=176.3924 (BC/AB=.618),
  // D=121.4 (AD/XA=.786, CD/BC~1.44) — textbook Gartley ratios.
  const candles = zigzag([[0, 110], [5, 100], [15, 200], [25, 138.2],
    [35, 176.3924], [45, 121.4], [55, 135]]);
  const markers = series('harmonicPatterns', candles).data;
  assert.equal(markers[45], 1, 'Gartley D marker');
  assert.ok(series('harmonicPatterns', flat(100)).data.every((v) => v === null));
});

test('ictSessions: running session high/low by UTC hour, resets next day', () => {
  // close = 100 + hour + 10*day, high/low = close +/- 1
  const candles = Array.from({ length: 48 }, (_, i) => {
    const c = 100 + (i % 24) + 10 * Math.floor(i / 24);
    return candle(i, c, c + 1, c - 1, c);
  });
  const out = run('ictSessions', candles);
  const get = (key) => out.series.find((s) => s.key === key).data;
  approx(get('asiaHigh')[7], 108, 1e-12, 'asia high h7');
  approx(get('asiaLow')[7], 99, 1e-12, 'asia low h7');
  assert.equal(get('asiaHigh')[8], null, 'asia ends 08:00 UTC');
  approx(get('londonHigh')[15], 116, 1e-12, 'london high h15');
  assert.equal(get('londonHigh')[16], null, 'london ends 16:00 UTC');
  assert.equal(get('nyHigh')[12], null, 'ny starts 13:00 UTC');
  approx(get('nyHigh')[20], 121, 1e-12, 'ny high h20');
  approx(get('asiaHigh')[24], 111, 1e-12, 'asia resets day 2 (close 110 + 1)');
});

test('sessionLevels: previous London session high/low/mid held after close', () => {
  const candles = Array.from({ length: 48 }, (_, i) => {
    const c = 100 + (i % 24) + 10 * Math.floor(i / 24);
    return candle(i, c, c + 1, c - 1, c);
  });
  const out = run('sessionLevels', candles);
  const get = (key) => out.series.find((s) => s.key === key).data;
  assert.equal(get('prevHigh')[15], null, 'no completed session yet');
  approx(get('prevHigh')[16], 116, 1e-12, 'prev high after 16:00');
  approx(get('prevLow')[16], 107, 1e-12, 'prev low');
  approx(get('prevMid')[16], 111.5, 1e-12, 'prev mid');
  approx(get('prevHigh')[24 + 15], 116, 1e-12, 'still day-1 levels during day-2 session');
  approx(get('prevHigh')[24 + 16], 126, 1e-12, 'day-2 levels after its close');
});

test('sessionProfile: POC sits on the heavy-volume price; null outside session', () => {
  const candles = Array.from({ length: 12 }, (_, i) => {
    const price = i < 4 ? 100 : 110;
    return candle(i, price, price, price, price, i < 4 ? 1000 : 1);
  });
  const poc = series('sessionProfile', candles, { startHour: 0, endHour: 8 }).data;
  assert.ok(poc[7] > 99.5 && poc[7] < 100.5, `poc ${poc[7]}`);
  assert.equal(poc[8], null, 'outside session');
});

test('sessionStatistics: exact range/return % inside session, null outside', () => {
  const candles = [
    candle(0, 100, 101, 99, 100),
    candle(1, 100, 110, 95, 105),
    ...Array.from({ length: 8 }, (_, k) => candle(k + 2, 105, 105, 105, 105)),
  ];
  const out = run('sessionStatistics', candles);
  const get = (key) => out.series.find((s) => s.key === key).data;
  approx(get('sessionRange')[1], 15, 1e-12, 'range %');
  approx(get('sessionReturn')[1], 5, 1e-12, 'return %');
  assert.equal(get('sessionRange')[8], null, 'outside 00-08 UTC session');
});

test('fibTimeZonesInd: markers at fib bar counts after confirmed swing', () => {
  const closes = [];
  for (let i = 0; i <= 10; i += 1) closes.push(100 + i); // swing high at 10
  for (let i = 11; i <= 20; i += 1) closes.push(110 - (i - 10)); // back to 100
  for (let i = 21; i < 50; i += 1) closes.push(100);
  const candles = closes.map((c, i) => candle(i, c, c + 0.1, c - 0.1, c));
  const markers = series('fibTimeZonesInd', candles).data;
  assert.equal(markers[18], 1, 'anchor 10 + 8');
  assert.equal(markers[23], 1, 'anchor 10 + 13');
  assert.equal(markers[31], 1, 'anchor 10 + 21');
  assert.equal(markers[19], null);
  assert.ok(markers.slice(0, 18).every((v) => v === null));
});

test('confluenceScorer: bounded -100..100, trend sign, flat = 0', () => {
  const up = series('confluenceScorer', line(300, (i) => 100 + i)).data;
  assert.ok(last(up) > 50, `uptrend score ${last(up)}`);
  const down = series('confluenceScorer', line(300, (i) => 400 - i)).data;
  assert.ok(last(down) < -50, `downtrend score ${last(down)}`);
  approx(last(series('confluenceScorer', flat(300)).data), 0, 1e-9, 'flat score');
  for (const v of series('confluenceScorer', walk(400)).data) {
    if (v != null) assert.ok(v >= -100 && v <= 100, `bound ${v}`);
  }
});

test('cryptoBaseScanner: tight base scores high, breakout marker, trend scores low', () => {
  const base = Array.from({ length: 40 }, (_, i) => {
    const c = i % 2 ? 100.5 : 99.5;
    return candle(i, c, 101, 99, c);
  });
  base.push(candle(40, 101, 105.5, 100.5, 105)); // breaks base high 101
  const out = run('cryptoBaseScanner', base);
  const score = out.series.find((s) => s.key === 'baseScore').data;
  const markers = out.series.find((s) => s.key === 'baseBreakout').data;
  assert.ok(score[39] >= 70, `base score ${score[39]}`);
  assert.ok(markers[40] >= 70, `breakout marker ${markers[40]}`);
  const trendScore = last(series('cryptoBaseScanner',
    line(100, (i) => 100 + i), {}, 'baseScore').data);
  assert.ok(trendScore < score[39] - 20, `trend score ${trendScore}`);
  for (const v of score) if (v != null) assert.ok(v >= 0 && v <= 100);
});

test('liquidationsProxy: wick + volume spike markers only', () => {
  const flush = [...flat(25, 100, 100), candle(25, 100, 101, 90, 100.5, 1000)];
  assert.equal(series('liquidationsProxy', flush).data[25], 1, 'lower wick flush');
  const squeeze = [...flat(25, 100, 100), candle(25, 100, 110, 99, 99.5, 1000)];
  assert.equal(series('liquidationsProxy', squeeze).data[25], -1, 'upper wick squeeze');
  const quiet = [...flat(25, 100, 100), candle(25, 100, 101, 90, 100.5, 100)];
  assert.equal(series('liquidationsProxy', quiet).data[25], null, 'no volume spike, no marker');
});

test('mtfStructure: x4/x16 completed-block high/low step lines', () => {
  const candles = line(32, (i) => 100 + i); // high = close+0.5, low = close-0.5
  const out = run('mtfStructure', candles);
  const get = (key) => out.series.find((s) => s.key === key);
  assert.equal(get('x4High').data[2], null, 'first x4 block incomplete');
  approx(get('x4High').data[3], 103.5, 1e-12, 'x4 high block 1');
  approx(get('x4Low').data[3], 99.5, 1e-12, 'x4 low block 1');
  approx(get('x4High').data[6], 103.5, 1e-12, 'held until block 2 completes');
  approx(get('x4High').data[7], 107.5, 1e-12, 'x4 high block 2');
  assert.equal(get('x4High').colors[7], '#089981', 'HH+HL bullish colour');
  assert.equal(get('x16High').data[14], null);
  approx(get('x16High').data[15], 115.5, 1e-12, 'x16 high block 1');
  approx(get('x16High').data[31], 131.5, 1e-12, 'x16 high block 2');
});

test('smtDivergence: bearish SMT vs compare, all null without ctx', () => {
  const main = zigzag([[0, 100], [10, 120], [20, 110], [30, 125], [40, 110]]);
  const compare = zigzag([[0, 100], [10, 120], [20, 110], [30, 118], [40, 110]]);
  const markers = series('smtDivergence', main, {}, 'smt', { compareCandles: compare }).data;
  assert.equal(markers[30], -1, 'main HH, compare LH');
  const noCtx = series('smtDivergence', main).data;
  assert.ok(noCtx.every((v) => v === null), 'null without compare data');
  const emptyCtx = series('smtDivergence', main, {}, 'smt', { compareCandles: [] }).data;
  assert.ok(emptyCtx.every((v) => v === null));
});

test('wyckoff: spring marker and phase encoding bounds', () => {
  const base = Array.from({ length: 40 }, (_, i) => {
    const c = i % 2 ? 100.5 : 99.5;
    return candle(i, c, 101, 99, c);
  });
  base.push(candle(40, 100, 100.5, 95, 100.2, 2000)); // spring below 99, close back in
  const markers = series('wyckoff', base, {}, 'springUpthrust').data;
  assert.equal(markers[40], 1, 'spring');
  const upPhase = series('wyckoff', line(200, (i) => 100 + i), {}, 'phase').data;
  assert.equal(last(upPhase), 1, 'markup');
  const downPhase = series('wyckoff', line(200, (i) => 300 - i), {}, 'phase').data;
  assert.equal(last(downPhase), -1, 'markdown');
  for (const v of series('wyckoff', walk(300), {}, 'phase').data) {
    if (v != null) assert.ok([-1, -0.5, 0, 0.5, 1].includes(v), `phase ${v}`);
  }
});

// Compare-symbol fixtures: returns pattern drives exact beta/correlation.
function fromReturns(start, returns) {
  const closesArr = [start];
  for (const r of returns) closesArr.push(closesArr[closesArr.length - 1] * (1 + r));
  return closesArr.map((c, i) => candle(i, c, c, c, c));
}
const RETS = Array.from({ length: 60 }, (_, i) => [0.01, -0.02, 0.015, -0.005, 0.02][i % 5]);

test('comparisonRatio/Spread: exact values, normalized option, time alignment', () => {
  const compare = fromReturns(50, RETS);
  const main = compare.map((c, i) => candle(i, 2 * c.close, 2 * c.close, 2 * c.close, 2 * c.close));
  const ctx = { compareCandles: [...compare].reverse() }; // shuffled: align by time
  const ratio = series('comparisonRatio', main, {}, 'ratio', ctx).data;
  for (const v of ratio) approx(v, 2, 1e-12, 'ratio');
  const spread = series('comparisonSpread', main, {}, 'spread', ctx).data;
  approx(spread[10], compare[10].close, 1e-9, 'spread = 2x - x');
  const norm = series('comparisonSpread', main, { normalized: true }, 'spread', ctx).data;
  for (const v of norm) approx(v, 100, 1e-9, 'normalized spread %');
  // Missing compare bar -> null at that bar only.
  const gappy = { compareCandles: compare.filter((_, i) => i !== 10) };
  const gappyRatio = series('comparisonRatio', main, {}, 'ratio', gappy).data;
  assert.equal(gappyRatio[10], null);
  approx(gappyRatio[11], 2, 1e-12, 'ratio after gap');
});

test('comparisonBeta/Correlation: exact 1, beta 2, correlation -1', () => {
  const compare = fromReturns(50, RETS);
  const same = fromReturns(200, RETS);
  const ctx = { compareCandles: compare };
  const beta1 = series('comparisonBeta', same, { length: 10 }, 'beta', ctx).data;
  assert.equal(beta1[9], null, 'needs 10 returns');
  approx(beta1[10], 1, 1e-9, 'beta identical returns');
  approx(last(beta1), 1, 1e-9, 'beta last');
  const corr1 = series('comparisonCorrelation', same, { length: 10 }, 'correlation', ctx).data;
  approx(last(corr1), 1, 1e-9, 'correlation identical returns');

  const levered = fromReturns(100, RETS.map((r) => 2 * r));
  approx(last(series('comparisonBeta', levered, { length: 10 }, 'beta', ctx).data),
    2, 1e-9, 'beta double returns');
  approx(last(series('comparisonCorrelation', levered, { length: 10 }, 'correlation', ctx).data),
    1, 1e-9, 'correlation double returns');

  const inverse = fromReturns(100, RETS.map((r) => -r));
  approx(last(series('comparisonCorrelation', inverse, { length: 10 }, 'correlation', ctx).data),
    -1, 1e-9, 'correlation inverse returns');
  approx(last(series('comparisonBeta', inverse, { length: 10 }, 'beta', ctx).data),
    -1, 1e-9, 'beta inverse returns');
});

test('comparison + smt: all-null series without compare ctx (honest, no fake)', () => {
  const candles = walk(100);
  for (const id of ['comparisonRatio', 'comparisonSpread', 'comparisonBeta',
    'comparisonCorrelation', 'smtDivergence']) {
    for (const ctx of [undefined, {}, { compareCandles: [] }, { compareCandles: null }]) {
      const out = run(id, candles, {}, ctx);
      for (const s of out.series) {
        assert.ok(s.data.every((v) => v === null), `${id} ctx=${JSON.stringify(ctx)}`);
      }
    }
  }
});

test('NaN-free: flat, forex-scale zero-volume, random, tiny, empty (with/without ctx)', () => {
  const datasets = {
    flat: flat(300),
    forex: walk(300, 1.085, 0.0004, 0),
    random: walk(300),
    tiny: walk(5),
    empty: [],
  };
  for (const [name, candles] of Object.entries(datasets)) {
    const ctx = { compareCandles: walk(candles.length, 50000, 100) };
    for (const id of EXPECTED_IDS) {
      for (const useCtx of [undefined, ctx]) {
        const out = run(id, candles, {}, useCtx);
        for (const s of out.series) {
          assert.equal(s.data.length, candles.length, `${name}/${id}/${s.key} alignment`);
          for (const v of s.data) {
            assert.ok(v === null || Number.isFinite(v), `${name}/${id}/${s.key} value ${v}`);
          }
          if (s.colors) assert.equal(s.colors.length, candles.length, `${name}/${id} colors`);
        }
      }
    }
  }
});
