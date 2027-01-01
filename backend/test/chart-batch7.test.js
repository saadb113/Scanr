'use strict';
// Batch 7 CHART: CHART-01/02/07/08/10/28.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const importFrontend = (rel) => import(pathToFileURL(path.join(root, rel)).href);

test('CHART-01/02 generation guard discards stale identity work', async () => {
  const u = await importFrontend('frontend/src/components/chart/chartIdentity.js');
  const guard = u.createGenerationGuard();
  const g1 = guard.bump(u.chartIdentityKey({ exchange: 'binance', category: 'linear', symbol: 'BTCUSDT', timeframe: '15m' }));
  assert.equal(guard.isCurrent(g1), true);
  // same identity does not bump
  assert.equal(guard.bump(u.chartIdentityKey({ exchange: 'binance', category: 'linear', symbol: 'BTCUSDT', timeframe: '15m' })), g1);
  const g2 = guard.bump(u.chartIdentityKey({ exchange: 'binance', category: 'linear', symbol: 'ETHUSDT', timeframe: '15m' }));
  assert.notEqual(g2, g1);
  assert.equal(guard.isCurrent(g1), false, 'old symbol completion is stale');
  assert.equal(guard.isCurrent(g2), true);
  const merged = u.mergePollCandles(
    [{ time: 1, close: 10 }, { time: 2, close: 20 }],
    [{ time: 2, close: 21 }, { time: 3, close: 30 }],
  );
  assert.deepEqual(merged.map((c) => c.close), [10, 21, 30]);
  const chart = read('frontend/src/components/chart/ScanrChart.jsx');
  assert.match(chart, /guard\.bump\(chartIdentityKey/);
  assert.match(chart, /candlesDataRef\.current = \[\];/, 'old candles cleared synchronously on switch');
  assert.match(chart, /initialLoadedGenRef\.current !== gen \|\| pollInFlightRef\.current/, 'poll gated + single in-flight');
  assert.match(chart, /if \(!guard\.isCurrent\(gen\)\) return 0;/, 'older-page stale discard');
  assert.match(chart, /Only the current generation owns the busy flags/);
  assert.match(chart, /stale range load/);
});

test('CHART-07 no silent spot->futures substitution; Bybit category honoured', () => {
  const data = read('frontend/src/components/chart/chartData.js');
  assert.ok(!data.includes('catch { data = await request(false); }'), 'spot failure no longer falls back to futures');
  assert.match(data, /never silently substitute futures data for a spot chart/);
  assert.match(data, /const data = await request\(spot\);/);
  assert.match(data, /bybitCategory = \['linear', 'spot', 'inverse'\]\.includes\(category\)/);
  assert.match(data, /Unsupported Bybit category/);
  assert.ok(!data.includes("category: 'linear', symbol: sym"), 'category not hardcoded linear');
});

test('CHART-08 series recreation re-attaches lines; create-before-remove', () => {
  const chart = read('frontend/src/components/chart/ScanrChart.jsx');
  const createIdx = chart.indexOf('next = createMainSeries(chart, type');
  const removeIdx = chart.indexOf('chart.removeSeries(old)');
  assert.ok(createIdx > 0 && removeIdx > createIdx, 'new series created before old removed');
  assert.match(chart, /Could not switch chart type — keeping the previous chart/);
  assert.match(chart, /levels\.sl, levels\.tp, seriesVersion,/, 'ENTRY/SL/TP lines re-attach (plus trading-settings deps)');
  assert.match(chart, /\[gridOverlayKey, seriesVersion, chartSettings\.tradingClosedOrders\]/, 'grid lines re-attach');
  assert.match(chart, /setSeriesVersion\(seriesVersionRef\.current\)/);
});

test('CHART-10 forced timeframe disables controls and is authoritative', () => {
  const chart = read('frontend/src/components/chart/ScanrChart.jsx');
  assert.match(chart, /if \(forcedTf && timeframe !== forcedTf\) setTimeframe\(forcedTf\);/);
  assert.match(chart, /const tfLocked = !!forcedTf && !onTimeframeRequest;/);
  assert.match(chart, /disabled=\{tfLocked\}/);
  assert.match(chart, /Timeframe fixed at \$\{forcedTf\} for this setup/);
  assert.match(chart, /if \(onTimeframeRequest\) \{ onTimeframeRequest\(label\); setTfMenuOpen\(false\); return; \}/);
  assert.match(chart, /if \(!forcedTf\) setTimeframe\(p\.timeframe\)/, 'prefs cannot override forced TF');
});

test('CHART-28 AI vocabulary = catalogue = backend registry; SMC+IF/ELSE proposal validates', async () => {
  const catalogue = await importFrontend('frontend/src/utils/strategyBlocks.js');
  const registry = require('../utils/blockRegistry');
  assert.deepEqual(Object.keys(registry.DEFS).sort(), Object.keys(catalogue.BLOCK_DEFS).sort());
  const spec = catalogue.aiBlockSpec();
  const smcTypes = Object.keys(catalogue.BLOCK_DEFS).filter((t) => t.startsWith('SMC_'));
  assert.ok(smcTypes.length >= 10, 'SMC blocks exist in catalogue');
  for (const type of smcTypes) assert.ok(spec.includes(type), `AI spec includes ${type}`);
  // An AI-style proposal using SMC inside IF/ELSE passes server validation.
  const smc = smcTypes.find((t) => (catalogue.BLOCK_DEFS[t].zones || []).includes('conditions'));
  assert.ok(smc, 'an SMC condition block exists');
  const defaults = { ...(catalogue.BLOCK_DEFS[smc].defaults || {}) };
  const blocks = {
    filters: [],
    exitConditions: [],
    ifBlocks: [{
      type: 'if', timeframe: '15m',
      conditions: [{ type: smc, params: defaults }],
      actions: [{ type: 'ENTER_POSITION', params: { direction: 'long', sizeType: 'pct_capital', sizeValue: 2, leverage: 1, stopMode: 'pnl', slPnl: 50, tpPnl: 100 } }],
      children: [{ type: 'else', conditions: [], actions: [{ type: 'ENTER_POSITION', params: { direction: 'short', sizeType: 'pct_capital', sizeValue: 2, leverage: 1, stopMode: 'pnl', slPnl: 50, tpPnl: 100 } }], children: [] }],
    }],
  };
  const result = registry.validateBlocks(blocks, { cls: 'crypto' });
  assert.deepEqual(result.errors, [], `SMC+IF/ELSE validates: ${JSON.stringify(result.errors)}`);
});

test('CHART-02/08/28 residuals: indicator clear, type revert, CUSTOM leak', async () => {
  const chart = read('frontend/src/components/chart/ScanrChart.jsx');
  assert.match(chart, /customCandlesRef\.current = \[\];/);
  assert.match(chart, /builtinSeriesRef\.current\.values\(\)/);
  assert.match(chart, /setChartType\(mainTypeRef\.current\);/);
  const catalogue = await importFrontend('frontend/src/utils/strategyBlocks.js');
  catalogue.BLOCK_DEFS['CUSTOM:xyz'] = { label: 'Mine', category: 'CUSTOM', zones: ['conditions'], defaults: {}, params: [] };
  try {
    assert.ok(!catalogue.aiBlockTypes().includes('CUSTOM:xyz'));
    assert.ok(!catalogue.aiBlockSpec().includes('CUSTOM:xyz'));
  } finally { delete catalogue.BLOCK_DEFS['CUSTOM:xyz']; }
  const spec = catalogue.aiBlockSpec();
  for (const type of Object.keys(catalogue.BLOCK_DEFS)) {
    assert.ok(spec.includes(type) || spec.includes(type.toLowerCase()), `spec covers ${type}`);
  }
});
