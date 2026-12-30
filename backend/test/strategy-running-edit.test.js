'use strict';

// BOT-15: editing a running strategy is atomic + versioned + logged, and the
// execution identity (account/venue) or the symbol universe cannot change
// underneath an open position.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Strategy, BotTrade, BotLog } = require('../models');
const router = require('../strategy_routes');

const ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';

function route(method, pathName) {
    const layer = router.stack.find((l) => l.route && l.route.path === pathName && l.route.methods[method]);
    assert.ok(layer, `route ${method.toUpperCase()} ${pathName} exists`);
    return layer.route.stack.map((s) => s.handle);
}
async function invoke(method, pathName, { params = {}, query = {}, body = {}, session = { userId: 'u1' } } = {}) {
    const handlers = route(method, pathName);
    const out = { statusCode: 200, body: null };
    const res = {
        status(code) { out.statusCode = code; return res; },
        json(body) { out.body = body; return res; },
        send(body) { out.body = body; return res; },
    };
    const req = { params, query, body, session, originalUrl: '/api/strategy' };
    let i = 0;
    const next = async (err) => {
        if (err) throw err;
        const h = handlers[i++];
        if (h) await h(req, res, next);
    };
    await next();
    return out;
}
const leanQuery = (value) => {
    const p = Promise.resolve(value);
    p.lean = async () => value;
    p.select = () => p;
    p.sort = () => p;
    return p;
};

function install({ existing, openTrades = [] }) {
    const orig = {
        findOne: Strategy.findOne, findOneAndUpdate: Strategy.findOneAndUpdate,
        tradeFind: BotTrade.find, logCreate: BotLog.create,
    };
    const updates = [];
    const logs = [];
    Strategy.findOne = () => leanQuery(existing);
    Strategy.findOneAndUpdate = async (filter, update) => {
        updates.push({ filter, update });
        return { ...existing, ...update.$set, configVersion: (Number(existing.configVersion) || 0) + 1 };
    };
    BotTrade.find = (query) => leanQuery(openTrades.filter((t) => !query.status || t.status === query.status));
    BotLog.create = async (doc) => { logs.push(doc); return doc; };
    return {
        updates, logs,
        restore() {
            Strategy.findOne = orig.findOne;
            Strategy.findOneAndUpdate = orig.findOneAndUpdate;
            BotTrade.find = orig.tradeFind;
            BotLog.create = orig.logCreate;
        },
    };
}

const baseExisting = {
    _id: ID, userId: 'u1', assetClass: 'crypto', venue: 'binance', exchange: 'binance',
    exchangeAccount: 'binance:mainnet', coins: ['BTCUSDT', 'ETHUSDT'], isActive: true,
    configVersion: 3, maxTradesPerDay: 3, scanInterval: 30, timeframe: '5m',
};

test('BOT-15: changing the account/venue of a strategy with an open position is refused with 409', async () => {
    const h = install({ existing: { ...baseExisting }, openTrades: [{ symbol: 'BTCUSDT', status: 'open' }] });
    try {
        const out = await invoke('put', '/:id', { params: { id: ID }, body: { exchangeAccount: 'demo:paper' } });
        assert.equal(out.statusCode, 409);
        assert.match(out.body.error, /open position.*changing its trading account or venue/i);
        assert.equal(h.updates.length, 0, 'no update may be written');
        assert.equal(h.logs.length, 0);
    } finally { h.restore(); }
});

test('BOT-15: removing a symbol that has an open position is refused with 409; adding symbols is fine', async () => {
    const h = install({ existing: { ...baseExisting }, openTrades: [{ symbol: 'BTCUSDT', status: 'open' }] });
    try {
        let out = await invoke('put', '/:id', { params: { id: ID }, body: { coins: ['ETHUSDT', 'SOLUSDT'] } });
        assert.equal(out.statusCode, 409);
        assert.match(out.body.error, /Cannot remove BTCUSDT while a position is open/);
        assert.equal(h.updates.length, 0);

        // Keeping BTCUSDT and adding SOLUSDT is an allowed edit.
        out = await invoke('put', '/:id', { params: { id: ID }, body: { coins: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'] } });
        assert.equal(out.statusCode, 200);
        assert.equal(h.updates.length, 1);
        assert.deepEqual(out.body.strategy.coins, ['BTCUSDT', 'ETHUSDT', 'SOLUSDT']);
    } finally { h.restore(); }
});

test('BOT-15: account switch is allowed when no position is open', async () => {
    const h = install({ existing: { ...baseExisting }, openTrades: [{ symbol: 'BTCUSDT', status: 'closed' }] });
    try {
        const out = await invoke('put', '/:id', { params: { id: ID }, body: { exchangeAccount: 'demo:paper' } });
        assert.equal(out.statusCode, 200);
        assert.equal(h.updates.length, 1);
        assert.equal(h.updates[0].update.$set.exchangeAccount, 'demo:paper');
        assert.equal(h.updates[0].update.$set.venue, 'binance');
    } finally { h.restore(); }
});

test('BOT-15: ordinary edits apply atomically with a version bump and a bot-log entry', async () => {
    const h = install({ existing: { ...baseExisting }, openTrades: [{ symbol: 'BTCUSDT', status: 'open' }] });
    try {
        const out = await invoke('put', '/:id', { params: { id: ID }, body: { maxTradesPerDay: 5, scanInterval: 60 } });
        assert.equal(out.statusCode, 200);
        assert.equal(h.updates.length, 1);
        const { update } = h.updates[0];
        assert.equal(update.$set.maxTradesPerDay, 5);
        assert.equal(update.$set.scanInterval, 60);
        assert.deepEqual(update.$inc, { configVersion: 1 }, 'version bump happens in the same atomic update');
        assert.equal(out.body.strategy.configVersion, 4);
        assert.equal(h.logs.length, 1);
        assert.match(h.logs[0].message, /Strategy settings updated — v4/);
        assert.match(h.logs[0].message, /maxTradesPerDay, scanInterval/);
        assert.match(h.logs[0].message, /applied on next scan/);
        assert.equal(h.logs[0].strategyId, ID);
        assert.equal(h.logs[0].userId, 'u1');
    } finally { h.restore(); }
});
