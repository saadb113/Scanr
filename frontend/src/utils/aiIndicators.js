// Pure AI-analysis indicator/timeframe logic (unit-tested). [SCAN-12/14]

export function calcRSI(arr, p = 14) {
  const out = new Array(arr.length).fill(null);
  if (arr.length < p + 1) return out;
  let g = 0, l = 0;
  for (let i = 1; i <= p; i++) { const d = arr[i] - arr[i - 1]; if (d > 0) g += d; else l -= d; }
  let ag = g / p, al = l / p;
  out[p] = al === 0 ? (ag === 0 ? 50 : 100) : 100 - 100 / (1 + ag / al);
  for (let i = p + 1; i < arr.length; i++) {
    const d = arr[i] - arr[i - 1];
    ag = (ag * (p - 1) + Math.max(d, 0)) / p;
    al = (al * (p - 1) + Math.max(-d, 0)) / p;
    out[i] = al === 0 ? (ag === 0 ? 50 : 100) : 100 - 100 / (1 + ag / al);
  }
  return out;
}
// EMA seeded with SMA of first `p` non-null values; null during warmup so
// prompt values are never warmup artefacts. [SCAN-12]
export function calcEMA(v, p) {
  const out = v.map(() => null);
  const start = v.findIndex((x) => x != null && Number.isFinite(x));
  if (start < 0 || v.length - start < p) return out;
  const k = 2 / (p + 1);
  let ema = v.slice(start, start + p).reduce((a, b) => a + b, 0) / p;
  out[start + p - 1] = ema;
  for (let i = start + p; i < v.length; i++) {
    if (v[i] == null) continue;
    ema = v[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}
export function calcMACD(c, f = 12, s = 26, sig = 9) {
  const ef = calcEMA(c, f), es = calcEMA(c, s);
  const ml = c.map((_, i) => (ef[i] != null && es[i] != null ? ef[i] - es[i] : null));
  const sl = calcEMA(ml, sig);
  return { macd: ml, signal: sl };
}

// Explicit timeframe vocabulary map for every UI option; unmapped values
// are rejected instead of passed through to a backend that mislabels them.
// [SCAN-12]
const AI_TF_MAP = {
  1: '1m', 3: '3m', 5: '5m', 15: '15m', 30: '30m', 60: '1h', 120: '2h', 240: '4h',
  D: '1d', W: '1w', M: '1M',
  '1m': '1m', '3m': '3m', '5m': '5m', '15m': '15m', '30m': '30m',
  '1h': '1h', '2h': '2h', '4h': '4h', '1d': '1d', '1w': '1w', '1M': '1M',
};
const FOREX_TFS = new Set(['1m', '5m', '15m', '30m', '1h', '2h', '4h', '1d', '1w']);
export function mapAiTimeframe(tf, assetClass = 'crypto') {
  const mapped = AI_TF_MAP[String(tf ?? '').trim()] || AI_TF_MAP[String(tf ?? '').trim().toLowerCase()];
  if (!mapped) throw new Error(`Unsupported timeframe "${tf}" for AI analysis.`);
  if (assetClass === 'forex' && !FOREX_TFS.has(mapped)) {
    throw new Error(`Timeframe "${tf}" is not available for forex AI analysis.`);
  }
  return mapped;
}

