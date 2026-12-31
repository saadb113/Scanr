// Chart indicators, family C: volume / volatility / trend extras
// (TradingView / Altrady semantics and defaults).
//
// Contract (shared with the other indicator families):
//   INDICATORS_VOL = { id: def }
//   def = { label, short, category, description, pane, inputs, compute }
//   compute(candles, inputs) -> { series, guides, range }
//   series entries come from indicatorCore's S(key,label,color,data,extra)
//   with extra { kind:'line'|'hist', width, style, colors? }; `colors` is a
//   per-bar colour array aligned with `data` (null where data is null).
// Every series is aligned to `candles` ({time,open,high,low,close,volume},
// time in unix seconds); warmup / undefined values are null, never NaN.
// `pane:true` = own pane, `pane:false` = price overlay. `range` is
// {minValue,maxValue} or null (auto-scale); `guides` are horizontal levels.
//
// Approximations / judgement calls, documented per indicator below:
//  - VWAP session anchor is the UTC calendar day (no exchange session
//    calendar is available to compute()); zero-volume sessions fall back to
//    the source price so forex-style feeds still plot a line.
//  - Volume Profile has no viewport in compute(), so "visible range" means
//    all loaded candles and POC/VAH/VAL are constant lines (they move as
//    more history loads). The bucket maths is drawingGeometry.volumeProfile
//    verbatim (volume split across the buckets each bar's range spans).
//  - Williams Fractals are plotted on the pivot bar, so a marker is only
//    confirmed `periods` bars later (standard TV behaviour).
//  - Gator's Alligator lines use Wilder smoothing (core rma, SMA-seeded)
//    rather than TV's from-bar-1 SMMA recursion; values converge after
//    warmup.
// Skipped on purpose (already in the catalogue / other families, or no
// data to compute them honestly): VWMA, OBV, ATR, MFI, DMI/ADX, Supertrend,
// Ichimoku, Parabolic SAR, GMMA/Guppy, Williams Alligator, Awesome
// Oscillator, EOM, Force Index, Chaikin Volatility, Mass Index, NVI/PVI,
// volume delta / CVD (needs tick data), Anchored VWAP (drawing tool).

import {
  N, S, inp, sma, rma, stdev, highest, lowest, sumSeries, linreg,
  trueRange, atr, sourceSeries, offsetSeries,
} from './indicatorCore.js';
import { volumeProfile } from './drawingGeometry.js';

const TEAL = '#26a69a';
const RED = '#ef5350';
const BLUE = '#2962ff';
const ORANGE = '#ff9800';
const GREY = '#787b86';
const PURPLE = '#a78bfa';

const volOf = (c) => Math.max(0, N(c && c.volume));
const vols = (candles) => candles.map(volOf);
const num = (inputs, key, def) => N(inputs && inputs[key], def);
const len = (inputs, key, def) => Math.max(1, Math.round(num(inputs, key, def)));
const bool = (inputs, key, def) => (inputs && inputs[key] != null ? !!inputs[key] : def);
const src = (inputs, def = 'close') => (inputs && typeof inputs.source === 'string' ? inputs.source : def);

// Per-bar colours for a histogram coloured by direction vs the previous bar.
const dirColors = (data, up = TEAL, down = RED) => data.map((v, i) => {
  if (v == null) return null;
  if (i === 0 || data[i - 1] == null) return GREY;
  return v >= data[i - 1] ? up : down;
});
const signColors = (data, pos = TEAL, neg = RED) => data.map((v) => (v == null ? null : v >= 0 ? pos : neg));

// ── Volume Oscillator ───────────────────────────────────────────────────────
// TV default: fast 5 / slow 10 SMA of volume, plotted as % of the slow MA:
// 100 * (fast - slow) / slow. Null while the slow MA is 0 (zero volume).
function volumeOscCompute(candles, inputs) {
  const fastLen = len(inputs, 'fastLength', 5);
  const slowLen = len(inputs, 'slowLength', 10);
  const v = vols(candles);
  const fast = sma(v, fastLen);
  const slow = sma(v, slowLen);
  const data = v.map((_, i) => (fast[i] == null || slow[i] == null || slow[i] === 0
    ? null
    : (100 * (fast[i] - slow[i])) / slow[i]));
  return {
    series: [S('volumeOsc', 'Volume Oscillator', TEAL, data, { kind: 'hist', width: 1, style: 'solid', colors: signColors(data) })],
    guides: [0],
    range: null,
  };
}

// ── VWAP (session anchored) ─────────────────────────────────────────────────
// Anchored to the UTC day of each bar (time is unix seconds; millisecond
// timestamps are tolerated). Source hlc3 by default; bands are ±k
// volume-weighted standard deviations, toggles for 1/2/3 SD (TV shows
// bands 1 and 2, hides 3). While a session has no volume yet the value is
// the source price with zero-width bands (forex / zero-volume feeds).
function vwapSessionCompute(candles, inputs) {
  const source = src(inputs, 'hlc3');
  const price = sourceSeries(candles, source);
  const n = candles.length;
  const vwap = new Array(n).fill(null);
  const sd = new Array(n).fill(null);
  let day = null;
  let cumPV = 0; let cumP2V = 0; let cumV = 0;
  for (let i = 0; i < n; i += 1) {
    let t = N(candles[i].time);
    if (t > 1e11) t /= 1000; // tolerate ms timestamps
    const d = Math.floor(t / 86400);
    if (d !== day) { day = d; cumPV = 0; cumP2V = 0; cumV = 0; }
    const v = volOf(candles[i]);
    cumPV += price[i] * v;
    cumP2V += price[i] * price[i] * v;
    cumV += v;
    if (cumV > 0) {
      vwap[i] = cumPV / cumV;
      sd[i] = Math.sqrt(Math.max(0, cumP2V / cumV - vwap[i] * vwap[i]));
    } else {
      vwap[i] = price[i];
      sd[i] = 0;
    }
  }
  const series = [S('vwap', 'VWAP', BLUE, vwap, { kind: 'line', width: 2, style: 'solid' })];
  const bandColors = ['#089981', '#f23645', '#ff9800'];
  [1, 2, 3].forEach((k, idx) => {
    if (!bool(inputs, `band${k}`, k < 3)) return;
    const mult = num(inputs, `band${k}Mult`, k);
    series.push(S(`upper${k}`, `Upper Band ${k}`, bandColors[idx],
      vwap.map((v, i) => (v == null ? null : v + mult * sd[i])),
      { kind: 'line', width: 1, style: 'solid' }));
    series.push(S(`lower${k}`, `Lower Band ${k}`, bandColors[idx],
      vwap.map((v, i) => (v == null ? null : v - mult * sd[i])),
      { kind: 'line', width: 1, style: 'solid' }));
  });
  return { series, guides: [], range: null };
}

// ── Volume Profile (visible / fixed range) ──────────────────────────────────
// POC / VAH / VAL as constant lines over the profiled range (see header:
// no viewport is available, so visible = all loaded candles). Rows 24,
// value area 70% (TV defaults). All-null when the range is flat or has no
// volume (drawingGeometry.volumeProfile returns null then).
function volumeProfileCompute(candles, inputs, fixed) {
  const rows = Math.max(1, Math.round(num(inputs, 'rows', 24)));
  const vaPct = Math.min(100, Math.max(1, num(inputs, 'valueArea', 70)));
  const length = fixed ? len(inputs, 'length', 100) : candles.length;
  const start = Math.max(0, candles.length - length);
  const profile = volumeProfile(candles.slice(start), rows, vaPct);
  const line = (value) => candles.map((_, i) => (profile && i >= start ? value : null));
  return {
    series: [
      S('vah', 'VAH', BLUE, line(profile && profile.vah), { kind: 'line', width: 1, style: 'dashed' }),
      S('poc', 'POC', ORANGE, line(profile && profile.pocPrice), { kind: 'line', width: 2, style: 'solid' }),
      S('val', 'VAL', BLUE, line(profile && profile.val), { kind: 'line', width: 1, style: 'dashed' }),
    ],
    guides: [],
    range: null,
  };
}
const vpInputs = (fixed) => [
  ...(fixed ? [inp.length(100)] : []),
  inp.num('rows', 'Rows', 24, { min: 1, max: 200 }),
  inp.num('valueArea', 'Value Area (%)', 70, { min: 1, max: 100 }),
];

// ── Accumulation/Distribution ───────────────────────────────────────────────
// Money-flow multiplier ((C-L)-(H-C))/(H-L) (0 on a flat bar) times volume,
// cumulated from the first bar. (TV's "Accumulation/Distribution".)
function accumDistCompute(candles) {
  let acc = 0;
  const data = candles.map((c) => {
    const range = c.high - c.low;
    const mfm = range > 0 ? ((c.close - c.low) - (c.high - c.close)) / range : 0;
    acc += mfm * volOf(c);
    return acc;
  });
  return {
    series: [S('accumDist', 'Accumulation/Distribution', TEAL, data, { kind: 'line', width: 1, style: 'solid' })],
    guides: [],
    range: null,
  };
}

// ── Relative Volume ─────────────────────────────────────────────────────────
// Volume / SMA(volume, length) (current bar included, as in TV's RVOL),
// plus an SMA of the ratio itself. Null while the average volume is 0.
function relativeVolumeCompute(candles, inputs) {
  const length = len(inputs, 'length', 20);
  const maLength = len(inputs, 'maLength', 20);
  const v = vols(candles);
  const avg = sma(v, length);
  const ratio = v.map((x, i) => (avg[i] == null || avg[i] === 0 ? null : x / avg[i]));
  return {
    series: [
      S('relativeVolume', 'Relative Volume', BLUE, ratio, { kind: 'hist', width: 1, style: 'solid', colors: ratio.map((x) => (x == null ? null : x >= 1 ? TEAL : GREY)) }),
      S('relativeVolumeMa', 'SMA', ORANGE, sma(ratio, maLength), { kind: 'line', width: 1, style: 'solid' }),
    ],
    guides: [1],
    range: null,
  };
}

// ── Aroon (+ oscillator) ────────────────────────────────────────────────────
// TV: over length+1 bars, Aroon Up = 100*(length - bars since highest
// high)/length, Down likewise for the lowest low; ties resolve to the most
// recent extreme. Oscillator = Up - Down (TV's separate Aroon Oscillator,
// merged here). First value at bar `length`.
function aroonCompute(candles, inputs) {
  const length = len(inputs, 'length', 14);
  const n = candles.length;
  const up = new Array(n).fill(null);
  const down = new Array(n).fill(null);
  for (let i = length; i < n; i += 1) {
    let hiIdx = i; let loIdx = i;
    for (let j = i - length; j <= i; j += 1) {
      if (candles[j].high >= candles[hiIdx].high) hiIdx = j;
      if (candles[j].low <= candles[loIdx].low) loIdx = j;
    }
    up[i] = (100 * (length - (i - hiIdx))) / length;
    down[i] = (100 * (length - (i - loIdx))) / length;
  }
  const osc = up.map((v, i) => (v == null ? null : v - down[i]));
  return {
    series: [
      S('aroonUp', 'Aroon Up', ORANGE, up, { kind: 'line', width: 1, style: 'solid' }),
      S('aroonDown', 'Aroon Down', BLUE, down, { kind: 'line', width: 1, style: 'solid' }),
      S('aroonOsc', 'Aroon Oscillator', PURPLE, osc, { kind: 'line', width: 1, style: 'dashed' }),
    ],
    guides: [70, 30, -70],
    range: { minValue: -100, maxValue: 100 },
  };
}

// ── Williams Fractals ───────────────────────────────────────────────────────
// Up fractal: high strictly above the highs `periods` bars either side
// (TV default 2); down fractal mirrors on lows. Marker series (hist kind)
// carry the pivot high/low on the pivot bar, null elsewhere; a marker is
// only confirmed `periods` bars after the pivot.
function fractalCompute(candles, inputs) {
  const periods = Math.max(1, Math.round(num(inputs, 'periods', 2)));
  const n = candles.length;
  const up = new Array(n).fill(null);
  const down = new Array(n).fill(null);
  for (let i = periods; i < n - periods; i += 1) {
    let isUp = true; let isDown = true;
    for (let j = 1; j <= periods; j += 1) {
      if (!(candles[i].high > candles[i - j].high && candles[i].high > candles[i + j].high)) isUp = false;
      if (!(candles[i].low < candles[i - j].low && candles[i].low < candles[i + j].low)) isDown = false;
    }
    if (isUp) up[i] = candles[i].high;
    if (isDown) down[i] = candles[i].low;
  }
  return {
    series: [
      S('fractalUp', 'Up Fractal', TEAL, up, { kind: 'hist', width: 1, style: 'solid' }),
      S('fractalDown', 'Down Fractal', RED, down, { kind: 'hist', width: 1, style: 'solid' }),
    ],
    guides: [],
    range: null,
  };
}

// Awesome Oscillator core, shared by Accelerator (family B owns AO itself).
const awesomeOsc = (candles, fastLen = 5, slowLen = 34) => {
  const hl2 = sourceSeries(candles, 'hl2');
  const fast = sma(hl2, fastLen);
  const slow = sma(hl2, slowLen);
  return hl2.map((_, i) => (fast[i] == null || slow[i] == null ? null : fast[i] - slow[i]));
};

// ── Accelerator Oscillator ──────────────────────────────────────────────────
// Bill Williams AC = AO - SMA(AO, 5), AO = SMA(hl2,5) - SMA(hl2,34).
// Bars coloured by direction vs the previous bar (green rising, red falling).
function acceleratorCompute(candles, inputs) {
  const ao = awesomeOsc(candles, len(inputs, 'fastLength', 5), len(inputs, 'slowLength', 34));
  const signal = sma(ao, len(inputs, 'signalLength', 5));
  const data = ao.map((v, i) => (v == null || signal[i] == null ? null : v - signal[i]));
  return {
    series: [S('accelerator', 'Accelerator Oscillator', TEAL, data, { kind: 'hist', width: 1, style: 'solid', colors: dirColors(data) })],
    guides: [0],
    range: null,
  };
}

// ── Gator Oscillator ────────────────────────────────────────────────────────
// From the Alligator (SMMA of hl2: jaw 13 shift 8, teeth 8 shift 5,
// lips 5 shift 3): upper histogram |jaw-teeth|, lower -|teeth-lips|.
// Green when the gap widens vs the previous bar, red when it narrows.
function gatorCompute(candles, inputs) {
  const hl2 = sourceSeries(candles, 'hl2');
  const jaw = offsetSeries(rma(hl2, len(inputs, 'jawLength', 13)), Math.round(num(inputs, 'jawShift', 8)));
  const teeth = offsetSeries(rma(hl2, len(inputs, 'teethLength', 8)), Math.round(num(inputs, 'teethShift', 5)));
  const lips = offsetSeries(rma(hl2, len(inputs, 'lipsLength', 5)), Math.round(num(inputs, 'lipsShift', 3)));
  const upper = jaw.map((v, i) => (v == null || teeth[i] == null ? null : Math.abs(v - teeth[i])));
  const lower = teeth.map((v, i) => (v == null || lips[i] == null ? null : -Math.abs(v - lips[i])));
  const lowerColors = lower.map((v, i) => {
    if (v == null) return null;
    if (i === 0 || lower[i - 1] == null) return GREY;
    return Math.abs(v) >= Math.abs(lower[i - 1]) ? TEAL : RED; // widening gap
  });
  return {
    series: [
      S('gatorUpper', 'Gator Upper', TEAL, upper, { kind: 'hist', width: 1, style: 'solid', colors: dirColors(upper) }),
      S('gatorLower', 'Gator Lower', RED, lower, { kind: 'hist', width: 1, style: 'solid', colors: lowerColors }),
    ],
    guides: [0],
    range: null,
  };
}

// ── Market Facilitation Index (BW MFI) ──────────────────────────────────────
// (high - low) / volume. Four TV bar colours from MFI/volume direction:
// green both up, fade (#a1887f) both down, fake (blue) MFI up volume down,
// squat (pink) MFI down volume up. Null on zero volume.
function marketFacilitationCompute(candles) {
  const data = candles.map((c) => {
    const v = volOf(c);
    return v > 0 ? (c.high - c.low) / v : null;
  });
  const colors = data.map((v, i) => {
    if (v == null) return null;
    if (i === 0 || data[i - 1] == null) return GREY;
    const mfiUp = v >= data[i - 1];
    const volUp = volOf(candles[i]) >= volOf(candles[i - 1]);
    if (mfiUp && volUp) return TEAL;
    if (!mfiUp && !volUp) return '#a1887f';
    if (mfiUp && !volUp) return BLUE;
    return '#f472b6';
  });
  return {
    series: [S('marketFacilitation', 'Market Facilitation Index', TEAL, data, { kind: 'hist', width: 1, style: 'solid', colors })],
    guides: [],
    range: null,
  };
}

// ── TTM Squeeze ─────────────────────────────────────────────────────────────
// LazyBear formulation: squeeze on when Bollinger Bands (20, 2) sit inside
// Keltner Channels (SMA 20 ± 1.5 * SMA(true range, 20)); off when BB are
// outside KC; neither otherwise. Momentum histogram is the 20-bar linear
// regression of close - avg(avg(highest high, lowest low), SMA close),
// coloured by sign and direction. The state series is a zero line coloured
// red (on) / green (off) / grey (neither) for the squeeze dots.
function squeezeCompute(candles, inputs) {
  const bbLength = len(inputs, 'bbLength', 20);
  const bbMult = num(inputs, 'bbMult', 2);
  const kcLength = len(inputs, 'kcLength', 20);
  const kcMult = num(inputs, 'kcMult', 1.5);
  const closes = candles.map((c) => c.close);
  const bbMid = sma(closes, bbLength);
  const bbSd = stdev(closes, bbLength);
  const kcMid = sma(closes, kcLength);
  const kcRange = sma(trueRange(candles), kcLength);
  const hh = highest(candles.map((c) => c.high), kcLength);
  const ll = lowest(candles.map((c) => c.low), kcLength);
  const delta = closes.map((v, i) => (hh[i] == null || ll[i] == null || kcMid[i] == null
    ? null
    : v - (((hh[i] + ll[i]) / 2 + kcMid[i]) / 2)));
  const momentum = linreg(delta, kcLength, 0);
  const state = new Array(candles.length).fill(null);
  const stateColors = new Array(candles.length).fill(null);
  for (let i = 0; i < candles.length; i += 1) {
    if (bbMid[i] == null || bbSd[i] == null || kcMid[i] == null || kcRange[i] == null) continue;
    const bbUpper = bbMid[i] + bbMult * bbSd[i];
    const bbLower = bbMid[i] - bbMult * bbSd[i];
    const kcUpper = kcMid[i] + kcMult * kcRange[i];
    const kcLower = kcMid[i] - kcMult * kcRange[i];
    const on = bbLower > kcLower && bbUpper < kcUpper;
    const off = bbLower < kcLower && bbUpper > kcUpper;
    state[i] = 0;
    stateColors[i] = on ? RED : off ? TEAL : GREY;
  }
  const momColors = momentum.map((v, i) => {
    if (v == null) return null;
    const rising = i === 0 || momentum[i - 1] == null || v >= momentum[i - 1];
    if (v >= 0) return rising ? TEAL : '#7ee8d8';
    return rising ? '#f6a5a5' : RED;
  });
  return {
    series: [
      S('squeezeMomentum', 'Momentum', TEAL, momentum, { kind: 'hist', width: 1, style: 'solid', colors: momColors }),
      S('squeezeState', 'Squeeze', GREY, state, { kind: 'line', width: 2, style: 'solid', colors: stateColors }),
    ],
    guides: [0],
    range: null,
  };
}

// ── Choppiness Index ────────────────────────────────────────────────────────
// 100 * log10(sum of true range over length / (highest high - lowest low))
// / log10(length). 100 = perfectly choppy, 0 = perfectly trending.
// Null on a flat window (zero range).
function choppinessCompute(candles, inputs) {
  const length = Math.max(2, len(inputs, 'length', 14));
  const trSum = sumSeries(trueRange(candles), length);
  const hh = highest(candles.map((c) => c.high), length);
  const ll = lowest(candles.map((c) => c.low), length);
  const data = candles.map((_, i) => {
    if (trSum[i] == null || hh[i] == null || !(hh[i] > ll[i]) || !(trSum[i] > 0)) return null;
    return (100 * Math.log10(trSum[i] / (hh[i] - ll[i]))) / Math.log10(length);
  });
  return {
    series: [S('choppiness', 'Choppiness Index', BLUE, data, { kind: 'line', width: 1, style: 'solid' })],
    guides: [61.8, 38.2],
    range: { minValue: 0, maxValue: 100 },
  };
}

// ── True Range / Normalized ATR / Standard Deviation ────────────────────────
function trueRangeCompute(candles) {
  return {
    series: [S('trueRange', 'True Range', ORANGE, trueRange(candles), { kind: 'line', width: 1, style: 'solid' })],
    guides: [],
    range: null,
  };
}

// NATR = 100 * ATR(length) / close (TV default length 14).
function normalizedAtrCompute(candles, inputs) {
  const a = atr(candles, len(inputs, 'length', 14));
  const data = a.map((v, i) => (v == null || !candles[i].close ? null : (100 * v) / candles[i].close));
  return {
    series: [S('normalizedAtr', 'Normalized ATR', ORANGE, data, { kind: 'line', width: 1, style: 'solid' })],
    guides: [],
    range: null,
  };
}

// Population standard deviation of the source (TV ta.stdev default).
function stdDevCompute(candles, inputs) {
  const data = stdev(sourceSeries(candles, src(inputs)), len(inputs, 'length', 20));
  return {
    series: [S('stdDev', 'Standard Deviation', PURPLE, data, { kind: 'line', width: 1, style: 'solid' })],
    guides: [],
    range: null,
  };
}

// ── Simple price overlays ───────────────────────────────────────────────────
const priceLine = (key, label, color, source) => (candles) => ({
  series: [S(key, label, color, sourceSeries(candles, source), { kind: 'line', width: 1, style: 'solid' })],
  guides: [],
  range: null,
});

export const INDICATORS_VOL = {
  volumeOsc: {
    label: 'Volume Oscillator', short: 'Vol Osc', category: 'Volume',
    description: 'Fast vs slow volume SMA as a percentage of the slow average (5, 10)',
    pane: true,
    inputs: [inp.num('fastLength', 'Fast Length', 5, { min: 1, max: 1000 }), inp.num('slowLength', 'Slow Length', 10, { min: 1, max: 1000 })],
    compute: volumeOscCompute,
  },
  vwapSession: {
    label: 'VWAP', short: 'VWAP', category: 'Volume & Order Flow',
    description: 'Session-anchored (UTC day) volume-weighted average price with SD bands',
    pane: false,
    inputs: [
      inp.source('hlc3'),
      inp.bool('band1', 'Show Band #1', true), inp.num('band1Mult', 'Band #1 Multiplier', 1, { min: 0, max: 10, step: 0.1 }),
      inp.bool('band2', 'Show Band #2', true), inp.num('band2Mult', 'Band #2 Multiplier', 2, { min: 0, max: 10, step: 0.1 }),
      inp.bool('band3', 'Show Band #3', false), inp.num('band3Mult', 'Band #3 Multiplier', 3, { min: 0, max: 10, step: 0.1 }),
    ],
    compute: vwapSessionCompute,
  },
  volumeProfileVisible: {
    label: 'Volume Profile Visible Range', short: 'VP Visible', category: 'Volume & Order Flow',
    description: 'POC and 70% value area (VAH/VAL) over all loaded candles, 24 rows',
    pane: false,
    inputs: vpInputs(false),
    compute: (candles, inputs) => volumeProfileCompute(candles, inputs, false),
  },
  volumeProfileFixed: {
    label: 'Volume Profile Fixed Range', short: 'VP Fixed', category: 'Volume & Order Flow',
    description: 'POC and 70% value area (VAH/VAL) over the last 100 bars, 24 rows',
    pane: false,
    inputs: vpInputs(true),
    compute: (candles, inputs) => volumeProfileCompute(candles, inputs, true),
  },
  accumDist: {
    label: 'Accumulation/Distribution', short: 'Accum/Dist', category: 'Volume & Order Flow',
    description: 'Cumulative money-flow volume: close location in range times volume',
    pane: true,
    inputs: [],
    compute: accumDistCompute,
  },
  relativeVolume: {
    label: 'Relative Volume', short: 'Rel Vol', category: 'Volume',
    description: 'Volume versus its 20-bar average, with an SMA of the ratio',
    pane: true,
    inputs: [inp.length(20), inp.num('maLength', 'SMA Length', 20, { min: 1, max: 1000 })],
    compute: relativeVolumeCompute,
  },
  aroon: {
    label: 'Aroon', short: 'Aroon', category: 'Trend',
    description: 'Bars since highest high / lowest low over 14 bars, plus oscillator',
    pane: true,
    inputs: [inp.length(14)],
    compute: aroonCompute,
  },
  fractal: {
    label: 'Williams Fractals', short: 'Fractals', category: 'Pattern Recognition',
    description: 'Up/down pivot markers: extreme high/low versus 2 bars either side',
    pane: false,
    inputs: [inp.num('periods', 'Periods', 2, { min: 1, max: 50 })],
    compute: fractalCompute,
  },
  accelerator: {
    label: 'Accelerator Oscillator', short: 'AC', category: 'Oscillators',
    description: 'Awesome Oscillator minus its 5-bar SMA (Bill Williams)',
    pane: true,
    inputs: [
      inp.num('fastLength', 'Fast Length', 5, { min: 1, max: 1000 }),
      inp.num('slowLength', 'Slow Length', 34, { min: 1, max: 1000 }),
      inp.num('signalLength', 'Signal Length', 5, { min: 1, max: 1000 }),
    ],
    compute: acceleratorCompute,
  },
  gator: {
    label: 'Gator Oscillator', short: 'Gator', category: 'Oscillators',
    description: 'Alligator line gaps: |jaw-teeth| above zero, -|teeth-lips| below',
    pane: true,
    inputs: [
      inp.num('jawLength', 'Jaw Length', 13, { min: 1, max: 1000 }), inp.num('jawShift', 'Jaw Shift', 8, { min: 0, max: 500 }),
      inp.num('teethLength', 'Teeth Length', 8, { min: 1, max: 1000 }), inp.num('teethShift', 'Teeth Shift', 5, { min: 0, max: 500 }),
      inp.num('lipsLength', 'Lips Length', 5, { min: 1, max: 1000 }), inp.num('lipsShift', 'Lips Shift', 3, { min: 0, max: 500 }),
    ],
    compute: gatorCompute,
  },
  marketFacilitation: {
    label: 'Market Facilitation Index', short: 'BW MFI', category: 'Oscillators',
    description: 'Bar range per unit volume, (high-low)/volume (Bill Williams)',
    pane: true,
    inputs: [],
    compute: marketFacilitationCompute,
  },
  squeeze: {
    label: 'TTM Squeeze', short: 'Squeeze', category: 'Volatility & Bands',
    description: 'Bollinger Bands inside Keltner Channels, with momentum histogram',
    pane: true,
    inputs: [
      inp.num('bbLength', 'BB Length', 20, { min: 1, max: 1000 }), inp.num('bbMult', 'BB Multiplier', 2, { min: 0, max: 10, step: 0.1 }),
      inp.num('kcLength', 'KC Length', 20, { min: 1, max: 1000 }), inp.num('kcMult', 'KC Multiplier', 1.5, { min: 0, max: 10, step: 0.1 }),
    ],
    compute: squeezeCompute,
  },
  choppiness: {
    label: 'Choppiness Index', short: 'Choppiness', category: 'Trend',
    description: 'Trend vs sideways market over 14 bars (61.8 choppy, 38.2 trending)',
    pane: true,
    inputs: [inp.length(14)],
    compute: choppinessCompute,
  },
  trueRange: {
    label: 'True Range', short: 'TR', category: 'Volatility',
    description: 'Greatest of bar range and gaps versus the previous close',
    pane: true,
    inputs: [],
    compute: trueRangeCompute,
  },
  normalizedAtr: {
    label: 'Normalized ATR', short: 'NATR', category: 'Volatility',
    description: 'ATR (14) as a percentage of close',
    pane: true,
    inputs: [inp.length(14)],
    compute: normalizedAtrCompute,
  },
  stdDev: {
    label: 'Standard Deviation', short: 'StdDev', category: 'Volatility',
    description: 'Population standard deviation of close over 20 bars',
    pane: true,
    inputs: [inp.length(20), inp.source('close')],
    compute: stdDevCompute,
  },
  medianPrice: {
    label: 'Median Price', short: 'Median Price', category: 'Price Action',
    description: 'Midpoint of each bar, (high+low)/2',
    pane: false,
    inputs: [],
    compute: priceLine('medianPrice', 'Median Price', BLUE, 'hl2'),
  },
  typicalPrice: {
    label: 'Typical Price', short: 'Typical Price', category: 'Price Action',
    description: 'Average of high, low and close, (high+low+close)/3',
    pane: false,
    inputs: [],
    compute: priceLine('typicalPrice', 'Typical Price', ORANGE, 'hlc3'),
  },
  weightedClose: {
    label: 'Weighted Close', short: 'Weighted Close', category: 'Price Action',
    description: 'Close-weighted average price, (high+low+2*close)/4',
    pane: false,
    inputs: [],
    compute: priceLine('weightedClose', 'Weighted Close', PURPLE, 'hlcc4'),
  },
};
