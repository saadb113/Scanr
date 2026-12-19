import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useConfirm } from '../components/ConfirmDialog';
import { fetchBinanceKlines } from '../utils/bybit';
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

function paramsVisible(def, params) {
  return (def?.params || []).filter((p) => !p.showFor || !params?.indicator || p.showFor.includes(params.indicator));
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
  if ((params?.style || 'line') === 'band') outputKeys.push('fillOpacity');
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
  const cands = priorSteps.filter((s) => s.type !== 'OUTPUT');
  req.forEach((key, i) => {
    const cand = cands[cands.length - 1 - i] || cands[cands.length - 1];
    if (cand) inputs[key] = cand.id;
  });
  return { id: fixedId || uid(), type, params, inputs };
}

function starterSteps(blocks) {
  const s1 = { id: uid(), type: 'INPUT', params: { source: 'close' }, inputs: {} };
  const s2 = { id: uid(), type: 'SMA', params: { period: 14 }, inputs: { input: s1.id } };
  const outParams = { ...(blocks?.OUTPUT?.defaults || {}), style: 'line', label: 'SMA 14', color: '#8b7cff', thickness: 2 };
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

async function loadSampleCandles(symbol, tf) {
  try {
    const rows = await fetchBinanceKlines(symbol, tf, 180);
    const list = (rows || []).map((r) => ({
      time: Number(r[0]),
      open: Number(r[1]), high: Number(r[2]), low: Number(r[3]), close: Number(r[4]),
      volume: Number(r[5]) || 0,
    })).filter((c) => c.time > 0 && Number.isFinite(c.close));
    if (list.length > 10) return { list, source: 'Binance Futures · sample data' };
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
  const paneForced = !boolOut && (style === 'line' || style === 'band') && !overlapsPrice;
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
  const color = result?.meta?.color || '#8b7cff';
  const thickness = Math.max(1, Math.min(4, Number(result?.meta?.thickness) || 2));

  return (
    <div className="ind-preview-chart-wrap">
      <svg className="ind-preview-chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="Indicator preview chart">
        {/* price close line */}
        <path d={closeArea} fill="rgba(139,124,255,0.07)" />
        <path d={closeSegments[0]} fill="none" stroke="var(--ind-chart-close, rgba(214,216,230,0.55))" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
        {isSubPane && <line x1={padL} x2={W - padR} y1={indArea.top - 12} y2={indArea.top - 12} stroke="var(--ind-chart-grid, rgba(255,255,255,0.08))" />}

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
  const [libCategory, setLibCategory] = useState('ALL');
  const [blockSearch, setBlockSearch] = useState('');
  const [collapsedCats, setCollapsedCats] = useState(() => new Set());
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerSearch, setPickerSearch] = useState('');
  const [dragStepId, setDragStepId] = useState(null);
  const [dragOverIndex, setDragOverIndex] = useState(null);
  const [previewOpen, setPreviewOpen] = useState(true);
  const [previewSymbol, setPreviewSymbol] = useState('BTCUSDT');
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

  // Sample candles for preview
  useEffect(() => {
    let cancelled = false;
    setCandleLoading(true);
    loadSampleCandles(previewSymbol, previewTf).then(({ list, source }) => {
      if (cancelled) return;
      setCandles(list);
      setCandleSource(source);
      setCandleLoading(false);
    });
    return () => { cancelled = true; };
  }, [previewSymbol, previewTf]);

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

  const blocksByCategory = useMemo(() => {
    if (!blocks) return {};
    const map = {};
    categories.forEach((cat) => {
      map[cat] = Object.entries(blocks).filter(([, def]) => def.category === cat);
    });
    return map;
  }, [blocks, categories]);

  const visibleLibrary = useMemo(() => {
    if (!blocks) return [];
    const q = blockSearch.trim().toLowerCase();
    return categories
      .filter((cat) => libCategory === 'ALL' || cat === libCategory)
      .map((cat) => ({
        cat,
        items: (blocksByCategory[cat] || []).filter(([, def]) => {
          if (!q) return true;
          return def.label.toLowerCase().includes(q) || cat.toLowerCase().includes(q);
        }),
      }))
      .filter((group) => group.items.length > 0);
  }, [blocks, blocksByCategory, blockSearch, libCategory, categories]);

  const pickerBlocks = useMemo(() => {
    if (!blocks) return [];
    const q = pickerSearch.trim().toLowerCase();
    return Object.entries(blocks).filter(([, def]) => {
      if (!q) return true;
      return def.label.toLowerCase().includes(q) || def.category.toLowerCase().includes(q);
    });
  }, [blocks, pickerSearch]);

  // ── Step mutations ──────────────────────────────────────────────────
  const updateStep = useCallback((id, updater) => {
    setSteps((prev) => prev.map((step) => (step.id === id ? updater(step) : step)));
  }, []);

  const insertStep = useCallback((type) => {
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
    const before = outIdx >= 0 ? prev.slice(0, outIdx) : prev;
    const after = outIdx >= 0 ? prev.slice(outIdx) : [];
    const step = makeStep(type, blocks, before);
    // Auto-wire the newly added step as the Output's input (sequential UX).
    if (after.length) {
      const outStep = after[0];
      const outParams = { ...(blocks.OUTPUT?.defaults || {}), ...(outStep.params || {}) };
      const style = outParams.style || 'line';
      const inputs = { ...(outStep.inputs || {}) };
      if (style === 'band') {
        if (!inputs.upper || inputs.upper === step.id) inputs.upper = step.id;
        else inputs.lower = step.id;
      } else {
        inputs.input = step.id;
      }
      after[0] = { ...outStep, inputs };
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
        if (existing && prior.some((c) => c.id === existing)) inputs[key] = existing;
        else {
          const cand = prior[prior.length - 1 - ki] || prior[prior.length - 1];
          if (cand) inputs[key] = cand.id;
        }
      });
      return { ...step, type, params, inputs };
    }));
  }, [blocks]);

  const setParam = useCallback((id, key, value) => {
    setSteps((prev) => prev.map((step, idx) => {
      if (step.id !== id) return step;
      const params = { ...(step.params || {}), [key]: value };
      let inputs = { ...(step.inputs || {}) };
      if (step.type === 'OUTPUT' && key === 'style') {
        const prior = prev.slice(0, idx).filter((s) => s.type !== 'OUTPUT');
        if (value === 'band') {
          if (!inputs.upper) inputs.upper = (prior[prior.length - 2] || prior[prior.length - 1])?.id || '';
          if (!inputs.lower) inputs.lower = prior[prior.length - 1]?.id || '';
          delete inputs.input;
        } else {
          if (!inputs.input) inputs.input = prior[prior.length - 1]?.id || '';
          delete inputs.upper; delete inputs.lower;
        }
      }
      return { ...step, params, inputs };
    }));
  }, []);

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
      setSteps((prev) => {
        const from = prev.findIndex((s) => s.id === stepId);
        if (from < 0) return prev;
        const next = [...prev];
        const [moved] = next.splice(from, 1);
        const target = Math.max(0, Math.min(next.length, index));
        next.splice(target, 0, moved);
        return next;
      });
      return;
    }
    if (blockType && blocks?.[blockType]) insertStep(blockType);
  }, [blocks, insertStep]);

  const onDropAtEnd = useCallback((e) => {
    e.preventDefault();
    setDragOverIndex(null);
    const stepId = e.dataTransfer.getData('ind-step-id');
    const blockType = e.dataTransfer.getData('ind-block-type');
    setDragStepId(null);
    if (stepId) {
      setSteps((prev) => {
        const from = prev.findIndex((s) => s.id === stepId);
        if (from < 0) return prev;
        const next = [...prev];
        const [moved] = next.splice(from, 1);
        next.push(moved);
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

  return (
    <div className="strat-page ind-page">
      {/* Toolbar */}
      <div className="strat-toolbar">
        <div className="strat-name-wrap">
          <span className="strat-eyebrow">INDICATOR BUILDER</span>
          <div className="strat-name-line">
            <input
              className="strat-name-input"
              type="text"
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
        {/* LEFT palette */}
        <aside className="strat-lib-outer ind-lib">
          <div className="strat-lib-heading">
            <div>
              <span className="strat-eyebrow">STEP PALETTE</span>
              <h2>Pipeline blocks</h2>
            </div>
            <span className="strat-lib-count">{Object.keys(blocks).length}</span>
          </div>
          <div className="strat-search">
            <i className="fa-solid fa-magnifying-glass" aria-hidden="true" />
            <input
              type="search"
              placeholder="Search blocks…"
              aria-label="Search blocks"
              value={blockSearch}
              onChange={(e) => setBlockSearch(e.target.value)}
            />
          </div>
          <div className="strat-cat-filter">
            {libCategories.map((cat) => (
              <button
                key={cat}
                type="button"
                className={`strat-cat-pill${libCategory === cat ? ' active' : ''}`}
                onClick={() => setLibCategory(cat)}
              >
                {cat === 'ALL' ? 'All' : cat}
              </button>
            ))}
          </div>
          <div className="strat-library">
            {visibleLibrary.length === 0 && (
              <div className="strat-lib-empty">No blocks match "{blockSearch}".</div>
            )}
            {visibleLibrary.map(({ cat, items }) => {
              const collapsed = collapsedCats.has(cat) && !blockSearch.trim();
              return (
                <div key={cat}>
                  <div className={`strat-lib-cat${collapsed ? ' collapsed' : ''}`} onClick={() => {
                    setCollapsedCats((prev) => {
                      const next = new Set(prev);
                      if (next.has(cat)) next.delete(cat); else next.add(cat);
                      return next;
                    });
                  }}>
                    {cat}<span className="cat-arrow">▾</span>
                  </div>
                  {!collapsed && items.map(([type, def]) => (
                    <div
                      key={type}
                      className="strat-lib-block"
                      draggable
                      role="button"
                      tabIndex={0}
                      aria-label={`Add ${def.label} block`}
                      title="Click to add a step, or drag onto the pipeline"
                      onDragStart={(e) => {
                        e.dataTransfer.setData('ind-block-type', type);
                        e.dataTransfer.effectAllowed = 'copy';
                      }}
                      onClick={() => addFromPalette(type)}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); addFromPalette(type); } }}
                    >
                      <span className="blk-icon"><i className={def.icon} /></span>
                      <span className="blk-label">{def.label}</span>
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
          <div className="strat-lib-foot">
            <i className="fa-regular fa-lightbulb" aria-hidden="true" />
            <span>Click or drag a block into the pipeline. Each step can reference any earlier step.</span>
          </div>
        </aside>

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
                              <optgroup key={cat} label={cat}>
                                {Object.entries(blocks).filter(([, d]) => d.category === cat).map(([type, d]) => (
                                  <option key={type} value={type}>{d.label}</option>
                                ))}
                              </optgroup>
                            ))}
                          </select>
                          <span className="ind-step-summary">{stepSummary(step, blocks)}</span>
                        </>
                      ) : (
                        <div className="ind-collapsed-summary">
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
                                  <option value="">Select step…</option>
                                  {priorSteps.map((cand, ci) => (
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
                                    <input type="color" value={raw || '#8b7cff'} onChange={(e) => setParam(step.id, p.key, e.target.value)} />
                                    <code>{raw || '#8b7cff'}</code>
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
              <button type="button" className="strat-btn primary ind-add-step" onClick={() => { setPickerSearch(''); setPickerOpen(true); }}>
                <i className="fa-solid fa-plus" /> Add Step
              </button>
            </div>
          </div>

          <div className="strat-canvas-status">
            <span>
              <i className={`fa-solid ${validation.ok ? 'fa-circle-check' : 'fa-circle-exclamation'}`} style={!validation.ok ? { color: 'var(--s-red)' } : undefined} />
              <strong>{validation.ok ? 'Indicator valid' : `${validation.errors.length} issue${validation.errors.length === 1 ? '' : 's'} to fix`}</strong>
            </span>
            <span><i className="fa-solid fa-keyboard" /> Click palette to add · drag ⋮⋮ to reorder</span>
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
                    {SAMPLE_SYMBOLS.map((s) => <option key={s} value={s}>{s}</option>)}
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
                      <span className="ind-legend-dot" style={{ background: result.meta?.color || '#8b7cff' }} />
                      <strong>{result.meta?.label || name || 'Indicator'}</strong>
                      <span className="ind-legend-style">{result.style}{result.autoPane ? ' · own pane' : ''}</span>
                      {latestValue != null && (
                        <code>{Number(latestValue).toLocaleString('en-US', { maximumFractionDigits: 4 })}</code>
                      )}
                    </div>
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
          <div className="strat-modal ind-picker-modal" role="dialog" aria-modal="true" aria-labelledby="indPickerTitle">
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
                <input type="search" placeholder="Search blocks…" value={pickerSearch} autoFocus onChange={(e) => setPickerSearch(e.target.value)} />
              </div>
              <div className="ind-picker-grid">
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
                      <small>{def.category}</small>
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
          <div className="strat-modal ind-pine-modal">
            <div className="pine-modal-hdr">
              <span><i className="fa-solid fa-code" /> Pine Script Export</span>
              <button type="button" onClick={() => setPineOpen(false)} title="Close"><i className="fa-solid fa-xmark" /></button>
            </div>
            <pre className="strat-pine-out">{preview.pineScript || '// Fix validation errors to generate Pine Script.'}</pre>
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
