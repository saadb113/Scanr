'use strict';

// Keeps auto-journaled terminal trades in sync with the exchange.
//
// A trade journaled from the terminal starts as `open` with the order id the
// exchange gave back. This module watches those open entries: while the
// position is live it refreshes entry / size / leverage / SL / TP from the
// exchange, and once the position is gone (SL, TP, liquidation or a manual
// close) it closes the journal entry with the exchange's real fills — average
// exit price, close time, realised P&L and fees — plus the close reason and a
// candle snapshot around the exit. The journal page turns that snapshot into
// the exit screenshot.

const crypto = require('crypto');
const { isBinanceErrorPayload } = require('./utils/binanceResult');
const { JournalTrade, BinanceStore, BybitStore, DemoPosition, DemoOrder, DemoTrade } = require('./models');
const credentials = require('./utils/credentials');
const binanceApi = require('./binance');
const oanda = require('./oanda');
const { getOandaStore } = require('./utils/oandaStore');
const charts = require('./journal_charts');

const running = new Set();
let syncingAll = false;
const SYNC_CONCURRENCY = Math.max(1, Math.min(16, Number(process.env.JOURNAL_SYNC_CONCURRENCY) || 4));
const SYMBOL_RE = /^[A-Z0-9_]{2,24}$/;

function round(n, digits = 8) {
    const num = Number(n);
    if (!Number.isFinite(num)) return 0;
    const f = 10 ** digits;
    return Math.round(num * f) / f;
}

function normalizeSide(side) {
    return String(side || '').toLowerCase().includes('short') || String(side || '').toLowerCase() === 'sell' ? 'SHORT' : 'LONG';
}

// ── Credentials (same stores / signing the terminal already uses) ──────────

async function binanceCredsFor(userId) {
    const doc = await BinanceStore.findOne({ userId });
    if (!doc?.connected || !doc.apiKey || !doc.apiSecret) return null;
    try {
        const apiKey = credentials.decrypt(doc.apiKey, credentials.aadFor(userId, 'binance', 'apiKey'));
        const apiSecret = credentials.decrypt(doc.apiSecret, credentials.aadFor(userId, 'binance', 'apiSecret'));
        if (!apiKey || !apiSecret) return null;
        return { apiKey, apiSecret, testnet: false };
    } catch (_) {
        return null;
    }
}

async function bybitCredsFor(userId) {
    const doc = credentials.decryptBybitStoreDoc(await BybitStore.findOne({ userId }).lean());
    if (!doc) return null;
    const env = doc.activeEnv || 'mainnet';
    const creds = doc[env];
    if (!creds?.apiKey || !creds?.apiSecret) return null;
    return { apiKey: creds.apiKey, apiSecret: creds.apiSecret, env };
}

function bnRequest(store, method, path, params = {}, market = 'futures') {
    return binanceApi.signedRequest({
        apiKey: store.apiKey,
        apiSecret: store.apiSecret,
        testnet: false,
        market,
        method,
        path,
        params,
    }).then((result) => {
        if (!result.ok || isBinanceErrorPayload(result.data)) {
            throw new Error(binanceApi.binanceErrorMessage(result.data, result.status));
        }
        return result.data;
    });
}

function hmacSHA256(secret, message) {
    return crypto.createHmac('sha256', secret).update(message).digest('hex');
}

async function bybitRequest(creds, method, path, params = {}, body = null) {
    const base = creds.env === 'testnet' ? 'https://api-demo.bybit.com' : 'https://api.bybit.com';
    const ts = Date.now().toString();
    const recv = '20000';
    let signStr;
    let url;
    if (method === 'GET') {
        const qs = new URLSearchParams(params).toString();
        signStr = ts + creds.apiKey + recv + qs;
        url = base + path + (qs ? `?${qs}` : '');
    } else {
        const bodyStr = JSON.stringify(body || params);
        signStr = ts + creds.apiKey + recv + bodyStr;
        url = base + path;
    }
    const headers = {
        'X-BAPI-API-KEY': creds.apiKey,
        'X-BAPI-SIGN': hmacSHA256(creds.apiSecret, signStr),
        'X-BAPI-TIMESTAMP': ts,
        'X-BAPI-RECV-WINDOW': recv,
        'Content-Type': 'application/json',
    };
    const opts = { method, headers, signal: AbortSignal.timeout(12000) };
    if (method !== 'GET') opts.body = JSON.stringify(body || params);
    const resp = await fetch(url, opts);
    if (!resp.ok) throw new Error(`Bybit HTTP ${resp.status}`);
    return resp.json();
}

// Entries journaled by an older frontend build (or any entry that lost its
// exchange context) have no `exchange`/`venue`, so the sync used to skip them.
// Work out which connected account the order belongs to: its id must exist in
// that exchange's order history (or fills) for the symbol.
const inferMisses = new Map();

async function inferExchangeContext(trade) {
    if (trade.exchange) return trade.exchange;
    const orderId = String(trade.orderId || '');
    if (!orderId) return '';
    const missKey = `${trade._id}:${orderId}`;
    const miss = inferMisses.get(missKey);
    if (miss && Date.now() - miss < 2 * 60 * 1000) return '';

    const bn = await binanceCredsFor(trade.userId);
    if (bn) {
        let hit = false;
        try {
            const order = await bnRequest(bn, 'GET', '/fapi/v1/order', { symbol: trade.symbol, orderId });
            hit = Boolean(order && String(order.orderId) === orderId);
        } catch (_) { hit = false; }
        if (!hit) {
            try {
                const fills = await bnRequest(bn, 'GET', '/fapi/v1/userTrades', { symbol: trade.symbol, orderId, limit: 10 });
                hit = Array.isArray(fills) && fills.some((f) => String(f.orderId) === orderId);
            } catch (_) { hit = false; }
        }
        if (hit) {
            const venue = bn.testnet !== false ? 'demo' : 'live';
            trade.exchange = 'binance';
            trade.venue = venue;
            await JournalTrade.updateOne({ _id: trade._id }, { $set: { exchange: 'binance', venue } });
            inferMisses.delete(missKey);
            return 'binance';
        }
    }

    const by = await bybitCredsFor(trade.userId);
    if (by) {
        try {
            const res = await bybitRequest(by, 'GET', '/v5/order/history', { category: 'linear', symbol: trade.symbol, orderId });
            const hit = (res?.result?.list || []).find((o) => String(o.orderId) === orderId);
            if (hit) {
                const venue = by.env === 'testnet' ? 'demo' : 'live';
                trade.exchange = 'bybit';
                trade.venue = venue;
                await JournalTrade.updateOne({ _id: trade._id }, { $set: { exchange: 'bybit', venue } });
                inferMisses.delete(missKey);
                return 'bybit';
            }
        } catch (_) { /* fall through */ }
    }

    inferMisses.set(missKey, Date.now());
    return '';
}

// ── Close reason ───────────────────────────────────────────────────────────

function classifyClose({ rawType, side, exitPrice, stopLoss, takeProfit }) {
    const t = String(rawType || '').toUpperCase().replace(/[^A-Z]/g, '');
    if (t.includes('LIQUIDATION') || t.includes('ADL')) return 'liquidation';
    if (t.includes('TAKEPROFIT')) return 'TP';
    if (t.includes('STOPLOSS') || t.includes('STOPMARKET') || t.includes('STOPLIMIT') || t.includes('STOP')) return 'SL';
    // No usable order type (triggered algo orders sometimes only appear as
    // fills): fall back to how close the exit landed to the recorded SL / TP.
    const tol = 0.0012;
    const sl = Number(stopLoss) || 0;
    const tp = Number(takeProfit) || 0;
    const px = Number(exitPrice) || 0;
    if (px > 0) {
        if (side === 'LONG') {
            if (tp > 0 && px >= tp * (1 - tol)) return 'TP';
            if (sl > 0 && px <= sl * (1 + tol)) return 'SL';
        } else {
            if (tp > 0 && px <= tp * (1 + tol)) return 'TP';
            if (sl > 0 && px >= sl * (1 - tol)) return 'SL';
        }
    }
    return 'manual';
}

// ── Binance USDⓈ-M futures ─────────────────────────────────────────────────

function mapBinancePositions(risk, algos) {
    return (Array.isArray(risk) ? risk : [])
        .filter((p) => Number(p.positionAmt) !== 0)
        .map((p) => {
            const amount = Number(p.positionAmt) || 0;
            const related = (algos || []).filter((a) => a.symbol === p.symbol);
            const sl = related.find((a) => String(a.type || a.orderType || '').includes('STOP'));
            const tp = related.find((a) => String(a.type || a.orderType || '').includes('TAKE_PROFIT'));
            return {
                symbol: p.symbol,
                side: amount > 0 ? 'Buy' : 'Sell',
                size: Math.abs(amount),
                avgPrice: Number(p.entryPrice) || 0,
                leverage: Number(p.leverage) || 1,
                stopLoss: Number(sl?.triggerPrice || sl?.stopPrice) || 0,
                takeProfit: Number(tp?.triggerPrice || tp?.stopPrice) || 0,
            };
        });
}

// When a limit entry fills: the exchange's first fill time and average fill
// price, so the journal records the real moment of entry (not the moment our
// 15-second sync noticed the position).
async function binanceEntryFillInfo(store, sym, orderId) {
    let fills = [];
    try {
        const raw = await bnRequest(store, 'GET', '/fapi/v1/userTrades', { symbol: sym, orderId, limit: 100 });
        fills = Array.isArray(raw) ? raw : [];
    } catch (_) { fills = []; }
    const times = fills.map((f) => Number(f.time) || 0).filter(Boolean);
    let filledAt = times.length ? new Date(Math.min(...times)) : null;
    if (!filledAt) {
        try {
            const order = await bnRequest(store, 'GET', '/fapi/v1/order', { symbol: sym, orderId });
            const t = Number(order.updateTime) || Number(order.time) || 0;
            if (t > 0) filledAt = new Date(t);
        } catch (_) { /* fall through */ }
    }
    const qty = fills.reduce((s, f) => s + (Number(f.qty) || 0), 0);
    const quote = fills.reduce((s, f) => s + (Number(f.quoteQty) || 0), 0);
    return { filledAt: filledAt || new Date(), avgPrice: qty > 0 && quote > 0 ? quote / qty : 0 };
}

async function syncBinanceTrade(trade, ctx) {
    if (trade.market === 'spot') return false; // spot trades have their own sync below
    const store = ctx.store;
    const sym = trade.symbol;
    const side = normalizeSide(trade.side);

    // A resting limit order: ask the exchange about the order itself first.
    // Checking open positions first would make a new limit order look filled
    // whenever an older same-side position is already open.
    if (trade.status === 'pending' && trade.orderId) {
        let entryOrder = null;
        try {
            entryOrder = await bnRequest(store, 'GET', '/fapi/v1/order', { symbol: sym, orderId: trade.orderId });
        } catch (_) { entryOrder = null; }
        if (entryOrder) {
            const status = String(entryOrder.status || '').toUpperCase();
            const executed = Number(entryOrder.executedQty) || 0;
            if (!(executed > 0) && ['NEW', 'PENDING_NEW', 'PARTIALLY_FILLED'].includes(status)) return false;
            if (!(executed > 0) && ['CANCELED', 'EXPIRED', 'REJECTED', 'EXPIRED_IN_MATCH'].includes(status)) {
                const res = await JournalTrade.updateOne(
                    { _id: trade._id, status: { $in: ['open', 'pending'] } },
                    { $set: { status: 'cancelled', closeReason: 'canceled', closedAt: new Date(Number(entryOrder.updateTime) || Date.now()) } },
                );
                return res.modifiedCount > 0;
            }
        }
    }

    const live = (ctx.positions || []).find((p) => p.symbol === sym && p.side === (side === 'LONG' ? 'Buy' : 'Sell'));

    if (live) {
        const patch = {};
        const wasPending = trade.status === 'pending';
        // A limit order that has just filled becomes a real open trade. Its
        // entry chart belongs to the fill, so drop any earlier one and record
        // the exchange's actual fill time as the trade's entry time.
        if (wasPending || !trade.filledAt) {
            const info = wasPending && trade.orderId ? await binanceEntryFillInfo(store, sym, trade.orderId) : null;
            const filledAt = trade.filledAt || (info && info.filledAt.getTime() <= Date.now() + 60000 ? info.filledAt : new Date());
            patch.status = 'open';
            patch.filledAt = filledAt;
            if (wasPending) patch.openedAt = filledAt;
            patch.entryChart = null;
            if (info && info.avgPrice > 0) patch.entryPrice = round(info.avgPrice);
        }
        if (live.avgPrice > 0 && Math.abs(live.avgPrice - (Number(trade.entryPrice) || 0)) > 1e-9) patch.entryPrice = round(live.avgPrice);
        if (live.size > 0 && Math.abs(live.size - (Number(trade.quantity) || 0)) > 1e-12) patch.quantity = live.size;
        if (live.leverage > 0 && live.leverage !== (Number(trade.leverage) || 1)) patch.leverage = live.leverage;
        if (ctx.algosOk) {
            if (Math.abs((live.stopLoss || 0) - (Number(trade.stopLoss) || 0)) > 1e-9) patch.stopLoss = live.stopLoss || 0;
            if (Math.abs((live.takeProfit || 0) - (Number(trade.takeProfit) || 0)) > 1e-9) patch.takeProfit = live.takeProfit || 0;
        }
        if (Object.keys(patch).length) {
            if (wasPending || !trade.filledAt) {
                const doc = await JournalTrade.findOneAndUpdate(
                    { _id: trade._id, status: { $in: ['open', 'pending'] } },
                    { $set: patch },
                    { new: true },
                );
                // Entry chart for the fill — the journal page turns it into the
                // entry screenshot without waiting for a terminal to be open.
                if (doc && (wasPending || !trade.entryChart)) {
                    try { await charts.ensureChart(doc, 'entry'); } catch (_) {}
                }
            } else {
                await JournalTrade.updateOne({ _id: trade._id, status: { $in: ['open', 'pending'] } }, { $set: patch });
            }
        }
        return false;
    }

    if (!trade.orderId) return false;

    // No live position. First make sure the entry order itself wasn't just a
    // resting limit order that hasn't filled yet (or was cancelled).
    let entryOrder = null;
    try {
        entryOrder = await bnRequest(store, 'GET', '/fapi/v1/order', { symbol: sym, orderId: trade.orderId });
    } catch (_) {
        entryOrder = null;
    }

    if (entryOrder) {
        const status = String(entryOrder.status || '').toUpperCase();
        const executed = Number(entryOrder.executedQty) || 0;
        if (status === 'NEW' || status === 'PARTIALLY_FILLED' || status === 'PENDING_NEW') {
            const patch = {};
            if (trade.orderType === 'Limit' && !trade.filledAt && trade.status === 'open') {
                patch.status = 'pending';
            }
            if (executed > 0 && Number(entryOrder.avgPrice) > 0) {
                patch.entryPrice = round(entryOrder.avgPrice);
                patch.quantity = executed;
            }
            if (Object.keys(patch).length) await JournalTrade.updateOne({ _id: trade._id, status: { $in: ['open', 'pending'] } }, { $set: patch });
            return false;
        }
        if (!(executed > 0) && ['CANCELED', 'EXPIRED', 'REJECTED', 'EXPIRED_IN_MATCH'].includes(status)) {
            const res = await JournalTrade.updateOne(
                { _id: trade._id, status: { $in: ['open', 'pending'] } },
                { $set: { status: 'cancelled', closeReason: 'canceled', closedAt: new Date(Number(entryOrder.updateTime) || Date.now()) } },
            );
            return res.modifiedCount > 0;
        }
    }

    // Entry filled (or partially filled). Pull the exchange fills.
    let entryFills = [];
    try {
        const raw = await bnRequest(store, 'GET', '/fapi/v1/userTrades', { symbol: sym, orderId: trade.orderId, limit: 100 });
        entryFills = Array.isArray(raw) ? raw : [];
    } catch (_) { entryFills = []; }

    const executedQty = entryOrder ? Number(entryOrder.executedQty) || 0 : 0;
    if (!entryFills.length && !(executedQty > 0)) {
        // Order details may have rolled out of the exchange's short history;
        // look for the entry's own fills in the recent trade window instead.
        const since = new Date(trade.openedAt).getTime() - 5 * 60000;
        try {
            const raw = await bnRequest(store, 'GET', '/fapi/v1/userTrades', { symbol: sym, startTime: Math.max(0, since), limit: 1000 });
            entryFills = (Array.isArray(raw) ? raw : []).filter((f) => String(f.orderId) === String(trade.orderId));
        } catch (_) { /* leave empty */ }
        if (!entryFills.length) return false; // nothing confirms a fill yet
    }

    const entryQty = entryFills.length
        ? entryFills.reduce((s, f) => s + (Number(f.qty) || 0), 0)
        : executedQty;
    if (!(entryQty > 0)) return false;
    const entryQuote = entryFills.reduce((s, f) => s + (Number(f.quoteQty) || 0), 0);
    const entryAvg = entryQuote > 0 ? entryQuote / entryQty : (Number(entryOrder?.avgPrice) || Number(trade.entryPrice) || 0);
    const entryFee = entryFills.reduce((s, f) => s + Math.abs(Number(f.commission) || 0), 0);
    const firstEntryTime = entryFills.length
        ? Math.min(...entryFills.map((f) => Number(f.time) || Infinity))
        : (Number(entryOrder?.time) || new Date(trade.openedAt).getTime());
    const entryOrderId = String(trade.orderId);
    const closeSide = side === 'LONG' ? 'SELL' : 'BUY';

    // Closing fills: opposite side, after the entry, from any other order.
    let allFills = [];
    try {
        const raw = await bnRequest(store, 'GET', '/fapi/v1/userTrades', { symbol: sym, startTime: Math.max(0, firstEntryTime - 60000), limit: 1000 });
        allFills = Array.isArray(raw) ? raw : [];
    } catch (_) { allFills = []; }

    const closingFills = allFills
        .filter((f) => String(f.side).toUpperCase() === closeSide
            && String(f.orderId) !== entryOrderId
            && Number(f.time) >= firstEntryTime - 5000
            && Number(f.qty) > 0)
        .sort((a, b) => Number(a.time) - Number(b.time));

    let remaining = entryQty;
    let exitQty = 0;
    let exitQuote = 0;
    let realized = 0;
    let exitFee = 0;
    let lastFillTime = 0;
    let closeOrderId = '';
    for (const f of closingFills) {
        if (remaining <= 1e-12) break;
        const fillQty = Number(f.qty) || 0;
        if (!(fillQty > 0)) continue;
        const take = Math.min(fillQty, remaining);
        const ratio = take / fillQty;
        exitQty += take;
        exitQuote += (Number(f.price) || 0) * take;
        realized += (Number(f.realizedPnl) || 0) * ratio;
        exitFee += Math.abs(Number(f.commission) || 0) * ratio;
        remaining -= take;
        lastFillTime = Math.max(lastFillTime, Number(f.time) || 0);
        closeOrderId = String(f.orderId);
    }

    let exitPrice = exitQty > 0 ? exitQuote / exitQty : 0;

    if (!(exitQty > 0)) {
        // No closing fills visible (some demo/triggered closes only show in
        // income). Only close when income confirms realised P&L after entry.
        let income = [];
        try {
            const raw = await bnRequest(store, 'GET', '/fapi/v1/income', { symbol: sym, incomeType: 'REALIZED_PNL', startTime: Math.max(0, firstEntryTime), limit: 200 });
            income = Array.isArray(raw) ? raw : [];
        } catch (_) { income = []; }
        if (!income.length) return false; // cannot confirm the close — leave it for the next pass
        realized = income.reduce((s, r) => s + (Number(r.income) || 0), 0);
        lastFillTime = Math.max(...income.map((r) => Number(r.time) || 0));
        let commRows = [];
        try {
            const raw = await bnRequest(store, 'GET', '/fapi/v1/income', { symbol: sym, incomeType: 'COMMISSION', startTime: Math.max(0, firstEntryTime - 1000), limit: 200 });
            commRows = Array.isArray(raw) ? raw : [];
        } catch (_) { commRows = []; }
        const totalCommission = commRows.reduce((s, r) => s + Math.abs(Number(r.income) || 0), 0);
        exitFee = Math.max(0, totalCommission - entryFee);
        // Reconstruct the average exit from the realised P&L: pnl = (exit-entry)*qty*dir
        exitPrice = entryAvg + realized / (entryQty * (side === 'LONG' ? 1 : -1));
    }

    // What kind of order closed it? Prefer the exchange's own order type.
    let rawType = '';
    if (closeOrderId) {
        try {
            const order = await bnRequest(store, 'GET', '/fapi/v1/order', { symbol: sym, orderId: closeOrderId });
            rawType = `${order.type || ''} ${order.origType || ''}`;
        } catch (_) { /* try the history window below */ }
        if (!rawType.trim()) {
            try {
                const hist = await bnRequest(store, 'GET', '/fapi/v1/allOrders', { symbol: sym, startTime: Math.max(0, firstEntryTime - 1000), limit: 100 });
                const hit = (Array.isArray(hist) ? hist : []).find((o) => String(o.orderId) === closeOrderId);
                if (hit) rawType = `${hit.type || ''} ${hit.origType || ''}`;
            } catch (_) { /* price heuristic below still applies */ }
        }
    }

    const stopLoss = Number(trade.stopLoss) || 0;
    const takeProfit = Number(trade.takeProfit) || 0;
    const closeReason = classifyClose({ rawType, side, exitPrice, stopLoss, takeProfit });

    const fees = entryFee + exitFee;
    const pnl = realized - fees; // net of commissions, matching the journal's Net P&L
    const patch = {
        status: 'closed',
        entryPrice: round(entryAvg),
        quantity: entryQty,
        exitPrice: round(exitPrice),
        pnl: round(pnl),
        fees: round(fees),
        closedAt: new Date(lastFillTime || Date.now()),
        closeOrderId,
        closeReason,
        syncedAt: new Date(),
    };

    const doc = await JournalTrade.findOneAndUpdate(
        { _id: trade._id, status: { $in: ['open', 'pending'] } },
        { $set: patch },
        { new: true },
    );
    if (!doc) return false; // another pass already closed it

    // Chart context for the journal page: candles around the exit, and around
    // the entry when the entry screenshot is missing (older entries).
    try { await charts.ensureChart(doc, 'exit'); } catch (_) {}
    const hasEntryShot = (doc.screenshots || []).some((s) => s.kind === 'entry');
    if (!hasEntryShot && !doc.entryChart) {
        try { await charts.ensureChart(doc, 'entry'); } catch (_) {}
    }
    return true;
}

// ── Binance Spot ──────────────────────────────────────────────────────────
// Spot holdings have no exchange position to watch, so only a resting spot
// limit order needs syncing: wait for its fill, then journal the entry at the
// real fill price/time. (Closing a spot holding stays a manual journal action.)

async function syncBinanceSpotTrade(trade, ctx) {
    if (trade.status !== 'pending' || !trade.orderId) return false;
    const store = ctx.store;
    let order = null;
    try {
        order = await bnRequest(store, 'GET', '/api/v3/order', { symbol: trade.symbol, orderId: trade.orderId }, 'spot');
    } catch (_) { order = null; }
    if (!order) return false;

    const status = String(order.status || '').toUpperCase();
    const executed = Number(order.executedQty) || 0;
    const quote = Number(order.cummulativeQuoteQty) || 0;
    const avg = executed > 0 ? (quote > 0 ? quote / executed : Number(order.price) || 0) : 0;
    const fills = Array.isArray(order.fills) ? order.fills : [];
    const times = fills.map((f) => Number(f.time) || 0).filter(Boolean);
    const filledAt = new Date(times.length ? Math.min(...times) : (Number(order.updateTime) || Number(order.time) || Date.now()));

    if (status === 'FILLED' || (['CANCELED', 'EXPIRED', 'EXPIRED_IN_MATCH'].includes(status) && executed > 0)) {
        const patch = { status: 'open', filledAt, openedAt: filledAt, entryChart: null };
        if (avg > 0) patch.entryPrice = round(avg);
        patch.quantity = executed;
        const doc = await JournalTrade.findOneAndUpdate(
            { _id: trade._id, status: { $in: ['open', 'pending'] } },
            { $set: patch },
            { new: true },
        );
        if (!doc) return false;
        try { await charts.ensureChart(doc, 'entry'); } catch (_) {}
        return true;
    }
    if (status === 'PARTIALLY_FILLED' && executed > 0) {
        const patch = { quantity: executed };
        if (avg > 0) patch.entryPrice = round(avg);
        await JournalTrade.updateOne({ _id: trade._id, status: 'pending' }, { $set: patch });
        return false;
    }
    if (!(executed > 0) && ['CANCELED', 'EXPIRED', 'REJECTED', 'EXPIRED_IN_MATCH'].includes(status)) {
        const res = await JournalTrade.updateOne(
            { _id: trade._id, status: { $in: ['open', 'pending'] } },
            { $set: { status: 'cancelled', closeReason: 'canceled', closedAt: new Date(Number(order.updateTime) || Date.now()) } },
        );
        return res.modifiedCount > 0;
    }
    return false;
}

// ── Bybit linear futures ───────────────────────────────────────────────────

async function bybitEntryFillInfo(creds, sym, orderId) {
    let first = 0;
    let qty = 0;
    let quote = 0;
    try {
        const res = await bybitRequest(creds, 'GET', '/v5/execution/list', { category: 'linear', symbol: sym, orderId, limit: 50 });
        for (const x of res?.result?.list || []) {
            const ts = Number(x.execTime) || 0;
            if (ts > 0) first = first ? Math.min(first, ts) : ts;
            const q = Number(x.execQty) || 0;
            qty += q;
            quote += (Number(x.execPrice) || 0) * q;
        }
    } catch (_) { /* fall back to the order history */ }
    if (!first || !(qty > 0)) {
        try {
            const r = await bybitRequest(creds, 'GET', '/v5/order/history', { category: 'linear', symbol: sym, orderId });
            const o = r?.result?.list?.[0];
            if (o) {
                const ts = Number(o.updatedTime) || Number(o.createdTime) || 0;
                if (!first && ts > 0) first = ts;
                if (!(qty > 0)) {
                    qty = Number(o.cumExecQty) || 0;
                    quote = (Number(o.avgPrice) || 0) * qty;
                }
            }
        } catch (_) { /* fall through */ }
    }
    return { filledAt: first ? new Date(first) : new Date(), avgPrice: qty > 0 && quote > 0 ? quote / qty : 0 };
}

async function syncBybitTrade(trade, ctx) {
    if (trade.market === 'spot') return false; // spot trades have their own sync below
    const creds = ctx.store;
    const sym = trade.symbol;
    const side = normalizeSide(trade.side);

    // Resting limit order: its own order status decides, not an older position.
    if (trade.status === 'pending' && trade.orderId) {
        let order = null;
        try {
            const res = await bybitRequest(creds, 'GET', '/v5/order/realtime', { category: 'linear', symbol: sym, orderId: trade.orderId });
            order = res?.result?.list?.[0] || null;
        } catch (_) { order = null; }
        if (order) {
            const status = String(order.orderStatus || '');
            const filled = Number(order.cumExecQty) || 0;
            if (!(filled > 0) && ['New', 'PartiallyFilled', 'Untriggered', 'Created', 'Active'].includes(status)) return false;
            if (!(filled > 0) && ['Cancelled', 'Rejected', 'Deactivated', 'Expired'].includes(status)) {
                const res = await JournalTrade.updateOne(
                    { _id: trade._id, status: { $in: ['open', 'pending'] } },
                    { $set: { status: 'cancelled', closeReason: 'canceled', closedAt: new Date(Number(order.updatedTime) || Date.now()) } },
                );
                return res.modifiedCount > 0;
            }
        }
    }

    const live = (ctx.positions || []).find((p) => p.symbol === sym
        && Number(p.size) > 0
        && p.side === (side === 'LONG' ? 'Buy' : 'Sell'));

    if (live) {
        const patch = {};
        const wasPending = trade.status === 'pending';
        if (wasPending || !trade.filledAt) {
            const info = wasPending && trade.orderId ? await bybitEntryFillInfo(creds, sym, trade.orderId) : null;
            const filledAt = trade.filledAt || (info && info.filledAt.getTime() <= Date.now() + 60000 ? info.filledAt : new Date());
            patch.status = 'open';
            patch.filledAt = filledAt;
            if (wasPending) patch.openedAt = filledAt;
            patch.entryChart = null;
            if (info && info.avgPrice > 0) patch.entryPrice = round(info.avgPrice);
        }
        const avg = Number(live.avgPrice) || 0;
        const size = Number(live.size) || 0;
        const lev = Number(live.leverage) || 1;
        const sl = Number(live.stopLoss) || 0;
        const tp = Number(live.takeProfit) || 0;
        if (avg > 0 && Math.abs(avg - (Number(trade.entryPrice) || 0)) > 1e-9) patch.entryPrice = round(avg);
        if (size > 0 && Math.abs(size - (Number(trade.quantity) || 0)) > 1e-12) patch.quantity = size;
        if (lev > 0 && lev !== (Number(trade.leverage) || 1)) patch.leverage = lev;
        if (Math.abs(sl - (Number(trade.stopLoss) || 0)) > 1e-9 && sl > 0) patch.stopLoss = sl;
        if (Math.abs(tp - (Number(trade.takeProfit) || 0)) > 1e-9 && tp > 0) patch.takeProfit = tp;
        if (Object.keys(patch).length) {
            if (wasPending || !trade.filledAt) {
                const doc = await JournalTrade.findOneAndUpdate(
                    { _id: trade._id, status: { $in: ['open', 'pending'] } },
                    { $set: patch },
                    { new: true },
                );
                if (doc && (wasPending || !trade.entryChart)) {
                    try { await charts.ensureChart(doc, 'entry'); } catch (_) {}
                }
            } else {
                await JournalTrade.updateOne({ _id: trade._id, status: { $in: ['open', 'pending'] } }, { $set: patch });
            }
        }
        return false;
    }

    // No live position: was the entry order still resting (limit) or cancelled?
    if (trade.orderId) {
        let order = null;
        try {
            const res = await bybitRequest(creds, 'GET', '/v5/order/realtime', { category: 'linear', symbol: sym, orderId: trade.orderId });
            order = res?.result?.list?.[0] || null;
        } catch (_) { order = null; }
        if (order) {
            const status = String(order.orderStatus || '');
            if (['New', 'PartiallyFilled', 'Untriggered', 'Created', 'Active'].includes(status)) {
                const patch = {};
                if (trade.orderType === 'Limit' && !trade.filledAt && trade.status === 'open') {
                    patch.status = 'pending';
                }
                const filled = Number(order.cumExecQty) || 0;
                if (filled > 0 && Number(order.avgPrice) > 0) {
                    patch.entryPrice = round(order.avgPrice);
                    patch.quantity = filled;
                }
                if (Object.keys(patch).length) {
                    await JournalTrade.updateOne({ _id: trade._id, status: { $in: ['open', 'pending'] } }, { $set: patch });
                }
                return false;
            }
            if (['Cancelled', 'Rejected', 'Deactivated', 'Expired'].includes(status) && !(Number(order.cumExecQty) > 0)) {
                const res = await JournalTrade.updateOne(
                    { _id: trade._id, status: { $in: ['open', 'pending'] } },
                    { $set: { status: 'cancelled', closeReason: 'canceled', closedAt: new Date(Number(order.updatedTime) || Date.now()) } },
                );
                return res.modifiedCount > 0;
            }
        }
    }

    // Closed position: Bybit's closed-P&L ledger is the authoritative source.
    const openedMs = new Date(trade.openedAt).getTime();
    let records = [];
    try {
        const res = await bybitRequest(creds, 'GET', '/v5/position/closed-pnl', { category: 'linear', symbol: sym, limit: 100 });
        records = (res?.result?.data || []).filter((r) => Number(r.createdTime || r.updatedTime) >= openedMs - 60000);
    } catch (_) { records = []; }
    if (!records.length) return false; // ledger not ready yet — next pass

    records.sort((a, b) => Number(a.createdTime || a.updatedTime) - Number(b.createdTime || b.updatedTime));

    const entryQty = Number(records[0].qty || records[0].closedSize) || Number(trade.quantity) || 0;
    let remaining = entryQty > 0 ? entryQty : Infinity;
    let exitQty = 0;
    let exitQuote = 0;
    let realized = 0;
    let fees = 0;
    let lastTime = 0;
    let closeOrderId = '';
    let entryAvg = Number(trade.entryPrice) || 0;
    for (const r of records) {
        if (remaining <= 1e-12) break;
        const qty = Number(r.qty || r.closedSize) || 0;
        if (!(qty > 0)) continue;
        const take = Math.min(qty, remaining);
        const ratio = take / qty;
        exitQty += take;
        exitQuote += (Number(r.avgExitPrice) || 0) * take;
        realized += (Number(r.closedPnl) || 0) * ratio;
        fees += ((Math.abs(Number(r.openFee) || 0)) + (Math.abs(Number(r.exitFee) || 0))) * ratio;
        remaining -= take;
        lastTime = Math.max(lastTime, Number(r.updatedTime || r.createdTime) || 0);
        closeOrderId = String(r.orderId || '');
        if (Number(r.avgEntryPrice) > 0) entryAvg = Number(r.avgEntryPrice);
    }
    if (!(exitQty > 0)) return false;
    const exitPrice = exitQuote / exitQty;

    let rawType = '';
    if (closeOrderId) {
        try {
            const res = await bybitRequest(creds, 'GET', '/v5/order/history', { category: 'linear', symbol: sym, orderId: closeOrderId });
            let hit = res?.result?.list?.[0] || null;
            if (!hit) {
                const res2 = await bybitRequest(creds, 'GET', '/v5/order/history', { category: 'linear', symbol: sym, limit: 30 });
                hit = (res2?.result?.list || []).find((o) => String(o.orderId) === closeOrderId) || null;
            }
            if (hit) rawType = `${hit.orderType || ''} ${hit.stopOrderType || ''} ${hit.createType || ''}`;
        } catch (_) { /* price heuristic below */ }
    }

    const stopLoss = Number(trade.stopLoss) || 0;
    const takeProfit = Number(trade.takeProfit) || 0;
    const closeReason = classifyClose({ rawType, side, exitPrice, stopLoss, takeProfit });
    const pnl = realized - fees;

    const doc = await JournalTrade.findOneAndUpdate(
        { _id: trade._id, status: { $in: ['open', 'pending'] } },
        {
            $set: {
                status: 'closed',
                entryPrice: round(entryAvg),
                quantity: entryQty > 0 ? entryQty : exitQty,
                exitPrice: round(exitPrice),
                pnl: round(pnl),
                fees: round(fees),
                closedAt: new Date(lastTime || Date.now()),
                closeOrderId,
                closeReason,
                syncedAt: new Date(),
            },
        },
        { new: true },
    );
    if (!doc) return false;

    try { await charts.ensureChart(doc, 'exit'); } catch (_) {}
    const hasEntryShot = (doc.screenshots || []).some((s) => s.kind === 'entry');
    if (!hasEntryShot && !doc.entryChart) {
        try { await charts.ensureChart(doc, 'entry'); } catch (_) {}
    }
    return true;
}

// ── Bybit Spot ────────────────────────────────────────────────────────────
// Same as Binance Spot: follow a resting spot limit order until it fills.

async function syncBybitSpotTrade(trade, ctx) {
    if (trade.status !== 'pending' || !trade.orderId) return false;
    const creds = ctx.store;
    let order = null;
    try {
        const res = await bybitRequest(creds, 'GET', '/v5/order/realtime', { category: 'spot', symbol: trade.symbol, orderId: trade.orderId });
        order = res?.result?.list?.[0] || null;
    } catch (_) { order = null; }
    if (!order) return false;

    const status = String(order.orderStatus || '');
    const executed = Number(order.cumExecQty) || 0;
    const avg = Number(order.avgPrice) || 0;
    const filledAt = new Date(Number(order.updatedTime) || Date.now());

    if (status === 'Filled' || (['Cancelled', 'PartiallyFilledCanceled', 'Rejected'].includes(status) && executed > 0)) {
        const patch = { status: 'open', filledAt, openedAt: filledAt, entryChart: null, quantity: executed };
        if (avg > 0) patch.entryPrice = round(avg);
        const doc = await JournalTrade.findOneAndUpdate(
            { _id: trade._id, status: { $in: ['open', 'pending'] } },
            { $set: patch },
            { new: true },
        );
        if (!doc) return false;
        try { await charts.ensureChart(doc, 'entry'); } catch (_) {}
        return true;
    }
    if (status === 'PartiallyFilled' && executed > 0) {
        const patch = { quantity: executed };
        if (avg > 0) patch.entryPrice = round(avg);
        await JournalTrade.updateOne({ _id: trade._id, status: 'pending' }, { $set: patch });
        return false;
    }
    if (!(executed > 0) && ['Cancelled', 'Rejected', 'Deactivated', 'Expired'].includes(status)) {
        const res = await JournalTrade.updateOne(
            { _id: trade._id, status: { $in: ['open', 'pending'] } },
            { $set: { status: 'cancelled', closeReason: 'canceled', closedAt: new Date(Number(order.updatedTime) || Date.now()) } },
        );
        return res.modifiedCount > 0;
    }
    return false;
}

// ── OANDA forex auto-journal sync ───────────────────────────────────────
// Resolves a pending limit order via ORDER_FILL transactions, then follows
// the OANDA trade until it closes (SL/TP/manual) and writes the real exit
// price, realized P/L, close reason and chart snapshot into the journal.
async function syncOandaTrade(trade, { store }) {
    if (!store) return false;
    let changed = false;
    // Pending limit order: find its fill transaction and trade id.
    if (!trade.tradeId) {
        if (!trade.orderId) return false;
        let fillTx = null;
        try {
            const txs = await oanda.getTransactionsRange(store, { days: 30, type: 'ORDER_FILL' });
            fillTx = [...txs].reverse().find((tx) => String(tx.orderID || '') === String(trade.orderId));
        } catch (_) { /* keep pending */ }
        if (!fillTx) {
            try {
                const ord = await oanda.getOrder(store, trade.orderId);
                if (ord && ['CANCELLED', 'REJECTED'].includes(String(ord.state || '').toUpperCase())) {
                    trade.status = 'cancelled';
                    trade.closeReason = 'canceled';
                    trade.closedAt = new Date();
                    trade.syncedAt = new Date();
                    await trade.save();
                    return true;
                }
            } catch (_) { /* order may have filled and no longer be pending */ }
            return false;
        }
        const opened = fillTx.tradeOpened || null;
        const closed = Array.isArray(fillTx.tradesClosed) ? fillTx.tradesClosed[0] : null;
        const tid = opened?.tradeID || closed?.tradeID || null;
        trade.quantity = Math.abs(Number(opened?.units || fillTx.units || trade.quantity)) || trade.quantity;
        trade.entryPrice = Number(fillTx.price) || trade.entryPrice;
        trade.fees = Math.abs(Number(fillTx.commission) || 0);
        const filledAt = fillTx.time ? new Date(fillTx.time) : new Date();
        trade.filledAt = filledAt;
        trade.openedAt = trade.openedAt || filledAt;
        trade.status = 'open';
        if (tid) trade.tradeId = String(tid);
        trade.syncedAt = new Date();
        changed = true;
        if (!tid) {
            if (changed) await trade.save();
            return changed;
        }
    }

    const t = await oanda.getTrade(store, trade.tradeId);
    if (t.symbol) trade.symbol = t.symbol;
    if (t.stopLoss > 0) trade.stopLoss = t.stopLoss;
    if (t.takeProfit > 0) trade.takeProfit = t.takeProfit;
    if (t.state === 'CLOSED') {
        const exitPrice = Number(t.averageClosePrice) || trade.exitPrice || Number(t.price) || trade.entryPrice;
        trade.exitPrice = exitPrice;
        trade.pnl = round((Number(t.realizedPL) || 0) + (Number(t.financing) || 0), 2);
        trade.closedAt = t.closeTime ? new Date(t.closeTime) : new Date();
        trade.status = 'closed';
        const sl = Number(trade.stopLoss) || 0;
        const tp = Number(trade.takeProfit) || 0;
        const isLong = String(trade.side).toUpperCase() === 'LONG';
        if (sl > 0 && (isLong ? exitPrice <= sl * 1.0002 : exitPrice >= sl * 0.9998)) trade.closeReason = 'SL';
        else if (tp > 0 && (isLong ? exitPrice >= tp * 0.9998 : exitPrice <= tp * 1.0002)) trade.closeReason = 'TP';
        else trade.closeReason = trade.closeReason || 'manual';
        changed = true;
        try { await charts.ensureChart(trade, 'exit'); } catch (_) {}
    } else if (t.state === 'OPEN') {
        trade.entryPrice = Number(t.price) || trade.entryPrice;
        if (t.initialUnits > 0) trade.quantity = t.initialUnits;
        trade.status = 'open';
        changed = true;
    }
    if (changed) {
        trade.syncedAt = new Date();
        await trade.save();
    }
    return changed;
}

// ── Public API ─────────────────────────────────────────────────────────────

// ── Scanr demo terminal trades ────────────────────────────────────────────────
function demoCloseReason(reason) {
    const r = String(reason || '').toLowerCase();
    if (r === 'sl') return 'sl_hit';
    if (r === 'tp') return 'tp_hit';
    return 'manual';
}

async function syncDemoTrade(trade, { userId }) {
    const orderId = String(trade.orderId || '');
    if (!orderId) return false;
    if (trade.status === 'pending') {
        const [pos, closed, order] = await Promise.all([
            DemoPosition.findOne({ userId, orderId }).lean(),
            DemoTrade.findOne({ userId, orderId }).sort({ closedAt: -1 }).lean(),
            DemoOrder.findOne({ userId, orderId }).lean(),
        ]);
        if (pos) {
            await JournalTrade.updateOne({ _id: trade._id }, {
                $set: {
                    status: 'open',
                    entryPrice: Number(pos.entryPrice) || Number(trade.entryPrice) || 0,
                    quantity: Number(pos.qty) || Number(trade.quantity) || 0,
                    filledAt: pos.openedAt || new Date(),
                    stopLoss: Number(pos.sl) || Number(trade.stopLoss) || 0,
                    takeProfit: Number(pos.tp) || Number(trade.takeProfit) || 0,
                    syncedAt: new Date(),
                },
            });
            return true;
        }
        if (closed) {
            await JournalTrade.updateOne({ _id: trade._id }, {
                $set: {
                    status: 'closed',
                    entryPrice: Number(closed.entryPrice) || Number(trade.entryPrice) || 0,
                    exitPrice: Number(closed.exitPrice) || 0,
                    quantity: Number(closed.qty) || Number(trade.quantity) || 0,
                    pnl: Number(closed.pnl) || 0,
                    fees: Number(closed.fee) || 0,
                    closedAt: closed.closedAt || new Date(),
                    filledAt: closed.openedAt || closed.createdAt || new Date(),
                    closeReason: demoCloseReason(closed.closeReason),
                    syncedAt: new Date(),
                },
            });
            return true;
        }
        if (!order) {
            await JournalTrade.updateOne({ _id: trade._id, status: 'pending' }, {
                $set: { status: 'cancelled', closedAt: new Date(), closeReason: 'canceled', syncedAt: new Date() },
            }).catch(() => {});
            return true;
        }
        return false;
    }
    if (trade.status === 'open') {
        const closed = await DemoTrade.findOne({ userId, orderId }).sort({ closedAt: -1 }).lean();
        if (closed) {
            await JournalTrade.updateOne({ _id: trade._id }, {
                $set: {
                    status: 'closed',
                    exitPrice: Number(closed.exitPrice) || 0,
                    pnl: Number(closed.pnl) || 0,
                    fees: Number(closed.fee) || 0,
                    closedAt: closed.closedAt || new Date(),
                    closeReason: demoCloseReason(closed.closeReason),
                    syncedAt: new Date(),
                },
            });
            return true;
        }
        const pos = await DemoPosition.findOne({ userId, orderId }).lean();
        if (pos) {
            const patch = {};
            if (Number(pos.entryPrice) && Math.abs(Number(pos.entryPrice) - (Number(trade.entryPrice) || 0)) > 1e-9) patch.entryPrice = Number(pos.entryPrice);
            if (Number(pos.sl) && Number(pos.sl) !== Number(trade.stopLoss)) patch.stopLoss = Number(pos.sl);
            if (Number(pos.tp) && Number(pos.tp) !== Number(trade.takeProfit)) patch.takeProfit = Number(pos.tp);
            if (Object.keys(patch).length) {
                patch.syncedAt = new Date();
                await JournalTrade.updateOne({ _id: trade._id }, { $set: patch });
                return true;
            }
        }
    }
    return false;
}

async function syncUserJournal(userId, { symbol = '' } = {}) {
    if (!userId) return { updated: [], skipped: true };
    if (running.has(userId)) return { updated: [], skipped: true };
    running.add(userId);
    try {
        const filter = { userId, status: { $in: ['open', 'pending'] }, source: 'terminal' };
        if (symbol && SYMBOL_RE.test(String(symbol).toUpperCase())) filter.symbol = String(symbol).toUpperCase();
        const trades = await JournalTrade.find(filter).sort({ openedAt: -1 }).limit(25);
        if (!trades.length) return { updated: [] };

        // Older entries may not carry their exchange yet — work it out first.
        for (const trade of trades) {
            if (!trade.exchange && trade.orderId) {
                try { await inferExchangeContext(trade); } catch (_) { /* try again later */ }
            }
        }

        const updated = [];

        const demoTrades = trades.filter((t) => t.venue === 'demo' || t.exchange === 'demo');
        if (demoTrades.length) {
            for (const trade of demoTrades) {
                try {
                    if (!trade.exchange || trade.exchange === 'demo') {
                        trade.exchange = trade.assetClass === 'forex' ? 'oanda' : 'binance';
                        await JournalTrade.updateOne({ _id: trade._id }, { $set: { exchange: trade.exchange } }).catch(() => {});
                    }
                    if (await syncDemoTrade(trade, { userId })) updated.push(trade.symbol);
                    else if (trade.status === 'open' && !trade.entryChart) { try { await charts.ensureChart(trade, 'entry'); } catch (_) {} }
                } catch (error) {
                    console.warn(`[journal-sync] demo ${trade.symbol}: ${error.message}`);
                }
            }
        }

        const liveTrades = trades.filter((t) => t.venue !== 'demo' && t.exchange !== 'demo');
        const bnTrades = liveTrades.filter((t) => t.exchange === 'binance' && t.market !== 'spot' && t.orderId);
        if (bnTrades.length) {
            const store = await binanceCredsFor(userId);
            if (store) {
                try {
                    const [risk, algos] = await Promise.all([
                        bnRequest(store, 'GET', '/fapi/v2/positionRisk'),
                        bnRequest(store, 'GET', '/fapi/v1/openAlgoOrders').catch(() => null),
                    ]);
                    const algosOk = Array.isArray(algos) || Array.isArray(algos?.orders);
                    const positions = mapBinancePositions(risk, Array.isArray(algos) ? algos : (algos?.orders || []));
                    for (const trade of bnTrades) {
                        try {
                            if (await syncBinanceTrade(trade, { store, positions, algosOk })) updated.push(trade.symbol);
                        } catch (error) {
                            console.warn(`[journal-sync] binance ${trade.symbol}: ${error.message}`);
                        }
                    }
                } catch (error) {
                    console.warn(`[journal-sync] binance positions: ${error.message}`);
                }
            }
        }

        const bnSpot = liveTrades.filter((t) => t.exchange === 'binance' && t.market === 'spot' && t.orderId && t.status === 'pending');
        if (bnSpot.length) {
            const store = await binanceCredsFor(userId);
            if (store) {
                for (const trade of bnSpot) {
                    try {
                        if (await syncBinanceSpotTrade(trade, { store })) updated.push(trade.symbol);
                    } catch (error) {
                        console.warn(`[journal-sync] binance spot ${trade.symbol}: ${error.message}`);
                    }
                }
            }
        }

        const fxTrades = liveTrades.filter((t) => t.exchange === 'oanda' || t.assetClass === 'forex');
        if (fxTrades.length) {
            const store = await getOandaStore(userId);
            if (store) {
                for (const trade of fxTrades) {
                    try {
                        if (await syncOandaTrade(trade, { store })) updated.push(trade.symbol);
                    } catch (error) {
                        console.warn(`[journal-sync] oanda ${trade.symbol}: ${error.message}`);
                    }
                }
            }
        }

        const bySpot = liveTrades.filter((t) => t.exchange === 'bybit' && t.market === 'spot' && t.orderId && t.status === 'pending');
        if (bySpot.length) {
            const creds = await bybitCredsFor(userId);
            if (creds) {
                for (const trade of bySpot) {
                    try {
                        if (await syncBybitSpotTrade(trade, { store: creds })) updated.push(trade.symbol);
                    } catch (error) {
                        console.warn(`[journal-sync] bybit spot ${trade.symbol}: ${error.message}`);
                    }
                }
            }
        }

        const byTrades = liveTrades.filter((t) => t.exchange === 'bybit' && t.market !== 'spot');
        if (byTrades.length) {
            const creds = await bybitCredsFor(userId);
            if (creds) {
                let positions = [];
                try {
                    const res = await bybitRequest(creds, 'GET', '/v5/position/list', { category: 'linear', settleCoin: 'USDT' });
                    positions = res?.result?.list || [];
                } catch (error) {
                    console.warn(`[journal-sync] bybit positions: ${error.message}`);
                    positions = null;
                }
                if (positions) {
                    for (const trade of byTrades) {
                        try {
                            if (await syncBybitTrade(trade, { store: creds, positions })) updated.push(trade.symbol);
                        } catch (error) {
                            console.warn(`[journal-sync] bybit ${trade.symbol}: ${error.message}`);
                        }
                    }
                }
            }
        }

        // Open trades whose entry screenshot is missing (an older entry, or a
        // chart capture that failed) get their entry candles saved so the
        // journal page can draw the screenshot.
        for (const trade of trades) {
            if (!trade.exchange) continue;
            const hasEntryShot = (trade.screenshots || []).some((s) => s.kind === 'entry');
            if (!hasEntryShot && !trade.entryChart) {
                try { await charts.ensureChart(trade, 'entry'); } catch (_) {}
            }
        }

        return { updated };
    } finally {
        running.delete(userId);
    }
}

async function syncAllUsers() {
    if (syncingAll) return; // previous pass still running — don't stack scans
    syncingAll = true;
    try {
        let userIds = [];
        try {
            userIds = await JournalTrade.distinct('userId', { status: { $in: ['open', 'pending'] }, source: 'terminal' });
        } catch (_) {
            return;
        }
        if (!userIds.length) return;
        // Bounded worker pool: a single slow exchange account must not delay
        // every other user's journal sync, while capping concurrent Binance calls.
        let cursor = 0;
        const worker = async () => {
            while (cursor < userIds.length) {
                const userId = userIds[cursor++];
                try { await syncUserJournal(userId); } catch (_) { /* try again next tick */ }
            }
        };
        await Promise.all(Array.from({ length: Math.min(SYNC_CONCURRENCY, userIds.length) }, () => worker()));
    } finally {
        syncingAll = false;
    }
}

let timer = null;
function startJournalSync(intervalMs = 15000) {
    if (timer) return timer;
    timer = setInterval(() => { syncAllUsers().catch(() => {}); }, intervalMs);
    if (typeof timer.unref === 'function') timer.unref();
    setTimeout(() => { syncAllUsers().catch(() => {}); }, 3000).unref?.();
    return timer;
}

module.exports = {
    syncUserJournal,
    syncAllUsers,
    startJournalSync,
    classifyClose,
    inferExchangeContext,
};
