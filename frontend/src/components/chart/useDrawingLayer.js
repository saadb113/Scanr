// Drawing engine for the Scanr chart module.
//
// Owns the chart's drawing objects (trend lines, rays, horizontal/vertical
// lines, rectangles, Fibonacci retracements, text labels, measure tool),
// undo/redo, selection, pointer interaction and persistence to /api/drawings
// (per user, per symbol — drawings persist across timeframes like TV/Altrady,
// canonical key "_all"; legacy per-timeframe stores are merged on load).
// Rendering is an SVG overlay synced to
// the lightweight-charts pane through a lightweight rAF signature loop.

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import {
  TOOL_SPECS, DRAW_TOOL_IDS, isCursorTool, defaultTextFor, renderDrawing,
  handlePointsFor, expandPlacement,
} from './drawingTemplates';
import {
  magnetSnap, candleAtTime, rotatedRectCorners, DRAWING_DEFAULT_COLOR,
  toolDefaults, normalizeAnchors, isDegenerateDrawing, sanitizeDrawingFields,
  TEMPLATE_FIELDS, defaultFibLevels, DRAWINGS_ALL_KEY, mergeSymbolDrawings,
  canonicalDrawingStore, visibleOnTimeframe, MAX_DRAWINGS, clonePlacement,
} from './drawingGeometry.js';

export { DRAW_TOOL_IDS };

const SVG_NS = 'http://www.w3.org/2000/svg';
const DEFAULT_COLOR = DRAWING_DEFAULT_COLOR;
const HIT_TOLERANCE = 7;

const hexRe = /^#[0-9a-f]{3,8}$/i;
const uid = () => `d_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
const clonePoints = (pts) => (pts || []).map((p) => ({ time: p.time, price: p.price }));

// Old Scanr drawing ids → Altrady catalogue ids (kept for saved drawings).
const SPEC = (type) => TOOL_SPECS[type] || null;

function normalizeDrawing(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const type = String(raw.type || '');
  const spec = SPEC(type);
  if (!spec || spec.pts === 0) return null;
  const pts = (Array.isArray(raw.points) ? raw.points : [])
    .map((p) => ({ time: Number(p?.time), price: Number(p?.price) }))
    .filter((p) => Number.isFinite(p.time) && Number.isFinite(p.price));
  let points;
  if (spec.pts === 'free' || spec.pts === 'multi') {
    if (pts.length < (spec.pts === 'free' ? 1 : 2)) return null;
    points = pts.slice(0, spec.pts === 'free' ? 1500 : 400);
  } else if (type === 'disjointAngle' && pts.length === 3) {
    points = expandPlacement(type, pts);
  } else {
    if (pts.length < spec.pts) return null;
    points = pts.slice(0, spec.pts);
  }
  // Legacy segment anchors normalize to a shared price/time.
  points = normalizeAnchors(type, points);
  const defaults = toolDefaults(type, {});
  const out = {
    id: String(raw.id || uid()).slice(0, 48),
    type,
    points,
    color: hexRe.test(String(raw.color || '')) ? raw.color : defaults.color,
    width: Math.max(1, Math.min(4, Math.round(Number(raw.width) || 1))),
    // Per-tool defaults for fields the saved drawing never set (rect fill,
    // text colour/size, fib levels, VWAP/VP inputs).
    ...Object.fromEntries(Object.entries(defaults).filter(([k]) => !['color', 'width'].includes(k) && raw[k] == null)),
    ...sanitizeDrawingFields(raw),
  };
  if (spec.editable && out.text == null) out.text = String(raw.text ?? '').slice(0, 1000);
  if (type === 'fib' && !out.fibLevels) out.fibLevels = defaultFibLevels({ extensions: true });
  return out;
}
export { normalizeDrawing };
function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((px - x1) * dx + (py - y1) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const cx = x1 + t * dx;
  const cy = y1 + t * dy;
  return Math.hypot(px - cx, py - cy);
}

function mkEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) el.setAttribute(k, String(v));
  }
  return el;
}

function hexToRgba(hex, alpha) {
  const m = String(hex || '').match(/^#([0-9a-f]{6})$/i);
  if (!m) return `rgba(240,185,11,${alpha})`;
  const int = parseInt(m[1], 16);
  return `rgba(${(int >> 16) & 255}, ${(int >> 8) & 255}, ${int & 255}, ${alpha})`;
}

function formatTimeShort(time, intraday) {
  try {
    const d = new Date(time * 1000);
    return intraday
      ? d.toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
      : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  } catch { return ''; }
}

export default function useDrawingLayer({
  stageRef, svgRef, chartRef, seriesRef, candlesRef,
  symbol, timeframe, timeframeMinutes = 5,
  tool, setTool, color, width, hidden, locked, magnet, magnetMode, stayInDrawing = false,
  emojiGlyph = '', cursorMode = 'cross', formatPrice, onOpenSettings = null, onToast = null,
}) {
  const [drawings, setDrawings] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [syncState, setSyncState] = useState('idle'); // idle | saving | saved | error
  const [storeReady, setStoreReady] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [textEditor, setTextEditor] = useState(null); // { id, x, y, value }

  const drawingsRef = useRef([]);
  const selectedRef = useRef(null);
  const hoveredRef = useRef(null);
  const undoStackRef = useRef([]);
  const redoStackRef = useRef([]);
  const effectiveMagnetMode = magnetMode || (magnet ? 'weak' : 'off');
  const toolbarRef = useRef({});
  toolbarRef.current = {
    tool, color, width, hidden, locked, magnetMode: effectiveMagnetMode,
    stayInDrawing, emojiGlyph, cursorMode, onOpenSettings, onToast,
  };
  const tempMagnetRef = useRef(false); // Ctrl held = temporary weak magnet
  const formatPriceRef = useRef(formatPrice);
  formatPriceRef.current = formatPrice;
  const timeframeMinRef = useRef(timeframeMinutes);
  timeframeMinRef.current = timeframeMinutes;
  const propsRef = useRef({ symbol, timeframe });
  propsRef.current = { symbol, timeframe };
  const storeReadyRef = useRef(false);
  storeReadyRef.current = storeReady;

  const allDrawingsRef = useRef({});
  const pendingSaveRef = useRef(null); // { symbol, timeframe, list }
  const saveTimerRef = useRef(null);
  const saveSeqRef = useRef(0);
  const saveInFlightRef = useRef(false);
  const flushRef = useRef(null);

  const draftRef = useRef(null);      // { type, points:[a, b], awaitingSecond }
  const dragRef = useRef(null);       // { mode:'move'|'handle'|'draft'|'measure', ... }
  const measureRef = useRef(null);    // { a, b }
  const drawTickRef = useRef(0);
  const paintRef = useRef(null);
  const logicRef = useRef({});
  const timesRef = useRef([]);
  const timesSourceRef = useRef(null);
  const lastSigRef = useRef('');
  const editorRef = useRef(null);
  editorRef.current = textEditor;
  const clipIdRef = useRef(`sc-clip-${Math.random().toString(36).slice(2, 9)}`);
  const geomRef = useRef(new Map());
  const geomOrderRef = useRef([]);

  const bump = useCallback(() => {
    drawTickRef.current += 1;
  }, []);

  const syncHistoryFlags = useCallback(() => {
    setCanUndo(undoStackRef.current.length > 0);
    setCanRedo(redoStackRef.current.length > 0);
  }, []);

  const setList = useCallback((list) => {
    drawingsRef.current = list;
    setDrawings(list);
    bump();
  }, [bump]);

  const select = useCallback((id) => {
    selectedRef.current = id || null;
    setSelectedId(id || null);
    bump();
  }, [bump]);

  // ── persistence ────────────────────────────────────────────────────────────

  const flushPendingSave = useCallback(() => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    // Only one save request at a time: a slower earlier request can never
    // overwrite a newer edit. Any edit made while a save is in flight stays
    // pending and is flushed as soon as the current request settles.
    if (saveInFlightRef.current) return;
    const pending = pendingSaveRef.current;
    if (!pending) return;
    pendingSaveRef.current = null;
    saveInFlightRef.current = true;
    const { symbol: sym, list } = pending;
    const seq = ++saveSeqRef.current;

    // Update the local cache right away so switching back is instant.
    const nextAll = { ...(allDrawingsRef.current || {}) };
    if (list && list.length) nextAll[sym] = { [DRAWINGS_ALL_KEY]: list };
    else delete nextAll[sym];
    allDrawingsRef.current = nextAll;

    setSyncState('saving');
    api.post(`/api/drawings/${encodeURIComponent(sym)}/${DRAWINGS_ALL_KEY}`, { objs: list })
      .then(() => { if (seq === saveSeqRef.current && !pendingSaveRef.current) setSyncState('saved'); })
      .catch(() => {
        if (seq === saveSeqRef.current && !pendingSaveRef.current) {
          setSyncState('error');
          // Keep the failed list pending so Retry (or next edit) resends it.
          pendingSaveRef.current = { symbol: sym, list };
          toolbarRef.current.onToast?.('Drawings could not be saved — use Retry in the chart header');
        }
      })
      .finally(() => {
        saveInFlightRef.current = false;
        if (pendingSaveRef.current) flushRef.current?.();
      });
  }, []);
  flushRef.current = flushPendingSave;

  const queueSave = useCallback((list) => {
    const { symbol: sym } = propsRef.current;
    // Cache now, not at flush: a symbol switch before the save lands must
    // still show (and edit from) the newest list.
    const nextAll = { ...(allDrawingsRef.current || {}) };
    if (list && list.length) nextAll[sym] = { [DRAWINGS_ALL_KEY]: list };
    else delete nextAll[sym];
    allDrawingsRef.current = nextAll;
    if (loadFailedRef.current) { setSyncState('error'); return; }
    pendingSaveRef.current = { symbol: sym, list };
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    setSyncState('saving');
    saveTimerRef.current = setTimeout(flushPendingSave, 380);
  }, [flushPendingSave]);

  const loadFailedRef = useRef(false);
  useEffect(() => {
    let alive = true;
    const load = (attempt) => api.get('/api/drawings')
      .then((data) => {
        if (!alive) return;
        const raw = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
        const canonical = canonicalDrawingStore(raw);
        allDrawingsRef.current = canonical;
        setStoreReady(true);
        // Legacy per-timeframe drawings were merged above; the server
        // migrates its store on GET, and the next save writes "_all".
      })
      .catch(() => {
        if (!alive) return;
        if (attempt < 1) { setTimeout(() => { if (alive) load(attempt + 1); }, 2000); return; }
        // Never let a failed load look like an empty store: the first edit
        // would overwrite the server's drawings. Saves stay disabled.
        loadFailedRef.current = true;
        allDrawingsRef.current = {};
        setStoreReady(true);
        setSyncState('error');
      });
    load(0);
    return () => { alive = false; };
  }, []);

  // Load drawings when the symbol (or first store fetch) changes. Timeframe
  // switches keep the same drawings (TV/Altrady); per-drawing visibility
  // ranges filter rendering instead.
  useEffect(() => {
    if (!storeReady) return;
    flushPendingSave();
    const list = mergeSymbolDrawings(allDrawingsRef.current?.[propsRef.current.symbol])
      .map(normalizeDrawing).filter(Boolean);
    setList(list);
    select(null);
    undoStackRef.current = [];
    redoStackRef.current = [];
    syncHistoryFlags();
    draftRef.current = null;
    measureRef.current = null;
    dragRef.current = null;
    setTextEditor(null);
    setSyncState('idle');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeReady, symbol]);

  // Timeframe switch: drawings persist; only drop a selection that the
  // drawing's visibility ranges hide on the new timeframe.
  useEffect(() => {
    const sel = drawingsRef.current.find((d) => d.id === selectedRef.current);
    if (sel && !visibleOnTimeframe(sel, timeframeMinutes)) select(null);
    bump();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeframe, timeframeMinutes]);

  // Flush any pending save on unmount.
  useEffect(() => () => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    const pending = pendingSaveRef.current;
    if (pending) {
      pendingSaveRef.current = null;
      api.post(`/api/drawings/${encodeURIComponent(pending.symbol)}/${DRAWINGS_ALL_KEY}`, { objs: pending.list }).catch(() => {});
    }
  }, []);

  const commit = useCallback((nextList, { snapshot = true } = {}) => {
    if (snapshot) {
      undoStackRef.current.push(JSON.stringify(drawingsRef.current));
      if (undoStackRef.current.length > 60) undoStackRef.current.shift();
      redoStackRef.current = [];
      syncHistoryFlags();
    }
    setList(nextList);
    queueSave(nextList);
  }, [queueSave, setList, syncHistoryFlags]);

  const undo = useCallback(() => {
    const prev = undoStackRef.current.pop();
    if (!prev) return;
    redoStackRef.current.push(JSON.stringify(drawingsRef.current));
    const list = JSON.parse(prev);
    setList(list);
    select(null);
    queueSave(list);
    syncHistoryFlags();
  }, [queueSave, select, setList, syncHistoryFlags]);

  const redo = useCallback(() => {
    const next = redoStackRef.current.pop();
    if (!next) return;
    undoStackRef.current.push(JSON.stringify(drawingsRef.current));
    const list = JSON.parse(next);
    setList(list);
    select(null);
    queueSave(list);
    syncHistoryFlags();
  }, [queueSave, select, setList, syncHistoryFlags]);

  const deleteSelected = useCallback(() => {
    const id = selectedRef.current;
    if (!id) return;
    if (drawingsRef.current.find((d) => d.id === id)?.locked) return; // locked: unlock first
    const next = drawingsRef.current.filter((d) => d.id !== id);
    select(null);
    commit(next);
  }, [commit, select]);

  const clearAll = useCallback(() => {
    if (!drawingsRef.current.length) return;
    // Locked drawings survive delete-all (unlock first to remove them).
    const kept = drawingsRef.current.filter((d) => d.locked);
    if (kept.length === drawingsRef.current.length) {
      toolbarRef.current.onToast?.('All drawings are locked — unlock them before deleting');
      return;
    }
    select(null);
    commit(kept);
    if (kept.length) toolbarRef.current.onToast?.(`${kept.length} locked drawing${kept.length === 1 ? '' : 's'} kept — unlock to delete`);
  }, [commit, select]);

  // Generic per-drawing patch (style, settings dialog, object tree).
  // All schema fields pass through sanitizeDrawingFields so nothing the
  // settings dialog writes is stripped on save/reload.
  const updateDrawing = useCallback((id, patch) => {
    if (!id || !patch) return;
    const next = drawingsRef.current.map((d) => {
      if (d.id !== id) return d;
      let out = { ...d, ...sanitizeDrawingFields(patch, { partial: true }) };
      if (patch.color && hexRe.test(patch.color)) out.color = patch.color;
      if (patch.width) out.width = Math.max(1, Math.min(4, Math.round(patch.width)));
      if (Array.isArray(patch.points) && patch.points.length) {
        const pts = patch.points.map((pt) => ({ time: Math.round(Number(pt.time)), price: Number(pt.price) }))
          .filter((pt) => Number.isFinite(pt.time) && Number.isFinite(pt.price));
        if (pts.length) out.points = normalizeAnchors(d.type, pts);
      }
      if (patch.reset) {
        for (const k of TEMPLATE_FIELDS) delete out[k];
        const defaults = toolDefaults(d.type, {});
        out = { ...out, ...defaults };
        if (d.type === 'fib') out.fibLevels = defaultFibLevels({ extensions: true });
      }
      // Drop default-valued booleans / empty group so storage stays lean.
      for (const k of ['hidden', 'locked', 'bold', 'italic', 'extendLeft', 'extendRight', 'alert',
        'fibExtend', 'fibReverse', 'middlePoint', 'middleLine', 'priceLabels', 'showStats',
        'wordWrap', 'showTextBg', 'showTextBorder', 'vpExtendPoc', 'vpExtendVa', 'fibExtendLeft', 'fibExtendRight']) {
        if (out[k] === false) delete out[k];
      }
      for (const k of ['showLabels', 'showPrices', 'showLevels', 'showBandBg', 'showTrendLine', 'showPoc', 'showVa']) {
        if (out[k] === true) delete out[k];
      }
      if (out.visRanges && ['minutes', 'hours', 'days', 'weeks'].every((k) => out.visRanges[k] !== false)) delete out.visRanges;
      if (!out.groupId) delete out.groupId;
      if (!out.name) delete out.name;
      return out;
    });
    commit(next);
  }, [commit]);

  // Bulk patch/delete (object-tree groups) as a single undo step.
  const bulkUpdateDrawings = useCallback((ids, patch) => {
    const set = new Set(ids || []);
    if (!set.size) return;
    commit(drawingsRef.current.map((d) => (set.has(d.id)
      ? { ...d, ...sanitizeDrawingFields(patch, { partial: true }) } : d)));
  }, [commit]);
  const deleteManyDrawings = useCallback((ids) => {
    const set = new Set(ids || []);
    if (!set.size) return;
    const lockedKept = drawingsRef.current.filter((d) => set.has(d.id) && d.locked);
    if (lockedKept.length) toolbarRef.current.onToast?.(`${lockedKept.length} locked drawing${lockedKept.length === 1 ? '' : 's'} kept — unlock to delete`);
    if (selectedRef.current && set.has(selectedRef.current)
      && !drawingsRef.current.find((d) => d.id === selectedRef.current)?.locked) select(null);
    commit(drawingsRef.current.filter((d) => !set.has(d.id) || d.locked));
  }, [commit, select]);

  // Wholesale restore (settings-dialog Cancel): replaces the drawing with
  // the snapshot taken when the dialog opened, dropping fields added since.
  const replaceDrawing = useCallback((id, snapshot) => {
    if (!id || !snapshot) return;
    // Cancel restore is NOT an undo step, and must not be redoable back
    // into the cancelled edits: clear redo, don't push undo.
    redoStackRef.current = [];
    syncHistoryFlags();
    commit(drawingsRef.current.map((d) => (d.id === id ? { ...snapshot, id } : d)), { snapshot: false });
  }, [commit, syncHistoryFlags]);

  const applyStyleToSelected = useCallback((patch) => {
    if (selectedRef.current) updateDrawing(selectedRef.current, patch);
  }, [updateDrawing]);

  const deleteDrawing = useCallback((id) => {
    if (!id) return;
    if (drawingsRef.current.find((d) => d.id === id)?.locked) {
      toolbarRef.current.onToast?.('Drawing is locked — unlock it before deleting');
      return;
    }
    if (selectedRef.current === id) select(null);
    commit(drawingsRef.current.filter((d) => d.id !== id));
  }, [commit, select]);

  const cloneDrawing = useCallback((id) => {
    const src = drawingsRef.current.find((d) => d.id === id);
    if (!src) return null;
    if (drawingsRef.current.length >= MAX_DRAWINGS) {
      toolbarRef.current.onToast?.(`Drawing limit reached (${MAX_DRAWINGS} per symbol)`);
      return null;
    }
    const step = Math.max(1, (timeframeMinRef.current || 5) * 60);
    const placed = clonePlacement(src, step);
    const copy = {
      ...JSON.parse(JSON.stringify(src)), id: uid(), points: placed.points,
    };
    delete copy.locked; delete copy.alert; delete copy.hidden; // clone is visible
    commit([...drawingsRef.current, copy]);
    select(copy.id);
    return copy;
  }, [commit, select]);

  // Copy: distinct from Clone — larger time offset plus a price offset, so
  // the duplicate never sits on top of the original or a clone.
  const copyDrawing = useCallback((id) => {
    const src = drawingsRef.current.find((d) => d.id === id);
    if (!src) return null;
    const step = Math.max(1, (timeframeMinRef.current || 5) * 60);
    if (drawingsRef.current.length >= MAX_DRAWINGS) {
      toolbarRef.current.onToast?.(`Drawing limit reached (${MAX_DRAWINGS} per symbol)`);
      return null;
    }
    const base = Math.abs(src.points[0]?.price || 0);
    const priceOff = base > 0 ? base * 0.01 : 1;
    const copy = {
      ...JSON.parse(JSON.stringify(src)), id: uid(), name: src.name ? `${src.name} copy` : undefined,
      points: src.points.map((pt) => ({ time: pt.time + step * 12, price: pt.price + priceOff })),
    };
    delete copy.locked; delete copy.alert; delete copy.hidden;
    if (!copy.name) delete copy.name;
    commit([...drawingsRef.current, copy]);
    select(copy.id);
    return copy;
  }, [commit, select]);

  // Bring the selected drawing to the front of the z-order (Altrady's layers button).
  const bringToFront = useCallback((id) => {
    const list = drawingsRef.current || [];
    const d = list.find((x) => x.id === id);
    if (!d || list[list.length - 1]?.id === id) return;
    commit([...list.filter((x) => x.id !== id), d]);
  }, [commit]);

  // ── coordinate helpers ──────────────────────────────────────────────────────

  const getTimes = useCallback(() => {
    const candles = candlesRef.current || [];
    if (timesSourceRef.current !== candles) {
      timesSourceRef.current = candles;
      timesRef.current = candles.map((c) => c.time);
    }
    return timesRef.current;
  }, [candlesRef]);

  const barSec = useCallback(() => Math.max(1, (timeframeMinRef.current || 5) * 60), []);

  const timeForX = useCallback((x) => {
    const chart = chartRef.current;
    const times = getTimes();
    if (!chart || !times.length) return null;
    const ts = chart.timeScale();
    const logical = ts.coordinateToLogical(x);
    if (logical == null) return null;
    const step = barSec();
    const n = times.length;
    if (logical <= 0) return times[0] + logical * step;
    if (logical >= n - 1) return times[n - 1] + (logical - (n - 1)) * step;
    const i = Math.floor(logical);
    const frac = logical - i;
    return times[i] + (times[i + 1] - times[i]) * frac;
  }, [barSec, chartRef, getTimes]);

  const xForTime = useCallback((time) => {
    const chart = chartRef.current;
    const times = getTimes();
    if (!chart || !times.length) return null;
    const ts = chart.timeScale();
    const step = barSec();
    const n = times.length;
    let logical;
    if (time <= times[0]) {
      logical = (time - times[0]) / step;
    } else if (time >= times[n - 1]) {
      logical = (n - 1) + (time - times[n - 1]) / step;
    } else {
      let lo = 0; let hi = n - 1;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (times[mid] <= time) lo = mid; else hi = mid; }
      const span = times[hi] - times[lo];
      logical = lo + (span > 0 ? (time - times[lo]) / span : 0);
    }
    return ts.logicalToCoordinate(logical);
  }, [barSec, chartRef, getTimes]);

  const yForPrice = useCallback((price) => {
    const series = seriesRef.current;
    if (!series) return null;
    return series.priceToCoordinate(price);
  }, [seriesRef]);

  // Visible price range of the main pane, for sizing 1-click position
  // drawings to fit inside the chart window.
  const visiblePriceRange = useCallback(() => {
    const series = seriesRef.current;
    if (!series) return {};
    let h = 0;
    try { h = chartRef.current?.paneSize?.(0)?.height || 0; } catch { h = 0; }
    if (!(h > 0)) h = stageRef.current?.clientHeight || 0;
    if (!(h > 0)) return {};
    const top = series.coordinateToPrice(0);
    const bottom = series.coordinateToPrice(h);
    if (!Number.isFinite(top) || !Number.isFinite(bottom) || top === bottom) return {};
    return { visibleTop: top, visibleBottom: bottom };
  }, [chartRef, seriesRef, stageRef]);

  const pixelToAnchor = useCallback((x, y) => {
    const series = seriesRef.current;
    const time = timeForX(x);
    if (!series || time == null) return null;
    const price = series.coordinateToPrice(y);
    if (price == null || !Number.isFinite(price)) return null;
    return { time: Math.round(time), price };
  }, [seriesRef, timeForX]);

  // Magnet: weak snaps to the hovered candle's OHLC only when close on
  // screen; strong always snaps to its nearest OHLC. Ctrl held = temporary
  // weak magnet (TradingView behaviour).
  const snapPrice = useCallback((price, y, time) => {
    const mode = toolbarRef.current.magnetMode !== 'off'
      ? toolbarRef.current.magnetMode
      : (tempMagnetRef.current ? 'weak' : 'off');
    if (mode === 'off') return price;
    const candles = candlesRef.current || [];
    const series = seriesRef.current;
    if (!candles.length || !series) return price;
    const candle = candleAtTime(candles, time);
    return magnetSnap({
      mode, price, y, candle,
      yForPrice: (v) => series.priceToCoordinate(v),
    });
  }, [candlesRef, seriesRef]);

  const snapAnchor = useCallback((anchor, y) => (
    anchor ? { ...anchor, price: snapPrice(anchor.price, y, anchor.time) } : anchor
  ), [snapPrice]);

  const localXY = useCallback((event) => {
    const stage = stageRef.current;
    if (!stage) return { x: 0, y: 0 };
    const rect = stage.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }, [stageRef]);

  // ── painting ────────────────────────────────────────────────────────────────

  const addLabel = (g, x, y, text, { color = '#d1d4dc', bg = 'rgba(19,23,34,0.9)', align = 'right', size = 10, pw = Infinity, ph = Infinity } = {}) => {
    if (!text) return;
    const w = Math.min(Math.max(0, pw - 4), Math.max(24, String(text).length * (size * 0.62) + 10));
    const h = size + 8;
    // Clamp inside the pane so labels never spill past the chart edge.
    const bx = Math.max(2, Math.min(align === 'right' ? x - w : x, pw - w - 2));
    const by = Math.max(2, Math.min(y - h / 2, ph - h - 2));
    const grp = mkEl('g');
    grp.appendChild(mkEl('rect', { x: bx, y: by, width: w, height: h, rx: 3, fill: bg, stroke: color, 'stroke-opacity': 0.45, 'stroke-width': 1 }));
    const t = mkEl('text', { x: bx + w / 2, y: by + h / 2 + size * 0.35, fill: color, 'font-size': size, 'font-family': 'Inter, system-ui, sans-serif', 'font-weight': 600, 'text-anchor': 'middle' });
    t.textContent = text;
    grp.appendChild(t);
    g.appendChild(grp);
  };

  const paint = useCallback(() => {
    const svg = svgRef.current;
    const stage = stageRef.current;
    const chart = chartRef.current;
    const series = seriesRef.current;
    if (!svg || !stage || !chart || !series) return;

    const pane = chart.paneSize(0);
    const pw = pane?.width || 0;
    const ph = pane?.height || 0;
    if (!pw || !ph) return;
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    svg.setAttribute('width', String(w));
    svg.setAttribute('height', String(h));
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    while (svg.firstChild) svg.removeChild(svg.firstChild);

    if (toolbarRef.current.hidden) {
      // Clear stale hit geometry: right-click must not hit invisible drawings.
      geomRef.current = new Map();
      geomOrderRef.current = [];
      return;
    }

    const defs = mkEl('defs');
    const clip = mkEl('clipPath', { id: clipIdRef.current });
    clip.appendChild(mkEl('rect', { x: 0, y: 0, width: pw, height: ph }));
    defs.appendChild(clip);
    svg.appendChild(defs);
    const root = mkEl('g', { 'clip-path': `url(#${clipIdRef.current})` });
    svg.appendChild(root);

    const fmt = (v) => (formatPriceRef.current ? formatPriceRef.current(v) : Number(v).toFixed(2));
    const intraday = timeframeMinRef.current ? timeframeMinRef.current < 1440 : true;
    const px = (pt) => {
      const x = xForTime(pt.time);
      const y = yForPrice(pt.price);
      if (x == null || y == null) return null;
      return { x, y };
    };

    const line = (x1, y1, x2, y2, stroke, sw, dash) => mkEl('line', {
      x1, y1, x2, y2, stroke, 'stroke-width': sw, 'stroke-linecap': 'round',
      ...(dash ? { 'stroke-dasharray': dash } : {}),
    });

    const font = "Roboto, -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";
    const ctxBase = {
      mk: mkEl, line, addLabel, px, hexToRgba, pw, ph, fmt, fmtTime: formatTimeShort, intraday,
      series, candles: candlesRef.current || [], barSec, xForTime, yForPrice, font,
    };

    const list = drawingsRef.current || [];
    const selected = selectedRef.current;
    const geom = new Map();
    const order = [];
    for (const d of list) {
      if (d.hidden || !visibleOnTimeframe(d, timeframeMinRef.current)) continue;
      const g = mkEl('g'); // opacity applied once inside renderDrawing (op)
      const rec = { segments: [], boxes: [], points: [] };
      renderDrawing(g, d, { ...ctxBase, preview: false, rec, selected: d.id === selected, hovered: d.id === hoveredRef.current });
      geom.set(d.id, rec);
      order.push(d.id);
      root.appendChild(g);
    }
    geomRef.current = geom;
    geomOrderRef.current = order;

    // Draft preview (in-progress drawing)
    if (draftRef.current) {
      const dr = draftRef.current;
      const spec = SPEC(dr.type);
      const g = mkEl('g');
      let dpts = dr.points || [];
      if (spec && (spec.pts === 'multi' || (typeof spec.pts === 'number' && spec.pts > 2) || spec.placementPts) && dr.hover) {
        const lastP0 = dpts[dpts.length - 1];
        if (!lastP0 || lastP0.time !== dr.hover.time || Math.abs(lastP0.price - dr.hover.price) > 1e-12) dpts = dpts.concat([dr.hover]);
      }
      renderDrawing(g, { ...toolDefaults(dr.type, { color: toolbarRef.current.color, width: toolbarRef.current.width }), ...dr, points: dpts }, { ...ctxBase, preview: true, rec: { segments: [], boxes: [], points: [] } });
      root.appendChild(g);
      if (spec && spec.pts !== 'free') {
        for (const pt of dr.points || []) {
          const q = px(pt);
          if (q && q.x != null && q.y != null) {
            g.appendChild(mkEl('circle', { cx: q.x, cy: q.y, r: 4.2, fill: '#131722', stroke: DRAWING_DEFAULT_COLOR, 'stroke-width': 1.6 }));
          }
        }
      }
    }

    // Measure tool overlay
    if (measureRef.current) {
      const m = measureRef.current;
      const a = px(m.a);
      const b = px(m.b);
      if (a && b) {
        const up = (m.b.price - m.a.price) >= 0;
        const col = up ? '#05df72' : '#ff637e';
        const g = mkEl('g');
        g.appendChild(mkEl('rect', { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y), fill: col, 'fill-opacity': 0.1, stroke: 'none' }));
        g.appendChild(line(a.x, a.y, b.x, b.y, col, 1.2, '4 3'));
        g.appendChild(line(a.x, a.y - 5, a.x, a.y + 5, col, 1.5));
        g.appendChild(line(b.x, b.y - 5, b.x, b.y + 5, col, 1.5));
        const diff = m.b.price - m.a.price;
        const pct = m.a.price !== 0 ? (diff / m.a.price) * 100 : 0;
        const bars = Math.max(1, Math.round(Math.abs(m.b.time - m.a.time) / barSec()));
        const sign = diff >= 0 ? '+' : '-';
        const txt = `${sign}${fmt(Math.abs(diff))} (${sign}${Math.abs(pct).toFixed(2)}%)  ·  ${bars} bar${bars === 1 ? '' : 's'}`;
        addLabel(g, Math.min(pw - 8, Math.max(90, (a.x + b.x) / 2 + 80)), Math.max(18, Math.min(a.y, b.y) - 14), txt, { color: col, bg: 'rgba(24,24,27,0.94)', align: 'right', size: 10.5, pw, ph });
        root.appendChild(g);
      }
    }

    // Selection handles: hollow circles on the geometry (handlePointsFor),
    // tied to the shape — regression ends, channel corners/midpoints,
    // position levels, rotated-rectangle corners, etc.
    const sel = list.find((d) => d.id === selected);
    if (sel && !sel.hidden && !sel.locked && !toolbarRef.current.locked && visibleOnTimeframe(sel, timeframeMinRef.current)) {
      const handles = handlePointsFor(sel, { ...ctxBase });
      for (const h of handles) {
        root.appendChild(mkEl('circle', {
          cx: h.x, cy: h.y, r: 4.6, fill: '#131722', stroke: DRAWING_DEFAULT_COLOR, 'stroke-width': 1.6,
        }));
      }
    }
  }, [barSec, chartRef, candlesRef, seriesRef, stageRef, svgRef, timeForX, xForTime, yForPrice]);

  paintRef.current = paint;

  // Keep the SVG overlay synced while the chart pans, zooms, resizes or ticks.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const chart = chartRef.current;
      const series = seriesRef.current;
      const stage = stageRef.current;
      if (chart && series && stage) {
        const range = chart.timeScale().getVisibleLogicalRange();
        const pane = chart.paneSize(0);
        const candles = candlesRef.current || [];
        const last = candles[candles.length - 1];
        const yRef = last ? series.priceToCoordinate(last.close) : null;
        const sig = [
          range?.from, range?.to, pane?.width, pane?.height,
          stage.clientWidth, stage.clientHeight, yRef == null ? '' : Math.round(yRef * 10),
          drawTickRef.current, selectedRef.current || '', dragRef.current ? 1 : 0,
          measureRef.current ? `${measureRef.current.a?.price}|${measureRef.current.b?.price}|${measureRef.current.b?.time}` : '',
          draftRef.current ? `${draftRef.current.points?.[1]?.price}|${draftRef.current.points?.[1]?.time}` : '',
          candles.length, last?.time || '', last ? Math.round(last.close * 1e6) : '',
          toolbarRef.current.hidden ? 1 : 0, toolbarRef.current.locked ? 1 : 0,
        ].join('|');
        if (sig !== lastSigRef.current) {
          lastSigRef.current = sig;
          paintRef.current?.();
        }
      }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [chartRef, candlesRef, seriesRef, stageRef]);

  // Switching tools abandons any in-progress draft/measure preview.
  const prevToolRef = useRef(tool);
  useEffect(() => {
    if (prevToolRef.current !== tool) {
      prevToolRef.current = tool;
      if (draftRef.current || measureRef.current) {
        draftRef.current = null; measureRef.current = null; dragRef.current = null; bump();
      }
    }
  }, [tool, bump]);

  // Repaint when visibility/tool/style settings change.
  useEffect(() => { bump(); }, [hidden, locked, tool, color, width, cursorMode, effectiveMagnetMode, stayInDrawing, bump]);

  // ── hit testing ─────────────────────────────────────────────────────────────

  const hitTest = useCallback((x, y) => {
    if (toolbarRef.current.hidden || toolbarRef.current.locked) return null;
    const list = drawingsRef.current || [];
    const selected = selectedRef.current;
    const sel = list.find((d) => d.id === selected);
    if (sel && !sel.hidden && !sel.locked && !toolbarRef.current.locked && visibleOnTimeframe(sel, timeframeMinRef.current)) {
      const ctx = {
        px: (pt) => {
          const hx = xForTime(pt.time); const hy = yForPrice(pt.price);
          return hx == null || hy == null ? null : { x: hx, y: hy };
        },
        candles: candlesRef.current || [], xForTime, yForPrice,
        pw: chartRef.current?.paneSize(0)?.width, ph: chartRef.current?.paneSize(0)?.height,
      };
      const handles = handlePointsFor(sel, ctx);
      for (const h of handles) {
        if (Math.hypot(x - h.x, y - h.y) <= 10) return { id: sel.id, handle: h };
      }
    }
    const geom = geomRef.current;
    const order = geomOrderRef.current && geomOrderRef.current.length ? geomOrderRef.current : list.map((d) => d.id);
    const tol = HIT_TOLERANCE;
    for (let k = order.length - 1; k >= 0; k -= 1) {
      const id = order[k];
      const d = list.find((v) => v.id === id);
      if (!d || d.hidden || !visibleOnTimeframe(d, timeframeMinRef.current)) continue;
      const rec = geom.get(id);
      if (!rec) continue;
      for (const sgm of rec.segments) {
        if (distToSegment(x, y, sgm[0], sgm[1], sgm[2], sgm[3]) <= tol + 2) return { id };
      }
      for (const bx of rec.boxes) {
        if (x >= bx[0] - tol && x <= bx[0] + bx[2] + tol && y >= bx[1] - tol && y <= bx[1] + bx[3] + tol) return { id };
      }
      for (const pt of rec.points) {
        if (Math.hypot(x - pt[0], y - pt[1]) <= tol + 3) return { id };
      }
    }
    return null;
  }, [candlesRef, xForTime, yForPrice]);

  // Screen bounds of a drawing (floating toolbar anchoring).
  const getDrawingBounds = useCallback((id) => {
    const rec = geomRef.current.get(id);
    if (!rec) return null;
    let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
    const eat = (x, y) => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
    };
    rec.segments.forEach((sgm) => { eat(sgm[0], sgm[1]); eat(sgm[2], sgm[3]); });
    rec.boxes.forEach((bx) => { eat(bx[0], bx[1]); eat(bx[0] + bx[2], bx[1] + bx[3]); });
    rec.points.forEach((pt) => eat(pt[0], pt[1]));
    if (!Number.isFinite(minX)) return null;
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }, []);

  // ── editing actions ─────────────────────────────────────────────────────────

  const createDrawing = useCallback((type, points, extra = {}) => {
    if (drawingsRef.current.length >= MAX_DRAWINGS) {
      toolbarRef.current.onToast?.(`Drawing limit reached (${MAX_DRAWINGS} per symbol) — delete some drawings first`);
      return null;
    }
    const { color: col, width: w } = toolbarRef.current;
    const d = {
      id: uid(), type,
      points: normalizeAnchors(type, points),
      ...toolDefaults(type, { color: hexRe.test(col) && col !== DEFAULT_COLOR ? col : undefined, width: w }),
      ...extra,
    };
    commit([...drawingsRef.current, d]);
    select(d.id);
    return d;
  }, [commit, select]);

  const finishDraft = useCallback((endAnchor) => {
    const dr = draftRef.current;
    const spec = dr ? SPEC(dr.type) : null;
    draftRef.current = null;
    dragRef.current = null;
    if (!dr || !spec) return;
    let pts = (dr.points || []).slice();
    if (spec.pts === 'multi' || spec.pts === 'free') {
      while (pts.length >= 2) {
        const l1 = pts[pts.length - 1]; const l0 = pts[pts.length - 2];
        if (l1 && l0 && Math.abs(l1.time - l0.time) <= 1 && Math.abs(l1.price - l0.price) / Math.max(1e-9, Math.abs(l0.price)) < 0.00004) pts.pop();
        else break;
      }
    }
    if (endAnchor) {
      if (dr.type === 'brush' || dr.type === 'highlighter') {
        const last = pts[pts.length - 1];
        if (!last || last.time !== Math.round(endAnchor.time) || last.price !== endAnchor.price) pts.push({ time: Math.round(endAnchor.time), price: endAnchor.price });
      } else if (spec.pts === 2) {
        pts[1] = endAnchor;
      }
    }
    const need = spec.placementPts || spec.pts;
    if (spec.pts === 'free' || spec.pts === 'multi') {
      if (pts.length < 2) { bump(); return; }
    } else if (need === 2) {
      const [a, b0] = pts; const b = b0 || a;
      const same = Math.abs(b.time - a.time) <= 1 && Math.abs(b.price - a.price) / Math.max(1e-9, Math.abs(a.price)) < 0.00002;
      if (same && !spec.editable) { bump(); return; }
      pts = [a, b];
    } else {
      if (pts.length < need) { bump(); return; }
      pts = pts.slice(0, need);
    }
    pts = expandPlacement(dr.type, pts, barSec(), visiblePriceRange());
    if (isDegenerateDrawing(dr.type, pts)) { bump(); return; } // zero-length segment rejected
    let extra;
    if (spec.editable) {
      extra = { text: dr.text != null ? dr.text : defaultTextFor(dr.type) };
    }
    const d = createDrawing(dr.type, pts, extra);
    if (!d) { bump(); return; }
    if (!toolbarRef.current.stayInDrawing) setTool('cursor');
    if ((dr.type === 'text' || dr.type === 'anchoredText') && toolbarRef.current.onOpenSettings) {
      toolbarRef.current.onOpenSettings(d.id); // settings dialog opens on place
    } else if (spec.editable && !spec.noAutoEdit) {
      const last = pts[pts.length - 1];
      const sx = xForTime(last.time); const sy = yForPrice(last.price);
      if (sx != null && sy != null) setTextEditor({ id: d.id, x: sx, y: sy, value: (extra && extra.text) || '' });
    }
    bump();
  }, [barSec, bump, createDrawing, setTextEditor, setTool, visiblePriceRange, xForTime, yForPrice]);

  const openTextAt = useCallback((tool, x, y, anchor) => {
    const d = createDrawing(tool, [anchor], { text: defaultTextFor(tool) });
    if (!d) return;
    if (!toolbarRef.current.stayInDrawing) setTool('cursor');
    if ((tool === 'text' || tool === 'anchoredText') && toolbarRef.current.onOpenSettings) {
      toolbarRef.current.onOpenSettings(d.id);
      return;
    }
    const stage = stageRef.current;
    const rect = stage?.getBoundingClientRect();
    setTextEditor({ id: d.id, x: rect ? x : 0, y: rect ? y : 0, value: defaultTextFor(tool) });
  }, [createDrawing, setTool, stageRef]);

  const commitTextEditor = useCallback((value) => {
    const ed = editorRef.current;
    if (!ed) return;
    const text = String(value || '').trim().slice(0, 240);
    setTextEditor(null);
    const cur = drawingsRef.current.find((d) => d.id === ed.id);
    if (!cur) return;
    const allowEmpty = cur.type === 'image' || cur.type === 'priceLabel' || cur.type === 'priceNote'
      || !!SPEC(cur.type)?.noAutoEdit;
    if (!text && !allowEmpty) {
      select(null);
      commit(drawingsRef.current.filter((d) => d.id !== ed.id));
      return;
    }
    if (cur.text === text) return;
    commit(drawingsRef.current.map((d) => (d.id === ed.id ? { ...d, text } : d)));
  }, [commit, select]);

  const cancelTextEditor = useCallback(() => {
    setTextEditor(null);
  }, []);

  // ── pointer + keyboard handlers ─────────────────────────────────────────────

  const onDown = useCallback((event) => {
    if (event.button != null && event.button !== 0) return;
    const target = event.target;
    if (target && typeof target.closest === 'function'
      && target.closest('.term-level-row, .term-chart-position, .sc-text-editor, button, input, textarea, select, a, .sc-loading')) return;
    const chart = chartRef.current;
    const series = seriesRef.current;
    if (!chart || !series) return;
    const local = localXY(event);
    const pane = chart.paneSize(0);
    const pw = pane?.width || 0; const ph = pane?.height || 0;
    if (local.x < 0 || local.x > pw || local.y < 0 || local.y > ph) return;
    if (!storeReadyRef.current) return; // drawing before load would overwrite server drawings
    const { tool: rawTool, hidden: isHidden, locked: isLocked, cursorMode: curMode } = toolbarRef.current;
    const currentTool = isCursorTool(rawTool) ? 'cursor' : rawTool;

    // A new click dismisses a previous measure readout.
    if (measureRef.current && currentTool !== 'measure') { measureRef.current = null; bump(); }

    if (currentTool === 'cursor') {
      if (isHidden || isLocked) return;
      const hit = hitTest(local.x, local.y);
      if (curMode === 'eraser') {
        const hitD = hit ? drawingsRef.current.find((x) => x.id === hit.id) : null;
        if (hit && hitD && !hitD.locked) {
          event.preventDefault();
          event.stopPropagation();
          select(null);
          commit(drawingsRef.current.filter((x) => x.id !== hit.id));
        }
        return;
      }
      if (!hit) {
        if (selectedRef.current) select(null);
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const d = drawingsRef.current.find((x) => x.id === hit.id);
      if (!d) return;
      const spec = SPEC(d.type);
      // Double-click an editable drawing (text, note, callout, table, image …) to edit it.
      if (event.detail >= 2 && spec && spec.editable) {
        const last = d.points[d.points.length - 1];
        const ex = xForTime(last.time); const ey = yForPrice(last.price);
        if (ex != null && ey != null) setTextEditor({ id: d.id, x: ex, y: ey, value: d.text || '' });
        select(d.id);
        return;
      }
      // "+ Add text" affordance: clicking the centre pill of an already
      // selected channel/segment opens its text editor.
      const spec0 = SPEC(d.type);
      if (selectedRef.current === d.id && spec0?.editable && spec0?.noAutoEdit && !hit.handle) {
        const xs = d.points.map((pt) => xForTime(pt.time)).filter((v) => v != null);
        const ys = d.points.map((pt) => yForPrice(pt.price)).filter((v) => v != null);
        if (xs.length && ys.length) {
          const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
          const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
          if (Math.abs(local.x - cx) < 48 && Math.abs(local.y - (cy - 16)) < 13) {
            setTextEditor({ id: d.id, x: cx, y: cy, value: d.text || '' });
            return;
          }
        }
      }
      select(d.id);
      if (d.locked) { bump(); return; } // selectable for toolbar/unlock, never draggable
      const anchor = pixelToAnchor(local.x, local.y);
      dragRef.current = {
        mode: hit.handle ? 'handle' : 'move',
        id: d.id, handle: hit.handle || null,
        startX: local.x, startY: local.y,
        startAnchor: anchor ? { ...anchor } : null,
        startPrice: anchor ? anchor.price : 0,
        orig: clonePoints(d.points),
        before: JSON.stringify(drawingsRef.current),
        moved: false,
      };
      setDragging(true);
      bump();
      return;
    }

    // Any active drawing/measure tool captures the gesture away from the chart's panning.
    event.preventDefault();
    event.stopPropagation();
    const anchor = pixelToAnchor(local.x, local.y);
    if (!anchor) return;
    const snapped = snapAnchor(anchor, local.y);

    if (currentTool === 'measure') {
      measureRef.current = { a: snapped, b: snapped };
      dragRef.current = { mode: 'measure', startX: local.x, startY: local.y, moved: false };
      bump();
      return;
    }

    const spec = SPEC(currentTool);
    if (!spec) return;
    const maxPts = spec.pts;

    // Unlimited polyline/path/anyWaves/ghostFeed: click to add points, double-click or Enter to finish.
    if (maxPts === 'multi') {
      if (draftRef.current && draftRef.current.type === currentTool) {
        const dr = draftRef.current;
        if (event.detail >= 2) {
          if (dr.points.length >= 2) finishDraft(null);
          return; // keep an incomplete draft instead of discarding it
        }
        const last = dr.points[dr.points.length - 1];
        if (last && last.time === snapped.time && Math.abs(last.price - snapped.price) < 1e-12) return;
        dr.points.push(snapped);
        dr.hover = snapped;
        bump();
        return;
      }
      draftRef.current = { type: currentTool, points: [snapped], awaitingSecond: true, hover: snapped };
      dragRef.current = null;
      bump();
      return;
    }

    // Sequential multi-anchor tools (3+ placement anchors). Altrady
    // gesture: click-click with live preview (press-drag from the first
    // anchor to the second also works), Esc cancels.
    const placementPts = spec.placementPts || maxPts;
    if (typeof placementPts === 'number' && placementPts > 2) {
      if (draftRef.current && draftRef.current.type === currentTool) {
        const dr = draftRef.current;
        if (event.detail >= 2) return; // never discard an unfinished draft
        const last = dr.points[dr.points.length - 1];
        if (last && last.time === snapped.time && Math.abs(last.price - snapped.price) < 1e-12) return;
        dr.points.push(snapped);
        dr.hover = snapped;
        if (dr.points.length >= placementPts) finishDraft(null);
        else bump();
        return;
      }
      draftRef.current = { type: currentTool, points: [snapped], awaitingSecond: true, hover: snapped };
      dragRef.current = { mode: 'multiDraft', startX: local.x, startY: local.y, moved: false };
      bump();
      return;
    }

    if (maxPts === 1 || spec.placementPts === 1) {
      if (spec.editable && maxPts === 1) {
        openTextAt(currentTool, local.x, local.y, snapped);
      } else {
        const glyph = currentTool === 'emoji' ? (toolbarRef.current.emojiGlyph || spec.defaultText) : spec.defaultText;
        createDrawing(currentTool, expandPlacement(currentTool, [snapped], barSec(), visiblePriceRange()),
          glyph ? { text: glyph } : {});
        if (!toolbarRef.current.stayInDrawing) setTool('cursor');
      }
      bump();
      return;
    }

    if (maxPts === 'free') {
      draftRef.current = { type: currentTool, points: [snapped] };
      dragRef.current = { mode: 'draft', startX: local.x, startY: local.y, moved: false };
      bump();
      return;
    }

    if (maxPts === 2) {
      if (draftRef.current?.awaitingSecond && draftRef.current.type === currentTool) {
        finishDraft(snapped);
        return;
      }
      draftRef.current = { type: currentTool, points: [snapped, snapped], awaitingSecond: false };
      dragRef.current = { mode: 'draft', startX: local.x, startY: local.y, moved: false };
      bump();
    }
  }, [barSec, bump, chartRef, commit, createDrawing, finishDraft, hitTest, localXY, openTextAt, pixelToAnchor, select, seriesRef, setTool, snapAnchor, visiblePriceRange, xForTime, yForPrice]);

  const onMove = useCallback((event) => {
    const drag = dragRef.current;
    const chart = chartRef.current;
    if (!chart) return;
    const local = localXY(event);
    const pane = chart.paneSize(0);
    const pw = pane?.width || 0; const ph = pane?.height || 0;
    const x = Math.max(0, Math.min(pw, local.x));
    const y = Math.max(0, Math.min(ph, local.y));
    if (!drag) {
      // Position pills show on hover: track hovered drawing (cursor tools).
      if (!draftRef.current) {
        const hit = hitTest(x, y);
        const hd = hit ? drawingsRef.current.find((d) => d.id === hit.id) : null;
        const hid = hd && (hd.type === 'longPosition' || hd.type === 'shortPosition') ? hd.id : null;
        if (hid !== hoveredRef.current) { hoveredRef.current = hid; bump(); }
      }
      // Hover preview for click-click placement (every tool, incl. 2-point).
      const dr = draftRef.current;
      if (dr && dr.awaitingSecond) {
        const anchor = pixelToAnchor(x, y);
        if (anchor) {
          const snapped = snapAnchor(anchor, y);
          const spec = SPEC(dr.type);
          if (spec && spec.pts === 2 && !spec.placementPts) {
            const cur = dr.points[1];
            if (!cur || cur.time !== snapped.time || cur.price !== snapped.price) {
              dr.points[1] = snapped; bump();
            }
          } else {
            const hv = dr.hover;
            if (!hv || hv.time !== snapped.time || hv.price !== snapped.price) { dr.hover = snapped; bump(); }
          }
        }
      }
      return;
    }
    if (Math.abs(x - drag.startX) > 2 || Math.abs(y - drag.startY) > 2) drag.moved = true;
    const anchor = pixelToAnchor(x, y);
    if (!anchor) return;
    const snapped = snapAnchor(anchor, y);

    if (drag.mode === 'multiDraft') {
      const dr = draftRef.current;
      if (dr) {
        const hv = dr.hover;
        if (!hv || hv.time !== snapped.time || hv.price !== snapped.price) { dr.hover = snapped; bump(); }
      }
      return;
    }
    if (drag.mode === 'draft') {
      if (draftRef.current) {
        const spec = SPEC(draftRef.current.type);
        if (spec && spec.pts === 'free') {
          const bpts = draftRef.current.points;
          const last = bpts[bpts.length - 1];
          const lx = last ? xForTime(last.time) : null;
          const ly = last ? yForPrice(last.price) : null;
          if (bpts.length < 1500 && (lx == null || ly == null || Math.hypot(lx - x, ly - y) >= 2.5)) {
            bpts.push(snapped);
            bump();
          }
          return;
        }
        const changed = draftRef.current.points?.[1]?.time !== snapped.time || draftRef.current.points?.[1]?.price !== snapped.price;
        if (changed) { draftRef.current.points[1] = snapped; bump(); }
      }
      return;
    }
    if (drag.mode === 'measure') {
      if (measureRef.current) { measureRef.current.b = snapped; bump(); }
      return;
    }
    if (!drag.moved) return; // click-select jitter must not shift the drawing
    const idx = drawingsRef.current.findIndex((d) => d.id === drag.id);
    if (idx < 0) return;
    const d = drawingsRef.current[idx];
    const orig = drag.orig;
    const dTime = drag.startAnchor ? snapped.time - drag.startAnchor.time : 0;
    const dPrice = drag.startAnchor ? snapped.price - drag.startAnchor.price : 0;
    const shifted = (pt, k = 1) => ({ time: Math.round(pt.time + dTime * k), price: pt.price + dPrice * k });

    if (drag.mode === 'handle' && drag.handle) {
      const h = drag.handle;
      const pts = orig.map((pt) => ({ ...pt }));
      if (h.kind === 'anchor') {
        const i = Math.max(0, Math.min(pts.length - 1, h.index));
        if (['hline', 'horizontalRayLine', 'priceLine', 'priceLabel'].includes(d.type)) {
          pts[0] = { time: orig[0].time, price: snapped.price };
        } else if (d.type === 'vline') {
          pts[0] = { time: snapped.time, price: orig[0].price };
        } else if (d.type === 'horizontalSegment') {
          if (i === 0) { pts[0] = snapped; pts[1] = { time: orig[1].time, price: snapped.price }; }
          else pts[1] = { time: snapped.time, price: orig[0].price };
        } else if (d.type === 'verticalSegment' || d.type === 'verticalRayLine') {
          if (i === 0) { pts[0] = snapped; pts[1] = { time: snapped.time, price: orig[1].price }; }
          else pts[1] = { time: orig[0].time, price: snapped.price };
        } else if (d.type === 'timeCycles' && i === 1) {
          pts[1] = { time: snapped.time, price: orig[0].price };
        } else {
          pts[i] = snapped;
        }
      } else if (h.kind === 'channelCorner') {
        if (h.corner === 'a') pts[0] = snapped;
        else if (h.corner === 'b') pts[1] = snapped;
        else pts[2] = shifted(orig[2]); // far corners resize the width
      } else if (h.kind === 'channelMid') {
        if (h.edge === 'base') { pts[0] = shifted(orig[0]); pts[1] = shifted(orig[1]); }
        else if (h.edge === 'far') pts[2] = shifted(orig[2]);
        else pts[2] = shifted(orig[2], 2); // midline: width moves twice as far
      } else if (h.kind === 'flatLevel') {
        pts[2] = { time: orig[2].time, price: snapped.price };
      } else if (h.kind === 'regressionEnd') {
        const candle = candleAtTime(candlesRef.current || [], snapped.time);
        pts[h.index] = { time: candle ? candle.time : snapped.time, price: orig[h.index].price };
      } else if (h.kind === 'position') {
        // Delta-based: a handle clamped to the pane edge (level off-screen)
        // must move the level by the drag delta, not snap it to the edge.
        const dT = drag.startAnchor ? snapped.time - drag.startAnchor.time : 0;
        const dP = drag.startAnchor ? snapped.price - drag.startAnchor.price : 0;
        pts[h.index] = h.index === 0
          ? { time: Math.round(orig[0].time + dT), price: orig[0].price + dP }
          : { time: Math.max(orig[0].time, Math.round(orig[h.index].time + dT)), price: orig[h.index].price + dP };
      } else if (h.kind === 'arcEnd') {
        pts[2] = snapped; // angle only; radius comes from the second anchor
      } else if (h.kind === 'vwapAnchor') {
        const candle = candleAtTime(candlesRef.current || [], snapped.time);
        pts[0] = { time: candle ? candle.time : snapped.time, price: orig[0].price };
      } else if (h.kind === 'gannFixed' || h.kind === 'rectCorner' || h.kind === 'rotated') {
        // Pixel-space reshape, converted back to anchors.
        const pxOf = (pt) => {
          const hx = xForTime(pt.time); const hy = yForPrice(pt.price);
          return hx == null || hy == null ? null : { x: hx, y: hy };
        };
        const A = orig.map(pxOf);
        if (A.every(Boolean)) {
          const dxPx = x - drag.startX; const dyPx = y - drag.startY;
          if (h.kind === 'gannFixed') {
            // P1/P2 handles sit exactly on their anchors: dragging P2
            // reshapes (scale/orientation), dragging P1 moves the anchor
            // corner. Body drag moves both rigidly (move mode below).
            const i = h.index === 1 ? 1 : 0;
            pts[i] = snapped;
          } else if (h.kind === 'rectCorner') {
            let x1 = Math.min(A[0].x, A[1].x); let x2 = Math.max(A[0].x, A[1].x);
            let y1 = Math.min(A[0].y, A[1].y); let y2 = Math.max(A[0].y, A[1].y);
            if (h.corner.includes('l')) x1 += dxPx;
            if (h.corner.includes('r')) x2 += dxPx;
            if (h.corner.startsWith('t')) y1 += dyPx;
            if (h.corner.startsWith('b')) y2 += dyPx;
            const pa = pixelToAnchor(x1, y1); const pb = pixelToAnchor(x2, y2);
            if (pa && pb) { pts[0] = pa; pts[1] = pb; }
          } else {
            const { corners, normal, edgeDir, width } = rotatedRectCorners(A[0], A[1], A[2]);
            let aPx = { ...A[0] }; let bPx = { ...A[1] }; let wNew = width;
            const along = dxPx * edgeDir.x + dyPx * edgeDir.y;
            const across = dxPx * normal.x + dyPx * normal.y;
            if (h.corner === 0) aPx = { x: A[0].x + dxPx, y: A[0].y + dyPx };
            else if (h.corner === 1) bPx = { x: A[1].x + dxPx, y: A[1].y + dyPx };
            else if (h.corner === 2) {
              bPx = { x: A[1].x + edgeDir.x * along, y: A[1].y + edgeDir.y * along };
              wNew = width + across;
            } else if (h.corner === 3) {
              aPx = { x: A[0].x + edgeDir.x * along, y: A[0].y + edgeDir.y * along };
              wNew = width + across;
            } else { wNew = width + across; }
            void corners;
            const cPx = { x: aPx.x + normal.x * wNew, y: aPx.y + normal.y * wNew };
            const pa = pixelToAnchor(aPx.x, aPx.y);
            const pb = pixelToAnchor(bPx.x, bPx.y);
            const pc = pixelToAnchor(cPx.x, cPx.y);
            if (pa && pb && pc) { pts[0] = pa; pts[1] = pb; pts[2] = pc; }
          }
        }
      }
      d.points = pts;
    } else if (drag.mode === 'move') {
      // Body move: no magnet (it made drawings jump), log-scale aware.
      const dx = x - drag.startX;
      let logMode = false;
      try { logMode = chart.priceScale('right').options().mode === 1; } catch { logMode = false; }
      const ratio = logMode && drag.startPrice > 0 && anchor.price > 0 ? anchor.price / drag.startPrice : null;
      const dyPrice = anchor.price - drag.startPrice;
      d.points = orig.map((pt) => {
        const ox = xForTime(pt.time);
        let newTime = pt.time;
        if (ox != null) { const tt = timeForX(ox + dx); if (tt != null) newTime = Math.round(tt); }
        return { time: newTime, price: ratio ? pt.price * ratio : pt.price + dyPrice };
      });
    }
    bump();
  }, [bump, candlesRef, chartRef, localXY, pixelToAnchor, snapAnchor, timeForX, xForTime, yForPrice]);

  const onUp = useCallback((event) => {
    const drag = dragRef.current;
    if (!drag) return;
    const local = localXY(event);
    const chart = chartRef.current;
    let snapped = null;
    if (chart) {
      const pane = chart.paneSize(0);
      const x = Math.max(0, Math.min(pane?.width || 0, local.x));
      const y = Math.max(0, Math.min(pane?.height || 0, local.y));
      const anchor = pixelToAnchor(x, y);
      if (anchor) snapped = snapAnchor(anchor, y);
    }
    dragRef.current = null;

    if (drag.mode === 'multiDraft') {
      const dr = draftRef.current;
      if (dr && drag.moved && snapped) {
        const p0 = dr.points[0];
        if (dr.points.length === 1 && p0 && (p0.time !== snapped.time || Math.abs(p0.price - snapped.price) > 1e-12)) {
          dr.points.push(snapped);
          dr.hover = snapped;
          dr.awaitingSecond = true;
        }
      }
      bump();
      return;
    }
    if (drag.mode === 'draft') {
      const spec = draftRef.current ? SPEC(draftRef.current.type) : null;
      if (spec && spec.pts === 'free') {
        if (snapped) {
          const bpts = draftRef.current.points;
          const last = bpts[bpts.length - 1];
          if (bpts.length < 1500 && (!last || last.time !== snapped.time || last.price !== snapped.price)) bpts.push(snapped);
        }
        if (draftRef.current?.points?.length >= 2) finishDraft(null);
        else { draftRef.current = null; dragRef.current = null; bump(); }
        return;
      }
      if (drag.moved && snapped) {
        finishDraft(snapped);
      } else if (draftRef.current) {
        draftRef.current.awaitingSecond = true; // waiting for the second click
      }
      bump();
      return;
    }
    if (drag.mode === 'measure') {
      if (measureRef.current && snapped) measureRef.current.b = snapped;
      if (!toolbarRef.current.stayInDrawing) setTool('cursor');
      bump();
      return;
    }
    // move / handle
    setDragging(false);
    if (!drag.moved) { bump(); return; }
    const idx = drawingsRef.current.findIndex((d) => d.id === drag.id);
    if (idx >= 0) {
      const d = drawingsRef.current[idx];
      if (d.points && d.points[0]) d.points[0].time = Math.round(d.points[0].time);
    }
    undoStackRef.current.push(drag.before);
    if (undoStackRef.current.length > 60) undoStackRef.current.shift();
    redoStackRef.current = [];
    syncHistoryFlags();
    const snapshot = drawingsRef.current.map((d) => ({ ...d, points: clonePoints(d.points) }));
    setList(snapshot);
    queueSave(snapshot);
    bump();
  }, [bump, chartRef, finishDraft, localXY, pixelToAnchor, queueSave, setList, setTool, snapAnchor, syncHistoryFlags]);

  const onDblClick = useCallback((event) => {
    const target = event.target;
    if (target && typeof target.closest === 'function'
      && target.closest('.term-level-row, .term-chart-position, .sc-text-editor, button, input, textarea, select, a, .sc-loading')) return;
    const chart = chartRef.current;
    if (!chart) return;
    const local = localXY(event);
    const pane = chart.paneSize(0);
    const pw = pane?.width || 0; const ph = pane?.height || 0;
    if (local.x < 0 || local.x > pw || local.y < 0 || local.y > ph) return;
    const dr = draftRef.current;
    if (dr && SPEC(dr.type)?.pts === 'multi') {
      event.preventDefault();
      if ((dr.points || []).length >= 2) finishDraft(null);
      else { draftRef.current = null; bump(); }
      return;
    }
    const { hidden: isHidden, locked: isLocked } = toolbarRef.current;
    if (isHidden || isLocked) return;
    const hit = hitTest(local.x, local.y);
    if (!hit) return;
    const d = drawingsRef.current.find((x) => x.id === hit.id);
    if (!d) return;
    const spec = SPEC(d.type);
    if (!spec || !spec.editable) return;
    event.preventDefault();
    event.stopPropagation();
    select(d.id);
    if (d.locked) return;
    const last = d.points[d.points.length - 1];
    const ex = xForTime(last.time); const ey = yForPrice(last.price);
    if (ex != null && ey != null) setTextEditor({ id: d.id, x: ex, y: ey, value: d.text || '' });
  }, [bump, chartRef, finishDraft, hitTest, localXY, select, xForTime, yForPrice]);

  logicRef.current = { onDown, onMove, onUp, onDblClick };

  // Register pointer listeners: pointerdown fires in the capture phase on the
  // chart stage so drawing tools can take the gesture before the chart pans.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;
    const down = (e) => logicRef.current.onDown(e);
    const move = (e) => logicRef.current.onMove(e);
    const up = (e) => logicRef.current.onUp(e);
    const dbl = (e) => logicRef.current.onDblClick(e);
    stage.addEventListener('pointerdown', down, true);
    stage.addEventListener('dblclick', dbl);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      stage.removeEventListener('pointerdown', down, true);
      stage.removeEventListener('dblclick', dbl);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  }, [stageRef, storeReady]);

  // Keyboard: Escape cancels / returns to cursor, Delete removes selection,
  // Ctrl/Cmd+Z undoes, Ctrl/Cmd+Shift+Z / Ctrl+Y redoes.
  useEffect(() => {
    const onKeyUp = (event) => { if (event.key === 'Control') tempMagnetRef.current = false; };
    const onKey = (event) => {
      if (event.key === 'Control') tempMagnetRef.current = true;
      const t = event.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      const key = event.key;
      if (dragRef.current && (key === 'Delete' || key === 'Backspace'
        || ((event.ctrlKey || event.metaKey) && ['z', 'y'].includes(key.toLowerCase())))) return;
      if (key === 'Enter' && draftRef.current && TOOL_SPECS[draftRef.current.type]?.pts === 'multi') {
        event.preventDefault();
        if ((draftRef.current.points || []).length >= 2) finishDraft(null);
        else { draftRef.current = null; bump(); }
        return;
      }
      const dialogOpen = typeof document !== 'undefined'
        && !!document.querySelector('.sc-dialog-backdrop, .sc-ind-modal, .sc-settings-modal');
      if (key === 'Escape') {
        if (dialogOpen) return; // dialog's own Esc handler closes it
        if (draftRef.current) { draftRef.current = null; dragRef.current = null; bump(); return; }
        if (measureRef.current) { measureRef.current = null; bump(); return; }
        if (toolbarRef.current.tool !== 'cursor'
          || (toolbarRef.current.cursorMode && toolbarRef.current.cursorMode !== 'cross')) {
          setTool('cursor'); return;
        }
        if (selectedRef.current) select(null);
        return;
      }
      if (dialogOpen) return; // no Delete/undo/tool shortcuts behind a dialog
      if ((key === 'Delete' || key === 'Backspace') && selectedRef.current && !toolbarRef.current.locked && !toolbarRef.current.hidden) {
        const selD = drawingsRef.current.find((d) => d.id === selectedRef.current);
        if (selD?.locked) return; // locked: unlock first (toolbar still reachable)
        event.preventDefault();
        deleteSelected();
        return;
      }
      const mod = event.ctrlKey || event.metaKey;
      if (mod && key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) redo(); else undo();
        return;
      }
      if (mod && key.toLowerCase() === 'y') {
        event.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [bump, deleteSelected, finishDraft, redo, select, setTool, undo]);

  return {
    drawings,
    selectedId,
    select,
    count: drawings.length,
    canUndo,
    canRedo,
    undo,
    redo,
    deleteSelected,
    deleteDrawing,
    cloneDrawing,
    copyDrawing,
    bulkUpdateDrawings,
    deleteManyDrawings,
    clearAll,
    applyStyleToSelected,
    updateDrawing,
    replaceDrawing,
    bringToFront,
    hitTestAt: hitTest,
    getDrawingBounds,
    openTextEditor: (id) => {
      const d = drawingsRef.current.find((v) => v.id === id);
      if (!d) return;
      const last = d.points[d.points.length - 1];
      const ex = xForTime(last.time); const ey = yForPrice(last.price);
      if (ex != null && ey != null) setTextEditor({ id: d.id, x: ex, y: ey, value: d.text || '' });
    },
    syncState,
    retrySave: () => { if (pendingSaveRef.current) flushPendingSave(); },
    storeReady,
    dragging,
    textEditor,
    setTextEditorValue: (value) => setTextEditor((ed) => (ed ? { ...ed, value } : ed)),
    commitTextEditor,
    cancelTextEditor,
  };
}
