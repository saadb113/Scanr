'use strict';

// TERM-01: protection top-up for resting Binance LIMIT entries.
//
// A limit entry accepted unfilled (or only partly filled) cannot carry SL/TP for
// quantity that does not exist yet. The terminal order route records a
// PendingProtection intent (orderId, sl, tp, already-protected qty). This module
// reconciles those intents against the exchange:
//   • new fill quantity (executedQty − protectedQty) → place quantity-scoped,
//     reduce-only protection for exactly that delta;
//   • protection fails → close only that newly filled quantity reduce-only
//     (fail closed), never touching a pre-existing position or its protection;
//   • order terminal (FILLED / CANCELED / EXPIRED / REJECTED) → record 'done'.
// Calls are throttled per user and run from the terminal read routes, right
// after a limit entry is accepted, and from a background sweep in server.js.

const terminalOps = require('../terminalOps');
const { PendingProtection } = require('../models');

const TERMINAL_STATUSES = new Set(['FILLED', 'CANCELED', 'CANCELLED', 'EXPIRED', 'EXPIRED_IN_MATCH', 'REJECTED']);
const _lastRun = new Map();

function _roundDown(ctx, value, stepSize) {
    const n = Number(ctx?.roundDownToStep ? ctx.roundDownToStep(value, stepSize) : value);
    return Number.isFinite(n) && n > 0 ? n : 0;
}

// Intent to persist for a just-accepted LIMIT entry, or null when the entry is
// already fully filled (the route has protected everything) or carries no
// protection. `filledQty` is what the route has ALREADY protected (0 when the
// order is resting unfilled).
function pendingIntentForLimitEntry({
    userId, orderId, symbol, side, positionSide = '', sl = 0, tp = 0,
    orderedQty = 0, filledQty = 0, status = '', entryRef = 0,
} = {}) {
    if (!userId || !orderId || !symbol || !side) return null;
    const slNum = Number(sl) || 0;
    const tpNum = Number(tp) || 0;
    if (!(slNum > 0 || tpNum > 0)) return null;
    if (String(status || '').toUpperCase() === 'FILLED') return null;
    const ordered = Number(orderedQty) || 0;
    const filled = Math.max(0, Number(filledQty) || 0);
    if (!(ordered > 0)) return null;
    // Dust left over after lot-size rounding is not a pending fill.
    if (filled >= ordered - Math.max(1e-12, ordered * 1e-9)) return null;
    return {
        userId: String(userId),
        orderId: String(orderId),
        symbol: String(symbol).toUpperCase(),
        side: side === 'Sell' ? 'Sell' : 'Buy',
        positionSide: String(positionSide || ''),
        sl: Math.max(0, slNum),
        tp: Math.max(0, tpNum),
        orderedQty: ordered,
        protectedQty: filled,
        entryRef: Number(entryRef) || 0,
    };
}

// Upsert the intent (idempotent on userId+orderId — a retried route call never
// resets what has already been protected).
async function recordPendingProtection(intent) {
    if (!intent || !intent.userId || !intent.orderId || !intent.symbol || !intent.side) return null;
    const now = new Date();
    return PendingProtection.findOneAndUpdate(
        { userId: String(intent.userId), orderId: String(intent.orderId) },
        {
            $set: {
                symbol: String(intent.symbol).toUpperCase(),
                side: intent.side === 'Sell' ? 'Sell' : 'Buy',
                positionSide: String(intent.positionSide || ''),
                sl: Math.max(0, Number(intent.sl) || 0),
                tp: Math.max(0, Number(intent.tp) || 0),
                orderedQty: Number(intent.orderedQty) || 0,
                entryRef: Number(intent.entryRef) || 0,
                updatedAt: now,
            },
            $setOnInsert: {
                userId: String(intent.userId),
                orderId: String(intent.orderId),
                protectedQty: Math.max(0, Number(intent.protectedQty) || 0),
                status: 'open',
                lastError: '',
                createdAt: now,
            },
        },
        { upsert: true, new: true },
    ).catch(() => null);
}

async function _save(rec, fields) {
    try {
        await PendingProtection.updateOne({ _id: rec._id }, { $set: { ...fields, updatedAt: new Date() } });
    } catch (_) { /* next sweep retries */ }
}

async function reconcileOne(rec, ctx, ops) {
    const symbol = rec.symbol;
    let protectedQty = Math.max(0, Number(rec.protectedQty) || 0);
    let toppedUp = false;
    let closed = false;
    let failed = false;
    let lastError = '';

    let order;
    try {
        order = await ctx.request('GET', '/fapi/v1/order', { symbol, orderId: rec.orderId });
    } catch (error) {
        const msg = String(error?.message || '');
        if (/-2013|order does not exist|unknown order|order not found/i.test(msg)) {
            await _save(rec, { status: 'done', protectedQty, lastError: `order ${rec.orderId} is no longer on the exchange (${msg})`, completedAt: new Date() });
            return { failed: false };
        }
        await _save(rec, { lastError: `order lookup failed: ${msg}` });
        return { failed: true, error: msg };
    }

    const status = String(order?.status || '').toUpperCase();
    const executedQty = Math.max(0, Number(order?.executedQty) || 0);
    const terminal = TERMINAL_STATUSES.has(status);
    const avgPrice = Number(order?.avgPrice) || Number(order?.price) || Number(rec.entryRef) || 0;
    const filters = await ctx.getFilters(symbol);
    const step = filters?.stepSize;

    const needQty = executedQty > protectedQty + 1e-12
        ? _roundDown(ctx, executedQty - protectedQty, step)
        : 0;

    if (needQty > 0) {
        const hedgeSide = rec.positionSide || (rec.side === 'Buy' ? 'LONG' : 'SHORT');
        const position = {
            symbol,
            side: rec.side,                 // entry side; placeProtection uses the opposite (close) side
            positionSide: hedgeSide,
            size: needQty,
            markPrice: avgPrice,
            avgPrice,
        };
        try {
            await ops.placeProtection(ctx, position, { sl: Number(rec.sl) || 0, tp: Number(rec.tp) || 0 });
            protectedQty += needQty;
            toppedUp = true;
        } catch (error) {
            // Fail closed: close only the newly filled, still-unprotected quantity.
            failed = true;
            lastError = `protection failed for ${needQty} ${symbol}: ${error.message}`;
            try {
                await ops.closePositionScoped(ctx, { symbol, side: rec.side, quantity: needQty, cleanupProtection: false });
                closed = true;
                protectedQty += needQty; // handled: this quantity is no longer open
                lastError += `; the newly filled ${needQty} was closed reduce-only (no new position left unprotected)`;
            } catch (closeError) {
                lastError += `; ROLLBACK FAILED (${closeError.message}) — ${needQty} ${symbol} may be open WITHOUT protection, check Binance now`;
            }
        }
    }

    // Completion: order is terminal and every executed unit is protected (or was
    // rolled back). Dust below one lot step is ignored.
    const leftover = executedQty > protectedQty + 1e-12
        ? _roundDown(ctx, executedQty - protectedQty, step)
        : 0;
    const done = terminal && leftover === 0;
    await _save(rec, {
        protectedQty,
        lastError,
        ...(done ? { status: 'done', completedAt: new Date() } : {}),
    });
    return { toppedUp, closed, failed };
}

// Reconcile every open intent of one user. `ops` is injectable for tests;
// production uses terminalOps (placeProtection / closePositionScoped).
async function reconcilePendingProtections(userId, store, ctx, { throttleMs = 0, limit = 20, ops = terminalOps } = {}) {
    if (!store || !ctx) return { checked: 0, toppedUp: 0, closed: 0, failed: 0, skipped: true };
    const key = String(userId);
    if (throttleMs > 0) {
        const last = _lastRun.get(key) || 0;
        if (Date.now() - last < throttleMs) {
            return { checked: 0, toppedUp: 0, closed: 0, failed: 0, skipped: true };
        }
        _lastRun.set(key, Date.now());
        if (_lastRun.size > 1000) {
            const cutoff = Date.now() - 60000;
            for (const [k, at] of _lastRun) if (at < cutoff) _lastRun.delete(k);
        }
    }
    const records = await PendingProtection.find({ userId: key, status: 'open' })
        .sort({ createdAt: 1 }).limit(limit).lean().catch(() => []);
    const summary = { checked: (records || []).length, toppedUp: 0, closed: 0, failed: 0, skipped: false };
    for (const rec of records || []) {
        const outcome = await reconcileOne(rec, ctx, ops).catch((error) => ({
            failed: true, error: `order lookup failed: ${error.message}`,
        }));
        if (outcome?.toppedUp) summary.toppedUp += 1;
        if (outcome?.closed) summary.closed += 1;
        if (outcome?.failed) summary.failed += 1;
    }
    return summary;
}

module.exports = {
    pendingIntentForLimitEntry,
    recordPendingProtection,
    reconcilePendingProtections,
    _internal: { resetThrottle: () => _lastRun.clear() },
};
