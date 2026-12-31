// Built-in chart indicator registry (Altrady/TradingView catalogue).
// Legacy ids (ema20, rsi, ...) keep their exact strategy-builder maths from
// utils/indicators.js; family modules add the rest of the Altrady list.
// Every def: {label, short, category, description, pane, inputs, compute}
// compute(candles, inputs) -> {series:[{key,label,color,data,kind?,width?,
// style?,colors?}], guides?, range?, margins?}; data aligned, null warmup.

import {
  emaSeries, smaSeries, rsiSeries, macdSeries, atrSeries, bollingerSeries,
  stochasticSeries, adxSeries, supertrendSeries, ichimokuSeries, vwapSeries,
  stochRsiSeries, cciSeries, williamsRSeries, mfiSeries, obvSeries, psarSeries,
  volumeRatioSeries,
} from '../../utils/indicators.js';
import { inp, S, sourceSeries, offsetSeries, highest, lowest, map2, sma as coreSma, stdev as coreStdev } from './indicatorCore.js';
import { INDICATORS_MA } from './indicatorsMA.js';
import { INDICATORS_OSC } from './indicatorsOsc.js';
import { INDICATORS_VOL } from './indicatorsVol.js';
import { INDICATORS_STD2 } from './indicatorsStd2.js';
import { INDICATORS_SMC } from './indicatorsSmc.js';
import { INDICATORS_PAT } from './indicatorsPat.js';

export const DEFAULT_INDICATORS = ['ema20', 'ema50', 'volume'];
const G = { teal: '#26a69a', red: '#ef5350', blue: '#2962ff', orange: '#ff9800' };
const closes = (c) => c.map((x) => x.close);
const maDef = (label, short, color, len, fn) => ({
  label, short, category: 'Moving Average', description: `${label} of source`, pane: false,
  inputs: [inp.length(len), inp.source(), inp.offset()],
  compute: (c, i) => ({ series: [S('ma', short, color, offsetSeries(fn(sourceSeries(c, i.source), i.length), i.offset))] }),
});

export const LEGACY_INDICATORS = {
  ema20: maDef('Exponential Moving Average (20)', 'EMA', '#5598ff', 20, emaSeries),
  ema50: maDef('Exponential Moving Average (50)', 'EMA', '#2b7fff', 50, emaSeries),
  ema200: maDef('Exponential Moving Average (200)', 'EMA', '#f472b6', 200, emaSeries),
  sma20: maDef('Simple Moving Average (20)', 'SMA', '#f59e0b', 20, smaSeries),
  sma50: maDef('Simple Moving Average (50)', 'SMA', '#a78bfa', 50, smaSeries),
  bb: {
    label: 'Bollinger Bands', short: 'BB', category: 'Volatility & Bands',
    description: 'Bollinger Bands: mean ± standard deviations', pane: false,
    inputs: [inp.length(20), inp.source(), inp.num('mult', 'StdDev', 2, { min: 0.1, max: 10, step: 0.1 }), inp.offset()],
    compute: (c, i) => {
      const b = bollingerSeries(sourceSeries(c, i.source), i.length, i.mult);
      return { series: [
        S('upper', 'Upper', '#2962ff', offsetSeries(b.upper, i.offset), { style: 'dashed' }),
        S('basis', 'Basis', '#ff9800', offsetSeries(b.middle, i.offset)),
        S('lower', 'Lower', '#2962ff', offsetSeries(b.lower, i.offset), { style: 'dashed' }),
      ] };
    },
  },
  donchian: {
    label: 'Donchian Channels', short: 'DC', category: 'Support & Resistance',
    description: 'Highest high / lowest low channel', pane: false,
    inputs: [inp.length(20), inp.offset()],
    compute: (c, i) => {
      const up = highest(c.map((x) => x.high), i.length);
      const lo = lowest(c.map((x) => x.low), i.length);
      const mid = map2(up, lo, (a, b) => (a + b) / 2);
      return { series: [
        S('upper', 'Upper', '#22d3ee', offsetSeries(up, i.offset), { style: 'dashed' }),
        S('basis', 'Basis', 'rgba(34,211,238,0.55)', offsetSeries(mid, i.offset)),
        S('lower', 'Lower', '#22d3ee', offsetSeries(lo, i.offset), { style: 'dashed' }),
      ] };
    },
  },
  vwap: {
    label: 'VWAP (Rolling)', short: 'VWAP', category: 'Volume & Order Flow',
    description: 'Rolling volume-weighted average price', pane: false,
    inputs: [inp.length(20)],
    compute: (c, i) => ({ series: [S('vwap', 'VWAP', '#f0b90b', vwapSeries(c, i.length))] }),
  },
  supertrend: {
    label: 'Supertrend', short: 'Supertrend', category: 'Trend',
    description: 'Supertrend trailing stop from ATR', pane: false,
    inputs: [inp.num('atrLength', 'ATR Length', 10, { min: 1, max: 200 }), inp.num('mult', 'Factor', 3, { min: 0.1, max: 20, step: 0.1 })],
    compute: (c, i) => {
      const st = supertrendSeries(c, i.atrLength, i.mult);
      return { series: [S('line', 'Supertrend', G.teal, st.line, { width: 2, colors: st.direction.map((d) => (d === 'bullish' ? G.teal : G.red)) })] };
    },
  },
  ichimoku: {
    label: 'Ichimoku Cloud', short: 'Ichimoku', category: 'Trend',
    description: 'Tenkan, Kijun and Senkou spans', pane: false,
    inputs: [inp.num('tenkan', 'Conversion Line Length', 9, { min: 1, max: 200 }),
      inp.num('kijun', 'Base Line Length', 26, { min: 1, max: 300 }),
      inp.num('senkou', 'Leading Span B Length', 52, { min: 1, max: 400 })],
    compute: (c, i) => {
      const ic = ichimokuSeries(c, i.tenkan, i.kijun, i.senkou);
      return { series: [
        S('tenkan', 'Conversion', G.blue, ic.tenkan), S('kijun', 'Base', G.red, ic.kijun),
        S('senkouA', 'Leading Span A', 'rgba(38,166,154,0.65)', ic.senkouA),
        S('senkouB', 'Leading Span B', 'rgba(239,83,80,0.65)', ic.senkouB),
      ] };
    },
  },
  psar: {
    label: 'Parabolic SAR', short: 'PSAR', category: 'Trend',
    description: 'Parabolic stop and reverse dots', pane: false,
    inputs: [inp.num('step', 'Start', 0.02, { min: 0.001, max: 1, step: 0.01 }),
      inp.num('increment', 'Increment', 0.02, { min: 0.001, max: 1, step: 0.01 }),
      inp.num('max', 'Maximum', 0.2, { min: 0.01, max: 2, step: 0.01 })],
    compute: (c, i) => {
      const p = psarSeries(c, i.step, i.max);
      return { series: [S('sar', 'SAR', G.teal, p.sar, { style: 'dotted', markers: true, colors: p.trendUp.map((u) => (u ? G.teal : G.red)) })] };
    },
  },
  rsi: {
    label: 'Relative Strength Index', short: 'RSI', category: 'Oscillators',
    description: 'Relative Strength Index', pane: true,
    inputs: [inp.length(14), inp.source(), inp.bool('showMa', 'Show MA', false),
      inp.num('maLength', 'MA Length', 14, { min: 1, max: 400 }),
      inp.bool('showBb', 'Show Bollinger Bands', false),
      inp.num('bbMult', 'BB StdDev', 2, { min: 0.1, max: 10, step: 0.1 })],
    compute: (c, i) => {
      const r = rsiSeries(sourceSeries(c, i.source), i.length);
      const series = [S('rsi', 'RSI', '#a78bfa', r)];
      if (i.showMa) series.push(S('ma', 'RSI MA', '#f7c948', coreSma(r, i.maLength)));
      if (i.showBb) {
        const basis = coreSma(r, i.maLength); const sd = coreStdev(r, i.maLength);
        series.push(S('bbUpper', 'BB Upper', '#2962ff', basis.map((v, k) => (v == null || sd[k] == null ? null : v + i.bbMult * sd[k])), { style: 'dashed' }));
        series.push(S('bbLower', 'BB Lower', '#2962ff', basis.map((v, k) => (v == null || sd[k] == null ? null : v - i.bbMult * sd[k])), { style: 'dashed' }));
      }
      return { range: { minValue: 0, maxValue: 100 }, guides: [70, 50, 30], series };
    },
  },
  macd: {
    label: 'MACD', short: 'MACD', category: 'Trend & Momentum',
    description: 'Moving Average Convergence Divergence', pane: true,
    inputs: [inp.num('fast', 'Fast Length', 12, { min: 1, max: 200 }), inp.num('slow', 'Slow Length', 26, { min: 1, max: 400 }),
      inp.num('signal', 'Signal Smoothing', 9, { min: 1, max: 200 }), inp.source()],
    compute: (c, i) => {
      const m = macdSeries(sourceSeries(c, i.source), i.fast, i.slow, i.signal);
      return { guides: [0], series: [
        S('hist', 'Histogram', G.teal, m.hist, { kind: 'hist', colors: m.hist.map((v) => (v == null ? null : v >= 0 ? 'rgba(38,166,154,0.7)' : 'rgba(239,83,80,0.7)')) }),
        S('macd', 'MACD', G.blue, m.macd), S('signal', 'Signal', G.orange, m.signal),
      ] };
    },
  },
  stoch: {
    label: 'Stochastic', short: 'Stoch', category: 'Oscillators',
    description: 'Stochastic %K / %D', pane: true,
    inputs: [inp.num('k', '%K Length', 14, { min: 1, max: 200 }), inp.num('d', '%D Length', 3, { min: 1, max: 100 })],
    compute: (c, i) => {
      const s = stochasticSeries(c, i.k, i.d);
      return { range: { minValue: 0, maxValue: 100 }, guides: [80, 20],
        series: [S('k', '%K', G.blue, s.k), S('d', '%D', G.orange, s.d)] };
    },
  },
  stochrsi: {
    label: 'Stochastic RSI', short: 'Stoch RSI', category: 'Oscillators',
    description: 'Stochastic RSI %K / %D', pane: true,
    inputs: [inp.num('rsiLength', 'RSI Length', 14, { min: 1, max: 200 }), inp.num('stochLength', 'Stochastic Length', 14, { min: 1, max: 200 }),
      inp.num('k', 'K Smoothing', 3, { min: 1, max: 100 }), inp.num('d', 'D Smoothing', 3, { min: 1, max: 100 }), inp.source()],
    compute: (c, i) => {
      const s = stochRsiSeries(c, i.rsiLength, i.stochLength, i.k, i.d);
      return { range: { minValue: 0, maxValue: 100 }, guides: [80, 20],
        series: [S('k', '%K', G.blue, s.k), S('d', '%D', G.orange, s.d)] };
    },
  },
  adx: {
    label: 'Average Directional Index', short: 'ADX', category: 'Trend & Momentum',
    description: 'ADX with +DI / -DI', pane: true, inputs: [inp.length(14)],
    compute: (c, i) => {
      const a = adxSeries(c, i.length);
      return { range: { minValue: 0, maxValue: 100 }, guides: [20], series: [
        S('adx', 'ADX', '#f0f3fa', a.adx, { width: 2 }), S('plus', '+DI', G.teal, a.plusDI), S('minus', '-DI', G.red, a.minusDI)] };
    },
  },
  dmi: {
    label: 'Directional Movement Index', short: 'DMI', category: 'Trend & Momentum',
    description: '+DI / -DI directional movement', pane: true, inputs: [inp.length(14)],
    compute: (c, i) => {
      const a = adxSeries(c, i.length);
      return { range: { minValue: 0, maxValue: 100 }, guides: [20], series: [
        S('plus', '+DI', G.teal, a.plusDI, { width: 2 }), S('minus', '-DI', G.red, a.minusDI, { width: 2 })] };
    },
  },
  atr: {
    label: 'Average True Range', short: 'ATR', category: 'Volatility',
    description: 'Average True Range', pane: true, inputs: [inp.length(14)],
    compute: (c, i) => ({ series: [S('atr', 'ATR', '#f59e0b', atrSeries(c, i.length))] }),
  },
  cci: {
    label: 'Commodity Channel Index', short: 'CCI', category: 'Oscillators',
    description: 'Commodity Channel Index', pane: true, inputs: [inp.length(20)],
    compute: (c, i) => ({ guides: [100, -100], series: [S('cci', 'CCI', '#e2e8f0', cciSeries(c, i.length))] }),
  },
  willr: {
    label: 'Williams %R', short: 'Williams %R', category: 'Oscillators',
    description: 'Williams %R momentum oscillator', pane: true, inputs: [inp.length(14)],
    compute: (c, i) => ({ range: { minValue: -100, maxValue: 0 }, guides: [-20, -80],
      series: [S('willr', '%R', '#38bdf8', williamsRSeries(c, i.length))] }),
  },
  mfi: {
    label: 'Money Flow Index', short: 'MFI', category: 'Volume & Order Flow',
    description: 'Volume-weighted RSI', pane: true, inputs: [inp.length(14)],
    compute: (c, i) => ({ range: { minValue: 0, maxValue: 100 }, guides: [80, 20],
      series: [S('mfi', 'MFI', '#f472b6', mfiSeries(c, i.length))] }),
  },
  obv: {
    label: 'On Balance Volume', short: 'OBV', category: 'Volume & Order Flow',
    description: 'On-Balance Volume with EMA', pane: true,
    inputs: [inp.num('emaLength', 'EMA Length', 20, { min: 1, max: 400 })],
    compute: (c, i) => {
      const o = obvSeries(c, i.emaLength);
      return { series: [S('obv', 'OBV', G.teal, o.obv), S('ema', 'EMA', G.orange, o.ema)] };
    },
  },
  volratio: {
    label: 'Volume Ratio', short: 'Vol Ratio', category: 'Volume',
    description: 'Volume versus its average', pane: true, inputs: [inp.length(20)],
    compute: (c, i) => ({ guides: [1.5], series: [S('ratio', 'Ratio', '#94a3b8', volumeRatioSeries(c, i.length))] }),
  },
  volume: {
    label: 'Volume', short: 'Volume', category: 'Volume',
    description: 'Traded volume per bar', pane: true, special: 'volume',
    inputs: [],
    compute: (c) => ({ series: [S('volume', 'Volume', '#8a94a6', c.map((x) => x.volume || 0), { kind: 'hist' })] }),
  },
};

export const INDICATOR_DEFS = { ...LEGACY_INDICATORS, ...INDICATORS_MA, ...INDICATORS_OSC, ...INDICATORS_VOL, ...INDICATORS_STD2, ...INDICATORS_SMC, ...INDICATORS_PAT };
export const CHART_INDICATORS = Object.entries(INDICATOR_DEFS).map(([id, d]) => ({
  id, label: d.label, short: d.short || d.label, group: d.category, category: d.category,
  description: d.description, pane: !!d.pane, special: d.special || null,
  color: d.color || '#2962ff',
}));
export const CHART_INDICATOR_IDS = new Set(CHART_INDICATORS.map((i) => i.id));
export const CHART_INDICATOR_GROUPS = [...new Set(CHART_INDICATORS.map((i) => i.category))];

// ── settings (inputs / style / visibility) ───────────────────────────────────
export const VISIBILITY_RANGES = [
  { key: 'minutes', label: 'Minutes' }, { key: 'hours', label: 'Hours' },
  { key: 'days', label: 'Days' }, { key: 'weeks', label: 'Weeks and above' },
];
export function defaultInputs(id) {
  const def = INDICATOR_DEFS[id];
  const out = {};
  for (const input of def?.inputs || []) out[input.key] = input.def;
  return out;
}
export function normalizeInputs(id, raw) {
  const def = INDICATOR_DEFS[id];
  const out = defaultInputs(id);
  if (!def || !raw || typeof raw !== 'object') return out;
  for (const input of def.inputs || []) {
    const v = raw[input.key];
    if (v == null) continue;
    if (input.type === 'bool') out[input.key] = v === true;
    else if (input.type === 'text') { if (typeof v === 'string' && v.trim()) out[input.key] = v.trim().slice(0, 32); }
    else if (input.type === 'select') { if ((input.options || []).includes(v)) out[input.key] = v; }
    else {
      const n = Number(v);
      if (!Number.isFinite(n)) continue;
      const lo = input.min ?? -1e9; const hi = input.max ?? 1e9;
      out[input.key] = Math.min(hi, Math.max(lo, input.step && input.step >= 1 ? Math.round(n) : n));
    }
  }
  return out;
}
const HEX_RE = /^#[0-9a-f]{6}$/i;
export function normalizeIndicatorSettings(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, v] of Object.entries(raw).slice(0, 120)) {
    if (!INDICATOR_DEFS[id] || !v || typeof v !== 'object') continue;
    const entry = { inputs: normalizeInputs(id, v.inputs), style: {}, visibility: {} };
    if (v.style && typeof v.style === 'object') {
      for (const [key, sv] of Object.entries(v.style).slice(0, 24)) {
        if (!sv || typeof sv !== 'object') continue;
        const st = {};
        if (HEX_RE.test(sv.color || '')) st.color = sv.color;
        if (Number.isFinite(Number(sv.width))) st.width = Math.min(4, Math.max(1, Math.round(Number(sv.width))));
        if (['solid', 'dashed', 'dotted'].includes(sv.style)) st.style = sv.style;
        if (typeof sv.visible === 'boolean') st.visible = sv.visible;
        if (Object.keys(st).length) entry.style[String(key).slice(0, 40)] = st;
      }
    }
    for (const r of VISIBILITY_RANGES) entry.visibility[r.key] = v.visibility?.[r.key] !== false;
    out[id] = entry;
  }
  return out;
}
export function indicatorSettingsFor(settings, id) {
  const s = settings?.[id];
  return {
    inputs: normalizeInputs(id, s?.inputs),
    style: s?.style || {},
    visibility: Object.fromEntries(VISIBILITY_RANGES.map((r) => [r.key, s?.visibility?.[r.key] !== false])),
  };
}
// Legend params like Altrady "MA 9 close 0 None 14 2": input values in order.
export function indicatorParamsLabel(id, settings) {
  const def = INDICATOR_DEFS[id];
  if (!def) return '';
  const inputs = normalizeInputs(id, settings?.[id]?.inputs ?? settings?.inputs);
  return (def.inputs || []).map((input) => {
    const v = inputs[input.key];
    return typeof v === 'boolean' ? (v ? 'On' : 'Off') : String(v);
  }).join(' ');
}
export function visibleOnTimeframeRange(visibility, timeframeMinutes) {
  const mins = Number(timeframeMinutes) || 0;
  const key = mins < 60 ? 'minutes' : mins < 1440 ? 'hours' : mins < 10080 ? 'days' : 'weeks';
  return visibility?.[key] !== false;
}

const LINE_STYLE = { solid: 0, dotted: 1, dashed: 2 };
export function buildChartIndicator(id, candles, settings, ctx = {}) {
  const def = INDICATOR_DEFS[id];
  if (!def || !candles?.length) return null;
  const cfg = indicatorSettingsFor(settings, id);
  let result;
  try { result = def.compute(candles, cfg.inputs, ctx); } catch { return null; }
  if (!result?.series?.length) return null;
  const series = result.series.map((s) => {
    const st = cfg.style[s.key] || {};
    const color = st.color || s.color;
    const data = (s.data || []).map((v, i) => {
      if (v == null || !Number.isFinite(v)) return { time: candles[i].time };
      const point = { time: candles[i].time, value: v };
      const pc = s.colors?.[i];
      if (pc && !st.color) point.color = pc;
      else if (s.kind === 'hist') point.color = color;
      return point;
    });
    return {
      key: s.key, label: s.label, kind: s.kind === 'hist' ? 'hist' : 'line',
      visible: st.visible !== false && s.visible !== false,
      options: {
        color, lineWidth: st.width || s.width || 1,
        lineStyle: LINE_STYLE[st.style || s.style] ?? 0,
        ...(s.markers ? { pointMarkersVisible: true, pointMarkersRadius: 2.1 } : {}),
        visible: st.visible !== false && s.visible !== false,
      },
      data,
    };
  });
  const guides = (result.guides || []).map((g) => (typeof g === 'number' ? g : g?.value)).filter(Number.isFinite);
  const range = Array.isArray(result.range)
    ? { minValue: result.range[0], maxValue: result.range[1] } : (result.range || null);
  return {
    pane: !!def.pane, series, guides: guides.length ? guides : null,
    range, margins: result.margins || (range ? { top: 0.06, bottom: 0.06 } : { top: 0.12, bottom: 0.12 }),
    inputs: cfg.inputs,
  };
}

// ── shared maths/helpers (also used by custom indicators) ────────────────────

export function numericRange(values) {
  let min = Infinity;
  let max = -Infinity;
  for (const raw of values || []) {
    const v = Number(raw);
    if (Number.isFinite(v)) { if (v < min) min = v; if (v > max) max = v; }
  }
  return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : null;
}

export function candlePriceRange(candles) {
  let min = Infinity;
  let max = -Infinity;
  for (const c of candles || []) {
    if (Number.isFinite(c.low) && c.low < min) min = c.low;
    if (Number.isFinite(c.high) && c.high > max) max = c.high;
  }
  return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : null;
}

export function overlapsPriceRange(values, price) {
  if (!values || !price) return true;
  const pad = Math.max(1e-9, (price.max - price.min) * 0.02);
  return values.max >= price.min - pad && values.min <= price.max + pad;
}

export function withAlpha(hex, alpha) {
  const m = String(hex || '').trim().match(/^#([0-9a-f]{6})$/i);
  if (!m) return hex;
  const int = parseInt(m[1], 16);
  return `rgba(${(int >> 16) & 255}, ${(int >> 8) & 255}, ${int & 255}, ${alpha})`;
}

// Smart Money Concepts zones (FVG / Order Blocks) as a lightweight-charts series
// primitive on the candle pane.
export function createZonePrimitive(zones, lastTime) {
  let series = null;
  let chartApi = null;
  let requestUpdate = null;
  const list = Array.isArray(zones) ? zones : [];

  const renderer = {
    draw: (target) => {
      if (!series || !chartApi) return;
      target.useBitmapCoordinateSpace((scope) => {
        const ctx = scope.context;
        if (!ctx) return;
        const hr = scope.horizontalPixelRatio;
        const vr = scope.verticalPixelRatio;
        const timeScale = chartApi.timeScale();
        const paneWidth = timeScale.width();
        const bitmapWidth = scope.bitmapSize?.width ?? paneWidth * hr;
        for (const z of list) {
          if (!z) continue;
          const xs = timeScale.timeToCoordinate((z.createdTime ?? z.startTime));
          const endTime = z.mitigatedAtTime ?? z.expiredAtTime ?? lastTime;
          const xe = endTime != null ? timeScale.timeToCoordinate(endTime) : null;
          const yT = series.priceToCoordinate(z.topPrice);
          const yB = series.priceToCoordinate(z.bottomPrice);
          if (xs == null || yT == null || yB == null) continue;
          const x1 = Math.max(0, xs * hr);
          const x2 = Math.min(bitmapWidth, (xe == null ? paneWidth : xe) * hr);
          if (x2 <= x1 + 1) continue;
          const y1 = Math.min(yT, yB) * vr;
          const y2 = Math.max(yT, yB) * vr;
          const dead = z.status !== 'active';
          const stroke = z.direction === 'bearish' ? '#f43f5e' : '#22c55e';
          ctx.save();
          ctx.fillStyle = stroke;
          ctx.globalAlpha = dead ? 0.07 : 0.16;
          ctx.fillRect(x1, y1, x2 - x1, y2 - y1);
          ctx.globalAlpha = dead ? 0.4 : 0.8;
          ctx.strokeStyle = stroke;
          ctx.lineWidth = Math.max(1, Math.round(hr));
          ctx.setLineDash(dead ? [4 * hr, 3 * hr] : []);
          ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
          ctx.setLineDash([]);
          if (!dead && (x2 - x1) > 30 * hr && (y2 - y1) > 14 * vr) {
            ctx.globalAlpha = 0.95;
            ctx.fillStyle = stroke;
            ctx.font = `700 ${Math.round(10 * hr)}px Inter, system-ui, sans-serif`;
            ctx.textBaseline = 'top';
            ctx.fillText(z.kind === 'ob' ? 'OB' : 'FVG', x1 + 4 * hr, y1 + 3 * vr);
          }
          ctx.restore();
        }
      });
    },
  };
  const paneView = { zOrder: () => 'normal', renderer: () => renderer };
  const views = [paneView];
  return {
    attached(param) {
      series = param.series;
      chartApi = param.chart;
      requestUpdate = param.requestUpdate;
      if (typeof requestUpdate === 'function') requestUpdate();
    },
    detached() { series = null; chartApi = null; requestUpdate = null; },
    updateAllViews() { /* static rectangles, redrawn from the current data */ },
    paneViews() { return views; },
  };
}
