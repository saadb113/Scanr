// Pure price-alert + bracket helpers (chart context menu / TP-SL buttons).

export function alertDirection(target, live) {
  const t = Number(target); const l = Number(live);
  if (!(t > 0) || !(l > 0) || t === l) return null;
  return t > l ? 'above' : 'below';
}

// Crossing detection: prev -> now crosses target in the alert direction.
// A first observation already beyond the target also fires (gap through).
export function alertCrossed(alert, prevPrice, price) {
  const target = Number(alert?.targetPrice ?? alert?.price);
  const now = Number(price);
  if (!(target > 0) || !(now > 0)) return false;
  const prev = Number(prevPrice);
  if (alert?.direction === 'above') return now >= target && (!(prev > 0) || prev < target);
  if (alert?.direction === 'below') return now <= target && (!(prev > 0) || prev > target);
  return false;
}

export function formatCopyPrice(price, precision = 2) {
  const p = Number(price);
  if (!Number.isFinite(p) || p <= 0) return '';
  const digits = Math.max(0, Math.min(10, Number.isFinite(precision) ? precision : 2));
  return p.toFixed(digits);
}

// Suggested first bracket level when the user presses a TP/SL button:
// 1% from entry/mark on the correct side (long TP above, SL below).
export function suggestedBracketPrice({ type, side, entry, mark } = {}) {
  const ref = Number(mark) > 0 ? Number(mark) : Number(entry);
  if (!(ref > 0)) return 0;
  const isLong = side !== 'Sell' && side !== 'short';
  const up = type === 'tp' ? isLong : !isLong;
  return ref * (up ? 1.01 : 0.99);
}

export function normalizeAlertSymbol(symbol, isForex) {
  const s = String(symbol || '').trim().toUpperCase().replace(/\//g, '_');
  if (isForex && /^[A-Z]{6}$/.test(s)) return `${s.slice(0, 3)}_${s.slice(3)}`;
  return s;
}

// Payload for moving an alert by dragging its chart line: direction is
// re-derived against the live price (dragging across it flips above/below).
// Null when the drop price is invalid or equals the live price.
export function alertMovePayload(target, live) {
  const direction = alertDirection(target, live);
  if (!direction) return null;
  return { targetPrice: Number(target), direction, currentPriceWhenSet: Number(live) || 0 };
}
