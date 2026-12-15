/**
 * Small deterministic helpers shared by the AI-scene components.
 */
export const clamp01 = (v: number): number =>
  Math.max(0, Math.min(1, v));

/**
 * Index into a list that advances with the frame, e.g. to tick a price
 * display through a short hand-authored cycle without Math.random.
 */
export const tickIndex = (frame: number, every: number, listLength: number): number =>
  Math.max(0, Math.floor(frame / every)) % listLength;

/** Simple $ formatter with thousands separators and 2 decimals (BTC style). */
export const formatUsd = (n: number, decimals = 2): string => {
  const fixed = n.toFixed(decimals);
  const [int, frac] = fixed.split(".");
  const withSep = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return frac ? `${withSep}.${frac}` : withSep;
};

/** Mono "hh:mm:ss" clock advanced by `seconds` (deterministic from frame). */
export const formatClock = (totalSeconds: number): string => {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (v: number) => String(v).padStart(2, "0");
  return `${pad(h)}:${pad(m)}:${pad(sec)}`;
};
