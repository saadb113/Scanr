'use strict';
// E2E audit fix round — drawings regression tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const CHART = path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'chart');
const imp = (f) => import(pathToFileURL(path.join(CHART, f)).href);
const src = (f) => fs.readFileSync(path.join(CHART, f), 'utf8');
let G; let T;
test.before(async () => { G = await imp('drawingGeometry.js'); T = await imp('drawingTemplates.js'); });

function fakeEl(tag, attrs = {}) {
  return { tag, attrs, children: [], textContent: '',
    appendChild(c) { this.children.push(c); return c; },
    setAttribute(k, v) { this.attrs[k] = v; } };
}
function ctx(preview = false) {
  return { mk: fakeEl,
    line: (x1, y1, x2, y2, stroke, sw, dash) => fakeEl('line', { x1, y1, x2, y2, stroke, sw, dash }),
    addLabel: (g, x, y, text) => { const el = fakeEl('label'); el.textContent = text; g.appendChild(el); },
    px: (pt) => ({ x: pt.time / 30, y: 400 - pt.price * 2 }),
    hexToRgba: (hex, a) => `rgba(${hex},${a})`, pw: 900, ph: 500,
    fmt: (v) => Number(v).toFixed(2), fmtTime: String, intraday: true,
    preview, selected: true, rec: { segments: [], boxes: [], points: [] },
    series: null, candles: [], barSec: () => 300,
    xForTime: (t) => t / 30, yForPrice: (p) => 400 - p * 2, font: 'sans' };
}
const pts = [{ time: 6000, price: 100 }, { time: 12000, price: 120 }, { time: 18000, price: 105 }, { time: 24000, price: 130 }];
function render(type, extra = {}, points = pts, preview = false) {
  const c = ctx(preview); const g = fakeEl('g');
  T.renderDrawing(g, { id: 'x', type, points, color: '#2962FF', width: 1, ...extra }, c);
  const texts = []; const walk = (el) => { if (el.textContent) texts.push(el.textContent); el.children.forEach(walk); };
  walk(g);
  return { g, c, texts };
}

test('B1 extend-left alone extends trend/channel/flat/disjoint to left edge', () => {
  for (const type of ['trend', 'parallelChannel', 'flatBottom', 'disjointAngle']) {
    const plain = render(type);
    const left = render(type, { extendLeft: true });
    const minX = (r) => Math.min(...r.c.rec.segments.flatMap((s) => [s[0], s[2]]));
    assert.ok(minX(left) < minX(plain) - 50, `${type} extend-left was a no-op`);
    assert.ok(minX(left) <= 1, `${type} should reach pane edge, got ${minX(left)}`);
  }
  // extend-right alone still works and does not extend left
  const right = render('trend', { extendRight: true });
  assert.ok(Math.max(...right.c.rec.segments.flatMap((s) => [s[0], s[2]])) >= 899);
});

test('B3 partial preview renders for 17 multi-anchor tools after 1st click + hover', () => {
  const tools = ['pitchfork', 'schiffPitchfork', 'modifiedSchiffPitchfork', 'insidePitchfork',
    'flatBottom', 'fibonacciExtension', 'fibonacciLine', 'trendBasedFibTime', 'fibWedge',
    'pitchfan', 'rotatedRectangle', 'triangle', 'arc', 'curve', 'doubleCurve', 'parallelogram', 'disjointAngle'];
  assert.equal(tools.length, 17);
  for (const type of tools) {
    const r = render(type, {}, pts.slice(0, 2), true);
    assert.ok(r.c.rec.segments.length >= 1, `${type} partial preview drew nothing`);
  }
});

test('B4 dead controls trimmed; fib/emoji caps honest', () => {
  assert.equal(G.toolCapabilities('fibonacciExtension').line, false);
  assert.equal(G.toolCapabilities('gannFan').line, false);
  assert.equal(G.toolCapabilities('xabcd').line, false);
  assert.equal(G.toolCapabilities('longPosition').line, false);
  assert.equal(G.toolCapabilities('priceRange').line, false);
  assert.equal(G.toolCapabilities('pitchfork').width, false);
  assert.equal(G.toolCapabilities('emoji').font, true);
  assert.equal(G.toolCapabilities('emoji').line, false);
  const jsx = src('ScanrChart.jsx');
  assert.match(jsx, /levelsLineWidth: n, fibLevels:/); // fib toolbar width wired
  assert.match(jsx, /Emoji size/); // emoji style tab not empty
});

test('B4/B-showLabels + fibExt/channel labelMode honoured', () => {
  const lv = [{ ratio: 0.5, color: '#089981', width: 3, style: 'dashed', visible: true, labelMode: 'none' }];
  const ext = render('fibonacciExtension', { fibLevels: lv });
  assert.ok(!ext.texts.some((t) => t.includes('0.5')), 'labelMode none still labelled');
  const ch = render('fibonacciLine', { fibLevels: lv });
  assert.ok(!ch.texts.some((t) => t.includes('0.5')), 'channel labelMode none still labelled');
  const hidden = render('longPosition', { showLabels: false });
  const shown = render('longPosition', {});
  assert.ok(hidden.texts.length < shown.texts.length, 'showLabels false still shows pills');
});

test('B8 clone placement: hidden->visible data, hline price offset', () => {
  const h = G.clonePlacement({ type: 'hline', hidden: true, points: [{ time: 100, price: 200 }] }, 300);
  assert.equal(h.hidden, false);
  assert.equal(h.points[0].time, 100);
  assert.ok(h.points[0].price > 200);
  const t = G.clonePlacement({ type: 'trend', points: pts.slice(0, 2) }, 300);
  assert.equal(t.points[0].time, pts[0].time + 1200);
  assert.match(src('useDrawingLayer.js'), /delete copy\.hidden/);
});

test('B16 curve hit geometry samples the bezier bulge', () => {
  const r = render('curve', {}, pts.slice(0, 3));
  assert.ok(r.c.rec.segments.length >= 12, `expected sampled segments, got ${r.c.rec.segments.length}`);
});

test('B2/B5/B6/B7/B9/B12/B13/B15 source contracts', () => {
  const layer = src('useDrawingLayer.js');
  const jsx = src('ScanrChart.jsx');
  assert.match(layer, /toolbarRef\.current\.hidden\) \{[\s\S]{0,300}geomRef\.current = new Map\(\)/);
  assert.match(layer, /if \(toolbarRef\.current\.hidden \|\| toolbarRef\.current\.locked\) return null;/);
  assert.match(layer, /MAX_DRAWINGS/);
  assert.match(layer, /Drawing limit reached/);
  assert.match(layer, /retrySave/);
  assert.match(jsx, /Drawings not saved — Retry/);
  assert.match(layer, /snapshot: false/); // Cancel not undoable
  assert.match(jsx, /cancelDrawingSettings/);
  assert.match(jsx, /onPointerDown=\{\(e\) => \{ if \(e\.target === e\.currentTarget\) cancelDrawingSettings\(\); \}\}/);
  assert.match(layer, /Locked drawings survive delete-all|kept = drawingsRef\.current\.filter\(\(d\) => d\.locked\)/);
  assert.match(layer, /Drawing is locked — unlock it before deleting/);
  assert.match(jsx, /COORD_ROW_CAP/);
  assert.equal(G.COORD_ROW_CAP, 24);
  assert.equal(G.MAX_DRAWINGS, 500);
  assert.match(jsx, /Delete template/);
  assert.match(jsx, /Tool favourites limit reached/);
  assert.match(jsx, /Drawing group limit reached/);
  assert.match(jsx, /all timeframes/);
  assert.doesNotMatch(layer, /mkEl\('g', d\.opacity/); // opacity once
  assert.match(layer, /cursorMode !== 'cross'/); // Esc exits eraser/dot/arrow
  assert.match(layer, /dialogOpen/);
  assert.match(jsx, /setTool: \(next\) => setDrawTool\(next\)/);
});
