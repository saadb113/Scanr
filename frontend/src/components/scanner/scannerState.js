// Pure scanner load/persist guards + % change basis helpers (SCAN-01/03).
// A failed settings/watchlist load is NOT an empty board: persistence for a
// document stays disabled until that exact document loaded successfully, so
// defaults can never overwrite saved server state after a transient error.

export function canPersistScannerDoc(status) {
  return status === 'ok';
}

export function isValidSettingsDoc(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function isValidWatchlistDoc(value) {
  return Array.isArray(value);
}

// % change basis labels: every scanner % change carries its definition.
// crypto ticker = Binance rolling 24h; forex ticker = vs previous session
// close; forex candle fallback = vs close ~24h ago (approximate, TF <= 1h).
export const CHANGE_BASIS_LABELS = {
  '24h': '24h',
  '24h-approx': '24h≈',
  session: 'session',
};

export function changeBasisLabel(basis) {
  return CHANGE_BASIS_LABELS[basis] || '';
}

const TF_MINUTES = { '1m': 1, '3m': 3, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '2h': 120, '4h': 240, '1d': 1440, '1w': 10080 };

// Approximate rolling-24h change from candles: last close vs the close of
// the last candle that started at or before 24h ago. Only honest for
// timeframes <= 1h (on 1d/1w the reference candle is intraday/intraweek);
// returns null otherwise or when history does not reach 24h back.
export function approx24hChange(candles, timeframe, nowMs = Date.now()) {
  const minutes = TF_MINUTES[timeframe];
  if (!minutes || minutes > 60 || !Array.isArray(candles) || candles.length < 2) return null;
  const last = candles[candles.length - 1];
  const lastClose = Number(last?.close);
  if (!(lastClose > 0)) return null;
  const target = nowMs - 86400000;
  let ref = null;
  for (const candle of candles) {
    const time = Number(candle?.time);
    if (Number.isFinite(time) && time <= target) ref = candle;
    else if (Number.isFinite(time) && time > target) break;
  }
  const refClose = Number(ref?.close);
  if (!(refClose > 0)) return null;
  return ((lastClose - refClose) / refClose) * 100;
}
