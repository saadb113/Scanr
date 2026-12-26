'use strict';

/**
 * Smart Money Concepts (SMC / ICT) detectors.
 *
 * Every detector is a causal, single-pass stream over closed candles:
 *   - a value at bar i is computed ONLY from bars 0..i (never from the future);
 *   - blocks that need confirmation (Order Blocks, swing pivots, BOS/CHoCH) only
 *     report at the bar where the needed follow-through candles have closed;
 *   - the returned `series` arrays are aligned to the candle array (index i == bar i),
 *     so the Indicator Builder can draw them and strategy blocks can read the last bar.
 *
 * Internal definitions (documented so the UI help text and tests agree):
 *   FVG  : bullish when high[i-2] < low[i]; zone = [high[i-2], low[i]] starting at bar i-1.
 *          bearish when low[i-2] > high[i]; zone = [high[i], low[i-2]] starting at bar i-1.
 *          Mitigation when price retraces Fill threshold % into the zone (100 = full fill).
 *   OB   : the last opposing candle before an impulse: bearish candle + close[i+L]-close[i] >= ATR*mult
 *          is a bullish OB; bullish candle + close[i]-close[i+L] >= ATR*mult is a bearish OB.
 *          Confirmed only at bar i+L (the confirmation bar). Mitigation = wick touch (default)
 *          or close through the far side of the zone.
 *   Swing: pivot with `strength` bars on each side, confirmed `strength` bars after the pivot.
 *          Close above the last confirmed swing high while non-bearish -> BOS bullish (bias bullish);
 *          while bearish -> CHoCH bullish (bias flips bullish). Mirror for lows.
 *   Sweep: high > last confirmed swing high and close < that high (bearish sweep);
 *          low < last confirmed swing low and close > that low (bullish sweep).
 *   P/D  : middle of last confirmed swing range = equilibrium. Close above midpoint (+ band) is
 *          premium, below (- band) is discount, inside the band is equilibrium.
 */

const DEFAULTS = {
  fvg: { minGapMode: 'atr', minGap: 0.1, atrPeriod: 14, fillPct: 100, maxZones: 20 },
  ob: { impulseMult: 1.5, lookaheadBars: 2, atrPeriod: 14, mitigationMode: 'wick', maxZones: 20 },
  swing: { strength: 2, structureLookback: 5 },
};

function clampInt(v, min, max, fallback) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function normCandles(rawCandles) {
  return (Array.isArray(rawCandles) ? rawCandles : [])
    .map((c) => ({
      time: Number(c.time),
      open: Number(c.open),
      high: Number(c.high),
      low: Number(c.low),
      close: Number(c.close),
      volume: Number(c.volume) || 0,
    }))
    .filter((c) => Number.isFinite(c.time) && Number.isFinite(c.high) && Number.isFinite(c.low) && Number.isFinite(c.close));
}

// Wilder ATR aligned to bars (null until `period` bars of range exist).
function atrArray(candles, period) {
  const p = Math.max(1, Math.round(Number(period) || 14));
  const n = candles.length;
  const out = new Array(n).fill(null);
  if (n < p + 1) return out;
  const tr = new Array(n).fill(0);
  for (let i = 0; i < n; i += 1) {
    const c = candles[i];
    if (i === 0) tr[i] = c.high - c.low;
    else {
      const pc = candles[i - 1].close;
      tr[i] = Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
    }
  }
  let sum = 0;
  for (let i = 1; i <= p; i += 1) sum += tr[i];
  let atr = sum / p;
  out[p] = atr;
  for (let i = p + 1; i < n; i += 1) {
    atr = (atr * (p - 1) + tr[i]) / p;
    out[i] = atr;
  }
  return out;
}

const zeros = (n) => new Array(n).fill(0);

// ── Fair Value Gap ──────────────────────────────────────────────────────
function detectFVG(rawCandles, params = {}) {
  const c = normCandles(rawCandles);
  const n = c.length;
  const p = { ...DEFAULTS.fvg, ...params };
  const fill = Math.min(100, Math.max(1, Number(p.fillPct) || 100));
  const maxZones = clampInt(p.maxZones, 1, 500, 20);
  const atrPeriod = clampInt(p.atrPeriod, 1, 500, 14);
  const minGap = Math.max(0, Number(p.minGap) || 0);
  const mode = p.minGapMode === 'percent' ? 'percent' : 'atr';
  const atr = atrArray(c, atrPeriod);
  const series = {
    enterBull: zeros(n), enterBear: zeros(n),
    mitigatedBull: zeros(n), mitigatedBear: zeros(n),
    createdBull: zeros(n), createdBear: zeros(n),
    activeBull: zeros(n), activeBear: zeros(n),
  };
  const zones = [];
  const active = [];
  let seq = 0;
  for (let i = 0; i < n; i += 1) {
    const bar = c[i];
    // 1) Existing zones react to this bar.
    for (let k = active.length - 1; k >= 0; k -= 1) {
      const z = active[k];
      const touches = bar.low <= z.topPrice && bar.high >= z.bottomPrice;
      if (touches) {
        if (z.direction === 'bullish') series.enterBull[i] = 1;
        else series.enterBear[i] = 1;
      }
      const range = z.topPrice - z.bottomPrice;
      let hit = false;
      if (z.direction === 'bullish') {
        const trigger = z.topPrice - range * (fill / 100);
        hit = bar.low <= trigger;
      } else {
        const trigger = z.bottomPrice + range * (fill / 100);
        hit = bar.high >= trigger;
      }
      if (hit) {
        z.status = 'mitigated';
        z.mitigatedAtBar = i;
        z.mitigatedAtTime = bar.time;
        if (z.direction === 'bullish') series.mitigatedBull[i] = 1;
        else series.mitigatedBear[i] = 1;
        active.splice(k, 1);
      }
    }
    // 2) Detect a new 3-candle gap that completes on this bar.
    if (i >= 2) {
      const a = c[i - 2];
      const mid = c[i - 1];
      const bullGap = a.high < bar.low;
      const bearGap = a.low > bar.high;
      if (bullGap || bearGap) {
        const top = bullGap ? bar.low : a.low;
        const bottom = bullGap ? a.high : bar.high;
        const gap = top - bottom;
        let sizeOk = gap > 0;
        if (sizeOk && minGap > 0) {
          if (mode === 'percent') sizeOk = bar.close !== 0 && ((gap / Math.abs(bar.close)) * 100) >= minGap;
          // ATR warm-up discipline: when ATR is not ready yet, reject the gap
          // (same as Order Blocks, which skip creation until ATR is available).
          else sizeOk = atr[i] != null ? gap >= atr[i] * minGap : false;
        }
        if (sizeOk) {
          seq += 1;
          const z = {
            id: `fvg-${seq}`,
            kind: 'fvg',
            direction: bullGap ? 'bullish' : 'bearish',
            topPrice: top,
            bottomPrice: bottom,
            startBar: i - 1,
            startTime: mid.time,
            createdBar: i,
            createdTime: bar.time,
            status: 'active',
            mitigatedAtBar: null,
            mitigatedAtTime: null,
            expiredAtBar: null,
            expiredAtTime: null,
            label: bullGap ? 'Bullish FVG' : 'Bearish FVG',
          };
          zones.push(z);
          active.push(z);
          if (bullGap) series.createdBull[i] = 1;
          else series.createdBear[i] = 1;
          while (active.length > maxZones) {
            const old = active.shift();
            old.status = 'expired';
            old.expiredAtBar = i;
            old.expiredAtTime = bar.time;
          }
        }
      }
    }
    let ab = 0;
    let ae = 0;
    for (const z of active) { if (z.direction === 'bullish') ab += 1; else ae += 1; }
    series.activeBull[i] = ab;
    series.activeBear[i] = ae;
  }
  return { candles: c, zones, series };
}

// ── Order Blocks ────────────────────────────────────────────────────────
function detectOrderBlocks(rawCandles, params = {}) {
  const c = normCandles(rawCandles);
  const n = c.length;
  const p = { ...DEFAULTS.ob, ...params };
  const impulseMult = Math.max(0, Number(p.impulseMult) || 0);
  const L = clampInt(p.lookaheadBars, 1, 20, 2);
  const atrPeriod = clampInt(p.atrPeriod, 1, 500, 14);
  const maxZones = clampInt(p.maxZones, 1, 500, 20);
  const mode = p.mitigationMode === 'close' ? 'close' : 'wick';
  const atr = atrArray(c, atrPeriod);
  const series = {
    enterBull: zeros(n), enterBear: zeros(n),
    mitigatedBull: zeros(n), mitigatedBear: zeros(n),
    confirmedBull: zeros(n), confirmedBear: zeros(n),
    activeBull: zeros(n), activeBear: zeros(n),
  };
  const zones = [];
  const active = [];
  let seq = 0;

  const mitigatedAt = (z, j) => {
    const bar = c[j];
    if (z.direction === 'bullish') return mode === 'close' ? bar.close < z.bottomPrice : bar.low <= z.topPrice;
    return mode === 'close' ? bar.close > z.topPrice : bar.high >= z.bottomPrice;
  };

  for (let i = 0; i < n; i += 1) {
    const bar = c[i];
    // 1) Zones confirmed on earlier bars react to this bar.
    for (let k = active.length - 1; k >= 0; k -= 1) {
      const z = active[k];
      if (bar.low <= z.topPrice && bar.high >= z.bottomPrice) {
        if (z.direction === 'bullish') series.enterBull[i] = 1;
        else series.enterBear[i] = 1;
      }
      if (mitigatedAt(z, i)) {
        z.status = 'mitigated';
        z.mitigatedAtBar = i;
        z.mitigatedAtTime = bar.time;
        if (z.direction === 'bullish') series.mitigatedBull[i] = 1;
        else series.mitigatedBear[i] = 1;
        active.splice(k, 1);
      }
    }
    // 2) Confirm the candle formed L bars ago using only bars up to i.
    const ci = i - L;
    if (ci >= 0 && atr[ci] != null) {
      const k = c[ci];
      const threshold = atr[ci] * impulseMult;
      if (threshold > 0) {
        const move = bar.close - k.close;
        const bearCandle = k.close < k.open;
        const bullCandle = k.close > k.open;
        let dir = null;
        if (bearCandle && move >= threshold) dir = 'bullish';
        else if (bullCandle && -move >= threshold) dir = 'bearish';
        if (dir) {
          const z = {
            id: `ob-${(seq += 1)}`,
            kind: 'ob',
            direction: dir,
            topPrice: k.high,
            bottomPrice: k.low,
            startBar: ci,
            startTime: k.time,
            createdBar: i,
            createdTime: bar.time,
            status: 'active',
            mitigatedAtBar: null,
            mitigatedAtTime: null,
            expiredAtBar: null,
            expiredAtTime: null,
            label: dir === 'bullish' ? 'Bullish OB' : 'Bearish OB',
          };
          // The zone is born active at the confirmation bar; mitigation is only
          // evaluated on bars AFTER confirmation (the impulse candle leaving the
          // zone is not a return into it).
          zones.push(z);
          if (dir === 'bullish') series.confirmedBull[i] += 1;
          else series.confirmedBear[i] += 1;
          active.push(z);
          while (active.length > maxZones) {
            const old = active.shift();
            old.status = 'expired';
            old.expiredAtBar = i;
            old.expiredAtTime = bar.time;
          }
        }
      }
    }
    let ab = 0;
    let ae = 0;
    for (const z of active) { if (z.direction === 'bullish') ab += 1; else ae += 1; }
    series.activeBull[i] = ab;
    series.activeBear[i] = ae;
  }
  return { candles: c, zones, series };
}

// ── Swing Structure (BOS / CHoCH / bias) ────────────────────────────────
function detectSwingStructure(rawCandles, params = {}) {
  const c = normCandles(rawCandles);
  const n = c.length;
  const p = { ...DEFAULTS.swing, ...params };
  const strength = clampInt(p.strength, 1, 10, 2);
  const lookback = clampInt(p.structureLookback, 1, 50, 5);
  const series = {
    bias: new Array(n).fill('neutral'),
    biasValue: zeros(n),
    lastHigh: new Array(n).fill(null),
    lastLow: new Array(n).fill(null),
    swingHigh: new Array(n).fill(null),
    swingLow: new Array(n).fill(null),
    bosBull: zeros(n), bosBear: zeros(n),
    chochBull: zeros(n), chochBear: zeros(n),
  };
  const swings = [];
  let lastHigh = null;
  let lastLow = null;
  let bias = 'neutral';
  for (let i = 0; i < n; i += 1) {
    // 1) Confirm a pivot `strength` bars back (its right side is now closed).
    const j = i - strength;
    if (j >= strength) {
      const pivot = c[j];
      let isHigh = true;
      let isLow = true;
      for (let k = j - strength; k <= j + strength; k += 1) {
        if (k === j) continue;
        if (c[k].high >= pivot.high) isHigh = false;
        if (c[k].low <= pivot.low) isLow = false;
        if (!isHigh && !isLow) break;
      }
      if (isHigh) {
        lastHigh = { barIndex: j, time: pivot.time, price: pivot.high };
        swings.push({ kind: 'high', ...lastHigh });
        series.swingHigh[i] = pivot.high;
      }
      if (isLow) {
        lastLow = { barIndex: j, time: pivot.time, price: pivot.low };
        swings.push({ kind: 'low', ...lastLow });
        series.swingLow[i] = pivot.low;
      }
      while (swings.length > lookback) swings.shift();
    }
    // 2) Close breaking the most recent confirmed swing = BOS (continuation) or CHoCH (flip).
    if (i > 0) {
      const prevClose = c[i - 1].close;
      const close = c[i].close;
      if (lastHigh && prevClose <= lastHigh.price && close > lastHigh.price) {
        if (bias === 'bearish') series.chochBull[i] = 1;
        else series.bosBull[i] = 1;
        bias = 'bullish';
      }
      if (lastLow && prevClose >= lastLow.price && close < lastLow.price) {
        if (bias === 'bullish') series.chochBear[i] = 1;
        else series.bosBear[i] = 1;
        bias = 'bearish';
      }
    }
    series.bias[i] = bias;
    series.biasValue[i] = bias === 'bullish' ? 1 : bias === 'bearish' ? -1 : 0;
    series.lastHigh[i] = lastHigh ? lastHigh.price : null;
    series.lastLow[i] = lastLow ? lastLow.price : null;
  }
  return { candles: c, series, swings };
}

// ── Liquidity Sweep (needs a structure result) ──────────────────────────
function detectLiquiditySweep(candles, structure, _params = {}) {
  const c = candles || [];
  const n = c.length;
  const s = structure?.series || {};
  const sweepBull = zeros(n);
  const sweepBear = zeros(n);
  for (let i = 0; i < n; i += 1) {
    const bar = c[i];
    const lastLow = s.lastLow?.[i];
    const lastHigh = s.lastHigh?.[i];
    if (lastLow != null && bar.low < lastLow && bar.close > lastLow) sweepBull[i] = 1;
    if (lastHigh != null && bar.high > lastHigh && bar.close < lastHigh) sweepBear[i] = 1;
  }
  return { candles: c, series: { sweepBull, sweepBear } };
}

// ── Premium / Discount (needs a structure result) ───────────────────────
function detectPremiumDiscount(candles, structure, params = {}) {
  const c = candles || [];
  const n = c.length;
  const want = ['premium', 'discount', 'equilibrium'].includes(params.zone) ? params.zone : 'premium';
  const bandPct = Math.min(100, Math.max(0, Number(params.equilibriumBand ?? 5)));
  const s = structure?.series || {};
  const zones = new Array(n).fill('none');
  const match = zeros(n);
  for (let i = 0; i < n; i += 1) {
    const hi = s.lastHigh?.[i];
    const lo = s.lastLow?.[i];
    if (hi == null || lo == null || !(hi > lo)) continue;
    const range = hi - lo;
    const eq = lo + range * 0.5;
    const half = range * (bandPct / 100) / 2;
    const price = c[i].close;
    let z = 'equilibrium';
    if (price > eq + half) z = 'premium';
    else if (price < eq - half) z = 'discount';
    zones[i] = z;
    if (z === want) match[i] = 1;
  }
  return { candles: c, series: { zone: zones, match } };
}

// ── Strategy Builder evaluation (last closed bar) ───────────────────────

function fnv(parts) {
  let h = 2166136261;
  for (const part of parts) {
    const s = String(part);
    for (let i = 0; i < s.length; i += 1) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    h ^= 31;
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function candlesSignature(c) {
  const n = c.length;
  const parts = [n, c[0]?.time, c[n - 1]?.time, c[n - 1]?.close, c[n - 1]?.high, c[n - 1]?.low];
  let acc = 0;
  for (let i = 0; i < n; i += Math.max(1, Math.floor(n / 24))) acc = (acc * 31 + (Number(c[i].close) || 0)) % 1e12;
  parts.push(acc.toFixed(4));
  return fnv(parts);
}

const detectCache = new Map();
const DETECT_CACHE_MAX = 120;

function cachedDetect(kind, c, params) {
  const key = `${kind}|${candlesSignature(c)}|${JSON.stringify(params)}`;
  const hit = detectCache.get(key);
  if (hit) return hit;
  let value;
  if (kind === 'fvg') value = detectFVG(c, params);
  else if (kind === 'ob') value = detectOrderBlocks(c, params);
  else if (kind === 'swing') value = detectSwingStructure(c, params);
  else value = null;
  detectCache.set(key, value);
  if (detectCache.size > DETECT_CACHE_MAX) {
    const oldest = detectCache.keys().next().value;
    detectCache.delete(oldest);
  }
  return value;
}

function clearSmcCache() { detectCache.clear(); }

function fvgParamsFrom(p = {}) {
  return {
    minGapMode: p.minGapMode === 'percent' ? 'percent' : 'atr',
    minGap: Math.max(0, Number(p.minGap ?? 0.1)),
    fillPct: Math.min(100, Math.max(1, Number(p.fillPct ?? 100))),
    atrPeriod: clampInt(p.atrPeriod, 1, 500, 14),
    maxZones: clampInt(p.maxZones, 1, 500, 20),
  };
}

function obParamsFrom(p = {}) {
  return {
    impulseMult: Math.max(0, Number(p.impulseMult ?? 1.5)),
    lookaheadBars: clampInt(p.confirmBars ?? p.lookaheadBars, 1, 20, 2),
    mitigationMode: p.mitigationMode === 'close' ? 'close' : 'wick',
    atrPeriod: clampInt(p.atrPeriod, 1, 500, 14),
    maxZones: clampInt(p.maxZones, 1, 500, 20),
  };
}

function swingParamsFrom(p = {}) {
  return {
    strength: clampInt(p.strength, 1, 10, 2),
    structureLookback: clampInt(p.structureLookback, 1, 50, 5),
  };
}

function countCompare(value, condition, count) {
  switch (condition) {
    case '>=': return value >= count;
    case '>': return value > count;
    case '<=': return value <= count;
    case '<': return value < count;
    case '=': return value === count;
    default: return value >= count;
  }
}

function dirPick(direction, bull, bear) {
  if (direction === 'bearish') return Boolean(bear);
  return Boolean(bull);
}

function dirLabel(direction) {
  return direction === 'bearish' ? 'bearish' : direction === 'bullish' ? 'bullish' : 'both';
}

/**
 * Evaluate one Strategy Builder SMC block on the latest bar of `rawCandles`.
 * Returns { result: boolean, detail: string }; never throws for bad data.
 */
function evaluateStrategyBlock(block, rawCandles) {
  const c = normCandles(rawCandles);
  const n = c.length;
  const p = block?.params || {};
  if (n < 3) return { result: false, detail: 'not enough candles' };
  const last = n - 1;
  const direction = p.direction || 'bullish';
  try {
    switch (block.type) {
      case 'SMC_FVG_PRICE':
      case 'SMC_FVG_MITIGATED':
      case 'SMC_FVG_COUNT': {
        const fp = fvgParamsFrom(p);
        const d = cachedDetect('fvg', c, fp);
        if (block.type === 'SMC_FVG_PRICE') {
          const ok = dirPick(direction, d.series.enterBull[last], d.series.enterBear[last]);
          return { result: ok, detail: `price ${ok ? 'inside' : 'not in'} active ${dirLabel(direction)} FVG` };
        }
        if (block.type === 'SMC_FVG_MITIGATED') {
          const ok = dirPick(direction, d.series.mitigatedBull[last], d.series.mitigatedBear[last]);
          return { result: ok, detail: `FVG ${dirLabel(direction)} ${ok ? 'mitigated' : 'not mitigated'}` };
        }
        const activeBull = d.series.activeBull[last] || 0;
        const activeBear = d.series.activeBear[last] || 0;
        const count = direction === 'both' ? activeBull + activeBear : direction === 'bearish' ? activeBear : activeBull;
        const want = Math.max(0, Math.round(Number(p.count ?? 1)));
        const ok = countCompare(count, p.condition || '>=', want);
        return { result: ok, detail: `${count} active ${dirLabel(direction)} FVG zone(s) ${p.condition || '>='} ${want}` };
      }
      case 'SMC_PRICE_IN_OB':
      case 'SMC_OB_MITIGATED':
      case 'SMC_OB_CONFIRMED': {
        const op = obParamsFrom(p);
        const d = cachedDetect('ob', c, op);
        if (block.type === 'SMC_PRICE_IN_OB') {
          const ok = dirPick(direction, d.series.enterBull[last], d.series.enterBear[last]);
          return { result: ok, detail: `price ${ok ? 'inside' : 'not in'} active ${dirLabel(direction)} OB` };
        }
        if (block.type === 'SMC_OB_MITIGATED') {
          const ok = dirPick(direction, d.series.mitigatedBull[last], d.series.mitigatedBear[last]);
          return { result: ok, detail: `OB ${dirLabel(direction)} ${ok ? 'mitigated' : 'not mitigated'}` };
        }
        const ok = dirPick(direction, d.series.confirmedBull[last], d.series.confirmedBear[last]);
        return { result: ok, detail: `OB ${dirLabel(direction)} ${ok ? 'confirmed' : 'not confirmed'}` };
      }
      case 'SMC_BOS':
      case 'SMC_CHOCH':
      case 'SMC_STRUCTURE_BIAS':
      case 'SMC_LIQUIDITY_SWEEP':
      case 'SMC_PREMIUM_DISCOUNT': {
        const sp = swingParamsFrom(p);
        const s = cachedDetect('swing', c, sp);
        if (block.type === 'SMC_BOS') {
          const ok = dirPick(direction, s.series.bosBull[last], s.series.bosBear[last]);
          return { result: ok, detail: `BOS ${dirLabel(direction)} ${ok ? 'fired' : 'no'}` };
        }
        if (block.type === 'SMC_CHOCH') {
          const ok = dirPick(direction, s.series.chochBull[last], s.series.chochBear[last]);
          return { result: ok, detail: `CHoCH ${dirLabel(direction)} ${ok ? 'fired' : 'no'}` };
        }
        if (block.type === 'SMC_STRUCTURE_BIAS') {
          const want = ['bullish', 'bearish', 'neutral'].includes(p.bias) ? p.bias : 'bullish';
          const now = s.series.bias[last] || 'neutral';
          return { result: now === want, detail: `structure bias ${now} (want ${want})` };
        }
        if (block.type === 'SMC_LIQUIDITY_SWEEP') {
          const sw = detectLiquiditySweep(c, s).series;
          const ok = dirPick(direction, sw.sweepBull[last], sw.sweepBear[last]);
          return { result: ok, detail: `liquidity sweep ${dirLabel(direction)} ${ok ? 'detected' : 'no'}` };
        }
        const zone = ['premium', 'discount', 'equilibrium'].includes(p.zone) ? p.zone : 'premium';
        const pd = detectPremiumDiscount(c, s, { zone, equilibriumBand: p.equilibriumBand ?? 5 });
        const ok = pd.series.match[last] === 1;
        return { result: ok, detail: `price zone ${pd.series.zone[last]} (want ${zone})` };
      }
      default:
        return { result: false, detail: 'unknown SMC block' };
    }
  } catch (err) {
    return { result: false, detail: `SMC error: ${err.message}` };
  }
}

module.exports = {
  DEFAULTS,
  atrArray,
  detectFVG,
  detectOrderBlocks,
  detectSwingStructure,
  detectLiquiditySweep,
  detectPremiumDiscount,
  evaluateStrategyBlock,
  fvgParamsFrom,
  obParamsFrom,
  swingParamsFrom,
  candlesSignature,
  clearSmcCache,
};
