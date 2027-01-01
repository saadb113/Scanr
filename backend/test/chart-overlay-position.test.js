'use strict';

// Chart UI overflow/clipping/stacking fixes (part 1): shared overlay
// positioning maths, long/short position pane bounds, and source contracts
// for the overlay wiring in ScanrChart (z-scale, dialog footer, top bar,
// context-menu reset item). Pure frontend ESM imported dynamically, same
// pattern as drawing-geometry.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const CHART = path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'chart');
const importFrontend = (file) => import(pathToFileURL(path.join(CHART, file)).href);
const readChart = (file) => fs.readFileSync(path.join(CHART, file), 'utf8');

let O; // overlayPosition
let T; // drawingTemplates
test.before(async () => {
  O = await importFrontend('overlayPosition.js');
  T = await importFrontend('drawingTemplates.js');
});

const BOUNDS = { left: 100, top: 50, width: 800, height: 500 }; // chart window
const inside = (placed, size, bounds = BOUNDS, margin = 4) => {
  assert.ok(placed.left >= bounds.left + margin - 1e-9, `left ${placed.left}`);
  assert.ok(placed.top >= bounds.top + margin - 1e-9, `top ${placed.top}`);
  assert.ok(placed.left + Math.min(size.width, placed.maxWidth) <= bounds.left + bounds.width - margin + 1e-9, 'right');
  assert.ok(placed.top + Math.min(size.height, placed.maxHeight) <= bounds.top + bounds.height - margin + 1e-9, 'bottom');
};

// ── placeOverlay: flip/clamp ────────────────────────────────────────────────

test('menu below anchor stays below when it fits', () => {
  const p = O.placeOverlay({
    anchor: { left: 200, top: 80, width: 32, height: 32 },
    size: { width: 220, height: 300 }, bounds: BOUNDS, placement: 'bottom-start', gap: 6,
  });
  assert.equal(p.top, 118);
  assert.equal(p.left, 200);
  assert.equal(p.flippedY, false);
  inside(p, { width: 220, height: 300 });
});

test('menu at bottom flips up', () => {
  const p = O.placeOverlay({
    anchor: { left: 200, top: 500, width: 32, height: 32 },
    size: { width: 220, height: 300 }, bounds: BOUNDS, placement: 'bottom-start', gap: 6,
  });
  assert.equal(p.flippedY, true);
  assert.equal(p.top, 500 - 6 - 300);
  inside(p, { width: 220, height: 300 });
});

test('menu at right flips left (bottom-end / overflow)', () => {
  const p = O.placeOverlay({
    anchor: { left: 820, top: 80, width: 32, height: 32 },
    size: { width: 264, height: 200 }, bounds: BOUNDS, placement: 'bottom-start', gap: 6,
  });
  assert.equal(p.flippedX, true);
  assert.equal(p.left, 852 - 264);
  inside(p, { width: 264, height: 200 });
});

test('rail flyout (right-start) flips left and clamps vertically at bottom', () => {
  const p = O.placeOverlay({
    anchor: { left: 108, top: 500, width: 32, height: 32 },
    size: { width: 280, height: 420 }, bounds: BOUNDS, placement: 'right-start', gap: 2, margin: 4,
  });
  assert.equal(p.left, 142);
  assert.equal(p.flippedY, true);
  assert.equal(p.top, 532 - 420); // flipped up, bottom-aligned with anchor
  inside(p, { width: 280, height: 420 });
  const narrow = { left: 0, top: 0, width: 320, height: 480 };
  const q = O.placeOverlay({
    anchor: { left: 240, top: 100, width: 32, height: 32 },
    size: { width: 200, height: 200 }, bounds: narrow, placement: 'right-start', gap: 2, margin: 4,
  });
  assert.equal(q.flippedX, true);
  assert.equal(q.left, 240 - 2 - 200);
});

test('context menu (point) clicked low flips up, clicked right flips left', () => {
  const size = { width: 212, height: 250 };
  const low = O.placeOverlay({
    anchor: { left: 300, top: 520, width: 0, height: 0 },
    size, bounds: BOUNDS, placement: 'point', margin: 4,
  });
  assert.equal(low.flippedY, true);
  assert.equal(low.top, 520 - 250);
  const right = O.placeOverlay({
    anchor: { left: 850, top: 200, width: 0, height: 0 },
    size, bounds: BOUNDS, placement: 'point', margin: 4,
  });
  assert.equal(right.flippedX, true);
  assert.equal(right.left, 850 - 212);
  const corner = O.placeOverlay({
    anchor: { left: 895, top: 545, width: 0, height: 0 },
    size, bounds: BOUNDS, placement: 'point', margin: 4,
  });
  inside(corner, size);
  const normal = O.placeOverlay({
    anchor: { left: 300, top: 200, width: 0, height: 0 },
    size, bounds: BOUNDS, placement: 'point', margin: 4,
  });
  assert.deepEqual([normal.left, normal.top, normal.flippedX, normal.flippedY], [300, 200, false, false]);
});

test('overlay larger than the chart caps at bounds with internal scroll', () => {
  const small = { left: 0, top: 0, width: 300, height: 240 };
  const p = O.placeOverlay({
    anchor: { left: 10, top: 10, width: 32, height: 32 },
    size: { width: 440, height: 600 }, bounds: small, placement: 'bottom-start', margin: 6,
  });
  assert.equal(p.maxWidth, 288);
  assert.equal(p.maxHeight, 228);
  assert.equal(p.overflowX, true);
  assert.equal(p.overflowY, true);
  assert.equal(p.left, 6);
  assert.equal(p.top, 6);
});

test('shiftIntoBounds shifts measured rects and reports caps', () => {
  const fits = O.shiftIntoBounds({ left: 200, top: 100, width: 200, height: 150 }, BOUNDS, 6);
  assert.deepEqual([fits.dx, fits.dy, fits.overflowX, fits.overflowY], [0, 0, false, false]);
  const off = O.shiftIntoBounds({ left: 820, top: 480, width: 220, height: 200 }, BOUNDS, 6);
  assert.equal(off.left + 220, BOUNDS.left + BOUNDS.width - 6);
  assert.equal(off.top + 200, BOUNDS.top + BOUNDS.height - 6);
  assert.ok(off.dx < 0 && off.dy < 0);
  const huge = O.shiftIntoBounds({ left: -50, top: -20, width: 1200, height: 900 }, BOUNDS, 6);
  assert.equal(huge.left, BOUNDS.left + 6);
  assert.equal(huge.top, BOUNDS.top + 6);
  assert.equal(huge.maxWidth, BOUNDS.width - 12);
  assert.equal(huge.maxHeight, BOUNDS.height - 12);
});

test('intersectBounds: chart partially off-screen', () => {
  const b = O.intersectBounds(
    { left: -100, top: 400, width: 800, height: 500 },
    { left: 0, top: 0, width: 1024, height: 768 },
  );
  assert.deepEqual([b.left, b.top, b.width, b.height], [0, 400, 700, 368]);
  const gone = O.intersectBounds(
    { left: 2000, top: 0, width: 800, height: 500 },
    { left: 0, top: 0, width: 1024, height: 768 },
  );
  assert.equal(gone.width, 0);
});

test('dialogLayout: max-height inside chart, body scrolls, footer pinned', () => {
  const d = O.dialogLayout({ bounds: BOUNDS, desiredWidth: 440, desiredHeight: 900, chromeHeight: 140, margin: 8 });
  assert.equal(d.width, 440);
  assert.equal(d.maxHeight, BOUNDS.height - 16);
  assert.equal(d.height, d.maxHeight);
  assert.equal(d.bodyMaxHeight, d.maxHeight - 140);
  assert.equal(d.scrolls, true);
  const small = O.dialogLayout({
    bounds: { left: 0, top: 0, width: 320, height: 300 },
    desiredWidth: 440, desiredHeight: 900, chromeHeight: 140, margin: 8,
  });
  assert.equal(small.width, 304);
  assert.equal(small.height, 284);
  assert.ok(small.bodyMaxHeight > 0);
});

// ── long/short position pane bounds ─────────────────────────────────────────

test('positionLayout: extreme target/stop clip zones, clamp pills+handles', () => {
  // Long: target far above pane, stop far below, box extends past right edge.
  const lay = O.positionLayout({
    a: { x: 600, y: 250 }, b: { x: 950, y: -4000 }, c: { x: 950, y: 4500 }, pw: 800, ph: 500,
  });
  assert.equal(lay.visible, true);
  assert.deepEqual(lay.profitZone, { x: 600, y: 0, width: 200, height: 250 });
  assert.deepEqual(lay.riskZone, { x: 600, y: 250, width: 200, height: 250 });
  assert.equal(lay.lines.target, null); // off-pane level: no line, zone stops at edge
  assert.equal(lay.lines.stop, null);
  assert.deepEqual(lay.lines.entry, { x1: 600, x2: 800, y: 250 });
  assert.equal(lay.pillAnchors.target.y, 0);
  assert.equal(lay.pillAnchors.stop.y, 500);
  for (const h of lay.handles) {
    assert.ok(h.x >= 7 && h.x <= 793 && h.y >= 7 && h.y <= 493, `handle ${JSON.stringify(h)}`);
  }
  assert.equal(lay.handles[1].clamped, true);
  assert.equal(lay.handles[0].clamped, false);
});

test('positionLayout: short position mirrored, narrow pane', () => {
  const lay = O.positionLayout({
    a: { x: 40, y: 120 }, b: { x: 200, y: 900 }, c: { x: 200, y: -300 }, pw: 180, ph: 240,
  });
  assert.equal(lay.visible, true);
  assert.deepEqual(lay.profitZone, { x: 40, y: 120, width: 140, height: 120 });
  assert.deepEqual(lay.riskZone, { x: 40, y: 0, width: 140, height: 120 });
  assert.ok(lay.pillX >= 2 && lay.pillX <= 178);
  for (const h of lay.handles) assert.ok(h.x <= 173 && h.y >= 7 && h.y <= 233);
});

test('positionLayout: fully off-pane box is not visible (no phantom label)', () => {
  const lay = O.positionLayout({
    a: { x: -900, y: 100 }, b: { x: -700, y: 50 }, c: { x: -700, y: 150 }, pw: 800, ph: 500,
  });
  assert.equal(lay.visible, false);
  const above = O.positionLayout({
    a: { x: 100, y: -900 }, b: { x: 300, y: -1000 }, c: { x: 300, y: -800 }, pw: 800, ph: 500,
  });
  assert.equal(above.visible, false);
});

test('pillLayout clamps inside pane and squeezes oversized pills', () => {
  const p = O.pillLayout({ x: 790, y: -50, width: 380, height: 22, align: 'left', valign: 'bottom', pw: 800, ph: 500, padX: 7 });
  assert.equal(p.bx + p.w, 798);
  assert.equal(p.by, 2);
  assert.equal(p.squeezed, false);
  const narrow = O.pillLayout({ x: 4, y: 250, width: 380, height: 22, align: 'left', valign: 'middle', pw: 200, ph: 300, padX: 7 });
  assert.equal(narrow.w, 196);
  assert.equal(narrow.bx, 2);
  assert.equal(narrow.squeezed, true);
  assert.equal(narrow.textWidth, 182);
});

// ── renderer: position zones/pills/handles stay in pane ────────────────────

function fakeEl(tag, attrs = {}) {
  return {
    tag, attrs, children: [], textContent: '',
    appendChild(child) { this.children.push(child); return child; },
    setAttribute(k, v) { this.attrs[k] = v; },
  };
}
function renderCtx(pw = 800, ph = 500) {
  return {
    mk: fakeEl,
    line: (x1, y1, x2, y2, stroke, sw, dash) => fakeEl('line', { x1, y1, x2, y2, stroke, sw, dash }),
    addLabel: (g, x, y, text) => { const el = fakeEl('label'); el.textContent = text; g.appendChild(el); },
    px: (pt) => ({ x: pt.time / 10, y: 250 - (pt.price - 100) * 10 }),
    hexToRgba: (hex, a) => `rgba(${hex},${a})`,
    pw, ph,
    fmt: (v) => Number(v).toFixed(2),
    fmtTime: (t) => String(t),
    intraday: true, preview: false, selected: true,
    rec: { segments: [], boxes: [], points: [] },
    series: null, candles: [],
    barSec: () => 300,
    xForTime: (t) => t / 10,
    yForPrice: (p) => 250 - (p - 100) * 10,
    font: 'sans-serif',
  };
}
const walk = (el, out = []) => { out.push(el); el.children.forEach((c) => walk(c, out)); return out; };

for (const [type, target, stop] of [['longPosition', 1000, 1], ['shortPosition', 1, 1000]]) {
  test(`renderer: ${type} extreme levels clip to pane, pills visible inside`, () => {
    const ctx = renderCtx();
    const g = fakeEl('g');
    T.renderDrawing(g, {
      id: 'p1', type, color: '#1677FF', width: 1,
      points: [{ time: 1000, price: 100 }, { time: 9000, price: target }, { time: 9000, price: stop }],
    }, ctx);
    const els = walk(g);
    const rects = els.filter((e) => e.tag === 'rect');
    assert.ok(rects.length >= 5, 'zones + 3 pills');
    for (const r of rects) {
      assert.ok(r.attrs.x >= 0 && r.attrs.y >= 0, `rect origin ${JSON.stringify(r.attrs)}`);
      assert.ok(r.attrs.x + r.attrs.width <= 800 + 1e-9, `rect right ${JSON.stringify(r.attrs)}`);
      assert.ok(r.attrs.y + r.attrs.height <= 500 + 1e-9, `rect bottom ${JSON.stringify(r.attrs)}`);
    }
    const texts = els.filter((e) => e.textContent).map((e) => e.textContent);
    assert.ok(texts.some((t) => t.startsWith('Target |')), texts.join(' | '));
    assert.ok(texts.some((t) => t.startsWith(type === 'longPosition' ? 'LONG' : 'SHORT')));
    assert.ok(texts.some((t) => t.startsWith('Stop |')));
    for (const bx of ctx.rec.boxes) {
      assert.ok(bx[0] >= 0 && bx[1] >= 0 && bx[0] + bx[2] <= 800 + 1e-9 && bx[1] + bx[3] <= 500 + 1e-9,
        `hit box ${JSON.stringify(bx)}`);
    }
    const handles = T.handlePointsFor({
      id: 'p1', type,
      points: [{ time: 1000, price: 100 }, { time: 9000, price: target }, { time: 9000, price: stop }],
    }, ctx);
    assert.equal(handles.length, 3);
    for (const h of handles) assert.ok(h.x >= 7 && h.x <= 793 && h.y >= 7 && h.y <= 493, JSON.stringify(h));
  });
}

test('renderer: position pills squeeze on a narrow pane instead of spilling', () => {
  const ctx = renderCtx(220, 300);
  const g = fakeEl('g');
  T.renderDrawing(g, {
    id: 'p2', type: 'longPosition', color: '#1677FF', width: 1,
    points: [{ time: 200, price: 100 }, { time: 1800, price: 110 }, { time: 1800, price: 95 }],
  }, ctx);
  const els = walk(g);
  for (const r of els.filter((e) => e.tag === 'rect')) {
    assert.ok(r.attrs.x >= 0 && r.attrs.x + r.attrs.width <= 220 + 1e-9, JSON.stringify(r.attrs));
    assert.ok(r.attrs.y >= 0 && r.attrs.y + r.attrs.height <= 300 + 1e-9, JSON.stringify(r.attrs));
  }
  const squeezed = els.filter((e) => e.tag === 'text' && e.attrs.textLength);
  assert.ok(squeezed.length >= 1, 'long pill text squeezed to pane width');
});

// ── source contracts: wiring that pure maths cannot prove ──────────────────

test('ScanrChart: every overlay carries the shared clamp ref', () => {
  const src = readChart('ScanrChart.jsx');
  const count = (src.match(/overlayRef/g) || []).length;
  assert.ok(count >= 17, `overlayRef mentions: ${count}`);
  for (const marker of [
    'sc-tf-menu sc-tf-sheet', 'sc-rail-menu', 'sc-sel-pop',
    'sc-context-sub"', 'sc-object-tree', 'sc-dialog-template-pop', 'sc-bb-pop', 'sc-confirm" role',
  ]) {
    const idx = src.indexOf(marker);
    assert.ok(idx >= 0, marker);
    assert.ok(src.slice(Math.max(0, idx - 200), idx + 300).includes('overlayRef'), `${marker} clamped`);
  }
  // The indicator sheet is its own memoised component, portalled to <body> so
  // it isn't trapped in the chart box; it clamps itself by CSS to the viewport.
  const sheet = readChart('IndicatorSheet.jsx');
  assert.ok(sheet.includes('createPortal('), 'indicator sheet portalled to body');
  assert.ok(sheet.includes('className="sc-chart sc-ind-portal"'), 'portal wrapper present');
  const css = readChart('ScanrChart.css');
  assert.match(css, /\.sc-chart\.sc-ind-portal \{[\s\S]{0,120}position: fixed; inset: 0; z-index: 250/);
  assert.ok(src.includes("placement: 'point'"), 'context menu flips via placeOverlay');
  assert.ok(src.includes("placement = 'right-start'"), 'delete-all confirm flips via placeOverlay');
});

test('ScanrChart: Reset chart view is first context-menu item, wired to reset', () => {
  const src = readChart('ScanrChart.jsx');
  const resetIdx = src.indexOf("item('Reset chart view', () => resetZoom())");
  assert.ok(resetIdx > 0);
  assert.ok(resetIdx < src.indexOf("item('Settings…'"), 'before drawing items');
  assert.ok(resetIdx < src.indexOf("Add alert at"), 'before chart items');
  assert.ok(!src.includes("item('Reset view'"), 'old bottom reset removed');
  assert.ok(src.includes('setAutoScaleOn(true); // reset price-scale'), 'reset also resets price scale');
});

test('ScanrChart: delete-all confirm anchored + rendered at chart root', () => {
  const src = readChart('ScanrChart.jsx');
  assert.ok(src.includes('openDeleteAllConfirm(e.currentTarget.getBoundingClientRect())'), 'rail anchor');
  assert.ok(src.includes("openDeleteAllConfirm({ left:"), 'context-menu anchor');
  // Confirm JSX sits after the body (chart root level), not inside the rail.
  const confirmIdx = src.indexOf('role="alertdialog" aria-label="Delete all drawings"');
  assert.ok(confirmIdx > src.indexOf('sc-bottombar'), 'confirm at root, after bottom bar');
});

test('CSS: stacking scale, dialog footer pinned, top bar cannot overlap', () => {
  const css = readChart('ScanrChart.css');
  const z = (name) => {
    const m = css.match(new RegExp(`--sc-z-${name}:\\s*(\\d+)`));
    assert.ok(m, `--sc-z-${name}`);
    return Number(m[1]);
  };
  assert.ok(z('dialog') > z('confirm'), 'dialogs > confirm');
  assert.ok(z('confirm') > z('context'), 'confirm > context menus');
  assert.ok(z('context') > z('menu'), 'context > menus/flyouts');
  assert.ok(z('menu') > z('object-tree'), 'menus > object tree');
  assert.ok(z('object-tree') > z('toolbar'), 'object tree > floating toolbar');
  assert.ok(z('toolbar') > z('legend'), 'toolbar > legend/chart');
  assert.ok(css.includes('.sc-confirm { padding: 10px; min-width: 220px; z-index: var(--sc-z-confirm); }'));
  // Rail must not trap flyouts in its own stacking context.
  assert.ok(!/\.sc-side \{[^}]*z-index:/.test(css), 'rail has no z-index confinement');
  // Dialog: chart-relative cap (not viewport), body scrolls, footer pinned.
  assert.ok(!css.includes('max-height: calc(100vh - 40px)'), 'no viewport-height dialog');
  assert.ok(/\.sc-dialog \{[^}]*max-height: 100%;[^}]*flex-direction: column; overflow: hidden;/.test(css));
  assert.ok(/\.sc-dialog-body \{[^}]*flex: 1 1 auto; min-height: 0; overflow-y: auto;/.test(css));
  assert.ok(/\.sc-dialog-foot \{\s*flex: 0 0 auto;/.test(css));
  assert.ok(/\.sc-dialog-backdrop \{[^}]*z-index: var\(--sc-z-dialog\)/.test(css));
  // Indicators label fits its button; narrow chart hides label/optionals.
  assert.ok(css.includes('.sc-topbar .sc-tb-btn.sc-tb-labelled { width: auto;'));
  assert.ok(css.includes('@container sc-chart (max-width: 1080px)'));
  assert.ok(css.includes('@container sc-chart (max-width: 760px)'));
  assert.ok(/\.sc-chart \.sc-tb-symbol \{[^}]*text-overflow: ellipsis;/.test(css));
  // Indicators menu no longer hard-coded past the chart edge.
  assert.ok(!css.includes('left: 372px;'), 'no fixed 372px indicators offset');
});
