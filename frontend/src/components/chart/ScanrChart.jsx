// Scanr Chart — the pro chart module used on the Terminal.
//
// Pixel-matched to Altrady's chart window (Altrady Charts):
//   - Chart top bar: toggle drawing toolbar, symbol, compare, quick timeframes
//     + more, chart type, Indicators, undo / redo, templates,
//     replay, layout, full screen, screenshot. 40px tall, #0c0c0d, 1px #303036
//     bottom border, Roboto 12/14px.
//   - Left drawing rail (49px): Altrady tool groups (Cursor, Trend line, Gann &
//     Fibonacci, Patterns, Forecasting & measurement, Geometric shapes,
//     Annotations, Emoji), Measure, Zoom In, Magnet, Lock, Hide, Delete All and
//     the pinned bottom tools — each 32px icon button with a 12px flyout caret.
//   - Chart legend top-left: 16px symbol • interval • exchange, 12px o/h/l/c +
//     change + volume, then 22px indicator rows (name + params + coloured
//     values) and the collapse pill.
//   - Plot: #0c0c0d, #24292f grid, #8b8d92 axis text, #37cb95 / #f15959
//     candles, #faaf31 dashed last-price line with amber axis tag, pane
//     controls (top right) and A / L price-scale controls (bottom right).
//   - Bottom bar (38px): 1D 5D 1M 3M 6M YTD 1Y 5Y All, Go to date, price scale
//     settings and the UTC clock.
//   - Every Strategy Builder indicator (24 built-ins + Indicator Builder's
//     custom indicators), drawings per user/symbol/timeframe, prefs, SL/TP
//     drag rows, live polling and automatic history up to 20,000 candles.

import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  createChart, CandlestickSeries, HistogramSeries, LineSeries,
  ColorType, CrosshairMode, LineStyle, PriceScaleMode, TrackingModeExitMode, createSeriesMarkers,
} from 'lightweight-charts';
import { api } from '../../api/client';
import {
  CHART_TIMEFRAMES, timeframeSpec, mergeCandleSets,
  INITIAL_HISTORY, OLDER_PAGE, MAX_HISTORY,
} from './chartData';
import { resolveChartFeed } from './chartFeed';
import { liveLoaders } from './liveChartFeed';
import { chartIdentityKey, createGenerationGuard } from './chartIdentity';
import { clampDragLevel, pnlAtPrice } from '../../utils/chartProtection';
import {
  CHART_INDICATORS, CHART_INDICATOR_IDS, DEFAULT_INDICATORS,
  buildChartIndicator, withAlpha, createZonePrimitive, numericRange, candlePriceRange, overlapsPriceRange,
  INDICATOR_DEFS, normalizeIndicatorSettings, indicatorSettingsFor, indicatorParamsLabel,
  visibleOnTimeframeRange, VISIBILITY_RANGES,
} from './chartIndicators';
import useDrawingLayer from './useDrawingLayer';
import { ALT_DRAW_GROUPS, TOOL_SPECS, EMOJI_CATEGORIES, isCursorTool } from './drawingTemplates';
import {
  toolCapabilities, TEXT_SIZES, LINE_WIDTHS, swatchGrid, hexToHsv, hsvToHex,
  defaultFibLevels, defaultLevelsFor, normalizeFibLevels, TEMPLATE_FIELDS, DRAWING_DEFAULT_COLOR,
  TEXT_DEFAULT_COLOR, VWAP_SOURCES, positionSizing, isFibType, isChannelType, isTextType, COORD_ROW_CAP,
} from './drawingGeometry.js';
import ChartIcon, { AdcIcon, ToolIcon, ChartTypeIcon } from './ChartIcons';
import ChartTypeMenu from './ChartTypeMenu';
import { intersectBounds, shiftIntoBounds, placeOverlay } from './overlayPosition.js';
import {
  normalizeTimezone, timezoneLabel, timezoneShortLabel, timezoneOptions,
  formatChartTime, formatChartDateTime, formatTickMark,
} from './chartTime.js';
import {
  buildSeriesData, createMainSeries, lastDisplayCandle, ALT_CHART_TYPES,
  isChartType, DEFAULT_CHART_TYPE, DEFAULT_CHART_FAVORITES,
  precisionForPrice, barChange, sanitizeScreenshotName, followLiveEdgeRange,
  barCloseCountdown, paletteFromSettings,
} from './chartTypes';
import {
  loadIndicatorFavorites, saveIndicatorFavorites, toggleIndicatorFavorite as toggleFavoriteId,
  normalizeIndicatorFavorites,
} from './indicatorCatalog.js';
import IndicatorSheet from './IndicatorSheet.jsx';
import DrawingToolsSheet from './DrawingToolsSheet.jsx';
import {
  CHART_SETTINGS_DEFAULTS, normalizeChartSettings, effectiveChartSettings,
  formatPriceWithPrecision, SETTINGS_NAV, searchSettingsPages, settingsFieldMatches,
  createSettingsDraft, restoreDefaultsDraft, applySettingsDraft,
  loadSettingsTemplates, saveSettingsTemplate, draftFromTemplate, PRECISION_OPTIONS,
} from './chartSettings.js';
import { valueAtTime, legendRowsAtTime, formatAxisLevel, clampLabelTop } from './crosshairLegend.js';
import {
  normalizePaneHeights, capturePaneHeights, paneTops,
  paneStretchFactors, separatorIndexAtY, paneLabelTop, shouldApplyServerPrefs,
  scaleControlsAnchor, reconcilePaneBoxes,
} from './paneLayout.js';
import { alertDirection, alertCrossed, alertMovePayload, formatCopyPrice, suggestedBracketPrice, normalizeAlertSymbol } from './priceAlerts.js';
import { useConfirm } from '../ConfirmDialog';
import './ScanrChart.css';

const LW_LINE_STYLE = { solid: LineStyle.Solid, dashed: LineStyle.Dashed, dotted: LineStyle.Dotted };
const HEX_RE = /^#[0-9a-f]{6}$/i;
const PREFS_KEY = 'scanr-chart-prefs';

// Altrady Charts dark-theme tokens (from the live chart's computed CSS variables).
// TradingView/Altrady dark tokens: #131722 panels, #2a2e39 borders,
// #2962FF accent, #089981/#F23645 candles.
const ADC = {
  bg: '#131722',
  border: '#2a2e39',
  border2: '#1e222d',
  text: '#d1d4dc',
  text2: '#b2b5be',
  text3: '#787b86',
  disabled: '#5d606b',
  up: '#089981',
  down: '#F23645',
  positive: '#089981',
  negative: '#F23645',
  last: '#faaf31',
  grid: '#1e222d',
  axisText: '#787b86',
  crosshair: '#758696',
  hover: '#2a2e39',
  active: '#363c4e',
  brand: '#2962FF',
};
const FONT = "Roboto, -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";

// Drawing colour palette (Altrady drawing / series colours) + line widths.
const DRAW_TOOLS = [
  { id: 'cursor', label: 'Cross', hint: 'Click a drawing to select it · drag to move · Delete removes it' },
  { id: 'trend', label: 'Trend Line', hint: 'Trend Line · click two points (or click-drag)' },
  { id: 'fib', label: 'Fib Retracement', hint: 'Fib Retracement · click the swing start then the swing end' },
  { id: 'ray', label: 'Ray', hint: 'Ray · click the start then a point in the direction it extends' },
  { id: 'brush', label: 'Brush', hint: 'Brush · click-drag to draw freehand' },
  { id: 'rect', label: 'Rectangle', hint: 'Rectangle · click two corners (or click-drag)' },
  { id: 'hline', label: 'Horizontal Line', hint: 'Horizontal Line · click a price level' },
  { id: 'vline', label: 'Vertical Line', hint: 'Vertical Line · click a time' },
  { id: 'text', label: 'Text', hint: 'Text · click where you want the note' },
  { id: 'measure', label: 'Measure', hint: 'Measure · drag between two points to see change, % and bars' },
];

const CHART_RANGES = [
  { key: '1D', label: '1D', seconds: 86400 },
  { key: '5D', label: '5D', seconds: 5 * 86400 },
  { key: '1M', label: '1M', seconds: 30 * 86400 },
  { key: '3M', label: '3M', seconds: 90 * 86400 },
  { key: '6M', label: '6M', seconds: 180 * 86400 },
  { key: 'YTD', label: 'YTD', seconds: null },
  { key: '1Y', label: '1Y', seconds: 365 * 86400 },
  { key: '5Y', label: '5Y', seconds: 5 * 365 * 86400 },
  { key: 'ALL', label: 'All', seconds: null },
];
const DEFAULT_TF_FAVORITES = ['1m', '5m', '15m', '1h', '4h', '1d'];
// Timeframe sheet sections (Altrady groups its timeframe dropdown; Scanr lists the intervals its feed supports).
const TF_SECTIONS = [
  { id: 'minutes', title: 'Minutes', labels: ['1m', '3m', '5m', '15m', '30m'] },
  { id: 'hours', title: 'Hours', labels: ['1h', '2h', '4h'] },
  { id: 'days', title: 'Days', labels: ['1d', '1w'] },
];
// Volume MA(20) points for the volume overlay (Altrady shows MA20 line).
function volumeMaPoints(list) {
  const out = [];
  let sum = 0;
  for (let i = 0; i < list.length; i += 1) {
    sum += Number(list[i].volume) || 0;
    if (i >= 20) sum -= Number(list[i - 20].volume) || 0;
    if (i >= 19) out.push({ time: list[i].time, value: sum / 20 });
  }
  return out;
}

function normalizeTfFavorites(list) {
  const allowed = new Set(CHART_TIMEFRAMES.map((t) => t.label));
  return [...new Set((Array.isArray(list) ? list : []).filter((l) => allowed.has(l)))].slice(0, 12);
}

const clampNum = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function readLocalPrefs() {
  try { return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') || {}; } catch { return {}; }
}

function fmtSmartPrice(value, isForex, fxPrecision) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '-';
  if (isForex) return n.toFixed(fxPrecision);
  // Same precision source as the axis (precisionForPrice).
  const dec = precisionForPrice(n);
  return n.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}

// Altrady-style compact volume ("6.21 K", "125.05 M", "1.20 B").
function fmtCompactVol(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${(n / 1e9).toFixed(2)} B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(2)} M`;
  if (abs >= 1e3) return `${(n / 1e3).toFixed(2)} K`;
  return abs >= 100 ? n.toFixed(0) : n.toFixed(2);
}

// Indicator readout formatting for the legend rows.
function fmtIndValue(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  const dec = abs >= 1000 ? 2 : abs >= 1 ? 2 : abs >= 0.01 ? 4 : 6;
  return n.toLocaleString('en-US', { minimumFractionDigits: Math.min(2, dec), maximumFractionDigits: dec });
}

// "EMA 20" -> { name: "EMA", params: "20" }, "BB 20 2" -> { name: "BB", params: "20 2" }
function legendNameParts(reg) {
  const short = reg.short || reg.label || reg.id;
  const idx = short.indexOf(' ');
  return idx < 0 ? { name: short, params: '' } : { name: short.slice(0, idx), params: short.slice(idx + 1) };
}

function timeToUnix(t) {
  if (typeof t === 'number') return t;
  if (t && typeof t === 'object' && t.year != null) {
    return Math.floor(Date.UTC(t.year, (t.month || 1) - 1, t.day || 1) / 1000);
  }
  return null;
}

// Binary search: index of the candle closest to unix time t (-1 when empty).
function findNearestIndex(candles, t) {
  if (!candles?.length) return -1;
  let lo = 0; let hi = candles.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (candles[mid].time < t) lo = mid + 1; else hi = mid;
  }
  return lo;
}

function fmtDateInput(ts) {
  if (!ts) return '';
  const d = new Date(ts * 1000);
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${d.getUTCFullYear()}-${mm}-${dd}`;
}

// Favourite star used in the timeframe dropdown rows (same glyph as the chart-type menu).
function StarGlyph({ filled }) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3.5l2.6 5.3 5.9.85-4.25 4.15 1 5.85L12 16.9l-5.25 2.75 1-5.85L3.5 9.65l5.9-.85z" />
    </svg>
  );
}


// ── shared colour picker (floating toolbar / rail / settings) ───────────────
// 10x8 swatch grid + recent colours + "Add colour" custom panel with an SV
// square, hue slider, hex input and opacity slider.
function ColorPicker({ value, onChange, opacity = null, onOpacity = null, recent = [], onRecent = null, label = 'Colour' }) {
  const [customOpen, setCustomOpen] = useState(false);
  const [hsv, setHsv] = useState(() => hexToHsv(value));
  const [hexText, setHexText] = useState(value || '');
  useEffect(() => { setHsv(hexToHsv(value)); setHexText(value || ''); }, [value]);
  const pick = (c) => { onChange(c); if (onRecent) onRecent(c); };
  const applyHsv = (next) => { setHsv(next); pick(hsvToHex(next.h, next.s, next.v)); };
  const svFromEvent = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const sv = {
      ...hsv,
      s: Math.round(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * 100),
      v: Math.round((1 - Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))) * 100),
    };
    applyHsv(sv);
  };
  return (
    <div className="sc-color-picker" role="dialog" aria-label={label}>
      <div className="sc-swatch-grid" role="listbox" aria-label={`${label} swatches`}>
        {swatchGrid().flat().map((c) => (
          <button
            key={c} type="button" role="option" aria-selected={String(value).toLowerCase() === c}
            className={`sc-swatch-cell${String(value).toLowerCase() === c ? ' active' : ''}`}
            style={{ background: c }} title={c} aria-label={`${label} ${c}`}
            onClick={() => pick(c)}
          />
        ))}
      </div>
      {recent.length > 0 && (
        <>
          <span className="sc-palette-label">Recent</span>
          <div className="sc-recent-row">
            {recent.slice(0, 10).map((c) => (
              <button key={c} type="button" className={`sc-swatch-cell${String(value).toLowerCase() === String(c).toLowerCase() ? ' active' : ''}`}
                style={{ background: c }} title={c} aria-label={`Recent colour ${c}`} onClick={() => pick(c)} />
            ))}
          </div>
        </>
      )}
      <button type="button" className="sc-add-colour" aria-expanded={customOpen} onClick={() => setCustomOpen((v) => !v)}>
        {customOpen ? 'Hide custom colour' : '+ Add colour'}
      </button>
      {customOpen && (
        <div className="sc-custom-colour">
          <div
            className="sc-sv-square" role="slider" aria-label="Saturation and brightness"
            aria-valuetext={`Saturation ${hsv.s}%, brightness ${hsv.v}%`}
            style={{ background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${hsv.h}, 100%, 50%))` }}
            onPointerDown={(e) => { e.currentTarget.setPointerCapture?.(e.pointerId); svFromEvent(e); }}
            onPointerMove={(e) => { if (e.buttons) svFromEvent(e); }}
          >
            <span className="sc-sv-marker" style={{ left: `${hsv.s}%`, top: `${100 - hsv.v}%` }} />
          </div>
          <input type="range" className="sc-hue-slider" min="0" max="360" value={hsv.h} aria-label="Hue"
            onChange={(e) => applyHsv({ ...hsv, h: Number(e.target.value) })} />
          <label className="sc-hex-row"><span>Hex</span>
            <input type="text" value={hexText} aria-label="Hex colour" spellCheck={false}
              onChange={(e) => { setHexText(e.target.value); if (HEX_RE.test(e.target.value)) pick(e.target.value); }} />
          </label>
        </div>
      )}
      {onOpacity && (
        <label className="sc-opacity-row">
          <span>Opacity</span>
          <input type="range" min="0" max="100" value={Math.round((opacity ?? 1) * 100)}
            aria-label={`${label} opacity`} onChange={(e) => onOpacity(Number(e.target.value) / 100)} />
          <span>{Math.round((opacity ?? 1) * 100)}%</span>
        </label>
      )}
    </div>
  );
}

const migrateDrawColor = (prefs) => {
  const c = prefs?.drawColor;
  if (!HEX_RE.test(c || '')) return DRAWING_DEFAULT_COLOR;
  // One-time migration: the old default #2962FF becomes #1677FF; a colour
  // the user picks after migration (flag set) is never rewritten.
  if (c.toLowerCase() === '#2962ff' && !prefs.drawColorMigrated) return DRAWING_DEFAULT_COLOR;
  return c;
};

// Perf: the 1s clock/countdown lives in its own tiny component so ticking
// it no longer re-renders the whole chart tree every second.
function ChartClock({ tzMode, timeFormat, timeframeMinutes }) {
  const [tick, setTick] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = setInterval(() => setTick(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, []);
  const clock = formatChartTime(tick, { timezone: tzMode, timeFormat: timeFormat === 'HH:mm' ? 'HH:mm:ss' : timeFormat === 'hh:mm A' ? 'hh:mm:ss A' : timeFormat });
  return (
    <span className="sc-tz-inner">
      <span className="sc-tz-clock">{clock}</span>
      <span className="sc-bar-countdown" title="Time to bar close">-{barCloseCountdown(tick, timeframeMinutes)}</span>
      <span className="sc-tz-city">{timezoneShortLabel(tzMode)}</span>
    </span>
  );
}

function ScanrChart({
  symbol,
  // Reusable-chart data feed (chartFeed.js): live/static/replay/custom.
  // Legacy exchange/category/testnet/staticCandles props still work and are
  // normalised into an equivalent feed when `feed` is not passed.
  feed = null,
  exchange: legacyExchange = 'bybit',
  category: legacyCategory = 'linear',
  testnet: legacyTestnet = false,
  position = null,
  onUpdateProtection = null,
  onClosePosition = null,
  onProtectionNotice = null,
  gridOverlay = null,
  onGridLevelChange = null,
  pickPrice = false,
  onPickPrice = null,
  forcedTimeframe = null,
  // Optional: caller owns the timeframe (replay/backtest) — toolbar picks
  // request a change instead of being locked to forcedTimeframe.
  onTimeframeRequest = null,
  // Legacy static mode (prefer createStaticFeed/createReplayFeed): caller
  // supplies the exact candle window; the chart never fetches/polls.
  staticCandles: legacyStaticCandles = null,
  chartMarkers = null,
  chartPriceLines = null,
  chartVisibleRange = null,
  // null = derive from feed capabilities (alerts only on live feeds).
  disablePriceAlerts: disablePriceAlertsProp = null,
  drawingsScope: legacyDrawingsScope = '',
}) {
  const feedDesc = resolveChartFeed({
    feed, staticCandles: legacyStaticCandles,
    exchange: legacyExchange, category: legacyCategory, testnet: legacyTestnet,
    drawingsScope: legacyDrawingsScope,
  }, liveLoaders);
  const { exchange, category, testnet, drawingsScope } = feedDesc;
  const staticCandles = feedDesc.candles;
  const isStatic = Array.isArray(staticCandles);
  const disablePriceAlerts = disablePriceAlertsProp ?? !feedDesc.capabilities.alerts;
  // Loaders via ref: callers may rebuild the feed object each render; load
  // effects key on feedDesc.key (type+venue), never object identity.
  const feedRef = useRef(feedDesc);
  feedRef.current = feedDesc;
  const rootRef = useRef(null);
  const containerRef = useRef(null);
  const stageRef = useRef(null);
  const sideRef = useRef(null);
  const svgRef = useRef(null);
  // Bounds every overlay must stay inside: chart window ∩ viewport.
  const overlayBounds = useCallback(() => {
    const root = rootRef.current?.getBoundingClientRect();
    const viewport = { left: 0, top: 0, width: window.innerWidth || 0, height: window.innerHeight || 0 };
    return root ? intersectBounds(root, viewport) : intersectBounds(viewport, viewport);
  }, []);
  // Ref callback for popups/menus/flyouts: measures the rendered element and
  // shifts (CSS `translate`, independent of any transform) + caps its size
  // with internal scroll so it never leaves the chart window. Re-runs when
  // the element or chart resizes (e.g. colour picker expanding).
  const overlayRef = useCallback((el) => {
    if (!el || typeof window === 'undefined') return undefined;
    let raf = 0;
    let applying = false;
    let lastSig = '';
    const apply = (force = false) => {
      if (applying || !el.isConnected) return;
      // Bounds must match the clipping ancestor: overlays inside the
      // stage are clipped by its overflow:hidden, so clamping them to
      // the whole chart root (top/bottom bars included) still let them
      // hang below the stage edge and get cut off.
      const stage = el.closest ? el.closest('.sc-stage') : null;
      const bounds = stage
        ? intersectBounds(stage.getBoundingClientRect(), { left: 0, top: 0, width: window.innerWidth || 0, height: window.innerHeight || 0 })
        : overlayBounds();
      // Scroll/resize only matter when the chart window actually moved;
      // skipping no-ops avoids disturbing the overlay's own scroll position.
      const sig = [bounds.left, bounds.top, bounds.width, bounds.height].join('|');
      if (!force && sig === lastSig) return;
      lastSig = sig;
      applying = true;
      try {
        el.style.translate = '';
        el.style.maxWidth = '';
        el.style.maxHeight = '';
        const rect = el.getBoundingClientRect();
        if (!rect.width && !rect.height) return;
        const shift = shiftIntoBounds(rect, bounds, 6);
        if (shift.overflowX) { el.style.maxWidth = `${shift.maxWidth}px`; el.style.minWidth = '0px'; }
        if (shift.overflowY) { el.style.maxHeight = `${shift.maxHeight}px`; el.style.overflowY = 'auto'; }
        if (shift.dx || shift.dy) el.style.translate = `${Math.round(shift.dx)}px ${Math.round(shift.dy)}px`;
      } finally { applying = false; }
    };
    raf = window.requestAnimationFrame(() => apply(true));
    let ro = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => { window.cancelAnimationFrame(raf); raf = window.requestAnimationFrame(() => apply(true)); });
      ro.observe(el);
      if (rootRef.current) ro.observe(rootRef.current);
    }
    const onResize = () => apply();
    window.addEventListener('resize', onResize);
    const onScroll = () => apply();
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => {
      window.cancelAnimationFrame(raf);
      if (ro) ro.disconnect();
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, { capture: true });
    };
  }, [overlayBounds]);
  const chartRef = useRef(null);
  const candlesSeriesRef = useRef(null);
  const mainTypeRef = useRef(DEFAULT_CHART_TYPE);
  const ctypeRef = useRef(null);
  const volumeRef = useRef(null);
  const volumeMaRef = useRef(null);
  const lastPriceLineRef = useRef(null);
  const gridHandleRefs = useRef({});
  const gridDragRef = useRef(null);
  const tradeArrowRefs = useRef({});
  const gridLinesRef = useRef([]);
  const builtinSeriesRef = useRef(new Map());
  const priceLinesRef = useRef([]);
  const alertLinesRef = useRef([]);
  const overlayLinesRef = useRef([]);
  const markersPluginRef = useRef(null);
  const staticAppliedRef = useRef('');
  const alertRowRefs = useRef({});
  const alertDragRef = useRef(null);
  const alertLineMapRef = useRef(new Map());
  const levelLineRefs = useRef({});
  const entryRowRef = useRef(null);
  const slRowRef = useRef(null);
  const tpRowRef = useRef(null);
  const levelDragRef = useRef(null);
  const tfMenuRef = useRef(null);
  const gotoRef = useRef(null);
  const scaleRef = useRef(null);
  const customSeriesRef = useRef(new Map());
  const customCandlesRef = useRef([]);
  const customReqRef = useRef(0);
  const customSigRef = useRef('');
  const candlesDataRef = useRef([]);
  const hasMoreRef = useRef(true);
  const loadingOlderRef = useRef(false);
  const loadOlderRef = useRef(null);
  const rangeLoadingRef = useRef(false);
  // CHART-01/02: identity generation guard + poll sequencing.
  const generationGuardRef = useRef(null);
  if (generationGuardRef.current === null) generationGuardRef.current = createGenerationGuard();
  const initialLoadedGenRef = useRef(-1);
  const pollInFlightRef = useRef(false);
  const seriesVersionRef = useRef(0);
  const [seriesVersion, setSeriesVersion] = useState(0);
  const autoLoadArmedRef = useRef(false);
  const armTimerRef = useRef(null);
  const panesCollapsedRef = useRef(false);

  const localPrefs = useMemo(() => readLocalPrefs(), []);
  // Styled website confirmation popup (never native window.confirm).
  const { confirm } = useConfirm();
  const forcedTf = forcedTimeframe && CHART_TIMEFRAMES.some((t) => t.label === forcedTimeframe) ? forcedTimeframe : null;
  const savedTimeframeRef = useRef(CHART_TIMEFRAMES.some((t) => t.label === localPrefs.timeframe) ? localPrefs.timeframe : null);
  const [timeframe, setTimeframe] = useState(() => (
    forcedTf || (CHART_TIMEFRAMES.some((t) => t.label === localPrefs.timeframe) ? localPrefs.timeframe : '5m')
  ));
  const [loading, setLoading] = useState(true);
  const [chartError, setChartError] = useState('');
  const [activeIndicators, setActiveIndicators] = useState(() => (
    Array.isArray(localPrefs.indicators)
      ? localPrefs.indicators.filter((id) => CHART_INDICATOR_IDS.has(id) || String(id).startsWith('custom:')).slice(0, 40)
      : DEFAULT_INDICATORS
  ));
  const [indicatorsOpen, setIndicatorsOpen] = useState(false);
  const [indicatorOpenCategory, setIndicatorOpenCategory] = useState('all');
  const [indicatorSettings, setIndicatorSettings] = useState(() => normalizeIndicatorSettings(localPrefs.indicatorSettings));
  const [indSettingsId, setIndSettingsId] = useState(null);
  const [indSettingsDraft, setIndSettingsDraft] = useState(null);
  const [indSettingsTab, setIndSettingsTab] = useState('inputs');
  const [legendMoreId, setLegendMoreId] = useState(null);
  const [indicatorFavorites, setIndicatorFavorites] = useState(() => (
    normalizeIndicatorFavorites(localPrefs.indicatorFavorites).length
      ? normalizeIndicatorFavorites(localPrefs.indicatorFavorites)
      : loadIndicatorFavorites(typeof localStorage !== 'undefined' ? localStorage : null)
  ));
  const [tfMenuOpen, setTfMenuOpen] = useState(false);
  const [ctypeOpen, setCtypeOpen] = useState(false);
  const [chartType, setChartType] = useState(() => (isChartType(localPrefs.chartType) ? localPrefs.chartType : DEFAULT_CHART_TYPE));
  const [chartFavorites, setChartFavorites] = useState(() => (
    Array.isArray(localPrefs.chartFavorites)
      ? [...new Set(localPrefs.chartFavorites.filter(isChartType))].slice(0, 16)
      : DEFAULT_CHART_FAVORITES
  ));
  const [tfFavorites, setTfFavorites] = useState(() => (
    Array.isArray(localPrefs.tfFavorites) ? normalizeTfFavorites(localPrefs.tfFavorites) : DEFAULT_TF_FAVORITES
  ));
  const [drawToolsOpen, setDrawToolsOpen] = useState(false);
  const [groupTools, setGroupTools] = useState({});
  const [railMenuPos, setRailMenuPos] = useState({ top: 0, left: 0, maxH: 400 });
  const [railHidden, setRailHidden] = useState(false);
  const [railOpen, setRailOpen] = useState(null);
  const [stylePop, setStylePop] = useState(null); // 'color' | 'text' | null
  // Mobile: indicator labels hidden by default (arrow expands); desktop shown.
  const [legendCollapsed, setLegendCollapsed] = useState(() => (
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(max-width: 760px)').matches
  ));
  const [legendRows, setLegendRows] = useState([]);
  const [customRows, setCustomRows] = useState([]);
  const [customIndicators, setCustomIndicators] = useState([]);
  const [candlesRev, setCandlesRev] = useState(0);
  const [historyStats, setHistoryStats] = useState({ count: 0, oldest: null, newest: null });
  const [hoverCandle, setHoverCandle] = useState(null);
  // TradingView crosshair: level label on the hovered oscillator pane's
  // right axis + legend values at the hovered bar.
  const [hoverAxis, setHoverAxis] = useState(null);
  // Oscillator pane heights persisted per indicator id as chart-height
  // fractions (local + server prefs); restored on load / add / remove.
  const [paneHeights, setPaneHeights] = useState(() => normalizePaneHeights(localPrefs.paneHeights));
  const paneHeightsRef = useRef(paneHeights);
  paneHeightsRef.current = paneHeights;
  // Pane boxes ({top, height} px, stage-relative) for in-pane labels,
  // read from the panes' own DOM elements after layout settles.
  const [paneBoxList, setPaneBoxList] = useState([]);
  // Touch: legend/pane-label actions hidden until the row is tapped
  // (is-active); one open row at a time, outside tap clears it.
  const [activeLegendRowId, setActiveLegendRowId] = useState(null);
  // Separator drag in progress: pane index being resized, or null. While
  // set, rebalancing must not touch stretch factors (that snapped the
  // drag back on every poll / resize tick).
  const paneDragRef = useRef(null);
  const paneTopsRafRef = useRef(0);
  const legendDataRef = useRef(new Map());
  const customLegendDataRef = useRef(new Map());
  const [levels, setLevels] = useState({ sl: 0, tp: 0 });
  const [savingProtection, setSavingProtection] = useState(false);
  const [closingPosition, setClosingPosition] = useState(false);
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  const [drawTool, setDrawTool] = useState('cursor');
  const [drawColor, setDrawColor] = useState(() => migrateDrawColor(localPrefs));
  const [drawWidth, setDrawWidth] = useState(() => (Number.isFinite(Number(localPrefs.drawWidth)) ? clampNum(Math.round(Number(localPrefs.drawWidth)), 1, 4) : 1));
  const [drawingsHidden, setDrawingsHidden] = useState(() => localPrefs.drawingsVisible === false);
  const [drawingsLocked, setDrawingsLocked] = useState(() => localPrefs.drawingsLocked === true);
  const [magnetMode, setMagnetMode] = useState(() => (['weak', 'strong'].includes(localPrefs.magnetMode) ? localPrefs.magnetMode : 'off'));
  const [stayInDrawing, setStayInDrawing] = useState(() => localPrefs.stayInDrawing === true);
  const [toolFavorites, setToolFavorites] = useState(() => (Array.isArray(localPrefs.toolFavorites) ? localPrefs.toolFavorites.filter((id) => TOOL_SPECS[id]) : []));
  const [favBarVisible, setFavBarVisible] = useState(() => localPrefs.favBarVisible !== false);
  const [emojiGlyph, setEmojiGlyph] = useState(() => (typeof localPrefs.emojiGlyph === 'string' && localPrefs.emojiGlyph ? localPrefs.emojiGlyph : '😀'));
  const [recentEmojis, setRecentEmojis] = useState(() => (Array.isArray(localPrefs.recentEmojis) ? localPrefs.recentEmojis.slice(0, 16) : []));
  const [emojiQuery, setEmojiQuery] = useState('');
  const [objectTreeOpen, setObjectTreeOpen] = useState(false);
  const [settingsId, setSettingsId] = useState(null);
  const [contextMenu, setContextMenu] = useState(null); // {x, y, id, price}
  const [priceAlerts, setPriceAlerts] = useState([]);
  const [alertsPanelOpen, setAlertsPanelOpen] = useState(false);
  const prevLivePriceRef = useRef(0);
  const bracketBtnRef = useRef(null);
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);
  const [confirmPos, setConfirmPos] = useState({ top: 48, left: 56 });
  const [indicatorsHidden, setIndicatorsHidden] = useState(false);
  const [chartSettingsOpen, setChartSettingsOpen] = useState(false);
  const [chartSettings, setChartSettings] = useState(() => normalizeChartSettings(localPrefs.chartSettings));
  // Settings modal edits a draft; Apply commits, Cancel discards.
  const [settingsDraft, setSettingsDraft] = useState(null);
  const [settingsPage, setSettingsPage] = useState('symbol');
  const [settingsQuery, setSettingsQuery] = useState('');
  const [settingsTemplates, setSettingsTemplates] = useState(() => loadSettingsTemplates(typeof localStorage !== 'undefined' ? localStorage : null));
  const [templateMenuOpen, setTemplateMenuOpen] = useState(false);
  const [templateName, setTemplateName] = useState('');
  const [settingsTab, setSettingsTab] = useState('style');
  const [recentColors, setRecentColors] = useState(() => (Array.isArray(localPrefs.recentColors) ? localPrefs.recentColors.filter((c) => HEX_RE.test(c)).slice(0, 10) : []));
  const [drawingGroups, setDrawingGroups] = useState(() => (Array.isArray(localPrefs.drawingGroups) ? localPrefs.drawingGroups.filter((g) => g && g.id).slice(0, 24) : []));
  const [hiddenIndicators, setHiddenIndicators] = useState(() => (Array.isArray(localPrefs.hiddenIndicators) ? localPrefs.hiddenIndicators.slice(0, 80) : []));
  const [toast, setToast] = useState('');
  const toastTimerRef = useRef(null);
  const showToast = useCallback((msg) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(''), 3600);
  }, []);
  // Declared before the price-alert block below, which reads them during
  // render (alertSymbol) — a later declaration is a TDZ ReferenceError.
  const isForex = exchange === 'oanda' || exchange === 'forex';
  const displaySymbol = isForex ? String(symbol || '').replace('_', '/') : String(symbol || '').toUpperCase();
  const fxPrecision = /_JPY$/.test(String(symbol || '').toUpperCase()) ? 3
    : /^(XAU_)/.test(String(symbol || '').toUpperCase()) ? 2
      : /^(XAG_)/.test(String(symbol || '').toUpperCase()) ? 3 : 5;
  const livePriceNow = useCallback(() => {
    const list = candlesDataRef.current || [];
    return Number(list[list.length - 1]?.close) || Number(position?.markPrice) || 0;
  }, [position?.markPrice]);
  const alertSymbol = normalizeAlertSymbol(symbol, isForex);
  const loadPriceAlerts = useCallback(async () => {
    try {
      const list = await api.get('/api/alerts/price');
      setPriceAlerts((Array.isArray(list) ? list : []).filter((a) => normalizeAlertSymbol(a.symbol, String(a.symbol || '').includes('_')) === alertSymbol));
    } catch { /* alerts are best-effort in the chart */ }
  }, [alertSymbol]);
  useEffect(() => { if (!disablePriceAlerts) loadPriceAlerts(); }, [loadPriceAlerts, disablePriceAlerts]);
  const beepAlert = useCallback(() => {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const osc = ctx.createOscillator(); const gain = ctx.createGain();
      osc.frequency.value = 880; gain.gain.value = 0.08;
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start(); osc.stop(ctx.currentTime + 0.35);
    } catch { /* sound is optional */ }
  }, []);
  // Local crossing detection (toast + sound); the backend poller also
  // triggers + notifies via socket, this covers the open chart instantly.
  useEffect(() => {
    const price = livePriceNow();
    if (!(price > 0) || !priceAlerts.length) { if (price > 0) prevLivePriceRef.current = price; return; }
    const prev = prevLivePriceRef.current;
    const hit = priceAlerts.filter((a) => a._id !== alertDragRef.current?.id && alertCrossed(a, prev, price));
    prevLivePriceRef.current = price;
    if (!hit.length) return;
    setPriceAlerts((cur) => cur.filter((a) => !hit.some((h) => h._id === a._id)));
    for (const a of hit) {
      showToast(`Price alert: ${displaySymbol} hit ${formatCopyPrice(a.targetPrice, isForex ? fxPrecision : precisionForPrice(a.targetPrice))}`);
      beepAlert();
      if (a._id) api.del(`/api/alerts/price/${a._id}`).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candlesRev]);
  const createPriceAlert = useCallback(async (target) => {
    const live = livePriceNow();
    const dir = alertDirection(target, live);
    if (!dir) { showToast('Alert price must differ from the current price'); return false; }
    try {
      const res = await api.post('/api/alerts/price', {
        symbol: alertSymbol, targetPrice: Number(target), direction: dir, currentPriceWhenSet: live || 0,
      });
      showToast(`Alert set: ${displaySymbol} ${dir} ${formatCopyPrice(target, isForex ? fxPrecision : precisionForPrice(target))}`);
      await loadPriceAlerts();
      return !!(res?.ok ?? true);
    } catch (e) {
      showToast(e?.data?.error || e?.message || 'Could not create alert');
      return false;
    }
  }, [alertSymbol, displaySymbol, fxPrecision, isForex, livePriceNow, loadPriceAlerts, showToast]);
  const deletePriceAlert = useCallback(async (a) => {
    const ok = await confirm({
      title: 'Delete price alert?',
      message: `The ${displaySymbol} alert at ${formatCopyPrice(a.targetPrice, isForex ? fxPrecision : precisionForPrice(a.targetPrice))} will be removed.`,
      confirmLabel: 'Delete alert', tone: 'danger',
    });
    if (!ok) return;
    setPriceAlerts((cur) => cur.filter((x) => x._id !== a._id));
    try { if (a._id) await api.del(`/api/alerts/price/${a._id}`); showToast('Price alert removed'); }
    catch { showToast('Could not remove alert'); loadPriceAlerts(); }
  }, [confirm, displaySymbol, fxPrecision, isForex, loadPriceAlerts, showToast]);
  const copyPriceAt = useCallback(async (price) => {
    const text = formatCopyPrice(price, isForex ? fxPrecision : precisionForPrice(price));
    if (!text) { showToast('No price to copy'); return; }
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
      else {
        const ta = document.createElement('textarea');
        ta.value = text; document.body.appendChild(ta); ta.select();
        document.execCommand('copy'); ta.remove();
      }
      showToast(`Copied price ${text}`);
    } catch { showToast(`Price ${text} (clipboard unavailable)`); }
  }, [fxPrecision, isForex, showToast]);
  const pushRecentColor = useCallback((c) => {
    if (!HEX_RE.test(c || '')) return;
    setRecentColors((prev) => [c, ...prev.filter((v) => v.toLowerCase() !== c.toLowerCase())].slice(0, 10));
  }, []);
  const [templates, setTemplates] = useState(() => {
    try { const v = JSON.parse(localStorage.getItem('scanr-drawing-templates') || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
  });
  const selToolbarRef = useRef(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [activeRange, setActiveRange] = useState(null);
  const [olderBusy, setOlderBusy] = useState(false);
  const [tzMode, setTzMode] = useState(() => normalizeTimezone(localPrefs.chartSettings?.timezone));
  const [tzQuery, setTzQuery] = useState('');
  const [axisW, setAxisW] = useState(56);
  const [autoScaleOn, setAutoScaleOn] = useState(() => localPrefs.chartSettings?.scaleAuto !== false);
  const [logScale, setLogScale] = useState(() => localPrefs.chartSettings?.scaleLog === true);
  const [panesCollapsed, setPanesCollapsed] = useState(false);
  const [gotoOpen, setGotoOpen] = useState(false);
  const [gotoDate, setGotoDate] = useState(() => fmtDateInput(Math.floor(Date.now() / 1000)));
  const [gotoError, setGotoError] = useState('');
  const [scaleSettingsOpen, setScaleSettingsOpen] = useState(false);
  const levelsRef = useRef(levels);
  levelsRef.current = levels;

  const venue = isForex
    ? 'Yahoo Finance'
    : exchange === 'binance' ? (testnet ? 'Binance Demo' : 'Binance')
      : exchange === 'bybit' ? (testnet ? 'Bybit Demo' : 'Bybit') : `Unknown exchange (${exchange})`;
  const marketBadge = isForex ? 'FX' : (category === 'spot' ? 'S' : 'F');
  const venueLine = `${venue}${!isForex ? (category === 'spot' ? ' Spot' : ' Futures') : ''}`;
  const timeframeMinutes = timeframeSpec(timeframe).minutes;
  // Header quick timeframes = starred favourites ∪ the active timeframe, in the
  // standard Altrady order (1m 5m 15m 30m 1h 4h 1d).
  // CHART-10: a forced timeframe is authoritative — prefs and clicks
  // cannot move the chart off it (grid setup analysis must match bot TF).
  useEffect(() => {
    if (forcedTf && timeframe !== forcedTf) setTimeframe(forcedTf);
  }, [forcedTf, timeframe]);

  const quickTfs = useMemo(() => {
    const labels = CHART_TIMEFRAMES.map((t) => t.label);
    const favs = normalizeTfFavorites(tfFavorites).filter((l) => labels.includes(l));
    return [...new Set([...favs, timeframe])].sort((a, b) => labels.indexOf(a) - labels.indexOf(b));
  }, [tfFavorites, timeframe]);

  const formatPrice = useCallback((v) => fmtSmartPrice(v, isForex, fxPrecision), [isForex, fxPrecision]);
  const activeCursorMode = isCursorTool(drawTool) ? (TOOL_SPECS[drawTool]?.cursor || 'cross') : 'cross';
  const layerTool = isCursorTool(drawTool) ? 'cursor' : drawTool;

  const layer = useDrawingLayer({
    stageRef, svgRef, chartRef, seriesRef: candlesSeriesRef, candlesRef: candlesDataRef,
    // Scoped surfaces (backtest) keep their own drawing set so period
    // drawings never pollute the Terminal symbol drawings.
    symbol: drawingsScope ? `${symbol}_${drawingsScope}`.slice(0, 24) : symbol, timeframe, timeframeMinutes,
    tool: layerTool,
    setTool: (next) => setDrawTool(next),
    color: drawColor, width: drawWidth,
    hidden: drawingsHidden, locked: drawingsLocked, magnetMode, stayInDrawing,
    emojiGlyph, cursorMode: activeCursorMode, formatPrice,
    onOpenSettings: (id) => { setSettingsTab('text'); setSettingsId(id); },
    onToast: showToast,
  });
  const {
    drawings, selectedId, select, count: drawingCount, canUndo, canRedo, undo, redo,
    clearAll, applyStyleToSelected, updateDrawing, deleteDrawing, cloneDrawing, copyDrawing,
    bulkUpdateDrawings, deleteManyDrawings, replaceDrawing,
    bringToFront, deleteSelected, hitTestAt, getDrawingBounds, openTextEditor,
    syncState, retrySave, dragging, textEditor, setTextEditorValue, commitTextEditor, cancelTextEditor,
  } = layer;

  const updateAxisW = useCallback(() => {
    const chart = chartRef.current;
    if (!chart) return;
    try {
      const w = chart.priceScale('right').width();
      if (Number.isFinite(w) && w > 0) setAxisW((prev) => (Math.abs(prev - w) > 0.5 ? w : prev));
    } catch { /* scale unavailable */ }
  }, []);

  // Indicator id owning each pane index (>0), from live series.
  const paneOwners = useCallback(() => {
    const owners = new Map();
    for (const [id, entry] of builtinSeriesRef.current.entries()) {
      if (!entry.pane || !entry.series[0]) continue;
      try { owners.set(entry.series[0].getPane().paneIndex(), id); } catch { /* gone */ }
    }
    for (const [id, entry] of customSeriesRef.current.entries()) {
      if (!entry.series?.length) continue;
      try {
        const idx = entry.series[0].getPane().paneIndex();
        if (idx > 0) owners.set(idx, `custom:${id}`);
      } catch { /* gone */ }
    }
    return owners;
  }, []);

  // Live pane boxes from the panes' own DOM elements (ground truth after
  // LW layout), falling back to height arithmetic. Reading getHeight()
  // immediately after a stretch change returned pre-layout heights, which
  // parked in-pane labels on the time axis after reload.
  const livePaneBoxes = useCallback(() => {
    const chart = chartRef.current;
    const stage = stageRef.current;
    if (!chart) return [];
    const panes = chart.panes();
    const stageRect = stage?.getBoundingClientRect?.();
    const heights = panes.map((pane) => pane.getHeight());
    const tops = paneTops(heights);
    const domBoxes = panes.map((pane, i) => {
      try {
        const el = pane.getHTMLElement?.();
        const rect = el?.getBoundingClientRect?.();
        if (rect && stageRect && rect.height > 0) {
          return { top: Math.round(rect.top - stageRect.top), height: Math.round(rect.height) };
        }
      } catch { /* fall through */ }
      return { top: tops[i], height: Math.round(heights[i] || 0) };
    });
    // Reject stale/overlapping DOM rects (mid-layout reads) in favour of
    // deterministic height arithmetic — a bad price-pane box is what put
    // A/L at the stage bottom over the lowest oscillator.
    return reconcilePaneBoxes(domBoxes, heights);
  }, []);

  const refreshPaneTops = useCallback(() => {
    try {
      const boxes = livePaneBoxes();
      setPaneBoxList((prev) => (JSON.stringify(prev) === JSON.stringify(boxes) ? prev : boxes));
    } catch { /* panes unavailable */ }
  }, [livePaneBoxes]);

  // LW layout is async (rAF): refresh label positions once it settles,
  // coalesced so pointermove storms become one refresh per frame.
  const schedulePaneTops = useCallback(() => {
    if (paneTopsRafRef.current) return;
    const raf = typeof requestAnimationFrame !== 'undefined'
      ? requestAnimationFrame : (fn) => setTimeout(fn, 16);
    paneTopsRafRef.current = raf(() => {
      paneTopsRafRef.current = 0;
      refreshPaneTops();
      // LW layout can settle a frame or two after pane add/remove/resize;
      // a delayed re-read keeps A/L + in-pane labels anchored to the real
      // price-pane bottom instead of a stale mid-layout box.
      setTimeout(refreshPaneTops, 160);
    });
  }, [refreshPaneTops]);

  const balancePanes = useCallback(() => {
    const chart = chartRef.current;
    if (!chart) return;
    // Never fight an in-progress separator drag: LW owns the heights
    // until release; resetting stretch here (poll / ResizeObserver)
    // snapped the drag back and made resizing janky.
    if (paneDragRef.current != null) { schedulePaneTops(); return; }
    try {
      const panes = chart.panes();
      // Single price pane: still measure it — A/L anchor to its bottom
      // edge (above the time axis) in every layout, Altrady-style.
      if (panes.length <= 1) { schedulePaneTops(); return; }
      const owners = paneOwners();
      const ids = [];
      for (let i = 1; i < panes.length; i += 1) ids.push(owners.get(i) || `pane-${i}`);
      // Stretch factors ONLY. Explicit pane height setting steals the difference
      // from the other panes, so applying it per pane (against the full
      // chart height incl. time axis) distorted every height on reload
      // and oscillated against the stretch reset on each poll.
      const factors = paneStretchFactors(ids, paneHeightsRef.current, {
        collapsed: panesCollapsedRef.current,
      });
      panes.forEach((pane, i) => {
        // Skip no-op writes: setStretchFactor forces a full chart update,
        // and balance runs on every data poll.
        let current = null;
        try { current = pane.getStretchFactor(); } catch { /* older LW */ }
        if (current == null || Math.abs(current - factors[i]) > 0.5) {
          pane.setStretchFactor(factors[i]);
        }
      });
      schedulePaneTops();
    } catch { /* panes unavailable */ }
  }, [paneOwners, schedulePaneTops]);

  // Capture user-dragged pane heights on separator release: LW has no
  // pane-resize event, so read heights back and persist shares of the
  // total PANE height. A separator drag also resizes the neighbouring
  // pane, so capture every mounted oscillator (unmounted keep theirs).
  const capturePaneHeightsFromChart = useCallback(() => {
    const chart = chartRef.current;
    if (!chart || panesCollapsedRef.current) return;
    try {
      const panes = chart.panes();
      if (panes.length <= 1) return;
      const heights = panes.map((pane) => pane.getHeight());
      const totalPaneHeight = heights.reduce((a, b) => a + (Number(b) || 0), 0);
      if (!totalPaneHeight) return;
      const owners = paneOwners();
      const pxById = {};
      let changed = false;
      for (let i = 1; i < panes.length; i += 1) {
        const id = owners.get(i);
        if (!id) continue;
        pxById[id] = heights[i];
        const saved = paneHeightsRef.current[id];
        if (!Number.isFinite(saved) || Math.abs(heights[i] / totalPaneHeight - saved) > 0.004) changed = true;
      }
      schedulePaneTops();
      if (!changed || !Object.keys(pxById).length) return;
      setPaneHeights((prev) => capturePaneHeights(pxById, totalPaneHeight, prev));
    } catch { /* panes unavailable */ }
  }, [paneOwners, schedulePaneTops]);
  const capturePaneHeightsRef = useRef(capturePaneHeightsFromChart);
  capturePaneHeightsRef.current = capturePaneHeightsFromChart;
  const balancePanesRef = useRef(balancePanes);
  balancePanesRef.current = balancePanes;
  const refreshPaneTopsRef = useRef(refreshPaneTops);
  refreshPaneTopsRef.current = refreshPaneTops;
  const schedulePaneTopsRef = useRef(schedulePaneTops);
  schedulePaneTopsRef.current = schedulePaneTops;
  const livePaneBoxesRef = useRef(livePaneBoxes);
  livePaneBoxesRef.current = livePaneBoxes;

  // ── chart creation ──────────────────────────────────────────────────────────
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return undefined;

    const chart = createChart(element, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: chartSettings.canvasBg },
        textColor: chartSettings.textColor,
        fontFamily: FONT,
        fontSize: chartSettings.textSize,
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: chartSettings.gridColor, visible: chartSettings.grid, style: LW_LINE_STYLE[chartSettings.gridStyle] ?? LineStyle.Solid },
        horzLines: { color: chartSettings.gridColor, visible: chartSettings.grid, style: LW_LINE_STYLE[chartSettings.gridStyle] ?? LineStyle.Solid },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: chartSettings.crosshairColor, width: 1, style: LW_LINE_STYLE[chartSettings.crosshairStyle] ?? LineStyle.Dashed, labelBackgroundColor: ADC.border, labelVisible: chartSettings.crosshairLabels },
        horzLine: { color: chartSettings.crosshairColor, width: 1, style: LW_LINE_STYLE[chartSettings.crosshairStyle] ?? LineStyle.Dashed, labelBackgroundColor: ADC.border, labelVisible: chartSettings.crosshairLabels },
      },
      rightPriceScale: { borderColor: ADC.grid, scaleMargins: { top: chartSettings.marginTop / 100, bottom: chartSettings.marginBottom / 100 } },
      timeScale: {
        borderColor: ADC.grid, timeVisible: true, secondsVisible: false,
        rightOffset: chartSettings.scaleRightOffset ?? 7,
        barSpacing: chartSettings.scaleBarSpacing ?? 7, minBarSpacing: 0.35,
      },
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true },
      // Touch: long-press enters crosshair tracking (TV), drag moves it,
      // next tap exits — legend/axis readouts follow via subscribeCrosshairMove.
      trackingMode: { exitMode: TrackingModeExitMode.OnNextTap },
      handleScale: { axisPressedMouseMove: true, mouseWheel: true, pinch: true },
    });

    const initType = isChartType(chartType) ? chartType : DEFAULT_CHART_TYPE;
    mainTypeRef.current = initType;
    candlesSeriesRef.current = createMainSeries(chart, initType, paletteFromSettings(effectiveChartSettings(chartSettings)));

    volumeRef.current = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: 'volume',
      lastValueVisible: false,
      priceLineVisible: false,
      crosshairMarkerVisible: false,
    });
    volumeRef.current.priceScale().applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
    volumeMaRef.current = chart.addSeries(LineSeries, {
      color: '#2962ff', lineWidth: 1, priceFormat: { type: 'volume' },
      priceScaleId: 'volume', lastValueVisible: false, priceLineVisible: false,
      crosshairMarkerVisible: false,
    });

    chartRef.current = chart;

    chart.subscribeCrosshairMove((param) => {
      const series = candlesSeriesRef.current;
      if (!series || !param?.point) { setHoverCandle(null); setHoverAxis(null); return; }
      // Oscillator pane level label (TV): value at mouse height on the
      // hovered pane's own scale, shown on its right axis.
      try {
        const paneIndex = param.paneIndex ?? 0;
        if (paneIndex > 0) {
          let paneSeries = null;
          for (const entry of builtinSeriesRef.current.values()) {
            if (entry.pane && entry.series[0]?.getPane?.().paneIndex() === paneIndex) { paneSeries = entry.series[0]; break; }
          }
          if (!paneSeries) for (const entry of customSeriesRef.current.values()) {
            if (entry.series?.[0]?.getPane?.().paneIndex() === paneIndex) { paneSeries = entry.series[0]; break; }
          }
          if (paneSeries) {
            // LW v5 point.y is RELATIVE TO THE HOVERED PANE (clamped to
            // pane height), not the stage: level = coordinateToPrice(y)
            // directly, label stage-top = paneTop + y. Subtracting paneTop
            // (previous code) extrapolated a wrong level and pinned the
            // label near the chart top instead of tracking the cursor.
            const paneTop = livePaneBoxesRef.current?.()[paneIndex]?.top
              ?? paneTops(chart.panes().map((pane) => pane.getHeight()))[paneIndex] ?? 0;
            const level = paneSeries.coordinateToPrice(param.point.y);
            const text = formatAxisLevel(level);
            if (text) {
              const next = { top: clampLabelTop(paneTop + param.point.y, element.clientHeight), text };
              setHoverAxis((prev) => (prev && prev.text === next.text && Math.abs(prev.top - next.top) < 1 ? prev : next));
            } else setHoverAxis(null);
          } else setHoverAxis(null);
        } else setHoverAxis(null);
      } catch { setHoverAxis(null); }
      const t = timeToUnix(param.time);
      // Beyond loaded data / on the axis: keep the level label tracking,
      // only the legend readout reverts.
      if (t == null || !param.seriesData) { setHoverCandle(null); return; }
      const list = candlesDataRef.current;
      const near = findNearestIndex(list, t);
      const full = near >= 0 && list[near] && list[near].time === t ? list[near] : null;
      // Candlestick-like series return OHLC (candles, bars, Heikin Ashi). Line/Area/custom
      // chart types only carry a value, so fall back to the raw candle for the legend readout.
      const d = param.seriesData.get(series);
      const hasOhlc = d && [d.open, d.high, d.low, d.close].every((v) => Number.isFinite(Number(v)));
      const src = hasOhlc ? d : full;
      if (!src) { setHoverCandle(null); return; }
      const next = {
        time: t, open: Number(src.open), high: Number(src.high), low: Number(src.low), close: Number(src.close),
        volume: full ? Number(full.volume) || 0 : null,
      };
      if (![next.open, next.high, next.low, next.close].every(Number.isFinite)) { setHoverCandle(null); return; }
      setHoverCandle((prev) => (prev && prev.time === next.time && prev.close === next.close && prev.high === next.high && prev.low === next.low && prev.volume === next.volume ? prev : next));
    });

    chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      // Only a user pan close to the left edge should fetch older history —
      // not the transient range changes while data is being replaced.
      if (range && range.from < 14 && autoLoadArmedRef.current && !rangeLoadingRef.current) loadOlderRef.current?.();
    });

    let ro = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        const c = chartRef.current;
        if (!c) return;
        try {
          const w = c.priceScale('right').width();
          if (Number.isFinite(w) && w > 0) setAxisW((prev) => (Math.abs(prev - w) > 0.5 ? w : prev));
        } catch { /* ignore */ }
        balancePanesRef.current?.();
      });
      ro.observe(element);
    }

    return () => {
      if (ro) ro.disconnect();
      chart.remove();
      if (armTimerRef.current) { clearTimeout(armTimerRef.current); armTimerRef.current = null; }
      chartRef.current = null;
      candlesSeriesRef.current = null;
      volumeRef.current = null;
      volumeMaRef.current = null;
      lastPriceLineRef.current = null;
      builtinSeriesRef.current = new Map();
      customSeriesRef.current = new Map();
      priceLinesRef.current = [];
    };
  }, []);

  // ── chart type switching (Altrady chart types) ───────────────────────────────
  // Swaps the main price series for the selected chart type, keeping the price
  // format, visible range, drawings, indicators, volume and last-price line.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const type = isChartType(chartType) ? chartType : DEFAULT_CHART_TYPE;
    if (mainTypeRef.current === type) return;
    const old = candlesSeriesRef.current;
    let prevPriceFormat = null;
    try { prevPriceFormat = old?.options?.().priceFormat || null; } catch { /* ignore */ }
    // CHART-08: create the new series BEFORE removing the old one; if
    // creation throws, the old series (and its ENTRY/SL/TP lines) stays
    // live and the failure is surfaced instead of stranding dead refs.
    let next = null;
    try { next = createMainSeries(chart, type, paletteFromSettings(effectiveChartSettings(chartSettingsRef.current))); } catch { next = null; }
    if (!next) {
      setChartError('Could not switch chart type — keeping the previous chart.');
      setChartType(mainTypeRef.current);
      return;
    }
    priceLinesRef.current = [];
    gridLinesRef.current = [];
    alertLinesRef.current = [];
    if (lastPriceLineRef.current && old) {
      try { old.removePriceLine(lastPriceLineRef.current); } catch { /* already gone */ }
      lastPriceLineRef.current = null;
    }
    try { if (old) chart.removeSeries(old); } catch { /* already gone */ }
    if (prevPriceFormat) { try { next.applyOptions({ priceFormat: prevPriceFormat }); } catch { /* ignore */ } }
    candlesSeriesRef.current = next;
    mainTypeRef.current = type;
    const list = candlesDataRef.current;
    if (list.length) {
      try { next.setData(buildSeriesData(type, list, chartSettingsRef.current?.priceSource)); } catch { /* ignore */ }
      const shownLast = lastDisplayCandle(type, list);
      const csNow = effectiveChartSettings(chartSettingsRef.current);
      if (shownLast && csNow.priceLine) {
        try {
          lastPriceLineRef.current = next.createPriceLine({
            price: shownLast.close, color: csNow.priceLineColor, lineWidth: 1,
            lineStyle: LW_LINE_STYLE[csNow.priceLineStyle] ?? LineStyle.Dashed,
            axisLabelVisible: csNow.priceLabel, title: '',
          });
        } catch { /* ignore */ }
      }
    }
    setHoverCandle(null);
    // CHART-08: bump series version so price-line effects (ENTRY/SL/TP and
    // grid overlays) re-attach to the recreated series.
    seriesVersionRef.current += 1;
    setSeriesVersion(seriesVersionRef.current);
    // Re-run indicator effects (re-attaches custom indicator zones to the new
    // series) and re-read the legend for Heikin Ashi values.
    setCandlesRev((v) => v + 1);
  }, [chartType]);

  // Saved custom indicators from the Indicator Builder
  useEffect(() => {
    let cancelled = false;
    api.get('/api/indicators')
      .then((d) => { if (!cancelled) setCustomIndicators(d?.indicators || []); })
      .catch(() => { /* no custom indicators */ });
    return () => { cancelled = true; };
  }, []);

  // Chart preferences: local mirror first, server copy wins when present.
  useEffect(() => {
    let alive = true;
    const applyPrefs = (p) => {
      if (!p || typeof p !== 'object') return;
      if (Array.isArray(p.indicators)) {
        setActiveIndicators(p.indicators.filter((id) => CHART_INDICATOR_IDS.has(id) || String(id).startsWith('custom:')).slice(0, 40));
      }
      if (CHART_TIMEFRAMES.some((t) => t.label === p.timeframe)) { savedTimeframeRef.current = p.timeframe; if (!forcedTf) setTimeframe(p.timeframe); }
      if (HEX_RE.test(p.drawColor || '')) setDrawColor(migrateDrawColor(p));
      if (Number.isFinite(Number(p.drawWidth))) setDrawWidth(clampNum(Math.round(Number(p.drawWidth)), 1, 4));
      if (typeof p.drawingsVisible === 'boolean') setDrawingsHidden(!p.drawingsVisible);
      if (typeof p.drawingsLocked === 'boolean') setDrawingsLocked(p.drawingsLocked);
      if (isChartType(p.chartType)) setChartType(p.chartType);
      if (Array.isArray(p.chartFavorites)) setChartFavorites([...new Set(p.chartFavorites.filter(isChartType))].slice(0, 16));
      if (Array.isArray(p.tfFavorites)) setTfFavorites(normalizeTfFavorites(p.tfFavorites));
      if (['off', 'weak', 'strong'].includes(p.magnetMode)) setMagnetMode(p.magnetMode);
      if (typeof p.stayInDrawing === 'boolean') setStayInDrawing(p.stayInDrawing);
      if (Array.isArray(p.toolFavorites)) setToolFavorites(p.toolFavorites.filter((id) => TOOL_SPECS[id]).slice(0, 24));
      if (typeof p.favBarVisible === 'boolean') setFavBarVisible(p.favBarVisible);
      if (typeof p.emojiGlyph === 'string' && p.emojiGlyph) setEmojiGlyph(p.emojiGlyph);
      if (Array.isArray(p.recentEmojis)) setRecentEmojis(p.recentEmojis.slice(0, 16));
      if (Array.isArray(p.recentColors)) setRecentColors(p.recentColors.filter((c) => HEX_RE.test(c)).slice(0, 10));
      if (Array.isArray(p.drawingGroups)) setDrawingGroups(p.drawingGroups.filter((g) => g && g.id).slice(0, 24));
      if (Array.isArray(p.hiddenIndicators)) setHiddenIndicators(p.hiddenIndicators.slice(0, 80));
      if (p.paneHeights && typeof p.paneHeights === 'object') setPaneHeights(normalizePaneHeights(p.paneHeights));
      if (Array.isArray(p.indicatorFavorites)) setIndicatorFavorites(normalizeIndicatorFavorites(p.indicatorFavorites));
      if (p.indicatorSettings && typeof p.indicatorSettings === 'object') setIndicatorSettings(normalizeIndicatorSettings(p.indicatorSettings));
      if (p.chartSettings && typeof p.chartSettings === 'object') {
        setChartSettings(normalizeChartSettings(p.chartSettings));
        if (typeof p.chartSettings.scaleAuto === 'boolean') setAutoScaleOn(p.chartSettings.scaleAuto);
        if (typeof p.chartSettings.scaleLog === 'boolean') setLogScale(p.chartSettings.scaleLog);
        if (p.chartSettings.timezone) setTzMode(normalizeTimezone(p.chartSettings.timezone));
      }
    };
    try { applyPrefs(JSON.parse(localStorage.getItem(PREFS_KEY) || '{}')); } catch { /* ignore */ }
    api.get('/api/chart/prefs')
      .then((d) => {
        if (!alive) return;
        // Edits made while server prefs were loading win over the server
        // copy, and a newer local mirror (saved inside the server PUT
        // debounce window before a reload) wins over a stale server copy
        // — applying the stale copy reset pane heights on reload.
        let localNow = {};
        try { localNow = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}'); } catch { /* ignore */ }
        if (!prefsDirtyRef.current && d?.prefs && Object.keys(d.prefs).length
          && shouldApplyServerPrefs(localNow, d.prefs)) applyPrefs(d.prefs);
        setPrefsLoaded(true);
      })
      .catch(() => { if (alive) setPrefsLoaded(true); });
    return () => { alive = false; };
  }, []);

  const prefsDirtyRef = useRef(false);
  const prefsMountRef = useRef(true);
  useEffect(() => {
    if (prefsMountRef.current) { prefsMountRef.current = false; return; }
    if (!prefsLoaded) prefsDirtyRef.current = true;
  }, [activeIndicators, timeframe, drawColor, chartType, magnetMode, stayInDrawing,
    chartSettings, hiddenIndicators, indicatorSettings, paneHeights, prefsLoaded]);
  useEffect(() => {
    if (!prefsLoaded) return undefined;
    const prefs = {
      indicators: activeIndicators, timeframe: forcedTf ? (savedTimeframeRef.current || '5m') : timeframe, drawColor, drawWidth,
      drawingsVisible: !drawingsHidden, drawingsLocked, historyCandles: INITIAL_HISTORY,
      chartType, chartFavorites, tfFavorites, magnetMode, stayInDrawing,
      toolFavorites, favBarVisible, emojiGlyph, recentEmojis,
      recentColors, drawingGroups, hiddenIndicators, indicatorFavorites, indicatorSettings, paneHeights, drawColorMigrated: true,
      prefsUpdatedAt: Date.now(),
      chartSettings: { ...chartSettings, scaleAuto: autoScaleOn, scaleLog: logScale, timezone: tzMode },
    };
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* ignore */ }
    const id = setTimeout(() => { api.put('/api/chart/prefs', { prefs }).catch(() => {}); }, 450);
    return () => clearTimeout(id);
  }, [prefsLoaded, activeIndicators, timeframe, drawColor, drawWidth, drawingsHidden, drawingsLocked, chartType, chartFavorites, tfFavorites, magnetMode, stayInDrawing, toolFavorites, favBarVisible, emojiGlyph, recentEmojis, chartSettings, recentColors, drawingGroups, hiddenIndicators, indicatorFavorites, indicatorSettings, paneHeights, autoScaleOn, logScale, tzMode]);

  // Every tool belongs to a rail group; selecting a tool from a flyout makes it
  // that group's active face (Altrady behaviour: the main icon becomes the tool).
  useEffect(() => {
    const grp = ALT_DRAW_GROUPS.find((g) => g.sections.some((sec) => sec.tools.some((tl) => tl.id === drawTool)));
    if (!grp) return;
    setGroupTools((prev) => (prev[grp.id] === drawTool ? prev : { ...prev, [grp.id]: drawTool }));
  }, [drawTool]);

  useEffect(() => { setStylePop(null); }, [selectedId]);

  // TradingView Alt+key tool shortcuts (shown in the flyouts).
  useEffect(() => {
    const byKey = {};
    for (const spec of Object.values(TOOL_SPECS)) {
      if (spec.shortcut) byKey[spec.shortcut.replace('Alt+', '').toLowerCase()] = spec.id;
    }
    const onKey = (event) => {
      if (!event.altKey || event.ctrlKey || event.metaKey) return;
      if (document.querySelector('.sc-dialog-backdrop, .sc-ind-modal, .sc-settings-modal')) return;
      const t = event.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      const id = byKey[String(event.key || '').toLowerCase()];
      if (id) { event.preventDefault(); setDrawTool(id); setRailOpen(null); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Committed chart settings -> lightweight-charts options (Symbol /
  // Scales / Canvas; Status Line toggles drive the legend JSX below,
  // Trading toggles drive the position/order overlays).
  const chartSettingsRef = useRef(chartSettings);
  chartSettingsRef.current = chartSettings;
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const cs = effectiveChartSettings(chartSettings);
    try {
      chart.applyOptions({
        layout: {
          background: { type: ColorType.Solid, color: cs.canvasBg },
          textColor: cs.textColor, fontSize: cs.textSize,
        },
        grid: {
          vertLines: { visible: cs.grid && cs.gridVert, color: cs.gridColor, style: LW_LINE_STYLE[cs.gridStyle] ?? LineStyle.Solid },
          horzLines: { visible: cs.grid && cs.gridHorz, color: cs.gridColor, style: LW_LINE_STYLE[cs.gridStyle] ?? LineStyle.Solid },
        },
        crosshair: {
          vertLine: { labelVisible: cs.crosshairLabels, color: cs.crosshairColor, style: LW_LINE_STYLE[cs.crosshairStyle] ?? LineStyle.Dashed },
          horzLine: { labelVisible: cs.crosshairLabels, color: cs.crosshairColor, style: LW_LINE_STYLE[cs.crosshairStyle] ?? LineStyle.Dashed },
        },
        rightPriceScale: {
          borderVisible: cs.scaleBorders, visible: cs.scaleLabels && cs.scalePlacement !== 'left',
          invertScale: !!cs.scaleInvert,
          scaleMargins: { top: cs.marginTop / 100, bottom: cs.marginBottom / 100 },
        },
        leftPriceScale: {
          borderVisible: cs.scaleBorders, visible: cs.scaleLabels && cs.scalePlacement === 'left',
          invertScale: !!cs.scaleInvert,
          scaleMargins: { top: cs.marginTop / 100, bottom: cs.marginBottom / 100 },
        },
        timeScale: {
          borderVisible: cs.scaleBorders,
          tickMarkFormatter: (t, tickMarkType) => formatTickMark(
            typeof t === 'number' ? t : timeToUnix(t) || 0,
            tickMarkType,
            { timezone: tzMode, timeFormat: cs.timeFormat, dateFormat: cs.dateFormat },
          ),
        },
        localization: {
          dateFormat: cs.dateFormat || 'yyyy-MM-dd',
          timeFormatter: (t) => formatChartDateTime(
            typeof t === 'number' ? t : timeToUnix(t) || 0,
            { timezone: tzMode, timeFormat: cs.timeFormat, dateFormat: cs.dateFormat },
          ),
        },
      });
    } catch { /* chart not ready */ }
    // Candle / border / wick colours (wick derived when "same as body")
    // + precision on the main series. Precision 'auto' restores the
    // price-derived decimals applyCandles uses.
    try {
      const lastClose = Math.abs(Number(candlesDataRef.current[candlesDataRef.current.length - 1]?.close) || 0);
      // Forex precision must not be overridden by the generic auto rule.
      const autoPrecision = isForex ? fxPrecision : precisionForPrice(lastClose);
      const precision = cs.precision === 'auto' ? autoPrecision : Number(cs.precision);
      const pal = paletteFromSettings(cs);
      const hollow = mainTypeRef.current === 'candle_up_stroke';
      candlesSeriesRef.current?.applyOptions({
        // Hollow candles: up body stays transparent.
        upColor: hollow ? 'rgba(0, 0, 0, 0)' : cs.upColor, downColor: cs.downColor,
        borderUpColor: cs.borderUpColor, borderDownColor: cs.borderDownColor,
        wickUpColor: cs.wickUpColor, wickDownColor: cs.wickDownColor,
        // Body colours drive line/area/baseline/column types too.
        color: pal.line, lineColor: pal.line,
        topColor: pal.areaTop, bottomColor: pal.areaBottom,
        crosshairMarkerBackgroundColor: pal.line,
        // Left placement actually assigns the series to the left scale.
        priceScaleId: cs.scalePlacement === 'left' ? 'left' : 'right',
        priceFormat: { type: 'price', precision, minMove: 10 ** -precision },
      });
      if (candlesSeriesRef.current?.__setPalette) {
        candlesSeriesRef.current.__setPalette(pal);
        try {
          candlesSeriesRef.current.setData(buildSeriesData(
            mainTypeRef.current, candlesDataRef.current, cs.priceSource));
        } catch { /* redraw best-effort */ }
      }
    } catch { /* non-candle series ignores candle colours */ }
    // Last-price line toggle / colour / style / axis label.
    try {
      const series = candlesSeriesRef.current;
      if (series && lastPriceLineRef.current) {
        series.removePriceLine(lastPriceLineRef.current);
        lastPriceLineRef.current = null;
      }
      const shownLast = series ? lastDisplayCandle(mainTypeRef.current, candlesDataRef.current) : null;
      if (series && cs.priceLine && shownLast) {
        lastPriceLineRef.current = series.createPriceLine({
          price: shownLast.close, color: cs.priceLineColor, lineWidth: 1,
          lineStyle: LW_LINE_STYLE[cs.priceLineStyle] ?? LineStyle.Dashed,
          axisLabelVisible: cs.priceLabel, title: '',
        });
      }
    } catch { /* price line is best-effort */ }
    // Volume bar colours.
    try {
      const list = candlesDataRef.current;
      if (volumeRef.current && list.length) {
        volumeRef.current.setData(list.map((c) => ({
          time: c.time, value: Number(c.volume) || 0,
          color: withAlpha(c.close >= c.open ? cs.volumeUpColor : cs.volumeDownColor, 0.32),
        })));
        volumeMaRef.current?.setData(volumeMaPoints(list));
      }
    } catch { /* volume colours are best-effort */ }
  }, [chartSettings, candlesRev, tzMode, seriesVersion, isForex, fxPrecision]);

  // Price source: value chart types re-plot from the chosen source.
  const priceSourceRef = useRef(chartSettings.priceSource);
  useEffect(() => {
    if (priceSourceRef.current === chartSettings.priceSource) return;
    priceSourceRef.current = chartSettings.priceSource;
    try {
      candlesSeriesRef.current?.setData(
        buildSeriesData(mainTypeRef.current, candlesDataRef.current, chartSettings.priceSource),
      );
    } catch { /* series not ready */ }
  }, [chartSettings.priceSource]);

  // Time-scale right offset / bar spacing only when those settings change
  // (applying them on every settings commit would undo user zoom/pan).
  const scaleSpacingRef = useRef(null);
  useEffect(() => {
    const next = `${chartSettings.scaleRightOffset}|${chartSettings.scaleBarSpacing}`;
    if (scaleSpacingRef.current === null) {
      // First run = persisted prefs landing: apply, don't swallow.
      scaleSpacingRef.current = next;
      try {
        chartRef.current?.timeScale().applyOptions({
          rightOffset: chartSettings.scaleRightOffset,
          barSpacing: chartSettings.scaleBarSpacing,
        });
      } catch { /* chart not ready */ }
      return;
    }
    if (scaleSpacingRef.current === next) return;
    scaleSpacingRef.current = next;
    try {
      chartRef.current?.timeScale().applyOptions({
        rightOffset: chartSettings.scaleRightOffset,
        barSpacing: chartSettings.scaleBarSpacing,
      });
    } catch { /* chart not ready */ }
  }, [chartSettings.scaleRightOffset, chartSettings.scaleBarSpacing]);

  // Effective visibility: SINGLE source (hide-all + per-indicator hidden +
  // timeframe visibility + per-series style). Every creation/update path
  // reapplies it so hidden indicators never resurrect on poll.
  const visStateRef = useRef({});
  visStateRef.current = { indicatorsHidden, hiddenIndicators, indicatorSettings, timeframeMinutes };
  const effectiveVisible = useCallback((id, seriesVisible = true) => {
    const v = visStateRef.current;
    const tfVisible = visibleOnTimeframeRange(
      indicatorSettingsFor(v.indicatorSettings, id).visibility, v.timeframeMinutes);
    return seriesVisible && tfVisible && !v.indicatorsHidden && !v.hiddenIndicators.includes(id);
  }, []);
  const applyIndicatorVisibility = useCallback(() => {
    builtinSeriesRef.current.forEach((entry, id) => entry.series.forEach((series, i) => {
      try { series.applyOptions({ visible: effectiveVisible(id, entry.seriesVisible?.[i] !== false) }); } catch { /* gone */ }
    }));
    customSeriesRef.current.forEach((entry, id) => {
      const vis = effectiveVisible(`custom:${id}`);
      (entry.series || []).forEach((series) => {
        try { series.applyOptions({ visible: vis }); } catch { /* gone */ }
      });
      if (entry.zonePrimitives && candlesSeriesRef.current) {
        entry.zonePrimitives.forEach((prim) => {
          try {
            if (vis && !entry.zoneAttached) candlesSeriesRef.current.attachPrimitive(prim);
            if (!vis && entry.zoneAttached) candlesSeriesRef.current.detachPrimitive(prim);
          } catch { /* already in state */ }
        });
        entry.zoneAttached = vis;
      }
    });
    try { volumeRef.current?.applyOptions({ visible: effectiveVisible('volume') }); } catch { /* gone */ }
    try { volumeMaRef.current?.applyOptions({ visible: effectiveVisible('volume') }); } catch { /* gone */ }
  }, [effectiveVisible]);
  useEffect(() => { applyIndicatorVisibility(); },
    [applyIndicatorVisibility, indicatorsHidden, hiddenIndicators, candlesRev, indicatorSettings, timeframeMinutes]);

  // Anchor the floating style toolbar to the selected drawing.
  useEffect(() => {
    if (!selectedId) return undefined;
    let raf = 0;
    const tick = () => {
      const el = selToolbarRef.current;
      const stage = stageRef.current;
      if (el && stage) {
        const raw = getDrawingBounds(selectedId);
        if (raw) {
          // Intersect with the stage: extreme drawings (off-pane position
          // levels) must not drag the toolbar outside the chart.
          const bx1 = Math.max(0, raw.x); const bx2 = Math.min(stage.clientWidth, raw.x + raw.width);
          const by1 = Math.max(0, raw.y); const by2 = Math.min(stage.clientHeight, raw.y + raw.height);
          const bounds = { x: bx1, y: by1, width: Math.max(0, bx2 - bx1), height: Math.max(0, by2 - by1) };
          const w = Math.min(el.offsetWidth || 420, Math.max(0, stage.clientWidth - 12));
          el.style.maxWidth = `${Math.max(0, stage.clientWidth - 12)}px`;
          const left = Math.max(6, Math.min(bounds.x + bounds.width / 2 - w / 2, stage.clientWidth - w - 6));
          const top = bounds.y > 56 ? bounds.y - 50 : bounds.y + bounds.height + 8;
          el.style.left = `${left}px`;
          el.style.top = `${Math.max(6, Math.min(top, stage.clientHeight - 52))}px`;
          el.style.transform = 'none';
        }
      }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [selectedId, getDrawingBounds]);

  useEffect(() => {
    const onFs = () => setFullscreen(document.fullscreenElement === rootRef.current);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  // Close popovers on outside click / Escape.
  useEffect(() => {
    const onDown = (event) => {
      const t = event.target;
      if (tfMenuRef.current && !tfMenuRef.current.contains(t)) setTfMenuOpen(false);
      if (ctypeRef.current && !ctypeRef.current.contains(t)) setCtypeOpen(false);
      if (!(t && typeof t.closest === 'function' && t.closest('.sc-confirm')) && !(sideRef.current && sideRef.current.contains(t))) { setRailOpen(null); setConfirmDeleteAll(false); }
      if (gotoRef.current && !gotoRef.current.contains(t)) setGotoOpen(false);
      if (!(t && typeof t.closest === 'function' && t.closest('.sc-legend-more-wrap'))) setLegendMoreId(null);
      if (!(t && typeof t.closest === 'function' && t.closest('.sc-legend-row'))) setActiveLegendRowId(null);
      if (scaleRef.current && !scaleRef.current.contains(t)) setScaleSettingsOpen(false);
      // Colour-picker popovers also live in dialogs; closing on mousedown
      // would unmount them before the swatch click fires.
      if (t && typeof t.closest === 'function' && !t.closest('.sc-sel-toolbar, .sc-dialog, .sc-color-picker')) setStylePop((cur) => (cur ? null : cur));
      if (t && typeof t.closest === 'function' && !t.closest('.sc-context-menu')) setContextMenu(null);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('pointerdown', onDown);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('pointerdown', onDown); };
  }, []);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key !== 'Escape') return;
      if (indSettingsId) { setIndSettingsId(null); setIndSettingsDraft(null); return; }
      if (confirmDeleteAll) { setConfirmDeleteAll(false); setRailOpen(null); return; }
      if (legendMoreId) { setLegendMoreId(null); return; }
      if (activeLegendRowId) { setActiveLegendRowId(null); return; }
      if (stylePop) { setStylePop(null); return; }
      if (drawToolsOpen) { setDrawToolsOpen(false); return; }
      if (indicatorsOpen) { setIndicatorsOpen(false); return; }
      if (tfMenuOpen) { setTfMenuOpen(false); return; }
      if (ctypeOpen) { setCtypeOpen(false); return; }
      if (railOpen) { setRailOpen(null); return; }
      if (gotoOpen) { setGotoOpen(false); return; }
      if (scaleSettingsOpen) { setScaleSettingsOpen(false); return; }
      if (contextMenu) { setContextMenu(null); return; }
      if (settingsId) { cancelDrawingSettings(); return; }
      if (chartSettingsOpen) { setChartSettingsOpen(false); setSettingsDraft(null); setTemplateMenuOpen(false); return; }
      if (objectTreeOpen) { setObjectTreeOpen(false); return; }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawToolsOpen, indicatorsOpen, railOpen, tfMenuOpen, ctypeOpen, gotoOpen, scaleSettingsOpen, contextMenu, settingsId, chartSettingsOpen, objectTreeOpen, indSettingsId, confirmDeleteAll, legendMoreId, stylePop, activeLegendRowId]); // cancelDrawingSettings via closure

  // Price scale mode (A = auto fit, L = logarithmic).
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    try {
      const mode = chartSettings.scalePercent ? PriceScaleMode.Percentage
        : logScale ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal;
      chart.priceScale('right').applyOptions({ autoScale: autoScaleOn, mode, invertScale: !!chartSettings.scaleInvert });
      chart.priceScale('left').applyOptions({ autoScale: autoScaleOn, mode, invertScale: !!chartSettings.scaleInvert });
    } catch { /* ignore */ }
  }, [autoScaleOn, logScale, chartSettings.scalePercent, chartSettings.scaleInvert]);

  // Collapsed / restored indicator panes.
  useEffect(() => {
    panesCollapsedRef.current = panesCollapsed;
    balancePanes();
  }, [panesCollapsed, balancePanes]);

  // Saved pane heights (server prefs landing after first paint) reapply.
  useEffect(() => { balancePanes(); }, [paneHeights, balancePanes]);

  // Separator-drag tracking: LW exposes no pane-resize event and owns
  // the live resize itself, so we only (a) mark the drag so rebalancing
  // stays out of the way, (b) follow it with rAF-throttled label
  // refreshes, and (c) capture heights on release (window, so releasing
  // outside the chart still saves). Touch included via pointer events.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;
    const down = (event) => {
      try {
        const rect = stage.getBoundingClientRect();
        const y = (event.clientY ?? 0) - rect.top;
        const tops = (livePaneBoxesRef.current?.() || []).map((b) => b.top);
        const idx = separatorIndexAtY(y, tops);
        paneDragRef.current = idx;
        if (idx != null) stage.classList.add('is-pane-dragging');
      } catch { paneDragRef.current = null; }
    };
    // In-pane labels follow the separator live, one refresh per frame.
    const move = () => { if (paneDragRef.current != null) schedulePaneTopsRef.current?.(); };
    const up = () => {
      if (paneDragRef.current == null) return;
      paneDragRef.current = null;
      stage.classList.remove('is-pane-dragging');
      capturePaneHeightsRef.current?.();
      schedulePaneTopsRef.current?.();
    };
    stage.addEventListener('pointerdown', down, true);
    stage.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    return () => {
      stage.removeEventListener('pointerdown', down, true);
      stage.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
      stage.classList.remove('is-pane-dragging');
    };
  }, []);

  // Comparison indicators: fetch second symbol with existing feeds.
  const compareCandlesRef = useRef(new Map()); // symbol -> candles
  const [compareRev, setCompareRev] = useState(0);
  const [compareError, setCompareError] = useState('');
  const compareSymbols = [...new Set(activeIndicators
    .filter((x) => INDICATOR_DEFS[x]?.inputs?.some((i) => i.key === 'compareSymbol'))
    .map((id) => indicatorSettingsFor(indicatorSettings, id).inputs.compareSymbol || 'BTCUSDT'))];
  const compareKey = compareSymbols.join(',');
  useEffect(() => {
    if (!compareKey) { compareCandlesRef.current = new Map(); setCompareError(''); return undefined; }
    if (!feedRef.current.capabilities.comparison || !feedRef.current.loadCandles) { compareCandlesRef.current = new Map(); setCompareError('Comparison data is unavailable on this chart'); return undefined; }
    let alive = true;
    (async () => {
      const next = new Map();
      const errors = [];
      for (const sym of compareKey.split(',')) {
        try {
          // eslint-disable-next-line no-await-in-loop
          const { candles } = await feedRef.current.loadCandles({
            symbol: sym, timeframe, count: INITIAL_HISTORY,
          });
          next.set(sym, candles || []);
          if (!candles?.length) errors.push(sym);
        } catch { next.set(sym, []); errors.push(sym); }
      }
      if (!alive) return;
      compareCandlesRef.current = next;
      setCompareError(errors.length ? `Comparison data unavailable for ${errors.join(', ')}` : '');
      setCompareRev((v) => v + 1);
    })();
    return () => { alive = false; };
  }, [compareKey, timeframe, feedDesc.key]);

  // ── built-in indicators (all Strategy Builder indicator types) ─────────────
  const applyBuiltinIndicators = useCallback(() => {
    const chart = chartRef.current;
    const candles = candlesDataRef.current;
    if (!chart || !candles?.length) return;
    const wanted = activeIndicators.filter((id) => CHART_INDICATOR_IDS.has(id) && id !== 'volume');
    for (const [id, entry] of [...builtinSeriesRef.current.entries()]) {
      if (wanted.includes(id)) continue;
      entry.series.forEach((s) => { try { chart.removeSeries(s); } catch { /* already gone */ } });
      builtinSeriesRef.current.delete(id);
      legendDataRef.current.delete(id);
    }
    const readout = {};
    for (const id of wanted) {
      const cmpSym = indicatorSettingsFor(indicatorSettings, id).inputs.compareSymbol;
      const spec = buildChartIndicator(id, candles, indicatorSettings, {
        compareCandles: (cmpSym && compareCandlesRef.current.get(cmpSym)) || [],
      });
      if (!spec) continue;
      const prev = builtinSeriesRef.current.get(id);
      const sig = spec.series.map((x) => `${x.key}:${x.kind}`).join('|');
      if (!prev || prev.pane !== !!spec.pane || prev.sig !== sig) {
        if (prev) prev.series.forEach((s) => { try { chart.removeSeries(s); } catch { /* already gone */ } });
        let paneApi = null;
        if (spec.pane) {
          try { paneApi = chart.addPane(); } catch { paneApi = null; continue; }
        }
        const series = [];
        for (const s of spec.series) {
          const kind = s.kind === 'hist' ? HistogramSeries : LineSeries;
          // Pane indicators get their OWN price scale (unique id): sharing
          // the default 'right' scale let main-pane scale mode/margins and
          // other panes corrupt oscillator scaling (Stoch axis 0-400).
          const opts = { priceLineVisible: false, lastValueVisible: !!spec.pane, crosshairMarkerVisible: false, ...s.options,
            visible: effectiveVisible(id, s.visible !== false),
            ...(spec.pane ? { priceScaleId: `ind-${id}` } : {}),
            ...(s.kind === 'hist' ? { base: 0 } : {}) };
          let ser;
          try { ser = paneApi ? paneApi.addSeries(kind, opts) : chart.addSeries(kind, opts); } catch { continue; }
          if (s.data) { try { ser.setData(s.data); } catch { /* skip malformed series */ } }
          series.push(ser);
        }
        if (!series.length) continue;
        if (spec.guides) {
          for (const price of spec.guides) {
            try {
              series[0].createPriceLine({ price, color: 'rgba(255,255,255,0.16)', lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false, title: '' });
            } catch { /* ignore guide */ }
          }
        }
        // Range provider on EVERY series: LW merges autoscale across the
        // pane, so provider-only-on-first let %D/signal rescale the pane.
        if (spec.range) for (const ser of series) { try { ser.applyOptions({ autoscaleInfoProvider: () => ({ priceRange: spec.range }) }); } catch { /* ignore */ } }
        if (spec.pane) { try { series[0].priceScale().applyOptions({ autoScale: true, mode: PriceScaleMode.Normal, scaleMargins: spec.margins || { top: 0.12, bottom: 0.12 } }); } catch { /* ignore */ } }
        builtinSeriesRef.current.set(id, { series, pane: !!spec.pane, sig, seriesVisible: spec.series.map((x) => x.visible !== false) });
      } else {
        prev.seriesVisible = spec.series.map((x) => x.visible !== false);
        spec.series.forEach((s, i) => {
          try {
            prev.series[i]?.setData(s.data);
            prev.series[i]?.applyOptions({ ...s.options, visible: effectiveVisible(id, s.visible !== false) });
          } catch { /* ignore */ }
        });
        if (spec.range) for (const ser of prev.series) { try { ser.applyOptions({ autoscaleInfoProvider: () => ({ priceRange: spec.range }) }); } catch { /* ignore */ } }
        if (spec.pane && prev.series[0]) { try { prev.series[0].priceScale().applyOptions({ autoScale: true, mode: PriceScaleMode.Normal, scaleMargins: spec.margins || { top: 0.12, bottom: 0.12 } }); } catch { /* ignore */ } }
      }
      // Legend readout: last finite value of each series, coloured like the line.
      const reg = CHART_INDICATORS.find((i) => i.id === id);
      const parts = { name: reg?.short || id, params: indicatorParamsLabel(id, indicatorSettings) };
      const values = spec.series.map((s) => {
        let val = null;
        for (let k = s.data.length - 1; k >= 0; k -= 1) {
          const p = s.data[k];
          if (p && Number.isFinite(p.value)) { val = p.value; break; }
        }
        return { color: s.options?.color || reg?.color || ADC.brand, text: fmtIndValue(val) };
      });
      readout[id] = { id, name: parts.name, params: parts.params, values, title: reg?.label || id, pane: !!spec.pane };
      legendDataRef.current.set(id, spec.series.map((x) => x.data));
    }
    const nextRows = [];
    if (activeIndicators.includes('volume')) {
      legendDataRef.current.set('volume', [
        candles.map((c) => ({ time: c.time, value: Number(c.volume) || 0 })),
        volumeMaPoints(candles),
      ]);
      const lastC = candles[candles.length - 1];
      const up = lastC.close >= lastC.open;
      nextRows.push({
        id: 'volume', name: 'Volume', params: '', title: 'Volume',
        values: [
          { color: up ? 'rgba(8,153,129,0.5)' : 'rgba(242,54,69,0.5)', text: fmtCompactVol(lastC.volume) },
          { color: '#2962ff', text: fmtCompactVol(candles.slice(-20).reduce((a, c) => a + (Number(c.volume) || 0), 0) / Math.min(20, candles.length)) },
        ],
      });
    }
    for (const id of activeIndicators) {
      if (id === 'volume') continue;
      if (readout[id]) nextRows.push(readout[id]);
    }
    setLegendRows((prev) => (JSON.stringify(prev) === JSON.stringify(nextRows) ? prev : nextRows));
    balancePanes();
    updateAxisW();
  }, [activeIndicators, balancePanes, updateAxisW, indicatorSettings, effectiveVisible]);

  useEffect(() => { applyBuiltinIndicators(); }, [applyBuiltinIndicators, candlesRev, compareRev]);

  // Volume visibility (kept as its own bottom histogram overlay)
  useEffect(() => {
    const on = activeIndicators.includes('volume');
    volumeRef.current?.applyOptions({ visible: on && effectiveVisible('volume') });
    volumeMaRef.current?.applyOptions({ visible: on && effectiveVisible('volume') });
  }, [activeIndicators, effectiveVisible, hiddenIndicators, indicatorsHidden]);

  // ── custom indicators (Indicator Builder) ────────────────────────────────────
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return undefined;
    const activeIds = activeIndicators
      .filter((id) => typeof id === 'string' && id.startsWith('custom:'))
      .map((id) => id.slice(7));
    const removeEntry = (id) => {
      const old = customSeriesRef.current.get(id);
      if (!old) return;
      if (old.zonePrimitives && candlesSeriesRef.current) {
        old.zonePrimitives.forEach((p) => { try { candlesSeriesRef.current.detachPrimitive(p); } catch { /* already detached */ } });
      }
      old.series.forEach((s) => { try { chart.removeSeries(s); } catch { /* already gone */ } });
      customSeriesRef.current.delete(id);
      customLegendDataRef.current.delete(`custom:${id}`);
      setCustomRows((prev) => prev.filter((r) => r.id !== `custom:${id}`));
      balancePanes();
    };
    for (const [id] of [...customSeriesRef.current.entries()]) {
      if (!activeIds.includes(id) || !customIndicators.some((x) => String(x._id) === id)) removeEntry(id);
    }
    if (!activeIds.length) { setCustomRows((prev) => (prev.length ? [] : prev)); return undefined; }
    // Trim payload: preview only needs recent history, not 20k bars/poll.
    const candles = (customCandlesRef.current || []).slice(-2000);
    if (!candles?.length) return undefined;
    const list = customIndicators.filter((ind) => activeIds.includes(String(ind._id)));
    if (!list.length) return undefined;
    let cancelled = false;
    const req = ++customReqRef.current;
    const priceRange = candlePriceRange(candles);

    const draw = (ind, result) => {
      const id = String(ind._id);
      // Update in place when shape is unchanged (no pane/series churn on poll).
      const existing = customSeriesRef.current.get(id);
      const style0 = result.style || 'line';
      if (existing && existing.style === style0 && existing.series?.length
        && style0 !== 'zone' && style0 !== 'band') {
        const pts = (result.series || [])
          .filter((p) => p && Number.isFinite(Number(p.value)))
          .map((p) => ({ time: p.time, value: Number(p.value),
            ...(style0 === 'histogram' ? { color: withAlpha(existing.meta?.color || '#2b7fff', 0.85) } : {}) }));
        if (pts.length) {
          try {
            existing.series[0].setData(pts);
            existing.series[0].applyOptions({ visible: effectiveVisible(`custom:${id}`) });
            const rowName0 = ind.output?.label || ind.name || 'Custom';
            customLegendDataRef.current.set(`custom:${id}`, [pts]);
            setCustomRows((prev) => [...prev.filter((r) => r.id !== `custom:${id}`),
              { id: `custom:${id}`, name: rowName0, params: '', title: ind.name || rowName0,
                pane: !!existing.pane, values: [{ color: existing.meta?.color || '#2b7fff',
                  text: fmtIndValue(pts[pts.length - 1].value) }] }]);
            return;
          } catch { /* fall through to recreate */ }
        }
      }
      removeEntry(id);
      const meta = result.meta || {};
      const color = meta.color || ind.output?.color || '#2b7fff';
      const lineWidth = Math.max(1, Math.min(4, Number(meta.thickness) || 2));
      const lineStyle = LW_LINE_STYLE[meta.lineStyle] || LineStyle.Solid;
      const style = result.style || 'line';
      const rowName = ind.output?.label || ind.name || 'Custom';
      const pushRow = (valueText, vColor, dataPoints = null, inPane = false) => {
        if (dataPoints) customLegendDataRef.current.set(`custom:${id}`, [dataPoints]);
        setCustomRows((prev) => {
          const rest = prev.filter((r) => r.id !== `custom:${id}`);
          return [...rest, { id: `custom:${id}`, name: rowName, params: '', title: ind.name || rowName, pane: inPane, values: [{ color: vColor || color, text: valueText }] }];
        });
      };
      const lastValueOf = (points) => {
        for (let k = (points || []).length - 1; k >= 0; k -= 1) {
          const p = points[k];
          if (p && Number.isFinite(Number(p.value))) return Number(p.value);
        }
        return null;
      };
      if (style === 'zone') {
        const target = candlesSeriesRef.current;
        if (!target) return;
        const primitive = createZonePrimitive(result.zones || [], candles[candles.length - 1]?.time);
        try { target.attachPrimitive(primitive); } catch { return; }
        customSeriesRef.current.set(id, { series: [], style: 'zone', meta, zonePrimitives: [primitive], zoneAttached: true });
        if (!effectiveVisible(`custom:${id}`)) applyIndicatorVisibility();
        pushRow('—', color);
        return;
      }
      const isBool = Boolean(result.isBoolean || meta.isBoolean);
      const series = [];
      const baseOpts = { color, lineWidth, lineStyle, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false };
      const toPoints = (points) => (points || [])
        .filter((p) => p && Number.isFinite(Number(p.value)))
        .map((p) => ({ time: p.time, value: Number(p.value) }));
      const upperPoints = toPoints(result.band?.upper?.series);
      const lowerPoints = toPoints(result.band?.lower?.series);
      const mainPoints = toPoints(result.series);
      const valueRange = numericRange(style === 'band'
        ? [...upperPoints.map((p) => p.value), ...lowerPoints.map((p) => p.value)]
        : mainPoints.map((p) => p.value));
      if (!valueRange) return;
      const inPane = isBool || style === 'oscillator' || style === 'histogram'
        || result.autoPane === true || !overlapsPriceRange(valueRange, priceRange);

      if (!inPane) {
        if (style === 'band') {
          const upper = chart.addSeries(LineSeries, baseOpts); upper.setData(upperPoints);
          const lower = chart.addSeries(LineSeries, baseOpts); lower.setData(lowerPoints);
          series.push(upper, lower);
        } else {
          const s = chart.addSeries(LineSeries, baseOpts); s.setData(mainPoints);
          series.push(s);
        }
        customSeriesRef.current.set(id, { series, style, meta });
        series.forEach((s) => { try { s.applyOptions({ visible: effectiveVisible(`custom:${id}`) }); } catch { /* gone */ } });
        pushRow(fmtIndValue(lastValueOf(mainPoints.length ? mainPoints : upperPoints)), color, mainPoints.length ? mainPoints : upperPoints);
        return;
      }

      const pane = chart.addPane();
      const paneOpts = { ...baseOpts, lastValueVisible: style !== 'histogram', priceScaleId: `custom-${id}` };
      if (style === 'histogram') {
        const barColor = withAlpha(color, 0.85);
        const s = pane.addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: false, base: 0, priceScaleId: `custom-${id}` });
        s.setData(mainPoints.map((p) => ({ time: p.time, value: p.value, color: barColor })));
        series.push(s);
      } else if (style === 'band') {
        const upper = pane.addSeries(LineSeries, paneOpts); upper.setData(upperPoints);
        const lower = pane.addSeries(LineSeries, paneOpts); lower.setData(lowerPoints);
        series.push(upper, lower);
      } else {
        const min = Number(meta.min); const max = Number(meta.max);
        let bounds = null;
        if (isBool) bounds = { minValue: -0.08, maxValue: 1.08 };
        else if (style === 'oscillator' && Number.isFinite(min) && Number.isFinite(max) && max > min) bounds = { minValue: min, maxValue: max };
        const s = pane.addSeries(LineSeries, bounds ? { ...paneOpts, autoscaleInfoProvider: () => ({ priceRange: bounds }) } : paneOpts);
        s.setData(mainPoints);
        const guides = isBool ? [0, 1] : (bounds ? [min, max] : []);
        for (const price of [...new Set(guides)]) {
          try {
            s.createPriceLine({ price, color: 'rgba(255,255,255,0.18)', lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false, title: '' });
          } catch { /* ignore price lines */ }
        }
        series.push(s);
      }
      try { series[0].priceScale().applyOptions({ autoScale: true, mode: PriceScaleMode.Normal, scaleMargins: { top: 0.16, bottom: 0.1 } }); } catch { /* ignore */ }
      balancePanes();
      customSeriesRef.current.set(id, { series, style, meta, pane: pane.paneIndex() });
      series.forEach((s) => { try { s.applyOptions({ visible: effectiveVisible(`custom:${id}`) }); } catch { /* gone */ } });
      pushRow(fmtIndValue(lastValueOf(mainPoints.length ? mainPoints : upperPoints)), color, mainPoints.length ? mainPoints : upperPoints, true);
    };

    (async () => {
      for (const ind of list) {
        try {
          const d = await api.post('/api/indicators/preview', { name: ind.name, steps: ind.steps, candles, allowLookAhead: false });
          if (cancelled || req !== customReqRef.current) return;
          if (d?.result) draw(ind, d.result);
          else throw new Error('empty result');
        } catch {
          if (cancelled || req !== customReqRef.current) return;
          const cid = `custom:${ind._id}`;
          setCustomRows((prev) => [...prev.filter((r) => r.id !== cid),
            { id: cid, name: ind.output?.label || ind.name || 'Custom', params: '',
              title: ind.name || 'Custom', values: [{ color: '#F23645', text: 'error' }] }]);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [activeIndicators, customIndicators, candlesRev, balancePanes, effectiveVisible, applyIndicatorVisibility]);

  // ── apply candles to chart ────────────────────────────────────────────────────
  const visibleBarsForWidth = useCallback(() => {
    const chart = chartRef.current;
    const pane = chart?.paneSize(0);
    const w = pane?.width || stageRef.current?.clientWidth || 800;
    return Math.max(48, Math.min(260, Math.round(w / 7.2)));
  }, []);

  const applyCandles = useCallback((nextCandles, { resetView = false } = {}) => {
    const chart = chartRef.current;
    if (!chart || !candlesSeriesRef.current) return;
    const prevRange = chart.timeScale().getVisibleLogicalRange();
    const prevCount = candlesDataRef.current.length;
    // Don't let setData's transient scroll events auto-load older history.
    autoLoadArmedRef.current = false;
    if (armTimerRef.current) { clearTimeout(armTimerRef.current); armTimerRef.current = null; }
    candlesDataRef.current = nextCandles;
    customCandlesRef.current = nextCandles;
    const last = nextCandles[nextCandles.length - 1];
    const first = nextCandles[0];
    // Crypto price precision follows the traded price (2 decimals for BTC,
    // 5–6 for SOL/DOGE, 9–10 for micro-price coins like PEPE) so the axis,
    // last-price tag and grid TP/SL labels never collapse to 0.00.
    if (!isForex && last && Number(last.close) > 0) {
      const px = Math.abs(Number(last.close));
      const prefPrecision = chartSettingsRef.current?.precision;
      const precision = prefPrecision !== 'auto' && prefPrecision != null
        ? Number(prefPrecision)
        : precisionForPrice(px);
      try {
        const curFmt = candlesSeriesRef.current.options?.()?.priceFormat || null;
        if (!curFmt || curFmt.precision !== precision) {
          candlesSeriesRef.current.applyOptions({ priceFormat: { type: 'price', precision, minMove: 10 ** -precision } });
        }
      } catch { /* ignore */ }
    }
    const sig = last ? `${nextCandles.length}:${first?.time}:${last.time}:${last.close}` : '';
    if (sig !== customSigRef.current) {
      customSigRef.current = sig;
      setCandlesRev((v) => v + 1);
    }
    try {
      candlesSeriesRef.current.setData(buildSeriesData(mainTypeRef.current, nextCandles, chartSettingsRef.current?.priceSource));
    } catch { /* ignore malformed series data */ }
    const csVol = effectiveChartSettings(chartSettingsRef.current);
    volumeRef.current?.setData(nextCandles.map((c) => ({
      time: c.time, value: Number(c.volume) || 0,
      color: withAlpha(c.close >= c.open ? csVol.volumeUpColor : csVol.volumeDownColor, 0.32),
    })));
    volumeMaRef.current?.setData(volumeMaPoints(nextCandles));
    // Amber dashed last-price line + axis tag (Altrady-style).
    if (lastPriceLineRef.current) {
      try { candlesSeriesRef.current.removePriceLine(lastPriceLineRef.current); } catch { /* already gone */ }
      lastPriceLineRef.current = null;
    }
    const shownLast = last ? lastDisplayCandle(mainTypeRef.current, nextCandles) : null;
    if (shownLast && csVol.priceLine) {
      try {
        lastPriceLineRef.current = candlesSeriesRef.current.createPriceLine({
          price: shownLast.close, color: csVol.priceLineColor, lineWidth: 1,
          lineStyle: LW_LINE_STYLE[csVol.priceLineStyle] ?? LineStyle.Dashed,
          axisLabelVisible: csVol.priceLabel, title: '',
        });
      } catch { /* ignore */ }
    }
    const n = nextCandles.length;
    if (resetView && n) {
      chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - visibleBarsForWidth()), to: n + 6 });
    } else if (prevRange) {
      chart.timeScale().setVisibleLogicalRange(followLiveEdgeRange(prevRange, prevCount, n));
    }
    setHistoryStats((prev) => (
      prev.count === n && prev.oldest === (first?.time || null) && prev.newest === (last?.time || null)
        ? prev : { count: n, oldest: first?.time || null, newest: last?.time || null }
    ));
    updateAxisW();
    armTimerRef.current = setTimeout(() => { autoLoadArmedRef.current = true; }, 650);
  }, [visibleBarsForWidth, updateAxisW]);

  // Initial history load (deep) + live poll that keeps older bars intact.
  useEffect(() => {
    if (!symbol || isStatic || !feedRef.current.loadCandles) return undefined;
    let cancelled = false;
    // CHART-01/02: bump identity generation; stale async completions for
    // the previous symbol/timeframe are discarded, and old candles are
    // cleared synchronously so the poll can never merge into them.
    const guard = generationGuardRef.current;
    const gen = guard.bump(chartIdentityKey({ exchange, category, testnet, symbol, timeframe }));
    candlesDataRef.current = [];
    customCandlesRef.current = [];
    setHoverCandle(null);
    setHoverAxis(null);
    setLegendRows([]);
    setCustomRows([]);
    legendDataRef.current = new Map();
    customLegendDataRef.current = new Map();
    if (lastPriceLineRef.current && candlesSeriesRef.current) {
      try { candlesSeriesRef.current.removePriceLine(lastPriceLineRef.current); } catch { /* gone */ }
      lastPriceLineRef.current = null;
    }
    for (const line of [...priceLinesRef.current, ...gridLinesRef.current, ...alertLinesRef.current]) {
      try { candlesSeriesRef.current?.removePriceLine(line); } catch { /* gone */ }
    }
    priceLinesRef.current = [];
    gridLinesRef.current = [];
    alertLinesRef.current = [];
    setCandlesRev((v) => v + 1);
    try { candlesSeriesRef.current?.setData([]); } catch { /* series not ready */ }
    try { volumeRef.current?.setData([]); volumeMaRef.current?.setData([]); } catch { /* ignore */ }
    // Old-symbol indicator series must not linger under the new label.
    for (const entry of [...builtinSeriesRef.current.values(), ...customSeriesRef.current.values()]) {
      const seriesList = Array.isArray(entry?.series) ? entry.series : [entry?.series || entry];
      for (const srs of seriesList) { try { srs?.setData?.([]); } catch { /* ignore */ } }
    }
    setHistoryStats({ count: 0, oldest: null, newest: null });
    setLoading(true);
    setChartError('');
    setActiveRange(null);
    setOlderBusy(false);
    hasMoreRef.current = true;
    loadingOlderRef.current = false;
    rangeLoadingRef.current = false;
    customSigRef.current = '';

    (async () => {
      try {
        const { candles, hasMore: more } = await feedRef.current.loadCandles({
          symbol, timeframe, count: INITIAL_HISTORY,
        });
        if (cancelled || !guard.isCurrent(gen) || !candlesSeriesRef.current) return;
        initialLoadedGenRef.current = gen;
        hasMoreRef.current = !!more;
        if (isForex) {
          candlesSeriesRef.current.applyOptions({ priceFormat: { type: 'price', precision: fxPrecision, minMove: 10 ** -fxPrecision } });
        }
        applyCandles(candles || [], { resetView: true });
        setLoading(false);
        setChartError('');
      } catch (error) {
        if (cancelled || !guard.isCurrent(gen)) return;
        setLoading(false);
        setChartError(error.message || 'Chart unavailable');
      }
    })();

    const timer = feedRef.current.pollLatest ? setInterval(async () => {
      // CHART-01/02: poll only after this generation's initial load, and
      // never overlap polls (out-of-order responses cannot regress data).
      if (cancelled || document.hidden || loadingOlderRef.current || rangeLoadingRef.current) return;
      if (initialLoadedGenRef.current !== gen || pollInFlightRef.current) return;
      pollInFlightRef.current = true;
      try {
        const latest = await feedRef.current.pollLatest({ symbol, timeframe, limit: 300 });
        if (cancelled || !guard.isCurrent(gen) || !latest.length || !candlesSeriesRef.current) return;
        const existing = candlesDataRef.current;
        const lastExisting = existing[existing.length - 1];
        const lastNew = latest[latest.length - 1];
        if (lastExisting && lastNew && lastExisting.time === lastNew.time
          && lastExisting.close === lastNew.close && lastExisting.high === lastNew.high
          && lastExisting.low === lastNew.low && lastExisting.volume === lastNew.volume
          && existing.length >= latest.length) return;
        const merged = mergeCandleSets(existing, latest);
        if (merged.length === existing.length && lastExisting && lastNew
          && lastExisting.time === lastNew.time && lastExisting.close === lastNew.close
          && lastExisting.high === lastNew.high && lastExisting.low === lastNew.low) return;
        applyCandles(merged);
      } catch { /* keep showing the last good candles */ } finally {
        pollInFlightRef.current = false;
      }
    }, feedRef.current.pollMs || 6000) : null;

    // Custom feeds may push updates instead of (or as well as) polling.
    let unsubscribe = null;
    if (feedRef.current.subscribe) {
      try {
        unsubscribe = feedRef.current.subscribe({ symbol, timeframe }, (incoming) => {
          if (cancelled || !guard.isCurrent(gen) || initialLoadedGenRef.current !== gen) return;
          const rows = Array.isArray(incoming) ? incoming : incoming?.candles;
          if (!rows?.length) return;
          applyCandles(mergeCandleSets(candlesDataRef.current, rows));
        });
      } catch { unsubscribe = null; }
    }

    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
      if (typeof unsubscribe === 'function') { try { unsubscribe(); } catch { /* ignore */ } }
    };
  }, [symbol, exchange, category, testnet, timeframe, isForex, fxPrecision, applyCandles, isStatic, feedDesc.key]);

  // Static (backtest) candles: apply exactly the caller's window, reveal
  // growth follows the live edge like replay; never fetch or poll.
  useEffect(() => {
    if (!isStatic || !candlesSeriesRef.current) return;
    hasMoreRef.current = false;
    const identity = `${symbol}|${timeframe}|${staticCandles[0]?.time || 0}`;
    const firstApply = staticAppliedRef.current !== identity;
    staticAppliedRef.current = identity;
    applyCandles(staticCandles, { resetView: firstApply });
    setLoading(false);
    setChartError(staticCandles.length ? '' : feedRef.current.emptyMessage);
  }, [isStatic, staticCandles, symbol, timeframe, seriesVersion, applyCandles]);

  // Caller trade markers (backtest entry/TP/SL/rule arrows).
  useEffect(() => {
    const series = candlesSeriesRef.current;
    if (!series) return;
    try {
      if (!markersPluginRef.current || markersPluginRef.current.series !== series) {
        markersPluginRef.current = { series, plugin: createSeriesMarkers(series, []) };
      }
      const markers = [...(chartMarkers || [])]
        .filter((m) => Number.isFinite(Number(m.time)))
        .sort((a, b) => a.time - b.time);
      markersPluginRef.current.plugin.setMarkers(markers);
    } catch { /* markers are best-effort */ }
  }, [chartMarkers, seriesVersion, candlesRev]);

  // Caller price lines (selected backtest trade Entry/SL/TP/Exit).
  useEffect(() => {
    const series = candlesSeriesRef.current;
    if (!series) return;
    for (const line of overlayLinesRef.current) {
      try { series.removePriceLine(line); } catch { /* gone */ }
    }
    overlayLinesRef.current = [];
    for (const spec of chartPriceLines || []) {
      if (!(Number(spec.price) > 0)) continue;
      try {
        overlayLinesRef.current.push(series.createPriceLine({
          price: Number(spec.price), color: spec.color || '#2b7fff',
          lineWidth: spec.lineWidth || 1,
          lineStyle: LW_LINE_STYLE[spec.lineStyle] ?? LineStyle.Dashed,
          axisLabelVisible: spec.axisLabelVisible !== false,
          title: spec.title || '',
        }));
      } catch { /* series recreated next pass */ }
    }
  }, [chartPriceLines, seriesVersion]);

  // Caller visible logical range (zoom to selected trade / fit all).
  useEffect(() => {
    if (!chartVisibleRange || !chartRef.current) return;
    const { from, to } = chartVisibleRange;
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return;
    try { chartRef.current.timeScale().setVisibleLogicalRange({ from, to }); } catch { /* ignore */ }
  }, [chartVisibleRange, seriesVersion]);

  // Load one older page (1,000 bars) while preserving the visible window.
  // Hard cap: 20,000 candles per chart.
  const loadOlderHistory = useCallback(async () => {
    const chart = chartRef.current;
    const current = candlesDataRef.current;
    const guard = generationGuardRef.current;
    const gen = guard.current();
    if (isStatic || !feedRef.current.capabilities.olderHistory || !feedRef.current.loadCandles || loadingOlderRef.current || !hasMoreRef.current || current.length >= MAX_HISTORY || !chart) return 0;
    const wantCount = Math.min(OLDER_PAGE, MAX_HISTORY - current.length);
    loadingOlderRef.current = true;
    setOlderBusy(true);
    try {
      const oldest = current[0];
      const { candles: olderRaw, hasMore: morePage } = await feedRef.current.loadCandles({
        symbol, timeframe, count: wantCount, before: oldest.time,
      });
      // CHART-01/02: identity changed mid-flight — discard, touch nothing.
      if (!guard.isCurrent(gen)) return 0;
      const older = (olderRaw || []).filter((c) => c.time < oldest.time);
      if (!older.length) {
        hasMoreRef.current = false;
        return 0;
      }
      const range = chart.timeScale().getVisibleLogicalRange();
      const merged = mergeCandleSets(older, candlesDataRef.current);
      const added = merged.length - candlesDataRef.current.length;
      if (added <= 0) { hasMoreRef.current = false; return 0; }
      applyCandles(merged);
      if (range) chart.timeScale().setVisibleLogicalRange({ from: range.from + added, to: range.to + added });
      hasMoreRef.current = !!morePage && merged.length < MAX_HISTORY && older.length >= 10;
      return added;
    } catch { return 0; } finally {
      // Only the current generation owns the busy flags.
      if (guard.isCurrent(gen)) {
        loadingOlderRef.current = false;
        setOlderBusy(false);
      }
    }
  }, [symbol, timeframe, applyCandles, isStatic]);
  loadOlderRef.current = loadOlderHistory;

  // Altrady-style bottom range shortcuts. Loads older history when needed
  // (up to 20,000 candles) then frames the requested window.
  async function applyRange(key) {
    const chart = chartRef.current;
    if (!chart || !candlesDataRef.current.length || rangeLoadingRef.current) return;
    const genGuard = generationGuardRef.current;
    const gen = genGuard.current();
    setActiveRange(key);
    rangeLoadingRef.current = true;
    try {
      if (key === 'ALL') {
        let guard = 0;
        while (hasMoreRef.current && candlesDataRef.current.length < MAX_HISTORY && guard < 26) {
          // eslint-disable-next-line no-await-in-loop
          const added = await loadOlderHistory();
          guard += 1;
          if (!added) break;
        }
        if (!genGuard.isCurrent(gen)) return; // CHART-01/02 stale range load
        const n = candlesDataRef.current.length;
        chart.timeScale().setVisibleLogicalRange({ from: 0, to: n + 2 });
        return;
      }
      const def = CHART_RANGES.find((r) => r.key === key);
      if (!def) return;
      const sec = key === 'YTD'
        ? Math.max(86400, (Date.now() - Date.UTC(new Date().getUTCFullYear(), 0, 1)) / 1000)
        : def.seconds;
      const bars = Math.ceil(sec / (timeframeMinutes * 60));
      const target = Math.min(MAX_HISTORY, bars + 2);
      let guard = 0;
      while (candlesDataRef.current.length < target && hasMoreRef.current && guard < 26) {
        // eslint-disable-next-line no-await-in-loop
        const added = await loadOlderHistory();
        guard += 1;
        if (!added) break;
      }
      if (!genGuard.isCurrent(gen)) return;
      const n = candlesDataRef.current.length;
      chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - bars), to: n + 6 });
    } finally {
      if (genGuard.isCurrent(gen)) rangeLoadingRef.current = false;
    }
  }

  // ── position entry/SL/TP price lines + draggable SL/TP handles ─────────────
  useEffect(() => {
    const series = candlesSeriesRef.current;
    if (!series) return;
    for (const line of priceLinesRef.current) {
      try { series.removePriceLine(line); } catch { /* already removed */ }
    }
    priceLinesRef.current = [];
    levelLineRefs.current = {};
    // Settings > Trading > Positions / Order labels.
    if (!chartSettings.tradingPositions) return;
    const entry = Number(position?.avgPrice ?? position?.entryPrice) || 0;
    const addLine = (key, price, color, title, style) => {
      if (!(price > 0)) return;
      const line = series.createPriceLine({
        price, color, lineWidth: 1, lineStyle: style,
        axisLabelVisible: chartSettings.tradingOrderLabels,
        title: chartSettings.tradingOrderLabels ? title : '',
      });
      priceLinesRef.current.push(line);
      // Kept so drags can move the line via applyOptions without a
      // React re-render (the old setLevels-per-pointermove was the jank).
      levelLineRefs.current[key] = line;
    };
    addLine('entry', entry, chartSettings.tradingPositionColor, 'ENTRY', LineStyle.Solid);
    addLine('sl', levels.sl, '#ef5350', 'SL', LineStyle.Dashed);
    addLine('tp', levels.tp, '#26a69a', 'TP', LineStyle.Dashed);
  }, [position?.avgPrice, position?.entryPrice, levels.sl, levels.tp, seriesVersion,
    chartSettings.tradingPositions, chartSettings.tradingOrderLabels, chartSettings.tradingPositionColor]); // CHART-08 re-attach after series recreation

  // Price-alert lines: one dashed line per active alert at its price,
  // with an HTML x button (rendered below) to delete it. Reloads from
  // the server list, disappears on trigger/delete.
  useEffect(() => {
    const series = candlesSeriesRef.current;
    if (!series) return;
    for (const line of alertLinesRef.current) {
      try { series.removePriceLine(line); } catch { /* already removed */ }
    }
    alertLinesRef.current = [];
    alertLineMapRef.current = new Map();
    if (!chartSettings.tradingAlerts) return;
    for (const a of priceAlerts) {
      const price = Number(a.targetPrice) || 0;
      if (!(price > 0)) continue;
      try {
        // No axis label: the HTML pill (price + x) sits left of the axis
        // gutter; the LW axis tag overlapped it (garbled R/RTX screenshot).
        const line = series.createPriceLine({
          price, color: '#f0b90b', lineWidth: 1, lineStyle: LineStyle.Dashed,
          axisLabelVisible: false, title: 'ALERT',
        });
        alertLinesRef.current.push(line);
        alertLineMapRef.current.set(a._id, line);
      } catch { /* series recreated next pass */ }
    }
  }, [priceAlerts, seriesVersion, chartSettings.tradingAlerts]);

  // Position alert x buttons on their lines (rAF, clamped to stage).
  useEffect(() => {
    if (!priceAlerts.length || !chartSettings.tradingAlerts) return undefined;
    let frame = 0;
    const place = () => {
      const series = candlesSeriesRef.current;
      const stageH = stageRef.current?.clientHeight || 0;
      for (const a of priceAlerts) {
        if (alertDragRef.current?.id === a._id) continue; // drag owns it
        const node = alertRowRefs.current[a._id];
        if (!node) continue;
        const y = series?.priceToCoordinate(Number(a.targetPrice) || 0);
        if (y == null) { node.style.display = 'none'; continue; }
        node.style.display = 'flex';
        const cy = stageH ? Math.max(14, Math.min(y, stageH - 14)) : y;
        node.style.transform = `translate3d(0, ${cy - node.offsetHeight / 2}px, 0)`;
      }
      frame = window.requestAnimationFrame(place);
    };
    frame = window.requestAnimationFrame(place);
    return () => window.cancelAnimationFrame(frame);
  }, [priceAlerts, chartSettings.tradingAlerts]);

  // ── Spot Grid overlays (buy/sell levels + TP/SL) on top of the Terminal chart ──
  const gridOverlayKey = useMemo(() => {
    if (!gridOverlay) return '';
    return JSON.stringify({
      g: gridOverlay.showGrids !== false,
      l: (gridOverlay.levels || []).map((l) => [Number(l.price), String(l.side || '')]),
      tp: Number(gridOverlay.tp) || 0, sl: Number(gridOverlay.sl) || 0,
      up: Number(gridOverlay.upper) || 0, lo: Number(gridOverlay.lower) || 0,
      tr: (gridOverlay.trades || []).slice(-300).map((t) => [Number(t.time) || 0, String(t.side || 'sell')]),
    });
  }, [gridOverlay]);
  useEffect(() => {
    const series = candlesSeriesRef.current;
    if (!series) return;
    for (const line of gridLinesRef.current) { try { series.removePriceLine(line); } catch { /* already gone */ } }
    gridLinesRef.current = [];
    if (!gridOverlay) {
      try { series.applyOptions({ autoscaleInfoProvider: undefined }); } catch { /* ignore */ }
      return;
    }
    const add = (price, color, title, style, axisLabelVisible = false) => {
      if (!(Number(price) > 0)) return;
      try { gridLinesRef.current.push(series.createPriceLine({ price: Number(price), color, lineWidth: 1, lineStyle: style, axisLabelVisible, title })); } catch { /* ignore */ }
    };
    // Settings > Trading > Open orders (grid levels) / Order labels.
    const orderLabels = chartSettings.tradingOrderLabels;
    if (gridOverlay.showGrids !== false && chartSettings.tradingOpenOrders) {
      for (const l of (gridOverlay.levels || [])) add(Number(l.price), String(l.side) === 'buy' ? '#089981' : '#F23645', '', LineStyle.Solid, false);
    }
    if (Number(gridOverlay.upper) > 0) add(Number(gridOverlay.upper), '#2b7fff', orderLabels ? 'UPPER' : '', LineStyle.Dashed, orderLabels);
    if (Number(gridOverlay.lower) > 0) add(Number(gridOverlay.lower), '#2b7fff', orderLabels ? 'LOWER' : '', LineStyle.Dashed, orderLabels);
    if (Number(gridOverlay.tp) > 0) add(Number(gridOverlay.tp), '#089981', orderLabels ? 'TP' : '', LineStyle.Dashed, orderLabels);
    if (Number(gridOverlay.sl) > 0) add(Number(gridOverlay.sl), '#F23645', orderLabels ? 'SL' : '', LineStyle.Dashed, orderLabels);
    // Let the price scale frame the whole ladder (all grid levels + TP/SL) with
    // the candles, the way Altrady's grid setup chart does.
    const overlayPrices = [
      ...(gridOverlay.showGrids !== false ? (gridOverlay.levels || []).map((l) => Number(l.price)) : []),
      Number(gridOverlay.upper) || 0, Number(gridOverlay.lower) || 0,
      Number(gridOverlay.tp) || 0, Number(gridOverlay.sl) || 0,
    ].filter((v) => Number.isFinite(v) && v > 0);
    try {
      if (overlayPrices.length) {
        const minO = Math.min(...overlayPrices); const maxO = Math.max(...overlayPrices);
        series.applyOptions({
          autoscaleInfoProvider: (original) => {
            let res = null;
            try { res = original ? original() : null; } catch { res = null; }
            let lo = minO; let hi = maxO;
            if (res?.priceRange) {
              lo = Math.min(lo, Number(res.priceRange.minValue)); hi = Math.max(hi, Number(res.priceRange.maxValue));
            }
            if (!(hi > lo)) return res;
            return { ...(res || {}), priceRange: { minValue: lo, maxValue: hi } };
          },
        });
      } else {
        series.applyOptions({ autoscaleInfoProvider: undefined });
      }
    } catch { /* autoscale hint is best-effort */ }
  }, [gridOverlayKey, candlesRev, chartSettings.tradingOpenOrders, chartSettings.tradingOrderLabels]); // eslint-disable-line react-hooks/exhaustive-deps

  // Eyedropper: when armed, the next click on the Terminal chart reports the
  // clicked price (series.coordinateToPrice) back to the Spot Grid setup form.
  useEffect(() => {
    const chart = chartRef.current;
    if (!pickPrice || !onPickPrice || !chart) return undefined;
    const handler = (param) => {
      try {
        const series = candlesSeriesRef.current;
        if (!series || !param || !param.point) return;
        const price = series.coordinateToPrice(param.point.y);
        if (Number.isFinite(price) && price > 0) onPickPrice(price);
      } catch { /* ignore */ }
    };
    let unsub = null;
    try { unsub = chart.subscribeClick(handler); } catch { /* older chart */ }
    return () => { try { if (typeof unsub === 'function') unsub(); } catch { /* ignore */ } };
  }, [pickPrice, onPickPrice, candlesRev]);

  useEffect(() => {
    if (levelDragRef.current) return; // poll must not fight an active drag
    setLevels({
      sl: Number(position?.stopLoss ?? position?.sl) || 0,
      tp: Number(position?.takeProfit ?? position?.tp) || 0,
    });
  }, [position?.symbol, position?.stopLoss, position?.sl, position?.takeProfit, position?.tp]);

  useEffect(() => {
    let frame = 0;
    const place = () => {
      const series = candlesSeriesRef.current;
      const drag = levelDragRef.current;
      const rows = [{ type: 'sl', price: levels.sl, node: slRowRef.current }, { type: 'tp', price: levels.tp, node: tpRowRef.current }];
      for (const { type, price, node } of rows) {
        if (!node) continue;
        if (!(price > 0) || drag?.type === type) continue;
        const y = series?.priceToCoordinate(price);
        if (y == null) { node.style.display = 'none'; continue; }
        node.style.display = 'block';
        // Clamp to the stage edge when the level is off-pane so the pill
        // stays visible and draggable instead of being clipped away.
        const stageH = stageRef.current?.clientHeight || 0;
        const cy = stageH ? Math.max(13, Math.min(y, stageH - 13)) : y;
        node.style.transform = `translate3d(0, ${cy - node.offsetHeight / 2}px, 0)`;
      }
      const entryNode = entryRowRef.current;
      if (entryNode) {
        const entryPrice = Number(position?.avgPrice ?? position?.entryPrice) || 0;
        const ey = entryPrice > 0 ? series?.priceToCoordinate(entryPrice) : null;
        if (ey == null) entryNode.style.display = 'none';
        else {
          const stageH = stageRef.current?.clientHeight || 0;
          const cy = stageH ? Math.max(14, Math.min(ey, stageH - 14)) : ey;
          entryNode.style.display = 'flex';
          entryNode.style.transform = `translate3d(0, ${cy - entryNode.offsetHeight / 2}px, 0)`;
        }
      }
      const btns = bracketBtnRef.current;
      if (btns) {
        const entryPrice = Number(position?.avgPrice ?? position?.entryPrice) || 0;
        const ey = entryPrice > 0 ? series?.priceToCoordinate(entryPrice) : null;
        if (ey == null) btns.style.display = 'none';
        else {
          const stageH = stageRef.current?.clientHeight || 0;
          const cy = stageH ? Math.max(14, Math.min(ey, stageH - 14)) : ey;
          btns.style.display = 'flex';
          btns.style.transform = `translate3d(0, ${cy - btns.offsetHeight / 2}px, 0)`;
        }
      }
      frame = window.requestAnimationFrame(place);
    };
    frame = window.requestAnimationFrame(place);
    return () => window.cancelAnimationFrame(frame);
  }, [levels, position]);

  async function removeLevel(type) {
    if (!position || !onUpdateProtection || savingProtection) return;
    const label = type === 'sl' ? 'stop loss' : 'take profit';
    const ok = await confirm({
      title: `Remove ${label}?`,
      message: `The position will have no ${label}.`,
      confirmLabel: `Remove ${type.toUpperCase()}`, tone: 'danger',
    });
    if (!ok) return;
    const prev = levelsRef.current[type];
    setLevels((cur) => ({ ...cur, [type]: 0 }));
    setSavingProtection(true);
    try {
      await onUpdateProtection(type === 'sl' ? { sl: null } : { tp: null });
      onProtectionNotice?.(`${type.toUpperCase()} removed`, false);
    } catch (e) {
      setLevels((cur) => ({ ...cur, [type]: prev }));
      onProtectionNotice?.(e?.message || `Could not remove ${label} — level restored.`, true);
    } finally { setSavingProtection(false); }
  }
  // ── Smooth drag engine (TP/SL, bracket-create, alert lines, grid) ──
  // Pointermove only records the latest Y; one rAF per frame applies
  // transform + pill text + price-line applyOptions directly on the DOM.
  // No setState during a drag: the old setLevels-per-move re-rendered the
  // whole chart and recreated price lines every event — that was the lag.
  function scheduleDragFrame(drag, clientY, apply) {
    drag.clientY = clientY;
    if (drag.raf) return;
    drag.raf = window.requestAnimationFrame(() => { drag.raf = 0; apply(drag.clientY); });
  }
  function cancelDragFrame(drag) {
    if (drag?.raf) window.cancelAnimationFrame(drag.raf);
    if (drag) drag.raf = 0;
  }
  function paintLevelPill(node, type, price) {
    if (!node) return;
    const priceEl = node.querySelector('.term-level-price');
    if (priceEl) {
      const text = fmtSmartPrice(price, isForex, fxPrecision);
      if (priceEl.textContent !== text) priceEl.textContent = text;
    }
    const pnlEl = node.querySelector('.term-level-pnl');
    if (pnlEl && position) {
      const value = pnlAtPrice({
        entry: Number(position.avgPrice ?? position.entryPrice) || 0, price,
        size: Number(position.size) || 0, side: position.side,
        quoteToAccount: position.quoteToAccountRate === undefined ? 1 : position.quoteToAccountRate,
      });
      if (value == null) { pnlEl.textContent = '—'; pnlEl.className = 'term-level-pnl'; }
      else {
        pnlEl.textContent = `$${Math.abs(value).toFixed(2)}`;
        pnlEl.className = `term-level-pnl ${value >= 0 ? 'up' : 'down'}`;
      }
    }
    try { levelLineRefs.current[type]?.applyOptions({ price }); } catch { /* line recreated on release */ }
  }
  function applyLevelDragY(drag, clientY) {
    const series = candlesSeriesRef.current;
    if (!series || !position) return;
    const y = Math.max(0, Math.min(drag.rect.height - 28, clientY - drag.rect.top));
    const raw = series.coordinateToPrice(y);
    if (raw == null || !(raw > 0)) return;
    const entry = Number(position.avgPrice ?? position.entryPrice) || 0;
    // TERM-38: clamp against executable mark, not just entry — a long SL
    // dragged above mark (but below entry) would close immediately on save.
    const mark = Number(position.markPrice) || livePriceNow();
    const clamped = clampDragLevel({
      type: drag.type, side: position.side, price: raw, entry, mark,
      tick: Math.max(Math.abs(entry) * 0.000005, 0.000001),
    });
    drag.clampMessage = clamped.message;
    drag.price = clamped.price;
    const node = drag.node || (drag.type === 'sl' ? slRowRef.current : tpRowRef.current);
    drag.node = node;
    if (node) {
      node.style.display = 'block';
      node.style.transform = `translate3d(0, ${y - node.offsetHeight / 2}px, 0)`;
      paintLevelPill(node, drag.type, drag.price);
    }
  }
  function beginDrag(type, event) {
    event.preventDefault();
    event.stopPropagation();
    const node = type === 'sl' ? slRowRef.current : tpRowRef.current;
    const rect = stageRef.current?.getBoundingClientRect();
    const price = levelsRef.current[type];
    if (!node || !rect || !(price > 0) || !position) return;
    levelDragRef.current = { type, node, price, startPrice: price, rect, raf: 0, clientY: event.clientY };
    node.classList.add('dragging');
    try { node.setPointerCapture(event.pointerId); } catch { /* ignore */ }
  }
  function moveDrag(event) {
    const drag = levelDragRef.current;
    if (!drag || drag.bracket) return;
    event.preventDefault();
    scheduleDragFrame(drag, event.clientY, (y) => applyLevelDragY(drag, y));
  }
  async function endDrag(event) {
    const drag = levelDragRef.current;
    if (!drag || drag.bracket) return;
    cancelDragFrame(drag);
    applyLevelDragY(drag, event.clientY); // exact release price
    levelDragRef.current = null;
    drag.node?.classList.remove('dragging');
    try { drag.node?.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
    if (!(drag.price > 0) || !onUpdateProtection) return;
    if (drag.price === drag.startPrice) return; // click, no move: nothing to save
    setLevels((cur) => ({ ...cur, [drag.type]: drag.price }));
    setSavingProtection(true);
    try {
      // TERM-38: save only the dragged leg; absent = keep the other leg.
      await onUpdateProtection(drag.type === 'sl' ? { sl: drag.price } : { tp: drag.price });
      if (drag.clampMessage) onProtectionNotice?.(drag.clampMessage, false);
    } catch (e) {
      setLevels({ sl: Number(position?.stopLoss ?? position?.sl) || 0, tp: Number(position?.takeProfit ?? position?.tp) || 0 });
      onProtectionNotice?.(e?.message || 'Could not update SL/TP — level restored.', true);
    } finally { setSavingProtection(false); }
  }
  function cancelLevelDrag(event) {
    const drag = levelDragRef.current;
    if (!drag || drag.bracket) return;
    cancelDragFrame(drag);
    levelDragRef.current = null;
    drag.node?.classList.remove('dragging');
    try { drag.node?.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
    paintLevelPill(drag.node, drag.type, drag.startPrice); // placement rAF repositions
  }

  // Press-and-drag TP/SL creation (manual-backtest pattern): pressing the
  // +TP/+SL button creates the level at a suggested price, it follows the
  // pointer (DOM-only, rAF), releasing saves via the same amend path.
  // Pointer-cancel reverts to unset; nothing is sent.
  function startBracketDrag(type, event) {
    event.preventDefault();
    event.stopPropagation();
    const rect = stageRef.current?.getBoundingClientRect();
    const series = candlesSeriesRef.current;
    if (!rect || !series || !position || !onUpdateProtection) return;
    const entry = Number(position.avgPrice ?? position.entryPrice) || 0;
    const mark = Number(position.markPrice) || livePriceNow();
    const price = suggestedBracketPrice({ type, side: position.side, entry, mark });
    if (!(price > 0)) return;
    const drag = { type, bracket: true, node: null, price, startPrice: 0, rect, raf: 0, clientY: event.clientY };
    levelDragRef.current = drag;
    setLevels((cur) => ({ ...cur, [type]: price })); // mount the pill once
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* ignore */ }
    const onMove = (moveEvent) => {
      moveEvent.preventDefault();
      scheduleDragFrame(drag, moveEvent.clientY, (y) => applyLevelDragY(drag, y));
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };
    const onUp = async (upEvent) => {
      cleanup();
      cancelDragFrame(drag);
      applyLevelDragY(drag, upEvent.clientY);
      if (levelDragRef.current === drag) levelDragRef.current = null;
      drag.node?.classList.remove('dragging');
      if (!(drag.price > 0)) { setLevels((cur) => ({ ...cur, [type]: 0 })); return; }
      setLevels((cur) => ({ ...cur, [type]: drag.price }));
      setSavingProtection(true);
      try {
        await onUpdateProtection(type === 'sl' ? { sl: drag.price } : { tp: drag.price });
        onProtectionNotice?.(`${type.toUpperCase()} set at ${formatCopyPrice(drag.price, isForex ? fxPrecision : precisionForPrice(drag.price))}`, false);
      } catch (e) {
        setLevels((cur) => ({ ...cur, [type]: 0 }));
        onProtectionNotice?.(e?.message || `Could not set ${type.toUpperCase()} — nothing saved.`, true);
      } finally { setSavingProtection(false); }
    };
    const onCancel = () => {
      cleanup();
      cancelDragFrame(drag);
      if (levelDragRef.current === drag) levelDragRef.current = null;
      setLevels((cur) => ({ ...cur, [type]: 0 }));
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  }

  // ENTRY x: close the whole position (Terminal owns the venue call,
  // single-leg only — chartPosition is null with both hedge legs open).
  async function closeEntryPosition() {
    if (!position || !onClosePosition || closingPosition) return;
    const ok = await confirm({
      title: 'Close position?',
      message: `Close the entire ${displaySymbol} position at market?`,
      confirmLabel: 'Close position', tone: 'danger',
    });
    if (!ok) return;
    setClosingPosition(true);
    try { await onClosePosition(); }
    catch (e) { onProtectionNotice?.(e?.message || 'Could not close position — nothing sent or check Positions tab.', true); }
    finally { setClosingPosition(false); }
  }

  // Draggable price-alert line: grab the pill, move up/down, release saves
  // the new price (direction re-derived vs live). Failure restores.
  function paintAlertPill(node, price) {
    const tag = node?.querySelector('.sc-alert-line-tag');
    if (!tag) return;
    const dir = alertDirection(price, livePriceNow());
    tag.textContent = `${dir === 'below' ? '▼' : '▲'} ${formatCopyPrice(price, isForex ? fxPrecision : precisionForPrice(price))}`;
  }
  function applyAlertDragY(drag, clientY) {
    const series = candlesSeriesRef.current;
    if (!series) return;
    const y = Math.max(0, Math.min(drag.rect.height - 20, clientY - drag.rect.top));
    const price = series.coordinateToPrice(y);
    if (price == null || !(price > 0)) return;
    if (Math.abs(clientY - drag.startClientY) > 3) drag.moved = true;
    drag.price = price;
    drag.node.style.transform = `translate3d(0, ${y - drag.node.offsetHeight / 2}px, 0)`;
    paintAlertPill(drag.node, price);
    try { alertLineMapRef.current.get(drag.id)?.applyOptions({ price }); } catch { /* recreated on release */ }
  }
  function beginAlertDrag(alert, event) {
    event.preventDefault();
    event.stopPropagation();
    const node = alertRowRefs.current[alert._id];
    const rect = stageRef.current?.getBoundingClientRect();
    if (!node || !rect) return;
    alertDragRef.current = {
      id: alert._id, node, rect, raf: 0, moved: false,
      price: Number(alert.targetPrice) || 0, startPrice: Number(alert.targetPrice) || 0,
      startDirection: alert.direction, startClientY: event.clientY, clientY: event.clientY,
    };
    node.classList.add('dragging');
    try { node.setPointerCapture(event.pointerId); } catch { /* ignore */ }
  }
  function moveAlertDrag(event) {
    const drag = alertDragRef.current;
    if (!drag) return;
    event.preventDefault();
    scheduleDragFrame(drag, event.clientY, (y) => applyAlertDragY(drag, y));
  }
  async function endAlertDrag(event) {
    const drag = alertDragRef.current;
    if (!drag) return;
    cancelDragFrame(drag);
    applyAlertDragY(drag, event.clientY);
    alertDragRef.current = null;
    drag.node.classList.remove('dragging');
    try { drag.node.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
    if (!drag.moved || drag.price === drag.startPrice) { paintAlertPill(drag.node, drag.startPrice); return; }
    const payload = alertMovePayload(drag.price, livePriceNow());
    if (!payload) {
      paintAlertPill(drag.node, drag.startPrice);
      try { alertLineMapRef.current.get(drag.id)?.applyOptions({ price: drag.startPrice }); } catch { /* ignore */ }
      showToast('Alert price must differ from the current price — alert restored');
      return;
    }
    setPriceAlerts((cur) => cur.map((a) => (a._id === drag.id
      ? { ...a, targetPrice: payload.targetPrice, direction: payload.direction } : a)));
    try {
      const res = await api.patch(`/api/alerts/price/${drag.id}`, payload);
      if (res?.alert) {
        setPriceAlerts((cur) => cur.map((a) => (a._id === drag.id ? res.alert : a)));
      }
      showToast(`Alert moved: ${displaySymbol} ${payload.direction} ${formatCopyPrice(payload.targetPrice, isForex ? fxPrecision : precisionForPrice(payload.targetPrice))}`);
    } catch (e) {
      setPriceAlerts((cur) => cur.map((a) => (a._id === drag.id
        ? { ...a, targetPrice: drag.startPrice, direction: drag.startDirection } : a)));
      showToast(e?.data?.error || e?.message || 'Could not move alert — restored');
      loadPriceAlerts();
    }
  }
  function cancelAlertDrag(event) {
    const drag = alertDragRef.current;
    if (!drag) return;
    cancelDragFrame(drag);
    alertDragRef.current = null;
    drag.node.classList.remove('dragging');
    try { drag.node.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
    paintAlertPill(drag.node, drag.startPrice);
    try { alertLineMapRef.current.get(drag.id)?.applyOptions({ price: drag.startPrice }); } catch { /* ignore */ }
  }

  // ── Spot Grid execution arrows: green up for buys, red down for sells ──
  const gridTradeArrows = useMemo(() => (
    (chartSettings.tradingClosedOrders ? (gridOverlay?.trades || []) : []).slice(-120).map((t, idx) => ({
      ...t, idx, key: `${idx}:${String(t.side || 'sell')}:${Number(t.time) || 0}`,
      side: String(t.side || 'sell') === 'buy' ? 'buy' : 'sell',
    }))
  ), [gridOverlayKey, seriesVersion, chartSettings.tradingClosedOrders]); // CHART-08 re-attach after series recreation
  useEffect(() => {
    if (!gridTradeArrows.length) return undefined;
    let frame;
    const place = () => {
      const chart = chartRef.current; const series = candlesSeriesRef.current; const list = candlesDataRef.current;
      if (!chart || !series || !list.length) { frame = window.requestAnimationFrame(place); return; }
      for (const a of gridTradeArrows) {
        const node = tradeArrowRefs.current[a.key]; if (!node) continue;
        const ts = Number(a.time) || 0;
        let lo = 0; let hi = list.length - 1;
        while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (Number(list[mid].time) <= ts) lo = mid; else hi = mid; }
        let idx = lo;
        if (Math.abs(Number(list[hi].time) - ts) < Math.abs(ts - Number(list[lo].time))) idx = hi;
        const candle = list[idx];
        const x = chart.timeScale().timeToCoordinate(candle.time);
        const edge = a.side === 'buy' ? Number(candle.low) : Number(candle.high);
        const y0 = Number.isFinite(edge) ? series.priceToCoordinate(edge) : series.priceToCoordinate(Number(a.price) || 0);
        if (x == null || y0 == null) { node.style.display = 'none'; continue; }
        node.style.display = 'block';
        const stageW = stageRef.current?.clientWidth || 0;
        const stageH = stageRef.current?.clientHeight || 0;
        node.style.left = `${Math.round(stageW ? Math.max(8, Math.min(x, stageW - 8)) : x)}px`;
        const ay = a.side === 'buy' ? y0 + 4 : y0 - 4;
        node.style.top = `${Math.round(stageH ? Math.max(0, Math.min(ay, stageH - 15)) : ay)}px`;
      }
      frame = window.requestAnimationFrame(place);
    };
    frame = window.requestAnimationFrame(place);
    return () => window.cancelAnimationFrame(frame);
  }, [gridTradeArrows, candlesRev]);

  // Spot Grid overlay handles: drag TP / Upper / Lower / SL on the chart.
  const gridHandleRows = gridOverlay && onGridLevelChange ? [
    { type: 'tp', label: 'TAKE PROFIT', price: Number(gridOverlay.tp) || 0 },
    { type: 'upper', label: 'UPPER PRICE', price: Number(gridOverlay.upper) || 0 },
    { type: 'lower', label: 'LOWER PRICE', price: Number(gridOverlay.lower) || 0 },
    { type: 'sl', label: 'STOP LOSS', price: Number(gridOverlay.sl) || 0 },
  ].filter((r) => r.price > 0) : [];
  useEffect(() => {
    const rows = gridOverlay && onGridLevelChange ? [['tp', gridOverlay.tp], ['upper', gridOverlay.upper], ['lower', gridOverlay.lower], ['sl', gridOverlay.sl]] : [];
    if (!rows.length) return undefined;
    let frame;
    const place = () => {
      const series = candlesSeriesRef.current; const drag = gridDragRef.current; const stageH = stageRef.current?.clientHeight || 0;
      const visible = [];
      for (const [type, raw] of rows) {
        const node = gridHandleRefs.current[type];
        if (!node) continue;
        const price = Number(raw) || 0;
        if (!(price > 0)) { node.style.display = 'none'; continue; }
        if (drag?.type === type) continue;
        const y = series?.priceToCoordinate(price);
        if (y == null) { node.style.display = 'none'; continue; }
        node.style.display = 'block';
        visible.push({ node, y: stageH ? Math.max(13, Math.min(y, stageH - 13)) : y });
      }
      // Resolve label collisions like Altrady: keep each pill on its line when
      // possible, but push close pills apart so every handle stays grabbable.
      visible.sort((a, b) => a.y - b.y);
      let bottom = -Infinity;
      for (const item of visible) {
        const h = item.node.offsetHeight || 26; const half = h / 2;
        let cy = item.y;
        if (cy - half < bottom + 2) cy = bottom + 2 + half;
        if (stageH) cy = Math.max(half, Math.min(cy, stageH - half));
        item.node.style.transform = `translateY(${Math.round(cy - half)}px)`;
        bottom = cy + half;
      }
      frame = window.requestAnimationFrame(place);
    };
    frame = window.requestAnimationFrame(place);
    return () => window.cancelAnimationFrame(frame);
  }, [gridOverlayKey, onGridLevelChange, candlesRev]); // eslint-disable-line react-hooks/exhaustive-deps
  function beginGridDrag(type, event) {
    event.preventDefault(); event.stopPropagation();
    if (!gridOverlay || !onGridLevelChange) return;
    const node = gridHandleRefs.current[type]; const rect = stageRef.current?.getBoundingClientRect();
    const price = Number(gridOverlay[type]) || 0;
    if (!node || !rect || !(price > 0)) return;
    gridDragRef.current = { type, node, price, rect, raf: 0, clientY: event.clientY };
    node.classList.add('dragging');
    try { node.setPointerCapture(event.pointerId); } catch { /* ignore */ }
  }
  function moveGridDrag(event) {
    const drag = gridDragRef.current; if (!drag || !gridOverlay || !onGridLevelChange) return;
    event.preventDefault(); event.stopPropagation();
    scheduleDragFrame(drag, event.clientY, (clientY) => applyGridDragY(drag, clientY));
  }
  function applyGridDragY(drag, clientY) {
    if (!gridOverlay || !onGridLevelChange) return;
    const series = candlesSeriesRef.current; if (!series) return;
    const y = Math.max(0, Math.min(drag.rect.height - 20, clientY - drag.rect.top));
    let price = series.coordinateToPrice(y); if (price == null || !Number.isFinite(price)) return;
    const live = Number(gridOverlay.price) || 0;
    const tick = Number(gridOverlay.tickSize) || 0;
    const eps = Math.max(tick > 0 ? tick : 0, Math.abs(price) * 1e-7, 1e-12);
    const upper = Number(gridOverlay.upper) || 0; const lower = Number(gridOverlay.lower) || 0;
    const tp = Number(gridOverlay.tp) || 0; const sl = Number(gridOverlay.sl) || 0;
    if (drag.type === 'upper') {
      price = Math.max(price, Math.max(lower + eps, live > 0 ? live + eps : 0));
      if (tp > 0) price = Math.min(price, Math.max(tp - eps, lower + eps));
    } else if (drag.type === 'lower') {
      price = Math.min(price, Math.min(upper - eps, live > 0 ? live - eps : Infinity));
      if (sl > 0) price = Math.max(price, sl + eps);
    } else if (drag.type === 'tp') {
      price = Math.max(price, Math.max(upper + eps, eps));
    } else if (drag.type === 'sl') {
      price = Math.max(eps, Math.min(price, lower > 0 ? lower - eps : price));
    }
    if (!(price > 0)) return;
    drag.price = price;
    drag.node.style.transform = `translate3d(0, ${y - drag.node.offsetHeight / 2}px, 0)`;
    onGridLevelChange(drag.type, price);
  }
  function endGridDrag(event) {
    const drag = gridDragRef.current; if (!drag) return;
    cancelDragFrame(drag);
    applyGridDragY(drag, event.clientY);
    gridDragRef.current = null;
    drag.node.classList.remove('dragging');
    try { drag.node.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
    if (onGridLevelChange) onGridLevelChange(drag.type, drag.price);
  }
  function cancelGridDrag(event) {
    const drag = gridDragRef.current; if (!drag) return;
    cancelDragFrame(drag);
    gridDragRef.current = null;
    drag.node.classList.remove('dragging');
    try { drag.node.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
  }

  const toggleIndicator = useCallback((id) => {
    if (!activeIndicators.includes(id)) {
      if (activeIndicators.length >= 40) { showToast('Indicator limit reached (40 on chart)'); return; }
      const isPane = INDICATOR_DEFS[id]?.pane && id !== 'volume';
      const paneCount = activeIndicators.filter((x) => INDICATOR_DEFS[x]?.pane && x !== 'volume').length;
      if (isPane && paneCount >= 8) { showToast('Oscillator pane limit reached (8)'); return; }
    }
    setActiveLegendRowId((v) => (v === id ? null : v));
    setActiveIndicators((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id].slice(0, 40)));
  }, [activeIndicators, showToast]);
  function openIndicatorSettings(id) {
    if (!INDICATOR_DEFS[id]) return;
    setIndSettingsId(id);
    setIndSettingsDraft(JSON.parse(JSON.stringify(indicatorSettingsFor(indicatorSettings, id))));
    setIndSettingsTab('inputs');
    setLegendMoreId(null);
    setActiveLegendRowId(null);
  }
  function saveIndicatorSettings() {
    if (!indSettingsId || !indSettingsDraft) return;
    setIndicatorSettings((prev) => normalizeIndicatorSettings({ ...prev, [indSettingsId]: indSettingsDraft }));
    setIndSettingsId(null);
    setIndSettingsDraft(null);
  }
  function toggleHiddenIndicator(id) {
    setHiddenIndicators((prev) => (prev.includes(id) ? prev.filter((v) => v !== id) : [...prev, id]));
  }
  // Tap toggles a legend/pane-label row's actions on touch (desktop
  // hover is pure CSS and unaffected). Turning a row off also blurs any
  // focused action button so :focus-within / sticky :hover can't keep
  // the actions visible on mobile.
  function toggleLegendRow(id, event) {
    // Desktop keeps pure hover behaviour; tap-to-toggle is touch-only.
    if (typeof window !== 'undefined' && window.matchMedia
      && !window.matchMedia('(hover: none), (pointer: coarse)').matches) return;
    const turningOff = activeLegendRowId === id;
    if (turningOff && event?.currentTarget?.contains?.(document.activeElement)) document.activeElement.blur();
    if (turningOff) setLegendMoreId((v) => (v === id ? null : v));
    setActiveLegendRowId(turningOff ? null : id);
  }
  // Legend hover actions: eye / code-info / settings / trash / more (real SVG icons, no alert button).
  function legendActions(row) {
    const id = row.id;
    const isCustom = String(id).startsWith('custom:');
    const hidden = hiddenIndicators.includes(id);
    const def = INDICATOR_DEFS[id];
    return (
      <span className="sc-legend-actions" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
        <button type="button" title={hidden ? 'Show' : 'Hide'} aria-label={`${hidden ? 'Show' : 'Hide'} ${row.name}`}
          onClick={() => toggleHiddenIndicator(id)}><ChartIcon name={hidden ? 'eyeOff' : 'eye'} size={15} /></button>
        <button type="button" title={isCustom ? 'Open in Script editor' : 'About'} aria-label={`About ${row.name}`}
          onClick={() => { if (isCustom) window.location.assign('/indicators'); else showToast(`${def?.label || row.name} — ${def?.description || ''}`); }}><ChartIcon name={isCustom ? 'code' : 'info'} size={15} /></button>
        {!isCustom && (
          <button type="button" title="Settings" aria-label={`Settings for ${row.name}`}
            onClick={() => openIndicatorSettings(id)}><ChartIcon name="gear" size={15} /></button>
        )}
        <button type="button" title="Remove" aria-label={`Remove ${row.name}`}
          onClick={() => toggleIndicator(id)}><ChartIcon name="trash" size={15} /></button>
        <span className="sc-legend-more-wrap">
          <button type="button" title="More" aria-label={`More options for ${row.name}`} aria-expanded={legendMoreId === id}
            onClick={() => setLegendMoreId((v) => (v === id ? null : id))}><ChartIcon name="more" size={15} /></button>
          {legendMoreId === id && (
            <span className="sc-legend-more" role="menu" ref={overlayRef}>
              {!isCustom && <button type="button" onClick={() => openIndicatorSettings(id)}>Settings…</button>}
              <button type="button" onClick={() => { toggleHiddenIndicator(id); setLegendMoreId(null); }}>{hidden ? 'Show' : 'Hide'}</button>
              <button type="button" onClick={() => { toggleIndicatorFavorite(id); setLegendMoreId(null); }}>
                {indicatorFavorites.includes(id) ? 'Remove from favorites' : 'Add to favorites'}
              </button>
              <button type="button" onClick={() => {
                setActiveIndicators((cur) => { const i = cur.indexOf(id); if (i <= 0) return cur; const n = [...cur]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; return n; });
                setLegendMoreId(null);
              }}>Move up</button>
              <button type="button" onClick={() => {
                setActiveIndicators((cur) => { const i = cur.indexOf(id); if (i < 0 || i >= cur.length - 1) return cur; const n = [...cur]; [n[i + 1], n[i]] = [n[i], n[i + 1]]; return n; });
                setLegendMoreId(null);
              }}>Move down</button>
              <button type="button" onClick={() => {
                try { navigator.clipboard?.writeText(JSON.stringify(indicatorSettingsFor(indicatorSettings, id))); showToast('Indicator settings copied'); } catch { showToast('Copy unavailable'); }
                setLegendMoreId(null);
              }}>Copy settings</button>
              <button type="button" onClick={() => { showToast('One instance per indicator type on Scanr chart — duplicate not supported yet'); setLegendMoreId(null); }}>Duplicate</button>
              <button type="button" onClick={() => { toggleIndicator(id); setLegendMoreId(null); }}>Remove</button>
            </span>
          )}
        </span>
      </span>
    );
  }
  // Indicator modal: reopening resets search + chip to "All" (every indicator).
  // The sheet itself is a memoised child (IndicatorSheet.jsx) with its own
  // search/category/template state so chart ticks never re-render its rows.
  function openIndicators(category = 'all') {
    setIndicatorOpenCategory(category);
    setIndicatorsOpen(true);
    setDrawToolsOpen(false);
    setTfMenuOpen(false);
    setRailOpen(null);
  }
  const closeIndicators = useCallback(() => setIndicatorsOpen(false), []);
  const removeAllIndicators = useCallback(() => setActiveIndicators([]), []);
  const applyIndicators = useCallback((ids) => setActiveIndicators(ids), []);
  // Drawing tools sheet (replaces the old left drawing rail).
  function openDrawingTools() {
    setDrawToolsOpen(true);
    setIndicatorsOpen(false);
    setTfMenuOpen(false);
    setCtypeOpen(false);
    setRailOpen(null);
    setContextMenu(null);
  }
  function toggleDrawingToolsMenu() {
    if (drawToolsOpen) setDrawToolsOpen(false);
    else openDrawingTools();
  }
  // The Drawing tools sheet is a phone-only popup (desktop keeps the sidebar
  // rail); close it if the window grows back to the desktop layout.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(min-width: 761px)');
    const onChange = (e) => { if (e.matches) setDrawToolsOpen(false); };
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);
  const closeDrawingTools = useCallback(() => setDrawToolsOpen(false), []);
  const pickDrawingTool = useCallback((id) => { setDrawTool(id); setDrawToolsOpen(false); }, []);
  const toggleFavBar = useCallback(() => setFavBarVisible((v) => !v), []);
  const setMagnet = useCallback((mode) => setMagnetMode(mode), []);
  const toggleStayInDrawing = useCallback(() => setStayInDrawing((v) => !v), []);
  const toggleLockAllDrawings = useCallback(() => {
    setDrawingsLocked((v) => !v);
    if (!drawingsLocked) select(null);
  }, [drawingsLocked, select]);
  const toggleHideAllDrawings = useCallback(() => {
    setDrawingsHidden((v) => !v);
    if (!drawingsHidden) select(null);
  }, [drawingsHidden, select]);
  const openObjectTreeFromSheet = useCallback(() => { setObjectTreeOpen(true); setDrawToolsOpen(false); }, []);
  const deleteAllDrawings = useCallback(() => { clearAll(); setDrawToolsOpen(false); }, [clearAll]);
  function toggleIndicatorsMenu() {
    if (indicatorsOpen) setIndicatorsOpen(false);
    else openIndicators();
  }
  const toggleIndicatorFavorite = useCallback((id) => {
    setIndicatorFavorites((prev) => {
      const next = toggleFavoriteId(prev, id);
      saveIndicatorFavorites(typeof localStorage !== 'undefined' ? localStorage : null, next);
      return next;
    });
  }, []);
  // Settings modal draft lifecycle: open snapshots applied state, Apply
  // commits it live, Cancel/Esc/backdrop discard it untouched.
  function openChartSettings(page = 'symbol') {
    setSettingsDraft(createSettingsDraft(
      { ...chartSettings, scaleAuto: autoScaleOn, scaleLog: logScale, timezone: tzMode },
      {
        chartType, volume: activeIndicators.includes('volume'),
        magnetMode, stayInDrawing,
      },
    ));
    setSettingsPage(page);
    setSettingsQuery('');
    setTzQuery('');
    setTemplateMenuOpen(false);
    setTemplateName('');
    setChartSettingsOpen(true);
  }
  function closeChartSettings() {
    setChartSettingsOpen(false);
    setSettingsDraft(null);
    setTemplateMenuOpen(false);
    setStylePop(null);
  }
  function applyChartSettings() {
    if (!settingsDraft) { closeChartSettings(); return; }
    const committed = applySettingsDraft(settingsDraft);
    setChartSettings(committed.settings);
    setAutoScaleOn(committed.settings.scaleAuto);
    setLogScale(committed.settings.scaleLog);
    setTzMode(normalizeTimezone(committed.settings.timezone));
    if (isChartType(committed.chartType)) setChartType(committed.chartType);
    setActiveIndicators((cur) => {
      const has = cur.includes('volume');
      if (committed.volume && !has) return [...cur, 'volume'];
      if (!committed.volume && has) return cur.filter((id) => id !== 'volume');
      return cur;
    });
    setMagnetMode(committed.magnetMode);
    setStayInDrawing(committed.stayInDrawing);
    closeChartSettings();
  }
  function toggleTfMenu() {
    setTfMenuOpen((open) => !open);
    setIndicatorsOpen(false);
    setCtypeOpen(false);
    setRailOpen(null);
  }
  const tfLocked = !!forcedTf && !onTimeframeRequest;
  function pickTimeframe(label) {
    if (onTimeframeRequest) { onTimeframeRequest(label); setTfMenuOpen(false); return; }
    if (!forcedTf) { setTimeframe(label); setTfMenuOpen(false); }
  }
  function toggleCtypeMenu() {
    setCtypeOpen((open) => !open);
    setTfMenuOpen(false);
    setIndicatorsOpen(false);
    setRailOpen(null);
  }
  function pickChartType(value) {
    if (!isChartType(value)) return;
    setChartType(value);
    setCtypeOpen(false);
  }
  function toggleChartFavorite(value) {
    setChartFavorites((prev) => (prev.includes(value) ? prev.filter((v) => v !== value) : [...prev, value].slice(0, 16)));
  }
  function toggleTfFavorite(label) {
    if (!CHART_TIMEFRAMES.some((t) => t.label === label)) return;
    setTfFavorites((prev) => (prev.includes(label) ? prev.filter((v) => v !== label) : normalizeTfFavorites([...prev, label])));
  }
  function toggleRailMenu(id, event) {
    if (railOpen === id) { setRailOpen(null); setConfirmDeleteAll(false); return; }
    const rect = event.currentTarget.getBoundingClientRect();
    let estH = 130;
    let estW = 252;
    if (id.startsWith('group-')) {
      const g = ALT_DRAW_GROUPS.find((x) => `group-${x.id}` === id);
      const count = g ? g.sections.reduce((n, sec) => n + sec.tools.length, 0) : 10;
      const secs = g ? g.sections.length : 1;
      estH = g && g.id === 'emoji' ? 540 : 24 + count * 32 + secs * 24 + 110;
      estW = g && g.id === 'emoji' ? 300 : 280;
    }
    // Flip/clamp inside the chart window ∩ viewport (flyout is fixed, so
    // viewport coordinates; fixed also escapes the rail's scroll box).
    const placed = placeOverlay({
      anchor: rect, size: { width: estW, height: estH },
      bounds: overlayBounds(), placement: 'right-start', gap: 2, margin: 4,
    });
    setRailMenuPos({
      top: Math.round(placed.top),
      left: Math.round(placed.left),
      maxH: Math.max(120, Math.floor(placed.maxHeight)),
    });
    setRailOpen(id);
  }
  // Delete-all confirm (context menu / object tree): anchored to the click
  // point, always inside the chart window and above every other overlay
  // (rendered at chart root).
  function openDeleteAllConfirm(anchorRect, placement = 'right-start') {
    const placed = placeOverlay({
      anchor: anchorRect, size: { width: 264, height: 118 },
      bounds: overlayBounds(), placement, gap: 4, margin: 6,
    });
    setConfirmPos({ top: Math.round(placed.top), left: Math.round(placed.left) });
    setConfirmDeleteAll(true);
    setRailOpen('deleteAll');
  }
  function pickColor(color) {
    setDrawColor(color);
    pushRecentColor(color);
    if (selectedId) applyStyleToSelected({ color });
  }
  function addAlertFor(id) {
    const d = drawings.find((v) => v.id === id);
    if (!d) return;
    const price = Number(d.points?.[0]?.price) || 0;
    if (!(price > 0)) { showToast('This drawing has no price level for an alert'); return; }
    createPriceAlert(price).then((ok) => { if (ok) updateDrawing(id, { alert: true }); });
  }
  function saveTemplateFor(d) {
    if (!d) return;
    const name = `${TOOL_SPECS[d.type]?.label || d.type} style ${templates.length + 1}`;
    const tpl = { name, color: d.color, width: d.width };
    for (const k of TEMPLATE_FIELDS) if (d[k] !== undefined) tpl[k] = d[k];
    if (templates.length >= 24) { showToast('Template limit reached (24)'); return; }
    const next = [...templates, tpl];
    setTemplates(next);
    try { localStorage.setItem('scanr-drawing-templates', JSON.stringify(next)); } catch { /* ignore */ }
    setStylePop(null);
    showToast(`Template saved: ${name}`);
  }
  function applyTemplateTo(id, tpl) {
    if (!id || !tpl) return;
    const patch = {};
    for (const k of ['color', 'width', ...TEMPLATE_FIELDS]) if (tpl[k] !== undefined && tpl[k] !== null) patch[k] = tpl[k];
    updateDrawing(id, patch);
    if (tpl.color) setDrawColor(tpl.color);
    if (tpl.width) setDrawWidth(tpl.width);
    setStylePop(null);
  }
  function pickWidth(w) {
    setDrawWidth(w);
    if (selectedId) applyStyleToSelected({ width: w });
  }
  const toggleToolFavorite = useCallback((id) => {
    if (toolFavorites.length >= 24 && !toolFavorites.includes(id)) {
      showToast('Tool favourites limit reached (24)');
      return;
    }
    setToolFavorites((prev) => (prev.includes(id) ? prev.filter((v) => v !== id) : [...prev, id].slice(0, 24)));
  }, [toolFavorites, showToast]);
  function deleteTemplate(index) {
    const next = templates.filter((_, i) => i !== index);
    setTemplates(next);
    try { localStorage.setItem('scanr-drawing-templates', JSON.stringify(next)); } catch { /* ignore */ }
    showToast('Template deleted');
  }
  function pickEmoji(glyph) {
    setEmojiGlyph(glyph);
    setRecentEmojis((prev) => [glyph, ...prev.filter((v) => v !== glyph)].slice(0, 16));
    setDrawTool('emoji');
    setRailOpen(null);
    setDrawToolsOpen(false);
  }
  function saveTemplate() { saveTemplateFor(drawings.find((v) => v.id === selectedId)); }
  function applyTemplate(tpl) { applyTemplateTo(selectedId, tpl); }
  function zoomBy(factor) {
    const ts = chartRef.current?.timeScale();
    const r = ts?.getVisibleLogicalRange();
    if (!r) return;
    setActiveRange(null);
    const center = (r.from + r.to) / 2;
    const half = Math.max(6, ((r.to - r.from) * factor) / 2);
    ts.setVisibleLogicalRange({ from: center - half, to: center + half });
  }
  function resetZoom() {
    const chart = chartRef.current;
    const n = candlesDataRef.current.length;
    if (!chart || !n) return;
    setActiveRange(null);
    setAutoScaleOn(true); // reset price-scale position/zoom too
    setLogScale(false);
    setPanesCollapsed(false);
    try {
      chart.timeScale().applyOptions({
        rightOffset: chartSettings.scaleRightOffset ?? 7,
        barSpacing: chartSettings.scaleBarSpacing ?? 7,
      });
      chart.priceScale('right').applyOptions({ autoScale: true, invertScale: false });
      chart.priceScale('left').applyOptions({ autoScale: true, invertScale: false });
    } catch { /* best-effort */ }
    chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - visibleBarsForWidth()), to: n + 6 });
  }
  function restorePanes() {
    setPanesCollapsed(false);
    resetZoom();
  }
  function toggleFullscreen() {
    const el = rootRef.current;
    if (!el) return;
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    else el.requestFullscreen?.().catch(() => {});
  }
  function downloadScreenshot() {
    const chart = chartRef.current;
    if (!chart) return;
    try {
      const canvas = chart.takeScreenshot();
      const finish = () => canvas.toBlob((blob) => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = sanitizeScreenshotName(displaySymbol, timeframe);
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
      }, 'image/png');
      // Composite the SVG drawing overlay so screenshots include drawings.
      const svg = svgRef.current;
      if (svg && drawingCount > 0) {
        try {
          const xml = new XMLSerializer().serializeToString(svg);
          const img = new Image();
          img.onload = () => {
            try {
              const ctx2 = canvas.getContext('2d');
              ctx2.drawImage(img, 0, 0, canvas.width, canvas.height);
            } catch { /* overlay composite unavailable */ }
            finish();
          };
          img.onerror = finish;
          img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`;
        } catch { finish(); }
      } else finish();
    } catch { /* screenshot unavailable */ }
  }
  function jumpToDate() {
    const chart = chartRef.current;
    const list = candlesDataRef.current;
    if (!chart || !list.length) return;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(gotoDate || ''));
    if (!m) { setGotoError('Pick a date first.'); return; }
    const t = Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 1000);
    if (t < list[0].time) { setGotoError(`That date is before the loaded history (starts ${fmtDateInput(list[0].time)} UTC). Load more with All first.`); return; }
    if (t > list[list.length - 1].time + 86400) { setGotoError('That date is in the future.'); return; }
    const idx = findNearestIndex(list, t);
    const span = Math.max(40, Math.round(visibleBarsForWidth() * 0.9));
    const half = span / 2;
    setActiveRange(null);
    chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, idx - half), to: idx + half });
    setGotoError('');
    setGotoOpen(false);
  }

  const entry = Number(position?.avgPrice ?? position?.entryPrice) || 0;
  const pnl = Number(position?.unrealisedPnl) || 0;
  const size = Number(position?.size) || 0;
  const leverage = Number(position?.leverage) || 1;
  const margin = Number(position?.positionIM) || (entry * size / leverage) || 0;
  const roe = margin > 0 ? (pnl / margin) * 100 : null;
  const isLong = /buy|long/i.test(String(position?.side || ''));
  const pnlAt = (price) => pnlAtPrice({
    entry, price, size, side: position?.side,
    quoteToAccount: position?.quoteToAccountRate === undefined ? 1 : position.quoteToAccountRate,
  });
  // ENTRY pill PnL: live from the last candle (re-renders on candlesRev),
  // falling back to the venue-reported unrealised PnL between ticks.
  const liveForPnl = livePriceNow();
  const entryPnl = size > 0 && liveForPnl > 0 && entry > 0 ? pnlAt(liveForPnl) : pnl;
  const entryPnlPct = entryPnl != null && margin > 0 ? (entryPnl / margin) * 100 : roe;
  const fmtLevel = (value) => fmtSmartPrice(value, isForex, fxPrecision);

  // Last-bar legend readout follows the chart type (Heikin Ashi shows its HA values).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const lastCandle = useMemo(() => lastDisplayCandle(chartType, candlesDataRef.current), [chartType, candlesRev]);
  const currentChartType = ALT_CHART_TYPES.find((t) => t.value === chartType) || ALT_CHART_TYPES[1];
  // Pinned chart-type buttons in the header: starred favourites in menu order, plus the
  // active type when it is not starred (so the current chart type is always shown).
  const pinnedChartTypes = (() => {
    const favs = [...new Set(chartFavorites)].filter(isChartType)
      .sort((a, b) => ALT_CHART_TYPES.findIndex((t) => t.value === a) - ALT_CHART_TYPES.findIndex((t) => t.value === b));
    return favs.includes(chartType) ? favs : [...favs, chartType];
  })();
  const legendCandle = hoverCandle || lastCandle;
  // TV crosshair: legend indicator values follow the hovered bar (all
  // indicators, price + oscillator panes), reverting to last on leave.
  const hoverTime = hoverCandle?.time ?? null;
  const displayLegendRows = hoverTime == null ? legendRows
    : legendRowsAtTime(legendRows, legendDataRef.current, hoverTime,
      (v) => fmtIndValue(v)).map((row) => (row.id === 'volume'
      ? { ...row, values: row.values.map((v, i) => ({ ...v, text: fmtCompactVol(valueAtTime(legendDataRef.current.get('volume')?.[i], hoverTime)) })) }
      : row));
  const displayCustomRows = hoverTime == null ? customRows
    : legendRowsAtTime(customRows, customLegendDataRef.current, hoverTime, (v) => fmtIndValue(v));
  // Altrady/TV: oscillator indicators carry their label INSIDE their pane
  // (top-left), overlay indicators stay in the top legend. Pane index is
  // read from live series; tops come from balancePanes/refreshPaneTops.
  const paneIndexById = (() => {
    const map = new Map();
    for (const [id, entry] of builtinSeriesRef.current.entries()) {
      if (!entry.pane || !entry.series[0]) continue;
      try { map.set(id, entry.series[0].getPane().paneIndex()); } catch { /* gone */ }
    }
    for (const [id, entry] of customSeriesRef.current.entries()) {
      if (!entry.series?.length) continue;
      try {
        const idx = entry.series[0].getPane().paneIndex();
        if (idx > 0) map.set(`custom:${id}`, idx);
      } catch { /* gone */ }
    }
    return map;
  })();
  const paneLabelRows = [...displayLegendRows, ...displayCustomRows]
    .filter((row) => row.pane && paneIndexById.has(row.id) && paneBoxList[paneIndexById.get(row.id)] != null)
    .map((row) => {
      const box = paneBoxList[paneIndexById.get(row.id)];
      return { row, top: paneLabelTop(box.top, box.height) };
    })
    .filter(({ top }) => top != null);
  // A/L anchor: price-pane bottom-right inside the axis gutter (Altrady),
  // null until measured so they never flash over an oscillator.
  const scaleAnchor = scaleControlsAnchor(paneBoxList, axisW);
  const paneLabelIds = new Set(paneLabelRows.map(({ row }) => row.id));
  const topLegendRows = displayLegendRows.filter((row) => !paneLabelIds.has(row.id));
  const topCustomRows = displayCustomRows.filter((row) => !paneLabelIds.has(row.id));
  // Altrady colours OHLC + change by the candle's own direction, and shows
  // change = close - open.
  const legendChange = barChange(candlesDataRef.current, legendCandle);
  const legendDiff = legendChange.diff;
  const legendPct = legendChange.pct;
  const legendUp = legendDiff >= 0;
  const legendVol = legendCandle?.volume ?? null;
  const legendVolUp = legendUp;
  const fmtLegendPrice = (v) => formatPriceWithPrecision(v, chartSettings.precision)
    ?? fmtSmartPrice(v, isForex, fxPrecision);

  // Custom-indicator labels only change when the custom list does; memoised
  // so the memoised indicator sheet sees stable props on chart ticks.
  const customMenuLabel = useMemo(() => {
    const counts = {};
    for (const ind of customIndicators) {
      const key = ind.output?.label || ind.name;
      counts[key] = (counts[key] || 0) + 1;
    }
    return (ind) => {
      const base = ind.output?.label || ind.name;
      return counts[base] > 1 && ind.name && ind.name !== base ? `${base} · ${ind.name}` : base;
    };
  }, [customIndicators]);
  const activeTool = DRAW_TOOLS.find((t) => t.id === drawTool) || { hint: TOOL_SPECS[drawTool]?.hint || TOOL_SPECS[drawTool]?.label || '' };
  const syncTitle = syncState === 'saving' ? 'Saving drawings…'
    : syncState === 'error' ? 'Drawings could not be saved — click Retry'
      : syncState === 'saved' ? `Drawings saved · ${drawingCount} on ${displaySymbol} ${timeframe}`
        : `${drawingCount} drawing${drawingCount === 1 ? '' : 's'} on ${displaySymbol} ${timeframe} · saved automatically`;
  const selectedDrawing = drawings.find((d) => d.id === selectedId) || null;
  const showSelToolbar = !!selectedDrawing && !selectedDrawing.hidden && !drawingsLocked && !drawingsHidden;
  const curColor = selectedDrawing?.color || drawColor;
  const curWidth = Math.max(1, Math.min(4, Number(selectedDrawing?.width) || 1));
  const curLineStyle = selectedDrawing?.lineStyle || 'solid';
  const curTextColor = selectedDrawing?.textColor || TEXT_DEFAULT_COLOR;
  const curFont = Math.max(8, Math.min(48, Math.round(Number(selectedDrawing?.fontSize) || 14)));
  const selCaps = selectedDrawing ? toolCapabilities(selectedDrawing.type) : null;
  const settingsDrawing = drawings.find((d) => d.id === settingsId) || null;
  // Settings-dialog Cancel restores this snapshot (Altrady Cancel/Save).
  const settingsSnapshotRef = useRef(null);
  useEffect(() => {
    settingsSnapshotRef.current = settingsId
      ? JSON.parse(JSON.stringify(drawings.find((d) => d.id === settingsId) || null)) : null;
    // Capture once per dialog open, not on every edit inside it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsId]);
  // Cancel semantics on EVERY close path (Cancel/Esc/X/backdrop): restore
  // the snapshot taken at open. Save is the only keep-edits path.
  const cancelDrawingSettings = useCallback(() => {
    const snap = settingsSnapshotRef.current;
    if (settingsId && snap && snap.id === settingsId) replaceDrawing(settingsId, snap);
    setStylePop(null);
    setSettingsId(null);
  }, [settingsId, replaceDrawing]);

  // Style picker shown at the bottom of every drawing-group flyout: shared
  // colour picker (10x8 grid, recent, custom) + line widths 1-4.
  const stylePicker = (
    <div className="sc-style-picker">
      <span className="sc-palette-label">{selectedId ? 'Selected drawing' : 'Drawing colour'}</span>
      <ColorPicker value={drawColor} onChange={pickColor} recent={recentColors} onRecent={pushRecentColor} label="Drawing colour" />
      <span className="sc-palette-label">Line width</span>
      <div className="sc-palette-widths">
        {LINE_WIDTHS.map((w) => (
          <button key={w} type="button" className={`sc-width-btn${drawWidth === w ? ' active' : ''}`} aria-label={`Line width ${w}`} aria-pressed={drawWidth === w} onClick={() => pickWidth(w)}>
            <span style={{ height: w }} />
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <div
      className={`sc-chart term-chart${fullscreen ? ' is-fullscreen' : ''}${pickPrice ? ' is-pick-price' : ''}`}
      ref={rootRef}
      data-chart-module="scanr"
      data-candles={historyStats.count}
      data-oldest={historyStats.oldest || ''}
      data-max-candles={MAX_HISTORY}
      data-sync={syncState}
      data-drawings={drawingCount}
      data-tool={drawTool}
      data-axis-width={Math.round(axisW)}
      data-chart-type={chartType}
      data-grid-levels={gridOverlay && gridOverlay.showGrids !== false ? (gridOverlay.levels || []).length : 0}
      data-grid-trades={gridOverlay ? (gridOverlay.trades || []).length : 0}
    >
      {/* ── Altrady chart top bar ── */}
      <div className="sc-topbar ds-root" role="toolbar" aria-label="Chart top bar">
        <div className="sc-topbar-left">
          <button
            type="button"
            className="sc-tb-btn sc-tb-icon sc-rail-toggle-btn"
            aria-label="Toggle drawing toolbar"
            title={railHidden ? 'Show drawing toolbar' : 'Hide drawing toolbar'}
            aria-pressed={!railHidden}
            onClick={() => { setRailHidden((v) => !v); setRailOpen(null); }}
          >
            <AdcIcon name="toggleToolbar" />
          </button>
          <button type="button" className="sc-tb-symbol" title={`${displaySymbol} · ${venueLine}`} tabIndex={-1} aria-label={`Symbol ${displaySymbol}`}>
            {displaySymbol}
          </button>
          <span className="sc-top-div" aria-hidden="true" />
          <div className="sc-tfs term-chart-tfs" role="group" aria-label="Timeframe">
            {quickTfs.map((tf) => (
              <button
                key={tf}
                type="button"
                data-tf={tf}
                className={`sc-tf-btn${timeframe === tf ? ' active' : ''}`}
                aria-pressed={timeframe === tf}
                disabled={tfLocked}
                title={tfLocked ? `Timeframe fixed at ${forcedTf} for this setup` : (onTimeframeRequest ? 'Switch replay timeframe' : undefined)}
                onClick={() => pickTimeframe(tf)}
              >
                {tf}
              </button>
            ))}
          </div>
          <div className="sc-tf-wrap" ref={tfMenuRef}>
            <button
              type="button"
              className={`sc-tb-caret sc-tf-more${tfMenuOpen ? ' active' : ''}`}
              aria-label={`Change Period (${timeframe})`}
              aria-haspopup="listbox"
              aria-expanded={tfMenuOpen}
              disabled={tfLocked}
              title={tfLocked ? `Timeframe fixed at ${forcedTf} for this setup` : (onTimeframeRequest ? 'Switch replay timeframe' : 'Change Period')}
              onClick={toggleTfMenu}
            >
              <AdcIcon name="caret" />
              <span className="sc-tf-compact-label">{timeframe}</span>
            </button>
            {tfMenuOpen && (
              <div className="sc-tf-menu sc-tf-sheet" role="menu" aria-label="Timeframe" ref={overlayRef}>
                {TF_SECTIONS.map((sec, si) => (
                  <Fragment key={sec.id}>
                    {si > 0 && <div className="sc-tf-sep" role="separator" />}
                    <div className="sc-tf-sec-title">{sec.title}</div>
                    {sec.labels.map((label) => {
                      const active = timeframe === label;
                      const fav = tfFavorites.includes(label);
                      return (
                        <div key={label} className={`sc-tf-row${active ? ' active' : ''}`} data-tf-row={label}>
                          <button
                            type="button"
                            role="menuitemradio"
                            aria-checked={active}
                            data-tf={label}
                            className={`sc-tf-pick${active ? ' active' : ''}`}
                            disabled={tfLocked}
                            onClick={() => pickTimeframe(label)}
                          >
                            {label}
                          </button>
                          <button
                            type="button"
                            className={`sc-ct-star sc-tf-star${fav ? ' on' : ''}`}
                            aria-label={`${fav ? 'Remove' : 'Add'} ${label} ${fav ? 'from' : 'to'} favourites`}
                            aria-pressed={fav}
                            title={fav ? `Remove ${label} from favourites` : `Pin ${label} to the header`}
                            onClick={(e) => { e.stopPropagation(); toggleTfFavorite(label); }}
                          >
                            <StarGlyph filled={fav} />
                          </button>
                        </div>
                      );
                    })}
                  </Fragment>
                ))}
              </div>
            )}
          </div>
          <span className="sc-top-div" aria-hidden="true" />
          <div className="sc-ctype-group sc-ctype-wrap" ref={ctypeRef}>
            {pinnedChartTypes.map((v) => {
              const meta = ALT_CHART_TYPES.find((t) => t.value === v);
              const label = meta ? meta.label : v;
              const active = chartType === v;
              return (
                <button
                  key={v}
                  type="button"
                  data-pinned-chart-type={v}
                  className={`sc-tb-btn sc-tb-icon sc-ctype-pin${active ? ' active' : ''}`}
                  aria-label={`Chart type: ${label}`}
                  aria-pressed={active}
                  title={`${label} chart`}
                  onClick={() => { if (active) toggleCtypeMenu(); else pickChartType(v); }}
                >
                  <ChartTypeIcon id={v} />
                </button>
              );
            })}
            <button
              type="button"
              className={`sc-tb-caret sc-ctype-caret${ctypeOpen ? ' active' : ''}`}
              aria-label="More chart types"
              title={`Chart type: ${currentChartType.label}`}
              aria-haspopup="menu"
              aria-expanded={ctypeOpen}
              onClick={toggleCtypeMenu}
            >
              <AdcIcon name="caret" />
            </button>
            {ctypeOpen && (
              <ChartTypeMenu
                value={chartType}
                favorites={chartFavorites}
                onSelect={pickChartType}
                onToggleFavorite={toggleChartFavorite}
                overlayRef={overlayRef}
              />
            )}
          </div>
          <span className="sc-top-div" aria-hidden="true" />
          <button
            type="button"
            className={`sc-tb-btn sc-tb-icon sc-tb-labelled${indicatorsOpen ? ' active' : ''}`}
            aria-label="Indicator"
            title="Indicators"
            aria-expanded={indicatorsOpen}
            aria-haspopup="dialog"
            onClick={toggleIndicatorsMenu}
          >
            <AdcIcon name="indicator" />
            <span className="sc-tb-label">Indicators</span>
          </button>
          <button
            type="button"
            className={`sc-tb-btn sc-tb-icon sc-tb-labelled sc-draw-tools-btn${drawToolsOpen ? ' active' : ''}`}
            aria-label="Drawing tools"
            title="Drawing tools"
            aria-expanded={drawToolsOpen}
            aria-haspopup="dialog"
            onClick={toggleDrawingToolsMenu}
          >
            <ChartIcon name="brush" size={18} />
            <span className="sc-tb-label">Draw</span>
          </button>
          <button type="button" className="sc-tb-btn sc-tb-icon sc-tb-optional" aria-label="Undo" title={canUndo ? 'Undo drawing (Ctrl+Z)' : 'Undo'} disabled={!canUndo} onClick={undo}>
            <AdcIcon name="undo" />
          </button>
          <button type="button" className="sc-tb-btn sc-tb-icon sc-tb-optional" aria-label="Redo" title={canRedo ? 'Redo drawing (Ctrl+Shift+Z)' : 'Redo'} disabled={!canRedo} onClick={redo}>
            <AdcIcon name="redo" />
          </button>
        </div>
        <div className="sc-topbar-right">
          <button
            type="button"
            className={`sc-tb-btn sc-tb-icon${chartSettingsOpen ? ' active' : ''}`}
            aria-label="Chart settings"
            title="Chart settings"
            aria-expanded={chartSettingsOpen}
            onClick={() => (chartSettingsOpen ? closeChartSettings() : openChartSettings())}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="3.2" /><path d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.5 5.5l2.1 2.1M16.4 16.4l2.1 2.1M18.5 5.5l-2.1 2.1M7.6 16.4l-2.1 2.1" /></svg>
          </button>
          <button type="button" className="sc-tb-btn sc-tb-icon" aria-label="Full Screen" title={fullscreen ? 'Exit full screen' : 'Full Screen'} onClick={toggleFullscreen}>
            <AdcIcon name="fullscreen" />
          </button>
          <button type="button" className="sc-tb-btn sc-tb-icon" aria-label="Screenshot" title="Save chart screenshot (.png)" onClick={downloadScreenshot}>
            <AdcIcon name="screenshot" />
          </button>
        </div>

      </div>

      <div className={`sc-body${dragging ? ' is-dragging' : ''}`}>
        {/* ── Altrady drawing rail ── */}
        {!railHidden && (
          <aside className="sc-side ds-root" ref={sideRef} aria-label="Drawing tools">
            <div className="sc-side-toolbar" role="toolbar" aria-label="Drawing tools" aria-orientation="vertical">
              {ALT_DRAW_GROUPS.map((g) => {
                const groupActive = g.id === 'cursor' ? isCursorTool(drawTool) : g.sections.some((sec) => sec.tools.some((tl) => tl.id === drawTool));
                const faceTool = groupTools[g.id] || g.defaultTool;
                const isOpen = railOpen === `group-${g.id}`;
                return (
                  <div className={`sc-tool-row${isOpen ? ' is-open' : ''}`} key={g.id}>
                    <button
                      type="button"
                      className={`sc-rail-btn${groupActive ? ' active' : ''}`}
                      data-group={g.id}
                      data-face-tool={faceTool}
                      aria-label={g.label}
                      title={`${g.label} · ${(TOOL_SPECS[faceTool] || {}).label || faceTool}${TOOL_SPECS[faceTool]?.shortcut ? ` (${TOOL_SPECS[faceTool].shortcut})` : ''}`}
                      aria-pressed={groupActive}
                      onClick={() => { setDrawTool(faceTool); setRailOpen(null); }}
                    >
                      {g.id === 'emoji' ? <span className="sc-rail-face-emoji" aria-hidden="true">{emojiGlyph}</span> : <ToolIcon id={faceTool} />}
                    </button>
                    <button
                      type="button"
                      className={`sc-rail-more${isOpen ? ' active' : ''}`}
                      aria-label={`${g.label}: more tools`}
                      title={`${g.label}: more tools`}
                      aria-haspopup="menu"
                      aria-expanded={isOpen}
                      onClick={(e) => toggleRailMenu(`group-${g.id}`, e)}
                    >
                      <AdcIcon name="caret" />
                    </button>
                    {isOpen && g.id === 'emoji' && (
                      <div className="sc-rail-menu sc-emoji-picker" role="menu" aria-label="Emoji picker" data-rail-menu="emoji" ref={overlayRef} style={{ top: railMenuPos.top, left: railMenuPos.left, maxHeight: railMenuPos.maxH }}>
                        <input
                          className="sc-emoji-search"
                          type="search"
                          placeholder="Search emoji"
                          aria-label="Search emoji"
                          value={emojiQuery}
                          onChange={(e) => setEmojiQuery(e.target.value)}
                        />
                        {recentEmojis.length > 0 && !emojiQuery && (
                          <>
                            <div className="sc-rail-sec-title">Recently used</div>
                            <div className="sc-emoji-grid">
                              {recentEmojis.map((glyph) => (
                                <button key={glyph} type="button" className="sc-emoji-cell" aria-label={`Emoji ${glyph}`} onClick={() => pickEmoji(glyph)}>{glyph}</button>
                              ))}
                            </div>
                          </>
                        )}
                        {EMOJI_CATEGORIES.map((cat) => {
                          const glyphs = emojiQuery
                            ? cat.glyphs.filter((glyph) => cat.label.toLowerCase().includes(emojiQuery.toLowerCase()) || glyph.includes(emojiQuery))
                            : cat.glyphs;
                          if (!glyphs.length) return null;
                          return (
                            <div key={cat.id}>
                              <div className="sc-rail-sec-title">{cat.label}</div>
                              <div className="sc-emoji-grid">
                                {glyphs.map((glyph) => (
                                  <button
                                    key={glyph}
                                    type="button"
                                    className={`sc-emoji-cell${emojiGlyph === glyph ? ' active' : ''}`}
                                    aria-label={`Emoji ${glyph}`}
                                    aria-pressed={emojiGlyph === glyph}
                                    onClick={() => pickEmoji(glyph)}
                                  >{glyph}</button>
                                ))}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                    {isOpen && g.id !== 'emoji' && (
                      <div className="sc-rail-menu" role="menu" aria-label={`${g.label} tools`} data-rail-menu={g.id} ref={overlayRef} style={{ top: railMenuPos.top, left: railMenuPos.left, maxHeight: railMenuPos.maxH }}>
                        {g.sections.map((sec) => (
                          <div key={sec.title || g.id} className="sc-rail-sec">
                            {sec.title ? <div className="sc-rail-sec-title">{sec.title}</div> : null}
                            {sec.tools.map((tl) => {
                              const on = drawTool === tl.id;
                              const spec = TOOL_SPECS[tl.id] || {};
                              const fav = toolFavorites.includes(tl.id);
                              return (
                                <div
                                  key={tl.id}
                                  role="menuitemradio"
                                  aria-checked={on}
                                  data-rail-tool={tl.id}
                                  className={`sc-rail-item${on ? ' active' : ''}`}
                                  title={spec.hint || tl.label}
                                  onClick={() => { setDrawTool(tl.id); setRailOpen(null); }}
                                >
                                  <ToolIcon id={tl.id} className="sc-rail-item-ico" />
                                  <span className="sc-rail-item-label">{tl.label}</span>
                                  {spec.shortcut && <span className="sc-rail-shortcut">{spec.shortcut}</span>}
                                  <button
                                    type="button"
                                    className={`sc-rail-star${fav ? ' on' : ''}`}
                                    aria-label={`${fav ? 'Remove' : 'Add'} ${tl.label} ${fav ? 'from' : 'to'} favourites`}
                                    aria-pressed={fav}
                                    title={fav ? 'Remove from favourites' : 'Add to favourites'}
                                    onClick={(e) => { e.stopPropagation(); toggleToolFavorite(tl.id); }}
                                  >
                                    <StarGlyph filled={fav} />
                                  </button>
                                </div>
                              );
                            })}
                          </div>
                        ))}
                        {g.id !== 'cursor' && stylePicker}
                      </div>
                    )}
                  </div>
                );
              })}

              {favBarVisible && toolFavorites.length > 0 && (
                <>
                  <div className="sc-rail-div" aria-hidden="true" />
                  {toolFavorites.map((id) => (
                    <div className="sc-tool-row" key={`fav-${id}`}>
                      <button
                        type="button"
                        className={`sc-rail-btn${drawTool === id ? ' active' : ''}`}
                        data-fav-tool={id}
                        aria-label={TOOL_SPECS[id]?.label || id}
                        title={`${TOOL_SPECS[id]?.label || id}${TOOL_SPECS[id]?.shortcut ? ` (${TOOL_SPECS[id].shortcut})` : ''}`}
                        aria-pressed={drawTool === id}
                        onClick={() => { setDrawTool(id); setRailOpen(null); }}
                      >
                        <ToolIcon id={id} />
                      </button>
                    </div>
                  ))}
                </>
              )}

              <div className="sc-rail-div" aria-hidden="true" />

              <div className="sc-tool-row">
                <button
                  type="button"
                  className={`sc-rail-btn${drawTool === 'measure' ? ' active' : ''}`}
                  data-rail-tool="measure"
                  aria-label="Measure"
                  title="Measure — drag between two points to see change, % and bars"
                  aria-pressed={drawTool === 'measure'}
                  onClick={() => { setDrawTool('measure'); setRailOpen(null); }}
                >
                  <AdcIcon name="measure" />
                </button>
              </div>
              <div className="sc-tool-row">
                <button type="button" className="sc-rail-btn" data-rail-tool="zoomIn" aria-label="Zoom In" title="Zoom In" onClick={() => zoomBy(0.78)}>
                  <AdcIcon name="zoomIn" />
                </button>
              </div>

              <div className="sc-rail-div" aria-hidden="true" />

              <div className={`sc-tool-row${railOpen === 'magnet' ? ' is-open' : ''}`}>
                <button
                  type="button"
                  className={`sc-rail-btn${magnetMode !== 'off' ? ' active' : ''}`}
                  aria-label="Magnet"
                  title={magnetMode === 'off' ? 'Magnet off — snap drawings to OHLC' : `${magnetMode === 'strong' ? 'Strong' : 'Weak'} Magnet on`}
                  aria-pressed={magnetMode !== 'off'}
                  onClick={() => setMagnetMode((v) => (v === 'off' ? 'weak' : 'off'))}
                >
                  <AdcIcon name="magnet" />
                </button>
                <button
                  type="button"
                  className={`sc-rail-more${railOpen === 'magnet' ? ' active' : ''}`}
                  aria-label="Magnet: more tools"
                  title="Magnet: more tools"
                  aria-haspopup="menu"
                  aria-expanded={railOpen === 'magnet'}
                  onClick={(e) => toggleRailMenu('magnet', e)}
                >
                  <AdcIcon name="caret" />
                </button>
                {railOpen === 'magnet' && (
                  <div className="sc-rail-menu sc-rail-menu-sm" role="menu" aria-label="Magnet tools" data-rail-menu="magnet" ref={overlayRef} style={{ top: railMenuPos.top, left: railMenuPos.left, maxHeight: railMenuPos.maxH }}>
                    {[['weak', 'Weak Magnet'], ['strong', 'Strong Magnet']].map(([mode, label]) => (
                      <button
                        key={mode}
                        type="button"
                        role="menuitemradio"
                        aria-checked={magnetMode === mode}
                        className={`sc-rail-item${magnetMode === mode ? ' active' : ''}`}
                        onClick={() => { setMagnetMode(mode); setRailOpen(null); }}
                      >
                        <span className="sc-magnet-ico" aria-hidden="true">
                          <AdcIcon name="magnet" className="sc-rail-item-ico" />
                          {mode === 'strong' && <span className="sc-magnet-spark">✦</span>}
                        </span>
                        <span className="sc-rail-item-label">{label}</span>
                        {magnetMode === mode && <ChartIcon name="check" size={14} />}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="sc-tool-row">
                <button
                  type="button"
                  className={`sc-rail-btn${stayInDrawing ? ' active' : ''}`}
                  aria-label={`Stay in Drawing Mode: ${stayInDrawing ? 'On' : 'Off'}`}
                  title="Stay in Drawing Mode — keep the tool active after placing a drawing"
                  aria-pressed={stayInDrawing}
                  onClick={() => setStayInDrawing((v) => !v)}
                >
                  <AdcIcon name="stayDrawing" />
                </button>
              </div>

              <div className="sc-tool-row">
                <button
                  type="button"
                  className={`sc-rail-btn${drawingsLocked ? ' active' : ''}`}
                  aria-label={drawingsLocked ? 'Unlock All Drawings' : 'Lock All Drawings'}
                  title={drawingsLocked ? 'Unlock all drawings' : 'Lock all drawings — protect them from selection and editing'}
                  aria-pressed={drawingsLocked}
                  onClick={() => { setDrawingsLocked((v) => !v); if (!drawingsLocked) select(null); setRailOpen(null); }}
                >
                  <AdcIcon name="lockAll" />
                </button>
              </div>

              <div className={`sc-tool-row${railOpen === 'hideAll' ? ' is-open is-low' : ''}`}>
                <button
                  type="button"
                  className={`sc-rail-btn${drawingsHidden || indicatorsHidden ? ' active' : ''}`}
                  aria-label="Hide all"
                  title={drawingsHidden ? 'Show all drawings' : 'Hide all drawings'}
                  aria-pressed={drawingsHidden}
                  onClick={() => { setDrawingsHidden((v) => !v); if (!drawingsHidden) select(null); }}
                >
                  <AdcIcon name="hideAll" />
                </button>
                <button
                  type="button"
                  className={`sc-rail-more${railOpen === 'hideAll' ? ' active' : ''}`}
                  aria-label="Hide all: more tools"
                  title="Hide all: more tools"
                  aria-haspopup="menu"
                  aria-expanded={railOpen === 'hideAll'}
                  onClick={(e) => toggleRailMenu('hideAll', e)}
                >
                  <AdcIcon name="caret" />
                </button>
                {railOpen === 'hideAll' && (
                  <div className="sc-rail-menu sc-rail-menu-sm" role="menu" aria-label="Hide tools" data-rail-menu="hideAll" ref={overlayRef} style={{ top: railMenuPos.top, left: railMenuPos.left, maxHeight: railMenuPos.maxH }}>
                    {[
                      ['Hide drawings', drawingsHidden, () => { setDrawingsHidden(true); select(null); }],
                      ['Hide indicators', indicatorsHidden, () => setIndicatorsHidden(true)],
                      ['Hide all', drawingsHidden && indicatorsHidden, () => { setDrawingsHidden(true); setIndicatorsHidden(true); select(null); }],
                      ['Show all', !drawingsHidden && !indicatorsHidden, () => { setDrawingsHidden(false); setIndicatorsHidden(false); }],
                    ].map(([label, on, fn]) => (
                      <button
                        key={label}
                        type="button"
                        role="menuitemcheckbox"
                        aria-checked={on}
                        className={`sc-rail-item${on ? ' active' : ''}`}
                        onClick={() => { fn(); setRailOpen(null); }}
                      >
                        <span className="sc-rail-item-label">{label}</span>
                        {on && <ChartIcon name="check" size={14} />}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="sc-rail-div" aria-hidden="true" />

              <div className="sc-tool-row">
                <button
                  type="button"
                  className="sc-rail-btn sc-rail-danger"
                  data-rail-tool="deleteAll"
                  aria-label="Delete All Drawings"
                  title="Delete all drawings on this symbol & timeframe"
                  disabled={!drawingCount}
                  onClick={(e) => { if (railOpen === 'deleteAll') { setRailOpen(null); setConfirmDeleteAll(false); } else openDeleteAllConfirm(e.currentTarget.getBoundingClientRect()); }}
                >
                  <AdcIcon name="deleteAll" />
                </button>
              </div>

              <div className="sc-rail-spacer" />

              <div className="sc-rail-div" aria-hidden="true" />

              <div className="sc-tool-row">
                <button
                  type="button"
                  className={`sc-rail-btn${favBarVisible ? ' active' : ''}`}
                  aria-label={favBarVisible ? 'Hide favourites bar' : 'Show favourites bar'}
                  title={favBarVisible ? 'Hide favourites bar' : 'Show favourites bar'}
                  aria-pressed={favBarVisible}
                  onClick={() => setFavBarVisible((v) => !v)}
                >
                  <AdcIcon name="favBar" />
                </button>
              </div>
              <div className="sc-tool-row">
                <button
                  type="button"
                  className={`sc-rail-btn${objectTreeOpen ? ' active' : ''}`}
                  aria-label="Object tree"
                  title="Object tree — list, hide, lock and delete drawings"
                  aria-pressed={objectTreeOpen}
                  onClick={() => setObjectTreeOpen((v) => !v)}
                >
                  <AdcIcon name="objectTree" />
                </button>
              </div>
            </div>
          </aside>
        )}

        {/* ── chart plot + bottom range bar ── */}
        <div className="sc-plot-wrap">
          <div
            ref={stageRef}
            className={`sc-stage term-chart-stage${drawTool !== 'cursor' ? ' draw-mode' : ''}`}
            data-tool={drawTool}
            data-cursor={activeCursorMode}
            style={{ background: chartSettings.canvasBg }}
            onContextMenu={(e) => {
              const rect = stageRef.current?.getBoundingClientRect();
              if (!rect) return;
              const hit = hitTestAt(e.clientX - rect.left, e.clientY - rect.top);
              e.preventDefault();
              if (hit) select(hit.id);
              // Flip up/left when clicked low/right, then clamp inside the
              // chart window (estimated menu size; overlayRef re-clamps with
              // the measured size once rendered).
              const itemCount = hit ? 10 : 9;
              const pricePaneTop = paneBoxList[0]?.top || 0;
              const menuPrice = candlesSeriesRef.current?.coordinateToPrice(e.clientY - rect.top - pricePaneTop);
              const placed = placeOverlay({
                anchor: { left: e.clientX, top: e.clientY, width: 0, height: 0 },
                size: { width: 220, height: itemCount * 30 + 10 },
                // Stage bounds, not chart-root bounds: the menu lives
                // inside the stage (overflow:hidden), so flipping must
                // trigger at the stage bottom. overlayRef then re-clamps
                // with the measured height.
                bounds: intersectBounds(rect, { left: 0, top: 0, width: window.innerWidth || 0, height: window.innerHeight || 0 }),
                placement: 'point', margin: 4,
              });
              setContextMenu({ x: placed.left - rect.left, y: placed.top - rect.top, id: hit ? hit.id : null, price: Number(menuPrice) > 0 ? Number(menuPrice) : null });
            }}
          >
            <div ref={containerRef} className="sc-canvas term-chart-canvas" />
            {hoverAxis && chartSettings.crosshairLabels && (
              <div className="sc-crosshair-axis-label" style={{ top: hoverAxis.top }} aria-hidden="true">{hoverAxis.text}</div>
            )}
            <svg ref={svgRef} className="sc-draw-svg" aria-hidden="true" />
            {favBarVisible && toolFavorites.length > 0 && (
              <div className="sc-fav-bar" role="toolbar" aria-label="Favourite drawing tools">
                {toolFavorites.map((id) => {
                  const spec = TOOL_SPECS[id];
                  if (!spec) return null;
                  return (
                    <button
                      key={id}
                      type="button"
                      className={`sc-fav-btn${drawTool === id ? ' active' : ''}`}
                      data-fav-tool={id}
                      aria-label={spec.label}
                      title={`${spec.label}${spec.shortcut ? ` (${spec.shortcut})` : ''}`}
                      aria-pressed={drawTool === id}
                      onClick={() => setDrawTool(id)}
                    >
                      {id === 'measure' ? <AdcIcon name="measure" /> : <ToolIcon id={id} />}
                    </button>
                  );
                })}
              </div>
            )}
            {textEditor && (
              <input
                className="sc-text-editor"
                style={{ left: Math.max(6, Math.min(textEditor.x, (stageRef.current?.clientWidth || 300) - 156)), top: Math.max(6, Math.min(textEditor.y - 10, (stageRef.current?.clientHeight || 200) - 34)) }}
                value={textEditor.value}
                autoFocus
                maxLength={240}
                aria-label="Drawing text"
                onFocus={(e) => e.target.select()}
                onChange={(e) => setTextEditorValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') { e.preventDefault(); commitTextEditor(textEditor.value); }
                  else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelTextEditor(); }
                }}
                onBlur={() => commitTextEditor(textEditor.value)}
              />
            )}

            {/* Altrady legend / status line (Settings > Status Line) */}
            <div
              className={`sc-legend ds-root${legendMoreId ? ' sc-legend-menu-open' : ''}`} aria-live="off"
              style={{
                fontSize: chartSettings.statusFontSize,
                color: chartSettings.statusTextColor,
                ...(chartSettings.statusBackground
                  ? { background: 'rgba(19,23,34,0.72)', borderRadius: 6, padding: '4px 8px' }
                  : {}),
              }}
            >
              <div className="sc-legend-col">
                <div className="sc-legend-top">
                  {(chartSettings.statusSymbol || chartSettings.statusInterval || chartSettings.statusExchange) && (
                    <div className="sc-legend-head">
                      {chartSettings.statusSymbol && <span className="sc-legend-sym">{displaySymbol}</span>}
                      {chartSettings.statusSymbol && chartSettings.statusInterval && <span className="sc-legend-dot">•</span>}
                      {chartSettings.statusInterval && <span className="sc-legend-tf">{timeframe}</span>}
                      {(chartSettings.statusSymbol || chartSettings.statusInterval) && chartSettings.statusExchange && <span className="sc-legend-dot">•</span>}
                      {chartSettings.statusExchange && <span className="sc-legend-venue">{venueLine}</span>}
                    </div>
                  )}
                  {legendCandle && (chartSettings.statusOhlc || chartSettings.statusChange || chartSettings.statusVolume) && (
                    <div className={`sc-legend-ohlc ${legendUp ? 'is-up' : 'is-down'}`}>
                      {chartSettings.statusOhlc && (
                        <div className="sc-legend-ohlc-group">
                          <span><i>o</i><b>{fmtLegendPrice(legendCandle.open)}</b></span>
                          <span><i>h</i><b>{fmtLegendPrice(legendCandle.high)}</b></span>
                          <span><i>l</i><b>{fmtLegendPrice(legendCandle.low)}</b></span>
                          <span><i>c</i><b>{fmtLegendPrice(legendCandle.close)}</b></span>
                        </div>
                      )}
                      {chartSettings.statusChange && (
                        <>
                          <span>{legendDiff >= 0 ? '+' : '-'}{fmtLegendPrice(Math.abs(legendDiff))}</span>
                          <span>({legendDiff >= 0 ? '+' : '-'}{Math.abs(legendPct).toFixed(2)}%)</span>
                        </>
                      )}
                      {chartSettings.statusVolume && legendVol != null && (
                        <span className={`sc-legend-vol ${legendVolUp ? 'is-up' : 'is-down'}`}><i>Vol</i><b>{fmtCompactVol(legendVol)}</b></span>
                      )}
                    </div>
                  )}
                </div>
                {compareError && <div className="sc-compare-error" role="status">{compareError}</div>}
                {chartSettings.statusIndicators && !legendCollapsed && (topLegendRows.length > 0 || topCustomRows.length > 0) && (
                  <div className={`sc-legend-rows${legendMoreId ? ' is-menu-open' : ''}`}>
                    {topLegendRows.map((row) => (
                      <div key={row.id} className={`sc-legend-row${activeLegendRowId === row.id ? ' is-active' : ''}`} title={row.title || row.name}
                        onClick={(e) => toggleLegendRow(row.id, e)}>
                        {chartSettings.statusIndicatorTitles && (
                          <span className="sc-legend-name">
                            {row.name}
                            {chartSettings.statusIndicatorArgs && row.params ? <em> {row.params}</em> : null}
                          </span>
                        )}
                        <span className="sc-legend-vals">
                          {row.values.map((v, i) => <span key={i} style={{ color: v.color }}>{v.text}</span>)}
                          {row.values.length > 0 && row.values.every((v) => v.text === '—') && (
                            <span className="sc-legend-nodata" title="No values yet — this feed may have no volume, or history is shorter than the indicator length">no data</span>
                          )}
                        </span>
                        {legendActions(row)}
                      </div>
                    ))}
                    {topCustomRows.map((row) => (
                      <div key={row.id} className={`sc-legend-row${activeLegendRowId === row.id ? ' is-active' : ''}`} title={row.title || row.name}
                        onClick={(e) => toggleLegendRow(row.id, e)}>
                        {chartSettings.statusIndicatorTitles && <span className="sc-legend-name">{row.name}</span>}
                        <span className="sc-legend-vals">
                          {row.values.map((v, i) => <span key={i} style={{ color: v.color }}>{v.text}</span>)}
                        </span>
                        {legendActions(row)}
                      </div>
                    ))}
                  </div>
                )}
                {chartSettings.statusIndicators && (topLegendRows.length > 0 || topCustomRows.length > 0 || paneLabelRows.length > 0) && (
                  <button
                    type="button"
                    className="sc-legend-collapse"
                    aria-label={legendCollapsed ? 'Show indicators' : 'Hide indicators'}
                    aria-expanded={!legendCollapsed}
                    title={legendCollapsed ? 'Show indicators' : 'Hide indicators'}
                    onClick={() => setLegendCollapsed((v) => !v)}
                  >
                    <AdcIcon name="chevronUp" className={legendCollapsed ? 'is-collapsed' : ''} />
                  </button>
                )}
              </div>
            </div>

            {/* In-pane oscillator labels (Altrady): name/params/values at the
                pane's top-left; hover (or tap on touch) shows options. */}
            {chartSettings.statusIndicators && !legendCollapsed && paneLabelRows.map(({ row, top }) => (
              <div
                key={row.id}
                className={`sc-pane-label sc-legend-row${activeLegendRowId === row.id ? ' is-active' : ''}${legendMoreId === row.id ? ' is-menu-open' : ''}`}
                style={{ top, fontSize: chartSettings.statusFontSize, color: chartSettings.statusTextColor }}
                title={row.title || row.name}
                onClick={(e) => toggleLegendRow(row.id, e)}
              >
                {chartSettings.statusIndicatorTitles && (
                  <span className="sc-legend-name">
                    {row.name}
                    {chartSettings.statusIndicatorArgs && row.params ? <em> {row.params}</em> : null}
                  </span>
                )}
                <span className="sc-legend-vals">
                  {row.values.map((v, i) => <span key={i} style={{ color: v.color }}>{v.text}</span>)}
                </span>
                {legendActions(row)}
              </div>
            ))}

            {/* Floating style toolbar: per-type capability map — only controls
                the renderer honours for this drawing type. */}
            {showSelToolbar && selCaps && (
              <div ref={selToolbarRef} className="sc-sel-toolbar" role="toolbar" aria-label="Drawing options" onPointerDown={(e) => e.stopPropagation()}>
                <span className="sc-sel-grip" title="Drag the drawing on the chart to move it" aria-hidden="true">
                  <svg width="14" height="16" viewBox="0 0 14 16" fill="currentColor"><circle cx="3" cy="3" r="1.4" /><circle cx="7" cy="3" r="1.4" /><circle cx="11" cy="3" r="1.4" /><circle cx="3" cy="8" r="1.4" /><circle cx="7" cy="8" r="1.4" /><circle cx="11" cy="8" r="1.4" /><circle cx="3" cy="13" r="1.4" /><circle cx="7" cy="13" r="1.4" /><circle cx="11" cy="13" r="1.4" /></svg>
                </span>
                {selCaps.templates && (
                  <span className="sc-sel-wrap">
                    <button type="button" className={`sc-sel-btn${stylePop === 'templates' ? ' active' : ''}`} title="Templates" aria-label="Templates" aria-expanded={stylePop === 'templates'} onClick={() => setStylePop((v) => (v === 'templates' ? null : 'templates'))}>
                      <AdcIcon name="templates" />
                    </button>
                    {stylePop === 'templates' && (
                      <div className="sc-sel-pop sc-sel-pop-list" role="dialog" aria-label="Drawing templates" ref={overlayRef}>
                        <button type="button" className="sc-sel-pop-item" onClick={saveTemplate}>Save as template</button>
                        {templates.map((tpl, i) => (
                          <span key={i} className="sc-tpl-row">
                            <button type="button" className="sc-sel-pop-item" onClick={() => applyTemplate(tpl)}>
                              <span className="sc-tpl-dot" style={{ background: tpl.color || DRAWING_DEFAULT_COLOR }} />{tpl.name}
                            </button>
                            <button type="button" className="sc-tpl-del" aria-label={`Delete template ${tpl.name}`} title="Delete template"
                              onClick={() => deleteTemplate(i)}>✕</button>
                          </span>
                        ))}
                        {templates.length === 0 && <div className="sc-sel-pop-empty">No templates yet</div>}
                      </div>
                    )}
                  </span>
                )}
                {[
                  selCaps.line && ['color', 'Line colour', curColor, (c) => { applyStyleToSelected({ color: c }); setDrawColor(c); }, selectedDrawing.opacity ?? 1, (v) => applyStyleToSelected({ opacity: v })],
                  selCaps.fill && ['fill', 'Fill colour', selectedDrawing.fillColor || curColor, (c) => applyStyleToSelected({ fillColor: c }), selectedDrawing.fillOpacity ?? 1, (v) => applyStyleToSelected({ fillOpacity: v })],
                  selCaps.text && ['text', 'Text colour', curTextColor, (c) => applyStyleToSelected({ textColor: c }), selectedDrawing.textOpacity ?? 1, (v) => applyStyleToSelected({ textOpacity: v })],
                ].filter(Boolean).map(([key, label, value, apply, opa, applyOpa]) => (
                  <span className="sc-sel-wrap" key={key}>
                    <button
                      type="button"
                      className={`sc-sel-btn sc-sel-under${stylePop === key ? ' active' : ''}`}
                      title={label} aria-label={label} aria-expanded={stylePop === key}
                      onClick={() => setStylePop((v) => (v === key ? null : key))}
                    >
                      {key === 'text' ? <span className="sc-sel-A">A</span> : key === 'fill'
                        ? <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2" fill="currentColor" fillOpacity="0.35" /></svg>
                        : <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 20l4.5-1 10-10a2.1 2.1 0 0 0-3-3l-10 10L4 20z" /><path d="M13.5 7.5l3 3" /></svg>}
                      <i style={{ background: value }} />
                    </button>
                    {stylePop === key && (
                      <div className="sc-sel-pop sc-sel-pop-colour" ref={overlayRef}>
                        <ColorPicker value={value} onChange={apply} opacity={opa} onOpacity={applyOpa}
                          recent={recentColors} onRecent={pushRecentColor} label={label} />
                      </div>
                    )}
                  </span>
                ))}
                {selCaps.font && (
                  <span className="sc-sel-wrap">
                    <button type="button" className={`sc-sel-btn sc-sel-font${stylePop === 'font' ? ' active' : ''}`} title="Font size" aria-label="Font size" aria-expanded={stylePop === 'font'} onClick={() => setStylePop((v) => (v === 'font' ? null : 'font'))}>{curFont}</button>
                    {stylePop === 'font' && (
                      <div className="sc-sel-pop sc-sel-pop-list sc-sel-pop-scroll" role="dialog" aria-label="Font size" ref={overlayRef}>
                        {TEXT_SIZES.map((n) => (
                          <button key={n} type="button" className={`sc-sel-pop-item${curFont === n ? ' active' : ''}`} onClick={() => { applyStyleToSelected({ fontSize: n }); setStylePop(null); }}>{n}</button>
                        ))}
                      </div>
                    )}
                  </span>
                )}
                {selCaps.bold && (
                  <button type="button" className={`sc-sel-btn sc-sel-bold${selectedDrawing.bold ? ' active' : ''}`} title="Bold" aria-label="Bold text" aria-pressed={!!selectedDrawing.bold}
                    onClick={() => applyStyleToSelected({ bold: !selectedDrawing.bold })}>B</button>
                )}
                {selCaps.width && (
                  <span className="sc-sel-wrap">
                    <button type="button" className={`sc-sel-btn${stylePop === 'width' ? ' active' : ''}`} title={`Line width ${curWidth}px`} aria-label="Line width" aria-expanded={stylePop === 'width'} onClick={() => setStylePop((v) => (v === 'width' ? null : 'width'))}>
                      <span className="sc-sel-line" style={{ height: Math.max(1, curWidth) }} />
                    </button>
                    {stylePop === 'width' && (
                      <div className="sc-sel-pop sc-sel-pop-list" role="dialog" aria-label="Line width" ref={overlayRef}>
                        {LINE_WIDTHS.map((n) => (
                          <button key={n} type="button" className={`sc-sel-pop-item${curWidth === n ? ' active' : ''}`} onClick={() => {
                            if (isFibType(selectedDrawing.type) || selectedDrawing.type === 'gannSquareFixed') {
                              const lvls = normalizeFibLevels(selectedDrawing.fibLevels) || defaultLevelsFor(selectedDrawing.type);
                              applyStyleToSelected({ width: n, levelsLineWidth: n, fibLevels: lvls.map((l) => ({ ...l, width: n })) });
                            } else applyStyleToSelected({ width: n });
                            setDrawWidth(n); setStylePop(null);
                          }}>
                            <span className="sc-sel-line" style={{ height: n, width: 36 }} />{n}px
                          </button>
                        ))}
                      </div>
                    )}
                  </span>
                )}
                {selCaps.style && (
                  <span className="sc-sel-wrap">
                    <button type="button" className={`sc-sel-btn${stylePop === 'style' ? ' active' : ''}`} title={`Line style: ${curLineStyle}`} aria-label="Line style" aria-expanded={stylePop === 'style'} onClick={() => setStylePop((v) => (v === 'style' ? null : 'style'))}>
                      <span className={`sc-sel-dash ${curLineStyle}`} />
                    </button>
                    {stylePop === 'style' && (
                      <div className="sc-sel-pop sc-sel-pop-list" role="dialog" aria-label="Line style" ref={overlayRef}>
                        {['solid', 'dashed', 'dotted'].map((st) => (
                          <button key={st} type="button" className={`sc-sel-pop-item${curLineStyle === st ? ' active' : ''}`} onClick={() => {
                            if (isFibType(selectedDrawing.type) || selectedDrawing.type === 'gannSquareFixed') {
                              const lvls = normalizeFibLevels(selectedDrawing.fibLevels) || defaultLevelsFor(selectedDrawing.type);
                              applyStyleToSelected({ lineStyle: st, levelsLineStyle: st, fibLevels: lvls.map((l) => ({ ...l, style: st })) });
                            } else applyStyleToSelected({ lineStyle: st });
                            setStylePop(null);
                          }}>
                            <span className={`sc-sel-dash ${st}`} />{st}
                          </button>
                        ))}
                      </div>
                    )}
                  </span>
                )}
                {selCaps.addText && TOOL_SPECS[selectedDrawing.type]?.editable && (
                  <button type="button" className="sc-sel-btn sc-sel-addtext" title="Add text" aria-label="Add text" onClick={() => openTextEditor(selectedDrawing.id)}>+ Add text</button>
                )}
                {selCaps.alert && !disablePriceAlerts && (
                  <button
                    type="button"
                    className={`sc-sel-btn${selectedDrawing.alert ? ' active' : ''}`}
                    title={selectedDrawing.alert ? 'Alert on drawing: on' : 'Add alert on drawing'}
                    aria-label="Add alert on drawing"
                    aria-pressed={!!selectedDrawing.alert}
                    onClick={() => (selectedDrawing.alert ? updateDrawing(selectedDrawing.id, { alert: false }) : addAlertFor(selectedDrawing.id))}
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><circle cx="11.5" cy="13" r="7" /><path d="M11.5 9.5v3.5l2.2 1.6M19.5 4v5M17 6.5h5" /></svg>
                  </button>
                )}
                {selCaps.settings && (
                  <button type="button" className="sc-sel-btn" title="Settings" aria-label="Drawing settings" onClick={() => { setSettingsTab('style'); setSettingsId(selectedDrawing.id); setStylePop(null); }}>
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3.1" /><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.56 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.65 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.01a1.7 1.7 0 0 0 1.03-1.56V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1.03 1.56h.01a1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.01a1.7 1.7 0 0 0 1.56 1.03H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1.03z" /></svg>
                  </button>
                )}
                {selCaps.lock && (
                  <button
                    type="button"
                    className={`sc-sel-btn${selectedDrawing.locked ? ' active' : ''}`}
                    title={selectedDrawing.locked ? 'Unlock drawing' : 'Lock drawing'}
                    aria-label={selectedDrawing.locked ? 'Unlock drawing' : 'Lock drawing'}
                    aria-pressed={!!selectedDrawing.locked}
                    onClick={() => { updateDrawing(selectedDrawing.id, { locked: !selectedDrawing.locked }); setStylePop(null); }}
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="5" y="10.5" width="14" height="9.5" rx="2" /><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" strokeLinecap="round" /></svg>
                  </button>
                )}
                {selCaps.remove && (
                  <button type="button" className="sc-sel-btn sc-sel-del" title="Delete drawing (Del)" aria-label="Delete drawing" onClick={() => { deleteSelected(); setStylePop(null); }}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4.5 7h15M9.5 7V4.6h5V7M6.5 7l.8 12.2h9.4L17.5 7M10 11v5M14 11v5" /></svg>
                  </button>
                )}
              </div>
            )}

            {/* Context menus (right-click): drawing menu + chart background
                quick actions. */}
            {contextMenu && (() => {
              const ctxDrawing = contextMenu.id ? drawings.find((d) => d.id === contextMenu.id) : null;
              const close = () => setContextMenu(null);
              const item = (label, fn, key = label) => (
                <button key={key} type="button" role="menuitem" className="sc-context-item"
                  onClick={() => { fn(); close(); }}>{label}</button>
              );
              return (
                <div
                  key={`${contextMenu.x}-${contextMenu.y}-${contextMenu.id || 'chart'}`}
                  ref={overlayRef}
                  className="sc-context-menu" role="menu"
                  aria-label={ctxDrawing ? 'Drawing menu' : 'Chart menu'}
                  style={{ left: contextMenu.x, top: contextMenu.y }}
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  {item('Reset chart view', () => resetZoom())}
                  {contextMenu.price > 0 && item(`Copy price ${formatCopyPrice(contextMenu.price, isForex ? fxPrecision : precisionForPrice(contextMenu.price))}`, () => copyPriceAt(contextMenu.price))}
                  {ctxDrawing ? (
                    <>
                      <div className="sc-context-sub-wrap">
                        <button type="button" role="menuitem" className="sc-context-item" aria-haspopup="menu"
                          aria-expanded={!!contextMenu.sub}
                          onMouseEnter={() => setContextMenu((m) => (m ? { ...m, sub: true } : m))}
                          onClick={() => setContextMenu((m) => (m ? { ...m, sub: !m.sub } : m))}>
                          Template <span aria-hidden="true">›</span>
                        </button>
                        {contextMenu.sub && (
                          <div className="sc-context-sub" role="menu" aria-label="Templates" ref={overlayRef}>
                            {templates.map((tpl, i) => item(tpl.name, () => applyTemplateTo(ctxDrawing.id, tpl), `tpl-${i}`))}
                            {templates.length === 0 && <div className="sc-sel-pop-empty">No templates yet</div>}
                            {item('Save as template…', () => saveTemplateFor(ctxDrawing), 'tpl-save')}
                          </div>
                        )}
                      </div>
                      {item('Settings…', () => { setSettingsTab('style'); setSettingsId(ctxDrawing.id); })}
                      {item('Clone', () => cloneDrawing(ctxDrawing.id))}
                      {item('Copy', () => copyDrawing(ctxDrawing.id))}
                      {item(ctxDrawing.locked ? 'Unlock' : 'Lock', () => updateDrawing(ctxDrawing.id, { locked: !ctxDrawing.locked }))}
                      {item(ctxDrawing.hidden ? 'Show' : 'Hide', () => updateDrawing(ctxDrawing.id, { hidden: !ctxDrawing.hidden }))}
                      {item('Remove', () => deleteDrawing(ctxDrawing.id))}
                      {!disablePriceAlerts && item(ctxDrawing.alert ? 'Remove alert' : 'Add alert…', () => (ctxDrawing.alert
                        ? updateDrawing(ctxDrawing.id, { alert: false }) : addAlertFor(ctxDrawing.id)))}
                    </>
                  ) : (
                    <>
                      {!disablePriceAlerts && contextMenu.price > 0 && item(`Add alert at ${formatCopyPrice(contextMenu.price, isForex ? fxPrecision : precisionForPrice(contextMenu.price))}…`, () => createPriceAlert(contextMenu.price))}
                      {!disablePriceAlerts && item(`Price alerts${priceAlerts.length ? ` (${priceAlerts.length})` : ''}…`, () => { loadPriceAlerts(); setAlertsPanelOpen(true); })}
                      {item('Object tree', () => setObjectTreeOpen(true))}
                      {item(drawingsHidden ? 'Show drawings' : 'Hide drawings', () => { setDrawingsHidden((v) => !v); if (!drawingsHidden) select(null); })}
                      {item(indicatorsHidden ? 'Show indicators' : 'Hide indicators', () => setIndicatorsHidden((v) => !v))}
                      {item('Delete all drawings…', () => { const r = stageRef.current?.getBoundingClientRect(); openDeleteAllConfirm({ left: (r ? r.left : 0) + contextMenu.x, top: (r ? r.top : 0) + contextMenu.y, width: 0, height: 0 }, 'point'); })}
                      {item('Chart settings…', () => openChartSettings())}
                    </>
                  )}
                </div>
              );
            })()}

            {/* Object tree: drawing groups, drawings, active indicators. */}
            {objectTreeOpen && (() => {
              const eyeBtn = (hidden, onClick, label) => (
                <button type="button" aria-label={hidden ? `Show ${label}` : `Hide ${label}`} title={hidden ? 'Show' : 'Hide'} aria-pressed={!!hidden} onClick={onClick}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="3" />{hidden && <path d="M4 20L20 4" strokeLinecap="round" />}</svg>
                </button>
              );
              const lockBtn = (locked, onClick, label) => (
                <button type="button" aria-label={locked ? `Unlock ${label}` : `Lock ${label}`} title={locked ? 'Unlock' : 'Lock'} aria-pressed={!!locked} onClick={onClick}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="5" y="10.5" width="14" height="9.5" rx="2" />{locked
                    ? <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" strokeLinecap="round" />
                    : <path d="M8 10.5V8a4 4 0 0 1 7.8-1.2" strokeLinecap="round" />}</svg>
                </button>
              );
              const gearBtn = (onClick, label) => (
                <button type="button" aria-label={`${label} settings`} title="Settings" onClick={onClick}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3.1" /><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.56 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.65 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.01a1.7 1.7 0 0 0 1.03-1.56V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1.03 1.56h.01a1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.01a1.7 1.7 0 0 0 1.56 1.03H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1.03z" /></svg>
                </button>
              );
              const newGroup = () => {
                if (drawingGroups.length >= 24) { showToast('Drawing group limit reached (24)'); return; }
                const id = `g_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
                setDrawingGroups((prev) => (prev.length >= 24 ? prev : [...prev, { id, name: `Group ${prev.length + 1}` }]));
                if (selectedId) updateDrawing(selectedId, { groupId: id });
                showToast(selectedId ? 'Group created with the selected drawing' : 'Group created — assign drawings with the group selector');
              };
              const indicatorLabel = (id) => (id === 'volume' ? 'Volume'
                : id.startsWith('custom:')
                  ? (customIndicators.find((c) => `custom:${c._id}` === id)?.name || id)
                  : (CHART_INDICATORS.find((i) => i.id === id)?.label || id));
              const drawingRow = (d) => (
                <div key={d.id} className={`sc-object-row${d.id === selectedId ? ' active' : ''}`}>
                  <button type="button" className="sc-object-name" onClick={() => select(d.id)} title={TOOL_SPECS[d.type]?.label || d.type}>
                    <span className="sc-tpl-dot" style={{ background: d.color || DRAWING_DEFAULT_COLOR }} />
                    <span className="sc-object-name-text">{d.name || TOOL_SPECS[d.type]?.label || d.type}</span>
                  </button>
                  <select className="sc-object-group-sel" aria-label="Drawing group" title="Group"
                    value={d.groupId || ''} onChange={(e) => updateDrawing(d.id, { groupId: e.target.value || null })}>
                    <option value="">No group</option>
                    {drawingGroups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                  </select>
                  {eyeBtn(d.hidden, () => updateDrawing(d.id, { hidden: !d.hidden }), 'drawing')}
                  {lockBtn(d.locked, () => updateDrawing(d.id, { locked: !d.locked }), 'drawing')}
                  {gearBtn(() => { setSettingsTab('style'); setSettingsId(d.id); }, 'Drawing')}
                  <button type="button" aria-label="Delete drawing" title="Delete" onClick={() => deleteDrawing(d.id)}>✕</button>
                </div>
              );
              const ungrouped = [...drawings].reverse().filter((d) => !d.groupId || !drawingGroups.some((g) => g.id === d.groupId));
              return (
                <div className="sc-object-tree" role="dialog" aria-label="Object tree" ref={overlayRef} onPointerDown={(e) => e.stopPropagation()}>
                  <div className="sc-object-head">
                    <span className="sc-object-title">Object tree</span>
                    <span className="sc-object-head-actions">
                      <button type="button" onClick={newGroup}>New group</button>
                      <button type="button" disabled={!drawings.length}
                        onClick={(e) => openDeleteAllConfirm(e.currentTarget.getBoundingClientRect())}>Remove all</button>
                      <button type="button" className="sc-object-close" aria-label="Close object tree" onClick={() => setObjectTreeOpen(false)}>✕</button>
                    </span>
                  </div>
                  <div className="sc-object-scroll">
                    {drawingGroups.map((g) => {
                      const members = [...drawings].reverse().filter((d) => d.groupId === g.id);
                      const allHidden = members.length > 0 && members.every((d) => d.hidden);
                      const allLocked = members.length > 0 && members.every((d) => d.locked);
                      return (
                        <div key={g.id} className="sc-object-group">
                          <div className="sc-object-row sc-object-group-row">
                            <span className="sc-object-name sc-object-group-name" title={g.name}>▾ {g.name} ({members.length})</span>
                            {eyeBtn(allHidden, () => bulkUpdateDrawings(members.map((d) => d.id), { hidden: !allHidden }), 'group')}
                            {lockBtn(allLocked, () => bulkUpdateDrawings(members.map((d) => d.id), { locked: !allLocked }), 'group')}
                            <button type="button" aria-label="Delete group and its drawings" title="Delete group"
                              onClick={() => { deleteManyDrawings(members.map((d) => d.id)); setDrawingGroups((prev) => prev.filter((v) => v.id !== g.id)); }}>✕</button>
                          </div>
                          {members.map(drawingRow)}
                          {members.length === 0 && <div className="sc-object-empty">Empty group</div>}
                        </div>
                      );
                    })}
                    {drawings.length === 0 && <div className="sc-object-empty">No drawings on {displaySymbol} {timeframe}</div>}
                    {ungrouped.map(drawingRow)}
                    {activeIndicators.length > 0 && <div className="sc-object-sec">Indicators</div>}
                    {activeIndicators.map((id) => (
                      <div key={id} className="sc-object-row">
                        <span className="sc-object-name" title={indicatorLabel(id)}><span className="sc-object-name-text">{indicatorLabel(id)}</span></span>
                        {eyeBtn(hiddenIndicators.includes(id), () => setHiddenIndicators((prev) => (prev.includes(id) ? prev.filter((v) => v !== id) : [...prev, id])), 'indicator')}
                        {gearBtn(() => openIndicators(), 'Indicator')}
                        <button type="button" aria-label="Remove indicator" title="Remove" onClick={() => toggleIndicator(id)}>✕</button>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })()}

            {/* Active tool hint */}
            {drawTool !== 'cursor' && !isCursorTool(drawTool) && activeTool.hint && (
              <div className="sc-tool-hint" role="status">{activeTool.hint} · Esc to cancel</div>
            )}

            {/* Altrady pane controls (top-right of plot) */}
            <div className="sc-pane-controls" role="group" aria-label="Pane controls" style={{ right: axisW + 4 }}>
              <button type="button" title="Collapse pane" aria-label="Collapse pane" aria-pressed={panesCollapsed} className={panesCollapsed ? 'active' : ''} onClick={() => setPanesCollapsed(true)}>
                <AdcIcon name="chevronUp" />
              </button>
              <button type="button" title="Restore pane" aria-label="Restore pane" onClick={restorePanes}>
                <AdcIcon name="paneRestore" />
              </button>
            </div>

            {/* Altrady price-scale controls A / L: bottom-right of the
                PRICE pane inside the axis gutter, above oscillator panes.
                Hidden until the price pane is measured — the old
                stage-bottom fallback sat inside the lowest oscillator. */}
            <div className="sc-scale-controls" role="group" aria-label="Price scale" style={scaleAnchor ? {
              right: scaleAnchor.right,
              top: scaleAnchor.top, bottom: 'auto', transform: 'translateY(-100%)',
            } : { visibility: 'hidden' }}>
              <button
                type="button"
                title="Auto (fit data to scale)"
                aria-label="Auto (fit data to scale)"
                aria-pressed={autoScaleOn}
                className={autoScaleOn ? 'active' : ''}
                onClick={() => setAutoScaleOn((v) => !v)}
              >A</button>
              <button
                type="button"
                title="Logarithmic price scale"
                aria-label="Logarithmic price scale"
                aria-pressed={logScale}
                className={logScale ? 'active' : ''}
                onClick={() => { setLogScale((v) => !v); setAutoScaleOn(true); }}
              >L</button>
            </div>

            {gridTradeArrows.map((t) => (
              <span
                key={t.key}
                ref={(node) => { if (node) tradeArrowRefs.current[t.key] = node; else delete tradeArrowRefs.current[t.key]; }}
                className={`term-trade-arrow ${t.side}`}
                data-trade-arrow={t.side}
                data-trade-price={Number(t.price) || ''}
                title={`${t.side === 'buy' ? 'Buy' : 'Sell'} fill${Number(t.price) > 0 ? ` @ ${Number(t.price)}` : ''}`}
                style={{ display: 'none' }}
              />
            ))}
            {gridHandleRows.map(({ type, label }) => (
              <div
                key={type}
                ref={(node) => { if (node) gridHandleRefs.current[type] = node; else delete gridHandleRefs.current[type]; }}
                className={`term-grid-handle ${type}`}
                data-grid-handle={type}
                role="slider"
                aria-label={`Drag ${label.toLowerCase()}`}
                aria-valuenow={Math.round((Number(gridOverlay[type]) || 0) * 1e8) / 1e8}
                title={`Drag to move ${label.toLowerCase()}`}
                onPointerDown={(event) => beginGridDrag(type, event)}
                onPointerMove={moveGridDrag}
                onPointerUp={endGridDrag}
                onPointerCancel={cancelGridDrag}
                onClick={(event) => event.stopPropagation()}
              >
                <div className="term-grid-pill"><span>{label}</span></div>
              </div>
            ))}
            {position && chartSettings.tradingPositions && levels.sl > 0 && (
              <div
                ref={slRowRef}
                className="term-level-row sl"
                title="Drag to move stop loss"
                onPointerDown={(event) => beginDrag('sl', event)}
                onPointerMove={moveDrag}
                onPointerUp={endDrag}
                onPointerCancel={cancelLevelDrag}
                onClick={(event) => event.stopPropagation()}
              >
                <div className="term-level-pill sl" style={{ right: axisW + 8 }}><span className="k">SL</span><b className="term-level-price">{fmtLevel(levels.sl)}</b>{pnlAt(levels.sl) == null ? <small className="term-level-pnl">—</small> : <small className={`term-level-pnl ${pnlAt(levels.sl) >= 0 ? 'up' : 'down'}`}>${Math.abs(pnlAt(levels.sl)).toFixed(2)}</small>}<button type="button" className="term-level-x" aria-label="Remove stop loss" title="Remove stop loss" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); removeLevel('sl'); }}>✕</button></div>
              </div>
            )}
            {position && chartSettings.tradingPositions && levels.tp > 0 && (
              <div
                ref={tpRowRef}
                className="term-level-row tp"
                title="Drag to move take profit"
                onPointerDown={(event) => beginDrag('tp', event)}
                onPointerMove={moveDrag}
                onPointerUp={endDrag}
                onPointerCancel={cancelLevelDrag}
                onClick={(event) => event.stopPropagation()}
              >
                <div className="term-level-pill tp" style={{ right: axisW + 8 }}><span className="k">TP</span><b className="term-level-price">{fmtLevel(levels.tp)}</b>{pnlAt(levels.tp) == null ? <small className="term-level-pnl">—</small> : <small className={`term-level-pnl ${pnlAt(levels.tp) >= 0 ? 'up' : 'down'}`}>${Math.abs(pnlAt(levels.tp)).toFixed(2)}</small>}<button type="button" className="term-level-x" aria-label="Remove take profit" title="Remove take profit" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); removeLevel('tp'); }}>✕</button></div>
              </div>
            )}
            {position && chartSettings.tradingPositions && entry > 0 && (
              <div ref={entryRowRef} className="sc-entry-row" style={{ display: 'none', right: axisW + 8 }}>
                <span className="sc-entry-pill">
                  <span className="k">ENTRY</span>
                  <b className="sc-entry-price">{fmtLevel(entry)}</b>
                  {entryPnl != null && (
                    <small className={entryPnl >= 0 ? 'up' : 'down'}>
                      {entryPnl >= 0 ? '+' : '-'}${Math.abs(entryPnl).toFixed(2)}
                      {entryPnlPct != null && <span className="sc-entry-pct"> ({entryPnlPct >= 0 ? '+' : ''}{entryPnlPct.toFixed(2)}%)</span>}
                    </small>
                  )}
                  {onClosePosition && (
                    <button type="button" className="sc-entry-x" aria-label="Close position" title="Close position"
                      disabled={closingPosition}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => { e.stopPropagation(); closeEntryPosition(); }}>✕</button>
                  )}
                </span>
              </div>
            )}
            {chartSettings.tradingAlerts && priceAlerts.map((a) => (
              <div key={a._id} ref={(node) => { if (node) alertRowRefs.current[a._id] = node; else delete alertRowRefs.current[a._id]; }}
                className="sc-alert-line-row" style={{ display: 'none', right: axisW + 8 }}
                title="Drag to move alert"
                onPointerDown={(event) => beginAlertDrag(a, event)}
                onPointerMove={moveAlertDrag}
                onPointerUp={endAlertDrag}
                onPointerCancel={cancelAlertDrag}
                onClick={(event) => event.stopPropagation()}>
                <span className="sc-alert-line-tag">{a.direction === 'above' ? '▲' : '▼'} {formatCopyPrice(a.targetPrice, isForex ? fxPrecision : precisionForPrice(a.targetPrice))}</span>
                <button type="button" className="sc-alert-line-x" aria-label="Delete price alert" title="Delete price alert"
                  onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); deletePriceAlert(a); }}>✕</button>
              </div>
            ))}
            {position && chartSettings.tradingPositions && (levels.sl <= 0 || levels.tp <= 0) && (
              <div ref={bracketBtnRef} className="sc-bracket-btns" style={{ display: 'none', '--sc-axis-w': `${axisW}px` }}>
                {levels.tp <= 0 && (
                  <button type="button" className="sc-bracket-btn tp" title="Press and drag to place take profit"
                    onPointerDown={(e) => startBracketDrag('tp', e)}>+ TP</button>
                )}
                {levels.sl <= 0 && (
                  <button type="button" className="sc-bracket-btn sl" title="Press and drag to place stop loss"
                    onPointerDown={(e) => startBracketDrag('sl', e)}>+ SL</button>
                )}
                {savingProtection && <span className="sc-bracket-saving">Saving…</span>}
              </div>
            )}
            {alertsPanelOpen && (
              <div className="sc-alerts-panel" role="dialog" aria-label="Price alerts" ref={overlayRef} onPointerDown={(e) => e.stopPropagation()}>
                <div className="sc-alerts-head">
                  <span>Price alerts · {displaySymbol}</span>
                  <button type="button" aria-label="Close price alerts" onClick={() => setAlertsPanelOpen(false)}>✕</button>
                </div>
                {priceAlerts.length === 0 && <div className="sc-alerts-empty">No active alerts. Right-click the chart at a price to add one.</div>}
                {priceAlerts.map((a) => (
                  <div key={a._id} className="sc-alerts-row">
                    <span className={a.direction === 'above' ? 'up' : 'down'}>{a.direction === 'above' ? '▲' : '▼'}</span>
                    <b>{formatCopyPrice(a.targetPrice, isForex ? fxPrecision : precisionForPrice(a.targetPrice))}</b>
                    <span className="sc-alerts-dir">{a.direction}</span>
                    <button type="button" aria-label="Delete alert" title="Delete alert"
                      onClick={() => deletePriceAlert(a)}>✕</button>
                  </div>
                ))}
              </div>
            )}

            {chartSettings.watermark && (
              <div className="sc-watermark" aria-hidden="true">{displaySymbol} · {timeframe}</div>
            )}
            {toast && <div className="sc-toast" role="status">{toast}</div>}
            {loading && <div className="sc-loading"><i className="fa-solid fa-circle-notch fa-spin" aria-hidden="true" /> Loading {displaySymbol} {timeframe}…</div>}
            {chartError && !loading && <div className="sc-error term-chart-error"><i className="fa-solid fa-triangle-exclamation" aria-hidden="true" /> {chartError}</div>}
          </div>

          {/* Altrady bottom bar: range presets, go-to-date, price scale settings, UTC clock */}

            {/* Per-drawing settings dialog: Style | Text | Coordinates |
                Visibility (+ Inputs for position / VWAP / VP), fields hidden
                when the type does not honour them. */}
            {settingsDrawing && (() => {
              const d = settingsDrawing;
              const caps = toolCapabilities(d.type);
              const isPosition = d.type === 'longPosition' || d.type === 'shortPosition';
              const isVwap = d.type === 'anchoredVwap';
              const isVp = d.type === 'fixedRangeVolumeProfile';
              const hasInputs = isPosition || isVwap || isVp;
              const hasText = isTextType(d.type) || !!TOOL_SPECS[d.type]?.editable;
              const tabs = isPosition
                ? [['inputs', 'Inputs'], ['style', 'Style'], ['coords', 'Coordinates'], ['visibility', 'Visibility']]
                : [
                  ['style', 'Style'],
                  ...(hasInputs ? [['inputs', 'Inputs']] : []),
                  ...(hasText ? [['text', 'Text']] : []),
                  ['coords', 'Coordinates'],
                  ['visibility', 'Visibility'],
                ];
              const tab = tabs.some(([k]) => k === settingsTab) ? settingsTab : 'style';
              const upd = (patch) => updateDrawing(d.id, patch);
              const check = (label, value, onChange) => (
                <label className="sc-dialog-row sc-dialog-check" key={label}><span>{label}</span>
                  <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} />
                </label>
              );
              const numRow = (label, value, onCommit, attrs = {}) => (
                <label className="sc-dialog-row" key={label}><span>{label}</span>
                  <input type="number" step="any" key={`${d.id}-${label}-${value ?? ''}`}
                    defaultValue={value ?? ''} aria-label={label} {...attrs}
                    onBlur={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) onCommit(v); }} />
                </label>
              );
              const colourRow = (label, value, onChange, opacity = null, onOpacity = null) => {
                const key = `set-${label}`;
                return (
                  <div className="sc-dialog-colour" key={label}>
                    <div className="sc-dialog-row"><span>{label}</span>
                      <button type="button" className="sc-colour-btn" aria-label={`${label} picker`} aria-expanded={stylePop === key}
                        onClick={() => setStylePop((v) => (v === key ? null : key))}>
                        <i style={{ background: value }} />{value}
                      </button>
                    </div>
                    {stylePop === key && (
                      <ColorPicker value={value} onChange={onChange} opacity={opacity} onOpacity={onOpacity}
                        recent={recentColors} onRecent={pushRecentColor} label={label} />
                    )}
                  </div>
                );
              };
              const fibLevels = normalizeFibLevels(d.fibLevels) || normalizeFibLevels(d.levels) || defaultLevelsFor(d.type);
              const setFibLevel = (i, patch) => upd({ fibLevels: fibLevels.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
              const sizing = isPosition ? positionSizing({
                entry: d.points[0]?.price, stop: d.points[2]?.price, qty: d.qty,
                accountSize: d.accountSize, riskPct: d.riskPct, riskAmount: d.riskAmount, leverage: d.leverage || 1,
              }) : null;
              const rr = isPosition && Math.abs(d.points[0].price - d.points[2].price) > 0
                ? Math.abs(d.points[1].price - d.points[0].price) / Math.abs(d.points[0].price - d.points[2].price) : 0;
              const setPointPrice = (i, price) => upd({ points: d.points.map((q, j) => (j === i ? { ...q, price } : q)) });
              return (
                <div className="sc-dialog-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) cancelDrawingSettings(); }}>
                  <div className="sc-dialog sc-dialog-wide" role="dialog" aria-label={`${TOOL_SPECS[d.type]?.label || d.type} settings`}>
                    <div className="sc-dialog-head">
                      <span>{TOOL_SPECS[d.type]?.label || d.type}</span>
                      <button type="button" aria-label="Close settings" onClick={cancelDrawingSettings}>✕</button>
                    </div>
                    <div className="sc-dialog-tabs" role="tablist" aria-label="Drawing settings tabs">
                      {tabs.map(([k, label]) => (
                        <button key={k} type="button" role="tab" aria-selected={tab === k}
                          className={tab === k ? 'active' : ''} onClick={() => setSettingsTab(k)}>{label}</button>
                      ))}
                    </div>
                    <div className="sc-dialog-body">
                      {tab === 'style' && (
                        <>
                          {d.type !== 'fib' && caps.line && colourRow('Line colour', d.color || DRAWING_DEFAULT_COLOR,
                            (c) => { upd({ color: c }); setDrawColor(c); }, d.opacity ?? 1, (v) => upd({ opacity: v }))}
                          {d.type !== 'fib' && caps.fill && colourRow('Fill colour', d.fillColor || d.color || DRAWING_DEFAULT_COLOR,
                            (c) => upd({ fillColor: c }), d.fillOpacity ?? 1, (v) => upd({ fillOpacity: v }))}
                          {d.type !== 'fib' && caps.width && (
                            <label className="sc-dialog-row"><span>Line width</span>
                              <select value={d.width || 1} aria-label="Line width" onChange={(e) => upd({ width: Number(e.target.value) })}>
                                {LINE_WIDTHS.map((n) => <option key={n} value={n}>{n}px</option>)}
                              </select>
                            </label>
                          )}
                          {d.type !== 'fib' && caps.style && (
                            <label className="sc-dialog-row"><span>Line style</span>
                              <select value={d.lineStyle || 'solid'} aria-label="Line style" onChange={(e) => upd({ lineStyle: e.target.value })}>
                                <option value="solid">Solid</option><option value="dashed">Dashed</option><option value="dotted">Dotted</option>
                              </select>
                            </label>
                          )}
                          {['trend', 'parallelChannel', 'flatBottom', 'disjointAngle'].includes(d.type) && (
                            <>
                              {check('Extend left', d.extendLeft, (v) => upd({ extendLeft: v }))}
                              {check('Extend right', d.extendRight, (v) => upd({ extendRight: v }))}
                            </>
                          )}
                          {d.type === 'ray' && check('Extend left', d.extendLeft, (v) => upd({ extendLeft: v }))}
                          {d.type === 'trend' && (
                            <>
                              {check('Middle point', d.middlePoint, (v) => upd({ middlePoint: v }))}
                              {check('Middle line', d.middleLine, (v) => upd({ middleLine: v }))}
                              {check('Price labels', d.priceLabels, (v) => upd({ priceLabels: v }))}
                              <label className="sc-dialog-row"><span>Price label alignment</span>
                                <select value={d.priceLabelAlign || 'right'} aria-label="Price label alignment"
                                  onChange={(e) => upd({ priceLabelAlign: e.target.value })}>
                                  <option value="left">Left</option><option value="right">Right</option>
                                </select>
                              </label>
                              {check('Show stats', d.showStats, (v) => upd({ showStats: v }))}
                            </>
                          )}
                          {d.type === 'fib' && (
                            <>
                              <div className="sc-dialog-row">
                                <label className="sc-dialog-inline-check">
                                  <input type="checkbox" checked={d.showTrendLine !== false} aria-label="Trend line"
                                    onChange={(e) => upd({ showTrendLine: e.target.checked })} />
                                  <span>Trend line</span>
                                </label>
                                <span className="sc-dialog-coords">
                                  <input type="color" value={d.trendLineColor || '#787b86'} aria-label="Trend line colour"
                                    onChange={(e) => upd({ trendLineColor: e.target.value })} />
                                  <select value={d.trendLineWidth || 2} aria-label="Trend line width"
                                    onChange={(e) => upd({ trendLineWidth: Number(e.target.value) })}>
                                    {LINE_WIDTHS.map((n) => <option key={n} value={n}>{n}px</option>)}
                                  </select>
                                  <select value={d.trendLineStyle || 'dashed'} aria-label="Trend line style"
                                    onChange={(e) => upd({ trendLineStyle: e.target.value })}>
                                    <option value="solid">Solid</option><option value="dashed">Dashed</option><option value="dotted">Dotted</option>
                                  </select>
                                </span>
                              </div>
                              <div className="sc-dialog-row"><span>Levels line</span>
                                <span className="sc-dialog-coords">
                                  <select value={d.levelsLineWidth || 1} aria-label="Levels line width"
                                    onChange={(e) => { const w = Number(e.target.value); upd({ levelsLineWidth: w, fibLevels: fibLevels.map((l) => ({ ...l, width: w })) }); }}>
                                    {LINE_WIDTHS.map((n) => <option key={n} value={n}>{n}px</option>)}
                                  </select>
                                  <select value={d.levelsLineStyle || 'solid'} aria-label="Levels line style"
                                    onChange={(e) => upd({ levelsLineStyle: e.target.value, fibLevels: fibLevels.map((l) => ({ ...l, style: e.target.value })) })}>
                                    <option value="solid">Solid</option><option value="dashed">Dashed</option><option value="dotted">Dotted</option>
                                  </select>
                                </span>
                              </div>
                              {check('Extend left', d.fibExtendLeft || d.fibExtend, (v) => upd({ fibExtendLeft: v, fibExtend: false }))}
                              {check('Extend right', d.fibExtendRight || d.fibExtend, (v) => upd({ fibExtendRight: v, fibExtend: false }))}
                              {fibLevels.map((lv, i) => (
                                <div className="sc-fib-row" key={i}>
                                  <input type="checkbox" checked={lv.visible !== false} aria-label={`Level ${lv.ratio} visible`}
                                    onChange={(e) => setFibLevel(i, { visible: e.target.checked })} />
                                  <input type="number" step="any" defaultValue={lv.ratio} key={`${d.id}-fib-${i}-${lv.ratio}`}
                                    aria-label="Level ratio"
                                    onBlur={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) setFibLevel(i, { ratio: v }); }} />
                                  <input type="color" value={lv.color} aria-label={`Level ${lv.ratio} colour`}
                                    onChange={(e) => setFibLevel(i, { color: e.target.value })} />
                                  <select value={lv.labelMode || 'text'} aria-label="Level label mode"
                                    onChange={(e) => setFibLevel(i, { labelMode: e.target.value })}>
                                    <option value="text">Text</option>
                                    <option value="price">Price</option>
                                    <option value="ratio">Ratio</option>
                                    <option value="none">None</option>
                                  </select>
                                </div>
                              ))}
                              {check('Reverse', d.fibReverse, (v) => upd({ fibReverse: v }))}
                              {check('Prices', d.showPrices !== false, (v) => upd({ showPrices: v }))}
                              {check('Levels', d.showLevels !== false, (v) => upd({ showLevels: v }))}
                              <label className="sc-dialog-row"><span>Labels position</span>
                                <select value={d.labelsPosition || 'left'} aria-label="Labels position"
                                  onChange={(e) => upd({ labelsPosition: e.target.value })}>
                                  <option value="left">Left</option><option value="center">Center</option><option value="right">Right</option>
                                </select>
                              </label>
                              {check('Background', d.showBandBg !== false, (v) => upd({ showBandBg: v }))}
                            </>
                          )}
                          {(d.type === 'fibonacciExtension' || d.type === 'fibonacciLine' || d.type === 'gannSquareFixed') && (
                            <>
                              <div className="sc-dialog-sec">Levels</div>
                              {fibLevels.map((lv, i) => (
                                <div className="sc-fib-row" key={i}>
                                  <input type="checkbox" checked={lv.visible !== false} aria-label={`Level ${lv.ratio} visible`}
                                    onChange={(e) => setFibLevel(i, { visible: e.target.checked })} />
                                  <input type="number" step="any" defaultValue={lv.ratio} key={`${d.id}-fib-${i}-${lv.ratio}`}
                                    aria-label="Level ratio"
                                    onBlur={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) setFibLevel(i, { ratio: v }); }} />
                                  <input type="color" value={lv.color} aria-label={`Level ${lv.ratio} colour`}
                                    onChange={(e) => setFibLevel(i, { color: e.target.value })} />
                                  <select value={lv.labelMode || 'text'} aria-label="Level label mode"
                                    onChange={(e) => setFibLevel(i, { labelMode: e.target.value })}>
                                    <option value="text">Text</option><option value="price">Price</option>
                                    <option value="ratio">Ratio</option><option value="none">None</option>
                                  </select>
                                </div>
                              ))}
                              {check('Show labels', d.showLabels !== false, (v) => upd({ showLabels: v }))}
                              {d.type === 'gannSquareFixed' && check('Reverse', d.fibReverse, (v) => upd({ fibReverse: v }))}
                              {d.type === 'gannSquareFixed' && check('Background', d.showBandBg !== false, (v) => upd({ showBandBg: v }))}
                            </>
                          )}
                          {isFibType(d.type) && d.type !== 'fib' && d.type !== 'fibonacciExtension' && d.type !== 'fibonacciLine' && check('Show labels', d.showLabels !== false, (v) => upd({ showLabels: v }))}
                          {!isFibType(d.type) && d.type !== 'gannSquareFixed' && !isChannelType(d.type) && caps.text && check('Show labels', d.showLabels !== false, (v) => upd({ showLabels: v }))}
                          {caps.font && !caps.line && (
                            <label className="sc-dialog-row"><span>Size</span>
                              <select value={d.fontSize || 14} aria-label="Emoji size" onChange={(e) => upd({ fontSize: Number(e.target.value) })}>
                                {TEXT_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
                              </select>
                            </label>
                          )}
                        </>
                      )}
                      {tab === 'inputs' && isPosition && (
                        <>
                          {numRow('Account size', d.accountSize, (v) => upd({ accountSize: v }), { min: 0, placeholder: 'e.g. 10000' })}
                          {numRow('Risk %', d.riskPct, (v) => upd({ riskPct: v }), { min: 0, placeholder: 'e.g. 1' })}
                          {numRow('Risk amount', d.riskAmount, (v) => upd({ riskAmount: v }), { min: 0 })}
                          {numRow('Quantity', d.qty ?? 1, (v) => upd({ qty: v }), { min: 0 })}
                          {numRow('Leverage', d.leverage ?? 1, (v) => upd({ leverage: Math.max(1, v) }), { min: 1 })}
                          {numRow('Entry price', d.points[0]?.price, (v) => setPointPrice(0, v))}
                          {numRow('Profit price', d.points[1]?.price, (v) => setPointPrice(1, v))}
                          {numRow('Stop price', d.points[2]?.price, (v) => setPointPrice(2, v))}
                          <div className="sc-dialog-row"><span>Risk / reward</span><b>1 : {rr.toFixed(2)}</b></div>
                          <div className="sc-dialog-row"><span>Sized quantity</span><b>{Number(sizing.qty.toFixed(6))}</b></div>
                          <div className="sc-dialog-row"><span>Risk amount (sized)</span><b>{fmtLevel(sizing.riskAmount)}</b></div>
                          <div className="sc-dialog-row"><span>Margin required</span><b>{fmtLevel(sizing.margin)}</b></div>
                        </>
                      )}
                      {tab === 'inputs' && isVwap && (
                        <>
                          <label className="sc-dialog-row"><span>Source</span>
                            <select value={d.vwapSource || 'hlc3'} aria-label="VWAP source" onChange={(e) => upd({ vwapSource: e.target.value })}>
                              {VWAP_SOURCES.map((src) => <option key={src} value={src}>{src}</option>)}
                            </select>
                          </label>
                          {(d.vwapBands?.length ? d.vwapBands : [1, 2, 3].map((mult) => ({ mult, visible: true }))).map((band, i) => (
                            <div className="sc-dialog-row" key={i}>
                              <span>Band {i + 1} (SD)</span>
                              <span className="sc-dialog-coords">
                                <input type="checkbox" checked={band.visible !== false} aria-label={`Band ${i + 1} visible`}
                                  onChange={(e) => {
                                    const bands = (d.vwapBands?.length ? d.vwapBands : [1, 2, 3].map((mult) => ({ mult, visible: true })))
                                      .map((b, j) => (j === i ? { ...b, visible: e.target.checked } : b));
                                    upd({ vwapBands: bands });
                                  }} />
                                <input type="number" step="any" min="0.1" defaultValue={band.mult} key={`${d.id}-band-${i}-${band.mult}`}
                                  aria-label={`Band ${i + 1} SD multiplier`}
                                  onBlur={(e) => {
                                    const v = Number(e.target.value);
                                    if (!(v > 0)) return;
                                    const bands = (d.vwapBands?.length ? d.vwapBands : [1, 2, 3].map((mult) => ({ mult, visible: true })))
                                      .map((b, j) => (j === i ? { ...b, mult: v } : b));
                                    upd({ vwapBands: bands });
                                  }} />
                              </span>
                            </div>
                          ))}
                          {numRow('Offset (bars)', d.vwapOffset ?? 0, (v) => upd({ vwapOffset: Math.round(v) }))}
                        </>
                      )}
                      {tab === 'inputs' && isVp && (
                        <>
                          {numRow('Rows', d.vpRows ?? 24, (v) => upd({ vpRows: Math.max(1, Math.min(200, Math.round(v))) }), { min: 1, max: 200 })}
                          <label className="sc-dialog-row"><span>Layout / placement</span>
                            <select value={d.vpLayout || 'right'} aria-label="Volume profile placement" onChange={(e) => upd({ vpLayout: e.target.value })}>
                              <option value="left">Left</option><option value="right">Right</option>
                            </select>
                          </label>
                          {numRow('Value area %', d.vpValueArea ?? 70, (v) => upd({ vpValueArea: Math.max(1, Math.min(100, v)) }), { min: 1, max: 100 })}
                          {check('Show POC', d.showPoc !== false, (v) => upd({ showPoc: v }))}
                          {check('Extend POC', d.vpExtendPoc, (v) => upd({ vpExtendPoc: v }))}
                          {check('Show value area', d.showVa !== false, (v) => upd({ showVa: v }))}
                          {check('Extend value area', d.vpExtendVa, (v) => upd({ vpExtendVa: v }))}
                        </>
                      )}
                      {tab === 'text' && (
                        <>
                          <label className="sc-dialog-row sc-dialog-textarea"><span>Text</span>
                            <textarea key={`${d.id}-text`} defaultValue={d.text || ''} aria-label="Drawing text" rows={3}
                              onBlur={(e) => upd({ text: e.target.value })} />
                          </label>
                          {caps.text && colourRow('Text colour', d.textColor || TEXT_DEFAULT_COLOR,
                            (c) => upd({ textColor: c }), d.textOpacity ?? 1, (v) => upd({ textOpacity: v }))}
                          {caps.font && (
                            <label className="sc-dialog-row"><span>Font size</span>
                              <select value={d.fontSize || 14} aria-label="Font size" onChange={(e) => upd({ fontSize: Number(e.target.value) })}>
                                {TEXT_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
                              </select>
                            </label>
                          )}
                          {caps.bold && check('Bold', d.bold, (v) => upd({ bold: v }))}
                          {caps.bold && check('Italic', d.italic, (v) => upd({ italic: v }))}
                          {isTextType(d.type) && (
                            <>
                              <label className="sc-dialog-row"><span>Alignment</span>
                                <select value={d.textAlign || 'left'} aria-label="Text alignment" onChange={(e) => upd({ textAlign: e.target.value })}>
                                  <option value="left">Left</option><option value="center">Center</option><option value="right">Right</option>
                                </select>
                              </label>
                              {check('Word wrap', d.wordWrap, (v) => upd({ wordWrap: v }))}
                              {check('Background', d.showTextBg, (v) => upd({ showTextBg: v }))}
                              {d.showTextBg && colourRow('Background colour', d.textBgColor || '#1e222d', (c) => upd({ textBgColor: c }))}
                              {check('Border', d.showTextBorder, (v) => upd({ showTextBorder: v }))}
                              {d.showTextBorder && colourRow('Border colour', d.textBorderColor || TEXT_DEFAULT_COLOR, (c) => upd({ textBorderColor: c }))}
                            </>
                          )}
                        </>
                      )}
                      {tab === 'coords' && d.points.length > COORD_ROW_CAP && (
                        <div className="sc-dialog-sec">Showing first {COORD_ROW_CAP} of {d.points.length} points — drag the rest on the chart</div>
                      )}
                      {tab === 'coords' && d.points.slice(0, COORD_ROW_CAP).map((pt, i) => (
                        <div className="sc-dialog-row" key={i}>
                          <span>Point {i + 1}</span>
                          <span className="sc-dialog-coords">
                            <input
                              type="text" key={`${d.id}-t-${i}-${pt.time}`}
                              defaultValue={new Date(pt.time * 1000).toISOString().slice(0, 16)}
                              aria-label={`Point ${i + 1} time (UTC)`} title="Time (UTC, YYYY-MM-DDTHH:MM)"
                              onBlur={(e) => {
                                const t = Date.parse(`${e.target.value}:00Z`);
                                if (Number.isFinite(t)) upd({ points: d.points.map((q, j) => (j === i ? { ...q, time: Math.floor(t / 1000) } : q)) });
                              }}
                            />
                            <input
                              type="number" step="any" key={`${d.id}-p-${i}-${pt.price}`}
                              defaultValue={pt.price} aria-label={`Point ${i + 1} price`} title="Price"
                              onBlur={(e) => { const price = Number(e.target.value); if (Number.isFinite(price)) setPointPrice(i, price); }}
                            />
                          </span>
                        </div>
                      ))}
                      {tab === 'visibility' && (
                        <>
                          {check('Visible', !d.hidden, (v) => upd({ hidden: !v }))}
                          {check('Locked', d.locked, (v) => upd({ locked: v }))}
                          {caps.alert && check('Alert on drawing', d.alert, (v) => (v ? addAlertFor(d.id) : upd({ alert: false })))}
                          {(caps.text || isFibType(d.type)) && check('Show labels', d.showLabels !== false, (v) => upd({ showLabels: v }))}
                          <div className="sc-dialog-sec">Show on timeframes</div>
                          {[['minutes', 'Minutes'], ['hours', 'Hours'], ['days', 'Days'], ['weeks', 'Weeks and above']].map(([k, label]) => (
                            <span key={k}>{check(label, d.visRanges?.[k] !== false,
                              (v) => upd({ visRanges: { ...(d.visRanges || {}), [k]: v } }))}</span>
                          ))}
                        </>
                      )}
                    </div>
                    <div className="sc-dialog-foot sc-dialog-foot-main">
                      <span className="sc-sel-wrap">
                        <button type="button" aria-haspopup="menu" aria-expanded={stylePop === 'dlg-template'}
                          onClick={() => setStylePop((v) => (v === 'dlg-template' ? null : 'dlg-template'))}>
                          Template <span aria-hidden="true">▾</span>
                        </button>
                        {stylePop === 'dlg-template' && (
                          <div className="sc-sel-pop sc-sel-pop-list sc-dialog-template-pop" role="menu" aria-label="Drawing templates" ref={overlayRef}>
                            <button type="button" className="sc-sel-pop-item"
                              onClick={() => { saveTemplateFor(d); setStylePop(null); }}>Save as template</button>
                            {templates.map((tpl, i) => (
                              <span key={i} className="sc-tpl-row">
                                <button type="button" className="sc-sel-pop-item"
                                  onClick={() => { applyTemplateTo(d.id, tpl); setStylePop(null); }}>
                                  <span className="sc-tpl-dot" style={{ background: tpl.color || DRAWING_DEFAULT_COLOR }} />{tpl.name}
                                </button>
                                <button type="button" className="sc-tpl-del" aria-label={`Delete template ${tpl.name}`} title="Delete template"
                                  onClick={() => deleteTemplate(i)}>✕</button>
                              </span>
                            ))}
                            {templates.length === 0 && <div className="sc-sel-pop-empty">No templates yet</div>}
                          </div>
                        )}
                      </span>
                      <span className="sc-dialog-foot-spacer" />
                      <button type="button" onClick={cancelDrawingSettings}>Cancel</button>
                      <button type="button" className="sc-dialog-save" onClick={() => { setStylePop(null); setSettingsId(null); }}>Save</button>
                    </div>
                  </div>
                </div>
              );
            })()}

          <div className="sc-bottombar ds-root">
            <div className="sc-ranges sc-bottom-bar-presets" role="group" aria-label="Chart range">
              {CHART_RANGES.map((r) => (
                <button
                  key={r.key}
                  type="button"
                  data-range={r.key}
                  className={activeRange === r.key ? 'active' : ''}
                  disabled={rangeLoadingRef.current && activeRange === r.key}
                  onClick={() => applyRange(r.key)}
                  title={r.key === 'ALL' ? 'Show all loaded history (loads older candles up to 20,000)' : `Show the last ${r.label}`}
                >
                  <span>{r.label}</span>
                </button>
              ))}
            </div>

            <div className="sc-bb-wrap sc-goto-wrap" ref={gotoRef}>
              <button
                type="button"
                className="sc-bb-btn"
                aria-label="Go to date"
                title="Go to date"
                aria-haspopup="dialog"
                aria-expanded={gotoOpen}
                onClick={() => { setGotoOpen((o) => !o); setGotoError(''); setScaleSettingsOpen(false); }}
              >
                <AdcIcon name="goToDate" />
              </button>
              {gotoOpen && (
                <div className="sc-bb-pop sc-goto-pop" role="dialog" aria-label="Go to date" ref={overlayRef}>
                  <label htmlFor="sc-goto-date">Go to date (UTC)</label>
                  <input
                    id="sc-goto-date"
                    type="date"
                    value={gotoDate}
                    min={historyStats.oldest ? fmtDateInput(historyStats.oldest) : undefined}
                    max={fmtDateInput(Math.floor(Date.now() / 1000))}
                    onChange={(e) => { setGotoDate(e.target.value); setGotoError(''); }}
                  />
                  {gotoError && <small className="sc-bb-pop-err">{gotoError}</small>}
                  <button type="button" className="sc-bb-pop-go" onClick={jumpToDate}>Go to date</button>
                </div>
              )}
            </div>

            <div className="sc-bottom-right">
              <div className="sc-bb-wrap" ref={scaleRef}>
                <button
                  type="button"
                  className="sc-bb-btn"
                  aria-label="Price scale settings"
                  title="Price scale settings"
                  aria-haspopup="dialog"
                  aria-expanded={scaleSettingsOpen}
                  onClick={() => { setScaleSettingsOpen((o) => !o); setGotoOpen(false); }}
                >
                  <AdcIcon name="priceScaleSettings" />
                </button>
                {scaleSettingsOpen && (
                  <div className="sc-bb-pop sc-scale-pop" role="dialog" aria-label="Price scale settings" ref={overlayRef}>
                    <label>
                      <input type="checkbox" checked={autoScaleOn} onChange={(e) => setAutoScaleOn(e.target.checked)} />
                      <span>Auto scale (fit data)</span>
                    </label>
                    <label>
                      <input type="checkbox" checked={logScale} onChange={(e) => { setLogScale(e.target.checked); if (e.target.checked) setAutoScaleOn(true); }} />
                      <span>Logarithmic scale</span>
                    </label>
                  </div>
                )}
              </div>
              <button
                type="button"
                className="sc-tz-launcher"
                aria-label={`Timezone: ${timezoneLabel(tzMode)}`}
                title={`Timezone: ${timezoneLabel(tzMode)} — click to change`}
                onClick={() => openChartSettings('localization')}
              >
                <ChartClock tzMode={tzMode} timeFormat={chartSettings.timeFormat} timeframeMinutes={timeframeMinutes} />
              </button>
            </div>
          </div>
        </div>
      </div>
      {/* Chart settings modal (Altrady/TV): left nav Chart / Trading /
          Scanr tools, search, footer Template / Restore Defaults /
          Cancel / Apply. Edits live in settingsDraft only. */}
      {chartSettingsOpen && settingsDraft && (() => {
        const draft = settingsDraft;
        const cs = draft.settings;
        const set = (k, v) => setSettingsDraft((d) => (d ? { ...d, settings: { ...d.settings, [k]: v } } : d));
        const setExtra = (k, v) => setSettingsDraft((d) => (d ? { ...d, [k]: v } : d));
        const matchingPages = searchSettingsPages(settingsQuery);
        const page = settingsQuery.trim() && !matchingPages.includes(settingsPage)
          ? (matchingPages[0] || settingsPage) : settingsPage;
        const pageLabel = SETTINGS_NAV.flatMap((s) => s.pages).find((pg) => pg.id === page)?.label || '';
        const visible = (label) => !settingsQuery.trim()
          || pageLabel.toLowerCase().includes(settingsQuery.trim().toLowerCase())
          || settingsFieldMatches(label, settingsQuery);
        const check = (label, value, onChange) => (visible(label) ? (
          <label className="sc-dialog-row sc-dialog-check" key={label}><span>{label}</span>
            <input type="checkbox" checked={!!value} aria-label={label} onChange={(e) => onChange(e.target.checked)} />
          </label>
        ) : null);
        const note = (text) => (!settingsQuery.trim() ? <div className="sc-dialog-note">{text}</div> : null);
        const selectRow = (label, value, onChange, options) => (visible(label) ? (
          <label className="sc-dialog-row" key={label}><span>{label}</span>
            <select value={value} aria-label={label} onChange={(e) => onChange(e.target.value)}>
              {options.map(([v, l, dis]) => <option key={String(v)} value={v} disabled={!!dis}>{l}</option>)}
            </select>
          </label>
        ) : null);
        const numRow = (label, value, onChange, min, max) => (visible(label) ? (
          <label className="sc-dialog-row" key={label}><span>{label}</span>
            <input type="number" min={min} max={max} value={value} aria-label={label}
              onChange={(e) => onChange(clampNum(Number(e.target.value) || 0, min, max))} />
          </label>
        ) : null);
        const swatchBtn = (label, k) => (
          <button
            key={k} type="button" className="sc-swatch-btn"
            style={{ background: cs[k] }} title={`${label}: ${cs[k]}`}
            aria-label={`${label} colour picker`} aria-expanded={stylePop === `cs-${k}`}
            onClick={() => setStylePop((v) => (v === `cs-${k}` ? null : `cs-${k}`))}
          />
        );
        const colourPickerFor = (label, k) => (stylePop === `cs-${k}` ? (
          <ColorPicker value={cs[k]} onChange={(c) => set(k, c)}
            recent={recentColors} onRecent={pushRecentColor} label={label} />
        ) : null);
        const colourPair = (label, upKey, downKey) => (visible(label) ? (
          <div className="sc-dialog-colour" key={label}>
            <div className="sc-dialog-row"><span>{label}</span>
              <span className="sc-swatch-pair">
                {swatchBtn(`${label} up`, upKey)}
                {swatchBtn(`${label} down`, downKey)}
                <button
                  type="button" className="sc-swatch-reset" title={`Reset ${label.toLowerCase()} colours`}
                  aria-label={`Reset ${label} colours`}
                  onClick={() => { set(upKey, CHART_SETTINGS_DEFAULTS[upKey]); set(downKey, CHART_SETTINGS_DEFAULTS[downKey]); }}
                >↺</button>
              </span>
            </div>
            {colourPickerFor(`${label} up`, upKey)}
            {colourPickerFor(`${label} down`, downKey)}
          </div>
        ) : null);
        const colourRow = (label, k) => (visible(label) ? (
          <div className="sc-dialog-colour" key={label}>
            <div className="sc-dialog-row"><span>{label}</span>
              <span className="sc-swatch-pair">
                {swatchBtn(label, k)}
                <span className="sc-swatch-hex">{cs[k]}</span>
                <button
                  type="button" className="sc-swatch-reset" title={`Reset ${label.toLowerCase()}`}
                  aria-label={`Reset ${label}`}
                  onClick={() => set(k, CHART_SETTINGS_DEFAULTS[k])}
                >↺</button>
              </span>
            </div>
            {colourPickerFor(label, k)}
          </div>
        ) : null);
        if (typeof document === 'undefined') return null;
        // Portalled to <body> inside a .sc-chart wrapper (for the chart theme
        // variables). On phones it becomes a true full-screen popup like the
        // indicator sheet, covering the navbar and trade bar.
        return createPortal(
          <div className="sc-chart sc-settings-portal">
            <div className="sc-dialog-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) closeChartSettings(); }}>
              <div
                className="sc-dialog sc-settings-modal" role="dialog" aria-modal="true" aria-label="Settings"
              >
              <span className="sc-ind-grip" aria-hidden="true" />
              <div className="sc-dialog-head">
                <span>Settings</span>
                <button type="button" aria-label="Close settings" onClick={closeChartSettings}>✕</button>
              </div>
              <div className="sc-ind-search-wrap sc-settings-search">
                <ChartIcon name="search" size={16} />
                <input
                  className="sc-ind-search" type="search" placeholder="Search settings"
                  aria-label="Search settings" value={settingsQuery}
                  onChange={(e) => setSettingsQuery(e.target.value)}
                />
              </div>
              <div className="sc-settings-body">
                <nav className="sc-settings-nav" aria-label="Settings sections">
                  {SETTINGS_NAV.map((sec) => {
                    const pages = sec.pages.filter((pg) => matchingPages.includes(pg.id));
                    if (!pages.length) return null;
                    return (
                      <Fragment key={sec.section}>
                        <div className="sc-settings-nav-sec">{sec.section}</div>
                        {pages.map((pg) => (
                          <button
                            key={pg.id} type="button" data-settings-page={pg.id}
                            className={page === pg.id ? 'active' : ''}
                            aria-current={page === pg.id || undefined}
                            onClick={() => setSettingsPage(pg.id)}
                          >{pg.label}</button>
                        ))}
                      </Fragment>
                    );
                  })}
                  {matchingPages.length === 0 && <div className="sc-ind-none">No settings match “{settingsQuery}”</div>}
                </nav>
                <div className="sc-dialog-body sc-settings-page">
                  {page === 'symbol' && (
                    <>
                      {selectRow('Candle Type', draft.chartType, (v) => setExtra('chartType', v),
                        ALT_CHART_TYPES.map((t) => [t.value, t.label, !!t.disabledReason]))}
                      {colourPair('Body', 'upColor', 'downColor')}
                      {colourPair('Borders', 'borderUpColor', 'borderDownColor')}
                      {colourPair('Wick', 'wickUpColor', 'wickDownColor')}
                      {check('Wick same as body', cs.wickSameAsBody, (v) => set('wickSameAsBody', v))}
                      {selectRow('Price source', cs.priceSource, (v) => set('priceSource', v),
                        [['close', 'Close'], ['open', 'Open'], ['high', 'High'], ['low', 'Low'],
                          ['hl2', 'HL2'], ['hlc3', 'HLC3'], ['ohlc4', 'OHLC4']])}
                      {note('Price source applies to line / area / column chart types; candle types always plot OHLC.')}
                      {selectRow('Precision', String(cs.precision), (v) => set('precision', v === 'auto' ? 'auto' : Number(v)),
                        PRECISION_OPTIONS.map((n) => [String(n), n === 'auto' ? 'Auto' : String(n)]))}
                      {check('Adjust for dividends', cs.adjustDividends, (v) => set('adjustDividends', v))}
                      {check('Adjust for splits', cs.adjustSplits, (v) => set('adjustSplits', v))}
                      {note('Dividend/split adjustment is stored with chart preferences; this candle feed does not provide adjusted series yet.')}
                      {check('Price line', cs.priceLine, (v) => set('priceLine', v))}
                      {colourRow('Price line colour', 'priceLineColor')}
                      {selectRow('Price line style', cs.priceLineStyle, (v) => set('priceLineStyle', v),
                        [['solid', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted']])}
                      {check('Price label', cs.priceLabel, (v) => set('priceLabel', v))}
                      {check('Volume', draft.volume, (v) => setExtra('volume', v))}
                      {colourRow('Volume up colour', 'volumeUpColor')}
                      {colourRow('Volume down colour', 'volumeDownColor')}
                      {selectRow('Session', cs.session, (v) => set('session', v),
                        [['regular', 'Regular trading hours'], ['extended', 'Extended hours']])}
                      {note('Session is stored with chart preferences; the candle feed does not yet split regular/extended hours.')}
                    </>
                  )}
                  {page === 'status' && (
                    <>
                      {check('Symbol', cs.statusSymbol, (v) => set('statusSymbol', v))}
                      {check('Interval', cs.statusInterval, (v) => set('statusInterval', v))}
                      {check('Exchange', cs.statusExchange, (v) => set('statusExchange', v))}
                      {check('OHLC values', cs.statusOhlc, (v) => set('statusOhlc', v))}
                      {check('Bar change', cs.statusChange, (v) => set('statusChange', v))}
                      {check('Volume', cs.statusVolume, (v) => set('statusVolume', v))}
                      {check('Indicator values', cs.statusIndicators, (v) => set('statusIndicators', v))}
                      {check('Indicator titles', cs.statusIndicatorTitles, (v) => set('statusIndicatorTitles', v))}
                      {check('Indicator arguments', cs.statusIndicatorArgs, (v) => set('statusIndicatorArgs', v))}
                      {check('Background', cs.statusBackground, (v) => set('statusBackground', v))}
                      {numRow('Font size', cs.statusFontSize, (v) => set('statusFontSize', Math.round(v)), 8, 24)}
                      {colourRow('Text colour', 'statusTextColor')}
                    </>
                  )}
                  {page === 'scales' && (
                    <>
                      {selectRow('Price scale placement', cs.scalePlacement, (v) => set('scalePlacement', v),
                        [['right', 'Right'], ['left', 'Left']])}
                      {check('Auto scale', cs.scaleAuto, (v) => set('scaleAuto', v))}
                      {check('Logarithmic scale', cs.scaleLog, (v) => {
                        set('scaleLog', v);
                        if (v) { set('scaleAuto', true); set('scalePercent', false); }
                      })}
                      {check('Percent scale', cs.scalePercent, (v) => {
                        set('scalePercent', v);
                        if (v) set('scaleLog', false);
                      })}
                      {check('Invert scale', cs.scaleInvert, (v) => set('scaleInvert', v))}
                      {check('Scale borders', cs.scaleBorders, (v) => set('scaleBorders', v))}
                      {check('Scale labels', cs.scaleLabels, (v) => set('scaleLabels', v))}
                      {numRow('Right offset', cs.scaleRightOffset, (v) => set('scaleRightOffset', v), 0, 50)}
                      {numRow('Bar spacing', cs.scaleBarSpacing, (v) => set('scaleBarSpacing', v), 1, 40)}
                      {selectRow('Date format', cs.dateFormat, (v) => set('dateFormat', v),
                        [['yyyy-MM-dd', 'yyyy-MM-dd'], ['dd MMM yyyy', 'dd MMM yyyy'], ['MM/dd/yyyy', 'MM/dd/yyyy']])}
                      {selectRow('Time format', cs.timeFormat, (v) => set('timeFormat', v),
                        [['HH:mm', 'HH:mm (24h)'], ['HH:mm:ss', 'HH:mm:ss (24h)'], ['hh:mm A', 'hh:mm AM/PM (12h)'], ['hh:mm:ss A', 'hh:mm:ss AM/PM (12h)']])}
                    </>
                  )}
                  {page === 'canvas' && (
                    <>
                      {colourRow('Background', 'canvasBg')}
                      {check('Grid lines', cs.grid, (v) => set('grid', v))}
                      {check('Vertical grid lines', cs.gridVert, (v) => set('gridVert', v))}
                      {check('Horizontal grid lines', cs.gridHorz, (v) => set('gridHorz', v))}
                      {colourRow('Grid colour', 'gridColor')}
                      {selectRow('Grid style', cs.gridStyle, (v) => set('gridStyle', v),
                        [['solid', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted']])}
                      {colourRow('Crosshair colour', 'crosshairColor')}
                      {selectRow('Crosshair style', cs.crosshairStyle, (v) => set('crosshairStyle', v),
                        [['solid', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted']])}
                      {check('Crosshair labels', cs.crosshairLabels, (v) => set('crosshairLabels', v))}
                      {colourRow('Axis text colour', 'textColor')}
                      {numRow('Axis text size', cs.textSize, (v) => set('textSize', Math.round(v)), 8, 24)}
                      {check('Watermark', cs.watermark, (v) => set('watermark', v))}
                      {numRow('Top margin', cs.marginTop, (v) => set('marginTop', v), 0, 60)}
                      {numRow('Bottom margin', cs.marginBottom, (v) => set('marginBottom', v), 0, 80)}
                    </>
                  )}
                  {page === 'openOrders' && (
                    <>
                      {check('Show open orders', cs.tradingOpenOrders, (v) => set('tradingOpenOrders', v))}
                      {note('Open grid order levels on the chart. Position entry / SL / TP lines are under Positions.')}
                    </>
                  )}
                  {page === 'orderLabels' && (
                    <>
                      {check('Show order labels', cs.tradingOrderLabels, (v) => set('tradingOrderLabels', v))}
                      {note('Axis labels and titles on position and grid order lines.')}
                    </>
                  )}
                  {page === 'closedOrders' && (
                    <>
                      {check('Show closed orders', cs.tradingClosedOrders, (v) => set('tradingClosedOrders', v))}
                      {note('Buy/sell execution arrows for closed grid trades.')}
                    </>
                  )}
                  {page === 'positions' && (
                    <>
                      {check('Show positions', cs.tradingPositions, (v) => set('tradingPositions', v))}
                      {colourRow('Position line colour', 'tradingPositionColor')}
                      {note('Entry, stop-loss and take-profit lines plus the draggable SL/TP pills for the open position.')}
                    </>
                  )}
                  {page === 'alerts' && (
                    <>
                      {check('Show alerts', cs.tradingAlerts, (v) => set('tradingAlerts', v))}
                      {note('Stored with chart preferences. Alert markers are not drawn on this chart yet, so this toggle currently has no visible effect.')}
                    </>
                  )}
                  {page === 'preferences' && (
                    <>
                      {selectRow('Magnet', draft.magnetMode, (v) => setExtra('magnetMode', v),
                        [['off', 'Off'], ['weak', 'Weak'], ['strong', 'Strong']])}
                      {check('Stay in drawing mode', draft.stayInDrawing, (v) => setExtra('stayInDrawing', v))}
                    </>
                  )}
                  {page === 'localization' && (
                    <>
                      {visible('Timezone') && (
                        <div className="sc-dialog-row sc-tz-row" key="timezone">
                          <span>Timezone</span>
                          <span className="sc-tz-picker">
                            <input
                              type="search" value={tzQuery} placeholder="Search timezone…"
                              aria-label="Search timezone"
                              onChange={(e) => setTzQuery(e.target.value)}
                            />
                            <select
                              aria-label="Timezone" value={cs.timezone}
                              onChange={(e) => set('timezone', e.target.value)}
                            >
                              {timezoneOptions(tzQuery).slice(0, 400).map((o) => (
                                <option key={o.value} value={o.value}>{o.label}</option>
                              ))}
                              {!timezoneOptions(tzQuery).some((o) => o.value === cs.timezone) && (
                                <option value={cs.timezone}>{timezoneLabel(cs.timezone)}</option>
                              )}
                            </select>
                          </span>
                        </div>
                      )}
                      {selectRow('Date format', cs.dateFormat, (v) => set('dateFormat', v),
                        [['yyyy-MM-dd', 'yyyy-MM-dd'], ['dd MMM yyyy', 'dd MMM yyyy'], ['MM/dd/yyyy', 'MM/dd/yyyy']])}
                      {selectRow('Time format', cs.timeFormat, (v) => set('timeFormat', v),
                        [['HH:mm', 'HH:mm (24h)'], ['HH:mm:ss', 'HH:mm:ss (24h)'], ['hh:mm A', 'hh:mm AM/PM (12h)'], ['hh:mm:ss A', 'hh:mm:ss AM/PM (12h)']])}
                    </>
                  )}
                  {page === 'themes' && visible('Theme') && (
                    <>
                      {[
                        ['Dark', { canvasBg: '#131722', gridColor: '#1e222d', textColor: '#787b86', crosshairColor: '#758696' }],
                        ['Midnight', { canvasBg: '#0b0e14', gridColor: '#1a1e2a', textColor: '#787b86', crosshairColor: '#758696' }],
                        ['Slate', { canvasBg: '#1e222d', gridColor: '#2a2e39', textColor: '#b2b5be', crosshairColor: '#9598a1' }],
                        ['Light', { canvasBg: '#ffffff', gridColor: '#e0e3eb', textColor: '#131722', crosshairColor: '#9598a1' }],
                      ].map(([name, preset]) => (
                        <div className="sc-dialog-row" key={name}><span>{name}</span>
                          <button
                            type="button" className="sc-theme-btn"
                            aria-label={`Apply ${name} theme to draft`}
                            onClick={() => setSettingsDraft((d) => (d
                              ? { ...d, settings: { ...d.settings, ...preset } } : d))}
                          >
                            <i style={{ background: preset.canvasBg }} />Use
                          </button>
                        </div>
                      ))}
                      {note('Themes set the canvas background, grid, axis text and crosshair colours in the draft; Apply commits them.')}
                    </>
                  )}
                </div>
              </div>
              <div className="sc-dialog-foot sc-settings-foot">
                <span className="sc-template-wrap">
                  <button
                    type="button" aria-haspopup="menu" aria-expanded={templateMenuOpen}
                    onClick={() => setTemplateMenuOpen((v) => !v)}
                  >Template ▾</button>
                  {templateMenuOpen && (
                    <div className="sc-template-pop" role="menu" aria-label="Settings templates" ref={overlayRef}>
                      <div className="sc-template-save">
                        <input
                          type="text" value={templateName} placeholder="Template name"
                          aria-label="Template name" maxLength={48}
                          onChange={(e) => setTemplateName(e.target.value)}
                        />
                        <button
                          type="button"
                          onClick={() => {
                            setSettingsTemplates(saveSettingsTemplate(
                              typeof localStorage !== 'undefined' ? localStorage : null,
                              settingsTemplates, templateName || 'Template', draft,
                            ));
                            setTemplateName('');
                            setTemplateMenuOpen(false);
                          }}
                        >Save as template</button>
                      </div>
                      <button
                        type="button" className="sc-template-item"
                        onClick={() => { setSettingsDraft(restoreDefaultsDraft(draft)); setTemplateMenuOpen(false); }}
                      >Apply defaults</button>
                      {settingsTemplates.map((tpl) => (
                        <button
                          key={tpl.name} type="button" className="sc-template-item"
                          onClick={() => { setSettingsDraft(draftFromTemplate(tpl)); setTemplateMenuOpen(false); }}
                        >{tpl.name}</button>
                      ))}
                      {settingsTemplates.length === 0 && <div className="sc-sel-pop-empty">No templates yet</div>}
                    </div>
                  )}
                </span>
                <span className="sc-dialog-foot-spacer" />
                <button
                  type="button"
                  onClick={() => setSettingsDraft(restoreDefaultsDraft(draft))}
                >Restore Defaults</button>
                <button type="button" onClick={closeChartSettings}>Cancel</button>
                <button type="button" className="sc-dialog-save" onClick={applyChartSettings}>Apply</button>
              </div>
            </div>
          </div>
          </div>,
          document.body,
        );
      })()}
      {/* Per-indicator settings (Altrady): Inputs | Style | Visibility */}
      {indSettingsId && indSettingsDraft && INDICATOR_DEFS[indSettingsId] && (() => {
        const def = INDICATOR_DEFS[indSettingsId];
        const draft = indSettingsDraft;
        const setInput = (key, value) => setIndSettingsDraft((d) => ({ ...d, inputs: { ...d.inputs, [key]: value } }));
        const setStyle = (key, patch) => setIndSettingsDraft((d) => ({
          ...d, style: { ...d.style, [key]: { ...(d.style?.[key] || {}), ...patch } },
        }));
        let previewSeries = [];
        try { previewSeries = def.compute(candlesDataRef.current || [], draft.inputs)?.series || []; } catch { previewSeries = []; }
        return (
          <div className="sc-dialog-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) { setIndSettingsId(null); setIndSettingsDraft(null); } }}>
            <div className="sc-dialog sc-ind-settings" role="dialog" aria-modal="true" aria-label={`${def.short} settings`} ref={overlayRef}>
              <div className="sc-dialog-head">
                <span>{def.short}</span>
                <button type="button" className="sc-dialog-x" aria-label="Close"
                  onClick={() => { setIndSettingsId(null); setIndSettingsDraft(null); }}>✕</button>
              </div>
              <div className="sc-dialog-tabs" role="tablist">
                {[['inputs', 'Inputs'], ['style', 'Style'], ['visibility', 'Visibility']].map(([key, label]) => (
                  <button key={key} type="button" role="tab" aria-selected={indSettingsTab === key}
                    className={indSettingsTab === key ? 'active' : ''} onClick={() => setIndSettingsTab(key)}>{label}</button>
                ))}
              </div>
              <div className="sc-dialog-body">
                {indSettingsTab === 'inputs' && (
                  <>
                    {(def.inputs || []).length === 0 && <div className="sc-ind-none">No inputs for this indicator.</div>}
                    {(def.inputs || []).map((input) => (
                      <label key={input.key} className="sc-dialog-row">
                        <span>{input.label}</span>
                        {input.type === 'bool' ? (
                          <input type="checkbox" checked={draft.inputs[input.key] === true}
                            onChange={(e) => setInput(input.key, e.target.checked)} />
                        ) : input.type === 'select' ? (
                          <select value={draft.inputs[input.key]} onChange={(e) => setInput(input.key, e.target.value)}>
                            {(input.options || []).map((o) => <option key={o} value={o}>{o}</option>)}
                          </select>
                        ) : input.type === 'text' ? (
                          <input type="text" value={draft.inputs[input.key] || ''} maxLength={32}
                            onChange={(e) => setInput(input.key, e.target.value)} />
                        ) : (
                          <input type="number" value={draft.inputs[input.key]} min={input.min} max={input.max} step={input.step || 1}
                            onChange={(e) => setInput(input.key, e.target.value === '' ? '' : Number(e.target.value))} />
                        )}
                      </label>
                    ))}
                  </>
                )}
                {indSettingsTab === 'style' && previewSeries.map((ser) => {
                  const st = draft.style?.[ser.key] || {};
                  const color = HEX_RE.test(st.color || '') ? st.color : (HEX_RE.test(ser.color || '') ? ser.color : '#2962ff');
                  return (
                    <div key={ser.key} className="sc-dialog-row sc-ind-style-row">
                      <span>{ser.label}</span>
                      <input type="color" value={color} aria-label={`${ser.label} colour`}
                        onChange={(e) => setStyle(ser.key, { color: e.target.value })} />
                      <select value={st.width || ser.width || 1} aria-label={`${ser.label} width`}
                        onChange={(e) => setStyle(ser.key, { width: Number(e.target.value) })}>
                        {[1, 2, 3, 4].map((w) => <option key={w} value={w}>{w}px</option>)}
                      </select>
                      <select value={st.style || ser.style || 'solid'} aria-label={`${ser.label} style`}
                        onChange={(e) => setStyle(ser.key, { style: e.target.value })}>
                        <option value="solid">Solid</option><option value="dashed">Dashed</option><option value="dotted">Dotted</option>
                      </select>
                      <label className="sc-ind-vis-check">
                        <input type="checkbox" checked={st.visible !== false}
                          onChange={(e) => setStyle(ser.key, { visible: e.target.checked })} /> Show
                      </label>
                    </div>
                  );
                })}
                {indSettingsTab === 'visibility' && VISIBILITY_RANGES.map((r) => (
                  <label key={r.key} className="sc-dialog-row">
                    <span>{r.label}</span>
                    <input type="checkbox" checked={draft.visibility?.[r.key] !== false}
                      onChange={(e) => setIndSettingsDraft((d) => ({ ...d, visibility: { ...d.visibility, [r.key]: e.target.checked } }))} />
                  </label>
                ))}
              </div>
              <div className="sc-dialog-foot">
                <button type="button" onClick={() => setIndSettingsDraft(JSON.parse(JSON.stringify(indicatorSettingsFor({}, indSettingsId))))}>Defaults</button>
                <span className="sc-dialog-foot-spacer" />
                <button type="button" onClick={() => { setIndSettingsId(null); setIndSettingsDraft(null); }}>Cancel</button>
                <button type="button" className="sc-dialog-save" onClick={saveIndicatorSettings}>Save</button>
              </div>
            </div>
          </div>
        );
      })()}
      {indicatorsOpen && (
        <IndicatorSheet
          initialCategory={indicatorOpenCategory}
          builtins={CHART_INDICATORS}
          customIndicators={customIndicators}
          customLabel={customMenuLabel}
          activeIndicators={activeIndicators}
          favorites={indicatorFavorites}
          onToggle={toggleIndicator}
          onToggleFavorite={toggleIndicatorFavorite}
          onRemoveAll={removeAllIndicators}
          onApplyIndicators={applyIndicators}
          onClose={closeIndicators}
          onToast={showToast}
        />
      )}
      {drawToolsOpen && (
        <DrawingToolsSheet
          drawTool={drawTool}
          toolFavorites={toolFavorites}
          favBarVisible={favBarVisible}
          drawingsLocked={drawingsLocked}
          drawingsHidden={drawingsHidden}
          magnetMode={magnetMode}
          stayInDrawing={stayInDrawing}
          drawingCount={drawingCount}
          emojiGlyph={emojiGlyph}
          recentEmojis={recentEmojis}
          onPickTool={pickDrawingTool}
          onToggleFavorite={toggleToolFavorite}
          onToggleFavBar={toggleFavBar}
          onToggleLock={toggleLockAllDrawings}
          onToggleHidden={toggleHideAllDrawings}
          onSetMagnet={setMagnet}
          onToggleStay={toggleStayInDrawing}
          onOpenObjectTree={openObjectTreeFromSheet}
          onDeleteAll={deleteAllDrawings}
          onPickEmoji={pickEmoji}
          onClose={closeDrawingTools}
        />
      )}
      {railOpen === 'deleteAll' && confirmDeleteAll && (
        <div
          className="sc-rail-menu sc-rail-menu-sm sc-confirm" role="alertdialog" aria-label="Delete all drawings"
          ref={overlayRef} style={{ top: confirmPos.top, left: confirmPos.left }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="sc-confirm-text">Delete all {drawingCount} drawing{drawingCount === 1 ? '' : 's'} on {displaySymbol} (all timeframes)? Locked drawings are kept.</div>
          <div className="sc-confirm-actions">
            <button type="button" className="sc-confirm-cancel" onClick={() => { setConfirmDeleteAll(false); setRailOpen(null); }}>Cancel</button>
            <button
              type="button"
              className="sc-confirm-delete"
              onClick={() => { clearAll(); setConfirmDeleteAll(false); setRailOpen(null); }}
            >Delete all</button>
          </div>
        </div>
      )}
      {syncState === 'error' && (
        <button type="button" className="sc-sync-retry" onClick={retrySave}>Drawings not saved — Retry</button>
      )}
      <span className="sc-sr-only" role="status" aria-live="polite" title={syncTitle}>
        {syncState === 'saving' ? 'Saving drawings…' : syncState === 'error' ? 'Drawings could not be saved' : ''}
      </span>
      {olderBusy && <span className="sc-sr-only">Loading older candles…</span>}
    </div>
  );
}

// Perf: parents re-render on their own polls; skip chart re-render when
// props are unchanged (position/feed identity still drive real updates).
export default memo(ScanrChart);
