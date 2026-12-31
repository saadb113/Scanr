// Pure drawing geometry for the Scanr chart (TradingView/Altrady semantics).
//
// Everything here is DOM-free and unit-tested from
// backend/test/drawing-geometry.test.js. Points are either screen pixels
// ({x, y}, y grows downward) or chart anchors ({time, price}); each helper
// says which. drawingTemplates.js renders with these helpers and
// useDrawingLayer.js uses them for handles/magnet, so the maths the tests
// pin down is the maths the chart draws.

export const TV_BLUE = '#1677FF'; // Altrady/TV default drawing stroke (brand accent stays #2962FF)
export const DRAWING_DEFAULT_COLOR = '#1677FF';
export const LEGACY_DRAWING_DEFAULT_COLOR = '#2962FF';
export const TEXT_DEFAULT_COLOR = '#d1d4dc';
export const TEXT_DEFAULT_SIZE = 14;
export const RECT_DEFAULT_COLOR = '#9c27b0';
export const TV_BG = '#131722';
export const TV_BORDER = '#2a2e39';
export const TV_UP = '#089981';
export const TV_DOWN = '#F23645';

// Fibonacci level sets (TradingView defaults).
export const FIB_RETRACE = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
export const FIB_RETRACE_EXTENSIONS = [1.272, 1.414, 1.618, 2, 2.272, 2.618, 3, 3.618, 4.236, 4.618];
// Altrady/TV default-visible retracement levels incl. extensions (owner screenshot).
export const FIB_RETRACE_DEFAULT_VISIBLE = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618, 4.236];
export const FIB_EXTENSION = [0, 0.382, 0.5, 0.618, 0.786, 1, 1.272, 1.618, 2, 2.618];
export const FIB_CHANNEL = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618];
export const FIB_TIME_COEFFS = [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89];
export const FIB_TIME_TREND_COEFFS = [0, 0.382, 0.618, 1, 1.382, 1.618, 2, 2.382, 2.618, 3];
export const SPEED_FAN_LEVELS = [0, 0.25, 0.382, 0.5, 0.618, 0.75, 1];
export const ARC_LEVELS = [0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618];
export const GANN_BOX_LEVELS = [0, 0.25, 0.382, 0.5, 0.618, 0.75, 1];
export const GANN_SQUARE_LEVELS = [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875];

export const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
export const dist = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);

// Price of every fib level between two anchor prices: level r sits at
// p1 + r * (p2 - p1), so 0 is the first anchor and 1 the second.
export function fibPriceLevels(p1, p2, ratios) {
  return ratios.map((r) => ({ r, price: p1 + (p2 - p1) * r }));
}

// Perpendicular offset of point c from the line through a-b. This is the
// channel width vector: the second boundary is the a-b line translated by
// this vector, so it passes through c and stays parallel at any slope
// (a vertical offset, the old behaviour, only passes through c when c's x
// is inside the a-b span and distorts steep channels).
export function channelOffset(a, b, c) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-9) return { x: c.x - a.x, y: c.y - a.y };
  const t = ((c.x - a.x) * dx + (c.y - a.y) * dy) / len2;
  const proj = { x: a.x + t * dx, y: a.y + t * dy };
  return { x: c.x - proj.x, y: c.y - proj.y, proj };
}

// Parallel channel corners: base edge a-b, opposite edge a+off / b+off,
// dashed midline halfway between.
export function parallelChannelCorners(a, b, c) {
  const off = channelOffset(a, b, c);
  const a2 = { x: a.x + off.x, y: a.y + off.y };
  const b2 = { x: b.x + off.x, y: b.y + off.y };
  return {
    off, a, b, a2, b2,
    midA: mid(a, a2), midB: mid(b, b2),
    baseMid: mid(a, b), farMid: mid(a2, b2),
  };
}

// Pitchfork constructions. Anchors: p0 = handle pivot, p1/p2 = tine pivots.
// The median runs from `origin` toward `medianEnd`; the outer tines run
// parallel to the median through `tine1`/`tine2`.
//  - pitchfork:          origin = p0, median to midpoint(p1, p2)
//  - schiffPitchfork:    origin shifted halfway in *price* from p0 toward p1
//                        (same time as p0), median to midpoint(p1, p2)
//  - modifiedSchiff:     origin = midpoint of segment p0-p1,
//                        median to midpoint(p1, p2)
//  - insidePitchfork:    origin = p0, tines through the midpoints between
//                        each tine pivot and the median end (half-width fork
//                        drawn inside the pivot range)
export function pitchforkConstruction(type, p0, p1, p2) {
  const medianEnd = mid(p1, p2);
  if (type === 'schiffPitchfork') {
    return { origin: { x: p0.x, y: (p0.y + p1.y) / 2 }, medianEnd, tine1: p1, tine2: p2 };
  }
  if (type === 'modifiedSchiffPitchfork') {
    return { origin: mid(p0, p1), medianEnd, tine1: p1, tine2: p2 };
  }
  if (type === 'insidePitchfork') {
    return { origin: p0, medianEnd, tine1: mid(p1, medianEnd), tine2: mid(p2, medianEnd) };
  }
  return { origin: p0, medianEnd, tine1: p1, tine2: p2 };
}

// Least-squares regression of close vs bar index with ±k sigma bands
// (TradingView Regression Trend defaults to ±2 standard deviations).
// Returns per-candle {time, mid, upper, lower} prices plus slope/intercept.
export function regressionChannel(candles, sigmaK = 2) {
  const n = candles.length;
  if (n < 2) return null;
  let sx = 0; let sy = 0; let sxx = 0; let sxy = 0;
  for (let i = 0; i < n; i += 1) {
    sx += i; sy += candles[i].close; sxx += i * i; sxy += i * candles[i].close;
  }
  const denom = n * sxx - sx * sx;
  const slope = denom ? (n * sxy - sx * sy) / denom : 0;
  const intercept = (sy - slope * sx) / n;
  let ss = 0;
  for (let i = 0; i < n; i += 1) ss += (candles[i].close - (intercept + slope * i)) ** 2;
  const sd = Math.sqrt(ss / n);
  const valueAt = (i) => intercept + slope * i;
  return {
    slope, intercept, sd, sigmaK,
    points: candles.map((c, i) => ({
      time: c.time, mid: valueAt(i), upper: valueAt(i) + sigmaK * sd, lower: valueAt(i) - sigmaK * sd,
    })),
    valueAtIndex: valueAt,
  };
}

// Gann fan rays from a through the 1x1 anchor b. Ratio r means price moves
// r times as fast per bar as the 1x1 line, so 8/1 is the steepest ray and
// 1/8 the shallowest. `end` is where the ray crosses the a-b box edge
// (top/bottom edge for steep rays, far edge for shallow ones) — the label
// sits there.
export const GANN_FAN_RATIOS = [1 / 8, 1 / 4, 1 / 3, 1 / 2, 1, 2, 3, 4, 8];
export function gannFanLabel(r) {
  return r < 1 ? `1/${Math.round(1 / r)}` : `${Math.round(r)}/1`;
}
export function gannFanRays(a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return GANN_FAN_RATIOS.map((r) => {
    const dir = { x: dx, y: dy * r };
    const end = r >= 1
      ? { x: a.x + dx / r, y: b.y }
      : { x: b.x, y: a.y + dy * r };
    return { ratio: r, label: gannFanLabel(r), dir, end };
  });
}

// Gann Square Fixed (Altrady/TV, live catalog): press-drag-release where
// P1 is the anchor CORNER of the rendered square and P2 sits INSIDE the
// figure controlling scale/orientation at a fixed ratio — the square is far
// larger than the drag box and extends beyond the release point. The tool
// icon pins P2 at 1/3 of the side from the anchor on both axes, so
// side = 3 * unit with unit = max(|dx|, |dy|) (max keeps P2 inside the
// square for non-diagonal drags; the dominant axis sits exactly at 1/3).
// The square mirrors into the drag quadrant: down-right -> anchor is the
// top-left corner, up-right -> bottom-left, down-left -> top-right,
// up-left -> bottom-right. `reverse` mirrors it to the opposite quadrant
// of the anchor. Levels run 0, .25, .382, .5, .618, .75, 1 inside the
// square with 1.25..5 extension levels beyond the far edge (settings rows,
// unchecked by default). Fans radiate from the anchor at Gann ratios and
// arcs are concentric quarter-circles centred on the anchor (concave to
// it). Exactly two handles: P1 (anchor) and P2 (control).
export const GANN_FIXED_SCALE = 3;
export const GANN_FIXED_LEVELS = [
  0, 0.25, 0.382, 0.5, 0.618, 0.75, 1,
  1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 3.25, 3.5, 3.75, 4, 4.25, 4.5, 4.75, 5,
];
export const GANN_FIXED_ARC_RATIOS = [0.25, 0.5, 0.75, 1];
export function gannSquareFixedGeometry(a, b, { reverse = false } = {}) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let sx = dx < 0 ? -1 : 1;
  let sy = dy < 0 ? -1 : 1;
  if (reverse) { sx = -sx; sy = -sy; }
  const unit = Math.max(Math.abs(dx), Math.abs(dy));
  const side = unit * GANN_FIXED_SCALE;
  const far = { x: a.x + sx * side, y: a.y + sy * side };
  const xL = Math.min(a.x, far.x); const xR = Math.max(a.x, far.x);
  const yT = Math.min(a.y, far.y); const yB = Math.max(a.y, far.y);
  const quadrant = `${dy < 0 ? 'up' : 'down'}-${dx < 0 ? 'left' : 'right'}`;
  const anchorCorner = quadrant === 'down-right' ? 'tl'
    : quadrant === 'up-right' ? 'bl'
      : quadrant === 'down-left' ? 'tr' : 'br';
  const levels = GANN_FIXED_LEVELS.map((ratio) => ({
    ratio,
    x: a.x + sx * side * ratio,
    y: a.y + sy * side * ratio,
    inside: ratio <= 1,
  }));
  const fans = gannFanRays(a, far);
  const arcs = GANN_FIXED_ARC_RATIOS.map((ratio) => ({
    ratio,
    radius: side * ratio,
    start: { x: a.x + sx * side * ratio, y: a.y },
    end: { x: a.x, y: a.y + sy * side * ratio },
  }));
  // Fill split by the anti-diagonal: brown triangle on the anchor side,
  // teal triangle on the far side.
  const cornerX = { x: far.x, y: a.y };
  const cornerY = { x: a.x, y: far.y };
  return {
    anchor: { x: a.x, y: a.y }, control: { x: b.x, y: b.y },
    sx, sy, unit, side, far, xL, xR, yT, yB,
    centre: { x: a.x + (sx * side) / 2, y: a.y + (sy * side) / 2 },
    quadrant, anchorCorner, levels, fans, arcs,
    fillAnchor: [{ x: a.x, y: a.y }, cornerX, cornerY],
    fillFar: [far, cornerX, cornerY],
    handles: [
      { x: a.x, y: a.y, kind: 'gannFixed', index: 0 },
      { x: b.x, y: b.y, kind: 'gannFixed', index: 1 },
    ],
  };
}

// Harmonic pattern leg ratios from anchor prices.
// XABCD: B retraces XA, C retraces AB, D retraces BC, D measured vs XA.
// Cypher: B retraces XA, C extends XA, D retraces XC.
// ABCD: C retraces AB, D extends BC.
export function patternRatios(type, prices) {
  const [x, a, b, c, d] = prices;
  const ratio = (num, den) => (den ? Math.abs(num / den) : NaN);
  if (type === 'cypherPattern') {
    return [
      { from: 0, to: 2, value: ratio(b - a, a - x) },
      { from: 0, to: 3, value: ratio(c - a, a - x) },
      { from: 0, to: 4, value: ratio(d - c, c - x) },
    ];
  }
  if (type === 'abcd') {
    return [
      { from: 0, to: 2, value: ratio(b - a, a - x) },
      { from: 1, to: 3, value: ratio(c - b, b - a) },
    ];
  }
  // xabcd
  return [
    { from: 0, to: 2, value: ratio(b - a, a - x) },
    { from: 1, to: 3, value: ratio(c - b, b - a) },
    { from: 2, to: 4, value: ratio(d - c, c - b) },
    { from: 0, to: 4, value: ratio(d - a, a - x) },
  ];
}

// Three Drives: each drive extends the preceding correction.
export function threeDrivesRatios(prices) {
  const ratio = (num, den) => (den ? Math.abs(num / den) : NaN);
  return [
    { from: 1, to: 3, value: ratio(prices[3] - prices[2], prices[2] - prices[1]) },
    { from: 3, to: 5, value: ratio(prices[5] - prices[4], prices[4] - prices[3]) },
  ];
}

export const ELLIOTT_LABELS = {
  fiveWaves: ['1', '2', '3', '4', '5'],
  threeWaves: ['A', 'B', 'C'],
  elliottTriangleWave: ['A', 'B', 'C', 'D', 'E'],
  elliottDoubleCombo: ['W', 'X', 'Y'],
  elliottTripleCombo: ['W', 'X', 'Y', 'Z'],
  eightWaves: ['1', '2', '3', '4', '5', 'a', 'b', 'c'],
};

// Which side of a vertex its label belongs on: above a peak (smaller y than
// both neighbours), below a trough; endpoints follow their single segment.
export function labelAbove(points, i) {
  const p = points[i];
  const prev = points[i - 1];
  const next = points[i + 1];
  if (prev && next) return p.y <= prev.y && p.y <= next.y ? true : p.y >= prev.y && p.y >= next.y ? false : p.y < (prev.y + next.y) / 2;
  if (next) return p.y < next.y;
  if (prev) return p.y < prev.y;
  return true;
}

// Long/short position maths. Roles come from click order (entry, target,
// stop) and are never re-sorted: dragging the target through the entry
// shows a negative target move instead of silently swapping target/stop.
// Amounts are magnitudes (qty * price distance); percentages are signed
// relative to entry, so a long target is + and its stop is - (vice versa
// for a short). PnL at entry is 0.
export function positionMaths({ entry, target, stop, qty = 1, tickSize = 0.01 }) {
  const targetDiff = target - entry;
  const stopDiff = stop - entry;
  const risk = Math.abs(stopDiff);
  const reward = Math.abs(targetDiff);
  return {
    targetDiff,
    stopDiff,
    targetPct: entry ? (targetDiff / entry) * 100 : 0,
    stopPct: entry ? (stopDiff / entry) * 100 : 0,
    targetTicks: tickSize > 0 ? Math.round(reward / tickSize) : 0,
    stopTicks: tickSize > 0 ? Math.round(risk / tickSize) : 0,
    targetAmount: reward * qty,
    stopAmount: risk * qty,
    rr: risk > 0 ? reward / risk : 0,
    pnl: 0,
    qty,
  };
}

// Measurer maths for the price/date range tools. Ticks use the instrument
// tick implied by the displayed price decimals (10^-decimals).
export function rangeMaths(p0, p1, { barSec = 60, decimals = 2, volume = 0, barCount = null } = {}) {
  const diff = p1.price - p0.price;
  const tickSize = 10 ** (-decimals);
  const secs = Math.abs(p1.time - p0.time);
  return {
    diff,
    pct: p0.price ? (diff / p0.price) * 100 : 0,
    ticks: Math.round(diff / tickSize),
    bars: barCount != null ? barCount : Math.round(secs / Math.max(1, barSec)),
    secs,
    volume,
  };
}

export function durationText(secs) {
  const t = Math.floor(Math.abs(secs));
  const parts = [[Math.floor(t / 86400), 'd'], [Math.floor(t / 3600) % 24, 'h'], [Math.floor(t / 60) % 60, 'm'], [t % 60, 's']]
    .filter(([v]) => v !== 0);
  return parts.length === 0 ? '0s' : parts.slice(0, 2).map(([v, u]) => `${v}${u}`).join(' ');
}

// Forecast outcome: success only if price reaches the target at or before
// the deadline anchor time; the first candle starting after the deadline
// can no longer count (the old code tested the hit before the deadline).
export function forecastOutcome(candles, p0, p1) {
  const up = p1.price >= p0.price;
  for (const c of candles) {
    if (c.time < p0.time) continue;
    if (c.time > p1.time) return 'failure';
    if (up ? c.high >= p1.price : c.low <= p1.price) return 'success';
  }
  return 'pending';
}

// Anchored VWAP with ±1σ and ±2σ volume-weighted bands, from the first
// candle at/after the anchor time to the latest candle.
export const VWAP_SOURCES = ['hlc3', 'hl2', 'ohlc4', 'open', 'high', 'low', 'close'];
export function vwapSourcePrice(candle, source = 'hlc3') {
  switch (source) {
    case 'hl2': return (candle.high + candle.low) / 2;
    case 'ohlc4': return (candle.open + candle.high + candle.low + candle.close) / 4;
    case 'open': return candle.open;
    case 'high': return candle.high;
    case 'low': return candle.low;
    case 'close': return candle.close;
    default: return (candle.high + candle.low + candle.close) / 3; // hlc3
  }
}
export function anchoredVwapSeries(candles, anchorTime, opts = {}) {
  const source = VWAP_SOURCES.includes(opts.source) ? opts.source : 'hlc3';
  const offset = Math.round(Number(opts.offset) || 0);
  let idx = candles.findIndex((c) => c.time >= anchorTime);
  if (idx < 0) idx = Math.max(0, candles.length - 1);
  let c1 = 0; let c2 = 0; let c3 = 0;
  const out = [];
  for (let i = idx; i < candles.length; i += 1) {
    const c = candles[i];
    const vol = Math.max(0, Number(c.volume) || 0);
    const tp = vwapSourcePrice(c, source);
    c1 += tp * vol; c2 += tp * tp * vol; c3 += vol;
    const vw = c3 > 0 ? c1 / c3 : tp;
    const sd = c3 > 0 ? Math.sqrt(Math.max(0, c2 / c3 - vw * vw)) : 0;
    out.push({
      time: c.time, vwap: vw, sd,
      upper1: vw + sd, lower1: vw - sd, upper2: vw + 2 * sd, lower2: vw - 2 * sd,
      upper3: vw + 3 * sd, lower3: vw - 3 * sd,
    });
  }
  if (offset !== 0 && out.length) {
    // Offset shifts the plotted series by N bars (TV "Offset"); values are
    // carried onto neighbouring bar times, edges clamp.
    const times = out.map((q) => q.time);
    return out.map((q, i) => ({ ...q, time: times[Math.max(0, Math.min(times.length - 1, i + offset))] }));
  }
  return out;
}

// Fixed-range volume profile: `rows` price buckets over the traded range,
// each candle's volume split across the buckets its high-low spans, up/down
// by candle direction. POC = highest-volume bucket; value area expands
// from the POC until it holds `vaPct` of total volume.
export function volumeProfile(candles, rows = 24, vaPct = 70) {
  if (!candles.length) return null;
  let minLow = Infinity; let maxHigh = -Infinity;
  for (const c of candles) {
    if (c.low < minLow) minLow = c.low;
    if (c.high > maxHigh) maxHigh = c.high;
  }
  if (!(maxHigh > minLow)) return null;
  const step = (maxHigh - minLow) / rows;
  const buckets = Array.from({ length: rows }, (_, i) => ({
    low: minLow + i * step, high: minLow + (i + 1) * step, up: 0, down: 0,
  }));
  for (const c of candles) {
    const vol = Math.max(0, Number(c.volume) || 0);
    if (vol <= 0) continue;
    const key = c.close >= c.open ? 'up' : 'down';
    const lo = Math.max(0, Math.min(rows - 1, Math.floor((c.low - minLow) / step + 1e-9)));
    const hi = Math.max(lo, Math.min(rows - 1, Math.ceil((c.high - minLow) / step - 1e-9) - 1));
    if (c.high !== c.low) {
      for (let i = lo; i <= hi; i += 1) {
        const ov = Math.min(c.high, buckets[i].high) - Math.max(c.low, buckets[i].low);
        if (ov > 0) buckets[i][key] += (vol * ov) / (c.high - c.low);
      }
    } else {
      buckets[lo][key] += vol;
    }
  }
  const totals = buckets.map((b) => b.up + b.down);
  const maxV = Math.max(...totals);
  if (!(maxV > 0)) return null;
  const midP = (minLow + maxHigh) / 2;
  let poc = -1;
  for (let i = rows - 1; i >= 0; i -= 1) {
    if (totals[i] === maxV
      && (poc === -1 || Math.abs((buckets[i].low + buckets[i].high) / 2 - midP) <= Math.abs((buckets[poc].low + buckets[poc].high) / 2 - midP))) poc = i;
  }
  const totalVol = totals.reduce((s, v) => s + v, 0);
  const target = (totalVol * vaPct) / 100;
  let vaLo = poc; let vaHi = poc; let acc = totals[poc];
  while (acc < target && (vaLo > 0 || vaHi < rows - 1)) {
    const below = vaLo > 0 ? totals[vaLo - 1] : -1;
    const above = vaHi < rows - 1 ? totals[vaHi + 1] : -1;
    if (above >= below) { vaHi += 1; acc += totals[vaHi]; } else { vaLo -= 1; acc += totals[vaLo]; }
  }
  return {
    buckets, totals, poc, vaLo, vaHi, minLow, maxHigh,
    pocPrice: (buckets[poc].low + buckets[poc].high) / 2,
    vah: buckets[vaHi].high, val: buckets[vaLo].low, totalVol,
  };
}

// Rotated rectangle: a-b is one edge, c sets the width (perpendicular
// distance from the a-b line, signed). Corners in order a, b, b+n*d, a+n*d.
export function rotatedRectCorners(a, b, c) {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const len = Math.hypot(vx, vy) || 1;
  const nx = -vy / len;
  const ny = vx / len;
  const d = (c.x - a.x) * nx + (c.y - a.y) * ny;
  return {
    corners: [a, b, { x: b.x + nx * d, y: b.y + ny * d }, { x: a.x + nx * d, y: a.y + ny * d }],
    normal: { x: nx, y: ny }, width: d, edgeDir: { x: vx / len, y: vy / len },
  };
}

// Golden spiral points centred on a, passing through b, growing by phi per
// quarter turn in both directions (continuous single path).
export function spiralPoints(a, b, maxR = 4000) {
  const r0 = Math.hypot(b.x - a.x, b.y - a.y);
  if (r0 < 2) return [];
  const th0 = Math.atan2(b.y - a.y, b.x - a.x);
  const growth = Math.log((1 + Math.sqrt(5)) / 2) / (Math.PI / 2);
  const pts = [];
  for (let i = -160; i <= 200; i += 1) {
    const th = th0 + i * (Math.PI / 60);
    const r = r0 * Math.exp(growth * (th - th0));
    if (r > maxR) break;
    if (r < 0.5) continue;
    pts.push({ x: a.x + r * Math.cos(th), y: a.y + r * Math.sin(th), r, th });
  }
  return pts;
}

// Semicircular arc points: centre c, radius r, sweeping the half-plane
// facing `dirAngle` (the arc bulges toward dirAngle).
export function semicirclePoints(c, r, dirAngle, steps = 40) {
  const pts = [];
  for (let i = 0; i <= steps; i += 1) {
    const ang = dirAngle - Math.PI / 2 + (Math.PI * i) / steps;
    pts.push({ x: c.x + r * Math.cos(ang), y: c.y + r * Math.sin(ang) });
  }
  return pts;
}

// Sector (wedge) arc points between two angles, taking the sweep that
// passes through the direction of c (so the wedge opens toward the third
// click instead of flipping to the minor arc on the other side).
export function sectorSweep(a, b, c) {
  const ang = (p) => Math.atan2(p.y - a.y, p.x - a.x);
  const from = ang(b);
  let to = ang(c);
  let sweep = to - from;
  while (sweep > Math.PI) sweep -= 2 * Math.PI;
  while (sweep < -Math.PI) sweep += 2 * Math.PI;
  to = from + sweep;
  return { from, to, sweep };
}
export function arcPoints(c, r, from, to, steps = 40) {
  const pts = [];
  for (let i = 0; i <= steps; i += 1) {
    const ang = from + ((to - from) * i) / steps;
    pts.push({ x: c.x + r * Math.cos(ang), y: c.y + r * Math.sin(ang) });
  }
  return pts;
}

// Bars Pattern copy: source candles redrawn at their own scale, shifted in
// price so the first close sits on the anchor price. No stretching.
export function barsPatternCopy(src, anchorPrice) {
  if (!src.length) return [];
  const offset = anchorPrice - src[0].close;
  return src.map((c) => ({
    time: c.time,
    open: c.open + offset, high: c.high + offset, low: c.low + offset, close: c.close + offset,
  }));
}

// Ghost Feed seed derived from the anchor points themselves, so the draft
// preview and the committed drawing generate the identical candle pattern
// (seeding from the drawing id made it jump on commit).
export function ghostSeed(points) {
  const s = (points || []).map((p) => `${Math.round(p.time)}:${Number(p.price).toFixed(6)}`).join('|') || 'ghost';
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
export function seededRandom(seed) {
  let st = seed >>> 0;
  return () => {
    st = (st + 0x6D2B79F5) >>> 0;
    let t = st;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Magnet snapping against the candle under the cursor.
//  - weak:   snap to the nearest OHLC only when the pointer is within
//            `weakRadiusPx` of it on screen
//  - strong: always snap to the nearest OHLC of the hovered candle
//  - off:    never snap
export function magnetSnap({ mode, price, y, candle, yForPrice, weakRadiusPx = 14 }) {
  if (!mode || mode === 'off' || !candle) return price;
  let best = price;
  let bestDist = Infinity;
  for (const v of [candle.open, candle.high, candle.low, candle.close]) {
    const cy = yForPrice(v);
    if (cy == null || !Number.isFinite(cy)) continue;
    const d = Math.abs(cy - y);
    if (d < bestDist) { bestDist = d; best = v; }
  }
  if (mode === 'strong') return best;
  return bestDist <= weakRadiusPx ? best : price;
}

// Candle whose bar contains `time` (nearest by start time, clamped).
export function candleAtTime(candles, time) {
  if (!candles.length) return null;
  let lo = 0; let hi = candles.length - 1;
  if (time <= candles[0].time) return candles[0];
  if (time >= candles[hi].time) return candles[hi];
  while (hi - lo > 1) {
    const midI = (lo + hi) >> 1;
    if (candles[midI].time <= time) lo = midI; else hi = midI;
  }
  return candles[lo];
}

// ── drawing defaults, capabilities, schema (Altrady/TV settings deltas) ──────

export const MAX_DRAWINGS = 500;
export const COORD_ROW_CAP = 24;
// Clone placement: hidden clones become visible; hline-family clones
// offset in PRICE (time offset is invisible on a full-width line).
export function clonePlacement(src, stepSec) {
  const priceOff = Math.abs(src.points?.[0]?.price || 0) * 0.01 || 1;
  const hlineLike = ['hline', 'horizontalRayLine', 'priceLine', 'priceLabel'].includes(src.type);
  return {
    hidden: false,
    points: (src.points || []).map((pt) => (hlineLike
      ? { time: pt.time, price: pt.price + priceOff }
      : { time: pt.time + stepSec * 4, price: pt.price })),
  };
}
export const TEXT_SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 28, 32, 40, 48];
export const LINE_WIDTHS = [1, 2, 3, 4];
export const LINE_STYLES = ['solid', 'dashed', 'dotted'];

// Fib level colours: 0 gray, .236 red, .382 orange, .5 teal, .618 green,
// .786 cyan, 1 blue; extension levels keep distinct hues.
export const FIB_LEVEL_COLORS = {
  0: '#787b86', 0.236: '#F23645', 0.382: '#ff9800', 0.5: '#089981',
  0.618: '#4caf50', 0.786: '#00bcd4', 1: '#1677FF',
  1.272: '#e91e63', 1.414: '#ff5722', 1.618: '#2962FF', 2: '#673ab7', 2.272: '#3f51b5', 2.618: '#F23645',
  3: '#795548', 3.618: '#9c27b0', 4.236: '#e91e63', 4.618: '#787b86',
};
export const fibLevelColor = (ratio) => FIB_LEVEL_COLORS[ratio]
  || ['#F23645', '#ff9800', '#fdc700', '#089981', '#00bcd4', '#1677FF', '#9c27b0'][Math.abs(Math.round(Number(ratio) * 10)) % 7];

// Default retracement levels match Altrady: 0-1 plus 1.618/2.618/3.618/
// 4.236 visible; intermediate extensions listed in settings, unchecked.
export function defaultFibLevels({ extensions = true } = {}) {
  const ratios = extensions ? [...FIB_RETRACE, ...FIB_RETRACE_EXTENSIONS] : FIB_RETRACE;
  return ratios.map((ratio) => ({
    ratio, color: fibLevelColor(ratio), width: 1, style: 'solid',
    visible: FIB_RETRACE_DEFAULT_VISIBLE.includes(ratio), labelMode: 'text',
  }));
}
export const FIB_LABEL_MODES = ['text', 'price', 'ratio', 'none'];
// Default level objects for fib-family tools with editable levels.
export function defaultLevelsFor(type) {
  if (type === 'gannSquareFixed') {
    // Catalog level rows 0..1 visible, 1.25..5 extensions unchecked.
    return GANN_FIXED_LEVELS.map((ratio) => ({
      ratio, color: ratio <= 1 ? fibLevelColor(ratio) : '#787b86',
      width: 1, style: 'solid', visible: ratio <= 1, labelMode: 'text',
    }));
  }
  const ratios = type === 'fibonacciExtension' ? FIB_EXTENSION
    : type === 'fibonacciLine' ? FIB_CHANNEL : null;
  if (!ratios) return defaultFibLevels();
  return ratios.map((ratio) => ({
    ratio, color: fibLevelColor(ratio), width: 1, style: 'solid', visible: true, labelMode: 'text',
  }));
}
// Label anchor: Altrady places fib labels outside the drawing edge.
export function fibLabelPlacement(labelPos, x1, x2) {
  if (labelPos === 'right') return { x: x2 + 6, align: 'left' };
  if (labelPos === 'center') return { x: (x1 + x2) / 2, align: 'center' };
  return { x: x1 - 6, align: 'right' };
}

const HEX6_RE = /^#[0-9a-f]{6}$/i;
export const isHexColor = (v) => HEX6_RE.test(String(v || ''));

// Normalize fib levels from any saved shape: legacy number array, or the
// per-level objects written by the settings dialog. Returns null when the
// input carries no usable levels (caller falls back to defaults).
export function normalizeFibLevels(raw) {
  if (!Array.isArray(raw) || !raw.length) return null;
  const out = [];
  for (const item of raw.slice(0, 32)) {
    if (typeof item === 'number' || typeof item === 'string') {
      const ratio = Number(item);
      if (Number.isFinite(ratio)) out.push({ ratio, color: fibLevelColor(ratio), width: 1, style: 'solid', visible: true, labelMode: 'text' });
    } else if (item && typeof item === 'object') {
      const ratio = Number(item.ratio);
      if (!Number.isFinite(ratio)) continue;
      out.push({
        ratio,
        color: isHexColor(item.color) ? item.color : fibLevelColor(ratio),
        width: Math.max(1, Math.min(4, Math.round(Number(item.width) || 1))),
        style: LINE_STYLES.includes(item.style) ? item.style : 'solid',
        visible: item.visible !== false,
        labelMode: FIB_LABEL_MODES.includes(item.labelMode) ? item.labelMode : 'text',
      });
    }
  }
  return out.length ? out : null;
}

// Per-tool creation defaults. `base` is the rail colour/width; tools with a
// TV-specific default (rectangle violet, text light-gray 14px) override it.
export function toolDefaults(type, base = {}) {
  const color = isHexColor(base.color) ? base.color : DRAWING_DEFAULT_COLOR;
  const width = Math.max(1, Math.min(4, Math.round(Number(base.width) || 1)));
  const out = { color, width };
  if (type === 'rect') {
    out.color = RECT_DEFAULT_COLOR;
    out.fillColor = RECT_DEFAULT_COLOR;
    out.fillOpacity = 0.2;
  }
  if (type === 'text' || type === 'anchoredText') {
    out.color = TEXT_DEFAULT_COLOR;
    out.textColor = TEXT_DEFAULT_COLOR;
    out.fontSize = TEXT_DEFAULT_SIZE;
  }
  if (type === 'fib') {
    out.fibLevels = defaultFibLevels({ extensions: true });
    out.trendLineColor = '#787b86'; out.trendLineWidth = 2; out.trendLineStyle = 'dashed';
    out.levelsLineWidth = 1; out.levelsLineStyle = 'solid';
  }
  const FAMILY_COLORS = {
    elliottTriangleWave: '#ff9800', elliottDoubleCombo: '#6AA84F', elliottTripleCombo: '#6AA84F',
    trianglePattern: '#9c27b0', threeDrives: '#9c27b0', headAndShoulders: '#089981',
    timeCycles: '#089981', sineLine: '#089981', fibonacciSpiral: '#00bcd4',
  };
  if (FAMILY_COLORS[type] && !base.color) out.color = FAMILY_COLORS[type];
  if (type === 'fib' || type.startsWith('fib') || type === 'pitchfan') out.fontSize = 11;
  if (type === 'gannSquareFixed') {
    // Catalog: brown background at 20%, editable level rows, reverse off.
    out.fibLevels = defaultLevelsFor(type);
    out.fillColor = '#795548';
    out.fillOpacity = 0.2;
    out.fibReverse = false;
    out.showBandBg = true;
  }
  if (type === 'longPosition' || type === 'shortPosition') out.accountSize = 10000;
  if (type === 'anchoredVwap') {
    out.vwapSource = 'hlc3';
    out.vwapBands = [1, 2, 3].map((mult) => ({ mult, visible: true }));
    out.vwapOffset = 0;
  }
  if (type === 'fixedRangeVolumeProfile') {
    out.vpRows = 24; out.vpLayout = 'right'; out.vpValueArea = 70;
    out.vpExtendPoc = false; out.vpExtendVa = false;
  }
  return out;
}

// Segment anchor normalization: H-segment shares one price, V-segment /
// V-ray share one time. Applied on placement and to legacy saved drawings.
export function normalizeAnchors(type, points) {
  const pts = (points || []).map((p) => ({ time: Math.round(Number(p.time)), price: Number(p.price) }));
  if (pts.length >= 2) {
    if (type === 'horizontalSegment') pts[1] = { time: pts[1].time, price: pts[0].price };
    if (type === 'verticalSegment' || type === 'verticalRayLine') pts[1] = { time: pts[0].time, price: pts[1].price };
  }
  return pts;
}
export function isDegenerateDrawing(type, points) {
  if (!points || points.length < 2) return false;
  const [a, b] = points;
  if (type === 'horizontalSegment') return Math.abs(b.time - a.time) < 1;
  if (type === 'verticalSegment' || type === 'verticalRayLine') return Math.abs(b.price - a.price) < 1e-12;
  return false;
}

const CHANNEL_TYPES = new Set(['parallelChannel', 'priceChannelLine', 'parallelStraightLine', 'flatBottom', 'disjointAngle', 'regressionTrend', 'pitchfork', 'schiffPitchfork', 'modifiedSchiffPitchfork', 'insidePitchfork', 'pitchfan']);
const FIB_TYPES = new Set(['fib', 'fibonacciExtension', 'fibonacciLine', 'fibTimeZone', 'fibonacciSpeedResistanceFan', 'trendBasedFibTime', 'fibonacciCircle', 'fibonacciSpiral', 'fibSpeedResistanceArcs', 'fibWedge']);
const TEXT_TYPES = new Set(['text', 'anchoredText']);
export const isChannelType = (t) => CHANNEL_TYPES.has(t);
export const isFibType = (t) => FIB_TYPES.has(t);
export const isTextType = (t) => TEXT_TYPES.has(t);

// Floating-toolbar capability map: only controls the renderer honours.
// channels: no text controls; fib: no alert/fill/text/font; text: text
// controls + settings/clone/lock/delete/templates; VWAP/VP: minimal.
export function toolCapabilities(type) {
  const all = {
    templates: true, bringFront: false, line: true, fill: true, text: true,
    font: true, bold: true, width: true, style: true, addText: true,
    alert: true, settings: true, clone: false, lock: true, remove: true,
  };
  if (TEXT_TYPES.has(type)) {
    return { ...all, bringFront: false, line: false, fill: false, width: false, style: false, addText: false, alert: false };
  }
  if (type === 'anchoredVwap') {
    return { ...all, bringFront: false, fill: false, text: false, font: false, bold: false, addText: false, alert: false };
  }
  if (type === 'fixedRangeVolumeProfile') {
    return { ...all, bringFront: false, line: false, fill: false, text: false, font: false, bold: false, style: false, addText: false, alert: false };
  }
  if (FIB_TYPES.has(type)) {
    // Level colours are per-level; the single line colour is dead except
    // fib retracement (trend line) — settings handle that separately.
    return { ...all, line: type === 'fib', fill: false, bold: false, addText: false, alert: false, text: true, font: true };
  }
  if (['pitchfork', 'schiffPitchfork', 'modifiedSchiffPitchfork', 'insidePitchfork'].includes(type)) {
    return { ...all, line: false, fill: false, text: false, font: false, bold: false, addText: false, width: false, style: false };
  }
  if (type === 'pitchfan') {
    return { ...all, line: false, fill: false, text: false, font: false, bold: false, addText: false, style: false, width: false };
  }
  if (['priceChannelLine', 'parallelStraightLine', 'regressionTrend'].includes(type)) {
    return { ...all, fill: false, text: false, font: false, bold: false, addText: false };
  }
  if (CHANNEL_TYPES.has(type)) {
    return { ...all, text: false, font: false, bold: false, addText: false };
  }
  const FORECAST = new Set(['longPosition', 'shortPosition', 'forecast', 'barsPattern',
    'ghostFeed', 'projection', 'priceRange', 'dateRange', 'dateAndPriceRange']);
  if (FORECAST.has(type)) {
    // Position/forecast/measurer renderers use fixed semantic colours.
    return { ...all, line: false, fill: false, text: false, font: false, bold: false, addText: false, alert: false, style: false };
  }
  const SHAPES = new Set(['rect', 'rotatedRectangle', 'circle', 'ellipse', 'triangle', 'parallelogram']);
  if (SHAPES.has(type)) return { ...all, text: false, font: false, bold: false, addText: false };
  const ANNOT = new Set(['note', 'anchoredNote', 'callout', 'comment', 'signpost', 'flagMark', 'balloon']);
  if (ANNOT.has(type)) return { ...all, width: false, style: false, bold: false, addText: false, fill: type === 'balloon' };
  if (type === 'emoji' || type.startsWith('emoji')) {
    // Font size scales the glyph; nothing else in Style applies.
    return { ...all, line: false, fill: false, text: false, bold: false, width: false, style: false, addText: false, alert: false, font: true };
  }
  if (type === 'image' || type === 'priceLabel' || type === 'priceNote') {
    return { ...all, fill: false, text: false, font: false, bold: false, width: false, style: false, addText: false };
  }
  if (type === 'table') return { ...all, fill: false, width: false, style: false, bold: false, addText: false };
  const LINE_ONLY = new Set(['trend', 'ray', 'infoLine', 'extendedLine', 'trendAngle', 'hline',
    'horizontalRayLine', 'vline', 'crossLine', 'horizontalSegment', 'verticalRayLine',
    'verticalSegment', 'priceLine', 'brush', 'highlighter', 'path', 'polyline', 'arc',
    'curve', 'doubleCurve', 'arrow', 'arrowMarker', 'arrowMarkUp', 'arrowMarkDown',
    'arrowMarkLeft', 'arrowMarkRight', 'measure']);
  if (LINE_ONLY.has(type)) {
    const textOk = ['trend', 'trendAngle', 'horizontalSegment'].includes(type);
    return { ...all, fill: false, bold: false, addText: false,
      text: textOk, font: textOk,
      style: !['brush', 'highlighter'].includes(type) };
  }
  const NO_FILL = new Set(['gannFan', 'xabcd', 'cypherPattern', 'headAndShoulders', 'abcd',
    'trianglePattern', 'threeDrives', 'fiveWaves', 'threeWaves', 'elliottTriangleWave',
    'elliottDoubleCombo', 'elliottTripleCombo', 'eightWaves', 'anyWaves',
    'cyclicLines', 'timeCycles', 'sineLine']);
  if (NO_FILL.has(type) || type.startsWith('gann') || type === 'tvGannBox') {
    // Gann/pattern renderers use fixed palettes: line colour dead.
    // Patterns honour width/style/text; gann fixed honours fill/bg.
    const isGann = type.startsWith('gann') || type === 'tvGannBox';
    return { ...all, line: false, fill: type === 'tvGannBox' || type === 'gannSquare' || type === 'gannSquareFixed',
      bold: false, alert: false, text: !isGann, font: !isGann };
  }
  return all;
}

// Every persisted per-drawing settings field (schema v2). sanitizeDrawingFields
// is the single gate used by normalizeDrawing (load), updateDrawing (patch)
// and template save/apply, so no field is stripped on reload.
export const DRAWING_FIELDS = [
  'name', 'groupId', 'text', 'lineStyle', 'textColor', 'textOpacity', 'fontSize',
  'fillColor', 'fillOpacity', 'opacity', 'hidden', 'locked', 'showLabels', 'bold',
  'italic', 'extendLeft', 'extendRight', 'alert', 'qty', 'accountSize', 'riskPct',
  'riskAmount', 'leverage', 'levels', 'fibLevels', 'fibExtend', 'fibReverse',
  'showPrices', 'showLevels', 'labelsPosition', 'showBandBg', 'showTrendLine',
  'middlePoint', 'middleLine', 'priceLabels', 'priceLabelAlign', 'showStats',
  'textAlign', 'wordWrap', 'showTextBg', 'textBgColor', 'showTextBorder', 'textBorderColor',
  'vwapSource', 'vwapBands', 'vwapOffset',
  'vpRows', 'vpLayout', 'vpValueArea', 'vpExtendPoc', 'vpExtendVa', 'showPoc', 'showVa',
  'trendLineColor', 'trendLineWidth', 'trendLineStyle', 'levelsLineWidth', 'levelsLineStyle',
  'fibExtendLeft', 'fibExtendRight', 'visRanges',
];
export const TEMPLATE_FIELDS = DRAWING_FIELDS.filter((f) => !['name', 'groupId', 'hidden', 'locked', 'alert', 'text', 'visRanges'].includes(f));

const BOOL_FIELDS = ['hidden', 'locked', 'bold', 'italic', 'extendLeft', 'extendRight', 'alert',
  'fibExtend', 'fibReverse', 'middlePoint', 'middleLine', 'priceLabels', 'showStats',
  'wordWrap', 'showTextBg', 'showTextBorder', 'vpExtendPoc', 'vpExtendVa', 'fibExtendLeft', 'fibExtendRight'];
// Booleans that default true: stored only when false.
const BOOL_DEFAULT_TRUE = ['showLabels', 'showPrices', 'showLevels', 'showBandBg', 'showTrendLine', 'showPoc', 'showVa'];
const NUM_FIELDS = {
  textOpacity: [0, 1], fillOpacity: [0, 1], opacity: [0.05, 1],
  qty: [0, 1e12], accountSize: [0, 1e12], riskPct: [0, 1000], riskAmount: [0, 1e12],
  leverage: [1, 1000], vwapOffset: [-500, 500], vpRows: [1, 200], vpValueArea: [1, 100],
};

export function sanitizeDrawingFields(raw, { partial = false } = {}) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  const has = (k) => Object.prototype.hasOwnProperty.call(raw, k);
  if (has('name')) out.name = String(raw.name || '').slice(0, 80);
  if (has('groupId')) out.groupId = raw.groupId ? String(raw.groupId).slice(0, 48) : null;
  if (has('text')) out.text = String(raw.text ?? '').slice(0, 1000);
  if (LINE_STYLES.includes(raw.lineStyle)) out.lineStyle = raw.lineStyle;
  if (LINE_STYLES.includes(raw.trendLineStyle)) out.trendLineStyle = raw.trendLineStyle;
  if (LINE_STYLES.includes(raw.levelsLineStyle)) out.levelsLineStyle = raw.levelsLineStyle;
  if (isHexColor(raw.trendLineColor)) out.trendLineColor = raw.trendLineColor;
  for (const k of ['trendLineWidth', 'levelsLineWidth']) {
    if (has(k) && Number.isFinite(Number(raw[k]))) out[k] = Math.max(1, Math.min(4, Math.round(Number(raw[k]))));
  }
  for (const k of ['textColor', 'fillColor', 'textBgColor', 'textBorderColor']) {
    if (isHexColor(raw[k])) out[k] = raw[k];
  }
  if (has('fontSize') && Number.isFinite(Number(raw.fontSize))) {
    out.fontSize = Math.max(8, Math.min(48, Math.round(Number(raw.fontSize))));
  }
  for (const [k, [lo, hi]] of Object.entries(NUM_FIELDS)) {
    if (has(k) && Number.isFinite(Number(raw[k]))) {
      const v = Math.max(lo, Math.min(hi, Number(raw[k])));
      out[k] = (k === 'vpRows' || k === 'vwapOffset') ? Math.round(v) : v;
    }
  }
  for (const k of BOOL_FIELDS) if (typeof raw[k] === 'boolean') out[k] = raw[k];
  for (const k of BOOL_DEFAULT_TRUE) if (typeof raw[k] === 'boolean') out[k] = raw[k];
  if (['left', 'center', 'right'].includes(raw.labelsPosition)) out.labelsPosition = raw.labelsPosition;
  if (['left', 'center', 'right'].includes(raw.textAlign)) out.textAlign = raw.textAlign;
  if (['left', 'right'].includes(raw.priceLabelAlign)) out.priceLabelAlign = raw.priceLabelAlign;
  if (VWAP_SOURCES.includes(raw.vwapSource)) out.vwapSource = raw.vwapSource;
  if (['left', 'right'].includes(raw.vpLayout)) out.vpLayout = raw.vpLayout;
  if (Array.isArray(raw.vwapBands)) {
    out.vwapBands = raw.vwapBands.slice(0, 3).map((b, i) => ({
      mult: Math.max(0.1, Math.min(10, Number(b?.mult) || (i + 1))),
      visible: b?.visible !== false,
    }));
  }
  if (raw.visRanges && typeof raw.visRanges === 'object') {
    const vr = {};
    for (const k of ['minutes', 'hours', 'days', 'weeks']) {
      if (typeof raw.visRanges[k] === 'boolean') vr[k] = raw.visRanges[k];
    }
    if (Object.keys(vr).length) out.visRanges = vr;
  }
  const fibLevels = normalizeFibLevels(raw.fibLevels);
  if (fibLevels) out.fibLevels = fibLevels;
  if (Array.isArray(raw.levels)) {
    // Legacy levels array migrates into fibLevels (kept for old readers).
    const legacy = normalizeFibLevels(raw.levels);
    if (legacy) { out.levels = legacy.map((l) => l.ratio); if (!out.fibLevels) out.fibLevels = legacy; }
  }
  if (!partial) {
    // Load path: drop default-valued booleans so saved objects stay lean,
    // but never drop a field the user explicitly set away from default.
    for (const k of BOOL_FIELDS) if (out[k] === false) delete out[k];
    for (const k of BOOL_DEFAULT_TRUE) if (out[k] === true) delete out[k];
    if (!out.name) delete out.name;
    if (!out.groupId) delete out.groupId;
  }
  return out;
}

// Position sizing from Inputs: risk amount wins, else account*risk%; qty is
// derived when risk inputs are present, else the explicit qty.
export function positionSizing({ entry, stop, qty = 1, accountSize = 0, riskPct = 0, riskAmount = 0, leverage = 1 }) {
  const dist = Math.abs(Number(entry) - Number(stop));
  const risk = Number(riskAmount) > 0 ? Number(riskAmount)
    : (Number(accountSize) > 0 && Number(riskPct) > 0 ? (Number(accountSize) * Number(riskPct)) / 100 : 0);
  const derivedQty = risk > 0 && dist > 0 ? risk / dist : 0;
  const useQty = derivedQty > 0 ? derivedQty : (Number(qty) > 0 ? Number(qty) : 1);
  return {
    qty: useQty, riskAmount: risk || dist * useQty,
    notional: useQty * Math.abs(Number(entry) || 0),
    margin: leverage > 0 ? (useQty * Math.abs(Number(entry) || 0)) / leverage : 0,
  };
}

// Word wrap for text drawings: explicit newlines preserved; when wrap is on,
// lines break at maxChars on word boundaries (long words hard-break).
export function wrapTextLines(text, { wrap = false, maxChars = 28 } = {}) {
  const rawLines = String(text ?? '').split('\n');
  if (!wrap) return rawLines;
  const out = [];
  for (const raw of rawLines) {
    let line = '';
    for (const word of raw.split(/\s+/).filter(Boolean)) {
      let w = word;
      while (w.length > maxChars) {
        if (line) { out.push(line); line = ''; }
        out.push(w.slice(0, maxChars)); w = w.slice(maxChars);
      }
      if (!line) line = w;
      else if ((line + ' ' + w).length <= maxChars) line += ' ' + w;
      else { out.push(line); line = w; }
    }
    out.push(line);
  }
  return out.length ? out : [''];
}

// Colour picker: 10x8 swatch grid (grays + hue rows) and HSV helpers for the
// custom panel (SV square + hue slider + hex + opacity).
export function swatchGrid() {
  const grays = ['#ffffff', '#e8e9eb', '#d1d4dc', '#b2b5be', '#9598a1', '#787b86', '#5d606b', '#434651', '#2a2e39', '#131722'];
  const rows = [grays];
  const hues = [0, 24, 45, 90, 150, 190, 217, 260, 300, 340];
  const shades = [[92, 88], [85, 72], [78, 58], [70, 46], [62, 36], [54, 28], [46, 20]];
  for (const [sat, light] of shades) rows.push(hues.map((h) => hslToHex(h, sat, light)));
  return rows; // 8 rows x 10 cols
}
export function hslToHex(h, s, l) {
  const sn = s / 100; const ln = l / 100;
  const k = (n) => (n + h / 30) % 12;
  const a = sn * Math.min(ln, 1 - ln);
  const f = (n) => ln - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  const to = (v) => Math.round(v * 255).toString(16).padStart(2, '0');
  return `#${to(f(0))}${to(f(8))}${to(f(4))}`;
}
export function hexToHsv(hex) {
  const m = String(hex || '').match(/^#([0-9a-f]{6})$/i);
  if (!m) return { h: 217, s: 91, v: 100 };
  const int = parseInt(m[1], 16);
  const r = ((int >> 16) & 255) / 255; const g = ((int >> 8) & 255) / 255; const b = (int & 255) / 255;
  const max = Math.max(r, g, b); const min = Math.min(r, g, b); const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60; if (h < 0) h += 360;
  }
  return { h: Math.round(h), s: max ? Math.round((d / max) * 100) : 0, v: Math.round(max * 100) };
}
export function hsvToHex(h, s, v) {
  const sn = s / 100; const vn = v / 100;
  const c = vn * sn; const x = c * (1 - Math.abs(((h / 60) % 2) - 1)); const m = vn - c;
  const seg = Math.floor(h / 60) % 6;
  const rgb = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][seg];
  const to = (n) => Math.round((n + m) * 255).toString(16).padStart(2, '0');
  return `#${to(rgb[0])}${to(rgb[1])}${to(rgb[2])}`;
}


// ── Cross-timeframe persistence ─────────────────────────────────────────────
// Drawings are keyed by symbol only (TradingView/Altrady behaviour): the
// canonical store is { SYMBOL: { _all: [...drawings] } }. Legacy stores keyed
// drawings per timeframe { SYMBOL: { '1h': [...], '4h': [...] } }; merging
// unions every timeframe list, de-duplicated by drawing id, with the
// canonical _all copy winning over a legacy copy of the same drawing.
export const DRAWINGS_ALL_KEY = '_all';
export function mergeSymbolDrawings(symMap) {
  if (!symMap || typeof symMap !== 'object') return [];
  if (Array.isArray(symMap)) return symMap.slice();
  const byId = new Map();
  const order = [];
  const eat = (list, canonical) => {
    if (!Array.isArray(list)) return;
    for (const d of list) {
      if (!d || typeof d !== 'object') continue;
      const id = String(d.id || '');
      if (!id) { order.push(d); continue; }
      if (!byId.has(id)) { byId.set(id, d); order.push(id); }
      else if (canonical) byId.set(id, d);
    }
  };
  for (const [tf, list] of Object.entries(symMap)) {
    if (tf !== DRAWINGS_ALL_KEY) eat(list, false);
  }
  eat(symMap[DRAWINGS_ALL_KEY], true);
  return order.map((k) => (typeof k === 'string' ? byId.get(k) : k)).filter(Boolean);
}
export function canonicalDrawingStore(store) {
  const out = {};
  if (!store || typeof store !== 'object' || Array.isArray(store)) return out;
  for (const [sym, symMap] of Object.entries(store)) {
    const list = mergeSymbolDrawings(symMap);
    if (list.length) out[sym] = { [DRAWINGS_ALL_KEY]: list };
  }
  return out;
}
export function storeNeedsMigration(store) {
  if (!store || typeof store !== 'object') return false;
  return Object.values(store).some((symMap) => symMap && typeof symMap === 'object'
    && !Array.isArray(symMap)
    && Object.keys(symMap).some((k) => k !== DRAWINGS_ALL_KEY));
}
// Per-drawing timeframe visibility (TV Visibility tab ranges). Default: all.
export function visibleOnTimeframe(d, timeframeMinutes) {
  const vr = d?.visRanges;
  if (!vr || typeof vr !== 'object') return true;
  const mins = Number(timeframeMinutes) || 0;
  if (mins < 60) return vr.minutes !== false;
  if (mins < 1440) return vr.hours !== false;
  if (mins < 10080) return vr.days !== false;
  return vr.weeks !== false;
}
