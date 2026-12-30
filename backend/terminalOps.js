'use strict';

// Position-scoped Binance Futures terminal operations [TERM-01..06, TERM-11..13, DASH-02,06,07].
// Every function takes a dependencies object `ctx` so it can be unit-tested with a fake venue:
//   ctx.request(method, path, params) -> Promise<data>   (throws on venue error)
//   ctx.getFilters(symbol)             -> Promise<{stepSize,tickSize,minQty}>
//   ctx.dual()                         -> Promise<boolean> (hedge mode?)
//   ctx.roundToTick(v,tick) / ctx.roundDownToStep(v,step)
// Position identity is symbol + side ('Buy'|'Sell'), never symbol alone. Exits are always
// reduce-only and sized to the position/request quantity. Protection is quantity-scoped
// (never closePosition=true) and new legs are placed before old legs are removed.

const closeSideOf = (side) => (side === 'Buy' ? 'SELL' : 'BUY');
const normSide = (side) => {
    const s = String(side == null ? '' : side).trim().toLowerCase();
    if (s === 'buy' || s === 'long') return 'Buy';
    if (s === 'sell' || s === 'short') return 'Sell';
    return '';
};
const num = (v, f = 0) => { const n = Number(v); return Number.isFinite(n) ? n : f; };

function positionsFromRisk(risk, algos, protectionUnknown = false) {
    return (Array.isArray(risk) ? risk : [])
        .filter((p) => Number(p.positionAmt) !== 0)
        .map((p) => {
            const amount = Number(p.positionAmt) || 0;
            const side = amount > 0 ? 'Buy' : 'Sell';
            const mark = Number(p.markPrice) || 0;
            const positionSide = String(p.positionSide || (side === 'Buy' ? 'LONG' : 'SHORT'));
            const related = (algos || []).filter((a) => a.symbol === p.symbol && orderBelongsToPosition(a, side, positionSide));
            const sl = related.find((a) => String(a.type || a.orderType || '').includes('STOP'));
            const tp = related.find((a) => String(a.type || a.orderType || '').includes('TAKE_PROFIT'));
            return {
                symbol: p.symbol,
                side,
                positionSide,
                size: Math.abs(amount),
                avgPrice: Number(p.entryPrice) || 0,
                markPrice: mark,
                leverage: Number(p.leverage) || 1,
                unrealisedPnl: Number(p.unRealizedProfit) || 0,
                positionValue: Math.abs(amount) * mark,
                positionIM: Number(p.positionInitialMargin) || 0,
                protectionUnknown: Boolean(protectionUnknown),
                stopLoss: protectionUnknown ? null : (Number(sl?.triggerPrice ?? sl?.stopPrice) || 0),
                takeProfit: protectionUnknown ? null : (Number(tp?.triggerPrice ?? tp?.stopPrice) || 0),
            };
        });
}

// Does an algo order protect the given position leg? Matches by the position-closing side
// and (in hedge mode) positionSide, never by symbol alone.
function orderBelongsToPosition(order, positionSide /* 'Buy'|'Sell' */, hedgeSide /* 'LONG'|'SHORT' */ = '') {
    if (!order) return false;
    const wantClose = closeSideOf(positionSide);
    const got = String(order.side || '').toUpperCase();
    if (got && got !== wantClose) return false;
    if (order.positionSide && hedgeSide && String(order.positionSide).toUpperCase() !== String(hedgeSide).toUpperCase()) return false;
    return true;
}

function validateProtectionTriggers(position, sl, tp) {
    const ref = num(position.markPrice) || num(position.avgPrice);
    if (sl > 0 || tp > 0) {
        if (!(ref > 0)) throw new Error('Cannot validate stop-loss/take-profit: no reference price is available.');
    }
    const isLong = position.side === 'Buy';
    if (sl > 0) {
        if (!Number.isFinite(Number(sl))) throw new Error('Stop-loss must be a number.');
        if (isLong ? !(sl < ref) : !(sl > ref)) throw new Error(`Stop-loss must be ${isLong ? 'below' : 'above'} the current price (${ref}).`);
    }
    if (tp > 0) {
        if (!Number.isFinite(Number(tp))) throw new Error('Take-profit must be a number.');
        if (isLong ? !(tp > ref) : !(tp < ref)) throw new Error(`Take-profit must be ${isLong ? 'above' : 'below'} the current price (${ref}).`);
    }
}

async function getAlgoOrders(ctx, symbol) {
    const data = await ctx.request('GET', '/fapi/v1/openAlgoOrders', symbol ? { symbol } : {});
    return Array.isArray(data) ? data : (data?.orders || []);
}

async function listPositions(ctx) {
    const risk = await ctx.request('GET', '/fapi/v2/positionRisk');
    let algos = []; let protectionUnknown = false;
    try { algos = await getAlgoOrders(ctx, null); } catch (_) { protectionUnknown = true; }
    return positionsFromRisk(risk, algos, protectionUnknown);
}

// Find the single matching leg for a close/protection request. Fails closed on ambiguity.
async function findTargetPosition(ctx, symbol, side = '') {
    const risk = await ctx.request('GET', '/fapi/v2/positionRisk', { symbol });
    const all = positionsFromRisk(risk, []);
    const sym = String(symbol || '').toUpperCase();
    const matches = all.filter((p) => String(p.symbol).toUpperCase() === sym);
    const want = normSide(side);
    if (want) {
        const found = matches.find((p) => p.side === want);
        if (!found) throw new Error(`No open ${want === 'Buy' ? 'long' : 'short'} position for ${sym}.`);
        return found;
    }
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) throw new Error(`Both long and short positions exist for ${sym} — specify side (Buy/Sell) to identify the position.`);
    throw new Error(`No open Binance position for ${sym}.`);
}

// Cancel exactly the given algo order IDs. Returns { cancelled, failed } — never swallows.
async function cancelAlgoOrders(ctx, symbol, algoIds) {
    const cancelled = []; const failed = [];
    for (const algoId of algoIds) {
        if (!algoId) continue;
        try { await ctx.request('DELETE', '/fapi/v1/algoOrder', { symbol, algoId }); cancelled.push(String(algoId)); }
        catch (e) { failed.push({ algoId: String(algoId), error: String(e.message || e) }); }
    }
    return { cancelled, failed };
}

// Place quantity-scoped reduce-only protection legs. SL is placed, then TP; if TP fails the
// already-created SL is cancelled (verified) and any stray IDs are reported on the error.
async function placeProtection(ctx, position, { sl = 0, tp = 0, retry = false } = {}) {
    const filters = await ctx.getFilters(position.symbol);
    const dual = await ctx.dual();
    const side = normSide(position.side);
    if (!side) throw new Error('Protection requires a position side (Buy/Sell).');
    const markForValidation = num(position.markPrice) || num(position.avgPrice);
    const checkPos = { ...position, side, markPrice: markForValidation };
    const slPx = sl > 0 ? ctx.roundToTick(sl, filters.tickSize) : 0;
    const tpPx = tp > 0 ? ctx.roundToTick(tp, filters.tickSize) : 0;
    // Validate AFTER rounding too, so rounding never crosses the market.
    validateProtectionTriggers(checkPos, slPx, tpPx);
    const qty = ctx.roundDownToStep(position.size, filters.stepSize);
    if (!(Number(qty) > 0)) throw new Error('Protection quantity is too small after lot-size rounding.');
    const hedgeSide = position.positionSide || (side === 'Buy' ? 'LONG' : 'SHORT');
    const place = (type, trigger) => {
        const params = {
            algoType: 'CONDITIONAL', symbol: position.symbol,
            side: closeSideOf(side), type, triggerPrice: trigger,
            quantity: qty, workingType: 'MARK_PRICE',
            // Quantity + reduce-only: can only close this position's size, never open/flip.
            reduceOnly: 'true',
        };
        if (dual) { params.positionSide = hedgeSide; delete params.reduceOnly; } // Binance rejects reduceOnly in hedge mode
        return ctx.request('POST', '/fapi/v1/algoOrder', params);
    };
    const created = [];
    try {
        if (slPx > 0) { const r = await place('STOP_MARKET', slPx); created.push({ leg: 'SL', algoId: String(r?.algoId || r?.orderId || ''), price: slPx, raw: r }); }
        if (tpPx > 0) { const r = await place('TAKE_PROFIT_MARKET', tpPx); created.push({ leg: 'TP', algoId: String(r?.algoId || r?.orderId || ''), price: tpPx, raw: r }); }
        return created;
    } catch (error) {
        // TERM-03: clean up any leg that did get created before reporting failure.
        const ids = created.map((c) => c.algoId).filter(Boolean);
        const cleanup = await cancelAlgoOrders(ctx, position.symbol, ids);
        const strayOrderIds = cleanup.failed.map((f) => f.algoId);
        const wrapped = new Error(`Protection order failed: ${error.message}${strayOrderIds.length ? ` — stray protection orders still live: ${strayOrderIds.join(', ')}` : ''}`);
        wrapped.protectionFailed = true;
        wrapped.strayOrderIds = strayOrderIds;
        wrapped.createdThenCancelled = cleanup.cancelled;
        throw wrapped;
    }
}

// Close exactly one position leg by quantity, reduce-only. Protection is cancelled only
// AFTER the close fill is confirmed and only for orders guarding that leg [TERM-02, TERM-04, DASH-07].
async function closePositionScoped(ctx, { symbol, side = '', quantity = null, cleanupProtection = true } = {}) {
    const target = await findTargetPosition(ctx, symbol, side);
    const filters = await ctx.getFilters(target.symbol);
    const dual = await ctx.dual();
    let wantQty = target.size;
    if (quantity != null) {
        const q = Number(quantity);
        if (!(q > 0)) throw new Error('Close quantity must be greater than zero.');
        if (q > target.size + Math.max(1e-12, target.size * 1e-9)) throw new Error(`Close quantity ${q} exceeds the open position size ${target.size} — position may have changed; refresh and retry.`);
        wantQty = q;
    }
    const qty = ctx.roundDownToStep(wantQty, filters.stepSize);
    if (!(Number(qty) > 0)) throw new Error('Close quantity is below the exchange lot size.');
    const params = {
        symbol: target.symbol, side: closeSideOf(target.side), type: 'MARKET',
        quantity: qty, newOrderRespType: 'RESULT',
    };
    if (dual) params.positionSide = target.positionSide || (target.side === 'Buy' ? 'LONG' : 'SHORT');
    else params.reduceOnly = 'true';
    // Close is submitted BEFORE touching any protection order.
    const order = await ctx.request('POST', '/fapi/v1/order', params);
    const status = String(order?.status || '').toUpperCase();
    const executed = num(order?.executedQty, 0);
    const filled = status === 'FILLED' || executed > 0;
    if (!filled) {
        const e = new Error(`Close order was not filled (status ${status || 'unknown'}); protection was left in place.`);
        e.order = order;
        throw e;
    }
    const cleanupWarnings = [];
    const closedAll = (target.size - Math.min(executed || Number(qty), target.size)) <= Math.max(1e-12, target.size * 1e-9);
    if (cleanupProtection && closedAll) {
        try {
            const algos = await getAlgoOrders(ctx, target.symbol);
            const ids = algos.filter((a) => orderBelongsToPosition(a, target.side, target.positionSide)).map((a) => String(a.algoId || '')).filter(Boolean);
            const cleanup = await cancelAlgoOrders(ctx, target.symbol, ids);
            for (const f of cleanup.failed) cleanupWarnings.push(`Could not cancel protection order ${f.algoId}: ${f.error}`);
        } catch (e) {
            cleanupWarnings.push(`Close filled but existing protection could not be read/cleaned: ${e.message}`);
        }
    }
    return { order, side: target.side, requestedQty: num(qty), executedQty: executed || num(qty), averagePrice: num(order?.avgPrice), cleanupWarnings };
}

// Parse a protection field from a request body. Absent/blank = keep; null or explicit
// clear flag = remove; anything else must be a positive finite number or the request is rejected [TERM-12,13, SYS-31].
function parseProtectionField(body, name, clearFlagName) {
    if (body && body[clearFlagName] === true) return { mode: 'clear', value: 0 };
    if (!body || !(name in body)) return { mode: 'keep', value: null };
    const raw = body[name];
    if (raw === null) return { mode: 'clear', value: 0 };
    if (typeof raw === 'string' && raw.trim() === '') return { mode: 'keep', value: null };
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`${name === 'sl' ? 'Stop-loss' : 'Take-profit'} must be a positive number (or left blank to keep the current one).`);
    return { mode: 'set', value: n };
}

// Replace protection for one position leg. New legs are placed and verified BEFORE old
// legs for that same position are cancelled. Nothing is deleted on validation/lookup failure.
async function replaceProtection(ctx, { symbol, side = '', sl, tp, clearSl = false, clearTp = false, body = null } = {}) {
    const target = await findTargetPosition(ctx, symbol, side);
    // Fail closed if the current protection state cannot be read [TERM-05].
    const algos = await getAlgoOrders(ctx, target.symbol); // throws -> nothing mutated
    const mark = typeof ctx.markPrice === 'function' ? await ctx.markPrice(target.symbol) : 0;
    if (mark > 0) target.markPrice = mark;
    const existing = algos.filter((a) => orderBelongsToPosition(a, target.side, target.positionSide));
    const oldSL = existing.find((a) => String(a.type || a.orderType || '').includes('STOP'));
    const oldTP = existing.find((a) => String(a.type || a.orderType || '').includes('TAKE_PROFIT'));
    const oldSlVal = Number(oldSL?.triggerPrice ?? oldSL?.stopPrice) || 0;
    const oldTpVal = Number(oldTP?.triggerPrice ?? oldTP?.stopPrice) || 0;

    let slReq, tpReq;
    if (body) { slReq = parseProtectionField(body, 'sl', 'clearSl'); tpReq = parseProtectionField(body, 'tp', 'clearTp'); }
    else {
        slReq = clearSl ? { mode: 'clear', value: 0 } : (sl === undefined ? { mode: 'keep', value: null } : { mode: 'set', value: Number(sl) });
        tpReq = clearTp ? { mode: 'clear', value: 0 } : (tp === undefined ? { mode: 'keep', value: null } : { mode: 'set', value: Number(tp) });
    }
    const desiredSL = slReq.mode === 'keep' ? oldSlVal : (slReq.mode === 'clear' ? 0 : slReq.value);
    const desiredTP = tpReq.mode === 'keep' ? oldTpVal : (tpReq.mode === 'clear' ? 0 : tpReq.value);
    const filters = await ctx.getFilters(target.symbol);
    const roundedSL = desiredSL > 0 ? ctx.roundToTick(desiredSL, filters.tickSize) : 0;
    const roundedTP = desiredTP > 0 ? ctx.roundToTick(desiredTP, filters.tickSize) : 0;
    validateProtectionTriggers(target, roundedSL, roundedTP);

    const needSL = roundedSL > 0 && (Math.abs(roundedSL - oldSlVal) > 1e-12 || !oldSL);
    const needTP = roundedTP > 0 && (Math.abs(roundedTP - oldTpVal) > 1e-12 || !oldTP);
    // 1) Place missing/changed legs first (quantity-scoped, reduce-only).
    const newlyPlaced = [];
    if (needSL || needTP) {
        const created = await placeProtection(ctx, target, { sl: needSL ? roundedSL : 0, tp: needTP ? roundedTP : 0 });
        newlyPlaced.push(...created);
    }
    // 2) Only after new legs are accepted, delete the old orders they replace (or cleared legs).
    const oldToDelete = [];
    if (oldSL && (needSL || roundedSL === 0)) oldToDelete.push(String(oldSL.algoId));
    if (oldTP && (needTP || roundedTP === 0)) oldToDelete.push(String(oldTP.algoId));
    const cleanup = await cancelAlgoOrders(ctx, target.symbol, oldToDelete);
    if (cleanup.failed.length) {
        const e = new Error(`New protection is live, but old protection order(s) could not be cancelled: ${cleanup.failed.map((f) => `${f.algoId} (${f.error})`).join(', ')}`);
        e.partialSuccess = true; e.newOrderIds = newlyPlaced.map((c) => c.algoId); e.failedCancelIds = cleanup.failed.map((f) => f.algoId);
        throw e;
    }
    return { position: target, stopLoss: roundedSL, takeProfit: roundedTP, placed: newlyPlaced, cancelled: cleanup.cancelled };
}

module.exports = { positionsFromRisk, orderBelongsToPosition, validateProtectionTriggers, getAlgoOrders, listPositions, findTargetPosition, cancelAlgoOrders, placeProtection, closePositionScoped, parseProtectionField, replaceProtection };
