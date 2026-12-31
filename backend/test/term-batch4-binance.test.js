'use strict';

// Batch 4 TERM Binance: TERM-06 (hedge identity), TERM-08 (truthful fills),
// TERM-10 (settings only when explicit), TERM-11 (protection validation),
// TERM-16 (spot SL/TP + orders/cancel routing), TERM-48 (margin code 200).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const terminalOps = require('../terminalOps');
const terminalInput = require('../utils/terminalInput');
const { isBinanceErrorPayload } = require('../utils/binanceResult');

const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const orderRoute = server.slice(server.indexOf("app.post('/api/binance/terminal/order'"), server.indexOf("app.post('/api/binance/terminal/close'"));

test('TERM-48: margin-type {code:200,msg:success} is success, documented errors still throw', () => {
    assert.equal(isBinanceErrorPayload({ code: 200, msg: 'success' }), false);
    assert.equal(isBinanceErrorPayload({ code: -4046, msg: 'No need to change margin type.' }), true);
    assert.equal(isBinanceErrorPayload({ orderId: 123 }), false);
    assert.equal(isBinanceErrorPayload(null), false);
});

test('TERM-10: omitted leverage/marginMode parse as null (do not touch venue settings)', () => {
    const base = { symbol: 'BTCUSDT', side: 'Buy', orderType: 'Market', qty: 0.01 };
    const out = terminalInput.parseTerminalOrderInput(base);
    assert.equal(out.leverage, null);
    assert.equal(out.marginMode, null);
    const explicit = terminalInput.parseTerminalOrderInput({ ...base, leverage: 10, marginMode: 'CROSS' });
    assert.equal(explicit.leverage, 10);
    assert.equal(explicit.marginMode, 'CROSS');
    // Route only calls settings endpoints inside the explicit-settings branch,
    // serialized per account+symbol, with bracket validation.
    assert.match(orderRoute, /if \(leverage != null \|\| marginMode != null\)/);
    assert.match(orderRoute, /leverageGuard\.withSymbolLock/);
    assert.match(orderRoute, /leverageGuard\.bracketMaxLeverage/);
    assert.match(orderRoute, /settingsChanged/);
    assert.doesNotMatch(orderRoute, /await binanceTerminalRequest\(store, 'POST', '\/fapi\/v1\/leverage', \{ symbol, leverage \}\);\s*\} catch/);
});

test('TERM-11: protection validation rejects wrong side, one-tick distance, crossed legs, missing reference', () => {
    const v = terminalOps.validateProtectionTriggers;
    const long = { side: 'Buy', markPrice: 100 };
    assert.throws(() => v(long, 101, 0), /Stop-loss must be below/);
    assert.throws(() => v(long, 0, 99), /Take-profit must be above/);
    assert.throws(() => v(long, 99.99, 0, { tickSize: 0.01 }), /within one tick/);
    assert.throws(() => v(long, 105, 102), /Stop-loss must be below|crossed/);
    assert.throws(() => v({ side: 'Buy', markPrice: 0 }, 90, 0), /no reference price/);
    const short = { side: 'Sell', markPrice: 100 };
    assert.throws(() => v(short, 99, 0), /Stop-loss must be above/);
    assert.throws(() => v(short, 0, 101), /Take-profit must be below/);
    v(long, 90, 110, { tickSize: 0.01 });
    v(short, 110, 90, { tickSize: 0.01 });
    // Entry route validates before entry against limit/executable reference.
    assert.match(orderRoute, /validateProtectionTriggers\(/);
    assert.match(orderRoute, /bookTicker/);
});

test('TERM-06: hedge legs stay separate in positions and algo matching', () => {
    const risk = [
        { symbol: 'BTCUSDT', positionAmt: '0.5', positionSide: 'LONG', entryPrice: '100', markPrice: '110', leverage: '10' },
        { symbol: 'BTCUSDT', positionAmt: '-0.25', positionSide: 'SHORT', entryPrice: '105', markPrice: '110', leverage: '10' },
    ];
    const algos = [
        { symbol: 'BTCUSDT', side: 'SELL', positionSide: 'LONG', type: 'STOP_MARKET', triggerPrice: '90' },
        { symbol: 'BTCUSDT', side: 'BUY', positionSide: 'SHORT', type: 'STOP_MARKET', triggerPrice: '120' },
    ];
    const positions = terminalOps.positionsFromRisk(risk, algos);
    assert.equal(positions.length, 2);
    const long = positions.find((p) => p.positionSide === 'LONG');
    const short = positions.find((p) => p.positionSide === 'SHORT');
    assert.equal(long.stopLoss, 90);
    assert.equal(short.stopLoss, 120);
    assert.equal(long.size, 0.5);
    assert.equal(short.size, 0.25);
    // Unattributed algo in hedge mode belongs to neither leg.
    const unattributed = [{ symbol: 'BTCUSDT', side: 'SELL', type: 'STOP_MARKET', triggerPrice: '80' }];
    const hedged = terminalOps.positionsFromRisk(risk, unattributed, false, true);
    assert.equal(hedged.find((p) => p.positionSide === 'LONG').stopLoss, 0);
    // One-way BOTH attribution still matches the single leg.
    const oneWay = terminalOps.positionsFromRisk(
        [{ symbol: 'BTCUSDT', positionAmt: '0.5', positionSide: 'BOTH', entryPrice: '100', markPrice: '110', leverage: '10' }],
        [{ symbol: 'BTCUSDT', side: 'SELL', positionSide: 'BOTH', type: 'STOP_MARKET', triggerPrice: '90' }],
        false, false,
    );
    assert.equal(oneWay[0].stopLoss, 90);
});

test('TERM-08/16: spot fill is verbatim, spot SL/TP rejects, orders list covers spot+algo, cancel routes by kind', () => {
    assert.match(orderRoute, /const executedQty = Number\(order\.executedQty \?\? 0\) \|\| 0;/);
    assert.doesNotMatch(orderRoute, /Number\(order\.executedQty\) \|\| finalQty/);
    assert.match(orderRoute, /Stop-loss\/take-profit is not supported for Binance Spot/);
    assert.match(server, /binanceTerminalAlgoOrders\(store\)/);
    assert.match(server, /'\/api\/v3\/openOrders'/);
    assert.match(server, /kind: 'algo'/);
    assert.match(server, /'DELETE', '\/fapi\/v1\/algoOrder', \{ symbol, algoId: orderId \}/);
    assert.match(server, /'DELETE', '\/api\/v3\/order', \{ symbol, orderId \}, 'spot'/);
    // Idempotency key reaches the venue as the client order id on both markets.
    assert.match(orderRoute, /spotParams\.newClientOrderId = idemKey/);
    assert.match(orderRoute, /entryParams\.newClientOrderId = idemKey/);
    // Account identity is verified before execution (TERM-18 backend half).
    assert.match(orderRoute, /verifyProtectionAccount\(req, res, \{ mode: 'crypto', allowed: \['binance:mainnet'\] \}\)/);
});
