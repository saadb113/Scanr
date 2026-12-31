'use strict';

// OANDA v20 REST client + adapter methods used by the forex mode.
// One OandaStore document per user (parallel to BinanceStore):
//   { accountId, apiToken (encrypted), practice, connected, currency, ... }
// The token is decrypted in the route/bot layer before calling these helpers,
// so this module only ever sees { accountId, apiToken, practice }.

const { FX_WEEK } = require('./instruments');
const { selfQuoteToAccountRate } = require('./utils/forexMath');

const HOSTS = {
    practice: {
        api: 'https://api-fxpractice.oanda.com',
        stream: 'https://stream-fxpractice.oanda.com',
    },
    live: {
        api: 'https://api-fxtrade.oanda.com',
        stream: 'https://stream-fxtrade.oanda.com',
    },
};

const GRANULARITY = {
    '1m': 'M1', '5m': 'M5', '15m': 'M15', '30m': 'M30',
    '1h': 'H1', '2h': 'H2', '3h': 'H3', '4h': 'H4', '6h': 'H6', '8h': 'H8', '12h': 'H12',
    '1d': 'D', '1D': 'D', '1w': 'W', '1W': 'W',
};
const GRANULARITY_MS = {
    M1: 60_000, M5: 300_000, M15: 900_000, M30: 1_800_000,
    H1: 3_600_000, H2: 7_200_000, H4: 14_400_000, D: 86_400_000, W: 604_800_000,
};

function base(store, kind = 'api') {
    return (store?.practice !== false ? HOSTS.practice : HOSTS.live)[kind];
}

function roundTo(value, decimals) {
    const n = Number(value);
    if (!Number.isFinite(n)) return null;
    return Number(n.toFixed(Math.max(0, Math.min(10, Number(decimals) || 0))));
}

function iso(ms) {
    return new Date(Number(ms)).toISOString();
}

function oandaError(data, status) {
    const fromList = Array.isArray(data?.errorList)
        ? data.errorList.map((e) => e.message || e.detail || e.reason || '').filter(Boolean).join('; ')
        : '';
    const msg = data?.errorMessage
        || data?.orderRejectTransaction?.rejectReason
        || data?.orderCancelTransaction?.reason
        || fromList
        || data?.error
        || `OANDA request failed (${status || 'network'})`;
    const err = new Error(String(msg));
    err.status = status || 0;
    err.oanda = data || null;
    return err;
}

async function request(store, method, path, { query, body, timeoutMs = 15000, rawUrl = null } = {}) {
    if (!store?.apiToken) throw new Error('OANDA is not connected.');
    let url = rawUrl || `${base(store, 'api')}${path}`;
    if (query) {
        const qs = new URLSearchParams();
        for (const [k, v] of Object.entries(query)) {
            if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
        }
        const text = qs.toString();
        if (text) url += (url.includes('?') ? '&' : '?') + text;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
        res = await fetch(url, {
            method,
            headers: {
                Authorization: `Bearer ${store.apiToken}`,
                'Content-Type': 'application/json',
                Accept: 'application/json',
                'Accept-Datetime-Format': 'RFC3339',
            },
            body: body !== undefined ? JSON.stringify(body) : undefined,
            signal: controller.signal,
        });
    } catch (e) {
        const err = new Error(e.name === 'AbortError' ? 'OANDA request timed out.' : 'Could not reach OANDA.');
        err.status = 0;
        throw err;
    } finally {
        clearTimeout(timer);
    }
    const text = await res.text().catch(() => '');
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) { data = { raw: text }; }
    if (!res.ok) throw oandaError(data, res.status);
    return data || {};
}

function accountPath(store, tail = '') {
    return `/v3/accounts/${encodeURIComponent(store.accountId)}${tail}`;
}

// ── Account / instruments ────────────────────────────────────────────────
async function getAccountSummary(store, { raw = false } = {}) {
    const data = await request(store, 'GET', accountPath(store, '/summary'));
    if (raw) return data;
    const a = data.account || {};
    const balance = Number(a.balance) || 0;
    const equity = Number(a.NAV ?? a.equity) || balance;
    return {
        accountId: a.id || store.accountId,
        currency: a.currency || 'USD',
        balance,
        equity,
        marginUsed: Number(a.marginUsed) || 0,
        marginAvailable: Number(a.marginAvailable) || 0,
        unrealizedPnl: Number(a.unrealizedPL) || 0,
        openTradeCount: Number(a.openTradeCount) || 0,
        openPositionCount: Number(a.openPositionCount) || 0,
        pendingOrderCount: Number(a.pendingOrderCount) || 0,
    };
}

async function getRawInstruments(store) {
    const data = await request(store, 'GET', accountPath(store, '/instruments'));
    return Array.isArray(data.instruments) ? data.instruments : [];
}

function normalizeOandaInstrument(raw, existing = null) {
    const symbol = String(raw?.name || '').toUpperCase();
    const [baseC, quoteC] = symbol.split('_');
    const precision = Number.isFinite(Number(raw?.displayPrecision)) ? Number(raw.displayPrecision) : 5;
    const pipLoc = Number(raw?.pipLocation);
    const pipSize = Number.isFinite(pipLoc) ? Number((10 ** pipLoc).toPrecision(8)) : (quoteC === 'JPY' ? 0.01 : 0.0001);
    const unitsPrecision = Number(raw?.tradeUnitsPrecision);
    const lotStep = Number.isFinite(unitsPrecision) && unitsPrecision > 0 ? 10 ** -unitsPrecision : 1;
    const marginRate = Number(raw?.marginRate) > 0 ? Number(raw.marginRate) : 0.02;
    const displayName = String(raw?.displayName || '').trim() || `${baseC}/${quoteC}`;
    return {
        symbol,
        assetClass: 'forex',
        venue: 'oanda',
        displaySymbol: displayName.includes('/') ? displayName : displayName.replace('_', '/'),
        base: baseC || '',
        quote: quoteC || '',
        pipSize,
        tickSize: 10 ** -precision,
        lotStep,
        minSize: Number(raw?.minimumTradeSize) > 0 ? Number(raw.minimumTradeSize) : 1,
        // Preserve the real contract size from the existing/seed instrument record
        // (XAU=100, XAG=5000, FX pair=100000) instead of overwriting it on every sync.
        // TERM-19: metals contract sizes are authoritative (XAU=100, XAG=5000) so a
        // previously poisoned stored row (100000) heals on the next sync instead of
        // being preserved forever; other instruments keep existing/seed value.
        contractSize: baseC === 'XAU' ? 100 : baseC === 'XAG' ? 5000
            : (Number(existing?.contractSize) > 0 ? Number(existing.contractSize) : 100000),
        maxLeverage: Math.max(1, Math.round(1 / marginRate)),
        marginRate,
        spreadPips: existing?.spreadPips != null ? Number(existing.spreadPips) : null,
        displayPrecision: precision,
        marketType: String(raw?.type || 'CURRENCY'),
        tradingSessions: existing?.tradingSessions || FX_WEEK,
        source: 'oanda',
        active: true,
    };
}

async function syncInstruments(store) {
    const { Instrument, getSeedInstrument } = (() => {
        // Lazy require avoids a models <-> oanda cycle if models grows imports.
        const models = require('./models');
        const inst = require('./instruments');
        return { Instrument: models.Instrument, getSeedInstrument: (sym) => inst.seedInstrumentFor(sym) };
    })();
    const rawList = await getRawInstruments(store);
    if (!rawList.length) return { synced: 0 };
    const symbols = [];
    for (const raw of rawList) {
        const symbol = String(raw?.name || '').toUpperCase();
        if (!symbol) continue;
        const existing = await Instrument.findOne({ symbol }).lean();
        const seed = getSeedInstrument(symbol);
        const mapped = normalizeOandaInstrument(raw, seed || existing); // TERM-19: seed metadata wins over a poisoned stored row
        if (mapped.spreadPips == null && seed?.spreadPips != null) mapped.spreadPips = seed.spreadPips;
        await Instrument.updateOne({ symbol }, { $set: mapped }, { upsert: true });
        symbols.push(symbol);
    }
    require('./instruments').clearInstrumentCache();
    return { synced: symbols.length, symbols };
}

// ── Pricing / candles ────────────────────────────────────────────────────
function normalizePrice(p, instrument = null) {
    // TERM-20: OANDA pricing returns bids[]/asks[]/closeoutBid/closeoutAsk, never
    // scalar bid/ask. Parse the real shape first; legacy scalar fields are only
    // the internal stream-caller shape. Closeout values are executable bid/ask
    // fallbacks, not just a mid.
    const posNum = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };
    const bid = posNum(p?.bids?.[0]?.price) ?? posNum(p?.closeoutBid) ?? posNum(p?.bid);
    const ask = posNum(p?.asks?.[0]?.price) ?? posNum(p?.closeoutAsk) ?? posNum(p?.ask);
    const price = bid != null && ask != null ? (bid + ask) / 2 : (bid ?? ask);
    const pip = Number(instrument?.pipSize) > 0 ? Number(instrument.pipSize) : 0.0001;
    const spread = bid != null && ask != null && ask >= bid ? ask - bid : null;
    return {
        symbol: String(p?.instrument || '').toUpperCase(),
        bid,
        ask,
        price,
        time: p?.time || new Date().toISOString(),
        tradeable: p?.tradeable !== false,
        status: p?.status || '',
        spread,
        spreadPips: spread != null ? spread / pip : null,
    };
}

// TERM-11: shared SL/TP validation. Caller rounds first (formatPrice), then this
// validates side + minimum distance against the EXECUTABLE reference (long exit
// = bid, short exit = ask; entry reference supplied by caller). No reference =
// reject, never skip.
function validateProtectionSide({ side, sl = 0, tp = 0, reference, tickSize = 0 }) {
    const raw = String(side || '').trim().toLowerCase();
    const isLong = raw === 'buy' || raw === 'long';
    const isShort = raw === 'sell' || raw === 'short';
    if (!isLong && !isShort) throw new Error('Protection validation requires side buy/long or sell/short.');
    const ref = Number(reference);
    if ((Number(sl) > 0 || Number(tp) > 0) && !(ref > 0)) {
        throw new Error('Cannot validate stop-loss/take-profit: no current executable price is available. Order not sent.');
    }
    const tick = Number(tickSize) > 0 ? Number(tickSize) : 0;
    const check = (value, label, isStop) => {
        const v = Number(value) || 0;
        if (!(v > 0)) return;
        const okSide = isLong ? (isStop ? v < ref : v > ref) : (isStop ? v > ref : v < ref);
        if (!okSide) throw new Error(`${label} must be ${isLong === isStop ? 'below' : 'above'} the current executable price (${ref}) after rounding.`);
        if (tick > 0 && Math.abs(v - ref) <= tick + 1e-12) throw new Error(`${label} is within one tick of the current price (${ref}) and would trigger immediately.`);
    };
    check(sl, 'Stop-loss', true);
    check(tp, 'Take-profit', false);
    if (Number(sl) > 0 && Number(tp) > 0 && (isLong ? !(Number(sl) < Number(tp)) : !(Number(sl) > Number(tp)))) {
        throw new Error('Stop-loss and take-profit are crossed for this position side.');
    }
}

async function getPricing(store, symbols) {
    const list = [...new Set((Array.isArray(symbols) ? symbols : [symbols]).map((s) => String(s || '').trim().toUpperCase()).filter(Boolean))];
    if (!list.length) return [];
    const { getInstrument } = require('./instruments');
    const out = [];
    for (let i = 0; i < list.length; i += 50) {
        const chunk = list.slice(i, i + 50);
        const data = await request(store, 'GET', accountPath(store, '/pricing'), { query: { instruments: chunk.join(',') } });
        for (const p of Array.isArray(data.prices) ? data.prices : []) {
            const inst = await getInstrument(p.instrument);
            out.push(normalizePrice(p, inst));
        }
    }
    return out;
}

async function getTicker(store, symbol) {
    const rows = await getPricing(store, symbol);
    const row = rows[0];
    if (!row || !Number.isFinite(row.price)) throw new Error(`No OANDA price for ${symbol}.`);
    return row;
}

function granularityFor(timeframe) {
    const raw = String(timeframe || '').trim();
    const g = GRANULARITY[raw] || GRANULARITY[raw.toLowerCase()];
    if (!g) throw new Error(`OANDA does not support the ${raw} timeframe. Use 1m, 5m, 15m, 30m, 1h, 2h, 4h, 1d or 1w.`);
    return g;
}

function parseCandles(data, priceMode = 'M') {
    const rows = Array.isArray(data?.candles) ? data.candles : [];
    const out = [];
    for (const c of rows) {
        const key = priceMode === 'B' ? 'bid' : priceMode === 'A' ? 'ask' : 'mid';
        const px = c?.[key] || c?.mid || c?.bid || c?.ask;
        if (!px) continue;
        const time = Date.parse(c.time);
        if (!Number.isFinite(time)) continue;
        out.push({
            time,
            open: Number(px.o),
            high: Number(px.h),
            low: Number(px.l),
            close: Number(px.c),
            volume: Number(c.volume) || 0,
            complete: c.complete !== false,
        });
    }
    return out;
}

async function fetchCandlesCount(store, symbol, granularity, count, priceMode = 'M') {
    const data = await request(store, 'GET', `/v3/instruments/${encodeURIComponent(symbol)}/candles`, {
        query: { granularity, count: Math.min(5000, Math.max(1, Number(count) || 1)), price: priceMode },
    });
    return parseCandles(data, priceMode);
}

// Binance-compatible live series: the last candle is always the in-progress
// bar. When OANDA's last candle is already complete (market closed/weekend),
// append a synthetic flat bar so callers that slice(0,-1) still work.
async function getCandles(store, symbol, timeframe, limit = 500) {
    const g = granularityFor(timeframe);
    const want = Math.max(2, Math.min(5000, Number(limit) || 500));
    let rows = await fetchCandlesCount(store, symbol, g, want + 1, 'M');
    if (rows.length && rows[rows.length - 1].complete) {
        const last = rows[rows.length - 1];
        rows.push({
            time: last.time + (GRANULARITY_MS[g] || 0),
            open: last.close, high: last.close, low: last.close, close: last.close,
            volume: 0, complete: false, synthetic: true,
        });
    }
    rows = rows.slice(-want);
    return rows.map(({ time, open, high, low, close, volume }) => ({ time, open, high, low, close, volume }));
}

// Historical (closed-only by default) range for backtests. OANDA allows at most
// 5000 candles per request; windows are capped at 4500 bars and stitched.
async function fetchCandlesRange(store, { symbol, timeframe, fromMs, toMs, maxBars = 20000, price = 'M' }) {
    const g = granularityFor(timeframe);
    const stepMs = GRANULARITY_MS[g] || 300_000;
    const start = Math.max(0, Number(fromMs));
    const end = Math.min(Number(toMs) || Date.now(), Date.now() + 60_000);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new Error('Choose a valid OANDA candle range.');
    const out = [];
    const seen = new Set();
    const windowMs = stepMs * 4500;
    let cursor = start;
    let guard = 0;
    while (cursor < end && out.length < maxBars && guard < 400) {
        guard += 1;
        const windowEnd = Math.min(end, cursor + windowMs);
        let data;
        try {
            data = await request(store, 'GET', `/v3/instruments/${encodeURIComponent(symbol)}/candles`, {
                query: { granularity: g, from: iso(cursor), to: iso(windowEnd), price },
            });
        } catch (e) {
            // A window with no candles can come back as an empty result; treat
            // 400 "no candles" softly only if it doesn't mention instrument.
            if (e.status === 400 && /no candles|no data/i.test(e.message)) data = { candles: [] };
            else throw e;
        }
        const rows = parseCandles(data, price).filter((c) => c.complete);
        for (const c of rows) {
            if (c.time < start || c.time > end) continue;
            if (seen.has(c.time)) continue;
            seen.add(c.time);
            out.push(c);
            if (out.length >= maxBars) break;
        }
        if (rows.length < 4500 && windowEnd >= end) break;
        cursor = windowEnd + 1;
    }
    out.sort((a, b) => a.time - b.time);
    return out.map(({ time, open, high, low, close, volume }) => ({ time, open, high, low, close, volume }));
}

// ── Broker adapter ───────────────────────────────────────────────────────
async function getOpenTradesRaw(store) {
    const data = await request(store, 'GET', accountPath(store, '/openTrades'));
    return Array.isArray(data.trades) ? data.trades : [];
}

async function getOpenOrdersRaw(store) {
    const data = await request(store, 'GET', accountPath(store, '/pendingOrders'));
    return Array.isArray(data.orders) ? data.orders : [];
}

async function getPositions(store) {
    const trades = await getOpenTradesRaw(store);
    const symbols = [...new Set(trades.map((t) => t.instrument).filter(Boolean))];
    const pricing = symbols.length ? await getPricing(store, symbols).catch(() => []) : [];
    return groupOpenTrades(store, trades, pricing);
}

function groupOpenTrades(store, trades, pricing = []) {
    const priceBy = new Map(pricing.map((p) => [p.symbol, p]));
    const groups = new Map();
    for (const t of trades || []) {
        const signed = Number(t.currentUnits ?? t.initialUnits) || 0;
        if (!signed) continue;
        const side = signed > 0 ? 'Buy' : 'Sell';
        const key = `${t.instrument}|${side}`;
        let g = groups.get(key);
        if (!g) {
            g = {
                symbol: t.instrument,
                side,
                size: 0,
                weightedPrice: 0,
                entryPrice: Number(t.price) || 0,
                unrealisedPnl: 0,
                marginUsed: 0,
                stopLoss: 0,
                takeProfit: 0,
                slValues: new Set(),
                tpValues: new Set(),
                slMissing: 0,
                tpMissing: 0,
                tradeIDs: [],
                openedAt: null,
            };
            groups.set(key, g);
        }
        const abs = Math.abs(signed);
        g.size += abs;
        g.weightedPrice += abs * (Number(t.price) || 0);
        g.unrealisedPnl += Number(t.unrealizedPL) || 0;
        g.marginUsed += Number(t.marginUsed) || 0;
        g.tradeIDs.push(String(t.id));
        if (g.openedAt == null && t.openTime) g.openedAt = t.openTime;
        const sl = Number(t.stopLossOrder?.price);
        const tp = Number(t.takeProfitOrder?.price);
        // DASH-26: track every trade's protection — first-trade SL/TP must
        // not be displayed as if it covered the whole group.
        if (Number.isFinite(sl) && sl > 0) { g.slValues.add(sl); if (g.stopLoss === 0) g.stopLoss = sl; } else g.slMissing += 1;
        if (Number.isFinite(tp) && tp > 0) { g.tpValues.add(tp); if (g.takeProfit === 0) g.takeProfit = tp; } else g.tpMissing += 1;
    }
    return [...groups.values()].map((g) => {
        const p = priceBy.get(g.symbol);
        // DASH-26: pricing failure is stale/unknown — never invent mark=entry
        // (which paired real PnL with a fake 0.00% move).
        const pricingStale = !(Number(p?.price) > 0);
        const mark = pricingStale ? null : Number(p.price);
        const entry = g.size > 0 ? g.weightedPrice / g.size : 0;
        const [base, quote] = String(g.symbol || '').split('_');
        // TERM-38: chart PnL-at-level conversion. Null for crosses needing a
        // third-currency rate; never invent 1.
        const quoteToAccountRate = selfQuoteToAccountRate({
            base, quote, accountCurrency: store?.currency || 'USD', price: mark ?? entry,
        });
        const leverage = 1; // not meaningful for OANDA spot FX; exposed as 1 by default
        return {
            symbol: g.symbol,
            side: g.side,
            size: g.size,
            entryPrice: entry,
            avgPrice: entry,
            markPrice: mark,
            bid: p?.bid ?? null,
            ask: p?.ask ?? null,
            unrealizedPnl: g.unrealisedPnl,
            unrealisedPnl: g.unrealisedPnl,
            unrealizedPL: g.unrealisedPnl,
            marginUsed: g.marginUsed,
            quoteToAccountRate,
            positionValue: mark != null ? g.size * mark : null,
            pricingStale,
            leverage,
            stopLoss: g.stopLoss,
            takeProfit: g.takeProfit,
            stopLossMixed: g.slValues.size > 1 || (g.slValues.size >= 1 && g.slMissing > 0),
            takeProfitMixed: g.tpValues.size > 1 || (g.tpValues.size >= 1 && g.tpMissing > 0),
            stopLossValues: [...g.slValues],
            takeProfitValues: [...g.tpValues],
            tradeIDs: g.tradeIDs,
            assetClass: 'forex',
            exchange: 'oanda',
            venue: store?.practice !== false ? 'practice' : 'live',
        };
    });
}

// TERM-54: dependent protection orders (attached SL/TP/trailing) are not
// pending entries — classify them so the UI labels them and the generic
// cancel path cannot strip protection unknowingly.
const DEPENDENT_ORDER_TYPES = new Set(['STOP_LOSS', 'TAKE_PROFIT', 'TRAILING_STOP_LOSS', 'GUARANTEED_STOP_LOSS']);
function classifyOandaOrder(o) {
    const type = String(o?.type || '').toUpperCase();
    const isProtection = DEPENDENT_ORDER_TYPES.has(type) || Boolean(o?.tradeID && !o?.units);
    return { type, isProtection, kind: isProtection ? 'protection' : 'entry' };
}

async function getOpenOrders(store) {
    const orders = await getOpenOrdersRaw(store);
    return orders.map((o) => {
        const units = Number(o.units) || 0;
        const { type, isProtection, kind } = classifyOandaOrder(o);
        const depPrice = Number(o.price) || 0;
        return {
            orderId: String(o.id),
            id: String(o.id),
            symbol: o.instrument,
            // Dependent orders carry no units; side is unknown here, never
            // invented as Sell.
            side: units > 0 ? 'Buy' : units < 0 ? 'Sell' : '',
            orderType: type.replace('_ORDER', ''),
            kind,
            isProtection,
            tradeID: o.tradeID ? String(o.tradeID) : null,
            price: depPrice,
            distance: Number(o.distance) || 0,
            qty: Math.abs(units),
            units: Math.abs(units),
            signedUnits: units,
            stopLoss: isProtection && type.includes('STOP') ? depPrice : (Number(o.stopLossOnFill?.price) || 0),
            takeProfit: isProtection && type === 'TAKE_PROFIT' ? depPrice : (Number(o.takeProfitOnFill?.price) || 0),
            orderStatus: o.state || 'PENDING',
            clientOrderId: String(o.clientExtensions?.id || ''),
            clientExtensions: o.clientExtensions || null,
            createdTime: o.createTime ? Date.parse(o.createTime) : null,
            assetClass: 'forex',
        };
    });
}

function rejectTransactions(data) {
    const out = [];
    for (const [key, value] of Object.entries(data || {})) {
        if (/RejectTransaction$/.test(key) && value) out.push({ key, value });
    }
    return out;
}
function isProtectionRejectKey(key) {
    return /stopLoss|takeProfit|trailingStop|guaranteedStop/i.test(key);
}
function orderFillError(data) {
    // TERM-49: long/short close rejects and every other *RejectTransaction are
    // failures, not silent success. Protection-on-fill rejects are handled by
    // parseFillResult as an explicit partial failure (the fill still happened),
    // so they are not thrown away here.
    for (const { key, value } of rejectTransactions(data)) {
        if (isProtectionRejectKey(key)) continue;
        throw oandaError({ errorMessage: value.reason || value.rejectReason || `OANDA rejected the order (${key}).` }, 400);
    }
    const cancels = ['orderCancelTransaction', 'longOrderCancelTransaction', 'shortOrderCancelTransaction']
        .map((k) => data?.[k]).filter(Boolean);
    const hasFill = Boolean(data?.orderFillTransaction || data?.longOrderFillTransaction || data?.shortOrderFillTransaction);
    if (cancels.length && !hasFill) {
        throw oandaError({ errorMessage: cancels[0].reason || 'OANDA cancelled the order.' }, 400);
    }
    if (data?.errorMessage || Array.isArray(data?.errorList)) throw oandaError(data, 400);
}

function parseFillResult(data, { fallbackPrice = 0, fallbackUnits = 0 } = {}) {
    const create = data?.orderCreateTransaction || data?.longOrderCreateTransaction || data?.shortOrderCreateTransaction || {};
    // TERM-49: position close returns long/short fill transactions, not the
    // generic one. Aggregate every fill present (hedge close can return both).
    const fills = [data?.orderFillTransaction, data?.longOrderFillTransaction, data?.shortOrderFillTransaction].filter(Boolean);
    const protectionRejects = rejectTransactions(data).filter(({ key }) => isProtectionRejectKey(key));
    if (fills.length) {
        let units = 0; let notional = 0; let pnl = 0; let commission = 0; let financing = 0;
        const tradesClosed = []; let tradeReduced = null; let opened = null;
        for (const fill of fills) {
            const u = Math.abs(Number(fill.units) || 0);
            units += u;
            notional += u * (Number(fill.price) || 0);
            pnl += Number(fill.pl) || 0;
            commission += Number(fill.commission) || 0;
            financing += Number(fill.financing) || 0;
            if (Array.isArray(fill.tradesClosed)) tradesClosed.push(...fill.tradesClosed);
            if (fill.tradeReduced) tradeReduced = fill.tradeReduced;
            if (fill.tradeOpened) opened = fill.tradeOpened;
        }
        const first = fills[0];
        const tradeId = opened?.tradeID || tradesClosed[0]?.tradeID || tradeReduced?.tradeID || null;
        const protectionFailed = protectionRejects.length > 0;
        return {
            status: protectionFailed ? 'FILLED_PROTECTION_REJECTED' : 'FILLED',
            orderId: String(first.orderID || create.id || ''),
            transactionId: String(first.id || ''),
            tradeId: tradeId ? String(tradeId) : null,
            price: units > 0 && notional > 0 ? notional / units : (Number(first.price) || Number(fallbackPrice) || 0),
            units: units || Math.abs(Number(fallbackUnits) || 0),
            pnl, commission, financing,
            balance: Number(first.accountBalance) || null,
            time: first.time || create.time || new Date().toISOString(),
            tradeOpened: opened,
            tradesClosed: tradesClosed.length ? tradesClosed : null,
            tradeReduced,
            filled: true,
            protectionFailed,
            protectionRejects: protectionRejects.map(({ key, value }) => ({ key, reason: value.reason || value.rejectReason || '' })),
            raw: data,
        };
    }
    // Pending limit order (accepted, not filled yet).
    const orderId = create.id || data?.orderCreateTransaction?.id;
    return {
        status: String(create.type || '').includes('LIMIT') || create.price ? 'PENDING' : 'ACCEPTED',
        orderId: orderId ? String(orderId) : '',
        transactionId: create.id ? String(create.id) : '',
        tradeId: null,
        price: Number(create.price) || Number(fallbackPrice) || 0,
        units: Math.abs(Number(create.units) || Number(fallbackUnits) || 0),
        pnl: 0,
        filled: false,
        protectionFailed: protectionRejects.length > 0,
        protectionRejects: protectionRejects.map(({ key, value }) => ({ key, reason: value.reason || value.rejectReason || '' })),
        time: create.time || new Date().toISOString(),
        raw: data,
    };
}

// BOT-67: price precision must match the instrument (XAU 2dp, XAG/JPY 3dp,
// most FX 5dp). Defaulting to 5dp when the instrument lookup failed made
// OANDA reject metals TP/SL orders while market orders succeeded, leaving
// positions unprotected — infer from the symbol instead.
function inferredDecimals(symbol) {
    const sym = String(symbol || '').toUpperCase();
    if (/^XAU_/.test(sym)) return 2;
    if (/^XAG_/.test(sym) || /_JPY$/.test(sym)) return 3;
    return 5;
}
function formatPrice(value, instrument, symbol = '') {
    const known = Number(instrument?.displayPrecision);
    const decimals = Number.isFinite(known) && instrument?.displayPrecision != null
        ? known
        : inferredDecimals(symbol || instrument?.name || instrument?.symbol || '');
    return Number(value).toFixed(Math.max(0, Math.min(10, decimals)));
}

async function placeOrder(store, { symbol, side, type = 'MARKET', units, price = null, sl = null, tp = null, instrument = null, reduceOnly = false, clientOrderId = '', priceBound = null, referencePrice = null, triggerCondition = null }) {
    // Fail closed on unknown side/type: never coerce a typo into a BUY or MARKET order.
    const rawSide = String(side == null ? '' : side).trim().toLowerCase();
    const dir = rawSide === 'buy' || rawSide === 'long' ? 1 : rawSide === 'sell' || rawSide === 'short' ? -1 : 0;
    if (!dir) throw new Error(`Unknown OANDA order side "${side}" — expected buy or sell.`);
    const signed = dir * Math.abs(Number(units) || 0);
    if (!(Math.abs(signed) > 0)) throw new Error('OANDA order units must be greater than zero.');
    const rawType = String(type == null ? '' : type).trim().toUpperCase();
    if (rawType !== 'MARKET' && rawType !== 'LIMIT' && rawType !== 'STOP') {
        throw new Error(`Unknown OANDA order type "${type}" — expected MARKET, LIMIT or STOP.`);
    }
    const orderType = rawType;
    const order = {
        type: orderType,
        instrument: symbol,
        units: String(signed),
        timeInForce: orderType === 'MARKET' ? 'FOK' : 'GTC',
        // REDUCE_ONLY exits can only close an existing opposite position; they can
        // never open a new position or flip an existing one.
        positionFill: reduceOnly ? 'REDUCE_ONLY' : 'DEFAULT',
    };
    // Deterministic client extension so a retried order can be recognised by OANDA
    // and reconciled by the engine instead of creating a second order.
    const cid = clientOrderId ? String(clientOrderId).replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 128) : '';
    if (cid) order.clientExtensions = { id: cid };
    if (orderType === 'LIMIT' || orderType === 'STOP') {
        if (!(Number(price) > 0)) throw new Error(orderType === 'STOP' ? 'Stop price is required.' : 'Limit price is required.');
        order.price = formatPrice(price, instrument, symbol);
        // DCA-51: explicit trigger side so the effective stop matches the
        // configured level (sell stop triggers on BID, buy stop on ASK)
        // instead of the venue default shifting it by the spread.
        const tc = String(triggerCondition || (orderType === 'STOP' ? (dir < 0 ? 'BID' : 'ASK') : '')).toUpperCase();
        if (tc) {
            if (!['BID', 'ASK', 'MID', 'DEFAULT', 'INVERSE'].includes(tc)) throw new Error(`Unknown OANDA triggerCondition "${triggerCondition}".`);
            order.triggerCondition = tc;
        }
    }
    // TERM-11: round first, then validate side/distance vs the reference (order
    // price for limit/stop, executable quote for market when supplied).
    const roundedSl = Number(sl) > 0 ? Number(formatPrice(sl, instrument, symbol)) : 0;
    const roundedTp = Number(tp) > 0 ? Number(formatPrice(tp, instrument, symbol)) : 0;
    const validationRef = orderType === 'MARKET' ? Number(referencePrice) : Number(price);
    if ((roundedSl > 0 || roundedTp > 0) && validationRef > 0) {
        validateProtectionSide({
            side, sl: roundedSl, tp: roundedTp, reference: validationRef,
            tickSize: Number(instrument?.tickSize) > 0 ? Number(instrument.tickSize) : 10 ** -inferredDecimals(symbol),
        });
    }
    if (roundedSl > 0) order.stopLossOnFill = { price: formatPrice(roundedSl, instrument, symbol), timeInForce: 'GTC' };
    if (roundedTp > 0) order.takeProfitOnFill = { price: formatPrice(roundedTp, instrument, symbol), timeInForce: 'GTC' };
    // TERM-07: bound market-order slippage when the caller supplies a bound
    // computed from a fresh executable quote.
    if (orderType === 'MARKET' && Number(priceBound) > 0) {
        order.priceBound = formatPrice(priceBound, instrument, symbol);
    }
    const data = await request(store, 'POST', accountPath(store, '/orders'), { body: { order } });
    orderFillError(data);
    const parsed = parseFillResult(data, { fallbackPrice: price, fallbackUnits: Math.abs(signed) });
    if (parsed.status === 'ACCEPTED') throw new Error('OANDA did not accept the order.');
    return parsed;
}

async function getOrder(store, orderId) {
    const data = await request(store, 'GET', accountPath(store, `/orders/${encodeURIComponent(orderId)}`));
    if (data.order) return data.order;
    const missing = new Error(`Order not found ${orderId}`);
    missing.status = 404;
    missing.orderMissing = true;
    throw missing;
}

// OANDA stops returning a filled/cancelled order from GET /orders/{id} shortly after it
// completes. Scan transaction history — by default with NO age window, and through
// every page — so an order that filled while the bot was down for hours is still found.
// Returns a typed outcome so callers never mistake "could not tell" for "never existed":
//   { outcome: 'filled', fill } | { outcome: 'cancelled', transaction } | { outcome: 'unknown', truncated }
async function findOrderOutcome(store, orderId, { minutes = null, maxPages = 40 } = {}) {
    const id = String(orderId || '');
    if (!id) return { outcome: 'unknown', truncated: false };
    const to = new Date();
    // Full history by default. OANDA retains transactions for years; a bounded
    // window here is exactly what used to re-arm already-filled safety orders.
    const from = minutes != null
        ? new Date(to.getTime() - Math.max(1, Math.min(10 * 365 * 24 * 60, Number(minutes) || 30)) * 60000)
        : new Date(Date.UTC(2010, 0, 1));
    const loadType = async (type) => {
        const data = await request(store, 'GET', accountPath(store, '/transactions'), {
            query: { from: iso(from.getTime()), to: iso(to.getTime()), type, pageSize: 1000 },
        });
        let rows = Array.isArray(data.transactions) ? data.transactions : [];
        const pages = Array.isArray(data.pages) ? data.pages : [];
        let walked = 0;
        for (const pageUrl of pages) {
            if (walked >= maxPages) break;
            walked += 1;
            const page = await request(store, 'GET', '', { rawUrl: pageUrl });
            if (Array.isArray(page.transactions)) rows = rows.concat(page.transactions);
        }
        return { rows, truncated: pages.length > maxPages };
    };
    const fills = await loadType('ORDER_FILL');
    const fill = fills.rows.find((t) => t && t.type === 'ORDER_FILL' && String(t.orderID || '') === id);
    if (fill) return { outcome: 'filled', fill, truncated: false };
    const cancels = await loadType('ORDER_CANCEL');
    const cancel = cancels.rows.find((t) => t && t.type === 'ORDER_CANCEL' && String(t.orderID || '') === id);
    if (cancel) return { outcome: 'cancelled', transaction: cancel, truncated: false };
    return { outcome: 'unknown', truncated: Boolean(fills.truncated || cancels.truncated) };
}

// Backwards-compatible helper: the fill transaction, or null if none was found.
async function findOrderFill(store, orderId, opts = {}) {
    const result = await findOrderOutcome(store, orderId, opts);
    return result.outcome === 'filled' ? result.fill : null;
}

// BOT-02: find the ORDER_FILL placed with a deterministic client order id.
// Used to adopt a filled order after a timeout instead of placing a second one.
// `since` bounds the scan (defaults to the start of the current year) so a
// reconciliation lookup never walks years of transactions.
async function findFillByClientOrderId(store, clientOrderId, { since = null, maxPages = 60 } = {}) {
    const cid = String(clientOrderId || '');
    if (!cid) return null;
    const to = new Date();
    const fromMs = since ? new Date(since).getTime() - 120000 : Date.UTC(new Date().getUTCFullYear(), 0, 1);
    const from = new Date(Math.min(fromMs, to.getTime() - 60000));
    const data = await request(store, 'GET', accountPath(store, '/transactions'), {
        query: { from: iso(from.getTime()), to: iso(to.getTime()), type: 'ORDER_FILL', pageSize: 1000 },
    });
    let rows = Array.isArray(data.transactions) ? data.transactions : [];
    const pages = Array.isArray(data.pages) ? data.pages : [];
    let walked = 0;
    for (const pageUrl of pages) {
        if (walked >= maxPages) break;
        walked += 1;
        const page = await request(store, 'GET', '', { rawUrl: pageUrl });
        if (Array.isArray(page.transactions)) rows = rows.concat(page.transactions);
    }
    return rows.find((t) => t && t.type === 'ORDER_FILL' && (
        String(t.clientOrderID || t.clientExtensions?.id || '') === cid
    )) || null;
}

// Find an order OANDA is still holding by its client extension id.
async function findOpenOrderByClientId(store, clientOrderId) {
    const cid = String(clientOrderId || '').replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 128);
    if (!cid) return null;
    const rows = await getOpenOrders(store);
    return (rows || []).find((o) => String(o?.clientExtensions?.id || o?.clientOrderId || '') === cid) || null;
}

async function cancelOrder(store, orderId, { confirmProtection = false } = {}) {
    // TERM-54: generic cancel must not strip dependent protection. The
    // order is fetched and classified first; protection requires explicit
    // confirmation. A fetch failure fails closed (no blind cancel).
    if (!confirmProtection) {
        const existingData = await request(store, 'GET', accountPath(store, `/orders/${encodeURIComponent(orderId)}`));
        const existing = existingData?.order;
        if (existing && classifyOandaOrder(existing).isProtection) {
            const e = new Error(`Order ${orderId} is dependent ${String(existing.type || 'protection')} protection for trade ${existing.tradeID || '?'} — cancelling it would strip the position's protection. Confirm explicitly to cancel protection.`);
            e.code = 'PROTECTION_CANCEL_CONFIRMATION_REQUIRED';
            e.isProtection = true;
            throw e;
        }
    }
    const data = await request(store, 'PUT', accountPath(store, `/orders/${encodeURIComponent(orderId)}/cancel`));
    if (data?.orderCancelRejectTransaction) throw oandaError({ errorMessage: data.orderCancelRejectTransaction.reason || 'Cancel rejected.' }, 400);
    return { ok: true, orderId: String(orderId) };
}

// TERM-15: OANDA replace-order (amend). The replacement is a full order spec, so
// every carry-over field of the existing order is preserved (clientExtensions,
// priceBound, timeInForce/gtdTime, triggerCondition, attached SL/TP…), and any
// new price is formatted to the instrument's precision (not sent raw). A
// successful replace returns orderCancelTransaction(reason REPLACED) +
// orderCreateTransaction — that is success, not a cancel error; only a reject
// transaction / error payload is a failure.
async function amendOrder(store, orderId, { price, units } = {}) {
    const existingData = await request(store, 'GET', accountPath(store, `/orders/${encodeURIComponent(orderId)}`));
    const existing = existingData.order;
    if (!existing) throw new Error('OANDA order not found.');
    // TERM-54: dependent protection is edited via setTradeProtection, never
    // through the entry amend path.
    if (classifyOandaOrder(existing).isProtection) {
        throw new Error(`Order ${orderId} is dependent ${String(existing.type || 'protection')} protection — edit it via the protection editor, not order amend.`);
    }
    const inst = await require('./instruments').getInstrument(existing.instrument);

    const next = {
        type: existing.type,
        instrument: existing.instrument,
        units: existing.units,
        timeInForce: existing.timeInForce || 'GTC',
        positionFill: existing.positionFill && existing.positionFill !== 'POSITION_DEFAULT' ? existing.positionFill : 'DEFAULT',
    };
    const CARRY_FIELDS = [
        'priceBound', 'triggerCondition', 'gtdTime', 'clientExtensions', 'tradeID',
        'stopLossOnFill', 'takeProfitOnFill', 'trailingStopLossOnFill', 'guaranteedStopLossOnFill',
        'price', 'distance',
    ];
    for (const key of CARRY_FIELDS) {
        if (existing[key] !== undefined && existing[key] !== null) next[key] = existing[key];
    }
    if (existing.price != null) next.price = formatPrice(existing.price, inst, existing.instrument);

    if (price !== undefined && price !== null && price !== '') {
        const px = Number(price);
        if (!Number.isFinite(px) || px <= 0) throw new Error('Order price must be a positive number.');
        next.price = formatPrice(px, inst, existing.instrument);
    }
    if (units !== undefined && units !== null && units !== '') {
        const u = Number(units);
        if (!Number.isFinite(u) || u <= 0 || !Number.isInteger(u)) throw new Error('Order units must be a whole number greater than zero.');
        const sign = Number(existing.units) < 0 ? -1 : 1;
        next.units = String(sign * Math.abs(Math.round(u)));
    }
    if (!next.price && (String(existing.type).includes('LIMIT') || String(existing.type).includes('STOP'))) {
        throw new Error('A limit/stop price is required.');
    }
    // TERM-11: carried SL/TP must stay on the correct side of the effective
    // (possibly amended) order price; amending across them is rejected here,
    // not left for the venue to reject/trigger.
    if (next.price && (next.stopLossOnFill?.price || next.takeProfitOnFill?.price)) {
        validateProtectionSide({
            side: Number(next.units) < 0 ? 'sell' : 'buy',
            sl: Number(next.stopLossOnFill?.price) || 0,
            tp: Number(next.takeProfitOnFill?.price) || 0,
            reference: Number(next.price),
            tickSize: Number(inst?.tickSize) > 0 ? Number(inst.tickSize) : 10 ** -inferredDecimals(existing.instrument),
        });
    }

    // TERM-52: exact original spec, captured before any mutation, so a
    // replace that cancels the original then rejects can be restored.
    const originalSpec = JSON.parse(JSON.stringify(next));
    if (existing.price != null) originalSpec.price = formatPrice(existing.price, inst, existing.instrument);
    originalSpec.units = existing.units;
    let data;
    try {
        data = await request(store, 'PUT', accountPath(store, `/orders/${encodeURIComponent(orderId)}`), { body: { order: next } });
    } catch (putError) {
        data = { __putError: putError };
    }
    const replaceFailed = Boolean(data?.__putError || data?.orderRejectTransaction || data?.errorMessage || Array.isArray(data?.errorList)
        || (!data?.orderCreateTransaction && data?.orderCancelTransaction));
    if (replaceFailed) {
        const reason = data.__putError?.message
            || data.orderRejectTransaction?.rejectReason
            || data.errorMessage
            || data.orderCancelTransaction?.reason
            || 'OANDA rejected the order replacement.';
        // Did the original survive? Only restore if it is actually gone —
        // re-posting a live original would duplicate the pending order.
        let originalAlive = false;
        try {
            const check = await request(store, 'GET', accountPath(store, `/orders/${encodeURIComponent(orderId)}`));
            originalAlive = String(check?.order?.state || '').toUpperCase() === 'PENDING';
        } catch (_) { originalAlive = false; }
        if (originalAlive) {
            throw oandaError({ errorMessage: `${reason} The original order is still live and unchanged.` }, 400);
        }
        try {
            const restored = await request(store, 'POST', accountPath(store, '/orders'), { body: { order: originalSpec } });
            if (restored?.orderRejectTransaction || restored?.errorMessage) {
                throw new Error(restored.orderRejectTransaction?.rejectReason || restored.errorMessage);
            }
            const restoredId = restored?.orderCreateTransaction?.id || restored?.orderCreateTransaction?.orderID || '';
            const e = oandaError({ errorMessage: `${reason} The original pending order was restored${restoredId ? ` as order ${restoredId}` : ''} with its original price, units and on-fill protection.` }, 400);
            e.restored = true; e.restoredOrderId = String(restoredId || '');
            throw e;
        } catch (restoreError) {
            if (restoreError.restored) throw restoreError;
            const e = oandaError({
                errorMessage: `${reason} CRITICAL: the original pending order could not be restored (${restoreError.message}). Original parameters: ${JSON.stringify(originalSpec)} — re-place it manually if still wanted.`,
            }, 400);
            e.restored = false; e.originalSpec = originalSpec;
            throw e;
        }
    }
    // A replace is successful when the replacement order was created. A cancel
    // transaction with reason REPLACED is the old order being taken off the book.
    if (data?.orderRejectTransaction) {
        throw oandaError({ errorMessage: data.orderRejectTransaction.rejectReason || 'OANDA rejected the order replacement.' }, 400);
    }
    if (data?.errorMessage || Array.isArray(data?.errorList)) throw oandaError(data, 400);
    const created = data?.orderCreateTransaction || null;
    if (!created && data?.orderCancelTransaction) {
        throw oandaError({ errorMessage: data.orderCancelTransaction.reason || 'OANDA cancelled the order.' }, 400);
    }
    return {
        ok: true,
        orderId: String(created?.id || created?.orderID || data?.orderCreateTransaction?.orderID || data?.orderFillTransaction?.orderID || orderId),
        replaced: Boolean(data?.orderCancelTransaction),
        units: next.units,
        price: next.price != null ? Number(next.price) : null,
    };
}

async function closeTrade(store, tradeId, units = 'ALL') {
    // TERM-50: strict units — 'ALL' or a positive whole number, never abs()/NaN.
    const closeUnits = units === 'ALL' || units === '' || units == null ? 'ALL' : Number(units);
    if (closeUnits !== 'ALL' && (!Number.isInteger(closeUnits) || closeUnits <= 0)) {
        throw new Error('Close units must be ALL or a positive whole number.');
    }
    const data = await request(store, 'PUT', accountPath(store, `/trades/${encodeURIComponent(tradeId)}/close`), {
        body: { units: String(closeUnits) },
    });
    orderFillError(data);
    const parsed = parseFillResult(data);
    // TERM-49: no fill transaction = outcome unknown, never closed:true with zeros.
    if (!parsed.filled) throw new Error('OANDA did not confirm the trade close (no fill transaction returned). Check the position before retrying.');
    const closedRow = parsed.tradesClosed?.[0] || parsed.tradeReduced || null;
    return {
        closed: true,
        price: parsed.price,
        pnl: closedRow ? (Number(closedRow.realizedPL) || parsed.pnl) : parsed.pnl,
        units: Math.abs(Number(closedRow?.units || parsed.units) || 0),
        orderId: parsed.orderId,
        closedAt: parsed.time,
        raw: parsed.raw,
    };
}

async function closePosition(store, symbol, { side = '', units = 'ALL' } = {}) {
    const sym = String(symbol || '').trim().toUpperCase();
    if (!sym) throw new Error('Symbol is required.');
    // TERM-50: strict units and side existence. The payload must never include
    // a non-existent side, and a partial close never exceeds the leg it targets.
    const closeUnits = units === 'ALL' || units === '' || units == null ? 'ALL' : Number(units);
    if (closeUnits !== 'ALL' && (!Number.isInteger(closeUnits) || closeUnits <= 0)) {
        throw new Error('Close units must be ALL or a positive whole number.');
    }
    const open = (await getOpenTradesRaw(store)).filter((t) => String(t.instrument).toUpperCase() === sym && Number(t.currentUnits ?? t.initialUnits) !== 0);
    const longUnits = open.filter((t) => Number(t.currentUnits ?? t.initialUnits) > 0)
        .reduce((sum, t) => sum + Math.abs(Number(t.currentUnits ?? t.initialUnits)), 0);
    const shortUnits = open.filter((t) => Number(t.currentUnits ?? t.initialUnits) < 0)
        .reduce((sum, t) => sum + Math.abs(Number(t.currentUnits ?? t.initialUnits)), 0);
    let key; let legUnits;
    if (side) {
        const rawSide = String(side).trim().toLowerCase();
        if (rawSide === 'buy' || rawSide === 'long') { key = 'longUnits'; legUnits = longUnits; }
        else if (rawSide === 'sell' || rawSide === 'short') { key = 'shortUnits'; legUnits = shortUnits; }
        else throw new Error('Close side must be buy/long or sell/short.');
        if (!(legUnits > 0)) throw new Error(`No open ${key === 'longUnits' ? 'long' : 'short'} OANDA position for ${sym}.`);
    } else {
        if (!(longUnits > 0) && !(shortUnits > 0)) throw new Error(`No open OANDA position for ${sym}.`);
        if (longUnits > 0 && shortUnits > 0) throw new Error(`Both long and short OANDA positions exist for ${sym} — specify side (buy/long or sell/short) to close only one.`);
        key = longUnits > 0 ? 'longUnits' : 'shortUnits';
        legUnits = longUnits > 0 ? longUnits : shortUnits;
    }
    if (closeUnits !== 'ALL' && closeUnits > legUnits) {
        throw new Error(`Close units ${closeUnits} exceed the open ${key === 'longUnits' ? 'long' : 'short'} position (${legUnits} units) for ${sym}.`);
    }
    const body = { [key]: String(closeUnits) };
    const data = await request(store, 'PUT', accountPath(store, `/positions/${encodeURIComponent(sym)}/close`), { body });
    orderFillError(data);
    const parsed = parseFillResult(data);
    if (!parsed.filled) throw new Error('OANDA did not confirm the position close (no fill transaction returned). Check the position before retrying.');
    const closedRows = parsed.tradesClosed || (parsed.tradeReduced ? [parsed.tradeReduced] : []);
    let realized = 0;
    for (const row of closedRows) realized += Number(row.realizedPL) || 0;
    return {
        closed: true,
        price: parsed.price,
        pnl: closedRows.length ? realized : parsed.pnl,
        units: parsed.units,
        orderId: parsed.orderId,
        closedAt: parsed.time,
        raw: parsed.raw,
    };
}

async function setProtection(store, symbol, { sl, tp, side = '' } = {}) {
    if (side) {
        const raw = String(side).trim().toLowerCase();
        if (!['buy', 'long', 'sell', 'short'].includes(raw)) throw new Error('Side must be buy/long or sell/short.');
    }
    if (sl !== undefined && !(Number(sl) >= 0 && Number.isFinite(Number(sl)))) throw new Error('Stop-loss must be a positive number, 0 to clear, or omitted to keep.');
    if (tp !== undefined && !(Number(tp) >= 0 && Number.isFinite(Number(tp)))) throw new Error('Take-profit must be a positive number, 0 to clear, or omitted to keep.');
    const trades = (await getOpenTradesRaw(store)).filter((t) => t.instrument === symbol).filter((t) => {
        if (!side) return true;
        const isLong = Number(t.currentUnits ?? t.initialUnits) > 0;
        return /buy|long/i.test(String(side)) ? isLong : !isLong;
    });
    if (!trades.length) throw new Error(`No open OANDA trade for ${symbol}.`);
    // TERM-14: without a side, the same absolute SL/TP would be applied to both hedge legs —
    // valid for one and immediately triggering/invalid for the other. Reject the ambiguity.
    if (!side) {
        const hasLong = trades.some((t) => Number(t.currentUnits ?? t.initialUnits) > 0);
        const hasShort = trades.some((t) => Number(t.currentUnits ?? t.initialUnits) < 0);
        if (hasLong && hasShort) {
            throw new Error(`Both long and short OANDA trades exist for ${symbol} — specify side (buy/long or sell/short) so each leg gets its own SL/TP.`);
        }
    }
    const instruments = require('./instruments');
    const inst = await instruments.getInstrument(symbol);
    // TERM-11: validate on the executable reference and AFTER rounding, before ANY request.
    // TERM-11/20: executable quote (bid/ask), fetched fresh. If it cannot be
    // read, validation below rejects — entry price is never substituted.
    let quote = null;
    try {
        const rows = await getPricing(store, [symbol]);
        quote = (rows || []).find((r) => r.symbol === symbol) || (rows || [])[0] || null;
    } catch (_) { quote = null; }
    const prepared = [];
    for (const t of trades) {
        const isLong = Number(t.currentUnits ?? t.initialUnits) > 0;
        // Long exits execute at bid, short exits at ask.
        const tradeRef = isLong ? Number(quote?.bid) : Number(quote?.ask);
        const body = {};
        const roundedSl = sl !== undefined && Number(sl) > 0 ? Number(formatPrice(sl, inst, symbol)) : 0;
        const roundedTp = tp !== undefined && Number(tp) > 0 ? Number(formatPrice(tp, inst, symbol)) : 0;
        // Validate the legs being set against the executable quote, and against
        // the existing other leg so a new SL cannot cross a kept TP (or vice versa).
        const existingSl = Number(t.stopLossOrder?.price) || 0;
        const existingTp = Number(t.takeProfitOrder?.price) || 0;
        validateProtectionSide({
            side: isLong ? 'buy' : 'sell',
            sl: sl !== undefined ? roundedSl : existingSl,
            tp: tp !== undefined ? roundedTp : existingTp,
            reference: tradeRef,
            tickSize: Number(inst?.tickSize) > 0 ? Number(inst.tickSize) : 10 ** -inferredDecimals(symbol),
        });
        if (sl !== undefined) body.stopLoss = roundedSl > 0 ? { price: formatPrice(roundedSl, inst, symbol), timeInForce: 'GTC' } : null;
        if (tp !== undefined) body.takeProfit = roundedTp > 0 ? { price: formatPrice(roundedTp, inst, symbol), timeInForce: 'GTC' } : null;
        if (Object.keys(body).length) prepared.push({ trade: t, body });
    }
    // TERM-14: send per trade, collect per-trade results, and on a partial failure stop,
    // report exactly which trades changed / failed and restore the changed trades to
    // their previous SL/TP values (best effort — the restore outcome is reported too).
    const priorOf = (t) => ({
        stopLoss: t?.stopLossOrder?.price != null && Number(t.stopLossOrder.price) > 0 ? String(t.stopLossOrder.price) : null,
        takeProfit: t?.takeProfitOrder?.price != null && Number(t.takeProfitOrder.price) > 0 ? String(t.takeProfitOrder.price) : null,
    });
    const isReject = (data) => Boolean(
        data?.stopLossOrderRejectTransaction || data?.takeProfitOrderRejectTransaction
        || data?.takeProfitOrderCancelRejectTransaction || data?.stopLossOrderCancelRejectTransaction,
    );
    const results = [];
    const changed = [];
    let failed = null;
    for (const { trade: t, body } of prepared) {
        try {
            const data = await request(store, 'PUT', accountPath(store, `/trades/${encodeURIComponent(t.id)}/orders`), { body });
            if (isReject(data)) throw oandaError({ errorMessage: 'OANDA rejected the SL/TP change.' }, 400);
            results.push({ tradeId: String(t.id), ok: true });
            changed.push({ trade: t, prior: priorOf(t) });
        } catch (error) {
            failed = { tradeId: String(t.id), error: String(error?.message || error) };
            results.push({ tradeId: String(t.id), ok: false, error: failed.error });
            break; // do not send further updates; restore what already changed
        }
    }
    if (failed) {
        const restore = [];
        for (const { trade: t, prior } of changed) {
            const restoreBody = {};
            if (sl !== undefined) restoreBody.stopLoss = prior.stopLoss ? { price: prior.stopLoss, timeInForce: 'GTC' } : null;
            if (tp !== undefined) restoreBody.takeProfit = prior.takeProfit ? { price: prior.takeProfit, timeInForce: 'GTC' } : null;
            let restored = false;
            let restoreError = '';
            if (Object.keys(restoreBody).length) {
                try {
                    const data = await request(store, 'PUT', accountPath(store, `/trades/${encodeURIComponent(t.id)}/orders`), { body: restoreBody });
                    if (isReject(data)) throw oandaError({ errorMessage: 'OANDA rejected the SL/TP restore.' }, 400);
                    restored = true;
                } catch (re) { restoreError = String(re?.message || re); }
            } else {
                restored = true;
            }
            restore.push({
                tradeId: String(t.id), restored,
                previousStopLoss: prior.stopLoss, previousTakeProfit: prior.takeProfit,
                ...(restoreError ? { error: restoreError } : {}),
            });
        }
        const updatedIds = results.filter((r) => r.ok).map((r) => r.tradeId);
        const allRestored = restore.every((r) => r.restored);
        const detail = updatedIds.length
            ? `Changed: ${updatedIds.join(', ')} — restore ${allRestored ? 'applied' : 'attempted (some restores failed — check these trades)'}.`
            : 'No trade was changed.';
        const wrapped = new Error(`Protection update failed on OANDA trade ${failed.tradeId}: ${failed.error}. ${detail}`);
        wrapped.partialResult = { updated: updatedIds, failed, restore };
        throw wrapped;
    }
    return { ok: true, results };
}

// BOT-32: trade-scoped SL/TP on ONE OANDA trade (PUT /trades/{id}/orders).
// Unlike setProtection (symbol/side sweep) this can only touch the trade the
// caller just opened, and it reports OANDA's reject transactions explicitly.
async function setTradeProtection(store, tradeId, { sl = null, tp = null, symbol = '', instrument = null } = {}) {
    const id = String(tradeId || '');
    if (!id) throw new Error('OANDA trade id is required to set protection.');
    const inst = instrument || (symbol ? await require('./instruments').getInstrument(symbol) : null);
    // TERM-11: validate side/distance against the executable quote before PUT.
    // The trade itself gives side + symbol; pricing failure rejects.
    {
        const trade = await getTrade(store, id);
        const sym = symbol || trade.symbol || trade.raw?.instrument || '';
        const rows = await getPricing(store, [sym]);
        const quote = (rows || []).find((r) => r.symbol === sym) || (rows || [])[0];
        const isLong = Number(trade.signedUnits) > 0;
        validateProtectionSide({
            side: isLong ? 'buy' : 'sell',
            sl: sl != null ? Number(formatPrice(sl, inst, sym)) : 0,
            tp: tp != null ? Number(formatPrice(tp, inst, sym)) : 0,
            reference: isLong ? Number(quote?.bid) : Number(quote?.ask),
            tickSize: Number(inst?.tickSize) > 0 ? Number(inst.tickSize) : 10 ** -inferredDecimals(sym),
        });
    }
    const body = {};
    if (sl != null) {
        if (!(Number(sl) > 0)) throw new Error('Stop-loss price must be positive.');
        body.stopLoss = { price: formatPrice(sl, inst, symbol), timeInForce: 'GTC' };
    }
    if (tp != null) {
        if (!(Number(tp) > 0)) throw new Error('Take-profit price must be positive.');
        body.takeProfit = { price: formatPrice(tp, inst, symbol), timeInForce: 'GTC' };
    }
    if (!Object.keys(body).length) return { ok: true, tradeId: id };
    const data = await request(store, 'PUT', accountPath(store, `/trades/${encodeURIComponent(id)}/orders`), { body });
    const rejected = data?.stopLossOrderRejectTransaction || data?.takeProfitOrderRejectTransaction
        || data?.takeProfitOrderCancelRejectTransaction || data?.stopLossOrderCancelRejectTransaction;
    if (rejected) {
        throw oandaError({ errorMessage: rejected.reason || 'OANDA rejected the SL/TP for the trade.' }, 400);
    }
    return { ok: true, tradeId: id };
}

async function getTrade(store, tradeId) {
    const data = await request(store, 'GET', accountPath(store, `/trades/${encodeURIComponent(tradeId)}`));
    const t = data.trade;
    if (!t) throw new Error('OANDA trade not found.');
    return {
        id: String(t.id),
        symbol: t.instrument,
        initialUnits: Math.abs(Number(t.initialUnits) || 0),
        currentUnits: Math.abs(Number(t.currentUnits) || 0),
        signedUnits: Number(t.currentUnits ?? t.initialUnits) || 0,
        price: Number(t.price) || 0,
        state: t.state || 'OPEN',
        realizedPL: Number(t.realizedPL) || 0,
        unrealizedPL: Number(t.unrealizedPL) || 0,
        financing: Number(t.financing) || 0,
        marginUsed: Number(t.marginUsed) || 0,
        averageClosePrice: Number(t.averageClosePrice) || 0,
        closeTime: t.closeTime || null,
        openTime: t.openTime || null,
        stopLoss: Number(t.stopLossOrder?.price) || 0,
        takeProfit: Number(t.takeProfitOrder?.price) || 0,
        closingTransactionIDs: Array.isArray(t.closingTransactionIDs) ? t.closingTransactionIDs : [],
        raw: t,
    };
}

async function getTrades(store, { state = 'ALL', count = 500, instrument = '' } = {}) {
    const query = { state, count: Math.min(500, Math.max(1, Number(count) || 500)) };
    if (instrument) query.instrument = instrument;
    const data = await request(store, 'GET', accountPath(store, '/trades'), { query });
    return Array.isArray(data.trades) ? data.trades : [];
}

async function getTransactionsRange(store, { days = 90, type = 'ORDER_FILL' } = {}) {
    const to = new Date();
    const from = new Date(to.getTime() - Math.min(180, Math.max(1, Number(days) || 90)) * 86400000);
    const data = await request(store, 'GET', accountPath(store, '/transactions'), {
        query: { from: iso(from.getTime()), to: iso(to.getTime()), type, pageSize: 1000 },
    });
    const pages = Array.isArray(data.pages) ? data.pages : [];
    if (Array.isArray(data.transactions)) return data.transactions;
    if (!pages.length) return [];
    // Follow page links until the final page returns `transactions`.
    let rows = [];
    for (const pageUrl of pages.slice(0, 25)) {
        const page = await request(store, 'GET', '', { rawUrl: pageUrl });
        if (Array.isArray(page.transactions)) rows = rows.concat(page.transactions);
    }
    return rows;
}

async function getHistory(store, { days = 90 } = {}) {
    let transactions = [];
    try {
        transactions = await getTransactionsRange(store, { days, type: 'ORDER_FILL' });
    } catch (e) {
        // Fallback: closed trades endpoint for a smaller, summary history.
        transactions = [];
    }
    const fills = transactions.filter((t) => t && t.type === 'ORDER_FILL' && t.instrument).map((t) => {
        const units = Number(t.units) || 0;
        const pl = Number(t.pl) || 0;
        const commission = Number(t.commission) || 0;
        const financing = Number(t.financing) || 0;
        return {
            id: String(t.id || t.orderID || ''),
            symbol: String(t.instrument || '').toUpperCase(),
            side: units >= 0 ? 'BUY' : 'SELL',
            qty: Math.abs(units),
            price: Number(t.price) || 0,
            pnl: Number((pl + commission + financing).toFixed(2)),
            rawPnl: pl,
            fees: Math.abs(commission) + Math.abs(financing),
            time: Date.parse(t.time) || 0,
            status: 'closed',
            source: 'oanda',
        };
    }).filter((t) => t.time > 0).sort((a, b) => b.time - a.time);
    // Daily buckets (UTC date, matching the Binance history endpoint).
    const daily = {};
    for (const t of fills) {
        const key = new Date(t.time).toISOString().slice(0, 10);
        if (!daily[key]) daily[key] = { pnl: 0, trades: 0, wins: 0 };
        daily[key].pnl += Number(t.pnl) || 0;
        if (Number(t.rawPnl) !== 0) {
            daily[key].trades += 1;
            if (Number(t.rawPnl) > 0) daily[key].wins += 1;
        }
    }
    for (const d of Object.values(daily)) d.pnl = Number(d.pnl.toFixed(2));
    return { trades: fills.slice(0, 200), daily };
}

async function getQuoteToAccountRate(store, instrument, price, accountCurrency = 'USD') {
    const fx = require('./utils/forexMath');
    const direct = fx.selfQuoteToAccountRate({
        base: instrument?.base, quote: instrument?.quote, accountCurrency, price,
    });
    if (direct != null) return direct;
    const quote = String(instrument?.quote || '').toUpperCase();
    const acct = String(accountCurrency || 'USD').toUpperCase();
    const candidates = [[`${quote}_${acct}`, 1], [`${acct}_${quote}`, -1]];
    for (const [candidate, mode] of candidates) {
        try {
            const inst = await require('./instruments').getInstrument(candidate);
            if (!inst || inst.assetClass !== 'forex') continue;
            const tk = await getTicker(store, candidate);
            if (tk.price > 0) return mode === 1 ? tk.price : 1 / tk.price;
        } catch (_) { /* try inverse */ }
    }
    return null;
}

async function testConnection(store) {
    try {
        const summary = await getAccountSummary(store);
        return { ok: true, message: `Connected to OANDA ${store.practice !== false ? 'Practice' : 'Live'} — ${summary.currency} ${summary.balance.toFixed(2)} balance.`, account: summary };
    } catch (e) {
        return { ok: false, error: e.message || 'OANDA connection failed.' };
    }
}

// Lightweight line-delimited JSON price stream for future server-side use.
// Returns when the AbortSignal fires or the stream ends.
async function streamPrices(store, symbols, onPrice, { signal, onError = null } = {}) {
    if (!store?.apiToken) throw new Error('OANDA is not connected.');
    const list = (Array.isArray(symbols) ? symbols : [symbols]).join(',');
    const url = `${base(store, 'stream')}/v3/accounts/${encodeURIComponent(store.accountId)}/pricing/stream?instruments=${encodeURIComponent(list)}`;
    let res;
    try {
        res = await fetch(url, {
            headers: { Authorization: `Bearer ${store.apiToken}`, Accept: 'application/json' },
            signal,
        });
        if (!res.ok || !res.body) throw new Error(`OANDA price stream failed (${res.status}).`);
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let idx;
            while ((idx = buffer.indexOf('\n')) >= 0) {
                const line = buffer.slice(0, idx).trim();
                buffer = buffer.slice(idx + 1);
                if (!line) continue;
                let msg;
                try { msg = JSON.parse(line); } catch (_) { continue; }
                if (msg.type === 'PRICE') onPrice?.(normalizePrice({ instrument: msg.instrument, bid: msg.bids?.[0]?.price, ask: msg.asks?.[0]?.price, time: msg.time, tradeable: msg.tradeable, status: msg.status }));
            }
        }
    } catch (e) {
        if (e?.name === 'AbortError') return;
        if (onError) onError(e);
        else throw e;
    }
}

module.exports = {
    HOSTS,
    GRANULARITY,
    GRANULARITY_MS,
    base,
    request,
    oandaError,
    getAccountSummary,
    getRawInstruments,
    normalizeOandaInstrument,
    syncInstruments,
    getPricing,
    getTicker,
    granularityFor,
    parseCandles,
    fetchCandlesCount,
    getCandles,
    fetchCandlesRange,
    getOpenTradesRaw,
    getOpenOrdersRaw,
    getPositions,
    groupOpenTrades,
    getOpenOrders,
    placeOrder,
    getOrder,
    findOrderOutcome,
    findOrderFill,
    findFillByClientOrderId,
    findOpenOrderByClientId,
    cancelOrder,
    amendOrder,
    closeTrade,
    closePosition,
    setProtection,
    setTradeProtection,
    getTrade,
    getTrades,
    getTransactionsRange,
    getHistory,
    getQuoteToAccountRate,
    testConnection,
    streamPrices,
    formatPrice,
    classifyOandaOrder,
    _internal: { parseFillResult, normalizePrice, orderFillError, validateProtectionSide, rejectTransactions },
};
