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
const { DcaBot, DcaDeal, BotLog, CustomIndicator, GridBot, EngineLock } = require('./models');
const notifications = require('./notifications');
const binanceApi = require('./binance');
const brokerLib = require('./botBroker');
const strategyBot = require('./strategyBot');
const triggerCfg = require('./utils/dcaTrigger');
const { dcaClientId } = require('./utils/clientOrderId');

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
let notifierOverride = null; // DCA-28 test seam
const INSTANCE_ID = `dca-${process.pid}-${Math.random().toString(36).slice(2, 10)}`;

function setIO(io) { _io = io; }
function setBrokerFactory(fn) { brokerOverride = fn || null; }
function setTriggerCandlesFetcher(fn) { triggerCandlesFetcherOverride = fn || null; }
function setTriggerEvaluator(fn) { triggerEvaluatorOverride = fn || null; }
function setNotifier(fn) { notifierOverride = fn || null; }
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

function feeRateFor(cfg) {
    const explicit = num(cfg?.feeRatePct, 0);
    if (explicit > 0) return explicit / 100;
    if (cfg?.venue === 'oanda') return 0.00005; // spread-cost estimate; financing tracked separately
    if (String(cfg?.exchangeAccount || '').startsWith('demo')) return 0.001; // demo taker fee
    return 0.0005; // Binance futures taker estimate (labelled estimate in UI)
}
// DCA-15: with opts.net, the TP price is grossed up so hitting it nets the
// configured % of average notional after known entry/safety fees
// (opts.feesPerQty, incl. funding paid per qty) and the estimated exit fee.
// Long:  P(1-f) - avg - feesPerQty = avg*tp  → P = (avg(1+tp)+feesPerQty)/(1-f)
// Short: avg - P(1+f) - feesPerQty = avg*tp  → P = (avg(1-tp)-feesPerQty)/(1+f)
function takeProfitPrice(averageEntryPrice, direction, takeProfitPct, opts = {}) {
    const avg = num(averageEntryPrice, 0); const tp = Math.max(0, num(takeProfitPct, 0));
    if (!opts.net) return direction === 'short' ? avg * (1 - pct(tp)) : avg * (1 + pct(tp));
    const f = Math.min(0.05, Math.max(0, num(opts.feeRate, 0)));
    const feesPerQty = num(opts.feesPerQty, 0);
    return direction === 'short'
        ? (avg * (1 - pct(tp)) - feesPerQty) / (1 + f)
        : (avg * (1 + pct(tp)) + feesPerQty) / (1 - f);
}

function stopLossPrice(averageEntryPrice, direction, stopLossPct) {
    const avg = num(averageEntryPrice, 0); const sl = Math.max(0, num(stopLossPct, 0));
    if (!(sl > 0)) return 0;
    return direction === 'short' ? avg * (1 + pct(sl)) : avg * (1 - pct(sl));
}

// Worst-case preview: base order + every safety order filling at its trigger.
// DCA-37: when venue filters are supplied, quantities/triggers are rounded
// exactly as placement rounds them and unviable levels are flagged; SL-off
// is an explicit unbounded-loss warning, never a silent 0/'—'.
function previewDca(cfg, price, filters = null) {
    const p = num(price, 0);
    const dir = cfg.direction === 'short' ? 'short' : 'long';
    const baseSize = Math.max(0, num(cfg.baseOrderSize, 0));
    const hasFilters = filters && (num(filters.stepSize, 0) > 0 || num(filters.tickSize, 0) > 0);
    const roundQ = (q) => (hasFilters ? roundQty(q, filters) : q);
    const baseQty = roundQ(p > 0 ? baseSize / p : 0);
    const plan = computeSafetyPlan(cfg, p).map((x) => {
        const triggerPrice = hasFilters ? roundPriceDir(x.triggerPrice, filters, dir === 'short' ? 'up' : 'down') : x.triggerPrice;
        const qty = roundQ(triggerPrice > 0 ? x.size / triggerPrice : 0);
        const unviable = hasFilters && (!(qty > 0) || qty < num(filters.minQty, 0)
            || (num(filters.minNotional, 0) > 0 && qty * triggerPrice < num(filters.minNotional, 0)));
        return { ...x, triggerPrice, qty, unviable: !!unviable };
    });
    const baseUnviable = hasFilters && (!(baseQty > 0) || baseQty < num(filters.minQty, 0)
        || (num(filters.minNotional, 0) > 0 && baseQty * p < num(filters.minNotional, 0)));
    const fills = [{ price: p, qty: baseQty }, ...plan.map((x) => ({ price: x.triggerPrice, qty: x.qty }))];
    const blended = weightedAverage(fills);
    const totalCapital = baseSize + plan.reduce((s, x) => s + x.size, 0);
    // quoted notional of the full ladder (safety orders are sized in quote currency, so notional = size)
    const worstAvg = blended.averageEntryPrice;
    const lev = cfg.venue === 'oanda' ? 1 : Math.max(1, num(cfg.leverage, 1));
    const feeRate = feeRateFor(cfg);
    const estimatedFees = totalCapital * feeRate * 2; // entry ladder + exit, estimate
    const netTp = cfg.netTakeProfit !== false; // aligned with recalcDeal/engine default
    const worstTp = takeProfitPrice(worstAvg, dir, cfg.takeProfitPct, { net: netTp, feeRate, feesPerQty: blended.totalQty > 0 ? (totalCapital * feeRate) / blended.totalQty : 0 });
    const worstSl = stopLossPrice(worstAvg, dir, cfg.stopLossPct);
    const avgNow = p;
    const tpNow = takeProfitPrice(avgNow, dir, cfg.takeProfitPct, { net: netTp, feeRate, feesPerQty: baseQty > 0 ? (baseSize * feeRate) / baseQty : 0 });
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
            ? (dir === 'long' ? (worstSl - worstAvg) : (worstAvg - worstSl)) * blended.totalQty - estimatedFees : null,
        unboundedLoss: !(Number(cfg.stopLossPct) > 0),
        unboundedLossWarning: Number(cfg.stopLossPct) > 0 ? '' : 'No stop loss: worst-case loss is UNBOUNDED (liquidation only). The full ladder margin can be lost.',
        baseUnviable: !!baseUnviable,
        unviableLevels: plan.filter((x) => x.unviable).map((x) => x.level),
        // Labelled estimates: funding ~1bp/8h of notional per day held,
        // spread+slippage ~2bp of notional round trip.
        estimatedFundingPerDay: totalCapital * 0.0003,
        estimatedSpreadSlippage: totalCapital * 0.0002,
        priceBasis: cfg.venue === 'oanda' ? 'executable bid/ask' : 'last price (preview estimate; accounting uses actual fills)',
        // DCA-14/15: funding the ladder actually requires, estimated round-trip
        // fees, and an isolated-margin liquidation estimate (ignores
        // maintenance-margin tiers/funding — labelled estimate in UI).
        leverage: lev,
        marginRequired: totalCapital / lev + estimatedFees,
        estimatedFees,
        feeRatePct: feeRate * 100,
        netTakeProfit: netTp,
        liquidationEstimate: lev > 1 && worstAvg > 0 ? (dir === 'long' ? worstAvg * (1 - 1 / lev) : worstAvg * (1 + 1 / lev)) : 0,
        // DCA-09 semantics: one safety rests at a time; a gap through several
        // levels is caught up in order at market on the next poll.
        safetyArming: 'sequential-with-gap-catchup',
    };
}

function recalcDeal(deal, bot) {
    const fills = [{ price: deal.baseOrderPrice, qty: deal.baseOrderQty }, ...(deal.safetyOrders || []).map((x) => ({ price: x.price, qty: x.qty }))];
    const blended = weightedAverage(fills);
    deal.averageEntryPrice = blended.averageEntryPrice;
    deal.totalQty = blended.totalQty;
    const feesPerQty = blended.totalQty > 0 ? (num(deal.fees, 0) + Math.max(0, num(deal.fundingFees, 0))) / blended.totalQty : 0;
    deal.takeProfitPrice = Number((takeProfitPrice(deal.averageEntryPrice, deal.direction, bot.takeProfitPct, {
        net: bot.netTakeProfit !== false, feeRate: feeRateFor(bot), feesPerQty,
    })).toPrecision(12));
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
// DCA-20: directional rounding — TP away from average, SL away from average in
// the protective direction, safety trigger at-or-beyond the configured deviation.
// Nearest-tick rounding could move a tiny TP% to/below the average (immediate
// loss fill) or a safety trigger closer than configured.
const roundPriceDir = (price, filters, dir) => Number(dir === 'up'
    ? binanceApi.roundUpToTick(price, filters.tickSize || 0.0001)
    : binanceApi.roundDownToTick(price, filters.tickSize || 0.0001));
// DCA-13: an invalid placement price is a persistent, visible error — never a
// silent null retried every poll. The error is keyed to the inputs that caused
// it; self-heal skips re-placement until average/config/tick changes.
function placementKey(bot, deal, filters) {
    return [deal.averageEntryPrice, bot.takeProfitPct, bot.stopLossPct, bot.priceDeviationPct, filters?.tickSize].join('|');
}
async function placementFailure(bot, deal, filters, message) {
    deal.placementError = { key: placementKey(bot, deal, filters), message, at: new Date() };
    await saveDeal(deal).catch(() => {});
    await addLog(bot, 'error', message);
    await applyHealth(bot, null, 'degraded', message);
    throw new Error(message);
}
const roundQty = (qty, filters) => Number(binanceApi.roundDownToStep(qty, filters.stepSize || 0.000001));

function strip(doc) {
    const o = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
    delete o._id; delete o.__v; delete o.createdAt; delete o.updatedAt;
    return o;
}
// DCA-18: optimistic-concurrency deal writes. A stale writer (second
// instance / overlapping action) fails loudly instead of overwriting newer
// counters with a whole stale document.
async function saveDeal(deal) {
    const oldVersion = Math.max(0, Math.round(num(deal.dealVersion, 0)));
    const next = { ...strip(deal), dealVersion: oldVersion + 1 };
    const filter = oldVersion > 0
        ? { _id: deal._id, dealVersion: oldVersion }
        : { _id: deal._id, $or: [{ dealVersion: 0 }, { dealVersion: { $exists: false } }, { dealVersion: null }] };
    const res = await DcaDeal.updateOne(filter, { $set: next });
    if (res && res.modifiedCount === 0) {
        const current = await DcaDeal.findById(deal._id).lean().catch(() => null);
        const currentVersion = Math.max(0, Math.round(num(current?.dealVersion, 0)));
        if (current && currentVersion !== oldVersion) {
            throw new Error(`Deal ${deal._id} was modified concurrently (version ${currentVersion}, expected ${oldVersion}) — refusing to overwrite newer state.`);
        }
        if (current) await DcaDeal.updateOne({ _id: deal._id }, { $set: next }); // legacy doc without the field
    }
    deal.dealVersion = oldVersion + 1;
}
const activeSlotFor = (bot) => `${bot.userId}:${String(bot.symbol || '').toUpperCase()}:${bot.exchangeAccount || (bot.venue === 'oanda' ? 'oanda:live' : 'binance:mainnet')}`;
const positionSideFor = (bot) => (bot.direction === 'short' ? 'SHORT' : 'LONG'); // DCA-27 explicit hedge leg
function mergeFeesByAsset(deal, byAsset) {
    if (!byAsset || typeof byAsset !== 'object') return;
    const out = { ...(deal.feesByAsset || {}) };
    for (const [asset, amount] of Object.entries(byAsset)) out[asset] = (Number(out[asset]) || 0) + (Number(amount) || 0);
    deal.feesByAsset = out;
}
// DCA-28: persistent health + notifications. Health clears only when the
// condition actually resolves; a successful poll alone never clears it.
async function notifyDca(bot, title, body, data = {}) {
    try {
        if (notifierOverride) { await notifierOverride(bot, { title, body, data }); return; }
        if (!mongoose.connection || mongoose.connection.readyState !== 1) return;
        await notifications.notifyTrade(bot.userId, { title, body, link: '/bots', data: { botType: 'dca', botId: String(bot._id), symbol: bot.symbol, ...data } });
    } catch (_) { /* notifications never break the engine */ }
}
async function applyHealth(bot, patch, state, reason) {
    const prev = bot.health && typeof bot.health === 'object' ? bot.health : null;
    if (prev && prev.state === state && prev.reason === reason) { if (patch) patch.health = prev; return prev; }
    const health = { state, reason: reason || '', since: new Date() };
    bot.health = health;
    if (patch) patch.health = health;
    else await DcaBot.updateOne({ _id: bot._id }, { $set: { health } }).catch(() => {});
    if (state !== 'ok') await notifyDca(bot, `DCA bot ${state}: ${bot.symbol}`, reason || `Health state is ${state}.`, { health: state });
    else if (prev && prev.state !== 'ok') await notifyDca(bot, `DCA bot recovered: ${bot.symbol}`, 'The bot is healthy again.', { health: state });
    return health;
}
// DCA-14: full-ladder affordability. Returns {ok, required, available} or
// throws only via caller. Live accounts fail closed when balance is unreadable.
async function ladderAffordability(bot, broker, price) {
    const plan = computeSafetyPlan(bot, price);
    const totalCapital = num(bot.baseOrderSize, 0) + plan.reduce((sum, x) => sum + num(x.size, 0), 0);
    const lev = bot.venue === 'oanda' ? 1 : Math.max(1, num(bot.leverage, 1));
    const required = totalCapital / lev + totalCapital * feeRateFor(bot) * 2;
    if (bot.allowUnderfunded === true) return { ok: true, required, available: null, override: true, totalCapital };
    const readBalance = typeof broker.getAvailableBalance === 'function' ? () => broker.getAvailableBalance()
        : typeof broker.getBalance === 'function' ? () => broker.getBalance() : null;
    if (!readBalance) {
        const isDemo = broker.paper || String(bot.exchangeAccount || '').startsWith('demo');
        if (isDemo) return { ok: true, required, available: null, skipped: true, totalCapital };
        throw new Error('Could not verify the account balance for the full DCA ladder — refusing to start blind on a live account.');
    }
    let available;
    try { available = Number(await readBalance()); } catch (e) {
        throw new Error(`Could not verify the account balance for the full DCA ladder (${e.message}) — refusing to start blind.`);
    }
    if (!Number.isFinite(available)) throw new Error('Could not verify the account balance for the full DCA ladder — refusing to start blind.');
    return { ok: required <= available + 0.01, required, available, totalCapital };
}
async function assertLadderAffordable(bot, broker, price, stage) {
    const r = await ladderAffordability(bot, broker, price);
    if (!r.ok) {
        const unit = bot.venue === 'oanda' ? 'USD' : 'USDT';
        throw new Error(`Not enough available balance ${stage}: the full ladder needs ${r.required.toFixed(2)} ${unit} margin (incl. estimated fees), but ${Math.max(0, r.available).toFixed(2)} ${unit} is available. Reduce sizes/leverage, add funds, or explicitly enable the underfunded override.`);
    }
    return r;
}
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
// DCA-50: verified cancel — returns true only when the order is proven gone
// (cancel accepted, already terminal, or not found). False = may still rest.
async function cancelVerified(broker, symbol, orderId) {
    if (!orderId) return true;
    try {
        const res = await broker.cancelOrder(symbol, orderId);
        if (res && res.ok === false && !res.gone && !res.alreadyTerminal) {
            // Confirm via read: terminal/gone counts as verified.
            try {
                const { order, missing } = await readOrder(broker, symbol, orderId);
                if (missing || !order || brokerLib.isTerminalStatus(order.status)) return true;
            } catch (_) { return false; }
            return false;
        }
        return true;
    } catch (error) {
        return isMissingOrderError(error);
    }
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
        const res = await placeIdempotent(broker, bot.symbol, p.clientId, () => broker.placeLimit({ symbol: bot.symbol, side: entrySide(bot.direction), price: p.price, quantity: p.qty, reduceOnly: false, clientOrderId: p.clientId, positionSide: positionSideFor(bot), ownerId: `dca:${deal._id}` }));
        deal.pendingSafety = { ...p, orderId: String(res.orderId), price: Number(res.price) || p.price, qty: Number(res.origQty) || p.qty };
        await saveDeal(deal);
        await addLog(bot, 'info', `Safety order ${level}/${bot.maxSafetyOrders} resting: ${entrySide(bot.direction).toUpperCase()} ${deal.pendingSafety.qty} ${bot.symbol} @ ${deal.pendingSafety.price}.`);
        return deal.pendingSafety;
    }
    const plan = computeSafetyPlan(bot, deal.baseOrderPrice);
    const target = plan.find((x) => x.level === level);
    if (!target || !(target.triggerPrice > 0)) {
        deal.pendingSafety = null;
        return placementFailure(bot, deal, filters, `Safety order ${level} has an invalid trigger price (${target?.triggerPrice}) — check deviation/scale. New safety entries are blocked until the config changes.`);
    }
    const price = roundPriceDir(target.triggerPrice, filters, bot.direction === 'short' ? 'up' : 'down');
    const basePx = num(deal.baseOrderPrice, 0);
    if (!(price > 0) || (bot.direction === 'short' ? price <= basePx : price >= basePx)) {
        deal.pendingSafety = null;
        return placementFailure(bot, deal, filters, `Safety order ${level} trigger ${price} is not adverse to the base price ${basePx} after tick rounding — check deviation %. New safety entries are blocked until the config changes.`);
    }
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
        await notifyDca(bot, `DCA safety order ${level} skipped: ${bot.symbol}`, `Size ${target.size} is below the exchange minimum${moreLevels ? '; trying the next level' : ''}.`, { event: 'safety_skipped', level, dealId: String(deal._id) });
        return { skipped: true, level };
    }
    // DCA-14: re-check affordability before arming each safety level.
    if (bot.allowUnderfunded !== true && (typeof broker.getAvailableBalance === 'function' || typeof broker.getBalance === 'function')) {
        const lev = bot.venue === 'oanda' ? 1 : Math.max(1, num(bot.leverage, 1));
        const required = target.size / lev + target.size * feeRateFor(bot);
        let available = null;
        try { available = Number(typeof broker.getAvailableBalance === 'function' ? await broker.getAvailableBalance() : await broker.getBalance()); } catch (_) { available = null; }
        if (available != null && Number.isFinite(available) && required > available + 0.01) {
            throw new Error(`Insufficient available balance to arm safety order ${level}: needs ${required.toFixed(2)}, ${Math.max(0, available).toFixed(2)} available. The ladder is paused at this level until funds are available.`);
        }
    }
    deal.safetyAttempt = num(deal.safetyAttempt, 0) + 1;
    const clientId = dcaClientId(deal._id, `s${level}`, deal.safetyAttempt);
    // Persist the placement intent BEFORE sending it to the exchange.
    const intent = { orderId: '', clientId, price, qty, level, recordedQty: 0, recordedCommission: 0 };
    deal.pendingSafety = intent;
    await saveDeal(deal);
    const res = await placeIdempotent(broker, bot.symbol, clientId, () => broker.placeLimit({ symbol: bot.symbol, side: entrySide(bot.direction), price, quantity: qty, reduceOnly: false, quoteSize: target.size, clientOrderId: clientId, positionSide: positionSideFor(bot), ownerId: `dca:${deal._id}` }));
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
    if (deal.protectionDisabledByUser) return false; // DCA-34: user explicitly removed protection
    const tpMissing = Number(deal.takeProfitPrice) > 0 && !deal.tpOrderId;
    const slMissing = Number(bot?.stopLossPct) > 0 && !deal.slOrderId;
    return tpMissing || slMissing;
}

async function placeTpOrder(bot, deal, broker, filters) {
    if (deal.protectionDisabledByUser) return null; // DCA-34
    // DCA-33: validate the replacement BEFORE touching the resting order,
    // place it, then cancel the old one (verified). A failed replacement
    // leaves the old protection resting — the deal is never naked mid-rearm.
    const price = roundPriceDir(deal.takeProfitPrice, filters, bot.direction === 'short' ? 'down' : 'up');
    const qty = roundQty(remainingQty(deal), filters);
    const avg = num(deal.averageEntryPrice, 0);
    if (!(price > 0) || (avg > 0 && (bot.direction === 'short' ? price >= avg : price <= avg))) {
        return placementFailure(bot, deal, filters, `Take-profit price ${deal.takeProfitPrice} rounds to ${price}, which is not beyond the average entry ${avg} — the take-profit % is too small for this symbol's tick size or the config is invalid. Protection placement is blocked until the config/average changes.`);
    }
    if (!(qty > 0)) return placementFailure(bot, deal, filters, `Take-profit quantity rounds to zero (remaining ${remainingQty(deal)}) — the deal remainder is below the exchange lot size.`);
    const oldOrderId = deal.tpOrderId || '';
    // DCA-06: retrying an unconfirmed placement (no resting order id) must
    // reuse the persisted client ID so the venue dedupes; only a genuine
    // replacement of a resting order gets a fresh attempt/client ID.
    if (oldOrderId || !deal.tpClientId) {
        deal.tpAttempt = num(deal.tpAttempt, 0) + 1;
        deal.tpClientId = dcaClientId(deal._id, 'tp', deal.tpAttempt);
    }
    await saveDeal(deal); // persist intent before sending
    let res;
    try {
        res = await placeIdempotent(broker, bot.symbol, deal.tpClientId, () => broker.placeLimit({ symbol: bot.symbol, side: exitSide(bot.direction), price, quantity: qty, reduceOnly: true, clientOrderId: deal.tpClientId, positionSide: positionSideFor(bot), ownerId: `dca:${deal._id}` }));
    } catch (error) {
        if (oldOrderId) deal.tpOrderId = oldOrderId; // old protection still resting
        await saveDeal(deal).catch(() => {});
        throw error;
    }
    deal.tpOrderId = String(res.orderId);
    deal.tpOrderPrice = Number(res.price) || price;
    deal.takeProfitPrice = deal.tpOrderPrice;
    deal.tpRecordedQty = 0; deal.tpRecordedCommission = 0;
    await saveDeal(deal);
    if (oldOrderId && oldOrderId !== deal.tpOrderId) {
        const gone = await cancelVerified(broker, bot.symbol, oldOrderId);
        if (!gone) {
            // Two TPs resting is a double-exit risk: cancel the NEW one and
            // keep the old, surfacing a loud error.
            const newGone = await cancelVerified(broker, bot.symbol, deal.tpOrderId);
            deal.orphanOrderIds = [...new Set([...(deal.orphanOrderIds || []), ...(newGone ? [] : [deal.tpOrderId])])];
            deal.tpOrderId = oldOrderId;
            await saveDeal(deal).catch(() => {});
            throw new Error(`Take-profit replacement placed but the old take-profit ${oldOrderId} could not be cancelled; kept the old order to avoid a double exit.`);
        }
    }
    return deal.tpOrderId;
}

async function placeSlOrder(bot, deal, broker, filters) {
    if (!(Number(bot.stopLossPct) > 0)) return null;
    if (deal.protectionDisabledByUser) return null; // DCA-34
    // DCA-33: same replace-before-cancel discipline as TP; failure THROWS so
    // every caller sets persistent health immediately (never TP-only silent).
    const price = roundPriceDir(deal.stopLossPrice, filters, bot.direction === 'short' ? 'up' : 'down');
    const qty = roundQty(remainingQty(deal), filters);
    const avg = num(deal.averageEntryPrice, 0);
    if (!(price > 0) || (avg > 0 && (bot.direction === 'short' ? price <= avg : price >= avg))) {
        return placementFailure(bot, deal, filters, `Stop-loss price ${deal.stopLossPrice} rounds to ${price}, which is not on the protective side of the average entry ${avg} — check the stop-loss %. Protection placement is blocked until the config/average changes.`);
    }
    if (!(qty > 0)) return placementFailure(bot, deal, filters, `Stop-loss quantity rounds to zero (remaining ${remainingQty(deal)}) — the deal remainder is below the exchange lot size.`);
    const oldOrderId = deal.slOrderId || '';
    if (oldOrderId || !deal.slClientId) {
        deal.slAttempt = num(deal.slAttempt, 0) + 1;
        deal.slClientId = dcaClientId(deal._id, 'sl', deal.slAttempt);
    }
    await saveDeal(deal);
    let res;
    try {
        res = await placeIdempotent(broker, bot.symbol, deal.slClientId, () => broker.placeStopMarket({ symbol: bot.symbol, side: exitSide(bot.direction), stopPrice: price, quantity: qty, clientOrderId: deal.slClientId, positionSide: positionSideFor(bot), ownerId: `dca:${deal._id}` }));
    } catch (error) {
        if (oldOrderId) deal.slOrderId = oldOrderId;
        await saveDeal(deal).catch(() => {});
        await applyHealth(bot, null, 'unprotected', `Stop-loss could not be placed (${error.message}); the deal is protected by take-profit only until it can be armed.`).catch(() => {});
        await notifyDca(bot, `DCA stop-loss NOT armed: ${bot.symbol}`, `Stop-loss placement failed (${error.message}). The deal remains open; retrying with backoff.`, { event: 'sl_failed', dealId: String(deal._id) }).catch(() => {});
        throw error;
    }
    if (res && res.orderId) { deal.slOrderId = String(res.orderId); deal.slOrderPrice = Number(res.stopPrice) || price; }
    deal.slRecordedQty = 0; deal.slRecordedCommission = 0;
    await saveDeal(deal);
    if (oldOrderId && oldOrderId !== deal.slOrderId) {
        const gone = await cancelVerified(broker, bot.symbol, oldOrderId);
        if (!gone) {
            const newGone = await cancelVerified(broker, bot.symbol, deal.slOrderId);
            deal.orphanOrderIds = [...new Set([...(deal.orphanOrderIds || []), ...(newGone ? [] : [deal.slOrderId])])];
            deal.slOrderId = oldOrderId;
            await saveDeal(deal).catch(() => {});
            throw new Error(`Stop-loss replacement placed but the old stop-loss ${oldOrderId} could not be cancelled; kept the old order to avoid a double exit.`);
        }
    }
    return deal.slOrderId || null;
}

// Verify-C2: record any unrecorded executed slice of the pending safety
// order into the deal ledger. Returns the newly recorded quantity.
async function recordSafetyIncrement(bot, deal, order, nowMs = Date.now()) {
    const p = deal.pendingSafety;
    if (!p) return 0;
    const origQty = num(order.origQty, 0) || num(p.qty, 0);
    let executed = num(order.executedQty, 0);
    if (!(executed > 0) && order.status === 'FILLED') executed = origQty;
    const recordedQty = num(p.recordedQty, 0);
    const recordedComm = num(p.recordedCommission, 0);
    const inc = Math.max(0, executed - recordedQty);
    if (!(inc > QTY_EPS)) return 0;
    const incCommission = Math.max(0, num(order.commission, 0) - recordedComm);
    const price = num(order.avgPrice, 0) || num(order.price, 0) || num(p.price, 0);
    deal.safetyOrders = [...(deal.safetyOrders || []), { orderId: String(p.orderId || order.orderId || ''), price, qty: inc, filledAt: new Date(num(order.updateTime, nowMs) || nowMs), level: p.level, commission: incCommission }];
    deal.fees = num(deal.fees, 0) + incCommission;
    deal.pendingSafety = { ...p, recordedQty: executed, recordedCommission: recordedComm + incCommission };
    if (brokerLib.isTerminalStatus(order.status) || executed >= origQty - QTY_EPS) {
        deal.safetyOrdersFilled = Math.max(num(deal.safetyOrdersFilled, 0), num(p.level, 0));
    }
    recalcDeal(deal, bot);
    await addLog(bot, 'trade', `Safety order ${p.level}/${bot.maxSafetyOrders} filled ${round8(inc)} @ ${price} (settled before cancel). New average entry ${deal.averageEntryPrice} · TP ${deal.takeProfitPrice}.`);
    await notifyDca(bot, `DCA safety order ${p.level} filled: ${bot.symbol}`, `Filled ${round8(inc)} @ ${price}. New average ${deal.averageEntryPrice} · TP ${deal.takeProfitPrice}.`, { event: 'safety_fill', level: p.level, dealId: String(deal._id) });
    return inc;
}

async function rearmProtectionAfterSafetySettle(bot, deal, broker) {
    if (!(remainingQty(deal) > QTY_EPS) || deal.protectionDisabledByUser) return true;
    try {
        const filters = await broker.getFilters(bot.symbol);
        await placeTpOrder(bot, deal, broker, filters);
        await placeSlOrder(bot, deal, broker, filters);
        deal.protectionStale = false;
        await saveDeal(deal);
        return true;
    } catch (e) {
        // Existing TP/SL may now be undersized for the enlarged remainder.
        // Flag it so the poll re-arms protection (and blocks new safety
        // entries) instead of silently leaving the excess uncovered.
        deal.protectionStale = true;
        await saveDeal(deal).catch(() => {});
        await addLog(bot, 'error', `Protection could not be re-sized after settling a safety fill (${e.message}); the excess quantity may be uncovered until the next poll re-arms TP/SL.`);
        return false;
    }
}

// Settle + verified-cancel the pending safety order. Throws (leaving bot
// and deal state untouched apart from recorded fills) when cancellation or
// final executed quantity cannot be proven — pause/stop/close must never
// clear pendingSafety while the order may still rest or its fill is lost.
async function settleAndCancelPendingSafety(bot, deal, broker, actionLabel) {
    if (!deal || !deal.pendingSafety) return { settledQty: 0 };
    let p = deal.pendingSafety;
    if (!p.orderId) {
        if (p.clientId && typeof broker.getOrderByClientId === 'function') {
            let found = null;
            try { found = await broker.getOrderByClientId(bot.symbol, p.clientId); }
            catch (e) { if (!isMissingOrderError(e)) throw new Error(`${actionLabel} blocked: could not verify the pending safety order (${e.message}). State kept; try again.`); }
            if (found && found.orderId) {
                deal.pendingSafety = { ...p, orderId: String(found.orderId) };
                await saveDeal(deal);
                p = deal.pendingSafety;
            }
        }
        if (!deal.pendingSafety.orderId) {
            // Placement intent only: the order may still land. Keep the
            // intent so poll/resume adopts it by client ID instead of
            // arming a duplicate safety order.
            await addLog(bot, 'warn', `${actionLabel}: safety order placement is unconfirmed (client ID ${p.clientId || 'unknown'}); keeping the intent for reconciliation instead of clearing it.`);
            return { settledQty: 0, intentKept: true };
        }
    }
    const orderId = String(deal.pendingSafety.orderId);
    let order; let missing;
    try { ({ order, missing } = await readOrder(broker, bot.symbol, orderId)); }
    catch (e) { throw new Error(`${actionLabel} blocked: could not read safety order ${orderId} (${e.message}). State kept; try again.`); }
    if (missing || !order) {
        deal.pendingSafety = null;
        await saveDeal(deal);
        await addLog(bot, 'warn', `${actionLabel}: safety order ${orderId} was no longer on the exchange; cleared.`);
        return { settledQty: 0 };
    }
    let settledQty = await recordSafetyIncrement(bot, deal, order);
    if (!brokerLib.isTerminalStatus(order.status)) {
        const gone = await cancelVerified(broker, bot.symbol, orderId);
        if (!gone) {
            await saveDeal(deal).catch(() => {});
            throw new Error(`${actionLabel} blocked: safety order ${orderId} could not be verified cancelled. It remains tracked; try again.`);
        }
        // Final read: catch a fill that landed between read and cancel.
        try {
            const fin = await readOrder(broker, bot.symbol, orderId);
            if (fin.order) settledQty += await recordSafetyIncrement(bot, deal, fin.order);
        } catch (e) {
            if (!isMissingOrderError(e)) {
                await saveDeal(deal).catch(() => {});
                throw new Error(`${actionLabel} blocked: safety order ${orderId} was cancelled but its final executed quantity could not be verified (${e.message}). State kept; try again.`);
            }
        }
    }
    deal.pendingSafety = null;
    await saveDeal(deal);
    if (settledQty > QTY_EPS) await rearmProtectionAfterSafetySettle(bot, deal, broker);
    return { settledQty };
}

// DCA-38/39 price basis (documented): sizing/minimum/affordability use the
// EXECUTABLE side when the broker exposes bid/ask (long entry = ask, short
// entry = bid; OANDA/demo-forex), else last price (Binance). Preview is a
// labelled last-price estimate. Accounting always uses actual fill avgPrice.
// SL triggers on venue mark/bid-ask trigger condition (DCA-51), not last.
async function executableEntryPrice(bot, broker) {
    if (broker && typeof broker.getBidAsk === 'function') {
        try {
            const { bid, ask } = await broker.getBidAsk(bot.symbol);
            const exec = bot.direction === 'short' ? bid : ask;
            if (exec > 0) return { price: exec, spread: ask > 0 && bid > 0 ? ask - bid : 0, basis: bot.direction === 'short' ? 'bid' : 'ask' };
        } catch (_) { /* fall through to last/mid */ }
    }
    return { price: num(await broker.getPrice(bot.symbol), 0), spread: 0, basis: 'last' };
}
async function openDeal(bot, broker, nowMs = Date.now()) {
    const filters = await broker.getFilters(bot.symbol);
    const { price, spread } = await executableEntryPrice(bot, broker);
    if (!(price > 0)) throw new Error(`No price available for ${bot.symbol}.`);
    const qty = roundQty(num(bot.baseOrderSize, 0) / price, filters);
    const minQty = num(filters.minQty, 0); const minNotional = num(filters.minNotional, 0);
    if (!(qty > 0) || qty < minQty || (minNotional > 0 && qty * price < minNotional)) {
        throw new Error(`Base order is below the exchange minimum: ${bot.baseOrderSize} USDT at ${price} → qty ${qty} (min qty ${minQty}, min notional ${minNotional} USDT).`);
    }
    // DCA-14: never open a base deal whose full ladder cannot be funded
    // (unless the user explicitly enabled the underfunded override).
    await assertLadderAffordable(bot, broker, price, 'to open a new deal');
    // BOT-19: leverage failures (open position at another leverage, bracket cap) block the deal — never swallow them.
    if (bot.venue === 'binance') await broker.setLeverage(bot.symbol, num(bot.leverage, 1), num(bot.baseOrderSize, 0));
    const dealId = new mongoose.Types.ObjectId();
    const baseClientId = dcaClientId(dealId, 'base');
    // Persist the deal in `opening` state BEFORE the market order is sent. A crash or
    // timeout after the exchange fills it leaves a recoverable record instead of an
    // orphaned position that the next poll would duplicate [DCA-06, BOT-02].
    const deal = await DcaDeal.create({
        _id: dealId, dcaBotId: String(bot._id), userId: bot.userId, symbol: bot.symbol, direction: bot.direction,
        status: 'opening', safetyOrdersFilled: 0, safetyOrders: [], pendingSafety: null, safetySkippedLevel: 0,
        baseOrderId: '', baseClientId, baseOrderPrice: price, baseOrderQty: qty,
        averageEntryPrice: 0, totalQty: 0, tpOrderId: '', slOrderId: '',
        fees: 0, fundingFees: 0, dealVersion: 0, openedAt: new Date(nowMs),
        spreadCost: spread > 0 ? (spread / 2) * qty : 0, // DCA-38 half-spread estimate
        venue: bot.venue || '', exchangeAccount: bot.exchangeAccount || '',
        leverage: Math.max(1, num(bot.leverage, 1)), entryTimeframe: bot.entryTimeframe || '',
        botName: bot.name || '',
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
        entry = await placeIdempotent(broker, bot.symbol, baseClientId, () => broker.placeMarket({ symbol: bot.symbol, side: entrySide(bot.direction), quantity: qty, reduceOnly: false, quoteSize: num(bot.baseOrderSize, 0), clientOrderId: baseClientId, positionSide: positionSideFor(bot), ownerId: `dca:${dealId}` }));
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
    mergeFeesByAsset(deal, entry.commissionByAsset);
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
    await notifyDca(bot, `DCA deal opened: ${bot.symbol}`, `${bot.direction.toUpperCase()} ${fillQty} @ ${fillPrice}. TP ${deal.takeProfitPrice} (${bot.netTakeProfit !== false ? 'net' : 'gross'}).`, { event: 'deal_opened', dealId: String(deal._id) });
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
    const res = await placeIdempotent(broker, bot.symbol, clientId, () => broker.placeMarket({ symbol: bot.symbol, side: entrySide(bot.direction), quantity: qty, reduceOnly: false, quoteSize: num(bot.baseOrderSize, 0), clientOrderId: clientId, positionSide: positionSideFor(bot), ownerId: `dca:${deal._id}` }));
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
    // DCA-36: replayed finalize is a no-op (stats applied exactly once).
    if (deal.status === 'completed' && deal.statsApplied) return deal;
    // A safety fill that landed after the last poll must not be cancelled
    // into oblivion here: settle it first. If it reopens quantity, the deal
    // is not flat — abort finalization and re-protect the remainder.
    if (deal.pendingSafety && deal.status === 'active') {
        await settleAndCancelPendingSafety(bot, deal, broker, 'Deal close');
        if (remainingQty(deal) > QTY_EPS) {
            await addLog(bot, 'warn', `Deal close deferred: a safety fill settled during close left ${round8(remainingQty(deal))} ${bot.symbol} open; the deal stays active and protected.`);
            return deal;
        }
    }
    // DCA-50: sibling cancels are VERIFIED; unverified ones are recorded as
    // orphans for the sweep instead of being silently forgotten.
    const orphans = [];
    for (const oid of [deal.pendingSafety?.orderId, deal.tpOrderId, deal.slOrderId]) {
        if (oid && !(await cancelVerified(broker, bot.symbol, oid))) orphans.push(String(oid));
    }
    if (orphans.length) {
        deal.orphanOrderIds = [...new Set([...(deal.orphanOrderIds || []), ...orphans])];
        await addLog(bot, 'error', `Deal closed but ${orphans.length} sibling order(s) could not be verified cancelled (${orphans.join(', ')}); the orphan sweep will keep trying.`);
        await notifyDca(bot, `DCA orphan order warning: ${bot.symbol}`, `Sibling order(s) ${orphans.join(', ')} may still be resting after the deal closed. The sweep will cancel/alert until they are gone.`, { event: 'orphan_orders', dealId: String(deal._id), orderIds: orphans }).catch(() => {});
    }
    deal.pendingSafety = null;
    deal.tpOrderId = ''; deal.slOrderId = '';
    deal.tpClientId = ''; deal.slClientId = '';
    deal.tpRecordedQty = 0; deal.tpRecordedCommission = 0; deal.slRecordedQty = 0; deal.slRecordedCommission = 0;
    // DCA-15: pull funding/financing for the deal window when the venue
    // exposes it; never fabricate it when unavailable.
    if (typeof broker.getFunding === 'function' && deal.openedAt) {
        try {
            const funding = await broker.getFunding(bot.symbol, new Date(deal.openedAt).getTime(), nowMs);
            if (funding && Number.isFinite(Number(funding.paid))) deal.fundingFees = Number(funding.paid);
        } catch (_) { /* keep previously recorded funding */ }
    }
    const fees = num(deal.fees, 0);
    const fundingFees = num(deal.fundingFees, 0);
    const pnl = Number((num(deal.realizedGross, 0) - fees - fundingFees).toFixed(8));
    deal.status = 'completed';
    const applyStats = !deal.statsApplied;
    deal.statsApplied = true;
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
        feesPaid: Number(((Number(bot.feesPaid) || 0) + fees + fundingFees).toFixed(8)),
        nextDealAt: new Date(nowMs + cooldownMs),
        lastError: '',
    };
    if (applyStats) Object.assign(bot, botPatch);
    // DCA-18/36: counters increment atomically, exactly once per deal.
    await DcaBot.updateOne({ _id: bot._id }, applyStats ? {
        $inc: { closedDeals: 1, realizedPnl: pnl, feesPaid: fees + fundingFees },
        $set: { nextDealAt: botPatch.nextDealAt, lastError: '' },
    } : { $set: { nextDealAt: botPatch.nextDealAt, lastError: '' } });
    await addLog(bot, 'trade', `Deal closed (${deal.closeReason}): ${deal.direction.toUpperCase()} ${round8(deal.totalQty)} ${bot.symbol} @ exit ${deal.exitPrice} vs avg ${deal.averageEntryPrice} → P&L ${pnl} (fees ${fees}${fundingFees ? `, funding ${fundingFees}` : ''}).${bot.status === 'running' ? ` Next deal after ${num(bot.cooldownAfterCloseMinutes, 0)} min cooldown.` : ''}`);
    await notifyDca(bot, `DCA deal closed (${deal.closeReason}): ${bot.symbol}`, `Exit ${deal.exitPrice} vs avg ${deal.averageEntryPrice} → net P&L ${pnl} (fees ${fees}${fundingFees ? `, funding ${fundingFees}` : ''}).`, { event: 'deal_closed', dealId: String(deal._id), reason: deal.closeReason, pnl });
    await applyHealth(bot, null, 'ok', '');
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
        // DCA-23: key evaluation to the actual latest closed candle. If the
        // candle feed has not advanced (boundary race, weekend/holiday gap,
        // OANDA daily alignment), this is the SAME candle as last time:
        // do not store it as a new bucket or re-fire/consume an edge.
        const closedCandleTs = Number(result?.closedCandleTs) || null;
        if (closedCandleTs && prev && Number(prev.closedCandleTs) === closedCandleTs
            && (prev.lastResult === true || prev.lastResult === false)) {
            return { active: true, transition: false, current: prev.lastResult, detail: prev.detail || '', cached: true, closedCandleTs };
        }
        const current = Boolean(result && result.matched);
        const detail = String(result?.detail || '').slice(0, 500);
        const prevResult = prev && (prev.lastResult === true || prev.lastResult === false) ? prev.lastResult : null;
        const transition = prevResult === false && current === true;
        const state = { lastResult: current, candleOpenTs: closedCandleTs || candleOpenTs, closedCandleTs, checkedAt: new Date(nowMs), detail };
        await DcaBot.updateOne({ _id: bot._id }, { $set: { triggerState: state } }).catch(() => {});
        bot.triggerState = state;
        if (prevResult === null) {
            await addLog(bot, 'info', `Entry trigger armed on ${timeframe}: ${detail || 'conditions evaluated'} → ${current ? 'currently true; waiting for it to become true again' : 'not true yet'}.`);
        } else if (transition) {
            await addLog(bot, 'signal', `Entry condition became true on ${timeframe}: ${detail || 'conditions met'}.`);
        } else if (prevResult === true && current === false) {
            await addLog(bot, 'info', `Entry condition reset on ${timeframe}: ${detail || 'no longer true'}. Waiting for it to become true again.`);
        }
        return { active: true, transition, current, detail, state, closedCandleTs };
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
// DCA-18: legacy duplicate active deals must surface, never be silently
// ignored while only the newest is reconciled.
async function detectDuplicateDeals(bot) {
    const deals = await DcaDeal.find({ dcaBotId: String(bot._id), status: { $in: ['active', 'opening'] } }).lean();
    const list = Array.isArray(deals) ? deals : [];
    if (list.length > 1) {
        const ids = list.map((d) => String(d._id)).join(', ');
        const message = `Duplicate active deals detected for this bot (${ids}). Only the newest is being reconciled; close or cancel the extras manually — new deals are blocked by the one-active-deal index.`;
        await addLog(bot, 'error', message);
        await applyHealth(bot, null, 'error', message);
        return list;
    }
    return list;
}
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
        if (mongoose.connection && mongoose.connection.readyState === 1) {
            await detectDuplicateDeals(bot).catch(() => {});
        }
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
            // DCA-26: one cooldown policy. nextDealAt (set at deal close) is
            // authoritative and honoured on every start/resume/deploy path for
            // this bot — a fresh start no longer bypasses it. The last-closed
            // derivation is only a fallback for deals closed before nextDealAt
            // was recorded. UI displays the same nextDealAt field.
            const storedEarliest = bot.nextDealAt ? new Date(bot.nextDealAt).getTime() : 0;
            const derivedEarliest = lastClosed?.closedAt ? new Date(lastClosed.closedAt).getTime() + cooldownMs : 0;
            const earliest = Math.max(storedEarliest, derivedEarliest);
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
                await notifyDca(bot, `DCA safety order ${ev.level} filled: ${bot.symbol}`, `Filled ${round8(ev.qty)} @ ${ev.price}. New average ${deal.averageEntryPrice} · TP ${deal.takeProfitPrice}.`, { event: 'safety_fill', level: ev.level, dealId: String(deal._id) });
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
            // DCA-33: placeTp/SlOrder replace-before-cancel; no naked window.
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

        // ── Phase 4.5: gap catch-up + external-close reconciliation ──
        // DCA-17: protection orders are gone AND the venue position for this
        // deal's leg is flat → the deal was closed/liquidated externally.
        // Record it (estimated exit from mark) instead of re-arming TP/SL on
        // a flat position or marking it cancelled with real fills.
        if (deal.status === 'active' && remaining > QTY_EPS && !deal.tpOrderId
            && !(Number(bot.stopLossPct) > 0 && deal.slOrderId)
            && typeof broker.getPosition === 'function'
            && Date.now() - new Date(deal.openedAt || 0).getTime() > 60000) {
            let ownLegQty = null;
            try {
                const pos = await broker.getPosition(bot.symbol, `dca:${deal._id}`);
                ownLegQty = Array.isArray(pos?.legs) && pos.legs.length
                    ? pos.legs.filter((l) => (bot.direction === 'short' ? num(l.size, 0) < 0 : num(l.size, 0) > 0))
                        .reduce((a, l) => a + Math.abs(num(l.size, 0)), 0)
                    : Math.abs(num(pos?.size, 0));
            } catch (_) { ownLegQty = null; /* unknown ≠ flat: never reconcile on a failed read */ }
            if (ownLegQty === 0) {
                const mark = await broker.getPrice(bot.symbol).catch(() => 0);
                const exitPrice = num(mark, 0) || num(deal.exitPrice, 0) || num(deal.averageEntryPrice, 0);
                recordExitFill(deal, { reason: 'external', exitPrice, exitQty: remaining, commission: 0, nowMs });
                deal.exitEstimated = true;
                await addLog(bot, 'warn', `Deal position is flat on the exchange with no resting protection — reconciled as an external close at mark ${exitPrice} (estimated; no venue fill was found).`);
                await finalizeDeal(bot, deal, broker, { reason: 'external', exitPrice, nowMs });
                return { ok: true, closed: 'external' };
            }
        }
        // DCA-09: one safety rests at a time, so a gap through several levels
        // fills only the resting one. Catch up every crossed level now, in
        // order, at market with deterministic client IDs, recording actual
        // fill prices — the average moves as previewed instead of the ladder
        // silently missing levels on a rebound.
        if (running && deal.status === 'active' && remaining > QTY_EPS && !deal.pendingSafety && !protectionMissing(bot, deal)) {
            const maxSafetyLevels = Math.max(0, Math.round(num(bot.maxSafetyOrders, 0)));
            let level = Math.max(Number(deal.safetyOrdersFilled) || 0, Number(deal.safetySkippedLevel) || 0) + 1;
            if (level <= maxSafetyLevels) {
                const plan = computeSafetyPlan(bot, deal.baseOrderPrice);
                let mark = 0;
                try { mark = num(await broker.getPrice(bot.symbol), 0); } catch (_) { mark = 0; }
                let caughtUp = false;
                while (mark > 0 && level <= maxSafetyLevels) {
                    const target = plan.find((x) => x.level === level);
                    if (!target || !(target.triggerPrice > 0)) break;
                    const crossed = bot.direction === 'short' ? mark >= target.triggerPrice : mark <= target.triggerPrice;
                    if (!crossed) break;
                    const qty = roundQty(target.size / mark, filters);
                    if (!(qty > 0) || qty < num(filters.minQty, 0) || (num(filters.minNotional, 0) > 0 && qty * mark < num(filters.minNotional, 0))) {
                        deal.safetySkippedLevel = Math.max(Number(deal.safetySkippedLevel) || 0, level);
                        await addLog(bot, 'warn', `Safety order ${level} skipped during gap catch-up: size ${target.size} is below the exchange minimum at ${mark}.`);
                        level += 1; caughtUp = true; continue;
                    }
                    const clientId = dcaClientId(deal._id, `s${level}c`);
                    let res;
                    try {
                        res = await placeIdempotent(broker, bot.symbol, clientId, () => broker.placeMarket({
                            symbol: bot.symbol, side: entrySide(bot.direction), quantity: qty, reduceOnly: false,
                            quoteSize: target.size, clientOrderId: clientId, positionSide: positionSideFor(bot), ownerId: `dca:${deal._id}`,
                        }));
                    } catch (e) {
                        patch.lastError = `Safety order ${level} catch-up could not be placed: ${String(e.message || e).slice(0, 300)}`;
                        await logOnce('error', `Engine error: ${patch.lastError}`);
                        break;
                    }
                    const fillQty = num(res.executedQty, 0) || qty;
                    const fillPrice = num(res.avgPrice, 0) || num(res.price, 0) || mark;
                    deal.safetyOrders.push({ orderId: String(res.orderId || ''), price: fillPrice, qty: fillQty, filledAt: new Date(nowMs), level, commission: num(res.commission, 0) });
                    deal.fees = num(deal.fees, 0) + num(res.commission, 0);
                    mergeFeesByAsset(deal, res.commissionByAsset);
                    deal.safetyOrdersFilled = Math.max(num(deal.safetyOrdersFilled, 0), level);
                    recalcDeal(deal, bot);
                    caughtUp = true;
                    await addLog(bot, 'trade', `Safety order ${level}/${bot.maxSafetyOrders} caught up after a price gap: filled ${round8(fillQty)} @ ${fillPrice} (trigger ${target.triggerPrice}). New average entry ${deal.averageEntryPrice} · TP ${deal.takeProfitPrice}.`);
                    await notifyDca(bot, `DCA safety order ${level} filled: ${bot.symbol}`, `Gap catch-up filled ${round8(fillQty)} @ ${fillPrice}. New average ${deal.averageEntryPrice}.`, { event: 'safety_fill', level, dealId: String(deal._id) });
                    level += 1;
                }
                if (caughtUp) {
                    remaining = remainingQty(deal);
                    await saveDeal(deal);
                    // Re-size/re-price protection for the enlarged remainder.
                    // DCA-33: replace-before-cancel inside placeTp/SlOrder.
                    try { await placeTpOrder(bot, deal, broker, filters); } catch (e) { patch.lastError = `Take-profit could not be placed: ${String(e.message || e).slice(0, 300)}`; await logOnce('error', `Engine error: ${patch.lastError}`); }
                    try { await placeSlOrder(bot, deal, broker, filters); } catch (e) { patch.lastError = `Stop-loss could not be placed: ${String(e.message || e).slice(0, 300)}`; await logOnce('error', `Engine error: ${patch.lastError}`); }
                    await saveDeal(deal);
                }
            }
        }

        // ── Phase 5: self-heal missing protection / next safety for the remainder ──
        if (deal.status === 'active' && remaining > QTY_EPS) {
            let healed = false;
            // DCA-13: do not silently retry an invalid-price placement every poll.
            const blockedPlacement = deal.placementError && deal.placementError.key === placementKey(bot, deal, filters)
                ? deal.placementError : null;
            if (blockedPlacement) {
                patch.lastError = blockedPlacement.message;
                await logOnce('error', blockedPlacement.message);
            } else if (deal.placementError) { deal.placementError = null; await saveDeal(deal); }
            if (deal.protectionStale && !blockedPlacement && !deal.protectionDisabledByUser) {
                // TP/SL exist but are undersized after a safety settle during
                // pause/stop/close: replace them at the exact remainder.
                try {
                    await placeTpOrder(bot, deal, broker, filters);
                    await placeSlOrder(bot, deal, broker, filters);
                    deal.protectionStale = false;
                    healed = true;
                    await addLog(bot, 'info', `Protection re-sized to the remaining ${roundQty(remaining, filters)} ${bot.symbol} after safety settle.`);
                } catch (e) {
                    patch.lastError = `Protection re-size could not be placed: ${String(e.message || e).slice(0, 300)}`;
                    await logOnce('error', `Engine error: ${patch.lastError}`);
                }
            }
            if (!deal.tpOrderId && !blockedPlacement && !deal.protectionDisabledByUser) {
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
            if (!deal.slOrderId && Number(bot.stopLossPct) > 0 && !blockedPlacement && !deal.protectionDisabledByUser) {
                let slId = null;
                try { slId = await placeSlOrder(bot, deal, broker, filters); } catch (_) { slId = null; }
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
            if (running && (protectionMissing(bot, deal) || deal.protectionStale)) {
                const message = 'UNPROTECTED deal: take-profit/stop-loss protection is missing or undersized, so new safety entries are blocked until it is armed or the deal is closed.';
                await logOnce('error', message);
                if (!patch.lastError) patch.lastError = message;
            } else if (running && !deal.pendingSafety && nextLevel <= maxSafety && !blockedPlacement) {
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
        // DCA-28: persistent health — unprotected/degraded until resolved.
        if (deal.status === 'active' && remaining > QTY_EPS && (protectionMissing(bot, deal) || deal.protectionStale)) {
            await applyHealth(bot, patch, 'unprotected', patch.lastError || 'Take-profit/stop-loss protection is missing for the open deal.');
        } else if (patch.lastError) {
            await applyHealth(bot, patch, 'degraded', patch.lastError);
        } else if (deal.status === 'active') {
            await applyHealth(bot, patch, 'ok', '');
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
    // DCA-14: full-ladder affordability preflight on EVERY venue (was
    // demo-only). The bot never starts a ladder it cannot fund unless the
    // user explicitly enabled allowUnderfunded. Leverage itself is verified
    // (and failures abort) in openDeal via setLeverage [BOT-19].
    await assertLadderAffordable(bot, broker, price, 'to start this bot');
    const now = new Date();
    // DCA-10/11: a fresh run starts with a clean edge detector and no signal queued by a previous run.
    const patch = { status: 'running', startedAt: bot.startedAt || now, lastStartedAt: now, stoppedAt: null, lastError: '', triggerState: null, pendingSignal: null, activeSlot: activeSlotFor(bot) };
    try {
        await DcaBot.updateOne({ _id: bot._id }, { $set: patch });
    } catch (e) {
        // DCA-18: lost the concurrent-deploy race — the unique active slot
        // is the database guarantee behind assertNoConflict.
        if (e && e.code === 11000) throw new Error(`You already have an active DCA bot for ${bot.symbol} on this account. Stop or delete it before starting another.`);
        throw e;
    }
    Object.assign(bot, patch);
    await addLog(bot, 'info', `DCA bot started on ${bot.symbol} (${bot.direction}) — base ${bot.baseOrderSize} ${unit}, ${bot.maxSafetyOrders} safety orders, TP ${bot.takeProfitPct}%${Number(bot.stopLossPct) > 0 ? `, SL ${bot.stopLossPct}%` : ''}.`);
    // Open the first deal straight away (freshStart ignores a cooldown left over
    // from an earlier run; pause → resume does not pass freshStart).
    const result = await pollBotUnlocked(bot, Date.now(), { freshStart: true });
    const activeDeal = await DcaDeal.findOne({ dcaBotId: String(bot._id), status: 'active' }).lean();
    // DCA-30: explicit start outcome — waiting/cooldown are not failures, and a
    // first-poll failure keeps the bot (error state, logs, config) for retry
    // instead of deleting it.
    const outcome = result?.opened ? 'deal_opened'
        : result?.waiting ? 'waiting_trigger'
        : result?.cooldown ? 'cooldown'
        : result?.opening ? 'deal_opening'
        : activeDeal ? 'deal_opened' : 'error';
    if (result && result.ok === false) {
        if (activeDeal) {
            return { ok: true, outcome: 'deal_opened', bot: await DcaBot.findById(bot._id).lean(), activeDeal, warning: result.error };
        }
        await DcaBot.updateOne({ _id: bot._id }, { $set: { status: 'error', lastError: result.error || '' } });
        await applyHealth(bot, null, 'error', result.error || 'Start failed.');
        await addLog(bot, 'error', `Start failed: ${result.error || 'unknown error'} — bot kept in error state for inspection/retry.`);
        return { ok: false, outcome: 'error', error: result.error || 'Could not start the DCA bot.', bot: await DcaBot.findById(bot._id).lean(), activeDeal: null };
    }
    return { ok: true, outcome, reason: result?.detail || (result?.cooldown ? `Cooldown until ${new Date(result.nextDealAt).toISOString()}` : ''), nextDealAt: result?.nextDealAt || null, bot: await DcaBot.findById(bot._id).lean(), activeDeal };
}

function pauseBot(userId, botId) { return withDcaLock(botId, () => pauseBotUnlocked(userId, botId)); }
async function pauseBotUnlocked(userId, botId) {
    const bot = await DcaBot.findOne({ _id: botId, userId }).lean();
    if (!bot) throw new Error('DCA bot not found.');
    if (bot.status === 'stopped') throw new Error('Bot is stopped.');
    if (bot.status === 'paused') return { ok: true, bot };
    const deal = await DcaDeal.findOne({ dcaBotId: String(bot._id), status: 'active' });
    if (deal?.pendingSafety) {
        // Settle any fill + verified-cancel before pausing; on failure the
        // bot stays running with the safety order still tracked.
        const broker = await resolveBroker(bot);
        await settleAndCancelPendingSafety(bot, deal, broker, 'Pause');
    }
    await DcaBot.updateOne({ _id: bot._id }, { $set: { status: 'paused', triggerState: null } });
    await addLog(bot, 'info', 'DCA bot paused — pending safety order cancelled; take-profit / stop-loss stay resting.');
    return { ok: true, bot: await DcaBot.findById(bot._id).lean() };
}

function resumeBot(userId, botId) { return withDcaLock(botId, () => resumeBotUnlocked(userId, botId)); }
async function resumeBotUnlocked(userId, botId) {
    const bot = await DcaBot.findOne({ _id: botId, userId }).lean();
    if (!bot) throw new Error('DCA bot not found.');
    if (bot.status !== 'paused') throw new Error('Bot is not paused.');
    await DcaBot.updateOne({ _id: bot._id }, { $set: { status: 'running', lastError: '', triggerState: null, lastStartedAt: new Date() } });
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
    if (deal?.pendingSafety) {
        const broker = await resolveBroker(bot);
        await settleAndCancelPendingSafety(bot, deal, broker, 'Stop');
    }
    await DcaBot.updateOne({ _id: bot._id }, { $set: { status: 'stopped', stoppedAt: new Date(), activeSlot: null } });
    await addLog(bot, 'info', 'DCA bot stopped — pending safety order cancelled. Any open deal keeps its take-profit / stop-loss resting and monitored; use Close deal now to flatten it.');
    return { ok: true, bot: await DcaBot.findById(bot._id).lean() };
}

async function closeDealNowUnlocked(userId, botId) {
    const bot = await DcaBot.findOne({ _id: botId, userId }).lean();
    if (!bot) throw new Error('DCA bot not found.');
    const deal = await DcaDeal.findOne({ dcaBotId: String(bot._id), status: 'active' });
    if (!deal) throw new Error('No active deal to close.');
    const broker = await resolveBroker(bot);
    // Settle + cancel the pending safety first so its filled quantity is in
    // the ledger (and it cannot fill after the close and reopen a naked
    // position). Throws with state kept when cancellation is unproven.
    if (deal.pendingSafety) await settleAndCancelPendingSafety(bot, deal, broker, 'Manual close');
    let remaining = remainingQty(deal);
    if (!(remaining > QTY_EPS)) {
        const fin = await finalizeDeal(bot, deal, broker, { reason: 'manual', exitPrice: deal.exitPrice, nowMs: Date.now() });
        if (fin.status === 'active') return { ok: true, partial: true, deal: await DcaDeal.findById(deal._id).lean(), warning: `A safety fill settled during close left ${round8(remainingQty(fin))} ${bot.symbol} open and protected.` };
        return { ok: true, deal: await DcaDeal.findById(deal._id).lean() };
    }
    let pos;
    try { pos = await broker.getPosition(bot.symbol, `dca:${deal._id}`); } catch (e) {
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
            const manualClientId = dcaClientId(deal._id, 'm', Math.round(num(deal.closedQty, 0) * 1e8));
            res = await placeIdempotent(broker, bot.symbol, manualClientId, () => broker.placeMarket({ symbol: bot.symbol, side: exitSide(bot.direction), quantity: exitQty, reduceOnly: true, clientOrderId: manualClientId, positionSide: positionSideFor(bot), ownerId: `dca:${deal._id}` }));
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
        // DCA-33: replace-before-cancel inside placeTp/SlOrder.
        try { await placeTpOrder(bot, deal, broker, filters); } catch (e) { await addLog(bot, 'warn', `Take-profit could not be re-placed after partial close (${e.message}); retrying on the next poll.`); }
        try { await placeSlOrder(bot, deal, broker, filters); } catch (e) { await addLog(bot, 'warn', `Stop-loss could not be re-placed after partial close (${e.message}); retrying on the next poll.`); }
        await saveDeal(deal);
        await addLog(bot, 'trade', `Manual close filled ${round8(r.qty)} ${bot.symbol} @ ${exitPrice}; ${round8(remaining)} still open and re-protected at avg ${deal.averageEntryPrice}.`);
        return { ok: true, partial: true, deal: await DcaDeal.findById(deal._id).lean(), warning: `Only ${round8(r.qty)} ${bot.symbol} could be closed; ${round8(remaining)} is still open and protected.` };
    }
    // DCA-17: nothing is open on the exchange — the deal was closed or
    // liquidated externally. Reconcile from venue order fills first; only a
    // deal that never filled may be marked cancelled.
    const everFilled = num(deal.baseOrderQty, 0) > 0 || (deal.safetyOrders || []).length > 0 || num(deal.closedQty, 0) > 0;
    if (!everFilled) {
        if (deal.pendingSafety?.orderId) await cancelQuiet(broker, bot.symbol, deal.pendingSafety.orderId);
        deal.pendingSafety = null;
        if (deal.tpOrderId) await cancelQuiet(broker, bot.symbol, deal.tpOrderId);
        if (deal.slOrderId) await cancelQuiet(broker, bot.symbol, deal.slOrderId);
        deal.tpOrderId = ''; deal.slOrderId = '';
        deal.status = 'cancelled'; deal.closeReason = 'manual'; deal.closedAt = new Date();
        await saveDeal(deal);
        await addLog(bot, 'trade', 'Active deal cancelled manually — no fill ever occurred and no open position was found.');
        return { ok: true, deal: await DcaDeal.findById(deal._id).lean() };
    }
    let venueReason = '';
    let venueExitPrice = 0;
    for (const [reason, orderId, recKey] of [['TP', deal.tpOrderId, 'tpRecordedQty'], ['SL', deal.slOrderId, 'slRecordedQty']]) {
        if (!orderId || remainingQty(deal) <= QTY_EPS) continue;
        try {
            const { order: o, missing } = await readOrder(broker, bot.symbol, orderId);
            if (missing || !o) continue;
            const inc = Math.max(0, num(o.executedQty, 0) - num(deal[recKey], 0));
            if (inc > QTY_EPS) {
                venueExitPrice = num(o.avgPrice, 0) || num(o.price, 0) || venueExitPrice;
                recordExitFill(deal, { reason, exitPrice: venueExitPrice, exitQty: inc, commission: num(o.commission, 0), orderId, nowMs: Date.now() });
                mergeFeesByAsset(deal, o.commissionByAsset);
                venueReason = reason;
            }
        } catch (_) { /* fall through to estimated external close */ }
    }
    if (remainingQty(deal) > QTY_EPS) {
        const mark = await broker.getPrice(bot.symbol).catch(() => 0);
        venueExitPrice = num(mark, 0) || venueExitPrice || num(deal.averageEntryPrice, 0);
        recordExitFill(deal, { reason: 'external', exitPrice: venueExitPrice, exitQty: remainingQty(deal), commission: 0, nowMs: Date.now() });
        deal.exitEstimated = true;
        venueReason = venueReason || 'external';
        await addLog(bot, 'warn', `No venue exit fill found for the remaining quantity — reconciled as an external close at mark ${venueExitPrice} (estimated).`);
    }
    await finalizeDeal(bot, deal, broker, { reason: venueReason || 'external', exitPrice: venueExitPrice || deal.exitPrice, nowMs: Date.now() });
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
            await DcaBot.updateOne({ _id: bot._id }, { $set: { status: 'stopped', stoppedAt: new Date(), activeSlot: null } });
            report.stopped += 1;
        });
    }
    return report;
}

// DCA-50: orphan sweep — any resting order carrying a DCA client-ID prefix
// whose deal is not active/opening is cancelled (verified) or alerted.
const orphanSweepAt = new Map();
async function sweepOrphanOrders(bot, broker, nowMs = Date.now(), { force = false } = {}) {
    const key = String(bot._id);
    if (!force && nowMs - (orphanSweepAt.get(key) || 0) < 5 * 60 * 1000) return { swept: 0, orphans: [] };
    orphanSweepAt.set(key, nowMs);
    if (!broker || typeof broker.getOpenOrders !== 'function') return { swept: 0, orphans: [] };
    let open = [];
    try { open = await broker.getOpenOrders(bot.symbol); } catch (_) { return { swept: 0, orphans: [] }; }
    const active = await DcaDeal.find({ dcaBotId: String(bot._id), status: { $in: ['active', 'opening'] } }).lean();
    const liveIds = new Set();
    for (const deal of active) {
        for (const oid of [deal.pendingSafety?.orderId, deal.tpOrderId, deal.slOrderId]) if (oid) liveIds.add(String(oid));
    }
    const orphans = [];
    let swept = 0;
    for (const order of open || []) {
        const cid = String(order.clientOrderId || order.clientId || '');
        const oid = String(order.orderId || '');
        if (!oid || liveIds.has(oid)) continue;
        if (!cid.startsWith('dca-')) continue;
        const gone = await cancelVerified(broker, bot.symbol, oid);
        if (gone) swept += 1; else orphans.push(oid);
    }
    if (swept || orphans.length) {
        await addLog(bot, orphans.length ? 'error' : 'warn', `Orphan sweep: cancelled ${swept} leftover DCA order(s)${orphans.length ? `; ${orphans.length} could not be verified cancelled (${orphans.join(', ')})` : ''}.`);
        if (orphans.length) await notifyDca(bot, `DCA orphan orders remain: ${bot.symbol}`, `Orders ${orphans.join(', ')} could not be cancelled. Check the venue manually.`, { event: 'orphan_orders', orderIds: orphans }).catch(() => {});
    }
    return { swept, orphans };
}

// DCA-34: explicit user protection toggle. Disabling cancels TP/SL
// (verified) and self-heal respects the flag; enabling re-arms.
async function setProtectionDisabled(userId, botId, disabled) {
    return withDcaLock(botId, async () => {
        const bot = await DcaBot.findOne({ _id: botId, userId }).lean();
        if (!bot) throw new Error('DCA bot not found.');
        const deal = await DcaDeal.findOne({ dcaBotId: String(bot._id), status: 'active' });
        if (!deal) throw new Error('No active deal.');
        const broker = await resolveBroker(bot);
        if (disabled) {
            for (const oid of [deal.tpOrderId, deal.slOrderId]) {
                if (oid && !(await cancelVerified(broker, bot.symbol, oid))) throw new Error(`Could not verify cancellation of protection order ${oid}; protection state unchanged.`);
            }
            deal.tpOrderId = ''; deal.slOrderId = ''; deal.tpClientId = ''; deal.slClientId = '';
            deal.protectionDisabledByUser = true;
            await saveDeal(deal);
            await addLog(bot, 'warn', 'Take-profit/stop-loss protection removed by user — self-heal will NOT re-arm it until protection is re-enabled.');
            await applyHealth(bot, null, 'degraded', 'Protection off by user (TP/SL removed and will not be re-armed).').catch(() => {});
        } else {
            deal.protectionDisabledByUser = false;
            await saveDeal(deal);
            const filters = await broker.getFilters(bot.symbol);
            try { await placeTpOrder(bot, deal, broker, filters); } catch (e) { await addLog(bot, 'error', `Could not re-arm take-profit: ${e.message}`); }
            try { await placeSlOrder(bot, deal, broker, filters); } catch (e) { await addLog(bot, 'error', `Could not re-arm stop-loss: ${e.message}`); }
            await saveDeal(deal);
            await addLog(bot, 'info', 'Take-profit/stop-loss protection re-enabled by user.');
        }
        return { ok: true, protectionDisabledByUser: !!deal.protectionDisabledByUser, deal: await DcaDeal.findById(deal._id).lean() };
    });
}

// ── polling loop ─────────────────────────────────────────────────────────────
// DCA-18: leader election — only one backend instance polls DCA bots.
// Renewed every pollAll; a crashed leader's lock expires. When Mongo is not
// connected (unit tests) polling proceeds in-process as before.
async function acquireLeaderLock(nowMs = Date.now(), lockModel = EngineLock, force = false) {
    if (!force && (!mongoose.connection || mongoose.connection.readyState !== 1)) return true;
    try {
        const doc = await lockModel.findOneAndUpdate(
            { key: 'dca-engine', $or: [{ expiresAt: { $lt: new Date(nowMs) } }, { expiresAt: null }, { owner: INSTANCE_ID }] },
            { $set: { key: 'dca-engine', owner: INSTANCE_ID, expiresAt: new Date(nowMs + 30000) } },
            { upsert: true, new: true },
        ).lean();
        return Boolean(doc && doc.owner === INSTANCE_ID);
    } catch (e) {
        if (e && e.code === 11000) return false; // another instance holds it
        return false; // fail closed: do not double-poll on lock errors
    }
}
async function pollAll(opts = {}) {
    if (polling) return;
    if (!(await acquireLeaderLock())) return;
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
        // Perf: bounded concurrency (16) instead of launching every bot at
        // once; per-bot timeout/in-flight semantics below are unchanged.
        let botCursor = 0;
        const runBot = async (bot) => {
            const id = String(bot._id);
            if (activeBots.has(id)) return;
            activeBots.add(id);
            let settled = false;
            const pollPromise = Promise.resolve()
                .then(() => pollBot(bot, Date.now()))
                .catch((e) => { console.warn(`[dcaBot] ${id}: ${e?.message || e}`); return { ok: false, error: e?.message }; })
                .finally(() => { settled = true; activeBots.delete(id); });
            try {
                // DCA-50: throttled orphan sweep alongside polling.
                resolveBroker(bot).then((b) => sweepOrphanOrders(bot, b)).catch(() => {});
                await withPollTimeout(pollPromise, timeoutMs, `DCA poll ${id}`);
            } catch (e) {
                if (!settled && /timed out after/.test(String(e?.message || ''))) {
                    console.warn(`[dcaBot] ${id}: ${e.message} — other bots keep running`);
                    try { await addLog(bot, 'warn', `Poll for ${bot.symbol} is taking longer than ${Math.round(timeoutMs / 1000)}s — other bots keep running; this bot is skipped until its poll finishes.`); } catch (_) {}
                }
            }
        };
        const botWorker = async () => {
            while (botCursor < bots.length) {
                const bot = bots[botCursor];
                botCursor += 1;
                await runBot(bot);
            }
        };
        await Promise.allSettled(Array.from({ length: Math.min(16, bots.length) }, () => botWorker()));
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
    setIO, setBrokerFactory, setTriggerCandlesFetcher, setTriggerEvaluator, setNotifier, evaluateEntryTrigger,
    startEngine, stopEngine, resumeActiveBots,
    startBot, pauseBot, resumeBot, stopBot, closeDealNow, deleteBot, pollBot, pollAll, openDeal, addLog, assertNoConflict, setProtectionDisabled, sweepOrphanOrders,
    withBotLock: withDcaLock, cancelAllForUser,
    takeProfitPrice, stopLossPrice, weightedAverage, recalcDeal,
    __test: {
        computeSafetyPlan, previewDca, averageEntry: weightedAverage, takeProfitPrice, stopLossPrice, recalcDeal,
        closeDealInternal, placeSafetyOrder, placeTpOrder, placeSlOrder, protectionMissing, roundPrice, roundPriceDir, roundQty, pollBot, pollBotUnlocked, readOrder, isMissingOrderError, pollAll,
        feeRateFor, ladderAffordability, activeSlotFor, detectDuplicateDeals, acquireLeaderLock, applyHealth, saveDeal, finalizeDeal, cancelVerified, sweepOrphanOrders, setProtectionDisabled,
        activeBots, dcaPollTimeoutMs,
    },
};
