'use strict';

// BOT-01: BotTrade is written (pending) BEFORE the exchange order and updated with the fill.
// BOT-02: deterministic client order id; a filled-then-timed-out order is adopted on retry, never re-placed.
// BOT-03: protection and closes are scoped to the bot's own quantity/trade/leg and recorded order ids.
const test = require('node:test');
const assert = require('node:assert/strict');
const models = require('../models');
const bot = require('../strategyBot');
const { __test } = bot;
const demoBroker = require('../demo_broker');
const binance = require('../binance');
const oanda = require('../oanda');

function chain(value) {
    const p = Promise.resolve(value);
    p.select = () => p;
    p.lean = () => p;
    p.sort = () => p;
    p.limit = () => p;
    return p;
}

function makeCandles(count = 400, offset = 0) {
    const candles = [];
    let price = 100;
    for (let i = 0; i < count; i++) {
        const open = price;
        const close = open + 0.05 + Math.sin(i / 9) * 0.2;
        candles.push({ time: (i + offset) * 300000, open, high: Math.max(open, close) + 0.4, low: Math.min(open, close) - 0.4, close, volume: 1000 });
        price = close;
    }
    return candles;
}

const ALWAYS_TRUE = { type: 'RSI', params: { period: 14, condition: '>', value: 0 } };
const ENTER_BLOCK = {
    type: 'ENTER_POSITION',
    params: { direction: 'long', sizeType: 'fixed_usdt', sizeValue: 100, leverage: 1, stopMode: 'percent', slPct: 5, tpMode: 'rr', tpRr: 2 },
};
const SL_BLOCK = { type: 'STOP_LOSS', params: { type: 'points', value: 5 } };
const TP_BLOCK = { type: 'TAKE_PROFIT', params: { type: 'points', value: 10 } };

const liveStrategy = (ifBlocks, extra = {}) => ({
    _id: 'strategy-live', userId: 'live-user', name: 'Live entry test', isActive: true,
    coins: ['BTCUSDT'], timeframe: '5m', maxTradesPerDay: 10, maxConcurrentPositions: 1,
    dailyDrawdownLimit: 0, maxDrawdownLimit: 0, exchangeAccount: 'demo:paper', assetClass: 'crypto',
    blocks: { filters: [], ifBlocks, exitConditions: [] }, ...extra,
});

function matches(trade, q = {}) {
    for (const [key, expected] of Object.entries(q || {})) {
        if (key === 'conditionsMet.signalCandleTime') {
            if (trade.conditionsMet?.signalCandleTime !== expected) return false;
        } else if (key === 'conditionsMet.alertOnly') {
            if (expected && typeof expected === 'object' && '$ne' in expected) {
                if ((trade.conditionsMet?.alertOnly ?? null) === expected.$ne) return false;
            }
        } else if (key === '_id' || key === 'strategyId' || key === 'userId' || key === 'symbol' || key === 'status' || key === 'exchange') {
            if (String(trade[key]) !== String(expected)) return false;
        }
    }
    return true;
}

function installLiveHarness({ strategy, trades = [] }) {
    const state = { trades, logs: [], creates: 0 };
    const originals = {
        strategyFind: models.Strategy.findById,
        tradeFind: models.BotTrade.find,
        tradeFindOne: models.BotTrade.findOne,
        tradeFindOneAndUpdate: models.BotTrade.findOneAndUpdate,
        tradeFindByIdAndUpdate: models.BotTrade.findByIdAndUpdate,
        tradeCount: models.BotTrade.countDocuments,
        tradeCreate: models.BotTrade.create,
        tradeUpdate: models.BotTrade.updateOne,
        demoExists: models.DemoAccount.exists,
        binanceFind: models.BinanceStore.findOne,
        bybitFind: models.BybitStore.findOne,
        signalFind: models.ExternalSignal.find,
        logCreate: models.BotLog.create,
        logFind: models.BotLog.find,
        settingsFind: models.Settings.findOne,
        accountSummary: demoBroker.accountSummary,
        getPrice: demoBroker.getPrice,
        openBotPosition: demoBroker.openBotPosition,
        findBotPositionByClientId: demoBroker.findBotPositionByClientId,
        closePosition: demoBroker.closePosition,
        listPositionsForBot: demoBroker.listPositionsForBot,
        getActualClose: demoBroker.getActualClose,
        getExchangeFilters: binance.getExchangeFilters,
    };

    models.Strategy.findById = () => chain(strategy);
    models.BotTrade.find = (q = {}) => chain(state.trades.filter((t) => matches(t, q)));
    models.BotTrade.findOne = (q = {}) => chain(state.trades.find((t) => matches(t, q)) || null);
    models.BotTrade.countDocuments = async () => 0;
    models.BotTrade.create = async (doc) => {
        state.creates += 1;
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
    demoBroker.listPositionsForBot = async () => [];
    demoBroker.getActualClose = async () => null;
    demoBroker.findBotPositionByClientId = async () => null;
    demoBroker.closePosition = async () => ({ orderId: 'DM-close', qty: 1, price: 105, pnl: 5, closedAt: new Date() });
    binance.getExchangeFilters = async () => ({ stepSize: 0.001, minQty: 0.001, tickSize: 0.1, minNotional: 5 });

    const restore = () => {
        models.Strategy.findById = originals.strategyFind;
        models.BotTrade.find = originals.tradeFind;
        models.BotTrade.findOne = originals.tradeFindOne;
        models.BotTrade.findOneAndUpdate = originals.tradeFindOneAndUpdate;
        models.BotTrade.findByIdAndUpdate = originals.tradeFindByIdAndUpdate;
        models.BotTrade.countDocuments = originals.tradeCount;
        models.BotTrade.create = originals.tradeCreate;
        models.BotTrade.updateOne = originals.tradeUpdate;
        models.DemoAccount.exists = originals.demoExists;
        models.BinanceStore.findOne = originals.binanceFind;
        models.BybitStore.findOne = originals.bybitFind;
        models.ExternalSignal.find = originals.signalFind;
        models.BotLog.create = originals.logCreate;
        models.BotLog.find = originals.logFind;
        models.Settings.findOne = originals.settingsFind;
        demoBroker.accountSummary = originals.accountSummary;
        demoBroker.getPrice = originals.getPrice;
        demoBroker.openBotPosition = originals.openBotPosition;
        demoBroker.findBotPositionByClientId = originals.findBotPositionByClientId;
        demoBroker.closePosition = originals.closePosition;
        demoBroker.listPositionsForBot = originals.listPositionsForBot;
        demoBroker.getActualClose = originals.getActualClose;
        binance.getExchangeFilters = originals.getExchangeFilters;
    };
    return { state, restore };
}

const USER = 'live-user';
const runScan = (candles) => __test.runScanCycle(USER, async () => candles);

test('BOT-02: client order id is deterministic per strategy+symbol+candle+direction and fits venue limits', () => {
    const a = __test.entryClientOrderId('65f1c2d3e4b5a6c7d8e9f001', 'BTCUSDT', 1767000000000, 'LONG');
    const b = __test.entryClientOrderId('65f1c2d3e4b5a6c7d8e9f001', 'BTCUSDT', 1767000000000, 'LONG');
    const c = __test.entryClientOrderId('65f1c2d3e4b5a6c7d8e9f001', 'BTCUSDT', 1767000300000, 'LONG');
    const d = __test.entryClientOrderId('65f1c2d3e4b5a6c7d8e9f001', 'BTCUSDT', 1767000000000, 'SHORT');
    const e = __test.entryClientOrderId('65f1c2d3e4b5a6c7d8e9f001', 'ETHUSDT', 1767000000000, 'LONG');
    assert.equal(a, b);
    assert.notEqual(a, c, 'next candle gets a new id');
    assert.notEqual(a, d, 'direction is part of the key');
    assert.notEqual(a, e, 'symbol is part of the key');
    assert.match(a, /^[A-Za-z0-9_-]{1,36}$/);
    assert.ok(a.length <= 36, 'fits Binance newClientOrderId (36) and OANDA clientExtensions.id limits');
});

test('BOT-01: the BotTrade exists as pending BEFORE the exchange order and is updated with the fill', async () => {
    const strategy = liveStrategy([{ type: 'if', conditions: [ALWAYS_TRUE], actions: [ENTER_BLOCK] }]);
    const candles = makeCandles();
    const h = installLiveHarness({ strategy });
    let statusSeenAtOrder = null;
    let optsSeen = null;
    const pendingIdsSeen = [];
    demoBroker.openBotPosition = async (userId, opts) => {
        // At the moment the "exchange" is called, the pending record must already exist.
        statusSeenAtOrder = h.state.trades.map((t) => t.status);
        pendingIdsSeen.push(opts.botTradeId);
        optsSeen = opts;
        return { orderId: 'DM-1', tradeId: 'DM-1', qty: opts.qty, entryPrice: 100.5, sl: 0, tp: 0, leverage: opts.leverage };
    };
    __test.bots.set(USER, { strategyId: 'strategy-live', status: 'idle' });
    try {
        await runScan(candles);
        assert.deepEqual(statusSeenAtOrder, ['pending'], 'record persisted as pending before the order is sent');
        assert.equal(optsSeen.botTradeId, h.state.trades[0]._id, 'the exchange call carries the pending record id');
        assert.equal(optsSeen.clientOrderId, __test.entryClientOrderId('strategy-live', 'BTCUSDT', candles[candles.length - 2].time, 'LONG'));
        assert.equal(pendingIdsSeen.length, 1);
        assert.equal(h.state.trades.length, 1, 'exactly one record for the trade');
        const trade = h.state.trades[0];
        assert.equal(trade.status, 'open');
        assert.equal(trade.entryPrice, 100.5, 'fill price recorded');
        assert.equal(trade.quantity, optsSeen.qty, 'filled quantity recorded');
        assert.ok(trade.quantity > 0);
        assert.equal(trade.conditionsMet.entryOrderId, 'DM-1');
        assert.equal(trade.conditionsMet.clientOrderId, optsSeen.clientOrderId);
        assert.equal(h.state.creates, 1, 'no second BotTrade was created after the fill');
    } finally {
        h.restore();
        __test.bots.delete(USER);
    }
});

test('BOT-01: if the pending record cannot be written, no order is sent', async () => {
    const strategy = liveStrategy([{ type: 'if', conditions: [ALWAYS_TRUE], actions: [ENTER_BLOCK] }]);
    const h = installLiveHarness({ strategy });
    models.BotTrade.create = async () => { throw new Error('mongo write failed'); };
    let ordered = 0;
    demoBroker.openBotPosition = async () => { ordered += 1; return { orderId: 'DM-x', qty: 1, entryPrice: 100 }; };
    __test.bots.set(USER, { strategyId: 'strategy-live', status: 'idle' });
    try {
        await runScan(makeCandles());
        assert.equal(ordered, 0, 'no exchange order without a persisted trade record');
        assert.ok(h.state.logs.some((l) => l.includes('order NOT sent')));
    } finally {
        h.restore();
        __test.bots.delete(USER);
    }
});

test('BOT-02: an order that filled then timed out is adopted on retry — no second order is placed', async () => {
    const strategy = liveStrategy([{ type: 'if', conditions: [ALWAYS_TRUE], actions: [ENTER_BLOCK] }]);
    const candles = makeCandles();
    const h = installLiveHarness({ strategy });
    const demoPositions = [];
    let openCalls = 0;
    demoBroker.openBotPosition = async (userId, opts) => {
        openCalls += 1;
        // The demo "exchange" opens the position, then the response is lost.
        demoPositions.push({ orderId: 'DM-77', tradeId: 'DM-77', symbol: opts.symbol, side: opts.side, qty: opts.qty, entryPrice: 100.25, sl: opts.sl || 0, tp: opts.tp || 0, botTradeId: opts.botTradeId, clientOrderId: opts.clientOrderId });
        throw new Error('request timed out');
    };
    demoBroker.findBotPositionByClientId = async (userId, cid) => demoPositions.find((p) => p.clientOrderId === cid) || null;
    __test.bots.set(USER, { strategyId: 'strategy-live', status: 'idle' });
    try {
        await runScan(candles);
        assert.equal(openCalls, 1);
        assert.equal(h.state.trades.length, 1);
        const trade = h.state.trades[0];
        assert.equal(trade.status, 'open', 'the filled order was adopted by client id');
        assert.equal(trade.conditionsMet.entryOrderId, 'DM-77');
        assert.equal(trade.entryPrice, 100.25);
        assert.equal(trade.conditionsMet.adoptedByLookup, true);

        // Next scan on the same candle: the open record blocks re-entry; nothing is re-placed.
        await runScan(candles);
        assert.equal(openCalls, 1, 'retry must not place a second order');
        assert.equal(h.state.trades.length, 1);
    } finally {
        h.restore();
        __test.bots.delete(USER);
    }
});

test('BOT-02: while the venue cannot be reached a pending entry stays pending; once reachable it is resolved', async () => {
    const strategy = liveStrategy([{ type: 'if', conditions: [ALWAYS_TRUE], actions: [ENTER_BLOCK] }]);
    const candles = makeCandles();
    const signalTime = candles[candles.length - 2].time;
    const cid = __test.entryClientOrderId('strategy-live', 'BTCUSDT', signalTime, 'LONG');
    const pendingTrade = {
        _id: 'pending-1', userId: USER, strategyId: 'strategy-live', exchange: 'demo', symbol: 'BTCUSDT', side: 'LONG',
        entryPrice: 100, quantity: 0, units: 0, assetClass: 'crypto', leverage: 1, status: 'pending', openedAt: new Date(),
        conditionsMet: { clientOrderId: cid, signalCandleTime: signalTime, pendingSince: new Date().toISOString() },
    };
    const h = installLiveHarness({ strategy, trades: [pendingTrade] });
    // Once adopted, the position is visible on the demo account (reconciliation sees it).
    demoBroker.listPositionsForBot = async () => [{ symbol: 'BTCUSDT', side: 'Buy', size: 1, entryPrice: 100.4, markPrice: 100.4 }];
    let openCalls = 0;
    demoBroker.openBotPosition = async () => { openCalls += 1; throw new Error('must not be called while a pending entry exists'); };
    demoBroker.findBotPositionByClientId = async () => { throw new Error('network down'); };
    __test.bots.set(USER, { strategyId: 'strategy-live', status: 'idle' });
    try {
        await runScan(candles);
        assert.equal(h.state.trades[0].status, 'pending', 'unknown outcome keeps the record pending');
        assert.equal(openCalls, 0, 'no new order while the earlier outcome is unresolved');

        // Venue answers: the order filled → the pending record becomes open.
        demoBroker.findBotPositionByClientId = async (userId, c) => (c === cid
            ? { orderId: 'DM-88', side: 'Buy', qty: 1, entryPrice: 100.4, sl: 0, tp: 0, botTradeId: 'pending-1', clientOrderId: cid }
            : null);
        await runScan(candles);
        assert.equal(h.state.trades[0].status, 'open');
        assert.equal(h.state.trades[0].conditionsMet.entryOrderId, 'DM-88');
        assert.equal(openCalls, 0, 'adoption never places an order');
    } finally {
        h.restore();
        __test.bots.delete(USER);
    }
});

test('BOT-02: a pending entry the exchange has never seen is marked failed and a fresh attempt uses the same client id', async () => {
    const strategy = liveStrategy([{ type: 'if', conditions: [ALWAYS_TRUE], actions: [ENTER_BLOCK] }]);
    const candles = makeCandles();
    const signalTime = candles[candles.length - 2].time;
    const cid = __test.entryClientOrderId('strategy-live', 'BTCUSDT', signalTime, 'LONG');
    const stalePending = {
        _id: 'pending-stale', userId: USER, strategyId: 'strategy-live', exchange: 'demo', symbol: 'BTCUSDT', side: 'LONG',
        entryPrice: 100, quantity: 0, units: 0, assetClass: 'crypto', leverage: 1, status: 'pending', openedAt: new Date(),
        conditionsMet: { clientOrderId: cid, signalCandleTime: signalTime, pendingSince: new Date().toISOString() },
    };
    const h = installLiveHarness({ strategy, trades: [stalePending] });
    let openCalls = 0;
    // The exchange has no such order (the first attempt never reached it) and the new
    // attempt succeeds — with the SAME deterministic client id.
    demoBroker.findBotPositionByClientId = async () => null;
    demoBroker.openBotPosition = async (userId, opts) => {
        openCalls += 1;
        return { orderId: 'DM-99', tradeId: 'DM-99', qty: opts.qty, entryPrice: 100, sl: 0, tp: 0, leverage: opts.leverage };
    };
    __test.bots.set(USER, { strategyId: 'strategy-live', status: 'idle' });
    try {
        await runScan(candles);
        assert.equal(h.state.trades[0].status, 'failed', 'unseen pending entry marked failed');
        assert.equal(openCalls, 1, 'a fresh attempt is allowed once the venue proved the order absent');
        assert.equal(h.state.trades.length, 2);
        const fresh = h.state.trades[1];
        assert.equal(fresh.status, 'open');
        assert.equal(fresh.conditionsMet.clientOrderId, cid, 'retry reuses the same deterministic client id');
    } finally {
        h.restore();
        __test.bots.delete(USER);
    }
});

test('BOT-03: scan-cycle exit on the demo account closes only this bot trade (side + botTradeId + entry order id)', async () => {
    const strategy = liveStrategy([{ type: 'if', conditions: [ALWAYS_TRUE], actions: [{ type: 'EXIT_POSITION', params: {} }] }]);
    const openPos = {
        _id: 't-exit-1', userId: USER, strategyId: 'strategy-live', exchange: 'demo', symbol: 'BTCUSDT', side: 'LONG',
        entryPrice: 100, quantity: 1, units: 0, assetClass: 'crypto', leverage: 1, status: 'open', openedAt: new Date(),
        conditionsMet: { entryOrderId: 'DM-9' },
    };
    const h = installLiveHarness({ strategy, trades: [openPos] });
    // The position is still open on the demo account (so it is not reconciled as gone).
    demoBroker.listPositionsForBot = async () => [{ symbol: 'BTCUSDT', side: 'Buy', size: 1, entryPrice: 100, markPrice: 104 }];
    let closeBody = null;
    demoBroker.closePosition = async (userId, body) => { closeBody = body; return { orderId: 'DM-9', qty: 1, price: 105, pnl: 5, closedAt: new Date() }; };
    demoBroker.getActualClose = async () => ({ exitPrice: 105, pnl: 5, closedAt: new Date(), source: 'exchange' });
    __test.bots.set(USER, { strategyId: 'strategy-live', status: 'idle' });
    try {
        await runScan(makeCandles());
        assert.ok(closeBody, 'the exit must close the demo position');
        assert.equal(closeBody.side, 'LONG');
        assert.equal(closeBody.botTradeId, 't-exit-1', 'scoped to this bot trade');
        assert.equal(closeBody.orderId, 'DM-9', 'and to its recorded entry order id');
        assert.equal(closeBody.symbol, 'BTCUSDT');
        assert.equal(h.state.trades[0].status, 'closed');
        assert.equal(h.state.trades[0].exitPrice, 105);
    } finally {
        h.restore();
        __test.bots.delete(USER);
    }
});

// ── Binance venue-level tests (signedRequest mocked, no network) ──

function binanceStore(tag) {
    return { exchange: 'binance', apiKey: `bot03-${tag}-${Date.now()}-${Math.random()}`, apiSecret: 'secret', testnet: false };
}

test('BOT-02: placeBinanceOrder sends newClientOrderId and adopts the existing order on a duplicate-client-id error', async () => {
    const originalSigned = binance.signedRequest;
    const calls = [];
    let orderPosts = 0;
    binance.signedRequest = async ({ method, path, params }) => {
        calls.push({ method, path, params });
        if (path === '/fapi/v2/account') return { ok: true, data: { availableBalance: '5000' } };
        if (path === '/fapi/v1/positionSide/dual') return { ok: true, data: { dualSidePosition: false } };
        if (path === '/fapi/v1/leverage') return { ok: true, data: { leverage: '1' } };
        if (path === '/fapi/v1/order' && method === 'POST') {
            orderPosts += 1;
            return { ok: false, status: 400, data: { code: -4116, msg: 'Duplicate order sent.' } };
        }
        if (path === '/fapi/v1/order' && method === 'GET' && params.origClientOrderId) {
            return { ok: true, data: { orderId: 77, status: 'FILLED', avgPrice: '100', executedQty: '1' } };
        }
        if (path === '/fapi/v1/order' && method === 'GET') return { ok: true, data: { orderId: 77, status: 'FILLED', avgPrice: '100', executedQty: '1' } };
        if (path === '/fapi/v1/algoOrder') return { ok: true, data: { algoId: params.type === 'STOP_MARKET' ? 21 : 22 } };
        throw new Error(`Unexpected Binance call ${method} ${path}`);
    };
    try {
        const res = await __test.placeBinanceOrder('u1', 'BTCUSDT', 'Buy', 100, 1, [SL_BLOCK, TP_BLOCK, ENTER_BLOCK], binanceStore('dup'), null, { clientOrderId: 'sb-dup-test-1' });
        assert.equal(orderPosts, 1, 'only the original POST was attempted — the duplicate was adopted, not re-sent');
        assert.equal(calls.find((c) => c.path === '/fapi/v1/order' && c.method === 'POST').params.newClientOrderId, 'sb-dup-test-1');
        assert.ok(calls.some((c) => c.method === 'GET' && c.params.origClientOrderId === 'sb-dup-test-1'));
        assert.equal(res.orderId, 77);
        assert.equal(res.qty, 1);
        assert.equal(res.sl, 95);
        assert.equal(res.tp, 110);
        assert.equal(res.protectionIds.slAlgoId, '21');
    } finally {
        binance.signedRequest = originalSigned;
    }
});

test('BOT-03: Binance protection failure closes only the bot quantity (reduceOnly) and cancels only the placed algo id', async () => {
    const originalSigned = binance.signedRequest;
    const calls = [];
    let algoPosts = 0;
    binance.signedRequest = async ({ method, path, params }) => {
        calls.push({ method, path, params });
        if (path === '/fapi/v2/account') return { ok: true, data: { availableBalance: '5000' } };
        if (path === '/fapi/v1/positionSide/dual') return { ok: true, data: { dualSidePosition: false } };
        if (path === '/fapi/v1/leverage') return { ok: true, data: { leverage: '1' } };
        if (path === '/fapi/v1/order' && method === 'POST' && params.type === 'MARKET' && !params.reduceOnly) {
            return { ok: true, data: { orderId: 11, status: 'FILLED', avgPrice: '100' } };
        }
        if (path === '/fapi/v1/order' && method === 'GET') return { ok: true, data: { orderId: 11, status: 'FILLED', avgPrice: '100', executedQty: '1' } };
        if (path === '/fapi/v1/algoOrder' && method === 'POST') {
            algoPosts += 1;
            if (algoPosts === 2) return { ok: false, status: 400, data: { code: -2021, msg: 'Order would immediately trigger.' } };
            return { ok: true, data: { algoId: 21, algoStatus: 'NEW' } };
        }
        if (path === '/fapi/v1/algoOrder' && method === 'DELETE') return { ok: true, data: { algoId: params.algoId } };
        if (path === '/fapi/v2/positionRisk') return { ok: true, data: [{ symbol: 'BTCUSDT', positionAmt: '0.5', entryPrice: '100', positionSide: 'BOTH' }] };
        if (path === '/fapi/v1/order' && method === 'POST' && params.reduceOnly === 'true') {
            return { ok: true, data: { orderId: 12, status: 'FILLED', avgPrice: '100' } };
        }
        throw new Error(`Unexpected Binance call ${method} ${path} ${JSON.stringify(params)}`);
    };
    try {
        await assert.rejects(
            () => __test.placeBinanceOrder('u1', 'BTCUSDT', 'Buy', 100, 1, [SL_BLOCK, TP_BLOCK, ENTER_BLOCK], binanceStore('fail')),
            /protection order failed; the bot position was closed/,
        );
        const cancel = calls.find((c) => c.path === '/fapi/v1/algoOrder' && c.method === 'DELETE');
        assert.equal(cancel.params.algoId, '21', 'the protection order that was placed is cancelled');
        const close = calls.find((c) => c.path === '/fapi/v1/order' && c.method === 'POST' && c.params.reduceOnly === 'true');
        assert.ok(close, 'bot quantity closed with a reduce-only market order');
        assert.equal(close.params.side, 'SELL');
        assert.equal(Number(close.params.quantity), 0.5, 'capped to the exchange position on the bot side');
        assert.equal(calls.some((c) => c.path === '/fapi/v1/openOrders' || c.path === '/fapi/v1/openAlgoOrders'), false, 'no symbol-wide sweep');
    } finally {
        binance.signedRequest = originalSigned;
    }
});

test('BOT-03: hedged Binance account uses positionSide + quantity (no reduceOnly, no closePosition) for protection and close', async () => {
    const originalSigned = binance.signedRequest;
    const calls = [];
    binance.signedRequest = async ({ method, path, params }) => {
        calls.push({ method, path, params });
        if (path === '/fapi/v2/account') return { ok: true, data: { availableBalance: '5000' } };
        if (path === '/fapi/v1/positionSide/dual') return { ok: true, data: { dualSidePosition: true } };
        if (path === '/fapi/v1/leverage') return { ok: true, data: { leverage: '1' } };
        if (path === '/fapi/v1/order' && method === 'POST') return { ok: true, data: { orderId: 11, status: 'FILLED', avgPrice: '100' } };
        if (path === '/fapi/v1/order' && method === 'GET') return { ok: true, data: { orderId: 11, status: 'FILLED', avgPrice: '100', executedQty: '1' } };
        if (path === '/fapi/v1/algoOrder' && method === 'POST') return { ok: true, data: { algoId: params.type === 'STOP_MARKET' ? 31 : 32 } };
        if (path === '/fapi/v2/positionRisk') return { ok: true, data: [
            { symbol: 'BTCUSDT', positionAmt: '1', entryPrice: '100', positionSide: 'LONG' },
            { symbol: 'BTCUSDT', positionAmt: '-1', entryPrice: '101', positionSide: 'SHORT' },
        ] };
        if (path === '/fapi/v1/algoOrder' && method === 'DELETE') return { ok: true, data: {} };
        throw new Error(`Unexpected Binance call ${method} ${path}`);
    };
    try {
        const res = await __test.placeBinanceOrder('u1', 'BTCUSDT', 'Buy', 100, 1, [SL_BLOCK, TP_BLOCK, ENTER_BLOCK], binanceStore('hedge'));
        const entry = calls.find((c) => c.path === '/fapi/v1/order' && c.method === 'POST');
        assert.equal(entry.params.positionSide, 'LONG');
        for (const algo of calls.filter((c) => c.path === '/fapi/v1/algoOrder' && c.method === 'POST')) {
            assert.equal(algo.params.quantity, '1');
            assert.equal(algo.params.positionSide, 'LONG');
            assert.equal(algo.params.reduceOnly, undefined, 'hedge mode must not send reduceOnly');
            assert.equal(algo.params.closePosition, undefined);
        }
        assert.equal(res.protection.length, 2);

        calls.length = 0;
        // Close the LONG leg only: same positionSide, quantity = recorded 1 (not the whole 2-side book).
        const store = binanceStore('hedge');
        binance.signedRequest = async (args) => {
            calls.push(args);
            if (args.path === '/fapi/v2/positionRisk') return { ok: true, data: [
                { symbol: 'BTCUSDT', positionAmt: '2', entryPrice: '100', positionSide: 'LONG' },
                { symbol: 'BTCUSDT', positionAmt: '-1', entryPrice: '101', positionSide: 'SHORT' },
            ] };
            if (args.path === '/fapi/v1/order' && args.method === 'POST') return { ok: true, data: { orderId: 55, status: 'FILLED', avgPrice: '102' } };
            if (args.path === '/fapi/v1/order' && args.method === 'GET') return { ok: true, data: { orderId: 55, avgPrice: '102' } };
            if (args.path === '/fapi/v1/algoOrder' && args.method === 'DELETE') return { ok: true, data: {} };
            if (args.path === '/fapi/v1/positionSide/dual') return { ok: true, data: { dualSidePosition: true } };
            throw new Error(`Unexpected Binance call ${args.method} ${args.path}`);
        };
        const closed = await __test.closeExternalPosition('u1', 'BTCUSDT', store, {
            _id: 't-hedge', symbol: 'BTCUSDT', side: 'LONG', quantity: 1, exchange: 'binance',
            conditionsMet: { protectionIds: { slAlgoId: '31', tpAlgoId: '32' } },
        });
        assert.equal(closed.closed, true);
        assert.equal(closed.qty, 1);
        const closeOrder = calls.find((c) => c.path === '/fapi/v1/order' && c.method === 'POST');
        assert.equal(closeOrder.params.side, 'SELL');
        assert.equal(Number(closeOrder.params.quantity), 1);
        assert.equal(closeOrder.params.positionSide, 'LONG');
        assert.equal(closeOrder.params.reduceOnly, undefined);
        const cancels = calls.filter((c) => c.path === '/fapi/v1/algoOrder' && c.method === 'DELETE').map((c) => c.params.algoId);
        assert.deepEqual(cancels.sort(), ['31', '32'], 'only ids recorded on the trade are cancelled');
        assert.ok(calls.findIndex((c) => c.path === '/fapi/v1/order' && c.method === 'POST') < calls.findIndex((c) => c.path === '/fapi/v1/algoOrder' && c.method === 'DELETE'),
            'close is submitted before protection is cancelled');
    } finally {
        binance.signedRequest = originalSigned;
    }
});

test('BOT-03: Binance close is the recorded quantity (not the whole symbol) and leaves manual/other positions alone', async () => {
    const originalSigned = binance.signedRequest;
    const calls = [];
    binance.signedRequest = async ({ method, path, params }) => {
        calls.push({ method, path, params });
        if (path === '/fapi/v1/positionSide/dual') return { ok: true, data: { dualSidePosition: false } };
        if (path === '/fapi/v1/positionRisk' || path === '/fapi/v2/positionRisk') return { ok: true, data: [{ symbol: 'BTCUSDT', positionAmt: '2.5', entryPrice: '100', positionSide: 'BOTH' }] };
        if (path === '/fapi/v1/order' && method === 'POST') return { ok: true, data: { orderId: 61, status: 'FILLED', avgPrice: '105' } };
        if (path === '/fapi/v1/order' && method === 'GET') return { ok: true, data: { orderId: 61, avgPrice: '105' } };
        if (path === '/fapi/v1/algoOrder' && method === 'DELETE') return { ok: true, data: {} };
        throw new Error(`Unexpected Binance call ${method} ${path}`);
    };
    try {
        const closed = await __test.closeExternalPosition('u1', 'BTCUSDT', binanceStore('scope'), {
            _id: 't-scope', symbol: 'BTCUSDT', side: 'LONG', quantity: 1, exchange: 'binance',
            conditionsMet: { protectionIds: { slAlgoId: '91' } },
        });
        assert.equal(closed.closed, true);
        assert.equal(closed.qty, 1, 'only the bot recorded quantity is closed (manual 1.5 stays)');
        const order = calls.find((c) => c.path === '/fapi/v1/order' && c.method === 'POST');
        assert.equal(Number(order.params.quantity), 1);
        assert.equal(order.params.reduceOnly, 'true');
        const cancels = calls.filter((c) => c.path === '/fapi/v1/algoOrder' && c.method === 'DELETE');
        assert.equal(cancels.length, 1);
        assert.equal(cancels[0].params.algoId, '91');
        assert.equal(calls.some((c) => c.path === '/fapi/v1/openOrders' || c.path === '/fapi/v1/openAlgoOrders'), false, 'never lists/sweeps the symbol orders');

        // No position on the bot's side anymore → closed:false, nothing sent, nothing cancelled.
        calls.length = 0;
        binance.signedRequest = async (args) => {
            calls.push(args);
            if (args.path === '/fapi/v1/positionSide/dual') return { ok: true, data: { dualSidePosition: false } };
            if (args.path === '/fapi/v1/positionRisk' || args.path === '/fapi/v2/positionRisk') return { ok: true, data: [{ symbol: 'BTCUSDT', positionAmt: '-1', entryPrice: '100', positionSide: 'BOTH' }] };
            throw new Error(`Unexpected Binance call ${args.method} ${args.path}`);
        };
        const gone = await __test.closeExternalPosition('u1', 'BTCUSDT', binanceStore('scope2'), {
            _id: 't-scope2', symbol: 'BTCUSDT', side: 'LONG', quantity: 1, exchange: 'binance',
            conditionsMet: { protectionIds: { slAlgoId: '91' } },
        });
        assert.equal(gone.closed, false);
        assert.equal(calls.some((c) => c.method === 'POST' || c.method === 'DELETE'), false);
    } finally {
        binance.signedRequest = originalSigned;
    }
});

test('BOT-31: balance-fetch failure places no Binance order and fails with a clear reason; pct sizing without balance is 0', async () => {
    const originalSigned = binance.signedRequest;
    const calls = [];
    binance.signedRequest = async ({ method, path, params }) => {
        calls.push({ method, path, params });
        if (path === '/fapi/v2/account') return { ok: false, status: 503, data: { msg: 'account endpoint unavailable' } };
        throw new Error(`Unexpected Binance call ${method} ${path}`);
    };
    try {
        await assert.rejects(
            () => __test.placeBinanceOrder('u1', 'BTCUSDT', 'Buy', 100, 1, [ENTER_BLOCK], binanceStore('nobal')),
            /Could not read the Binance account balance to size the order — no order was placed \(account endpoint unavailable\)/,
        );
        assert.equal(calls.some((c) => c.path === '/fapi/v1/order'), false, 'no order request is sent when the balance cannot be read');
    } finally {
        binance.signedRequest = originalSigned;
    }
    // Legacy percentage sizing without a balance returns 0 (never the old 0.01 default).
    assert.equal(__test.calculateQuantity({ params: { type: 'pct_capital', value: 10 } }, 50, null), 0);
    assert.equal(__test.calculateQuantity({ params: { type: 'fixed_usdt', value: 100 } }, 50, null), 2, 'fixed-USDT sizing needs no balance');
    assert.equal(__test.calculateEntryQuantity({ type: 'ENTER_POSITION', params: { sizeType: 'pct_capital', sizeValue: 10 } }, 50, null, 0), 0, 'percent-of-capital entry sizing without balance is 0');
    assert.equal(__test.calculateEntryQuantity(null, 50, null, 0), 0.01, 'legacy strategies with no entry block keep the documented 0.01 default');
    assert.equal(__test.calculateEntryQuantity({ type: 'ENTER_POSITION', params: { sizeType: 'risk_pct', sizeValue: 1, stopMode: 'percent', slPct: 1 } }, 50, null, 0), 0, 'risk sizing without balance is 0');
});

test('DASH-07: a partial Binance close is reported and leaves the recorded protection in place', async () => {
    const originalSigned = binance.signedRequest;
    const calls = [];
    binance.signedRequest = async ({ method, path, params }) => {
        calls.push({ method, path, params });
        if (path === '/fapi/v1/positionSide/dual') return { ok: true, data: { dualSidePosition: false } };
        if (path === '/fapi/v1/positionRisk' || path === '/fapi/v2/positionRisk') return { ok: true, data: [{ symbol: 'BTCUSDT', positionAmt: '2.5', entryPrice: '100', positionSide: 'BOTH' }] };
        if (path === '/fapi/v1/order' && method === 'POST') return { ok: true, data: { orderId: 71, status: 'PARTIALLY_FILLED', executedQty: '0.4' } };
        if (path === '/fapi/v1/order' && method === 'GET') return { ok: true, data: { orderId: 71, status: 'EXPIRED', executedQty: '0.4', avgPrice: '105' } };
        if (path === '/fapi/v1/algoOrder' && method === 'DELETE') return { ok: true, data: {} };
        throw new Error(`Unexpected Binance call ${method} ${path}`);
    };
    try {
        const result = await __test.closeExternalPosition('u1', 'BTCUSDT', binanceStore('partial'), {
            _id: 't-partial', symbol: 'BTCUSDT', side: 'LONG', quantity: 1, exchange: 'binance',
            conditionsMet: { protectionIds: { slAlgoId: '91' } },
        });
        assert.equal(result.closed, false, 'not fully closed');
        assert.equal(result.partial, true);
        assert.equal(result.qty, 0.4, 'executed quantity reported');
        assert.equal(result.requestedQty, 1);
        assert.equal(calls.some((c) => c.path === '/fapi/v1/algoOrder' && c.method === 'DELETE'), false,
            'protection must NOT be cancelled while the remainder of the position is still open');
    } finally {
        binance.signedRequest = originalSigned;
    }
});

test('BOT-03: OANDA close targets the recorded trade id (never a side-wide position close)', async () => {
    const orig = { closeTrade: oanda.closeTrade, closePosition: oanda.closePosition };
    const calls = [];
    oanda.closeTrade = async (store, tradeId, units) => { calls.push(['trade', tradeId, units]); return { closed: true, price: 1.105, pnl: 12, units: 1000, orderId: 'o-close', closedAt: new Date() }; };
    oanda.closePosition = async () => { throw new Error('side-wide close must not be called when the trade id is known'); };
    const store = { apiToken: 'tok', accountId: 'acc', venue: 'oanda', exchange: 'oanda' };
    const openPos = { _id: 't-fx', exchange: 'oanda', assetClass: 'forex', symbol: 'EUR_USD', side: 'LONG', quantity: 1000, units: 1000, conditionsMet: { tradeId: 'T-9' } };
    try {
        const res = await __test.closeExternalPosition('u1', 'EUR_USD', store, openPos);
        assert.equal(res.closed, true);
        assert.equal(res.price, 1.105);
        assert.deepEqual(calls, [['trade', 'T-9', 'ALL']]);

        // Trade already gone (TP/SL filled): report not closed so the caller reconciles the real fill.
        oanda.closeTrade = async () => { throw new Error('Trade not found.'); };
        const gone = await __test.closeExternalPosition('u1', 'EUR_USD', store, openPos);
        assert.equal(gone.closed, false);
    } finally {
        oanda.closeTrade = orig.closeTrade;
        oanda.closePosition = orig.closePosition;
    }
});
