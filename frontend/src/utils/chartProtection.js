// TERM-38: pure chart drag SL/TP clamping + payload building.
// Clamp against the executable mark (not just entry): dragging a long SL
// above mark would trigger an immediate close on save.

// Returns { price, clamped, message } — price is the level to show/send.
export function clampDragLevel({ type, side, price, entry, mark, tick = 0 } = {}) {
  const p = Number(price) || 0;
  const e = Number(entry) || 0;
  const m = Number(mark) || 0;
  const t = Number(tick) > 0 ? Number(tick) : 0;
  const isLong = side !== 'Sell' && side !== 'short';
  const ref = m > 0 ? m : e;
  if (!(p > 0) || !(ref > 0)) return { price: p, clamped: false, message: '' };
  const minDist = t > 0 ? t : ref * 0.0001;
  if (type === 'sl') {
    if (isLong && p >= ref - minDist) {
      return { price: ref - minDist, clamped: true, message: 'Stop loss clamped below current price — a stop at/above market would close immediately.' };
    }
    if (!isLong && p <= ref + minDist) {
      return { price: ref + minDist, clamped: true, message: 'Stop loss clamped above current price — a stop at/below market would close immediately.' };
    }
  }
  if (type === 'tp') {
    if (isLong && p <= ref + minDist) {
      return { price: ref + minDist, clamped: true, message: 'Take profit clamped above current price.' };
    }
    if (!isLong && p >= ref - minDist) {
      return { price: ref - minDist, clamped: true, message: 'Take profit clamped below current price.' };
    }
  }
  return { price: p, clamped: false, message: '' };
}

// Save ONLY the dragged leg; absent = keep (backend protectionInput).
export function dragSavePayload({ type, price, symbol, side, accountId } = {}) {
  const payload = { symbol, side };
  if (accountId) payload.accountId = accountId;
  if (type === 'sl') payload.sl = price;
  else if (type === 'tp') payload.tp = price;
  return payload;
}

// PnL at a price, converted to account currency when a rate is known.
export function pnlAtPrice({ entry, price, size, side, quoteToAccount = 1 } = {}) {
  const e = Number(entry) || 0;
  const p = Number(price) || 0;
  const s = Math.abs(Number(size) || 0);
  if (quoteToAccount == null) return null; // cross pair, rate unknown
  const rate = Number(quoteToAccount) > 0 ? Number(quoteToAccount) : 1;
  if (!(e > 0) || !(p > 0) || !(s > 0)) return 0;
  const isLong = side !== 'Sell' && side !== 'short';
  return (isLong ? p - e : e - p) * s * rate;
}
