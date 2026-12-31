// Chart indicators, family D: remaining standard Altrady catalogue
// (moving-average variants, regression/volatility studies, volume proxies,
// session / 52-week levels).
//
// Contract (shared with the other indicator families):
//   INDICATORS_STD2 = { id: def }
//   def = { label, short, category, description, pane, inputs, compute }
//   compute(candles, inputs, ctx) -> { series, guides, range }
//   series entries come from indicatorCore's S(key,label,color,data,extra);
//   `guides` is an array of NUMBER levels; `range` is
//   { minValue, maxValue } or null (auto-scale).
// Every series is aligned to `candles` ({time,open,high,low,close,volume},
// time in unix seconds); warmup / undefined values are null, never NaN.
// `pane:true` = own pane, `pane:false` = price overlay.
//
// Approximations / judgement calls (also noted per indicator):
//  - trendStrength is Wilder ADX (0-100) with +DI/-DI; there is no separate
//    "trend strength" feed, ADX is the standard bounded measure.
//  - advanceDecline has no market-breadth data on a single-symbol chart,
//    so it approximates breadth from this symbol's up-bar vs down-bar
//    volume: (upVol - downVol) / (upVol + downVol) over `length` bars.
//  - volumeDelta has no tick bid/ask data, so intrabar delta is estimated
//    from close location within the bar range times volume.
//  - chandeForecast uses the fitted regression endpoint (current bar) as
//    the forecast reference, as most platforms do, not a one-step-ahead
//    projection made on the previous bar.
//  - detrendedSyntheticPrice is Ehlers' quarter-cycle EMA minus
//    half-cycle EMA of a fixed dominant-cycle `length` (not measured).
//  - volOHLC is the Garman-Klass OHLC variance estimator (Yang-Zhang
//    would additionally need a reliable overnight-gap term).
//  - volZeroTrend assumes zero drift: RMS log return instead of the
//    demeaned stdev used by volCloseClose.
//  - sessionsInd uses fixed UTC session windows (Asia 00-08, London
//    08-17, New York 13-22, no DST adjustment); session high/low lines
//    carry the last session's range forward outside its window.
//  - McGinley / KAMA seed from the SMA of the first `length` bars.
//  - Zero-range / zero-volume fallbacks return 0 (or the neutral value:
//    rankCorrelation 0, rviVolatility 50, massIndex ratio 1) rather than
//    null once warmed up, so flat forex-style feeds still plot.

import {
  N, clamp, sma, ema, wma, rma, stdev, highest, lowest, sumSeries,
  sourceSeries, trueRange, atr, map1, map2, inp, S,
} from './indicatorCore.js';

const BLUE = '#2962FF';
const ORANGE = '#FF6D00';
const PURPLE = '#9C27B0';
const TEAL = '#089981';
const RED = '#F23645';
const GRAY = '#787B86';
const YELLOW = '#F7B924';
const CYAN = '#22D3EE';
const PINK = '#F472B6';

const iv = (inputs, key, def) => (inputs && inputs[key] != null ? inputs[key] : def);
const len = (inputs, key, def) => Math.max(1, Math.round(N(iv(inputs, key, def), def)));
const numIn = (inputs, key, def) => N(iv(inputs, key, def), def);
const boolIn = (inputs, key, def) => (inputs && inputs[key] != null ? !!inputs[key] : def);
const line = (key, label, color, data, extra = {}) => S(key, label, color, data, { kind: 'line', width: 2, style: 'solid', ...extra });
const hist = (key, label, color, data, extra = {}) => S(key, label, color, data, { kind: 'hist', width: 1, style: 'solid', ...extra });
const volOf = (c) => Math.max(0, N(c && c.volume));
const signColors = (data) => data.map((v) => (v == null ? null : v >= 0 ? TEAL : RED));

const MA_TYPES = ['SMA', 'EMA', 'WMA', 'SMMA'];
const maByType = (values, period, type) => {
  if (type === 'EMA') return ema(values, period);
  if (type === 'WMA') return wma(values, period);
  if (type === 'SMMA') return rma(values, period);
  return sma(values, period);
};
const maTypeOf = (inputs) => (MA_TYPES.includes(iv(inputs, 'maType', 'SMA')) ? iv(inputs, 'maType', 'SMA') : 'SMA');
const maTypeInput = () => inp.select('maType', 'MA Type', 'SMA', MA_TYPES);

// Least-squares fit per window: endpoint (basis), slope, standard error of
// estimate sqrt(SSE/(p-2)) and population residual stdev sqrt(SSE/p).
function regressionParts(values, period) {
  const p = Math.max(2, Math.round(period));
  const n = values.length;
  const basis = new Array(n).fill(null);
  const slope = new Array(n).fill(null);
  const se = new Array(n).fill(null);
  const residSd = new Array(n).fill(null);
  const sx = (p * (p - 1)) / 2;
  const sxx = ((p - 1) * p * (2 * p - 1)) / 6;
  const denom = p * sxx - sx * sx;
  for (let i = p - 1; i < n; i += 1) {
    let sy = 0; let sxy = 0; let ok = true;
    for (let j = 0; j < p; j += 1) {
      const v = values[i - p + 1 + j];
      if (v == null || !Number.isFinite(v)) { ok = false; break; }
      sy += v; sxy += j * v;
    }
    if (!ok) continue;
    const b = (p * sxy - sx * sy) / denom;
    const a = (sy - b * sx) / p;
    let sse = 0;
    for (let j = 0; j < p; j += 1) sse += (values[i - p + 1 + j] - (a + b * j)) ** 2;
    basis[i] = a + b * (p - 1);
    slope[i] = b;
    se[i] = p > 2 ? Math.sqrt(sse / (p - 2)) : 0;
    residSd[i] = Math.sqrt(sse / p);
  }
  return { basis, slope, se, residSd };
}

// Wilder Swing Index per bar (null on the first bar, 0 on a flat pair).
function swingIndexSeries(candles, limitMove) {
  const limit = limitMove > 0 ? limitMove : 10;
  return candles.map((c, i) => {
    if (i === 0) return null;
    const prev = candles[i - 1];
    const a = Math.abs(c.high - prev.close);
    const b = Math.abs(c.low - prev.close);
    const range = Math.abs(c.high - c.low);
    const d = Math.abs(prev.close - prev.open);
    const k = Math.max(a, b);
    let r;
    if (a >= b && a >= range) r = a - b / 2 + d / 4;
    else if (b >= range) r = b - a / 2 + d / 4;
    else r = range + d / 4;
    if (!(r > 0)) return 0;
    const numerator = (c.close - prev.close) + 0.5 * (c.close - c.open) + 0.25 * (prev.close - prev.open);
    return 50 * (numerator / r) * (k / limit);
  });
}

// Wilder ADX with +DI / -DI (smoothed sums seeded from the first `period`
// directional-movement values; ADX seeded from the first `period` DX values).
function adxParts(candles, period) {
  const p = Math.max(1, Math.round(period));
  const n = candles.length;
  const plusDI = new Array(n).fill(null);
  const minusDI = new Array(n).fill(null);
  const adx = new Array(n).fill(null);
  let sTR = 0; let sPlus = 0; let sMinus = 0; let seeded = false;
  let dxSum = 0; let dxCount = 0; let adxPrev = null;
  for (let i = 1; i < n; i += 1) {
    const c = candles[i]; const prev = candles[i - 1];
    const up = c.high - prev.high;
    const down = prev.low - c.low;
    const plusDM = up > down && up > 0 ? up : 0;
    const minusDM = down > up && down > 0 ? down : 0;
    const tr = Math.max(c.high - c.low, Math.abs(c.high - prev.close), Math.abs(c.low - prev.close));
    if (!seeded) {
      sTR += tr; sPlus += plusDM; sMinus += minusDM;
      if (i < p) continue;
      seeded = true;
    } else {
      sTR = sTR - sTR / p + tr;
      sPlus = sPlus - sPlus / p + plusDM;
      sMinus = sMinus - sMinus / p + minusDM;
    }
    const pdi = sTR === 0 ? 0 : (100 * sPlus) / sTR;
    const mdi = sTR === 0 ? 0 : (100 * sMinus) / sTR;
    plusDI[i] = pdi;
    minusDI[i] = mdi;
    const dx = pdi + mdi === 0 ? 0 : (100 * Math.abs(pdi - mdi)) / (pdi + mdi);
    if (adxPrev == null) {
      dxSum += dx; dxCount += 1;
      if (dxCount === p) { adxPrev = dxSum / p; adx[i] = adxPrev; }
    } else {
      adxPrev = (adxPrev * (p - 1) + dx) / p;
      adx[i] = adxPrev;
    }
  }
  return { adx, plusDI, minusDI };
}

const logReturns = (candles) => candles.map((c, i) => (
  i === 0 || !(c.close > 0) || !(candles[i - 1].close > 0)
    ? null : Math.log(c.close / candles[i - 1].close)
));

export const INDICATORS_STD2 = {
  // ── Moving-average variants (overlay) ────────────────────────────────────
  maCross: {
    label: 'MA Cross', short: 'MA Cross', category: 'Moving Average',
    description: 'Fast / slow moving averages (9 / 26) of selectable type; crosses mark trend shifts',
    pane: false,
    inputs: [
      inp.num('fastLength', 'Fast Length', 9, { min: 1, max: 1000 }),
      inp.num('slowLength', 'Slow Length', 26, { min: 1, max: 1000 }),
      maTypeInput(), inp.source(),
    ],
    compute(candles, inputs) {
      const type = maTypeOf(inputs);
      const src = sourceSeries(candles, iv(inputs, 'source', 'close'));
      const fastLength = len(inputs, 'fastLength', 9);
      const slowLength = len(inputs, 'slowLength', 26);
      return {
        series: [
          line('fast', `${type} ${fastLength}`, ORANGE, maByType(src, fastLength, type)),
          line('slow', `${type} ${slowLength}`, TEAL, maByType(src, slowLength, type)),
        ],
        guides: [], range: null,
      };
    },
  },

  maEmaCross: {
    label: 'MA with EMA Cross', short: 'MA/EMA Cross', category: 'Moving Average',
    description: 'SMA and EMA of the close, both 10 bars by default',
    pane: false,
    inputs: [
      inp.num('maLength', 'Length MA', 10, { min: 1, max: 1000 }),
      inp.num('emaLength', 'Length EMA', 10, { min: 1, max: 1000 }),
    ],
    compute(candles, inputs) {
      const closes = candles.map((c) => c.close);
      const maLength = len(inputs, 'maLength', 10);
      const emaLength = len(inputs, 'emaLength', 10);
      return {
        series: [
          line('ma', `SMA ${maLength}`, BLUE, sma(closes, maLength)),
          line('ema', `EMA ${emaLength}`, ORANGE, ema(closes, emaLength)),
        ],
        guides: [], range: null,
      };
    },
  },

  mcginley: {
    label: 'McGinley Dynamic', short: 'McGinley', category: 'Moving Average',
    description: 'McGinley Dynamic (14): MD += (price - MD) / (0.6 * length * (price/MD)^4), SMA-seeded',
    pane: false,
    inputs: [inp.length(14), inp.source()],
    compute(candles, inputs) {
      const length = len(inputs, 'length', 14);
      const src = sourceSeries(candles, iv(inputs, 'source', 'close'));
      const seed = sma(src, length);
      const data = new Array(candles.length).fill(null);
      let prev = null;
      for (let i = 0; i < src.length; i += 1) {
        if (prev == null) {
          if (seed[i] == null) continue;
          prev = seed[i];
        } else {
          const ratio = prev > 0 && src[i] > 0 ? (src[i] / prev) ** 4 : 1;
          prev += (src[i] - prev) / (0.6 * length * ratio);
        }
        data[i] = prev;
      }
      return { series: [line('mcginley', `McGinley ${length}`, BLUE, data)], guides: [], range: null };
    },
  },

  maAdaptive: {
    label: 'Adaptive Moving Average (KAMA)', short: 'KAMA', category: 'Moving Average',
    description: 'Kaufman Adaptive MA (10, fast 2, slow 30): efficiency-ratio scaled smoothing, SMA-seeded',
    pane: false,
    inputs: [
      inp.length(10, 'Efficiency Length'),
      inp.num('fastLength', 'Fast Length', 2, { min: 1, max: 1000 }),
      inp.num('slowLength', 'Slow Length', 30, { min: 1, max: 1000 }),
      inp.source(),
    ],
    compute(candles, inputs) {
      const length = len(inputs, 'length', 10);
      const fastSC = 2 / (len(inputs, 'fastLength', 2) + 1);
      const slowSC = 2 / (len(inputs, 'slowLength', 30) + 1);
      const src = sourceSeries(candles, iv(inputs, 'source', 'close'));
      const seed = sma(src, length);
      const data = new Array(candles.length).fill(null);
      let prev = null;
      for (let i = 0; i < src.length; i += 1) {
        if (prev == null) {
          if (seed[i] == null) continue;
          prev = seed[i];
          data[i] = prev;
          continue;
        }
        let volatility = 0;
        for (let j = i - length + 1; j <= i; j += 1) volatility += Math.abs(src[j] - src[j - 1]);
        const er = volatility === 0 ? 0 : Math.abs(src[i] - src[i - length]) / volatility;
        const sc = (er * (fastSC - slowSC) + slowSC) ** 2;
        prev += sc * (src[i] - prev);
        data[i] = prev;
      }
      return { series: [line('kama', `KAMA ${length}`, PURPLE, data)], guides: [], range: null };
    },
  },

  maChannel: {
    label: 'MA Channel', short: 'MA Channel', category: 'Moving Average',
    description: 'Moving average (20) with percent channel bands above / below (default 2%)',
    pane: false,
    inputs: [
      inp.length(20), maTypeInput(),
      inp.num('percent', 'Percent', 2, { min: 0, max: 100, step: 0.1 }),
      inp.source(),
    ],
    compute(candles, inputs) {
      const type = maTypeOf(inputs);
      const length = len(inputs, 'length', 20);
      const pct = Math.abs(numIn(inputs, 'percent', 2)) / 100;
      const mid = maByType(sourceSeries(candles, iv(inputs, 'source', 'close')), length, type);
      return {
        series: [
          line('upper', 'Upper', TEAL, map1(mid, (v) => v + Math.abs(v) * pct), { width: 1 }),
          line('basis', `${type} ${length}`, BLUE, mid),
          line('lower', 'Lower', RED, map1(mid, (v) => v - Math.abs(v) * pct), { width: 1 }),
        ],
        guides: [], range: null,
      };
    },
  },

  maDouble: {
    label: 'Moving Average Double', short: 'MA Double', category: 'Moving Average',
    description: 'Two moving averages (9 / 26) of selectable type',
    pane: false,
    inputs: [
      inp.num('length1', 'Length 1', 9, { min: 1, max: 1000 }),
      inp.num('length2', 'Length 2', 26, { min: 1, max: 1000 }),
      maTypeInput(), inp.source(),
    ],
    compute(candles, inputs) {
      const type = maTypeOf(inputs);
      const src = sourceSeries(candles, iv(inputs, 'source', 'close'));
      const length1 = len(inputs, 'length1', 9);
      const length2 = len(inputs, 'length2', 26);
      return {
        series: [
          line('ma1', `${type} ${length1}`, ORANGE, maByType(src, length1, type)),
          line('ma2', `${type} ${length2}`, TEAL, maByType(src, length2, type)),
        ],
        guides: [], range: null,
      };
    },
  },

  maHamming: {
    label: 'Hamming Moving Average', short: 'Hamming MA', category: 'Moving Average',
    description: 'Moving average (20) weighted by a Hamming window 0.54 - 0.46*cos(2*pi*j/(length-1))',
    pane: false,
    inputs: [inp.length(20), inp.source()],
    compute(candles, inputs) {
      const length = len(inputs, 'length', 20);
      const src = sourceSeries(candles, iv(inputs, 'source', 'close'));
      const weights = length === 1
        ? [1]
        : Array.from({ length }, (_, j) => 0.54 - 0.46 * Math.cos((2 * Math.PI * j) / (length - 1)));
      const wSum = weights.reduce((a, b) => a + b, 0);
      const data = new Array(candles.length).fill(null);
      for (let i = length - 1; i < src.length; i += 1) {
        let sum = 0; let ok = true;
        for (let j = 0; j < length; j += 1) {
          const v = src[i - length + 1 + j];
          if (v == null || !Number.isFinite(v)) { ok = false; break; }
          sum += v * weights[j];
        }
        if (ok) data[i] = sum / wSum;
      }
      return { series: [line('hamming', `Hamming ${length}`, CYAN, data)], guides: [], range: null };
    },
  },

  maMultiple: {
    label: 'Multiple Moving Averages', short: 'MA Multiple', category: 'Moving Average',
    description: 'Five moving averages (10 / 20 / 50 / 100 / 200) of selectable type',
    pane: false,
    inputs: [
      inp.num('length1', 'Length 1', 10, { min: 1, max: 1000 }),
      inp.num('length2', 'Length 2', 20, { min: 1, max: 1000 }),
      inp.num('length3', 'Length 3', 50, { min: 1, max: 1000 }),
      inp.num('length4', 'Length 4', 100, { min: 1, max: 1000 }),
      inp.num('length5', 'Length 5', 200, { min: 1, max: 1000 }),
      maTypeInput(), inp.source(),
    ],
    compute(candles, inputs) {
      const type = maTypeOf(inputs);
      const src = sourceSeries(candles, iv(inputs, 'source', 'close'));
      const colors = [ORANGE, TEAL, BLUE, PURPLE, PINK];
      const defaults = [10, 20, 50, 100, 200];
      const series = defaults.map((def, idx) => {
        const length = len(inputs, `length${idx + 1}`, def);
        return line(`ma${idx + 1}`, `${type} ${length}`, colors[idx], maByType(src, length, type), { width: 1 });
      });
      return { series, guides: [], range: null };
    },
  },

  maTriple: {
    label: 'Moving Average Triple', short: 'MA Triple', category: 'Moving Average',
    description: 'Three moving averages (10 / 20 / 50) of selectable type',
    pane: false,
    inputs: [
      inp.num('length1', 'Length 1', 10, { min: 1, max: 1000 }),
      inp.num('length2', 'Length 2', 20, { min: 1, max: 1000 }),
      inp.num('length3', 'Length 3', 50, { min: 1, max: 1000 }),
      maTypeInput(), inp.source(),
    ],
    compute(candles, inputs) {
      const type = maTypeOf(inputs);
      const src = sourceSeries(candles, iv(inputs, 'source', 'close'));
      const colors = [ORANGE, TEAL, PURPLE];
      const defaults = [10, 20, 50];
      const series = defaults.map((def, idx) => {
        const length = len(inputs, `length${idx + 1}`, def);
        return line(`ma${idx + 1}`, `${type} ${length}`, colors[idx], maByType(src, length, type));
      });
      return { series, guides: [], range: null };
    },
  },

  averagePrice: {
    label: 'Average Price', short: 'Avg Price', category: 'Price Action',
    description: 'Average price per bar: (open + high + low + close) / 4',
    pane: false,
    inputs: [],
    compute(candles) {
      return {
        series: [line('averagePrice', 'Average Price', YELLOW, sourceSeries(candles, 'ohlc4'))],
        guides: [], range: null,
      };
    },
  },

  // ── Trend / regression ───────────────────────────────────────────────────
  chandeKrollStop: {
    label: 'Chande Kroll Stop', short: 'CK Stop', category: 'Trend',
    description: 'Chande Kroll Stop (10, 1, 9): smoothed highest-high minus ATR / lowest-low plus ATR stops',
    pane: false,
    inputs: [
      inp.length(10),
      inp.num('mult', 'ATR Multiplier', 1, { min: 0, max: 100, step: 0.1 }),
      inp.num('smoothingLength', 'Smoothing Length', 9, { min: 1, max: 1000 }),
    ],
    compute(candles, inputs) {
      const length = len(inputs, 'length', 10);
      const mult = numIn(inputs, 'mult', 1);
      const smoothing = len(inputs, 'smoothingLength', 9);
      const atrLine = atr(candles, length);
      const hh = highest(candles.map((c) => c.high), length);
      const ll = lowest(candles.map((c) => c.low), length);
      const firstLong = hh.map((v, i) => (v == null || atrLine[i] == null ? null : v - mult * atrLine[i]));
      const firstShort = ll.map((v, i) => (v == null || atrLine[i] == null ? null : v + mult * atrLine[i]));
      return {
        series: [
          line('stopLong', 'Stop Long', TEAL, highest(firstLong, smoothing), { width: 1 }),
          line('stopShort', 'Stop Short', RED, lowest(firstShort, smoothing), { width: 1 }),
        ],
        guides: [], range: null,
      };
    },
  },

  linregSlope: {
    label: 'Linear Regression Slope', short: 'LinReg Slope', category: 'Trend & Momentum',
    description: 'Slope (price units per bar) of the 14-bar linear regression of source',
    pane: true,
    inputs: [inp.length(14), inp.source()],
    compute(candles, inputs) {
      const length = Math.max(2, len(inputs, 'length', 14));
      const { slope } = regressionParts(sourceSeries(candles, iv(inputs, 'source', 'close')), length);
      return { series: [line('slope', 'Slope', BLUE, slope)], guides: [0], range: null };
    },
  },

  rankCorrelation: {
    label: 'Rank Correlation Index', short: 'Rank Corr', category: 'Trend & Momentum',
    description: 'Spearman rank correlation of source vs bar index over 14 bars (+1 monotonic up, -1 down, 0 flat)',
    pane: true,
    inputs: [inp.length(14), inp.source()],
    compute(candles, inputs) {
      const length = Math.max(2, len(inputs, 'length', 14));
      const src = sourceSeries(candles, iv(inputs, 'source', 'close'));
      const data = new Array(candles.length).fill(null);
      const meanRank = (length + 1) / 2;
      for (let i = length - 1; i < src.length; i += 1) {
        const win = src.slice(i - length + 1, i + 1);
        if (win.some((v) => v == null || !Number.isFinite(v))) continue;
        // Average ranks (1-based) for ties.
        const order = win.map((v, j) => [v, j]).sort((a, b) => a[0] - b[0]);
        const ranks = new Array(length);
        for (let j = 0; j < length;) {
          let k = j;
          while (k + 1 < length && order[k + 1][0] === order[j][0]) k += 1;
          const avg = (j + k) / 2 + 1;
          for (let m = j; m <= k; m += 1) ranks[order[m][1]] = avg;
          j = k + 1;
        }
        let num = 0; let denR = 0; let denT = 0;
        for (let j = 0; j < length; j += 1) {
          num += (ranks[j] - meanRank) * (j + 1 - meanRank);
          denR += (ranks[j] - meanRank) ** 2;
          denT += (j + 1 - meanRank) ** 2;
        }
        data[i] = denR === 0 || denT === 0 ? 0 : clamp(num / Math.sqrt(denR * denT), -1, 1);
      }
      return {
        series: [line('rankCorrelation', 'Rank Correlation', PURPLE, data)],
        guides: [0], range: { minValue: -1, maxValue: 1 },
      };
    },
  },

  regressionTrendInd: {
    label: 'Regression Trend', short: 'Regression Trend', category: 'Volatility & Bands',
    description: 'Linear regression channel (100): regression endpoint +/- deviation (2) * residual stdev',
    pane: false,
    inputs: [
      inp.length(100), inp.source(),
      inp.num('deviation', 'Deviation', 2, { min: 0, max: 100, step: 0.1 }),
    ],
    compute(candles, inputs) {
      const length = Math.max(2, len(inputs, 'length', 100));
      const deviation = numIn(inputs, 'deviation', 2);
      const { basis, residSd } = regressionParts(sourceSeries(candles, iv(inputs, 'source', 'close')), length);
      return {
        series: [
          line('upper', 'Upper', TEAL, map2(basis, residSd, (b, sd) => b + deviation * sd), { width: 1 }),
          line('basis', 'Regression Trend', BLUE, basis),
          line('lower', 'Lower', RED, map2(basis, residSd, (b, sd) => b - deviation * sd), { width: 1 }),
        ],
        guides: [], range: null,
      };
    },
  },

  trendStrength: {
    label: 'Trend Strength', short: 'Trend Strength', category: 'Trend & Momentum',
    description: 'Wilder ADX (14) trend strength 0-100 with +DI / -DI (ADX is the bounded trend-strength measure)',
    pane: true,
    inputs: [inp.length(14)],
    compute(candles, inputs) {
      const { adx, plusDI, minusDI } = adxParts(candles, len(inputs, 'length', 14));
      return {
        series: [
          line('trendStrength', 'Trend Strength (ADX)', YELLOW, adx),
          line('plusDI', '+DI', TEAL, plusDI, { width: 1 }),
          line('minusDI', '-DI', RED, minusDI, { width: 1 }),
        ],
        guides: [20, 25], range: { minValue: 0, maxValue: 100 },
      };
    },
  },

  volatilityIndex: {
    label: 'Volatility Index (Williams VIX Fix)', short: 'VIX Fix', category: 'Volatility',
    description: 'Williams VIX Fix (22): 100 * (highest close - low) / highest close',
    pane: true,
    inputs: [inp.length(22)],
    compute(candles, inputs) {
      const length = len(inputs, 'length', 22);
      const hh = highest(candles.map((c) => c.close), length);
      const data = candles.map((c, i) => {
        if (hh[i] == null) return null;
        if (hh[i] === 0) return 0;
        if (hh[i] < 0) return null;
        return (100 * (hh[i] - c.low)) / hh[i];
      });
      return { series: [line('vixFix', 'VIX Fix', PURPLE, data)], guides: [], range: null };
    },
  },

  // ── Oscillators ──────────────────────────────────────────────────────────
  bullBearPower: {
    label: 'Bull Bear Power', short: 'BBP', category: 'Oscillators',
    description: 'Elder Bull/Bear Power: high - EMA(13) of close and low - EMA(13) of close',
    pane: true,
    inputs: [inp.length(13)],
    compute(candles, inputs) {
      const basis = ema(candles.map((c) => c.close), len(inputs, 'length', 13));
      const bull = candles.map((c, i) => (basis[i] == null ? null : c.high - basis[i]));
      const bear = candles.map((c, i) => (basis[i] == null ? null : c.low - basis[i]));
      return {
        series: [
          hist('bullPower', 'Bull Power', TEAL, bull, { colors: signColors(bull) }),
          hist('bearPower', 'Bear Power', RED, bear, { colors: signColors(bear) }),
        ],
        guides: [0], range: null,
      };
    },
  },

  ppo: {
    label: 'Percentage Price Oscillator', short: 'PPO', category: 'Oscillators',
    description: 'PPO (12, 26, 9): 100 * (EMA fast - EMA slow) / EMA slow, EMA signal and histogram, in percent',
    pane: true,
    inputs: [
      inp.num('fastLength', 'Fast Length', 12, { min: 1, max: 1000 }),
      inp.num('slowLength', 'Slow Length', 26, { min: 1, max: 1000 }),
      inp.num('signalLength', 'Signal Length', 9, { min: 1, max: 1000 }),
      inp.source(),
    ],
    compute(candles, inputs) {
      const src = sourceSeries(candles, iv(inputs, 'source', 'close'));
      const fast = ema(src, len(inputs, 'fastLength', 12));
      const slow = ema(src, len(inputs, 'slowLength', 26));
      const data = fast.map((f, i) => {
        if (f == null || slow[i] == null) return null;
        if (slow[i] === 0) return f === 0 ? 0 : null;
        return (100 * (f - slow[i])) / slow[i];
      });
      const signal = ema(data, len(inputs, 'signalLength', 9));
      const histogram = map2(data, signal, (a, b) => a - b);
      return {
        series: [
          line('ppo', 'PPO', BLUE, data),
          line('signal', 'Signal', ORANGE, signal, { width: 1 }),
          hist('histogram', 'Histogram', GRAY, histogram, { colors: signColors(histogram) }),
        ],
        guides: [0], range: null,
      };
    },
  },

  chandeForecast: {
    label: 'Chande Forecast Oscillator', short: 'CFO', category: 'Oscillators',
    description: '100 * (close - 14-bar linear regression endpoint) / close, in percent',
    pane: true,
    inputs: [inp.length(14)],
    compute(candles, inputs) {
      const length = Math.max(2, len(inputs, 'length', 14));
      const { basis } = regressionParts(candles.map((c) => c.close), length);
      const data = candles.map((c, i) => (
        basis[i] == null || c.close === 0 ? (basis[i] == null ? null : 0) : (100 * (c.close - basis[i])) / c.close
      ));
      return { series: [line('cfo', 'CFO', CYAN, data)], guides: [0], range: null };
    },
  },

  detrendedSyntheticPrice: {
    label: 'Detrended Synthetic Price', short: 'DSP', category: 'Cycle',
    description: 'Ehlers DSP: quarter-cycle EMA minus half-cycle EMA of the dominant cycle length (20)',
    pane: true,
    inputs: [inp.length(20, 'Dominant Cycle Length'), inp.source('hlc3')],
    compute(candles, inputs) {
      const length = len(inputs, 'length', 20);
      const fastLength = Math.max(2, Math.round(length / 4));
      const slowLength = Math.max(3, Math.round(length / 2));
      const src = sourceSeries(candles, iv(inputs, 'source', 'hlc3'));
      const data = map2(ema(src, fastLength), ema(src, slowLength), (a, b) => a - b);
      return { series: [line('dsp', 'DSP', PURPLE, data)], guides: [0], range: null };
    },
  },

  prettyGoodOsc: {
    label: 'Pretty Good Oscillator', short: 'PGO', category: 'Oscillators',
    description: 'Pretty Good Oscillator (14): (close - SMA) / EMA of true range, in range units (0 on flat bars)',
    pane: true,
    inputs: [inp.length(14)],
    compute(candles, inputs) {
      const length = len(inputs, 'length', 14);
      const closes = candles.map((c) => c.close);
      const basis = sma(closes, length);
      const rangeEma = ema(trueRange(candles), length);
      const data = closes.map((v, i) => {
        if (basis[i] == null || rangeEma[i] == null) return null;
        return rangeEma[i] === 0 ? 0 : (v - basis[i]) / rangeEma[i];
      });
      return { series: [line('pgo', 'PGO', TEAL, data)], guides: [-3, 0, 3], range: null };
    },
  },

  accumulativeSwing: {
    label: 'Accumulative Swing Index', short: 'ASI', category: 'Trend & Momentum',
    description: "Wilder Accumulative Swing Index: running total of the Swing Index (limit move 10 scales only)",
    pane: true,
    inputs: [inp.num('limitMove', 'Limit Move Value', 10, { min: 0.1, max: 100000, step: 0.1 })],
    compute(candles, inputs) {
      const si = swingIndexSeries(candles, numIn(inputs, 'limitMove', 10));
      let total = 0;
      const data = si.map((v, i) => {
        if (i === 0) return 0;
        total += v || 0;
        return total;
      });
      return { series: [line('asi', 'ASI', BLUE, data)], guides: [], range: null };
    },
  },

  swingIndex: {
    label: 'Swing Index', short: 'SI', category: 'Trend & Momentum',
    description: "Wilder Swing Index per bar (limit move 10 scales only; 0 on flat bars)",
    pane: true,
    inputs: [inp.num('limitMove', 'Limit Move Value', 10, { min: 0.1, max: 100000, step: 0.1 })],
    compute(candles, inputs) {
      const data = swingIndexSeries(candles, numIn(inputs, 'limitMove', 10));
      return {
        series: [hist('swingIndex', 'Swing Index', BLUE, data, { colors: signColors(data) })],
        guides: [0], range: null,
      };
    },
  },

  // ── Volume ───────────────────────────────────────────────────────────────
  advanceDecline: {
    label: 'Advance / Decline', short: 'A/D', category: 'Volume',
    description: 'Approximation (no breadth data): (up-bar volume - down-bar volume) / total volume over 14 bars, -1..1',
    pane: true,
    inputs: [inp.length(14)],
    compute(candles, inputs) {
      const length = len(inputs, 'length', 14);
      const upVol = candles.map((c, i) => (i > 0 && c.close > candles[i - 1].close ? volOf(c) : 0));
      const downVol = candles.map((c, i) => (i > 0 && c.close < candles[i - 1].close ? volOf(c) : 0));
      const upSum = sumSeries(upVol, length);
      const downSum = sumSeries(downVol, length);
      const data = upSum.map((u, i) => {
        if (u == null || downSum[i] == null) return null;
        return u + downSum[i] === 0 ? 0 : (u - downSum[i]) / (u + downSum[i]);
      });
      return {
        series: [line('advanceDecline', 'Advance/Decline', TEAL, data)],
        guides: [0], range: { minValue: -1, maxValue: 1 },
      };
    },
  },

  chaikinVolatility: {
    label: 'Chaikin Volatility', short: 'Chaikin Vol', category: 'Volatility',
    description: 'Chaikin Volatility (10, 10): percent change of EMA(high - low) over the ROC length',
    pane: true,
    inputs: [
      inp.num('emaLength', 'EMA Length', 10, { min: 1, max: 1000 }),
      inp.num('rocLength', 'ROC Length', 10, { min: 1, max: 1000 }),
    ],
    compute(candles, inputs) {
      const rocLength = len(inputs, 'rocLength', 10);
      const rangeEma = ema(candles.map((c) => c.high - c.low), len(inputs, 'emaLength', 10));
      const data = rangeEma.map((v, i) => {
        if (v == null || i < rocLength || rangeEma[i - rocLength] == null) return null;
        return rangeEma[i - rocLength] === 0 ? 0 : (100 * (v - rangeEma[i - rocLength])) / rangeEma[i - rocLength];
      });
      return { series: [line('chaikinVolatility', 'Chaikin Volatility', PURPLE, data)], guides: [0], range: null };
    },
  },

  netVolume: {
    label: 'Net Volume', short: 'Net Vol', category: 'Volume',
    description: 'Signed volume histogram: +volume on up closes, -volume on down closes, 0 unchanged',
    pane: true,
    inputs: [],
    compute(candles) {
      const data = candles.map((c, i) => {
        if (i === 0) return null;
        if (c.close > candles[i - 1].close) return volOf(c);
        if (c.close < candles[i - 1].close) return -volOf(c);
        return 0;
      });
      return {
        series: [hist('netVolume', 'Net Volume', TEAL, data, { colors: signColors(data) })],
        guides: [0], range: null,
      };
    },
  },

  pvo: {
    label: 'Percentage Volume Oscillator', short: 'PVO', category: 'Volume',
    description: 'PVO (12, 26, 9): 100 * (EMA fast volume - EMA slow volume) / EMA slow volume, with signal/histogram',
    pane: true,
    inputs: [
      inp.num('fastLength', 'Fast Length', 12, { min: 1, max: 1000 }),
      inp.num('slowLength', 'Slow Length', 26, { min: 1, max: 1000 }),
      inp.num('signalLength', 'Signal Length', 9, { min: 1, max: 1000 }),
    ],
    compute(candles, inputs) {
      const volumes = candles.map(volOf);
      const fast = ema(volumes, len(inputs, 'fastLength', 12));
      const slow = ema(volumes, len(inputs, 'slowLength', 26));
      const data = fast.map((f, i) => {
        if (f == null || slow[i] == null) return null;
        if (slow[i] === 0) return f === 0 ? 0 : null;
        return (100 * (f - slow[i])) / slow[i];
      });
      const signal = ema(data, len(inputs, 'signalLength', 9));
      const histogram = map2(data, signal, (a, b) => a - b);
      return {
        series: [
          line('pvo', 'PVO', BLUE, data),
          line('signal', 'Signal', ORANGE, signal, { width: 1 }),
          hist('histogram', 'Histogram', GRAY, histogram, { colors: signColors(histogram) }),
        ],
        guides: [0], range: null,
      };
    },
  },

  tradeVolumeIndex: {
    label: 'Trade Volume Index', short: 'TVI', category: 'Volume',
    description: 'Cumulative volume signed by accumulation/distribution; direction flips only when the close moves more than the minimum tick (price units)',
    pane: true,
    inputs: [inp.num('minTick', 'Minimum Tick Value', 0.5, { min: 0, step: 0.01 })],
    compute(candles, inputs) {
      const minTick = Math.abs(numIn(inputs, 'minTick', 0.5));
      let direction = 0;
      let total = 0;
      const data = candles.map((c, i) => {
        if (i === 0) return 0;
        const change = c.close - candles[i - 1].close;
        if (change > minTick) direction = 1;
        else if (change < -minTick) direction = -1;
        total += direction * volOf(c);
        return total;
      });
      return { series: [line('tvi', 'TVI', TEAL, data)], guides: [], range: null };
    },
  },

  twiggsMF: {
    label: 'Twiggs Money Flow', short: 'TMF', category: 'Volume',
    description: 'Twiggs Money Flow (21): Wilder-smoothed true-range money-flow volume / smoothed volume, -1..1',
    pane: true,
    inputs: [inp.length(21)],
    compute(candles, inputs) {
      const length = len(inputs, 'length', 21);
      const flow = candles.map((c, i) => {
        if (i === 0) return null;
        const trueHigh = Math.max(c.high, candles[i - 1].close);
        const trueLow = Math.min(c.low, candles[i - 1].close);
        if (!(trueHigh > trueLow)) return 0;
        return (volOf(c) * ((c.close - trueLow) - (trueHigh - c.close))) / (trueHigh - trueLow);
      });
      const volumes = candles.map((c, i) => (i === 0 ? null : volOf(c)));
      const smoothedFlow = rma(flow, length);
      const smoothedVolume = rma(volumes, length);
      const data = smoothedFlow.map((f, i) => {
        if (f == null || smoothedVolume[i] == null) return null;
        return smoothedVolume[i] === 0 ? 0 : clamp(f / smoothedVolume[i], -1, 1);
      });
      return {
        series: [line('twiggsMF', 'Twiggs MF', CYAN, data)],
        guides: [0], range: { minValue: -1, maxValue: 1 },
      };
    },
  },

  volumeDelta: {
    label: 'Volume Delta', short: 'Vol Delta', category: 'Volume & Order Flow',
    description: 'Approximate intrabar delta (no tick data): volume * ((close-low) - (high-close)) / (high-low)',
    pane: true,
    inputs: [],
    compute(candles) {
      const data = candles.map((c) => {
        if (!(c.high > c.low)) return 0;
        return (volOf(c) * ((c.close - c.low) - (c.high - c.close))) / (c.high - c.low);
      });
      return {
        series: [hist('volumeDelta', 'Volume Delta', TEAL, data, { colors: signColors(data) })],
        guides: [0], range: null,
      };
    },
  },

  // ── Volatility ───────────────────────────────────────────────────────────
  massIndex: {
    label: 'Mass Index', short: 'Mass Index', category: 'Volatility',
    description: 'Mass Index (9, 25): sum of EMA(high-low) / EMA(EMA(high-low)); ratio is 1 on flat bars',
    pane: true,
    inputs: [
      inp.num('emaLength', 'EMA Length', 9, { min: 1, max: 1000 }),
      inp.num('sumLength', 'Sum Length', 25, { min: 1, max: 1000 }),
    ],
    compute(candles, inputs) {
      const emaLength = len(inputs, 'emaLength', 9);
      const single = ema(candles.map((c) => c.high - c.low), emaLength);
      const double = ema(single, emaLength);
      const ratio = single.map((v, i) => {
        if (v == null || double[i] == null) return null;
        return double[i] === 0 ? 1 : v / double[i];
      });
      const data = sumSeries(ratio, len(inputs, 'sumLength', 25));
      return { series: [line('massIndex', 'Mass Index', ORANGE, data)], guides: [26.5, 27], range: null };
    },
  },

  rviVolatility: {
    label: 'Relative Volatility Index', short: 'RVI Vol', category: 'Volatility',
    description: 'Dorsey Relative Volatility Index (14): Wilder-smoothed 10-bar stdev on up vs down closes, 0-100 (50 flat)',
    pane: true,
    inputs: [
      inp.length(14, 'Smoothing Length'),
      inp.num('stdevLength', 'Stdev Length', 10, { min: 1, max: 1000 }),
    ],
    compute(candles, inputs) {
      const closes = candles.map((c) => c.close);
      const sd = stdev(closes, len(inputs, 'stdevLength', 10));
      const up = sd.map((v, i) => (v == null || i === 0 ? null : closes[i] > closes[i - 1] ? v : 0));
      const down = sd.map((v, i) => (v == null || i === 0 ? null : closes[i] < closes[i - 1] ? v : 0));
      const length = len(inputs, 'length', 14);
      const smoothedUp = rma(up, length);
      const smoothedDown = rma(down, length);
      const data = smoothedUp.map((u, i) => {
        if (u == null || smoothedDown[i] == null) return null;
        return u + smoothedDown[i] === 0 ? 50 : (100 * u) / (u + smoothedDown[i]);
      });
      return {
        series: [line('rviVolatility', 'RVI (Volatility)', PINK, data)],
        guides: [30, 50, 70], range: { minValue: 0, maxValue: 100 },
      };
    },
  },

  stdError: {
    label: 'Standard Error', short: 'Std Error', category: 'Volatility',
    description: 'Standard error of the 21-bar linear regression: sqrt(sum of squared residuals / (length - 2))',
    pane: true,
    inputs: [inp.length(21), inp.source()],
    compute(candles, inputs) {
      const length = Math.max(3, len(inputs, 'length', 21));
      const { se } = regressionParts(sourceSeries(candles, iv(inputs, 'source', 'close')), length);
      return { series: [line('stdError', 'Standard Error', PURPLE, se)], guides: [], range: null };
    },
  },

  stdErrorBands: {
    label: 'Standard Error Bands', short: 'SE Bands', category: 'Volatility & Bands',
    description: 'Regression endpoint (21) +/- 2 standard errors, lines SMA-smoothed over 3 bars',
    pane: false,
    inputs: [
      inp.length(21),
      inp.num('mult', 'Standard Errors', 2, { min: 0, max: 50, step: 0.1 }),
      inp.num('smoothingLength', 'Smoothing Length', 3, { min: 1, max: 1000 }),
      inp.source(),
    ],
    compute(candles, inputs) {
      const length = Math.max(3, len(inputs, 'length', 21));
      const mult = numIn(inputs, 'mult', 2);
      const smoothing = len(inputs, 'smoothingLength', 3);
      const { basis, se } = regressionParts(sourceSeries(candles, iv(inputs, 'source', 'close')), length);
      const upper = map2(basis, se, (b, e) => b + mult * e);
      const lower = map2(basis, se, (b, e) => b - mult * e);
      return {
        series: [
          line('upper', 'Upper', TEAL, sma(upper, smoothing), { width: 1 }),
          line('basis', 'Basis', BLUE, sma(basis, smoothing)),
          line('lower', 'Lower', RED, sma(lower, smoothing), { width: 1 }),
        ],
        guides: [], range: null,
      };
    },
  },

  volCloseClose: {
    label: 'Volatility (Close-to-Close)', short: 'Vol C-C', category: 'Volatility',
    description: 'Close-to-close volatility: stdev of log returns (20), annualised in percent',
    pane: true,
    inputs: [
      inp.length(20),
      inp.num('periodsPerYear', 'Periods Per Year', 252, { min: 1, max: 100000 }),
    ],
    compute(candles, inputs) {
      const periods = Math.max(1, numIn(inputs, 'periodsPerYear', 252));
      const data = map1(stdev(logReturns(candles), len(inputs, 'length', 20)),
        (v) => v * Math.sqrt(periods) * 100);
      return { series: [line('volCloseClose', 'Volatility (Close-Close)', PURPLE, data)], guides: [], range: null };
    },
  },

  volOHLC: {
    label: 'Volatility (OHLC)', short: 'Vol OHLC', category: 'Volatility',
    description: 'Garman-Klass OHLC volatility (20): mean of 0.5*ln(H/L)^2 - (2ln2-1)*ln(C/O)^2, annualised in percent',
    pane: true,
    inputs: [
      inp.length(20),
      inp.num('periodsPerYear', 'Periods Per Year', 252, { min: 1, max: 100000 }),
    ],
    compute(candles, inputs) {
      const periods = Math.max(1, numIn(inputs, 'periodsPerYear', 252));
      const variance = candles.map((c) => {
        if (!(c.open > 0) || !(c.high > 0) || !(c.low > 0) || !(c.close > 0)) return null;
        return 0.5 * Math.log(c.high / c.low) ** 2 - (2 * Math.log(2) - 1) * Math.log(c.close / c.open) ** 2;
      });
      const meanVariance = map1(sumSeries(variance, len(inputs, 'length', 20)),
        (v) => v / len(inputs, 'length', 20));
      const data = map1(meanVariance, (v) => Math.sqrt(Math.max(0, v)) * Math.sqrt(periods) * 100);
      return { series: [line('volOHLC', 'Volatility (OHLC)', CYAN, data)], guides: [], range: null };
    },
  },

  volZeroTrend: {
    label: 'Volatility (Zero Trend)', short: 'Vol Zero Trend', category: 'Volatility',
    description: 'Zero-trend close-to-close volatility (20): RMS log return (zero drift assumed), annualised in percent',
    pane: true,
    inputs: [
      inp.length(20),
      inp.num('periodsPerYear', 'Periods Per Year', 252, { min: 1, max: 100000 }),
    ],
    compute(candles, inputs) {
      const length = len(inputs, 'length', 20);
      const periods = Math.max(1, numIn(inputs, 'periodsPerYear', 252));
      const squared = logReturns(candles).map((v) => (v == null ? null : v * v));
      const data = map1(sumSeries(squared, length),
        (v) => Math.sqrt(v / length) * Math.sqrt(periods) * 100);
      return { series: [line('volZeroTrend', 'Volatility (Zero Trend)', ORANGE, data)], guides: [], range: null };
    },
  },

  // ── Levels / sessions / channels (overlay) ───────────────────────────────
  highLow52w: {
    label: '52-Week High / Low', short: '52W H/L', category: 'Support & Resistance',
    description: 'Highest high and lowest low over the last 252 bars (length is in bars, set per timeframe)',
    pane: false,
    inputs: [inp.length(252)],
    compute(candles, inputs) {
      const length = len(inputs, 'length', 252);
      return {
        series: [
          line('high52w', '52-Week High', TEAL, highest(candles.map((c) => c.high), length), { width: 1, style: 'dashed' }),
          line('low52w', '52-Week Low', RED, lowest(candles.map((c) => c.low), length), { width: 1, style: 'dashed' }),
        ],
        guides: [], range: null,
      };
    },
  },

  sessionsInd: {
    label: 'Sessions', short: 'Sessions', category: 'Support & Resistance',
    description: 'UTC day open/high/low plus Asia (00-08 UTC), London (08-17) and New York (13-22) session high/low lines, carried forward outside each session (no DST)',
    pane: false,
    inputs: [
      inp.bool('showDay', 'Show Day', true),
      inp.bool('showAsia', 'Show Asia', true),
      inp.bool('showLondon', 'Show London', true),
      inp.bool('showNewYork', 'Show New York', true),
    ],
    compute(candles, inputs) {
      const n = candles.length;
      const dayOpen = new Array(n).fill(null);
      const dayHigh = new Array(n).fill(null);
      const dayLow = new Array(n).fill(null);
      const sessions = [
        { key: 'asia', label: 'Asia', color: YELLOW, start: 0, end: 8, show: boolIn(inputs, 'showAsia', true) },
        { key: 'london', label: 'London', color: CYAN, start: 8, end: 17, show: boolIn(inputs, 'showLondon', true) },
        { key: 'newYork', label: 'New York', color: PINK, start: 13, end: 22, show: boolIn(inputs, 'showNewYork', true) },
      ].map((s) => ({ ...s, instance: null, high: null, low: null, highData: new Array(n).fill(null), lowData: new Array(n).fill(null) }));
      let currentDay = null;
      let open = null; let high = null; let low = null;
      for (let i = 0; i < n; i += 1) {
        const c = candles[i];
        let t = N(c.time);
        if (t > 1e11) t /= 1000; // tolerate ms timestamps
        const day = Math.floor(t / 86400);
        const hour = Math.floor((t - day * 86400) / 3600);
        if (day !== currentDay) {
          currentDay = day;
          open = c.open; high = c.high; low = c.low;
        } else {
          high = Math.max(high, c.high);
          low = Math.min(low, c.low);
        }
        dayOpen[i] = open;
        dayHigh[i] = high;
        dayLow[i] = low;
        for (const s of sessions) {
          if (hour >= s.start && hour < s.end) {
            const instance = `${day}-${s.key}`;
            if (s.instance !== instance) {
              s.instance = instance;
              s.high = c.high;
              s.low = c.low;
            } else {
              s.high = Math.max(s.high, c.high);
              s.low = Math.min(s.low, c.low);
            }
          }
          s.highData[i] = s.high;
          s.lowData[i] = s.low;
        }
      }
      const series = [];
      if (boolIn(inputs, 'showDay', true)) {
        series.push(
          line('dayOpen', 'Day Open', GRAY, dayOpen, { width: 1, style: 'dotted' }),
          line('dayHigh', 'Day High', TEAL, dayHigh, { width: 1 }),
          line('dayLow', 'Day Low', RED, dayLow, { width: 1 }),
        );
      }
      for (const s of sessions) {
        if (!s.show) continue;
        series.push(
          line(`${s.key}High`, `${s.label} High`, s.color, s.highData, { width: 1, style: 'dashed' }),
          line(`${s.key}Low`, `${s.label} Low`, s.color, s.lowData, { width: 1, style: 'dashed' }),
        );
      }
      // Renderer needs at least one series even if every toggle is off.
      if (!series.length) series.push(line('dayOpen', 'Day Open', GRAY, dayOpen, { width: 1, style: 'dotted' }));
      return { series, guides: [], range: null };
    },
  },

  priceChannel: {
    label: 'Price Channel', short: 'Price Channel', category: 'Support & Resistance',
    description: 'Price channel (Donchian): highest high / lowest low over 20 bars with midpoint',
    pane: false,
    inputs: [inp.length(20), inp.offset(0)],
    compute(candles, inputs) {
      const length = len(inputs, 'length', 20);
      const offset = Math.round(numIn(inputs, 'offset', 0));
      const shift = (values) => (offset === 0 ? values : values.map((_, i) => {
        const j = i - offset;
        return j >= 0 && j < values.length ? values[j] : null;
      }));
      const upper = highest(candles.map((c) => c.high), length);
      const lower = lowest(candles.map((c) => c.low), length);
      const basis = map2(upper, lower, (a, b) => (a + b) / 2);
      return {
        series: [
          line('upper', 'Upper', CYAN, shift(upper), { width: 1, style: 'dashed' }),
          line('basis', 'Basis', GRAY, shift(basis), { width: 1 }),
          line('lower', 'Lower', CYAN, shift(lower), { width: 1, style: 'dashed' }),
        ],
        guides: [], range: null,
      };
    },
  },
};
