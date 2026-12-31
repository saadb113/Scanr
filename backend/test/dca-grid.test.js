'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const dcaBot = require('../dcaBot');
const gridBot = require('../gridBot');
const brokerLib = require('../botBroker');
const dcaRoutes = require('../dca_routes');
const gridRoutes = require('../grid_routes');

test('DCA safety order plan: geometric trigger gaps and scaled sizes', () => {
    const plan = dcaBot.__test.computeSafetyPlan({
        direction: 'long', maxSafetyOrders: 3, priceDeviationPct: 5, priceDeviationScale: 1.2,
        safetyOrderSize: 50, safetyOrderSizeScale: 2,
    }, 100);
    assert.equal(plan.length, 3);
    assert.ok(Math.abs(plan[0].triggerPrice - 95) < 1e-9);
    assert.ok(Math.abs(plan[1].triggerPrice - 89.3) < 1e-9);
    assert.ok(Math.abs(plan[2].triggerPrice - 82.8704) < 1e-9);
    assert.deepEqual(plan.map((p) => p.size), [50, 100, 200]);
});

test('DCA short safety order plan mirrors triggers above the base price', () => {
    const plan = dcaBot.__test.computeSafetyPlan({
        direction: 'short', maxSafetyOrders: 2, priceDeviationPct: 5, priceDeviationScale: 1,
        safetyOrderSize: 100, safetyOrderSizeScale: 1,
    }, 100);
    assert.ok(Math.abs(plan[0].triggerPrice - 105) < 1e-9);
    assert.ok(Math.abs(plan[1].triggerPrice - 110.25) < 1e-9);
});

test('DCA blended average entry is quantity-weighted and drives TP / SL', () => {
    const avg = dcaBot.takeProfitPrice && dcaBot.__test.averageEntry([{ price: 100, qty: 1 }, { price: 90, qty: 2 }]);
    assert.ok(Math.abs(avg.averageEntryPrice - 280 / 3) < 1e-9);
    assert.equal(avg.totalQty, 3);
    assert.ok(Math.abs(dcaBot.takeProfitPrice(avg.averageEntryPrice, 'long', 2) - (280 / 3) * 1.02) < 1e-9);
    assert.ok(Math.abs(dcaBot.stopLossPrice(avg.averageEntryPrice, 'long', 5) - (280 / 3) * 0.95) < 1e-9);
    assert.ok(Math.abs(dcaBot.takeProfitPrice(100, 'short', 2) - 98) < 1e-9);
    assert.ok(Math.abs(dcaBot.stopLossPrice(100, 'short', 5) - 105) < 1e-9);
    assert.equal(dcaBot.stopLossPrice(100, 'long', 0), 0);
});

test('DCA preview reports worst-case capital when every safety order fills', () => {
    const preview = dcaBot.__test.previewDca({
        direction: 'long', baseOrderSize: 100, safetyOrderSize: 50, safetyOrderSizeScale: 2,
        maxSafetyOrders: 3, priceDeviationPct: 5, priceDeviationScale: 1.2, takeProfitPct: 2, stopLossPct: 5,
    }, 100);
    assert.equal(preview.totalCapital, 450);
    assert.equal(preview.safetyOrders.length, 3);
    const qty = 1 + 50 / 95 + 100 / 89.3 + 200 / 82.8704;
    assert.ok(Math.abs(preview.averageEntryIfAllFilled - 450 / qty) < 1e-6);
    // DCA-37: net take-profit is the engine default, so preview TP sits
    // above the gross +2% level (fees grossed up), not exactly at it.
    assert.equal(preview.netTakeProfit, true);
    assert.ok(preview.takeProfitIfAllFilled > preview.averageEntryIfAllFilled * 1.02);
    assert.ok(preview.takeProfitIfAllFilled < preview.averageEntryIfAllFilled * 1.03);
    assert.ok(preview.stopLossIfAllFilled < preview.averageEntryIfAllFilled);
    assert.ok(preview.maxLossAtStopIfAllFilled < 0);
});

test('Grid arithmetic and geometric level formulas', () => {
    const a = gridBot.__test.computeGridLevels({ lowerPrice: 90, upperPrice: 110, gridCount: 5, gridMode: 'arithmetic' });
    assert.deepEqual(a, [90, 95, 100, 105, 110]);
    const g = gridBot.__test.computeGridLevels({ lowerPrice: 100, upperPrice: 121, gridCount: 3, gridMode: 'geometric' });
    assert.ok(Math.abs(g[1] - 110) < 1e-9);
    assert.ok(Math.abs(g[2] - 121) < 1e-9);
    const g5 = gridBot.__test.computeGridLevels({ lowerPrice: 100, upperPrice: 200, gridCount: 5, gridMode: 'geometric' });
    for (let i = 1; i < g5.length; i += 1) assert.ok(Math.abs(g5[i] / g5[i - 1] - g5[1] / g5[0]) < 1e-9);
    assert.throws(() => gridBot.__test.computeGridLevels({ lowerPrice: 110, upperPrice: 90, gridCount: 5 }), /invalid/i);
});

test('Grid preview: per-level qty, capital, margin, initial sides and cycle profit', () => {
    const p = gridBot.__test.previewGrid({ lowerPrice: 90, upperPrice: 110, gridCount: 5, investmentAmount: 500, gridMode: 'arithmetic', direction: 'neutral', leverage: 2 }, 102);
    assert.equal(p.levels.length, 5);
    assert.equal(p.levels[0].side, 'buy');
    assert.equal(p.levels[2].side, 'buy');
    assert.equal(p.levels[3].side, '');
    assert.ok(Math.abs(p.levels[0].qty - (500 / 5) / 90) < 1e-12);
    assert.equal(p.totalCapital, 500);
    assert.equal(p.marginRequired, 250);
    // average completed-cycle profit across the 4 pairs for 100 USDT per level
    let profit = 0;
    for (let i = 0; i < 4; i += 1) profit += (5) * ((100) / (90 + i * 5));
    assert.ok(Math.abs(p.estimatedProfitPerCycle - profit / 4) < 1e-9);
    const s = gridBot.__test.previewGrid({ lowerPrice: 90, upperPrice: 110, gridCount: 5, investmentAmount: 500, gridMode: 'arithmetic', direction: 'short', leverage: 1 }, 92);
    assert.equal(s.levels[0].side, '');
    assert.equal(s.levels[1].side, 'sell');
});

test('Broker helpers normalise sides and terminal order states', () => {
    assert.equal(brokerLib.normalizeSide('Buy'), 'buy');
    assert.equal(brokerLib.normalizeSide('SELL'), 'sell');
    assert.equal(brokerLib.normalizeOrderStatus('NEW'), 'OPEN');
    assert.equal(brokerLib.normalizeOrderStatus('PARTIALLY_FILLED'), 'PARTIALLY_FILLED');
    assert.equal(brokerLib.normalizeOrderStatus('FILLED'), 'FILLED');
    assert.equal(brokerLib.normalizeOrderStatus('EXPIRED_IN_MATCH'), 'EXPIRED');
    assert.equal(brokerLib.isTerminalStatus('FILLED'), true);
    assert.equal(brokerLib.isTerminalStatus('OPEN'), false);
});

test('DCA route config parsing validates and clamps fields', () => {
    const binance = { venue: 'binance', exchangeAccount: 'binance:mainnet', direction: 'long' };
    const cfg = dcaRoutes.parseConfig({ ...binance, symbol: 'btcusdt', baseOrderSize: 100, safetyOrderSize: 50, maxSafetyOrders: 99, priceDeviationPct: 5, takeProfitPct: 2, cooldownAfterCloseMinutes: -5 });
    assert.equal(cfg.symbol, 'BTCUSDT');
    assert.equal(cfg.venue, 'binance');
    assert.equal(cfg.exchangeAccount, 'binance:mainnet');
    assert.equal(cfg.maxSafetyOrders, 20);
    assert.equal(cfg.cooldownAfterCloseMinutes, 0);
    assert.throws(() => dcaRoutes.parseConfig({ ...binance, symbol: 'BTCUSDT', baseOrderSize: 0, takeProfitPct: 2 }), /Base order size/);
    assert.throws(() => dcaRoutes.parseConfig({ ...binance, symbol: 'BTCUSDT', baseOrderSize: 10, maxSafetyOrders: 3, safetyOrderSize: 0, priceDeviationPct: 2, takeProfitPct: 2 }), /safety order size/);
    const fx = dcaRoutes.parseConfig({ symbol: 'EUR_USD', venue: 'oanda', exchangeAccount: 'oanda:live', direction: 'long', baseOrderSize: 1000, safetyOrderSize: 100, priceDeviationPct: 1, takeProfitPct: 0.5 });
    assert.equal(fx.venue, 'oanda');
    assert.equal(fx.exchangeAccount, 'oanda:live');
    // Fail closed on missing / unknown / cross-venue account, venue or direction [DCA-19, BOT-47]
    assert.throws(() => dcaRoutes.parseConfig({ symbol: 'BTCUSDT', direction: 'long', baseOrderSize: 100, takeProfitPct: 2 }), /valid venue|execution account/i);
    assert.throws(() => dcaRoutes.parseConfig({ symbol: 'BTCUSDT', venue: 'binance', exchangeAccount: 'binance:testnet', direction: 'long', baseOrderSize: 100, takeProfitPct: 2 }), /not a valid Binance account/i);
    assert.throws(() => dcaRoutes.parseConfig({ symbol: 'BTCUSDT', venue: 'binance', exchangeAccount: 'oanda:live', direction: 'long', baseOrderSize: 100, takeProfitPct: 2 }), /not a valid Binance account/i);
    assert.throws(() => dcaRoutes.parseConfig({ symbol: 'BTCUSDT', venue: 'kraken', exchangeAccount: 'binance:mainnet', direction: 'long', baseOrderSize: 100, takeProfitPct: 2 }), /valid venue/i);
    assert.throws(() => dcaRoutes.parseConfig({ symbol: 'BTCUSDT', venue: 'binance', exchangeAccount: 'binance:mainnet', direction: 'sideways', baseOrderSize: 100, takeProfitPct: 2 }), /direction/i);
    // [DCA-13] Extreme-but-individually-accepted values that produce zero/negative ladder prices are rejected.
    assert.throws(() => dcaRoutes.parseConfig({ ...binance, symbol: 'BTCUSDT', baseOrderSize: 100, safetyOrderSize: 10, maxSafetyOrders: 5, priceDeviationPct: 90, priceDeviationScale: 20, takeProfitPct: 2 }), /zero or negative/i);
    assert.throws(() => dcaRoutes.parseConfig({ ...binance, direction: 'short', symbol: 'BTCUSDT', baseOrderSize: 100, safetyOrderSize: 10, priceDeviationPct: 1, takeProfitPct: 500 }), /Take profit %/i);
});

test('Grid route config parsing validates ranges and modes', () => {
    const binance = { venue: 'binance', exchangeAccount: 'binance:mainnet', direction: 'neutral' };
    const cfg = gridRoutes.parseConfig({ ...binance, symbol: 'ETHUSDT', lowerPrice: 90, upperPrice: 110, gridCount: 500, investmentAmount: 500, gridMode: 'geometric', direction: 'short', leverage: 500 });
    assert.equal(cfg.gridCount, 200);
    assert.equal(cfg.gridMode, 'geometric');
    assert.equal(cfg.direction, 'short');
    assert.equal(cfg.leverage, 125);
    assert.equal(cfg.venue, 'binance');
    assert.throws(() => gridRoutes.parseConfig({ ...binance, symbol: 'ETHUSDT', lowerPrice: 110, upperPrice: 90, gridCount: 10, investmentAmount: 100 }), /invalid/i);
    assert.throws(() => gridRoutes.parseConfig({ ...binance, symbol: 'ETHUSDT', lowerPrice: 90, upperPrice: 110, gridCount: 10, investmentAmount: 0 }), /Investment/);
    // Fail closed: no implicit live account or guessed direction [BOT-47, DCA-19]
    assert.throws(() => gridRoutes.parseConfig({ symbol: 'ETHUSDT', lowerPrice: 90, upperPrice: 110, gridCount: 10, investmentAmount: 100, direction: 'neutral' }), /execution account/i);
    assert.throws(() => gridRoutes.parseConfig({ venue: 'binance', exchangeAccount: 'demo2', symbol: 'ETHUSDT', lowerPrice: 90, upperPrice: 110, gridCount: 10, investmentAmount: 100, direction: 'neutral' }), /not a valid Binance account/i);
    assert.throws(() => gridRoutes.parseConfig({ ...binance, symbol: 'ETHUSDT', lowerPrice: 90, upperPrice: 110, gridCount: 10, investmentAmount: 100, direction: 'diagonal' }), /direction/i);
});
