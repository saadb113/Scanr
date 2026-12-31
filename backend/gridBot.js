'use strict';

// Grid Bot engine (dedicated — not a Strategy Builder strategy).
//
// A grid spreads resting limit orders across a price range. In long / neutral
// mode buys rest below the market; when a buy fills, a sell is placed one grid
// level above it (the paired take-profit). In short mode sells rest above the
// market and each filled sell gets a buy one level below it. The engine reacts
// to exchange order-status fills (default poll 5 s), re-arms the ladder,
// records each completed buy→sell / sell→buy cycle in GridFill for profit and
// journal tracking, and can trail the whole range when price breaks out.

const { GridBot, GridLevel, GridFill, BotLog, DcaBot } = require('./models');
const binanceApi = require('./binance');
const brokerLib = require('./botBroker');
const gridSlot = require('./utils/gridSlot');
const { recordGridFill } = require('./utils/gridFillRecord');

let _io = null;
let brokerOverride = null;
let timer = null;
let polling = false;
const activeBots = new Set();
const POLL_MS = Math.max(1000, Number(process.env.GRID_POLL_MS) || 5000);
// Serialize every action on one grid bot (poll pass vs. pause / resume / stop / close-all /
// delete / start) so a poll that started before the user pressed Stop can never place a
// fresh entry order after the stop/pause cancelled the ladder.
const botLocks = new Map();
function withBotLock(botId, fn) {
    const key = String(botId || '');
    const prev = botLocks.get(key) || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const tail = prev.then(() => gate);
    botLocks.set(key, tail);
    return prev.then(async () => {
        try { return await fn(); } finally {
            release();
            if (botLocks.get(key) === tail) botLocks.delete(key);
        }
    });
}

function setIO(io) { _io = io; try { require('./spotGrid').setIO(io); } catch (_) {} }
function setBrokerFactory(fn) { brokerOverride = fn || null; }
function num(v, fallback = 0) { const n = Number(v); return Number.isFinite(n) ? n : fallback; }
function round8(v) { return Number(Number(v).toFixed(8)); }

// ── pure grid math ───────────────────────────────────────────────────────────
function computeGridLevels({ lowerPrice, upperPrice, gridCount, gridMode }) {
    const lower = num(lowerPrice, 0); const upper = num(upperPrice, 0);
    const n = Math.max(2, Math.min(200, Math.round(num(gridCount, 20))));
    if (!(lower > 0) || !(upper > lower)) throw new Error('Grid range is invalid: lower price must be positive and below upper price.');
    const out = [];
    if (gridMode === 'geometric') {
        const ratio = Math.pow(upper / lower, 1 / (n - 1));
        for (let i = 0; i < n; i += 1) out.push(lower * Math.pow(ratio, i));
        out[n - 1] = upper;
    } else {
        const spacing = (upper - lower) / (n - 1);
        for (let i = 0; i < n; i += 1) out.push(lower + i * spacing);
        out[n - 1] = upper;
    }
    return out;
}

function qtyForLevel(investmentAmount, gridCount, price) {
    const perLevel = num(investmentAmount, 0) / Math.max(1, num(gridCount, 1));
    return price > 0 ? perLevel / price : 0;
}

function previewGrid(cfg, currentPrice) {
    const levels = computeGridLevels(cfg);
    const n = levels.length;
    const perLevelQuote = num(cfg.investmentAmount, 0) / n;
    const isShort = cfg.direction === 'short';
    const px = num(currentPrice, 0);
    const rows = levels.map((price, i) => ({
        levelIndex: i, price, qty: qtyForLevel(cfg.investmentAmount, n, price),
        side: (isShort ? price > px : price < px) ? (isShort ? 'sell' : 'buy') : '',
    }));
    let totalQty = 0; let estProfitPerCycle = 0; let cycles = 0;
    for (let i = 0; i < n - 1; i += 1) {
        const q = qtyForLevel(cfg.investmentAmount, n, levels[i]);
        totalQty += q;
        estProfitPerCycle += (levels[i + 1] - levels[i]) * q;
        cycles += 1;
    }
    const ordersCount = rows.filter((r) => r.side).length;
    const leverage = Math.max(1, num(cfg.leverage, 1));
    return {
        levels: rows,
        gridCount: n,
        mode: cfg.gridMode === 'geometric' ? 'geometric' : 'arithmetic',
        spacing: cfg.gridMode === 'geometric' ? null : (levels[n - 1] - levels[0]) / (n - 1),
        ratioPct: cfg.gridMode === 'geometric' ? (Math.pow(levels[n - 1] / levels[0], 1 / (n - 1)) - 1) * 100 : null,
        stepPct: ((levels[n - 1] - levels[0]) / levels[0] / (n - 1)) * 100,
        perLevelQuote,
        qtyAtMiddle: qtyForLevel(cfg.investmentAmount, n, levels[Math.floor(n / 2)]),
        totalCapital: num(cfg.investmentAmount, 0),
        marginRequired: num(cfg.investmentAmount, 0) / leverage,
        estimatedProfitPerCycle: estProfitPerCycle / Math.max(1, cycles),
        estimatedProfitRangePct: cycles ? ((estProfitPerCycle / cycles) / Math.max(1e-9, perLevelQuote)) * 100 : 0,
        initialOrders: ordersCount,
        currentPrice: px,
        inRange: px > levels[0] && px < levels[n - 1],
    };
}

// ── persistence helpers ──────────────────────────────────────────────────────
function strip(doc) {
    const o = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
    delete o._id; delete o.__v; delete o.createdAt; delete o.updatedAt;
    return o;
}
async function saveLevel(level) { await GridLevel.updateOne({ _id: level._id }, { $set: strip(level) }); }
async function saveBot(bot, patch) { const p = patch || strip(bot); await GridBot.updateOne({ _id: bot._id }, { $set: p }); }

async function addLog(bot, levelType, message) {
    try { await BotLog.create({ userId: bot.userId, strategyId: null, botType: 'grid', botId: String(bot._id), level: levelType, message }); } catch (_) {}
    if (_io) { try { _io.to(String(bot.userId)).emit('strategy:log', { level: levelType, message, timestamp: Date.now(), botType: 'grid', botId: String(bot._id) }); } catch (_) {} }
}

async function resolveBroker(bot) {
    if (brokerOverride) return brokerOverride(bot);
    return brokerLib.getBroker(bot.userId, bot.venue, bot.exchangeAccount);
}

// DCA-03: one active bot per user+market+account across grid and DCA engines.
async function assertNoConflict(userId, symbol, exchangeAccount, excludeId = null) {
    const account = String(exchangeAccount || 'binance:mainnet');
    const sym = String(symbol || '').toUpperCase();
    const query = {
        userId: String(userId), symbol: sym, exchangeAccount: account,
        status: { $in: ['starting', 'running', 'paused', 'error'] },
    };
    if (excludeId) query._id = { $ne: excludeId };
    const clash = await GridBot.findOne(query).select('_id name').lean();
    if (clash) throw new Error(`You already have an active grid bot for ${sym} on this account. Stop or delete "${clash.name || 'your grid bot'}" before starting another.`);
    const dcaClash = await DcaBot.findOne({
        userId: String(userId), symbol: sym, exchangeAccount: account,
        status: { $in: ['running', 'paused'] },
    }).select('_id name').lean();
    if (dcaClash) throw new Error(`You already have an active DCA bot for ${sym} on this account. Stop or delete "${dcaClash.name || 'your DCA bot'}" before starting a grid bot.`);
}

const roundPrice = (price, filters) => Number(binanceApi.roundToTick(price, filters.tickSize || 0.0001));
const roundQty = (qty, filters) => Number(binanceApi.roundDownToStep(qty, filters.stepSize || 0.000001));
const isShortMode = (bot) => bot.direction === 'short';
const entrySideForBot = (bot) => (isShortMode(bot) ? 'sell' : 'buy');
const exitSideForBot = (bot) => (isShortMode(bot) ? 'buy' : 'sell');

// GRID-04: cancel one resting level order AND clear its state only when the cancel
// succeeded (or the order is already gone). A failure keeps the order id on the
// level so the engine keeps tracking the order and retries on the next pass.
async function cancelLevel(broker, bot, level) {
    if (level.orderId) {
        try {
            const res = await broker.cancelOrder(bot.symbol, level.orderId);
            if (res && res.ok === false && !res.gone) throw new Error(`cancel rejected for order ${level.orderId}`);
        } catch (error) {
            await addLog(bot, 'warn', `Could not cancel order ${level.orderId} on ${bot.symbol}: ${error.message || error} — order state kept, will retry.`).catch(() => {});
            return { ok: false, orderId: level.orderId, error: String(error.message || error) };
        }
    }
    clearResting(level);
    await saveLevel(level);
    return { ok: true };
}

// Cancel every level order; throw (without touching bot state) when any cancel fails.
async function cancelLevelsOrThrow(broker, bot, levels, what) {
    const failed = [];
    for (const l of levels) {
        const r = await cancelLevel(broker, bot, l);
        if (r && r.ok === false) failed.push(String(l.orderId));
    }
    if (failed.length) {
        throw new Error(`${what}: ${failed.length} resting order(s) could not be cancelled (${failed.join(', ')}). Grid state kept so those orders remain managed; will retry.`);
    }
}

function clearResting(level) {
    level.side = ''; level.orderId = null; level.qty = 0; level.sourceLevel = null;
    level.status = level.lotQty > 0 ? 'filled' : 'empty';
    if (!(level.lotQty > 0)) { level.pendingExit = false; level.pendingExitPolls = 0; }
}

// Deterministic client order ID per bot/level/side/generation [GRID-03].
function nextGridClientId(bot, level, side) {
    level.orderSeq = (Number(level.orderSeq) || 0) + 1;
    return `grid-${String(bot._id)}-L${level.levelIndex}-${side === 'buy' ? 'b' : 's'}-${level.orderSeq}`.slice(0, 36);
}
// Placement that adopts the existing order when a timeout/duplicate-ID response is
// returned for the same client ID, instead of placing a second order.
async function placeLimitIdempotent(broker, symbol, clientId, params) {
    try { return await broker.placeLimit({ ...params, clientOrderId: clientId }); } catch (error) {
        if (clientId && typeof broker.getOrderByClientId === 'function') {
            try { const existing = await broker.getOrderByClientId(symbol, clientId); if (existing && existing.orderId) return existing; } catch (_) { /* keep original error */ }
        }
        throw error;
    }
}

async function placeEntryOnLevel(bot, level, broker, filters, qtyOverride = null) {
    const qty = qtyOverride != null ? qtyOverride : roundQty(qtyForLevel(bot.investmentAmount, bot.gridCount, level.price), filters);
    if (!(qty > 0)) throw new Error(`Grid order at ${level.price} is below the exchange minimum quantity.`);
    const side = entrySideForBot(bot);
    const clientId = nextGridClientId(bot, level, side);
    // Persist the placement intent BEFORE sending it to the exchange.
    level.side = side; level.orderId = null; level.clientId = clientId; level.qty = qty;
    level.sourceLevel = null; level.status = 'pending';
    await saveLevel(level);
    let res;
    try {
        res = await placeLimitIdempotent(broker, bot.symbol, clientId, { symbol: bot.symbol, side, price: level.price, quantity: qty, reduceOnly: false, ownerId: `grid:${bot._id}` });
    } catch (error) {
        // Keep the intent for the poll loop to reconcile by client ID when the broker supports lookup.
        if (typeof broker.getOrderByClientId !== 'function') { clearResting(level); level.clientId = ''; await saveLevel(level); }
        throw error;
    }
    level.orderId = String(res.orderId); level.qty = Number(res.origQty) || qty;
    await saveLevel(level);
    return level;
}

async function placeExitOnLevel(bot, target, levels, sourceIdx, broker, filters) {
    const lot = levels[sourceIdx];
    const qty = roundQty(lot.lotQty, filters);
    if (!(qty > 0)) {
        // GRID-07 dust: lot below step size can never exit via the ladder.
        // Keep it explicitly pending (visible, close-all/manual-close path)
        // instead of silently stranding it.
        lot.pendingExit = true;
        await saveLevel(lot);
        await addLog(bot, 'warn', `Grid lot at level ${sourceIdx} (${lot.lotQty}) is below the exchange step size and cannot rest an exit order; it stays as explicit dust for close-all/manual close.`);
        return null;
    }
    const side = exitSideForBot(bot);
    const clientId = nextGridClientId(bot, target, side);
    target.side = side; target.orderId = null; target.clientId = clientId; target.qty = qty;
    target.sourceLevel = sourceIdx; target.status = 'pending';
    await saveLevel(target);
    let res;
    try {
        res = await placeLimitIdempotent(broker, bot.symbol, clientId, { symbol: bot.symbol, side, price: target.price, quantity: qty, reduceOnly: true, ownerId: `grid:${bot._id}` });
    } catch (error) {
        if (typeof broker.getOrderByClientId !== 'function') { target.orderId = null; target.clientId = ''; target.side = ''; target.status = 'filled'; await saveLevel(target); }
        throw error;
    }
    target.orderId = String(res.orderId); target.qty = Number(res.origQty) || qty;
    await saveLevel(target);
    if (lot.pendingExit) { lot.pendingExit = false; lot.pendingExitPolls = 0; await saveLevel(lot); }
    return target;
}

function refreshInventory(bot, levels) {
    let qty = 0; let cost = 0;
    for (const l of levels) { if (num(l.lotQty, 0) > 0) { qty += Number(l.lotQty); cost += Number(l.lotQty) * Number(l.lotPrice); } }
    const sign = isShortMode(bot) ? -1 : 1;
    bot.inventoryQty = round8(sign * qty);
    bot.avgInventoryCost = qty > 0 ? cost / qty : 0;
}

// GRID-09: close inventory only as far as the venue proves execution.
// Returns { closedQty, residualQty, pnl }; lots are reduced FIFO by the
// EXECUTED quantity only. Residual/dust stays recorded and reported —
// callers must not claim flat while residualQty > 0.
async function closeAllLots(bot, levels, broker, filters, price, { reason = 'trailing', log = true } = {}) {
    const lots = levels.filter((l) => num(l.lotQty, 0) > 0);
    if (!lots.length) return { closedQty: 0, residualQty: 0, pnl: 0 };
    const totalQty = lots.reduce((sum, l) => sum + Number(l.lotQty), 0);
    const qty = roundQty(totalQty, filters);
    if (!(qty > 0)) {
        if (log) await addLog(bot, 'warn', `Grid inventory ${round8(totalQty)} ${bot.symbol} is below the exchange step size and cannot be market-closed; it remains recorded as dust/residual.`);
        return { closedQty: 0, residualQty: round8(totalQty), pnl: 0 };
    }
    const res = await broker.placeMarket({ symbol: bot.symbol, side: exitSideForBot(bot), quantity: qty, reduceOnly: true, ownerId: `grid:${bot._id}` });
    let executed = num(res.executedQty, NaN);
    let fill = num(res.avgPrice, 0) || num(res.price, 0);
    if ((!(executed >= 0) || res.fillUnknown) && res.orderId && typeof broker.getOrder === 'function') {
        try {
            const detail = await broker.getOrder(bot.symbol, res.orderId);
            if (num(detail.executedQty, NaN) >= 0) executed = num(detail.executedQty, 0);
            if (!(fill > 0)) fill = num(detail.avgPrice, 0) || num(detail.price, 0);
        } catch (_) { /* keep broker response; unknown execution stays unverified below */ }
    }
    if (!(executed >= 0)) {
        // No proof of execution: retain every lot, surface the uncertainty.
        throw new Error(`Close order for ${qty} ${bot.symbol} returned no executed quantity; inventory retained until reconciled.`);
    }
    executed = Math.min(executed, totalQty);
    if (!(fill > 0)) fill = price;
    let remaining = executed;
    let pnl = 0;
    for (const l of lots) {
        if (!(remaining > 0)) break;
        const q = Math.min(Number(l.lotQty), remaining);
        pnl += (isShortMode(bot) ? Number(l.lotPrice) - fill : fill - Number(l.lotPrice)) * q;
        l.lotQty = round8(Number(l.lotQty) - q);
        remaining = round8(remaining - q);
        if (!(l.lotQty > 0)) { l.lotQty = 0; l.lotPrice = 0; l.lotAt = null; l.pendingExit = false; l.pendingExitPolls = 0; }
        else l.pendingExit = true;
        clearResting(l);
        await saveLevel(l);
    }
    const commission = num(res.commission, 0);
    pnl = round8(pnl - commission);
    bot.realizedProfit = round8(num(bot.realizedProfit, 0) + pnl);
    bot.totalFees = round8(num(bot.totalFees, 0) + commission);
    const residualQty = round8(lots.reduce((sum, l) => sum + num(l.lotQty, 0), 0));
    if (log) await addLog(bot, residualQty > 0 ? 'warn' : 'trade',
        `Closed ${round8(executed)} of ${round8(totalQty)} ${bot.symbol} inventory at ${fill} (${reason}) → P&L ${pnl}.${residualQty > 0 ? ` Residual ${residualQty} remains recorded and managed.` : ''}`);
    return { closedQty: round8(executed), residualQty, pnl };
}

// Whole-grid exits for range grids (OANDA forex & legacy futures): TP / SL / auto-close.
function closeBehaviorFor(bot, reason) {
    if (reason === 'take_profit') return bot.behaviorOnTp || 'convert_quote';
    if (reason === 'stop_loss') return bot.behaviorOnSl || 'convert_quote';
    if (reason === 'auto_close') return bot.behaviorOnAutoClose || 'convert_quote';
    return 'cancel';
}

async function closeGridLegacy(bot, broker, filters, levels, price, reason, behavior, nowMs) {
    await cancelLevelsOrThrow(broker, bot, levels, 'Could not close the grid');
    let closedQty = 0; let residualQty = 0;
    if (behavior === 'convert_quote') {
        const closed = await closeAllLots(bot, levels, broker, filters, price, { reason });
        closedQty = closed.closedQty; residualQty = closed.residualQty;
        if (residualQty > (num(filters.stepSize, 0) || 0)) {
            // GRID-09: never mark flat/stopped with sellable residual inventory;
            // sub-step dust stays recorded and is reported in the close log.
            refreshInventory(bot, levels);
            const detail = `Whole-grid close (${reason}) executed ${closedQty}; residual inventory ${residualQty} ${bot.symbol} remains. Grid kept in error state with lots recorded; press Stop/close-all to retry.`;
            await saveBot(bot, { status: 'error', lastError: detail.slice(0, 500), inventoryQty: bot.inventoryQty, avgInventoryCost: bot.avgInventoryCost, realizedProfit: bot.realizedProfit, totalFees: bot.totalFees });
            bot.status = 'error';
            await addLog(bot, 'error', detail);
            throw new Error(detail);
        }
    }
    for (const l of levels) { if (l.orderId) { clearResting(l); await saveLevel(l); } }
    refreshInventory(bot, levels);
    const closedAt = new Date(nowMs);
    bot.status = 'stopped'; bot.stoppedAt = closedAt; bot.closedAt = closedAt; bot.closeReason = reason; bot.autoCloseAt = null;
    await saveBot(bot, {
        status: 'stopped', activeSlot: null, stoppedAt: closedAt, closedAt, closeReason: reason, autoCloseAt: null,
        inventoryQty: bot.inventoryQty, avgInventoryCost: bot.avgInventoryCost,
        realizedProfit: bot.realizedProfit, totalFees: bot.totalFees, completedCycles: bot.completedCycles,
        lastPollAt: closedAt,
    });
    const label = { take_profit: 'Take profit', stop_loss: 'Stop loss', auto_close: 'Auto-close' }[reason] || reason;
    const what = behavior === 'convert_quote'
        ? `closed ${closedQty} ${bot.venue === 'oanda' ? 'units' : ''} at market`.replace('  ', ' ')
        : behavior === 'convert_base' ? 'kept the open position' : 'cancelled orders only and kept the position';
    await addLog(bot, 'info', `Grid bot closed — ${label}: ${what}. Realized P&L ${bot.realizedProfit}.`);
}

async function checkPriceExits(bot, broker, filters, levels, price, nowMs) {
    // GRID-21: whole-grid exits trigger on the EXECUTABLE side when the
    // broker exposes bid/ask (long exits sell at bid, short exits buy at
    // ask) — mid can cross TP/SL while the executable price has not.
    if (broker && typeof broker.getBidAsk === 'function') {
        try {
            const { bid, ask } = await broker.getBidAsk(bot.symbol);
            const exec = bot.direction === 'short' ? ask : bid;
            if (exec > 0) price = exec;
        } catch (_) { /* fall back to the poll price */ }
    }
    if (bot.direction === 'short') {
        // Short grids profit when price falls: stop loss is above the range, take profit below it.
        if (bot.stopLossEnabled && num(bot.stopLossPrice, 0) > 0 && price >= num(bot.stopLossPrice, 0)) {
            await closeGridLegacy(bot, broker, filters, levels, price, 'stop_loss', closeBehaviorFor(bot, 'stop_loss'), nowMs);
            return 'stop_loss';
        }
        if (bot.takeProfitEnabled && num(bot.takeProfitPrice, 0) > 0 && price <= num(bot.takeProfitPrice, 0)) {
            await closeGridLegacy(bot, broker, filters, levels, price, 'take_profit', closeBehaviorFor(bot, 'take_profit'), nowMs);
            return 'take_profit';
        }
    } else {
        if (bot.stopLossEnabled && num(bot.stopLossPrice, 0) > 0 && price <= num(bot.stopLossPrice, 0)) {
            await closeGridLegacy(bot, broker, filters, levels, price, 'stop_loss', closeBehaviorFor(bot, 'stop_loss'), nowMs);
            return 'stop_loss';
        }
        if (bot.takeProfitEnabled && num(bot.takeProfitPrice, 0) > 0 && price >= num(bot.takeProfitPrice, 0)) {
            await closeGridLegacy(bot, broker, filters, levels, price, 'take_profit', closeBehaviorFor(bot, 'take_profit'), nowMs);
            return 'take_profit';
        }
    }
    if (bot.autoCloseEnabled && bot.autoCloseAt && nowMs >= new Date(bot.autoCloseAt).getTime()) {
        await closeGridLegacy(bot, broker, filters, levels, price, 'auto_close', closeBehaviorFor(bot, 'auto_close'), nowMs);
        return 'auto_close';
    }
    return '';
}

// Place exit orders for every held lot first, then fresh entries on free levels.
async function rebuildLadder(bot, broker, filters, price, nowMs = Date.now()) {
    const levels = await GridLevel.find({ gridBotId: String(bot._id) }).sort({ levelIndex: 1 });
    await cancelLevelsOrThrow(broker, bot, levels, 'Could not rebuild the grid ladder');
    const N = levels.length;
    for (const l of levels) {
        if (!(num(l.lotQty, 0) > 0)) continue;
        const targetIdx = isShortMode(bot) ? Math.max(0, l.levelIndex - 1) : Math.min(N - 1, l.levelIndex + 1);
        const target = levels[targetIdx];
        if (target.orderId || target === l) { l.pendingExit = true; await saveLevel(l); continue; }
        try { await placeExitOnLevel(bot, target, levels, l.levelIndex, broker, filters); }
        catch (e) { l.pendingExit = true; await saveLevel(l); await addLog(bot, 'warn', `Rebuild could not place exit for lot ${l.levelIndex}: ${e.message}; pending-exit state recorded.`); }
    }
    for (const l of levels) {
        if (l.orderId || num(l.lotQty, 0) > 0) continue;
        const shouldEnter = isShortMode(bot) ? l.price > price : l.price < price;
        if (!shouldEnter) continue;
        try { await placeEntryOnLevel(bot, l, broker, filters); } catch (e) { await addLog(bot, 'warn', `Could not place grid order at ${l.price}: ${e.message}`); }
    }
    return levels;
}

async function initGrid(bot, broker, filters, price, nowMs = Date.now()) {
    const raw = computeGridLevels(bot);
    const rounded = raw.map((v) => roundPrice(v, filters));
    for (let i = 1; i < rounded.length; i += 1) {
        if (!(rounded[i] > rounded[i - 1])) throw new Error(`Grid levels collapse after tick rounding at ${rounded[i]}; widen the range or reduce the grid count.`);
    }
    await GridLevel.deleteMany({ gridBotId: String(bot._id) });
    const docs = raw.map((p, i) => ({ gridBotId: String(bot._id), userId: bot.userId, levelIndex: i, price: roundPrice(p, filters), side: '', orderId: null, status: 'empty', qty: 0, sourceLevel: null, lotQty: 0, lotPrice: 0, lotAt: null }));
    await GridLevel.insertMany(docs);
    // keep bot bounds equal to the actual traded (tick-rounded) edge prices
    bot.lowerPrice = docs[0].price; bot.upperPrice = docs[docs.length - 1].price;
    bot.initialPrice = price;
    await saveBot(bot, { lowerPrice: bot.lowerPrice, upperPrice: bot.upperPrice, initialPrice: price });
    const levels = await GridLevel.find({ gridBotId: String(bot._id) }).sort({ levelIndex: 1 });
    let placed = 0;
    for (const l of levels) {
        const shouldEnter = isShortMode(bot) ? l.price > price : l.price < price;
        if (!shouldEnter) continue;
        try { await placeEntryOnLevel(bot, l, broker, filters); placed += 1; } catch (e) {
            await addLog(bot, 'error', `Grid order at ${l.price} rejected: ${e.message}`);
            // GRID-02: fail the start so the caller's rollback cancels already-armed orders.
            throw new Error(`Grid order at ${l.price} rejected: ${e.message}`);
        }
    }
    await addLog(bot, 'info', `Grid armed: ${levels.length} levels ${bot.lowerPrice}–${bot.upperPrice} (${bot.gridMode}), ${placed} ${isShortMode(bot) ? 'sell' : 'buy'} orders resting.`);
    return levels;
}

// Handle one filled order on a level (entry or exit).
async function handleLevelFill(bot, levelIdx, order, levels, broker, filters, nowMs, executedQty, currentPrice = 0) {
    const N = levels.length;
    const level = levels[levelIdx];
    if (!level) return;
    const snapshotSide = level.side; const sourceIdx = level.sourceLevel;
    const qty = num(executedQty, 0) || num(order.origQty, 0) || num(level.qty, 0);
    const fillPrice = num(order.avgPrice, 0) || num(order.price, 0) || Number(level.price);
    const commission = num(order.commission, 0);
    const short = isShortMode(bot);

    // ---- Entry fill: opens a lot and rests its paired exit one level away ----
    const isEntry = short ? (snapshotSide === 'sell' && (sourceIdx === null || sourceIdx === undefined)) : (snapshotSide === 'buy' && (sourceIdx === null || sourceIdx === undefined));
    if (isEntry) {
        const orderedQty = num(order.origQty, 0) || qty;
        level.orderId = null; level.side = ''; level.sourceLevel = null; level.qty = 0;
        level.status = 'filled';
        // Merge into any lot already held here (never erase inventory), weighted cost.
        // Fold the entry commission into the lot cost so realised profit is net of both sides.
        const priorQty = num(level.lotQty, 0);
        const entryCost = qty > 0 ? (short ? fillPrice - commission / qty : fillPrice + commission / qty) : fillPrice;
        level.lotQty = round8(priorQty + qty);
        level.lotPrice = level.lotQty > 0 ? (priorQty * num(level.lotPrice, entryCost) + qty * entryCost) / level.lotQty : entryCost;
        if (orderedQty > qty + 1e-12) {
            // GRID-07 policy: terminal partial entry = reduced deployment for this
            // cycle. The executed qty is fully lot+exit protected; the missing qty
            // is NOT silently re-risked at a moved price. It is logged explicitly.
            await addLog(bot, 'warn', `Grid entry at level ${levelIdx} partially filled ${qty} of ${orderedQty}; lot/exit sized to executed qty, missing ${round8(orderedQty - qty)} not re-armed (reduced deployment this cycle).`);
        }
        level.lotAt = new Date(nowMs);
        level.filledQty = qty; level.fillPrice = fillPrice; level.filledAt = new Date(nowMs);
        await saveLevel(level);
        bot.totalFees = round8(num(bot.totalFees, 0) + commission);
        const targetIdx = short ? Math.max(0, levelIdx - 1) : Math.min(N - 1, levelIdx + 1);
        const target = levels[targetIdx];
        const tSide = short ? 'buy' : 'sell';
        let exitPlaced = false;
        if (target.orderId || target === level) {
            // GRID-06: explicit pending-exit state; poll healing retries placement.
            level.pendingExit = true; level.pendingExitPolls = 0;
            await saveLevel(level);
            await addLog(bot, 'warn', `Grid exit pending: target level ${targetIdx} is occupied; lot ${levelIdx} has NO resting exit yet and will be retried every poll.`);
        } else {
            const placed = await placeExitOnLevel(bot, target, levels, levelIdx, broker, filters);
            exitPlaced = !!placed;
            if (!exitPlaced) { level.pendingExit = true; await saveLevel(level); }
        }
        await addLog(bot, 'trade', `Grid ${snapshotSide.toUpperCase()} filled at level ${levelIdx} @ ${fillPrice} (qty ${qty})${exitPlaced ? ` — ${tSide.toUpperCase()} placed at ${target.price}` : ' — exit pending (see warning)'}.`);
        refreshInventory(bot, levels);
        return;
    }

    // ---- Exit fill: closes the lot recorded on `sourceLevel`, log GridFill, re-arm entry at the lot level ----
    const sIdx = Number(sourceIdx);
    const source = levels[sIdx];
    if (!source || !(num(source.lotQty, 0) > 0)) {
        // unknown origin (e.g. manually placed): clear the resting level and rebuild it as an entry
        clearResting(level);
        await saveLevel(level);
        await addLog(bot, 'warn', `Grid exit fill at level ${levelIdx} had no matching lot; level reset.`);
        return;
    }
    const lotQty = Number(source.lotQty); const lotPrice = Number(source.lotPrice);
    const matched = Math.min(qty, lotQty);
    const buyPrice = short ? fillPrice : lotPrice;
    const sellPrice = short ? lotPrice : fillPrice;
    const profit = round8((sellPrice - buyPrice) * matched - commission);
    // GRID-08: insert-first, keyed by exchange order id; aggregates advance
    // only when this fill was actually inserted (reprocessing is a no-op).
    const recorded = await recordGridFill(GridFill, {
        gridBotId: String(bot._id), userId: bot.userId, symbol: bot.symbol,
        buyPrice, sellPrice, qty: matched, profit, fees: commission,
        buyLevelIndex: short ? levelIdx : sIdx, sellLevelIndex: short ? sIdx : levelIdx,
        side: short ? 'short' : 'long', filledAt: new Date(nowMs),
        orderId: order.orderId ? String(order.orderId) : null,
        clientId: level.clientId || '',
    });
    if (recorded.created) {
        bot.realizedProfit = round8(num(bot.realizedProfit, 0) + profit);
        bot.totalFees = round8(num(bot.totalFees, 0) + commission);
        bot.completedCycles = num(bot.completedCycles, 0) + 1;
    } else {
        await addLog(bot, 'warn', `Grid fill for order ${order.orderId} was already recorded; aggregates not double-counted.`);
    }

    source.lotQty = Math.max(0, lotQty - matched); if (!(source.lotQty > 0)) { source.lotQty = 0; source.lotPrice = 0; source.lotAt = null; }
    source.status = source.orderId ? 'pending' : (source.lotQty > 0 ? 'filled' : 'empty');
    await saveLevel(source);

    level.orderId = null; level.side = ''; level.qty = 0; level.sourceLevel = null;
    level.status = num(level.lotQty, 0) > 0 ? 'filled' : 'empty';
    await saveLevel(level);

    if (source.lotQty > 0) {
        // GRID-07: partial exit — residual lot immediately gets a replacement
        // exit on the just-freed level; entry re-arms only for matched qty
        // once the residual is protected (next cycle), never leaving it naked.
        source.pendingExit = true;
        source.pendingBuybackQty = round8(num(source.pendingBuybackQty, 0) + matched);
        await saveLevel(source);
        try {
            const placed = await placeExitOnLevel(bot, level, levels, sIdx, broker, filters);
            if (!placed) await addLog(bot, 'warn', `Residual grid lot at level ${sIdx} (${source.lotQty}) could not rest a replacement exit yet; pending-exit state recorded.`);
        } catch (e) { await addLog(bot, 'warn', `Could not place replacement exit for residual lot at level ${sIdx}: ${e.message}; pending-exit state recorded.`); }
    } else {
        // Re-arm entry sized to matched qty plus any buy-back owed from an
        // earlier partial exit, restoring full deployment.
        const rearmQty = roundQty(matched + num(source.pendingBuybackQty, 0), filters);
        // GRID-16: never re-arm an entry on the wrong side of the market — a
        // long buy at/above current price (short sell at/below) is marketable
        // and would fill immediately at market, cascading unintended fills.
        // Defer as pendingBuybackQty; healLadder places it when price returns.
        const tick = num(filters.tickSize, 0);
        const px = num(currentPrice, 0);
        const wrongSide = px > 0 && (short ? px <= source.price + tick : px >= source.price - tick);
        if (wrongSide) {
            source.pendingBuybackQty = rearmQty;
            await saveLevel(source);
            await addLog(bot, 'warn', `Grid re-arm deferred: entry at ${source.price} is on the wrong side of current price ${px}; ${rearmQty} recorded as pending buy-back until price returns.`);
        } else {
            source.pendingBuybackQty = 0;
            try { await placeEntryOnLevel(bot, source, broker, filters, rearmQty || null); }
            catch (e) { source.pendingBuybackQty = rearmQty; await saveLevel(source); await addLog(bot, 'warn', `Could not re-arm grid order at ${source.price}: ${e.message}; recorded as pending buy-back.`); }
        }
    }
    refreshInventory(bot, levels);
    await addLog(bot, 'trade', `Grid cycle complete: ${short ? 'sell' : 'buy'} @ ${buyPrice} → ${short ? 'buy' : 'sell'} @ ${sellPrice} (${matched}) profit ${profit}. Total realized ${bot.realizedProfit}.`);
}

// ── trailing ─────────────────────────────────────────────────────────────────
async function maybeTrail(bot, broker, filters, price, nowMs = Date.now()) {
    let levels = await GridLevel.find({ gridBotId: String(bot._id) }).sort({ levelIndex: 1 });
    if (levels.length < 2) return false;
    const short = isShortMode(bot);
    const geometric = bot.gridMode === 'geometric';
    const N = levels.length;
    // GRID-10: derive spacing/ratio from the validated config bounds, never
    // from the first two tick-rounded stored levels (which can collapse).
    const upper = num(bot.upperPrice, 0); const lower = num(bot.lowerPrice, 0);
    const spacing = geometric ? null : (upper - lower) / (N - 1);
    const ratio = geometric && lower > 0 ? Math.pow(upper / lower, 1 / (N - 1)) : null;
    if (geometric ? !(ratio > 1) : !(spacing > 0)) {
        await addLog(bot, 'warn', 'Trailing skipped: grid spacing/ratio derived from config is invalid.');
        return false;
    }
    let shift = 0;
    if (bot.trailingUp && price > upper) {
        shift = geometric ? Math.max(1, Math.ceil(Math.log(price / upper) / Math.log(ratio) - 1e-9)) : Math.max(1, Math.ceil((price - upper) / spacing - 1e-9));
    } else if (bot.trailingDown && price < lower) {
        const count = geometric ? Math.max(1, Math.ceil(Math.log(lower / price) / Math.log(ratio) - 1e-9)) : Math.max(1, Math.ceil((lower - price) / spacing - 1e-9));
        shift = -count;
    }
    if (!shift) return false;
    shift = Math.max(-500, Math.min(500, shift));

    await cancelLevelsOrThrow(broker, bot, levels, 'Could not trail the grid');
    // Closing lots is the safe move when the breakout direction is against inventory
    // (long grid breaking up / short grid breaking down): the lots are in profit.
    const closeLots = (shift > 0 && !short) || (shift < 0 && short);
    if (closeLots && levels.some((l) => num(l.lotQty, 0) > 0)) {
        try {
            const closed = await closeAllLots(bot, levels, broker, filters, price, { reason: `trailing ${shift > 0 ? 'up' : 'down'}` });
            if (closed.residualQty > 0) throw new Error(`trailing close left residual inventory ${closed.residualQty}`);
        } catch (e) {
            // GRID-10: failed/partial inventory close ABORTS the shift and
            // restores the previous ladder instead of stranding lots.
            await addLog(bot, 'error', `Trailing aborted: could not close inventory (${e.message}). Restoring the previous ladder.`);
            try { await rebuildLadder(bot, broker, filters, price, nowMs); } catch (e2) { await addLog(bot, 'error', `Could not restore ladder after aborted trailing: ${e2.message}`); }
            return false;
        }
    }
    if (!closeLots && levels.some((l) => num(l.lotQty, 0) > 0)) {
        await addLog(bot, 'warn', 'Trailing against open lots (adverse breakout): lots retained, exits re-anchored by rebuild/healing with pending-exit visibility; no exposure beyond the shifted ladder.');
    }
    const factor = geometric ? Math.pow(ratio, shift) : null;
    for (const l of levels) {
        const raw = geometric ? l.price * factor : l.price + shift * spacing;
        l.price = roundPrice(raw, filters);
        await saveLevel(l);
    }
    levels.sort((a, b) => a.levelIndex - b.levelIndex);
    for (let i = 1; i < levels.length; i += 1) {
        if (!(levels[i].price > levels[i - 1].price)) {
            await addLog(bot, 'error', 'Trailing produced collapsed levels after tick rounding; ladder rebuild deferred to healing/error handling.');
            break;
        }
    }
    bot.lowerPrice = levels[0].price; bot.upperPrice = levels[levels.length - 1].price;
    bot.gridShiftCount = num(bot.gridShiftCount, 0) + Math.abs(shift);
    refreshInventory(bot, levels);
    await saveBot(bot, { lowerPrice: bot.lowerPrice, upperPrice: bot.upperPrice, gridShiftCount: bot.gridShiftCount, realizedProfit: bot.realizedProfit, totalFees: bot.totalFees, inventoryQty: bot.inventoryQty, avgInventoryCost: bot.avgInventoryCost });
    await rebuildLadder(bot, broker, filters, price, nowMs);
    await healLadder(bot, broker, filters, await GridLevel.find({ gridBotId: String(bot._id) }).sort({ levelIndex: 1 }), price, nowMs);
    await addLog(bot, 'info', `Grid trailed ${shift > 0 ? 'up' : 'down'} ${Math.abs(shift)} step(s) → new range ${bot.lowerPrice}–${bot.upperPrice}; orders replaced.`);
    return true;
}


// GRID-06/12 healing: every held lot must have a resting exit (or a visible
// pending-exit state retried each poll), and every level that should hold an
// entry but is empty (failed re-arm/rebuild) is re-armed. Returns hole count.
async function healLadder(bot, broker, filters, levels, price, nowMs) {
    if (bot.status !== 'running') return 0;
    const short = isShortMode(bot);
    const N = levels.length;
    let holes = 0;
    for (const lot of levels) {
        if (!(num(lot.lotQty, 0) > 0)) continue;
        const hasExit = levels.some((l) => l.orderId && l.sourceLevel != null && Number(l.sourceLevel) === lot.levelIndex);
        if (hasExit) { if (lot.pendingExit) { lot.pendingExit = false; lot.pendingExitPolls = 0; await saveLevel(lot); } continue; }
        const targetIdx = short ? Math.max(0, lot.levelIndex - 1) : Math.min(N - 1, lot.levelIndex + 1);
        const target = levels[targetIdx];
        lot.pendingExit = true;
        lot.pendingExitPolls = num(lot.pendingExitPolls, 0) + 1;
        if (target === lot) {
            await saveLevel(lot);
            if (lot.pendingExitPolls === 1 || lot.pendingExitPolls % 12 === 0) await addLog(bot, 'warn', `Grid lot at edge level ${lot.levelIndex} (${lot.lotQty}) has no exit level beyond the range; pending-exit state recorded for close-all/manual close.`);
            holes += 1; continue;
        }
        if (target.orderId && target.sourceLevel != null) {
            // Occupied by another lot's exit: wait, visibly.
            await saveLevel(lot);
            if (lot.pendingExitPolls % 12 === 0) await addLog(bot, 'warn', `Grid exit for lot ${lot.levelIndex} still pending after ${lot.pendingExitPolls} polls: target level ${targetIdx} holds another exit.`);
            holes += 1; continue;
        }
        if (target.orderId) {
            // Occupied by an entry: settle it if it filled, else cancel/replace
            // it so the held lot gets its exit (protection beats new entries).
            let filled = false;
            try {
                const o = await broker.getOrder(bot.symbol, target.orderId);
                if (o.status === 'FILLED' || (brokerLib.isTerminalStatus(o.status) && num(o.executedQty, 0) > 0)) {
                    await handleLevelFill(bot, targetIdx, { ...o, origQty: o.origQty || target.qty }, levels, broker, filters, nowMs, num(o.executedQty, 0));
                    filled = true;
                }
            } catch (_) { /* cancel attempt below surfaces real errors */ }
            if (!filled && target.orderId) {
                const r = await cancelLevel(broker, bot, target);
                if (!r.ok) { await saveLevel(lot); holes += 1; continue; }
            }
            if (target.orderId) { await saveLevel(lot); holes += 1; continue; }
        }
        try {
            const placed = await placeExitOnLevel(bot, target, levels, lot.levelIndex, broker, filters);
            if (placed) await addLog(bot, 'info', `Grid exit placed for pending lot ${lot.levelIndex} at level ${targetIdx} @ ${target.price}.`);
            else holes += 1;
        } catch (e) {
            await saveLevel(lot);
            await addLog(bot, 'warn', `Could not place pending grid exit for lot ${lot.levelIndex}: ${e.message}`);
            holes += 1;
        }
    }
    for (const l of levels) {
        if (l.orderId || num(l.lotQty, 0) > 0 || l.status === 'pending') continue;
        const tick = num(filters.tickSize, 0);
        const shouldEnter = short ? l.price > price + tick : l.price < price - tick;
        if (!shouldEnter) continue;
        const owed = num(l.pendingBuybackQty, 0);
        try {
            await placeEntryOnLevel(bot, l, broker, filters, owed > 0 ? owed : null);
            if (owed > 0) { l.pendingBuybackQty = 0; await saveLevel(l); }
            await addLog(bot, 'info', `Grid ladder healed: entry re-armed at level ${l.levelIndex} @ ${l.price}.`);
        } catch (e) { holes += 1; await addLog(bot, 'warn', `Grid level ${l.levelIndex} is missing its entry and re-arm failed: ${e.message}`); }
    }
    return holes;
}

// ── polling ──────────────────────────────────────────────────────────────────
function pollBot(bot, nowMs = Date.now()) {
    const id = bot && bot._id;
    if (!id) return Promise.resolve({ ok: true, skipped: true });
    return withBotLock(id, async () => {
        // Re-read under the lock: a pause/stop that happened while this pass was queued
        // must be respected (never re-place orders for a bot that is no longer running).
        const fresh = await GridBot.findById(id).lean();
        if (!fresh) return { ok: true, skipped: true };
        return pollBotUnlocked(fresh, nowMs);
    });
}
// SYS-34: demo liquidation must stop the bot, not re-arm it. The demo broker
// cancels the owner's resting orders when it liquidates; without this check
// the poll saw vanished orders and re-placed entries with the remaining
// wallet — a real account could not do that. Paused/stopped demo grids with
// inventory are also checked (they were never polled, so they sat through
// their liquidation price indefinitely).
async function checkDemoLiquidation(bot) {
    if (String(bot.exchangeAccount || '') !== 'demo:paper') return null;
    let broker;
    try { broker = await resolveBroker(bot); } catch (_) { return null; }
    if (typeof broker.getPosition !== 'function') return null;
    let pos;
    try { pos = await broker.getPosition(bot.symbol, `grid:${bot._id}`); } catch (_) { return null; }
    const liq = (pos?.liquidated || []).filter((l) => String(l.ownerId || '') === `grid:${bot._id}`);
    if (!liq.length) return null;
    const detail = `Demo position liquidated (stop-out at ~90% of posted margin): ${liq.map((l) => `${Math.abs(l.qty)} ${l.symbol} @ ${l.liqPrice}`).join(', ')}. Bot paused; ladder will not re-arm. Resume explicitly to trade again.`;
    await saveBot(bot, { status: 'paused', lastError: detail.slice(0, 500), inventoryQty: 0 });
    bot.status = 'paused';
    await addLog(bot, 'error', detail);
    try {
        const notifications = require('./notifications');
        await notifications.notifyTrade(bot.userId, {
            title: `Demo grid liquidated: ${bot.symbol}`,
            body: detail, link: '/bots', data: { symbol: bot.symbol, liquidation: true },
        });
    } catch (_) { /* notification is best-effort; log + pause are durable */ }
    return { ok: false, liquidated: liq, error: detail };
}

async function pollBotUnlocked(bot, nowMs = Date.now()) {
    if (!bot) return { ok: true, skipped: true };
    if (bot.status === 'stopped' || bot.status === 'paused') {
        const liq = await checkDemoLiquidation(bot);
        if (liq) return liq;
        if (bot.status === 'stopped') return { ok: true, skipped: true };
        await saveBot(bot, { lastPollAt: new Date(nowMs) });
        return { ok: true, paused: true };
    }
    const patch = { lastPollAt: new Date(nowMs), lastError: '' };
    let broker;
    try { broker = await resolveBroker(bot); } catch (error) {
        patch.lastError = String(error.message || error).slice(0, 500);
        await saveBot(bot, patch).catch(() => {});
        return { ok: false, error: patch.lastError };
    }
    const liqCheck = await checkDemoLiquidation(bot);
    if (liqCheck) return liqCheck;
    try {
        let levels = await GridLevel.find({ gridBotId: String(bot._id) }).sort({ levelIndex: 1 });
        const filters = await broker.getFilters(bot.symbol);
        const price = await broker.getPrice(bot.symbol);
        if (!(price > 0)) throw new Error(`No price available for ${bot.symbol}.`);
        if (!levels.length) {
            // GRID-30: a running bot with no level rows is corruption, not a
            // fresh start. Never market-buy/re-init from poll; flag error and
            // list any live orders for explicit reconciliation.
            let liveIds = [];
            if (typeof broker.getOpenOrders === 'function') {
                try { liveIds = (await broker.getOpenOrders(bot.symbol)).map((o) => String(o.orderId)).filter(Boolean); } catch (_) { liveIds = []; }
            }
            const detail = `Grid level records are missing for a ${bot.status} bot; refusing to re-initialise from poll.${liveIds.length ? ` Live orders on the venue: ${liveIds.join(', ')}.` : ''} Stop the bot and restart it explicitly to rebuild.`;
            await saveBot(bot, { ...patch, status: 'error', lastError: detail.slice(0, 500) });
            bot.status = 'error';
            await addLog(bot, 'error', detail);
            return { ok: false, error: detail, missingLevels: true, liveOrderIds: liveIds };
        }
        // Reconcile levels whose placement intent was persisted but whose order ID was
        // never confirmed (timeout/crash). Adopt by client ID, or retry the SAME ID [GRID-03].
        for (const l of levels.filter((x) => x.status === 'pending' && !x.orderId && x.clientId)) {
            if (typeof broker.getOrderByClientId !== 'function') continue;
            let existing = null;
            try { existing = await broker.getOrderByClientId(bot.symbol, l.clientId); } catch (e) {
                await addLog(bot, 'warn', `Could not check unconfirmed grid order at level ${l.levelIndex}: ${e.message}`);
                continue;
            }
            if (existing && existing.orderId) {
                l.orderId = String(existing.orderId); l.qty = Number(existing.origQty) || l.qty; await saveLevel(l);
                await addLog(bot, 'info', `Adopted unconfirmed grid order at level ${l.levelIndex} by client ID.`);
            } else if (bot.status === 'running') {
                try {
                    const res = await placeLimitIdempotent(broker, bot.symbol, l.clientId, { symbol: bot.symbol, side: l.side, price: roundPrice(l.price, filters), quantity: roundQty(l.qty, filters), reduceOnly: l.side === exitSideForBot(bot) && l.sourceLevel != null, ownerId: `grid:${bot._id}` });
                    l.orderId = String(res.orderId); l.qty = Number(res.origQty) || l.qty; await saveLevel(l);
                    await addLog(bot, 'info', `Unconfirmed grid order at level ${l.levelIndex} was re-sent with the same client ID and confirmed.`);
                } catch (e) { await addLog(bot, 'warn', `Unconfirmed grid order at level ${l.levelIndex} is still waiting for confirmation: ${e.message}`); }
            }
        }
        // GRID-05: resting-order fills settle FIRST (below); whole-grid
        // TP/SL/auto-close is evaluated only on post-fill inventory.
        // snapshot resting orders so fills placed during this pass aren't polled twice
        let openSnapshots = levels.filter((l) => l.orderId && l.status === 'pending').map((l) => ({
            levelIndex: l.levelIndex, orderId: l.orderId, side: l.side, qty: l.qty, isEntry: l.sourceLevel === null || l.sourceLevel === undefined,
        }));
        // Order fills so an adjacent fill frees its level before a neighbour needs
        // it for its paired exit / re-armed entry (long: exits low→high, entries
        // high→low; short: exits high→low, entries low→high).
        const shortGrid = isShortMode(bot);
        openSnapshots = openSnapshots
            .map((snap, idx) => ({ ...snap, _idx: idx }))
            .sort((a, b) => {
                if (a.isEntry !== b.isEntry) return a.isEntry ? 1 : -1; // exits first
                if (a.isEntry) return shortGrid ? a.levelIndex - b.levelIndex : b.levelIndex - a.levelIndex;
                return shortGrid ? b.levelIndex - a.levelIndex : a.levelIndex - b.levelIndex;
            });
        let changed = false; let fillFetchFailed = false;
        for (const snap of openSnapshots) {
            const cur = levels[snap.levelIndex];
            if (!cur || cur.orderId !== snap.orderId) continue;
            let order;
            try { order = await broker.getOrder(bot.symbol, snap.orderId); } catch (e) {
                const msg = String(e.message || e);
                if (!/not found|does not exist|unknown order/i.test(msg)) { fillFetchFailed = true; await addLog(bot, 'warn', `Could not read order ${snap.orderId}: ${msg}`); continue; }
                order = { status: 'MISSING', executedQty: 0, origQty: cur.qty };
            }
            const terminal = order.status === 'MISSING' || brokerLib.isTerminalStatus(order.status);
            const executedQty = num(order.executedQty, 0);
            if (order.status === 'FILLED' || (terminal && executedQty > 0)) {
                const filled = order.status === 'FILLED' ? await broker.getOrder(bot.symbol, snap.orderId) : order;
                filled.commission = num(filled.commission, 0);
                await handleLevelFill(bot, snap.levelIndex, { ...filled, origQty: filled.origQty || cur.qty }, levels, broker, filters, nowMs, executedQty, price);
                changed = true;
            } else if (terminal) {
                // vanished without filling (canceled / expired / missing): re-arm the same order if still running
                const snapSide = snap.side; const sourceIdx = cur.sourceLevel;
                clearResting(cur); await saveLevel(cur);
                await addLog(bot, 'warn', order.status === 'MISSING'
                    ? `Resting ${snapSide} order at level ${snap.levelIndex} was not found on the exchange; re-placing it.`
                    : `Resting ${snapSide} order at level ${snap.levelIndex} ended ${order.status}; re-placing.`);
                if (bot.status === 'running') {
                    try {
                        if (snapSide === exitSideForBot(bot) && sourceIdx != null) await placeExitOnLevel(bot, cur, levels, sourceIdx, broker, filters);
                        else if (isShortMode(bot) ? price <= cur.price + num(filters.tickSize, 0) : price >= cur.price - num(filters.tickSize, 0)) {
                            // GRID-16: vanished entry is now marketable — defer, don't cascade.
                            cur.pendingBuybackQty = round8(num(cur.pendingBuybackQty, 0) + num(snap.qty, 0));
                            await saveLevel(cur);
                            await addLog(bot, 'warn', `Grid entry re-place deferred at level ${snap.levelIndex}: price ${price} crossed the level; pending buy-back recorded.`);
                        } else await placeEntryOnLevel(bot, cur, broker, filters);
                    } catch (e) { await addLog(bot, 'warn', `Could not re-place grid order at level ${snap.levelIndex}: ${e.message}`); }
                }
                changed = true;
            }
        }
        if (changed) {
            refreshInventory(bot, levels);
            await saveBot(bot, {
                realizedProfit: bot.realizedProfit, totalFees: bot.totalFees, completedCycles: bot.completedCycles,
                inventoryQty: bot.inventoryQty, avgInventoryCost: bot.avgInventoryCost,
            });
            levels = await GridLevel.find({ gridBotId: String(bot._id) }).sort({ levelIndex: 1 });
        }
        if (bot.status === 'running') {
            if (fillFetchFailed) {
                await addLog(bot, 'warn', 'Whole-grid exit check deferred this poll: a resting-order fill could not be read, so inventory may be stale.');
            } else {
                const exitPrice = await broker.getPrice(bot.symbol).catch(() => price);
                const triggered = await checkPriceExits(bot, broker, filters, levels, exitPrice > 0 ? exitPrice : price, nowMs);
                if (triggered) return { ok: true, triggered, price: exitPrice };
                levels = await GridLevel.find({ gridBotId: String(bot._id) }).sort({ levelIndex: 1 });
            }
            const holes = await healLadder(bot, broker, filters, levels, price, nowMs);
            if (holes > 0) patch.lastError = `Grid ladder degraded: ${holes} level(s) missing an exit/entry; healing retries every poll.`;
            levels = await GridLevel.find({ gridBotId: String(bot._id) }).sort({ levelIndex: 1 });
            refreshInventory(bot, levels);
        }
        if (bot.status === 'running' && (bot.trailingUp || bot.trailingDown)) {
            const freshPrice = await broker.getPrice(bot.symbol).catch(() => price);
            const trailed = await maybeTrail(bot, broker, filters, freshPrice, nowMs);
            if (trailed) { refreshInventory(bot, levels); }
        }
        if (!patch.lastError) patch.lastError = '';
        await saveBot(bot, patch);
        return { ok: true, changed };
    } catch (error) {
        patch.lastError = String(error.message || error).slice(0, 500);
        await saveBot(bot, patch).catch(() => {});
        await addLog(bot, 'error', `Engine error: ${patch.lastError}`);
        return { ok: false, error: patch.lastError };
    }
}

// ── user actions ─────────────────────────────────────────────────────────────
function validateGridSetup(bot, filters, price) {
    if (!(price > 0)) throw new Error(`No market price for ${bot.symbol}.`);
    if (!(bot.lowerPrice < price && price < bot.upperPrice)) {
        throw new Error(`Current ${bot.symbol} price ${price} is outside the grid range ${bot.lowerPrice}–${bot.upperPrice}. Adjust the range (or use the 30-day suggestion).`);
    }
    if (bot.direction === 'short') {
        // Short grids: profit comes from price falling — TP below the range, SL above it.
        if (bot.takeProfitEnabled && num(bot.takeProfitPrice, 0) > 0 && !(num(bot.takeProfitPrice) > 0 && num(bot.takeProfitPrice) < num(bot.lowerPrice))) {
            throw new Error('For a short grid, take profit must be below the lower price.');
        }
        if (bot.stopLossEnabled && num(bot.stopLossPrice, 0) > 0 && !(num(bot.stopLossPrice) > num(bot.upperPrice))) {
            throw new Error('For a short grid, stop loss must be above the upper price.');
        }
        if (bot.takeProfitEnabled && bot.stopLossEnabled && num(bot.takeProfitPrice) > 0 && num(bot.stopLossPrice) > 0 && num(bot.stopLossPrice) <= num(bot.takeProfitPrice)) {
            throw new Error('Stop loss must be above take profit.');
        }
    } else {
        if (bot.takeProfitEnabled && num(bot.takeProfitPrice, 0) > 0 && !(num(bot.takeProfitPrice) > num(bot.upperPrice))) {
            throw new Error('Take profit price must be higher than the upper price.');
        }
        if (bot.stopLossEnabled && num(bot.stopLossPrice, 0) > 0 && !(num(bot.stopLossPrice) > 0 && num(bot.stopLossPrice) < num(bot.lowerPrice))) {
            throw new Error('Stop loss price must be lower than the lower price.');
        }
        if (bot.takeProfitEnabled && bot.stopLossEnabled && num(bot.takeProfitPrice) > 0 && num(bot.stopLossPrice) > 0 && num(bot.takeProfitPrice) <= num(bot.stopLossPrice)) {
            throw new Error('Take profit must be above stop loss.');
        }
    }
    const N = Math.round(num(bot.gridCount, 0));
    const perLevel = num(bot.investmentAmount, 0) / N;
    const levels = computeGridLevels(bot);
    const highestQty = roundQty(qtyForLevel(bot.investmentAmount, N, levels[N - 1]), filters);
    const lowestQty = roundQty(qtyForLevel(bot.investmentAmount, N, levels[0]), filters);
    const ccy = bot.venue === 'oanda' ? 'USD' : 'USDT';
    if (!(lowestQty > 0) || !(highestQty > 0) || highestQty < num(filters.minQty, 0)) {
        throw new Error(`Investment is too small for ${N} grid levels on ${bot.symbol}: each level gets ${perLevel.toFixed(2)} ${ccy} (qty ${highestQty} at the top level, min qty ${filters.minQty || 0}). Increase investment or reduce grid count.`);
    }
    const minNotional = num(filters.minNotional, 0);
    if (minNotional > 0 && perLevel < minNotional) {
        throw new Error(`Each grid level needs at least ${minNotional} ${ccy} on ${bot.symbol}; ${bot.investmentAmount} / ${N} = ${perLevel.toFixed(2)} ${ccy}. Increase investment to at least ${Math.ceil(minNotional * N)} ${ccy} or reduce grid count.`);
    }
    // GRID-11: validate the FINAL tick-rounded ladder that will actually rest.
    const finalLevels = levels.map((v) => roundPrice(v, filters));
    const tick = num(filters.tickSize, 0);
    for (let i = 0; i < finalLevels.length; i += 1) {
        const px = finalLevels[i];
        if (i > 0 && !(px > finalLevels[i - 1])) {
            throw new Error(`Grid levels ${i - 1} and ${i} collapse to the same tick-rounded price ${px} on ${bot.symbol}. Widen the range or reduce the grid count.`);
        }
        if (i > 0 && tick > 0 && px - finalLevels[i - 1] < tick - 1e-12) {
            throw new Error(`Grid spacing between levels ${i - 1} and ${i} is below one tick (${tick}) on ${bot.symbol}. Widen the range or reduce the grid count.`);
        }
        const q = roundQty(qtyForLevel(bot.investmentAmount, N, px), filters);
        if (!(q > 0) || (num(filters.minQty, 0) > 0 && q < num(filters.minQty, 0))) {
            throw new Error(`Grid level ${i} quantity ${q} is below the minimum quantity ${filters.minQty || 0} on ${bot.symbol} after step rounding. Increase investment or reduce grid count.`);
        }
        if (num(filters.maxQty, 0) > 0 && q > num(filters.maxQty, 0)) {
            throw new Error(`Grid level ${i} quantity ${q} exceeds the maximum quantity ${filters.maxQty} on ${bot.symbol}. Reduce investment or increase grid count.`);
        }
        if (minNotional > 0 && q * px < minNotional - 1e-9) {
            throw new Error(`Grid level ${i} notional ${(q * px).toFixed(2)} ${ccy} is below the minimum notional ${minNotional} ${ccy} on ${bot.symbol} after rounding. Increase investment or reduce grid count.`);
        }
        const upMult = num(filters.percentPriceMultiplierUp, 0); const downMult = num(filters.percentPriceMultiplierDown, 0);
        if (price > 0 && (upMult > 0 || downMult > 0)) {
            const hi = upMult > 0 ? price * upMult : Infinity;
            const lo = downMult > 0 ? price * downMult : 0;
            if (px > hi || px < lo) throw new Error(`Grid level ${i} price ${px} is outside the percent-price band (${lo} – ${hi}) around ${price} on ${bot.symbol}. Narrow the range.`);
        }
    }
    // Rounded TP/SL must stay on the correct side of the rounded range.
    const rLower = finalLevels[0]; const rUpper = finalLevels[finalLevels.length - 1];
    const rTp = bot.takeProfitEnabled && num(bot.takeProfitPrice, 0) > 0 ? roundPrice(num(bot.takeProfitPrice), filters) : 0;
    const rSl = bot.stopLossEnabled && num(bot.stopLossPrice, 0) > 0 ? roundPrice(num(bot.stopLossPrice), filters) : 0;
    if (bot.direction === 'short') {
        if (rTp && !(rTp < rLower)) throw new Error('Take profit collapses into the grid range after tick rounding; move it further below the lower price.');
        if (rSl && !(rSl > rUpper)) throw new Error('Stop loss collapses into the grid range after tick rounding; move it further above the upper price.');
    } else {
        if (rTp && !(rTp > rUpper)) throw new Error('Take profit collapses into the grid range after tick rounding; move it further above the upper price.');
        if (rSl && !(rSl < rLower)) throw new Error('Stop loss collapses into the grid range after tick rounding; move it further below the lower price.');
    }
    if (rTp && rSl && ((bot.direction === 'short' && rSl <= rTp) || (bot.direction !== 'short' && rTp <= rSl))) {
        throw new Error('Take profit and stop loss cross after tick rounding.');
    }
    return { finalLevels };
}

function startBot(userId, botId) { return withBotLock(botId, () => startBotUnlocked(userId, botId)); }
async function startBotUnlocked(userId, botId) {
    const bot = await GridBot.findOne({ _id: botId, userId }).lean();
    if (!bot) throw new Error('Grid bot not found.');
    // Only a stopped bot can be started. A running/paused bot already owns a live
    // ladder; re-starting would orphan it and wipe its accounting [GRID-01].
    if (bot.status !== 'stopped') throw new Error('This grid bot is already active. Stop it before starting a new run.');
    // DCA-03: refuse to start a classic grid on a market+account already owned by another
    // grid or by an active DCA bot (shared net position would cross-consume exits).
    await assertNoConflict(userId, bot.symbol, bot.exchangeAccount || (bot.venue === 'oanda' ? 'oanda:live' : 'binance:mainnet'), bot._id);
    const broker = await resolveBroker(bot);
    const filters = await broker.getFilters(bot.symbol);
    const price = await broker.getPrice(bot.symbol);
    validateGridSetup(bot, filters, price);
    // GRID-13: a pre-existing (manual/strategy/orphan) position on this
    // symbol+account would net against grid lots and leverage changes would
    // affect it. No active grid/DCA owns it (assertNoConflict above), so block.
    if (typeof broker.getPosition === 'function') {
        let pos;
        try { pos = await broker.getPosition(bot.symbol); } catch (e) { throw new Error(`Could not verify existing position before starting the grid (${e.message}); start blocked.`); }
        const size = num(pos && (pos.size ?? pos.positionAmt ?? pos.qty), 0);
        // GRID-22: hedge legs must not net to zero and bypass this check.
        const gross = Math.abs(num(pos && pos.longQty, 0)) + Math.abs(num(pos && pos.shortQty, 0));
        if (Math.abs(size) > 0 || gross > 0) throw new Error(`An existing position of ${gross > 0 ? `${gross} gross (long ${num(pos.longQty, 0)} / short ${num(pos.shortQty, 0)})` : `${Math.abs(size)} ${size > 0 ? 'long' : 'short'}`} ${bot.symbol} is open on this account (manual, strategy bot, or a previous grid's kept inventory). Close it before starting this grid so lots cannot net against it.`);
    }
    // GRID-12: margin/balance preflight for the FULL ladder, live and paper.
    // Fail closed: an unreadable balance blocks the start.
    {
        const lev = bot.venue === 'oanda' ? 1 : Math.max(1, num(bot.leverage, 1));
        const needed = num(bot.investmentAmount, 0) / lev;
        let avail;
        try {
            avail = Number(typeof broker.getAvailableBalance === 'function' ? await broker.getAvailableBalance() : await broker.getBalance());
        } catch (e) {
            throw new Error(`Could not verify available balance before starting the grid (${e.message}); start blocked.`);
        }
        if (!Number.isFinite(avail)) throw new Error('Could not verify available balance before starting the grid; start blocked.');
        const unit = bot.venue === 'oanda' ? 'USD' : 'USDT';
        if (needed > avail + 0.01) {
            throw new Error(`Not enough ${broker.paper ? 'virtual ' : ''}balance${broker.paper ? ' on Scanr Demo' : ''}: this grid needs ${needed.toFixed(2)} ${unit}${lev > 1 ? ` margin at ${lev}×` : ''}, but ${Math.max(0, avail).toFixed(2)} ${unit} is available. Lower the investment or leverage.`);
        }
    }
    // BOT-19: leverage failures (open position at another leverage, bracket cap) block the start — never swallow them.
    if (bot.venue === 'binance') await broker.setLeverage(bot.symbol, Math.max(1, num(bot.leverage, 1)), num(bot.investmentAmount, 0));
    const now = new Date();
    const autoCloseAt = bot.autoCloseEnabled ? new Date(now.getTime() + Math.max(1, num(bot.autoCloseHours, 24)) * 3600000) : null;
    const tpPrice = bot.takeProfitEnabled && num(bot.takeProfitPrice, 0) > 0 ? roundPrice(num(bot.takeProfitPrice), filters) : num(bot.takeProfitPrice, 0);
    const slPrice = bot.stopLossEnabled && num(bot.stopLossPrice, 0) > 0 ? roundPrice(num(bot.stopLossPrice), filters) : num(bot.stopLossPrice, 0);
    const patch = {
        startedAt: now, stoppedAt: null, closedAt: null, closeReason: '', lastError: '', initialPrice: price,
        realizedProfit: 0, totalFees: 0, completedCycles: 0, gridShiftCount: 0, inventoryQty: 0, avgInventoryCost: 0,
        autoCloseAt, takeProfitPrice: tpPrice, stopLossPrice: slPrice,
    };
    // Atomic stopped → starting claim: concurrent starts cannot both pass. Any
    // failure resets the claim to stopped with the error surfaced. GRID-29: the
    // claim also takes the unique active slot so two DIFFERENT bots of the same
    // account+symbol cannot both start concurrently (duplicate key → conflict).
    let claim = null;
    try {
        claim = await GridBot.findOneAndUpdate(
            { _id: bot._id, userId, status: 'stopped' },
            { $set: { status: 'starting', activeSlot: gridSlot.activeSlotFor(bot) } },
            { new: true },
        ).lean();
    } catch (error) {
        if (gridSlot.isActiveSlotConflict(error)) throw new Error(gridSlot.activeConflictMessage(bot.symbol));
        throw error;
    }
    if (!claim) throw new Error('This grid bot is already active. Stop it before starting a new run.');
    try {
        await GridBot.updateOne({ _id: bot._id }, { $set: { ...patch, status: 'running' } });
        Object.assign(bot, patch, { status: 'running' });
        await GridLevel.deleteMany({ gridBotId: String(bot._id) });
        await addLog(bot, 'info', `Grid bot started on ${bot.symbol} (${bot.direction}) — ${bot.gridCount} levels ${bot.lowerPrice}–${bot.upperPrice}, ${bot.investmentAmount} ${bot.venue === 'oanda' ? 'USD' : 'USDT'}, ${bot.venue === 'oanda' ? 'OANDA account leverage' : `${bot.leverage || 1}x`}, ${bot.gridMode}.`);
        await initGrid(bot, broker, filters, price, now.getTime());
    } catch (e) {
        // GRID-02: never delete the records of a half-started grid. Cancel every order
        // we placed; only when that is proven complete may the levels be removed.
        // Otherwise keep the bot in `error` state listing the live order IDs.
        const errMsg = String(e.message || e).slice(0, 300);
        let levelsNow = [];
        try { levelsNow = await GridLevel.find({ gridBotId: String(bot._id) }).lean(); } catch (_) { levelsNow = []; }
        const cancelFailed = [];
        for (const lv of levelsNow) {
            if (!lv.orderId) continue;
            try {
                const r = await broker.cancelOrder(bot.symbol, lv.orderId);
                if (r && r.ok === false && !r.gone) cancelFailed.push(String(lv.orderId));
            } catch (_) { cancelFailed.push(String(lv.orderId)); }
        }
        if (!cancelFailed.length) {
            await GridLevel.deleteMany({ gridBotId: String(bot._id) }).catch(() => {});
            await GridBot.updateOne({ _id: bot._id }, { $set: { status: 'stopped', activeSlot: null, stoppedAt: new Date(), lastError: `Start failed: ${errMsg}` } }).catch(() => {});
            await addLog(bot, 'error', `Could not start grid: ${errMsg}. Placed orders were cancelled.`).catch(() => {});
            throw e;
        }
        const detail = `Start failed (${errMsg}). Rollback incomplete — live orders may remain: ${cancelFailed.join(', ')}. Press Stop to retry cleanup.`;
        await GridBot.updateOne({ _id: bot._id }, { $set: { status: 'error', lastError: detail.slice(0, 500) } }).catch(() => {});
        await addLog(bot, 'error', detail).catch(() => {});
        throw new Error(detail);
    }
    refreshInventory(bot, await GridLevel.find({ gridBotId: String(bot._id) }).sort({ levelIndex: 1 }));
    await saveBot(bot, { inventoryQty: bot.inventoryQty, avgInventoryCost: bot.avgInventoryCost, realizedProfit: bot.realizedProfit, totalFees: bot.totalFees, completedCycles: bot.completedCycles, gridShiftCount: bot.gridShiftCount });
    return { ok: true, bot: await GridBot.findById(bot._id).lean(), levels: await GridLevel.find({ gridBotId: String(bot._id) }).sort({ levelIndex: 1 }).lean() };
}

function pauseBot(userId, botId) { return withBotLock(botId, () => pauseBotUnlocked(userId, botId)); }
async function pauseBotUnlocked(userId, botId) {
    const bot = await GridBot.findOne({ _id: botId, userId }).lean();
    if (!bot) throw new Error('Grid bot not found.');
    if (bot.status === 'stopped') throw new Error('Bot is stopped.');
    if (bot.status === 'paused') return { ok: true, bot };
    const broker = await resolveBroker(bot);
    const levels = await GridLevel.find({ gridBotId: String(bot._id) });
    // GRID-04: pause only when every resting order is confirmed cancelled.
    await cancelLevelsOrThrow(broker, bot, levels, 'Could not pause');
    await GridBot.updateOne({ _id: bot._id }, { $set: { status: 'paused', pausedAt: new Date() } });
    await addLog(bot, 'info', 'Grid bot paused — all resting orders cancelled; any held inventory stays open. Resume re-places the ladder. Auto-close clock is paused too.');
    return { ok: true, bot: await GridBot.findById(bot._id).lean() };
}

function resumeBot(userId, botId) { return withBotLock(botId, () => resumeBotUnlocked(userId, botId)); }
async function resumeBotUnlocked(userId, botId) {
    const bot = await GridBot.findOne({ _id: botId, userId }).lean();
    if (!bot) throw new Error('Grid bot not found.');
    if (bot.status !== 'paused') throw new Error('Bot is not paused.');
    const broker = await resolveBroker(bot);
    const filters = await broker.getFilters(bot.symbol);
    const price = num(await broker.getPrice(bot.symbol), 0);
    // GRID-15: resume revalidates like a start (price/range/TP/SL/filters)
    // and settles any fill that landed while paused BEFORE rebuilding.
    // Nothing flips to running until preflight passes.
    validateGridSetup(bot, filters, price);
    const levels = await GridLevel.find({ gridBotId: String(bot._id) }).sort({ levelIndex: 1 });
    for (const l of levels) {
        if (!l.orderId) continue;
        let order = null;
        try { order = await broker.getOrder(bot.symbol, l.orderId); } catch (_) { order = null; }
        const executed = num(order && order.executedQty, 0);
        if (order && (order.status === 'FILLED' || (brokerLib.isTerminalStatus(order.status) && executed > 0))) {
            await handleLevelFill(bot, l.levelIndex, { ...order, origQty: order.origQty || l.qty }, levels, broker, filters, Date.now(), executed, price);
            await addLog(bot, 'warn', `Settled a fill that landed while paused at level ${l.levelIndex} before resuming.`);
        } else if (order && !brokerLib.isTerminalStatus(order.status)) {
            const r = await cancelLevel(broker, bot, l);
            if (!r.ok) throw new Error(`Could not resume: resting order ${l.orderId} could not be cancelled/settled. Bot stays paused.`);
        } else { clearResting(l); await saveLevel(l); }
    }
    // GRID-15: auto-close deadline shifts by the paused duration.
    const pausedMs = bot.pausedAt ? Math.max(0, Date.now() - new Date(bot.pausedAt).getTime()) : 0;
    const autoCloseAt = bot.autoCloseEnabled && bot.autoCloseAt ? new Date(new Date(bot.autoCloseAt).getTime() + pausedMs) : bot.autoCloseAt;
    bot.status = 'running';
    try { await rebuildLadder(bot, broker, filters, price, Date.now()); }
    catch (e) { bot.status = 'paused'; throw new Error(`Could not resume: ${e.message}. Bot stays paused.`); }
    await GridBot.updateOne({ _id: bot._id }, { $set: { status: 'running', lastError: '', pausedAt: null, autoCloseAt } });
    bot.autoCloseAt = autoCloseAt;
    refreshInventory(bot, levels);
    await saveBot(bot, { inventoryQty: bot.inventoryQty, avgInventoryCost: bot.avgInventoryCost });
    await addLog(bot, 'info', 'Grid bot resumed — ladder re-placed.');
    return { ok: true, bot: await GridBot.findById(bot._id).lean() };
}

function stopBot(userId, botId, opts = {}) { return withBotLock(botId, () => stopBotUnlocked(userId, botId, opts)); }
async function stopBotUnlocked(userId, botId, { closePosition = false } = {}) {
    const bot = await GridBot.findOne({ _id: botId, userId }).lean();
    if (!bot) throw new Error('Grid bot not found.');
    const broker = await resolveBroker(bot);
    const filters = await broker.getFilters(bot.symbol);
    const price = await broker.getPrice(bot.symbol);
    const levels = await GridLevel.find({ gridBotId: String(bot._id) }).sort({ levelIndex: 1 });
    await cancelLevelsOrThrow(broker, bot, levels, 'Could not stop the grid');
    let residualQty = 0;
    if (closePosition && levels.some((l) => num(l.lotQty, 0) > 0)) {
        const closed = await closeAllLots(bot, levels, broker, filters, price, { reason: 'bot stop' });
        residualQty = closed.residualQty;
        if (residualQty > 0) {
            refreshInventory(bot, levels);
            const detail = `Stop close executed ${closed.closedQty}; residual inventory ${residualQty} ${bot.symbol} remains recorded. Grid kept in error state; press Stop again to retry closing.`;
            await GridBot.updateOne({ _id: bot._id }, { $set: { status: 'error', lastError: detail.slice(0, 500), inventoryQty: bot.inventoryQty, avgInventoryCost: bot.avgInventoryCost, realizedProfit: bot.realizedProfit, totalFees: bot.totalFees } });
            await addLog(bot, 'error', detail);
            throw new Error(detail);
        }
    }
    refreshInventory(bot, levels);
    await GridBot.updateOne({ _id: bot._id }, { $set: { status: 'stopped', activeSlot: null, stoppedAt: new Date(), inventoryQty: bot.inventoryQty, avgInventoryCost: bot.avgInventoryCost, realizedProfit: bot.realizedProfit, totalFees: bot.totalFees } });
    await addLog(bot, 'info', `Grid bot stopped — all resting orders cancelled${closePosition ? ' and open inventory closed at market' : ''}.`);
    return { ok: true, bot: await GridBot.findById(bot._id).lean() };
}

// Cancel resting orders, close all held inventory at market, then (if running) re-arm fresh.
function closeAllNow(userId, botId) { return withBotLock(botId, () => closeAllNowUnlocked(userId, botId)); }
async function closeAllNowUnlocked(userId, botId) {
    const bot = await GridBot.findOne({ _id: botId, userId }).lean();
    if (!bot) throw new Error('Grid bot not found.');
    const broker = await resolveBroker(bot);
    const filters = await broker.getFilters(bot.symbol);
    const price = await broker.getPrice(bot.symbol);
    const levels = await GridLevel.find({ gridBotId: String(bot._id) }).sort({ levelIndex: 1 });
    await cancelLevelsOrThrow(broker, bot, levels, 'Could not close all grid orders');
    const closed = await closeAllLots(bot, levels, broker, filters, price, { reason: 'close all' });
    refreshInventory(bot, levels);
    if (closed.residualQty > 0) {
        const detail = `Close-all executed ${closed.closedQty}; residual inventory ${closed.residualQty} ${bot.symbol} remains recorded with pending exits. Ladder not rebuilt over residual inventory.`;
        await saveBot(bot, { lastError: detail.slice(0, 500), inventoryQty: bot.inventoryQty, avgInventoryCost: bot.avgInventoryCost, realizedProfit: bot.realizedProfit, totalFees: bot.totalFees });
        await addLog(bot, 'error', detail);
        throw new Error(detail);
    }
    if (bot.status === 'running') await rebuildLadder(bot, broker, filters, price, Date.now());
    await saveBot(bot, { inventoryQty: bot.inventoryQty, avgInventoryCost: bot.avgInventoryCost, realizedProfit: bot.realizedProfit, totalFees: bot.totalFees });
    return { ok: true, bot: await GridBot.findById(bot._id).lean() };
}

function deleteBot(userId, botId) { return withBotLock(botId, () => deleteBotUnlocked(userId, botId)); }
async function deleteBotUnlocked(userId, botId) {
    const bot = await GridBot.findOne({ _id: botId, userId }).lean();
    if (!bot) throw new Error('Grid bot not found.');
    if (bot.status !== 'stopped') throw new Error('Stop the bot before deleting it.');
    // GRID-14: deleting a stopped bot that still holds kept inventory would
    // orphan a live leveraged position with no record. Block until closed.
    const levels = await GridLevel.find({ gridBotId: String(bot._id) }).lean();
    const held = levels.reduce((s, l) => s + num(l.lotQty, 0), 0);
    if (held > 0 || Math.abs(num(bot.inventoryQty, 0)) > 0) throw new Error(`This bot still holds kept inventory (${held || Math.abs(num(bot.inventoryQty, 0))} ${bot.symbol}). Close the position first (start/stop with close, or close it on the venue and reconcile) — deleting now would orphan it.`);
    await GridLevel.deleteMany({ gridBotId: String(bot._id) });
    await GridBot.deleteOne({ _id: bot._id, userId });
    return { ok: true };
}

// ── polling loop ─────────────────────────────────────────────────────────────
async function pollAll() {
    if (polling) return;
    polling = true;
    try {
        const bots = await GridBot.find({
            $or: [
                { status: 'running' },
                // SYS-34: paused/stopped demo grids still hold leveraged
                // inventory that must stop out at its liquidation price.
                { status: { $in: ['paused', 'stopped'] }, exchangeAccount: 'demo:paper', spotGrid: { $ne: true } },
            ],
        }).lean();
        const spot = require('./spotGrid');
        for (const bot of bots) {
            const id = String(bot._id);
            if (activeBots.has(id)) continue;
            activeBots.add(id);
            try {
                if (bot.spotGrid) await spot.pollBot(bot, Date.now());
                else await pollBot(bot, Date.now());
            } catch (e) { console.warn(`[gridBot] ${id}: ${e.message}`); } finally { activeBots.delete(id); }
        }
    } catch (_) {} finally { polling = false; }
}

function startEngine(intervalMs = POLL_MS) {
    if (timer) return timer;
    timer = setInterval(() => { pollAll().catch(() => {}); }, intervalMs);
    if (typeof timer.unref === 'function') timer.unref();
    setTimeout(() => { pollAll().catch(() => {}); }, 2200).unref?.();
    return timer;
}
function stopEngine() { if (timer) clearInterval(timer); timer = null; }

async function resumeActiveBots() {
    await pollAll();
    startEngine();
}

module.exports = {
    setIO, setBrokerFactory, startEngine, stopEngine, resumeActiveBots,
    startBot, pauseBot, resumeBot, stopBot, closeAllNow, deleteBot, pollBot, pollAll, addLog, assertNoConflict,
    computeGridLevels, qtyForLevel, previewGrid,
    __test: {
        computeGridLevels, qtyForLevel, previewGrid, initGrid, rebuildLadder, maybeTrail, handleLevelFill, healLadder, closeAllLots,
        closeAllLots, validateGridSetup, pollBot, pollBotUnlocked, withBotLock, placeEntryOnLevel, placeExitOnLevel,
    },
};
