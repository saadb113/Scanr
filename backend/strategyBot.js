'use strict';

const https    = require('https');
const crypto   = require('crypto');
const { Strategy, BotTrade, BybitStore, BinanceStore, ExternalSignal } = require('./models');
const { Settings, BotLog }               = require('./models');
const binanceApi                        = require('./binance');
const credentials                       = require('./utils/credentials');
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
    if (candles.length < 26) return 'neutral';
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

function detectCandlePattern(candles, pattern) {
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
            return Math.max(p.upper, p.lower) >= p.body * 2.5 && p.body > 0;
        // legacy aliases
        case 'engulfing': return detectCandlePattern(candles, 'bullish_engulfing') || detectCandlePattern(candles, 'bearish_engulfing');
        case 'pin_bar':   return detectCandlePattern(candles, 'pinbar');
        default:          return false;
    }
}

// ── Support / Resistance ──────────────────────────────────────
function calcSupportLevel(candles)    { return Math.min(...candles.slice(-50).map(c => c.low));  }
function calcResistanceLevel(candles) { return Math.max(...candles.slice(-50).map(c => c.high)); }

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

function getSwingLows(candles, lookback = 20) {
    const w = candles.slice(-lookback);
    const lows = [];
    for (let i = 2; i < w.length - 2; i++) {
        if (w[i].low < w[i-1].low && w[i].low < w[i-2].low &&
            w[i].low < w[i+1].low && w[i].low < w[i+2].low) lows.push(w[i].low);
    }
    return lows;
}

// ── Multi-timeframe trend cache ───────────────────────────────
const _mtfCache = new Map(); // key: `${symbol}:${tf}` → { trend, cachedAt }
const TF_TTL_MS   = { '15m':900000,'30m':1800000,'1h':3600000,'2h':7200000,'4h':14400000,'1D':86400000,'1W':604800000 };

async function getMtfTrend(symbol, tf) {
    const key    = `${symbol}:${tf}`;
    const cached = _mtfCache.get(key);
    const ttl    = TF_TTL_MS[tf] || 3600000;
    if (cached && (Date.now() - cached.cachedAt) < ttl) return cached.trend;
    try {
        // Use Binance (same as scanner) — slice last open candle
        const candles = (await fetchCandles(symbol, tf, 62)).slice(0, -1);
        const closes  = candles.map(c => c.close);
        const ema50   = calcEMASeries(closes, 50);
        const last    = closes[closes.length - 1];
        const e50     = ema50[ema50.length - 1];
        let trend = 'neutral';
        if (e50 != null) {
            const diff = (last - e50) / e50;
            if (diff > 0.002) trend = 'bullish';
            else if (diff < -0.002) trend = 'bearish';
        }
        _mtfCache.set(key, { trend, cachedAt: Date.now() });
        return trend;
    } catch (_) { return 'neutral'; }
}

// ── Bybit API (server-side) ──────────────────────────────────
function bybitRequest(apiKey, apiSecret, env, method, endpoint, params = {}) {
    return new Promise((resolve, reject) => {
        const hostname = env === 'mainnet' ? 'api.bybit.com' : 'api-demo.bybit.com';
        const ts         = Date.now().toString();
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

function compareValue(val, op, threshold) {
    if (val == null) return false;
    switch (op) {
        case '<':  return val < threshold;
        case '>':  return val > threshold;
        case '<=': return val <= threshold;
        case '>=': return val >= threshold;
        case '=':  return Math.abs(val - threshold) < threshold * 0.005;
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
    const wantedName = String(p.signal || '').trim().toLowerCase();
    let wantedDir = String(p.direction || 'any').trim().toLowerCase();
    if (wantedDir === 'long') wantedDir = 'buy';
    if (wantedDir === 'short') wantedDir = 'sell';

    const maxAge = Number(p.maxAge);
    const cutoff = Number.isFinite(maxAge) && maxAge > 0 ? now - maxAge * 60000 : null;

    return signals.find((signal) => {
        if (!signal || signal.consumedAt) return false;
        if (signal.expiresAt && new Date(signal.expiresAt).getTime() <= now) return false;
        const received = signal.receivedAt || signal.createdAt;
        if (cutoff != null && received && new Date(received).getTime() < cutoff) return false;
        const name = String(signal.signal || 'default').trim().toLowerCase();
        if (wantedName && name !== wantedName) return false;
        if (wantedDir !== 'any' && String(signal.action || '').toLowerCase() !== wantedDir) return false;
        return true;
    }) || null;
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
    switch (block.type) {
        case 'RSI':           return `RSI(${p.period || 14}) ${p.condition || '<'} ${p.value ?? 30}`;
        case 'RSI_CROSS':     return `RSI cross ${p.direction === 'cross_above' ? 'above' : 'below'} ${p.level ?? 50}`;
        case 'MACD_CROSS':    return `MACD Cross ${p.direction || 'bullish'}`;
        case 'MACD_HIST':     return `MACD Hist ${(p.condition || 'above') === 'above' ? '> 0' : '< 0'}`;
        case 'EMA_CROSS':
        case 'MA_CROSS':      return `${p.maType || 'EMA'}(${p.fastPeriod ?? 12}) ${p.direction === 'above' ? 'above' : 'below'} ${p.maType || 'EMA'}(${p.slowPeriod ?? 26})`;
        case 'PRICE_EMA':
        case 'PRICE_MA':      return `Price ${p.direction === 'below' ? 'below' : 'above'} ${p.maType || 'EMA'}(${p.period ?? 200})`;
        case 'ATR_FILTER':    return `ATR(${p.period || 14}) ${p.condition || '>'} ${p.value ?? 0}`;
        case 'VOLUME':        return `Volume(${p.period || 20}) ${p.condition || '>'} ${p.multiplier ?? 1}×avg`;
        case 'BB':            return `Price ${(p.condition || 'below_lower').replace(/_/g, ' ')} BB(${p.period ?? 20})`;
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
        case 'NEAR_SUPPORT':  return `Price near Support (tol: ${p.tolerance ?? 1}%)`;
        case 'NEAR_RESISTANCE':return `Price near Resistance (tol: ${p.tolerance ?? 1}%)`;
        case 'HIGHER_HIGH':   return `Higher High formed`;
        case 'LOWER_LOW':     return `Lower Low formed`;
        case 'TREND_MTF':     return `Trend(${p.timeframe || '4h'}): ${p.direction || 'bullish'}`;
        case 'TREND_ALIGN':   return `Trend Alignment: ${p.tfA || '1h'} + ${p.tfB || '4h'}`;
        case 'TRADING_HOURS': return `Trading Hours(PKT): ${p.startHour ?? 8}:00–${p.endHour ?? 18}:00`;
        case 'DAY_OF_WEEK':   return `Day of Week: ${Array.isArray(p.days) ? p.days.join('/') : (p.days || 'Mon-Fri')}`;
        case 'TRADINGVIEW_SIGNAL': {
            const name = p.signal ? `"${p.signal}" ` : '';
            const dir = String(p.direction || 'any').toUpperCase();
            return `TradingView ${name}${dir} signal${p.maxAge ? ` (≤${p.maxAge}m old)` : ''}`;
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

function evaluateBlockInternal(block, ind) {
    switch (block.type) {
        case 'RSI': {
            const op  = block.params.condition || '<';
            const thr = +(block.params.value ?? 30);
            const period = +(block.params.period ?? 14);
            const candles = candlesForCalc(ind);
            const precomputed = usesPrecomputed(ind, { rsiPeriod: period }) || !candles;
            const value = precomputed ? ind.rsi : calcRSI(candles.map((c) => c.close), period);
            const result = compareValue(value, op, thr);
            ind._logMsgs?.push(`RSI(${period}) ${value?.toFixed(1)} ${op} ${thr} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'RSI_CROSS': {
            const lvl = +(block.params.level ?? 50);
            const dir = block.params.direction || 'cross_above';
            const period = +(block.params.period ?? 14);
            const candles = candlesForCalc(ind);
            const precomputed = usesPrecomputed(ind, { rsiPeriod: period }) || !candles;
            const closes = precomputed ? null : candles.map((c) => c.close);
            const value = precomputed ? ind.rsi : calcRSI(closes, period);
            const prev = precomputed ? ind.prevRsi : calcRSI(closes.slice(0, -1), period);
            let result;
            if (dir === 'cross_above') result = prev < lvl && value >= lvl;
            else if (dir === 'cross_below') result = prev > lvl && value <= lvl;
            else result = false;
            ind._logMsgs?.push(`RSI(${period}) ${dir === 'cross_above' ? '↑' : '↓'}${lvl}(${value?.toFixed(1)}) ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'MACD_CROSS': {
            const dir = block.params.direction || 'bullish';
            let result = false;
            if (dir === 'bullish') result = ind.macd.hist > 0 && ind.macd.histPrev <= 0;
            else if (dir === 'bearish') result = ind.macd.hist < 0 && ind.macd.histPrev >= 0;
            ind._logMsgs?.push(`MACD ${dir} cross ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'MACD_HIST': {
            const cond = block.params.condition || 'above';
            let result = false;
            if (cond === 'above') result = ind.macd.hist > 0;
            else if (cond === 'below') result = ind.macd.hist < 0;
            ind._logMsgs?.push(`MACD hist ${cond} 0(${ind.macd.hist?.toFixed(4)}) ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'EMA_CROSS':
        case 'MA_CROSS': {
            const fp     = +(block.params.fastPeriod ?? 12);
            const sp     = +(block.params.slowPeriod ?? 26);
            const maType = block.params.maType || 'EMA';
            const lookup = maType === 'SMA' ? ind.smas : ind.emas;
            const fast   = lookup[fp], slow = lookup[sp];
            if (fast == null || slow == null) return false;
            const dir = block.params.direction || 'above';
            let result = false;
            if (dir === 'above') result = fast > slow;
            else if (dir === 'below') result = fast < slow;
            ind._logMsgs?.push(`${maType}${fp} ${dir} ${maType}${sp} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'PRICE_EMA':
        case 'PRICE_MA': {
            const p      = +(block.params.period ?? 200);
            const maType = block.params.maType || 'EMA';
            const lookup = maType === 'SMA' ? ind.smas : ind.emas;
            const ma     = lookup[p];
            if (ma == null) return false;
            const dir = block.params.direction || 'above';
            let result = false;
            if (dir === 'above') result = ind.price > ma;
            else if (dir === 'below') result = ind.price < ma;
            ind._logMsgs?.push(`Price ${dir} ${maType}${p}(${ma?.toFixed(2)}) ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'BB': {
            const cond = block.params.condition || 'below_lower';
            const period = +(block.params.period ?? 20);
            const candles = candlesForCalc(ind);
            const bb = (usesPrecomputed(ind, { bbPeriod: period }) || !candles)
                ? (ind.bb || {})
                : calcBollingerBands(candles.map((c) => c.close), period, 2);
            let result = false;
            if (cond === 'above_upper') result = bb.upper != null && ind.price > bb.upper;
            else if (cond === 'below_lower') result = bb.lower != null && ind.price < bb.lower;
            ind._logMsgs?.push(`BB(${period}) ${cond.replace(/_/g, ' ')} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'STOCHASTIC': {
            const cond = block.params.condition || 'k_below';
            const val  = +(block.params.value ?? 20);
            const kPeriod = +(block.params.kPeriod ?? 14);
            const dPeriod = +(block.params.dPeriod ?? 3);
            const candles = candlesForCalc(ind);
            const stoch = (usesPrecomputed(ind, { stochKPeriod: kPeriod, stochDPeriod: dPeriod }) || !candles)
                ? ind.stoch
                : calcStochastic(candles, kPeriod, dPeriod);
            const { k, d, prevK, prevD } = stoch;
            let result;
            switch (cond) {
                case 'k_cross_above_d': result = prevK < prevD && k >= d; break;
                case 'k_cross_below_d': result = prevK > prevD && k <= d; break;
                case 'k_below':         result = k < val; break;
                case 'k_above':         result = k > val; break;
                case 'kd_both_below':   result = k < val && d < val; break;
                case 'kd_both_above':   result = k > val && d > val; break;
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
            const value  = adxData?.adx ?? 0;
            const result = compareValue(value, op, thr);
            ind._logMsgs?.push(`ADX(${period}) ${value.toFixed(1)} ${op} ${thr} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'DMI': {
            const dir   = block.params.direction || 'bullish';
            const period = +(block.params.period ?? 14);
            const candles = candlesForCalc(ind);
            const adxData = (usesPrecomputed(ind, { adxPeriod: period }) || !candles)
                ? ind.adx
                : calcADX(candles, period);
            const plus  = adxData?.plusDI ?? 0;
            const minus = adxData?.minusDI ?? 0;
            let result = false;
            if (dir === 'bullish') result = plus > minus;
            else if (dir === 'bearish') result = minus > plus;
            ind._logMsgs?.push(`DMI +${plus.toFixed(1)} / -${minus.toFixed(1)} ${result ? '✓' : '✗'}`);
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
            let result = false;
            if (cond === 'bullish') result = dir === 'bullish';
            else if (cond === 'bearish') result = dir === 'bearish';
            else if (cond === 'flip_bullish') result = prev === 'bearish' && dir === 'bullish';
            else if (cond === 'flip_bearish') result = prev === 'bullish' && dir === 'bearish';
            ind._logMsgs?.push(`Supertrend ${dir || 'n/a'} ${result ? '✓' : '✗'}`);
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
            const vwapData = (usesPrecomputed(ind, { vwapPeriod: period }) || !candles)
                ? ind.vwap
                : calcVWAP(candles, period);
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
                ? (ind.stochRsi || { k: 50, d: 50, prevK: 50, prevD: 50 })
                : calcStochRSI(candles, rsiPeriod, stochPeriod, kPeriod, dPeriod);
            let result = false;
            if (cond === 'k_cross_above_d') result = st.prevK < st.prevD && st.k >= st.d;
            else if (cond === 'k_cross_below_d') result = st.prevK > st.prevD && st.k <= st.d;
            else if (cond === 'k_below') result = st.k < val;
            else if (cond === 'k_above') result = st.k > val;
            else if (cond === 'kd_both_below') result = st.k < val && st.d < val;
            else if (cond === 'kd_both_above') result = st.k > val && st.d > val;
            ind._logMsgs?.push(`StochRSI K${st.k?.toFixed(1)} ${cond} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'CCI': {
            const cond = block.params.condition || 'above';
            const val  = +(block.params.value ?? 100);
            const period = +(block.params.period ?? 20);
            const candles = candlesForCalc(ind);
            const cci = (usesPrecomputed(ind, { cciPeriod: period }) || !candles)
                ? (ind.cci || { value: 0, prev: 0 })
                : calcCCI(candles, period);
            let result = false;
            if (cond === 'above') result = cci.value > val;
            else if (cond === 'below') result = cci.value < val;
            else if (cond === 'cross_above') result = cci.prev <= val && cci.value > val;
            else if (cond === 'cross_below') result = cci.prev >= val && cci.value < val;
            ind._logMsgs?.push(`CCI ${cci.value?.toFixed(1)} ${cond} ${val} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'WILLIAMS_R': {
            const cond = block.params.condition || 'below';
            const val  = +(block.params.value ?? -80);
            const period = +(block.params.period ?? 14);
            const candles = candlesForCalc(ind);
            const wr = (usesPrecomputed(ind, { williamsPeriod: period }) || !candles)
                ? (ind.williamsR || { value: -50, prev: -50 })
                : calcWilliamsR(candles, period);
            let result = false;
            if (cond === 'below') result = wr.value < val;
            else if (cond === 'above') result = wr.value > val;
            ind._logMsgs?.push(`Williams %R ${wr.value?.toFixed(1)} ${cond} ${val} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'MFI': {
            const cond = block.params.condition || 'above';
            const val  = +(block.params.value ?? 80);
            const period = +(block.params.period ?? 14);
            const candles = candlesForCalc(ind);
            const mfi = (usesPrecomputed(ind, { mfiPeriod: period }) || !candles)
                ? (ind.mfi || { value: 50, prev: 50 })
                : calcMFI(candles, period);
            let result = false;
            if (cond === 'below') result = mfi.value < val;
            else if (cond === 'above') result = mfi.value > val;
            ind._logMsgs?.push(`MFI ${mfi.value?.toFixed(1)} ${cond} ${val} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'OBV': {
            const cond = block.params.condition || 'above_ema';
            const period = +(block.params.emaPeriod ?? 20);
            const candles = candlesForCalc(ind);
            const obv = (usesPrecomputed(ind, { obvEmaPeriod: period }) || !candles)
                ? (ind.obv || { obv: 0, prevObv: 0, ema: 0 })
                : calcOBV(candles, period);
            let result = false;
            if (cond === 'above_ema') result = obv.obv > obv.ema;
            else if (cond === 'below_ema') result = obv.obv < obv.ema;
            else if (cond === 'rising') result = obv.obv > obv.prevObv;
            else if (cond === 'falling') result = obv.obv < obv.prevObv;
            ind._logMsgs?.push(`OBV ${cond.replace(/_/g, ' ')} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'PSAR': {
            const cond = block.params.condition || 'bullish';
            const step = +(block.params.step ?? 0.02);
            const max = +(block.params.max ?? 0.2);
            const candles = candlesForCalc(ind);
            const psar = (usesPrecomputed(ind, { psarStep: step, psarMax: max }) || !candles)
                ? (ind.psar || { trendUp: true, prevTrendUp: true })
                : calcPSAR(candles, step, max);
            let result = false;
            if (cond === 'bullish') result = psar.trendUp === true;
            else if (cond === 'bearish') result = psar.trendUp === false;
            else if (cond === 'flip_bullish') result = psar.prevTrendUp === false && psar.trendUp === true;
            else if (cond === 'flip_bearish') result = psar.prevTrendUp === true && psar.trendUp === false;
            ind._logMsgs?.push(`PSAR ${cond.replace(/_/g, ' ')} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'VOLUME_SPIKE': {
            const mult   = +(block.params.multiplier ?? 2);
            const result = ind.volumeRatio >= mult;
            ind._logMsgs?.push(`Vol ${ind.volumeRatio?.toFixed(2)}x ≥ ${mult}x ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'ATR': {
            const op     = block.params.condition || '>';
            const thr    = +(block.params.value ?? 0);
            const period = +(block.params.period ?? 14);
            const candles = candlesForCalc(ind);
            const value = (usesPrecomputed(ind, { atrPeriod: period }) || !candles)
                ? ind.atr
                : calcATR(candles, period);
            const result = compareValue(value, op, thr);
            ind._logMsgs?.push(`ATR(${period}) ${value?.toFixed(2)} ${op} ${thr} ${result ? '✓' : '✗'}`);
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
                const tA       = (ind.trendMtf || {})[tfA] || 'neutral';
                const tB       = (ind.trendMtf || {})[tfB] || 'neutral';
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
            const result = detectCandlePattern(ind.candles5m || [], pat);
            ind._logMsgs?.push(`${pat} pattern ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'NEAR_SUPPORT': {
            const support = calcSupportLevel(ind.candles5m || []);
            const pct     = +(block.params.pct ?? 1);
            const result  = ind.price >= support && ind.price <= support * (1 + pct / 100);
            ind._logMsgs?.push(`Near Support(${support.toFixed(2)}) ±${pct}% ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'NEAR_RESISTANCE': {
            const resistance = calcResistanceLevel(ind.candles5m || []);
            const pct        = +(block.params.pct ?? 1);
            const result     = ind.price <= resistance && ind.price >= resistance * (1 - pct / 100);
            ind._logMsgs?.push(`Near Resist(${resistance.toFixed(2)}) ±${pct}% ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'HIGHER_HIGH': {
            const highs  = getSwingHighs(ind.candles5m || []);
            const result = highs.length >= 2 && highs[highs.length - 1] > highs[highs.length - 2];
            ind._logMsgs?.push(`Higher High ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'LOWER_LOW': {
            const lows   = getSwingLows(ind.candles5m || []);
            const result = lows.length >= 2 && lows[lows.length - 1] < lows[lows.length - 2];
            ind._logMsgs?.push(`Lower Low ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'TREND_MTF': {
            const tf     = block.params.timeframe || '4h';
            const dir    = block.params.direction || 'bullish';
            const trend  = (ind.trendMtf || {})[tf] || 'neutral';
            const result = dir === 'any' ? trend !== 'neutral' : trend === dir;
            ind._logMsgs?.push(`${tf} ${trend} ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'TRADING_HOURS': {
            const pkt    = new Date(Date.now() + 5 * 3600000);
            const hour   = pkt.getUTCHours();
            const start  = +(block.params.startHour ?? 8);
            const end    = +(block.params.endHour ?? 18);
            const result = isWithinTradingHours(hour, start, end);
            const pktStr = `${String(pkt.getUTCHours()).padStart(2,'0')}:${String(pkt.getUTCMinutes()).padStart(2,'0')} PKT`;
            ind._logMsgs?.push(`${pktStr} ∈ [${start}:00-${end}:00] ${result ? '✓' : '✗'}`);
            return result;
        }
        case 'DAY_OF_WEEK': {
            const names = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
            const raw   = block.params.days;
            let days;
            if (Array.isArray(raw)) {
                days = raw.map((value) => Number.isFinite(Number(value)) ? Number(value) : names[String(value).slice(0, 3).toLowerCase()]).filter((value) => value != null);
            } else if (typeof raw === 'string' && raw.trim()) {
                days = raw.split(',').map((part) => part.trim().toLowerCase()).map((part) => {
                    const asNumber = Number(part);
                    return Number.isFinite(asNumber) ? asNumber : names[part.slice(0, 3)];
                }).filter((value) => value != null);
            } else {
                days = [1, 2, 3, 4, 5];
            }
            if (!days.length) days = [1, 2, 3, 4, 5];
            const pkt = new Date(Date.now() + 5 * 3600000);
            const result = days.includes(pkt.getUTCDay());
            ind._logMsgs?.push(`Day ${pkt.getUTCDay()} ${result ? '✓' : '✗'}`);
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
            // Unknown/unsupported condition blocks must never pass silently.
            return false;
    }
}

// Resolve a block's optional timeframe against the precomputed per-timeframe
// indicator sets. Empty/unknown timeframes use the strategy's primary set.
function evaluateBlock(block, ind) {
    const timeframe = block?.timeframe;
    const frame = timeframe && ind.byTimeframe?.[timeframe];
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
    const frame = timeframe && ind.byTimeframe?.[timeframe];
    if (!frame) {
        ind.tradeDir = tradeDir;
        return { view: ind, frame: ind };
    }
    const view = {
        ...frame,
        byTimeframe: ind.byTimeframe,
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

function isActionableBranch(ifBlock) {
    return (ifBlock.actions || []).some((block) => (
        ['ENTER_LONG', 'ENTER_SHORT', 'EXIT_POSITION', 'ALERT_ONLY'].includes(block.type)
    ));
}

// Walk an IF / ELSE IF / ELSE chain, including nested children. Returns the
// deepest matching branch (or the parent when no child is actionable).
function findMatchingIfBranch(ifBlocks, ind, options = {}) {
    const {
        filters = [],
        depth = 1,
        skipFilters = false,
        parentTradeDir = 'bullish',
    } = options;

    let chainMatched = false;

    for (const ifBlock of ifBlocks || []) {
        const actions = ifBlock.actions || [];
        const dirBlock = actions.find((block) => ['ENTER_LONG', 'ENTER_SHORT'].includes(block.type));
        const tradeDir = dirBlock
            ? (dirBlock.type === 'ENTER_SHORT' ? 'bearish' : 'bullish')
            : parentTradeDir;
        const { view, frame } = timeframeView(ind, ifBlock.timeframe, tradeDir);

        // Filters gate entries only. Exits pass skipFilters so an old entry
        // filter can never prevent a position from closing.
        if (!skipFilters && filters.length) {
            ind._logMsgs = [];
            view._logMsgs = ind._logMsgs;
            view._pendingSignal = ind._pendingSignal;
            const passFilters = evaluateFilterBlocks(filters, view);
            syncPendingSignal(ind, view);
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
        chainMatched = true;
        ind.tradeDir = tradeDir;

        let result = {
            ifBlock,
            frame,
            view,
            depth,
            blockEvalStr,
            path: [ifBlock],
            hasAction: isActionableBranch(ifBlock),
        };

        if (ifBlock.children?.length && depth < 3) {
            const child = findMatchingIfBranch(ifBlock.children, ind, {
                filters,
                depth: depth + 1,
                skipFilters,
                parentTradeDir: tradeDir,
            });
            if (child?.hasAction) {
                result = {
                    ...child,
                    path: [ifBlock, ...child.path],
                };
            }
        }

        return result;
    }

    return null;
}

function findExitAction(ifBlocks, ind, parentTradeDir = 'bullish') {
    const branch = findMatchingIfBranch(ifBlocks, ind, {
        filters: [],
        skipFilters: true,
        parentTradeDir,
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

// ── Per-coin indicators ──────────────────────────────────────
// _debugFirstScan tracks whether the one-time indicator debug log has fired
const _debugFirstScan = new Set();

async function calcIndicators(symbol, timeframe, emaPeriods, smaPeriods, mtfTimeframes = [], indicatorParams = {}) {
    // Fetch from Binance Futures (same exchange as scanner) with +1 candle so
    // we can safely drop the last open candle via slice(0, -1).
    const [cRaw, c1hRaw, c4hRaw] = await Promise.all([
        fetchCandles(symbol, timeframe, 400),
        fetchCandles(symbol, '1h', 61),
        fetchCandles(symbol, '4h', 61),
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
    const macd   = calcMACD(closes);
    const atr    = calcATR(candles, ip.atrPeriod);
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

    const emas = {};
    for (const p of emaPeriods) {
        const ser = calcEMASeries(closes, p);
        emas[p] = ser[ser.length - 1];
    }
    const smas = {};
    for (const p of smaPeriods) {
        const ser = calcSMASeries(closes, p);
        smas[p] = ser[ser.length - 1];
    }

    // MTF trend — fetched with per-timeframe caching
    const trendMtf = {};
    if (mtfTimeframes.length > 0) {
        await Promise.all(mtfTimeframes.map(async tf => {
            trendMtf[tf] = await getMtfTrend(symbol, tf);
        }));
    }

    return {
        price, rsi, prevRsi, macd, atr, volumeRatio, emas, smas, stoch, bb,
        adx, supertrend, ichimoku, vwap, stochRsi, cci, williamsR, mfi, obv, psar,
        indicatorParams: ip,
        trend4h:  getTrend(c4h),
        trend1h:  getTrend(c1h),
        trendMtf,
        candles5m: candles,
    };
}

// Precompute one indicator set per signal timeframe (max 3).
async function calcIndicatorsForTimeframes(symbol, timeframes, emaPeriods, smaPeriods, mtfTimeframes = [], indicatorParams = {}) {
    const list = [...new Set((timeframes || []).filter(Boolean))].slice(0, 3);
    if (!list.length) list.push('5m');
    const entries = await Promise.all(list.map(async (timeframe) => [
        timeframe,
        await calcIndicators(symbol, timeframe, emaPeriods, smaPeriods, mtfTimeframes, indicatorParams),
    ]));
    return Object.fromEntries(entries);
}

function getNeededPeriods(allBlocks) {
    const emaPeriods   = new Set();
    const smaPeriods   = new Set();
    const mtfTimeframes = new Set();
    const indicatorParams = {};
    for (const b of allBlocks) {
        if (b.type === 'RSI' || b.type === 'RSI_CROSS') indicatorParams.rsiPeriod = +(b.params.period ?? 14);
        if (b.type === 'ATR') indicatorParams.atrPeriod = +(b.params.period ?? 14);
        if (b.type === 'BB') indicatorParams.bbPeriod = +(b.params.period ?? 20);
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
    return {
        emaPeriods: [...emaPeriods],
        smaPeriods: [...smaPeriods],
        mtfTimeframes: [...mtfTimeframes],
        indicatorParams,
    };
}

function getSLBlock(actions) { return actions.find(b => b.type === 'STOP_LOSS'); }
function getTPBlock(actions) { return actions.find(b => b.type === 'TAKE_PROFIT'); }
function getSizeBlock(actions) { return actions.find(b => b.type === 'POSITION_SIZE'); }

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
function resolveProtection(side, price, atr, actions, signal = null) {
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
        return 0.01;
    }
    return Number.isFinite(qty) && qty > 0 ? parseFloat(qty.toFixed(6)) : 0;
}

// ── Binance USDT-M order placement ──────────────────────────
async function placeBinanceOrder(userId, symbol, side, price, atr, actions, store, signal = null) {
    const sizeBlock = getSizeBlock(actions);
    const filters = await binanceApi.getExchangeFilters(symbol, store.testnet !== false);

    let balance = 0;
    try {
        const account = await binanceSigned(store, 'GET', '/fapi/v2/account');
        balance = Number(account.availableBalance) || Number(account.totalWalletBalance) || 0;
    } catch (_) { /* fall through with the default size */ }

    let qty = calculateQuantity(sizeBlock, price, balance);
    qty = Number(binanceApi.roundDownToStep(qty, filters.stepSize));
    if (!(qty > 0) || qty < filters.minQty || qty * price < filters.minNotional) {
        throw new Error(
            `Binance order size is too small (qty ${qty}, min ${filters.minQty}, ` +
            `min notional ${filters.minNotional} USDT).`
        );
    }

    const { sl, tp } = resolveProtection(side, price, atr, actions, signal);
    const slBlock = getSLBlock(actions);
    const tpBlock = getTPBlock(actions);
    const dual = await binancePositionMode(store);
    const positionSide = dual ? (side === 'Buy' ? 'LONG' : 'SHORT') : undefined;

    const entryParams = {
        symbol,
        side: side === 'Buy' ? 'BUY' : 'SELL',
        type: 'MARKET',
        quantity: String(qty),
        newOrderRespType: 'RESULT',
    };
    if (positionSide) entryParams.positionSide = positionSide;

    const entry = await binanceSigned(store, 'POST', '/fapi/v1/order', entryParams);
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
        await closeBinancePosition(store, symbol).catch(() => {});
        throw new Error('Binance SL/TP is on the wrong side of the fill price; position closed.');
    }

    const protection = [];
    const placeProtection = (type, triggerPrice) => {
        const params = {
            algoType: 'CONDITIONAL',
            symbol,
            side: side === 'Buy' ? 'SELL' : 'BUY',
            type,
            triggerPrice: binanceApi.roundToTick(triggerPrice, filters.tickSize),
            closePosition: 'true',
            workingType: 'MARK_PRICE',
        };
        if (positionSide) params.positionSide = positionSide;
        return binanceSigned(store, 'POST', '/fapi/v1/algoOrder', params);
    };

    try {
        if (finalSl != null) {
            protection.push({ type: 'SL', order: await placeProtection('STOP_MARKET', finalSl) });
        }
        if (finalTp != null) {
            protection.push({ type: 'TP', order: await placeProtection('TAKE_PROFIT_MARKET', finalTp) });
        }
    } catch (error) {
        // Never leave an unprotected market position behind.
        await closeBinancePosition(store, symbol).catch(() => {});
        throw new Error(`Binance protection order failed; position closed. ${error.message}`);
    }

    return {
        orderId: entry.orderId,
        sl: finalSl,
        tp: finalTp,
        qty,
        entryPrice: fillPrice,
        protection,
    };
}

// ── Order placement ──────────────────────────────────────────
async function placeOrder(userId, symbol, side, price, atr, actions, store, signal = null) {
    if (store?.exchange === 'binance') {
        return placeBinanceOrder(userId, symbol, side, price, atr, actions, store, signal);
    }

    const sizeBlock = getSizeBlock(actions);
    const { sl, tp } = resolveProtection(side, price, atr, actions, signal);

    // Calculate quantity (use 1% of capital default)
    let qty = 0.01;
    if (sizeBlock) {
        const t = sizeBlock.params.type || 'pct_capital';
        if (t === 'USDT' || t === 'fixed_usdt') {
            qty = calculateQuantity(sizeBlock, price);
        } else {
            // % of capital — fetch balance
            try {
                const balRes = await bybitRequest(
                    store.apiKey, store.apiSecret, store.env,
                    'GET', '/v5/account/wallet-balance', { accountType: 'UNIFIED' }
                );
                const bal = +balRes?.result?.list?.[0]?.totalAvailableBalance ?? 100;
                qty = calculateQuantity(sizeBlock, price, bal);
            } catch (_) { qty = 0.01; }
        }
    }

    if (!Number.isFinite(qty) || qty <= 0) {
        throw new Error('Calculated order quantity is zero. Increase position size or check the current price.');
    }

    const orderParams = {
        category: 'linear', symbol, side, orderType: 'Market',
        qty: String(qty), timeInForce: 'GTC',
    };
    if (sl) orderParams.stopLoss = String(parseFloat(sl.toFixed(4)));
    if (tp) orderParams.takeProfit = String(parseFloat(tp.toFixed(4)));

    const res = await bybitRequest(store.apiKey, store.apiSecret, store.env, 'POST', '/v5/order/create', orderParams);
    if (res.retCode !== 0) throw new Error(res.retMsg);

    return { orderId: res.result?.orderId, sl, tp, qty, entryPrice: price };
}

// ── External (TradingView webhook) orders ────────────────────
async function getBybitStoreForUser(userId) {
    const raw = await BybitStore.findOne({ userId }).lean();
    const env = raw?.activeEnv || 'mainnet';
    const cred = raw?.[env] || {};
    if (!cred.apiKey || !cred.apiSecret) return null;
    return { exchange: 'bybit', apiKey: cred.apiKey, apiSecret: cred.apiSecret, env };
}

async function getBinanceStoreForUser(userId) {
    const raw = await BinanceStore.findOne({ userId }).lean();
    if (!raw?.apiKey || !raw?.apiSecret) return null;
    const apiKey = credentials.decrypt(raw.apiKey);
    const apiSecret = credentials.decrypt(raw.apiSecret);
    if (!apiKey || !apiSecret) return null;
    return {
        exchange: 'binance',
        apiKey,
        apiSecret,
        testnet: raw.testnet !== false,
    };
}

async function getExecutionStore(userId, exchange = 'bybit') {
    return exchange === 'binance'
        ? getBinanceStoreForUser(userId)
        : getBybitStoreForUser(userId);
}

async function binanceSigned(store, method, path, params = {}) {
    const result = await binanceApi.signedRequest({
        apiKey: store.apiKey,
        apiSecret: store.apiSecret,
        testnet: store.testnet !== false,
        market: 'futures',
        method,
        path,
        params,
    });
    if (!result.ok || result.data?.code !== undefined) {
        throw new Error(result.data?.msg || `Binance request failed (${result.status})`);
    }
    return result.data;
}

const _binanceModeCache = new Map();
async function binancePositionMode(store) {
    const key = `${store.testnet !== false ? 'demo' : 'live'}:${store.apiKey.slice(0, 10)}`;
    const cached = _binanceModeCache.get(key);
    if (cached && Date.now() - cached.cachedAt < 300000) return cached.dual;
    const data = await binanceSigned(store, 'GET', '/fapi/v1/positionSide/dual');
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
            positionSide: position.positionSide,
        }));
}

async function getExchangePositions(store) {
    if (!store) return [];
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
    if (!position) return { closed: false, price: await getLastPrice(symbol) };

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
        price: Number(detail.avgPrice) || Number(order.avgPrice) || await getLastPrice(symbol),
    };
}

async function getLastPrice(symbol) {
    try {
        const r = await fetch(`https://fapi.binance.com/fapi/v1/ticker/price?symbol=${symbol}`);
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
        price: await getLastPrice(symbol),
    };
}

async function closeExternalPosition(userId, symbol, storeOrExchange = 'bybit') {
    const store = storeOrExchange && typeof storeOrExchange === 'object'
        ? storeOrExchange
        : await getExecutionStore(userId, storeOrExchange);
    if (!store) {
        throw new Error(`${storeOrExchange === 'binance' ? 'Binance' : 'Bybit'} API credentials are not configured.`);
    }
    if (store.exchange === 'binance') return closeBinancePosition(store, symbol);

    const positions = await getBybitPositions(store);
    const position  = positions.find((p) => String(p.symbol).toUpperCase() === String(symbol).toUpperCase());
    if (!position) return { closed: false, price: await getLastPrice(symbol) };

    const side = position.side === 'Sell' ? 'Buy' : 'Sell';
    const qty  = position.size;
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
        price: await getLastPrice(symbol),
    };
}

// ── Bot state registry ───────────────────────────────────────
const bots   = new Map(); // userId → { timerId, status, strategyId, ... }
const botLogs = new Map(); // userId → string[]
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
    const seconds = Math.min(900, Math.max(15, Number(scanInterval) || 30));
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
            // Enforce 10,000 log limit per user — trim oldest if exceeded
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
        if (!discord?.webhookUrl) return null;
        if (discord?.alerts?.strategyBotAlerts === false) return null;
        return discord.webhookUrl;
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

async function checkClosedTrades(userId, store, strategyId) {
    if (!store) return;
    const openTrades = await BotTrade.find({ userId, strategyId, status: 'open' }).lean().catch(() => []);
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
        if (openSymbols.has(trade.symbol)) continue; // still open on the exchange

        let exitPrice = trade.entryPrice;
        try {
            exitPrice = (await getLastPrice(trade.symbol)) || trade.entryPrice;
        } catch (_) {}

        // Determine if TP or SL hit
        let closeType = 'tp_hit';
        if (trade.sl != null && trade.tp != null) {
            closeType = Math.abs(exitPrice - trade.sl) <= Math.abs(exitPrice - trade.tp) ? 'sl_hit' : 'tp_hit';
        } else if (trade.sl != null) {
            const isLong = trade.side === 'LONG';
            closeType = (isLong ? exitPrice <= trade.sl : exitPrice >= trade.sl) ? 'sl_hit' : 'tp_hit';
        }

        const pnl    = (exitPrice - trade.entryPrice) * (trade.quantity || 0.01) * (trade.side === 'LONG' ? 1 : -1);
        const pnlPct = trade.entryPrice ? pnl / (trade.entryPrice * (trade.quantity || 0.01)) * 100 : null;

        await BotTrade.findByIdAndUpdate(trade._id, { status: 'closed', exitPrice, closedAt: new Date(), pnl }).catch(() => {});
        addLog(userId, 'trade', `${trade.symbol} ${closeType === 'tp_hit' ? 'TP' : 'SL'} hit @ ${exitPrice} | PnL: ${pnl.toFixed(4)} USDT`);
        emit(userId, 'strategy:trade_closed', { symbol: trade.symbol, type: closeType, pnl, exitPrice });

        if (webhook) {
            sendStrategyBotAlert(webhook, closeType, {
                symbol: trade.symbol, direction: trade.side,
                entryPrice: trade.entryPrice, exitPrice,
                pnl, pnlPct, strategyName: strategyDoc?.name,
            }).catch(() => {});
        }
        if (tgSettings) {
            sendTelegramStrategyBotAlert(tgSettings.botToken, tgSettings.chatId, closeType, {
                symbol: trade.symbol, direction: trade.side,
                entryPrice: trade.entryPrice, exitPrice,
                pnl, pnlPct, strategyName: strategyDoc?.name,
            }).catch(() => {});
        }
    }
}

// Close an open strategy position and update the local trade/PnL record.
// Returns true when the position was actually closed (or alerted in alert-only
// mode), false when the exchange close failed and the trade should be retried.
async function closeStrategyPosition(userId, strategyId, symbol, openPos, ind, alertOnly, reason, store) {
    addLog(userId, 'signal', `${symbol} — ${reason}, closing position`);
    emit(userId, 'strategy:conditions_met', { symbol, side: 'EXIT', conditions: reason });

    if (alertOnly) {
        await consumeExternalSignal(ind._pendingSignal, strategyId);
        return true;
    }

    try {
        // Close the actual exchange position size, not a default 0.01 order.
        const result = await closeExternalPosition(userId, symbol, store);
        if (!result.closed) throw new Error('No matching exchange position found.');
        const exitPrice = result.price || ind.price;
        const pnl = (exitPrice - openPos.entryPrice) * (openPos.quantity || 0) * (openPos.side === 'LONG' ? 1 : -1);
        await BotTrade.updateOne(
            { _id: openPos._id },
            { status: 'closed', closedAt: new Date(), exitPrice, pnl }
        );
        await consumeExternalSignal(ind._pendingSignal, strategyId);
        addLog(userId, 'trade', `${symbol} exit filled @ ${exitPrice} | PnL: ${pnl.toFixed(4)} USDT`);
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

function getStrategyTimeframes(strategy) {
    // IF-level timeframes are the source of truth once they exist. The
    // strategy-level timeframe remains only as a fallback for legacy rules
    // and filters/exit conditions.
    const ifTimeframes = new Set();
    collectIfTimeframes(strategy.blocks?.ifBlocks || [], ifTimeframes);
    if (ifTimeframes.size > 0) return [...ifTimeframes].slice(0, 3);

    return [...new Set([
        String(strategy.timeframe || '5m').toLowerCase(),
        ...(strategy.extraTimeframes || []).map((value) => String(value || '').toLowerCase()),
    ].filter(Boolean))].slice(0, 3);
}

// ── Scan cycle ───────────────────────────────────────────────
async function runScanCycle(userId) {
    const bot = bots.get(userId);
    if (!bot || bot.status === 'stopped') return;

    try {
        const strategy = await Strategy.findById(bot.strategyId).lean();
        // Bug 1+2: bail if startBot replaced this bot while we were awaiting
        if (bots.get(userId) !== bot) return;
        if (!strategy || !strategy.isActive) { await stopBot(userId); return; }

        const blocks    = strategy.blocks || { filters: [], ifBlocks: [], exitConditions: [] };
        const coins     = strategy.coins?.length ? strategy.coins : ['BTCUSDT', 'ETHUSDT'];
        const maxTPD    = strategy.maxTradesPerDay || 3;
        const tf        = strategy.timeframe || '5m';
        const signalTimeframes = getStrategyTimeframes(strategy);
        addLog(userId, 'info', `Signal timeframes: ${signalTimeframes.join(', ')} | check every ${strategy.scanInterval || 30}s`);

        // Guardrail: max trades per day (counted from PKT midnight)
        const dayStart    = getPKTDayStart();
        const tradesToday = await BotTrade.countDocuments({
            userId, strategyId: bot.strategyId, openedAt: { $gte: dayStart },
        });
        addLog(userId, 'info', `Trades today (PKT): ${tradesToday}/${maxTPD}`);
        if (tradesToday >= maxTPD) {
            addLog(userId, 'warn', `Max trades reached: ${tradesToday}/${maxTPD} — bot pausing until midnight PKT`);
            return;
        }

        const strategyExchange = strategy.exchange === 'binance' ? 'binance' : 'bybit';
        const store = await getExecutionStore(userId, strategyExchange);
        const alertOnly = !store;
        if (alertOnly) {
            addLog(userId, 'info', `No ${strategyExchange === 'binance' ? 'Binance' : 'Bybit'} API credentials — running in alert-only mode`);
        } else {
            addLog(userId, 'info', `Execution exchange: ${strategyExchange === 'binance' ? (store.testnet !== false ? 'Binance Demo' : 'Binance Live') : 'Bybit'}`);
        }

        // Check if any open BotTrades were closed on Bybit (TP/SL hit)
        await checkClosedTrades(userId, store, bot.strategyId);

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
        const { emaPeriods, smaPeriods, mtfTimeframes, indicatorParams } = getNeededPeriods(allCondBlocks);

        // ── Position guard ──
        // Always call Bybit API live. On error → default to SKIP (safe).
        let bybitPositions = [];
        let posApiError    = null;
        try {
            bybitPositions = store ? await getExchangePositions(store) : [];
        } catch (e) {
            posApiError = e.message;
        }

        const bybitHasPos = bybitPositions.length > 0;
        const openDbCount = await BotTrade.countDocuments({ userId, strategyId: bot.strategyId, status: 'open' }).catch(() => 0);

        // Any live Bybit position blocks new entries, even if the local DB is
        // missing a record. A live position is the safer source of truth.
        const hasOpenPosition = posApiError ? true : bybitHasPos;
        if (posApiError) {
            addLog(userId, 'warn', `Bybit position API error — defaulting to SKIP (safe): ${posApiError}`);
        } else if (!bybitHasPos && openDbCount > 0) {
            addLog(userId, 'warn', 'Position flag mismatch — Bybit shows no position; stale DB trade will be reconciled');
        }

        if (!posApiError) {
            if (hasOpenPosition) {
                const topPos = bybitPositions[0];
                addLog(userId, 'info', `${strategyExchange === 'binance' ? 'Binance' : 'Bybit'} check — ${bybitPositions.length} open position(s)${topPos ? ` (${topPos.symbol} ${topPos.side || ''})` : ''} — skipping scan`);
            } else {
                addLog(userId, 'info', `${strategyExchange === 'binance' ? 'Binance' : 'Bybit'} check — 0 open positions — proceeding with scan`);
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
                    sym, signalTimeframes, emaPeriods, smaPeriods, mtfTimeframes, indicatorParams
                );
                const ind = byTimeframe[tf] || Object.values(byTimeframe)[0];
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
                        if (closed) foundSignals++;
                    }
                    continue; // Already in a trade — skip entry logic
                }

                // Skip entry if any Bybit position is open (one at a time rule)
                if (hasOpenPosition) {
                    const topPos = bybitPositions[0];
                    addLog(userId, 'info', `Skipping scan — ${sym} ${topPos?.side || 'Buy'} position open`);
                    continue;
                }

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
                    const dirBlock = actions.find(b => ['ENTER_LONG', 'ENTER_SHORT'].includes(b.type));
                    const isAlertOnly = actions.some(b => b.type === 'ALERT_ONLY') || alertOnly;
                    const isExitAction = actions.some(b => b.type === 'EXIT_POSITION');
                    const branchInd = matchedBranch.frame || ind;
                    const blockEvalStr = matchedBranch.blockEvalStr;

                    if (!dirBlock && isExitAction) {
                        addLog(userId, 'info', `${sym} matched an exit action but no position is open — nothing to do`);
                    } else if (!dirBlock && !isAlertOnly) {
                        addLog(userId, 'warn', `${sym} matched ${ifBlock.type.toUpperCase()} but has no entry action — skipping`);
                    } else {
                        const side = dirBlock?.type === 'ENTER_SHORT' ? 'Sell' : 'Buy';
                        const dir  = side === 'Buy' ? 'LONG' : 'SHORT';

                        emit(userId, 'strategy:conditions_met', { symbol: sym, side: dir, conditions: blockEvalStr });

                        if (isAlertOnly) {
                            addLog(userId, 'signal', `${sym} matched ${ifBlock.type.toUpperCase()} (${blockEvalStr}) → alert-only`);
                            try {
                                await sendStrategyAlert(userId, `🔔 STRATEGY ALERT — ${sym}\nStrategy: ${strategy.name}\nSignal: ${dir}\nBlock: ${ifBlock.type}\nPrice: ${branchInd.price}\n${new Date().toLocaleString('en-US', { timeZone: 'Asia/Karachi' })} PKT`);
                            } catch (_) {}
                            await consumeExternalSignal(ind._pendingSignal, bot.strategyId);
                        } else {
                            // Guardrail: daily drawdown check (PKT midnight)
                            const closedToday = await BotTrade.find({ userId, strategyId: bot.strategyId, openedAt: { $gte: dayStart }, status: 'closed' }).lean();
                            const todayPnL    = closedToday.reduce((s, t) => s + (t.pnl || 0), 0);
                            const ddLimit     = strategy.dailyDrawdownLimit ?? 50;
                            const ddAbs       = Math.abs(todayPnL).toFixed(2);
                            const ddSign      = todayPnL >= 0 ? '+' : '-';
                            if (todayPnL < 0 && Math.abs(todayPnL) >= ddLimit) {
                                addLog(userId, 'warn', `Drawdown check — Today PnL: -$${ddAbs} — limit: $${ddLimit} — stopping bot`);
                                await stopBot(userId);
                                return;
                            }
                            addLog(userId, 'info', `Drawdown check — Today PnL: ${ddSign}$${ddAbs} — limit: $${ddLimit} — OK`);

                            // Place order using the matched IF branch's timeframe
                            // (price/ATR may be from a 1m or 15m frame).
                            try {
                                const { orderId, sl, tp, qty, entryPrice } = await placeOrder(
                                    userId, sym, side, branchInd.price, branchInd.atr, actions, store, ind._pendingSignal
                                );
                                await consumeExternalSignal(ind._pendingSignal, bot.strategyId);
                                const branchPath = (matchedBranch.path || []).map((block) => block.timeframe || 'primary');
                                await BotTrade.create({
                                    userId, strategyId: bot.strategyId, exchange: strategyExchange, symbol: sym, side: dir,
                                    entryPrice: entryPrice || branchInd.price, sl, tp, quantity: qty, status: 'open',
                                    conditionsMet: {
                                        conditions: blockEvalStr,
                                        depth: matchedBranch.depth,
                                        timeframes: branchPath,
                                    },
                                });
                                addLog(userId, 'trade', `${sym} matched ${ifBlock.type.toUpperCase()} depth ${matchedBranch.depth} (${blockEvalStr}) → ${dir} @ ${entryPrice || branchInd.price} | SL: ${sl ?? 'none'} | TP: ${tp ?? 'none'} | Qty: ${qty} | ${strategyExchange}`);
                                emit(userId, 'strategy:order_placed', { symbol: sym, side: dir, entry: branchInd.price, sl, tp });
                                // Discord notification
                                getStrategyBotWebhook(userId).then(wh => {
                                    if (wh) sendStrategyBotAlert(wh, 'trade_placed', {
                                        symbol: sym, direction: dir, entryPrice: entryPrice || branchInd.price,
                                        sl, tp, qty, strategyName: strategy.name,
                                    }).catch(() => {});
                                }).catch(() => {});
                                getTelegramBotSettings(userId).then(tg => {
                                    if (tg) sendTelegramStrategyBotAlert(tg.botToken, tg.chatId, 'trade_placed', {
                                        symbol: sym, direction: dir, entryPrice: entryPrice || branchInd.price,
                                        sl, tp, qty, strategyName: strategy.name,
                                    }).catch(() => {});
                                }).catch(() => {});
                                foundSignals++;
                            } catch (e) {
                                addLog(userId, 'error', `Order failed ${sym}: ${e.message}`);
                                emit(userId, 'strategy:order_failed', { symbol: sym, error: e.message });
                            }
                        }
                    }
                }

            } catch (e) {
                addLog(userId, 'error', `Scan error ${sym}: ${e.message}`);
            }
        }

        bot.status = 'idle';
        emit(userId, 'strategy:scan_complete', { found: foundSignals, duration: ((Date.now() - bot.lastScan) / 1000).toFixed(1) });

    } catch (e) {
        addLog(userId, 'error', `Scan cycle error: ${e.message}`);
        bot.status = 'idle';
    }
}

// ── Public API ───────────────────────────────────────────────

// Continuous candle-close polling (every 30s)
async function pollCandle(userId) {
    const bot = bots.get(userId);
    if (!bot) return;
    if (bot.status === 'scanning') {
        addLog(userId, 'info', 'Poll tick skipped — previous scan still running');
        return;
    }
    try {
        const strategy = await Strategy.findById(bot.strategyId).lean();
        // Bug 1+2: if startBot replaced this bot while we were awaiting, exit quietly
        // instead of calling stopBot() which would kill the new bot.
        if (bots.get(userId) !== bot) return;
        if (!strategy || !strategy.isActive) { await stopBot(userId); return; }

        const tf      = strategy.timeframe || '5m';
        const refCoin = strategy.coins?.[0] || 'BTCUSDT';
        const timeframes = getStrategyTimeframes(strategy);

        // Use Binance (same source as indicator calculation) to detect a close
        // on any of the selected signal timeframes.
        const snapshots = await Promise.all(timeframes.map(async (frame) => [
            frame,
            await fetchCandles(refCoin, frame, 2),
        ]));
        const lastCandleTs = (bot.lastCandleTs && typeof bot.lastCandleTs === 'object')
            ? bot.lastCandleTs
            : {};
        let newTimeframe = null;
        for (const [frame, candles] of snapshots) {
            if (!candles.length) continue;
            const latestTs = candles[candles.length - 1].time;
            if (!lastCandleTs[frame] || latestTs > lastCandleTs[frame]) {
                lastCandleTs[frame] = latestTs;
                if (!newTimeframe) newTimeframe = frame;
            }
        }
        bot.lastCandleTs = lastCandleTs;

        let scanned = false;
        if (newTimeframe) {
            addLog(userId, 'info', `New ${newTimeframe} candle detected - scanning`);
            // Wait 500ms for Binance to finalize the closed candle before scanning
            await new Promise(r => setTimeout(r, 500));
            await runScanCycle(userId);
            scanned = true;
        }

        // External signals should not have to wait for the next candle close
        // (which can be hours on high timeframes). Trigger a scan shortly
        // after a signal arrives, throttled so a signal that never matches
        // cannot cause a scan every 30 seconds.
        if (!scanned && Date.now() - (bot.lastSignalScan || 0) >= 60000) {
            const pending = await ExternalSignal.exists({
                userId,
                consumedAt: null,
                expiresAt: { $gt: new Date() },
                $or: [
                    { strategyId: '' },
                    { strategyId: String(bot.strategyId) },
                    { strategyId: { $exists: false } },
                ],
            });
            if (pending) {
                bot.lastSignalScan = Date.now();
                addLog(userId, 'info', 'External TradingView signal waiting — scanning now');
                await runScanCycle(userId);
            }
        }
    } catch (e) {
        addLog(userId, 'error', `Candle poll error: ${e.message}`);
    }
}

const starting = new Set(); // guard against concurrent startBot calls

async function startBot(userId, strategyId) {
    if (starting.has(userId)) return { ok: true };
    starting.add(userId);
    try {
        await stopBot(userId);
        await Strategy.findByIdAndUpdate(strategyId, { isActive: true });

        const strategy = await Strategy.findById(strategyId).lean();

        const bot = {
            strategyId, status: 'idle', lastScan: null, lastCandleTs: null,
            lastSignalScan: 0, timerId: setBotTimer(userId, strategy?.scanInterval),
        };
        bots.set(userId, bot);
        addLog(userId, 'info', `Bot started - strategy: "${strategy?.name}" | exchange: ${strategy?.exchange || 'bybit'} | coins: ${(strategy?.coins || []).join(', ') || 'default'} | if-blocks: ${(strategy?.blocks?.ifBlocks || []).length}`);
        const _maxTPD = strategy?.maxTradesPerDay;
        if (!_maxTPD) addLog(userId, 'warn', `maxTradesPerDay not set — defaulting to 3`);
        else          addLog(userId, 'info', `Max trades per day: ${_maxTPD} (loaded from strategy)`);
        const _ddl    = strategy?.dailyDrawdownLimit;
        if (!_ddl)    addLog(userId, 'warn', `dailyDrawdownLimit not set — defaulting to $50`);
        else          addLog(userId, 'info', `Daily drawdown limit: $${_ddl}`);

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

async function stopBot(userId) {
    clearBotTimer(userId); // always clear the singleton timer first
    const bot = bots.get(userId);
    if (bot) {
        clearInterval(bot.timerId); // belt-and-suspenders: clear bot ref too
        bots.delete(userId);
    }
    await Strategy.updateMany({ userId }, { isActive: false });
    addLog(userId, 'info', 'Bot stopped');
    return { ok: true };
}

function getStatus(userId) {
    const bot = bots.get(userId);
    if (!bot) return { running: false };
    return {
        running: true,
        status: bot.status,
        strategyId: bot.strategyId,
        lastScan: bot.lastScan,
    };
}

function getLogs(userId) {
    return botLogs.get(userId) || [];
}

async function resumeActiveBots() {
    try {
        const active = await Strategy.find({ isActive: true }).lean();
        for (const s of active) {
            addLog(s.userId, 'info', `Resuming bot from restart — strategy: ${s.name}`);
            await startBot(s.userId, String(s._id));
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

async function closeTradeManually(userId, tradeId) {
    const trade = await BotTrade.findOne({ _id: tradeId, userId }).lean();
    if (!trade)              throw new Error('Trade not found');
    if (trade.status !== 'open') throw new Error('Trade already closed');

    const strategyDoc = await Strategy.findById(trade.strategyId).lean().catch(() => null);
    const exchange = trade.exchange || strategyDoc?.exchange || 'bybit';
    const store = await getExecutionStore(userId, exchange);

    let exitPrice = trade.entryPrice;

    if (store) {
        if (store.exchange === 'binance') {
            const result = await closeExternalPosition(userId, trade.symbol, store);
            if (!result.closed) throw new Error('No matching Binance position found.');
            exitPrice = result.price || await getLastPrice(trade.symbol) || trade.entryPrice;
        } else {
            // Fetch current market price
            try {
                const pr = await bybitRequest(store.apiKey, store.apiSecret, store.env,
                    'GET', '/v5/market/tickers', { category: 'linear', symbol: trade.symbol });
                exitPrice = parseFloat(pr?.result?.list?.[0]?.lastPrice) || trade.entryPrice;
            } catch (_) {}

            // Place market close order
            const closeSide = trade.side === 'LONG' ? 'Sell' : 'Buy';
            const closeRes  = await bybitRequest(store.apiKey, store.apiSecret, store.env,
                'POST', '/v5/order/create', {
                    category: 'linear', symbol: trade.symbol,
                    side: closeSide, orderType: 'Market',
                    qty: String(trade.quantity || 0.01),
                    timeInForce: 'GTC', reduceOnly: true,
                });
            if (closeRes.retCode !== 0) throw new Error(closeRes.retMsg);
        }
    }

    const pnl = (exitPrice - trade.entryPrice) * (trade.quantity || 0.01) * (trade.side === 'LONG' ? 1 : -1);
    const updated = await BotTrade.findByIdAndUpdate(trade._id,
        { status: 'closed', exitPrice, closedAt: new Date(), pnl },
        { new: true }
    ).lean();

    notifyManualClose(userId, trade.symbol);

    // Discord manual close notification
    const pnlPct = (trade.entryPrice && trade.quantity)
        ? pnl / (trade.entryPrice * trade.quantity) * 100
        : null;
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

module.exports = {
    setIO, startBot, stopBot, getStatus, getLogs, resumeActiveBots, closeTradeManually,
    placeExternalOrder, closeExternalPosition, getLastPrice, getBybitStoreForUser, getBybitPositions,
    __test: {
        evaluateBlock, evaluateFilterBlocks, evaluateConditionBlocks,
        blockSummary, getNeededPeriods, calcIndicators, calcIndicatorsForTimeframes, findExternalSignal,
        findExitAction, findMatchingIfBranch, resolveProtection, calculateQuantity, isWithinTradingHours,
        getTrend, getStrategyTimeframes, runScanCycle, bots,
        getBinanceStoreForUser, getExecutionStore, getExchangePositions,
        getBinancePositions, closeBinancePosition, placeBinanceOrder,
    },
};

