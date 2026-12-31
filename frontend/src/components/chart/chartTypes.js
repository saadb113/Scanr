// Altrady chart types for the Scanr Terminal chart.
//
// Mirrors Altrady's Chart type menu (Bars, Candles, Hollow candles, Line,
// Line with markers, Step line, Area, HLC area, Baseline, Columns, High-low,
// Heikin Ashi, Volume footprint) and renders each one with the same rules as
// Altrady's own chart engine:
//   - candle_solid / ohlc / heikin_ashi: standard candles / OHLC bars / HA candles
//   - candle_up_stroke ("Hollow candles"): up bars are outlined only, down bars solid
//   - line / line_markers / step_line: close line (2px #3ea6ff), optional dots (r 3) or step joins
//   - area: close line + gradient fill (brand-subtle -> brand-subtler)
//   - hlc_area: high/close/low lines with green fill high→close and red fill close→low
//   - baseline: close line coloured green above / red below the pane mid-line with 20% fills
//   - column: close histogram columns from the pane bottom, coloured close vs previous close
//   - high_low: high-to-low vertical bars coloured close vs previous close
//   - footprint: listed like Altrady but unavailable without footprint data (disabled row)

import {
  AreaSeries, BarSeries, CandlestickSeries, LineSeries, LineType,
} from 'lightweight-charts';

// Altrady Charts dark-theme tokens captured from the live widget.
export const CT_COLORS = {
  up: '#089981',
  down: '#F23645',
  neutral: '#7a7a85',
  line: '#3ea6ff',
  areaTop: '#155dfc3d',
  areaBottom: '#155dfc29',
  upFill: 'rgba(55, 203, 149, 0.2)',
  downFill: 'rgba(241, 89, 89, 0.2)',
};

// value -> Altrady's chart type id. `group` controls the separator lines in the menu.
export const ALT_CHART_TYPES = [
  { value: 'ohlc', label: 'Bars', group: 0 },
  { value: 'candle_solid', label: 'Candles', group: 0 },
  { value: 'candle_up_stroke', label: 'Hollow candles', group: 0 },
  { value: 'line', label: 'Line', group: 1 },
  { value: 'line_markers', label: 'Line with markers', group: 1 },
  { value: 'step_line', label: 'Step line', group: 1 },
  { value: 'area', label: 'Area', group: 2 },
  { value: 'hlc_area', label: 'HLC area', group: 2 },
  { value: 'baseline', label: 'Baseline', group: 2 },
  { value: 'column', label: 'Columns', group: 3 },
  { value: 'high_low', label: 'High-low', group: 3 },
  { value: 'heikin_ashi', label: 'Heikin Ashi', group: 4 },
  { value: 'renko', label: 'Renko', group: 5, disabledReason: 'Renko needs a brick-size setting and time-independent axis this chart does not support yet — not silently drawn as line.' },
  { value: 'volume_candles', label: 'Volume candles', group: 5, disabledReason: 'Volume candles need per-bar volume scaling this chart feed does not provide yet.' },
  { value: 'footprint', label: 'Volume footprint', group: 5, disabledReason: 'Volume footprint needs bid/ask footprint data, which this chart feed does not provide.' },
];

export const CHART_TYPE_VALUES = ALT_CHART_TYPES.filter((t) => !t.disabledReason).map((t) => t.value);
export const DEFAULT_CHART_TYPE = 'candle_solid';
export const DEFAULT_CHART_FAVORITES = ['candle_solid'];
export const CHART_TYPE_LABEL = Object.fromEntries(ALT_CHART_TYPES.map((t) => [t.value, t.label]));
export const isChartType = (v) => CHART_TYPE_VALUES.includes(v);
export const isCustomChartType = (v) => ['hlc_area', 'baseline', 'column', 'high_low'].includes(v);

const num = (v) => Number.isFinite(Number(v));

// Single precision source for axis + legend (crypto auto).
export function precisionForPrice(price) {
  const px = Math.abs(Number(price)) || 0;
  if (px >= 1) return 2;
  if (px >= 0.1) return 4;
  if (px > 0) return Math.min(12, Math.max(5, -Math.floor(Math.log10(px)) + 3));
  return 2;
}
// Legend bar change vs PREVIOUS bar close (TV), first bar vs its open.
export function barChange(candles, candle) {
  if (!candle) return { diff: 0, pct: 0, base: null };
  const list = Array.isArray(candles) ? candles : [];
  const idx = list.findIndex((c) => c.time === candle.time);
  const prev = idx > 0 ? list[idx - 1] : null;
  const base = prev && Number.isFinite(Number(prev.close)) ? Number(prev.close) : Number(candle.open);
  const diff = Number(candle.close) - base;
  return { diff, pct: base ? (diff / base) * 100 : 0, base };
}
export function sanitizeScreenshotName(symbol, timeframe) {
  const clean = (v) => String(v || 'chart').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+|[.-]+$/g, '').replace(/\.{2,}/g, '.') || 'chart';
  return `${clean(symbol)}_${clean(timeframe)}.png`;
}
// Live-edge follow: if the visible range was at the live edge, shift it
// by the number of new bars so new bars don't drift off-screen.
export function followLiveEdgeRange(prevRange, prevCount, newCount) {
  if (!prevRange || !Number.isFinite(prevRange.from) || !Number.isFinite(prevRange.to)) return prevRange;
  const added = Math.max(0, (newCount || 0) - (prevCount || 0));
  if (!added) return prevRange;
  const atEdge = prevRange.to >= (prevCount || 0) - 1;
  return atEdge ? { from: prevRange.from + added, to: prevRange.to + added } : prevRange;
}
export function barCloseCountdown(nowSec, timeframeMinutes) {
  const span = Math.max(60, (Number(timeframeMinutes) || 5) * 60);
  const remain = span - (Math.floor(nowSec) % span);
  const m = Math.floor(remain / 60); const s = remain % 60;
  return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m}:${String(s).padStart(2, '0')}`;
}
// Body colours -> palette for every chart type (line/area/baseline/columns…)
export function paletteFromSettings(cs = {}) {
  const up = cs.upColor || CT_COLORS.up; const down = cs.downColor || CT_COLORS.down;
  return { ...CT_COLORS, up, down, line: up,
    upFill: hexAlpha(up, 0.2), downFill: hexAlpha(down, 0.2),
    areaTop: hexAlpha(up, 0.24), areaBottom: hexAlpha(up, 0.08) };
}
function hexAlpha(hex, a) {
  const m = String(hex || '').match(/^#([0-9a-f]{6})$/i);
  if (!m) return CT_COLORS.upFill;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

// Altrady's Heikin Ashi conversion:
//   haClose = (o + h + l + c) / 4
//   haOpen  = first bar ? (o + c) / 2 : (prevHaOpen + prevHaClose) / 2
//   haHigh  = max(h, haOpen, haClose); haLow = min(l, haOpen, haClose)
export function heikinAshi(candles) {
  const out = [];
  let prevOpen = null;
  let prevClose = null;
  for (const c of candles || []) {
    if (!c || !num(c.open) || !num(c.high) || !num(c.low) || !num(c.close)) continue;
    const o = Number(c.open); const h = Number(c.high); const l = Number(c.low); const cl = Number(c.close);
    const haClose = (o + h + l + cl) / 4;
    const haOpen = prevOpen == null ? (o + cl) / 2 : (prevOpen + prevClose) / 2;
    const haHigh = Math.max(h, haOpen, haClose);
    const haLow = Math.min(l, haOpen, haClose);
    out.push({ time: c.time, open: haOpen, high: haHigh, low: haLow, close: haClose });
    prevOpen = haOpen; prevClose = haClose;
  }
  return out;
}

// Price source for value chart types (Settings > Symbol > Price source).
export function priceSourceValue(candle, source = 'close') {
  if (!candle) return NaN;
  const o = Number(candle.open); const h = Number(candle.high);
  const l = Number(candle.low); const c = Number(candle.close);
  switch (source) {
    case 'open': return o;
    case 'high': return h;
    case 'low': return l;
    case 'hl2': return (h + l) / 2;
    case 'hlc3': return (h + l + c) / 3;
    case 'ohlc4': return (o + h + l + c) / 4;
    default: return c;
  }
}

// Series data for a chart type. Non-candle chart types plot the selected
// price source (close by default); candle/bar types always plot OHLC.
export function buildSeriesData(type, candles, priceSource = 'close') {
  const list = Array.isArray(candles) ? candles : [];
  const ohlc = (c) => ({ time: c.time, open: Number(c.open), high: Number(c.high), low: Number(c.low), close: Number(c.close) });
  const withPrev = (c, i) => {
    const prev = i > 0 ? list[i - 1] : null;
    return prev && num(prev.close) ? Number(prev.close) : Number(c.open);
  };
  switch (type) {
    case 'ohlc':
    case 'candle_solid':
    case 'candle_up_stroke':
      return list.map(ohlc);
    case 'heikin_ashi':
      return heikinAshi(list);
    case 'hlc_area':
    case 'high_low':
      return list.map((c, i) => ({ ...ohlc(c), pc: withPrev(c, i) }));
    case 'column':
      // Colour compares the SAME source as the plotted value.
      return list.map((c, i) => ({ time: c.time, value: priceSourceValue(c, priceSource),
        pc: i > 0 ? priceSourceValue(list[i - 1], priceSource) : Number(c.open) }));
    case 'baseline':
      return list.map((c) => ({ time: c.time, value: priceSourceValue(c, priceSource) }));
    case 'line':
    case 'line_markers':
    case 'step_line':
    case 'area':
    default:
      return list.map((c) => ({ time: c.time, value: priceSourceValue(c, priceSource) }));
  }
}

// The price drawn as the "last price" line / legend close for a chart type.
export function lastDisplayCandle(type, candles) {
  const list = Array.isArray(candles) ? candles : [];
  if (!list.length) return null;
  if (type === 'heikin_ashi') {
    const ha = heikinAshi(list);
    const last = ha[ha.length - 1];
    return last ? { ...last, volume: Number(list[list.length - 1].volume) || 0 } : null;
  }
  return list[list.length - 1];
}

// Custom pane view (lightweight-charts addCustomSeries) for the chart types
// the library does not ship: HLC area, Baseline, Columns and High-low.
// Rendering follows Altrady's canvas renderer (fills/lines clipped halves, etc.).
export function createAltPaneView(mode, palette = CT_COLORS) {
  const state = { bars: [], barSpacing: 6, palette };
  const paletteRef = () => state.palette;

  const drawHlcArea = (ctx, priceConverter) => {
    const hi = []; const cl = []; const lo = [];
    for (const b of state.bars) {
      const d = b.originalData;
      if (!d || !num(d.high) || !num(d.low) || !num(d.close)) continue;
      const yh = priceConverter(Number(d.high)); const yl = priceConverter(Number(d.low)); const yc = priceConverter(Number(d.close));
      if (![yh, yl, yc].every(Number.isFinite)) continue;
      hi.push({ x: b.x, y: yh }); cl.push({ x: b.x, y: yc }); lo.push({ x: b.x, y: yl });
    }
    if (cl.length < 2) return;
    const fillBetween = (a, b, color) => {
      ctx.beginPath(); ctx.moveTo(a[0].x, a[0].y);
      for (let i = 1; i < a.length; i += 1) ctx.lineTo(a[i].x, a[i].y);
      for (let i = b.length - 1; i >= 0; i -= 1) ctx.lineTo(b[i].x, b[i].y);
      ctx.closePath(); ctx.fillStyle = color; ctx.fill();
    };
    const stroke = (p, color, width) => {
      ctx.beginPath(); ctx.moveTo(p[0].x, p[0].y);
      for (let i = 1; i < p.length; i += 1) ctx.lineTo(p[i].x, p[i].y);
      ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.stroke();
    };
    fillBetween(hi, cl, paletteRef().upFill);
    fillBetween(cl, lo, paletteRef().downFill);
    stroke(hi, paletteRef().up, 1);
    stroke(lo, paletteRef().down, 1);
    stroke(cl, paletteRef().line, 1);
  };

  const drawHighLow = (ctx, priceConverter, H) => {
    const half = Math.max(0.5, state.barSpacing * 0.4);
    for (const b of state.bars) {
      const d = b.originalData;
      if (!d || !num(d.high) || !num(d.low)) continue;
      const yh = priceConverter(Number(d.high)); const yl = priceConverter(Number(d.low));
      if (![yh, yl].every(Number.isFinite)) continue;
      const close = Number(d.close); const prev = num(d.pc) ? Number(d.pc) : Number(d.open);
      const color = close > prev ? paletteRef().up : close < prev ? paletteRef().down : paletteRef().neutral;
      const top = Math.min(yh, yl); const h = Math.max(1, Math.abs(yl - yh));
      ctx.fillStyle = color;
      ctx.fillRect(b.x - half, top, half * 2, Math.min(h, H));
    }
  };

  const drawColumn = (ctx, priceConverter, H) => {
    const half = Math.max(0.5, state.barSpacing * 0.4);
    for (const b of state.bars) {
      const d = b.originalData;
      if (!d || !num(d.value)) continue;
      const y = priceConverter(Number(d.value));
      if (!Number.isFinite(y)) continue;
      const val = Number(d.value); const prev = num(d.pc) ? Number(d.pc) : val;
      const color = val > prev ? paletteRef().up : val < prev ? paletteRef().down : paletteRef().neutral;
      const yy = Math.max(0, Math.min(H, y));
      const top = Math.min(yy, H);
      ctx.fillStyle = color;
      ctx.fillRect(b.x - half, top, half * 2, Math.max(1, H - top));
    }
  };

  const drawBaseline = (ctx, priceConverter, W, H) => {
    const pts = [];
    for (const b of state.bars) {
      const d = b.originalData;
      const raw = d ? (d.value != null ? d.value : d.close) : null;
      if (!num(raw)) continue;
      const y = priceConverter(Number(raw));
      if (!Number.isFinite(y)) continue;
      pts.push({ x: b.x, y });
    }
    if (pts.length < 2) return;
    // Altrady's baseline sits at the 50% level of the visible price range = the pane's vertical middle.
    const baseY = H / 2;
    const half = (clipTop, fill, line) => {
      ctx.save();
      ctx.beginPath();
      if (clipTop) ctx.rect(0, 0, W, baseY); else ctx.rect(0, baseY, W, H - baseY);
      ctx.clip();
      // fill between the close line and the baseline inside this half of the pane
      ctx.beginPath(); ctx.moveTo(pts[0].x, baseY);
      for (const p of pts) ctx.lineTo(p.x, p.y);
      ctx.lineTo(pts[pts.length - 1].x, baseY); ctx.closePath();
      ctx.fillStyle = fill; ctx.fill();
      // close line inside this half
      ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.strokeStyle = line; ctx.lineWidth = 2; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.stroke();
      ctx.restore();
    };
    half(true, paletteRef().upFill, paletteRef().up);
    half(false, paletteRef().downFill, paletteRef().down);
  };

  const renderer = {
    draw(target, priceConverter) {
      if (!state.bars.length) return;
      target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
        const W = mediaSize.width; const H = mediaSize.height;
        ctx.save();
        if (mode === 'hlc_area') drawHlcArea(ctx, priceConverter);
        else if (mode === 'high_low') drawHighLow(ctx, priceConverter, H);
        else if (mode === 'column') drawColumn(ctx, priceConverter, H);
        else if (mode === 'baseline') drawBaseline(ctx, priceConverter, W, H);
        ctx.restore();
      });
    },
  };

  return {
    renderer: () => renderer,
    update(data) {
      state.bars = (data && data.bars) || [];
      state.barSpacing = (data && data.barSpacing) || 6;
    },
    priceValueBuilder(row) {
      if (!row) return [NaN];
      switch (mode) {
        case 'hlc_area':
        case 'high_low':
          return [Number(row.high), Number(row.low), Number(row.close)];
        case 'column':
        case 'baseline':
          return [Number(row.value != null ? row.value : row.close)];
        default:
          return [Number(row.close)];
      }
    },
    isWhitespace(data) {
      if (!data) return true;
      if (mode === 'column' || mode === 'baseline') return !num(data.value);
      if (mode === 'hlc_area' || mode === 'high_low') return !num(data.high) || !num(data.low) || !num(data.close);
      return !num(data.close);
    },
    defaultOptions() {
      return { color: paletteRef().line };
    },
    setPalette(next) { state.palette = next || CT_COLORS; },
  };
}

const COMMON = { priceLineVisible: false, lastValueVisible: false };

// Creates the main price series for a chart type on the given chart.
export function createMainSeries(chart, type, palette = CT_COLORS) {
  const P = palette || CT_COLORS;
  switch (type) {
    case 'ohlc':
      return chart.addSeries(BarSeries, {
        ...COMMON, upColor: P.up, downColor: P.down, thinBars: false, openVisible: true,
      });
    case 'candle_solid':
      return chart.addSeries(CandlestickSeries, {
        ...COMMON, upColor: P.up, downColor: P.down,
        borderUpColor: P.up, borderDownColor: P.down,
        wickUpColor: P.up, wickDownColor: P.down,
      });
    case 'candle_up_stroke':
      // Hollow up candles (outline only) + solid down candles, like Altrady's candle_up_stroke renderer.
      return chart.addSeries(CandlestickSeries, {
        ...COMMON, upColor: 'rgba(0, 0, 0, 0)', downColor: P.down,
        borderUpColor: P.up, borderDownColor: P.down,
        wickUpColor: P.up, wickDownColor: P.down,
      });
    case 'line':
      return chart.addSeries(LineSeries, {
        ...COMMON, color: P.line, lineWidth: 2, lineType: LineType.Simple,
        crosshairMarkerVisible: true, crosshairMarkerRadius: 3,
        crosshairMarkerBorderColor: '#0c0c0d', crosshairMarkerBackgroundColor: P.line,
      });
    case 'line_markers':
      return chart.addSeries(LineSeries, {
        ...COMMON, color: P.line, lineWidth: 2, lineType: LineType.Simple,
        pointMarkersVisible: true, pointMarkersRadius: 3,
        crosshairMarkerVisible: true, crosshairMarkerRadius: 3,
        crosshairMarkerBorderColor: '#0c0c0d', crosshairMarkerBackgroundColor: P.line,
      });
    case 'step_line':
      return chart.addSeries(LineSeries, {
        ...COMMON, color: P.line, lineWidth: 2, lineType: LineType.WithSteps,
        crosshairMarkerVisible: true, crosshairMarkerRadius: 3,
        crosshairMarkerBorderColor: '#0c0c0d', crosshairMarkerBackgroundColor: P.line,
      });
    case 'area':
      return chart.addSeries(AreaSeries, {
        ...COMMON, lineColor: P.line, lineWidth: 2, lineType: LineType.Simple,
        topColor: P.areaTop, bottomColor: P.areaBottom,
        crosshairMarkerVisible: true, crosshairMarkerRadius: 3,
        crosshairMarkerBorderColor: '#0c0c0d', crosshairMarkerBackgroundColor: P.line,
      });
    case 'hlc_area':
    case 'baseline':
    case 'column':
    case 'high_low':
      { const view = createAltPaneView(type, P);
        const ser = chart.addCustomSeries(view, { ...COMMON });
        ser.__setPalette = (next) => view.setPalette(next);
        return ser; }
    default:
      return chart.addSeries(CandlestickSeries, {
        ...COMMON, upColor: P.up, downColor: P.down,
        borderUpColor: P.up, borderDownColor: P.down,
        wickUpColor: P.up, wickDownColor: P.down,
      });
  }
}
