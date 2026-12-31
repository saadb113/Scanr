'use strict';
// Oscillator pane scale isolation: each pane indicator must use its own
// price scale (not the shared default 'right'), fixed-range indicators must
// pin autoscale on every series in the pane, and histograms base at 0.
// Regression for Stochastic/StochRSI axis running to 400 and MACD histogram
// full-height blocks.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(
  path.join(__dirname, '..', '..', 'frontend/src/components/chart/ScanrChart.jsx'),
  'utf8',
);

test('pane indicators use isolated price scales', () => {
  assert.match(src, /priceScaleId: `ind-\$\{id\}`/);
  assert.match(src, /priceScaleId: `custom-\$\{id\}`/);
});

test('fixed-range autoscale provider applied per series', () => {
  assert.match(src, /autoscaleInfoProvider/);
  assert.match(src, /priceRange: spec\.range/);
  assert.match(src, /for \(const ser of series\)/);
});

test('histogram series base at zero, pane scale auto/normal', () => {
  assert.match(src, /base: 0/);
  assert.match(src, /autoScale: true/);
  assert.match(src, /PriceScaleMode\.Normal/);
});
