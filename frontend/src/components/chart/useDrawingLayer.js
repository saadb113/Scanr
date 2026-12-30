// Drawing engine for the Scanr chart module.
//
// Owns the chart's drawing objects (trend lines, rays, horizontal/vertical
// lines, rectangles, Fibonacci retracements, text labels, measure tool),
// undo/redo, selection, pointer interaction and persistence to /api/drawings
// (per user, per symbol, per timeframe). Rendering is an SVG overlay synced to
// the lightweight-charts pane through a lightweight rAF signature loop.

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, API_BASE } from '../../api/client';
import { classifyDrawing, wrapLegacy, magnetSnap, barsBetween, annotationScale, isAllowedImageSrc, MAX_DRAWINGS_CLIENT } from './chartLogic';
import { TOOL_SPECS, DRAW_TOOL_IDS, isCursorTool, defaultTextFor, renderDrawing } from './drawingTemplates';

export { DRAW_TOOL_IDS };

const SVG_NS = 'http://www.w3.org/2000/svg';
const DEFAULT_COLOR = '#155dfc';
const HIT_TOLERANCE = 7;
const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];

const hexRe = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const uid = () => `d_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
const clonePoints = (pts) => (pts || []).map((p) => ({ time: p.time, price: p.price }));

// Old Scanr drawing ids → Altrady catalogue ids (kept for saved drawings).
const SPEC = (type) => TOOL_SPECS[type] || null;

const KNOWN_TYPES = new Set(Object.keys(TOOL_SPECS));
function normalizeDrawing(raw) {
  if (!raw || typeof raw !== 'object') return null;
  // Legacy/unknown formats are preserved verbatim, never dropped [CHART-06].
  if (classifyDrawing(raw, KNOWN_TYPES) === 'legacy') return wrapLegacy(raw);
  const type = String(raw.type || '');
  const spec = SPEC(type);
  if (!spec || spec.pts === 0) return wrapLegacy(raw);
  const pts = (Array.isArray(raw.points) ? raw.points : [])
    .map((p) => ({ time: Number(p?.time), price: Number(p?.price) }))
    .filter((p) => Number.isFinite(p.time) && Number.isFinite(p.price));
  let points;
  if (spec.pts === 'free' || spec.pts === 'multi') {
    if (pts.length < (spec.pts === 'free' ? 1 : 2)) return null;
    points = pts.slice(0, spec.pts === 'free' ? 1500 : 400);
  } else {
    if (pts.length < spec.pts) return null;
    points = pts.slice(0, spec.pts);
  }
  const out = {
    id: String(raw.id || uid()).slice(0, 48),
    type,
    points,
    color: hexRe.test(String(raw.color || '')) ? raw.color : DEFAULT_COLOR,
    width: Math.max(1, Math.min(4, Math.round(Number(raw.width) || 1))),
  };
  if (spec.editable || raw.text != null) out.text = String(raw.text ?? '').slice(0, 500);
  if (type === 'image' && out.text && !isAllowedImageSrc(out.text.trim())) out.text = ''; // external blocked [CHART-17]
  if (Number.isFinite(Number(raw.createdAt))) out.createdAt = Number(raw.createdAt);
  if (['solid', 'dashed', 'dotted'].includes(raw.lineStyle)) out.lineStyle = raw.lineStyle;
  if (hexRe.test(String(raw.textColor || ''))) out.textColor = raw.textColor;
  if (Number.isFinite(Number(raw.fontSize))) out.fontSize = Math.max(9, Math.min(32, Math.round(Number(raw.fontSize))));
  return out;
}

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

function formatTimeShort(time, intraday, tzMode = 'utc') {
  try {
    const d = new Date(time * 1000);
    const tz = tzMode === 'utc' ? { timeZone: 'UTC' } : {};
    return intraday
      ? d.toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', ...tz })
      : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', ...tz });
  } catch { return ''; }
}

export default function useDrawingLayer({
  stageRef, svgRef, chartRef, seriesRef, candlesRef,
  symbol, timeframe, timeframeMinutes = 5,
  exchange = 'binance', category = 'linear', testnet = false,
  instanceId = 'chart', logScale = false, tickSize = 0, tzMode = 'utc',
  tool, setTool, color, width, hidden, locked, magnet, cursorMode = 'cross',
  formatPrice,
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
  const undoStackRef = useRef([]);
  const redoStackRef = useRef([]);
  const toolbarRef = useRef({ tool, color, width, hidden, locked, magnet, cursorMode });
  toolbarRef.current = { tool, color, width, hidden, locked, magnet, cursorMode };
  const formatPriceRef = useRef(formatPrice);
  formatPriceRef.current = formatPrice;
  const timeframeMinRef = useRef(timeframeMinutes);
  timeframeMinRef.current = timeframeMinutes;
  const propsRef = useRef({ symbol, timeframe, exchange, category, testnet });
  propsRef.current = { symbol, timeframe, exchange, category, testnet };
  const storeReadyRef = useRef(false);
  storeReadyRef.current = storeReady;

  const allDrawingsRef = useRef({});
  const pendingSaveRef = useRef(null); // { symbol, timeframe, list }
  const saveTimerRef = useRef(null);
  const saveSeqRef = useRef(0);
  const saveInFlightRef = useRef(false);
  const flushRef = useRef(null);
  const versionsRef = useRef({}); // "sym|tf" -> server version [CHART-05]
  const loadErrorRef = useRef(false);
  const undoByKeyRef = useRef(new Map()); // preserve undo per key [CHART-16]
  const saveQueueRef = useRef(new Map()); // per-key serialized queue [CHART-17]
  const activeRef = useRef(false);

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
    const { symbol: sym, timeframe: tf } = propsRef.current;
    undoByKeyRef.current.set(`${sym}|${tf}`, { undo: undoStackRef.current, redo: redoStackRef.current });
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

  const venueBody = () => {
    const { exchange: ex, category: cat, testnet: tn } = propsRef.current;
    return { exchange: ex, category: cat, testnet: !!tn };
  };

  // Serialized per-key save queue with version + retry [CHART-05/17].
  // Cache is updated only on success; failures stay visibly unsaved.
  const flushPendingSave = useCallback(() => {
    if (saveTimerRef.current) { clearTimeout(saveTimerRef.current); saveTimerRef.current = null; }
    if (loadErrorRef.current) { setSyncState('error'); return; } // never overwrite unknown server state [CHART-03]
    const pending = pendingSaveRef.current;
    if (!pending) return;
    const key = `${pending.symbol}|${pending.timeframe}`;
    if (saveQueueRef.current.get(key)) return; // in-flight; will re-flush on settle
    pendingSaveRef.current = null;
    saveQueueRef.current.set(key, true);
    saveInFlightRef.current = true;
    const { symbol: sym, timeframe: tf, list } = pending;
    const seq = ++saveSeqRef.current;
    const baseVersion = versionsRef.current[key] || 0;
    setSyncState('saving');
    const attempt = (tries) => api.post(
      `/api/drawings/${encodeURIComponent(sym)}/${encodeURIComponent(tf)}`,
      { objs: list.slice(0, MAX_DRAWINGS_CLIENT), baseVersion, ...venueBody() },
    ).then((res) => {
      if (Number.isFinite(Number(res?.version))) versionsRef.current[key] = Number(res.version);
      const nextAll = { ...(allDrawingsRef.current || {}) };
      nextAll[sym] = { ...(nextAll[sym] || {}), [tf]: { objs: list, version: versionsRef.current[key] } };
      allDrawingsRef.current = nextAll;
      if (seq === saveSeqRef.current && !pendingSaveRef.current) setSyncState('saved');
    }).catch(async (err) => {
      if (err?.status === 409 && err?.data) {
        // Merge: server-only drawings kept, local wins on same id; retry once.
        versionsRef.current[key] = Number(err.data.version) || 0;
        const serverObjs = Array.isArray(err.data.objs) ? err.data.objs : [];
        const localIds = new Set(list.map((d) => d.id));
        const merged = [...serverObjs.filter((d) => !localIds.has(d.id)), ...list].slice(0, MAX_DRAWINGS_CLIENT);
        pendingSaveRef.current = { symbol: sym, timeframe: tf, list: merged };
        if (propsRef.current.symbol === sym && propsRef.current.timeframe === tf) setList(merged.map(normalizeDrawing).filter(Boolean));
        return;
      }
      if (tries < 2) { await new Promise((r) => setTimeout(r, 600 * (tries + 1))); return attempt(tries + 1); }
      // Keep the edit pending + visible error; do not pretend it saved.
      if (!pendingSaveRef.current) pendingSaveRef.current = pending;
      if (seq === saveSeqRef.current) setSyncState('error');
      return undefined;
    }).finally(() => {
      saveQueueRef.current.delete(key);
      saveInFlightRef.current = saveQueueRef.current.size > 0;
      if (pendingSaveRef.current && pendingSaveRef.current !== pending) flushRef.current?.();
    });
    attempt(0);
  }, [setList]);
  flushRef.current = flushPendingSave;

  const queueSave = useCallback((list) => {
    const { symbol: sym, timeframe: tf } = propsRef.current;
    pendingSaveRef.current = { symbol: sym, timeframe: tf, list: list.slice(0, MAX_DRAWINGS_CLIENT) };
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    setSyncState(loadErrorRef.current ? 'error' : 'saving');
    saveTimerRef.current = setTimeout(flushPendingSave, 380);
  }, [flushPendingSave]);

  const loadStore = useCallback(() => {
    const { exchange: ex, category: cat, testnet: tn } = propsRef.current;
    const q = `?exchange=${encodeURIComponent(ex)}&category=${encodeURIComponent(cat)}&testnet=${tn ? '1' : ''}`;
    return api.get(`/api/drawings${q}`)
      .then((data) => {
        allDrawingsRef.current = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
        loadErrorRef.current = false;
        setStoreReady(true);
        setSyncState('idle');
        if (pendingSaveRef.current) flushRef.current?.();
      })
      .catch(() => {
        // Load failure: saving stays disabled, local edits unsaved [CHART-03].
        loadErrorRef.current = true;
        setSyncState('error');
      });
  }, []);
  useEffect(() => { loadStore(); }, [loadStore, exchange, category, testnet]);

  // Load drawings when the symbol/timeframe (or first store fetch) changes.
  useEffect(() => {
    if (!storeReady) return;
    flushPendingSave();
    const key = { symbol: propsRef.current.symbol, timeframe: propsRef.current.timeframe };
    const entry = allDrawingsRef.current?.[key.symbol]?.[key.timeframe];
    const rawList = Array.isArray(entry) ? entry : (entry?.objs || []);
    versionsRef.current[`${key.symbol}|${key.timeframe}`] = Array.isArray(entry) ? 0 : (Number(entry?.version) || 0);
    const list = rawList.map(normalizeDrawing).filter(Boolean);
    const legacyCount = list.filter((d) => d.legacy).length;
    if (legacyCount) console.info(`[chart] preserved ${legacyCount} legacy drawing(s) for ${key.symbol} ${key.timeframe}`);
    setList(list);
    select(null);
    // Preserve undo/redo per symbol/timeframe instead of resetting [CHART-16].
    const saved = undoByKeyRef.current.get(`${key.symbol}|${key.timeframe}`) || { undo: [], redo: [] };
    undoStackRef.current = saved.undo;
    redoStackRef.current = saved.redo;
    syncHistoryFlags();
    draftRef.current = null;
    measureRef.current = null;
    dragRef.current = null;
    setTextEditor(null);
    setSyncState(loadErrorRef.current ? 'error' : 'idle');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeReady, symbol, timeframe]);

  // Flush pending save on unmount with keepalive, ordered after in-flight
  // via the anticipated version [CHART-17].
  useEffect(() => () => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    const pending = pendingSaveRef.current;
    if (pending && !loadErrorRef.current) {
      pendingSaveRef.current = null;
      const key = `${pending.symbol}|${pending.timeframe}`;
      const baseVersion = (versionsRef.current[key] || 0) + (saveQueueRef.current.get(key) ? 1 : 0);
      try {
        fetch(`${API_BASE}/api/drawings/${encodeURIComponent(pending.symbol)}/${encodeURIComponent(pending.timeframe)}`, {
          method: 'POST', credentials: 'include', keepalive: true,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ objs: pending.list, baseVersion, ...venueBody() }),
        }).catch(() => {});
      } catch { /* best effort */ }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const commit = useCallback((nextList, { snapshot = true } = {}) => {
    if (snapshot) {
      undoStackRef.current.push(JSON.stringify(drawingsRef.current));
      if (undoStackRef.current.length > 60) undoStackRef.current.shift();
      redoStackRef.current = [];
      syncHistoryFlags();
    }
    const capped = nextList.slice(0, MAX_DRAWINGS_CLIENT);
    setList(capped);
    queueSave(capped);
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
    const next = drawingsRef.current.filter((d) => d.id !== id);
    select(null);
    commit(next);
  }, [commit, select]);

  const clearAll = useCallback(() => {
    const n = drawingsRef.current.length;
    if (!n) return;
    // Destructive: confirm with count [CHART-16].
    if (typeof window !== 'undefined' && !window.confirm(`Delete all ${n} drawing${n === 1 ? '' : 's'} on this chart?`)) return;
    select(null);
    commit([]);
  }, [commit, select]);

  const applyStyleToSelected = useCallback((patch) => {
    const id = selectedRef.current;
    if (!id) return;
    const next = drawingsRef.current.map((d) => {
      if (d.id !== id) return d;
      const out = { ...d };
      if (patch.color && hexRe.test(patch.color)) out.color = patch.color;
      if (patch.width) out.width = Math.max(1, Math.min(4, Math.round(patch.width)));
      if (patch.lineStyle && ['solid', 'dashed', 'dotted'].includes(patch.lineStyle)) out.lineStyle = patch.lineStyle;
      if (patch.textColor && hexRe.test(patch.textColor)) out.textColor = patch.textColor;
      if (patch.fontSize && Number.isFinite(Number(patch.fontSize))) out.fontSize = Math.max(9, Math.min(32, Math.round(Number(patch.fontSize))));
      if (patch.reset) { delete out.lineStyle; delete out.textColor; delete out.fontSize; }
      return out;
    });
    commit(next);
  }, [commit]);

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
    // Index-space conversion, clamped extrapolation [CHART-16].
    if (logical <= 0) return times[0] + Math.max(logical, -500) * step;
    if (logical >= n - 1) return times[n - 1] + Math.min(logical - (n - 1), 500) * step;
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
      logical = Math.max(-500, (time - times[0]) / step);
    } else if (time >= times[n - 1]) {
      logical = (n - 1) + Math.min(500, (time - times[n - 1]) / step);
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

  const pixelToAnchor = useCallback((x, y) => {
    const series = seriesRef.current;
    const time = timeForX(x);
    if (!series || time == null) return null;
    const price = series.coordinateToPrice(y);
    if (price == null || !Number.isFinite(price)) return null;
    return { time: Math.round(time), price };
  }, [seriesRef, timeForX]);

  const snapPrice = useCallback((price, y, x) => {
    const mode = toolbarRef.current.magnet === true ? 'strong' : toolbarRef.current.magnet;
    if (!mode || mode === 'off') return price;
    const candles = candlesRef.current || [];
    const series = seriesRef.current;
    if (!candles.length || !series) return price;
    // Weak: hovered candle OHLC only (12px). Strong: nearest OHLC of nearby
    // candles (24px) [CHART-16].
    let hovered = null;
    if (x != null) {
      const t = timeForX(x);
      if (t != null) {
        let best = null; let bd = Infinity;
        for (const c of candles.slice(-600)) { const d = Math.abs(c.time - t); if (d < bd) { bd = d; best = c; } }
        hovered = best;
      }
    }
    const nearby = hovered
      ? candles.slice(Math.max(0, candles.indexOf(hovered) - 20), candles.indexOf(hovered) + 21)
      : candles.slice(-40);
    return magnetSnap({ mode, price, y, hovered, nearby, priceToY: (v) => series.priceToCoordinate(v) });
  }, [candlesRef, seriesRef, timeForX]);

  const localXY = useCallback((event) => {
    const stage = stageRef.current;
    if (!stage) return { x: 0, y: 0 };
    const rect = stage.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }, [stageRef]);

  // ── painting ────────────────────────────────────────────────────────────────

  const addLabel = (g, x, y, text, { color = '#d1d4dc', bg = 'rgba(19,23,34,0.9)', align = 'right', size = 10 } = {}) => {
    if (!text) return;
    const w = Math.max(24, String(text).length * (size * 0.62) + 10);
    const h = size + 8;
    let bx = align === 'right' ? x - w : x;
    const by = y - h / 2;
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

    if (toolbarRef.current.hidden) return;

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
    const barSpacing = (() => { try { return chart.timeScale().options().barSpacing; } catch { return 7; } })();
    const ctxBase = {
      mk: mkEl, line, addLabel, px, hexToRgba, pw, ph, fmt,
      fmtTime: (t, intra) => formatTimeShort(t, intra, tzMode), intraday,
      series, candles: candlesRef.current || [], barSec, xForTime, yForPrice, font,
      annotationScale: annotationScale(barSpacing), tickSize,
    };

    const list = drawingsRef.current || [];
    const selected = selectedRef.current;
    const geom = new Map();
    const order = [];
    for (const d of list) {
      if (d.legacy) continue; // preserved, not rendered [CHART-06]
      const g = mkEl('g');
      const rec = { segments: [], boxes: [], points: [] };
      renderDrawing(g, d, { ...ctxBase, preview: false, rec });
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
      if (spec && (spec.pts === 'multi' || (typeof spec.pts === 'number' && spec.pts > 2)) && dr.hover) {
        const lastP0 = dpts[dpts.length - 1];
        if (!lastP0 || lastP0.time !== dr.hover.time || Math.abs(lastP0.price - dr.hover.price) > 1e-12) dpts = dpts.concat([dr.hover]);
      }
      renderDrawing(g, { ...dr, points: dpts, color: toolbarRef.current.color, width: toolbarRef.current.width }, { ...ctxBase, preview: true, rec: { segments: [], boxes: [], points: [] } });
      root.appendChild(g);
      if (spec && (spec.pts === 'multi' || (typeof spec.pts === 'number' && spec.pts > 2))) {
        for (const pt of dr.points || []) {
          const q = px(pt);
          if (q && q.x != null && q.y != null) g.appendChild(mkEl('circle', { cx: q.x, cy: q.y, r: 3.2, fill: toolbarRef.current.color, stroke: '#fff', 'stroke-width': 1 }));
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
        const bars = Math.max(1, barsBetween(candlesRef.current || [], m.a.time, m.b.time));
        const sign = diff >= 0 ? '+' : '-';
        const txt = `${sign}${fmt(Math.abs(diff))} (${sign}${Math.abs(pct).toFixed(2)}%)  ·  ${bars} bar${bars === 1 ? '' : 's'}`;
        addLabel(g, Math.min(pw - 8, Math.max(90, (a.x + b.x) / 2 + 80)), Math.max(18, Math.min(a.y, b.y) - 14), txt, { color: col, bg: 'rgba(24,24,27,0.94)', align: 'right', size: 10.5 });
        root.appendChild(g);
      }
    }

    // Selection handles: every anchor of the selected drawing is draggable.
    const sel = list.find((d) => d.id === selected);
    if (sel && !toolbarRef.current.locked) {
      const spec = SPEC(sel.type);
      const total = (sel.points || []).length;
      if (sel.type === 'regressionTrend') {
        // Altrady ties Regression Trend handles to the channel's base line endpoints.
        const gr = geom.get(sel.id);
        const ends = (gr && gr.points && gr.points.length >= 2) ? gr.points.slice(0, 2) : [];
        ends.forEach((pt) => root.appendChild(mkEl('circle', { cx: pt[0], cy: pt[1], r: 4.6, fill: '#155dfc', stroke: '#ffffff', 'stroke-width': 1.5 })));
      } else if (spec && spec.pts !== 'free' && total <= 12) {
        (sel.points || []).forEach((pt) => {
          const q = px(pt);
          if (q && q.x != null && q.y != null) {
            root.appendChild(mkEl('circle', { cx: q.x, cy: q.y, r: 4.6, fill: '#155dfc', stroke: '#ffffff', 'stroke-width': 1.5 }));
          }
        });
      }
    }
  }, [barSec, chartRef, candlesRef, seriesRef, stageRef, svgRef, timeForX, xForTime, yForPrice, tzMode, tickSize]);

  paintRef.current = paint;

  // Keep the SVG overlay synced while the chart pans, zooms, resizes or ticks.
  const hasOverlayWork = drawings.length > 0 || dragging || (tool && tool !== 'cursor' && !isCursorTool(tool));
  useEffect(() => {
    if (!hasOverlayWork || hidden) return undefined; // idle charts cost ~nothing [CHART-27]
    let raf = 0;
    const tick = () => {
      if (typeof document !== 'undefined' && document.hidden) { raf = window.requestAnimationFrame(tick); return; }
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
  }, [chartRef, candlesRef, seriesRef, stageRef, hasOverlayWork, hidden]);

  // Repaint when visibility/tool/style settings change.
  useEffect(() => { bump(); }, [hidden, locked, tool, color, width, cursorMode, bump]);

  // ── hit testing ─────────────────────────────────────────────────────────────

  const hitTest = useCallback((x, y) => {
    const list = drawingsRef.current || [];
    const selected = selectedRef.current;
    const sel = list.find((d) => d.id === selected);
    if (sel) {
      const spec = SPEC(sel.type);
      if (sel.type === 'regressionTrend') {
        const gr = geomRef.current.get(sel.id);
        const ends = (gr && gr.points && gr.points.length >= 2) ? gr.points.slice(0, 2) : [];
        for (let i = 0; i < ends.length; i += 1) { if (Math.hypot(x - ends[i][0], y - ends[i][1]) <= 9) return { id: sel.id, handleIndex: i }; }
      } else if (spec && spec.pts !== 'free' && (sel.points || []).length <= 12) {
        for (let i = 0; i < sel.points.length; i += 1) {
          const hx = xForTime(sel.points[i].time); const hy = yForPrice(sel.points[i].price);
          if (hx != null && hy != null && Math.hypot(x - hx, y - hy) <= 9) return { id: sel.id, handleIndex: i };
        }
      }
    }
    const geom = geomRef.current;
    const order = geomOrderRef.current && geomOrderRef.current.length ? geomOrderRef.current : list.map((d) => d.id);
    const tol = HIT_TOLERANCE;
    for (let k = order.length - 1; k >= 0; k -= 1) {
      const id = order[k];
      const rec = geom.get(id);
      if (!rec) continue;
      for (const sgm of rec.segments) {
        if (distToSegment(x, y, sgm[0], sgm[1], sgm[2], sgm[3]) <= tol + 2) return { id };
      }
      const dType = list.find((d) => d.id === id)?.type;
      const annotation = /^(text|anchoredText|note|anchoredNote|callout|comment|priceLabel|priceNote|signpost|flagMark|balloon|pin|table|image|emoji)/.test(dType || '');
      for (const bx of rec.boxes) {
        const inside = x >= bx[0] - tol && x <= bx[0] + bx[2] + tol && y >= bx[1] - tol && y <= bx[1] + bx[3] + tol;
        if (!inside) continue;
        // Filled-shape interiors pass through to chart pan unless selected;
        // edges/handles/annotations still select [CHART-16].
        const nearEdge = x <= bx[0] + tol || x >= bx[0] + bx[2] - tol || y <= bx[1] + tol || y >= bx[1] + bx[3] - tol;
        if (annotation || nearEdge || id === selected) return { id };
      }
      for (const pt of rec.points) {
        if (Math.hypot(x - pt[0], y - pt[1]) <= tol + 3) return { id };
      }
    }
    return null;
  }, [chartRef, xForTime, yForPrice]);

  // ── editing actions ─────────────────────────────────────────────────────────

  const createDrawing = useCallback((type, points, extra = {}) => {
    const { color: col, width: w } = toolbarRef.current;
    const d = {
      id: uid(), type, createdAt: Math.floor(Date.now() / 1000),
      points: points.map((p) => ({ time: Math.round(p.time), price: p.price })),
      color: hexRe.test(col) ? col : DEFAULT_COLOR, width: Math.max(1, Math.min(4, Math.round(Number(w) || 1))),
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
    if (spec.pts === 'free' || spec.pts === 'multi') {
      if (pts.length < 2) { bump(); return; }
    } else if (spec.pts === 2) {
      const [a, b0] = pts; const b = b0 || a;
      const same = Math.abs(b.time - a.time) <= 1 && Math.abs(b.price - a.price) / Math.max(1e-9, Math.abs(a.price)) < 0.00002;
      if (same && !spec.editable) { bump(); return; }
      pts = [a, b];
    } else {
      if (pts.length < spec.pts) { bump(); return; }
      pts = pts.slice(0, spec.pts);
    }
    let extra;
    if (spec.editable) {
      extra = { text: dr.text != null ? dr.text : defaultTextFor(dr.type) };
    }
    const d = createDrawing(dr.type, pts, extra);
    setTool('cursor');
    if (spec.editable) {
      const last = pts[pts.length - 1];
      const sx = xForTime(last.time); const sy = yForPrice(last.price);
      if (sx != null && sy != null) setTextEditor({ id: d.id, x: sx, y: sy, value: (extra && extra.text) || '' });
    }
    bump();
  }, [bump, createDrawing, setTextEditor, setTool, xForTime, yForPrice]);

  const openTextAt = useCallback((tool, x, y, anchor) => {
    const d = createDrawing(tool, [anchor], { text: defaultTextFor(tool) });
    const stage = stageRef.current;
    const rect = stage?.getBoundingClientRect();
    setTextEditor({ id: d.id, x: rect ? x : 0, y: rect ? y : 0, value: defaultTextFor(tool) });
  }, [createDrawing, stageRef]);

  const commitTextEditor = useCallback((value) => {
    const ed = editorRef.current;
    if (!ed) return;
    const text = String(value || '').trim().slice(0, 240);
    setTextEditor(null);
    const cur = drawingsRef.current.find((d) => d.id === ed.id);
    if (!cur) return;
    const allowEmpty = cur.type === 'image' || cur.type === 'priceLabel' || cur.type === 'priceNote';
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
    const { tool: rawTool, hidden: isHidden, locked: isLocked, cursorMode: curMode } = toolbarRef.current;
    const currentTool = isCursorTool(rawTool) ? 'cursor' : rawTool;

    // A new click dismisses a previous measure readout.
    if (measureRef.current && currentTool !== 'measure') { measureRef.current = null; bump(); }

    if (currentTool === 'cursor') {
      if (isHidden || isLocked) return;
      paintRef.current?.(); // fresh geometry, no stale hit-test [CHART-25]
      const hit = hitTest(local.x, local.y);
      if (curMode === 'eraser') {
        if (hit) {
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
      select(d.id);
      const anchor = pixelToAnchor(local.x, local.y);
      dragRef.current = {
        mode: hit.handleIndex != null ? 'handle' : 'move',
        id: d.id, handleIndex: hit.handleIndex ?? 0,
        startX: local.x, startY: local.y,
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
    const snapped = { ...anchor, price: snapPrice(anchor.price, local.y, local.x) };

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
          else { draftRef.current = null; bump(); }
          return;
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

    // Sequential multi-anchor tools (3+ anchors). Altrady gesture: press-drag from the first anchor to the second
    // (the base line / channel stretches under the cursor), release, then move and click to place the remaining
    // anchors; plain click-per-anchor also still works.
    if (typeof maxPts === 'number' && maxPts > 2) {
      if (draftRef.current && draftRef.current.type === currentTool) {
        const dr = draftRef.current;
        if (event.detail >= 2) {
          if (dr.points.length >= 2) finishDraft(null);
          else { draftRef.current = null; bump(); }
          return;
        }
        const last = dr.points[dr.points.length - 1];
        if (last && last.time === snapped.time && Math.abs(last.price - snapped.price) < 1e-12) return;
        dr.points.push(snapped);
        dr.hover = snapped;
        if (dr.points.length >= maxPts) finishDraft(null);
        else bump();
        return;
      }
      draftRef.current = { type: currentTool, points: [snapped], awaitingSecond: true, hover: snapped };
      dragRef.current = { mode: 'multiDraft', startX: local.x, startY: local.y, moved: false };
      bump();
      return;
    }

    if (maxPts === 1) {
      if (spec.editable) openTextAt(currentTool, local.x, local.y, snapped);
      else createDrawing(currentTool, [snapped], spec.defaultText ? { text: spec.defaultText } : {});
      setTool('cursor');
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
  }, [bump, chartRef, commit, createDrawing, finishDraft, hitTest, localXY, openTextAt, pixelToAnchor, select, seriesRef, setTool, snapPrice, xForTime, yForPrice]);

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
      // Hover preview for click-to-place drafts (3+ anchors / polyline).
      const dr = draftRef.current;
      if (dr && dr.awaitingSecond) {
        const spec = SPEC(dr.type);
        if (spec && (spec.pts === 'multi' || (typeof spec.pts === 'number' && spec.pts > 2))) {
          const anchor = pixelToAnchor(x, y);
          if (anchor) {
            const snapped = { ...anchor, price: snapPrice(anchor.price, y, x) };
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
    const snapped = { ...anchor, price: snapPrice(anchor.price, y, x) };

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
    const idx = drawingsRef.current.findIndex((d) => d.id === drag.id);
    if (idx < 0) return;
    const d = drawingsRef.current[idx];
    if (drag.mode === 'handle') {
      const hi = Math.max(0, Math.min(d.points.length - 1, drag.handleIndex));
      if (d.type === 'hline' || d.type === 'horizontalRayLine' || d.type === 'priceLine') {
        d.points[0] = { time: d.points[0].time, price: snapped.price };
      } else if (d.type === 'vline') {
        d.points[0] = { time: Math.round(timeForX(x) ?? d.points[0].time), price: d.points[0].price };
      } else {
        d.points[hi] = snapped;
      }
    } else if (drag.mode === 'move') {
      // Translate by a single candle-index delta + price delta/ratio so the
      // shape never distorts across gaps or log scale [CHART-16].
      const times = getTimes();
      const startT = timeForX(drag.startX);
      const nowT = timeForX(x);
      const idxOf = (t) => {
        let lo = 0; let hi = times.length - 1;
        if (!times.length || t == null) return 0;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (times[mid] < t) lo = mid + 1; else hi = mid; }
        return lo;
      };
      const indexDelta = idxOf(nowT) - idxOf(startT);
      const dyPrice = snapped.price - drag.startPrice;
      const ratio = drag.startPrice > 0 ? snapped.price / drag.startPrice : 1;
      d.points = drag.orig.map((orig) => {
        const i = Math.max(0, Math.min(times.length - 1, idxOf(orig.time) + indexDelta));
        return {
          time: times.length ? times[i] : orig.time,
          price: logScale ? orig.price * ratio : orig.price + dyPrice,
        };
      });
    }
    drag.moved = true;
    bump();
  }, [bump, chartRef, localXY, pixelToAnchor, snapPrice, timeForX, xForTime, yForPrice, getTimes, logScale]);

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
      if (anchor) snapped = { ...anchor, price: snapPrice(anchor.price, y, x) };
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
      setTool('cursor');
      bump();
      return;
    }
    // move / handle
    setDragging(false);
    if (!drag.moved) { bump(); return; }
    const idx = drawingsRef.current.findIndex((d) => d.id === drag.id);
    if (idx >= 0) {
      const d = drawingsRef.current[idx];
      if (d.points) d.points = d.points.map((pt) => ({ ...pt, time: Math.round(pt.time) }));
    }
    undoStackRef.current.push(drag.before);
    if (undoStackRef.current.length > 60) undoStackRef.current.shift();
    redoStackRef.current = [];
    syncHistoryFlags();
    const snapshot = drawingsRef.current.map((d) => ({ ...d, points: clonePoints(d.points) }));
    setList(snapshot);
    queueSave(snapshot);
    bump();
  }, [bump, chartRef, finishDraft, localXY, pixelToAnchor, queueSave, setList, setTool, snapPrice, syncHistoryFlags]);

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
    const markActive = () => { activeRef.current = true; window.__scanrActiveChart = instanceId; };
    stage.addEventListener('pointerdown', markActive, true);
    stage.addEventListener('focusin', markActive);
    stage.addEventListener('pointerenter', markActive);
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
      stage.removeEventListener('pointerdown', markActive, true);
      stage.removeEventListener('focusin', markActive);
      stage.removeEventListener('pointerenter', markActive);
      stage.removeEventListener('pointerdown', down, true);
      stage.removeEventListener('dblclick', dbl);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  }, [stageRef, storeReady, instanceId]);

  // Keyboard: Escape cancels / returns to cursor, Delete removes selection,
  // Ctrl/Cmd+Z undoes, Ctrl/Cmd+Shift+Z / Ctrl+Y redoes.
  useEffect(() => {
    const onKey = (event) => {
      // Only the active (last-interacted) instance handles keys [CHART-04].
      if (window.__scanrActiveChart && window.__scanrActiveChart !== instanceId) return;
      const t = event.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      const key = event.key;
      if (key === 'Enter' && draftRef.current && TOOL_SPECS[draftRef.current.type]?.pts === 'multi') {
        event.preventDefault();
        if ((draftRef.current.points || []).length >= 2) finishDraft(null);
        else { draftRef.current = null; bump(); }
        return;
      }
      if (key === 'Escape') {
        if (draftRef.current) { draftRef.current = null; dragRef.current = null; bump(); return; }
        if (measureRef.current) { measureRef.current = null; bump(); return; }
        if (toolbarRef.current.tool !== 'cursor') { setTool('cursor'); return; }
        if (selectedRef.current) select(null);
        return;
      }
      if ((key === 'Delete' || key === 'Backspace') && selectedRef.current && !toolbarRef.current.locked && !toolbarRef.current.hidden) {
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
    return () => window.removeEventListener('keydown', onKey);
  }, [bump, deleteSelected, finishDraft, redo, select, setTool, undo, instanceId]);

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
    clearAll,
    applyStyleToSelected,
    bringToFront,
    syncState,
    storeReady,
    loadError: syncState === 'error' && !storeReady,
    retryLoad: loadStore,
    dragging,
    textEditor,
    setTextEditorValue: (value) => setTextEditor((ed) => (ed ? { ...ed, value } : ed)),
    commitTextEditor,
    cancelTextEditor,
  };
}
