'use strict';
// Server-side validation for chart drawings + prefs [CHART-05, CHART-17, CHART-19].
// Pure functions so they are unit-testable without Mongo/Express.

const MAX_DRAWINGS = 500;
const MAX_DRAWINGS_BYTES = 512 * 1024;
const MAX_POINTS = 1500;
const MAX_TEXT = 500;
const MAX_DATA_IMAGE = 256 * 1024;

// Known drawing types (mirrors frontend drawingTemplates TOOL_SPECS, minus
// cursor-only tools). Legacy types are preserved separately, never validated here.
const DRAWING_TYPES = new Set(('trend ray infoLine extendedLine trendAngle hline horizontalRayLine vline crossLine '
  + 'horizontalSegment verticalRayLine verticalSegment priceLine parallelChannel regressionTrend flatBottom '
  + 'disjointAngle priceChannelLine parallelStraightLine pitchfork schiffPitchfork modifiedSchiffPitchfork '
  + 'insidePitchfork fib fibonacciExtension fibonacciLine fibTimeZone fibonacciSpeedResistanceFan trendBasedFibTime '
  + 'fibonacciCircle fibonacciSpiral fibSpeedResistanceArcs fibWedge pitchfan tvGannBox gannSquareFixed gannSquare '
  + 'gannFan xabcd cypherPattern headAndShoulders abcd trianglePattern threeDrives fiveWaves threeWaves '
  + 'elliottTriangleWave elliottDoubleCombo elliottTripleCombo eightWaves anyWaves cyclicLines timeCycles sineLine '
  + 'longPosition shortPosition forecast barsPattern ghostFeed projection anchoredVwap fixedRangeVolumeProfile '
  + 'priceRange dateRange dateAndPriceRange brush highlighter arrowMarker arrow arrowMarkUp arrowMarkDown '
  + 'arrowMarkLeft arrowMarkRight rect rotatedRectangle path circle ellipse polyline triangle arc curve doubleCurve '
  + 'parallelogram text anchoredText note anchoredNote callout comment priceLabel priceNote signpost flagMark '
  + 'balloon pin table image measure emojiThumbUp emojiThumbDown emojiStar emojiHeart emojiIdea emojiWarning '
  + 'emojiRocket emojiFire').split(' '));

const HEX_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

function isPlainObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }

// Image drawings: same-origin paths or capped data images only [CHART-17].
function isAllowedImageSrc(src) {
  if (typeof src !== 'string' || !src) return false;
  if (src.startsWith('data:image/')) return src.length <= MAX_DATA_IMAGE && /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(src);
  if (src.startsWith('/') && !src.startsWith('//')) return src.length <= 2048;
  return false; // external http(s) blocked (tracking / mixed content)
}

function validateDrawing(d) {
  if (!isPlainObject(d)) return 'drawing must be an object';
  if (d.legacy === true) {
    // Preserved legacy item [CHART-06]: bounded verbatim round-trip only.
    try { if (JSON.stringify(d).length > 65536) return 'legacy drawing too large'; } catch { return 'legacy drawing not serializable'; }
    return null;
  }
  if (!DRAWING_TYPES.has(d.type)) return `unknown drawing type: ${String(d.type).slice(0, 40)}`;
  if (d.id != null && (typeof d.id !== 'string' || d.id.length > 64)) return 'invalid drawing id';
  if (!Array.isArray(d.points) || d.points.length < 1 || d.points.length > MAX_POINTS) return 'invalid points';
  for (const p of d.points) {
    if (!isPlainObject(p)) return 'point must be an object';
    const { time, price } = p;
    if (!Number.isFinite(time) || time < 0 || time > 4102444800) return 'point time out of bounds'; // <2100
    if (!Number.isFinite(price) || price <= 0 || price > 1e12) return 'point price out of bounds';
  }
  if (d.text != null && (typeof d.text !== 'string' || d.text.length > MAX_TEXT)) return 'text too long';
  if (d.color != null && !HEX_RE.test(String(d.color))) return 'invalid color';
  if (d.textColor != null && !HEX_RE.test(String(d.textColor))) return 'invalid textColor';
  if (d.width != null && (!Number.isFinite(d.width) || d.width < 1 || d.width > 8)) return 'invalid width';
  if (d.fontSize != null && (!Number.isFinite(d.fontSize) || d.fontSize < 6 || d.fontSize > 72)) return 'invalid fontSize';
  if (d.lineStyle != null && !['solid', 'dashed', 'dotted'].includes(d.lineStyle)) return 'invalid lineStyle';
  if (d.createdAt != null && !Number.isFinite(d.createdAt)) return 'invalid createdAt';
  // Any URL-ish field other than an allowed image src is rejected.
  for (const [k, v] of Object.entries(d)) {
    if (typeof v === 'string' && /^(https?:)?\/\//i.test(v)) return `external URL not allowed in ${k}`;
  }
  if (d.type === 'image') {
    const src = d.src || d.url || d.text;
    if (src && !isAllowedImageSrc(String(src))) return 'image source not allowed (same-origin or capped data image only)';
  }
  return null;
}

function validateDrawings(objs) {
  if (!Array.isArray(objs)) return { error: 'objs must be an array' };
  if (objs.length > MAX_DRAWINGS) return { error: `too many drawings (max ${MAX_DRAWINGS})` };
  let bytes;
  try { bytes = Buffer.byteLength(JSON.stringify(objs), 'utf8'); } catch { return { error: 'objs not serializable' }; }
  if (bytes > MAX_DRAWINGS_BYTES) return { error: 'drawings payload too large' };
  for (const d of objs) {
    const err = validateDrawing(d);
    if (err) return { error: err };
  }
  return { ok: true, objs };
}

// Venue-scoped key [CHART-05]: exchange+category+mode. Legacy keys (bare symbol)
// are read as the previously-implicit venue and migrated on write by caller.
function drawingVenueKey({ exchange, category, testnet } = {}) {
  const ex = String(exchange || 'binance').toLowerCase();
  const cat = String(category || 'linear').toLowerCase();
  if (!/^[a-z0-9_-]{1,24}$/.test(ex) || !/^[a-z0-9_-]{1,24}$/.test(cat)) return null;
  return `${ex}:${cat}:${testnet ? 'demo' : 'live'}`;
}
function drawingStoreKey(sym, venue) { return venue ? `${venue}|${sym}` : sym; }

// Optimistic concurrency: stored entry may be legacy array or {objs,version}.
function unwrapEntry(entry) {
  if (Array.isArray(entry)) return { objs: entry, version: 0 };
  if (isPlainObject(entry) && Array.isArray(entry.objs)) return { objs: entry.objs, version: Number(entry.version) || 0 };
  return { objs: [], version: 0 };
}
function checkVersion(entry, baseVersion) {
  const { version } = unwrapEntry(entry);
  if (baseVersion == null) return { ok: true, version }; // legacy client: last-writer, still validated
  if (!Number.isInteger(baseVersion) || baseVersion < 0) return { error: 'invalid baseVersion' };
  if (baseVersion !== version) return { conflict: true, version };
  return { ok: true, version };
}

// ── Prefs [CHART-19] ──────────────────────────────────────────────────────────
const TF_RE = /^(1m|5m|15m|30m|1h|4h|1d)$/;
const CHART_TYPES = new Set(['ohlc', 'candle_solid', 'candle_up_stroke', 'line', 'line_markers', 'step_line',
  'area', 'hlc_area', 'baseline', 'column', 'high_low', 'heikin_ashi']);

// Returns {prefs} (only provided, valid fields) or {error}. Null/wrong types
// are rejected, never coerced. Unknown fields are reported so caller can
// preserve existing stored ones on merge.
function validatePrefsPatch(raw) {
  if (!isPlainObject(raw)) return { error: 'prefs must be an object' };
  const out = {};
  const bad = (f) => ({ error: `invalid prefs field: ${f}` });
  for (const [key, v] of Object.entries(raw)) {
    switch (key) {
      case 'indicators': {
        if (!Array.isArray(v) || v.length > 40) return bad(key);
        const seen = new Set(); out.indicators = [];
        for (const item of v) {
          if (typeof item !== 'string' || !/^[a-zA-Z0-9_:.-]{1,48}$/.test(item)) return bad(key);
          if (!seen.has(item)) { seen.add(item); out.indicators.push(item); }
        }
        break;
      }
      case 'timeframe': if (typeof v !== 'string' || !TF_RE.test(v)) return bad(key); out.timeframe = v; break;
      case 'drawColor': if (typeof v !== 'string' || !HEX_RE.test(v)) return bad(key); out.drawColor = v; break;
      case 'drawWidth': if (!Number.isInteger(v) || v < 1 || v > 4) return bad(key); out.drawWidth = v; break;
      case 'drawingsVisible': case 'drawingsLocked':
        if (typeof v !== 'boolean') return bad(key); out[key] = v; break;
      case 'historyCandles':
        if (!Number.isInteger(v) || v < 300 || v > 20000) return bad(key); out.historyCandles = v; break;
      case 'chartType': if (!CHART_TYPES.has(v)) return bad(key); out.chartType = v; break;
      case 'tfFavorites': {
        if (!Array.isArray(v) || v.length > 12 || v.some((x) => !TF_RE.test(String(x)))) return bad(key);
        out.tfFavorites = [...new Set(v)]; break;
      }
      case 'chartFavorites': {
        if (!Array.isArray(v) || v.length > 16 || v.some((x) => !CHART_TYPES.has(x))) return bad(key);
        out.chartFavorites = [...new Set(v)]; break;
      }
      case 'scope': if (typeof v !== 'string' || !/^[a-z0-9_-]{1,32}$/i.test(v)) return bad(key); out.scope = v; break;
      default: break; // unknown: ignored in patch, preserved from stored doc by merge
    }
  }
  return { prefs: out };
}

module.exports = {
  MAX_DRAWINGS, MAX_DRAWINGS_BYTES, DRAWING_TYPES, HEX_RE,
  isAllowedImageSrc, validateDrawing, validateDrawings,
  drawingVenueKey, drawingStoreKey, unwrapEntry, checkVersion,
  validatePrefsPatch, CHART_TYPES,
};
