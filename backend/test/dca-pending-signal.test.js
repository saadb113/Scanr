'use strict';

// DCA-10: indicator entry edges are queued with an expiry when the bot cannot open
// (cooldown, active deal) or when an open fails, and consumed only after a deal opens.
const test = require('node:test');
const assert = require('node:assert/strict');
const { DcaBot, DcaDeal, BotLog } = require('../models');
const dcaBot = require('../dcaBot');

function clone(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }
function query(value) { const p = Promise.resolve(value); const q = { sort: () => q, select: () => q, lean: async () => value, then: (res, rej) => p.then(res, rej), catch: (rej) => p.catch(rej) }; return q; }

function installFakes({ bot, deal, broker }) {
    const orig = {
        dealFindOne: DcaDeal.findOne, dealUpdateOne: DcaDeal.updateOne, dealFindById: DcaDeal.findById, dealCreate: DcaDeal.create,
        botUpdateOne: DcaBot.updateOne, botFindById: DcaBot.findById, botFindOne: DcaBot.findOne, logCreate: BotLog.create,
    };
    const state = { bot: clone(bot), deal: deal ? clone(deal) : null, logs: [], broker };
    const matches = (o, f) => !!o && Object.entries(f).every(([k, v]) => String(o[k]) === String(v));
    DcaDeal.findOne = (f) => query(matches(state.deal, f) ? clone(state.deal) : null);
    DcaDeal.findById = (id) => query(state.deal && String(state.deal._id) === String(id) ? clone(state.deal) : null);
    DcaDeal.updateOne = async (f, u) => { if (matches(state.deal, f)) { Object.assign(state.deal, clone(u.$set || u)); return { modifiedCount: 1 }; } return { modifiedCount: 0 }; };
    DcaDeal.create = async (doc) => { state.deal = clone(doc); if (!state.deal._id) state.deal._id = 'd-new'; return state.deal; };
    DcaBot.updateOne = async (f, u) => { Object.assign(state.bot, clone(u.$set || u)); return { modifiedCount: 1 }; };
    DcaBot.findOne = () => query(clone(state.bot));
    DcaBot.findById = () => query(clone(state.bot));
    BotLog.create = async (doc) => { state.logs.push(doc); return doc; };
    dcaBot.setBrokerFactory(() => broker);
    return {
        state,
        restore() {
            Object.assign(DcaDeal, { findOne: orig.dealFindOne, updateOne: orig.dealUpdateOne, findById: orig.dealFindById, create: orig.dealCreate });
            Object.assign(DcaBot, { updateOne: orig.botUpdateOne, findById: orig.botFindById, findOne: orig.botFindOne });
            BotLog.create = orig.logCreate; dcaBot.setBrokerFactory(null); dcaBot.setTriggerEvaluator(null);
        },
    };
}

function makeBroker() {
    const calls = { market: [], limit: [], stop: [] }; let seq = 100;
    const api = {
        calls, failGetFiltersOnce: false,
        async getFilters() { if (api.failGetFiltersOnce) { api.failGetFiltersOnce = false; throw new Error('temporary venue outage'); } return { stepSize: 0.001, tickSize: 0.01, minQty: 0.001, minNotional: 0 }; },
        async getPrice() { return 100; },
        async setLeverage() { return { ok: true }; },
        async getOrderByClientId() { return null; },
        async getOrder(_s, id) { throw new Error('Order not found ' + id); },
        async cancelOrder(_s, id) { return { ok: true, orderId: String(id) }; },
        async placeMarket(p) { calls.market.push(p); return { orderId: 'M' + (++seq), status: 'FILLED', executedQty: p.quantity, avgPrice: 100, price: 100, commission: 0 }; },
        async placeLimit(p) { calls.limit.push(p); return { orderId: 'L' + (++seq), status: 'NEW', origQty: p.quantity, price: p.price, executedQty: 0 }; },
        async placeStopMarket(p) { calls.stop.push(p); return { orderId: 'S' + (++seq), status: 'NEW', origQty: p.quantity, stopPrice: p.stopPrice }; },
    };
    return api;
}

const BUCKET_MS = 900000;
const BUCKET = BUCKET_MS * 2; // 1,800,000 — aligned to 15m
const NOW = BUCKET + 5000;
const EXPECTED_EXPIRY = BUCKET + BUCKET_MS + 60000; // end of candle bucket + 1 minute grace

function makeBot(overrides = {}) {
    return {
        _id: 'b1', userId: 'u1', name: 'Trigger DCA', symbol: 'BTCUSDT', venue: 'binance', exchangeAccount: 'demo:paper',
        direction: 'long', status: 'running', baseOrderSize: 100, safetyOrderSize: 0, safetyOrderSizeScale: 1,
        maxSafetyOrders: 0, priceDeviationPct: 5, priceDeviationScale: 1, takeProfitPct: 3, stopLossPct: 0,
        cooldownAfterCloseMinutes: 5, leverage: 1, entryTrigger: 'indicator', entryTimeframe: '15m',
        entryConditions: [{ id: 'c1', type: 'RSI', params: { period: 14 } }],
        // Previous closed candle was false → a matching evaluation on the new bucket is a false→true edge.
        triggerState: { lastResult: false, candleOpenTs: BUCKET - BUCKET_MS, checkedAt: new Date(BUCKET - 1000), detail: 'not yet' },
        pendingSignal: null, closedDeals: 0, realizedPnl: 0, feesPaid: 0,
        ...overrides,
    };
}
function completedDeal(closedAtMs) {
    return { _id: 'old-d', dcaBotId: 'b1', status: 'completed', closedAt: new Date(closedAtMs), openedAt: new Date(closedAtMs - 60000) };
}
function activeDeal() {
    return {
        _id: 'd1', dcaBotId: 'b1', userId: 'u1', symbol: 'BTCUSDT', direction: 'long', status: 'active',
        baseOrderId: 'base1', baseOrderPrice: 100, baseOrderQty: 1, safetyOrders: [], safetyOrdersFilled: 0, pendingSafety: null, safetySkippedLevel: 0,
        averageEntryPrice: 100, totalQty: 1, closedQty: 0, realizedGross: 0, partialExits: [], fees: 0,
        takeProfitPrice: 103, stopLossPrice: 98, tpOrderId: '', tpOrderPrice: 0, slOrderId: '', slOrderPrice: 0,
        tpClientId: '', slClientId: '', tpRecordedQty: 0, tpRecordedCommission: 0, slRecordedQty: 0, slRecordedCommission: 0, openedAt: new Date(BUCKET),
    };
}

test('DCA-10: an edge that fires during cooldown is queued and opens the deal when cooldown ends if conditions are still true', async () => {
    const broker = makeBroker();
    let evaluated = 0;
    dcaBot.setTriggerEvaluator(async () => ({ matched: true, detail: 'RSI crossed above 30' }));
    const fake = installFakes({ bot: makeBot(), deal: completedDeal(NOW - 60000), broker });
    try {
        // Poll 1: cooldown active (5 min after close), a false→true edge fires → queued, not lost.
        const r1 = await dcaBot.__test.pollBotUnlocked(fake.state.bot, NOW);
        assert.equal(r1.ok, true); assert.equal(r1.cooldown, true);
        assert.equal(broker.calls.market.length, 0, 'no deal opened during cooldown');
        const sig = fake.state.bot.pendingSignal;
        assert.ok(sig, 'pending signal persisted');
        assert.equal(sig.expiresAt, EXPECTED_EXPIRY);
        assert.equal(sig.candleOpenTs, BUCKET);
        assert.match(sig.detail, /RSI crossed above 30/);
        assert.ok(fake.state.logs.some((l) => /Entry signal queued during cooldown/.test(l.message)));

        // Poll 2: cooldown over (still same candle, cached current=true) → queued signal opens the deal.
        const later = NOW + 4 * 60000 + 1000; // past closedAt + 5 min, still inside the same 15m bucket
        assert.ok(later < BUCKET + BUCKET_MS);
        const r2 = await dcaBot.__test.pollBotUnlocked(fake.state.bot, later);
        assert.equal(r2.ok, true); assert.equal(r2.fromPending, true);
        assert.equal(broker.calls.market.length, 1, 'exactly one deal opened from the queued signal');
        assert.equal(fake.state.deal.status, 'active');
        assert.equal(fake.state.bot.pendingSignal, null, 'signal consumed after deal opened');
        assert.ok(fake.state.bot.triggerState.lastResult === true, 'trigger state still tracks the condition');
        evaluated += 1; void evaluated;
    } finally { fake.restore(); }
});

test('DCA-10: an edge that fires while a deal is active is queued and consumed after that deal closes (no new edge needed)', async () => {
    const broker = makeBroker();
    dcaBot.setTriggerEvaluator(async () => ({ matched: true, detail: 'EMA cross up' }));
    const fake = installFakes({ bot: makeBot({ cooldownAfterCloseMinutes: 1 }), deal: activeDeal(), broker });
    try {
        const r1 = await dcaBot.__test.pollBotUnlocked(fake.state.bot, NOW);
        assert.equal(r1.ok, true);
        assert.ok(fake.state.bot.pendingSignal, 'signal queued while deal active');
        assert.equal(fake.state.bot.pendingSignal.expiresAt, EXPECTED_EXPIRY);
        assert.equal(fake.state.bot.pendingSignal.candleOpenTs, NOW - (NOW % BUCKET_MS));
        assert.equal(fake.state.deal.status, 'active');
        assert.ok(fake.state.logs.some((l) => /queued while a deal is active/.test(l.message)));

        // Deal finishes and cooldown elapses before the pending signal's expiry; conditions still true (cached current).
        const bucketStart = NOW - (NOW % BUCKET_MS);
        fake.state.deal = completedDeal(NOW - 2 * 60000); // closed 2 min ago, cooldown 1 min → free now
        const later = bucketStart + 180000; // 3 min into the bucket, still valid & same candle
        assert.ok(later < EXPECTED_EXPIRY && Math.floor(later / BUCKET_MS) === Math.floor(NOW / BUCKET_MS));
        const r2 = await dcaBot.__test.pollBotUnlocked(fake.state.bot, later);
        assert.equal(r2.ok, true); assert.equal(r2.fromPending, true);
        assert.equal(broker.calls.market.length, 1);
        assert.equal(fake.state.bot.pendingSignal, null);
    } finally { fake.restore(); }
});

test('DCA-10: a failed open keeps the pending signal and the next poll retries it without requiring a new edge', async () => {
    const broker = makeBroker();
    dcaBot.setTriggerEvaluator(async () => ({ matched: true, detail: 'MACD cross' }));
    const fake = installFakes({ bot: makeBot(), deal: null, broker });
    try {
        // Poll 1: fresh edge; the open attempt fails before any deal record exists (venue outage).
        broker.failGetFiltersOnce = true;
        const r1 = await dcaBot.__test.pollBotUnlocked(fake.state.bot, NOW);
        assert.equal(r1.ok, false);
        assert.ok(fake.state.bot.pendingSignal, 'signal kept after failed open');
        assert.equal(fake.state.bot.pendingSignal.expiresAt, EXPECTED_EXPIRY);
        assert.equal(fake.state.deal, null, 'no deal was created by the failed attempt');
        assert.equal(broker.calls.market.length, 0);

        // Poll 2: same candle → evaluateEntryTrigger returns cached true with transition=false;
        // the persisted pending signal still opens the deal.
        const r2 = await dcaBot.__test.pollBotUnlocked(fake.state.bot, NOW + 6000);
        assert.equal(r2.ok, true); assert.equal(r2.fromPending, true);
        assert.equal(broker.calls.market.length, 1);
        assert.equal(fake.state.deal.status, 'active');
        assert.equal(fake.state.bot.pendingSignal, null);
        assert.ok(fake.state.logs.some((l) => /queued entry trigger/.test(l.message)), 'logged as opened from the queued signal');
    } finally { fake.restore(); }
});

test('DCA-10: an expired pending signal never fires late; a queued signal whose condition turned false is discarded', async () => {
    const broker = makeBroker();
    let match = true;
    dcaBot.setTriggerEvaluator(async () => ({ matched: match, detail: match ? 'condition true' : 'condition false' }));
    // Case A: cooldown runs past the signal expiry.
    let fake = installFakes({ bot: makeBot({ cooldownAfterCloseMinutes: 30 }), deal: completedDeal(NOW - 60000), broker });
    try {
        const r1 = await dcaBot.__test.pollBotUnlocked(fake.state.bot, NOW);
        assert.equal(r1.cooldown, true); assert.ok(fake.state.bot.pendingSignal);
        const afterExpiry = BUCKET + 2 * BUCKET_MS + 5000; // > expiry and past the 30m cooldown
        const r2 = await dcaBot.__test.pollBotUnlocked(fake.state.bot, afterExpiry);
        assert.equal(broker.calls.market.length, 0, 'expired signal did not open a late deal');
        assert.equal(fake.state.bot.pendingSignal, null, 'expired pending signal cleared');
        assert.equal(r2.ok, true);
        assert.ok(fake.state.logs.some((l) => /expired/.test(l.message)));
    } finally { fake.restore(); }

    // Case B: cooldown ends within validity, but conditions are no longer true on the new candle.
    broker.calls.market.length = 0; broker.calls.limit.length = 0; broker.calls.stop.length = 0;
    match = true;
    dcaBot.setTriggerEvaluator(async () => ({ matched: match, detail: match ? 'condition true' : 'condition false' }));
    fake = installFakes({ bot: makeBot({ cooldownAfterCloseMinutes: 5 }), deal: completedDeal(NOW - 60000), broker });
    try {
        const r1 = await dcaBot.__test.pollBotUnlocked(fake.state.bot, NOW);
        assert.equal(r1.cooldown, true); assert.ok(fake.state.bot.pendingSignal);
        match = false;
        const nextCandle = BUCKET + BUCKET_MS + 1000; // still before expiry (bucket+16m), new bucket evaluates false
        assert.ok(nextCandle < EXPECTED_EXPIRY);
        const r2 = await dcaBot.__test.pollBotUnlocked(fake.state.bot, nextCandle);
        assert.equal(r2.ok, true); assert.equal(broker.calls.market.length, 0, 'stale signal discarded when conditions no longer true');
        assert.equal(fake.state.bot.pendingSignal, null);
        assert.ok(fake.state.logs.some((l) => /no longer true/.test(l.message)));
    } finally { fake.restore(); }
});
