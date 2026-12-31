// TERM-32: pure forex preview maths, mirroring backend execution maths
// (utils/forexMath) including cross pairs via a quote->account rate.

// quoteToAccount: value of 1 unit of quote currency in account currency.
// EUR_GBP on USD account: quote GBP, rate = GBPUSD price.
// USD_JPY on USD account: quote JPY, rate = 1/USDJPY.
// EUR_USD on USD: rate 1. GBP_USD... base==account handled by rate too:
// margin = units * price * marginRate * quoteToAccount (price in quote).
export function forexPreview({ units, price, pipSize, marginRate, quoteToAccount, slPrice } = {}) {
  const u = Number(units) || 0;
  const px = Number(price) || 0;
  const pip = Number(pipSize) || 0;
  const mr = Number(marginRate) || 0;
  const rate = Number(quoteToAccount) || 0;
  if (!(u > 0) || !(px > 0) || !(rate > 0)) return { margin: null, pipVal: null, risk: null };
  const margin = mr > 0 ? u * px * mr * rate : null;
  const pipVal = pip > 0 ? pip * u * rate : null;
  const sl = Number(slPrice) || 0;
  const risk = sl > 0 ? Math.abs(px - sl) * u * rate : null;
  return { margin, pipVal, risk };
}

// Derive quote->account rate from available pair prices.
// prices: { 'GBP_USD': 1.27, 'USD_JPY': 150, ... }
export function quoteToAccountRate(quote, account, prices = {}) {
  const q = String(quote || '').toUpperCase();
  const a = String(account || '').toUpperCase();
  if (!q || !a) return 0;
  if (q === a) return 1;
  const direct = Number(prices[`${q}_${a}`]) || 0;
  if (direct > 0) return direct;
  const inverse = Number(prices[`${a}_${q}`]) || 0;
  if (inverse > 0) return 1 / inverse;
  return 0;
}

// Pip-distance protection frozen at an anchor price: the absolute stop does
// not drift with ticker ticks while the user reviews the ticket.
export function pipProtectionPrice({ anchor, pips, pipSize, side, leg } = {}) {
  const a = Number(anchor) || 0;
  const p = Number(pips) || 0;
  const pip = Number(pipSize) || 0;
  if (!(a > 0) || !(p > 0) || !(pip > 0)) return 0;
  const isBuy = side !== 'Sell';
  const dist = p * pip;
  const price = leg === 'sl'
    ? (isBuy ? a - dist : a + dist)
    : (isBuy ? a + dist : a - dist);
  return price > 0 ? price : 0;
}
