'use strict';

// DCA partial-fill / same-interval-fill regression tests [DCA-01, DCA-02, DCA-16, DCA-17].
// Uses in-memory fakes for the mongoose models and a fake broker; no network, no DB, no real orders.

const test = require('node:test');
const assert = require('node:assert/strict');
const { DcaBot, DcaDeal, BotLog } = require('../models');
const dcaBot = require('../dcaBot');

function clone(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }

function installFakes({ bot, deal, broker }) {
    const orig = {
        dealFindOne: DcaDeal.findOne, dealUpdateOne: DcaDeal.updateOne, dealFindById: DcaDeal.findById, dealCreate: DcaDeal.create,
        botUpdateOne: DcaBot.updateOne, botFindById: DcaBot.findById, botFindOne: DcaBot.findOne,
        logCreate: BotLog.create,
    };
    const state = { bot: clone(bot), deal: clone(deal), logs: [], broker };
    const matches = (o, f) => Object.entries(f).every(([k, v]) => String(o[k]) === String(v));
    const query = (value) => ({ sort: () => Promise.resolve(value), lean: async () => value, then: (res, rej) => Promise.resolve(value).then(res, rej) });
    DcaDeal.findOne = (f) => query(state.deal && matches(state.deal, f) ? state.deal : null);
    DcaDeal.findById = (id) => query(state.deal && String(state.deal._id) === String(id) ? state.deal : null);
    DcaDeal.updateOne = async (f, u) => { if (state.deal && matches(state.deal, f)) { Object.assign(state.deal, clone(u.$set || u)); return { modifiedCount: 1 }; } return { modifiedCount: 0 }; };
    DcaDeal.create = async (doc) => { state.deal = clone(doc); state.deal._id = 'd1'; return state.deal; };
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

function makeDeal(overrides = {}) {
    return {
        _id: 'd1', dcaBotId: 'b1', userId: 'u1', symbol: 'BTCUSDT', direction: 'long', status: 'active',
        baseOrderId: 'base1', baseOrderPrice: 100, baseOrderQty: 1, baseFilledAt: new Date(1000),
        safetyOrders: [], safetyOrdersFilled: 0, pendingSafety: null, safetySkippedLevel: 0,
        averageEntryPrice: 100, totalQty: 1, closedQty: 0, realizedGross: 0, partialExits: [], fees: 0,
        takeProfitPrice: 103, stopLossPrice: 98, tpOrderId: '', tpOrderPrice: 0, slOrderId: '', slOrderPrice: 0,
        tpRecordedQty: 0, tpRecordedCommission: 0, slRecordedQty: 0, slRecordedCommission: 0,
        openedAt: new Date(1000), ...overrides,
    };
}

function makeBroker(orders, { price = 100 } = {}) {
    let seq = 100;
    const calls = [];
    const api = {
        calls,
        orders,
        async getFilters() { return { stepSize: 0.001, tickSize: 0.01, minQty: 0.001, minNotional: 0 }; },
        async getPrice() { return price; },
        async setLeverage() { return { ok: true }; },
        async getOrder(_symbol, id) {
            const o = orders.find((x) => String(x.orderId) === String(id));
            if (!o) throw new Error(`Order not found ${id}`);
            return clone(o);
        },
        async cancelOrder(_symbol, id) {
            calls.push({ m: 'cancel', id: String(id) });
            const o = orders.find((x) => String(x.orderId) === String(id));
            if (o && !['FILLED', 'CANCELED'].includes(o.status)) o.status = 'CANCELED';
            return { ok: true, orderId: String(id) };
        },
        async placeLimit(p) {
            const o = { orderId: `L${++seq}`, type: 'LIMIT', status: 'NEW', executedQty: 0, commission: 0, avgPrice: 0, updateTime: Date.now(), ...p };
            orders.push(o); calls.push({ m: 'placeLimit', side: p.side, price: p.price, qty: p.quantity, reduceOnly: !!p.reduceOnly, id: o.orderId });
            return clone(o);
        },
        async placeStopMarket(p) {
            const o = { orderId: `S${++seq}`, type: 'STOP_MARKET', status: 'NEW', executedQty: 0, commission: 0, avgPrice: 0, updateTime: Date.now(), ...p };
            orders.push(o); calls.push({ m: 'placeStop', side: p.side, stopPrice: p.stopPrice, qty: p.quantity, id: o.orderId });
            return clone(o);
        },
        async placeMarket(p) {
            const o = { orderId: `M${++seq}`, type: 'MARKET', status: 'FILLED', executedQty: p.quantity, avgPrice: price, price, commission: 0, ...p };
            orders.push(o); calls.push({ m: 'placeMarket', side: p.side, qty: p.quantity, reduceOnly: !!p.reduceOnly, id: o.orderId });
            return clone(o);
        },
    };
    return api;
}

test('DCA-01: partial TP fill keeps the deal active, protects the 60% remainder, and final TP completes with full-ledger PnL', async () => {
    const orders = [{ orderId: 'tp1', symbol: 'BTCUSDT', side: 'sell', type: 'LIMIT', price: 103, origQty: 1, executedQty: 0.4, avgPrice: 103, status: 'CANCELED', commission: 0.05, updateTime: 5000 }];
    const broker = makeBroker(orders);
    const bot = makeBot();
    const deal = makeDeal({ tpOrderId: 'tp1', tpOrderPrice: 103, fees: 0.1 });
    const fake = installFakes({ bot, deal, broker });
    try {
        const res1 = await dcaBot.__test.pollBotUnlocked(fake.state.bot, 10000);
        assert.equal(res1.ok, true);
        assert.equal(fake.state.deal.status, 'active', 'partial TP must not complete the deal');
        assert.ok(Math.abs(fake.state.deal.closedQty - 0.4) < 1e-9);
        assert.ok(Math.abs(fake.state.deal.totalQty - 1) < 1e-9);
        assert.equal(fake.state.deal.partialExits.length, 1);
        assert.equal(broker.calls.filter((c) => c.m === 'placeMarket').length, 0, 'no new base/deal order');
        const tpNew = broker.calls.filter((c) => c.m === 'placeLimit' && c.reduceOnly);
        const slNew = broker.calls.filter((c) => c.m === 'placeStop');
        assert.equal(tpNew.length, 1); assert.ok(Math.abs(tpNew[0].qty - 0.6) < 1e-9, 'new TP sized to 60% remainder');
        assert.equal(slNew.length, 1); assert.ok(Math.abs(slNew[0].qty - 0.6) < 1e-9, 'new SL sized to 60% remainder');
        assert.equal(fake.state.deal.tpOrderId, tpNew[0].id);
        assert.equal(fake.state.deal.slOrderId, slNew[0].id);

        // Final TP for the remainder fills.
        const tp2 = orders.find((o) => o.orderId === fake.state.deal.tpOrderId);
        tp2.status = 'FILLED'; tp2.executedQty = 0.6; tp2.avgPrice = 103; tp2.commission = 0.04; tp2.updateTime = 20000;
        const res2 = await dcaBot.__test.pollBotUnlocked(fake.state.bot, 21000);
        assert.equal(res2.closed, 'TP');
        assert.equal(fake.state.deal.status, 'completed');
        assert.ok(Math.abs(fake.state.deal.closedQty - 1) < 1e-9);
        // gross = (103-100)*1.0 = 3.0; fees = 0.1 entry + 0.05 + 0.04 = 0.19 → 2.81
        assert.ok(Math.abs(fake.state.deal.realizedPnl - 2.81) < 1e-8, `pnl ${fake.state.deal.realizedPnl}`);
        assert.equal(fake.state.bot.closedDeals, 1);
        assert.ok(Math.abs(fake.state.bot.realizedPnl - 2.81) < 1e-8);
        assert.equal(fake.state.deal.tpOrderId, ''); assert.equal(fake.state.deal.slOrderId, '');
    } finally { fake.restore(); }
});

test('DCA-01: partial SL fill keeps the deal active and re-protects the remainder', async () => {
    const orders = [{ orderId: 'sl1', symbol: 'BTCUSDT', side: 'sell', type: 'STOP_MARKET', stopPrice: 98, origQty: 1, executedQty: 0.3, avgPrice: 97.9, status: 'FILLED', commission: 0.03, updateTime: 5000 }];
    const broker = makeBroker(orders);
    const fake = installFakes({ bot: makeBot(), deal: makeDeal({ slOrderId: 'sl1', slOrderPrice: 98 }), broker });
    try {
        await dcaBot.__test.pollBotUnlocked(fake.state.bot, 10000);
        assert.equal(fake.state.deal.status, 'active');
        assert.ok(Math.abs(fake.state.deal.closedQty - 0.3) < 1e-9);
        const tpNew = broker.calls.filter((c) => c.m === 'placeLimit' && c.reduceOnly);
        const slNew = broker.calls.filter((c) => c.m === 'placeStop');
        assert.ok(Math.abs(tpNew.at(-1).qty - 0.7) < 1e-9);
        assert.ok(Math.abs(slNew.at(-1).qty - 0.7) < 1e-9);
        // Remainder later hits SL completely → negative PnL, cooldown recorded once.
        const sl2 = orders.find((o) => o.orderId === fake.state.deal.slOrderId);
        sl2.status = 'FILLED'; sl2.executedQty = 0.7; sl2.avgPrice = 98; sl2.commission = 0.02; sl2.updateTime = 20000;
        await dcaBot.__test.pollBotUnlocked(fake.state.bot, 21000);
        assert.equal(fake.state.deal.status, 'completed');
        // gross = (97.9-100)*0.3 + (98-100)*0.7 = -0.63 - 1.4 = -2.03; fees .03+.02=.05 → -2.08
        assert.ok(Math.abs(fake.state.deal.realizedPnl - (-2.08)) < 1e-8, `pnl ${fake.state.deal.realizedPnl}`);
    } finally { fake.restore(); }
});

test('DCA-02: safety + TP filling in the same poll nets correctly (TP first → remainder = safety qty, TP PnL at pre-safety average)', async () => {
    const orders = [
        { orderId: 's1', symbol: 'BTCUSDT', side: 'buy', type: 'LIMIT', price: 95, origQty: 0.5, executedQty: 0.5, avgPrice: 95, status: 'FILLED', commission: 0.05, updateTime: 2000 },
        { orderId: 'tp1', symbol: 'BTCUSDT', side: 'sell', type: 'LIMIT', price: 103, origQty: 1, executedQty: 1, avgPrice: 103, status: 'FILLED', commission: 0.1, updateTime: 1000 },
    ];
    const broker = makeBroker(orders);
    const bot = makeBot({ maxSafetyOrders: 1 });
    const deal = makeDeal({ pendingSafety: { orderId: 's1', price: 95, qty: 0.5, level: 1 }, tpOrderId: 'tp1', tpOrderPrice: 103 });
    const fake = installFakes({ bot, deal, broker });
    try {
        await dcaBot.__test.pollBotUnlocked(fake.state.bot, 10000);
        const d = fake.state.deal;
        assert.equal(d.status, 'active');
        assert.ok(Math.abs(d.totalQty - 1.5) < 1e-9, `totalQty ${d.totalQty}`);
        assert.ok(Math.abs(d.closedQty - 1.0) < 1e-9, `closedQty ${d.closedQty}`);
        assert.ok(Math.abs(d.totalQty - d.closedQty - 0.5) < 1e-9, 'remainder must equal the safety quantity');
        // TP at 103 against pre-safety avg 100 → gross 3.0 on the 1.0 closed.
        assert.ok(Math.abs(d.realizedGross - 3.0) < 1e-9, `realizedGross ${d.realizedGross}`);
        // Safety fill adds 0.5 @ 95 → blended average cost of the 1.5 total = (100+47.5)/1.5 = 98.3333
        assert.ok(Math.abs(d.averageEntryPrice - (100 + 47.5) / 1.5) < 1e-9, `avg ${d.averageEntryPrice}`);
        // Exactly one new TP/SL pair, sized to 0.5 (never the old 1.5 total or 1.0).
        const tpNew = broker.calls.filter((c) => c.m === 'placeLimit' && c.reduceOnly);
        const slNew = broker.calls.filter((c) => c.m === 'placeStop');
        assert.equal(tpNew.length, 1); assert.ok(Math.abs(tpNew[0].qty - 0.5) < 1e-9);
        // DCA-15 net TP: avg 98.3333, fees 0.15/1.5 = 0.1 per qty, demo exit
        // fee 0.1% → (98.3333*1.03 + 0.1) / 0.999 = 101.4848 → tick-up 101.49.
        assert.ok(Math.abs(tpNew[0].price - 101.49) < 1e-9, `TP price ${tpNew[0].price}`);
        assert.equal(slNew.length, 1); assert.ok(Math.abs(slNew[0].qty - 0.5) < 1e-9);
        assert.equal(broker.calls.filter((c) => c.m === 'placeMarket').length, 0);
        assert.equal(d.safetyOrders.length, 1);
        assert.equal(d.safetyOrdersFilled, 1);
        assert.equal(d.pendingSafety, null);
        assert.ok(Math.abs(d.fees - 0.15) < 1e-9, `fees ${d.fees}`);
    } finally { fake.restore(); }
});

test('DCA-02: safety + SL filling in the same poll nets correctly', async () => {
    const orders = [
        { orderId: 's1', symbol: 'BTCUSDT', side: 'buy', type: 'LIMIT', price: 95, origQty: 0.5, executedQty: 0.5, avgPrice: 95, status: 'FILLED', commission: 0.05, updateTime: 2000 },
        { orderId: 'sl1', symbol: 'BTCUSDT', side: 'sell', type: 'STOP_MARKET', stopPrice: 98, origQty: 1, executedQty: 1, avgPrice: 98, status: 'FILLED', commission: 0.1, updateTime: 1000 },
    ];
    const broker = makeBroker(orders);
    const fake = installFakes({ bot: makeBot(), deal: makeDeal({ pendingSafety: { orderId: 's1', price: 95, qty: 0.5, level: 1 }, slOrderId: 'sl1', slOrderPrice: 98 }), broker });
    try {
        await dcaBot.__test.pollBotUnlocked(fake.state.bot, 10000);
        const d = fake.state.deal;
        assert.equal(d.status, 'active');
        assert.ok(Math.abs(d.totalQty - 1.5) < 1e-9);
        assert.ok(Math.abs(d.closedQty - 1.0) < 1e-9);
        assert.ok(Math.abs(d.averageEntryPrice - (100 + 47.5) / 1.5) < 1e-9, `avg ${d.averageEntryPrice}`);
        // SL at 98 closing 1.0 against pre-safety avg 100 → -2.0 realized.
        assert.ok(Math.abs(d.realizedGross - (-2.0)) < 1e-9, `gross ${d.realizedGross}`);
        const tpNew = broker.calls.filter((c) => c.m === 'placeLimit' && c.reduceOnly);
        assert.equal(tpNew.length, 1); assert.ok(Math.abs(tpNew[0].qty - 0.5) < 1e-9);
        assert.equal(broker.calls.filter((c) => c.m === 'placeStop').length, 1);
    } finally { fake.restore(); }
});

test('DCA-16: partial safety fill updates average/TP/SL immediately, then the terminal remainder is recorded once with full fees', async () => {
    const orders = [{ orderId: 's1', symbol: 'BTCUSDT', side: 'buy', type: 'LIMIT', price: 95, origQty: 0.5, executedQty: 0.15, avgPrice: 95, status: 'PARTIALLY_FILLED', commission: 0.01, updateTime: 5000 }];
    const broker = makeBroker(orders);
    const fake = installFakes({ bot: makeBot({ maxSafetyOrders: 1 }), deal: makeDeal({ pendingSafety: { orderId: 's1', price: 95, qty: 0.5, level: 1 } }), broker });
    try {
        await dcaBot.__test.pollBotUnlocked(fake.state.bot, 10000);
        let d = fake.state.deal;
        assert.equal(d.status, 'active');
        // 1.15 BTC: (100 + 0.15*95)/1.15 = 99.347826...
        assert.ok(Math.abs(d.totalQty - 1.15) < 1e-9);
        assert.ok(Math.abs(d.averageEntryPrice - (100 + 0.15 * 95) / 1.15) < 1e-9);
        assert.equal(d.safetyOrdersFilled, 0, 'level not complete yet');
        assert.ok(d.pendingSafety && Math.abs(d.pendingSafety.recordedQty - 0.15) < 1e-9, 'pending safety keeps its recorded partial qty');
        let tpNew = broker.calls.filter((c) => c.m === 'placeLimit' && c.reduceOnly);
        assert.equal(tpNew.length, 1); assert.ok(Math.abs(tpNew[0].qty - 1.15) < 1e-9, 'TP immediately sized to filled total');
        assert.equal(broker.calls.filter((c) => c.m === 'placeStop').length, 1);
        assert.equal(broker.calls.filter((c) => !['placeLimit', 'placeStop'].includes(c.m)).length, 0, 'no duplicate safety/other order');

        // Terminal at 0.3 total (incremental 0.15), total commission 0.02.
        const s = orders.find((o) => o.orderId === 's1');
        s.status = 'FILLED'; s.executedQty = 0.3; s.commission = 0.02; s.updateTime = 15000;
        await dcaBot.__test.pollBotUnlocked(fake.state.bot, 16000);
        d = fake.state.deal;
        assert.ok(Math.abs(d.totalQty - 1.3) < 1e-9, `total ${d.totalQty}`);
        assert.ok(Math.abs(d.averageEntryPrice - (100 + 0.3 * 95) / 1.3) < 1e-9, `avg ${d.averageEntryPrice}`);
        assert.equal(d.safetyOrders.length, 2, 'two incremental fills recorded (0.15 + 0.15)');
        assert.ok(Math.abs(d.safetyOrders.reduce((sum, x) => sum + x.qty, 0) - 0.3) < 1e-9);
        assert.ok(Math.abs(d.fees - 0.02) < 1e-9, `fees must be 0.01 + 0.01, got ${d.fees}`);
        assert.equal(d.safetyOrdersFilled, 1);
        assert.equal(d.pendingSafety, null);
        tpNew = broker.calls.filter((c) => c.m === 'placeLimit' && c.reduceOnly);
        assert.ok(Math.abs(tpNew.at(-1).qty - 1.3) < 1e-9, 'TP resized to 1.3');
        assert.ok(Math.abs(broker.calls.filter((c) => c.m === 'placeStop').at(-1).qty - 1.3) < 1e-9, 'SL resized to 1.3');
        assert.equal(broker.calls.filter((c) => c.m === 'placeLimit' && !c.reduceOnly).length, 0, 'no duplicate safety limit placed');
    } finally { fake.restore(); }
});

test('DCA-01/DCA-17: manual close partial fill keeps protection until the exchange fills, then re-protects the remainder', async () => {
    const orders = [];
    const broker = makeBroker(orders);
    let closeExecuted = 0.4;
    broker.getPosition = async () => ({ size: 1, side: 'long', entryPrice: 100 });
    broker.placeMarket = async (p) => {
        const o = { orderId: 'M1', type: 'MARKET', status: 'FILLED', executedQty: closeExecuted, avgPrice: 100, price: 100, commission: 0.04, ...p };
        orders.push(o); broker.calls.push({ m: 'placeMarket', side: p.side, qty: p.quantity, reduceOnly: !!p.reduceOnly, id: o.orderId });
        return clone(o);
    };
    const fake = installFakes({ bot: makeBot(), deal: makeDeal({ tpOrderId: '', slOrderId: '' }), broker });
    try {
        const res1 = await dcaBot.closeDealNow('u1', 'b1');
        assert.equal(res1.ok, true);
        assert.equal(res1.partial, true);
        const d = fake.state.deal;
        assert.equal(d.status, 'active');
        assert.ok(Math.abs(d.closedQty - 0.4) < 1e-9);
        // Market close is placed BEFORE any cancel/re-place of protection.
        const firstMarket = broker.calls.findIndex((c) => c.m === 'placeMarket');
        const firstCancel = broker.calls.findIndex((c) => c.m === 'cancel');
        assert.ok(firstMarket >= 0 && (firstCancel === -1 || firstMarket < firstCancel), 'close first');
        assert.ok(Math.abs(d.closedQty - 0.4) < 1e-9);
        // Remainder re-protected for 0.6.
        const tpNew = broker.calls.filter((c) => c.m === 'placeLimit' && c.reduceOnly);
        const slNew = broker.calls.filter((c) => c.m === 'placeStop');
        assert.equal(tpNew.length, 1); assert.ok(Math.abs(tpNew[0].qty - 0.6) < 1e-9);
        assert.equal(slNew.length, 1); assert.ok(Math.abs(slNew[0].qty - 0.6) < 1e-9);

        // Second manual close fills the rest → completed, PnL from the whole ledger (fees .04+.04).
        closeExecuted = 0.6;
        const res2 = await dcaBot.closeDealNow('u1', 'b1');
        assert.equal(res2.ok, true);
        assert.equal(fake.state.deal.status, 'completed');
        assert.equal(fake.state.deal.closeReason, 'manual');
        assert.ok(Math.abs(fake.state.deal.realizedPnl - (-0.08)) < 1e-8, `pnl ${fake.state.deal.realizedPnl}`);
    } finally { fake.restore(); }
});

test('DCA-17: a rejected manual close leaves the deal active and its TP/SL untouched', async () => {
    const orders = [{ orderId: 'tp1', symbol: 'BTCUSDT', status: 'NEW', type: 'LIMIT', price: 103, origQty: 1, executedQty: 0, updateTime: 1 }];
    const broker = makeBroker(orders, { price: 100 });
    broker.getPosition = async () => ({ size: 1, side: 'long', entryPrice: 100 });
    broker.placeMarket = async () => { broker.calls.push({ m: 'placeMarket' }); throw new Error('Exchange rejected reduce-only close'); };
    const fake = installFakes({ bot: makeBot(), deal: makeDeal({ tpOrderId: 'tp1', tpOrderPrice: 103 }), broker });
    try {
        await assert.rejects(() => dcaBot.closeDealNow('u1', 'b1'), /Could not close the deal at market/);
        assert.equal(fake.state.deal.status, 'active');
        assert.equal(fake.state.deal.tpOrderId, 'tp1', 'TP order must remain attached');
        assert.equal(broker.calls.filter((c) => c.m === 'cancel').length, 0, 'no protection cancelled before the close succeeded');
    } finally { fake.restore(); }
});
