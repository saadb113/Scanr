'use strict';

// DCA-22: bots are polled concurrently with a per-bot timeout, so one slow bot
// never stalls the others (and a timed-out poll is not doubled while in flight).
const test = require('node:test');
const assert = require('node:assert/strict');
const { DcaBot, DcaDeal, BotLog } = require('../models');
const dcaBot = require('../dcaBot');

const QUERY = (value) => { const q = { lean: async () => value, sort: () => q, select: () => q, then: (res, rej) => Promise.resolve(value).then(res, rej), catch: (rej) => Promise.resolve(value).catch(rej) }; return q; };

const bot = (id, symbol) => ({
    _id: id, userId: 'u1', name: id, symbol, venue: 'binance', exchangeAccount: 'demo:paper', direction: 'long', status: 'running',
    baseOrderSize: 100, safetyOrderSize: 50, safetyOrderSizeScale: 1.5, maxSafetyOrders: 0, priceDeviationPct: 1, priceDeviationScale: 1, takeProfitPct: 1, stopLossPct: 0,
    cooldownAfterCloseMinutes: 0, leverage: 1, entryTrigger: 'immediate', closedDeals: 0, realizedPnl: 0, feesPaid: 0,
});

test('DCA-22: a slow bot does not stall the others, the poll is bounded by the timeout and the slow slot is not doubled', async () => {
    const orig = {
        botFind: DcaBot.find, botUpdateOne: DcaBot.updateOne, dealDistinct: DcaDeal.distinct, dealFindOne: DcaDeal.findOne,
        logCreate: BotLog.create,
    };
    const logs = [];
    const bots = [bot('slow1', 'SLOWUSDT'), bot('fast1', 'FASTUSDT')];
    DcaBot.find = (q = {}) => QUERY(bots.filter((b) => (!q.status || q.status.$in.includes(b.status)) && (!q.userId || b.userId === q.userId)));
    DcaBot.updateOne = async () => ({ modifiedCount: 1 });
    DcaDeal.distinct = async () => [];
    DcaDeal.findOne = () => QUERY(null);
    BotLog.create = async (doc) => { logs.push(doc); return doc; };
    let slowCalls = 0;
    let fastCalls = 0;
    let fastDone = false;
    const slowBroker = new Proxy({}, { get: () => () => { slowCalls += 1; return new Promise(() => {}); } }); // never settles
    const fastBroker = {
        async getFilters() { fastCalls += 1; fastDone = true; throw new Error('fast venue rejected'); },
        async getPrice() { return 100; },
    };
    dcaBot.setBrokerFactory((b) => (b.symbol === 'SLOWUSDT' ? slowBroker : fastBroker));
    process.env.DCA_POLL_TIMEOUT_MS = '150';
    dcaBot.__test.activeBots.clear();
    try {
        const t0 = Date.now();
        await dcaBot.pollAll({ userId: 'u1' });
        const elapsed = Date.now() - t0;
        assert.ok(elapsed < 1500, `pollAll must return after the per-bot timeout, took ${elapsed}ms`);
        assert.equal(fastDone, true, 'the fast bot was polled while the slow bot was still hanging');
        assert.ok(fastCalls >= 1, 'fast broker was called');
        assert.ok(slowCalls >= 1, 'slow bot poll started');
        assert.ok(logs.some((l) => /taking longer than/.test(String(l.message)) && /other bots keep running/.test(String(l.message))), 'slow poll is logged');
        assert.equal(dcaBot.__test.activeBots.has('slow1'), true, 'in-flight slot stays held until the slow poll really settles');
        assert.equal(dcaBot.__test.activeBots.has('fast1'), false, 'fast bot slot released');

        // Next tick: the fast bot polls again, the still-hanging slow bot is skipped (never doubled).
        const slowBefore = slowCalls;
        const fastBefore = fastCalls;
        await dcaBot.pollAll({ userId: 'u1' });
        assert.ok(fastCalls > fastBefore, 'fast bot polled again on the next tick');
        assert.equal(slowCalls, slowBefore, 'the hanging slow bot was not started a second time');

        // A separate healthy bot is not affected at all by the stuck one.
        assert.equal(dcaBot.__test.dcaPollTimeoutMs(), 150);
    } finally {
        dcaBot.__test.activeBots.clear();
        delete process.env.DCA_POLL_TIMEOUT_MS;
        dcaBot.setBrokerFactory(null);
        DcaBot.find = orig.botFind; DcaBot.updateOne = orig.botUpdateOne; DcaDeal.distinct = orig.dealDistinct;
        DcaDeal.findOne = orig.dealFindOne; BotLog.create = orig.logCreate;
    }
});
