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
const { JournalTrade, BinanceStore, BybitStore, DemoPosition, DemoOrder, DemoTrade } = require('./models');
const credentials = require('./utils/credentials');
const binanceApi = require('./binance');
const oanda = require('./oanda');
const { getOandaStore } = require('./utils/oandaStore');
const charts = require('./journal_charts');
const logic = require('./journal_logic');

const running = new Set();
const syncCursors = new Map(); // per-user rotating cursor so >500 open entries all reconcile over successive passes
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
        const apiKey = credentials.decrypt(doc.apiKey);
        const apiSecret = credentials.decrypt(doc.apiSecret);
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
        if (!result.ok || result.data?.code !== undefined) {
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

function classifyClose(args) { return logic.classifyClose(args); }

// ── Binance USDⓈ-M futures ─────────────────────────────────────────────────


// ── Shared allocation helpers (JRNL-01/02/04/06/07/16) ─────────────────────
async function siblingEntries(trade) {
    return JournalTrade.find({
        userId: trade.userId, symbol: trade.symbol, side: trade.side, source: 'terminal',
        exchange: trade.exchange, market: trade.market, venue: trade.venue || '',
        status: { $in: ['open', 'pending', 'closed'] },
    }).sort({ openedAt: 1 }).lean().catch(() => []);
}
function consumedFromSiblings(siblings, excludeId) {
    const consumed = {};
    for (const sib of siblings || []) {
        if (String(sib._id) === String(excludeId)) continue;
        for (const a of sib.closingFillAllocations || []) {
            if (a.fillId) consumed[a.fillId] = (consumed[a.fillId] || 0) + (Number(a.qty) || 0);
        }
    }
    return consumed;
}
function allocationEntries(siblings, trade, ownQty) {
    const list = (siblings && siblings.length ? siblings : [trade])
        .filter((t) => t.status === 'open' || String(t._id) === String(trade._id)) // unfilled pending siblings never consume closing fills
        .map((t) => ({
            id: String(t._id), side: t.side, orderId: t.orderId,
            quantity: String(t._id) === String(trade._id) && ownQty > 0 ? ownQty : Number(t.quantity) || 0,
            openedAt: t.openedAt, filledAt: t.filledAt, closedAt: t.closedAt,
        }))
        .filter((t) => t.quantity > 0);
    if (!list.some((t) => t.id === String(trade._id)) && ownQty > 0) {
        list.push({ id: String(trade._id), side: trade.side, orderId: trade.orderId, quantity: ownQty, openedAt: trade.openedAt, filledAt: trade.filledAt });
    }
    return list;
}
function freezeInitial(trade, patch) {
    const merged = { ...trade.toObject ? trade.toObject() : trade, ...patch };
    if (!(merged.initialStopLoss > 0) && merged.stopLoss > 0) patch.initialStopLoss = merged.stopLoss;
    if (!(merged.initialTakeProfit > 0) && merged.takeProfit > 0) patch.initialTakeProfit = merged.takeProfit;
    const risk = logic.initialRisk({ ...merged, ...patch, rate: merged.quoteToAccountRate });
    if (risk > 0) patch.initialRisk = risk;
    patch.rMultiple = logic.rMultipleFor({ ...merged, ...patch });
    return patch;
}
async function recordPartial(trade, res, { entryPrice, entryFee = 0, funding = 0, spot = false, warning }) {
    const events = logic.partialCloseEvents(res.allocations, { entryPrice, side: trade.side, spot });
    const gross = spot ? events.reduce((sum, e) => sum + e.pnl + e.fees, 0) : res.realized;
    const patch = {
        status: 'open',
        partialCloses: events,
        closingFillAllocations: res.allocations,
        remainingQuantity: logic.round(res.remainingQty),
        exitPrice: res.exitQty > 0 ? round(res.exitPrice) : (Number(trade.exitPrice) || 0),
        pnl: round(gross - entryFee - res.fees + funding),
        fees: round(entryFee + res.fees),
        funding: round(funding),
        syncWarning: warning || '',
        needsReview: Boolean(warning),
        syncedAt: new Date(),
    };
    freezeInitial(trade, patch);
    const doc = await JournalTrade.findOneAndUpdate(
        { _id: trade._id, status: { $in: ['open', 'pending'] } }, { $set: patch }, { new: true });
    return Boolean(doc);
}
// Paginated Binance userTrades (JRNL-04): walk fromId until a short page.
async function fetchBinanceTrades(store, sym, params = {}, market = 'futures') {
    const path = market === 'spot' ? '/api/v3/myTrades' : '/fapi/v1/userTrades';
    const seen = new Map();
    let fromId = null;
    for (let page = 0; page < 50; page += 1) {
        const q = { symbol: sym, ...params, limit: 1000 };
        if (fromId != null) q.fromId = fromId;
        const raw = await bnRequest(store, 'GET', path, q, market);
        const batch = Array.isArray(raw) ? raw : [];
        let added = 0;
        for (const f of batch) { const id = String(f.id ?? `${f.orderId}:${f.time}`); if (!seen.has(id)) { seen.set(id, f); added += 1; } }
        if (batch.length < 1000 || !added) break;
        const lastId = Number(batch[batch.length - 1].id);
        if (!Number.isFinite(lastId) || lastId === fromId) break;
        fromId = lastId;
    }
    return [...seen.values()];
}
// Paginated Binance income (funding / realised / commission).
async function fetchBinanceIncome(store, sym, incomeType, startTime, endTime) {
    const seen = new Map();
    let cursor = Math.max(0, startTime || 0);
    for (let page = 0; page < 50; page += 1) {
        const q = { symbol: sym, incomeType, startTime: cursor, limit: 1000 };
        if (endTime) q.endTime = endTime;
        const raw = await bnRequest(store, 'GET', '/fapi/v1/income', q);
        const batch = Array.isArray(raw) ? raw : [];
        let added = 0;
        for (const r of batch) { const id = String(r.tranId ?? `${r.time}:${r.income}`); if (!seen.has(id)) { seen.set(id, r); added += 1; } }
        if (batch.length < 1000 || !added) break;
        cursor = Math.max(...batch.map((r) => Number(r.time) || 0));
    }
    return [...seen.values()];
}
async function binanceFundingFor(store, trade, siblings, entryQty, firstEntryTime, lastFillTime) {
    try {
        const rows = await fetchBinanceIncome(store, trade.symbol, 'FUNDING_FEE', firstEntryTime, lastFillTime);
        const entries = allocationEntries(siblings, trade, entryQty)
            .map((e) => (e.id === String(trade._id) ? { ...e, closedAt: new Date(lastFillTime || Date.now()) } : e));
        const totals = logic.allocateFunding(entries, rows.map((r) => ({ time: Number(r.time), income: Number(r.income) || 0 })));
        return totals.get(String(trade._id)) || 0;
    } catch (_) { return 0; }
}
function normalizeBinanceFill(f) {
    return {
        id: String(f.id ?? `${f.orderId}:${f.time}:${f.qty}`), orderId: String(f.orderId || ''),
        side: String(f.side || '').toUpperCase(), qty: Number(f.qty) || 0,
        price: Number(f.price) || 0, time: Number(f.time) || 0,
        realizedPnl: Number(f.realizedPnl) || 0, commission: Number(f.commission) || 0,
        positionSide: f.positionSide || '', reduceOnly: f.reduceOnly,
    };
}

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
        fills = await fetchBinanceTrades(store, sym, { orderId });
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
        // Aggregate position size/avg entry belong to ALL scale-in entries
        // combined — copying them into each entry double-counts (JRNL-01).
        // This entry keeps its own order quantity and fill price.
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
                await JournalTrade.updateOne({ _id: trade._id, status: { $in: ['open', 'pending'] } }, { $set: freezeInitial(trade, patch) });
            }
        }
        // Partial close while a position remains (JRNL-07): if sibling entries
        // claim more quantity than the live position, closing fills exist.
        try {
            const siblings = await siblingEntries(trade);
            const claimed = siblings.filter((t) => ['open', 'pending'].includes(t.status))
                .reduce((sum, t) => sum + (Number(t.quantity) || 0), 0);
            if (claimed > live.size + 1e-9 && trade.orderId && trade.status === 'open') {
                const entryFills = await fetchBinanceTrades(store, sym, { orderId: trade.orderId }).catch(() => []);
                const entryQty = entryFills.reduce((sum, f) => sum + (Number(f.qty) || 0), 0) || Number(trade.quantity) || 0;
                const firstTime = entryFills.length ? Math.min(...entryFills.map((f) => Number(f.time) || Infinity)) : new Date(trade.openedAt).getTime();
                const allFills = await fetchBinanceTrades(store, sym, { startTime: Math.max(0, firstTime) }).catch(() => []);
                const { results } = logic.allocateClosingFills(
                    allocationEntries(siblings, trade, entryQty), allFills.map(normalizeBinanceFill),
                    { consumed: consumedFromSiblings(siblings, trade._id) });
                const res = results.get(String(trade._id));
                if (res && res.exitQty > 1e-9 && !res.complete) {
                    const entryFee = entryFills.reduce((sum, f) => sum + Math.abs(Number(f.commission) || 0), 0);
                    await recordPartial(trade, res, { entryPrice: Number(trade.entryPrice) || 0, entryFee });
                }
            }
        } catch (_) { /* partial detection retries next pass */ }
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
    try { entryFills = await fetchBinanceTrades(store, sym, { orderId: trade.orderId }); } catch (_) { entryFills = []; }

    const executedQty = entryOrder ? Number(entryOrder.executedQty) || 0 : 0;
    if (!entryFills.length && !(executedQty > 0)) {
        // Order details may have rolled out of the exchange's short history;
        // look for the entry's own fills in the recent trade window instead.
        const since = new Date(trade.openedAt).getTime() - 5 * 60000;
        try {
            const raw = await fetchBinanceTrades(store, sym, { startTime: Math.max(0, since) });
            entryFills = raw.filter((f) => String(f.orderId) === String(trade.orderId));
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

    // Closing fills allocated FIFO across sibling entries, honouring
    // positionSide (hedge mode), excluding fills already consumed by other
    // entries; a flip's excess quantity is never forced into this entry.
    const siblings = await siblingEntries(trade);
    let allFills = [];
    try { allFills = await fetchBinanceTrades(store, sym, { startTime: Math.max(0, firstEntryTime) }); } catch (_) { allFills = []; }
    const { results } = logic.allocateClosingFills(
        allocationEntries(siblings, trade, entryQty), allFills.map(normalizeBinanceFill),
        { consumed: consumedFromSiblings(siblings, trade._id) });
    const alloc = results.get(String(trade._id));
    const exitQty = alloc ? alloc.exitQty : 0;
    const realized = alloc ? alloc.realized : 0;
    const exitFee = alloc ? alloc.fees : 0;
    const lastFillTime = alloc ? alloc.lastFillTime : 0;
    const closeOrderId = alloc ? alloc.closeOrderId : '';
    let exitPrice = alloc ? alloc.exitPrice : 0;

    if (!(exitQty > 0)) {
        // No closing fills: symbol-wide income fallback is removed (JRNL-05) —
        // it imported other trades' PnL. Flag for review instead of guessing.
        await JournalTrade.updateOne({ _id: trade._id, status: { $in: ['open', 'pending'] } },
            { $set: { needsReview: true, syncWarning: 'Position gone but no closing fills found; flagged for review instead of using symbol-wide income.', syncedAt: new Date() } }).catch(() => {});
        return false;
    }
    if (!logic.canFinaliseClose(exitQty, entryQty) || (executedQty > 0 && entryQty < executedQty - 1e-9)) {
        // Incomplete/truncated data must not finalise a partial close (JRNL-04);
        // record the partial exit events and stay open (JRNL-07).
        const funding = await binanceFundingFor(store, trade, siblings, entryQty, firstEntryTime, lastFillTime);
        return recordPartial(trade, alloc, {
            entryPrice: entryAvg, entryFee, funding,
            warning: 'Closing fills do not yet cover the full entry quantity; entry left open pending complete data.',
        });
    }
    const funding = await binanceFundingFor(store, trade, siblings, entryQty, firstEntryTime, lastFillTime);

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
    const pnl = realized - fees + funding; // net of commissions and funding (JRNL-06)
    const patch = freezeInitial(trade, {
        status: 'closed',
        entryPrice: round(entryAvg),
        quantity: entryQty,
        remainingQuantity: 0,
        exitPrice: round(exitPrice),
        pnl: round(pnl),
        fees: round(fees),
        funding: round(funding),
        partialCloses: logic.partialCloseEvents(alloc.allocations, { entryPrice: entryAvg, side }),
        closingFillAllocations: alloc.allocations,
        needsReview: false,
        syncWarning: '',
        closedAt: new Date(lastFillTime || Date.now()),
        closeOrderId,
        closeReason,
        syncedAt: new Date(),
    });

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
// Spot: resting limit orders sync to their fill; open holdings reconcile
// sells FIFO so partial/full spot closes journal with realised PnL (JRNL-19).

async function syncBinanceSpotTrade(trade, ctx) {
    const store = ctx.store;
    // Open spot holding: reconcile sells FIFO against entries (JRNL-19).
    if (trade.status === 'open') {
        const siblings = await siblingEntries(trade);
        const since = new Date(trade.filledAt || trade.openedAt).getTime();
        let fills = [];
        try { fills = await fetchBinanceTrades(store, trade.symbol, { startTime: Math.max(0, since) }, 'spot'); } catch (_) { return false; }
        const { results } = logic.allocateClosingFills(
            allocationEntries(siblings, trade, Number(trade.quantity) || 0),
            fills.map(normalizeBinanceFill),
            { consumed: consumedFromSiblings(siblings, trade._id), spot: true });
        const res = results.get(String(trade._id));
        if (!res || !(res.exitQty > 1e-9)) return false;
        const events = logic.partialCloseEvents(res.allocations, { entryPrice: Number(trade.entryPrice) || 0, side: trade.side, spot: true });
        const pnl = events.reduce((sum, e) => sum + e.pnl, 0);
        if (!res.complete) {
            return recordPartial(trade, res, { entryPrice: Number(trade.entryPrice) || 0, spot: true });
        }
        const patch = freezeInitial(trade, {
            status: 'closed', exitPrice: round(res.exitPrice), remainingQuantity: 0,
            pnl: round(pnl), fees: round(res.fees), partialCloses: events,
            closingFillAllocations: res.allocations, closeOrderId: res.closeOrderId,
            closeReason: 'manual', closedAt: new Date(res.lastFillTime || Date.now()),
            needsReview: false, syncWarning: '', syncedAt: new Date(),
        });
        const doc = await JournalTrade.findOneAndUpdate(
            { _id: trade._id, status: { $in: ['open', 'pending'] } }, { $set: patch }, { new: true });
        if (doc) { try { await charts.ensureChart(doc, 'exit'); } catch (_) {} }
        return Boolean(doc);
    }
    if (trade.status !== 'pending' || !trade.orderId) return false;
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
        const patch = { status: 'open', filledAt, openedAt: filledAt, entryChart: null, quantity: executed, remainingQuantity: executed };
        if (avg > 0) patch.entryPrice = round(avg);
        const doc = await JournalTrade.findOneAndUpdate(
            { _id: trade._id, status: { $in: ['open', 'pending'] } }, { $set: freezeInitial(trade, patch) }, { new: true });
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
            { $set: { status: 'cancelled', closeReason: 'canceled', closedAt: new Date(Number(order.updateTime) || Date.now()) } });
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
        // Aggregate position avg/size are shared by scale-in entries — never
        // copied into each entry (JRNL-01). Own order qty/fill price stand.
        void avg; void size;
        if (lev > 0 && lev !== (Number(trade.leverage) || 1)) patch.leverage = lev;
        // Current SL/TP cleared when the venue reports none, same as Binance;
        // initial SL/TP/risk stay frozen for R (JRNL-16).
        if (Math.abs(sl - (Number(trade.stopLoss) || 0)) > 1e-9) patch.stopLoss = sl;
        if (Math.abs(tp - (Number(trade.takeProfit) || 0)) > 1e-9) patch.takeProfit = tp;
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
                await JournalTrade.updateOne({ _id: trade._id, status: { $in: ['open', 'pending'] } }, { $set: freezeInitial(trade, patch) });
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

    // Closed position: Bybit's closed-P&L ledger, allocated by identity/time/
    // quantity across sibling entries. Entry quantity is this entry's own —
    // never records[0].qty (a partial first close truncated the trade).
    const openedMs = new Date(trade.filledAt || trade.openedAt).getTime();
    let records = [];
    try {
        let cursor = '';
        for (let page = 0; page < 20; page += 1) {
            const q = { category: 'linear', symbol: sym, limit: 100, startTime: openedMs };
            if (cursor) q.cursor = cursor;
            const res = await bybitRequest(creds, 'GET', '/v5/position/closed-pnl', q);
            records.push(...(res?.result?.data || res?.result?.list || []));
            cursor = res?.result?.nextPageCursor || '';
            if (!cursor) break;
        }
    } catch (_) { records = []; }
    records = records.filter((r) => Number(r.createdTime || r.updatedTime) >= openedMs);
    if (!records.length) return false;

    let entryQty = Number(trade.quantity) || 0;
    if (trade.orderId) {
        try {
            const res = await bybitRequest(creds, 'GET', '/v5/order/history', { category: 'linear', symbol: sym, orderId: trade.orderId });
            const cum = Number(res?.result?.list?.[0]?.cumExecQty) || 0;
            if (cum > 0) entryQty = cum;
        } catch (_) { /* journal quantity stands */ }
    }
    if (!(entryQty > 0)) return false;
    const siblings = await siblingEntries(trade);
    const { results } = logic.allocateBybitClosed(
        allocationEntries(siblings, trade, entryQty), records,
        { consumed: consumedFromSiblings(siblings, trade._id) });
    const alloc = results.get(String(trade._id));
    if (!alloc || !(alloc.exitQty > 0)) {
        await JournalTrade.updateOne({ _id: trade._id, status: { $in: ['open', 'pending'] } },
            { $set: { needsReview: true, syncWarning: 'Closed-PnL records do not match this entry; flagged for review.', syncedAt: new Date() } }).catch(() => {});
        return false;
    }
    const exitQty = alloc.exitQty;
    const realized = alloc.realized;
    const fees = alloc.fees;
    const lastTime = alloc.lastFillTime;
    const closeOrderId = alloc.closeOrderId;
    const entryAvg = Number(trade.entryPrice) || 0;
    const exitPrice = alloc.exitPrice;
    // Funding (settlement) for the position lifetime, allocated across entries.
    let funding = 0;
    try {
        const res = await bybitRequest(creds, 'GET', '/v5/account/transaction-log', {
            category: 'linear', type: 'SETTLEMENT', symbol: sym, startTime: openedMs, endTime: lastTime || Date.now(), limit: 50,
        });
        const rows = (res?.result?.list || []).map((r) => ({
            time: Number(r.transactionTime) || 0,
            income: Number(r.funding ?? r.cashFlow) || 0,
        }));
        const entries = allocationEntries(siblings, trade, entryQty)
            .map((e) => (e.id === String(trade._id) ? { ...e, closedAt: new Date(lastTime || Date.now()) } : e));
        funding = logic.allocateFunding(entries, rows).get(String(trade._id)) || 0;
    } catch (_) { funding = 0; }
    if (!logic.canFinaliseClose(exitQty, entryQty)) {
        return recordPartial(trade, alloc, {
            entryPrice: entryAvg, funding,
            warning: 'Bybit closed-PnL does not yet cover the full entry quantity; entry left open pending complete data.',
        });
    }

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
    const pnl = realized - fees + funding;

    const doc = await JournalTrade.findOneAndUpdate(
        { _id: trade._id, status: { $in: ['open', 'pending'] } },
        {
            $set: freezeInitial(trade, {
                status: 'closed',
                entryPrice: round(entryAvg),
                quantity: entryQty,
                remainingQuantity: 0,
                exitPrice: round(exitPrice),
                pnl: round(pnl),
                fees: round(fees),
                funding: round(funding),
                partialCloses: logic.partialCloseEvents(alloc.allocations, { entryPrice: entryAvg, side }),
                closingFillAllocations: alloc.allocations,
                needsReview: false,
                syncWarning: '',
                closedAt: new Date(lastTime || Date.now()),
                closeOrderId,
                closeReason,
                syncedAt: new Date(),
            }),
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
// Same as Binance Spot: resting limit fill + open-holding sell reconciliation.

async function syncBybitSpotTrade(trade, ctx) {
    const creds = ctx.store;
    if (trade.status === 'open') {
        const siblings = await siblingEntries(trade);
        const since = new Date(trade.filledAt || trade.openedAt).getTime();
        let rows = [];
        try {
            let cursor = '';
            for (let page = 0; page < 20; page += 1) {
                const q = { category: 'spot', symbol: trade.symbol, startTime: since, limit: 100 };
                if (cursor) q.cursor = cursor;
                const res = await bybitRequest(creds, 'GET', '/v5/execution/list', q);
                rows.push(...(res?.result?.list || []));
                cursor = res?.result?.nextPageCursor || '';
                if (!cursor) break;
            }
        } catch (_) { return false; }
        const fills = rows.map((x) => ({
            id: String(x.execId || `${x.orderId}:${x.execTime}`), orderId: String(x.orderId || ''),
            side: String(x.side || '').toUpperCase(), qty: Number(x.execQty) || 0,
            price: Number(x.execPrice) || 0, time: Number(x.execTime) || 0,
            realizedPnl: 0, commission: Number(x.execFee) || 0,
        }));
        const { results } = logic.allocateClosingFills(
            allocationEntries(siblings, trade, Number(trade.quantity) || 0), fills,
            { consumed: consumedFromSiblings(siblings, trade._id), spot: true });
        const res = results.get(String(trade._id));
        if (!res || !(res.exitQty > 1e-9)) return false;
        const events = logic.partialCloseEvents(res.allocations, { entryPrice: Number(trade.entryPrice) || 0, side: trade.side, spot: true });
        if (!res.complete) return recordPartial(trade, res, { entryPrice: Number(trade.entryPrice) || 0, spot: true });
        const patch = freezeInitial(trade, {
            status: 'closed', exitPrice: round(res.exitPrice), remainingQuantity: 0,
            pnl: round(events.reduce((sum, e) => sum + e.pnl, 0)), fees: round(res.fees),
            partialCloses: events, closingFillAllocations: res.allocations,
            closeOrderId: res.closeOrderId, closeReason: 'manual',
            closedAt: new Date(res.lastFillTime || Date.now()), needsReview: false, syncWarning: '', syncedAt: new Date(),
        });
        const doc = await JournalTrade.findOneAndUpdate(
            { _id: trade._id, status: { $in: ['open', 'pending'] } }, { $set: patch }, { new: true });
        if (doc) { try { await charts.ensureChart(doc, 'exit'); } catch (_) {} }
        return Boolean(doc);
    }
    if (trade.status !== 'pending' || !trade.orderId) return false;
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
        const patch = { status: 'open', filledAt, openedAt: filledAt, entryChart: null, quantity: executed, remainingQuantity: executed };
        if (avg > 0) patch.entryPrice = round(avg);
        const doc = await JournalTrade.findOneAndUpdate(
            { _id: trade._id, status: { $in: ['open', 'pending'] } }, { $set: freezeInitial(trade, patch) }, { new: true });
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
            { $set: { status: 'cancelled', closeReason: 'canceled', closedAt: new Date(Number(order.updatedTime) || Date.now()) } });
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
    if (!trade.tradeId) {
        if (!trade.orderId) return false;
        let fillTx = null;
        try {
            // 180d is the transactions-range cap; paginated inside getTransactionsRange.
            const txs = await oanda.getTransactionsRange(store, { days: 180, type: 'ORDER_FILL' });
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
            } catch (_) { /* order may have filled */ }
            return false;
        }
        const agg = logic.aggregateOandaFill(fillTx); // ALL closed legs, not [0]
        const opened = fillTx.tradeOpened || null;
        const tid = opened?.tradeID || agg.tradeIds[0] || null;
        trade.quantity = Math.abs(Number(opened?.units || fillTx.units || trade.quantity)) || trade.quantity;
        trade.entryPrice = agg.price || trade.entryPrice;
        trade.fees = agg.commission;
        const filledAt = agg.time || new Date();
        trade.filledAt = filledAt;
        trade.openedAt = filledAt; // fill time, not placement time (JRNL-20)
        trade.status = 'open';
        if (tid) trade.tradeId = String(tid);
        if (agg.closedUnits > 0 && agg.closedUnits < trade.quantity) {
            trade.remainingQuantity = trade.quantity - agg.closedUnits;
            trade.partialCloses = [{
                qty: agg.closedUnits, exitPrice: agg.price,
                pnl: logic.round(agg.realizedPL + agg.financing, 2), fees: 0,
                closedAt: filledAt, orderId: String(trade.orderId || ''), fillId: String(fillTx.id || ''),
            }];
        }
        trade.syncedAt = new Date();
        changed = true;
        if (!tid) { await trade.save(); return changed; }
    }

    const t = await oanda.getTrade(store, trade.tradeId);
    if (t.symbol) trade.symbol = t.symbol;
    // Current SL/TP cleared when venue reports none; initial frozen (JRNL-16).
    trade.stopLoss = t.stopLoss || 0;
    trade.takeProfit = t.takeProfit || 0;
    if (!(trade.initialStopLoss > 0) && trade.stopLoss > 0) trade.initialStopLoss = trade.stopLoss;
    if (!(trade.initialTakeProfit > 0) && trade.takeProfit > 0) trade.initialTakeProfit = trade.takeProfit;
    if (t.state === 'CLOSED') {
        const exitPrice = Number(t.averageClosePrice) || trade.exitPrice || Number(t.price) || trade.entryPrice;
        trade.exitPrice = exitPrice;
        // Closing commission: sum ORDER_FILL transactions that closed this trade.
        let closingCommission = 0;
        try {
            const txs = await oanda.getTransactionsRange(store, { days: 180, type: 'ORDER_FILL' });
            for (const tx of txs) {
                const agg = logic.aggregateOandaFill(tx);
                if ((tx.tradesClosed || []).some((c) => String(c.tradeID) === String(trade.tradeId))) {
                    closingCommission += agg.commission;
                }
            }
        } catch (_) { /* entry fees stand; warning below if unknown */ }
        trade.fees = logic.round((Number(trade.fees) || 0) + closingCommission, 2);
        trade.funding = logic.round(Number(t.financing) || 0, 2);
        trade.pnl = logic.round((Number(t.realizedPL) || 0) + (Number(t.financing) || 0) - closingCommission, 2);
        trade.closedAt = t.closeTime ? new Date(t.closeTime) : new Date();
        if (t.openTime) { trade.openedAt = new Date(t.openTime); trade.filledAt = trade.filledAt || new Date(t.openTime); }
        trade.status = 'closed';
        trade.remainingQuantity = 0;
        trade.closeReason = classifyClose({
            rawType: '', side: trade.side, exitPrice,
            stopLoss: trade.initialStopLoss || trade.stopLoss, takeProfit: trade.initialTakeProfit || trade.takeProfit,
        });
        changed = true;
        try { await charts.ensureChart(trade, 'exit'); } catch (_) {}
    } else if (t.state === 'OPEN') {
        trade.entryPrice = Number(t.price) || trade.entryPrice;
        if (t.initialUnits > 0) trade.quantity = t.initialUnits;
        if (t.currentUnits >= 0) trade.remainingQuantity = t.currentUnits;
        if (t.openTime && !trade.filledAt) { trade.filledAt = new Date(t.openTime); trade.openedAt = new Date(t.openTime); }
        trade.status = 'open';
        changed = true;
    }
    const risk = logic.initialRisk({ ...trade.toObject(), rate: trade.quoteToAccountRate });
    if (risk > 0) trade.initialRisk = risk;
    trade.rMultiple = logic.rMultipleFor(trade.toObject());
    if (changed) {
        trade.syncedAt = new Date();
        await trade.save();
    }
    return changed;
}

// ── Public API ─────────────────────────────────────────────────────────────

// ── Scanr demo terminal trades ────────────────────────────────────────────────
function demoCloseReason(reason) {
    return logic.normalizeCloseReason(reason) || 'manual'; // SL/TP, not sl_hit/tp_hit (JRNL-21)
}

async function syncDemoTrade(trade, { userId }) {
    const orderId = String(trade.orderId || '');
    if (!orderId) return false;
    const [pos, closedRows, order] = await Promise.all([
        DemoPosition.findOne({ userId, orderId }).lean(),
        DemoTrade.find({ userId, orderId }).sort({ closedAt: 1 }).lean(),
        DemoOrder.findOne({ userId, orderId }).lean(),
    ]);
    const agg = logic.aggregateDemoCloses(closedRows, pos); // all partials, not latest only
    if (pos) {
        const patch = {
            status: 'open',
            entryPrice: Number(pos.entryPrice) || Number(trade.entryPrice) || 0,
            quantity: Number(trade.quantity) || Number(pos.qty) || 0,
            remainingQuantity: Number(pos.qty) || 0,
            filledAt: trade.filledAt || pos.openedAt || new Date(),
            stopLoss: Number(pos.sl) || 0,
            takeProfit: Number(pos.tp) || 0,
            syncedAt: new Date(),
        };
        if (agg.qty > 0) { // partial closes recorded stepwise (JRNL-07/20)
            patch.partialCloses = agg.events;
            patch.pnl = agg.pnl;
            patch.fees = agg.fees;
            patch.exitPrice = round(agg.exitPrice);
        }
        freezeInitial(trade, patch);
        await JournalTrade.updateOne({ _id: trade._id, status: { $in: ['open', 'pending'] } }, { $set: patch });
        return true;
    }
    if (closedRows.length) {
        const first = closedRows[0];
        const patch = freezeInitial(trade, {
            status: 'closed',
            entryPrice: Number(first.entryPrice) || Number(trade.entryPrice) || 0,
            exitPrice: round(agg.exitPrice),
            quantity: Number(trade.quantity) || agg.qty,
            remainingQuantity: 0,
            pnl: agg.pnl,
            fees: agg.fees,
            partialCloses: agg.events,
            closedAt: agg.closedAt || new Date(),
            filledAt: trade.filledAt || first.openedAt || first.createdAt || new Date(),
            closeReason: agg.closeReason || 'manual',
            needsReview: false, syncWarning: '',
            syncedAt: new Date(),
        });
        await JournalTrade.updateOne({ _id: trade._id, status: { $in: ['open', 'pending'] } }, { $set: patch });
        return true;
    }
    if (!order && trade.status === 'pending') {
        // Missing demo order flags review instead of cancelling (JRNL-20): the
        // order may have filled and been cleaned up, or never existed.
        await JournalTrade.updateOne({ _id: trade._id, status: 'pending' }, {
            $set: { needsReview: true, syncWarning: 'Demo order not found; flagged for review instead of cancelling.', syncedAt: new Date() },
        }).catch(() => {});
        return true;
    }
    return false;
}

async function syncUserJournalBatch(userId, { symbol = '', after = null } = {}) {
    {
        const filter = { userId, status: { $in: ['open', 'pending'] }, source: 'terminal' };
        if (symbol && SYMBOL_RE.test(String(symbol).toUpperCase())) filter.symbol = String(symbol).toUpperCase();
        // Oldest-first cursor batches (JRNL-12): older entries reconcile first
        // and successive batches cover the whole backlog, not just newest 25.
        if (after) {
            filter.$or = [
                { openedAt: { $gt: after.openedAt } },
                { openedAt: after.openedAt, _id: { $gt: after.id } },
            ];
        }
        const trades = await JournalTrade.find(filter).sort({ openedAt: 1, _id: 1 }).limit(25);
        if (!trades.length) return { updated: [], count: 0, after: null };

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

        const bnSpot = liveTrades.filter((t) => t.exchange === 'binance' && t.market === 'spot' && (t.orderId || t.status === 'open'));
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

        const bySpot = liveTrades.filter((t) => t.exchange === 'bybit' && t.market === 'spot' && (t.orderId || t.status === 'open'));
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

        const last = trades[trades.length - 1];
        return { updated, count: trades.length, after: { openedAt: last.openedAt, id: last._id } };
    }
}

async function syncUserJournal(userId, { symbol = '' } = {}) {
    if (!userId) return { updated: [], skipped: true };
    if (running.has(userId)) return { updated: [], skipped: true };
    running.add(userId);
    try {
        const updated = [];
        let after = symbol ? null : (syncCursors.get(userId) || null);
        let exhausted = false;
        for (let batch = 0; batch < 20; batch += 1) { // up to 500 entries per pass
            const res = await syncUserJournalBatch(userId, { symbol, after });
            updated.push(...res.updated);
            if (res.count < 25) { exhausted = true; break; }
            after = res.after;
        }
        if (!symbol) {
            // Resume after the last processed entry next pass; wrap when done.
            if (exhausted) syncCursors.delete(userId);
            else if (after) syncCursors.set(userId, after);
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
    _test: { allocateClosingFills: logic.allocateClosingFills, demoCloseReason },
};
