'use strict';

// Mobile legend: indicator actions (eye/info/gear/trash/...) must be
// hidden on touch by default — a coarse-pointer rule previously forced
// them always visible, permanently overlapping the chart (owner
// screenshot). Tap on the legend row / in-pane label toggles them
// (.is-active), outside tap / Escape auto-hides, desktop hover is
// unchanged. CSS/JSX contracts (no headless browser in VM).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const CHART = path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'chart');
const css = fs.readFileSync(path.join(CHART, 'ScanrChart.css'), 'utf8');
const jsx = fs.readFileSync(path.join(CHART, 'ScanrChart.jsx'), 'utf8');

// Slice of the first coarse-pointer block that governs legend actions.
function coarseLegendBlock() {
  const start = css.indexOf('Touch: actions hidden by default');
  assert.ok(start > 0, 'coarse legend block present');
  return css.slice(css.lastIndexOf('@media', start), css.indexOf('.sc-ind-star', start));
}

test('touch: legend actions hidden by default, shown only when row active', () => {
  const block = coarseLegendBlock();
  assert.match(block, /@media \(hover: none\), \(pointer: coarse\)/);
  assert.match(block, /\.sc-legend-row \.sc-legend-actions \{ display: none; \}/);
  assert.match(block, /\.sc-legend-row\.is-active \.sc-legend-actions/);
  // Sticky :hover after a tap must not keep actions open once off.
  assert.match(block, /\.sc-legend-row:hover:not\(\.is-active\):not\(:focus-within\) \.sc-legend-actions \{ display: none; \}/);
  // The old always-visible coarse rule is gone.
  assert.doesNotMatch(css, /@media \(hover: none\), \(pointer: coarse\) \{\s*\.sc-legend-actions \{ display: inline-flex; \}/);
});

test('desktop hover unchanged; in-pane labels follow the same rule', () => {
  assert.match(css, /\.sc-legend-row:hover \.sc-legend-actions, \.sc-legend-row:focus-within \.sc-legend-actions, \.sc-legend-row\.is-active \.sc-legend-actions \{ display: inline-flex; \}/);
  assert.match(css, /\.sc-pane-label:hover \.sc-legend-actions/);
  assert.match(css, /\.sc-pane-label:hover:not\(\.is-active\):not\(:focus-within\) \.sc-legend-actions \{ display: none; \}/);
});

test('tap toggles one row; outside tap and Escape auto-hide', () => {
  // One shared open-row state for top legend + in-pane labels.
  assert.match(jsx, /const \[activeLegendRowId, setActiveLegendRowId\] = useState\(null\)/);
  assert.doesNotMatch(jsx, /activePaneLabelId/);
  // All three row kinds wire the toggle + is-active class.
  assert.equal((jsx.match(/onClick=\{\(e\) => toggleLegendRow\(row\.id, e\)\}/g) || []).length, 3);
  assert.equal((jsx.match(/activeLegendRowId === row\.id \? ' is-active'/g) || []).length, 3);
  // Touch-only: desktop click does not pin actions open.
  assert.match(jsx, /matchMedia\('\(hover: none\), \(pointer: coarse\)'\)/);
  // Action buttons don't toggle the row; turning off blurs focus.
  assert.match(jsx, /sc-legend-actions" onPointerDown=\{\(e\) => e\.stopPropagation\(\)\} onClick=\{\(e\) => e\.stopPropagation\(\)\}/);
  assert.match(jsx, /document\.activeElement\.blur\(\)/);
  // Outside tap (pointerdown covers touch) clears; Escape clears.
  assert.match(jsx, /closest\('\.sc-legend-row'\)\)\) setActiveLegendRowId\(null\)/);
  assert.match(jsx, /addEventListener\('pointerdown', onDown\)/);
  assert.match(jsx, /if \(activeLegendRowId\) \{ setActiveLegendRowId\(null\); return; \}/);
});

test('tap target and no text overlap on touch', () => {
  assert.match(css, /\.sc-legend-row \{ gap: 6px; max-width: 100%; min-height: 32px; height: auto; \}/);
  assert.match(css, /\.sc-legend-actions \{ margin-left: 4px; padding: 0 2px; gap: 0; flex: 0 0 auto; \}/);
  assert.match(css, /\.sc-legend-name \{ max-width: 34vw; flex: 0 1 auto; \}/);
  assert.match(css, /\.sc-legend-vals \{ gap: 6px; flex: 0 1 auto; \}/);
  assert.match(css, /\.sc-legend-actions button \{ min-width: 32px; min-height: 32px;/);
});
