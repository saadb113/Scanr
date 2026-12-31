// Chart indicator family F: patterns, sessions, comparison and
// data-dependent feasible subsets (TradingView/Altrady-style semantics).
//
// Contract: INDICATORS_PAT = { id: def }
//   def = { label, short, category, description, pane, inputs, compute }
//   compute(candles, inputs, ctx) -> { series, guides, range }
//   series come from indicatorCore's S(key, label, color, data, extra);
//   `guides` is an array of numbers; `range` is {minValue, maxValue} or
//   null (auto-scale). Every series is aligned to candles
//   ({time, open, high, low, close, volume}, time in unix seconds; unix
//   milliseconds are also accepted for session maths). Warmup / undefined
//   values are null, never NaN. Histogram markers are +1/-1 (unless a
//   definition says otherwise) with per-point `colors` aligned to data.
//
// Honesty notes (also in each description):
// - Pattern recognition is a heuristic approximation: pivot geometry plus
//   a neckline/range break, not a vendor's proprietary pattern engine.
//   Harmonic markers sit on the D pivot and are only confirmed
//   `pivotLength` bars later (they repaint by that lag).
// - Sessions are fixed UTC-hour windows from the inputs; there is no
//   exchange/DST calendar in compute().
// - confluenceScorer is an original RSI/MACD/EMA/ADX alignment score, NOT
//   Altrady's proprietary scorer. cryptoBaseScanner scores only the
//   loaded symbol (no cross-symbol scan is possible in compute()).
// - liquidationsProxy has NO liquidation feed: it only flags long-wick +
//   volume-spike bars that often accompany liquidation cascades.
// - mtfStructure aggregates loaded candles into index blocks (x4/x16);
//   block boundaries are not exchange higher-timeframe boundaries.
// - smtDivergence and the comparison* indicators need ctx.compareCandles
//   (candles for inputs.compareSymbol, aligned by time). Without compare
//   data they return all-null series rather than inventing values.

import {
  N, clamp, sma, ema, rma, highest, lowest, atr, rsi, correlation, inp, S,
} from './indicatorCore.js';

const BLUE = '#2962FF';
const ORANGE = '#FF6D00';
const PURPLE = '#9C27B0';
const TEAL = '#089981';
const RED = '#F23645';
const GRAY = '#787B86';
const YELLOW = '#F7B924';

const iv = (inputs, key, def) => (inputs && inputs[key] != null ? inputs[key] : def);
const num = (inputs, key, def) => N(iv(inputs, key, def), def);
const len = (inputs, key, def) => Math.max(1, Math.round(num(inputs, key, def)));
const bool = (inputs, key, def) => (inputs && inputs[key] != null ? !!inputs[key] : def);
const nulls = (candles) => new Array((candles || []).length).fill(null);
const closes = (candles) => candles.map((c) => c.close);
const vols = (candles) => candles.map((c) => Math.max(0, N(c && c.volume)));

const signColors = (data) => data.map((v) => (v == null ? null : (v >= 0 ? TEAL : RED)));
const marker = (key, label, data) => S(key, label, TEAL, data, { kind: 'hist', width: 2, style: 'solid', colors: signColors(data) });
const line = (key, label, color, data, extra = {}) => S(key, label, color, data, { kind: 'line', width: 2, style: 'solid', ...extra });

// Strict pivot highs/lows: extreme versus `p` bars on each side.
function rawPivots(candles, p) {
  const highs = [];
  const lows = [];
  for (let i = p; i + p < candles.length; i += 1) {
    let isHigh = true;
    let isLow = true;
    for (let j = i - p; j <= i + p; j += 1) {
      if (j === i) continue;
      if (candles[j].high >= candles[i].high) isHigh = false;
      if (candles[j].low <= candles[i].low) isLow = false;
    }
    if (isHigh) highs.push({ i, price: candles[i].high, type: 'H' });
    if (isLow) lows.push({ i, price: candles[i].low, type: 'L' });
  }
  return { highs, lows };
}

// Alternating pivot sequence (consecutive same-type pivots keep the extreme).
function pivots(candles, p) {
  const { highs, lows } = rawPivots(candles, p);
  const all = [...highs, ...lows].sort((a, b) => a.i - b.i);
  const out = [];
  for (const piv of all) {
    const last = out[out.length - 1];
    if (last && last.type === piv.type) {
      const moreExtreme = piv.type === 'H' ? piv.price > last.price : piv.price < last.price;
      if (moreExtreme) out[out.length - 1] = piv;
    } else {
      out.push(piv);
    }
  }
  return out;
}

const windowHigh = (candles, a, b) => Math.max(...candles.slice(a, b + 1).map((c) => c.high));
const windowLow = (candles, a, b) => Math.min(...candles.slice(a, b + 1).map((c) => c.low));

// Least-squares slope (per bar) of values[a..b].
function slope(values, a, b) {
  const n = b - a + 1;
  if (n < 2) return 0;
  const mx = (n - 1) / 2;
  let my = 0;
  for (let j = 0; j < n; j += 1) my += values[a + j];
  my /= n;
  let numS = 0;
  let denS = 0;
  for (let j = 0; j < n; j += 1) {
    numS += (j - mx) * (values[a + j] - my);
    denS += (j - mx) ** 2;
  }
  return denS === 0 ? 0 : numS / denS;
}

// ── Sessions (fixed UTC-hour windows) ────────────────────────────────────
const DAY_MS = 86400000;
function candleMs(c) {
  const t = N(c && c.time);
  // Chart times are unix seconds; accept milliseconds too.
  return Math.abs(t) > 1e11 ? t : t * 1000;
}
const normHour = (h) => ((h % 24) + 24) % 24;
// { inside, key } for a UTC window [startHour, endHour); end <= start wraps
// past midnight, start === end means the full UTC day. `key` identifies the
// session instance (its UTC start day) so state can reset per session.
function sessionInfo(candle, startHour, endHour) {
  const ms = candleMs(candle);
  const d = new Date(ms);
  const hour = d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600;
  const day = Math.floor(ms / DAY_MS);
  const start = normHour(startHour);
  const end = normHour(endHour);
  if (start === end) return { inside: true, key: day };
  if (start < end) return { inside: hour >= start && hour < end, key: day };
  const inside = hour >= start || hour < end;
  return { inside, key: hour >= start ? day : day - 1 };
}
const hourInp = (key, label, def) => inp.num(key, label, def, { min: 0, max: 24, step: 1 });

// ── Compare-symbol context ───────────────────────────────────────────────
const compareSymbolInp = () => ({
  key: 'compareSymbol', label: 'Compare Symbol', type: 'text', def: 'BTCUSDT',
});
// Compare closes aligned to candles by exact time; null where the compare
// symbol has no bar (or no ctx was supplied at all).
function compareCloses(candles, ctx) {
  const out = nulls(candles);
  const compare = ctx && Array.isArray(ctx.compareCandles) ? ctx.compareCandles : null;
  if (!compare || compare.length === 0) return out;
  const byTime = new Map();
  for (const c of compare) {
    if (c && c.close != null && Number.isFinite(Number(c.close))) byTime.set(c.time, Number(c.close));
  }
  candles.forEach((c, i) => {
    if (byTime.has(c.time)) out[i] = byTime.get(c.time);
  });
  return out;
}
const simpleReturns = (values) => values.map((v, i) => (
  i === 0 || v == null || values[i - 1] == null || values[i - 1] === 0
    ? null : v / values[i - 1] - 1
));

// ── Pattern helpers ──────────────────────────────────────────────────────
function continuationMarkers(candles, inputs) {
  const length = len(inputs, 'length', 30);
  const impulseLen = len(inputs, 'impulseLength', 10);
  const consolLen = len(inputs, 'consolidationLength', 10);
  const data = nulls(candles);
  const highArr = candles.map((c) => c.high);
  const lowArr = candles.map((c) => c.low);
  for (let i = 1; i < candles.length; i += 1) {
    const close = candles[i].close;
    // Flag: strong impulse, tight consolidation retracing < half of it,
    // then a close out of the consolidation in the impulse direction.
    const consolStart = i - consolLen;
    const impulseEnd = consolStart - 1;
    const impulseStart = impulseEnd - impulseLen;
    if (impulseStart >= 0) {
      const impulse = candles[impulseEnd].close - candles[impulseStart].close;
      const cHi = windowHigh(candles, consolStart, i - 1);
      const cLo = windowLow(candles, consolStart, i - 1);
      const consolCloses = closes(candles.slice(consolStart, i));
      if (impulse > 0 && cHi - cLo <= 0.6 * impulse
        && Math.min(...consolCloses) >= candles[impulseStart].close + 0.5 * impulse
        && close > cHi) {
        data[i] = 1;
        continue;
      }
      if (impulse < 0 && cHi - cLo <= -0.6 * impulse
        && Math.max(...consolCloses) <= candles[impulseStart].close + 0.5 * impulse
        && close < cLo) {
        data[i] = -1;
        continue;
      }
    }
    // Triangle: contracting range with converging (or one flat) boundary
    // slopes over `length` bars, then a close beyond the recent boundary.
    if (i >= length) {
      const a = i - length;
      const b = i - 1;
      const third = Math.max(1, Math.floor(length / 3));
      const firstRange = windowHigh(candles, a, a + third - 1) - windowLow(candles, a, a + third - 1);
      const lastRange = windowHigh(candles, b - third + 1, b) - windowLow(candles, b - third + 1, b);
      if (firstRange > 0 && lastRange < 0.75 * firstRange) {
        const sHi = slope(highArr, a, b);
        const sLo = slope(lowArr, a, b);
        const flatTol = 0.0002 * Math.abs(close || 1);
        const recentHi = windowHigh(candles, Math.max(a, i - consolLen), b);
        const recentLo = windowLow(candles, Math.max(a, i - consolLen), b);
        const bullShape = (sHi < 0 && sLo > 0) || (Math.abs(sHi) <= flatTol && sLo > 0);
        const bearShape = (sHi < 0 && sLo > 0) || (sHi < 0 && Math.abs(sLo) <= flatTol);
        if (bullShape && close > recentHi) data[i] = 1;
        else if (bearShape && close < recentLo) data[i] = -1;
      }
    }
  }
  return data;
}

function reversalMarkers(candles, inputs) {
  const p = len(inputs, 'pivotLength', 5);
  const tolPct = Math.max(0, num(inputs, 'tolerancePct', 1.5));
  const confirmBars = len(inputs, 'confirmationBars', 60);
  const data = nulls(candles);
  const piv = pivots(candles, p);
  const patterns = []; // {start, expiry, neckline, cancel, dir}
  const tolOf = (price) => (Math.abs(price) * tolPct) / 100;
  for (let k = 0; k + 2 < piv.length; k += 1) {
    const [a, b, c] = [piv[k], piv[k + 1], piv[k + 2]];
    if (a.type === 'H' && b.type === 'L' && c.type === 'H') {
      const tol = tolOf((a.price + c.price) / 2);
      if (Math.abs(a.price - c.price) <= tol && Math.min(a.price, c.price) - b.price > 2 * tol) {
        patterns.push({
          start: c.i + p, expiry: c.i + confirmBars, neckline: b.price, cancel: Math.max(a.price, c.price), dir: -1,
        });
      }
    }
    if (a.type === 'L' && b.type === 'H' && c.type === 'L') {
      const tol = tolOf((a.price + c.price) / 2);
      if (Math.abs(a.price - c.price) <= tol && b.price - Math.max(a.price, c.price) > 2 * tol) {
        patterns.push({
          start: c.i + p, expiry: c.i + confirmBars, neckline: b.price, cancel: Math.min(a.price, c.price), dir: 1,
        });
      }
    }
  }
  for (let k = 0; k + 4 < piv.length; k += 1) {
    const s = piv.slice(k, k + 5);
    if (s.map((x) => x.type).join('') === 'HLHLH') {
      const tol = tolOf(s[2].price);
      if (s[2].price > Math.max(s[0].price, s[4].price) + tol
        && Math.abs(s[0].price - s[4].price) <= 2 * tol) {
        patterns.push({
          start: s[4].i + p, expiry: s[4].i + confirmBars,
          neckline: (s[1].price + s[3].price) / 2, cancel: s[2].price, dir: -1,
        });
      }
    }
    if (s.map((x) => x.type).join('') === 'LHLHL') {
      const tol = tolOf(s[2].price);
      if (s[2].price < Math.min(s[0].price, s[4].price) - tol
        && Math.abs(s[0].price - s[4].price) <= 2 * tol) {
        patterns.push({
          start: s[4].i + p, expiry: s[4].i + confirmBars,
          neckline: (s[1].price + s[3].price) / 2, cancel: s[2].price, dir: 1,
        });
      }
    }
  }
  for (const pat of patterns) {
    const end = Math.min(candles.length - 1, pat.expiry);
    for (let j = pat.start; j <= end; j += 1) {
      const close = candles[j].close;
      if (pat.dir === -1) {
        if (close > pat.cancel) break;
        if (close < pat.neckline) { data[j] = -1; break; }
      } else {
        if (close < pat.cancel) break;
        if (close > pat.neckline) { data[j] = 1; break; }
      }
    }
  }
  return data;
}

// Harmonic ratio windows [AB/XA, BC/AB, CD/BC, AD/XA] per pattern.
const HARMONICS = [
  [[0.618, 0.618], [0.382, 0.886], [1.272, 1.618], [0.786, 0.786]], // Gartley
  [[0.382, 0.5], [0.382, 0.886], [1.618, 2.618], [0.886, 0.886]], // Bat
  [[0.786, 0.786], [0.382, 0.886], [1.618, 2.618], [1.27, 1.618]], // Butterfly
  [[0.382, 0.618], [0.382, 0.886], [2.24, 3.618], [1.618, 1.618]], // Crab
];
function harmonicMarkers(candles, inputs) {
  const p = len(inputs, 'pivotLength', 5);
  const tol = Math.max(0, num(inputs, 'ratioTolerance', 0.08));
  const data = nulls(candles);
  const piv = pivots(candles, p);
  for (let k = 0; k + 4 < piv.length; k += 1) {
    const [x, a, b, c, d] = piv.slice(k, k + 5);
    const xa = Math.abs(a.price - x.price);
    const ab = Math.abs(b.price - a.price);
    const bc = Math.abs(c.price - b.price);
    const cd = Math.abs(d.price - c.price);
    const ad = Math.abs(d.price - a.price);
    if (!(xa > 0 && ab > 0 && bc > 0)) continue;
    const ratios = [ab / xa, bc / ab, cd / bc, ad / xa];
    const match = HARMONICS.some((win) => win.every(
      ([lo, hi], idx) => ratios[idx] >= lo - tol && ratios[idx] <= hi + tol,
    ));
    // Bullish completion: D is a low (X low -> A high ... -> D low).
    if (match) data[d.i] = d.type === 'L' ? 1 : -1;
  }
  return data;
}

// Wilder ADX parts: { adx, plusDI, minusDI } aligned series.
function adxParts(candles, length) {
  const n = candles.length;
  const tr = new Array(n).fill(null);
  const plusDM = new Array(n).fill(null);
  const minusDM = new Array(n).fill(null);
  for (let i = 1; i < n; i += 1) {
    const c = candles[i];
    const prev = candles[i - 1];
    tr[i] = Math.max(c.high - c.low, Math.abs(c.high - prev.close), Math.abs(c.low - prev.close));
    const up = c.high - prev.high;
    const down = prev.low - c.low;
    plusDM[i] = up > down && up > 0 ? up : 0;
    minusDM[i] = down > up && down > 0 ? down : 0;
  }
  const trS = rma(tr.slice(1), length);
  const plusS = rma(plusDM.slice(1), length);
  const minusS = rma(minusDM.slice(1), length);
  const plusDI = new Array(n).fill(null);
  const minusDI = new Array(n).fill(null);
  const dx = new Array(n).fill(null);
  for (let i = 0; i < trS.length; i += 1) {
    if (trS[i] == null || plusS[i] == null || minusS[i] == null) continue;
    plusDI[i + 1] = trS[i] === 0 ? 0 : (100 * plusS[i]) / trS[i];
    minusDI[i + 1] = trS[i] === 0 ? 0 : (100 * minusS[i]) / trS[i];
    const sum = plusDI[i + 1] + minusDI[i + 1];
    dx[i + 1] = sum === 0 ? 0 : (100 * Math.abs(plusDI[i + 1] - minusDI[i + 1])) / sum;
  }
  const adxSmooth = rma(dx.filter((v) => v != null), length);
  const adx = new Array(n).fill(null);
  let seen = 0;
  for (let i = 0; i < n; i += 1) {
    if (dx[i] == null) continue;
    if (adxSmooth[seen] != null) adx[i] = adxSmooth[seen];
    seen += 1;
  }
  return { adx, plusDI, minusDI };
}

export const INDICATORS_PAT = {
  continuationPatterns: {
    label: 'Continuation Patterns', short: 'Continuation', category: 'Pattern Recognition',
    description: 'Approximation: +1/-1 breakout markers for bull/bear flags (impulse, tight consolidation, break) and converging triangles (contracting range, boundary break)',
    pane: true,
    inputs: [
      inp.length(30, 'Triangle Length'),
      inp.num('impulseLength', 'Impulse Length', 10, { min: 1, max: 500 }),
      inp.num('consolidationLength', 'Consolidation Length', 10, { min: 1, max: 500 }),
    ],
    compute(candles, inputs) {
      return {
        series: [marker('continuation', 'Continuation Breakout', continuationMarkers(candles, inputs))],
        guides: [0], range: { minValue: -1, maxValue: 1 },
      };
    },
  },

  reversalPatterns: {
    label: 'Reversal Patterns', short: 'Reversal', category: 'Pattern Recognition',
    description: 'Approximation: +1/-1 markers when price breaks the neckline of a double top/bottom or head-and-shoulders (incl. inverse) built from pivots; marker is on the confirmation bar',
    pane: true,
    inputs: [
      inp.num('pivotLength', 'Pivot Length', 5, { min: 1, max: 100 }),
      inp.num('tolerancePct', 'Tolerance %', 1.5, { min: 0, max: 20, step: 0.1 }),
      inp.num('confirmationBars', 'Confirmation Bars', 60, { min: 1, max: 1000 }),
    ],
    compute(candles, inputs) {
      return {
        series: [marker('reversal', 'Reversal Confirmation', reversalMarkers(candles, inputs))],
        guides: [0], range: { minValue: -1, maxValue: 1 },
      };
    },
  },

  harmonicPatterns: {
    label: 'Harmonic Patterns', short: 'Harmonic', category: 'Pattern Recognition',
    description: 'Approximation: XABCD pivot sequences matching Gartley/Bat/Butterfly/Crab Fibonacci ratio windows; +1 bullish / -1 bearish marker on the D pivot (confirmed pivotLength bars later, so it repaints by that lag)',
    pane: true,
    inputs: [
      inp.num('pivotLength', 'Pivot Length', 5, { min: 1, max: 100 }),
      inp.num('ratioTolerance', 'Ratio Tolerance', 0.08, { min: 0, max: 0.5, step: 0.01 }),
    ],
    compute(candles, inputs) {
      return {
        series: [marker('harmonic', 'Harmonic Completion', harmonicMarkers(candles, inputs))],
        guides: [0], range: { minValue: -1, maxValue: 1 },
      };
    },
  },

  ictSessions: {
    label: 'ICT Sessions', short: 'ICT Sessions', category: 'Sessions',
    description: 'Running high/low of the current Asia, London and New York sessions (fixed UTC-hour windows, end exclusive, wrap past midnight allowed; approximation with no DST/exchange calendar)',
    pane: false,
    inputs: [
      hourInp('asiaStartHour', 'Asia Start (UTC)', 0), hourInp('asiaEndHour', 'Asia End (UTC)', 8),
      hourInp('londonStartHour', 'London Start (UTC)', 8), hourInp('londonEndHour', 'London End (UTC)', 16),
      hourInp('nyStartHour', 'New York Start (UTC)', 13), hourInp('nyEndHour', 'New York End (UTC)', 21),
    ],
    compute(candles, inputs) {
      const defs = [
        ['asia', 'Asia', BLUE, num(inputs, 'asiaStartHour', 0), num(inputs, 'asiaEndHour', 8)],
        ['london', 'London', ORANGE, num(inputs, 'londonStartHour', 8), num(inputs, 'londonEndHour', 16)],
        ['ny', 'New York', PURPLE, num(inputs, 'nyStartHour', 13), num(inputs, 'nyEndHour', 21)],
      ];
      const series = [];
      for (const [key, label, color, start, end] of defs) {
        const hi = nulls(candles);
        const lo = nulls(candles);
        let state = null;
        candles.forEach((c, i) => {
          const info = sessionInfo(c, start, end);
          if (!info.inside) return;
          if (!state || state.key !== info.key) state = { key: info.key, hi: c.high, lo: c.low };
          else { state.hi = Math.max(state.hi, c.high); state.lo = Math.min(state.lo, c.low); }
          hi[i] = state.hi;
          lo[i] = state.lo;
        });
        series.push(line(`${key}High`, `${label} High`, color, hi));
        series.push(line(`${key}Low`, `${label} Low`, color, lo, { style: 'dashed' }));
      }
      return { series, guides: [], range: null };
    },
  },

  sessionLevels: {
    label: 'Session Levels', short: 'Session Levels', category: 'Sessions',
    description: 'Previous completed session high/low/mid (fixed UTC-hour window), held until the next session completes; null until one full session is in the loaded candles (approximation: a session cut off by the start of loaded history still counts)',
    pane: false,
    inputs: [hourInp('startHour', 'Session Start (UTC)', 8), hourInp('endHour', 'Session End (UTC)', 16)],
    compute(candles, inputs) {
      const start = num(inputs, 'startHour', 8);
      const end = num(inputs, 'endHour', 16);
      const hi = nulls(candles);
      const lo = nulls(candles);
      const mid = nulls(candles);
      let cur = null;
      let prev = null;
      candles.forEach((c, i) => {
        const info = sessionInfo(c, start, end);
        if (info.inside) {
          if (cur && cur.key !== info.key) { prev = cur; cur = null; }
          if (!cur) cur = { key: info.key, hi: c.high, lo: c.low };
          else { cur.hi = Math.max(cur.hi, c.high); cur.lo = Math.min(cur.lo, c.low); }
        } else if (cur) {
          prev = cur;
          cur = null;
        }
        if (prev) { hi[i] = prev.hi; lo[i] = prev.lo; mid[i] = (prev.hi + prev.lo) / 2; }
      });
      return {
        series: [
          line('prevHigh', 'Prev Session High', TEAL, hi),
          line('prevLow', 'Prev Session Low', RED, lo),
          line('prevMid', 'Prev Session Mid', GRAY, mid, { style: 'dashed' }),
        ],
        guides: [], range: null,
      };
    },
  },

  sessionProfile: {
    label: 'Session Profile', short: 'Session POC', category: 'Sessions',
    description: 'Approximation: point of control of the current session so far — volume-weighted typical price in geometric bins (binSizePct wide), POC is the heaviest bin centre; zero-volume bars weigh 1. Fixed UTC-hour window',
    pane: false,
    inputs: [
      hourInp('startHour', 'Session Start (UTC)', 0), hourInp('endHour', 'Session End (UTC)', 24),
      inp.num('binSizePct', 'Bin Size %', 0.25, { min: 0.01, max: 10, step: 0.01 }),
    ],
    compute(candles, inputs) {
      const start = num(inputs, 'startHour', 0);
      const end = num(inputs, 'endHour', 24);
      const step = Math.log(1 + Math.max(0.0001, num(inputs, 'binSizePct', 0.25)) / 100);
      const poc = nulls(candles);
      let state = null;
      candles.forEach((c, i) => {
        const info = sessionInfo(c, start, end);
        if (!info.inside) return;
        if (!state || state.key !== info.key) {
          state = { key: info.key, bins: new Map(), bestBin: null, bestWeight: -1 };
        }
        const tp = (c.high + c.low + c.close) / 3;
        if (!(tp > 0)) return;
        const bin = Math.floor(Math.log(tp) / step);
        const weight = (state.bins.get(bin) || 0) + (N(c.volume) > 0 ? N(c.volume) : 1);
        state.bins.set(bin, weight);
        if (weight > state.bestWeight) { state.bestWeight = weight; state.bestBin = bin; }
        poc[i] = Math.exp((state.bestBin + 0.5) * step);
      });
      return { series: [line('poc', 'Session POC', YELLOW, poc)], guides: [], range: null };
    },
  },

  sessionStatistics: {
    label: 'Session Statistics', short: 'Session Stats', category: 'Sessions',
    description: 'Current session so far (fixed UTC-hour window): range % = (high-low)/session open, return % = (close-open)/session open; null outside the session',
    pane: true,
    inputs: [hourInp('startHour', 'Session Start (UTC)', 0), hourInp('endHour', 'Session End (UTC)', 8)],
    compute(candles, inputs) {
      const start = num(inputs, 'startHour', 0);
      const end = num(inputs, 'endHour', 8);
      const rangePct = nulls(candles);
      const returnPct = nulls(candles);
      let state = null;
      candles.forEach((c, i) => {
        const info = sessionInfo(c, start, end);
        if (!info.inside) return;
        if (!state || state.key !== info.key) {
          state = { key: info.key, open: c.open, hi: c.high, lo: c.low };
        } else {
          state.hi = Math.max(state.hi, c.high);
          state.lo = Math.min(state.lo, c.low);
        }
        if (state.open !== 0) {
          rangePct[i] = (100 * (state.hi - state.lo)) / state.open;
          returnPct[i] = (100 * (c.close - state.open)) / state.open;
        }
      });
      return {
        series: [
          line('sessionRange', 'Session Range %', PURPLE, rangePct),
          line('sessionReturn', 'Session Return %', BLUE, returnPct),
        ],
        guides: [0], range: null,
      };
    },
  },

  fibTimeZonesInd: {
    label: 'Fibonacci Time Zones', short: 'Fib Time', category: 'Pattern Recognition',
    description: 'Approximation: marker histogram at Fibonacci bar counts (8, 13, 21, 34, 55, 89, 144, 233) after the latest major swing pivot in the loaded candles (extreme versus the prior lookback bars); like the drawing tool it re-anchors — and historical markers move — when a new major swing confirms',
    pane: true,
    inputs: [
      inp.num('pivotLength', 'Pivot Length', 5, { min: 1, max: 100 }),
      inp.num('lookback', 'Major Swing Lookback', 100, { min: 1, max: 5000 }),
      inp.select('anchor', 'Anchor Swing', 'both', ['both', 'high', 'low']),
    ],
    compute(candles, inputs) {
      const p = len(inputs, 'pivotLength', 5);
      const lookback = len(inputs, 'lookback', 100);
      const anchor = iv(inputs, 'anchor', 'both');
      const { highs, lows } = rawPivots(candles, p);
      const major = (piv) => {
        const a = Math.max(0, piv.i - lookback);
        if (a === piv.i) return true;
        return piv.type === 'H'
          ? piv.price >= windowHigh(candles, a, piv.i - 1)
          : piv.price <= windowLow(candles, a, piv.i - 1);
      };
      const anchors = (anchor === 'high' ? highs : anchor === 'low' ? lows : [...highs, ...lows])
        .filter(major).map((x) => x.i).sort((a, b) => a - b);
      const data = nulls(candles);
      const latest = anchors.length ? anchors[anchors.length - 1] : null;
      if (latest != null) {
        for (const count of [8, 13, 21, 34, 55, 89, 144, 233]) {
          if (latest + count < candles.length) data[latest + count] = 1;
        }
      }
      return {
        series: [S('fibTime', 'Fib Time Zone', PURPLE, data, { kind: 'hist', width: 2, style: 'solid' })],
        guides: [], range: { minValue: 0, maxValue: 1 },
      };
    },
  },

  confluenceScorer: {
    label: 'Confluence Scorer', short: 'Confluence', category: 'Trend & Momentum',
    description: 'Approximation (original feasible subset, NOT Altrady proprietary): -100..100 alignment score, four +/-25 components — RSI position, MACD histogram/ATR, EMA fast-slow spread/ATR, and ADX-weighted DI direction',
    pane: true,
    inputs: [
      inp.num('rsiLength', 'RSI Length', 14, { min: 1, max: 500 }),
      inp.num('macdFastLength', 'MACD Fast Length', 12, { min: 1, max: 500 }),
      inp.num('macdSlowLength', 'MACD Slow Length', 26, { min: 1, max: 500 }),
      inp.num('macdSignalLength', 'MACD Signal Length', 9, { min: 1, max: 500 }),
      inp.num('emaFastLength', 'EMA Fast Length', 20, { min: 1, max: 500 }),
      inp.num('emaSlowLength', 'EMA Slow Length', 50, { min: 1, max: 500 }),
      inp.num('adxLength', 'ADX Length', 14, { min: 1, max: 500 }),
    ],
    compute(candles, inputs) {
      const cs = closes(candles);
      const rsiLine = rsi(cs, len(inputs, 'rsiLength', 14));
      const macdFast = ema(cs, len(inputs, 'macdFastLength', 12));
      const macdSlow = ema(cs, len(inputs, 'macdSlowLength', 26));
      const macd = macdFast.map((v, i) => (v == null || macdSlow[i] == null ? null : v - macdSlow[i]));
      const signal = ema(macd, len(inputs, 'macdSignalLength', 9));
      const emaFast = ema(cs, len(inputs, 'emaFastLength', 20));
      const emaSlow = ema(cs, len(inputs, 'emaSlowLength', 50));
      const atrLine = atr(candles, 14);
      const { adx, plusDI, minusDI } = adxParts(candles, len(inputs, 'adxLength', 14));
      const norm = (v, scale) => (scale > 0 ? clamp(v / scale, -1, 1) : (v === 0 ? 0 : Math.sign(v)));
      const data = candles.map((_, i) => {
        if (rsiLine[i] == null || macd[i] == null || signal[i] == null
          || emaFast[i] == null || emaSlow[i] == null || atrLine[i] == null
          || adx[i] == null || plusDI[i] == null || minusDI[i] == null) return null;
        const rsiScore = clamp((rsiLine[i] - 50) / 25, -1, 1) * 25;
        const macdScore = norm(macd[i] - signal[i], atrLine[i]) * 25;
        const emaScore = norm(emaFast[i] - emaSlow[i], atrLine[i]) * 25;
        const diSum = plusDI[i] + minusDI[i];
        const diDir = diSum === 0 ? 0 : (plusDI[i] - minusDI[i]) / diSum;
        const adxScore = diDir * clamp(adx[i] / 50, 0, 1) * 25;
        return clamp(rsiScore + macdScore + emaScore + adxScore, -100, 100);
      });
      return {
        series: [line('confluence', 'Confluence Score', BLUE, data)],
        guides: [-50, 0, 50], range: { minValue: -100, maxValue: 100 },
      };
    },
  },

  cryptoBaseScanner: {
    label: 'Crypto Base Scanner', short: 'Base Scanner', category: 'Pattern Recognition',
    description: 'Approximation (single loaded symbol only, no cross-symbol scan): 0..100 base/range compression score from range width, ATR % and volume dry-up; marker is +/- the prior score when price breaks the base high/low after scoring at/above threshold',
    pane: true,
    inputs: [
      inp.length(30, 'Base Length'),
      inp.num('threshold', 'Score Threshold', 70, { min: 0, max: 100, step: 1 }),
      inp.num('maxRangePct', 'Max Base Range %', 10, { min: 0.1, max: 100, step: 0.1 }),
    ],
    compute(candles, inputs) {
      const length = len(inputs, 'length', 30);
      const threshold = num(inputs, 'threshold', 70);
      const maxRangePct = Math.max(0.1, num(inputs, 'maxRangePct', 10));
      const hh = highest(candles.map((c) => c.high), length);
      const ll = lowest(candles.map((c) => c.low), length);
      const atrLine = atr(candles, 14);
      const volFast = sma(vols(candles), 5);
      const volSlow = sma(vols(candles), length);
      const score = candles.map((c, i) => {
        if (hh[i] == null || ll[i] == null || atrLine[i] == null
          || volFast[i] == null || volSlow[i] == null || !(c.close > 0)) return null;
        const rangePct = (100 * (hh[i] - ll[i])) / c.close;
        const rangeScore = clamp(1 - rangePct / maxRangePct, 0, 1) * 60;
        const atrPct = (100 * atrLine[i]) / c.close;
        const atrScore = clamp(1 - atrPct / (maxRangePct / 2), 0, 1) * 25;
        const volRatio = volSlow[i] === 0 ? 1 : volFast[i] / volSlow[i];
        const volScore = clamp(1.5 - volRatio, 0, 1) * 15;
        return rangeScore + atrScore + volScore;
      });
      const markers = nulls(candles);
      for (let i = 1; i < candles.length; i += 1) {
        if (score[i - 1] == null || score[i - 1] < threshold
          || hh[i - 1] == null || ll[i - 1] == null) continue;
        if (candles[i].close > hh[i - 1]) markers[i] = score[i - 1];
        else if (candles[i].close < ll[i - 1]) markers[i] = -score[i - 1];
      }
      return {
        series: [
          line('baseScore', 'Base Score', ORANGE, score),
          marker('baseBreakout', 'Base Breakout', markers),
        ],
        guides: [0, threshold], range: { minValue: -100, maxValue: 100 },
      };
    },
  },

  liquidationsProxy: {
    label: 'Liquidations (proxy)', short: 'Liq Proxy', category: 'Volume & Order Flow',
    description: 'Proxy only — NO liquidation feed is available: +1 flags a long lower wick with a volume spike (possible long-liquidation flush), -1 a long upper wick with a volume spike (possible short squeeze)',
    pane: true,
    inputs: [
      inp.length(20, 'Volume Average Length'),
      inp.num('volumeMult', 'Volume Spike Multiple', 2, { min: 0, max: 20, step: 0.1 }),
      inp.num('minWickPct', 'Min Wick % of Range', 50, { min: 0, max: 100, step: 1 }),
    ],
    compute(candles, inputs) {
      const length = len(inputs, 'length', 20);
      const volumeMult = Math.max(0, num(inputs, 'volumeMult', 2));
      const minWick = clamp(num(inputs, 'minWickPct', 50), 0, 100) / 100;
      const volAvg = sma(vols(candles), length); // volAvg[i-1] = prior bars only
      const data = candles.map((c, i) => {
        if (i === 0 || volAvg[i - 1] == null || !(volAvg[i - 1] > 0)) return null;
        if (!(N(c.volume) >= volumeMult * volAvg[i - 1])) return null;
        const range = c.high - c.low;
        if (!(range > 0)) return null;
        const lowerWick = Math.min(c.open, c.close) - c.low;
        const upperWick = c.high - Math.max(c.open, c.close);
        if (lowerWick / range >= minWick && lowerWick >= upperWick) return 1;
        if (upperWick / range >= minWick) return -1;
        return null;
      });
      return {
        series: [marker('liquidationsProxy', 'Liquidations (proxy)', data)],
        guides: [0], range: { minValue: -1, maxValue: 1 },
      };
    },
  },

  mtfStructure: {
    label: 'MTF Structure', short: 'MTF Structure', category: 'Price Action',
    description: 'Approximation: higher-timeframe structure from aggregating loaded candles into x4/x16 index blocks (not exchange HTF boundaries, no HTF feed); lines are the last completed block high/low, coloured teal on HH+HL, red on LH+LL, grey otherwise',
    pane: false,
    inputs: [
      inp.num('fastFactor', 'Fast Factor', 4, { min: 2, max: 100 }),
      inp.num('slowFactor', 'Slow Factor', 16, { min: 2, max: 500 }),
    ],
    compute(candles, inputs) {
      const series = [];
      const factors = [
        ['x4', len(inputs, 'fastFactor', 4), BLUE],
        ['x16', len(inputs, 'slowFactor', 16), PURPLE],
      ];
      for (const [key, factor, color] of factors) {
        const hi = nulls(candles);
        const lo = nulls(candles);
        const colors = nulls(candles);
        let prevBlock = null;
        let block = null;
        let biasColor = GRAY;
        candles.forEach((c, i) => {
          if (i % factor === 0) block = { hi: c.high, lo: c.low };
          else {
            block.hi = Math.max(block.hi, c.high);
            block.lo = Math.min(block.lo, c.low);
          }
          if (i % factor === factor - 1) {
            if (prevBlock) {
              if (block.hi > prevBlock.hi && block.lo > prevBlock.lo) biasColor = TEAL;
              else if (block.hi < prevBlock.hi && block.lo < prevBlock.lo) biasColor = RED;
              else biasColor = GRAY;
            }
            prevBlock = block;
          }
          if (prevBlock) {
            hi[i] = prevBlock.hi;
            lo[i] = prevBlock.lo;
            colors[i] = biasColor;
          }
        });
        series.push(line(`${key}High`, `${key} Block High`, color, hi, { colors }));
        series.push(line(`${key}Low`, `${key} Block Low`, color, lo, { style: 'dashed', colors }));
      }
      return { series, guides: [], range: null };
    },
  },

  smtDivergence: {
    label: 'SMT Divergence', short: 'SMT', category: 'Price Action',
    description: 'Approximation: -1 when this symbol makes a higher pivot high but the compare symbol makes a lower high at the same bars (bearish SMT), +1 for the mirror at pivot lows; markers sit on the pivot (confirmed pivotLength bars later). Needs compare data in ctx — all null without it',
    pane: true,
    inputs: [
      compareSymbolInp(),
      inp.num('pivotLength', 'Pivot Length', 5, { min: 1, max: 100 }),
    ],
    compute(candles, inputs, ctx) {
      const p = len(inputs, 'pivotLength', 5);
      const data = nulls(candles);
      const compare = ctx && Array.isArray(ctx.compareCandles) ? ctx.compareCandles : null;
      if (compare && compare.length > 0) {
        const byTime = new Map(compare.map((c) => [c.time, c]));
        const { highs, lows } = rawPivots(candles, p);
        for (let k = 1; k < highs.length; k += 1) {
          const prev = highs[k - 1];
          const cur = highs[k];
          const prevCmp = byTime.get(candles[prev.i].time);
          const curCmp = byTime.get(candles[cur.i].time);
          if (!prevCmp || !curCmp) continue;
          if (cur.price > prev.price && curCmp.high < prevCmp.high) data[cur.i] = -1;
        }
        for (let k = 1; k < lows.length; k += 1) {
          const prev = lows[k - 1];
          const cur = lows[k];
          const prevCmp = byTime.get(candles[prev.i].time);
          const curCmp = byTime.get(candles[cur.i].time);
          if (!prevCmp || !curCmp) continue;
          if (cur.price < prev.price && curCmp.low > prevCmp.low) data[cur.i] = 1;
        }
      }
      return {
        series: [marker('smt', 'SMT Divergence', data)],
        guides: [0], range: { minValue: -1, maxValue: 1 },
      };
    },
  },

  wyckoff: {
    label: 'Wyckoff', short: 'Wyckoff', category: 'Pattern Recognition',
    description: 'Approximation: +1 spring (poke below the prior range low, close back inside) / -1 upthrust markers, plus a phase line (-1 markdown, -0.5 accumulation, 0 neutral, 0.5 distribution, 1 markup) from EMA trend and range position — not a full Wyckoff schematic',
    pane: true,
    inputs: [
      inp.length(30, 'Range Length'),
      inp.num('volumeMult', 'Volume Multiple', 1.5, { min: 0, max: 20, step: 0.1 }),
      inp.num('emaFastLength', 'EMA Fast Length', 20, { min: 1, max: 500 }),
      inp.num('emaSlowLength', 'EMA Slow Length', 50, { min: 1, max: 500 }),
    ],
    compute(candles, inputs) {
      const length = len(inputs, 'length', 30);
      const volumeMult = Math.max(0, num(inputs, 'volumeMult', 1.5));
      const hh = highest(candles.map((c) => c.high), length);
      const ll = lowest(candles.map((c) => c.low), length);
      const volAvg = sma(vols(candles), length);
      const markers = nulls(candles);
      for (let i = 1; i < candles.length; i += 1) {
        if (hh[i - 1] == null || ll[i - 1] == null) continue;
        const c = candles[i];
        const range = c.high - c.low;
        if (!(range > 0)) continue;
        // Volume confirmation is waived when the feed carries no volume.
        const volOk = !(volAvg[i - 1] > 0) || N(c.volume) >= volumeMult * volAvg[i - 1];
        if (!volOk) continue;
        const lowerWick = Math.min(c.open, c.close) - c.low;
        const upperWick = c.high - Math.max(c.open, c.close);
        if (c.low < ll[i - 1] && c.close > ll[i - 1] && lowerWick / range >= 0.5) markers[i] = 1;
        else if (c.high > hh[i - 1] && c.close < hh[i - 1] && upperWick / range >= 0.5) markers[i] = -1;
      }
      const cs = closes(candles);
      const emaFast = ema(cs, len(inputs, 'emaFastLength', 20));
      const emaSlow = ema(cs, len(inputs, 'emaSlowLength', 50));
      const atrLine = atr(candles, 14);
      const phase = candles.map((c, i) => {
        if (emaFast[i] == null || emaSlow[i] == null || atrLine[i] == null
          || hh[i] == null || ll[i] == null) return null;
        const trend = atrLine[i] > 0 ? (emaFast[i] - emaSlow[i]) / atrLine[i] : 0;
        if (trend >= 0.5) return 1;
        if (trend <= -0.5) return -1;
        const range = hh[i] - ll[i];
        if (!(range > 0)) return 0;
        const location = (c.close - (hh[i] + ll[i]) / 2) / (range / 2);
        if (Math.abs(location) < 0.2) return 0;
        return location > 0 ? 0.5 : -0.5;
      });
      return {
        series: [
          line('phase', 'Wyckoff Phase', PURPLE, phase),
          marker('springUpthrust', 'Spring / Upthrust', markers),
        ],
        guides: [-0.5, 0, 0.5], range: { minValue: -1, maxValue: 1 },
      };
    },
  },

  comparisonRatio: {
    label: 'Comparison Ratio', short: 'Ratio', category: 'Comparison',
    description: 'Close / compare-symbol close, aligned by time. Needs compare data in ctx — all null without it (no fake values)',
    pane: true,
    inputs: [compareSymbolInp()],
    compute(candles, inputs, ctx) {
      const cmp = compareCloses(candles, ctx);
      const data = candles.map((c, i) => (cmp[i] == null || cmp[i] === 0 ? null : c.close / cmp[i]));
      return { series: [line('ratio', 'Ratio', BLUE, data)], guides: [1], range: null };
    },
  },

  comparisonSpread: {
    label: 'Comparison Spread', short: 'Spread', category: 'Comparison',
    description: 'Close - compare-symbol close, aligned by time; normalized plots (close-compare)/compare in percent instead. Needs compare data in ctx — all null without it',
    pane: true,
    inputs: [compareSymbolInp(), inp.bool('normalized', 'Normalized %', false)],
    compute(candles, inputs, ctx) {
      const cmp = compareCloses(candles, ctx);
      const normalized = bool(inputs, 'normalized', false);
      const data = candles.map((c, i) => {
        if (cmp[i] == null) return null;
        if (!normalized) return c.close - cmp[i];
        return cmp[i] === 0 ? null : (100 * (c.close - cmp[i])) / cmp[i];
      });
      return { series: [line('spread', 'Spread', ORANGE, data)], guides: [0], range: null };
    },
  },

  comparisonBeta: {
    label: 'Comparison Beta', short: 'Beta', category: 'Comparison',
    description: 'Beta of this symbol versus the compare symbol: cov(main returns, compare returns) / var(compare returns) over length returns, aligned by time. Needs compare data in ctx — all null without it',
    pane: true,
    inputs: [compareSymbolInp(), inp.length(30)],
    compute(candles, inputs, ctx) {
      const length = Math.max(2, len(inputs, 'length', 30));
      const mainRet = simpleReturns(closes(candles));
      const cmpRet = simpleReturns(compareCloses(candles, ctx));
      const data = nulls(candles);
      for (let i = length - 1; i < candles.length; i += 1) {
        let ok = true;
        let meanMain = 0;
        let meanCmp = 0;
        for (let j = i - length + 1; j <= i; j += 1) {
          if (mainRet[j] == null || cmpRet[j] == null) { ok = false; break; }
          meanMain += mainRet[j];
          meanCmp += cmpRet[j];
        }
        if (!ok) continue;
        meanMain /= length;
        meanCmp /= length;
        let cov = 0;
        let varCmp = 0;
        for (let j = i - length + 1; j <= i; j += 1) {
          cov += (mainRet[j] - meanMain) * (cmpRet[j] - meanCmp);
          varCmp += (cmpRet[j] - meanCmp) ** 2;
        }
        data[i] = varCmp === 0 ? null : cov / varCmp;
      }
      return { series: [line('beta', 'Beta', PURPLE, data)], guides: [0, 1], range: null };
    },
  },

  comparisonCorrelation: {
    label: 'Comparison Correlation', short: 'Corr vs Compare', category: 'Comparison',
    description: 'Pearson correlation of this symbol\'s returns with the compare symbol\'s returns over length returns, aligned by time. Needs compare data in ctx — all null without it',
    pane: true,
    inputs: [compareSymbolInp(), inp.length(30)],
    compute(candles, inputs, ctx) {
      const length = Math.max(2, len(inputs, 'length', 30));
      const mainRet = simpleReturns(closes(candles));
      const cmpRet = simpleReturns(compareCloses(candles, ctx));
      const data = correlation(mainRet, cmpRet, length)
        .map((v) => (v == null ? null : clamp(v, -1, 1)));
      return {
        series: [line('correlation', 'Correlation', TEAL, data)],
        guides: [-1, 0, 1], range: { minValue: -1, maxValue: 1 },
      };
    },
  },
};
