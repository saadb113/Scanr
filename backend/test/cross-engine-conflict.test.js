'use strict';

// DCA-03: one active engine per user + market + account. A DCA bot and a grid bot
// (or two grids: spot/classic) must not overlap on the same account+symbol because
// their exits would consume each other's net exchange position. Fakes only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { DcaBot, GridBot } = require('../models');
const dcaBot = require('../dcaBot');
const spotGrid = require('../spotGrid');
const gridBot = require('../gridBot');

function query(value) {
    return { select() { return this; }, lean: async () => value, then: (res, rej) => Promise.resolve(value).then(res, rej) };
}

test('DCA-03: DCA deploy is refused when an active grid (spot or classic) exists on the same account + symbol', async () => {
    const origDca = DcaBot.findOne; const origGrid = GridBot.findOne;
    let gridQueries = [];
    try {
        DcaBot.findOne = () => query(null);
        // No grid → DCA is allowed.
        GridBot.findOne = () => query(null);
        await dcaBot.assertNoConflict('u1', 'BTCUSDT', 'binance', 'demo:paper');
        // Active grid on same account+symbol → refused with the grid's name.
        gridQueries = [];
        GridBot.findOne = (q) => { gridQueries.push(q); return query({ _id: 'g1', name: 'My Grid' }); };
        await assert.rejects(() => dcaBot.assertNoConflict('u1', 'btcusdt', 'binance', 'demo:paper'), /active grid bot for BTCUSDT.*Stop or delete "My Grid"/);
        assert.equal(gridQueries.length, 1);
        assert.equal(gridQueries[0].userId, 'u1');
        assert.equal(gridQueries[0].exchangeAccount, 'demo:paper');
        assert.deepEqual(gridQueries[0].status.$in, ['starting', 'running', 'paused', 'error']);
    } finally { DcaBot.findOne = origDca; GridBot.findOne = origGrid; }
});

test('DCA-03: grid start/deploy is refused when an active DCA bot exists on the same account + symbol; classic grid also checks other grids', async () => {
    const origDca = DcaBot.findOne; const origGrid = GridBot.findOne;
    try {
        // spotGrid check: no grid clash, active DCA → refused.
        GridBot.findOne = () => query(null);
        DcaBot.findOne = () => query({ _id: 'd1', name: 'My DCA' });
        await assert.rejects(() => spotGrid.assertNoConflict('u1', 'BTCUSDT', 'demo:paper'), /active DCA bot for BTCUSDT.*Stop or delete "My DCA"/);
        await assert.rejects(() => gridBot.assertNoConflict('u1', 'BTCUSDT', 'demo:paper', 'g-new'), /active DCA bot for BTCUSDT/);

        // Classic grid check: another active grid on the same market+account → refused.
        GridBot.findOne = () => query({ _id: 'g1', name: 'Spot Grid Alpha' });
        DcaBot.findOne = () => query(null);
        await assert.rejects(() => gridBot.assertNoConflict('u1', 'BTCUSDT', 'demo:paper', 'g-new'), /active grid bot for BTCUSDT.*Spot Grid Alpha/);

        // Only the bot itself exists (same _id excluded by the query) → allowed.
        let seenFilter = null;
        DcaBot.findOne = () => query(null);
        GridBot.findOne = (q) => { seenFilter = q; return query(null); };
        await gridBot.assertNoConflict('u1', 'BTCUSDT', 'demo:paper', 'g-new');
        assert.deepEqual(seenFilter._id, { $ne: 'g-new' });
        assert.deepEqual(seenFilter.status.$in, ['starting', 'running', 'paused', 'error']);

        // A different account is not a clash in the query filter.
        await spotGrid.assertNoConflict('u1', 'BTCUSDT', 'binance:mainnet');
    } finally { DcaBot.findOne = origDca; GridBot.findOne = origGrid; }
});
