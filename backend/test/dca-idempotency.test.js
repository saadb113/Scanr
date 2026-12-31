'use strict';

// DCA order idempotency regression tests [DCA-06, BOT-02].
// Fake models + fake broker; no network, no database, no live orders.

const test = require('node:test');
const assert = require('node:assert/strict');
const { DcaBot, DcaDeal, BotLog } = require('../models');
const dcaBot = require('../dcaBot');
const { dcaClientId } = require('../utils/clientOrderId');

function clone(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }

function installFakes({ bot, deal, broker }) {
    const orig = {
        dealFindOne: DcaDeal.findOne, dealUpdateOne: DcaDeal.updateOne, dealFindById: DcaDeal.findById, dealCreate: DcaDeal.create,
        botUpdateOne: DcaBot.updateOne, botFindById: DcaBot.findById, botFindOne: DcaBot.findOne, logCreate: BotLog.create,
    };
    const state = { bot: clone(bot), deal: deal ? clone(deal) : null, logs: [], broker };
    const matches = (o, f) => !!o && Object.entries(f).every(([k, v]) => String(o[k]) === String(v));
    const query = (value) => { const p = Promise.resolve(value); const q = { sort: () => q, lean: async () => value, then: (res, rej) => p.then(res, rej), catch: (rej) => p.catch(rej) }; return q; };
    DcaDeal.findOne = (f) => query(matches(state.deal, f) ? state.deal : null);
    DcaDeal.findById = (id) => query(state.deal && String(state.deal._id) === String(id) ? state.deal : null);
    DcaDeal.updateOne = async (f, u) => { if (matches(state.deal, f)) { Object.assign(state.deal, clone(u.$set || u)); return { modifiedCount: 1 }; } return { modifiedCount: 0 }; };
    DcaDeal.create = async (doc) => { state.deal = clone(doc); if (!state.deal._id) state.deal._id = 'd1'; return state.deal; };
    DcaBot.updateOne = async (f, u) => { Object.assign(state.bot, clone(u.$set || u)); return { modifiedCount: 1 }; };
    DcaBot.findOne = () => query(state.bot);
    DcaBot.findById = () => query(state.bot);
    BotLog.create = async (doc) => { state.logs.push(doc); return doc; };
    dcaBot.setBrokerFactory(() => broker);
    return {
        state,
        restore() {
            Object.assign(DcaDeal, { findOne: orig.dealFindOne, updateOne: orig.dealUpdateOne, findById: orig.dealFindById, create: orig.dealCreate });
            Object.assign(DcaBot, { updateOne: orig.botUpdateOne, findById: orig.botFindById, findOne: orig.botFindOne });
            BotLog.create = orig.logCreate;
            dcaBot.setBrokerFactory(null);
        },
    };
}

function makeBot(overrides = {}) {
    return {
        _id: 'b1', userId: 'u1', name: 'Test DCA', symbol: 'BTCUSDT', venue: 'binance', exchangeAccount: 'demo:paper',
        direction: 'long', status: 'running', baseOrderSize: 100, safetyOrderSize: 50, safetyOrderSizeScale: 1.5,
        maxSafetyOrders: 1, priceDeviationPct: 5, priceDeviationScale: 1, takeProfitPct: 3, stopLossPct: 2,
        cooldownAfterCloseMinutes: 15, leverage: 1, entryTrigger: 'immediate', closedDeals: 0, realizedPnl: 0, feesPaid: 0, ...overrides,
    };
}

function makeBroker({ price = 100 } = {}) {
    const byCid = new Map();
    const all = [];
    const calls = [];
    let seq = 1000;
    const api = {
        calls, orders: all, byCid,
        timeoutNext: { market: false, limit: false, stop: false },
        lagLookups: 0,
        async getFilters() { return { stepSize: 0.001, tickSize: 0.01, minQty: 0.001, minNotional: 0 }; },
        async getPrice() { return price; },
        async setLeverage() { return { ok: true }; },
        async getOrderByClientId(_symbol, cid) {
            if (api.lagLookups > 0) { api.lagLookups -= 1; return null; }
            return clone(byCid.get(String(cid)) || null);
        },
        async getOrder(_symbol, id) {
            const o = all.find((x) => String(x.orderId) === String(id));
            if (!o) throw new Error(`Order not found ${id}`);
            return clone(o);
        },
        async cancelOrder(_symbol, id) {
            calls.push({ m: 'cancel', id: String(id) });
            const o = all.find((x) => String(x.orderId) === String(id));
            if (o && o.status === 'NEW') o.status = 'CANCELED';
            return { ok: true, orderId: String(id) };
        },
        async placeMarket(p) {
            calls.push({ m: 'placeMarket', cid: p.clientOrderId || '' });
            if (p.clientOrderId && byCid.has(p.clientOrderId)) return clone(byCid.get(p.clientOrderId));
            const o = { orderId: `M${++seq}`, type: 'MARKET', status: 'FILLED', executedQty: p.quantity, avgPrice: price, price, commission: 0, originalQty: p.quantity, ...p };
            all.push(o); if (p.clientOrderId) byCid.set(p.clientOrderId, o);
            if (api.timeoutNext.market) { api.timeoutNext.market = false; throw new Error('timeout waiting for exchange response'); }
            return clone(o);
        },
        async placeLimit(p) {
            calls.push({ m: 'placeLimit', cid: p.clientOrderId || '', reduceOnly: !!p.reduceOnly });
            if (p.clientOrderId && byCid.has(p.clientOrderId)) return clone(byCid.get(p.clientOrderId));
            const o = { orderId: `L${++seq}`, type: 'LIMIT', status: 'NEW', executedQty: 0, avgPrice: 0, commission: 0, updateTime: 5000, ...p, origQty: p.quantity };
            all.push(o); if (p.clientOrderId) byCid.set(p.clientOrderId, o);
            if (api.timeoutNext.limit) { api.timeoutNext.limit = false; throw new Error('timeout waiting for exchange response'); }
            return clone(o);
        },
        async placeStopMarket(p) {
            calls.push({ m: 'placeStop', cid: p.clientOrderId || '' });
            if (p.clientOrderId && byCid.has(p.clientOrderId)) return clone(byCid.get(p.clientOrderId));
            const o = { orderId: `S${++seq}`, type: 'STOP_MARKET', status: 'NEW', executedQty: 0, avgPrice: 0, commission: 0, updateTime: 5000, ...p, origQty: p.quantity };
            all.push(o); if (p.clientOrderId) byCid.set(p.clientOrderId, o);
            if (api.timeoutNext.stop) { api.timeoutNext.stop = false; throw new Error('timeout waiting for exchange response'); }
            return clone(o);
        },
    };
    return api;
}

test('DCA-06/BOT-02: a base order that fills while the response times out is recovered from the opening deal — exactly one base, deal active and protected', async () => {
    const broker = makeBroker();
    // Exchange accepts + fills the base, the reply times out, and the immediate
    // client-ID lookup lags (returns nothing) → openDeal must leave an `opening` deal.
    broker.timeoutNext.market = true; broker.lagLookups = 1;
    const fake = installFakes({ bot: makeBot(), deal: null, broker });
    try {
        const res1 = await dcaBot.__test.pollBotUnlocked(fake.state.bot, 10000);
        assert.equal(res1.ok, false, 'first poll cannot confirm yet');
        const opening = fake.state.deal;
        assert.equal(opening.status, 'opening');
        assert.equal(opening.baseClientId, dcaClientId(opening._id, 'base'));
        assert.equal(broker.calls.filter((c) => c.m === 'placeMarket').length, 1);

        // Next poll reconciles by client ID → adopts the fill, activates the deal and arms protection.
        const res2 = await dcaBot.__test.pollBotUnlocked(fake.state.bot, 15000);
        assert.equal(res2.ok, true);
        assert.equal(fake.state.deal.status, 'active', 'opening deal must become active from the adopted fill');
        assert.equal(res2.opening, undefined);
        assert.equal(fake.state.deal.baseOrderId, 'M1001');
        assert.ok(Math.abs(fake.state.deal.totalQty - 1) < 1e-9);
        assert.equal(broker.calls.filter((c) => c.m === 'placeMarket').length, 1, 'no second base order was ever placed');
        assert.equal(broker.orders.filter((o) => o.type === 'MARKET').length, 1);
        // Protection is in place with deterministic IDs.
        const tp = broker.orders.find((o) => o.type === 'LIMIT' && o.reduceOnly);
        const sl = broker.orders.find((o) => o.type === 'STOP_MARKET');
        const safety = broker.orders.find((o) => o.type === 'LIMIT' && !o.reduceOnly);
        assert.ok(tp && sl && safety, 'TP, SL and safety must be placed after activation');
        assert.equal(tp.clientOrderId, dcaClientId(fake.state.deal._id, 'tp', 1));
        assert.equal(sl.clientOrderId, dcaClientId(fake.state.deal._id, 'sl', 1));
        assert.equal(safety.clientOrderId, dcaClientId(fake.state.deal._id, 's1', 1));
        assert.notEqual(fake.state.deal.status, 'opening');
    } finally { fake.restore(); }
});

test('DCA-06: a safety order timeout-then-fill is adopted on the next poll, never duplicated', async () => {
    const broker = makeBroker();
    const deal = {
        _id: 'd1', dcaBotId: 'b1', userId: 'u1', symbol: 'BTCUSDT', direction: 'long', status: 'active',
        baseOrderId: 'base1', baseOrderPrice: 100, baseOrderQty: 1, safetyOrders: [], safetyOrdersFilled: 0, pendingSafety: null, safetySkippedLevel: 0,
        averageEntryPrice: 100, totalQty: 1, closedQty: 0, realizedGross: 0, partialExits: [], fees: 0,
        takeProfitPrice: 103, stopLossPrice: 98, tpOrderId: 'tp0', tpOrderPrice: 103, slOrderId: 'sl0', slOrderPrice: 98,
        tpClientId: '', slClientId: '', tpRecordedQty: 0, tpRecordedCommission: 0, slRecordedQty: 0, slRecordedCommission: 0, openedAt: new Date(1000),
    };
    // Existing TP/SL are already resting as NEW.
    broker.orders.push({ orderId: 'tp0', type: 'LIMIT', status: 'NEW', reduceOnly: true, executedQty: 0, price: 103, origQty: 1, updateTime: 1 });
    broker.orders.push({ orderId: 'sl0', type: 'STOP_MARKET', status: 'NEW', executedQty: 0, stopPrice: 98, origQty: 1, updateTime: 1 });
    broker.timeoutNext.limit = true; broker.lagLookups = 1; // accepted, response lost, lookup lags
    const fake = installFakes({ bot: makeBot({ maxSafetyOrders: 1 }), deal, broker });
    try {
        const res1 = await dcaBot.__test.pollBotUnlocked(fake.state.bot, 10000);
        assert.equal(res1.ok, true);
        assert.ok(fake.state.deal.pendingSafety && fake.state.deal.pendingSafety.clientId, 'placement intent persisted');
        assert.equal(fake.state.deal.pendingSafety.orderId, '', 'no order ID confirmed yet');
        assert.ok(/could not be placed/.test(String(fake.state.bot.lastError || '')), 'error is surfaced');
        const safetyCid = fake.state.deal.pendingSafety.clientId;
        assert.equal(safetyCid, dcaClientId('d1', 's1', 1));
        const safetyOrders = broker.orders.filter((o) => o.type === 'LIMIT' && !o.reduceOnly);
        assert.equal(safetyOrders.length, 1, 'exchange has exactly one safety order');

        // Next poll: recovery finds the order by client ID and adopts it (no second placement).
        const res2 = await dcaBot.__test.pollBotUnlocked(fake.state.bot, 15000);
        assert.equal(res2.ok, true);
        assert.equal(fake.state.deal.pendingSafety.orderId, safetyOrders[0].orderId);
        assert.equal(broker.calls.filter((c) => c.m === 'placeLimit' && c.cid === safetyCid).length, 1, 'no retry was sent once the order was found');
        assert.equal(broker.orders.filter((o) => o.type === 'LIMIT' && !o.reduceOnly).length, 1);
    } finally { fake.restore(); }
});

test('DCA-06: a TP placement timeout reuses the same client ID on self-heal and never creates a second TP', async () => {
    const broker = makeBroker();
    const deal = {
        _id: 'd1', dcaBotId: 'b1', userId: 'u1', symbol: 'BTCUSDT', direction: 'long', status: 'active',
        baseOrderId: 'base1', baseOrderPrice: 100, baseOrderQty: 1, safetyOrders: [], safetyOrdersFilled: 1, pendingSafety: null, safetySkippedLevel: 0,
        averageEntryPrice: 100, totalQty: 1, closedQty: 0, realizedGross: 0, partialExits: [], fees: 0,
        takeProfitPrice: 103, stopLossPrice: 98, tpOrderId: '', tpOrderPrice: 0, slOrderId: 'sl0', slOrderPrice: 98,
        tpClientId: '', slClientId: dcaClientId('d1', 'sl', 1), tpRecordedQty: 0, tpRecordedCommission: 0, slRecordedQty: 0, slRecordedCommission: 0, openedAt: new Date(1000),
    };
    broker.orders.push({ orderId: 'sl0', type: 'STOP_MARKET', status: 'NEW', executedQty: 0, stopPrice: 98, origQty: 1, updateTime: 1 });
    broker.timeoutNext.limit = true; broker.lagLookups = 1;
    const fake = installFakes({ bot: makeBot({ maxSafetyOrders: 1 }), deal, broker });
    try {
        await dcaBot.__test.pollBotUnlocked(fake.state.bot, 10000);
        assert.equal(fake.state.deal.tpOrderId, '');
        assert.equal(fake.state.deal.tpClientId, dcaClientId('d1', 'tp', 1), 'intent client ID persisted');
        assert.equal(broker.orders.filter((o) => o.type === 'LIMIT' && o.reduceOnly).length, 1, 'exchange holds one TP');
        assert.ok(/Take-profit could not be placed/.test(String(fake.state.bot.lastError || '')));

        // Self-heal on the next poll reuses the same deterministic TP client ID; the broker returns the existing TP.
        await dcaBot.__test.pollBotUnlocked(fake.state.bot, 15000);
        const tpOrders = broker.orders.filter((o) => o.type === 'LIMIT' && o.reduceOnly);
        assert.equal(tpOrders.length, 1, 'never a second TP');
        assert.equal(fake.state.deal.tpOrderId, tpOrders[0].orderId, 'existing TP adopted');
        assert.equal(fake.state.deal.tpClientId, dcaClientId('d1', 'tp', 1));
        const tpCalls = broker.calls.filter((c) => c.m === 'placeLimit' && c.reduceOnly);
        assert.equal(tpCalls.length, 2);
        assert.deepEqual(tpCalls.map((c) => c.cid), [dcaClientId('d1', 'tp', 1), dcaClientId('d1', 'tp', 1)], 'same deterministic ID on retry');
    } finally { fake.restore(); }
});
