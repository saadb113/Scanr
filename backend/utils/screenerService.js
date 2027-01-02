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

const ALLOWED_EXCHANGES = new Set(['Binance', 'Bybit']);
const ALLOWED_QUOTES = new Set(['USDT', 'USDC', 'BTC', 'ETH', 'Any']);
const ALLOWED_TFS = new Set(['15m', '1h', '4h', '12h', '1d', '1w']);
const DOT_TFS = ['15m', '1h', '4h', '12h', '1d', '1w'];
const BYBIT_INTERVAL = { '15m': '15', '1h': '60', '4h': '240', '12h': '720', '1d': 'D', '1w': 'W' };

const METRIC_UNIVERSE = 100;
const DOT_UNIVERSE = 50;
const DERIV_UNIVERSE = 50;

const TTL = {
  base: 15 * 1000,              // market rows (tickers) — matches the 15s UI refresh
  coingecko: 5 * 60 * 1000,     // market cap / performance enrichment
  core: 3 * 60 * 1000,          // timeframe indicators for top 100
  dots: 10 * 60 * 1000,         // RSI dots across 6 timeframes for top 50
  deriv: 3 * 60 * 1000,         // open interest / long-short for top 50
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

function resetCaches() {
  baseCache.clear();
  coreCache.clear();
  dotsCache.clear();
  derivCache.clear();
  cgCache.value = null; cgCache.at = 0; cgCache.failedAt = 0; cgCache.inflight = null;
  limiter.queue.length = 0;
  limiter.priorityQueue.length = 0;
  if (limiter.timer) { clearTimeout(limiter.timer); limiter.timer = null; }
  limiter.active = 0; limiter.lastStart = 0;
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
  const rows = await getBaseRows(p.exchange, p.quote, p.assetClass);
  const cg = p.assetClass === 'forex' ? { byBase: {}, btcDom: null } : await getCoinGecko();
  const enriched = rows.map((r) => {
    const e = cg.byBase?.[String(r.base || '').toUpperCase()] || {};
    return {
      ...r,
      marketCap: e.marketCap ?? r.marketCap ?? null,
      fromAthPct: e.fromAthPct ?? null,
      change1h: e.change1h ?? null,
      change7d: e.change7d ?? null,
      change30d: e.change30d ?? null,
      sector: r.sector || (p.assetClass === 'forex' ? 'Forex' : math.sectorOf(r.base)),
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

module.exports = {
  getMarketPayload,
  getMetricsPayload,
  normalizeParams,
  normalizeTf,
  TTL,
  // tests
  _resetCaches: resetCaches,
  _configureLimiter(cfg = {}) {
    if (Number.isFinite(cfg.maxActive) && cfg.maxActive > 0) limiter.maxActive = cfg.maxActive;
    if (Number.isFinite(cfg.minGapMs) && cfg.minGapMs >= 0) limiter.minGapMs = cfg.minGapMs;
  },
  _caches: { baseCache, coreCache, dotsCache, derivCache, cgCache },
};
