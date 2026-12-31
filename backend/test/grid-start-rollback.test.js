'use strict';

// GRID-02: a start that fails part-way must cancel every order it placed, sell back the
// spot initial base, and either clean up completely or keep an `error` bot record with
// the live order IDs. Fakes only — no network, no DB.
const test = require('node:test');
const assert = require('node:assert/strict');
const { GridBot, GridLevel, GridFill, BotLog, DcaBot } = require('../models');
const spotGrid = require('../spotGrid');
const gridBot = require('../gridBot');

function clone(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }
function query(value) { const p = Promise.resolve(value); const q = { sort: () => q, select: () => q, lean: async () => value, then: (res, rej) => p.then(res, rej), catch: (rej) => p.catch(rej) }; return q; }
function matches(doc, filter) {
    if (!doc) return false;
    return Object.entries(filter || {}).every(([k, v]) => {
        if (k === 'status' && v && typeof v === 'object' && Array.isArray(v.$in)) return v.$in.includes(doc.status);
        if (v && typeof v === 'object' && '$ne' in v) return String(doc[k]) !== String(v.$ne);
        return String(doc[k]) === String(v);
    });
}

function installFakes(bot) {
    const orig = {
        gbFindOne: GridBot.findOne, gbFindById: GridBot.findById, gbFindOneAndUpdate: GridBot.findOneAndUpdate,
        gbUpdateOne: GridBot.updateOne, gbDeleteOne: GridBot.deleteOne,
        glFind: GridLevel.find, glUpdateOne: GridLevel.updateOne, glInsertMany: GridLevel.insertMany, glDeleteMany: GridLevel.deleteMany,
        gfFind: GridFill.find, gfFindOne: GridFill.findOne, gfCreate: GridFill.create, gfDeleteMany: GridFill.deleteMany,
        logCreate: BotLog.create, dcaFindOne: DcaBot.findOne,
    };
    const state = { bot: clone(bot), levels: [], seq: 0, logs: [], deletedLevels: 0 };
    DcaBot.findOne = () => query(null); // no competing DCA bot in these rollback tests
    GridBot.findOne = (f) => query(matches(state.bot, f) ? clone(state.bot) : null);
    GridBot.findById = () => query(clone(state.bot));
    GridBot.findOneAndUpdate = (f, u) => {
        if (!matches(state.bot, f)) return query(null);
        Object.assign(state.bot, clone(u.$set || u));
        return query(clone(state.bot));
    };
    GridBot.updateOne = async (f, u) => { if (matches(state.bot, f)) { Object.assign(state.bot, clone(u.$set || u)); return { modifiedCount: 1 }; } return { modifiedCount: 0 }; };
    GridBot.deleteOne = async () => { state.bot = null; return { deletedCount: 1 }; };
    const levels = () => state.levels.filter((l) => matches(l, arguments[0]));
    GridLevel.find = (f) => query(clone(state.levels.filter((l) => matches(l, f))));
    GridLevel.updateOne = async (f, u) => { const l = state.levels.find((x) => matches(x, f)); if (l) Object.assign(l, clone(u.$set || u)); return { modifiedCount: l ? 1 : 0 }; };
    GridLevel.insertMany = async (docs) => { state.levels = clone(docs).map((d, i) => ({ _id: `lv${i}`, ...d })); return state.levels; };
    GridLevel.deleteMany = async (f) => { const before = state.levels.length; state.levels = state.levels.filter((l) => !matches(l, f)); state.deletedLevels += before - state.levels.length; return { deletedCount: before - state.levels.length }; };
    GridFill.find = () => query([]);
    GridFill.findOne = () => query(null);
    GridFill.create = async (d) => clone(d);
    GridFill.deleteMany = async () => ({ deletedCount: 0 });
    BotLog.create = async (d) => { state.logs.push(d); return d; };
    void levels;
    return {
        state,
        restore() {
            Object.assign(GridBot, { findOne: orig.gbFindOne, findById: orig.gbFindById, findOneAndUpdate: orig.gbFindOneAndUpdate, updateOne: orig.gbUpdateOne, deleteOne: orig.gbDeleteOne });
            Object.assign(GridLevel, { find: orig.glFind, updateOne: orig.glUpdateOne, insertMany: orig.glInsertMany, deleteMany: orig.glDeleteMany });
            Object.assign(GridFill, { find: orig.gfFind, findOne: orig.gfFindOne, create: orig.gfCreate, deleteMany: orig.gfDeleteMany });
            BotLog.create = orig.logCreate; DcaBot.findOne = orig.dcaFindOne;
        },
    };
}

function makeBroker({ failAtPlacement = 0, failCancelIds = [] } = {}) {
    let placements = 0;
    const calls = { market: [], limit: [], cancel: [] };
    const cancelled = [];
    return {
        calls, cancelled,
        async getFilters() { return { tickSize: 0.01, stepSize: 0.001, minQty: 0.001, minNotional: 5 }; },
        async getPrice() { return 100; },
        async getAvailableBalance() { return 1000000; },
        async setLeverage() { return { ok: true }; },
        async placeMarket(p) {
            calls.market.push({ side: p.side, qty: p.quantity });
            return { orderId: `M${calls.market.length}`, status: 'FILLED', executedQty: p.quantity, avgPrice: 100, price: 100, commission: 0, side: p.side };
        },
        async placeLimit(p) {
            placements += 1;
            if (failAtPlacement && placements >= failAtPlacement) throw new Error('venue rejected the order');
            const id = `O${placements}`;
            calls.limit.push({ id, side: p.side, price: p.price, qty: p.quantity });
            return { orderId: id, status: 'NEW', origQty: p.quantity, price: p.price, executedQty: 0 };
        },
        async cancelOrder(_symbol, orderId) {
            calls.cancel.push(String(orderId));
            if (failCancelIds.includes(String(orderId))) throw new Error('cancel rejected by venue');
            cancelled.push(String(orderId));
            return { ok: true, orderId: String(orderId) };
        },
        async getOrderByClientId() { return null; },
    };
}

function spotBot() {
    return { _id: 'g1', userId: 'u1', symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', direction: 'neutral', spotGrid: true, status: 'stopped', venue: 'binance', exchangeAccount: 'binance:mainnet', gridCount: 5, investmentAmount: 1000, lowerPrice: 90, upperPrice: 110, gridMode: 'arithmetic', leverage: 1, trailingUp: false, trailingDown: false, takeProfitEnabled: false, stopLossEnabled: false, autoCloseEnabled: false, feeRate: 0.001, fundingMode: 'quote', autoTopUpFees: false, realizedProfit: 0, totalFees: 0, completedCycles: 0, inventoryQty: 0, avgInventoryCost: 0, buysCount: 0, sellsCount: 0, fillsCount: 0, pnlHistory: [], entryFills: [] };
}

function classicBot() {
    return { _id: 'c1', userId: 'u1', symbol: 'BTCUSDT', venue: 'binance', exchangeAccount: 'binance:mainnet', direction: 'long', status: 'stopped', gridCount: 5, investmentAmount: 500, lowerPrice: 90, upperPrice: 110, gridMode: 'arithmetic', leverage: 1, trailingUp: false, trailingDown: false, takeProfitEnabled: false, stopLossEnabled: false, autoCloseEnabled: false, realizedProfit: 0, totalFees: 0, completedCycles: 0, inventoryQty: 0, avgInventoryCost: 0, shiftCount: 0 };
}

test('GRID-02: spot start failing on a later placement cancels armed orders, sells back the initial base, removes levels and stops the bot', async () => {
    const broker = makeBroker({ failAtPlacement: 2 });
    const fake = installFakes(spotBot());
    spotGrid.setBrokerFactory(() => broker);
    try {
        await assert.rejects(() => spotGrid.startBot('u1', 'g1'), /rejected/);
        assert.equal(fake.state.bot.status, 'stopped', 'clean rollback returns the bot to stopped');
        assert.match(fake.state.bot.lastError, /Start failed/);
        assert.equal(fake.state.levels.length, 0, 'all level rows removed after complete rollback');
        const placedIds = broker.calls.limit.map((o) => o.id);
        assert.ok(placedIds.length >= 1, 'at least one order was armed before the failure');
        assert.deepEqual([...broker.cancelled].sort(), [...placedIds].sort(), 'every armed order was cancelled');
        const buys = broker.calls.market.filter((m) => m.side === 'buy');
        const sells = broker.calls.market.filter((m) => m.side === 'sell');
        assert.equal(buys.length, 1, 'initial base bought once');
        assert.equal(sells.length, 1, 'initial base sold back once');
        assert.ok(sells[0].qty > 0 && sells[0].qty <= buys[0].qty + 1e-9);
    } finally { fake.restore(); spotGrid.setBrokerFactory(null); }
});

test('GRID-02: spot rollback failure keeps an error-state bot with the live order IDs instead of deleting its records', async () => {
    const broker = makeBroker({ failAtPlacement: 2, failCancelIds: ['O1'] });
    const fake = installFakes(spotBot());
    spotGrid.setBrokerFactory(() => broker);
    try {
        await assert.rejects(() => spotGrid.startBot('u1', 'g1'), (e) => {
            assert.match(e.message, /Rollback incomplete/);
            assert.match(e.message, /O1/);
            return true;
        });
        assert.equal(fake.state.bot.status, 'error');
        assert.match(fake.state.bot.lastError, /O1/);
        assert.ok(fake.state.levels.length > 0, 'level rows kept so Stop can retry cleanup');
        assert.ok(fake.state.logs.some((l) => /Rollback incomplete/.test(l.message)));
    } finally { fake.restore(); spotGrid.setBrokerFactory(null); }
});

test('GRID-02: classic grid start failure cancels placed orders and resets to stopped; failed cancel keeps error state with IDs', async () => {
    let broker = makeBroker({ failAtPlacement: 2 });
    let fake = installFakes(classicBot());
    gridBot.setBrokerFactory(() => broker);
    try {
        await assert.rejects(() => gridBot.startBot('u1', 'c1'), /rejected/);
        assert.equal(fake.state.bot.status, 'stopped');
        assert.match(fake.state.bot.lastError, /Start failed/);
        assert.equal(fake.state.levels.length, 0);
        const placedIds = broker.calls.limit.map((o) => o.id);
        assert.ok(placedIds.length >= 1);
        assert.deepEqual([...broker.cancelled].sort(), [...placedIds].sort());
        fake.restore();
        // Rollback failure path
        broker = makeBroker({ failAtPlacement: 2, failCancelIds: ['O1'] });
        fake = installFakes(classicBot());
        gridBot.setBrokerFactory(() => broker);
        await assert.rejects(() => gridBot.startBot('u1', 'c1'), (e) => {
            assert.match(e.message, /Rollback incomplete/);
            assert.ok(e.message.includes('O1'));
            return true;
        });
        assert.equal(fake.state.bot.status, 'error');
        assert.match(fake.state.bot.lastError, /O1/);
        assert.ok(fake.state.levels.length > 0, 'error-state bot keeps its level/order records');
    } finally { fake.restore(); gridBot.setBrokerFactory(null); }
});
