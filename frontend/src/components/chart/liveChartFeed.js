// Live candle feed adapter for ScanrChart (see chartFeed.js for the
// interface). Wraps the existing venue loaders in chartData.js:
// Binance futures/spot (+demo), Bybit (+demo), backend Yahoo forex feed.
// Used by Terminal (live/demo/forex), Challenge, and grid setup pages —
// the chart component and behaviour are identical, only this feed differs.

import { fetchInitialCandles, pollLatestCandles } from './chartData';

/** Loaders bound to a venue; also used for legacy-prop feeds. */
export const liveLoaders = {
  loadCandles: ({ exchange, category, testnet, symbol, timeframe, count, before = null }) => fetchInitialCandles({
    exchange, category, testnet, symbol, timeframe, count, before,
  }),
  pollLatest: ({ exchange, category, testnet, symbol, timeframe, limit }) => pollLatestCandles({
    exchange, category, testnet, symbol, timeframe, limit,
  }),
};

/**
 * Live feed: deep history + poll + older-history + comparison + alerts.
 * Memoise in the page: useMemo(() => createLiveFeed({...}), [exchange, ...])
 */
export function createLiveFeed({ exchange = 'bybit', category = 'linear', testnet = false, pollMs = 6000, drawingsScope = '' } = {}) {
  return {
    type: 'live',
    exchange,
    category,
    testnet: !!testnet,
    drawingsScope,
    pollMs,
    loadCandles: (args) => liveLoaders.loadCandles({ exchange, category, testnet: !!testnet, ...args }),
    pollLatest: (args) => liveLoaders.pollLatest({ exchange, category, testnet: !!testnet, ...args }),
  };
}
