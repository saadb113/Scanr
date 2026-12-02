'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const ti = require('technicalindicators');
const ind = require('../utils/indicators');

function makeCandles(count = 600) {
    let seed = 123456789;
    const random = () => {
        seed = (1664525 * seed + 1013904223) >>> 0;
        return seed / 0x100000000;
    };

    const candles = [];
    let price = 100;
    for (let i = 0; i < count; i++) {
        const open = price;
        const drift = Math.sin(i / 11) * 0.6 + (random() - 0.5) * 1.8;
        const close = Math.max(1, open + drift);
        const high = Math.max(open, close) + random() * 1.4;
        const low = Math.min(open, close) - random() * 1.4;
        const volume = 800 + random() * 4000;
        candles.push({ time: i * 300000, open, high, low, close, volume });
        price = close;
    }
    return candles;
}

function close(actual, expected, tolerance, label) {
    assert.ok(Number.isFinite(actual), `${label}: ours is not finite (${actual})`);
    assert.ok(Number.isFinite(expected), `${label}: reference is not finite (${expected})`);
    assert.ok(
        Math.abs(actual - expected) <= tolerance,
        `${label}: ours=${actual} ref=${expected} diff=${Math.abs(actual - expected)}`
    );
}

function emaPine(values, period) {
    const alpha = 2 / (period + 1);
    let ema = values[0];
    for (let i = 1; i < values.length; i++) ema = values[i] * alpha + ema * (1 - alpha);
    return ema;
}

function rollingVwap(candles, period) {
    let pv = 0, volume = 0;
    for (let i = candles.length - period; i < candles.length; i++) {
        const c = candles[i];
        pv += ((c.high + c.low + c.close) / 3) * c.volume;
        volume += c.volume;
    }
    return pv / volume;
}

function stochRsiReference(candles, rsiPeriod, stochPeriod, kPeriod, dPeriod) {
    const closes = candles.map((c) => c.close);
    const rsiSeries = [];
    let gains = 0, losses = 0;
    for (let i = 1; i <= rsiPeriod; i++) {
        const d = closes[i] - closes[i - 1];
        if (d > 0) gains += d; else losses -= d;
    }
    let avgGain = gains / rsiPeriod, avgLoss = losses / rsiPeriod;
    rsiSeries[rsiPeriod] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
    for (let i = rsiPeriod + 1; i < closes.length; i++) {
        const d = closes[i] - closes[i - 1];
        avgGain = (avgGain * (rsiPeriod - 1) + Math.max(0, d)) / rsiPeriod;
        avgLoss = (avgLoss * (rsiPeriod - 1) + Math.max(0, -d)) / rsiPeriod;
        rsiSeries[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
    }

    const raw = new Array(closes.length).fill(null);
    for (let i = rsiPeriod + stochPeriod - 1; i < closes.length; i++) {
        const slice = rsiSeries.slice(i - stochPeriod + 1, i + 1);
        if (slice.some((v) => v == null)) continue;
        const min = Math.min(...slice);
        const max = Math.max(...slice);
        raw[i] = max === min ? 50 : ((rsiSeries[i] - min) / (max - min)) * 100;
    }
    const sma = (values, period) => values.map((_, i) => {
        const slice = values.slice(i - period + 1, i + 1);
        return slice.some((v) => v == null) ? null : slice.reduce((a, b) => a + b, 0) / period;
    });
    const k = sma(raw, kPeriod);
    const d = sma(k, dPeriod);
    for (let i = closes.length - 1; i >= 0; i--) {
        if (k[i] != null && d[i] != null) {
            return { k: k[i], d: d[i] };
        }
    }
    return { k: 50, d: 50 };
}

test('indicator maths match independent references', async () => {
    const ts = await import('trading-signals');
    const candles = makeCandles();
    const closes = candles.map((c) => c.close);
    const highs = candles.map((c) => c.high);
    const lows = candles.map((c) => c.low);
    const volumes = candles.map((c) => c.volume);

    const rsi = ti.RSI.calculate({ period: 14, values: closes }).at(-1);
    close(ind.calcRSI(closes, 14), rsi, 0.01, 'RSI');
    const rsi21 = ti.RSI.calculate({ period: 21, values: closes }).at(-1);
    close(ind.calcRSI(closes, 21), rsi21, 0.01, 'RSI 21');

    const macd = ti.MACD.calculate({
        values: closes, fastPeriod: 12, slowPeriod: 26, signalPeriod: 9,
        SimpleMAOscillator: false, SimpleMASignal: false,
    }).at(-1);
    const ourMacd = ind.calcMACD(closes);
    close(ourMacd.macd, macd.MACD, 1e-8, 'MACD');
    close(ourMacd.signal, macd.signal, 1e-8, 'MACD signal');
    close(ourMacd.hist, macd.histogram, 1e-8, 'MACD histogram');

    close(ind.calcATR(candles, 14), ti.ATR.calculate({ high: highs, low: lows, close: closes, period: 14 }).at(-1), 1e-8, 'ATR');

    const avgVol = volumes.slice(-21, -1).reduce((a, b) => a + b, 0) / 20;
    close(ind.calcVolumeRatio(candles, 20), volumes.at(-1) / avgVol, 1e-8, 'Volume ratio');

    const bb = ti.BollingerBands.calculate({ period: 20, stdDev: 2, values: closes }).at(-1);
    const ourBb = ind.calcBollingerBands(closes, 20, 2);
    close(ourBb.upper, bb.upper, 1e-8, 'BB upper');
    close(ourBb.mid, bb.middle, 1e-8, 'BB middle');
    close(ourBb.lower, bb.lower, 1e-8, 'BB lower');

    const stoch = ti.Stochastic.calculate({ high: highs, low: lows, close: closes, period: 14, signalPeriod: 3 }).at(-1);
    const ourStoch = ind.calcStochastic(candles, 14, 3);
    close(ourStoch.k, stoch.k, 1e-8, 'Stochastic K');
    close(ourStoch.d, stoch.d, 1e-8, 'Stochastic D');

    const adx = ti.ADX.calculate({ high: highs, low: lows, close: closes, period: 14 }).at(-1);
    const ourAdx = ind.calcADX(candles, 14);
    close(ourAdx.adx, adx.adx, 1e-8, 'ADX');
    close(ourAdx.plusDI, adx.pdi, 1e-8, 'DMI +DI');
    close(ourAdx.minusDI, adx.mdi, 1e-8, 'DMI -DI');

    close(ind.calcCCI(candles, 20).value, ti.CCI.calculate({ high: highs, low: lows, close: closes, period: 20 }).at(-1), 1e-8, 'CCI');
    close(ind.calcWilliamsR(candles, 14).value, ti.WilliamsR.calculate({ high: highs, low: lows, close: closes, period: 14 }).at(-1), 1e-8, 'Williams %R');
    close(ind.calcMFI(candles, 14).value, ti.MFI.calculate({ high: highs, low: lows, close: closes, volume: volumes, period: 14 }).at(-1), 0.01, 'MFI');
    close(ind.calcOBV(candles, 20).obv, ti.OBV.calculate({ close: closes, volume: volumes }).at(-1), 1e-8, 'OBV');
    close(ind.calcPSAR(candles, 0.02, 0.2).sar, ti.PSAR.calculate({ high: highs, low: lows, step: 0.02, max: 0.2 }).at(-1), 1e-8, 'PSAR');

    const ichi = ti.IchimokuCloud.calculate({
        high: highs, low: lows, conversionPeriod: 9, basePeriod: 26, spanPeriod: 52, displacement: 26,
    }).at(-1);
    const ourIchi = ind.calcIchimoku(candles, 9, 26, 52);
    close(ourIchi.tenkan, ichi.conversion, 1e-8, 'Ichimoku Tenkan');
    close(ourIchi.kijun, ichi.base, 1e-8, 'Ichimoku Kijun');
    close(ourIchi.senkouA, ichi.spanA, 1e-8, 'Ichimoku raw Span A');
    close(ourIchi.senkouB, ichi.spanB, 1e-8, 'Ichimoku raw Span B');

    const stochRsi = stochRsiReference(candles, 14, 14, 3, 3);
    const ourStochRsi = ind.calcStochRSI(candles, 14, 14, 3, 3);
    close(ourStochRsi.k, stochRsi.k, 1e-8, 'Stoch RSI K');
    close(ourStochRsi.d, stochRsi.d, 1e-8, 'Stoch RSI D');

    close(ind.calcVWAP(candles, 20).value, rollingVwap(candles, 20), 1e-8, 'VWAP rolling');

    // Pine ta.ema seeds from the first source value; verify that convention.
    for (const period of [12, 26, 50, 200]) {
        close(ind.calcEMASeries(closes, period).at(-1), emaPine(closes, period), 1e-8, `EMA(${period})`);
    }
    for (const period of [20, 50, 200]) {
        close(ind.calcSMASeries(closes, period).at(-1), ti.SMA.calculate({ period, values: closes }).at(-1), 1e-8, `SMA(${period})`);
    }

    const superTrend = new ts.SuperTrend({ interval: 10, multiplier: 3 });
    let refSuperTrend = null;
    for (const candle of candles) {
        const result = superTrend.update({ high: candle.high, low: candle.low, close: candle.close });
        if (result) refSuperTrend = result;
    }
    const ourSuperTrend = ind.calcSupertrend(candles, 10, 3);
    close(ourSuperTrend.value, refSuperTrend.supertrend, 1e-8, 'Supertrend value');
    assert.equal(ourSuperTrend.direction, refSuperTrend.trend.toLowerCase(), 'Supertrend direction');

    // The visible cloud is the raw span projected `kijun` bars ago.
    const shiftedIndex = candles.length - 1 - 26;
    let hi = -Infinity, lo = Infinity;
    for (let i = shiftedIndex - 51; i <= shiftedIndex; i++) {
        hi = Math.max(hi, candles[i].high);
        lo = Math.min(lo, candles[i].low);
    }
    close(ourIchi.cloudB, (hi + lo) / 2, 1e-8, 'Ichimoku visible cloud B');
});
