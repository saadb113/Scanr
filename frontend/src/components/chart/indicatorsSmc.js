// Chart indicator family E: Altrady proprietary SMC / structure tools,
// best-effort. Altrady does not publish these formulas, so every def is a
// documented Scanr approximation (see each description) built, where the
// concept overlaps, on the exact semantics of backend/utils/smc.js:
//   FVG : bullish high[i-2] < low[i], zone [high[i-2], low[i]], created at
//         bar i, min gap 0.1*ATR(14) by default, mitigated at fill %.
//   OB  : last opposing candle before an impulse of >= 1.5*ATR over the
//         next 2 bars that also breaks the candidate extreme; confirmed
//         only at the confirmation bar; wick-touch mitigation by default.
//   Swing/BOS/CHoCH/sweep: pivot with `strength` bars each side, confirmed
//         `strength` bars later; close through the last confirmed swing
//         is BOS with the bias, CHoCH against it (first break from neutral
//         is CHoCH); each swing fires break/sweep at most once; a sweep is
//         a wick beyond the swing with the close back inside.
//   Premium/discount: equilibrium is the midpoint of the last confirmed
//         swing range.
// ATR here is the backend Wilder ATR (seeded from TR[1..period], first
// value at bar `period`), not indicatorCore's, so FVG/OB thresholds match
// the strategy engine. Everything is causal (value at bar i uses bars
// 0..i) except divergenceInd markers, which sit on the pivot bar and are
// confirmed pivotLength bars later (same convention as family B rsiDiv).
//
// Contract: INDICATORS_SMC = { id: def },
// def = { label, short, category, description, pane, inputs, compute },
// compute(candles, inputs) -> { series: [S(...)], guides: [numbers],
// range: { minValue, maxValue } | null }. Series are aligned to candles
// ({time seconds, open, high, low, close, volume}); warmup/undefined is
// null, never NaN. The renderer is line/hist only, so zones are drawn as
// top/bottom(/mid) lines of the latest active zone per side and events as
// marker histograms carrying the price on the event bar (overlay) or a
// signed/state value (pane). "Day"/"session" always means the UTC
// calendar day of the candle time; no exchange session calendar exists in
// compute(), and a loaded series that starts mid-day treats its first
// partial day as a session start.

import { N, clamp, sma, rsi, stochK, inp, S } from './indicatorCore.js';

const TEAL = '#089981';
const RED = '#F23645';
const BLUE = '#2962FF';
const ORANGE = '#FF6D00';
const PURPLE = '#9C27B0';
const GRAY = '#787B86';
const YELLOW = '#F7B924';
const CYAN = '#00BCD4';

const iv = (inputs, key, def) => (inputs && inputs[key] != null ? inputs[key] : def);
const num = (inputs, key, def) => N(iv(inputs, key, def), def);
const len = (inputs, key, def) => Math.max(1, Math.round(num(inputs, key, def)));
const nulls = (n) => new Array(n).fill(null);
const line = (key, label, color, data, extra = {}) => S(key, label, color, data, { kind: 'line', width: 1, style: 'solid', ...extra });
const dash = (key, label, color, data, extra = {}) => line(key, label, color, data, { style: 'dashed', ...extra });
const hist = (key, label, color, data, extra = {}) => S(key, label, color, data, { kind: 'hist', width: 2, style: 'solid', ...extra });
const out = (series, guides = [], range = null) => ({ series, guides, range });
const approx = (name, rest) => `Scanr approximation of Altrady ${name}: ${rest}`;

// Backend Wilder ATR (smc.js atrArray): null until bar `period`.
function atrSmc(candles, period) {
  const p = Math.max(1, Math.round(period));
  const n = candles.length;
  const res = nulls(n);
  if (n < p + 1) return res;
  const tr = new Array(n).fill(0);
  for (let i = 0; i < n; i += 1) {
    const c = candles[i];
    tr[i] = i === 0 ? c.high - c.low
      : Math.max(c.high - c.low, Math.abs(c.high - candles[i - 1].close), Math.abs(c.low - candles[i - 1].close));
  }
  let sum = 0;
  for (let i = 1; i <= p; i += 1) sum += tr[i];
  let value = sum / p;
  res[p] = value;
  for (let i = p + 1; i < n; i += 1) {
    value = (value * (p - 1) + tr[i]) / p;
    res[i] = value;
  }
  return res;
}

// Swing structure, mirroring smc.js detectSwingStructure. `lookback`
// expires reference swings exactly as the backend (default 5 there);
// chart consumers that need persistent levels pass a large lookback.
function structure(candles, strength, lookback = 5) {
  const n = candles.length;
  const s = Math.max(1, Math.round(strength));
  const keep = Math.max(1, Math.round(lookback));
  const res = {
    lastHigh: nulls(n), lastLow: nulls(n),
    lastHighObj: nulls(n), lastLowObj: nulls(n),
    biasValue: nulls(n),
    bosBull: nulls(n), bosBear: nulls(n),
    chochBull: nulls(n), chochBear: nulls(n),
    sweepBull: nulls(n), sweepBear: nulls(n),
    pivotHighs: [], pivotLows: [], pivots: [],
  };
  const swings = [];
  const consumedBreak = new Set();
  const consumedSweep = new Set();
  let lastHigh = null;
  let lastLow = null;
  let bias = 'neutral';
  for (let i = 0; i < n; i += 1) {
    const j = i - s;
    if (j >= s) {
      const pivot = candles[j];
      let isHigh = true;
      let isLow = true;
      for (let k = j - s; k <= j + s; k += 1) {
        if (k === j) continue;
        if (candles[k].high >= pivot.high) isHigh = false;
        if (candles[k].low <= pivot.low) isLow = false;
        if (!isHigh && !isLow) break;
      }
      if (isHigh) {
        lastHigh = { barIndex: j, confirmBar: i, price: pivot.high };
        swings.push({ kind: 'high', ...lastHigh });
        res.pivotHighs.push(lastHigh);
        res.pivots.push({ kind: 'high', ...lastHigh });
      }
      if (isLow) {
        lastLow = { barIndex: j, confirmBar: i, price: pivot.low };
        swings.push({ kind: 'low', ...lastLow });
        res.pivotLows.push(lastLow);
        res.pivots.push({ kind: 'low', ...lastLow });
      }
      while (swings.length > keep) {
        const evicted = swings.shift();
        if (evicted.kind === 'high' && lastHigh && lastHigh.barIndex === evicted.barIndex) lastHigh = null;
        if (evicted.kind === 'low' && lastLow && lastLow.barIndex === evicted.barIndex) lastLow = null;
      }
    }
    if (lastLow && !consumedSweep.has(`low:${lastLow.barIndex}`)
      && candles[i].low < lastLow.price && candles[i].close > lastLow.price) {
      res.sweepBull[i] = candles[i].low;
      consumedSweep.add(`low:${lastLow.barIndex}`);
    }
    if (lastHigh && !consumedSweep.has(`high:${lastHigh.barIndex}`)
      && candles[i].high > lastHigh.price && candles[i].close < lastHigh.price) {
      res.sweepBear[i] = candles[i].high;
      consumedSweep.add(`high:${lastHigh.barIndex}`);
    }
    if (i > 0) {
      const prevClose = candles[i - 1].close;
      const { close } = candles[i];
      if (lastHigh && !consumedBreak.has(`high:${lastHigh.barIndex}`)
        && prevClose <= lastHigh.price && close > lastHigh.price) {
        if (bias === 'bullish') res.bosBull[i] = close; else res.chochBull[i] = close;
        bias = 'bullish';
        consumedBreak.add(`high:${lastHigh.barIndex}`);
      }
      if (lastLow && !consumedBreak.has(`low:${lastLow.barIndex}`)
        && prevClose >= lastLow.price && close < lastLow.price) {
        if (bias === 'bearish') res.bosBear[i] = close; else res.chochBear[i] = close;
        bias = 'bearish';
        consumedBreak.add(`low:${lastLow.barIndex}`);
      }
    }
    res.lastHigh[i] = lastHigh ? lastHigh.price : null;
    res.lastLow[i] = lastLow ? lastLow.price : null;
    res.lastHighObj[i] = lastHigh;
    res.lastLowObj[i] = lastLow;
    res.biasValue[i] = bias === 'bullish' ? 1 : bias === 'bearish' ? -1 : 0;
  }
  return res;
}

const PERSIST = 10000; // lookback that effectively never expires a swing
const swingState = (candles, inputs, defStrength = 2) => structure(
  candles, len(inputs, 'strength', defStrength), PERSIST,
);

// Latest confirmed swing high/low pair per bar (persistent), or null.
function swingPair(st, i) {
  const hi = st.lastHighObj[i];
  const lo = st.lastLowObj[i];
  if (!hi || !lo || !(hi.price > lo.price)) return null;
  return { hi, lo, range: hi.price - lo.price, up: hi.barIndex >= lo.barIndex };
}

// ── FVG / OB zone engines (smc.js semantics) ────────────────────────────
function fvgZones(candles, inputs) {
  const minGap = Math.max(0, num(inputs, 'minGap', 0.1));
  const fill = clamp(num(inputs, 'fillPct', 100), 1, 100);
  const maxZones = len(inputs, 'maxZones', 20);
  const atr = atrSmc(candles, len(inputs, 'atrPeriod', 14));
  const zones = [];
  const active = [];
  const createdBull = nulls(candles.length);
  const createdBear = nulls(candles.length);
  const mitigated = nulls(candles.length);
  for (let i = 0; i < candles.length; i += 1) {
    const bar = candles[i];
    for (let k = active.length - 1; k >= 0; k -= 1) {
      const z = active[k];
      const range = z.top - z.bottom;
      const hit = z.direction === 'bullish'
        ? bar.low <= z.top - range * (fill / 100)
        : bar.high >= z.bottom + range * (fill / 100);
      if (hit) {
        z.mitigatedBar = i;
        mitigated[i] = bar.close;
        active.splice(k, 1);
      }
    }
    if (i >= 2) {
      const a = candles[i - 2];
      const bull = a.high < bar.low;
      const bear = a.low > bar.high;
      if (bull || bear) {
        const top = bull ? bar.low : a.low;
        const bottom = bull ? a.high : bar.high;
        const gap = top - bottom;
        const sizeOk = gap > 0 && (minGap === 0 || (atr[i] != null && gap >= atr[i] * minGap));
        if (sizeOk) {
          const z = {
            direction: bull ? 'bullish' : 'bearish', top, bottom,
            createdBar: i, mitigatedBar: null, expiredBar: null,
          };
          zones.push(z);
          active.push(z);
          if (bull) createdBull[i] = (top + bottom) / 2; else createdBear[i] = (top + bottom) / 2;
          while (active.length > maxZones) active.shift().expiredBar = i;
        }
      }
    }
  }
  return { zones, createdBull, createdBear, mitigated };
}

function obZones(candles, inputs) {
  const impulseMult = Math.max(0, num(inputs, 'impulseMult', 1.5));
  const look = len(inputs, 'lookaheadBars', 2);
  const maxZones = len(inputs, 'maxZones', 20);
  const closeMode = iv(inputs, 'mitigation', 'wick') === 'close';
  const atr = atrSmc(candles, len(inputs, 'atrPeriod', 14));
  const zones = [];
  const active = [];
  const confirmedBull = nulls(candles.length);
  const confirmedBear = nulls(candles.length);
  const mitigated = nulls(candles.length);
  const mitigatedAt = (z, bar) => (z.direction === 'bullish'
    ? (closeMode ? bar.close < z.bottom : bar.low <= z.top)
    : (closeMode ? bar.close > z.top : bar.high >= z.bottom));
  for (let i = 0; i < candles.length; i += 1) {
    const bar = candles[i];
    for (let k = active.length - 1; k >= 0; k -= 1) {
      const z = active[k];
      if (mitigatedAt(z, bar)) {
        z.mitigatedBar = i;
        mitigated[i] = bar.close;
        active.splice(k, 1);
      }
    }
    const ci = i - look;
    if (ci >= 0 && atr[ci] != null && atr[ci] * impulseMult > 0) {
      const k = candles[ci];
      const threshold = atr[ci] * impulseMult;
      const move = bar.close - k.close;
      let dir = null;
      if (k.close < k.open && move >= threshold && bar.close > k.high) dir = 'bullish';
      else if (k.close > k.open && -move >= threshold && bar.close < k.low) dir = 'bearish';
      if (dir) {
        for (let j = ci + 1; j < i; j += 1) {
          const mid = candles[j];
          if ((dir === 'bullish' && mid.close < mid.open)
            || (dir === 'bearish' && mid.close > mid.open)) { dir = null; break; }
        }
      }
      if (dir && zones.some((z) => z.direction === dir
        && Math.abs(z.originBar - ci) <= look
        && z.bottom <= k.high && k.low <= z.top)) dir = null;
      if (dir) {
        const z = {
          direction: dir, top: k.high, bottom: k.low, originBar: ci,
          createdBar: i, mitigatedBar: null, expiredBar: null,
        };
        zones.push(z);
        active.push(z);
        if (dir === 'bullish') confirmedBull[i] = (z.top + z.bottom) / 2;
        else confirmedBear[i] = (z.top + z.bottom) / 2;
        while (active.length > maxZones) active.shift().expiredBar = i;
      }
    }
  }
  return { zones, confirmedBull, confirmedBear, mitigated };
}

// Top/bottom/mid lines of the latest active zone (optionally one side).
// A zone is drawn from its creation bar through its mitigation bar.
function zoneLines(zones, n, direction = null) {
  const top = nulls(n);
  const bottom = nulls(n);
  const mid = nulls(n);
  for (let i = 0; i < n; i += 1) {
    let best = null;
    for (const z of zones) {
      if (direction && z.direction !== direction) continue;
      if (z.createdBar > i) continue;
      if (z.mitigatedBar != null && i > z.mitigatedBar) continue;
      if (z.expiredBar != null && i >= z.expiredBar) continue;
      if (!best || z.createdBar >= best.createdBar) best = z;
    }
    if (best) {
      top[i] = best.top;
      bottom[i] = best.bottom;
      mid[i] = (best.top + best.bottom) / 2;
    }
  }
  return { top, bottom, mid };
}

// Trendlines through the last two confirmed pivot lows / highs.
function trendlineState(candles, strength) {
  const st = structure(candles, strength, PERSIST);
  const n = candles.length;
  const support = nulls(n);
  const resistance = nulls(n);
  const supportId = nulls(n);
  const resistanceId = nulls(n);
  const through = (pivots, i) => {
    const avail = pivots.filter((p) => p.confirmBar <= i);
    if (avail.length < 2) return null;
    const [a, b] = avail.slice(-2);
    if (b.barIndex === a.barIndex) return null;
    const slope = (b.price - a.price) / (b.barIndex - a.barIndex);
    return { value: a.price + slope * (i - a.barIndex), id: `${a.barIndex}:${b.barIndex}` };
  };
  for (let i = 0; i < n; i += 1) {
    const sup = through(st.pivotLows, i);
    const res = through(st.pivotHighs, i);
    if (sup) { support[i] = sup.value; supportId[i] = sup.id; }
    if (res) { resistance[i] = res.value; resistanceId[i] = res.id; }
  }
  return { st, support, resistance, supportId, resistanceId };
}

// UTC day state: running range of the first `rangeBars` bars of each day.
const secOf = (c) => (Number(c.time) > 1e11 ? Number(c.time) / 1000 : Number(c.time));
const dayKeyOf = (c) => Math.floor(secOf(c) / 86400);
function dayStates(candles, rangeBars) {
  const bars = Math.max(1, Math.round(rangeBars));
  const res = [];
  let key = null;
  let idx = 0;
  let hi = null;
  let lo = null;
  for (const c of candles) {
    const k = dayKeyOf(c);
    if (k !== key) { key = k; idx = 0; hi = null; lo = null; }
    if (idx < bars) {
      hi = hi == null ? c.high : Math.max(hi, c.high);
      lo = lo == null ? c.low : Math.min(lo, c.low);
    }
    res.push({
      dayKey: k, idxInDay: idx, rangeHigh: hi, rangeLow: lo,
      rangeComplete: idx >= bars, forming: idx < bars,
    });
    idx += 1;
  }
  return res;
}

const strengthInput = (def = 2) => inp.num('strength', 'Pivot Strength', def, { min: 1, max: 50 });
const atrInput = (def = 14) => inp.num('atrPeriod', 'ATR Period', def, { min: 1, max: 500 });

const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const FIB_COLORS = [GRAY, CYAN, BLUE, PURPLE, ORANGE, RED, GRAY];
const fibKey = (prefix, r) => `${prefix}${String(Math.round(r * 1000)).padStart(3, '0')}`;

// Anchor (earlier extreme) -> end (later extreme) of the swing pair.
function swingLeg(pair) {
  const anchor = pair.up ? pair.lo : pair.hi;
  const end = pair.up ? pair.hi : pair.lo;
  return { anchor, end, confirmedFrom: Math.max(pair.hi.confirmBar, pair.lo.confirmBar) };
}

export const INDICATORS_SMC = {
  autoFib: {
    label: 'Auto Fibonacci Retracement', short: 'Auto Fib', category: 'Support & Resistance',
    description: approx('Auto Fibonacci', 'retracement levels 0/0.236/0.382/0.5/0.618/0.786/1 between the last confirmed swing high and low (0 at the most recent extreme, 1 at the earlier one); levels step when a new pivot confirms'),
    pane: false,
    inputs: [strengthInput(5)],
    compute(candles, inputs) {
      const st = swingState(candles, inputs, 5);
      const data = FIB_LEVELS.map(() => nulls(candles.length));
      for (let i = 0; i < candles.length; i += 1) {
        const pair = swingPair(st, i);
        if (!pair) continue;
        FIB_LEVELS.forEach((r, k) => {
          data[k][i] = pair.up ? pair.hi.price - r * pair.range : pair.lo.price + r * pair.range;
        });
      }
      return out(FIB_LEVELS.map((r, k) => dash(
        fibKey('fib', r), `Fib ${r}`, FIB_COLORS[k], data[k], { width: r === 0.5 ? 2 : 1 },
      )));
    },
  },

  autoFibChannel: {
    label: 'Auto Fibonacci Channel', short: 'Auto Fib Channel', category: 'Support & Resistance',
    description: approx('Auto Fibonacci Channel', 'trendline through the last two confirmed swing lows (up-swing) or highs (down-swing) with parallel lines offset by Fibonacci fractions of the swing range toward the opposite extreme'),
    pane: false,
    inputs: [strengthInput(5)],
    compute(candles, inputs) {
      const strength = len(inputs, 'strength', 5);
      const st = structure(candles, strength, PERSIST);
      const data = FIB_LEVELS.map(() => nulls(candles.length));
      for (let i = 0; i < candles.length; i += 1) {
        const pair = swingPair(st, i);
        if (!pair) continue;
        const pivots = (pair.up ? st.pivotLows : st.pivotHighs).filter((p) => p.confirmBar <= i);
        if (pivots.length < 2) continue;
        const [a, b] = pivots.slice(-2);
        if (b.barIndex === a.barIndex) continue;
        const slope = (b.price - a.price) / (b.barIndex - a.barIndex);
        const base = a.price + slope * (i - a.barIndex);
        FIB_LEVELS.forEach((r, k) => {
          data[k][i] = base + (pair.up ? 1 : -1) * r * pair.range;
        });
      }
      return out(FIB_LEVELS.map((r, k) => dash(
        fibKey('channel', r), `Channel ${r}`, FIB_COLORS[k], data[k], { width: r === 0 ? 2 : 1 },
      )));
    },
  },

  autoSpeedFan: {
    label: 'Auto Speed Resistance Fan', short: 'Speed Fan', category: 'Support & Resistance',
    description: approx('Auto Speed Fan', 'rays from the earlier swing extreme through the 1/3, 1/2 and 2/3 retracement points at the later extreme, extended past it; drawn from the bar both pivots are confirmed'),
    pane: false,
    inputs: [strengthInput(5), inp.num('extendBars', 'Extend Bars', 100, { min: 1, max: 5000 })],
    compute(candles, inputs) {
      const st = swingState(candles, inputs, 5);
      const extend = len(inputs, 'extendBars', 100);
      const fractions = [1 / 3, 1 / 2, 2 / 3];
      const data = fractions.map(() => nulls(candles.length));
      for (let i = 0; i < candles.length; i += 1) {
        const pair = swingPair(st, i);
        if (!pair) continue;
        const { anchor, end, confirmedFrom } = swingLeg(pair);
        const span = end.barIndex - anchor.barIndex;
        if (span <= 0 || i < confirmedFrom || i > end.barIndex + extend) continue;
        fractions.forEach((f, k) => {
          const target = pair.up ? end.price - f * pair.range : end.price + f * pair.range;
          const slope = (target - anchor.price) / span;
          data[k][i] = anchor.price + slope * (i - anchor.barIndex);
        });
      }
      const labels = ['Fan 1/3', 'Fan 1/2', 'Fan 2/3'];
      return out(fractions.map((f, k) => line(
        `fan${k}`, labels[k], [CYAN, PURPLE, ORANGE][k], data[k],
      )));
    },
  },

  autoGann: {
    label: 'Auto Gann Fan', short: 'Gann Fan', category: 'Support & Resistance',
    description: approx('Auto Gann Fan', 'fan from the earlier swing extreme with 1x1 scaled so it passes through the later extreme (price/time scale is therefore auto-fitted, not Altrady\'s chart scale); rays 1x4/1x2/1x1/2x1/4x1'),
    pane: false,
    inputs: [strengthInput(5), inp.num('extendBars', 'Extend Bars', 100, { min: 1, max: 5000 })],
    compute(candles, inputs) {
      const st = swingState(candles, inputs, 5);
      const extend = len(inputs, 'extendBars', 100);
      const ratios = [[0.25, '1x4'], [0.5, '1x2'], [1, '1x1'], [2, '2x1'], [4, '4x1']];
      const data = ratios.map(() => nulls(candles.length));
      for (let i = 0; i < candles.length; i += 1) {
        const pair = swingPair(st, i);
        if (!pair) continue;
        const { anchor, end, confirmedFrom } = swingLeg(pair);
        const span = end.barIndex - anchor.barIndex;
        if (span <= 0 || i < confirmedFrom || i > end.barIndex + extend) continue;
        const baseSlope = (end.price - anchor.price) / span;
        ratios.forEach(([ratio], k) => {
          data[k][i] = anchor.price + ratio * baseSlope * (i - anchor.barIndex);
        });
      }
      return out(ratios.map(([, label], k) => line(
        `gann${k}`, `Gann ${label}`, [GRAY, CYAN, PURPLE, ORANGE, RED][k], data[k],
        { width: label === '1x1' ? 2 : 1 },
      )));
    },
  },

  autoSRZones: {
    label: 'Auto Support & Resistance Zones', short: 'Auto S/R Zones', category: 'Support & Resistance',
    description: approx('Auto S/R Zones', 'confirmed pivot highs/lows clustered within an ATR tolerance; the strongest cluster above price is resistance, below price support, drawn as top/bottom/mid lines'),
    pane: false,
    inputs: [
      strengthInput(2), atrInput(14),
      inp.num('toleranceAtr', 'Cluster Tolerance (ATR)', 0.5, { min: 0.01, max: 10, step: 0.05 }),
      inp.num('maxPivots', 'Max Pivots', 50, { min: 2, max: 500 }),
    ],
    compute(candles, inputs) {
      const n = candles.length;
      const st = structure(candles, len(inputs, 'strength', 2), PERSIST);
      const atr = atrSmc(candles, len(inputs, 'atrPeriod', 14));
      const tolMult = Math.max(0.01, num(inputs, 'toleranceAtr', 0.5));
      const maxPivots = len(inputs, 'maxPivots', 50);
      const resTop = nulls(n); const resBottom = nulls(n); const resMid = nulls(n);
      const supTop = nulls(n); const supBottom = nulls(n); const supMid = nulls(n);
      for (let i = 0; i < n; i += 1) {
        const avail = st.pivots.filter((p) => p.confirmBar <= i).slice(-maxPivots);
        if (!avail.length) continue;
        const tol = atr[i] != null && atr[i] > 0 ? atr[i] * tolMult : Math.abs(candles[i].close) * 0.005;
        const sorted = [...avail].sort((a, b) => a.price - b.price);
        const clusters = [];
        for (const p of sorted) {
          const lastCluster = clusters[clusters.length - 1];
          if (lastCluster && p.price - lastCluster.min <= tol) {
            lastCluster.max = p.price;
            lastCluster.count += 1;
          } else clusters.push({ min: p.price, max: p.price, count: 1 });
        }
        for (const c of clusters) c.center = (c.min + c.max) / 2;
        const pick = (above) => clusters
          .filter((c) => (above ? c.center > candles[i].close : c.center < candles[i].close))
          .sort((a, b) => b.count - a.count
            || Math.abs(a.center - candles[i].close) - Math.abs(b.center - candles[i].close))[0];
        const fill = (cluster, top, bottom, mid) => {
          if (!cluster) return;
          const pad = cluster.max === cluster.min ? tol / 2 : 0;
          top[i] = cluster.max + pad;
          bottom[i] = cluster.min - pad;
          mid[i] = cluster.center;
        };
        fill(pick(true), resTop, resBottom, resMid);
        fill(pick(false), supTop, supBottom, supMid);
      }
      return out([
        line('resistanceTop', 'Resistance Top', RED, resTop),
        dash('resistanceMid', 'Resistance Mid', RED, resMid),
        line('resistanceBottom', 'Resistance Bottom', RED, resBottom),
        line('supportTop', 'Support Top', TEAL, supTop),
        dash('supportMid', 'Support Mid', TEAL, supMid),
        line('supportBottom', 'Support Bottom', TEAL, supBottom),
      ]);
    },
  },

  autoTrendlines: {
    label: 'Auto Trendlines', short: 'Auto Trendlines', category: 'Support & Resistance',
    description: approx('Auto Trendlines', 'support through the last two confirmed swing lows and resistance through the last two confirmed swing highs, extrapolated; markers where the close crosses a line'),
    pane: false,
    inputs: [strengthInput(2)],
    compute(candles, inputs) {
      const { support, resistance } = trendlineState(candles, len(inputs, 'strength', 2));
      const breakUp = nulls(candles.length);
      const breakDown = nulls(candles.length);
      for (let i = 1; i < candles.length; i += 1) {
        if (resistance[i] != null && resistance[i - 1] != null
          && candles[i - 1].close <= resistance[i - 1] && candles[i].close > resistance[i]) {
          breakUp[i] = candles[i].close;
        }
        if (support[i] != null && support[i - 1] != null
          && candles[i - 1].close >= support[i - 1] && candles[i].close < support[i]) {
          breakDown[i] = candles[i].close;
        }
      }
      return out([
        line('support', 'Support Trendline', TEAL, support, { width: 2 }),
        line('resistance', 'Resistance Trendline', RED, resistance, { width: 2 }),
        hist('breakUp', 'Resistance Break', TEAL, breakUp),
        hist('breakDown', 'Support Break', RED, breakDown),
      ]);
    },
  },

  displacement: {
    label: 'Displacement', short: 'Displacement', category: 'Price Action',
    description: approx('Displacement', 'signed candle body in ATR multiples as a histogram; bars beyond the +/-multiple guides are displacement candles (teal bullish, red bearish), capped at +/-10'),
    pane: true,
    inputs: [atrInput(14), inp.num('multiple', 'ATR Multiple', 1, { min: 0.1, max: 10, step: 0.1 })],
    compute(candles, inputs) {
      const atr = atrSmc(candles, len(inputs, 'atrPeriod', 14));
      const multiple = Math.max(0.1, num(inputs, 'multiple', 1));
      const data = candles.map((c, i) => {
        if (atr[i] == null) return null;
        const body = c.close - c.open;
        if (atr[i] === 0) return body === 0 ? 0 : Math.sign(body) * 10;
        return clamp(body / atr[i], -10, 10);
      });
      const colors = data.map((v) => (v == null ? null
        : v >= multiple ? TEAL : v <= -multiple ? RED : GRAY));
      return out([hist('displacement', 'Body / ATR', GRAY, data, { colors })], [-multiple, 0, multiple]);
    },
  },

  equilibrium: {
    label: 'Equilibrium (Premium / Discount)', short: 'Equilibrium', category: 'Price Action',
    description: approx('Equilibrium', 'premium/discount of the last confirmed swing range: top, 75%, equilibrium mid (50%), 25% and bottom lines; close above mid is premium, below is discount (backend premium/discount semantics)'),
    pane: false,
    inputs: [strengthInput(2)],
    compute(candles, inputs) {
      const st = swingState(candles, inputs, 2);
      const keys = [['rangeTop', 'Range Top', 1], ['premium75', '75%', 0.75],
        ['equilibrium', 'Equilibrium', 0.5], ['discount25', '25%', 0.25], ['rangeBottom', 'Range Bottom', 0]];
      const data = keys.map(() => nulls(candles.length));
      for (let i = 0; i < candles.length; i += 1) {
        const pair = swingPair(st, i);
        if (!pair) continue;
        keys.forEach(([, , f], k) => { data[k][i] = pair.lo.price + f * pair.range; });
      }
      const colors = [RED, ORANGE, PURPLE, CYAN, TEAL];
      return out(keys.map(([key, label], k) => dash(
        key, label, colors[k], data[k], { width: key === 'equilibrium' ? 2 : 1 },
      )));
    },
  },

  imbalances: {
    label: 'Imbalances (Fair Value Gaps)', short: 'Imbalances', category: 'Price Action',
    description: approx('Imbalances', 'fair value gaps with backend SMC semantics (3-candle gap, min 0.1 ATR, fill-% mitigation); latest active bullish/bearish zone top/bottom lines plus creation and mitigation markers'),
    pane: false,
    inputs: [
      inp.num('minGap', 'Min Gap (ATR)', 0.1, { min: 0, max: 5, step: 0.05 }),
      atrInput(14),
      inp.num('fillPct', 'Fill % to Mitigate', 100, { min: 1, max: 100 }),
      inp.num('maxZones', 'Max Zones', 20, { min: 1, max: 500 }),
    ],
    compute(candles, inputs) {
      const { zones, createdBull, createdBear, mitigated } = fvgZones(candles, inputs);
      const bull = zoneLines(zones, candles.length, 'bullish');
      const bear = zoneLines(zones, candles.length, 'bearish');
      return out([
        line('bullTop', 'Bullish FVG Top', TEAL, bull.top),
        line('bullBottom', 'Bullish FVG Bottom', TEAL, bull.bottom),
        line('bearTop', 'Bearish FVG Top', RED, bear.top),
        line('bearBottom', 'Bearish FVG Bottom', RED, bear.bottom),
        hist('createdBull', 'Bullish FVG Created', TEAL, createdBull),
        hist('createdBear', 'Bearish FVG Created', RED, createdBear),
        hist('mitigated', 'FVG Mitigated', GRAY, mitigated),
      ]);
    },
  },

  judasSwing: {
    label: 'Judas Swing', short: 'Judas Swing', category: 'Price Action',
    description: approx('Judas Swing', 'false break of the session range (first N bars of the UTC day): wick beyond the range with the close back inside marks a Judas swing, once per side per day; range top/bottom lines'),
    pane: false,
    inputs: [inp.num('rangeBars', 'Session Range Bars', 8, { min: 1, max: 500 })],
    compute(candles, inputs) {
      const states = dayStates(candles, len(inputs, 'rangeBars', 8));
      const top = states.map((s) => s.rangeHigh);
      const bottom = states.map((s) => s.rangeLow);
      const bull = nulls(candles.length);
      const bear = nulls(candles.length);
      let day = null;
      let doneBull = false;
      let doneBear = false;
      candles.forEach((c, i) => {
        const s = states[i];
        if (s.dayKey !== day) { day = s.dayKey; doneBull = false; doneBear = false; }
        if (!s.rangeComplete) return;
        if (!doneBear && c.high > s.rangeHigh && c.close < s.rangeHigh) {
          bear[i] = c.high; doneBear = true;
        }
        if (!doneBull && c.low < s.rangeLow && c.close > s.rangeLow) {
          bull[i] = c.low; doneBull = true;
        }
      });
      return out([
        dash('rangeTop', 'Session Range Top', ORANGE, top),
        dash('rangeBottom', 'Session Range Bottom', ORANGE, bottom),
        hist('judasBull', 'Bullish Judas', TEAL, bull),
        hist('judasBear', 'Bearish Judas', RED, bear),
      ]);
    },
  },

  keyLevels: {
    label: 'Key Levels', short: 'Key Levels', category: 'Support & Resistance',
    description: approx('Key Levels', 'previous UTC day and previous UTC week (Monday start) high/low/open lines, from completed periods present in the loaded candles'),
    pane: false,
    inputs: [inp.bool('showWeek', 'Show Week Levels', true)],
    compute(candles, inputs) {
      const showWeek = iv(inputs, 'showWeek', true) !== false;
      const n = candles.length;
      const data = {
        prevDayHigh: nulls(n), prevDayLow: nulls(n), prevDayOpen: nulls(n),
        prevWeekHigh: nulls(n), prevWeekLow: nulls(n), prevWeekOpen: nulls(n),
      };
      let curDay = null; let prevDay = null;
      let curWeek = null; let prevWeek = null;
      const roll = (cur, prev, key, c) => {
        if (!cur || cur.key !== key) {
          return [{ key, open: c.open, high: c.high, low: c.low }, cur || prev];
        }
        cur.high = Math.max(cur.high, c.high);
        cur.low = Math.min(cur.low, c.low);
        return [cur, prev];
      };
      candles.forEach((c, i) => {
        const dk = dayKeyOf(c);
        const wk = Math.floor((dk + 3) / 7); // epoch Thu -> Monday weeks
        [curDay, prevDay] = roll(curDay, prevDay, dk, c);
        [curWeek, prevWeek] = roll(curWeek, prevWeek, wk, c);
        if (prevDay) {
          data.prevDayHigh[i] = prevDay.high;
          data.prevDayLow[i] = prevDay.low;
          data.prevDayOpen[i] = prevDay.open;
        }
        if (prevWeek) {
          data.prevWeekHigh[i] = prevWeek.high;
          data.prevWeekLow[i] = prevWeek.low;
          data.prevWeekOpen[i] = prevWeek.open;
        }
      });
      const series = [
        dash('prevDayHigh', 'Prev Day High', RED, data.prevDayHigh),
        dash('prevDayLow', 'Prev Day Low', TEAL, data.prevDayLow),
        dash('prevDayOpen', 'Prev Day Open', GRAY, data.prevDayOpen),
      ];
      if (showWeek) {
        series.push(
          dash('prevWeekHigh', 'Prev Week High', PURPLE, data.prevWeekHigh),
          dash('prevWeekLow', 'Prev Week Low', PURPLE, data.prevWeekLow),
          dash('prevWeekOpen', 'Prev Week Open', YELLOW, data.prevWeekOpen),
        );
      }
      return out(series);
    },
  },

  liquidity: {
    label: 'Liquidity (Equal Highs/Lows & Sweeps)', short: 'Liquidity', category: 'Price Action',
    description: approx('Liquidity', 'equal highs/lows: last two confirmed pivots within a % tolerance form a liquidity level (extreme of the pair) until taken; sweep markers use backend SMC sweep semantics (wick beyond swing, close back inside, once per swing)'),
    pane: false,
    inputs: [
      strengthInput(2),
      inp.num('tolerancePct', 'Equal Tolerance %', 0.1, { min: 0, max: 5, step: 0.01 }),
      inp.num('lookbackBars', 'Pair Lookback Bars', 100, { min: 1, max: 5000 }),
    ],
    compute(candles, inputs) {
      const n = candles.length;
      const st = structure(candles, len(inputs, 'strength', 2), PERSIST);
      const tolPct = Math.max(0, num(inputs, 'tolerancePct', 0.1));
      const lookback = len(inputs, 'lookbackBars', 100);
      const eqHigh = nulls(n);
      const eqLow = nulls(n);
      let activeHigh = null;
      let activeLow = null;
      const confirmedAt = (pivots, i) => pivots.filter((p) => p.confirmBar === i);
      for (let i = 0; i < n; i += 1) {
        for (const p of confirmedAt(st.pivotHighs, i)) {
          const prev = st.pivotHighs[st.pivotHighs.indexOf(p) - 1];
          if (prev && p.barIndex - prev.barIndex <= lookback
            && Math.abs(p.price - prev.price) <= (Math.abs(p.price) * tolPct) / 100) {
            activeHigh = Math.max(p.price, prev.price);
          }
        }
        for (const p of confirmedAt(st.pivotLows, i)) {
          const prev = st.pivotLows[st.pivotLows.indexOf(p) - 1];
          if (prev && p.barIndex - prev.barIndex <= lookback
            && Math.abs(p.price - prev.price) <= (Math.abs(p.price) * tolPct) / 100) {
            activeLow = Math.min(p.price, prev.price);
          }
        }
        eqHigh[i] = activeHigh;
        eqLow[i] = activeLow;
        // Taken (wick through) levels stop after this bar.
        if (activeHigh != null && candles[i].high > activeHigh) activeHigh = null;
        if (activeLow != null && candles[i].low < activeLow) activeLow = null;
      }
      return out([
        dash('equalHighs', 'Equal Highs', RED, eqHigh, { width: 2 }),
        dash('equalLows', 'Equal Lows', TEAL, eqLow, { width: 2 }),
        hist('sweepBull', 'Bullish Sweep', TEAL, st.sweepBull),
        hist('sweepBear', 'Bearish Sweep', RED, st.sweepBear),
      ]);
    },
  },

  marketStructure: {
    label: 'Market Structure (BOS / CHoCH)', short: 'Market Structure', category: 'Price Action',
    description: approx('Market Structure', 'backend SMC swing structure: last confirmed swing high/low lines (expiring after the structure lookback, as in the engine), BOS markers with the bias and CHoCH markers against it, each swing consumed once'),
    pane: false,
    inputs: [
      strengthInput(2),
      inp.num('structureLookback', 'Structure Lookback', 5, { min: 1, max: 50 }),
    ],
    compute(candles, inputs) {
      const st = structure(
        candles, len(inputs, 'strength', 2), len(inputs, 'structureLookback', 5),
      );
      const merge = (bull, bear) => {
        const data = nulls(candles.length);
        const colors = nulls(candles.length);
        for (let i = 0; i < candles.length; i += 1) {
          if (bull[i] != null) { data[i] = bull[i]; colors[i] = TEAL; }
          if (bear[i] != null) { data[i] = bear[i]; colors[i] = RED; }
        }
        return { data, colors };
      };
      const bos = merge(st.bosBull, st.bosBear);
      const choch = merge(st.chochBull, st.chochBear);
      return out([
        dash('swingHigh', 'Swing High', RED, st.lastHigh),
        dash('swingLow', 'Swing Low', TEAL, st.lastLow),
        hist('bos', 'BOS', TEAL, bos.data, { colors: bos.colors }),
        hist('choch', 'CHoCH', ORANGE, choch.data, { colors: choch.colors }),
      ]);
    },
  },

  orderBlocks: {
    label: 'Order Blocks', short: 'Order Blocks', category: 'Price Action',
    description: approx('Order Blocks', 'backend SMC order blocks: last opposing candle before a >= impulse-multiple ATR move over the confirmation bars that breaks its extreme; latest active bullish/bearish zone top/bottom lines, confirmation and mitigation markers'),
    pane: false,
    inputs: [
      inp.num('impulseMult', 'Impulse (ATR)', 1.5, { min: 0, max: 10, step: 0.1 }),
      inp.num('lookaheadBars', 'Confirmation Bars', 2, { min: 1, max: 20 }),
      atrInput(14),
      inp.select('mitigation', 'Mitigation', 'wick', ['wick', 'close']),
      inp.num('maxZones', 'Max Zones', 20, { min: 1, max: 500 }),
    ],
    compute(candles, inputs) {
      const { zones, confirmedBull, confirmedBear, mitigated } = obZones(candles, inputs);
      const bull = zoneLines(zones, candles.length, 'bullish');
      const bear = zoneLines(zones, candles.length, 'bearish');
      return out([
        line('bullTop', 'Bullish OB Top', TEAL, bull.top, { width: 2 }),
        line('bullBottom', 'Bullish OB Bottom', TEAL, bull.bottom),
        line('bearTop', 'Bearish OB Top', RED, bear.top, { width: 2 }),
        line('bearBottom', 'Bearish OB Bottom', RED, bear.bottom),
        hist('confirmedBull', 'Bullish OB Confirmed', TEAL, confirmedBull),
        hist('confirmedBear', 'Bearish OB Confirmed', RED, confirmedBear),
        hist('mitigated', 'OB Mitigated', GRAY, mitigated),
      ]);
    },
  },

  powerOfThree: {
    label: 'Power of Three', short: 'Power of Three', category: 'Price Action',
    description: approx('Power of Three', 'ICT daily cycle approximated on the UTC day: accumulation (0) during the first N bars, manipulation (+/-1) on a false break of that range, distribution (+/-2) when price closes through the range mid in the setup direction (or breaks out genuinely); sign is the setup direction'),
    pane: true,
    inputs: [inp.num('rangeBars', 'Accumulation Bars', 8, { min: 1, max: 500 })],
    compute(candles, inputs) {
      const states = dayStates(candles, len(inputs, 'rangeBars', 8));
      const data = nulls(candles.length);
      let day = null;
      let phase = 0;
      let setupDir = 0;
      candles.forEach((c, i) => {
        const s = states[i];
        if (s.dayKey !== day) { day = s.dayKey; phase = 0; setupDir = 0; }
        if (s.rangeComplete && phase === 0) {
          if (c.high > s.rangeHigh && c.close < s.rangeHigh) { setupDir = -1; phase = -1; }
          else if (c.low < s.rangeLow && c.close > s.rangeLow) { setupDir = 1; phase = 1; }
          else if (c.close > s.rangeHigh) { setupDir = 1; phase = 2; }
          else if (c.close < s.rangeLow) { setupDir = -1; phase = -2; }
        } else if (s.rangeComplete && Math.abs(phase) === 1) {
          const mid = (s.rangeHigh + s.rangeLow) / 2;
          if ((setupDir > 0 && c.close > mid) || (setupDir < 0 && c.close < mid)) {
            phase = 2 * setupDir;
          }
        }
        data[i] = phase;
      });
      const colors = data.map((v) => (v === 0 ? GRAY
        : Math.abs(v) === 1 ? ORANGE : v > 0 ? TEAL : RED));
      return out(
        [hist('phase', 'PO3 Phase', GRAY, data, { colors })],
        [-1, 0, 1],
        { minValue: -2, maxValue: 2 },
      );
    },
  },

  smartMoney: {
    label: 'Smart Money Concepts', short: 'Smart Money', category: 'Price Action',
    description: approx('Smart Money', 'combined backend SMC view: latest active order block and fair value gap top/bottom/mid lines, last confirmed swing high/low, and BOS/CHoCH markers'),
    pane: false,
    inputs: [
      strengthInput(2), atrInput(14),
      inp.num('impulseMult', 'OB Impulse (ATR)', 1.5, { min: 0, max: 10, step: 0.1 }),
      inp.num('minGap', 'FVG Min Gap (ATR)', 0.1, { min: 0, max: 5, step: 0.05 }),
    ],
    compute(candles, inputs) {
      const st = structure(candles, len(inputs, 'strength', 2), PERSIST);
      const ob = zoneLines(obZones(candles, inputs).zones, candles.length);
      const fvg = zoneLines(fvgZones(candles, inputs).zones, candles.length);
      const bos = nulls(candles.length);
      const choch = nulls(candles.length);
      const bosColors = nulls(candles.length);
      const chochColors = nulls(candles.length);
      for (let i = 0; i < candles.length; i += 1) {
        if (st.bosBull[i] != null) { bos[i] = st.bosBull[i]; bosColors[i] = TEAL; }
        if (st.bosBear[i] != null) { bos[i] = st.bosBear[i]; bosColors[i] = RED; }
        if (st.chochBull[i] != null) { choch[i] = st.chochBull[i]; chochColors[i] = TEAL; }
        if (st.chochBear[i] != null) { choch[i] = st.chochBear[i]; chochColors[i] = RED; }
      }
      return out([
        line('obTop', 'Order Block Top', PURPLE, ob.top, { width: 2 }),
        dash('obMid', 'Order Block Mid', PURPLE, ob.mid),
        line('obBottom', 'Order Block Bottom', PURPLE, ob.bottom),
        line('fvgTop', 'FVG Top', CYAN, fvg.top),
        dash('fvgMid', 'FVG Mid', CYAN, fvg.mid),
        line('fvgBottom', 'FVG Bottom', CYAN, fvg.bottom),
        dash('swingHigh', 'Swing High', RED, st.lastHigh),
        dash('swingLow', 'Swing Low', TEAL, st.lastLow),
        hist('bos', 'BOS', TEAL, bos, { colors: bosColors }),
        hist('choch', 'CHoCH', ORANGE, choch, { colors: chochColors }),
      ]);
    },
  },

  supplyDemand: {
    label: 'Supply & Demand Zones', short: 'Supply/Demand', category: 'Support & Resistance',
    description: approx('Supply & Demand', 'compressed base (last N bars within an ATR range cap) broken by a displacement body: demand zone is the base under a bullish break, supply over a bearish break; invalidated by a close through the far side'),
    pane: false,
    inputs: [
      inp.num('baseBars', 'Base Bars', 3, { min: 1, max: 50 }),
      inp.num('impulseMult', 'Impulse Body (ATR)', 1.2, { min: 0, max: 10, step: 0.1 }),
      inp.num('baseRangeAtr', 'Max Base Range (ATR)', 2, { min: 0.1, max: 10, step: 0.1 }),
      atrInput(14),
    ],
    compute(candles, inputs) {
      const baseBars = len(inputs, 'baseBars', 3);
      const impulseMult = Math.max(0, num(inputs, 'impulseMult', 1.2));
      const baseRangeAtr = Math.max(0.1, num(inputs, 'baseRangeAtr', 2));
      const atr = atrSmc(candles, len(inputs, 'atrPeriod', 14));
      const zones = [];
      const createdBull = nulls(candles.length);
      const createdBear = nulls(candles.length);
      for (let i = 0; i < candles.length; i += 1) {
        for (const z of zones) {
          if (z.mitigatedBar != null || z.createdBar >= i) continue;
          if ((z.direction === 'bullish' && candles[i].close < z.bottom)
            || (z.direction === 'bearish' && candles[i].close > z.top)) z.mitigatedBar = i;
        }
        if (i < baseBars || atr[i - 1] == null || atr[i - 1] === 0) continue;
        let baseHigh = -Infinity;
        let baseLow = Infinity;
        for (let j = i - baseBars; j < i; j += 1) {
          baseHigh = Math.max(baseHigh, candles[j].high);
          baseLow = Math.min(baseLow, candles[j].low);
        }
        if (baseHigh - baseLow > baseRangeAtr * atr[i - 1]) continue;
        const body = candles[i].close - candles[i].open;
        let dir = null;
        if (body >= impulseMult * atr[i - 1] && candles[i].close > baseHigh) dir = 'bullish';
        else if (-body >= impulseMult * atr[i - 1] && candles[i].close < baseLow) dir = 'bearish';
        if (!dir) continue;
        const dup = zones.some((z) => z.direction === dir
          && i - z.createdBar <= baseBars && z.bottom <= baseHigh && baseLow <= z.top);
        if (dup) continue;
        zones.push({
          direction: dir, top: baseHigh, bottom: baseLow,
          createdBar: i, mitigatedBar: null, expiredBar: null,
        });
        if (dir === 'bullish') createdBull[i] = candles[i].close;
        else createdBear[i] = candles[i].close;
      }
      const demand = zoneLines(zones, candles.length, 'bullish');
      const supply = zoneLines(zones, candles.length, 'bearish');
      return out([
        line('demandTop', 'Demand Top', TEAL, demand.top, { width: 2 }),
        line('demandBottom', 'Demand Bottom', TEAL, demand.bottom),
        line('supplyTop', 'Supply Top', RED, supply.top, { width: 2 }),
        line('supplyBottom', 'Supply Bottom', RED, supply.bottom),
        hist('createdBull', 'Demand Created', TEAL, createdBull),
        hist('createdBear', 'Supply Created', RED, createdBear),
      ]);
    },
  },

  trendlineLiquidity: {
    label: 'Trendline Liquidity', short: 'Trendline Liquidity', category: 'Price Action',
    description: approx('Trendline Liquidity', 'auto trendlines (last two confirmed swing lows/highs) with sweep markers: wick beyond the line with the close back inside, once per trendline version'),
    pane: false,
    inputs: [strengthInput(2)],
    compute(candles, inputs) {
      const { support, resistance, supportId, resistanceId } = trendlineState(
        candles, len(inputs, 'strength', 2),
      );
      const sweepBull = nulls(candles.length);
      const sweepBear = nulls(candles.length);
      const swept = new Set();
      candles.forEach((c, i) => {
        if (support[i] != null && supportId[i] && !swept.has(`s:${supportId[i]}`)
          && c.low < support[i] && c.close > support[i]) {
          sweepBull[i] = c.low;
          swept.add(`s:${supportId[i]}`);
        }
        if (resistance[i] != null && resistanceId[i] && !swept.has(`r:${resistanceId[i]}`)
          && c.high > resistance[i] && c.close < resistance[i]) {
          sweepBear[i] = c.high;
          swept.add(`r:${resistanceId[i]}`);
        }
      });
      return out([
        line('support', 'Support Trendline', TEAL, support, { width: 2 }),
        line('resistance', 'Resistance Trendline', RED, resistance, { width: 2 }),
        hist('sweepBull', 'Bullish Trendline Sweep', TEAL, sweepBull),
        hist('sweepBear', 'Bearish Trendline Sweep', RED, sweepBear),
      ]);
    },
  },

  vwSR: {
    label: 'Volume-Weighted Support & Resistance', short: 'VW S/R', category: 'Support & Resistance',
    description: approx('Volume-Weighted S/R', 'rolling volume profile over the last N bars (typical price bucketed, bar-count fallback on zero volume): point of control and 70% value-area high/low lines'),
    pane: false,
    inputs: [
      inp.length(100, 'Lookback Bars'),
      inp.num('rows', 'Profile Rows', 24, { min: 4, max: 200 }),
      inp.num('valueAreaPct', 'Value Area %', 70, { min: 1, max: 100 }),
    ],
    compute(candles, inputs) {
      const length = len(inputs, 'length', 100);
      const rows = Math.max(4, len(inputs, 'rows', 24));
      const vaPct = clamp(num(inputs, 'valueAreaPct', 70), 1, 100) / 100;
      const n = candles.length;
      const poc = nulls(n);
      const vah = nulls(n);
      const val = nulls(n);
      for (let i = length - 1; i < n; i += 1) {
        let lo = Infinity;
        let hi = -Infinity;
        for (let j = i - length + 1; j <= i; j += 1) {
          lo = Math.min(lo, candles[j].low);
          hi = Math.max(hi, candles[j].high);
        }
        if (!(hi > lo)) { poc[i] = lo; vah[i] = hi; val[i] = lo; continue; }
        const width = (hi - lo) / rows;
        const buckets = new Array(rows).fill(0);
        let total = 0;
        for (let j = i - length + 1; j <= i; j += 1) {
          const c = candles[j];
          const typical = (c.high + c.low + c.close) / 3;
          const idx = clamp(Math.floor((typical - lo) / width), 0, rows - 1);
          const weight = N(c.volume) > 0 ? N(c.volume) : 1;
          buckets[idx] += weight;
          total += weight;
        }
        let pocIdx = 0;
        for (let r = 1; r < rows; r += 1) if (buckets[r] > buckets[pocIdx]) pocIdx = r;
        let upper = pocIdx;
        let lower = pocIdx;
        let covered = buckets[pocIdx];
        while (covered < vaPct * total && (upper < rows - 1 || lower > 0)) {
          const upWeight = upper < rows - 1 ? buckets[upper + 1] : -1;
          const downWeight = lower > 0 ? buckets[lower - 1] : -1;
          if (upWeight >= downWeight) { upper += 1; covered += buckets[upper]; }
          else { lower -= 1; covered += buckets[lower]; }
        }
        poc[i] = lo + (pocIdx + 0.5) * width;
        vah[i] = lo + (upper + 1) * width;
        val[i] = lo + lower * width;
      }
      return out([
        line('poc', 'POC', PURPLE, poc, { width: 2 }),
        dash('vah', 'Value Area High', RED, vah),
        dash('val', 'Value Area Low', TEAL, val),
      ]);
    },
  },

  divergenceInd: {
    label: 'Divergence Indicator', short: 'Divergence', category: 'Pattern Recognition',
    description: approx('Divergence Indicator', 'regular RSI divergence at price pivots (higher high with lower RSI, lower low with higher RSI) over an RSI line; markers sit on the pivot bar and confirm pivot-length bars later'),
    pane: true,
    inputs: [
      inp.length(14, 'RSI Length'),
      inp.num('pivotLength', 'Pivot Length', 5, { min: 1, max: 100 }),
    ],
    compute(candles, inputs) {
      const p = len(inputs, 'pivotLength', 5);
      const lineRsi = rsi(candles.map((c) => c.close), len(inputs, 'length', 14));
      const bull = nulls(candles.length);
      const bear = nulls(candles.length);
      let lastHighPivot = null;
      let lastLowPivot = null;
      for (let i = p; i + p < candles.length; i += 1) {
        if (lineRsi[i] == null) continue;
        let isHigh = true;
        let isLow = true;
        for (let j = i - p; j <= i + p; j += 1) {
          if (j === i) continue;
          if (candles[j].high >= candles[i].high) isHigh = false;
          if (candles[j].low <= candles[i].low) isLow = false;
        }
        if (isHigh) {
          if (lastHighPivot && candles[i].high > lastHighPivot.price
            && lineRsi[i] < lastHighPivot.rsi) bear[i] = 90;
          lastHighPivot = { price: candles[i].high, rsi: lineRsi[i] };
        }
        if (isLow) {
          if (lastLowPivot && candles[i].low < lastLowPivot.price
            && lineRsi[i] > lastLowPivot.rsi) bull[i] = 10;
          lastLowPivot = { price: candles[i].low, rsi: lineRsi[i] };
        }
      }
      return out([
        line('rsi', 'RSI', PURPLE, lineRsi),
        hist('bullDivergence', 'Bullish Divergence', TEAL, bull),
        hist('bearDivergence', 'Bearish Divergence', RED, bear),
      ], [30, 70], { minValue: 0, maxValue: 100 });
    },
  },

  effortVsResult: {
    label: 'Effort vs Result', short: 'Effort vs Result', category: 'Price Action',
    description: approx('Effort vs Result', 'effort = volume / average volume, result = bar range / average range, and their ratio (result per unit effort; above 1 is efficient movement, below 1 is absorbed effort)'),
    pane: true,
    inputs: [inp.length(20)],
    compute(candles, inputs) {
      const length = len(inputs, 'length', 20);
      const avgVol = sma(candles.map((c) => Math.max(0, N(c.volume))), length);
      const avgRange = sma(candles.map((c) => c.high - c.low), length);
      const effort = candles.map((c, i) => (avgVol[i] == null || avgVol[i] === 0
        ? null : Math.max(0, N(c.volume)) / avgVol[i]));
      const result = candles.map((c, i) => (avgRange[i] == null ? null
        : avgRange[i] === 0 ? 0 : (c.high - c.low) / avgRange[i]));
      const ratio = effort.map((e, i) => (e == null || result[i] == null || e === 0
        ? null : result[i] / e));
      return out([
        line('effort', 'Effort (Volume)', ORANGE, effort),
        line('result', 'Result (Range)', BLUE, result),
        line('ratio', 'Result / Effort', PURPLE, ratio, { width: 2 }),
      ], [1]);
    },
  },

  rangeChop: {
    label: 'Range / Chop', short: 'Range/Chop', category: 'Pattern Recognition',
    description: approx('Range/Chop', 'chop = 100 * (1 - efficiency ratio) over N bars (0 perfectly trending, 100 perfectly ranging/flat); marker at 95 while chop is at or above the range threshold'),
    pane: true,
    inputs: [
      inp.length(14),
      inp.num('threshold', 'Range Threshold', 61.8, { min: 1, max: 99, step: 0.1 }),
    ],
    compute(candles, inputs) {
      const length = len(inputs, 'length', 14);
      const threshold = clamp(num(inputs, 'threshold', 61.8), 1, 99);
      const chop = nulls(candles.length);
      for (let i = length; i < candles.length; i += 1) {
        let path = 0;
        for (let j = i - length + 1; j <= i; j += 1) {
          path += Math.abs(candles[j].close - candles[j - 1].close);
        }
        const net = Math.abs(candles[i].close - candles[i - length].close);
        chop[i] = path === 0 ? 100 : 100 * (1 - net / path);
      }
      const ranging = chop.map((v) => (v != null && v >= threshold ? 95 : null));
      const colors = chop.map((v) => (v == null ? null : v >= threshold ? YELLOW : TEAL));
      return out([
        line('chop', 'Chop', YELLOW, chop, { colors }),
        hist('ranging', 'Ranging', ORANGE, ranging),
      ], [threshold], { minValue: 0, maxValue: 100 });
    },
  },

  rsiStochObOs: {
    label: 'RSI + Stochastic Overbought/Oversold', short: 'RSI+Stoch OB/OS', category: 'Pattern Recognition',
    description: approx('RSI/Stochastic OB-OS', 'RSI and Stochastic %K lines with a combined state marker: 100 when both are overbought, 0 when both are oversold'),
    pane: true,
    inputs: [
      inp.num('rsiLength', 'RSI Length', 14, { min: 1, max: 1000 }),
      inp.num('stochLength', 'Stochastic Length', 14, { min: 1, max: 1000 }),
      inp.num('overbought', 'Overbought', 70, { min: 50, max: 100 }),
      inp.num('oversold', 'Oversold', 30, { min: 0, max: 50 }),
    ],
    compute(candles, inputs) {
      const ob = num(inputs, 'overbought', 70);
      const os = num(inputs, 'oversold', 30);
      const lineRsi = rsi(candles.map((c) => c.close), len(inputs, 'rsiLength', 14));
      const stoch = stochK(candles, len(inputs, 'stochLength', 14));
      const state = nulls(candles.length);
      const colors = nulls(candles.length);
      for (let i = 0; i < candles.length; i += 1) {
        if (lineRsi[i] == null || stoch[i] == null) continue;
        if (lineRsi[i] >= ob && stoch[i] >= ob) { state[i] = 100; colors[i] = RED; }
        else if (lineRsi[i] <= os && stoch[i] <= os) { state[i] = 0; colors[i] = TEAL; }
      }
      return out([
        line('rsi', 'RSI', PURPLE, lineRsi),
        line('stoch', 'Stochastic %K', BLUE, stoch),
        hist('state', 'Combined OB/OS', GRAY, state, { colors }),
      ], [os, ob], { minValue: 0, maxValue: 100 });
    },
  },

  previousCandleOutliers: {
    label: 'Previous Candle Outliers', short: 'Candle Outliers', category: 'Pattern Recognition',
    description: approx('Previous Candle Outliers', 'marker when a bar range exceeds a multiple of the average range of the previous N bars (bullish at the high, bearish at the low), with threshold bands around the previous close'),
    pane: false,
    inputs: [
      inp.length(20, 'Previous Bars'),
      inp.num('multiple', 'Range Multiple', 2.5, { min: 0.1, max: 20, step: 0.1 }),
    ],
    compute(candles, inputs) {
      const length = len(inputs, 'length', 20);
      const multiple = Math.max(0.1, num(inputs, 'multiple', 2.5));
      const avgRange = sma(candles.map((c) => c.high - c.low), length);
      const n = candles.length;
      const upper = nulls(n);
      const lower = nulls(n);
      const bull = nulls(n);
      const bear = nulls(n);
      for (let i = 1; i < n; i += 1) {
        const priorAvg = avgRange[i - 1];
        if (priorAvg == null) continue;
        upper[i] = candles[i - 1].close + multiple * priorAvg;
        lower[i] = candles[i - 1].close - multiple * priorAvg;
        if (candles[i].high - candles[i].low > multiple * priorAvg) {
          if (candles[i].close >= candles[i].open) bull[i] = candles[i].high;
          else bear[i] = candles[i].low;
        }
      }
      return out([
        dash('upperBand', 'Outlier Upper Band', GRAY, upper),
        dash('lowerBand', 'Outlier Lower Band', GRAY, lower),
        hist('bullOutlier', 'Bullish Outlier', TEAL, bull),
        hist('bearOutlier', 'Bearish Outlier', RED, bear),
      ]);
    },
  },

  orb: {
    label: 'Opening Range Breakout', short: 'ORB', category: 'Price Action',
    description: approx('Opening Range Breakout', 'range of the first N bars of the UTC day (running while it forms, then fixed) as top/mid/bottom lines; first close beyond each side after the range completes marks a breakout, once per side per day'),
    pane: false,
    inputs: [inp.num('rangeBars', 'Opening Range Bars', 3, { min: 1, max: 500 })],
    compute(candles, inputs) {
      const states = dayStates(candles, len(inputs, 'rangeBars', 3));
      const top = states.map((s) => s.rangeHigh);
      const bottom = states.map((s) => s.rangeLow);
      const mid = states.map((s) => (s.rangeHigh == null ? null : (s.rangeHigh + s.rangeLow) / 2));
      const breakBull = nulls(candles.length);
      const breakBear = nulls(candles.length);
      let day = null;
      let doneBull = false;
      let doneBear = false;
      candles.forEach((c, i) => {
        const s = states[i];
        if (s.dayKey !== day) { day = s.dayKey; doneBull = false; doneBear = false; }
        if (!s.rangeComplete) return;
        if (!doneBull && c.close > s.rangeHigh) { breakBull[i] = c.close; doneBull = true; }
        if (!doneBear && c.close < s.rangeLow) { breakBear[i] = c.close; doneBear = true; }
      });
      return out([
        line('rangeTop', 'Opening Range Top', RED, top, { width: 2 }),
        dash('rangeMid', 'Opening Range Mid', GRAY, mid),
        line('rangeBottom', 'Opening Range Bottom', TEAL, bottom, { width: 2 }),
        hist('breakBull', 'Bullish Breakout', TEAL, breakBull),
        hist('breakBear', 'Bearish Breakout', RED, breakBear),
      ]);
    },
  },
};
