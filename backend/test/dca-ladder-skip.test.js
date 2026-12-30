'use strict';

// DCA-12: a safety level below the exchange minimum is skipped individually —
// the remaining ladder keeps arming instead of being blocked forever.
const test = require('node:test');
const assert = require('node:assert/strict');
const { DcaBot, DcaDeal, BotLog } = require('../models');
const dcaBot = require('../dcaBot');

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

const makeBot = (over = {}) => ({
    _id: 'b1', userId: 'u1', name: 'Ladder DCA', symbol: 'BTCUSDT', venue: 'binance', exchangeAccount: 'demo:paper',
    direction: 'long', status: 'running', baseOrderSize: 100, safetyOrderSize: 4, safetyOrderSizeScale: 1.5,
    maxSafetyOrders: 2, priceDeviationPct: 5, priceDeviationScale: 1, takeProfitPct: 3, stopLossPct: 2,
    cooldownAfterCloseMinutes: 15, leverage: 1, entryTrigger: 'immediate', closedDeals: 0, realizedPnl: 0, feesPaid: 0, ...over,
});

function makeBroker({ price = 100, minNotional = 5 } = {}) {
    const byCid = new Map(); const all = []; const calls = []; let seq = 1000;
    return {
        calls, orders: all,
        async getFilters() { return { stepSize: 0.001, tickSize: 0.01, minQty: 0.001, minNotional }; },
        async getPrice() { return price; },
        async setLeverage() { return { ok: true }; },
        async getOrderByClientId(_symbol, cid) { return clone(byCid.get(String(cid)) || null); },
        async getOrder(_symbol, id) { const o = all.find((x) => String(x.orderId) === String(id)); if (!o) throw new Error(`Order not found ${id}`); return clone(o); },
        async cancelOrder(_symbol, id) { calls.push({ m: 'cancel', id: String(id) }); const o = all.find((x) => String(x.orderId) === String(id)); if (o && o.status === 'NEW') o.status = 'CANCELED'; return { ok: true, orderId: String(id) }; },
        async placeMarket(p) { calls.push({ m: 'placeMarket', cid: p.clientOrderId || '' }); const o = { orderId: `M${++seq}`, type: 'MARKET', status: 'FILLED', executedQty: p.quantity, avgPrice: price, price, commission: 0, ...p }; all.push(o); if (p.clientOrderId) byCid.set(p.clientOrderId, o); return clone(o); },
        async placeLimit(p) { calls.push({ m: 'placeLimit', cid: p.clientOrderId || '', reduceOnly: !!p.reduceOnly, price: p.price, qty: p.quantity }); const o = { orderId: `L${++seq}`, type: 'LIMIT', status: 'NEW', executedQty: 0, avgPrice: 0, commission: 0, updateTime: 5000, ...p, origQty: p.quantity }; all.push(o); if (p.clientOrderId) byCid.set(p.clientOrderId, o); return clone(o); },
        async placeStopMarket(p) { calls.push({ m: 'placeStop', cid: p.clientOrderId || '' }); const o = { orderId: `S${++seq}`, type: 'STOP_MARKET', status: 'NEW', executedQty: 0, avgPrice: 0, commission: 0, updateTime: 5000, ...p, origQty: p.quantity }; all.push(o); if (p.clientOrderId) byCid.set(p.clientOrderId, o); return clone(o); },
    };
}

test('DCA-12: a safety level below the exchange minimum is skipped and the NEXT level still arms', async () => {
    const broker = makeBroker({ minNotional: 5 });
    const fake = installFakes({ bot: makeBot(), deal: null, broker });
    try {
        // First poll: base order fills; level 1 (size 4 USDT < 5 min) is skipped.
        const res1 = await dcaBot.__test.pollBotUnlocked(fake.state.bot, 10000);
        assert.equal(res1.ok, true);
        const deal = fake.state.deal;
        assert.equal(deal.status, 'active');
        assert.equal(deal.safetySkippedLevel, 1, 'skipped level 1 recorded');
        assert.equal(deal.pendingSafety, null, 'no safety order resting yet after the skip');
        assert.ok(fake.state.logs.some((l) => /Safety order 1 skipped/.test(String(l.message)) && /trying the next safety level/.test(String(l.message))));

        // Second poll: self-heal moves on to level 2 (size 6 USDT ≥ 5) and arms it.
        await dcaBot.__test.pollBotUnlocked(fake.state.bot, 20000);
        const safetyLimits = broker.calls.filter((c) => c.m === 'placeLimit' && !c.reduceOnly);
        assert.equal(safetyLimits.length, 1, 'level 2 safety order placed');
        assert.match(safetyLimits[0].cid, /-s2-/, 'the armed safety order is level 2');
        assert.equal(deal.pendingSafety.level, 2);
        assert.ok(deal.pendingSafety.orderId, 'level 2 order id recorded');

        // Third poll: nothing new is armed (level 2 still resting) and level 1 is not retried.
        const before = broker.calls.filter((c) => c.m === 'placeLimit' && !c.reduceOnly).length;
        await dcaBot.__test.pollBotUnlocked(fake.state.bot, 30000);
        assert.equal(broker.calls.filter((c) => c.m === 'placeLimit' && !c.reduceOnly).length, before, 'no duplicate or re-skip placements');
        assert.equal(fake.state.logs.filter((l) => /Safety order 1 skipped/.test(String(l.message))).length, 1, 'level 1 skip logged once, not every poll');
    } finally {
        fake.restore();
    }
});

test('DCA-12: when every remaining level is below the minimum the ladder stops cleanly (no loop, no resting safety)', async () => {
    const broker = makeBroker({ minNotional: 50 });
    const fake = installFakes({ bot: makeBot({ safetyOrderSize: 4, safetyOrderSizeScale: 1.2, maxSafetyOrders: 3 }), deal: null, broker });
    try {
        await dcaBot.__test.pollBotUnlocked(fake.state.bot, 10000);
        const deal = fake.state.deal;
        assert.equal(deal.status, 'active');
        assert.equal(deal.pendingSafety, null);
        await dcaBot.__test.pollBotUnlocked(fake.state.bot, 20000);
        assert.equal(broker.calls.filter((c) => c.m === 'placeLimit' && !c.reduceOnly).length, 0, 'no safety order can be placed below the minimum');
        assert.equal(deal.safetySkippedLevel, 3, 'all three levels recorded as skipped');
        assert.equal(fake.state.logs.some((l) => /Safety order 3 skipped/.test(String(l.message)) && /trying the next safety level/.test(String(l.message))), false, 'last level does not promise another level');
        assert.ok(fake.state.logs.some((l) => /Safety order 3 skipped/.test(String(l.message))));
    } finally {
        fake.restore();
    }
});
