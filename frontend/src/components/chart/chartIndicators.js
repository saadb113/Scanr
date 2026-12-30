// Built-in chart indicator registry + series primitive helpers for Scanr Chart.
//
// Built-in chart indicators with fixed display parameters (e.g. Donchian 20,
// Volume Ratio guide 1.5). These are display defaults and may differ from a
// strategy's parameters/window, so values are not claimed to match bot
// decisions [CHART-13]. The forming candle is included in the last value.

import {
  emaSeries, smaSeries, rsiSeries, macdSeries, atrSeries, bollingerSeries,
  stochasticSeries, adxSeries, supertrendSeries, ichimokuSeries, vwapSeries,
  stochRsiSeries, cciSeries, williamsRSeries, mfiSeries, obvSeries, psarSeries,
  volumeRatioSeries, toLineData,
} from '../../utils/indicators';

export const DEFAULT_INDICATORS = ['ema20', 'ema50', 'volume'];

// Full catalogue shown in the chart's Indicators menu.
export const CHART_INDICATORS = [
  // ── Overlays ───────────────────────────────────────────────────────────────
  { id: 'ema20', label: 'EMA 20', short: 'EMA 20', group: 'Moving averages & overlays', color: '#5598ff' },
  { id: 'ema50', label: 'EMA 50', short: 'EMA 50', group: 'Moving averages & overlays', color: '#2b7fff' },
  { id: 'ema200', label: 'EMA 200', short: 'EMA 200', group: 'Moving averages & overlays', color: '#f472b6' },
  { id: 'sma20', label: 'SMA 20', short: 'SMA 20', group: 'Moving averages & overlays', color: '#f59e0b' },
  { id: 'sma50', label: 'SMA 50', short: 'SMA 50', group: 'Moving averages & overlays', color: '#a78bfa' },
  { id: 'bb', label: 'Bollinger Bands (20, 2)', short: 'BB 20 2', group: 'Moving averages & overlays', color: '#38bdf8' },
  { id: 'donchian', label: 'Donchian Channels (20)', short: 'DC 20', group: 'Moving averages & overlays', color: '#22d3ee' },
  { id: 'vwap', label: 'Rolling VWAP (20)', short: 'Rolling VWAP 20', group: 'Moving averages & overlays', color: '#f0b90b' },
  { id: 'supertrend', label: 'Supertrend (10, 3)', short: 'Supertrend', group: 'Moving averages & overlays', color: '#26a69a' },
  { id: 'ichimoku', label: 'Ichimoku Cloud (9, 26, 52)', short: 'Ichimoku', group: 'Moving averages & overlays', color: '#ef5350' },
  { id: 'psar', label: 'Parabolic SAR (0.02, 0.2)', short: 'PSAR', group: 'Moving averages & overlays', color: '#26a69a' },
  // ── Oscillators / own panes ────────────────────────────────────────────────
  { id: 'rsi', label: 'RSI (14)', short: 'RSI 14', group: 'Oscillators & volume', color: '#a78bfa' },
  { id: 'macd', label: 'MACD (12, 26, 9)', short: 'MACD 12 26 9', group: 'Oscillators & volume', color: '#2962ff' },
  { id: 'stoch', label: 'Stochastic (14, 3)', short: 'Stoch 14 3', group: 'Oscillators & volume', color: '#2962ff' },
  { id: 'stochrsi', label: 'Stochastic RSI (14, 14, 3, 3)', short: 'Stoch RSI', group: 'Oscillators & volume', color: '#2962ff' },
  { id: 'adx', label: 'ADX (14) with +DI / -DI', short: 'ADX 14', group: 'Oscillators & volume', color: '#f0f3fa' },
  { id: 'dmi', label: 'DMI (+DI / -DI, 14)', short: 'DMI 14', group: 'Oscillators & volume', color: '#26a69a' },
  { id: 'atr', label: 'ATR (14)', short: 'ATR 14', group: 'Oscillators & volume', color: '#f59e0b' },
  { id: 'cci', label: 'CCI (20)', short: 'CCI 20', group: 'Oscillators & volume', color: '#e2e8f0' },
  { id: 'willr', label: 'Williams %R (14)', short: 'Williams %R', group: 'Oscillators & volume', color: '#38bdf8' },
  { id: 'mfi', label: 'MFI (14)', short: 'MFI 14', group: 'Oscillators & volume', color: '#f472b6' },
  { id: 'obv', label: 'OBV + EMA (20)', short: 'OBV', group: 'Oscillators & volume', color: '#26a69a' },
  { id: 'volratio', label: 'Volume Ratio (20)', short: 'Vol ratio', group: 'Oscillators & volume', color: '#94a3b8' },
  { id: 'volume', label: 'Volume', short: 'Vol', group: 'Oscillators & volume', color: '#8a94a6', special: 'volume' },
];
export const CHART_INDICATOR_IDS = new Set(CHART_INDICATORS.map((i) => i.id));
export const CHART_INDICATOR_GROUPS = ['Moving averages & overlays', 'Oscillators & volume'];

// ── indicator builders ───────────────────────────────────────────────────────
// Each returns { pane, series:[{ kind:'line'|'hist', options, data }], guides?, range?, margins? }

const G = { teal: '#26a69a', red: '#ef5350', blue: '#2962ff', orange: '#ff9800' };
const solid = (color, extra = {}) => ({ color, lineWidth: 1, ...extra });
const dash = (color, extra = {}) => ({ color, lineWidth: 1, lineStyle: 2, ...extra });

function donchianValues(candles, period = 20) {
  // O(n) sliding-window extrema with monotonic deques [CHART-09].
  const n = candles.length;
  const upper = new Array(n).fill(null);
  const lower = new Array(n).fill(null);
  const mid = new Array(n).fill(null);
  const hiQ = []; const loQ = [];
  for (let i = 0; i < n; i += 1) {
    while (hiQ.length && candles[hiQ[hiQ.length - 1]].high <= candles[i].high) hiQ.pop();
    while (loQ.length && candles[loQ[loQ.length - 1]].low >= candles[i].low) loQ.pop();
    hiQ.push(i); loQ.push(i);
    if (hiQ[0] <= i - period) hiQ.shift();
    if (loQ[0] <= i - period) loQ.shift();
    if (i >= period - 1) {
      upper[i] = candles[hiQ[0]].high;
      lower[i] = candles[loQ[0]].low;
      mid[i] = (upper[i] + lower[i]) / 2;
    }
  }
  return { upper, mid, lower };
}

export function buildChartIndicator(id, candles) {
  if (!candles || !candles.length) return null;
  const closes = candles.map((c) => c.close);
  const last = closes.length - 1;
  switch (id) {
    case 'ema20':
      return { pane: false, series: [{ kind: 'line', options: solid('#5598ff'), data: toLineData(candles, emaSeries(closes, 20)) }] };
    case 'ema50':
      return { pane: false, series: [{ kind: 'line', options: solid('#2b7fff'), data: toLineData(candles, emaSeries(closes, 50)) }] };
    case 'ema200':
      return { pane: false, series: [{ kind: 'line', options: solid('#f472b6', { lineWidth: 2 }), data: toLineData(candles, emaSeries(closes, 200)) }] };
    case 'sma20':
      return { pane: false, series: [{ kind: 'line', options: solid('#f59e0b'), data: toLineData(candles, smaSeries(closes, 20)) }] };
    case 'sma50':
      return { pane: false, series: [{ kind: 'line', options: solid('#a78bfa'), data: toLineData(candles, smaSeries(closes, 50)) }] };
    case 'bb': {
      const b = bollingerSeries(closes, 20, 2);
      return {
        pane: false,
        series: [
          { kind: 'line', options: dash('#38bdf8'), data: toLineData(candles, b.upper) },
          { kind: 'line', options: solid('rgba(56,189,248,0.55)'), data: toLineData(candles, b.middle) },
          { kind: 'line', options: dash('#38bdf8'), data: toLineData(candles, b.lower) },
        ],
      };
    }
    case 'donchian': {
      const d = donchianValues(candles, 20);
      return {
        pane: false,
        series: [
          { kind: 'line', options: dash('#22d3ee'), data: toLineData(candles, d.upper) },
          { kind: 'line', options: solid('rgba(34,211,238,0.55)'), data: toLineData(candles, d.mid) },
          { kind: 'line', options: dash('#22d3ee'), data: toLineData(candles, d.lower) },
        ],
      };
    }
    case 'vwap':
      return { pane: false, series: [{ kind: 'line', options: solid('#f0b90b'), data: toLineData(candles, vwapSeries(candles, 20)) }] };
    case 'supertrend': {
      const st = supertrendSeries(candles, 10, 3);
      const data = [];
      for (let i = 0; i < st.line.length; i += 1) {
        if (st.line[i] == null) data.push({ time: candles[i].time });
        else data.push({ time: candles[i].time, value: st.line[i], color: st.direction[i] === 'bullish' ? G.teal : G.red });
      }
      return { pane: false, series: [{ kind: 'line', options: solid(G.teal, { lineWidth: 2 }), data }] };
    }
    case 'ichimoku': {
      const ic = ichimokuSeries(candles, 9, 26, 52);
      return {
        pane: false,
        series: [
          { kind: 'line', options: solid('#2962ff'), data: toLineData(candles, ic.tenkan) },
          { kind: 'line', options: solid('#ef5350'), data: toLineData(candles, ic.kijun) },
          { kind: 'line', options: solid('rgba(38,166,154,0.65)'), data: toLineData(candles, ic.senkouA) },
          { kind: 'line', options: solid('rgba(239,83,80,0.65)'), data: toLineData(candles, ic.senkouB) },
          { kind: 'line', options: solid('rgba(167,139,250,0.8)'), data: toLineData(candles, ic.chikou || []) },
        ],
      };
    }
    case 'psar': {
      const p = psarSeries(candles, 0.02, 0.2);
      const data = p.sar.map((v, i) => (v == null ? { time: candles[i].time } : { time: candles[i].time, value: v, color: p.trendUp[i] ? G.teal : G.red }));
      return {
        pane: false,
        series: [{ kind: 'line', options: { color: G.teal, lineWidth: 1, lineStyle: 2, pointMarkersVisible: true, pointMarkersRadius: 2.1 }, data }],
      };
    }
    case 'rsi':
      return {
        pane: true, range: { minValue: 0, maxValue: 100 }, guides: [70, 30], margins: { top: 0.1, bottom: 0.1 },
        series: [{ kind: 'line', options: solid('#a78bfa'), data: toLineData(candles, rsiSeries(closes, 14)) }],
      };
    case 'macd': {
      const m = macdSeries(closes, 12, 26, 9);
      const hist = m.hist.map((v, i) => (v == null ? { time: candles[i].time } : { time: candles[i].time, value: v, color: v >= 0 ? 'rgba(38,166,154,0.7)' : 'rgba(239,83,80,0.7)' }));
      return {
        pane: true, margins: { top: 0.12, bottom: 0.12 }, guides: [0],
        series: [
          { kind: 'hist', options: { color: G.teal, lastValueVisible: false }, data: hist },
          { kind: 'line', options: solid('#2962ff'), data: toLineData(candles, m.macd) },
          { kind: 'line', options: solid('#ff9800'), data: toLineData(candles, m.signal) },
        ],
      };
    }
    case 'stoch': {
      const s = stochasticSeries(candles, 14, 3);
      return {
        pane: true, range: { minValue: 0, maxValue: 100 }, guides: [80, 20], margins: { top: 0.1, bottom: 0.1 },
        series: [
          { kind: 'line', options: solid('#2962ff'), data: toLineData(candles, s.k) },
          { kind: 'line', options: solid('#ff9800'), data: toLineData(candles, s.d) },
        ],
      };
    }
    case 'stochrsi': {
      const s = stochRsiSeries(candles, 14, 14, 3, 3);
      return {
        pane: true, range: { minValue: 0, maxValue: 100 }, guides: [80, 20], margins: { top: 0.1, bottom: 0.1 },
        series: [
          { kind: 'line', options: solid('#2962ff'), data: toLineData(candles, s.k) },
          { kind: 'line', options: solid('#ff9800'), data: toLineData(candles, s.d) },
        ],
      };
    }
    case 'adx': {
      const a = adxSeries(candles, 14);
      return {
        pane: true, range: { minValue: 0, maxValue: 100 }, guides: [20], margins: { top: 0.1, bottom: 0.1 },
        series: [
          { kind: 'line', options: solid('#f0f3fa', { lineWidth: 2 }), data: toLineData(candles, a.adx) },
          { kind: 'line', options: solid(G.teal), data: toLineData(candles, a.plusDI) },
          { kind: 'line', options: solid(G.red), data: toLineData(candles, a.minusDI) },
        ],
      };
    }
    case 'dmi': {
      const a = adxSeries(candles, 14);
      return {
        pane: true, range: { minValue: 0, maxValue: 100 }, guides: [20], margins: { top: 0.1, bottom: 0.1 },
        series: [
          { kind: 'line', options: solid(G.teal, { lineWidth: 2 }), data: toLineData(candles, a.plusDI) },
          { kind: 'line', options: solid(G.red, { lineWidth: 2 }), data: toLineData(candles, a.minusDI) },
        ],
      };
    }
    case 'atr':
      return { pane: true, margins: { top: 0.14, bottom: 0.12 }, series: [{ kind: 'line', options: solid('#f59e0b'), data: toLineData(candles, atrSeries(candles, 14)) }] };
    case 'cci':
      return {
        pane: true, guides: [100, -100], margins: { top: 0.1, bottom: 0.1 },
        series: [{ kind: 'line', options: solid('#e2e8f0'), data: toLineData(candles, cciSeries(candles, 20)) }],
      };
    case 'willr':
      return {
        pane: true, range: { minValue: -100, maxValue: 0 }, guides: [-20, -80], margins: { top: 0.1, bottom: 0.1 },
        series: [{ kind: 'line', options: solid('#38bdf8'), data: toLineData(candles, williamsRSeries(candles, 14)) }],
      };
    case 'mfi':
      return {
        pane: true, range: { minValue: 0, maxValue: 100 }, guides: [80, 20], margins: { top: 0.1, bottom: 0.1 },
        series: [{ kind: 'line', options: solid('#f472b6'), data: toLineData(candles, mfiSeries(candles, 14)) }],
      };
    case 'obv': {
      const o = obvSeries(candles, 20);
      return {
        pane: true, margins: { top: 0.14, bottom: 0.12 },
        series: [
          { kind: 'line', options: solid(G.teal), data: toLineData(candles, o.obv) },
          { kind: 'line', options: solid(G.orange), data: toLineData(candles, o.ema) },
        ],
      };
    }
    case 'volratio':
      return {
        pane: true, guides: [1.5], margins: { top: 0.14, bottom: 0.12 },
        series: [{ kind: 'line', options: solid('#94a3b8'), data: toLineData(candles, volumeRatioSeries(candles, 20)) }],
      };
    default:
      return null;
  }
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
          const xs = timeScale.timeToCoordinate(z.startTime);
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
