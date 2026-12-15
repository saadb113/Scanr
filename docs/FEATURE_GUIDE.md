# Scanr — Simple Feature Guide for Marketing

## What Scanr is

Scanr is an all-in-one crypto trading workspace.

It helps a user:

1. Find trade ideas across many coins.
2. Build trading rules without writing code.
3. Test those rules on past market data.
4. Practice trading before risking real money.
5. Connect to an exchange for live or paper trading.

**One-line pitch:**  
Scanr turns a trading idea into a testable strategy — and then into a trade — without code.

**Who it is for:**

- New traders who want to learn without risking money first.
- Experienced traders who want structure instead of watching charts all day.
- Strategy builders who do not want to learn programming.

---

## The problem Scanr solves

Most traders juggle several disconnected tools:

- A charting website to look for setups.
- A spreadsheet to track trades.
- A separate bot or automation platform.
- Manual notes to remember strategy rules.
- Guesswork before risking real money.

Scanr brings the whole workflow into one place: **scan → build → test → practice → trade → review.**

---

## Core features

### 1. Dashboard

A single overview of the account: balances, market conditions, open positions, and recent activity.

**Problem it solves:** The user does not have to jump between pages to understand what is happening.

---

### 2. Market Scanner

Scanr watches 100+ crypto coins at the same time and highlights coins with interesting signals, such as RSI, MACD, momentum, and divergences.

Think of it as a **radar for the crypto market**.

**Problem it solves:** A trader cannot manually watch hundreds of charts. The scanner narrows the market down to a shortlist.

---

### 3. Setup Finder

A stricter scanner that looks for higher-quality trade candidates using filters such as volume, volatility (ATR), trend alignment, and RSI.

**Problem it solves:** It reduces noise. Instead of showing everything that moves, it shows setups that pass specific conditions.

---

### 4. Trading Terminal

A trading screen where the user can connect an exchange, place orders, manage positions, and set stop loss / take profit.

Supported connections include Bybit and Binance Futures. It supports different order types and position-sizing methods.

**Problem it solves:** The user does not need to keep a separate exchange tab open while analysing or testing a strategy.

> Note: live trading depends on the user connecting their own exchange API keys.

---

### 5. Visual Strategy Builder

A drag-and-drop builder where users create trading strategies using blocks — similar to building with Lego.

Users can combine:

- Indicators such as RSI, MACD, moving averages, Bollinger Bands, ATR, Stochastic, ADX, Supertrend, Ichimoku, VWAP, CCI, MFI, OBV, and more.
- Filters such as trend, trading hours, day of the week, volume, and volatility.
- Actions such as **Enter Position**, exit rules, and alerts.
- IF / ELSE IF / ELSE logic.
- Long or short direction.
- Position size, leverage, stop loss, and take profit.
- Different timeframes for different parts of the strategy.

No coding is required.

It also includes:

- **Pine Script export** — send the strategy to TradingView’s Strategy Tester if the user wants to.
- **TradingView webhook alerts** — bring in signals from indicators Scanr does not have, with alert-only or automatic execution.

**Problem it solves:** Most strategy tools require programming or a specific coding language. Scanr lets a non-programmer turn an idea into exact rules.

---

### 6. Strategy Backtesting

#### What is backtesting, in simple words?

Backtesting is like a **flight simulator for trading strategies**.

Instead of risking real money, the user takes their strategy and runs it against past market data. The software asks:

> “If I had followed these exact rules over the last few months, what would have happened?”

Scanr shows the result as:

- Number of trades.
- Wins and losses.
- Win rate.
- Net profit or loss.
- Maximum drawdown (the worst decline).
- Fees and slippage.
- A list of every simulated trade.
- An equity curve showing how the account would have grown or fallen.
- The ability to open the trades on a replay chart and inspect entries, exits, stop losses, and take profits.

**Problem it solves:** Traders often test a strategy with real money and only then discover it does not work. Backtesting lets them find problems before risking capital.

#### Existing backtesting websites

| Tool | What it is | Typical limitation |
|---|---|---|
| **TradingView** | A popular charting platform with a Strategy Tester. | Custom strategies usually require writing Pine Script code. |
| **3Commas / Cryptohopper / Coinrule** | Trading automation platforms with strategy templates. | Backtesting is often limited, template-based, or tied to a paid plan. |
| **QuantConnect / Backtrader** | Powerful backtesting and quant platforms. | They are built for developers and require programming. |

#### What Scanr does differently

- The strategy is built **visually**, without code.
- The same rules can be **backtested** and then used for trading.
- Users can immediately inspect the simulated trades on a **replay chart**.
- The goal is not to be another generic charting site. The goal is to connect **idea → rules → test → practice → trade** in one workflow.

---

### 7. Manual Backtesting / Replay

This is a **time machine for practice trading**.

Scanr hides future candles and lets the user step through historical price action candle by candle. The user can buy, sell, set stop loss and take profit, and see how the paper account performs.

**Problem it solves:** New traders can practise decision-making in realistic market conditions without losing real money. Experienced traders can replay specific market situations.

---

### 8. AI Strategy Copilot

The user describes an idea in plain English, for example:

> “Buy when RSI is oversold and the 4-hour trend is bullish, with a 2% position and a 1:2 risk-reward.”

The AI turns that idea into a draft strategy using the visual builder blocks. The user can review, edit, and test it.

**Problem it solves:** Many people have trading ideas but do not know how to translate them into exact rules. The AI helps with the first draft.

---

### 9. Bots — Coming Soon

A dedicated Bots page is planned for running strategies automatically.

The planned workflow:

- Choose a saved strategy.
- Set risk limits.
- Start or stop the bot.
- Monitor scans, orders, and closed trades.

The current Bots page is a **prototype / coming soon**. It shows the intended control room, but live bot controls are not enabled yet.

**Problem it solves (future):** Users will be able to run a tested strategy 24/7 without watching charts.

---

### 10. AI Trade Analysis

Scanr can provide an AI-generated second opinion on a trade setup, including a score, confidence level, and reasoning.

It supports multiple AI models/providers, so the user can choose the quality and cost level that fits them.

**Problem it solves:** It gives traders a structured checklist and a second perspective, especially when they are unsure about a setup.

> AI output should be treated as analysis, not a guarantee.

---

### 11. Alerts and Notifications

Users can receive alerts through Discord and Telegram for:

- Price targets.
- New trade signals.
- Orders placed.
- Take profit / stop loss hits.
- Autopilot milestones.

**Problem it solves:** The user does not need to stare at the screen all day. Scanr tells them when something important happens.

---

### 12. P&L Calendar

A calendar view that shows trading results day by day — green days and red days.

**Problem it solves:** It makes consistency visible. Traders can see whether they are improving over time instead of judging themselves by one trade.

---

### 13. Prop Firm Challenge Tracker

A scoreboard for funded-account challenges.

Users can track:

- Profit target progress.
- Daily drawdown.
- Maximum drawdown.
- Pass / fail status.

**Problem it solves:** Prop firm rules are strict. One mistake can fail a challenge. This keeps the important limits visible.

---

### 14. Security and Access

- License-key based access.
- Premium feature gating.
- Single active session per account.
- Account and admin controls.

**Problem it solves:** It protects paid access and prevents account sharing.

---

### 15. Settings and Integrations

Users can manage:

- Exchange API connections.
- Coins and watchlists.
- Indicators and scanner filters.
- Chart appearance and drawings.
- AI provider settings.
- Profile details.

**Problem it solves:** It lets each user shape the workspace around the coins and tools they actually use.

---

### 16. Admin Panel

The owner/admin can manage:

- Licenses.
- Users.
- Revenue.
- Contacts and support messages.
- Platform settings.

**Problem it solves:** The business can operate the product without touching the database.

---

## Feature status at a glance

| Feature | Status |
|---|---|
| Dashboard | Live |
| Market Scanner | Live |
| Setup Finder | Live |
| Trading Terminal | Live (requires exchange keys for live trading) |
| Visual Strategy Builder | Live |
| Strategy Backtesting | Live |
| Manual Backtesting / Replay | Live |
| AI Strategy Copilot | Live |
| AI Trade Analysis | Live (depends on configured AI provider) |
| Alerts (Discord / Telegram) | Live |
| P&L Calendar | Live |
| Prop Firm Challenge Tracker | Live |
| Settings and Integrations | Live |
| Admin Panel | Live |
| Bots page | Prototype / Coming Soon |

---

## How to explain Scanr in three sentences

1. Scanr is a crypto trading workspace that finds trade ideas, builds strategies visually, and tests them on past market data.
2. It is built for people who want structure and proof before risking money, without needing to code.
3. It combines scanning, strategy building, backtesting, practice replay, and trading in one place.

---

## Short marketing angles

- **“Build it. Test it. Then trade it.”**
- **“Turn your trading idea into a strategy — without code.”**
- **“Stop guessing. Backtest your rules before risking money.”**
- **“From chart to strategy to trade, in one workspace.”**
- **“Practice first. Trade later.”**

---

## Important wording notes for marketing

- Say **“backtesting shows how a strategy would have performed on past data”** — never imply it predicts the future.
- Say **“paper trading”** or **“simulated trading”** when no real money is involved.
- Say **“Bots are coming soon”** — do not present the Bots page as live automation.
- Say **“AI-assisted analysis”**, not “guaranteed profitable signals.”
- Always add a risk disclaimer: trading involves risk, and past performance does not guarantee future results.
