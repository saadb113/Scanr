// Pure client-side mirror of backend/spotGrid.js math so the setup page and
// Settings tab previews update instantly while typing.
export const FEE_RATE = 0.001;
export const n = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };

export function spotLevels({ lowerPrice, upperPrice, gridCount, gridMode }) {
  const lo = n(lowerPrice); const hi = n(upperPrice); const N = Math.round(n(gridCount));
  if (!(lo > 0) || !(hi > lo) || !(N >= 2 && N <= 100)) return [];
  const out = [];
  // Altrady builds N intervals from gridCount, which gives N+1 levels.
  if (gridMode === 'arithmetic') {
    const step = (hi - lo) / N;
    for (let i = 0; i <= N; i += 1) out.push(i === N ? hi : lo + i * step);
  } else {
    const ratio = Math.pow(hi / lo, 1 / N);
    for (let i = 0; i <= N; i += 1) out.push(i === N ? hi : lo * ratio ** i);
  }
  return out;
}

export function profitPerStepAfterFees({ lowerPrice, upperPrice, gridCount, gridMode, feeRate = FEE_RATE }) {
  const lo = n(lowerPrice); const hi = n(upperPrice); const N = Math.round(n(gridCount));
  if (!(lo > 0) || !(hi > lo) || N < 2) return 0;
  const gross = gridMode === 'arithmetic'
    ? (((hi - lo) / N) / ((hi + lo) / 2)) * 100
    : (Math.pow(hi / lo, 1 / N) - 1) * 100;
  return Math.max(0, gross - n(feeRate) * 200);
}

export function defaultTpSl({ lowerPrice, upperPrice, price, tickSize = 0.01 }) {
  const p = n(price); const off = p * 0.025;
  const round = (v) => (tickSize > 0 ? Number((Math.round(v / tickSize) * tickSize).toFixed(10)) : v);
  return { takeProfitPrice: round(n(upperPrice) + off), stopLossPrice: round(Math.max(0, n(lowerPrice) - off)) };
}

export function allocate({ lowerPrice, upperPrice, gridCount, gridMode, investmentAmount, price, feeRate = FEE_RATE }) {
  const rawLevels = spotLevels({ lowerPrice, upperPrice, gridCount, gridMode });
  const N = Math.round(n(gridCount)); const px = n(price); const inv = n(investmentAmount);
  const lo = n(lowerPrice); const hi = n(upperPrice);
  if (!rawLevels.length || !(px > 0) || !(N >= 2)) {
    return { levels: [], rawLevels, buys: 0, sells: 0, orderQty: 0, rawBaseFraction: 0, baseFraction: 0, baseBudget: 0, quoteBudget: 0, baseQty: 0, initialBuyQty: 0, perBuyQuote: 0, perSellQty: 0, minBuyNotional: 0, feeReservationFactor: 0 };
  }
  const geo = gridMode === 'geometric'; const ratio = geo ? Math.pow(hi / lo, 1 / N) : 1; const arithStep = (hi - lo) / N;
  // Skip the grid level within half a step of the live price (Altrady rule).
  let kept = rawLevels.filter((p, i) => {
    if (px <= lo && i === 0) return true;
    if (px >= hi && i === rawLevels.length - 1) return true;
    const step = geo ? Math.abs(p * (1 - 1 / ratio)) : Math.abs(arithStep);
    const half = step / 2; const diff = Math.abs(px - p);
    if (diff < half - 1e-12) return false;
    if (Math.abs(diff - half) <= 1e-12 && p < px) return false;
    return true;
  });
  if (kept.length < 2) kept = rawLevels;
  const buyLevels = kept.filter((p) => p < px); const sellLevels = kept.filter((p) => p >= px);
  const buys = buyLevels.length; const sells = sellLevels.length;
  const fee = Math.max(0, Math.min(0.1, n(feeRate)));
  const feeFactor = Math.min(N * fee * 2, 0.25);
  const sumBuyLevels = buyLevels.reduce((s, p) => s + p, 0);
  const orderQty = inv > 0 ? inv / Math.max(1e-12, sumBuyLevels + px * (sells + feeFactor)) : 0;
  const initialBuyQty = orderQty * (sells + feeFactor);
  const baseBudget = initialBuyQty * px;
  const quoteBudget = Math.max(0, inv - baseBudget);
  const baseFraction = inv > 0 ? baseBudget / inv : 0;
  return {
    levels: kept, rawLevels, buys, sells, orderQty,
    rawBaseFraction: baseFraction, baseFraction, baseBudget, quoteBudget,
    baseQty: initialBuyQty, initialBuyQty,
    perBuyQuote: buys > 0 ? orderQty * (sumBuyLevels / buys) : 0,
    perSellQty: orderQty,
    minBuyNotional: buys > 0 ? orderQty * Math.min(...buyLevels) : 0,
    feeReservationFactor: feeFactor,
  };
}

export function previewSpot(cfg, price, filters = {}) {
  const { tickSize, minNotional = 5 } = filters || {};
  const specsMissing = !(n(tickSize) > 0) || !(n(filters?.stepSize) > 0) || !(n(minNotional) > 0);
  const px = n(price);
  const alloc = allocate({ ...cfg, price: px });
  const round = (v) => (tickSize > 0 ? Number((Math.round(v / tickSize) * tickSize).toFixed(10)) : v);
  const levels = alloc.levels.map((p, i) => ({
    levelIndex: i, price: round(p), rawPrice: p,
    side: p < px ? 'buy' : p > px ? 'sell' : '', entry: p !== px,
    qty: alloc.orderQty,
    value: alloc.orderQty * p,
  }));
  const stepPct = profitPerStepAfterFees(cfg);
  const N = Math.round(n(cfg.gridCount));
  const minInvestment = Math.max(0, N) * Math.max(0, n(minNotional));
  return {
    ...alloc, levels, stepPct, minInvestment,
    specsMissing, duplicateLevels: levels.some((l, i) => i > 0 && !(l.price > levels[i - 1].price)),
    capitalInitialEntries: levels.filter((l) => l.side === 'buy').reduce((sum, l) => sum + l.value, 0),
    capitalAllLevels: levels.reduce((sum, l) => sum + l.value, 0),
    baseAllocationPct: alloc.baseFraction * 100, quoteAllocationPct: 100 - alloc.baseFraction * 100,
    inRange: px > n(cfg.lowerPrice) && px < n(cfg.upperPrice),
  };
}

export function fmtNum(v, d = 2) {
  const x = Number(v);
  if (!Number.isFinite(x)) return '—';
  return x.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}
export function fmtUsdt(v, d = 2) {
  const x = Number(v);
  if (!Number.isFinite(x)) return '—';
  return `${x < 0 ? '-' : ''}${Math.abs(x).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })} USDT`;
}
export function fmtSignedPct(v, d = 2) {
  const x = Number(v);
  if (!Number.isFinite(x)) return '—';
  return `${x >= 0 ? '+' : ''}${x.toFixed(d)}%`;
}
export function fmtPrice(v) {
  const x = Number(v);
  if (!Number.isFinite(x) || x <= 0) return '—';
  // Whole-dollar assets show 2 decimals like a trading ticket (67.4 → 67.40).
  if (x >= 1) return x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: x >= 100 ? 2 : 4 });
  // Sub-dollar coins: keep 5 significant digits so tiny prices like PEPE
  // still show meaningful numbers instead of rounding to 0.
  return x.toLocaleString('en-US', { maximumSignificantDigits: 5, maximumFractionDigits: 12 });
}
export function fmtCompact(v) {
  const x = Number(v);
  if (!Number.isFinite(x)) return '—';
  if (Math.abs(x) >= 1e9) return `${(x / 1e9).toFixed(2)}B`;
  if (Math.abs(x) >= 1e6) return `${(x / 1e6).toFixed(2)}M`;
  if (Math.abs(x) >= 1e3) return `${(x / 1e3).toFixed(2)}K`;
  return x.toFixed(2);
}
export function roundTick(v, tick = 0.01) {
  if (!(tick > 0)) return Number(n(v).toPrecision(10));
  // Scientific-notation ticks (1e-7, 2.5e-7) need mantissa/exponent decimals.
  const text = String(tick).trim().toLowerCase();
  const [mantissa, expText] = text.split('e');
  const exp = expText !== undefined ? parseInt(expText, 10) || 0 : 0;
  const frac = mantissa.includes('.') ? mantissa.split('.')[1].length : 0;
  const dec = Math.max(0, Math.min(18, frac - exp));
  return Number((Math.round(n(v) / tick) * tick).toFixed(Math.min(18, dec)));
}
