// TERM-33/34: pure order-ticket sizing maths. Every number means what its
// label says; wrong-side protection is invalid, never "max loss".

// Percent chips set POSITION VALUE (cost), not margin. Label must say so:
// at 10x, "50% of balance as position value" uses 5% of balance as margin.
export function chipCostAmount(pct, available) {
  const a = Number(available) || 0;
  const p = Number(pct) || 0;
  return a > 0 && p > 0 ? (a * p) / 100 : 0;
}
export const CHIP_LABEL = (pct) => `${pct}% of balance as position value`;

// Risk sizing: capped by available margin × leverage, wrong-side SL rejected.
export function riskQty({ equity, entry, sl, dir } = {}) {
  const e = Number(entry) || 0;
  const s = Number(sl) || 0;
  const eq = Number(equity) || 0;
  if (!(e > 0) || !(s > 0) || !(eq > 0)) return { qty: 0, error: 'balance-unavailable' };
  const isLong = dir !== 'Sell';
  if (isLong ? s >= e : s <= e) return { qty: 0, error: 'wrong-side-sl' };
  return { qty: 0, error: null, _dist: Math.abs(e - s) };
}
export function riskQtyForPct({ equity, available, leverage, entry, sl, dir, riskPct } = {}) {
  const base = riskQty({ equity, entry, sl, dir });
  if (base.error) return base;
  const lev = Math.max(1, Number(leverage) || 1);
  const avail = Number(available) || 0;
  let qty = ((Number(equity) || 0) * (Number(riskPct) || 0)) / 100 / base._dist;
  let capped = false;
  if (avail > 0) {
    const maxQty = (avail * lev) / Number(entry);
    if (qty > maxQty) { qty = maxQty; capped = true; }
  }
  return { qty, capped, error: null };
}

// PnL$ target -> absolute SL/TP price for the CURRENT quantity.
export function pnlToPrice({ entry, qty, pnl, dir, leg } = {}) {
  const e = Number(entry) || 0;
  const q = Number(qty) || 0;
  const p = Math.abs(Number(pnl) || 0);
  if (!(e > 0) || !(q > 0) || !(p > 0)) return 0;
  const isLong = dir !== 'Sell';
  const dist = p / q;
  if (leg === 'sl') return isLong ? e - dist : e + dist;
  return isLong ? e + dist : e - dist;
}

// Summary with side-aware distances and estimated round-trip fees.
// feeRate is per-side (e.g. 0.0004 taker); fundingPer8h optional estimate.
export function summarizeTicket({ qty, entry, sl, tp, leverage, dir, spot = false, feeRate = 0.0004 } = {}) {
  const q = Number(qty) || 0;
  const e = Number(entry) || 0;
  const s = Number(sl) || 0;
  const t = Number(tp) || 0;
  const isLong = dir !== 'Sell';
  const posVal = q > 0 && e > 0 ? q * e : null;
  const marginReq = posVal != null ? (spot ? posVal : posVal / Math.max(1, Number(leverage) || 1)) : null;
  const slWrongSide = s > 0 && e > 0 && (isLong ? s >= e : s <= e);
  const tpWrongSide = t > 0 && e > 0 && (isLong ? t <= e : t >= e);
  const fees = posVal != null ? posVal * feeRate * 2 : 0; // entry + exit estimate
  const maxLoss = !slWrongSide && s > 0 && q > 0 ? Math.abs(e - s) * q + fees : null;
  const profit = !tpWrongSide && t > 0 && q > 0 ? Math.abs(t - e) * q - fees : null;
  return { posVal, marginReq, maxLoss, profit, fees, slWrongSide, tpWrongSide };
}

// TERM-34: labelled close fraction must equal executed fraction. Returns
// null when half is below one step/minimum (caller disables or relabels
// "Close all" instead of closing 100% under a 50% label).
export function halfCloseQty(size, step = 1, minQty = 0) {
  const s = Number(size) || 0;
  const st = Number(step) > 0 ? Number(step) : 1;
  if (!(s > 0)) return null;
  const half = Math.floor((s / 2) / st + 1e-9) * st;
  const rounded = Number(half.toFixed(10));
  if (!(rounded > 0) || rounded >= s) return null;
  if (Number(minQty) > 0 && rounded < Number(minQty)) return null;
  return rounded;
}
