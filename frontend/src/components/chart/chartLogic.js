// Pure chart logic extracted for unit tests (no DOM / no imports).
// Covers CHART-01/02/06/11/12/14/15/16/17/18/19/20 helpers.

// ── Candle validation [CHART-12] ─────────────────────────────────────────────
export function isValidCandle(c) {
  if (!c) return false;
  const { time, open, high, low, close, volume } = c;
  if (![time, open, high, low, close].every(Number.isFinite)) return false;
  if (time <= 0 || open <= 0 || high <= 0 || low <= 0 || close <= 0) return false;
  if (high < Math.max(open, close) || low > Math.min(open, close) || high < low) return false;
  if (volume != null && (!Number.isFinite(volume) || volume < 0)) return false;
  return true;
}
/** Drop invalid, sort, dedupe (last wins). Returns {candles, dropped}. */
export function validateCandles(list) {
  const byTime = new Map();
  let dropped = 0;
  for (const raw of list || []) {
    const c = raw && {
      time: Math.floor(Number(raw.time)), open: Number(raw.open), high: Number(raw.high),
      low: Number(raw.low), close: Number(raw.close),
      volume: raw.volume == null ? 0 : Number(raw.volume),
    };
    if (!isValidCandle(c)) { dropped += 1; continue; }
    byTime.set(c.time, c);
  }
  return { candles: [...byTime.values()].sort((a, b) => a.time - b.time), dropped };
}

// ── Change detection [CHART-11] ──────────────────────────────────────────────
const candleSig = (c) => (c ? `${c.time}:${c.open}:${c.high}:${c.low}:${c.close}:${c.volume ?? 0}` : '');
export function candlesSignature(list) {
  if (!list?.length) return '';
  return `${list.length}:${list[0].time}:${candleSig(list[list.length - 2])}:${candleSig(list[list.length - 1])}`;
}
export function sameLastCandle(a, b) {
  if (!a || !b) return a === b;
  return a.time === b.time && a.open === b.open && a.high === b.high
    && a.low === b.low && a.close === b.close && (a.volume ?? 0) === (b.volume ?? 0);
}

// ── Generation guard [CHART-01/02] ───────────────────────────────────────────
export function createGenerationGuard() {
  let gen = 0;
  return {
    next() { gen += 1; return gen; },
    current() { return gen; },
    isCurrent(g) { return g === gen; },
  };
}

// ── Range presets by candle time [CHART-20] ──────────────────────────────────
// Frame [fromTime, last] using actual candle timestamps (weekend/gap aware):
// returns logical indices. targetFrom = lastTime - seconds (or YTD Jan 1 UTC).
export function rangeFrame(candles, key, nowMs = Date.now()) {
  const n = candles?.length || 0;
  if (!n) return null;
  if (key === 'ALL') return { from: 0, to: n + 2, fromTime: candles[0].time, toTime: candles[n - 1].time, needsOlder: false };
  const secs = { '1D': 86400, '5D': 5 * 86400, '1M': 30 * 86400, '3M': 90 * 86400, '6M': 180 * 86400, '1Y': 365 * 86400, '5Y': 5 * 365 * 86400 };
  const last = candles[n - 1].time;
  const fromTime = key === 'YTD'
    ? Math.floor(Date.UTC(new Date(nowMs).getUTCFullYear(), 0, 1) / 1000)
    : last - (secs[key] || 86400);
  let lo = 0; let hi = n - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (candles[mid].time < fromTime) lo = mid + 1; else hi = mid; }
  return {
    from: lo, to: n + 6, fromTime: candles[lo].time, toTime: last,
    needsOlder: candles[0].time > fromTime,
    label: `${new Date(candles[lo].time * 1000).toISOString().slice(0, 10)} → ${new Date(last * 1000).toISOString().slice(0, 10)}`,
  };
}

// ── Misc formatting [CHART-15/19] ────────────────────────────────────────────
export function sanitizeFilename(name) {
  return String(name || 'chart').replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, '_').slice(0, 80) || 'chart';
}
/** Significant-digit price precision (not fixed 2dp for all crypto ≥1). */
export function pricePrecision(price, tickSize) {
  const tick = Number(tickSize);
  if (Number.isFinite(tick) && tick > 0) return Math.max(0, Math.min(12, Math.ceil(-Math.log10(tick))));
  const px = Math.abs(Number(price));
  if (!Number.isFinite(px) || px <= 0) return 2;
  if (px >= 10000) return 1;
  if (px >= 100) return 2;
  if (px >= 1) return 4;
  if (px >= 0.01) return 6;
  return Math.min(12, Math.max(7, -Math.floor(Math.log10(px)) + 3));
}
/** Tail window for custom-indicator preview [CHART-09]. */
export function tailCandles(candles, cap = 1000) {
  const list = candles || [];
  return list.length <= cap ? list : list.slice(list.length - cap);
}
export function closedCandleKey(candles, identity) {
  const list = candles || [];
  const closed = list.length > 1 ? list[list.length - 2] : list[0];
  return `${identity}|${closed ? closed.time : 0}|${list.length}`;
}

// ── Drawing helpers [CHART-06/16/17/18/25] ───────────────────────────────────
export const MAX_DRAWINGS_CLIENT = 500;
export function isAllowedImageSrc(src) {
  if (typeof src !== 'string' || !src) return false;
  if (src.startsWith('data:image/')) return src.length <= 256 * 1024 && /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(src);
  return src.startsWith('/') && !src.startsWith('//');
}
/**
 * Classify a stored drawing: 'ok' (new schema), 'legacy' (preserve verbatim),
 * Legacy trendline/brush with [x,y] pixel points cannot be converted without a
 * time/price anchor, so they round-trip in a `legacy` wrapper [CHART-06].
 */
export function classifyDrawing(raw, knownTypes) {
  if (!raw || typeof raw !== 'object') return 'drop';
  if (raw.legacy === true) return 'legacy';
  const pts = Array.isArray(raw.points) ? raw.points : [];
  const pixelPts = pts.length > 0 && pts.every((p) => Array.isArray(p));
  if (pixelPts || !knownTypes.has(String(raw.type || ''))) return 'legacy';
  return 'ok';
}
export function wrapLegacy(raw) {
  if (raw?.legacy === true) return raw;
  return { id: String(raw?.id || `legacy_${Math.random().toString(36).slice(2, 9)}`), type: 'legacy', legacy: true, original: raw };
}
/** Magnet: weak = hovered candle OHLC only; strong = nearest OHLC in radius. */
export function magnetSnap({ mode, price, y, hovered, nearby, priceToY }) {
  if (!mode || mode === 'off') return price;
  const candidates = mode === 'weak'
    ? (hovered ? [hovered.open, hovered.high, hovered.low, hovered.close] : [])
    : (nearby || []).flatMap((c) => [c.open, c.high, c.low, c.close]);
  const radius = mode === 'weak' ? 12 : 24;
  let best = price; let bestDist = Infinity;
  for (const v of candidates) {
    const cy = priceToY(v);
    if (cy == null || !Number.isFinite(cy)) continue;
    const d = Math.abs(cy - y);
    if (d < bestDist) { bestDist = d; best = v; }
  }
  return bestDist <= radius ? best : price;
}
/** Translate points by a candle-index delta + price ratio/delta (no distortion). */
export function translatePoints(points, { indexDelta = 0, times = [], priceDelta = 0, logScale = false, priceRatio = 1 } = {}) {
  const idxOf = (t) => {
    let lo = 0; let hi = times.length - 1;
    if (!times.length) return -1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (times[mid] < t) lo = mid + 1; else hi = mid; }
    return lo;
  };
  return (points || []).map((p) => {
    let time = p.time;
    if (times.length && indexDelta) {
      const i = Math.max(0, Math.min(times.length - 1, idxOf(p.time) + indexDelta));
      time = times[i];
    }
    const price = logScale ? p.price * priceRatio : p.price + priceDelta;
    return { time, price };
  });
}
/** Bars between two times counted in candles, not elapsed seconds. */
export function barsBetween(candles, t1, t2) {
  const list = candles || [];
  if (!list.length) return 0;
  const idx = (t) => {
    let lo = 0; let hi = list.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid].time < t) lo = mid + 1; else hi = mid; }
    return lo;
  };
  return Math.abs(idx(t2) - idx(t1));
}
/** Forecast: deadline first; only candles at/after creation count [CHART-18]. */
export function evaluateForecast({ candles, targetPrice, deadline, createdAt, direction = 'up' }) {
  const list = (candles || []).filter((c) => c.time >= (createdAt || 0));
  const hit = list.find((c) => (direction === 'up' ? c.high >= targetPrice : c.low <= targetPrice));
  if (hit && hit.time <= deadline) return { status: 'SUCCESS', hitTime: hit.time };
  const lastTime = list.length ? list[list.length - 1].time : (createdAt || 0);
  if (lastTime >= deadline) return { status: 'FAILED', hitTime: hit ? hit.time : null };
  return { status: 'PENDING', hitTime: null };
}
/** Anchored VWAP: future anchor / zero volume = unavailable, not fallback. */
export function anchoredVwap(candles, anchorTime) {
  const list = candles || [];
  if (!list.length || anchorTime > list[list.length - 1].time) return { available: false, reason: 'anchor in future', values: [] };
  let pv = 0; let vol = 0; const values = [];
  for (const c of list) {
    if (c.time < anchorTime) { values.push(null); continue; }
    const tp = (c.high + c.low + c.close) / 3;
    pv += tp * (c.volume || 0); vol += c.volume || 0;
    values.push(vol > 0 ? pv / vol : null);
  }
  if (vol <= 0) return { available: false, reason: 'volume unavailable', values };
  return { available: true, values };
}
/** Regression over the fixed anchor window only (stable as history loads). */
export function regressionWindow(candles, t1, t2) {
  const [a, b] = t1 <= t2 ? [t1, t2] : [t2, t1];
  const pts = (candles || []).filter((c) => c.time >= a && c.time <= b);
  if (pts.length < 2) return null;
  const n = pts.length;
  const mx = (n - 1) / 2;
  const my = pts.reduce((s, c) => s + c.close, 0) / n;
  let num = 0; let den = 0;
  pts.forEach((c, i) => { num += (i - mx) * (c.close - my); den += (i - mx) ** 2; });
  const slope = den ? num / den : 0;
  return { slope, intercept: my - slope * mx, count: n, fromTime: pts[0].time, toTime: pts[n - 1].time };
}
/** Long/short position: respect tool direction + click order [CHART-18]. */
export function positionLevels(direction, entry, first, second) {
  const [target, stop] = direction === 'long'
    ? [Math.max(first, second), Math.min(first, second)]
    : [Math.min(first, second), Math.max(first, second)];
  const valid = direction === 'long' ? (target > entry && stop < entry) : (target < entry && stop > entry);
  return { entry, target, stop, valid };
}
/** Ticks only from real tickSize; otherwise null (label points/percent). */
export function tickCount(priceDiff, tickSize) {
  const tick = Number(tickSize);
  if (!Number.isFinite(tick) || tick <= 0) return null;
  return Math.round(Math.abs(priceDiff) / tick);
}
/** Annotation scale with zoom, clamped [CHART-25]. */
export function annotationScale(barSpacing, base = 7) {
  const s = Number(barSpacing) / base;
  return Number.isFinite(s) ? Math.max(0.6, Math.min(2.5, s)) : 1;
}
/** Near-zero volume detection for forex badge [CHART-24]. */
export function volumeUnreliable(candles, isForex) {
  if (isForex) return true;
  const list = (candles || []).slice(-100);
  if (!list.length) return false;
  return list.filter((c) => !(c.volume > 0)).length / list.length > 0.8;
}
