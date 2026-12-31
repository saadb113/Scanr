'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const utils = require('../utils/indicators');

function makeCandles(count, offset = 0) {
    const candles = [];
    let price = 100 + offset;
    for (let i = 0; i < count; i++) {
        const open = price;
        const close = open + Math.sin(i / 7) * 0.7 + 0.05;
        const high = Math.max(open, close) + 0.6;
        const low = Math.min(open, close) - 0.6;
        candles.push({ time: i * 300000, open, high, low, close, volume: 1000 + i });
        price = close;
    }
    return candles;
}

test('calcIndicators applies custom strategy periods', async () => {
    const originalFetch = utils.fetchCandles;
    const entry = makeCandles(450, 0);
    const hourly = makeCandles(80, 20);
    const fourHour = makeCandles(80, 40);

    utils.fetchCandles = async (symbol, interval) => {
        if (interval === '1h') return hourly;
        if (interval === '4h') return fourHour;
        if (interval === '1m') return makeCandles(450, 100);
        if (interval === '15m') return makeCandles(450, 200);
        return entry;
    };

    delete require.cache[require.resolve('../strategyBot')];
    const { __test } = require('../strategyBot');
    const ind = await __test.calcIndicators('BTCUSDT', '5m', [12], [50], [], {
        rsiPeriod: 21,
        atrPeriod: 7,
        bbPeriod: 50,
        stochKPeriod: 21,
        stochDPeriod: 5,
        adxPeriod: 20,
        cciPeriod: 30,
    });

    const closed = entry.slice(0, -1);
    const closes = closed.map((c) => c.close);
    const expectedBb = utils.calcBollingerBands(closes, 50, 2);
    const expectedAtr = utils.calcATR(closed, 7);
    const expectedStoch = utils.calcStochastic(closed, 21, 5);
    const expectedRsi = utils.calcRSI(closes, 21);

    assert.ok(Math.abs(ind.bb.upper - expectedBb.upper) < 1e-9, 'BB period was not applied');
    assert.ok(Math.abs(ind.atr - expectedAtr) < 1e-9, 'ATR period was not applied');
    assert.ok(Math.abs(ind.stoch.k - expectedStoch.k) < 1e-9, 'Stochastic periods were not applied');
    assert.ok(Math.abs(ind.rsi - expectedRsi) < 1e-9, 'RSI period was not applied');
    assert.ok(Number.isFinite(ind.emas[12]), 'EMA 12 missing');
    assert.ok(Number.isFinite(ind.smas[50]), 'SMA 50 missing');
    assert.ok(Number.isFinite(ind.adx.adx), 'ADX missing');
    assert.ok(Number.isFinite(ind.supertrend.value), 'Supertrend missing');
    assert.ok(Number.isFinite(ind.vwap.value), 'VWAP missing');
    assert.ok(Number.isFinite(ind.stochRsi.k), 'Stoch RSI missing');
    assert.ok(Number.isFinite(ind.cci.value), 'CCI missing');
    assert.ok(Number.isFinite(ind.williamsR.value), 'Williams %R missing');
    assert.ok(Number.isFinite(ind.mfi.value), 'MFI missing');
    assert.ok(Number.isFinite(ind.obv.obv), 'OBV missing');
    assert.ok(Number.isFinite(ind.psar.sar), 'PSAR missing');
    assert.ok(Number.isFinite(ind.ichimoku.cloudA), 'Ichimoku cloud missing');

    // A strategy may contain two blocks of the same indicator with different
    // periods. The precomputed value is period 21; period 14 must be computed
    // on demand instead of silently reusing period 21.
    const rsi14 = utils.calcRSI(closes, 14);
    const rsi21 = utils.calcRSI(closes, 21);
    const rsiBlock = (period, op, value) => ({
        type: 'RSI', params: { period, condition: op, value },
    });
    assert.equal(__test.evaluateBlock(rsiBlock(14, '>', rsi14 - 0.0001), ind), true, 'RSI 14 on-demand');
    assert.equal(__test.evaluateBlock(rsiBlock(21, '>', rsi21 - 0.0001), ind), true, 'RSI 21 precomputed');
    assert.equal(__test.evaluateBlock(rsiBlock(14, '<', rsi14 - 0.0001), ind), false, 'RSI 14 false');

    const atr14 = utils.calcATR(closed, 14);
    assert.equal(__test.evaluateBlock({ type: 'ATR', params: { period: 14, condition: '>', value: atr14 - 0.0001 } }, ind), true, 'ATR 14 on-demand');

    const bb20 = utils.calcBollingerBands(closes, 20, 2);
    const price = closes.at(-1);
    assert.equal(
        __test.evaluateBlock({ type: 'BB', params: { period: 20, condition: 'above_upper' } }, ind),
        price > bb20.upper,
        'BB 20 above-upper on-demand'
    );
    assert.equal(
        __test.evaluateBlock({ type: 'BB', params: { period: 20, condition: 'below_lower' } }, ind),
        price < bb20.lower,
        'BB 20 below-lower on-demand'
    );

    const multi = await __test.calcIndicatorsForTimeframes(
        'BTCUSDT', ['1m', '5m', '15m', '1h', '4h'], [12], [50], [], { rsiPeriod: 14 }
    );
    assert.deepEqual(Object.keys(multi), ['1m', '5m', '15m', '1h', '4h'], 'all requested timeframes are computed (per-block TFs included)');
    assert.ok(multi['1m'].price > multi['5m'].price, '1m frame uses its own candles');
    assert.ok(multi['15m'].price > multi['1m'].price, '15m frame uses its own candles');

    utils.fetchCandles = originalFetch;
    delete require.cache[require.resolve('../strategyBot')];
});
