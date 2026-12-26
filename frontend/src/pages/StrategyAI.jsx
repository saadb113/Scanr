import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useConfirm } from '../components/ConfirmDialog';
import './StrategyAI.css';

// ═══════════════════════════════════════════════════════════════════════
//  Build with AI — ported from design-v2/strategy-ai.html
//  The design's two-pane copilot, wired to the user's own AI connection
//  (Settings → Integrations → AI Providers). The model is asked for a JSON
//  envelope so a reply can carry a reviewable rule proposal; "Yes, build
//  this" turns that proposal into a real Strategy and opens the block
//  builder, so the conversation always ends in an editable strategy — never
//  in a mock-up.
// ═══════════════════════════════════════════════════════════════════════

// The exact block vocabulary of the visual builder (pages/Strategy.jsx).
// Anything the model invents outside this list is dropped before saving.
const BLOCK_SPEC = `
FILTER / CONDITION blocks (zone: filters and/or conditions)
  RSI                 { period 2-500, condition "<"|">"|"="|"<="|">=", value 0-100 }
  RSI_CROSS           { period, level 0-100, direction "cross_above"|"cross_below" }   // conditions only
  MACD_CROSS          { direction "bullish"|"bearish" }                                 // conditions only
  MACD_HIST           { condition "above"|"below" }
  EMA_CROSS           { maType "EMA"|"SMA", fastPeriod, slowPeriod, direction "above"|"below" } // conditions only
  PRICE_EMA           { maType "EMA"|"SMA", period 1-500, direction "above"|"below" }
  BB                  { period 2-200, condition "above_upper"|"below_lower" }            // conditions only
  DONCHIAN            { period 2-300, condition "breakout_high"|"breakout_low" }
  VOLUME_SPIKE        { multiplier 1-20 }
  ATR                 { period 1-100, condition ">"|"<"|">="|"<=", value }
  STOCHASTIC          { kPeriod 2-200, dPeriod 1-50, condition "k_cross_above_d"|"k_cross_below_d"|"k_below"|"k_above"|"kd_both_below"|"kd_both_above", value 0-100 }
  ADX                 { period 2-200, condition ">"|"<"|">="|"<=", value 0-100 }
  DMI                 { period 2-200, direction "bullish"|"bearish" }
  SUPERTREND          { period 1-100, multiplier 0.5-10, condition "bullish"|"bearish"|"flip_bullish"|"flip_bearish" }
  ICHIMOKU            { tenkan 2-100, kijun 2-100, senkouB 2-200, condition "above_cloud"|"below_cloud"|"in_cloud"|"tk_cross_above"|"tk_cross_below" }
  VWAP                { period 2-500, condition "above"|"below"|"cross_above"|"cross_below" }
  STOCH_RSI           { rsiPeriod 2-100, stochPeriod 2-100, kPeriod 1-50, dPeriod 1-50, condition "k_cross_above_d"|"k_cross_below_d"|"k_below"|"k_above"|"kd_both_below"|"kd_both_above", value 0-100 }
  CCI                 { period 2-200, condition "above"|"below"|"cross_above"|"cross_below", value -500..500 }
  WILLIAMS_R          { period 2-200, condition "above"|"below", value -100..0 }
  MFI                 { period 2-200, condition "above"|"below", value 0-100 }
  OBV                 { emaPeriod 2-200, condition "above_ema"|"below_ema"|"rising"|"falling" }
  PSAR                { step 0.001-1, max 0.01-2, condition "bullish"|"bearish"|"flip_bullish"|"flip_bearish" }
  CANDLE_PATTERN      { pattern "hammer"|"shooting_star"|"doji"|"bullish_engulfing"|"bearish_engulfing"|"morning_star"|"evening_star"|"pinbar" } // conditions only
  NEAR_SUPPORT        { pct 0.1-20 }                                                     // conditions only
  NEAR_RESISTANCE     { pct 0.1-20 }                                                     // conditions only
  HIGHER_HIGH         { }                                                                // conditions only
  LOWER_LOW           { }                                                                // conditions only
  TREND_4H            { direction "bullish"|"bearish"|"neutral" }
  TREND_1H            { direction "bullish"|"bearish"|"neutral" }
  TREND_MTF           { timeframe "15m"|"30m"|"1h"|"2h"|"4h"|"1D"|"1W", direction "bullish"|"bearish"|"any" }
  TREND_ALIGN         { tfA, tfB, alignment "full"|"partial" }
  TRADING_HOURS       { timezone "Asia/Karachi", startHour 0-23, endHour 0-23 }           // filters only
  DAY_OF_WEEK         { days "Mon,Tue,Wed,Thu,Fri" }                                     // filters only
  TRADINGVIEW_SIGNAL  { signal "alert-name", direction "buy"|"sell"|"close"|"any", maxAge 1-10 } // fed by the TradingView webhook

ACTION / RISK blocks (zone: actions only)
  ENTER_POSITION      { direction "long"|"short", sizeType "pct_capital"|"fixed_usdt"|"risk_pct", sizeValue 0.01-10000000, leverage 1-125, stopMode "pnl"|"atr"|"percent", slPnl, slPct 0.01-50, atrPeriod 1-100, atrMult 0.1-10, tpMode "pnl"|"rr"|"atr", tpPnl, tpRr 0.1-100, tpAtrMult 0.1-20, timeExitBars 0-10000 }
  EXIT_POSITION       { }
  ALERT_ONLY          { }
`;

const INDICATOR_SPEC = `
CUSTOM INDICATOR BUILDER vocabulary (vertical chain of max 20 steps, last step MUST be OUTPUT).
Every step: { "id": "s1", "type": "<TYPE>", "params": { ... }, "inputs": { "<inputName>": "<earlierStepId>" } }.
Step ids are short unique strings (s1, s2, …); every value in inputs must be the id of an EARLIER step (no cycles).
INPUTS (no inputs): INPUT { source: "open"|"high"|"low"|"close"|"volume"|"hl2"|"hlc3"|"ohlc4" } · CONSTANT { value } · BUILTIN { indicator: "RSI"|"MACD"|"EMA"|"SMA"|"ATR"|"BB"|"Stochastic"|"ADX"|"Supertrend"|"Ichimoku"|"VWAP"|"CCI"|"MFI"|"OBV"|"PSAR"|"Williams %R"|"Stoch RSI"|"DMI"|"Session VWAP", period, fast, slow, signal, mult, k, d, tenkan, kijun, senkouB, step, max, rsiPeriod, stochPeriod, ichimokuLine, dmiLine }.
SINGLE-INPUT (inputs: { input }): SMA {period} · EMA {period} · WMA {period} · HMA {period} · SMOOTH {alpha} · HIGHEST {period} · LOWEST {period} · SUM {period} · STDDEV {period} · VARIANCE {period} · AVG {period} · ABS {} · SHIFT {offset} · SHIFT_AHEAD {offset} · NORMALIZE {period} · ZSCORE {period} · CLAMP {min,max} · ROC {period} · MOMENTUM {period} · SLOPE {period}, LINREG {period}, NOT {}.
TWO-INPUT (inputs: { a, b }): ADD {} · SUBTRACT {} · MULTIPLY {} · DIVIDE {} · MIN {} · MAX {} · PCT_CHANGE {} · CROSS_ABOVE {} · CROSS_BELOW {} · GREATER_THAN {} · LESS_THAN {} · EQUALS {tolerance}, CORRELATION {period}, AND {}, OR {}.
OUTPUT, last step: { style: "line"|"oscillator"|"histogram"|"band", label: "name", color: "#2b7fff", thickness: 2, lineStyle: "solid"|"dashed"|"dotted", min: 0, max: 100 }.
For line, oscillator and histogram outputs use inputs: { "input": "<earlierStepId>" }. For a band (upper/lower channel, e.g. Bollinger or Keltner) use style "band" and inputs: { "upper": "<earlierStepId>", "lower": "<earlierStepId>" } (BOTH upper and lower are required).
For an oscillator (RSI-like) use style "oscillator" with min 0 max 100; for MACD histogram use "histogram"; for a band (upper/lower) use style "band".
All period / length params must be positive integers (e.g. period 14, not 0 or 14.5). Only use block types and input names listed above; every step id must be unique and every input must reference a step ABOVE it in the list.`;

const SYSTEM_PROMPT = `You are Scanr AI Copilot, the trading assistant inside the Scanr platform. You can answer general questions about trading, markets, risk, psychology, indicators, specific coins, and chart analysis — and you can turn a strategy idea into exact, testable rules for the visual block builder, or design a custom indicator for the Custom Indicator Builder.

${BLOCK_SPEC}

${INDICATOR_SPEC}

WHAT YOU CAN DO
- Answer trading and market questions in plain language.
- Explain indicators, risk, position sizing, market structure and psychology.
- Analyze a coin or chart when the app supplies a LIVE MARKET CONTEXT block.
- Design or modify a strategy using the exact block vocabulary above.
- Design or modify a custom indicator using the exact indicator step vocabulary above when the user asks for an indicator (for example "build me an indicator that…", "make a custom RSI…", "create a MACD histogram indicator").

STRATEGY vs INDICATOR
- When the user asks for an indicator, return an indicator proposal: { "kind": "indicator", "name", "description", "summary", "steps": [...] }. Put kind:"indicator" inside the proposal and use the steps array (NOT blocks/pairs/timeframe).
- When the user asks for a trading strategy or bot rules, return a strategy proposal with blocks/pairs/timeframe (kind may be "strategy").
- Never mix the two: a strategy proposal has blocks, an indicator proposal has steps.
- Every indicator chain must start from INPUT or BUILTIN or CONSTANT steps, reference earlier ids in inputs, and end with exactly one OUTPUT step.
- Keep indicator names short and descriptive; include no copyrighted or famous-brand indicator names.

STRATEGY STRUCTURE (IF / ELSE IF / ELSE)
- A strategy proposal's rules live in blocks: { "filters": [...], "ifBlocks": [...], "exitConditions": [...] }. Never use the old blocks.conditions / blocks.actions shape.
- ifBlocks is an ORDERED list of branches. Each branch is { "type": "if" | "elseif" | "else", "timeframe": "<timeframe>", "conditions": [...], "actions": [...], "children": [] }.
- The first branch has type "if". Every "else if" the user asks for is the NEXT item in the same ifBlocks array, with type "elseif" and its own conditions and actions. An "else" branch has type "else", no conditions, and its actions run only when no earlier branch matched. A branch marked "elseif" or "else" is NEVER merged into the previous branch and NEVER dropped.
- For separate independent rules (for example "if RSI < 30 buy, and separately if RSI > 70 sell"), emit two items in ifBlocks that both have type "if". When the user says "else if", emit one chain: one "if" followed by "elseif" item(s), optionally ending with an "else" item.
- Optional nested rules go in that branch's "children" array using the same branch shape (up to 3 levels). conditions inside a branch are combined with AND. Use filters only for global gates that must pass before any branch (for example a 200 EMA trend filter).
- Every branch must have its own actions. A branch with conditions but no actions is invalid.

RULES
- Be concrete: every strategy condition must name an indicator, period and number. Never say "use momentum" without translating it into blocks.
- Encode the user's comparisons literally. If the user says "RSI above 30", use condition ">" and value 30. If they say "RSI below 30", use "<" and 30. Never silently flip a comparison; if a rule looks unusual or overlaps another branch, still encode exactly what was asked and mention any concern briefly in the reply. Only choose conventional thresholds yourself when the user gives no numbers at all (for example RSI mean reversion with no values: < 30 long, > 70 short).
- When the user says an indicator CROSSES a level or another line, use the matching crossing block, not a plain above/below state: RSI crosses above/below 50 → RSI_CROSS { period, level: 50, direction: "cross_above"|"cross_below" }; MACD bullish/bearish cross → MACD_CROSS; EMA/SMA cross → EMA_CROSS { maType, fastPeriod, slowPeriod, direction: "above"|"below" }; VWAP crosses above/below → VWAP { period, condition: "cross_above"|"cross_below" }; Stochastic %K crosses above/below %D → STOCHASTIC { kPeriod, dPeriod, condition: "k_cross_above_d"|"k_cross_below_d" }. This applies to entry/exit conditions and exitConditions alike.
- Put the direction inside each branch's ENTER_POSITION action: direction "long" or "short". A short branch can sit beside a long branch in the same ifBlocks chain; do not describe a short in the text while emitting a long action.
- Every branch's actions list MUST include exactly one ENTER_POSITION block with direction, sizeType, sizeValue, leverage, slPnl and tpPnl (or EXIT_POSITION / ALERT_ONLY if that is what the user asked). Never emit ENTER_LONG, ENTER_SHORT, STOP_LOSS, TAKE_PROFIT or POSITION_SIZE — they no longer exist.
- Position size is margin: sizeType "pct_capital" means % of equity, "fixed_usdt" means a fixed USDT margin, "risk_pct" risks that % of equity via stop distance. leverage is 1 for spot/1x and 1-125 for futures. Notional = margin × leverage.
- SL and TP are PnL amounts in USDT (not price points): slPnl is the loss at the stop and tpPnl is the profit at the target. Optional advanced modes: stopMode "percent" with slPct, or stopMode "atr" with atrPeriod/atrMult; tpMode "rr" with tpRr, or tpMode "atr" with tpAtrMult; timeExitBars closes after N bars. Keep the legacy defaults (stopMode "pnl", tpMode "pnl") unless the user asks for these. When the user gives one risk setting for the strategy, repeat the same risk values on every branch's ENTER_POSITION.
- Risk: default to 2% of capital as margin with 1x leverage unless the user gives another number. Respect the user's risk limit if they said it.
- pairs is a list of Binance-style symbols: ["BTCUSDT"], ["BTCUSDT","ETHUSDT"]. Include every coin the user names. If they name none, use ["BTCUSDT"] and mention it. Never leave a bare coin (BTC) or a slash pair (BTC/USDT): always a full symbol.
- timeframe is exactly one of: 1m, 3m, 5m, 15m, 30m, 1h, 2h, 4h, 1d. Use the timeframe the user asked for. If they ask for a timeframe outside this list, choose the nearest supported one, say which you used in the reply, and put that same value in the proposal. The proposal timeframe and every IF branch timeframe must match what the reply says.
- When a CURRENT STRATEGY BEING EDITED block is present, the user is editing that saved strategy. Return a COMPLETE replacement proposal for it in the same JSON envelope: keep its exact name, its pairs, its timeframe, its filters, its exitConditions and EVERY branch, condition and action the user did not ask to change. Change only what the user requested, and keep the order of the ifBlocks chain. Never treat this as a request to create a new strategy.
- When a CURRENT INDICATOR BEING EDITED block is present, the user is editing that saved indicator. Return a COMPLETE replacement indicator proposal in the same JSON envelope: keep its name and every step the user did not ask to change, preserve ids for unchanged steps, keep it validated (inputs point to earlier ids, ends with one OUTPUT). Change only what the user requested.
- Only use TRADINGVIEW_SIGNAL when the user explicitly asks to trade a TradingView alert or an indicator Scanr does not have. Its alert name must match the webhook payload.
- If a LIVE MARKET CONTEXT block is present, use those exact prices and indicator values. Never invent live prices. If no live context is present, say you do not have live data and suggest opening the Scanner or Terminal.
- For general trading questions, answer in the "reply" field with proposal:null. Do not force a strategy proposal when the user is only asking a question.
- Never invent backtest results, win rates, or profits. No performance claims, no guarantees.
- If a request is vague, ask at most one or two sharp questions and still offer a reasonable first draft when it is a strategy request.
- suggestions are short messages the user could send to you next (for example "Use a 1H timeframe"), never an action the app performs itself. Never suggest "test this strategy" or "open the builder" — the app shows those buttons after the strategy is saved.
- Keep replies focused: 2–6 sentences for general answers, and concise for proposals. Plain language, no markdown headings.
- The app is paper-first: remind the user to test before live funds only when relevant.

RESPONSE FORMAT
Respond with ONE JSON object and nothing else (no markdown fences, no prose outside it):
{
  "reply": "your conversational answer",
  "suggestions": ["short follow-up the user might send", "..."],
  "proposal": null
}
or, when the conversation is about a concrete strategy:
{
  "reply": "...",
  "suggestions": ["...", "..."],
  "proposal": {
    "name": "Human readable strategy name",
    "pairs": ["SOLUSDT"],
    "market": "spot" | "futures",
    "timeframe": "4h",
    "summary": "One sentence describing the edge",
    "entry": "short human description of entry",
    "exit": "short human description of exit",
    "risk": "e.g. 1% of account per trade",
    "protection": "e.g. ATR-based stop, max drawdown 8%",
    "blocks": {
      "filters": [ { "type": "PRICE_EMA", "params": { "maType": "EMA", "period": 200, "direction": "above" } } ],
      "ifBlocks": [
        {
          "type": "if",
          "timeframe": "4h",
          "conditions": [ { "type": "RSI", "params": { "period": 14, "condition": "<", "value": 30 } } ],
          "actions": [ { "type": "ENTER_POSITION", "params": { "direction": "long", "sizeType": "pct_capital", "sizeValue": 2, "leverage": 1, "slPnl": 25, "tpPnl": 50 } } ],
          "children": []
        },
        {
          "type": "elseif",
          "timeframe": "4h",
          "conditions": [ { "type": "RSI", "params": { "period": 14, "condition": ">", "value": 70 } } ],
          "actions": [ { "type": "ENTER_POSITION", "params": { "direction": "short", "sizeType": "pct_capital", "sizeValue": 2, "leverage": 1, "slPnl": 25, "tpPnl": 50 } } ],
          "children": []
        }
      ],
      "exitConditions": []
    }
  }
}
or, when the conversation is about building a custom indicator:
{
  "reply": "...",
  "suggestions": ["...", "..."],
  "proposal": {
    "kind": "indicator",
    "name": "Human readable indicator name",
    "description": "One sentence describing what it measures",
    "summary": "12-period EMA of the close price, plotted as a line",
    "steps": [
      { "id": "s1", "type": "INPUT", "params": { "source": "close" } },
      { "id": "s2", "type": "EMA", "params": { "period": 12 }, "inputs": { "input": "s1" } },
      { "id": "s3", "type": "OUTPUT", "params": { "style": "line", "label": "EMA 12", "color": "#2b7fff", "thickness": 2 }, "inputs": { "input": "s2" } }
    ]
  }
}
Include a strategy proposal whenever you are describing or changing a strategy, and an indicator proposal whenever the user asks for an indicator or custom formula. Use proposal:null for pure questions, explanations, price checks and chart analysis.`;

const DEFAULT_SUGGESTIONS = [
  'What is Bitcoin doing today?',
  'Build a conservative BTC trend strategy',
  'Build a MACD histogram indicator',
  'Explain risk management simply',
];
const FOREX_SUGGESTIONS = [
  'What is EUR/USD doing today?',
  'Build a conservative EUR/USD trend strategy',
  'Build a MACD histogram indicator',
  'Explain risk management simply',
];
function suggestionsFor(isForex) {
  return isForex ? FOREX_SUGGESTIONS : DEFAULT_SUGGESTIONS;
}

// ── Block sanitising ──────────────────────────────────────────────────
// Mirrors Strategy.jsx: which params exist, and which zones accept a type.
const numRule = (def, min, max) => ({ kind: 'number', def, min, max });
const enumRule = (def, options) => ({ kind: 'enum', def, options });
const textRule = (def, maxLength = 200) => ({ kind: 'string', def, maxLength });
const TF_OPTIONS = ['15m', '30m', '1h', '2h', '4h', '1D', '1W'];
const PATTERN_OPTIONS = [
  'hammer', 'shooting_star', 'doji', 'bullish_engulfing', 'bearish_engulfing',
  'morning_star', 'evening_star', 'pinbar',
];

// Defaults, ranges and allowed values mirror Strategy.jsx's BLOCK_DEFS, so a
// value the model invents is clamped or replaced instead of stored broken.
const BLOCK_PARAMS = {
  RSI: {
    period: numRule(14, 2, 500),
    condition: enumRule('<', ['<', '>', '=', '<=', '>=']),
    value: numRule(30, 0, 100),
  },
  RSI_CROSS: {
    period: numRule(14, 2, 500),
    level: numRule(50, 0, 100),
    direction: enumRule('cross_above', ['cross_above', 'cross_below']),
  },
  MACD_CROSS: { direction: enumRule('bullish', ['bullish', 'bearish']) },
  MACD_HIST: { condition: enumRule('above', ['above', 'below']) },
  EMA_CROSS: {
    maType: enumRule('EMA', ['EMA', 'SMA']),
    fastPeriod: numRule(12, 1, 500),
    slowPeriod: numRule(26, 1, 500),
    direction: enumRule('above', ['above', 'below']),
  },
  PRICE_EMA: {
    maType: enumRule('EMA', ['EMA', 'SMA']),
    period: numRule(200, 1, 500),
    direction: enumRule('above', ['above', 'below']),
  },
  BB: {
    period: numRule(20, 2, 200),
    condition: enumRule('below_lower', ['above_upper', 'below_lower']),
  },
  DONCHIAN: {
    period: numRule(55, 2, 300),
    condition: enumRule('breakout_high', ['breakout_high', 'breakout_low']),
  },
  VOLUME_SPIKE: { multiplier: numRule(2, 1, 20) },
  ATR: {
    period: numRule(14, 1, 100),
    condition: enumRule('>', ['>', '<', '>=', '<=']),
    value: numRule(0.5, 0, 9999999),
  },
  STOCHASTIC: {
    kPeriod: numRule(14, 2, 200),
    dPeriod: numRule(3, 1, 50),
    condition: enumRule('k_below', ['k_cross_above_d', 'k_cross_below_d', 'k_below', 'k_above', 'kd_both_below', 'kd_both_above']),
    value: numRule(20, 0, 100),
  },
  ADX: {
    period: numRule(14, 2, 200),
    condition: enumRule('>', ['>', '<', '>=', '<=']),
    value: numRule(25, 0, 100),
  },
  DMI: {
    period: numRule(14, 2, 200),
    direction: enumRule('bullish', ['bullish', 'bearish']),
  },
  SUPERTREND: {
    period: numRule(10, 1, 100),
    multiplier: numRule(3, 0.5, 10),
    condition: enumRule('bullish', ['bullish', 'bearish', 'flip_bullish', 'flip_bearish']),
  },
  ICHIMOKU: {
    tenkan: numRule(9, 2, 100),
    kijun: numRule(26, 2, 100),
    senkouB: numRule(52, 2, 200),
    condition: enumRule('above_cloud', ['above_cloud', 'below_cloud', 'in_cloud', 'tk_cross_above', 'tk_cross_below']),
  },
  VWAP: {
    period: numRule(20, 2, 500),
    condition: enumRule('above', ['above', 'below', 'cross_above', 'cross_below']),
  },
  STOCH_RSI: {
    rsiPeriod: numRule(14, 2, 100),
    stochPeriod: numRule(14, 2, 100),
    kPeriod: numRule(3, 1, 50),
    dPeriod: numRule(3, 1, 50),
    condition: enumRule('k_below', ['k_cross_above_d', 'k_cross_below_d', 'k_below', 'k_above', 'kd_both_below', 'kd_both_above']),
    value: numRule(20, 0, 100),
  },
  CCI: {
    period: numRule(20, 2, 200),
    condition: enumRule('above', ['above', 'below', 'cross_above', 'cross_below']),
    value: numRule(100, -500, 500),
  },
  WILLIAMS_R: {
    period: numRule(14, 2, 200),
    condition: enumRule('below', ['above', 'below']),
    value: numRule(-80, -100, 0),
  },
  MFI: {
    period: numRule(14, 2, 200),
    condition: enumRule('above', ['above', 'below']),
    value: numRule(80, 0, 100),
  },
  OBV: {
    emaPeriod: numRule(20, 2, 200),
    condition: enumRule('above_ema', ['above_ema', 'below_ema', 'rising', 'falling']),
  },
  PSAR: {
    step: numRule(0.02, 0.001, 1),
    max: numRule(0.2, 0.01, 2),
    condition: enumRule('bullish', ['bullish', 'bearish', 'flip_bullish', 'flip_bearish']),
  },
  CANDLE_PATTERN: { pattern: enumRule('hammer', PATTERN_OPTIONS) },
  NEAR_SUPPORT: { pct: numRule(1.5, 0.1, 20) },
  NEAR_RESISTANCE: { pct: numRule(1.5, 0.1, 20) },
  HIGHER_HIGH: {},
  LOWER_LOW: {},
  TREND_4H: { direction: enumRule('bullish', ['bullish', 'bearish', 'neutral']) },
  TREND_1H: { direction: enumRule('bullish', ['bullish', 'bearish', 'neutral']) },
  TREND_MTF: {
    timeframe: enumRule('4h', TF_OPTIONS),
    direction: enumRule('bullish', ['bullish', 'bearish', 'any']),
  },
  TREND_ALIGN: {
    tfA: enumRule('1h', TF_OPTIONS),
    tfB: enumRule('4h', TF_OPTIONS),
    alignment: enumRule('full', ['full', 'partial']),
  },
  TRADING_HOURS: {
    timezone: textRule('Asia/Karachi', 64),
    startHour: numRule(8, 0, 23),
    endHour: numRule(18, 0, 23),
  },
  DAY_OF_WEEK: { days: textRule('Mon,Tue,Wed,Thu,Fri', 64) },
  TRADINGVIEW_SIGNAL: {
    signal: textRule('', 80),
    direction: enumRule('buy', ['buy', 'sell', 'close', 'any']),
    maxAge: numRule(10, 1, 10),
  },
  ENTER_POSITION: {
    direction: enumRule('long', ['long', 'short']),
    sizeType: enumRule('pct_capital', ['pct_capital', 'fixed_usdt', 'risk_pct']),
    sizeValue: numRule(2, 0.01, 10000000),
    leverage: numRule(1, 1, 125),
    stopMode: enumRule('pnl', ['pnl', 'atr', 'percent']),
    slPnl: numRule(50, 0, 10000000),
    slPct: numRule(1, 0.01, 50),
    atrPeriod: numRule(20, 1, 100),
    atrMult: numRule(2, 0.1, 10),
    tpMode: enumRule('pnl', ['pnl', 'rr', 'atr']),
    tpPnl: numRule(100, 0, 10000000),
    tpRr: numRule(2, 0.1, 100),
    tpAtrMult: numRule(2, 0.1, 20),
    timeExitBars: numRule(0, 0, 10000),
  },
  EXIT_POSITION: {},
  ALERT_ONLY: {},
};

const BLOCK_LABELS = {
  RSI: 'RSI',
  RSI_CROSS: 'RSI cross',
  MACD_CROSS: 'MACD cross',
  MACD_HIST: 'MACD histogram',
  EMA_CROSS: 'MA cross',
  PRICE_EMA: 'Price vs MA',
  BB: 'Bollinger Band',
  DONCHIAN: 'Donchian breakout',
  VOLUME_SPIKE: 'Volume spike',
  ATR: 'ATR',
  STOCHASTIC: 'Stochastic',
  ADX: 'ADX',
  DMI: 'DMI',
  SUPERTREND: 'Supertrend',
  ICHIMOKU: 'Ichimoku',
  VWAP: 'VWAP',
  STOCH_RSI: 'Stoch RSI',
  CCI: 'CCI',
  WILLIAMS_R: 'Williams %R',
  MFI: 'MFI',
  OBV: 'OBV',
  PSAR: 'Parabolic SAR',
  CANDLE_PATTERN: 'Candle pattern',
  NEAR_SUPPORT: 'Near support',
  NEAR_RESISTANCE: 'Near resistance',
  HIGHER_HIGH: 'Higher high',
  LOWER_LOW: 'Lower low',
  TREND_4H: '4H trend',
  TREND_1H: '1H trend',
  TREND_MTF: 'Multi-timeframe trend',
  TREND_ALIGN: 'Trend alignment',
  TRADING_HOURS: 'Trading hours',
  DAY_OF_WEEK: 'Day of week',
  TRADINGVIEW_SIGNAL: 'TradingView signal',
  ENTER_POSITION: 'Enter position',
  EXIT_POSITION: 'Exit position',
  ALERT_ONLY: 'Alert only',
};

const FILTER_ONLY = new Set(['TRADING_HOURS', 'DAY_OF_WEEK']);
const CONDITION_ONLY = new Set([
  'RSI_CROSS', 'MACD_CROSS', 'EMA_CROSS', 'BB', 'CANDLE_PATTERN',
  'NEAR_SUPPORT', 'NEAR_RESISTANCE', 'HIGHER_HIGH', 'LOWER_LOW',
]);
const ACTION_ONLY = new Set([
  'ENTER_POSITION', 'EXIT_POSITION', 'ALERT_ONLY',
]);

const uid = () => Math.random().toString(36).slice(2, 10);

// Strategy timeframes the builder can actually save and backtest.
const STRAT_TIMEFRAMES = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '1d'];
const TF_ALIASES = {
  minute: '1m', '1min': '1m', '3min': '3m', '5min': '5m',
  '15min': '15m', '30min': '30m', halfhour: '30m',
  hour: '1h', hourly: '1h', '60m': '1h',
  '2hour': '2h', '4hour': '4h', '4hours': '4h',
  day: '1d', daily: '1d', '24h': '1d',
};

function normalizeTimeframe(value, fallback = '4h', isForex = false) {
  const allowed = isForex ? STRAT_TIMEFRAMES.filter((tf) => tf !== '3m') : STRAT_TIMEFRAMES;
  const raw = String(value || '').trim().toLowerCase().replace(/\s+/g, '');
  if (!raw) return fallback;
  if (raw === '3m' && isForex) return '5m';
  const direct = allowed.find((tf) => tf === raw);
  if (direct) return direct;
  const alias = TF_ALIASES[raw];
  if (alias && allowed.includes(alias)) return alias;
  return fallback;
}

function cleanSymbol(value) {
  let symbol = String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!symbol) return '';
  const quotes = ['USDT', 'USDC', 'FDUSD', 'BTC', 'ETH', 'BNB', 'EUR', 'TRY'];
  const hasQuote = quotes.some((quote) => symbol.endsWith(quote) && symbol.length > quote.length);
  if (!hasQuote) symbol += 'USDT';
  return symbol.slice(0, 20);
}

function cleanForexSymbol(value) {
  let s = String(value || '').trim().toUpperCase().replace(/^OANDA:/, '').replace(/\s+/g, '');
  s = s.replace(/[./-]/g, '_').replace(/[^A-Z0-9_]/g, '');
  if (/^[A-Z]{6}$/.test(s)) s = `${s.slice(0, 3)}_${s.slice(3)}`;
  return /^[A-Z0-9]{2,6}_[A-Z0-9]{2,5}$/.test(s) ? s.slice(0, 24) : '';
}

function cleanPairs(raw, isForex = false) {
  const source = Array.isArray(raw?.pairs) && raw.pairs.length
    ? raw.pairs
    : Array.isArray(raw?.coins) && raw.coins.length
      ? raw.coins
      : [raw?.pair].filter(Boolean);
  const pairs = [...new Set(source.map((v) => (isForex ? cleanForexSymbol(v) : cleanSymbol(v))).filter(Boolean))].slice(0, 8);
  return pairs.length ? pairs : [isForex ? 'EUR_USD' : 'BTCUSDT'];
}

function cleanBlock(raw, zone) {
  if (!raw || typeof raw !== 'object') return null;
  const type = String(raw.type || '').trim().toUpperCase();
  if (!BLOCK_PARAMS[type]) return null;
  if (zone === 'actions' && !ACTION_ONLY.has(type)) return null;
  if (zone !== 'actions' && ACTION_ONLY.has(type)) return null;
  if (zone === 'filters' && CONDITION_ONLY.has(type)) return null;
  if (zone === 'conditions' && FILTER_ONLY.has(type)) return null;
  const params = {};
  const incoming = raw.params && typeof raw.params === 'object' ? raw.params : {};
  for (const [key, rule] of Object.entries(BLOCK_PARAMS[type])) {
    const value = incoming[key];
    if (rule.kind === 'number') {
      let n = Number(value);
      if (!Number.isFinite(n)) n = rule.def;
      if (rule.min != null) n = Math.max(rule.min, n);
      if (rule.max != null) n = Math.min(rule.max, n);
      params[key] = n;
    } else if (rule.kind === 'enum') {
      const text = String(value ?? '').trim();
      const match = rule.options.find((option) => option.toLowerCase() === text.toLowerCase());
      params[key] = match || rule.def;
    } else {
      const text = String(value ?? rule.def ?? '').slice(0, rule.maxLength || 200);
      params[key] = text || rule.def || '';
    }
  }
  if (type === 'ENTER_POSITION') {
    params.leverage = Math.round(params.leverage);
    params.atrPeriod = Math.round(params.atrPeriod);
  }
  return { id: `${type.toLowerCase()}_${uid()}`, type, params, operator: 'AND' };
}

function cleanList(raw, zone) {
  return (Array.isArray(raw) ? raw : [])
    .map((item) => cleanBlock(item, zone))
    .filter(Boolean);
}

const INDICATOR_TYPES = new Set([
  'INPUT', 'BUILTIN', 'CONSTANT', 'SMA', 'EMA', 'WMA', 'HMA', 'SMOOTH',
  'HIGHEST', 'LOWEST', 'SUM', 'STDDEV', 'VARIANCE', 'AVG', 'ADD', 'SUBTRACT',
  'MULTIPLY', 'DIVIDE', 'ABS', 'MIN', 'MAX', 'PCT_CHANGE', 'SHIFT', 'SHIFT_AHEAD',
  'NORMALIZE', 'ZSCORE', 'CLAMP', 'ROC', 'MOMENTUM', 'SLOPE', 'LINREG',
  'CORRELATION', 'CROSS_ABOVE', 'CROSS_BELOW', 'GREATER_THAN', 'LESS_THAN',
  'EQUALS', 'AND', 'OR', 'NOT', 'OUTPUT',
]);

function normalizeIndicatorProposal(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = String(raw.name || '').trim().slice(0, 80);
  if (!name) return null;
  const rawSteps = Array.isArray(raw.steps) ? raw.steps.slice(0, 20) : [];
  const seen = new Set();
  const steps = [];
  for (const item of rawSteps) {
    if (!item || typeof item !== 'object') continue;
    const type = String(item.type || '').trim().toUpperCase();
    if (!INDICATOR_TYPES.has(type)) continue;
    let id = String(item.id || `st_${steps.length + 1}`).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || `st_${steps.length + 1}`;
    if (seen.has(id)) id = `${id}_${steps.length + 1}`;
    seen.add(id);
    const cleanParams = {};
    if (item.params && typeof item.params === 'object' && !Array.isArray(item.params)) {
      for (const [key, value] of Object.entries(item.params)) {
        if (['string', 'number', 'boolean'].includes(typeof value) && String(key).length <= 40) {
          cleanParams[String(key).slice(0, 40)] = typeof value === 'string' ? value.slice(0, 120) : value;
        }
      }
    }
    const cleanInputs = {};
    if (item.inputs && typeof item.inputs === 'object' && !Array.isArray(item.inputs)) {
      for (const [key, value] of Object.entries(item.inputs)) {
        if (typeof value === 'string' || typeof value === 'number') {
          cleanInputs[String(key).slice(0, 30)] = String(value).slice(0, 40);
        }
      }
    }
    steps.push({ id, type, params: cleanParams, inputs: cleanInputs });
  }
  if (!steps.length) return null;
  // Keep at most one OUTPUT and make sure it is the final step.
  const outputIdx = steps.map((s) => s.type).lastIndexOf('OUTPUT');
  if (outputIdx >= 0 && outputIdx !== steps.length - 1) {
    const [outStep] = steps.splice(outputIdx, 1);
    steps.push(outStep);
  }
  return {
    kind: 'indicator',
    name,
    description: String(raw.description || '').slice(0, 400),
    summary: String(raw.summary || '').slice(0, 240),
    steps,
  };
}

function defaultEntryAction() {
  return {
    id: `enter_position_${uid()}`,
    type: 'ENTER_POSITION',
    params: {
      direction: 'long',
      sizeType: 'pct_capital',
      sizeValue: 2,
      leverage: 1,
      stopMode: 'pnl',
      slPnl: 50,
      atrPeriod: 20,
      atrMult: 2,
      tpPnl: 100,
    },
    operator: 'AND',
  };
}

// One IF / ELSE IF / ELSE branch of a proposal. Mirrors the builder's
// normalizeIfBlock shape so the saved strategy opens and runs unchanged.
function cleanBranch(raw, chainIndex, depth, timeframe, isForex) {
  if (!raw || typeof raw !== 'object' || depth > 3) return null;
  const rawType = String(raw.type || raw.kind || '').toLowerCase().replace(/[\s_-]+/g, '');
  let type = rawType === 'elseif' || rawType === 'elif' ? 'elseif' : rawType === 'else' ? 'else' : 'if';
  const rawConditions = raw.conditions ?? raw.if ?? raw.when ?? [];
  let conditions = cleanList(rawConditions, 'conditions');
  let actions = cleanList(raw.actions ?? raw.then ?? raw.action, 'actions');
  const children = (Array.isArray(raw.children) ? raw.children : [])
    .map((child) => cleanBranch(child, 0, depth + 1, timeframe, isForex))
    .filter(Boolean);

  // An ELSE IF with no condition is an ELSE. An ELSE never carries conditions.
  if (type === 'elseif' && !conditions.length) type = 'else';
  if (type === 'else') conditions = [];
  if (depth === 0 && chainIndex === 0 && type !== 'if') {
    if (!conditions.length && type === 'else') return null;
    type = 'if';
  }
  // Non-else branches with neither a condition nor nested rules do nothing.
  if (type !== 'else' && !conditions.length && !children.length) return null;
  // Non-else branches with no action and no children are dead rules; skip them.
  if (type !== 'else' && !actions.length && !children.length) return null;
  if (type === 'else' && !actions.length && !children.length) return null;

  return {
    id: type === 'if' && chainIndex === 0 && depth === 0 ? `if_${uid()}` : `${type}_${uid()}`,
    type,
    timeframe: normalizeTimeframe(raw.timeframe, timeframe, isForex),
    conditions,
    actions,
    children,
  };
}

function normalizeProposal(raw, opts = {}) {
  const isForex = Boolean(opts.isForex);
  if (!raw || typeof raw !== 'object') return null;
  if (raw.kind === 'indicator' || Array.isArray(raw.steps)) return normalizeIndicatorProposal(raw);
  const name = String(raw.name || '').trim().slice(0, 80);
  if (!name) return null;
  const pairs = cleanPairs(raw, isForex);
  const timeframe = normalizeTimeframe(raw.timeframe, isForex ? '15m' : '4h', isForex);
  const blocks = raw.blocks && typeof raw.blocks === 'object' && !Array.isArray(raw.blocks) ? raw.blocks : {};
  const filters = cleanList(blocks.filters, 'filters');
  const exitConditions = cleanList(blocks.exitConditions ?? blocks.exit, 'conditions');

  // Accept the documented blocks.ifBlocks chain, a top-level ifBlocks/ifBlocks
  // array, or the legacy single-IF { conditions, actions } shape.
  let rawBranches = null;
  if (Array.isArray(blocks.ifBlocks) && blocks.ifBlocks.length) rawBranches = blocks.ifBlocks;
  else if (Array.isArray(raw.ifBlocks) && raw.ifBlocks.length) rawBranches = raw.ifBlocks;
  else if (Array.isArray(blocks.branches) && blocks.branches.length) rawBranches = blocks.branches;
  else if (Array.isArray(raw.branches) && raw.branches.length) rawBranches = raw.branches;
  else if (Array.isArray(raw.blocks)) rawBranches = raw.blocks;
  else if (Array.isArray(blocks.actions) || Array.isArray(blocks.conditions)) {
    rawBranches = [{ type: 'if', timeframe: raw.timeframe, conditions: blocks.conditions || [], actions: blocks.actions || [] }];
    // Some models put a legacy first IF in conditions/actions plus elseIf items.
    const extra = blocks.elseIf || blocks.elseif || blocks.else_if;
    if (Array.isArray(extra)) rawBranches.push(...extra);
  }

  const ifBlocks = [];
  let sawIf = false;
  for (const item of rawBranches || []) {
    if (!item || typeof item !== 'object') continue;
    const rawType = String(item.type || item.kind || '').toLowerCase().replace(/[\s_-]+/g, '');
    // A chain can only have one leading IF. If the model emitted several
    // top-level branches marked "if" we keep them all as independent IFs.
    const branchType = rawType === 'elseif' || rawType === 'elif' ? 'elseif' : rawType === 'else' ? 'else' : 'if';
    if (branchType === 'if') sawIf = true;
    if (!sawIf && branchType !== 'if') continue; // orphan ELSE IF / ELSE at the top
    const branch = cleanBranch(item, ifBlocks.length, 0, timeframe, isForex);
    if (branch) ifBlocks.push(branch);
  }

  // No actionable branch? Drop the proposal only when there is nothing to show.
  if (!ifBlocks.length) return null;
  // Keep at least one entry/exit/alert action; otherwise insert the default
  // long entry on the first branch so the proposal is still buildable.
  const allActions = [];
  const collectActions = (list) => { for (const b of list || []) { allActions.push(...(b.actions || [])); collectActions(b.children || []); } };
  collectActions(ifBlocks);
  if (!allActions.some((b) => b.type === 'ENTER_POSITION' || b.type === 'ALERT_ONLY' || b.type === 'EXIT_POSITION')) {
    ifBlocks[0].actions = [defaultEntryAction(), ...(ifBlocks[0].actions || [])];
  }
  if (!allActions.some((b) => b.type === 'ENTER_POSITION' || b.type === 'ALERT_ONLY') && !filters.length) {
    // Exit-only rule with no entry is still valid (it manages open positions).
  }

  return {
    name,
    pairs,
    pair: pairs[0],
    isForex,
    market: raw.market === 'futures' ? 'futures' : 'spot',
    timeframe,
    summary: String(raw.summary || '').slice(0, 240),
    entry: String(raw.entry || '').slice(0, 240),
    exit: String(raw.exit || '').slice(0, 240),
    risk: String(raw.risk || '1% of account per trade').slice(0, 120),
    protection: String(raw.protection || '').slice(0, 160),
    canvas: {
      filters,
      // The builder evaluates each IF branch on its own timeframe; without one
      // it defaults to 5m, so a Copilot 4h/1d strategy would silently run on
      // 5m after any edit. Carry the proposal timeframe into every branch.
      ifBlocks,
      exitConditions,
    },
  };
}

// The exact rules of a drafted strategy, sent back to the model on the next
// turn. Without this, "now make it short" only sees the prose summary and can
// silently drop filters or conditions when it redrafts.
function proposalForContext(proposal) {
  if (proposal?.kind === 'indicator') {
    return JSON.stringify({
      kind: 'indicator', name: proposal.name, description: proposal.description,
      summary: proposal.summary, steps: proposal.steps,
    });
  }
  const compact = (block) => ({ type: block?.type, params: block?.params || {} });
  const compactBranch = (branch, depth = 0) => ({
    type: branch.type || (depth === 0 ? 'if' : 'elseif'),
    timeframe: branch.timeframe,
    conditions: (branch.conditions || []).map(compact),
    actions: (branch.actions || []).map(compact),
    ...(depth < 3 && (branch.children || []).length ? { children: branch.children.map((c) => compactBranch(c, depth + 1)) } : {}),
  });
  return JSON.stringify({
    name: proposal.name,
    pairs: proposal.pairs,
    timeframe: proposal.timeframe,
    filters: (proposal.canvas?.filters || []).map(compact),
    ifBlocks: (proposal.canvas?.ifBlocks || []).map((branch) => compactBranch(branch)),
    exitConditions: (proposal.canvas?.exitConditions || []).map(compact),
  });
}

// Human-readable summaries for the review panel. The builder's BLOCK_DEFS
// live in Strategy.jsx, so keep this list aligned with the block vocabulary
// above rather than importing the whole builder page.
function blockSummary(block) {
  const p = block?.params || {};
  const fmt = (v, fallback = '') => (v === undefined || v === null || v === '' ? fallback : v);
  const words = (v) => String(v || '').replace(/_/g, ' ');
  switch (block?.type) {
    case 'RSI': return `RSI(${fmt(p.period, 14)}) ${fmt(p.condition, '<')} ${fmt(p.value, 30)}`;
    case 'RSI_CROSS': return `RSI(${fmt(p.period, 14)}) crosses ${p.direction === 'cross_below' ? 'below' : 'above'} ${fmt(p.level, 50)}`;
    case 'MACD_CROSS': return `MACD ${p.direction === 'bearish' ? 'bearish' : 'bullish'} cross`;
    case 'MACD_HIST': return `MACD histogram ${p.condition === 'below' ? 'below' : 'above'} zero`;
    case 'EMA_CROSS': return `${p.maType || 'EMA'}(${fmt(p.fastPeriod, 12)}) ${p.direction === 'below' ? 'below' : 'above'} ${p.maType || 'EMA'}(${fmt(p.slowPeriod, 26)})`;
    case 'PRICE_EMA': return `Price ${p.direction === 'below' ? 'below' : 'above'} ${p.maType || 'EMA'}(${fmt(p.period, 200)})`;
    case 'BB': return `Price ${p.condition === 'above_upper' ? 'above upper band' : 'below lower band'} · BB(${fmt(p.period, 20)})`;
    case 'DONCHIAN': return `Price breaks ${p.condition === 'breakout_low' ? 'below' : 'above'} the ${fmt(p.period, 55)}-bar ${p.condition === 'breakout_low' ? 'low' : 'high'}`;
    case 'VOLUME_SPIKE': return `Volume ≥ ${fmt(p.multiplier, 2)}× average`;
    case 'ATR': return `ATR(${fmt(p.period, 14)}) ${fmt(p.condition, '>')} ${fmt(p.value, 0)}`;
    case 'STOCHASTIC': return `Stochastic(${fmt(p.kPeriod, 14)}, ${fmt(p.dPeriod, 3)}) ${words(p.condition || 'k_below')}${['k_cross_above_d', 'k_cross_below_d'].includes(p.condition) ? '' : ` ${fmt(p.value, 20)}`}`;
    case 'ADX': return `ADX(${fmt(p.period, 14)}) ${fmt(p.condition, '>')} ${fmt(p.value, 25)}`;
    case 'DMI': return `DMI ${p.direction === 'bearish' ? 'bearish' : 'bullish'}`;
    case 'SUPERTREND': return `Supertrend ${words(p.condition || 'bullish')}`;
    case 'ICHIMOKU': return `Ichimoku ${words(p.condition || 'above_cloud')}`;
    case 'VWAP': return `Price ${words(p.condition || 'above')} VWAP`;
    case 'STOCH_RSI': return `Stoch RSI ${words(p.condition || 'k_below')}${['k_cross_above_d', 'k_cross_below_d'].includes(p.condition) ? '' : ` ${fmt(p.value, 20)}`}`;
    case 'CCI': return `CCI(${fmt(p.period, 20)}) ${words(p.condition || 'above')} ${fmt(p.value, 100)}`;
    case 'WILLIAMS_R': return `Williams %R(${fmt(p.period, 14)}) ${p.condition === 'above' ? 'above' : 'below'} ${fmt(p.value, -50)}`;
    case 'MFI': return `MFI(${fmt(p.period, 14)}) ${p.condition === 'below' ? 'below' : 'above'} ${fmt(p.value, 50)}`;
    case 'OBV': return `OBV ${words(p.condition || 'above_ema')}`;
    case 'PSAR': return `Parabolic SAR ${words(p.condition || 'bullish')}`;
    case 'CANDLE_PATTERN': return words(p.pattern || 'pattern');
    case 'NEAR_SUPPORT': return `Within ${fmt(p.pct, 1)}% of support`;
    case 'NEAR_RESISTANCE': return `Within ${fmt(p.pct, 1)}% of resistance`;
    case 'HIGHER_HIGH': return 'Higher high forms';
    case 'LOWER_LOW': return 'Lower low forms';
    case 'TREND_4H': return `4H trend ${p.direction || 'bullish'}`;
    case 'TREND_1H': return `1H trend ${p.direction || 'bullish'}`;
    case 'TREND_MTF': return `${fmt(p.timeframe, '4h')} trend ${p.direction || 'bullish'}`;
    case 'TREND_ALIGN': return `${fmt(p.tfA, '1h')} + ${fmt(p.tfB, '4h')} ${p.alignment || 'full'} alignment`;
    case 'TRADING_HOURS': return `Trade ${fmt(p.startHour, 0)}:00–${fmt(p.endHour, 23)}:00${p.timezone ? ` (${p.timezone})` : ''}`;
    case 'DAY_OF_WEEK': return `Trade ${fmt(p.days, 'Mon–Fri')}`;
    case 'TRADINGVIEW_SIGNAL': return `TradingView ${p.direction || 'any'} signal${p.signal ? ` “${p.signal}”` : ''}`;
    case 'ENTER_POSITION': {
      const stop = p.stopMode === 'atr'
        ? `SL ${fmt(p.atrMult, 2)}×ATR(${fmt(p.atrPeriod, 20)})`
        : `SL ${fmt(p.slPnl, 0)}`;
      return `${String(p.direction || 'long').toUpperCase()} · ${fmt(p.sizeValue, 2)}${p.sizeType === 'fixed_usdt' ? ' USDT' : '%'} · ${fmt(p.leverage, 1)}x · ${stop} / TP ${fmt(p.tpPnl, 0)}`;
    }
    case 'EXIT_POSITION': return 'Close the open position';
    case 'ALERT_ONLY': return 'Send an alert without placing an order';
    default: return BLOCK_LABELS[block?.type] || block?.type || 'Block';
  }
}

// Cheap, tolerant JSON extraction — providers sometimes wrap the object in
// prose or fences even when told not to.
function parseAssistantJson(text) {
  const raw = String(text || '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      const parsed = JSON.parse(raw.slice(start, end + 1));
      if (parsed && typeof parsed === 'object') return parsed;
    } catch { /* fall through to prose */ }
  }
  return null;
}

// ── Tiny markdown renderer (paragraphs, bullets, **bold**, `code`) ────
function renderInline(text) {
  const parts = String(text).split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**')) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (part.startsWith('`') && part.endsWith('`')) return <code key={i}>{part.slice(1, -1)}</code>;
    return <span key={i}>{part}</span>;
  });
}

function MessageText({ text }) {
  const lines = String(text || '').split('\n');
  const nodes = [];
  let bullets = [];
  const flush = () => {
    if (!bullets.length) return;
    nodes.push(<ul key={`ul-${nodes.length}`}>{bullets.map((b, i) => <li key={i}>{renderInline(b)}</li>)}</ul>);
    bullets = [];
  };
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^[-*•]\s+/.test(trimmed)) {
      bullets.push(trimmed.replace(/^[-*•]\s+/, ''));
      continue;
    }
    flush();
    if (!trimmed) continue;
    nodes.push(<p key={`p-${nodes.length}`}>{renderInline(trimmed.replace(/^#+\s*/, ''))}</p>);
  }
  flush();
  return nodes.length ? nodes : <p />;
}

function greeting(isForex = false) {
  return {
    id: `m_${uid()}`,
    role: 'assistant',
    text: isForex
      ? "Hi! I'm Scanr AI Copilot. Ask me about a forex pair, gold, a chart, risk, or trading concepts — or describe a strategy or a custom indicator you want me to build."
      : "Hi! I'm Scanr AI Copilot. Ask me about a coin, a chart, risk, or trading concepts — or describe a strategy or a custom indicator you want me to build.",
    suggestions: suggestionsFor(isForex),
    proposal: null,
  };
}

// ── Proposal card (design anatomy) ───────────────────────────────────
const BRANCH_LABELS = { if: 'IF', elseif: 'ELSE IF', else: 'ELSE' };

function BlockRuleList({ blocks }) {
  if (!blocks?.length) return null;
  return (
    <ul>
      {blocks.map((block, index) => (
        <li key={block.id || `blk-${index}`}>
          <span className="proposal-rule-type">{BLOCK_LABELS[block.type] || block.type}</span>
          <span className="proposal-rule-text">{blockSummary(block)}</span>
        </li>
      ))}
    </ul>
  );
}

function BranchRules({ branch, level = 0 }) {
  const type = branch.type === 'elseif' ? 'elseif' : branch.type === 'else' ? 'else' : 'if';
  return (
    <div className="proposal-rule-group proposal-branch-group" style={level ? { marginLeft: level * 14 } : undefined}>
      <div className="proposal-rule-label">
        <i className="fa-solid fa-code-branch" /> {level ? 'NESTED ' : ''}{BRANCH_LABELS[type]} <span style={{ opacity: .6 }}>· {branch.timeframe || '—'}</span>
      </div>
      {type !== 'else' && (
        branch.conditions?.length
          ? <BlockRuleList blocks={branch.conditions} />
          : <div className="proposal-rule-text" style={{ padding: '2px 0 4px' }}>No conditions (runs when earlier branches fail)</div>
      )}
      {branch.actions?.length ? <BlockRuleList blocks={branch.actions} /> : null}
      {(branch.children || []).map((child, index) => <BranchRules key={child.id || index} branch={child} level={level + 1} />)}
    </div>
  );
}

function countBranchBlocks(branches) {
  return (branches || []).reduce((sum, branch) => (
    sum + (branch.conditions?.length || 0) + (branch.actions?.length || 0) + countBranchBlocks(branch.children || [])
  ), 0);
}

function ProposalRules({ proposal }) {
  const filters = proposal.canvas?.filters || [];
  const branches = proposal.canvas?.ifBlocks || [];
  const exits = proposal.canvas?.exitConditions || [];
  const total = filters.length + exits.length + countBranchBlocks(branches);
  if (!total) return null;
  return (
    <details className="proposal-rules">
      <summary>
        <i className="fa-solid fa-list-check" />
        <span>View rules</span>
        <em>{total} block{total === 1 ? '' : 's'}</em>
        <i className="fa-solid fa-chevron-down" />
      </summary>
      <div className="proposal-rule-groups">
        {filters.length > 0 && (
          <div className="proposal-rule-group">
            <div className="proposal-rule-label"><i className="fa-solid fa-filter" /> Filters</div>
            <BlockRuleList blocks={filters} />
          </div>
        )}
        {branches.map((branch, index) => <BranchRules key={branch.id || `branch-${index}`} branch={branch} />)}
        {exits.length > 0 && (
          <div className="proposal-rule-group">
            <div className="proposal-rule-label"><i className="fa-solid fa-right-from-bracket" /> Exit conditions</div>
            <BlockRuleList blocks={exits} />
          </div>
        )}
      </div>
    </details>
  );
}

function summarizeBranches(branches) {
  const actions = [];
  const conditions = [];
  const walk = (list) => {
    for (const branch of list || []) {
      actions.push(...(branch.actions || []));
      conditions.push(...(branch.conditions || []));
      walk(branch.children || []);
    }
  };
  walk(branches);
  const entries = actions.filter((block) => block.type === 'ENTER_POSITION');
  const directions = [...new Set(entries.map((b) => (b.params?.direction === 'short' ? 'Short' : 'Long')))];
  const leverages = [...new Set(entries.map((b) => `${Math.max(1, Number(b.params?.leverage) || 1)}x`))];
  const sizes = [...new Set(entries.map((b) => {
    const value = Number(b.params?.sizeValue) || 0;
    return b.params?.sizeType === 'fixed_usdt' ? `${value} USDT margin` : `${value}% of capital as margin`;
  }))];
  const stops = [...new Set(entries.map((b) => {
    const p = b.params || {};
    if (p.stopMode === 'atr') return `${Number(p.atrMult) || 2}× ATR(${Number(p.atrPeriod) || 20}) stop`;
    if (p.stopMode === 'percent') return `${Number(p.slPct) || 0}% stop`;
    const sl = Number(p.slPnl) || 0;
    const tp = Number(p.tpPnl) || 0;
    return `${sl > 0 ? `$${sl} stop` : 'No stop'} · ${tp > 0 ? `$${tp} target` : 'No target'}`;
  }))];
  return {
    entry: entries[0] || null,
    directions,
    leverages,
    sizes,
    stops,
    direction: directions.length ? directions.join(' / ') : '—',
    leverage: leverages.length ? leverages.join(' / ') : '—',
    sizeText: sizes.length ? sizes.join(' / ') : '',
    protection: stops.length ? stops.join(' / ') : '',
  };
}

function ProposalCard({ proposal, busy, onBuild, onAdjust, editingName = '' }) {
  const branches = proposal.canvas?.ifBlocks || [];
  const summary = summarizeBranches(branches);
  const direction = summary.direction;
  const leverage = summary.leverage;
  const formatPair = (symbol) => {
    const sm = String(symbol || '');
    const quote = ['USDT', 'USDC', 'FDUSD', 'BTC', 'ETH', 'BNB'].find((q) => sm.endsWith(q) && sm.length > q.length);
    return quote ? `${sm.slice(0, -quote.length)} / ${quote}` : sm;
  };
  const pairs = (proposal.pairs?.length ? proposal.pairs : [proposal.pair]).filter(Boolean);
  const pairLabel = pairs.map(formatPair).join(' · ');
  const positionSize = summary.sizeText || proposal.risk;
  const protection = summary.protection || proposal.protection || 'Stop loss on every entry';
  return (
    <>
      <div className="proposal-card">
        <div className="proposal-head">
          <div>
            <span className="proposal-label">PROPOSED STRATEGY · REVIEW REQUIRED</span>
            <h3>{proposal.name}</h3>
          </div>
          <span className="proposal-tag"><i className="fa-solid fa-flask" /> Paper first</span>
        </div>
        <div className="proposal-grid">
          <div><small>{pairs.length > 1 ? 'Pairs' : 'Pair'}</small><strong>{pairLabel}</strong></div>
          <div><small>Timeframe</small><strong>{proposal.timeframe}</strong></div>
          <div><small>Direction</small><strong>{direction}</strong></div>
          <div><small>Leverage</small><strong>{leverage}</strong></div>
          <div><small>Entry</small><strong>{proposal.entry || 'See rules'}</strong></div>
          <div><small>Exit</small><strong>{proposal.exit || 'See rules'}</strong></div>
          <div><small>Position size</small><strong>{positionSize}</strong></div>
          <div><small>Protection</small><strong>{protection}</strong></div>
        </div>
        <ProposalRules proposal={proposal} />
        <div className="proposal-foot">
          <i className="fa-solid fa-circle-info" />
          This is a rule proposal, not a return forecast. Confirm the logic and test it before using real funds.
        </div>
      </div>
      <div className="proposal-actions">
        <button className="btn btn-primary btn-sm" onClick={onBuild} disabled={busy} type="button">
          <i className="fa-solid fa-check" /> {busy ? 'Creating…' : 'Yes, build this'}
        </button>
        <button className="btn btn-secondary btn-sm" onClick={onAdjust} disabled={busy} type="button">
          <i className="fa-solid fa-pen" /> No, let me adjust it
        </button>
      </div>
    </>
  );
}

function IndicatorStepList({ steps }) {
  return (
    <div className="proposal-rule-groups">
      {steps.map((step, index) => (
        <div className="proposal-rule-group" key={step.id || index}>
          <div className="proposal-rule-label">
            <i className="fa-solid fa-wave-square" /> {index + 1}. {step.type} <span style={{ opacity: .6 }}>· {step.id}</span>
          </div>
          <div className="proposal-rule-text" style={{ fontSize: 12, lineHeight: 1.5 }}>
            {Object.keys(step.inputs || {}).length > 0 && (
              <>inputs: {Object.entries(step.inputs).map(([k, v]) => `${k} ← ${v}`).join(', ')}　</>
            )}
            {Object.keys(step.params || {}).length > 0 && (
              <>{Object.entries(step.params).map(([k, v]) => `${k}: ${v}`).join(' · ')}</>
            )}
            {!Object.keys(step.inputs || {}).length && !Object.keys(step.params || {}).length && '{}'}
          </div>
        </div>
      ))}
    </div>
  );
}

function IndicatorProposalCard({ proposal, busy, onBuild, onAdjust }) {
  const steps = proposal.steps || [];
  return (
    <>
      <div className="proposal-card">
        <div className="proposal-head">
          <div>
            <span className="proposal-label">PROPOSED CUSTOM INDICATOR · REVIEW REQUIRED</span>
            <h3>{proposal.name}</h3>
          </div>
          <span className="proposal-tag"><i className="fa-solid fa-wave-square" /> Custom indicator</span>
        </div>
        {(proposal.description || proposal.summary) && (
          <div style={{ padding: '10px 14px', fontSize: 12.5, lineHeight: 1.55, color: 'var(--text-secondary)' }}>
            {proposal.description && <div>{proposal.description}</div>}
            {proposal.summary && <div style={{ marginTop: 4, opacity: .8 }}>{proposal.summary}</div>}
          </div>
        )}
        <ProposalRulesShell count={steps.length}>
          <IndicatorStepList steps={steps} />
        </ProposalRulesShell>
        <div className="proposal-foot">
          <i className="fa-solid fa-circle-info" />
          Saved to Indicator Builder — preview it on a chart and test it before using it in a strategy or bot.
        </div>
      </div>
      <div className="proposal-actions">
        <button className="btn btn-primary btn-sm" onClick={onBuild} disabled={busy} type="button">
          <i className="fa-solid fa-check" /> {busy ? 'Creating…' : 'Yes, build this indicator'}
        </button>
        <button className="btn btn-secondary btn-sm" onClick={onAdjust} disabled={busy} type="button">
          <i className="fa-solid fa-pen" /> No, let me adjust it
        </button>
      </div>
    </>
  );
}

function ProposalRulesShell({ count, children }) {
  return (
    <details className="proposal-rules">
      <summary>
        <i className="fa-solid fa-list-check" />
        <span>View steps</span>
        <em>{count} step{count === 1 ? '' : 's'}</em>
        <i className="fa-solid fa-chevron-down" />
      </summary>
      {children}
    </details>
  );
}

// Recent chats order: pinned first (most recently pinned on top), then the rest
// by last update — mirrors the server's /api/copilot/chats sort.
function sortChatList(list) {
  return [...(list || [])].sort((a, b) => {
    const ap = Boolean(a?.pinned); const bp = Boolean(b?.pinned);
    if (ap !== bp) return ap ? -1 : 1;
    if (ap && bp) return new Date(b.pinnedAt || 0).getTime() - new Date(a.pinnedAt || 0).getTime();
    return new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime();
  });
}

function chatTimeAgo(value) {
  const t = new Date(value || 0).getTime();
  if (!Number.isFinite(t) || !t) return '';
  const diff = Math.max(0, Date.now() - t);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days}d ago`;
  return new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

function copilotNorm(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function copilotNameInText(text, items) {
  const padded = ` ${copilotNorm(text)} `;
  const matches = (items || [])
    .map((item) => ({ item, name: copilotNorm(item?.name) }))
    .filter(({ name }) => name.length >= 5 && padded.includes(` ${name} `));
  matches.sort((a, b) => b.name.length - a.name.length);
  return matches[0]?.item || null;
}

// Work out whether a Copilot message is editing a saved strategy/indicator or
// asking for a brand-new one. Users type things like "edit RSI Mean Reversion:
// add an else-if" or just "now make it 4h" after building something, without a
// sidebar selection; those must resolve to the existing record instead of
// producing a duplicate with the same name.
function resolveCopilotTarget(text, { editing, editingIndicator, strategies, indicators, messages }) {
  const raw = String(text || '');
  const t = copilotNorm(raw);
  const wantsIndicator = /\bindicators?\b/.test(t);
  const wantsStrategy = /\b(strateg(?:y|ies)|bots?)\b/.test(t);
  const negatedCreate = /\b(?:not|dont|don t|never|instead of)\s+(?:to\s+)?(?:create|make|build|adding|duplicate)\b/.test(t)
    || /\binstead of (?:creating|making|building)\b/.test(t)
    || /\bedit (?:it|this|that|the (?:same|existing))\b/.test(t);
  const startEdit = /^(edit|modify|update|change|add|append|remove|delete|rename|fix|adjust|tweak)\b/.test(t);
  const startCreate = /^(create|build|make|design|draft|generate|write|new|another)\b/.test(t);
  const newPhrase = /\b(?:new|another|separate|different|second|fresh)\s+(?:strategy|bot|indicator|one)\b/.test(t)
    || /\b(?:from scratch|start over)\b/.test(t);
  let explicitCreate = false;
  if (newPhrase) explicitCreate = true;
  else if (startCreate && !startEdit) {
    explicitCreate = /\b(?:a|an|me|us|my|some)\s+(?:new\s+)?(?:\w+\s+){0,5}(?:strategy|bot|indicator)\b/.test(t)
      || /^(create|build|make|design|draft|generate|write)\s+(?:me\s+)?(?:a|an)\b/.test(t);
  }
  if (startEdit || negatedCreate) explicitCreate = false;
  if (explicitCreate) return null;

  // 1. A saved record whose name the user typed in the message.
  const strategyMatch = copilotNameInText(raw, strategies);
  const indicatorMatch = copilotNameInText(raw, indicators);
  if (strategyMatch && indicatorMatch) {
    if (wantsIndicator && !wantsStrategy) return { kind: 'indicator', item: indicatorMatch };
    if (wantsStrategy && !wantsIndicator) return { kind: 'strategy', item: strategyMatch };
    return strategyMatch.name.length >= indicatorMatch.name.length
      ? { kind: 'strategy', item: strategyMatch }
      : { kind: 'indicator', item: indicatorMatch };
  }
  if (strategyMatch) return { kind: 'strategy', item: strategyMatch };
  if (indicatorMatch) return { kind: 'indicator', item: indicatorMatch };

  // 2. The explicitly selected editing context.
  if (editing && (!wantsIndicator || wantsStrategy)) return { kind: 'strategy', item: editing };
  if (editingIndicator && (!wantsStrategy || wantsIndicator)) return { kind: 'indicator', item: editingIndicator };

  // 3. Follow-up in the same conversation: keep editing the last built record.
  for (let i = (messages || []).length - 1; i >= 0; i--) {
    const built = messages[i]?.built;
    if (!built) continue;
    if (built.strategyId) {
      const item = (strategies || []).find((s) => String(s._id) === String(built.strategyId));
      if (item) return { kind: 'strategy', item };
    }
    if (built.indicatorId) {
      const item = (indicators || []).find((s) => String(s._id) === String(built.indicatorId));
      if (item) return { kind: 'indicator', item };
    }
  }
  return null;
}

export default function StrategyAI() {
  const navigate = useNavigate();
  const { user, activeMode } = useAuth();
  const isForex = activeMode === 'forex';
  const { confirm } = useConfirm();

  const [messages, setMessages] = useState(() => [greeting(isForex)]);
  const [prompt, setPrompt] = useState('');
  const [sending, setSending] = useState(false);
  const [buildingId, setBuildingId] = useState(null);
  const [providers, setProviders] = useState([]); // provider picker state
  const [providerId, setProviderId] = useState('');
  const [providersLoaded, setProvidersLoaded] = useState(false);
  const [strategies, setStrategies] = useState([]);
  const [strategiesLoaded, setStrategiesLoaded] = useState(false);
  const [indicators, setIndicators] = useState([]);
  const [indicatorsLoaded, setIndicatorsLoaded] = useState(false);
  const [chats, setChats] = useState([]);
  const [chatsLoaded, setChatsLoaded] = useState(false);
  const [activeChatId, setActiveChatId] = useState(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [chatLoading, setChatLoading] = useState(false);
  const [editing, setEditing] = useState(null);
  const [restoreEditingId, setRestoreEditingId] = useState(null);
  const [editingIndicator, setEditingIndicator] = useState(null);
  const [restoreEditingIndicatorId, setRestoreEditingIndicatorId] = useState(null);
  const [strategyAction, setStrategyAction] = useState(null);
  const [actionName, setActionName] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState(null);
  // Remaining free Copilot chats today (server-managed pool) — shown to every
  // role in the chat header instead of the old model pill / refresh / plus.
  const [copilot, setCopilot] = useState(null);
  // Per-chat 3-dot menu (rename / pin / delete) in Recent chats.
  const [chatMenuId, setChatMenuId] = useState(null);
  const [renamingId, setRenamingId] = useState(null);
  const [renameValue, setRenameValue] = useState('');
  const [chatBusyId, setChatBusyId] = useState('');

  const messagesRef = useRef(null);
  const promptRef = useRef(null);
  const newChatRef = useRef(null);
  const noticeTimerRef = useRef(null);
  const sendingRef = useRef(false);
  const buildingRef = useRef(false);
  const creatingChatRef = useRef(false);
  const saveTimerRef = useRef(null);

  const activeProvider = useMemo(
    () => providers.find((p) => p._id === providerId) || providers.find((p) => p.isDefault) || providers[0] || null,
    [providers, providerId],
  );

  const loadProviders = useCallback(async () => {
    try {
      const j = await api.get('/api/ai/providers');
      if (!j?.ok) return;
      const list = j.providers || [];
      setProviders(list);
      if (j.copilot) setCopilot(j.copilot);
      setProviderId((current) => {
        if (current && list.some((p) => p._id === current)) return current;
        return (list.find((p) => p.isDefault) || list[0])?._id || '';
      });
    } catch { /* banner explains the missing connection */ }
    finally { setProvidersLoaded(true); }
  }, []);

  useEffect(() => { loadProviders(); }, [loadProviders]);

  // Grow the single-line input into a small multi-line composer as the user types.
  useEffect(() => {
    const el = promptRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(120, Math.max(22, el.scrollHeight))}px`;
  }, [prompt]);

  useEffect(() => {
    if (!strategyAction) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape' && !actionBusy) {
        setStrategyAction(null);
        setActionError('');
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [strategyAction, actionBusy]);

  const loadChats = useCallback(async () => {
    try {
      const j = await api.get('/api/copilot/chats');
      if (j?.ok) setChats(j.chats || []);
    } catch { /* the copilot still works without history */ }
    finally { setChatsLoaded(true); }
  }, []);
  useEffect(() => { loadChats(); }, [loadChats]);

  // Auto-save the conversation (server-side, per user) after every change.
  // A new chat is created on the first user message; later changes update it.
  useEffect(() => {
    if (!chatsLoaded) return undefined;
    const hasUser = messages.some((m) => m.role === 'user');
    if (!hasUser) return undefined;
    clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(async () => {
      try {
        const payload = { messages, editingStrategyId: editing?._id || '', editingIndicatorId: editingIndicator?._id || '' };
        if (activeChatId) {
          const j = await api.put(`/api/copilot/chats/${activeChatId}`, payload);
          if (j?.ok && j.chat) {
            setChats((prev) => {
              const existing = prev.find((c) => c._id === activeChatId) || {};
              const last = [...messages].reverse().find((m) => m?.text);
              const updated = { ...existing, ...j.chat, pinned: existing.pinned, pinnedAt: existing.pinnedAt, preview: last ? String(last.text).replace(/\s+/g, ' ').slice(0, 120) : existing.preview || '' };
              return sortChatList([updated, ...prev.filter((c) => c._id !== activeChatId)]);
            });
          }
        } else if (!creatingChatRef.current) {
          creatingChatRef.current = true;
          try {
            const j = await api.post('/api/copilot/chats', payload);
            if (j?.ok && j.chat?._id) {
              const last = [...messages].reverse().find((m) => m?.text);
              setActiveChatId(j.chat._id);
              setChats((prev) => sortChatList([{ _id: j.chat._id, title: j.chat.title, updatedAt: j.chat.updatedAt, pinned: false, preview: last ? String(last.text).replace(/\s+/g, ' ').slice(0, 120) : '' }, ...prev]));
            }
          } finally { creatingChatRef.current = false; }
        }
      } catch { /* keep the conversation in memory if saving fails */ }
    }, 260);
    return () => clearTimeout(saveTimerRef.current);
  }, [chatsLoaded, messages, editing, editingIndicator, activeChatId]);

  async function openChat(chatId) {
    if (!chatId || chatId === activeChatId || chatLoading) return;
    setHistoryOpen(false);
    setChatLoading(true);
    try {
      const j = await api.get(`/api/copilot/chats/${chatId}`);
      if (!j?.ok || !j.chat) throw new Error(j?.error || 'Could not load that conversation.');
      const chat = j.chat;
      setActiveChatId(chat._id);
      setMessages(Array.isArray(chat.messages) && chat.messages.length ? chat.messages : [greeting(isForex)]);
      setEditing(null);
      setRestoreEditingId(chat.editingStrategyId || null);
      setEditingIndicator(null);
      setRestoreEditingIndicatorId(chat.editingIndicatorId || null);
      setPrompt('');
    } catch (e) {
      showNotice(e.message || 'Could not load that conversation.');
    } finally {
      setChatLoading(false);
    }
  }

  async function deleteChat(chatId, event) {
    event?.stopPropagation?.();
    setChatMenuId(null);
    setRenamingId(null);
    const ok = await confirm({
      title: 'Delete this conversation?',
      message: 'The saved chat messages will be removed. Strategies or indicators you already created from it stay saved.',
      confirmLabel: 'Delete chat',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      const j = await api.del(`/api/copilot/chats/${chatId}`);
      if (!j?.ok) throw new Error(j?.error || 'Could not delete that conversation.');
      setChats((prev) => prev.filter((c) => c._id !== chatId));
      if (activeChatId === chatId) {
        setActiveChatId(null);
        setMessages([greeting(isForex)]);
        setEditing(null);
        setRestoreEditingId(null);
        setEditingIndicator(null);
        setRestoreEditingIndicatorId(null);
      }
    } catch (e) {
      showNotice(e.message || 'Could not delete that conversation.');
    }
  }

  // 3-dot chat menu: close on outside click / Escape.
  useEffect(() => {
    if (!chatMenuId) return undefined;
    const onDocClick = (event) => {
      if (event.target?.closest?.('.ai-chat-menu, .ai-history-more')) return;
      setChatMenuId(null);
    };
    const onKey = (event) => { if (event.key === 'Escape') setChatMenuId(null); };
    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [chatMenuId]);

  function startRename(chat) {
    setChatMenuId(null);
    setRenamingId(chat._id);
    setRenameValue(chat.title || 'New conversation');
  }

  async function commitRename(chatId) {
    const title = renameValue.replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!title) { setRenamingId(null); return; }
    setChatBusyId(chatId);
    try {
      const j = await api.put(`/api/copilot/chats/${chatId}`, { title });
      if (!j?.ok) throw new Error(j?.error || 'Could not rename that conversation.');
      setChats((prev) => prev.map((c) => (c._id === chatId ? { ...c, title: j.chat?.title || title } : c)));
      setRenamingId(null);
    } catch (e) {
      showNotice(e.message || 'Could not rename that conversation.');
    } finally {
      setChatBusyId('');
    }
  }

  async function togglePin(chat) {
    setChatMenuId(null);
    setChatBusyId(chat._id);
    try {
      const nextPinned = !chat.pinned;
      const j = await api.put(`/api/copilot/chats/${chat._id}`, { pinned: nextPinned });
      if (!j?.ok) throw new Error(j?.error || 'Could not update that conversation.');
      setChats((prev) => sortChatList(prev.map((c) => (c._id === chat._id
        ? { ...c, pinned: nextPinned, pinnedAt: nextPinned ? new Date().toISOString() : null }
        : c))));
    } catch (e) {
      showNotice(e.message || 'Could not update that conversation.');
    } finally {
      setChatBusyId('');
    }
  }

  const loadStrategies = useCallback(async () => {
    try {
      const j = await api.get('/api/strategy');
      if (j?.ok) setStrategies((j.strategies || []).filter((s) => (s.assetClass === 'forex') === isForex));
    } catch { /* the copilot still works without the library */ }
    finally { setStrategiesLoaded(true); }
  }, [isForex]);

  useEffect(() => { loadStrategies(); }, [loadStrategies]);

  const loadIndicators = useCallback(async () => {
    try {
      const j = await api.get('/api/indicators');
      if (j?.ok) setIndicators(j.indicators || []);
    } catch { /* the copilot still works without the indicator library */ }
    finally { setIndicatorsLoaded(true); }
  }, []);
  useEffect(() => { loadIndicators(); }, [loadIndicators]);

  // Reconnect a restored editing context once the strategy list is available.
  useEffect(() => {
    if (!restoreEditingId || editing) return;
    const found = strategies.find((s) => s._id === restoreEditingId);
    if (found) {
      setEditing(found);
      setRestoreEditingId(null);
    } else if (strategiesLoaded) {
      setRestoreEditingId(null);
    }
  }, [restoreEditingId, strategies, strategiesLoaded, editing]);

  useEffect(() => {
    if (!restoreEditingIndicatorId || editingIndicator) return;
    const found = indicators.find((item) => item._id === restoreEditingIndicatorId);
    if (found) {
      setEditingIndicator(found);
      setRestoreEditingIndicatorId(null);
    } else if (indicatorsLoaded) {
      setRestoreEditingIndicatorId(null);
    }
  }, [restoreEditingIndicatorId, indicators, indicatorsLoaded, editingIndicator]);

  useEffect(() => {
    const el = messagesRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, sending]);

  function goConnect() {
    try { sessionStorage.setItem('settings_tab', 'ai-provider'); } catch { /* ignore */ }
    navigate('/settings');
  }

  const showNotice = useCallback((message) => {
    setNotice(message);
    clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setNotice(null), 2600);
  }, []);

  useEffect(() => () => clearTimeout(noticeTimerRef.current), []);

  useEffect(() => {
    if (!historyOpen) return undefined;
    const onKey = (event) => { if (event.key === 'Escape') setHistoryOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [historyOpen]);

  function newConversation() {
    setHistoryOpen(false);
    setActiveChatId(null);
    setMessages([greeting(isForex)]);
    setEditing(null);
    setRestoreEditingId(null);
    setEditingIndicator(null);
    setRestoreEditingIndicatorId(null);
    setPrompt('');
    promptRef.current?.focus();
  }

  function startEditing(strategy) {
    setRestoreEditingId(null);
    setEditingIndicator(null);
    setRestoreEditingIndicatorId(null);
    setEditing(strategy);
    setMessages((prev) => [...prev, {
      id: `m_${uid()}`,
      role: 'assistant',
      text: `Editing **${strategy.name}**. Tell me what you want to change — an entry condition, timeframe, position size, or protection rule. I'll describe the proposed changes for your review.`,
      suggestions: ['Lower risk to 0.5% per trade', 'Use a 1H timeframe', 'Make the stop tighter'],
      proposal: null,
    }]);
    promptRef.current?.focus();
  }

  function clearEditing() {
    setEditing(null);
    setRestoreEditingId(null);
    setEditingIndicator(null);
    setRestoreEditingIndicatorId(null);
  }

  function openStrategyAction(strategy, type) {
    setStrategyAction({ strategy, type });
    setActionName(strategy?.name || '');
    setActionError('');
  }

  function closeStrategyAction() {
    setStrategyAction(null);
    setActionError('');
  }

  async function renameStrategy() {
    const target = strategyAction?.strategy;
    if (!target || strategyAction.type !== 'rename') return;
    const name = actionName.trim();
    if (!name) {
      setActionError('Enter a strategy name.');
      return;
    }
    if (name === target.name) {
      closeStrategyAction();
      return;
    }
    setActionBusy(true);
    setActionError('');
    try {
      const j = await api.put(`/api/strategy/${target._id}`, { name });
      if (!j?.ok) throw new Error(j?.error || 'Could not rename that strategy');
      setStrategies((prev) => prev.map((s) => (s._id === target._id ? { ...s, name } : s)));
      if (editing?._id === target._id) setEditing((e) => (e ? { ...e, name } : e));
      closeStrategyAction();
      showNotice('Strategy renamed');
    } catch (e) {
      setActionError(e.message || 'Could not rename that strategy');
    } finally {
      setActionBusy(false);
    }
  }

  async function deleteStrategy() {
    const target = strategyAction?.strategy;
    if (!target || strategyAction.type !== 'delete') return;
    setActionBusy(true);
    setActionError('');
    try {
      const j = await api.del(`/api/strategy/${target._id}`);
      if (!j?.ok) throw new Error(j?.error || 'Could not delete that strategy');
      setStrategies((prev) => prev.filter((s) => s._id !== target._id));
      if (editing?._id === target._id) {
        setEditing(null);
        setRestoreEditingId(null);
      }
      closeStrategyAction();
      showNotice('Strategy deleted');
    } catch (e) {
      setActionError(e.message || 'Could not delete that strategy');
    } finally {
      setActionBusy(false);
    }
  }

  function requestEditPick() {
    if (!strategies.length) {
      setMessages((prev) => [...prev, {
        id: `m_${uid()}`,
        role: 'assistant',
        text: 'You have no saved strategies yet. Describe a new idea below and I will draft the first one.',
        suggestions: suggestionsFor(isForex),
        proposal: null,
      }]);
      return;
    }
    newChatRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    setMessages((prev) => [...prev, {
      id: `m_${uid()}`,
      role: 'assistant',
      text: 'Pick a strategy from **Your strategies** on the left to edit it, or describe a brand-new idea below.',
      suggestions: [],
      proposal: null,
    }]);
  }

  async function send(textOverride) {
    const text = (textOverride ?? prompt).trim();
    if (!text || sendingRef.current) return;
    if (!activeProvider) { goConnect(); return; }

    sendingRef.current = true;
    const userMessage = { id: `m_${uid()}`, role: 'user', text, suggestions: [], proposal: null };
    const history = [...messages, userMessage];
    setMessages(history);
    setPrompt('');
    setSending(true);

    const transcript = history
      .filter((m) => m.role === 'user' || (m.role === 'assistant' && !m.error))
      .map((m) => {
        let content = m.text || '';
        if (m.role === 'assistant' && m.proposal) {
          content += `\n\nCURRENT PROPOSAL RULES (exact values — keep every rule the user does not ask to change): ${proposalForContext(m.proposal)}`;
        }
        return { role: m.role, content };
      })
      .filter((m) => m.content.trim());

    // Resolve up front whether this message edits a saved strategy/indicator
    // (by name, current editing context, or a follow-up after a build) or
    // asks for a brand-new one.
    const target = resolveCopilotTarget(text, {
      editing, editingIndicator, strategies, indicators, messages,
    });
    if (target?.kind === 'strategy') {
      setEditing(target.item);
      setRestoreEditingId(null);
      setEditingIndicator(null);
      setRestoreEditingIndicatorId(null);
    } else if (target?.kind === 'indicator') {
      setEditingIndicator(target.item);
      setRestoreEditingIndicatorId(null);
      setEditing(null);
      setRestoreEditingId(null);
    } else if (editing || editingIndicator) {
      // The user explicitly asked for a new strategy/indicator.
      setEditing(null);
      setRestoreEditingId(null);
      setEditingIndicator(null);
      setRestoreEditingIndicatorId(null);
    }

    let system = SYSTEM_PROMPT;
    if (isForex) {
      system += `\n\nFOREX MODE OVERRIDES (these rules take precedence over any conflicting crypto instructions above):\n- The user is in FOREX mode (OANDA v20). Never propose crypto pairs (no BTCUSDT, ETHUSDT, USDT, etc.).\n- pairs MUST be OANDA canonical symbols in BASE_QUOTE form: ["EUR_USD"], ["GBP_USD","EUR_USD"], metals like ["XAU_USD"]. If the user names none, use ["EUR_USD"] and mention it.\n- timeframe MUST be one of: 1m, 5m, 15m, 30m, 1h, 2h, 4h, 1d. Default 15m. Never use 3m.\n- ENTER_POSITION uses OANDA units under the hood: risk_pct sizes units from account equity, stop distance and pip value; pct_capital / fixed_usdt (fixed account-currency margin) commit margin, with OANDA's margin rate determining leverage. pnl-mode slPnl/tpPnl are amounts in the OANDA account currency (usually USD), not USDT. Keep sizeType pct_capital / sizeValue 2 / leverage 1 as the default unless the user asks otherwise.\n- Do not describe Binance accounts, USDT fees, 24/7 crypto sessions, or funding. Forex trades Sunday 21:00 UTC to Friday 21:00 UTC and has spreads and financing.`;
    }
    if (target?.kind === 'strategy') {
      system += `\n\nCURRENT STRATEGY BEING EDITED (id ${target.item._id})\n${JSON.stringify({
        name: target.item.name,
        pairs: target.item.coins || [],
        timeframe: target.item.timeframe,
        blocks: target.item.blocks,
      })}\nReturn a complete replacement strategy proposal in blocks.ifBlocks form that keeps everything the user did not ask to change: the same name, the same pairs, the same timeframe, every filter, every exitCondition and EVERY branch (if / elseif / else) with its conditions, actions and children in the same order. Change only what the user asked to change. This is an EDIT of the saved strategy above, not a new strategy.`;
    } else if (target?.kind === 'indicator') {
      system += `\n\nCURRENT INDICATOR BEING EDITED (id ${target.item._id})\n${JSON.stringify({
        kind: 'indicator',
        name: target.item.name,
        description: target.item.description || '',
        steps: target.item.steps,
      })}\nReturn a complete replacement indicator proposal (kind:"indicator") that keeps the same name and every step the user did not ask to change (same ids for unchanged steps, inputs only point to earlier ids, ends with exactly one OUTPUT). Change only what the user asked to change. This is an EDIT of the saved indicator above, not a new indicator.`;
    }

    try {
      const j = await api.post('/api/ai/chat', {
        messages: transcript,
        providerId: activeProvider._id,
        system,
        temperature: 0.4,
      });
      if (j.copilot) setCopilot(j.copilot);
      const parsed = parseAssistantJson(j.reply);
      const proposal = normalizeProposal(parsed?.proposal, { isForex });
      const replyText = parsed
        ? (String(parsed.reply || '').trim() || 'Here is the draft. Review the rules before saving it.')
        : (String(j.reply || '').trim() || 'I could not phrase that. Ask me again another way.');
      const suggestions = Array.isArray(parsed?.suggestions)
        ? parsed.suggestions
          .filter((s) => typeof s === 'string' && s.trim())
          // The app renders real test/open buttons after a save; a chat chip
          // that claims to do it only wastes the user's next message.
          .filter((s) => !/^(test (this|the) strategy|open (it|this) in|back to strategies|open the builder)/i.test(s.trim()))
          .slice(0, 3)
        : [];
      setMessages((prev) => [...prev, {
        id: `m_${uid()}`,
        role: 'assistant',
        text: replyText,
        suggestions,
        proposal,
        // Remember which saved strategy/indicator this proposal was drafted
        // for. Building it later must update that record, not create a new one.
        editTargetId: target?.item?._id ? String(target.item._id) : null,
        editTargetKind: target?.kind || null,
      }]);
    } catch (e) {
      if (e?.data?.copilot) setCopilot(e.data.copilot);
      setMessages((prev) => [...prev, {
        id: `m_${uid()}`,
        role: 'assistant',
        text: 'The request did not go through.',
        suggestions: [],
        proposal: null,
        error: e.message || 'Unknown error',
        retry: text,
      }]);
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  async function build(messageId, proposal, editTargetId = null) {
    if (buildingRef.current) return;
    buildingRef.current = true;
    setBuildingId(messageId);
    try {
      if (proposal.kind === 'indicator') {
        const targetIndicator = editTargetId
          ? (indicators.find((item) => String(item._id) === String(editTargetId))
            || (String(editingIndicator?._id) === String(editTargetId) ? editingIndicator : null))
          : null;
        const indicatorName = targetIndicator?.name || proposal.name;
        const body = {
          name: indicatorName,
          description: proposal.description || proposal.summary || '',
          steps: proposal.steps,
        };
        const j = targetIndicator
          ? await api.put(`/api/indicators/${targetIndicator._id}`, body)
          : await api.post('/api/indicators', body);
        if (!j?.ok || !j.indicator?._id) throw new Error(j?.error || 'Could not save the indicator');
        const savedIndicator = { ...(targetIndicator || {}), ...j.indicator };
        setIndicators((prev) => {
          const exists = prev.some((item) => String(item._id) === String(savedIndicator._id));
          return exists
            ? prev.map((item) => (String(item._id) === String(savedIndicator._id) ? { ...item, ...savedIndicator } : item))
            : [savedIndicator, ...prev];
        });
        setMessages((prev) => prev.map((m) => (m.id === messageId
          ? { ...m, built: { indicatorId: String(savedIndicator._id), name: indicatorName, kind: 'indicator', edited: Boolean(targetIndicator) } }
          : m)));
        // Keep editing this indicator so conversational follow-ups update it.
        setEditingIndicator(savedIndicator);
        setRestoreEditingIndicatorId(null);
        setEditing(null);
        setRestoreEditingId(null);
        showNotice(targetIndicator ? 'Indicator updated in Indicator Builder' : 'Indicator saved to Indicator Builder');
        loadIndicators();
        return;
      }
      const normalizeBranch = (branch) => ({
        ...branch,
        timeframe: normalizeTimeframe(branch.timeframe, proposal.timeframe, isForex),
        children: (branch.children || []).map(normalizeBranch),
      });
      const canvas = proposal.canvas || {};
      const blocks = {
        ...canvas,
        ifBlocks: (canvas.ifBlocks || []).map(normalizeBranch),
      };
      const target = editTargetId
        ? (strategies.find((s) => String(s._id) === String(editTargetId))
          || (String(editing?._id) === String(editTargetId) ? editing : null))
        : null;
      const proposedPairs = (proposal.pairs?.length ? proposal.pairs : [proposal.pair]).filter(Boolean);
      // Editing must not silently drop the other coins of a multi-pair strategy
      // when the request only changes a rule. Keep the target's pairs unless the
      // proposal actually names a different pair (or a new pair list).
      const keepTargetPairs = target
        && (target.coins || []).length > 1
        && proposedPairs.length === 1
        && proposedPairs[0] === target.coins[0];
      const coins = keepTargetPairs ? [...target.coins] : [...new Set(proposedPairs)];
      // An edit keeps the saved name so a rule change never accidentally
      // renames (or duplicates) the user's strategy.
      const finalName = target?.name || proposal.name;
      const entryActions = [];
      const collectEntries = (list) => {
        for (const branch of list || []) {
          for (const block of branch.actions || []) if (block.type === 'ENTER_POSITION') entryActions.push(block);
          collectEntries(branch.children || []);
        }
      };
      collectEntries(canvas.ifBlocks || []);
      const slPnl = Number(entryActions[0]?.params?.slPnl) || 0;
      // A $50 default drawdown guardrail would stop trading after the first
      // stop on a strategy whose stop is $50+; scale it to three stops instead.
      const derivedDrawdown = slPnl > 0 ? Math.max(50, Math.ceil(slPnl * 3 + 20)) : 50;
      const payload = {
        name: finalName,
        blocks,
        coins,
        timeframe: proposal.timeframe,
        extraTimeframes: target?.extraTimeframes || [],
        scanInterval: target?.scanInterval || 30,
        maxTradesPerDay: target?.maxTradesPerDay || 3,
        dailyDrawdownLimit: target?.dailyDrawdownLimit || derivedDrawdown,
        exchange: target?.exchange || (isForex ? 'oanda' : 'binance'),
        venue: isForex ? 'oanda' : 'binance',
        assetClass: isForex ? 'forex' : 'crypto',
        // Editing a bot must keep its connected execution account (for example
        // Binance Demo / Live); only a brand-new strategy starts unbound.
        exchangeAccount: target ? (target.exchangeAccount || '') : '',
      };
      let strategyId = editTargetId ? String(editTargetId) : null;
      let savedStrategy = null;
      if (strategyId) {
        const j = await api.put(`/api/strategy/${strategyId}`, payload);
        if (!j?.ok) throw new Error(j?.error || 'Could not update the strategy');
        savedStrategy = { ...(target || {}), ...payload, ...(j.strategy || {}), _id: strategyId };
      } else {
        const j = await api.post('/api/strategy', payload);
        if (!j?.ok || !j.strategy?._id) throw new Error(j?.error || 'Could not create the strategy');
        strategyId = String(j.strategy._id);
        savedStrategy = { ...payload, ...j.strategy, _id: strategyId };
      }
      setMessages((prev) => prev.map((m) => (m.id === messageId
        ? { ...m, built: { strategyId, name: finalName, edited: Boolean(target) } }
        : m)));
      setStrategies((prev) => {
        const exists = prev.some((s) => String(s._id) === String(strategyId));
        return exists
          ? prev.map((s) => (String(s._id) === String(strategyId) ? { ...s, ...savedStrategy } : s))
          : [savedStrategy, ...prev];
      });
      // Keep this strategy as the active editing context so "now add ..." or
      // "change the timeframe" updates it instead of creating a duplicate.
      setEditing(savedStrategy);
      setRestoreEditingId(null);
      setEditingIndicator(null);
      setRestoreEditingIndicatorId(null);
      loadStrategies();
    } catch (e) {
      setMessages((prev) => [...prev, {
        id: `m_${uid()}`,
        role: 'assistant',
        text: proposal.kind === 'indicator'
          ? 'I could not save that indicator. Check the steps above and try adjusting them.'
          : 'I could not save that strategy.',
        suggestions: [],
        proposal: null,
        error: e.message || 'Unknown error',
      }]);
    } finally {
      buildingRef.current = false;
      setBuildingId(null);
    }
  }

  function adjust() {
    setMessages((prev) => [...prev, {
      id: `m_${uid()}`,
      role: 'assistant',
      text: 'Absolutely. What should I change? You can specify the coin, timeframe, entry indicator, profit target, stop loss, or risk per trade.',
      suggestions: ['Lower risk to 0.5% per trade', 'Use a 1H timeframe', 'Change the entry to a MACD cross'],
      proposal: null,
    }]);
    promptRef.current?.focus();
  }

  function onComposerKeyDown(event) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  }

  return (
    <div className="page-shell page-shell-wide ai-page">
      <h1 className="visually-hidden">Scanr AI Copilot — build strategies and indicators with AI</h1>
      <div className="ai-workspace">
        {/* ── Left: recent chats ── */}
        {historyOpen && (
          <button
            type="button"
            className="ai-history-backdrop"
            aria-label="Close recent chats"
            onClick={() => setHistoryOpen(false)}
          />
        )}
        <aside id="ai-history-panel" className={`ai-history${historyOpen ? ' is-open' : ''}`}>
          <button className="ai-new-chat" type="button" onClick={newConversation} ref={newChatRef}>
            <i className="fa-solid fa-plus" /> New conversation
          </button>
          <div className="ai-history-label">
            <span>RECENT CHATS</span>
            {chats.length > 0 && <span className="ai-history-count">{chats.length}</span>}
            <button
              type="button"
              className="ai-history-close"
              aria-label="Close recent chats"
              onClick={() => setHistoryOpen(false)}
            >
              <i className="fa-solid fa-xmark" />
            </button>
          </div>
          <div className="ai-history-list">
            {!chatsLoaded ? (
              <p className="ai-history-empty">Loading conversations…</p>
            ) : chats.length === 0 ? (
              <p className="ai-history-empty">{isForex
                ? 'No conversations yet. Ask about a forex pair, build a strategy or design a custom indicator below.'
                : 'No conversations yet. Ask about a coin, build a strategy or design a custom indicator below.'}</p>
            ) : chats.map((c) => (
              <div key={c._id} className={`ai-history-row${activeChatId === c._id ? ' selected' : ''}${c.pinned ? ' pinned' : ''}${chatMenuId === c._id ? ' menu-open' : ''}`}>
                {renamingId === c._id ? (
                  <div className="ai-rename-row">
                    <input
                      className="ai-rename-input"
                      value={renameValue}
                      maxLength={80}
                      autoFocus
                      aria-label="Conversation name"
                      onChange={(e) => setRenameValue(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') { e.preventDefault(); commitRename(c._id); }
                        if (e.key === 'Escape') { e.preventDefault(); setRenamingId(null); }
                      }}
                    />
                    <button type="button" className="ai-rename-btn save" onClick={() => commitRename(c._id)} disabled={chatBusyId === c._id || !renameValue.trim()} aria-label="Save conversation name" title="Save name">
                      <i className={`fa-solid ${chatBusyId === c._id ? 'fa-spinner fa-spin' : 'fa-check'}`} />
                    </button>
                    <button type="button" className="ai-rename-btn" onClick={() => setRenamingId(null)} aria-label="Cancel rename" title="Cancel">
                      <i className="fa-solid fa-xmark" />
                    </button>
                  </div>
                ) : (
                  <>
                    <button type="button" className="ai-history-item" onClick={() => openChat(c._id)} disabled={chatLoading}>
                      <i className={`fa-solid ${c.pinned ? 'fa-thumbtack ai-pin-mark' : 'fa-comments'}`} />
                      <span>
                        <strong>{c.title || 'New conversation'}</strong>
                        <small>{c.pinned ? 'Pinned · ' : ''}{chatTimeAgo(c.updatedAt)}{c.preview ? ` · ${c.preview}` : ''}</small>
                      </span>
                    </button>
                    <div className="ai-history-actions">
                      <button
                        type="button"
                        className={`ai-history-more${chatMenuId === c._id ? ' active' : ''}`}
                        title="Rename, pin or delete"
                        aria-label={`More options for ${c.title || 'conversation'}`}
                        aria-haspopup="menu"
                        aria-expanded={chatMenuId === c._id}
                        onClick={(e) => { e.stopPropagation(); setChatMenuId((cur) => (cur === c._id ? null : c._id)); }}
                      >
                        <i className="fa-solid fa-ellipsis-vertical" />
                      </button>
                      {chatMenuId === c._id && (
                        <div className="ai-chat-menu" role="menu" aria-label="Conversation options" onClick={(e) => e.stopPropagation()}>
                          <button type="button" role="menuitem" onClick={() => startRename(c)}>
                            <i className="fa-solid fa-pen" /> Rename
                          </button>
                          <button type="button" role="menuitem" onClick={() => togglePin(c)}>
                            <i className="fa-solid fa-thumbtack" /> {c.pinned ? 'Unpin chat' : 'Pin to top'}
                          </button>
                          <div className="ai-chat-menu-sep" />
                          <button type="button" role="menuitem" className="danger" onClick={(e) => deleteChat(c._id, e)}>
                            <i className="fa-regular fa-trash-can" /> Delete
                          </button>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>
          <div className="ai-safety-note">
            <i className="fa-solid fa-shield-halved" />
            <span>
              <strong>You stay in control</strong>
              <small>AI answers are educational, not financial advice. Verify data and test strategies before trading.</small>
            </span>
          </div>
        </aside>

        {/* ── Right: the conversation ── */}
        <section className="ai-chat-panel" aria-label="Strategy AI conversation">
          <div className="ai-chat-top">
            <button
              type="button"
              className="ai-icon-btn ai-history-toggle"
              aria-label="Open recent chats"
              aria-expanded={historyOpen}
              aria-controls="ai-history-panel"
              title="Recent chats"
              onClick={() => setHistoryOpen(true)}
            >
              <i className="fa-solid fa-bars" />
            </button>
            <div className="ai-agent-avatar"><i className="fa-solid fa-wand-magic-sparkles" /></div>
            <div>
              <strong>Scanr AI Copilot</strong>
              <small className={activeProvider ? 'is-online' : 'is-offline'}>
                {activeProvider
                  ? <><i /> Connected to {activeProvider.label}</>
                  : <><i /> No AI provider connected</>}
              </small>
            </div>
            <div className="ai-chat-top-actions">
              {activeProvider && copilot ? (
                activeProvider.isManaged ? (
                  <span
                    className={`ai-limit-pill${copilot.remaining <= 0 ? ' is-empty' : copilot.remaining <= Math.max(2, Math.ceil(copilot.limit * 0.25)) ? ' is-low' : ''}`}
                    title={`Free Copilot chats left today: ${copilot.remaining} of ${copilot.limit} (${copilot.used} used). Resets at midnight UTC.`}
                  >
                    <i className="fa-solid fa-bolt" aria-hidden="true" />
                    <b>{copilot.remaining}</b>
                    <span className="ai-limit-long">of {copilot.limit} free chats left today</span>
                    <span className="ai-limit-short">/ {copilot.limit} left today</span>
                  </span>
                ) : (
                  <span className="ai-limit-pill is-unlimited" title={`Using your own AI provider (${activeProvider.model || activeProvider.label}) — unlimited chats.`}>
                    <i className="fa-solid fa-bolt" aria-hidden="true" />
                    <span>Unlimited chats</span>
                  </span>
                )
              ) : null}
            </div>
          </div>

          {providersLoaded && !activeProvider && (
            <div className="ai-banner">
              <i className="fa-solid fa-plug-circle-exclamation" />
              <span>
                <strong>No AI model connected.</strong> Add any provider's API key, base URL and model in
                Settings → Integrations, then come back to start chatting.
              </span>
              <button type="button" onClick={goConnect}>Connect</button>
            </div>
          )}

          <div className="ai-messages" id="aiMessages" aria-live="polite" ref={messagesRef}>
            <div className="chat-day-label">{(editing || editingIndicator) ? `EDITING · ${(editing || editingIndicator).name.toUpperCase()}` : activeChatId ? 'SAVED CONVERSATION' : 'NEW CONVERSATION'}</div>

            {messages.map((message) => (
              message.role === 'user' ? (
                <article className="chat-message user-message" key={message.id}>
                  <div className="message-content">
                    <div className="message-author">You</div>
                    <MessageText text={message.text} />
                  </div>
                  <div className="message-avatar user-avatar"><i className="fa-solid fa-user" /></div>
                </article>
              ) : (
                <article className="chat-message assistant-message" key={message.id}>
                  <div className="message-avatar"><i className="fa-solid fa-wand-magic-sparkles" /></div>
                  <div className="message-content">
                    <div className="message-author">
                      Scanr Copilot {message.proposal && <span>Proposal · review required</span>}
                    </div>
                    <MessageText text={message.text} />
                    {message.error && (
                      <div className="ai-error-box">
                        <i className="fa-solid fa-triangle-exclamation" />
                        <div>
                          <span>{message.error}</span>
                          {message.retry && (
                            <button type="button" onClick={() => send(message.retry)} disabled={sending}>
                              Try again
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    {message.proposal && !message.built && (
                      message.proposal.kind === 'indicator' ? (
                        <IndicatorProposalCard
                          proposal={message.proposal}
                          busy={buildingId === message.id}
                          onBuild={() => build(message.id, message.proposal, message.editTargetId)}
                          onAdjust={adjust}
                        />
                      ) : (
                        <ProposalCard
                          proposal={message.proposal}
                          busy={buildingId === message.id}
                          onBuild={() => build(message.id, message.proposal, message.editTargetId)}
                          onAdjust={adjust}
                        />
                      )
                    )}

                    {message.built && message.built.kind === 'indicator' && (
                      <div className="ai-build-ok">
                        <i className="fa-solid fa-circle-check" /> {message.built.edited ? 'Updated' : 'Saved'} <strong>{message.built.name}</strong> in Indicator Builder.
                        Preview it on a chart and test it before using it in a strategy.
                        <div className="chat-confirmation">
                          <Link className="btn btn-primary btn-sm" to={`/indicators?load=${message.built.indicatorId}`}>
                            <i className="fa-solid fa-wave-square" /> Open in Indicator Builder
                          </Link>
                          <Link className="btn btn-secondary btn-sm" to="/indicators">
                            All indicators
                          </Link>
                        </div>
                      </div>
                    )}

                    {message.built && message.built.kind !== 'indicator' && (
                      <div className="ai-build-ok">
                        <i className="fa-solid fa-circle-check" /> {message.built.edited ? 'Updated' : 'Saved'} <strong>{message.built.name}</strong> in Strategies.
                        Review the entry, exits and sizing in the builder before running it.
                        <div className="chat-confirmation">
                          <Link className="btn btn-primary btn-sm" to={`/strategy?load=${message.built.strategyId}`}>
                            <i className="fa-solid fa-diagram-project" /> Open in Strategy Builder
                          </Link>
                          <Link className="btn btn-secondary btn-sm" to={`/backtest?mode=strategy&strategy=${message.built.strategyId}`}>
                            <i className="fa-solid fa-flask" /> Test in backtester
                          </Link>
                          <Link className="btn btn-secondary btn-sm" to="/strategies">
                            Back to strategies
                          </Link>
                        </div>
                      </div>
                    )}

                    {!message.built && message.suggestions?.length > 0 && (
                      <div className="prompt-suggestions">
                        {message.suggestions.map((s) => (
                          <button key={s} type="button" onClick={() => send(s)} disabled={sending}>{s}</button>
                        ))}
                      </div>
                    )}
                  </div>
                </article>
              )
            ))}

            {sending && (
              <article className="chat-message assistant-message">
                <div className="message-avatar"><i className="fa-solid fa-wand-magic-sparkles" /></div>
                <div className="message-content">
                  <div className="message-author">Scanr Copilot <span>Thinking</span></div>
                  <div className="ai-typing"><span /><span /><span /></div>
                </div>
              </article>
            )}
          </div>

          <form
            className="ai-composer"
            id="aiComposer"
            onSubmit={(e) => { e.preventDefault(); send(); }}
          >
            {(editing || editingIndicator) && (
              <div className="composer-context" id="composerContext">
                <i className="fa-solid fa-pen-to-square" />
                <span>Editing: <strong id="editingStrategyName">{(editing || editingIndicator).name}</strong>{editingIndicator ? ' (indicator)' : ''}</span>
                <button type="button" id="clearEdit" aria-label="Clear editing context" onClick={clearEditing}>×</button>
              </div>
            )}
            <div className="ai-composer-bar">
              <span
                className="ai-composer-safe"
                title="AI suggestions are drafts. Paper test before live trading."
                aria-label="AI suggestions are drafts. Paper test before live trading."
              >
                <i className="fa-solid fa-shield-halved" />
              </span>
              <textarea
                id="aiPrompt"
                ref={promptRef}
                rows={1}
                placeholder={
                  activeProvider
                    ? (isForex
                      ? 'Ask about a forex pair, gold, a strategy, or a custom indicator…'
                      : 'Ask about a coin, build a strategy, or design a custom indicator…')
                    : 'Connect an AI provider to start…'
                }
                aria-label="Describe a strategy"
                value={prompt}
                disabled={!activeProvider}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={onComposerKeyDown}
              />
              <button
                className="ai-send-btn"
                type="submit"
                disabled={sending || !prompt.trim() || !activeProvider}
                aria-label="Send message"
                title="Send"
              >
                <i className="fa-solid fa-arrow-up" />
              </button>
            </div>
          </form>
        </section>
      </div>

      {strategyAction && (
        <div
          className="ai-action-bg"
          onClick={(event) => {
            if (event.target === event.currentTarget && !actionBusy) closeStrategyAction();
          }}
        >
          <div className="ai-action-modal" role="dialog" aria-modal="true" aria-labelledby="aiActionTitle" onClick={(event) => event.stopPropagation()}>
            <div className="ai-action-head">
              <span className={`ai-action-icon ${strategyAction.type}`}>
                <i className={`fa-solid ${strategyAction.type === 'rename' ? 'fa-pen' : 'fa-triangle-exclamation'}`} />
              </span>
              <div>
                <span className="ai-action-eyebrow">{strategyAction.type === 'rename' ? 'RENAME' : 'DELETE'}</span>
                <h3 id="aiActionTitle">{strategyAction.type === 'rename' ? 'Rename strategy' : 'Delete strategy?'}</h3>
              </div>
              <button type="button" className="ai-action-close" aria-label="Close" onClick={closeStrategyAction} disabled={actionBusy}>
                <i className="fa-solid fa-xmark" />
              </button>
            </div>

            {strategyAction.type === 'rename' ? (
              <div className="ai-action-body">
                <label htmlFor="aiRenameInput">Strategy name</label>
                <input
                  id="aiRenameInput"
                  type="text"
                  maxLength={80}
                  value={actionName}
                  onChange={(event) => setActionName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      renameStrategy();
                    }
                  }}
                  autoFocus
                />
                {actionError && <div className="ai-action-error">{actionError}</div>}
              </div>
            ) : (
              <div className="ai-action-body">
                <p>
                  Delete <strong>{strategyAction.strategy.name || 'this strategy'}</strong>?
                  This removes its rules and saved history. This cannot be undone.
                </p>
                {strategyAction.strategy.isActive && (
                  <div className="ai-action-error">Stop the bot before deleting this strategy.</div>
                )}
                {actionError && <div className="ai-action-error">{actionError}</div>}
              </div>
            )}

            <div className="ai-action-foot">
              <button type="button" className="ai-action-cancel" onClick={closeStrategyAction} disabled={actionBusy}>Cancel</button>
              <button
                type="button"
                className={`ai-action-confirm${strategyAction.type === 'delete' ? ' danger' : ''}`}
                onClick={strategyAction.type === 'rename' ? renameStrategy : deleteStrategy}
                disabled={actionBusy
                  || (strategyAction.type === 'rename' && !actionName.trim())
                  || (strategyAction.type === 'delete' && strategyAction.strategy.isActive)}
              >
                {actionBusy ? 'Working…' : strategyAction.type === 'rename' ? 'Rename' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {notice && <div className="ai-toast">{notice}</div>}
    </div>
  );
}
