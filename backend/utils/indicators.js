'use strict';

/**
 * utils/indicators.js — Single source of truth for all technical indicators.
 * Both coinScanner.js and strategyBot.js import from here to guarantee
 * identical calculation logic and matching values.
 *
 * All indicator functions operate on CLOSED candles only.
 * Callers must slice off the last open candle before passing data here:
 *   candles = candles.slice(0, -1)
 *
 * Candle fetch uses Binance Futures so both scanner and bot operate on the
 * same underlying price data.
 */

// ── EMA / SMA Series ──────────────────────────────────────────

/**
 * EMA series seeded from values[0] (matches TradingView default).
 * Returns an array of the same length — every index has a value.
 */
function calcEMASeries(values, period) {
    if (!values.length) return [];
    const k   = 2 / (period + 1);
    const out = [values[0]];
    for (let i = 1; i < values.length; i++) {
        out.push(values[i] * k + out[i - 1] * (1 - k));
    }
    return out;
}

/**
 * EMA series seeded with the SMA of the first `period` values; null until
 * the seed window completes. Used where a first-value seed would fabricate
 * warmup values (MACD signal line, OBV EMA) [STRAT-01/08/10].
 */
function calcEMASeededSeries(values, period) {
    const out = new Array(values.length).fill(null);
    if (!values.length || period < 1 || values.length < period) return out;
    const k = 2 / (period + 1);
    let ema = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
    out[period - 1] = ema;
    for (let i = period; i < values.length; i++) {
        if (values[i] == null) { out[i] = null; continue; }
        ema = values[i] * k + ema * (1 - k);
        out[i] = ema;
    }
    return out;
}

/**
 * SMA series. Returns null for indices before the first full window.
 */
function calcSMASeries(values, period) {
    if (values.length < period) return values.map(() => null);
    const out = new Array(values.length).fill(null);
    let sum = values.slice(0, period).reduce((a, b) => a + b, 0);
    out[period - 1] = sum / period;
    for (let i = period; i < values.length; i++) {
        sum += values[i] - values[i - period];
        out[i] = sum / period;
    }
    return out;
}

// ── RSI ──────────────────────────────────────────────────────

/**
 * RSI using Wilder's smoothing (same as TradingView).
 * STRAT-01: null when undefined (insufficient data or a flat series) —
 * never a fabricated 50/100 that can trigger a condition.
 */
function calcRSI(closes, period = 14) {
    if (closes.length < period + 1) return null;
    let gains = 0, losses = 0;
    for (let i = 1; i <= period; i++) {
        const d = closes[i] - closes[i - 1];
        if (d > 0) gains += d; else losses -= d;
    }
    let avgG = gains / period, avgL = losses / period;
    for (let i = period + 1; i < closes.length; i++) {
        const d = closes[i] - closes[i - 1];
        avgG = (avgG * (period - 1) + Math.max(0, d)) / period;
        avgL = (avgL * (period - 1) + Math.max(0, -d)) / period;
    }
    if (avgL === 0) return avgG === 0 ? null : 100;
    return 100 - 100 / (1 + avgG / avgL);
}

// ── MACD ─────────────────────────────────────────────────────

/**
 * MACD — returns current and previous hist values for cross detection.
 */
function calcMACD(closes, fast = 12, slow = 26, signal = 9) {
    // STRAT-08: SMA-seeded EMAs; null until slow EMA + signal seed complete.
    const emaFast = calcEMASeededSeries(closes, fast);
    const emaSlow = calcEMASeededSeries(closes, slow);
    const macdL = closes.map((_, i) => (emaFast[i] == null || emaSlow[i] == null ? null : emaFast[i] - emaSlow[i]));
    const firstValid = macdL.findIndex((v) => v != null);
    const sigSer = new Array(closes.length).fill(null);
    if (firstValid >= 0) {
        const seeded = calcEMASeededSeries(macdL.slice(firstValid), signal);
        seeded.forEach((v, i) => { sigSer[firstValid + i] = v; });
    }
    const hist = macdL.map((v, i) => (v == null || sigSer[i] == null ? null : v - sigSer[i]));
    const n = macdL.length;
    return {
        macd:     n ? macdL[n - 1] : null,
        signal:   n ? sigSer[n - 1] : null,
        hist:     n ? hist[n - 1] : null,
        macdPrev: n >= 2 ? macdL[n - 2] : null,
        histPrev: n >= 2 ? hist[n - 2] : null,
    };
}

// ── ATR ──────────────────────────────────────────────────────

/**
 * ATR using Wilder's smoothing (same as TradingView).
 * candles must have { high, low, close }.
 */
function calcATR(candles, period = 14) {
    if (candles.length < 2) return null;
    const trs = [];
    for (let i = 1; i < candles.length; i++) {
        const h = candles[i].high, l = candles[i].low, pc = candles[i - 1].close;
        trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
    }
    if (trs.length < period) return null; // STRAT-09: insufficient data is null, not last TR
    let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
    for (let i = period; i < trs.length; i++) {
        atr = (atr * (period - 1) + trs[i]) / period;
    }
    return atr;
}

// ── Bollinger Bands ──────────────────────────────────────────

/**
 * Bollinger Bands — upper, mid, lower. Returns nulls if not enough data.
 */
function calcBollingerBands(closes, period = 20, stdDev = 2) {
    const smaS = calcSMASeries(closes, period);
    const mid  = smaS[smaS.length - 1];
    if (mid == null) return { upper: null, mid: null, lower: null };
    const slice    = closes.slice(-period);
    const variance = slice.reduce((s, v) => s + (v - mid) ** 2, 0) / period;
    const sd       = Math.sqrt(variance);
    return { upper: mid + stdDev * sd, mid, lower: mid - stdDev * sd };
}

// ── Stochastic ───────────────────────────────────────────────

/**
 * Stochastic %K/%D with crossover values.
 * candles must have { high, low, close }.
 */
function calcStochastic(candles, kPeriod = 14, dPeriod = 3) {
    const empty = { k: null, d: null, prevK: null, prevD: null };
    if (candles.length < kPeriod) return empty;
    const kValues = [];
    for (let i = kPeriod - 1; i < candles.length; i++) {
        const slice   = candles.slice(i - kPeriod + 1, i + 1);
        const lowest  = Math.min(...slice.map(c => c.low));
        const highest = Math.max(...slice.map(c => c.high));
        // Flat window: %K is undefined, not a fabricated 50 [STRAT-01].
        const k = highest === lowest ? null : ((candles[i].close - lowest) / (highest - lowest)) * 100;
        kValues.push(k);
    }
    const dSeries = smaNullable(kValues, dPeriod);
    const k     = kValues[kValues.length - 1] ?? null;
    const d     = dSeries[dSeries.length - 1] ?? null;
    const prevK = kValues.length >= 2 ? (kValues[kValues.length - 2] ?? null) : null;
    const prevD = dSeries.length >= 2 ? (dSeries[dSeries.length - 2] ?? null) : null;
    return { k, d, prevK, prevD };
}

// ── Volume ratio ─────────────────────────────────────────────

/**
 * Volume ratio: last candle volume / average of previous `period` candle volumes.
 * candles must have { volume }.
 */
function calcVolumeRatio(candles, period = 20) {
    if (candles.length < period + 1) return null;
    const vols   = candles.map(c => c.volume);
    const avg    = vols.slice(-period - 1, -1).reduce((a, b) => a + b, 0) / period;
    return avg > 0 ? vols[vols.length - 1] / avg : null;
}

// ── RSI series (for Stoch RSI) ───────────────────────────────

function calcRSISeries(closes, period = 14) {
    const out = new Array(closes.length).fill(null);
    if (closes.length < period + 1) return out;

    let gains = 0, losses = 0;
    for (let i = 1; i <= period; i++) {
        const d = closes[i] - closes[i - 1];
        if (d > 0) gains += d; else losses -= d;
    }

    let avgG = gains / period, avgL = losses / period;
    out[period] = avgL === 0 ? (avgG === 0 ? null : 100) : 100 - 100 / (1 + avgG / avgL);

    for (let i = period + 1; i < closes.length; i++) {
        const d = closes[i] - closes[i - 1];
        avgG = (avgG * (period - 1) + Math.max(0, d)) / period;
        avgL = (avgL * (period - 1) + Math.max(0, -d)) / period;
        out[i] = avgL === 0 ? (avgG === 0 ? null : 100) : 100 - 100 / (1 + avgG / avgL);
    }

    return out;
}

// ── ADX / DMI ────────────────────────────────────────────────

/**
 * ADX and +DI/-DI using Wilder smoothing.
 * Returns the latest values only; all callers compare the current bar.
 */
function calcADX(candles, period = 14) {
    if (candles.length < period + 1) {
        return { adx: null, plusDI: null, minusDI: null };
    }

    const trs = [], plusDM = [], minusDM = [];
    for (let i = 1; i < candles.length; i++) {
        const up   = candles[i].high - candles[i - 1].high;
        const down = candles[i - 1].low - candles[i].low;
        plusDM.push(up > down && up > 0 ? up : 0);
        minusDM.push(down > up && down > 0 ? down : 0);

        const h  = candles[i].high;
        const l  = candles[i].low;
        const pc = candles[i - 1].close;
        trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
    }

    let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
    let pdi = plusDM.slice(0, period).reduce((a, b) => a + b, 0) / period;
    let mdi = minusDM.slice(0, period).reduce((a, b) => a + b, 0) / period;

    // VERIFY (indicator C10): flat market (no true range / no directional
    // movement) is null ADX, matching the custom engine — never 0, which
    // would satisfy "ADX < 25" on a dead market.
    const dx = () => {
        const sum = pdi + mdi;
        return atr > 0 ? (sum === 0 ? 0 : (Math.abs(pdi - mdi) / sum) * 100) : null;
    };

    const dxs = [dx()];
    for (let i = period; i < trs.length; i++) {
        atr = (atr * (period - 1) + trs[i]) / period;
        pdi = (pdi * (period - 1) + plusDM[i]) / period;
        mdi = (mdi * (period - 1) + minusDM[i]) / period;
        dxs.push(dx());
    }

    // STRAT-10: ADX needs a full period of valid DX values; averaging fewer
    // fabricates trend strength during warmup. Null DX bars are skipped,
    // mirroring the custom engine's RMA over valid DX only. If the latest
    // DX is null (market went flat), ADX is null too.
    let adx = null;
    const validDxs = dxs.filter((v) => v != null);
    if (dxs[dxs.length - 1] != null && validDxs.length >= period) {
        adx = validDxs.slice(0, period).reduce((a, b) => a + b, 0) / period;
        for (let i = period; i < validDxs.length; i++) {
            adx = (adx * (period - 1) + validDxs[i]) / period;
        }
    }

    return {
        adx,
        plusDI:  atr > 0 ? (pdi / atr) * 100 : null,
        minusDI: atr > 0 ? (mdi / atr) * 100 : null,
    };
}

// ── Supertrend ───────────────────────────────────────────────
// Shared single source of truth for the Indicator Builder (BUILTIN Supertrend)
// and the Strategy Builder (native SUPERTREND block). Mirrors TradingView's
// ta.supertrend(factor, atrPeriod):
//   - ATR is Wilder's RMA of true range (seeded by the SMA of the first
//     `period` true ranges, same as Pine ta.atr / ta.rma);
//   - basic bands = hl2 ± multiplier × ATR, with the ratchet rules below;
//   - the first ATR-valid bar starts in the "down" direction (upper band);
//   - afterwards the direction only flips when close crosses the active band.
// Returns the full aligned series:
//   values[i]      = active Supertrend line at bar i (null before warm-up)
//   directions[i]  = 'bullish' | 'bearish' | null
//   firstValidBar  = index of the first computed bar (-1 if never)
//   computedBars   = number of bars with a real computed direction
function calcSupertrendSeries(candles, period = 10, multiplier = 3) {
    const list = Array.isArray(candles) ? candles : [];
    const n = list.length;
    const p = Math.max(1, Math.round(Number(period) || 10));
    const multRaw = Number(multiplier);
    const mult = Number.isFinite(multRaw) && multRaw > 0 ? multRaw : 3;
    const values = new Array(n).fill(null);
    const directions = new Array(n).fill(null);

    // IND-17: one ATR convention everywhere — Wilder, TR from bar 1 (needs a
    // previous close), seed = SMA of the first `p` true ranges at bar p.
    const tr = new Array(n).fill(null);
    for (let i = 1; i < n; i += 1) {
        const c = list[i];
        const pc = Number(list[i - 1].close);
        const v = Math.max(Number(c.high) - Number(c.low), Math.abs(Number(c.high) - pc), Math.abs(Number(c.low) - pc));
        tr[i] = Number.isFinite(v) ? v : null;
    }
    const atr = new Array(n).fill(null);
    if (n > p && tr.slice(1, p + 1).every((v) => v != null)) {
        let rma = tr.slice(1, p + 1).reduce((a, b) => a + b, 0) / p;
        atr[p] = rma;
        for (let i = p + 1; i < n; i += 1) {
            if (tr[i] == null) continue; // IND-24: carry across a bad bar, stay null there
            rma = (rma * (p - 1) + tr[i]) / p;
            atr[i] = rma;
        }
    }

    let upperBand = null;
    let lowerBand = null;
    let superTrend = null;
    let started = false;
    let computedBars = 0;
    let firstValidBar = -1;

    for (let i = 0; i < n; i += 1) {
        if (atr[i] == null || !Number.isFinite(Number(list[i].close))) continue;
        const high = Number(list[i].high);
        const low = Number(list[i].low);
        const close = Number(list[i].close);
        const src = (high + low) / 2;
        const rawUpper = src + mult * atr[i];
        const rawLower = src - mult * atr[i];
        // IND-34: initialise bands from the raw band, not 0 (breaks near-zero series).
        const prevUpper = upperBand == null ? rawUpper : upperBand;
        const prevLower = lowerBand == null ? rawLower : lowerBand;
        const prevClose = i > 0 ? Number(list[i - 1].close) : null;
        lowerBand = rawLower > prevLower || (prevClose != null && prevClose < prevLower) ? rawLower : prevLower;
        upperBand = rawUpper < prevUpper || (prevClose != null && prevClose > prevUpper) ? rawUpper : prevUpper;

        // TV's direction: 1 = down (plot upper band), -1 = up (plot lower band).
        let dir;
        if (!started) {
            // na(atr[1]) on the first ATR-valid bar -> TV starts in the down
            // direction (upper band). This is NOT a flip: there is no prior
            // real bar to flip from.
            dir = 1;
        } else if (superTrend === prevUpper) {
            dir = close > upperBand ? -1 : 1;
        } else {
            dir = close < lowerBand ? 1 : -1;
        }
        superTrend = dir === -1 ? lowerBand : upperBand;
        values[i] = superTrend;
        directions[i] = dir === -1 ? 'bullish' : 'bearish';
        if (firstValidBar < 0) firstValidBar = i;
        computedBars += 1;
        started = true;
    }

    return { values, directions, firstValidBar, computedBars };
}

// Latest-value view of the shared Supertrend series for strategy snapshots.
// `hasPriorRealBar` is false until at least two bars have a computed direction,
// so flip_bullish / flip_bearish can never fire on the first computable bar.
function calcSupertrend(candles, period = 10, multiplier = 3) {
    const list = Array.isArray(candles) ? candles : [];
    const series = calcSupertrendSeries(list, period, multiplier);
    let last = -1;
    let prev = -1;
    for (let i = list.length - 1; i >= 0; i -= 1) {
        if (series.directions[i] == null) continue;
        if (last < 0) last = i;
        else { prev = i; break; }
    }
    if (last < 0) {
        return {
            direction: 'neutral', prevDirection: 'neutral', value: null,
            hasPriorRealBar: false, firstValidBar: -1, computedBars: 0,
        };
    }
    return {
        direction: series.directions[last],
        prevDirection: prev >= 0 ? series.directions[prev] : 'neutral',
        value: series.values[last],
        hasPriorRealBar: prev >= 0,
        firstValidBar: series.firstValidBar,
        computedBars: series.computedBars,
    };
}

// ── Ichimoku ─────────────────────────────────────────────────

function midpoint(candles, period, endIndex) {
    if (endIndex + 1 < period) return null;
    const start = endIndex - period + 1;
    let high = -Infinity, low = Infinity;
    for (let i = start; i <= endIndex; i++) {
        high = Math.max(high, candles[i].high);
        low  = Math.min(low, candles[i].low);
    }
    return (high + low) / 2;
}

function calcIchimoku(candles, tenkanPeriod = 9, kijunPeriod = 26, senkouBPeriod = 52) {
    const n = candles.length;
    if (!n) {
        return {
            tenkan: null, kijun: null, prevTenkan: null, prevKijun: null,
            senkouA: null, senkouB: null, cloudA: null, cloudB: null,
        };
    }
    // IND-34: no blanket gate — each line is null only until its own window
    // (and, for the cloud, its displacement) is actually available.

    const i = n - 1;
    const tenkan   = midpoint(candles, tenkanPeriod, i);
    const kijun    = midpoint(candles, kijunPeriod, i);
    const prevTenkan = midpoint(candles, tenkanPeriod, i - 1);
    const prevKijun  = midpoint(candles, kijunPeriod, i - 1);

    // Raw spans match TradingView's ta.ichimoku() values at the current bar.
    const senkouA = tenkan != null && kijun != null ? (tenkan + kijun) / 2 : null;
    const senkouB = midpoint(candles, senkouBPeriod, i);

    // The cloud drawn on the current candle was projected from `kijunPeriod`
    // bars ago. Keep those shifted values separately so "above/below cloud"
    // compares price with what the trader actually sees.
    const shifted = i - kijunPeriod;
    const shiftedTenkan = shifted >= 0 ? midpoint(candles, tenkanPeriod, shifted) : null;
    const shiftedKijun = shifted >= 0 ? midpoint(candles, kijunPeriod, shifted) : null;
    const cloudA = shiftedTenkan != null && shiftedKijun != null
        ? (shiftedTenkan + shiftedKijun) / 2
        : null;
    const cloudB = shifted >= 0 ? midpoint(candles, senkouBPeriod, shifted) : null;

    return { tenkan, kijun, prevTenkan, prevKijun, senkouA, senkouB, cloudA, cloudB };
}

// ── VWAP (rolling) ───────────────────────────────────────────

function calcVWAP(candles, period = 20) {
    if (candles.length < period) return { value: null, prev: null };

    const calcAt = (end) => {
        if (end + 1 < period) return null;
        const start = end - period + 1;
        let pv = 0, volume = 0;
        for (let i = start; i <= end; i++) {
            const c  = candles[i];
            const tp = (c.high + c.low + c.close) / 3;
            pv     += tp * c.volume;
            volume += c.volume;
        }
        return volume > 0 ? pv / volume : null;
    };

    const n = candles.length;
    return { value: calcAt(n - 1), prev: n >= 2 ? calcAt(n - 2) : null };
}

// Session VWAP (STRAT-10): cumulative from the UTC day start of the last
// candle. Candles need `time` (ms); without it the session is undefined.
function calcSessionVWAP(candles) {
    if (!candles.length || !Number.isFinite(Number(candles[candles.length - 1].time))) {
        return { value: null, prev: null };
    }
    const lastTime = Number(candles[candles.length - 1].time);
    const dayStart = Math.floor(lastTime / 86400000) * 86400000;
    const calcUpTo = (end) => {
        let pv = 0, volume = 0;
        for (let i = 0; i <= end; i++) {
            if (Number(candles[i].time) < dayStart) continue;
            const c = candles[i];
            pv += ((c.high + c.low + c.close) / 3) * c.volume;
            volume += c.volume;
        }
        return volume > 0 ? pv / volume : null;
    };
    const n = candles.length;
    return { value: calcUpTo(n - 1), prev: n >= 2 ? calcUpTo(n - 2) : null };
}

// ── Stochastic RSI ───────────────────────────────────────────

function smaNullable(values, period) {
    const out = new Array(values.length).fill(null);
    for (let i = period - 1; i < values.length; i++) {
        const slice = values.slice(i - period + 1, i + 1);
        if (slice.some((v) => v == null)) continue;
        out[i] = slice.reduce((a, b) => a + b, 0) / period;
    }
    return out;
}

function calcStochRSI(candles, rsiPeriod = 14, stochPeriod = 14, kPeriod = 3, dPeriod = 3) {
    const closes = candles.map((c) => c.close);
    const rsi     = calcRSISeries(closes, rsiPeriod);
    const raw     = new Array(closes.length).fill(null);

    for (let i = rsiPeriod + stochPeriod - 1; i < closes.length; i++) {
        const slice = rsi.slice(i - stochPeriod + 1, i + 1);
        if (slice.some((v) => v == null)) continue;
        const min = Math.min(...slice);
        const max = Math.max(...slice);
        raw[i] = max === min ? null : ((rsi[i] - min) / (max - min)) * 100;
    }

    const kSeries = smaNullable(raw, kPeriod);
    const dSeries = smaNullable(kSeries, dPeriod);

    for (let i = closes.length - 1; i >= 0; i--) {
        if (kSeries[i] == null || dSeries[i] == null) continue;
        let prev = i - 1;
        while (prev >= 0 && (kSeries[prev] == null || dSeries[prev] == null)) prev--;
        return {
            k: kSeries[i],
            d: dSeries[i],
            prevK: prev >= 0 ? kSeries[prev] : null,
            prevD: prev >= 0 ? dSeries[prev] : null,
        };
    }

    return { k: null, d: null, prevK: null, prevD: null };
}

// ── CCI ──────────────────────────────────────────────────────

function calcCCI(candles, period = 20) {
    if (candles.length < period) return { value: null, prev: null };

    const typical = candles.map((c) => (c.high + c.low + c.close) / 3);
    const calcAt = (end) => {
        const slice = typical.slice(end - period + 1, end + 1);
        const sma   = slice.reduce((a, b) => a + b, 0) / period;
        const dev   = slice.reduce((sum, v) => sum + Math.abs(v - sma), 0) / period;
        return dev === 0 ? null : (typical[end] - sma) / (0.015 * dev);
    };

    const n = candles.length;
    return { value: calcAt(n - 1), prev: n - 1 >= period ? calcAt(n - 2) : null };
}

// ── Williams %R ──────────────────────────────────────────────

function calcWilliamsR(candles, period = 14) {
    if (candles.length < period) return { value: null, prev: null };

    const calcAt = (end) => {
        const slice   = candles.slice(end - period + 1, end + 1);
        const highest = Math.max(...slice.map((c) => c.high));
        const lowest  = Math.min(...slice.map((c) => c.low));
        return highest === lowest ? null : ((highest - candles[end].close) / (highest - lowest)) * -100;
    };

    const n = candles.length;
    return { value: calcAt(n - 1), prev: n - 1 >= period ? calcAt(n - 2) : null };
}

// ── Money Flow Index ─────────────────────────────────────────

function calcMFI(candles, period = 14) {
    if (candles.length < period + 1) return { value: null, prev: null };

    const typical = candles.map((c) => (c.high + c.low + c.close) / 3);
    const calcAt = (end) => {
        let positive = 0, negative = 0;
        for (let i = end - period + 1; i <= end; i++) {
            const flow = typical[i] * candles[i].volume;
            if (typical[i] > typical[i - 1]) positive += flow;
            else if (typical[i] < typical[i - 1]) negative += flow;
        }
        if (negative === 0) return positive === 0 ? null : 100;
        return 100 - 100 / (1 + positive / negative);
    };

    const n = candles.length;
    return { value: calcAt(n - 1), prev: n - 2 >= period ? calcAt(n - 2) : null };
}

// ── On-Balance Volume ────────────────────────────────────────

function calcOBV(candles, emaPeriod = 20) {
    if (!candles.length) return { obv: null, prevObv: null, ema: null, prevEma: null };

    const series = [0];
    for (let i = 1; i < candles.length; i++) {
        const prev = series[i - 1];
        if (candles[i].close > candles[i - 1].close) series.push(prev + candles[i].volume);
        else if (candles[i].close < candles[i - 1].close) series.push(prev - candles[i].volume);
        else series.push(prev);
    }

    const ema = calcEMASeededSeries(series, emaPeriod);
    const n   = series.length;
    return {
        obv: series[n - 1],
        prevObv: n >= 2 ? series[n - 2] : null,
        ema: ema[n - 1],
        prevEma: n >= 2 ? ema[n - 2] : null,
    };
}

// ── Parabolic SAR ────────────────────────────────────────────

function calcPSAR(candles, step = 0.02, max = 0.2) {
    // STRAT-01/10: no fabricated bullish trend on insufficient data. Ordering
    // matches the reference PSAR series (custom/frontend/technicalindicators).
    if (candles.length < 3) {
        return { sar: null, prevSar: null, trendUp: null, prevTrendUp: null };
    }
    let trendUp = true;
    let accel = step;
    let extreme = candles[0].high;
    let sar = candles[0].low;
    let prevSar = sar;
    let prevTrendUp = trendUp;
    for (let i = 1; i < candles.length; i++) {
        const curr = candles[i];
        const prev = candles[i - 1];
        const furthest = i >= 2 ? candles[i - 2] : prev;
        prevSar = sar;
        prevTrendUp = trendUp;
        sar = sar + accel * (extreme - sar);
        if (trendUp) sar = Math.min(sar, furthest.low, prev.low);
        else sar = Math.max(sar, furthest.high, prev.high);
        // IND-34: reversal judged before EP/AF update with the current bar.
        if ((trendUp && curr.low < sar) || (!trendUp && curr.high > sar)) {
            sar = extreme;
            accel = step;
            trendUp = !trendUp;
            extreme = trendUp ? curr.high : curr.low;
        } else if (trendUp) {
            if (curr.high > extreme) { extreme = curr.high; accel = Math.min(accel + step, max); }
        } else if (curr.low < extreme) { extreme = curr.low; accel = Math.min(accel + step, max); }
    }
    return { sar, prevSar, trendUp, prevTrendUp };
}

// ── Binance Futures candle fetch ─────────────────────────────

/**
 * Fetch OHLCV candles from Binance Futures (fapi).
 * interval uses Binance format: '1m','5m','15m','1h','4h','1d', etc.
 * Returns candles sorted oldest-first.
 */
async function fetchCandles(sym, interval, limit) {
    const r = await fetch(`https://fapi.binance.com/fapi/v1/klines?symbol=${sym}&interval=${interval}&limit=${limit}`);
    if (!r.ok) throw new Error(`Candles ${sym}/${interval}: HTTP ${r.status}`);
    return (await r.json()).map(c => ({
        time: c[0], open: +c[1], high: +c[2], low: +c[3], close: +c[4], volume: +c[5],
    }));
}

module.exports = {
    calcEMASeries,
    calcEMASeededSeries,
    calcSMASeries,
    calcRSISeries,
    calcRSI,
    calcMACD,
    calcATR,
    calcBollingerBands,
    calcStochastic,
    calcVolumeRatio,
    calcADX,
    calcSupertrendSeries,
    calcSupertrend,
    calcIchimoku,
    calcVWAP,
    calcSessionVWAP,
    calcStochRSI,
    calcCCI,
    calcWilliamsR,
    calcMFI,
    calcOBV,
    calcPSAR,
    fetchCandles,
};
