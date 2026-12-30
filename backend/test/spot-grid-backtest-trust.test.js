'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const bt = require('../spotGridBacktest');

const mkCandles = (count, startMs, stepMs, fn) => {
    const out = []; let p = fn.start ?? 100;
    for (let i = 0; i < count; i += 1) {
        const r = fn(i, p); p = r.c;
        out.push({ t: startMs + i * stepMs, o: r.o, h: r.h, l: r.l, c: r.c, v: 100 });
    }
    return out;
};

test('Altrady-style boundaries: ATR and Bollinger ranges are finite, positive and sized by horizon volatility for every period', () => {
    const start = Date.UTC(2026, 10, 1);
    const lookback = mkCandles(48 * 30, start, 3600000, (() => { let p = 100; return (i) => { const o = p; p += Math.sin(i / 17) * 0.55 + 0.015; const c = p; return { o, h: Math.max(o, c) + 0.35, l: Math.min(o, c) - 0.35, c }; }; })());
    for (const days of [7, 14, 30]) {
        const lb = lookback.slice(-48 * days);
        const b = bt.computeBoundaries(lb, days);
        const last = lb[lb.length - 1].c;
        assert.ok(b.atrBased.lower > 0 && b.atrBased.lower < last && last < b.atrBased.upper, `ATR ${days}d surrounds price`);
        assert.ok(b.bollingerBands.lower > 0 && b.bollingerBands.lower < b.bollingerBands.upper, `BB ${days}d valid`);
        assert.ok(Math.abs((b.atrBased.lower + b.atrBased.upper) / 2 - last) < 1e-8, 'ATR centre = last close');
        assert.ok(Math.abs(b.atrBased.upper - b.atrBased.lower - 2 * b.atrHalf) < 1e-8, 'ATR is symmetric');
        assert.ok(Math.abs(b.bollingerBands.upper - b.bollingerBands.lower - 2 * b.bbHalf) < 1e-8, 'BB is symmetric');
        assert.ok(b.atrHalf / last > 0.005 && b.atrHalf / last < 0.9, 'ATR half in sane range');
        assert.ok(b.bbHalf / last > 0.005 && b.bbHalf / last < 0.75, 'BB half in sane range');
        assert.ok(b.exitMargin > 0, 'range exit buffer exists');
    }
    // Higher volatility produces a wider ATR boundary than a quiet market.
    const quiet = mkCandles(48 * 14, start, 3600000, (() => { let p = 100; return (i) => { const o = p; p += Math.sin(i / 9) * 0.05; const c = p; return { o, h: Math.max(o, c) + 0.03, l: Math.min(o, c) - 0.03, c }; }; })());
    const wild = mkCandles(48 * 14, start, 3600000, (() => { let p = 100; return (i) => { const o = p; p += Math.sin(i / 9) * 1.8; const c = p; return { o, h: Math.max(o, c) + 1.2, l: Math.min(o, c) - 1.2, c }; }; })());
    const bq = bt.computeBoundaries(quiet, 14); const bw = bt.computeBoundaries(wild, 14);
    assert.ok(bw.atrHalf > bq.atrHalf * 2, 'wild ATR half much wider');
    assert.ok(bw.bbHalf > bq.bbHalf * 2, 'wild BB half much wider');
});

test('preset cards come from the exact same simulator and have Altrady defaults (arithmetic, no forced TP/SL)', () => {
    const start = Date.UTC(2026, 11, 1);
    const hourly = mkCandles(48 * 14, start, 3600000, (() => { let p = 60; return (i) => { const o = p; p += Math.sin(i / 19) * 0.07 + 0.004; const c = p; return { o, h: Math.max(o, c) + 0.08, l: Math.min(o, c) - 0.08, c }; }; })());
    const candles = mkCandles(14 * 288, start, 5 * 60000, (() => { let p = 60; return (i) => { const o = p; p += Math.sin(i / 19) * 0.018 + 0.0007; const c = p; return { o, h: Math.max(o, c) + 0.05, l: Math.min(o, c) - 0.05, c }; }; })());
    const presets = bt.buildPresets(candles, 'SOLUSDT', 14, 0.001, { lookback: hourly, tickSize: 0.01, lotSize: 0.001, interval: '5m' });
    assert.equal(presets.length, 20);
    assert.ok(presets.some((p) => p.strategy === 'ATR Based') && presets.some((p) => p.strategy === 'Bollinger Bands'));
    for (const p of presets) {
        assert.equal(p.gridMode, 'arithmetic');
        assert.equal(p.takeProfitEnabled, true); assert.equal(p.stopLossEnabled, true);
        assert.equal(p.takeProfitPrice, p.upperExit); assert.equal(p.stopLossPrice, p.lowerExit);
        assert.ok(p.takeProfitPrice > p.upperPrice && p.stopLossPrice < p.lowerPrice);
        assert.ok(p.lowerPrice < p.upperPrice && p.lowerExit < p.lowerPrice && p.upperExit > p.upperPrice);
        const cfg = {
            symbol: 'SOLUSDT', lowerPrice: p.lowerPrice, upperPrice: p.upperPrice, gridCount: p.gridCount, gridMode: 'arithmetic', investmentAmount: 1000, days: 14, feeRate: 0.001,
            tickSize: 0.01, lotSize: 0.001, interval: '5m', lowerExit: p.lowerExit, upperExit: p.upperExit,
            takeProfitEnabled: true, takeProfitPrice: p.takeProfitPrice, stopLossEnabled: true, stopLossPrice: p.stopLossPrice, fundingMode: 'quote', trailingUp: false, trailingDown: false, autoCloseEnabled: false,
        };
        const r = bt.runBacktest(candles, cfg);
        assert.equal(p.netPnlPct, r.metrics.netPnlPct, `${p.id} netPnlPct`);
        assert.equal(p.gridPnlPct, r.metrics.gridProfitPct, `${p.id} gridPnlPct`);
        assert.equal(p.buys, r.metrics.buys, `${p.id} buys`); assert.equal(p.sells, r.metrics.sells, `${p.id} sells`);
        assert.equal(p.feesPaid, r.metrics.feesPaid, `${p.id} fees`); assert.equal(p.closedReason, r.metrics.closedReason, `${p.id} reason`);
        const r2 = bt.runBacktest(candles, { ...cfg, investmentAmount: 2500 });
        assert.ok(Math.abs(r2.metrics.netPnlPct - r.metrics.netPnlPct) < 1e-7, `${p.id} % independent of investment`);
        assert.ok(Math.abs(r2.metrics.netPnl - r.metrics.netPnl * 2.5) < 0.06, `${p.id} USDT scales`);
    }
});

test('grid simulator follows Altrady fills and ledger arithmetic exactly (hand-calculated initial, grid and floating PnL)', () => {
    const start = Date.UTC(2026, 11, 20);
    // 4 intervals => 5 arithmetic levels 90/95/100/105/110; entry 99 sits in the 95-100 interval.
    // Slots: s0 buy90->sell95, s1 buy100->sell105 (initial sell at 105), s2 buy105->sell110 (initial sell at 110).
    const candles = [
        { t: start, o: 99, h: 99, l: 99, c: 99, v: 1 },
        { t: start + 300000, o: 99, h: 106, l: 98, c: 106, v: 1 },       // body high 106: initial sell s1 @105
        { t: start + 600000, o: 106, h: 108, l: 100, c: 100, v: 1 },     // body low 100: buy back s1 @100
        { t: start + 900000, o: 100, h: 108, l: 97, c: 107, v: 1 },      // body high 107: grid sell s1 @105
    ];
    const cfg = { symbol: 'TESTUSDT', lowerPrice: 90, upperPrice: 110, gridCount: 4, gridMode: 'arithmetic', investmentAmount: 1000, feeRate: 0.001, tickSize: 0.01, lotSize: 0.001, orderQty: 1, days: 7, interval: '5m', takeProfitEnabled: false, stopLossEnabled: false, fundingMode: 'quote' };
    const r = bt.runBacktest(candles, cfg);
    const m = r.metrics;
    assert.equal(m.startPrice, 99); assert.equal(m.endPrice, 107);
    assert.equal(m.buys, 3); assert.equal(m.sells, 2); assert.equal(m.inventoryQty, 1);
    // initial: 2 x 1 @99 + 0.1% fee on each buy = 198.198; sell 1 @105 net 104.895 => initial profit 5.796
    assert.ok(Math.abs(m.initialProfit - 5.796) < 1e-6, `initial ${m.initialProfit}`);
    // grid: buy 1 @100 with fee 100.1, sell 1 @105 net 104.895 => 4.795
    assert.ok(Math.abs(m.gridProfit - 4.795) < 1e-6, `grid ${m.gridProfit}`);
    // one open initial lot at 99.099 marked at 107 => +7.901
    assert.ok(Math.abs(m.floatingPnl - 7.901) < 1e-6, `floating ${m.floatingPnl}`);
    assert.ok(Math.abs(m.netPnl - (5.796 + 4.795 + 7.901)) < 1e-6, `net ${m.netPnl}`);
    assert.ok(Math.abs(m.feesPaid - (0.099 * 2 + 0.105 + 0.1001 + 0.104895)) < 1e-5, `fees ${m.feesPaid}`);
    assert.ok(Math.abs(m.totalVolumeQuote - (99 * 2 + 105 + 100 + 105)) < 1e-6);
    assert.ok(Math.abs(r.curve[r.curve.length - 1].v - 1018.492) < 1e-6, 'ending equity includes open lot at mark');

    // Wicks alone do not fill: a candle whose high pierces 110 but whose body stays below 110 must leave the s2 sell open.
    const wick = candles.slice(0, 2);
    const rw = bt.runBacktest(wick.concat([{ t: start + 600000, o: 107, h: 120, l: 98, c: 108, v: 1 }]), cfg);
    assert.equal(rw.metrics.sells, 1, 'only body high counts toward a sell fill');
});

test('backtest options: TP/SL behaviours, auto-close, trailing and funding Both remain truthful', () => {
    const start = Date.UTC(2026, 11, 21);
    const mk = (drift, n = 48) => { const out = []; let p = 100; for (let i = 0; i < n; i += 1) { const o = p; if (i >= 8) p += drift; const c = p; out.push({ t: start + i * 5 * 60000, o, h: Math.max(o, c) + 0.15, l: Math.min(o, c) - 0.15, c }); } return out; };
    const base = { symbol: 'TESTUSDT', lowerPrice: 94, upperPrice: 106, gridCount: 9, gridMode: 'arithmetic', investmentAmount: 1000, tickSize: 0.01, lotSize: 0.001, interval: '5m', feeRate: 0.001, takeProfitEnabled: true, takeProfitPrice: 109, stopLossEnabled: true, stopLossPrice: 91, fundingMode: 'quote', behaviorOnTp: 'convert_quote', behaviorOnSl: 'convert_quote', behaviorOnAutoClose: 'convert_quote', trailingUp: false, trailingDown: false, autoCloseEnabled: false, autoCloseHours: 24 };
    const rise = mk(0.32); const fall = mk(-0.34);
    const quoteTp = bt.runBacktest(rise, base);
    assert.equal(quoteTp.metrics.closedReason, 'take_profit'); assert.equal(quoteTp.metrics.inventoryQty, 0);
    const keepTp = bt.runBacktest(rise, { ...base, takeProfitPrice: 103, behaviorOnTp: 'convert_base' });
    const cashTp = bt.runBacktest(rise, { ...base, takeProfitPrice: 103, behaviorOnTp: 'convert_quote' });
    assert.equal(keepTp.metrics.closedReason, 'take_profit'); assert.ok(keepTp.metrics.inventoryQty > 0); assert.equal(cashTp.metrics.inventoryQty, 0);
    const quoteSl = bt.runBacktest(fall, base);
    assert.equal(quoteSl.metrics.closedReason, 'stop_loss'); assert.equal(quoteSl.metrics.inventoryQty, 0); assert.ok(quoteSl.metrics.netPnl < 0); assert.ok(quoteSl.metrics.maxDrawdownPct > 0);
    const keepSl = bt.runBacktest(fall, { ...base, behaviorOnSl: 'convert_base' });
    assert.ok(keepSl.metrics.inventoryQty > 0);
    const noTp = bt.runBacktest(rise, { ...base, takeProfitEnabled: false });
    assert.notEqual(noTp.metrics.closedReason, 'take_profit');

    const flat = []; for (let i = 0; i < 120; i += 1) { const c = 100 + Math.sin(i / 4) * 0.4; flat.push({ t: start + i * 5 * 60000, o: c - 0.05, h: c + 0.15, l: c - 0.15, c }); }
    const ac = bt.runBacktest(flat, { ...base, takeProfitEnabled: false, stopLossEnabled: false, autoCloseEnabled: true, autoCloseHours: 1 });
    assert.equal(ac.metrics.closedReason, 'auto_close'); assert.ok(ac.metrics.feesPaid > 0);

    const breakout = mk(0.3, 30).concat(Array.from({ length: 80 }, (_, i) => { const o = 108 + i * 0.06; const c = o + 0.08; return { t: start + (30 + i) * 5 * 60000, o, h: c + 0.1, l: o - 0.08, c }; }));
    const noTrail = bt.runBacktest(breakout, { ...base, takeProfitEnabled: false, stopLossEnabled: false });
    const trail = bt.runBacktest(breakout, { ...base, takeProfitEnabled: false, stopLossEnabled: false, trailingUp: true });
    assert.ok(trail.metrics.sells > noTrail.metrics.sells, `trailing sells ${trail.metrics.sells} vs ${noTrail.metrics.sells}`);

    const both = bt.runBacktest(rise, { ...base, fundingMode: 'both' });
    assert.ok(both.metrics.feesPaid < quoteTp.metrics.feesPaid, 'Both funding skips the opening market-buy fee');
});
