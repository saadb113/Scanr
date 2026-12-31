'use strict';

// TERM-09: unsafe enum coercion — unknown side/type/mode or negative SL/TP must
// be rejected, never silently turned into BUY / MARKET / 0.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const models = require('../models');
const demoBroker = require('../demo_broker');
const ti = require('../utils/terminalInput');

const chain = (v) => { const p = Promise.resolve(v); p.lean = () => p; p.select = () => p; p.sort = () => p; p.limit = () => p; return p; };
const base = { symbol: 'BTCUSDT', side: 'Buy', orderType: 'Market', qty: 1 };

test('TERM-09: terminal order input accepts documented values/aliases and normalises them explicitly', () => {
    let out = ti.parseTerminalOrderInput({ ...base, side: 'Sell', orderType: 'Limit', price: 100, sl: 95, tp: 110, leverage: 10, marginMode: 'CROSS' });
    assert.equal(out.side, 'SELL'); assert.equal(out.sideLabel, 'Sell'); assert.equal(out.orderType, 'LIMIT'); assert.equal(out.orderTypeLabel, 'Limit');
    assert.equal(out.marginMode, 'CROSS'); assert.equal(out.leverage, 10); assert.equal(out.sl, 95); assert.equal(out.tp, 110); assert.equal(out.market, 'futures');
    assert.equal(ti.parseTerminalOrderInput({ ...base, side: 'sell' }).side, 'SELL');
    assert.equal(ti.parseTerminalOrderInput({ ...base, side: 'SHORT' }).side, 'SELL');
    assert.equal(ti.parseTerminalOrderInput({ ...base, side: 'long' }).side, 'BUY');
    assert.equal(ti.parseTerminalOrderInput({ ...base, orderType: 'limit', price: 5 }).orderType, 'LIMIT');
    assert.equal(ti.parseTerminalOrderInput({ ...base, marginMode: 'crossed' }).marginMode, 'CROSS');
    assert.equal(ti.parseTerminalOrderInput({ ...base, marginMode: 'isolated' }).marginMode, 'ISOLATED');
    assert.equal(ti.parseTerminalOrderInput({ ...base }).marginMode, null, 'TERM-10: omitted mode means do not touch the venue setting');
    assert.equal(ti.parseTerminalOrderInput({ ...base }).leverage, null, 'TERM-10: omitted leverage means do not touch the venue setting');
    assert.equal(ti.parseTerminalOrderInput({ ...base, market: 'spot' }).market, 'spot');
    assert.equal(ti.parseTerminalOrderInput({ ...base, sl: '', tp: null }).sl, 0);
});

test('TERM-09: unknown sides / order types / margin modes, negative SL/TP and bad numbers are rejected (never defaulted)', () => {
    const bad = [
        [{ ...base, side: 'SIDEWAYS' }, /Invalid order side "SIDEWAYS"/],
        [{ ...base, side: 'SEL' }, /Invalid order side/],
        [{ ...base, side: '' }, /Invalid order side/],
        [{ ...base, side: null }, /Invalid order side/],
        [{ ...base, side: undefined }, /Invalid order side/],
        [{ ...base, side: 'SELL' }, null], // documented alias -> accepted (case-insensitive)
        [{ ...base, orderType: 'limt' }, /Invalid order type "limt"/],
        [{ ...base, orderType: '' }, /Invalid order type/],
        [{ ...base, orderType: null }, /Invalid order type/],
        [{ ...base, marginMode: 'hedge' }, /Invalid margin mode "hedge"/],
        [{ ...base, sl: -5 }, /Stop loss must be zero \(off\) or a positive number/],
        [{ ...base, tp: -0.1 }, /Take profit must be zero \(off\) or a positive number/],
        [{ ...base, sl: 'abc' }, /Stop loss must be zero/],
        [{ ...base, qty: 0 }, /Quantity must be a positive number/],
        [{ ...base, qty: -1 }, /Quantity must be a positive number/],
        [{ ...base, orderType: 'Limit' }, /Limit price is required/],
        [{ ...base, price: -10 }, /Price must be a positive number/],
        [{ ...base, leverage: 0 }, /Leverage must be between 1 and 125/],
        [{ ...base, leverage: 200 }, /Leverage must be between 1 and 125/],
        [{ ...base, market: 'options' }, /Invalid market "options"/],
        [{ ...base, symbol: '' }, /Symbol is required/],
    ];
    for (const [body, rx] of bad) {
        if (rx === null) {
            assert.equal(ti.parseTerminalOrderInput(body).side, 'SELL');
            continue;
        }
        assert.throws(() => ti.parseTerminalOrderInput(body), rx, JSON.stringify(body));
    }
});

test('TERM-09: demo broker placeOrder rejects a typo side/type and negative SL before touching prices or orders', async () => {
    const orig = {
        accFindOne: models.DemoAccount.findOne, posFind: models.DemoPosition.find, ordFind: models.DemoOrder.find,
    };
    models.DemoAccount.findOne = () => chain({ userId: 'u-demo', balance: 10000, startingBalance: 10000, orderSeq: 0 });
    models.DemoPosition.find = () => chain([]);
    models.DemoOrder.find = () => chain([]);
    let dataCalls = 0;
    try {
        // Any attempt to reach pricing / persistence would fail loudly with these mocks.
        for (const [body, rx] of [
            [{ symbol: 'BTCUSDT', side: 'SIDEWAYS', orderType: 'Market', qty: 1 }, /Invalid order side "SIDEWAYS"/],
            [{ symbol: 'BTCUSDT', side: '', orderType: 'Market', qty: 1 }, /Invalid order side/],
            [{ symbol: 'BTCUSDT', side: 'Buy', orderType: 'limt', qty: 1 }, /Invalid order type "limt"/],
            [{ symbol: 'BTCUSDT', side: 'Buy', orderType: 'Market', qty: 1, sl: -5 }, /Stop loss must be zero/],
            [{ symbol: 'BTCUSDT', side: 'Buy', orderType: 'Market', qty: 1, marginMode: 'hedge' }, /Invalid margin mode/],
            [{ symbol: 'BTCUSDT', side: 'Buy', orderType: 'Market', qty: 1, leverage: 500 }, /Leverage must be between 1 and 125/],
        ]) {
            await assert.rejects(() => demoBroker.placeOrder('u-demo', body), rx, JSON.stringify(body));
            dataCalls += 1;
        }
        assert.equal(dataCalls, 6, 'all six invalid demo orders were rejected by the strict parser');
    } finally {
        models.DemoAccount.findOne = orig.accFindOne; models.DemoPosition.find = orig.posFind; models.DemoOrder.find = orig.ordFind;
    }
});

test('TERM-09: Binance terminal route, OANDA route and demo broker all parse through the strict allow-list', () => {
    const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    const server = read('server.js');
    const oandaRoutes = read('oanda_routes.js');
    const demo = read('demo_broker.js');
    assert.match(server, /terminalInput\.parseTerminalOrderInput\(body\)/, 'Binance terminal order route uses strict parsing');
    assert.ok(!server.includes("const side = body.side === 'Sell' ? 'SELL' : 'BUY';"), 'old Binance side coercion removed');
    assert.ok(!server.includes("const orderType = body.orderType === 'Limit' ? 'LIMIT' : 'MARKET';"), 'old Binance type coercion removed');
    assert.match(oandaRoutes, /terminalInput\.parseOrderSide\(body\.side\)/);
    assert.match(oandaRoutes, /terminalInput\.parseOrderType\(body\.orderType\)/);
    assert.ok(!oandaRoutes.includes("/sell|short/i.test(String(body.side || '')) ? 'Sell' : 'Buy'"), 'old OANDA side coercion removed');
    assert.match(demo, /terminalInput\.parseOrderSide\(body\.side\)/);
    assert.match(demo, /terminalInput\.parseOrderType\(body\.orderType\)/);
    assert.ok(!demo.includes("/sell|short/i.test(String(body.side || '')) ? 'Sell' : 'Buy'"), 'old demo side coercion removed');
});
