// Chart indicators, family A: moving averages, MA-derived bands/channels,
// Alligator, Zig Zag, ADR Projection, pivot points and Volatility Stop.
//
// Pure maths on indicatorCore helpers (TradingView/Altrady semantics).
// Every def: { label, short, category, description, pane, inputs, compute }
// compute(candles, inputs) -> { series: [S(...)], guides?, range? } with
// data aligned to candles, null warmup, never NaN. All family-A indicators
// overlay the price pane (pane: false).
//
// Notes on approximations / choices where platforms differ:
// - Generic `ma`: SMA(length, source) with an optional second smoothing
//   pass (SMA/EMA/SMMA/WMA of smoothingLength), matching the Altrady
//   "MA 9 close 0 None 14" settings row.
// - `linregChannel`: bands are basis +/- deviation * population stdev of
//   the regression residuals over the window (standard error of estimate).
// - `adrProjection` / pivots: "day" = UTC calendar day of candle time
//   (seconds); levels for a day come from completed prior days present in
//   the loaded candles, so they are null until enough history is loaded.
// - `zigzag`: confirmed pivots only (pivot high/low with `depth` bars on
//   each side, filtered by `deviation` %); data is non-null only at pivot
//   bars, the renderer connects pivot points.
// - `volatilityStop`: Chandelier-style ATR trailing stop (TV Volatility
//   Stop): long stop ratchets under highest-high - mult*ATR(length),
//   flips to lowest-low + mult*ATR on a close through the stop.

import {
  N, clamp, sma, ema, wma, rma, highest, lowest, sourceSeries,
  offsetSeries, map1, map2, atr, linreg, inp, S,
} from './indicatorCore.js';

const resolve = (inputDefs, inputs = {}) => Object.fromEntries(
  inputDefs.map((d) => [d.key, inputs && inputs[d.key] != null ? inputs[d.key] : d.def]),
);

function makeDef({ label, short, category, description, inputs, compute }) {
  return {
    label, short, category, description, pane: false, inputs,
    compute: (candles, inputsIn = {}) => compute(candles || [], resolve(inputs, inputsIn)),
  };
}

const len = (v, def = 14) => Math.max(1, Math.round(N(v, def)));
const line = (key, label, color, data, extra = {}) => S(key, label, color, data, { kind: 'line', width: 2, style: 'solid', ...extra });

// Simple one-line MA def factory (length + source + offset).
function simpleMA({ label, short, description, defLength = 9, color = '#2962ff', fn, extraInputs = [] }) {
  return makeDef({
    label, short, category: 'Moving Average', description,
    inputs: [inp.length(defLength), inp.source(), inp.offset(0), ...extraInputs],
    compute: (candles, v) => ({
      series: [line('ma', `${short} ${len(v.length, defLength)}`, color,
        offsetSeries(fn(sourceSeries(candles, v.source), len(v.length, defLength), candles, v), v.offset))],
    }),
  });
}

const hmaSeries = (values, period) => {
  const p = len(period, 9);
  const half = Math.max(1, Math.floor(p / 2));
  const diff = map2(wma(values, half), wma(values, p), (a, b) => 2 * a - b);
  return wma(diff, Math.max(1, Math.round(Math.sqrt(p))));
};

function almaSeries(values, period, offset, sigma) {
  const p = len(period, 9);
  const m = clamp(N(offset, 0.85), 0, 1) * (p - 1);
  const s = p / Math.max(0.01, N(sigma, 6));
  const weights = Array.from({ length: p }, (_, i) => Math.exp(-(((i - m) ** 2) / (2 * s * s))));
  const wSum = weights.reduce((a, b) => a + b, 0);
  const out = new Array(values.length).fill(null);
  for (let i = p - 1; i < values.length; i += 1) {
    let sum = 0; let ok = true;
    for (let j = 0; j < p; j += 1) {
      const v = values[i - p + 1 + j];
      if (v == null || !Number.isFinite(v)) { ok = false; break; }
      sum += v * weights[j];
    }
    if (ok) out[i] = sum / wSum;
  }
  return out;
}

function vwmaSeries(candles, values, period) {
  const p = len(period, 20);
  const out = new Array(candles.length).fill(null);
  let pv = 0; let vol = 0;
  for (let i = 0; i < candles.length; i += 1) {
    const v = Math.max(0, N(candles[i].volume, 0));
    pv += values[i] * v; vol += v;
    if (i >= p) {
      const ov = Math.max(0, N(candles[i - p].volume, 0));
      pv -= values[i - p] * ov; vol -= ov;
    }
    if (i >= p - 1 && vol > 0) out[i] = pv / vol;
  }
  return out;
}

// VIDYA: EMA whose alpha is scaled by |CMO|/100 (Chande Momentum Oscillator).
function vidyaSeries(values, period, cmoPeriod) {
  const p = len(period, 9);
  const cp = len(cmoPeriod, 9);
  const out = new Array(values.length).fill(null);
  let prev = null;
  for (let i = cp; i < values.length; i += 1) {
    let up = 0; let down = 0;
    for (let j = i - cp + 1; j <= i; j += 1) {
      const d = values[j] - values[j - 1];
      if (d > 0) up += d; else down -= d;
    }
    const cmo = up + down === 0 ? 0 : (100 * (up - down)) / (up + down);
    const alpha = (2 / (p + 1)) * (Math.abs(cmo) / 100);
    prev = prev == null ? values[i] : alpha * values[i] + (1 - alpha) * prev;
    out[i] = prev;
  }
  return out;
}

// UTC day groups: [{ key, start, end (exclusive), open, high, low, close }]
function dayGroups(candles) {
  const groups = [];
  candles.forEach((c, i) => {
    const t = N(c.time, NaN);
    const key = Number.isFinite(t) ? new Date(t * 1000).toISOString().slice(0, 10) : `bar-${i}`;
    const g = groups[groups.length - 1];
    if (!g || g.key !== key) {
      groups.push({ key, start: i, end: i + 1, open: c.open, high: c.high, low: c.low, close: c.close });
    } else {
      g.end = i + 1;
      g.high = Math.max(g.high, c.high);
      g.low = Math.min(g.low, c.low);
      g.close = c.close;
    }
  });
  return groups;
}

// Fill `out` (array of per-key arrays) for each day from a levels object
// computed from prior days; levelsFn(groupIndex, groups) -> {key: value}|null.
function dailyLevels(candles, keys, levelsFn) {
  const groups = dayGroups(candles);
  const out = Object.fromEntries(keys.map((k) => [k, new Array(candles.length).fill(null)]));
  groups.forEach((g, gi) => {
    const levels = levelsFn(gi, groups);
    if (!levels) return;
    for (let i = g.start; i < g.end; i += 1) {
      keys.forEach((k) => { if (levels[k] != null) out[k][i] = levels[k]; });
    }
  });
  return out;
}

function pivotLevels(prev, type) {
  const { open: O, high: H, low: L, close: C } = prev;
  const range = H - L;
  if (type === 'Fibonacci') {
    const P = (H + L + C) / 3;
    return {
      p: P,
      r1: P + 0.382 * range, r2: P + 0.618 * range, r3: P + range,
      r4: P + 1.618 * range, r5: P + 2.618 * range,
      s1: P - 0.382 * range, s2: P - 0.618 * range, s3: P - range,
      s4: P - 1.618 * range, s5: P - 2.618 * range,
    };
  }
  if (type === 'Camarilla') {
    const P = (H + L + C) / 3;
    const f = (k) => (range * 1.1) / k;
    return {
      p: P,
      r1: C + f(12), r2: C + f(6), r3: C + f(4), r4: C + f(2), r5: C + f(1),
      s1: C - f(12), s2: C - f(6), s3: C - f(4), s4: C - f(2), s5: C - f(1),
    };
  }
  if (type === 'Woodie') {
    const P = (H + L + 2 * C) / 4;
    return {
      p: P, r1: 2 * P - L, s1: 2 * P - H, r2: P + range, s2: P - range,
      r3: H + 2 * (P - L), s3: L - 2 * (H - P),
      r4: (H + 2 * (P - L)) + range, s4: (L - 2 * (H - P)) - range,
      r5: (H + 2 * (P - L)) + 2 * range, s5: (L - 2 * (H - P)) - 2 * range,
    };
  }
  if (type === 'DM') {
    const X = C < O ? H + 2 * L + C : C > O ? 2 * H + L + C : H + L + 2 * C;
    return { p: X / 4, r1: X / 2 - L, s1: X / 2 - H };
  }
  // Traditional
  const P = (H + L + C) / 3;
  return {
    p: P, r1: 2 * P - L, s1: 2 * P - H, r2: P + range, s2: P - range,
    r3: H + 2 * (P - L), s3: L - 2 * (H - P),
    r4: (H + 2 * (P - L)) + range, s4: (L - 2 * (H - P)) - range,
    r5: (H + 2 * (P - L)) + 2 * range, s5: (L - 2 * (H - P)) - 2 * range,
  };
}

function zigzagSeries(candles, deviationPct, depth) {
  const n = candles.length;
  const out = new Array(n).fill(null);
  const d = Math.max(1, Math.round(N(depth, 10)));
  const dev = Math.max(0, N(deviationPct, 5));
  if (n < 2 * d + 1) return out;
  // Candidate pivots: strict extreme over `depth` bars each side.
  const candidates = [];
  for (let i = d; i < n - d; i += 1) {
    let isHigh = true; let isLow = true;
    for (let j = i - d; j <= i + d; j += 1) {
      if (j === i) continue;
      if (candles[j].high >= candles[i].high) isHigh = false;
      if (candles[j].low <= candles[i].low) isLow = false;
    }
    if (isHigh) candidates.push({ i, price: candles[i].high, type: 'high' });
    if (isLow) candidates.push({ i, price: candles[i].low, type: 'low' });
  }
  const pivots = [];
  candidates.forEach((cand) => {
    const last = pivots[pivots.length - 1];
    if (!last) { pivots.push(cand); return; }
    if (cand.type === last.type) {
      // Same direction: keep only the more extreme pivot.
      if ((cand.type === 'high' && cand.price > last.price)
        || (cand.type === 'low' && cand.price < last.price)) pivots[pivots.length - 1] = cand;
      return;
    }
    const movePct = last.price !== 0 ? Math.abs((cand.price - last.price) / last.price) * 100 : Infinity;
    if (movePct >= dev) pivots.push(cand);
  });
  pivots.forEach((p) => { out[p.i] = p.price; });
  return out;
}

const GUPPY_SHORT = [3, 5, 8, 10, 12, 15];
const GUPPY_LONG = [30, 35, 40, 45, 50, 60];
const GUPPY_COLORS = [
  '#00bcd4', '#26c6da', '#4dd0e1', '#80deea', '#0097a7', '#00838f',
  '#ff7043', '#ff8a65', '#ffab91', '#f4511e', '#e64a19', '#bf360c',
];
const RIBBON_COLORS = ['#f44336', '#ff9800', '#ffeb3b', '#4caf50', '#009688', '#2196f3', '#3f51b5', '#9c27b0'];

export const INDICATORS_MA = {
  ma: makeDef({
    label: 'Moving Average', short: 'MA', category: 'Moving Average',
    description: 'Moving average with optional smoothing (SMA/EMA/SMMA/WMA)',
    inputs: [
      inp.length(9), inp.source(), inp.offset(0),
      inp.select('smoothingType', 'Smoothing Type', 'None', ['None', 'SMA', 'EMA', 'SMMA', 'WMA']),
      inp.num('smoothingLength', 'Smoothing Length', 14, { min: 1, max: 1000 }),
    ],
    compute: (candles, v) => {
      const base = sma(sourceSeries(candles, v.source), len(v.length, 9));
      const sl = len(v.smoothingLength, 14);
      const smoothers = { SMA: sma, EMA: ema, SMMA: rma, WMA: wma };
      const data = smoothers[v.smoothingType] ? smoothers[v.smoothingType](base, sl) : base;
      return { series: [line('ma', `MA ${len(v.length, 9)}`, '#2962ff', offsetSeries(data, v.offset))] };
    },
  }),

  sma: simpleMA({
    label: 'Moving Average Simple', short: 'SMA', color: '#2962ff',
    description: 'Simple moving average of source', fn: (src, p) => sma(src, p),
  }),
  ema: simpleMA({
    label: 'Moving Average Exponential', short: 'EMA', color: '#ff6d00',
    description: 'Exponential moving average of source', fn: (src, p) => ema(src, p),
  }),
  wma: simpleMA({
    label: 'Moving Average Weighted', short: 'WMA', color: '#00acc1',
    description: 'Linearly weighted moving average of source', fn: (src, p) => wma(src, p),
  }),
  hma: simpleMA({
    label: 'Hull Moving Average', short: 'HMA', color: '#7b1fa2',
    description: 'Hull moving average: WMA(2*WMA(len/2) - WMA(len), sqrt(len))',
    fn: (src, p) => hmaSeries(src, p),
  }),
  dema: simpleMA({
    label: 'Double EMA', short: 'DEMA', color: '#00897b',
    description: 'Double exponential moving average: 2*EMA - EMA(EMA)',
    fn: (src, p) => { const e1 = ema(src, p); return map2(e1, ema(e1, p), (a, b) => 2 * a - b); },
  }),
  tema: simpleMA({
    label: 'Triple EMA', short: 'TEMA', color: '#c2185b',
    description: 'Triple exponential moving average: 3*EMA - 3*EMA(EMA) + EMA(EMA(EMA))',
    fn: (src, p) => {
      const e1 = ema(src, p); const e2 = ema(e1, p); const e3 = ema(e2, p);
      return e1.map((a, i) => (a == null || e2[i] == null || e3[i] == null ? null : 3 * a - 3 * e2[i] + e3[i]));
    },
  }),
  smma: simpleMA({
    label: 'Smoothed Moving Average', short: 'SMMA', color: '#5e35b1', defLength: 7,
    description: 'Smoothed moving average (Wilder RMA, alpha = 1/length)',
    fn: (src, p) => rma(src, p),
  }),
  vwma: simpleMA({
    label: 'Volume Weighted Moving Average', short: 'VWMA', color: '#43a047', defLength: 20,
    description: 'Volume-weighted moving average of source',
    fn: (src, p, candles) => vwmaSeries(candles, src, p),
  }),
  lsma: makeDef({
    label: 'Least Squares Moving Average', short: 'LSMA', category: 'Moving Average',
    description: 'Least squares (linear regression endpoint) moving average',
    inputs: [inp.length(25), inp.source(), inp.offset(0)],
    compute: (candles, v) => ({
      series: [line('ma', `LSMA ${len(v.length, 25)}`, '#3949ab',
        linreg(sourceSeries(candles, v.source), Math.max(2, len(v.length, 25)), Math.round(N(v.offset, 0))))],
    }),
  }),

  alma: makeDef({
    label: 'Arnaud Legoux Moving Average', short: 'ALMA', category: 'Moving Average',
    description: 'Gaussian-weighted moving average (offset shifts weight to recent bars)',
    inputs: [
      inp.length(9), inp.source(),
      inp.num('offset', 'Offset', 0.85, { min: 0, max: 1, step: 0.01 }),
      inp.num('sigma', 'Sigma', 6, { min: 0.1, max: 100, step: 0.1 }),
    ],
    compute: (candles, v) => ({
      series: [line('ma', `ALMA ${len(v.length, 9)}`, '#d81b60',
        almaSeries(sourceSeries(candles, v.source), v.length, v.offset, v.sigma))],
    }),
  }),

  vidya: makeDef({
    label: 'Variable Index Dynamic Average', short: 'VIDYA', category: 'Moving Average',
    description: 'EMA with alpha scaled by |Chande Momentum Oscillator|',
    inputs: [
      inp.length(9), inp.source(),
      inp.num('cmoLength', 'CMO Length', 9, { min: 1, max: 1000 }),
      inp.offset(0),
    ],
    compute: (candles, v) => ({
      series: [line('ma', `VIDYA ${len(v.length, 9)}`, '#fb8c00',
        offsetSeries(vidyaSeries(sourceSeries(candles, v.source), v.length, v.cmoLength), v.offset))],
    }),
  }),

  guppy: makeDef({
    label: 'Guppy Multiple Moving Average', short: 'GMMA', category: 'Moving Average',
    description: 'Short (3-15) and long (30-60) EMA groups',
    inputs: [
      ...GUPPY_SHORT.map((d, i) => inp.num(`short${i + 1}`, `Short ${i + 1}`, d, { min: 1, max: 1000 })),
      ...GUPPY_LONG.map((d, i) => inp.num(`long${i + 1}`, `Long ${i + 1}`, d, { min: 1, max: 1000 })),
      inp.source(),
    ],
    compute: (candles, v) => {
      const src = sourceSeries(candles, v.source);
      const periods = [
        ...GUPPY_SHORT.map((d, i) => len(v[`short${i + 1}`], d)),
        ...GUPPY_LONG.map((d, i) => len(v[`long${i + 1}`], d)),
      ];
      return {
        series: periods.map((p, i) => line(
          i < 6 ? `short${i + 1}` : `long${i - 5}`, `EMA ${p}`, GUPPY_COLORS[i], ema(src, p), { width: 1 },
        )),
      };
    },
  }),

  emaCross: makeDef({
    label: 'EMA Cross', short: 'EMA Cross', category: 'Moving Average',
    description: 'Fast/slow EMA pair with crossover markers',
    inputs: [
      inp.num('fastLength', 'Fast Length', 9, { min: 1, max: 1000 }),
      inp.num('slowLength', 'Slow Length', 26, { min: 1, max: 1000 }),
      inp.source(),
    ],
    compute: (candles, v) => {
      const src = sourceSeries(candles, v.source);
      const fast = ema(src, len(v.fastLength, 9));
      const slow = ema(src, len(v.slowLength, 26));
      const crossUp = new Array(candles.length).fill(null);
      const crossDown = new Array(candles.length).fill(null);
      for (let i = 1; i < candles.length; i += 1) {
        if ([fast[i], slow[i], fast[i - 1], slow[i - 1]].some((x) => x == null)) continue;
        if (fast[i - 1] <= slow[i - 1] && fast[i] > slow[i]) crossUp[i] = fast[i];
        if (fast[i - 1] >= slow[i - 1] && fast[i] < slow[i]) crossDown[i] = fast[i];
      }
      return {
        series: [
          line('fast', `EMA ${len(v.fastLength, 9)}`, '#2962ff', fast),
          line('slow', `EMA ${len(v.slowLength, 21)}`, '#ff6d00', slow),
          S('crossUp', 'Cross Up', '#26a69a', crossUp, { markers: true, lineVisible: false }),
          S('crossDown', 'Cross Down', '#ef5350', crossDown, { markers: true, lineVisible: false }),
        ],
      };
    },
  }),

  envelope: makeDef({
    label: 'Envelope', short: 'ENV', category: 'Volatility & Bands',
    description: 'Moving average with percent bands above/below',
    inputs: [
      inp.length(20), inp.source(),
      inp.num('percent', 'Percent', 10, { min: 0, max: 100, step: 0.1 }),
      inp.bool('exponential', 'Exponential', false),
    ],
    compute: (candles, v) => {
      const src = sourceSeries(candles, v.source);
      const basis = v.exponential ? ema(src, len(v.length, 20)) : sma(src, len(v.length, 20));
      const f = N(v.percent, 10) / 100;
      return {
        series: [
          line('basis', 'Basis', '#2962ff', basis),
          line('upper', 'Upper', '#ef5350', map1(basis, (x) => x * (1 + f))),
          line('lower', 'Lower', '#26a69a', map1(basis, (x) => x * (1 - f))),
        ],
      };
    },
  }),

  keltner: makeDef({
    label: 'Keltner Channels', short: 'KC', category: 'Volatility & Bands',
    description: 'EMA basis +/- multiplier * ATR',
    inputs: [
      inp.length(20), inp.source(),
      inp.num('multiplier', 'Multiplier', 2, { min: 0, max: 100, step: 0.1 }),
      inp.num('atrLength', 'ATR Length', 10, { min: 1, max: 1000 }),
      inp.bool('useEma', 'Use Exponential MA', true),
    ],
    compute: (candles, v) => {
      const src = sourceSeries(candles, v.source);
      const basis = v.useEma ? ema(src, len(v.length, 20)) : sma(src, len(v.length, 20));
      const a = atr(candles, len(v.atrLength, 10));
      const m = N(v.multiplier, 2);
      return {
        series: [
          line('basis', 'Basis', '#2962ff', basis),
          line('upper', 'Upper', '#ef5350', map2(basis, a, (b, x) => b + m * x)),
          line('lower', 'Lower', '#26a69a', map2(basis, a, (b, x) => b - m * x)),
        ],
      };
    },
  }),

  linregChannel: makeDef({
    label: 'Linear Regression', short: 'LinReg', category: 'Volatility & Bands',
    description: 'Linear regression channel: endpoint +/- deviation * residual stdev',
    inputs: [
      inp.length(100), inp.source(),
      inp.num('upperDeviation', 'Upper Deviation', 2, { min: 0, max: 100, step: 0.1 }),
      inp.num('lowerDeviation', 'Lower Deviation', 2, { min: 0, max: 100, step: 0.1 }),
    ],
    compute: (candles, v) => {
      const src = sourceSeries(candles, v.source);
      const p = Math.max(2, len(v.length, 100));
      const basis = linreg(src, p, 0);
      // Residual stdev around the fitted line, per window.
      const dev = new Array(candles.length).fill(null);
      const sx = (p * (p - 1)) / 2;
      const sxx = ((p - 1) * p * (2 * p - 1)) / 6;
      const denom = p * sxx - sx * sx;
      for (let i = p - 1; i < candles.length; i += 1) {
        let sy = 0; let sxy = 0; let ok = true;
        for (let j = 0; j < p; j += 1) {
          const y = src[i - p + 1 + j];
          if (y == null || !Number.isFinite(y)) { ok = false; break; }
          sy += y; sxy += j * y;
        }
        if (!ok) continue;
        const slope = (p * sxy - sx * sy) / denom;
        const intercept = (sy - slope * sx) / p;
        let sq = 0;
        for (let j = 0; j < p; j += 1) sq += (src[i - p + 1 + j] - (intercept + slope * j)) ** 2;
        dev[i] = Math.sqrt(sq / p);
      }
      const up = N(v.upperDeviation, 2);
      const dn = N(v.lowerDeviation, 2);
      return {
        series: [
          line('basis', 'Linear Regression', '#2962ff', basis),
          line('upper', 'Upper', '#ef5350', map2(basis, dev, (b, d) => b + up * d)),
          line('lower', 'Lower', '#26a69a', map2(basis, dev, (b, d) => b - dn * d)),
        ],
      };
    },
  }),

  maRibbon: makeDef({
    label: 'Moving Average Ribbon', short: 'MA Ribbon', category: 'Moving Average',
    description: 'Eight moving averages from first length, stepping up (TV default EMA 20-55)',
    inputs: [
      inp.select('maType', 'MA Type', 'EMA', ['EMA', 'SMA']),
      inp.num('firstLength', 'First Length', 20, { min: 1, max: 1000 }),
      inp.num('step', 'Step', 5, { min: 1, max: 100 }),
      inp.source(),
    ],
    compute: (candles, v) => {
      const src = sourceSeries(candles, v.source);
      const fn = v.maType === 'SMA' ? sma : ema;
      const first = len(v.firstLength, 20);
      const step = len(v.step, 5);
      return {
        series: RIBBON_COLORS.map((color, i) => {
          const p = first + i * step;
          return line(`ma${i + 1}`, `${v.maType === 'SMA' ? 'SMA' : 'EMA'} ${p}`, color, fn(src, p), { width: 1 });
        }),
      };
    },
  }),

  alligator: makeDef({
    label: 'Williams Alligator', short: 'Alligator', category: 'Trend',
    description: 'SMMA of hl2: jaw 13 (+8), teeth 8 (+5), lips 5 (+3)',
    inputs: [
      inp.num('jawLength', 'Jaw Length', 13, { min: 1, max: 1000 }),
      inp.num('jawOffset', 'Jaw Offset', 8, { min: -500, max: 500 }),
      inp.num('teethLength', 'Teeth Length', 8, { min: 1, max: 1000 }),
      inp.num('teethOffset', 'Teeth Offset', 5, { min: -500, max: 500 }),
      inp.num('lipsLength', 'Lips Length', 5, { min: 1, max: 1000 }),
      inp.num('lipsOffset', 'Lips Offset', 3, { min: -500, max: 500 }),
    ],
    compute: (candles, v) => {
      const hl2 = sourceSeries(candles, 'hl2');
      return {
        series: [
          line('jaw', 'Jaw', '#2962ff', offsetSeries(rma(hl2, len(v.jawLength, 13)), v.jawOffset)),
          line('teeth', 'Teeth', '#ef5350', offsetSeries(rma(hl2, len(v.teethLength, 8)), v.teethOffset)),
          line('lips', 'Lips', '#26a69a', offsetSeries(rma(hl2, len(v.lipsLength, 5)), v.lipsOffset)),
        ],
      };
    },
  }),

  zigzag: makeDef({
    label: 'Zig Zag', short: 'ZigZag', category: 'Pattern Recognition',
    description: 'Pivot line filtered by deviation % and depth (non-null at pivots only)',
    inputs: [
      inp.num('deviation', 'Deviation (%)', 5, { min: 0, max: 100, step: 0.1 }),
      inp.num('depth', 'Depth', 10, { min: 1, max: 500 }),
    ],
    compute: (candles, v) => ({
      series: [line('zigzag', 'Zig Zag', '#ff9800', zigzagSeries(candles, v.deviation, v.depth))],
    }),
  }),

  adrProjection: makeDef({
    label: 'ADR Projection', short: 'ADR Proj', category: 'Support & Resistance',
    description: 'Day open +/- average daily range of prior days (UTC days)',
    inputs: [inp.num('adrLength', 'ADR Length', 14, { min: 1, max: 365 })],
    compute: (candles, v) => {
      const p = len(v.adrLength, 14);
      const levels = dailyLevels(candles, ['upper', 'lower', 'open'], (gi, groups) => {
        if (gi < p) return null;
        const prior = groups.slice(gi - p, gi);
        const adr = prior.reduce((a, g) => a + (g.high - g.low), 0) / p;
        const open = groups[gi].open;
        return { upper: open + adr, lower: open - adr, open };
      });
      return {
        series: [
          line('upper', 'ADR High', '#ef5350', levels.upper, { style: 'dashed' }),
          line('lower', 'ADR Low', '#26a69a', levels.lower, { style: 'dashed' }),
          line('open', 'Day Open', '#787b86', levels.open, { style: 'dotted', width: 1 }),
        ],
      };
    },
  }),

  pivotsStandard: makeDef({
    label: 'Pivot Points Standard', short: 'Pivots', category: 'Support & Resistance',
    description: 'Previous-day (UTC) pivot, resistance and support levels',
    inputs: [inp.select('type', 'Type', 'Traditional', ['Traditional', 'Fibonacci', 'Camarilla', 'Woodie', 'DM'])],
    compute: (candles, v) => {
      const keys = ['p', 'r1', 'r2', 'r3', 'r4', 'r5', 's1', 's2', 's3', 's4', 's5'];
      const levels = dailyLevels(candles, keys, (gi, groups) => (
        gi === 0 ? null : pivotLevels(groups[gi - 1], v.type)
      ));
      const meta = {
        p: ['Pivot', '#ff9800', 'solid'], r1: ['R1', '#ef5350', 'dashed'], r2: ['R2', '#ef5350', 'dashed'],
        r3: ['R3', '#ef5350', 'dashed'], r4: ['R4', '#ef5350', 'dotted'], r5: ['R5', '#ef5350', 'dotted'],
        s1: ['S1', '#26a69a', 'dashed'], s2: ['S2', '#26a69a', 'dashed'],
        s3: ['S3', '#26a69a', 'dashed'], s4: ['S4', '#26a69a', 'dotted'], s5: ['S5', '#26a69a', 'dotted'],
      };
      return {
        series: keys.map((k) => line(k, meta[k][0], meta[k][1], levels[k], { style: meta[k][2], width: 1 })),
      };
    },
  }),

  pivotsHL: makeDef({
    label: 'Pivot Points High Low', short: 'Pivots HL', category: 'Support & Resistance',
    description: 'Previous-day (UTC) high and low lines',
    inputs: [],
    compute: (candles) => {
      const levels = dailyLevels(candles, ['high', 'low'], (gi, groups) => (
        gi === 0 ? null : { high: groups[gi - 1].high, low: groups[gi - 1].low }
      ));
      return {
        series: [
          line('high', 'Prev Day High', '#ef5350', levels.high, { style: 'dashed', width: 1 }),
          line('low', 'Prev Day Low', '#26a69a', levels.low, { style: 'dashed', width: 1 }),
        ],
      };
    },
  }),

  volatilityStop: makeDef({
    label: 'Volatility Stop', short: 'VStop', category: 'Trend',
    description: 'ATR trailing stop (Chandelier): ratchets with trend, flips on close through',
    inputs: [
      inp.length(20),
      inp.num('multiplier', 'Multiplier', 2, { min: 0, max: 100, step: 0.1 }),
    ],
    compute: (candles, v) => {
      const p = len(v.length, 20);
      const m = N(v.multiplier, 2);
      const a = atr(candles, p);
      const hh = highest(candles.map((c) => c.high), p);
      const ll = lowest(candles.map((c) => c.low), p);
      const stop = new Array(candles.length).fill(null);
      const trend = new Array(candles.length).fill(null);
      let dir = 0; let cur = null;
      for (let i = 0; i < candles.length; i += 1) {
        if (a[i] == null || hh[i] == null || ll[i] == null) continue;
        if (dir === 0) {
          dir = candles[i].close >= (hh[i] + ll[i]) / 2 ? 1 : -1;
          cur = dir > 0 ? hh[i] - m * a[i] : ll[i] + m * a[i];
        } else if (dir > 0) {
          cur = Math.max(cur, hh[i] - m * a[i]);
          if (candles[i].close < cur) { dir = -1; cur = ll[i] + m * a[i]; }
        } else {
          cur = Math.min(cur, ll[i] + m * a[i]);
          if (candles[i].close > cur) { dir = 1; cur = hh[i] - m * a[i]; }
        }
        stop[i] = cur;
        trend[i] = dir;
      }
      return {
        series: [
          line('stop', 'Volatility Stop', '#ff9800', stop),
          S('trend', 'Trend', '#787b86', trend, { kind: 'line', width: 1, hidden: true }),
        ],
      };
    },
  }),
};
