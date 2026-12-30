'use strict';

// Free forex market data for Scanr: pairs, pricing and candles come from
// Yahoo Finance's public chart/spark endpoints (no API key), the same way
// crypto mode uses Binance's public endpoints. OANDA is used ONLY for trading:
// accounts, orders, positions, protection and trade history.
//
// Output shapes match the rest of the app:
//   candles: [{ time (ms), open, high, low, close, volume }], oldest first
//   tickers: [{ symbol, instrument, price, bid, ask, spreadPips, sessionChangePct, ... }]
// sessionChangePct is vs previous close (NOT rolling 24h); spread is estimated. [SCAN-03, SCAN-16]

const instruments = require('./instruments');

const HOSTS = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DAY_MS = 86400000;

const TF_MS = {
    '1m': 60000, '5m': 300000, '15m': 900000, '30m': 1800000,
    '1h': 3600000, '2h': 7200000, '4h': 14400000, '1d': 86400000, '1w': 604800000,
};

// interval: Yahoo chart interval. chunkDays: max span per request.
// lookbackDays: how far back Yahoo serves this intraday interval (null = long history).
// aggregate: how many raw Yahoo bars make one output bar (2h/4h are built from 60m).
const TF_SPEC = {
    '1m':  { interval: '1m',  chunkDays: 7,    lookbackDays: 7,    aggregate: 1 },
    '5m':  { interval: '5m',  chunkDays: 59,   lookbackDays: 59,   aggregate: 1 },
    '15m': { interval: '15m', chunkDays: 59,   lookbackDays: 59,   aggregate: 1 },
    '30m': { interval: '30m', chunkDays: 59,   lookbackDays: 59,   aggregate: 1 },
    '1h':  { interval: '60m', chunkDays: 300,  lookbackDays: 700,  aggregate: 1 },
    '2h':  { interval: '60m', chunkDays: 300,  lookbackDays: 700,  aggregate: 2 },
    '4h':  { interval: '60m', chunkDays: 300,  lookbackDays: 700,  aggregate: 4 },
    '1d':  { interval: '1d',  chunkDays: 730,  lookbackDays: null, aggregate: 1 },
    '1w':  { interval: '1wk', chunkDays: 1825, lookbackDays: null, aggregate: 1 },
};

// Yahoo has no spot XAU/XAG feed; COMEX futures track spot closely enough for
// charts and strategy signals. Trading still executes on OANDA's spot XAU_USD.
const METAL_PROXY = { XAU: 'GC=F', XAG: 'SI=F' };

const TF_ALIASES = { '60m': '1h', '240m': '4h', d: '1d', day: '1d', w: '1w', week: '1w' };

function normalizeTf(timeframe) {
    const raw = String(timeframe || '').trim().toLowerCase();
    if (TF_SPEC[raw]) return raw;
    return TF_ALIASES[raw] || '';
}

function yahooTicker(symbol) {
    const norm = instruments.normalizeForexSymbol(symbol) || String(symbol || '').trim().toUpperCase();
    const parts = norm.split('_');
    if (parts.length !== 2) throw new Error(`Unsupported forex symbol "${symbol}". Use a pair like EUR_USD.`);
    const [base, quote] = parts;
    if (METAL_PROXY[base] && quote === 'USD') return METAL_PROXY[base];
    if (/^[A-Z]{3}$/.test(base) && /^[A-Z]{3}$/.test(quote)) return `${base}${quote}=X`;
    throw new Error(`No free market data mapping for ${norm}.`);
}

function sourceLabel(symbol) {
    const norm = instruments.normalizeForexSymbol(symbol) || String(symbol || '').toUpperCase();
    const base = norm.split('_')[0];
    return METAL_PROXY[base] ? `Yahoo Finance ${METAL_PROXY[base]}` : 'Yahoo Finance';
}

function rawTimeframeInfo(outputTf) {
    const spec = TF_SPEC[outputTf];
    const rawTf = spec.interval === '60m' ? '1h' : spec.interval === '1wk' ? '1w' : spec.interval;
    return { rawTf, step: TF_MS[rawTf] };
}

// Week buckets start Monday 00:00 UTC. 2h/4h/1d buckets anchor to the
// New York 17:00 session boundary (OANDA convention), DST-aware via Intl;
// other buckets are epoch-aligned. [SCAN-16]
function nyUtcOffsetMs(timeMs) {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York', hourCycle: 'h23',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(new Date(timeMs));
    const v = Object.fromEntries(parts.map((x) => [x.type, Number(x.value)]));
    const asUtc = Date.UTC(v.year, v.month - 1, v.day, v.hour % 24, v.minute, v.second);
    return asUtc - Math.floor(timeMs / 1000) * 1000;
}
function bucketStart(timeMs, stepMs, tf) {
    if (tf === '1w') return Math.floor((timeMs - 4 * DAY_MS) / stepMs) * stepMs + 4 * DAY_MS;
    if (tf === '2h' || tf === '4h' || tf === '1d') {
        const offset = nyUtcOffsetMs(timeMs);
        const local = timeMs + offset;
        const anchor = 17 * 3600000;
        return Math.floor((local - anchor) / stepMs) * stepMs + anchor - offset;
    }
    return Math.floor(timeMs / stepMs) * stepMs;
}

function isAligned(timeMs, tf) {
    if (tf === '1w') {
        const d = new Date(timeMs);
        return d.getUTCDay() === 1 && d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0;
    }
    if (tf === '1d') return timeMs % DAY_MS === 0;
    return timeMs % TF_MS[tf] === 0;
}

// Convert a Yahoo chart result into normalized raw bars. Yahoo appends a flat
// "current price" placeholder bar (stamped at regularMarketTime, often
// off-grid) when the market is closed; drop it so the last real candle stays
// the last real candle. getCandles() then appends a synthetic live bar.
function rawBarsFromChart(result, outputTf) {
    const { rawTf, step } = rawTimeframeInfo(outputTf);
    const ts = Array.isArray(result?.timestamp) ? result.timestamp : [];
    const q = result?.indicators?.quote?.[0] || {};
    const out = [];
    const byTime = new Map();
    for (let i = 0; i < ts.length; i++) {
        const time = Math.round(Number(ts[i]) * 1000);
        const open = Number(q.open?.[i]);
        const high = Number(q.high?.[i]);
        const low = Number(q.low?.[i]);
        const close = Number(q.close?.[i]);
        if (!Number.isFinite(time) || !(close > 0) || !Number.isFinite(open) || !Number.isFinite(high) || !Number.isFinite(low)) continue;
        const volume = Number(q.volume?.[i]) || 0;
        byTime.set(time, { time, open, high, low, close, volume });
    }
    let bars = [...byTime.values()].sort((a, b) => a.time - b.time);
    while (bars.length > 1) {
        const last = bars[bars.length - 1];
        const prev = bars[bars.length - 2];
        const flat = last.open === last.high && last.high === last.low && last.low === last.close && !last.volume;
        const aligned = isAligned(last.time, rawTf);
        const sameBucket = Math.floor(last.time / step) === Math.floor(prev.time / step);
        if (flat && (!aligned || sameBucket)) bars.pop();
        else break;
    }
    for (const b of bars) out.push(b);
    return out;
}

function aggregateCandles(bars, tfMs, tf = '') {
    const out = [];
    let cur = null;
    for (const b of bars) {
        const bucket = bucketStart(b.time, tfMs, tf);
        if (!cur || cur.time !== bucket) {
            if (cur) out.push(cur);
            cur = { time: bucket, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume || 0 };
        } else {
            cur.high = Math.max(cur.high, b.high);
            cur.low = Math.min(cur.low, b.low);
            cur.close = b.close;
            cur.volume += b.volume || 0;
        }
    }
    if (cur) out.push(cur);
    return out;
}

function compactBars(bars) {
    return bars.map((b) => {
        const out = { time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume };
        if (b.synthetic) { out.synthetic = true; out.stale = Boolean(b.stale); out.marketClosed = Boolean(b.marketClosed); }
        return out;
    });
}

// -- HTTP with host fallback + small in-memory caches ----------------------

const inflight = new Map();
const chartCache = new Map();
const rangeCache = new Map();
const tickerCache = new Map();
const MAX_CACHE = 1500;

function putCache(map, key, value) {
    map.set(key, value);
    if (map.size > MAX_CACHE) {
        const oldest = map.keys().next().value;
        map.delete(oldest);
    }
}

async function requestYahoo(pathAndQuery) {
    let lastErr = null;
    for (const host of HOSTS) {
        try {
            const res = await fetch(`${host}${pathAndQuery}`, {
                headers: { 'User-Agent': UA, Accept: 'application/json' },
                signal: AbortSignal.timeout(12000),
            });
            const text = await res.text();
            let data = null;
            try { data = JSON.parse(text); } catch (_) { /* non-JSON error page */ }
            if (!res.ok) {
                const desc = data?.chart?.error?.description || data?.finance?.error?.description || `HTTP ${res.status}`;
                const err = new Error(`Forex data provider error: ${desc}`);
                err.status = res.status;
                lastErr = err;
                if (res.status === 400 || res.status === 404 || res.status === 422) break;
                continue;
            }
            if (data?.chart?.error) {
                lastErr = new Error(`Forex data provider error: ${data.chart.error.description || 'unknown error'}`);
                break;
            }
            return data;
        } catch (e) {
            lastErr = e;
        }
    }
    throw lastErr || new Error('Forex data provider is unreachable.');
}

function fetchChartCached(ticker, interval, opts = {}) {
    const { period1, period2, range } = opts;
    const key = range
        ? `${ticker}|${interval}|r:${range}`
        : `${ticker}|${interval}|p:${period1}:${period2}`;
    const hit = chartCache.get(key);
    if (hit && Date.now() - hit.at < hit.ttl) return Promise.resolve(hit.value);
    if (inflight.has(key)) return inflight.get(key);
    const params = new URLSearchParams({ interval, includePrePost: 'false' });
    if (range) params.set('range', range);
    else { params.set('period1', String(period1)); params.set('period2', String(period2)); }
    const live = range || (Number(period2) * 1000 > Date.now() - 2 * 3600 * 1000);
    const ttl = live ? 8000 : 10 * 60 * 1000;
    const p = (async () => {
        const data = await requestYahoo(`/v8/finance/chart/${encodeURIComponent(ticker)}?${params.toString()}`);
        const result = data?.chart?.result?.[0];
        if (!result) throw new Error(`No forex data returned for ${ticker}.`);
        putCache(chartCache, key, { at: Date.now(), ttl, value: result });
        return result;
    })();
    inflight.set(key, p);
    return p.finally(() => inflight.delete(key));
}

// -- Candles ---------------------------------------------------------------

async function getCandlesRange(symbol, timeframe, fromMs, toMs, { maxBars = 20000 } = {}) {
    const ticker = yahooTicker(symbol);
    const tf = normalizeTf(timeframe);
    if (!tf) throw new Error(`Unsupported forex timeframe "${timeframe}". Use 1m, 5m, 15m, 30m, 1h, 2h, 4h, 1d or 1w.`);
    const spec = TF_SPEC[tf];
    const step = TF_MS[tf];
    const now = Date.now();
    let start = Math.max(0, Number(fromMs));
    const end = Math.min(Number(toMs) || now, now + 60000);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new Error('Choose a valid forex candle range.');
    // Yahoo intraday history is limited (1m ~7 days, 5m-30m ~60 days, 1h ~2 years).
    if (spec.lookbackDays) start = Math.max(start, now - spec.lookbackDays * DAY_MS);
    if (end <= start) return [];

    // Exact range in the key: bucketed keys shared results across different
    // exact ranges. [SCAN-16]
    const cacheKey = `${ticker}|${tf}|${start}|${end}|${Number(maxBars) || 0}`;
    const hit = rangeCache.get(cacheKey);
    if (hit && Date.now() - hit.at < hit.ttl) return hit.value;
    if (inflight.has(cacheKey)) return inflight.get(cacheKey);
    const ttl = end > now - 2 * 3600 * 1000 ? 8000 : 5 * 60 * 1000;

    const p = (async () => {
        const { rawTf } = rawTimeframeInfo(tf);
        const chunkMs = spec.chunkDays * DAY_MS;
        const rawByTime = new Map();
        let cursor = start;
        let guard = 0;
        let lastError = null;
        let failedChunks = 0;
        while (cursor < end && guard < 80) {
            guard += 1;
            const chunkEnd = Math.min(end, cursor + chunkMs);
            // Pad both ends so the bucket containing cursor/chunkEnd is inside the request.
            const p1 = Math.max(0, Math.floor((cursor - 2 * step) / 1000));
            const p2 = Math.min(Math.floor((now + 60000) / 1000), Math.ceil((chunkEnd + 2 * step) / 1000));
            try {
                const result = await fetchChartCached(ticker, spec.interval, { period1: p1, period2: p2 });
                for (const b of rawBarsFromChart(result, tf)) rawByTime.set(b.time, b);
            } catch (e) {
                // A failed chunk (including the first) must not abort later
                // chunks; the result is labelled partial instead. [SCAN-16]
                lastError = e;
                failedChunks += 1;
            }
            cursor = chunkEnd;
        }
        if (!rawByTime.size && lastError) throw lastError;
        let bars = [...rawByTime.values()].sort((a, b) => a.time - b.time);
        if (spec.aggregate > 1) bars = aggregateCandles(bars, step, tf);
        const bucketFloor = bucketStart(start, step, tf);
        let out = bars.filter((c) => c.time + step > Math.max(start, bucketFloor) && c.time <= end);
        let truncated = false;
        if (out.length > maxBars) {
            // Keep the NEWEST bars and say so; dropping newest silently
            // presented old data as the requested range. [SCAN-16]
            out = out.slice(-Math.max(1, Number(maxBars) || out.length));
            truncated = true;
        }
        const candles = compactBars(out);
        candles.truncated = truncated;
        candles.partial = failedChunks > 0;
        if (failedChunks > 0) candles.failedChunks = failedChunks;
        return candles;
    })();

    inflight.set(cacheKey, p);
    try {
        const value = await p;
        // Never cache a partial result as if complete. [SCAN-16]
        if (!value.partial) putCache(rangeCache, cacheKey, { at: Date.now(), ttl, value });
        return value;
    } finally {
        inflight.delete(cacheKey);
    }
}

// Same range with explicit completeness metadata for API responses.
async function getCandlesRangeMeta(symbol, timeframe, fromMs, toMs, opts = {}) {
    const candles = await getCandlesRange(symbol, timeframe, fromMs, toMs, opts);
    return {
        candles: [...candles],
        truncated: Boolean(candles.truncated),
        partial: Boolean(candles.partial),
        failedChunks: candles.failedChunks || 0,
    };
}

// Latest series in Binance/OANDA-compatible shape: the last candle is always
// the in-progress bar. When the market is closed (weekend) or the last Yahoo
// bar is finished, a flat synthetic bar is appended at last.time + step so the
// strategy engine's `.slice(0, -1)` closed-candle logic keeps working.
async function getCandles(symbol, timeframe, { limit = 500 } = {}) {
    const tf = normalizeTf(timeframe);
    if (!tf) throw new Error(`Unsupported forex timeframe "${timeframe}". Use 1m, 5m, 15m, 30m, 1h, 2h, 4h, 1d or 1w.`);
    const step = TF_MS[tf];
    const want = Math.max(2, Math.min(5000, Number(limit) || 500));
    const now = Date.now();
    const rawSpan = (want + 4) * step;
    // Pad the calendar window so weekends/holidays (no bars) don't leave us
    // short of the requested number of candles, especially during market close.
    const calendarSpan = tf === '1d'
        ? rawSpan * 1.6 + 30 * DAY_MS
        : tf === '1w'
            ? rawSpan * 1.2 + 60 * DAY_MS
            : rawSpan * 1.5 + 4 * DAY_MS;
    const rows = await getCandlesRange(symbol, timeframe, now - calendarSpan, now, { maxBars: 20000 });
    const out = rows.slice(-want);
    if (out.length) {
        const last = out[out.length - 1];
        const nowMs = Date.now();
        const curBucket = bucketStart(nowMs, step, tf);
        if (bucketStart(last.time, step, tf) < curBucket) {
            // Synthetic in-progress bar at the CURRENT bucket, explicitly
            // flagged when the feed/market is stale or closed (e.g. weekend)
            // instead of a Saturday bar masquerading as live. [SCAN-16]
            const inst = await instruments.getInstrument(symbol).catch(() => null);
            const marketClosed = inst ? !instruments.isMarketOpen(inst, new Date(nowMs)) : false;
            const stale = marketClosed || (nowMs - last.time > 2 * step);
            out.push({
                time: curBucket, open: last.close, high: last.close, low: last.close,
                close: last.close, volume: 0, synthetic: true, stale, marketClosed,
            });
            if (out.length > want) out.shift();
        }
    }
    return compactBars(out);
}

// -- Tickers / pricing -----------------------------------------------------

async function mapSparkRow(symbol, resp) {
    const meta = resp?.meta || {};
    let price = Number(meta.regularMarketPrice);
    if (!(price > 0)) {
        const closes = resp?.indicators?.quote?.[0]?.close || [];
        for (let k = closes.length - 1; k >= 0; k--) {
            if (Number(closes[k]) > 0) { price = Number(closes[k]); break; }
        }
    }
    if (!(price > 0)) return null;
    const prev = Number(meta.chartPreviousClose ?? meta.previousClose);
    // Vs previous close = session change, not rolling 24h. [SCAN-03]
    const sessionChangePct = prev > 0 ? ((price - prev) / prev) * 100 : null;
    const inst = await instruments.getInstrument(symbol);
    const pipSize = Number(inst?.pipSize) > 0 ? Number(inst.pipSize) : 0.0001;
    // Yahoo has no bid/ask; derive an indicative quote from the reference
    // spread (pips) on the instrument. Real execution spread is OANDA's.
    const spreadPips = Number(inst?.spreadPips) > 0 ? Number(inst.spreadPips) : 1;
    const spread = spreadPips * pipSize;
    const time = Number(meta.regularMarketTime) > 0 ? Number(meta.regularMarketTime) * 1000 : Date.now();
    return {
        symbol,
        instrument: symbol,
        instrumentName: inst?.displaySymbol || symbol.replace('_', '/'),
        price: Number(price.toFixed(8)),
        bid: Number((price - spread / 2).toFixed(8)),
        ask: Number((price + spread / 2).toFixed(8)),
        spread: Number(spread.toFixed(8)),
        spreadPips,
        spreadEstimated: true,
        time,
        timestamp: time,
        previousClose: prev > 0 ? prev : null,
        sessionChangePct,
        changeBasis: 'session',
        currency: meta.currency || inst?.quote || 'USD',
        source: 'yahoo',
    };
}

async function fetchTickersChunk(symbols) {
    const pairs = [];
    for (const symbol of symbols) {
        try { pairs.push([symbol, yahooTicker(symbol)]); } catch (_) { /* skip unmapped */ }
    }
    if (!pairs.length) return [];
    let sparkMap = null;
    try {
        const tickers = pairs.map((p) => p[1]);
        const data = await requestYahoo(`/v7/finance/spark?symbols=${encodeURIComponent(tickers.join(','))}&range=1d&interval=5m`);
        const result = data?.spark?.result;
        if (Array.isArray(result)) {
            sparkMap = new Map();
            for (const row of result) {
                const resp = Array.isArray(row?.response) ? row.response[0] : row?.response;
                if (resp?.meta) sparkMap.set(String(row.symbol || resp.meta.symbol), resp);
            }
        }
    } catch (_) { /* fall back to per-symbol chart requests below */ }
    const out = [];
    for (const [symbol, ticker] of pairs) {
        try {
            let resp = sparkMap?.get(ticker);
            if (!resp) resp = await fetchChartCached(ticker, '5m', { range: '1d' });
            const row = await mapSparkRow(symbol, resp);
            if (row) {
                putCache(tickerCache, symbol, { at: Date.now(), value: row }); // bounded [SCAN-16]
                out.push(row);
            }
        } catch (_) { /* skip this symbol; others still load */ }
    }
    return out;
}

const TICKER_TTL = 5000;

async function getTickers(symbolList) {
    const input = Array.isArray(symbolList) ? symbolList : String(symbolList || '').split(',');
    const symbols = [...new Set(input.map((s) => instruments.normalizeForexSymbol(s) || String(s || '').trim().toUpperCase()).filter(Boolean))];
    const now = Date.now();
    const found = new Map();
    const missing = [];
    for (const s of symbols) {
        const hit = tickerCache.get(s);
        if (hit && now - hit.at < TICKER_TTL) found.set(s, hit.value);
        else missing.push(s);
    }
    for (let i = 0; i < missing.length; i += 20) {
        const chunk = missing.slice(i, i + 20);
        const rows = await fetchTickersChunk(chunk).catch(() => []);
        for (const r of rows) found.set(r.symbol, r);
    }
    // Stale-on-error: serve the last known quote flagged stale rather than
    // making the symbol silently disappear. [SCAN-16]
    for (const s of symbols) {
        if (!found.has(s)) {
            const hit = tickerCache.get(s);
            if (hit) found.set(s, { ...hit.value, stale: true, staleAgeMs: now - hit.at });
        }
    }
    return symbols.map((s) => found.get(s)).filter(Boolean);
}

async function getTicker(symbol) {
    const rows = await getTickers([symbol]);
    if (!rows.length) throw new Error(`No forex price available for ${symbol} right now.`);
    return rows[0];
}

// Convert an instrument's quote-currency price into the account currency.
// Falls back to a live cross rate via the free ticker when needed.
async function getQuoteToAccountRate(instrument, price, accountCurrency = 'USD') {
    const fx = require('./utils/forexMath');
    const direct = fx.selfQuoteToAccountRate({
        base: instrument?.base, quote: instrument?.quote, accountCurrency, price,
    });
    if (direct != null) return direct;
    const quote = String(instrument?.quote || '').toUpperCase();
    const acct = String(accountCurrency || 'USD').toUpperCase();
    if (!quote || !acct || quote === acct) return 1;
    for (const [pair, invert] of [[`${quote}_${acct}`, false], [`${acct}_${quote}`, true]]) {
        try {
            const inst = await instruments.getInstrument(pair);
            if (!inst || inst.assetClass !== 'forex') continue;
            const tk = await getTicker(pair);
            if (tk.price > 0) return invert ? 1 / tk.price : tk.price;
        } catch (_) { /* try the inverse pair */ }
    }
    return null;
}

function lookbackDays(timeframe) {
    const tf = normalizeTf(timeframe);
    return tf ? TF_SPEC[tf].lookbackDays : null;
}

function clearCache() {
    chartCache.clear(); rangeCache.clear(); tickerCache.clear();
}

module.exports = {
    normalizeTf,
    yahooTicker,
    sourceLabel,
    getCandles,
    getCandlesRange,
    getCandlesRangeMeta,
    getTickers,
    getTicker,
    getQuoteToAccountRate,
    lookbackDays,
    clearCache,
    _internal: { TF_MS, TF_SPEC, rawBarsFromChart, aggregateCandles, bucketStart, isAligned, nyUtcOffsetMs, mapSparkRow, tickerCache, rangeCache },
};
