// Shared pure maths for chart indicators (Altrady/TradingView semantics).
// Every series is aligned to candles; warmup / undefined values are null
// (never NaN) so renderers can emit whitespace points.

export const N = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const clean = (arr) => arr.map((v) => (Number.isFinite(v) ? v : null));

export function sourceSeries(candles, source = 'close') {
  return candles.map((c) => {
    switch (source) {
      case 'open': return c.open;
      case 'high': return c.high;
      case 'low': return c.low;
      case 'hl2': return (c.high + c.low) / 2;
      case 'hlc3': return (c.high + c.low + c.close) / 3;
      case 'ohlc4': return (c.open + c.high + c.low + c.close) / 4;
      case 'hlcc4': return (c.high + c.low + c.close * 2) / 4;
      default: return c.close;
    }
  });
}
export const SOURCE_OPTIONS = ['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'ohlc4', 'hlcc4'];

export function sma(values, period) {
  const p = Math.max(1, Math.round(period));
  const out = new Array(values.length).fill(null);
  let sum = 0; let count = 0;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (v == null || !Number.isFinite(v)) { sum = 0; count = 0; continue; }
    sum += v; count += 1;
    if (count > p) { sum -= values[i - p]; count = p; }
    if (count === p) out[i] = sum / p;
  }
  return out;
}

export function ema(values, period) {
  const p = Math.max(1, Math.round(period));
  const k = 2 / (p + 1);
  const out = new Array(values.length).fill(null);
  let prev = null; let seedSum = 0; let seedCount = 0;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (v == null || !Number.isFinite(v)) continue;
    if (prev == null) {
      seedSum += v; seedCount += 1;
      if (seedCount === p) { prev = seedSum / p; out[i] = prev; }
    } else { prev = v * k + prev * (1 - k); out[i] = prev; }
  }
  return out;
}

// Wilder smoothing (RMA): alpha = 1/period, SMA seed.
export function rma(values, period) {
  const p = Math.max(1, Math.round(period));
  const out = new Array(values.length).fill(null);
  let prev = null; let seedSum = 0; let seedCount = 0;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (v == null || !Number.isFinite(v)) continue;
    if (prev == null) {
      seedSum += v; seedCount += 1;
      if (seedCount === p) { prev = seedSum / p; out[i] = prev; }
    } else { prev = (v + prev * (p - 1)) / p; out[i] = prev; }
  }
  return out;
}

export function wma(values, period) {
  const p = Math.max(1, Math.round(period));
  const denom = (p * (p + 1)) / 2;
  const out = new Array(values.length).fill(null);
  for (let i = p - 1; i < values.length; i += 1) {
    let sum = 0; let ok = true;
    for (let j = 0; j < p; j += 1) {
      const v = values[i - p + 1 + j];
      if (v == null || !Number.isFinite(v)) { ok = false; break; }
      sum += v * (j + 1);
    }
    if (ok) out[i] = sum / denom;
  }
  return out;
}

export function stdev(values, period) {
  const p = Math.max(1, Math.round(period));
  const out = new Array(values.length).fill(null);
  for (let i = p - 1; i < values.length; i += 1) {
    let sum = 0; let ok = true;
    for (let j = i - p + 1; j <= i; j += 1) {
      if (values[j] == null || !Number.isFinite(values[j])) { ok = false; break; }
      sum += values[j];
    }
    if (!ok) continue;
    const mean = sum / p;
    let sq = 0;
    for (let j = i - p + 1; j <= i; j += 1) sq += (values[j] - mean) ** 2;
    out[i] = Math.sqrt(sq / p); // population, TV ta.stdev default
  }
  return out;
}

export function rolling(values, period, fn) {
  const p = Math.max(1, Math.round(period));
  const out = new Array(values.length).fill(null);
  for (let i = p - 1; i < values.length; i += 1) {
    const win = values.slice(i - p + 1, i + 1);
    if (win.some((v) => v == null || !Number.isFinite(v))) continue;
    out[i] = fn(win);
  }
  return out;
}
export const highest = (values, p) => rolling(values, p, (w) => Math.max(...w));
export const lowest = (values, p) => rolling(values, p, (w) => Math.min(...w));
export const sumSeries = (values, p) => rolling(values, p, (w) => w.reduce((a, b) => a + b, 0));

export function change(values, period = 1) {
  return values.map((v, i) => (i >= period && v != null && values[i - period] != null ? v - values[i - period] : null));
}
export function offsetSeries(values, offset = 0) {
  const o = Math.round(offset);
  if (!o) return values.slice();
  return values.map((_, i) => {
    const j = i - o;
    return j >= 0 && j < values.length ? values[j] : null;
  });
}
export const map2 = (a, b, fn) => a.map((v, i) => (v == null || b[i] == null ? null : fn(v, b[i])));
export const map1 = (a, fn) => a.map((v, i) => (v == null ? null : fn(v, i)));

export function trueRange(candles) {
  return candles.map((c, i) => (i === 0
    ? c.high - c.low
    : Math.max(c.high - c.low, Math.abs(c.high - candles[i - 1].close), Math.abs(c.low - candles[i - 1].close))));
}
export const atr = (candles, period = 14) => rma(trueRange(candles), period);

export function rsi(values, period = 14) {
  const p = Math.max(1, Math.round(period));
  const gains = []; const losses = [];
  for (let i = 0; i < values.length; i += 1) {
    if (i === 0 || values[i] == null || values[i - 1] == null) { gains.push(null); losses.push(null); } else {
      const d = values[i] - values[i - 1];
      gains.push(Math.max(d, 0)); losses.push(Math.max(-d, 0));
    }
  }
  const ag = rma(gains.slice(1), p);
  const al = rma(losses.slice(1), p);
  const out = new Array(values.length).fill(null);
  for (let i = 0; i < ag.length; i += 1) {
    if (ag[i] == null || al[i] == null) continue;
    out[i + 1] = al[i] === 0 ? (ag[i] === 0 ? 50 : 100) : 100 - 100 / (1 + ag[i] / al[i]);
  }
  return out;
}

export function stochK(candles, period = 14, source = 'close') {
  const src = sourceSeries(candles, source);
  const hh = highest(candles.map((c) => c.high), period);
  const ll = lowest(candles.map((c) => c.low), period);
  return src.map((v, i) => (hh[i] == null || hh[i] === ll[i] ? (hh[i] == null ? null : 50) : (100 * (v - ll[i])) / (hh[i] - ll[i])));
}

export function linreg(values, period, offset = 0) {
  const p = Math.max(2, Math.round(period));
  const out = new Array(values.length).fill(null);
  const sx = (p * (p - 1)) / 2;
  const sxx = ((p - 1) * p * (2 * p - 1)) / 6;
  const denom = p * sxx - sx * sx;
  for (let i = p - 1; i < values.length; i += 1) {
    let sy = 0; let sxy = 0; let ok = true;
    for (let j = 0; j < p; j += 1) {
      const v = values[i - p + 1 + j];
      if (v == null || !Number.isFinite(v)) { ok = false; break; }
      sy += v; sxy += j * v;
    }
    if (!ok) continue;
    const slope = (p * sxy - sx * sy) / denom;
    const intercept = (sy - slope * sx) / p;
    out[i] = intercept + slope * (p - 1 - offset);
  }
  return out;
}

export function correlation(a, b, period) {
  const p = Math.max(2, Math.round(period));
  const out = new Array(a.length).fill(null);
  for (let i = p - 1; i < a.length; i += 1) {
    let sa = 0; let sb = 0; let ok = true;
    for (let j = i - p + 1; j <= i; j += 1) {
      if (a[j] == null || b[j] == null) { ok = false; break; }
      sa += a[j]; sb += b[j];
    }
    if (!ok) continue;
    const ma = sa / p; const mb = sb / p;
    let num = 0; let da = 0; let db = 0;
    for (let j = i - p + 1; j <= i; j += 1) {
      num += (a[j] - ma) * (b[j] - mb);
      da += (a[j] - ma) ** 2; db += (b[j] - mb) ** 2;
    }
    out[i] = da === 0 || db === 0 ? null : num / Math.sqrt(da * db);
  }
  return out;
}

// Input-definition shorthands used by family registries.
export const inp = {
  length: (def = 14, label = 'Length') => ({ key: 'length', label, type: 'number', def, min: 1, max: 1000, step: 1 }),
  num: (key, label, def, extra = {}) => ({ key, label, type: 'number', def, step: 1, ...extra }),
  source: (def = 'close') => ({ key: 'source', label: 'Source', type: 'select', def, options: SOURCE_OPTIONS }),
  offset: (def = 0) => ({ key: 'offset', label: 'Offset', type: 'number', def, min: -500, max: 500, step: 1 }),
  bool: (key, label, def = false) => ({ key, label, type: 'bool', def }),
  select: (key, label, def, options) => ({ key, label, type: 'select', def, options }),
};
export const S = (key, label, color, data, extra = {}) => ({ key, label, color, data: clean(data), ...extra });
