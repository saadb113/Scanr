'use strict';

// Oscillator panes: persisted heights (per indicator, fraction of chart),
// in-pane labels with hover/tap options, crosshair level tracking.
// LW v5 crosshair point.y is pane-relative — the level label math is
// pinned here so it cannot regress to stage-relative subtraction.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const CHART = path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'chart');
const importFrontend = (file) => import(pathToFileURL(path.join(CHART, file)).href);
const read = (p) => fs.readFileSync(p, 'utf8');

let L; let X;
test.before(async () => {
  L = await importFrontend('paneLayout.js');
  X = await importFrontend('crosshairLegend.js');
});

test('normalizePaneHeights sanitizes ids/shares for prefs round-trip', () => {
  assert.deepEqual(L.normalizePaneHeights(null), {});
  assert.deepEqual(L.normalizePaneHeights([1, 2]), {});
  assert.deepEqual(
    L.normalizePaneHeights({ stoch: 0.32, rsi: 2, tiny: 0.001, bad: 'x', 'bad id!': 0.2, 'custom:abc': 0.25 }),
    { stoch: 0.32, rsi: 0.6, tiny: 0.05, 'custom:abc': 0.25 },
  );
  // Round-trip through JSON (localStorage / server prefs) is stable.
  const saved = L.normalizePaneHeights({ stoch: 0.33333 });
  assert.deepEqual(L.normalizePaneHeights(JSON.parse(JSON.stringify(saved))), saved);
});

test('paneShares: saved wins, default for new, main never starves', () => {
  // No saved: 1 pane = 25% default.
  let r = L.paneShares(['stoch'], {});
  assert.equal(r.shares[0], 0.25);
  assert.equal(r.mainShare, 0.75);
  // Saved height restored exactly (reload case).
  r = L.paneShares(['stoch'], { stoch: 0.38 });
  assert.equal(r.shares[0], 0.38);
  assert.ok(Math.abs(r.mainShare - 0.62) < 1e-9);
  // Add a second pane: saved one keeps its height, new gets default.
  r = L.paneShares(['stoch', 'rsi'], { stoch: 0.38 });
  assert.equal(r.shares[0], 0.38);
  assert.equal(r.shares[1], 0.2);
  // Remove the saved one: remaining keeps its own saved height.
  r = L.paneShares(['rsi'], { stoch: 0.38, rsi: 0.3 });
  assert.equal(r.shares[0], 0.3);
  // Oversized saved shares scale down, main keeps >= 35%.
  r = L.paneShares(['a', 'b', 'c'], { a: 0.6, b: 0.6, c: 0.6 });
  assert.ok(r.mainShare >= 0.35 - 1e-9);
  assert.ok(Math.abs(r.shares.reduce((x, y) => x + y, 0) + r.mainShare - 1) < 1e-9);
  // Collapsed overrides saved.
  r = L.paneShares(['stoch'], { stoch: 0.38 }, { collapsed: true });
  assert.ok(r.shares[0] < 0.1);
  assert.deepEqual(L.paneShares([], { stoch: 0.38 }), { mainShare: 1, shares: [] });
});

test('capturePaneHeights: drag px -> fraction, merges, survives reload math', () => {
  // User drags Stoch pane to 240px of a 600px chart.
  const saved = L.capturePaneHeights({ stoch: 240 }, 600, { rsi: 0.3 });
  assert.deepEqual(saved, { rsi: 0.3, stoch: 0.4 });
  // Reload on a taller chart (800px): same fraction -> 320px.
  const { shares } = L.paneShares(['stoch'], saved);
  assert.equal(Math.round(shares[0] * 800), 320);
  // Garbage inputs keep previous saved heights.
  assert.deepEqual(L.capturePaneHeights({ stoch: -5 }, 600, saved), saved);
  assert.deepEqual(L.capturePaneHeights({ stoch: 240 }, 0, saved), saved);
});

test('paneTops + crosshair level: point.y is pane-relative', () => {
  // Main 400px, Stoch 150px, RSI 120px (+1px separators).
  const tops = L.paneTops([400, 150, 120]);
  assert.deepEqual(tops, [0, 401, 552]);
  // Cursor 60px into the Stoch pane: label stage-top = 401 + 60.
  assert.equal(X.clampLabelTop(tops[1] + 60, 672), 451);
  // Level comes from coordinateToPrice(point.y) directly (pane-relative);
  // the old point.y - paneTop extrapolated far outside 0-100 for Stoch.
  const stochScale = (y) => 100 - (y / 150) * 100; // 0-100 pane, no margins
  assert.equal(X.formatAxisLevel(stochScale(65)), '56.67');
  assert.ok(stochScale(65 - tops[1]) > 300, 'old math was the bug');
});

test('wiring: persistence, in-pane labels, crosshair tracking', () => {
  const jsx = read(path.join(CHART, 'ScanrChart.jsx'));
  const css = read(path.join(CHART, 'ScanrChart.css'));
  const routes = read(path.join(__dirname, '..', 'chart_routes.js'));
  // Persisted local + server, restored from both.
  assert.match(jsx, /normalizePaneHeights\(localPrefs\.paneHeights\)/);
  assert.match(jsx, /p\.paneHeights/);
  assert.match(jsx, /indicatorSettings, paneHeights, drawColorMigrated/);
  assert.match(routes, /src\.paneHeights/);
  // Drag capture on pointer release; rebalance never fights a drag.
  assert.match(jsx, /capturePaneHeightsFromChart/);
  assert.match(jsx, /window\.addEventListener\('pointerup'/);
  assert.match(jsx, /paneDragRef\.current != null/);
  assert.match(jsx, /paneStretchFactors\(ids, paneHeightsRef\.current/);
  // Stretch-only allocation: setHeight steals from other panes and
  // distorted reload heights / fought separator drags.
  assert.doesNotMatch(jsx, /\.setHeight\(/);
  // Labels from live pane DOM boxes, refreshed after layout (rAF).
  assert.match(jsx, /getHTMLElement/);
  assert.match(jsx, /schedulePaneTops/);
  assert.match(css, /is-pane-dragging/);
  // In-pane labels with hover/tap options; pane rows leave the top legend.
  assert.match(jsx, /sc-pane-label sc-legend-row/);
  assert.match(jsx, /paneLabelRows\.map/);
  assert.match(jsx, /topLegendRows/);
  assert.match(css, /\.sc-pane-label:hover \.sc-legend-actions/);
  assert.match(css, /\.sc-pane-label\.is-active \.sc-legend-actions/);
  // Crosshair: pane-relative level, label at paneTop + y, no bell added.
  assert.match(jsx, /coordinateToPrice\(param\.point\.y\)/);
  assert.doesNotMatch(jsx, /coordinateToPrice\(param\.point\.y - paneTop\)/);
  assert.match(jsx, /clampLabelTop\(paneTop \+ param\.point\.y/);
  assert.doesNotMatch(jsx, /name="bell"/);
});

test('reload restore: stretch shares reproduce saved heights deterministically', () => {
  // Saved Stoch 30% + RSI 20% of pane area; chart 700px incl. 28px time
  // axis + 2 separators => pane area 670px.
  const saved = { stoch: 0.3, rsi: 0.2 };
  assert.deepEqual(L.paneStretchFactors(['stoch', 'rsi'], saved), [500, 300, 200]);
  const heights = L.heightsFromShares(['stoch', 'rsi'], saved, 670);
  assert.deepEqual(heights, [335, 201, 134]);
  assert.equal(heights.reduce((a, b) => a + b, 0), 670);
  // Capture those exact heights back: shares round-trip (no shrink cycle
  // from dividing by full chart height incl. time axis).
  const recaptured = L.capturePaneHeights({ stoch: 201, rsi: 134 }, 670, {});
  assert.deepEqual(recaptured, saved);
  // Labels sit inside their panes, never on the time axis below.
  const tops = L.paneTops(heights);
  assert.equal(L.paneLabelTop(tops[1], heights[1]), 340);
  assert.equal(L.paneLabelTop(tops[2], heights[2]), 542);
  assert.ok(L.paneLabelTop(tops[2], heights[2]) + 20 <= 670);
  // Stale/oversized top is clamped inside the pane box.
  assert.equal(L.paneLabelTop(660, 30), 664); // tiny pane: label at pane top
  assert.equal(L.paneLabelTop(-50, 134), 0);
  assert.equal(L.paneLabelTop(null, 134), null);
});

test('separator drag detection: only real separator grabs capture/block', () => {
  const tops = L.paneTops([335, 201, 134]); // [0, 336, 538]
  assert.equal(L.separatorIndexAtY(336, tops), 1);
  assert.equal(L.separatorIndexAtY(532, tops), 2);
  assert.equal(L.separatorIndexAtY(200, tops), null); // chart body drag
  assert.equal(L.separatorIndexAtY(4, tops), null); // main pane top
  assert.equal(L.separatorIndexAtY(NaN, tops), null);
});

test('drag -> save (local+server sanitize) -> reload restores heights', () => {
  const { cleanPrefs } = require('../chart_routes.js');
  // Drag: main 335 / Stoch 201 / RSI 134 of 670px pane area.
  const saved = L.capturePaneHeights({ stoch: 201, rsi: 134 }, 670, {});
  const local = { indicators: ['stoch', 'rsi'], paneHeights: saved, prefsUpdatedAt: 2000 };
  // Server round-trip through the sanitize whitelist keeps heights + ts.
  const server = cleanPrefs(JSON.parse(JSON.stringify(local)));
  assert.deepEqual(server.paneHeights, { stoch: 0.3, rsi: 0.2 });
  assert.equal(server.prefsUpdatedAt, 2000);
  // Reload: restore from either copy reproduces the dragged heights.
  for (const copy of [local, server]) {
    const restored = L.normalizePaneHeights(copy.paneHeights);
    assert.deepEqual(L.heightsFromShares(['stoch', 'rsi'], restored, 670), [335, 201, 134]);
  }
  // Reload inside the server-PUT debounce: local newer than stale server
  // copy, stale copy must NOT reset heights; newer server copy applies.
  const staleServer = { paneHeights: { stoch: 0.2, rsi: 0.2 }, prefsUpdatedAt: 1000 };
  assert.equal(L.shouldApplyServerPrefs(local, staleServer), false);
  assert.equal(L.shouldApplyServerPrefs(local, { ...staleServer, prefsUpdatedAt: 3000 }), true);
  assert.equal(L.shouldApplyServerPrefs({}, staleServer), true); // legacy
  assert.equal(L.shouldApplyServerPrefs(local, {}), false);
});

test('A/L anchor: price-pane bottom in axis gutter, hidden until measured', () => {
  // With RSI pane below: anchor at price pane bottom (400-6), NOT stage
  // bottom (600) inside the oscillator.
  assert.deepEqual(
    L.scaleControlsAnchor([{ top: 0, height: 400 }, { top: 401, height: 199 }], 64),
    { top: 398, right: 2 },
  );
  // No oscillators: bottom of the single price pane, above time axis.
  assert.deepEqual(L.scaleControlsAnchor([{ top: 0, height: 572 }], 56), { top: 570, right: 2 });
  // Unmeasured / degenerate: null -> controls hidden, never stage-bottom.
  assert.equal(L.scaleControlsAnchor([], 64), null);
  assert.equal(L.scaleControlsAnchor(null, 64), null);
  assert.equal(L.scaleControlsAnchor([{ top: 0, height: 20 }], 64), null);
  // Narrow axis (mobile): hug right edge.
  assert.deepEqual(L.scaleControlsAnchor([{ top: 0, height: 300 }], 44), { top: 298, right: 2 });
});

test('reconcilePaneBoxes rejects stale DOM rects, keeps good ones', () => {
  const good = [{ top: 0, height: 400 }, { top: 401, height: 199 }];
  assert.deepEqual(L.reconcilePaneBoxes(good, [400, 199]), good);
  // Stale: price pane reported full-height (mid-layout) -> arithmetic.
  assert.deepEqual(
    L.reconcilePaneBoxes([{ top: 0, height: 600 }, { top: 401, height: 199 }], [400, 199]),
    good,
  );
  // Overlapping tops -> arithmetic.
  assert.deepEqual(
    L.reconcilePaneBoxes([{ top: 0, height: 400 }, { top: 380, height: 199 }], [400, 199]),
    good,
  );
  assert.deepEqual(L.reconcilePaneBoxes([], [572]), [{ top: 0, height: 572 }]);
});
