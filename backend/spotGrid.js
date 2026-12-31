'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Spot Grid engine (Altrady-style) — Binance Spot, long-only, no leverage.
//
// A grid of N price levels between lowerPrice and upperPrice (arithmetic or
// geometric). At start the investment is split between a base inventory
// (funding the sell orders above price) and quote cash (funding the buys
// below price). The share of base follows the fraction of grid steps sitting
// below the starting price — the same split Altrady shows under "Estimated
// initial allocation".
//
//   • Buy below price fills  → its base (net of fee) is attached to a sell
//                              one level up (existing sell orders at that
//                              level are merged and replaced).
//   • Sell above price fills → the attached lot is sold, a buy is placed one
//                              level down for the same quantity.
//   • Take profit / stop loss → closes the whole grid at market (or keeps the
//                              base / cancels orders, per behaviour setting).
//   • Auto-close              → force closes after N hours.
//   • Auto top-up for fees    → buys a little extra base at market when fees
//                              left a sell order short.
//   • Trailing up/down        → shifts the ladder when price leaves the range.
//
// Models: GridBot, GridLevel (one resting order per level; a sell level also
// carries the weighted-average cost of every lot attached to it), GridFill
// (completed buy→sell cycles), BotLog.
// ─────────────────────────────────────────────────────────────────────────────

const { GridBot, GridLevel, GridFill, BotLog, DcaBot } = require('./models');
const brokerLib = require('./botBroker');
const gridSlot = require('./utils/gridSlot');
const { recordGridFill } = require('./utils/gridFillRecord');

let _io = null;
let brokerOverride = null;
const activeBots = new Set();
// Per-bot async mutex: poll, start, pause, resume, stop and delete for the same
// spot grid are serialized so a poll can never place orders after a stop/pause.
const spotLocks = new Map();
function withSpotLock(botId, fn) {
    const key = String(botId || '');
    const prev = spotLocks.get(key) || Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    const tail = run.catch(() => {});
    spotLocks.set(key, tail);
    tail.finally(() => { if (spotLocks.get(key) === tail) spotLocks.delete(key); });
    return run;
}

function setIO(io) { _io = io; }
function setBrokerFactory(fn) { brokerOverride = fn || null; }
const num = (v, f = 0) => { const n = Number(v); return Number.isFinite(n) ? n : f; };
const r8 = (v) => Number(Number(v).toFixed(8));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const round8 = r8;

// ── pure math ────────────────────────────────────────────────────────────────
function computeSpotLevels({ lowerPrice, upperPrice, gridCount, gridMode }) {
    const lower = num(lowerPrice, 0); const upper = num(upperPrice, 0);
    const n = Math.round(num(gridCount, 15));
    if (!(lower > 0) || !(upper > lower)) throw new Error('Grid range is invalid: lower price must be positive and below upper price.');
    if (!(n >= 2 && n <= 100)) throw new Error('Grid quantity must be between 2 and 100.');
    const out = [];
    if (gridMode === 'geometric') {
        const ratio = Math.pow(upper / lower, 1 / n);
        for (let i = 0; i <= n; i += 1) out.push(lower * Math.pow(ratio, i));
    } else {
        const step = (upper - lower) / n;
        for (let i = 0; i <= n; i += 1) out.push(lower + i * step);
    }
    out[0] = lower; out[n] = upper;
    return out;
}

// Profit of one grid step, percent, after both sides' taker fees. Altrady
// divides the geometric ratio by N (not N−1) for this figure (3.141% gross
// spacing on 15 grids shows as 2.73% after 0.1% × 2 fees).
function profitPerStepAfterFeesPct({ lowerPrice, upperPrice, gridCount, gridMode, feeRate = 0.001 }) {
    const lower = num(lowerPrice, 0); const upper = num(upperPrice, 0); const n = Math.max(2, Math.round(num(gridCount, 15)));
    if (!(lower > 0) || !(upper > lower)) return 0;
    let gross;
    if (gridMode === 'geometric') gross = (Math.pow(upper / lower, 1 / n) - 1) * 100;
    else gross = (((upper - lower) / n) / ((upper + lower) / 2)) * 100;
    return Math.max(0, gross - num(feeRate, 0.001) * 200);
}

function defaultTakeProfitStopLoss({ lowerPrice, upperPrice, price, tickSize = 0 }) {
    const p = num(price, 0); const offset = p * 0.025;
    const round = (v) => {
        if (!(tickSize > 0)) return Number(v.toPrecision(10));
        return Number((Math.round(v / tickSize) * tickSize).toFixed(10));
    };
    return { takeProfitPrice: round(num(upperPrice, 0) + offset), stopLossPrice: round(Math.max(0, num(lowerPrice, 0) - offset)) };
}

function allocationFor({ lowerPrice, upperPrice, gridCount, gridMode, investmentAmount, currentPrice, feeRate = 0.001 }) {
    const rawLevels = computeSpotLevels({ lowerPrice, upperPrice, gridCount, gridMode });
    const N = Math.max(2, Math.round(num(gridCount, 15)));
    const px = num(currentPrice, 0); const investment = Math.max(0, num(investmentAmount, 0));
    const lower = num(lowerPrice, 0); const upper = num(upperPrice, 0);
    const geo = gridMode === 'geometric'; const ratio = geo && lower > 0 ? Math.pow(upper / lower, 1 / N) : 1;
    const arithStep = (upper - lower) / N;
    // Altrady skips the grid level that sits inside half a step of the live price.
    let levels = rawLevels.filter((p, i) => {
        if (px <= lower && i === 0) return true;
        if (px >= upper && i === rawLevels.length - 1) return true;
        const step = geo ? Math.abs(p * (1 - 1 / ratio)) : Math.abs(arithStep);
        const half = step / 2;
        const diff = Math.abs(px - p);
        if (diff < half - 1e-12) return false;
        if (Math.abs(diff - half) <= 1e-12 && p < px) return false;
        return true;
    });
    if (levels.length < 2) levels = rawLevels;
    const buyLevels = levels.filter((p) => p < px);
    const sellLevels = levels.filter((p) => p >= px);
    const buys = buyLevels.length; const sells = sellLevels.length;
    const fee = clamp(num(feeRate, 0.001), 0, 0.1);
    const feeFactor = Math.min(N * fee * 2, 0.25);
    const sumBuyLevels = buyLevels.reduce((s, p) => s + p, 0);
    // One equal base quantity per order, sized so all buy levels plus the
    // initial market buy for the sell levels (and its fee buffer) fit the investment.
    const denom = Math.max(1e-12, sumBuyLevels + px * (sells + feeFactor));
    const orderQty = investment > 0 && px > 0 ? investment / denom : 0;
    const initialBuyQty = orderQty * (sells + feeFactor);
    const baseBudget = initialBuyQty * px;
    const quoteBudget = Math.max(0, investment - baseBudget);
    const baseFraction = investment > 0 ? baseBudget / investment : 0;
    const minBuyNotional = buys > 0 ? orderQty * Math.min(...buyLevels) : 0;
    return {
        levels, rawLevels, buys, sells, orderQty,
        rawBaseFraction: baseFraction, baseFraction,
        baseBudget, quoteBudget,
        baseQty: initialBuyQty,
        perBuyQuote: buys > 0 ? orderQty * (sumBuyLevels / buys) : 0,
        perSellQty: orderQty,
        minBuyNotional, feeReservationFactor: feeFactor,
    };
}

function previewSpotGrid(cfg, currentPrice, filters = {}) {
    const price = num(currentPrice, 0);
    const tickSize = num(filters.tickSize, 0);
    const round = (v) => (tickSize > 0 ? Number((Math.round(v / tickSize) * tickSize).toFixed(10)) : v);
    const alloc = allocationFor({ ...cfg, currentPrice: price });
    const levels = alloc.levels.map((p, i) => ({
        levelIndex: i, price: round(p), rawPrice: p,
        side: p < price ? 'buy' : 'sell',
        qty: alloc.orderQty,
        value: alloc.orderQty * p,
    }));
    const profitPct = profitPerStepAfterFeesPct(cfg);
    const minInvestment = Math.max(0, num(cfg.gridCount, 15)) * Math.max(0, num(filters.minNotional, 5));
    return {
        levels, gridCount: Math.round(num(cfg.gridCount, 15)), buys: alloc.buys, sells: alloc.sells,
        profitPerStepPct: profitPct, perStepAfterFeesLabel: `${profitPct.toFixed(2)}% per step after fees`,
        baseFraction: alloc.baseFraction * 100, baseAllocationPct: alloc.baseFraction * 100,
        quoteAllocationPct: 100 - alloc.baseFraction * 100,
        baseBudget: alloc.baseBudget, quoteBudget: alloc.quoteBudget, baseQty: alloc.baseQty, initialBuyQty: alloc.baseQty,
        orderQty: alloc.orderQty, perBuyQuote: alloc.perBuyQuote, perSellQty: alloc.perSellQty, minBuyNotional: alloc.minBuyNotional,
        minInvestment, currentPrice: price,
        inRange: price > num(cfg.lowerPrice, 0) && price < num(cfg.upperPrice, 0),
    };
}

// ── persistence helpers ──────────────────────────────────────────────────────
function strip(doc) {
    const o = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
    delete o._id; delete o.__v; delete o.createdAt; delete o.updatedAt;
    return o;
}
async function saveLevel(level) {
    const o = strip(level); delete o._id;
    await GridLevel.updateOne({ _id: level._id }, { $set: o });
}
async function saveBot(bot, patch) { await GridBot.updateOne({ _id: bot._id }, { $set: patch || strip(bot) }); }
// Append an entry (buy) event so the detail chart can draw green entry arrows
// immediately, before the paired sell closes a GridFill cycle.
function recordEntryFill(bot, entry) {
    const list = Array.isArray(bot.entryFills) ? bot.entryFills : [];
    list.push(entry);
    if (list.length > 500) list.splice(0, list.length - 500);
    bot.entryFills = list;
}

async function addLog(bot, levelType, message) {
    try { await BotLog.create({ userId: bot.userId, strategyId: null, botType: 'grid', botId: String(bot._id), level: levelType, message }); } catch (_) {}
    if (_io) { try { _io.to(String(bot.userId)).emit('strategy:log', { level: levelType, message, timestamp: Date.now(), botType: 'grid', botId: String(bot._id) }); } catch (_) {} }
}

async function resolveBroker(bot) {
    if (brokerOverride) return brokerOverride(bot);
    return brokerLib.getSpotBroker(bot.userId, bot.exchangeAccount);
}

const roundPrice = (price, filters) => Number((filters.tickPrice ? filters.tickPrice(price) : price));
const tickRound = (price, filters) => {
    const tick = num(filters.tickSize, 0);
    if (!(tick > 0)) return Number(Number(price).toPrecision(10));
    const dec = Math.max(0, Math.round(-Math.log10(tick)));
    return Number((Math.round(price / tick) * tick).toFixed(Math.min(12, dec)));
};
const stepFloor = (qty, filters) => {
    const step = num(filters.stepSize, 0);
    if (!(step > 0)) return Number(qty);
    const dec = Math.max(0, Math.round(-Math.log10(step)));
    return Number((Math.floor((qty + 1e-12) / step) * step).toFixed(Math.min(12, dec)));
};

const isTerminal = (s) => brokerLib.isTerminalStatus(s);

function clearResting(level, keepLot = false) {
    level.side = ''; level.orderId = null; level.qty = 0; level.sourceLevel = null;
    level.status = 'empty';
    if (!keepLot) { level.lotQty = 0; level.lotPrice = 0; level.lotAt = null; }
}
function clearLot(level) { level.lotQty = 0; level.lotPrice = 0; level.lotAt = null; }

function inventoryFromLevels(levels) {
    let qty = 0; let cost = 0;
    for (const l of levels) { const q = num(l.lotQty, 0); if (q > 0) { qty += q; cost += q * num(l.lotPrice, 0); } }
    return { qty, cost, avg: qty > 0 ? cost / qty : 0 };
}

// Compute live stats from a bot document + levels + price.
function statsFor(bot, levels, price) {
    const inv = inventoryFromLevels(levels || []);
    const px = num(price, 0);
    const floating = px > 0 ? inv.qty * (px - inv.avg) : 0;
    // Fees on open inventory are already embedded in the lot cost.
    const realized = num(bot.realizedProfit, 0);
    const gridProfit = realized;
    const netPnl = gridProfit + floating;
    const invested = num(bot.investmentAmount, 0);
    const buys = (levels || []).filter((l) => l.orderId && l.side === 'buy').length;
    const sells = (levels || []).filter((l) => l.orderId && l.side === 'sell').length;
    return {
        price: px, inventoryQty: inv.qty, inventoryCost: inv.cost, avgCost: inv.avg,
        floatingPnl: floating, realizedProfit: realized, gridProfit, netPnl,
        netPnlPct: invested > 0 ? (netPnl / invested) * 100 : 0,
        invested, currentValue: invested + netPnl,
        feesPaid: num(bot.totalFees, 0), cycles: num(bot.completedCycles, 0),
        buysOpen: buys, sellsOpen: sells, orders: buys + sells,
        buysTotal: num(bot.buysCount, 0), sellsTotal: num(bot.sellsCount, 0),
    };
}

async function maybeRecordPnl(bot, levels, price, nowMs, force = false) {
    const hist = Array.isArray(bot.pnlHistory) ? bot.pnlHistory : [];
    const st = statsFor(bot, levels, price);
    const last = hist[hist.length - 1];
    const lastAt = last ? num(last.t, 0) : 0;
    if (!force && lastAt && nowMs - lastAt < 60000) return;
    hist.push({ t: nowMs, v: r8(st.netPnl) });
    // Compact history without losing the daily picture: keep the latest 720 raw
    // points (last 12h at 1/min) and collapse older points to the last value of
    // each local calendar day, so the Daily PnL chart keeps old days too.
    if (hist.length > 780) {
        const recent = hist.slice(-720);
        const older = hist.slice(0, hist.length - 720);
        const byDay = new Map();
        for (const p of older) {
            const d = new Date(p.t);
            byDay.set(`${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`, p);
        }
        hist.length = 0; hist.push(...byDay.values(), ...recent);
    }
    if (hist.length > 5000) hist.splice(0, hist.length - 5000);
    bot.pnlHistory = hist;
}

// Refuse a second active grid on the same market + account for the same user.
// DCA-03: covers every grid (spot + classic, including an error-state bot whose live
// orders may remain) and active DCA bots on that account+symbol.
async function assertNoConflict(userId, symbol, exchangeAccount, excludeId = null) {
    const account = String(exchangeAccount || 'binance:mainnet');
    const sym = String(symbol || '').toUpperCase();
    const query = {
        userId: String(userId), symbol: sym,
        exchangeAccount: account, status: { $in: ['starting', 'running', 'paused', 'error'] },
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

// ── order placement ──────────────────────────────────────────────────────────
// GRID-04: cancel a resting level order. A failure is NOT swallowed and the level
// state is NOT cleared — the order id stays on the level so the engine keeps
// tracking it (and retries); callers decide whether to abort the operation.
async function cancelResting(broker, bot, level, keepLot = true) {
    if (level.orderId) {
        try {
            const res = await broker.cancelOrder(bot.symbol, level.orderId);
            if (res && res.ok === false && !res.gone) throw new Error(`cancel rejected for order ${level.orderId}`);
        } catch (error) {
            const message = `Could not cancel order ${level.orderId} on ${bot.symbol}: ${error.message || error} — order state kept, will retry.`;
            await addLog(bot, 'warn', message).catch(() => {});
            return { ok: false, orderId: level.orderId, error: String(error.message || error) };
        }
    }
    clearResting(level, keepLot);
    return { ok: true };
}

// Deterministic client order ID per spot-grid bot/level/side/generation [GRID-03].
function nextSpotClientId(bot, level, side) {
    level.orderSeq = (Number(level.orderSeq) || 0) + 1;
    return `sgrid-${String(bot._id)}-L${level.levelIndex}-${side === 'buy' ? 'b' : 's'}-${level.orderSeq}`.slice(0, 36);
}
async function placeSpotLimitIdempotent(broker, symbol, clientId, params) {
    try { return await broker.placeLimit({ ...params, clientOrderId: clientId }); } catch (error) {
        if (clientId && typeof broker.getOrderByClientId === 'function') {
            try { const existing = await broker.getOrderByClientId(symbol, clientId); if (existing && existing.orderId) return existing; } catch (_) { /* keep original error */ }
        }
        throw error;
    }
}

async function placeBuy(bot, level, qty, broker, filters) {
    const q = stepFloor(qty, filters);
    if (!(q > 0)) throw new Error(`Grid buy at ${level.price} is below the exchange lot size.`);
    const clientId = nextSpotClientId(bot, level, 'buy');
    // Persist intent BEFORE sending the order.
    level.side = 'buy'; level.orderId = null; level.clientId = clientId; level.qty = q; level.status = 'pending';
    level.sourceLevel = null;
    await saveLevel(level);
    let res;
    try {
        res = await placeSpotLimitIdempotent(broker, bot.symbol, clientId, { symbol: bot.symbol, side: 'buy', price: tickRound(level.price, filters), quantity: q });
    } catch (error) {
        if (typeof broker.getOrderByClientId !== 'function') { clearResting(level, true); level.clientId = ''; await saveLevel(level); }
        throw error;
    }
    level.orderId = String(res.orderId); level.qty = num(res.origQty, q) || q; level.status = 'pending';
    await saveLevel(level);
    return level;
}

// Ensure `needed` base is actually available before a sell order is placed.
// Fees on earlier buys are charged in base; Altrady's "Auto top-up for fees"
// buys the shortfall at market instead of letting the sell order bounce.
async function ensureBaseForSell(bot, broker, levels, target, needed, refPrice, filters, nowMs) {
    let need = stepFloor(needed, filters);
    if (!(need > 0)) return 0;
    let available = null;
    if (typeof broker.getBaseBalance === 'function') {
        try { available = num(await broker.getBaseBalance(bot.baseAsset || brokerLib.splitSpotSymbol(bot.symbol).base), 0); } catch (_) { available = null; }
    }
    if (available == null) return need;
    // GRID-31: only bot-owned (reserved) base may back this sell; manual or
    // other-bot base in the same wallet is never consumed.
    const reserved = num(bot.reservedBaseQty, 0);
    const owned = reserved > 0 ? Math.min(available, reserved) : available;
    const step = num(filters.stepSize, 0) || 1e-8;
    const shortfall = need - owned;
    if (shortfall > step * 0.5) {
        if (bot.autoTopUpFees) {
            // Buy enough gross base so that, after the fee, the shortfall is covered.
            const feeRate = clamp(num(bot.feeRate, 0.001), 0, 0.05);
            let gross = Math.ceil((shortfall / (1 - feeRate)) / step) * step;
            gross = stepFloor(gross + step, filters); // one extra step buffer for fee-on-buy rounding
            const px = num(refPrice, 0) || target.price;
            const res = await broker.placeMarket({ symbol: bot.symbol, side: 'buy', quantity: gross });
            const fillPx = num(res.avgPrice, px) || px;
            const exec = num(res.executedQty, gross) || gross;
            const fee = fillPx * exec * feeRate;
            const netExtra = exec * (1 - feeRate);
            // GRID-35: principal is not a fee. Lot grows by the net base bought,
            // cost basis is the weighted average incl. fee, totalFees grows by
            // the fee only, quote budget falls by principal + fee.
            const priorQty = num(target.lotQty, 0);
            const newQty = priorQty + netExtra;
            target.lotPrice = newQty > 0 ? (priorQty * num(target.lotPrice, 0) + exec * fillPx + fee) / newQty : fillPx;
            target.lotQty = r8(newQty);
            target.lotAt = new Date(nowMs);
            bot.totalFees = r8(num(bot.totalFees, 0) + fee);
            bot.quoteBudget = r8(Math.max(0, num(bot.quoteBudget, 0) - (exec * fillPx + fee)));
            bot.reservedBaseQty = r8(num(bot.reservedBaseQty, 0) + netExtra);
            bot.feeTopUps = num(bot.feeTopUps, 0) + 1;
            await addLog(bot, 'info', `Auto top-up for fees: bought ${r8(netExtra)} ${bot.baseAsset || 'base'} at ${fillPx} to cover a ${r8(shortfall)} shortfall.`);
            await saveLevel(target);
            return stepFloor(Math.min(target.lotQty, owned + netExtra), filters);
        }
        // No top-up: sell only bot-owned base; the residual lot stays recorded
        // (explicit pending exit), never silently shrunk away.
        const shrunk = stepFloor(owned, filters);
        await addLog(bot, 'warn', `Bot-owned base is ${r8(Math.max(0, shortfall))} ${bot.baseAsset || ''} short for the sell at ${target.price}. Selling ${shrunk}; residual lot stays recorded — enable Auto top-up for fees to cover this automatically.`);
        if (!(shrunk > 0)) { target.pendingExit = true; await saveLevel(target); return 0; }
        if (shrunk < num(target.lotQty, 0)) target.pendingExit = true;
        await saveLevel(target);
        return shrunk;
    }
    return need;
}

async function placeOrMergeSell(bot, target, broker, filters, levels, price, nowMs) {
    let qty = stepFloor(target.lotQty, filters);
    if (!(qty > 0)) { if (num(target.lotQty, 0) > 0) { target.pendingExit = true; await saveLevel(target); } return null; }
    // Cancel whatever was resting on the target level (an older, smaller sell).
    // GRID-33: a failed cancel aborts the merge; the original order/lot stays.
    if (target.orderId) {
        const r = await cancelResting(broker, bot, target, true);
        if (r && r.ok === false) throw new Error(`Could not cancel resting order ${r.orderId} at level ${target.levelIndex} to merge the sell; original order and lot kept.`);
    }
    qty = await ensureBaseForSell(bot, broker, levels, target, qty, price, filters, nowMs);
    qty = stepFloor(Math.min(qty, target.lotQty), filters);
    if (!(qty > 0)) { target.pendingExit = true; target.status = 'filled'; await saveLevel(target); return null; }
    // Lot quantity is NOT overwritten by the (possibly smaller) order quantity:
    // any residual stays recorded for the replacement sell after this fills.
    const px = tickRound(target.price, filters);
    const clientId = nextSpotClientId(bot, target, 'sell');
    target.side = 'sell'; target.orderId = null; target.clientId = clientId; target.qty = qty; target.status = 'pending';
    await saveLevel(target);
    let res;
    try {
        res = await placeSpotLimitIdempotent(broker, bot.symbol, clientId, { symbol: bot.symbol, side: 'sell', price: px, quantity: qty });
    } catch (error) {
        if (typeof broker.getOrderByClientId !== 'function') { target.orderId = null; target.clientId = ''; target.side = ''; target.status = 'filled'; await saveLevel(target); }
        throw error;
    }
    target.orderId = String(res.orderId); target.qty = num(res.origQty, qty) || qty; target.status = 'pending';
    if (qty >= stepFloor(target.lotQty, filters)) { target.pendingExit = false; target.pendingExitPolls = 0; }
    await saveLevel(target);
    return target;
}

async function placeOrMergeBuy(bot, target, qty, broker, filters) {
    let q = stepFloor(qty, filters);
    if (!(q > 0)) return null;
    if (target.orderId) {
        const r = await cancelResting(broker, bot, target, true);
        if (r && r.ok === false) throw new Error(`Could not cancel resting order ${r.orderId} at level ${target.levelIndex} to merge the buy; original order and lot kept.`);
    }
    const px = tickRound(target.price, filters);
    const clientId = nextSpotClientId(bot, target, 'buy');
    target.side = 'buy'; target.orderId = null; target.clientId = clientId; target.qty = q; target.status = 'pending';
    // GRID-33: a lot held on this level is preserved (pending exit), never zeroed.
    if (num(target.lotQty, 0) > 0) target.pendingExit = true;
    target.sourceLevel = null;
    await saveLevel(target);
    let res;
    try {
        res = await placeSpotLimitIdempotent(broker, bot.symbol, clientId, { symbol: bot.symbol, side: 'buy', price: px, quantity: q });
    } catch (error) {
        if (typeof broker.getOrderByClientId !== 'function') { clearResting(target, true); target.clientId = ''; await saveLevel(target); }
        throw error;
    }
    target.orderId = String(res.orderId); target.qty = num(res.origQty, q) || q; target.status = 'pending';
    await saveLevel(target);
    return target;
}

// ── start / init ─────────────────────────────────────────────────────────────
function validateSpotSetup(bot, filters, price) {
    if (!(price > 0)) throw new Error(`No market price for ${bot.symbol}.`);
    if (!(num(bot.lowerPrice) > 0) || !(num(bot.upperPrice) > num(bot.lowerPrice))) throw new Error('Grid range is invalid: lower price must be below upper price.');
    if (!(price > num(bot.lowerPrice) && price < num(bot.upperPrice))) throw new Error(`Current ${bot.symbol} price ${price} is outside the grid range ${bot.lowerPrice}–${bot.upperPrice}. Widen the range so it covers the market.`);
    if (!(num(bot.gridCount) >= 2 && num(bot.gridCount) <= 100)) throw new Error('Grid quantity must be between 2 and 100.');
    if (bot.takeProfitEnabled && !(num(bot.takeProfitPrice) > num(bot.upperPrice))) throw new Error('Take profit price must be higher than the upper price.');
    if (bot.stopLossEnabled && !(num(bot.stopLossPrice) > 0 && num(bot.stopLossPrice) < num(bot.lowerPrice))) throw new Error('Stop loss price must be lower than the lower price.');
    if (!(num(bot.investmentAmount) > 0)) throw new Error('Investment amount must be greater than 0.');
    const minNotional = num(filters.minNotional, 0);
    const minInvestment = num(bot.gridCount) * minNotional;
    if (minNotional > 0 && num(bot.investmentAmount) < minInvestment - 1e-9) {
        throw new Error(`Investment below minimum: this grid needs at least ${minInvestment.toFixed(2)} USDT with ${Math.round(num(bot.gridCount))} grids, but your investment is ${num(bot.investmentAmount).toFixed(2)} USDT.`);
    }
    const alloc = allocationFor({ ...bot, currentPrice: price });
    const orderQty = stepFloor(alloc.orderQty, filters);
    if (!(orderQty > 0) && alloc.buys > 0) throw new Error('Investment is too small for the exchange lot size on this grid.');
    // GRID-41: validate FINAL floored quantities on BOTH sides (buy levels
    // and the sell levels the initial base will back) — pre-floor notional
    // passing does not mean the resting order passes, and a sell rejection
    // must surface before the initial market buy, not after it.
    const buyPrices = alloc.levels.filter((p) => p < price).map((p) => tickRound(p, filters));
    const sellPrices = alloc.levels.filter((p) => p >= price).map((p) => tickRound(p, filters));
    const perSellQty = sellPrices.length ? stepFloor((alloc.baseQty || 0) / sellPrices.length, filters) : 0;
    for (const [side, prices, qty] of [['buy', buyPrices, orderQty], ['sell', sellPrices, perSellQty]]) {
        for (const px of prices) {
            if (num(filters.minPrice, 0) > 0 && px < num(filters.minPrice, 0)) throw new Error(`Grid ${side} level price ${px} is below the minimum price ${filters.minPrice} on ${bot.symbol}.`);
            if (num(filters.maxPrice, 0) > 0 && px > num(filters.maxPrice, 0)) throw new Error(`Grid ${side} level price ${px} exceeds the maximum price ${filters.maxPrice} on ${bot.symbol}.`);
            if (!(qty > 0)) throw new Error(`Grid ${side} quantity rounds to zero at level ${px} on ${bot.symbol}; increase the investment or reduce the grid quantity.`);
            if (num(filters.minQty, 0) > 0 && qty < num(filters.minQty, 0)) throw new Error(`Grid ${side} quantity ${qty} is below the minimum quantity ${filters.minQty} on ${bot.symbol} after step rounding.`);
            if (num(filters.maxQty, 0) > 0 && qty > num(filters.maxQty, 0)) throw new Error(`Grid ${side} quantity ${qty} exceeds the maximum quantity ${filters.maxQty} on ${bot.symbol}.`);
            if (minNotional > 0 && qty * px < minNotional - 1e-9) throw new Error(`Grid ${side} order at ${px} is ${(qty * px).toFixed(2)} USDT after step rounding, below the ${minNotional} USDT minimum on ${bot.symbol}; increase the investment or reduce the grid quantity.`);
        }
    }
    // GRID-11: validate the FINAL tick-rounded ladder.
    const finalLevels = computeSpotLevels(bot).map((v) => tickRound(v, filters));
    const tick = num(filters.tickSize, 0);
    for (let i = 0; i < finalLevels.length; i += 1) {
        if (i > 0 && !(finalLevels[i] > finalLevels[i - 1])) throw new Error(`Grid levels ${i - 1} and ${i} collapse to the same tick-rounded price ${finalLevels[i]} on ${bot.symbol}. Widen the range or reduce the grid quantity.`);
        if (i > 0 && tick > 0 && finalLevels[i] - finalLevels[i - 1] < tick - 1e-12) throw new Error(`Grid spacing between levels ${i - 1} and ${i} is below one tick (${tick}) on ${bot.symbol}. Widen the range or reduce the grid quantity.`);
        const upMult = num(filters.percentPriceMultiplierUp, 0); const downMult = num(filters.percentPriceMultiplierDown, 0);
        if (price > 0 && (upMult > 0 || downMult > 0)) {
            const hi = upMult > 0 ? price * upMult : Infinity; const lo = downMult > 0 ? price * downMult : 0;
            if (finalLevels[i] > hi || finalLevels[i] < lo) throw new Error(`Grid level ${i} price ${finalLevels[i]} is outside the percent-price band (${lo} – ${hi}) around ${price} on ${bot.symbol}. Narrow the range.`);
        }
    }
    if (num(filters.maxQty, 0) > 0 && orderQty > num(filters.maxQty, 0)) throw new Error(`Grid order quantity ${orderQty} exceeds the maximum quantity ${filters.maxQty} on ${bot.symbol}. Reduce investment or increase grid quantity.`);
    if (num(filters.minQty, 0) > 0 && alloc.buys > 0 && orderQty < num(filters.minQty, 0)) throw new Error(`Grid order quantity ${orderQty} is below the minimum quantity ${filters.minQty} on ${bot.symbol} after step rounding.`);
    const rLower = finalLevels[0]; const rUpper = finalLevels[finalLevels.length - 1];
    if (bot.takeProfitEnabled && !(tickRound(num(bot.takeProfitPrice), filters) > rUpper)) throw new Error('Take profit collapses into the grid range after tick rounding; move it further above the upper price.');
    if (bot.stopLossEnabled && !(tickRound(num(bot.stopLossPrice), filters) < rLower)) throw new Error('Stop loss collapses into the grid range after tick rounding; move it further below the lower price.');
    return { finalLevels };
}

async function initSpotGrid(bot, broker, filters, price, nowMs) {
    const alloc = allocationFor({ ...bot, currentPrice: price });
    const feeRate = clamp(num(bot.feeRate, 0.001), 0, 0.05);
    const N = alloc.levels.length;
    const feeRateSafe = feeRate;
    const roundedLevels = alloc.levels.map((raw) => tickRound(raw, filters));
    for (let i = 1; i < roundedLevels.length; i += 1) {
        if (!(roundedLevels[i] > roundedLevels[i - 1])) throw new Error(`Grid levels collapse after tick rounding at ${roundedLevels[i]}; widen the range or reduce the grid quantity.`);
    }
    await GridLevel.deleteMany({ gridBotId: String(bot._id) });
    const docs = alloc.levels.map((raw, i) => ({
        gridBotId: String(bot._id), userId: bot.userId, levelIndex: i, price: tickRound(raw, filters),
        side: '', orderId: null, status: 'empty', qty: 0, sourceLevel: null, lotQty: 0, lotPrice: 0, lotAt: null,
    }));
    await GridLevel.insertMany(docs);
    let levels = await GridLevel.find({ gridBotId: String(bot._id) }).sort({ levelIndex: 1 });
    levels[0].price = tickRound(bot.lowerPrice, filters);
    levels[levels.length - 1].price = tickRound(bot.upperPrice, filters);
    for (const l of levels) await saveLevel(l);

    let initialBaseQty = 0; let totalFees = 0; let initialFillPrice = price;
    const baseBudget = alloc.baseBudget;
    let quoteBudget = num(bot.investmentAmount, 0) - baseBudget;
    if (bot.fundingMode === 'quote') {
        // Market buy the base that backs the sell orders above price.
        const grossQty = stepFloor(baseBudget / price, filters);
        if (grossQty > 0) {
            const res = await broker.placeMarket({ symbol: bot.symbol, side: 'buy', quantity: grossQty });
            const fillQty = num(res.executedQty, grossQty) || grossQty;
            initialFillPrice = num(res.avgPrice, price) || price;
            // GRID-43: net base and spend from ACTUAL commission asset/qty.
            // Base-denominated fee reduces received base; quote fee adds to
            // spend; other-asset (BNB) fee does neither. No commission data
            // (demo) falls back to the labelled feeRate estimate.
            const byAsset = res.commissionByAsset && typeof res.commissionByAsset === 'object' ? res.commissionByAsset : null;
            const baseAsset = bot.baseAsset || brokerLib.splitSpotSymbol(bot.symbol).base;
            const quoteAsset = bot.quoteAsset || brokerLib.splitSpotSymbol(bot.symbol).quote;
            let spent = fillQty * initialFillPrice;
            if (byAsset && Object.keys(byAsset).length) {
                initialBaseQty = fillQty - Math.max(0, num(byAsset[baseAsset], 0));
                spent += Math.max(0, num(byAsset[quoteAsset], 0));
                totalFees += Math.max(0, num(res.commission, 0)) + Math.max(0, num(byAsset[baseAsset], 0)) * initialFillPrice;
            } else {
                initialBaseQty = fillQty * (1 - feeRateSafe);
                totalFees += fillQty * initialFillPrice * feeRateSafe;
            }
            // Price moved during the buy: deployment must never exceed the
            // investment — the quote budget absorbs the actual spend.
            quoteBudget = Math.max(0, num(bot.investmentAmount, 0) - spent);
            if (spent > num(bot.investmentAmount, 0) + 0.01) await addLog(bot, 'warn', `Initial buy spent ${r8(spent)} USDT (price moved to ${initialFillPrice}); quote budget reduced to ${r8(quoteBudget)} so total deployment stays within the ${bot.investmentAmount} USDT investment.`);
            recordEntryFill(bot, { t: nowMs, price: initialFillPrice, qty: fillQty, kind: 'initial', levelIndex: -1 });
            bot.lastError = '';
        }
    } else {
        // GRID-31: 'both'/'base' funding requires the user to ALREADY hold the
        // base. Verify it (fail closed) and reserve exactly that quantity;
        // never assume it or consume manual/other-bot assets later.
        initialBaseQty = baseBudget / price;
        if (initialBaseQty > 0) {
            if (typeof broker.getBaseBalance !== 'function') throw new Error('Could not verify your existing base balance for this funding mode; start blocked.');
            let held;
            try { held = num(await broker.getBaseBalance(bot.baseAsset || brokerLib.splitSpotSymbol(bot.symbol).base), NaN); }
            catch (e) { throw new Error(`Could not verify your existing base balance (${e.message}); start blocked.`); }
            if (!(held >= initialBaseQty - 1e-9)) {
                throw new Error(`This grid needs ${r8(initialBaseQty)} ${bot.baseAsset || 'base'} already in your wallet for the sell side, but only ${r8(Math.max(0, held || 0))} is available. Buy/hold the base first or choose quote funding.`);
            }
        }
    }
    bot.reservedBaseQty = r8(initialBaseQty);
    bot.reservedQuoteQty = r8(Math.max(0, quoteBudget));
    bot.initialBaseQty = r8(initialBaseQty);
    bot.initialBaseBudget = r8(baseBudget);
    bot.quoteBudget = r8(quoteBudget);
    bot.totalFees = r8(totalFees);
    bot.feeRate = feeRateSafe;

    const sellLevels = levels.filter((l) => l.price >= price);
    const buyLevels = levels.filter((l) => l.price < price);
    // Initial sell orders: attach the base inventory equally to every sell level.
    const perSell = sellLevels.length ? initialBaseQty / sellLevels.length : 0;
    const avgCost = bot.fundingMode === 'quote' ? (initialBaseQty > 0 ? (num(bot.investmentAmount, 0) - quoteBudget) / initialBaseQty : initialFillPrice) : (num(bot.costBasisPrice, 0) > 0 ? num(bot.costBasisPrice, 0) : price); // GRID-43: declared basis or start price (labelled vs-start in UI/logs)
    for (const l of sellLevels) {
        const q = stepFloor(perSell, filters);
        if (q > 0) { l.lotQty = q; l.lotPrice = avgCost; l.lotAt = new Date(nowMs); }
    }
    // GRID-37: step-flooring dust is preserved on the top sell level, not dropped.
    if (sellLevels.length && initialBaseQty > 0) {
        const distributed = sellLevels.reduce((sum, l) => sum + num(l.lotQty, 0), 0);
        const dust = r8(initialBaseQty - distributed);
        if (dust > 0) {
            const top = sellLevels[sellLevels.length - 1];
            top.lotQty = r8(num(top.lotQty, 0) + dust);
            top.lotPrice = avgCost; top.lotAt = new Date(nowMs);
            if (!(stepFloor(top.lotQty, filters) > 0)) top.pendingExit = true;
        }
    }
    let placedSells = 0;
    for (const l of sellLevels) {
        if (!(l.lotQty > 0)) { await saveLevel(l); continue; }
        try { await placeOrMergeSell(bot, l, broker, filters, levels, price, nowMs); placedSells += 1; }
        catch (e) {
            await addLog(bot, 'error', `Sell order at ${l.price} rejected: ${e.message}`);
            // GRID-02: a rejected placement fails the start so the rollback cancels
            // everything already armed instead of leaving a half-built ladder.
            throw new Error(`Sell order at ${l.price} rejected: ${e.message}`);
        }
    }
    let placedBuys = 0;
    const buyOrderQty = stepFloor(alloc.orderQty, filters);
    for (const l of buyLevels) {
        if (!(buyOrderQty > 0)) continue;
        try { await placeBuy(bot, l, buyOrderQty, broker, filters); placedBuys += 1; }
        catch (e) {
            await addLog(bot, 'error', `Buy order at ${l.price} rejected: ${e.message}`);
            throw new Error(`Buy order at ${l.price} rejected: ${e.message}`);
        }
    }
    const inv = inventoryFromLevels(levels);
    Object.assign(bot, {
        inventoryQty: r8(inv.qty), avgInventoryCost: inv.avg, totalFees: r8(bot.totalFees), feeTopUps: num(bot.feeTopUps, 0),
        initialBaseQty: r8(initialBaseQty), initialBaseBudget: r8(baseBudget), quoteBudget: r8(quoteBudget),
        buysCount: 0, sellsCount: 0, fillsCount: 0,
    });
    await addLog(bot, 'info', `Grid armed: ${N} levels ${levels[0].price}–${levels[levels.length - 1].price} (${bot.gridMode}); ${placedBuys} buy + ${placedSells} sell orders resting; base inventory ${r8(inv.qty)} ${bot.baseAsset || ''} @ ${avgCost.toFixed(4)}.`);
    return levels;
}

// ── fills ────────────────────────────────────────────────────────────────────
// Before a fill re-arms/merges a LEVEL THAT STILL CARRIES AN ORDER, make sure that order
// did not fill too (adjacent levels often fill in the same poll during a fast move).
// If it filled, settle it first (recursively) so no fill is overwritten or lost.
const settlingOrders = new Set();
async function settleFilledOrder(bot, target, levels, broker, filters, nowMs) {
    if (!target || !target.orderId || target.status !== 'pending') return false;
    const orderId = target.orderId;
    if (settlingOrders.has(orderId)) return false;
    let order;
    try { order = await broker.getOrder(bot.symbol, orderId); } catch (e) {
        const msg = String(e.message || e);
        if (/not found|does not exist|unknown order/i.test(msg)) return false;
        await addLog(bot, 'warn', `Could not verify resting order ${orderId} at level ${target.levelIndex}: ${msg}`);
        return false;
    }
    const executed = num(order.executedQty, 0);
    if (!(order.status === 'FILLED' || (isTerminal(order.status) && executed > 0))) return false;
    settlingOrders.add(orderId);
    try {
        const filled = { ...order, executedQty: executed || num(target.qty, 0), avgPrice: num(order.avgPrice, 0) || target.price, origQty: num(order.origQty, 0) || target.qty };
        await handleFill(bot, target, levels, filled, broker, filters, nowMs);
    } finally { settlingOrders.delete(orderId); }
    return true;
}

async function handleBuyFill(bot, level, levels, order, broker, filters, nowMs) {
    const feeRate = clamp(num(bot.feeRate, 0.001), 0, 0.05);
    const qty = num(order.executedQty, 0) || num(order.origQty, 0) || num(level.qty, 0);
    const fillPrice = num(order.avgPrice, 0) || num(order.price, 0) || Number(level.price);
    const idx = level.levelIndex;
    const fee = qty * fillPrice * feeRate;
    // The exchange charges the buy fee in base, so the wallet receives less
    // than `qty`. The sell lot is sized at the full `qty`; ensureBaseForSell()
    // covers the fee shortfall (auto top-up) or shrinks the sell to what the
    // wallet actually holds.
    bot.totalFees = r8(num(bot.totalFees, 0) + fee);
    bot.buysCount = num(bot.buysCount, 0) + 1;
    bot.fillsCount = num(bot.fillsCount, 0) + 1;
    bot.quoteBudget = r8(Math.max(0, num(bot.quoteBudget, 0) - qty * fillPrice));
    bot.reservedQuoteQty = r8(Math.max(0, num(bot.reservedQuoteQty, 0) - qty * fillPrice));
    bot.reservedBaseQty = r8(num(bot.reservedBaseQty, 0) + qty * (1 - feeRate));
    const orderedQty = num(order.origQty, 0) || qty;
    if (orderedQty > qty + 1e-12) {
        // GRID-34: terminal partial buy — paired sell is sized to executed qty
        // and the missing buy quantity is recorded for healing re-arm.
        level.pendingBuybackQty = r8(num(level.pendingBuybackQty, 0) + (orderedQty - qty));
        await addLog(bot, 'warn', `Grid buy at level ${idx} partially filled ${qty} of ${orderedQty}; sell paired for executed qty, missing ${r8(orderedQty - qty)} recorded for re-arm.`);
    }
    recordEntryFill(bot, { t: nowMs, price: fillPrice, qty, kind: 'buy', levelIndex: idx });
    await addLog(bot, 'trade', `Grid BUY filled at level ${idx} @ ${fillPrice} (${r8(qty)}) — fee ${r8(fee)}.`);

    // Preserve any lot already parked on this level (GRID-32): only the
    // resting order state is cleared, inventory is merged, never erased.
    const parkedQty = num(level.lotQty, 0); const parkedCost = parkedQty * num(level.lotPrice, 0);
    clearResting(level, true);
    level.filledQty = qty; level.fillPrice = fillPrice; level.filledAt = new Date(nowMs);
    await saveLevel(level);

    const target = levels[Math.min(levels.length - 1, idx + 1)];
    if (!target || target === level) {
        // GRID-32 top level: bought base attaches here as an explicit lot with
        // pending-exit state (no level above to sell at).
        const total = parkedQty + qty;
        level.lotQty = r8(total);
        level.lotPrice = total > 0 ? (parkedCost + qty * fillPrice + fee) / total : fillPrice;
        level.lotAt = new Date(nowMs); level.pendingExit = true; level.status = 'filled';
        await saveLevel(level);
        await addLog(bot, 'warn', `Grid buy filled at the top level ${idx}; ${r8(qty)} base held as an explicit lot with pending-exit state (no sell level above the range).`);
        return;
    }
    // An adjacent order may have filled too in this same poll: settle it first.
    if (target.orderId && target.status === 'pending') await settleFilledOrder(bot, target, levels, broker, filters, nowMs);
    // If the next level somehow holds a buy, cancel it — this base is going to a sell there.
    if (target.orderId && target.side === 'buy') {
        const r = await cancelResting(broker, bot, target, true);
        if (r && r.ok === false) {
            // Keep bought base as an explicit pending lot on its own level.
            const total = parkedQty + qty;
            level.lotQty = r8(total);
            level.lotPrice = total > 0 ? (parkedCost + qty * fillPrice + fee) / total : fillPrice;
            level.pendingExit = true; level.status = 'filled';
            await saveLevel(level);
            await addLog(bot, 'error', `Could not cancel buy at level ${target.levelIndex} to place the paired sell; bought base held as pending lot at level ${idx}.`);
            return;
        }
    }
    const prior = num(target.lotQty, 0);
    const priorCost = prior * num(target.lotPrice, 0);
    target.lotQty = prior + qty;
    // Cost basis includes the buy fee so realised profit is net of both fees.
    target.lotPrice = (priorCost + qty * fillPrice + fee) / target.lotQty;
    target.lotAt = new Date(nowMs);
    try {
        const placed = await placeOrMergeSell(bot, target, broker, filters, levels, fillPrice, nowMs);
        if (placed) await addLog(bot, 'trade', `SELL placed at level ${target.levelIndex} @ ${target.price} for ${r8(target.lotQty)} (avg cost ${target.lotPrice.toFixed(4)}).`);
        else { target.pendingExit = true; await saveLevel(target); await addLog(bot, 'warn', `Could not place the paired sell at level ${target.levelIndex}: base quantity too small; pending-exit state recorded.`); }
    } catch (e) { target.pendingExit = true; await saveLevel(target).catch(() => {}); await addLog(bot, 'error', `Paired sell at level ${target.levelIndex} rejected: ${e.message}; pending-exit state recorded.`); }
}

async function handleSellFill(bot, level, levels, order, broker, filters, nowMs) {
    const feeRate = clamp(num(bot.feeRate, 0.001), 0, 0.05);
    const qty = num(order.executedQty, 0) || num(order.origQty, 0) || num(level.qty, 0);
    const fillPrice = num(order.avgPrice, 0) || num(order.price, 0) || Number(level.price);
    const idx = level.levelIndex;
    const lotQty = Math.min(qty, num(level.lotQty, qty));
    const avgCost = num(level.lotPrice, fillPrice);
    const lotBuyAt = level.lotAt || new Date(nowMs);
    const fee = qty * fillPrice * feeRate;
    const proceeds = qty * fillPrice * (1 - feeRate);
    const cost = lotQty * avgCost;
    const profit = r8(proceeds - cost);
    // GRID-08: insert-first keyed by exchange order id; aggregates advance
    // only on actual insert, errors are never swallowed.
    const recorded = await recordGridFill(GridFill, {
        gridBotId: String(bot._id), userId: bot.userId, symbol: bot.symbol,
        buyPrice: avgCost, sellPrice: fillPrice, qty, profit, fees: r8(fee + qty * avgCost * feeRate),
        buyLevelIndex: idx - 1, sellLevelIndex: idx, side: 'long', buyAt: lotBuyAt, filledAt: new Date(nowMs),
        orderId: order.orderId ? String(order.orderId) : null, clientId: level.clientId || '',
    });
    if (recorded.created) {
        bot.totalFees = r8(num(bot.totalFees, 0) + fee);
        bot.realizedProfit = r8(num(bot.realizedProfit, 0) + profit);
        bot.quoteBudget = r8(num(bot.quoteBudget, 0) + proceeds);
        bot.reservedQuoteQty = r8(num(bot.reservedQuoteQty, 0) + proceeds);
        bot.reservedBaseQty = r8(Math.max(0, num(bot.reservedBaseQty, 0) - qty));
        bot.completedCycles = num(bot.completedCycles, 0) + 1;
        bot.sellsCount = num(bot.sellsCount, 0) + 1;
        bot.fillsCount = num(bot.fillsCount, 0) + 1;
    } else {
        await addLog(bot, 'warn', `Spot grid fill for order ${order.orderId} was already recorded; aggregates not double-counted.`);
    }
    await addLog(bot, 'trade', `Grid SELL filled at level ${idx} @ ${fillPrice} (${r8(qty)}, avg cost ${avgCost.toFixed(4)}) → profit ${profit} (after fees). Total realized ${bot.realizedProfit}.`);

    // Sell level is done; whatever remains of the lot stays attached (usually 0).
    clearResting(level, true);
    const leftover = Math.max(0, num(level.lotQty, 0) - qty);
    if (leftover > 0) { level.lotQty = leftover; } else { clearLot(level); }
    level.filledQty = qty; level.fillPrice = fillPrice; level.filledAt = new Date(nowMs);
    await saveLevel(level);

    // GRID-34: partial sell — leftover lot immediately gets a replacement sell.
    if (leftover > 0) {
        level.pendingExit = true;
        await saveLevel(level);
        try {
            const placed = await placeOrMergeSell(bot, level, broker, filters, levels, fillPrice, nowMs);
            if (!placed) await addLog(bot, 'warn', `Residual spot lot at level ${idx} (${r8(leftover)}) could not rest a replacement sell yet; pending-exit state recorded.`);
        } catch (e) { await addLog(bot, 'warn', `Could not place replacement sell for residual lot at level ${idx}: ${e.message}; pending-exit state recorded.`); }
    }
    // Buy-back one grid level below for the executed quantity (merged into an existing buy).
    const target = levels[Math.max(0, idx - 1)];
    if (!target || target === level) {
        // GRID-32 bottom level: no level below; record explicit pending buy-back.
        level.pendingBuybackQty = r8(num(level.pendingBuybackQty, 0) + qty);
        await saveLevel(level);
        await addLog(bot, 'warn', `Grid sell filled at the bottom level ${idx}; buy-back of ${r8(qty)} recorded as pending (no level below the range).`);
    } else {
        // The level we are about to re-arm as a buy may itself have just filled: settle that first.
        if (target.orderId && target.status === 'pending') await settleFilledOrder(bot, target, levels, broker, filters, nowMs);
        try {
            const existingBuy = target.orderId && target.side === 'buy' ? num(target.qty, 0) : 0;
            if (target.orderId && target.side === 'sell') {
                const r = await cancelResting(broker, bot, target, true);
                if (r && r.ok === false) throw new Error(`could not cancel sell at level ${target.levelIndex} to place buy-back`);
            }
            await placeOrMergeBuy(bot, target, existingBuy + qty + num(target.pendingBuybackQty, 0), broker, filters);
            target.pendingBuybackQty = 0; await saveLevel(target);
            await addLog(bot, 'trade', `BUY placed at level ${target.levelIndex} @ ${target.price} for ${r8(existingBuy + qty)}.`);
        } catch (e) {
            target.pendingBuybackQty = r8(num(target.pendingBuybackQty, 0) + qty);
            await saveLevel(target).catch(() => {});
            await addLog(bot, 'error', `Buy-back at level ${target.levelIndex} rejected: ${e.message}; pending buy-back recorded.`);
        }
    }
}

async function handleFill(bot, level, levels, order, broker, filters, nowMs) {
    const side = level.side || (/sell/i.test(order.side || '') ? 'sell' : 'buy');
    if (side === 'sell') await handleSellFill(bot, level, levels, order, broker, filters, nowMs);
    else await handleBuyFill(bot, level, levels, order, broker, filters, nowMs);
}

// ── closing / triggers ───────────────────────────────────────────────────────
// GRID-09/39: liquidate only bot-owned inventory, only as far as the venue
// proves execution. Lots are reduced FIFO by EXECUTED qty; residual/dust
// stays recorded. Returns { soldQty, residualQty, proceeds, inv }.
async function liquidateInventory(bot, broker, levels, price, filters, reason) {
    const inv = inventoryFromLevels(levels);
    let soldQty = 0; let proceeds = 0;
    if (!(inv.qty > 0)) return { soldQty, residualQty: 0, proceeds, inv };
    const reserved = num(bot.reservedBaseQty, 0);
    const ownedCap = reserved > 0 ? Math.min(inv.qty, reserved) : inv.qty;
    const qty = stepFloor(ownedCap, filters);
    if (!(qty > 0)) {
        await addLog(bot, 'warn', `Spot inventory ${r8(inv.qty)} ${bot.baseAsset || ''} is below the exchange step size / bot-owned cap and cannot be market-sold; it remains recorded as residual.`);
        return { soldQty: 0, residualQty: r8(inv.qty), proceeds: 0, inv };
    }
    const res = await broker.placeMarket({ symbol: bot.symbol, side: 'sell', quantity: qty });
    let executed = num(res.executedQty, NaN);
    let fillPrice = num(res.avgPrice, 0) || num(res.price, 0);
    if ((!(executed >= 0) || res.fillUnknown) && res.orderId && typeof broker.getOrder === 'function') {
        try {
            const detail = await broker.getOrder(bot.symbol, res.orderId);
            if (num(detail.executedQty, NaN) >= 0) executed = num(detail.executedQty, 0);
            if (!(fillPrice > 0)) fillPrice = num(detail.avgPrice, 0) || num(detail.price, 0);
        } catch (_) { /* unverified below */ }
    }
    if (!(executed >= 0)) throw new Error(`Liquidation order for ${qty} ${bot.symbol} returned no executed quantity; inventory retained until reconciled.`);
    executed = Math.min(executed, inv.qty);
    if (!(fillPrice > 0)) fillPrice = price;
    const feeRate = clamp(num(bot.feeRate, 0.001), 0, 0.05);
    const fee = executed * fillPrice * feeRate;
    const net = executed * fillPrice * (1 - feeRate);
    // Reduce lots FIFO by executed qty only; cost of sold portion for PnL.
    let remaining = executed; let soldCost = 0;
    for (const l of levels) {
        if (!(remaining > 0)) break;
        const lot = num(l.lotQty, 0);
        if (!(lot > 0)) continue;
        const q = Math.min(lot, remaining);
        soldCost += q * num(l.lotPrice, 0);
        l.lotQty = r8(lot - q);
        remaining = r8(remaining - q);
        if (!(l.lotQty > 0)) { clearLot(l); l.pendingExit = false; }
        else l.pendingExit = true;
        await saveLevel(l);
    }
    const profit = r8(net - soldCost);
    const recorded = await recordGridFill(GridFill, {
        gridBotId: String(bot._id), userId: bot.userId, symbol: bot.symbol,
        buyPrice: executed > 0 ? soldCost / executed : inv.avg, sellPrice: fillPrice, qty: executed, profit,
        fees: r8(fee + executed * inv.avg * feeRate), buyLevelIndex: null, sellLevelIndex: null, side: 'long',
        filledAt: new Date(Date.now()), orderId: res.orderId ? String(res.orderId) : null, clientId: '',
    });
    if (recorded.created && executed > 0) {
        bot.realizedProfit = r8(num(bot.realizedProfit, 0) + profit);
        bot.quoteBudget = r8(num(bot.quoteBudget, 0) + net);
        bot.reservedQuoteQty = r8(num(bot.reservedQuoteQty, 0) + net);
        bot.reservedBaseQty = r8(Math.max(0, num(bot.reservedBaseQty, 0) - executed));
        bot.totalFees = r8(num(bot.totalFees, 0) + fee);
        bot.sellsCount = num(bot.sellsCount, 0) + 1;
        bot.fillsCount = num(bot.fillsCount, 0) + 1;
    }
    soldQty = r8(executed); proceeds = net;
    const residualQty = r8(inventoryFromLevels(levels).qty);
    await addLog(bot, residualQty > 0 ? 'warn' : 'trade', `Inventory closed at market: sold ${soldQty} of ${r8(inv.qty)} ${bot.baseAsset || ''} @ ${fillPrice} → P&L ${profit} (${reason}).${residualQty > 0 ? ` Residual ${residualQty} remains recorded.` : ''}`);
    return { soldQty, residualQty, proceeds, inv };
}

async function closeGrid(bot, broker, filters, levels, price, reason, behavior, nowMs) {
    // 1. cancel every resting order (keep lot records until we decide what to do with them).
    // GRID-04: if any cancel fails, abort BEFORE touching state — the grid stays open
    // (status unchanged, levels intact) so the order remains managed and is retried.
    const cancelFailures = [];
    for (const l of levels) {
        const r = await cancelResting(broker, bot, l, true);
        if (r && r.ok === false) cancelFailures.push(String(l.orderId));
    }
    if (cancelFailures.length) {
        throw new Error(`Could not close the grid: ${cancelFailures.length} resting order(s) could not be cancelled (${cancelFailures.join(', ')}). The grid stays open so those orders remain managed; retrying next poll.`);
    }
    let sold = 0;
    if (behavior === 'convert_quote') {
        const res = await liquidateInventory(bot, broker, levels, price, filters, reason);
        sold = res.soldQty;
        if (res.residualQty > (num(filters.stepSize, 0) || 0)) {
            // GRID-39: never report flat/stopped with sellable residual inventory.
            // Sub-step fee dust is recorded on the lots and reported in the log.
            const invNow = inventoryFromLevels(levels);
            const detail = `Grid close (${reason}) sold ${sold}; residual inventory ${res.residualQty} ${bot.baseAsset || ''} remains recorded. Grid kept in error state; press Stop (sell) to retry.`;
            bot.status = 'error'; bot.inventoryQty = r8(invNow.qty); bot.avgInventoryCost = invNow.avg;
            await saveBot(bot, { status: 'error', lastError: detail.slice(0, 500), inventoryQty: bot.inventoryQty, avgInventoryCost: bot.avgInventoryCost, realizedProfit: bot.realizedProfit, totalFees: bot.totalFees, quoteBudget: bot.quoteBudget, reservedBaseQty: bot.reservedBaseQty, reservedQuoteQty: bot.reservedQuoteQty });
            await addLog(bot, 'error', detail);
            throw new Error(detail);
        }
    }
    // For convert_base / cancel: the base stays in the wallet; keep the lot records as held inventory.
    const inv = inventoryFromLevels(levels);
    for (const l of levels) { clearResting(l, true); await saveLevel(l); }
    const closedAt = new Date(nowMs);
    bot.status = 'stopped'; bot.stoppedAt = closedAt; bot.closedAt = closedAt; bot.closeReason = reason;
    bot.inventoryQty = r8(inv.qty); bot.avgInventoryCost = inv.avg;
    bot.realizedProfit = r8(bot.realizedProfit); bot.totalFees = r8(bot.totalFees);
    await maybeRecordPnl(bot, levels, price, nowMs, true);
    await saveBot(bot, {
        status: 'stopped', activeSlot: null, stoppedAt: closedAt, closedAt, closeReason: reason, inventoryQty: bot.inventoryQty, avgInventoryCost: bot.avgInventoryCost,
        realizedProfit: bot.realizedProfit, totalFees: bot.totalFees, completedCycles: bot.completedCycles, fillsCount: bot.fillsCount,
        buysCount: bot.buysCount, sellsCount: bot.sellsCount, feeTopUps: num(bot.feeTopUps, 0), pnlHistory: bot.pnlHistory, quoteBudget: bot.quoteBudget, reservedBaseQty: bot.reservedBaseQty, reservedQuoteQty: bot.reservedQuoteQty,
    });
    const label = { take_profit: 'Take profit', stop_loss: 'Stop loss', auto_close: 'Auto-close', stop_sell: 'Stopped (sold inventory)', stop_keep: 'Stopped (kept base)' }[reason] || reason;
    const what = behavior === 'convert_quote' ? `sold ${r8(sold)} ${bot.baseAsset || ''} at market` : behavior === 'convert_base' ? `kept ${r8(inv.qty)} ${bot.baseAsset || ''}` : 'orders cancelled, holdings kept';
    await addLog(bot, 'info', `Grid bot closed — ${label}: ${what}. Net realized ${r8(bot.realizedProfit)} USDT.`);
    return { soldQty: sold };
}

function closeBehaviorFor(bot, reason) {
    if (reason === 'take_profit') return bot.behaviorOnTp || 'convert_quote';
    if (reason === 'stop_loss') return bot.behaviorOnSl || 'convert_quote';
    if (reason === 'auto_close') return bot.behaviorOnAutoClose || 'convert_quote';
    if (reason === 'stop_sell') return 'convert_quote';
    return 'cancel';
}

// ── ladder rebuild (resume / trailing) ───────────────────────────────────────
async function rebuildSpotLadder(bot, broker, filters, price, levels, nowMs, { resetInventoryToSells = true } = {}) {
    // GRID-37: revalidate range/TP/SL before rebuilding.
    for (let i = 1; i < levels.length; i += 1) {
        if (!(levels[i].price > levels[i - 1].price)) throw new Error(`Grid levels collapse at ${levels[i].price}; rebuild refused. Widen the range or reduce grid quantity.`);
    }
    if (bot.takeProfitEnabled && num(bot.takeProfitPrice, 0) > 0 && !(num(bot.takeProfitPrice) > num(bot.upperPrice))) throw new Error('Take profit is inside the grid range; rebuild refused.');
    if (bot.stopLossEnabled && num(bot.stopLossPrice, 0) > 0 && !(num(bot.stopLossPrice) < num(bot.lowerPrice))) throw new Error('Stop loss is inside the grid range; rebuild refused.');
    // Inventory is pooled at weighted-average cost for redistribution; total
    // quantity and total cost (incl. step dust) are preserved exactly below.
    const inv = inventoryFromLevels(levels);
    if (inv.qty > 0) await addLog(bot, 'info', `Rebuilding ladder: pooling ${r8(inv.qty)} ${bot.baseAsset || 'base'} at weighted-average cost ${inv.avg.toFixed(4)} across sell levels (total qty/cost preserved, incl. dust).`);
    // Clear every level's resting order AND lot before redistributing, so a level
    // that turns into a buy after a pause/trail can never keep a stale duplicate lot.
    // GRID-04: do not wipe level/lot state when a resting order could not be cancelled.
    const rebuildFailures = [];
    for (const l of levels) { const r = await cancelResting(broker, bot, l, false); if (r && r.ok === false) { rebuildFailures.push(String(l.orderId)); continue; } l.status = 'empty'; l.lotQty = 0; l.lotPrice = 0; l.lotAt = null; await saveLevel(l); }
    if (rebuildFailures.length) throw new Error(`Could not rebuild the grid ladder: ${rebuildFailures.length} resting order(s) could not be cancelled (${rebuildFailures.join(', ')}). State kept; will retry.`);
    const feeRate = clamp(num(bot.feeRate, 0.001), 0, 0.05);
    const buyLevels = levels.filter((l) => l.price < price);
    const sellLevels = levels.filter((l) => l.price >= price);
    const alloc = allocationFor({ ...bot, currentPrice: price });
    const quoteBudget = (bot.quoteBudget === undefined || bot.quoteBudget === null) ? alloc.quoteBudget : Math.max(0, num(bot.quoteBudget, 0));
    const perBuyQuote = buyLevels.length ? quoteBudget / buyLevels.length : 0;
    let placedBuys = 0;
    for (const l of buyLevels) {
        const qty = stepFloor(perBuyQuote / l.price, filters);
        if (!(qty > 0)) continue;
        try { await placeBuy(bot, l, qty, broker, filters); placedBuys += 1; } catch (e) { await addLog(bot, 'warn', `Could not place grid buy at ${l.price}: ${e.message}`); }
    }
    let placedSells = 0;
    if (inv.qty > 0 && sellLevels.length) {
        const avgCost = inv.avg || price / (1 - feeRate);
        const perSell = inv.qty / sellLevels.length;
        for (const l of sellLevels) {
            l.lotQty = stepFloor(perSell, filters);
            l.lotPrice = avgCost; l.lotAt = new Date(nowMs);
        }
        // Preserve step-flooring dust exactly on the top sell level.
        const distributed = sellLevels.reduce((sum, l) => sum + num(l.lotQty, 0), 0);
        const dust = r8(inv.qty - distributed);
        if (dust > 0) {
            const top = sellLevels[sellLevels.length - 1];
            top.lotQty = r8(num(top.lotQty, 0) + dust);
        }
        for (const l of sellLevels) {
            if (!(l.lotQty > 0)) { await saveLevel(l); continue; }
            if (!(stepFloor(l.lotQty, filters) > 0)) { l.pendingExit = true; await saveLevel(l); continue; }
            try { if (await placeOrMergeSell(bot, l, broker, filters, levels, price, nowMs)) placedSells += 1; else { l.pendingExit = true; await saveLevel(l); } }
            catch (e) { l.pendingExit = true; await saveLevel(l); await addLog(bot, 'warn', `Could not place grid sell at ${l.price}: ${e.message}; pending-exit state recorded.`); }
        }
    } else if (inv.qty > 0) {
        // Price above every level: explicit parked state, not a silent no-sell.
        const top = levels[levels.length - 1];
        top.lotQty = inv.qty; top.lotPrice = inv.avg; top.pendingExit = true; top.status = 'filled';
        await saveLevel(top);
        await addLog(bot, 'warn', `Price ${price} is above the whole grid range; ${r8(inv.qty)} ${bot.baseAsset || 'base'} is parked on the top level with pending-exit state until price re-enters or the grid is closed/trailed.`);
    }
    if (!buyLevels.length && quoteBudget > 0) {
        await addLog(bot, 'warn', `Price ${price} is at/above every buy level; ${r8(quoteBudget)} USDT quote budget is idle (explicit, not deployed) until price re-enters the range.`);
    }
    bot.inventoryQty = r8(inventoryFromLevels(levels).qty); bot.avgInventoryCost = inventoryFromLevels(levels).avg;
    await addLog(bot, 'info', `Ladder rebuilt at ${price}: ${placedBuys} buy + ${placedSells} sell orders resting.`);
    return { placedBuys, placedSells };
}

async function maybeTrailSpot(bot, broker, filters, price, nowMs) {
    let levels = await GridLevel.find({ gridBotId: String(bot._id) }).sort({ levelIndex: 1 });
    if (levels.length < 2) return false;
    const geometric = bot.gridMode === 'geometric';
    const N = levels.length;
    let shift = 0;
    // GRID-10: spacing/ratio from validated config bounds, not stored levels.
    const spacing = geometric ? null : (num(bot.upperPrice) - num(bot.lowerPrice)) / (N - 1);
    const ratio = geometric && num(bot.lowerPrice) > 0 ? Math.pow(num(bot.upperPrice) / num(bot.lowerPrice), 1 / (N - 1)) : null;
    if (geometric ? !(ratio > 1) : !(spacing > 0)) { await addLog(bot, 'warn', 'Trailing skipped: grid spacing/ratio derived from config is invalid.'); return false; }
    if (bot.trailingUp && price > num(bot.upperPrice)) {
        shift = geometric ? Math.max(1, Math.ceil(Math.log(price / num(bot.upperPrice)) / Math.log(ratio) - 1e-9)) : Math.max(1, Math.ceil((price - num(bot.upperPrice)) / spacing - 1e-9));
    } else if (bot.trailingDown && price < num(bot.lowerPrice)) {
        const count = geometric ? Math.max(1, Math.ceil(Math.log(num(bot.lowerPrice) / price) / Math.log(ratio) - 1e-9)) : Math.max(1, Math.ceil((num(bot.lowerPrice) - price) / spacing - 1e-9));
        shift = -count;
    }
    if (!shift) return false;
    shift = clamp(shift, -500, 500);
    // cancel + shift prices — GRID-04: never shift prices while an old order may still
    // be resting (its level would point at the new price). Abort and retry next poll.
    const trailFailures = [];
    for (const l of levels) { const r = await cancelResting(broker, bot, l, true); if (r && r.ok === false) trailFailures.push(String(l.orderId)); }
    if (trailFailures.length) throw new Error(`Could not trail the grid: ${trailFailures.length} resting order(s) could not be cancelled (${trailFailures.join(', ')}). Range unchanged; will retry.`);
    const factor = geometric ? Math.pow(ratio, shift) : null;
    for (const l of levels) { const raw = geometric ? l.price * factor : l.price + shift * spacing; l.price = tickRound(raw, filters); await saveLevel(l); }
    bot.lowerPrice = levels[0].price; bot.upperPrice = levels[levels.length - 1].price;
    bot.gridShiftCount = num(bot.gridShiftCount, 0) + Math.abs(shift);
    await addLog(bot, 'info', `Grid trailed ${shift > 0 ? 'up' : 'down'} ${Math.abs(shift)} step(s) → new range ${bot.lowerPrice}–${bot.upperPrice}; orders replaced.`);
    await saveBot(bot, { lowerPrice: bot.lowerPrice, upperPrice: bot.upperPrice, gridShiftCount: bot.gridShiftCount });
    await rebuildSpotLadder(bot, broker, filters, price, levels, nowMs);
    return true;
}


// GRID-06/12/32/34 healing: held lots without a resting sell get one (or a
// visible pending-exit), pending buy-backs re-arm, missing buys below price
// re-arm within remaining quote budget. Returns hole count.
async function healSpotLadder(bot, broker, filters, levels, price, nowMs) {
    if (bot.status !== 'running') return 0;
    let holes = 0;
    for (const l of levels) {
        if (!(num(l.lotQty, 0) > 0)) continue;
        if (l.orderId && l.side === 'sell' && num(l.qty, 0) >= stepFloor(l.lotQty, filters)) { if (l.pendingExit) { l.pendingExit = false; l.pendingExitPolls = 0; await saveLevel(l); } continue; }
        if (l.orderId && l.side === 'buy') {
            const buyQty = num(l.qty, 0);
            const r = await cancelResting(broker, bot, l, true);
            if (r && r.ok === false) { l.pendingExit = true; await saveLevel(l); holes += 1; continue; }
            if (buyQty > 0) l.pendingBuybackQty = r8(num(l.pendingBuybackQty, 0) + buyQty);
        }
        if (l.orderId) { l.pendingExit = true; await saveLevel(l); holes += 1; continue; }
        l.pendingExit = true; l.pendingExitPolls = num(l.pendingExitPolls, 0) + 1;
        try {
            const placed = await placeOrMergeSell(bot, l, broker, filters, levels, price, nowMs);
            if (placed) await addLog(bot, 'info', `Spot grid exit placed for pending lot at level ${l.levelIndex} @ ${l.price}.`);
            else holes += 1;
        } catch (e) { await saveLevel(l); await addLog(bot, 'warn', `Could not place pending spot sell at level ${l.levelIndex}: ${e.message}`); holes += 1; }
    }
    const alloc = allocationFor({ ...bot, currentPrice: price });
    for (const l of levels) {
        if (l.orderId || num(l.lotQty, 0) > 0 || l.status === 'pending') continue;
        if (!(l.price < price)) continue;
        const want = num(l.pendingBuybackQty, 0) > 0 ? num(l.pendingBuybackQty, 0) : alloc.orderQty;
        const qty = stepFloor(want, filters);
        if (!(qty > 0)) continue;
        if (num(bot.quoteBudget, 0) > 0 && qty * l.price > num(bot.quoteBudget, 0) + 0.01 && num(l.pendingBuybackQty, 0) <= 0) continue;
        try {
            await placeBuy(bot, l, qty, broker, filters);
            if (num(l.pendingBuybackQty, 0) > 0) { l.pendingBuybackQty = 0; await saveLevel(l); }
            await addLog(bot, 'info', `Spot grid ladder healed: buy re-armed at level ${l.levelIndex} @ ${l.price}.`);
        } catch (e) { holes += 1; await addLog(bot, 'warn', `Spot grid level ${l.levelIndex} is missing its buy and re-arm failed: ${e.message}`); }
    }
    // GRID-31: external base withdrawal below bot-owned inventory is surfaced,
    // never silently covered from manual assets.
    if (typeof broker.getBaseBalance === 'function' && num(bot.reservedBaseQty, 0) > 0) {
        try {
            const held = num(await broker.getBaseBalance(bot.baseAsset || brokerLib.splitSpotSymbol(bot.symbol).base), NaN);
            const invQty = inventoryFromLevels(levels).qty;
            if (Number.isFinite(held) && held + (num(filters.stepSize, 0) || 0) < Math.min(invQty, num(bot.reservedBaseQty, 0))) {
                holes += 1;
                await addLog(bot, 'warn', `Wallet base (${r8(held)}) is below this grid's owned inventory (${r8(invQty)}); sells are capped to owned base and the shortfall must be restored or the grid closed.`);
            }
        } catch (_) { /* balance read failure does not block healing */ }
    }
    return holes;
}

// ── polling ──────────────────────────────────────────────────────────────────
function pollBot(bot, nowMs = Date.now()) {
    return withSpotLock(bot?._id, () => pollBotUnlocked(bot, nowMs));
}
async function pollBotUnlocked(bot, nowMs = Date.now()) {
    if (!bot || bot.status === 'stopped') return { ok: true, skipped: true };
    if (bot.status === 'paused') { await saveBot(bot, { lastPollAt: new Date(nowMs) }); return { ok: true, paused: true }; }
    let broker;
    try { broker = await resolveBroker(bot); } catch (error) { await saveBot(bot, { lastPollAt: new Date(nowMs), lastError: String(error.message || error).slice(0, 500) }); return { ok: false, error: String(error.message || error) }; }
    const patch = { lastPollAt: new Date(nowMs), lastError: '' };
    try {
        let levels = await GridLevel.find({ gridBotId: String(bot._id) }).sort({ levelIndex: 1 });
        const filters = await broker.getFilters(bot.symbol);
        const price = num(await broker.getPrice(bot.symbol), 0);
        if (!(price > 0)) throw new Error(`No price available for ${bot.symbol}.`);
        if (!levels.length) {
            // GRID-30: running bot with no level rows is corruption. Never
            // market-buy/re-init from poll; flag error, list live orders.
            let liveIds = [];
            if (typeof broker.getOpenOrders === 'function') {
                try { liveIds = (await broker.getOpenOrders(bot.symbol)).map((o) => String(o.orderId)).filter(Boolean); } catch (_) { liveIds = []; }
            }
            const detail = `Spot grid level records are missing for a ${bot.status} bot; refusing to re-initialise from poll.${liveIds.length ? ` Live orders on the venue: ${liveIds.join(', ')}.` : ''} Stop the bot and restart it explicitly to rebuild.`;
            await saveBot(bot, { ...patch, status: 'error', lastError: detail.slice(0, 500) });
            bot.status = 'error';
            await addLog(bot, 'error', detail);
            return { ok: false, error: detail, missingLevels: true, liveOrderIds: liveIds };
        }
        // Reconcile levels whose placement intent was saved but whose order ID was never
        // confirmed (timeout/crash): adopt by client ID or retry the SAME ID [GRID-03].
        for (const l of levels.filter((x) => x.status === 'pending' && !x.orderId && x.clientId)) {
            if (typeof broker.getOrderByClientId !== 'function') continue;
            let existing = null;
            try { existing = await broker.getOrderByClientId(bot.symbol, l.clientId); } catch (e) {
                await addLog(bot, 'warn', `Could not check unconfirmed spot-grid order at level ${l.levelIndex}: ${e.message}`);
                continue;
            }
            if (existing && existing.orderId) {
                l.orderId = String(existing.orderId); l.qty = num(existing.origQty, l.qty) || l.qty; await saveLevel(l);
                await addLog(bot, 'info', `Adopted unconfirmed spot-grid order at level ${l.levelIndex} by client ID.`);
            } else if (bot.status === 'running') {
                try {
                    const res = await placeSpotLimitIdempotent(broker, bot.symbol, l.clientId, { symbol: bot.symbol, side: l.side, price: tickRound(l.price, filters), quantity: stepFloor(l.qty, filters) });
                    l.orderId = String(res.orderId); l.qty = num(res.origQty, l.qty) || l.qty; await saveLevel(l);
                    await addLog(bot, 'info', `Unconfirmed spot-grid order at level ${l.levelIndex} was re-sent with the same client ID and confirmed.`);
                } catch (e) { await addLog(bot, 'warn', `Unconfirmed spot-grid order at level ${l.levelIndex} is still waiting for confirmation: ${e.message}`); }
            }
        }
        // GRID-05: fills settle FIRST; whole-grid exits below use post-fill inventory.
        // ── order fills ──
        // Process filled orders so a fill that re-arms/merges its neighbour can never cancel
        // a neighbouring order that also filled in this same poll: buys from the top down,
        // sells from the bottom up (each side's cascade moves one level in that direction).
        const pendingSnapshots = levels.filter((l) => l.orderId && l.status === 'pending').map((l) => ({ levelIndex: l.levelIndex, orderId: l.orderId, side: l.side }));
        pendingSnapshots.sort((a, b) => {
            if (a.side === b.side) return a.side === 'buy' ? b.levelIndex - a.levelIndex : a.levelIndex - b.levelIndex;
            return a.side === 'sell' ? -1 : 1;
        });
        const snapshots = pendingSnapshots;
        let changed = false; let fillFetchFailed = false;
        for (const snap of snapshots) {
            const cur = levels[snap.levelIndex];
            if (!cur || cur.orderId !== snap.orderId) continue;
            let order;
            try { order = await broker.getOrder(bot.symbol, snap.orderId); } catch (e) {
                const msg = String(e.message || e);
                if (!/not found|does not exist|unknown order/i.test(msg)) { fillFetchFailed = true; await addLog(bot, 'warn', `Could not read order ${snap.orderId}: ${msg}`); continue; }
                // The exchange no longer knows this resting order (expired / vanished / cancelled outside the bot):
                // re-arm the level instead of leaving it stuck on a missing order id forever.
                const side = cur.side; const qty = cur.qty; const lotQty = cur.lotQty; const lotPrice = cur.lotPrice;
                clearResting(cur, true); await saveLevel(cur);
                if (side === 'buy') { try { await placeBuy(bot, cur, qty, broker, filters); } catch (err) { await addLog(bot, 'warn', `Could not re-place buy at level ${cur.levelIndex}: ${err.message}`); } }
                else if (side === 'sell' && lotQty > 0) { cur.lotQty = lotQty; cur.lotPrice = lotPrice; try { await placeOrMergeSell(bot, cur, broker, filters, levels, price, nowMs); } catch (err) { await addLog(bot, 'warn', `Could not re-place sell at level ${cur.levelIndex}: ${err.message}`); } }
                await addLog(bot, 'warn', `Resting ${side} order at level ${cur.levelIndex} was not found on the exchange; re-placing it.`);
                changed = true;
                continue;
            }
            const executed = num(order.executedQty, 0);
            if (order.status === 'FILLED' || (isTerminal(order.status) && executed > 0)) {
                const filled = { ...order, executedQty: executed || num(cur.qty, 0), avgPrice: num(order.avgPrice, 0) || cur.price, origQty: num(order.origQty, 0) || cur.qty };
                await handleFill(bot, cur, levels, filled, broker, filters, nowMs);
                changed = true;
            } else if (isTerminal(order.status)) {
                // vanished without filling while running: re-arm the same order
                const side = cur.side; const qty = cur.qty; const lotQty = cur.lotQty; const lotPrice = cur.lotPrice;
                clearResting(cur, true); await saveLevel(cur);
                if (side === 'buy') { try { await placeBuy(bot, cur, qty, broker, filters); } catch (e) { await addLog(bot, 'warn', `Could not re-place buy at level ${cur.levelIndex}: ${e.message}`); } }
                else if (side === 'sell' && lotQty > 0) { cur.lotQty = lotQty; cur.lotPrice = lotPrice; try { await placeOrMergeSell(bot, cur, broker, filters, levels, price, nowMs); } catch (e) { await addLog(bot, 'warn', `Could not re-place sell at level ${cur.levelIndex}: ${e.message}`); } }
                await addLog(bot, 'warn', `Resting ${side} order at level ${cur.levelIndex} ended ${order.status}; re-placing.`);
                changed = true;
            }
        }
        if (changed) {
            levels = await GridLevel.find({ gridBotId: String(bot._id) }).sort({ levelIndex: 1 });
            const inv = inventoryFromLevels(levels);
            bot.inventoryQty = r8(inv.qty); bot.avgInventoryCost = inv.avg;
            await maybeRecordPnl(bot, levels, price, nowMs, true);
            await saveBot(bot, {
                realizedProfit: bot.realizedProfit, totalFees: bot.totalFees, completedCycles: bot.completedCycles, inventoryQty: bot.inventoryQty,
                avgInventoryCost: bot.avgInventoryCost, feeTopUps: num(bot.feeTopUps, 0), fillsCount: num(bot.fillsCount, 0),
                buysCount: num(bot.buysCount, 0), sellsCount: num(bot.sellsCount, 0), pnlHistory: bot.pnlHistory, entryFills: bot.entryFills, quoteBudget: bot.quoteBudget,
            });
        }
        // ── whole-grid exits on post-fill inventory (GRID-05) ──
        if (bot.status === 'running') {
            if (fillFetchFailed) {
                await addLog(bot, 'warn', 'Whole-grid exit check deferred this poll: a resting-order fill could not be read, so inventory may be stale.');
            } else {
                levels = await GridLevel.find({ gridBotId: String(bot._id) }).sort({ levelIndex: 1 });
                const exitPrice = num(await broker.getPrice(bot.symbol).catch(() => price), price) || price;
                if (bot.stopLossEnabled && num(bot.stopLossPrice) > 0 && exitPrice <= num(bot.stopLossPrice)) {
                    await closeGrid(bot, broker, filters, levels, exitPrice, 'stop_loss', closeBehaviorFor(bot, 'stop_loss'), nowMs);
                    return { ok: true, triggered: 'stop_loss', price: exitPrice };
                }
                if (bot.takeProfitEnabled && num(bot.takeProfitPrice) > 0 && exitPrice >= num(bot.takeProfitPrice)) {
                    await closeGrid(bot, broker, filters, levels, exitPrice, 'take_profit', closeBehaviorFor(bot, 'take_profit'), nowMs);
                    return { ok: true, triggered: 'take_profit', price: exitPrice };
                }
                if (bot.autoCloseEnabled && bot.autoCloseAt && nowMs >= new Date(bot.autoCloseAt).getTime()) {
                    await closeGrid(bot, broker, filters, levels, exitPrice, 'auto_close', closeBehaviorFor(bot, 'auto_close'), nowMs);
                    return { ok: true, triggered: 'auto_close', price: exitPrice };
                }
            }
            levels = await GridLevel.find({ gridBotId: String(bot._id) }).sort({ levelIndex: 1 });
            const holes = await healSpotLadder(bot, broker, filters, levels, price, nowMs);
            if (holes > 0) patch.lastError = `Spot grid ladder degraded: ${holes} level(s) missing an exit/buy or base shortfall; healing retries every poll.`;
            levels = await GridLevel.find({ gridBotId: String(bot._id) }).sort({ levelIndex: 1 });
        }
        // ── trailing ──
        if (bot.status === 'running' && (bot.trailingUp || bot.trailingDown)) {
            const fresh = num(await broker.getPrice(bot.symbol).catch(() => price), price);
            if (fresh > 0 && (fresh > num(bot.upperPrice) || fresh < num(bot.lowerPrice))) {
                if (await maybeTrailSpot(bot, broker, filters, fresh, nowMs)) { levels = await GridLevel.find({ gridBotId: String(bot._id) }).sort({ levelIndex: 1 }); }
            }
        }
        if (!changed) await maybeRecordPnl(bot, levels, price, nowMs, false);
        const st = statsFor(bot, levels, price);
        if (!patch.lastError) patch.lastError = ''; patch.inventoryQty = r8(st.inventoryQty); patch.avgInventoryCost = st.avgCost; patch.pnlHistory = bot.pnlHistory;
        await saveBot(bot, patch);
        return { ok: true, changed, price, stats: st };
    } catch (error) {
        patch.lastError = String(error.message || error).slice(0, 500);
        await saveBot(bot, patch).catch(() => {});
        await addLog(bot, 'error', `Engine error: ${patch.lastError}`);
        return { ok: false, error: patch.lastError };
    }
}

// ── user actions ─────────────────────────────────────────────────────────────
function startBot(userId, botId) { return withSpotLock(botId, () => startBotUnlocked(userId, botId)); }
async function startBotUnlocked(userId, botId) {
    const bot = await GridBot.findOne({ _id: botId, userId }).lean();
    if (!bot) throw new Error('Grid bot not found.');
    if (bot.status !== 'stopped') throw new Error('This grid bot is already active. Stop it before starting a new run.');
    await assertNoConflict(userId, bot.symbol, bot.exchangeAccount || 'binance:mainnet', bot._id);
    const broker = await resolveBroker(bot);
    const filters = await broker.getFilters(bot.symbol);
    const price = num(await broker.getPrice(bot.symbol), 0);
    validateSpotSetup(bot, filters, price);
    // round bounds to tick so the traded range is exact, then re-validate the
    // rounded config (GRID-11) before claiming/placing anything.
    bot.lowerPrice = tickRound(bot.lowerPrice, filters); bot.upperPrice = tickRound(bot.upperPrice, filters);
    if (bot.takeProfitEnabled) bot.takeProfitPrice = tickRound(bot.takeProfitPrice, filters);
    if (bot.stopLossEnabled) bot.stopLossPrice = tickRound(bot.stopLossPrice, filters);
    validateSpotSetup(bot, filters, price);
    // GRID-12/31: quote preflight for the buy side (fail closed when the
    // broker can report a balance; brokers without one are demo fakes only in tests).
    if (bot.fundingMode !== 'base' && (typeof broker.getAvailableBalance === 'function' || typeof broker.getBalance === 'function')) {
        const alloc = allocationFor({ ...bot, currentPrice: price });
        const neededQuote = bot.fundingMode === 'quote' ? num(bot.investmentAmount, 0) : Math.max(0, num(bot.investmentAmount, 0) - alloc.baseBudget); // GRID-41: quote funding also pays the initial buy
        let avail;
        try { avail = Number(typeof broker.getAvailableBalance === 'function' ? await broker.getAvailableBalance() : await broker.getBalance()); }
        catch (e) { throw new Error(`Could not verify available quote balance before starting the grid (${e.message}); start blocked.`); }
        if (!Number.isFinite(avail)) throw new Error('Could not verify available quote balance before starting the grid; start blocked.');
        if (neededQuote > avail + 0.01) throw new Error(`Not enough quote balance: this grid needs ${neededQuote.toFixed(2)} USDT${bot.fundingMode === 'quote' ? ' (initial buy + buy side)' : ' for the buy side'}, but ${Math.max(0, avail).toFixed(2)} USDT is available. Lower the investment.`);
    }
    // Atomic stopped → starting claim: two concurrent starts can never both pass.
    // Any failure below resets the claim to stopped. GRID-29: the claim also takes
    // the unique active slot ("userId:SYMBOL:account") so two DIFFERENT bots of the
    // same account+symbol cannot both start concurrently (duplicate key → conflict).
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
    const now = new Date();
    const patch = {
        status: 'running', startedAt: now, stoppedAt: null, closedAt: null, closeReason: '', lastError: '', initialPrice: price,
        realizedProfit: 0, totalFees: 0, completedCycles: 0, gridShiftCount: 0, inventoryQty: 0, avgInventoryCost: 0,
        feeTopUps: 0, buysCount: 0, sellsCount: 0, fillsCount: 0, pnlHistory: [], entryFills: [], lowerPrice: bot.lowerPrice, upperPrice: bot.upperPrice,
        takeProfitPrice: bot.takeProfitPrice, stopLossPrice: bot.stopLossPrice,
        autoCloseAt: bot.autoCloseEnabled ? new Date(now.getTime() + Math.max(1, num(bot.autoCloseHours, 24)) * 3600000) : null,
    };
    Object.assign(bot, patch);
    await GridBot.updateOne({ _id: bot._id }, { $set: patch });
    await GridLevel.deleteMany({ gridBotId: String(bot._id) });
    await addLog(bot, 'info', `Spot grid bot started on ${bot.symbol} — ${bot.gridCount} levels ${bot.lowerPrice}–${bot.upperPrice} (${bot.gridMode}), investment ${bot.investmentAmount} USDT, fund with ${bot.fundingMode}.`);
    try {
        await initSpotGrid(bot, broker, filters, price, now.getTime());
    } catch (e) {
        // GRID-02: never just delete the records of a half-started grid. Cancel every
        // order we placed and sell back any initial base. Only when rollback is proven
        // complete may the levels be removed; otherwise keep the bot in `error` state
        // with the live order IDs so the user can press Stop to finish cleanup.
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
        let baseReturned = true;
        const baseQty = num(bot.initialBaseQty, 0);
        if (baseQty > 0 && bot.fundingMode === 'quote') {
            try {
                const sellQty = stepFloor(baseQty, filters);
                if (sellQty > 0) await broker.placeMarket({ symbol: bot.symbol, side: 'sell', quantity: sellQty });
            } catch (_) { baseReturned = false; }
        }
        if (!cancelFailed.length && baseReturned) {
            await GridLevel.deleteMany({ gridBotId: String(bot._id) });
            await GridBot.updateOne({ _id: bot._id }, { $set: { status: 'stopped', activeSlot: null, stoppedAt: new Date(), lastError: `Start failed: ${errMsg}` } });
            await addLog(bot, 'error', `Could not start grid: ${errMsg}. Placed orders were cancelled and any initial base was returned.`);
            throw e;
        }
        const detail = `Start failed (${errMsg}). Rollback incomplete — live orders may remain: ${cancelFailed.join(', ') || 'none'}; initial base returned: ${baseReturned ? 'yes' : 'no'}. Press Stop to retry cleanup.`;
        await GridBot.updateOne({ _id: bot._id }, { $set: { status: 'error', lastError: detail.slice(0, 500) } });
        await addLog(bot, 'error', detail);
        throw new Error(detail);
    }
    await maybeRecordPnl(bot, await GridLevel.find({ gridBotId: String(bot._id) }).sort({ levelIndex: 1 }), price, now.getTime(), true);
    await saveBot(bot, { inventoryQty: bot.inventoryQty, avgInventoryCost: bot.avgInventoryCost, totalFees: bot.totalFees, initialBaseQty: bot.initialBaseQty, initialBaseBudget: bot.initialBaseBudget, quoteBudget: bot.quoteBudget, reservedBaseQty: bot.reservedBaseQty, reservedQuoteQty: bot.reservedQuoteQty, feeRate: bot.feeRate, pnlHistory: bot.pnlHistory, entryFills: bot.entryFills, autoCloseAt: bot.autoCloseAt });
    return { ok: true, bot: await GridBot.findById(bot._id).lean(), levels: await GridLevel.find({ gridBotId: String(bot._id) }).sort({ levelIndex: 1 }).lean() };
}

function pauseBot(userId, botId) { return withSpotLock(botId, () => pauseBotUnlocked(userId, botId)); }
async function pauseBotUnlocked(userId, botId) {
    const bot = await GridBot.findOne({ _id: botId, userId }).lean();
    if (!bot) throw new Error('Grid bot not found.');
    if (bot.status === 'stopped') throw new Error('Bot is stopped.');
    if (bot.status === 'paused') return { ok: true, bot };
    const broker = await resolveBroker(bot);
    const levels = await GridLevel.find({ gridBotId: String(bot._id) }).sort({ levelIndex: 1 });
    // GRID-04: pause only when every resting order is confirmed cancelled; otherwise
    // the bot stays running so the uncancelled orders remain managed.
    const failed = [];
    for (const l of levels) { const r = await cancelResting(broker, bot, l, true); await saveLevel(l); if (r && r.ok === false) failed.push(String(l.orderId)); }
    if (failed.length) throw new Error(`Could not pause: ${failed.length} resting order(s) could not be cancelled (${failed.join(', ')}). The grid stays running so those orders remain managed; try again.`);
    await GridBot.updateOne({ _id: bot._id }, { $set: { status: 'paused', pausedAt: new Date() } });
    await addLog(bot, 'info', 'Grid bot paused — resting orders cancelled; base inventory stays attached to its sell levels. Auto-close clock is paused too.');
    return { ok: true, bot: await GridBot.findById(bot._id).lean() };
}

function resumeBot(userId, botId) { return withSpotLock(botId, () => resumeBotUnlocked(userId, botId)); }
async function resumeBotUnlocked(userId, botId) {
    const bot = await GridBot.findOne({ _id: botId, userId }).lean();
    if (!bot) throw new Error('Grid bot not found.');
    if (bot.status !== 'paused') throw new Error('Bot is not paused.');
    const broker = await resolveBroker(bot);
    const filters = await broker.getFilters(bot.symbol);
    const price = num(await broker.getPrice(bot.symbol), 0);
    // GRID-15: resume revalidates (price>0, range, TP/SL, final filters) and
    // settles paused-period fills before rebuilding; a zero/out-of-range
    // price must never build an all-sell ladder marked running.
    validateSpotSetup(bot, filters, price);
    const levels = await GridLevel.find({ gridBotId: String(bot._id) }).sort({ levelIndex: 1 });
    for (const l of levels) {
        if (!l.orderId) continue;
        let order = null;
        try { order = await broker.getOrder(bot.symbol, l.orderId); } catch (_) { order = null; }
        const executed = num(order && order.executedQty, 0);
        if (order && (order.status === 'FILLED' || (brokerLib.isTerminalStatus(order.status) && executed > 0))) {
            await handleFill(bot, l, levels, { ...order, origQty: order.origQty || l.qty }, broker, filters, Date.now());
            await addLog(bot, 'warn', `Settled a fill that landed while paused at level ${l.levelIndex} before resuming.`);
        } else if (order && !brokerLib.isTerminalStatus(order.status)) {
            const r = await cancelResting(broker, bot, l, true);
            if (r && r.ok === false) throw new Error(`Could not resume: resting order ${l.orderId} could not be cancelled/settled. Bot stays paused.`);
            await saveLevel(l);
        } else { clearResting(l, true); await saveLevel(l); }
    }
    const pausedMs = bot.pausedAt ? Math.max(0, Date.now() - new Date(bot.pausedAt).getTime()) : 0;
    const autoCloseAt = bot.autoCloseEnabled && bot.autoCloseAt ? new Date(new Date(bot.autoCloseAt).getTime() + pausedMs) : bot.autoCloseAt;
    bot.status = 'running';
    try { await rebuildSpotLadder(bot, broker, filters, price, levels, Date.now()); }
    catch (e) { bot.status = 'paused'; throw new Error(`Could not resume: ${e.message}. Bot stays paused.`); }
    await GridBot.updateOne({ _id: bot._id }, { $set: { status: 'running', lastError: '', pausedAt: null, autoCloseAt } });
    bot.autoCloseAt = autoCloseAt;
    await saveBot(bot, { inventoryQty: bot.inventoryQty, avgInventoryCost: bot.avgInventoryCost, realizedProfit: bot.realizedProfit, totalFees: bot.totalFees, completedCycles: bot.completedCycles, pnlHistory: bot.pnlHistory });
    return { ok: true, bot: await GridBot.findById(bot._id).lean() };
}

function stopBot(userId, botId, opts = {}) { return withSpotLock(botId, () => stopBotUnlocked(userId, botId, opts)); }
async function stopBotUnlocked(userId, botId, { closePosition = false } = {}) {
    const bot = await GridBot.findOne({ _id: botId, userId }).lean();
    if (!bot) throw new Error('Grid bot not found.');
    if (bot.status === 'stopped') { return { ok: true, bot: await GridBot.findById(bot._id).lean() }; }
    const broker = await resolveBroker(bot);
    const filters = await broker.getFilters(bot.symbol);
    const levels = await GridLevel.find({ gridBotId: String(bot._id) }).sort({ levelIndex: 1 });
    let price = 0; try { price = num(await broker.getPrice(bot.symbol), 0); } catch (_) {}
    const reason = closePosition ? 'stop_sell' : 'stop_keep';
    const behavior = closePosition ? 'convert_quote' : 'cancel';
    await closeGrid(bot, broker, filters, levels, price, reason, behavior, Date.now());
    return { ok: true, bot: await GridBot.findById(bot._id).lean() };
}

function deleteBot(userId, botId) { return withSpotLock(botId, () => deleteBotUnlocked(userId, botId)); }
async function deleteBotUnlocked(userId, botId) {
    const bot = await GridBot.findOne({ _id: botId, userId }).lean();
    if (!bot) throw new Error('Grid bot not found.');
    if (bot.status !== 'stopped') throw new Error('Stop the bot before deleting it.');
    // GRID-14/48: never delete the only record of kept base inventory.
    const levels = await GridLevel.find({ gridBotId: String(bot._id) }).lean();
    const held = levels.reduce((sum, l) => sum + num(l.lotQty, 0), 0);
    if (held > 0 || num(bot.reservedBaseQty, 0) > 0) throw new Error(`This bot still holds kept base inventory (${r8(Math.max(held, num(bot.reservedBaseQty, 0)))} ${bot.baseAsset || ''}). Sell/close it first — deleting now would orphan it.`);
    await GridLevel.deleteMany({ gridBotId: String(bot._id) });
    await GridFill.deleteMany({ gridBotId: String(bot._id) });
    await GridBot.deleteOne({ _id: bot._id, userId });
    return { ok: true };
}

// ── polling loop ─────────────────────────────────────────────────────────────
const activeSet = activeBots;
async function pollAll() {
    const bots = await GridBot.find({ status: 'running', spotGrid: true }).lean();
    for (const bot of bots) {
        const id = String(bot._id);
        if (activeSet.has(id)) continue;
        activeSet.add(id);
        try { await pollBot(bot, Date.now()); } catch (e) { console.warn(`[spotGrid] ${id}: ${e.message}`); } finally { activeSet.delete(id); }
    }
}

module.exports = {
    setIO, setBrokerFactory, pollBot, pollAll,
    startBot, pauseBot, resumeBot, stopBot, deleteBot, addLog, assertNoConflict,
    computeSpotLevels, profitPerStepAfterFeesPct, defaultTakeProfitStopLoss, allocationFor, previewSpotGrid, validateSpotSetup, statsFor,
    __test: {
        computeSpotLevels, profitPerStepAfterFeesPct, defaultTakeProfitStopLoss, allocationFor, previewSpotGrid, validateSpotSetup,
        initSpotGrid, handleFill, handleBuyFill, handleSellFill, closeGrid, rebuildSpotLadder, maybeTrailSpot, statsFor, inventoryFromLevels, ensureBaseForSell, placeOrMergeSell, placeOrMergeBuy, liquidateInventory, healSpotLadder, maybeRecordPnl,
    },
};
