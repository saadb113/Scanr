'use strict';

// BOT-11/12/14/16: strategy control routes verify the running strategy, concurrent
// starts return a conflict, deletion archives without erasing history, and manual
// close fails closed without an execution account.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Strategy, BotTrade, BotLog } = require('../models');
const bot = require('../strategyBot');
const { guardRunningStrategy } = require('../utils/strategyGuard');
const router = require('../strategy_routes');

const ID_A = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const ID_B = 'bbbbbbbbbbbbbbbbbbbbbbbb';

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
const leanQuery = (value) => ({ lean: async () => value, select() { return this; }, sort() { return this; } });

test('BOT-11: guardRunningStrategy allows only the running strategy and reports the actual one', () => {
    const running = { strategyId: ID_A, status: 'idle' };
    assert.deepEqual(guardRunningStrategy(running, ID_A), { ok: true });
    const clash = guardRunningStrategy(running, ID_B);
    assert.equal(clash.ok, false);
    assert.equal(clash.conflict, true);
    assert.equal(clash.code, 409);
    assert.equal(clash.runningStrategyId, ID_A);
    assert.match(clash.error, /different strategy is currently running/);
    assert.equal(guardRunningStrategy(null, ID_A).code, 404);
});

test('BOT-11: pause/resume/stop routes pass the target strategy and return 409 on a mismatch', async () => {
    const orig = {
        findOne: Strategy.findOne, stopM: bot.stopBot, pauseM: bot.pauseBot, resumeM: bot.resumeBot,
    };
    Strategy.findOne = () => leanQuery({ _id: ID_B, userId: 'u1', isActive: true });
    const calls = [];
    bot.pauseBot = async (userId, strategyId) => {
        calls.push(['pause', userId, strategyId]);
        return { ok: false, conflict: true, code: 409, runningStrategyId: ID_A, error: 'wrong strategy' };
    };
    bot.resumeBot = async (userId, strategyId) => {
        calls.push(['resume', userId, strategyId]);
        return { ok: false, conflict: true, code: 409, runningStrategyId: ID_A, error: 'wrong strategy' };
    };
    bot.stopBot = async (userId, strategyId) => {
        calls.push(['stop', userId, strategyId]);
        return { ok: false, conflict: true, code: 409, runningStrategyId: ID_A, error: 'wrong strategy' };
    };
    try {
        let out = await invoke('post', '/:id/pause', { params: { id: ID_B } });
        assert.equal(out.statusCode, 409);
        assert.equal(out.body.runningStrategyId, ID_A);
        out = await invoke('post', '/:id/resume', { params: { id: ID_B } });
        assert.equal(out.statusCode, 409);
        out = await invoke('post', '/:id/stop', { params: { id: ID_B } });
        assert.equal(out.statusCode, 409);
        assert.deepEqual(calls, [['pause', 'u1', ID_B], ['resume', 'u1', ID_B], ['stop', 'u1', ID_B]]);
        // Matching strategy succeeds.
        bot.pauseBot = async () => ({ ok: true, paused: true });
        out = await invoke('post', '/:id/pause', { params: { id: ID_B } });
        assert.equal(out.statusCode, 200);
        assert.equal(out.body.paused, true);
    } finally {
        Strategy.findOne = orig.findOne; bot.stopBot = orig.stopM; bot.pauseBot = orig.pauseM; bot.resumeBot = orig.resumeM;
    }
});

test('BOT-12: concurrent start is an explicit 409 conflict from the activate route', async () => {
    const origFind = Strategy.findOne; const origStart = bot.startBot;
    Strategy.findOne = () => leanQuery({ _id: ID_A, userId: 'u1', isActive: false, exchangeAccount: 'binance:mainnet' });
    bot.startBot = async () => ({ ok: false, inProgress: true, code: 409, startingStrategyId: ID_A, error: 'Another strategy is already starting' });
    try {
        const out = await invoke('post', '/:id/activate', { params: { id: ID_A } });
        assert.equal(out.statusCode, 409);
        assert.equal(out.body.ok, false);
        assert.equal(out.body.inProgress, true);
        const src = fs.readFileSync(path.join(__dirname, '..', 'strategyBot.js'), 'utf8');
        assert.match(src, /const starting = new Map\(\)/);
        assert.match(src, /if \(starting\.has\(userId\)\) \{/);
        assert.match(src, /ok: false, inProgress: true, code: 409/);
    } finally { Strategy.findOne = origFind; bot.startBot = origStart; }
});

test('BOT-14: deleting a strategy with an open trade returns 409 and keeps records; otherwise it archives and retains history', async () => {
    const orig = {
        findOne: Strategy.findOne, updateOne: Strategy.updateOne, deleteOne: Strategy.deleteOne,
        exists: BotTrade.exists, tradeDelete: BotTrade.deleteMany, logDelete: BotLog.deleteMany,
    };
    const updates = [];
    Strategy.findOne = () => leanQuery({ _id: ID_A, userId: 'u1', isActive: false });
    Strategy.updateOne = async (f, u) => { updates.push(u.$set); return { modifiedCount: 1 }; };
    Strategy.deleteOne = async () => { throw new Error('hard delete must not be used'); };
    BotTrade.deleteMany = async () => { throw new Error('BotTrade history must be retained'); };
    BotLog.deleteMany = async () => { throw new Error('BotLog history must be retained'); };
    try {
        // Open position → refused, nothing updated/deleted.
        BotTrade.exists = async () => ({ _id: 't1' });
        let out = await invoke('delete', '/:id', { params: { id: ID_A } });
        assert.equal(out.statusCode, 409);
        assert.match(out.body.error, /open position/);
        assert.equal(updates.length, 0);

        // Closed/no open trade → archived, history kept.
        let existsFilter = null;
        BotTrade.exists = async (f) => { existsFilter = f; return null; };
        out = await invoke('delete', '/:id', { params: { id: ID_A } });
        assert.equal(out.statusCode, 200);
        assert.equal(out.body.archived, true);
        assert.equal(updates.length, 1);
        assert.equal(updates[0].archived, true);
        assert.equal(updates[0].isActive, false);
        assert.ok(updates[0].archivedAt instanceof Date);
        assert.equal(existsFilter.strategyId, ID_A);
        assert.equal(existsFilter.status, 'open');
    } finally {
        Strategy.findOne = orig.findOne; Strategy.updateOne = orig.updateOne; Strategy.deleteOne = orig.deleteOne;
        BotTrade.exists = orig.exists; BotTrade.deleteMany = orig.tradeDelete; BotLog.deleteMany = orig.logDelete;
    }
});

test('BOT-16: close-trade route forwards markOnly and the engine fails closed without an execution store', async () => {
    const origClose = bot.closeTradeManually;
    let seen = null;
    bot.closeTradeManually = async (userId, tradeId, opts) => { seen = { userId, tradeId, opts }; return { _id: tradeId, status: 'closed', conditionsMet: { markedClosedOnly: true } }; };
    try {
        const out = await invoke('post', '/close-trade/:tradeId', { params: { tradeId: ID_A }, body: { markOnly: true } });
        assert.equal(out.statusCode, 200);
        assert.equal(out.body.ok, true);
        assert.deepEqual(seen, { userId: 'u1', tradeId: ID_A, opts: { markOnly: true } });
    } finally { bot.closeTradeManually = origClose; }
    const src = fs.readFileSync(path.join(__dirname, '..', 'strategyBot.js'), 'utf8');
    const fn = src.slice(src.indexOf('async function closeTradeManually'), src.indexOf('async function evaluateIndicatorConditions'));
    assert.match(fn, /if \(!store\) \{\s*throw new Error\('Execution account is not connected/);
    assert.match(fn, /closeSource: 'marked_only', markedClosedOnly: true/);
    assert.match(fn, /Marked closed in Scanr only/);
});
