# Scanr — Design v6 · “Ledger”

A third complete pass on Scanr’s interface, built as a working static prototype: seven pages of HTML, CSS and JavaScript. No build step, no dependencies.

**Open `index.html`.** Use the sun/moon button to switch between **Ink** (default) and **Paper**.

> v5 “Aurora Glass” is kept in `../design-v5`. v4 was removed at your request.

---

## 1. Why Ledger

v5 was good and current, but it looked like the 2026 trend pack: dark glass, purple aurora, gradient text, floating pill nav. v6 asks a different question — what if Scanr felt like a **financial publication** instead of a dashboard?

The reference set moved from crypto terminals to print and editorial product design:

| Reference | What it establishes | What v6 took |
|---|---|---|
| **Financial broadsheets** (FT, Bloomberg, Nikkei) | Authority comes from a masthead, ruled columns, small caps and one spot colour — not from effects. | Masthead, market tape, ruled tables, vermilion spot colour. |
| **Editorial product design** (Monocle, Stripe Press) | A serif display and generous leading make dense information feel considered. | Fraunces headlines and card titles over Geist Mono numbers. |
| **Print data tables** | Horizontal rules and tabular figures read faster than floating cards. | Ledger cells, row rules, no shadows on data. |
| **Terminal-first apps** (Photon, Axiom) | Execution screens should be quieter and denser than the overview. | The tape disappears on Builder, Backtest and Terminal; the workspace gains 36px back. |
| **2026 glass fatigue** | Glass and gradients are everywhere; warm, tactile surfaces stand out again. | Zero blur, zero gloss. Ink, paper, grain and a hairline. |

The result is deliberately less “crypto app”, more **desk you would trust with money**.

---

## 2. The system

### Two themes, one structure

- **Ink** (default): warm near-black `#14110D`, surfaces `#1B1712`, cream ink `#F4EDDF`.
- **Paper**: warm stock `#F2EDE3`, sheets `#FBF8F1`, black ink `#191510`.

Both use the same vermilion accent. Neither uses blur, transparency, gradients or glow.

### Colour

| Token | Ink | Paper | Role |
|---|---|---|---|
| Canvas | `#14110D` | `#F2EDE3` | Page |
| Surface | `#1B1712` | `#FBF8F1` | Cards, sheets |
| Ink | `#F4EDDF` | `#191510` | Primary text |
| Vermilion | `#FF5A36` | `#D0471F` | Active tab, rules, focus, links |
| Up | `#5BD99C` | `#0C7A55` | Long / profit |
| Down | `#FF7A6A` | `#B3261E` | Short / loss |
| Gold | `#C9A45E` | `#8E6C2A` | Allocation, secondary data |

Green and red never appear as decoration; vermilion never encodes profit or loss. That separation is the core of the system.

### Type

- **Fraunces** — page titles (50px), card titles (18px), strategy names. Optical serif, one italic word per page in vermilion.
- **Geist** — navigation, labels, body.
- **Geist Mono** — every price, size, P&L, axis label and market-tape value; tabular figures.

### Structure

- 12px radius on cards, 1px hairlines, no shadows.
- Each stat card carries a 24px vermilion rule at the top — a printer’s mark, not an icon.
- Tables are ruled, not boxed; the last row loses its rule.
- A masthead at the top, a live tape beneath it, then the page.
- Execution screens (Builder, Backtest, Terminal) hide the tape and sit in a ruled 12px stage.

---

## 3. Pages

| File | Job |
|---|---|
| `index.html` | Design guide: rationale, tokens, type, components, v5 → v6 comparison. |
| `dashboard.html` | Front page: portfolio figure, four ledger cells, ink equity curve, allocation ring, positions, watchlist, strategy ledger, daily P&L. |
| `scanner.html` | Master–detail scanning with ruled rows and a market sheet on the right. |
| `strategies.html` | Featured live strategy, paper/paused/draft cards, backtest ledger. |
| `strategy-builder.html` | Palette → canvas → inspector in a ruled workspace. |
| `backtesting.html` | Replay chart with entry/SL/TP, transport, results rail. |
| `trading-terminal.html` | Chart + depth + ticket + positions, with the buy action always visible. |

Shared: `styles.css`, `app.js` (icons, charts, command palette, theme, clock, tape, order book).

---

## 4. Interactions

- **Market tape** injected on every desk page; hidden on execution screens.
- **Theme** persists in `localStorage`; charts redraw with the new tokens.
- **⌘K / Ctrl+K** command palette with keyboard navigation.
- Chart crosshair tooltips; seeded data so layouts are stable.
- Scanner row selection, favourite stars, filters, timeframe.
- Builder block selection, palette, inspector tabs, switches.
- Terminal side tabs, size presets, generated depth, TP/SL sheet, demo-order toast.
- Backtest transport and speed, tabbed results.
- Focus rings, keyboard switches, reduced-motion support.

---

## 5. Porting to React

1. Move `:root` and `[data-theme="light"]` into `frontend/src/theme.css`; delete the old tokens.
2. Replace `Layout.jsx` with masthead + tabs + tape (the markup is identical on all desk pages).
3. Extract `Card`, `Stat`, `Coin`, `Pill`, `Segmented`, `Field`, `Table`, `Stage`.
4. Add the tape as a small component reading live tickers; drop it on the three execution routes.
5. Move the SVG chart renderers into `components/charts/`; they accept plain arrays.
6. Keep the `/login`, `/register` and marketing pages on the paper theme for continuity.

---

## 6. Prototype limits

- Demo data only; no API calls.
- Fonts from Google Fonts (Fraunces, Geist, Geist Mono); offline fallbacks shift metrics.
- The terminal and replay controls toast; they do not trade.
- Mobile stacks to one column; the masthead collapses.

---

## 7. Files

```
design-v6/
├── index.html               design guide
├── dashboard.html           front page
├── scanner.html             market scanner
├── strategies.html          strategy library
├── strategy-builder.html    visual rule builder
├── backtesting.html         replay / backtest workspace
├── trading-terminal.html    chart + depth + ticket
├── styles.css               tokens, masthead, tape, pages, themes
├── app.js                   icons, charts, palette, theme, clock, tape, book
└── README.md
```

Open `index.html`, or:

```
cd design-v6
python -m http.server 8099
```
