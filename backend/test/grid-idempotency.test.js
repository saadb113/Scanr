'use strict';

// Grid engine client-order-ID recovery tests [GRID-03].
const test = require('node:test');
const assert = require('node:assert/strict');
const { GridBot, GridLevel, BotLog } = require('../models');
const gridBot = require('../gridBot');
const spotGrid = require('../spotGrid');

function clone(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }

function installGridFakes(levels) {
    const orig = {
        glFind: GridLevel.find, glUpdateOne: GridLevel.updateOne, glDeleteMany: GridLevel.deleteMany, glInsertMany: GridLevel.insertMany,
        gbUpdateOne: GridBot.updateOne, logCreate: BotLog.create,
    };
    const state = { levels: clone(levels) };
    const query = (value) => { const p = Promise.resolve(value); const q = { sort: () => q, lean: async () => value, then: (res, rej) => p.then(res, rej), catch: (rej) => p.catch(rej) }; return q; };
    GridLevel.find = () => query(state.levels);
    GridLevel.updateOne = async (f, u) => { const l = state.levels.find((x) => String(x._id) === String(f._id)); if (l) Object.assign(l, clone(u.$set || u)); return { modifiedCount: l ? 1 : 0 }; };
    GridLevel.deleteMany = async () => { state.levels = []; };
    GridLevel.insertMany = async (docs) => { state.levels = clone(docs).map((d, i) => ({ ...d, _id: `lv${i}` })); return state.levels; };
    GridBot.updateOne = async () => ({ modifiedCount: 1 });
    BotLog.create = async () => ({});
    return { state, restore() { Object.assign(GridLevel, { find: orig.glFind, updateOne: orig.glUpdateOne, deleteMany: orig.glDeleteMany, insertMany: orig.glInsertMany }); GridBot.updateOne = orig.gbUpdateOne; BotLog.create = orig.logCreate; } };
}

function classicBroker() {
    const calls = [];
    return {
        calls,
        async getPrice() { return 100; },
        async getFilters() { return { tickSize: 0.01, stepSize: 0.001 }; },
        async setLeverage() { return { ok: true }; },
        async getOrder(_s, id) { return { orderId: String(id), status: 'NEW', executedQty: 0, origQty: 0.1, updateTime: 1 }; },
        async cancelOrder() { return { ok: true }; },
        async getOrderByClientId(_s, cid) { calls.push({ m: 'lookup', cid }); return null; },
        async placeLimit(p) { calls.push({ m: 'placeLimit', cid: p.clientOrderId, side: p.side, price: p.price, qty: p.quantity }); return { orderId: 'O' + (70 + calls.length), status: 'NEW', origQty: p.quantity, price: p.price }; },
        async placeMarket(p) { calls.push({ m: 'placeMarket', side: p.side, qty: p.quantity }); return { orderId: 'M1', status: 'FILLED', executedQty: p.quantity, avgPrice: 100 }; },
    };
}

function spotBroker() {
    const calls = [];
    return {
        calls,
        async getPrice() { return 100; },
        async getFilters() { return { tickSize: 0.01, stepSize: 0.001, minNotional: 0 }; },
        async getOrder(_s, id) { return { orderId: String(id), status: 'NEW', executedQty: 0, origQty: 0.1, price: 95, updateTime: 1 }; },
        async cancelOrder() { return { ok: true }; },
        async getOrderByClientId(_s, cid) { calls.push({ m: 'lookup', cid }); return null; },
        async placeLimit(p) { calls.push({ m: 'placeLimit', cid: p.clientOrderId, side: p.side, price: p.price, qty: p.quantity }); return { orderId: 'S' + (70 + calls.length), status: 'NEW', origQty: p.quantity, price: p.price }; },
        async placeMarket(p) { calls.push({ m: 'placeMarket', side: p.side, qty: p.quantity }); return { orderId: 'M1', status: 'FILLED', executedQty: p.quantity, avgPrice: 100 }; },
    };
}

function classicBot(overrides = {}) {
    return { _id: 'b1', userId: 'u1', symbol: 'BTCUSDT', direction: 'long', status: 'running', gridCount: 5, investmentAmount: 500, lowerPrice: 90, upperPrice: 110, leverage: 1, gridMode: 'arithmetic', trailingUp: false, trailingDown: false, takeProfitEnabled: false, stopLossEnabled: false, autoCloseEnabled: false, realizedProfit: 0, totalFees: 0, completedCycles: 0, inventoryQty: 0, avgInventoryCost: 0, ...overrides };
}

function spotBot(overrides = {}) {
    return { _id: 'b1', userId: 'u1', symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', direction: 'neutral', status: 'running', spotGrid: true, gridCount: 5, investmentAmount: 500, lowerPrice: 90, upperPrice: 110, gridMode: 'arithmetic', trailingUp: false, trailingDown: false, takeProfitEnabled: false, stopLossEnabled: false, autoCloseEnabled: false, feeRate: 0.001, fundingMode: 'quote', realizedProfit: 0, totalFees: 0, completedCycles: 0, inventoryQty: 0, avgInventoryCost: 0, buysCount: 0, sellsCount: 0, fillsCount: 0, pnlHistory: [], entryFills: [], initialBaseQty: 0, quoteBudget: 0, ...overrides };
}

test('GRID-03: classic grid adopts an unconfirmed order by client ID on the next poll (no duplicate placement)', async () => {
    const level = { _id: 'lv2', gridBotId: 'b1', userId: 'u1', levelIndex: 2, price: 95, side: 'buy', orderId: null, clientId: 'grid-b1-L2-b-1', orderSeq: 1, status: 'pending', qty: 0.1, sourceLevel: null, lotQty: 0, lotPrice: 0, lotAt: null };
    const fake = installGridFakes([level]);
    const broker = classicBroker();
    broker.getOrderByClientId = async (_s, cid) => { broker.calls.push({ m: 'lookup', cid }); return { orderId: 'O55', status: 'NEW', origQty: 0.1, price: 95, executedQty: 0 }; };
    gridBot.setBrokerFactory(() => broker);
    try {
        const res = await gridBot.__test.pollBotUnlocked(classicBot(), 10000);
        assert.equal(res.ok, true);
        assert.equal(fake.state.levels[0].orderId, 'O55', 'existing order adopted');
        assert.equal(broker.calls.filter((c) => c.m === 'placeLimit').length, 0, 'no new order placed');
        assert.equal(broker.calls.filter((c) => c.m === 'lookup')[0].cid, 'grid-b1-L2-b-1');
    } finally { fake.restore(); gridBot.setBrokerFactory(null); }
});

test('GRID-03: classic grid retries an unconfirmed order with the SAME client ID (not a new generation)', async () => {
    const level = { _id: 'lv2', gridBotId: 'b1', userId: 'u1', levelIndex: 2, price: 95, side: 'buy', orderId: null, clientId: 'grid-b1-L2-b-1', orderSeq: 1, status: 'pending', qty: 0.1, sourceLevel: null, lotQty: 0, lotPrice: 0, lotAt: null };
    const fake = installGridFakes([level]);
    const broker = classicBroker();
    gridBot.setBrokerFactory(() => broker);
    try {
        await gridBot.__test.pollBotUnlocked(classicBot(), 10000);
        const placed = broker.calls.filter((c) => c.m === 'placeLimit');
        assert.equal(placed.length, 1);
        assert.equal(placed[0].cid, 'grid-b1-L2-b-1', 'must reuse the persisted intent client ID');
        assert.equal(fake.state.levels[0].orderId, placed[0] ? fake.state.levels[0].orderId : null);
        assert.ok(fake.state.levels[0].orderId, 'order id confirmed on the level');
        assert.equal(fake.state.levels[0].orderSeq, 1, 'no new generation was consumed');
    } finally { fake.restore(); gridBot.setBrokerFactory(null); }
});

test('GRID-03: spot grid retries/adopts an unconfirmed order with its persisted client ID', async () => {
    const level = { _id: 'lv2', gridBotId: 'b1', userId: 'u1', levelIndex: 2, price: 95, side: 'buy', orderId: null, clientId: 'sgrid-b1-L2-b-1', orderSeq: 1, status: 'pending', qty: 0.1, sourceLevel: null, lotQty: 0, lotPrice: 0, lotAt: null };
    const fake = installGridFakes([level]);
    const broker = spotBroker();
    spotGrid.setBrokerFactory(() => broker);
    try {
        // First poll: lookup returns null → retry the same ID and confirm it.
        await spotGrid.pollBot(spotBot(), 10000);
        const placed = broker.calls.filter((c) => c.m === 'placeLimit');
        assert.equal(placed.length, 1);
        assert.equal(placed[0].cid, 'sgrid-b1-L2-b-1');
        assert.equal(placed[0].side, 'buy');
        assert.ok(fake.state.levels[0].orderId, 'spot level now has its order id');
        assert.equal(fake.state.levels[0].orderSeq, 1);
    } finally { fake.restore(); spotGrid.setBrokerFactory(null); }
});
