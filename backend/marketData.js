'use strict';

// Market-data adapter seam. Three implementations:
// - BinanceMarketDataProvider wraps the existing public Binance kline/ticker
//   endpoints (same shapes/behaviour the crypto pages already use).
// - ForexMarketDataProvider wraps the free forex feed (forexData.js, Yahoo
//   Finance public chart/spark endpoints). This is what forex mode uses for
//   pairs, pricing and candles everywhere; OANDA is reserved for trading.
// - OandaMarketDataProvider is kept for compatibility/tests but is no longer
//   the default forex market-data source.
// The returned candles are always NormalizedCandle[] = {time,open,high,low,close,volume}
// with `time` in ms and the last candle live/in-progress, matching Binance so
// existing "drop the last open candle" engine code is unchanged.

const oanda = require('./oanda');
const forexData = require('./forexData');

const FAPI = 'https://fapi.binance.com';
const BINANCE_TF_MS = { '1m': 60000, '3m': 180000, '5m': 300000, '15m': 900000, '30m': 1800000, '1h': 3600000, '2h': 7200000, '4h': 14400000, '6h': 21600000, '8h': 28800000, '12h': 43200000, '1d': 86400000, '3d': 259200000, '1w': 604800000, '1M': 2592000000 };
const FETCH_TIMEOUT_MS = 10000;

function assertBinanceTimeframe(timeframe) {
    if (!BINANCE_TF_MS[timeframe]) {
        const err = new Error(`Unsupported timeframe "${timeframe}". Use one of: ${Object.keys(BINANCE_TF_MS).join(', ')}.`);
        err.status = 400;
        throw err;
    }
    return BINANCE_TF_MS[timeframe];
}

function normalizeBinanceRows(rows) {
    return (Array.isArray(rows) ? rows : []).map((r) => ({
        time: Number(r[0]), open: Number(r[1]), high: Number(r[2]), low: Number(r[3]), close: Number(r[4]), volume: Number(r[5]),
    })).filter((c) => Number.isFinite(c.time) && Number.isFinite(c.close));
}

class BinanceMarketDataProvider {
    constructor({ fetchImpl = fetch, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
        this.venue = 'binance';
        this.assetClass = 'crypto';
        this.fetchImpl = fetchImpl;
        this.timeoutMs = timeoutMs;
    }

    // Every upstream call is time-bounded. [SCAN-25]
    fetchJson(url) {
        return this.fetchImpl(url, { signal: AbortSignal.timeout(this.timeoutMs) });
    }

    async getCandles(symbol, timeframe, { limit = 500, testnet = false } = {}) {
        assertBinanceTimeframe(timeframe);
        const base = testnet ? 'https://demo-fapi.binance.com' : FAPI;
        const r = await this.fetchJson(`${base}/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(timeframe)}&limit=${Math.min(1500, Math.max(2, Number(limit) || 500))}`);
        if (!r.ok) throw new Error(`Binance candles ${symbol}/${timeframe}: HTTP ${r.status}`);
        return normalizeBinanceRows(await r.json());
    }

    async getTicker(symbol, { testnet = false } = {}) {
        const base = testnet ? 'https://demo-fapi.binance.com' : FAPI;
        const r = await this.fetchJson(`${base}/fapi/v1/ticker/24hr?symbol=${encodeURIComponent(symbol)}`);
        if (!r.ok) throw new Error(`Binance ticker ${symbol}: HTTP ${r.status}`);
        const d = await r.json();
        const price = Number(d.lastPrice);
        return { symbol, bid: null, ask: null, price, timestamp: Date.now(), priceChangePercent: Number(d.priceChangePercent) || 0, quoteVolume: Number(d.quoteVolume) || 0 };
    }

    async getCandlesRange(symbol, timeframe, fromMs, toMs, { maxBars = 20000 } = {}) {
        const tfMs = assertBinanceTimeframe(timeframe); // reject before any upstream call [SCAN-25]
        const out = [];
        const seen = new Set();
        let cursor = Number(fromMs);
        const end = Number(toMs);
        let guard = 0;
        let exhausted = false;
        while (cursor < end && out.length < maxBars && guard < 80) {
            guard += 1;
            const r = await this.fetchJson(`${FAPI}/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(timeframe)}&startTime=${cursor}&endTime=${end}&limit=1500`);
            if (!r.ok) throw new Error(`Binance historical ${symbol}/${timeframe}: HTTP ${r.status}`);
            const rows = normalizeBinanceRows(await r.json());
            if (!rows.length) { exhausted = true; break; }
            for (const c of rows) {
                if (c.time < fromMs || c.time > end || seen.has(c.time)) continue;
                seen.add(c.time); out.push(c);
                if (out.length >= maxBars) break;
            }
            const last = rows[rows.length - 1];
            if (rows.length < 1500) { exhausted = true; break; }
            cursor = last.time + tfMs;
            if (cursor >= end) exhausted = true;
        }
        out.sort((a, b) => a.time - b.time);
        // Caps are explicit, never silent. [SCAN-25]
        out.truncated = !exhausted && cursor < end;
        return out;
    }

    async getCandlesRangeMeta(symbol, timeframe, fromMs, toMs, opts = {}) {
        const candles = await this.getCandlesRange(symbol, timeframe, fromMs, toMs, opts);
        return { candles: [...candles], truncated: Boolean(candles.truncated), partial: false, failedChunks: 0 };
    }

    async getTradingSessions() { return null; }
}

class OandaMarketDataProvider {
    constructor(store) {
        this.store = store;
        this.venue = 'oanda';
        this.assetClass = 'forex';
    }

    async getCandles(symbol, timeframe, { limit = 500 } = {}) {
        return oanda.getCandles(this.store, symbol, timeframe, limit);
    }

    async getTicker(symbol) {
        return oanda.getTicker(this.store, symbol);
    }

    async getCandlesRange(symbol, timeframe, fromMs, toMs, { maxBars = 20000, price = 'M' } = {}) {
        return oanda.fetchCandlesRange(this.store, { symbol, timeframe, fromMs, toMs, maxBars, price });
    }

    async getTradingSessions() { return null; }
}

class ForexMarketDataProvider {
    constructor() {
        this.venue = 'forex';
        this.assetClass = 'forex';
        this.source = 'yahoo';
    }

    async getCandles(symbol, timeframe, { limit = 500 } = {}) {
        return forexData.getCandles(symbol, timeframe, { limit });
    }

    async getTicker(symbol) {
        return forexData.getTicker(symbol);
    }

    async getCandlesRange(symbol, timeframe, fromMs, toMs, { maxBars = 20000 } = {}) {
        return forexData.getCandlesRange(symbol, timeframe, fromMs, toMs, { maxBars });
    }

    async getCandlesRangeMeta(symbol, timeframe, fromMs, toMs, { maxBars = 20000 } = {}) {
        return forexData.getCandlesRangeMeta(symbol, timeframe, fromMs, toMs, { maxBars });
    }

    async getTradingSessions() { return null; }
}

function getMarketDataProvider({ venue = 'binance' } = {}) {
    if (venue === 'oanda' || venue === 'forex') return new ForexMarketDataProvider();
    return new BinanceMarketDataProvider();
}

module.exports = { BinanceMarketDataProvider, ForexMarketDataProvider, OandaMarketDataProvider, getMarketDataProvider, normalizeBinanceRows, assertBinanceTimeframe, BINANCE_TF_MS };
