'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { simulate, buildIndicatorSnapshot, checkProtection, TF_MS } = require('../strategyBacktest');

function makeCandles(count = 520) {
    const candles = [];
    let price = 100;
    for (let i = 0; i < count; i += 1) {
        const open = price;
        // A clean oscillation with an upward drift produces repeated EMA
        // crossovers while still letting ATR-based SL/TP resolve trades.
        const drift = Math.sin(i / 9) * 1.4 + Math.sin(i / 27) * 0.8 + 0.025;
        const close = Math.max(1, open + drift);
        const high = Math.max(open, close) + 0.55 + Math.abs(Math.sin(i / 5)) * 0.4;
        const low = Math.min(open, close) - 0.55 - Math.abs(Math.cos(i / 6)) * 0.4;
        candles.push({
            time: i * TF_MS['15m'],
            open,
            high,
            low,
            close,
            volume: 1000 + (i % 17) * 30,
        });
        price = close;
    }
    return candles;
}

function makePrepared({ entryConditions, actions } = {}) {
    const tf = '15m';
    const candles = makeCandles();
    const primary = { tf, ms: TF_MS[tf], candles, snapshots: new Map() };
    const ifBlocks = [
        {
            id: 'if_test',
            type: 'if',
            timeframe: tf,
            conditions: entryConditions || [
                { id: 'c1', type: 'EMA_CROSS', params: { fastPeriod: 12, slowPeriod: 26, direction: 'above', maType: 'EMA' }, operator: 'AND' },
                { id: 'c2', type: 'RSI', params: { period: 14, condition: '>', value: 20 }, operator: 'AND' },
            ],
            actions: actions || [
                { id: 'a1', type: 'ENTER_LONG' },
                { id: 'a2', type: 'STOP_LOSS', params: { type: 'rr', value: 2 } },
                { id: 'a3', type: 'TAKE_PROFIT', params: { type: 'rr', value: 2.5 } },
                { id: 'a4', type: 'POSITION_SIZE', params: { type: 'pct_capital', value: 20 } },
            ],
            children: [],
        },
    ];
    return {
        primaryTf: tf,
        primaryMs: TF_MS[tf],
        primary,
        data: new Map([[tf, primary]]),
        signalTimeframes: [tf],
        filters: [],
        ifBlocks,
        exitConditions: [],
        trendSeries: {},
        startIndex: 60,
        emaPeriods: [12, 26],
        smaPeriods: [],
        indicatorParams: {},
        warnings: [],
        candleCount: candles.length - 60,
    };
}

const strategy = {
    maxTradesPerDay: 50,
    dailyDrawdownLimit: 0,
    tradingHoursFrom: '',
    tradingHoursTo: '',
};

const config = {
    startBalance: 10000,
    riskPct: 1,
    feeRate: 0,
    slippageRate: 0,
    maxTradesPerDay: 50,
    dailyDrawdownLimit: 0,
};

test('indicator snapshot exposes the fields the rule evaluator needs', async () => {
    const candles = makeCandles(120);
    const snap = buildIndicatorSnapshot(candles, {
        emaPeriods: [12, 26],
        smaPeriods: [20],
        indicatorParams: {},
        now: candles[candles.length - 1].time,
    });
    assert.equal(typeof snap.price, 'number');
    assert.equal(typeof snap.rsi, 'number');
    assert.equal(typeof snap.atr, 'number');
    assert.ok(snap.macd && typeof snap.macd.hist === 'number');
    assert.ok(snap.emas[12] != null && snap.emas[26] != null);
    assert.ok(snap.smas[20] != null);
    assert.ok(Array.isArray(snap.candles5m));
    assert.equal(snap.now, candles[candles.length - 1].time);
});

test('simulation opens and closes trades and produces complete stats', async () => {
    const prepared = makePrepared();
    const result = await simulate(prepared, strategy, config);
    assert.ok(result.stats.totalTrades > 0, 'expected at least one simulated trade');
    assert.equal(result.stats.startBalance, 10000);
    assert.ok(Number.isFinite(result.stats.endBalance));
    assert.ok(Number.isFinite(result.stats.netPnl));
    assert.ok(Number.isFinite(result.stats.returnPct));
    assert.ok(result.stats.winRate >= 0 && result.stats.winRate <= 100);
    assert.ok(result.equityCurve.length > 0);
    assert.ok(result.drawdownCurve.length > 0);
    assert.equal(result.equityCurve.at(-1).e, result.stats.endBalance);

    for (const trade of result.trades) {
        assert.ok(['LONG', 'SHORT'].includes(trade.direction));
        assert.ok(Number.isFinite(trade.entryPrice) && trade.entryPrice > 0);
        assert.ok(Number.isFinite(trade.exitPrice) && trade.exitPrice > 0);
        assert.ok(Number.isFinite(trade.pnl));
        assert.ok(Number.isFinite(trade.size) && trade.size > 0);
        assert.ok(['sl', 'tp', 'exit-conditions', 'exit-action', 'end'].includes(trade.closeReason));
        assert.ok(trade.exitTime >= trade.entryTime);
    }
});

test('zero-trade strategy returns a warning and an empty trade list', async () => {
    const prepared = makePrepared({
        entryConditions: [
            { id: 'never', type: 'RSI', params: { period: 14, condition: '>', value: 200 }, operator: 'AND' },
        ],
    });
    const result = await simulate(prepared, strategy, config);
    assert.equal(result.stats.totalTrades, 0);
    assert.equal(result.trades.length, 0);
    assert.ok(result.warnings.some((warning) => /No trades/i.test(warning)));
    assert.equal(result.stats.endBalance, 10000);
});

test('fees and slippage reduce a winning trade versus a frictionless run', async () => {
    const prepared = makePrepared();
    const clean = await simulate(prepared, strategy, config);
    // Build a fresh prepared object because snapshots are cached.
    const preparedWithCosts = makePrepared();
    const costs = await simulate(preparedWithCosts, strategy, {
        ...config,
        feeRate: 0.001,
        slippageRate: 0.001,
    });
    assert.ok(costs.stats.totalFees > 0);
    assert.ok(costs.stats.endBalance < clean.stats.endBalance, 'costs should lower final equity');
});

test('Enter Position block applies leverage and PnL-based SL/TP', async () => {
    const entryActions = (leverage) => [{
        id: 'a1',
        type: 'ENTER_POSITION',
        params: {
            direction: 'long',
            sizeType: 'pct_capital',
            sizeValue: 2,
            leverage,
            slPnl: 50,
            tpPnl: 100,
        },
    }];

    const one = await simulate(makePrepared({ actions: entryActions(1) }), strategy, config);
    const ten = await simulate(makePrepared({ actions: entryActions(10) }), strategy, config);

    assert.ok(one.stats.totalTrades > 0, '1x run should trade');
    assert.ok(ten.stats.totalTrades > 0, '10x run should trade');

    const firstOne = one.trades[0];
    const firstTen = ten.trades[0];
    assert.ok(firstTen.notional > firstOne.notional * 8, '10x should open a much larger notional');
    assert.equal(firstTen.leverage, 10);

    for (const trade of one.trades) {
        if (trade.sl != null) {
            assert.ok(
                Math.abs(Math.abs(trade.entryPrice - trade.sl) * trade.size - 50) < 0.05,
                'stop distance should represent a 50 USDT loss'
            );
        }
        if (trade.tp != null) {
            assert.ok(
                Math.abs(Math.abs(trade.tp - trade.entryPrice) * trade.size - 100) < 0.05,
                'target distance should represent a 100 USDT gain'
            );
        }
    }
});

test('a gap through the target is filled before a later stop touch', async () => {
    const long = checkProtection(
        { side: 'LONG', sl: 99, tp: 101 },
        { open: 102, high: 103, low: 98, close: 99.5 },
    );
    assert.equal(long.reason, 'tp');
    assert.equal(long.price, 102);
    assert.equal(long.gap, true);

    const short = checkProtection(
        { side: 'SHORT', sl: 101, tp: 99 },
        { open: 98, high: 102, low: 97, close: 100 },
    );
    assert.equal(short.reason, 'tp');
    assert.equal(short.price, 98);
    assert.equal(short.gap, true);

    const gapStop = checkProtection(
        { side: 'LONG', sl: 99, tp: 101 },
        { open: 98, high: 100, low: 97, close: 99 },
    );
    assert.equal(gapStop.reason, 'sl');
    assert.equal(gapStop.price, 98);
});

test('both levels touched in one candle follows the selected policy', async () => {
    const position = { side: 'LONG', sl: 99, tp: 101 };
    const bar = { open: 100.1, high: 102, low: 98, close: 100 };
    const worst = checkProtection(position, bar);
    assert.equal(worst.reason, 'sl');
    assert.equal(worst.ambiguous, true);

    const best = checkProtection(position, bar, { bothPolicy: 'best' });
    assert.equal(best.reason, 'tp');

    const nearest = checkProtection(position, bar, { bothPolicy: 'nearest' });
    assert.equal(nearest.reason, 'tp', 'target is nearer to the open');
});

test('same-candle protection can be skipped without changing other exits', async () => {
    const always = [{ id: 'always', type: 'RSI', params: { period: 14, condition: '>', value: -1 }, operator: 'AND' }];
    const tight = [{
        id: 'entry',
        type: 'ENTER_POSITION',
        params: { direction: 'long', sizeType: 'fixed_usdt', sizeValue: 1000, leverage: 1, slPnl: 1, tpPnl: 1000 },
    }];

    const normal = await simulate(makePrepared({ entryConditions: always, actions: tight }), strategy, config);
    assert.ok(normal.stats.entryBarStops > 0, 'the tight stop should trigger on an entry candle when enabled');

    const skipped = await simulate(
        makePrepared({ entryConditions: always, actions: tight }),
        strategy,
        { ...config, skipEntryCandleStops: true },
    );
    assert.ok(skipped.stats.totalTrades > 0);
    assert.equal(skipped.stats.entryBarStops, 0, 'entry-candle stops should be skipped');
    assert.ok(skipped.warnings.some((warning) => /skipped on the entry candle/i.test(warning)));
});

test('invalid PnL protection rejects the entry with a warning (live parity)', async () => {
    const always = [{ id: 'always', type: 'RSI', params: { period: 14, condition: '>', value: -1 }, operator: 'AND' }];
    const invalid = [{
        id: 'entry',
        type: 'ENTER_POSITION',
        params: { direction: 'long', sizeType: 'fixed_usdt', sizeValue: 1000, leverage: 1, slPnl: 1e9, tpPnl: 0 },
    }];
    const result = await simulate(makePrepared({ entryConditions: always, actions: invalid }), strategy, config);
    assert.ok(result.warnings.some((warning) => /entry was skipped/i.test(warning)));
    assert.equal(result.trades.length, 0, 'invalid stop rejects the entry like live, never opens unprotected');
});

test('backtest diagnostics report stop distance and entry-candle exits', async () => {
    const always = [{ id: 'always', type: 'RSI', params: { period: 14, condition: '>', value: -1 }, operator: 'AND' }];
    const tight = [{
        id: 'entry',
        type: 'ENTER_POSITION',
        params: { direction: 'long', sizeType: 'fixed_usdt', sizeValue: 1000, leverage: 1, slPnl: 1, tpPnl: 1000 },
    }];
    const result = await simulate(makePrepared({ entryConditions: always, actions: tight }), strategy, config);
    assert.ok(Number.isFinite(result.stats.avgStopDistancePct));
    assert.ok(result.stats.entryBarExits >= result.stats.entryBarStops);
    assert.ok(result.stats.entryBarStops > 0);
    assert.ok(result.warnings.some((warning) => /stopped on their entry candle/i.test(warning)));
});

const alwaysEntry = [{ id: 'always', type: 'RSI', params: { period: 14, condition: '>', value: -1 }, operator: 'AND' }];

test('risk % sizing, percent stop and RR take-profit size and protect a backtest trade', async () => {
    const actions = [{
        id: 'entry',
        type: 'ENTER_POSITION',
        params: {
            direction: 'long', sizeType: 'risk_pct', sizeValue: 1, leverage: 5,
            stopMode: 'percent', slPct: 2, tpMode: 'rr', tpRr: 2,
        },
    }];
    const result = await simulate(makePrepared({ entryConditions: alwaysEntry, actions }), strategy, config);
    assert.ok(result.stats.totalTrades > 0, 'risk-sized strategy should trade');

    const first = result.trades[0];
    const riskPerUnit = first.entryPrice - first.sl;
    assert.ok(Math.abs(riskPerUnit / first.entryPrice - 0.02) < 1e-6, 'stop sits 2% below entry');
    assert.ok(Math.abs(riskPerUnit * first.size - 100) < 0.01, '1% of 10,000 equity is at risk');
    assert.ok(Math.abs((first.tp - first.entryPrice) / riskPerUnit - 2) < 1e-6, 'TP is 2R');
    assert.ok(first.notional <= 10000 * 5 + 1e-6, 'first trade notional stays inside the 5x cap');
    for (const trade of result.trades) {
        assert.ok(trade.sl != null && trade.tp != null, 'every trade carries SL and TP');
    }
});

test('short trade uses ATR stop and ATR take-profit multiples', async () => {
    const actions = [{
        id: 'entry',
        type: 'ENTER_POSITION',
        params: {
            direction: 'short', sizeType: 'pct_capital', sizeValue: 2, leverage: 3,
            stopMode: 'atr', atrPeriod: 20, atrMult: 2, tpMode: 'atr', tpAtrMult: 1.5,
        },
    }];
    const result = await simulate(makePrepared({ entryConditions: alwaysEntry, actions }), strategy, config);
    assert.ok(result.stats.totalTrades > 0, 'ATR-protected short should trade');
    const first = result.trades[0];
    assert.equal(first.direction, 'SHORT');
    assert.ok(first.sl > first.entryPrice, 'short stop is above entry');
    assert.ok(first.tp < first.entryPrice, 'short target is below entry');
    const ratio = (first.entryPrice - first.tp) / (first.sl - first.entryPrice);
    assert.ok(Math.abs(ratio - 0.75) < 1e-6, `TP distance should be 1.5 / 2 of the stop distance (got ${ratio})`);
    for (const trade of result.trades) {
        assert.ok(['sl', 'tp', 'end'].includes(trade.closeReason), `unexpected close reason ${trade.closeReason}`);
    }
});

test('exit after N bars closes the position on schedule', async () => {
    const actions = [{
        id: 'entry',
        type: 'ENTER_POSITION',
        params: {
            direction: 'long', sizeType: 'fixed_usdt', sizeValue: 500, leverage: 2,
            stopMode: 'percent', slPct: 50, tpMode: 'pnl', tpPnl: 0, timeExitBars: 5,
        },
    }];
    const result = await simulate(makePrepared({ entryConditions: alwaysEntry, actions }), strategy, config);
    assert.ok(result.stats.totalTrades > 0, 'time-exit strategy should trade');
    assert.equal(result.warnings.some((warning) => /no SL\/TP target/i.test(warning)), false, 'time-exit is a valid exit');
    const timeExits = result.trades.filter((trade) => trade.closeReason === 'time-exit');
    assert.ok(timeExits.length > 0, 'trades should close via time-exit');
    for (const trade of result.trades) {
        assert.ok(['time-exit', 'end'].includes(trade.closeReason), `unexpected close reason ${trade.closeReason}`);
        if (trade.closeReason === 'time-exit') assert.equal(trade.holdBars, 5, 'time exit fires exactly N bars after entry');
    }
    const anyLongHold = result.trades.some((trade) => trade.holdBars > 5 && trade.closeReason !== 'end');
    assert.equal(anyLongHold, false, 'no trade may be held past N bars (except a final open position marked end)');
});
