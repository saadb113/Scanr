// Indicator series for charts. NOTE [CHART-13]: chart parameters are fixed
// display defaults and warmup/forming-candle handling differs from strategy
// evaluation, so chart values do NOT guarantee matching bot decisions.

export function emaSeries(values, period) {
    // Warmup nulls; seeded with SMA of first `period` finite values [CHART-13].
    const out = new Array(values.length).fill(null);
    if (values.length < period || period < 1) return out;
    let seed = 0;
    for (let i = 0; i < period; i += 1) {
        if (!Number.isFinite(values[i])) return out;
        seed += values[i];
    }
    const k = 2 / (period + 1);
    out[period - 1] = seed / period;
    for (let i = period; i < values.length; i += 1) {
        out[i] = Number.isFinite(values[i]) && out[i - 1] != null
            ? values[i] * k + out[i - 1] * (1 - k) : null;
    }
    return out;
}

export function smaSeries(values, period) {
    const out = new Array(values.length).fill(null);
    if (values.length < period) return out;
    let sum = 0;
    for (let i = 0; i < period; i += 1) sum += values[i];
    out[period - 1] = sum / period;
    for (let i = period; i < values.length; i += 1) {
        sum += values[i] - values[i - period];
        out[i] = sum / period;
    }
    return out;
}

function smaNullable(values, period) {
    const out = new Array(values.length).fill(null);
    for (let i = period - 1; i < values.length; i += 1) {
        const slice = values.slice(i - period + 1, i + 1);
        if (slice.some((v) => v == null)) continue;
        out[i] = slice.reduce((a, b) => a + b, 0) / period;
    }
    return out;
}

export function rsiSeries(closes, period = 14) {
    const out = new Array(closes.length).fill(null);
    if (closes.length < period + 1) return out;
    let gains = 0;
    let losses = 0;
    for (let i = 1; i <= period; i += 1) {
        const d = closes[i] - closes[i - 1];
        if (d > 0) gains += d; else losses -= d;
    }
    let avgG = gains / period;
    let avgL = losses / period;
    out[period] = avgL === 0 ? (avgG === 0 ? 50 : 100) : 100 - 100 / (1 + avgG / avgL); // flat = neutral 50
    for (let i = period + 1; i < closes.length; i += 1) {
        const d = closes[i] - closes[i - 1];
        avgG = (avgG * (period - 1) + Math.max(0, d)) / period;
        avgL = (avgL * (period - 1) + Math.max(0, -d)) / period;
        out[i] = avgL === 0 ? (avgG === 0 ? 50 : 100) : 100 - 100 / (1 + avgG / avgL);
    }
    return out;
}

export function macdSeries(closes, fast = 12, slow = 26, signal = 9) {
    const emaFast = emaSeries(closes, fast);
    const emaSlow = emaSeries(closes, slow);
    const macd = emaFast.map((v, i) => (v == null || emaSlow[i] == null ? null : v - emaSlow[i]));
    // Signal EMA over the valid MACD segment only.
    const start = macd.findIndex((v) => v != null);
    const signalLine = new Array(closes.length).fill(null);
    if (start >= 0) {
        const seg = emaSeries(macd.slice(start), signal);
        seg.forEach((v, i) => { signalLine[start + i] = v; });
    }
    const hist = macd.map((v, i) => (v == null || signalLine[i] == null ? null : v - signalLine[i]));
    return { macd, signal: signalLine, hist };
}

export function atrSeries(candles, period = 14) {
    const out = new Array(candles.length).fill(null);
    if (candles.length < 2) return out;
    const trs = [];
    for (let i = 1; i < candles.length; i += 1) {
        const h = candles[i].high;
        const l = candles[i].low;
        const pc = candles[i - 1].close;
        trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
    }
    if (trs.length < period) return out;
    let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
    out[period] = atr;
    for (let i = period; i < trs.length; i += 1) {
        atr = (atr * (period - 1) + trs[i]) / period;
        out[i + 1] = atr;
    }
    return out;
}

export function bollingerSeries(closes, period = 20, stdDev = 2) {
    const middle = smaSeries(closes, period);
    const upper = new Array(closes.length).fill(null);
    const lower = new Array(closes.length).fill(null);
    for (let i = period - 1; i < closes.length; i += 1) {
        const mean = middle[i];
        if (mean == null) continue;
        const slice = closes.slice(i - period + 1, i + 1);
        const variance = slice.reduce((s, v) => s + (v - mean) ** 2, 0) / period;
        const sd = Math.sqrt(variance);
        upper[i] = mean + stdDev * sd;
        lower[i] = mean - stdDev * sd;
    }
    return { middle, upper, lower };
}

export function stochasticSeries(candles, kPeriod = 14, dPeriod = 3) {
    const n = candles.length;
    const k = new Array(n).fill(null);
    const d = new Array(n).fill(null);
    if (n < kPeriod) return { k, d };
    const kValues = [];
    for (let i = kPeriod - 1; i < n; i += 1) {
        const slice = candles.slice(i - kPeriod + 1, i + 1);
        const lowest = Math.min(...slice.map((c) => c.low));
        const highest = Math.max(...slice.map((c) => c.high));
        const value = highest === lowest ? 50 : ((candles[i].close - lowest) / (highest - lowest)) * 100;
        kValues.push(value);
        k[i] = value;
    }
    const dSeries = smaSeries(kValues, dPeriod);
    for (let j = 0; j < dSeries.length; j += 1) {
        d[kPeriod - 1 + j] = dSeries[j];
    }
    return { k, d };
}

export function adxSeries(candles, period = 14) {
    const n = candles.length;
    const adx = new Array(n).fill(null);
    const plusDI = new Array(n).fill(null);
    const minusDI = new Array(n).fill(null);
    if (n < period + 1) return { adx, plusDI, minusDI };

    const trs = [];
    const plusDM = [];
    const minusDM = [];
    for (let i = 1; i < n; i += 1) {
        const up = candles[i].high - candles[i - 1].high;
        const down = candles[i - 1].low - candles[i].low;
        plusDM.push(up > down && up > 0 ? up : 0);
        minusDM.push(down > up && down > 0 ? down : 0);
        const h = candles[i].high;
        const l = candles[i].low;
        const pc = candles[i - 1].close;
        trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
    }

    let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
    let pdi = plusDM.slice(0, period).reduce((a, b) => a + b, 0) / period;
    let mdi = minusDM.slice(0, period).reduce((a, b) => a + b, 0) / period;

    const dx = () => {
        const sum = pdi + mdi;
        return sum === 0 ? 0 : (Math.abs(pdi - mdi) / sum) * 100;
    };

    const firstDx = dx();
    const dxs = [firstDx];
    let adxValue = null; // warmup: ADX null until `period` DX values [CHART-13]
    plusDI[period] = atr > 0 ? (pdi / atr) * 100 : 0;
    minusDI[period] = atr > 0 ? (mdi / atr) * 100 : 0;

    for (let i = period; i < trs.length; i += 1) {
        atr = (atr * (period - 1) + trs[i]) / period;
        pdi = (pdi * (period - 1) + plusDM[i]) / period;
        mdi = (mdi * (period - 1) + minusDM[i]) / period;
        const dxValue = dx();
        dxs.push(dxValue);
        if (dxs.length < period) adxValue = null;
        else if (dxs.length === period) adxValue = dxs.reduce((a, b) => a + b, 0) / period;
        else adxValue = (adxValue * (period - 1) + dxValue) / period;
        const index = i + 1;
        adx[index] = adxValue;
        plusDI[index] = atr > 0 ? (pdi / atr) * 100 : 0;
        minusDI[index] = atr > 0 ? (mdi / atr) * 100 : 0;
    }

    return { adx, plusDI, minusDI };
}

export function supertrendSeries(candles, period = 10, multiplier = 3) {
    const n = candles.length;
    const line = new Array(n).fill(null);
    const direction = new Array(n).fill('neutral');
    if (n < period + 2) return { line, direction };

    const trs = [];
    for (let i = 1; i < n; i += 1) {
        const h = candles[i].high;
        const l = candles[i].low;
        const pc = candles[i - 1].close;
        trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
    }

    let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
    let finalUpper = null;
    let finalLower = null;
    // Initial direction from price action, not assumed uptrend [CHART-13].
    let trendUp = candles[Math.min(period, n - 1)].close >= candles[0].close;

    for (let i = period; i < n; i += 1) {
        if (i > period) atr = (atr * (period - 1) + trs[i - 1]) / period;
        const hl2 = (candles[i].high + candles[i].low) / 2;
        const basicUpper = hl2 + multiplier * atr;
        const basicLower = hl2 - multiplier * atr;
        const prevClose = candles[i - 1].close;

        finalUpper = finalUpper == null
            ? basicUpper
            : (basicUpper < finalUpper || prevClose > finalUpper ? basicUpper : finalUpper);
        finalLower = finalLower == null
            ? basicLower
            : (basicLower > finalLower || prevClose < finalLower ? basicLower : finalLower);

        if (candles[i].close > finalUpper) trendUp = true;
        else if (candles[i].close < finalLower) trendUp = false;

        line[i] = trendUp ? finalLower : finalUpper;
        direction[i] = trendUp ? 'bullish' : 'bearish';
    }

    return { line, direction };
}

function midpoint(candles, period, endIndex) {
    if (endIndex + 1 < period) return null;
    const start = endIndex - period + 1;
    let high = -Infinity;
    let low = Infinity;
    for (let i = start; i <= endIndex; i += 1) {
        high = Math.max(high, candles[i].high);
        low = Math.min(low, candles[i].low);
    }
    return (high + low) / 2;
}

export function ichimokuSeries(candles, tenkanPeriod = 9, kijunPeriod = 26, senkouBPeriod = 52) {
    const n = candles.length;
    const tenkan = new Array(n).fill(null);
    const kijun = new Array(n).fill(null);
    const senkouA = new Array(n).fill(null);
    const senkouB = new Array(n).fill(null);
    const chikou = new Array(n).fill(null);
    for (let i = 0; i < n; i += 1) {
        const t = midpoint(candles, tenkanPeriod, i);
        const k = midpoint(candles, kijunPeriod, i);
        const b = midpoint(candles, senkouBPeriod, i);
        tenkan[i] = t;
        kijun[i] = k;
        // Senkou spans are plotted kijunPeriod bars ahead (cloud) [CHART-13].
        const j = i + kijunPeriod;
        if (j < n) {
            senkouA[j] = t != null && k != null ? (t + k) / 2 : null;
            senkouB[j] = b;
        }
        // Chikou: close plotted kijunPeriod bars back.
        if (i - kijunPeriod >= 0) chikou[i - kijunPeriod] = candles[i].close;
    }
    return { tenkan, kijun, senkouA, senkouB, chikou };
}

export function vwapSeries(candles, period = 20) {
    const out = new Array(candles.length).fill(null);
    // Rolling VWAP: full window only, no partial-window values [CHART-13].
    for (let i = period - 1; i < candles.length; i += 1) {
        const start = i - period + 1;
        let pv = 0;
        let volume = 0;
        for (let j = start; j <= i; j += 1) {
            const c = candles[j];
            const tp = (c.high + c.low + c.close) / 3;
            pv += tp * c.volume;
            volume += c.volume;
        }
        out[i] = volume > 0 ? pv / volume : null;
    }
    return out;
}

export function stochRsiSeries(candles, rsiPeriod = 14, stochPeriod = 14, kPeriod = 3, dPeriod = 3) {
    const closes = candles.map((c) => c.close);
    const rsi = rsiSeries(closes, rsiPeriod);
    const raw = new Array(closes.length).fill(null);
    for (let i = rsiPeriod + stochPeriod - 1; i < closes.length; i += 1) {
        const slice = rsi.slice(i - stochPeriod + 1, i + 1);
        if (slice.some((v) => v == null)) continue;
        const min = Math.min(...slice);
        const max = Math.max(...slice);
        raw[i] = max === min ? 50 : ((rsi[i] - min) / (max - min)) * 100;
    }
    const k = smaNullable(raw, kPeriod);
    const d = smaNullable(k, dPeriod);
    return { k, d };
}

export function cciSeries(candles, period = 20) {
    const n = candles.length;
    const out = new Array(n).fill(null);
    const typical = candles.map((c) => (c.high + c.low + c.close) / 3);
    for (let i = period - 1; i < n; i += 1) {
        const slice = typical.slice(i - period + 1, i + 1);
        const sma = slice.reduce((a, b) => a + b, 0) / period;
        const dev = slice.reduce((sum, v) => sum + Math.abs(v - sma), 0) / period;
        out[i] = dev === 0 ? 0 : (typical[i] - sma) / (0.015 * dev);
    }
    return out;
}

export function williamsRSeries(candles, period = 14) {
    const n = candles.length;
    const out = new Array(n).fill(null);
    for (let i = period - 1; i < n; i += 1) {
        const slice = candles.slice(i - period + 1, i + 1);
        const highest = Math.max(...slice.map((c) => c.high));
        const lowest = Math.min(...slice.map((c) => c.low));
        out[i] = highest === lowest ? -50 : ((highest - candles[i].close) / (highest - lowest)) * -100;
    }
    return out;
}

export function mfiSeries(candles, period = 14) {
    const n = candles.length;
    const out = new Array(n).fill(null);
    const typical = candles.map((c) => (c.high + c.low + c.close) / 3);
    for (let i = period; i < n; i += 1) {
        let positive = 0;
        let negative = 0;
        for (let j = i - period + 1; j <= i; j += 1) {
            const flow = typical[j] * candles[j].volume;
            if (typical[j] > typical[j - 1]) positive += flow;
            else if (typical[j] < typical[j - 1]) negative += flow;
        }
        out[i] = negative === 0 ? (positive === 0 ? 50 : 100) : 100 - 100 / (1 + positive / negative);
    }
    return out;
}

export function obvSeries(candles, emaPeriod = 20) {
    const n = candles.length;
    const obv = new Array(n).fill(null);
    if (!n) return { obv, ema: [] };
    obv[0] = 0;
    for (let i = 1; i < n; i += 1) {
        if (candles[i].close > candles[i - 1].close) obv[i] = obv[i - 1] + candles[i].volume;
        else if (candles[i].close < candles[i - 1].close) obv[i] = obv[i - 1] - candles[i].volume;
        else obv[i] = obv[i - 1];
    }
    return { obv, ema: emaSeries(obv, emaPeriod) };
}

export function psarSeries(candles, step = 0.02, max = 0.2) {
    const n = candles.length;
    const sar = new Array(n).fill(null);
    const trendUp = new Array(n).fill(true);
    if (n < 2) return { sar, trendUp };
    // Initial trend from first candle direction, documented [CHART-13].
    let up = candles[1].close >= candles[0].close;
    let accel = step;
    let extreme = up ? candles[0].high : candles[0].low;
    let value = up ? candles[0].low : candles[0].high;
    sar[0] = value;
    trendUp[0] = up;
    for (let i = 1; i < n; i += 1) {
        const curr = candles[i];
        const prev = candles[i - 1];
        const furthest = i >= 2 ? candles[i - 2] : candles[i - 1];
        value += accel * (extreme - value);
        if (up) {
            value = Math.min(value, furthest.low, prev.low);
            if (curr.high > extreme) {
                extreme = curr.high;
                accel = Math.min(accel + step, max);
            }
        } else {
            value = Math.max(value, furthest.high, prev.high);
            if (curr.low < extreme) {
                extreme = curr.low;
                accel = Math.min(accel + step, max);
            }
        }
        if ((up && curr.low < value) || (!up && curr.high > value)) {
            accel = step;
            value = extreme;
            up = !up;
            extreme = up ? curr.high : curr.low;
        }
        sar[i] = value;
        trendUp[i] = up;
    }
    return { sar, trendUp };
}

export function volumeRatioSeries(candles, period = 20) {
    const out = new Array(candles.length).fill(null);
    for (let i = period; i < candles.length; i += 1) {
        const start = i - period;
        const slice = candles.slice(start, i);
        const avg = slice.reduce((sum, c) => sum + (c.volume || 0), 0) / Math.max(1, slice.length);
        out[i] = avg > 0 ? (candles[i].volume || 0) / avg : 0;
    }
    return out;
}

export function toLineData(candles, values) {
    return values.map((value, i) => (value == null ? { time: candles[i].time } : { time: candles[i].time, value }));
}
