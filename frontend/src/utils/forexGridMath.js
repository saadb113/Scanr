// Pure client-side mirror of the OANDA forex grid math (backend/forexGrid.js
// + backend/gridBot.js) so the forex Grid setup page previews update instantly
// while typing.
import { n, roundTick, defaultTpSl } from './spotGridMath';

export { defaultTpSl };

export function forexLevels({ lowerPrice, upperPrice, gridCount, gridMode, tickSize = 0.00001 }) {
  const lo = n(lowerPrice); const hi = n(upperPrice); const N = Math.round(n(gridCount));
  if (!(lo > 0) || !(hi > lo) || !(N >= 2 && N <= 100)) return [];
  const tick = n(tickSize) > 0 ? n(tickSize) : 0.00001;
  const out = [];
  if (gridMode === 'geometric') {
    const ratio = Math.pow(hi / lo, 1 / (N - 1));
    for (let i = 0; i < N; i += 1) out.push(roundTick(i === N - 1 ? hi : lo * Math.pow(ratio, i), tick));
  } else {
    const step = (hi - lo) / (N - 1);
    for (let i = 0; i < N; i += 1) out.push(roundTick(i === N - 1 ? hi : lo + i * step, tick));
  }
  out[0] = roundTick(lo, tick); out[N - 1] = roundTick(hi, tick);
  return out;
}

function decimalsOf(step) {
  const s = Number(step); if (!(s > 0)) return 8;
  if (s >= 1) return 0;
  return Math.max(0, Math.min(12, Math.ceil(-Math.log10(s) - 1e-9)));
}

// Mirrors gridBot.qtyForLevel + roundDownToStep, classic N-level ladder.
export function previewForex(cfg, price, filters = {}) {
  const px = n(price); const inv = n(cfg?.investmentAmount); const N = Math.round(n(cfg?.gridCount));
  const specsMissing = !(n(filters.tickSize) > 0) || !(n(filters.lotSize) > 0) || !(n(filters.minQty) > 0);
  const tick = n(filters.tickSize) > 0 ? n(filters.tickSize) : 0.00001;
  const lot = n(filters.lotSize) > 0 ? n(filters.lotSize) : 1;
  const minQty = n(filters.minQty) > 0 ? n(filters.minQty) : lot;
  const feeRate = Math.max(0, n(filters.feeRate));
  const spreadPips = n(filters.spreadPips);
  const levels = forexLevels({ ...cfg, gridMode: cfg?.gridMode, tickSize: tick });
  if (!levels.length) return null;
  const short = cfg?.direction === 'short';
  const perLevelQuote = inv / N;
  const lotDec = decimalsOf(lot);
  const roundLot = (v) => Number((Math.floor(v / lot + 1e-12) * lot).toFixed(lotDec));
  const rows = levels.map((p, i) => {
    const qty = inv > 0 ? roundLot((inv / N) / p) : 0;
    const entry = short ? p > px : p < px;         // initial orders (strictly beyond price)
    const side = entry ? (short ? 'sell' : 'buy') : ''; // GRID-73: level-at-price is not an entry
    return { levelIndex: i, i, price: p, rawPrice: p, side, qty, value: qty * p, entry };
  });
  const entries = rows.filter((r) => r.entry);
  const buys = rows.filter((r) => r.side === 'buy').length;
  const sells = rows.filter((r) => r.side === 'sell').length;
  const initialOrders = entries.length;
  const initialUnits = entries.reduce((s, r) => s + r.qty, 0);
  const capitalInitialEntries = entries.reduce((s, r) => s + r.qty * r.price, 0);
  const capitalAllLevels = rows.reduce((s, r) => s + r.qty * r.price, 0);
  const capitalAtFullFill = capitalInitialEntries; // legacy alias: initial entries only
  const totalQty = rows.reduce((s, r) => s + r.qty, 0);
  const gross = (gridMode) => (gridMode === 'geometric'
    ? (Math.pow(levels[N - 1] / levels[0], 1 / (N - 1)) - 1) * 100
    : (((levels[N - 1] - levels[0]) / (N - 1)) / ((levels[N - 1] + levels[0]) / 2)) * 100);
  const grossStepPct = levels[N - 1] > levels[0] ? gross(cfg?.gridMode === 'geometric' ? 'geometric' : 'arithmetic') : 0;
  const feePct = feeRate * 200;
  const stepPct = Math.max(0, grossStepPct - feePct);
  const minInvestment = N * minQty * levels[N - 1];
  const qtyAtPrice = inv > 0 && px > 0 ? roundLot((inv / N) / px) : 0;
  return {
    levels: rows, buys, sells, initialOrders, initialUnits, totalQty, capitalAtFullFill, capitalInitialEntries, capitalAllLevels, perLevelQuote, qtyAtPrice,
    specsMissing, duplicateLevels: rows.some((r, i) => i > 0 && !(r.price > rows[i - 1].price)),
    orderQty: entries[0]?.qty || 0, orderQtyMin: entries.length ? Math.min(...entries.map((r) => r.qty)) : 0, orderQtyMax: entries.length ? Math.max(...entries.map((r) => r.qty)) : 0, stepPct, grossStepPct, feePct, spreadPips, minInvestment, minQty, lotSize: lot,
    inRange: px > levels[0] && px < levels[N - 1], direction: short ? 'short' : 'long', requestedDirection: cfg?.direction || 'long',
    ordersSide: short ? 'sell' : 'buy',
  };
}

export function fmtFxPrice(v, tick = 0.00001) {
  const x = Number(v);
  if (!Number.isFinite(x) || x <= 0) return '—';
  const dp = Math.max(0, Math.min(8, decimalsOf(tick)));
  return x.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
}
export function fmtMoney(v, d = 2) {
  const x = Number(v);
  if (!Number.isFinite(x)) return '—';
  return x.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}
export function fmtUsd(v, d = 2) {
  const x = Number(v);
  if (!Number.isFinite(x)) return '—';
  return `${x < 0 ? '-' : ''}${Math.abs(x).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })} USD`;
}
export function fmtSignedPct(v, d = 2) {
  const x = Number(v);
  if (!Number.isFinite(x)) return '—';
  return `${x >= 0 ? '+' : ''}${x.toFixed(d)}%`;
}
