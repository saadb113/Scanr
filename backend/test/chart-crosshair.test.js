'use strict';

// Crosshair (TV behaviour): legend values at hovered bar for all
// indicators, oscillator pane right-axis level label, taller chart.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const CHART = path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'chart');
const SRC = path.join(__dirname, '..', '..', 'frontend', 'src');
const importFrontend = (file) => import(pathToFileURL(path.join(CHART, file)).href);
const read = (p) => fs.readFileSync(p, 'utf8');

let X;
test.before(async () => { X = await importFrontend('crosshairLegend.js'); });

test('valueAtTime exact, at-or-before, warmup null, whitespace skip', () => {
  const data = [
    { time: 100, value: 10 }, { time: 200 }, { time: 300, value: 30 }, { time: 400, value: 40 },
  ];
  assert.equal(X.valueAtTime(data, 300), 30);
  assert.equal(X.valueAtTime(data, 350), 30);
  assert.equal(X.valueAtTime(data, 200), 10); // whitespace bar -> previous
  assert.equal(X.valueAtTime(data, 50), null);
  assert.equal(X.valueAtTime([], 100), null);
  assert.equal(X.valueAtTime(data, NaN), null);
});

test('legendRowsAtTime swaps values to hovered bar, keeps colours/unknown rows', () => {
  const rows = [
    { id: 'stoch', name: 'Stoch', values: [{ color: 'blue', text: '52.99' }, { color: 'orange', text: '48.85' }] },
    { id: 'zone', name: 'Zone', values: [{ color: 'x', text: '—' }] },
  ];
  const data = new Map([['stoch', [
    [{ time: 100, value: 21.48 }, { time: 200, value: 52.99 }],
    [{ time: 100, value: 23.45 }, { time: 200, value: 48.85 }],
  ]]]);
  const fmt = (v) => (v == null ? '—' : v.toFixed(2));
  const at100 = X.legendRowsAtTime(rows, data, 100, fmt);
  assert.deepEqual(at100[0].values.map((v) => v.text), ['21.48', '23.45']);
  assert.deepEqual(at100[0].values.map((v) => v.color), ['blue', 'orange']);
  assert.equal(at100[1], rows[1]);
  assert.equal(X.legendRowsAtTime(rows, data, null, fmt), rows);
});

test('axis level formatting + label clamp', () => {
  assert.equal(X.formatAxisLevel(66.871), '66.87');
  assert.equal(X.formatAxisLevel(20), '20.00');
  assert.equal(X.formatAxisLevel(-0.123456), '-0.1235');
  assert.equal(X.formatAxisLevel(50963.8), '50,963.80');
  assert.equal(X.formatAxisLevel(NaN), '');
  assert.equal(X.clampLabelTop(5, 600), 0);
  assert.equal(X.clampLabelTop(300, 600), 290);
  assert.equal(X.clampLabelTop(999, 600), 580);
});

test('chart wiring: pane level label, hover legend, touch tracking', () => {
  const src = read(path.join(CHART, 'ScanrChart.jsx'));
  assert.match(src, /paneIndex > 0/);
  assert.match(src, /coordinateToPrice\(param\.point\.y\)/); // point.y is pane-relative in LW v5
  assert.match(src, /clampLabelTop\(paneTop \+ param\.point\.y/);
  assert.match(src, /sc-crosshair-axis-label/);
  assert.match(src, /legendRowsAtTime\(legendRows, legendDataRef\.current, hoverTime/);
  assert.match(src, /legendRowsAtTime\(customRows, customLegendDataRef\.current, hoverTime/);
  assert.match(src, /TrackingModeExitMode\.OnNextTap/);
  assert.match(src, /setHoverAxis\(null\)/); // reverts on leave
});

test('chart height increased desktop/tablet/mobile', () => {
  const css = read(path.join(CHART, 'ScanrChart.css'));
  const term = read(path.join(SRC, 'pages', 'Terminal.css'));
  assert.match(css, /height: calc\(100dvh - 118px\);\s*\n\s*min-height: 480px/);
  assert.match(term, /height: calc\(100dvh - 212px - env\(safe-area-inset-bottom, 0px\)\)/);
  assert.doesNotMatch(term, /clamp\(360px, 58vh, 560px\)/);
});
