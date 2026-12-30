'use strict';

// Chart context for auto-journaled trades (source: 'terminal').
//
// The journal saves a PNG screenshot from the browser when it can (the live
// Scanr chart canvas, or a candle snapshot drawn on a canvas). When the browser
// cannot take that picture at the right moment — the user was on the
// TradingView chart, or the trade closed by SL/TP while the terminal was
// closed — we keep the raw candles around the entry / exit here instead. The
// journal page draws those candles into PNG screenshots automatically, so
// every auto-journaled trade ends up with an entry chart and, once closed, an
// exit chart.

const forexData = require('./forexData');
const instruments = require('./instruments');

const TIMEFRAMES = {
    '1m':  { minutes: 1,    bybit: '1' },
    '5m':  { minutes: 5,    bybit: '5' },
    '15m': { minutes: 15,   bybit: '15' },
    '1h':  { minutes: 60,   bybit: '60' },
    '4h':  { minutes: 240,  bybit: '240' },
    '1d':  { minutes: 1440, bybit: 'D' },
};

function normalizeTimeframe(value) {
    const raw = String(value || '').trim().toLowerCase();
    if (TIMEFRAMES[raw]) return raw;
    if (raw === '60m') return '1h';
    if (raw === 'd') return '1d';
    return '5m';
}

function round(n, digits = 8) {
    const num = Number(n);
    if (!Number.isFinite(num)) return 0;
    const f = 10 ** digits;
    return Math.round(num * f) / f;
}

async function getJson(url, timeoutMs = 9000) {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
}

// Public candles, oldest-first, compact rows: [timeSec, open, high, low, close, volume].
// `endTime` (ms) walks back from a historical moment; omitted means "latest".
async function fetchKlines({ exchange, venue, market = 'futures', symbol, timeframe, limit = 180, endTime = null, oandaStore = null }) {
    const sym = String(symbol || '').toUpperCase().replace(/[^A-Z0-9_]/g, '');
    if (!sym) return [];
    const tf = normalizeTimeframe(timeframe);
    const spec = TIMEFRAMES[tf];
    const demo = venue === 'demo';
    if (exchange === 'oanda') {
        const symbolFx = instruments.normalizeForexSymbol(sym);
        if (!symbolFx) return [];
        const fxTf = ['1m', '5m', '15m', '1h', '4h', '1d'].includes(tf) ? tf : '5m';
        const endMs = endTime || Date.now();
        const fromMs = endMs - limit * spec.minutes * 60000;
        const rows = await forexData.getCandlesRange(symbolFx, tf, fromMs, endMs, { maxBars: limit });
        return rows.slice(-limit).map((c) => [
            Math.floor(c.time / 1000), round(c.open), round(c.high), round(c.low), round(c.close), round(c.volume, 4),
        ]).filter((c) => c[0] > 0 && c[4] > 0);
    }

    if (exchange === 'binance') {
        const spot = market === 'spot';
        const base = spot ? 'https://api.binance.com' : 'https://fapi.binance.com';
        const params = new URLSearchParams({ symbol: sym.replace(/_/g, ''), interval: tf, limit: String(limit) });
        if (endTime) {
            const end = Math.floor(endTime);
            params.set('endTime', String(end));
            params.set('startTime', String(end - limit * spec.minutes * 60000));
        }
        const rows = await getJson(`${base}${spot ? '/api/v3/klines' : '/fapi/v1/klines'}?${params}`);
        if (!Array.isArray(rows)) return [];
        return rows.map((r) => [
            Math.floor(Number(r[0]) / 1000),
            round(r[1]), round(r[2]), round(r[3]), round(r[4]), round(r[5], 4),
        ]).filter((c) => c[0] > 0 && c[4] > 0);
    }

    if (exchange === 'bybit') {
        const base = demo ? 'https://api-demo.bybit.com' : 'https://api.bybit.com';
        const params = new URLSearchParams({
            category: market === 'spot' ? 'spot' : 'linear',
            symbol: sym.replace(/_/g, ''),
            interval: spec.bybit,
            limit: String(limit),
        });
        if (endTime) params.set('end', String(Math.floor(endTime)));
        const data = await getJson(`${base}/v5/market/kline?${params}`);
        const rows = data?.result?.list || [];
        return rows
            .map((r) => [
                Math.floor(Number(r[0]) / 1000),
                round(r[1]), round(r[2]), round(r[3]), round(r[4]), round(r[5], 4),
            ])
            .filter((c) => c[0] > 0 && c[4] > 0)
            .sort((a, b) => a[0] - b[0]);
    }

    return [];
}

function chartField(kind) {
    return kind === 'exit' ? 'exitChart' : 'entryChart';
}

// Builds and stores the candle context on the trade doc. Returns the chart
// object, or null when the trade has no exchange context or the exchange
// returned no candles.
async function ensureChart(doc, kind = 'entry') {
    if (!doc) return null;
    const field = chartField(kind);
    const existing = doc[field];
    if (existing && Array.isArray(existing.candles) && existing.candles.length) {
        // Snapshot invalidation (JRNL-23): if the trade was corrected after the
        // snapshot was captured, rebuild instead of serving stale values.
        const stale = Math.abs((Number(existing.entryPrice) || 0) - (Number(doc.entryPrice) || 0)) > 1e-9
            || (kind === 'exit' && (Math.abs((Number(existing.exitPrice) || 0) - (Number(doc.exitPrice) || 0)) > 1e-9
                || Math.abs((Number(existing.pnl) || 0) - (Number(doc.pnl) || 0)) > 1e-9
                || String(existing.reason || '') !== String(doc.closeReason || '')));
        if (!stale) return existing;
    }

    const exchange = doc.exchange;
    if (!exchange) return null;

    const timeframe = normalizeTimeframe(doc.timeframe);
    const spec = TIMEFRAMES[timeframe];
    const now = Date.now();

    let anchor;
    if (kind === 'exit') {
        if (doc.status !== 'closed' && doc.status !== 'cancelled') return null;
        anchor = doc.closedAt ? new Date(doc.closedAt).getTime() : now;
    } else {
        if (doc.status === 'pending') return null; // not filled yet — no entry chart
        // A limit order's entry is the fill, not the moment it was placed.
        anchor = new Date(doc.filledAt || doc.openedAt || now).getTime();
    }
    // End the window just after the marking candle so it is included. If that
    // moment is still in the future, the latest candles are what we want.
    const windowEnd = anchor + spec.minutes * 60000 + 15000;
    const endTime = windowEnd < now ? windowEnd : null;

    let candles = [];
    try {
        candles = await fetchKlines({
            exchange,
            venue: doc.venue || 'live',
            market: doc.market || 'futures',
            symbol: doc.symbol,
            timeframe,
            limit: 180,
            endTime,
            userId: doc.userId,
            oandaStore: exchange === 'oanda' ? await require('./utils/oandaStore').getOandaStore(doc.userId) : null,
        });
    } catch (_) {
        return null;
    }
    if (!candles.length) return null;

    const chart = {
        kind,
        symbol: doc.symbol,
        side: doc.side,
        exchange,
        venue: doc.venue || '',
        market: doc.market || 'futures',
        timeframe,
        candles,
        entryPrice: Number(doc.entryPrice) || 0,
        exitPrice: kind === 'exit' ? (Number(doc.exitPrice) || 0) : 0,
        stopLoss: Number(doc.stopLoss) || 0,
        takeProfit: Number(doc.takeProfit) || 0,
        pnl: kind === 'exit' ? (Number(doc.pnl) || 0) : null,
        fees: kind === 'exit' ? (Number(doc.fees) || 0) : null,
        reason: kind === 'exit' ? (doc.closeReason || '') : '',
        entryTime: doc.openedAt || null,
        exitTime: kind === 'exit' ? (doc.closedAt || null) : null,
        capturedAt: new Date().toISOString(),
    };

    doc[field] = chart;
    try { await doc.save(); } catch (_) { /* chart can be rebuilt next time */ }
    return chart;
}

module.exports = {
    TIMEFRAMES,
    normalizeTimeframe,
    fetchKlines,
    ensureChart,
    chartField,
};
