'use strict';

// GRID-29: one ACTIVE grid bot per user + symbol + account, enforced by a unique
// active slot (DB unique partial index) on top of the per-bot lock.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { GridBot, GridLevel, GridFill, BotLog, DcaBot } = require('../models');
const spotGrid = require('../spotGrid');
const gridBot = require('../gridBot');
const gridSlot = require('../utils/gridSlot');

function clone(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }
function query(value) {
    const p = Promise.resolve(value);
    const q = { sort: () => q, select: () => q, limit: () => q, lean: async () => value, then: (res, rej) => p.then(res, rej), catch: (rej) => p.catch(rej) };
    return q;
}
function matches(doc, filter) {
    if (!doc) return false;
    return Object.entries(filter || {}).every(([k, v]) => {
        if (k === 'status' && v && typeof v === 'object' && Array.isArray(v.$in)) return v.$in.includes(doc.status);
        if (v && typeof v === 'object' && '$ne' in v) return String(doc[k]) !== String(v.$ne);
        return String(doc[k]) === String(v);
    });
}

function installFakes(bot, { duplicateOnClaim = false } = {}) {
    const orig = {
        gbFindOne: GridBot.findOne, gbFindById: GridBot.findById, gbFindOneAndUpdate: GridBot.findOneAndUpdate,
        gbUpdateOne: GridBot.updateOne, gbDeleteOne: GridBot.deleteOne,
        glFind: GridLevel.find, glUpdateOne: GridLevel.updateOne, glInsertMany: GridLevel.insertMany, glDeleteMany: GridLevel.deleteMany,
        gfFind: GridFill.find, gfFindOne: GridFill.findOne, gfCreate: GridFill.create, gfDeleteMany: GridFill.deleteMany,
        logCreate: BotLog.create, dcaFindOne: DcaBot.findOne,
    };
    const state = { bot: clone(bot), levels: [], logs: [] };
    DcaBot.findOne = () => query(null);
    GridBot.findOne = (f) => query(matches(state.bot, f) ? clone(state.bot) : null);
    GridBot.findById = () => query(clone(state.bot));
    GridBot.findOneAndUpdate = (f, u) => {
        if (duplicateOnClaim) {
            const err = new Error('E11000 duplicate key error collection: gridbots index: grid_active_slot_unique');
            err.code = 11000;
            throw err;
        }
        if (!matches(state.bot, f)) return query(null);
        Object.assign(state.bot, clone(u.$set || u));
        return query(clone(state.bot));
    };
    GridBot.updateOne = async (f, u) => { if (matches(state.bot, f)) { Object.assign(state.bot, clone(u.$set || u)); return { modifiedCount: 1 }; } return { modifiedCount: 0 }; };
    GridBot.deleteOne = async () => { state.bot = null; return { deletedCount: 1 }; };
    GridLevel.find = (f) => query(clone(state.levels.filter((l) => matches(l, f))));
    GridLevel.updateOne = async (f, u) => { const l = state.levels.find((x) => matches(x, f)); if (l) Object.assign(l, clone(u.$set || u)); return { modifiedCount: l ? 1 : 0 }; };
    GridLevel.insertMany = async (docs) => { state.levels = clone(docs).map((d, i) => ({ _id: `lv${i}`, ...d })); return state.levels; };
    GridLevel.deleteMany = async (f) => { const before = state.levels.length; state.levels = state.levels.filter((l) => !matches(l, f)); return { deletedCount: before - state.levels.length }; };
    GridFill.find = () => query([]);
    GridFill.findOne = () => query(null);
    GridFill.create = async (d) => clone(d);
    GridFill.deleteMany = async () => ({ deletedCount: 0 });
    BotLog.create = async (d) => { state.logs.push(d); return d; };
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

function makeBroker() {
    let placements = 0;
    return {
        async getFilters() { return { tickSize: 0.01, stepSize: 0.001, minQty: 0.001, minNotional: 5 }; },
        async getPrice() { return 100; },
        async getAvailableBalance() { return 1000000; },
        async setLeverage() { return { ok: true }; },
        async placeMarket(p) { return { orderId: `M${++placements}`, status: 'FILLED', executedQty: p.quantity, avgPrice: 100, price: 100, commission: 0, side: p.side }; },
        async placeLimit(p) { return { orderId: `O${++placements}`, status: 'NEW', origQty: p.quantity, price: p.price, executedQty: 0 }; },
        async cancelOrder(_symbol, orderId) { return { ok: true, orderId: String(orderId) }; },
        async getOrderByClientId() { return null; },
    };
}

const spotBot = () => ({ _id: 'g1', name: 'Spot', userId: 'u1', symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', direction: 'neutral', spotGrid: true, status: 'stopped', venue: 'binance', exchangeAccount: 'binance:mainnet', gridCount: 5, investmentAmount: 1000, lowerPrice: 90, upperPrice: 110, gridMode: 'arithmetic', leverage: 1, trailingUp: false, trailingDown: false, takeProfitEnabled: false, stopLossEnabled: false, autoCloseEnabled: false, feeRate: 0.001, fundingMode: 'quote', autoTopUpFees: false, realizedProfit: 0, totalFees: 0, completedCycles: 0, inventoryQty: 0, avgInventoryCost: 0, buysCount: 0, sellsCount: 0, fillsCount: 0, pnlHistory: [], entryFills: [] });
const classicBot = () => ({ _id: 'c1', name: 'Classic', userId: 'u1', symbol: 'BTCUSDT', venue: 'binance', exchangeAccount: 'binance:mainnet', direction: 'long', status: 'stopped', gridCount: 5, investmentAmount: 500, lowerPrice: 90, upperPrice: 110, gridMode: 'arithmetic', leverage: 1, trailingUp: false, trailingDown: false, takeProfitEnabled: false, stopLossEnabled: false, autoCloseEnabled: false, realizedProfit: 0, totalFees: 0, completedCycles: 0, inventoryQty: 0, avgInventoryCost: 0, shiftCount: 0 });

test('GRID-29: GridBot schema defines a portable unique partial index on activeSlot and allows status starting', () => {
    const indexes = GridBot.schema.indexes();
    const entry = indexes.find(([fields]) => fields && fields.activeSlot === 1);
    assert.ok(entry, 'activeSlot index exists');
    const [, options] = entry;
    assert.equal(options.unique, true, 'index is unique');
    assert.deepEqual(options.partialFilterExpression, { activeSlot: { $type: 'string' } }, 'only active bots (string slot) are indexed');
    assert.equal(options.name, 'grid_active_slot_unique');
    const statusPath = GridBot.schema.path('status');
    assert.ok(statusPath.enumValues.includes('starting'), 'starting is a valid persisted status');
    assert.ok(GridBot.schema.path('activeSlot'), 'activeSlot field exists');
});

test('GRID-29: activeSlotFor builds one deterministic slot per user + symbol + account', () => {
    assert.equal(gridSlot.activeSlotFor({ userId: 'u1', symbol: 'btcusdt', exchangeAccount: 'Demo:Paper' }), 'u1:BTCUSDT:demo:paper');
    assert.equal(gridSlot.activeSlotFor({ userId: 'u1', symbol: 'ETHUSDT' }), 'u1:ETHUSDT:binance:mainnet');
    assert.equal(gridSlot.activeSlotFor({ userId: '', symbol: 'BTCUSDT' }), null);
    assert.notEqual(
        gridSlot.activeSlotFor({ userId: 'u1', symbol: 'BTCUSDT', exchangeAccount: 'binance:mainnet' }),
        gridSlot.activeSlotFor({ userId: 'u1', symbol: 'BTCUSDT', exchangeAccount: 'demo:paper' }),
        'different accounts are different slots',
    );
    assert.equal(gridSlot.isActiveSlotConflict({ code: 11000 }), true);
    assert.equal(gridSlot.isActiveSlotConflict(new Error('E11000 duplicate key')), true);
    assert.equal(gridSlot.isActiveSlotConflict(new Error('network down')), false);
    assert.match(gridSlot.activeConflictMessage('btcusdt'), /already active for BTCUSDT/);
});

test('GRID-29: a duplicate-key on the start claim becomes a clear conflict for spot and classic grids', async () => {
    const broker = makeBroker();
    const spotFake = installFakes(spotBot(), { duplicateOnClaim: true });
    spotGrid.setBrokerFactory(() => broker);
    try {
        await assert.rejects(() => spotGrid.startBot('u1', 'g1'), /Another grid bot is already active for BTCUSDT on this account/);
        assert.equal(spotFake.state.bot.status, 'stopped', 'loser stays stopped');
        assert.equal(spotFake.state.bot.activeSlot, undefined);
    } finally { spotFake.restore(); spotGrid.setBrokerFactory(null); }

    const classicFake = installFakes(classicBot(), { duplicateOnClaim: true });
    gridBot.setBrokerFactory(() => broker);
    try {
        await assert.rejects(() => gridBot.startBot('u1', 'c1'), /Another grid bot is already active for BTCUSDT on this account/);
        assert.equal(classicFake.state.bot.status, 'stopped');
    } finally { classicFake.restore(); gridBot.setBrokerFactory(null); }
});

test('GRID-29: spot start takes the active slot and stopping releases it', async () => {
    const broker = makeBroker();
    const fake = installFakes(spotBot());
    spotGrid.setBrokerFactory(() => broker);
    try {
        await spotGrid.startBot('u1', 'g1');
        assert.equal(fake.state.bot.status, 'running');
        assert.equal(fake.state.bot.activeSlot, 'u1:BTCUSDT:binance:mainnet', 'running spot bot holds the unique slot');
        await spotGrid.stopBot('u1', 'g1', { closePosition: false });
        assert.equal(fake.state.bot.status, 'stopped');
        assert.equal(fake.state.bot.activeSlot, null, 'stopped bot releases the slot');
    } finally { fake.restore(); spotGrid.setBrokerFactory(null); }
});

test('GRID-29: classic grid start takes the active slot and stop releases it', async () => {
    const broker = makeBroker();
    const fake = installFakes(classicBot());
    gridBot.setBrokerFactory(() => broker);
    try {
        await gridBot.startBot('u1', 'c1');
        assert.equal(fake.state.bot.status, 'running');
        assert.equal(fake.state.bot.activeSlot, 'u1:BTCUSDT:binance:mainnet');
        await gridBot.stopBot('u1', 'c1', { closePosition: false });
        assert.equal(fake.state.bot.status, 'stopped');
        assert.equal(fake.state.bot.activeSlot, null);
    } finally { fake.restore(); gridBot.setBrokerFactory(null); }
});

test('GRID-29: startup migration backfills slots, deactivates duplicate active grid bots deterministically and logs it', async () => {
    const orig = { find: GridBot.find, updateOne: GridBot.updateOne, logCreate: BotLog.create };
    const docs = [
        { _id: 'b1', userId: 'u1', name: 'Old', symbol: 'BTCUSDT', exchangeAccount: 'binance:mainnet', status: 'running', startedAt: new Date('2026-12-01T00:00:00Z') },
        { _id: 'b2', userId: 'u1', name: 'New', symbol: 'BTCUSDT', exchangeAccount: 'binance:mainnet', status: 'paused', startedAt: new Date('2026-12-02T00:00:00Z') },
        { _id: 'b3', userId: 'u1', name: 'Demo', symbol: 'BTCUSDT', exchangeAccount: 'demo:paper', status: 'running', startedAt: new Date('2026-12-03T00:00:00Z') },
        { _id: 'b4', userId: 'u2', name: 'Other user', symbol: 'BTCUSDT', exchangeAccount: 'binance:mainnet', status: 'error', startedAt: new Date('2026-11-01T00:00:00Z') },
    ];
    const updates = [];
    const logs = [];
    GridBot.find = (q) => query(docs.filter((d) => q.status.$in.includes(d.status)).sort((a, b) => a.startedAt - b.startedAt));
    GridBot.updateOne = async (filter, update) => { updates.push({ id: String(filter._id), set: update.$set }); return { acknowledged: true }; };
    BotLog.create = async (doc) => { logs.push(doc); return doc; };
    try {
        const out = await gridSlot.migrateActiveGridSlots();
        assert.equal(out.scanned, 4);
        assert.equal(out.kept, 3);
        assert.equal(out.deactivated, 1);
        const byId = Object.fromEntries(updates.map((u) => [u.id, u.set]));
        assert.equal(byId.b1.activeSlot, 'u1:BTCUSDT:binance:mainnet', 'earliest started keeps the contested slot and gets it backfilled');
        assert.equal(byId.b3.activeSlot, 'u1:BTCUSDT:demo:paper', 'other account is its own slot');
        assert.equal(byId.b4.activeSlot, 'u2:BTCUSDT:binance:mainnet', 'other user unaffected; error bots keep blocking their slot');
        assert.equal(byId.b2.status, 'stopped');
        assert.equal(byId.b2.activeSlot, null);
        assert.match(byId.b2.lastError, /Deactivated at startup/);
        assert.equal(logs.length, 1);
        assert.equal(logs[0].level, 'warn');
        assert.equal(logs[0].botId, 'b2');
        assert.match(logs[0].message, /New/);
    } finally {
        GridBot.find = orig.find; GridBot.updateOne = orig.updateOne; BotLog.create = orig.logCreate;
    }
});

test('GRID-29: engines, routes and boot are wired to the active slot', () => {
    const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    const spot = read('spotGrid.js');
    const classic = read('gridBot.js');
    const server = read('server.js');
    const dca = read('dcaBot.js');
    for (const [name, src] of [['spotGrid', spot], ['gridBot', classic]]) {
        assert.match(src, /activeSlot: gridSlot\.activeSlotFor\(bot\)/, `${name} claim takes the slot`);
        assert.match(src, /gridSlot\.isActiveSlotConflict\(error\)/, `${name} maps duplicate key to a conflict`);
        assert.match(src, /status: 'stopped', activeSlot: null/, `${name} stop/rollback releases the slot`);
        assert.match(src, /'starting', 'running', 'paused', 'error'/, `${name} conflict check includes starting bots`);
    }
    assert.match(spot, /status: 'stopped', activeSlot: null, stoppedAt: closedAt/);
    assert.match(classic, /status: 'stopped', activeSlot: null, stoppedAt: closedAt/);
    assert.match(server, /migrateActiveGridSlots\(\)/, 'boot runs the migration before the index is built');
    assert.match(server, /GridBot\.createIndexes\(\)/, 'boot builds the unique index after the migration');
    assert.match(dca, /'starting', 'running', 'paused', 'error'/, 'DCA conflict check also sees starting grids');
});
