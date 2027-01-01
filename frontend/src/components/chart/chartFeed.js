// ── ScanrChart data-feed interface ──────────────────────────────────────────
//
// ScanrChart is the ONE reusable chart component (indicators, drawings,
// settings, position pills, context menu — identical on every page). Pages
// differ only in where candles come from, expressed as a `feed` prop:
//
//   <ScanrChart symbol="BTCUSDT" feed={feed} ... />
//
// Feed shapes (build them with the factories below, memoise per page):
//
//   live    createLiveFeed({ exchange, category, testnet })   // liveChartFeed.js
//           Terminal / Challenge / grid setup. Deep history load, 6s poll,
//           scroll-left older history, comparison symbols, price alerts.
//   static  createStaticFeed(candles, { exchange, drawingsScope })
//           A fixed candle window (e.g. a finished backtest period). The
//           chart never fetches, polls, or loads older history.
//   replay  createReplayFeed(candles, { exchange, drawingsScope })
//           Like static, but the caller grows `candles` over time (strategy
//           backtest replay); the chart follows the revealed edge.
//   custom  createCustomFeed({ loadCandles, pollLatest?, subscribe?,
//                              capabilities?, exchange?, drawingsScope? })
//           Any dynamic source. Contract:
//             loadCandles({ symbol, timeframe, count, before })
//               → Promise<{ candles, hasMore }>   (before = unix seconds,
//                 asks for the block immediately older than that time)
//             pollLatest({ symbol, timeframe, limit }) → Promise<candles[]>
//             subscribe({ symbol, timeframe }, onCandles) → unsubscribe fn
//                 onCandles(candles[]) merges into the chart like a poll.
//           Candle = { time (unix s), open, high, low, close, volume }.
//
// Capabilities gate feed-dependent features (defaults per type, overridable
// on custom feeds): { live, olderHistory, comparison, alerts }.
// Price alerts default ON only for live feeds — a backtest/replay chart must
// never create real alerts. `disablePriceAlerts` prop still overrides.
//
// Legacy props (exchange/category/testnet/staticCandles/drawingsScope) keep
// working when no `feed` is passed; new pages should pass a feed. See
// README.md in this folder for copy-paste examples per page type.

export const FEED_TYPES = ['live', 'static', 'replay', 'custom'];

const DEFAULT_CAPABILITIES = {
  live: { live: true, olderHistory: true, comparison: true, alerts: true },
  static: { live: false, olderHistory: false, comparison: false, alerts: false },
  replay: { live: false, olderHistory: false, comparison: false, alerts: false },
  // Custom feeds opt in explicitly: unknown sources get no real alerts and
  // no comparison fetch unless the caller says the loader supports them.
  custom: { live: false, olderHistory: true, comparison: false, alerts: false },
};

function capabilitiesFor(type, overrides) {
  return { ...(DEFAULT_CAPABILITIES[type] || DEFAULT_CAPABILITIES.custom), ...(overrides || {}) };
}

function assertCandles(candles, factory) {
  if (!Array.isArray(candles)) throw new Error(`${factory}: candles must be an array`);
  return candles;
}

/** Fixed candle window; chart never fetches. */
export function createStaticFeed(candles, options = {}) {
  return {
    type: 'static',
    candles: assertCandles(candles, 'createStaticFeed'),
    exchange: options.exchange || 'binance',
    category: options.category || 'linear',
    testnet: !!options.testnet,
    drawingsScope: options.drawingsScope || '',
    emptyMessage: options.emptyMessage || 'No candles in this period',
    capabilities: capabilitiesFor('static', options.capabilities),
  };
}

/** Caller-grown candle window (backtest replay reveal). */
export function createReplayFeed(candles, options = {}) {
  return {
    ...createStaticFeed(candles, options),
    type: 'replay',
    emptyMessage: options.emptyMessage || 'No candles in this backtest period',
    capabilities: capabilitiesFor('replay', options.capabilities),
  };
}

/** Any dynamic source implementing the load/poll/subscribe contract. */
export function createCustomFeed(options = {}) {
  if (typeof options.loadCandles !== 'function' && !Array.isArray(options.candles)) {
    throw new Error('createCustomFeed: provide loadCandles() or a candles array');
  }
  return {
    type: 'custom',
    candles: Array.isArray(options.candles) ? options.candles : null,
    loadCandles: typeof options.loadCandles === 'function' ? options.loadCandles : null,
    pollLatest: typeof options.pollLatest === 'function' ? options.pollLatest : null,
    subscribe: typeof options.subscribe === 'function' ? options.subscribe : null,
    pollMs: Number(options.pollMs) > 0 ? Number(options.pollMs) : 6000,
    exchange: options.exchange || 'binance',
    category: options.category || 'linear',
    testnet: !!options.testnet,
    drawingsScope: options.drawingsScope || '',
    emptyMessage: options.emptyMessage || 'No candles available',
    capabilities: capabilitiesFor('custom', options.capabilities),
  };
}

/**
 * Normalise whatever the caller passed (feed object or legacy props) into
 * one descriptor ScanrChart consumes. `liveLoaders` binds the built-in
 * venue loaders for live feeds (injected so this module stays pure/testable).
 */
export function resolveChartFeed({ feed = null, staticCandles = null, exchange, category, testnet, drawingsScope = '' } = {}, liveLoaders = null) {
  if (feed) {
    if (!FEED_TYPES.includes(feed.type)) {
      throw new Error(`ScanrChart feed: unknown type "${feed.type}" — expected ${FEED_TYPES.join(', ')}`);
    }
    const supplied = Array.isArray(feed.candles);
    if (!supplied && typeof feed.loadCandles !== 'function') {
      throw new Error(`ScanrChart feed (${feed.type}): provide candles[] or loadCandles()`);
    }
    return {
      type: feed.type,
      candles: supplied ? feed.candles : null,
      loadCandles: feed.loadCandles || null,
      pollLatest: feed.pollLatest || null,
      subscribe: feed.subscribe || null,
      pollMs: Number(feed.pollMs) > 0 ? Number(feed.pollMs) : 6000,
      exchange: feed.exchange || exchange || 'bybit',
      category: feed.category || category || 'linear',
      testnet: feed.testnet ?? testnet ?? false,
      drawingsScope: feed.drawingsScope ?? drawingsScope ?? '',
      emptyMessage: feed.emptyMessage || 'No candles available',
      capabilities: capabilitiesFor(feed.type, feed.capabilities),
      // Stable identity for load effects: venue + type, not object identity
      // (callers may rebuild the feed object every render).
      key: `${feed.type}|${feed.exchange || exchange || ''}|${feed.category || category || ''}|${feed.testnet ?? testnet ?? false}`,
    };
  }
  // Legacy props → equivalent feed (back-compat for unmigrated callers).
  if (Array.isArray(staticCandles)) {
    return resolveChartFeed({
      feed: createStaticFeed(staticCandles, {
        exchange: exchange || 'binance', category, testnet, drawingsScope,
        emptyMessage: 'No candles in this backtest period',
      }),
    }, liveLoaders);
  }
  if (!liveLoaders) throw new Error('resolveChartFeed: liveLoaders required for live/legacy feeds');
  return resolveChartFeed({
    feed: {
      type: 'live',
      exchange: exchange || 'bybit',
      category: category || 'linear',
      testnet: !!testnet,
      drawingsScope,
      pollMs: 6000,
      loadCandles: (args) => liveLoaders.loadCandles({ exchange: exchange || 'bybit', category: category || 'linear', testnet: !!testnet, ...args }),
      pollLatest: (args) => liveLoaders.pollLatest({ exchange: exchange || 'bybit', category: category || 'linear', testnet: !!testnet, ...args }),
    },
  }, liveLoaders);
}
