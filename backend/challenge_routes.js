'use strict';

/**
 * Funded Account Challenges — paper prop-firm tracker.
 *
 * Everything is scoped to req.appUserId (mounted after requireActiveAuth).
 * Prices come from Binance USDⓈ-M futures public ticker via the server so the
 * browser never needs direct exchange access.
 */

const express = require('express');
const mongoose = require('mongoose');
const { FundedChallenge, ChallengeTrade } = require('./models');

const router = express.Router();

const PRICE_URL = 'https://fapi.binance.com/fapi/v1/ticker/price';
const SYMBOL_RE = /^[A-Z0-9]{4,20}$/;
const DAY_MS = 86400000;
const PRICE_TTL_MS = 2500;
const priceCache = new Map();

// ── small helpers ───────────────────────────────────────────────────────────

function isObjectId(value) {
    return typeof value === 'string' && mongoose.isValidObjectId(value);
}

function sendError(res, status, message) {
    return res.status(status).json({ ok: false, error: message });
}

function round2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
}

function dayKeyUtc(value) {
    const d = value instanceof Date ? value : new Date(value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

function parseDateOnly(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || '').trim());
    if (!match) return null;
    const y = Number(match[1]);
    const m = Number(match[2]);
    const d = Number(match[3]);
    const date = new Date(Date.UTC(y, m - 1, d));
    if (
        date.getUTCFullYear() !== y
        || date.getUTCMonth() !== m - 1
        || date.getUTCDate() !== d
    ) return null;
    return date;
}

function todayKeyUtc() {
    return new Date().toISOString().slice(0, 10);
}

function deadlineMs(challenge) {
    const start = parseDateOnly(challenge.startDate);
    if (!start) return null;
    const days = Math.max(1, Math.trunc(Number(challenge.durationDays) || 30));
    return start.getTime() + days * DAY_MS;
}

function isExpired(challenge, nowMs = Date.now()) {
    const end = deadlineMs(challenge);
    return end != null && nowMs >= end;
}

function finiteNumber(value) {
    if (value === '' || value === null || value === undefined) return NaN;
    return Number(value);
}

function parseChallengeBody(body = {}, { partial = false } = {}) {
    const out = {};
    const has = (key) => Object.prototype.hasOwnProperty.call(body, key);

    if (!partial || has('title')) {
        out.title = String(body.title ?? '').trim().slice(0, 80) || 'My Challenge';
    }
    if (!partial || has('accountSize')) {
        const n = finiteNumber(body.accountSize);
        if (!Number.isFinite(n) || n <= 0 || n > 1e10) return { error: 'Account size must be a valid positive number.' };
        out.accountSize = n;
    }
    const pctField = (key, label, { max = 1000 } = {}) => {
        if (partial && !has(key)) return null;
        const n = finiteNumber(body[key]);
        if (!Number.isFinite(n) || n <= 0 || n > max) return `${label} must be between 0 and ${max}.`;
        out[key] = n;
        return null;
    };
    const pctError = pctField('profitTargetPct', 'Profit target', { max: 10000 })
        || pctField('maxDailyDrawdownPct', 'Max daily drawdown', { max: 100 })
        || pctField('maxTotalDrawdownPct', 'Max total drawdown', { max: 100 });
    if (pctError) return { error: pctError };

    if (!partial || has('startDate')) {
        const raw = body.startDate || todayKeyUtc();
        if (!parseDateOnly(raw)) return { error: 'Start date must be a valid date (YYYY-MM-DD).' };
        out.startDate = String(raw).trim();
    }
    if (!partial || has('durationDays')) {
        const n = finiteNumber(body.durationDays);
        if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > 3650) {
            return { error: 'Duration must be a whole number of days between 1 and 3650.' };
        }
        out.durationDays = n;
    }
    return { data: out };
}

// ── Binance USDⓈ-M futures price (public, server-side, short cache) ─────────

async function fetchPrice(rawSymbol, { fresh = false } = {}) {
    const symbol = String(rawSymbol || '').trim().toUpperCase();
    if (!SYMBOL_RE.test(symbol)) throw Object.assign(new Error('Invalid futures symbol.'), { status: 400 });

    const hit = priceCache.get(symbol);
    if (!fresh && hit && Date.now() - hit.at < PRICE_TTL_MS) {
        return { symbol, price: hit.price, at: hit.at };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    let response;
    try {
        response = await fetch(`${PRICE_URL}?symbol=${encodeURIComponent(symbol)}`, { signal: controller.signal });
    } catch (err) {
        const message = err?.name === 'AbortError'
            ? 'Market price request timed out. Try again.'
            : 'Could not reach Binance for the current market price.';
        throw Object.assign(new Error(message), { status: 502 });
    } finally {
        clearTimeout(timer);
    }

    let data = null;
    try { data = await response.json(); } catch { data = null; }
    if (!response.ok) {
        const reason = data?.msg && data.msg !== 'Invalid symbol.' ? data.msg : `Symbol ${symbol} was not found on Binance Futures.`;
        throw Object.assign(new Error(reason), { status: 400 });
    }
    const price = Number(data?.price);
    if (!Number.isFinite(price) || price <= 0) {
        throw Object.assign(new Error(`No market price available for ${symbol}.`), { status: 502 });
    }
    const at = Date.now();
    priceCache.set(symbol, { price, at });
    if (priceCache.size > 300) priceCache.delete(priceCache.keys().next().value);
    return { symbol, price, at };
}

// ── Challenge math ──────────────────────────────────────────────────────────

async function recalcChallenge(challenge, { now = new Date() } = {}) {
    const uid = challenge.userId;
    const cid = String(challenge._id);
    const trades = await ChallengeTrade.find({
        challengeId: cid,
        userId: uid,
        status: 'closed',
    }).sort({ closedAt: 1, openedAt: 1, _id: 1 }).lean();

    const today = dayKeyUtc(now);
    let totalPnl = 0;
    let runningPnl = 0;
    let peakPnl = 0;
    let totalDrawdown = 0;
    let wins = 0;
    let losses = 0;
    const byDay = new Map();

    for (const trade of trades) {
        const pnl = Number(trade.pnl) || 0;
        totalPnl += pnl;
        runningPnl += pnl;
        if (runningPnl > peakPnl) peakPnl = runningPnl;
        const dd = runningPnl - peakPnl;
        if (dd < totalDrawdown) totalDrawdown = dd;
        if (pnl > 0) wins += 1;
        else if (pnl < 0) losses += 1;
        const key = trade.closedAt ? dayKeyUtc(trade.closedAt) : null;
        if (key) byDay.set(key, (byDay.get(key) || 0) + pnl);
    }

    const dailyPnl = byDay.get(today) || 0;
    // Today's realized loss (resets each UTC day) for the daily drawdown meter.
    const dailyDrawdown = Math.min(0, dailyPnl);
    // The limit is breached if ANY trading day lost more than maxDailyDrawdownPct.
    let worstDailyLoss = 0;
    for (const value of byDay.values()) {
        if (value < worstDailyLoss) worstDailyLoss = value;
    }

    const accountSize = Number(challenge.accountSize) || 0;
    const target = accountSize * (Number(challenge.profitTargetPct) || 0) / 100;
    const maxTotalDD = accountSize * (Number(challenge.maxTotalDrawdownPct) || 0) / 100;
    const maxDailyDD = accountSize * (Number(challenge.maxDailyDrawdownPct) || 0) / 100;

    let status = 'active';
    if (target > 0 && totalPnl >= target) status = 'passed';
    else if (maxDailyDD > 0 && -worstDailyLoss >= maxDailyDD) status = 'failed';
    else if (maxTotalDD > 0 && -totalDrawdown >= maxTotalDD) status = 'failed';
    else if (isExpired(challenge, now.getTime())) status = 'failed';

    const update = {
        totalPnl: round2(totalPnl),
        dailyPnl: round2(dailyPnl),
        dailyDate: today,
        dailyDrawdown: round2(dailyDrawdown),
        totalDrawdown: round2(totalDrawdown),
        peakPnl: round2(peakPnl),
        tradesCount: trades.length,
        wins,
        losses,
        status,
    };
    await FundedChallenge.updateOne({ _id: challenge._id }, { $set: update });
    return update;
}

function publicChallenge(challenge, metrics) {
    return {
        ...(typeof challenge.toObject === 'function' ? challenge.toObject() : challenge),
        ...(metrics || {}),
    };
}

async function loadOwnedChallenge(req, res) {
    if (!isObjectId(req.params.id)) {
        sendError(res, 404, 'Challenge not found');
        return null;
    }
    const challenge = await FundedChallenge.findOne({ _id: req.params.id, userId: req.appUserId });
    if (!challenge) {
        sendError(res, 404, 'Challenge not found');
        return null;
    }
    return challenge;
}

// Fill pending limit orders whose limit price has been reached. Called from the
// open-positions poll (and price refreshes) so no background worker is needed.
async function syncPendingOrders(challenge) {
    const pending = await ChallengeTrade.find({
        challengeId: String(challenge._id),
        userId: challenge.userId,
        status: 'pending',
    }).lean();
    if (!pending.length) return { filled: 0, prices: {} };

    const symbols = [...new Set(pending.map((t) => t.symbol))];
    const priceMap = {};
    await Promise.all(symbols.map(async (symbol) => {
        try {
            const quote = await fetchPrice(symbol);
            priceMap[symbol] = quote.price;
        } catch { /* leave unavailable this cycle */ }
    }));

    let filled = 0;
    for (const trade of pending) {
        const price = priceMap[trade.symbol];
        const limit = Number(trade.limitPrice);
        if (!Number.isFinite(price) || !Number.isFinite(limit)) continue;
        const reached = trade.side === 'long' ? price <= limit : price >= limit;
        if (!reached) continue;
        const now = new Date();
        const update = await ChallengeTrade.updateOne(
            { _id: trade._id, status: 'pending' },
            { $set: { status: 'open', entryPrice: limit, openedAt: now, filledAt: now } },
        );
        if (update.modifiedCount) filled += 1;
    }
    return { filled, prices: priceMap };
}

// ── routes ──────────────────────────────────────────────────────────────────

// GET /api/challenge/price?symbol=BTCUSDT
router.get('/price', async (req, res) => {
    try {
        const quote = await fetchPrice(req.query.symbol);
        res.json({ ok: true, symbol: quote.symbol, price: quote.price, at: quote.at });
    } catch (err) {
        sendError(res, err.status || 502, err.message || 'Could not fetch market price.');
    }
});

// GET /api/challenge
router.get('/', async (req, res) => {
    try {
        const docs = await FundedChallenge.find({ userId: req.appUserId }).sort({ createdAt: -1 });
        const challenges = [];
        for (const doc of docs) {
            const metrics = await recalcChallenge(doc);
            challenges.push(publicChallenge(doc, metrics));
        }
        res.json({ ok: true, challenges });
    } catch (err) {
        sendError(res, 500, err.message || 'Failed to load challenges.');
    }
});

// POST /api/challenge
router.post('/', async (req, res) => {
    try {
        const parsed = parseChallengeBody(req.body || {});
        if (parsed.error) return sendError(res, 400, parsed.error);
        const doc = await FundedChallenge.create({
            userId: req.appUserId,
            ...parsed.data,
        });
        const metrics = await recalcChallenge(doc);
        res.json({ ok: true, challenge: publicChallenge(doc, metrics) });
    } catch (err) {
        sendError(res, 500, err.message || 'Failed to create challenge.');
    }
});

// PUT /api/challenge/:id — edit tracker settings (title, size, limits, dates).
router.put('/:id', async (req, res) => {
    try {
        const challenge = await loadOwnedChallenge(req, res);
        if (!challenge) return undefined;
        const parsed = parseChallengeBody(req.body || {}, { partial: true });
        if (parsed.error) return sendError(res, 400, parsed.error);
        Object.assign(challenge, parsed.data);
        await challenge.save();
        const metrics = await recalcChallenge(challenge);
        const fresh = await FundedChallenge.findById(challenge._id).lean();
        res.json({ ok: true, challenge: publicChallenge(fresh, metrics) });
    } catch (err) {
        sendError(res, 500, err.message || 'Failed to update challenge.');
    }
});

// DELETE /api/challenge/:id — removes the challenge and all its trades.
router.delete('/:id', async (req, res) => {
    try {
        if (!isObjectId(req.params.id)) return sendError(res, 404, 'Challenge not found');
        const deleted = await FundedChallenge.findOneAndDelete({ _id: req.params.id, userId: req.appUserId });
        if (!deleted) return sendError(res, 404, 'Challenge not found');
        await ChallengeTrade.deleteMany({ challengeId: req.params.id, userId: req.appUserId });
        res.json({ ok: true });
    } catch (err) {
        sendError(res, 500, err.message || 'Failed to delete challenge.');
    }
});

// GET /api/challenge/:id
router.get('/:id', async (req, res) => {
    try {
        const challenge = await loadOwnedChallenge(req, res);
        if (!challenge) return undefined;
        const metrics = await recalcChallenge(challenge);
        res.json({ ok: true, challenge: publicChallenge(challenge, metrics) });
    } catch (err) {
        sendError(res, 500, err.message || 'Failed to load challenge.');
    }
});

// GET /api/challenge/:id/trades
router.get('/:id/trades', async (req, res) => {
    try {
        const challenge = await loadOwnedChallenge(req, res);
        if (!challenge) return undefined;
        await syncPendingOrders(challenge);
        const trades = await ChallengeTrade.find({
            challengeId: req.params.id,
            userId: req.appUserId,
        }).sort({ openedAt: -1, createdAt: -1 }).lean();
        res.json({ ok: true, trades });
    } catch (err) {
        sendError(res, 500, err.message || 'Failed to load trades.');
    }
});

// GET /api/challenge/:id/trades/open — open positions, pending limits and live prices.
router.get('/:id/trades/open', async (req, res) => {
    try {
        const challenge = await loadOwnedChallenge(req, res);
        if (!challenge) return undefined;
        await syncPendingOrders(challenge);
        const [open, pending] = await Promise.all([
            ChallengeTrade.find({ challengeId: req.params.id, userId: req.appUserId, status: 'open' })
                .sort({ openedAt: -1 }).lean(),
            ChallengeTrade.find({ challengeId: req.params.id, userId: req.appUserId, status: 'pending' })
                .sort({ createdAt: -1 }).lean(),
        ]);
        const symbols = [...new Set([...open, ...pending].map((t) => t.symbol))];
        const prices = {};
        await Promise.all(symbols.map(async (symbol) => {
            try {
                const quote = await fetchPrice(symbol);
                prices[symbol] = quote.price;
            } catch { /* keep entry price as fallback on the client */ }
        }));
        res.json({ ok: true, trades: open, pending, prices });
    } catch (err) {
        sendError(res, 500, err.message || 'Failed to load open positions.');
    }
});

// POST /api/challenge/:id/trade/place
router.post('/:id/trade/place', async (req, res) => {
    try {
        const challenge = await loadOwnedChallenge(req, res);
        if (!challenge) return undefined;

        const metrics = await recalcChallenge(challenge);
        if (metrics.status !== 'active') {
            return sendError(res, 400, 'This challenge has ended and cannot accept new trades.');
        }

        const body = req.body || {};
        const symbol = String(body.symbol || '').trim().toUpperCase();
        if (!SYMBOL_RE.test(symbol)) return sendError(res, 400, 'Enter a valid Binance futures symbol (e.g. BTCUSDT).');

        const side = String(body.side || '').trim().toLowerCase();
        if (side !== 'long' && side !== 'short') return sendError(res, 400, 'Side must be long or short.');

        const orderType = String(body.orderType || 'market').trim().toLowerCase();
        if (orderType !== 'market' && orderType !== 'limit') return sendError(res, 400, 'Order type must be market or limit.');

        const quantity = finiteNumber(body.quantity);
        if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 1e9) {
            return sendError(res, 400, 'Quantity must be a positive USDT amount.');
        }

        const levRaw = finiteNumber(body.leverage ?? 1);
        if (!Number.isFinite(levRaw) || !Number.isInteger(levRaw) || levRaw < 1 || levRaw > 125) {
            return sendError(res, 400, 'Leverage must be a whole number between 1 and 125.');
        }

        let sl;
        let tp;
        if (body.sl !== '' && body.sl !== null && body.sl !== undefined) sl = finiteNumber(body.sl);
        if (body.tp !== '' && body.tp !== null && body.tp !== undefined) tp = finiteNumber(body.tp);
        if (!Number.isFinite(sl) || sl <= 0) return sendError(res, 400, 'A valid stop loss is required.');
        if (!Number.isFinite(tp) || tp <= 0) return sendError(res, 400, 'A valid take profit is required.');

        const market = await fetchPrice(symbol, { fresh: true });
        let entryPrice = market.price;
        let limitPrice = null;

        if (orderType === 'limit') {
            const rawLimit = finiteNumber(body.limitPrice);
            if (!Number.isFinite(rawLimit) || rawLimit <= 0) {
                return sendError(res, 400, 'A valid limit price is required for limit orders.');
            }
            limitPrice = rawLimit;
            entryPrice = limitPrice;
            if (side === 'long' && limitPrice > market.price) {
                return sendError(res, 400, `Long limit price must be at or below the current market price ($${market.price}).`);
            }
            if (side === 'short' && limitPrice < market.price) {
                return sendError(res, 400, `Short limit price must be at or above the current market price ($${market.price}).`);
            }
        }

        if (side === 'long') {
            if (!(sl < entryPrice)) return sendError(res, 400, 'For a long position, stop loss must be below the entry price.');
            if (!(tp > entryPrice)) return sendError(res, 400, 'For a long position, take profit must be above the entry price.');
        } else {
            if (!(sl > entryPrice)) return sendError(res, 400, 'For a short position, stop loss must be above the entry price.');
            if (!(tp < entryPrice)) return sendError(res, 400, 'For a short position, take profit must be below the entry price.');
        }

        const trade = await ChallengeTrade.create({
            userId: req.appUserId,
            challengeId: req.params.id,
            symbol,
            side,
            orderType,
            entryPrice,
            limitPrice,
            quantity,
            leverage: levRaw,
            sl,
            tp,
            status: orderType === 'limit' ? 'pending' : 'open',
        });

        res.json({ ok: true, trade, marketPrice: market.price });
    } catch (err) {
        sendError(res, err.status || 500, err.message || 'Failed to place trade.');
    }
});

// POST /api/challenge/:id/trade/cancel — cancel a pending limit order.
router.post('/:id/trade/cancel', async (req, res) => {
    try {
        const challenge = await loadOwnedChallenge(req, res);
        if (!challenge) return undefined;
        const tradeId = String(req.body?.tradeId || '');
        if (!isObjectId(tradeId)) return sendError(res, 400, 'Valid tradeId required.');
        const result = await ChallengeTrade.deleteOne({
            _id: tradeId,
            challengeId: req.params.id,
            userId: req.appUserId,
            status: 'pending',
        });
        if (!result.deletedCount) return sendError(res, 404, 'Pending order not found.');
        res.json({ ok: true });
    } catch (err) {
        sendError(res, 500, err.message || 'Failed to cancel order.');
    }
});

// POST /api/challenge/:id/trade/protection — amend SL/TP of an open
// position (draggable TP/SL pills on the Terminal ScanrChart). Absent leg
// = keep; null removal is rejected because challenge trades require both
// SL and TP. Levels validate against the live market price so a drag can
// never save a level that would trigger immediately.
router.post('/:id/trade/protection', async (req, res) => {
    try {
        const challenge = await loadOwnedChallenge(req, res);
        if (!challenge) return undefined;
        const body = req.body || {};
        const tradeId = String(body.tradeId || '');
        if (!isObjectId(tradeId)) return sendError(res, 400, 'Valid tradeId required.');
        const hasSl = Object.prototype.hasOwnProperty.call(body, 'sl');
        const hasTp = Object.prototype.hasOwnProperty.call(body, 'tp');
        if (!hasSl && !hasTp) return sendError(res, 400, 'Nothing to update.');
        if ((hasSl && body.sl === null) || (hasTp && body.tp === null)) {
            return sendError(res, 400, 'Challenge positions must keep both stop loss and take profit — drag to move them instead.');
        }
        const trade = await ChallengeTrade.findOne({
            _id: tradeId, challengeId: req.params.id, userId: req.appUserId, status: 'open',
        }).lean();
        if (!trade) return sendError(res, 404, 'Open position not found.');
        const quote = await fetchPrice(trade.symbol, { fresh: true });
        const mark = quote.price;
        const update = {};
        if (hasSl) {
            const sl = finiteNumber(body.sl);
            if (!Number.isFinite(sl) || sl <= 0) return sendError(res, 400, 'A valid stop loss is required.');
            if (trade.side === 'long' && !(sl < mark)) return sendError(res, 400, 'For a long position, stop loss must be below the current price.');
            if (trade.side === 'short' && !(sl > mark)) return sendError(res, 400, 'For a short position, stop loss must be above the current price.');
            update.sl = sl;
        }
        if (hasTp) {
            const tp = finiteNumber(body.tp);
            if (!Number.isFinite(tp) || tp <= 0) return sendError(res, 400, 'A valid take profit is required.');
            if (trade.side === 'long' && !(tp > mark)) return sendError(res, 400, 'For a long position, take profit must be above the current price.');
            if (trade.side === 'short' && !(tp < mark)) return sendError(res, 400, 'For a short position, take profit must be below the current price.');
            update.tp = tp;
        }
        const updated = await ChallengeTrade.findOneAndUpdate(
            { _id: tradeId, challengeId: req.params.id, userId: req.appUserId, status: 'open' },
            { $set: update },
            { new: true },
        ).lean();
        if (!updated) return sendError(res, 404, 'Open position not found.');
        res.json({ ok: true, trade: updated, marketPrice: mark });
    } catch (err) {
        sendError(res, err.status || 500, err.message || 'Failed to update SL/TP.');
    }
});

// POST /api/challenge/:id/trade/close — close an open position at market.
router.post('/:id/trade/close', async (req, res) => {
    try {
        const challenge = await loadOwnedChallenge(req, res);
        if (!challenge) return undefined;
        const tradeId = String(req.body?.tradeId || '');
        if (!isObjectId(tradeId)) return sendError(res, 400, 'Valid tradeId required.');

        const trade = await ChallengeTrade.findOne({
            _id: tradeId,
            challengeId: req.params.id,
            userId: req.appUserId,
            status: 'open',
        }).lean();
        if (!trade) return sendError(res, 404, 'Open position not found.');

        const quote = await fetchPrice(trade.symbol, { fresh: true });
        const exitPrice = quote.price;
        const dir = trade.side === 'long' ? 1 : -1;
        const entry = Number(trade.entryPrice) || 0;
        const pnl = entry > 0
            ? ((exitPrice - entry) / entry) * (Number(trade.quantity) || 0) * (Number(trade.leverage) || 1) * dir
            : 0;
        const risk = trade.sl != null ? Math.abs(entry - Number(trade.sl)) : 0;
        const rrAchieved = risk > 0 ? Number((((exitPrice - entry) * dir) / risk).toFixed(2)) : null;
        const closedAt = new Date();

        const updated = await ChallengeTrade.findOneAndUpdate(
            { _id: tradeId, status: 'open' },
            { $set: { exitPrice, pnl, rrAchieved, status: 'closed', closedAt } },
            { new: true },
        ).lean();
        if (!updated) return sendError(res, 404, 'Open position not found.');

        const metrics = await recalcChallenge(challenge);
        const fresh = await FundedChallenge.findById(challenge._id).lean();
        res.json({
            ok: true,
            exitPrice,
            pnl: round2(pnl),
            rrAchieved,
            trade: updated,
            metrics,
            challenge: publicChallenge(fresh, metrics),
        });
    } catch (err) {
        sendError(res, err.status || 500, err.message || 'Failed to close position.');
    }
});

// GET /api/challenge/:id/daily-pnl
router.get('/:id/daily-pnl', async (req, res) => {
    try {
        const challenge = await loadOwnedChallenge(req, res);
        if (!challenge) return undefined;
        const trades = await ChallengeTrade.find({
            challengeId: req.params.id,
            userId: req.appUserId,
            status: 'closed',
        }).sort({ closedAt: 1, _id: 1 }).lean();

        const byDay = {};
        for (const trade of trades) {
            const key = trade.closedAt ? dayKeyUtc(trade.closedAt) : null;
            if (!key) continue;
            byDay[key] = (byDay[key] || 0) + (Number(trade.pnl) || 0);
        }

        const now = new Date();
        const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
        const start = parseDateOnly(challenge.startDate) || new Date(todayUtc);
        const results = [];
        if (start.getTime() <= todayUtc) {
            let running = 0;
            let cursor = start.getTime();
            let guard = 0;
            while (cursor <= todayUtc && guard < 3660) {
                const key = new Date(cursor).toISOString().slice(0, 10);
                const pnl = byDay[key] || 0;
                running += pnl;
                results.push({ date: key, pnl: round2(pnl), running: round2(running) });
                cursor += DAY_MS;
                guard += 1;
            }
        }
        res.json({ ok: true, data: results });
    } catch (err) {
        sendError(res, 500, err.message || 'Failed to load daily P&L.');
    }
});

module.exports = {
    router,
    // Exported for unit tests.
    helpers: {
        parseDateOnly,
        deadlineMs,
        isExpired,
        parseChallengeBody,
        round2,
    },
};
