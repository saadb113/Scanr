'use strict';

// BOT-18: invalid or missing protection is rejected BEFORE any entry order is sent,
// and leveraged / margin-traded entries require a stop unless explicitly opted out.
const test = require('node:test');
const assert = require('node:assert/strict');
const binance = require('../binance');
const oanda = require('../oanda');
const instruments = require('../instruments');
const demoBroker = require('../demo_broker');
const { __test } = require('../strategyBot');

const BUY = 'Buy';
const { assertProtectionPlan, assertForexProtectionPlan } = __test;

const enter = (params) => ({ type: 'ENTER_POSITION', params: { direction: 'long', sizeType: 'fixed_usdt', sizeValue: 100, leverage: 1, ...params } });
const SL_POINTS = (v) => ({ type: 'STOP_LOSS', params: { type: 'points', value: v } });
const TP_POINTS = (v) => ({ type: 'TAKE_PROFIT', params: { type: 'points', value: v } });

test('BOT-18: assertProtectionPlan accepts a valid stop/target plan and returns its levels', () => {
    const out = assertProtectionPlan({
        side: BUY, price: 100, atr: 1, leverage: 10,
        actions: [enter({ leverage: 10, stopMode: 'percent', slPct: 1, tpMode: 'rr', tpRr: 2 })],
    });
    assert.equal(out.sl, 99);
    assert.equal(out.tp, 102);
});

test('BOT-18: invalid stop percentages, ATR-unavailable stops and bad RR ratios are rejected before any order', () => {
    assert.throws(() => assertProtectionPlan({
        side: BUY, price: 100, atr: 1, leverage: 1,
        actions: [enter({ stopMode: 'percent', slPct: 150 })],
    }), /Stop-loss 150% is invalid/);
    assert.throws(() => assertProtectionPlan({
        side: BUY, price: 100, atr: 1, leverage: 1,
        actions: [enter({ sizeType: 'risk_pct', sizeValue: 1, slPct: 150 })],
    }), /Stop-loss 150% is invalid/);
    assert.throws(() => assertProtectionPlan({
        side: BUY, price: 100, atr: 0, leverage: 1,
        actions: [enter({ stopMode: 'atr', atrMult: 2 })],
    }), /ATR is unavailable on this candle, so the ATR stop-loss cannot be placed/);
    assert.throws(() => assertProtectionPlan({
        side: BUY, price: 100, atr: 0, leverage: 1,
        actions: [enter({ stopMode: 'percent', slPct: 1, tpMode: 'atr', tpAtrMult: 2 })],
    }), /ATR is unavailable on this candle, so the ATR take-profit cannot be placed/);
    assert.throws(() => assertProtectionPlan({
        side: BUY, price: 100, atr: 1, leverage: 1,
        actions: [enter({ stopMode: 'percent', slPct: 1, tpMode: 'rr', tpRr: 0 })],
    }), /Risk:reward ratio must be a positive number/);
    assert.throws(() => assertProtectionPlan({
        side: BUY, price: 100, atr: 1, leverage: 1,
        actions: [enter({ stopMode: 'percent', slPct: 0 })],
    }), /Stop-loss 0% is invalid/);
});

test('BOT-18: SL/TP computed on the wrong side of the entry price are rejected', () => {
    // A negative points stop flips the stop above the entry for a long.
    assert.throws(() => assertProtectionPlan({
        side: BUY, price: 100, atr: 1, leverage: 1,
        actions: [{ type: 'ENTER_LONG', params: {} }, SL_POINTS(-5)],
    }), /Stop-loss \(105\) is on the wrong side of the entry price \(100\)/);
    // A negative points target flips the target below the entry for a long.
    assert.throws(() => assertProtectionPlan({
        side: BUY, price: 100, atr: 1, leverage: 1,
        actions: [{ type: 'ENTER_LONG', params: {} }, SL_POINTS(5), TP_POINTS(-10)],
    }), /Take-profit \(90\) is on the wrong side of the entry price \(100\)/);
});

test('BOT-18: leveraged entries require a stop-loss unless the strategy explicitly opts out', () => {
    const noStop10x = [enter({ leverage: 10, stopMode: 'pnl', slPnl: 0, tpMode: 'pnl', tpPnl: 0 })];
    assert.throws(() => assertProtectionPlan({ side: BUY, price: 100, atr: 1, leverage: 10, actions: noStop10x }),
        /Leveraged entries \(10x\) and require a stop-loss/);
    assert.throws(() => assertProtectionPlan({ side: BUY, price: 100, atr: 1, leverage: 5, actions: noStop10x }),
        /Leveraged entries \(5x\) and require a stop-loss/);

    // Explicit opt-out on the Enter Position block allows the same plan.
    const optedOut = assertProtectionPlan({
        side: BUY, price: 100, atr: 1, leverage: 10,
        actions: [enter({ leverage: 10, stopMode: 'pnl', slPnl: 0, tpMode: 'pnl', tpPnl: 0, allowNoStop: true })],
    });
    assert.equal(optedOut.sl, null);
    assert.equal(optedOut.tp, null);

    // Unleveraged entries may run without a stop.
    const spot = assertProtectionPlan({ side: BUY, price: 100, atr: 1, leverage: 1, actions: noStop10x });
    assert.equal(spot.sl, null);
});

test('BOT-18: forex protection plan requires a valid stop for margin-traded entries', () => {
    const entryBlock = enter({ stopMode: 'pnl', slPnl: 0, tpMode: 'pnl', tpPnl: 0 });
    assert.throws(() => assertForexProtectionPlan({
        entryBlock, atr: 0.001, protection: { sl: null, tp: null }, side: BUY, entryPrice: 1.10,
    }), /Forex entries are margin-traded and require a stop-loss/);
    // Explicit opt-out is honoured.
    assert.doesNotThrow(() => assertForexProtectionPlan({
        entryBlock: { ...entryBlock, params: { ...entryBlock.params, allowNoStop: true } },
        atr: 0.001, protection: { sl: null, tp: null }, side: BUY, entryPrice: 1.10,
    }));
    // Invalid stop % and ATR-unavailable stops are rejected.
    assert.throws(() => assertForexProtectionPlan({
        entryBlock: enter({ stopMode: 'percent', slPct: 150 }), atr: 0.001,
        protection: { sl: 1.0, tp: null }, side: BUY, entryPrice: 1.10,
    }), /Stop-loss 150% is invalid/);
    assert.throws(() => assertForexProtectionPlan({
        entryBlock: enter({ stopMode: 'atr', atrMult: 2 }), atr: 0,
        protection: { sl: 1.0, tp: null }, side: BUY, entryPrice: 1.10,
    }), /ATR is unavailable/);
    // Wrong-side stop / target.
    assert.throws(() => assertForexProtectionPlan({
        entryBlock, atr: 0.001, protection: { sl: 1.11, tp: null }, side: BUY, entryPrice: 1.10,
    }), /Stop-loss is invalid or on the wrong side/);
    assert.throws(() => assertForexProtectionPlan({
        entryBlock, atr: 0.001, protection: { sl: 1.09, tp: 1.05 }, side: BUY, entryPrice: 1.10,
    }), /Take-profit is invalid or on the wrong side/);
});

function bnStore(tag) {
    return { exchange: 'binance', apiKey: `bot18-${tag}-${Date.now()}-${Math.random()}`, apiSecret: 'secret', testnet: false };
}

test('BOT-18: placeBinanceOrder rejects an invalid protection plan before any exchange order or leverage change', async () => {
    const originalSigned = binance.signedRequest;
    const originalFilters = binance.getExchangeFilters;
    const calls = [];
    binance.getExchangeFilters = async () => ({ stepSize: 0.001, minQty: 0.001, tickSize: 0.1, minNotional: 5 });
    binance.signedRequest = async ({ method, path, params }) => {
        calls.push({ method, path, params });
        if (path === '/fapi/v2/account') return { ok: true, data: { availableBalance: '5000' } };
        throw new Error(`Unexpected Binance call ${method} ${path}`);
    };
    try {
        // Percent stop 150% must never reach the exchange.
        await assert.rejects(
            () => __test.placeBinanceOrder('u1', 'BTCUSDT', 'Buy', 100, 1, [enter({ stopMode: 'percent', slPct: 150 })], bnStore('bad')),
            /Stop-loss 150% is invalid/,
        );
        // Leveraged entry without any stop-loss is refused.
        await assert.rejects(
            () => __test.placeBinanceOrder('u1', 'BTCUSDT', 'Buy', 100, 1, [enter({ leverage: 10, stopMode: 'pnl', slPnl: 0 })], bnStore('nostop')),
            /Leveraged entries \(10x\) and require a stop-loss/,
        );
        assert.equal(calls.some((c) => c.path === '/fapi/v1/order'), false, 'no entry order was sent');
        assert.equal(calls.some((c) => c.path === '/fapi/v1/leverage'), false, 'leverage was not changed before the plan passed validation');
    } finally {
        binance.signedRequest = originalSigned;
        binance.getExchangeFilters = originalFilters;
    }
});

test('BOT-18: the explicit allowNoStop opt-out lets a leveraged entry proceed with no protection orders attached', async () => {
    const originalSigned = binance.signedRequest;
    const originalFilters = binance.getExchangeFilters;
    const calls = [];
    binance.getExchangeFilters = async () => ({ stepSize: 0.001, minQty: 0.001, tickSize: 0.1, minNotional: 5 });
    binance.signedRequest = async ({ method, path, params }) => {
        calls.push({ method, path, params });
        if (path === '/fapi/v2/account') return { ok: true, data: { availableBalance: '5000' } };
        if (path === '/fapi/v1/positionSide/dual') return { ok: true, data: { dualSidePosition: false } };
        if (path === '/fapi/v2/positionRisk') return { ok: true, data: [{ symbol: 'BTCUSDT', positionAmt: '0', leverage: '5', marginType: 'cross' }] };
        if (path === '/fapi/v1/leverageBracket') return { ok: true, data: [{ symbol: 'BTCUSDT', brackets: [{ initialLeverage: 50, notionalCap: 1000000 }] }] };
        if (path === '/fapi/v1/leverage') return { ok: true, data: { leverage: '10' } };
        if (path === '/fapi/v1/order' && method === 'POST') return { ok: true, data: { orderId: 11, status: 'FILLED', avgPrice: '100' } };
        if (path === '/fapi/v1/order' && method === 'GET') return { ok: true, data: { orderId: 11, status: 'FILLED', avgPrice: '100', executedQty: '1' } };
        throw new Error(`Unexpected Binance call ${method} ${path}`);
    };
    try {
        const res = await __test.placeBinanceOrder('u1', 'BTCUSDT', 'Buy', 100, 1,
            [enter({ leverage: 10, stopMode: 'pnl', slPnl: 0, tpMode: 'pnl', tpPnl: 0, allowNoStop: true })], bnStore('opted'));
        assert.equal(res.sl, null);
        assert.equal(res.tp, null);
        assert.equal(res.protection.length, 0, 'no protection orders for an explicit no-stop strategy');
        assert.equal(calls.some((c) => c.path === '/fapi/v1/algoOrder'), false);
        assert.equal(calls.some((c) => c.path === '/fapi/v1/order' && c.method === 'POST'), true, 'entry order placed');
    } finally {
        binance.signedRequest = originalSigned;
        binance.getExchangeFilters = originalFilters;
    }
});

const EUR_USD = {
    symbol: 'EUR_USD', assetClass: 'forex', venue: 'oanda', base: 'EUR', quote: 'USD',
    pipSize: 0.0001, tickSize: 0.00001, lotStep: 1, minSize: 1, marginRate: 0.02, maxLeverage: 50,
    displayPrecision: 5, contractSize: 100000,
};

test('BOT-18: placeOandaOrder refuses a forex entry without a stop (unless opted out) before placing any order', async () => {
    const origOanda = {
        getAccountSummary: oanda.getAccountSummary, placeOrder: oanda.placeOrder,
        setTradeProtection: oanda.setTradeProtection, closeTrade: oanda.closeTrade,
        closePosition: oanda.closePosition, setProtection: oanda.setProtection,
    };
    const origGetInstrument = instruments.getInstrument;
    instruments.getInstrument = async (sym) => (String(sym).toUpperCase() === 'EUR_USD' ? { ...EUR_USD } : null);
    let orders = 0;
    let protects = 0;
    oanda.getAccountSummary = async () => ({ currency: 'USD', equity: 10000, balance: 10000, marginAvailable: 5000 });
    oanda.placeOrder = async () => { orders += 1; return { filled: true, orderId: 'o1', tradeId: 't1', price: 1.1005, units: 1000 }; };
    oanda.setTradeProtection = async () => { protects += 1; return { ok: true }; };
    oanda.closeTrade = async () => ({ closed: true });
    oanda.closePosition = async () => ({ closed: true });
    oanda.setProtection = async () => ({ ok: true });
    const store = { apiToken: 't', accountId: 'acc', venue: 'oanda', exchange: 'oanda' };
    const noStop = [enter({ sizeType: 'fixed_usdt', sizeValue: 1000, stopMode: 'pnl', slPnl: 0, tpMode: 'pnl', tpPnl: 0 })];
    try {
        await assert.rejects(
            () => __test.placeOandaOrder('u1', 'EUR_USD', 'Buy', 1.10, 0.001, noStop, store),
            /Forex entries are margin-traded and require a stop-loss/,
        );
        assert.equal(orders, 0, 'no OANDA order was sent without a valid stop');
        assert.equal(protects, 0);

        // Explicit opt-out proceeds.
        const opted = [enter({ sizeType: 'fixed_usdt', sizeValue: 1000, stopMode: 'pnl', slPnl: 0, tpMode: 'pnl', tpPnl: 0, allowNoStop: true })];
        const res = await __test.placeOandaOrder('u1', 'EUR_USD', 'Buy', 1.10, 0.001, opted, store);
        assert.equal(orders, 1);
        assert.equal(res.sl, null);
        assert.equal(res.tp, null);
        assert.equal(protects, 1, 'setTradeProtection is still called (no-op for null levels)');
    } finally {
        instruments.getInstrument = origGetInstrument;
        Object.assign(oanda, origOanda);
    }
});

test('BOT-18: placeDemoOrder rejects an invalid protection plan before opening the demo position', async () => {
    const origSummary = demoBroker.accountSummary;
    const origOpen = demoBroker.openBotPosition;
    const origFilters = binance.getExchangeFilters;
    let opened = 0;
    demoBroker.accountSummary = async () => ({ equity: 10000, balance: 10000, marginAvailable: 5000 });
    demoBroker.openBotPosition = async () => { opened += 1; return { orderId: 'DM-1', qty: 1, entryPrice: 100 }; };
    binance.getExchangeFilters = async () => ({ stepSize: 0.001, minQty: 0.001, tickSize: 0.1, minNotional: 5 });
    try {
        await assert.rejects(
            () => __test.placeDemoOrder('u1', 'BTCUSDT', 'Buy', 100, 1, [enter({ stopMode: 'percent', slPct: 150 })], { demo: true, userId: 'u1', assetClass: 'crypto' }),
            /Stop-loss 150% is invalid/,
        );
        await assert.rejects(
            () => __test.placeDemoOrder('u1', 'BTCUSDT', 'Buy', 100, 1, [enter({ leverage: 10, stopMode: 'pnl', slPnl: 0 })], { demo: true, userId: 'u1', assetClass: 'crypto' }),
            /Leveraged entries \(10x\) and require a stop-loss/,
        );
        assert.equal(opened, 0, 'demo position was never opened');
    } finally {
        demoBroker.accountSummary = origSummary;
        demoBroker.openBotPosition = origOpen;
        binance.getExchangeFilters = origFilters;
    }
});
