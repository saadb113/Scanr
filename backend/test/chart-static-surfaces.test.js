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

test('backtest replay (strategy + manual) uses Terminal ScanrChart with period candles + trades', () => {
  const page = read('frontend/src/pages/Backtest.jsx');
  assert.ok(page.includes("import ScanrChart from '../components/chart/ScanrChart';"));
  assert.ok(page.includes('createReplayFeed(revealedCandles'), 'only revealed backtest-period candles via replay feed');
  assert.ok(page.includes('chartMarkers={chartMarkers}'), 'trade markers passed');
  assert.ok(page.includes('chartPriceLines={chartPriceLines}'), 'Entry/SL/TP/Exit price lines passed');
  assert.ok(!page.includes('disablePriceAlerts'), 'alerts off via replay feed capabilities, no prop needed');
  assert.ok(page.includes("drawingsScope: 'BT'"), 'backtest drawings scoped via feed');
  assert.ok(page.includes('forcedTimeframe={timeframe}'), 'replay timeframe locked to session');
  // Manual replay uses the same reusable Terminal chart (legacy bespoke chart gone).
  assert.ok(!page.includes('<div className="btv-chart" ref={containerRef} />'), 'legacy manual chart element removed');
  assert.ok(!page.includes('createChart('), 'no bespoke lightweight-charts setup left in Backtest');
  assert.ok(page.includes('onTimeframeRequest={strategyMode ? null : changeTimeframe}'), 'chart toolbar switches replay timeframe');
  assert.ok(page.includes('position={primaryPosition}'), 'manual open-position Entry/SL/TP overlay wired');
  assert.ok(page.includes("'Back to session summary'") && page.includes("'Back to strategy results'"), 'replay back button lives in the right rail');
  assert.ok(!page.includes('btv-topbar'), 'replay header row removed (both modes use the Terminal chart toolbar)');
  assert.ok(page.includes('btv-strategy-bar'), 'strategy trade picker lives in the footer');
  assert.ok(page.includes('strategyMode ? initialStrategyView(candleData, trades) : null'), 'strategy chart opens in a normal view at the first trade');
  assert.ok(page.includes('function initialStrategyView(candles, trades)'), 'normal-view range helper present');
  assert.ok(page.includes('onUpdateProtection={strategyMode ? null : updatePrimaryProtection}'), 'draggable SL/TP saves to replay position');
  assert.ok(page.includes('onClosePosition={strategyMode ? null : closePrimaryPosition}'), 'Entry x closes replay position');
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

test('ScanrChart SL/TP pills are self-contained (positioned at the right axis)', () => {
  const css = read('frontend/src/components/chart/ScanrChart.css');
  assert.ok(css.includes('.sc-chart .term-level-row {\n  position: absolute; left: 0; right: 0; top: 0; z-index: 7;\n  display: none;'), 'level rows absolutely positioned + hidden until placed');
  assert.ok(css.includes('.sc-chart .term-level-pill {\n  position: absolute; top: 50%; right: 64px;'), 'level pill anchored to the right');
  assert.ok(css.includes('.sc-chart .term-level-pill.sl { border-color: rgba(244, 73, 95, .72); }'), 'SL pill colour');
  assert.ok(css.includes('.sc-chart .term-level-pill.tp { border-color: rgba(34, 197, 133, .72); }'), 'TP pill colour');
});

test('indicators popup keeps the redesigned chip tabs + round add buttons', () => {
  const css = read('frontend/src/components/chart/ScanrChart.css');
  assert.ok(css.includes('.sc-ind-chips') || css.includes('.sc-ind-chip'), 'category chip strip present');
  assert.ok(css.includes('.sc-ind-chip.active'), 'active chip style present');
  assert.ok(css.includes('.sc-draw-modal'), 'drawing tools sheet styles present');
  // Phones: full-screen portalled sheets, no content-visibility skip on rows.
  assert.ok(css.includes('.sc-chart.sc-ind-portal'), 'indicator sheet portal wrapper');
  assert.ok(css.includes('.sc-chart.sc-draw-portal'), 'drawing sheet portal wrapper');
  assert.ok(!/\.sc-ind-row \{[^}]*content-visibility/.test(css), 'indicator rows never skip paint');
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
