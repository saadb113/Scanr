# ScanrChart — reusable chart component

One chart everywhere: indicators, drawings, settings, position Entry/TP/SL
pills, alerts, context menu. Pages differ only in the **candle feed** passed
via the `feed` prop. Full interface docs live in `chartFeed.js`.

```jsx
import ScanrChart from '../components/chart/ScanrChart';
```

## Live page (Terminal, Challenge, grid setup)

```jsx
import { createLiveFeed } from '../components/chart/liveChartFeed';

// Memoise; venue changes reload the chart, symbol/timeframe are props.
const feed = useMemo(
  () => createLiveFeed({ exchange, category, testnet: false }),
  [exchange, category],
);
<ScanrChart symbol={symbol} feed={feed} position={pos}
  onUpdateProtection={...} onClosePosition={...} />
```

`exchange`: `binance` | `bybit` | `oanda`/`forex`; `category`: `linear` |
`spot` | `inverse` | `forex`. Deep history, 6s poll, scroll-left older
history, comparison symbols and price alerts are on.

## Fixed window (finished backtest, snapshot, report)

```jsx
import { createStaticFeed } from '../components/chart/chartFeed';
const feed = useMemo(
  () => createStaticFeed(candles, { exchange: 'binance', drawingsScope: 'BT' }),
  [candles],
);
<ScanrChart symbol="BTCUSDT" feed={feed} forcedTimeframe="4h"
  chartMarkers={markers} chartPriceLines={lines} />
```

Never fetches/polls; no live alerts; drawings scoped away from Terminal.

## Replay (caller reveals candles over time)

Same as static but `createReplayFeed(revealedCandles, {...})` — pass a
growing slice; the chart follows the revealed edge. Strategy backtest
View-on-chart works exactly this way.

## Custom dynamic source (any API / websocket / computed series)

```jsx
import { createCustomFeed } from '../components/chart/chartFeed';
const feed = useMemo(() => createCustomFeed({
  // Required. before = unix seconds; return the block older than it.
  loadCandles: async ({ symbol, timeframe, count, before }) => ({
    candles: await myApi.candles(symbol, timeframe, count, before),
    hasMore: true,
  }),
  // Optional: either poll…
  pollLatest: async ({ symbol, timeframe, limit }) => myApi.latest(symbol, timeframe, limit),
  pollMs: 5000,
  // …or push (return an unsubscribe function):
  // subscribe: ({ symbol, timeframe }, onCandles) => myWs.on(symbol, onCandles),
  capabilities: { alerts: false, comparison: false, olderHistory: true },
  drawingsScope: 'MYPAGE',
}), []);
<ScanrChart symbol={symbol} feed={feed} />
```

Candle shape: `{ time, open, high, low, close, volume }`, `time` in unix
**seconds**, sorted oldest → newest.

## Rules

- Memoise the feed (or hoist a constant feed to module scope). The chart
  keys reloads on feed type + venue, not object identity, so rebuilding is
  safe but wasteful.
- Alerts default **on only for live feeds**; `disablePriceAlerts` prop
  overrides either way. Never enable alerts on historical data.
- Give non-Terminal pages a `drawingsScope` so drawings don't mix with the
  Terminal's per-symbol drawings.
- Legacy props (`exchange`/`category`/`testnet`/`staticCandles`) still work
  and normalise into a feed — new pages should pass `feed` instead.

## Not yet migrated (intentionally)

- Manual backtest replay: own lightweight chart + order ticket with
  position handles wired to its series; migrating needs ticket rework.
- CoinDetail: TradingView widget (different product surface).
- Scanner `CoinChartModal`: small preview chart, not the full terminal UI.
