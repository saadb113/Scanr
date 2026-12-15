/**
 * Illustrative mock data for the ScanrPromo video.
 * ==================================================
 * Everything in this file is placeholder content for a marketing video — not
 * real market prices, not a real signal, and not a claim about Scanr's
 * actual output. Replace these values to produce a new video; nothing else
 * needs to change since scenes/components only read from here.
 *
 * Candle data is hand-authored (no `Math.random`) so renders are
 * frame-identical every time — see the brief's "deterministic" requirement.
 */

export type ScannerRow = {
  symbol: string;
  price: string;
  changePct: string;
  rsi: number;
  direction: "up" | "down";
  highlighted?: boolean;
};

export const SCANNER_ROWS: ScannerRow[] = [
  { symbol: "BTC/USDT", price: "63,214.50", changePct: "+2.4%", rsi: 58, direction: "up" },
  { symbol: "ETH/USDT", price: "3,128.90", changePct: "+1.1%", rsi: 47, direction: "up" },
  { symbol: "SOL/USDT", price: "142.37", changePct: "-0.8%", rsi: 71, direction: "down" },
  {
    symbol: "AVAX/USDT",
    price: "28.91",
    changePct: "+4.7%",
    rsi: 33,
    direction: "up",
    highlighted: true,
  },
  { symbol: "LINK/USDT", price: "13.42", changePct: "+0.3%", rsi: 52, direction: "up" },
];

export type Candle = { open: number; high: number; low: number; close: number };

// A hand-authored illustrative price path on a 0-100 scale: a mild uptrend,
// a pullback, then a breakout — enough shape to read as "a chart" behind the
// setup card without implying any real asset's history.
export const CANDLES: Candle[] = [
  { open: 40, high: 46, low: 38, close: 44 },
  { open: 44, high: 50, low: 42, close: 48 },
  { open: 48, high: 49, low: 43, close: 45 },
  { open: 45, high: 47, low: 40, close: 41 },
  { open: 41, high: 44, low: 37, close: 39 },
  { open: 39, high: 42, low: 35, close: 37 },
  { open: 37, high: 39, low: 30, close: 32 },
  { open: 32, high: 36, low: 29, close: 35 },
  { open: 35, high: 41, low: 34, close: 40 },
  { open: 40, high: 46, low: 39, close: 45 },
  { open: 45, high: 52, low: 44, close: 50 },
  { open: 50, high: 55, low: 48, close: 53 },
  { open: 53, high: 54, low: 47, close: 49 },
  { open: 49, high: 51, low: 44, close: 46 },
  { open: 46, high: 48, low: 41, close: 43 },
  { open: 43, high: 50, low: 42, close: 49 },
  { open: 49, high: 58, low: 48, close: 56 },
  { open: 56, high: 62, low: 55, close: 60 },
  { open: 60, high: 64, low: 57, close: 62 },
  { open: 62, high: 67, low: 60, close: 65 },
];

export type TradeSetup = {
  symbol: string;
  direction: "LONG" | "SHORT";
  entry: string;
  stopLoss: string;
  takeProfit: string;
  riskReward: string;
  setupScore: number; // out of 10, drives the HighlightRing meter
};

export const TRADE_SETUP: TradeSetup = {
  symbol: "AVAX/USDT",
  direction: "LONG",
  entry: "28.91",
  stopLoss: "27.40",
  takeProfit: "32.10",
  riskReward: "1 : 2.1",
  setupScore: 7.8,
};
