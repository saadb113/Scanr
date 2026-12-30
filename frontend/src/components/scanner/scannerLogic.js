// Pure scanner logic, extracted so it can be unit-tested without a DOM.
// Each helper corresponds to a SCAN audit fix; see backend/test/scan-*.test.js.

export const cardKeyOf = (card) => `${card.symbol}:${card.timeframe}`;

// [SCAN-07] Normalize a saved board without silently destroying it: returns
// the displayable cards plus what was dropped/deduped/truncated so the UI
// can warn and withhold persistence until the user confirms.
export function normalizeSavedCards(rawSaved, { validTimeframes, maxCards, isKnownSymbol = () => true }) {
  const raw = Array.isArray(rawSaved) ? rawSaved : [];
  const seen = new Set();
  const cards = [];
  let dropped = 0;
  let duplicates = 0;
  for (const card of raw) {
    const valid = card && card.id && card.symbol
      && validTimeframes.includes(card.timeframe) && isKnownSymbol(card.symbol);
    if (!valid) { dropped += 1; continue; }
    const key = cardKeyOf(card);
    if (seen.has(key)) { duplicates += 1; continue; }
    seen.add(key);
    cards.push(card);
  }
  const truncated = Math.max(0, cards.length - maxCards);
  return {
    cards: cards.slice(0, maxCards),
    dropped,
    duplicates,
    truncated,
    lossy: dropped > 0 || duplicates > 0 || truncated > 0,
    hadSaved: raw.length > 0,
  };
}

// [SCAN-05] Sort by live quote (falling back to candle price), missing
// values last in BOTH directions. Forex offers %-change sorts because raw
// price across quote currencies is meaningless.
export function sortedCards(list, activeSort, dataMap, liveQuotes = {}) {
  if (activeSort === 'default') return list;
  const priceOf = (card) => {
    const q = liveQuotes[card.symbol];
    if (Number.isFinite(q?.price)) return q.price;
    const d = dataMap[cardKeyOf(card)];
    return Number.isFinite(d?.price) ? d.price : null;
  };
  const changeOf = (card) => {
    const q = liveQuotes[card.symbol];
    if (Number.isFinite(q?.change24h)) return q.change24h;
    if (Number.isFinite(q?.sessionChangePct)) return q.sessionChangePct;
    const d = dataMap[cardKeyOf(card)];
    return Number.isFinite(d?.change24h) ? d.change24h : null;
  };
  const byValue = (get, dir) => (a, b) => {
    const va = get(a); const vb = get(b);
    if (va == null && vb == null) return a.symbol.localeCompare(b.symbol);
    if (va == null) return 1; // missing always last
    if (vb == null) return -1;
    return dir * (va - vb) || a.symbol.localeCompare(b.symbol);
  };
  const arr = [...list];
  switch (activeSort) {
    case 'az': return arr.sort((a, b) => a.symbol.localeCompare(b.symbol) || a.timeframe.localeCompare(b.timeframe));
    case 'za': return arr.sort((a, b) => b.symbol.localeCompare(a.symbol) || b.timeframe.localeCompare(a.timeframe));
    case 'price-hi': return arr.sort(byValue(priceOf, -1));
    case 'price-lo': return arr.sort(byValue(priceOf, 1));
    case 'change-hi': return arr.sort(byValue(changeOf, -1));
    case 'change-lo': return arr.sort(byValue(changeOf, 1));
    default: return arr;
  }
}

// [SCAN-06] Reorder only within the visible list: hidden cards keep their
// relative positions, visible cards take the visible slots in new order.
export function reorderVisible(cards, visibleIds, srcId, dstId) {
  const visible = visibleIds.map((id) => cards.find((c) => c.id === id)).filter(Boolean);
  const si = visible.findIndex((c) => c.id === srcId);
  const di = visible.findIndex((c) => c.id === dstId);
  if (si < 0 || di < 0 || si === di) return cards;
  const forward = si < di;
  const [moved] = visible.splice(si, 1);
  const target = visible.findIndex((c) => c.id === dstId);
  visible.splice(forward ? target + 1 : target, 0, moved);
  let vi = 0;
  const visibleSet = new Set(visibleIds);
  return cards.map((card) => (visibleSet.has(card.id) ? visible[vi++] : card));
}

// [SCAN-21] Search with aliases and suffix-aware normalization.
const SEARCH_ALIASES = {
  GOLD: 'XAU', SILVER: 'XAG', PLATINUM: 'XPT', PALLADIUM: 'XPD',
  EURO: 'EUR', POUND: 'GBP', YEN: 'JPY', FRANC: 'CHF', DOLLAR: 'USD',
  BITCOIN: 'BTC', ETHEREUM: 'ETH', SOLANA: 'SOL', DOGECOIN: 'DOGE',
};
export function normalizeSearchQuery(raw) {
  let q = String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
  if (SEARCH_ALIASES[q]) q = SEARCH_ALIASES[q];
  return q;
}
export function searchSymbols(universe, rawQuery, { isForex = false, displayOf = null, limit = 40 } = {}) {
  const q = normalizeSearchQuery(rawQuery);
  if (!q) return [];
  const compactQ = q.replace(/[^A-Z0-9]/g, '');
  return (universe || [])
    .map((symbol) => {
      let haystacks;
      if (isForex) {
        const display = String(displayOf?.(symbol) || symbol.replace('_', '/')).toUpperCase();
        haystacks = [display, display.replace(/[^A-Z0-9]/g, ''), symbol.replace('_', '')];
      } else {
        const base = symbol.replace(/USDT$/, '');
        haystacks = [base, symbol];
      }
      const query = isForex ? compactQ : q.replace(/USDT$/, '');
      const rank = haystacks.some((h) => h === query || h === compactQ) ? 0
        : haystacks.some((h) => h.startsWith(query) || h.startsWith(compactQ)) ? 1
          : haystacks.some((h) => h.includes(query) || h.includes(compactQ)) ? 2 : 99;
      return { symbol, rank };
    })
    .filter((item) => item.rank < 99)
    .sort((a, b) => a.rank - b.rank || a.symbol.localeCompare(b.symbol))
    .slice(0, limit)
    .map((item) => item.symbol);
}

// [SCAN-24] Badge the soonest upcoming event; impact is shown by colour and
// the tooltip notes any higher-impact event later in the window.
export function pickCalendarEvent(events, now = Date.now()) {
  const upcoming = (events || [])
    .filter((ev) => new Date(ev.startsAt).getTime() >= now - 30 * 60000)
    .sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime());
  if (!upcoming.length) return null;
  const rank = { high: 3, medium: 2, low: 1 };
  const soonest = upcoming[0];
  const higherLater = upcoming.find((ev) => (rank[ev.impact] || 0) > (rank[soonest.impact] || 0));
  return higherLater ? { ...soonest, higherImpactLater: higherLater } : soonest;
}

// [SCAN-03] True rolling-24h change: reference is the last close at or
// before 24h ago. Returns null when no such candle exists (never compares
// against the first candle of an arbitrary window).
export function rolling24hChange(candles, now = Date.now()) {
  // candles: [{time(ms), close}] or scanner rows with time in ms.
  if (!Array.isArray(candles) || candles.length < 2) return null;
  const last = candles[candles.length - 1];
  const target = now - 86400000;
  let ref = null;
  for (const c of candles) {
    if (c.time <= target && Number.isFinite(c.close) && c.close > 0) ref = c;
    else if (c.time > target) break;
  }
  if (!ref || !Number.isFinite(last.close) || last.close <= 0) return null;
  // Reference must actually be ~24h old, not days old (weekend gap is
  // labelled session change by the ticker, not 24h).
  if (target - ref.time > 6 * 3600000) return null;
  return ((last.close - ref.close) / ref.close) * 100;
}

// [SCAN-10] Sanitize candles for lightweight-charts: finite OHLC, sorted,
// deduped by time (last wins).
export function sanitizeChartCandles(candles) {
  const byTime = new Map();
  for (const c of candles || []) {
    if (!c || !Number.isFinite(c.time)) continue;
    const { open, high, low, close } = c;
    if (![open, high, low, close].every(Number.isFinite)) continue;
    byTime.set(c.time, { time: c.time, open, high, low, close });
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

// [SCAN-10] Defined bias: last close vs SMA20 of closes; neutral without
// enough data (never defaults bullish).
export function chartBias(closes) {
  const clean = (closes || []).filter(Number.isFinite);
  if (clean.length < 20) return { label: 'Neutral bias', tone: 'neutral' };
  const sma = clean.slice(-20).reduce((a, b) => a + b, 0) / 20;
  const last = clean[clean.length - 1];
  if (last > sma) return { label: 'Bullish bias (close > SMA20)', tone: 'bull' };
  if (last < sma) return { label: 'Bearish bias (close < SMA20)', tone: 'bear' };
  return { label: 'Neutral bias', tone: 'neutral' };
}

// [SCAN-10/20] Price precision from instrument or magnitude: low-price
// coins keep significant digits instead of collapsing to 0.00000.
export function pricePrecision(value, instrument = null) {
  if (Number.isInteger(instrument?.displayPrecision)) return instrument.displayPrecision;
  if (!Number.isFinite(value) || value === 0) return 2;
  const abs = Math.abs(value);
  if (abs >= 1000) return 2;
  if (abs >= 1) return 4;
  // Enough decimals for ~4 significant figures.
  return Math.min(10, Math.max(4, Math.ceil(-Math.log10(abs)) + 3));
}
export function formatScannerPrice(value, { isForex = false, symbol = '', instrument = null } = {}) {
  if (!Number.isFinite(value)) return '—';
  if (isForex) {
    const sym = String(symbol || '').toUpperCase();
    if (Number.isInteger(instrument?.displayPrecision)) return value.toFixed(instrument.displayPrecision);
    if (sym.startsWith('XAU') || sym.startsWith('XAG')) return value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (sym.includes('JPY')) return value.toFixed(3);
    return value.toFixed(5);
  }
  const dp = pricePrecision(value, instrument);
  return value.toLocaleString(undefined, { minimumFractionDigits: Math.min(dp, 2), maximumFractionDigits: dp });
}

// [SCAN-11] Resolve a CoinDetail symbol: forex pairs stay forex, crypto
// must look like a Binance USDT pair; anything else is invalid, not coerced.
export function resolveCoinSymbol(raw) {
  const s = String(raw || '').trim().toUpperCase().replace(/[\s/-]/g, '_');
  if (/^[A-Z]{3}_[A-Z]{3}$/.test(s) || /^X(AU|AG)_USD$/.test(s)) {
    return { symbol: s, assetClass: 'forex', base: s.split('_')[0], quote: s.split('_')[1] };
  }
  const compact = s.replace(/_/g, '');
  if (/^[A-Z0-9]{2,15}USDT$/.test(compact)) {
    return { symbol: compact, assetClass: 'crypto', base: compact.slice(0, -4), quote: 'USDT' };
  }
  if (/^[A-Z0-9]{2,10}$/.test(compact)) {
    return { symbol: `${compact}USDT`, assetClass: 'crypto', base: compact, quote: 'USDT' };
  }
  return null;
}
