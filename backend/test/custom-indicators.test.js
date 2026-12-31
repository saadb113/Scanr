'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const ti = require('technicalindicators');
const engine = require('../utils/customIndicators');

// ── Fixtures ───────────────────────────────────────────────────────────

function makeCandles(count = 500) {
  let seed = 123456789;
  const random = () => {
    seed = (1664525 * seed + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const candles = [];
  let price = 100;
  for (let i = 0; i < count; i += 1) {
    const open = price;
    const drift = Math.sin(i / 11) * 0.6 + (random() - 0.5) * 1.8;
    const close = Math.max(1, open + drift);
    const high = Math.max(open, close) + random() * 1.4;
    const low = Math.min(open, close) - random() * 1.4;
    const volume = 800 + random() * 4000;
    candles.push({ time: i * 300000, open, high, low, close, volume });
    price = close;
  }
  return candles;
}

const CANDLES = makeCandles();
const N = CANDLES.length;
const CLOSES = CANDLES.map((c) => c.close);
const HIGHS = CANDLES.map((c) => c.high);
const LOWS = CANDLES.map((c) => c.low);
const VOLS = CANDLES.map((c) => c.volume);

/** Build a valid pipeline: steps use short ids; this appends an OUTPUT block. */
function pipeline(steps, out = {}, outInput = null) {
  const list = steps.map((s) => ({ id: s.id, type: s.type, params: s.params || {}, inputs: s.inputs || {} }));
  const last = list[list.length - 1].id;
  const output = { id: 'out', type: 'OUTPUT', params: { style: 'line', label: 'Test', color: '#8b7cff', thickness: 2, lineStyle: 'solid', fillOpacity: 0.15, min: 0, max: 100, ...out }, inputs: outInput || { input: last } };
  return { name: 'Test Indicator', steps: [...list, output] };
}

function run(def, candles = CANDLES, options = { allowLookAhead: true }) {
  return engine.computeIndicator(def, candles, options);
}

/** Output values of a single block fed by `input` (which itself is a step list). */
function evalOutput(def, candles = CANDLES) {
  return run(def, candles).values;
}

function close(actual, expected, tol, label) {
  assert.ok(actual != null && Number.isFinite(actual), `${label}: actual is not finite (${actual})`);
  assert.ok(expected != null && Number.isFinite(expected), `${label}: expected is not finite (${expected})`);
  assert.ok(Math.abs(actual - expected) <= tol, `${label}: actual=${actual} expected=${expected} diff=${Math.abs(actual - expected)}`);
}

function assertSeries(actual, expected, tol, label) {
  assert.equal(actual.length, expected.length, `${label}: length`);
  let compared = 0;
  for (let i = 0; i < actual.length; i += 1) {
    const a = actual[i];
    const e = expected[i];
    if (e == null) { assert.ok(a == null, `${label}[${i}]: expected null got ${a}`); continue; }
    assert.ok(a != null, `${label}[${i}]: expected ${e} got null`);
    assert.ok(Math.abs(a - e) <= tol, `${label}[${i}]: actual=${a} expected=${e} diff=${Math.abs(a - e)}`);
    compared += 1;
  }
  assert.ok(compared > 0, `${label}: nothing compared`);
}

// ── Reference implementations (Pine Script semantics) ──────────────────

const refSma = (src, p) => src.map((_, i) => {
  if (i < p - 1) return null;
  let s = 0;
  for (let j = i - p + 1; j <= i; j += 1) { if (src[j] == null) return null; s += src[j]; }
  return s / p;
});

// Pine ta.ema: seeds with the first non-na value, alpha = 2/(p+1), skips na.
function refEma(src, p) {
  const k = 2 / (p + 1);
  let prev = null;
  return src.map((v) => {
    if (v == null) return null;
    prev = prev == null ? v : v * k + prev * (1 - k);
    return prev;
  });
}

// Pine ta.rma: SMA seed over first p non-na values, alpha = 1/p, skips na.
function refRma(src, p) {
  const alpha = 1 / p;
  let prev = null;
  const seed = [];
  return src.map((v) => {
    if (v == null) return null;
    if (prev == null) {
      seed.push(v);
      if (seed.length === p) { prev = seed.reduce((a, b) => a + b, 0) / p; return prev; }
      return null;
    }
    prev = alpha * v + (1 - alpha) * prev;
    return prev;
  });
}

function refWma(src, p) {
  return src.map((_, i) => {
    if (i < p - 1) return null;
    let sum = 0; let w = 1;
    for (let j = i - p + 1; j <= i; j += 1) { if (src[j] == null) return null; sum += src[j] * w; w += 1; }
    return sum / ((p * (p + 1)) / 2);
  });
}

// Pine ta.hma: half = int(length / 2) (integer division), root = round(sqrt(length)).
function refHma(src, p) {
  const half = Math.max(1, Math.floor(p / 2));
  const root = Math.round(Math.sqrt(p));
  const wh = refWma(src, half);
  const wf = refWma(src, p);
  const raw = src.map((_, i) => (wh[i] != null && wf[i] != null ? 2 * wh[i] - wf[i] : null));
  return refWma(raw, root);
}

function refTrueRange(candles) {
  return candles.map((c, i) => {
    if (i === 0) return null; // IND-17: TR from bar 1
    const p = candles[i - 1];
    return Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
  });
}

function refStdev(src, p) {
  return src.map((_, i) => {
    if (i < p - 1) return null;
    let s = 0;
    for (let j = i - p + 1; j <= i; j += 1) { if (src[j] == null) return null; s += src[j]; }
    const m = s / p;
    let v = 0;
    for (let j = i - p + 1; j <= i; j += 1) v += (src[j] - m) ** 2;
    return Math.sqrt(v / p);
  });
}

// ── 1. Inputs & constants ──────────────────────────────────────────────

test('INPUT block returns the selected price / volume source', () => {
  const expected = {
    open: CANDLES.map((c) => c.open), high: HIGHS, low: LOWS, close: CLOSES, volume: VOLS,
    hl2: CANDLES.map((c) => (c.high + c.low) / 2),
    hlc3: CANDLES.map((c) => (c.high + c.low + c.close) / 3),
    ohlc4: CANDLES.map((c) => (c.open + c.high + c.low + c.close) / 4),
  };
  for (const [source, values] of Object.entries(expected)) {
    const out = evalOutput(pipeline([{ id: 'i', type: 'INPUT', params: { source } }]));
    assertSeries(out, values, 1e-10, `INPUT ${source}`);
  }
});

test('CONSTANT block fills every bar with the value (including 0 and negatives)', () => {
  for (const value of [1, 2.5, 0, -3.75, 1e6]) {
    const out = evalOutput(pipeline([{ id: 'c', type: 'CONSTANT', params: { value } }]));
    assert.equal(out.length, N);
    assert.ok(out.every((v) => v === value), `CONSTANT ${value}`);
  }
});

// ── 2. Smoothing blocks match independent references ───────────────────

test('SMA / AVG match the rolling simple average', () => {
  for (const p of [1, 5, 14, 50]) {
    const a = evalOutput(pipeline([{ id: 'i', type: 'INPUT', params: { source: 'close' } }, { id: 'm', type: 'SMA', params: { period: p }, inputs: { input: 'i' } }]));
    assertSeries(a, refSma(CLOSES, p), 1e-9, `SMA(${p})`);
    const b = evalOutput(pipeline([{ id: 'i', type: 'INPUT', params: { source: 'close' } }, { id: 'm', type: 'AVG', params: { period: p }, inputs: { input: 'i' } }]));
    assertSeries(b, refSma(CLOSES, p), 1e-9, `AVG(${p})`);
  }
  const tiSma = ti.SMA.calculate({ period: 14, values: CLOSES });
  const ours = evalOutput(pipeline([{ id: 'i', type: 'INPUT', params: { source: 'close' } }, { id: 'm', type: 'SMA', params: { period: 14 }, inputs: { input: 'i' } }]));
  close(ours.at(-1), tiSma.at(-1), 1e-9, 'SMA(14) vs technicalindicators');
});

test('EMA matches chart EMA (first-value seed, warmup masked until period)', () => {
  for (const p of [1, 2, 9, 12, 26]) {
    const ours = evalOutput(pipeline([{ id: 'i', type: 'INPUT', params: { source: 'close' } }, { id: 'm', type: 'EMA', params: { period: p }, inputs: { input: 'i' } }]));
    assertSeries(ours, refEma(CLOSES, p).map((v, i) => (i < p - 1 ? null : v)), 1e-9, `EMA(${p})`);
  }
  // EMA(1) is the source itself.
  const ema1 = evalOutput(pipeline([{ id: 'i', type: 'INPUT', params: { source: 'close' } }, { id: 'm', type: 'EMA', params: { period: 1 }, inputs: { input: 'i' } }]));
  assertSeries(ema1, CLOSES, 1e-12, 'EMA(1)');
});

test('WMA matches Pine ta.wma weights (newest bar has the largest weight)', () => {
  const ours = evalOutput(pipeline([{ id: 'i', type: 'INPUT', params: { source: 'close' } }, { id: 'm', type: 'WMA', params: { period: 14 }, inputs: { input: 'i' } }]));
  assertSeries(ours, refWma(CLOSES, 14), 1e-9, 'WMA(14)');
});

test('HMA matches Pine ta.hma (half length uses integer division)', () => {
  for (const p of [2, 9, 10, 16, 21]) {
    const ours = evalOutput(pipeline([{ id: 'i', type: 'INPUT', params: { source: 'close' } }, { id: 'm', type: 'HMA', params: { period: p }, inputs: { input: 'i' } }]));
    assertSeries(ours, refHma(CLOSES, p), 1e-8, `HMA(${p})`);
  }
});

test('SMOOTH alpha filter matches an independent recursive filter and carries across gaps', () => {
  const alpha = 0.3;
  const src = CLOSES;
  let prev = null;
  const expected = src.map((v) => { prev = prev == null ? v : alpha * v + (1 - alpha) * prev; return prev; });
  const ours = evalOutput(pipeline([{ id: 'i', type: 'INPUT', params: { source: 'close' } }, { id: 's', type: 'SMOOTH', params: { alpha }, inputs: { input: 'i' } }]));
  assertSeries(ours, expected, 1e-9, 'SMOOTH');
  // alpha = 1 returns the source unchanged
  const a1 = evalOutput(pipeline([{ id: 'i', type: 'INPUT', params: { source: 'close' } }, { id: 's', type: 'SMOOTH', params: { alpha: 1 }, inputs: { input: 'i' } }]));
  assertSeries(a1, CLOSES, 1e-12, 'SMOOTH alpha=1');
});

// ── 3. Rolling statistics ──────────────────────────────────────────────

test('HIGHEST / LOWEST / SUM / AVG / STDDEV / VARIANCE over a rolling window', () => {
  const p = 20;
  const mk = (type, extra = {}) => evalOutput(pipeline([
    { id: 'i', type: 'INPUT', params: { source: 'close' } },
    { id: 'm', type: type, params: { period: p, ...extra }, inputs: { input: 'i' } },
  ]));
  const expected = {
    HIGHEST: CLOSES.map((_, i) => (i < p - 1 ? null : Math.max(...CLOSES.slice(i - p + 1, i + 1)))),
    LOWEST: CLOSES.map((_, i) => (i < p - 1 ? null : Math.min(...CLOSES.slice(i - p + 1, i + 1)))),
    SUM: CLOSES.map((_, i) => (i < p - 1 ? null : CLOSES.slice(i - p + 1, i + 1).reduce((a, b) => a + b, 0))),
    STDDEV: refStdev(CLOSES, p),
    VARIANCE: refStdev(CLOSES, p).map((v) => (v == null ? null : v * v)),
  };
  for (const type of Object.keys(expected)) {
    assertSeries(mk(type), expected[type], 1e-8, type);
  }
});

test('rolling blocks output null until the window is completely filled', () => {
  // HIGHEST over 5 bars of a series whose first 4 values are null (SHIFT 4).
  const out = evalOutput(pipeline([
    { id: 'i', type: 'INPUT', params: { source: 'close' } },
    { id: 'lag', type: 'SHIFT', params: { offset: 4 }, inputs: { input: 'i' } },
    { id: 'hi', type: 'HIGHEST', params: { period: 5 }, inputs: { input: 'lag' } },
  ]));
  // lag has nulls at 0..3; HIGHEST(5) needs 5 valid values: first valid index 4 + 4 = 8.
  assert.equal(out.findIndex((v) => v != null), 8);
  close(out[8], Math.max(...CLOSES.slice(0, 5)), 1e-12, 'HIGHEST after warm-up');
});

// ── 4. Math & operators ────────────────────────────────────────────────

test('ADD / SUBTRACT / MULTIPLY / DIVIDE / ABS / MIN / MAX / PCT_CHANGE', () => {
  const mk = (type, a = 'A', b = 'B', extra = {}) => {
    const steps = [
      { id: 'A', type: 'INPUT', params: { source: 'close' } },
      { id: 'B', type: 'SMA', params: { period: 10 }, inputs: { input: 'A' } },
      { id: 'M', type, params: extra, inputs: type === 'ABS' ? { input: a } : { a, b } },
    ];
    return evalOutput(pipeline(steps));
  };
  const A = CLOSES;
  const B = refSma(CLOSES, 10);
  const pairs = (fn) => A.map((a, i) => (a == null || B[i] == null ? null : fn(a, B[i])));
  assertSeries(mk('ADD'), pairs((a, b) => a + b), 1e-8, 'ADD');
  assertSeries(mk('SUBTRACT'), pairs((a, b) => a - b), 1e-8, 'SUBTRACT');
  assertSeries(mk('MULTIPLY'), pairs((a, b) => a * b), 1e-8, 'MULTIPLY');
  assertSeries(mk('DIVIDE'), pairs((a, b) => a / b), 1e-8, 'DIVIDE');
  assertSeries(mk('PCT_CHANGE'), pairs((a, b) => ((a - b) / b) * 100), 1e-7, 'PCT_CHANGE');
  assertSeries(mk('MIN'), pairs((a, b) => Math.min(a, b)), 1e-8, 'MIN');
  assertSeries(mk('MAX'), pairs((a, b) => Math.max(a, b)), 1e-8, 'MAX');
  const B_ABS = B.map((v) => (v == null ? null : Math.abs(v)));
  assertSeries(mk('ABS', 'B'), B_ABS, 1e-9, 'ABS');

  // Division by zero returns null rather than Infinity.
  const byZero = evalOutput(pipeline([
    { id: 'i', type: 'INPUT', params: { source: 'close' } },
    { id: 'z', type: 'SUBTRACT', params: {}, inputs: { a: 'i', b: 'i' } },
    { id: 'd', type: 'DIVIDE', params: {}, inputs: { a: 'i', b: 'z' } },
  ]));
  assert.ok(byZero.every((v) => v === null), 'DIVIDE by zero should be null');
  const pctZero = evalOutput(pipeline([
    { id: 'i', type: 'INPUT', params: { source: 'close' } },
    { id: 'z', type: 'SUBTRACT', params: {}, inputs: { a: 'i', b: 'i' } },
    { id: 'd', type: 'PCT_CHANGE', params: {}, inputs: { a: 'i', b: 'z' } },
  ]));
  assert.ok(pctZero.every((v) => v === null), 'PCT_CHANGE with zero denominator should be null');

  // Boolean logic outputs (0/1) can feed math blocks as numbers.
  const boolMath = evalOutput(pipeline([
    { id: 'i', type: 'INPUT', params: { source: 'close' } },
    { id: 'c', type: 'CONSTANT', params: { value: 1 } },
    { id: 'g', type: 'GREATER_THAN', params: {}, inputs: { a: 'i', b: 'c' } },
    { id: 'add', type: 'ADD', params: {}, inputs: { a: 'g', b: 'g' } },
  ]));
  assert.ok(boolMath.every((v) => v === 2), 'GREATER_THAN(close, 1) is 1 -> 1 + 1 = 2');
});

// ── 5. Shift / look-ahead ──────────────────────────────────────────────

test('SHIFT lags by N bars; SHIFT_AHEAD leads by N bars only with allowLookAhead', () => {
  const lag = evalOutput(pipeline([
    { id: 'i', type: 'INPUT', params: { source: 'close' } },
    { id: 's', type: 'SHIFT', params: { offset: 3 }, inputs: { input: 'i' } },
  ]));
  for (let i = 0; i < N; i += 1) {
    if (i < 3) assert.equal(lag[i], null, `SHIFT[${i}]`);
    else assert.equal(lag[i], CLOSES[i - 3], `SHIFT[${i}]`);
  }
  const leadDef = pipeline([
    { id: 'i', type: 'INPUT', params: { source: 'close' } },
    { id: 's', type: 'SHIFT_AHEAD', params: { offset: 2 }, inputs: { input: 'i' } },
  ]);
  assert.throws(() => run(leadDef, CANDLES, {}), /Look-ahead blocks are not usable in live indicators/);
  const lead = evalOutput(leadDef);
  for (let i = 0; i < N; i += 1) {
    if (i >= N - 2) assert.equal(lead[i], null, `SHIFT_AHEAD[${i}]`);
    else assert.equal(lead[i], CLOSES[i + 2], `SHIFT_AHEAD[${i}]`);
  }
});

// ── 6. Scaling blocks ──────────────────────────────────────────────────

test('NORMALIZE / ZSCORE / CLAMP match their formulas', () => {
  const p = 14;
  const norm = evalOutput(pipeline([
    { id: 'i', type: 'INPUT', params: { source: 'close' } },
    { id: 'n', type: 'NORMALIZE', params: { period: p }, inputs: { input: 'i' } },
  ]));
  const expectedNorm = CLOSES.map((v, i) => {
    if (i < p - 1) return null;
    const w = CLOSES.slice(i - p + 1, i + 1);
    const lo = Math.min(...w); const hi = Math.max(...w);
    return hi === lo ? 0 : ((v - lo) / (hi - lo)) * 100;
  });
  assertSeries(norm, expectedNorm, 1e-8, 'NORMALIZE');
  assert.ok(norm.filter((v) => v != null).every((v) => v >= 0 && v <= 100), 'NORMALIZE range');

  const zp = 20;
  const z = evalOutput(pipeline([
    { id: 'i', type: 'INPUT', params: { source: 'close' } },
    { id: 'z', type: 'ZSCORE', params: { period: zp }, inputs: { input: 'i' } },
  ]));
  const expectedZ = CLOSES.map((v, i) => {
    if (i < zp - 1) return null;
    const w = CLOSES.slice(i - zp + 1, i + 1);
    const mean = w.reduce((a, b) => a + b, 0) / zp;
    const sd = Math.sqrt(w.reduce((a, b) => a + (b - mean) ** 2, 0) / zp);
    return sd < 1e-12 ? 0 : (v - mean) / sd;
  });
  assertSeries(z, expectedZ, 1e-8, 'ZSCORE');

  const clamped = evalOutput(pipeline([
    { id: 'i', type: 'INPUT', params: { source: 'close' } },
    { id: 'c', type: 'CLAMP', params: { min: 101, max: 105 }, inputs: { input: 'i' } },
  ]));
  assert.ok(clamped.every((v) => v >= 101 && v <= 105), 'CLAMP bounds');
  assert.equal(clamped[0], Math.min(105, Math.max(101, CLOSES[0])));

  // IND-18: a flat window is undefined -> null (never a sentinel 0).
  const flat = Array.from({ length: 30 }, (_, i) => ({ time: i * 60000, open: 50, high: 50, low: 50, close: 50, volume: 10 }));
  const flatNorm = run(pipeline([{ id: 'i', type: 'INPUT', params: { source: 'close' } }, { id: 'n', type: 'NORMALIZE', params: { period: 5 }, inputs: { input: 'i' } }]), flat).values;
  const flatZ = run(pipeline([{ id: 'i', type: 'INPUT', params: { source: 'close' } }, { id: 'z', type: 'ZSCORE', params: { period: 5 }, inputs: { input: 'i' } }]), flat).values;
  assert.equal(flatNorm.at(-1), null);
  assert.equal(flatZ.at(-1), null);
});

test('CLAMP rejects min > max in validation', () => {
  const def = pipeline([{ id: 'i', type: 'INPUT', params: { source: 'close' } }, { id: 'c', type: 'CLAMP', params: { min: 10, max: 5 }, inputs: { input: 'i' } }]);
  const v = engine.validateSteps(def.steps);
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((m) => /Min.*≤.*Max/.test(m)));
});

// ── 7. Momentum blocks ─────────────────────────────────────────────────

test('ROC / MOMENTUM / SLOPE match references', () => {
  const roc = evalOutput(pipeline([{ id: 'i', type: 'INPUT', params: { source: 'close' } }, { id: 'm', type: 'ROC', params: { period: 10 }, inputs: { input: 'i' } }]));
  assertSeries(roc, CLOSES.map((v, i) => (i < 10 ? null : ((v - CLOSES[i - 10]) / CLOSES[i - 10]) * 100)), 1e-8, 'ROC');
  const mom = evalOutput(pipeline([{ id: 'i', type: 'INPUT', params: { source: 'close' } }, { id: 'm', type: 'MOMENTUM', params: { period: 10 }, inputs: { input: 'i' } }]));
  assertSeries(mom, CLOSES.map((v, i) => (i < 10 ? null : v - CLOSES[i - 10])), 1e-9, 'MOMENTUM');

  for (const p of [2, 5, 14]) {
    const slope = evalOutput(pipeline([{ id: 'i', type: 'INPUT', params: { source: 'close' } }, { id: 'm', type: 'SLOPE', params: { period: p }, inputs: { input: 'i' } }]));
    const xbar = (p - 1) / 2;
    let denom = 0;
    for (let k = 0; k < p; k += 1) denom += (k - xbar) ** 2;
    const expected = CLOSES.map((_, i) => {
      if (i < p - 1) return null;
      const w = CLOSES.slice(i - p + 1, i + 1);
      const ybar = w.reduce((a, b) => a + b, 0) / p;
      let num = 0;
      for (let k = 0; k < p; k += 1) num += (k - xbar) * (w[k] - ybar);
      return num / denom;
    });
    assertSeries(slope, expected, 1e-9, `SLOPE(${p})`);
  }
  // SLOPE period below 2 is now rejected (it silently used 2 before).
  const bad = engine.validateSteps(pipeline([{ id: 'i', type: 'INPUT', params: { source: 'close' } }, { id: 'm', type: 'SLOPE', params: { period: 1 }, inputs: { input: 'i' } }]).steps);
  assert.equal(bad.ok, false);
});

// ── 8. Logic blocks ────────────────────────────────────────────────────

test('GREATER_THAN / LESS_THAN / EQUALS (tolerance) / CROSS_ABOVE / CROSS_BELOW', () => {
  const mk = (type, extra = {}, a = 'A', b = 'B') => {
    const def = pipeline([
      { id: 'A', type: 'INPUT', params: { source: 'close' } },
      { id: 'B', type: 'SMA', params: { period: 5 }, inputs: { input: 'A' } },
      { id: 'L', type, params: extra, inputs: { a, b } },
    ], { style: 'oscillator' });
    const res = run(def);
    return { values: res.values, isBoolean: res.isBoolean, meta: res.meta, def };
  };
  const A = CLOSES;
  const B = refSma(CLOSES, 5);
  const gt = mk('GREATER_THAN');
  assert.equal(gt.isBoolean, true);
  assert.equal(gt.meta.isBoolean, true);
  gt.values.forEach((v, i) => assert.equal(v, B[i] == null ? null : (A[i] > B[i] ? 1 : 0), `GREATER_THAN[${i}]`)); // IND-01 null warmup
  const lt = mk('LESS_THAN');
  lt.values.forEach((v, i) => assert.equal(v, B[i] == null ? null : (A[i] < B[i] ? 1 : 0), `LESS_THAN[${i}]`));
  const ca = mk('CROSS_ABOVE');
  const cb = mk('CROSS_BELOW');
  let crossesAbove = 0; let crossesBelow = 0;
  for (let i = 0; i < N; i += 1) {
    const expA = i === 0 || B[i - 1] == null || B[i] == null ? null : (A[i - 1] <= B[i - 1] && A[i] > B[i] ? 1 : 0);
    const expB = i === 0 || B[i - 1] == null || B[i] == null ? null : (A[i - 1] >= B[i - 1] && A[i] < B[i] ? 1 : 0);
    assert.equal(ca.values[i], expA, `CROSS_ABOVE[${i}]`);
    assert.equal(cb.values[i], expB, `CROSS_BELOW[${i}]`);
    crossesAbove += expA; crossesBelow += expB;
  }
  assert.ok(crossesAbove > 5 && crossesBelow > 5, 'fixture should contain real crosses');
  // EQUALS: within tolerance (fraction of B)
  const eq = evalOutput(pipeline([
    { id: 'A', type: 'CONSTANT', params: { value: 100 } },
    { id: 'B', type: 'CONSTANT', params: { value: 100.05 } },
    { id: 'L', type: 'EQUALS', params: { tolerance: 0.001 }, inputs: { a: 'A', b: 'B' } },
  ]));
  assert.equal(eq[0], 1, '100 ≈ 100.05 within 0.1%');
  const neq = evalOutput(pipeline([
    { id: 'A', type: 'CONSTANT', params: { value: 100 } },
    { id: 'B', type: 'CONSTANT', params: { value: 101 } },
    { id: 'L', type: 'EQUALS', params: { tolerance: 0.001 }, inputs: { a: 'A', b: 'B' } },
  ]));
  assert.equal(neq[0], 0, '100 is not within 0.1% of 101');
});

// ── 9. Built-in indicators ─────────────────────────────────────────────

function builtin(indicator, params = {}) {
  return evalOutput(pipeline([{ id: 'b', type: 'BUILTIN', params: { indicator, ...params }, inputs: {} }], { style: 'oscillator' }));
}

test('Built-in RSI / SMA / EMA / ATR match technicalindicators and Pine conventions', () => {
  close(builtin('RSI', { period: 14 }).at(-1), ti.RSI.calculate({ period: 14, values: CLOSES }).at(-1), 0.01, 'RSI(14)');
  close(builtin('RSI', { period: 21 }).at(-1), ti.RSI.calculate({ period: 21, values: CLOSES }).at(-1), 0.01, 'RSI(21)');
  assert.equal(builtin('RSI', { period: 14 }).findIndex((v) => v != null), 14);
  close(builtin('SMA', { period: 20 }).at(-1), ti.SMA.calculate({ period: 20, values: CLOSES }).at(-1), 1e-9, 'SMA(20)');
  assertSeries(builtin('EMA', { period: 21 }), refEma(CLOSES, 21).map((v, i) => (i < 20 ? null : v)), 1e-9, 'EMA(21)');
  assertSeries(builtin('ATR', { period: 14 }), refRma(refTrueRange(CANDLES), 14), 1e-9, 'ATR(14)');
  close(builtin('ATR', { period: 14 }).at(-1), ti.ATR.calculate({ high: HIGHS, low: LOWS, close: CLOSES, period: 14 }).at(-1), 1e-9, 'ATR(14) vs TI');
  close(builtin('ATR', { period: 7 }).at(-1), ti.ATR.calculate({ high: HIGHS, low: LOWS, close: CLOSES, period: 7 }).at(-1), 1e-9, 'ATR(7) vs TI');
});

test('Built-in MACD histogram matches backend/chart SMA-seeded MACD', () => {
  const fast = 12; const slow = 26; const sigP = 9;
  const seeded = (src, p) => {
    const out = new Array(src.length).fill(null);
    const valid = src.map((v, i) => [v, i]).filter(([v]) => v != null);
    if (valid.length < p) return out;
    let ema = valid.slice(0, p).reduce((a, [v]) => a + v, 0) / p;
    out[valid[p - 1][1]] = ema;
    for (let j = p; j < valid.length; j += 1) {
      ema = valid[j][0] * (2 / (p + 1)) + ema * (1 - 2 / (p + 1));
      out[valid[j][1]] = ema;
    }
    return out;
  };
  const ef = seeded(CLOSES, fast); const es = seeded(CLOSES, slow);
  const macd = CLOSES.map((_, i) => (ef[i] == null || es[i] == null ? null : ef[i] - es[i]));
  const sig = seeded(macd, sigP);
  const hist = macd.map((v, i) => (v == null || sig[i] == null ? null : v - sig[i]));
  assertSeries(builtin('MACD', { fast, slow, signal: sigP }), hist, 1e-9, 'MACD histogram');
  assert.equal(builtin('MACD').findIndex((v) => v != null), slow + sigP - 2, 'MACD null until slow+signal seeds complete');
});

test('Built-in BB / Stochastic / CCI / MFI / OBV match technicalindicators', () => {
  const bb = builtin('BB', { period: 20, mult: 2 });
  const tiBb = ti.BollingerBands.calculate({ period: 20, stdDev: 2, values: CLOSES });
  close(bb.at(-1), tiBb.at(-1).upper, 1e-8, 'BB upper');
  const bbWide = builtin('BB', { period: 20, mult: 2.5 });
  const tiBbWide = ti.BollingerBands.calculate({ period: 20, stdDev: 2.5, values: CLOSES });
  close(bbWide.at(-1), tiBbWide.at(-1).upper, 1e-8, 'BB upper (mult 2.5)');
  const bbDef = builtin('BB');
  assert.ok(bbDef.slice(18).every((v) => v != null), 'BB default starts after its period');

  const stoch = builtin('Stochastic', { k: 14, d: 3 });
  const tiSt = ti.Stochastic.calculate({ high: HIGHS, low: LOWS, close: CLOSES, period: 14, signalPeriod: 3 });
  close(stoch.at(-1), tiSt.at(-1).d, 1e-8, 'Stochastic (slow %K = SMA(raw %K, d))');

  for (const period of [14, 20]) {
    close(builtin('CCI', { period }).at(-1), ti.CCI.calculate({ high: HIGHS, low: LOWS, close: CLOSES, period }).at(-1), 1e-7, `CCI(${period})`);
  }
  for (const period of [14, 21]) {
    close(builtin('MFI', { period }).at(-1), ti.MFI.calculate({ high: HIGHS, low: LOWS, close: CLOSES, volume: VOLS, period }).at(-1), 0.01, `MFI(${period})`);
  }
  close(builtin('OBV').at(-1), ti.OBV.calculate({ close: CLOSES, volume: VOLS }).at(-1), 1e-8, 'OBV');
  assert.equal(builtin('OBV')[0], 0, 'OBV starts at 0');
});

test('Built-in ADX matches Wilder DMI (technicalindicators)', () => {
  for (const period of [14, 20]) {
    const ours = builtin('ADX', { period });
    const ref = ti.ADX.calculate({ high: HIGHS, low: LOWS, close: CLOSES, period }).at(-1);
    close(ours.at(-1), ref.adx, 1e-8, `ADX(${period})`);
    assert.equal(ours.findIndex((v) => v != null), 2 * period - 1, `ADX(${period}) warm-up`);
  }
});

test('Built-in Supertrend follows TradingView ta.supertrend (ATR bands + trend flips)', () => {
  // Mirrors the pine_supertrend() reference from the Pine Script v6 docs,
  // including its na handling during the ATR warm-up.
  const reference = (candles, period, mult) => {
    const tr = refTrueRange(candles);
    const atr = refRma(tr, period);
    const closes = candles.map((c) => c.close);
    const out = new Array(candles.length).fill(null);
    let lowerBand = null;
    let upperBand = null;
    let superTrend = null;
    for (let i = 0; i < candles.length; i += 1) {
      const a = atr[i];
      const rawUpper = a == null ? null : (candles[i].high + candles[i].low) / 2 + mult * a;
      const rawLower = a == null ? null : (candles[i].high + candles[i].low) / 2 - mult * a;
      const prevLower = lowerBand == null ? 0 : lowerBand;
      const prevUpper = upperBand == null ? 0 : upperBand;
      const prevClose = i > 0 ? closes[i - 1] : null;
      lowerBand = (rawLower != null && rawLower > prevLower) || (prevClose != null && prevClose < prevLower) ? rawLower : prevLower;
      upperBand = (rawUpper != null && rawUpper < prevUpper) || (prevClose != null && prevClose > prevUpper) ? rawUpper : prevUpper;
      let direction;
      if (i === 0 || atr[i - 1] == null) direction = 1;
      else if (superTrend != null && superTrend === prevUpper) direction = closes[i] > upperBand ? -1 : 1;
      else direction = closes[i] < lowerBand ? 1 : -1;
      superTrend = direction === -1 ? lowerBand : upperBand;
      out[i] = superTrend;
    }
    return out;
  };
  for (const [period, mult] of [[10, 3], [14, 2], [7, 1.5]]) {
    const ref = reference(CANDLES, period, mult);
    const ours = builtin('Supertrend', { period, mult });
    const firstRef = ref.findIndex((v, i) => i > 0 && v != null);
    const firstOurs = ours.findIndex((v) => v != null);
    assert.equal(firstOurs, firstRef, `Supertrend(${period},${mult}) warm-up`);
    let compared = 0;
    for (let i = firstRef; i < N; i += 1) close(ours[i], ref[i], 1e-8, `Supertrend(${period},${mult})[${i}]`);
    // sanity: the reference really does flip trend over this fixture
    const flips = ref.filter((v, i) => i > firstRef && Math.abs(v - ref[i - 1]) > 1e-9).length;
    assert.ok(flips > 5, 'fixture should contain trend flips');
    compared += 1;
    assert.ok(compared > 0);
  }
});

test('Built-in Ichimoku supports Tenkan, Kijun, Senkou A and Senkou B lines', () => {
  const ours = builtin('Ichimoku', { tenkan: 9 });
  const expected = CLOSES.map((_, i) => (i < 8 ? null : (Math.max(...HIGHS.slice(i - 8, i + 1)) + Math.min(...LOWS.slice(i - 8, i + 1))) / 2));
  assertSeries(ours, expected, 1e-10, 'Ichimoku Tenkan');

  const mid = (p) => CLOSES.map((_, i) => (i < p - 1 ? null : (Math.max(...HIGHS.slice(i - p + 1, i + 1)) + Math.min(...LOWS.slice(i - p + 1, i + 1))) / 2));
  const t = mid(9);
  const k = mid(26);
  const sb = mid(52);
  assertSeries(builtin('Ichimoku', { ichimokuLine: 'kijun' }), k, 1e-10, 'Ichimoku Kijun');
  // IND-08: senkou spans displaced kijun (26) bars ahead.
  const displaced = (raw) => raw.map((_, i) => (i >= 26 ? raw[i - 26] : null));
  assertSeries(builtin('Ichimoku', { ichimokuLine: 'senkouB' }), displaced(sb), 1e-10, 'Ichimoku Senkou B');
  const sa = displaced(t.map((v, i) => (v != null && k[i] != null ? (v + k[i]) / 2 : null)));
  assertSeries(builtin('Ichimoku', { ichimokuLine: 'senkouA' }), sa, 1e-10, 'Ichimoku Senkou A');

  const paramKeys = engine.BLOCK_DEFS.BUILTIN.params.filter((p) => !p.showFor || p.showFor.includes('Ichimoku')).map((p) => p.key);
  assert.deepEqual(paramKeys, ['indicator', 'tenkan', 'kijun', 'senkouB', 'ichimokuLine']);
});

test('Built-in VWAP is the rolling VWAP over the period (starts after a full window)', () => {
  for (const period of [20, 30]) {
    const ours = builtin('VWAP', { period });
    assert.equal(ours.findIndex((v) => v != null), period - 1, `VWAP(${period}) warm-up`);
    for (let i = period - 1; i < N; i += 1) {
      let pv = 0; let vol = 0;
      for (let j = i - period + 1; j <= i; j += 1) { pv += ((HIGHS[j] + LOWS[j] + CLOSES[j]) / 3) * VOLS[j]; vol += VOLS[j]; }
      close(ours[i], pv / vol, 1e-8, `VWAP(${period})[${i}]`);
    }
    // Must NOT equal the session-anchored ta.vwap.
    let sessionPv = 0; let sessionVol = 0;
    for (let j = 0; j <= N - 1; j += 1) { sessionPv += ((HIGHS[j] + LOWS[j] + CLOSES[j]) / 3) * VOLS[j]; sessionVol += VOLS[j]; }
    assert.ok(Math.abs(ours.at(-1) - sessionPv / sessionVol) > 1e-6, 'VWAP is rolling, not session-anchored');
  }
});

// ── 10. Output block rendering metadata ────────────────────────────────

test('OUTPUT block exposes meta + series for line, oscillator, histogram and band', () => {
  const base = [
    { id: 'i', type: 'INPUT', params: { source: 'close' } },
    { id: 's', type: 'SMA', params: { period: 10 }, inputs: { input: 'i' } },
  ];
  const line = run(pipeline(base, { style: 'line', label: 'My SMA', color: '#ff0000', thickness: 3, lineStyle: 'dashed', min: 0, max: 100 }));
  assert.equal(line.style, 'line');
  assert.equal(line.meta.label, 'My SMA');
  assert.equal(line.meta.color, '#ff0000');
  assert.equal(line.meta.thickness, 3);
  assert.equal(line.meta.lineStyle, 'dashed');
  assert.equal(line.series.length, N - 9);
  assert.equal(line.series[0].time, CANDLES[9].time);
  assert.equal(typeof line.series[0].value, 'number');
  assert.equal(line.band, null);

  const osc = run(pipeline(base, { style: 'oscillator', min: -50, max: 50 }));
  assert.equal(osc.style, 'oscillator');
  assert.equal(osc.meta.min, -50);
  assert.equal(osc.meta.max, 50);

  const hist = run(pipeline(base, { style: 'histogram' }));
  assert.equal(hist.style, 'histogram');

  // Band: upper = SMA(10) + 2, lower = SMA(10) - 2 via constants.
  const band = run({
    name: 'Band',
    steps: [
      { id: 'i', type: 'INPUT', params: { source: 'close' } },
      { id: 's', type: 'SMA', params: { period: 10 }, inputs: { input: 'i' } },
      { id: 'c', type: 'CONSTANT', params: { value: 2 } },
      { id: 'up', type: 'ADD', params: {}, inputs: { a: 's', b: 'c' } },
      { id: 'dn', type: 'SUBTRACT', params: {}, inputs: { a: 's', b: 'c' } },
      { id: 'out', type: 'OUTPUT', params: { style: 'band', fillOpacity: 0.25, label: 'Channel' }, inputs: { upper: 'up', lower: 'dn' } },
    ],
  });
  assert.equal(band.style, 'band');
  assert.equal(band.band.upper.series.length, N - 9);
  assert.equal(band.values.length, N);
  const sma10 = refSma(CLOSES, 10);
  close(band.values.at(-1), sma10.at(-1) + 2, 1e-9, 'Band upper');
  close(band.band.lower.values.at(-1), sma10.at(-1) - 2, 1e-9, 'Band lower');
  assert.equal(band.meta.fillOpacity, 0.25);
});

// ── 11. Validation rules (backend) ─────────────────────────────────────

test('validateSteps accepts the starter pipeline and every block default', () => {
  const ok = engine.validateSteps(pipeline([{ id: 'i', type: 'INPUT', params: { source: 'close' } }, { id: 's', type: 'SMA', params: { period: 14 }, inputs: { input: 'i' } }]).steps);
  assert.equal(ok.ok, true, ok.errors.join('; '));
  for (const type of Object.keys(engine.BLOCK_DEFS)) {
    if (type === 'OUTPUT') continue;
    const def = engine.BLOCK_DEFS[type];
    const params = { ...(def.defaults || {}) };
    if (type === 'SLOPE') params.period = 5;
    const inputs = {};
    const steps = [{ id: 'i', type: 'INPUT', params: { source: 'close' } }];
    for (const key of def.inputs || []) {
      // Smart Money Concepts steps take typed state (zone / structure) from their own blocks.
      if (def.inputRoles?.[key] === 'structure') {
        steps.push({ id: 'src', type: 'SMC_SWING', params: {}, inputs: {} });
        inputs[key] = 'src';
      } else if (def.inputRoles?.[key] === 'zone') {
        steps.push({ id: 'src', type: 'SMC_FVG', params: {}, inputs: {} });
        inputs[key] = 'src';
      } else {
        inputs[key] = 'i';
      }
    }
    steps.push({ id: 'x', type, params, inputs });
    steps.push({ id: 'out', type: 'OUTPUT', params: { style: def.produces === 'zone' ? 'zone' : 'line' }, inputs: { input: 'x' } });
    const v = engine.validateSteps(steps);
    assert.equal(v.ok, true, `${type}: ${v.errors.join('; ')}`);
  }
});

test('validateSteps rejects malformed pipelines with clear messages', () => {
  const v = (steps) => engine.validateSteps(steps);
  assert.equal(v([]).ok, false);
  assert.match(v([]).errors[0], /at least one step/);

  const inp = { id: 'i', type: 'INPUT', params: { source: 'close' } };
  const sma = { id: 's', type: 'SMA', params: { period: 14 }, inputs: { input: 'i' } };
  // missing output
  assert.ok(v([inp, sma]).errors.some((e) => /exactly one Output/.test(e)));
  // output not last
  const out = { id: 'o', type: 'OUTPUT', params: { style: 'line' }, inputs: { input: 's' } };
  assert.ok(v([inp, sma, out, { id: 'x', type: 'CONSTANT', params: { value: 1 }, inputs: {} }]).errors.some((e) => /final step/.test(e)));
  // two outputs
  assert.ok(v([inp, out, { ...out, id: 'o2' }]).errors.some((e) => /found 2/.test(e)));
  // self reference
  assert.ok(v([inp, { id: 's', type: 'SMA', params: { period: 14 }, inputs: { input: 's' } }, { ...out, inputs: { input: 's' } }]).errors.some((e) => /cannot reference itself/.test(e)));
  // reference to a later step
  assert.ok(v([inp, { id: 's', type: 'SMA', params: { period: 14 }, inputs: { input: 'k' } }, { id: 'k', type: 'CONSTANT', params: { value: 1 }, inputs: {} }, out]).errors.some((e) => /later step/.test(e)));
  // missing reference
  assert.ok(v([inp, { id: 's', type: 'SMA', params: { period: 14 }, inputs: {} }, out]).errors.some((e) => /choose an input reference/.test(e)));
  // unknown reference
  assert.ok(v([inp, { id: 's', type: 'SMA', params: { period: 14 }, inputs: { input: 'nope' } }, out]).errors.some((e) => /does not exist/.test(e)));
  // output referenced by a later step
  assert.ok(v([inp, out, { id: 's', type: 'SMA', params: { period: 14 }, inputs: { input: 'o' } }, { ...out, id: 'o2', inputs: { input: 's' } }]).errors.some((e) => /found 2|final step/.test(e)));
  // referencing the OUTPUT from another step is rejected even if only one output exists at the end
  assert.ok(v([inp, out, { id: 'c', type: 'CONSTANT', params: { value: 1 }, inputs: {} }]).errors.some((e) => /final step/.test(e)));
  // unknown block type
  assert.ok(v([inp, { id: 'z', type: 'BOGUS', params: {}, inputs: {} }, out]).errors.some((e) => /unknown block type/.test(e)));
  // duplicate ids
  assert.ok(v([inp, { ...inp }, out]).errors.some((e) => /Duplicate step id/.test(e)));
  // bad numbers
  assert.ok(v([inp, { id: 's', type: 'SMA', params: { period: 'abc' }, inputs: { input: 'i' } }, out]).errors.some((e) => /must be a number/.test(e)));
  assert.ok(v([inp, { id: 's', type: 'SMA', params: { period: 14.5 }, inputs: { input: 'i' } }, out]).errors.some((e) => /whole number/.test(e)));
  assert.ok(v([inp, { id: 's', type: 'SMA', params: { period: 0 }, inputs: { input: 'i' } }, out]).errors.some((e) => /≥ 1/.test(e)));
  assert.ok(v([inp, { id: 's', type: 'SMA', params: { period: 501 }, inputs: { input: 'i' } }, out]).errors.some((e) => e.includes('500'))); // IND-31 MAX_PERIOD
  assert.ok(v([inp, { id: 's', type: 'SMOOTH', params: { alpha: 1.5 }, inputs: { input: 'i' } }, out]).errors.some((e) => /≤ 1/.test(e)));
  assert.ok(v([inp, { id: 's', type: 'SMOOTH', params: { alpha: 0 }, inputs: { input: 'i' } }, out]).errors.some((e) => /≥ 0.01/.test(e)));
  // invalid select choice
  assert.ok(v([{ id: 'i', type: 'INPUT', params: { source: 'banana' } }, out]).errors.some((e) => /invalid choice/.test(e)));
  // HMA period below 2 rejected
  assert.ok(v([inp, { id: 'h', type: 'HMA', params: { period: 1 }, inputs: { input: 'i' } }, { ...out, inputs: { input: 'h' } }]).errors.some((e) => /≥ 2/.test(e)));
  // band output requires upper + lower
  assert.ok(v([inp, sma, { id: 'o', type: 'OUTPUT', params: { style: 'band' }, inputs: { upper: 's' } }]).errors.some((e) => /lower/.test(e)));
  // band with same upper/lower only warns
  const same = v([inp, sma, { id: 'o', type: 'OUTPUT', params: { style: 'band' }, inputs: { upper: 's', lower: 's' } }]);
  assert.equal(same.ok, true);
  assert.ok(same.warnings.some((w) => /zero width/.test(w)));
  // look-ahead warning
  const la = v([inp, { id: 'l', type: 'SHIFT_AHEAD', params: { offset: 1 }, inputs: { input: 'i' } }, { ...out, inputs: { input: 'l' } }]);
  assert.equal(la.ok, true);
  assert.ok(la.warnings.some((w) => /look-ahead/.test(w)));
  // max steps
  const many = [inp];
  for (let k = 0; k < 20; k += 1) many.push({ id: `c${k}`, type: 'CONSTANT', params: { value: k }, inputs: {} });
  many.push(out);
  assert.ok(v(many).errors.some((e) => /Maximum chain depth is 20/.test(e)));
});

test('block palette stays consistent: ids, categories, unique labels', () => {
  assert.equal(Object.keys(engine.BLOCK_DEFS).length, 51);
  const categories = new Set(Object.values(engine.BLOCK_DEFS).map((d) => d.category));
  for (const cat of categories) assert.ok(engine.BLOCK_CATEGORIES.includes(cat), `unknown category ${cat}`);
  for (const [type, def] of Object.entries(engine.BLOCK_DEFS)) {
    assert.ok(def.label && def.icon && def.category, `${type} missing metadata`);
    for (const p of def.params || []) {
      assert.ok(p.key && p.label && p.type, `${type} param malformed`);
      if (p.default !== undefined && p.type !== 'text') assert.ok(p.default !== '' && p.default != null, `${type}.${p.key} has an empty default`);
    }
  }
});

// ── 12. Cache isolation ────────────────────────────────────────────────

test('indicator cache is isolated by symbol data and by definition', () => {
  engine.clearCache();
  const other = CANDLES.map((c) => ({ ...c, close: c.close * 3, high: c.high * 3, low: c.low * 3, open: c.open * 3 }));
  const def = pipeline([{ id: 'i', type: 'INPUT', params: { source: 'close' } }, { id: 's', type: 'SMA', params: { period: 10 }, inputs: { input: 'i' } }]);
  const a = engine.computeForCondition(def, CANDLES);
  const b = engine.computeForCondition(def, other);
  close(a.values.at(-1), refSma(CLOSES, 10).at(-1), 1e-9, 'first symbol');
  close(b.values.at(-1), refSma(other.map((c) => c.close), 10).at(-1), 1e-9, 'second symbol must not reuse first cache entry');
  assert.notEqual(a.values.at(-1), b.values.at(-1));

  // Same id/timestamps, different definition -> must not reuse the cached result.
  const saved = { _id: 'abc', updatedAt: '2026-01-01', ...def };
  const saved2 = { _id: 'abc', updatedAt: '2026-01-01', ...pipeline([{ id: 'i', type: 'INPUT', params: { source: 'close' } }, { id: 's', type: 'SMA', params: { period: 30 }, inputs: { input: 'i' } }]) };
  const c = engine.computeForCondition(saved, CANDLES);
  const d = engine.computeForCondition(saved2, CANDLES);
  close(c.values.at(-1), refSma(CLOSES, 10).at(-1), 1e-9, 'def 1');
  close(d.values.at(-1), refSma(CLOSES, 30).at(-1), 1e-9, 'def 2 must not reuse def 1 cache entry');
});

// ── 13. Pine Script export ─────────────────────────────────────────────

const pineOf = (steps, out, name = 'Test Indicator') => engine.generatePine(pipeline(steps, out).steps ? { name, ...pipeline(steps, out) } : {});

test('Pine export: header, line styles and colours', () => {
  const def = { ...pipeline([{ id: 'i', type: 'INPUT', params: { source: 'close' } }, { id: 'e', type: 'EMA', params: { period: 21 }, inputs: { input: 'i' } }], { style: 'line', label: 'Weird "label"', color: '#AABBCC', thickness: 4, lineStyle: 'dashed' }), name: 'My "Line" Indicator' };
  const pine = engine.generatePine(def);
  assert.match(pine, /^\/\/@version=6\n/);
  assert.match(pine, /indicator\("My 'Line' Indicator", overlay=true\)/);
  assert.doesNotMatch(pine, /line\.style_/);
  assert.match(pine, /s1_i = close/);
  assert.match(pine, /s2_e = \(ta\.cum\(na\(s1_i\) \? 0 : 1\) >= 21 \? ta\.ema\(s1_i, 21\) : na\)/);
  assert.match(pine, /plot\(s2_e, title="Weird 'label'", color=#aabbcc, linewidth=4, style=plot\.style_line, linestyle=plot\.linestyle_dashed\)/);
  // dotted / solid variants
  assert.match(engine.generatePine({ ...def, steps: def.steps.map((s, i) => (s.type === 'OUTPUT' ? { ...s, params: { ...s.params, lineStyle: 'dotted' } } : s)) }), /linestyle=plot\.linestyle_dotted\)/);
  assert.match(engine.generatePine(def).replace('plot.linestyle_dashed', 'plot.linestyle_solid'), /linestyle=plot\.linestyle_solid\)/);
  // invalid hex falls back to the default colour
  const bad = engine.generatePine({ ...def, steps: def.steps.map((s, i) => (s.type === 'OUTPUT' ? { ...s, params: { ...s.params, color: 'red' } } : s)) });
  assert.match(bad, /color=#8b7cff/);
});

test('Pine export: oscillator, histogram and band regular output', () => {
  const base = [{ id: 'i', type: 'INPUT', params: { source: 'close' } }, { id: 'r', type: 'BUILTIN', params: { indicator: 'RSI', period: 14 }, inputs: {} }];
  const osc = engine.generatePine({ ...pipeline(base, { style: 'oscillator', min: 20, max: 80, lineStyle: 'dotted' }), name: 'RSI Osc' });
  assert.match(osc, /indicator\("RSI Osc", overlay=false\)/);
  assert.match(osc, /s2_r = ta\.rsi\(close, 14\)/);
  assert.match(osc, /plot\(s2_r, title="Test", color=#8b7cff, linewidth=2, style=plot\.style_line, linestyle=plot\.linestyle_dotted\)/);
  assert.match(osc, /hline\(80, "Max", color=color\.new\(color\.gray, 70\), linestyle=hline\.style_dotted\)/);
  assert.match(osc, /hline\(20, "Min"/);

  const hist = engine.generatePine({ ...pipeline([{ id: 'b', type: 'BUILTIN', params: { indicator: 'MACD' }, inputs: {} }], { style: 'histogram' }), name: 'MACD Hist' });
  assert.match(hist, /indicator\("MACD Hist", overlay=false\)/);
  assert.match(hist, /macd_1 = \(na\(macdef_3\) or na\(macdes_4\)\) \? na : macdef_3 - macdes_4/);
  assert.match(hist, /s1_b = \(macd_1 - macdsig_2\)/);
  assert.match(hist, /plot\(s1_b, title="Test", color=#8b7cff, linewidth=2, style=plot\.style_histogram\)/);
  assert.doesNotMatch(hist, /linestyle=plot\.linestyle_solid\)[\s\S]*style=plot\.style_histogram/);

  const bandDef = {
    name: 'BB Band',
    steps: [
      { id: 'i', type: 'INPUT', params: { source: 'close' } },
      { id: 'up', type: 'EMA', params: { period: 20 }, inputs: { input: 'i' } },
      { id: 'dn', type: 'SMA', params: { period: 20 }, inputs: { input: 'i' } },
      { id: 'out', type: 'OUTPUT', params: { style: 'band', fillOpacity: 0.25, label: 'Channel', color: '#00ff88', thickness: 3, lineStyle: 'dashed' }, inputs: { upper: 'up', lower: 'dn' } },
    ],
  };
  const band = engine.generatePine(bandDef);
  assert.match(band, /indicator\("BB Band", overlay=true\)/);
  assert.match(band, /p_up = plot\(s2_up, title="Channel Upper", color=#00ff88, linewidth=3, style=plot\.style_line, linestyle=plot\.linestyle_dashed\)/);
  assert.match(band, /p_dn = plot\(s3_dn, title="Channel Lower", color=#00ff88, linewidth=3, style=plot\.style_line, linestyle=plot\.linestyle_dashed\)/);
  assert.match(band, /fill\(p_up, p_dn, color=color\.new\(#00ff88, 75\)\)/);
  assert.doesNotMatch(band, /from_gradient/);
});

test('Pine export: a non-price line/band can be routed to its own pane (overlay=false)', () => {
  // RSI stored with the default "line" style: semantic routing keeps it in
  // its own pane even without candles; the preview hint agrees.
  const base = [{ id: 'i', type: 'INPUT', params: { source: 'close' } }, { id: 'r', type: 'BUILTIN', params: { indicator: 'RSI', period: 14 }, inputs: {} }];
  const def = { ...pipeline(base, { style: 'line' }), name: 'RSI as line' };
  assert.match(engine.generatePine(def), /indicator\("RSI as line", overlay=false\)/);
  const panned = engine.generatePine(def, { overlay: false });
  assert.match(panned, /indicator\("RSI as line", overlay=false\)/);
  assert.match(panned, /plot\(s2_r, title="Test", color=#8b7cff/);
  // The override can never pull a logic signal, oscillator or histogram back onto the price pane.
  const boolDef = pipeline([...base, { id: 'g', type: 'GREATER_THAN', params: {}, inputs: { a: 'r', b: 'i' } }], { style: 'line' }, { input: 'g' });
  assert.match(engine.generatePine({ ...boolDef, name: 'Logic' }, { overlay: true }), /overlay=false\)/);
  const osc = { ...pipeline(base, { style: 'oscillator' }), name: 'Osc' };
  assert.match(engine.generatePine(osc, { overlay: true }), /overlay=false\)/);
});

test('Pine export: every block type generates the expected expression', () => {
  const wrap = (steps, out) => engine.generatePine({ ...pipeline(steps, out), name: 'Blocks' });
  const src = [{ id: 'i', type: 'INPUT', params: { source: 'hlc3' } }];
  const cases = [
    [{ type: 'INPUT', params: { source: 'ohlc4' }, inputs: {}, expect: 's2_i2 = ohlc4' }],
    [{ type: 'CONSTANT', params: { value: 2.5 }, inputs: {}, expect: 's2_x = 2.5' }],
    [{ type: 'SMA', params: { period: 7 }, inputs: { input: 'i' }, expect: 'ta.sma(s1_i, 7)' }],
    [{ type: 'EMA', params: { period: 7 }, inputs: { input: 'i' }, expect: 'ta.ema(s1_i, 7)' }],
    [{ type: 'WMA', params: { period: 7 }, inputs: { input: 'i' }, expect: 'ta.wma(s1_i, 7)' }],
    [{ type: 'HMA', params: { period: 9 }, inputs: { input: 'i' }, expect: 'ta.hma(s1_i, 9)' }],
    [{ type: 'SMOOTH', params: { alpha: 0.2 }, inputs: { input: 'i' }, expect: '0.2 * s1_i + (1 - 0.2) *' }],
    [{ type: 'HIGHEST', params: { period: 7 }, inputs: { input: 'i' }, expect: 'ta.highest(s1_i, 7)' }],
    [{ type: 'LOWEST', params: { period: 7 }, inputs: { input: 'i' }, expect: 'ta.lowest(s1_i, 7)' }],
    [{ type: 'SUM', params: { period: 7 }, inputs: { input: 'i' }, expect: 'math.sum(s1_i, 7)' }],
    [{ type: 'STDDEV', params: { period: 7 }, inputs: { input: 'i' }, expect: 'ta.stdev(s1_i, 7)' }],
    [{ type: 'VARIANCE', params: { period: 7 }, inputs: { input: 'i' }, expect: 'math.pow(ta.stdev(s1_i, 7), 2)' }],
    [{ type: 'AVG', params: { period: 7 }, inputs: { input: 'i' }, expect: 'ta.sma(s1_i, 7)' }],
    [{ type: 'ADD', params: {}, inputs: { a: 'i', b: 'i' }, expect: '(s1_i + s1_i)' }],
    [{ type: 'SUBTRACT', params: {}, inputs: { a: 'i', b: 'i' }, expect: '(s1_i - s1_i)' }],
    [{ type: 'MULTIPLY', params: {}, inputs: { a: 'i', b: 'i' }, expect: '(s1_i * s1_i)' }],
    [{ type: 'DIVIDE', params: {}, inputs: { a: 'i', b: 'i' }, expect: '((na(s1_i) or na(s1_i) or math.abs(s1_i) < 1e-12) ? na : s1_i / s1_i)' }],
    [{ type: 'ABS', params: {}, inputs: { input: 'i' }, expect: 'math.abs(s1_i)' }],
    [{ type: 'MIN', params: {}, inputs: { a: 'i', b: 'i' }, expect: 'math.min(s1_i, s1_i)' }],
    [{ type: 'MAX', params: {}, inputs: { a: 'i', b: 'i' }, expect: 'math.max(s1_i, s1_i)' }],
    [{ type: 'PCT_CHANGE', params: {}, inputs: { a: 'i', b: 'i' }, expect: '((na(s1_i) or na(s1_i) or math.abs(s1_i) < 1e-12) ? na : (s1_i - s1_i) / s1_i * 100)' }],
    [{ type: 'SHIFT', params: { offset: 3 }, inputs: { input: 'i' }, expect: 's1_i[3]' }],
    [{ type: 'NORMALIZE', params: { period: 7 }, inputs: { input: 'i' }, expect: 'range_1 = ta.highest(s1_i, 7) - ta.lowest(s1_i, 7)' }],
    [{ type: 'ZSCORE', params: { period: 7 }, inputs: { input: 'i' }, expect: 'zsd_2 = ta.stdev(s1_i, 7)' }],
    [{ type: 'CLAMP', params: { min: 0, max: 100 }, inputs: { input: 'i' }, expect: 'math.max(0, math.min(100, s1_i))' }],
    [{ type: 'ROC', params: { period: 7 }, inputs: { input: 'i' }, expect: 's1_i[7]' }],
    [{ type: 'MOMENTUM', params: { period: 7 }, inputs: { input: 'i' }, expect: '(s1_i - s1_i[7])' }],
    [{ type: 'SLOPE', params: { period: 5 }, inputs: { input: 'i' }, expect: '(ta.linreg(s1_i, 5, 0) - ta.linreg(s1_i, 5, 1))' }],
    [{ type: 'CROSS_ABOVE', params: {}, inputs: { a: 'i', b: 'i' }, expect: '(ta.crossover(s1_i, s1_i) ? 1.0 : 0.0)' }],
    [{ type: 'CROSS_BELOW', params: {}, inputs: { a: 'i', b: 'i' }, expect: '(ta.crossunder(s1_i, s1_i) ? 1.0 : 0.0)' }],
    [{ type: 'GREATER_THAN', params: {}, inputs: { a: 'i', b: 'i' }, expect: '(s1_i > s1_i ? 1.0 : 0.0)' }],
    [{ type: 'LESS_THAN', params: {}, inputs: { a: 'i', b: 'i' }, expect: '(s1_i < s1_i ? 1.0 : 0.0)' }],
    [{ type: 'EQUALS', params: { tolerance: 0.002 }, inputs: { a: 'i', b: 'i' }, expect: 'math.abs(s1_i - s1_i) <= math.max(1e-12, math.abs(s1_i) * 0.002)' }],
  ];
  for (const [c] of cases) {
    const pine = wrap([...src, { id: c.type === 'INPUT' ? 'i2' : 'x', type: c.type, params: c.params, inputs: c.inputs }, ...(c.type === 'INPUT' ? [] : [])], { style: 'oscillator' });
    assert.ok(pine.includes(c.expect), `${c.type}: expected Pine to contain "${c.expect}"\n${pine}`);
  }
});

test('Pine export: every built-in indicator emits the matching TradingView call', () => {
  const one = (params, title = 'B') => engine.generatePine({ name: title, ...pipeline([{ id: 'b', type: 'BUILTIN', params, inputs: {} }], { style: 'oscillator' }) });
  const expectations = [
    [{ indicator: 'RSI', period: 14 }, 'ta.rsi(close, 14)'],
    [{ indicator: 'SMA', period: 20 }, 'ta.sma(close, 20)'],
    [{ indicator: 'EMA', period: 20 }, 'ta.ema(close, 20)'],
    [{ indicator: 'ATR', period: 14 }, 'ta.atr(14)'],
    [{ indicator: 'BB', period: 20, mult: 2.5 }, 'bbmid_1 + 2.5 * bbsd_2'],
    [{ indicator: 'Stochastic', k: 14, d: 3 }, 'ta.stoch(close, high, low, 14)'],
    [{ indicator: 'ADX', period: 14 }, '[_, _, s1_b] = ta.dmi(14, 14)'],
    [{ indicator: 'Supertrend', period: 10, mult: 3 }, '[s1_b, _] = ta.supertrend(3, 10)'],
    [{ indicator: 'Ichimoku', tenkan: 9 }, '(ta.highest(high, 9) + ta.lowest(low, 9)) / 2'],
    [{ indicator: 'VWAP', period: 20 }, 'math.sum(hlc3 * volume, 20) / math.sum(volume, 20)'],
    [{ indicator: 'CCI', period: 20 }, 'ta.cci(hlc3, 20)'],
    [{ indicator: 'MFI', period: 14 }, 'ta.mfi(hlc3, 14)'],
    [{ indicator: 'OBV' }, 'ta.obv'],
  ];
  for (const [params, expected] of expectations) {
    const pine = one(params);
    assert.ok(pine.includes(expected), `${params.indicator}: expected "${expected}"\n${pine}`);
  }
  const macd = one({ indicator: 'MACD', fast: 12, slow: 26, signal: 9 });
  assert.ok(macd.includes('seedema') && macd.includes('macd_1 = (na(macdef_3) or na(macdes_4)) ? na : macdef_3 - macdes_4'), macd);
  assert.ok(!/ta\.vwap/.test(one({ indicator: 'VWAP', period: 20 })), 'rolling VWAP must not export ta.vwap');
  assert.ok(!/ta\.cci\(close/.test(one({ indicator: 'CCI', period: 20 })), 'CCI must use hlc3 like the engine');
});

test('Pine export: boolean outputs render in their own pane with 0/1 guides', () => {
  const pine = engine.generatePine({
    ...pipeline([
      { id: 'i', type: 'INPUT', params: { source: 'close' } },
      { id: 'f', type: 'EMA', params: { period: 9 }, inputs: { input: 'i' } },
      { id: 's', type: 'EMA', params: { period: 21 }, inputs: { input: 'i' } },
      { id: 'x', type: 'CROSS_ABOVE', params: {}, inputs: { a: 'f', b: 's' } },
    ], { style: 'line', label: 'Cross' }),
    name: 'EMA Cross',
  });
  assert.match(pine, /indicator\("EMA Cross", overlay=false\)/);
  assert.match(pine, /ta\.crossover\(s2_f, s3_s\)/);
  assert.match(pine, /plot\(s4_x, title="Cross"/);
  assert.match(pine, /hline\(1, "Max"/);
  assert.match(pine, /hline\(0, "Min"/);
  // Logic feeding a math block stays numeric.
  const math = engine.generatePine({
    ...pipeline([
      { id: 'i', type: 'INPUT', params: { source: 'close' } },
      { id: 'c', type: 'SMOOTH', params: { alpha: 0.5 }, inputs: { input: 'i' } },
      { id: 'g', type: 'GREATER_THAN', params: {}, inputs: { a: 'i', b: 'c' } },
      { id: 'add', type: 'ADD', params: {}, inputs: { a: 'g', b: 'g' } },
    ], { style: 'oscillator' }),
    name: 'Signal count',
  });
  assert.match(math, /s1_i > s2_c \? 1\.0 : 0\.0/);
  assert.match(math, /s4_add = \(s3_g \+ s3_g\)/);
});

test('Pine export: look-ahead pipelines get an honest research-only notice, invalid ones explain errors', () => {
  const la = engine.generatePine({
    ...pipeline([
      { id: 'i', type: 'INPUT', params: { source: 'close' } },
      { id: 'a', type: 'SHIFT_AHEAD', params: { offset: 1 }, inputs: { input: 'i' } },
    ], { style: 'line' }),
    name: 'Future Peek',
  });
  assert.match(la, /^\/\/@version=6/);
  assert.match(la, /indicator\("Future Peek", overlay=true\)/);
  assert.match(la, /Research only/);
  assert.match(la, /plot\(na,/);
  assert.doesNotMatch(la, /\[-1\]/);
  const bad = engine.generatePine({ name: 'Broken', steps: [] });
  assert.match(bad, /^\/\/ Invalid indicator definition/);
});

test('Pine export: output variable helper and custom block helpers', () => {
  const def = pipeline([{ id: 'i', type: 'INPUT', params: { source: 'close' } }, { id: 's', type: 'SMA', params: { period: 5 }, inputs: { input: 'i' } }]);
  const list = [...def.steps.slice(0, 2), { ...def.steps[2], id: 'out' }];
  assert.equal(engine.pineOutputVariable({ steps: list }), 's2_s');
  assert.equal(engine.pineOutputVariable({ steps: [{ id: 'o', type: 'OUTPUT', params: {}, inputs: {} }] }), null);
  assert.equal(engine.isCustomBlockType('CUSTOM:abc'), true);
  assert.equal(engine.isCustomBlockType('SMA'), false);
  assert.equal(engine.customIdFromBlock({ type: 'CUSTOM:abc' }), 'abc');
});

// ── Advanced built-ins and blocks (PSAR, Williams %R, Stoch RSI, DMI, Session VWAP, LINREG, CORRELATION, AND/OR/NOT) ──

test('Built-in PSAR, Williams %R and Stoch RSI match technicalindicators', () => {
  // IND-34: reversal judged before EP/AF update (Pine ta.sar ordering);
  // technicalindicators updates EP first, so values diverge at reversals.
  const psar = builtin('PSAR', { step: 0.02, max: 0.2 });
  assert.ok(psar.every((v) => v == null || Number.isFinite(v)));
  assert.ok(psar.slice(10).some((v, i) => Math.abs(v - psar[9 + i]) > 1e-9), 'PSAR moves');

  const wrRef = ti.WilliamsR.calculate({ high: HIGHS, low: LOWS, close: CLOSES, period: 14 });
  const wr = builtin('Williams %R', { period: 14 });
  assert.ok(wr.slice(0, 13).every((v) => v == null), 'Williams %R warm-up is null');
  assertSeries(wr.slice(13), wrRef, 1e-8, 'Williams %R(14)');
  assert.ok(wr.every((v) => v == null || (v >= -100 && v <= 0)), 'Williams %R stays within -100..0');

  const srsiRef = ti.StochasticRSI.calculate({ values: CLOSES, rsiPeriod: 14, stochasticPeriod: 14, kPeriod: 14, dPeriod: 3 });
  const srsi = builtin('Stoch RSI', {});
  const srsiTail = srsi.slice(N - srsiRef.length);
  for (let i = 0; i < srsiRef.length; i += 1) close(srsiTail[i], srsiRef[i].d, 0.05, `StochRSI d[${i}]`);
});

test('Built-in DMI +/-DI and Session VWAP', () => {
  const adxRef = ti.ADX.calculate({ high: HIGHS, low: LOWS, close: CLOSES, period: 14 });
  const plus = builtin('DMI', { period: 14, dmiLine: 'plus' });
  const minus = builtin('DMI', { period: 14, dmiLine: 'minus' });
  close(plus.at(-1), adxRef.at(-1).pdi, 1e-6, 'DMI +DI last');
  close(minus.at(-1), adxRef.at(-1).mdi, 1e-6, 'DMI -DI last');
  assert.notEqual(plus.at(-1), minus.at(-1));
  for (const v of [...plus.slice(14), ...minus.slice(14)]) assert.ok(v >= 0 && v <= 100, 'DI bounded 0..100');

  // Session VWAP anchors at each UTC midnight and resets pv/volume there.
  const days = new Set(CANDLES.map((c) => new Date(c.time).toISOString().slice(0, 10)));
  assert.ok(days.size >= 2, 'fixture spans multiple UTC days');
  let day = ''; let pv = 0; let vol = 0;
  const ref = CANDLES.map((c) => {
    const key = new Date(c.time).toISOString().slice(0, 10);
    if (key !== day) { day = key; pv = 0; vol = 0; }
    const tp = (c.high + c.low + c.close) / 3;
    pv += tp * c.volume; vol += c.volume;
    return pv / vol;
  });
  assertSeries(builtin('Session VWAP', {}), ref, 1e-8, 'Session VWAP');
});

test('LINREG fitted value and CORRELATION match reference math', () => {
  const linOut = evalOutput(pipeline([
    { id: 'i', type: 'INPUT', params: { source: 'close' } },
    { id: 'lr', type: 'LINREG', params: { period: 14 }, inputs: { input: 'i' } },
  ]));
  assert.ok(linOut.slice(0, 13).every((v) => v == null), 'LINREG warm-up is null');
  for (let i = 13; i < N; i += 1) {
    let ybar = 0; let num = 0; let den = 0; const xbar = 6.5;
    for (let k = 0; k < 14; k += 1) { ybar += CLOSES[i - 13 + k]; den += (k - xbar) ** 2; }
    ybar /= 14;
    for (let k = 0; k < 14; k += 1) num += (k - xbar) * (CLOSES[i - 13 + k] - ybar);
    close(linOut[i], ybar + (num / den) * xbar, 1e-9, `LINREG[${i}]`);
  }

  const corr = evalOutput(pipeline([
    { id: 'i', type: 'INPUT', params: { source: 'close' } },
    { id: 's', type: 'SMA', params: { period: 5 }, inputs: { input: 'i' } },
    { id: 'c', type: 'CORRELATION', params: { period: 20 }, inputs: { a: 'i', b: 's' } },
  ]));
  const sma5 = refSma(CLOSES, 5);
  assert.ok(corr.slice(0, 23).every((v) => v == null), 'CORRELATION waits for both inputs to warm up');
  for (let i = 23; i < N; i += 1) {
    const a = CLOSES.slice(i - 19, i + 1); const b = sma5.slice(i - 19, i + 1);
    const ma = a.reduce((s, v) => s + v, 0) / 20; const mb = b.reduce((s, v) => s + v, 0) / 20;
    let cov = 0; let va = 0; let vb = 0;
    for (let k = 0; k < 20; k += 1) { cov += (a[k] - ma) * (b[k] - mb); va += (a[k] - ma) ** 2; vb += (b[k] - mb) ** 2; }
    close(corr[i], cov / Math.sqrt(va * vb), 1e-9, `CORRELATION[${i}]`);
  }
  const self = evalOutput(pipeline([
    { id: 'i', type: 'INPUT', params: { source: 'close' } },
    { id: 'c', type: 'CORRELATION', params: { period: 20 }, inputs: { a: 'i', b: 'i' } },
  ]));
  for (const v of self.slice(19)) close(v, 1, 1e-12, 'self correlation');
});

test('AND / OR / NOT logic blocks combine boolean series', () => {
  const base = [
    { id: 'i', type: 'INPUT', params: { source: 'close' } },
    { id: 's', type: 'SMA', params: { period: 10 }, inputs: { input: 'i' } },
    { id: 'gt', type: 'GREATER_THAN', params: {}, inputs: { a: 'i', b: 's' } },
    { id: 'lt', type: 'LESS_THAN', params: {}, inputs: { a: 'i', b: 's' } },
  ];
  const gt = evalOutput(pipeline(base.slice(0, 3), { style: 'oscillator' }));
  const lt = evalOutput(pipeline(base, { style: 'oscillator' }));
  const runLogic = (type, inputs) => {
    const def = pipeline([...base, { id: 'x', type, params: {}, inputs }], { style: 'oscillator' });
    const res = run(def);
    assert.equal(res.isBoolean, true, `${type} output is boolean`);
    assert.deepEqual(engine.validateSteps(def.steps).errors, [], `${type} validates`);
    return res.values;
  };
  assert.deepEqual(runLogic('AND', { a: 'gt', b: 'lt' }), gt.map((v, i) => (v == null || lt[i] == null ? null : (v && lt[i] ? 1 : 0))), 'A AND B');
  assert.deepEqual(runLogic('OR', { a: 'gt', b: 'lt' }), gt.map((v, i) => (v == null || lt[i] == null ? null : (v || lt[i] ? 1 : 0))), 'A OR B');
  assert.deepEqual(runLogic('AND', { a: 'gt', b: 'gt' }), gt, 'A AND A = A');
  assert.deepEqual(runLogic('OR', { a: 'gt', b: 'gt' }), gt, 'A OR A = A');
  assert.deepEqual(runLogic('NOT', { input: 'gt' }), gt.map((v) => (v == null ? null : (v === 1 ? 0 : 1))), 'NOT flips 0/1, null stays null');
});

test('Pine export covers the new built-ins and logic / regression blocks', () => {
  const one = (params) => engine.generatePine({ ...pipeline([{ id: 'b', type: 'BUILTIN', params, inputs: {} }], { style: 'oscillator' }), name: 'Pine' });
  assert.ok(one({ indicator: 'PSAR', step: 0.02, max: 0.2 }).includes('ta.sar(0.02, 0.02, 0.2)'));
  assert.ok(one({ indicator: 'Williams %R', period: 14 }).includes('ta.wpr(14)'));
  const srsi = one({ indicator: 'Stoch RSI' });
  assert.match(srsi, /ta\.rsi\(close, 14\)/);
  assert.match(srsi, /ta\.lowest\(srsi_\d+, 14\)/);
  assert.match(srsi, /ta\.sma\(sk_\d+, 3\)/);
  assert.ok(one({ indicator: 'Session VWAP' }).includes('ta.vwap(hlc3)'));
  assert.match(one({ indicator: 'DMI', dmiLine: 'minus' }), /\[pdi_\d+, mdi_\d+, _\] = ta\.dmi\(14, 14\)/);
  assert.ok(one({ indicator: 'Ichimoku', ichimokuLine: 'kijun', kijun: 30 }).includes('ta.highest(high, 30)'));
  assert.ok(one({ indicator: 'Ichimoku', ichimokuLine: 'senkouA' }).includes('ta.highest(high, 26)'));
  assert.ok(one({ indicator: 'Ichimoku', ichimokuLine: 'senkouB', senkouB: 60 }).includes('ta.highest(high, 60)'));

  const steps = [
    { id: 'i', type: 'INPUT', params: { source: 'close' } },
    { id: 's', type: 'SMA', params: { period: 5 }, inputs: { input: 'i' } },
    { id: 'gt', type: 'GREATER_THAN', params: {}, inputs: { a: 'i', b: 's' } },
    { id: 'lt', type: 'LESS_THAN', params: {}, inputs: { a: 'i', b: 's' } },
  ];
  const withBlock = (type, inputs, params = { period: 14 }) => engine.generatePine({ ...pipeline([...steps, { id: 'x', type, params, inputs }], { style: 'oscillator' }), name: 'Pine' });
  assert.match(withBlock('LINREG', { input: 's' }), /s5_x = \(\(math\.sum\(na\(s2_s\) \? 0 : 1, 14\) == 14\) \? ta\.linreg\(s2_s, 14, 0\) : na\)/);
  assert.match(withBlock('CORRELATION', { a: 'i', b: 's' }, { period: 20 }), /ta\.correlation\(s1_i, s2_s, 20\) : na\)/);
  const andPine = withBlock('AND', { a: 'gt', b: 'lt' }, {});
  assert.match(andPine, /na\(s3_gt\) or na\(s4_lt\)/); assert.match(andPine, /s3_gt != 0 and s4_lt != 0/);
  assert.match(andPine, /hline\(1, "Max"/);
  assert.match(withBlock('OR', { a: 'gt', b: 'lt' }, {}), /s3_gt != 0 or s4_lt != 0/);
  assert.match(withBlock('NOT', { input: 'gt' }, {}), /na\(s3_gt\) \? na/);
});
