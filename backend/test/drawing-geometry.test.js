'use strict';

// Pure geometry + renderer tests for the Scanr chart drawing tools
// (TradingView/Altrady semantics). The geometry module and catalogue are
// frontend ESM, imported dynamically; renderers run against a fake SVG DOM.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const FRONTEND = path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'chart');
const importFrontend = (file) => import(pathToFileURL(path.join(FRONTEND, file)).href);

let G; // drawingGeometry
let T; // drawingTemplates
test.before(async () => {
  G = await importFrontend('drawingGeometry.js');
  T = await importFrontend('drawingTemplates.js');
});

const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

// ── channels ────────────────────────────────────────────────────────────────

test('parallel channel: far edge is the perpendicular offset through the third point', () => {
  const a = { x: 0, y: 100 }; const b = { x: 100, y: 0 }; const c = { x: 30, y: 100 };
  const ch = G.parallelChannelCorners(a, b, c);
  // Offset is perpendicular to a-b (direction (1,-1)/sqrt2): dot = 0.
  const off = ch.off;
  assert.ok(near(off.x * 100 + off.y * -100, 0, 1e-6));
  // Far edge passes through c's perpendicular projection: c lies on line a2-b2.
  const cross = (ch.b2.x - ch.a2.x) * (c.y - ch.a2.y) - (ch.b2.y - ch.a2.y) * (c.x - ch.a2.x);
  assert.ok(near(cross, 0, 1e-6));
  // Edges parallel and equal length; midline halfway.
  assert.ok(near(G.dist(ch.a, ch.b), G.dist(ch.a2, ch.b2)));
  assert.ok(near(ch.midA.x, (ch.a.x + ch.a2.x) / 2));
  // Flat channel sanity: width is the vertical gap.
  const flat = G.parallelChannelCorners({ x: 0, y: 50 }, { x: 100, y: 50 }, { x: 40, y: 90 });
  assert.deepEqual(flat.a2, { x: 0, y: 90 });
  assert.deepEqual(flat.b2, { x: 100, y: 90 });
});

// ── pitchforks ──────────────────────────────────────────────────────────────

test('pitchfork family: distinct correct anchors', () => {
  const p0 = { x: 0, y: 100 }; const p1 = { x: 50, y: 0 }; const p2 = { x: 100, y: 80 };
  const std = G.pitchforkConstruction('pitchfork', p0, p1, p2);
  assert.deepEqual(std.origin, p0);
  assert.deepEqual(std.medianEnd, { x: 75, y: 40 });
  assert.deepEqual(std.tine1, p1);
  assert.deepEqual(std.tine2, p2);

  const schiff = G.pitchforkConstruction('schiffPitchfork', p0, p1, p2);
  assert.deepEqual(schiff.origin, { x: 0, y: 50 }); // halfway in price, same time
  assert.deepEqual(schiff.tine1, p1);

  const mod = G.pitchforkConstruction('modifiedSchiffPitchfork', p0, p1, p2);
  assert.deepEqual(mod.origin, { x: 25, y: 50 }); // midpoint of segment p0-p1
  assert.deepEqual(mod.tine1, p1); // tine through B (was missing)
  assert.deepEqual(mod.tine2, p2);

  const inside = G.pitchforkConstruction('insidePitchfork', p0, p1, p2);
  assert.deepEqual(inside.origin, p0);
  // Tines inside the pivot range: halfway from each pivot to the median end.
  assert.deepEqual(inside.tine1, { x: 62.5, y: 20 });
  assert.deepEqual(inside.tine2, { x: 87.5, y: 60 });
  assert.ok(G.dist(inside.tine1, inside.tine2) < G.dist(p1, p2));
});

// ── fib ─────────────────────────────────────────────────────────────────────

test('fib levels: ratio+price maths', () => {
  const lv = G.fibPriceLevels(100, 200, [0, 0.5, 0.618, 1, 1.618]);
  assert.deepEqual(lv.map((l) => l.price), [100, 150, 161.8, 200, 261.8]);
  assert.ok(T.TOOL_SPECS.fib);
  assert.deepEqual(G.FIB_RETRACE, [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1]); // only the 7 TV levels by default
  assert.ok(G.FIB_RETRACE_EXTENSIONS.includes(1.618));
  // Trend-based fib time keeps fractional coefficients (no rounding collapse).
  assert.ok(G.FIB_TIME_TREND_COEFFS.includes(0.382) && G.FIB_TIME_TREND_COEFFS.includes(2.618));
});

// ── gann ────────────────────────────────────────────────────────────────────

test('gann fan: 8/1 steepest, 1/8 shallowest, labels match slopes', () => {
  const a = { x: 0, y: 100 }; const b = { x: 80, y: 20 }; // dx=80, dy=-80
  const rays = G.gannFanRays(a, b);
  const byLabel = Object.fromEntries(rays.map((r) => [r.label, r]));
  // 8/1 crosses the top edge (y=20) at x=10; 1/8 crosses x=80 at y=90.
  assert.deepEqual(byLabel['8/1'].end, { x: 10, y: 20 });
  assert.deepEqual(byLabel['1/8'].end, { x: 80, y: 90 });
  assert.deepEqual(byLabel['1/1'].end, { x: 80, y: 20 });
  const slope = (r) => Math.abs(r.dir.y / r.dir.x);
  assert.ok(slope(byLabel['8/1']) > slope(byLabel['1/1']));
  assert.ok(slope(byLabel['1/1']) > slope(byLabel['1/8']));
  assert.ok(near(slope(byLabel['2/1']), 2));
  assert.ok(near(slope(byLabel['1/2']), 0.5));
});

// ── patterns / elliott ──────────────────────────────────────────────────────

test('pattern ratios: XABCD vs Cypher differ', () => {
  const prices = [100, 150, 120, 180, 110]; // X A B C D
  const x = G.patternRatios('xabcd', prices);
  const cy = G.patternRatios('cypherPattern', prices);
  assert.ok(near(x[0].value, 0.6)); // |B-A|/|X-A| = 30/50
  assert.ok(near(x[3].value, 0.8)); // |D-A|/|X-A| = 40/50
  assert.ok(near(cy[2].value, 0.875)); // |D-C|/|X-C| = 70/80
  assert.notDeepEqual(x, cy);
  const td = G.threeDrivesRatios([0, 100, 60, 140, 90, 170, 120]);
  assert.ok(near(td[0].value, 2)); // |140-60|/|60-100|
  assert.ok(near(td[1].value, 1.6)); // |170-90|/|90-140|
});

test('elliott label sets', () => {
  assert.deepEqual(G.ELLIOTT_LABELS.threeWaves, ['A', 'B', 'C']);
  assert.deepEqual(G.ELLIOTT_LABELS.elliottDoubleCombo, ['W', 'X', 'Y']);
  assert.deepEqual(G.ELLIOTT_LABELS.elliottTripleCombo, ['W', 'X', 'Y', 'Z']);
  assert.deepEqual(G.ELLIOTT_LABELS.eightWaves, ['1', '2', '3', '4', '5', 'a', 'b', 'c']);
  assert.equal(T.TOOL_SPECS.elliottTripleCombo.pts, 5);
  assert.equal(T.TOOL_SPECS.eightWaves.pts, 9);
  assert.equal(T.TOOL_SPECS.threeDrives.pts, 7);
  // Label side: peak above, trough below.
  const pts = [{ x: 0, y: 50 }, { x: 10, y: 10 }, { x: 20, y: 60 }, { x: 30, y: 20 }];
  assert.equal(G.labelAbove(pts, 1), true);
  assert.equal(G.labelAbove(pts, 2), false);
});

// ── regression / vwap / profile ─────────────────────────────────────────────

test('regression channel: least squares with ±2 sigma', () => {
  const candles = [10, 12, 14, 16, 18].map((close, i) => ({ time: i * 60, close }));
  const reg = G.regressionChannel(candles, 2);
  assert.ok(near(reg.slope, 2));
  assert.ok(near(reg.intercept, 10));
  assert.ok(near(reg.sd, 0)); // perfect line
  const noisy = [10, 13, 12, 17, 18].map((close, i) => ({ time: i * 60, close }));
  const reg2 = G.regressionChannel(noisy, 2);
  // Hand OLS: mean x=2, mean y=14; slope = 20/10 = 2; intercept = 10.
  assert.ok(near(reg2.slope, 2));
  assert.ok(near(reg2.intercept, 10));
  // Residuals 0,1,-2,1,0 -> var = 6/5 = 1.2, sd = sqrt(1.2); band = ±2sd.
  assert.ok(near(reg2.sd, Math.sqrt(1.2)));
  assert.ok(near(reg2.points[0].upper - reg2.points[0].mid, 2 * Math.sqrt(1.2)));
});

test('anchored VWAP tracks with bands', () => {
  const candles = [
    { time: 0, high: 12, low: 8, close: 10, volume: 100 },
    { time: 60, high: 22, low: 18, close: 20, volume: 100 },
    { time: 120, high: 32, low: 28, close: 30, volume: 200 },
  ];
  const s = G.anchoredVwapSeries(candles, 0);
  assert.equal(s.length, 3);
  assert.ok(near(s[0].vwap, 10));
  assert.ok(near(s[1].vwap, 15));
  assert.ok(near(s[2].vwap, 22.5));
  assert.ok(s[2].upper2 > s[2].upper1 && s[2].upper1 > s[2].vwap && s[2].vwap > s[2].lower1);
  // Anchoring at the second candle drops the first.
  assert.equal(G.anchoredVwapSeries(candles, 60).length, 2);
});

test('volume profile: POC and value area', () => {
  const candles = [];
  for (let i = 0; i < 10; i += 1) {
    candles.push({ time: i * 60, open: 100, high: 101, low: 99, close: 100.5, volume: i === 5 ? 1000 : 10 });
  }
  candles.push({ time: 600, open: 110, high: 111, low: 109, close: 109.5, volume: 5 });
  const prof = G.volumeProfile(candles, 24, 70);
  assert.ok(prof.pocPrice > 99 && prof.pocPrice < 101);
  assert.ok(prof.vah >= prof.pocPrice && prof.val <= prof.pocPrice);
  assert.ok(prof.buckets[prof.poc].up > 0); // up candles -> blue side
});

// ── position / range / forecast ─────────────────────────────────────────────

test('position maths: signs, ticks, amount, RR', () => {
  const long = G.positionMaths({ entry: 100, target: 110, stop: 95, qty: 2, tickSize: 0.01 });
  assert.ok(near(long.targetPct, 10));
  assert.ok(near(long.stopPct, -5));
  assert.equal(long.targetTicks, 1000);
  assert.equal(long.stopTicks, 500);
  assert.ok(near(long.targetAmount, 20));
  assert.ok(near(long.stopAmount, 10));
  assert.ok(near(long.rr, 2));
  const short = G.positionMaths({ entry: 100, target: 90, stop: 104, qty: 1, tickSize: 0.01 });
  assert.ok(near(short.targetPct, -10));
  assert.ok(near(short.stopPct, 4));
  assert.ok(near(short.rr, 2.5));
  // Roles are not re-sorted: target dragged below entry shows negative.
  const crossed = G.positionMaths({ entry: 100, target: 98, stop: 95, qty: 1, tickSize: 0.01 });
  assert.ok(crossed.targetDiff < 0 && crossed.targetPct < 0);
});

test('range maths', () => {
  const m = G.rangeMaths({ time: 0, price: 100 }, { time: 3600, price: 97.5 }, { barSec: 300, decimals: 2, volume: 1234 });
  assert.ok(near(m.diff, -2.5));
  assert.ok(near(m.pct, -2.5));
  assert.equal(m.ticks, -250);
  assert.equal(m.bars, 12);
  assert.equal(G.durationText(90061), '1d 1h');
});

test('forecast outcome respects the deadline', () => {
  const candles = [
    { time: 0, high: 101, low: 99 },
    { time: 60, high: 105, low: 100 },
    { time: 120, high: 120, low: 110 },
  ];
  // Target 110 by t=60: not reached in time, later candle must not count.
  assert.equal(G.forecastOutcome(candles, { time: 0, price: 100 }, { time: 60, price: 110 }), 'failure');
  assert.equal(G.forecastOutcome(candles, { time: 0, price: 100 }, { time: 120, price: 110 }), 'success');
  assert.equal(G.forecastOutcome(candles.slice(0, 1), { time: 0, price: 100 }, { time: 600, price: 110 }), 'pending');
});

// ── shapes / spiral / arcs / wedge ──────────────────────────────────────────

test('rotated rectangle corners stay parallel', () => {
  const { corners, width } = G.rotatedRectCorners({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 30, y: 40 });
  assert.deepEqual(corners[2], { x: 100, y: 40 });
  assert.deepEqual(corners[3], { x: 0, y: 40 });
  assert.ok(near(width, 40));
  const diag = G.rotatedRectCorners({ x: 0, y: 0 }, { x: 60, y: 80 }, { x: -40, y: 30 });
  // Opposite sides equal + parallel.
  assert.ok(near(G.dist(diag.corners[0], diag.corners[1]), G.dist(diag.corners[3], diag.corners[2])));
  assert.ok(near(G.dist(diag.corners[1], diag.corners[2]), G.dist(diag.corners[0], diag.corners[3])));
});

test('spiral is continuous and grows by phi per quarter turn', () => {
  const pts = G.spiralPoints({ x: 0, y: 0 }, { x: 10, y: 0 }, 10000);
  assert.ok(pts.length > 50);
  const at = (th) => pts.reduce((best, p) => (Math.abs(p.th - th) < Math.abs(best.th - th) ? p : best), pts[0]);
  const phi = (1 + Math.sqrt(5)) / 2;
  assert.ok(near(at(Math.PI / 2).r / at(0).r, phi, 0.05));
  // No jumps: consecutive radii change smoothly.
  for (let i = 1; i < pts.length; i += 1) assert.ok(Math.abs(pts[i].r - pts[i - 1].r) < pts[i].r * 0.2 + 1);
});

test('semicircle arcs bulge toward the second anchor; wedge sweep follows third click', () => {
  const arc = G.semicirclePoints({ x: 0, y: 0 }, 50, Math.PI / 2); // bulge downward (+y)
  assert.ok(Math.max(...arc.map((p) => p.y)) > 49);
  assert.ok(Math.min(...arc.map((p) => p.y)) >= -1e-9);
  const sweep = G.sectorSweep({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: -10, y: -10 });
  assert.ok(sweep.sweep < 0); // opens upward toward c, not the long way round
  assert.ok(Math.abs(sweep.sweep) <= Math.PI);
});

// ── bars / ghost / magnet ───────────────────────────────────────────────────

test('bars pattern copy preserves scale; ghost seed is stable', () => {
  const src = [
    { time: 0, open: 100, high: 105, low: 95, close: 102 },
    { time: 60, open: 102, high: 108, low: 101, close: 107 },
  ];
  const copied = G.barsPatternCopy(src, 200);
  assert.equal(copied[0].close, 200);
  assert.equal(copied[1].high - copied[1].low, 7); // original range kept
  const pts = [{ time: 100, price: 50 }, { time: 200, price: 60 }];
  assert.equal(G.ghostSeed(pts), G.ghostSeed(pts.map((p) => ({ ...p }))));
  const r1 = G.seededRandom(G.ghostSeed(pts));
  const r2 = G.seededRandom(G.ghostSeed(pts));
  assert.equal(r1(), r2());
});

test('magnet weak vs strong against the hovered candle', () => {
  const candle = { open: 100, high: 110, low: 90, close: 105 };
  const yForPrice = (p) => 200 - p; // 1px per unit
  // Pointer at price 104 (y=96): nearest OHLC is close 105, 1px away.
  assert.equal(G.magnetSnap({ mode: 'weak', price: 104, y: 96, candle, yForPrice }), 105);
  // Pointer at price 97.5 (y=102.5): nearest is open 100, 2.5px... within 14.
  assert.equal(G.magnetSnap({ mode: 'weak', price: 97.5, y: 102.5, candle, yForPrice }), 100);
  // Far from every level: weak does not snap, strong always does.
  const far = { mode: 'weak', price: 94, y: 106, candle, yForPrice, weakRadiusPx: 3 };
  assert.equal(G.magnetSnap(far), 94);
  assert.equal(G.magnetSnap({ ...far, mode: 'strong' }), 90);
  assert.equal(G.magnetSnap({ ...far, mode: 'off' }), 94);
  assert.equal(G.candleAtTime([{ time: 0 }, { time: 60 }, { time: 120 }], 90).time, 60);
});

// ── catalogue ───────────────────────────────────────────────────────────────

test('catalogue: TV order, Cross name, shortcuts, emoji picker', () => {
  assert.deepEqual(T.ALT_DRAW_GROUPS.map((g) => g.id),
    ['cursor', 'trendline', 'gannFib', 'patterns', 'forecast', 'shapes', 'annotations', 'emoji']);
  const cursorTools = T.ALT_DRAW_GROUPS[0].sections[0].tools.map((t) => t.label);
  assert.deepEqual(cursorTools, ['Cross', 'Dot', 'Arrow', 'Eraser']);
  assert.equal(T.TOOL_SPECS.trend.shortcut, 'Alt+T');
  assert.equal(T.TOOL_SPECS.hline.shortcut, 'Alt+H');
  assert.equal(T.TOOL_SPECS.fib.shortcut, 'Alt+F');
  const glyphCount = T.EMOJI_CATEGORIES.reduce((n, c) => n + c.glyphs.length, 0);
  assert.ok(glyphCount >= 80, `emoji picker has ${glyphCount} glyphs`);
  assert.equal(T.TOOL_SPECS.emoji.pts, 1);
  assert.equal(T.TOOL_SPECS.disjointAngle.pts, 4);
  assert.equal(T.TOOL_SPECS.disjointAngle.placementPts, 3);
  assert.equal(T.TOOL_SPECS.longPosition.placementPts, 1);
  const expanded = T.expandPlacement('disjointAngle', [
    { time: 0, price: 100 }, { time: 600, price: 110 }, { time: 0, price: 90 },
  ]);
  assert.deepEqual(expanded[3], { time: 600, price: 100 });
  const pos = T.expandPlacement('longPosition', [{ time: 0, price: 100 }], 60);
  assert.equal(pos.length, 3);
  assert.ok(pos[1].price > 100 && pos[2].price < 100);
});

// ── renderer smoke + distinctness ───────────────────────────────────────────

function fakeEl(tag, attrs = {}) {
  return {
    tag, attrs, children: [], textContent: '',
    appendChild(child) { this.children.push(child); return child; },
    setAttribute(k, v) { this.attrs[k] = v; },
  };
}

function renderCtx() {
  const candles = [];
  for (let i = 0; i < 60; i += 1) {
    const base = 100 + Math.sin(i / 5) * 8 + i * 0.2;
    candles.push({ time: i * 300, open: base, high: base + 2, low: base - 2, close: base + 1, volume: 1000 + i * 10 });
  }
  return {
    mk: fakeEl,
    line: (x1, y1, x2, y2, stroke, sw, dash) => fakeEl('line', { x1, y1, x2, y2, stroke, sw, dash }),
    addLabel: (g, x, y, text) => { const el = fakeEl('label'); el.textContent = text; g.appendChild(el); },
    px: (pt) => ({ x: pt.time / 30, y: 400 - pt.price * 2 }),
    hexToRgba: (hex, a) => `rgba(${hex},${a})`,
    pw: 900, ph: 500,
    fmt: (v) => Number(v).toFixed(2),
    fmtTime: (t) => String(t),
    intraday: true, preview: false, selected: true,
    rec: { segments: [], boxes: [], points: [] },
    series: null, candles,
    barSec: () => 300,
    xForTime: (t) => t / 30,
    yForPrice: (p) => 400 - p * 2,
    font: 'sans-serif',
  };
}

function samplePoints(spec) {
  const base = [
    { time: 600, price: 100 }, { time: 3600, price: 120 }, { time: 6600, price: 105 },
    { time: 9600, price: 130 }, { time: 12600, price: 110 }, { time: 15600, price: 135 },
    { time: 18600, price: 115 }, { time: 21600, price: 140 }, { time: 24600, price: 125 },
  ];
  if (spec.pts === 'multi') return base.slice(0, 5);
  if (spec.pts === 'free') return base.slice(0, 4);
  return base.slice(0, Math.max(1, spec.pts));
}

function renderTool(type, points) {
  const ctx = renderCtx();
  const g = fakeEl('g');
  const spec = T.TOOL_SPECS[type];
  T.renderDrawing(g, {
    id: 'test1', type, points: points || samplePoints(spec),
    color: '#2962FF', width: 1.5, text: spec.defaultText || 'Text|Value|A|B',
  }, ctx);
  const texts = [];
  const walk = (el) => { if (el.textContent) texts.push(el.textContent); el.children.forEach(walk); };
  walk(g);
  return { g, ctx, texts, childCount: g.children.length };
}

test('every tool renders geometry without throwing', () => {
  const ids = Object.keys(T.TOOL_SPECS).filter((id) => T.TOOL_SPECS[id].pts !== 0 && id !== 'measure');
  assert.ok(ids.length >= 100, `expected 100+ tools, got ${ids.length}`);
  for (const id of ids) {
    const { childCount, ctx } = renderTool(id);
    assert.ok(childCount > 0, `${id} rendered nothing`);
    assert.ok(ctx.rec.segments.length + ctx.rec.boxes.length + ctx.rec.points.length > 0,
      `${id} recorded no hit geometry`);
  }
});

test('formerly identical tools now render distinctly', () => {
  const pts3 = samplePoints(T.TOOL_SPECS.parallelChannel);
  const par = renderTool('parallelChannel', pts3);
  const priceCh = renderTool('priceChannelLine', pts3);
  const parLine = renderTool('parallelStraightLine', pts3);
  // Price channel has 3 extended lines, parallel line 2, channel has fill.
  assert.notEqual(priceCh.ctx.rec.segments.length, parLine.ctx.rec.segments.length);
  assert.ok(par.ctx.rec.boxes.length > priceCh.ctx.rec.boxes.length); // fill box vs none

  const gSq = renderTool('gannSquare');
  const gFixed = renderTool('gannSquareFixed');
  assert.notDeepEqual(
    gSq.ctx.rec.segments.slice(0, 4), gFixed.ctx.rec.segments.slice(0, 4));

  const x = renderTool('xabcd');
  const cy = renderTool('cypherPattern');
  assert.notDeepEqual(x.ctx.rec.boxes, cy.ctx.rec.boxes);
  assert.ok(x.texts.includes('X') && cy.texts.includes('X'));

  const pf = renderTool('pitchfork');
  const schiff = renderTool('schiffPitchfork');
  const mod = renderTool('modifiedSchiffPitchfork');
  const inside = renderTool('insidePitchfork');
  const segKey = (r) => JSON.stringify(r.ctx.rec.segments.slice(0, 6));
  assert.notEqual(segKey(pf), segKey(schiff));
  assert.notEqual(segKey(schiff), segKey(mod));
  assert.notEqual(segKey(mod), segKey(inside));
});

test('labels carry ratio+price / position pills / range stats', () => {
  const fib = renderTool('fib', [{ time: 600, price: 100 }, { time: 6600, price: 200 }]);
  assert.ok(fib.texts.some((t) => t.startsWith('0.618 (161.80)')), fib.texts.join(' | '));
  const pos = renderTool('longPosition', [
    { time: 600, price: 100 }, { time: 6600, price: 110 }, { time: 6600, price: 95 },
  ]);
  assert.ok(pos.texts.some((t) => t.startsWith('Target | +10.00 (+10.00%) 1000 | Amount 10.00')), pos.texts.join(' | '));
  assert.ok(pos.texts.some((t) => t.startsWith('LONG 1 @ 100.00 | R:R 2.00 | PnL 0.00')));
  assert.ok(pos.texts.some((t) => t.startsWith('Stop | -5.00 (-5.00%) 500 | Amount 5.00')));
  const range = renderTool('priceRange', [{ time: 600, price: 100 }, { time: 6600, price: 97.5 }]);
  assert.ok(range.texts.some((t) => t.includes('-2.50 (-2.50%) -250')), range.texts.join(' | '));
  const tz = renderTool('fibTimeZone', [{ time: 600, price: 100 }, { time: 3600, price: 110 }]);
  assert.ok(tz.texts.includes('0') && tz.texts.includes('1') && tz.texts.includes('8'));
});

test('handles sit on the geometry', () => {
  const ctx = renderCtx();
  const channel = {
    id: 'c1', type: 'parallelChannel',
    points: [{ time: 600, price: 100 }, { time: 6600, price: 120 }, { time: 3600, price: 90 }],
  };
  const handles = T.handlePointsFor(channel, ctx);
  assert.equal(handles.length, 6); // 4 corners + 2 edge midpoints
  const seg = {
    id: 's1', type: 'horizontalSegment',
    points: [{ time: 600, price: 100 }, { time: 6600, price: 130 }],
  };
  const segHandles = T.handlePointsFor(seg, ctx);
  assert.equal(segHandles[0].y, segHandles[1].y); // both ends on the line
  const reg = {
    id: 'r1', type: 'regressionTrend',
    points: [{ time: 0, price: 0 }, { time: 17700, price: 0 }],
  };
  const regHandles = T.handlePointsFor(reg, ctx);
  assert.equal(regHandles.length, 2);
  assert.ok(regHandles.every((h) => h.kind === 'regressionEnd'));
  const fixed = {
    id: 'g1', type: 'gannSquareFixed',
    points: [{ time: 600, price: 120 }, { time: 6600, price: 100 }],
  };
  const fixedHandles = T.handlePointsFor(fixed, ctx);
  assert.equal(fixedHandles.length, 2);
  // Catalog: exactly P1 anchor corner + P2 control inside the square.
  assert.deepEqual(fixedHandles.map((h) => [h.kind, h.index]), [['gannFixed', 0], ['gannFixed', 1]]);
  assert.deepEqual([fixedHandles[0].x, fixedHandles[0].y], [20, 160]); // P1 px
  assert.deepEqual([fixedHandles[1].x, fixedHandles[1].y], [220, 200]); // P2 px
  const rot = {
    id: 'rr', type: 'rotatedRectangle',
    points: [{ time: 600, price: 100 }, { time: 6600, price: 120 }, { time: 3600, price: 90 }],
  };
  assert.equal(T.handlePointsFor(rot, ctx).length, 6); // 4 corners + 2 short-side mids
});

// ── Altrady/TV drawing-settings deltas ──────────────────────────────────────

test('gann flyout order: Box, Square Fixed, Square, Fan', () => {
  const gann = T.ALT_DRAW_GROUPS.find((g) => g.id === 'gannFib')
    .sections.find((sec) => sec.title === 'Gann').tools.map((t) => t.id);
  assert.deepEqual(gann, ['tvGannBox', 'gannSquareFixed', 'gannSquare', 'gannFan']);
});

test('defaults: #1677FF stroke, violet rectangle, light-gray 14px text', () => {
  assert.equal(G.DRAWING_DEFAULT_COLOR, '#1677FF');
  assert.equal(G.TV_BLUE, '#1677FF');
  assert.equal(G.toolDefaults('trend', {}).color, '#1677FF');
  assert.equal(G.toolDefaults('trend', { color: '#F23645' }).color, '#F23645');
  const rect = G.toolDefaults('rect', { color: '#1677FF' });
  assert.equal(rect.color, '#9c27b0');
  assert.equal(rect.fillColor, '#9c27b0');
  assert.ok(rect.fillOpacity > 0 && rect.fillOpacity < 1);
  for (const type of ['text', 'anchoredText']) {
    const d = G.toolDefaults(type, {});
    assert.equal(d.textColor, '#d1d4dc');
    assert.equal(d.fontSize, 14);
  }
  // Rectangle preview renders violet border + translucent purple fill.
  const ctx = renderCtx(); ctx.preview = true;
  const g = fakeEl('g');
  T.renderDrawing(g, { id: 'r', type: 'rect', points: [{ time: 600, price: 100 }, { time: 3600, price: 120 }], ...G.toolDefaults('rect', {}) }, ctx);
  const rectEl = g.children.find((c) => c.tag === 'rect');
  assert.equal(rectEl.attrs.stroke, '#9c27b0');
  assert.match(String(rectEl.attrs.fill), /156, 39, 176|#9c27b0/);
});

test('fib colours, Altrady default levels incl extensions, legacy migration', () => {
  assert.equal(G.fibLevelColor(0), '#787b86');
  assert.equal(G.fibLevelColor(0.236), '#F23645');
  assert.equal(G.fibLevelColor(0.382), '#ff9800');
  assert.equal(G.fibLevelColor(0.5), '#089981'); // teal
  assert.equal(G.fibLevelColor(0.618), '#4caf50'); // green
  assert.equal(G.fibLevelColor(0.786), '#00bcd4'); // cyan
  assert.equal(G.fibLevelColor(1), '#1677FF'); // blue
  const def = G.defaultFibLevels();
  assert.deepEqual(def.filter((l) => l.visible).map((l) => l.ratio),
    [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618, 4.236]);
  // Intermediate extensions exist in settings but start unchecked.
  for (const r of [1.272, 1.414, 2, 2.272, 3, 4.618]) {
    assert.equal(def.find((l) => l.ratio === r).visible, false, `level ${r}`);
  }
  assert.equal(G.fibLevelColor(1.618), '#2962FF');
  assert.equal(G.fibLevelColor(2.618), '#F23645');
  assert.equal(G.fibLevelColor(3.618), '#9c27b0');
  assert.equal(G.fibLevelColor(4.236), '#e91e63');
  assert.deepEqual(G.fibLabelPlacement('left', 200, 600), { x: 194, align: 'right' });
  assert.deepEqual(G.fibLabelPlacement('right', 200, 600), { x: 606, align: 'left' });
  // Legacy number array migrates to per-level objects.
  const legacy = G.normalizeFibLevels([0, 0.5, 1.618]);
  assert.deepEqual(legacy.map((l) => l.ratio), [0, 0.5, 1.618]);
  assert.equal(legacy[1].color, '#089981');
  // Schema sanitize migrates levels -> fibLevels and keeps both.
  const clean = G.sanitizeDrawingFields({ levels: [0, 0.618] });
  assert.equal(clean.fibLevels.length, 2);
  assert.deepEqual(clean.levels, [0, 0.618]);
});

test('fib renderer: hidden levels, reverse, extend, labels left, band toggle', () => {
  const pts = [{ time: 600, price: 100 }, { time: 6600, price: 200 }];
  const base = renderTool('fib', pts);
  assert.ok(base.texts.some((t) => t.startsWith('0.618 (161.80)')));
  assert.ok(base.texts.some((t) => t.startsWith('1.618 (261.80)'))); // extensions on by default
  assert.ok(base.texts.some((t) => t.startsWith('4.236')));
  const ctx = renderCtx(); const g = fakeEl('g');
  T.renderDrawing(g, {
    id: 'f', type: 'fib', points: pts, color: '#1677FF', width: 1,
    fibLevels: G.defaultFibLevels().map((l) => (l.ratio === 0.5 ? { ...l, visible: false } : l)),
    showBandBg: false, showTrendLine: false,
  }, ctx);
  const texts = [];
  const walk = (el) => { if (el.textContent) texts.push(el.textContent); el.children.forEach(walk); };
  walk(g);
  assert.ok(!texts.some((t) => t.startsWith('0.5 ')));
  assert.equal(ctx.rec.boxes.length, 0); // bands off
  // Reverse swaps the price mapping: 0.618 now measures from the top.
  const rev = renderTool('fib', pts);
  void rev;
  const ctx2 = renderCtx(); const g2 = fakeEl('g');
  T.renderDrawing(g2, { id: 'f2', type: 'fib', points: pts, fibReverse: true, fibExtend: true }, ctx2);
  const texts2 = [];
  const walk2 = (el) => { if (el.textContent) texts2.push(el.textContent); el.children.forEach(walk2); };
  walk2(g2);
  assert.ok(texts2.some((t) => t.startsWith('0.618 (138.20)')), texts2.join(' | '));
  assert.ok(ctx2.rec.segments.some((sgm) => sgm[0] === 0 && sgm[2] === 900)); // extended full width
});

test('segment anchor normalization + zero-length H-segment rejection', () => {
  const h = G.normalizeAnchors('horizontalSegment', [{ time: 0, price: 100 }, { time: 600, price: 130 }]);
  assert.equal(h[1].price, 100);
  const v = G.normalizeAnchors('verticalSegment', [{ time: 0, price: 100 }, { time: 600, price: 130 }]);
  assert.equal(v[1].time, 0);
  const vr = G.normalizeAnchors('verticalRayLine', [{ time: 0, price: 100 }, { time: 600, price: 130 }]);
  assert.equal(vr[1].time, 0);
  assert.ok(G.isDegenerateDrawing('horizontalSegment', [{ time: 5, price: 1 }, { time: 5, price: 1 }]));
  assert.ok(!G.isDegenerateDrawing('horizontalSegment', h));
  // expandPlacement (placement path) normalizes too.
  assert.equal(T.expandPlacement('horizontalSegment', [{ time: 0, price: 100 }, { time: 600, price: 130 }])[1].price, 100);
});

test('price line dash respects line style', () => {
  const mk = (lineStyle) => {
    const ctx = renderCtx(); const g = fakeEl('g');
    T.renderDrawing(g, { id: 'p', type: 'priceLine', points: [{ time: 600, price: 100 }], color: '#1677FF', width: 1, lineStyle }, ctx);
    return g.children.find((c) => c.tag === 'line').attrs.dash;
  };
  assert.equal(mk(undefined), '4 4'); // TV default dashed
  assert.equal(mk('solid'), '');
  assert.equal(mk('dotted'), '2 4');
  assert.equal(mk('dashed'), '7 5');
});

test('VP bars teal/red, POC red, rows/value-area/extend inputs wired', () => {
  const pts = [{ time: 0, price: 100 }, { time: 17700, price: 120 }];
  const ctx = renderCtx();
  ctx.candles = ctx.candles.map((c, i) => (i % 2 ? { ...c, open: c.close + 1 } : c)); // mix down candles
  const g = fakeEl('g');
  T.renderDrawing(g, { id: 'vp', type: 'fixedRangeVolumeProfile', points: pts, vpRows: 10, vpValueArea: 50, vpExtendPoc: true }, ctx);
  const fills = g.children.filter((c) => c.tag === 'rect').map((c) => String(c.attrs.fill));
  assert.ok(fills.some((f) => f.includes('8, 153, 129')), fills.join(',')); // teal up
  assert.ok(fills.some((f) => f.includes('242, 54, 69')), fills.join(',')); // red down
  const pocLine = g.children.find((c) => c.tag === 'line' && c.attrs.stroke === '#F23645');
  assert.ok(pocLine);
  assert.equal(pocLine.attrs.x1, 0); // extended
  assert.equal(pocLine.attrs.x2, 900);
});

test('VWAP source, bands and offset inputs', () => {
  const candles = [
    { time: 0, open: 10, high: 12, low: 8, close: 10, volume: 100 },
    { time: 60, open: 20, high: 22, low: 18, close: 20, volume: 100 },
  ];
  assert.equal(G.vwapSourcePrice(candles[0], 'hlc3'), 10);
  assert.equal(G.vwapSourcePrice(candles[0], 'hl2'), 10);
  assert.equal(G.vwapSourcePrice(candles[0], 'close'), 10);
  assert.equal(G.anchoredVwapSeries(candles, 0, { source: 'high' })[0].vwap, 12);
  const off = G.anchoredVwapSeries(candles, 0, { offset: 1 });
  assert.equal(off[0].time, 60);
  assert.ok(G.anchoredVwapSeries(candles, 0)[1].upper3 > G.anchoredVwapSeries(candles, 0)[1].upper2);
});

test('floating toolbar capability map', () => {
  const ch = G.toolCapabilities('parallelChannel');
  assert.equal(ch.text, false); assert.equal(ch.font, false); assert.equal(ch.addText, false);
  const fib = G.toolCapabilities('fib');
  assert.equal(fib.alert, false); assert.equal(fib.fill, false);
  assert.equal(fib.text, true); assert.equal(fib.font, true); // Altrady fib toolbar has A + 14
  assert.ok(fib.settings && fib.lock && fib.remove && fib.templates);
  assert.equal(fib.clone, false); assert.equal(fib.bringFront, false);
  const text = G.toolCapabilities('text');
  assert.equal(text.text, true); assert.equal(text.font, true);
  assert.equal(text.line, false); assert.equal(text.fill, false);
  assert.equal(text.width, false); assert.equal(text.style, false); assert.equal(text.alert, false);
  assert.ok(text.settings && text.lock && text.remove && text.templates);
  const vwap = G.toolCapabilities('anchoredVwap');
  assert.equal(vwap.fill, false); assert.equal(vwap.text, false); assert.equal(vwap.alert, false);
  assert.equal(vwap.line, true); assert.equal(vwap.width, true);
  const vp = G.toolCapabilities('fixedRangeVolumeProfile');
  assert.equal(vp.line, false); assert.equal(vp.fill, false); assert.equal(vp.text, false);
  assert.equal(vp.width, true); assert.ok(vp.settings && vp.lock && vp.remove);
  assert.deepEqual(G.TEXT_SIZES, [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 28, 32, 40, 48]);
  assert.deepEqual(G.LINE_WIDTHS, [1, 2, 3, 4]);
  for (const id of Object.keys(T.TOOL_SPECS)) {
    assert.equal(G.toolCapabilities(id).settings, true, `settings gear missing: ${id}`);
  }
});

test('schema: all settings fields survive sanitize (no stripping on reload)', () => {
  const raw = {
    name: 'My trend', groupId: 'g1', textColor: '#ff0000', textOpacity: 0.5, fontSize: 48,
    fillColor: '#9c27b0', fillOpacity: 0.2, opacity: 0.9, lineStyle: 'dotted',
    middlePoint: true, middleLine: true, priceLabels: true, priceLabelAlign: 'left', showStats: true,
    fibExtend: true, fibReverse: true, showPrices: false, showLevels: false,
    labelsPosition: 'right', showBandBg: false, showTrendLine: false,
    textAlign: 'center', wordWrap: true, showTextBg: true, textBgColor: '#1e222d',
    showTextBorder: true, textBorderColor: '#ffffff', italic: true,
    accountSize: 10000, riskPct: 1, riskAmount: 100, qty: 2, leverage: 5,
    vwapSource: 'ohlc4', vwapBands: [{ mult: 1.5, visible: true }], vwapOffset: 3,
    vpRows: 48, vpLayout: 'left', vpValueArea: 80, vpExtendPoc: true, vpExtendVa: true,
    showPoc: false, showVa: false, alert: true, hidden: true, locked: true,
    trendLineColor: '#787b86', trendLineWidth: 2, trendLineStyle: 'dashed',
    levelsLineWidth: 2, levelsLineStyle: 'solid', fibExtendLeft: true, fibExtendRight: true,
  };
  const clean = G.sanitizeDrawingFields(raw);
  for (const k of Object.keys(raw)) assert.ok(k in clean, `field stripped: ${k}`);
  assert.equal(clean.fontSize, 48);
  // Partial (patch) keeps explicit false booleans; load path drops defaults.
  assert.equal(G.sanitizeDrawingFields({ hidden: false }, { partial: true }).hidden, false);
  assert.ok(!('hidden' in G.sanitizeDrawingFields({ hidden: false })));
  // Template fields exclude identity/state fields.
  assert.ok(!G.TEMPLATE_FIELDS.includes('groupId') && !G.TEMPLATE_FIELDS.includes('alert'));
  assert.ok(G.TEMPLATE_FIELDS.includes('fibLevels') && G.TEMPLATE_FIELDS.includes('vwapBands'));
});

test('position sizing from Inputs (risk amount, account %, leverage)', () => {
  const byPct = G.positionSizing({ entry: 100, stop: 95, accountSize: 10000, riskPct: 1, leverage: 2 });
  assert.ok(near(byPct.qty, 20)); // 100 risk / 5 distance
  assert.ok(near(byPct.margin, 1000)); // 20*100/2
  const byAmt = G.positionSizing({ entry: 100, stop: 90, riskAmount: 50, qty: 99 });
  assert.ok(near(byAmt.qty, 5));
  const plain = G.positionSizing({ entry: 100, stop: 90, qty: 3 });
  assert.equal(plain.qty, 3);
});

test('text wrap + colour picker grid/hsv', () => {
  assert.deepEqual(G.wrapTextLines('hello world again', { wrap: true, maxChars: 11 }), ['hello world', 'again']);
  assert.deepEqual(G.wrapTextLines('a\nb', { wrap: false }), ['a', 'b']);
  const grid = G.swatchGrid();
  assert.equal(grid.length, 8);
  assert.ok(grid.every((row) => row.length === 10));
  assert.match(G.hsvToHex(217, 91, 100), /^#[0-9a-f]{6}$/); // ~#1677ff within HSV rounding
  const hsv = G.hexToHsv('#1677FF');
  assert.ok(Math.abs(hsv.h - 215) <= 2 && hsv.v === 100);
});

test('trend stats / middle / price labels render when enabled', () => {
  const pts = [{ time: 600, price: 100 }, { time: 6600, price: 120 }];
  const ctx = renderCtx(); const g = fakeEl('g');
  T.renderDrawing(g, {
    id: 't', type: 'trend', points: pts, color: '#1677FF', width: 1,
    middlePoint: true, middleLine: true, priceLabels: true, showStats: true,
  }, ctx);
  const texts = [];
  const walk = (el) => { if (el.textContent) texts.push(el.textContent); el.children.forEach(walk); };
  walk(g);
  assert.ok(texts.some((t) => t.includes('+20.00')), texts.join(' | '));
  assert.ok(texts.includes('100.00') && texts.includes('120.00'));
});

test('text renderer: wrap, background, border, alignment, opacity', () => {
  const ctx = renderCtx(); const g = fakeEl('g');
  T.renderDrawing(g, {
    id: 'tx', type: 'text', points: [{ time: 600, price: 100 }],
    text: 'hello world again and again and again', wordWrap: true, showTextBg: true,
    showTextBorder: true, textAlign: 'center', textOpacity: 0.5,
  }, ctx);
  const textEls = g.children.filter((c) => c.tag === 'text');
  assert.ok(textEls.length >= 2, 'wrapped to multiple lines');
  assert.equal(textEls[0].attrs.fill, '#d1d4dc');
  assert.equal(Number(textEls[0].attrs['font-size']), 14);
  assert.equal(textEls[0].attrs['text-anchor'], 'middle');
  assert.ok(g.children.some((c) => c.tag === 'rect' && c.attrs.stroke === '#d1d4dc'));
});

test('cross-timeframe store merge + visibility ranges', () => {
  const merged = G.mergeSymbolDrawings({
    '15m': [{ id: 'a' }, { id: 'b' }],
    '4h': [{ id: 'b', color: '#f00' }, { id: 'c' }],
  });
  assert.deepEqual(merged.map((x) => x.id), ['a', 'b', 'c']);
  const canonical = G.canonicalDrawingStore({ BTCUSDT: { '1h': [{ id: 'a' }] }, ETHUSDT: {} });
  assert.deepEqual(Object.keys(canonical), ['BTCUSDT']);
  assert.deepEqual(Object.keys(canonical.BTCUSDT), ['_all']);
  assert.equal(G.storeNeedsMigration({ BTCUSDT: { '1h': [] } }), true);
  assert.equal(G.storeNeedsMigration(canonical), false);
  // Visibility ranges: default all; restricted drawing hides per range.
  assert.equal(G.visibleOnTimeframe({}, 15), true);
  assert.equal(G.visibleOnTimeframe({ visRanges: { minutes: false } }, 15), false);
  assert.equal(G.visibleOnTimeframe({ visRanges: { minutes: false } }, 240), true);
  assert.equal(G.visibleOnTimeframe({ visRanges: { hours: false } }, 240), false);
  assert.equal(G.visibleOnTimeframe({ visRanges: { days: false } }, 1440), false);
  assert.equal(G.visibleOnTimeframe({ visRanges: { weeks: false } }, 10080), false);
  assert.equal(G.visibleOnTimeframe({ visRanges: { weeks: false } }, 1440), true);
  // visRanges survives sanitize, junk is dropped.
  assert.deepEqual(G.sanitizeDrawingFields({ visRanges: { minutes: false, bogus: true } }).visRanges,
    { minutes: false });
});

test('every tool exposes settings gear; dead caps trimmed', () => {
  for (const id of Object.keys(T.TOOL_SPECS)) {
    assert.equal(G.toolCapabilities(id).settings, true, `${id} settings`);
    assert.equal(G.toolCapabilities(id).lock, true, `${id} lock`);
    assert.equal(G.toolCapabilities(id).remove, true, `${id} remove`);
  }
  assert.equal(G.toolCapabilities('trend').fill, false);
  assert.equal(G.toolCapabilities('fiveWaves').fill, false);
  assert.equal(G.toolCapabilities('fiveWaves').alert, false);
  assert.equal(G.toolCapabilities('tvGannBox').fill, true);
  assert.equal(G.toolCapabilities('rect').fill, true);
});

test('fib extension/channel editable default levels', () => {
  const ext = G.defaultLevelsFor('fibonacciExtension');
  assert.ok(ext.some((l) => l.ratio === 1.618 && l.visible));
  assert.ok(ext.every((l) => l.color && l.labelMode === 'text'));
  const chan = G.defaultLevelsFor('fibonacciLine');
  assert.ok(chan.some((l) => l.ratio === 3.618));
});

test('channel extend-left/right stretches edges to pane', () => {
  const pts = [{ time: 600, price: 100 }, { time: 6600, price: 120 }, { time: 3600, price: 90 }];
  const ctx = renderCtx(); const g = fakeEl('g');
  T.renderDrawing(g, {
    id: 'ch', type: 'parallelChannel', points: pts, color: '#1677FF', width: 1,
    extendLeft: true, extendRight: true,
  }, ctx);
  const xs = [];
  const walk = (el) => {
    for (const k of ['x1', 'x2']) if (el.attrs?.[k] != null) xs.push(Number(el.attrs[k]));
    el.children.forEach(walk);
  };
  walk(g);
  assert.ok(Math.min(...xs) <= 1, `extends to left edge: ${Math.min(...xs)}`);
  assert.ok(Math.max(...xs) >= ctx.pw - 1, `extends to right edge: ${Math.max(...xs)}`);
});

test('caps match renderer: forecast/shapes/pitchfork dead controls removed', () => {
  for (const id of ['longPosition', 'forecast', 'barsPattern', 'priceRange']) {
    const c = G.toolCapabilities(id);
    assert.equal(c.fill, false, id); assert.equal(c.text, false, id);
    assert.equal(c.font, false, id); assert.equal(c.settings, true, id);
  }
  assert.equal(G.toolCapabilities('rect').text, false);
  assert.equal(G.toolCapabilities('rect').fill, true);
  assert.equal(G.toolCapabilities('pitchfork').line, false);
  assert.equal(G.toolCapabilities('pitchfan').style, false);
  assert.equal(G.toolCapabilities('priceChannelLine').fill, false);
  assert.equal(G.toolCapabilities('ray').text, false);
  assert.equal(G.toolCapabilities('trend').text, true);
  assert.equal(G.toolCapabilities('emoji').font, true);
  assert.equal(G.toolCapabilities('emoji').line, false);
  assert.equal(G.toolDefaults('longPosition').accountSize, 10000);
  assert.ok(G.toolDefaults('anchoredVwap').vwapBands.every((b) => b.visible));
});
