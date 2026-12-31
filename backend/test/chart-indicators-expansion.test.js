'use strict';
// Indicators expansion: full Altrady catalogue in registry, settings
// normalization, params label, visibility ranges, NaN-free compute on
// crypto/forex/flat candles, position-pill focus + left handles, search
// bar height contract.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const CHART = path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'chart');
const imp = (f) => import(pathToFileURL(path.join(CHART, f)).href);
const read = (f) => fs.readFileSync(path.join(CHART, f), 'utf8');

let CI; let CAT; let OP;
test.before(async () => {
  CI = await imp('chartIndicators.js');
  CAT = await imp('indicatorCatalog.js');
  OP = await imp('overlayPosition.js');
});
const mk = (base, vol, n = 300) => Array.from({ length: n }, (_, i) => {
  const c = base * (1 + 0.02 * Math.sin(i / 9) + i * 0.0002);
  return { time: 1700000000 + i * 300, open: c * 0.999, high: c * 1.002, low: c * 0.998, close: c, volume: vol * (1 + ((i * 37) % 10) / 5) };
});

test('registry covers Altrady catalogue (>=90) with meta + inputs', () => {
  assert.ok(CI.CHART_INDICATORS.length >= 170, CI.CHART_INDICATORS.length);
  for (const id of ['ma', 'alma', 'dema', 'tema', 'vwma', 'vidya', 'lsma', 'guppy', 'alligator',
    'ao', 'bop', 'bbPercentB', 'cmf', 'chaikinOsc', 'chande', 'chopZone', 'connorsRsi', 'coppock',
    'correlation', 'dpo', 'elderForce', 'eom', 'fisher', 'histVol', 'klinger', 'kst', 'momentum',
    'priceOsc', 'pvt', 'roc', 'rsiMa', 'rsiDiv', 'schaff', 'trix', 'tsi', 'ultimate', 'vortex',
    'volumeOsc', 'vwapSession', 'volumeProfileVisible', 'volumeProfileFixed', 'zigzag',
    'adrProjection', 'pivotsStandard', 'pivotsHL', 'envelope', 'keltner', 'linregChannel', 'maRibbon']) {
    assert.ok(CI.INDICATOR_DEFS[id], id);
  }
  for (const [id, d] of Object.entries(CI.INDICATOR_DEFS)) {
    assert.ok(d.label && d.short && d.description && d.category, id);
    assert.ok(Array.isArray(d.inputs), id);
    assert.ok(CAT.INDICATOR_CATEGORIES.includes(CAT.indicatorCategoryFor({ id, category: d.category })), `${id} category ${d.category}`);
    assert.ok(CAT.INDICATOR_CATEGORY_BY_ID[id], `${id} missing Altrady category mapping`);
  }
  const rows = CAT.buildIndicatorRows({ builtins: CI.CHART_INDICATORS, customIndicators: [{ _id: 'x', name: 'Mine' }] });
  assert.equal(rows.length, CI.CHART_INDICATORS.length + 1);
  const nav = CAT.indicatorNav(rows, []);
  assert.ok(!nav.some((n) => n.id === 'scanr' || n.label === 'Scanr'), 'no Scanr category');
  assert.equal(nav.filter((n) => n.category).reduce((a, n) => a + n.count, 0), CI.CHART_INDICATORS.length);
  assert.ok(CAT.filterIndicatorRows(rows, { query: 'guppy' }).some((r) => r.id === 'guppy'));
});

test('every indicator computes NaN-free, aligned, crypto/forex/flat', () => {
  const sets = [mk(67000, 120), mk(1.059, 0),
    mk(100, 10).map((c) => ({ ...c, open: 100, high: 100, low: 100, close: 100 }))];
  for (const candles of sets) {
    for (const id of Object.keys(CI.INDICATOR_DEFS)) {
      const spec = CI.buildChartIndicator(id, candles, {});
      assert.ok(spec, id);
      assert.ok(spec.series.length >= 1, id);
      for (const s of spec.series) {
        assert.equal(s.data.length, candles.length, `${id} ${s.key}`);
        for (const pt of s.data) assert.ok(pt.value == null || Number.isFinite(pt.value), `${id} NaN`);
      }
    }
  }
});

test('settings: inputs clamp, style applies, params label, visibility', () => {
  const norm = CI.normalizeIndicatorSettings({
    ma: { inputs: { length: 99999, source: 'bogus', offset: 2 }, style: { ma: { color: '#ff0000', width: 9, style: 'dashed', visible: false } }, visibility: { minutes: false } },
    bogusId: { inputs: {} },
  });
  assert.equal(norm.ma.inputs.length, 1000);
  assert.equal(norm.ma.inputs.source, 'close');
  assert.equal(norm.ma.style.ma.width, 4);
  assert.equal(norm.bogusId, undefined);
  assert.match(CI.indicatorParamsLabel('ma', norm), /^1000 close 2 /);
  assert.equal(CI.visibleOnTimeframeRange(norm.ma.visibility, 5), false);
  assert.equal(CI.visibleOnTimeframeRange(norm.ma.visibility, 60), true);
  const spec = CI.buildChartIndicator('ma', mk(100, 10), norm);
  assert.equal(spec.series[0].options.color, '#ff0000');
  assert.equal(spec.series[0].visible, false);
  // Changing length changes values.
  const a = CI.buildChartIndicator('rsi', mk(100, 10), { rsi: { inputs: { length: 7 } } });
  const b = CI.buildChartIndicator('rsi', mk(100, 10), { rsi: { inputs: { length: 21 } } });
  assert.notDeepEqual(a.series[0].data.at(-1), b.series[0].data.at(-1));
});

test('small fixes: left drag dots, pill focus gate, search height', () => {
  const lay = OP.positionLayout({ a: { x: 100, y: 200 }, b: { x: 300, y: 100 }, c: { x: 300, y: 260 }, pw: 800, ph: 400 });
  assert.ok(lay.handles.every((h) => h.x <= 110), JSON.stringify(lay.handles));
  assert.match(read('drawingTemplates.js'), /ctx\.selected \|\| ctx\.hovered/);
  assert.match(read('useDrawingLayer.js'), /hoveredRef/);
  const css = read('ScanrChart.css');
  assert.match(css, /sc-ind-search-wrap[\s\S]{0,200}height: 40px/);
  const jsx = read('ScanrChart.jsx');
  assert.match(jsx, /Inputs.*Style.*Visibility|indSettingsTab/);
  assert.match(jsx, /legendActions/);
  assert.match(jsx, /indicatorSettings/);
});
