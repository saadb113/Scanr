'use strict';

// BOT-20: drawdown guards include unrealised PnL of open bot positions and the
// daily trade/drawdown guards are re-evaluated before every entry from the ledger.
const test = require('node:test');
const assert = require('node:assert/strict');
const models = require('../models');
const bot = require('../strategyBot');
const { __test } = bot;
const demoBroker = require('../demo_broker');
const binance = require('../binance');

const USER = 'guard-user';

function chain(value) {
    const p = Promise.resolve(value);
    p.select = () => p;
    p.lean = () => p;
    p.sort = () => p;
    p.limit = () => p;
    return p;
}

function makeCandles(count = 400) {
    const candles = [];
    let price = 100;
    for (let i = 0; i < count; i++) {
        const open = price;
        const close = open + 0.05 + Math.sin(i / 9) * 0.2;
        candles.push({ time: i * 300000, open, high: Math.max(open, close) + 0.4, low: Math.min(open, close) - 0.4, close, volume: 1000 });
        price = close;
    }
    return candles;
}

const ALWAYS_TRUE = { type: 'RSI', params: { period: 14, condition: '>', value: 0 } };
const ENTER_BLOCK = {
    type: 'ENTER_POSITION',
    params: { direction: 'long', sizeType: 'fixed_usdt', sizeValue: 100, leverage: 1, stopMode: 'percent', slPct: 5, tpMode: 'rr', tpRr: 2 },
};

const guardStrategy = (extra = {}) => ({
    _id: 'strategy-guard', userId: USER, name: 'Guard test', isActive: true,
    coins: ['BTCUSDT'], timeframe: '5m', maxTradesPerDay: 10, maxConcurrentPositions: 1,
    dailyDrawdownLimit: 0, maxDrawdownLimit: 0, exchangeAccount: 'demo:paper', assetClass: 'crypto',
    blocks: { filters: [], ifBlocks: [{ type: 'if', conditions: [ALWAYS_TRUE], actions: [ENTER_BLOCK] }], exitConditions: [] },
    ...extra,
});

function toMs(v) { return v instanceof Date ? v.getTime() : new Date(v).getTime(); }

function matches(trade, q = {}) {
    for (const [key, expected] of Object.entries(q || {})) {
        const actual = key === 'conditionsMet.alertOnly' ? trade.conditionsMet?.alertOnly
            : key === 'conditionsMet.signalCandleTime' ? trade.conditionsMet?.signalCandleTime
                : trade[key];
        if (expected && typeof expected === 'object' && !(expected instanceof Date)) {
            if ('$ne' in expected && actual === expected.$ne) return false;
            if ('$in' in expected && !expected.$in.includes(actual)) return false;
            if ('$gte' in expected && !(actual && toMs(actual) >= toMs(expected.$gte))) return false;
            continue;
        }
        if (String(actual ?? '') !== String(expected ?? '')) return false;
    }
    return true;
}

function installHarness({ strategy, trades = [], livePositions = [] }) {
    const state = { trades, logs: [], openCalls: 0 };
    const originals = {
        strategyFindById: models.Strategy.findById, strategyUpdateOne: models.Strategy.updateOne,
        tradeFind: models.BotTrade.find, tradeFindOne: models.BotTrade.findOne,
        tradeFindOneAndUpdate: models.BotTrade.findOneAndUpdate, tradeFindByIdAndUpdate: models.BotTrade.findByIdAndUpdate,
        tradeCount: models.BotTrade.countDocuments, tradeCreate: models.BotTrade.create, tradeUpdate: models.BotTrade.updateOne,
        demoExists: models.DemoAccount.exists, binanceFind: models.BinanceStore.findOne, bybitFind: models.BybitStore.findOne,
        signalFind: models.ExternalSignal.find, logCreate: models.BotLog.create, logFind: models.BotLog.find,
        settingsFind: models.Settings.findOne,
        accountSummary: demoBroker.accountSummary, getPrice: demoBroker.getPrice, openBotPosition: demoBroker.openBotPosition,
        findBotPositionByClientId: demoBroker.findBotPositionByClientId, closePosition: demoBroker.closePosition,
        listPositionsForBot: demoBroker.listPositionsForBot, getActualClose: demoBroker.getActualClose,
        getExchangeFilters: binance.getExchangeFilters,
    };
    models.Strategy.findById = () => chain(strategy);
    models.Strategy.updateOne = async () => ({ acknowledged: true });
    models.BotTrade.find = (q = {}) => chain(state.trades.filter((t) => matches(t, q)));
    models.BotTrade.findOne = (q = {}) => chain(state.trades.find((t) => matches(t, q)) || null);
    models.BotTrade.countDocuments = async (q = {}) => state.trades.filter((t) => matches(t, q)).length;
    models.BotTrade.create = async (doc) => {
        const trade = { _id: `trade${state.trades.length + 1}`, openedAt: new Date(), closedAt: null, status: 'open', ...doc };
        state.trades.push(trade);
        return trade;
    };
    models.BotTrade.updateOne = async (filter, update) => {
        const trade = state.trades.find((t) => matches(t, filter));
        if (!trade) return { acknowledged: true, modifiedCount: 0 };
        Object.assign(trade, update.$set || update);
        return { acknowledged: true, modifiedCount: 1 };
    };
    models.BotTrade.findOneAndUpdate = async (filter, update) => {
        const trade = state.trades.find((t) => matches(t, filter));
        if (!trade) return null;
        Object.assign(trade, update.$set || update);
        return { ...trade };
    };
    models.BotTrade.findByIdAndUpdate = (id, update) => {
        const trade = state.trades.find((t) => String(t._id) === String(id?._id || id));
        if (trade) Object.assign(trade, update.$set || update);
        return chain(trade ? { ...trade } : null);
    };
    models.DemoAccount.exists = async () => ({ _id: 'demo-account' });
    models.BinanceStore.findOne = () => chain(null);
    models.BybitStore.findOne = () => chain(null);
    models.ExternalSignal.find = () => chain([]);
    models.BotLog.find = () => chain([]);
    models.BotLog.create = async (doc) => { state.logs.push(String(doc.message || '')); return doc; };
    models.Settings.findOne = () => chain(null);
    demoBroker.accountSummary = async () => ({ equity: 10000, balance: 10000, marginAvailable: 5000 });
    demoBroker.getPrice = async () => 100;
    demoBroker.listPositionsForBot = async () => livePositions.map((p) => ({ ...p }));
    demoBroker.getActualClose = async () => null;
    demoBroker.findBotPositionByClientId = async () => null;
    demoBroker.closePosition = async () => ({ orderId: 'DM-close', qty: 1, price: 100, pnl: 0, closedAt: new Date() });
    demoBroker.openBotPosition = async (userId, opts) => {
        state.openCalls += 1;
        return { orderId: `DM-${state.openCalls}`, tradeId: `DM-${state.openCalls}`, qty: opts.qty, entryPrice: 100, sl: opts.sl || 0, tp: opts.tp || 0, leverage: opts.leverage };
    };
    binance.getExchangeFilters = async () => ({ stepSize: 0.001, minQty: 0.001, tickSize: 0.1, minNotional: 5 });
    return {
        state, livePositions,
        restore() {
            models.Strategy.findById = originals.strategyFindById; models.Strategy.updateOne = originals.strategyUpdateOne;
            models.BotTrade.find = originals.tradeFind; models.BotTrade.findOne = originals.tradeFindOne;
            models.BotTrade.findOneAndUpdate = originals.tradeFindOneAndUpdate; models.BotTrade.findByIdAndUpdate = originals.tradeFindByIdAndUpdate;
            models.BotTrade.countDocuments = originals.tradeCount; models.BotTrade.create = originals.tradeCreate; models.BotTrade.updateOne = originals.tradeUpdate;
            models.DemoAccount.exists = originals.demoExists; models.BinanceStore.findOne = originals.binanceFind; models.BybitStore.findOne = originals.bybitFind;
            models.ExternalSignal.find = originals.signalFind; models.BotLog.create = originals.logCreate; models.BotLog.find = originals.logFind;
            models.Settings.findOne = originals.settingsFind;
            demoBroker.accountSummary = originals.accountSummary; demoBroker.getPrice = originals.getPrice;
            demoBroker.openBotPosition = originals.openBotPosition; demoBroker.findBotPositionByClientId = originals.findBotPositionByClientId;
            demoBroker.closePosition = originals.closePosition; demoBroker.listPositionsForBot = originals.listPositionsForBot;
            demoBroker.getActualClose = originals.getActualClose; binance.getExchangeFilters = originals.getExchangeFilters;
        },
    };
}

const openTrade = (over = {}) => ({
    _id: 'open-1', userId: USER, strategyId: 'strategy-guard', exchange: 'demo', symbol: 'BTCUSDT', side: 'LONG',
    entryPrice: 100, quantity: 1, units: 0, assetClass: 'crypto', leverage: 1, status: 'open',
    openedAt: new Date(), closedAt: null, conditionsMet: { entryOrderId: 'DM-1' }, ...over,
});
const livePosition = (unrealisedPnl, symbol = 'BTCUSDT') => ({
    symbol, side: 'Buy', size: 1, entryPrice: 100, markPrice: 100 + unrealisedPnl, unrealisedPnl, unrealizedPnl: unrealisedPnl,
});

test('BOT-20: unrealised loss on an open position beyond the daily limit stops the bot and blocks new entries', async () => {
    const strategy = guardStrategy({ dailyDrawdownLimit: 50, maxConcurrentPositions: 2 });
    const h = installHarness({ strategy, trades: [openTrade()], livePositions: [livePosition(-80)] });
    __test.bots.set(USER, { strategyId: 'strategy-guard', status: 'idle' });
    try {
        await __test.runScanCycle(USER, async () => makeCandles());
        assert.equal(__test.bots.has(USER), false, 'bot stopped by the daily drawdown guard');
        assert.ok(h.state.logs.some((l) => l.includes('Daily drawdown reached: -$80.00') && l.includes('open $-80.00')), `expected daily drawdown log: ${h.state.logs.filter((l) => /drawdown/i.test(l)).join(' | ')}`);
        assert.equal(h.state.openCalls, 0, 'no new entry placed');
        assert.equal(h.state.trades.length, 1, 'no trade record added');
        assert.ok(h.state.logs.some((l) => l.includes('Bot stopped')));
    } finally {
        h.restore();
        __test.bots.delete(USER);
    }
});

test('BOT-20: realised losses today plus unrealised loss combine toward the daily limit; open profit offsets the daily total', async () => {
    const closed = openTrade({ _id: 'closed-1', status: 'closed', pnl: -30, closedAt: new Date(), conditionsMet: { entryOrderId: 'DM-0' } });
    // realised -30 + open -25 = -55 ≥ 50 → stopped.
    let h = installHarness({ strategy: guardStrategy({ dailyDrawdownLimit: 50, maxConcurrentPositions: 2 }), trades: [closed, openTrade()], livePositions: [livePosition(-25)] });
    __test.bots.set(USER, { strategyId: 'strategy-guard', status: 'idle' });
    try {
        await __test.runScanCycle(USER, async () => makeCandles());
        assert.equal(__test.bots.has(USER), false, 'combined realised + unrealised breach stops the bot');
        assert.ok(h.state.logs.some((l) => l.includes('realised $-30.00, open $-25.00')));
    } finally {
        h.restore();
        __test.bots.delete(USER);
    }

    // realised -30 but open +40 → today net +10 → stays running.
    h = installHarness({ strategy: guardStrategy({ dailyDrawdownLimit: 50, maxConcurrentPositions: 2 }), trades: [closed, openTrade()], livePositions: [livePosition(40)] });
    __test.bots.set(USER, { strategyId: 'strategy-guard', status: 'idle' });
    try {
        await __test.runScanCycle(USER, async () => makeCandles());
        assert.equal(__test.bots.has(USER), true, 'open profit keeps the daily total above the limit');
        assert.equal(h.state.logs.some((l) => l.includes('Daily drawdown reached')), false);
    } finally {
        h.restore();
        __test.bots.delete(USER);
    }
});

test('BOT-20: max drawdown for the deployment run includes the open unrealised loss', async () => {
    const strategy = guardStrategy({ maxDrawdownLimit: 50, dailyDrawdownLimit: 0, maxConcurrentPositions: 2, runStartedAt: new Date(0) });
    const closed = openTrade({ _id: 'closed-1', status: 'closed', pnl: -20, closedAt: new Date(), conditionsMet: { entryOrderId: 'DM-0' } });
    const h = installHarness({ strategy, trades: [closed, openTrade()], livePositions: [livePosition(-40)] });
    __test.bots.set(USER, { strategyId: 'strategy-guard', status: 'idle' });
    try {
        await __test.runScanCycle(USER, async () => makeCandles());
        assert.equal(__test.bots.has(USER), false, 'stopped by max drawdown including open loss');
        assert.ok(h.state.logs.some((l) => l.includes('Max drawdown reached for this deployment: $60.00 / $50') && l.includes('incl. $40.00 open loss')),
            `expected max drawdown log: ${h.state.logs.filter((l) => /drawdown/i.test(l)).join(' | ')}`);
        assert.equal(h.state.openCalls, 0);
    } finally {
        h.restore();
        __test.bots.delete(USER);
    }
});

test('BOT-20: max trades per day is enforced before every entry in the same scan (durable BotTrade ledger)', async () => {
    const strategy = guardStrategy({ maxTradesPerDay: 1, maxConcurrentPositions: 3, coins: ['BTCUSDT', 'ETHUSDT'] });
    const h = installHarness({ strategy, trades: [], livePositions: [] });
    __test.bots.set(USER, { strategyId: 'strategy-guard', status: 'idle' });
    try {
        await __test.runScanCycle(USER, async () => makeCandles());
        assert.equal(h.state.openCalls, 1, 'only one entry in the whole scan');
        assert.equal(h.state.trades.length, 1, 'the second symbol was blocked by the re-checked daily limit');
        assert.ok(h.state.trades[0].conditionsMet?.clientOrderId, 'the entry was recorded in the ledger before the order');
        assert.ok(h.state.logs.some((l) => l.includes('Max trades reached: 1/1')), 'max-trades reached is logged by the per-entry guard');
        assert.ok(h.state.logs.some((l) => l.includes('resets 00:00 UTC+5')), 'daily reset timezone is stated in the log');

        // Next scan starts with the ledger already at the limit → no entry at all.
        h.state.openCalls = 0;
        __test.bots.set(USER, { strategyId: 'strategy-guard', status: 'idle' });
        await __test.runScanCycle(USER, async () => makeCandles());
        assert.equal(h.state.openCalls, 0, 'ledger already at the limit blocks every entry');
    } finally {
        h.restore();
        __test.bots.delete(USER);
    }
});
