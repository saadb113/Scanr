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

const { DcaBot, DcaDeal, BotLog } = require('./models');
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

async function placeSafetyOrder(bot, deal, broker, filters, level, nowMs = Date.now()) {
    if (level < 1 || level > (Number(bot.maxSafetyOrders) || 0)) { deal.pendingSafety = null; return null; }
    const plan = computeSafetyPlan(bot, deal.baseOrderPrice);
    const target = plan.find((x) => x.level === level);
    if (!target || !(target.triggerPrice > 0)) { deal.pendingSafety = null; return null; }
    const price = roundPrice(target.triggerPrice, filters);
    const qty = roundQty(target.size / price, filters);
    const minQty = num(filters.minQty, 0);
    const minNotional = num(filters.minNotional, 0);
    if (!(qty > 0) || qty < minQty || (minNotional > 0 && qty * price < minNotional)) {
        deal.pendingSafety = null;
        // Remember the level so the self-heal pass does not retry (and log) it every poll.
        deal.safetySkippedLevel = level;
        await addLog(bot, 'warn', `Safety order ${level} skipped: size ${target.size} USDT is below the exchange minimum (${minNotional} USDT / qty ${minQty}).`);
        return null;
    }
    const res = await broker.placeLimit({ symbol: bot.symbol, side: entrySide(bot.direction), price, quantity: qty, reduceOnly: false, quoteSize: target.size });
    deal.pendingSafety = {
        orderId: String(res.orderId), price: Number(res.price) || price, qty: Number(res.origQty) || qty, level,
    };
    await addLog(bot, 'info', `Safety order ${level}/${bot.maxSafetyOrders} resting: ${entrySide(bot.direction).toUpperCase()} ${(Number(res.origQty) || qty)} ${bot.symbol} @ ${Number(res.price) || price}.`);
    return deal.pendingSafety;
}

async function placeTpOrder(bot, deal, broker, filters) {
    if (deal.tpOrderId) { await cancelQuiet(broker, bot.symbol, deal.tpOrderId); deal.tpOrderId = ''; }
    const price = roundPrice(deal.takeProfitPrice, filters);
    const qty = roundQty(deal.totalQty, filters);
    if (!(price > 0) || !(qty > 0)) return null;
    const res = await broker.placeLimit({ symbol: bot.symbol, side: exitSide(bot.direction), price, quantity: qty, reduceOnly: true });
    deal.tpOrderId = String(res.orderId);
    deal.tpOrderPrice = Number(res.price) || price;
    deal.takeProfitPrice = deal.tpOrderPrice;
    return deal.tpOrderId;
}

async function placeSlOrder(bot, deal, broker, filters, { quiet = false } = {}) {
    if (!(Number(bot.stopLossPct) > 0)) return null;
    if (deal.slOrderId) { await cancelQuiet(broker, bot.symbol, deal.slOrderId); deal.slOrderId = ''; }
    const price = roundPrice(deal.stopLossPrice, filters);
    const qty = roundQty(deal.totalQty, filters);
    if (!(price > 0) || !(qty > 0)) return null;
    try {
        const res = await broker.placeStopMarket({ symbol: bot.symbol, side: exitSide(bot.direction), stopPrice: price, quantity: qty });
        if (res && res.orderId) { deal.slOrderId = String(res.orderId); deal.slOrderPrice = Number(res.stopPrice) || price; }
        return deal.slOrderId || null;
    } catch (error) {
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
    if (bot.venue === 'binance') { try { await broker.setLeverage(bot.symbol, num(bot.leverage, 1)); } catch (_) {} }
    const entry = await broker.placeMarket({ symbol: bot.symbol, side: entrySide(bot.direction), quantity: qty, reduceOnly: false, quoteSize: num(bot.baseOrderSize, 0) });
    if (!(entry && (entry.status === 'FILLED' || num(entry.executedQty, 0) > 0))) throw new Error('Base market order was not filled.');
    const fillPrice = num(entry.avgPrice, 0) || num(entry.price, 0) || price;
    const fillQty = num(entry.executedQty, 0) || qty;
    const deal = await DcaDeal.create({
        dcaBotId: String(bot._id), userId: bot.userId, symbol: bot.symbol, direction: bot.direction,
        status: 'active', safetyOrdersFilled: 0, safetyOrders: [], pendingSafety: null, safetySkippedLevel: 0,
        baseOrderId: String(entry.orderId || ''), baseOrderPrice: fillPrice, baseOrderQty: fillQty,
        averageEntryPrice: fillPrice, totalQty: fillQty, tpOrderId: '', slOrderId: '',
        fees: num(entry.commission, 0), openedAt: new Date(nowMs), baseFilledAt: new Date(nowMs),
    });
    recalcDeal(deal, bot);
    // Persist the filled base deal before placing protection: once the market order
    // filled, the deal must exist even if a follow-up order call fails. Any missing
    // TP / SL / safety order is retried by the self-heal pass on the next poll.
    await saveDeal(deal);
    try { await placeTpOrder(bot, deal, broker, filters); } catch (e) {
        await addLog(bot, 'warn', `Take-profit could not be placed yet (${e.message}); retrying on the next poll.`);
    }
    try { await placeSlOrder(bot, deal, broker, filters); } catch (e) {
        await addLog(bot, 'warn', `Stop-loss could not be placed yet (${e.message}); retrying on the next poll.`);
    }
    if ((Number(bot.maxSafetyOrders) || 0) > 0) {
        try { await placeSafetyOrder(bot, deal, broker, filters, 1, nowMs); } catch (e) {
            await addLog(bot, 'warn', `Safety order 1 could not be placed yet (${e.message}); retrying on the next poll.`);
        }
    }
    await saveDeal(deal);
    await addLog(bot, 'trade', `Deal opened: ${bot.direction.toUpperCase()} ${fillQty} ${bot.symbol} @ ${fillPrice}. TP ${deal.takeProfitPrice} · avg entry ${deal.averageEntryPrice}.`);
    return deal;
}

async function closeDealInternal(bot, deal, broker, { reason, exitPrice, exitQty, commission = 0, nowMs = Date.now() }) {
    // cancel any resting orders still attached to this deal
    if (deal.pendingSafety?.orderId) await cancelQuiet(broker, bot.symbol, deal.pendingSafety.orderId);
    deal.pendingSafety = null;
    if (deal.tpOrderId && reason !== 'TP') await cancelQuiet(broker, bot.symbol, deal.tpOrderId);
    if (deal.slOrderId && reason !== 'SL') await cancelQuiet(broker, bot.symbol, deal.slOrderId);
    const qty = num(exitQty, 0) || deal.totalQty;
    const gross = deal.direction === 'short'
        ? (deal.averageEntryPrice - exitPrice) * qty
        : (exitPrice - deal.averageEntryPrice) * qty;
    const fees = num(deal.fees, 0) + num(commission, 0);
    const pnl = Number((gross - fees).toFixed(8));
    deal.status = 'completed';
    deal.exitPrice = exitPrice;
    deal.realizedPnl = pnl;
    deal.fees = fees;
    deal.closeReason = reason;
    deal.closedAt = new Date(nowMs);
    deal.tpOrderId = ''; deal.slOrderId = '';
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
    await addLog(bot, 'trade', `Deal closed (${reason}): ${deal.direction.toUpperCase()} ${qty} ${bot.symbol} @ ${exitPrice} vs avg ${deal.averageEntryPrice} → P&L ${pnl} (fees ${fees}).${bot.status === 'running' ? ` Next deal after ${num(bot.cooldownAfterCloseMinutes, 0)} min cooldown.` : ''}`);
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
        const result = triggerEvaluatorOverride
            ? await triggerEvaluatorOverride(bot, { timeframe, conditions, nowMs, candleOpenTs })
            : await strategyBot.evaluateIndicatorConditions({
                userId: bot.userId,
                symbol: bot.symbol,
                timeframe,
                conditions,
                market: { exchange: bot.venue === 'oanda' ? 'oanda' : 'binance', venue: bot.venue || 'binance' },
                candlesFetcherOverride: triggerCandlesFetcherOverride,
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
        let deal = await DcaDeal.findOne({ dcaBotId: String(bot._id), status: 'active' }).sort({ openedAt: -1 });
        if (!deal) {
            if (!running) { await saveBot(bot, patch); return { ok: true, idle: true }; }
            const cooldownMs = Math.max(0, num(bot.cooldownAfterCloseMinutes, 0)) * 60000;
            const lastClosed = await DcaDeal.findOne({ dcaBotId: String(bot._id), status: 'completed' }).sort({ closedAt: -1 }).lean();
            let earliest = lastClosed?.closedAt ? new Date(lastClosed.closedAt).getTime() + cooldownMs : 0;
            // A fresh start (startBot) begins a new run: a cooldown left over from an
            // earlier run does not delay its first deal. Pause → resume and ordinary
            // polls keep the cooldown of the deal that just closed.
            if (opts && opts.freshStart) earliest = 0;
            if (nowMs < earliest) { patch.nextDealAt = new Date(earliest); await saveBot(bot, patch); return { ok: true, cooldown: true, nextDealAt: patch.nextDealAt }; }
            if (bot.entryTrigger === 'indicator' && !(entryGate && entryGate.transition)) {
                patch.nextDealAt = null;
                await saveBot(bot, patch);
                return {
                    ok: true, waiting: true, detail: entryGate?.detail || '',
                    lastResult: entryGate?.current ?? null, error: entryGate?.error || undefined,
                };
            }
            patch.nextDealAt = null;
            await saveBot(bot, patch);
            const created = await openDeal(bot, broker, nowMs);
            if (entryGate?.transition) await addLog(bot, 'info', `Deal opened on entry trigger (${entryGate.detail || 'condition became true'}).`);
            return { ok: true, opened: String(created._id) };
        }
        const filters = await broker.getFilters(bot.symbol);

        // 1) pending safety order fill?
        if (deal.pendingSafety && deal.pendingSafety.orderId) {
            const { order: o, missing } = await readOrder(broker, bot.symbol, deal.pendingSafety.orderId);
            if (missing) {
                const lvl = deal.pendingSafety.level;
                deal.pendingSafety = null;
                await saveDeal(deal);
                if (running) {
                    await addLog(bot, 'warn', `Safety order ${lvl} was no longer resting on the exchange; re-arming it.`);
                    await placeSafetyOrder(bot, deal, broker, filters, lvl, nowMs);
                } else {
                    await addLog(bot, 'warn', `Safety order ${lvl} was no longer resting on the exchange; the bot is not running, so it was not re-armed.`);
                }
                await saveDeal(deal);
            } else {
                const terminal = brokerLib.isTerminalStatus(o.status);
                const filledQty = num(o.executedQty, 0);
                if (o.status === 'FILLED' || (terminal && filledQty > 0)) {
                    const fillPrice = num(o.avgPrice, 0) || num(o.price, 0) || deal.pendingSafety.price;
                    const fillQ = filledQty > 0 ? filledQty : deal.pendingSafety.qty;
                    const lvl = deal.pendingSafety.level;
                    deal.safetyOrders.push({ orderId: String(deal.pendingSafety.orderId), price: fillPrice, qty: fillQ, filledAt: new Date(nowMs), level: lvl, commission: num(o.commission, 0) });
                    deal.fees = num(deal.fees, 0) + num(o.commission, 0);
                    deal.safetyOrdersFilled = deal.safetyOrders.length;
                    deal.pendingSafety = null;
                    recalcDeal(deal, bot);
                    // Persist the fill before touching any resting order: if a cancel or
                    // re-place fails below, the next pass self-heals the missing orders
                    // instead of losing the fill.
                    await saveDeal(deal);
                    await addLog(bot, 'trade', `Safety order ${lvl}/${bot.maxSafetyOrders} filled @ ${fillPrice} (qty ${fillQ}). New average entry ${deal.averageEntryPrice.toFixed(6)} · TP ${deal.takeProfitPrice.toFixed(6)}.`);
                    // Re-arm TP + SL on the new blended average. Each one is independent:
                    // if the take-profit cannot be re-placed, the stop-loss must still be
                    // replaced with the new total quantity (and vice versa); the self-heal
                    // pass finishes whatever failed on the next poll.
                    try { await placeTpOrder(bot, deal, broker, filters); } catch (e) {
                        await addLog(bot, 'warn', `Take-profit could not be re-placed after safety ${lvl} (${e.message}); retrying on the next poll.`);
                    }
                    try { await placeSlOrder(bot, deal, broker, filters); } catch (e) {
                        await addLog(bot, 'warn', `Stop-loss could not be re-placed after safety ${lvl} (${e.message}); retrying on the next poll.`);
                    }
                    if (deal.safetyOrdersFilled < (Number(bot.maxSafetyOrders) || 0)) {
                        if (running) {
                            try { await placeSafetyOrder(bot, deal, broker, filters, deal.safetyOrdersFilled + 1, nowMs); } catch (e) {
                                await addLog(bot, 'warn', `Safety order ${deal.safetyOrdersFilled + 1} could not be placed yet (${e.message}); retrying on the next poll.`);
                            }
                        }
                    } else {
                        await addLog(bot, 'info', `All ${bot.maxSafetyOrders} safety orders filled — waiting for take-profit or stop-loss.`);
                    }
                    await saveDeal(deal);
                } else if (terminal) {
                    const lvl = deal.pendingSafety.level;
                    deal.pendingSafety = null;
                    await saveDeal(deal);
                    await addLog(bot, 'warn', `Safety order ${lvl} ended ${o.status} without filling; re-arming.`);
                    if (running) { await placeSafetyOrder(bot, deal, broker, filters, lvl, nowMs); await saveDeal(deal); }
                }
            }
        }

        // 2) take-profit fill?
        if (deal.status === 'active' && deal.tpOrderId) {
            const { order: o, missing } = await readOrder(broker, bot.symbol, deal.tpOrderId);
            if (missing) {
                deal.tpOrderId = '';
                await saveDeal(deal);
                await addLog(bot, 'warn', 'Take-profit order was no longer resting; re-placing at the current average.');
            } else {
                const terminal = brokerLib.isTerminalStatus(o.status);
                const filledQty = num(o.executedQty, 0);
                if (o.status === 'FILLED' || (terminal && filledQty > 0)) {
                    const exitPrice = num(o.avgPrice, 0) || deal.tpOrderPrice || deal.takeProfitPrice;
                    await closeDealInternal(bot, deal, broker, { reason: 'TP', exitPrice, exitQty: filledQty || deal.totalQty, commission: num(o.commission, 0), nowMs });
                    return { ok: true, closed: 'TP' };
                }
                if (terminal) {
                    deal.tpOrderId = '';
                    await saveDeal(deal);
                    await addLog(bot, 'warn', 'Take-profit order was no longer resting; re-placing at the current average.');
                    try { await placeTpOrder(bot, deal, broker, filters); await saveDeal(deal); } catch (e) { await addLog(bot, 'error', `Could not re-place take-profit: ${e.message}`); }
                }
            }
        }

        // 3) stop-loss fill?
        if (deal.status === 'active' && deal.slOrderId) {
            const { order: o, missing } = await readOrder(broker, bot.symbol, deal.slOrderId);
            if (missing) {
                deal.slOrderId = '';
                await saveDeal(deal);
                await addLog(bot, 'warn', 'Stop-loss order was no longer resting; re-arming it.');
            } else {
                const terminal = brokerLib.isTerminalStatus(o.status);
                const filledQty = num(o.executedQty, 0);
                if (o.status === 'FILLED' || (terminal && filledQty > 0)) {
                    const exitPrice = num(o.avgPrice, 0) || deal.slOrderPrice || deal.stopLossPrice || exitPriceFallback(deal);
                    await closeDealInternal(bot, deal, broker, { reason: 'SL', exitPrice, exitQty: filledQty || deal.totalQty, commission: num(o.commission, 0), nowMs });
                    return { ok: true, closed: 'SL' };
                }
                if (terminal) {
                    deal.slOrderId = '';
                    await saveDeal(deal);
                    if (Number(bot.stopLossPct) > 0) { await placeSlOrder(bot, deal, broker, filters); await saveDeal(deal); }
                }
            }
        }

        // 4) self-heal: an active deal must keep its exits resting, and a running bot
        // must keep its next safety order armed. Recovers from a failed order call, a
        // cancel made by hand on the exchange, or a restart in the middle of placing.
        if (deal.status === 'active') {
            let healed = false;
            if (!deal.tpOrderId) {
                try {
                    if (await placeTpOrder(bot, deal, broker, filters)) {
                        healed = true;
                        await addLog(bot, 'info', `Take-profit armed at ${deal.tpOrderPrice} for ${roundQty(deal.totalQty, filters)} ${bot.symbol}.`);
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
                    await addLog(bot, 'info', `Stop-loss armed at ${deal.slOrderPrice} for ${roundQty(deal.totalQty, filters)} ${bot.symbol}.`);
                } else {
                    const message = `Stop-loss could not be placed at ${deal.slOrderPrice}; the deal is protected by take-profit only until it can be armed.`;
                    await logOnce('warn', message);
                    if (!patch.lastError) patch.lastError = message;
                }
            }
            const maxSafety = Math.max(0, Math.round(num(bot.maxSafetyOrders, 0)));
            if (running && !deal.pendingSafety && !(deal.safetySkippedLevel > 0) && (Number(deal.safetyOrdersFilled) || 0) < maxSafety) {
                const nextLevel = (Number(deal.safetyOrdersFilled) || 0) + 1;
                try {
                    if (await placeSafetyOrder(bot, deal, broker, filters, nextLevel, nowMs)) healed = true;
                } catch (e) {
                    patch.lastError = `Safety order ${nextLevel} could not be placed: ${String(e.message || e).slice(0, 300)}`;
                    await logOnce('error', `Engine error: ${patch.lastError}`);
                }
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
    const patch = { status: 'running', startedAt: bot.startedAt || now, stoppedAt: null, lastError: '', nextDealAt: null, triggerState: null };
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
    if (deal && !deal.pendingSafety && !(deal.safetySkippedLevel > 0) && deal.safetyOrdersFilled < (Number(bot.maxSafetyOrders) || 0)) {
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
    // Pull the resting orders first so nothing refills after the market exit. The
    // deal stays active with no attached orders; the next poll self-heals them if
    // the close below cannot be completed.
    if (deal.pendingSafety?.orderId) await cancelQuiet(broker, bot.symbol, deal.pendingSafety.orderId);
    deal.pendingSafety = null;
    if (deal.tpOrderId) await cancelQuiet(broker, bot.symbol, deal.tpOrderId);
    deal.tpOrderId = '';
    if (deal.slOrderId) await cancelQuiet(broker, bot.symbol, deal.slOrderId);
    deal.slOrderId = '';
    await saveDeal(deal);
    let pos;
    try { pos = await broker.getPosition(bot.symbol); } catch (e) {
        throw new Error(`Could not read the open position: ${e.message}. The deal is still open.`);
    }
    if (pos && Math.abs(num(pos.size, 0)) > 0) {
        const dealQty = num(deal.totalQty, 0) || Math.abs(num(pos.size, 0));
        const exitQty = Math.min(Math.abs(num(pos.size, 0)), dealQty);
        let res;
        try {
            res = await broker.placeMarket({ symbol: bot.symbol, side: exitSide(bot.direction), quantity: exitQty, reduceOnly: true });
        } catch (e) {
            await addLog(bot, 'error', `Market close failed (${e.message}); the deal stays open.`);
            throw new Error(`Could not close the deal at market: ${e.message}`);
        }
        if (!(res && (res.status === 'FILLED' || num(res.executedQty, 0) > 0))) {
            await addLog(bot, 'error', 'Market close order was not filled; the deal stays open.');
            throw new Error('The market close order was not filled — the deal is still open.');
        }
        const exitPrice = num(res.avgPrice, 0) || num(res.price, 0) || await broker.getPrice(bot.symbol);
        const filledQty = num(res.executedQty, 0) || exitQty;
        await closeDealInternal(bot, deal, broker, { reason: 'manual', exitPrice, exitQty: filledQty, commission: num(res.commission, 0), nowMs: Date.now() });
        return { ok: true, deal: await DcaDeal.findById(deal._id).lean() };
    }
    // Nothing is open on the exchange for this deal (closed or liquidated elsewhere):
    // record it as cancelled instead of leaving it active forever.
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
        for (const bot of bots) {
            const id = String(bot._id);
            if (activeBots.has(id)) continue;
            activeBots.add(id);
            try { await pollBot(bot, Date.now()); } catch (e) { console.warn(`[dcaBot] ${id}: ${e.message}`); } finally { activeBots.delete(id); }
        }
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
    withBotLock: withDcaLock,
    takeProfitPrice, stopLossPrice, weightedAverage, recalcDeal,
    __test: {
        computeSafetyPlan, previewDca, averageEntry: weightedAverage, takeProfitPrice, stopLossPrice, recalcDeal,
        closeDealInternal, placeSafetyOrder, placeTpOrder, placeSlOrder, roundPrice, roundQty, pollBot, pollBotUnlocked, readOrder, isMissingOrderError, pollAll,
    },
};
