/**
 * Scanr Motion Studio — central theme
 * ====================================
 * Colors, type, spacing, radii and animation timing for every component and
 * scene live here. This is the single file to edit when re-styling or
 * re-timing the whole video without touching component/scene code.
 *
 * Palette matches Scanr's real product design system (see
 * `design-v2/css/tokens.css` and `design-v2/DESIGN_SYSTEM.md` at the repo
 * root): near-black/charcoal backgrounds, a restrained neon-green accent
 * (~#18cf93), Space Grotesk for display type, Inter for UI/body, JetBrains
 * Mono for numbers.
 */
import "./fonts";
import { FONT_DISPLAY, FONT_MONO, FONT_UI } from "./fonts";

export const VIDEO = {
  width: 1080,
  height: 1920,
  fps: 30,
} as const;

export const COLORS = {
  canvas: "#08090d",
  surface: "#0e1016",
  elevated: "#14171f",
  overlay: "#1b1f2a",

  border: "rgba(255,255,255,0.09)",
  borderSubtle: "rgba(255,255,255,0.06)",
  borderStrong: "rgba(255,255,255,0.16)",

  accent: "#18cf93",
  accentSoft: "rgba(24,207,147,0.14)",
  accentBorder: "rgba(24,207,147,0.38)",
  accentGlow: "rgba(24,207,147,0.5)",

  bull: "#22c585",
  bullBg: "rgba(34,197,133,0.12)",
  bear: "#f4495f",
  bearBg: "rgba(244,73,95,0.12)",
  warn: "#f0a93d",
  warnBg: "rgba(240,169,61,0.12)",

  textPrimary: "rgba(255,255,255,0.96)",
  textSecondary: "rgba(255,255,255,0.66)",
  textTertiary: "rgba(255,255,255,0.42)",
} as const;

export const FONTS = {
  display: FONT_DISPLAY,
  ui: FONT_UI,
  mono: FONT_MONO,
} as const;

export const SPACING = {
  xs: 8,
  sm: 16,
  md: 24,
  lg: 32,
  xl: 48,
  xxl: 72,
} as const;

export const RADIUS = {
  sm: 10,
  md: 16,
  lg: 24,
  xl: 32,
  full: 999,
} as const;

export const SHADOW = {
  md: "0 16px 40px rgba(0,0,0,0.55)",
  lg: "0 24px 64px rgba(0,0,0,0.65)",
  glow: `0 0 0 1px ${COLORS.accentBorder}, 0 0 48px ${COLORS.accentGlow}`,
};

/**
 * ---------------------------------------------------------------------------
 * Timing
 * ---------------------------------------------------------------------------
 * `SCENE_DURATION` holds each scene's *content* length in frames, matching
 * the storyboard seconds 1:1 at 30fps (change a number here to change that
 * scene's length — nothing else needs to change). `TRANSITION_FRAMES` is how
 * long the cross-fade between two adjacent scenes lasts; `ScanrPromo` uses
 * `@remotion/transitions`'s `TransitionSeries`, which overlaps that many
 * frames between each pair of scenes, so the *rendered* timeline is shorter
 * than the sum of the four scene durations by `(scenes - 1) * TRANSITION_FRAMES`.
 * `sceneSequenceDuration` below pads every non-last scene by exactly that
 * much so the final rendered video still lands on `TOTAL_DURATION_IN_FRAMES`.
 */
export const TRANSITION_FRAMES = 20;

export const SCENE_DURATION = {
  hook: 90, // Scene 1 — 0–3s
  scanner: 180, // Scene 2 — 3–9s
  analysis: 240, // Scene 3 — 9–17s
  brand: 240, // Scene 4 — 17–25s
} as const;

export type SceneKey = keyof typeof SCENE_DURATION;

const SCENE_ORDER: SceneKey[] = ["hook", "scanner", "analysis", "brand"];

export const sceneSequenceDuration = (key: SceneKey): number => {
  const isLast = SCENE_ORDER[SCENE_ORDER.length - 1] === key;
  return SCENE_DURATION[key] + (isLast ? 0 : TRANSITION_FRAMES);
};

// Sum of each scene's content length — this is also the final rendered
// duration, because `sceneSequenceDuration`'s padding exactly cancels out
// the frames TransitionSeries overlaps between scenes (750 frames @ 30fps
// = 25s).
export const TOTAL_DURATION_IN_FRAMES = Object.values(SCENE_DURATION).reduce(
  (a, b) => a + b,
  0,
);

/**
 * ---------------------------------------------------------------------------
 * Brand copy
 * ---------------------------------------------------------------------------
 * Edit headline/caption copy here rather than inside scene components.
 */
export const COPY = {
  product: "Scanr",
  devBrand: "saadbuilds",
  hook: "Finding a good crypto setup shouldn't mean watching 100 charts.",
  scannerCaption: "Scanning the market — illustrative data",
  analysisCaption: "Illustrative example only — not financial advice",
  finalCaption: "Less chart-hunting. More structured decisions.",
  cta: "Try Scanr",
} as const;
