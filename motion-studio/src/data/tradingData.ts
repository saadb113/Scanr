/**
 * Illustrative mock data for the `AITradingAgentIntro` video.
 * ==========================================================
 * Placeholder content only — not real market prices, not a real signal, and
 * not a claim about what the agent actually does or earns. The AI has not
 * been proven profitable, so nothing here may read as a performance result.
 *
 * All series are hand-authored or generated with closed-form deterministic
 * math (no Math.random), so every render is frame-identical.
 */

export type Candle = { open: number; high: number; low: number; close: number };

// Deterministic 0..1 hash noise.
const hash = (i: number): number => {
  const x = Math.sin(i * 12.9898) * 43758.5453;
  return x - Math.floor(x);
};

const wiggle = (i: number, amp: number): number => (hash(i) - 0.5) * 2 * amp;

/**
 * A long rolling series (0-100 scale) for the hook scene: uptrend with two
 * pullbacks. Generated deterministically; `open` chains from the previous
 * candle's close so the chart reads as one continuous market.
 */
export const ROLLING_CANDLES: Candle[] = Array.from({ length: 160 }, (_, i) => {
  const t = i / 159;
  const curve =
    36 +
    26 * t +
    6.5 * Math.sin(t * 6.1 + 0.5) +
    2.6 * Math.sin(t * 13.7 + 2.1) +
    wiggle(i, 2.2);
  const previous = curve - (wiggle(1000 + i, 3) + 24 / 159) * 0.8;
  const open = i === 0 ? 36 : previous;
  const close = curve;
  const high = Math.max(open, close) + 1 + hash(2000 + i) * 2.4;
  const low = Math.min(open, close) - 1 - hash(3000 + i) * 2.4;
  return { open, high, low, close };
});

/**
 * Hand-authored 24-candle setup chart (0-100 scale) for the terminal scene:
 * clean uptrend, then a small consolidation; the entry sits at the last
 * close, the stop just under the consolidation, the target ~2x the stop
 * distance above. Levels below sit on the same 0-100 scale.
 */
export const SETUP_CANDLES: Candle[] = [
  { open: 42, high: 45, low: 41, close: 44 },
  { open: 44, high: 48, low: 43, close: 47 },
  { open: 47, high: 50, low: 45, close: 49 },
  { open: 49, high: 53, low: 48, close: 52 },
  { open: 52, high: 56, low: 51, close: 55 },
  { open: 55, high: 56, low: 51, close: 52 },
  { open: 52, high: 54, low: 49, close: 51 },
  { open: 51, high: 55, low: 50, close: 54 },
  { open: 54, high: 59, low: 53, close: 58 },
  { open: 58, high: 62, low: 57, close: 61 },
  { open: 61, high: 64, low: 60, close: 63 },
  { open: 63, high: 67, low: 62, close: 66 },
  { open: 66, high: 68, low: 63, close: 64 },
  { open: 64, high: 67, low: 62, close: 66 },
  { open: 66, high: 68, low: 64, close: 65 },
  { open: 65, high: 69, low: 64, close: 68 },
  { open: 68, high: 70, low: 65, close: 67 },
  { open: 67, high: 70, low: 66, close: 69 },
  { open: 69, high: 71, low: 67, close: 70 },
  { open: 70, high: 71, low: 66, close: 67 },
  { open: 67, high: 71, low: 66, close: 70 },
  { open: 70, high: 72, low: 68, close: 71 },
  { open: 71, high: 73, low: 69, close: 72 },
  { open: 72, high: 74, low: 70, close: 71 },
];

export type SetupLevel = { value: number; label: string; price: string };

/** Levels for the mini chart in scene 3 (0-100 scale, matches the prices). */
export const SETUP_LEVELS = {
  entry: { value: 71, label: "ENTRY", price: "$63,214.50" },
  stop: { value: 61, label: "STOP LOSS", price: "$61,880.00" },
  target: { value: 92, label: "TAKE PROFIT", price: "$66,400.50" },
} satisfies Record<string, SetupLevel>;

/**
 * The setup card fields — sequential reveal order matters: the card walks
 * through them one by one (entry → stop → target → size → risk).
 */
export type SetupField = {
  label: string;
  value: string;
  hint?: string;
  tone: "entry" | "stop" | "target" | "size" | "risk";
};

export const SETUP_FIELDS: SetupField[] = [
  { label: "Entry Price", value: "$63,214.50", hint: "limit order", tone: "entry" },
  { label: "Stop Loss", value: "$61,880.00", hint: "-2.1%", tone: "stop" },
  { label: "Take Profit", value: "$66,400.50", hint: "+5.0%", tone: "target" },
  { label: "Position Size", value: "$4,760", hint: "auto-calculated", tone: "size" },
  { label: "Risk Level", value: "1.0% · $100", hint: "max loss per trade", tone: "risk" },
];

export type ScannerRowAi = {
  symbol: string;
  priceTicks: string[]; // price cycles through these (deterministic)
  changePct: string;
  rsi: number;
  direction: "up" | "down";
  spark: number[]; // 0-100 scale sparkline
  highlightSetup?: boolean;
};

export const SCANNER_ROWS_AI: ScannerRowAi[] = [
  {
    symbol: "BTC/USDT",
    priceTicks: ["63,214.50", "63,221.10", "63,205.85", "63,218.40"],
    changePct: "+2.4%",
    rsi: 58,
    direction: "up",
    spark: [30, 33, 32, 36, 40, 38, 42, 41, 45, 44, 48, 46, 50, 52, 49, 53, 55, 58, 56, 60],
  },
  {
    symbol: "ETH/USDT",
    priceTicks: ["3,128.90", "3,131.42", "3,127.06", "3,129.88"],
    changePct: "+1.1%",
    rsi: 41,
    direction: "up",
    spark: [25, 27, 26, 29, 32, 30, 34, 36, 37, 40, 42, 41, 44, 47, 48, 50, 51, 53, 54, 56],
    highlightSetup: true,
  },
  {
    symbol: "SOL/USDT",
    priceTicks: ["142.37", "142.61", "141.94", "142.28"],
    changePct: "-0.8%",
    rsi: 72,
    direction: "down",
    spark: [72, 68, 66, 70, 67, 62, 65, 60, 58, 62, 57, 55, 52, 53, 50, 48, 45, 43, 42, 40],
  },
  {
    symbol: "XRP/USDT",
    priceTicks: ["0.4721", "0.4734", "0.4712", "0.4729"],
    changePct: "+3.6%",
    rsi: 39,
    direction: "up",
    spark: [22, 24, 27, 30, 33, 36, 41, 40, 42, 46, 47, 48, 54, 52, 54, 56, 59, 57, 60, 62],
  },
];

/** Order row revealed after the EXECUTE step (illustrative execution). */
export const ORDER_AI = {
  pair: "BTC/USDT",
  side: "LONG",
  price: "$63,214.50",
  id: "#0001",
} as const;

/** Agent activity feed for the versus scene (cycles the active row). */
export const AGENT_FEED = [
  "SCANNING MARKETS",
  "SETUPS REVIEWED",
  "SIZING POSITION",
  "RISK CHECK",
  "ORDER OPEN",
] as const;

/** Small header stats for the versus scene. */
export const VERSUS_METRICS = {
  human: {
    title: "HUMAN TRADER",
    subtitle: "ALWAYS WATCHING",
    chartsWatched: 214,
  },
  agent: {
    title: "AI AGENT",
    subtitle: "MONITORING 24/7",
    setupsReviewed: 1842,
  },
} as const;
