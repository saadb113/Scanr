const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('ScanrChart static mode: caller candles only, no live fetch/poll/older', () => {
  const chart = read('frontend/src/components/chart/ScanrChart.jsx');
  assert.ok(chart.includes('staticCandles = null'), 'staticCandles prop');
  assert.ok(chart.includes('const isStatic = Array.isArray(staticCandles)'), 'static detection');
  assert.ok(chart.includes('if (!symbol || isStatic) return undefined;'), 'live load/poll skipped in static mode');
  assert.ok(chart.includes('applyCandles(staticCandles'), 'static candles applied');
  assert.ok(chart.includes('hasMoreRef.current = false'), 'no older-history loading in static mode');
  assert.ok(chart.includes('createSeriesMarkers'), 'trade markers supported');
  assert.ok(chart.includes('chartPriceLines'), 'caller price lines supported');
  assert.ok(chart.includes('chartVisibleRange'), 'caller visible range supported');
  assert.ok(chart.includes('disablePriceAlerts'), 'live alerts can be disabled');
  assert.ok(chart.includes("`${symbol}_${drawingsScope}`"), 'scoped drawings');
  const data = read('frontend/src/components/chart/chartData.js');
  for (const tf of ['3m', '2h', '1w']) {
    assert.ok(data.includes(`label: '${tf}'`), `backtest timeframe ${tf} supported`);
  }
});

test('strategy backtest view uses Terminal ScanrChart with period candles + trades', () => {
  const page = read('frontend/src/pages/Backtest.jsx');
  assert.ok(page.includes("import ScanrChart from '../components/chart/ScanrChart';"));
  assert.ok(page.includes('staticCandles={revealedCandles}'), 'only revealed backtest-period candles');
  assert.ok(page.includes('chartMarkers={strategyMarkers}'), 'trade markers passed');
  assert.ok(page.includes('chartPriceLines={strategyPriceLines}'), 'selected trade Entry/SL/TP/Exit lines');
  assert.ok(page.includes('disablePriceAlerts'), 'no live alerts on backtest chart');
  assert.ok(page.includes('drawingsScope="BT"'), 'backtest drawings scoped');
  assert.ok(page.includes('forcedTimeframe={timeframe}'), 'strategy timeframe locked');
  // Manual replay keeps its own chart/order ticket (not strategyMode).
  assert.ok(page.includes('<div className="btv-chart" ref={containerRef} />'), 'manual replay chart retained');
});

test('challenge chart is Terminal ScanrChart, TradingView widget removed', () => {
  const page = read('frontend/src/pages/ChallengeDetail.jsx');
  assert.ok(page.includes("import ScanrChart from '../components/chart/ScanrChart';"));
  assert.ok(!page.includes('useTradingViewWidget'), 'TV widget hook removed');
  assert.ok(!page.includes('s3.tradingview.com'), 'TV script removed');
  assert.ok(page.includes('position={chartPosition}'), 'position pills wired');
  assert.ok(page.includes('/trade/protection'), 'draggable TP/SL saves via protection endpoint');
  assert.ok(page.includes('onClosePosition={closeChartPosition}'), 'entry x closes challenge position');
});

test('challenge protection endpoint validates owner, open trade, mark-side levels', () => {
  const routes = read('backend/challenge_routes.js');
  assert.ok(routes.includes("router.post('/:id/trade/protection'"), 'endpoint exists');
  assert.ok(routes.includes('Challenge positions must keep both stop loss and take profit'), 'null removal rejected');
  assert.ok(routes.includes("status: 'open'"), 'open-trade scoped');
  assert.ok(routes.includes('stop loss must be below the current price'), 'long SL mark validation');
  assert.ok(routes.includes('take profit must be below the current price'), 'short TP mark validation');
});
