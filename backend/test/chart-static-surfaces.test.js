const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('ScanrChart static mode: caller candles only, no live fetch/poll/older', () => {
  const chart = read('frontend/src/components/chart/ScanrChart.jsx');
  assert.ok(chart.includes('feed = null'), 'feed prop');
  assert.ok(chart.includes('resolveChartFeed'), 'feed resolution (legacy staticCandles normalised)');
  assert.ok(chart.includes('const isStatic = Array.isArray(staticCandles)'), 'static detection');
  assert.ok(chart.includes('if (!symbol || isStatic || !feedRef.current.loadCandles) return undefined;'), 'live load/poll skipped in static mode');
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
  assert.ok(page.includes('createReplayFeed(revealedCandles'), 'only revealed backtest-period candles via replay feed');
  assert.ok(page.includes('chartMarkers={strategyMarkers}'), 'trade markers passed');
  assert.ok(page.includes('chartPriceLines={strategyPriceLines}'), 'selected trade Entry/SL/TP/Exit lines');
  assert.ok(!page.includes('disablePriceAlerts'), 'alerts off via replay feed capabilities, no prop needed');
  assert.ok(page.includes("drawingsScope: 'BT'"), 'backtest drawings scoped via feed');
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

test('indicators popup nav stays a list, +Add stays a pill (all surfaces)', () => {
  const css = read('frontend/src/components/chart/ScanrChart.css');
  assert.ok(css.includes('.sc-chart .sc-ind-nav, .sc-chart .sc-settings-nav {\n  display: flex; flex-direction: column; flex: 0 0 190px;'), 'desktop nav column scoped');
  assert.ok(css.includes('.sc-chart .sc-ind-nav-count { flex: 0 0 auto; margin-left: auto; }'), 'count spaced from label');
  assert.ok(css.includes('min-width: 76px; height: 30px; min-height: 30px;'), 'add pill fixed height');
  assert.ok(css.includes('border-radius: 999px; white-space: nowrap;'), 'add pill shape');
  // Small-chart row mode: buttons size to content, never shrink/glue.
  assert.ok(css.includes('flex: 0 0 auto; width: auto; min-height: 36px; padding: 5px 12px;'), 'row-mode nav chips');
  assert.ok(!css.includes('.sc-ind-add { opacity: 1; min-height: 40px; }'), 'touch rule no longer inflates add button');
});

test('strategy backtest + challenge charts taller, panels keep their space', () => {
  const bt = read('frontend/src/pages/Backtest.css');
  assert.ok(bt.includes('height: calc(100dvh - 76px);'), 'backtest desktop taller');
  assert.ok(bt.includes('height: calc(100dvh - 68px);'), 'backtest mobile taller');
  assert.ok(bt.includes('.btv-chart-shell { position: relative; flex: 1;'), 'chart flexes, replay bar below');
  const cd = read('frontend/src/pages/ChallengeDetail.css');
  assert.ok(cd.includes('height: calc(100dvh - 104px);'), 'challenge desktop taller');
  assert.ok(cd.includes('height: clamp(460px, calc(100dvh - 196px), 720px);'), 'challenge mobile taller, tradebar reserve kept');
  assert.ok(cd.includes('.cd-page { padding-bottom: 78px; }'), 'mobile tradebar clearance retained');
});
