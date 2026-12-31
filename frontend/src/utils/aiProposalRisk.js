// AI-13: per-size-type risk caps for AI proposals, mirrored server-side in
// backend/utils/blockRegistry.js validateEntryPosition. Generic numeric
// param caps (sizeValue max 10,000,000) are not semantic: 10,000,000% of
// equity must never reach the builder, let alone a save.
export const AI_RISK_CAPS = {
  pct_capital: 100, // % of equity as margin
  risk_pct: 10, // % of equity risked via stop distance
  fixed_usdt: 1000000, // fixed margin cap
  leverage: 125,
};

export function capEntryParams(params = {}) {
  const out = { ...params };
  const warnings = [];
  const sizeType = ['pct_capital', 'risk_pct', 'fixed_usdt'].includes(out.sizeType) ? out.sizeType : 'pct_capital';
  out.sizeType = sizeType;
  const cap = AI_RISK_CAPS[sizeType];
  const sizeValue = Number(out.sizeValue);
  if (!Number.isFinite(sizeValue) || sizeValue <= 0) {
    out.sizeValue = sizeType === 'fixed_usdt' ? 100 : 2;
    warnings.push(`Position size was missing/invalid — set to ${out.sizeValue}${sizeType === 'fixed_usdt' ? ' USDT' : '%'}.`);
  } else if (sizeValue > cap) {
    out.sizeValue = cap;
    warnings.push(`Position size ${sizeValue}${sizeType === 'fixed_usdt' ? ' USDT' : '%'} exceeded the ${sizeType} cap — clamped to ${cap}${sizeType === 'fixed_usdt' ? ' USDT' : '%'}.`);
  }
  const leverage = Math.round(Number(out.leverage) || 1);
  if (leverage > AI_RISK_CAPS.leverage) {
    out.leverage = AI_RISK_CAPS.leverage;
    warnings.push(`Leverage ${leverage}x exceeded the ${AI_RISK_CAPS.leverage}x cap — clamped.`);
  } else {
    out.leverage = Math.max(1, leverage);
  }
  return { params: out, warnings };
}

// Truthful protection summary derived from validated entry params only —
// never a model-supplied claim. Stop 0 in pnl mode means NO stop.
export function entryProtectionLabel(params = {}) {
  const p = params || {};
  if (p.stopMode === 'atr') return `${Number(p.atrMult) || 2}× ATR(${Number(p.atrPeriod) || 20}) stop`;
  if (p.stopMode === 'percent') return Number(p.slPct) > 0 ? `${Number(p.slPct)}% stop` : 'No stop loss';
  const sl = Number(p.slPnl) || 0;
  const tp = Number(p.tpPnl) || 0;
  return `${sl > 0 ? `$${sl} stop` : 'No stop loss'} · ${tp > 0 ? `$${tp} target` : 'No target'}`;
}

export function entrySizeLabel(params = {}) {
  const p = params || {};
  const value = Number(p.sizeValue) || 0;
  if (p.sizeType === 'fixed_usdt') return `${value} USDT margin`;
  if (p.sizeType === 'risk_pct') return `${value}% of equity risked`;
  return `${value}% of capital as margin`;
}
