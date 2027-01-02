'use strict';

// Shared backend data service for Scanner > Screener.
//
// Every public market API call for the screener happens here — once per
// server, not once per browser tab — behind short-TTL shared caches and a
// single paced upstream queue. Browsers talk only to /api/screener/market and
// /api/screener/metrics, which serve cached data instantly and let slow
// indicator builds fill in progressively while the client polls.

const instruments = require('../instruments');
const forexData = require('../forexData');
const math = require('./screenerMath');

const BINANCE_FAPI = 'https://fapi.binance.com';
const BINANCE_SPOT = 'https://api.binance.com';
const BYBIT = 'https://api.bybit.com';
// Free public spot feeds (no API key): tickers + klines only, so funding /
// derivatives stay null on these venues and render as "—".
const SPOT_VENUES = {
  OKX: 'https://www.okx.com',
  KuCoin: 'https://api.kucoin.com',
  Gate: 'https://api.gateio.ws',
  MEXC: 'https://api.mexc.com',
  Bitget: 'https://api.bitget.com',
};

const ALLOWED_EXCHANGES = new Set(['Binance', 'Bybit', ...Object.keys(SPOT_VENUES)]);
const ALLOWED_QUOTES = new Set(['USDT', 'USDC', 'BTC', 'ETH', 'Any']);
const ALLOWED_TFS = new Set(['15m', '1h', '4h', '12h', '1d', '1w']);
const DOT_TFS = ['15m', '1h', '4h', '12h', '1d', '1w'];
const BYBIT_INTERVAL = { '15m': '15', '1h': '60', '4h': '240', '12h': '720', '1d': 'D', '1w': 'W' };

// Free-tier request budget: core 200 klines / 3min and dots 100x6 / 10min
// through the paced queue stays ~2 upstream req/s worst case, shared by all
// users. Rows outside the universe are computed on demand (see
// requestOnDemand) when a client actually displays/filters them.
const METRIC_UNIVERSE = 200;
const DOT_UNIVERSE = 100;
const DERIV_UNIVERSE = 75;

const TTL = {
  base: 15 * 1000,              // market rows (tickers) — matches the 15s UI refresh
  coingecko: 5 * 60 * 1000,     // market cap / performance enrichment
  core: 3 * 60 * 1000,          // timeframe indicators for top 200
  sectors: 6 * 60 * 60 * 1000,  // CoinGecko category -> sector map
  dots: 10 * 60 * 1000,         // RSI dots across 6 timeframes for top 100
  deriv: 3 * 60 * 1000,         // open interest / long-short for top 75
};
const FAIL_COOLDOWN_MS = 20 * 1000;
const numOrNull = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };

// ── Global upstream queue (paced, bounded concurrency) ──────────────────
const limiter = { maxActive: 12, minGapMs: 25, active: 0, lastStart: 0, queue: [], priorityQueue: [], timer: null };

function schedule(fn, priority = false) {
  if (limiter.queue.length + limiter.priorityQueue.length > 2000) return Promise.reject(new Error('Screener upstream queue is full; retry shortly.'));
  return new Promise((resolve, reject) => {
    (priority ? limiter.priorityQueue : limiter.queue).push({ fn, resolve, reject });
    pumpLimiter();
  });
}

function pumpLimiter() {
  if (limiter.active >= limiter.maxActive) return;
  const wait = Math.max(0, limiter.lastStart + limiter.minGapMs - Date.now());
  if (wait > 0) {
    if (!limiter.timer) {
      limiter.timer = setTimeout(() => { limiter.timer = null; pumpLimiter(); }, wait);
      if (limiter.timer.unref) limiter.timer.unref();
    }
    return;
  }
  const job = limiter.priorityQueue.shift() || limiter.queue.shift();
  if (!job) return;
  limiter.active += 1;
  limiter.lastStart = Date.now();
  Promise.resolve()
    .then(job.fn)
    .then(job.resolve, job.reject)
    .finally(() => {
      limiter.active -= 1;
      setImmediate(pumpLimiter);
    });
  if (limiter.active < limiter.maxActive) setImmediate(pumpLimiter);
}

async function fetchJson(url, { timeoutMs = 12000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  if (timer.unref) timer.unref();
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function upstreamJson(url, opts, priority = false) {
  return schedule(() => fetchJson(url, opts), priority);
}

async function mapLimit(items, limit, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const item = items[i];
      i += 1;
      await fn(item);
    }
  }));
}

// ── Caches ───────────────────────────────────────────────────────────────
const baseCache = new Map();     // key -> { value, at, inflight }
const coreCache = new Map();     // key -> part entry
const dotsCache = new Map();     // key -> part entry
const derivCache = new Map();    // key -> part entry
const cgCache = { value: null, at: 0, failedAt: 0, inflight: null };
const sectorCache = { value: null, at: 0, failedAt: 0, inflight: null };
const onDemandInflight = new Set();

function resetCaches() {
  baseCache.clear();
  coreCache.clear();
  dotsCache.clear();
  derivCache.clear();
  cgCache.value = null; cgCache.at = 0; cgCache.failedAt = 0; cgCache.inflight = null;
  sectorCache.value = null; sectorCache.at = 0; sectorCache.failedAt = 0; sectorCache.inflight = null;
  onDemandInflight.clear();
  stopMiniTickerWs();
  limiter.queue.length = 0;
  limiter.priorityQueue.length = 0;
  if (limiter.timer) { clearTimeout(limiter.timer); limiter.timer = null; }
  limiter.active = 0; limiter.lastStart = 0;
}


// ── Free spot venues (OKX / KuCoin / Gate / MEXC / Bitget) ───────────────
// Pure parsers (unit-tested) normalise each venue to the shared row shape:
// symbol is BASE+QUOTE with no separator, matching Binance/Bybit rows.
function spotRow(base, quote, price, change24h, quoteVolume, high, low) {
  return {
    symbol: `${base}${quote}`,
    base,
    price,
    change24h,
    quoteVolume,
    funding: null,
    high24h: high,
    low24h: low,
    rangePos: price != null && high != null && low != null && high > low
      ? ((price - low) / (high - low)) * 100 : null,
  };
}
const validRows = (rows) => rows.filter((r) => r.base && Number.isFinite(r.price) && r.price > 0);

function parseOkxTickers(data, quote) {
  return validRows((data?.data || []).map((t) => {
    const [base, q] = String(t.instId || '').split('-');
    if (q !== quote) return spotRow('', quote, null);
    const last = numOrNull(t.last); const open = numOrNull(t.open24h);
    return spotRow(base, quote, last,
      last != null && open > 0 ? ((last - open) / open) * 100 : null,
      numOrNull(t.volCcy24h), numOrNull(t.high24h), numOrNull(t.low24h));
  }));
}
function parseKucoinTickers(data, quote) {
  return validRows((data?.data?.ticker || []).map((t) => {
    const [base, q] = String(t.symbol || '').split('-');
    if (q !== quote) return spotRow('', quote, null);
    return spotRow(base, quote, numOrNull(t.last),
      numOrNull(t.changeRate) == null ? null : Number(t.changeRate) * 100,
      numOrNull(t.volValue), numOrNull(t.high), numOrNull(t.low));
  }));
}
function parseGateTickers(data, quote) {
  return validRows((Array.isArray(data) ? data : []).map((t) => {
    const [base, q] = String(t.currency_pair || '').split('_');
    if (q !== quote) return spotRow('', quote, null);
    return spotRow(base, quote, numOrNull(t.last), numOrNull(t.change_percentage),
      numOrNull(t.quote_volume), numOrNull(t.high_24h), numOrNull(t.low_24h));
  }));
}
function parseMexcTickers(data, quote) {
  return validRows((Array.isArray(data) ? data : []).map((t) => {
    const sym = String(t.symbol || '');
    if (!sym.endsWith(quote) || sym.length <= quote.length) return spotRow('', quote, null);
    return spotRow(sym.slice(0, -quote.length), quote, numOrNull(t.lastPrice),
      numOrNull(t.priceChangePercent) == null ? null : Number(t.priceChangePercent) * 100, numOrNull(t.quoteVolume),
      numOrNull(t.highPrice), numOrNull(t.lowPrice));
  }));
}
function parseBitgetTickers(data, quote) {
  return validRows((data?.data || []).map((t) => {
    const sym = String(t.symbol || '');
    if (!sym.endsWith(quote) || sym.length <= quote.length) return spotRow('', quote, null);
    return spotRow(sym.slice(0, -quote.length), quote, numOrNull(t.lastPr),
      numOrNull(t.change24h) == null ? null : Number(t.change24h) * 100,
      numOrNull(t.quoteVolume), numOrNull(t.high24h), numOrNull(t.low24h));
  }));
}
const SPOT_TICKER_PARSERS = {
  OKX: parseOkxTickers, KuCoin: parseKucoinTickers, Gate: parseGateTickers,
  MEXC: parseMexcTickers, Bitget: parseBitgetTickers,
};
function spotTickerUrl(exchange) {
  switch (exchange) {
    case 'OKX': return `${SPOT_VENUES.OKX}/api/v5/market/tickers?instType=SPOT`;
    case 'KuCoin': return `${SPOT_VENUES.KuCoin}/api/v1/market/allTickers`;
    case 'Gate': return `${SPOT_VENUES.Gate}/api/v4/spot/tickers`;
    case 'MEXC': return `${SPOT_VENUES.MEXC}/api/v3/ticker/24hr`;
    case 'Bitget': return `${SPOT_VENUES.Bitget}/api/v2/spot/market/tickers`;
    default: return null;
  }
}
// Venue symbol for a normalised BASE+QUOTE symbol.
function spotVenueSymbol(exchange, symbol, quote) {
  const q = quote === 'Any' ? 'USDT' : quote;
  const base = symbol.endsWith(q) ? symbol.slice(0, -q.length) : symbol;
  if (exchange === 'OKX' || exchange === 'KuCoin') return `${base}-${q}`;
  if (exchange === 'Gate') return `${base}_${q}`;
  return symbol; // MEXC / Bitget: BASEQUOTE
}
const SPOT_INTERVALS = {
  OKX: { '15m': '15m', '1h': '1H', '4h': '4H', '12h': '12H', '1d': '1Dutc', '1w': '1Wutc' },
  KuCoin: { '15m': '15min', '1h': '1hour', '4h': '4hour', '12h': '12hour', '1d': '1day', '1w': '1week' },
  Gate: { '15m': '15m', '1h': '1h', '4h': '4h', '12h': null, '1d': '1d', '1w': '7d' },
  MEXC: { '15m': '15m', '1h': '60m', '4h': '4h', '12h': null, '1d': '1d', '1w': '1W' },
  Bitget: { '15m': '15min', '1h': '1h', '4h': '4h', '12h': '12h', '1d': '1day', '1w': '1week' },
};
function spotCandleUrl(exchange, venueSymbol, tf, limit) {
  const iv = SPOT_INTERVALS[exchange]?.[tf];
  if (!iv) return null;
  const sym = encodeURIComponent(venueSymbol);
  switch (exchange) {
    case 'OKX': return `${SPOT_VENUES.OKX}/api/v5/market/candles?instId=${sym}&bar=${iv}&limit=${limit}`;
    case 'KuCoin': {
      const tfSec = { '15m': 900, '1h': 3600, '4h': 14400, '12h': 43200, '1d': 86400, '1w': 604800 }[tf] || 14400;
      const startAt = Math.floor(Date.now() / 1000) - tfSec * (limit + 2);
      return `${SPOT_VENUES.KuCoin}/api/v1/market/candles?type=${iv}&symbol=${sym}&startAt=${startAt}`;
    }
    case 'Gate': return `${SPOT_VENUES.Gate}/api/v4/spot/candlesticks?currency_pair=${sym}&interval=${iv}&limit=${limit}`;
    case 'MEXC': return `${SPOT_VENUES.MEXC}/api/v3/klines?symbol=${sym}&interval=${iv}&limit=${limit}`;
    case 'Bitget': return `${SPOT_VENUES.Bitget}/api/v2/spot/market/candles?symbol=${sym}&granularity=${iv}&limit=${limit}`;
    default: return null;
  }
}
// Normalise venue candle arrays to oldest-first OHLCV. Field order differs:
// KuCoin [ts,open,close,high,low,vol], Gate [ts,quoteVol,close,high,low,open],
// the rest [ts,open,high,low,close,vol]. Timestamps sort ascending.
function parseSpotCandles(exchange, data, limit) {
  const raw = exchange === 'OKX' || exchange === 'Bitget' ? (data?.data || [])
    : exchange === 'KuCoin' ? (data?.data || []) : (Array.isArray(data) ? data : []);
  const rows = raw.map((k) => {
    if (!Array.isArray(k)) return null;
    const ts = Number(k[0]);
    let o; let h; let l; let c; let v;
    if (exchange === 'KuCoin') { [, o, c, h, l, v] = k; }
    else if (exchange === 'Gate') { [, , c, h, l, o] = k; v = k[6]; }
    else { [, o, h, l, c, v] = k; }
    return { ts, open: Number(o), high: Number(h), low: Number(l), close: Number(c), volume: Number(v) || 0 };
  }).filter((c) => c && Number.isFinite(c.close) && c.close > 0);
  rows.sort((a, b) => a.ts - b.ts);
  return rows.slice(-limit).map(({ ts, ...c }) => c);
}
// Aggregate smaller candles into a larger timeframe (MEXC has no 12h).
function aggregateCandles(candles, group) {
  const out = [];
  for (let i = 0; i < candles.length; i += group) {
    const chunk = candles.slice(i, i + group);
    if (!chunk.length) break;
    out.push({
      open: chunk[0].open,
      high: Math.max(...chunk.map((c) => c.high)),
      low: Math.min(...chunk.map((c) => c.low)),
      close: chunk[chunk.length - 1].close,
      volume: chunk.reduce((a, c) => a + (c.volume || 0), 0),
    });
  }
  return out;
}

// ── Base market rows ─────────────────────────────────────────────────────
function baseKey(exchange, quote, assetClass) {
  return assetClass === 'forex' ? 'forex' : `${exchange}:${quote === 'Any' ? 'USDT' : quote}`;
}

async function fetchBaseRows(exchange, quote, assetClass) {
  if (assetClass === 'forex') {
    const list = await instruments.listInstruments('forex');
    const pairs = Array.isArray(list) ? list : [];
    const symbols = pairs.map((i) => i.symbol).filter(Boolean).slice(0, 80);
    if (!symbols.length) throw new Error('No forex instruments available right now.');
    const tickers = await forexData.getTickers(symbols, { allowStale: true });
    const bySym = new Map((tickers || []).map((t) => [t.symbol, t]));
    return pairs.map((i) => {
      const t = bySym.get(i.symbol) || {};
      const price = Number(t.price);
      const ch = Number(t.sessionChangePct ?? t.changePct);
      return {
        symbol: i.symbol,
        base: i.displaySymbol || i.symbol.replace('_', '/'),
        price: Number.isFinite(price) ? price : null,
        change24h: Number.isFinite(ch) ? ch : null,
        quoteVolume: null,
        funding: null,
        marketCap: null,
        sector: 'Forex',
      };
    }).filter((r) => r.price != null);
  }

  if (exchange === 'Bybit') {
    if (!['USDT', 'USDC', 'Any'].includes(quote)) throw new Error(`Unsupported quote ${quote} on Bybit (linear markets are USDT/USDC).`);
    const data = await upstreamJson(`${BYBIT}/v5/market/tickers?category=linear`);
    return (data?.result?.list || [])
      .filter((t) => t.symbol.endsWith(quote === 'Any' ? 'USDT' : quote))
      .map((t) => ({
        symbol: t.symbol,
        base: t.symbol.replace(/(USDT|USDC)$/, ''),
        price: numOrNull(t.lastPrice),
        change24h: numOrNull(t.price24hPcnt) == null ? null : Number(t.price24hPcnt) * 100,
        quoteVolume: numOrNull(t.turnover24h),
        funding: numOrNull(t.fundingRate) == null ? null : Number(t.fundingRate) * 100,
        openInterestUsd: Number(t.openInterestValue) || null,
        high24h: numOrNull(t.highPrice24h),
        low24h: numOrNull(t.lowPrice24h),
        rangePos: Number(t.highPrice24h) > Number(t.lowPrice24h)
          ? ((Number(t.lastPrice) - Number(t.lowPrice24h)) / (Number(t.highPrice24h) - Number(t.lowPrice24h))) * 100 : null,
      }))
      .filter((r) => Number.isFinite(r.price) && r.price > 0);
  }

  if (SPOT_VENUES[exchange]) {
    const q = quote === 'Any' ? 'USDT' : quote;
    const data = await upstreamJson(spotTickerUrl(exchange));
    const rows = SPOT_TICKER_PARSERS[exchange](data, q);
    if (!rows.length) throw new Error(`No ${q} markets returned by ${exchange} right now.`);
    return rows;
  }

  if (exchange !== 'Binance') throw new Error(`Unsupported exchange: ${exchange}`);

  if (quote === 'USDT' || quote === 'Any') {
    const [tickers, premium] = await Promise.all([
      upstreamJson(`${BINANCE_FAPI}/fapi/v1/ticker/24hr`),
      upstreamJson(`${BINANCE_FAPI}/fapi/v1/premiumIndex`).catch(() => []),
    ]);
    return math.mergeBinanceRows(tickers, premium);
  }
  // Non-USDT quote: Binance spot pairs.
  const all = await upstreamJson(`${BINANCE_SPOT}/api/v3/ticker/24hr`);
  return (Array.isArray(all) ? all : [])
    .filter((t) => t.symbol.endsWith(quote))
    .map((t) => ({
      symbol: t.symbol,
      base: t.symbol.slice(0, -quote.length),
      price: numOrNull(t.lastPrice),
      change24h: numOrNull(t.priceChangePercent),
      quoteVolume: numOrNull(t.quoteVolume),
      funding: null,
      high24h: numOrNull(t.highPrice),
      low24h: numOrNull(t.lowPrice),
      rangePos: Number(t.highPrice) > Number(t.lowPrice)
        ? ((Number(t.lastPrice) - Number(t.lowPrice)) / (Number(t.highPrice) - Number(t.lowPrice))) * 100 : null,
    }))
    .filter((r) => Number.isFinite(r.price) && r.price > 0);
}

function baseMeta(exchange, quote, assetClass) {
  const e = baseCache.get(baseKey(exchange, quote, assetClass));
  return { at: e?.at || null, stale: Boolean(e?.value && Date.now() - e.at >= TTL.base) };
}
async function getBaseRows(exchange, quote, assetClass) {
  const key = baseKey(exchange, quote, assetClass);
  const now = Date.now();
  const cached = baseCache.get(key);
  if (cached?.value && now - cached.at < TTL.base) return cached.value;
  if (cached?.inflight) return cached.inflight;
  const entry = cached || { value: null, at: 0, inflight: null };
  const p = fetchBaseRows(exchange, quote, assetClass)
    .then((rows) => {
      entry.value = rows;
      entry.at = Date.now();
      entry.inflight = null;
      return rows;
    })
    .catch((err) => {
      entry.inflight = null;
      if (entry.value) return entry.value;
      throw err;
    });
  entry.inflight = p;
  baseCache.set(key, entry);
  return p;
}

// ── CoinGecko enrichment (market cap / performance / BTC dominance) ──────
async function fetchCoinGecko() {
  const [markets, global] = await Promise.all([
    upstreamJson('https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250&page=1&price_change_percentage=1h,24h,7d,30d'),
    upstreamJson('https://api.coingecko.com/api/v3/global').catch(() => null),
  ]);
  const byBase = {};
  for (const m of Array.isArray(markets) ? markets : []) {
    const base = String(m.symbol || '').toUpperCase();
    if (!base) continue;
    if (byBase[base] && (byBase[base].marketCap || 0) >= (m.market_cap || 0)) continue;
    byBase[base] = {
      marketCap: m.market_cap ?? null,
      fromAthPct: m.ath_change_percentage ?? null,
      change1h: m.price_change_percentage_1h_in_currency ?? null,
      change7d: m.price_change_percentage_7d_in_currency ?? null,
      change30d: m.price_change_percentage_30d_in_currency ?? null,
    };
  }
  return { byBase, btcDom: global?.data?.market_cap_percentage?.btc ?? null };
}

function getCoinGecko() {
  const now = Date.now();
  if (cgCache.value && now - cgCache.at < TTL.coingecko) return Promise.resolve(cgCache.value);
  if (cgCache.failedAt && now - cgCache.failedAt < FAIL_COOLDOWN_MS) {
    return Promise.resolve(cgCache.value || { byBase: {}, btcDom: null });
  }
  if (cgCache.inflight) {
    return cgCache.value ? Promise.resolve(cgCache.value) : cgCache.inflight;
  }
  const p = fetchCoinGecko()
    .then((v) => {
      cgCache.value = v;
      cgCache.at = Date.now();
      cgCache.failedAt = 0;
      cgCache.inflight = null;
      return v;
    })
    .catch(() => {
      cgCache.failedAt = Date.now();
      cgCache.inflight = null;
      return cgCache.value || { byBase: {}, btcDom: null };
    });
  cgCache.inflight = p;
  // Serve stale enrichment immediately while refreshing in the background.
  return cgCache.value ? Promise.resolve(cgCache.value) : p;
}


// ── Sector map from CoinGecko categories (free, cached 6h) ───────────────
// CoinGecko returns no per-coin category, so invert: fetch each chosen
// category's top-250 coins once (16 paced calls per 6h) and build
// BASE -> sector. Earlier categories win for multi-category coins; the
// curated map in screenerMath still takes precedence for majors.
const CG_SECTOR_CATEGORIES = [
  ['layer-1', 'Layer 1'],
  ['smart-contract-platform', 'Smart Contracts'],
  ['layer-2', 'Layer 2'],
  ['decentralized-finance-defi', 'DeFi'],
  ['decentralized-exchange', 'DEX'],
  ['centralized-exchange-token-cex', 'CEX'],
  ['meme-token', 'Memes'],
  ['artificial-intelligence', 'AI'],
  ['oracle', 'Oracles'],
  ['depin', 'DePIN'],
  ['real-world-assets-rwa', 'RWA'],
  ['liquid-staking-derivatives', 'LSD'],
  ['privacy-coins', 'Privacy'],
  ['gaming', 'Gaming'],
  ['payment-solutions', 'Payments'],
  ['layer-0', 'Layer 0'],
];
function mergeSectorCategories(lists) {
  // lists: [{ sector, coins: [{symbol, market_cap}] }] in priority order.
  const byBase = {};
  const capOf = {};
  for (const { sector, coins } of lists || []) {
    for (const coin of coins || []) {
      const base = String(coin?.symbol || '').toUpperCase();
      if (!base) continue;
      const cap = Number(coin.market_cap) || 0;
      // Ticker collisions: keep the largest-cap coin's sector, but never
      // let a later (lower-priority) category steal an equal/bigger coin.
      if (byBase[base] && capOf[base] >= cap) continue;
      if (byBase[base] && capOf[base] > 0 && cap <= capOf[base] * 2) continue;
      byBase[base] = sector;
      capOf[base] = cap;
    }
  }
  return byBase;
}
async function fetchSectorMap() {
  const lists = [];
  for (const [category, sector] of CG_SECTOR_CATEGORIES) {
    try {
      const coins = await upstreamJson(
        `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&category=${category}&order=market_cap_desc&per_page=250&page=1`,
      );
      if (Array.isArray(coins)) lists.push({ sector, coins });
    } catch { /* one bad category slug must not lose the rest */ }
  }
  if (!lists.length) throw new Error('CoinGecko categories unavailable');
  return mergeSectorCategories(lists);
}
// Non-blocking: returns the cached map (or {}) immediately and refreshes in
// the background, so a cold sector cache never delays market rows.
function getSectorMap() {
  const now = Date.now();
  const fresh = sectorCache.value && now - sectorCache.at < TTL.sectors;
  if (!fresh && !sectorCache.inflight
    && !(sectorCache.failedAt && now - sectorCache.failedAt < FAIL_COOLDOWN_MS)) {
    sectorCache.inflight = fetchSectorMap()
      .then((v) => { sectorCache.value = v; sectorCache.at = Date.now(); sectorCache.failedAt = 0; })
      .catch(() => { sectorCache.failedAt = Date.now(); })
      .finally(() => { sectorCache.inflight = null; });
  }
  return sectorCache.value || {};
}

// ── Candles (all upstream calls paced through the queue) ─────────────────
async function getCandles(symbol, tf, limit, exchange, quote, assetClass, priority = false) {
  if (assetClass === 'forex') {
    const rows = await schedule(() => forexData.getCandles(symbol, tf, { limit }), priority);
    return (rows || []).map((c) => ({
      open: Number(c.open), high: Number(c.high), low: Number(c.low), close: Number(c.close), volume: Number(c.volume) || 0,
    })).filter((c) => Number.isFinite(c.close));
  }
  if (exchange === 'Bybit') {
    const iv = BYBIT_INTERVAL[tf] || '240';
    const data = await upstreamJson(`${BYBIT}/v5/market/kline?category=linear&symbol=${encodeURIComponent(symbol)}&interval=${iv}&limit=${limit}`, undefined, priority);
    return (data?.result?.list || []).slice().reverse().map((k) => ({
      open: Number(k[1]), high: Number(k[2]), low: Number(k[3]), close: Number(k[4]), volume: Number(k[5]) || 0,
    }));
  }
  if (SPOT_VENUES[exchange]) {
    const venueSymbol = spotVenueSymbol(exchange, symbol, quote);
    if ((exchange === 'MEXC' || exchange === 'Gate') && tf === '12h') { // no native 12h: aggregate 4h x3
      const data = await upstreamJson(spotCandleUrl(exchange, venueSymbol, '4h', Math.min(1000, limit * 3)), undefined, priority);
      return aggregateCandles(parseSpotCandles(exchange, data, limit * 3), 3).slice(-limit);
    }
    const url = spotCandleUrl(exchange, venueSymbol, tf, limit);
    if (!url) throw new Error(`Unsupported timeframe ${tf} on ${exchange}.`);
    const data = await upstreamJson(url, undefined, priority);
    return parseSpotCandles(exchange, data, limit);
  }
  const spot = quote !== 'USDT' && quote !== 'Any';
  const url = spot
    ? `${BINANCE_SPOT}/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(tf)}&limit=${limit}`
    : `${BINANCE_FAPI}/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(tf)}&limit=${limit}`;
  const kl = await upstreamJson(url, undefined, priority);
  return (Array.isArray(kl) ? kl : []).map((k) => ({
    open: Number(k[1]), high: Number(k[2]), low: Number(k[3]), close: Number(k[4]), volume: Number(k[5]) || 0,
  }));
}

// ── Part caches (core metrics / RSI dots / derivatives) ──────────────────
function ensurePart(cache, key, ttl, builder) {
  const now = Date.now();
  let e = cache.get(key);
  if (!e) {
    e = { data: {}, ready: false, at: 0, startedAt: 0, inflight: null, failedAt: 0, error: '' };
    cache.set(key, e);
  }
  if (e.inflight) return e;
  if (e.ready && now - e.at < ttl) return e;
  if (e.failedAt && now - e.failedAt < FAIL_COOLDOWN_MS) return e;
  e.startedAt = now;
  e.error = '';
  // Fresh map per build: symbols that drop out of the universe are evicted
  // instead of serving stale indicators forever. Progressive fills are
  // visible because e.data points at the fresh map from the start.
  const fresh = {};
  const previous = e.data;
  e.data = fresh;
  let setCount = 0;
  e.inflight = Promise.resolve()
    .then(() => builder({ set(symbol, value) { fresh[symbol] = value; setCount += 1; }, entry: e }))
    .then((result) => {
      const total = Number(result?.total) || setCount;
      const ok = Number(result?.ok ?? setCount);
      const enough = total === 0 || ok >= Math.ceil(total * 0.5);
      e.at = Date.now();
      e.ready = enough;
      e.failedAt = enough ? 0 : Date.now();
      if (!enough && setCount === 0 && Object.keys(previous).length) e.data = previous;
      e.inflight = null;
    })
    .catch((err) => {
      e.error = err?.message || 'refresh failed';
      e.failedAt = Date.now();
      e.inflight = null;
      if (setCount === 0 && Object.keys(previous).length) { e.data = previous; e.ready = true; }
      else e.ready = false;
    });
  return e;
}

function topTargets(rows, count) {
  return [...rows].sort((a, b) => (b.quoteVolume || 0) - (a.quoteVolume || 0)).slice(0, count);
}

async function buildCore({ exchange, quote, assetClass, tf }, sink) {
  const rows = await getBaseRows(exchange, quote, assetClass);
  const targets = topTargets(rows, assetClass === 'forex' ? rows.length : METRIC_UNIVERSE);
  let ok = 0;
  await mapLimit(targets, 8, async (row) => {
    try {
      const candles = await getCandles(row.symbol, tf, 220, exchange, quote, assetClass, true);
      if (candles.length >= 20) {
        sink.set(row.symbol, { ...math.candleMetrics(candles), ...math.technicalMetrics(candles) });
        ok += 1;
      }
    } catch { /* skip symbol; other symbols still fill in */ }
  });
  return { total: targets.length, ok };
}

async function buildDots({ exchange, quote, assetClass }, sink) {
  const rows = await getBaseRows(exchange, quote, assetClass);
  const targets = topTargets(rows, assetClass === 'forex' ? rows.length : METRIC_UNIVERSE).slice(0, DOT_UNIVERSE);
  await mapLimit(targets, 8, async (row) => {
    const per = {};
    await Promise.all(DOT_TFS.map(async (dtf) => {
      try {
        const candles = await getCandles(row.symbol, dtf, 60, exchange, quote, assetClass);
        per[dtf] = candles.length >= 20 ? math.candleMetrics(candles).rsi : null;
      } catch { per[dtf] = null; }
    }));
    sink.set(row.symbol, per);
  });
  return { total: targets.length, ok: targets.length };
}

async function buildDeriv({ exchange, quote }, sink) {
  const rows = await getBaseRows(exchange, quote, 'crypto');
  const targets = topTargets(rows, DERIV_UNIVERSE);
  await mapLimit(targets, 8, async (row) => {
    try {
      const [oi, ls, oiHist] = await Promise.all([
        upstreamJson(`${BINANCE_FAPI}/fapi/v1/openInterest?symbol=${encodeURIComponent(row.symbol)}`).catch(() => null),
        upstreamJson(`${BINANCE_FAPI}/futures/data/globalLongShortAccountRatio?symbol=${encodeURIComponent(row.symbol)}&period=1h&limit=1`).catch(() => null),
        upstreamJson(`${BINANCE_FAPI}/futures/data/openInterestHist?symbol=${encodeURIComponent(row.symbol)}&period=1h&limit=25`).catch(() => null),
      ]);
      const out = {};
      if (oi?.openInterest && row.price) out.openInterestUsd = Number(oi.openInterest) * row.price;
      if (Array.isArray(ls) && ls[0]) out.longShort = Number(ls[0].longShortRatio);
      if (Array.isArray(oiHist) && oiHist.length > 1) {
        const last = Number(oiHist[oiHist.length - 1].sumOpenInterestValue);
        const h1 = Number(oiHist[oiHist.length - 2].sumOpenInterestValue);
        const h24 = Number(oiHist[0].sumOpenInterestValue);
        if (h1) out.oiChange1h = ((last - h1) / h1) * 100;
        if (h24 && oiHist.length >= 25) out.oiChange24h = ((last - h24) / h24) * 100;
        if (last) out.openInterestUsd = last;
      }
      sink.set(row.symbol, out);
    } catch { /* optional; skip symbol */ }
  });
  return { total: targets.length, ok: targets.length };
}

function derivApplicable(exchange, quote, assetClass) {
  return assetClass !== 'forex' && exchange === 'Binance' && (quote === 'USDT' || quote === 'Any');
}


// ── Fresher Binance prices: !miniTicker@arr websocket overlay ────────────
// One shared socket for the whole server; ticks (~1s) overlay the 15s REST
// base rows so displayed prices/change/volume are seconds old, not up to
// 15s. REST stays the source of truth for the symbol universe and funding;
// if the socket drops, rows simply age back to REST freshness.
const miniTicker = { map: new Map(), at: 0, ws: null, reconnectTimer: null, stopped: true };
function applyMiniTickers(rows, map, at, now = Date.now()) {
  if (!map || !map.size || !at || now - at > 10000) return rows;
  return rows.map((r) => {
    const t = map.get(r.symbol);
    if (!t) return r;
    return {
      ...r,
      price: t.price,
      change24h: t.open > 0 ? ((t.price - t.open) / t.open) * 100 : r.change24h,
      quoteVolume: t.quoteVolume ?? r.quoteVolume,
      high24h: t.high ?? r.high24h,
      low24h: t.low ?? r.low24h,
      rangePos: t.high > t.low ? ((t.price - t.low) / (t.high - t.low)) * 100 : r.rangePos,
    };
  });
}
function startMiniTickerWs() {
  if (miniTicker.ws || process.env.DISABLE_SCREENER_WS === '1') return;
  let WebSocket;
  try { WebSocket = require('ws'); } catch { return; }
  miniTicker.stopped = false;
  try {
    const ws = new WebSocket('wss://fstream.binance.com/ws/!miniTicker@arr');
    miniTicker.ws = ws;
    ws.on('message', (buf) => {
      try {
        const arr = JSON.parse(buf.toString());
        if (!Array.isArray(arr)) return;
        for (const t of arr) {
          if (!t?.s || !String(t.s).endsWith('USDT')) continue;
          miniTicker.map.set(t.s, {
            price: Number(t.c), open: Number(t.o),
            high: Number(t.h), low: Number(t.l), quoteVolume: Number(t.q),
          });
        }
        miniTicker.at = Date.now();
      } catch { /* ignore malformed frame */ }
    });
    const retry = () => {
      if (miniTicker.ws === ws) miniTicker.ws = null;
      if (miniTicker.stopped || miniTicker.reconnectTimer) return;
      miniTicker.reconnectTimer = setTimeout(() => {
        miniTicker.reconnectTimer = null;
        startMiniTickerWs();
      }, 5000);
      if (miniTicker.reconnectTimer.unref) miniTicker.reconnectTimer.unref();
    };
    ws.on('close', retry);
    ws.on('error', () => { try { ws.close(); } catch { /* already closed */ } });
    if (ws._socket?.unref) ws._socket.unref();
  } catch { miniTicker.ws = null; }
}
function stopMiniTickerWs() {
  miniTicker.stopped = true;
  if (miniTicker.reconnectTimer) { clearTimeout(miniTicker.reconnectTimer); miniTicker.reconnectTimer = null; }
  if (miniTicker.ws) { try { miniTicker.ws.close(); } catch { /* ignore */ } miniTicker.ws = null; }
  miniTicker.map.clear();
  miniTicker.at = 0;
}

// ── Public payload builders ──────────────────────────────────────────────
function normalizeParams({ exchange, quote, assetClass }) {
  const isForex = assetClass === 'forex';
  const ex = isForex ? 'Forex' : String(exchange || 'Binance');
  if (!isForex && !ALLOWED_EXCHANGES.has(ex)) throw new Error('Unsupported exchange.');
  const q = String(quote || 'USDT');
  if (!isForex && !ALLOWED_QUOTES.has(q)) throw new Error('Unsupported quote.');
  return { exchange: ex, quote: isForex ? 'USDT' : q, assetClass: isForex ? 'forex' : 'crypto' };
}

function normalizeTf(tf) {
  const t = String(tf || '4h');
  return ALLOWED_TFS.has(t) ? t : '4h';
}

async function getMarketPayload(params) {
  const p = normalizeParams(params || {});
  let rows = await getBaseRows(p.exchange, p.quote, p.assetClass);
  if (p.assetClass !== 'forex' && p.exchange === 'Binance' && (p.quote === 'USDT' || p.quote === 'Any')) {
    startMiniTickerWs();
    rows = applyMiniTickers(rows, miniTicker.map, miniTicker.at);
  }
  const cg = p.assetClass === 'forex' ? { byBase: {}, btcDom: null } : await getCoinGecko();
  const sectorMap = p.assetClass === 'forex' ? {} : getSectorMap();
  const enriched = rows.map((r) => {
    const e = cg.byBase?.[String(r.base || '').toUpperCase()] || {};
    return {
      ...r,
      marketCap: e.marketCap ?? r.marketCap ?? null,
      fromAthPct: e.fromAthPct ?? null,
      change1h: e.change1h ?? null,
      change7d: e.change7d ?? null,
      change30d: e.change30d ?? null,
      sector: r.sector || (p.assetClass === 'forex' ? 'Forex' : (math.sectorOf(r.base) || sectorMap[String(r.base || '').toUpperCase()] || null)),
      btcDom: cg.btcDom ?? null,
    };
  });
  return {
    ok: true,
    exchange: p.exchange,
    quote: p.quote,
    assetClass: p.assetClass,
    updatedAt: baseMeta(p.exchange, p.quote, p.assetClass).at || Date.now(),
    stale: baseMeta(p.exchange, p.quote, p.assetClass).stale,
    indicatorUniverse: METRIC_UNIVERSE,
    dotsUniverse: DOT_UNIVERSE,
    rows: enriched,
  };
}

function getMetricsPayload(params, tfInput, extraTfsInput) {
  const p = normalizeParams(params || {});
  const tf = normalizeTf(tfInput);
  const key = baseKey(p.exchange, p.quote, p.assetClass);
  const core = ensurePart(coreCache, `core:${key}:${tf}`, TTL.core, (sink) => buildCore({ ...p, tf }, sink));
  const dots = ensurePart(dotsCache, `dots:${key}`, TTL.dots, (sink) => buildDots(p, sink));
  let deriv = { data: {}, ready: true, at: 0 };
  if (derivApplicable(p.exchange, p.quote, p.assetClass)) {
    deriv = ensurePart(derivCache, `deriv:${key}`, TTL.deriv, (sink) => buildDeriv(p, sink));
  }
  const coreByTf = { [tf]: core.data };
  const coreReadyByTf = { [tf]: !!core.ready };
  const extraTfs = [...new Set(String(extraTfsInput || '').split(',').map((t) => normalizeTf(t.trim())).filter((t) => t !== tf))].slice(0, 5);
  for (const etf of extraTfs) {
    const part = ensurePart(coreCache, `core:${key}:${etf}`, TTL.core, (sink) => buildCore({ ...p, tf: etf }, sink));
    coreByTf[etf] = part.data;
    coreReadyByTf[etf] = !!part.ready;
  }
  return {
    ok: true,
    exchange: p.exchange,
    quote: p.quote,
    tf,
    coreByTf,
    coreReadyByTf,
    // Perf: no duplicate `core` copy of coreByTf[tf] (was serialized twice,
    // ~half the metrics payload). Clients read coreByTf[tf].
    coreReady: !!core.ready,
    coreUpdatedAt: core.at || null,
    dots: dots.data,
    dotsReady: !!dots.ready,
    dotsUpdatedAt: dots.at || null,
    deriv: deriv.data,
    derivReady: !!deriv.ready,
    derivUpdatedAt: deriv.at || null,
    pending: !(core.ready && dots.ready && deriv.ready),
  };
}


// ── On-demand metrics for rows outside the top-200 universe ──────────────
// When a client displays/filters specific symbols (search, deep scroll,
// rules), compute just those (priority queue, deduped, capped) and merge
// into the shared core cache so every later client benefits.
function requestOnDemand(params, tf, symbols) {
  const p = normalizeParams(params || {});
  const t = normalizeTf(tf);
  const key = baseKey(p.exchange, p.quote, p.assetClass);
  const core = ensurePart(coreCache, `core:${key}:${t}`, TTL.core, (sink) => buildCore({ ...p, tf: t }, sink));
  const wanted = [...new Set((Array.isArray(symbols) ? symbols : [])
    .map((x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, ''))
    .filter(Boolean))].slice(0, 100)
    .filter((sym) => !core.data[sym] && !onDemandInflight.has(`${key}:${t}:${sym}`));
  for (const sym of wanted) {
    const id = `${key}:${t}:${sym}`;
    onDemandInflight.add(id);
    getCandles(sym, t, 220, p.exchange, p.quote, p.assetClass, true)
      .then((candles) => {
        if (candles.length >= 20) {
          core.data[sym] = { ...math.candleMetrics(candles), ...math.technicalMetrics(candles) };
        }
      })
      .catch(() => { /* unknown symbol on this venue: stays "—" */ })
      .finally(() => onDemandInflight.delete(id));
  }
  return wanted.length;
}

// ── Cache warm-up (server start, non-blocking) ───────────────────────────
// First user after a restart should not stare at empty indicators while
// the shared builds run. Fire-and-forget; failures are swallowed because
// the normal request path retries with stale-while-revalidate anyway.
function warmScreenerCache() {
  try {
    const params = { exchange: 'Binance', quote: 'USDT' };
    startMiniTickerWs();
    getSectorMap();
    const market = getMarketPayload(params).catch(() => null);
    getMetricsPayload(params, '4h');
    return market;
  } catch {
    return Promise.resolve(null);
  }
}

module.exports = {
  getMarketPayload,
  getMetricsPayload,
  requestOnDemand,
  warmScreenerCache,
  ALLOWED_EXCHANGES,
  METRIC_UNIVERSE,
  DOT_UNIVERSE,
  normalizeParams,
  normalizeTf,
  TTL,
  // tests
  _resetCaches: resetCaches,
  _configureLimiter(cfg = {}) {
    if (Number.isFinite(cfg.maxActive) && cfg.maxActive > 0) limiter.maxActive = cfg.maxActive;
    if (Number.isFinite(cfg.minGapMs) && cfg.minGapMs >= 0) limiter.minGapMs = cfg.minGapMs;
  },
  _caches: { baseCache, coreCache, dotsCache, derivCache, cgCache, sectorCache },
  _parsers: {
    parseOkxTickers, parseKucoinTickers, parseGateTickers, parseMexcTickers,
    parseBitgetTickers, parseSpotCandles, aggregateCandles, spotVenueSymbol,
    mergeSectorCategories, applyMiniTickers,
  },
};
