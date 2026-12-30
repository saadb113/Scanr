'use strict';

// GRID-04: cancel failures are never swallowed and level state is never cleared
// when the cancel didn't succeed — the grid stays running and keeps the order id.
const test = require('node:test');
const assert = require('node:assert/strict');
const { GridBot, GridLevel, GridFill, BotLog, DcaBot } = require('../models');
const spotGrid = require('../spotGrid');
const gridBot = require('../gridBot');

function chain(value) {
    const p = Promise.resolve(value);
    const q = { sort: () => q, select: () => q, limit: () => q, lean: async () => value, then: (r, j) => p.then(r, j), catch: (j) => p.catch(j) };
    return q;
}

function installFakes({ bot, levels }) {
    const orig = {
        gbFindOne: GridBot.findOne, gbFindById: GridBot.findById, gbUpdateOne: GridBot.updateOne, gbFindOneAndUpdate: GridBot.findOneAndUpdate,
        glFind: GridLevel.find, glUpdateOne: GridLevel.updateOne, glDeleteMany: GridLevel.deleteMany,
        gfFind: GridFill.find, logCreate: BotLog.create, dcaFindOne: DcaBot.findOne,
    };
    const state = { bot: JSON.parse(JSON.stringify(bot)), levels, logs: [] };
    DcaBot.findOne = () => chain(null);
    GridBot.findOne = (f) => chain(String(state.bot._id) === String(f._id) ? state.bot : null);
    GridBot.findById = () => chain(state.bot);
    GridBot.updateOne = async (f, u) => { Object.assign(state.bot, JSON.parse(JSON.stringify(u.$set || u))); return { modifiedCount: 1 }; };
    GridBot.findOneAndUpdate = async () => state.bot;
    GridLevel.find = () => chain(state.levels);
    GridLevel.updateOne = async (f, u) => { const l = state.levels.find((x) => String(x._id) === String(f._id)); if (l) Object.assign(l, u.$set || u); return { modifiedCount: l ? 1 : 0 }; };
    GridLevel.deleteMany = async () => ({ deletedCount: 0 });
    GridFill.find = () => chain([]);
    BotLog.create = async (doc) => { state.logs.push(doc); return doc; };
    return {
        state,
        restore() {
            Object.assign(GridBot, { findOne: orig.gbFindOne, findById: orig.gbFindById, updateOne: orig.gbUpdateOne, findOneAndUpdate: orig.gbFindOneAndUpdate });
            GridLevel.find = orig.glFind; GridLevel.updateOne = orig.glUpdateOne; GridLevel.deleteMany = orig.glDeleteMany;
            GridFill.find = orig.gfFind; BotLog.create = orig.logCreate; DcaBot.findOne = orig.dcaFindOne;
        },
    };
}

function makeBroker({ failCancelIds = [] } = {}) {
    const fail = new Set(failCancelIds.map(String));
    const calls = [];
    return {
        calls, fail,
        async getFilters() { return { tickSize: 0.01, stepSize: 0.001, minQty: 0.001, minNotional: 5 }; },
        async getPrice() { return 100; },
        async cancelOrder(_symbol, orderId) {
            calls.push(['cancel', String(orderId)]);
            if (fail.has(String(orderId))) throw new Error('cancel rejected by venue');
            return { ok: true, orderId: String(orderId) };
        },
        async placeMarket(p) { calls.push(['placeMarket', p]); return { orderId: 'M1', status: 'FILLED', executedQty: p.quantity, avgPrice: 100, price: 100 }; },
        async placeLimit() { throw new Error('not used'); },
    };
}

const spotBot = () => ({ _id: 'g1', name: 'Spot', userId: 'u1', symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', spotGrid: true, status: 'running', venue: 'binance', exchangeAccount: 'binance:mainnet', direction: 'neutral', gridCount: 2, lowerPrice: 90, upperPrice: 110, gridMode: 'arithmetic', investmentAmount: 200, feeRate: 0.001, trailingUp: false, trailingDown: false, takeProfitEnabled: false, stopLossEnabled: false, autoCloseEnabled: false, pnlHistory: [], entryFills: [] });
const classicBot = () => ({ _id: 'c1', name: 'Classic', userId: 'u1', symbol: 'BTCUSDT', venue: 'binance', exchangeAccount: 'binance:mainnet', direction: 'long', status: 'running', gridCount: 2, lowerPrice: 90, upperPrice: 110, gridMode: 'arithmetic', investmentAmount: 200, leverage: 1, trailingUp: false, trailingDown: false, takeProfitEnabled: false, stopLossEnabled: false, autoCloseEnabled: false });
const levels = () => [
    { _id: 'lv1', gridBotId: 'g1', levelIndex: 0, price: 95, side: 'buy', orderId: 'O1', qty: 0.1, status: 'open', lotQty: 0, lotPrice: 0, lotAt: null },
    { _id: 'lv2', gridBotId: 'g1', levelIndex: 1, price: 105, side: 'sell', orderId: 'O2', qty: 0.1, status: 'open', lotQty: 0, lotPrice: 0, lotAt: null },
];

test('GRID-04 (spot): a failed cancel keeps state, refuses to pause and the bot stays running; a later success pauses normally', async () => {
    const ls = levels();
    const fake = installFakes({ bot: spotBot(), levels: ls });
    const broker = makeBroker({ failCancelIds: ['O2'] });
    spotGrid.setBrokerFactory(() => broker);
    try {
        await assert.rejects(() => spotGrid.pauseBot('u1', 'g1'), /Could not pause: 1 resting order\(s\) could not be cancelled \(O2\).*stays running/);
        assert.equal(fake.state.bot.status, 'running', 'bot must NOT be marked paused while an order may still rest');
        assert.equal(ls[1].orderId, 'O2', 'failed level keeps its order id');
        assert.equal(ls[0].orderId, null, 'the order that WAS cancelled is cleared');
        assert.ok(fake.state.logs.some((l) => /Could not cancel order O2/.test(String(l.message))), 'cancel failure is logged, not swallowed');

        // Once the venue accepts cancels again, pause succeeds.
        broker.fail.clear();
        await spotGrid.pauseBot('u1', 'g1');
        assert.equal(fake.state.bot.status, 'paused');
        assert.equal(ls[1].orderId, null);
    } finally { fake.restore(); spotGrid.setBrokerFactory(null); }
});

test('GRID-04 (spot): stop/close with a failed cancel aborts before selling or marking stopped', async () => {
    const ls = levels();
    const fake = installFakes({ bot: spotBot(), levels: ls });
    const broker = makeBroker({ failCancelIds: ['O1'] });
    spotGrid.setBrokerFactory(() => broker);
    try {
        await assert.rejects(() => spotGrid.stopBot('u1', 'g1', { closePosition: true }), /Could not close the grid: 1 resting order\(s\) could not be cancelled \(O1\).*stays open/);
        assert.equal(fake.state.bot.status, 'running', 'grid stays open');
        assert.equal(ls[0].orderId, 'O1');
        assert.equal(broker.calls.some(([m]) => m === 'placeMarket'), false, 'no inventory sale happens after a failed cancel');
    } finally { fake.restore(); spotGrid.setBrokerFactory(null); }
});

test('GRID-04 (classic): pause and stop refuse on cancel failure and keep the order id; success clears state', async () => {
    const ls = levels();
    const fake = installFakes({ bot: classicBot(), levels: ls });
    const broker = makeBroker({ failCancelIds: ['O2'] });
    gridBot.setBrokerFactory(() => broker);
    try {
        await assert.rejects(() => gridBot.pauseBot('u1', 'c1'), /Could not pause: 1 resting order\(s\) could not be cancelled \(O2\).*Grid state kept/);
        assert.equal(fake.state.bot.status, 'running');
        assert.equal(ls[1].orderId, 'O2');
        assert.equal(ls[0].orderId, null);

        await assert.rejects(() => gridBot.stopBot('u1', 'c1', { closePosition: false }), /Could not stop the grid: 1 resting order\(s\) could not be cancelled \(O2\)/);
        assert.equal(fake.state.bot.status, 'running', 'classic grid stays running after a failed stop cancel');
        assert.equal(ls[1].orderId, 'O2');

        broker.fail.clear();
        await gridBot.pauseBot('u1', 'c1');
        assert.equal(fake.state.bot.status, 'paused');
        assert.equal(ls[1].orderId, null);
    } finally { fake.restore(); gridBot.setBrokerFactory(null); }
});
