// Scanner card zoom levels. `candles` is how many bars the card chart shows:
// fewer bars = zoomed in, more bars = zoomed out. Cards fetch 200 klines, so
// the last step shows the whole window; the default matches the old fixed 50.
export const SCAN_CANDLE_STEPS = [16, 24, 36, 50, 72, 104, 150, 200];
export const DEFAULT_CANDLES = 50;

export function clampCandles(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return DEFAULT_CANDLES;
  return Math.min(Math.max(Math.round(numeric), SCAN_CANDLE_STEPS[0]), SCAN_CANDLE_STEPS[SCAN_CANDLE_STEPS.length - 1]);
}

// direction < 0 zooms in (fewer candles), direction > 0 zooms out (more).
export function stepCandles(current, direction) {
  const value = clampCandles(current);
  let index = SCAN_CANDLE_STEPS.findIndex((step) => step >= value);
  if (index < 0) index = SCAN_CANDLE_STEPS.length - 1;
  const next = Math.min(Math.max(index + direction, 0), SCAN_CANDLE_STEPS.length - 1);
  return SCAN_CANDLE_STEPS[next];
}
