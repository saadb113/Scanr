/**
 * Scanr Motion Studio — AI Trading Agent video theme
 * ===================================================
 * Palette, timing and copy for the `AITradingAgentIntro` composition. Kept
 * separate from `src/theme.ts` so the first video (`ScanrPromo`, green
 * accent) stays byte-identical while this video uses its own electric
 * blue / cyan dark-tech palette. Fonts and the shared spacing/radius/video
 * constants are imported from the existing theme.
 */
import "./fonts";
import { FONT_DISPLAY, FONT_MONO, FONT_UI } from "./fonts";
import { RADIUS, SPACING, VIDEO } from "./theme";

export { FONT_DISPLAY, FONT_MONO, FONT_UI, RADIUS, SPACING, VIDEO };

export const FONTS = {
  display: FONT_DISPLAY,
  ui: FONT_UI,
  mono: FONT_MONO,
} as const;

export const AI_COLORS = {
  canvas: "#05070c",
  ink: "#02030a",
  surface: "#0b0e15",
  elevated: "#11151f",
  overlay: "#19202e",

  border: "rgba(255,255,255,0.09)",
  borderSubtle: "rgba(255,255,255,0.06)",
  borderStrong: "rgba(255,255,255,0.16)",

  accent: "#2e9dff",
  accentBright: "#7cc4ff",
  accentSoft: "rgba(46,157,255,0.14)",
  accentBorder: "rgba(46,157,255,0.42)",
  accentGlow: "rgba(46,157,255,0.55)",

  cyan: "#55e6ff",
  cyanSoft: "rgba(85,230,255,0.1)",
  cyanBorder: "rgba(85,230,255,0.32)",

  bull: "#22c585",
  bullBg: "rgba(34,197,133,0.12)",
  bear: "#f4495f",
  bearBg: "rgba(244,73,95,0.12)",

  textPrimary: "rgba(255,255,255,0.96)",
  textSecondary: "rgba(255,255,255,0.66)",
  textTertiary: "rgba(255,255,255,0.42)",
} as const;

/**
 * ---------------------------------------------------------------------------
 * Timing (30fps)
 * ---------------------------------------------------------------------------
 * Five scenes summing to 900 frames = exactly 30s: hook 0-4s, scanner 4-10s,
 * terminal 10-18s, versus 18-25s, brand 25-30s. `aiSceneSequenceDuration`
 * pads every non-final scene by the transition overlap so the rendered
 * timeline still lands on `AI_TOTAL` frames.
 */
export const AI_TRANSITION_FRAMES = 18;

export const AI_SCENE = {
  hook: 120, // Scene 1 — 0-4s
  scanner: 180, // Scene 2 — 4-10s
  terminal: 240, // Scene 3 — 10-18s
  versus: 210, // Scene 4 — 18-25s
  brand: 150, // Scene 5 — 25-30s
} as const;

export type AiSceneKey = keyof typeof AI_SCENE;

const AI_SCENE_ORDER: AiSceneKey[] = [
  "hook",
  "scanner",
  "terminal",
  "versus",
  "brand",
];

export const aiSceneSequenceDuration = (key: AiSceneKey): number => {
  const isLast = AI_SCENE_ORDER[AI_SCENE_ORDER.length - 1] === key;
  return AI_SCENE[key] + (isLast ? 0 : AI_TRANSITION_FRAMES);
};

export const AI_TOTAL = AI_SCENE_ORDER.reduce(
  (a, key) => a + AI_SCENE[key],
  0,
);

/**
 * ---------------------------------------------------------------------------
 * Copy
 * ---------------------------------------------------------------------------
 */
export const AI_COPY = {
  hookHeadline: "WHAT IF AI TRADED CRYPTO FOR ME?",
  hookLiveTag: "LIVE · BTC/USDT",
  scannerTitle: "scanr — ai market scanner",
  scanningLabel: "MARKET SCANNING",
  terminalTitle: "SAADBUILDOS — AGENT TERMINAL",
  terminalSim: "AGENT TERMINAL",
  versusQuestion: "WHO MAKES BETTER DECISIONS?",
  finalHeadline: "CAN AI TRADE BETTER THAN ME?",
  finalDisclaimer: "Development experiment — no promises of profits.",
  letsBuild: "LET'S BUILD IT.",
  devBrand: "saadbuilds",
  product: "Scanr",
} as const;
