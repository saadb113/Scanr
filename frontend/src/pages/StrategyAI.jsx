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
  ENTER_POSITION      { direction "long"|"short", sizeType "pct_capital"|"fixed_usdt", sizeValue 0.01-10000000, leverage 1-125, stopMode "pnl"|"atr", slPnl, atrPeriod 1-100, atrMult 0.1-10, tpPnl }
  EXIT_POSITION       { }
  ALERT_ONLY          { }
`;

const INDICATOR_SPEC = `
CUSTOM INDICATOR BUILDER vocabulary (vertical chain of max 20 steps, last step MUST be OUTPUT).
Every step: { "id": "s1", "type": "<TYPE>", "params": { ... }, "inputs": { "<inputName>": "<earlierStepId>" } }.
Step ids are short unique strings (s1, s2, …); every value in inputs must be the id of an EARLIER step (no cycles).
INPUTS (no inputs): INPUT { source: "open"|"high"|"low"|"close"|"volume"|"hl2"|"hlc3"|"ohlc4" } · CONSTANT { value } · BUILTIN { indicator: "RSI"|"MACD"|"EMA"|"SMA"|"ATR"|"BB"|"Stochastic"|"ADX"|"Supertrend"|"Ichimoku"|"VWAP"|"CCI"|"MFI"|"OBV", period, fast, slow, signal, mult, k, d, tenkan, kijun, senkouB }.
SINGLE-INPUT (inputs: { input }): SMA {period} · EMA {period} · WMA {period} · HMA {period} · SMOOTH {alpha} · HIGHEST {period} · LOWEST {period} · SUM {period} · STDDEV {period} · VARIANCE {period} · AVG {period} · ABS {} · SHIFT {offset} · SHIFT_AHEAD {offset} · NORMALIZE {period} · ZSCORE {period} · CLAMP {min,max} · ROC {period} · MOMENTUM {period} · SLOPE {period}.
TWO-INPUT (inputs: { a, b }): ADD {} · SUBTRACT {} · MULTIPLY {} · DIVIDE {} · MIN {} · MAX {} · PCT_CHANGE {} · CROSS_ABOVE {} · CROSS_BELOW {} · GREATER_THAN {} · LESS_THAN {} · EQUALS {tolerance}.
OUTPUT (inputs: { input }), last step: { style: "line"|"oscillator"|"histogram"|"band", label: "name", color: "#8b7cff", thickness: 2, lineStyle: "solid"|"dashed"|"dotted", min: 0, max: 100 }.
For an oscillator (RSI-like) use style "oscillator" with min 0 max 100; for MACD histogram use "histogram"; for a band (upper/lower) use style "band".`;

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

RULES
- Be concrete: every strategy condition must name an indicator, period and number. Never say "use momentum" without translating it into blocks.
- One proposal = one bias. Put the direction inside ENTER_POSITION: direction "long" or "short".
- Every actions list MUST include exactly one ENTER_POSITION block with direction, sizeType, sizeValue, leverage, slPnl and tpPnl. Never emit ENTER_LONG, ENTER_SHORT, STOP_LOSS, TAKE_PROFIT or POSITION_SIZE — they no longer exist.
- Position size is margin: sizeType "pct_capital" means % of equity, "fixed_usdt" means a fixed USDT margin. leverage is 1 for spot/1x and 1-125 for futures. Notional = margin × leverage.
- SL and TP are PnL amounts in USDT (not price points): slPnl is the loss at the stop and tpPnl is the profit at the target. Default to a 1:2 risk/reward, e.g. slPnl 25 and tpPnl 50 for a $500 margin trade. Use 0 to disable a stop or target.
- Risk: default to 2% of capital as margin with 1x leverage unless the user gives another number. Respect the user's risk limit if they said it.
- pairs is a list of Binance-style symbols: ["BTCUSDT"], ["BTCUSDT","ETHUSDT"]. Include every coin the user names. If they name none, use ["BTCUSDT"] and mention it. Never leave a bare coin (BTC) or a slash pair (BTC/USDT): always a full symbol.
- timeframe is exactly one of: 1m, 3m, 5m, 15m, 30m, 1h, 2h, 4h, 1d. Use the timeframe the user asked for. If they ask for a timeframe outside this list, choose the nearest supported one, say which you used in the reply, and put that same value in the proposal. The proposal timeframe and every IF branch timeframe must match what the reply says.
- When editing an existing strategy, keep its name and its pairs unless the user explicitly asks to change them, and keep every rule they did not ask to change.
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
      "filters":   [ { "type": "PRICE_EMA", "params": { "maType": "EMA", "period": 200, "direction": "above" } } ],
      "conditions":[ { "type": "RSI", "params": { "period": 14, "condition": "<", "value": 30 } } ],
      "actions":   [ { "type": "ENTER_POSITION", "params": { "direction": "long", "sizeType": "pct_capital", "sizeValue": 2, "leverage": 1, "slPnl": 25, "tpPnl": 50 } } ],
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
    "summary": "Plain-language formula, e.g. MACD histogram = MACD line minus signal line",
    "steps": [
      { "id": "s1", "type": "INPUT", "params": { "source": "close" } },
      { "id": "s2", "type": "EMA", "params": { "period": 12 }, "inputs": { "input": "s1" } },
      { "id": "s3", "type": "OUTPUT", "params": { "style": "line", "label": "EMA 12", "color": "#8b7cff", "thickness": 2 }, "inputs": { "input": "s2" } }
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
    sizeType: enumRule('pct_capital', ['pct_capital', 'fixed_usdt']),
    sizeValue: numRule(2, 0.01, 10000000),
    leverage: numRule(1, 1, 125),
    stopMode: enumRule('pnl', ['pnl', 'atr']),
    slPnl: numRule(50, 0, 10000000),
    atrPeriod: numRule(20, 1, 100),
    atrMult: numRule(2, 0.1, 10),
    tpPnl: numRule(100, 0, 10000000),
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

function normalizeTimeframe(value, fallback = '4h') {
  const raw = String(value || '').trim().toLowerCase().replace(/\s+/g, '');
  if (!raw) return fallback;
  const direct = STRAT_TIMEFRAMES.find((tf) => tf === raw);
  if (direct) return direct;
  const alias = TF_ALIASES[raw];
  if (alias && STRAT_TIMEFRAMES.includes(alias)) return alias;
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

function cleanPairs(raw) {
  const source = Array.isArray(raw?.pairs) && raw.pairs.length
    ? raw.pairs
    : Array.isArray(raw?.coins) && raw.coins.length
      ? raw.coins
      : [raw?.pair].filter(Boolean);
  const pairs = [...new Set(source.map(cleanSymbol).filter(Boolean))].slice(0, 8);
  return pairs.length ? pairs : ['BTCUSDT'];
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
  'NORMALIZE', 'ZSCORE', 'CLAMP', 'ROC', 'MOMENTUM', 'SLOPE', 'CROSS_ABOVE',
  'CROSS_BELOW', 'GREATER_THAN', 'LESS_THAN', 'EQUALS', 'OUTPUT',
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

function normalizeProposal(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.kind === 'indicator' || Array.isArray(raw.steps)) return normalizeIndicatorProposal(raw);
  const name = String(raw.name || '').trim().slice(0, 80);
  if (!name) return null;
  const pairs = cleanPairs(raw);
  const blocks = raw.blocks && typeof raw.blocks === 'object' ? raw.blocks : {};
  const filters = cleanList(blocks.filters, 'filters');
  const conditions = cleanList(blocks.conditions, 'conditions');
  const exitConditions = cleanList(blocks.exitConditions ?? blocks.exit, 'conditions');
  let actions = cleanList(blocks.actions, 'actions');

  if (!actions.some((b) => b.type === 'ENTER_POSITION' || b.type === 'ALERT_ONLY')) {
    actions = [{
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
    }, ...actions];
  }
  if (!conditions.length && !filters.length) return null;

  const timeframe = normalizeTimeframe(raw.timeframe, '4h');

  return {
    name,
    pairs,
    pair: pairs[0],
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
      // 5m after any edit. Carry the proposal timeframe into the branch.
      ifBlocks: [{ id: `if_${uid()}`, type: 'if', timeframe, conditions, actions }],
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
  return JSON.stringify({
    name: proposal.name,
    pairs: proposal.pairs,
    timeframe: proposal.timeframe,
    filters: (proposal.canvas?.filters || []).map(compact),
    ifBlocks: (proposal.canvas?.ifBlocks || []).map((branch) => ({
      timeframe: branch.timeframe,
      conditions: (branch.conditions || []).map(compact),
      actions: (branch.actions || []).map(compact),
    })),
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

function greeting() {
  return {
    id: `m_${uid()}`,
    role: 'assistant',
    text: "Hi! I'm Scanr AI Copilot. Ask me about a coin, a chart, risk, or trading concepts — or describe a strategy or a custom indicator you want me to build.",
    suggestions: DEFAULT_SUGGESTIONS,
    proposal: null,
  };
}

// ── Proposal card (design anatomy) ───────────────────────────────────
function proposalGroups(proposal) {
  const branches = proposal.canvas?.ifBlocks || [];
  return [
    { key: 'filters', label: 'Filters', icon: 'fa-filter', items: proposal.canvas?.filters || [] },
    { key: 'conditions', label: 'IF conditions', icon: 'fa-code-branch', items: branches.flatMap((b) => b.conditions || []) },
    { key: 'actions', label: 'THEN actions', icon: 'fa-bolt', items: branches.flatMap((b) => b.actions || []) },
    { key: 'exits', label: 'Exit conditions', icon: 'fa-right-from-bracket', items: proposal.canvas?.exitConditions || [] },
  ].filter((group) => group.items.length > 0);
}

function ProposalRules({ proposal }) {
  const groups = proposalGroups(proposal);
  const total = groups.reduce((sum, group) => sum + group.items.length, 0);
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
        {groups.map((group) => (
          <div className="proposal-rule-group" key={group.key}>
            <div className="proposal-rule-label">
              <i className={`fa-solid ${group.icon}`} /> {group.label}
            </div>
            <ul>
              {group.items.map((block, index) => (
                <li key={block.id || `${group.key}-${index}`}>
                  <span className="proposal-rule-type">{BLOCK_LABELS[block.type] || block.type}</span>
                  <span className="proposal-rule-text">{blockSummary(block)}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </details>
  );
}

function ProposalCard({ proposal, busy, onBuild, onAdjust }) {
  const branches = proposal.canvas?.ifBlocks || [];
  const actions = branches.flatMap((branch) => branch.actions || []);
  const entry = actions.find((block) => block.type === 'ENTER_POSITION');
  const direction = entry ? (entry.params?.direction === 'short' ? 'Short' : 'Long') : '—';
  const leverage = entry ? `${Math.max(1, Number(entry.params?.leverage) || 1)}x` : '—';
  const formatPair = (symbol) => {
    const sm = String(symbol || '');
    const quote = ['USDT', 'USDC', 'FDUSD', 'BTC', 'ETH', 'BNB'].find((q) => sm.endsWith(q) && sm.length > q.length);
    return quote ? `${sm.slice(0, -quote.length)} / ${quote}` : sm;
  };
  const pairs = (proposal.pairs?.length ? proposal.pairs : [proposal.pair]).filter(Boolean);
  const pairLabel = pairs.map(formatPair).join(' · ');
  const sizeValue = Number(entry?.params?.sizeValue) || 0;
  const sizeType = entry?.params?.sizeType;
  const positionSize = entry
    ? (sizeType === 'fixed_usdt' ? `${sizeValue} USDT margin` : `${sizeValue}% of capital as margin`)
    : proposal.risk;
  const stopMode = entry?.params?.stopMode;
  const slPnl = Number(entry?.params?.slPnl) || 0;
  const tpPnl = Number(entry?.params?.tpPnl) || 0;
  const stopText = stopMode === 'atr'
    ? `${Number(entry?.params?.atrMult) || 2}× ATR(${Number(entry?.params?.atrPeriod) || 20}) stop`
    : slPnl > 0 ? `$${slPnl} stop` : 'No stop';
  const protection = entry
    ? `${stopText} · ${tpPnl > 0 ? `$${tpPnl} target` : 'No target'}`
    : (proposal.protection || 'Stop loss on every entry');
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

export default function StrategyAI() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { confirm } = useConfirm();

  const [messages, setMessages] = useState([greeting()]);
  const [prompt, setPrompt] = useState('');
  const [sending, setSending] = useState(false);
  const [buildingId, setBuildingId] = useState(null);
  const [providers, setProviders] = useState([]); // provider picker state
  const [providerId, setProviderId] = useState('');
  const [providersLoaded, setProvidersLoaded] = useState(false);
  const [strategies, setStrategies] = useState([]);
  const [strategiesLoaded, setStrategiesLoaded] = useState(false);
  const [chats, setChats] = useState([]);
  const [chatsLoaded, setChatsLoaded] = useState(false);
  const [activeChatId, setActiveChatId] = useState(null);
  const [chatLoading, setChatLoading] = useState(false);
  const [editing, setEditing] = useState(null);
  const [restoreEditingId, setRestoreEditingId] = useState(null);
  const [hydrated, setHydrated] = useState(false);
  const [freeQuota, setFreeQuota] = useState(null);
  const [quotaOpen, setQuotaOpen] = useState(false);
  const [strategyAction, setStrategyAction] = useState(null);
  const [actionName, setActionName] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState(null);

  const messagesRef = useRef(null);
  const promptRef = useRef(null);
  const newChatRef = useRef(null);
  const quotaRef = useRef(null);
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
      setProviderId((current) => {
        if (current && list.some((p) => p._id === current)) return current;
        return (list.find((p) => p.isDefault) || list[0])?._id || '';
      });
    } catch { /* banner explains the missing connection */ }
    finally { setProvidersLoaded(true); }
  }, []);

  useEffect(() => { loadProviders(); }, [loadProviders]);

  const loadQuota = useCallback(async () => {
    try {
      const j = await api.get('/api/ai/quota');
      if (j?.ok) setFreeQuota(j);
    } catch { /* the quota row simply stays hidden */ }
  }, []);

  useEffect(() => { loadQuota(); }, [loadQuota]);
  useEffect(() => {
    const onFocus = () => loadQuota();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [loadQuota]);

  useEffect(() => {
    if (!quotaOpen) return undefined;
    const onDoc = (event) => {
      if (quotaRef.current && !quotaRef.current.contains(event.target)) setQuotaOpen(false);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') setQuotaOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [quotaOpen]);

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
        const payload = { messages, editingStrategyId: editing?._id || '' };
        if (activeChatId) {
          const j = await api.put(`/api/copilot/chats/${activeChatId}`, payload);
          if (j?.ok && j.chat) {
            setChats((prev) => {
              const existing = prev.find((c) => c._id === activeChatId) || {};
              const last = [...messages].reverse().find((m) => m?.text);
              const updated = { ...existing, ...j.chat, preview: last ? String(last.text).replace(/\s+/g, ' ').slice(0, 120) : existing.preview || '' };
              return [updated, ...prev.filter((c) => c._id !== activeChatId)];
            });
          }
        } else if (!creatingChatRef.current) {
          creatingChatRef.current = true;
          try {
            const j = await api.post('/api/copilot/chats', payload);
            if (j?.ok && j.chat?._id) {
              const last = [...messages].reverse().find((m) => m?.text);
              setActiveChatId(j.chat._id);
              setChats((prev) => [{ _id: j.chat._id, title: j.chat.title, updatedAt: j.chat.updatedAt, preview: last ? String(last.text).replace(/\s+/g, ' ').slice(0, 120) : '' }, ...prev]);
            }
          } finally { creatingChatRef.current = false; }
        }
      } catch { /* keep the conversation in memory if saving fails */ }
    }, 260);
    return () => clearTimeout(saveTimerRef.current);
  }, [chatsLoaded, messages, editing, activeChatId]);

  async function openChat(chatId) {
    if (!chatId || chatId === activeChatId || chatLoading) return;
    setChatLoading(true);
    try {
      const j = await api.get(`/api/copilot/chats/${chatId}`);
      if (!j?.ok || !j.chat) throw new Error(j?.error || 'Could not load that conversation.');
      const chat = j.chat;
      setActiveChatId(chat._id);
      setMessages(Array.isArray(chat.messages) && chat.messages.length ? chat.messages : [greeting()]);
      setEditing(null);
      setRestoreEditingId(chat.editingStrategyId || null);
      setPrompt('');
    } catch (e) {
      showNotice(e.message || 'Could not load that conversation.');
    } finally {
      setChatLoading(false);
    }
  }

  async function deleteChat(chatId, event) {
    event?.stopPropagation?.();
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
        setMessages([greeting()]);
        setEditing(null);
        setRestoreEditingId(null);
      }
    } catch (e) {
      showNotice(e.message || 'Could not delete that conversation.');
    }
  }

  const loadStrategies = useCallback(async () => {
    try {
      const j = await api.get('/api/strategy');
      if (j?.ok) setStrategies(j.strategies || []);
    } catch { /* the copilot still works without the library */ }
    finally { setStrategiesLoaded(true); }
  }, []);

  useEffect(() => { loadStrategies(); }, [loadStrategies]);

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

  function newConversation() {
    setActiveChatId(null);
    setMessages([greeting()]);
    setEditing(null);
    setRestoreEditingId(null);
    setPrompt('');
    promptRef.current?.focus();
  }

  function startEditing(strategy) {
    setRestoreEditingId(null);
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
        suggestions: DEFAULT_SUGGESTIONS,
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

    let system = SYSTEM_PROMPT;
    if (editing) {
      system += `\n\nCURRENT STRATEGY BEING EDITED\n${JSON.stringify({
        name: editing.name,
        pairs: editing.coins || [],
        timeframe: editing.timeframe,
        blocks: editing.blocks,
      })}\nReturn a complete replacement proposal that keeps everything the user did not ask to change: the same name, the same pairs and the same timeframe unless the user explicitly asks to change them.`;
    }

    try {
      const j = await api.post('/api/ai/chat', {
        messages: transcript,
        providerId: activeProvider._id,
        system,
        temperature: 0.4,
      });
      if (j.free) setFreeQuota(j.free);
      const parsed = parseAssistantJson(j.reply);
      const proposal = normalizeProposal(parsed?.proposal);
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
        // Remember which strategy this proposal was drafted for. Building it
        // later must not overwrite whatever the user happens to be editing now.
        editTargetId: editing?._id || null,
      }]);
    } catch (e) {
      if (e.data?.usage) setFreeQuota(e.data.usage);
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
        const j = await api.post('/api/indicators', {
          name: proposal.name,
          description: proposal.description || proposal.summary || '',
          steps: proposal.steps,
        });
        if (!j?.ok || !j.indicator?._id) throw new Error(j?.error || 'Could not create the indicator');
        setMessages((prev) => prev.map((m) => (m.id === messageId
          ? { ...m, built: { indicatorId: String(j.indicator._id), name: proposal.name, kind: 'indicator' } }
          : m)));
        showNotice('Indicator saved to Indicator Builder');
        return;
      }
      const canvas = proposal.canvas || {};
      const blocks = {
        ...canvas,
        ifBlocks: (canvas.ifBlocks || []).map((branch) => ({
          ...branch,
          timeframe: normalizeTimeframe(branch.timeframe, proposal.timeframe),
        })),
      };
      const target = editTargetId
        ? (strategies.find((s) => s._id === editTargetId) || (editing?._id === editTargetId ? editing : null))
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
      // Renaming has its own control in the sidebar; an edit keeps the name so a
      // rule change never accidentally renames the user's strategy.
      const finalName = target?.name || proposal.name;
      const entryAction = (canvas.ifBlocks || [])
        .flatMap((branch) => branch.actions || [])
        .find((block) => block.type === 'ENTER_POSITION');
      const slPnl = Number(entryAction?.params?.slPnl) || 0;
      // A $50 default drawdown guardrail would stop trading after the first
      // stop on a strategy whose stop is $50+; scale it to three stops instead.
      const derivedDrawdown = slPnl > 0 ? Math.max(50, Math.ceil(slPnl * 3 + 20)) : 50;
      const payload = {
        name: finalName,
        blocks,
        coins,
        timeframe: proposal.timeframe,
        extraTimeframes: [],
        scanInterval: target?.scanInterval || 30,
        maxTradesPerDay: target?.maxTradesPerDay || 3,
        dailyDrawdownLimit: target?.dailyDrawdownLimit || derivedDrawdown,
        exchange: 'binance',
      };
      let strategyId = editTargetId;
      if (strategyId) {
        const j = await api.put(`/api/strategy/${strategyId}`, payload);
        if (!j?.ok) throw new Error(j?.error || 'Could not update the strategy');
      } else {
        const j = await api.post('/api/strategy', payload);
        if (!j?.ok || !j.strategy?._id) throw new Error(j?.error || 'Could not create the strategy');
        strategyId = j.strategy._id;
      }
      setMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, built: { strategyId, name: finalName } } : m)));
      if (!editTargetId || editing?._id === editTargetId) {
        setEditing(null);
        setRestoreEditingId(null);
      }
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

  const providerLabel = activeProvider ? `${activeProvider.label} · ${activeProvider.model}` : '';
  const quotaRemaining = Math.max(0, Math.min(100, Number(freeQuota?.percentRemaining) || 0));
  const quotaUsed = Math.round((100 - quotaRemaining) * 10) / 10;
  const quotaLow = quotaRemaining <= 20;

  return (
    <div className="page-shell page-shell-wide ai-page">
      <div className="ai-workspace">
        {/* ── Left: recent chats ── */}
        <aside className="ai-history">
          <button className="ai-new-chat" type="button" onClick={newConversation} ref={newChatRef}>
            <i className="fa-solid fa-plus" /> New conversation
          </button>
          <div className="ai-history-label">
            RECENT CHATS
            {chats.length > 0 && <span className="ai-history-count">{chats.length}</span>}
          </div>
          <div className="ai-history-list">
            {!chatsLoaded ? (
              <p className="ai-history-empty">Loading conversations…</p>
            ) : chats.length === 0 ? (
              <p className="ai-history-empty">No conversations yet. Ask about a coin, build a strategy or design a custom indicator below.</p>
            ) : chats.map((c) => (
              <div key={c._id} className={`ai-history-row${activeChatId === c._id ? ' selected' : ''}`}>
                <button type="button" className="ai-history-item" onClick={() => openChat(c._id)} disabled={chatLoading}>
                  <i className="fa-solid fa-comments" />
                  <span>
                    <strong>{c.title || 'New conversation'}</strong>
                    <small>{chatTimeAgo(c.updatedAt)}{c.preview ? ` · ${c.preview}` : ''}</small>
                  </span>
                </button>
                <div className="ai-history-actions">
                  <button
                    type="button"
                    className="ai-history-action danger"
                    title="Delete chat"
                    aria-label={`Delete conversation ${c.title || ''}`}
                    onClick={(e) => deleteChat(c._id, e)}
                  >
                    <i className="fa-regular fa-trash-can" />
                  </button>
                </div>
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
              {providers.length > 1 ? (
                <select
                  className="ai-provider-select"
                  value={activeProvider?._id || ''}
                  onChange={(e) => setProviderId(e.target.value)}
                  title="AI provider used for this conversation"
                >
                  {providers.map((p) => <option key={p._id} value={p._id}>{p.label}</option>)}
                </select>
              ) : activeProvider ? (
                <span className="ai-provider-pill" title={`${activeProvider.label} · ${activeProvider.baseUrl}`}>
                  <i className="fa-solid fa-bolt" /> {activeProvider.model}
                  {activeProvider.isManaged && <em className="ai-free-chip">Free</em>}
                </span>
              ) : null}
              <button className="ai-icon-btn" type="button" aria-label="Refresh AI connections" title="Refresh AI connections" onClick={loadProviders}>
                <i className="fa-solid fa-rotate" />
              </button>
              <button className="ai-icon-btn" type="button" aria-label="Start a new conversation" title="New conversation" onClick={newConversation}>
                <i className="fa-solid fa-plus" />
              </button>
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
            <div className="chat-day-label">{editing ? `EDITING · ${editing.name.toUpperCase()}` : activeChatId ? 'SAVED CONVERSATION' : 'NEW CONVERSATION'}</div>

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
                        <i className="fa-solid fa-circle-check" /> Saved <strong>{message.built.name}</strong> to Indicator Builder.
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
                        <i className="fa-solid fa-circle-check" /> Saved <strong>{message.built.name}</strong> to Strategies.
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
            {editing && (
              <div className="composer-context" id="composerContext">
                <i className="fa-solid fa-pen-to-square" />
                <span>Editing: <strong id="editingStrategyName">{editing.name}</strong></span>
                <button type="button" id="clearEdit" aria-label="Clear strategy context" onClick={clearEditing}>×</button>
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
                    ? 'Ask about a coin, build a strategy, or design a custom indicator…'
                    : 'Connect an AI provider to start…'
                }
                aria-label="Describe a strategy"
                value={prompt}
                disabled={!activeProvider}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={onComposerKeyDown}
              />
              {activeProvider?.isManaged && freeQuota && (
                <div className="ai-quota-widget" ref={quotaRef}>
                  <button
                    type="button"
                    className={`ai-quota-trigger${quotaLow ? ' low' : ''}`}
                    onClick={() => setQuotaOpen((open) => !open)}
                    aria-label={`AI usage limit: ${quotaRemaining}% left today`}
                    aria-haspopup="dialog"
                    aria-expanded={quotaOpen}
                    title={`${quotaRemaining}% left today`}
                  >
                    <svg viewBox="0 0 36 36" aria-hidden="true">
                      <circle className="ai-quota-track" cx="18" cy="18" r="15" pathLength="100" />
                      <circle
                        className="ai-quota-value"
                        cx="18"
                        cy="18"
                        r="15"
                        pathLength="100"
                        strokeDasharray={`${quotaRemaining} ${Math.max(0, 100 - quotaRemaining)}`}
                        transform="rotate(-90 18 18)"
                      />
                    </svg>
                  </button>
                  {quotaOpen && (
                    <div className="ai-quota-popover" role="dialog" aria-label="AI usage limit">
                      <div className="ai-quota-pop-head">
                        <strong>{quotaUsed}% used</strong>
                        <span>{quotaRemaining}% left</span>
                      </div>
                      <div className={`ai-quota-pop-bar${quotaLow ? ' low' : ''}`}>
                        <span style={{ width: `${quotaUsed}%` }} />
                      </div>
                      <div className="ai-quota-pop-meta">
                        <span>{freeQuota.used} of {freeQuota.limit} actions today</span>
                        <span>Shared across Copilot &amp; chart analysis</span>
                        {providerLabel && <span>{providerLabel}</span>}
                        <span>Resets daily (UTC)</span>
                      </div>
                    </div>
                  )}
                </div>
              )}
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
