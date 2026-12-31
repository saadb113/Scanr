'use strict';

// ══════════════════════════════════════════════════════════════
//  Live market context for the universal Scanr Copilot.
//  The strategy chat already knows how to build rules; this module
//  gives the same conversation enough real price/indicator data to
//  answer "what is BTC doing?", "analyze ETH 4h", etc.
// ══════════════════════════════════════════════════════════════

const FAPI = 'https://fapi.binance.com';
const CACHE_MS = 30_000;
const cache = new Map();

const ALIASES = {
    bitcoin: 'BTC', btc: 'BTC',
    ethereum: 'ETH', eth: 'ETH', ether: 'ETH',
    solana: 'SOL', sol: 'SOL',
    binancecoin: 'BNB', bnb: 'BNB',
    ripple: 'XRP', xrp: 'XRP',
    cardano: 'ADA', ada: 'ADA',
    dogecoin: 'DOGE', doge: 'DOGE',
    avalanche: 'AVAX', avax: 'AVAX',
    chainlink: 'LINK',
    polkadot: 'DOT',
    litecoin: 'LTC', ltc: 'LTC',
    'bitcoin cash': 'BCH', bch: 'BCH',
    tron: 'TRX', trx: 'TRX',
    toncoin: 'TON',
    shiba: 'SHIB', shib: 'SHIB',
    pepe: 'PEPE', sui: 'SUI', aptos: 'APT',
    arbitrum: 'ARB',
    optimism: 'OP',
    cosmos: 'ATOM',
    filecoin: 'FIL',
    injective: 'INJ', inj: 'INJ', sei: 'SEI', celestia: 'TIA', tia: 'TIA',
    dogwifhat: 'WIF', wif: 'WIF', ondo: 'ONDO',
    fetch_ai: 'FET', aave: 'AAVE', uniswap: 'UNI',
    ethereumclassic: 'ETC', stellar: 'XLM', xlm: 'XLM',
    hedera: 'HBAR', hbar: 'HBAR', internetcomputer: 'ICP', icp: 'ICP',
    kaspa: 'KAS', stacks: 'STX', stx: 'STX',
    immutable: 'IMX', imx: 'IMX',
    axie: 'AXS', axs: 'AXS',
    algorand: 'ALGO',
    vechain: 'VET',
    chiliz: 'CHZ',
    zcash: 'ZEC',
    synthetix: 'SNX',
    pendle: 'PENDLE', jupiter: 'JUP',
    starknet: 'STRK', worldcoin: 'WLD',
    bonk: 'BONK', floki: 'FLOKI',
    eigen: 'EIGEN',
    hyperliquid: 'HYPE', bittensor: 'TAO',
};

const BASES = new Set([
    'BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'ADA', 'DOGE', 'AVAX', 'LINK', 'DOT',
    'LTC', 'BCH', 'TRX', 'TON', 'SHIB', 'PEPE', 'SUI', 'APT', 'ARB', 'OP',
    'NEAR', 'ATOM', 'FIL', 'INJ', 'SEI', 'TIA', 'WIF', 'ONDO', 'RENDER', 'FET',
    'AAVE', 'UNI', 'ETC', 'XLM', 'HBAR', 'ICP', 'KAS', 'STX', 'IMX', 'GRT',
    'SAND', 'MANA', 'AXS', 'GALA', 'THETA', 'ALGO', 'VET', 'CHZ', 'ENJ', 'BAT',
    'ZEC', 'DASH', 'COMP', 'CRV', 'MKR', 'SNX', 'LDO', 'ENS', 'DYDX', 'GMX',
    'PENDLE', 'JUP', 'PYTH', 'STRK', 'WLD', 'BONK', 'FLOKI', 'BOME', 'JTO',
    'ENA', 'EIGEN', 'VIRTUAL', 'TRUMP', 'HYPE', 'TAO',
]);

const INTERVALS = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w'];

function detectSymbols(text) {
    const lower = String(text || '').toLowerCase();
    const found = new Set();

    for (const [alias, base] of Object.entries(ALIASES)) {
        const re = new RegExp(`(^|[^a-z0-9])${alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`, 'i');
        if (re.test(lower)) found.add(base);
    }

    const explicit = String(text || '').match(/\$?[A-Z]{2,10}(?:\/?(?:USDT|USD))?/g) || [];
    for (const token of explicit) {
        const base = token.replace(/^\$/, '').replace(/\/(?:USDT|USD)$/, '').replace(/(?:USDT|USD)$/, '');
        if (BASES.has(base)) found.add(base);
    }
    return [...found].slice(0, 2);
}

function detectInterval(text) {
    const raw = String(text || '').toLowerCase();
    if (/\b(daily|day|1d)\b/.test(raw)) return '1d';
    if (/\b(weekly|week|1w)\b/.test(raw)) return '1w';
    if (/\b(hourly|1h)\b/.test(raw)) return '1h';
    const match = raw.match(/\b(1m|3m|5m|15m|30m|1h|2h|4h|6h|8h|12h|1d|3d|1w)\b/);
    return match ? match[1] : '4h';
}

async function fetchJson(url, timeoutMs = 4500) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.json();
    } finally {
        clearTimeout(timer);
    }
}

function calcRSI(values, period = 14) {
    if (!Array.isArray(values) || values.length < period + 1) return null;
    let gain = 0;
    let loss = 0;
    for (let i = 1; i <= period; i += 1) {
        const diff = values[i] - values[i - 1];
        if (diff > 0) gain += diff;
        else loss -= diff;
    }
    let avgGain = gain / period;
    let avgLoss = loss / period;
    for (let i = period + 1; i < values.length; i += 1) {
        const diff = values[i] - values[i - 1];
        avgGain = (avgGain * (period - 1) + Math.max(diff, 0)) / period;
        avgLoss = (avgLoss * (period - 1) + Math.max(-diff, 0)) / period;
    }
    return avgLoss === 0 ? (avgGain === 0 ? null : 100) : 100 - 100 / (1 + avgGain / avgLoss); // SCAN-14 flat = null, never 100
}

function calcEMA(values, period) {
    if (!Array.isArray(values) || values.length < period) return null;
    const k = 2 / (period + 1);
    let ema = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
    for (let i = period; i < values.length; i += 1) ema = values[i] * k + ema * (1 - k);
    return ema;
}

function calcMACD(values) {
    const fast = calcEMA(values, 12);
    const slow = calcEMA(values, 26);
    if (fast == null || slow == null) return null;
    const macd = fast - slow;
    const start = Math.max(0, values.length - 60);
    const series = [];
    for (let i = start; i < values.length; i += 1) {
        const f = calcEMA(values.slice(0, i + 1), 12);
        const s = calcEMA(values.slice(0, i + 1), 26);
        if (f != null && s != null) series.push(f - s);
    }
    const signal = calcEMA(series, 9);
    return { macd, signal, bullish: signal != null ? macd > signal : null };
}

function calcATR(klines, period = 14) {
    if (!Array.isArray(klines) || klines.length < period + 1) return null;
    const trs = [];
    for (let i = 1; i < klines.length; i += 1) {
        const high = +klines[i][2];
        const low = +klines[i][3];
        const prevClose = +klines[i - 1][4];
        trs.push(Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose)));
    }
    const recent = trs.slice(-period);
    return recent.reduce((a, b) => a + b, 0) / recent.length;
}

function fmtPrice(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    if (n >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
    if (n >= 1) return n.toFixed(4);
    return n.toFixed(6);
}

function fmtVolume(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    if (n >= 1e9) return `$${(n / 1e9).toFixed(1)}B`;
    if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
    return `$${n.toFixed(0)}`;
}

async function buildOneContext(symbol, interval) {
    const key = `${symbol}:${interval}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.text;

    const [ticker, klines] = await Promise.all([
        fetchJson(`${FAPI}/fapi/v1/ticker/24hr?symbol=${symbol}USDT`),
        fetchJson(`${FAPI}/fapi/v1/klines?symbol=${symbol}USDT&interval=${interval}&limit=120`),
    ]);
    if (!Array.isArray(klines) || klines.length < 30) return '';

    const closes = klines.map((c) => +c[4]);
    const rsi = calcRSI(closes);
    const ema20 = calcEMA(closes, 20);
    const ema50 = calcEMA(closes, 50);
    const ema200 = calcEMA(closes, 200);
    const macd = calcMACD(closes);
    const atr = calcATR(klines);
    const price = Number(ticker?.lastPrice ?? closes[closes.length - 1]);
    const change = Number(ticker?.priceChangePercent ?? 0);
    const high = Number(ticker?.highPrice ?? 0);
    const low = Number(ticker?.lowPrice ?? 0);
    const volume = Number(ticker?.quoteVolume ?? 0);
    const lastCloses = closes.slice(-5).map(fmtPrice).join(', ');

    const lines = [
        `${symbol}USDT · ${interval} · Binance USDT-M futures`,
        `Price ${fmtPrice(price)} | 24h ${change >= 0 ? '+' : ''}${change.toFixed(2)}% | 24h high ${fmtPrice(high)} | 24h low ${fmtPrice(low)} | 24h quote volume ${fmtVolume(volume)}`,
        `RSI(14) ${rsi != null ? rsi.toFixed(2) : '—'} | EMA20 ${ema20 != null ? fmtPrice(ema20) : '—'} | EMA50 ${ema50 != null ? fmtPrice(ema50) : '—'} | EMA200 ${ema200 != null ? fmtPrice(ema200) : '—'}`,
        `MACD ${macd ? `${macd.macd.toFixed(4)} / signal ${macd.signal != null ? macd.signal.toFixed(4) : '—'}${macd.bullish == null ? '' : ` (${macd.bullish ? 'bullish' : 'bearish'})`}` : '—'} | ATR(14) ${atr != null ? fmtPrice(atr) : '—'}`,
        `Last 5 closes: ${lastCloses}`,
    ];
    const text = lines.join('\n');
    cache.set(key, { at: Date.now(), text });
    if (cache.size > 80) {
        const cutoff = Date.now() - CACHE_MS * 4;
        for (const [k, v] of cache) if (v.at < cutoff) cache.delete(k);
    }
    return text;
}

// ── Forex market context (OANDA) ────────────────────────────────────────
const FX_BASES = new Set(['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'NZD', 'CAD', 'CHF', 'XAU', 'XAG', 'XPT', 'XPD']);
const FX_QUOTES = new Set(['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'NZD', 'CAD', 'CHF']);
const FX_ALIASES = { gold: 'XAU_USD', xauusd: 'XAU_USD', silver: 'XAG_USD', xagusd: 'XAG_USD' };

function detectForexSymbols(text) {
    const raw = String(text || '').toUpperCase();
    const found = new Set();
    for (const [alias, sym] of Object.entries(FX_ALIASES)) {
        if (new RegExp(`(^|[^A-Z0-9])${alias}([^A-Z0-9]|$)`, 'i').test(String(text || ''))) found.add(sym);
    }
    const re = /\b([A-Z]{3})[\/_-]?([A-Z]{3})\b/g;
    let m;
    while ((m = re.exec(raw))) {
        const [, b, q] = m;
        if (FX_BASES.has(b) && FX_QUOTES.has(q) && b !== q) found.add(`${b}_${q}`);
        if (found.size >= 2) break;
    }
    return [...found].slice(0, 2);
}

function oandaTfFor(interval) {
    const map = {
        '1m': '1m', '3m': '5m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1h',
        '2h': '2h', '4h': '4h', '6h': '4h', '8h': '4h', '12h': '4h', '1d': '1d', '3d': '1d', '1w': '1w',
    };
    return map[String(interval || '').toLowerCase()] || '4h';
}

async function buildOneForexContext(store, symbol, interval) {
    const key = `fx:${symbol}:${interval}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.text;
    const forexData = require('./forexData');
    const instruments = require('./instruments');
    const inst = await instruments.getInstrument(symbol);
    const tf = oandaTfFor(interval);
    const [ticker, candles] = await Promise.all([
        forexData.getTicker(symbol),
        forexData.getCandles(symbol, tf, { limit: 120 }),
    ]);
    // Drop the live bar; indicators use closed candles only.
    const closed = (Array.isArray(candles) ? candles : []).slice(0, -1);
    if (closed.length < 30) return '';
    const closes = closed.map((c) => c.close);
    const rsi = calcRSI(closes);
    const ema20 = calcEMA(closes, 20);
    const ema50 = calcEMA(closes, 50);
    const ema200 = calcEMA(closes, 200);
    const macd = calcMACD(closes);
    const atr = calcATR(closed.map((c) => [c.time, c.open, c.high, c.low, c.close]), 14);
    const price = Number(ticker.price) || closes[closes.length - 1];
    // 24h change from the closed candle nearest 24 hours ago.
    const dayAgoMs = Date.now() - 86400000;
    let ref = closed[0]?.close;
    for (const c of closed) if (c.time <= dayAgoMs) ref = c.close;
    const change = ref > 0 ? ((price - ref) / ref) * 100 : null;
    const spreadPips = Number.isFinite(Number(ticker.spreadPips)) ? Number(ticker.spreadPips)
        : (inst?.pipSize > 0 ? (ticker.ask - ticker.bid) / inst.pipSize : null);
    const marketOpen = instruments.isMarketOpen(inst, new Date());
    const display = inst?.displaySymbol || symbol.replace('_', '/');
    const lastCloses = closes.slice(-5).map(fmtPrice).join(', ');
    const lines = [
        `${symbol} (${display}) · ${tf} · free forex feed (${forexData.sourceLabel(symbol)}) · market ${marketOpen ? 'OPEN' : 'CLOSED'}`,
        `Mid ${fmtPrice(price)} | Bid ${fmtPrice(ticker.bid)} | Ask ${fmtPrice(ticker.ask)} | Spread ${spreadPips != null ? spreadPips.toFixed(2) : '—'} pips${change != null ? ` | 24h ${change >= 0 ? '+' : ''}${change.toFixed(2)}%` : ''}${ticker.spreadEstimated ? ' (indicative)' : ''}`,
        `RSI(14) ${rsi != null ? rsi.toFixed(2) : '—'} | EMA20 ${ema20 != null ? fmtPrice(ema20) : '—'} | EMA50 ${ema50 != null ? fmtPrice(ema50) : '—'} | EMA200 ${ema200 != null ? fmtPrice(ema200) : '—'}`,
        `MACD ${macd ? `${macd.macd.toFixed(4)} / signal ${macd.signal != null ? macd.signal.toFixed(4) : '—'}${macd.bullish == null ? '' : ` (${macd.bullish ? 'bullish' : 'bearish'})`}` : '—'} | ATR(14) ${atr != null ? fmtPrice(atr) : '—'}`,
        `Last 5 closes: ${lastCloses}`,
    ];
    const text = lines.join('\n');
    cache.set(key, { at: Date.now(), text });
    return text;
}

async function buildForexMarketContext(messages, oandaStore) {
    const lastUser = [...(messages || [])].reverse().find((m) => m?.role === 'user');
    const text = String(lastUser?.content || '');
    if (!text.trim()) return '';
    const symbols = detectForexSymbols(text);
    if (!symbols.length) return '';
    const interval = detectInterval(text);
    const blocks = await Promise.all(symbols.map((symbol) => buildOneForexContext(null, symbol, interval).catch(() => '')));
    const body = blocks.filter(Boolean).join('\n\n');
    if (!body) return 'LIVE MARKET CONTEXT: the forex data feed returned no usable data for the requested pair right now. Do not invent live prices.';
    return [
        `LIVE MARKET CONTEXT (fetched ${new Date().toISOString()}):`,
        body,
        'Use these exact figures for price and chart questions. Do not invent live prices. If a symbol is not listed here, say you do not have live data for it and suggest opening the Scanner or Terminal.',
    ].join('\n');
}

/**
 * Build a live market-context block for the last user message.
 * opts.assetClass === 'forex' uses OANDA via the provided oandaStore;
 * otherwise uses the existing Binance crypto context unchanged.
 */
async function buildMarketContext(messages, opts = {}) {
    if (opts.assetClass === 'forex') return buildForexMarketContext(messages, opts.oandaStore);
    const lastUser = [...(messages || [])].reverse().find((m) => m?.role === 'user');
    const text = String(lastUser?.content || '');
    if (!text.trim()) return '';

    const symbols = detectSymbols(text);
    if (!symbols.length) return '';
    const interval = detectInterval(text);

    const blocks = await Promise.all(
        symbols.map((symbol) => buildOneContext(symbol, interval).catch(() => '')),
    );
    const body = blocks.filter(Boolean).join('\n\n');
    if (!body) return '';

    return [
        `LIVE MARKET CONTEXT (fetched ${new Date().toISOString()}):`,
        body,
        'Use these exact figures for price and chart questions. Do not invent live prices. If a symbol is not listed here, say you do not have live data for it and suggest opening the Scanner or Terminal.',
    ].join('\n');
}

module.exports = { buildMarketContext, detectSymbols, detectInterval, detectForexSymbols, _internal: { calcRSI, calcEMA, calcMACD } };
