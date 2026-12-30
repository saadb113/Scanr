'use strict';

// BOT-07 / BOT-08 / BOT-09 / BOT-10
// Alert-only trade lifecycle, per-candle alert/entry dedupe, and branch priority.

const test = require('node:test');
const assert = require('node:assert/strict');
const models = require('../models');

function makeCandles(count = 400, offset = 0) {
    const candles = [];
    let price = 100;
    for (let i = 0; i < count; i++) {
        const open = price;
        const close = open + 0.05 + Math.sin(i / 9) * 0.2;
        candles.push({
            time: (i + offset) * 300000,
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

function chain(value) {
    const p = Promise.resolve(value);
    p.select = () => p;
    p.lean = () => p;
    p.sort = () => p;
    p.limit = () => p;
    return p;
}

const ALWAYS_TRUE = { type: 'RSI', params: { period: 14, condition: '>', value: 0 } };

const strategyWith = (ifBlocks, exitConditions = [], extra = {}) => ({
    _id: 'strategy-alert',
    name: 'Alert branch test',
    isActive: true,
    coins: ['BTCUSDT'],
    timeframe: '5m',
    maxTradesPerDay: 10,
    maxConcurrentPositions: 1,
    dailyDrawdownLimit: 0,
    maxDrawdownLimit: 0,
    blocks: { filters: [], ifBlocks, exitConditions },
    ...extra,
});

function matches(trade, q = {}) {
    for (const [key, expected] of Object.entries(q || {})) {
        if (key === 'conditionsMet.signalCandleTime') {
            if (trade.conditionsMet?.signalCandleTime !== expected) return false;
        } else if (key === 'conditionsMet.alertOnly') {
            if (expected && typeof expected === 'object' && '$ne' in expected) {
                if ((trade.conditionsMet?.alertOnly ?? null) === expected.$ne) return false;
            } else if ((trade.conditionsMet?.alertOnly ?? false) !== expected) return false;
        } else if (expected && typeof expected === 'object' && '$gte' in expected) {
            const value = trade[key] instanceof Date ? trade[key].getTime() : new Date(trade[key]).getTime();
            if (!(value >= new Date(expected.$gte).getTime())) return false;
        } else if (key === '_id' || key === 'strategyId' || key === 'userId' || key === 'symbol' || key === 'status') {
            if (String(trade[key]) !== String(expected)) return false;
        }
    }
    return true;
}

function installHarness({ strategy, trades = [] }) {
    const state = { trades, logs: [], updates: [], creates: 0 };
    const originals = {
        strategyFindById: models.Strategy.findById,
        tradeFind: models.BotTrade.find,
        tradeFindOne: models.BotTrade.findOne,
        tradeFindOneAndUpdate: models.BotTrade.findOneAndUpdate,
        tradeFindByIdAndUpdate: models.BotTrade.findByIdAndUpdate,
        tradeCount: models.BotTrade.countDocuments,
        tradeCreate: models.BotTrade.create,
        tradeUpdate: models.BotTrade.updateOne,
        storeFindOne: models.BybitStore.findOne,
        binanceStoreFindOne: models.BinanceStore.findOne,
        signalFind: models.ExternalSignal.find,
        logCreate: models.BotLog.create,
        logFind: models.BotLog.find,
        settingsFindOne: models.Settings.findOne,
    };

    models.Strategy.findById = () => chain(strategy);
    models.BotTrade.find = (q = {}) => chain(state.trades.filter((t) => matches(t, q)));
    models.BotTrade.findOne = (q = {}) => chain(state.trades.find((t) => matches(t, q)) || null);
    models.BotTrade.countDocuments = async (q = {}) => state.trades.filter((t) => matches(t, q)).length;
    models.BotTrade.create = async (doc) => {
        state.creates += 1;
        const trade = {
            _id: `trade${state.trades.length + 1}`,
            openedAt: new Date(),
            closedAt: null,
            status: 'open',
            ...doc,
        };
        state.trades.push(trade);
        return trade;
    };
    models.BotTrade.updateOne = async (filter, update) => {
        const trade = state.trades.find((t) => matches(t, filter));
        state.updates.push([filter, update]);
        if (!trade) return { acknowledged: true, modifiedCount: 0 };
        Object.assign(trade, update);
        return { acknowledged: true, modifiedCount: 1 };
    };
    models.BotTrade.findOneAndUpdate = async (filter, update) => {
        const trade = state.trades.find((t) => matches(t, filter));
        if (!trade) return null;
        Object.assign(trade, update);
        return { ...trade };
    };
    models.BotTrade.findByIdAndUpdate = (id, update) => {
        const trade = state.trades.find((t) => String(t._id) === String(id?._id || id));
        if (!trade) return chain(null);
        Object.assign(trade, update);
        return chain({ ...trade });
    };
    models.BybitStore.findOne = () => chain(null);
    models.BinanceStore.findOne = () => chain(null);
    models.ExternalSignal.find = () => chain([]);
    const BotLogQuery = () => {
        const q = chain([]);
        q.sort = () => chain([]);
        return q;
    };
    models.BotLog.find = BotLogQuery;
    models.BotLog.create = async (doc) => { state.logs.push(String(doc.message || '')); return doc; };
    models.Settings.findOne = () => chain(null);

    const restore = () => {
        models.Strategy.findById = originals.strategyFindById;
        models.BotTrade.find = originals.tradeFind;
        models.BotTrade.findOne = originals.tradeFindOne;
        models.BotTrade.findOneAndUpdate = originals.tradeFindOneAndUpdate;
        models.BotTrade.findByIdAndUpdate = originals.tradeFindByIdAndUpdate;
        models.BotTrade.countDocuments = originals.tradeCount;
        models.BotTrade.create = originals.tradeCreate;
        models.BotTrade.updateOne = originals.tradeUpdate;
        models.BybitStore.findOne = originals.storeFindOne;
        models.BinanceStore.findOne = originals.binanceStoreFindOne;
        models.ExternalSignal.find = originals.signalFind;
        models.BotLog.create = originals.logCreate;
        models.BotLog.find = originals.logFind;
        models.Settings.findOne = originals.settingsFindOne;
    };
    return { state, restore };
}

const { __test } = require('../strategyBot');
const USER = 'alert-user';

async function runScan(candles) {
    await __test.runScanCycle(USER, async () => candles);
}

function openAlertTrade(overrides = {}) {
    return {
        _id: 'alert-trade-1',
        userId: USER,
        strategyId: 'strategy-alert',
        symbol: 'BTCUSDT',
        side: 'LONG',
        entryPrice: 100,
        quantity: 0,
        status: 'open',
        openedAt: new Date(),
        conditionsMet: { alertOnly: true, signalCandleTime: 0 },
        ...overrides,
    };
}

test('BOT-10: pending position exits through a lower exit branch even when an entry branch above it also matches', async () => {
    const strategy = strategyWith([
        { type: 'if', conditions: [ALWAYS_TRUE], actions: [{ type: 'ENTER_LONG', params: {} }] },
        { type: 'if', conditions: [ALWAYS_TRUE], actions: [{ type: 'EXIT_POSITION', params: {} }] },
    ]);
    const trade = openAlertTrade();
    const { state, restore } = installHarness({ strategy, trades: [trade] });
    __test.bots.set(USER, { strategyId: 'strategy-alert', status: 'idle' });

    try {
        await runScan(makeCandles());
        assert.equal(state.creates, 0, 'no new trade may be opened while a position is pending');
        assert.equal(trade.status, 'closed', 'exit branch below the matching entry branch must close the position');
        assert.equal(trade.conditionsMet.exitReason, 'exit-action');
        assert.equal(trade.conditionsMet.closeSource, 'alert_only');
        assert.ok(state.logs.some((line) => line.includes('exit-action')));
    } finally {
        restore();
        __test.bots.delete(USER);
    }
});

test('BOT-10: findExitAction skips a matching entry branch and returns the exit branch', () => {
    const ind = { price: 100, rsi: 55, prevRsi: 50, macd: { hist: 1, macd: 1, signal: 0 }, atr: 1, trend1h: 'bullish', trend4h: 'bullish' };
    const ifBlocks = [
        { type: 'if', conditions: [ALWAYS_TRUE], actions: [{ type: 'ENTER_LONG', params: {} }] },
        { type: 'if', conditions: [ALWAYS_TRUE], actions: [{ type: 'EXIT_POSITION', params: {} }] },
    ];
    const exit = __test.findExitAction(ifBlocks, ind, 'bullish');
    assert.ok(exit, 'exit branch must be found below the entry branch');
    assert.ok(exit.block.actions.some((action) => action.type === 'EXIT_POSITION'));
});

test('BOT-10: a branch with no actionable action does not block a later actionable branch', async () => {
    const ifBlocks = [
        { type: 'if', conditions: [ALWAYS_TRUE], actions: [{ type: 'LOG_MESSAGE', params: { text: 'note only' } }] },
        { type: 'if', conditions: [ALWAYS_TRUE], actions: [{ type: 'ENTER_LONG', params: {} }] },
    ];
    const ind = { price: 100, rsi: 55, prevRsi: 50, macd: { hist: 1, macd: 1, signal: 0 }, atr: 1, trend1h: 'bullish', trend4h: 'bullish' };
    const branch = __test.findMatchingIfBranch(ifBlocks, { ...ind }, { filters: [], depth: 1 });
    assert.ok(branch, 'second actionable branch must be selected');
    assert.ok(branch.ifBlock.actions.some((action) => action.type === 'ENTER_LONG'));

    // And through the real scan cycle: the non-actionable branch above must not stop the alert entry.
    const strategy = strategyWith(ifBlocks);
    const { state, restore } = installHarness({ strategy });
    __test.bots.set(USER, { strategyId: 'strategy-alert', status: 'idle' });
    try {
        await runScan(makeCandles());
        assert.equal(state.creates, 1, 'actionable branch below a non-actionable match must still fire');
        assert.equal(state.trades[0].conditionsMet.alertOnly, true);
    } finally {
        restore();
        __test.bots.delete(USER);
    }
});

test('BOT-08: the same alert condition firing for 10 consecutive scans alerts exactly once', async () => {
    const strategy = strategyWith([
        { type: 'if', conditions: [ALWAYS_TRUE], actions: [{ type: 'ENTER_LONG', params: {} }] },
    ]);
    const candles = makeCandles();
    const { state, restore } = installHarness({ strategy });
    __test.bots.set(USER, { strategyId: 'strategy-alert', status: 'idle' });

    try {
        for (let scan = 0; scan < 10; scan++) {
            await runScan(candles);
        }
        assert.equal(state.creates, 1, 'ten scans on one candle must record exactly one alert entry');
        const alerts = state.logs.filter((line) => line.includes('→ alert-only'));
        assert.equal(alerts.length, 1, 'exactly one entry alert must be emitted');
        assert.equal(state.trades[0].status, 'open');
    } finally {
        restore();
        __test.bots.delete(USER);
    }
});

test('BOT-07/09: alert exit closes the trade once; same-candle re-entry is blocked; a new closed candle re-enters', async () => {
    // Entry AND exit conditions are always true: scan 1 enters, scan 2 exits.
    const strategy = strategyWith(
        [{ type: 'if', conditions: [ALWAYS_TRUE], actions: [{ type: 'ENTER_LONG', params: {} }] }],
        [ALWAYS_TRUE],
    );
    const candles = makeCandles();
    const { state, restore } = installHarness({ strategy });
    __test.bots.set(USER, { strategyId: 'strategy-alert', status: 'idle' });

    try {
        await runScan(candles); // entry
        assert.equal(state.trades.length, 1);
        const first = state.trades[0];
        assert.equal(first.status, 'open');
        assert.equal(first.conditionsMet.alertOnly, true);
        const signalCandle = first.conditionsMet.signalCandleTime;
        assert.equal(signalCandle, candles[candles.length - 2].time, 'last closed candle is recorded (open candle dropped)');

        await runScan(candles); // exit on the same candle
        assert.equal(first.status, 'closed', 'alert-only exit must close the BotTrade record');
        assert.equal(first.conditionsMet.closeSource, 'alert_only');
        assert.ok(Number.isFinite(first.exitPrice) && first.exitPrice > 0, 'exit price recorded');
        assert.ok(first.closedAt, 'closedAt recorded');
        assert.ok(state.logs.some((line) => line.includes('alert exit')), 'exit alert logged');

        // Same candle still true: must NOT re-enter/re-alert.
        await runScan(candles);
        assert.equal(state.trades.length, 1, 'no re-entry on the same closed candle after a close');
        assert.ok(state.logs.some((line) => line.includes('already signalled on this candle')));

        // Next closed candle with the condition still true: entry allowed again.
        const nextCandles = makeCandles(400, 1); // shift every timestamp by one 5m candle
        await runScan(nextCandles);
        assert.equal(state.trades.length, 2, 'a new closed candle allows a fresh entry');
        assert.equal(state.trades[1].conditionsMet.signalCandleTime, nextCandles[nextCandles.length - 2].time);
    } finally {
        restore();
        __test.bots.delete(USER);
    }
});

test('BOT-07: closing an alert-only trade manually needs no exchange account and places no order', async () => {
    const trade = openAlertTrade();
    const strategy = strategyWith([]);
    const { state, restore } = installHarness({ strategy, trades: [trade] });
    const originalFetch = global.fetch;
    global.fetch = async () => ({ ok: true, json: async () => ({ price: '123.45' }) });

    try {
        const { closeTradeManually } = require('../strategyBot');
        const updated = await closeTradeManually(USER, trade._id);
        assert.equal(updated.status, 'closed');
        assert.equal(updated.exitPrice, 123.45);
        assert.equal(updated.conditionsMet.closeSource, 'alert_only');
        assert.equal(updated.conditionsMet.manuallyClosed, true);
        assert.equal(state.trades[0].status, 'closed');
    } finally {
        global.fetch = originalFetch;
        restore();
    }
});

test('BOT-07: exchange reconciliation and exchange-close checks skip alert-only trades', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const src = fs.readFileSync(path.join(__dirname, '..', 'strategyBot.js'), 'utf8');
    const matchesAlertFilter = src.match(/'conditionsMet\.alertOnly': \{ \$ne: true \}/g) || [];
    assert.ok(matchesAlertFilter.length >= 2, 'checkClosedTrades and _reconcileOpenTradesNow must exclude alert-only trades');
});
