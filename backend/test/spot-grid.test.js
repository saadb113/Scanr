'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const sg = require('../spotGrid');
const bt = require('../spotGridBacktest');
const routes = require('../grid_routes');

const T = sg.__test;

test('spot grid levels: arithmetic and geometric spacing, 2–100 limit', () => {
    const a = T.computeSpotLevels({ lowerPrice: 100, upperPrice: 140, gridCount: 5, gridMode: 'arithmetic' });
    assert.deepEqual(a, [100, 108, 116, 124, 132, 140]);
    const g = T.computeSpotLevels({ lowerPrice: 100, upperPrice: 200, gridCount: 3, gridMode: 'geometric' });
    assert.equal(g.length, 4);
    assert.ok(Math.abs(g[1] - 100 * Math.cbrt(2)) < 1e-6);
    assert.equal(g[0], 100); assert.equal(g[3], 200);
    assert.throws(() => T.computeSpotLevels({ lowerPrice: 110, upperPrice: 90, gridCount: 5 }), /invalid/i);
    assert.throws(() => T.computeSpotLevels({ lowerPrice: 90, upperPrice: 110, gridCount: 101 }), /2 and 100/i);
    assert.throws(() => T.computeSpotLevels({ lowerPrice: 90, upperPrice: 110, gridCount: 1 }), /2 and 100/i);
});

test('profit per grid after fees matches Altrady sample (46.51–71.71, 15 grids, geometric, 0.1% fee → 2.73%)', () => {
    const p = T.profitPerStepAfterFeesPct({ lowerPrice: 46.51, upperPrice: 71.71, gridCount: 15, gridMode: 'geometric', feeRate: 0.001 });
    assert.ok(Math.abs(p - 2.727) < 0.02, `got ${p}`);
    assert.equal(p.toFixed(2), '2.73');
    const a = T.profitPerStepAfterFeesPct({ lowerPrice: 100, upperPrice: 120, gridCount: 10, gridMode: 'arithmetic', feeRate: 0.001 });
    assert.ok(Math.abs(a - ((20 / 10) / 110 * 100 - 0.2)) < 1e-6);
    // zero fee gives the raw spacing ((121/100)^(1/10) − 1)
    const raw = (Math.pow(1.21, 0.1) - 1) * 100;
    assert.ok(Math.abs(T.profitPerStepAfterFeesPct({ lowerPrice: 100, upperPrice: 121, gridCount: 10, gridMode: 'geometric', feeRate: 0 }) - raw) < 1e-9);
});

test('initial allocation matches Altrady equal-coin sizing (SOL 49.92–62.57, 5 grids, $500, price 60.426 → about 22.1% SOL / 77.9% USDT, ~1.83 SOL initial buy)', () => {
    const a = T.allocationFor({ lowerPrice: 49.92, upperPrice: 62.57, gridCount: 5, gridMode: 'arithmetic', investmentAmount: 500, currentPrice: 60.426, feeRate: 0.001 });
    assert.equal(a.rawLevels.length, 6, '6 raw levels');
    assert.equal(a.levels.length, 5, 'near-price level skipped');
    assert.equal(a.buys, 4); assert.equal(a.sells, 1);
    assert.ok(Math.abs(a.baseFraction * 100 - 22.12) < 0.05, `base ${a.baseFraction * 100}`);
    assert.ok(Math.abs(a.baseQty - 1.83) < 0.01, `initial buy ${a.baseQty}`);
    assert.ok(Math.abs(a.orderQty - 1.812) < 0.01, `order qty ${a.orderQty}`);
    assert.ok(Math.abs(a.baseBudget + a.quoteBudget - 500) < 1e-9);
    assert.ok(a.minBuyNotional > 90, 'each buy order is well above the $5 exchange minimum');
    const p = T.previewSpotGrid({ lowerPrice: 49.92, upperPrice: 62.57, gridCount: 5, gridMode: 'arithmetic', investmentAmount: 500, takeProfitEnabled: true, takeProfitPrice: 64.16, stopLossEnabled: true, stopLossPrice: 48.83 }, 60.426, { tickSize: 0.01, minNotional: 5 });
    assert.equal(p.levels.length, 5); assert.equal(p.buys, 4); assert.equal(p.sells, 1);
    assert.equal(p.levels[0].side, 'buy'); assert.equal(p.levels[4].side, 'sell');
    assert.ok(Math.abs(p.baseAllocationPct - 22.12) < 0.05);
    assert.equal(p.minInvestment, 25);
    assert.ok(p.inRange);
    // A tiny $20 investment with 5 grids is genuinely too small for $5 minimum orders.
    const tiny = T.allocationFor({ lowerPrice: 49.92, upperPrice: 62.57, gridCount: 5, gridMode: 'arithmetic', investmentAmount: 20, currentPrice: 60.426, feeRate: 0.001 });
    assert.ok(tiny.minBuyNotional < 5);
});

test('default TP / SL sit 2.5% of price beyond the range, tick-rounded', () => {
    const d = T.defaultTakeProfitStopLoss({ lowerPrice: 46.51, upperPrice: 71.71, price: 59.08, tickSize: 0.01 });
    assert.ok(Math.abs(d.takeProfitPrice - 73.18) <= 0.011, `tp ${d.takeProfitPrice}`);
    assert.ok(Math.abs(d.stopLossPrice - 45.03) <= 0.011, `sl ${d.stopLossPrice}`); // 46.51 − 1.477 = 45.033 → 45.03
    const d2 = T.defaultTakeProfitStopLoss({ lowerPrice: 100, upperPrice: 200, price: 150 });
    assert.equal(d2.takeProfitPrice, 203.75); assert.equal(d2.stopLossPrice, 96.25);
});

test('spot config: defaults, normalisation and validation', () => {
    assert.throws(() => routes.parseSpotConfig({ exchangeAccount: 'binance:mainnet', symbol: 'SOLUSDT', lowerPrice: 46.51, upperPrice: 71.71, gridCount: 500, investmentAmount: 1000 }), /Grid quantity must be between 2 and 100/);
    const c = routes.parseSpotConfig({ exchangeAccount: 'binance:mainnet', symbol: 'SOLUSDT', lowerPrice: 46.51, upperPrice: 71.71, gridCount: 100, investmentAmount: 1000 });
    assert.equal(c.spotGrid, true); assert.equal(c.gridCount, 100); assert.equal(c.gridMode, 'geometric'); assert.equal(c.fundingMode, 'quote');
    assert.equal(c.takeProfitEnabled, true); assert.equal(c.stopLossEnabled, true); assert.equal(c.autoTopUpFees, false);
    assert.equal(c.baseAsset, 'SOL'); assert.equal(c.quoteAsset, 'USDT'); assert.equal(c.leverage, 1); assert.equal(c.direction, 'long') // GRID-14: spot grid is long-only, formerly mislabelled neutral;
    assert.equal(c.name, 'SOLUSDT Grid Bot'); assert.equal(c.behaviorOnTp, 'convert_quote'); assert.equal(c.behaviorOnSl, 'convert_quote');
    assert.throws(() => routes.parseSpotConfig({ exchangeAccount: 'binance:mainnet', symbol: 'SOLUSDT', lowerPrice: 46.51, upperPrice: 71.71, gridCount: 1, investmentAmount: 100 }), /Grid quantity must be between 2 and 100/);
    const c2 = routes.parseSpotConfig({ exchangeAccount: 'binance:mainnet', symbol: 'SOLUSDT', lowerPrice: 46.51, upperPrice: 71.71, gridCount: 2, investmentAmount: 100, fundingMode: 'both', takeProfitEnabled: false, stopLossEnabled: false, autoCloseEnabled: true, autoCloseHours: 50000, autoTopUpFees: true, behaviorOnTp: 'convert_base', behaviorOnSl: 'cancel', gridMode: 'arithmetic', name: '  My SOL grid  ' });
    assert.equal(c2.gridCount, 2); assert.equal(c2.fundingMode, 'both'); assert.equal(c2.takeProfitEnabled, false); assert.equal(c2.stopLossEnabled, false);
    assert.equal(c2.autoCloseEnabled, true); assert.equal(c2.autoCloseHours, 8760); assert.equal(c2.autoTopUpFees, true);
    assert.equal(c2.behaviorOnTp, 'convert_base'); assert.equal(c2.behaviorOnSl, 'cancel'); assert.equal(c2.gridMode, 'arithmetic'); assert.equal(c2.name, 'My SOL grid');
    assert.throws(() => routes.parseSpotConfig({ exchangeAccount: 'binance:mainnet', symbol: 'SOLUSDT', lowerPrice: 100, upperPrice: 50, gridCount: 10, investmentAmount: 100 }), /invalid/i);
    assert.throws(() => routes.parseSpotConfig({ exchangeAccount: 'binance:mainnet', symbol: 'SOLUSDT', lowerPrice: 90, upperPrice: 110, gridCount: 10, investmentAmount: 100, takeProfitPrice: 105 }), /higher than the upper/i);
    assert.throws(() => routes.parseSpotConfig({ exchangeAccount: 'binance:mainnet', symbol: 'SOLUSDT', lowerPrice: 90, upperPrice: 110, gridCount: 10, investmentAmount: 100, stopLossPrice: 95 }), /lower than the lower/i);
    assert.throws(() => routes.parseSpotConfig({ exchangeAccount: 'binance:mainnet', symbol: 'SOLUSDT', lowerPrice: 90, upperPrice: 110, gridCount: 10, investmentAmount: 0 }), /Investment/i);
    assert.throws(() => routes.parseSpotConfig({ exchangeAccount: 'binance:mainnet', symbol: 'EUR_USD', lowerPrice: 1.1, upperPrice: 1.2, gridCount: 10, investmentAmount: 100 }), /spot pair/i);
    // legacy parse still clamps to 200 for old futures grids
    const legacy = routes.parseConfig({ venue: 'binance', exchangeAccount: 'binance:mainnet', symbol: 'ETHUSDT', lowerPrice: 90, upperPrice: 110, gridCount: 500, investmentAmount: 500, gridMode: 'geometric', direction: 'short' });
    assert.equal(legacy.gridCount, 200); assert.equal(legacy.spotGrid, undefined);
});

test('backtest engine: runs on synthetic candles, returns all Altrady metrics and an equity curve', () => {
    const candles = [];
    let p = 100; const start = Date.UTC(2026, 11, 20);
    for (let i = 0; i < 240; i += 1) {
        p += Math.sin(i / 7) * 0.9 + 0.02;
        const o = p; const c = p + Math.sin(i / 3) * 0.4; const h = Math.max(o, c) + 0.8; const l = Math.min(o, c) - 0.8;
        candles.push({ t: start + i * 3600000, o, h, l, c, v: 1000 });
    }
    const cfg = { symbol: 'TESTUSDT', lowerPrice: 88, upperPrice: 114, gridCount: 12, gridMode: 'geometric', investmentAmount: 1000, days: 10, feeRate: 0.001, tickSize: 0.01, lotSize: 0.001, interval: '1h', takeProfitEnabled: false, stopLossEnabled: false, fundingMode: 'quote' };
    const r = bt.runBacktest(candles, cfg);
    assert.equal(r.ok, true);
    assert.ok(r.curve.length > 2 && r.curve.length <= candles.length);
    for (const k of ['netPnl', 'netPnlPct', 'gridProfit', 'initialProfit', 'initialPositionProfit', 'floatingPnl', 'maxDrawdownPct', 'buys', 'sells', 'feesPaid']) assert.ok(Number.isFinite(r.metrics[k]), k);
    assert.ok(r.metrics.buys + r.metrics.sells > 0, 'should trade');
    assert.ok(r.metrics.feesPaid > 0);
    assert.ok(r.metrics.maxDrawdownPct >= 0);
    assert.equal(r.metrics.closedReason, 'period_end');
    assert.ok(Math.abs(r.metrics.netPnl - (r.metrics.initialProfit + r.metrics.gridProfit + r.metrics.floatingPnl)) < 1e-4, 'net = initial + grid + floating');
});

test('backtest engine: take profit closes the whole grid and stop loss caps losses', () => {
    const start = Date.UTC(2026, 0, 1);
    const up = [100, 101, 102, 104, 108, 115, 120].map((c, i) => ({ t: start + i * 3600000, o: c - 0.5, h: c + 0.5, l: c - 1, c, v: 10 }));
    const cfg = { symbol: 'TESTUSDT', lowerPrice: 90, upperPrice: 110, gridCount: 10, gridMode: 'arithmetic', investmentAmount: 1000, feeRate: 0.001, tickSize: 0.01, lotSize: 0.001, interval: '1h', takeProfitEnabled: true, takeProfitPrice: 116, stopLossEnabled: true, stopLossPrice: 80, behaviorOnTp: 'convert_quote' };
    const r = bt.runBacktest(up, cfg);
    assert.equal(r.metrics.closedReason, 'take_profit');
    assert.ok(r.metrics.netPnl > 0);
    assert.equal(r.metrics.inventoryQty, 0);
    const down = [100, 98, 95, 90, 85, 78].map((c, i) => ({ t: start + i * 3600000, o: c + 0.5, h: c + 1, l: c - 0.5, c, v: 10 }));
    const r2 = bt.runBacktest(down, cfg);
    assert.equal(r2.metrics.closedReason, 'stop_loss');
    assert.ok(r2.metrics.netPnl < 0);
    assert.ok(r2.metrics.maxDrawdownPct > 0);
});

test('presets builder produces 20 Altrady-style ATR + Bollinger cards with arithmetic defaults', () => {
    const start = Date.UTC(2026, 11, 15);
    const hourly = []; let hp = 59;
    for (let i = 0; i < 48 * 14; i += 1) { hp += Math.sin(i / 17) * 0.25 + 0.012; hourly.push({ t: start + (i - 48 * 14) * 3600000, o: hp, h: hp + 0.6, l: hp - 0.6, c: hp + Math.sin(i / 5) * 0.1, v: 100 }); }
    const candles = []; let p = hourly[hourly.length - 20].c;
    for (let i = 0; i < 7 * 288; i += 1) { p += Math.sin(i / 12) * 0.05 + 0.003; candles.push({ t: start + i * 5 * 60000, o: p, h: p + 0.09, l: p - 0.09, c: p + Math.sin(i / 4) * 0.02, v: 100 }); }
    const presets = bt.buildPresets(candles, 'SOLUSDT', 7, 0.001, { lookback: hourly, tickSize: 0.01, lotSize: 0.001, interval: '5m' });
    assert.equal(presets.length, 20);
    assert.ok(presets.some((x) => x.strategy === 'ATR Based'));
    assert.ok(presets.some((x) => x.strategy === 'Bollinger Bands'));
    for (const x of presets) {
        assert.ok(x.lowerPrice < x.upperPrice && x.gridCount >= 2 && x.gridCount <= 100);
        assert.ok(Number.isFinite(x.netPnlPct) && Number.isFinite(x.gridPnlPct));
        assert.equal(x.gridMode, 'arithmetic');
        assert.equal(x.takeProfitEnabled, true); assert.equal(x.stopLossEnabled, true);
        assert.equal(x.takeProfitPrice, x.upperExit); assert.equal(x.stopLossPrice, x.lowerExit);
        assert.ok(x.takeProfitPrice > x.upperPrice && x.stopLossPrice < x.lowerPrice);
    }
});
