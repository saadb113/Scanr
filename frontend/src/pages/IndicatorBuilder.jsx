import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useConfirm } from '../components/ConfirmDialog';
import { fetchBinanceKlines } from '../utils/bybit';
import useFocusTrap from '../utils/useFocusTrap';
import './Strategy.css';
import './IndicatorBuilder.css';

const SAMPLE_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT'];
const SAMPLE_TFS = ['5m', '15m', '1h', '4h', '1d'];
const TF_MS = { '5m': 300000, '15m': 900000, '1h': 3600000, '4h': 14400000, '1d': 86400000 };

let stepSeq = 0;
const uid = () => `st_${Date.now().toString(36)}_${(stepSeq += 1)}`;

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj ?? null));
}

function optionValue(opt) { return typeof opt === 'object' ? opt.value : opt; }
function optionLabel(opt) { return typeof opt === 'object' ? opt.label : String(opt); }

// Smart Money Concepts pipelines pass non-numeric state between steps: zone
// producers (FVG / Order Block) feed zone-aware blocks or a Zone output, and
// Swing Structure feeds structure blocks or a bias-line Output.
function outputProduces(type, blocks) { return blocks?.[type]?.produces || 'series'; }
function inputRole(type, params, key, blocks) {
  if (type === 'OUTPUT') return (params?.style || 'line') === 'zone' ? 'zone' : 'series';
  return blocks?.[type]?.inputRoles?.[key] || 'series';
}
function roleCompatible(role, produces) {
  if (role === 'zone') return produces === 'zone';
  if (role === 'structure') return produces === 'structure';
  return produces !== 'zone' && produces !== 'structure';
}
function compatiblePriorSteps(type, params, key, priorSteps, blocks) {
  const role = inputRole(type, params, key, blocks);
  return (priorSteps || []).filter((s) => roleCompatible(role, outputProduces(s.type, blocks)));
}
function refPlaceholder(type, params, key, blocks) {
  const role = inputRole(type, params, key, blocks);
  if (role === 'zone') return 'Select a zone step (FVG / Order Block)…';
  if (role === 'structure') return 'Select a Swing Structure step…';
  return 'Select step…';
}
const CAT_LABELS = { SMC: 'SMART MONEY' };
const catLabel = (cat) => CAT_LABELS[cat] || cat;

// The Output block carries settings for every render style; only show the ones
// that actually affect the selected style (oscillator bounds, band/zone fill).
function isOutputParamActive(key, style) {
  const s = style || 'line';
  if (key === 'min' || key === 'max') return s === 'oscillator';
  if (key === 'fillOpacity') return s === 'band' || s === 'zone';
  if (key === 'projection') return s === 'zone';
  if (key === 'bandRead') return s === 'band';
  if ((key === 'thickness' || key === 'lineStyle') && s === 'zone') return false;
  return true;
}

function paramsVisible(def, params) {
  const isOutputDef = def?.outputKind === 'output' || def?.category === 'OUTPUT';
  return (def?.params || []).filter((p) => {
    if (p.showFor && !p.showFor.includes(params?.indicator)) return false;
    if (isOutputDef && !isOutputParamActive(p.key, params?.style)) return false;
    return true;
  });
}

// Reset every now-hidden parameter to its default so a value typed for another
// style / built-in indicator can never leave an invisible validation error behind.
function pruneHiddenParams(def, params) {
  const next = { ...(params || {}) };
  for (const p of def?.params || []) {
    const visible = paramsVisible(def, next).some((v) => v.key === p.key);
    if (!visible) next[p.key] = p.default;
  }
  return next;
}

const INPUT_KEY_LABELS = { input: 'Input', a: 'Input A', b: 'Input B', upper: 'Upper', lower: 'Lower' };
const OUTPUT_PARAM_LABELS = { label: 'Name', style: 'Style', min: 'Min', max: 'Max', fillOpacity: 'Fill' };

// Compact single-line description used while a step card is collapsed.
function collapseSummaryParts(step, def, allSteps, params) {
  const parts = [];
  const reqKeys = step.type === 'OUTPUT'
    ? ((params?.style || 'line') === 'band' ? ['upper', 'lower'] : ['input'])
    : (def?.inputs || []);
  for (const key of reqKeys) {
    const refId = step.inputs?.[key];
    const idx = allSteps.findIndex((s) => s.id === refId);
    parts.push({ kind: 'ref', label: INPUT_KEY_LABELS[key] || key, refIndex: idx });
  }
  const visible = paramsVisible(def, params);
  const outputKeys = ['label', 'style'];
  if ((params?.style || 'line') === 'oscillator') outputKeys.push('min', 'max');
  if ((params?.style || 'line') === 'band' || params?.style === 'zone') outputKeys.push('fillOpacity');
  const keyParams = step.type === 'OUTPUT'
    ? visible.filter((p) => outputKeys.includes(p.key))
    : visible;
  for (const p of keyParams) {
    const raw = params?.[p.key];
    if (raw === '' || raw == null || p.type === 'color') continue;
    let display = raw;
    if (p.type === 'select') {
      const opt = (p.options || []).find((o) => optionValue(o) === raw);
      display = opt != null ? optionLabel(opt) : raw;
    }
    display = String(display).split(/\s[\u2014-]\s/)[0];
    const label = step.type === 'OUTPUT' ? (OUTPUT_PARAM_LABELS[p.key] || p.label) : p.label;
    parts.push({ kind: 'param', label, value: display });
  }
  return parts;
}

function requiredInputKeys(step) {
  if (!step) return [];
  if (step.type === 'OUTPUT') return step.params?.style === 'band' ? ['upper', 'lower'] : ['input'];
  return step.inputsSpec || [];
}

// True when a step (or the step it lags) produces a 1/0 logic signal.
function stepIsBoolean(stepId, steps, blocks) {
  const seen = new Set();
  let cur = (steps || []).find((s) => s.id === stepId);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    if (blocks?.[cur.type]?.outputKind === 'bool') return true;
    if (cur.type === 'SHIFT' || cur.type === 'SHIFT_AHEAD') {
      const ref = cur.inputs?.input;
      cur = (steps || []).find((s) => s.id === ref);
      continue;
    }
    return false;
  }
  return false;
}

function makeStep(type, blocks, priorSteps = [], fixedId = null) {
  const def = blocks?.[type];
  const params = { ...(def?.defaults || {}) };
  const inputs = {};
  const req = type === 'OUTPUT' ? (params.style === 'band' ? ['upper', 'lower'] : ['input']) : (def?.inputs || []);
  req.forEach((key, i) => {
    const cands = compatiblePriorSteps(type, params, key, priorSteps.filter((s) => s.type !== 'OUTPUT'), blocks);
    const pick = cands[Math.max(0, cands.length - 1 - i)] || cands[cands.length - 1];
    if (pick) inputs[key] = pick.id;
  });
  return { id: fixedId || uid(), type, params, inputs };
}

function starterSteps(blocks) {
  const s1 = { id: uid(), type: 'INPUT', params: { source: 'close' }, inputs: {} };
  const s2 = { id: uid(), type: 'SMA', params: { period: 14 }, inputs: { input: s1.id } };
  const outParams = { ...(blocks?.OUTPUT?.defaults || {}), style: 'line', label: 'SMA 14', color: '#2b7fff', thickness: 2 };
  const s3 = { id: uid(), type: 'OUTPUT', params: outParams, inputs: { input: s2.id } };
  return [s1, s2, s3];
}

function serializeSteps(steps, blocks) {
  return (steps || []).map((step) => {
    const def = blocks?.[step.type];
    const params = { ...(def?.defaults || {}), ...(step.params || {}) };
    for (const p of def?.params || []) {
      if (p.type === 'int' || p.type === 'number') {
        if (params[p.key] !== '' && params[p.key] != null) params[p.key] = Number(params[p.key]);
      }
    }
    return { id: step.id, type: step.type, params, inputs: { ...(step.inputs || {}) } };
  });
}

// Local mirror of backend rules so inline errors appear instantly while typing.
function validateLocal(steps, blocks, limits = {}) {
  const errors = [];
  const issues = [];
  const warnings = [];
  const list = Array.isArray(steps) ? steps : [];
  const maxSteps = limits.MAX_STEPS || 20;
  const warnSteps = limits.WARN_STEPS || 15;
  const addIssue = (stepId, field, message) => {
    issues.push({ stepId, field, message });
    errors.push(message);
  };
  if (!list.length) {
    addIssue(null, null, 'Add at least one step and an Output block.');
    return { ok: false, errors, issues, warnings };
  }
  if (list.length > maxSteps) addIssue(null, null, `Maximum chain depth is ${maxSteps} steps (currently ${list.length}).`);
  else if (list.length > warnSteps) warnings.push(`Complex indicators may slow down scans across multiple coins (${list.length} steps).`);

  const ids = new Map();
  list.forEach((step, i) => {
    if (!step?.id) addIssue(null, null, `Step ${i + 1} is missing an id.`);
    else if (ids.has(step.id)) addIssue(step.id, null, `Duplicate step id in Step ${i + 1}.`);
    if (step?.id) ids.set(step.id, i);
    if (!blocks?.[step?.type]) addIssue(step?.id || null, 'type', `Step ${i + 1}: unknown block type "${step?.type}".`);
  });
  let outputCount = 0;
  list.forEach((s) => { if (s?.type === 'OUTPUT') outputCount += 1; });
  if (outputCount === 0) addIssue(null, null, 'Every indicator must end with exactly one Output block.');
  if (outputCount > 1) addIssue(null, null, `Exactly one Output block is allowed (found ${outputCount}).`);
  if (list[list.length - 1] && list[list.length - 1].type !== 'OUTPUT') {
    addIssue(list[list.length - 1].id, null, 'The Output block must be the final step.');
  }

  list.forEach((step, i) => {
    const def = blocks?.[step?.type];
    if (!def) return;
    const params = { ...(def.defaults || {}), ...(step.params || {}) };
    const label = `Step ${i + 1}`;
    for (const p of def.params || []) {
      if (p.showFor && step.type === 'BUILTIN' && !p.showFor.includes(params.indicator)) continue;
      const v = params[p.key];
      if (p.type === 'int' || p.type === 'number') {
        if (v === '' || v == null || !Number.isFinite(Number(v))) {
          addIssue(step.id, p.key, `${label}: "${p.label}" must be a number.`);
          continue;
        }
        const n = Number(v);
        if (p.type === 'int' && (!Number.isInteger(n) || n < 1)) {
          addIssue(step.id, p.key, `${label}: "${p.label}" must be a positive integer.`);
        } else if (p.type === 'number' && (p.min == null || p.min >= 1) && n < 1) {
          addIssue(step.id, p.key, `${label}: "${p.label}" must be at least 1.`);
        } else if (p.min != null && n < p.min) {
          addIssue(step.id, p.key, `${label}: "${p.label}" must be ≥ ${p.min}.`);
        } else if (p.max != null && n > p.max) {
          addIssue(step.id, p.key, `${label}: "${p.label}" must be ≤ ${p.max}.`);
        }
      } else if (p.type === 'select') {
        const allowed = (p.options || []).map(optionValue);
        if (!allowed.includes(v)) addIssue(step.id, p.key, `${label}: invalid choice for "${p.label}".`);
      }
    }
    if (step.type === 'CLAMP') {
      const lo = Number(params.min);
      const hi = Number(params.max);
      if (Number.isFinite(lo) && Number.isFinite(hi) && lo > hi) {
        addIssue(step.id, 'min', `${label}: "Min" must be ≤ "Max".`);
      }
    }
    const req = step.type === 'OUTPUT' ? (params.style === 'band' ? ['upper', 'lower'] : ['input']) : (def.inputs || []);
    const inputs = step.inputs || {};
    for (const key of req) {
      const ref = inputs[key];
      if (!ref) {
        addIssue(step.id, key, `${label}: choose an input reference${req.length > 1 ? ` for "${key}"` : ''}.`);
        continue;
      }
      if (ref === step.id) {
        addIssue(step.id, key, `${label} cannot reference itself (circular reference).`);
        continue;
      }
      if (!ids.has(ref)) {
        addIssue(step.id, key, `${label}: referenced step does not exist.`);
        continue;
      }
      const refIndex = ids.get(ref);
      if (refIndex >= i) {
        addIssue(step.id, key, `${label} cannot reference a later step (circular reference).`);
      } else if (list[refIndex]?.type === 'OUTPUT') {
        addIssue(step.id, key, `${label} cannot reference the Output block.`);
      } else {
        const wantRole = inputRole(step.type, params, key, blocks);
        const refRole = outputProduces(list[refIndex]?.type, blocks);
        if (wantRole === 'zone' && refRole !== 'zone') {
          addIssue(step.id, key, `${label}: "${key}" needs a zone-producing step (Fair Value Gap or Order Block).`);
        } else if (wantRole === 'structure' && refRole !== 'structure') {
          addIssue(step.id, key, `${label}: "${key}" needs a Swing Structure step first.`);
        } else if (wantRole === 'series' && refRole === 'zone') {
          addIssue(step.id, key, `${label}: "${key}" needs a numeric step — zone steps feed their SMC blocks or a Zone output.`);
        } else if (wantRole === 'series' && refRole === 'structure' && step.type !== 'OUTPUT') {
          addIssue(step.id, key, `${label}: "${key}" needs a numeric step — Swing Structure feeds its SMC blocks or the Output.`);
        }
      }
    }
    if (step.type === 'OUTPUT' && params.style === 'band' && inputs.upper && inputs.lower && inputs.upper === inputs.lower) {
      warnings.push('Band upper and lower reference the same step — the channel will have zero width.');
    }
    if (def.researchOnly) {
      warnings.push(`${label} uses look-ahead; it is disabled in live strategies/scans.`);
    }
  });
  return { ok: errors.length === 0, errors, issues, warnings };
}

function buildSyntheticCandles(tf) {
  const ms = TF_MS[tf] || 900000;
  const now = Math.floor(Date.now() / ms) * ms;
  const out = [];
  let price = 65000;
  let seed = 1337;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  for (let i = 179; i >= 0; i -= 1) {
    const drift = (rand() - 0.48) * 260;
    const open = price;
    const close = Math.max(100, open + drift);
    const high = Math.max(open, close) + rand() * 120;
    const low = Math.min(open, close) - rand() * 120;
    out.push({
      time: now - i * ms,
      open, high, low, close,
      volume: 100 + rand() * 900,
    });
    price = close;
  }
  return out;
}

function closedOnly(list, tf) {
  const tfMs = TF_MS[tf] || 900000;
  const now = Date.now();
  const closed = (list || []).filter((c) => c.time + tfMs <= now);
  return closed.length > 10 ? closed : list;
}

async function loadSampleCandles(symbol, tf, isForex = false) {
  try {
    if (isForex) {
      const res = await api.get(`/api/market/candles?assetClass=forex&symbol=${encodeURIComponent(symbol)}&timeframe=${encodeURIComponent(tf)}&limit=180`);
      const list = (res?.candles || []).map((c) => ({
        time: Number(c.time), open: Number(c.open), high: Number(c.high), low: Number(c.low), close: Number(c.close),
        volume: Number(c.volume) || 0,
      })).filter((c) => c.time > 0 && c.close > 0 && Number.isFinite(c.close));
      if (list.length > 10) return { list: closedOnly(list, tf), source: 'Yahoo Finance · forex data · closed candles only' };
      return { list: buildSyntheticCandles(tf), source: 'Sample data (offline fallback)' };
    }
    const rows = await fetchBinanceKlines(symbol, tf, 180);
    const list = (rows || []).map((r) => ({
      time: Number(r[0]),
      open: Number(r[1]), high: Number(r[2]), low: Number(r[3]), close: Number(r[4]),
      volume: Number(r[5]) || 0,
    })).filter((c) => c.time > 0 && Number.isFinite(c.close));
    if (list.length > 10) return { list: closedOnly(list, tf), source: 'Binance Futures · sample data · closed candles only' };
  } catch { /* fall through to synthetic */ }
  return { list: buildSyntheticCandles(tf), source: 'Sample data (offline fallback)' };
}

function stepSummary(step, blocks) {
  const def = blocks?.[step?.type];
  if (!def) return step?.type || '';
  const params = { ...(def.defaults || {}), ...(step.params || {}) };
  if (step.type === 'OUTPUT') {
    const style = params.style || 'line';
    return `${def.label} · ${style}${params.label ? ` · ${params.label}` : ''}`;
  }
  if (step.type === 'BUILTIN') {
    const ind = params.indicator || 'RSI';
    if (ind === 'BB') return `BB ${params.bbOutput || 'upper'}(${params.period ?? 14},${params.mult ?? 2})`;
    if (ind === 'MACD') return `MACD ${params.macdOutput || 'histogram'}(${params.fast ?? 12},${params.slow ?? 26},${params.signal ?? 9})`;
    if (ind === 'Stochastic') return `Stochastic %${String(params.stochOutput || 'd').toUpperCase()}(lookback ${params.k ?? 14}, %K smooth ${params.kSmooth ?? 1}, %D ${params.d ?? 3})`;
    if (ind === 'Stoch RSI') return `StochRSI %${String(params.stochRsiOutput || 'd').toUpperCase()}(${params.rsiPeriod ?? 14}, ${params.stochPeriod ?? 14}, ${params.k ?? 14}, ${params.d ?? 3})`;
    if (ind === 'Supertrend') return `Supertrend(${params.period ?? 14},${params.mult ?? 2})`;
    if (ind === 'OBV') return 'OBV';
    if (ind === 'PSAR') return `PSAR(${params.step ?? 0.02}, ${params.max ?? 0.2})`;
    if (ind === 'Ichimoku') return `Ichimoku ${params.ichimokuLine || 'tenkan'}`;
    if (ind === 'DMI') return `DMI ${params.dmiLine === 'minus' ? '−DI' : '+DI'}(${params.period ?? 14})`;
    return `${ind}(${params.period ?? 14})`;
  }
  try {
    return typeof def.summary === 'function' ? def.summary(params) : def.label;
  } catch {
    return def.label;
  }
}

// ── Preview chart (SVG, price vs indicator) ────────────────────────────

function PreviewChart({ candles, result }) {
  const W = 640;
  const H = 300;
  const padL = 6;
  const padR = 10;
  const n = candles.length;
  if (!n) return <div className="ind-preview-empty">Loading sample candles…</div>;
  const style = result?.style || 'line';
  const boolOut = Boolean(result?.meta?.isBoolean || result?.isBoolean);
  // A line/band is only an overlay when its values live on the candle price scale.
  // Oscillator-like values (RSI 0–100, ATR, OBV, 0/1 logic…) fall outside the price
  // range: draw them in their own pane instead of squashing the candles. The Terminal
  // chart and the Pine export (overlay=false) use the same rule.
  let cMin = Infinity;
  let cMax = -Infinity;
  for (const c of candles) { cMin = Math.min(cMin, c.low); cMax = Math.max(cMax, c.high); }
  const probeVals = (result?.band
    ? [...(result?.band?.upper?.series || []), ...(result?.band?.lower?.series || [])]
    : (result?.series || [])).map((p) => p.value).filter((v) => Number.isFinite(v));
  let vMin = Infinity;
  let vMax = -Infinity;
  for (const v of probeVals) { vMin = Math.min(vMin, v); vMax = Math.max(vMax, v); }
  const cSpan = Math.max(1e-9, cMax - cMin);
  const overlapsPrice = !probeVals.length || (vMax >= cMin - cSpan * 0.02 && vMin <= cMax + cSpan * 0.02);
  // The backend preview decides pane routing semantically (oscillators, momentum
  // and normalized series always get their own pane; price-scale lines overlay the
  // candles). Keep the numeric test only as a fallback for older responses.
  const paneForced = !boolOut && (style === 'line' || style === 'band')
    && (typeof result?.autoPane === 'boolean' ? result.autoPane : !overlapsPrice);
  const isSubPane = boolOut || style === 'oscillator' || style === 'histogram' || paneForced;
  const drawOscLine = style === 'oscillator' || (boolOut && style !== 'histogram') || (paneForced && style === 'line');
  const drawGuides = boolOut || (style === 'oscillator' && !paneForced);
  const priceArea = isSubPane ? { top: 14, height: 96 } : { top: 14, height: 252 };
  const indArea = isSubPane ? { top: 140, height: 132 } : { top: 14, height: 252 };
  const x = (i) => padL + (i / Math.max(1, n - 1)) * (W - padL - padR);

  const seriesMap = new Map((result?.series || []).map((p) => [p.time, p.value]));
  const upperMap = new Map((result?.band?.upper?.series || []).map((p) => [p.time, p.value]));
  const lowerMap = new Map((result?.band?.lower?.series || []).map((p) => [p.time, p.value]));

  // Price domain
  let pMin = Infinity;
  let pMax = -Infinity;
  for (const c of candles) {
    pMin = Math.min(pMin, c.low);
    pMax = Math.max(pMax, c.high);
  }
  const overlayVals = [];
  if (!isSubPane && result?.series) result.series.forEach((p) => overlayVals.push(p.value));
  if (result?.zones?.length) {
    for (const z of result.zones) overlayVals.push(z.topPrice, z.bottomPrice);
  }
  if (result?.band) {
    result.band.upper?.series?.forEach((p) => overlayVals.push(p.value));
    result.band.lower?.series?.forEach((p) => overlayVals.push(p.value));
  }
  if (!isSubPane) {
    for (const v of overlayVals) {
      if (Number.isFinite(v)) { pMin = Math.min(pMin, v); pMax = Math.max(pMax, v); }
    }
  }
  if (!(pMax > pMin)) { pMax = pMin + 1; }
  const pPad = (pMax - pMin) * 0.08;
  pMin -= pPad; pMax += pPad;
  const yPrice = (v) => priceArea.top + (1 - (v - pMin) / (pMax - pMin)) * priceArea.height;

  // Indicator domain for sub pane
  const bandSeriesVals = result?.band
    ? [...(result.band.upper?.series || []), ...(result.band.lower?.series || [])].map((p) => p.value)
    : [];
  const indVals = [...(result?.series || []).map((p) => p.value), ...bandSeriesVals].filter((v) => Number.isFinite(v));
  let iMin = indVals.length ? Math.min(...indVals) : 0;
  let iMax = indVals.length ? Math.max(...indVals) : 1;
  let rangeMin = 0;
  let rangeMax = 100;
  if (boolOut) {
    rangeMin = -0.1; rangeMax = 1.1;
    if (style === 'histogram') { const m = Math.max(Math.abs(iMin), Math.abs(iMax), 1); rangeMin = -m * 1.08; rangeMax = m * 1.08; }
  } else if (style === 'oscillator') {
    rangeMin = Number(result?.meta?.min ?? 0);
    rangeMax = Number(result?.meta?.max ?? 100);
    if (rangeMax <= rangeMin) { rangeMin = Math.min(iMin, 0); rangeMax = Math.max(iMax, 1); }
    const span = rangeMax - rangeMin || 1;
    if (iMin < rangeMin) rangeMin = iMin - span * 0.05;
    if (iMax > rangeMax) rangeMax = iMax + span * 0.05;
  } else if (paneForced) {
    // Non-price line/band (RSI, ATR, OBV-style values chosen as "Line"): fit the data range.
    const span = Math.max(1e-9, iMax - iMin);
    rangeMin = iMin - span * 0.1;
    rangeMax = iMax + span * 0.1;
  } else if (style === 'histogram') {
    const m = Math.max(Math.abs(iMin), Math.abs(iMax), 1);
    rangeMin = -m * 1.08;
    rangeMax = m * 1.08;
  }
  const yInd = (v) => indArea.top + (1 - (v - rangeMin) / (rangeMax - rangeMin || 1)) * indArea.height;

  const buildSegments = (valueAt, toY) => {
    const segments = [];
    let cur = '';
    for (let i = 0; i < n; i += 1) {
      const v = valueAt(candles[i].time);
      if (v != null && Number.isFinite(v)) {
        cur += `${cur ? 'L' : 'M'}${x(i).toFixed(2)} ${toY(v).toFixed(2)} `;
      } else if (cur) {
        segments.push(cur);
        cur = '';
      }
    }
    if (cur) segments.push(cur);
    return segments;
  };

  const priceLine = buildSegments(() => null, yPrice); // placeholder (not used)
  const closeSegments = [];
  {
    let cur = '';
    for (let i = 0; i < n; i += 1) {
      const cy = yPrice(candles[i].close);
      cur += `${i === 0 ? 'M' : 'L'}${x(i).toFixed(2)} ${cy.toFixed(2)} `;
    }
    closeSegments.push(cur);
  }
  const closeArea = `${closeSegments[0]} L${x(n - 1).toFixed(2)} ${priceArea.top + priceArea.height} L${x(0).toFixed(2)} ${priceArea.top + priceArea.height} Z`;

  const overlaySegments = result?.series ? buildSegments((t) => seriesMap.get(t), yPrice) : [];
  const upperSegments = result?.band ? buildSegments((t) => upperMap.get(t), yPrice) : [];
  const lowerSegments = result?.band ? buildSegments((t) => lowerMap.get(t), yPrice) : [];
  const indSegments = isSubPane && result?.series ? buildSegments((t) => seriesMap.get(t), yInd) : [];
  // Band that had to move to its own pane (upper/lower values outside the price range).
  const paneUpperSegments = paneForced && result?.band ? buildSegments((t) => upperMap.get(t), yInd) : [];
  const paneLowerSegments = paneForced && result?.band ? buildSegments((t) => lowerMap.get(t), yInd) : [];

  const buildBandPolygon = (toY) => {
    let poly = '';
    if (result?.band && result.band.upper?.series && result.band.lower?.series) {
      const pts = [];
      const flush = () => {
        if (pts.length > 1) poly += `${pts.map((p, j) => `${j ? 'L' : 'M'}${p[0].toFixed(2)} ${p[1].toFixed(2)}`).join(' ')} ${[...pts].reverse().map((p) => `L${p[0].toFixed(2)} ${p[2].toFixed(2)}`).join(' ')} Z `;
        pts.length = 0;
      };
      for (let i = 0; i < n; i += 1) {
        const t = candles[i].time;
        const u = upperMap.get(t);
        const l = lowerMap.get(t);
        if (u != null && l != null && Number.isFinite(u) && Number.isFinite(l)) {
          pts.push([x(i), toY(u), toY(l)]);
        } else flush();
      }
      flush();
    }
    return poly;
  };
  const bandPolygon = buildBandPolygon(yPrice);
  const paneBandPolygon = paneForced ? buildBandPolygon(yInd) : '';

  const dashArray = result?.meta?.lineStyle === 'dashed' ? '7 4' : result?.meta?.lineStyle === 'dotted' ? '2 3' : undefined;
  const color = result?.meta?.color || '#2b7fff';
  const thickness = Math.max(1, Math.min(4, Number(result?.meta?.thickness) || 2));

  // Smart Money Concepts zones: rectangles spanning from the zone's start bar
  // to its mitigation/expiry bar (or the latest candle while still active).
  const timeIndex = new Map(candles.map((c, i) => [c.time, i]));
  const barPx = (W - padL - padR) / Math.max(1, n - 1);
  const zoneRects = (result?.zones || []).map((z, zi) => {
    const iStart = timeIndex.get(z.createdTime ?? z.startTime); // IND-22: never before knowable
    if (iStart == null) return null;
    const endTime = z.mitigatedAtTime ?? z.expiredAtTime ?? candles[n - 1].time;
    const iEnd = timeIndex.has(endTime) ? timeIndex.get(endTime) : n - 1;
    const xa = x(iStart) - barPx * 0.35;
    const xb = x(iEnd) + barPx * 0.35;
    const yTop = yPrice(z.topPrice);
    const yBottom = yPrice(z.bottomPrice);
    const dead = z.status !== 'active';
    return {
      id: z.id || `z${zi}`,
      x: Math.min(xa, xb), y: Math.min(yTop, yBottom),
      w: Math.max(2, Math.abs(xb - xa)), h: Math.max(1, Math.abs(yBottom - yTop)),
      dir: z.direction === 'bearish' ? 'bearish' : 'bullish',
      dead,
      label: z.kind === 'ob' ? 'OB' : 'FVG',
    };
  }).filter(Boolean);
  const zoneFill = Math.max(0.06, Number(result?.meta?.fillOpacity ?? 0.15));

  return (
    <div className="ind-preview-chart-wrap">
      <svg className="ind-preview-chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="Indicator preview chart">
        {/* price close line */}
        <path d={closeArea} fill="rgba(43, 127, 255, 0.07)" />
        <path d={closeSegments[0]} fill="none" stroke="var(--ind-chart-close, rgba(214,216,230,0.55))" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
        {isSubPane && <line x1={padL} x2={W - padR} y1={indArea.top - 12} y2={indArea.top - 12} stroke="var(--ind-chart-grid, rgba(255,255,255,0.08))" />}

        {zoneRects.map((r) => {
          const stroke = r.dir === 'bullish' ? '#22c55e' : '#f43f5e';
          return (
            <g key={`zone-${r.id}`} opacity={r.dead ? 0.42 : 1}>
              <rect
                x={r.x} y={r.y} width={r.w} height={r.h} rx="1"
                fill={stroke} fillOpacity={zoneFill}
                stroke={stroke} strokeOpacity="0.75" strokeWidth="1"
                strokeDasharray={r.dead ? '3 3' : undefined}
                vectorEffect="non-scaling-stroke"
              />
              {r.w > 22 && r.h > 11 && (
                <text x={r.x + 4} y={r.y + 10} className="ind-svg-axis" fill={stroke} style={{ fontWeight: 700 }}>
                  {r.label}
                </text>
              )}
            </g>
          );
        })}

        {!isSubPane && result?.band && (
          <>
            <path d={bandPolygon} fill={color} fillOpacity={Math.max(0.05, Number(result?.meta?.fillOpacity ?? 0.15))} />
            {upperSegments.map((d, i) => (
              <path key={`u-${i}`} d={d} fill="none" stroke={color} strokeWidth={thickness} strokeDasharray={dashArray} vectorEffect="non-scaling-stroke" />
            ))}
            {lowerSegments.map((d, i) => (
              <path key={`l-${i}`} d={d} fill="none" stroke={color} strokeWidth={thickness} strokeDasharray={dashArray} vectorEffect="non-scaling-stroke" />
            ))}
          </>
        )}

        {!isSubPane && !result?.band && overlaySegments.map((d, i) => (
          <path key={`o-${i}`} d={d} fill="none" stroke={color} strokeWidth={thickness} strokeDasharray={dashArray} vectorEffect="non-scaling-stroke" />
        ))}

        {isSubPane && (
          <>
            {/* pane bounds / guide lines: 0/1 for logic signals, min/max for bounded oscillators */}
            {drawGuides && (
              <>
                <line x1={padL} x2={W - padR} y1={yInd(boolOut ? 1 : Number(result?.meta?.max ?? rangeMax))} y2={yInd(boolOut ? 1 : Number(result?.meta?.max ?? rangeMax))} stroke="var(--ind-chart-grid, rgba(255,255,255,0.10))" strokeDasharray="3 4" />
                <line x1={padL} x2={W - padR} y1={yInd(boolOut ? 0 : Number(result?.meta?.min ?? rangeMin))} y2={yInd(boolOut ? 0 : Number(result?.meta?.min ?? rangeMin))} stroke="var(--ind-chart-grid, rgba(255,255,255,0.10))" strokeDasharray="3 4" />
                <text x={W - padR} y={yInd(boolOut ? 1 : Number(result?.meta?.max ?? rangeMax)) - 3} textAnchor="end" className="ind-svg-axis">{boolOut ? 1 : (result?.meta?.max ?? 100)}</text>
                <text x={W - padR} y={yInd(boolOut ? 0 : Number(result?.meta?.min ?? rangeMin)) + 10} textAnchor="end" className="ind-svg-axis">{boolOut ? 0 : (result?.meta?.min ?? 0)}</text>
              </>
            )}
            {paneForced && result?.band && (
              <>
                <path d={paneBandPolygon} fill={color} fillOpacity={Math.max(0.05, Number(result?.meta?.fillOpacity ?? 0.15))} />
                {paneUpperSegments.map((d, i) => (
                  <path key={`pu-${i}`} d={d} fill="none" stroke={color} strokeWidth={thickness} strokeDasharray={dashArray} vectorEffect="non-scaling-stroke" />
                ))}
                {paneLowerSegments.map((d, i) => (
                  <path key={`pl-${i}`} d={d} fill="none" stroke={color} strokeWidth={thickness} strokeDasharray={dashArray} vectorEffect="non-scaling-stroke" />
                ))}
              </>
            )}
            {style === 'histogram' && (
              <>
                <line x1={padL} x2={W - padR} y1={yInd(0)} y2={yInd(0)} stroke="var(--ind-chart-zero, rgba(255,255,255,0.16))" />
                {candles.map((c, i) => {
                  const v = seriesMap.get(c.time);
                  if (v == null || !Number.isFinite(v)) return null;
                  const zeroY = yInd(0);
                  const vY = yInd(v);
                  const bw = Math.max(1.5, (W - padL - padR) / n * 0.62);
                  // Same colour as the exported Pine histogram (the Output block's colour).
                  return (
                    <rect
                      key={c.time}
                      x={x(i) - bw / 2}
                      y={Math.min(zeroY, vY)}
                      width={bw}
                      height={Math.max(1, Math.abs(vY - zeroY))}
                      fill={color}
                      fillOpacity="0.8"
                      rx="1"
                    />
                  );
                })}
              </>
            )}
            {drawOscLine && indSegments.map((d, i) => (
              <path key={`ind-${i}`} d={d} fill="none" stroke={color} strokeWidth={thickness} strokeDasharray={dashArray} vectorEffect="non-scaling-stroke" />
            ))}
          </>
        )}
      </svg>
    </div>
  );
}

// ── Main component ─────────────────────────────────────────────────────

export default function IndicatorBuilder() {
  const navigate = useNavigate();
  const { confirm, alert: notify } = useConfirm();
  const [meta, setMeta] = useState(null);
  const [indicators, setIndicators] = useState([]);
  const [loadError, setLoadError] = useState('');
  const [currentId, setCurrentId] = useState(null);
  const [name, setName] = useState('My Custom Indicator');
  const [description, setDescription] = useState('');
  const [icon, setIcon] = useState('');
  const [steps, setSteps] = useState([]);
  const [expandedStepId, setExpandedStepId] = useState(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerSearch, setPickerSearch] = useState('');
  const [pickerCategory, setPickerCategory] = useState('ALL');
  const [dragStepId, setDragStepId] = useState(null);
  const [dragOverIndex, setDragOverIndex] = useState(null);
  const { activeMode, loading: authLoading } = useAuth();
  const isForex = activeMode === 'forex';
  const [previewOpen, setPreviewOpen] = useState(true);
  const [previewSymbol, setPreviewSymbol] = useState('BTCUSDT');
  const [sampleSymbols, setSampleSymbols] = useState(SAMPLE_SYMBOLS);
  const [previewTf, setPreviewTf] = useState('15m');
  const [candles, setCandles] = useState([]);
  const [candleSource, setCandleSource] = useState('');
  const [candleLoading, setCandleLoading] = useState(true);
  const [preview, setPreview] = useState({ loading: false, result: null, error: '', pineScript: '', elapsedMs: null });
  const [pineOpen, setPineOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState(null);
  const toastTimerRef = useRef(null);
  const deepLinkRef = useRef(false);
  const pickerRef = useRef(null);
  const pineRef = useRef(null);

  // Modal focus management: trap Tab inside the open dialog, close on Escape and
  // hand focus back to the trigger (Add Step / Pine) when it closes.
  useFocusTrap(pickerRef, pickerOpen);
  useFocusTrap(pineRef, pineOpen);
  useEffect(() => {
    if (!pickerOpen && !pineOpen) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (pickerOpen) setPickerOpen(false);
      if (pineOpen) setPineOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [pickerOpen, pineOpen]);
  useEffect(() => {
    // Move focus into whichever dialog just opened. Done here (not with autoFocus)
    // so the trap has already recorded the trigger button as the opener.
    if (!pickerOpen && !pineOpen) return undefined;
    const timer = window.setTimeout(() => {
      if (pineOpen) pineRef.current?.focus();
      else pickerRef.current?.querySelector('.ind-picker-body input')?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [pickerOpen, pineOpen]);

  const showToast = useCallback((msg) => {
    setToast(msg);
    clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 2600);
  }, []);
  useEffect(() => () => clearTimeout(toastTimerRef.current), []);

  const applyLoadedIndicator = useCallback((doc, blocks) => {
    setCurrentId(doc._id || null);
    setName(doc.name || 'My Custom Indicator');
    setDescription(doc.description || '');
    setIcon(doc.icon || '');
    const srcSteps = deepClone(doc.steps || []);
    const normalized = srcSteps.map((step) => {
      const def = blocks?.[step.type];
      return {
        id: step.id || uid(),
        type: step.type,
        params: { ...(def?.defaults || {}), ...(step.params || {}) },
        inputs: { ...(step.inputs || {}) },
      };
    });
    if (normalized.length) setSteps(normalized);
    setExpandedStepId(normalized.length ? normalized[normalized.length - 1].id : null);
  }, []);

  // Initial load: meta + saved indicators
  useEffect(() => {
    let cancelled = false;
    Promise.all([api.get('/api/indicators/meta'), api.get('/api/indicators')])
      .then(([m, list]) => {
        if (cancelled) return;
        // A malformed/partial meta payload must show the load-error UI, not
        // crash the page to blank when render dereferences blocks[step.type].
        if (!m?.blocks?.INPUT || !m?.blocks?.OUTPUT) {
          setLoadError('Indicator Builder metadata was incomplete. Please retry.');
          return;
        }
        setMeta(m);
        const items = list?.indicators || [];
        setIndicators(items);
        const loadId = new URLSearchParams(window.location.search).get('load');
        const target = loadId ? items.find((x) => x._id === loadId) : null;
        if (target && !deepLinkRef.current) {
          deepLinkRef.current = true;
          applyLoadedIndicator(target, m.blocks);
        } else {
          const fresh = starterSteps(m.blocks);
          setSteps(fresh);
          setExpandedStepId(fresh[fresh.length - 1]?.id || null);
        }
        if (loadId) window.history.replaceState({}, '', window.location.pathname);
      })
      .catch((err) => { if (!cancelled) setLoadError(err.message || 'Could not load Indicator Builder.'); });
    return () => { cancelled = true; };
  }, [applyLoadedIndicator]);

  // Preview universe follows the active market mode: FX pairs in forex mode,
  // crypto pairs in crypto mode. Wait for the session/mode to resolve first, and
  // drop the crypto defaults before the FX instrument list arrives, so a forex
  // page never requests forex candles for BTCUSDT or flashes crypto fallback data.
  useEffect(() => {
    let cancelled = false;
    if (authLoading) return () => { cancelled = true; };
    if (!isForex) {
      setSampleSymbols(SAMPLE_SYMBOLS);
      setPreviewSymbol((s) => (SAMPLE_SYMBOLS.includes(s) ? s : 'BTCUSDT'));
      return () => { cancelled = true; };
    }
    setSampleSymbols((cur) => (cur === SAMPLE_SYMBOLS ? [] : cur));
    api.get('/api/instruments?assetClass=forex').then((d) => {
      if (cancelled) return;
      const list = (d?.instruments || []).map((i) => i.symbol).filter(Boolean);
      const symbols = list.length ? list : ['EUR_USD', 'GBP_USD', 'USD_JPY', 'AUD_USD', 'XAU_USD'];
      setSampleSymbols(symbols);
      setPreviewSymbol((s) => (symbols.includes(s) ? s : 'EUR_USD'));
    }).catch(() => {
      if (cancelled) return;
      setSampleSymbols(['EUR_USD', 'GBP_USD', 'USD_JPY', 'XAU_USD']);
      setPreviewSymbol((s) => (s.includes('_') ? s : 'EUR_USD'));
    });
    return () => { cancelled = true; };
  }, [isForex, authLoading]);

  // Sample candles for preview — only for a symbol that belongs to the active mode's universe
  useEffect(() => {
    let cancelled = false;
    // FX pairs are always SYMBOL_QUOTE (EUR_USD…); the underscore check keeps the
    // commit where the mode flips (crypto list still in state) from firing a forex
    // request for BTCUSDT before the instrument list arrives.
    const validSymbol = isForex
      ? String(previewSymbol).includes('_') && sampleSymbols.includes(previewSymbol)
      : SAMPLE_SYMBOLS.includes(previewSymbol);
    if (authLoading || !previewSymbol || !validSymbol) {
      setCandles([]);
      setCandleLoading(true);
      return () => { cancelled = true; };
    }
    setCandleLoading(true);
    loadSampleCandles(previewSymbol, previewTf, isForex).then(({ list, source }) => {
      if (cancelled) return;
      setCandles(list);
      setCandleSource(source);
      setCandleLoading(false);
    });
    return () => { cancelled = true; };
  }, [previewSymbol, previewTf, isForex, sampleSymbols, authLoading]);

  const blocks = meta?.blocks || null;
  const limits = meta?.limits || {};
  const validation = useMemo(() => validateLocal(steps, blocks, limits), [steps, blocks, limits]);

  // Live preview compute (debounced)
  useEffect(() => {
    if (!meta || !candles.length) return undefined;
    if (!validation.ok) {
      setPreview((p) => ({ ...p, loading: false, result: null, error: validation.errors[0] || 'Fix validation errors to preview.' }));
      return undefined;
    }
    let cancelled = false;
    setPreview((p) => ({ ...p, loading: true, error: '' }));
    const timer = setTimeout(() => {
      const payload = serializeSteps(steps, meta.blocks);
      api.post('/api/indicators/preview', {
        name: name.trim() || 'Custom Indicator',
        steps: payload,
        candles,
        allowLookAhead: true,
      }).then((d) => {
        if (cancelled) return;
        setPreview({
          loading: false,
          result: d?.result || null,
          error: d?.error || '',
          pineScript: d?.pineScript || '',
          elapsedMs: d?.elapsedMs ?? null,
        });
      }).catch((err) => {
        if (cancelled) return;
        setPreview({ loading: false, result: null, error: err.message || 'Preview failed', pineScript: '', elapsedMs: null });
      });
    }, 320);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [steps, candles, meta, name, validation.ok, validation.errors]);

  const categories = meta?.categories || [];
  const libCategories = ['ALL', ...categories];
  // Searching the palette also matches block keys and the built-in indicator names,
  // so "rsi" or "macd" finds the Built-in Indicator block instead of nothing.
  const builtinNames = useMemo(() => meta?.builtins || [], [meta]);

  // Add Step picker: search matches block keys and the built-in indicator names,
  // so "rsi" or "macd" finds the Built-in Indicator block instead of nothing;
  // the category pills filter the list the same way.
  const pickerBlocks = useMemo(() => {
    if (!blocks) return [];
    const q = pickerSearch.trim().toLowerCase();
    return Object.entries(blocks).filter(([type, def]) => {
      if (pickerCategory !== 'ALL' && def.category !== pickerCategory) return false;
      if (!q) return true;
      return `${def.label} ${def.category} ${catLabel(def.category)} ${type} ${type === 'BUILTIN' ? builtinNames.join(' ') : ''}`.toLowerCase().includes(q);
    });
  }, [blocks, pickerSearch, pickerCategory, builtinNames]);

  // ── Step mutations ──────────────────────────────────────────────────
  const updateStep = useCallback((id, updater) => {
    setSteps((prev) => prev.map((step) => (step.id === id ? updater(step) : step)));
  }, []);

  const insertStep = useCallback((type, atIndex = null) => {
    if (!blocks?.[type]) return;
    const prev = steps;
    const outIdx = prev.findIndex((s) => s.type === 'OUTPUT');
    if (type === 'OUTPUT') {
      if (outIdx >= 0) {
        showToast('Only one Output block is allowed — edit the existing Output block.');
        return;
      }
      const step = makeStep(type, blocks, prev);
      setSteps([...prev, step]);
      setExpandedStepId(step.id);
      return;
    }
    const insertAt = atIndex == null ? (outIdx >= 0 ? outIdx : prev.length)
      : Math.max(0, Math.min(atIndex, outIdx >= 0 ? outIdx : prev.length));
    const before = prev.slice(0, insertAt);
    const after = prev.slice(insertAt);
    const step = makeStep(type, blocks, before);
    // IND-29: auto-wire into Output only when roles are compatible and the
    // slot is free/sequential; otherwise leave wiring unchanged and prompt.
    const outPos = after.findIndex((s) => s.type === 'OUTPUT');
    if (outPos >= 0 && insertAt === (outIdx >= 0 ? outIdx : prev.length)) {
      const outStep = after[outPos];
      const outParams = { ...(blocks.OUTPUT?.defaults || {}), ...(outStep.params || {}) };
      const style = outParams.style || 'line';
      const inputs = { ...(outStep.inputs || {}) };
      const produces = outputProduces(type, blocks);
      let wired = false;
      if (style === 'band') {
        if (roleCompatible('series', produces)) {
          if (!inputs.upper) { inputs.upper = step.id; wired = true; }
          else if (!inputs.lower) { inputs.lower = step.id; wired = true; }
          else { inputs.lower = step.id; wired = true; }
        }
      } else if (roleCompatible(inputRole('OUTPUT', outParams, 'input', blocks), produces)) {
        inputs.input = step.id;
        wired = true;
      }
      if (wired) after[outPos] = { ...outStep, inputs };
      else showToast('Step added but not auto-wired: it does not match the Output style. Wire it manually or change the Output style.');
    }
    setSteps([...before, step, ...after]);
    setExpandedStepId(step.id);
  }, [blocks, showToast, steps]);

  const addFromPalette = useCallback((type) => {
    insertStep(type);
    if (type !== 'OUTPUT') showToast('Step added');
  }, [insertStep, showToast]);

  const removeStep = useCallback((id) => {
    const remaining = steps.filter((s) => s.id !== id);
    setSteps(remaining.map((s) => {
      const inputs = { ...(s.inputs || {}) };
      let changed = false;
      Object.keys(inputs).forEach((k) => { if (inputs[k] === id) { delete inputs[k]; changed = true; } });
      return changed ? { ...s, inputs } : s;
    }));
    if (expandedStepId === id) {
      setExpandedStepId(remaining.length ? remaining[remaining.length - 1].id : null);
    }
  }, [steps, expandedStepId]);

  const changeStepType = useCallback((id, type) => {
    if (!blocks?.[type]) return;
    setSteps((prev) => prev.map((step, idx) => {
      if (step.id !== id) return step;
      const def = blocks[type];
      const params = { ...(def.defaults || {}) };
      for (const key of Object.keys(params)) {
        if (step.params && step.params[key] !== undefined) params[key] = step.params[key];
      }
      if (type === 'OUTPUT') {
        // keep style etc from defaults unless old was also OUTPUT
        if (step.type !== 'OUTPUT') Object.assign(params, blocks.OUTPUT.defaults);
      }
      const prior = prev.slice(0, idx).filter((s) => s.type !== 'OUTPUT');
      const req = type === 'OUTPUT' ? (params.style === 'band' ? ['upper', 'lower'] : ['input']) : (def.inputs || []);
      const inputs = {};
      req.forEach((key, ki) => {
        const existing = step.inputs?.[key];
        const cands = compatiblePriorSteps(type, params, key, prior, blocks);
        if (existing && cands.some((c) => c.id === existing)) inputs[key] = existing;
        else {
          const cand = cands[cands.length - 1 - ki] || cands[cands.length - 1];
          if (cand) inputs[key] = cand.id;
        }
      });
      return { ...step, type, params, inputs };
    }));
  }, [blocks]);

  const setParam = useCallback((id, key, value) => {
    setSteps((prev) => prev.map((step, idx) => {
      if (step.id !== id) return step;
      const def = blocks?.[step.type];
      let params = { ...(step.params || {}), [key]: value };
      // Changing a built-in indicator or the output render style hides some
      // fields — reset those to defaults so they cannot hold a stale invalid value.
      if ((step.type === 'OUTPUT' && key === 'style') || (step.type === 'BUILTIN' && key === 'indicator')) {
        params = pruneHiddenParams(def, params);
      }
      if (step.type === 'BUILTIN' && key === 'indicator') {
        // Standard defaults for newly selected builtins (IND-07/11); saved
        // indicators keep their stored params untouched.
        const perIndicator = {
          Supertrend: { period: 10, mult: 3 },
          BB: { period: 20, mult: 2, bbOutput: 'upper' },
          'Stoch RSI': { k: 3, d: 3, stochRsiOutput: 'd' },
          Stochastic: { k: 14, kSmooth: 3, d: 3, stochOutput: 'd' },
          MACD: { macdOutput: 'histogram' },
        }[value];
        if (perIndicator) params = { ...params, ...perIndicator };
      }
      let inputs = { ...(step.inputs || {}) };
      if (step.type === 'OUTPUT' && key === 'style') {
        const prior = prev.slice(0, idx).filter((s) => s.type !== 'OUTPUT');
        const seriesPrior = prior.filter((c) => roleCompatible('series', outputProduces(c.type, blocks)));
        if (value === 'band') {
          if (!inputs.upper) inputs.upper = (seriesPrior[seriesPrior.length - 2] || seriesPrior[seriesPrior.length - 1])?.id || '';
          if (!inputs.lower) inputs.lower = seriesPrior[seriesPrior.length - 1]?.id || '';
          delete inputs.input;
        } else if (value === 'zone') {
          const zonePrior = prior.filter((c) => outputProduces(c.type, blocks) === 'zone');
          inputs.input = zonePrior[zonePrior.length - 1]?.id || '';
          delete inputs.upper; delete inputs.lower;
        } else {
          if (!inputs.input || !seriesPrior.some((c) => c.id === inputs.input)) inputs.input = seriesPrior[seriesPrior.length - 1]?.id || '';
          delete inputs.upper; delete inputs.lower;
        }
      }
      return { ...step, params, inputs };
    }));
  }, [blocks]);

  const setInput = useCallback((id, key, ref) => {
    updateStep(id, (step) => ({ ...step, inputs: { ...(step.inputs || {}), [key]: ref } }));
  }, [updateStep]);

  // ── Drag & drop ─────────────────────────────────────────────────────
  const onStepDragStart = useCallback((e, id) => {
    e.dataTransfer.setData('ind-step-id', id);
    e.dataTransfer.effectAllowed = 'move';
    setDragStepId(id);
  }, []);

  const onStepDragOver = useCallback((e, index) => {
    if (!e.dataTransfer.types.includes('ind-step-id') && !e.dataTransfer.types.includes('ind-block-type')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = dragStepId ? 'move' : 'copy';
    setDragOverIndex(index);
  }, [dragStepId]);

  const onStepDrop = useCallback((e, index) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverIndex(null);
    const stepId = e.dataTransfer.getData('ind-step-id');
    const blockType = e.dataTransfer.getData('ind-block-type');
    setDragStepId(null);
    if (stepId) {
      const moving = steps.find((s) => s.id === stepId);
      if (moving?.type === 'OUTPUT') { showToast('The Output block must stay last.'); return; }
      setSteps((prev) => {
        const from = prev.findIndex((s) => s.id === stepId);
        if (from < 0) return prev;
        const next = [...prev];
        const [moved] = next.splice(from, 1);
        const outAt = next.findIndex((s) => s.type === 'OUTPUT');
        const cap = outAt >= 0 ? outAt : next.length;
        const target = Math.max(0, Math.min(cap, index));
        next.splice(target, 0, moved);
        return next;
      });
      return;
    }
    if (blockType && blocks?.[blockType]) insertStep(blockType, index);
  }, [blocks, insertStep]);

  const onDropAtEnd = useCallback((e) => {
    e.preventDefault();
    setDragOverIndex(null);
    const stepId = e.dataTransfer.getData('ind-step-id');
    const blockType = e.dataTransfer.getData('ind-block-type');
    setDragStepId(null);
    if (stepId) {
      const moving = steps.find((s) => s.id === stepId);
      if (moving?.type === 'OUTPUT') { showToast('The Output block must stay last.'); return; }
      setSteps((prev) => {
        const from = prev.findIndex((s) => s.id === stepId);
        if (from < 0) return prev;
        const next = [...prev];
        const [moved] = next.splice(from, 1);
        const outAt = next.findIndex((s) => s.type === 'OUTPUT');
        next.splice(outAt >= 0 ? outAt : next.length, 0, moved);
        return next;
      });
    } else if (blockType && blocks?.[blockType]) {
      insertStep(blockType);
    }
  }, [blocks, insertStep]);

  // ── Saved indicator actions ─────────────────────────────────────────
  const refreshIndicators = useCallback(async (selectId = null) => {
    try {
      const d = await api.get('/api/indicators');
      const list = d?.indicators || [];
      setIndicators(list);
      if (selectId) {
        const found = list.find((x) => x._id === selectId);
        if (found && blocks) applyLoadedIndicator(found, blocks);
      }
    } catch { /* ignore */ }
  }, [blocks, applyLoadedIndicator]);

  const loadIndicatorById = useCallback((id) => {
    if (!id) return;
    const found = indicators.find((x) => x._id === id);
    if (found && blocks) {
      applyLoadedIndicator(found, blocks);
      showToast(`Loaded "${found.name}"`);
    }
  }, [indicators, blocks, applyLoadedIndicator, showToast]);

  const newIndicator = useCallback(() => {
    if (!blocks) return;
    setCurrentId(null);
    setName('My Custom Indicator');
    setDescription('');
    setIcon('');
    const fresh = starterSteps(blocks);
    setSteps(fresh);
    setExpandedStepId(fresh[fresh.length - 1]?.id || null);
    showToast('New indicator draft');
  }, [blocks, showToast]);

  const saveIndicator = useCallback(async () => {
    if (!blocks) return;
    if (!name.trim()) { notify({ title: 'Name required', message: 'Give your indicator a name before saving.' }); return; }
    if (!validation.ok) {
      notify({ title: 'Indicator not valid', message: validation.errors[0] || 'Fix the highlighted steps first.' });
      return;
    }
    setSaving(true);
    const body = {
      name: name.trim(),
      description: description.trim(),
      icon: icon.trim(),
      steps: serializeSteps(steps, blocks),
    };
    try {
      const d = currentId
        ? await api.put(`/api/indicators/${currentId}`, body)
        : await api.post('/api/indicators', body);
      if (d?.indicator) {
        setCurrentId(d.indicator._id);
        await refreshIndicators(d.indicator._id);
        showToast('Indicator saved ✓');
      }
    } catch (e) {
      notify({ title: 'Save failed', message: e.message || 'Unknown error' });
    } finally {
      setSaving(false);
    }
  }, [blocks, name, description, icon, steps, currentId, validation, refreshIndicators, notify, showToast]);

  const duplicateIndicator = useCallback(async () => {
    if (!blocks) return;
    try {
      if (currentId) {
        const d = await api.post(`/api/indicators/${currentId}/duplicate`, { name: `${name.trim() || 'Indicator'} (Copy)` });
        if (d?.indicator) {
          const list = await api.get('/api/indicators');
          setIndicators(list?.indicators || []);
          applyLoadedIndicator(d.indicator, blocks);
          showToast(`Cloned as "${d.indicator.name}"`);
        }
      } else {
        setName(`${name.trim() || 'Indicator'} (Copy)`);
        setCurrentId(null);
        showToast('Duplicated current draft');
      }
    } catch (e) {
      notify({ title: 'Duplicate failed', message: e.message || 'Unknown error' });
    }
  }, [blocks, currentId, name, applyLoadedIndicator, notify, showToast]);

  const deleteIndicator = useCallback(async () => {
    if (!currentId) return;
    const ok = await confirm({
      title: 'Delete this indicator?',
      message: `"${name}" will be removed from charts, the Strategy Builder palette and any saved definition. Strategies that already reference it will stop matching.`,
      confirmLabel: 'Delete indicator',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await api.del(`/api/indicators/${currentId}`);
      setCurrentId(null);
      const fresh = starterSteps(blocks);
      setSteps(fresh);
      setExpandedStepId(fresh[fresh.length - 1]?.id || null);
      setName('My Custom Indicator');
      setDescription('');
      setIcon('');
      await refreshIndicators();
      showToast('Indicator deleted');
    } catch (e) {
      notify({ title: 'Delete failed', message: e.message || 'Unknown error' });
    }
  }, [currentId, name, blocks, confirm, refreshIndicators, notify, showToast]);

  const exportJson = useCallback(async () => {
    if (!blocks) return;
    let payload;
    try {
      if (currentId) {
        payload = await api.get(`/api/indicators/${currentId}/export`);
        // The live preview knows whether a "line/band" series really sits on the price
        // scale; its Pine Script (overlay=false for oscillator-like values) is the
        // authoritative export for TradingView.
        if (preview.pineScript) payload.pineScript = preview.pineScript;
      } else {
        payload = {
          format: 'scanr-indicator-v1',
          name: name.trim() || 'Untitled Indicator',
          description,
          icon,
          steps: serializeSteps(steps, blocks),
          pineScript: preview.pineScript || '',
        };
      }
    } catch (e) {
      notify({ title: 'Export failed', message: e.message || 'Unknown error' });
      return;
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${String(payload.name || 'indicator').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.indicator.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('JSON definition exported');
  }, [blocks, currentId, name, description, icon, steps, preview.pineScript, notify, showToast]);

  const copyPine = useCallback(async () => {
    const text = preview.pineScript || '';
    if (!text) { showToast('No Pine Script yet — fix validation errors first.'); return; }
    try {
      await navigator.clipboard.writeText(text);
      showToast('Copied ✓');
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        showToast('Copied ✓');
      } catch { /* ignore */ }
    }
  }, [preview.pineScript, showToast]);

  const issuesForStep = useCallback((stepId) => validation.issues.filter((x) => x.stepId === stepId), [validation.issues]);

  if (loadError) {
    return (
      <div className="strat-page ind-page">
        <div className="ind-load-error">
          <strong>Indicator Builder could not load</strong>
          <p>{loadError}</p>
          <button type="button" className="strat-btn" onClick={() => window.location.reload()}>Retry</button>
        </div>
      </div>
    );
  }
  if (!meta) {
    return (
      <div className="strat-page ind-page">
        <div className="ind-load-error">
          <i className="fa-solid fa-spinner fa-spin" />
          <strong>Loading Indicator Builder…</strong>
        </div>
      </div>
    );
  }

  const outputDef = blocks?.OUTPUT;
  const result = preview.result;
  const latestValue = result?.values?.length
    ? [...result.values].reverse().find((v) => v != null)
    : null;
  const plottedCount = result
    ? (result.style === 'zone'
      ? (result.zones?.length || 0)
      : (result.band
        ? (result.band.upper?.series?.length || 0) + (result.band.lower?.series?.length || 0)
        : (result.series?.length || 0)))
    : 0;

  return (
    <div className="strat-page ind-page">
      <h1 className="visually-hidden">Indicator Builder - build custom indicators visually</h1>
      {/* Toolbar */}
      <div className="strat-toolbar">
        <div className="strat-name-wrap">
          <span className="strat-eyebrow">INDICATOR BUILDER</span>
          <div className="strat-name-line">
            <input
              className="strat-name-input"
              type="text"
              aria-label="Indicator name"
              placeholder="Untitled Indicator"
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <span className={`strat-draft-pill${currentId ? ' saved' : ''}`}>
              {currentId ? 'Saved' : 'Draft'}
            </span>
          </div>
        </div>
        <div className="strat-actions">
          <select
            className="strat-load-sel"
            value={currentId || ''}
            onChange={(e) => loadIndicatorById(e.target.value)}
            aria-label="Load saved custom indicator"
          >
            <option value="">Switch Indicator…</option>
            {indicators.map((ind) => (
              <option key={ind._id} value={ind._id}>{ind.name}</option>
            ))}
          </select>
          <button type="button" className="strat-btn ghost" onClick={newIndicator}>
            <i className="fa-solid fa-plus" /> New
          </button>
          <button type="button" className="strat-btn ghost" onClick={duplicateIndicator} title="Duplicate / clone this indicator">
            <i className="fa-regular fa-clone" /> Duplicate
          </button>
          <button type="button" className="strat-btn ghost" onClick={exportJson} title="Export JSON definition">
            <i className="fa-solid fa-file-export" /> Export
          </button>
          <button type="button" className="strat-btn ghost" onClick={() => setPineOpen(true)}>
            <i className="fa-solid fa-code" /> Pine
          </button>
          <button type="button" className="strat-btn ghost" onClick={() => navigate('/strategy')} title="Open Strategy Builder">
            <i className="fa-solid fa-diagram-project" /> Strategy Builder
          </button>
          <button type="button" className="strat-btn primary" onClick={saveIndicator} disabled={saving}>
            <i className="fa-solid fa-floppy-disk" /> {saving ? 'Saving…' : 'Save Indicator'}
          </button>
          {currentId && (
            <button type="button" className="strat-btn danger-ghost" onClick={deleteIndicator}>
              <i className="fa-regular fa-trash-can" /> Delete
            </button>
          )}
        </div>
      </div>

      {/* 3-column builder */}
      <div className="strat-builder ind-builder">
        {/* CENTER pipeline */}
        <section className="strat-canvas-panel ind-canvas-panel">
          <div className="strat-canvas-toolbar">
            <div className="strat-canvas-title">
              <span className="strat-canvas-dot" aria-hidden="true" />
              <strong>Indicator pipeline</strong>
              <span>Sequential · {steps.length}/{limits.MAX_STEPS || 20} steps</span>
            </div>
            <div className="strat-canvas-tools">
              <button
                type="button"
                className="strat-tool-btn"
                title="Clear pipeline"
                aria-label="Clear pipeline"
                onClick={async () => {
                  const ok = await confirm({ title: 'Clear the pipeline?', message: 'All steps will be removed from the canvas.', confirmLabel: 'Clear pipeline', tone: 'danger' });
                  if (ok) setSteps([]);
                }}
              >
                <i className="fa-regular fa-trash-can" />
              </button>
            </div>
          </div>

          <div
            className="strat-canvas ind-pipeline"
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes('ind-step-id') || e.dataTransfer.types.includes('ind-block-type')) {
                e.preventDefault();
              }
            }}
            onDrop={onDropAtEnd}
          >
            {steps.length === 0 && (
              <div className="ind-pipeline-empty">
                <i className="fa-solid fa-diagram-next" />
                <strong>Your pipeline is empty</strong>
                <span>Add an Input block (Close, HL2, a built-in indicator…) and finish with an Output block.</span>
              </div>
            )}

            {steps.map((step, index) => {
              const def = blocks[step.type];
              const visibleParams = paramsVisible(def, step.params);
              const stepIssues = issuesForStep(step.id);
              const invalidFields = new Set(stepIssues.map((x) => x.field));
              const priorSteps = steps.slice(0, index).filter((s) => s.type !== 'OUTPUT');
              const reqKeys = step.type === 'OUTPUT'
                ? ((step.params?.style || 'line') === 'band' ? ['upper', 'lower'] : ['input'])
                : (def?.inputs || []);
              const isDragOver = dragOverIndex === index;
              const isOutput = step.type === 'OUTPUT';
              const isExpanded = expandedStepId === step.id;
              const boolOutput = isOutput && step.params?.style !== 'band' && stepIsBoolean(step.inputs?.input, steps, blocks);
              const summaryParts = collapseSummaryParts(step, def, steps, step.params || {});
              return (
                <div className="ind-step-wrap" key={step.id}>
                  {index > 0 && <div className="ind-connector" aria-hidden="true"><span /></div>}
                  <div
                    className={`ind-step-card ${isExpanded ? 'expanded' : 'collapsed'}${invalidFields.size || stepIssues.length ? ' invalid' : ''}${isOutput ? ' output' : ''}${isDragOver ? ' drag-over' : ''}${dragStepId === step.id ? ' dragging' : ''}`}
                    onDragOver={(e) => onStepDragOver(e, index)}
                    onDragLeave={() => setDragOverIndex((cur) => (cur === index ? null : cur))}
                    onDrop={(e) => onStepDrop(e, index)}
                    onClick={() => { if (!isExpanded) setExpandedStepId(step.id); }}
                    data-step-type={step.type}
                  >
                    <div className="ind-step-head" title={!isExpanded ? 'Click to expand and edit this step' : undefined}>
                      <span className="ind-step-number">{index + 1}</span>
                      <span className="ind-step-icon"><i className={def?.icon || 'fa-solid fa-cube'} /></span>
                      {isExpanded ? (
                        <>
                          <select
                            className="ind-type-select"
                            aria-label={`Step ${index + 1} block type`}
                            value={step.type}
                            onChange={(e) => changeStepType(step.id, e.target.value)}
                          >
                            {categories.map((cat) => (
                              <optgroup key={cat} label={catLabel(cat)}>
                                {Object.entries(blocks).filter(([, d]) => d.category === cat).map(([type, d]) => (
                                  <option key={type} value={type}>{d.label}</option>
                                ))}
                              </optgroup>
                            ))}
                          </select>
                          <span className="ind-step-summary">{stepSummary(step, blocks)}</span>
                        </>
                      ) : (
                        <div
                          className="ind-collapsed-summary"
                          role="button"
                          tabIndex={0}
                          aria-label={`Edit step ${index + 1}: ${def?.label || step.type}`}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              const card = e.currentTarget.closest('.ind-step-card');
                              setExpandedStepId(step.id);
                              // The summary is replaced by the editor controls — keep keyboard focus in the step.
                              window.setTimeout(() => card?.querySelector('.ind-type-select')?.focus(), 60);
                            }
                          }}
                        >
                          <span className="ind-collapsed-name">{def?.label || step.type}</span>
                          {summaryParts.map((part, pi) => (
                            <span key={pi} className="ind-sum-part">
                              <span className="ind-sum-sep">·</span>
                              {part.kind === 'ref' ? (
                                <span className="ind-sum-ref">
                                  {part.label}:{' '}
                                  {part.refIndex >= 0
                                    ? <span className="ind-ref-chip ind-ref-chip-inline">→ Step {part.refIndex + 1}</span>
                                    : <span className="ind-sum-missing">—</span>}
                                </span>
                              ) : (
                                <span className="ind-sum-param">{part.label}: {part.value}</span>
                              )}
                            </span>
                          ))}
                        </div>
                      )}
                      <span
                        className="ind-drag-handle"
                        draggable
                        role="button"
                        tabIndex={0}
                        title="Drag to reorder"
                        aria-label={`Drag step ${index + 1} to reorder`}
                        onClick={(e) => e.stopPropagation()}
                        onDragStart={(e) => onStepDragStart(e, step.id)}
                        onDragEnd={() => { setDragStepId(null); setDragOverIndex(null); }}
                      >
                        <i className="fa-solid fa-grip-vertical" />
                      </span>
                      <button
                        type="button"
                        className="ind-step-delete"
                        title="Remove step"
                        aria-label={`Remove step ${index + 1}`}
                        onClick={(e) => { e.stopPropagation(); removeStep(step.id); }}
                      >
                        <i className="fa-solid fa-xmark" />
                      </button>
                    </div>

                    <div className={`ind-step-collapse${isExpanded ? ' open' : ''}`} aria-hidden={!isExpanded} inert={!isExpanded ? true : undefined}>
                      <div className="ind-step-collapse-inner">
                    <div className="ind-step-body">
                      {reqKeys.length > 0 && (
                        <div className="ind-refs">
                          {reqKeys.map((key) => {
                            const refLabel = step.type === 'OUTPUT'
                              ? (key === 'upper' ? 'Upper line' : key === 'lower' ? 'Lower line' : 'Input value')
                              : key === 'a' ? 'Input A' : key === 'b' ? 'Input B' : key === 'input' ? 'Input' : key;
                            const refValue = step.inputs?.[key] || '';
                            const refIndex = priorSteps.findIndex((s) => s.id === refValue);
                            const refStep = refIndex >= 0 ? priorSteps[refIndex] : null;
                            return (
                              <label className={`ind-field ind-ref-field${invalidFields.has(key) ? ' has-error' : ''}`} key={key}>
                                <span>{refLabel}</span>
                                <select
                                  value={refValue}
                                  onChange={(e) => setInput(step.id, key, e.target.value)}
                                >
                                  <option value="">{refPlaceholder(step.type, step.params || {}, key, blocks)}</option>
                                  {compatiblePriorSteps(step.type, step.params || {}, key, priorSteps, blocks).map((cand) => (
                                    <option key={cand.id} value={cand.id}>
                                      Step {steps.indexOf(cand) + 1} · {stepSummary(cand, blocks)}
                                    </option>
                                  ))}
                                </select>
                                {refStep && (
                                  <em className="ind-ref-chip">→ Step {steps.indexOf(refStep) + 1}</em>
                                )}
                              </label>
                            );
                          })}
                        </div>
                      )}

                      {visibleParams.length > 0 && (
                        <div className="ind-fields-grid">
                          {visibleParams.map((p) => {
                            const raw = step.params?.[p.key] ?? p.default ?? '';
                            const hasError = invalidFields.has(p.key);
                            return (
                              <label className={`ind-field${hasError ? ' has-error' : ''}${p.type === 'color' ? ' color' : ''}`} key={p.key} title={p.help || undefined}>
                                <span>{p.label}</span>
                                {p.type === 'select' ? (
                                  <select value={raw} onChange={(e) => setParam(step.id, p.key, e.target.value)}>
                                    {(p.options || []).map((opt) => (
                                      <option key={optionValue(opt)} value={optionValue(opt)}>{optionLabel(opt)}</option>
                                    ))}
                                  </select>
                                ) : p.type === 'color' ? (
                                  <span className="ind-color-wrap">
                                    <input type="color" value={raw || '#2b7fff'} onChange={(e) => setParam(step.id, p.key, e.target.value)} />
                                    <code>{raw || '#2b7fff'}</code>
                                  </span>
                                ) : (
                                  <input
                                    type={p.type === 'int' || p.type === 'number' ? 'number' : 'text'}
                                    min={p.min}
                                    max={p.max}
                                    step={p.step}
                                    placeholder={p.placeholder || ''}
                                    value={raw}
                                    onChange={(e) => setParam(step.id, p.key, e.target.value)}
                                  />
                                )}
                                {hasError && <em className="ind-field-error">{stepIssues.find((x) => x.field === p.key)?.message?.replace(/^Step \d+( \([^)]*\))?:?\s*/, '')}</em>}
                              </label>
                            );
                          })}
                        </div>
                      )}

                      {isOutput && step.params?.style === 'band' && reqKeys.length === 2 && (
                        <div className="ind-hint-line">
                          <i className="fa-solid fa-circle-info" /> Band output needs two connected lines — upper and lower.
                        </div>
                      )}
                      {boolOutput && (
                        <div className="ind-hint-line">
                          <i className="fa-solid fa-circle-info" /> Logic signal (true = 1, false = 0) — rendered in its own pane, both here and on TradingView.
                        </div>
                      )}
                    </div>

                    {stepIssues.length > 0 && (
                      <div className="ind-step-errors" role="alert">
                        {stepIssues.map((issue, i) => (
                          <span key={i}><i className="fa-solid fa-circle-exclamation" />{issue.message}</span>
                        ))}
                      </div>
                    )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}

            {/* Floating "+ Add Step" */}
            <div className="ind-add-step-wrap">
              <button type="button" className="strat-btn primary ind-add-step" onClick={() => { setPickerSearch(''); setPickerCategory('ALL'); setPickerOpen(true); }}>
                <i className="fa-solid fa-plus" /> Add Step
              </button>
            </div>
          </div>

          <div className="strat-canvas-status">
            <span>
              <i className={`fa-solid ${validation.ok ? 'fa-circle-check' : 'fa-circle-exclamation'}`} style={!validation.ok ? { color: 'var(--s-red)' } : undefined} />
              <strong>{validation.ok ? 'Indicator valid' : `${validation.errors.length} issue${validation.errors.length === 1 ? '' : 's'} to fix`}</strong>
            </span>
            <span><i className="fa-solid fa-keyboard" /> Add Step to insert · drag ⋮⋮ to reorder</span>
          </div>
        </section>

        {/* RIGHT inspector */}
        <aside className="strat-inspector ind-inspector">
          <div className="ind-preview-panel">
            <div className="ind-preview-head">
              <button type="button" className="ind-preview-toggle" onClick={() => setPreviewOpen((v) => !v)} aria-expanded={previewOpen}>
                <span className="strat-eyebrow">LIVE PREVIEW</span>
                <i className={`fa-solid fa-chevron-${previewOpen ? 'up' : 'down'}`} />
              </button>
              <span className="ind-live-dot"><i />{preview.loading ? 'updating…' : preview.elapsedMs != null ? `${preview.elapsedMs}ms` : 'live'}</span>
            </div>
            {previewOpen && (
              <>
                <div className="ind-preview-controls">
                  <select value={previewSymbol} onChange={(e) => setPreviewSymbol(e.target.value)} aria-label="Sample symbol">
                    {sampleSymbols.map((s) => <option key={s} value={s}>{isForex ? s.replace('_', '/') : s}</option>)}
                  </select>
                  <select value={previewTf} onChange={(e) => setPreviewTf(e.target.value)} aria-label="Sample timeframe">
                    {SAMPLE_TFS.map((tf) => <option key={tf} value={tf}>{tf}</option>)}
                  </select>
                </div>
                {preview.error ? (
                  <div className="ind-preview-error">
                    <i className="fa-solid fa-triangle-exclamation" /> {preview.error}
                  </div>
                ) : result ? (
                  <>
                    <div className="ind-preview-legend">
                      <span className="ind-legend-dot" style={{ background: result.meta?.color || '#2b7fff' }} />
                      <strong>{result.meta?.label || name || 'Indicator'}</strong>
                      <span className="ind-legend-style">{result.style}{result.autoPane ? ' · own pane' : ''}{result.style === 'zone' ? ` · ${(result.zones || []).length} zones` : ''}</span>
                      {latestValue != null && (
                        <code>{Number(latestValue).toLocaleString('en-US', { maximumFractionDigits: 4 })}</code>
                      )}
                    </div>
                    {result.volumeWarning && (
                      <div className="ind-preview-note" role="status">
                        <i className="fa-solid fa-circle-info" aria-hidden="true" /> {result.volumeWarning}
                      </div>
                    )}
                    {plottedCount === 0 && (
                      <div className="ind-preview-note" role="status">
                        <i className="fa-solid fa-circle-info" aria-hidden="true" /> No plotted values on this {candles.length}-candle sample — the period may be longer than the sample. Try a shorter period.
                      </div>
                    )}
                    <PreviewChart candles={candles} result={result} />
                  </>
                ) : (
                  <div className="ind-preview-empty">{candleLoading || preview.loading ? 'Computing preview…' : 'Fix validation errors to see the preview.'}</div>
                )}
                <div className="ind-preview-foot">
                  <span>{candleSource || 'Sample data'}</span>
                  <span>{candles.length} candles</span>
                </div>
              </>
            )}
          </div>

          <div className="strat-inspector-head">
            <span className="strat-eyebrow">INSPECTOR</span>
            <h2>Indicator details</h2>
          </div>

          <div className="strat-inspector-card">
            <div className="strat-card-title">
              <span><i className="fa-solid fa-circle-info" /> Metadata</span>
            </div>
            <label className="ind-meta-field">
              <span>Icon / emoji tag</span>
              <input type="text" maxLength={4} placeholder="e.g. ⚡ or 📈" value={icon} onChange={(e) => setIcon(e.target.value)} />
            </label>
            <label className="ind-meta-field">
              <span>Description</span>
              <textarea rows={2} maxLength={400} placeholder="Optional note about what this indicator measures…" value={description} onChange={(e) => setDescription(e.target.value)} />
            </label>
          </div>

          <div className="strat-inspector-card">
            <div className="strat-card-title">
              <span><i className="fa-solid fa-list-check" /> Validation</span>
              <span className="strat-mini-pill">{validation.ok ? 'Valid' : `${validation.errors.length} error${validation.errors.length === 1 ? '' : 's'}`}</span>
            </div>
            <ul className="strat-checklist ind-checklist">
              <li className={steps.some((s) => s.type === 'OUTPUT') ? 'ok' : 'todo'}>
                <i className={`fa-solid ${steps.some((s) => s.type === 'OUTPUT') ? 'fa-circle-check' : 'fa-circle'}`} />
                <div><strong>Output block</strong><span>Exactly one Output block, last in the chain.</span></div>
              </li>
              <li className={validation.issues.every((x) => x.field !== 'input' && x.field !== 'a' && x.field !== 'b' && x.field !== 'upper' && x.field !== 'lower') ? 'ok' : 'todo'}>
                <i className={`fa-solid ${validation.issues.every((x) => x.field !== 'input' && x.field !== 'a' && x.field !== 'b' && x.field !== 'upper' && x.field !== 'lower') ? 'fa-circle-check' : 'fa-circle'}`} />
                <div><strong>References</strong><span>Every step only references earlier steps (no circular references).</span></div>
              </li>
              <li className={validation.issues.every((x) => x.field == null || ['input', 'a', 'b', 'upper', 'lower'].includes(x.field)) ? 'ok' : 'todo'}>
                <i className={`fa-solid ${validation.issues.every((x) => x.field == null || ['input', 'a', 'b', 'upper', 'lower'].includes(x.field)) ? 'fa-circle-check' : 'fa-circle'}`} />
                <div><strong>Parameters</strong><span>Periods and offsets are positive integers in range.</span></div>
              </li>
              <li className={steps.length <= (limits.MAX_STEPS || 20) ? 'ok' : 'todo'}>
                <i className={`fa-solid ${steps.length <= (limits.MAX_STEPS || 20) ? 'fa-circle-check' : 'fa-circle'}`} />
                <div><strong>Chain depth</strong><span>{steps.length} / {limits.MAX_STEPS || 20} steps{steps.length > (limits.WARN_STEPS || 15) ? ' — consider simplifying' : ''}.</span></div>
              </li>
            </ul>
            {validation.errors.length > 0 && (
              <ul className="ind-error-list">
                {validation.errors.slice(0, 6).map((msg, i) => (
                  <li key={i}><i className="fa-solid fa-circle-exclamation" />{msg}</li>
                ))}
              </ul>
            )}
            {validation.warnings.length > 0 && (
              <ul className="ind-warning-list">
                {validation.warnings.map((msg, i) => (
                  <li key={i}><i className="fa-solid fa-triangle-exclamation" />{msg}</li>
                ))}
              </ul>
            )}
          </div>

          <div className="strat-inspector-card ind-usage-card">
            <div className="strat-card-title">
              <span><i className="fa-solid fa-plug" /> Where it works</span>
            </div>
            <p><b>Chart:</b> Terminal → Indicators → Custom category (line, oscillator, histogram or band).</p>
            <p><b>Strategy Builder:</b> Saved indicators appear in the <b>CUSTOM</b> palette category and can be used in filters / IF conditions.</p>
            <p><b>Export:</b> JSON shares the same block structure and Pine Script export works for TradingView.</p>
            {outputDef && (
              <p className="ind-usage-note">Output block defaults come from your pipeline. Display name in the Output block is what appears in chart legends and the Strategy Builder selector.</p>
            )}
          </div>
        </aside>
      </div>

      {/* Add Step picker modal */}
      {pickerOpen && (
        <div className="strat-modal-bg open" onClick={(e) => { if (e.target === e.currentTarget) setPickerOpen(false); }}>
          <div className="strat-modal ind-picker-modal" ref={pickerRef} role="dialog" aria-modal="true" aria-labelledby="indPickerTitle">
            <header className="strat-modal-head">
              <div className="strat-modal-title">
                <span className="strat-modal-icon tone-blue"><i className="fa-solid fa-plus" /></span>
                <div>
                  <span className="strat-eyebrow">ADD STEP</span>
                  <h2 id="indPickerTitle">Choose a pipeline block</h2>
                </div>
              </div>
              <button type="button" className="strat-modal-x" onClick={() => setPickerOpen(false)} aria-label="Close">
                <i className="fa-solid fa-xmark" />
              </button>
            </header>
            <div className="strat-modal-body ind-picker-body">
              <div className="strat-search">
                <i className="fa-solid fa-magnifying-glass" />
                <input type="search" placeholder="Search blocks…" aria-label="Search blocks" value={pickerSearch} onChange={(e) => setPickerSearch(e.target.value)} />
              </div>
              <div className="ind-picker-cats" role="group" aria-label="Block category">
                {libCategories.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    className={`strat-cat-pill${pickerCategory === cat ? ' active' : ''}`}
                    aria-pressed={pickerCategory === cat}
                    onClick={() => setPickerCategory(cat)}
                  >
                    {cat === 'ALL' ? 'All' : catLabel(cat)}
                  </button>
                ))}
              </div>
              <div className="ind-picker-grid">
                {pickerBlocks.length === 0 && (
                  <div className="ind-picker-empty">
                    No blocks match{pickerSearch.trim() ? ` “${pickerSearch.trim()}”` : ''} in this category.
                  </div>
                )}
                {pickerBlocks.map(([type, def]) => (
                  <button
                    key={type}
                    type="button"
                    className="ind-picker-item"
                    onClick={() => { insertStep(type); setPickerOpen(false); }}
                  >
                    <span className="ind-picker-ic"><i className={def.icon} /></span>
                    <span>
                      <strong>{def.label}</strong>
                      <small>{catLabel(def.category)}</small>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Pine modal */}
      {pineOpen && (
        <div className="strat-modal-bg open" id="indPineModal" onClick={(e) => { if (e.target === e.currentTarget) setPineOpen(false); }}>
          <div className="strat-modal ind-pine-modal" ref={pineRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="indPineTitle">
            <div className="pine-modal-hdr">
              <span><i className="fa-solid fa-code" aria-hidden="true" /> <span id="indPineTitle">Pine Script Export</span></span>
              <button type="button" onClick={() => setPineOpen(false)} title="Close" aria-label="Close Pine Script export"><i className="fa-solid fa-xmark" /></button>
            </div>
            <pre className="strat-pine-out" tabIndex={0}>{preview.pineScript || '// Fix validation errors to generate Pine Script.'}</pre>
            <div className="pine-modal-ftr">
              <button type="button" className="strat-btn" onClick={copyPine}>Copy</button>
              <button type="button" className="strat-btn" onClick={() => window.open('https://www.tradingview.com/chart/', '_blank')}>TradingView ↗</button>
              <button type="button" className="strat-btn" onClick={() => setPineOpen(false)}>Close</button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className="strat-toast">{toast}</div>}
    </div>
  );
}
