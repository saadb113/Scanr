'use strict';

// DCA Bot engine (dedicated — not a Strategy Builder strategy).
//
// A deal opens with a market base order, then rests scaled safety-order limit
// orders below (long) / above (short) the market at widening deviations from
// the base price. When a safety order fills the blended average entry, TP and
// stop are recalculated and the ladder re-armed. When TP / SL fills (or the
// user closes the deal) resting orders are cancelled, P&L is recorded and the
// next deal starts after the cooldown. Everything is event-driven through
// exchange order status polling (default every 5 s) — no condition scanning.

const mongoose = require('mongoose');
const { DcaBot, DcaDeal, BotLog, CustomIndicator, GridBot } = require('./models');
const binanceApi = require('./binance');
const brokerLib = require('./botBroker');
const strategyBot = require('./strategyBot');
const triggerCfg = require('./utils/dcaTrigger');

let _io = null;
let brokerOverride = null;
let timer = null;
let polling = false;
const activeBots = new Set();
const botLocks = new Map();

// DCA-22: per-bot poll timeout. Bots poll concurrently, so one slow exchange call
// can never stall the other DCA bots; a poll that exceeds this bound is reported
// and its bot simply stays "in flight" (skipped) until it really settles.
function dcaPollTimeoutMs() {
    const raw = Number(process.env.DCA_POLL_TIMEOUT_MS);
    return Number.isFinite(raw) && raw >= 50 ? Math.min(10 * 60000, Math.round(raw)) : 45000;
}
function withPollTimeout(promise, ms, label) {
    let timerId = null;
    const timeout = new Promise((_, reject) => {
        timerId = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
        if (timerId && typeof timerId.unref === 'function') timerId.unref();
    });
    return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timerId));
}
// Serialize actions on one DCA bot (poll pass, manual close) so a periodic poll
// can never overwrite a user's close/stop change mid-flight.
function withDcaLock(botId, fn) {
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
const POLL_MS = Math.max(1000, Number(process.env.DCA_POLL_MS) || 5000);
// Test seams: deterministic candles / custom evaluator for indicator entry triggers.
let triggerCandlesFetcherOverride = null;
let triggerEvaluatorOverride = null;

function setIO(io) { _io = io; }
function setBrokerFactory(fn) { brokerOverride = fn || null; }
function setTriggerCandlesFetcher(fn) { triggerCandlesFetcherOverride = fn || null; }
function setTriggerEvaluator(fn) { triggerEvaluatorOverride = fn || null; }
function pct(n) { return Number(n) / 100; }
function num(v, fallback = 0) { const n = Number(v); return Number.isFinite(n) ? n : fallback; }

// ── pure formulas ────────────────────────────────────────────────────────────
// triggerPrice_1 = base × (1 ∓ dev/100); triggerPrice_n = triggerPrice_(n-1) × (1 ∓ (dev × devScale^(n-1))/100)
// safetySize_n   = safetyOrderSize × sizeScale^(n-1)
function computeSafetyPlan(cfg, basePrice) {
    const dir = cfg.direction === 'short' ? 'short' : 'long';
    const sign = dir === 'long' ? -1 : 1;
    const max = Math.max(0, Math.min(20, Math.round(num(cfg.maxSafetyOrders, 0))));
    const base = num(basePrice, 0);
    const deviation = Math.max(0, num(cfg.priceDeviationPct, 0));
    const devScale = Math.max(0, num(cfg.priceDeviationScale, 1)) || 1;
    const size0 = Math.max(0, num(cfg.safetyOrderSize, 0));
    const sizeScale = Math.max(0, num(cfg.safetyOrderSizeScale, 1)) || 1;
    const out = [];
    let prev = base;
    for (let i = 1; i <= max; i += 1) {
        const stepPct = deviation * Math.pow(devScale, i - 1);
        const triggerPrice = prev * (1 + (sign * stepPct) / 100);
        const size = size0 * Math.pow(sizeScale, i - 1);
        out.push({ level: i, deviationPct: Math.round(stepPct * 1e6) / 1e6, triggerPrice, size, qty: triggerPrice > 0 ? size / triggerPrice : 0 });
        prev = triggerPrice;
    }
    return out;
}

function weightedAverage(fills) {
    let cost = 0; let qty = 0;
    for (const f of fills || []) {
        const q = num(f.qty, 0); const p = num(f.price, 0);
        if (!(q > 0) || !(p > 0)) continue;
        cost += p * q; qty += q;
    }
    return { averageEntryPrice: qty > 0 ? cost / qty : 0, totalQty: qty };
}

function takeProfitPrice(averageEntryPrice, direction, takeProfitPct) {
    const avg = num(averageEntryPrice, 0); const tp = Math.max(0, num(takeProfitPct, 0));
    return direction === 'short' ? avg * (1 - pct(tp)) : avg * (1 + pct(tp));
}

function stopLossPrice(averageEntryPrice, direction, stopLossPct) {
    const avg = num(averageEntryPrice, 0); const sl = Math.max(0, num(stopLossPct, 0));
    if (!(sl > 0)) return 0;
    return direction === 'short' ? avg * (1 + pct(sl)) : avg * (1 - pct(sl));
}

// Worst-case preview: base order + every safety order filling at its trigger.
function previewDca(cfg, price) {
    const p = num(price, 0);
    const dir = cfg.direction === 'short' ? 'short' : 'long';
    const baseSize = Math.max(0, num(cfg.baseOrderSize, 0));
    const baseQty = p > 0 ? baseSize / p : 0;
    const plan = computeSafetyPlan(cfg, p);
    const fills = [{ price: p, qty: baseQty }, ...plan.map((x) => ({ price: x.triggerPrice, qty: x.qty }))];
    const blended = weightedAverage(fills);
    const totalCapital = baseSize + plan.reduce((s, x) => s + x.size, 0);
    // quoted notional of the full ladder (safety orders are sized in quote currency, so notional = size)
    const worstAvg = blended.averageEntryPrice;
    const worstTp = takeProfitPrice(worstAvg, dir, cfg.takeProfitPct);
    const worstSl = stopLossPrice(worstAvg, dir, cfg.stopLossPct);
    const avgNow = p;
    const tpNow = takeProfitPrice(avgNow, dir, cfg.takeProfitPct);
    const slNow = stopLossPrice(avgNow, dir, cfg.stopLossPct);
    return {
        direction: dir, price: p, baseQty, baseNotional: baseSize,
        safetyOrders: plan,
        totalCapital,
        totalQtyIfAllFilled: blended.totalQty,
        averageEntryIfAllFilled: worstAvg,
        takeProfitIfAllFilled: worstTp,
        stopLossIfAllFilled: worstSl,
        takeProfitAtBase: tpNow,
        stopLossAtBase: slNow,
        maxLossAtStopIfAllFilled: Number(cfg.stopLossPct) > 0 && blended.totalQty > 0
            ? (dir === 'long' ? (worstSl - worstAvg) : (worstAvg - worstSl)) * blended.totalQty : 0,
    };
}

function recalcDeal(deal, bot) {
    const fills = [{ price: deal.baseOrderPrice, qty: deal.baseOrderQty }, ...(deal.safetyOrders || []).map((x) => ({ price: x.price, qty: x.qty }))];
    const blended = weightedAverage(fills);
    deal.averageEntryPrice = blended.averageEntryPrice;
    deal.totalQty = blended.totalQty;
    deal.takeProfitPrice = Number((takeProfitPrice(deal.averageEntryPrice, deal.direction, bot.takeProfitPct)).toPrecision(12));
    deal.stopLossPrice = Number(stopLossPrice(deal.averageEntryPrice, deal.direction, bot.stopLossPct).toPrecision(12));
    return deal;
}

// Quantity still open for this deal (gross opened minus everything already exited).
function remainingQty(deal) {
    return Math.max(0, num(deal?.totalQty, 0) - num(deal?.closedQty, 0));
}
const QTY_EPS = 1e-9;

// ── helpers ──────────────────────────────────────────────────────────────────
const entrySide = (dir) => (dir === 'short' ? 'sell' : 'buy');
const exitSide = (dir) => (dir === 'short' ? 'buy' : 'sell');
const roundPrice = (price, filters) => Number(binanceApi.roundToTick(price, filters.tickSize || 0.0001));
const roundQty = (qty, filters) => Number(binanceApi.roundDownToStep(qty, filters.stepSize || 0.000001));

function strip(doc) {
    const o = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
    delete o._id; delete o.__v; delete o.createdAt; delete o.updatedAt;
    return o;
}
async function saveDeal(deal) { await DcaDeal.updateOne({ _id: deal._id }, { $set: strip(deal) }); }
async function saveBot(bot, patch) { const p = patch || strip(bot); await DcaBot.updateOne({ _id: bot._id }, { $set: p }); }

async function addLog(bot, level, message) {
    try {
        await BotLog.create({ userId: bot.userId, strategyId: null, botType: 'dca', botId: String(bot._id), level, message });
    } catch (_) { /* logging must never stop the engine */ }
    if (_io) { try { _io.to(String(bot.userId)).emit('strategy:log', { level, message, timestamp: Date.now(), botType: 'dca', botId: String(bot._id) }); } catch (_) {} }
}

// Refuse a second active DCA bot on the same market + venue + account for the user.
async function assertNoConflict(userId, symbol, venue, exchangeAccount, excludeId = null) {
    const v = venue === 'oanda' ? 'oanda' : 'binance';
    const query = {
        userId: String(userId), venue: v, symbol: String(symbol || '').toUpperCase(),
        exchangeAccount: String(exchangeAccount || (v === 'oanda' ? 'oanda:live' : 'binance:mainnet')),
        status: { $in: ['running', 'paused'] },
    };
    if (excludeId) query._id = { $ne: excludeId };
    const clash = await DcaBot.findOne(query).select('_id name').lean();
    if (clash) throw new Error(`You already have an active DCA bot for ${String(symbol || '').toUpperCase()} on this account. Stop or delete "${clash.name || 'your DCA bot'}" before starting another.`);
    // DCA-03: a DCA deal and a grid ladder on the same account+symbol would share the
    // net exchange position, so one engine's exits could consume the other's quantity.
    // Refuse the overlap instead of letting them interfere.
    const gridClash = await GridBot.findOne({
        userId: String(userId), symbol: String(symbol || '').toUpperCase(),
        exchangeAccount: String(exchangeAccount || (v === 'oanda' ? 'oanda:live' : 'binance:mainnet')),
        status: { $in: ['starting', 'running', 'paused', 'error'] },
    }).select('_id name').lean();
    if (gridClash) throw new Error(`You already have an active grid bot for ${String(symbol || '').toUpperCase()} on this account. Stop or delete "${gridClash.name || 'your grid bot'}" before starting a DCA bot.`);
}

async function resolveBroker(bot) {
    if (brokerOverride) return brokerOverride(bot);
    return brokerLib.getBroker(bot.userId, bot.venue, bot.exchangeAccount);
}

async function cancelQuiet(broker, symbol, orderId) {
    if (!orderId) return;
    try { await broker.cancelOrder(symbol, orderId); } catch (_) { /* already filled / gone */ }
}

// An order the exchange no longer knows about ("Order not found", Binance -2013,
// HTTP 404) is treated like a vanished order: the caller re-arms or re-places it.
// Any other error (network timeout, auth, rate limit) is re-thrown so it is never
// mistaken for a vanished order.
function isMissingOrderError(error) {
    const msg = String(error?.message || error || '');
    const code = Number(error?.code);
    if (code === -2013) return true;
    if (Number(error?.status) === 404) return true;
    return /order (was )?not found|order does not exist|unknown order|no such order|does not exist/i.test(msg);
}
async function readOrder(broker, symbol, orderId) {
    try {
        return { order: await broker.getOrder(symbol, orderId), missing: false };
    } catch (error) {
        if (isMissingOrderError(error)) return { order: null, missing: true };
        throw error;
    }
}

// Idempotent placement: try the exchange call; if it times out or reports the client
// ID as already used, look the order up by that deterministic ID and adopt it.
async function placeIdempotent(broker, symbol, clientId, place) {
    try { return await place(); } catch (error) {
        if (clientId && typeof broker.getOrderByClientId === 'function') {
            try { const existing = await broker.getOrderByClientId(symbol, clientId); if (existing && existing.orderId) return existing; } catch (_) { /* keep original error */ }
        }
        throw error;
    }
}

async function placeSafetyOrder(bot, deal, broker, filters, level, nowMs = Date.now()) {
    if (level < 1 || level > (Number(bot.maxSafetyOrders) || 0)) { deal.pendingSafety = null; return null; }
    // A previous attempt left a persisted intent without a confirmed order ID: retry
    // the SAME client ID (idempotent) so a timeout can never double the safety order.
    if (deal.pendingSafety && !deal.pendingSafety.orderId && deal.pendingSafety.clientId && num(deal.pendingSafety.level, 0) === level) {
        const p = deal.pendingSafety;
        const res = await placeIdempotent(broker, bot.symbol, p.clientId, () => broker.placeLimit({ symbol: bot.symbol, side: entrySide(bot.direction), price: p.price, quantity: p.qty, reduceOnly: false, clientOrderId: p.clientId }));
        deal.pendingSafety = { ...p, orderId: String(res.orderId), price: Number(res.price) || p.price, qty: Number(res.origQty) || p.qty };
        await saveDeal(deal);
        await addLog(bot, 'info', `Safety order ${level}/${bot.maxSafetyOrders} resting: ${entrySide(bot.direction).toUpperCase()} ${deal.pendingSafety.qty} ${bot.symbol} @ ${deal.pendingSafety.price}.`);
        return deal.pendingSafety;
    }
    const plan = computeSafetyPlan(bot, deal.baseOrderPrice);
    const target = plan.find((x) => x.level === level);
    if (!target || !(target.triggerPrice > 0)) { deal.pendingSafety = null; return null; }
    const price = roundPrice(target.triggerPrice, filters);
    const qty = roundQty(target.size / price, filters);
    const minQty = num(filters.minQty, 0);
    const minNotional = num(filters.minNotional, 0);
    if (!(qty > 0) || qty < minQty || (minNotional > 0 && qty * price < minNotional)) {
        deal.pendingSafety = null;
        // DCA-12: skip ONLY this level. Remember it (highest skipped level) so the
        // self-heal pass does not retry/log it every poll, and let the NEXT level of
        // the ladder arm instead of blocking the rest of the ladder forever.
        deal.safetySkippedLevel = Math.max(Number(deal.safetySkippedLevel) || 0, level);
        const moreLevels = level < (Number(bot.maxSafetyOrders) || 0);
        await addLog(bot, 'warn', `Safety order ${level} skipped: size ${target.size} USDT is below the exchange minimum (${minNotional} USDT / qty ${minQty})${moreLevels ? ' — trying the next safety level' : ''}.`);
        return { skipped: true, level };
    }
    deal.safetyAttempt = num(deal.safetyAttempt, 0) + 1;
    const clientId = `dca-${String(deal._id)}-s${level}-${deal.safetyAttempt}`.slice(0, 36);
    // Persist the placement intent BEFORE sending it to the exchange.
    const intent = { orderId: '', clientId, price, qty, level, recordedQty: 0, recordedCommission: 0 };
    deal.pendingSafety = intent;
    await saveDeal(deal);
    const res = await placeIdempotent(broker, bot.symbol, clientId, () => broker.placeLimit({ symbol: bot.symbol, side: entrySide(bot.direction), price, quantity: qty, reduceOnly: false, quoteSize: target.size, clientOrderId: clientId }));
    deal.pendingSafety = { ...intent, orderId: String(res.orderId), price: Number(res.price) || price, qty: Number(res.origQty) || qty };
    await saveDeal(deal);
    await addLog(bot, 'info', `Safety order ${level}/${bot.maxSafetyOrders} resting: ${entrySide(bot.direction).toUpperCase()} ${deal.pendingSafety.qty} ${bot.symbol} @ ${deal.pendingSafety.price}.`);
    return deal.pendingSafety;
}

// BOT-67: a deal whose TP (or configured SL) could not be placed is
// UNPROTECTED. Alert at error level and block new safety entries until the
// protection is armed or the deal closes — never average into a naked deal.
function protectionMissing(bot, deal) {
    if (!deal) return false;
    const tpMissing = Number(deal.takeProfitPrice) > 0 && !deal.tpOrderId;
    const slMissing = Number(bot?.stopLossPct) > 0 && !deal.slOrderId;
    return tpMissing || slMissing;
}

async function placeTpOrder(bot, deal, broker, filters) {
    if (deal.tpOrderId) { await cancelQuiet(broker, bot.symbol, deal.tpOrderId); deal.tpOrderId = ''; deal.tpClientId = ''; }
    deal.tpRecordedQty = 0; deal.tpRecordedCommission = 0;
    const price = roundPrice(deal.takeProfitPrice, filters);
    // Only the quantity still open after any partial exits is protected/sold.
    const qty = roundQty(remainingQty(deal), filters);
    if (!(price > 0) || !(qty > 0)) return null;
    // Reuse an unconfirmed intent's client ID; otherwise derive a fresh deterministic one.
    if (!deal.tpClientId) {
        deal.tpAttempt = num(deal.tpAttempt, 0) + 1;
        deal.tpClientId = `dca-${String(deal._id)}-tp-${deal.tpAttempt}`.slice(0, 36);
    }
    await saveDeal(deal); // persist intent before sending
    const res = await placeIdempotent(broker, bot.symbol, deal.tpClientId, () => broker.placeLimit({ symbol: bot.symbol, side: exitSide(bot.direction), price, quantity: qty, reduceOnly: true, clientOrderId: deal.tpClientId }));
    deal.tpOrderId = String(res.orderId);
    deal.tpOrderPrice = Number(res.price) || price;
    deal.takeProfitPrice = deal.tpOrderPrice;
    await saveDeal(deal);
    return deal.tpOrderId;
}

async function placeSlOrder(bot, deal, broker, filters, { quiet = false } = {}) {
    if (!(Number(bot.stopLossPct) > 0)) return null;
    if (deal.slOrderId) { await cancelQuiet(broker, bot.symbol, deal.slOrderId); deal.slOrderId = ''; deal.slClientId = ''; }
    deal.slRecordedQty = 0; deal.slRecordedCommission = 0;
    const price = roundPrice(deal.stopLossPrice, filters);
    const qty = roundQty(remainingQty(deal), filters);
    if (!(price > 0) || !(qty > 0)) return null;
    if (!deal.slClientId) {
        deal.slAttempt = num(deal.slAttempt, 0) + 1;
        deal.slClientId = `dca-${String(deal._id)}-sl-${deal.slAttempt}`.slice(0, 36);
    }
    await saveDeal(deal); // persist intent before sending
    try {
        const res = await placeIdempotent(broker, bot.symbol, deal.slClientId, () => broker.placeStopMarket({ symbol: bot.symbol, side: exitSide(bot.direction), stopPrice: price, quantity: qty, clientOrderId: deal.slClientId }));
        if (res && res.orderId) { deal.slOrderId = String(res.orderId); deal.slOrderPrice = Number(res.stopPrice) || price; }
        await saveDeal(deal);
        return deal.slOrderId || null;
    } catch (error) {
        // Intent stays persisted (slClientId) so the next poll retries the same ID.
        if (!quiet) await addLog(bot, 'warn', `Stop-loss order could not be placed (${error.message}); continuing with take-profit only.`);
        return null;
    }
}

async function openDeal(bot, broker, nowMs = Date.now()) {
    const filters = await broker.getFilters(bot.symbol);
    const price = await broker.getPrice(bot.symbol);
    if (!(price > 0)) throw new Error(`No price available for ${bot.symbol}.`);
    const qty = roundQty(num(bot.baseOrderSize, 0) / price, filters);
    const minQty = num(filters.minQty, 0); const minNotional = num(filters.minNotional, 0);
    if (!(qty > 0) || qty < minQty || (minNotional > 0 && qty * price < minNotional)) {
        throw new Error(`Base order is below the exchange minimum: ${bot.baseOrderSize} USDT at ${price} → qty ${qty} (min qty ${minQty}, min notional ${minNotional} USDT).`);
    }
    // BOT-19: leverage failures (open position at another leverage, bracket cap) block the deal — never swallow them.
    if (bot.venue === 'binance') await broker.setLeverage(bot.symbol, num(bot.leverage, 1), num(bot.baseOrderSize, 0));
    const dealId = new mongoose.Types.ObjectId();
    const baseClientId = `dca-${String(dealId)}-base`;
    // Persist the deal in `opening` state BEFORE the market order is sent. A crash or
    // timeout after the exchange fills it leaves a recoverable record instead of an
    // orphaned position that the next poll would duplicate [DCA-06, BOT-02].
    const deal = await DcaDeal.create({
        _id: dealId, dcaBotId: String(bot._id), userId: bot.userId, symbol: bot.symbol, direction: bot.direction,
        status: 'opening', safetyOrdersFilled: 0, safetyOrders: [], pendingSafety: null, safetySkippedLevel: 0,
        baseOrderId: '', baseClientId, baseOrderPrice: price, baseOrderQty: qty,
        averageEntryPrice: 0, totalQty: 0, tpOrderId: '', slOrderId: '',
        fees: 0, openedAt: new Date(nowMs),
    });
    await saveDeal(deal);
    // DCA-10: once the opening deal exists the queued entry signal has been consumed —
    // even if the base-order confirmation is ambiguous, the opening deal owns reconciliation.
    if (bot.pendingSignal) {
        bot.pendingSignal = null;
        await DcaBot.updateOne({ _id: bot._id }, { $set: { pendingSignal: null } }).catch(() => {});
    }
    let entry;
    try {
        entry = await placeIdempotent(broker, bot.symbol, baseClientId, () => broker.placeMarket({ symbol: bot.symbol, side: entrySide(bot.direction), quantity: qty, reduceOnly: false, quoteSize: num(bot.baseOrderSize, 0), clientOrderId: baseClientId }));
    } catch (error) {
        // Confirmation is ambiguous: the opening deal + client ID stay persisted and
        // the next poll reconciles/adopts the order instead of placing a second base.
        throw new Error(`Base order for the new deal could not be confirmed yet (${error.message}); it will be reconciled on the next poll.`);
    }
    return activateOpeningDeal(bot, deal, broker, filters, entry, { nowMs });
}

// Turn a persisted `opening` deal into an `active` one once the base fill is known,
// then place its protection. The deal always exists before any protection call.
async function activateOpeningDeal(bot, deal, broker, filters, entry, { nowMs = Date.now() } = {}) {
    if (!(entry && (entry.status === 'FILLED' || num(entry.executedQty, 0) > 0))) {
        if (entry && entry.orderId) { deal.baseOrderId = String(entry.orderId); await saveDeal(deal); }
        return deal;
    }
    const fillPrice = num(entry.avgPrice, 0) || num(entry.price, 0) || num(deal.baseOrderPrice, 0);
    const fillQty = num(entry.executedQty, 0) || num(deal.baseOrderQty, 0);
    deal.status = 'active';
    deal.baseOrderId = String(entry.orderId || deal.baseOrderId || '');
    deal.baseOrderPrice = fillPrice; deal.baseOrderQty = fillQty;
    deal.averageEntryPrice = fillPrice; deal.totalQty = fillQty;
    deal.fees = num(deal.fees, 0) + num(entry.commission, 0);
    deal.baseFilledAt = new Date(nowMs);
    recalcDeal(deal, bot);
    await saveDeal(deal);
    try { await placeTpOrder(bot, deal, broker, filters); } catch (e) {
        await addLog(bot, 'error', `UNPROTECTED deal: take-profit could not be placed (${e.message}); retrying on the next poll and blocking new safety entries until protected.`);
    }
    try { await placeSlOrder(bot, deal, broker, filters); } catch (e) {
        await addLog(bot, 'error', `UNPROTECTED deal: stop-loss could not be placed (${e.message}); retrying on the next poll and blocking new safety entries until protected.`);
    }
    if ((Number(bot.maxSafetyOrders) || 0) > 0 && protectionMissing(bot, deal)) {
        await addLog(bot, 'error', 'UNPROTECTED deal: safety orders are blocked until take-profit/stop-loss protection is armed or the deal is closed.');
    } else if ((Number(bot.maxSafetyOrders) || 0) > 0) {
        try { await placeSafetyOrder(bot, deal, broker, filters, 1, nowMs); } catch (e) {
            await addLog(bot, 'warn', `Safety order 1 could not be placed yet (${e.message}); retrying on the next poll.`);
        }
    }
    await saveDeal(deal);
    await addLog(bot, 'trade', `Deal opened: ${bot.direction.toUpperCase()} ${fillQty} ${bot.symbol} @ ${fillPrice}. TP ${deal.takeProfitPrice} · avg entry ${deal.averageEntryPrice}.`);
    return deal;
}

// Reconcile an `opening` deal whose exchange outcome was unknown (timeout/crash).
async function reconcileOpeningDeal(bot, deal, broker, nowMs, { running = false } = {}) {
    const filters = await broker.getFilters(bot.symbol);
    const clientId = deal.baseClientId || `dca-${String(deal._id)}-base`;
    let entry = null;
    if (deal.baseOrderId) {
        try { entry = await broker.getOrder(bot.symbol, deal.baseOrderId); } catch (e) { if (!isMissingOrderError(e)) throw e; }
    }
    if (!entry && typeof broker.getOrderByClientId === 'function') {
        try { entry = await broker.getOrderByClientId(bot.symbol, clientId); } catch (e) { if (!isMissingOrderError(e)) throw e; }
    }
    if (entry && entry.orderId) {
        deal.baseOrderId = String(entry.orderId);
        await saveDeal(deal);
        if (entry.status === 'FILLED' || num(entry.executedQty, 0) > 0) return activateOpeningDeal(bot, deal, broker, filters, entry, { nowMs });
        if (!brokerLib.isTerminalStatus(entry.status)) {
            await addLog(bot, 'info', `Base order ${entry.orderId} is still open on the exchange; waiting for it to fill.`);
            return null;
        }
        // Terminal without any fill: the base never executed; release the opening deal.
        deal.status = 'cancelled'; deal.closeReason = 'base_not_filled'; deal.closedAt = new Date(nowMs);
        await saveDeal(deal);
        await addLog(bot, 'warn', `Base order ended ${entry.status} without filling; the opening deal was cancelled.`);
        return null;
    }
    // No trace of the order on the exchange. Re-send with the SAME client ID: a
    // broker that did accept it returns the existing order instead of duplicating.
    if (!running) return null;
    const qty = roundQty(num(deal.baseOrderQty, 0), filters);
    if (!(qty > 0)) { deal.status = 'cancelled'; deal.closeReason = 'base_invalid'; deal.closedAt = new Date(nowMs); await saveDeal(deal); return null; }
    const res = await placeIdempotent(broker, bot.symbol, clientId, () => broker.placeMarket({ symbol: bot.symbol, side: entrySide(bot.direction), quantity: qty, reduceOnly: false, quoteSize: num(bot.baseOrderSize, 0), clientOrderId: clientId }));
    if (res && res.orderId) { deal.baseOrderId = String(res.orderId); await saveDeal(deal); }
    if (res && (res.status === 'FILLED' || num(res.executedQty, 0) > 0)) return activateOpeningDeal(bot, deal, broker, filters, res, { nowMs });
    return null;
}

// Record one exit fill (full or partial) against the deal's quantity ledger.
// averageEntryPrice and totalQty (gross opened) are unchanged; closedQty grows,
// so the remaining position stays tracked and protected [DCA-01, DCA-02, DCA-16].
function recordExitFill(deal, { reason, exitPrice, exitQty, commission = 0, orderId = '', nowMs = Date.now() }) {
    const remainingBefore = remainingQty(deal);
    const requested = num(exitQty, 0);
    const qty = Math.min(requested > 0 ? requested : remainingBefore, remainingBefore);
    if (!(qty > QTY_EPS)) return { qty: 0, remaining: remainingBefore, gross: 0, fee: 0 };
    const avg = num(deal.averageEntryPrice, 0);
    const price = num(exitPrice, 0);
    const gross = (deal.direction === 'short' ? avg - price : price - avg) * qty;
    const fee = Math.max(0, num(commission, 0));
    deal.realizedGross = num(deal.realizedGross, 0) + gross;
    deal.fees = num(deal.fees, 0) + fee;
    deal.closedQty = num(deal.closedQty, 0) + qty;
    deal.partialExits = [...(deal.partialExits || []), { qty, price, commission: fee, reason, orderId: String(orderId || ''), at: new Date(nowMs) }];
    deal.exitPrice = price;
    return { qty, remaining: Math.max(0, remainingBefore - qty), gross, fee };
}

// Only call when nothing of the deal remains open. Cancels every resting order
// that belonged to this deal, computes the net PnL from the full fill ledger,
// updates bot stats/cooldown and journals-visible deal fields.
async function finalizeDeal(bot, deal, broker, { reason, exitPrice, nowMs = Date.now() }) {
    if (deal.pendingSafety?.orderId) await cancelQuiet(broker, bot.symbol, deal.pendingSafety.orderId);
    deal.pendingSafety = null;
    if (deal.tpOrderId) await cancelQuiet(broker, bot.symbol, deal.tpOrderId);
    if (deal.slOrderId) await cancelQuiet(broker, bot.symbol, deal.slOrderId);
    deal.tpOrderId = ''; deal.slOrderId = '';
    deal.tpClientId = ''; deal.slClientId = '';
    deal.tpRecordedQty = 0; deal.tpRecordedCommission = 0; deal.slRecordedQty = 0; deal.slRecordedCommission = 0;
    const fees = num(deal.fees, 0);
    const pnl = Number((num(deal.realizedGross, 0) - fees).toFixed(8));
    deal.status = 'completed';
    deal.exitPrice = num(exitPrice, 0) || num(deal.exitPrice, 0);
    deal.realizedPnl = pnl;
    deal.fees = fees;
    deal.closeReason = reason || deal.closeReason || 'TP';
    deal.closedAt = new Date(nowMs);
    await saveDeal(deal);
    const cooldownMs = Math.max(0, num(bot.cooldownAfterCloseMinutes, 0)) * 60000;
    const botPatch = {
        closedDeals: (Number(bot.closedDeals) || 0) + 1,
        realizedPnl: Number(((Number(bot.realizedPnl) || 0) + pnl).toFixed(8)),
        feesPaid: Number(((Number(bot.feesPaid) || 0) + fees).toFixed(8)),
        nextDealAt: new Date(nowMs + cooldownMs),
        lastError: '',
    };
    Object.assign(bot, botPatch);
    await saveBot(bot, botPatch);
    await addLog(bot, 'trade', `Deal closed (${deal.closeReason}): ${deal.direction.toUpperCase()} ${round8(deal.totalQty)} ${bot.symbol} @ exit ${deal.exitPrice} vs avg ${deal.averageEntryPrice} → P&L ${pnl} (fees ${fees}).${bot.status === 'running' ? ` Next deal after ${num(bot.cooldownAfterCloseMinutes, 0)} min cooldown.` : ''}`);
    return deal;
}
const round8 = (v) => Number(Number(v || 0).toFixed(8));

// Direct whole-deal close helper (kept for callers/tests): records the exit and
// finalizes only when the ledger shows nothing left open.
async function closeDealInternal(bot, deal, broker, opts) {
    const { reason, exitPrice, exitQty, commission = 0, nowMs = Date.now(), orderId = '' } = opts;
    recordExitFill(deal, { reason, exitPrice, exitQty, commission, orderId, nowMs });
    if (remainingQty(deal) <= QTY_EPS) return finalizeDeal(bot, deal, broker, { reason, exitPrice, nowMs });
    await saveDeal(deal);
    return deal;
}

// ── indicator entry trigger ──────────────────────────────────────────────────
// Evaluates the bot's entry conditions once per closed candle of entryTimeframe.
// The first evaluation after a start/resume is only a baseline (so a market that
// already matches is skipped). A deal may open only on a false -> true edge.
async function evaluateEntryTrigger(bot, nowMs = Date.now()) {
    if (!bot || bot.entryTrigger !== 'indicator') return { active: false, transition: false, current: null, detail: '' };
    const conditions = Array.isArray(bot.entryConditions) ? bot.entryConditions : [];
    const timeframe = triggerCfg.TRIGGER_TIMEFRAMES.includes(bot.entryTimeframe) ? bot.entryTimeframe : '15m';
    const prev = bot.triggerState && typeof bot.triggerState === 'object' ? bot.triggerState : null;
    const candleOpenTs = triggerCfg.currentTriggerCandleOpenTs(nowMs, timeframe);

    if (!conditions.length) {
        const detail = 'No entry conditions configured.';
        const state = { lastResult: null, candleOpenTs, checkedAt: new Date(nowMs), detail };
        if (!prev || prev.detail !== detail) {
            await DcaBot.updateOne({ _id: bot._id }, { $set: { triggerState: state } }).catch(() => {});
            bot.triggerState = state;
        }
        return { active: true, transition: false, current: null, detail };
    }

    // Same candle already evaluated: indicators on closed candles cannot change.
    if (prev && (prev.lastResult === true || prev.lastResult === false) && prev.candleOpenTs === candleOpenTs) {
        return { active: true, transition: false, current: prev.lastResult, detail: prev.detail || '', cached: true };
    }

    try {
        // DCA-11/BOT-50: evaluate direction-sensitive triggers for THIS bot's direction.
        const tradeDir = bot.direction === 'short' ? 'bearish' : 'bullish';
        const result = triggerEvaluatorOverride
            ? await triggerEvaluatorOverride(bot, { timeframe, conditions, nowMs, candleOpenTs, tradeDir })
            : await strategyBot.evaluateIndicatorConditions({
                userId: bot.userId,
                symbol: bot.symbol,
                timeframe,
                conditions,
                tradeDir,
                market: { exchange: bot.venue === 'oanda' ? 'oanda' : 'binance', venue: bot.venue || 'binance' },
                candlesFetcherOverride: triggerCandlesFetcherOverride,
                customDefsOverride: Array.isArray(bot.entryIndicatorSnapshot) && bot.entryIndicatorSnapshot.length ? bot.entryIndicatorSnapshot : null,
            });
        const current = Boolean(result && result.matched);
        const detail = String(result?.detail || '').slice(0, 500);
        const prevResult = prev && (prev.lastResult === true || prev.lastResult === false) ? prev.lastResult : null;
        const transition = prevResult === false && current === true;
        const state = { lastResult: current, candleOpenTs, checkedAt: new Date(nowMs), detail };
        await DcaBot.updateOne({ _id: bot._id }, { $set: { triggerState: state } }).catch(() => {});
        bot.triggerState = state;
        if (prevResult === null) {
            await addLog(bot, 'info', `Entry trigger armed on ${timeframe}: ${detail || 'conditions evaluated'} → ${current ? 'currently true; waiting for it to become true again' : 'not true yet'}.`);
        } else if (transition) {
            await addLog(bot, 'signal', `Entry condition became true on ${timeframe}: ${detail || 'conditions met'}.`);
        } else if (prevResult === true && current === false) {
            await addLog(bot, 'info', `Entry condition reset on ${timeframe}: ${detail || 'no longer true'}. Waiting for it to become true again.`);
        }
        return { active: true, transition, current, detail, state };
    } catch (error) {
        const message = String(error?.message || error || 'Indicator check failed').slice(0, 300);
        if (!(prev && prev.errorCandleTs === candleOpenTs)) {
            await addLog(bot, 'warn', `Entry condition check failed on ${timeframe}: ${message}`);
        }
        const state = {
            lastResult: prev && (prev.lastResult === true || prev.lastResult === false) ? prev.lastResult : null,
            candleOpenTs: prev?.candleOpenTs ?? null,
            checkedAt: new Date(nowMs),
            detail: `Indicator check failed: ${message}`,
            error: true,
            errorCandleTs: candleOpenTs,
        };
        await DcaBot.updateOne({ _id: bot._id }, { $set: { triggerState: state } }).catch(() => {});
        bot.triggerState = state;
        return { active: true, transition: false, current: state.lastResult, detail: state.detail, error: message };
    }
}

// ── one reconciliation pass for a bot ────────────────────────────────────────
// Runs for running bots, paused bots (their resting exits are watched) and stopped
// bots that still hold an active deal (take-profit / stop-loss stay live on the
// exchange, so their fills must still be recorded and journalled). A stopped or
// paused bot never opens a new deal and never arms new safety orders.
async function pollBotUnlocked(bot, nowMs = Date.now(), opts = {}) {
    if (!bot) return { ok: true, skipped: true };
    const patch = { lastPollAt: new Date(nowMs), lastError: '' };
    const prevError = String(bot.lastError || '');
    const logOnce = async (level, message) => { if (prevError !== message) await addLog(bot, level, message); };
    try {
        const broker = await resolveBroker(bot);
        const running = bot.status === 'running';
        // Indicator triggers are evaluated every pass while running — also while
        // a deal is open or in cooldown — so the stored truth is always current.
        let entryGate = null;
        if (bot.entryTrigger === 'indicator' && running) {
            entryGate = await evaluateEntryTrigger(bot, nowMs);
        }
        // DCA-10: a trigger edge that fires while the bot cannot open (cooldown, active
        // deal, or a failed/ambiguous open) is queued as `pendingSignal` with an expiry,
        // then consumed only after a deal actually opens.
        const signalTimeframe = triggerCfg.TRIGGER_TIMEFRAMES.includes(bot.entryTimeframe) ? bot.entryTimeframe : '15m';
        const makePendingSignal = (gate) => {
            const candleOpenTs = Number(gate?.state?.candleOpenTs ?? triggerCfg.currentTriggerCandleOpenTs(nowMs, signalTimeframe));
            return {
                candleOpenTs,
                expiresAt: triggerCfg.pendingSignalExpiry(candleOpenTs, signalTimeframe),
                detail: String(gate?.detail || '').slice(0, 300),
                createdAt: new Date(nowMs),
            };
        };
        const queuePendingSignal = async (why) => {
            const sig = makePendingSignal(entryGate);
            bot.pendingSignal = sig; patch.pendingSignal = sig;
            await addLog(bot, 'signal', `Entry signal queued${why}: ${sig.detail || 'conditions met'}. Valid until ${new Date(sig.expiresAt).toISOString()} — it will open when the bot is free.`);
            return sig;
        };
        let deal = await DcaDeal.findOne({ dcaBotId: String(bot._id), status: 'active' }).sort({ openedAt: -1 });
        // A persisted `opening` deal means the previous base order outcome was ambiguous.
        // Reconcile it by client ID before any new deal may open [DCA-06, BOT-02].
        if (!deal) {
            const opening = await DcaDeal.findOne({ dcaBotId: String(bot._id), status: 'opening' }).sort({ openedAt: -1 });
            if (opening) {
                try {
                    const recovered = await reconcileOpeningDeal(bot, opening, broker, nowMs, { running });
                    if (recovered && recovered.status === 'active') deal = recovered;
                } catch (e) {
                    patch.lastError = `Opening deal could not be reconciled yet: ${String(e.message || e).slice(0, 300)}`;
                    await logOnce('warn', patch.lastError);
                }
                if (!deal) { await saveBot(bot, patch); return { ok: true, opening: true }; }
            }
        }
        // A new edge while a deal is already active/opening: keep it until the bot is free.
        if (deal && running && bot.entryTrigger === 'indicator' && entryGate?.transition) {
            await queuePendingSignal(' while a deal is active');
        }
        if (!deal) {
            if (!running) { await saveBot(bot, patch); return { ok: true, idle: true }; }
            // Expire a stale pending signal before it can open anything late.
            let pending = bot.pendingSignal && num(bot.pendingSignal.expiresAt, 0) > nowMs ? bot.pendingSignal : null;
            if (bot.pendingSignal && !pending) {
                bot.pendingSignal = null; patch.pendingSignal = null;
                await addLog(bot, 'info', `Pending entry signal expired on ${signalTimeframe} before the bot was free; waiting for a fresh trigger.`);
            }
            const cooldownMs = Math.max(0, num(bot.cooldownAfterCloseMinutes, 0)) * 60000;
            const lastClosed = await DcaDeal.findOne({ dcaBotId: String(bot._id), status: 'completed' }).sort({ closedAt: -1 }).lean();
            let earliest = lastClosed?.closedAt ? new Date(lastClosed.closedAt).getTime() + cooldownMs : 0;
            // A fresh start (startBot) begins a new run: a cooldown left over from an
            // earlier run does not delay its first deal. Pause → resume and ordinary
            // polls keep the cooldown of the deal that just closed.
            if (opts && opts.freshStart) earliest = 0;
            if (nowMs < earliest) {
                patch.nextDealAt = new Date(earliest);
                if (entryGate?.transition) await queuePendingSignal(' during cooldown');
                await saveBot(bot, patch);
                return { ok: true, cooldown: true, nextDealAt: patch.nextDealAt, pendingSignal: Boolean(bot.pendingSignal) };
            }
            if (bot.entryTrigger === 'indicator') {
                // Fresh edge on this candle replaces any older queued signal.
                if (entryGate?.transition) {
                    pending = makePendingSignal(entryGate);
                    bot.pendingSignal = pending; patch.pendingSignal = pending;
                }
                // Re-evaluated conditions: a queued signal is only honoured while the
                // condition is still true now (cooldown/deal-end re-check).
                if (pending && entryGate && entryGate.current === false) {
                    pending = null; bot.pendingSignal = null; patch.pendingSignal = null;
                    await addLog(bot, 'info', `Queued entry signal discarded — conditions are no longer true on ${signalTimeframe}.`);
                } else if (pending && entryGate && entryGate.error) {
                    // Cannot re-verify right now: keep the queued signal until it expires, but do not open blind.
                    patch.nextDealAt = null;
                    await saveBot(bot, patch);
                    return { ok: true, waiting: true, pendingSignal: true, detail: entryGate.detail || '', error: entryGate.error };
                }
                if (!pending) {
                    patch.nextDealAt = null;
                    await saveBot(bot, patch);
                    return {
                        ok: true, waiting: true, detail: entryGate?.detail || '',
                        lastResult: entryGate?.current ?? null, error: entryGate?.error || undefined,
                    };
                }
                // Persist the pending signal BEFORE the open attempt so a failed or
                // ambiguous open keeps it and retries on the next poll (no new edge needed).
                bot.pendingSignal = pending; patch.pendingSignal = pending;
                patch.nextDealAt = null;
                await saveBot(bot, patch);
                const freshEdge = Boolean(entryGate?.transition);
                const created = await openDeal(bot, broker, nowMs);
                bot.pendingSignal = null;
                await saveBot(bot, { pendingSignal: null }).catch(() => {});
                await addLog(bot, 'info', `Deal opened on ${freshEdge ? 'fresh' : 'queued'} entry trigger (${pending.detail || 'conditions met'}).`);
                return { ok: true, opened: String(created._id), fromPending: !freshEdge };
            }
            patch.nextDealAt = null;
            await saveBot(bot, patch);
            const created = await openDeal(bot, broker, nowMs);
            return { ok: true, opened: String(created._id) };
        }
        const filters = await broker.getFilters(bot.symbol);

        // A safety placement that timed out left a persisted intent (clientId, no orderId).
        // Adopt the order by client ID if the exchange has it, otherwise retry the same ID.
        if (deal.pendingSafety && !deal.pendingSafety.orderId && deal.pendingSafety.clientId) {
            let found = null;
            if (typeof broker.getOrderByClientId === 'function') {
                try { found = await broker.getOrderByClientId(bot.symbol, deal.pendingSafety.clientId); } catch (e) { if (!isMissingOrderError(e)) throw e; }
            }
            if (found && found.orderId) {
                deal.pendingSafety = { ...deal.pendingSafety, orderId: String(found.orderId) };
                await saveDeal(deal);
            } else if (running) {
                try { await placeSafetyOrder(bot, deal, broker, filters, deal.pendingSafety.level, nowMs); } catch (e) {
                    patch.lastError = `Safety order ${deal.pendingSafety?.level} could not be placed: ${String(e.message || e).slice(0, 300)}`;
                    await logOnce('error', `Engine error: ${patch.lastError}`);
                }
            }
        }

        // ── Phase 1: collect the state of every resting order BEFORE mutating ──
        // Safety, TP and SL can all fill inside one poll interval. Reading them
        // first and then applying every fill in exchange-timestamp order keeps the
        // deal quantity ledger exact [DCA-01, DCA-02, DCA-16].
        const events = [];
        if (deal.pendingSafety && deal.pendingSafety.orderId) {
            const { order: o, missing } = await readOrder(broker, bot.symbol, deal.pendingSafety.orderId);
            const level = deal.pendingSafety.level;
            const orderId = String(deal.pendingSafety.orderId);
            if (missing) events.push({ kind: 'safetyDead', level, orderId, status: 'MISSING' });
            else {
                const executed = num(o.executedQty, 0);
                const commission = num(o.commission, 0);
                const recQ = num(deal.pendingSafety.recordedQty, 0);
                const recC = num(deal.pendingSafety.recordedCommission, 0);
                const terminal = brokerLib.isTerminalStatus(o.status);
                const origQty = num(o.origQty, 0) || num(deal.pendingSafety.qty, 0);
                let inc = Math.max(0, executed - recQ);
                if (!(inc > QTY_EPS) && terminal && o.status === 'FILLED' && executed <= 0) inc = Math.max(0, origQty - recQ);
                if (inc > QTY_EPS) {
                    events.push({
                        kind: 'safetyFill', level, orderId, qty: inc,
                        price: num(o.avgPrice, 0) || num(o.price, 0) || deal.pendingSafety.price,
                        commission: Math.max(0, commission - recC), terminal, origQty, executedTotal: recQ + inc,
                        ts: num(o.updateTime, nowMs) || nowMs,
                    });
                } else if (terminal) events.push({ kind: 'safetyDead', level, orderId, status: o.status });
            }
        }
        const collectExitOrder = async (reason, orderId, recQtyKey, recCommKey, priceFallback) => {
            if (!orderId) return;
            const { order: o, missing } = await readOrder(broker, bot.symbol, orderId);
            const id = String(orderId);
            if (missing) { events.push({ kind: 'exitDead', reason, orderId: id, status: 'MISSING' }); return; }
            const executed = num(o.executedQty, 0);
            const commission = num(o.commission, 0);
            const recQ = num(deal[recQtyKey], 0);
            const recC = num(deal[recCommKey], 0);
            const terminal = brokerLib.isTerminalStatus(o.status);
            let inc = Math.max(0, executed - recQ);
            if (!(inc > QTY_EPS) && terminal && o.status === 'FILLED' && executed <= 0) inc = Math.max(0, (num(o.origQty, 0) || remainingQty(deal)) - recQ);
            if (inc > QTY_EPS) {
                events.push({
                    kind: 'exit', reason, orderId: id, qty: inc,
                    price: num(o.avgPrice, 0) || num(priceFallback, 0) || deal.averageEntryPrice,
                    commission: Math.max(0, commission - recC), terminal,
                    ts: num(o.updateTime, nowMs) || nowMs,
                });
            } else if (terminal) events.push({ kind: 'exitDead', reason, orderId: id, status: o.status });
        };
        await collectExitOrder('TP', deal.tpOrderId, 'tpRecordedQty', 'tpRecordedCommission', deal.tpOrderPrice || deal.takeProfitPrice);
        await collectExitOrder('SL', deal.slOrderId, 'slRecordedQty', 'slRecordedCommission', deal.slOrderPrice || deal.stopLossPrice);

        // ── Phase 2: apply fills in exchange timestamp order to one quantity ledger ──
        const fills = events.filter((e) => e.kind === 'safetyFill' || e.kind === 'exit')
            .sort((a, b) => (a.ts - b.ts) || ((a.kind === 'safetyFill' ? 0 : 1) - (b.kind === 'safetyFill' ? 0 : 1)));
        let rearmExits = false;
        let safetyChanged = false;
        let lastExitReason = '';
        let lastExitPrice = 0;
        for (const ev of fills) {
            if (ev.kind === 'safetyFill') {
                deal.safetyOrders.push({ orderId: ev.orderId, price: ev.price, qty: ev.qty, filledAt: new Date(ev.ts), level: ev.level, commission: ev.commission });
                deal.fees = num(deal.fees, 0) + ev.commission;
                recalcDeal(deal, bot);
                safetyChanged = true; rearmExits = true;
                if (ev.terminal) {
                    deal.safetyOrdersFilled = Math.max(num(deal.safetyOrdersFilled, 0), ev.level);
                    deal.pendingSafety = null;
                    const leftover = Math.max(0, num(ev.origQty, 0) - num(ev.executedTotal, 0));
                    if (leftover > QTY_EPS) await addLog(bot, 'warn', `Safety order ${ev.level} filled ${round8(ev.executedTotal)} of ${ev.origQty}; the unfilled remainder ${round8(leftover)} was abandoned by the exchange.`);
                } else if (deal.pendingSafety) {
                    deal.pendingSafety = { ...deal.pendingSafety, recordedQty: ev.executedTotal, recordedCommission: num(deal.pendingSafety.recordedCommission, 0) + ev.commission };
                }
                await addLog(bot, 'trade', `Safety order ${ev.level}/${bot.maxSafetyOrders} filled ${round8(ev.qty)} @ ${ev.price} (total on level ${round8(ev.executedTotal)}). New average entry ${deal.averageEntryPrice} · TP ${deal.takeProfitPrice}.`);
            } else if (ev.kind === 'exit') {
                const r = recordExitFill(deal, { reason: ev.reason, exitPrice: ev.price, exitQty: ev.qty, commission: ev.commission, orderId: ev.orderId, nowMs: ev.ts });
                if (r.qty > QTY_EPS) {
                    if (ev.reason === 'TP') { deal.tpRecordedQty = num(deal.tpRecordedQty, 0) + ev.qty; deal.tpRecordedCommission = num(deal.tpRecordedCommission, 0) + ev.commission; }
                    else { deal.slRecordedQty = num(deal.slRecordedQty, 0) + ev.qty; deal.slRecordedCommission = num(deal.slRecordedCommission, 0) + ev.commission; }
                    rearmExits = true; lastExitReason = ev.reason; lastExitPrice = ev.price;
                    if (r.remaining > QTY_EPS) await addLog(bot, 'trade', `${ev.reason} partially filled ${round8(r.qty)} ${bot.symbol} @ ${ev.price}; ${round8(r.remaining)} still open and will be re-protected at avg ${deal.averageEntryPrice}.`);
                }
            }
        }

        // Everything filled? Only now may a deal be marked completed.
        let remaining = remainingQty(deal);
        if (remaining <= QTY_EPS && num(deal.closedQty, 0) > 0) {
            await finalizeDeal(bot, deal, broker, { reason: lastExitReason || 'TP', exitPrice: lastExitPrice || deal.exitPrice, nowMs });
            return { ok: true, closed: lastExitReason || 'TP' };
        }
        // Persist fills before touching any resting order: a crash below self-heals.
        if (fills.length) await saveDeal(deal);

        // ── Phase 3: handle orders that ended without (more) fills ──
        for (const ev of events) {
            if (ev.kind === 'safetyDead') {
                deal.pendingSafety = null;
                await saveDeal(deal);
                await addLog(bot, 'warn', running
                    ? `Safety order ${ev.level} was no longer resting on the exchange (${ev.status}); re-arming it.`
                    : `Safety order ${ev.level} was no longer resting on the exchange; the bot is not running, so it was not re-armed.`);
            } else if (ev.kind === 'exitDead') {
                const idKey = ev.reason === 'TP' ? 'tpOrderId' : 'slOrderId';
                if (String(deal[idKey] || '') === ev.orderId) {
                    deal[idKey] = '';
                    if (ev.reason === 'TP') { deal.tpClientId = ''; deal.tpRecordedQty = 0; deal.tpRecordedCommission = 0; }
                    else { deal.slClientId = ''; deal.slRecordedQty = 0; deal.slRecordedCommission = 0; }
                    await saveDeal(deal);
                    await addLog(bot, 'warn', `${ev.reason === 'TP' ? 'Take-profit' : 'Stop-loss'} order was no longer resting (${ev.status}); re-placing it at the current average.`);
                }
            }
        }

        // ── Phase 4: re-arm one TP/SL pair sized to the exact remaining quantity ──
        if (rearmExits && remaining > QTY_EPS) {
            if (deal.tpOrderId) { await cancelQuiet(broker, bot.symbol, deal.tpOrderId); deal.tpOrderId = ''; deal.tpClientId = ''; }
            deal.tpRecordedQty = 0; deal.tpRecordedCommission = 0;
            if (deal.slOrderId) { await cancelQuiet(broker, bot.symbol, deal.slOrderId); deal.slOrderId = ''; deal.slClientId = ''; }
            deal.slRecordedQty = 0; deal.slRecordedCommission = 0;
            await saveDeal(deal);
            try {
                if (await placeTpOrder(bot, deal, broker, filters)) await addLog(bot, 'info', `Take-profit armed at ${deal.tpOrderPrice} for ${roundQty(remaining, filters)} ${bot.symbol}.`);
            } catch (e) {
                patch.lastError = `Take-profit could not be placed: ${String(e.message || e).slice(0, 300)}`;
                await logOnce('error', `Engine error: ${patch.lastError}`);
            }
            try { await placeSlOrder(bot, deal, broker, filters); } catch (e) {
                patch.lastError = `Stop-loss could not be placed: ${String(e.message || e).slice(0, 300)}`;
                await logOnce('error', `Engine error: ${patch.lastError}`);
            }
            await saveDeal(deal);
        }

        // ── Phase 5: self-heal missing protection / next safety for the remainder ──
        if (deal.status === 'active' && remaining > QTY_EPS) {
            let healed = false;
            if (!deal.tpOrderId) {
                try {
                    if (await placeTpOrder(bot, deal, broker, filters)) {
                        healed = true;
                        await addLog(bot, 'info', `Take-profit armed at ${deal.tpOrderPrice} for ${roundQty(remaining, filters)} ${bot.symbol}.`);
                    }
                } catch (e) {
                    patch.lastError = `Take-profit could not be placed: ${String(e.message || e).slice(0, 300)}`;
                    await logOnce('error', `Engine error: ${patch.lastError}`);
                }
            }
            if (!deal.slOrderId && Number(bot.stopLossPct) > 0) {
                const slId = await placeSlOrder(bot, deal, broker, filters, { quiet: true });
                if (slId) {
                    healed = true;
                    await addLog(bot, 'info', `Stop-loss armed at ${deal.slOrderPrice} for ${roundQty(remaining, filters)} ${bot.symbol}.`);
                } else {
                    const message = `Stop-loss could not be placed at ${deal.stopLossPrice}; the deal is protected by take-profit only until it can be armed.`;
                    await logOnce('warn', message);
                    if (!patch.lastError) patch.lastError = message;
                }
            }
            const maxSafety = Math.max(0, Math.round(num(bot.maxSafetyOrders, 0)));
            // DCA-12: the next candidate level is the first level above both the filled
            // and the already-skipped levels. A level skipped for being below the exchange
            // minimum does not block the remaining ladder — later levels (bigger size /
            // lower trigger price) are tried in the same pass.
            let nextLevel = Math.max(Number(deal.safetyOrdersFilled) || 0, Number(deal.safetySkippedLevel) || 0) + 1;
            if (running && protectionMissing(bot, deal)) {
                const message = 'UNPROTECTED deal: take-profit/stop-loss protection is missing, so new safety entries are blocked until it is armed or the deal is closed.';
                await logOnce('error', message);
                if (!patch.lastError) patch.lastError = message;
            } else if (running && !deal.pendingSafety && nextLevel <= maxSafety) {
                let attempts = 0;
                while (nextLevel <= maxSafety && attempts < maxSafety) {
                    attempts += 1;
                    let placed = null;
                    try {
                        placed = await placeSafetyOrder(bot, deal, broker, filters, nextLevel, nowMs);
                    } catch (e) {
                        patch.lastError = `Safety order ${nextLevel} could not be placed: ${String(e.message || e).slice(0, 300)}`;
                        await logOnce('error', `Engine error: ${patch.lastError}`);
                        break;
                    }
                    if (placed && placed.orderId) { healed = true; break; }
                    if (placed && placed.skipped) {
                        healed = true; // skipped level persisted on the deal
                        nextLevel += 1; // try the next rung of the ladder
                        continue;
                    }
                    break; // no target / nothing more to arm
                }
            } else if (safetyChanged && !deal.pendingSafety && (Number(deal.safetyOrdersFilled) || 0) >= maxSafety && (Number(bot.maxSafetyOrders) || 0) > 0) {
                await logOnce('info', `All ${bot.maxSafetyOrders} safety orders filled — waiting for take-profit or stop-loss.`);
            }
            if (healed) await saveDeal(deal);
        }

        await saveBot(bot, patch);
        return { ok: true };
    } catch (error) {
        return failed(bot, patch, prevError, error);
    }
}
async function failed(bot, patch, prevError, error) {
    patch.lastError = String(error?.message || error || 'Unknown engine error').slice(0, 500);
    await saveBot(bot, patch).catch(() => {});
    if (prevError !== patch.lastError) await addLog(bot, 'error', `Engine error: ${patch.lastError}`);
    return { ok: false, error: patch.lastError };
}
function pollBot(bot, nowMs = Date.now()) { return withDcaLock(bot?._id, () => pollBotUnlocked(bot, nowMs)); }

function exitPriceFallback(deal) {
    return deal.direction === 'short' ? deal.stopLossPrice : deal.stopLossPrice || deal.averageEntryPrice;
}

// ── user actions ─────────────────────────────────────────────────────────────
function startBot(userId, botId) { return withDcaLock(botId, () => startBotUnlocked(userId, botId)); }
async function startBotUnlocked(userId, botId) {
    const bot = await DcaBot.findOne({ _id: botId, userId }).lean();
    if (!bot) throw new Error('DCA bot not found.');
    if (bot.status === 'running' || bot.status === 'paused') throw new Error('This DCA bot is already active. Stop it before starting a new run.');
    // DCA-11: re-validate the stored entry trigger at start/deploy too, so a bot saved
    // before validation existed (e.g. a TradingView-signal block that could never fire)
    // is rejected with a clear message instead of running forever without triggering.
    if (bot.entryTrigger === 'indicator') {
        try {
            triggerCfg.normalizeEntryTriggerConfig({ entryTrigger: bot.entryTrigger, entryTimeframe: bot.entryTimeframe, entryConditions: bot.entryConditions });
        } catch (e) {
            throw new Error(`Entry trigger cannot be used at start: ${e.message}`);
        }
        // DCA-11: ensure pinned custom indicator definitions exist for this bot. Older
        // bots saved before snapshotting get the current definitions frozen at start.
        const neededIds = triggerCfg.customIndicatorIdsFromConditions(bot.entryConditions);
        if (neededIds.length) {
            const snapshot = Array.isArray(bot.entryIndicatorSnapshot) ? [...bot.entryIndicatorSnapshot] : [];
            const have = new Set(snapshot.map((d) => String(d && d._id).toLowerCase()));
            const missing = neededIds.filter((id) => !have.has(String(id).toLowerCase()));
            if (missing.length) {
                const defs = await CustomIndicator.find({ _id: { $in: missing }, userId }).lean().catch(() => []);
                const found = new Map((defs || []).map((d) => [String(d._id).toLowerCase(), d]));
                const absent = missing.filter((id) => !found.has(String(id).toLowerCase()));
                if (absent.length) throw new Error('Entry trigger cannot be used at start: a selected custom indicator no longer exists. Edit the bot and pick an existing indicator.');
                snapshot.push(...missing.map((id) => found.get(String(id).toLowerCase())));
                const frozen = JSON.parse(JSON.stringify(snapshot));
                await DcaBot.updateOne({ _id: bot._id }, { $set: { entryIndicatorSnapshot: frozen } }).catch(() => {});
                bot.entryIndicatorSnapshot = frozen;
            }
        }
    }
    await assertNoConflict(userId, bot.symbol, bot.venue, bot.exchangeAccount, bot._id);
    const broker = await resolveBroker(bot);
    const filters = await broker.getFilters(bot.symbol);
    const price = await broker.getPrice(bot.symbol);
    if (!(price > 0)) throw new Error(`No market price for ${bot.symbol}.`);
    const unit = bot.venue === 'oanda' ? 'USD' : 'USDT';
    // validate base order against exchange minimums before starting
    const qty = roundQty(num(bot.baseOrderSize, 0) / price, filters);
    if (!(qty > 0) || qty < num(filters.minQty, 0) || (num(filters.minNotional, 0) > 0 && qty * price < num(filters.minNotional, 0))) {
        throw new Error(`Base order ${bot.baseOrderSize} ${unit} is below the exchange minimum for ${bot.symbol} at ${price}.`);
    }
    // Paper (Scanr Demo) preflight: the WHOLE ladder (base + every safety order) must fit
    // the virtual balance, otherwise the bot would open a base deal it can never average.
    if (broker.paper) {
        try {
            const lev = bot.venue === 'oanda' ? 1 : Math.max(1, num(bot.leverage, 1));
            const plan = computeSafetyPlan(bot, price);
            const totalNeeded = (num(bot.baseOrderSize, 0) + plan.reduce((s, x) => s + num(x.size, 0), 0)) / lev;
            const avail = Number(typeof broker.getAvailableBalance === 'function' ? await broker.getAvailableBalance() : await broker.getBalance()) || 0;
            if (totalNeeded > avail + 0.01) {
                throw new Error(`Not enough virtual balance on Scanr Demo: the full ladder needs ${totalNeeded.toFixed(2)} ${unit} margin${lev > 1 ? ` at ${lev}×` : ''}, but ${Math.max(0, avail).toFixed(2)} ${unit} is available. Reduce the base/safety sizes, safety orders or leverage, or reset your demo balance.`);
            }
        } catch (e) {
            if (/Not enough virtual balance/.test(String(e.message || ''))) throw e;
            // If the paper balance cannot be read, let the broker's own order checks decide.
        }
    }
    const now = new Date();
    // DCA-10/11: a fresh run starts with a clean edge detector and no signal queued by a previous run.
    const patch = { status: 'running', startedAt: bot.startedAt || now, stoppedAt: null, lastError: '', nextDealAt: null, triggerState: null, pendingSignal: null };
    await DcaBot.updateOne({ _id: bot._id }, { $set: patch });
    Object.assign(bot, patch);
    await addLog(bot, 'info', `DCA bot started on ${bot.symbol} (${bot.direction}) — base ${bot.baseOrderSize} ${unit}, ${bot.maxSafetyOrders} safety orders, TP ${bot.takeProfitPct}%${Number(bot.stopLossPct) > 0 ? `, SL ${bot.stopLossPct}%` : ''}.`);
    // Open the first deal straight away (freshStart ignores a cooldown left over
    // from an earlier run; pause → resume does not pass freshStart).
    const result = await pollBotUnlocked(bot, Date.now(), { freshStart: true });
    const activeDeal = await DcaDeal.findOne({ dcaBotId: String(bot._id), status: 'active' }).lean();
    if (result && result.ok === false) {
        if (activeDeal) {
            // The base order filled before the engine hit an error: keep the bot and
            // its deal (protection is retried on the next poll) instead of orphaning it.
            return { ok: true, bot: await DcaBot.findById(bot._id).lean(), activeDeal, warning: result.error };
        }
        await DcaBot.updateOne({ _id: bot._id }, { $set: { status: 'stopped', stoppedAt: new Date(), lastError: result.error || '' } });
        throw new Error(result.error || 'Could not start the DCA bot.');
    }
    return { ok: true, bot: await DcaBot.findById(bot._id).lean(), activeDeal };
}

function pauseBot(userId, botId) { return withDcaLock(botId, () => pauseBotUnlocked(userId, botId)); }
async function pauseBotUnlocked(userId, botId) {
    const bot = await DcaBot.findOne({ _id: botId, userId }).lean();
    if (!bot) throw new Error('DCA bot not found.');
    if (bot.status === 'stopped') throw new Error('Bot is stopped.');
    if (bot.status === 'paused') return { ok: true, bot };
    const deal = await DcaDeal.findOne({ dcaBotId: String(bot._id), status: 'active' });
    if (deal?.pendingSafety?.orderId) {
        try { const broker = await resolveBroker(bot); await cancelQuiet(broker, bot.symbol, deal.pendingSafety.orderId); } catch (_) {}
    }
    // The resting safety order was cancelled above (or never placed): clear it so a
    // later resume / self-heal re-arms the ladder from safetyOrdersFilled + 1.
    if (deal?.pendingSafety) { deal.pendingSafety = null; await saveDeal(deal); }
    await DcaBot.updateOne({ _id: bot._id }, { $set: { status: 'paused', triggerState: null } });
    await addLog(bot, 'info', 'DCA bot paused — pending safety order cancelled; take-profit / stop-loss stay resting.');
    return { ok: true, bot: await DcaBot.findById(bot._id).lean() };
}

function resumeBot(userId, botId) { return withDcaLock(botId, () => resumeBotUnlocked(userId, botId)); }
async function resumeBotUnlocked(userId, botId) {
    const bot = await DcaBot.findOne({ _id: botId, userId }).lean();
    if (!bot) throw new Error('DCA bot not found.');
    if (bot.status !== 'paused') throw new Error('Bot is not paused.');
    await DcaBot.updateOne({ _id: bot._id }, { $set: { status: 'running', lastError: '', triggerState: null } });
    bot.status = 'running';
    const deal = await DcaDeal.findOne({ dcaBotId: String(bot._id), status: 'active' });
    if (deal && protectionMissing(bot, deal)) {
        await addLog(bot, 'error', 'UNPROTECTED deal: safety orders stay blocked on resume until take-profit/stop-loss protection is armed or the deal is closed.');
    } else if (deal && !deal.pendingSafety && !(deal.safetySkippedLevel > 0) && deal.safetyOrdersFilled < (Number(bot.maxSafetyOrders) || 0)) {
        try {
            const broker = await resolveBroker(bot); const filters = await broker.getFilters(bot.symbol);
            await placeSafetyOrder(bot, deal, broker, filters, deal.safetyOrdersFilled + 1);
            await saveDeal(deal);
        } catch (e) { await addLog(bot, 'error', `Could not re-arm safety order on resume: ${e.message}`); }
    }
    await addLog(bot, 'info', 'DCA bot resumed.');
    return { ok: true, bot: await DcaBot.findById(bot._id).lean() };
}

function stopBot(userId, botId) { return withDcaLock(botId, () => stopBotUnlocked(userId, botId)); }
async function stopBotUnlocked(userId, botId) {
    const bot = await DcaBot.findOne({ _id: botId, userId }).lean();
    if (!bot) throw new Error('DCA bot not found.');
    const deal = await DcaDeal.findOne({ dcaBotId: String(bot._id), status: 'active' });
    if (deal?.pendingSafety?.orderId) {
        try { const broker = await resolveBroker(bot); await cancelQuiet(broker, bot.symbol, deal.pendingSafety.orderId); } catch (_) {}
    }
    if (deal?.pendingSafety) { deal.pendingSafety = null; await saveDeal(deal); }
    await DcaBot.updateOne({ _id: bot._id }, { $set: { status: 'stopped', stoppedAt: new Date() } });
    await addLog(bot, 'info', 'DCA bot stopped — pending safety order cancelled. Any open deal keeps its take-profit / stop-loss resting and monitored; use Close deal now to flatten it.');
    return { ok: true, bot: await DcaBot.findById(bot._id).lean() };
}

async function closeDealNowUnlocked(userId, botId) {
    const bot = await DcaBot.findOne({ _id: botId, userId }).lean();
    if (!bot) throw new Error('DCA bot not found.');
    const deal = await DcaDeal.findOne({ dcaBotId: String(bot._id), status: 'active' });
    if (!deal) throw new Error('No active deal to close.');
    const broker = await resolveBroker(bot);
    let remaining = remainingQty(deal);
    if (!(remaining > QTY_EPS)) {
        await finalizeDeal(bot, deal, broker, { reason: 'manual', exitPrice: deal.exitPrice, nowMs: Date.now() });
        return { ok: true, deal: await DcaDeal.findById(deal._id).lean() };
    }
    let pos;
    try { pos = await broker.getPosition(bot.symbol); } catch (e) {
        throw new Error(`Could not read the open position: ${e.message}. The deal is still open and its protection was not touched.`);
    }
    // BOT-51: on a hedge account the net size can be 0 while this deal's leg
    // is open — size the close from the leg matching the bot's direction.
    const ownLegQty = Array.isArray(pos?.legs) && pos.legs.length
        ? pos.legs.filter((l) => (bot.direction === 'short' ? num(l.size, 0) < 0 : num(l.size, 0) > 0))
            .reduce((a, l) => a + Math.abs(num(l.size, 0)), 0)
        : Math.abs(num(pos?.size, 0));
    if (pos && ownLegQty > 0) {
        // Close FIRST, while the deal's TP/SL/safety orders are still resting. If
        // the exchange rejects the market close, protection stays in place [DCA-17].
        const posQty = ownLegQty;
        const exitQty = Math.min(posQty, remaining);
        let res;
        try {
            res = await broker.placeMarket({ symbol: bot.symbol, side: exitSide(bot.direction), quantity: exitQty, reduceOnly: true });
        } catch (e) {
            await addLog(bot, 'error', `Market close failed (${e.message}); the deal stays open with its protection intact.`);
            throw new Error(`Could not close the deal at market: ${e.message}`);
        }
        if (!(res && (res.status === 'FILLED' || num(res.executedQty, 0) > 0))) {
            await addLog(bot, 'error', 'Market close order was not filled; the deal stays open with its protection intact.');
            throw new Error('The market close order was not filled — the deal is still open.');
        }
        const exitPrice = num(res.avgPrice, 0) || num(res.price, 0) || await broker.getPrice(bot.symbol);
        const filledQty = Math.min(num(res.executedQty, 0) || exitQty, remaining);
        const r = recordExitFill(deal, { reason: 'manual', exitPrice, exitQty: filledQty, commission: num(res.commission, 0), orderId: res.orderId || '', nowMs: Date.now() });
        remaining = r.remaining;
        if (remaining <= QTY_EPS) {
            await finalizeDeal(bot, deal, broker, { reason: 'manual', exitPrice, nowMs: Date.now() });
            return { ok: true, deal: await DcaDeal.findById(deal._id).lean() };
        }
        // Partial manual close: the deal stays active for the remainder. Persist
        // the exit, then re-size TP/SL to protect exactly what is still open.
        await saveDeal(deal);
        const filters = await broker.getFilters(bot.symbol);
        if (deal.tpOrderId) { await cancelQuiet(broker, bot.symbol, deal.tpOrderId); deal.tpOrderId = ''; deal.tpClientId = ''; }
        deal.tpRecordedQty = 0; deal.tpRecordedCommission = 0;
        if (deal.slOrderId) { await cancelQuiet(broker, bot.symbol, deal.slOrderId); deal.slOrderId = ''; deal.slClientId = ''; }
        deal.slRecordedQty = 0; deal.slRecordedCommission = 0;
        await saveDeal(deal);
        try { await placeTpOrder(bot, deal, broker, filters); } catch (e) { await addLog(bot, 'warn', `Take-profit could not be re-placed after partial close (${e.message}); retrying on the next poll.`); }
        try { await placeSlOrder(bot, deal, broker, filters); } catch (e) { await addLog(bot, 'warn', `Stop-loss could not be re-placed after partial close (${e.message}); retrying on the next poll.`); }
        await saveDeal(deal);
        await addLog(bot, 'trade', `Manual close filled ${round8(r.qty)} ${bot.symbol} @ ${exitPrice}; ${round8(remaining)} still open and re-protected at avg ${deal.averageEntryPrice}.`);
        return { ok: true, partial: true, deal: await DcaDeal.findById(deal._id).lean(), warning: `Only ${round8(r.qty)} ${bot.symbol} could be closed; ${round8(remaining)} is still open and protected.` };
    }
    // Nothing is open on the exchange for this deal (closed or liquidated elsewhere).
    // Cancel any orders that belonged to the deal before marking it cancelled.
    if (deal.pendingSafety?.orderId) await cancelQuiet(broker, bot.symbol, deal.pendingSafety.orderId);
    deal.pendingSafety = null;
    if (deal.tpOrderId) await cancelQuiet(broker, bot.symbol, deal.tpOrderId);
    if (deal.slOrderId) await cancelQuiet(broker, bot.symbol, deal.slOrderId);
    deal.tpOrderId = ''; deal.slOrderId = '';
    deal.status = 'cancelled'; deal.closeReason = 'manual'; deal.closedAt = new Date();
    await saveDeal(deal);
    await addLog(bot, 'trade', 'Active deal cancelled manually — no open position was found on the exchange.');
    return { ok: true, deal: await DcaDeal.findById(deal._id).lean() };
}
function closeDealNow(userId, botId) { return withDcaLock(botId, () => closeDealNowUnlocked(userId, botId)); }

function deleteBot(userId, botId) { return withDcaLock(botId, () => deleteBotUnlocked(userId, botId)); }
async function deleteBotUnlocked(userId, botId) {
    const bot = await DcaBot.findOne({ _id: botId, userId }).lean();
    if (!bot) throw new Error('DCA bot not found.');
    if (bot.status !== 'stopped') throw new Error('Stop the bot before deleting it.');
    const active = await DcaDeal.exists({ dcaBotId: String(bot._id), status: 'active' });
    if (active) throw new Error('Close the active deal before deleting this bot.');
    await DcaBot.deleteOne({ _id: bot._id, userId });
    // Deal history is kept so the journal can still mirror recent closures.
    return { ok: true };
}

// Admin user deletion [BOT-06]: stop every DCA bot of the user and cancel all resting
// deal orders (safety / TP / SL) before the account records are purged. Any order that
// cannot be cancelled is reported in failedOrders so the caller can abort deletion.
async function cancelAllForUser(userId) {
    const bots = await DcaBot.find({ userId: String(userId) }).lean();
    const report = { stopped: 0, cancelledOrders: 0, failedOrders: [], activeDealsLeftOpen: [] };
    for (const bot of bots) {
        await withDcaLock(bot._id, async () => {
            const deals = await DcaDeal.find({ dcaBotId: String(bot._id), status: { $in: ['active', 'opening'] } });
            let broker = null;
            if (deals.length) {
                try { broker = await resolveBroker(bot); } catch (e) {
                    report.failedOrders.push({ botId: String(bot._id), error: `Could not connect to the exchange to cancel orders: ${e.message}` });
                }
            }
            for (const deal of deals) {
                const cancel = async (orderId) => {
                    if (!orderId || !broker) return;
                    try { await broker.cancelOrder(bot.symbol, orderId); report.cancelledOrders += 1; }
                    catch (e) { report.failedOrders.push({ botId: String(bot._id), dealId: String(deal._id), orderId: String(orderId), error: e.message }); }
                };
                await cancel(deal.pendingSafety?.orderId);
                await cancel(deal.tpOrderId);
                await cancel(deal.slOrderId);
                if (deal.status === 'active' && num(remainingQty(deal), 0) > QTY_EPS) {
                    report.activeDealsLeftOpen.push({ botId: String(bot._id), dealId: String(deal._id), symbol: bot.symbol, remainingQty: remainingQty(deal) });
                }
                deal.status = 'cancelled'; deal.closeReason = 'user_deleted'; deal.closedAt = new Date();
                deal.pendingSafety = null; deal.tpOrderId = ''; deal.slOrderId = '';
                await saveDeal(deal);
            }
            await DcaBot.updateOne({ _id: bot._id }, { $set: { status: 'stopped', stoppedAt: new Date() } });
            report.stopped += 1;
        });
    }
    return report;
}

// ── polling loop ─────────────────────────────────────────────────────────────
async function pollAll(opts = {}) {
    if (polling) return;
    polling = true;
    try {
        // userId is a test seam: production calls pollAll() with no scope (every user).
        const scope = opts && opts.userId ? { userId: String(opts.userId) } : {};
        const bots = await DcaBot.find({ ...scope, status: { $in: ['running', 'paused'] } }).lean();
        // A stopped bot can still hold an active deal whose take-profit / stop-loss are
        // resting on the exchange. Keep reconciling those deals so their fills are
        // recorded (and journalled) instead of leaving the deal active forever.
        const watched = new Set(bots.map((b) => String(b._id)));
        const withDeals = await DcaDeal.distinct('dcaBotId', { ...scope, status: 'active' });
        const stoppedIds = withDeals.filter((id) => id && !watched.has(String(id)));
        if (stoppedIds.length) {
            const extra = await DcaBot.find({ _id: { $in: stoppedIds }, status: 'stopped' }).lean();
            for (const b of extra) { bots.push(b); watched.add(String(b._id)); }
        }
        // DCA-22: poll every due bot CONCURRENTLY and bound each poll with a timeout,
        // so one slow bot/exchange call cannot stall the other DCA bots. The in-flight
        // slot (activeBots) is held until the real poll settles — even after a timeout
        // — so a slow poll is never doubled; it just stops blocking the others.
        const timeoutMs = dcaPollTimeoutMs();
        await Promise.allSettled(bots.map(async (bot) => {
            const id = String(bot._id);
            if (activeBots.has(id)) return;
            activeBots.add(id);
            let settled = false;
            const pollPromise = Promise.resolve()
                .then(() => pollBot(bot, Date.now()))
                .catch((e) => { console.warn(`[dcaBot] ${id}: ${e?.message || e}`); return { ok: false, error: e?.message }; })
                .finally(() => { settled = true; activeBots.delete(id); });
            try {
                await withPollTimeout(pollPromise, timeoutMs, `DCA poll ${id}`);
            } catch (e) {
                if (!settled && /timed out after/.test(String(e?.message || ''))) {
                    console.warn(`[dcaBot] ${id}: ${e.message} — other bots keep running`);
                    try { await addLog(bot, 'warn', `Poll for ${bot.symbol} is taking longer than ${Math.round(timeoutMs / 1000)}s — other bots keep running; this bot is skipped until its poll finishes.`); } catch (_) {}
                }
            }
        }));
    } catch (_) { /* DB hiccup; retry next tick */ } finally { polling = false; }
}

function startEngine(intervalMs = POLL_MS) {
    if (timer) return timer;
    timer = setInterval(() => { pollAll().catch(() => {}); }, intervalMs);
    if (typeof timer.unref === 'function') timer.unref();
    setTimeout(() => { pollAll().catch(() => {}); }, 1500).unref?.();
    return timer;
}
function stopEngine() { if (timer) clearInterval(timer); timer = null; }

async function resumeActiveBots() {
    // Poll immediately once so resting deals are reconciled right after a restart.
    await pollAll();
    startEngine();
}

module.exports = {
    setIO, setBrokerFactory, setTriggerCandlesFetcher, setTriggerEvaluator, evaluateEntryTrigger,
    startEngine, stopEngine, resumeActiveBots,
    startBot, pauseBot, resumeBot, stopBot, closeDealNow, deleteBot, pollBot, pollAll, openDeal, addLog, assertNoConflict,
    withBotLock: withDcaLock, cancelAllForUser,
    takeProfitPrice, stopLossPrice, weightedAverage, recalcDeal,
    __test: {
        computeSafetyPlan, previewDca, averageEntry: weightedAverage, takeProfitPrice, stopLossPrice, recalcDeal,
        closeDealInternal, placeSafetyOrder, placeTpOrder, placeSlOrder, protectionMissing, roundPrice, roundQty, pollBot, pollBotUnlocked, readOrder, isMissingOrderError, pollAll,
        activeBots, dcaPollTimeoutMs,
    },
};
