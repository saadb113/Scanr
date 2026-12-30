// Shared affiliate pricing/slug logic (AFF-18/AFF-23). Mirrors the backend
// quotePrice()/normalizeSlug() in backend/affiliates.js so the displayed
// price and slug preview match what the server computes.

export function quotePrice({ listPrice, salePrice = null, promoPct = 0, pendingAuth = false } = {}) {
  const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  const list = round2(Math.max(0, Number(listPrice) || 0));
  const sale = salePrice === null || salePrice === undefined
    ? list
    : round2(Math.max(0, Math.min(list, Number(salePrice) || 0)));
  const clamped = Math.max(0, Math.min(90, Number(promoPct) || 0));
  const pct = pendingAuth ? 0 : clamped;
  const promoAmount = round2((sale * pct) / 100);
  return {
    listPrice: list,
    salePrice: sale,
    saleAmount: round2(list - sale),
    promoPct: pct,
    promoAmount,
    pendingPromoPct: pendingAuth ? clamped : 0,
    finalPrice: round2(sale - promoAmount),
  };
}

export function slugify(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30)
    .replace(/-+$/g, '');
}

export function formatMoney(amount, currency = 'USD') {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency || 'USD' })
      .format(Number(amount) || 0);
  } catch {
    return `${currency || 'USD'} ${(Number(amount) || 0).toFixed(2)}`;
  }
}
