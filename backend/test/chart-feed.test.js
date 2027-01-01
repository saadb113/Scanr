const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const feedModule = () => import(pathToFileURL(path.join(root, 'frontend/src/components/chart/chartFeed.js')).href);

const fakeLoaders = {
  loadCandles: async (args) => ({ candles: [{ time: 1, open: 1, high: 1, low: 1, close: 1, volume: 1 }], hasMore: false, args }),
  pollLatest: async () => [],
};

test('feed factories: capabilities gate alerts/comparison/older per type', async () => {
  const { createStaticFeed, createReplayFeed, createCustomFeed, resolveChartFeed } = await feedModule();
  const candles = [{ time: 1, open: 1, high: 2, low: 1, close: 2, volume: 3 }];

  const stat = resolveChartFeed({ feed: createStaticFeed(candles, { drawingsScope: 'BT' }) }, fakeLoaders);
  assert.equal(stat.type, 'static');
  assert.deepEqual(stat.capabilities, { live: false, olderHistory: false, comparison: false, alerts: false });
  assert.equal(stat.candles, candles);
  assert.equal(stat.drawingsScope, 'BT');
  assert.equal(stat.loadCandles, null);

  const replay = resolveChartFeed({ feed: createReplayFeed(candles) }, fakeLoaders);
  assert.equal(replay.type, 'replay');
  assert.equal(replay.capabilities.alerts, false);
  assert.match(replay.emptyMessage, /backtest/);

  // Custom feeds opt in explicitly; alerts/comparison default off.
  const custom = resolveChartFeed({
    feed: createCustomFeed({ loadCandles: async () => ({ candles, hasMore: true }) }),
  }, fakeLoaders);
  assert.equal(custom.type, 'custom');
  assert.equal(custom.capabilities.alerts, false);
  assert.equal(custom.capabilities.comparison, false);
  assert.equal(custom.capabilities.olderHistory, true);
  const optedIn = resolveChartFeed({
    feed: createCustomFeed({ loadCandles: async () => ({ candles }), capabilities: { alerts: true } }),
  }, fakeLoaders);
  assert.equal(optedIn.capabilities.alerts, true);

  assert.throws(() => createStaticFeed('nope'), /candles must be an array/);
  assert.throws(() => createCustomFeed({}), /loadCandles/);
  assert.throws(() => resolveChartFeed({ feed: { type: 'bogus', candles } }, fakeLoaders), /unknown type/);
  assert.throws(() => resolveChartFeed({ feed: { type: 'custom' } }, fakeLoaders), /candles\[\] or loadCandles/);
});

test('legacy props normalise into equivalent feeds (back-compat)', async () => {
  const { resolveChartFeed } = await feedModule();
  const live = resolveChartFeed({ exchange: 'binance', category: 'spot', testnet: true }, fakeLoaders);
  assert.equal(live.type, 'live');
  assert.equal(live.exchange, 'binance');
  assert.equal(live.category, 'spot');
  assert.equal(live.testnet, true);
  assert.deepEqual(live.capabilities, { live: true, olderHistory: true, comparison: true, alerts: true });
  assert.equal(live.pollMs, 6000);
  // Loaders are venue-bound: caller args pass through with venue injected.
  const res = await live.loadCandles({ symbol: 'BTCUSDT', timeframe: '1h', count: 10 });
  assert.equal(res.args.exchange, 'binance');
  assert.equal(res.args.symbol, 'BTCUSDT');

  const candles = [{ time: 5, open: 1, high: 1, low: 1, close: 1, volume: 0 }];
  const stat = resolveChartFeed({ staticCandles: candles, exchange: 'oanda', drawingsScope: 'BT' }, fakeLoaders);
  assert.equal(stat.type, 'static');
  assert.equal(stat.exchange, 'oanda');
  assert.equal(stat.drawingsScope, 'BT');
  assert.equal(stat.capabilities.alerts, false);
});

test('feed key is type+venue, stable across rebuilt feed objects', async () => {
  const { createStaticFeed, resolveChartFeed } = await feedModule();
  const a = resolveChartFeed({ feed: createStaticFeed([], { exchange: 'binance' }) }, fakeLoaders);
  const b = resolveChartFeed({ feed: createStaticFeed([{ time: 1 }], { exchange: 'binance' }) }, fakeLoaders);
  assert.equal(a.key, b.key);
  const c = resolveChartFeed({ exchange: 'bybit' }, fakeLoaders);
  assert.notEqual(a.key, c.key);
});

test('ScanrChart consumes feeds; every page passes one', () => {
  const chart = read('frontend/src/components/chart/ScanrChart.jsx');
  assert.ok(chart.includes('resolveChartFeed'), 'feed resolution');
  assert.ok(chart.includes('feedRef.current.loadCandles'), 'loads via feed');
  assert.ok(chart.includes('feedRef.current.pollLatest'), 'polls via feed');
  assert.ok(chart.includes('feedRef.current.subscribe'), 'custom subscribe supported');
  assert.ok(chart.includes('capabilities.alerts'), 'alerts gated by feed');
  assert.ok(chart.includes('capabilities.comparison'), 'comparison gated by feed');
  assert.ok(chart.includes('capabilities.olderHistory'), 'older history gated by feed');
  assert.ok(!chart.includes('fetchInitialCandles'), 'no direct venue fetch in chart');
  assert.ok(!chart.includes('pollLatestCandles'), 'no direct venue poll in chart');

  const pages = {
    'frontend/src/pages/Terminal.jsx': 'createLiveFeed({ exchange, category',
    'frontend/src/pages/ChallengeDetail.jsx': 'CHALLENGE_CHART_FEED',
    'frontend/src/pages/Backtest.jsx': 'createReplayFeed(revealedCandles',
    'frontend/src/components/bots/GridSetupPage.jsx': 'SPOT_LIVE_FEED',
    'frontend/src/components/bots/ForexGridSetupPage.jsx': 'FOREX_LIVE_FEED',
    'frontend/src/components/bots/SpotGridDetail.jsx': 'SPOT_LIVE_FEED',
  };
  for (const [file, needle] of Object.entries(pages)) {
    const src = read(file);
    assert.ok(src.includes(needle), `${file} builds a feed`);
    assert.ok(/feed=\{/.test(src), `${file} passes feed prop`);
  }
  const backtest = read('frontend/src/pages/Backtest.jsx');
  assert.ok(!backtest.includes('staticCandles={revealedCandles}'), 'backtest migrated off legacy static prop');
  assert.ok(backtest.includes("drawingsScope: 'BT'"), 'backtest drawings scoped via feed');
});
