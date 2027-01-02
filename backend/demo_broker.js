'use strict';

// Scanr Demo — a per-user paper trading account.
//
// One virtual USD account per user. Orders fill at live public market prices
// (Binance for crypto, the free forex feed for FX/metals); fills, margin, SL/TP,
// limit orders, positions, history and PnL are all simulated locally and never
// touch a real exchange. The account is shared by the Terminal, Strategy Bots,
// Dashboard and Journal for that user only.

const { DemoAccount, DemoPosition, DemoOrder, DemoTrade } = require('./models');
const binanceApi = require('./binance');
const forexData = require('./forexData');
const instruments = require('./instruments');
const forexMath = require('./utils/forexMath');
const terminalInput = require('./utils/terminalInput');
const idempotency = require('./utils/idempotency');

const STARTING_BALANCE = 10000;
const CURRENCY = 'USD';
const PRICE_TTL_MS = 1500;

// ── TERM-21: liquidation model (isolated margin per position) ──────────────
// Each demo position is isolated: its margin (`margin` = notional / leverage)
// is all the account can lose on it. Maintenance margin is
//   crypto: 0.5% of notional at the mark price (Binance BTC tier-1 style)
//   forex : 50% of the required margin (mirrors OANDA's 50% margin closeout)
// Liquidation price solves  margin + uPnL(mark) = maintenance(mark):
//   long : entry × (1 − 1/L) / (1 − mmr)
//   short: entry × (1 + 1/L) / (1 + mmr)          (L = leverage, forex uses 1/marginRate)
// When the live mark crosses that price the position is closed at the
// liquidation price with 0.1% adverse slippage, recorded as closeReason
// 'liquidation', and the loss is capped at the posted margin so equity never
// goes materially below zero.
const CRYPTO_MAINTENANCE_MARGIN_RATE = 0.005;
const LIQUIDATION_SLIPPAGE_RATE = 0.001;

// ── TERM-22: simulated trading costs ────────────────────────────────────────
// Demo fills are NOT free/mid-price. Every fill crosses a spread and takes
// adverse slippage; crypto pays commission, crypto futures accrue funding.
//   crypto: spread 2bp, slippage 1bp, commission 4bp taker / 2bp maker,
//           funding 1bp of entry notional per 8h (long pays, short receives)
//   forex : spread from the instrument seed (spreadPips, default 1 pip),
//           slippage 0.2 pip, no commission (spread-based, like OANDA),
//           no funding (overnight financing is not simulated)
// Limit fills are maker fills at limit-or-better; SL/TP/liquidation exits are
// taker fills at the first available price beyond the trigger (gap-through
// fills at the sampled mark, never magically at the trigger). Prices come
// from public feeds; where an instrument is a proxy feed the symbol shown is
// the traded symbol and these assumptions are the documented model.
const DEMO_COSTS = {
    cryptoSpreadBps: 2,
    cryptoSlippageBps: 1,
    cryptoTakerFeeBps: 4,
    cryptoMakerFeeBps: 2,
    cryptoFundingBpsPer8h: 1,
    forexSlippagePips: 0.2,
    forexDefaultSpreadPips: 1,
};

function _spreadAndSlippage(assetClass, symbol, mark, inst = null) {
    if (assetClass === 'forex') {
        const pip = Number(inst?.pipSize) > 0 ? Number(inst.pipSize) : 0.0001;
        const spreadPips = Number(inst?.spreadPips) > 0 ? Number(inst.spreadPips) : DEMO_COSTS.forexDefaultSpreadPips;
        return { halfSpread: (spreadPips * pip) / 2, slippage: DEMO_COSTS.forexSlippagePips * pip };
    }
    return {
        halfSpread: mark * (DEMO_COSTS.cryptoSpreadBps / 10000) / 2,
        slippage: mark * (DEMO_COSTS.cryptoSlippageBps / 10000),
    };
}

// Executable fill price for a market/taker action at sampled mark `mark`.
// action 'Buy' pays ask+slippage, 'Sell' receives bid-slippage.
function _takerFillPrice(assetClass, symbol, mark, action, inst = null) {
    const { halfSpread, slippage } = _spreadAndSlippage(assetClass, symbol, mark, inst);
    return action === 'Buy' ? mark + halfSpread + slippage : mark - halfSpread - slippage;
}

function _commission(assetClass, notionalAccount, maker = false) {
    if (assetClass === 'forex') return 0;
    const bps = maker ? DEMO_COSTS.cryptoMakerFeeBps : DEMO_COSTS.cryptoTakerFeeBps;
    return Math.abs(notionalAccount) * (bps / 10000);
}

// Funding accrued over the holding period (crypto futures only). Positive =
// cost to the position (long pays), negative = received (short).
function _fundingAccrued(pos, now = new Date()) {
    if (pos?.assetClass === 'forex' || pos?.market === 'spot') return 0;
    const opened = new Date(pos.openedAt || pos.createdAt || now).getTime();
    const periods = Math.floor(Math.max(0, now.getTime() - opened) / (8 * 60 * 60 * 1000));
    if (!periods) return 0;
    const notional = (Number(pos.entryPrice) || 0) * (Number(pos.qty) || 0);
    const amount = notional * (DEMO_COSTS.cryptoFundingBpsPer8h / 10000) * periods;
    return pos.side === 'Buy' ? amount : -amount;
}

function _maintenanceMarginRate(pos) {
    if (pos?.assetClass === 'forex') {
        const marginRate = Number(pos.marginRate);
        const rate = Number.isFinite(marginRate) && marginRate > 0 ? marginRate : 0.02;
        return Math.max(0.0005, rate * 0.5);
    }
    return CRYPTO_MAINTENANCE_MARGIN_RATE;
}

function _liquidationPrice(pos) {
    const entry = Number(pos?.entryPrice) || 0;
    if (!(entry > 0)) return 0;
    const isLong = pos.side === 'Buy';
    const leverage = Math.max(1, Number(pos.leverage) || 1);
    const marginRate = Number(pos.marginRate);
    // Inverse leverage: forex positions carry the exact margin rate; crypto 1/L.
    const invLev = (pos.assetClass === 'forex' && Number.isFinite(marginRate) && marginRate > 0)
        ? Math.min(1, marginRate)
        : 1 / leverage;
    const mmr = _maintenanceMarginRate(pos);
    const liq = isLong
        ? (entry * (1 - invLev)) / (1 - mmr)
        : (entry * (1 + invLev)) / (1 + mmr);
    return Number.isFinite(liq) && liq > 0 ? liq : 0;
}

const _priceCache = new Map();
const _locks = new Map();

// Serialize every mutation of one user's demo account so concurrent polls
// (positions + orders + assets fire together in the Terminal) can never fill
// or close the same position twice.
function withLock(userId, fn) {
    const key = String(userId);
    const prev = _locks.get(key) || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const tail = prev.then(() => gate);
    _locks.set(key, tail);
    return prev.then(async () => {
        try {
            return await fn();
        } finally {
            release();
            if (_locks.get(key) === tail) _locks.delete(key);
        }
    });
}

function priceKey(assetClass, symbol, market) {
    return `${assetClass}:${market || (assetClass === 'forex' ? 'forex' : 'futures')}:${String(symbol || '').toUpperCase()}`;
}

function normalizeSymbol(symbol, assetClass) {
    const raw = String(symbol || '').trim().toUpperCase();
    if (assetClass === 'forex') return instruments.normalizeForexSymbol(raw) || raw;
    return raw.replace(/[^A-Z0-9]/g, '');
}

function assetClassFor(symbol, explicit) {
    if (explicit === 'forex' || explicit === 'crypto') return explicit;
    return String(symbol || '').includes('_') ? 'forex' : 'crypto';
}

async function getPrice(assetClass, symbol, market) {
    const sym = normalizeSymbol(symbol, assetClass);
    const key = priceKey(assetClass, sym, market);
    const hit = _priceCache.get(key);
    if (hit && Date.now() - hit.at < PRICE_TTL_MS) return hit.price;

    let price = 0;
    if (assetClass === 'forex') {
        const t = await forexData.getTicker(sym);
        price = Number(t?.price) || 0;
    } else if (market === 'spot') {
        const d = await binanceApi.publicRequest({
            testnet: false, market: 'spot', path: '/api/v3/ticker/price', params: { symbol: sym },
        }).catch(() => null);
        price = Number(d?.price) || 0;
    } else {
        try {
            const d = await binanceApi.publicRequest({
                testnet: false, market: 'futures', path: '/fapi/v1/ticker/price', params: { symbol: sym },
            });
            price = Number(d?.price) || 0;
        } catch (_) { /* try spot */ }
        if (!(price > 0)) {
            try {
                const d = await binanceApi.publicRequest({
                    testnet: false, market: 'spot', path: '/api/v3/ticker/price', params: { symbol: sym },
                });
                price = Number(d?.price) || 0;
            } catch (_) { /* handled below */ }
        }
    }
    if (!(price > 0)) throw new Error(`No live market price available for ${sym} right now.`);
    _priceCache.set(key, { at: Date.now(), price });
    if (_priceCache.size > 400) {
        const cutoff = Date.now() - 15000;
        for (const [k, v] of _priceCache) if (v.at < cutoff) _priceCache.delete(k);
    }
    return price;
}

async function getPriceMap(rows) {
    const unique = new Map();
    for (const row of rows) {
        if (!row || !row.symbol) continue;
        const assetClass = row.assetClass === 'forex' ? 'forex' : 'crypto';
        unique.set(priceKey(assetClass, row.symbol, row.market), { assetClass, symbol: row.symbol, market: row.market });
    }
    const map = new Map();
    await Promise.all([...unique.entries()].map(async ([key, row]) => {
        try {
            map.set(key, await getPrice(row.assetClass, row.symbol, row.market));
        } catch (_) { /* no live price; caller falls back to entry price */ }
    }));
    return map;
}

async function _forexMeta(symbol, price) {
    const sym = normalizeSymbol(symbol, 'forex');
    const inst = await instruments.getInstrument(sym);
    // TERM-27: unknown instruments reject — never trade with invented metadata.
    if (!inst || inst.assetClass !== 'forex') throw new Error(`Unknown forex instrument ${sym}.`);
    const marginRate = forexMath.marginRateFor(inst);
    let quoteRate = forexMath.selfQuoteToAccountRate({
        base: inst.base, quote: inst.quote, accountCurrency: CURRENCY, price,
    });
    if (quoteRate == null) {
        // TERM-27: conversion failure surfaces; a silent rate of 1 would
        // misstate PnL/margin by the full cross rate.
        quoteRate = await forexData.getQuoteToAccountRate(inst, price, CURRENCY);
    }
    if (!(Number(quoteRate) > 0)) throw new Error(`Could not convert ${sym} profits to ${CURRENCY} right now. Try again when pricing is live.`);
    return { inst, marginRate, quoteRate: Number(quoteRate) };
}

async function _marginInfo(assetClass, symbol, qty, price, leverage, market) {
    if (assetClass === 'forex') {
        const meta = await _forexMeta(symbol, price);
        const margin = forexMath.estimateForexMargin({
            units: qty, price, instrument: meta.inst, accountCurrency: CURRENCY, quoteToAccountRate: meta.quoteRate,
        });
        if (!(Number(margin) > 0)) throw new Error(`Could not compute demo margin for ${symbol}. Order not placed.`);
        return {
            margin: Number(margin),
            leverage: meta.marginRate > 0 ? Math.round(1 / meta.marginRate) : 100,
            marginRate: meta.marginRate,
            quoteRate: meta.quoteRate,
            inst: meta.inst,
        };
    }
    const lev = market === 'spot' ? 1 : Math.max(1, Math.min(125, Math.round(Number(leverage) || 1)));
    return { margin: (qty * price) / lev, leverage: lev, marginRate: 1 / lev, quoteRate: 1 };
}

function _unrealized(position, markPrice) {
    const mark = Number(markPrice) > 0 ? Number(markPrice) : Number(position.entryPrice) || 0;
    const dir = position.side === 'Buy' ? 1 : -1;
    // TERM-27: convert at the CURRENT rate when the caller refreshed it
    // (quoteRateCurrent); the entry rate is only a reporting fallback.
    const rate = position.assetClass === 'forex'
        ? (Number(position.quoteRateCurrent) > 0 ? Number(position.quoteRateCurrent) : (Number(position.quoteToAccountRate) || 1))
        : 1;
    return (mark - (Number(position.entryPrice) || 0)) * (Number(position.qty) || 0) * dir * rate;
}

function _reservedMarginOf(order) {
    const stored = Number(order?.reservedMargin) || 0;
    if (stored > 0) return stored;
    // Legacy resting orders predate reservedMargin: estimate from size/leverage.
    const lev = Math.max(1, Number(order?.leverage) || 1);
    return ((Number(order?.qty) || 0) * (Number(order?.price) || 0)) / lev;
}

function _summarize(account, positions, pendingOrders, reservedMargin = 0) {
    const balance = Number(account?.balance) || 0;
    const unrealized = positions.reduce((sum, p) => sum + (Number(p.unrealizedPnl) || 0), 0);
    // TERM-24: resting limit orders reserve margin, so the same cash cannot be
    // promised to two orders (or an order and a market entry).
    const marginUsed = positions.reduce((sum, p) => sum + (Number(p.margin) || 0), 0) + Math.max(0, Number(reservedMargin) || 0);
    const equity = balance + unrealized;
    return {
        accountId: `DEMO-${String(account?.userId || '').slice(-6).toUpperCase()}`,
        currency: CURRENCY,
        balance,
        equity,
        marginUsed,
        marginAvailable: Math.max(0, equity - marginUsed),
        unrealizedPnl: unrealized,
        openTradeCount: positions.length,
        openPositionCount: positions.length,
        pendingOrderCount: pendingOrders,
        reservedMargin: Math.max(0, Number(reservedMargin) || 0),
    };
}

async function _nextId(userId, prefix) {
    const doc = await DemoAccount.findOneAndUpdate({ userId }, { $inc: { orderSeq: 1 } }, { new: true });
    const seq = doc?.orderSeq || Date.now();
    return `${prefix}-${Date.now().toString(36).toUpperCase()}-${seq}`;
}

function _validateProtection(side, refPrice, sl, tp) {
    // TERM-11: no reference = reject, never skip validation.
    if ((sl > 0 || tp > 0) && !(refPrice > 0)) {
        throw new Error('Cannot validate stop-loss/take-profit: no current price is available.');
    }
    if (sl > 0 && tp > 0 && (side === 'Buy' ? !(sl < tp) : !(sl > tp))) {
        throw new Error('Stop loss and take profit are crossed for this position side.');
    }
    if (sl > 0 && refPrice > 0) {
        if (side === 'Buy' ? sl >= refPrice : sl <= refPrice) {
            throw new Error('Stop loss is on the wrong side of the entry price.');
        }
    }
    if (tp > 0 && refPrice > 0) {
        if (side === 'Buy' ? tp <= refPrice : tp >= refPrice) {
            throw new Error('Take profit is on the wrong side of the entry price.');
        }
    }
}

function _positionView(pos, mark) {
    const markPrice = Number(mark) > 0 ? Number(mark) : Number(pos.entryPrice) || 0;
    const unrealised = _unrealized(pos, markPrice);
    const margin = Number(pos.margin) || 0;
    return {
        id: String(pos._id),
        orderId: pos.orderId || '',
        symbol: pos.symbol,
        assetClass: pos.assetClass,
        market: pos.market || (pos.assetClass === 'forex' ? 'forex' : 'futures'),
        side: pos.side,
        size: Number(pos.qty) || 0,
        qty: Number(pos.qty) || 0,
        avgPrice: Number(pos.entryPrice) || 0,
        entryPrice: Number(pos.entryPrice) || 0,
        markPrice,
        leverage: Number(pos.leverage) || 1,
        unrealisedPnl: unrealised,
        unrealizedPnl: unrealised,
        positionValue: (Number(pos.qty) || 0) * markPrice,
        positionIM: margin,
        marginUsed: margin,
        stopLoss: Number(pos.sl) || 0,
        takeProfit: Number(pos.tp) || 0,
        liquidationPrice: _liquidationPrice(pos),
        openedAt: pos.openedAt,
        source: pos.source || 'terminal',
        strategyId: pos.strategyId || '',
        botTradeId: pos.botTradeId || '',
        entryFee: Number(pos.entryFee) || 0,
        fundingAccrued: _fundingAccrued(pos),
        quoteRateStale: Boolean(pos.quoteRateStale),
    };
}

// TERM-22/23/24/28: record a close (full or partial) with costs. The caller
// owns the atomic claim (delete/update of the position) and balance credit;
// if recording fails the caller compensates by restoring the position, so a
// failure never leaves a vanished position with no trade record.
async function _recordClose(userId, pos, closeQty, exitPrice, reason, now = new Date()) {
    const posQty = Number(pos.qty) || 0;
    const share = posQty > 0 ? closeQty / posQty : 1;
    const rate = pos.assetClass === 'forex'
        ? (Number(pos.quoteRateCurrent) > 0 ? Number(pos.quoteRateCurrent) : (Number(pos.quoteToAccountRate) || 1))
        : 1;
    let pnl = _unrealized(pos, exitPrice) * share;
    const exitFee = _commission(pos.assetClass, exitPrice * closeQty * rate, false);
    const funding = _fundingAccrued(pos, now) * share;
    pnl -= exitFee + funding;
    if (reason === 'liquidation') {
        const postedMargin = Math.max(0, Number(pos.margin) || 0) * share;
        if (postedMargin > 0) pnl = Math.max(pnl, -postedMargin);
    }
    const tradeId = await _nextId(userId, 'DTR');
    await DemoTrade.create({
        userId, tradeId, orderId: pos.orderId || '',
        symbol: pos.symbol, assetClass: pos.assetClass, market: pos.market,
        side: pos.side, exitSide: pos.side === 'Buy' ? 'SELL' : 'BUY',
        qty: closeQty, entryPrice: pos.entryPrice, exitPrice, pnl,
        fee: (Number(pos.entryFee) || 0) * share + exitFee,
        funding,
        leverage: pos.leverage || 1, quoteToAccountRate: rate,
        closeReason: reason, source: pos.source || 'terminal',
        strategyId: pos.strategyId || '', botTradeId: pos.botTradeId || '',
        openedAt: pos.openedAt || pos.createdAt || now, closedAt: now,
    });
    return { tradeId, pnl, exitFee, funding };
}

// TERM-23 intrabar policy: triggers are evaluated on every sampled mark
// (every read + the 12s engine tick) and immediately after a limit fill in
// the same pass. With sampled marks there is no true intrabar path, so when
// a gap crosses both SL and TP the STOP fires first (conservative, matching
// the backtest engine). Gap-through exits fill at the sampled mark (first
// available price), then spread/slippage — never exactly at the trigger.
function _triggerExit(pos, mark, inst = null) {
    const isLong = pos.side === 'Buy';
    let reason = '';
    let raw = 0;
    if (pos.sl > 0 && (isLong ? mark <= pos.sl : mark >= pos.sl)) {
        reason = 'sl';
        raw = isLong ? Math.min(pos.sl, mark) : Math.max(pos.sl, mark);
    } else if (pos.tp > 0 && (isLong ? mark >= pos.tp : mark <= pos.tp)) {
        reason = 'tp';
        raw = isLong ? Math.max(pos.tp, mark) : Math.min(pos.tp, mark);
    } else {
        const liq = _liquidationPrice(pos);
        if (liq > 0 && (isLong ? mark <= liq : mark >= liq)) {
            reason = 'liquidation';
            raw = isLong ? Math.min(liq, mark) : Math.max(liq, mark);
            // Liquidation keeps its extra adverse slippage on top of costs.
            raw = isLong ? raw * (1 - LIQUIDATION_SLIPPAGE_RATE) : raw * (1 + LIQUIDATION_SLIPPAGE_RATE);
        }
    }
    if (!reason) return null;
    const exitPrice = _takerFillPrice(pos.assetClass, pos.symbol, raw, isLong ? 'Sell' : 'Buy', inst);
    return { reason, exitPrice };
}

async function _processUnlocked(userId) {
    const account = await DemoAccount.findOne({ userId }).lean();
    if (!account) return null;
    // Spot-grid bot orders share the DemoOrder collection but belong to the grid engine's
    // own paper wallet (spotWallet); the Terminal demo account must never fill or delete them.
    const positions = await DemoPosition.find({ userId, source: { $ne: 'gridbot' } }).lean();
    const orders = await DemoOrder.find({ userId, status: 'open', source: { $ne: 'gridbot' } }).sort({ createdAt: 1 }).lean();
    if (!positions.length && !orders.length) {
        return { account, positions: [], orders: [], prices: new Map() };
    }

    const prices = await getPriceMap([...positions, ...orders]);
    // TERM-27: refresh forex conversion rates for display/close maths. A
    // failed refresh keeps the stored rate but flags it stale (never 1).
    const instCache = new Map();
    for (const pos of positions) {
        if (pos.assetClass !== 'forex') continue;
        const mark = prices.get(priceKey(pos.assetClass, pos.symbol, pos.market));
        if (!(mark > 0)) continue;
        try {
            const meta = await _forexMeta(pos.symbol, mark);
            pos.quoteRateCurrent = meta.quoteRate;
            instCache.set(pos.symbol, meta.inst);
        } catch (_) { pos.quoteRateStale = true; }
    }
    let balanceDelta = 0;
    let openPositions = [...positions];

    const closeTriggered = async (pos, mark) => {
        const inst = instCache.get(pos.symbol) || null;
        const trigger = _triggerExit(pos, mark, inst);
        if (!trigger) return false;
        const removed = await DemoPosition.findOneAndDelete({ _id: pos._id });
        if (!removed) return true; // another pass already claimed it
        const merged = { ...removed, quoteRateCurrent: pos.quoteRateCurrent };
        let recorded;
        try {
            recorded = await _recordClose(userId, merged, Number(removed.qty) || 0, trigger.exitPrice, trigger.reason);
        } catch (error) {
            // TERM-28 compensation: restore the position, surface the failure.
            const { _id, ...rest } = removed;
            await DemoPosition.create({ _id, ...rest }).catch(() => {});
            throw error;
        }
        balanceDelta += recorded.pnl;
        openPositions = openPositions.filter((p) => String(p._id) !== String(pos._id));
        if (trigger.reason === 'liquidation') {
            try {
                require('./notifications').notifyTrade(userId, {
                    title: `Liquidated: ${removed.symbol} ${removed.side === 'Buy' ? 'LONG' : 'SHORT'} (demo)`,
                    body: `Maintenance margin reached. Closed at ${trigger.exitPrice.toFixed(trigger.exitPrice < 10 ? 5 : 2)} · ${removed.leverage || 1}× · PnL ${recorded.pnl.toFixed(2)} USD`,
                    link: '/terminal',
                    data: { symbol: removed.symbol, side: removed.side, entryPrice: removed.entryPrice, exitPrice: trigger.exitPrice, pnl: recorded.pnl, leverage: removed.leverage || 1, event: 'demo_liquidation', venue: 'demo' },
                }).catch(() => {});
            } catch (_) { /* notification failure must never block the close */ }
        }
        return true;
    };

    // 1) SL / TP / liquidation triggers on open positions (stop-first).
    for (const pos of positions) {
        const mark = prices.get(priceKey(pos.assetClass, pos.symbol, pos.market));
        if (!(mark > 0)) continue;
        await closeTriggered(pos, mark);
    }

    // 2) Pending limit orders that the live price has crossed.
    for (const order of orders) {
        const mark = prices.get(priceKey(order.assetClass, order.symbol, order.market));
        if (!(mark > 0)) continue;
        const crossed = order.side === 'Buy' ? mark <= order.price : mark >= order.price;
        if (!crossed) continue;
        // TERM-22: limit fills at limit-or-better (price improvement on a gap).
        const fillPrice = order.side === 'Buy' ? Math.min(order.price, mark) : Math.max(order.price, mark);
        const marginInfo = await _marginInfo(order.assetClass, order.symbol, order.qty, fillPrice, order.leverage, order.market);
        const previewAccount = { ...account, balance: (Number(account.balance) || 0) + balanceDelta };
        const plainPositions = openPositions.map((p) => ({ ...p, unrealizedPnl: _unrealized(p, prices.get(priceKey(p.assetClass, p.symbol, p.market))) }));
        // This order's own reservation is released into its position margin;
        // other resting orders keep reserving theirs (TERM-24).
        const otherReserved = orders
            .filter((o) => String(o._id) !== String(order._id))
            .reduce((sum, o) => sum + _reservedMarginOf(o), 0);
        const summary = _summarize(previewAccount, plainPositions, 0, otherReserved);
        if (marginInfo.margin > summary.marginAvailable + 0.01) {
            // TERM-24: never silently delete — keep the record as rejected
            // with the reason and notify the user.
            const rejected = await DemoOrder.findOneAndUpdate(
                { _id: order._id, status: 'open' },
                { $set: { status: 'rejected', rejectReason: 'insufficient_margin', reservedMargin: 0 } },
                { new: true },
            );
            if (rejected) {
                try {
                    require('./notifications').notifyTrade(userId, {
                        title: `Demo limit order rejected: ${order.symbol}`,
                        body: `Price reached ${order.price} but margin was insufficient to fill (needs $${marginInfo.margin.toFixed(2)}, $${summary.marginAvailable.toFixed(2)} available). The order was not filled.`,
                        link: '/terminal',
                        data: { symbol: order.symbol, orderId: order.orderId, event: 'demo_order_rejected', reason: 'insufficient_margin', venue: 'demo' },
                    }).catch(() => {});
                } catch (_) { /* never block processing */ }
            }
            continue;
        }
        // TERM-25: a resting spot sell fills by closing holdings, never by
        // opening a short; if holdings were sold meanwhile it is rejected
        // with a recorded reason instead of creating inventory from nothing.
        if (order.market === 'spot' && order.side === 'Sell') {
            const lots = openPositions.filter((pos) => pos.market === 'spot' && pos.symbol === order.symbol && pos.side === 'Buy');
            const holdings = lots.reduce((sum, pos) => sum + (Number(pos.qty) || 0), 0);
            if (order.qty > holdings + 1e-12) {
                await DemoOrder.findOneAndUpdate(
                    { _id: order._id, status: 'open' },
                    { $set: { status: 'rejected', rejectReason: 'insufficient_holdings', reservedMargin: 0 } },
                    { new: true },
                );
                continue;
            }
            const removedSpot = await DemoOrder.findOneAndDelete({ _id: order._id, status: 'open' });
            if (!removedSpot) continue;
            let remainingSpot = order.qty;
            for (const lot of lots) {
                if (remainingSpot <= 0) break;
                const closeQty = Math.min(Number(lot.qty) || 0, remainingSpot);
                if (!(closeQty > 0)) continue;
                if (closeQty >= (Number(lot.qty) || 0) - 1e-12) {
                    await DemoPosition.findOneAndDelete({ _id: lot._id });
                    openPositions = openPositions.filter((pos) => String(pos._id) !== String(lot._id));
                } else {
                    const ratio = ((Number(lot.qty) || 0) - closeQty) / (Number(lot.qty) || 1);
                    await DemoPosition.findOneAndUpdate(
                        { _id: lot._id },
                        { $set: { qty: (Number(lot.qty) || 0) - closeQty, margin: (Number(lot.margin) || 0) * ratio } },
                        { new: true },
                    );
                    lot.qty = (Number(lot.qty) || 0) - closeQty;
                }
                const recordedSpot = await _recordClose(userId, lot, closeQty, fillPrice, 'manual');
                balanceDelta += recordedSpot.pnl;
                remainingSpot -= closeQty;
            }
            balanceDelta -= _commission(order.assetClass, fillPrice * order.qty, true);
            continue;
        }
        const removedOrder = await DemoOrder.findOneAndDelete({ _id: order._id, status: 'open' });
        if (!removedOrder) continue;
        const openedAt = new Date();
        const entryFee = _commission(order.assetClass, fillPrice * order.qty * (marginInfo.quoteRate || 1), true);
        let position;
        try {
            position = await DemoPosition.create({
                userId, orderId: order.orderId, symbol: order.symbol, assetClass: order.assetClass,
                market: order.market, side: order.side, qty: order.qty, entryPrice: fillPrice,
                leverage: marginInfo.leverage, margin: marginInfo.margin, marginRate: marginInfo.marginRate,
                quoteToAccountRate: marginInfo.quoteRate, sl: order.sl || 0, tp: order.tp || 0,
                source: order.source || 'limit', strategyId: order.strategyId || '',
                clientOrderId: order.clientOrderId || '', entryFee, openedAt,
            });
        } catch (error) {
            // TERM-28 compensation: put the resting order back.
            const { _id, ...rest } = removedOrder;
            await DemoOrder.create({ _id, ...rest }).catch(() => {});
            throw error;
        }
        if (entryFee > 0) balanceDelta -= entryFee;
        const posObj = position.toObject ? position.toObject() : position;
        openPositions.push(posObj);
        // TERM-23: SL/TP/liquidation are evaluated immediately after the fill,
        // in the same pass — a gap through the stop closes it right away.
        await closeTriggered(posObj, mark);
    }

    // TERM-21: the account balance can never be driven below zero by a close.
    const balanceBefore = Number(account.balance) || 0;
    const appliedDelta = (balanceDelta < 0 && balanceBefore + balanceDelta < 0) ? -balanceBefore : balanceDelta;
    if (appliedDelta !== 0) await DemoAccount.updateOne({ userId }, { $inc: { balance: appliedDelta } });
    const freshAccount = appliedDelta !== 0 ? await DemoAccount.findOne({ userId }).lean() : account;
    const openOrders = await DemoOrder.find({ userId, status: 'open', source: { $ne: 'gridbot' } }).sort({ createdAt: 1 }).lean();
    return { account: freshAccount, positions: openPositions, orders: openOrders, prices };
}

// ── Public API ────────────────────────────────────────────────────────────────

async function createOrReset(userId, { reset = false } = {}) {
    return withLock(userId, async () => {
        let doc = await DemoAccount.findOne({ userId });
        if (doc && reset) {
            await Promise.all([
                DemoPosition.deleteMany({ userId }),
                DemoOrder.deleteMany({ userId }),
                DemoTrade.deleteMany({ userId }),
            ]);
            doc.balance = Number(doc.startingBalance) || STARTING_BALANCE;
            doc.startingBalance = Number(doc.startingBalance) || STARTING_BALANCE;
            doc.spotWallet = null;
            doc.dcaWallet = null;
            doc.forexWallet = null;
            doc.resetAt = new Date();
            await doc.save();
        } else if (!doc) {
            try {
                doc = await DemoAccount.create({ userId, balance: STARTING_BALANCE, startingBalance: STARTING_BALANCE, currency: CURRENCY });
            } catch (error) {
                if (error.code === 11000) doc = await DemoAccount.findOne({ userId });
                else throw error;
            }
        }
        return doc;
    });
}

async function deleteAccount(userId) {
    return withLock(userId, async () => {
        await Promise.all([
            DemoAccount.deleteOne({ userId }),
            DemoPosition.deleteMany({ userId }),
            DemoOrder.deleteMany({ userId }),
            DemoTrade.deleteMany({ userId }),
        ]);
        return { ok: true };
    });
}

async function status(userId) {
    return withLock(userId, async () => {
        const exists = await DemoAccount.exists({ userId });
        if (!exists) {
            return { connected: false, active: false, balance: 0, equity: 0, startingBalance: STARTING_BALANCE, currency: CURRENCY, openPositions: 0, openOrders: 0 };
        }
        const processed = await _processUnlocked(userId);
        const positions = processed.positions.map((p) => ({ ...p, unrealizedPnl: _unrealized(p, processed.prices.get(priceKey(p.assetClass, p.symbol, p.market))) }));
        const summary = _summarize(processed.account, positions, processed.orders.length, processed.orders.reduce((sum, o) => sum + _reservedMarginOf(o), 0));
        return {
            connected: true,
            balance: summary.balance,
            equity: summary.equity,
            marginAvailable: summary.marginAvailable,
            marginUsed: summary.marginUsed,
            unrealizedPnl: summary.unrealizedPnl,
            startingBalance: Number(processed.account.startingBalance) || STARTING_BALANCE,
            currency: CURRENCY,
            openPositions: processed.positions.length,
            openOrders: processed.orders.length,
            createdAt: processed.account.createdAt,
            resetAt: processed.account.resetAt || null,
        };
    });
}

async function accountSummary(userId) {
    return withLock(userId, async () => {
        const processed = await _processUnlocked(userId);
        if (!processed) return null;
        const positions = processed.positions.map((p) => ({ ...p, unrealizedPnl: _unrealized(p, processed.prices.get(priceKey(p.assetClass, p.symbol, p.market))) }));
        return _summarize(processed.account, positions, processed.orders.length, processed.orders.reduce((sum, o) => sum + _reservedMarginOf(o), 0));
    });
}

async function listPositions(userId, assetClass = '') {
    return withLock(userId, async () => {
        const processed = await _processUnlocked(userId);
        if (!processed) return [];
        const filter = assetClass === 'forex' || assetClass === 'crypto' ? assetClass : '';
        return processed.positions
            .filter((p) => !filter || p.assetClass === filter)
            .map((p) => _positionView(p, processed.prices.get(priceKey(p.assetClass, p.symbol, p.market))));
    });
}

async function listPositionsForBot(userId, assetClass = '') {
    const positions = await listPositions(userId, assetClass);
    return positions.map((p) => ({
        symbol: p.symbol,
        side: p.side,
        size: p.size,
        entryPrice: p.entryPrice,
        markPrice: p.markPrice,
        unrealisedPnl: p.unrealisedPnl,
        unrealizedPnl: p.unrealizedPnl,
        positionValue: p.positionValue,
        marginUsed: p.marginUsed,
        leverage: p.leverage,
        stopLoss: p.stopLoss,
        takeProfit: p.takeProfit,
        assetClass: p.assetClass,
        openOrderId: p.orderId,
    }));
}

async function listOrders(userId, assetClass = '') {
    return withLock(userId, async () => {
        const processed = await _processUnlocked(userId);
        if (!processed) return [];
        const filter = assetClass === 'forex' || assetClass === 'crypto' ? assetClass : '';
        // TERM-24: rejected orders stay visible with their reason.
        const rejected = await DemoOrder.find({ userId, status: 'rejected', source: { $ne: 'gridbot' } }).sort({ createdAt: -1 }).limit(20).lean().catch(() => []);
        return [...processed.orders, ...rejected]
            .filter((o) => !filter || o.assetClass === filter)
            .map((o) => ({
            orderId: o.orderId,
            id: o.orderId,
            symbol: o.symbol,
            assetClass: o.assetClass,
            market: o.market,
            side: o.side,
            orderType: 'Limit',
            price: Number(o.price) || 0,
            qty: Number(o.qty) || 0,
            units: Number(o.qty) || 0,
            stopLoss: Number(o.sl) || 0,
            takeProfit: Number(o.tp) || 0,
            reservedMargin: _reservedMarginOf(o),
            rejectReason: o.rejectReason || '',
            orderStatus: o.status === 'rejected' ? 'REJECTED' : 'PENDING',
            createdTime: o.createdAt ? new Date(o.createdAt).getTime() : null,
            leverage: Number(o.leverage) || 1,
        }));
    });
}

async function assets(userId, market = 'futures') {
    return withLock(userId, async () => {
        const processed = await _processUnlocked(userId);
        if (!processed) return null;
        const positions = processed.positions.map((p) => ({ ...p, unrealizedPnl: _unrealized(p, processed.prices.get(priceKey(p.assetClass, p.symbol, p.market))) }));
        const summary = _summarize(processed.account, positions, processed.orders.length, processed.orders.reduce((sum, o) => sum + _reservedMarginOf(o), 0));
        const isForex = String(market).toLowerCase() === 'forex'
            || positions.some((p) => p.assetClass === 'forex' && !positions.some((x) => x.assetClass === 'crypto'));
        const coin = isForex ? CURRENCY : 'USDT';
        const coins = [{
            coin,
            walletBalance: summary.equity,
            availableToWithdraw: summary.marginAvailable,
            usdValue: summary.equity,
            markets: ['futures', 'spot'],
        }];
        const bucket = { equity: summary.equity, available: summary.marginAvailable, coins };
        return {
            ok: true,
            mode: 'demo',
            currency: CURRENCY,
            balance: summary.balance,
            equity: summary.equity,
            available: summary.marginAvailable,
            marginUsed: summary.marginUsed,
            marginAvailable: summary.marginAvailable,
            unrealizedPnl: summary.unrealizedPnl,
            openTradeCount: summary.openTradeCount,
            pendingOrderCount: summary.pendingOrderCount,
            coins,
            spot: bucket,
            futures: bucket,
        };
    });
}

async function history(userId, days = 90, assetClass = '') {
    return withLock(userId, async () => {
        await _processUnlocked(userId);
        const windowDays = Math.min(180, Math.max(1, Number(days) || 90));
        const since = new Date(Date.now() - windowDays * 86400000);
        const query = { userId, closedAt: { $gte: since } };
        if (assetClass === 'forex' || assetClass === 'crypto') query.assetClass = assetClass;
        const docs = await DemoTrade.find(query).sort({ closedAt: -1 }).limit(500).lean();
        const daily = {};
        const trades = docs.map((t) => {
            const time = new Date(t.closedAt || t.createdAt || Date.now()).getTime();
            const dayKey = new Date(time).toISOString().slice(0, 10);
            if (!daily[dayKey]) daily[dayKey] = { pnl: 0, trades: 0, wins: 0 };
            const pnl = Number(t.pnl) || 0;
            const entryPrice = Number(t.entryPrice) || 0;
            const exitPrice = Number(t.exitPrice) || 0;
            const qty = Number(t.qty) || 0;
            const leverage = Math.max(1, Number(t.leverage) || 1);
            const notional = entryPrice * qty;
            const margin = leverage > 0 ? notional / leverage : notional;
            daily[dayKey].pnl += pnl;
            daily[dayKey].trades += 1;
            if (pnl > 0) daily[dayKey].wins += 1;
            return {
                id: t.tradeId,
                tradeId: t.tradeId,
                orderId: t.orderId || '',
                symbol: t.symbol,
                side: t.exitSide || (t.side === 'Buy' ? 'SELL' : 'BUY'),
                qty,
                price: exitPrice,
                entryPrice,
                exitPrice,
                pnl,
                fee: Number(t.fee) || 0,
                fees: Number(t.fee) || 0,
                funding: Number(t.funding) || 0,
                pnlPct: margin > 0 ? (pnl / margin) * 100 : 0,
                leverage,
                openedAt: t.openedAt || null,
                closedAt: t.closedAt || t.createdAt || null,
                time,
                status: 'closed',
                source: 'demo',
                assetClass: t.assetClass,
                closeReason: t.closeReason || 'manual',
                currency: t.assetClass === 'forex' ? 'USD' : CURRENCY,
                venue: 'demo',
            };
        });
        return { ok: true, trades, daily, currency: CURRENCY };
    });
}

async function placeOrder(userId, body = {}) {
    return withLock(userId, async () => {
        const processed = await _processUnlocked(userId);
        if (!processed) throw new Error('Create a Scanr demo account first.');
        const rawSymbol = String(body.symbol || '').trim().toUpperCase();
        if (!rawSymbol) throw new Error('Symbol is required.');
        const assetClass = assetClassFor(rawSymbol, body.assetClass || (body.market === 'forex' ? 'forex' : ''));
        const symbol = normalizeSymbol(rawSymbol, assetClass);
        // TERM-09: strict allow-lists — unknown side/type/margin mode, negative SL/TP or an
        // out-of-range leverage are rejected (never silently turned into a Buy/Market order).
        const side = terminalInput.parseOrderSide(body.side);
        const orderType = terminalInput.parseOrderType(body.orderType);
        if (body.leverage !== undefined && body.leverage !== null && body.leverage !== '') {
            const lv = Number(body.leverage);
            if (!Number.isFinite(lv) || lv < 1 || lv > 125) throw new Error('Leverage must be between 1 and 125.');
        }
        const marginMode = (body.marginMode === undefined || body.marginMode === null || body.marginMode === '')
            ? 'ISOLATED'
            : terminalInput.parseMarginMode(body.marginMode);
        const market = assetClass === 'forex' ? 'forex' : (String(body.market || '').toLowerCase() === 'spot' || String(body.category || '').toLowerCase() === 'spot' ? 'spot' : 'futures');
        let qty = Number(body.qty ?? body.units ?? body.quantity);
        if (!(qty > 0) && Number(body.lots) > 0) {
            // TERM-19: lots convert via contract size, never a hard-coded 100000.
            if (assetClass !== 'forex') throw new Error('Lots are only supported for forex instruments; enter quantity.');
            const inst = await instruments.getInstrument(symbol);
            const fromLots = forexMath.lotsToUnits(Number(body.lots), inst);
            if (fromLots == null) throw new Error(`Contract size for ${symbol} is unknown; enter size in units.`);
            qty = fromLots;
        }
        if (!Number.isFinite(qty) || qty <= 0) throw new Error('Enter a positive order size.');
        if (assetClass === 'forex') qty = Math.floor(qty);
        else qty = Number(qty.toFixed(8));
        if (!(qty > 0)) throw new Error('Enter a positive order size.');
        const price = Number(body.price) || 0;
        if (!Number.isFinite(price) || price < 0) throw new Error('Price must be a positive number.');
        if (orderType === 'Limit' && !(price > 0)) throw new Error('Limit price is required.');
        const sl = terminalInput.parseProtectionValue(body.sl, 'Stop loss');
        const tp = terminalInput.parseProtectionValue(body.tp, 'Take profit');
        const idemKey = idempotency.normalizeKey(body.idempotencyKey);

        const mark = await getPrice(assetClass, symbol);
        const prices = new Map(processed.prices);
        prices.set(priceKey(assetClass, symbol), mark);
        const refPrice = orderType === 'Limit' ? price : mark;
        _validateProtection(side, refPrice, sl, tp);

        // TERM-25: demo spot is inventory, not a shorting venue. A spot sell
        // can only sell holdings (net of resting spot sells); it closes lots
        // FIFO instead of opening a short.
        const spotLongs = processed.positions.filter((p) => p.market === 'spot' && p.symbol === symbol && p.side === 'Buy');
        const spotShorts = processed.positions.filter((p) => p.market === 'spot' && p.symbol === symbol && p.side === 'Sell');
        if (market === 'spot' && side === 'Sell') {
            const restingSells = processed.orders
                .filter((o) => o.market === 'spot' && o.symbol === symbol && o.side === 'Sell')
                .reduce((sum, o) => sum + (Number(o.qty) || 0), 0);
            const holdings = spotLongs.reduce((sum, p) => sum + (Number(p.qty) || 0), 0) - restingSells;
            if (qty > holdings + 1e-12) {
                throw new Error(`Demo spot sell of ${qty} ${symbol} exceeds your holdings (${Math.max(0, holdings)}). Spot cannot open a short — use Futures/Demo margin for shorts.`);
            }
        }

        const marginInfo = await _marginInfo(assetClass, symbol, qty, refPrice, body.leverage, market);
        const previewPositions = processed.positions.map((p) => ({
            ...p, unrealizedPnl: _unrealized(p, prices.get(priceKey(p.assetClass, p.symbol, p.market))),
        }));
        const summary = _summarize(processed.account, previewPositions, processed.orders.length, processed.orders.reduce((sum, o) => sum + _reservedMarginOf(o), 0));
        // A spot sell that closes holdings needs no new margin.
        const needsMargin = !(market === 'spot' && side === 'Sell');
        if (needsMargin && marginInfo.margin > summary.marginAvailable + 0.01) {
            throw new Error(`Insufficient demo margin: this order needs $${marginInfo.margin.toFixed(2)}, $${summary.marginAvailable.toFixed(2)} is available.`);
        }

        // TERM-07: claim the idempotency key; duplicates replay the result.
        let claimRecord = null;
        if (idemKey) {
            const claim = await idempotency.claim({
                userId, key: idemKey, scope: 'demo-terminal-order',
                payload: { symbol, side, orderType, qty, price, sl, tp, market, leverage: body.leverage },
            });
            if (!claim.claimed) {
                const outcome = idempotency.duplicateOutcome(claim.record);
                if (outcome.kind === 'result') return { ...outcome.result, duplicate: true };
                const err = new Error(outcome.message);
                err.statusCode = outcome.statusCode;
                err.unknownOutcome = Boolean(outcome.unknownOutcome);
                throw err;
            }
            claimRecord = claim.record;
        }
        const finish = async (result) => {
            if (claimRecord) await idempotency.complete({ record: claimRecord, result }).catch(() => {});
            return result;
        };

        try {
            const orderId = await _nextId(userId, 'DM');
            const now = new Date();
            // TERM-23: a marketable limit fills immediately at market-or-better.
            const marketable = orderType === 'Limit' && (side === 'Buy' ? mark <= price : mark >= price);
            if (orderType === 'Limit' && !marketable) {
                await DemoOrder.create({
                    userId, orderId, symbol, assetClass, market, side, orderType: 'Limit', price, qty,
                    leverage: marginInfo.leverage, marginMode,
                    sl, tp, source: 'terminal', status: 'open', createdAt: now,
                    reservedMargin: needsMargin ? marginInfo.margin : 0,
                    clientOrderId: idemKey || '',
                });
                return finish({
                    ok: true, orderId, qty, executedQty: 0, status: 'PENDING', price, sl, tp, leverage: marginInfo.leverage, market, orderType: 'Limit', exchange: 'demo',
                    symbol, side, time: now.toISOString(), reservedMargin: needsMargin ? marginInfo.margin : 0,
                    order: { orderId, tradeId: '', status: 'PENDING', price, units: qty, time: now.toISOString(), type: 'LIMIT' },
                });
            }

            // Market (or marketable limit) fill with spread/slippage (TERM-22);
            // a marketable limit is a maker fill at limit-or-better.
            const fillMark = marketable
                ? (side === 'Buy' ? Math.min(price, mark) : Math.max(price, mark))
                : mark;
            const entryPrice = marketable
                ? fillMark
                : _takerFillPrice(assetClass, symbol, mark, side, marginInfo.inst || null);
            const entryFee = _commission(assetClass, entryPrice * qty * (marginInfo.quoteRate || 1), marketable);

            // TERM-25 spot netting: sell closes long lots; buy first covers any
            // legacy spot short before opening inventory.
            if (market === 'spot' && ((side === 'Sell' && spotLongs.length) || (side === 'Buy' && spotShorts.length))) {
                const lots = side === 'Sell' ? spotLongs : spotShorts;
                let remaining = qty;
                let totalPnl = 0;
                for (const lot of lots) {
                    if (remaining <= 0) break;
                    const closeQty = Math.min(Number(lot.qty) || 0, remaining);
                    if (!(closeQty > 0)) continue;
                    if (closeQty >= (Number(lot.qty) || 0) - 1e-12) {
                        const removed = await DemoPosition.findOneAndDelete({ _id: lot._id });
                        if (!removed) continue;
                    } else {
                        const ratio = ((Number(lot.qty) || 0) - closeQty) / (Number(lot.qty) || 1);
                        await DemoPosition.findOneAndUpdate(
                            { _id: lot._id },
                            { $set: { qty: (Number(lot.qty) || 0) - closeQty, margin: (Number(lot.margin) || 0) * ratio } },
                            { new: true },
                        );
                    }
                    const recorded = await _recordClose(userId, lot, closeQty, entryPrice, 'manual', now);
                    totalPnl += recorded.pnl;
                    remaining -= closeQty;
                }
                if (remaining > 1e-12 && side === 'Sell') {
                    throw new Error(`Demo spot sell exceeds holdings for ${symbol}.`);
                }
                await DemoAccount.updateOne({ userId }, { $inc: { balance: totalPnl } });
                if (remaining <= 1e-12) {
                    return finish({
                        ok: true, orderId, qty, price: entryPrice, quoteQty: entryPrice * qty, sl, tp,
                        leverage: 1, market, orderType, exchange: 'demo', symbol, side,
                        pnl: totalPnl, fee: entryFee, time: now.toISOString(),
                        order: { orderId, tradeId: orderId, status: 'FILLED', price: entryPrice, units: qty, time: now.toISOString(), type: orderType.toUpperCase() },
                    });
                }
                // Remaining buy quantity opens inventory below.
                qty = remaining;
            }

            // TERM-25 netting: a manual add-on to the same symbol/side/market
            // merges into the existing manual position (weighted entry), so
            // close/protection identity stays one leg. Bot lots stay separate.
            const existing = market !== 'spot' ? processed.positions.find((p) => (
                p.symbol === symbol && p.side === side && p.market === market
                && (p.source === 'terminal' || p.source === 'limit')
                && Number(p.leverage) === Number(marginInfo.leverage)
            )) : null;
            if (existing) {
                if ((sl > 0 && Number(existing.sl) > 0 && Math.abs(sl - Number(existing.sl)) > 1e-12)
                    || (tp > 0 && Number(existing.tp) > 0 && Math.abs(tp - Number(existing.tp)) > 1e-12)) {
                    throw new Error(`A manual ${symbol} ${side} position already exists with different SL/TP. Edit its protection instead of adding with conflicting levels.`);
                }
                const oldQty = Number(existing.qty) || 0;
                const newQty = oldQty + qty;
                const avgEntry = ((Number(existing.entryPrice) || 0) * oldQty + entryPrice * qty) / newQty;
                await DemoPosition.findOneAndUpdate(
                    { _id: existing._id },
                    {
                        $set: {
                            qty: newQty,
                            entryPrice: avgEntry,
                            margin: (Number(existing.margin) || 0) + marginInfo.margin,
                            entryFee: (Number(existing.entryFee) || 0) + entryFee,
                            sl: sl > 0 ? sl : (Number(existing.sl) || 0),
                            tp: tp > 0 ? tp : (Number(existing.tp) || 0),
                            quoteToAccountRate: marginInfo.quoteRate,
                        },
                    },
                    { new: true },
                );
                if (entryFee > 0) await DemoAccount.updateOne({ userId }, { $inc: { balance: -entryFee } });
                return finish({
                    ok: true, orderId: existing.orderId || orderId, qty: newQty, filledQty: qty,
                    price: entryPrice, avgPrice: avgEntry, quoteQty: entryPrice * qty, sl, tp,
                    leverage: marginInfo.leverage, market, orderType, exchange: 'demo',
                    symbol, side, fee: entryFee, time: now.toISOString(), netted: true,
                    order: { orderId: existing.orderId || orderId, tradeId: existing.orderId || orderId, status: 'FILLED', price: entryPrice, units: qty, time: now.toISOString(), type: orderType.toUpperCase() },
                });
            }

            await DemoPosition.create({
                userId, orderId, symbol, assetClass, market, side, qty, entryPrice,
                leverage: marginInfo.leverage, margin: marginInfo.margin, marginRate: marginInfo.marginRate,
                quoteToAccountRate: marginInfo.quoteRate, sl, tp, source: 'terminal', openedAt: now,
                clientOrderId: idemKey || '', entryFee,
            });
            if (entryFee > 0) await DemoAccount.updateOne({ userId }, { $inc: { balance: -entryFee } });
            return finish({
                ok: true, orderId, qty, executedQty: qty, status: 'FILLED', price: entryPrice, quoteQty: entryPrice * qty, sl, tp,
                leverage: marginInfo.leverage, market, orderType, exchange: 'demo',
                symbol, side, fee: entryFee, time: now.toISOString(),
                order: { orderId, tradeId: orderId, status: 'FILLED', price: entryPrice, units: qty, time: now.toISOString(), type: orderType.toUpperCase() },
            });
        } catch (error) {
            if (claimRecord) await idempotency.fail({ record: claimRecord, error }).catch(() => {});
            throw error;
        }
    });
}

// Used by strategyBot for bot entries. Sizing / protection are calculated by
// the bot; this only checks margin, fills at the live price and opens the
// position (so manual terminal positions and bot positions share one account).
async function openBotPosition(userId, opts = {}) {
    return withLock(userId, async () => {
        const processed = await _processUnlocked(userId);
        if (!processed) throw new Error('Scanr demo account is not available.');
        const assetClass = opts.assetClass === 'forex' ? 'forex' : 'crypto';
        const symbol = normalizeSymbol(opts.symbol, assetClass);
        const side = /sell|short/i.test(String(opts.side || '')) ? 'Sell' : 'Buy';
        const qty = Number(opts.qty);
        if (!(qty > 0)) throw new Error('Calculated demo order size is zero.');
        const live = await getPrice(assetClass, symbol);
        const markRef = Number(opts.price) > 0 ? Number(opts.price) : live;
        const prices = new Map(processed.prices);
        prices.set(priceKey(assetClass, symbol), live);
        const market = assetClass === 'forex' ? 'forex' : 'futures';
        const marginInfo = await _marginInfo(assetClass, symbol, qty, markRef, opts.leverage, market);
        // TERM-22: bot demo fills pay the same spread/slippage/commission.
        const entryPrice = _takerFillPrice(assetClass, symbol, markRef, side, marginInfo.inst || null);
        const entryFee = _commission(assetClass, entryPrice * qty * (marginInfo.quoteRate || 1), false);
        const previewPositions = processed.positions.map((p) => ({
            ...p, unrealizedPnl: _unrealized(p, prices.get(priceKey(p.assetClass, p.symbol, p.market))),
        }));
        const summary = _summarize(processed.account, previewPositions, processed.orders.length, processed.orders.reduce((sum, o) => sum + _reservedMarginOf(o), 0));
        if (marginInfo.margin > summary.marginAvailable + 0.01) {
            throw new Error(`Insufficient demo margin: needs $${marginInfo.margin.toFixed(2)}, $${summary.marginAvailable.toFixed(2)} available.`);
        }
        const orderId = await _nextId(userId, 'DM');
        const now = new Date();
        await DemoPosition.create({
            userId, orderId, symbol, assetClass, market, side, qty, entryPrice,
            leverage: marginInfo.leverage, margin: marginInfo.margin, marginRate: marginInfo.marginRate,
            quoteToAccountRate: marginInfo.quoteRate, sl: Number(opts.sl) || 0, tp: Number(opts.tp) || 0,
            source: 'bot', strategyId: String(opts.strategyId || ''), botTradeId: String(opts.botTradeId || ''),
            // BOT-02: deterministic client order id so a retried entry is recognised.
            clientOrderId: String(opts.clientOrderId || ''), entryFee, openedAt: now,
        });
        if (entryFee > 0) await DemoAccount.updateOne({ userId }, { $inc: { balance: -entryFee } });
        return {
            orderId, tradeId: orderId, qty, entryPrice, sl: Number(opts.sl) || 0, tp: Number(opts.tp) || 0,
            leverage: marginInfo.leverage, accountCurrency: CURRENCY,
            quoteToAccountRate: marginInfo.quoteRate, leverageRatio: marginInfo.leverage,
            clientOrderId: String(opts.clientOrderId || ''),
        };
    });
}

async function closePosition(userId, body = {}) {
    return withLock(userId, async () => {
        const processed = await _processUnlocked(userId);
        if (!processed) throw new Error('Scanr demo account is not available.');
        const assetClass = assetClassFor(body.symbol, body.assetClass || (body.market === 'forex' ? 'forex' : ''));
        const symbol = normalizeSymbol(body.symbol, assetClass);
        if (!symbol) throw new Error('Symbol is required.');
        // DASH-02: every close must name the side (and account is the signed-in demo wallet).
        const rawSide = String(body.side || '').trim().toLowerCase();
        const sideFilter = rawSide === 'buy' || rawSide === 'long' ? 'Buy' : rawSide === 'sell' || rawSide === 'short' ? 'Sell' : '';
        if (!sideFilter) throw new Error('Close side (Buy/Sell) is required so only the intended demo position is closed.');
        // TERM-26: strict units — exact ALL, or a positive number. No abs(),
        // no substring 'all' matching, no silent clamping of over-closes.
        const rawUnits = body.units ?? body.qty;
        const closeAll = rawUnits === undefined || rawUnits === null || rawUnits === ''
            || (typeof rawUnits === 'string' && rawUnits.trim().toUpperCase() === 'ALL');
        const units = closeAll ? null : Number(rawUnits);
        if (!closeAll && (!Number.isFinite(units) || units <= 0)) {
            throw new Error('Units must be ALL or a positive number.');
        }

        // BOT-03: a bot close is scoped to its own position (botTradeId, or the
        // recorded entry order id for legacy trades) so manual / other bots'
        // positions on the same symbol and side are never closed with it.
        // TERM-25: an unscoped (manual) close only touches manual positions by
        // default; closing bot positions requires an explicit scope:'all' or
        // the bot's own ids.
        const scope = {};
        if (body.botTradeId) scope.botTradeId = String(body.botTradeId);
        else if (body.orderId) scope.orderId = String(body.orderId);
        const manualOnly = !body.botTradeId && !body.orderId && body.scope !== 'all';
        const query = {
            userId,
            ...(body.symbol ? { symbol } : {}),
            side: sideFilter,
            ...scope,
            ...(manualOnly ? { source: { $in: ['terminal', 'limit'] } } : {}),
        };
        let allPositions = await DemoPosition.find(query).sort({ openedAt: 1, _id: 1 });
        if (!allPositions.length && body.botTradeId && body.orderId) {
            allPositions = await DemoPosition.find({
                userId,
                ...(body.symbol ? { symbol } : {}),
                side: sideFilter,
                orderId: String(body.orderId),
            }).sort({ openedAt: 1, _id: 1 });
        }
        if (!allPositions.length) {
            throw new Error(manualOnly
                ? `No open manual demo position for ${body.symbol || symbol}. Bot positions are not closed by a manual close.`
                : `No open demo position for ${body.symbol || symbol}.`);
        }
        const totalOpen = allPositions.reduce((sum, pos) => sum + (Number(pos.qty) || 0), 0);
        if (!closeAll && units > totalOpen + 1e-12) {
            throw new Error(`Close quantity ${units} exceeds the open ${sideFilter} position (${totalOpen}) for ${symbol}. Nothing was closed.`);
        }

        // TERM-26/27: price outage fails the close retryably BEFORE any
        // mutation — never close at the entry price. Forex conversion uses
        // the current rate; lookup failure also rejects.
        const marks = new Map();
        for (const pos of allPositions) {
            const key = priceKey(pos.assetClass, pos.symbol, pos.market);
            if (!marks.has(key)) {
                const mark = await getPrice(pos.assetClass, pos.symbol); // throws on outage
                let inst = null;
                let quoteRateCurrent = null;
                if (pos.assetClass === 'forex') {
                    const meta = await _forexMeta(pos.symbol, mark); // throws on conversion failure
                    inst = meta.inst;
                    quoteRateCurrent = meta.quoteRate;
                }
                marks.set(key, { mark, inst, quoteRateCurrent });
            }
        }

        let remaining = closeAll ? Infinity : units;
        let totalQty = 0;
        let totalPnl = 0;
        let notional = 0;
        let firstOrderId = '';
        let closedSide = '';
        const now = new Date();
        const closedForJournal = [];

        for (const pos of allPositions) {
            if (remaining <= 0) break;
            const posQty = Number(pos.qty) || 0;
            const closeQty = closeAll ? posQty : Math.min(posQty, remaining);
            if (!(closeQty > 0)) continue;
            const { mark, inst, quoteRateCurrent } = marks.get(priceKey(pos.assetClass, pos.symbol, pos.market));
            // TERM-22: manual close is a taker fill (spread + slippage).
            const exitPrice = _takerFillPrice(pos.assetClass, pos.symbol, mark, pos.side === 'Buy' ? 'Sell' : 'Buy', inst);
            const posWithRate = { ...(pos.toObject ? pos.toObject() : pos), quoteRateCurrent };
            let removedFull = null;
            let priorPartial = null;
            if (closeAll || closeQty >= posQty - 1e-12) {
                removedFull = await DemoPosition.findOneAndDelete({ _id: pos._id });
                if (!removedFull) continue;
            } else {
                priorPartial = { qty: posQty, margin: Number(pos.margin) || 0, entryFee: Number(pos.entryFee) || 0 };
                const ratio = (posQty - closeQty) / posQty;
                const updated = await DemoPosition.findOneAndUpdate(
                    { _id: pos._id },
                    { $set: { qty: posQty - closeQty, margin: (Number(pos.margin) || 0) * ratio, entryFee: (Number(pos.entryFee) || 0) * ratio } },
                    { new: true },
                );
                if (!updated) continue;
            }
            let recorded;
            try {
                recorded = await _recordClose(userId, posWithRate, closeQty, exitPrice, 'manual', now);
            } catch (error) {
                // TERM-28 compensation: restore the claimed position state.
                if (removedFull) {
                    const { _id, ...rest } = removedFull.toObject ? removedFull.toObject() : removedFull;
                    await DemoPosition.create({ _id, ...rest }).catch(() => {});
                } else if (priorPartial) {
                    await DemoPosition.findOneAndUpdate({ _id: pos._id }, { $set: priorPartial }, { new: true }).catch(() => {});
                }
                throw error;
            }
            closedForJournal.push({ tradeId: recorded.tradeId, closeQty, exitPrice, pnl: recorded.pnl, exitSide: pos.side === 'Buy' ? 'SELL' : 'BUY' });
            totalQty += closeQty;
            totalPnl += recorded.pnl;
            notional += closeQty * exitPrice;
            if (!firstOrderId) firstOrderId = pos.orderId || '';
            closedSide = pos.side;
            if (!closeAll) remaining -= closeQty;
        }
        if (!closedForJournal.length) throw new Error(`No open demo position for ${body.symbol || symbol}.`);
        await DemoAccount.updateOne({ userId }, { $inc: { balance: totalPnl } });
        const avgExit = totalQty > 0 ? notional / totalQty : 0;
        const result = {
            orderId: firstOrderId || null, tradeId: firstOrderId || '',
            side: closedSide, price: avgExit, pnl: totalPnl, units: totalQty, qty: totalQty,
            status: 'FILLED', closedAt: now, time: now.toISOString(),
        };
        return {
            ok: true, closed: true, symbol, side: closedSide, price: avgExit, pnl: totalPnl,
            qty: totalQty, units: totalQty, closedAt: now, order: result, result,
        };
    });
}

async function cancelOrder(userId, body = {}) {
    return withLock(userId, async () => {
        await _processUnlocked(userId);
        const orderId = String(body.orderId || '').trim();
        if (!orderId) throw new Error('orderId is required.');
        const filter = { userId, orderId, status: 'open' };
        if (body.symbol) filter.symbol = normalizeSymbol(body.symbol, assetClassFor(body.symbol));
        const deleted = await DemoOrder.findOneAndDelete(filter);
        if (!deleted) throw new Error('Order not found or already filled.');
        return { ok: true, orderId };
    });
}

async function setProtection(userId, body = {}) {
    return withLock(userId, async () => {
        const processed = await _processUnlocked(userId);
        if (!processed) throw new Error('Scanr demo account is not available.');
        const assetClass = assetClassFor(body.symbol, body.assetClass || (body.market === 'forex' ? 'forex' : ''));
        const symbol = normalizeSymbol(body.symbol, assetClass);
        if (!symbol) throw new Error('Symbol is required.');
        // DASH-06/SYS-31/TERM-12/13: side identifies the position; blank = keep, explicit
        // null/clearSl|clearTp = remove only that leg, invalid = reject with nothing changed.
        const rawSide = String(body.side || '').trim().toLowerCase();
        const sideFilter = rawSide === 'buy' || rawSide === 'long' ? 'Buy' : rawSide === 'sell' || rawSide === 'short' ? 'Sell' : '';
        if (!sideFilter) throw new Error('Position side (Buy/Sell) is required to edit this demo position.');
        const positions = await DemoPosition.find({ userId, symbol, side: sideFilter });
        if (!positions.length) throw new Error(`No open demo position for ${symbol}.`);
        let parsed;
        try { parsed = require('./utils/protectionInput').parseProtectionBody(body); } catch (e) { throw e; }
        const sl = parsed.sl.mode === 'keep' ? undefined : parsed.sl.value; // 0 = explicit clear
        const tp = parsed.tp.mode === 'keep' ? undefined : parsed.tp.value;
        const mark = await getPrice(assetClass, symbol).catch(() => 0);
        if (!(mark > 0)) throw new Error('Cannot validate SL/TP right now: no current price is available.');
        // Validate every matching lot BEFORE changing any of them (no partial updates).
        for (const pos of positions) {
            if (sl !== undefined) _validateProtection(pos.side, mark, sl, 0);
            if (tp !== undefined) _validateProtection(pos.side, mark, 0, tp);
        }
        for (const pos of positions) {
            const update = {};
            if (sl !== undefined) update.sl = sl;
            if (tp !== undefined) update.tp = tp;
            await DemoPosition.updateOne({ _id: pos._id }, { $set: update });
        }
        return { ok: true, symbol, sl: sl ?? null, tp: tp ?? null };
    });
}

async function getActualClose(userId, trade) {
    return withLock(userId, async () => {
        await _processUnlocked(userId);
        const entryOrderId = String(trade?.conditionsMet?.entryOrderId || trade?.orderId || '').trim();
        const entryTradeId = String(trade?.conditionsMet?.tradeId || '').trim();
        const query = entryOrderId
            ? { userId, orderId: entryOrderId }
            : (entryTradeId ? { userId, $or: [{ orderId: entryTradeId }, { tradeId: entryTradeId }] } : null);
        if (!query) return null;
        const closed = await DemoTrade.findOne(query).sort({ closedAt: -1 }).lean();
        if (!closed) return null;
        return {
            exitPrice: Number(closed.exitPrice) || null,
            pnl: Number(closed.pnl) || 0,
            closedAt: closed.closedAt || new Date(),
            source: 'exchange',
        };
    });
}

async function setBotTradeId(userId, orderId, botTradeId) {
    if (!orderId || !botTradeId) return;
    // TERM-28: every demo mutation goes through the same per-user lock.
    return withLock(userId, async () => {
        await DemoPosition.updateMany({ userId, orderId, source: 'bot' }, { $set: { botTradeId: String(botTradeId) } }).catch(() => {});
    });
}

// BOT-02: look up a demo bot position by its deterministic client order id
// (used to adopt an entry after an ambiguous failure instead of re-opening it).
async function findBotPositionByClientId(userId, clientOrderId) {
    const cid = String(clientOrderId || '');
    if (!cid) return null;
    return DemoPosition.findOne({ userId, clientOrderId: cid, source: 'bot' }).lean().catch(() => null);
}

let engineTimer = null;
let engineBusy = false;
// TERM-28: the trigger engine is single-leader. One instance holds a DB lease
// and runs the loop; other instances stay passive instead of double-filling.
// (API mutations are serialized per user in-process and use atomic claims;
// running multiple API instances against one demo DB is still not supported
// for concurrent writes to the same account — see STATUS caveats.)
const _instanceId = `${process.pid}-${Date.now().toString(36)}`;
let _leaseHeldUntil = 0;
async function _acquireEngineLease() {
    if (Date.now() < _leaseHeldUntil) return true;
    try {
        const { InstanceLease } = require('./models');
        const now = new Date();
        const doc = await InstanceLease.findOneAndUpdate(
            { name: 'demo-engine', $or: [{ owner: _instanceId }, { expiresAt: { $lte: now } }] },
            { $set: { owner: _instanceId, expiresAt: new Date(Date.now() + 30000) } },
            { new: true },
        );
        if (doc) { _leaseHeldUntil = Date.now() + 20000; return true; }
        // No doc matched: either no lease exists yet (create it) or another
        // live instance holds it.
        try {
            await InstanceLease.create({ name: 'demo-engine', owner: _instanceId, expiresAt: new Date(Date.now() + 30000) });
            _leaseHeldUntil = Date.now() + 20000;
            return true;
        } catch (error) {
            if (error?.code === 11000) return false;
            throw error;
        }
    } catch (_) {
        // Lease store unavailable (e.g. DB not connected in tests): fall back
        // to in-process behaviour rather than silently stopping triggers.
        return true;
    }
}
async function processActiveAccounts() {
    if (engineBusy) return;
    if (!(await _acquireEngineLease())) return;
    engineBusy = true;
    try {
        const [posUsers, orderUsers] = await Promise.all([
            DemoPosition.distinct('userId'),
            DemoOrder.distinct('userId', { status: 'open' }),
        ]);
        const users = [...new Set([...posUsers, ...orderUsers].map(String))];
        let cursor = 0;
        const worker = async () => {
            while (cursor < users.length) {
                const userId = users[cursor++];
                try { await withLock(userId, () => _processUnlocked(userId)); } catch (_) { /* next tick */ }
            }
        };
        await Promise.all(Array.from({ length: Math.min(4, Math.max(1, users.length)) }, () => worker()));
    } finally {
        engineBusy = false;
    }
}

function startEngine(intervalMs = 12000) {
    if (engineTimer) return engineTimer;
    engineTimer = setInterval(() => { processActiveAccounts().catch(() => {}); }, intervalMs);
    if (typeof engineTimer.unref === 'function') engineTimer.unref();
    return engineTimer;
}

module.exports = {
    STARTING_BALANCE,
    CURRENCY,
    getPrice,
    getPriceMap,
    createOrReset,
    deleteAccount,
    status,
    accountSummary,
    listPositions,
    listPositionsForBot,
    listOrders,
    assets,
    history,
    placeOrder,
    openBotPosition,
    closePosition,
    cancelOrder,
    setProtection,
    getActualClose,
    setBotTradeId,
    findBotPositionByClientId,
    processActiveAccounts,
    startEngine,
    _internal: {
        _priceCache, _processUnlocked, priceKey, DEMO_COSTS,
        takerFillPrice: _takerFillPrice, commission: _commission, fundingAccrued: _fundingAccrued,
        triggerExit: _triggerExit, reservedMarginOf: _reservedMarginOf, summarize: _summarize,
        liquidationPrice: _liquidationPrice, maintenanceMarginRate: _maintenanceMarginRate,
        CRYPTO_MAINTENANCE_MARGIN_RATE, LIQUIDATION_SLIPPAGE_RATE,
    },
};
