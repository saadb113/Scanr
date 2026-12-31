// Chart indicator family B: oscillators / momentum (TradingView/Altrady
// defaults). Every def is pane:true; compute(candles, inputs) returns
// { series: [S(...)], guides: [{value, color}], range: [min, max] | null }.
// Series are aligned to candles, warmup/undefined values are null, never
// NaN. Histogram series carry kind:'hist' and may carry a per-point
// `colors` array aligned to data (null where data is null).
//
// Notes on approximations vs TradingView:
// - chopZone: TV's Chop Zone colours bars by the angle of an EMA(34).
//   Here slope = (EMA - EMA[1]) / ATR(length), angle = atan(slope) in
//   degrees, plotted value = clamp(angle / 10, -1, 1) so +/-10 degrees
//   saturates and +/-0.5 marks the +/-5 degree chop threshold.
// - correlation: TV correlates two symbols; on a single-symbol chart we
//   correlate the source with the bar index over `length`, i.e. trend
//   linearity (+1 perfect uptrend, -1 perfect downtrend, 0 flat/choppy).
// - rsiDiv: divergence markers are plotted on the pivot bar but only
//   confirmed `pivotLength` bars later (repaints by that lag).
// - schaff: the two stochastic smoothings seed at their first valid
//   value instead of Pine's nz() 0 seed, avoiding a warmup artefact.

import {
  N, clamp, sma, ema, wma, rma, stdev, highest, lowest, sourceSeries,
  change, sumSeries, atr, rsi, correlation, map1, map2, inp, S,
} from './indicatorCore.js';

const BLUE = '#2962FF';
const ORANGE = '#FF6D00';
const PURPLE = '#9C27B0';
const TEAL = '#089981';
const RED = '#F23645';
const GRAY = '#787B86';
const YELLOW = '#F7B924';

const iv = (inputs, key, def) => (inputs && inputs[key] != null ? inputs[key] : def);
const len = (inputs, key, def) => Math.max(1, Math.round(N(iv(inputs, key, def), def)));
const guide = (value, color = GRAY) => ({ value, color });

// Percent ROC of a series; null where the base is 0/missing.
const rocPct = (values, period) => values.map((v, i) => {
  if (v == null || i < period || values[i - period] == null || values[i - period] === 0) return null;
  return (100 * (v - values[i - period])) / values[i - period];
});

// Money-flow multiplier / volume for CMF + Chaikin (0 on a zero-range bar).
const moneyFlowVolume = (candles) => candles.map((c) => {
  const range = c.high - c.low;
  if (!(range > 0)) return 0;
  const mfm = ((c.close - c.low) - (c.high - c.close)) / range;
  return mfm * N(c.volume);
});

const bbParts = (candles, inputs) => {
  const length = len(inputs, 'length', 20);
  const mult = N(iv(inputs, 'mult', 2), 2);
  const src = sourceSeries(candles, iv(inputs, 'source', 'close'));
  const mid = sma(src, length);
  const sd = stdev(src, length);
  return { src, mid, sd, mult };
};

export const INDICATORS_OSC = {
  ao: {
    label: 'Awesome Oscillator', short: 'AO', category: 'Oscillators',
    description: 'SMA(hl2, fast) - SMA(hl2, slow) histogram (5, 34)',
    pane: true,
    inputs: [inp.num('fastLength', 'Fast Length', 5, { min: 1, max: 1000 }), inp.num('slowLength', 'Slow Length', 34, { min: 1, max: 1000 })],
    compute(candles, inputs) {
      const hl2 = sourceSeries(candles, 'hl2');
      const data = map2(sma(hl2, len(inputs, 'fastLength', 5)), sma(hl2, len(inputs, 'slowLength', 34)), (a, b) => a - b);
      const colors = data.map((v, i) => {
        if (v == null) return null;
        const prev = i > 0 ? data[i - 1] : null;
        return prev == null ? (v >= 0 ? TEAL : RED) : (v >= prev ? TEAL : RED);
      });
      return { series: [S('ao', 'AO', TEAL, data, { kind: 'hist', colors })], guides: [guide(0)], range: null };
    },
  },

  bop: {
    label: 'Balance of Power', short: 'BOP', category: 'Oscillators',
    description: '(close - open) / (high - low), SMA-smoothed over 14 bars',
    pane: true,
    inputs: [inp.length(14, 'Smoothing Length')],
    compute(candles, inputs) {
      const raw = candles.map((c) => (c.high > c.low ? (c.close - c.open) / (c.high - c.low) : 0));
      const data = sma(raw, len(inputs, 'length', 14));
      return { series: [S('bop', 'BOP', BLUE, data)], guides: [guide(0)], range: [-1, 1] };
    },
  },

  bbPercentB: {
    label: 'Bollinger Bands %B', short: '%B', category: 'Volatility & Bands',
    description: 'Position of source within Bollinger Bands (20, 2); 0.5 on flat bars',
    pane: true,
    inputs: [inp.length(20), inp.num('mult', 'StdDev', 2, { min: 0.1, max: 50, step: 0.1 }), inp.source()],
    compute(candles, inputs) {
      const { src, mid, sd, mult } = bbParts(candles, inputs);
      const data = src.map((v, i) => {
        if (mid[i] == null || sd[i] == null) return null;
        if (sd[i] === 0 || mult === 0) return 0.5;
        return (v - (mid[i] - mult * sd[i])) / (2 * mult * sd[i]);
      });
      return { series: [S('percentB', '%B', BLUE, data)], guides: [guide(0), guide(0.5), guide(1)], range: null };
    },
  },

  bbWidth: {
    label: 'Bollinger BandWidth', short: 'BBW', category: 'Volatility & Bands',
    description: '(upper - lower) / middle * 100 for Bollinger Bands (20, 2)',
    pane: true,
    inputs: [inp.length(20), inp.num('mult', 'StdDev', 2, { min: 0.1, max: 50, step: 0.1 }), inp.source()],
    compute(candles, inputs) {
      const { mid, sd, mult } = bbParts(candles, inputs);
      const data = mid.map((m, i) => (m == null || sd[i] == null || m === 0 ? null : (100 * 2 * mult * sd[i]) / m));
      return { series: [S('bbw', 'BBW', PURPLE, data)], guides: [], range: null };
    },
  },

  cmf: {
    label: 'Chaikin Money Flow', short: 'CMF', category: 'Volume & Order Flow',
    description: 'Sum of money-flow volume / sum of volume over 20 bars',
    pane: true,
    inputs: [inp.length(20)],
    compute(candles, inputs) {
      const length = len(inputs, 'length', 20);
      const mfvSum = sumSeries(moneyFlowVolume(candles), length);
      const volSum = sumSeries(candles.map((c) => N(c.volume)), length);
      const data = mfvSum.map((v, i) => (v == null || volSum[i] == null ? null : (volSum[i] === 0 ? 0 : v / volSum[i])));
      return { series: [S('cmf', 'CMF', TEAL, data)], guides: [guide(0)], range: [-1, 1] };
    },
  },

  chaikinOsc: {
    label: 'Chaikin Oscillator', short: 'Chaikin Osc', category: 'Volume & Order Flow',
    description: 'EMA(3) - EMA(10) of the Accumulation/Distribution line',
    pane: true,
    inputs: [inp.num('fastLength', 'Fast Length', 3, { min: 1, max: 1000 }), inp.num('slowLength', 'Slow Length', 10, { min: 1, max: 1000 })],
    compute(candles, inputs) {
      let adl = 0;
      const line = moneyFlowVolume(candles).map((v) => { adl += v; return adl; });
      const data = map2(ema(line, len(inputs, 'fastLength', 3)), ema(line, len(inputs, 'slowLength', 10)), (a, b) => a - b);
      return { series: [S('chaikinOsc', 'Chaikin Osc', BLUE, data)], guides: [guide(0)], range: null };
    },
  },

  chande: {
    label: 'Chande Momentum Oscillator', short: 'CMO', category: 'Oscillators',
    description: '100 * (sum gains - sum losses) / (sum gains + sum losses), 9 bars',
    pane: true,
    inputs: [inp.length(9), inp.source()],
    compute(candles, inputs) {
      const length = len(inputs, 'length', 9);
      const diffs = change(sourceSeries(candles, iv(inputs, 'source', 'close')));
      const up = sumSeries(diffs.map((d) => (d == null ? null : Math.max(d, 0))), length);
      const down = sumSeries(diffs.map((d) => (d == null ? null : Math.max(-d, 0))), length);
      const data = up.map((u, i) => (u == null || down[i] == null ? null : (u + down[i] === 0 ? 0 : (100 * (u - down[i])) / (u + down[i]))));
      return { series: [S('cmo', 'CMO', BLUE, data)], guides: [guide(-50), guide(0), guide(50)], range: [-100, 100] };
    },
  },

  chopZone: {
    label: 'Chop Zone', short: 'Chop Zone', category: 'Trend & Momentum',
    description: 'EMA(34) angle zones: atan((EMA-EMA[1])/ATR) scaled to -1..1 (+/-0.5 = +/-5 degrees)',
    pane: true,
    inputs: [inp.length(34, 'EMA Length'), inp.source()],
    compute(candles, inputs) {
      const length = len(inputs, 'length', 34);
      const line = ema(sourceSeries(candles, iv(inputs, 'source', 'close')), length);
      const atrLine = atr(candles, length);
      const data = line.map((v, i) => {
        if (v == null || i === 0 || line[i - 1] == null || atrLine[i] == null) return null;
        if (atrLine[i] === 0) return 0;
        const angleDeg = (Math.atan((v - line[i - 1]) / atrLine[i]) * 180) / Math.PI;
        return clamp(angleDeg / 10, -1, 1);
      });
      const colors = data.map((v) => {
        if (v == null) return null;
        if (v >= 0.5) return TEAL;
        if (v > 0.2) return '#66BB6A';
        if (v >= -0.2) return YELLOW;
        if (v > -0.5) return ORANGE;
        return RED;
      });
      return {
        series: [S('chopZone', 'Chop Zone', YELLOW, data, { kind: 'hist', colors })],
        guides: [guide(-0.5), guide(0), guide(0.5)], range: [-1, 1],
      };
    },
  },

  connorsRsi: {
    label: 'Connors RSI', short: 'CRSI', category: 'Oscillators',
    description: 'Average of RSI(3), RSI(2) of up/down streak, and 100-bar percent rank of 1-bar % change',
    pane: true,
    inputs: [
      inp.num('rsiLength', 'RSI Length', 3, { min: 1, max: 1000 }),
      inp.num('streakLength', 'Streak RSI Length', 2, { min: 1, max: 1000 }),
      inp.num('rankLength', 'Percent Rank Length', 100, { min: 1, max: 1000 }),
    ],
    compute(candles, inputs) {
      const closes = candles.map((c) => c.close);
      const rankLength = len(inputs, 'rankLength', 100);
      const streak = new Array(closes.length).fill(0);
      let run = 0;
      for (let i = 0; i < closes.length; i += 1) {
        if (i > 0) {
          if (closes[i] > closes[i - 1]) run = run > 0 ? run + 1 : 1;
          else if (closes[i] < closes[i - 1]) run = run < 0 ? run - 1 : -1;
          else run = 0;
        }
        streak[i] = run;
      }
      const r1 = rsi(closes, len(inputs, 'rsiLength', 3));
      const r2 = rsi(streak, len(inputs, 'streakLength', 2));
      const roc1 = closes.map((v, i) => (i === 0 || closes[i - 1] === 0 ? null : (100 * (v - closes[i - 1])) / closes[i - 1]));
      const rank = roc1.map((v, i) => {
        if (v == null || i < rankLength) return null;
        let below = 0;
        for (let j = i - rankLength; j < i; j += 1) if (roc1[j] != null && roc1[j] < v) below += 1;
        return (100 * below) / rankLength;
      });
      const data = closes.map((_, i) => (r1[i] == null || r2[i] == null || rank[i] == null
        ? null : (r1[i] + r2[i] + rank[i]) / 3));
      return { series: [S('crsi', 'CRSI', BLUE, data)], guides: [guide(10), guide(90)], range: [0, 100] };
    },
  },

  coppock: {
    label: 'Coppock Curve', short: 'Coppock', category: 'Trend & Momentum',
    description: 'WMA(10) of ROC(14) + ROC(11) of close, in percent',
    pane: true,
    inputs: [
      inp.num('wmaLength', 'WMA Length', 10, { min: 1, max: 1000 }),
      inp.num('rocLongLength', 'Long ROC Length', 14, { min: 1, max: 1000 }),
      inp.num('rocShortLength', 'Short ROC Length', 11, { min: 1, max: 1000 }),
    ],
    compute(candles, inputs) {
      const closes = candles.map((c) => c.close);
      const sum = map2(
        rocPct(closes, len(inputs, 'rocLongLength', 14)),
        rocPct(closes, len(inputs, 'rocShortLength', 11)),
        (a, b) => a + b,
      );
      const data = wma(sum, len(inputs, 'wmaLength', 10));
      return { series: [S('coppock', 'Coppock', BLUE, data)], guides: [guide(0)], range: null };
    },
  },

  correlation: {
    label: 'Correlation Coefficient', short: 'Correlation', category: 'Trend & Momentum',
    description: 'Pearson correlation of source vs compare symbol source over 20 bars',
    pane: true,
    inputs: [inp.length(20), inp.source(),
      { key: 'compareSymbol', label: 'Compare Symbol', type: 'text', def: 'ETHUSDT' }],
    compute(candles, inputs, ctx = {}) {
      const length = len(inputs, 'length', 20);
      const src = sourceSeries(candles, iv(inputs, 'source', 'close'));
      const cmp = ctx.compareCandles || [];
      const byTime = new Map(cmp.map((c) => [c.time, c]));
      const other = candles.map((c) => {
        const o = byTime.get(c.time);
        return o ? sourceSeries([o], iv(inputs, 'source', 'close'))[0] : null;
      });
      const data = correlation(src, other, length);
      return { series: [S('correlation', 'Correlation', BLUE, data)], guides: [guide(0)], range: [-1, 1] };
    },
  },

  dpo: {
    label: 'Detrended Price Oscillator', short: 'DPO', category: 'Oscillators',
    description: 'Close minus SMA(21) displaced by floor(21/2)+1 bars (Altrady semantics)',
    pane: true,
    inputs: [inp.length(21)],
    compute(candles, inputs) {
      const length = len(inputs, 'length', 21);
      const shift = Math.floor(length / 2) + 1;
      const mid = sma(candles.map((c) => c.close), length);
      const data = candles.map((c, i) => (i - shift >= 0 && mid[i - shift] != null ? c.close - mid[i - shift] : null));
      return { series: [S('dpo', 'DPO', BLUE, data)], guides: [guide(0)], range: null };
    },
  },

  elderForce: {
    label: "Elder's Force Index", short: 'EFI', category: 'Volume & Order Flow',
    description: 'EMA(13) of (close - close[1]) * volume',
    pane: true,
    inputs: [inp.length(13)],
    compute(candles, inputs) {
      const raw = candles.map((c, i) => (i === 0 ? null : (c.close - candles[i - 1].close) * N(c.volume)));
      const data = ema(raw, len(inputs, 'length', 13));
      return { series: [S('efi', 'EFI', BLUE, data)], guides: [guide(0)], range: null };
    },
  },

  eom: {
    label: 'Ease of Movement', short: 'EOM', category: 'Volume & Order Flow',
    description: 'SMA(14) of hl2 move * (high-low) * divisor / volume, divisor 10000',
    pane: true,
    inputs: [inp.length(14), inp.num('divisor', 'Divisor', 10000, { min: 1, step: 100 })],
    compute(candles, inputs) {
      const divisor = N(iv(inputs, 'divisor', 10000), 10000) || 10000;
      const raw = candles.map((c, i) => {
        if (i === 0) return null;
        const vol = N(c.volume);
        if (vol === 0 || c.high === c.low) return 0;
        const move = (c.high + c.low) / 2 - (candles[i - 1].high + candles[i - 1].low) / 2;
        return (move * (c.high - c.low) * divisor) / vol;
      });
      const data = sma(raw, len(inputs, 'length', 14));
      return { series: [S('eom', 'EOM', BLUE, data)], guides: [guide(0)], range: null };
    },
  },

  fisher: {
    label: 'Fisher Transform', short: 'Fisher', category: 'Oscillators',
    description: 'Fisher transform of hl2 position in its 9-bar range, with trigger (prior bar)',
    pane: true,
    inputs: [inp.length(9)],
    compute(candles, inputs) {
      const length = len(inputs, 'length', 9);
      const hl2 = sourceSeries(candles, 'hl2');
      const hh = highest(hl2, length);
      const ll = lowest(hl2, length);
      const data = new Array(candles.length).fill(null);
      let value = 0;
      let fish = null;
      for (let i = 0; i < candles.length; i += 1) {
        if (hh[i] == null || ll[i] == null) continue;
        const raw = hh[i] === ll[i] ? 0 : 2 * ((hl2[i] - ll[i]) / (hh[i] - ll[i]) - 0.5);
        value = clamp(0.33 * raw + 0.67 * value, -0.999, 0.999);
        const next = 0.5 * Math.log((1 + value) / (1 - value));
        fish = fish == null ? next : next + 0.5 * fish;
        data[i] = fish;
      }
      const trigger = data.map((_, i) => (i > 0 ? data[i - 1] : null));
      return {
        series: [S('fisher', 'Fisher', BLUE, data), S('trigger', 'Trigger', ORANGE, trigger)],
        guides: [guide(0)], range: null,
      };
    },
  },

  histVol: {
    label: 'Historical Volatility', short: 'Hist Vol', category: 'Volatility',
    description: 'Stdev of log close returns over 10 bars, annualised (sqrt(365)) in percent',
    pane: true,
    inputs: [inp.length(10), inp.num('periodsPerYear', 'Periods Per Year', 365, { min: 1, max: 100000 })],
    compute(candles, inputs) {
      const logRet = candles.map((c, i) => (i === 0 || !(c.close > 0) || !(candles[i - 1].close > 0)
        ? null : Math.log(c.close / candles[i - 1].close)));
      const periods = Math.max(1, N(iv(inputs, 'periodsPerYear', 252), 252));
      const data = map1(stdev(logRet, len(inputs, 'length', 10)), (v) => v * Math.sqrt(periods) * 100);
      return { series: [S('histVol', 'Hist Vol', PURPLE, data)], guides: [], range: null };
    },
  },

  klinger: {
    label: 'Klinger Oscillator', short: 'Klinger', category: 'Volume & Order Flow',
    description: 'EMA(34) - EMA(55) of Klinger volume force, with EMA(13) signal',
    pane: true,
    inputs: [
      inp.num('fastLength', 'Fast Length', 34, { min: 1, max: 1000 }),
      inp.num('slowLength', 'Slow Length', 55, { min: 1, max: 1000 }),
      inp.num('signalLength', 'Signal Length', 13, { min: 1, max: 1000 }),
    ],
    compute(candles, inputs) {
      const vf = new Array(candles.length).fill(null);
      let cm = 0;
      let prevTrend = null;
      let prevDm = 0;
      for (let i = 0; i < candles.length; i += 1) {
        const c = candles[i];
        const dm = c.high - c.low;
        if (i === 0) { cm = dm; prevDm = dm; continue; }
        const hlc = c.high + c.low + c.close;
        const prev = candles[i - 1];
        const trend = hlc > prev.high + prev.low + prev.close ? 1 : -1;
        cm = trend === prevTrend ? cm + dm : prevDm + dm;
        vf[i] = cm === 0 ? 0 : N(c.volume) * Math.abs(2 * (dm / cm) - 1) * trend * 100;
        prevTrend = trend;
        prevDm = dm;
      }
      const ko = map2(ema(vf, len(inputs, 'fastLength', 34)), ema(vf, len(inputs, 'slowLength', 55)), (a, b) => a - b);
      const signal = ema(ko, len(inputs, 'signalLength', 13));
      return {
        series: [S('klinger', 'Klinger', BLUE, ko), S('signal', 'Signal', ORANGE, signal)],
        guides: [guide(0)], range: null,
      };
    },
  },

  kst: {
    label: 'Know Sure Thing', short: 'KST', category: 'Trend & Momentum',
    description: 'Weighted sum of smoothed ROCs (10/15/20/30, SMA 10/10/10/15, weights 1-4) with SMA(9) signal',
    pane: true,
    inputs: [
      inp.num('roc1Length', 'ROC 1 Length', 10, { min: 1, max: 1000 }),
      inp.num('roc2Length', 'ROC 2 Length', 15, { min: 1, max: 1000 }),
      inp.num('roc3Length', 'ROC 3 Length', 20, { min: 1, max: 1000 }),
      inp.num('roc4Length', 'ROC 4 Length', 30, { min: 1, max: 1000 }),
      inp.num('sma1Length', 'SMA 1 Length', 10, { min: 1, max: 1000 }),
      inp.num('sma2Length', 'SMA 2 Length', 10, { min: 1, max: 1000 }),
      inp.num('sma3Length', 'SMA 3 Length', 10, { min: 1, max: 1000 }),
      inp.num('sma4Length', 'SMA 4 Length', 15, { min: 1, max: 1000 }),
      inp.num('signalLength', 'Signal Length', 9, { min: 1, max: 1000 }),
    ],
    compute(candles, inputs) {
      const closes = candles.map((c) => c.close);
      const parts = [
        sma(rocPct(closes, len(inputs, 'roc1Length', 10)), len(inputs, 'sma1Length', 10)),
        sma(rocPct(closes, len(inputs, 'roc2Length', 15)), len(inputs, 'sma2Length', 10)),
        sma(rocPct(closes, len(inputs, 'roc3Length', 20)), len(inputs, 'sma3Length', 10)),
        sma(rocPct(closes, len(inputs, 'roc4Length', 30)), len(inputs, 'sma4Length', 15)),
      ];
      const data = closes.map((_, i) => (parts.some((p) => p[i] == null)
        ? null : parts[0][i] + 2 * parts[1][i] + 3 * parts[2][i] + 4 * parts[3][i]));
      const signal = sma(data, len(inputs, 'signalLength', 9));
      return {
        series: [S('kst', 'KST', BLUE, data), S('signal', 'Signal', ORANGE, signal)],
        guides: [guide(0)], range: null,
      };
    },
  },

  momentum: {
    label: 'Momentum', short: 'Momentum', category: 'Oscillators',
    description: 'Source minus source 10 bars ago',
    pane: true,
    inputs: [inp.length(10), inp.source()],
    compute(candles, inputs) {
      const data = change(sourceSeries(candles, iv(inputs, 'source', 'close')), len(inputs, 'length', 10));
      return { series: [S('momentum', 'Momentum', BLUE, data)], guides: [guide(0)], range: null };
    },
  },

  priceOsc: {
    label: 'Price Oscillator', short: 'Price Osc', category: 'Oscillators',
    description: '100 * (MA(10) - MA(21)) / MA(21), SMA by default',
    pane: true,
    inputs: [
      inp.num('fastLength', 'Fast Length', 10, { min: 1, max: 1000 }),
      inp.num('slowLength', 'Slow Length', 21, { min: 1, max: 1000 }),
      inp.bool('exponential', 'Use Exponential MA', false),
      inp.source(),
    ],
    compute(candles, inputs) {
      const src = sourceSeries(candles, iv(inputs, 'source', 'close'));
      const ma = iv(inputs, 'exponential', false) ? ema : sma;
      const fast = ma(src, len(inputs, 'fastLength', 10));
      const slow = ma(src, len(inputs, 'slowLength', 21));
      const data = fast.map((f, i) => (f == null || slow[i] == null || slow[i] === 0 ? null : (100 * (f - slow[i])) / slow[i]));
      return { series: [S('priceOsc', 'Price Osc', BLUE, data)], guides: [guide(0)], range: null };
    },
  },

  pvt: {
    label: 'Price Volume Trend', short: 'PVT', category: 'Volume & Order Flow',
    description: 'Cumulative volume * percent close change',
    pane: true,
    inputs: [],
    compute(candles) {
      let total = 0;
      const data = candles.map((c, i) => {
        if (i > 0 && candles[i - 1].close !== 0) {
          total += (N(c.volume) * (c.close - candles[i - 1].close)) / candles[i - 1].close;
        }
        return total;
      });
      return { series: [S('pvt', 'PVT', BLUE, data)], guides: [guide(0)], range: null };
    },
  },

  roc: {
    label: 'Rate of Change', short: 'ROC', category: 'Oscillators',
    description: 'Percent change of source over 9 bars',
    pane: true,
    inputs: [inp.length(9), inp.source()],
    compute(candles, inputs) {
      const data = rocPct(sourceSeries(candles, iv(inputs, 'source', 'close')), len(inputs, 'length', 9));
      return { series: [S('roc', 'ROC', BLUE, data)], guides: [guide(0)], range: null };
    },
  },

  rsiMa: {
    label: 'RSI + Moving Average', short: 'RSI+MA', category: 'Oscillators',
    description: 'RSI(14) with a moving average (SMA/EMA/SMMA/WMA, 14) of the RSI',
    pane: true,
    inputs: [
      inp.length(14, 'RSI Length'),
      inp.select('maType', 'MA Type', 'SMA', ['SMA', 'EMA', 'SMMA', 'WMA']),
      inp.num('maLength', 'MA Length', 14, { min: 1, max: 1000 }),
      inp.source(),
    ],
    compute(candles, inputs) {
      const line = rsi(sourceSeries(candles, iv(inputs, 'source', 'close')), len(inputs, 'length', 14));
      const maLength = len(inputs, 'maLength', 14);
      const type = iv(inputs, 'maType', 'SMA');
      const ma = type === 'EMA' ? ema(line, maLength)
        : type === 'SMMA' ? rma(line, maLength)
          : type === 'WMA' ? wma(line, maLength)
            : sma(line, maLength);
      return {
        series: [S('rsi', 'RSI', PURPLE, line), S('rsiMa', 'RSI MA', ORANGE, ma)],
        guides: [guide(30), guide(50), guide(70)], range: [0, 100],
      };
    },
  },

  rsiDiv: {
    label: 'RSI Divergences', short: 'RSI Div', category: 'Oscillators',
    description: 'RSI(14) plus divergence markers at RSI pivots (confirmed pivotLength bars later, so markers repaint by that lag)',
    pane: true,
    inputs: [inp.length(14, 'RSI Length'), inp.num('pivotLength', 'Pivot Length', 5, { min: 1, max: 100 })],
    compute(candles, inputs) {
      const p = len(inputs, 'pivotLength', 5);
      const line = rsi(candles.map((c) => c.close), len(inputs, 'length', 14));
      const markers = new Array(candles.length).fill(null);
      let lastHighPivot = null;
      let lastLowPivot = null;
      for (let i = p; i + p < candles.length; i += 1) {
        if (line[i] == null) continue;
        let isHigh = true;
        let isLow = true;
        for (let j = i - p; j <= i + p; j += 1) {
          if (j === i) continue;
          if (candles[j].high >= candles[i].high) isHigh = false;
          if (candles[j].low <= candles[i].low) isLow = false;
        }
        if (isHigh) {
          if (lastHighPivot && candles[i].high > lastHighPivot.price && line[i] < lastHighPivot.rsi) markers[i] = line[i];
          lastHighPivot = { price: candles[i].high, rsi: line[i] };
        }
        if (isLow) {
          if (lastLowPivot && candles[i].low < lastLowPivot.price && line[i] > lastLowPivot.rsi) markers[i] = line[i];
          lastLowPivot = { price: candles[i].low, rsi: line[i] };
        }
      }
      const colors = markers.map((v, i) => (v == null ? null : (v >= 50 ? RED : TEAL)));
      return {
        series: [
          S('rsi', 'RSI', PURPLE, line),
          S('divergence', 'Divergence', TEAL, markers, { markers: true, lineVisible: false, colors }),
        ],
        guides: [guide(30), guide(70)], range: [0, 100],
      };
    },
  },

  schaff: {
    label: 'Schaff Trend Cycle', short: 'STC', category: 'Oscillators',
    description: 'Double-smoothed stochastic of MACD (EMA 23/50, cycle 10), 0-100',
    pane: true,
    inputs: [
      inp.num('fastLength', 'Fast Length', 23, { min: 1, max: 1000 }),
      inp.num('slowLength', 'Slow Length', 50, { min: 1, max: 1000 }),
      inp.num('cycleLength', 'Cycle Length', 10, { min: 1, max: 1000 }),
    ],
    compute(candles, inputs) {
      const closes = candles.map((c) => c.close);
      const cycle = len(inputs, 'cycleLength', 10);
      const macd = map2(
        ema(closes, len(inputs, 'fastLength', 23)),
        ema(closes, len(inputs, 'slowLength', 50)),
        (a, b) => a - b,
      );
      const stochOf = (values) => {
        const hh = highest(values, cycle);
        const ll = lowest(values, cycle);
        let prevFrac = 0;
        return values.map((v, i) => {
          if (v == null || hh[i] == null || ll[i] == null) return null;
          if (hh[i] !== ll[i]) prevFrac = (100 * (v - ll[i])) / (hh[i] - ll[i]);
          return prevFrac;
        });
      };
      const smoothHalf = (values) => {
        const out = new Array(values.length).fill(null);
        let prev = null;
        for (let i = 0; i < values.length; i += 1) {
          if (values[i] == null) continue;
          prev = prev == null ? values[i] : prev + 0.5 * (values[i] - prev);
          out[i] = prev;
        }
        return out;
      };
      const data = smoothHalf(stochOf(smoothHalf(stochOf(macd)))).map((v) => (v == null ? null : clamp(v, 0, 100)));
      return { series: [S('stc', 'STC', BLUE, data)], guides: [guide(25), guide(75)], range: [0, 100] };
    },
  },

  trix: {
    label: 'TRIX', short: 'TRIX', category: 'Trend & Momentum',
    description: '10000 * 1-bar change of triple-EMA(18) of ln(close)',
    pane: true,
    inputs: [inp.length(18), inp.source()],
    compute(candles, inputs) {
      const length = len(inputs, 'length', 18);
      const logSrc = sourceSeries(candles, iv(inputs, 'source', 'close'))
        .map((v) => (v != null && v > 0 ? Math.log(v) : null));
      const triple = ema(ema(ema(logSrc, length), length), length);
      const data = triple.map((v, i) => (v == null || i === 0 || triple[i - 1] == null ? null : 10000 * (v - triple[i - 1])));
      return {
        series: [S('trix', 'TRIX', BLUE, data)],
        guides: [guide(0)], range: null,
      };
    },
  },

  tsi: {
    label: 'True Strength Index', short: 'TSI', category: 'Oscillators',
    description: 'Double-smoothed momentum (EMA 25 then 13) over double-smoothed absolute momentum, EMA(13) signal',
    pane: true,
    inputs: [
      inp.num('longLength', 'Long Length', 25, { min: 1, max: 1000 }),
      inp.num('shortLength', 'Short Length', 13, { min: 1, max: 1000 }),
      inp.num('signalLength', 'Signal Length', 13, { min: 1, max: 1000 }),
      inp.source(),
    ],
    compute(candles, inputs) {
      const longLength = len(inputs, 'longLength', 25);
      const shortLength = len(inputs, 'shortLength', 13);
      const pc = change(sourceSeries(candles, iv(inputs, 'source', 'close')));
      const apc = map1(pc, (v) => Math.abs(v));
      const num = ema(ema(pc, longLength), shortLength);
      const den = ema(ema(apc, longLength), shortLength);
      const data = num.map((v, i) => (v == null || den[i] == null ? null : (den[i] === 0 ? 0 : (100 * v) / den[i])));
      const signal = ema(data, len(inputs, 'signalLength', 13));
      return {
        series: [S('tsi', 'TSI', BLUE, data), S('signal', 'Signal', ORANGE, signal)],
        guides: [guide(-25), guide(0), guide(25)], range: null,
      };
    },
  },

  ultimate: {
    label: 'Ultimate Oscillator', short: 'UO', category: 'Oscillators',
    description: 'Weighted buying pressure over 7/14/28 bars (weights 4/2/1), 0-100',
    pane: true,
    inputs: [
      inp.num('fastLength', 'Fast Length', 7, { min: 1, max: 1000 }),
      inp.num('midLength', 'Mid Length', 14, { min: 1, max: 1000 }),
      inp.num('slowLength', 'Slow Length', 28, { min: 1, max: 1000 }),
    ],
    compute(candles, inputs) {
      const bp = candles.map((c, i) => (i === 0 ? null : c.close - Math.min(c.low, candles[i - 1].close)));
      const tr = candles.map((c, i) => (i === 0 ? null
        : Math.max(c.high, candles[i - 1].close) - Math.min(c.low, candles[i - 1].close)));
      const avg = (length) => {
        const bpSum = sumSeries(bp, length);
        const trSum = sumSeries(tr, length);
        return bpSum.map((v, i) => (v == null || trSum[i] == null ? null : (trSum[i] === 0 ? 0.5 : v / trSum[i])));
      };
      const a = avg(len(inputs, 'fastLength', 7));
      const b = avg(len(inputs, 'midLength', 14));
      const d = avg(len(inputs, 'slowLength', 28));
      const data = candles.map((_, i) => (a[i] == null || b[i] == null || d[i] == null
        ? null : (100 * (4 * a[i] + 2 * b[i] + d[i])) / 7));
      return { series: [S('uo', 'UO', BLUE, data)], guides: [guide(30), guide(70)], range: [0, 100] };
    },
  },

  vortex: {
    label: 'Vortex Indicator', short: 'VI', category: 'Oscillators',
    description: '+VI / -VI over 14 bars; 1.0 on flat bars',
    pane: true,
    inputs: [inp.length(14)],
    compute(candles, inputs) {
      const length = len(inputs, 'length', 14);
      const vmPlus = candles.map((c, i) => (i === 0 ? null : Math.abs(c.high - candles[i - 1].low)));
      const vmMinus = candles.map((c, i) => (i === 0 ? null : Math.abs(c.low - candles[i - 1].high)));
      const tr = candles.map((c, i) => (i === 0 ? null
        : Math.max(c.high - c.low, Math.abs(c.high - candles[i - 1].close), Math.abs(c.low - candles[i - 1].close))));
      const trSum = sumSeries(tr, length);
      const ratio = (vm) => {
        const vmSum = sumSeries(vm, length);
        return vmSum.map((v, i) => (v == null || trSum[i] == null ? null : (trSum[i] === 0 ? 1 : v / trSum[i])));
      };
      return {
        series: [S('viPlus', '+VI', TEAL, ratio(vmPlus)), S('viMinus', '-VI', RED, ratio(vmMinus))],
        guides: [guide(1)], range: null,
      };
    },
  },

  relativeVigor: {
    label: 'Relative Vigor Index', short: 'RVGI', category: 'Oscillators',
    description: 'SMA(10) of 4-bar weighted (close-open) over SMA(10) of 4-bar weighted (high-low), with weighted signal',
    pane: true,
    inputs: [inp.length(10)],
    compute(candles, inputs) {
      const length = len(inputs, 'length', 10);
      const weighted = (values) => values.map((v, i) => (i < 3 ? null
        : (v + 2 * values[i - 1] + 2 * values[i - 2] + values[i - 3]) / 6));
      const num = sma(weighted(candles.map((c) => c.close - c.open)), length);
      const den = sma(weighted(candles.map((c) => c.high - c.low)), length);
      const data = num.map((v, i) => (v == null || den[i] == null ? null : (den[i] === 0 ? 0 : v / den[i])));
      const signal = data.map((v, i) => (v == null || i < 3 || data[i - 1] == null || data[i - 2] == null || data[i - 3] == null
        ? null : (v + 2 * data[i - 1] + 2 * data[i - 2] + data[i - 3]) / 6));
      return {
        series: [S('rvi', 'RVI', TEAL, data), S('signal', 'Signal', RED, signal)],
        guides: [guide(0)], range: null,
      };
    },
  },
};
