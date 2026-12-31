const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('price alert helpers: direction, crossing, copy format, bracket suggestion', async () => {
  const m = await import(path.join(root, 'frontend/src/components/chart/priceAlerts.js'));
  assert.equal(m.alertDirection(110, 100), 'above');
  assert.equal(m.alertDirection(90, 100), 'below');
  assert.equal(m.alertDirection(100, 100), null);
  assert.equal(m.alertCrossed({ targetPrice: 110, direction: 'above' }, 109, 110.5), true);
  assert.equal(m.alertCrossed({ targetPrice: 110, direction: 'above' }, 111, 112), false);
  assert.equal(m.alertCrossed({ targetPrice: 90, direction: 'below' }, 91, 89), true);
  assert.equal(m.alertCrossed({ targetPrice: 90, direction: 'below' }, 89, 88), false);
  assert.equal(m.formatCopyPrice(50435.6, 2), '50435.60');
  assert.equal(m.formatCopyPrice(1.05916, 5), '1.05916');
  assert.equal(m.formatCopyPrice(0, 2), '');
  assert.ok(Math.abs(m.suggestedBracketPrice({ type: 'tp', side: 'Buy', entry: 100 }) - 101) < 1e-9);
  assert.ok(Math.abs(m.suggestedBracketPrice({ type: 'sl', side: 'Buy', entry: 100 }) - 99) < 1e-9);
  assert.ok(Math.abs(m.suggestedBracketPrice({ type: 'tp', side: 'Sell', entry: 100 }) - 99) < 1e-9);
  assert.ok(Math.abs(m.suggestedBracketPrice({ type: 'sl', side: 'short', entry: 100 }) - 101) < 1e-9);
  assert.equal(m.normalizeAlertSymbol('EURUSD', true), 'EUR_USD');
  assert.equal(m.normalizeAlertSymbol('btcusdt', false), 'BTCUSDT');
});

test('chart wiring: chip removed, bracket buttons, copy price, alerts, no Indicators menu item', () => {
  const chart = read('frontend/src/components/chart/ScanrChart.jsx');
  assert.ok(!chart.includes('term-chart-position sc-position-chip'), 'position chip removed');
  assert.ok(chart.includes('startBracketDrag'), 'bracket press-drag exists');
  assert.ok(chart.includes('+ TP') && chart.includes('+ SL'), 'TP/SL buttons when unset');
  assert.ok(chart.includes('onUpdateProtection(type === \'sl\' ? { sl: price } : { tp: price })'), 'amend save on release');
  assert.ok(chart.includes('Copy price'), 'copy price menu item');
  assert.ok(chart.includes("api.post('/api/alerts/price'"), 'alerts persisted server-side');
  assert.ok(chart.includes('alertCrossed'), 'trigger detection wired');
  assert.ok(chart.includes('sc-alerts-panel'), 'alerts list/manage panel');
  assert.ok(!chart.includes("item('Indicators…'"), 'Indicators removed from context menu');
});

test('green delta pill centred, no icon slot', () => {
  const css = read('frontend/src/pages/DashboardV2.css');
  assert.match(css, /\.dashv2 \.delta \{[^}]*justify-content: center/);
  const dash = read('frontend/src/pages/DashboardDetails.jsx');
  assert.ok(!dash.includes('fa-arrow-${changeValue'), 'icon slot removed');
});

test('no TDZ: isForex/displaySymbol/fxPrecision declared before render-time alert use', () => {
  const chart = read('frontend/src/components/chart/ScanrChart.jsx');
  const decl = chart.indexOf('const isForex =');
  const use = chart.indexOf('const alertSymbol = normalizeAlertSymbol(symbol, isForex)');
  assert.ok(decl > -1 && use > -1 && decl < use, 'isForex must be declared before alertSymbol reads it during render');
  assert.ok(chart.indexOf('const displaySymbol =') < chart.indexOf('const createPriceAlert'));
  assert.ok(chart.indexOf('const fxPrecision =') < chart.indexOf('const createPriceAlert'));
  assert.equal((chart.match(/const isForex =/g) || []).length, 1);
  assert.equal((chart.match(/const displaySymbol =/g) || []).length, 1);
  assert.equal((chart.match(/const fxPrecision =/g) || []).length, 1);
});
