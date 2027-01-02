'use strict';

// Chart fix round (owner screenshots): legend "..." menu clipped by the
// legend's overflow:hidden, timezone only UTC/Local, 12h format, object
// tree header overlap, mobile legend/remove-all/timeframe popups, RSI
// oscillator pane squashed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const CHART = path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'chart');
const importFrontend = (file) => import(pathToFileURL(path.join(CHART, file)).href);
const readChart = (file) => fs.readFileSync(path.join(CHART, file), 'utf8');

let T; let O; let S;
test.before(async () => {
  T = await importFrontend('chartTime.js');
  O = await importFrontend('overlayPosition.js');
  S = await importFrontend('chartSettings.js');
});

// 2026-12-31 14:20:09 UTC
const TS = Date.UTC(2026, 11, 31, 14, 20, 9) / 1000;

test('timezone conversion: UTC, Karachi (+5), New York (-5 winter)', () => {
  assert.equal(T.formatChartTime(TS, { timezone: 'utc', timeFormat: 'HH:mm' }), '14:20');
  assert.equal(T.formatChartTime(TS, { timezone: 'Asia/Karachi', timeFormat: 'HH:mm' }), '19:20');
  assert.equal(T.formatChartTime(TS, { timezone: 'America/New_York', timeFormat: 'HH:mm' }), '09:20');
  assert.equal(T.formatChartDate(TS, { timezone: 'Asia/Karachi' }), '2026-12-31');
  assert.equal(T.formatChartDate(Date.UTC(2026, 11, 31, 20, 0) / 1000, { timezone: 'Asia/Karachi' }), '2027-01-01');
});

test('12-hour format applies with AM/PM, incl. midnight/noon edges', () => {
  assert.equal(T.formatChartTime(TS, { timezone: 'utc', timeFormat: 'hh:mm A' }), '02:20 PM');
  assert.equal(T.formatChartTime(TS, { timezone: 'utc', timeFormat: 'hh:mm:ss A' }), '02:20:09 PM');
  assert.equal(T.formatChartTime(Date.UTC(2026, 0, 1, 0, 5) / 1000, { timezone: 'utc', timeFormat: 'hh:mm A' }), '12:05 AM');
  assert.equal(T.formatChartTime(Date.UTC(2026, 0, 1, 12, 5) / 1000, { timezone: 'utc', timeFormat: 'hh:mm A' }), '12:05 PM');
  assert.equal(T.formatChartTime(TS, { timezone: 'utc', timeFormat: 'HH:mm:ss' }), '14:20:09');
  // Axis ticks honour the same format/zone.
  assert.equal(T.formatTickMark(TS, 3, { timezone: 'Asia/Karachi', timeFormat: 'hh:mm A' }), '07:20 PM');
  assert.match(T.formatTickMark(TS, 2, { timezone: 'utc' }), /31/);
});

test('full IANA timezone list, searchable, invalid falls back to UTC', () => {
  const opts = T.timezoneOptions();
  assert.ok(opts.length > 100, `expected full IANA list, got ${opts.length}`);
  assert.equal(opts[0].value, 'utc');
  assert.equal(opts[1].value, 'local');
  assert.ok(opts.some((o) => o.value === 'Asia/Karachi'));
  assert.ok(T.timezoneOptions('karachi').some((o) => o.value === 'Asia/Karachi'));
  assert.ok(T.timezoneOptions('new york').some((o) => o.value === 'America/New_York'));
  assert.equal(T.normalizeTimezone('Asia/Karachi'), 'Asia/Karachi');
  assert.equal(T.normalizeTimezone('Not/AZone'), 'utc');
  assert.equal(T.normalizeTimezone('UTC'), 'utc');
  // Settings normalization keeps IANA zones + 12h formats.
  const cs = S.normalizeChartSettings({ timezone: 'Asia/Karachi', timeFormat: 'hh:mm:ss A' });
  assert.equal(cs.timezone, 'Asia/Karachi');
  assert.equal(cs.timeFormat, 'hh:mm:ss A');
  assert.equal(S.normalizeChartSettings({ timezone: 'bogus' }).timezone, 'utc');
});

test('oscillator pane allocation: RSI gets ~25%, stacking keeps main >=45%', () => {
  const one = O.paneAllocation(1, { chartHeight: 600 });
  assert.ok(one.eachShare >= 0.22 && one.eachShare <= 0.28, `1 pane share ${one.eachShare}`);
  assert.ok(one.eachHeight >= 96);
  const two = O.paneAllocation(2, { chartHeight: 600 });
  assert.ok(two.mainShare >= 0.55 && two.eachShare >= 0.18);
  const many = O.paneAllocation(5, { chartHeight: 600 });
  assert.ok(many.mainShare >= 0.45, `main share ${many.mainShare}`);
  assert.ok(Math.abs(many.mainShare + many.eachShare * 5 - 1) < 1e-9);
  const small = O.paneAllocation(1, { chartHeight: 320 });
  assert.ok(small.eachHeight >= 80, `small chart pane ${small.eachHeight}`);
  const collapsed = O.paneAllocation(1, { collapsed: true, chartHeight: 600 });
  assert.ok(collapsed.eachShare < 0.05);
  assert.equal(O.paneAllocation(0).each, 0);
});

test('legend menu escapes clipping + clamps; mobile compact actions', () => {
  const jsx = readChart('ScanrChart.jsx');
  const css = readChart('ScanrChart.css');
  assert.ok(jsx.includes('sc-legend-menu-open'), 'legend overflow released while menu open');
  assert.ok(/sc-legend-more" role="menu" ref=\{overlayRef\}/.test(jsx), 'menu clamped by overlayRef');
  assert.ok(/\.sc-legend\.sc-legend-menu-open \{ overflow: visible/.test(css));
  assert.ok(/\.sc-legend-more \{[^}]*overflow-y: auto/.test(css), 'menu scrolls internally');
  assert.ok(jsx.includes("closest('.sc-legend-more-wrap')"), 'outside click closes menu');
  assert.ok(css.includes('.sc-legend-actions button { min-width: 32px; min-height: 32px;'));
});

test('object tree header/rows, remove-all footer, timeframe sheet contracts', () => {
  const jsx = readChart('ScanrChart.jsx');
  const css = readChart('ScanrChart.css');
  assert.ok(jsx.includes('sc-object-title') && jsx.includes('sc-object-name-text') && jsx.includes('sc-object-close'));
  assert.ok(/\.sc-object-head-actions > button \{ width: auto/.test(css), 'head buttons not forced 26px');
  assert.ok(/\.sc-object-name-text \{[^}]*text-overflow: ellipsis/.test(css));
  assert.ok(/\.sc-ind-modal \.sc-ind-foot button \{[^}]*height: 32px/.test(css), 'Remove all styled');
  assert.ok(/\.sc-tf-menu\.sc-tf-sheet \{[^}]*max-height: min\(480px/.test(css), 'tf sheet capped');
  assert.ok(/max-height: min\(420px, calc\(100dvh - 170px\)\)/.test(css), 'tf sheet mobile cap');
});

test('timezone/12h wired everywhere: axis ticks, crosshair, clock, settings', () => {
  const jsx = readChart('ScanrChart.jsx');
  assert.ok(jsx.includes('tickMarkFormatter'), 'axis ticks formatted');
  assert.ok(jsx.includes('formatChartDateTime'), 'crosshair formatted');
  assert.ok(jsx.includes('formatChartTime(tick') && jsx.includes('function ChartClock'), 'bottom clock formatted (isolated ChartClock)');
  assert.ok(jsx.includes('timezoneOptions(tzQuery)'), 'searchable timezone picker');
  assert.ok(jsx.includes("'hh:mm:ss A'"), '12h with seconds option');
  assert.ok(jsx.includes("openChartSettings('localization')"), 'clock opens timezone settings');
  assert.ok(jsx.includes('paneStretchFactors(ids, paneHeightsRef.current'), 'pane sizing uses saved shares');
  assert.ok(!jsx.includes('.setHeight('), 'stretch-only: setHeight distorts other panes');
});
