# Scanr — UI Prototypes (design-v3)

High-fidelity, dependency-free prototypes for the redesigned Scanr Dashboard, Strategy Studio, Strategy Builder, Market Scanner, Backtesting and Trading Terminal.

Open them directly in a browser, or serve the folder:

```bash
cd design-v3
python -m http.server 4173
```

Then visit:

```
http://127.0.0.1:4173/                        (prototype launcher)
http://127.0.0.1:4173/dashboard.html          (portfolio, markets, positions)
http://127.0.0.1:4173/strategies.html         (strategy studio dashboard)
http://127.0.0.1:4173/scanner.html            (live market scanner board)
http://127.0.0.1:4173/backtesting.html        (replay hub, workspace, strategy results)
http://127.0.0.1:4173/strategy-builder.html    (vertical block builder)
http://127.0.0.1:4173/strategy-builder-v2.html (freeform node canvas)
http://127.0.0.1:4173/trading-terminal.html    (chart-first trading terminal)
```

## Files

| File | Purpose |
|---|---|
| `index.html` | Prototype launcher linking every design-v3 screen |
| `dashboard.html` | Dashboard shell: metrics, portfolio chart, allocation, positions, markets, shortcuts |
| `dashboard.css` | Dashboard layout, portfolio chart, donut allocation, tables, market pulse and responsive rules |
| `dashboard.js` | Portfolio ranges, live market ticks, position tables, clock, refresh and quick actions |
| `minimal.css` | Calm layer loaded last: fewer metrics, more whitespace, progressive disclosure on every screen |
| `strategies.html` | Strategy studio shell: hero, signal preview, saved strategies, modals |
| `strategies.css` | Studio hero, strategy cards, equity previews, toolbar and modal styles |
| `strategies.js` | Strategy data, favourites, search/filter/sort, equity canvases, backtest and AI previews |
| `scanner.html` | Scanner shell: heading, summary strip, command bar, filters, grid and coin modal |
| `scanner.css` | Scanner layout, market cards, sparkline chrome, filters and detail modal styles |
| `scanner.js` | Demo market feed, live ticks, canvas charts, search/add, sort, filters, drag reorder, watchlist |
| `icons/` | Local coin logos used by scanner cards, search and the detail modal |
| `backtesting.html` | Backtesting hub, replay workspace, strategy results, wizard and action modals |
| `backtesting.css` | Session cards, replay chart and controls, order ticket, result layouts, wizard |
| `backtesting.js` | Session data, filters, wizard, replay playback, paper trading, charts and strategy results |
| `strategy-builder.html` | Page structure, canvas shell, modals, and app chrome |
| `strategy-builder.css` | Complete visual system, animations, and responsive layout |
| `strategy-builder.js` | Block catalog, drag/drop, modals, live preview, validation, and interactions |
| `strategy-builder-v2.html` | Freeform canvas page: node library, canvas shell, inspector, node picker |
| `strategy-builder-v2.css` | Canvas, node, port, wire, minimap and inspector styles |
| `strategy-builder-v2.js` | Node catalog, pan/zoom, drag, connections, undo, minimap, test run |
| `trading-terminal.html` | Terminal shell: market strip, chart, collapsible tray, order sidebar, modals |
| `trading-terminal.css` | Terminal layout, chart chrome, tray tables, assets, and order ticket styles |
| `trading-terminal.js` | Canvas chart, simulated feed, order math, positions, alerts, autopilot |

No build step, no framework, no external JS libraries. Fonts and icons load from CDN.

## What is improved

### Visual system

- Pure black page and canvas (`#000000`) with a subtle dot grid.
- Neutral `#0c0c0d` card surfaces for clear separation without blue-tinted panels.
- Stronger hierarchy: one compact toolbar with the strategy name and small actions, then a three-column workspace.
- The header is deliberately short so the canvas and blocks get most of the screen.
- Consistent 8–16px spacing, rounded 10–18px surfaces, hairline borders, and soft shadows.
- Colour meaning:
  - Blue = IF / primary actions
  - Violet = filters and AI
  - Amber = ELSE IF / exits / risk
  - Green = long / valid
  - Red = short / destructive
- Sora for headings, Manrope for UI, IBM Plex Mono for values.
- Readable secondary type: text labels are lifted to roughly 9–10px and the muted/dim greys are lightened for contrast on the black surfaces.

### Block library

- Searchable, collapsible categories with counts.
- Category pills for quick filtering.
- Draggable block chips with icon tiles, descriptions, and a hover `+` action.
- Clear empty states and a library tip footer.

### Canvas

- Vertical flow: **Filters → IF / ELSE IF / ELSE → Exit conditions**.
- Animated connectors with a pulsing node.
- Branch cards with count pills, branch labels, and clear section labels.
- Block rows with drag handles, summaries, hover edit/remove actions, and AND/OR join toggles.
- Drop zones highlight, glow, and scale while dragging.
- Empty zones show a friendly drop prompt and a “browse blocks” shortcut.
- Add ELSE IF / ELSE directly from the canvas.

### Block editor modal

- Sticky header and footer, scrollable body, fits the viewport.
- Rich field types:
  - Text inputs with suffixes
  - Styled selects
  - Segmented controls (Long/Short, %/USDT, direction)
  - Sliders with live value badges
  - Toggle switches
  - Help text
- **Live preview** updates as fields change.
- Enter Position shows a dedicated margin / notional / SL / TP preview.
- Staggered field entrance animation.
- Delete block, Cancel, and Apply changes actions.

### Drag & drop UX

- Drag from the library to any valid zone.
- Drag a block row to move it between compatible zones.
- Active drop zone highlight + glow.
- Invalid destinations are rejected with a toast.
- New blocks animate in and scroll into view.
- Removed blocks animate out.

### Additional UX

- “Where should this block go?” destination picker when clicking a library block.
- Compatible block picker when clicking an empty zone or Add condition/action.
- Strategy health ring with validation checklist.
- Live risk preview (direction, margin, leverage, SL, TP, R:R).
- Plain-English strategy preview modal.
- Save state (“Saving… → Saved”) and toast feedback.
- Keyboard support: `/` focuses search, Enter/Space opens blocks, Escape closes modals.
- Responsive layout: inspector hides on smaller screens, library stacks above the canvas, modals become full-width.

## Live React port

The authenticated app's Strategy Builder (`frontend/src/pages/Strategy.jsx` + `Strategy.css`) now uses this layout: the same compact toolbar, searchable block library with category pills, calm canvas zones and the right-hand health / risk / validation inspector. The health checks are derived read-only from the canvas (`Entry action`, `Entry trigger`, `Risk management`, `Markets`); save/load/delete, drag-and-drop, the block edit modal, backtesting and Pine export are unchanged. The destination picker is a centered dialog on desktop and a bottom sheet on mobile, and `/` focuses the block search.

The app palette now uses `#000000` for the page and `#0c0c0d` for surfaces (`frontend/src/theme.css`, `frontend/src/scanrApp.css`). The live app does not load `minimal.css`; that layer remains prototype-only.

## Canvas builder (v2)

`strategy-builder-v2.html` is a separate make.com / n8n-style node canvas. It reuses the v3 visual system and node catalog but replaces the vertical lanes with an infinite freeform graph.

### Canvas

- Pannable, zoomable infinite world (4000×3000) with a dot grid.
- Scroll to zoom around the cursor, drag empty space to pan, Space + drag to pan from anywhere.
- Zoom controls with a live percentage and fit-view.
- Live minimap with node silhouettes and a draggable viewport indicator.
- Nodes snap to whole pixels while dragging; wires follow in real time.
- Auto layout (left-to-right layered) and one-click fit.

### Nodes and wires

- 18 nodes across Triggers, Indicators, Logic, Actions, Risk and Filters.
- Drag from the library onto the canvas, or click to place at the centre.
- Drag from an output port to an input port to connect; valid targets glow green.
- Inputs accept one wire (new connections replace the old one); outputs fan out.
- Self-connections, duplicates and cycles are rejected with a toast.
- Click a wire to remove it; Delete removes the selected node and its wires.

### Editing

- Inspector panel for the selected node with text, number, select, segmented and slider fields.
- Live node summary updates as fields change.
- Strategy health overview when nothing is selected (trigger, entry, stop, target checks).
- Keyboard: `/` search, `Ctrl/Cmd+Z` undo, `Shift+Ctrl/Cmd+Z` redo, `Esc` deselect, `Delete` remove.
- Undo/redo history, clear canvas, add-node picker modal.
- Test run animates execution through the graph in topological order.
- Responsive: the inspector becomes a slide-over drawer below 1320px.

## Minimal pass

The dense prototype screens now load `minimal.css` last. It follows the patterns used by minimal trading dashboards: headline numbers above the fold, one primary action per panel, generous whitespace, and progressive disclosure of secondary analytics.

- **Dashboard:** keeps portfolio performance, open positions and a four-market watchlist. Removes the metric-card row, allocation donut, quick-action grid, market stats, duplicate footers and table columns.
- **Scanner:** removes the six-stat overview, auto-refresh/reset controls, card scores, volume labels, venue badges, density control and extra filter chips. Cards are larger with clean full-height charts.
- **Terminal:** removes the scan chip, mark/funding/volume stats, setup badge, indicator chips, ticket tabs, order presets, margin mode, reduce-only and the long summary. The ticket is now symbol → side → order type → amount → leverage → SL/TP → place order.
- **Strategies:** the decorative signal preview and duplicate card metadata are removed; cards keep the name, one chart, timeframe/drawdown and the two core actions.
- **Backtesting:** summary cards, mode note, status chips, mode pills, drawdown/diagnostic charts and run history are folded away. Sessions show balance and P&L; the strategy result keeps one full-width equity curve and the essentials.
- **Strategy builder:** library descriptions, the footer tip and the inspector “Pro tip” are hidden so the block names and the canvas lead.

The layer is intentionally reversible: remove the `minimal.css` link from a page to restore the fuller version.

## Dashboard

`dashboard.html` is the daily landing view. It keeps the live dashboard's content — balances, markets, positions and quick actions — and rebuilds it around a large portfolio performance panel.

### Layout

- **Header:** greeting, Binance demo account chip, refresh and Open terminal.
- **Metrics:** total equity, open P&L, available margin and active strategies.
- **Portfolio:** 1D / 7D / 30D / 1Y equity chart with drawn axes, start baseline, available/margin footer and a simulated badge.
- **Allocation:** donut with the largest holdings and per-asset values.
- **Quick actions:** Scanner, Terminal, Strategies, Backtesting and Challenges.
- **Positions & orders:** Futures, Open orders and Spot tables with coin logos, side pills, entries, marks and P&L.
- **Market pulse:** BTC dominance, market cap, Fear & Greed bar, Majors/Gainers lists with live sparklines.

### Interactions

- Range chips redraw the portfolio chart and change the period return.
- Position and market tabs swap their tables/lists.
- Market prices tick every six seconds; open P&L and futures marks update with them.
- Refresh animates, refreshes market prices and confirms with a toast.
- The topbar clock updates every second.
- Quick action cards link into the Scanner, Terminal, Strategies and Backtesting prototypes.

## Strategy studio

`strategies.html` is the landing page for saved strategies. It keeps the live page's content — hero, signal preview, recently created strategies, search and create — but rebuilds the hierarchy and cards in the design-v3 system.

### Layout

- **Hero:** headline with gradient second line, primary "Build your own strategy", secondary "Build with AI", and the paper-trading/backtest notes.
- **Signal preview:** simulated SOLUSDT 4H signal with a score ring, glow sparkline, long-signal footer and 7D ROI chip.
- **Section head:** live count, search, and a primary "Create new strategy" action.
- **Toolbar:** All / Favorites / Backtested / Needs backtest chips with live counts, plus result count and sort.
- **Strategy cards:** saved-strategy kicker, favourite star, name, created/pairs/timeframe meta, an equity preview (or a clean empty state), four stats and a footer with Open builder / Backtest.
- **Modals:** backtest preview with an equity curve and six metrics; AI draft composer with example prompts and generated draft rules.
- **Empty state:** shown when search or filters have no matches, with one-click reset.

### Interactions

- Star strategies to add them to Favorites; the choice persists in `localStorage`.
- Search across name, timeframe, pairs and created date; filter by backtest state; sort by recency, name, drawdown or trades/day.
- Click a performance panel, the card, or Backtest to open the simulated backtest preview.
- "Build with AI" opens the composer, fills example prompts, and turns a prompt into draft IF / EXIT / RISK rules.
- `/` focuses search; `Esc` closes the open modal.
- Cards and hero redraw their canvas curves on resize.

## Backtesting

`backtesting.html` contains three connected views in the same shell: the session hub, the replay workspace and the saved-strategy backtest.

### Hub

- **Mode cards:** Manual replay and Strategy replay, plus a virtual-funds note.
- **Summary:** total sessions, completed sessions, simulated trades and aggregate P&L.
- **Sessions:** status chips, search, pair filter, sort and 3/2/1-column session cards with equity sparklines, balance, net P&L, ROI and win rate.
- **Session actions:** open, rename, duplicate and delete, with rename/delete confirmation modals.
- **Create wizard:** three steps — mode, market, review — with session name, symbol, timeframe, historical start, starting balance and a virtual-funds confirmation.

### Replay workspace

- **Header/stats:** session title, mode and status pills, Reset/End session, plus balance, equity, net P&L, ROI, win rate and trade count.
- **Chart:** candle canvas with EMA 50, volume, last-price tag, entry line for an open position, hover OHLC legend and revealed/hidden candle count.
- **Playback:** back/step/play/forward, scrubbable range, date readout, progress and 1×/2×/5×/10× speeds.
- **Paper trading:** long/short, size, leverage presets, optional SL/TP, notional/margin/fee/max-loss summary, market entry, live P&L and manual close. Stops and targets are checked against each revealed candle.
- **Dock:** closed trades, session facts and a notes journal.

### Strategy backtest

- **Configuration:** strategy, symbol, timeframe, dates, balance, sizing, size, leverage, costs, daily guardrails, ambiguous-candle policy and entry-candle stop skipping.
- **Results:** eight headline stats, equity and drawdown curves, stop diagnostics, tight-stop warning, rules snapshot and a recent-trades table.
- **Run flow:** progress state, completed result, toast, and a run-history list that reloads previous runs.

## Market scanner

`scanner.html` rebuilds the live market board in the design-v3 language. It keeps the working scanner flow — search and add markets, per-card timeframes, watchlist, sort and a coin detail chart — and gives the board a much stronger hierarchy.

### Layout

- **Heading:** compact title, live auto-refresh state, board count and small Reset / Rescan actions.
- **Overview strip:** advancing, declining, market breadth with a two-tone bar, top gainer, top loser and watchlist count.
- **Command bar:** symbol search with a timeframe picker inside the dropdown, sort, line/candle toggle and three card densities.
- **Filters:** All markets, Watchlist, Gainers, Losers and High volatility, each with a live count.
- **Card grid:** 3/4/5-column densities with responsive fallbacks. Each card carries a real coin logo, symbol, timeframe selector, scan score, price, 24h change, volume, and a full-height price + volume canvas that runs to the card edge. Logos live in `icons/` with a letter fallback if an image fails.
- **Detail modal:** large price/EMA/volume chart with timeframe tabs, eight stats, a plain-language signal explanation, watch toggle and a link to the trading terminal.
- **Empty states:** separate copy for an empty board and a filter with no matches.

### Interactions

- Add a symbol from search at the selected timeframe; duplicates and the 35-card cap are guarded.
- Switch a card's timeframe in place; changing it in the modal updates the card too.
- Star a symbol to add it to the watchlist, with counts and the Watchlist filter updating immediately.
- Drag cards to reorder while the manual sort is active (drag is disabled for computed sorts).
- Line/candle toggle and density changes redraw every card canvas immediately.
- `Rescan now` nudges the whole board, plays a sweep across the grid and confirms with a toast.
- Live feed nudges every visible market every 3 seconds; prices flash green/red and the overview recomputes.
- Keyboard: `/` focuses search, `Esc` closes search/modal, `Enter` opens a focused card.
- The board, watchlist, density, chart mode and sort persist in `localStorage`.

## Trading terminal

`trading-terminal.html` mirrors the live terminal's layout — market strip, chart + bottom tray on the left, and a tall order sidebar on the right — restyled with the design-v3 tokens. Account context, order ticket, positions, open orders, assets, alerts, autopilot, signal and AI panels are all interactive on a simulated feed.

### Layout

- **Market strip:** symbol picker, last price, 24h change, 24h volume, mark price and funding on wide screens, plus the account switcher and Manage link.
- **Chart:** canvas candlesticks with EMA 20/50, volume, crosshair with OHLC readout, six timeframes, a live-ticking last candle, scan/setup badges, and entry/SL/TP levels for the active position. Off-screen TP/SL levels become compact edge markers so candles keep the full chart height.
- **Bottom tray:** Positions, Open orders, Assets, Autopilot and Alerts. It starts collapsed like the live page and expands when a tab is clicked or via the chevron.
- **Order sidebar:** Trade / Signal / AI Analysis tabs, then the full ticket — symbol field, available balance with LIVE/DEMO badge, Long/Short, Limit/Market, price with Mid, USDT cost with 25/50/75/100% sizing, leverage, SL/TP with `$`/`PnL` modes, reduce-only, margin mode, and a cost/margin/max-loss/profit/R:R/liquidation summary.
- **Scanr layer:** the scanner score and setup sit in the strip/chart header, while the Signal tab provides entry/SL/TP levels and the AI tab can analyse and prefill the ticket.

### Interactions

- Place a market order to open a position, or a limit order to add to the tray; counts and the tray update.
- Switch symbols from the strip picker or the sidebar symbol field; sides and bracket levels follow the selected market's signal.
- Close or modify a position with confirmation and SL/TP direction validation.
- Add/delete price alerts, stop autopilot, cancel resting orders, and view wallet assets.
- Switch accounts, timeframes and indicators; live prices update PnL, the chart and the summary.
- Keyboard: `Ctrl/Cmd+Enter` places an order, `B`/`S` switch side, `/` opens market search, `Esc` closes overlays.
- Responsive: the order sidebar stacks below 900px, the tray stays collapsible, and the ticket keeps a sticky submit button.

## Block catalog

The prototype includes the main builder blocks:

- **Indicators:** RSI, RSI Cross, MACD Cross, MACD Histogram, MA Cross, Price vs MA, Bollinger Bands, Volume Spike, ATR, Stochastic, ADX, Supertrend, VWAP, Stochastic RSI, CCI, Williams %R, MFI, OBV, Parabolic SAR
- **Filters:** 4H Trend, Multi-Timeframe Trend, Trading Hours (with timezone), Day of Week
- **Price Action:** Candle Pattern, Near Support, Near Resistance, Higher High, Lower Low
- **Actions:** Enter Position, Exit Position, Send Alert Only, TradingView Signal

## Porting notes for React

- The `BLOCKS` object maps cleanly to a typed block registry.
- The state shape is:
  ```js
  {
    filters: [],
    branches: [
      { id, type: 'if' | 'elseif' | 'else', label, conditions: [], actions: [] }
    ],
    exits: []
  }
  ```
- Each block instance is `{ id, type, params, operator }`.
- The field renderer can become a shared `<BlockField>` component.
- The destination picker, block picker, and edit modal can become reusable modals.
- Drag/drop can be ported to a library such as `dnd-kit` for pointer/touch support while keeping the same visual states.

### Canvas builder (v2)

- The graph state is `{ nodes: [{ id, type, x, y, params }], edges: [{ id, from: { nodeId, port }, to: { nodeId, port } }], pan, zoom }`.
- React Flow (`@xyflow/react`) maps almost 1:1: nodes with `position`, edges with source/target handles, `onConnect`, `onNodesChange`, and a background/minimap/controls plugin set. Keep the custom node card, port styling and inspector panel.
- If staying custom, port `screenToWorld`, `zoomAt`, `portPosition` and `edgePath` into a `useCanvas` hook; the rest is React state.
- The vertical builder and this canvas builder share the same node catalog, so the registry can be extracted to one module and rendered by either layout.

### Dashboard

- The live dashboard is already a selector over `dashboard/summary`, `dashboard/markets` and tab endpoints. Keep those calls; the prototype's data is local so the layout can be ported without new APIs.
- The portfolio chart needs an equity series. If the backend does not expose one yet, use the balance/position history or aggregate the last 30 days of closed P&L from the backtest/session data.
- Allocation is derived from the connected balance's coin values; keep the donut percentages as a pure selector so it updates with the same refresh that updates total equity.
- Positions, orders and spot tabs map directly to the existing `futures-positions`, `orders` and `spot-assets` endpoints.
- Keep the market ticker on the existing 15s balance / 60s market polling cadence; the six-second prototype tick is only for demonstrating the live states.
- Quick actions are links to the existing routes; the Challenges route is already present.
- The topbar clock and refresh button are independent of market polling.

### Strategy studio

- The studio is a selector over the existing strategies collection: keep `name`, `createdAt`, `pairs`, `timeframe`, `tradesPerDay`, `maxDrawdown` and the latest backtest summary.
- Add `favorite` and a cached `lastBacktest` snapshot to the strategy document; the card only needs the equity tail (30–40 points) plus net return and drawdown.
- Search/sort/filter are pure client-side selectors; persist the last filter and sort as view preferences.
- The hero signal is the same scanner signal payload used by the terminal. The score ring reads `scanScore`; the sparkline is a price tail, not a backtest curve.
- Backtest preview should navigate to the real Backtest route in React rather than recreating the full result view; the modal is only for a quick summary.
- The AI composer should post the prompt to the existing AI analysis endpoint and open the builder with the returned draft, mirroring `useAiAnalysis`.
- Keep the card action split: Open builder goes to the strategy editor, Backtest goes to the backtest runner with the strategy preselected.

### Backtesting

- Split this into the app's three real states: `/backtest` (hub), `/backtest/:sessionId` (replay) and the strategy mode. Keep the existing session API; the prototype's data layer is local only.
- The create wizard maps to the existing `CreateWizard` fields and validation. Reuse the same `sessions` query and optimistic rename/duplicate/delete actions.
- The replay chart should stay on `lightweight-charts` in React: the prototype's candle canvas is a visual reference for the toolbar, legend, price tag and entry line, not a replacement for the charting library.
- Paper orders already exist in the backend replay session model; bind the order ticket to those endpoints instead of the in-memory position. Keep the SL/TP hit checks in the candle-advance loop.
- Playback state is `{ cursor, speed, playing }` over a fully loaded candle array. Scrubbing should pause playback, then set the cursor; never reset the range before reading the new value (a real bug fixed here).
- Strategy results map to the existing `StrategyBacktest` run documents and diagnostics (`avgStopDistancePct`, `entryBarStops`, `ambiguousExits`, `gapExits`). Keep the warning when entry-bar stops are high.
- Run history is a list of backtest run summaries; clicking a row should load that run without overwriting the config form.

### Market scanner

- State is `{ cards: [{ id, symbol, timeframe }], watchlist: Set<symbol>, density, priceType, sort, filter }`. Cards are the only persisted structural state; prices come from the market feed.
- The demo series generator is throwaway. In React, keep `dataMap[symbol:timeframe]` fed by the existing kline fetch (200 candles) and reuse the card memoization already in `CoinCell`.
- The card canvas renderer can stay as a `drawCell`-style helper, or move to `lightweight-charts` for the modal only; cards should keep the cheap canvas preview.
- The summary strip, filters and board counts are pure selectors over `cards + watchlist + quotes`, so they map to `useMemo` values rather than new endpoints.
- Sparkline/candle state and density are view preferences; persist them with the existing settings document (`scannerCards`, `priceType`, `activeSort`) and add `density` next to them.
- Keep the modal's timeframe control wired to the same `updateCardTimeframe` action so card and detail never diverge.

### Trading terminal

- Keep the live page's structure: full-width market strip, then a `1fr / 376px` grid with the chart + collapsible tray on the left and the order sidebar spanning the full height.
- The tray is collapsed by default; clicking a tab expands it and clicking the chevron toggles it, matching the live `bottomOpen` state.
- The chart is a plain canvas renderer. For the React port, either keep it behind a `useChart` hook (fastest path, same visuals) or swap in `lightweight-charts` and re-add the entry/SL/TP price lines.
- Replace `state.live` + the `tick()` interval with the existing ticker/kline socket. The ticket math (`qty`, margin, max loss/profit, liq, R:R) is isolated in `updateTicket` and can become a `useOrderMath` hook.
- Positions, orders, assets, alerts and autopilot already exist as React components/hooks; wire the prototype's actions to those endpoints instead of the in-memory state.
- The signal and AI tabs map to the scanner signal payload and `useAiAnalysis`; both only prefill the ticket.
- The symbol field, $ / PnL bracket modes and live/demo badge map to the existing `OrderForm` logic.

## Scope

This is a UI/UX prototype. It does not persist strategies or connect to the backend. Market data, positions, orders and alerts in the terminal are simulated locally; the visual states and interactions are intended as the reference for the React implementation.
