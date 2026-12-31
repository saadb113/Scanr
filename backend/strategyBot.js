'use strict';

const https    = require('https');
const { isBinanceErrorPayload } = require('./utils/binanceResult');
const leverageGuard = require('./utils/leverageGuard');
const { normalizeSignalName } = require('./utils/signalName');
const crypto   = require('crypto');
const { Strategy, BotTrade, BybitStore, BinanceStore, ExternalSignal, CustomIndicator } = require('./models');
const { Settings, BotLog }               = require('./models');
const customEngine                       = require('./utils/customIndicators');
const smc                                = require('./utils/smc');
const notifications                      = require('./notifications');
const binanceApi                        = require('./binance');
const oanda                             = require('./oanda');
const forexData                         = require('./forexData');
const instruments                       = require('./instruments');
const forexMath                         = require('./utils/forexMath');
const { getOandaStore }                 = require('./utils/oandaStore');
const strategyGuard                     = require('./utils/strategyGuard');
const credentials                       = require('./utils/credentials');
const demoBroker                        = require('./demo_broker');
const { sendStrategyBotAlert }            = require('./discordNotifier');
const { sendStrategyBotAlert: sendTelegramStrategyBotAlert } = require('./telegramNotifier');
const {
    calcEMASeries,
    calcSMASeries,
    calcRSI,
    calcMACD,
    calcATR,
    calcBollingerBands,
    calcStochastic,
    calcVolumeRatio,
    calcADX,
    calcSupertrend,
    calcIchimoku,
    calcVWAP,
    calcSessionVWAP,
    calcStochRSI,
    calcCCI,
    calcWilliamsR,
    calcMFI,
    calcOBV,
    calcPSAR,
    fetchCandles,
} = require('./utils/indicators');

// PKT day start helper (midnight Pakistan Standard Time = UTC+5)
function getPKTDayStart() {
    const pktOffset = 5 * 3600000;
    const pktNow    = new Date(Date.now() + pktOffset);
    return new Date(Date.UTC(
        pktNow.getUTCFullYear(), pktNow.getUTCMonth(), pktNow.getUTCDate()
    ) - pktOffset);
}

// ── Local helpers (not in shared indicators) ─────────────────

function getTrend(candles) {
    // STRAT-12: EMA26 needs real warmup; <78 closed candles is neutral, not
    // a fabricated trend from a first-value seed.
    if (!Array.isArray(candles) || candles.length < 78) return 'neutral';
    const closes = candles.map(c => c.close);
    const ema12s = calcEMASeries(closes, 12);
    const ema26s = calcEMASeries(closes, 26);
    const last = closes.length - 1;
    const e12 = ema12s[last], e26 = ema26s[last];
    if (e12 == null || e26 == null) return 'neutral';
    const diff = (e12 - e26) / e26;
    if (diff > 0.002) return 'bullish';
    if (diff < -0.002) return 'bearish';
    return 'neutral';
}

// ── Candle pattern detection ──────────────────────────────────
function _cp(c) {
    const body  = Math.abs(c.close - c.open);
    const range = (c.high - c.low) || 0.0001;
    return {
        body, range,
        upper: c.high - Math.max(c.open, c.close),
        lower: Math.min(c.open, c.close) - c.low,
        bull:  c.close >= c.open,
    };
}

// Exact definitions [STRAT-11]: hammer = lower wick >= 2x body, upper <= 0.5x
// body; shooting_star mirrored; doji = body <= 10% of range; engulfing =
// strict body engulf of the prior opposite candle; morning/evening star =
// prior strong candle, small middle body (<=40% range), close past midpoint;
// pinbar = dominant wick >= 2.5x body (direction param selects the wick).
function detectCandlePattern(candles, pattern, direction = 'any') {
    if (candles.length < 3) return false;
    const c  = candles[candles.length - 1];
    const c1 = candles[candles.length - 2];
    const c2 = candles[candles.length - 3];
    const p  = _cp(c), p1 = _cp(c1), p2 = _cp(c2);
    switch (pattern) {
        case 'hammer':
            return p.lower >= p.body * 2 && p.upper <= p.body * 0.5 && p.body > 0;
        case 'shooting_star':
            return p.upper >= p.body * 2 && p.lower <= p.body * 0.5 && p.body > 0;
        case 'doji':
            return p.body <= p.range * 0.1;
        case 'bullish_engulfing':
            return p.bull && !p1.bull && c.close > c1.open && c.open < c1.close;
        case 'bearish_engulfing':
            return !p.bull && p1.bull && c.open > c1.close && c.close < c1.open;
        case 'morning_star': {
            const mid = c2.close + (c2.open - c2.close) / 2;
            return !p2.bull && p1.body <= p1.range * 0.4 && p.bull && c.close > mid;
        }
        case 'evening_star': {
            const mid = c2.open + (c2.close - c2.open) / 2;
            return p2.bull && p1.body <= p1.range * 0.4 && !p.bull && c.close < mid;
        }
        case 'pinbar':
            if (!(p.body > 0)) return false;
            if (direction === 'bullish') return p.lower >= p.body * 2.5 && p.lower > p.upper;
            if (direction === 'bearish') return p.upper >= p.body * 2.5 && p.upper > p.lower;
            return Math.max(p.upper, p.lower) >= p.body * 2.5;
        // legacy aliases
        case 'engulfing': return detectCandlePattern(candles, 'bullish_engulfing') || detectCandlePattern(candles, 'bearish_engulfing');
        case 'pin_bar':   return detectCandlePattern(candles, 'pinbar');
        default:          return false;
    }
}

// ── Support / Resistance ──────────────────────────────────────
// STRAT-02: prior structure only — the evaluated (last closed) candle is
// excluded, so making a new 50-bar extreme cannot trigger NEAR_* by itself.
function calcSupportLevel(candles) {
    const prior = (candles || []).slice(-51, -1);
    return prior.length ? Math.min(...prior.map(c => c.low)) : null;
}
function calcResistanceLevel(candles) {
    const prior = (candles || []).slice(-51, -1);
    return prior.length ? Math.max(...prior.map(c => c.high)) : null;
}

// ── Swing highs / lows ────────────────────────────────────────
function getSwingHighs(candles, lookback = 20) {
    const w = candles.slice(-lookback);
    const highs = [];
    for (let i = 2; i < w.length - 2; i++) {
        if (w[i].high > w[i-1].high && w[i].high > w[i-2].high &&
            w[i].high > w[i+1].high && w[i].high > w[i+2].high) highs.push(w[i].high);
    }
    return highs;
}

function getSwingHighsWithIndex(candles, lookback = 60) {
    const w = candles.slice(-lookback);
    const offset = candles.length - w.length;
    const out = [];
    for (let i = 2; i < w.length - 2; i++) {
        if (w[i].high > w[i-1].high && w[i].high > w[i-2].high &&
            w[i].high > w[i+1].high && w[i].high > w[i+2].high) out.push({ index: offset + i, value: w[i].high });
    }
    return out;
}
function getSwingLowsWithIndex(candles, lookback = 60) {
    const w = candles.slice(-lookback);
    const offset = candles.length - w.length;
    const out = [];
    for (let i = 2; i < w.length - 2; i++) {
        if (w[i].low < w[i-1].low && w[i].low < w[i-2].low &&
            w[i].low < w[i+1].low && w[i].low < w[i+2].low) out.push({ index: offset + i, value: w[i].low });
    }
    return out;
}

function getSwingLows(candles, lookback = 20) {
    const w = candles.slice(-lookback);
    const lows = [];
    for (let i = 2; i < w.length - 2; i++) {
        if (w[i].low < w[i-1].low && w[i].low < w[i-2].low &&
            w[i].low < w[i+1].low && w[i].low < w[i+2].low) lows.push(w[i].low);
    }
    return lows;
}

// ── Execution-market data ────────────────────────────────────
// Signals must come from the same venue/environment that receives the orders.
// Binance Demo and live Binance can have different prints, so using live
// klines while executing on Demo makes entries/TP/SL look wrong on the chart.
const BYBIT_INTERVALS = {
    '1m': '1', '3m': '3', '5m': '5', '15m': '15', '30m': '30',
    '1h': '60', '2h': '120', '4h': '240', '1d': 'D', '1w': 'W',
};

function marketFromStore(store) {
    if (!store) return { exchange: 'binance', testnet: false };
    // Scanr demo account: simulate fills locally but read live public candles
    // and prices from the same venue as the strategy's market.
    if (store.demo) {
        return {
            demo: true,
            exchange: store.assetClass === 'forex' ? 'oanda' : 'binance',
            venue: store.assetClass === 'forex' ? 'oanda' : 'binance',
            assetClass: store.assetClass === 'forex' ? 'forex' : 'crypto',
            practice: false,
            testnet: false,
            currency: 'USD',
        };
    }
    if (store.venue === 'oanda' || store.exchange === 'oanda') {
        return {
            exchange: 'oanda',
            venue: 'oanda',
            practice: false,
            testnet: false,
            accountId: store.accountId,
            apiToken: store.apiToken,
            currency: store.currency || 'USD',
        };
    }
    if (store.exchange === 'binance') {
        return { exchange: 'binance', testnet: false };
    }
    return {
        exchange: 'bybit',
        testnet: store.testnet === true || store.env === 'testnet',
    };
}

function marketForStrategy(strategy, store) {
    if (store) return marketFromStore(store);
    if (strategy?.venue === 'oanda' || strategy?.assetClass === 'forex' || strategy?.exchange === 'oanda') {
        return { exchange: 'oanda', venue: 'oanda', practice: false, testnet: false, accountId: '', apiToken: '', currency: 'USD' };
    }
    return {
        exchange: strategy?.exchange === 'bybit' ? 'bybit' : 'binance',
        testnet: false,
    };
}

function marketKey(market) {
    if (market?.demo) return `demo:${market.assetClass || market.exchange || 'crypto'}`;
    if (market?.exchange === 'oanda') return 'oanda:live';
    return `${market?.exchange || 'binance'}:${market?.testnet ? 'demo' : 'live'}`;
}

async function fetchOandaMarketCandles(market, symbol, interval, limit) {
    // Market data is free (Yahoo Finance); no OANDA token is needed to scan,
    // chart or backtest. OANDA is only contacted when an order is placed.
    return forexData.getCandles(symbol, interval, { limit: Math.min(5000, Math.max(2, Number(limit) || 500)) });
}

async function fetchBinanceCandles(market, symbol, interval, limit) {
    const base = 'https://fapi.binance.com';
    const response = await fetch(`${base}/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`);
    if (!response.ok) throw new Error(`Candles ${symbol}/${interval}: HTTP ${response.status}`);
    return (await response.json()).map((candle) => ({
        time: Number(candle[0]),
        open: Number(candle[1]),
        high: Number(candle[2]),
        low: Number(candle[3]),
        close: Number(candle[4]),
        volume: Number(candle[5]),
    }));
}

async function fetchBybitCandles(market, symbol, interval, limit) {
    const base = market.testnet ? 'https://api-demo.bybit.com' : 'https://api.bybit.com';
    const bybitInterval = BYBIT_INTERVALS[String(interval || '').toLowerCase()];
    if (!bybitInterval) throw new Error(`Unsupported Bybit interval "${interval}" — refusing to substitute another timeframe.`);
    const capped = Math.min(1000, Math.max(2, Number(limit) || 100));
    const response = await fetch(
        `${base}/v5/market/kline?category=linear&symbol=${symbol}&interval=${bybitInterval}&limit=${capped}`,
    );
    if (!response.ok) throw new Error(`Candles ${symbol}/${interval}: HTTP ${response.status}`);
    const data = await response.json();
    if (data?.retCode !== 0) throw new Error(data?.retMsg || `Candles ${symbol}/${interval} failed`);
    return (data.result?.list || []).slice().reverse().map((candle) => ({
        time: Number(candle[0]),
        open: Number(candle[1]),
        high: Number(candle[2]),
        low: Number(candle[3]),
        close: Number(candle[4]),
        volume: Number(candle[5]),
    }));
}

// Short shared cache + in-flight dedupe for live bot candles. Many bots scan
// the same coins on the same interval; a few seconds of reuse avoids fetching
// identical klines once per user without changing closed-candle signals.
const _candleCache = new Map();
const _candlePending = new Map();
const BOT_CANDLE_CACHE_MS = Math.max(0, Number(process.env.BOT_CANDLE_CACHE_MS ?? 5000) || 0);

async function fetchCandlesForMarket(market, symbol, interval, limit) {
    const fetcher = market?.exchange === 'oanda' || market?.venue === 'oanda'
        ? () => fetchOandaMarketCandles(market, symbol, interval, limit)
        : (market?.exchange === 'bybit' ? fetchBybitCandles : fetchBinanceCandles);
    if (!BOT_CANDLE_CACHE_MS) return fetcher(market, symbol, interval, limit);
    const key = `${marketKey(market)}:${symbol}:${interval}:${limit}`;
    const hit = _candleCache.get(key);
    if (hit && Date.now() - hit.at < BOT_CANDLE_CACHE_MS) return hit.candles;
    if (_candlePending.has(key)) return _candlePending.get(key);
    const pending = (async () => {
        const candles = await fetcher(market, symbol, interval, limit);
        _candleCache.set(key, { at: Date.now(), candles });
        if (_candleCache.size > 300) {
            const oldest = _candleCache.keys().next().value;
            _candleCache.delete(oldest);
        }
        return candles;
    })();
    _candlePending.set(key, pending);
    try { return await pending; } finally { _candlePending.delete(key); }
}

// ── Multi-timeframe trend cache ───────────────────────────────
const _mtfCache = new Map(); // key: `${market}:${symbol}:${tf}` → { trend, cachedAt, candleTime }
const TF_MS = { '15m': 900000, '30m': 1800000, '1h': 3600000, '2h': 7200000, '4h': 14400000, '1d': 86400000, '1w': 604800000 };

// STRAT-17: UI timeframes (1D/1W) are not Binance intervals (1d/1w).
// Normalize per venue in one place; forexData accepts the same lowercase set.
function normalizeTimeframe(tf) {
    const t = String(tf || '').trim();
    if (t === '1D') return '1d';
    if (t === '1W') return '1w';
    return t.toLowerCase();
}

// VERIFY-C2: the ONE TREND_MTF / TREND_ALIGN definition, shared by the live
// bot, the backtester (buildTrendSeries) and Pine export: last closed price
// vs EMA50 (first-value seeded over at most the last 200 closed bars, exactly
// what getMtfTrend fetches), ±0.2% neutral band, neutral until 100 closes.
// TREND_1H/TREND_4H keep their separate EMA12/26 definition (getTrend).
function mtfTrendFromCloses(closes) {
    const list = Array.isArray(closes) ? closes.slice(-200) : [];
    if (list.length < 100) return 'neutral';
    const ema50 = calcEMASeries(list, 50);
    const last = list[list.length - 1];
    const e50 = ema50[ema50.length - 1];
    if (e50 == null || e50 === 0 || !Number.isFinite(last)) return 'neutral';
    const diff = (last - e50) / e50;
    if (diff > 0.002) return 'bullish';
    if (diff < -0.002) return 'bearish';
    return 'neutral';
}

async function getMtfTrend(symbol, tf, candlesFetcher = fetchCandles, cachePrefix = '') {
    const interval = normalizeTimeframe(tf);
    const key    = `${cachePrefix}:${symbol}:${interval}`;
    const cached = _mtfCache.get(key);
    const tfMs   = TF_MS[interval] || 3600000;
    // STRAT-12: cache expires at the next candle boundary, not a full
    // timeframe after the fetch, so a fresh closed candle is picked up.
    const now = Date.now();
    const nextBoundary = Math.floor(now / tfMs) * tfMs + tfMs;
    if (cached && now < Math.min(cached.cachedAt + tfMs, nextBoundary)) return cached.trend;
    try {
        // Always slice the last open candle. 200 bars: EMA50 warmup [STRAT-12].
        const candles = (await candlesFetcher(symbol, interval, 201)).slice(0, -1);
        const trend = mtfTrendFromCloses(candles.map(c => c.close));
        _mtfCache.set(key, { trend, cachedAt: now, candleTime: candles.length ? candles[candles.length - 1].time : null });
        return trend;
    } catch (e) {
        console.warn(`[strategyBot] MTF trend fetch failed ${symbol}/${interval}: ${e.message}`);
        return 'neutral';
    }
}

// ── Bybit API (server-side) ──────────────────────────────────
// Bybit rejects requests when the local clock drifts outside recvWindow. Sync
// against the public server time once every five minutes and sign with the
// corrected timestamp instead of the machine's raw clock.
let bybitClockOffsetMs = 0;
let bybitClockSyncedAt = 0;
let bybitClockSyncing = null;

async function syncBybitClock() {
    if (Date.now() - bybitClockSyncedAt < 5 * 60 * 1000) return bybitClockOffsetMs;
    if (bybitClockSyncing) return bybitClockSyncing;
    bybitClockSyncing = (async () => {
        let timer = null;
        try {
            const controller = new AbortController();
            timer = setTimeout(() => controller.abort(), 5000);
            const response = await fetch('https://api.bybit.com/v5/market/time', { signal: controller.signal });
            const data = await response.json();
            const serverMs = Number(data?.time)
                || (Number(data?.result?.timeNano) / 1e6);
            if (Number.isFinite(serverMs) && serverMs > 0) {
                bybitClockOffsetMs = serverMs - Date.now();
            }
        } catch (_) {
            /* keep the previous offset */
        } finally {
            if (timer) clearTimeout(timer);
            bybitClockSyncedAt = Date.now();
            bybitClockSyncing = null;
        }
        return bybitClockOffsetMs;
    })();
    return bybitClockSyncing;
}

function isTransientNetworkError(message) {
    return /fetch failed|ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT|ECONNREFUSED|getaddrinfo|socket hang up|network/i
        .test(String(message || ''));
}

async function bybitRequest(apiKey, apiSecret, env, method, endpoint, params = {}) {
    await syncBybitClock();
    return new Promise((resolve, reject) => {
        const hostname = env === 'mainnet' ? 'api.bybit.com' : 'api-demo.bybit.com';
        const ts         = String(Date.now() + bybitClockOffsetMs);
        const recvWindow = '15000';
        let path, bodyStr = '';

        if (method === 'GET') {
            const qs = new URLSearchParams(params).toString();
            const signStr = ts + apiKey + recvWindow + qs;
            const sign = crypto.createHmac('sha256', apiSecret).update(signStr).digest('hex');
            path = `${endpoint}${qs ? '?' + qs : ''}`;
            const options = {
                hostname, port: 443, path, method,
                headers: {
                    'X-BAPI-API-KEY': apiKey, 'X-BAPI-SIGN': sign,
                    'X-BAPI-TIMESTAMP': ts, 'X-BAPI-RECV-WINDOW': recvWindow,
                },
            };
            const req = https.request(options, res => {
                let data = '';
                res.on('data', d => data += d);
                res.on('end', () => {
                    if (data.trimStart().startsWith('<')) return reject(new Error(`Bybit returned HTML (HTTP ${res.statusCode}) — possible rate limit or block`));
                    try { resolve(JSON.parse(data)); } catch (e) { reject(new Error(`Bybit parse error: ${data.slice(0, 80)}`)); }
                });
            });
            req.on('error', reject);
            req.end();
        } else {
            bodyStr = JSON.stringify(params);
            const signStr = ts + apiKey + recvWindow + bodyStr;
            const sign = crypto.createHmac('sha256', apiSecret).update(signStr).digest('hex');
            path = endpoint;
            const options = {
                hostname, port: 443, path, method,
                headers: {
                    'Content-Type': 'application/json',
                    'X-BAPI-API-KEY': apiKey, 'X-BAPI-SIGN': sign,
                    'X-BAPI-SIGN-TYPE': '2', 'X-BAPI-TIMESTAMP': ts,
                    'X-BAPI-RECV-WINDOW': recvWindow,
                },
            };
            const req = https.request(options, res => {
                let data = '';
                res.on('data', d => data += d);
                res.on('end', () => {
                    if (data.trimStart().startsWith('<')) return reject(new Error(`Bybit returned HTML (HTTP ${res.statusCode}) — possible rate limit or block`));
                    try { resolve(JSON.parse(data)); } catch (e) { reject(new Error(`Bybit parse error: ${data.slice(0, 80)}`)); }
                });
            });
            req.on('error', reject);
            req.write(bodyStr);
            req.end();
        }
    });
}

function fetchBybitKlines(symbol, interval, limit = 100) {
    return new Promise((resolve, reject) => {
        const params = new URLSearchParams({ category: 'linear', symbol, interval, limit: String(limit) });
        const options = {
            hostname: 'api.bybit.com', port: 443,
            path: `/v5/market/kline?${params}`, method: 'GET',
        };
        const req = https.request(options, res => {
            let data = '';
            res.on('data', d => data += d);
            res.on('end', () => {
                if (data.trimStart().startsWith('<')) return reject(new Error(`Bybit kline returned HTML (HTTP ${res.statusCode}) — possible rate limit or block`));
                try {
                    const j = JSON.parse(data);
                    const candles = (j.result?.list || []).reverse().map(c => ({
                        time: +c[0], open: +c[1], high: +c[2], low: +c[3], close: +c[4], volume: +c[5],
                    }));
                    resolve(candles);
                } catch (e) { reject(new Error(`Bybit kline parse error: ${data.slice(0, 80)}`)); }
            });
        });
        req.on('error', reject);
        req.end();
    });
}

// ── Condition Evaluator ──────────────────────────────────────
// Supports normal windows (08-18) and overnight windows (22-06).
function isWithinTradingHours(hour, start, end) {
    return start <= end ? (hour >= start && hour <= end) : (hour >= start || hour <= end);
}

// STRAT-13: minute precision, end-exclusive [start, end), overnight windows,
// start == end means the full 24 hours.
function isWithinTradingMinutes(minutes, startMinutes, endMinutes) {
    const t = ((minutes % 1440) + 1440) % 1440;
    const start = ((startMinutes % 1440) + 1440) % 1440;
    const end = ((endMinutes % 1440) + 1440) % 1440;
    if (start === end) return true;
    return start < end ? (t >= start && t < end) : (t >= start || t < end);
}

// VERIFY-C7: legacy strategy-level tradingHoursFrom/To ("8", "08:30", PKT,
// end-exclusive — identical to backtest and the TRADING_HOURS block). The
// live bot previously ignored these fields while backtests enforced them.
function parseTradingMinutes(value) {
    const m = String(value ?? '').trim().match(/^(\d{1,2})(?::(\d{2}))?$/);
    if (!m) return null;
    const mins = Number(m[1]) * 60 + Number(m[2] || 0);
    return mins >= 0 && mins < 1440 ? mins : null;
}

function legacyTradingHoursAllows(strategy, nowMs = Date.now()) {
    const from = parseTradingMinutes(strategy?.tradingHoursFrom);
    const to = parseTradingMinutes(strategy?.tradingHoursTo);
    if (from == null || to == null) return true;
    const pkt = new Date(nowMs + 5 * 3600000);
    return isWithinTradingMinutes(pkt.getUTCHours() * 60 + pkt.getUTCMinutes(), from, to);
}

function zonedWeekday(ms, timezone) {
    const tz = timezone || DEFAULT_TRADING_TIMEZONE;
    try {
        const name = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' }).format(new Date(ms));
        return { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[name];
    } catch (_) {
        return new Date(ms + 5 * 3600000).getUTCDay();
    }
}

const DEFAULT_TRADING_TIMEZONE = 'Asia/Karachi';

// Resolve the wall-clock hour/minute for a timestamp in an IANA timezone.
// Falls back to PKT for old blocks that predate the timezone field.
function zonedHourMinute(ms, timezone) {
    const tz = timezone || DEFAULT_TRADING_TIMEZONE;
    try {
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone: tz,
            hour: '2-digit',
            minute: '2-digit',
            hourCycle: 'h23',
        }).formatToParts(new Date(ms));
        const hour = Number(parts.find((part) => part.type === 'hour')?.value);
        const minute = Number(parts.find((part) => part.type === 'minute')?.value);
        if (Number.isFinite(hour) && Number.isFinite(minute)) {
            return { hour: hour % 24, minute, timezone: tz };
        }
    } catch (_) { /* invalid timezone — fall back to PKT */ }
    const fallback = new Date(ms + 5 * 3600000);
    return {
        hour: fallback.getUTCHours(),
        minute: fallback.getUTCMinutes(),
        timezone: DEFAULT_TRADING_TIMEZONE,
    };
}

function compareValue(val, op, threshold) {
    if (val == null) return false;
    switch (op) {
        case '<':  return val < threshold;
        case '>':  return val > threshold;
        case '<=': return val <= threshold;
        case '>=': return val >= threshold;
        // Tolerant equality: relative 0.5% tolerance, but never below an absolute
        // floor so comparing against 0 (e.g. MACD histogram ≈ 0) stays meaningful.
        // 1e-6 absolute floor also covers values like 0.0000001 being treated as zero.
        case '=':  return Math.abs(val - threshold) < Math.max(1e-6, Math.abs(threshold) * 0.005);
        default:   return false;
    }
}

// ── External (TradingView) signal matching ───────────────────
// Signals are stored by the webhook and evaluated synchronously here. A
// strategy only consumes a signal after it actually acts on it, so a signal
// cannot be lost by a filter/condition that fails later in the same scan.
function findExternalSignal(block, ind, now = Date.now()) {
    const signals = Array.isArray(ind.externalSignals) ? ind.externalSignals : [];
    if (!signals.length) return null;

    const p = block.params || {};
    // BOT-37: same normalization as the webhook that stored the alert.
    const wantedName = p.signal ? normalizeSignalName(p.signal) : '';
    let wantedDir = String(p.direction || 'any').trim().toLowerCase();
    if (wantedDir === 'long') wantedDir = 'buy';
    if (wantedDir === 'short') wantedDir = 'sell';

    // BOT-37: clamp maxAge server-side to the UI maximum (10 minutes) — a
    // crafted strategy payload cannot resurrect stale alerts.
    const rawMaxAge = Number(p.maxAge);
    const maxAge = Number.isFinite(rawMaxAge) && rawMaxAge > 0 ? Math.min(10, Math.max(1, rawMaxAge)) : 10;
    const cutoff = now - maxAge * 60000;

    return signals.find((signal) => {
        if (!signal || signal.consumedAt) return false;
        // BOT-37: freshness must be provable — no received/expiry timestamp,
        // no match (fail closed instead of bypassing the age cutoff).
        const received = signal.receivedAt || signal.createdAt;
        const receivedMs = received ? new Date(received).getTime() : NaN;
        if (!Number.isFinite(receivedMs) || receivedMs < cutoff) return false;
        const expiresMs = signal.expiresAt ? new Date(signal.expiresAt).getTime() : NaN;
        if (!Number.isFinite(expiresMs) || expiresMs <= now) return false;
        const name = normalizeSignalName(signal.signal || 'default');
        if (wantedName && name !== wantedName) return false;
        if (wantedDir !== 'any' && String(signal.action || '').toLowerCase() !== wantedDir) return false;
        return true;
    }) || null;
}

// BOT-37: a signal's action must match the branch intent — a "close" alert
// can never open a position, and a buy/sell alert cannot satisfy an exit.
function signalActionMatchesBranch(action, branch) {
    const a = String(action || '').trim().toLowerCase();
    if (branch === 'entry') return a === 'buy' || a === 'sell';
    if (branch === 'exit') return a === 'close';
    return false;
}

async function consumeExternalSignal(signal, strategyId) {
    if (!signal?._id) return;
    const consumedAt = new Date();
    await ExternalSignal.updateOne(
        { _id: signal._id, consumedAt: null },
        { $set: { consumedAt, consumedBy: String(strategyId || '') } }
    ).catch(() => {});
    signal.consumedAt = consumedAt;
}

// ── Human-readable block summary ─────────────────────────────
function blockSummary(block) {
    const p = block.params || {};
    if (customEngine.isCustomBlockType(block?.type)) {
        return `Custom Indicator ${p.condition || '>'} ${p.value ?? 0}`;
    }
    switch (block.type) {
        case 'RSI':           return `RSI(${p.period || 14}) ${p.condition || '<'} ${p.value ?? 30}`;
        case 'RSI_CROSS':     return `RSI cross ${p.direction === 'cross_above' ? 'above' : 'below'} ${p.level ?? 50}`;
        case 'MACD_CROSS':    return `MACD(${p.fastPeriod ?? 12},${p.slowPeriod ?? 26},${p.signalPeriod ?? 9}) Cross ${p.direction || 'bullish'}`;
        case 'MACD_HIST':     return `MACD Hist ${(p.condition || 'above') === 'above' ? '> 0' : '< 0'}`;
        case 'EMA_CROSS':
        case 'MA_CROSS':      return `${p.maType || 'EMA'}(${p.fastPeriod ?? 12}) ${p.direction === 'above' ? 'above' : 'below'} ${p.maType || 'EMA'}(${p.slowPeriod ?? 26})`;
        case 'PRICE_EMA':
        case 'PRICE_MA':      return `Price ${p.direction === 'below' ? 'below' : 'above'} ${p.maType || 'EMA'}(${p.period ?? 200})`;
        case 'ATR_FILTER':    return `ATR(${p.period || 14}) ${p.condition || '>'} ${p.value ?? 0}`;
        case 'VOLUME':        return `Volume(${p.period || 20}) ${p.condition || '>'} ${p.multiplier ?? 1}×avg`;
        case 'BB':            return `Price ${(p.condition || 'below_lower').replace(/_/g, ' ')} BB(${p.period ?? 20})`;
        case 'DONCHIAN':      return p.condition === 'breakout_low'
            ? `Donchian ${p.period ?? 55}-bar low break`
            : `Donchian ${p.period ?? 55}-bar high break`;
        case 'STOCHASTIC':    return `Stoch(${p.kPeriod ?? 14},${p.dPeriod ?? 3}) ${(p.condition || 'k_below').replace(/_/g, ' ')} ${p.value ?? 20}`;
        case 'ADX':           return `ADX(${p.period ?? 14}) ${p.condition || '>'} ${p.value ?? 25}`;
        case 'DMI':           return `${p.direction === 'bearish' ? '−DI > +DI' : '+DI > −DI'} (${p.period ?? 14})`;
        case 'SUPERTREND':    return `Supertrend(${p.period ?? 10}, ${p.multiplier ?? 3}) ${(p.condition || 'bullish').replace(/_/g, ' ')}`;
        case 'ICHIMOKU':      return `Ichimoku ${(p.condition || 'above_cloud').replace(/_/g, ' ')}`;
        case 'VWAP':          return `Price ${(p.condition || 'above').replace(/_/g, ' ')} VWAP(${p.period ?? 20})`;
        case 'STOCH_RSI':     return `Stoch RSI ${(p.condition || 'k_below').replace(/_/g, ' ')} ${p.value ?? 20}`;
        case 'CCI':           return `CCI(${p.period ?? 20}) ${p.condition || 'above'} ${p.value ?? 100}`;
        case 'WILLIAMS_R':    return `Williams %R(${p.period ?? 14}) ${p.condition || 'below'} ${p.value ?? -80}`;
        case 'MFI':           return `MFI(${p.period ?? 14}) ${p.condition || 'above'} ${p.value ?? 80}`;
        case 'OBV':           return `OBV ${(p.condition || 'above_ema').replace(/_/g, ' ')}${p.condition?.includes('ema') ? ` EMA(${p.emaPeriod ?? 20})` : ''}`;
        case 'PSAR':          return `Parabolic SAR ${(p.condition || 'bullish').replace(/_/g, ' ')}`;
        case 'CANDLE_PATTERN':return `Candle Pattern: ${p.pattern || 'any'}`;
        case 'NEAR_SUPPORT':  return `Price near Support (tol: ${p.pct ?? p.tolerance ?? 1.5}%)`;
        case 'NEAR_RESISTANCE':return `Price near Resistance (tol: ${p.pct ?? p.tolerance ?? 1.5}%)`;
        case 'HIGHER_HIGH':   return `Higher High formed`;
        case 'LOWER_LOW':     return `Lower Low formed`;
        case 'TREND_MTF':     return `Trend(${p.timeframe || '4h'}): ${p.direction || 'bullish'}`;
        case 'TREND_ALIGN':   return `Trend Alignment: ${p.tfA || '1h'} + ${p.tfB || '4h'}`;
        case 'TRADING_HOURS': return `Trading Hours: ${p.startHour ?? 8}:${String(p.startMinute ?? 0).padStart(2, '0')}-${p.endHour ?? 18}:${String(p.endMinute ?? 0).padStart(2, '0')} ${p.timezone || DEFAULT_TRADING_TIMEZONE}`;
        case 'DAY_OF_WEEK':   return `Day of Week: ${Array.isArray(p.days) ? p.days.join('/') : (p.days || 'Mon-Fri')}`;
        case 'TRADINGVIEW_SIGNAL': {
            const name = p.signal ? `"${p.signal}" ` : '';
            const dir = String(p.direction || 'any').toUpperCase();
            return `TradingView ${name}${dir} signal${p.maxAge ? ` (≤${p.maxAge}m old)` : ''}`;
        }
        case 'ENTER_POSITION': {
            const dir = p.direction === 'short' ? 'SHORT' : 'LONG';
            const size = p.sizeType === 'fixed_usdt'
                ? `${p.sizeValue ?? 2} USDT`
                : p.sizeType === 'risk_pct' ? `Risk ${p.sizeValue ?? 1}%` : `${p.sizeValue ?? 2}%`;
            const lev = Number(p.leverage) > 1 ? ` · ${p.leverage}×` : '';
            const atrStop = p.stopMode === 'atr';
            const pctStop = p.stopMode === 'percent' || (p.sizeType === 'risk_pct' && !atrStop);
            const sl = atrStop
                ? `SL ${Number(p.atrMult) || 2}×ATR(${Number(p.atrPeriod) || 20})`
                : pctStop ? `SL ${Number(p.slPct) || 1}%`
                : (Number(p.slPnl) > 0 ? `SL $${p.slPnl}` : 'SL none');
            const tpMode = p.tpMode || 'pnl';
            const tp = tpMode === 'rr'
                ? `TP ${Number(p.tpRr) || 2}R`
                : tpMode === 'atr'
                    ? `TP ${Number(p.tpAtrMult) || 2}×ATR`
                    : (Number(p.tpPnl) > 0 ? `TP $${p.tpPnl}` : 'TP none');
            const timeExit = Number(p.timeExitBars) > 0 ? ` · exit after ${p.timeExitBars} bars` : '';
            return `→ ENTER ${dir} · ${size}${lev} · ${sl} / ${tp}${timeExit}`;
        }
        case 'ENTER_LONG':    return `→ ENTER LONG`;
        case 'ENTER_SHORT':   return `→ ENTER SHORT`;
        case 'EXIT_POSITION': return `→ EXIT POSITION`;
        case 'POSITION_SIZE': return `Position Size: ${p.value ?? 1}${p.type === 'fixed_usdt' ? ' USDT' : '% capital'}`;
        case 'STOP_LOSS':     return p.type === 'signal' ? 'SL: from TradingView alert'
            : p.type === 'rr' ? `SL: ${p.value ?? 1}× RR` : `SL: ${p.value ?? 1} pts`;
        case 'TAKE_PROFIT':   return p.type === 'signal' ? 'TP: from TradingView alert'
            : p.type === 'rr' ? `TP: ${p.value ?? 2}× RR` : `TP: ${p.value ?? 2} pts`;
        case 'ALERT_ONLY':    return `Alert Only`;
        case 'SMC_FVG_PRICE': return `Price in ${p.direction === 'bearish' ? 'bearish' : 'bullish'} FVG zone`;
        case 'SMC_FVG_MITIGATED': return `${p.direction === 'bearish' ? 'Bearish' : 'Bullish'} FVG mitigated`;
        case 'SMC_FVG_COUNT': {
            const dir = p.direction === 'both' ? '' : `${p.direction === 'bearish' ? 'bearish ' : 'bullish '}`;
            return `${p.condition || '>='} ${p.count ?? 1} active ${dir}FVG zone(s)`;
        }
        case 'SMC_PRICE_IN_OB': return `Price in ${p.direction === 'bearish' ? 'bearish' : 'bullish'} Order Block`;
        case 'SMC_OB_MITIGATED': return `${p.direction === 'bearish' ? 'Bearish' : 'Bullish'} Order Block mitigated`;
        case 'SMC_OB_CONFIRMED': return `${p.direction === 'bearish' ? 'Bearish' : 'Bullish'} Order Block confirmed`;
        case 'SMC_BOS': return `BOS ${p.direction === 'bearish' ? 'bearish' : 'bullish'} (swing strength ${p.strength ?? 2})`;
        case 'SMC_CHOCH': return `CHoCH ${p.direction === 'bearish' ? 'bearish' : 'bullish'} (swing strength ${p.strength ?? 2})`;
        case 'SMC_STRUCTURE_BIAS': return `Structure bias is ${p.bias || 'bullish'}`;
        case 'SMC_LIQUIDITY_SWEEP': return `Liquidity sweep ${p.direction === 'bearish' ? 'bearish' : p.direction === 'bullish' ? 'bullish' : 'either side'}`;
        case 'SMC_PREMIUM_DISCOUNT': return `Price in ${p.zone || 'premium'} zone`;
        default:              return block.type;
    }
}

// When a strategy contains two blocks of the same indicator with different
// periods, calcIndicators only precomputes the last period. These helpers let
// evaluateBlock compute the other variant on demand from the same candles.
function candlesForCalc(ind) {
    return Array.isArray(ind.candles5m) && ind.candles5m.length > 1 ? ind.candles5m : null;
}
function usesPrecomputed(ind, params) {
    if (!ind.indicatorParams) return true;
    return Object.entries(params).every(([key, value]) => ind.indicatorParams[key] === value);
}

function customIndicatorIdsFromBlocks(blocks) {
    const ids = new Set();
    const visit = (arr) => (arr || []).forEach((block) => {
        if (block && customEngine.isCustomBlockType(block.type)) {
            const id = customEngine.customIdFromBlock(block);
            if (id) ids.add(id);
        }
    });
    visit(blocks);
    return [...ids];
}

async function loadCustomIndicatorDefs(userId, ids) {
    const valid = (ids || []).filter((id) => /^[a-f0-9]{24}$/i.test(id));
    if (!valid.length) return new Map();
    try {
        const docs = await CustomIndicator.find({ userId, _id: { $in: valid } }).lean();
        return new Map(docs.map((doc) => [String(doc._id), doc]));
    } catch (_) {
        return new Map();
    }
}

function attachCustomToByTimeframe(byTimeframe, defsById) {
    if (!byTimeframe || !defsById || !defsById.size) return;
    const defs = [...defsById.values()];
    for (const snapshot of Object.values(byTimeframe)) {
        customEngine.attachCustomIndicators(snapshot, defs, {
            timeoutMs: customEngine.LIMITS.COMPUTE_TIMEOUT_MS,
            candles: snapshot.candles5m,
        });
    }
}

function evaluateCustomIndicatorBlock(block, ind) {
    const id = customEngine.customIdFromBlock(block);
    const entry = ind.customIndicators ? ind.customIndicators[id] : null;
    const p = block.params || {};
    const op = p.condition || '>';
    const thr = Number(p.value ?? 0);
    const series = entry?.values;
    const value = Array.isArray(series) && series.length ? series[series.length - 1] : null;
    const prev = Array.isArray(series) && series.length > 1 ? series[series.length - 2] : null;
    let result = false;
    if (entry?.error) {
        ind._logMsgs?.push(`Custom indicator ${entry.label || id}: ${entry.error} ✗`);
        return false;
    }
    if (!entry) {
        // STRAT-15: deleted/renamed indicator is visible, never silent.
        ind._logMsgs?.push(`Custom indicator ${id} is missing (deleted?) — condition cannot fire ✗`);
        return false;
    }
    if (entry.meta?.style === 'zone' && (!entry.meta.projection || entry.meta.projection === 'none')) {
        ind._logMsgs?.push(`Custom indicator ${entry.label || id} has a zone output with no strategy projection and cannot drive a numeric condition ✗`);
        return false;
    }
    if (value != null && Number.isFinite(value)) {
        const tol = Math.max(1e-9, Math.abs(thr) * 0.005);
        switch (op) {
            case '>': result = value > thr; break;
            case '<': result = value < thr; break;
            case '>=': result = value >= thr; break;
            case '<=': result = value <= thr; break;
            case '=': result = Math.abs(value - thr) <= tol; break;
            // IND-15: unified cross semantics — prev ≤ thr < now (mirrored),
            // so boolean 0→1 fires cross_above 0 exactly once.
            case 'cross_above': result = prev != null && Number.isFinite(prev) && prev <= thr && value > thr; break;
            case 'cross_below': result = prev != null && Number.isFinite(prev) && prev >= thr && value < thr; break;
            case 'rising': result = prev != null && Number.isFinite(prev) && value > prev; break;
            case 'falling': result = prev != null && Number.isFinite(prev) && value < prev; break;
            default: result = false;
        }
    }
    const bandNote = entry.meta?.style === 'band' ? ` (band ${entry.meta.bandRead || 'upper'})` : entry.meta?.style === 'zone' ? ` (zone ${entry.meta.projection})` : '';
    ind._logMsgs?.push(`${entry?.label || 'Custom indicator'}${bandNote} ${value != null ? Number(value).toFixed(4) : 'n/a'} ${op} ${thr} ${result ? '✓' : '✗'}`);
    return result;
}

function evaluateSmcBlock(block, ind) {
    const candles = candlesForCalc(ind);
    if (!candles || candles.length < 3) {
        ind._logMsgs?.push(`${blockSummary(block)} n/a (not enough candles) ✗`);
        return false;
    }
    const r = smc.evaluateStrategyBlock(block, candles);
    ind._logMsgs?.push(`${blockSummary(block)}: ${r.detail} ${r.result ? '✓' : '✗'}`);
    return Boolean(r.result);
}

function evaluateBlockInternal(block, ind) {
    if (customEngine.isCustomBlockType(block?.type)) {
        return evaluateCustomIndicatorBlock(block, ind);
    }
    if (typeof block?.type === 'string' && block.type.startsWith('SMC_')) {
        return evaluateSmcBlock(block, ind);
    }
    switch (block.type) {
        case 'RSI': {
            const op  = block.params.condition || '<';
            const thr = +(block.params.value ?? 30);
            const period = +(block.params.period ?? 14);
            const candles = candlesForCalc(ind);
            const historyValue = ind.rsiByPeriod?.[period]?.value;
            const precomputed = usesPrecomputed(ind, { rsiPeriod: period }) || !candles;
            const value = historyValue != null
                ? historyValue
                : (precomputed ? ind.rsi : calcRSI(candles.map((c) => c.close), period));
            const result = compareValue(value, op, thr);
            ind._logMsgs?.push(`RSI(${period}) ${value?.toFixed(1)} ${op} ${thr} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'RSI_CROSS': {
            const lvl = +(block.params.level ?? 50);
            const dir = block.params.direction || 'cross_above';
            const period = +(block.params.period ?? 14);
            const candles = candlesForCalc(ind);
            const historyRsi = ind.rsiByPeriod?.[period];
            const precomputed = usesPrecomputed(ind, { rsiPeriod: period }) || !candles;
            const closes = precomputed ? null : candles.map((c) => c.close);
            const value = historyRsi?.value != null
                ? historyRsi.value
                : (precomputed ? ind.rsi : calcRSI(closes, period));
            const prev = historyRsi?.prev != null
                ? historyRsi.prev
                : (precomputed ? ind.prevRsi : calcRSI(closes.slice(0, -1), period));
            let result = false;
            if (value != null && prev != null) {
                if (dir === 'cross_above') result = prev < lvl && value >= lvl;
                else if (dir === 'cross_below') result = prev > lvl && value <= lvl;
            }
            ind._logMsgs?.push(`RSI(${period}) ${dir === 'cross_above' ? '↑' : '↓'}${lvl}(${value?.toFixed(1)}) ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'MACD_CROSS':
        case 'MACD_HIST': {
            // STRAT-08: fast/slow/signal are real params; warmup hist is null.
            const fast = Math.max(1, Math.round(+(block.params.fastPeriod ?? 12)) || 12);
            const slow = Math.max(2, Math.round(+(block.params.slowPeriod ?? 26)) || 26);
            const signal = Math.max(1, Math.round(+(block.params.signalPeriod ?? 9)) || 9);
            const candles = candlesForCalc(ind);
            const macd = (fast === 12 && slow === 26 && signal === 9) || !candles
                ? (ind.macd || {})
                : calcMACD(candles.map((c) => c.close), fast, slow, signal);
            let result = false;
            if (block.type === 'MACD_CROSS') {
                const dir = block.params.direction || 'bullish';
                if (macd.hist != null && macd.histPrev != null) {
                    if (dir === 'bullish') result = macd.hist > 0 && macd.histPrev <= 0;
                    else if (dir === 'bearish') result = macd.hist < 0 && macd.histPrev >= 0;
                }
                ind._logMsgs?.push(`MACD(${fast},${slow},${signal}) ${dir} cross ${result ? '✓' : '✗'}`);
            } else {
                const cond = block.params.condition || 'above';
                if (macd.hist != null) {
                    if (cond === 'above') result = macd.hist > 0;
                    else if (cond === 'below') result = macd.hist < 0;
                }
                ind._logMsgs?.push(`MACD hist ${cond} 0(${macd.hist?.toFixed(4) ?? 'n/a'}) ${result ? '✓' : '✗'}`);
            }
            return result;
        }
        case 'EMA_CROSS':
        case 'MA_CROSS': {
            const fp     = +(block.params.fastPeriod ?? 12);
            const sp     = +(block.params.slowPeriod ?? 26);
            const maType = block.params.maType || 'EMA';
            const lookup = maType === 'SMA' ? ind.smas : ind.emas;
            const prevLookup = maType === 'SMA' ? (ind.smasPrev || {}) : (ind.emasPrev || {});
            const fast   = lookup[fp], slow = lookup[sp];
            if (fast == null || slow == null) return false;
            const dir = block.params.direction || 'above';
            // STRAT-07: mode 'state' (default, legacy) = fast is above/below;
            // mode 'cross' = true crossover event on this candle only.
            const mode = block.params.mode === 'cross' ? 'cross' : 'state';
            let result = false;
            if (mode === 'cross') {
                const pf = prevLookup[fp], ps = prevLookup[sp];
                if (pf != null && ps != null) {
                    result = dir === 'above' ? (pf <= ps && fast > slow) : (pf >= ps && fast < slow);
                }
            } else if (dir === 'above') result = fast > slow;
            else if (dir === 'below') result = fast < slow;
            ind._logMsgs?.push(`${maType}${fp} ${mode === 'cross' ? 'crosses' : ''} ${dir} ${maType}${sp} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'PRICE_EMA':
        case 'PRICE_MA': {
            const p      = +(block.params.period ?? 200);
            const maType = block.params.maType || 'EMA';
            const lookup = maType === 'SMA' ? ind.smas : ind.emas;
            const prevLookup = maType === 'SMA' ? (ind.smasPrev || {}) : (ind.emasPrev || {});
            const ma     = lookup[p];
            if (ma == null) return false;
            const dir = block.params.direction || 'above';
            const mode = block.params.mode === 'cross' ? 'cross' : 'state';
            let result = false;
            if (mode === 'cross') {
                const prevMa = prevLookup[p];
                const closes = ind.candles5m || [];
                const prevPrice = closes.length >= 2 ? closes[closes.length - 2].close : null;
                if (prevMa != null && prevPrice != null) {
                    result = dir === 'above' ? (prevPrice <= prevMa && ind.price > ma) : (prevPrice >= prevMa && ind.price < ma);
                }
            } else if (dir === 'above') result = ind.price > ma;
            else if (dir === 'below') result = ind.price < ma;
            ind._logMsgs?.push(`Price ${mode === 'cross' ? 'crosses' : ''} ${dir} ${maType}${p}(${ma?.toFixed(2)}) ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'BB': {
            const cond = block.params.condition || 'below_lower';
            const period = +(block.params.period ?? 20);
            const multRaw = Number(block.params.mult);
            const mult = Number.isFinite(multRaw) && multRaw > 0 ? multRaw : 2;
            const candles = candlesForCalc(ind);
            // Snapshot stores the std-dev multiplier as `bbStdDev` (makeIndicatorParams).
            const bb = (usesPrecomputed(ind, { bbPeriod: period, bbStdDev: mult }) || !candles)
                ? (ind.bb || {})
                : calcBollingerBands(candles.map((c) => c.close), period, mult);
            let result = false;
            if (cond === 'above_upper') result = bb.upper != null && ind.price > bb.upper;
            else if (cond === 'below_lower') result = bb.lower != null && ind.price < bb.lower;
            ind._logMsgs?.push(`BB(${period}, ${mult}σ) ${cond.replace(/_/g, ' ')} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'DONCHIAN': {
            const period = Math.max(2, Math.round(+(block.params.period ?? 55)));
            const breakoutLow = block.params.condition === 'breakout_low';
            const candles = candlesForCalc(ind);
            if (!candles || candles.length < period + 1) {
                ind._logMsgs?.push(`Donchian(${period}) needs ${period + 1} bars ✗`);
                return false;
            }
            const last = candles[candles.length - 1];
            const prior = candles.slice(-period - 1, -1);
            const level = breakoutLow
                ? Math.min(...prior.map((c) => c.low))
                : Math.max(...prior.map((c) => c.high));
            // STRAT-09: confirm='close' requires a close through the level;
            // default 'wick' preserves legacy breakout semantics.
            const confirmClose = block.params.confirm === 'close';
            const result = breakoutLow
                ? (confirmClose ? last.close < level : last.low < level)
                : (confirmClose ? last.close > level : last.high > level);
            ind._logMsgs?.push(`Donchian ${period}-bar ${breakoutLow ? 'low' : 'high'} ${level.toFixed(2)}${confirmClose ? ' (close confirm)' : ''} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'STOCHASTIC': {            const cond = block.params.condition || 'k_below';
            const val  = +(block.params.value ?? 20);
            const kPeriod = +(block.params.kPeriod ?? 14);
            const dPeriod = +(block.params.dPeriod ?? 3);
            const candles = candlesForCalc(ind);
            const stoch = (usesPrecomputed(ind, { stochKPeriod: kPeriod, stochDPeriod: dPeriod }) || !candles)
                ? ind.stoch
                : calcStochastic(candles, kPeriod, dPeriod);
            const { k, d, prevK, prevD } = stoch || {};
            if (k == null) { ind._logMsgs?.push(`Stoch n/a (warmup/flat) ✗`); return false; }
            let result;
            switch (cond) {
                case 'k_cross_above_d': result = d != null && prevK != null && prevD != null && prevK < prevD && k >= d; break;
                case 'k_cross_below_d': result = d != null && prevK != null && prevD != null && prevK > prevD && k <= d; break;
                case 'k_below':         result = k < val; break;
                case 'k_above':         result = k > val; break;
                case 'kd_both_below':   result = d != null && k < val && d < val; break;
                case 'kd_both_above':   result = d != null && k > val && d > val; break;
                default:                result = false;
            }
            ind._logMsgs?.push(`Stoch K${k?.toFixed(1)} ${cond}(${val}) ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'ADX': {
            const op     = block.params.condition || '>';
            const thr    = +(block.params.value ?? 25);
            const period = +(block.params.period ?? 14);
            const candles = candlesForCalc(ind);
            const adxData = (usesPrecomputed(ind, { adxPeriod: period }) || !candles)
                ? ind.adx
                : calcADX(candles, period);
            const value  = adxData?.adx ?? null;
            const result = compareValue(value, op, thr);
            ind._logMsgs?.push(`ADX(${period}) ${value?.toFixed(1) ?? 'n/a'} ${op} ${thr} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'DMI': {
            const dir   = block.params.direction || 'bullish';
            const period = +(block.params.period ?? 14);
            const candles = candlesForCalc(ind);
            const adxData = (usesPrecomputed(ind, { adxPeriod: period }) || !candles)
                ? ind.adx
                : calcADX(candles, period);
            const plus  = adxData?.plusDI ?? null;
            const minus = adxData?.minusDI ?? null;
            let result = false;
            if (plus != null && minus != null) {
                if (dir === 'bullish') result = plus > minus;
                else if (dir === 'bearish') result = minus > plus;
            }
            ind._logMsgs?.push(`DMI +${plus?.toFixed(1) ?? 'n/a'} / -${minus?.toFixed(1) ?? 'n/a'} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'SUPERTREND': {
            const cond = block.params.condition || 'bullish';
            const period = +(block.params.period ?? 10);
            const multiplier = +(block.params.multiplier ?? 3);
            const candles = candlesForCalc(ind);
            const st = (usesPrecomputed(ind, { supertrendPeriod: period, supertrendMultiplier: multiplier }) || !candles)
                ? ind.supertrend
                : calcSupertrend(candles, period, multiplier);
            const dir  = st?.direction;
            const prev = st?.prevDirection;
            // Flip signals require at least two real computed bars (after ATR warm-up):
            // the first computable bar is a starting state, not a flip.
            const canFlip = Boolean(st?.hasPriorRealBar);
            let result = false;
            if (cond === 'bullish') result = dir === 'bullish';
            else if (cond === 'bearish') result = dir === 'bearish';
            else if (cond === 'flip_bullish') result = canFlip && prev === 'bearish' && dir === 'bullish';
            else if (cond === 'flip_bearish') result = canFlip && prev === 'bullish' && dir === 'bearish';
            ind._logMsgs?.push(`Supertrend ${dir || 'n/a'} ${canFlip ? '' : '(first bar: flips suppressed) '}${result ? '✓' : '✗'}`);
            return result;
        }
        case 'ICHIMOKU': {
            const cond = block.params.condition || 'above_cloud';
            const tenkan = +(block.params.tenkan ?? 9);
            const kijun = +(block.params.kijun ?? 26);
            const senkouB = +(block.params.senkouB ?? 52);
            const candles = candlesForCalc(ind);
            const ich = (usesPrecomputed(ind, {
                ichimokuTenkan: tenkan, ichimokuKijun: kijun, ichimokuSenkouB: senkouB,
            }) || !candles)
                ? (ind.ichimoku || {})
                : calcIchimoku(candles, tenkan, kijun, senkouB);
            let result = false;
            if (cond === 'tk_cross_above') {
                result = ich.prevTenkan != null && ich.prevKijun != null && ich.prevTenkan <= ich.prevKijun && ich.tenkan > ich.kijun;
            } else if (cond === 'tk_cross_below') {
                result = ich.prevTenkan != null && ich.prevKijun != null && ich.prevTenkan >= ich.prevKijun && ich.tenkan < ich.kijun;
            } else if (ich.cloudA != null && ich.cloudB != null) {
                const top    = Math.max(ich.cloudA, ich.cloudB);
                const bottom = Math.min(ich.cloudA, ich.cloudB);
                if (cond === 'above_cloud') result = ind.price > top;
                else if (cond === 'below_cloud') result = ind.price < bottom;
                else if (cond === 'in_cloud') result = ind.price >= bottom && ind.price <= top;
            }
            ind._logMsgs?.push(`Ichimoku ${cond.replace(/_/g, ' ')} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'VWAP': {
            const cond = block.params.condition || 'above';
            const period = +(block.params.period ?? 20);
            const candles = candlesForCalc(ind);
            const vwapData = block.params.vwapType === 'session' && candles
                ? calcSessionVWAP(candles)
                : ((usesPrecomputed(ind, { vwapPeriod: period }) || !candles)
                    ? ind.vwap
                    : calcVWAP(candles, period));
            const vwap = vwapData?.value;
            const prev = vwapData?.prev;
            const closes = ind.candles5m || [];
            const prevPrice = closes.length >= 2 ? closes[closes.length - 2].close : null;
            if (vwap == null) return false;
            let result = false;
            if (cond === 'above') result = ind.price > vwap;
            else if (cond === 'below') result = ind.price < vwap;
            else if (cond === 'cross_above') result = prev != null && prevPrice != null && prevPrice <= prev && ind.price > vwap;
            else if (cond === 'cross_below') result = prev != null && prevPrice != null && prevPrice >= prev && ind.price < vwap;
            ind._logMsgs?.push(`VWAP ${vwap.toFixed(2)} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'STOCH_RSI': {
            const cond = block.params.condition || 'k_below';
            const val  = +(block.params.value ?? 20);
            const rsiPeriod = +(block.params.rsiPeriod ?? 14);
            const stochPeriod = +(block.params.stochPeriod ?? 14);
            const kPeriod = +(block.params.kPeriod ?? 3);
            const dPeriod = +(block.params.dPeriod ?? 3);
            const candles = candlesForCalc(ind);
            const st = (usesPrecomputed(ind, {
                stochRsiRsiPeriod: rsiPeriod, stochRsiStochPeriod: stochPeriod,
                stochRsiKPeriod: kPeriod, stochRsiDPeriod: dPeriod,
            }) || !candles)
                ? (ind.stochRsi || { k: null, d: null, prevK: null, prevD: null })
                : calcStochRSI(candles, rsiPeriod, stochPeriod, kPeriod, dPeriod);
            let result = false;
            if (st.k != null) {
                if (cond === 'k_cross_above_d') result = st.d != null && st.prevK != null && st.prevD != null && st.prevK < st.prevD && st.k >= st.d;
                else if (cond === 'k_cross_below_d') result = st.d != null && st.prevK != null && st.prevD != null && st.prevK > st.prevD && st.k <= st.d;
                else if (cond === 'k_below') result = st.k < val;
                else if (cond === 'k_above') result = st.k > val;
                else if (cond === 'kd_both_below') result = st.d != null && st.k < val && st.d < val;
                else if (cond === 'kd_both_above') result = st.d != null && st.k > val && st.d > val;
            }
            ind._logMsgs?.push(`StochRSI K${st.k?.toFixed(1)} ${cond} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'CCI': {
            const cond = block.params.condition || 'above';
            const val  = +(block.params.value ?? 100);
            const period = +(block.params.period ?? 20);
            const candles = candlesForCalc(ind);
            const cci = (usesPrecomputed(ind, { cciPeriod: period }) || !candles)
                ? (ind.cci || { value: null, prev: null })
                : calcCCI(candles, period);
            let result = false;
            if (cci.value != null) {
                if (cond === 'above') result = cci.value > val;
                else if (cond === 'below') result = cci.value < val;
                else if (cond === 'cross_above') result = cci.prev != null && cci.prev <= val && cci.value > val;
                else if (cond === 'cross_below') result = cci.prev != null && cci.prev >= val && cci.value < val;
            }
            ind._logMsgs?.push(`CCI ${cci.value?.toFixed(1) ?? 'n/a'} ${cond} ${val} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'WILLIAMS_R': {
            const cond = block.params.condition || 'below';
            const val  = +(block.params.value ?? -80);
            const period = +(block.params.period ?? 14);
            const candles = candlesForCalc(ind);
            const wr = (usesPrecomputed(ind, { williamsPeriod: period }) || !candles)
                ? (ind.williamsR || { value: null, prev: null })
                : calcWilliamsR(candles, period);
            let result = false;
            if (wr.value != null) {
                if (cond === 'below') result = wr.value < val;
                else if (cond === 'above') result = wr.value > val;
            }
            ind._logMsgs?.push(`Williams %R ${wr.value?.toFixed(1) ?? 'n/a'} ${cond} ${val} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'MFI': {
            const cond = block.params.condition || 'above';
            const val  = +(block.params.value ?? 80);
            const period = +(block.params.period ?? 14);
            const candles = candlesForCalc(ind);
            const mfi = (usesPrecomputed(ind, { mfiPeriod: period }) || !candles)
                ? (ind.mfi || { value: null, prev: null })
                : calcMFI(candles, period);
            let result = false;
            if (mfi.value != null) {
                if (cond === 'below') result = mfi.value < val;
                else if (cond === 'above') result = mfi.value > val;
            }
            ind._logMsgs?.push(`MFI ${mfi.value?.toFixed(1) ?? 'n/a'} ${cond} ${val} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'OBV': {
            const cond = block.params.condition || 'above_ema';
            const period = +(block.params.emaPeriod ?? 20);
            const candles = candlesForCalc(ind);
            const obv = (usesPrecomputed(ind, { obvEmaPeriod: period }) || !candles)
                ? (ind.obv || { obv: null, prevObv: null, ema: null })
                : calcOBV(candles, period);
            let result = false;
            if (obv.obv != null) {
                if (cond === 'above_ema') result = obv.ema != null && obv.obv > obv.ema;
                else if (cond === 'below_ema') result = obv.ema != null && obv.obv < obv.ema;
                else if (cond === 'rising') result = obv.prevObv != null && obv.obv > obv.prevObv;
                else if (cond === 'falling') result = obv.prevObv != null && obv.obv < obv.prevObv;
            }
            ind._logMsgs?.push(`OBV ${cond.replace(/_/g, ' ')} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'PSAR': {
            const cond = block.params.condition || 'bullish';
            const step = +(block.params.step ?? 0.02);
            const max = +(block.params.max ?? 0.2);
            const candles = candlesForCalc(ind);
            const psar = (usesPrecomputed(ind, { psarStep: step, psarMax: max }) || !candles)
                ? (ind.psar || { trendUp: null, prevTrendUp: null })
                : calcPSAR(candles, step, max);
            let result = false;
            if (cond === 'bullish') result = psar.trendUp === true;
            else if (cond === 'bearish') result = psar.trendUp === false;
            else if (cond === 'flip_bullish') result = psar.prevTrendUp === false && psar.trendUp === true;
            else if (cond === 'flip_bearish') result = psar.prevTrendUp === true && psar.trendUp === false;
            ind._logMsgs?.push(`PSAR ${cond.replace(/_/g, ' ')} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'VOLUME_SPIKE':
        case 'VOLUME': {
            const mult   = +(block.params.multiplier ?? 2);
            // STRAT-09: forex (Yahoo) volume is not real traded volume.
            const isForexSymbol = typeof ind.symbol === 'string' && ind.symbol.includes('_');
            if (isForexSymbol) {
                ind._logMsgs?.push(`Vol spike unavailable for forex symbols (no real volume) ✗`);
                return false;
            }
            const result = ind.volumeRatio != null && ind.volumeRatio >= mult;
            ind._logMsgs?.push(`Vol ${ind.volumeRatio?.toFixed(2) ?? 'n/a'}x ≥ ${mult}x ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'ATR':
        case 'ATR_FILTER': {
            const op     = block.params.condition || '>';
            const thr    = +(block.params.value ?? 0);
            const period = +(block.params.period ?? 14);
            const candles = candlesForCalc(ind);
            // BOT-30: each ATR block reads the series computed for ITS OWN period.
            const perPeriod = ind.atrByPeriod ? ind.atrByPeriod[period] : undefined;
            const value = (perPeriod != null && Number.isFinite(Number(perPeriod)))
                ? Number(perPeriod)
                : ((usesPrecomputed(ind, { atrPeriod: period }) || !candles) ? ind.atr : calcATR(candles, period));
            // STRAT-09: mode 'pct' compares ATR as % of price (scale-free).
            const compared = block.params.mode === 'pct'
                ? (value != null && ind.price > 0 ? (value / ind.price) * 100 : null)
                : value;
            const result = compareValue(compared, op, thr);
            ind._logMsgs?.push(`ATR(${period}) ${compared?.toFixed(2) ?? 'n/a'}${block.params.mode === 'pct' ? '%' : ''} ${op} ${thr} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'TREND_4H': {
            const dir    = block.params.direction || 'bullish';
            const result = ind.trend4h === dir;
            ind._logMsgs?.push(`4h trend ${ind.trend4h} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'TREND_1H': {
            const dir    = block.params.direction || 'bullish';
            const result = ind.trend1h === dir;
            ind._logMsgs?.push(`1h trend ${ind.trend1h} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'TREND_ALIGN': {
            const tfA = block.params.tfA, tfB = block.params.tfB;
            if (tfA && tfB) {
                const tA       = (ind.trendMtf || {})[tfA] || (ind.trendMtf || {})[normalizeTimeframe(tfA)] || 'neutral';
                const tB       = (ind.trendMtf || {})[tfB] || (ind.trendMtf || {})[normalizeTimeframe(tfB)] || 'neutral';
                const align    = block.params.alignment || 'full';
                const tradeDir = ind.tradeDir || 'bullish';
                const matchA   = tA === tradeDir;
                const matchB   = tB === tradeDir;
                const result   = align === 'partial' ? (matchA || matchB) : (matchA && matchB);
                ind._logMsgs?.push(`Trend ${tfA}:${tA} ${matchA ? '✓' : '✗'} ${tfB}:${tB} ${matchB ? '✓' : '✗'}`);
                return result;
            }
            return ind.trend4h === ind.trend1h && ind.trend4h !== 'neutral';
        }
        case 'CANDLE_PATTERN': {
            const pat    = block.params.pattern || 'hammer';
            const result = detectCandlePattern(ind.candles5m || [], pat, block.params.direction || 'any');
            ind._logMsgs?.push(`${pat} pattern ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'NEAR_SUPPORT': {
            const support = calcSupportLevel(ind.candles5m || []);
            const pct     = +(block.params.pct ?? block.params.tolerance ?? 1.5);
            const result  = support != null && ind.price >= support && ind.price <= support * (1 + pct / 100);
            ind._logMsgs?.push(`Near Support(${support?.toFixed(2) ?? 'n/a'}) ±${pct}% ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'NEAR_RESISTANCE': {
            const resistance = calcResistanceLevel(ind.candles5m || []);
            const pct        = +(block.params.pct ?? block.params.tolerance ?? 1.5);
            const result     = resistance != null && ind.price <= resistance && ind.price >= resistance * (1 - pct / 100);
            ind._logMsgs?.push(`Near Resist(${resistance?.toFixed(2) ?? 'n/a'}) ±${pct}% ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'HIGHER_HIGH': {
            // STRAT-11: formation event — true only on the confirmation
            // candle (swing pivot at len-3, confirmed by 2 right bars).
            const candles = ind.candles5m || [];
            const highs = getSwingHighsWithIndex(candles);
            const last = highs[highs.length - 1];
            const prev = highs[highs.length - 2];
            const result = Boolean(last && prev && last.index === candles.length - 3 && last.value > prev.value);
            ind._logMsgs?.push(`Higher High ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'LOWER_LOW': {
            const candles = ind.candles5m || [];
            const lows = getSwingLowsWithIndex(candles);
            const last = lows[lows.length - 1];
            const prev = lows[lows.length - 2];
            const result = Boolean(last && prev && last.index === candles.length - 3 && last.value < prev.value);
            ind._logMsgs?.push(`Lower Low ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'TREND_MTF': {
            const tf     = block.params.timeframe || '4h';
            const dir    = block.params.direction || 'bullish';
            const trend  = (ind.trendMtf || {})[tf] || (ind.trendMtf || {})[normalizeTimeframe(tf)] || 'neutral';
            const result = dir === 'any' ? trend !== 'neutral' : trend === dir;
            ind._logMsgs?.push(`${tf} ${trend} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'TRADING_HOURS': {
            const nowMs  = Number.isFinite(ind.now) ? ind.now : Date.now();
            const zoned  = zonedHourMinute(nowMs, block.params.timezone);
            const start  = (+(block.params.startHour ?? 8)) * 60 + (+(block.params.startMinute ?? 0));
            const end    = (+(block.params.endHour ?? 18)) * 60 + (+(block.params.endMinute ?? 0));
            const result = isWithinTradingMinutes(zoned.hour * 60 + zoned.minute, start, end);
            const timeStr = `${String(zoned.hour).padStart(2, '0')}:${String(zoned.minute).padStart(2, '0')} ${zoned.timezone}`;
            ind._logMsgs?.push(`${timeStr} in trading window ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'DAY_OF_WEEK': {
            const names = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
            const raw   = block.params.days;
            let days;
            if (Array.isArray(raw)) {
                days = raw.filter((value) => String(value).trim() !== '').map((value) => Number.isFinite(Number(value)) ? Number(value) : names[String(value).trim().slice(0, 3).toLowerCase()]).filter((value) => value != null);
            } else if (typeof raw === 'string' && raw.trim()) {
                // Empty tokens (trailing/double commas) must not become
                // Number('') === 0 = Sunday.
                days = raw.split(',').map((part) => part.trim().toLowerCase()).filter(Boolean).map((part) => {
                    const asNumber = Number(part);
                    return Number.isFinite(asNumber) ? asNumber : names[part.slice(0, 3)];
                }).filter((value) => value != null);
            } else if (raw === undefined || raw === null) {
                days = [1, 2, 3, 4, 5]; // legacy blocks without the param
            } else {
                days = [];
            }
            const nowMs = Number.isFinite(ind.now) ? ind.now : Date.now();
            if (!days.length) {
                // STRAT-13: invalid/empty days never silently default Mon-Fri.
                ind._logMsgs?.push(`Day of week: no valid days configured ✗`);
                return false;
            }
            const weekday = zonedWeekday(nowMs, block.params.timezone);
            const result = days.includes(weekday);
            ind._logMsgs?.push(`Day ${weekday} (${block.params.timezone || DEFAULT_TRADING_TIMEZONE}) ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'TRADINGVIEW_SIGNAL': {
            const signal = findExternalSignal(block, ind);
            if (signal) ind._pendingSignal = signal;
            const label = block.params.signal ? `"${block.params.signal}"` : 'any signal';
            ind._logMsgs?.push(`TradingView ${label} ${block.params.direction || 'any'} ${signal ? '✓' : '✗'}`);
            return Boolean(signal);
        }
        default:
            // STRAT-19: unknown blocks fail visibly in the bot log, never pass.
            ind._logMsgs?.push(`Unknown block "${block.type}" — not evaluated ✗`);
            return false;
    }
}

// Resolve a block's optional timeframe against the precomputed per-timeframe
// indicator sets. VERIFY-C1: a block that explicitly requests a timeframe the
// caller did not fetch must fail closed (visible in the log), never silently
// evaluate on the primary snapshot. Callers that pass no byTimeframe map at
// all (legacy direct evaluation) keep the primary-snapshot behaviour.
function frameForTimeframe(ind, timeframe) {
    if (!timeframe) return null;
    return ind.byTimeframe?.[timeframe] || ind.byTimeframe?.[normalizeTimeframe(timeframe)] || null;
}

function evaluateBlock(block, ind) {
    const timeframe = block?.timeframe;
    const frame = frameForTimeframe(ind, timeframe);
    if (timeframe && !frame && ind.byTimeframe && Object.keys(ind.byTimeframe).length) {
        ind._logMsgs?.push(`${block.type} timeframe ${timeframe} was not fetched — not evaluated ✗`);
        return false;
    }
    if (!frame) return evaluateBlockInternal(block, ind);

    const view = {
        ...frame,
        tradeDir: ind.tradeDir,
        externalSignals: ind.externalSignals,
        _logMsgs: ind._logMsgs,
        _pendingSignal: ind._pendingSignal,
        trend4h: frame.trend4h ?? ind.trend4h,
        trend1h: frame.trend1h ?? ind.trend1h,
        trendMtf: frame.trendMtf && Object.keys(frame.trendMtf).length
            ? frame.trendMtf
            : ind.trendMtf,
    };
    const result = evaluateBlockInternal(block, view);
    if (view._pendingSignal && view._pendingSignal !== ind._pendingSignal) {
        ind._pendingSignal = view._pendingSignal;
    }
    return result;
}

function evaluateFilterBlocks(blocks, ind) {
    for (const b of blocks) {
        if (!evaluateBlock(b, ind)) return false;
    }
    return true;
}

function evaluateConditionBlocks(blocks, ind) {
    if (!blocks.length) return false;
    let result = evaluateBlock(blocks[0], ind);
    for (let i = 1; i < blocks.length; i++) {
        const val = evaluateBlock(blocks[i], ind);
        result = blocks[i].operator === 'OR' ? result || val : result && val;
    }
    return result;
}

// Find an IF / ELSE-IF / ELSE branch whose action list contains EXIT_POSITION.
// The branch chain stops at the first matching IF, exactly like the entry
// chain, so an ELSE cannot fire after an earlier branch already matched.
function timeframeView(ind, timeframe, tradeDir) {
    const frame = frameForTimeframe(ind, timeframe);
    if (!frame) {
        ind.tradeDir = tradeDir;
        // VERIFY-C1: branch timeframe requested but not fetched → missing:true
        // so the caller skips the branch instead of evaluating it on primary.
        const missing = Boolean(timeframe && ind.byTimeframe && Object.keys(ind.byTimeframe).length);
        return { view: ind, frame: ind, missing };
    }
    const view = {
        ...frame,
        byTimeframe: ind.byTimeframe,
        now: ind.now,
        tradeDir,
        externalSignals: ind.externalSignals,
        _logMsgs: ind._logMsgs,
        _pendingSignal: ind._pendingSignal,
        trend4h: frame.trend4h ?? ind.trend4h,
        trend1h: frame.trend1h ?? ind.trend1h,
        trendMtf: frame.trendMtf && Object.keys(frame.trendMtf).length
            ? frame.trendMtf
            : ind.trendMtf,
    };
    return { view, frame };
}

function syncPendingSignal(ind, view) {
    if (view._pendingSignal && view._pendingSignal !== ind._pendingSignal) {
        ind._pendingSignal = view._pendingSignal;
    }
}

const LEGACY_ENTRY_TYPES = ['ENTER_LONG', 'ENTER_SHORT'];

// One helper used by the live bot, the backtester and the tests. Returns the
// new Enter Position block, or a legacy Enter Long/Short block for strategies
// saved before the block model changed.
function getEntryBlock(actions) {
    return (actions || []).find((block) => block.type === 'ENTER_POSITION' || LEGACY_ENTRY_TYPES.includes(block.type));
}

function getEntryDirection(entryBlock) {
    if (!entryBlock) return null;
    if (entryBlock.type === 'ENTER_POSITION') {
        // STRAT-14: an invalid direction fails closed instead of defaulting long.
        if (entryBlock.params?.direction === 'short') return 'bearish';
        if (entryBlock.params?.direction === 'long' || entryBlock.params?.direction == null) return 'bullish';
        return null;
    }
    return entryBlock.type === 'ENTER_SHORT' ? 'bearish' : 'bullish';
}

function getEntryLeverage(entryBlock) {
    if (entryBlock?.type !== 'ENTER_POSITION') return 1;
    const raw = Number(entryBlock.params?.leverage);
    return Number.isFinite(raw) ? Math.min(125, Math.max(1, Math.round(raw))) : 1;
}

const ACTIONABLE_ACTION_TYPES = ['ENTER_POSITION', 'ENTER_LONG', 'ENTER_SHORT', 'EXIT_POSITION', 'ALERT_ONLY'];

function isActionableAction(block) {
    return Boolean(block) && ACTIONABLE_ACTION_TYPES.includes(block.type);
}

function isActionableBranch(ifBlock) {
    return (ifBlock.actions || []).some((block) => isActionableAction(block));
}

// Walk an IF / ELSE IF / ELSE chain, including nested children. Returns the
// deepest matching branch (or the parent when no child is actionable).
//
// BOT-10: a branch that matches but carries no actionable action must NOT
// consume the chain and hide later actionable branches. `actionFilter` lets a
// caller look for a specific action (used by exits so an entry branch above an
// exit branch can never starve the exit).
function findMatchingIfBranch(ifBlocks, ind, options = {}) {
    const {
        filters = [],
        depth = 1,
        skipFilters = false,
        parentTradeDir = 'bullish',
        actionFilter = null,
    } = options;
    const acceptsAction = (block) => (actionFilter ? actionFilter(block) : isActionableAction(block));

    let chainMatched = false;

    for (const ifBlock of ifBlocks || []) {
        const actions = ifBlock.actions || [];
        const entryBlock = getEntryBlock(actions);
        const tradeDir = entryBlock
            ? getEntryDirection(entryBlock)
            : parentTradeDir;
        const { view, frame, missing } = timeframeView(ind, ifBlock.timeframe, tradeDir);
        if (missing) {
            ind._logMsgs = [`Branch timeframe ${ifBlock.timeframe} was not fetched — branch not evaluated ✗`];
            continue;
        }

        // Filters gate entries only. Exits pass skipFilters so an old entry
        // filter can never prevent a position from closing.
        //
        // BOT-28 semantics: entry filters are evaluated on the STRATEGY timeframe
        // (the primary snapshot `ind`) unless a filter block carries its own
        // `timeframe` — evaluateBlock() resolves that via ind.byTimeframe. They are
        // never evaluated on the IF branch's timeframe. Exit conditions (zone and
        // EXIT_POSITION branches) likewise use their own timeframe or the strategy's.
        if (!skipFilters && filters.length) {
            ind.tradeDir = tradeDir;
            ind._logMsgs = [];
            const passFilters = evaluateFilterBlocks(filters, ind);
            if (!passFilters) {
                ind._logMsgs = [];
                continue;
            }
        }

        let condMet = false;
        let blockEvalStr = '';

        if (ifBlock.type === 'else') {
            condMet = !chainMatched;
            blockEvalStr = 'ELSE';
        } else {
            ind._logMsgs = [];
            view._logMsgs = ind._logMsgs;
            view._pendingSignal = ind._pendingSignal;
            condMet = evaluateConditionBlocks(ifBlock.conditions || [], view);
            syncPendingSignal(ind, view);
            const conditionText = (ind._logMsgs || []).join(' AND ');
            blockEvalStr = `[${ifBlock.timeframe || 'default'}] ${conditionText || ifBlock.type}`;
            ind._logMsgs = [];
        }

        if (!condMet) continue;
        // ELSE is the negation of the preceding conditions: once any IF/ELSE IF
        // condition matched (even if it carried no relevant action) ELSE must
        // not run. Later IF / ELSE IF branches are still evaluated below.
        if (ifBlock.type !== 'else') chainMatched = true;

        let result = {
            ifBlock,
            frame,
            view,
            depth,
            blockEvalStr,
            path: [ifBlock],
            hasAction: actions.some(acceptsAction),
        };

        if (ifBlock.children?.length && depth < 3) {
            const child = findMatchingIfBranch(ifBlock.children, ind, {
                filters,
                depth: depth + 1,
                skipFilters,
                parentTradeDir: tradeDir,
                actionFilter,
            });
            if (child?.hasAction) {
                result = {
                    ...child,
                    path: [ifBlock, ...child.path],
                };
            }
        }

        // BOT-10: matched but nothing actionable to do here — keep walking so a
        // later branch (else-if / else / exit) still gets its turn.
        if (!result.hasAction) continue;

        chainMatched = true;
        ind.tradeDir = tradeDir;
        return result;
    }

    return null;
}

function findExitAction(ifBlocks, ind, parentTradeDir = 'bullish') {
    // Only accept branches that actually carry EXIT_POSITION; a matching entry
    // branch higher in the chain must not hide a lower exit branch.
    const branch = findMatchingIfBranch(ifBlocks, ind, {
        filters: [],
        skipFilters: true,
        parentTradeDir,
        actionFilter: (block) => block?.type === 'EXIT_POSITION',
    });
    if (!branch) return null;

    for (let i = (branch.path || []).length - 1; i >= 0; i--) {
        const block = branch.path[i];
        if ((block.actions || []).some((item) => item.type === 'EXIT_POSITION')) {
            return { block, reason: 'exit-action', frame: branch.frame };
        }
    }
    return null;
}

// Timestamp of the last closed candle behind an indicator snapshot. Used to
// make entries candle-unique (BOT-08/09): one entry per strategy+symbol+branch
// per closed candle, and no same-candle re-entry after a close.
function lastClosedCandleTime(ind) {
    const candles = ind?.candles5m;
    if (!Array.isArray(candles) || !candles.length) return null;
    const time = Number(candles[candles.length - 1]?.time);
    return Number.isFinite(time) && time > 0 ? time : null;
}

// BOT-29: number of CLOSED bars on the strategy timeframe since a position was
// opened. A bar counts once it closes after the entry moment (a mid-bar entry
// counts the bar it entered in when that bar closes). Pure candle timestamps —
// never wall-clock time from the entry second.
function countClosedBarsSince(closedCandles, openedAtMs, tfMs) {
    const opened = Number(openedAtMs);
    const step = Number(tfMs);
    if (!Array.isArray(closedCandles) || !(opened > 0) || !(step > 0)) return 0;
    let count = 0;
    for (const candle of closedCandles) {
        const t = Number(candle?.time);
        if (!Number.isFinite(t)) continue;
        if (t + step > opened) count += 1;
    }
    return count;
}

// True when this strategy already signalled/traded this symbol on this exact
// closed candle (BOT-08/09). Any status counts: a closed trade from the same
// candle still blocks a second entry until a new candle closes.
async function findPriorSignalTrade(userId, strategyId, symbol, signalCandleTime) {
    try {
        const query = BotTrade.findOne({
            userId,
            strategyId,
            symbol,
            'conditionsMet.signalCandleTime': signalCandleTime,
        });
        const doc = query && typeof query.select === 'function'
            ? await query.lean()
            : await query;
        return doc || null;
    } catch (_) {
        return null;
    }
}

// BOT-02: venue lookup of a bot entry by its deterministic client order id.
// Returns { found, filled, status?, orderId, avgPrice, executedQty, tradeId? }.
// Throws when the venue could not be asked (caller keeps the trade pending).
async function lookupEntryOrderByClientId(store, symbol, clientOrderId, { since = null } = {}) {
    const cid = String(clientOrderId || '');
    if (!cid) return { found: false, filled: false };
    if (store?.demo) {
        const pos = await demoBroker.findBotPositionByClientId(store.userId, cid);
        if (!pos) return { found: false, filled: false };
        return {
            found: true, filled: true, status: 'FILLED',
            orderId: String(pos.orderId || ''), avgPrice: Number(pos.entryPrice) || 0,
            executedQty: Number(pos.qty) || 0, tradeId: String(pos.orderId || ''),
            sl: Number(pos.sl) || null, tp: Number(pos.tp) || null,
        };
    }
    if (store?.venue === 'oanda' || store?.exchange === 'oanda') {
        const open = await oanda.findOpenOrderByClientId(store, cid);
        if (open) return { found: true, filled: false, status: 'PENDING', orderId: String(open.orderId || open.id || '') };
        const fill = await oanda.findFillByClientOrderId(store, cid, { since });
        if (fill) {
            return {
                found: true, filled: true, status: 'FILLED',
                orderId: String(fill.orderID || ''), avgPrice: Number(fill.price) || 0,
                executedQty: Math.abs(Number(fill.units) || 0),
                tradeId: fill.tradeOpened?.tradeID ? String(fill.tradeOpened.tradeID) : '',
            };
        }
        return { found: false, filled: false };
    }
    if (store?.exchange === 'binance') {
        try {
            const order = await binanceSigned(store, 'GET', '/fapi/v1/order', { symbol, origClientOrderId: cid });
            const status = String(order.status || '').toUpperCase();
            return {
                found: true, filled: status === 'FILLED', status,
                orderId: String(order.orderId || ''),
                avgPrice: Number(order.avgPrice) || Number(order.price) || 0,
                executedQty: Number(order.executedQty) || 0,
            };
        } catch (error) {
            const code = Number(error?.code);
            if (code === -2013 || /unknown order|order does not exist|order not found/i.test(String(error?.message || ''))) {
                return { found: false, filled: false };
            }
            throw error;
        }
    }
    // Bybit legacy path: no lookup wired — keep the record pending, never guess.
    return { found: false, filled: false, unknown: true };
}

const DEAD_ORDER_STATUSES = new Set(['REJECTED', 'CANCELED', 'CANCELLED', 'EXPIRED', 'EXPIRED_IN_MATCH']);

// BOT-01/02: resolve a `pending` entry record against the venue by its client
// order id. Filled → adopt the fill (and make sure protection exists); proven
// not-on-the-exchange → 'failed' so a fresh attempt is allowed; anything else →
// stays 'pending' for the next scan. Returns { status, trade }.
async function reconcilePendingEntryTrade(userId, pendingTrade, store, ctx = {}) {
    const cm = pendingTrade?.conditionsMet || {};
    const cid = String(cm.clientOrderId || '');
    const symbol = String(pendingTrade?.symbol || '');
    const say = (level, message) => { if (ctx.log !== false) addLog(userId, level, message); };
    const fail = async (reason) => {
        const updated = await BotTrade.findOneAndUpdate(
            { _id: pendingTrade._id, status: 'pending' },
            { $set: { status: 'failed', conditionsMet: { ...cm, failedReason: reason, resolvedAt: new Date().toISOString() } } },
            { new: true },
        ).catch(() => null);
        say('warn', `${symbol} pending entry ${cid || String(pendingTrade._id)} was not placed (${reason}) — marked failed; a fresh attempt is allowed.`);
        return { status: 'failed', trade: updated || pendingTrade };
    };
    if (!cid) return fail('missing client order id');
    if (!store) return { status: 'pending', trade: pendingTrade };

    let found;
    try {
        found = await lookupEntryOrderByClientId(store, symbol, cid, { since: cm.pendingSince });
    } catch (error) {
        say('warn', `${symbol} could not verify pending entry ${cid} yet: ${error.message} — keeping it pending`);
        return { status: 'pending', trade: pendingTrade, error: error.message };
    }
    if (!found || found.unknown) return { status: 'pending', trade: pendingTrade };
    if (!found.found) return fail('exchange has no order for this client id');
    if (!found.filled) {
        if (DEAD_ORDER_STATUSES.has(String(found.status || '').toUpperCase())) return fail(`exchange order status ${found.status}`);
        return { status: 'pending', trade: pendingTrade };
    }

    // ── filled at the venue: adopt the fill (no second order) ──
    const isForex = pendingTrade.exchange === 'oanda' || pendingTrade.assetClass === 'forex'
        || store.venue === 'oanda' || store.exchange === 'oanda';
    const dirShort = String(pendingTrade.side).toUpperCase() === 'SHORT';
    const side = dirShort ? 'Sell' : 'Buy';
    const dir = dirShort ? 'SHORT' : 'LONG';
    const qty = Number(found.executedQty) || Number(cm.pendingQty) || Number(pendingTrade.quantity) || 0;
    const entryPrice = Number(found.avgPrice) || Number(pendingTrade.entryPrice) || 0;
    const actions = Array.isArray(ctx.actions) && ctx.actions.length
        ? ctx.actions
        : (Array.isArray(cm.protectionActions) ? cm.protectionActions : []);
    const atr = Number(ctx.atr) || Number(cm.pendingAtr) || 0;
    let sl = cm.pendingSl ?? null;
    let tp = cm.pendingTp ?? null;
    let protectionIds = cm.protectionIds || null;
    let tradeId = String(found.tradeId || cm.tradeId || '');

    try {
        if (store.demo) {
            // Demo positions already carry the SL/TP given at open.
            sl = found.sl ?? sl;
            tp = found.tp ?? tp;
        } else if (isForex && tradeId) {
            const prot = forexMath.resolveForexProtection({
                side, price: entryPrice, atr, entryBlock: getEntryBlock(actions), units: qty,
                quoteToAccountRate: Number(cm.quoteToAccountRate) || 1,
            });
            sl = prot.sl ?? null; tp = prot.tp ?? null;
            const isBuy = !dirShort;
            if ((sl != null && (isBuy ? !(sl < entryPrice) : !(sl > entryPrice)))
                || (tp != null && (isBuy ? !(tp > entryPrice) : !(tp < entryPrice)))) {
                throw new Error('protection resolved on the wrong side of the fill price');
            }
            await oanda.setTradeProtection(store, tradeId, { sl, tp, symbol: pendingTrade.symbol });
        } else if (store.exchange === 'binance' && actions.length && !(protectionIds && (protectionIds.slAlgoId || protectionIds.tpAlgoId))) {
            const prot = resolveProtection(side, entryPrice, atr, actions, ctx.signal || null, qty);
            const isBuy = side === 'Buy';
            if ((prot.sl != null && (isBuy ? !(prot.sl < entryPrice) : !(prot.sl > entryPrice)))
                || (prot.tp != null && (isBuy ? !(prot.tp > entryPrice) : !(prot.tp < entryPrice)))) {
                throw new Error('protection resolved on the wrong side of the fill price');
            }
            const dual = await binancePositionMode(store);
            const placed = await placeBinanceProtection(store, {
                symbol: pendingTrade.symbol, side, qty, dual, sl: prot.sl, tp: prot.tp,
            });
            protectionIds = placed.protectionIds;
            sl = prot.sl; tp = prot.tp;
        }
    } catch (error) {
        // The entry filled but protection could not be placed: close only the
        // quantity this bot owns and mark the record failed.
        if (store.exchange === 'binance') {
            await closeBinanceOwnQuantity(store, pendingTrade.symbol, { side: dir, qty }).catch(() => {});
        } else if (isForex && tradeId) {
            await oanda.closeTrade(store, tradeId, 'ALL').catch(() => {});
        }
        const updated = await BotTrade.findOneAndUpdate(
            { _id: pendingTrade._id, status: 'pending' },
            { $set: { status: 'failed', conditionsMet: { ...cm, failedReason: `protection failed after fill: ${error.message}; position closed`, resolvedAt: new Date().toISOString() } } },
            { new: true },
        ).catch(() => null);
        say('error', `${symbol} filled but protection failed (${error.message}) — the bot position was closed and the record marked failed.`);
        return { status: 'failed', trade: updated || pendingTrade };
    }

    const conditionsMet = {
        ...cm,
        entryOrderId: String(found.orderId || cm.entryOrderId || ''),
        ...(tradeId ? { tradeId } : {}),
        ...(protectionIds ? { protectionIds } : {}),
        adoptedByLookup: true,
    };
    const updated = await BotTrade.findOneAndUpdate(
        { _id: pendingTrade._id, status: 'pending' },
        {
            $set: {
                status: 'open',
                entryPrice, sl, tp,
                quantity: qty, units: isForex ? qty : 0,
                conditionsMet,
            },
        },
        { new: true },
    ).catch(() => null);
    if (!updated) return { status: 'pending', trade: pendingTrade }; // another tick resolved it first
    say('trade', `${symbol} ${dir} entry recorded from the exchange fill @ ${entryPrice} by client id ${cid} — no second order placed.`);
    emit(userId, 'strategy:order_placed', { symbol, side: dir, entry: entryPrice, sl, tp, leverage: pendingTrade.leverage, adopted: true });
    return { status: 'open', trade: updated };
}

async function reconcilePendingEntries(userId, store, strategyId) {
    if (!store) return { checked: 0, resolved: 0 };
    const pending = await BotTrade.find({ userId, strategyId: String(strategyId), status: 'pending' }).limit(20).lean().catch(() => []);
    let resolved = 0;
    for (const trade of pending || []) {
        const cm = trade.conditionsMet || {};
        const out = await reconcilePendingEntryTrade(userId, trade, store, {
            actions: Array.isArray(cm.protectionActions) ? cm.protectionActions : [],
            atr: Number(cm.pendingAtr) || 0,
        }).catch(() => null);
        if (out && out.status !== 'pending') resolved += 1;
    }
    return { checked: (pending || []).length, resolved };
}

// ── Per-coin indicators ──────────────────────────────────────
// _debugFirstScan tracks whether the one-time indicator debug log has fired
const _debugFirstScan = new Set();

async function calcIndicators(symbol, timeframe, emaPeriods, smaPeriods, mtfTimeframes = [], indicatorParams = {}, candlesFetcher = fetchCandles, cachePrefix = '') {
    // Fetch from the execution market with +1 candle so we can safely drop the
    // last open candle via slice(0, -1).
    const [cRaw, c1hRaw, c4hRaw] = await Promise.all([
        candlesFetcher(symbol, timeframe, 1200),
        candlesFetcher(symbol, '1h', 201),
        candlesFetcher(symbol, '4h', 201),
    ]);

    // Always drop last (currently open) candle — matches scanner behavior
    const candles  = cRaw.slice(0, -1);
    const c1h      = c1hRaw.slice(0, -1);
    const c4h      = c4hRaw.slice(0, -1);

    const closes = candles.map(c => c.close);

    const ip = {
        rsiPeriod: 14,
        atrPeriod: 14,
        stochKPeriod: 14,
        stochDPeriod: 3,
        bbPeriod: 20,
        bbStdDev: 2,
        adxPeriod: 14,
        supertrendPeriod: 10,
        supertrendMultiplier: 3,
        ichimokuTenkan: 9,
        ichimokuKijun: 26,
        ichimokuSenkouB: 52,
        vwapPeriod: 20,
        stochRsiRsiPeriod: 14,
        stochRsiStochPeriod: 14,
        stochRsiKPeriod: 3,
        stochRsiDPeriod: 3,
        cciPeriod: 20,
        williamsPeriod: 14,
        mfiPeriod: 14,
        obvEmaPeriod: 20,
        psarStep: 0.02,
        psarMax: 0.2,
        ...indicatorParams,
    };

    const rsi    = calcRSI(closes, ip.rsiPeriod);
    const prevRsi = calcRSI(closes.slice(0, -1), ip.rsiPeriod);
    const macd   = calcMACD(closes, ip.macdFast ?? 12, ip.macdSlow ?? 26, ip.macdSignal ?? 9);
    const atr    = calcATR(candles, ip.atrPeriod);
    // BOT-30: precompute ATR for every period the strategy uses (ATR condition
    // blocks and Enter Position ATR stops/targets) so each block reads its own
    // series instead of whichever period happened to be assigned last.
    const atrByPeriod = {};
    const defaultAtrPeriod = Math.max(1, Math.round(Number(ip.atrPeriod) || 14));
    atrByPeriod[defaultAtrPeriod] = atr;
    for (const raw of (Array.isArray(ip.atrPeriods) ? ip.atrPeriods : [])) {
        const period = Math.max(1, Math.round(Number(raw) || 14));
        if (atrByPeriod[period] === undefined) atrByPeriod[period] = calcATR(candles, period);
    }
    const price  = closes[closes.length - 1] ?? 0;
    const stoch  = calcStochastic(candles, ip.stochKPeriod, ip.stochDPeriod);
    const bb     = calcBollingerBands(closes, ip.bbPeriod, ip.bbStdDev);
    const volumeRatio = calcVolumeRatio(candles);

    const adx        = calcADX(candles, ip.adxPeriod);
    const supertrend = calcSupertrend(candles, ip.supertrendPeriod, ip.supertrendMultiplier);
    const ichimoku   = calcIchimoku(candles, ip.ichimokuTenkan, ip.ichimokuKijun, ip.ichimokuSenkouB);
    const vwap       = calcVWAP(candles, ip.vwapPeriod);
    const stochRsi   = calcStochRSI(candles, ip.stochRsiRsiPeriod, ip.stochRsiStochPeriod, ip.stochRsiKPeriod, ip.stochRsiDPeriod);
    const cci        = calcCCI(candles, ip.cciPeriod);
    const williamsR  = calcWilliamsR(candles, ip.williamsPeriod);
    const mfi        = calcMFI(candles, ip.mfiPeriod);
    const obv        = calcOBV(candles, ip.obvEmaPeriod);
    const psar       = calcPSAR(candles, ip.psarStep, ip.psarMax);

    // STRAT-01/07: warmup MAs are null; prev values enable cross events.
    const emas = {}; const emasPrev = {};
    for (const p of emaPeriods) {
        const ser = calcEMASeries(closes, p);
        emas[p] = closes.length >= p ? ser[ser.length - 1] : null;
        emasPrev[p] = closes.length - 1 >= p ? ser[ser.length - 2] : null;
    }
    const smas = {}; const smasPrev = {};
    for (const p of smaPeriods) {
        const ser = calcSMASeries(closes, p);
        smas[p] = ser[ser.length - 1] ?? null;
        smasPrev[p] = ser[ser.length - 2] ?? null;
    }

    // MTF trend — fetched with per-timeframe caching
    const trendMtf = {};
    if (mtfTimeframes.length > 0) {
        await Promise.all(mtfTimeframes.map(async tf => {
            const trend = await getMtfTrend(symbol, tf, candlesFetcher, cachePrefix);
            trendMtf[tf] = trend;
            trendMtf[normalizeTimeframe(tf)] = trend;
        }));
    }

    return {
        symbol, price, rsi, prevRsi, macd, atr, atrByPeriod, volumeRatio, emas, emasPrev, smas, smasPrev, stoch, bb,
        adx, supertrend, ichimoku, vwap, stochRsi, cci, williamsR, mfi, obv, psar,
        indicatorParams: ip,
        trend4h:  getTrend(c4h),
        trend1h:  getTrend(c1h),
        trendMtf,
        candles5m: candles,
    };
}

// VERIFY-C1: branch + per-block (filter/exit/condition) timeframes plus the
// primary can legitimately exceed the old cap of 3; 8 is the validated max
// (blockRegistry rejects strategies needing more distinct timeframes).
const MAX_SIGNAL_TIMEFRAMES = 8;

// Precompute one indicator set per signal timeframe.
async function calcIndicatorsForTimeframes(symbol, timeframes, emaPeriods, smaPeriods, mtfTimeframes = [], indicatorParams = {}, candlesFetcher = fetchCandles, cachePrefix = '') {
    const list = [...new Set((timeframes || []).filter(Boolean).map((tf) => normalizeTimeframe(tf)))].slice(0, MAX_SIGNAL_TIMEFRAMES);
    if (!list.length) list.push('5m');
    const entries = await Promise.all(list.map(async (timeframe) => [
        timeframe,
        await calcIndicators(symbol, timeframe, emaPeriods, smaPeriods, mtfTimeframes, indicatorParams, candlesFetcher, cachePrefix),
    ]));
    return Object.fromEntries(entries);
}

function getNeededPeriods(allBlocks) {
    const emaPeriods   = new Set();
    const smaPeriods   = new Set();
    const mtfTimeframes = new Set();
    // RSI is recursive, so every period used by a block needs a full-history
    // series. indicatorParams can only hold one default, so keep the full set.
    const rsiPeriods   = new Set();
    // BOT-30: every distinct ATR period used by ATR blocks or Enter Position ATR
    // stops/targets is precomputed, so blocks with different periods never collide.
    const atrPeriods   = new Set();
    const indicatorParams = {};
    for (const b of allBlocks) {
        if (b.type === 'RSI' || b.type === 'RSI_CROSS') {
            const period = +(b.params.period ?? 14);
            indicatorParams.rsiPeriod = period;
            rsiPeriods.add(period);
        }
        if (b.type === 'MACD_CROSS' || b.type === 'MACD_HIST') {
            indicatorParams.macdFast = +(b.params.fastPeriod ?? 12);
            indicatorParams.macdSlow = +(b.params.slowPeriod ?? 26);
            indicatorParams.macdSignal = +(b.params.signalPeriod ?? 9);
        }
        if (b.type === 'ATR' || b.type === 'ATR_FILTER') {
            const period = Math.max(1, Math.round(Number(b.params.period ?? 14) || 14));
            atrPeriods.add(period);
            indicatorParams.atrPeriod = period;
        }
        if (b.type === 'ENTER_POSITION' && (b.params?.stopMode === 'atr' || b.params?.tpMode === 'atr')) {
            const period = Math.max(1, Math.round(Number(b.params.atrPeriod ?? 20) || 20));
            atrPeriods.add(period);
            indicatorParams.atrPeriod = period;
        }
        if (b.type === 'BB') {
            indicatorParams.bbPeriod = +(b.params.period ?? 20);
            // Keep the snapshot's std-dev multiplier in sync with the block so a
            // custom mult (e.g. 2.5σ) also uses the precomputed snapshot path.
            const bbMult = Number(b.params.mult);
            indicatorParams.bbStdDev = Number.isFinite(bbMult) && bbMult > 0 ? bbMult : 2;
        }
        if (b.type === 'STOCHASTIC') {
            indicatorParams.stochKPeriod = +(b.params.kPeriod ?? 14);
            indicatorParams.stochDPeriod = +(b.params.dPeriod ?? 3);
        }
        if (b.type === 'ADX' || b.type === 'DMI') indicatorParams.adxPeriod = +(b.params.period ?? 14);
        if (b.type === 'SUPERTREND') {
            indicatorParams.supertrendPeriod = +(b.params.period ?? 10);
            indicatorParams.supertrendMultiplier = +(b.params.multiplier ?? 3);
        }
        if (b.type === 'ICHIMOKU') {
            indicatorParams.ichimokuTenkan = +(b.params.tenkan ?? 9);
            indicatorParams.ichimokuKijun = +(b.params.kijun ?? 26);
            indicatorParams.ichimokuSenkouB = +(b.params.senkouB ?? 52);
        }
        if (b.type === 'VWAP') indicatorParams.vwapPeriod = +(b.params.period ?? 20);
        if (b.type === 'STOCH_RSI') {
            indicatorParams.stochRsiRsiPeriod = +(b.params.rsiPeriod ?? 14);
            indicatorParams.stochRsiStochPeriod = +(b.params.stochPeriod ?? 14);
            indicatorParams.stochRsiKPeriod = +(b.params.kPeriod ?? 3);
            indicatorParams.stochRsiDPeriod = +(b.params.dPeriod ?? 3);
        }
        if (b.type === 'CCI') indicatorParams.cciPeriod = +(b.params.period ?? 20);
        if (b.type === 'WILLIAMS_R') indicatorParams.williamsPeriod = +(b.params.period ?? 14);
        if (b.type === 'MFI') indicatorParams.mfiPeriod = +(b.params.period ?? 14);
        if (b.type === 'OBV') indicatorParams.obvEmaPeriod = +(b.params.emaPeriod ?? 20);
        if (b.type === 'PSAR') {
            indicatorParams.psarStep = +(b.params.step ?? 0.02);
            indicatorParams.psarMax = +(b.params.max ?? 0.2);
        }
        if (b.type === 'EMA_CROSS' || b.type === 'MA_CROSS') {
            const maType = b.params.maType || 'EMA';
            const fp = +(b.params.fastPeriod ?? 12);
            const sp = +(b.params.slowPeriod ?? 26);
            if (maType === 'SMA') { smaPeriods.add(fp); smaPeriods.add(sp); }
            else { emaPeriods.add(fp); emaPeriods.add(sp); }
        }
        if (b.type === 'PRICE_EMA' || b.type === 'PRICE_MA') {
            const maType = b.params.maType || 'EMA';
            const p = +(b.params.period ?? 200);
            if (maType === 'SMA') smaPeriods.add(p);
            else emaPeriods.add(p);
        }
        if (b.type === 'TREND_MTF' && b.params.timeframe) mtfTimeframes.add(b.params.timeframe);
        if (b.type === 'TREND_ALIGN') {
            if (b.params.tfA) mtfTimeframes.add(b.params.tfA);
            if (b.params.tfB) mtfTimeframes.add(b.params.tfB);
        }
    }
    if (atrPeriods.size) indicatorParams.atrPeriods = [...atrPeriods];
    return {
        emaPeriods: [...emaPeriods],
        smaPeriods: [...smaPeriods],
        mtfTimeframes: [...mtfTimeframes],
        rsiPeriods: [...rsiPeriods],
        atrPeriods: [...atrPeriods],
        indicatorParams,
    };
}

function getSLBlock(actions) { return actions.find(b => b.type === 'STOP_LOSS'); }
function getTPBlock(actions) { return actions.find(b => b.type === 'TAKE_PROFIT'); }

// BOT-30: the ATR that belongs to THIS entry's own blocks (its atrPeriod), not
// whichever ATR period happened to be precomputed last for the whole strategy.
function resolveEntryAtr(actions, ind) {
    const entryBlock = getEntryBlock(actions);
    const p = entryBlock?.params || {};
    const usesOwnAtr = entryBlock?.type === 'ENTER_POSITION' && (p.stopMode === 'atr' || p.tpMode === 'atr');
    const period = Math.max(1, Math.round(Number(p.atrPeriod ?? 20) || 20));
    if (usesOwnAtr && ind?.atrByPeriod && ind.atrByPeriod[period] != null) {
        const value = Number(ind.atrByPeriod[period]);
        if (Number.isFinite(value)) return value;
    }
    return Number(ind?.atr) || 0;
}

async function getBybitPositions(store) {
    if (!store?.apiKey) return [];
    // Let errors propagate to callers so they can handle grace-fully
    // instead of silently returning [] on failure (which hides bugs).
    const res = await bybitRequest(
        store.apiKey, store.apiSecret, store.env,
        'GET', '/v5/position/list', { category: 'linear', settleCoin: 'USDT' }
    );
    return (res?.result?.list || []).filter(p => +p.size > 0);
}

// Resolve SL/TP to absolute prices. Kept pure so it can be tested without
// touching Bybit. "signal" blocks use levels supplied by the TradingView alert.
// Enter Position blocks define risk as a PnL amount, so they need the final
// quantity to translate USDT into a price distance.
function resolveProtection(side, price, atr, actions, signal = null, qty = null) {
    const entryBlock = getEntryBlock(actions);
    if (entryBlock?.type === 'ENTER_POSITION') {
        const size = Number(qty);
        const p = entryBlock.params || {};
        const stopMode = p.stopMode || 'pnl';
        const tpMode = p.tpMode || 'pnl';
        const slPctRaw = Number(p.slPct);
        const slPct = Math.min(50, Math.max(0.01, Number.isFinite(slPctRaw) && slPctRaw > 0 ? slPctRaw : 1));
        let slDist = null;
        if (stopMode === 'atr') {
            const mult = Math.max(0.1, Number(p.atrMult) || 2);
            if (atr > 0) slDist = atr * mult;
        } else if (stopMode === 'percent') {
            slDist = price * slPct / 100;
        } else if (p.sizeType === 'risk_pct') {
            // Risk-based sizing needs a price-based stop distance; fixed-PnL
            // stops depend on qty and would be circular, so use the stop %.
            slDist = price * slPct / 100;
        } else {
            const slPnl = Math.max(0, Number(p.slPnl) || 0);
            slDist = size > 0 && slPnl > 0 ? slPnl / size : null;
        }
        let tpDist = null;
        if (tpMode === 'rr') {
            const rr = Math.max(0.1, Number(p.tpRr) || 2);
            if (slDist != null) tpDist = slDist * rr;
        } else if (tpMode === 'atr') {
            const mult = Math.max(0.1, Number(p.tpAtrMult) || 2);
            if (atr > 0) tpDist = atr * mult;
        } else {
            const tpPnl = Math.max(0, Number(p.tpPnl) || 0);
            tpDist = size > 0 && tpPnl > 0 ? tpPnl / size : null;
        }
        // BOT-37: explicit SL/TP levels from the TradingView alert are
        // honoured (they override the block's computed levels); wrong-side
        // levels are rejected by assertProtectionPlan, never silently used.
        // Signal qty/price are intentionally NOT honoured — strategy sizing
        // and live entry price always win (documented in the webhook UI).
        const signalSl = Number(signal?.sl) > 0 ? Number(signal.sl) : null;
        const signalTp = Number(signal?.tp) > 0 ? Number(signal.tp) : null;
        return {
            sl: signalSl != null ? signalSl : (slDist != null ? (side === 'Buy' ? price - slDist : price + slDist) : null),
            tp: signalTp != null ? signalTp : (tpDist != null ? (side === 'Buy' ? price + tpDist : price - tpDist) : null),
        };
    }

    const slBlock = getSLBlock(actions);
    const tpBlock = getTPBlock(actions);

    // Two-pass SL/TP calculation to handle RR dependencies
    let slDist = null, tpDist = null;

    // Explicit levels from the TradingView alert ("signal" SL/TP type).
    // Only accept levels on the correct side of the entry.
    const signalSl = Number.isFinite(Number(signal?.sl)) ? Number(signal.sl) : null;
    const signalTp = Number.isFinite(Number(signal?.tp)) ? Number(signal.tp) : null;
    let slFromSignal = null, tpFromSignal = null;
    if (slBlock?.params.type === 'signal' && signalSl != null && (side === 'Buy' ? signalSl < price : signalSl > price)) {
        slFromSignal = signalSl;
        slDist = Math.abs(price - signalSl);
    }
    if (tpBlock?.params.type === 'signal' && signalTp != null && (side === 'Buy' ? signalTp > price : signalTp < price)) {
        tpFromSignal = signalTp;
        tpDist = Math.abs(price - signalTp);
    }

    // First pass: point-offset values
    if (slBlock && slBlock.params.type === 'points') slDist = +(slBlock.params.value ?? 0.5);
    if (tpBlock && tpBlock.params.type === 'points') tpDist = +(tpBlock.params.value ?? 1.0);

    // Second pass: RR-based using already-known distance
    if (slBlock && slBlock.params.type === 'rr' && tpDist != null) slDist = tpDist / +(slBlock.params.value ?? 2);
    if (tpBlock && tpBlock.params.type === 'rr' && slDist != null) tpDist = slDist * +(tpBlock.params.value ?? 2);

    // Third pass: break circular RR (both set to rr with no anchor) — use ATR as base
    if (slBlock && slDist == null && atr > 0) slDist = atr;
    if (tpBlock && tpDist == null && slDist != null && tpBlock.params.type === 'rr') tpDist = slDist * +(tpBlock.params.value ?? 2);
    if (slBlock && slDist == null && tpDist != null && slBlock.params.type === 'rr') slDist = tpDist / +(slBlock.params.value ?? 2);

    // Only use the alert's levels when the matching block asked for them.
    const sl = slBlock?.params.type === 'signal' && slFromSignal != null
        ? slFromSignal
        : (slDist != null ? (side === 'Buy' ? price - slDist : price + slDist) : null);
    const tp = tpBlock?.params.type === 'signal' && tpFromSignal != null
        ? tpFromSignal
        : (tpDist != null ? (side === 'Buy' ? price + tpDist : price - tpDist) : null);

    return { sl, tp };
}

// BOT-18: validate the protection plan BEFORE the entry order is sent. Rejects
// invalid settings (stop % outside 0–100, ATR unavailable, non-finite/negative
// levels, SL/TP on the wrong side of the entry price) and, for leveraged entries
// (crypto leverage > 1 or margin-traded forex), a missing stop-loss unless the
// strategy explicitly opts out with `allowNoStop: true` on the Enter Position block.
function assertProtectionPlan({ side, price, atr = 0, actions = [], signal = null, qty = null, leverage = 1, venue = 'crypto' }) {
    const isBuy = String(side).toLowerCase() === 'buy';
    const entryBlock = getEntryBlock(actions);
    const p = entryBlock?.type === 'ENTER_POSITION' ? (entryBlock.params || {}) : {};
    if (entryBlock?.type === 'ENTER_POSITION') {
        const usesPercentStop = p.stopMode === 'percent' || p.sizeType === 'risk_pct';
        if (usesPercentStop && p.slPct !== undefined && p.slPct !== null && p.slPct !== '') {
            const slPct = Number(p.slPct);
            if (!Number.isFinite(slPct) || slPct <= 0 || slPct >= 100) {
                throw new Error(`Stop-loss ${p.slPct}% is invalid: it must be greater than 0% and below 100% of the entry price. Entry rejected.`);
            }
        }
        if (p.stopMode === 'atr') {
            if (!(Number(atr) > 0)) throw new Error('ATR is unavailable on this candle, so the ATR stop-loss cannot be placed. Entry rejected — use a percentage stop or try again.');
            const mult = Number(p.atrMult);
            if (p.atrMult !== undefined && p.atrMult !== null && p.atrMult !== '' && (!Number.isFinite(mult) || mult <= 0)) {
                throw new Error('ATR stop-loss multiplier must be a positive number. Entry rejected.');
            }
        }
        if (p.tpMode === 'atr') {
            if (!(Number(atr) > 0)) throw new Error('ATR is unavailable on this candle, so the ATR take-profit cannot be placed. Entry rejected.');
            const tpMult = Number(p.tpAtrMult);
            if (p.tpAtrMult !== undefined && p.tpAtrMult !== null && p.tpAtrMult !== '' && (!Number.isFinite(tpMult) || tpMult <= 0)) {
                throw new Error('ATR take-profit multiplier must be a positive number. Entry rejected.');
            }
        }
        if (p.tpMode === 'rr') {
            const rr = Number(p.tpRr);
            if (p.tpRr !== undefined && p.tpRr !== null && p.tpRr !== '' && (!Number.isFinite(rr) || rr <= 0)) {
                throw new Error('Risk:reward ratio must be a positive number. Entry rejected.');
            }
        }
    }
    const { sl, tp } = resolveProtection(side, price, atr, actions, signal, qty);
    const check = (label, level, wantBelow) => {
        if (level == null) return;
        const n = Number(level);
        if (!Number.isFinite(n) || n <= 0) throw new Error(`${label} price ${level} is invalid (must be a positive number). Entry rejected.`);
        if (wantBelow ? !(n < price) : !(n > price)) {
            throw new Error(`${label} (${n}) is on the wrong side of the entry price (${price}). Entry rejected.`);
        }
    };
    check('Stop-loss', sl, isBuy);
    check('Take-profit', tp, !isBuy);
    const leveraged = venue === 'forex' || (Number(leverage) || 1) > 1;
    if (sl == null && leveraged && p.allowNoStop !== true) {
        const how = venue === 'forex' ? 'Forex entries are margin-traded' : `Leveraged entries (${Number(leverage) || 1}x)`;
        throw new Error(`${how} and require a stop-loss. Add a stop-loss, or explicitly enable "Allow entry without a stop-loss" on the Enter Position block. Entry rejected.`);
    }
    return { sl, tp };
}

// Forex (OANDA live + demo) counterpart: same validation on the forexMath plan.
function assertForexProtectionPlan({ entryBlock, atr = 0, protection, side, entryPrice }) {
    const p = entryBlock?.params || {};
    const isBuy = String(side).toLowerCase() === 'buy';
    if (p.stopMode === 'atr' && !(Number(atr) > 0)) throw new Error('ATR is unavailable on this candle, so the ATR stop-loss cannot be placed. Entry rejected.');
    if (p.tpMode === 'atr' && !(Number(atr) > 0)) throw new Error('ATR is unavailable on this candle, so the ATR take-profit cannot be placed. Entry rejected.');
    if ((p.stopMode === 'percent' || p.sizeType === 'risk_pct') && p.slPct !== undefined && p.slPct !== null && p.slPct !== '') {
        const slPct = Number(p.slPct);
        if (!Number.isFinite(slPct) || slPct <= 0 || slPct >= 100) {
            throw new Error(`Stop-loss ${p.slPct}% is invalid: it must be greater than 0% and below 100% of the entry price. Entry rejected.`);
        }
    }
    const sl = protection?.sl;
    const tp = protection?.tp;
    if (sl != null && !(Number.isFinite(Number(sl)) && Number(sl) > 0 && (isBuy ? Number(sl) < entryPrice : Number(sl) > entryPrice))) {
        throw new Error('Stop-loss is invalid or on the wrong side of the entry price. Entry rejected.');
    }
    if (tp != null && !(Number.isFinite(Number(tp)) && Number(tp) > 0 && (isBuy ? Number(tp) > entryPrice : Number(tp) < entryPrice))) {
        throw new Error('Take-profit is invalid or on the wrong side of the entry price. Entry rejected.');
    }
    if (sl == null && p.allowNoStop !== true) {
        throw new Error('Forex entries are margin-traded and require a stop-loss. Add a stop-loss, or explicitly enable "Allow entry without a stop-loss" on the Enter Position block. Entry rejected.');
    }
    return { sl, tp };
}

// Position-size maths, kept pure for tests. `fixed_usdt` spends a fixed
// notional; `pct_capital` spends a percentage of the supplied balance.
function calculateQuantity(sizeBlock, price, balance = null) {
    if (!(price > 0)) return 0.01;
    if (!sizeBlock) return 0.01;

    const type = sizeBlock.params.type || 'pct_capital';
    const value = +(sizeBlock.params.value ?? 1);
    let qty;
    if (type === 'USDT' || type === 'fixed_usdt') {
        qty = value / price;
    } else if (balance != null) {
        qty = (balance * value / 100) / price;
    } else {
        // BOT-31: percentage-of-capital sizing without a known balance must never
        // invent a default quantity — return 0 so the caller refuses the order.
        return 0;
    }
    return Number.isFinite(qty) && qty > 0 ? parseFloat(qty.toFixed(6)) : 0;
}

// Quantity for the new Enter Position block (margin × leverage), falling back
// to the legacy Position Size block when a strategy still uses one.
function calculateEntryQuantity(entryBlock, price, balance = null, atr = 0) {
    if (!(price > 0)) return 0.01;
    if (!entryBlock) return 0.01;
    if (entryBlock.type !== 'ENTER_POSITION') return calculateQuantity(entryBlock, price, balance);

    const p = entryBlock.params || {};
    const value = Math.max(0, Number(p.sizeValue) || 0);
    const leverage = getEntryLeverage(entryBlock);
    if (p.sizeType === 'risk_pct') {
        if (!(balance > 0) || !(value > 0)) return 0;
        const slPctRaw = Number(p.slPct);
        const slPct = Math.min(50, Math.max(0.01, Number.isFinite(slPctRaw) && slPctRaw > 0 ? slPctRaw : 1));
        let stopDist;
        if (p.stopMode === 'atr') {
            const atrMult = Math.max(0.1, Number(p.atrMult) || 2);
            stopDist = atr > 0 ? atr * atrMult : 0;
        } else {
            stopDist = price * slPct / 100;
        }
        if (!(stopDist > 0) || !Number.isFinite(stopDist)) return 0;
        let qty = (balance * value / 100) / stopDist;
        const maxNotional = balance * leverage;
        if (qty * price > maxNotional) qty = maxNotional / price;
        return Number.isFinite(qty) && qty > 0 ? parseFloat(qty.toFixed(8)) : 0;
    }
    let margin;
    if (p.sizeType === 'fixed_usdt') {
        margin = value;
    } else if (balance != null) {
        margin = balance * value / 100;
    } else {
        // BOT-31: percentage sizing needs a known balance — never invent a size.
        return 0;
    }
    if (balance != null && balance > 0) margin = Math.min(margin, balance);
    const qty = (margin * leverage) / price;
    return Number.isFinite(qty) && qty > 0 ? parseFloat(qty.toFixed(6)) : 0;
}

// ── Exchange leverage ───────────────────────────────────────
async function setBinanceLeverage(store, symbol, leverage, notional = 0) {
    // BOT-19: refuse to change leverage under an open position (it would move
    // that position's liquidation price), respect the symbol bracket, and
    // verify/report the margin mode instead of silently inheriting it.
    const value = leverageGuard.normalizeLeverage(leverage);
    const rows = await binanceSigned(store, 'GET', '/fapi/v2/positionRisk', { symbol });
    const plan = leverageGuard.planLeverageChange(rows, symbol, value);
    if (plan.action === 'noop') return { changed: false, leverage: value, marginType: plan.marginType };
    const brackets = await binanceSigned(store, 'GET', '/fapi/v1/leverageBracket', { symbol });
    const max = leverageGuard.bracketMaxLeverage(brackets, symbol, Number(notional) || 0);
    if (max == null) throw new Error(`Could not verify the Binance leverage bracket for ${symbol} — no order was placed.`);
    if (value > max) throw new Error(`Leverage ${value}x exceeds the Binance bracket maximum of ${max}x for ${symbol} at this order size. Lower the strategy leverage — no order was placed.`);
    await binanceSigned(store, 'POST', '/fapi/v1/leverage', {
        symbol,
        leverage: String(value),
    });
    return { changed: true, leverage: value, marginType: plan.marginType, bracketMax: max };
}

async function setBybitLeverage(store, symbol, leverage) {
    const value = leverageGuard.normalizeLeverage(leverage);
    // BOT-19 (legacy Bybit): same rule — never re-leverage an open position.
    const open = (await getBybitPositions(store)).filter(
        (p) => String(p.symbol || '').toUpperCase() === String(symbol || '').toUpperCase() && Number(p.size) > 0,
    );
    if (open.length) {
        const current = [...new Set(open.map((p) => Number(p.leverage)).filter((v) => Number.isFinite(v) && v > 0))];
        if (!(current.length === 1 && current[0] === value)) {
            throw new Error(`Refusing to change ${symbol} leverage to ${value}x: an open Bybit position already exists at ${current.length ? current.join('/') : 'unknown'}x. Close it first, or match its leverage — no order was placed.`);
        }
        return { changed: false, leverage: value };
    }
    const res = await bybitRequest(
        store.apiKey, store.apiSecret, store.env,
        'POST', '/v5/position/set-leverage',
        { category: 'linear', symbol, buyLeverage: String(value), sellLeverage: String(value) }
    );
    // 110043 = leverage not modified (already set to this value).
    if (res.retCode !== 0 && res.retCode !== 110043) {
        throw new Error(res.retMsg || 'Could not set leverage');
    }
}

// ── Binance USDT-M order placement ──────────────────────────
function isDuplicateClientOrderId(error) {
    const msg = String(error?.message || '');
    const code = Number(error?.code);
    return code === -4116 || code === -2010 || code === 10001 || /duplicate.*(client|order)|client.*(order)?id.*(already|duplicate|used)/i.test(msg);
}

// BOT-02: deterministic client order id for one intended strategy entry
// (strategy + symbol + signal candle + direction). Retries reuse it so the
// exchange can recognise the original order instead of opening a second one.
function entryClientOrderId(strategyId, symbol, signalCandleTime, dir) {
    const sid = String(strategyId || '').replace(/[^a-zA-Z0-9]/g, '').slice(-8) || 'strategy';
    const sym = String(symbol || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase().slice(0, 8) || 'sym';
    const t = Number(signalCandleTime) > 0
        ? Number(signalCandleTime).toString(36)
        : Date.now().toString(36);
    return `sb-${sid}-${sym}-${t}-${String(dir).toUpperCase() === 'SHORT' ? 's' : 'l'}`.slice(0, 36);
}

// BOT-03: cancel only Algo protection orders this bot created (their ids are
// recorded on the BotTrade). Never sweeps the symbol's other orders.
async function cancelBinanceProtectionIds(store, symbol, protectionIds) {
    const ids = [];
    if (protectionIds && typeof protectionIds === 'object') {
        for (const key of ['slAlgoId', 'tpAlgoId']) {
            if (protectionIds[key]) ids.push(String(protectionIds[key]));
        }
    }
    for (const algoId of ids) {
        try { await binanceSigned(store, 'DELETE', '/fapi/v1/algoOrder', { symbol, algoId }); } catch (_) { /* already terminal */ }
    }
    return ids.length;
}

// BOT-03: close only the quantity this bot owns on a Binance symbol — a
// quantity-bearing reduce-only MARKET order (hedge mode: the leg's positionSide).
// Never a symbol-wide flatten or closePosition order. Returns closed:false when
// the bot's own leg is no longer on the exchange (e.g. its TP/SL already filled).
async function closeBinanceOwnQuantity(store, symbol, { side, qty, dual = null, positionSide = null } = {}) {
    const isLong = /^(long|buy)$/i.test(String(side || ''));
    const legSide = isLong ? 'Buy' : 'Sell';
    let positions;
    try {
        positions = await getBinancePositions(store);
    } catch (error) {
        throw new Error(`Could not read the Binance position before closing: ${error.message}`);
    }
    const mine = (positions || []).find((p) => (
        String(p.symbol).toUpperCase() === String(symbol).toUpperCase() && p.side === legSide
    ));
    if (!mine || !(Number(mine.size) > 0)) {
        return { closed: false, qty: 0, price: await getLastPrice(symbol, store) };
    }
    const filters = await binanceApi.getExchangeFilters(symbol, store.testnet !== false);
    const wanted = Number(qty) > 0 ? Math.min(Number(qty), Number(mine.size)) : Number(mine.size);
    const closeQty = Number(binanceApi.roundDownToStep(wanted, filters.stepSize));
    if (!(closeQty > 0)) throw new Error('Nothing to close: the bot quantity is below the exchange lot size.');
    const isDual = dual == null ? await binancePositionMode(store) : Boolean(dual);
    const params = {
        symbol,
        side: isLong ? 'SELL' : 'BUY',
        type: 'MARKET',
        quantity: String(closeQty),
        newOrderRespType: 'RESULT',
    };
    if (isDual) params.positionSide = positionSide || (isLong ? 'LONG' : 'SHORT');
    else params.reduceOnly = 'true';
    const order = await binanceSigned(store, 'POST', '/fapi/v1/order', params);
    const detail = await binanceSigned(store, 'GET', '/fapi/v1/order', { symbol, orderId: order.orderId }).catch(() => order);
    // DASH-07/TERM-04: verify the executed quantity. A MARKET order with fewer fills
    // than requested is a PARTIAL close: report it and leave protection in place.
    const executedRaw = Number(detail.executedQty ?? order.executedQty);
    const executed = Number.isFinite(executedRaw) && executedRaw > 0 ? Math.min(executedRaw, closeQty) : closeQty;
    const fullyClosed = executed >= closeQty - Math.max(1e-12, closeQty * 1e-9);
    return {
        closed: fullyClosed,
        partial: !fullyClosed,
        orderId: order.orderId || null,
        qty: executed,
        requestedQty: closeQty,
        price: Number(detail.avgPrice) || Number(order.avgPrice) || await getLastPrice(symbol, store),
    };
}

// BOT-03: sized, reduce-only Binance protection for this bot's own quantity.
// Returns the Algo ids so the trade can cancel exactly these orders later.
async function placeBinanceProtection(store, { symbol, side, qty, dual, sl = null, tp = null, filters = null } = {}) {
    const f = filters || await binanceApi.getExchangeFilters(symbol, store.testnet !== false);
    const positionSide = dual ? (side === 'Buy' ? 'LONG' : 'SHORT') : undefined;
    const protection = [];
    const protectionIds = { slAlgoId: '', tpAlgoId: '' };
    const placeProtection = (type, triggerPrice) => {
        const params = {
            algoType: 'CONDITIONAL',
            symbol,
            side: side === 'Buy' ? 'SELL' : 'BUY',
            type,
            // BOT-55: side-aware trigger rounding — a long's SL/TP triggers
            // round up, a short's round down; nearest-tick could move a stop
            // later than intended or a take-profit cheaper than intended.
            triggerPrice: side === 'Buy'
                ? binanceApi.roundUpToTick(triggerPrice, f.tickSize)
                : binanceApi.roundDownToTick(triggerPrice, f.tickSize),
            quantity: String(qty),
            workingType: 'MARK_PRICE',
        };
        // Hedge mode: positionSide selects the leg (already reduce-only, Binance
        // rejects reduceOnly there). One-way: explicit reduce-only, sized.
        if (positionSide) params.positionSide = positionSide;
        else params.reduceOnly = 'true';
        return binanceSigned(store, 'POST', '/fapi/v1/algoOrder', params);
    };
    try {
        if (sl != null) {
            const order = await placeProtection('STOP_MARKET', sl);
            protectionIds.slAlgoId = String(order?.algoId || '');
            protection.push({ type: 'SL', order });
        }
        if (tp != null) {
            const order = await placeProtection('TAKE_PROFIT_MARKET', tp);
            protectionIds.tpAlgoId = String(order?.algoId || '');
            protection.push({ type: 'TP', order });
        }
    } catch (error) {
        await cancelBinanceProtectionIds(store, symbol, protectionIds);
        throw error;
    }
    return { protection, protectionIds };
}

async function placeBinanceOrder(userId, symbol, side, price, atr, actions, store, signal = null, opts = {}) {
    // BOT-19: serialize entries per account+symbol so leverage setting and
    // order placement cannot race a concurrent entry on the same symbol.
    return leverageGuard.withSymbolLock(
        leverageGuard.accountSymbolKey(store?.apiKey || userId, symbol),
        () => placeBinanceOrderLocked(userId, symbol, side, price, atr, actions, store, signal, opts),
    );
}

async function placeBinanceOrderLocked(userId, symbol, side, price, atr, actions, store, signal = null, opts = {}) {
    const entryBlock = getEntryBlock(actions);
    const sizeSource = entryBlock || (actions || []).find((b) => b.type === 'POSITION_SIZE') || null;
    const leverage = getEntryLeverage(entryBlock);
    const filters = await binanceApi.getExchangeFilters(symbol, store.testnet !== false);
    const clientOrderId = opts.clientOrderId
        ? String(opts.clientOrderId).replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 36)
        : '';

    // BOT-31: the balance is required to size the order safely. If it cannot be
    // read, fail closed with a clear reason instead of guessing a quantity.
    let balance = 0;
    let balanceError = '';
    try {
        const account = await binanceSigned(store, 'GET', '/fapi/v2/account');
        balance = Number(account.availableBalance) || Number(account.totalWalletBalance) || 0;
    } catch (error) { balanceError = error.message; }
    if (balanceError) {
        throw new Error(`Could not read the Binance account balance to size the order — no order was placed (${balanceError}).`);
    }

    let qty = calculateEntryQuantity(sizeSource, price, balance, atr);
    qty = Number(binanceApi.roundDownToStep(qty, filters.stepSize));
    if (!(qty > 0) || qty < filters.minQty || qty * price < filters.minNotional) {
        throw new Error(
            `Binance order size is too small (qty ${qty}, min ${filters.minQty}, ` +
            `min notional ${filters.minNotional} USDT).`
        );
    }

    // BOT-18: validate the protection plan BEFORE any order (or leverage change) is sent.
    const { sl, tp } = assertProtectionPlan({ side, price, atr, actions, signal, qty, leverage, venue: 'crypto' });
    const slBlock = getSLBlock(actions);
    const tpBlock = getTPBlock(actions);
    const dual = await binancePositionMode(store);
    const positionSide = dual ? (side === 'Buy' ? 'LONG' : 'SHORT') : undefined;
    const closeOwn = () => closeBinanceOwnQuantity(store, symbol, {
        side: side === 'Buy' ? 'LONG' : 'SHORT', qty, dual, positionSide,
    }).catch(() => {});

    await setBinanceLeverage(store, symbol, leverage, qty * price);

    const entryParams = {
        symbol,
        side: side === 'Buy' ? 'BUY' : 'SELL',
        type: 'MARKET',
        quantity: String(qty),
        newOrderRespType: 'RESULT',
    };
    if (positionSide) entryParams.positionSide = positionSide;
    if (clientOrderId) entryParams.newClientOrderId = clientOrderId;

    let entry;
    try {
        entry = await binanceSigned(store, 'POST', '/fapi/v1/order', entryParams);
    } catch (error) {
        // BOT-02: the same client id already on the book means an earlier attempt
        // reached Binance — adopt that order instead of placing a second one.
        if (clientOrderId && isDuplicateClientOrderId(error)) {
            entry = await binanceSigned(store, 'GET', '/fapi/v1/order', { symbol, origClientOrderId: clientOrderId });
        } else throw error;
    }
    const detail = await binanceSigned(store, 'GET', '/fapi/v1/order', {
        symbol, orderId: entry.orderId,
    }).catch(() => entry);
    const fillPrice = Number(detail.avgPrice) || Number(entry.avgPrice) || price;

    // Keep the strategy's risk distance, but anchor it to the actual fill.
    let finalSl = null;
    let finalTp = null;
    if (sl != null) {
        finalSl = slBlock?.params.type === 'signal'
            ? sl
            : (side === 'Buy' ? fillPrice - Math.abs(price - sl) : fillPrice + Math.abs(price - sl));
    }
    if (tp != null) {
        finalTp = tpBlock?.params.type === 'signal'
            ? tp
            : (side === 'Buy' ? fillPrice + Math.abs(price - tp) : fillPrice - Math.abs(price - tp));
    }

    const invalidSl = finalSl != null && (side === 'Buy' ? finalSl >= fillPrice : finalSl <= fillPrice);
    const invalidTp = finalTp != null && (side === 'Buy' ? finalTp <= fillPrice : finalTp >= fillPrice);
    if (invalidSl || invalidTp) {
        await closeOwn();
        throw new Error('Binance SL/TP is on the wrong side of the fill price; the bot position was closed.');
    }

    let protection = [];
    let protectionIds = { slAlgoId: '', tpAlgoId: '' };
    try {
        ({ protection, protectionIds } = await placeBinanceProtection(store, {
            symbol, side, qty, dual, sl: finalSl, tp: finalTp, filters,
        }));
    } catch (error) {
        // Never leave an unprotected market position behind — close only the
        // quantity this bot just opened, not the whole symbol.
        await closeOwn();
        throw new Error(`Binance protection order failed; the bot position was closed. ${error.message}`);
    }

    return {
        orderId: entry.orderId,
        sl: finalSl,
        tp: finalTp,
        qty,
        entryPrice: fillPrice,
        leverage,
        protection,
        protectionIds,
        clientOrderId,
        positionSide: positionSide || '',
    };
}

async function getOandaQuoteRate(store, instrument, price, accountCurrency) {
    const direct = forexMath.selfQuoteToAccountRate({
        base: instrument.base, quote: instrument.quote, accountCurrency, price,
    });
    if (direct != null) return direct;
    const quote = String(instrument.quote || '').toUpperCase();
    const acct = String(accountCurrency || 'USD').toUpperCase();
    const candidates = [[`${quote}_${acct}`, 1], [`${acct}_${quote}`, -1]];
    for (const [candidate, mode] of candidates) {
        const inst = await instruments.getInstrument(candidate);
        if (!inst || inst.assetClass !== 'forex') continue;
        try {
            const tk = await forexData.getTicker(inst.symbol);
            if (tk.price > 0) return mode === 1 ? tk.price : 1 / tk.price;
        } catch (_) { /* try inverse */ }
    }
    throw new Error(`Could not resolve ${quote} → ${accountCurrency} conversion for ${instrument.symbol}. Connect an account in ${accountCurrency} or trade a pair quoted in ${accountCurrency}.`);
}

// OANDA forex entry: units are sized through forexMath (risk %, margin or
// fixed account-currency margin), with SL/TP resolved in price terms and sent
// as attached stopLossOnFill / takeProfitOnFill orders.
async function placeOandaOrder(userId, symbol, side, price, atr, actions, store, signal = null, opts = {}) {
    const inst = await instruments.getInstrument(symbol);
    if (!inst || inst.assetClass !== 'forex') throw new Error(`Unknown OANDA instrument ${symbol}.`);
    const entryBlock = getEntryBlock(actions);
    if (!entryBlock || entryBlock.type !== 'ENTER_POSITION') {
        throw new Error('Forex strategies require an Enter Position block (legacy crypto sizing blocks are not supported for OANDA).');
    }
    const account = await oanda.getAccountSummary(store);
    const currency = account.currency || store.currency || 'USD';
    const quoteRate = await getOandaQuoteRate(store, inst, price, currency);
    const sizing = forexMath.calculateForexPositionSize({
        entryBlock, price, atr, balance: account.equity || account.balance,
        instrument: inst, accountCurrency: currency, quoteToAccountRate: quoteRate,
    });
    if (!(sizing.units > 0)) throw new Error('Calculated OANDA order size is zero. Check position size, balance and stop settings.');
    if (Number.isFinite(account.marginAvailable) && account.marginAvailable > 0
        && sizing.marginRequired > account.marginAvailable + 0.01) {
        throw new Error(`Insufficient OANDA margin: needs ${sizing.marginRequired.toFixed(2)} ${currency}, ${account.marginAvailable.toFixed(2)} ${currency} available.`);
    }
    // BOT-18: validate the protection plan on the signal price BEFORE the market
    // order (rejects invalid stop %/ATR settings and a missing stop on margin-traded forex).
    const preProtection = forexMath.resolveForexProtection({
        side, price, atr, entryBlock, units: sizing.units, quoteToAccountRate: quoteRate,
    });
    assertForexProtectionPlan({ entryBlock, atr, protection: preProtection, side, entryPrice: price });

    // BOT-32: send the market order WITHOUT attached protection first, then
    // anchor SL/TP distances to the price the order actually filled at.
    // stopLossOnFill/takeProfitOnFill computed from the stale signal price put
    // the stop/target the wrong distance away whenever the market had moved.
    const result = await oanda.placeOrder(store, {
        symbol, side, type: 'MARKET', units: sizing.units, price: null, instrument: inst,
        // BOT-02: deterministic client id so a timeout retry can find this fill.
        clientOrderId: opts.clientOrderId || '',
    });
    if (!result.filled) throw new Error('OANDA did not fill the market order.');
    const fillPrice = Number(result.price) || 0;
    const tradeId = result.tradeId ? String(result.tradeId) : '';
    const closeUnprotected = async (why) => {
        // Fail closed: never leave a live position without its stop/target.
        try {
            if (tradeId) await oanda.closeTrade(store, tradeId, 'ALL');
            else await oanda.closePosition(store, symbol, { side });
        } catch (_) { /* the original reason is reported below */ }
        throw new Error(`${why}; the position was closed immediately.`);
    };
    if (!(fillPrice > 0)) await closeUnprotected('OANDA did not return a fill price to anchor protection on');

    const protection = forexMath.resolveForexProtection({
        side, price: fillPrice, atr, entryBlock, units: sizing.units, quoteToAccountRate: quoteRate,
    });
    // BOT-37: honour explicit alert SL/TP levels on forex too (validated
    // against the fill price below; wrong-side levels close the position).
    if (Number(signal?.sl) > 0) protection.sl = Number(signal.sl);
    if (Number(signal?.tp) > 0) protection.tp = Number(signal.tp);
    const isBuy = String(side).toLowerCase() === 'buy';
    if (protection.sl != null && (isBuy ? !(protection.sl < fillPrice) : !(protection.sl > fillPrice))) {
        await closeUnprotected('OANDA stop-loss resolved on the wrong side of the fill price');
    }
    if (protection.tp != null && (isBuy ? !(protection.tp > fillPrice) : !(protection.tp < fillPrice))) {
        await closeUnprotected('OANDA take-profit resolved on the wrong side of the fill price');
    }
    try {
        if (tradeId) {
            await oanda.setTradeProtection(store, tradeId, { sl: protection.sl, tp: protection.tp, symbol, instrument: inst });
        } else {
            // Fill response had no trade id: fall back to side-scoped trade protection.
            await oanda.setProtection(store, symbol, { sl: protection.sl, tp: protection.tp, side });
        }
    } catch (error) {
        await closeUnprotected(`OANDA protection order failed (${error.message})`);
    }

    return {
        orderId: result.orderId || '',
        tradeId,
        sl: protection.sl,
        tp: protection.tp,
        qty: sizing.units,
        units: sizing.units,
        entryPrice: fillPrice,
        leverage: 0,
        assetClass: 'forex',
        accountCurrency: currency,
        quoteToAccountRate: quoteRate,
    };
}

// ── Order placement ──────────────────────────────────────────
// Scanr demo order placement (paper). Reuses the same sizing / SL-TP logic as
// live orders and sends the result to the per-user demo broker.
async function placeDemoOrder(userId, symbol, side, price, atr, actions, store, signal = null, opts = {}) {
    const entryBlock = getEntryBlock(actions);
    const sizeSource = entryBlock || (actions || []).find((b) => b.type === 'POSITION_SIZE') || null;
    const leverage = getEntryLeverage(entryBlock);
    const summary = await demoBroker.accountSummary(userId);
    if (!summary) throw new Error('Scanr demo account is not available.');

    if (store.assetClass === 'forex') {
        const inst = await instruments.getInstrument(symbol);
        if (!inst || inst.assetClass !== 'forex') throw new Error(`Unknown OANDA instrument ${symbol}`);
        if (!entryBlock || entryBlock.type !== 'ENTER_POSITION') {
            throw new Error('Forex strategies require an Enter Position block (legacy crypto sizing blocks are not supported for OANDA).');
        }
        const currency = 'USD';
        const livePrice = await demoBroker.getPrice('forex', symbol).catch(() => price);
        const refPrice = livePrice > 0 ? livePrice : price;
        const quoteRate = await getOandaQuoteRate(store, inst, refPrice, currency);
        const sizing = forexMath.calculateForexPositionSize({
            entryBlock, price: refPrice, atr, balance: summary.equity || summary.balance,
            instrument: inst, accountCurrency: currency, quoteToAccountRate: quoteRate,
        });
        if (!(sizing.units > 0)) throw new Error('Calculated demo order size is zero. Check position size, balance and stop settings.');
        if (Number.isFinite(summary.marginAvailable) && summary.marginAvailable > 0
            && sizing.marginRequired > summary.marginAvailable + 0.01) {
            throw new Error(`Insufficient demo margin: needs ${sizing.marginRequired.toFixed(2)} ${currency}, ${summary.marginAvailable.toFixed(2)} ${currency} available.`);
        }
        const protection = forexMath.resolveForexProtection({
            side, price: refPrice, atr, entryBlock, units: sizing.units, quoteToAccountRate: quoteRate,
        });
        // BOT-18: margin-traded forex needs a valid stop before the demo position is opened.
        assertForexProtectionPlan({ entryBlock, atr, protection, side, entryPrice: refPrice });
        const opened = await demoBroker.openBotPosition(userId, {
            symbol, assetClass: 'forex', side, qty: sizing.units, price: refPrice, leverage: 1,
            sl: protection.sl, tp: protection.tp, strategyId: store.strategyId || '',
            botTradeId: opts.botTradeId || '', clientOrderId: opts.clientOrderId || '',
        });
        return {
            orderId: opened.orderId,
            tradeId: opened.tradeId || opened.orderId,
            sl: protection.sl,
            tp: protection.tp,
            qty: sizing.units,
            units: sizing.units,
            entryPrice: opened.entryPrice || refPrice,
            leverage: 0,
            assetClass: 'forex',
            accountCurrency: currency,
            quoteToAccountRate: quoteRate,
        };
    }

    const filters = await binanceApi.getExchangeFilters(symbol, false);
    const balance = Number(summary.marginAvailable) || Number(summary.equity) || Number(summary.balance) || 0;
    let qty = calculateEntryQuantity(sizeSource, price, balance, atr);
    qty = Number(binanceApi.roundDownToStep(qty, filters.stepSize));
    if (!(qty > 0) || qty < filters.minQty || qty * price < filters.minNotional) {
        throw new Error(
            `Demo order size is too small (qty ${qty}, min ${filters.minQty}, min notional ${filters.minNotional} USDT).`
        );
    }
    // BOT-18: validate the protection plan BEFORE any order is sent.
    const { sl, tp } = assertProtectionPlan({ side, price, atr, actions, signal, qty, leverage, venue: 'crypto' });
    const livePrice = await demoBroker.getPrice('crypto', symbol).catch(() => price);
    const fillRef = livePrice > 0 ? livePrice : price;
    const slBlock = getSLBlock(actions);
    const tpBlock = getTPBlock(actions);
    let finalSl = null;
    let finalTp = null;
    if (sl != null) {
        finalSl = slBlock?.params?.type === 'signal' ? sl : (side === 'Buy' ? fillRef - Math.abs(price - sl) : fillRef + Math.abs(price - sl));
    }
    if (tp != null) {
        finalTp = tpBlock?.params?.type === 'signal' ? tp : (side === 'Buy' ? fillRef + Math.abs(price - tp) : fillRef - Math.abs(price - tp));
    }
    const invalidSl = finalSl != null && (side === 'Buy' ? finalSl >= fillRef : finalSl <= fillRef);
    const invalidTp = finalTp != null && (side === 'Buy' ? finalTp <= fillRef : finalTp >= fillRef);
    if (invalidSl || invalidTp) throw new Error('Demo SL/TP is on the wrong side of the fill price.');
    const opened = await demoBroker.openBotPosition(userId, {
        symbol, assetClass: 'crypto', side, qty, price: fillRef, leverage,
        sl: finalSl, tp: finalTp, strategyId: store.strategyId || '',
        botTradeId: opts.botTradeId || '', clientOrderId: opts.clientOrderId || '',
    });
    return {
        orderId: opened.orderId,
        sl: finalSl,
        tp: finalTp,
        qty,
        entryPrice: opened.entryPrice || fillRef,
        leverage,
    };
}

async function placeOrder(userId, symbol, side, price, atr, actions, store, signal = null, opts = {}) {
    if (store?.demo) {
        return placeDemoOrder(userId, symbol, side, price, atr, actions, store, signal, opts);
    }
    if (store?.venue === 'oanda' || store?.exchange === 'oanda') {
        return placeOandaOrder(userId, symbol, side, price, atr, actions, store, signal, opts);
    }
    if (store?.exchange === 'binance') {
        return placeBinanceOrder(userId, symbol, side, price, atr, actions, store, signal, opts);
    }

    const entryBlock = getEntryBlock(actions);
    const sizeSource = entryBlock || (actions || []).find((b) => b.type === 'POSITION_SIZE') || null;
    const leverage = getEntryLeverage(entryBlock);

    // Fetch the available balance once — needed for % sizing and to keep a
    // fixed margin from exceeding the account.
    let balance = null;
    let balanceError = '';
    try {
        const balRes = await bybitRequest(
            store.apiKey, store.apiSecret, store.env,
            'GET', '/v5/account/wallet-balance', { accountType: 'UNIFIED' }
        );
        balance = +balRes?.result?.list?.[0]?.totalAvailableBalance;
        if (!Number.isFinite(balance)) { balance = null; balanceError = 'balance missing in the exchange response'; }
    } catch (error) { balanceError = error.message; }
    // BOT-31: no balance → no order (never fall back to a guessed default size).
    if (balanceError || balance == null) {
        throw new Error(`Could not read the Bybit account balance to size the order — no order was placed (${balanceError || 'empty balance response'}).`);
    }

    const qty = calculateEntryQuantity(sizeSource, price, balance, atr);
    if (!Number.isFinite(qty) || qty <= 0) {
        throw new Error('Calculated order quantity is zero. Increase position size or check the current price.');
    }

    // BOT-18: validate the protection plan BEFORE any order (or leverage change) is sent.
    const { sl, tp } = assertProtectionPlan({ side, price, atr, actions, signal, qty, leverage, venue: 'crypto' });

    await setBybitLeverage(store, symbol, leverage);

    const orderParams = {
        category: 'linear', symbol, side, orderType: 'Market',
        qty: String(qty), timeInForce: 'GTC',
    };
    // BOT-02: deterministic order link id so a retry can be recognised by Bybit.
    if (opts.clientOrderId) orderParams.orderLinkId = String(opts.clientOrderId).replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 36);
    if (sl) orderParams.stopLoss = String(parseFloat(sl.toFixed(4)));
    if (tp) orderParams.takeProfit = String(parseFloat(tp.toFixed(4)));

    const res = await bybitRequest(store.apiKey, store.apiSecret, store.env, 'POST', '/v5/order/create', orderParams);
    if (res.retCode !== 0) throw new Error(res.retMsg);

    return { orderId: res.result?.orderId, sl, tp, qty, entryPrice: price, leverage };
}

// ── External (TradingView webhook) orders ────────────────────
async function getBybitStoreForUser(userId, envOverride = null) {
    const raw = credentials.decryptBybitStoreDoc(await BybitStore.findOne({ userId }).lean());
    const env = envOverride === 'testnet' || envOverride === 'mainnet'
        ? envOverride
        : (raw?.activeEnv || 'mainnet');
    const cred = raw?.[env] || {};
    if (!cred.apiKey || !cred.apiSecret) return null;
    return { exchange: 'bybit', apiKey: cred.apiKey, apiSecret: cred.apiSecret, env };
}

async function getBinanceStoreForUser(userId, envOverride = null) {
    if (envOverride === 'testnet') return null; // Binance Demo Trading was removed
    const raw = await BinanceStore.findOne({ userId }).lean();
    if (!raw?.apiKey || !raw?.apiSecret) return null;
    const apiKey = credentials.decrypt(raw.apiKey, credentials.aadFor(userId, 'binance', 'apiKey'));
    const apiSecret = credentials.decrypt(raw.apiSecret, credentials.aadFor(userId, 'binance', 'apiSecret'));
    if (!apiKey || !apiSecret) return null;
    return {
        exchange: 'binance',
        apiKey,
        apiSecret,
        testnet: false,
    };
}

async function getExecutionStore(userId, exchange = 'bybit', exchangeAccount = '') {
    const account = String(exchangeAccount || '').trim().toLowerCase();
    // BOT-48: explicit alert-only never resolves to an execution store, even
    // when live credentials are connected.
    if (account === 'alert-only' || account === 'alert') return null;
    // Per-user Scanr demo account: works for both crypto (Binance-based) and
    // forex (OANDA-based) strategies; fills are simulated by demo_broker.js.
    if (account === 'demo:paper' || account === 'demo') {
        const { DemoAccount } = require('./models');
        const exists = await DemoAccount.exists({ userId }).catch(() => null);
        if (!exists) return null;
        return {
            demo: true,
            userId,
            exchange: 'demo',
            venue: 'demo',
            assetClass: exchange === 'oanda' ? 'forex' : 'crypto',
            testnet: false,
            practice: false,
            currency: 'USD',
        };
    }
    const [accountExchange, accountEnv] = account.split(':');
    // An explicitly saved account must match the strategy's exchange. If it
    // does not, fail closed (alert-only) instead of silently routing orders to
    // the other exchange's active account.
    if (account && accountExchange !== exchange) return null;
    if (exchange === 'oanda') {
        // OANDA Practice was removed: only live accounts exist.
        if (accountEnv && accountEnv !== 'live') return null;
        const store = await getOandaStore(userId);
        if (!store) return null;
        return { ...store, exchange: 'oanda', venue: 'oanda', env: 'live', practice: false, testnet: false };
    }
    if (exchange === 'binance') {
        if (accountEnv && accountEnv !== 'mainnet' && accountEnv !== 'live') return null;
        return getBinanceStoreForUser(userId, null);
    }
    return getBybitStoreForUser(userId, account ? accountEnv : null);
}

async function binanceSigned(store, method, path, params = {}) {
    const result = await binanceApi.signedRequest({
        apiKey: store.apiKey,
        apiSecret: store.apiSecret,
        testnet: false,
        market: 'futures',
        method,
        path,
        params,
    });
    if (!result.ok || isBinanceErrorPayload(result.data)) {
        const error = new Error(result.data?.msg || `Binance request failed (${result.status})`);
        // Keep the exchange code/status so callers can tell "unknown order" /
        // "duplicate client id" apart from a transport failure (BOT-02).
        error.code = result.data?.code;
        error.status = result.status;
        throw error;
    }
    return result.data;
}

const _binanceModeCache = new Map();
async function binancePositionMode(store) {
    const key = `${store.testnet !== false ? 'demo' : 'live'}:${store.apiKey.slice(0, 10)}`;
    const cached = _binanceModeCache.get(key);
    if (cached && Date.now() - cached.cachedAt < 300000) return cached.dual;
    const data = await binanceSigned(store, 'GET', '/fapi/v1/positionSide/dual');
    // BOT-51: unknown position mode fails closed, never defaults to one-way.
    if (typeof data?.dualSidePosition !== 'boolean') {
        throw new Error('Could not verify the Binance position mode (hedge vs one-way) — no order was sent.');
    }
    const dual = data.dualSidePosition === true;
    _binanceModeCache.set(key, { dual, cachedAt: Date.now() });
    return dual;
}

async function getBinancePositions(store) {
    const positions = await binanceSigned(store, 'GET', '/fapi/v2/positionRisk');
    return positions
        .filter((position) => Number(position.positionAmt) !== 0)
        .map((position) => ({
            symbol: position.symbol,
            side: Number(position.positionAmt) > 0 ? 'Buy' : 'Sell',
            size: Math.abs(Number(position.positionAmt)),
            entryPrice: Number(position.entryPrice) || 0,
            markPrice: Number(position.markPrice) || 0,
            unrealisedPnl: Number(position.unRealizedProfit) || 0,
            liquidationPrice: Number(position.liquidationPrice) || 0,
            positionValue: Number(position.notional) || 0,
            leverage: Number(position.leverage) || 1,
            positionSide: position.positionSide,
        }));
}

async function getExchangePositions(store) {
    if (!store) return [];
    if (store.demo) return demoBroker.listPositionsForBot(store.userId, store.assetClass);
    if (store.venue === 'oanda' || store.exchange === 'oanda') {
        const rows = await oanda.getPositions(store);
        return rows.map((p) => ({
            symbol: p.symbol,
            side: p.side === 'Buy' ? 'Buy' : 'Sell',
            size: Number(p.size) || 0,
            entryPrice: Number(p.entryPrice) || 0,
            markPrice: Number(p.markPrice) || 0,
            unrealisedPnl: Number(p.unrealisedPnl) || 0,
            unrealizedPnl: Number(p.unrealisedPnl) || 0,
            liquidationPrice: 0,
            positionValue: Number(p.positionValue) || 0,
            leverage: Number(p.leverage) || 1,
            positionSide: p.side === 'Buy' ? 'LONG' : 'SHORT',
            tradeIDs: p.tradeIDs || [],
            assetClass: 'forex',
        }));
    }
    if (store.exchange === 'binance') return getBinancePositions(store);
    return getBybitPositions(store);
}

async function closeBinancePosition(store, symbol) {
    // Protection orders live on the Algo service and must be cancelled first.
    try {
        const algoOrders = await binanceSigned(store, 'GET', '/fapi/v1/openAlgoOrders', { symbol });
        for (const order of algoOrders) {
            await binanceSigned(store, 'DELETE', '/fapi/v1/algoOrder', {
                symbol, algoId: order.algoId,
            }).catch(() => {});
        }
    } catch (_) {}
    try {
        const orders = await binanceSigned(store, 'GET', '/fapi/v1/openOrders', { symbol });
        for (const order of orders) {
            await binanceSigned(store, 'DELETE', '/fapi/v1/order', {
                symbol, orderId: order.orderId,
            }).catch(() => {});
        }
    } catch (_) {}

    const positions = await getBinancePositions(store);
    const position = positions.find((item) => String(item.symbol).toUpperCase() === String(symbol).toUpperCase());
    if (!position) return { closed: false, price: await getLastPrice(symbol, store) };

    const filters = await binanceApi.getExchangeFilters(symbol, store.testnet !== false);
    const dual = await binancePositionMode(store);
    const params = {
        symbol,
        side: position.side === 'Buy' ? 'SELL' : 'BUY',
        type: 'MARKET',
        quantity: binanceApi.roundDownToStep(position.size, filters.stepSize),
        newOrderRespType: 'RESULT',
    };
    if (dual) params.positionSide = position.positionSide;
    else params.reduceOnly = 'true';

    const order = await binanceSigned(store, 'POST', '/fapi/v1/order', params);
    const detail = await binanceSigned(store, 'GET', '/fapi/v1/order', {
        symbol, orderId: order.orderId,
    }).catch(() => order);
    return {
        closed: true,
        orderId: order.orderId || null,
        qty: position.size,
        price: Number(detail.avgPrice) || Number(order.avgPrice) || await getLastPrice(symbol, store),
    };
}

async function getLastPrice(symbol, marketOrStore = null) {
    const market = marketFromStore(marketOrStore);
    try {
        if (market.venue === 'oanda' || market.exchange === 'oanda') {
            try {
                const tick = await forexData.getTicker(symbol);
                return Number(tick.price) || 0;
            } catch (_) {
                if (!market.apiToken) return 0;
                const tick = await oanda.getTicker(market, symbol);
                return Number(tick.price) || 0;
            }
        }
        if (market.exchange === 'bybit') {
            const base = market.testnet ? 'https://api-demo.bybit.com' : 'https://api.bybit.com';
            const r = await fetch(`${base}/v5/market/tickers?category=linear&symbol=${symbol}`);
            if (!r.ok) return 0;
            const j = await r.json();
            return Number(j?.result?.list?.[0]?.lastPrice) || 0;
        }
        const base = market.testnet ? 'https://demo-fapi.binance.com' : 'https://fapi.binance.com';
        const r = await fetch(`${base}/fapi/v1/ticker/price?symbol=${symbol}`);
        if (!r.ok) return 0;
        const j = await r.json();
        return parseFloat(j.price) || 0;
    } catch {
        return 0;
    }
}

async function placeExternalOrder(userId, { symbol, side, qty, sl = null, tp = null }) {
    const store = await getBybitStoreForUser(userId);
    if (!store) throw new Error('Bybit API credentials are not configured.');

    const qtyNum = Number(qty);
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) throw new Error('Invalid order quantity.');

    const params = {
        category: 'linear',
        symbol,
        side,
        orderType: 'Market',
        qty: String(parseFloat(qtyNum.toFixed(6))),
        timeInForce: 'GTC',
    };
    if (sl != null && Number.isFinite(Number(sl))) params.stopLoss = String(parseFloat(Number(sl).toFixed(6)));
    if (tp != null && Number.isFinite(Number(tp))) params.takeProfit = String(parseFloat(Number(tp).toFixed(6)));

    const res = await bybitRequest(store.apiKey, store.apiSecret, store.env, 'POST', '/v5/order/create', params);
    if (res.retCode !== 0) throw new Error(res.retMsg || 'Bybit order failed.');

    return {
        orderId: res.result?.orderId || null,
        qty: qtyNum,
        price: await getLastPrice(symbol, store),
    };
}

// BOT-03: close a live strategy position. When `openPos` (the BotTrade) is
// given, only the quantity / trade / leg this bot owns is closed and only the
// protection orders recorded on that trade are cancelled — manual or other
// bots' positions on the same symbol are left untouched. Without `openPos` the
// legacy whole-symbol close is used (kept for non-bot callers).
async function closeExternalPosition(userId, symbol, storeOrExchange = 'bybit', openPos = null) {
    const store = storeOrExchange && typeof storeOrExchange === 'object'
        ? storeOrExchange
        : await getExecutionStore(userId, storeOrExchange);
    if (!store) {
        throw new Error(`${storeOrExchange === 'binance' ? 'Binance' : storeOrExchange === 'oanda' ? 'OANDA' : 'Bybit'} API credentials are not configured.`);
    }
    if (store.demo) {
        const body = { symbol, assetClass: store.assetClass };
        if (openPos) {
            body.side = openPos.side;
            if (openPos._id) body.botTradeId = String(openPos._id);
            const entryOrderId = openPos.conditionsMet?.entryOrderId;
            if (entryOrderId) body.orderId = String(entryOrderId);
        }
        const result = await demoBroker.closePosition(userId, body);
        return {
            closed: true,
            orderId: result.orderId || null,
            qty: result.qty,
            price: result.price,
            pnl: result.pnl,
            closedAt: result.closedAt,
            source: 'exchange',
        };
    }
    if (store.venue === 'oanda' || store.exchange === 'oanda') {
        // BOT-03: close the exact OANDA trade this bot opened when its id is known.
        const tradeId = openPos ? String(openPos.conditionsMet?.tradeId || '') : '';
        if (openPos && tradeId) {
            try {
                const closed = await oanda.closeTrade(store, tradeId, 'ALL');
                return {
                    closed: true,
                    orderId: closed.orderId || '',
                    qty: closed.units || Number(openPos.units || openPos.quantity) || 0,
                    price: closed.price,
                    pnl: closed.pnl,
                    closedAt: closed.closedAt || new Date(),
                    source: 'exchange',
                };
            } catch (error) {
                // Trade already gone (TP/SL/manual close): report not closed so the
                // caller reconciles the actual fill. Network errors still surface.
                const msg = String(error?.message || '');
                if (/not found|does not exist|already closed|closed|no open/i.test(msg)) {
                    return { closed: false, price: await getLastPrice(symbol, store), tradeGone: true };
                }
                throw error;
            }
        }
        const open = await oanda.getPositions(store);
        const sideFilter = openPos ? (String(openPos.side).toUpperCase() === 'SHORT' ? 'Sell' : 'Buy') : '';
        const recordedUnits = openPos ? Number(openPos.units || openPos.quantity) || 0 : 0;
        const units = recordedUnits > 0 ? recordedUnits : 'ALL';
        const mine = open.filter((p) => (
            String(p.symbol).toUpperCase() === String(symbol).toUpperCase() && (!sideFilter || p.side === sideFilter)
        ));
        if (!mine.length) return { closed: false, price: await getLastPrice(symbol, store) };
        const closedResults = [];
        for (const pos of mine) {
            const result = await oanda.closePosition(store, symbol, { side: pos.side, units });
            closedResults.push(result);
        }
        const price = closedResults.find((r) => r.price > 0)?.price || await getLastPrice(symbol, store);
        const pnl = closedResults.reduce((sum, r) => sum + (Number(r.pnl) || 0), 0);
        return {
            closed: true,
            orderId: closedResults.map((r) => r.orderId).filter(Boolean).join(','),
            qty: closedResults.reduce((sum, r) => sum + (Number(r.units) || 0), 0),
            price,
            pnl,
            closedAt: closedResults[0]?.closedAt || new Date(),
            source: 'exchange',
        };
    }
    if (store.exchange === 'binance') {
        if (!openPos) return closeBinancePosition(store, symbol);
        // BOT-03: sized reduce-only close of the bot's own quantity FIRST; only
        // after the close fills cancel the protection ids recorded on this trade
        // (cancelling first would leave the position naked if the close failed).
        const close = await closeBinanceOwnQuantity(store, symbol, {
            side: openPos.side,
            qty: Number(openPos.quantity) || 0,
            positionSide: String(openPos.side).toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG',
        });
        // Protection is cancelled only after the FULL recorded quantity is proven closed;
        // a partial or failed close leaves the remaining position protected.
        if (close.closed && !close.partial) {
            await cancelBinanceProtectionIds(store, symbol, openPos.conditionsMet?.protectionIds).catch(() => {});
        }
        return close;
    }

    const positions = await getBybitPositions(store);
    const sideKey = openPos ? (String(openPos.side).toUpperCase() === 'SHORT' ? 'Sell' : 'Buy') : '';
    const position  = positions.find((p) => (
        String(p.symbol).toUpperCase() === String(symbol).toUpperCase() && (!sideKey || p.side === sideKey)
    ));
    if (!position) return { closed: false, price: await getLastPrice(symbol, store) };

    const side = position.side === 'Sell' ? 'Buy' : 'Sell';
    // BOT-03: never close more than the quantity this bot itself recorded.
    const recordedQty = openPos ? Number(openPos.quantity) || 0 : 0;
    const qty  = recordedQty > 0 ? Math.min(position.size, recordedQty) : position.size;
    const params = {
        category: 'linear',
        symbol,
        side,
        orderType: 'Market',
        qty: String(parseFloat(Number(qty).toFixed(6))),
        timeInForce: 'GTC',
        reduceOnly: true,
    };

    const res = await bybitRequest(store.apiKey, store.apiSecret, store.env, 'POST', '/v5/order/create', params);
    if (res.retCode !== 0) throw new Error(res.retMsg || 'Bybit close order failed.');

    return {
        closed: true,
        orderId: res.result?.orderId || null,
        qty: Number(qty),
        price: await getLastPrice(symbol, store),
    };
}

// ── Bot state registry ───────────────────────────────────────
const bots   = new Map(); // userId → { timerId, status, strategyId, ... }
const botLogs = new Map(); // userId → string[]
const _logTrimCounts = new Map(); // userId → writes since last DB retention check
let _io = null;

// ── Strict singleton timer registry ──────────────────────────
// Tracks the ONE active candle-poll interval per userId.
// Separating this from the bot object prevents any race where
// the timerId reference is lost before clearInterval is called.
const _timers = new Map(); // userId → intervalId

function clearBotTimer(userId) {
    if (_timers.has(userId)) {
        clearInterval(_timers.get(userId));
        _timers.delete(userId);
    }
}

function setBotTimer(userId, scanInterval = 30) {
    clearBotTimer(userId); // always evict the previous timer first
    const seconds = Math.min(86400, Math.max(1, Number(scanInterval) || 30));
    const id = setInterval(() => pollCandle(userId), seconds * 1000);
    _timers.set(userId, id);
    if (_timers.size > 1) {
        // This should never be > total active users — log if something looks wrong
        console.warn(`[strategyBot] ${_timers.size} candle timers active (expected ≤ active users)`);
    }
    return id;
}

function setIO(io) { _io = io; }

function addLog(userId, level, message) {
    // In-memory store for fast getLogs() access (recent 100)
    const logs = botLogs.get(userId) || [];
    logs.unshift({ level, message, ts: Date.now() });
    if (logs.length > 100) logs.pop();
    botLogs.set(userId, logs);

    // Persist to MongoDB (fire-and-forget — never block the scan cycle)
    const strategyId = bots.get(userId)?.strategyId || null;
    BotLog.create({ userId, strategyId, level, message })
        .then(() => {
            // Enforce a 10,000-log cap per user, but only check the count every
            // 250 writes instead of running countDocuments on every log line.
            const pending = (_logTrimCounts.get(userId) || 0) + 1;
            if (pending < 250) { _logTrimCounts.set(userId, pending); return; }
            _logTrimCounts.set(userId, 0);
            BotLog.countDocuments({ userId }).then(count => {
                if (count > 10000) {
                    const excess = count - 10000;
                    BotLog.find({ userId }).sort({ timestamp: 1 }).limit(excess)
                        .select('_id').lean()
                        .then(docs => BotLog.deleteMany({ _id: { $in: docs.map(d => d._id) } }))
                        .catch(() => {});
                }
            }).catch(() => {});
        })
        .catch(() => {});

    if (_io) _io.to(userId).emit('strategy:log', { level, message, timestamp: Date.now() });
}

function emit(userId, event, data) {
    if (_io) _io.to(userId).emit(event, data);
}

// ── Discord helpers ──────────────────────────────────────────
async function getStrategyBotWebhook(userId) {
    try {
        const settings = await Settings.findOne({ userId }).lean();
        const discord  = settings?.discord;
        const webhook = require('./utils/secretBox').open(discord?.webhookUrl || '', credentials.aadFor(userId, 'settings', 'discord.webhookUrl'));
        if (!webhook) return null;
        if (discord?.alerts?.strategyBotAlerts === false) return null;
        return webhook;
    } catch (_) { return null; }
}

async function getTelegramBotSettings(userId) {
    try {
        const settings = await Settings.findOne({ userId }).lean();
        const telegram = settings?.telegram;
        if (!telegram?.chatId) return null;
        if (telegram?.alerts?.strategyBotAlerts === false) return null;
        return { botToken: require('./telegramBot').getBotToken(), chatId: telegram.chatId };
    } catch (_) { return null; }
}

async function sendStrategyAlert(userId, text) {
    const webhook = await getStrategyBotWebhook(userId);
    if (webhook) {
        sendDiscordAlert(webhook, {
            title: '🔔 Scanr Strategy Alert',
            color: 0xf59e0b,
            description: text,
            timestamp: new Date().toISOString(),
        }).catch(() => {});
    }
    const tg = await getTelegramBotSettings(userId);
    if (tg) sendTelegramMessage(tg.botToken, tg.chatId, text).catch(() => {});
}

// ── Exchange fill reconciliation ─────────────────────────────
// When a position is closed on the exchange (SL/TP/manual), the bot may only
// notice on a later poll. The last price at that moment is not the exit price.
// These helpers read the actual fills so PnL and the SL/TP label stay correct.
// BOT-17: quantity-accounted Binance close reconciliation from fills.
// - exit fills are linked to this trade by entry time / entry order id, opposite
//   side, and (in hedge mode) the trade's own positionSide leg — another leg's
//   fills or earlier fills can never be attributed to it;
// - allocation is FIFO and capped at the trade's remaining quantity, so partial
//   closes reduce `quantity` and excess/unrelated opposite fills are ignored;
// - PnL = realised PnL of the linked fills (prorated for partly-consumed fills)
//   + funding fees since entry − commissions (quote-asset fills only);
// - `conditionsMet.closedQty / realizedPnlSoFar / fees / funding` store what was
//   already applied so repeated reconciles never double-count.
function accountBinanceCloseFills(fills, trade, { fundingTotal = null } = {}) {
    const cm = trade.conditionsMet || {};
    const list = Array.isArray(fills) ? fills : [];
    const entrySide = trade.side === 'LONG' ? 'BUY' : 'SELL';
    const hedgeSide = String(cm.positionSide || '').toUpperCase();
    const isHedge = hedgeSide === 'LONG' || hedgeSide === 'SHORT';
    const entryOrderId = String(cm.entryOrderId || '');
    let entryFillTime = 0;
    if (entryOrderId) {
        for (const fill of list) {
            if (String(fill.orderId) === entryOrderId) entryFillTime = Math.max(entryFillTime, Number(fill.time) || 0);
        }
    }
    const exitCutoff = entryFillTime || (new Date(trade.openedAt || 0).getTime() - 1000);
    const exits = list.filter((fill) => (
        String(fill.side || '').toUpperCase() !== entrySide
        && Number(fill.qty) > 0
        && Number(fill.time) >= exitCutoff
        && (!isHedge || String(fill.positionSide || '').toUpperCase() === hedgeSide)
    )).sort((a, b) => (Number(a.time) - Number(b.time)) || ((Number(a.id) || 0) - (Number(b.id) || 0)));

    const accountedQty = Math.max(0, Number(cm.closedQty) || 0);
    const accountedPnl = Number(cm.realizedPnlSoFar) || 0;
    const accountedFees = Math.max(0, Number(cm.fees) || 0);
    const accountedFunding = Number(cm.funding) || 0;
    const QUOTE_ASSETS = new Set(['USDT', 'USDC', 'BUSD', 'USD', 'FDUSD']);
    // Entry commission is part of round-trip PnL; counted once, on the first accounting.
    let entryFees = 0;
    if (entryOrderId) {
        for (const fill of list) {
            if (String(fill.orderId) !== entryOrderId) continue;
            const commAsset = String(fill.commissionAsset || '').toUpperCase();
            if (!commAsset || QUOTE_ASSETS.has(commAsset)) entryFees += Math.abs(Number(fill.commission) || 0);
        }
    }
    const firstAccounting = accountedQty === 0 && accountedPnl === 0 && accountedFees === 0;

    let remainingCap = Math.max(0, Number(trade.quantity) || 0);
    let skip = accountedQty;
    let newQty = 0;
    let newNotional = 0;
    let newRealized = 0;
    let realizedSeen = false;
    let newFees = 0;
    let feesIgnoredNonQuote = false;
    let lastTime = 0;

    for (const fill of exits) {
        const fillQty = Number(fill.qty) || 0;
        if (!(fillQty > 0)) continue;
        if (skip >= fillQty - 1e-12) { skip -= fillQty; continue; }
        skip = 0;
        const take = Math.min(fillQty, remainingCap);
        if (!(take > 0)) break;
        const price = Number(fill.price) || 0;
        newQty += take;
        newNotional += take * price;
        if (Number.isFinite(Number(fill.realizedPnl))) {
            newRealized += (Number(fill.realizedPnl) / fillQty) * take;
            realizedSeen = true;
        }
        const commAsset = String(fill.commissionAsset || '').toUpperCase();
        if (!commAsset || QUOTE_ASSETS.has(commAsset)) newFees += Math.abs(Number(fill.commission) || 0) * (take / fillQty);
        else feesIgnoredNonQuote = true;
        lastTime = Math.max(lastTime, Number(fill.time) || 0);
        remainingCap -= take;
        if (remainingCap <= 1e-12) break;
    }
    if (!(newQty > 0)) return null;
    const exitPrice = newNotional / newQty;
    if (!Number.isFinite(exitPrice) || exitPrice <= 0) return null;

    const dir = trade.side === 'LONG' ? 1 : -1;
    const grossRealized = realizedSeen
        ? newRealized
        : (exitPrice - (Number(trade.entryPrice) || 0)) * newQty * dir;
    const fundingDelta = fundingTotal != null && Number.isFinite(Number(fundingTotal))
        ? Number(fundingTotal) - accountedFunding
        : 0;
    // Entry fee is booked once (first accounting); exit fees are prorated per fill.
    const feesDelta = newFees + (firstAccounting ? entryFees : 0);
    const pnlDelta = grossRealized + fundingDelta - feesDelta;
    const feesTotal = accountedFees + feesDelta;
    const fundingCum = accountedFunding + fundingDelta;
    const pnlSoFar = accountedPnl + pnlDelta;
    const eps = Math.max(1e-12, (Number(trade.quantity) || 0) * 1e-9);
    const remainingQty = remainingCap <= eps ? 0 : remainingCap;
    return {
        closedQty: newQty,
        remainingQty,
        closed: remainingQty === 0,
        exitPrice,
        closedAt: new Date(lastTime || Date.now()),
        grossRealized,
        feesDelta,
        fundingDelta,
        pnlDelta,
        feesTotal,
        fundingTotal: fundingCum,
        pnlSoFar,
        closedQtyTotal: accountedQty + newQty,
        feesIgnoredNonQuote,
    };
}

async function getBinanceCloseAccounting(store, trade) {
    const startTime = Math.max(0, new Date(trade.openedAt).getTime() - 60 * 1000);
    const fills = await binanceSigned(store, 'GET', '/fapi/v1/userTrades', {
        symbol: trade.symbol,
        startTime,
        limit: 1000,
    });
    if (!Array.isArray(fills) || !fills.length) return null;
    // Funding fees since entry (best effort — a failure keeps the previously
    // accounted amount instead of guessing).
    let fundingTotal = null;
    try {
        const incomes = await binanceSigned(store, 'GET', '/fapi/v1/income', {
            symbol: trade.symbol, incomeType: 'FUNDING_FEE', startTime, limit: 1000,
        });
        if (Array.isArray(incomes)) fundingTotal = incomes.reduce((sum, row) => sum + (Number(row.income) || 0), 0);
    } catch (_) { fundingTotal = null; }
    return accountBinanceCloseFills(fills, trade, { fundingTotal });
}

// Full-close view used by closeStrategyPosition / manual close. Partial closes
// return null here — they are applied by applyPartialCloseAccounting in the reconcilers.
async function getBinanceActualClose(store, trade) {
    const acct = await getBinanceCloseAccounting(store, trade);
    if (!acct || !acct.closed) return null;
    return {
        exitPrice: acct.exitPrice,
        pnl: acct.pnlSoFar,
        closedAt: acct.closedAt,
        source: 'exchange',
        fees: acct.feesTotal,
        funding: acct.fundingTotal,
        closedQty: acct.closedQtyTotal,
    };
}

async function getBybitActualClose(store, trade) {
    // Only include closes at/after this position opened; a 60s lookback would
    // pick up a trade that closed just before the new entry.
    const startTime = Math.max(0, new Date(trade.openedAt).getTime() - 1000);
    const res = await bybitRequest(
        store.apiKey, store.apiSecret, store.env,
        'GET', '/v5/position/closed-pnl',
        { category: 'linear', symbol: trade.symbol, startTime, limit: 50 }
    );
    if (res?.retCode !== 0) return null;

    const list = res.result?.list || [];
    const positionSide = trade.side === 'LONG' ? 'Buy' : 'Sell';
    const matches = list
        .filter((item) => String(item.side) === positionSide && Number(item.qty) > 0)
        .sort((a, b) => (
            Number(b.updatedTime || b.createdTime || 0) - Number(a.updatedTime || a.createdTime || 0)
        ));
    if (!matches.length) return null;

    const item = matches[0];
    const exitPrice = Number(item.avgExitPrice);
    if (!Number.isFinite(exitPrice) || exitPrice <= 0) return null;
    const pnl = Number(item.closedPnl);
    return {
        exitPrice,
        pnl: Number.isFinite(pnl) ? pnl : null,
        closedAt: new Date(Number(item.updatedTime || item.createdTime) || Date.now()),
        source: 'exchange',
    };
}

// BOT-17: OANDA reduces a trade in place (state stays OPEN while currentUnits shrink,
// realizedPL/financing accumulate). Account for the units closed since the last
// reconcile and only report the trade as closed once it is fully CLOSED.
async function getOandaCloseAccounting(store, trade) {
    const tradeId = String(trade.conditionsMet?.tradeId || trade.conditionsMet?.entryTradeId || '');
    if (!tradeId) return null;
    const t = await oanda.getTrade(store, tradeId);
    const state = String(t.state || '').toUpperCase();
    const isClosed = state === 'CLOSED';
    const currentUnits = Number(t.currentUnits) || 0;
    const recordedQty = Number(trade.quantity) || 0;
    const eps = Math.max(1e-9, recordedQty * 1e-9);
    const partlyGone = !isClosed && recordedQty > 0 && currentUnits < recordedQty - eps;
    if (!isClosed && !partlyGone) return null;
    const closedNow = isClosed ? recordedQty : Math.max(0, recordedQty - currentUnits);
    if (!(closedNow > 0)) return null;
    const exitPrice = Number(t.averageClosePrice) || Number(t.price) || null;
    if (!exitPrice || exitPrice <= 0) return null;
    const gross = Number(t.realizedPL) || 0;
    const financing = Number(t.financing) || 0;
    const pnlSoFar = gross + financing;
    const prevPnl = Number(trade.conditionsMet?.realizedPnlSoFar) || 0;
    const accountedQty = Number(trade.conditionsMet?.closedQty) || 0;
    return {
        closedQty: closedNow,
        remainingQty: isClosed ? 0 : currentUnits,
        closed: isClosed,
        exitPrice,
        closedAt: t.closeTime ? new Date(t.closeTime) : new Date(),
        grossRealized: gross,
        feesDelta: 0,
        fundingDelta: financing - (Number(trade.conditionsMet?.funding) || 0),
        pnlDelta: pnlSoFar - prevPnl,
        feesTotal: 0,
        fundingTotal: financing,
        pnlSoFar,
        closedQtyTotal: accountedQty + closedNow,
        feesIgnoredNonQuote: false,
    };
}

async function getOandaActualClose(store, trade) {
    const acct = await getOandaCloseAccounting(store, trade);
    if (!acct || !acct.closed) return null;
    return {
        exitPrice: acct.exitPrice,
        pnl: acct.pnlSoFar,
        closedAt: acct.closedAt,
        source: 'exchange',
        funding: acct.fundingTotal,
    };
}

// BOT-17: venue-neutral close accounting (null for demo / Bybit legacy: they keep
// the previous actual-close lookups).
async function getExchangeCloseAccounting(store, trade) {
    try {
        if (!store || store.demo) return null;
        if (store.exchange === 'binance') return await getBinanceCloseAccounting(store, trade);
        if (store.venue === 'oanda' || store.exchange === 'oanda') return await getOandaCloseAccounting(store, trade);
        return null;
    } catch (_) {
        return null;
    }
}

// Apply the newly closed quantity of a partial close to the open BotTrade: the
// remaining quantity shrinks, realised PnL so far (incl. fees/funding) is booked
// and the accounting baseline is stored so the next reconcile only adds new fills.
async function applyPartialCloseAccounting(userId, trade, acct, { reconciled = false } = {}) {
    const prev = trade.conditionsMet || {};
    const cm = {
        ...prev,
        closedQty: acct.closedQtyTotal,
        realizedPnlSoFar: acct.pnlSoFar,
        fees: acct.feesTotal,
        funding: acct.fundingTotal ?? (Number(prev.funding) || 0),
        partialCloses: (Number(prev.partialCloses) || 0) + 1,
        lastExitPrice: acct.exitPrice,
        lastPartialAt: new Date().toISOString(),
        ...(reconciled ? { reconciled: true } : {}),
    };
    const updated = await BotTrade.findOneAndUpdate(
        { _id: trade._id, status: 'open', quantity: trade.quantity },
        { $set: { quantity: acct.remainingQty, pnl: acct.pnlSoFar, exitPrice: acct.exitPrice, conditionsMet: cm } },
        { new: true },
    ).catch(() => null);
    if (!updated) return false;
    addLog(userId, 'trade', `${trade.symbol} partial close ${acct.closedQty} @ ${acct.exitPrice} — remaining ${acct.remainingQty} | realised PnL so far: ${acct.pnlSoFar.toFixed(4)} USDT (fees ${Number(acct.feesTotal || 0).toFixed(4)}, funding ${Number(acct.fundingTotal || 0).toFixed(4)})`);
    emit(userId, 'strategy:trade_closed', { symbol: trade.symbol, type: 'partial_close', pnl: acct.pnlSoFar, exitPrice: acct.exitPrice, remainingQty: acct.remainingQty, partial: true });
    return true;
}

async function getActualCloseResult(store, trade) {
    if (!store) return null;
    try {
        if (store.demo) return await demoBroker.getActualClose(store.userId, trade);
        if (store.venue === 'oanda' || store.exchange === 'oanda') {
            return await getOandaActualClose(store, trade);
        }
        return store.exchange === 'binance'
            ? await getBinanceActualClose(store, trade)
            : await getBybitActualClose(store, trade);
    } catch (_) {
        return null;
    }
}

function resolveCloseType(trade, exitPrice) {
    const isLong = trade.side === 'LONG';
    if (trade.sl != null && (isLong ? exitPrice <= trade.sl : exitPrice >= trade.sl)) return 'sl_hit';
    if (trade.tp != null && (isLong ? exitPrice >= trade.tp : exitPrice <= trade.tp)) return 'tp_hit';
    if (trade.sl != null && trade.tp != null) {
        return Math.abs(exitPrice - trade.sl) <= Math.abs(exitPrice - trade.tp) ? 'sl_hit' : 'tp_hit';
    }
    return 'closed';
}

async function checkClosedTrades(userId, store, strategyId, market = null) {
    if (!store) return;
    // BOT-07: alert-only trades never exist on the exchange — only the scan's
    // own exit logic may close them, never exchange reconciliation.
    const openTrades = await BotTrade.find({ userId, strategyId, status: 'open', 'conditionsMet.alertOnly': { $ne: true } }).lean().catch(() => []);
    if (!openTrades.length) return;

    // If the position API is unavailable, do NOT assume every trade closed.
    // That would fabricate exits and corrupt PnL/drawdown accounting.
    let exchangePositions;
    try {
        exchangePositions = await getExchangePositions(store);
    } catch (error) {
        addLog(userId, 'warn', `Could not reconcile open trades — keeping them: ${error.message}`);
        return;
    }
    const openSymbols = new Set(exchangePositions.map(p => p.symbol));

    const webhook     = await getStrategyBotWebhook(userId);
    const tgSettings  = await getTelegramBotSettings(userId);
    const strategyDoc = await Strategy.findById(strategyId).lean().catch(() => null);

    for (const trade of openTrades) {
        // BOT-17: quantity-accounted reconciliation (Binance / OANDA). Partial closes
        // shrink the trade's remaining quantity and book realised PnL incl. fees/funding
        // even while the position (or another same-symbol position) is still open.
        const acct = await getExchangeCloseAccounting(store, trade);
        if (acct && !acct.closed) {
            await applyPartialCloseAccounting(userId, trade, acct);
            continue;
        }
        if (!acct && openSymbols.has(trade.symbol)) continue; // still open on the exchange (symbol-level venues)

        // Prefer the exchange's actual fill. The last market price at poll time
        // is not the exit price, especially after a reconnect or an SL/TP fill.
        const actual = (acct && acct.closed)
            ? { exitPrice: acct.exitPrice, pnl: acct.pnlSoFar, closedAt: acct.closedAt, source: 'exchange', fees: acct.feesTotal, funding: acct.fundingTotal, closedQty: acct.closedQtyTotal }
            : await getActualCloseResult(store, trade);
        let exitPrice;
        let pnl;
        let closedAt;
        let source = 'estimated';

        if (actual) {
            exitPrice = actual.exitPrice;
            pnl = actual.pnl;
            closedAt = actual.closedAt;
            source = 'exchange';
        } else {
            try {
                exitPrice = (await getLastPrice(trade.symbol, market)) || trade.entryPrice;
            } catch (_) {
                exitPrice = trade.entryPrice;
            }
            const isLong = trade.side === 'LONG';
            // If the exchange is unreachable, the SL/TP level is a much better
            // estimate than the current last price after a delayed poll.
            if (trade.sl != null && (isLong ? exitPrice <= trade.sl : exitPrice >= trade.sl)) {
                exitPrice = trade.sl;
                source = 'estimated_sl';
            } else if (trade.tp != null && (isLong ? exitPrice >= trade.tp : exitPrice <= trade.tp)) {
                exitPrice = trade.tp;
                source = 'estimated_tp';
            }
            closedAt = new Date();
        }

        const closeType = resolveCloseType(trade, exitPrice);
        if (!Number.isFinite(pnl)) {
            pnl = (exitPrice - trade.entryPrice) * (trade.quantity || 0.01) * (trade.side === 'LONG' ? 1 : -1);
        }
        if (!Number.isFinite(pnl)) pnl = 0;
        const pnlPct = trade.entryPrice ? pnl / (trade.entryPrice * (trade.quantity || 0.01)) * 100 : null;
        const conditionsMet = {
            ...(trade.conditionsMet || {}),
            closeSource: source,
            ...(actual?.fees != null ? { fees: actual.fees } : {}),
            ...(actual?.funding != null ? { funding: actual.funding } : {}),
            ...(actual?.closedQty != null ? { closedQty: actual.closedQty } : {}),
        };

        await BotTrade.findByIdAndUpdate(
            trade._id,
            { status: 'closed', exitPrice, closedAt, pnl, conditionsMet },
        ).catch(() => {});
        const action = closeType === 'sl_hit' ? 'SL hit' : closeType === 'tp_hit' ? 'TP hit' : 'Closed';
        addLog(
            userId,
            'trade',
            `${trade.symbol} ${action} @ ${exitPrice} | PnL: ${pnl.toFixed(4)} USDT${source === 'exchange' ? '' : ' (estimated)'}`,
        );
        emit(userId, 'strategy:trade_closed', { symbol: trade.symbol, type: closeType, pnl, exitPrice });
        // In-app trade notification (respects the user's trade preference).
        const closeLabel = closeType === 'sl_hit' ? 'Stop loss hit' : closeType === 'tp_hit' ? 'Take profit hit' : 'Position closed';
        const pnlText = `${pnl >= 0 ? '+' : ''}${Number(pnl || 0).toFixed(2)} USDT`;
        notifications.notifyTrade(userId, {
            title: `${closeLabel}: ${notifications.displaySymbol(trade.symbol)} ${pnlText}`,
            body: `${trade.side} closed at ${exitPrice} · entry ${trade.entryPrice}${source === 'exchange' ? '' : ' (estimated)'}${strategyDoc?.name ? ` · ${strategyDoc.name}` : ''}`,
            link: '/journal',
            data: { symbol: trade.symbol, side: trade.side, exitPrice, entryPrice: trade.entryPrice, pnl, pnlPct, closeType, tradeId: String(trade._id || '') },
        }).catch(() => {});

        if (webhook && closeType !== 'closed') {
            sendStrategyBotAlert(webhook, closeType, {
                symbol: trade.symbol, direction: trade.side,
                entryPrice: trade.entryPrice, exitPrice,
                pnl, pnlPct, strategyName: strategyDoc?.name,
            }).catch(() => {});
        }
        if (tgSettings && closeType !== 'closed') {
            sendTelegramStrategyBotAlert(tgSettings.botToken, tgSettings.chatId, closeType, {
                symbol: trade.symbol, direction: trade.side,
                entryPrice: trade.entryPrice, exitPrice,
                pnl, pnlPct, strategyName: strategyDoc?.name,
            }).catch(() => {});
        }
    }
}

// Reconcile open trades that the exchange already closed (TP/SL, liquidation or
// a manual exchange close) while the local bot was stopped. Without this, a
// drawdown stop leaves a stale open trade and the Bots page shows a position
// that no longer exists. Only closes a trade when the exchange returns an
// actual closing fill, so an API outage can never fabricate an exit/PnL.
const _reconcileAt = new Map();
const _reconcileInFlight = new Map();

async function _reconcileOpenTradesNow(userId) {
    // Alert-only trades are simulated records with no exchange position —
    // reconciling them against the exchange would fabricate a close (BOT-07).
    const openTrades = await BotTrade.find({ userId, status: 'open', 'conditionsMet.alertOnly': { $ne: true } }).lean();
    if (!openTrades.length) return { checked: 0, closed: 0, trades: [] };

    const strategyIds = [...new Set(openTrades.map((trade) => String(trade.strategyId)))];
    const strategies = await Strategy.find({ _id: { $in: strategyIds }, userId }).lean().catch(() => []);
    const strategyById = new Map(strategies.map((strategy) => [String(strategy._id), strategy]));

    // Group by execution account so one positions request covers every trade
    // that shares the same store.
    const groups = new Map();
    for (const trade of openTrades) {
        const strategy = strategyById.get(String(trade.strategyId));
        const isOanda = trade.exchange === 'oanda' || trade.assetClass === 'forex'
            || strategy?.venue === 'oanda' || strategy?.exchange === 'oanda';
        const exchange = isOanda ? 'oanda' : (trade.exchange === 'bybit' ? 'bybit' : (strategy?.exchange === 'bybit' ? 'bybit' : 'binance'));
        const account = strategy?.exchangeAccount || '';
        const key = `${exchange}:${account}`;
        if (!groups.has(key)) groups.set(key, { exchange, account, trades: [] });
        groups.get(key).trades.push(trade);
    }

    let closedCount = 0;
    const closedTrades = [];

    for (const group of groups.values()) {
        const store = await getExecutionStore(userId, group.exchange, group.account).catch(() => null);
        if (!store) continue;

        let positions;
        try {
            positions = await getExchangePositions(store);
        } catch (_) {
            // Exchange unavailable: keep the trades open rather than guessing.
            continue;
        }
        const openSymbols = new Set(positions.map((position) => String(position.symbol).toUpperCase()));

        for (const trade of group.trades) {
            // BOT-17: same quantity accounting as the live scan cycle — partial closes
            // update the open trade; only a fully accounted close marks it closed.
            const acct = await getExchangeCloseAccounting(store, trade);
            if (acct && !acct.closed) {
                await applyPartialCloseAccounting(userId, trade, acct, { reconciled: true });
                continue;
            }
            if (!acct && openSymbols.has(String(trade.symbol).toUpperCase())) continue;

            const actual = (acct && acct.closed)
                ? { exitPrice: acct.exitPrice, pnl: acct.pnlSoFar, closedAt: acct.closedAt, source: 'exchange', fees: acct.feesTotal, funding: acct.fundingTotal, closedQty: acct.closedQtyTotal }
                : await getActualCloseResult(store, trade);
            if (!actual) continue; // no verified closing fill — leave untouched

            let pnl = Number(actual.pnl);
            if (!Number.isFinite(pnl)) {
                pnl = (actual.exitPrice - trade.entryPrice)
                    * (trade.quantity || 0.01)
                    * (trade.side === 'LONG' ? 1 : -1);
            }
            if (!Number.isFinite(pnl)) pnl = 0;

            const closeType = resolveCloseType(trade, actual.exitPrice);
            const conditionsMet = {
                ...(trade.conditionsMet || {}),
                closeSource: 'exchange',
                reconciled: true,
                ...(actual.fees != null ? { fees: actual.fees } : {}),
                ...(actual.funding != null ? { funding: actual.funding } : {}),
                ...(actual.closedQty != null ? { closedQty: actual.closedQty } : {}),
            };
            const updated = await BotTrade.findOneAndUpdate(
                { _id: trade._id, status: 'open' },
                {
                    status: 'closed',
                    exitPrice: actual.exitPrice,
                    closedAt: actual.closedAt || new Date(),
                    pnl,
                    conditionsMet,
                },
                { new: true },
            );
            if (!updated) continue; // another reconciler closed it first
            const action = closeType === 'sl_hit' ? 'SL hit' : closeType === 'tp_hit' ? 'TP hit' : 'Closed';
            addLog(userId, 'trade', `${trade.symbol} ${action} @ ${actual.exitPrice} | PnL: ${pnl.toFixed(4)} USDT (reconciled)`);
            emit(userId, 'strategy:trade_closed', {
                symbol: trade.symbol, type: closeType, pnl, exitPrice: actual.exitPrice,
            });
            closedTrades.push({
                id: String(trade._id), symbol: trade.symbol, closeType, exitPrice: actual.exitPrice, pnl,
            });
            closedCount += 1;
        }
    }

    return { checked: openTrades.length, closed: closedCount, trades: closedTrades };
}

// Public reconciler. Throttled callers (API polls) can pass throttleMs; the
// in-flight guard stops two tabs/requests from reconciling the same user twice.
async function reconcileOpenTrades(userId, { throttleMs = 0 } = {}) {
    const key = String(userId);
    if (throttleMs > 0) {
        const last = _reconcileAt.get(key) || 0;
        if (Date.now() - last < throttleMs) {
            return { checked: 0, closed: 0, trades: [], skipped: true };
        }
    }
    if (_reconcileInFlight.has(key)) return _reconcileInFlight.get(key);

    if (throttleMs > 0) _reconcileAt.set(key, Date.now());
    const task = _reconcileOpenTradesNow(userId)
        .catch(() => ({ checked: 0, closed: 0, trades: [] }))
        .finally(() => _reconcileInFlight.delete(key));
    _reconcileInFlight.set(key, task);
    return task;
}

// Close an open strategy position and update the local trade/PnL record.
// Returns true when the position was actually closed (or alerted in alert-only
// mode), false when the exchange close failed and the trade should be retried.
async function closeStrategyPosition(userId, strategyId, symbol, openPos, ind, alertOnly, reason, store) {
    const isAlertTrade = Boolean(alertOnly) || openPos?.conditionsMet?.alertOnly === true;
    addLog(userId, 'signal', `${symbol} — ${reason}, closing position`);
    emit(userId, 'strategy:conditions_met', { symbol, side: 'EXIT', conditions: reason });

    // BOT-07: alert-only exits close the recorded (simulated) BotTrade exactly
    // like a live exit — minus the exchange order — so the record does not stay
    // open forever, re-firing alerts and blocking new entries.
    if (isAlertTrade) {
        const exitPrice = Number(ind?.price) || Number(openPos.entryPrice) || 0;
        const qty = Number(openPos.quantity) || 0;
        let pnl = qty > 0
            ? (exitPrice - Number(openPos.entryPrice)) * qty * (openPos.side === 'LONG' ? 1 : -1)
            : 0;
        if (!Number.isFinite(pnl)) pnl = 0;
        const closedAt = new Date();
        const conditionsMet = {
            ...(openPos.conditionsMet || {}),
            closeSource: 'alert_only',
            exitReason: reason,
            alertExit: true,
        };
        try {
            // Only the open -> closed transition writes: a repeated scan can
            // never close the same alert trade twice.
            const updated = await BotTrade.updateOne(
                { _id: openPos._id, status: 'open' },
                { status: 'closed', closedAt, exitPrice, pnl, conditionsMet },
            );
            if (updated && updated.modifiedCount === 0) return true; // already closed by a concurrent scan
            await consumeExternalSignal(ind._pendingSignal, strategyId);
            addLog(userId, 'trade', `${symbol} alert exit @ ${exitPrice} | PnL: ${pnl.toFixed(4)} USDT (alert-only — no order placed)`);
            emit(userId, 'strategy:trade_closed', { symbol, type: 'alert_exit', pnl, exitPrice });
            await sendStrategyAlert(
                userId,
                `🔔 STRATEGY EXIT ALERT — ${symbol}\nReason: ${reason}\nPrice: ${exitPrice}\n${new Date().toLocaleString('en-US', { timeZone: 'Asia/Karachi' })} PKT`,
            ).catch(() => {});
            return true;
        } catch (e) {
            addLog(userId, 'error', `Alert exit bookkeeping failed ${symbol}: ${e.message}`);
            return false;
        }
    }

    try {
        // BOT-03: close only this trade's recorded quantity/trade/leg, never a
        // symbol-wide flatten that would take manual or other bots' positions too.
        const result = await closeExternalPosition(userId, symbol, store, openPos);
        if (!result.closed) {
            if (result.partial) {
                throw new Error(`Only part of the position was closed (${result.qty} of ${result.requestedQty}); remaining quantity stays open with its protection — the next scan retries the rest.`);
            }
            throw new Error('No matching exchange position found.');
        }

        // Read the real fill so the recorded exit/PnL is not the last tick.
        let actual = null;
        if (store?.venue === 'oanda' || store?.exchange === 'oanda') {
            // OANDA's position-close response already carries the closing fill,
            // realized P/L and timestamp for the trade(s) just closed.
            actual = {
                exitPrice: result.price || null,
                pnl: Number.isFinite(Number(result.pnl)) ? Number(result.pnl) : null,
                closedAt: result.closedAt ? new Date(result.closedAt) : new Date(),
                source: 'exchange',
            };
        } else {
            actual = await getActualCloseResult(store, openPos);
            if (!actual) {
                await new Promise((resolve) => setTimeout(resolve, 500));
                actual = await getActualCloseResult(store, openPos);
            }
        }
        const exitPrice = actual?.exitPrice || result.price || ind.price;
        let pnl = actual?.pnl;
        if (!Number.isFinite(pnl)) {
            pnl = (exitPrice - openPos.entryPrice) * (openPos.quantity || 0) * (openPos.side === 'LONG' ? 1 : -1);
        }
        if (!Number.isFinite(pnl)) pnl = 0;
        const source = actual ? 'exchange' : 'estimated';
        const conditionsMet = { ...(openPos.conditionsMet || {}), closeSource: source };
        await BotTrade.updateOne(
            { _id: openPos._id },
            { status: 'closed', closedAt: actual?.closedAt || new Date(), exitPrice, pnl, conditionsMet },
        );
        await consumeExternalSignal(ind._pendingSignal, strategyId);
        addLog(userId, 'trade', `${symbol} exit filled @ ${exitPrice} | PnL: ${pnl.toFixed(4)} USDT${source === 'exchange' ? '' : ' (estimated)'}`);
        return true;
    } catch (e) {
        addLog(userId, 'error', `Exit order failed ${symbol}: ${e.message}`);
        return false;
    }
}

function collectIfTimeframes(chain, set) {
    for (const block of chain || []) {
        if (block.timeframe) set.add(String(block.timeframe).toLowerCase());
        collectIfTimeframes(block.children || [], set);
    }
}

function collectIfConditions(chain, list) {
    for (const block of chain || []) {
        list.push(...(block.conditions || []));
        collectIfConditions(block.children || [], list);
    }
}

function collectIfActions(chain, list) {
    for (const block of chain || []) {
        list.push(...(block.actions || []));
        collectIfActions(block.children || [], list);
    }
}

// VERIFY-C1: every timeframe a block can be evaluated on must be fetched:
// IF-branch timeframes, per-block timeframes on filters / exit conditions /
// branch conditions (nested included), and the strategy primary timeframe
// (filters/exits without their own timeframe evaluate there). Previously
// only branch timeframes were collected, so a filter/exit block timeframe
// that did not coincide with a branch timeframe was silently ignored.
function collectBlockTimeframes(strategy, set) {
    const blocks = strategy.blocks || {};
    const visitList = (list) => {
        for (const block of list || []) {
            if (block?.timeframe) set.add(normalizeTimeframe(block.timeframe));
        }
    };
    visitList(blocks.filters);
    visitList(blocks.exitConditions);
    visitList(blocks.conditions);
    const visitChain = (chain) => {
        for (const branch of chain || []) {
            visitList(branch.conditions);
            visitChain(branch.children);
        }
    };
    visitChain(blocks.ifBlocks);
}

function getStrategyTimeframes(strategy) {
    const ordered = new Set();
    collectIfTimeframes(strategy.blocks?.ifBlocks || [], ordered);
    collectBlockTimeframes(strategy, ordered);
    // Primary last (branch order preserved for existing strategies); it must
    // be present so no-timeframe filters/exits read the strategy timeframe.
    ordered.add(normalizeTimeframe(strategy.timeframe || '5m'));
    if (!strategy.blocks?.ifBlocks?.length) {
        for (const value of strategy.extraTimeframes || []) {
            if (value) ordered.add(normalizeTimeframe(value));
        }
    }
    return [...ordered].filter(Boolean).slice(0, MAX_SIGNAL_TIMEFRAMES);
}

// ── Scan cycle ───────────────────────────────────────────────
async function runScanCycle(userId, candlesFetcherOverride = null) {
    const bot = bots.get(userId);
    if (!bot || bot.status === 'stopped' || bot.paused) return;

    try {
        const strategy = await Strategy.findById(bot.strategyId).lean();
        // Bug 1+2: bail if startBot replaced this bot while we were awaiting
        if (bots.get(userId) !== bot) return;
        if (!strategy || !strategy.isActive) { await stopBot(userId); return; }

        const blocks    = strategy.blocks || { filters: [], ifBlocks: [], exitConditions: [] };
        const defaultCoins = (strategy.assetClass === 'forex' || strategy.venue === 'oanda' || strategy.exchange === 'oanda')
            ? ['EUR_USD'] : ['BTCUSDT', 'ETHUSDT'];
        const coins     = strategy.coins?.length ? strategy.coins : defaultCoins;
        const maxTPD    = strategy.maxTradesPerDay || 3;
        const tf        = strategy.timeframe || '5m';
        const signalTimeframes = getStrategyTimeframes(strategy);
        addLog(userId, 'info', `Signal timeframes: ${signalTimeframes.join(', ')} | check every ${strategy.scanInterval || 30}s`);

        // Guardrail: max trades per day. BOT-20: the ledger is the BotTrade collection —
        // entries are written BEFORE any order (BOT-01/02), so pending/open/failed
        // attempts count, not only closed trades (forex entries included). Daily limits
        // reset at 00:00 Pakistan Standard Time (UTC+5): getPKTDayStart().
        const dayStart    = getPKTDayStart();
        let tradesToday = await BotTrade.countDocuments({
            userId, strategyId: bot.strategyId, openedAt: { $gte: dayStart },
        });
        addLog(userId, 'info', `Trades today (PKT, resets 00:00 UTC+5): ${tradesToday}/${maxTPD}`);
        let tradesLimitReached = tradesToday >= maxTPD;
        if (tradesLimitReached) {
            if (!bot.warnedTradesLimit) {
                addLog(userId, 'warn', `Max trades reached: ${tradesToday}/${maxTPD} — new entries paused; managing open positions`);
                bot.warnedTradesLimit = true;
            }
        } else {
            bot.warnedTradesLimit = false;
        }

        const strategyExchange = (strategy.venue === 'oanda' || strategy.assetClass === 'forex' || strategy.exchange === 'oanda')
            ? 'oanda'
            : (strategy.exchange === 'bybit' ? 'bybit' : 'binance');
        const store = await getExecutionStore(userId, strategyExchange, strategy.exchangeAccount);
        if (store) store.strategyId = String(bot?.strategyId || strategy?._id || '');
        if (strategyExchange === 'oanda' && !store) {
            addLog(userId, 'warn', 'OANDA is not connected — cannot fetch OANDA candles or execute. Connect OANDA Live or the Scanr demo account in Settings.');
            return;
        }
        const market = marketForStrategy(strategy, store);
        const candlesFetcher = candlesFetcherOverride
            || ((symbol, interval, limit) => fetchCandlesForMarket(market, symbol, interval, limit));
        const candleCacheKey = candlesFetcherOverride ? 'test:override' : marketKey(market);
        const alertOnly = !store;
        if (alertOnly) {
            addLog(userId, 'info', `No ${strategyExchange === 'oanda' ? 'OANDA' : strategyExchange === 'binance' ? 'Binance' : 'Bybit'} API credentials — running in alert-only mode`);
        } else {
            const executionLabel = store.demo
                ? 'Scanr Demo (paper)'
                : strategyExchange === 'oanda'
                    ? 'OANDA Live'
                    : store.exchange === 'binance'
                        ? 'Binance Live'
                        : (store.env === 'testnet' ? 'Bybit Demo' : 'Bybit Live');
            addLog(userId, 'info', `Execution account: ${executionLabel}`);
        }

        // BOT-01/02: entries left `pending` by a timeout/crash are resolved against
        // the venue by their client order id (adopt a fill, or mark failed) before
        // scanning for new signals.
        await reconcilePendingEntries(userId, store, bot.strategyId);

        // Check if any open BotTrades were closed on Bybit (TP/SL hit)
        await checkClosedTrades(userId, store, bot.strategyId, market);

        bot.status = 'scanning';
        bot.lastScan = Date.now();
        emit(userId, 'strategy:scan_started', { total: coins.length });

        // Normalise blocks: support old format (conditions/actions) and new (ifBlocks)
        const filters = blocks.filters || [];
        let ifBlocks = blocks.ifBlocks;
        if (!ifBlocks) {
            // Migrate old format
            ifBlocks = [{ type: 'if', conditions: blocks.conditions || [], actions: blocks.actions || [] }];
        }
        const exitConditions = blocks.exitConditions || [];

        // Collect all condition blocks (including nested IF children) for
        // indicator period detection.
        const allCondBlocks = [...filters, ...exitConditions];
        collectIfConditions(ifBlocks, allCondBlocks);
        const allActionBlocks = [];
        collectIfActions(ifBlocks, allActionBlocks);
        const { emaPeriods, smaPeriods, mtfTimeframes, indicatorParams } = getNeededPeriods([...allCondBlocks, ...allActionBlocks]);

        // Custom Indicator Builder definitions referenced by this strategy.
        const customDefsById = await loadCustomIndicatorDefs(
            userId,
            customIndicatorIdsFromBlocks([...allCondBlocks, ...allActionBlocks]),
        );

        // ── Position / concurrency guard ──
        // Always read the exchange live. On error → block new entries (safe),
        // but still let the loop manage exits for existing positions.
        let exchangePositions = [];
        let posApiError = null;
        try {
            exchangePositions = store ? await getExchangePositions(store) : [];
        } catch (e) {
            posApiError = e.message;
        }

        const strategySymbols = new Set(coins.map((coin) => String(coin).toUpperCase()));
        const liveStrategyPositions = exchangePositions.filter((position) => (
            strategySymbols.has(String(position.symbol).toUpperCase())
        ));
        const liveStrategySymbols = new Set(
            liveStrategyPositions.map((position) => String(position.symbol).toUpperCase())
        );
        const openDbTrades = await BotTrade.find({
            userId, strategyId: bot.strategyId, status: 'open',
        }).select('symbol').lean().catch(() => []);

        // Count unique symbols: the DB and the exchange may both know about the
        // same position. Positions on symbols outside this strategy are ignored
        // so manual trades on another coin cannot block the bot.
        const occupiedSymbols = new Set();
        for (const trade of openDbTrades) occupiedSymbols.add(String(trade.symbol).toUpperCase());
        for (const symbol of liveStrategySymbols) occupiedSymbols.add(symbol);
        const openPositionCount = occupiedSymbols.size;
        const maxConcurrent = Math.max(1, Number(strategy.maxConcurrentPositions) || 1);
        let positionsOpen = openPositionCount;

        const exchangeLabel = strategyExchange === 'oanda' ? 'OANDA' : strategyExchange === 'binance' ? 'Binance' : 'Bybit';
        if (posApiError) {
            if (bot.lastPosApiError !== posApiError) {
                addLog(userId, 'warn', `${exchangeLabel} position API error — blocking new entries until it recovers: ${posApiError}`);
            }
            bot.lastPosApiError = posApiError;
        } else {
            bot.lastPosApiError = null;
            if (!liveStrategyPositions.length && openDbTrades.length) {
                addLog(userId, 'warn', 'Position flag mismatch — exchange shows no position on strategy symbols; stale DB trade will be reconciled');
            }
        }

        if (!posApiError) {
            const detail = liveStrategyPositions.length
                ? ` (${liveStrategyPositions.map((p) => p.symbol).join(', ')})`
                : '';
            const exitsOnly = positionsOpen >= maxConcurrent || tradesLimitReached;
            addLog(
                userId,
                'info',
                `${exchangeLabel} check — ${positionsOpen}/${maxConcurrent} position(s) open${detail}${exitsOnly ? ' — exits only' : ' — scanning for new setups'}`,
            );
        }

        // BOT-20: drawdown guards include the UNREALISED PnL of this strategy's open
        // positions (live position lookup above) — not only closed trades. Profitable
        // open positions never offset a breach (Math.min(0, ...)).
        // Daily limits reset at 00:00 Pakistan Standard Time (UTC+5) — getPKTDayStart().
        const unrealisedPnl = liveStrategyPositions.reduce(
            (sum, p) => sum + (Number(p.unrealisedPnl ?? p.unrealizedPnl) || 0), 0,
        );
        const openPnlForDrawdown = Math.min(0, unrealisedPnl);
        const maxDrawdownLimit = Number(strategy.maxDrawdownLimit) || 0;
        if (maxDrawdownLimit > 0) {
            const runStartedAt = strategy.runStartedAt ? new Date(strategy.runStartedAt) : new Date(0);
            const closedTrades = await BotTrade.find({
                userId, strategyId: bot.strategyId, status: { $ne: 'open' },
                closedAt: { $gte: runStartedAt },
            }).sort({ closedAt: 1 }).select('pnl').lean();
            let equity = 0;
            let peak = 0;
            let drawdown = 0;
            for (const trade of closedTrades) {
                equity += Number(trade.pnl) || 0;
                if (equity > peak) peak = equity;
                const dd = peak - equity;
                if (dd > drawdown) drawdown = dd;
            }
            // Include the open loss: equity now = realised equity + open PnL.
            const drawdownNow = Math.max(drawdown, peak - (equity + openPnlForDrawdown));
            if (drawdownNow >= maxDrawdownLimit) {
                addLog(userId, 'warn', `Max drawdown reached for this deployment: $${drawdownNow.toFixed(2)} / $${maxDrawdownLimit}${unrealisedPnl < 0 ? ` (incl. $${Math.abs(unrealisedPnl).toFixed(2)} open loss)` : ''} — stopping bot`);
                await stopBot(userId);
                return;
            }
        }

        // Guardrail: daily drawdown = closed PnL today + unrealised PnL of open positions
        // (checked every scan, even when max trades are reached).
        const dailyDrawdownLimit = Number(strategy.dailyDrawdownLimit) || 0;
        let dailyRealisedToday = 0;
        if (dailyDrawdownLimit > 0) {
            const closedToday = await BotTrade.find({
                userId, strategyId: bot.strategyId, closedAt: { $gte: dayStart }, status: 'closed',
            }).select('pnl').lean();
            dailyRealisedToday = closedToday.reduce((sum, trade) => sum + (Number(trade.pnl) || 0), 0);
            const todayPnl = dailyRealisedToday + unrealisedPnl;
            if (todayPnl < 0 && Math.abs(todayPnl) >= dailyDrawdownLimit) {
                addLog(userId, 'warn', `Daily drawdown reached: -$${Math.abs(todayPnl).toFixed(2)} (realised $${dailyRealisedToday.toFixed(2)}, open $${unrealisedPnl.toFixed(2)}) / $${dailyDrawdownLimit} — stopping bot`);
                await stopBot(userId);
                return;
            }
        }

        let foundSignals = 0;

        // Fresh, unconsumed external signals for this strategy. Expired or
        // already-used signals are ignored so a stale alert can never open a
        // trade after the fact.
        const externalSignals = await ExternalSignal.find({
            userId,
            consumedAt: null,
            expiresAt: { $gt: new Date() },
            $or: [
                { strategyId: '' },
                { strategyId: String(bot.strategyId) },
                { strategyId: { $exists: false } },
            ],
        }).sort({ receivedAt: -1 }).limit(100).lean().catch(() => []);
        if (externalSignals.length) {
            addLog(userId, 'info', `${externalSignals.length} external signal(s) available this scan`);
        }

        for (let i = 0; i < coins.length; i++) {
            const sym = coins[i];
            emit(userId, 'strategy:scan_progress', { scanned: i + 1, total: coins.length, symbol: sym });

            try {
                const byTimeframe = await calcIndicatorsForTimeframes(
                    sym, signalTimeframes, emaPeriods, smaPeriods, mtfTimeframes, indicatorParams,
                    candlesFetcher, candleCacheKey,
                );
                if (customDefsById.size) attachCustomToByTimeframe(byTimeframe, customDefsById);
                const ind = byTimeframe[normalizeTimeframe(tf)] || Object.values(byTimeframe)[0];
                if (!ind) throw new Error('No indicator data returned for the selected timeframes.');
                ind.byTimeframe = byTimeframe;

                // One-time debug log on first scan — verify values match scanner
                if (!_debugFirstScan.has(userId) && sym === coins[0]) {
                    _debugFirstScan.add(userId);
                    addLog(userId, 'info', `DEBUG ${sym} indicators — RSI: ${ind.rsi?.toFixed(1)} | MACD hist: ${ind.macd?.hist?.toFixed(4)} | ATR: ${ind.atr?.toFixed(4)} | Vol×: ${ind.volumeRatio?.toFixed(2)} | Price: ${ind.price}`);
                }
                // ── Check open position for exit conditions first ──
                // Exit rules must still work when entry filters no longer pass.
                ind.externalSignals = externalSignals.filter(
                    (signal) => String(signal.symbol).toUpperCase() === sym
                );
                const openPos = await BotTrade.findOne({ userId, strategyId: bot.strategyId, symbol: sym, status: 'open' });
                if (openPos) {
                    ind.tradeDir = openPos.side === 'SHORT' ? 'bearish' : 'bullish';
                    let exitReason = null;

                    // 0) Optional time-based exit: close after N closed bars on the
                    // strategy timeframe (BOT-29 — counted from closed candles, not
                    // wall-clock time since entry, so a mid-bar entry waits for whole
                    // bars and a scan delay can never trigger it early).
                    const timeExitBars = Math.max(0, Math.round(Number(openPos.conditionsMet?.timeExitBars) || 0));
                    if (timeExitBars > 0) {
                        const tfKey = String(strategy.timeframe || '5m').toLowerCase();
                        const tfMs = { '1m': 60000, '3m': 180000, '5m': 300000, '15m': 900000, '30m': 1800000, '1h': 3600000, '2h': 7200000, '4h': 14400000, '1d': 86400000 }[tfKey] || 300000;
                        const openedMs = new Date(openPos.openedAt || openPos.createdAt || 0).getTime();
                        const barsHeld = countClosedBarsSince(ind.candles5m, openedMs, tfMs);
                        if (barsHeld >= timeExitBars) exitReason = `time-exit (${timeExitBars} bars)`;
                    }

                    // 1) Dedicated Exit Conditions zone.
                    if (exitConditions.length > 0) {
                        ind._pendingSignal = null;
                        ind._logMsgs = [];
                        if (evaluateConditionBlocks(exitConditions, ind)) {
                            exitReason = 'exit-conditions';
                        }
                        ind._logMsgs = [];
                    }

                    // 2) EXIT_POSITION action inside an IF / ELSE-IF / ELSE block.
                    if (!exitReason) {
                        ind._pendingSignal = null;
                        ind._logMsgs = [];
                        const exitAction = findExitAction(
                            ifBlocks,
                            ind,
                            openPos.side === 'SHORT' ? 'bearish' : 'bullish'
                        );
                        if (exitAction) exitReason = exitAction.reason;
                        ind._logMsgs = [];
                    }

                    if (exitReason) {
                        const closed = await closeStrategyPosition(
                            userId, bot.strategyId, sym, openPos, ind, alertOnly, exitReason, store
                        );
                        if (closed) {
                            foundSignals++;
                            positionsOpen = Math.max(0, positionsOpen - 1);
                        }
                    }
                    continue; // Already in a trade — skip entry logic
                }

                // Concurrency guard: one position per symbol, and no new entries
                // once the configured number of positions is open.
                if (posApiError) continue;
                if (positionsOpen >= maxConcurrent) continue;
                if (liveStrategySymbols.has(String(sym).toUpperCase())) {
                    addLog(userId, 'info', `${sym} already has an exchange position — skipping entry`);
                    continue;
                }

                // BOT-20: re-evaluate the daily guards BEFORE EVERY entry. The trade count
                // comes from the durable ledger (BotTrade rows are written before any order
                // — BOT-01/02), so entries taken earlier in this same scan are already
                // counted, and any unrealised loss on open positions counts toward the
                // daily drawdown limit (dailyDrawdownLimit, reset 00:00 PKT / UTC+5).
                tradesToday = await BotTrade.countDocuments({
                    userId, strategyId: bot.strategyId, openedAt: { $gte: dayStart },
                });
                if (tradesToday >= maxTPD) {
                    tradesLimitReached = true;
                    if (!bot.warnedTradesLimit) {
                        addLog(userId, 'warn', `Max trades reached: ${tradesToday}/${maxTPD} — new entries paused; managing open positions`);
                        bot.warnedTradesLimit = true;
                    }
                    continue;
                }
                if (dailyDrawdownLimit > 0 && (dailyRealisedToday + unrealisedPnl) < 0
                    && Math.abs(dailyRealisedToday + unrealisedPnl) >= dailyDrawdownLimit) {
                    addLog(userId, 'warn', `Daily drawdown limit reached before ${sym} entry: -$${Math.abs(dailyRealisedToday + unrealisedPnl).toFixed(2)} / $${dailyDrawdownLimit} — entry skipped`);
                    continue;
                }

                // VERIFY-C7: legacy trading hours gate entries live exactly as
                // in backtests (exits above are never gated).
                if (!legacyTradingHoursAllows(strategy)) {
                    if (!bot.warnedTradingHours) {
                        addLog(userId, 'info', `Outside legacy trading hours (${strategy.tradingHoursFrom}–${strategy.tradingHoursTo} PKT) — new entries paused; managing open positions`);
                        bot.warnedTradingHours = true;
                    }
                    continue;
                }
                bot.warnedTradingHours = false;

                // ── Nested IF / ELSE IF / ELSE evaluation ──
                ind._pendingSignal = null;
                const matchedBranch = findMatchingIfBranch(ifBlocks, ind, {
                    filters,
                    depth: 1,
                    parentTradeDir: 'bullish',
                });

                if (matchedBranch) {
                    const ifBlock = matchedBranch.ifBlock;
                    const actions = ifBlock.actions || [];
                    const entryBlock = getEntryBlock(actions);
                    const isAlertOnly = actions.some(b => b.type === 'ALERT_ONLY') || alertOnly;
                    const isExitAction = actions.some(b => b.type === 'EXIT_POSITION');
                    const branchInd = matchedBranch.frame || ind;
                    const blockEvalStr = matchedBranch.blockEvalStr;
                    const signalCandleTime = lastClosedCandleTime(branchInd) ?? lastClosedCandleTime(ind);

                    if (!entryBlock && isExitAction) {
                        addLog(userId, 'info', `${sym} matched an exit action but no position is open — nothing to do`);
                    } else if (!entryBlock && !isAlertOnly) {
                        addLog(userId, 'warn', `${sym} matched ${ifBlock.type.toUpperCase()} but has no entry action — skipping`);
                    } else if (ind._pendingSignal && entryBlock && !signalActionMatchesBranch(ind._pendingSignal.action, 'entry')) {
                        // BOT-37: e.g. a "close" alert matching an entry branch
                        // (direction "any") must never open a position.
                        addLog(userId, 'warn', `${sym} TradingView "${ind._pendingSignal.action}" signal matched an entry branch — ignored (close signals cannot open positions)`);
                        await consumeExternalSignal(ind._pendingSignal, bot.strategyId);
                        ind._pendingSignal = null;
                    } else {
                        // BOT-08/09: one signal per strategy+symbol per closed candle.
                        // An open trade already blocks this symbol above; this also
                        // blocks re-entry on the candle where a trade just closed
                        // (TP/SL/exit) and stops alert-only entries re-alerting on the
                        // same candle. A new closed candle allows entry again.
                        if (signalCandleTime != null) {
                            const priorSignal = await findPriorSignalTrade(userId, bot.strategyId, sym, signalCandleTime);
                            if (priorSignal) {
                                let blocking = priorSignal.status !== 'failed';
                                if (priorSignal.status === 'pending') {
                                    // BOT-01/02: the earlier attempt's outcome is unresolved —
                                    // ask the venue by client id. Filled → the record becomes
                                    // open; proven absent → failed and a fresh attempt is allowed
                                    // with the SAME deterministic client order id (no duplicate).
                                    const resolved = await reconcilePendingEntryTrade(userId, priorSignal, store, {
                                        actions, atr: resolveEntryAtr(actions, branchInd), signal: ind._pendingSignal,
                                    });
                                    if (resolved?.status === 'failed') blocking = false;
                                    else if (resolved?.status === 'open') {
                                        positionsOpen += 1;
                                        foundSignals++;
                                    }
                                }
                                if (blocking) {
                                    addLog(userId, 'info', `${sym} already signalled on this candle — waiting for a new closed candle before re-entry`);
                                    continue;
                                }
                            }
                        }

                        const entryDir = getEntryDirection(entryBlock);
                        if (!entryDir) {
                            addLog(userId, 'error', `${sym} entry direction is invalid — entry rejected (fail closed)`);
                            continue;
                        }
                        const side = entryDir === 'bearish' ? 'Sell' : 'Buy';
                        const dir  = entryDir === 'bearish' ? 'SHORT' : 'LONG';
                        const leverage = getEntryLeverage(entryBlock);
                        const branchPath = (matchedBranch.path || []).map((block) => block.timeframe || 'primary');
                        const isForex = strategyExchange === 'oanda';
                        const timeExitBars = Math.max(0, Math.round(Number(entryBlock?.params?.timeExitBars) || 0));

                        emit(userId, 'strategy:conditions_met', { symbol: sym, side: dir, conditions: blockEvalStr });

                        if (isAlertOnly) {
                            // BOT-07/08: record the alert as a simulated BotTrade so the
                            // exit logic can close it and the alert fires once per signal.
                            try {
                                await BotTrade.create({
                                    userId, strategyId: bot.strategyId, exchange: strategyExchange, symbol: sym, side: dir,
                                    entryPrice: branchInd.price, sl: null, tp: null, quantity: 0, units: 0,
                                    assetClass: isForex ? 'forex' : 'crypto', leverage: 1, status: 'open',
                                    conditionsMet: {
                                        conditions: blockEvalStr,
                                        depth: matchedBranch.depth,
                                        timeframes: branchPath,
                                        alertOnly: true,
                                        signalCandleTime,
                                        timeExitBars,
                                    },
                                });
                            } catch (e) {
                                addLog(userId, 'error', `Alert record failed ${sym}: ${e.message} — alert skipped to avoid duplicates`);
                                continue;
                            }
                            addLog(userId, 'signal', `${sym} matched ${ifBlock.type.toUpperCase()} (${blockEvalStr}) → alert-only`);
                            try {
                                await sendStrategyAlert(userId, `🔔 STRATEGY ALERT — ${sym}\nStrategy: ${strategy.name}\nSignal: ${dir}\nBlock: ${ifBlock.type}\nPrice: ${branchInd.price}\n${new Date().toLocaleString('en-US', { timeZone: 'Asia/Karachi' })} PKT`);
                            } catch (_) {}
                            await consumeExternalSignal(ind._pendingSignal, bot.strategyId);
                            foundSignals++;
                            positionsOpen += 1;
                        } else {
                            // BOT-01: persist the intended entry BEFORE any exchange call.
                            // If the record cannot be written the order is not sent (fail
                            // closed). The deterministic client order id (BOT-02) lives on
                            // the record so a timeout retry can find the original order.
                            const clientOrderId = entryClientOrderId(bot.strategyId, sym, signalCandleTime, dir);
                            let pendingTrade;
                            try {
                                pendingTrade = await BotTrade.create({
                                    userId, strategyId: bot.strategyId, exchange: strategyExchange, symbol: sym, side: dir,
                                    entryPrice: branchInd.price, sl: null, tp: null, quantity: 0, units: 0,
                                    assetClass: isForex ? 'forex' : 'crypto', leverage, status: 'pending',
                                    conditionsMet: {
                                        conditions: blockEvalStr,
                                        depth: matchedBranch.depth,
                                        timeframes: branchPath,
                                        signalCandleTime,
                                        timeExitBars,
                                        clientOrderId,
                                        pendingSince: new Date().toISOString(),
                                        pendingAtr: resolveEntryAtr(actions, branchInd),
                                        protectionActions: actions,
                                    },
                                });
                            } catch (e) {
                                addLog(userId, 'error', `Could not record the ${sym} entry before placing it — order NOT sent: ${e.message}`);
                                continue;
                            }

                            // Daily drawdown is checked once at the start of the scan.
                            // Place order using the matched IF branch's timeframe
                            // (price/ATR may be from a 1m or 15m frame).
                            try {
                                const {
                                    orderId, tradeId, sl, tp, qty, entryPrice, leverage: filledLeverage, accountCurrency, protectionIds, positionSide: filledPositionSide,
                                } = await placeOrder(
                                    userId, sym, side, branchInd.price, resolveEntryAtr(actions, branchInd), actions, store, ind._pendingSignal,
                                    { botTradeId: String(pendingTrade._id || pendingTrade.id || ''), clientOrderId },
                                );
                                await consumeExternalSignal(ind._pendingSignal, bot.strategyId);
                                const entryConditions = {
                                    ...(pendingTrade.conditionsMet || {}),
                                    entryOrderId: orderId || '',
                                    tradeId: tradeId || '',
                                    accountCurrency: accountCurrency || '',
                                    ...(protectionIds ? { protectionIds } : {}),
                                    // BOT-17: hedge-mode leg of this trade so fill reconciliation
                                    // only ever attributes fills from this positionSide.
                                    ...(filledPositionSide ? { positionSide: filledPositionSide } : {}),
                                };
                                // Record the fill on the pending trade. If this write fails the
                                // trip stays `pending` (never lost) and reconciliation adopts it
                                // from the exchange fill by client order id.
                                let markedOpen = false;
                                let markError = '';
                                for (let attempt = 0; attempt < 2 && !markedOpen; attempt++) {
                                    try {
                                        await BotTrade.updateOne(
                                            { _id: pendingTrade._id, status: 'pending' },
                                            {
                                                $set: {
                                                    status: 'open',
                                                    entryPrice: entryPrice || branchInd.price,
                                                    sl, tp,
                                                    quantity: qty,
                                                    units: isForex ? qty : 0,
                                                    leverage: filledLeverage ?? leverage,
                                                    conditionsMet: entryConditions,
                                                },
                                            },
                                        );
                                        markedOpen = true;
                                    } catch (markErr) { markError = markErr.message; }
                                }
                                if (!markedOpen) {
                                    addLog(userId, 'error', `${sym} entry filled but the trade record could not be updated (${markError}) — it stays pending and is reconciled from the exchange.`);
                                }
                                const sizeLabel = isForex ? `${qty} units` : `Qty: ${qty}`;
                                const levLabel = isForex ? '' : ` | ${filledLeverage ?? leverage}×`;
                                addLog(userId, 'trade', `${sym} matched ${ifBlock.type.toUpperCase()} depth ${matchedBranch.depth} (${blockEvalStr}) → ${dir} @ ${entryPrice || branchInd.price}${levLabel} | SL: ${sl ?? 'none'} | TP: ${tp ?? 'none'} | ${sizeLabel} | ${strategyExchange}`);
                                emit(userId, 'strategy:order_placed', { symbol: sym, side: dir, entry: entryPrice || branchInd.price, sl, tp, leverage: filledLeverage ?? leverage });
                                notifications.notifyTrade(userId, {
                                    title: `Bot opened ${dir} ${notifications.displaySymbol(sym)}`,
                                    body: [
                                        strategy.name || 'Strategy',
                                        `entry ${entryPrice || branchInd.price}`,
                                        sl ? `SL ${sl}` : '',
                                        tp ? `TP ${tp}` : '',
                                        qty ? `qty ${qty}` : '',
                                        (filledLeverage ?? leverage) > 1 ? `${filledLeverage ?? leverage}×` : '',
                                    ].filter(Boolean).join(' · '),
                                    link: '/bots',
                                    data: { symbol: sym, side: dir, entryPrice: entryPrice || branchInd.price, sl, tp, qty, leverage: filledLeverage ?? leverage, event: 'trade_placed' },
                                }).catch(() => {});
                                // Discord notification
                                getStrategyBotWebhook(userId).then(wh => {
                                    if (wh) sendStrategyBotAlert(wh, 'trade_placed', {
                                        symbol: sym, direction: dir, entryPrice: entryPrice || branchInd.price,
                                        sl, tp, qty, leverage: filledLeverage ?? leverage, strategyName: strategy.name,
                                    }).catch(() => {});
                                }).catch(() => {});
                                getTelegramBotSettings(userId).then(tg => {
                                    if (tg) sendTelegramStrategyBotAlert(tg.botToken, tg.chatId, 'trade_placed', {
                                        symbol: sym, direction: dir, entryPrice: entryPrice || branchInd.price,
                                        sl, tp, qty, leverage: filledLeverage ?? leverage, strategyName: strategy.name,
                                    }).catch(() => {});
                                }).catch(() => {});
                                foundSignals++;
                                positionsOpen += 1;
                            } catch (e) {
                                addLog(userId, 'error', `Order failed ${sym}: ${e.message}`);
                                emit(userId, 'strategy:order_failed', { symbol: sym, error: e.message });
                                // BOT-02: a timeout / ambiguous failure may still have filled
                                // on the exchange — ask by client order id before treating
                                // the attempt as failed.
                                try {
                                    const reconciled = await reconcilePendingEntryTrade(userId, pendingTrade, store, {
                                        actions, atr: resolveEntryAtr(actions, branchInd), signal: ind._pendingSignal,
                                    });
                                    if (reconciled?.status === 'open') { foundSignals++; positionsOpen += 1; }
                                } catch (_) { /* stays pending for the next scan */ }
                            }
                        }
                    }
                }

            } catch (e) {
                const transient = isTransientNetworkError(e.message);
                addLog(
                    userId,
                    transient ? 'warn' : 'error',
                    transient
                        ? `Connection issue scanning ${sym} — retrying automatically: ${e.message}`
                        : `Scan error ${sym}: ${e.message}`,
                );
            }
        }

        bot.status = 'idle';
        emit(userId, 'strategy:scan_complete', { found: foundSignals, duration: ((Date.now() - bot.lastScan) / 1000).toFixed(1) });

    } catch (e) {
        const transient = isTransientNetworkError(e.message);
        addLog(
            userId,
            transient ? 'warn' : 'error',
            transient
                ? `Connection issue during scan — retrying automatically: ${e.message}`
                : `Scan cycle error: ${e.message}`,
        );
        bot.status = 'idle';
    }
}

// ── Public API ───────────────────────────────────────────────

// Continuous candle-close polling (every 30s)
async function pollCandle(userId) {
    const bot = bots.get(userId);
    if (!bot || bot.paused) return;
    // pollBusy covers the pre-scan work (strategy/account lookup, candle
    // lookahead) as well as runScanCycle, so a short "Scan every" interval
    // can never overlap two polls.
    if (bot.pollBusy || bot.status === 'scanning') {
        addLog(userId, 'info', 'Poll tick skipped — previous scan still running');
        return;
    }
    bot.pollBusy = true;
    try {
        const strategy = await Strategy.findById(bot.strategyId).lean();
        // Bug 1+2: if startBot replaced this bot while we were awaiting, exit quietly
        // instead of calling stopBot() which would kill the new bot.
        if (bots.get(userId) !== bot) return;
        if (!strategy || !strategy.isActive) { await stopBot(userId); return; }

        const tf      = strategy.timeframe || '5m';
        const strategyExchange = (strategy.venue === 'oanda' || strategy.assetClass === 'forex' || strategy.exchange === 'oanda')
            ? 'oanda'
            : (strategy.exchange === 'bybit' ? 'bybit' : 'binance');
        const refCoin = strategy.coins?.[0] || (strategyExchange === 'oanda' ? 'EUR_USD' : 'BTCUSDT');
        const timeframes = getStrategyTimeframes(strategy);
        const store = await getExecutionStore(userId, strategyExchange, strategy.exchangeAccount);
        if (store) store.strategyId = String(bot?.strategyId || strategy?._id || '');
        if (strategyExchange === 'oanda') {
            if (!store) {
                if (!bot.noCredsLogged) {
                    addLog(userId, 'warn', 'OANDA is not connected — connect OANDA Live or the Scanr demo account in Settings.');
                    bot.noCredsLogged = true;
                }
                return;
            }
            bot.noCredsLogged = false;
            // Forex closes on weekends / outside the instrument's trading
            // sessions. Skip quietly instead of logging empty-candle errors.
            const inst = await instruments.getInstrument(refCoin);
            if (!instruments.isMarketOpen(inst, new Date())) {
                if (!bot.marketClosedLogged) {
                    addLog(userId, 'info', `${refCoin} market is closed — scanning pauses until the next session.`);
                    bot.marketClosedLogged = true;
                }
                return;
            }
            bot.marketClosedLogged = false;
        }
        const market = marketForStrategy(strategy, store);
        const candlesFetcher = (symbol, interval, limit) => fetchCandlesForMarket(market, symbol, interval, limit);

        // Detect a candle close only for the log message and the short
        // finalization wait. The scan itself runs on EVERY poll tick (the
        // bot's "Scan every" interval), not only when a candle closes.
        let newTimeframe = null;
        try {
            const snapshots = await Promise.all(timeframes.map(async (frame) => [
                frame,
                await candlesFetcher(refCoin, frame, 2),
            ]));
            const lastCandleTs = (bot.lastCandleTs && typeof bot.lastCandleTs === 'object')
                ? bot.lastCandleTs
                : {};
            for (const [frame, candles] of snapshots) {
                if (!candles.length) continue;
                const latestTs = candles[candles.length - 1].time;
                if (!lastCandleTs[frame] || latestTs > lastCandleTs[frame]) {
                    lastCandleTs[frame] = latestTs;
                    if (!newTimeframe) newTimeframe = frame;
                }
            }
            bot.lastCandleTs = lastCandleTs;
        } catch (_) {
            // A lookahead-candle failure must not block the scheduled scan;
            // runScanCycle fetches its own candles and reports its own errors.
        }

        if (newTimeframe) {
            addLog(userId, 'info', `New ${newTimeframe} candle detected - scanning`);
            // Give the exchange a moment to finalize the just-closed candle.
            await new Promise(r => setTimeout(r, 500));
        }

        // Every timer tick is a scan tick (external signals are picked up by
        // runScanCycle too), independent of candle closes.
        await runScanCycle(userId);
    } catch (e) {
        const transient = isTransientNetworkError(e.message);
        addLog(
            userId,
            transient ? 'warn' : 'error',
            transient
                ? `Connection issue while polling candles — retrying automatically: ${e.message}`
                : `Candle poll error: ${e.message}`,
        );
    } finally {
        bot.pollBusy = false;
    }
}

// BOT-12: userId -> strategyId currently starting. A concurrent start returns an
// explicit conflict (never a fake ok:true for a strategy that did not start).
const starting = new Map();

async function startBot(userId, strategyId, { resetDrawdown = false } = {}) {
    if (starting.has(userId)) {
        return {
            ok: false, inProgress: true, code: 409, startingStrategyId: starting.get(userId) || null,
            error: 'Another strategy is already starting for this account. Wait for it to finish and check the bot status.',
        };
    }
    starting.set(userId, String(strategyId));
    try {
        const previous = await Strategy.findById(strategyId).lean();
        await stopBot(userId);
        // A deliberate deploy of a stopped bot starts a new drawdown budget.
        // Auto-resume after a server restart keeps the existing run baseline.
        const runStartedAt = resetDrawdown
            ? new Date()
            : (previous?.runStartedAt ? new Date(previous.runStartedAt) : new Date(0));
        // BOT-13: one active strategy per account, enforced at write time. Any
        // stale active flag on another strategy is cleared before the target is
        // activated so DB state, boot-resume and the UI agree on which strategy
        // is live.
        const ownerId = previous?.userId || userId;
        await Strategy.updateMany(
            { userId: ownerId, _id: { $ne: strategyId }, isActive: true },
            { isActive: false, isPaused: false },
        ).catch(() => {});
        await Strategy.findByIdAndUpdate(strategyId, { isActive: true, isPaused: false, runStartedAt });

        const strategy = await Strategy.findById(strategyId).lean();

        const bot = {
            strategyId, status: 'idle', paused: false, lastScan: null, lastCandleTs: null,
            lastSignalScan: 0, marketClosedLogged: false, noCredsLogged: false,
            timerId: setBotTimer(userId, strategy?.scanInterval),
        };
        bots.set(userId, bot);
        addLog(userId, 'info', `Bot started - strategy: "${strategy?.name}" | exchange: ${strategy?.exchange || 'binance'} | coins: ${(strategy?.coins || []).join(', ') || 'default'} | if-blocks: ${(strategy?.blocks?.ifBlocks || []).length}`);
        const _maxTPD = strategy?.maxTradesPerDay;
        if (!_maxTPD) addLog(userId, 'warn', `maxTradesPerDay not set — defaulting to 3`);
        else          addLog(userId, 'info', `Max trades per day: ${_maxTPD} (loaded from strategy)`);
        const _ddl    = Number(strategy?.dailyDrawdownLimit) || 0;
        if (_ddl > 0) addLog(userId, 'info', `Daily drawdown limit: $${_ddl}`);
        else          addLog(userId, 'info', `Daily drawdown limit: off`);
        const _mdd    = Number(strategy?.maxDrawdownLimit) || 0;
        if (_mdd > 0) addLog(userId, 'info', `Max drawdown limit: $${_mdd} for this deployment`);
        if (resetDrawdown) addLog(userId, 'info', 'Drawdown budget reset for this deployment');

        // Discord bot start notification
        getStrategyBotWebhook(userId).then(wh => {
            if (wh) sendStrategyBotAlert(wh, 'bot_start', {
                strategyName: strategy?.name,
                timeframe:    strategy?.timeframe || '5m',
                coinCount:    (strategy?.coins || []).length,
            }).catch(() => {});
        }).catch(() => {});
        getTelegramBotSettings(userId).then(tg => {
            if (tg) sendTelegramStrategyBotAlert(tg.botToken, tg.chatId, 'bot_start', {
                strategyName: strategy?.name,
                timeframe:    strategy?.timeframe || '5m',
                coinCount:    (strategy?.coins || []).length,
            }).catch(() => {});
        }).catch(() => {});

        // Run immediately on first candle check
        pollCandle(userId);
        return { ok: true };
    } finally {
        starting.delete(userId);
    }
}

async function stopBot(userId, strategyId = null) {
    const currentBot = bots.get(userId);
    // BOT-11: an explicit target must match the bot that is actually running.
    if (strategyId) {
        const guard = strategyGuard.guardRunningStrategy(currentBot, strategyId);
        if (!guard.ok && guard.conflict) return guard;
    }
    clearBotTimer(userId); // always clear the singleton timer first
    const bot = bots.get(userId);
    if (bot) {
        clearInterval(bot.timerId); // belt-and-suspenders: clear bot ref too
        bots.delete(userId);
        // Only deactivate the strategy that was actually running.
        await Strategy.updateOne({ _id: bot.strategyId }, { isActive: false, isPaused: false });
    } else {
        await Strategy.updateMany({ userId }, { isActive: false, isPaused: false });
    }
    addLog(userId, 'info', 'Bot stopped');
    return { ok: true };
}

// Pause holds new scans without closing the deployment: the bot stays active
// and open positions keep their exchange-side SL/TP. Resume restores the timer
// and keeps the existing max-drawdown budget.
async function pauseBot(userId, strategyId = null) {
    const bot = bots.get(userId);
    if (!bot || bot.status === 'stopped') return { ok: false, error: 'No bot is running' };
    if (strategyId) {
        const guard = strategyGuard.guardRunningStrategy(bot, strategyId);
        if (!guard.ok) return guard;
    }
    if (bot.paused) return { ok: true, paused: true };
    clearBotTimer(userId);
    if (bot.timerId) { try { clearInterval(bot.timerId); } catch { /* ignore */ } bot.timerId = null; }
    bot.paused = true;
    bot.status = 'paused';
    await Strategy.updateOne({ _id: bot.strategyId }, { isPaused: true });
    addLog(userId, 'info', 'Bot paused — new scans are on hold; open positions keep their exchange SL/TP');
    return { ok: true, paused: true };
}

async function resumeBot(userId, strategyId = null) {
    const bot = bots.get(userId);
    if (!bot) return { ok: false, error: 'No paused bot found' };
    if (strategyId) {
        const guard = strategyGuard.guardRunningStrategy(bot, strategyId);
        if (!guard.ok) return guard;
    }
    if (!bot.paused) return { ok: true, paused: false };
    const strategy = await Strategy.findById(bot.strategyId).lean();
    if (!strategy || !strategy.isActive) return { ok: false, error: 'This strategy is no longer active' };
    bot.paused = false;
    bot.status = 'idle';
    bot.timerId = setBotTimer(userId, strategy.scanInterval);
    await Strategy.updateOne({ _id: bot.strategyId }, { isPaused: false });
    addLog(userId, 'info', 'Bot resumed — scanning continues');
    setTimeout(() => { pollCandle(userId).catch(() => {}); }, 40);
    return { ok: true, paused: false };
}

function getStatus(userId) {
    const bot = bots.get(userId);
    if (!bot) return { running: false };
    return {
        running: true,
        paused: Boolean(bot.paused),
        status: bot.status,
        strategyId: bot.strategyId,
        lastScan: bot.lastScan,
    };
}

function getLogs(userId) {
    return botLogs.get(userId) || [];
}

// BOT-13: the engine runs ONE active strategy per account (bots is keyed by
// userId). If the database somehow holds several isActive=true strategies for
// one user, choose deterministically: the most recently updated strategy wins
// (tie-break: higher _id). Everything else is reported as a duplicate.
function pickActiveStrategyPerUser(active) {
    const sorted = [...(active || [])].sort((a, b) => {
        const au = new Date(a?.updatedAt || 0).getTime();
        const bu = new Date(b?.updatedAt || 0).getTime();
        if (au !== bu) return bu - au;
        return String(b?._id || '').localeCompare(String(a?._id || ''));
    });
    const winnerByUser = new Map();
    for (const s of sorted) {
        if (!winnerByUser.has(s.userId)) winnerByUser.set(s.userId, s);
    }
    return {
        winners: [...winnerByUser.values()],
        duplicates: sorted.filter((s) => winnerByUser.get(s.userId) !== s),
        winnerFor: (userId) => winnerByUser.get(userId) || null,
    };
}

async function resumeActiveBots({ start = startBot, pause = pauseBot } = {}) {
    try {
        const active = await Strategy.find({ isActive: true }).lean();
        const { winners, duplicates, winnerFor } = pickActiveStrategyPerUser(active);
        // Clear stale duplicate active flags first so nothing can resume them
        // later, and tell the user in the bot log which one was kept.
        for (const dup of duplicates) {
            await Strategy.updateOne({ _id: dup._id }, { $set: { isActive: false, isPaused: false } }).catch(() => {});
            const kept = winnerFor(dup.userId);
            addLog(dup.userId, 'warn', `"${dup.name}" was also marked active at startup but this account runs one strategy — deactivated in favour of "${kept?.name}".`);
        }
        for (const s of winners) {
            addLog(s.userId, 'info', `Resuming bot from restart — strategy: ${s.name}`);
            await start(s.userId, String(s._id));
            if (s.isPaused) await pause(s.userId);
        }
    } catch (e) {
        console.error('[strategyBot] resumeActiveBots error:', e.message);
    }
}

function notifyManualClose(userId, symbol) {
    addLog(userId, 'info', `Position manually closed${symbol ? ` (${symbol})` : ''} — bot resuming scan`);
    const bot = bots.get(userId);
    if (bot && bot.status === 'idle') pollCandle(userId);
}

async function closeTradeManually(userId, tradeId, { markOnly = false } = {}) {
    const trade = await BotTrade.findOne({ _id: tradeId, userId }).lean();
    if (!trade)              throw new Error('Trade not found');
    if (trade.status !== 'open') throw new Error('Trade already closed');

    const strategyDoc = await Strategy.findById(trade.strategyId).lean().catch(() => null);
    const isOandaTrade = trade.exchange === 'oanda' || trade.assetClass === 'forex'
        || strategyDoc?.venue === 'oanda' || strategyDoc?.exchange === 'oanda';
    const exchange = isOandaTrade ? 'oanda' : (trade.exchange === 'bybit' ? 'bybit' : (strategyDoc?.exchange === 'bybit' ? 'bybit' : 'binance'));
    const store = await getExecutionStore(userId, exchange, strategyDoc?.exchangeAccount);

    // BOT-16: explicit "mark closed in Scanr only" — clearly labelled, never presented as
    // a verified exchange close.
    if (markOnly) {
        const conditionsMet = {
            ...(trade.conditionsMet || {}),
            closeSource: 'marked_only', markedClosedOnly: true,
            warning: 'Marked closed in Scanr only — the position may still be open on the exchange.',
        };
        const updated = await BotTrade.findByIdAndUpdate(
            trade._id,
            { status: 'closed', exitPrice: trade.entryPrice, closedAt: new Date(), pnl: 0, conditionsMet },
            { new: true },
        ).lean();
        addLog(userId, 'warn', `${trade.symbol} marked closed in Scanr only — verify the position on the exchange.`);
        return updated;
    }
    // BOT-07: an alert-only trade is a simulated record with no exchange
    // position — closing it needs no store and places no order.
    if (trade.conditionsMet?.alertOnly === true) {
        let exitPrice = trade.entryPrice;
        try {
            exitPrice = (await getLastPrice(trade.symbol)) || trade.entryPrice;
        } catch (_) {}
        const qty = Number(trade.quantity) || 0;
        let pnl = qty > 0
            ? (exitPrice - Number(trade.entryPrice)) * qty * (trade.side === 'LONG' ? 1 : -1)
            : 0;
        if (!Number.isFinite(pnl)) pnl = 0;
        const conditionsMet = { ...(trade.conditionsMet || {}), closeSource: 'alert_only', manuallyClosed: true };
        const updated = await BotTrade.findByIdAndUpdate(
            trade._id,
            { status: 'closed', exitPrice, closedAt: new Date(), pnl, conditionsMet },
            { new: true },
        ).lean();
        addLog(userId, 'trade', `${trade.symbol} alert trade closed manually @ ${exitPrice} (alert-only — no order placed)`);
        return updated;
    }

    // BOT-16: fail closed when there is no execution store; never invent an exit fill.
    if (!store) {
        throw new Error('Execution account is not connected, so the position cannot be closed on the exchange. Reconnect the account, or use "Mark closed in Scanr only" if you already closed it on the exchange.');
    }

    let exitPrice = trade.entryPrice;
    let closeResult = null;
    let alreadyClosed = false;

    if (store) {
        closeResult = await closeExternalPosition(userId, trade.symbol, store, trade);
        if (closeResult.partial) {
            // DASH-07: only part of the recorded quantity closed — the trade stays open
            // (protection intact for the remainder) instead of being recorded as closed.
            throw new Error(`Only part of the position was closed (${closeResult.qty} of ${closeResult.requestedQty}). The remaining quantity is still open with its protection — try closing again.`);
        }
        if (!closeResult.closed) {
            // The exchange TP/SL (or a manual exchange close) already closed
            // this position. Reconcile the record instead of failing, otherwise
            // the stale trade can never be cleared from the Bots page.
            const existingFill = await getActualCloseResult(store, trade);
            if (!existingFill) {
                throw new Error('This position is no longer open on the exchange, and no closing fill was found. Refresh and try again.');
            }
            alreadyClosed = true;
            closeResult = { closed: true, alreadyClosed: true, price: existingFill.exitPrice };
        }
    }

    // Read the actual fill instead of the last price at the moment of polling.
    let actual = store ? await getActualCloseResult(store, trade) : null;
    if (store && !actual) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        actual = await getActualCloseResult(store, trade);
    }
    if (exchange === 'oanda' && !actual && closeResult?.closed) {
        actual = {
            exitPrice: closeResult.price || null,
            pnl: Number.isFinite(Number(closeResult.pnl)) ? Number(closeResult.pnl) : null,
            closedAt: closeResult.closedAt ? new Date(closeResult.closedAt) : new Date(),
            source: 'exchange',
        };
    }
    if (actual) {
        exitPrice = actual.exitPrice;
    } else {
        try {
            exitPrice = closeResult?.price || await getLastPrice(trade.symbol, store) || trade.entryPrice;
        } catch (_) {
            exitPrice = trade.entryPrice;
        }
    }

    let pnl = actual?.pnl;
    if (!Number.isFinite(pnl)) {
        pnl = (exitPrice - trade.entryPrice) * (trade.quantity || 0.01) * (trade.side === 'LONG' ? 1 : -1);
    }
    if (!Number.isFinite(pnl)) pnl = 0;
    const source = actual ? 'exchange' : 'estimated';
    const conditionsMet = {
        ...(trade.conditionsMet || {}),
        closeSource: source,
        ...(alreadyClosed ? { alreadyClosed: true } : {}),
    };
    const closedAt = actual?.closedAt || new Date();
    const updated = await BotTrade.findByIdAndUpdate(
        trade._id,
        { status: 'closed', exitPrice, closedAt, pnl, conditionsMet },
        { new: true },
    ).lean();

    addLog(userId, 'trade', `${trade.symbol} ${alreadyClosed ? 'already closed on exchange' : 'manually closed'} @ ${exitPrice} | PnL: ${pnl.toFixed(4)} USDT${source === 'exchange' ? '' : ' (estimated)'}`);
    if (!alreadyClosed) notifyManualClose(userId, trade.symbol);

    // Discord manual close notification (skip reconciliation of an exchange exit)
    if (alreadyClosed) return updated;
    const pnlPct = (trade.entryPrice && trade.quantity)
        ? pnl / (trade.entryPrice * trade.quantity) * 100
        : null;
    notifications.notifyTrade(userId, {
        title: `Trade closed manually: ${notifications.displaySymbol(trade.symbol)} ${pnl >= 0 ? '+' : ''}${Number(pnl || 0).toFixed(2)} USDT`,
        body: `${trade.side} closed at ${exitPrice} · entry ${trade.entryPrice}`,
        link: '/journal',
        data: { symbol: trade.symbol, side: trade.side, exitPrice, entryPrice: trade.entryPrice, pnl, pnlPct, event: 'manual_close', tradeId: String(trade._id || '') },
    }).catch(() => {});
    getStrategyBotWebhook(userId).then(async wh => {
        if (!wh) return;
        const strategyDoc = await Strategy.findById(trade.strategyId).lean().catch(() => null);
        sendStrategyBotAlert(wh, 'manual_close', {
            symbol: trade.symbol, direction: trade.side,
            entryPrice: trade.entryPrice, exitPrice,
            pnl, pnlPct, strategyName: strategyDoc?.name,
        }).catch(() => {});
    }).catch(() => {});

    getTelegramBotSettings(userId).then(async tg => {
        if (!tg) return;
        const strategyDoc = await Strategy.findById(trade.strategyId).lean().catch(() => null);
        sendTelegramStrategyBotAlert(tg.botToken, tg.chatId, 'manual_close', {
            symbol: trade.symbol, direction: trade.side,
            entryPrice: trade.entryPrice, exitPrice,
            pnl, pnlPct, strategyName: strategyDoc?.name,
        }).catch(() => {});
    }).catch(() => {});

    return updated;
}

// ── Indicator entry conditions for DCA bot triggers ─────────────────────────
// Evaluates Strategy-Builder style condition blocks ({ type, params }) against
// the latest CLOSED candle of `timeframe`, using the same indicator engine,
// precomputation and custom-indicator support as strategy bots. Conditions are
// AND-combined; the caller (dcaBot) handles false -> true edge detection.
async function evaluateIndicatorConditions({
    userId, symbol, timeframe = '15m', conditions = [], market = null, candlesFetcherOverride = null, tradeDir = 'bullish', customDefsOverride = null,
} = {}) {
    const blocks = (Array.isArray(conditions) ? conditions : [])
        .filter((cond) => cond && typeof cond === 'object' && typeof cond.type === 'string' && cond.type);
    if (!blocks.length) return { matched: false, detail: 'No entry conditions configured.', logs: [], price: 0 };
    const marketObj = market || { exchange: 'binance' };
    const candlesFetcher = candlesFetcherOverride
        || ((sym, interval, limit) => fetchCandlesForMarket(marketObj, sym, interval, limit));
    const needed = getNeededPeriods(blocks);
    // DCA-11: a DCA bot pins the custom indicator definitions captured when it was
    // saved/deployed, so editing or deleting the indicator later cannot silently
    // change or break a live bot's trigger.
    const defsById = Array.isArray(customDefsOverride)
        ? new Map((customDefsOverride || []).filter((d) => d && d._id).map((d) => [String(d._id), d]))
        : await loadCustomIndicatorDefs(userId, customIndicatorIdsFromBlocks(blocks));
    // VERIFY-C1: per-block timeframes on DCA trigger conditions are fetched too.
    const blockTfs = blocks.map((b) => b.timeframe).filter(Boolean);
    const byTimeframe = await calcIndicatorsForTimeframes(
        symbol, [timeframe, ...blockTfs], needed.emaPeriods, needed.smaPeriods, needed.mtfTimeframes,
        needed.indicatorParams, candlesFetcher, `dca-trigger:${userId}`,
    );
    if (defsById.size) attachCustomToByTimeframe(byTimeframe, defsById);
    const ind = byTimeframe[normalizeTimeframe(timeframe)] || Object.values(byTimeframe)[0];
    if (!ind) throw new Error('No indicator data returned for the entry timeframes.');
    ind.byTimeframe = byTimeframe;
    // DCA-11/BOT-50: direction-sensitive blocks (TREND_ALIGN, trend/bias filters) must
    // evaluate for the bot's own direction — a short bot is bearish, not always bullish.
    ind.tradeDir = String(tradeDir || '').trim().toLowerCase() === 'bearish' ? 'bearish' : 'bullish';
    ind.externalSignals = [];
    ind._logMsgs = [];
    ind._pendingSignal = null;
    ind.now = Date.now();
    const matched = evaluateConditionBlocks(blocks, ind);
    const logs = (ind._logMsgs || []).filter(Boolean).slice();
    const fallback = blocks.map((block) => blockSummary(block)).join(' AND ');
    return {
        matched: Boolean(matched),
        detail: logs.length ? logs.join(' AND ') : fallback,
        logs,
        price: Number(ind.price) || 0,
        // DCA-23: identity of the actual latest CLOSED candle evaluated, so
        // callers key edge detection to candle data, not wall-clock buckets.
        closedCandleTs: lastClosedCandleTime(ind),
    };
}

module.exports = {
    setIO, startBot, stopBot, pauseBot, resumeBot, getStatus, getLogs, resumeActiveBots, closeTradeManually, reconcileOpenTrades,
    evaluateIndicatorConditions,
    placeExternalOrder, closeExternalPosition, getLastPrice, getBybitStoreForUser, getBybitPositions,
    getExecutionStore, getExchangePositions,
    __test: {
        evaluateBlock, evaluateFilterBlocks, evaluateConditionBlocks,
        blockSummary, getNeededPeriods, calcIndicators, calcIndicatorsForTimeframes, findExternalSignal, signalActionMatchesBranch,
        normalizeTimeframe, isWithinTradingMinutes, zonedWeekday, getMtfTrend, mtfTrendFromCloses, getTrend, detectCandlePattern,
        findExitAction, findMatchingIfBranch, resolveProtection, calculateQuantity, calculateEntryQuantity,
        getEntryBlock, getEntryDirection, getEntryLeverage, isWithinTradingHours, legacyTradingHoursAllows, zonedHourMinute,
        getTrend, getStrategyTimeframes, runScanCycle, pollCandle, bots,
        getBinanceStoreForUser, getExecutionStore, getExchangePositions,
        getBinancePositions, closeBinancePosition, placeBinanceOrder,
        getActualCloseResult, resolveCloseType,
        pickActiveStrategyPerUser, resumeActiveBots,
        placeOandaOrder, placeOrder, countClosedBarsSince,
        entryClientOrderId, lookupEntryOrderByClientId, reconcilePendingEntryTrade, reconcilePendingEntries,
        closeBinanceOwnQuantity, placeBinanceProtection, closeExternalPosition,
        assertProtectionPlan, assertForexProtectionPlan, placeDemoOrder,
        resolveEntryAtr,
        accountBinanceCloseFills, getExchangeCloseAccounting, applyPartialCloseAccounting, getBinanceCloseAccounting, getOandaCloseAccounting,
        checkClosedTrades, reconcileOpenTrades, _reconcileOpenTradesNow,
    },
};

