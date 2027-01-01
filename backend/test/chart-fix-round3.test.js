'use strict';

// Chart fix round 3 (owner screenshots): Indicators modal collapsed by
// legacy Terminal.css class, long/short default span max(1, 2% of price)
// exploding off-chart on EUR/USD, context menu clamped to chart-root
// bounds while clipped by the stage's overflow:hidden.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const CHART = path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'chart');
const importFrontend = (file) => import(pathToFileURL(path.join(CHART, file)).href);
const readChart = (file) => fs.readFileSync(path.join(CHART, file), 'utf8');

let O;
let T;
test.before(async () => {
  O = await importFrontend('overlayPosition.js');
  T = await importFrontend('drawingTemplates.js');
});

test('indicator modal layout at chart widths 1400/1000/700/480/320', () => {
  const cases = [
    [1400, 800, 190], [1000, 800, 190], [700, 684, 190], [480, 464, 150], [320, 304, 118],
  ];
  for (const [cw, w, nav] of cases) {
    const lay = O.indicatorModalLayout(cw, 700);
    assert.equal(lay.width, w, `width @${cw}`);
    assert.equal(lay.navWidth, nav, `nav @${cw}`);
    assert.equal(lay.listWidth, w - nav, `list @${cw}`);
    assert.ok(lay.listWidth >= 140, `list pane never collapses @${cw}: ${lay.listWidth}`);
    assert.ok(lay.width <= cw - 16, 'gutter kept');
    assert.equal(lay.height, 560);
  }
  assert.equal(O.indicatorModalLayout(1400, 400).height, 384, 'height caps to chart');
});

test('indicators modal has no legacy terminal class; CSS wins specificity', () => {
  const jsx = readChart('ScanrChart.jsx');
  const sheet = readChart('IndicatorSheet.jsx');
  assert.ok(!jsx.includes('term-chart-ind-menu'), 'legacy 212px absolute class removed');
  assert.ok(!sheet.includes('term-chart-ind-menu'), 'legacy 212px absolute class removed (sheet)');
  assert.ok(sheet.includes('className="sc-dialog sc-ind-modal"'));
  assert.ok(jsx.includes('<IndicatorSheet'), 'chart renders the memoised sheet');
  const css = readChart('ScanrChart.css');
  assert.ok(css.includes('.sc-chart .sc-ind-modal'), 'specificity beats page CSS');
  assert.ok(css.includes('width: min(800px, calc(100% - 16px))'));
  assert.ok(/\.sc-ind-head \{[^}]*flex-wrap: nowrap/.test(css), 'header never overlaps/wraps');
  assert.ok(/\.sc-ind-head-actions \{[^}]*white-space: nowrap/.test(css));
  assert.ok(/\.sc-ind-foot button \{[^}]*white-space: nowrap/.test(css), 'Remove all never wraps');
  assert.ok(/\.sc-ind-rows \{[^}]*min-width: 0/.test(css), 'list pane flexes');
});

test('long/short defaults sized from visible range (EUR/USD screenshot)', () => {
  // Visible range ~1.040–1.080, entry 1.05930: old code target +0.99918.
  const d = O.positionDefaultPrices({ entry: 1.0593, dir: 1, visibleTop: 1.08, visibleBottom: 1.04 });
  assert.ok(Math.abs(d.reward - 0.04 * 0.18) < 1e-12, `reward ${d.reward}`);
  assert.ok(Math.abs(d.risk - d.reward / 1.5) < 1e-12, 'RR 1.5');
  assert.ok(d.target < 1.08 && d.stop > 1.04, 'whole drawing inside chart height');
  const s = O.positionDefaultPrices({ entry: 1.0593, dir: -1, visibleTop: 1.08, visibleBottom: 1.04 });
  assert.ok(s.target < 1.0593 && s.stop > 1.0593 && s.target > 1.04 && s.stop < 1.08, 'short mirrored inside');
  // Entry near the top edge: reward squeezed, still inside, RR kept.
  const edge = O.positionDefaultPrices({ entry: 1.078, dir: 1, visibleTop: 1.08, visibleBottom: 1.04 });
  assert.ok(edge.target <= 1.08 - 0.04 * 0.02 + 1e-12, `edge target ${edge.target}`);
  assert.ok(edge.stop > 1.04 && edge.risk > 0);
  assert.ok(Math.abs(edge.reward / edge.risk - 1.5) < 1e-9, 'edge RR kept');
  // No visible range: percentage-of-price only, never the old absolute 1.
  const fb = O.positionDefaultPrices({ entry: 1.0593, dir: 1 });
  assert.ok(Math.abs(fb.reward - 1.0593 * 0.02) < 1e-12 && fb.reward < 0.03);
});

test('expandPlacement passes visible range through', () => {
  const pts = T.expandPlacement('longPosition', [{ time: 0, price: 1.0593 }], 300,
    { visibleTop: 1.08, visibleBottom: 1.04 });
  assert.equal(pts.length, 3);
  assert.ok(pts[1].price > 1.0593 && pts[1].price < 1.08, `target ${pts[1].price}`);
  assert.ok(pts[2].price < 1.0593 && pts[2].price > 1.04, `stop ${pts[2].price}`);
  const short = T.expandPlacement('shortPosition', [{ time: 0, price: 1.0593 }], 300,
    { visibleTop: 1.08, visibleBottom: 1.04 });
  assert.ok(short[1].price < 1.0593 && short[2].price > 1.0593);
  const layer = readChart('useDrawingLayer.js');
  assert.ok(layer.includes('visiblePriceRange()'), 'placement reads pane range');
  assert.ok(!readChart('drawingTemplates.js').includes('Math.max(1, Math.abs(entry.price)'),
    'absolute-1 span gone');
});

test('context menu flips at stage bottom/right (not chart-root bottom)', () => {
  // Stage sits inside the root: top bar above, bottom bar below. A click
  // low in the stage fits within root bounds but clips at the stage edge
  // (overflow:hidden) — the round-3 bug.
  const stage = { left: 40, top: 90, width: 900, height: 500 }; // bottom 590
  const root = { left: 0, top: 0, width: 980, height: 660 };
  const size = { width: 220, height: 8 * 30 + 10 };
  const click = { left: 300, top: 400, width: 0, height: 0 }; // menu bottom 650: inside root (660), below stage (590)
  const inRoot = O.placeOverlay({ anchor: click, size, bounds: root, placement: 'point', margin: 4 });
  assert.equal(inRoot.flippedY, false, 'root bounds reproduce the bug (no flip)');
  const inStage = O.placeOverlay({ anchor: click, size, bounds: stage, placement: 'point', margin: 4 });
  assert.equal(inStage.flippedY, true, 'stage bounds flip up');
  assert.equal(inStage.top, 400 - size.height);
  assert.ok(inStage.top + size.height <= stage.top + stage.height - 4, 'menu bottom inside stage');
  const right = O.placeOverlay({
    anchor: { left: 920, top: 560, width: 0, height: 0 }, size, bounds: stage, placement: 'point', margin: 4,
  });
  assert.equal(right.flippedX, true);
  assert.ok(right.left + size.width <= stage.left + stage.width - 4);
  assert.ok(right.top + size.height <= stage.top + stage.height - 4);
  // Measured re-clamp (overlayRef path) with a taller-than-estimated menu.
  const measured = O.shiftIntoBounds(
    { left: 300, top: 400, width: 220, height: 340 }, stage, 4,
  );
  assert.ok(measured.top + 340 <= stage.top + stage.height - 4, 'measured menu shifted inside stage');
});

test('overlay wiring uses clipping-ancestor (stage) bounds', () => {
  const jsx = readChart('ScanrChart.jsx');
  assert.ok(jsx.includes("el.closest('.sc-stage')"), 'overlayRef bounds = stage when inside stage');
  assert.ok(jsx.includes('bounds: intersectBounds(rect,'), 'context menu placed against stage rect');
  assert.ok(jsx.includes('itemCount * 30 + 10'), 'menu height estimate uses real item count');
});
