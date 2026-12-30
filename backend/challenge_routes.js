'use strict';

/**
 * Funded Account Challenges — paper prop-firm tracker.
 *
 * Everything is scoped to req.appUserId (mounted after requireActiveAuth).
 * Prices come from Binance USDⓈ-M futures public book ticker via the server so
 * the browser never needs direct exchange access. No real order is ever placed.
 *
 * Rules engine (CHAL-01..13):
 * - A background checker (startChallengeChecker, wired in server.js) evaluates
 *   pending-limit fills, SL/TP/liquidation exits and equity-based pass/fail
 *   for every active challenge, independent of any UI poll. GETs are read-only.
 * - Equity = accountSize + realised PnL + unrealised PnL (net of estimated
 *   exit fees/funding). Daily drawdown = equity drop from day-start equity
 *   (UTC day). Total drawdown is STATIC: equity drop below the starting
 *   balance. Breaching either limit (drop >= limit) fails immediately and the
 *   terminal verdict is locked — later recovery cannot undo it, and the first
 *   terminal event in time order wins.
 * - `quantity` is margin in USDT; notional = quantity * leverage. Placement
 *   requires quantity <= available margin (balance - reserved open/pending
 *   margin). PnL is floored at -quantity (liquidation), so the balance can
 *   never go below zero from a single position's margin.
 * - Costs: taker fee 0.05% of notional per side, funding 0.01% of notional
 *   per 8h pro-rated, entries/exits cross the bid/ask spread.
 * - Rules lock after the first trade or a terminal status (title only).
 * - Trading is blocked before startDate and at/after the deadline; at the
 *   deadline open positions are force-settled and pending orders cancelled.
 */

const express = require('express');
const mongoose = require('mongoose');
const { FundedChallenge, ChallengeTrade } = require('./models');

const router = express.Router();

const BOOK_TICKER_URL = 'https://fapi.binance.com/fapi/v1/ticker/bookTicker';
const KLINES_URL = 'https://fapi.binance.com/fapi/v1/klines';
const SYMBOL_RE = /^[A-Z0-9]{4,20}$/;
const DAY_MS = 86400000;
const PRICE_TTL_MS = 2500;
const FEE_RATE = 0.0005; // 0.05% taker fee on notional, per side
const FUNDING_RATE_8H = 0.0001; // 0.01% of notional per 8h, pro-rated
const MAINTENANCE_MARGIN_RATE = 0.005;
const RULE_FIELDS = ['accountSize', 'profitTargetPct', 'maxDailyDrawdownPct', 'maxTotalDrawdownPct', 'startDate', 'durationDays'];

const priceCache = new Map();
const priceInflight = new Map();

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

function todayKeyUtc(now = new Date()) {
    return now.toISOString().slice(0, 10);
}

function startMs(challenge) {
    const start = parseDateOnly(challenge.startDate);
    return start ? start.getTime() : null;
}

function deadlineMs(challenge) {
    const start = startMs(challenge);
    if (start == null) return null;
    const days = Math.max(1, Math.trunc(Number(challenge.durationDays) || 30));
    return start + days * DAY_MS;
}

function isExpired(challenge, nowMs = Date.now()) {
    const end = deadlineMs(challenge);
    return end != null && nowMs >= end;
}

function isTerminal(challenge) {
    return challenge?.status === 'passed' || challenge?.status === 'failed';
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

// ── trade maths ─────────────────────────────────────────────────────────────

function liquidationPrice(trade) {
    const entry = Number(trade.entryPrice) || 0;
    const lev = Math.max(1, Number(trade.leverage) || 1);
    if (entry <= 0) return null;
    const move = (1 - MAINTENANCE_MARGIN_RATE) / lev;
    return trade.side === 'long' ? entry * (1 - move) : entry * (1 + move);
}

/**
 * Net PnL of closing `trade` at `exitPrice` at `closedAt`, including entry +
 * exit taker fees and pro-rated funding. Floored at -quantity (the margin):
 * liquidation caps the loss, the account balance cannot go below zero.
 */
function tradePnl(trade, exitPrice, closedAt = new Date()) {
    const entry = Number(trade.entryPrice) || 0;
    const margin = Number(trade.quantity) || 0;
    const lev = Math.max(1, Number(trade.leverage) || 1);
    const exit = Number(exitPrice) || 0;
    if (entry <= 0 || margin <= 0 || exit <= 0) return { gross: 0, fees: 0, funding: 0, pnl: 0 };
    const dir = trade.side === 'long' ? 1 : -1;
    const notional = margin * lev;
    const gross = ((exit - entry) / entry) * notional * dir;
    const fees = FEE_RATE * notional + FEE_RATE * notional * (exit / entry);
    const openedMs = trade.openedAt ? new Date(trade.openedAt).getTime() : NaN;
    const heldMs = Number.isFinite(openedMs) ? Math.max(0, new Date(closedAt).getTime() - openedMs) : 0;
    const funding = FUNDING_RATE_8H * notional * (heldMs / (8 * 3600000));
    const pnl = Math.max(-margin, gross - fees - funding);
    return { gross, fees, funding, pnl };
}

function rrAchieved(trade, exitPrice) {
    const entry = Number(trade.entryPrice) || 0;
    const risk = trade.sl != null ? Math.abs(entry - Number(trade.sl)) : 0;
    if (entry <= 0 || risk <= 0) return null;
    const dir = trade.side === 'long' ? 1 : -1;
    return Number((((Number(exitPrice) - entry) * dir) / risk).toFixed(2));
}

function challengeLimits(challenge) {
    const size = Number(challenge.accountSize) || 0;
    return {
        size,
        target: size * (Number(challenge.profitTargetPct) || 0) / 100,
        maxDailyDD: size * (Number(challenge.maxDailyDrawdownPct) || 0) / 100,
        maxTotalDD: size * (Number(challenge.maxTotalDrawdownPct) || 0) / 100,
    };
}

/** Trades that count toward the challenge: opened in [start, deadline),
 *  closed at or before the deadline. One filter shared by recalc and the
 *  daily series so they can never disagree (CHAL-10). */
function inWindowClosed(challenge, closedTrades) {
    const start = startMs(challenge);
    const end = deadlineMs(challenge);
    return [...closedTrades]
        .filter((t) => {
            const opened = t.openedAt ? new Date(t.openedAt).getTime() : null;
            const closed = t.closedAt ? new Date(t.closedAt).getTime() : null;
            if (closed == null) return false;
            if (start != null && opened != null && opened < start) return false;
            if (end != null && closed > end) return false;
            return true;
        })
        .sort((a, b) => (new Date(a.closedAt) - new Date(b.closedAt))
            || (new Date(a.openedAt || 0) - new Date(b.openedAt || 0))
            || String(a._id).localeCompare(String(b._id)));
}

/**
 * Chronological evaluation of closed trades (CHAL-04/08/09): the first
 * terminal event in time order wins. Daily drawdown is the drop from that
 * UTC day's starting cumulative PnL to its intraday trough; total drawdown
 * is static (drop below starting balance). A breach is drop >= limit; the
 * target is cumulative PnL >= target. Breach is checked before target for a
 * single close (conservative).
 */
function evaluateClosed(challenge, closedTrades, now = new Date()) {
    const { target, maxDailyDD, maxTotalDD } = challengeLimits(challenge);
    const end = deadlineMs(challenge);
    const trades = inWindowClosed(challenge, closedTrades);
    const today = dayKeyUtc(now);

    let cum = 0;
    let peakPnl = 0;
    let totalDrawdown = 0; // static, negative
    let worstDailyDrawdown = 0; // negative
    let dailyPnl = 0;
    let wins = 0;
    let losses = 0;
    let terminal = null;
    const dayStartCum = new Map();
    const dayTrough = new Map();
    const byDay = new Map();

    for (const trade of trades) {
        const pnl = Number(trade.pnl) || 0;
        const key = dayKeyUtc(trade.closedAt);
        if (!dayStartCum.has(key)) {
            dayStartCum.set(key, cum);
            dayTrough.set(key, cum);
        }
        cum += pnl;
        if (cum > peakPnl) peakPnl = cum;
        totalDrawdown = Math.min(totalDrawdown, Math.min(0, cum));
        dayTrough.set(key, Math.min(dayTrough.get(key), cum));
        const dayDrop = Math.min(0, dayTrough.get(key) - dayStartCum.get(key));
        worstDailyDrawdown = Math.min(worstDailyDrawdown, dayDrop);
        byDay.set(key, (byDay.get(key) || 0) + pnl);
        if (pnl > 0) wins += 1;
        else if (pnl < 0) losses += 1;

        if (!terminal) {
            const at = new Date(trade.closedAt);
            if (maxDailyDD > 0 && -dayDrop >= maxDailyDD) {
                terminal = { status: 'failed', reason: 'daily-drawdown', at };
            } else if (maxTotalDD > 0 && -totalDrawdown >= maxTotalDD) {
                terminal = { status: 'failed', reason: 'total-drawdown', at };
            } else if (target > 0 && cum >= target) {
                terminal = { status: 'passed', reason: 'profit-target', at };
            }
        }
    }

    dailyPnl = byDay.get(today) || 0;
    const todayDrop = dayStartCum.has(today)
        ? Math.min(0, dayTrough.get(today) - dayStartCum.get(today))
        : 0;

    if (!terminal && end != null && now.getTime() >= end) {
        terminal = { status: 'failed', reason: 'expired', at: new Date(end) };
    }

    return {
        totalPnl: cum,
        dailyPnl,
        dailyDate: today,
        // Today's worst equity drop so far (closed-trade path); the equity
        // path in recalcChallenge can only make this worse, never better.
        dailyDrawdown: todayDrop,
        worstDailyDrawdown,
        totalDrawdown,
        peakPnl,
        tradesCount: trades.length,
        wins,
        losses,
        terminal,
        byDay,
    };
}

/** Equity view including open positions at `prices` ({SYM: price|quote}). */
function evaluateEquity(challenge, realizedPnl, openTrades, prices, now = new Date()) {
    const { size, target, maxDailyDD, maxTotalDD } = challengeLimits(challenge);
    let unrealisedPnl = 0;
    let priced = 0;
    for (const trade of openTrades) {
        const q = prices?.[trade.symbol];
        const price = typeof q === 'number' ? q : Number(q?.price);
        if (!Number.isFinite(price) || price <= 0) continue;
        priced += 1;
        unrealisedPnl += tradePnl(trade, price, now).pnl;
    }
    const equity = Math.max(0, size + realizedPnl + unrealisedPnl);
    const totalDrop = Math.min(0, equity - size); // static, from starting balance
    return {
        equity,
        unrealisedPnl,
        pricedCount: priced,
        totalDrop,
        target,
        maxDailyDD,
        maxTotalDD,
        size,
    };
}

/**
 * Pure price-action planner (CHAL-01/06/07): given quotes per symbol
 * ({price, bid, ask, open, high, low, at} — candle fields optional), decide
 * pending fills and protective closes. Gap fills use the candle open (the
 * gap price), wick fills use the limit/stop price; if SL and TP both fall
 * inside one candle the stop is assumed to trigger first (conservative).
 * No fills or closes are planned outside [start, deadline) or once terminal.
 */
function planPriceActions(challenge, openTrades, pendingTrades, quotes, now = new Date()) {
    const fills = [];
    const closes = [];
    const nowMs = now.getTime();
    const start = startMs(challenge);
    const end = deadlineMs(challenge);
    if (isTerminal(challenge) || (start != null && nowMs < start) || (end != null && nowMs >= end)) {
        return { fills, closes };
    }

    for (const trade of pendingTrades) {
        const q = quotes?.[trade.symbol];
        const limit = Number(trade.limitPrice);
        if (!q || !Number.isFinite(limit) || limit <= 0) continue;
        const price = Number(q.price);
        const low = Number.isFinite(Number(q.low)) ? Number(q.low) : price;
        const high = Number.isFinite(Number(q.high)) ? Number(q.high) : price;
        const open = Number.isFinite(Number(q.open)) ? Number(q.open) : null;
        if (trade.side === 'long' && low <= limit) {
            fills.push({ tradeId: String(trade._id), entryPrice: open != null && open < limit ? open : limit, at: now });
        } else if (trade.side === 'short' && high >= limit) {
            fills.push({ tradeId: String(trade._id), entryPrice: open != null && open > limit ? open : limit, at: now });
        }
    }

    for (const trade of openTrades) {
        const q = quotes?.[trade.symbol];
        if (!q) continue;
        const price = Number(q.price);
        if (!Number.isFinite(price) || price <= 0) continue;
        const low = Number.isFinite(Number(q.low)) ? Number(q.low) : price;
        const high = Number.isFinite(Number(q.high)) ? Number(q.high) : price;
        const open = Number.isFinite(Number(q.open)) ? Number(q.open) : null;
        const sl = Number(trade.sl);
        const tp = Number(trade.tp);
        const liq = liquidationPrice(trade);
        if (trade.side === 'long') {
            if (liq != null && low <= liq) {
                closes.push({ tradeId: String(trade._id), exitPrice: open != null && open < liq ? open : liq, reason: 'liquidation', at: now });
            } else if (Number.isFinite(sl) && sl > 0 && low <= sl) {
                closes.push({ tradeId: String(trade._id), exitPrice: open != null && open < sl ? open : sl, reason: 'stop-loss', at: now });
            } else if (Number.isFinite(tp) && tp > 0 && high >= tp) {
                closes.push({ tradeId: String(trade._id), exitPrice: open != null && open > tp ? open : tp, reason: 'take-profit', at: now });
            }
        } else {
            if (liq != null && high >= liq) {
                closes.push({ tradeId: String(trade._id), exitPrice: open != null && open > liq ? open : liq, reason: 'liquidation', at: now });
            } else if (Number.isFinite(sl) && sl > 0 && high >= sl) {
                closes.push({ tradeId: String(trade._id), exitPrice: open != null && open > sl ? open : sl, reason: 'stop-loss', at: now });
            } else if (Number.isFinite(tp) && tp > 0 && low <= tp) {
                closes.push({ tradeId: String(trade._id), exitPrice: open != null && open < tp ? open : tp, reason: 'take-profit', at: now });
            }
        }
    }
    return { fills, closes };
}

/** Daily PnL series from the same in-window trades as recalc (CHAL-10),
 *  bounded to [start, min(today, last challenge day)] with full dates. */
function dailySeries(challenge, closedTrades, now = new Date()) {
    const start = startMs(challenge);
    if (start == null) return [];
    const end = deadlineMs(challenge);
    const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const lastDay = end != null ? Math.min(todayUtc, end - DAY_MS) : todayUtc;
    if (start > lastDay) return [];
    const { byDay } = evaluateClosed(challenge, closedTrades, now);
    const results = [];
    let running = 0;
    for (let cursor = start; cursor <= lastDay; cursor += DAY_MS) {
        const key = new Date(cursor).toISOString().slice(0, 10);
        const pnl = byDay.get(key) || 0;
        running += pnl;
        results.push({ date: key, pnl: round2(pnl), running: round2(running) });
    }
    return results;
}

// ── Binance USDⓈ-M futures quotes (public, server-side, short cache) ───────

async function fetchJson(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    let response;
    try {
        response = await fetch(url, { signal: controller.signal });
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
        // Binance -1121 = invalid symbol; anything else is an outage/limit,
        // not "symbol not found" (CHAL-11).
        if (data?.code === -1121) {
            throw Object.assign(new Error('Symbol was not found on Binance Futures.'), { status: 400, code: 'UNKNOWN_SYMBOL' });
        }
        throw Object.assign(
            new Error(`Binance price service unavailable (HTTP ${response.status}). Try again shortly.`),
            { status: 502, code: 'PRICE_UNAVAILABLE' },
        );
    }
    return data;
}

/**
 * Fresh bid/ask quote. Cached for PRICE_TTL_MS; a stale cache entry is never
 * served — it is refreshed or the call fails. Concurrent misses for the same
 * symbol share one upstream request (CHAL-11).
 */
async function fetchPrice(rawSymbol, { fresh = false } = {}) {
    const symbol = String(rawSymbol || '').trim().toUpperCase();
    if (!SYMBOL_RE.test(symbol)) throw Object.assign(new Error('Invalid futures symbol.'), { status: 400 });

    const hit = priceCache.get(symbol);
    if (!fresh && hit && Date.now() - hit.at < PRICE_TTL_MS) return { ...hit, symbol };
    if (priceInflight.has(symbol)) return priceInflight.get(symbol);

    const request = (async () => {
        const data = await fetchJson(`${BOOK_TICKER_URL}?symbol=${encodeURIComponent(symbol)}`);
        const bid = Number(data?.bidPrice);
        const ask = Number(data?.askPrice);
        if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask <= 0 || ask < bid) {
            throw Object.assign(new Error(`No market price available for ${symbol}.`), { status: 502 });
        }
        const quote = { symbol, bid, ask, price: (bid + ask) / 2, at: Date.now() };
        priceCache.set(symbol, quote);
        if (priceCache.size > 300) priceCache.delete(priceCache.keys().next().value);
        return quote;
    })();
    priceInflight.set(symbol, request);
    try {
        return await request;
    } finally {
        priceInflight.delete(symbol);
    }
}

/** Latest 1m candle OHLC so wicks between checker ticks still trigger
 *  fills/stops, and gaps fill at the candle open (CHAL-07). */
async function fetchCandle(rawSymbol) {
    const symbol = String(rawSymbol || '').trim().toUpperCase();
    if (!SYMBOL_RE.test(symbol)) return null;
    try {
        const data = await fetchJson(`${KLINES_URL}?symbol=${encodeURIComponent(symbol)}&interval=1m&limit=1`);
        const row = Array.isArray(data) ? data[0] : null;
        if (!row) return null;
        const [openTime, open, high, low, close] = row;
        const candle = {
            open: Number(open), high: Number(high), low: Number(low), close: Number(close),
            openTime: Number(openTime),
        };
        return [candle.open, candle.high, candle.low, candle.close].every((n) => Number.isFinite(n) && n > 0)
            ? candle
            : null;
    } catch {
        return null; // tick price still evaluated without candle extremes
    }
}

async function fetchQuotes(symbols, { withCandles = false } = {}) {
    const quotes = {};
    await Promise.all([...new Set(symbols)].map(async (symbol) => {
        try {
            const quote = await fetchPrice(symbol);
            quotes[symbol] = { ...quote };
            if (withCandles) {
                const candle = await fetchCandle(symbol);
                if (candle) Object.assign(quotes[symbol], candle);
            }
        } catch { /* symbol unavailable this cycle; checker retries next tick */ }
    }));
    return quotes;
}

// ── persistence: recalc on write events / checker only (CHAL-12) ───────────

async function loadTrades(challenge) {
    const trades = await ChallengeTrade.find({
        challengeId: String(challenge._id),
        userId: challenge.userId,
    }).lean();
    return {
        closed: trades.filter((t) => t.status === 'closed'),
        open: trades.filter((t) => t.status === 'open'),
        pending: trades.filter((t) => t.status === 'pending'),
        all: trades,
    };
}

/**
 * Recompute and persist derived metrics. Called only from write paths
 * (create/edit/place/close) and the background checker — never from GETs.
 * `prices` (optional) enables the equity view: intraday equity breaches and
 * equity target hits lock the terminal verdict at breach time (CHAL-02).
 * Writes use optimistic concurrency on metricsVersion + status so a stale
 * concurrent recalc cannot overwrite a newer terminal status (CHAL-12).
 */
async function recalcChallenge(challenge, { now = new Date(), prices = null } = {}) {
    const { closed, open, pending } = await loadTrades(challenge);
    const closedEval = evaluateClosed(challenge, closed, now);
    const { size } = challengeLimits(challenge);
    const today = dayKeyUtc(now);

    let equity = Math.max(0, size + closedEval.totalPnl);
    let unrealisedPnl = 0;
    let dailyDrawdown = closedEval.dailyDrawdown;
    let worstDailyDrawdown = Math.min(
        Number(challenge.worstDailyDrawdown) || 0,
        closedEval.worstDailyDrawdown,
    );
    // Legacy stored totalDrawdown was trailing peak-to-trough; only carry a
    // stored value recorded under the static definition (CHAL-09).
    let totalDrawdown = Math.min(closedEval.totalDrawdown,
        challenge.totalDrawdownBasis === 'static' ? (Number(challenge.totalDrawdown) || 0) : 0);
    let dayStartEquity = Number(challenge.dayStartEquity);
    let dayStartDate = challenge.dayStartDate || null;
    let equityTerminal = null;

    if (prices) {
        const eq = evaluateEquity(challenge, closedEval.totalPnl, open, prices, now);
        equity = eq.equity;
        unrealisedPnl = eq.unrealisedPnl;
        if (dayStartDate !== today || !Number.isFinite(dayStartEquity)) {
            // Day rollover: yesterday's last stored equity is the day-start
            // snapshot; on first ever evaluation fall back to realised-only
            // equity before today plus current unrealised (best available).
            const lastChecked = challenge.lastCheckedAt ? new Date(challenge.lastCheckedAt).getTime() : NaN;
            if (Number.isFinite(Number(challenge.equity)) && Number.isFinite(lastChecked)
                && dayKeyUtc(lastChecked) !== today && now.getTime() - lastChecked < 2 * DAY_MS) {
                dayStartEquity = Number(challenge.equity);
            } else {
                const realizedBeforeToday = closedEval.totalPnl - closedEval.dailyPnl;
                dayStartEquity = Math.max(0, size + realizedBeforeToday + unrealisedPnl);
            }
            dayStartDate = today;
            dailyDrawdown = Math.min(0, equity - dayStartEquity);
        } else {
            const storedToday = challenge.dailyDate === today ? (Number(challenge.dailyDrawdown) || 0) : 0;
            dailyDrawdown = Math.min(storedToday, closedEval.dailyDrawdown, Math.min(0, equity - dayStartEquity));
        }
        worstDailyDrawdown = Math.min(worstDailyDrawdown, dailyDrawdown);
        totalDrawdown = Math.min(totalDrawdown, eq.totalDrop);

        if (!isTerminal(challenge) && !closedEval.terminal) {
            const start = startMs(challenge);
            const end = deadlineMs(challenge);
            const inWindow = (start == null || now.getTime() >= start) && (end == null || now.getTime() < end);
            if (inWindow && eq.pricedCount === open.length) {
                if (eq.maxDailyDD > 0 && -dailyDrawdown >= eq.maxDailyDD) {
                    equityTerminal = { status: 'failed', reason: 'daily-drawdown', at: now };
                } else if (eq.maxTotalDD > 0 && -totalDrawdown >= eq.maxTotalDD) {
                    equityTerminal = { status: 'failed', reason: 'total-drawdown', at: now };
                } else if (eq.target > 0 && equity - size >= eq.target) {
                    equityTerminal = { status: 'passed', reason: 'profit-target', at: now };
                }
            }
        }
    }

    // Terminal verdicts are locked: stored terminal beats any recomputation;
    // otherwise the earliest terminal event (closed-path vs equity vs expiry)
    // wins (CHAL-04).
    let status = 'active';
    let terminalAt = challenge.terminalAt || null;
    let terminalReason = challenge.terminalReason || null;
    if (isTerminal(challenge)) {
        status = challenge.status;
    } else {
        const candidates = [closedEval.terminal, equityTerminal].filter(Boolean)
            .sort((a, b) => a.at - b.at);
        if (candidates.length) {
            status = candidates[0].status;
            terminalAt = candidates[0].at;
            terminalReason = candidates[0].reason;
        }
    }

    const reservedMargin = [...open, ...pending]
        .reduce((sum, t) => sum + (Number(t.quantity) || 0), 0);
    const version = Number(challenge.metricsVersion) || 0;
    const update = {
        totalPnl: round2(closedEval.totalPnl),
        dailyPnl: round2(closedEval.dailyPnl),
        dailyDate: today,
        dailyDrawdown: round2(dailyDrawdown),
        worstDailyDrawdown: round2(worstDailyDrawdown),
        totalDrawdown: round2(totalDrawdown),
        totalDrawdownBasis: 'static',
        peakPnl: round2(Math.max(Number(challenge.peakPnl) || 0, closedEval.peakPnl)),
        equity: round2(equity),
        unrealisedPnl: round2(unrealisedPnl),
        dayStartEquity: Number.isFinite(dayStartEquity) ? round2(dayStartEquity) : null,
        dayStartDate,
        reservedMargin: round2(reservedMargin),
        tradesCount: closedEval.tradesCount,
        wins: closedEval.wins,
        losses: closedEval.losses,
        status,
        terminalAt,
        terminalReason,
        lastCheckedAt: now,
        metricsVersion: version + 1,
    };
    const versionFilter = version === 0
        ? { $or: [{ metricsVersion: 0 }, { metricsVersion: { $exists: false } }] }
        : { metricsVersion: version };
    const result = await FundedChallenge.updateOne(
        { _id: challenge._id, status: challenge.status || 'active', ...versionFilter },
        { $set: update },
    );
    if (!result.modifiedCount && !result.matchedCount) {
        // A concurrent writer won; return its stored state, never overwrite.
        const fresh = await FundedChallenge.findById(challenge._id).lean();
        return fresh ? { ...fresh } : update;
    }
    Object.assign(challenge, update);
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

// ── background checker (CHAL-01/02/06/07) ───────────────────────────────────

async function closeTradeRecord(trade, exitPrice, reason, at) {
    const { pnl, fees, funding } = tradePnl(trade, exitPrice, at);
    const updated = await ChallengeTrade.findOneAndUpdate(
        { _id: trade._id, status: 'open' },
        {
            $set: {
                exitPrice, pnl: round2(pnl), fees: round2(fees), funding: round2(funding),
                rrAchieved: rrAchieved(trade, exitPrice),
                status: 'closed', closedAt: at, closeReason: reason,
            },
        },
        { new: true },
    ).lean();
    return updated;
}

async function cancelPending(challenge, pending, reason) {
    let cancelled = 0;
    for (const trade of pending) {
        const result = await ChallengeTrade.updateOne(
            { _id: trade._id, status: 'pending' },
            { $set: { status: 'cancelled', closeReason: reason, closedAt: new Date() } },
        );
        if (result.modifiedCount) cancelled += 1;
    }
    return cancelled;
}

/**
 * One checker pass over a single challenge. `quotes` may be injected (tests);
 * otherwise fresh bid/ask + 1m candle extremes are fetched per symbol.
 */
async function processChallenge(challenge, { now = new Date(), quotes = null } = {}) {
    const summary = { filled: 0, closed: 0, cancelled: 0, status: challenge.status };
    const { open, pending } = await loadTrades(challenge);
    const start = startMs(challenge);
    const end = deadlineMs(challenge);
    const nowMs = now.getTime();

    if (!quotes) {
        const symbols = [...open, ...pending].map((t) => t.symbol);
        quotes = symbols.length ? await fetchQuotes(symbols, { withCandles: true }) : {};
    }
    const priceMap = {};
    for (const [symbol, q] of Object.entries(quotes)) priceMap[symbol] = q.price;

    const settleAll = async (reason, at) => {
        for (const trade of open) {
            const q = quotes[trade.symbol];
            if (!q) continue; // no price: retry next tick, never invent a fill
            const exit = trade.side === 'long' ? (q.bid ?? q.price) : (q.ask ?? q.price);
            if (await closeTradeRecord(trade, exit, reason, at)) summary.closed += 1;
        }
        summary.cancelled += await cancelPending(challenge, pending, reason);
    };

    if (isTerminal(challenge)) {
        // Ended challenges are immutable: settle leftovers once, no fills.
        if (open.length || pending.length) await settleAll('challenge-ended', challenge.terminalAt ? new Date(challenge.terminalAt) : now);
        const metrics = await recalcChallenge(challenge, { now, prices: priceMap });
        const after = await loadTrades(challenge);
        if (!after.open.length && !after.pending.length && !challenge.settledAt) {
            await FundedChallenge.updateOne({ _id: challenge._id }, { $set: { settledAt: now } });
            challenge.settledAt = now;
        }
        summary.status = metrics.status;
        return summary;
    }
    if (start != null && nowMs < start) return summary; // not started yet

    if (end != null && nowMs >= end) {
        // Forced settlement at the deadline (CHAL-04/06): pending never fill,
        // open positions close at current market but timestamped at deadline
        // so settlement PnL counts; target met by settlement passes, else expired.
        await settleAll('deadline', new Date(end));
        const metrics = await recalcChallenge(challenge, { now, prices: priceMap });
        summary.status = metrics.status;
        return summary;
    }

    const plan = planPriceActions(challenge, open, pending, quotes, now);
    const byId = new Map([...open, ...pending].map((t) => [String(t._id), t]));
    for (const fill of plan.fills) {
        const result = await ChallengeTrade.updateOne(
            { _id: fill.tradeId, status: 'pending' },
            {
                $set: {
                    status: 'open', entryPrice: fill.entryPrice,
                    openedAt: fill.at, filledAt: fill.at,
                    liquidationPrice: liquidationPrice({ ...byId.get(fill.tradeId), entryPrice: fill.entryPrice }),
                },
            },
        );
        if (result.modifiedCount) summary.filled += 1;
    }
    for (const close of plan.closes) {
        const trade = byId.get(close.tradeId);
        if (trade && await closeTradeRecord(trade, close.exitPrice, close.reason, close.at)) {
            summary.closed += 1;
        }
    }

    const metrics = await recalcChallenge(challenge, { now, prices: priceMap });
    summary.status = metrics.status;
    if (isTerminal({ status: metrics.status })) {
        // Lock the result: settle whatever is still open at market and cancel
        // pending orders so the outcome cannot drift after the verdict.
        const after = await loadTrades(challenge);
        for (const trade of after.open) {
            const q = quotes[trade.symbol];
            if (!q) continue;
            const exit = trade.side === 'long' ? (q.bid ?? q.price) : (q.ask ?? q.price);
            if (await closeTradeRecord(trade, exit, 'challenge-ended', now)) summary.closed += 1;
        }
        summary.cancelled += await cancelPending(challenge, after.pending, 'challenge-ended');
        const final = await FundedChallenge.findById(challenge._id);
        if (final) await recalcChallenge(final, { now, prices: priceMap });
    }
    return summary;
}

let checkerTimer = null;
let checkerRunning = false;

async function runChallengeChecker({ now = new Date() } = {}) {
    if (checkerRunning) return { checked: 0, skipped: true };
    checkerRunning = true;
    try {
        const challenges = await FundedChallenge.find({ status: 'active' });
        // Also settle legacy terminal challenges that still hold positions.
        const terminal = await FundedChallenge.find({ status: { $in: ['passed', 'failed'] }, settledAt: null });
        let checked = 0;
        for (const challenge of [...challenges, ...terminal]) {
            try {
                await processChallenge(challenge, { now });
                checked += 1;
            } catch (err) {
                console.warn('[challenge] checker failed for', String(challenge._id), err.message);
            }
        }
        return { checked };
    } finally {
        checkerRunning = false;
    }
}

function startChallengeChecker(intervalMs = 10000) {
    if (checkerTimer) return checkerTimer;
    const tick = () => { runChallengeChecker().catch(() => {}); };
    tick();
    checkerTimer = setInterval(tick, intervalMs);
    checkerTimer.unref?.();
    return checkerTimer;
}

// ── routes ──────────────────────────────────────────────────────────────────

// GET /api/challenge/price?symbol=BTCUSDT
router.get('/price', async (req, res) => {
    try {
        const quote = await fetchPrice(req.query.symbol);
        res.json({ ok: true, symbol: quote.symbol, price: quote.price, bid: quote.bid, ask: quote.ask, at: quote.at });
    } catch (err) {
        sendError(res, err.status || 502, err.message || 'Could not fetch market price.');
    }
});

// GET /api/challenge — read-only (CHAL-12); the checker keeps metrics fresh.
router.get('/', async (req, res) => {
    try {
        const docs = await FundedChallenge.find({ userId: req.appUserId }).sort({ createdAt: -1 }).lean();
        res.json({ ok: true, challenges: docs });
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

// PUT /api/challenge/:id — title always; rules lock after first trade or a
// terminal status (CHAL-05). Unchanged rule values are accepted (the wizard
// submits the whole form).
router.put('/:id', async (req, res) => {
    try {
        const challenge = await loadOwnedChallenge(req, res);
        if (!challenge) return undefined;
        const parsed = parseChallengeBody(req.body || {}, { partial: true });
        if (parsed.error) return sendError(res, 400, parsed.error);
        const ruleChanges = RULE_FIELDS.filter((field) => field in parsed.data
            && String(parsed.data[field]) !== String(challenge[field]));
        if (ruleChanges.length) {
            const tradeCount = await ChallengeTrade.countDocuments({
                challengeId: String(challenge._id),
                userId: challenge.userId,
            });
            if (isTerminal(challenge) || tradeCount > 0) {
                return sendError(res, 409, 'Challenge rules are locked once trading starts or the challenge ends. Create a new challenge to change them.');
            }
        }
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

// GET /api/challenge/:id — read-only.
router.get('/:id', async (req, res) => {
    try {
        const challenge = await loadOwnedChallenge(req, res);
        if (!challenge) return undefined;
        res.json({ ok: true, challenge: publicChallenge(challenge) });
    } catch (err) {
        sendError(res, 500, err.message || 'Failed to load challenge.');
    }
});

// GET /api/challenge/:id/trades — read-only; fills happen in the checker.
router.get('/:id/trades', async (req, res) => {
    try {
        const challenge = await loadOwnedChallenge(req, res);
        if (!challenge) return undefined;
        const trades = await ChallengeTrade.find({
            challengeId: req.params.id,
            userId: req.appUserId,
        }).sort({ openedAt: -1, createdAt: -1 }).lean();
        res.json({ ok: true, trades });
    } catch (err) {
        sendError(res, 500, err.message || 'Failed to load trades.');
    }
});

// GET /api/challenge/:id/trades/open — open positions, pending limits and
// live prices. Read-only: no fills/closes are triggered by polling.
router.get('/:id/trades/open', async (req, res) => {
    try {
        const challenge = await loadOwnedChallenge(req, res);
        if (!challenge) return undefined;
        const [open, pending] = await Promise.all([
            ChallengeTrade.find({ challengeId: req.params.id, userId: req.appUserId, status: 'open' })
                .sort({ openedAt: -1 }).lean(),
            ChallengeTrade.find({ challengeId: req.params.id, userId: req.appUserId, status: 'pending' })
                .sort({ createdAt: -1 }).lean(),
        ]);
        const quotes = await fetchQuotes([...open, ...pending].map((t) => t.symbol));
        const prices = {};
        const priceMeta = {};
        for (const [symbol, q] of Object.entries(quotes)) {
            prices[symbol] = q.price;
            priceMeta[symbol] = { bid: q.bid, ask: q.ask, at: q.at };
        }
        res.json({ ok: true, trades: open, pending, prices, priceMeta });
    } catch (err) {
        sendError(res, 500, err.message || 'Failed to load open positions.');
    }
});

// POST /api/challenge/:id/trade/place
router.post('/:id/trade/place', async (req, res) => {
    try {
        const challenge = await loadOwnedChallenge(req, res);
        if (!challenge) return undefined;
        const body = req.body || {};
        const now = new Date();

        const idempotencyKey = String(body.idempotencyKey || req.headers['idempotency-key'] || '').trim().slice(0, 128) || null;
        if (idempotencyKey) {
            const existing = await ChallengeTrade.findOne({
                challengeId: req.params.id,
                userId: req.appUserId,
                idempotencyKey,
            }).lean();
            if (existing) return res.json({ ok: true, trade: existing, duplicate: true });
        }

        const metrics = await recalcChallenge(challenge, { now });
        const start = startMs(challenge);
        const end = deadlineMs(challenge);
        if (metrics.status !== 'active') {
            return sendError(res, 409, 'This challenge has ended and cannot accept new trades.');
        }
        if (start != null && now.getTime() < start) {
            return sendError(res, 400, `This challenge starts on ${challenge.startDate} (UTC) and cannot accept trades yet.`);
        }
        if (end != null && now.getTime() >= end) {
            return sendError(res, 409, 'This challenge deadline has passed and it cannot accept new trades.');
        }

        const symbol = String(body.symbol || '').trim().toUpperCase();
        if (!SYMBOL_RE.test(symbol)) return sendError(res, 400, 'Enter a valid Binance futures symbol (e.g. BTCUSDT).');

        const side = String(body.side || '').trim().toLowerCase();
        if (side !== 'long' && side !== 'short') return sendError(res, 400, 'Side must be long or short.');

        const orderType = String(body.orderType || 'market').trim().toLowerCase();
        if (orderType !== 'market' && orderType !== 'limit') return sendError(res, 400, 'Order type must be market or limit.');

        const quantity = finiteNumber(body.quantity);
        if (!Number.isFinite(quantity) || quantity <= 0) {
            return sendError(res, 400, 'Quantity must be a positive USDT margin amount.');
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

        // Margin constraint (CHAL-03): quantity is margin; it must fit in the
        // balance left after reserving margin for open/pending positions.
        const { size } = challengeLimits(challenge);
        const balance = Math.max(0, size + (Number(metrics.totalPnl) || 0));
        const reserved = Number(metrics.reservedMargin) || 0;
        const available = balance - reserved;
        if (quantity > available) {
            return sendError(res, 400, `Insufficient margin: $${round2(available)} available ($${round2(balance)} balance, $${round2(reserved)} reserved), $${round2(quantity)} requested.`);
        }

        const market = await fetchPrice(symbol, { fresh: true });
        if (Date.now() - market.at > 10000) {
            return sendError(res, 502, 'Market price is stale. Try again.');
        }
        // Market entries cross the spread: long buys at ask, short sells at bid.
        let entryPrice = side === 'long' ? market.ask : market.bid;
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
        const liq = liquidationPrice({ side, entryPrice, leverage: levRaw });
        if (liq != null && ((side === 'long' && sl <= liq) || (side === 'short' && sl >= liq))) {
            return sendError(res, 400, `Stop loss is beyond the liquidation price ($${round2(liq)} at ${levRaw}x); the position would liquidate before the stop.`);
        }

        // Atomic margin claim + status check (CHAL-13): only one concurrent
        // placement can reserve the last of the available margin, and a
        // challenge that ended mid-placement accepts nothing.
        const claim = await FundedChallenge.findOneAndUpdate(
            {
                _id: challenge._id,
                status: 'active',
                reservedMargin: { $lte: round2(balance - quantity) },
            },
            { $inc: { reservedMargin: quantity }, $set: { hasTrades: true } },
            { new: true },
        );
        if (!claim) {
            return sendError(res, 409, 'Insufficient available margin or the challenge has ended. Refresh and try again.');
        }

        let trade;
        try {
            trade = await ChallengeTrade.create({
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
                liquidationPrice: liq,
                idempotencyKey,
                status: orderType === 'limit' ? 'pending' : 'open',
                openedAt: now,
            });
        } catch (err) {
            await FundedChallenge.updateOne(
                { _id: challenge._id },
                { $inc: { reservedMargin: -quantity } },
            ).catch(() => {});
            if (err?.code === 11000 && idempotencyKey) {
                const existing = await ChallengeTrade.findOne({
                    challengeId: req.params.id,
                    userId: req.appUserId,
                    idempotencyKey,
                }).lean();
                if (existing) return res.json({ ok: true, trade: existing, duplicate: true });
            }
            throw err;
        }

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
        const cancelled = await ChallengeTrade.findOneAndUpdate(
            {
                _id: tradeId,
                challengeId: req.params.id,
                userId: req.appUserId,
                status: 'pending',
            },
            { $set: { status: 'cancelled', closeReason: 'cancelled', closedAt: new Date() } },
            { new: true },
        ).lean();
        if (!cancelled) return sendError(res, 404, 'Pending order not found.');
        await recalcChallenge(challenge);
        res.json({ ok: true });
    } catch (err) {
        sendError(res, 500, err.message || 'Failed to cancel order.');
    }
});

// POST /api/challenge/:id/trade/close — close an open position at market.
// Blocked once the challenge has ended or the deadline passed; the checker
// force-settles instead (CHAL-04).
router.post('/:id/trade/close', async (req, res) => {
    try {
        const challenge = await loadOwnedChallenge(req, res);
        if (!challenge) return undefined;
        const tradeId = String(req.body?.tradeId || '');
        if (!isObjectId(tradeId)) return sendError(res, 400, 'Valid tradeId required.');
        const now = new Date();
        if (isTerminal(challenge) || isExpired(challenge, now.getTime())) {
            return sendError(res, 409, 'This challenge has ended; open positions are settled automatically at the deadline/verdict price.');
        }

        const trade = await ChallengeTrade.findOne({
            _id: tradeId,
            challengeId: req.params.id,
            userId: req.appUserId,
            status: 'open',
        }).lean();
        if (!trade) return sendError(res, 404, 'Open position not found.');

        const quote = await fetchPrice(trade.symbol, { fresh: true });
        if (Date.now() - quote.at > 10000) {
            return sendError(res, 502, 'Market price is stale. Try again.');
        }
        const exitPrice = trade.side === 'long' ? quote.bid : quote.ask;
        const updated = await closeTradeRecord(trade, exitPrice, 'manual', now);
        if (!updated) return sendError(res, 404, 'Open position not found.');

        const metrics = await recalcChallenge(challenge, { now, prices: { [trade.symbol]: quote.price } });
        const fresh = await FundedChallenge.findById(challenge._id).lean();
        res.json({
            ok: true,
            exitPrice,
            pnl: updated.pnl,
            fees: updated.fees,
            funding: updated.funding,
            rrAchieved: updated.rrAchieved,
            trade: updated,
            metrics,
            challenge: publicChallenge(fresh, metrics),
        });
    } catch (err) {
        sendError(res, err.status || 500, err.message || 'Failed to close position.');
    }
});

// GET /api/challenge/:id/daily-pnl — read-only, same source as recalc.
router.get('/:id/daily-pnl', async (req, res) => {
    try {
        const challenge = await loadOwnedChallenge(req, res);
        if (!challenge) return undefined;
        const trades = await ChallengeTrade.find({
            challengeId: req.params.id,
            userId: req.appUserId,
            status: 'closed',
        }).lean();
        res.json({ ok: true, data: dailySeries(challenge, trades), timezone: 'UTC' });
    } catch (err) {
        sendError(res, 500, err.message || 'Failed to load daily P&L.');
    }
});

module.exports = {
    router,
    startChallengeChecker,
    runChallengeChecker,
    processChallenge,
    recalcChallenge,
    fetchPrice,
    // Exported for unit tests.
    helpers: {
        parseDateOnly,
        deadlineMs,
        startMs,
        isExpired,
        isTerminal,
        parseChallengeBody,
        round2,
        liquidationPrice,
        tradePnl,
        evaluateClosed,
        evaluateEquity,
        planPriceActions,
        dailySeries,
        challengeLimits,
        _clearPriceCache: () => { priceCache.clear(); priceInflight.clear(); },
    },
};
