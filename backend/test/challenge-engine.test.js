'use strict';

/**
 * CHAL-01..15 regression tests. Pure engine tests plus route/checker tests
 * against in-memory fake models and a stubbed Binance public price feed.
 * No live trading, no real keys, no network.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const mongoose = require('mongoose');

const { FundedChallenge, ChallengeTrade } = require('../models');
const challengeRoutes = require('../challenge_routes');
const { helpers } = challengeRoutes;
const {
    evaluateClosed, evaluateEquity, planPriceActions, dailySeries,
    liquidationPrice, tradePnl,
} = helpers;

// ── in-memory fake models ───────────────────────────────────────────────────

const store = { challenges: [], trades: [], writes: 0 };
let fetchHandler = null;
let fetchCalls = [];

function clone(doc) {
    if (!doc) return doc;
    const { save, toObject, ...rest } = doc;
    return structuredClone(rest);
}
function asDoc(doc) {
    if (!doc) return null;
    doc.save = async () => doc;
    doc.toObject = () => clone(doc);
    return doc;
}
function matches(filter, doc) {
    return Object.entries(filter || {}).every(([key, cond]) => {
        if (key === '$or') return cond.some((f) => matches(f, doc));
        const value = doc[key];
        if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
            if ('$in' in cond) return cond.$in.includes(value);
            if ('$lte' in cond) return value != null && value <= cond.$lte;
            if ('$exists' in cond) return (value !== undefined) === cond.$exists;
            return false;
        }
        if (cond === null) return value == null;
        return String(value) === String(cond);
    });
}
function applyUpdate(doc, update) {
    for (const [k, v] of Object.entries(update.$set || {})) doc[k] = v;
    for (const [k, v] of Object.entries(update.$inc || {})) doc[k] = (Number(doc[k]) || 0) + v;
}
class FakeQuery {
    constructor(result) { this.result = result; }
    sort() { return this; }
    lean() { return Promise.resolve(Array.isArray(this.result) ? this.result.map(clone) : clone(this.result)); }
    then(resolve, reject) { return Promise.resolve(this.result).then(resolve, reject); }
}
function fakeModel(collection) {
    return {
        find: (filter) => new FakeQuery(store[collection].filter((d) => matches(filter, d)).map(asDoc)),
        findOne: (filter) => new FakeQuery(asDoc(store[collection].find((d) => matches(filter, d)) || null)),
        findById: (id) => new FakeQuery(asDoc(store[collection].find((d) => String(d._id) === String(id)) || null)),
        create: async (obj) => {
            store.writes += 1;
            if (obj.idempotencyKey && store[collection].some((d) => d.challengeId === obj.challengeId && d.idempotencyKey === obj.idempotencyKey)) {
                throw Object.assign(new Error('duplicate key'), { code: 11000 });
            }
            const doc = { _id: new mongoose.Types.ObjectId().toString(), createdAt: new Date(), ...obj };
            store[collection].push(doc);
            return asDoc(doc);
        },
        updateOne: async (filter, update) => {
            store.writes += 1;
            const doc = store[collection].find((d) => matches(filter, d));
            if (!doc) return { matchedCount: 0, modifiedCount: 0 };
            applyUpdate(doc, update);
            return { matchedCount: 1, modifiedCount: 1 };
        },
        findOneAndUpdate: (filter, update) => {
            store.writes += 1;
            const doc = store[collection].find((d) => matches(filter, d));
            if (doc) applyUpdate(doc, update);
            return new FakeQuery(asDoc(doc || null));
        },
        findOneAndDelete: async (filter) => {
            store.writes += 1;
            const i = store[collection].findIndex((d) => matches(filter, d));
            return i < 0 ? null : asDoc(store[collection].splice(i, 1)[0]);
        },
        deleteMany: async (filter) => {
            store.writes += 1;
            const before = store[collection].length;
            store[collection] = store[collection].filter((d) => !matches(filter, d));
            return { deletedCount: before - store[collection].length };
        },
        countDocuments: async (filter) => store[collection].filter((d) => matches(filter, d)).length,
    };
}
Object.assign(FundedChallenge, fakeModel('challenges'));
Object.assign(ChallengeTrade, fakeModel('trades'));

function reset() {
    store.challenges = [];
    store.trades = [];
    store.writes = 0;
    fetchCalls = [];
    helpers._clearPriceCache();
    fetchHandler = async () => ({ ok: true, status: 200, json: async () => ({ bidPrice: '99', askPrice: '101' }) });
    global.fetch = async (url) => { fetchCalls.push(String(url)); return fetchHandler(String(url)); };
}

function makeChallenge(overrides = {}) {
    const doc = {
        _id: new mongoose.Types.ObjectId().toString(),
        userId: 'user1',
        title: 'Test',
        accountSize: 10000,
        profitTargetPct: 10,
        maxDailyDrawdownPct: 5,
        maxTotalDrawdownPct: 10,
        startDate: '2026-01-01',
        durationDays: 30,
        status: 'active',
        totalPnl: 0, dailyPnl: 0, dailyDrawdown: 0, worstDailyDrawdown: 0,
        totalDrawdown: 0, peakPnl: 0, reservedMargin: 0, metricsVersion: 0,
        tradesCount: 0, wins: 0, losses: 0, hasTrades: false,
        createdAt: new Date(),
        ...overrides,
    };
    store.challenges.push(doc);
    return asDoc(doc);
}
function makeTrade(challenge, overrides = {}) {
    const doc = {
        _id: new mongoose.Types.ObjectId().toString(),
        userId: 'user1',
        challengeId: String(challenge._id),
        symbol: 'BTCUSDT', side: 'long', orderType: 'market',
        entryPrice: 100, limitPrice: null, exitPrice: null,
        quantity: 100, leverage: 1, sl: 90, tp: 120,
        pnl: 0, status: 'open',
        openedAt: new Date('2026-01-02T00:00:00Z'), closedAt: null,
        createdAt: new Date(),
        ...overrides,
    };
    store.trades.push(doc);
    return doc;
}
const closedTrade = (challenge, pnl, closedAt, overrides = {}) => makeTrade(challenge, {
    status: 'closed', pnl, closedAt: new Date(closedAt),
    openedAt: new Date(new Date(closedAt).getTime() - 3600000), ...overrides,
});

let server;
let base;
test.before(async () => {
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => { req.appUserId = 'user1'; next(); });
    app.use('/api/challenge', challengeRoutes.router);
    await new Promise((resolve) => { server = app.listen(0, resolve); });
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

const realFetch = global.fetch;
async function http(method, path, body) {
    const res = await realFetch(`${base}${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json() };
}

const todayUtc = () => new Date().toISOString().slice(0, 10);
const dayOffset = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

// ── CHAL-01/07: protective exits, wick/gap fills ────────────────────────────

test('[CHAL-01] checker closes through SL at gap price without any UI poll', async () => {
    reset();
    const challenge = makeChallenge();
    const trade = makeTrade(challenge, { sl: 90, tp: 120 });
    const summary = await challengeRoutes.processChallenge(challenge, {
        now: new Date('2026-01-10T12:00:00Z'),
        quotes: { BTCUSDT: { price: 85, bid: 84.9, ask: 85.1, open: 88, high: 89, low: 84 } },
    });
    assert.equal(summary.closed, 1);
    assert.equal(trade.status, 'closed');
    assert.equal(trade.exitPrice, 88); // gap open, not the 90 stop
    assert.equal(trade.closeReason, 'stop-loss');
    assert.ok(trade.pnl < 0);
});

test('[CHAL-01] TP and liquidation trigger; SL wins when both in one candle', () => {
    const challenge = { accountSize: 10000, profitTargetPct: 10, maxDailyDrawdownPct: 5, maxTotalDrawdownPct: 10, startDate: '2026-01-01', durationDays: 30, status: 'active' };
    const now = new Date('2026-01-10T12:00:00Z');
    const tpTrade = { _id: 'a', symbol: 'BTCUSDT', side: 'long', entryPrice: 100, quantity: 100, leverage: 1, sl: 90, tp: 120, status: 'open' };
    let plan = planPriceActions(challenge, [tpTrade], [], { BTCUSDT: { price: 125, open: 118, high: 126, low: 117 } }, now);
    assert.deepEqual(plan.closes.map((c) => [c.exitPrice, c.reason]), [[120, 'take-profit']]);

    plan = planPriceActions(challenge, [tpTrade], [], { BTCUSDT: { price: 110, open: 110, high: 125, low: 85 } }, now);
    assert.equal(plan.closes[0].reason, 'stop-loss'); // conservative same-candle ordering

    const levTrade = { ...tpTrade, _id: 'b', leverage: 10, sl: 50, tp: 200 };
    // Liquidation for 10x long from 100: 100*(1-0.995/10) = 90.05
    assert.ok(Math.abs(liquidationPrice(levTrade) - 90.05) < 1e-9);
    plan = planPriceActions(challenge, [levTrade], [], { BTCUSDT: { price: 89, open: 95, high: 96, low: 89 } }, now);
    assert.equal(plan.closes[0].reason, 'liquidation');
    assert.ok(Math.abs(plan.closes[0].exitPrice - 90.05) < 1e-9);
});

test('[CHAL-07] pending limit fills on a wick and at the gap price', () => {
    const challenge = { accountSize: 10000, profitTargetPct: 10, maxDailyDrawdownPct: 5, maxTotalDrawdownPct: 10, startDate: '2026-01-01', durationDays: 30, status: 'active' };
    const now = new Date('2026-01-10T12:00:00Z');
    const pending = { _id: 'p', symbol: 'BTCUSDT', side: 'long', entryPrice: 95, limitPrice: 95, quantity: 100, leverage: 1, sl: 90, tp: 120, status: 'pending' };
    // Wick to 94, back to 100: fills at the limit.
    let plan = planPriceActions(challenge, [], [pending], { BTCUSDT: { price: 100, open: 99, high: 101, low: 94 } }, now);
    assert.deepEqual(plan.fills.map((f) => f.entryPrice), [95]);
    // Gap open at 90 through the limit: fills at the gap price.
    plan = planPriceActions(challenge, [], [pending], { BTCUSDT: { price: 92, open: 90, high: 93, low: 89 } }, now);
    assert.deepEqual(plan.fills.map((f) => f.entryPrice), [90]);
    // No touch: no fill.
    plan = planPriceActions(challenge, [], [pending], { BTCUSDT: { price: 100, open: 99, high: 101, low: 96 } }, now);
    assert.equal(plan.fills.length, 0);
});

// ── CHAL-02/08: equity drawdown ─────────────────────────────────────────────

test('[CHAL-02] intraday equity breach fails immediately and recovery cannot undo it', async () => {
    reset();
    const challenge = makeChallenge({ dayStartEquity: 10000, dayStartDate: '2026-01-10', dailyDate: '2026-01-10' });
    const trade = makeTrade(challenge, { quantity: 1000, leverage: 10, sl: 50, tp: 200 });
    // Price 94: gross -600 on 10000 notional, fees ~9.70 => equity ~9390,
    // drop from day-start 10000 is ~610 > 500 daily limit.
    let summary = await challengeRoutes.processChallenge(challenge, {
        now: new Date('2026-01-10T12:00:00Z'),
        quotes: { BTCUSDT: { price: 94, bid: 93.9, ask: 94.1, open: 95, high: 96, low: 93.5 } },
    });
    assert.equal(summary.status, 'failed');
    assert.equal(challenge.terminalReason, 'daily-drawdown');
    assert.equal(trade.status, 'closed'); // settled at verdict
    assert.equal(trade.closeReason, 'challenge-ended');

    summary = await challengeRoutes.processChallenge(challenge, {
        now: new Date('2026-01-10T13:00:00Z'),
        quotes: { BTCUSDT: { price: 150, bid: 149, ask: 151, open: 140, high: 155, low: 139 } },
    });
    assert.equal(summary.status, 'failed'); // locked despite recovery
});

test('[CHAL-08] +400 then -900 same UTC day breaches the 5% daily rule', () => {
    reset();
    const challenge = makeChallenge();
    const trades = [
        closedTrade(challenge, 400, '2026-01-05T10:00:00Z'),
        closedTrade(challenge, -900, '2026-01-05T15:00:00Z'),
    ];
    const result = evaluateClosed(challenge, trades, new Date('2026-01-06T00:00:00Z'));
    assert.equal(result.totalPnl, -500);
    assert.equal(result.worstDailyDrawdown, -500); // drop from day-start, exactly at limit
    assert.equal(result.terminal.status, 'failed');
    assert.equal(result.terminal.reason, 'daily-drawdown');
});

test('[CHAL-09] total drawdown is static: +9% then back to -1% does not fail a 10% rule', () => {
    reset();
    const challenge = makeChallenge({ maxDailyDrawdownPct: 20 }); // isolate total rule
    const trades = [
        closedTrade(challenge, 900, '2026-01-05T10:00:00Z'),
        closedTrade(challenge, -1000, '2026-01-06T10:00:00Z'),
    ];
    const result = evaluateClosed(challenge, trades, new Date('2026-01-07T00:00:00Z'));
    assert.equal(result.totalPnl, -100);
    assert.equal(result.totalDrawdown, -100); // static from starting balance, not -1000 trailing
    assert.equal(result.terminal, null);
});

test('[CHAL-02] equity view includes unrealised PnL net of costs', () => {
    const challenge = { accountSize: 10000, profitTargetPct: 10, maxDailyDrawdownPct: 5, maxTotalDrawdownPct: 10 };
    const open = [{ symbol: 'BTCUSDT', side: 'long', entryPrice: 100, quantity: 1000, leverage: 10, openedAt: new Date() }];
    const eq = evaluateEquity(challenge, 0, open, { BTCUSDT: 110 }, new Date());
    // Gross +1000, fees 5 + 5.50 = 10.50 => unrealised 989.50
    assert.ok(Math.abs(eq.unrealisedPnl - 989.5) < 0.01);
    assert.ok(Math.abs(eq.equity - 10989.5) < 0.01);
});

// ── CHAL-04/06/10: chronology, lifecycle ────────────────────────────────────

test('[CHAL-04] breach before target fails; target after deadline expires', () => {
    reset();
    const challenge = makeChallenge({ maxDailyDrawdownPct: 20 });
    let trades = [
        closedTrade(challenge, -1000, '2026-01-05T10:00:00Z'), // total DD exactly 10% -> fail Monday
        closedTrade(challenge, 2500, '2026-01-06T10:00:00Z'), // target Tuesday
    ];
    let result = evaluateClosed(challenge, trades, new Date('2026-01-07T00:00:00Z'));
    assert.equal(result.terminal.status, 'failed');
    assert.equal(result.terminal.at.toISOString(), '2026-01-05T10:00:00.000Z');

    store.trades = [];
    trades = [closedTrade(challenge, 1500, '2026-02-05T10:00:00Z')]; // after 2026-01-31 deadline
    result = evaluateClosed(challenge, trades, new Date('2026-02-06T00:00:00Z'));
    assert.equal(result.terminal.status, 'failed');
    assert.equal(result.terminal.reason, 'expired');
    assert.equal(result.totalPnl, 0); // post-deadline PnL excluded
});

test('[CHAL-06] pending limits never fill after expiry; open positions settle at deadline', async () => {
    reset();
    const challenge = makeChallenge();
    const pending = makeTrade(challenge, { status: 'pending', orderType: 'limit', entryPrice: 95, limitPrice: 95 });
    const open = makeTrade(challenge, { sl: 50, tp: 200 });
    const summary = await challengeRoutes.processChallenge(challenge, {
        now: new Date('2026-02-02T12:00:00Z'), // after deadline
        quotes: { BTCUSDT: { price: 90, bid: 89.9, ask: 90.1, open: 91, high: 92, low: 89 } },
    });
    assert.equal(pending.status, 'cancelled');
    assert.equal(open.status, 'closed');
    assert.equal(open.closeReason, 'deadline');
    assert.equal(open.closedAt.toISOString(), '2026-01-31T00:00:00.000Z');
    assert.equal(summary.status, 'failed');
    assert.equal(challenge.terminalReason, 'expired');
});

test('[CHAL-10] daily series is bounded, fully dated, and matches recalc total', () => {
    reset();
    const challenge = makeChallenge();
    const trades = [
        closedTrade(challenge, 100, '2025-12-31T10:00:00Z', { openedAt: new Date('2025-12-30T10:00:00Z') }), // pre-start
        closedTrade(challenge, 200, '2026-01-03T10:00:00Z'),
        closedTrade(challenge, -50, '2026-01-05T10:00:00Z'),
        closedTrade(challenge, 999, '2026-02-03T10:00:00Z'), // post-deadline
    ];
    const now = new Date('2026-02-10T00:00:00Z');
    const series = dailySeries(challenge, trades, now);
    const closed = evaluateClosed(challenge, trades, now);
    assert.equal(series[0].date, '2026-01-01');
    assert.equal(series[series.length - 1].date, '2026-01-30'); // last challenge day
    assert.equal(series[series.length - 1].running, closed.totalPnl);
    assert.equal(closed.totalPnl, 150);
});

// ── CHAL-03/11: margin, liquidation floor, costs ────────────────────────────

test('[CHAL-03] PnL is floored at margin and liquidation price is modelled', () => {
    const trade = { side: 'long', entryPrice: 100, quantity: 500, leverage: 125, openedAt: new Date() };
    const { pnl } = tradePnl(trade, 1, new Date()); // catastrophic gap
    assert.equal(pnl, -500);
    assert.ok(Math.abs(liquidationPrice(trade) - 100 * (1 - 0.995 / 125)) < 1e-9);
});

test('[CHAL-11] round-trip PnL includes fees and funding (hand-calculated)', () => {
    const openedAt = new Date('2026-01-02T00:00:00Z');
    const trade = { side: 'long', entryPrice: 100, quantity: 1000, leverage: 10, openedAt };
    // Exit 110 after 8h: gross +1000; fees 0.05%*10000 + 0.05%*11000 = 5+5.50;
    // funding 0.01%*10000 = 1. Net = 988.50.
    const { gross, fees, funding, pnl } = tradePnl(trade, 110, new Date('2026-01-02T08:00:00Z'));
    assert.equal(gross, 1000);
    assert.ok(Math.abs(fees - 10.5) < 1e-9);
    assert.ok(Math.abs(funding - 1) < 1e-9);
    assert.ok(Math.abs(pnl - 988.5) < 1e-9);
});

test('[CHAL-11] unknown symbol vs outage errors are distinct; concurrent quotes dedupe', async () => {
    reset();
    fetchHandler = async () => ({ ok: false, status: 400, json: async () => ({ code: -1121, msg: 'Invalid symbol.' }) });
    await assert.rejects(() => challengeRoutes.fetchPrice('NOPEUSDT'), (e) => e.status === 400 && e.code === 'UNKNOWN_SYMBOL');
    fetchHandler = async () => ({ ok: false, status: 500, json: async () => ({}) });
    await assert.rejects(() => challengeRoutes.fetchPrice('BTCUSDT'), (e) => e.status === 502 && e.code === 'PRICE_UNAVAILABLE');

    reset();
    const [a, b] = await Promise.all([challengeRoutes.fetchPrice('BTCUSDT'), challengeRoutes.fetchPrice('BTCUSDT')]);
    assert.equal(fetchCalls.length, 1); // deduped
    assert.equal(a.bid, 99);
    assert.equal(a.ask, 101);
    assert.equal(a.price, 100);
    assert.equal(b.price, 100);
});

// ── route tests ─────────────────────────────────────────────────────────────

test('[CHAL-03/11/13] placement enforces margin, crosses spread, dedupes by idempotency key', async () => {
    reset();
    const challenge = makeChallenge({ startDate: todayUtc(), durationDays: 30 });
    const place = (body) => http('POST', `/api/challenge/${challenge._id}/trade/place`, body);

    let r = await place({ symbol: 'BTCUSDT', side: 'long', quantity: 20000, leverage: 125, sl: 90, tp: 120 });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /Insufficient margin/);

    r = await place({ symbol: 'BTCUSDT', side: 'long', quantity: 1000, leverage: 10, sl: 95, tp: 120, idempotencyKey: 'order-1' });
    assert.equal(r.status, 200);
    assert.equal(r.body.trade.entryPrice, 101); // long buys at ask
    const tradeId = r.body.trade._id;

    r = await place({ symbol: 'BTCUSDT', side: 'long', quantity: 1000, leverage: 10, sl: 95, tp: 120, idempotencyKey: 'order-1' });
    assert.equal(r.status, 200);
    assert.equal(r.body.duplicate, true);
    assert.equal(r.body.trade._id, tradeId);
    assert.equal(store.trades.length, 1);

    // Reserved margin: 9000 left, requesting 9500 must fail.
    r = await place({ symbol: 'BTCUSDT', side: 'long', quantity: 9500, leverage: 1, sl: 90, tp: 120 });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /Insufficient margin/);

    // SL beyond liquidation rejected (125x liq ~100.2 from ask 101... sl 99 is beyond).
    r = await place({ symbol: 'BTCUSDT', side: 'long', quantity: 10, leverage: 125, sl: 99, tp: 120 });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /liquidation/);

    // Close crosses spread the other way (bid 99) and includes fees.
    r = await http('POST', `/api/challenge/${challenge._id}/trade/close`, { tradeId });
    assert.equal(r.status, 200);
    assert.equal(r.body.exitPrice, 99);
    assert.ok(r.body.fees > 0);
    assert.ok(r.body.pnl < ((99 - 101) / 101) * 10000); // worse than gross: fees deducted
});

test('[CHAL-13] concurrent placements cannot both reserve the last margin', async () => {
    reset();
    const challenge = makeChallenge({ startDate: todayUtc(), durationDays: 30 });
    const body = { symbol: 'BTCUSDT', side: 'long', quantity: 10000, leverage: 1, sl: 90, tp: 120 };
    const [a, b] = await Promise.all([
        http('POST', `/api/challenge/${challenge._id}/trade/place`, { ...body, idempotencyKey: 'race-a' }),
        http('POST', `/api/challenge/${challenge._id}/trade/place`, { ...body, idempotencyKey: 'race-b' }),
    ]);
    assert.equal([a.status, b.status].filter((s) => s === 200).length, 1);
    assert.ok([400, 409].includes([a.status, b.status].find((s) => s !== 200)));
    assert.equal(store.trades.length, 1);
});

test('[CHAL-05/10/04] rules lock after first trade; pre-start and post-deadline trading blocked', async () => {
    reset();
    const challenge = makeChallenge({ startDate: todayUtc(), durationDays: 30 });
    let r = await http('PUT', `/api/challenge/${challenge._id}`, { accountSize: 50000 });
    assert.equal(r.status, 200); // no trades yet: editable

    r = await http('POST', `/api/challenge/${challenge._id}/trade/place`,
        { symbol: 'BTCUSDT', side: 'long', quantity: 100, leverage: 1, sl: 90, tp: 120 });
    assert.equal(r.status, 200);
    const tradeId = r.body.trade._id;

    r = await http('PUT', `/api/challenge/${challenge._id}`, { maxDailyDrawdownPct: 50 });
    assert.equal(r.status, 409);
    r = await http('PUT', `/api/challenge/${challenge._id}`, { title: 'Renamed' });
    assert.equal(r.status, 200);
    // Wizard resubmits unchanged rules with a new title: allowed.
    r = await http('PUT', `/api/challenge/${challenge._id}`, {
        title: 'Renamed again', accountSize: 50000, profitTargetPct: 10,
        maxDailyDrawdownPct: 5, maxTotalDrawdownPct: 10,
        startDate: todayUtc(), durationDays: 30,
    });
    assert.equal(r.status, 200);

    const future = makeChallenge({ startDate: dayOffset(2), durationDays: 30 });
    r = await http('POST', `/api/challenge/${future._id}/trade/place`,
        { symbol: 'BTCUSDT', side: 'long', quantity: 100, leverage: 1, sl: 90, tp: 120 });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /starts on/);

    const expired = makeChallenge({ startDate: dayOffset(-2), durationDays: 1 });
    const expiredTrade = makeTrade(expired, { openedAt: new Date(Date.now() - 86400000) });
    r = await http('POST', `/api/challenge/${expired._id}/trade/close`, { tradeId: expiredTrade._id });
    assert.equal(r.status, 409); // forced settlement only
    void tradeId;
});

test('[CHAL-12] GETs perform no writes; stale recalc cannot overwrite terminal status', async () => {
    reset();
    const challenge = makeChallenge({ startDate: todayUtc(), durationDays: 30 });
    makeTrade(challenge, { openedAt: new Date() });
    store.writes = 0;
    for (const path of ['/api/challenge', `/api/challenge/${challenge._id}`,
        `/api/challenge/${challenge._id}/trades`, `/api/challenge/${challenge._id}/trades/open`,
        `/api/challenge/${challenge._id}/daily-pnl`]) {
        const r = await http('GET', path);
        assert.equal(r.status, 200, path);
    }
    assert.equal(store.writes, 0);

    // Concurrent close+recalc: stored terminal verdict survives a stale writer.
    challenge.status = 'failed';
    challenge.terminalReason = 'daily-drawdown';
    challenge.metricsVersion = 5;
    const stale = { ...clone(challenge), status: 'active', metricsVersion: 4 };
    const result = await challengeRoutes.recalcChallenge(stale, { now: new Date() });
    assert.equal(result.status, 'failed');
    assert.equal(challenge.status, 'failed');
});

// ── CHAL-14/15: frontend authority + model validation ───────────────────────

test('[CHAL-14/15] frontend displays backend verdict; Feb 31 rejected client-side', async () => {
    const util = await import('../../frontend/src/utils/challenge.js');
    // Exactly-at-limit backend failure is shown as failed.
    assert.equal(util.challengeStatus({ status: 'failed', totalPnl: 0, accountSize: 10000 }), 'failed');
    // Backend still active even though rounded PnL looks past target: no
    // frontend-invented pass.
    const status = util.challengeStatus({
        status: 'active', totalPnl: 1000, accountSize: 10000, profitTargetPct: 10,
        maxDailyDrawdownPct: 5, maxTotalDrawdownPct: 10,
        dailyDrawdown: 0, totalDrawdown: 0,
        startDate: todayUtc(), durationDays: 30,
    });
    assert.notEqual(status, 'passed');
    assert.equal(util.dateKeyToUtc('2026-02-31'), null);
    assert.match(util.validateChallengeForm({
        accountSize: 10000, profitTargetPct: 10, maxDailyDrawdownPct: 5,
        maxTotalDrawdownPct: 10, startDate: '2026-02-31', durationDays: 30,
    }), /start date/i);
    assert.equal(util.rulesLocked({ status: 'active', hasTrades: true }), true);
    assert.equal(util.rulesLocked({ status: 'active', hasTrades: false }), false);
    assert.equal(util.rulesLocked({ status: 'failed', hasTrades: false }), true);
    // Missing price is an explicit null, never $0 (CHAL-15).
    assert.equal(util.unrealisedPnl({ side: 'long', entryPrice: 100, quantity: 100, leverage: 1 }, null), null);
    assert.ok(util.unrealisedPnl({ side: 'long', entryPrice: 100, quantity: 100, leverage: 1 }, 110) > 0);
});

test('[CHAL-15] model validation rejects invalid payloads', async () => {
    const badChallenge = new FundedChallenge({ accountSize: -5, status: 'won', maxDailyDrawdownPct: 500 });
    await assert.rejects(() => badChallenge.validate(), /userId|accountSize|status|maxDailyDrawdownPct/);
    const badTrade = new ChallengeTrade({
        userId: 'u', challengeId: 'c', symbol: 'BTCUSDT', side: 'up',
        entryPrice: 100, quantity: -1, leverage: 500, status: 'filled',
    });
    await assert.rejects(() => badTrade.validate(), /side|quantity|leverage|status/);
    const okTrade = new ChallengeTrade({
        userId: 'u', challengeId: 'c', symbol: 'BTCUSDT', side: 'long',
        entryPrice: 100, quantity: 100, leverage: 10, status: 'open',
    });
    await okTrade.validate();
});
