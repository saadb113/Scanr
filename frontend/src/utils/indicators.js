// Indicator series used by the replay chart. The formulas intentionally mirror
// backend/utils/indicators.js (the same functions the live strategy bot and
// backtester evaluate) so chart values match strategy decisions.

export function emaSeries(values, period) {
    if (!values.length) return [];
    const k = 2 / (period + 1);
    const raw = [values[0]];
    for (let i = 1; i < values.length; i += 1) raw.push(values[i] * k + raw[i - 1] * (1 - k));
    // SCAN-15: warmup honesty — same recursion/values as backend
    // calcEMASeries, but indices before the seed window completes are
    // null instead of fabricated readings consumers cannot distinguish.
    return raw.map((v, i) => (i < period - 1 ? null : v));
}

// SMA-seeded EMA (mirrors backend calcEMASeededSeries): null until the
// seed window completes, used for MACD so frontend == backend values.
function emaSeededSeries(values, period) {
    const out = new Array(values.length).fill(null);
    if (!values.length || period < 1 || values.length < period) return out;
    const k = 2 / (period + 1);
    let ema = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
    out[period - 1] = ema;
    for (let i = period; i < values.length; i += 1) {
        if (values[i] == null) { out[i] = null; continue; }
        ema = values[i] * k + ema * (1 - k);
        out[i] = ema;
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
    out[period] = avgL === 0 ? (avgG === 0 ? null : 100) : 100 - 100 / (1 + avgG / avgL);
    for (let i = period + 1; i < closes.length; i += 1) {
        const d = closes[i] - closes[i - 1];
        avgG = (avgG * (period - 1) + Math.max(0, d)) / period;
        avgL = (avgL * (period - 1) + Math.max(0, -d)) / period;
        out[i] = avgL === 0 ? (avgG === 0 ? null : 100) : 100 - 100 / (1 + avgG / avgL);
    }
    return out;
}

export function macdSeries(closes, fast = 12, slow = 26, signal = 9) {
    // SCAN-15: SMA-seeded EMAs exactly like backend calcMACD — macd null
    // until slow seed (index slow-1), signal/hist null until signal seed
    // completes (index slow+signal-2). No bar-0 artefacts.
    const emaFast = emaSeededSeries(closes, fast);
    const emaSlow = emaSeededSeries(closes, slow);
    const macd = closes.map((_, i) => (emaFast[i] == null || emaSlow[i] == null ? null : emaFast[i] - emaSlow[i]));
    const firstValid = macd.findIndex((v) => v != null);
    const signalLine = new Array(closes.length).fill(null);
    if (firstValid >= 0) {
        emaSeededSeries(macd.slice(firstValid), signal).forEach((v, i) => { signalLine[firstValid + i] = v; });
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
        const value = highest === lowest ? null : ((candles[i].close - lowest) / (highest - lowest)) * 100;
        kValues.push(value);
        k[i] = value;
    }
    const dSeries = smaNullable(kValues, dPeriod);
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

    // Flat market = null ADX (backend/custom parity), never 0.
    const dx = () => {
        const sum = pdi + mdi;
        return atr > 0 ? (sum === 0 ? 0 : (Math.abs(pdi - mdi) / sum) * 100) : null;
    };

    const validDxs = [];
    const firstDx = dx();
    if (firstDx != null) validDxs.push(firstDx);
    let adxValue = null;
    plusDI[period] = atr > 0 ? (pdi / atr) * 100 : null;
    minusDI[period] = atr > 0 ? (mdi / atr) * 100 : null;

    for (let i = period; i < trs.length; i += 1) {
        atr = (atr * (period - 1) + trs[i]) / period;
        pdi = (pdi * (period - 1) + plusDM[i]) / period;
        mdi = (mdi * (period - 1) + minusDM[i]) / period;
        const dxValue = dx();
        if (dxValue != null) {
            validDxs.push(dxValue);
            if (validDxs.length === period) {
                adxValue = validDxs.reduce((a, b) => a + b, 0) / period;
            } else if (validDxs.length > period) {
                adxValue = (adxValue * (period - 1) + dxValue) / period;
            }
        }
        const index = i + 1;
        adx[index] = dxValue == null ? null : adxValue;
        plusDI[index] = atr > 0 ? (pdi / atr) * 100 : null;
        minusDI[index] = atr > 0 ? (mdi / atr) * 100 : null;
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
    // VERIFY (indicator C8): port of backend calcSupertrendSeries — the first
    // ATR-valid bar starts bearish (upper band, TradingView ta.supertrend),
    // and flips are judged against the band that was active last bar.
    let prevLine = null;
    let started = false;

    for (let i = period; i < n; i += 1) {
        if (i > period) atr = (atr * (period - 1) + trs[i - 1]) / period;
        const hl2 = (candles[i].high + candles[i].low) / 2;
        const basicUpper = hl2 + multiplier * atr;
        const basicLower = hl2 - multiplier * atr;
        const prevClose = candles[i - 1].close;
        const prevUpper = finalUpper == null ? basicUpper : finalUpper;
        const prevLower = finalLower == null ? basicLower : finalLower;

        finalLower = basicLower > prevLower || prevClose < prevLower ? basicLower : prevLower;
        finalUpper = basicUpper < prevUpper || prevClose > prevUpper ? basicUpper : prevUpper;

        let trendUp;
        if (!started) trendUp = false;
        else if (prevLine === prevUpper) trendUp = candles[i].close > finalUpper;
        else trendUp = !(candles[i].close < finalLower);

        line[i] = trendUp ? finalLower : finalUpper;
        direction[i] = trendUp ? 'bullish' : 'bearish';
        prevLine = line[i];
        started = true;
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

export function ichimokuSeries(candles, tenkanPeriod = 9, kijunPeriod = 26, senkouBPeriod = 52, displacement = kijunPeriod) {
    const n = candles.length;
    const tenkan = new Array(n).fill(null);
    const kijun = new Array(n).fill(null);
    const senkouA = new Array(n).fill(null);
    const senkouB = new Array(n).fill(null);
    const chikou = new Array(n).fill(null);
    for (let i = 0; i < n; i += 1) {
        const t = midpoint(candles, tenkanPeriod, i);
        const k = midpoint(candles, kijunPeriod, i);
        tenkan[i] = t;
        kijun[i] = k;
        // TV/Altrady: displacement 26 plots spans 25 bars ahead (offset semantics).
        const j = i - Math.max(0, displacement - 1);
        if (j >= 0) {
            const tj = midpoint(candles, tenkanPeriod, j);
            const kj = midpoint(candles, kijunPeriod, j);
            senkouA[i] = tj != null && kj != null ? (tj + kj) / 2 : null;
            senkouB[i] = midpoint(candles, senkouBPeriod, j);
        }
        const cj = i + Math.max(0, displacement - 1);
        if (cj < n) chikou[i] = candles[cj].close;
    }
    return { tenkan, kijun, senkouA, senkouB, chikou };
}

export function vwapSeries(candles, period = 20) {
    const out = new Array(candles.length).fill(null);
    for (let i = 0; i < candles.length; i += 1) {
        if (i < period - 1) continue;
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
        raw[i] = max === min ? null : ((rsi[i] - min) / (max - min)) * 100;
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
        out[i] = dev === 0 ? null : (typical[i] - sma) / (0.015 * dev);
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
        out[i] = highest === lowest ? null : ((highest - candles[i].close) / (highest - lowest)) * -100;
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
        out[i] = negative === 0 ? (positive === 0 ? null : 100) : 100 - 100 / (1 + positive / negative);
    }
    return out;
}

export function obvSeries(candles, emaPeriod = 20) {
    const n = candles.length;
    const obv = new Array(n).fill(null);
    if (!n || !candles.some((c) => (c.volume || 0) > 0)) return { obv, ema: new Array(n).fill(null) };
    obv[0] = 0;
    for (let i = 1; i < n; i += 1) {
        if (candles[i].close > candles[i - 1].close) obv[i] = obv[i - 1] + candles[i].volume;
        else if (candles[i].close < candles[i - 1].close) obv[i] = obv[i - 1] - candles[i].volume;
        else obv[i] = obv[i - 1];
    }
    // Backend calcOBV EMA is SMA-seeded; match it exactly.
    return { obv, ema: emaSeededSeries(obv, emaPeriod) };
}

export function psarSeries(candles, step = 0.02, max = 0.2, increment = step) {
    const n = candles.length;
    const sar = new Array(n).fill(null);
    const trendUp = new Array(n).fill(true);
    if (n < 2) return { sar, trendUp };
    let up = true;
    let accel = step;
    let extreme = candles[0].high;
    let value = candles[0].low;
    sar[0] = value;
    trendUp[0] = up;
    for (let i = 1; i < n; i += 1) {
        const curr = candles[i];
        const prev = candles[i - 1];
        const furthest = i >= 2 ? candles[i - 2] : candles[i - 1];
        value += accel * (extreme - value);
        if (up) value = Math.min(value, furthest.low, prev.low);
        else value = Math.max(value, furthest.high, prev.high);
        if ((up && curr.low < value) || (!up && curr.high > value)) {
            accel = step;
            value = extreme;
            up = !up;
            extreme = up ? curr.high : curr.low;
        } else if (up) {
            if (curr.high > extreme) { extreme = curr.high; accel = Math.min(accel + increment, max); }
        } else if (curr.low < extreme) { extreme = curr.low; accel = Math.min(accel + increment, max); }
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
        out[i] = avg > 0 ? (candles[i].volume || 0) / avg : null;
    }
    return out;
}

export function toLineData(candles, values) {
    return values.map((value, i) => (value == null ? { time: candles[i].time } : { time: candles[i].time, value }));
}
