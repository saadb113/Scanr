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

function priceKey(assetClass, symbol) {
    return `${assetClass}:${String(symbol || '').toUpperCase()}`;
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

async function getPrice(assetClass, symbol) {
    const sym = normalizeSymbol(symbol, assetClass);
    const key = priceKey(assetClass, sym);
    const hit = _priceCache.get(key);
    if (hit && Date.now() - hit.at < PRICE_TTL_MS) return hit.price;

    let price = 0;
    if (assetClass === 'forex') {
        const t = await forexData.getTicker(sym);
        price = Number(t?.price) || 0;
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
        unique.set(priceKey(assetClass, row.symbol), { assetClass, symbol: row.symbol });
    }
    const map = new Map();
    await Promise.all([...unique.entries()].map(async ([key, row]) => {
        try {
            map.set(key, await getPrice(row.assetClass, row.symbol));
        } catch (_) { /* no live price; caller falls back to entry price */ }
    }));
    return map;
}

async function _forexMeta(symbol, price) {
    const sym = normalizeSymbol(symbol, 'forex');
    const inst = await instruments.getInstrument(sym);
    const marginRate = forexMath.marginRateFor(inst || {});
    let quoteRate = forexMath.selfQuoteToAccountRate({
        base: inst?.base, quote: inst?.quote, accountCurrency: CURRENCY, price,
    });
    if (quoteRate == null) {
        try {
            quoteRate = await forexData.getQuoteToAccountRate(inst || { base: sym.split('_')[0], quote: sym.split('_')[1] }, price, CURRENCY);
        } catch (_) { quoteRate = 1; }
    }
    return { inst, marginRate, quoteRate: Number(quoteRate) || 1 };
}

async function _marginInfo(assetClass, symbol, qty, price, leverage, market) {
    if (assetClass === 'forex') {
        const meta = await _forexMeta(symbol, price);
        const margin = forexMath.estimateForexMargin({
            units: qty, price, instrument: meta.inst, accountCurrency: CURRENCY, quoteToAccountRate: meta.quoteRate,
        });
        return {
            margin: Number(margin) || 0,
            leverage: meta.marginRate > 0 ? Math.round(1 / meta.marginRate) : 100,
            marginRate: meta.marginRate,
            quoteRate: meta.quoteRate,
        };
    }
    const lev = market === 'spot' ? 1 : Math.max(1, Math.min(125, Math.round(Number(leverage) || 1)));
    return { margin: (qty * price) / lev, leverage: lev, marginRate: 1 / lev, quoteRate: 1 };
}

function _unrealized(position, markPrice) {
    const mark = Number(markPrice) > 0 ? Number(markPrice) : Number(position.entryPrice) || 0;
    const dir = position.side === 'Buy' ? 1 : -1;
    const rate = position.assetClass === 'forex' ? (Number(position.quoteToAccountRate) || 1) : 1;
    return (mark - (Number(position.entryPrice) || 0)) * (Number(position.qty) || 0) * dir * rate;
}

function _summarize(account, positions, pendingOrders) {
    const balance = Number(account?.balance) || 0;
    const unrealized = positions.reduce((sum, p) => sum + (Number(p.unrealizedPnl) || 0), 0);
    const marginUsed = positions.reduce((sum, p) => sum + (Number(p.margin) || 0), 0);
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
    };
}

async function _nextId(userId, prefix) {
    const doc = await DemoAccount.findOneAndUpdate({ userId }, { $inc: { orderSeq: 1 } }, { new: true });
    const seq = doc?.orderSeq || Date.now();
    return `${prefix}-${Date.now().toString(36).toUpperCase()}-${seq}`;
}

function _validateProtection(side, refPrice, sl, tp) {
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
    };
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
    let balanceDelta = 0;
    let openPositions = [...positions];

    // 1) SL / TP triggers on open positions (checked against live price).
    for (const pos of positions) {
        const mark = prices.get(priceKey(pos.assetClass, pos.symbol));
        if (!(mark > 0)) continue;
        let exitPrice = 0;
        let reason = '';
        if (pos.sl > 0 && (pos.side === 'Buy' ? mark <= pos.sl : mark >= pos.sl)) {
            exitPrice = pos.sl; reason = 'sl';
        } else if (pos.tp > 0 && (pos.side === 'Buy' ? mark >= pos.tp : mark <= pos.tp)) {
            exitPrice = pos.tp; reason = 'tp';
        }
        if (!reason) {
            // TERM-21: maintenance-margin liquidation. A protective SL between the
            // mark and the liquidation price above already wins; otherwise the
            // position is closed at the liquidation price with adverse slippage.
            const liq = _liquidationPrice(pos);
            const through = liq > 0 && (pos.side === 'Buy' ? mark <= liq : mark >= liq);
            if (through) {
                exitPrice = pos.side === 'Buy'
                    ? liq * (1 - LIQUIDATION_SLIPPAGE_RATE)
                    : liq * (1 + LIQUIDATION_SLIPPAGE_RATE);
                reason = 'liquidation';
            }
        }
        if (!reason) continue;
        const removed = await DemoPosition.findOneAndDelete({ _id: pos._id });
        if (!removed) continue;
        let pnl = _unrealized(removed, exitPrice);
        if (reason === 'liquidation') {
            // Isolated margin: the loss on a liquidated position is capped at its
            // posted margin, so a gap through liquidation cannot drive equity negative.
            const postedMargin = Math.max(0, Number(removed.margin) || 0);
            if (postedMargin > 0) pnl = Math.max(pnl, -postedMargin);
        }
        const tradeId = await _nextId(userId, 'DTR');
        await DemoTrade.create({
            userId, tradeId, orderId: removed.orderId || '',
            symbol: removed.symbol, assetClass: removed.assetClass, market: removed.market,
            side: removed.side, exitSide: removed.side === 'Buy' ? 'SELL' : 'BUY',
            qty: removed.qty, entryPrice: removed.entryPrice, exitPrice, pnl,
            leverage: removed.leverage || 1, quoteToAccountRate: removed.quoteToAccountRate || 1,
            closeReason: reason, source: removed.source || 'terminal',
            strategyId: removed.strategyId || '', botTradeId: removed.botTradeId || '',
            openedAt: removed.openedAt || removed.createdAt || new Date(), closedAt: new Date(),
        });
        balanceDelta += pnl;
        openPositions = openPositions.filter((p) => String(p._id) !== String(pos._id));
        if (reason === 'liquidation') {
            // TERM-21: tell the user their demo position was liquidated.
            try {
                require('./notifications').notifyTrade(userId, {
                    title: `Liquidated: ${removed.symbol} ${removed.side === 'Buy' ? 'LONG' : 'SHORT'} (demo)`,
                    body: `Maintenance margin reached. Closed at ${exitPrice.toFixed(exitPrice < 10 ? 5 : 2)} · ${removed.leverage || 1}× · PnL ${pnl.toFixed(2)} USD`,
                    link: '/terminal',
                    data: { symbol: removed.symbol, side: removed.side, entryPrice: removed.entryPrice, exitPrice, pnl, leverage: removed.leverage || 1, event: 'demo_liquidation', venue: 'demo' },
                }).catch(() => {});
            } catch (_) { /* notification failure must never block the close */ }
        }
    }

    // 2) Pending limit orders that the live price has crossed.
    for (const order of orders) {
        const mark = prices.get(priceKey(order.assetClass, order.symbol));
        if (!(mark > 0)) continue;
        const crossed = order.side === 'Buy' ? mark <= order.price : mark >= order.price;
        if (!crossed) continue;
        const removedOrder = await DemoOrder.findOneAndDelete({ _id: order._id, status: 'open' });
        if (!removedOrder) continue;
        const fillPrice = order.price;
        const marginInfo = await _marginInfo(order.assetClass, order.symbol, order.qty, fillPrice, order.leverage, order.market);
        const previewAccount = { ...account, balance: (Number(account.balance) || 0) + balanceDelta };
        const previewPositions = openPositions.map((p) => _positionView(p, prices.get(priceKey(p.assetClass, p.symbol))));
        // Newly opened positions from earlier limit fills this pass have no mark
        // yet; use entry price (pnl 0) so their margin still counts.
        const plainPositions = openPositions.map((p) => ({ ...p, unrealizedPnl: _unrealized(p, prices.get(priceKey(p.assetClass, p.symbol))) }));
        const summary = _summarize(previewAccount, plainPositions, 0);
        if (marginInfo.margin > summary.marginAvailable + 0.01) continue; // not enough margin: drop the order
        const openedAt = new Date();
        const position = await DemoPosition.create({
            userId, orderId: order.orderId, symbol: order.symbol, assetClass: order.assetClass,
            market: order.market, side: order.side, qty: order.qty, entryPrice: fillPrice,
            leverage: marginInfo.leverage, margin: marginInfo.margin, marginRate: marginInfo.marginRate,
            quoteToAccountRate: marginInfo.quoteRate, sl: order.sl || 0, tp: order.tp || 0,
            source: order.source || 'limit', strategyId: order.strategyId || '', openedAt,
        });
        openPositions.push(position.toObject());
        // Drop the filled order from the local list so it isn't listed again.
        prices.set(priceKey(order.assetClass, order.symbol), mark);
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
        const positions = processed.positions.map((p) => ({ ...p, unrealizedPnl: _unrealized(p, processed.prices.get(priceKey(p.assetClass, p.symbol))) }));
        const summary = _summarize(processed.account, positions, processed.orders.length);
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
        const positions = processed.positions.map((p) => ({ ...p, unrealizedPnl: _unrealized(p, processed.prices.get(priceKey(p.assetClass, p.symbol))) }));
        return _summarize(processed.account, positions, processed.orders.length);
    });
}

async function listPositions(userId, assetClass = '') {
    return withLock(userId, async () => {
        const processed = await _processUnlocked(userId);
        if (!processed) return [];
        const filter = assetClass === 'forex' || assetClass === 'crypto' ? assetClass : '';
        return processed.positions
            .filter((p) => !filter || p.assetClass === filter)
            .map((p) => _positionView(p, processed.prices.get(priceKey(p.assetClass, p.symbol))));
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
        return processed.orders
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
            orderStatus: 'PENDING',
            createdTime: o.createdAt ? new Date(o.createdAt).getTime() : null,
            leverage: Number(o.leverage) || 1,
        }));
    });
}

async function assets(userId, market = 'futures') {
    return withLock(userId, async () => {
        const processed = await _processUnlocked(userId);
        if (!processed) return null;
        const positions = processed.positions.map((p) => ({ ...p, unrealizedPnl: _unrealized(p, processed.prices.get(priceKey(p.assetClass, p.symbol))) }));
        const summary = _summarize(processed.account, positions, processed.orders.length);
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
        if (!(qty > 0) && Number(body.lots) > 0) qty = Number(body.lots) * 100000;
        if (!Number.isFinite(qty) || qty <= 0) throw new Error('Enter a positive order size.');
        if (assetClass === 'forex') qty = Math.floor(qty);
        else qty = Number(qty.toFixed(8));
        if (!(qty > 0)) throw new Error('Enter a positive order size.');
        const price = Number(body.price) || 0;
        if (!Number.isFinite(price) || price < 0) throw new Error('Price must be a positive number.');
        if (orderType === 'Limit' && !(price > 0)) throw new Error('Limit price is required.');
        const sl = terminalInput.parseProtectionValue(body.sl, 'Stop loss');
        const tp = terminalInput.parseProtectionValue(body.tp, 'Take profit');

        const mark = await getPrice(assetClass, symbol);
        const prices = new Map(processed.prices);
        prices.set(priceKey(assetClass, symbol), mark);
        const refPrice = orderType === 'Limit' ? price : mark;
        _validateProtection(side, refPrice, sl, tp);

        const marginInfo = await _marginInfo(assetClass, symbol, qty, refPrice, body.leverage, market);
        const previewPositions = processed.positions.map((p) => ({
            ...p, unrealizedPnl: _unrealized(p, prices.get(priceKey(p.assetClass, p.symbol))),
        }));
        const summary = _summarize(processed.account, previewPositions, processed.orders.length);
        if (marginInfo.margin > summary.marginAvailable + 0.01) {
            throw new Error(`Insufficient demo margin: this order needs $${marginInfo.margin.toFixed(2)}, $${summary.marginAvailable.toFixed(2)} is available.`);
        }

        const orderId = await _nextId(userId, 'DM');
        const now = new Date();
        if (orderType === 'Limit') {
            await DemoOrder.create({
                userId, orderId, symbol, assetClass, market, side, orderType: 'Limit', price, qty,
                leverage: marginInfo.leverage, marginMode,
                sl, tp, source: 'terminal', status: 'open', createdAt: now,
            });
            return {
                ok: true, orderId, qty, price, sl, tp, leverage: marginInfo.leverage, market, orderType: 'Limit', exchange: 'demo',
                symbol, side, time: now.toISOString(),
                order: { orderId, tradeId: '', status: 'PENDING', price, units: qty, time: now.toISOString(), type: 'LIMIT' },
            };
        }

        const entryPrice = mark;
        await DemoPosition.create({
            userId, orderId, symbol, assetClass, market, side, qty, entryPrice,
            leverage: marginInfo.leverage, margin: marginInfo.margin, marginRate: marginInfo.marginRate,
            quoteToAccountRate: marginInfo.quoteRate, sl, tp, source: 'terminal', openedAt: now,
        });
        return {
            ok: true, orderId, qty, price: entryPrice, quoteQty: entryPrice * qty, sl, tp,
            leverage: marginInfo.leverage, market, orderType: 'Market', exchange: 'demo',
            symbol, side, time: now.toISOString(),
            order: { orderId, tradeId: orderId, status: 'FILLED', price: entryPrice, units: qty, time: now.toISOString(), type: 'MARKET' },
        };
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
        const entryPrice = Number(opts.price) > 0 ? Number(opts.price) : live;
        const prices = new Map(processed.prices);
        prices.set(priceKey(assetClass, symbol), live);
        const market = assetClass === 'forex' ? 'forex' : 'futures';
        const marginInfo = await _marginInfo(assetClass, symbol, qty, entryPrice, opts.leverage, market);
        const previewPositions = processed.positions.map((p) => ({
            ...p, unrealizedPnl: _unrealized(p, prices.get(priceKey(p.assetClass, p.symbol))),
        }));
        const summary = _summarize(processed.account, previewPositions, processed.orders.length);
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
            clientOrderId: String(opts.clientOrderId || ''), openedAt: now,
        });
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
        const rawUnits = body.units ?? body.qty;
        const closeAll = rawUnits === undefined || rawUnits === null || rawUnits === '' || /all/i.test(String(rawUnits));
        const units = closeAll ? null : Math.abs(Number(rawUnits));
        if (!closeAll && !(units > 0)) throw new Error('Units must be ALL or a positive number.');

        // BOT-03: a bot close is scoped to its own position (botTradeId, or the
        // recorded entry order id for legacy trades) so manual / other bots'
        // positions on the same symbol and side are never closed with it.
        const scope = {};
        if (body.botTradeId) scope.botTradeId = String(body.botTradeId);
        else if (body.orderId) scope.orderId = String(body.orderId);
        let allPositions = await DemoPosition.find({
            userId,
            ...(body.symbol ? { symbol } : {}),
            side: sideFilter,
            ...scope,
        }).sort({ openedAt: 1, _id: 1 });
        if (!allPositions.length && body.botTradeId && body.orderId) {
            allPositions = await DemoPosition.find({
                userId,
                ...(body.symbol ? { symbol } : {}),
                side: sideFilter,
                orderId: String(body.orderId),
            }).sort({ openedAt: 1, _id: 1 });
        }
        if (!allPositions.length) throw new Error(`No open demo position for ${body.symbol || symbol}.`);

        const mark = await getPrice(assetClass, symbol).catch(() => 0);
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
            const exitPrice = (await getPrice(pos.assetClass, pos.symbol).catch(() => 0)) || Number(pos.entryPrice) || 0;
            const pnl = _unrealized(pos, exitPrice) * (closeQty / (posQty || 1));
            if (closeAll || closeQty >= posQty - 1e-12) {
                const removed = await DemoPosition.findOneAndDelete({ _id: pos._id });
                if (!removed) continue;
            } else {
                const ratio = (posQty - closeQty) / posQty;
                const updated = await DemoPosition.findOneAndUpdate(
                    { _id: pos._id },
                    { $set: { qty: posQty - closeQty, margin: (Number(pos.margin) || 0) * ratio } },
                    { new: true },
                );
                if (!updated) continue;
            }
            const tradeId = await _nextId(userId, 'DTR');
            const exitSide = pos.side === 'Buy' ? 'SELL' : 'BUY';
            await DemoTrade.create({
                userId, tradeId, orderId: pos.orderId || '',
                symbol: pos.symbol, assetClass: pos.assetClass, market: pos.market,
                side: pos.side, exitSide, qty: closeQty, entryPrice: pos.entryPrice, exitPrice, pnl,
                leverage: pos.leverage || 1, quoteToAccountRate: pos.quoteToAccountRate || 1,
                closeReason: 'manual', source: pos.source || 'terminal',
                strategyId: pos.strategyId || '', botTradeId: pos.botTradeId || '',
                openedAt: pos.openedAt || pos.createdAt || now, closedAt: now,
            });
            closedForJournal.push({ tradeId, closeQty, exitPrice, pnl, exitSide });
            totalQty += closeQty;
            totalPnl += pnl;
            notional += closeQty * exitPrice;
            if (!firstOrderId) firstOrderId = pos.orderId || '';
            closedSide = pos.side;
            if (!closeAll) remaining -= closeQty;
        }
        if (!closedForJournal.length) throw new Error(`No open demo position for ${body.symbol || symbol}.`);
        await DemoAccount.updateOne({ userId }, { $inc: { balance: totalPnl } });
        const avgExit = totalQty > 0 ? notional / totalQty : (mark || 0);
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
    await DemoPosition.updateMany({ userId, orderId, source: 'bot' }, { $set: { botTradeId: String(botTradeId) } }).catch(() => {});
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
async function processActiveAccounts() {
    if (engineBusy) return;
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
        _priceCache, _processUnlocked, priceKey,
        liquidationPrice: _liquidationPrice, maintenanceMarginRate: _maintenanceMarginRate,
        CRYPTO_MAINTENANCE_MARGIN_RATE, LIQUIDATION_SLIPPAGE_RATE,
    },
};
