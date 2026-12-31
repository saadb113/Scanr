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
  assert.match(jsx, /!stagePointerDownRef\.current/);
  assert.match(jsx, /paneShares\(ids, paneHeightsRef\.current/);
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
