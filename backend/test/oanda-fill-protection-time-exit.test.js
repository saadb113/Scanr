'use strict';

// BOT-32: OANDA entry protection is anchored to the actual fill price and set
// trade-scoped after the fill; a failure closes the trade immediately.
// BOT-29: time exit counts closed bars on the strategy timeframe, not wall-clock.
const test = require('node:test');
const assert = require('node:assert/strict');
const models = require('../models');
const oanda = require('../oanda');
const instruments = require('../instruments');

const { __test } = require('../strategyBot');

const ENTRY_BLOCK = {
    type: 'ENTER_POSITION',
    params: { direction: 'long', sizeType: 'risk_pct', sizeValue: 1, stopMode: 'percent', slPct: 1, tpMode: 'rr', tpRr: 2 },
};
const EUR_USD = {
    symbol: 'EUR_USD', assetClass: 'forex', venue: 'oanda', base: 'EUR', quote: 'USD',
    pipSize: 0.0001, tickSize: 0.00001, lotStep: 1, minSize: 1, marginRate: 0.02, maxLeverage: 50,
    displayPrecision: 5, contractSize: 100000,
};

test('BOT-32: OANDA market order is sent without stale pre-fill protection and SL/TP is anchored to the fill', async () => {
    const orig = {
        getAccountSummary: oanda.getAccountSummary,
        placeOrder: oanda.placeOrder,
        setTradeProtection: oanda.setTradeProtection,
        setProtection: oanda.setProtection,
        closeTrade: oanda.closeTrade,
        closePosition: oanda.closePosition,
    };
    let placedRequest = null;
    let protectionArgs = null;
    let closed = 0;
    const origGetInstrument = instruments.getInstrument;
    instruments.getInstrument = async (sym) => (String(sym).toUpperCase() === 'EUR_USD' ? { ...EUR_USD } : null);
    oanda.getAccountSummary = async () => ({ currency: 'USD', equity: 10000, balance: 10000, marginAvailable: 5000 });
    oanda.placeOrder = async (store, request) => {
        placedRequest = request;
        return { filled: true, orderId: 'o-1', tradeId: 't-1', price: 1.09050, units: request.units };
    };
    oanda.setTradeProtection = async (store, tradeId, args) => { protectionArgs = { tradeId, ...args }; return { ok: true, tradeId }; };
    oanda.setProtection = async () => { throw new Error('symbol-wide protection must not be used when the trade id is known'); };
    oanda.closeTrade = async () => { closed += 1; return { closed: true }; };
    oanda.closePosition = async () => { closed += 1; return { closed: true }; };

    try {
        const signalPrice = 1.08000;
        const res = await __test.placeOandaOrder('u1', 'EUR_USD', 'Buy', signalPrice, 0.001, [ENTRY_BLOCK], { apiToken: 't', accountId: 'acc', venue: 'oanda' });
        assert.equal(placedRequest.type, 'MARKET');
        assert.equal(placedRequest.sl, undefined, 'no stopLossOnFill computed from the stale signal price');
        assert.equal(placedRequest.tp, undefined, 'no takeProfitOnFill computed from the stale signal price');
        assert.equal(res.entryPrice, 1.09050, 'entry price is the actual fill');
        assert.equal(protectionArgs.tradeId, 't-1', 'protection is trade-scoped to the filled trade');
        assert.equal(protectionArgs.sl, res.sl);
        assert.equal(protectionArgs.tp, res.tp);
        // 1% stop and 2R target measured from the FILL, not the signal price.
        assert.ok(Math.abs((res.entryPrice - res.sl) - res.entryPrice * 0.01) < 1e-9, 'SL distance = 1% of fill');
        assert.ok(Math.abs((res.tp - res.entryPrice) - 2 * (res.entryPrice - res.sl)) < 1e-9, 'TP = 2R from fill');
        const staleSl = signalPrice * 0.99;
        assert.ok(Math.abs(res.sl - staleSl) > 0.0005, 'SL is not the stale signal-price stop');
        assert.equal(closed, 0, 'no close on the happy path');
    } finally {
        instruments.getInstrument = origGetInstrument;
        Object.assign(oanda, orig);
    }
});

test('BOT-32: protection failure or missing fill price closes the just-opened trade by id (fail closed)', async () => {
    const orig = {
        getAccountSummary: oanda.getAccountSummary,
        placeOrder: oanda.placeOrder,
        setTradeProtection: oanda.setTradeProtection,
        setProtection: oanda.setProtection,
        closeTrade: oanda.closeTrade,
        closePosition: oanda.closePosition,
    };
    const origGetInstrument = instruments.getInstrument;
    instruments.getInstrument = async (sym) => (String(sym).toUpperCase() === 'EUR_USD' ? { ...EUR_USD } : null);
    oanda.getAccountSummary = async () => ({ currency: 'USD', equity: 10000, balance: 10000, marginAvailable: 5000 });
    oanda.setProtection = async () => ({ ok: true });
    oanda.closePosition = async () => ({ closed: true });
    const store = { apiToken: 't', accountId: 'acc', venue: 'oanda' };

    try {
        // 1) OANDA rejects the SL/TP → position closed via trade id, error thrown.
        let closedIds = [];
        oanda.placeOrder = async (s, request) => ({ filled: true, orderId: 'o-2', tradeId: 't-2', price: 1.0905, units: request.units });
        oanda.setTradeProtection = async () => { throw new Error('OANDA rejected the SL/TP for the trade.'); };
        oanda.closeTrade = async (s, tradeId) => { closedIds.push(tradeId); return { closed: true }; };
        await assert.rejects(
            () => __test.placeOandaOrder('u1', 'EUR_USD', 'Buy', 1.08, 0.001, [ENTRY_BLOCK], store),
            /protection order failed.*closed immediately/i,
        );
        assert.deepEqual(closedIds, ['t-2'], 'the filled trade is closed, not left naked');

        // 2) Fill response without a price cannot anchor protection → closed, error thrown.
        closedIds = [];
        oanda.placeOrder = async (s, request) => ({ filled: true, orderId: 'o-3', tradeId: 't-3', price: 0, units: request.units });
        oanda.setTradeProtection = async () => ({ ok: true });
        await assert.rejects(
            () => __test.placeOandaOrder('u1', 'EUR_USD', 'Buy', 1.08, 0.001, [ENTRY_BLOCK], store),
            /did not return a fill price.*closed immediately/i,
        );
        assert.deepEqual(closedIds, ['t-3']);
    } finally {
        instruments.getInstrument = origGetInstrument;
        Object.assign(oanda, orig);
    }
});

test('BOT-32: setTradeProtection PUTs trade-scoped SL/TP, formats to tick precision and surfaces rejections', async () => {
    const originalFetch = global.fetch;
    const calls = [];
    let reply = { stopLossOrder: { price: '1.07960' } };
    global.fetch = async (url, options = {}) => {
        calls.push({ url: String(url), method: options.method, body: options.body ? JSON.parse(options.body) : null });
        // TERM-11: setTradeProtection validates against trade side + executable
        // quote before the PUT, so serve those reads too.
        let payload = reply;
        if (/\/trades\/77$/.test(String(url))) payload = { trade: { id: '77', instrument: 'EUR_USD', initialUnits: '1000', currentUnits: '1000', price: '1.10000', state: 'OPEN' } };
        else if (/pricing/.test(String(url))) payload = { prices: [{ instrument: 'EUR_USD', bids: [{ price: '1.10000' }], asks: [{ price: '1.10012' }], closeoutBid: '1.10000', closeoutAsk: '1.10012' }] };
        return { ok: true, status: 200, text: async () => JSON.stringify(payload) };
    };
    const store = { apiToken: 'tok', accountId: '001-001', practice: false };
    try {
        const inst = { ...EUR_USD };
        const out = await oanda.setTradeProtection(store, '77', { sl: 1.079596, tp: 1.112312, symbol: 'EUR_USD', instrument: inst });
        assert.equal(out.ok, true);
        const puts = calls.filter((c) => c.method === 'PUT');
        assert.equal(puts.length, 1);
        assert.match(puts[0].url, /\/v3\/accounts\/001-001\/trades\/77\/orders$/);
        assert.equal(puts[0].body.stopLoss.timeInForce, 'GTC');
        assert.equal(puts[0].body.takeProfit.timeInForce, 'GTC');
        // EUR_USD is formatted to 5 decimal places.
        assert.match(String(puts[0].body.stopLoss.price), /^\d+\.\d{5}$/);
        assert.match(String(puts[0].body.takeProfit.price), /^\d+\.\d{5}$/);

        // OANDA reject transaction → explicit error.
        reply = { stopLossOrderRejectTransaction: { reason: 'STOP_LOSS_ON_FILL_LOSS' } };
        await assert.rejects(() => oanda.setTradeProtection(store, '77', { sl: 1.079596, symbol: 'EUR_USD', instrument: inst }), /STOP_LOSS_ON_FILL_LOSS/);

        // No trade id → rejected locally (no request).
        const before = calls.length;
        await assert.rejects(() => oanda.setTradeProtection(store, '', { sl: 1.0 }), /trade id is required/);
        assert.equal(calls.length, before);
    } finally {
        global.fetch = originalFetch;
    }
});

test('BOT-29: countClosedBarsSince counts only bars that closed after the entry moment', () => {
    const step = 300000;
    const closed = Array.from({ length: 10 }, (_, i) => ({ time: i * step }));
    // Mid-bar entry in bar 8: bars 8 and 9 have closed since → 2 bars (not 2 × wall-clock).
    assert.equal(__test.countClosedBarsSince(closed, 8 * step + 12345, step), 2);
    // Entry at the open of bar 9: only bar 9 has closed → 1 bar.
    assert.equal(__test.countClosedBarsSince(closed, 9 * step, step), 1);
    // Entry right at the close of bar 9 (== open of the next bar): bar 10 has not closed → 0.
    assert.equal(__test.countClosedBarsSince(closed, 10 * step, step), 0);
    // Missing / invalid inputs never invent bars.
    assert.equal(__test.countClosedBarsSince(closed, 0, step), 0);
    assert.equal(__test.countClosedBarsSince(null, Date.now(), step), 0);
    assert.equal(__test.countClosedBarsSince(closed, Date.now(), 0), 0);
});

test('BOT-29: real scan cycle time-exit uses closed bars: 2 closed bars with N=3 do NOT exit, 3 do', async () => {
    const step = 300000;
    const candles = [];
    let price = 100;
    for (let i = 0; i < 400; i++) {
        const open = price;
        const close = open + 0.05 + Math.sin(i / 9) * 0.2;
        candles.push({ time: i * step, open, high: Math.max(open, close) + 0.4, low: Math.min(open, close) - 0.4, close, volume: 1000 });
        price = close;
    }
    // calcIndicators drops the last (open) candle, so closed bars have times 0..398*step.
    const strategy = {
        _id: 'time-exit-strategy', name: 'Time exit', isActive: true, coins: ['BTCUSDT'], timeframe: '5m',
        maxTradesPerDay: 10, maxConcurrentPositions: 1, dailyDrawdownLimit: 0, maxDrawdownLimit: 0,
        blocks: { filters: [], ifBlocks: [], exitConditions: [] },
    };
    const origins = {
        findById: models.Strategy.findById, tradeFind: models.BotTrade.find, tradeFindOne: models.BotTrade.findOne,
        tradeCount: models.BotTrade.countDocuments, tradeUpdate: models.BotTrade.updateOne,
        binanceFind: models.BinanceStore.findOne, bybitFind: models.BybitStore.findOne,
        signalFind: models.ExternalSignal.find, logCreate: models.BotLog.create, settingsFind: models.Settings.findOne,
    };
    const logs = [];
    const trade = { _id: 'time-trade', userId: 'te-user', strategyId: 'time-exit-strategy', symbol: 'BTCUSDT', side: 'LONG', entryPrice: 100, quantity: 0, status: 'open', openedAt: new Date(397 * step + 10000), conditionsMet: { alertOnly: true, timeExitBars: 3 } };
    const queries = {
        select: () => chain([]), lean: () => chain([]), sort: () => chain([]), limit: () => chain([]),
    };
    models.Strategy.findById = () => chain(strategy);
    models.BotTrade.find = () => chain([]);
    models.BotTrade.findOne = (q) => chain(q && q.status === 'open' ? trade : null);
    models.BotTrade.countDocuments = async () => 0;
    models.BotTrade.updateOne = async (filter, update) => { if (trade.status === 'open') Object.assign(trade, update); return { acknowledged: true, modifiedCount: 1 }; };
    models.BinanceStore.findOne = () => chain(null);
    models.BybitStore.findOne = () => chain(null);
    models.ExternalSignal.find = () => chain([]);
    models.BotLog.create = async (doc) => { logs.push(String(doc.message || '')); return doc; };
    models.Settings.findOne = () => chain(null);
    __test.bots.set('te-user', { strategyId: 'time-exit-strategy', status: 'idle' });
    try {
        await __test.runScanCycle('te-user', async () => candles);
        assert.equal(trade.status, 'open', '2 closed bars < 3 must NOT time-exit (wall-clock would have exited immediately)');

        // One more candle closes: now 3 closed bars since entry → time exit fires.
        candles.push({ time: 400 * step, open: 100, high: 101, low: 99, close: 100.5, volume: 1000 });
        await __test.runScanCycle('te-user', async () => [...candles]);
        assert.equal(trade.status, 'closed', '3 closed bars → time exit');
        assert.equal(trade.conditionsMet.exitReason, 'time-exit (3 bars)');
        assert.ok(logs.some((l) => l.includes('time-exit (3 bars)')));
    } finally {
        __test.bots.delete('te-user');
        models.Strategy.findById = origins.findById; models.BotTrade.find = origins.tradeFind; models.BotTrade.findOne = origins.tradeFindOne;
        models.BotTrade.countDocuments = origins.tradeCount; models.BotTrade.updateOne = origins.tradeUpdate;
        models.BinanceStore.findOne = origins.binanceFind; models.BybitStore.findOne = origins.bybitFind;
        models.ExternalSignal.find = origins.signalFind; models.BotLog.create = origins.logCreate; models.Settings.findOne = origins.settingsFind;
    }
});

function chain(value) {
    const p = Promise.resolve(value);
    p.select = () => p;
    p.lean = () => p;
    p.sort = () => p;
    p.limit = () => p;
    return p;
}
