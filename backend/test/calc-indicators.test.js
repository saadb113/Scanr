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
        return entry;
    };

    delete require.cache[require.resolve('../strategyBot')];
    const { __test } = require('../strategyBot');
    const ind = await __test.calcIndicators('BTCUSDT', '5m', [12], [50], [], {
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

    assert.ok(Math.abs(ind.bb.upper - expectedBb.upper) < 1e-9, 'BB period was not applied');
    assert.ok(Math.abs(ind.atr - expectedAtr) < 1e-9, 'ATR period was not applied');
    assert.ok(Math.abs(ind.stoch.k - expectedStoch.k) < 1e-9, 'Stochastic periods were not applied');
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

    utils.fetchCandles = originalFetch;
    delete require.cache[require.resolve('../strategyBot')];
});
