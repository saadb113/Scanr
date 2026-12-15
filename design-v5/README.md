# Scanr — Design v5 · “Aurora Glass”

A second full pass on Scanr's interface, built as a working static prototype: seven pages of HTML, CSS and JavaScript. No build step, no dependencies.

**Open `index.html`** in a browser. Everything else links from the floating navigation.

> v4 (“Obsidian”) is still in `../design-v4` for comparison. This folder is the current direction.

---

## 1. Why v5 exists

v4 was structurally sound but visually read as an enterprise admin dashboard: flat graphite cards, a fixed sidebar, hairline borders everywhere, a lime accent and one typeface. The feedback was that it looked a little old, and that was fair — none of the 2026 signals were there.

v5 keeps the information architecture and rebuilds the surface around what current trading and fintech products actually do:

| Reference | What it establishes | What v5 took |
|---|---|---|
| **Glassmorphism 2.0** (2026 trend reports) | Frosted layers over a colourful background, used selectively for depth — not full-screen glass. | A translucent navigation pill and glass cards over an aurora field. Text contrast checked on each surface. |
| **Bento layouts** | Asymmetric tiles of different sizes carry hierarchy without decoration. | Four stat tiles, one hero chart, unequal secondary columns; no uniform 3×2 grid. |
| **Massive editorial type** | One oversized headline gives the page a voice before the data. | 44px Geist headline with an italic Instrument Serif accent and a gradient fill. |
| **Photon / Axiom terminal reviews** | “Chart-first, clean, fast”; the winners remove chrome rather than add widgets. | The terminal is one stage: chart, depth, ticket, positions. The ticket's primary action stays visible. |
| **Hyperliquid** | Chart, book and order form share one screen. | The same single-view terminal, now inside a rounded glass stage. |

---

## 2. What is new compared with v4

- **Floating navigation** replaces the sidebar + top bar. One glass pill holds the brand, six tabs, search, theme and account.
- **Aurora canvas** — three large radial gradients behind everything, plus a fine dither so the glass has something to refract.
- **Glass system** — `rgba(255,255,255,.045–.10)` surfaces, 22px blur, a 1px light border and an inner top highlight. Depth comes from light instead of outlines.
- **Bento tiles** — the four stats are separate cards; the hero chart is 8/12 and the allocation 4/12; strategy performance is 7/5.
- **Iris → cyan gradient** is the only accent (actions, active tab, chart strokes, focus). Green and red remain strictly profit/loss.
- **Editorial type** — Geist at 44/450 with an Instrument Serif italic accent; Geist Mono for every figure.
- **Two work densities preserved** — calm overview pages, dense scanner and terminal.
- **Rounded work stages** — builder, backtest and terminal sit in a 24px-radius glass window with 18px margins, not against the screen edge.

---

## 3. Pages

| File | Job |
|---|---|
| `index.html` | Design guide: rationale, tokens, components, v4 → v5 comparison. |
| `dashboard.html` | Bento overview: four stat tiles, equity hero, allocation ring, positions, watchlist, strategy and daily P&L. |
| `scanner.html` | Card board matching the live app — symbol and per-card timeframe, 24h change, price, price + volume chart, watchlist/terminal actions, drag reorder, expand-to-detail. |
| `strategies.html` | Featured live strategy plus paper/paused/draft cards and a backtest ledger. |
| `strategy-builder.html` | Palette → canvas → inspector, inside a rounded work stage. |
| `backtesting.html` | Replay workspace: candles with entry/SL/TP, transport, results rail. |
| `trading-terminal.html` | Chart-first terminal: chart and ticket fill the screen height, depth beside them, positions collapsed to a dock that expands on demand. |

Shared: `styles.css` (tokens, shell, components, pages, light theme) and `app.js` (icons, charts, command palette, theme, clock, order book).

---

## 4. Foundations

**Colour**

| Token | Value | Role |
|---|---|---|
| Canvas | `#07070C` | Page |
| Glass | `rgba(255,255,255,.045–.10)` | Cards, nav |
| Iris | `#7A5CFF` | Gradient start |
| Cyan | `#3FD9F0` | Gradient end, focus |
| Up | `#3DDFA4` | Long / profit |
| Down | `#FF6B8A` | Short / loss |
| Text | `#F5F5FB` | Primary |
| Muted | `#A2A7BC` | Secondary |

**Type**

- Geist — display 44/450, title 14/550, body 14/400, label 10/500.
- Instrument Serif italic — one accent word per page, gradient-filled.
- Geist Mono — prices, sizes, P&L, axis labels; tabular figures, negative tracking.

**Shape**

- 28px cards, 24px work stages, 12px controls, 999px chips.
- Blur 22px on cards, 26px on the nav; a single inner highlight, no heavy shadow.

---

## 5. Working interactions

- ⌘K / Ctrl+K command palette, filtered and keyboard-driven.
- Light/dark theme, remembered between visits; charts re-render.
- Chart crosshair tooltips; gradient strokes; seeded, stable demo data.
- Scanner card board, favourite stars, search, filters, sort, timeframe controls and expand-to-detail.
- Builder block selection, palette hover, zoom strip, inspector tabs, switches.
- Terminal side tabs, size presets, generated order book, TP/SL summary row, leverage presets, collapse/expand positions dock, demo-order toast.
- Backtest transport and speed controls, tabbed results.
- Focus rings, keyboard-operable switches, `prefers-reduced-motion` support.

---

## 6. Porting to React

1. Copy the `:root` and `[data-theme="light"]` blocks into `frontend/src/theme.css`.
2. Replace `Layout.jsx` with the floating nav (`.topbar` + `.nav-tabs`); it is identical on all seven pages.
3. Extract `Card`, `Stat`, `Coin`, `Pill`, `Segmented`, `Field`, `Table` and `Stage` (the rounded workspace).
4. Split the terminal, backtest and builder routes with `React.lazy` while replacing their layouts.
5. Move the SVG chart renderers from `app.js` into `components/charts/` and feed them API data; they already accept plain arrays.
6. Keep the two density classes (`.page` for overview, `.term-shell` / `.bt-shell` / `.builder-shell` for workspaces).

---

## 7. Prototype limits

- Demo data only; nothing calls the API.
- Fonts come from Google Fonts (Geist, Geist Mono, Instrument Serif); offline the system fallback shifts metrics slightly.
- Order and replay controls toast; they do not trade.
- Mobile stacks to one column; a dedicated phone navigation is the next step if needed.

---

## 8. Files

```
design-v5/
├── index.html               design guide
├── dashboard.html           bento overview
├── scanner.html             market scanner
├── strategies.html          strategy library
├── strategy-builder.html    visual rule builder
├── backtesting.html         replay / backtest workspace
├── trading-terminal.html    chart + depth + ticket
├── styles.css               tokens, shell, components, pages, themes
├── app.js                   icons, charts, palette, theme, clock, book
└── README.md
```

Open `index.html`, or serve the folder:

```
cd design-v5
python -m http.server 8099
```
