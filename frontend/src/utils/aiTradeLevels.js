// AI-22/23: AI trade levels are untrusted input. Validate schema, sides and
// freshness before they can populate an order ticket; recompute R:R instead
// of trusting the model's arithmetic.

export const AI_RESULT_MAX_AGE_MS = 15 * 60 * 1000;

function positiveNumber(value) {
  if (typeof value === 'boolean' || value == null || typeof value === 'object') return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function validateAiLevels(raw, { currentPrice = null } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'AI response was not a trade plan object.' };
  }
  const direction = String(raw.direction || '').trim().toUpperCase();
  if (!['LONG', 'SHORT', 'NEUTRAL'].includes(direction)) {
    return { ok: false, error: `AI direction "${String(raw.direction ?? '')}" is not LONG, SHORT or NEUTRAL.` };
  }
  const confidenceRaw = String(raw.confidence || '').trim().toUpperCase();
  const confidence = ['LOW', 'MEDIUM', 'HIGH'].includes(confidenceRaw) ? confidenceRaw : 'LOW';
  const reasoning = typeof raw.reasoning === 'string' ? raw.reasoning.slice(0, 2000) : '';
  if (direction === 'NEUTRAL') {
    return { ok: true, value: { direction, entry: null, sl: null, tp: null, rr: null, confidence, reasoning } };
  }
  const entry = positiveNumber(raw.entry);
  const sl = positiveNumber(raw.sl);
  const tp = positiveNumber(raw.tp);
  if (entry == null || sl == null || tp == null) {
    return { ok: false, error: 'AI entry/SL/TP must all be positive numbers.' };
  }
  if (direction === 'LONG' && !(sl < entry && entry < tp)) {
    return { ok: false, error: `AI LONG levels are inverted (need SL < entry < TP, got SL ${sl}, entry ${entry}, TP ${tp}).` };
  }
  if (direction === 'SHORT' && !(tp < entry && entry < sl)) {
    return { ok: false, error: `AI SHORT levels are inverted (need TP < entry < SL, got TP ${tp}, entry ${entry}, SL ${sl}).` };
  }
  const risk = Math.abs(entry - sl);
  const reward = Math.abs(tp - entry);
  if (!(risk > 0) || !(reward > 0)) return { ok: false, error: 'AI levels have zero risk or reward distance.' };
  const rrValue = reward / risk;
  const warnings = [];
  const px = positiveNumber(currentPrice);
  if (px != null) {
    const driftPct = Math.abs(entry - px) / px * 100;
    if (driftPct > 10) warnings.push(`AI entry is ${driftPct.toFixed(1)}% away from the current price — check before applying.`);
    if (direction === 'LONG' && sl >= px) warnings.push('AI stop-loss is at/above the current price for a LONG.');
    if (direction === 'SHORT' && sl <= px) warnings.push('AI stop-loss is at/below the current price for a SHORT.');
  }
  return {
    ok: true,
    value: {
      direction, entry, sl, tp,
      rr: `1:${rrValue.toFixed(2)}`,
      rrValue,
      confidence, reasoning, warnings,
    },
  };
}

// AI-23: a result only applies to the exact context it was computed for,
// and only while fresh.
export function aiResultAppliesTo(result, { symbol, timeframe, now = Date.now(), maxAgeMs = AI_RESULT_MAX_AGE_MS } = {}) {
  if (!result || !result.context) return false;
  if (String(result.context.symbol || '') !== String(symbol || '')) return false;
  if (String(result.context.timeframe || '') !== String(timeframe || '')) return false;
  const at = Number(result.context.at);
  return Number.isFinite(at) && now - at <= maxAgeMs;
}
