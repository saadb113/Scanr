'use strict';

// BOT-13: one active strategy per account — deterministic single winner at boot,
// stale duplicates explicitly deactivated and logged, and a write-time guard in
// startBot so DB flags can never hold two active strategies for one user.
const test = require('node:test');
const assert = require('node:assert/strict');
const models = require('../models');
const bot = require('../strategyBot');
const { __test } = bot;

function chain(value) {
    const p = Promise.resolve(value);
    p.select = () => p;
    p.lean = () => p;
    p.sort = () => p;
    p.limit = () => p;
    return p;
}

const mk = (id, userId, name, updatedAt, extra = {}) => ({
    _id: id, userId, name, isActive: true, isPaused: false, updatedAt: new Date(updatedAt),
    coins: ['BTCUSDT'], timeframe: '5m', maxTradesPerDay: 3, dailyDrawdownLimit: 0, maxDrawdownLimit: 0,
    blocks: { filters: [], ifBlocks: [] },
    ...extra,
});

test('BOT-13: pickActiveStrategyPerUser keeps the most recently updated strategy per user and lists duplicates', () => {
    const older = mk('a', 'u1', 'Old', '2026-12-29T10:00:00Z');
    const newer = mk('b', 'u1', 'New', '2026-12-30T10:00:00Z');
    const other = mk('c', 'u2', 'Other user', '2026-12-28T10:00:00Z');
    const pick = __test.pickActiveStrategyPerUser([older, other, newer]);
    assert.equal(pick.winners.length, 2);
    assert.equal(pick.winnerFor('u1')._id, 'b');
    assert.equal(pick.winnerFor('u2')._id, 'c');
    assert.deepEqual(pick.duplicates.map((s) => s._id), ['a']);

    // Deterministic tie-break when timestamps are equal: higher _id wins.
    const tieA = mk('a', 'u3', 'A', '2026-12-30T10:00:00Z');
    const tieB = mk('b', 'u3', 'B', '2026-12-30T10:00:00Z');
    assert.equal(__test.pickActiveStrategyPerUser([tieA, tieB]).winnerFor('u3')._id, 'b');
    assert.equal(__test.pickActiveStrategyPerUser([tieB, tieA]).winnerFor('u3')._id, 'b');
});

test('BOT-13: boot resume starts only the deterministic winner and deactivates + logs the duplicate', async () => {
    const older = mk('a', 'u1', 'Old strategy', '2026-12-29T10:00:00Z');
    const newer = mk('b', 'u1', 'New strategy', '2026-12-30T10:00:00Z');
    const orig = {
        strategyFind: models.Strategy.find,
        strategyUpdateOne: models.Strategy.updateOne,
        logCreate: models.BotLog.create,
    };
    const updates = [];
    const logs = [];
    models.Strategy.find = () => chain([older, newer]);
    models.Strategy.updateOne = async (filter, update) => { updates.push([filter, update]); return { acknowledged: true }; };
    models.BotLog.create = async (doc) => { logs.push({ userId: doc.userId, level: doc.level, message: String(doc.message || '') }); return doc; };
    const started = [];
    const paused = [];

    try {
        await bot.resumeActiveBots({
            start: async (userId, strategyId) => { started.push([userId, strategyId]); return { ok: true }; },
            pause: async (userId, strategyId) => { paused.push([userId, strategyId]); return { ok: true }; },
        });
        assert.deepEqual(started, [['u1', 'b']], 'exactly one bot resumes per account, the newest active strategy');
        assert.equal(paused.length, 0, 'the winner was not paused');
        assert.equal(updates.length, 1, 'the stale duplicate is explicitly deactivated');
        assert.equal(updates[0][0]._id, 'a');
        assert.equal(updates[0][1].$set.isActive, false);
        assert.equal(updates[0][1].$set.isPaused, false);
        assert.ok(logs.some((l) => l.level === 'warn' && l.message.includes('Old strategy') && l.message.includes('New strategy')),
            'the deactivated duplicate is reported in the bot log');
    } finally {
        models.Strategy.find = orig.strategyFind;
        models.Strategy.updateOne = orig.strategyUpdateOne;
        models.BotLog.create = orig.logCreate;
    }
});

test('BOT-13: startBot deactivates every other active strategy of the account at write time', async () => {
    const idA = 'aaaaaaaaaaaaaaaaaaaaaaaa';
    const idB = 'bbbbbbbbbbbbbbbbbbbbbbbb';
    const strategyA = mk(idA, 'boot-user', 'Strategy A', '2026-12-29T10:00:00Z', { isActive: true });
    const strategyB = mk(idB, 'boot-user', 'Strategy B', '2026-12-30T10:00:00Z', { isActive: false });
    const byId = new Map([[idA, strategyA], [idB, strategyB]]);

    const orig = {
        findById: models.Strategy.findById,
        findByIdAndUpdate: models.Strategy.findByIdAndUpdate,
        updateMany: models.Strategy.updateMany,
        updateOne: models.Strategy.updateOne,
        logCreate: models.BotLog.create,
        settingsFindOne: models.Settings.findOne,
        binanceFindOne: models.BinanceStore.findOne,
        bybitFindOne: models.BybitStore.findOne,
        tradeFind: models.BotTrade.find,
        tradeCount: models.BotTrade.countDocuments,
        signalFind: models.ExternalSignal.find,
    };
    const calls = [];
    models.Strategy.findById = (id) => chain(byId.get(String(id)) || null);
    models.Strategy.findByIdAndUpdate = async (id, update) => {
        calls.push(['activate', String(id), update]);
        const doc = byId.get(String(id));
        if (doc) Object.assign(doc, update);
        return { acknowledged: true };
    };
    models.Strategy.updateMany = async (filter, update) => {
        calls.push(['updateMany', filter, update]);
        return { acknowledged: true };
    };
    models.Strategy.updateOne = async () => ({ acknowledged: true });
    models.BotLog.create = async () => ({});
    models.Settings.findOne = () => chain(null);
    models.BinanceStore.findOne = () => chain(null);
    models.BybitStore.findOne = () => chain(null);
    models.BotTrade.find = () => chain([]);
    models.BotTrade.countDocuments = async () => 0;
    models.ExternalSignal.find = () => chain([]);
    const originalFetch = global.fetch;
    global.fetch = async () => { throw new Error('offline test'); };

    try {
        const res = await bot.startBot('boot-user', idB);
        assert.equal(res.ok, true);

        const deactivation = calls.find(([kind, filter]) => kind === 'updateMany' && filter._id && filter._id.$ne === idB);
        assert.ok(deactivation, 'startBot must clear active flags on other strategies of the same user');
        assert.equal(deactivation[1].userId, 'boot-user');
        assert.deepEqual(deactivation[2], { isActive: false, isPaused: false });

        const deactivateIdx = calls.findIndex(([kind, filter]) => kind === 'updateMany' && filter._id && filter._id.$ne === idB);
        const activateIdx = calls.findIndex(([kind, id]) => kind === 'activate' && id === idB);
        assert.ok(deactivateIdx >= 0 && activateIdx > deactivateIdx, 'others are deactivated BEFORE the target is activated');
        assert.equal(strategyB.isActive, true);
    } finally {
        await bot.stopBot('boot-user').catch(() => {});
        __test.bots.delete('boot-user');
        await new Promise((resolve) => setTimeout(resolve, 30));
        global.fetch = originalFetch;
        models.Strategy.findById = orig.findById;
        models.Strategy.findByIdAndUpdate = orig.findByIdAndUpdate;
        models.Strategy.updateMany = orig.updateMany;
        models.Strategy.updateOne = orig.updateOne;
        models.BotLog.create = orig.logCreate;
        models.Settings.findOne = orig.settingsFindOne;
        models.BinanceStore.findOne = orig.binanceFindOne;
        models.BybitStore.findOne = orig.bybitFindOne;
        models.BotTrade.find = orig.tradeFind;
        models.BotTrade.countDocuments = orig.tradeCount;
        models.ExternalSignal.find = orig.signalFind;
    }
});
