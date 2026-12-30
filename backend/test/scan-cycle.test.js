'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const utils = require('../utils/indicators');
const models = require('../models');

function makeCandles(count = 400) {
    const candles = [];
    let price = 100;
    for (let i = 0; i < count; i++) {
        const open = price;
        const close = open + 0.05 + Math.sin(i / 9) * 0.2;
        candles.push({
            time: i * 300000,
            open,
            high: Math.max(open, close) + 0.4,
            low: Math.min(open, close) - 0.4,
            close,
            volume: 1000 + (i % 20) * 10,
        });
        price = close;
    }
    return candles;
}

const candles = makeCandles();
utils.fetchCandles = async () => candles;
const { __test } = require('../strategyBot');

const strategyWith = (ifBlocks, exitConditions = []) => ({
    _id: 'strategy1',
    name: 'Scan cycle test',
    isActive: true,
    coins: ['BTCUSDT'],
    timeframe: '5m',
    maxTradesPerDay: 3,
    dailyDrawdownLimit: 50,
    blocks: { filters: [], ifBlocks, exitConditions },
});

function installMocks({ strategy, openPosition = null, tradesToday = 0 }) {
    const originals = {
        strategyFindById: models.Strategy.findById,
        tradeFind: models.BotTrade.find,
        tradeFindOne: models.BotTrade.findOne,
        tradeCount: models.BotTrade.countDocuments,
        tradeCreate: models.BotTrade.create,
        tradeUpdate: models.BotTrade.updateOne,
        storeFindOne: models.BybitStore.findOne,
        binanceStoreFindOne: models.BinanceStore.findOne,
        signalFind: models.ExternalSignal.find,
        logCreate: models.BotLog.create,
        settingsFindOne: models.Settings.findOne,
    };
    const captured = { logs: [], trades: [], updates: [] };

    models.Strategy.findById = () => ({ lean: async () => strategy });
    const emptyTradeQuery = {
        lean: async () => [],
        select: () => emptyTradeQuery,
        sort: () => emptyTradeQuery,
        limit: () => emptyTradeQuery,
    };
    models.BotTrade.find = () => emptyTradeQuery;
    models.BotTrade.findOne = async () => openPosition;
    models.BotTrade.countDocuments = async () => tradesToday;
    models.BotTrade.create = async (doc) => { captured.trades.push(doc); return doc; };
    models.BotTrade.updateOne = async (...args) => { captured.updates.push(args); return { acknowledged: true }; };
    models.BybitStore.findOne = () => ({ lean: async () => null });
    models.BinanceStore.findOne = () => ({ lean: async () => null });
    models.ExternalSignal.find = () => ({
        sort: () => ({ limit: () => ({ lean: async () => [] }) }),
    });
    models.BotLog.create = async (doc) => { captured.logs.push(String(doc.message || '')); return doc; };
    models.Settings.findOne = () => ({ lean: async () => null });

    const restore = () => {
        models.Strategy.findById = originals.strategyFindById;
        models.BotTrade.find = originals.tradeFind;
        models.BotTrade.findOne = originals.tradeFindOne;
        models.BotTrade.countDocuments = originals.tradeCount;
        models.BotTrade.create = originals.tradeCreate;
        models.BotTrade.updateOne = originals.tradeUpdate;
        models.BybitStore.findOne = originals.storeFindOne;
        models.BinanceStore.findOne = originals.binanceStoreFindOne;
        models.ExternalSignal.find = originals.signalFind;
        models.BotLog.create = originals.logCreate;
        models.Settings.findOne = originals.settingsFindOne;
    };

    return { captured, restore };
}

test('the real scan cycle evaluates an entry rule and stays alert-only without exchange keys', async () => {
    const strategy = strategyWith([{
        type: 'if',
        conditions: [{ type: 'RSI', params: { period: 14, condition: '>', value: 0 } }],
        actions: [{ type: 'ENTER_LONG', params: {} }],
    }]);
    const { captured, restore } = installMocks({ strategy });
    __test.bots.set('scan-user-1', { strategyId: 'strategy1', status: 'idle' });

    try {
        await __test.runScanCycle('scan-user-1', async () => candles);
        // BOT-07/08: alert-only entries are now recorded as simulated BotTrades
        // so they can be closed by exits and deduplicated per candle. No
        // exchange order is ever placed.
        assert.equal(captured.trades.length, 1, 'alert-only scan should record one simulated BotTrade');
        assert.equal(captured.trades[0].conditionsMet.alertOnly, true);
        assert.equal(captured.trades[0].status, 'open');
        assert.equal(captured.updates.length, 0, 'alert-only scan must not touch exchange trades');
        assert.ok(captured.logs.some((line) => line.includes('alert-only')), 'entry should be logged as alert-only');
        assert.equal(__test.bots.get('scan-user-1').status, 'idle');
    } finally {
        restore();
        __test.bots.delete('scan-user-1');
    }
});

test('the real scan cycle closes through an EXIT_POSITION action', async () => {
    const strategy = strategyWith([{
        type: 'if',
        conditions: [{ type: 'RSI', params: { period: 14, condition: '>', value: 0 } }],
        actions: [{ type: 'EXIT_POSITION', params: {} }],
    }]);
    const openPosition = {
        _id: 'trade1', symbol: 'BTCUSDT', side: 'LONG', entryPrice: 100, quantity: 1,
        status: 'open',
    };
    const { captured, restore } = installMocks({ strategy, openPosition });
    __test.bots.set('scan-user-2', { strategyId: 'strategy1', status: 'idle' });

    try {
        await __test.runScanCycle('scan-user-2', async () => candles);
        assert.ok(captured.logs.some((line) => line.includes('exit-action')), 'exit action should be logged');
        assert.equal(captured.trades.length, 0, 'exit must not create a new trade');
        // BOT-07: the alert-only exit closes the recorded trade in Scanr, with
        // no exchange order (store is null here).
        assert.equal(captured.updates.length, 1, 'alert-only exit must close the recorded BotTrade');
        const [filter, update] = captured.updates[0];
        assert.equal(filter._id, 'trade1');
        assert.equal(update.status, 'closed');
        assert.equal(update.conditionsMet.closeSource, 'alert_only');
        assert.ok(Number.isFinite(update.exitPrice) && update.exitPrice > 0);
    } finally {
        restore();
        __test.bots.delete('scan-user-2');
    }
});

test('max trades per day blocks a new entry before scanning', async () => {
    const strategy = strategyWith([{
        type: 'if',
        conditions: [{ type: 'RSI', params: { period: 14, condition: '>', value: 0 } }],
        actions: [{ type: 'ENTER_LONG', params: {} }],
    }]);
    strategy.maxTradesPerDay = 1;
    const { captured, restore } = installMocks({ strategy, tradesToday: 1 });
    __test.bots.set('scan-user-4', { strategyId: 'strategy1', status: 'idle' });

    try {
        await __test.runScanCycle('scan-user-4', async () => candles);
        assert.ok(captured.logs.some((line) => line.includes('Max trades reached')), 'daily guard should log');
        assert.equal(captured.logs.some((line) => line.includes('→ alert-only')), false, 'daily guard must block the entry');
        assert.equal(captured.trades.length, 0);
    } finally {
        restore();
        __test.bots.delete('scan-user-4');
    }
});

test('an exit-only branch does nothing while flat and sends no alert', async () => {
    const strategy = strategyWith([{
        type: 'if',
        conditions: [{ type: 'RSI', params: { period: 14, condition: '>', value: 0 } }],
        actions: [{ type: 'EXIT_POSITION', params: {} }],
    }]);
    const { captured, restore } = installMocks({ strategy });
    __test.bots.set('scan-user-3', { strategyId: 'strategy1', status: 'idle' });

    try {
        await __test.runScanCycle('scan-user-3', async () => candles);
        assert.ok(captured.logs.some((line) => line.includes('no position is open')), 'flat exit should be a no-op');
        assert.equal(captured.logs.some((line) => line.includes('→ alert-only')), false, 'flat exit must not alert');
        assert.equal(captured.trades.length, 0);
    } finally {
        restore();
        __test.bots.delete('scan-user-3');
    }
});

test('pollCandle scans on every interval tick even when no new candle has closed', async () => {
    const strategy = strategyWith([{
        type: 'if',
        conditions: [{ type: 'RSI', params: { period: 14, condition: '>', value: 0 } }],
        actions: [{ type: 'ENTER_LONG', params: {} }],
    }]);
    strategy.scanInterval = 60;
    const { captured, restore } = installMocks({ strategy });
    const originalFetch = global.fetch;
    global.fetch = async () => ({
        ok: true,
        json: async () => candles.map((c) => [c.time, String(c.open), String(c.high), String(c.low), String(c.close), String(c.volume)]),
    });
    const latestTs = candles[candles.length - 1].time;
    const bot = {
        strategyId: 'strategy1', status: 'idle', paused: false, pollBusy: false,
        lastScan: null, lastCandleTs: { '5m': latestTs }, lastSignalScan: 0,
    };
    __test.bots.set('poll-user-1', bot);

    try {
        await __test.pollCandle('poll-user-1');
        assert.ok(bot.lastScan, 'a poll without a new candle must still run a scan and stamp lastScan');
        assert.ok(captured.logs.some((line) => line.includes('check every 60s')), 'scan must run with the configured interval');
        assert.equal(captured.logs.some((line) => line.includes('New 5m candle detected')), false, 'no candle close should not be reported');
        assert.equal(bot.status, 'idle');
        assert.equal(bot.pollBusy, false);
    } finally {
        global.fetch = originalFetch;
        restore();
        __test.bots.delete('poll-user-1');
    }
});
