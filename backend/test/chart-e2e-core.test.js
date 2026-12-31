'use strict';
// E2E audit fix round — chart core regression tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const CHART = path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'chart');
const imp = (f) => import(pathToFileURL(path.join(CHART, f)).href);
const src = (f) => fs.readFileSync(path.join(CHART, f), 'utf8');
let CT; let TM;
test.before(async () => { CT = await imp('chartTypes.js'); TM = await imp('chartTime.js'); });

test('B1/B15 precision single source; column pc same source', () => {
  assert.equal(CT.precisionForPrice(65000), 2);
  assert.equal(CT.precisionForPrice(0.5), 4);
  assert.ok(CT.precisionForPrice(0.0000123) >= 7);
  const candles = [
    { time: 1, open: 10, high: 12, low: 9, close: 11 },
    { time: 2, open: 20, high: 22, low: 19, close: 21 },
  ];
  const col = CT.buildSeriesData('column', candles, 'open');
  assert.equal(col[1].value, 20);
  assert.equal(col[1].pc, 10); // prev OPEN, not prev close (11)
  const jsx = src('ScanrChart.jsx');
  assert.match(jsx, /const autoPrecision = isForex \? fxPrecision : precisionForPrice/);
});

test('B2 hollow + B3 left scale + B7 body colours wired in settings effect', () => {
  const jsx = src('ScanrChart.jsx');
  assert.match(jsx, /upColor: hollow \? 'rgba\(0, 0, 0, 0\)'/);
  assert.match(jsx, /priceScaleId: cs\.scalePlacement === 'left' \? 'left' : 'right'/);
  assert.match(jsx, /__setPalette/);
  const pal = CT.paletteFromSettings({ upColor: '#00ff00', downColor: '#ff0000' });
  assert.equal(pal.up, '#00ff00'); assert.equal(pal.line, '#00ff00');
  assert.match(pal.upFill, /rgba\(0,255,0/);
});

test('B4 live-edge follow only when at edge', () => {
  assert.deepEqual(CT.followLiveEdgeRange({ from: 90, to: 106 }, 100, 101), { from: 91, to: 107 });
  assert.deepEqual(CT.followLiveEdgeRange({ from: 10, to: 40 }, 100, 101), { from: 10, to: 40 });
  assert.deepEqual(CT.followLiveEdgeRange({ from: 90, to: 106 }, 100, 100), { from: 90, to: 106 });
});

test('B6 date format threaded crosshair/ticks', () => {
  const t = Date.UTC(2026, 0, 5, 14, 30) / 1000;
  assert.equal(TM.formatChartDate(t, { dateFormat: 'yyyy-MM-dd' }), '2026-01-05');
  assert.equal(TM.formatChartDate(t, { dateFormat: 'MM/dd/yyyy' }), '01/05/2026');
  assert.equal(TM.formatChartDate(t, { dateFormat: 'dd MMM yyyy' }), '05 Jan 2026');
  assert.match(TM.formatChartDateTime(t, { dateFormat: 'MM/dd/yyyy' }), /^01\/05\/2026 /);
  assert.equal(TM.formatTickMark(t, 2, { dateFormat: 'yyyy-MM-dd' }), '01-05');
  assert.match(src('ScanrChart.jsx'), /dateFormat: cs\.dateFormat \}/);
});

test('B8 renko/volume candles disabled with reason, no silent fallback', () => {
  for (const v of ['renko', 'volume_candles']) {
    const row = CT.ALT_CHART_TYPES.find((x) => x.value === v);
    assert.ok(row?.disabledReason, `${v} must carry a reason`);
    assert.equal(CT.isChartType(v), false);
  }
});

test('B11/B12/B13 reset+A toggle, screenshot name, unknown exchange', () => {
  assert.equal(CT.sanitizeScreenshotName('EUR/USD', '5m'), 'EUR-USD_5m.png');
  assert.equal(CT.sanitizeScreenshotName('../../etc', '1d'), 'etc_1d.png');
  const jsx = src('ScanrChart.jsx');
  assert.match(jsx, /setAutoScaleOn\(\(v\) => !v\)/);
  assert.match(jsx, /setLogScale\(false\);[\s\S]{0,80}setPanesCollapsed\(false\)/);
  assert.match(src('chartData.js'), /Unknown exchange/);
  assert.match(jsx, /Unknown exchange \(/);
});

test('legend bar change vs prev close; countdown', () => {
  const candles = [
    { time: 1, open: 100, close: 110 },
    { time: 2, open: 120, close: 115 },
  ];
  const ch = CT.barChange(candles, candles[1]);
  assert.equal(ch.diff, 5); // vs prev close 110, not open 120
  assert.ok(Math.abs(ch.pct - (5 / 110) * 100) < 1e-9);
  assert.equal(CT.barChange(candles, candles[0]).diff, 10); // first vs open
  assert.equal(CT.barCloseCountdown(0, 5), '5:00');
  assert.equal(CT.barCloseCountdown(61, 5), '3:59');
  assert.match(src('ScanrChart.jsx'), /sc-bar-countdown/);
});

test('B5/B10 stale clear + persisted spacing source contracts', () => {
  const jsx = src('ScanrChart.jsx');
  assert.match(jsx, /setLegendRows\(\[\]\);[\s\S]{0,120}setCustomRows\(\[\]\)/);
  assert.match(jsx, /rightOffset: chartSettings\.scaleRightOffset \?\? 7/);
  assert.match(jsx, /First run = persisted prefs landing/);
});
