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
  // Adjacent defined step in the requested direction from ANY starting
  // value: zooming out from 60 lands on 72 (not 104), zooming in on 50.
  // [SCAN-23]
  if (direction > 0) {
    return SCAN_CANDLE_STEPS.find((step) => step > value) ?? SCAN_CANDLE_STEPS[SCAN_CANDLE_STEPS.length - 1];
  }
  if (direction < 0) {
    return [...SCAN_CANDLE_STEPS].reverse().find((step) => step < value) ?? SCAN_CANDLE_STEPS[0];
  }
  return SCAN_CANDLE_STEPS.reduce((best, step) => (Math.abs(step - value) < Math.abs(best - value) ? step : best), SCAN_CANDLE_STEPS[0]);
}

// Zoom is keyed by symbol+timeframe (survives card recreation / other
// devices' card ids) and merged, never whole-store replaced. [SCAN-22]
export function zoomKey(card) {
  return card?.symbol && card?.timeframe ? `${card.symbol}:${card.timeframe}` : null;
}
export function mergeZoomStore(existing, cards) {
  const map = { ...(existing && typeof existing === 'object' ? existing : {}) };
  (cards || []).forEach((card) => {
    const key = zoomKey(card);
    if (key && card.candles) map[key] = card.candles;
  });
  return map;
}
export function zoomForCard(store, card) {
  if (!store || !card) return null;
  const byKey = Number(store[zoomKey(card)]);
  if (Number.isFinite(byKey) && byKey > 0) return byKey;
  const legacy = Number(store[card.id]); // pre-SCAN-22 stores keyed by card id
  return Number.isFinite(legacy) && legacy > 0 ? legacy : null;
}
