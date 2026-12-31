import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useConfirm } from '../components/ConfirmDialog';
import useFocusTrap from '../utils/useFocusTrap';
import { BLOCK_DEFS, PINE_UNSUPPORTED_BLOCKS } from '../utils/strategyBlocks';
import './Strategy.css';

// ── Custom Indicator Builder blocks ─────────────────────────────────────
// Saved custom indicators are registered dynamically as condition blocks
// (type `CUSTOM:<mongoId>`) so they can be dropped into filters, IF conditions
// and exit conditions just like built-in RSI / MACD blocks.
const CUSTOM_BLOCK_PREFIX = 'CUSTOM:';
const customIndicatorMeta = {};
// STRAT-15: pristine built-in catalogue. Custom blocks are rebuilt from this
// snapshot on every load so registrations never leak across users/sessions.
const BUILTIN_BLOCK_DEFS = { ...BLOCK_DEFS };

function registerCustomIndicatorBlocks(indicators) {
  Object.keys(BLOCK_DEFS).forEach((key) => { delete BLOCK_DEFS[key]; });
  Object.assign(BLOCK_DEFS, BUILTIN_BLOCK_DEFS);
  Object.keys(customIndicatorMeta).forEach((key) => { delete customIndicatorMeta[key]; });
  (indicators || []).forEach((ind) => {
    const id = String(ind._id || '');
    if (!id) return;
    const label = ind.name || 'Custom Indicator';
    const icon = String(ind.icon || '').trim() || '📈';
    // Prefer the backend namespaced embed (unique vars per indicator,
    // bandRead honoured, honest stub for SMC/unsupported). Fall back to
    // stripping the standalone Pine only for older payloads.
    const embed = ind.pineEmbed;
    let meta;
    if (embed && Array.isArray(embed.lines)) {
      meta = {
        name: label,
        outputVar: embed.outputVar,
        bodyLines: embed.unsupported ? [] : embed.lines,
        unsupported: Boolean(embed.unsupported),
        unsupportedReason: embed.reason || null,
      };
    } else {
      const pineLines = String(ind.pineScript || '').split('\n').filter((line) => {
        const trimmed = line.trim();
        if (!trimmed) return false;
        if (trimmed.startsWith('//@version')) return false;
        if (/^indicator\(/.test(trimmed)) return false;
        if (/^(plot|hline|fill)\(/.test(trimmed)) return false;
        if (/^\w+\s*=\s*plot\(/.test(trimmed)) return false;
        return true;
      });
      const stubbed = pineLines.some((line) => /WARNING:|RESEARCH|not exportable|look-ahead/i.test(line))
        || pineLines.length === 0;
      meta = {
        name: label,
        outputVar: ind.pineOutputVar || `custom_${id.replace(/[^a-z0-9]/gi, '')}`,
        bodyLines: stubbed ? [] : pineLines,
        unsupported: stubbed,
        unsupportedReason: stubbed ? 'no exportable Pine body (SMC/unsupported indicator)' : null,
      };
    }
    customIndicatorMeta[id] = meta;
    BLOCK_DEFS[`${CUSTOM_BLOCK_PREFIX}${id}`] = {
      label,
      icon,
      category: 'CUSTOM',
      zones: ['filters', 'conditions'],
      defaults: { condition: '>', value: 0 },
      params: [
        {
          key: 'condition', label: 'Condition', type: 'select',
          options: [
            { value: '>', label: 'Value >' },
            { value: '<', label: 'Value <' },
            { value: '>=', label: 'Value ≥' },
            { value: '<=', label: 'Value ≤' },
            { value: '=', label: 'Value =' },
            { value: 'cross_above', label: 'Crosses above' },
            { value: 'cross_below', label: 'Crosses below' },
            { value: 'rising', label: 'Rising' },
            { value: 'falling', label: 'Falling' },
          ],
        },
        { key: 'value', label: 'Compare Value', type: 'number', min: -1000000000, max: 1000000000, step: 'any' },
      ],
      summary: (p) => `${label}${ind.output?.style === 'band' ? ` (band ${ind.output?.bandRead || 'upper'})` : ''} ${p?.condition || '>'} ${p?.value ?? 0}`,
    };
  });
}

const LIB_CATEGORIES = ['CUSTOM', 'INDICATORS', 'SIGNALS', 'PRICE ACTION', 'SMC', 'TREND', 'TIME', 'ACTIONS', 'LOGIC'];
const CATEGORY_LABELS = { SMC: 'SMART MONEY' };
const categoryLabel = (cat) => CATEGORY_LABELS[cat] || cat;
const CATEGORY_ICONS = {
  CUSTOM: 'fa-wand-magic-sparkles',
  INDICATORS: 'fa-chart-line',
  SIGNALS: 'fa-bolt',
  'PRICE ACTION': 'fa-chart-simple',
  TREND: 'fa-arrow-trend-up',
  TIME: 'fa-clock',
  ACTIONS: 'fa-play',
  LOGIC: 'fa-code-branch',
};
const CATEGORY_TONES = {
  CUSTOM: 'blue',
  INDICATORS: 'violet',
  SIGNALS: 'blue',
  'PRICE ACTION': 'amber',
  TREND: 'green',
  TIME: 'cyan',
  ACTIONS: 'green',
  LOGIC: 'indigo',
};
const STRAT_TIMEFRAMES = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '1d'];

function newId(prefix) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function emptyIfBlocks() {
  return [{ id: 'if_main', type: 'if', timeframe: '5m', conditions: [], actions: [], children: [] }];
}

const LEGACY_CONDITION_ALIASES = { MA_CROSS: 'EMA_CROSS', PRICE_MA: 'PRICE_EMA', ATR_FILTER: 'ATR', VOLUME: 'VOLUME_SPIKE' };
function normalizeBlock(b) {
  const out = { ...b };
  if (LEGACY_CONDITION_ALIASES[out.type]) out.type = LEGACY_CONDITION_ALIASES[out.type];
  if (!out.id) out.id = newId('blk');
  out.params = { ...(BLOCK_DEFS[out.type]?.defaults || {}), ...(out.params || {}) };
  if (!out.operator) out.operator = 'AND';
  return out;
}

function normalizeIfBlock(ib) {
  const out = { ...ib };
  out.id = out.id || newId('if');
  out.type = out.type || 'if';
  out.timeframe = out.timeframe || '5m';
  out.conditions = (out.conditions || []).map(normalizeBlock);
  out.actions = (out.actions || []).map(normalizeBlock);
  out.children = (out.children || []).map(normalizeIfBlock);
  return out;
}

// "btc, ethusdt" -> ['BTCUSDT', 'ETHUSDT']: uppercase, no separators, and a
// missing quote currency is filled in so the bot and backtester get a pair
// Binance actually lists. Forex keeps OANDA's canonical BASE_QUOTE shape.
function parseCoins(text, isForex = false) {
  const parts = String(text || '').split(/[\s,;]+/).map((s) => s.trim().toUpperCase()).filter(Boolean);
  if (isForex) {
    const list = parts.map((part) => {
      let s = part.replace(/^OANDA:/, '').replace(/[^A-Z0-9_/-]/g, '').replace(/[/-]/g, '_');
      if (/^[A-Z]{6}$/.test(s)) s = `${s.slice(0, 3)}_${s.slice(3)}`;
      return s;
    }).filter((s) => /^[A-Z0-9]{2,6}_[A-Z0-9]{2,5}$/.test(s) || /^X(AU|AG|PT|PD)_[A-Z]{3}$/.test(s));
    return [...new Set(list)].slice(0, 20);
  }
  return [...new Set(
    parts
      .map((part) => part.replace(/[^A-Z0-9]/g, ''))
      .filter(Boolean)
      .map((sym) => (!sym.endsWith('USDT') && sym.length <= 10 ? `${sym}USDT` : sym)),
  )].slice(0, 20);
}

// Old saved strategies used five separate action/risk blocks. The builder now
// exposes a single Enter Position block, so legacy actions are folded into it
// when a strategy is opened. Legacy execution support stays in the backend.
const LEGACY_ACTION_TYPES = new Set(['ENTER_LONG', 'ENTER_SHORT', 'STOP_LOSS', 'TAKE_PROFIT', 'POSITION_SIZE']);

function migrateLegacyActions(actions) {
  if (!Array.isArray(actions) || actions.length === 0) return { actions: actions || [], migrated: false, warnings: [] };
  const legacy = actions.filter((block) => LEGACY_ACTION_TYPES.has(block.type));
  if (legacy.length === 0) return { actions, migrated: false, warnings: [] };

  const warnings = [];
  const withoutLegacy = actions.filter((block) => !LEGACY_ACTION_TYPES.has(block.type));
  if (actions.some((block) => block.type === 'ENTER_POSITION')) {
    warnings.push('Legacy SL/TP/size blocks sat beside an Enter Position block and were removed; the Enter Position risk settings were kept unchanged. Review them before saving.');
    return { actions: withoutLegacy, migrated: true, warnings };
  }

  const dir = actions.find((block) => block.type === 'ENTER_LONG' || block.type === 'ENTER_SHORT');
  const size = actions.find((block) => block.type === 'POSITION_SIZE');
  const legacySl = actions.find((block) => block.type === 'STOP_LOSS');
  const legacyTp = actions.find((block) => block.type === 'TAKE_PROFIT');
  if (!dir && !size) {
    warnings.push('Legacy risk blocks had no entry block and were removed. Add an Enter Position block with explicit stop/target before saving.');
    return { actions: withoutLegacy, migrated: true, warnings };
  }

  // STRAT-06: lossless mapping only. Points stops cannot be converted to PnL
  // without the live price/quantity, RR needs an anchor distance, and signal
  // levels have no Enter Position equivalent — none of these are invented.
  // Unmappable risk is flagged for explicit review instead of fabricated.
  const anchor = dir || size;
  const sizeValue = Number(size?.params?.value) > 0 ? Number(size.params.value) : 2;
  const sizeType = size?.params?.type === 'fixed_usdt' ? 'fixed_usdt' : 'pct_capital';
  const params = {
    ...(BLOCK_DEFS.ENTER_POSITION?.defaults || {}),
    direction: dir?.type === 'ENTER_SHORT' ? 'short' : 'long',
    sizeType,
    sizeValue,
    leverage: 1,
    slPnl: 0,
    tpPnl: 0,
  };
  const slType = legacySl?.params?.type;
  const tpType = legacyTp?.params?.type;
  if (legacySl && slType === 'points' && Number(legacySl.params.value) > 0) {
    warnings.push(`Legacy stop was ${legacySl.params.value} price points from entry. Enter Position stops are PnL/%/ATR based, so set the stop explicitly — it was not converted or invented.`);
  } else if (legacySl && slType === 'signal') {
    warnings.push('Legacy stop came from the TradingView alert level, which Enter Position does not reproduce. Set an explicit stop before saving.');
  } else if (legacySl && slType === 'rr') {
    warnings.push('Legacy stop was an RR multiple with no anchor distance in the new model. Set the stop (and TP RR multiple) explicitly before saving.');
  }
  if (legacyTp && tpType === 'rr' && Number(legacyTp.params.value) > 0) {
    params.tpMode = 'rr';
    params.tpRr = Number(legacyTp.params.value);
  } else if (legacyTp && tpType === 'points' && Number(legacyTp.params.value) > 0) {
    warnings.push(`Legacy target was ${legacyTp.params.value} price points from entry. Set the target explicitly — it was not converted or invented.`);
  } else if (legacyTp && tpType === 'signal') {
    warnings.push('Legacy target came from the TradingView alert level, which Enter Position does not reproduce. Set an explicit target before saving.');
  }
  if (!legacySl) warnings.push('Migrated entry has no stop-loss. Add one before saving, especially if you use leverage.');

  const entry = {
    id: anchor.id || newId('blk'),
    type: 'ENTER_POSITION',
    operator: anchor.operator || 'AND',
    params,
  };
  const index = Math.min(actions.indexOf(anchor), withoutLegacy.length);
  withoutLegacy.splice(index, 0, entry);
  return { actions: withoutLegacy, migrated: true, warnings };
}

function migrateLegacyCanvas(canvas) {
  let migrated = false;
  const warnings = [];
  const walk = (chain) => (chain || []).map((ifBlock) => {
    const result = migrateLegacyActions(ifBlock.actions);
    if (result.migrated) migrated = true;
    warnings.push(...(result.warnings || []));
    return { ...ifBlock, actions: result.actions, children: walk(ifBlock.children) };
  });
  return { canvas: { ...canvas, ifBlocks: walk(canvas.ifBlocks) }, migrated, warnings };
}

function collectIfTimeframes(chain, set = new Set()) {
  for (const block of chain || []) {
    if (block.timeframe) set.add(block.timeframe);
    collectIfTimeframes(block.children || [], set);
  }
  return set;
}

function findIfInChain(chain, id) {
  for (const block of chain || []) {
    if (block.id === id) return block;
    const found = findIfInChain(block.children || [], id);
    if (found) return found;
  }
  return null;
}

function getIfDepth(chain, id, depth = 1) {
  for (const block of chain || []) {
    if (block.id === id) return depth;
    const found = getIfDepth(block.children || [], id, depth + 1);
    if (found) return found;
  }
  return 0;
}

function updateIfInChain(chain, id, updater) {
  return (chain || []).map((block) => {
    if (block.id === id) return updater(block);
    return { ...block, children: updateIfInChain(block.children || [], id, updater) };
  });
}

function getZoneArray(canvas, zoneKey) {
  if (zoneKey === 'filters') return canvas.filters;
  if (zoneKey === 'exit') return canvas.exitConditions;
  if (zoneKey.startsWith('if:')) {
    const parts = zoneKey.split(':');
    const ifb = findIfInChain(canvas.ifBlocks, parts[1]);
    return ifb ? ifb[parts[2]] : null;
  }
  return null;
}

function setZoneArray(canvas, zoneKey, newArr) {
  if (zoneKey === 'filters') return { ...canvas, filters: newArr };
  if (zoneKey === 'exit') return { ...canvas, exitConditions: newArr };
  if (zoneKey.startsWith('if:')) {
    const parts = zoneKey.split(':');
    return {
      ...canvas,
      ifBlocks: updateIfInChain(canvas.ifBlocks, parts[1], (block) => ({
        ...block,
        [parts[2]]: newArr,
      })),
    };
  }
  return canvas;
}

function findBlockInCanvas(canvas, blockId) {
  const zones = [
    { arr: canvas.filters, key: 'filters' },
    { arr: canvas.exitConditions, key: 'exit' },
  ];
  const walk = (chain) => {
    for (const ifb of chain || []) {
      zones.push({ arr: ifb.conditions, key: `if:${ifb.id}:conditions` });
      zones.push({ arr: ifb.actions, key: `if:${ifb.id}:actions` });
      walk(ifb.children || []);
    }
  };
  walk(canvas.ifBlocks);
  for (const { arr, key } of zones) {
    const block = arr.find((b) => b.id === blockId);
    if (block) return { block, zoneKey: key };
  }
  return null;
}

function computeMobileZones(blockType, canvas) {
  const def = BLOCK_DEFS[blockType];
  if (!def) return [];
  const zones = [];
  const isLogicBlock = ['IF', 'ELSE_IF', 'ELSE'].includes(blockType);

  if (def.zones.includes('filters')) {
    zones.push({
      key: 'filters',
      label: '📋 Filters',
      title: 'Filters',
      desc: 'All must pass before IF blocks run',
      icon: 'fa-filter',
      tone: 'violet',
    });
  }
  const walk = (chain, depth) => {
    for (const ifb of chain || []) {
      const typeLabel = ifb.type === 'if' ? `IF${depth > 1 ? ` ${depth}` : ''}` : ifb.type === 'elseif' ? 'ELSE IF' : 'ELSE';
      const emoji = ifb.type === 'if' ? '🔵' : ifb.type === 'elseif' ? '🟡' : '⚫';
      if (!isLogicBlock && ifb.type !== 'else' && def.zones.includes('conditions')) {
        zones.push({
          key: `if:${ifb.id}:conditions`,
          label: `${emoji} ${typeLabel} — Conditions`,
          title: `${typeLabel} conditions`,
          desc: 'Decides whether this branch runs',
          icon: 'fa-code-branch',
          tone: ifb.type === 'elseif' ? 'amber' : 'blue',
        });
      }
      if (def.zones.includes('actions') && (!isLogicBlock || depth < 3)) {
        zones.push({
          key: `if:${ifb.id}:actions`,
          label: isLogicBlock ? `🧩 Inside ${typeLabel} — THEN` : `⚡ ${typeLabel} — Actions`,
          title: isLogicBlock ? `Inside ${typeLabel} · THEN` : `${typeLabel} actions`,
          desc: ifb.type === 'else' ? 'Runs when earlier branches fail' : 'Runs when the conditions are met',
          icon: 'fa-bolt',
          tone: ifb.type === 'elseif' ? 'amber' : 'green',
        });
      }
      walk(ifb.children || [], depth + 1);
    }
  };
  walk(canvas.ifBlocks, 1);
  if (!isLogicBlock && def.zones.includes('conditions')) {
    zones.push({
      key: 'exit',
      label: '🚪 Exit Conditions',
      title: 'Exit Conditions',
      desc: 'Closes the position when met',
      icon: 'fa-right-from-bracket',
      tone: 'amber',
    });
  }

  // Two ELSE IF branches produce the same label, so the picker could not tell
  // one "ELSE IF - Actions" row from the other. Number the repeats.
  const seen = new Map();
  for (const zone of zones) {
    const base = zone.label;
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    if (n > 1) {
      zone.label = `${base} (${n})`;
      zone.title = `${zone.title} (${n})`;
    }
  }
  return zones;
}

// The canvas is a nested IF chain, but the right-hand inspector only needs a
// flat view of it. Keep this pure so it can be memoized on canvas changes.
function flattenCanvas(canvas) {
  const conditions = [];
  const actions = [];
  const walk = (chain) => {
    for (const ib of chain || []) {
      conditions.push(...(ib.conditions || []));
      actions.push(...(ib.actions || []));
      walk(ib.children || []);
    }
  };
  walk(canvas.ifBlocks);
  return {
    filters: canvas.filters || [],
    conditions,
    actions,
    exits: canvas.exitConditions || [],
  };
}

function findEntryBlock(actions) {
  return actions.find((b) => b.type === 'ENTER_POSITION')
    || actions.find((b) => b.type === 'ENTER_LONG' || b.type === 'ENTER_SHORT')
    || null;
}

function pineOp(op) { return op === '=' ? '==' : op; }

// ── Pine Script generator ────────────────────────────────────────────────
// Faithful-or-honest rule: every mode either exports the same logic Scanr
// evaluates, or exports `false`/`na` with a WARNING header. Stale builder
// defaults (e.g. slPnl/tpPnl left over after switching stop mode) are never
// read unless that mode is actually selected.
function pineNum(value, fallback = 0) {
  const n = Number(value);
  return String(Number.isFinite(n) ? n : fallback);
}
function pineInt(value, fallback) {
  return Math.max(1, Math.round(Number(value) || fallback));
}
function pineStr(value) {
  return `"${String(value ?? '').replace(/[\r\n]+/g, ' ').replace(/\\/g, '/').replace(/"/g, "'")}"`;
}
// Engine compareValue '=' is tolerant equality (0.5% relative, 1e-6 floor);
// custom-indicator '=' uses a 1e-9 floor.
function pineCompare(expr, op, thr, eqFloor = '0.000001') {
  if (op === '=') return `(math.abs(${expr} - ${thr}) < math.max(${eqFloor}, math.abs(${thr}) * 0.005))`;
  if (['<', '>', '<=', '>='].includes(op)) return `${expr} ${op} ${thr}`;
  return 'false';
}
const pineKey = (value) => String(value).replace(/[^a-zA-Z0-9]/g, '_');
const TF_TO_PINE_PERIOD = {
  '1m': '1', '3m': '3', '5m': '5', '15m': '15', '30m': '30',
  '1h': '60', '2h': '120', '4h': '240', '1d': '1D', '1w': '1W', '1D': '1D', '1W': '1W',
};
const TF_TO_PINE_SECURITY = {
  '1m': '1', '3m': '3', '5m': '5', '15m': '15', '30m': '30',
  '1h': '60', '2h': '120', '4h': '240', '1d': 'D', '1w': 'W', '1D': 'D', '1W': 'W',
};

// Deterministic series variable names keyed by (type, params) so duplicate
// blocks with different parameters never collapse onto the first block's
// series (RSI 7 + RSI 21, ATR 30, CCI 10 + CCI 30, …).
const pineVars = {
  rsi: (p) => `rsi_${pineInt(p.period, 14)}`,
  macdHist: (p) => `macdHist_${pineInt(p.fastPeriod, 12)}_${pineInt(p.slowPeriod, 26)}_${pineInt(p.signalPeriod, 9)}`,
  ma: (type, period) => `${type === 'SMA' ? 'sma' : 'ema'}_${pineInt(period, 20)}`,
  bbUpper: (p) => `bbU_${pineInt(p.period, 20)}_${pineKey(pineNum(p.mult, 2))}`,
  bbLower: (p) => `bbL_${pineInt(p.period, 20)}_${pineKey(pineNum(p.mult, 2))}`,
  atr: (period) => `atr_${pineInt(period, 14)}`,
  stochK: (p) => `stochK_${pineInt(p.kPeriod, 14)}_${pineInt(p.dPeriod, 3)}`,
  stochD: (p) => `stochD_${pineInt(p.kPeriod, 14)}_${pineInt(p.dPeriod, 3)}`,
  adx: (p) => `adx_${pineInt(p.period, 14)}`,
  diPlus: (p) => `diPlus_${pineInt(p.period, 14)}`,
  diMinus: (p) => `diMinus_${pineInt(p.period, 14)}`,
  stDir: (p) => `stDir_${pineInt(p.period, 10)}_${pineKey(pineNum(p.multiplier, 3))}`,
  ichi: (p, part) => `ichi${part}_${pineInt(p.tenkan, 9)}_${pineInt(p.kijun, 26)}_${pineInt(p.senkouB, 52)}`,
  vwap: (p) => (p.vwapType === 'session' ? 'vwapSession' : `vwap_${pineInt(p.period, 20)}`),
  stochRsiK: (p) => `srsiK_${pineInt(p.rsiPeriod, 14)}_${pineInt(p.stochPeriod, 14)}_${pineInt(p.kPeriod, 3)}_${pineInt(p.dPeriod, 3)}`,
  stochRsiD: (p) => `srsiD_${pineInt(p.rsiPeriod, 14)}_${pineInt(p.stochPeriod, 14)}_${pineInt(p.kPeriod, 3)}_${pineInt(p.dPeriod, 3)}`,
  cci: (p) => `cci_${pineInt(p.period, 20)}`,
  wpr: (p) => `wpr_${pineInt(p.period, 14)}`,
  mfi: (p) => `mfi_${pineInt(p.period, 14)}`,
  obvEma: (p) => `obvEma_${pineInt(p.emaPeriod, 20)}`,
  psar: (p) => `psar_${pineKey(pineNum(p.step, 0.02))}_${pineKey(pineNum(p.max, 0.2))}`,
  psarUp: (p) => `psarUp_${pineKey(pineNum(p.step, 0.02))}_${pineKey(pineNum(p.max, 0.2))}`,
  mtf: (tf) => `mtf${String(tf || '4h').replace(/[^a-zA-Z0-9]/g, '')}`,
};

function mtfTrendPine(tf, direction) {
  const v = pineVars.mtf(tf);
  const bull = `(${v}Bars >= 100 and ${v}Close > ${v}Ema50 * 1.002)`;
  const bear = `(${v}Bars >= 100 and ${v}Close < ${v}Ema50 * 0.998)`;
  if (direction === 'bullish') return bull;
  if (direction === 'bearish') return bear;
  return `(${bull} or ${bear})`;
}

function blockToPine(block, ctx = {}) {
  const p = block.params || {};
  let expr;
  if (String(block.type || '').startsWith(CUSTOM_BLOCK_PREFIX)) {
    const id = block.type.slice(CUSTOM_BLOCK_PREFIX.length);
    const meta = customIndicatorMeta[id];
    if (!meta || meta.unsupported || !meta.bodyLines?.length) {
      const why = meta?.unsupportedReason || 'custom indicator Pine body unavailable';
      expr = `false // WARNING: custom indicator "${meta?.name || id}" not exportable to Pine (${why}); Scanr-only`;
    } else {
      const varName = meta.outputVar;
      const op = p.condition || '>';
      const value = pineNum(p.value, 0);
      if (op === 'cross_above') expr = `ta.crossover(${varName}, ${value})`;
      else if (op === 'cross_below') expr = `ta.crossunder(${varName}, ${value})`;
      else if (op === 'rising') expr = `(not na(${varName}) and not na(${varName}[1]) and ${varName} > ${varName}[1])`;
      else if (op === 'falling') expr = `(not na(${varName}) and not na(${varName}[1]) and ${varName} < ${varName}[1])`;
      else expr = pineCompare(varName, op, value, '0.000000001');
    }
  } else if (PINE_UNSUPPORTED_BLOCKS.includes(block.type)) {
    expr = `false // WARNING: UNSUPPORTED in Pine export: ${BLOCK_DEFS[block.type]?.label || block.type} (Scanr-only; remove or replace before relying on this export)`;
  } else {
    const mt = p.maType === 'SMA' ? 'SMA' : 'EMA';
    switch (block.type) {
      case 'RSI': expr = pineCompare(pineVars.rsi(p), p.condition || '<', pineNum(p.value, 30)); break;
      case 'RSI_CROSS': {
        // Engine: prev < level and now >= level (strict prev, inclusive now).
        const v = pineVars.rsi(p);
        const lvl = pineNum(p.level, 50);
        expr = p.direction === 'cross_below'
          ? `(${v}[1] > ${lvl} and ${v} <= ${lvl})`
          : `(${v}[1] < ${lvl} and ${v} >= ${lvl})`;
        break;
      }
      case 'MACD_CROSS': {
        const h = pineVars.macdHist(p);
        expr = p.direction === 'bearish' ? `(${h} < 0 and ${h}[1] >= 0)` : `(${h} > 0 and ${h}[1] <= 0)`;
        break;
      }
      case 'MACD_HIST': expr = p.condition === 'below' ? `${pineVars.macdHist(p)} < 0` : `${pineVars.macdHist(p)} > 0`; break;
      case 'EMA_CROSS':
      case 'MA_CROSS': {
        const f = pineVars.ma(mt, p.fastPeriod ?? 12);
        const s = pineVars.ma(mt, p.slowPeriod ?? 26);
        expr = p.mode === 'cross'
          ? (p.direction === 'below' ? `ta.crossunder(${f}, ${s})` : `ta.crossover(${f}, ${s})`)
          : (p.direction === 'below' ? `${f} < ${s}` : `${f} > ${s}`);
        break;
      }
      case 'PRICE_EMA':
      case 'PRICE_MA': {
        const m = pineVars.ma(mt, p.period ?? 200);
        expr = p.mode === 'cross'
          ? (p.direction === 'below' ? `ta.crossunder(close, ${m})` : `ta.crossover(close, ${m})`)
          : (p.direction === 'below' ? `close < ${m}` : `close > ${m}`);
        break;
      }
      case 'BB':
        expr = p.condition === 'above_upper' ? `close > ${pineVars.bbUpper(p)}` : `close < ${pineVars.bbLower(p)}`;
        break;
      case 'DONCHIAN': {
        const period = Math.max(2, pineInt(p.period, 55));
        const level = p.condition === 'breakout_low'
          ? `ta.lowest(low, ${period})[1]` : `ta.highest(high, ${period})[1]`;
        const test = p.condition === 'breakout_low'
          ? (p.confirm === 'close' ? `close < ${level}` : `low < ${level}`)
          : (p.confirm === 'close' ? `close > ${level}` : `high > ${level}`);
        expr = `(bar_index >= ${period} and ${test})`;
        break;
      }
      case 'VOLUME_SPIKE': expr = `volRatio >= ${pineNum(p.multiplier, 2)}`; break;
      case 'VOLUME': expr = `volRatio >= ${pineNum(p.multiplier, 2)}`; break;
      case 'ATR':
      case 'ATR_FILTER': {
        const v = pineVars.atr(p.period ?? 14);
        const compared = p.mode === 'pct' ? `(${v} / close * 100)` : v;
        expr = pineCompare(compared, p.condition || '>', pineNum(p.value, 0));
        break;
      }
      case 'STOCHASTIC': {
        const k = pineVars.stochK(p);
        const d = pineVars.stochD(p);
        const val = pineNum(p.value, 20);
        // Engine k-cross: prevK < prevD and k >= d (strict prev, inclusive now).
        if (p.condition === 'k_cross_above_d') expr = `(${k}[1] < ${d}[1] and ${k} >= ${d})`;
        else if (p.condition === 'k_cross_below_d') expr = `(${k}[1] > ${d}[1] and ${k} <= ${d})`;
        else if (p.condition === 'k_above') expr = `${k} > ${val}`;
        else if (p.condition === 'kd_both_below') expr = `(${k} < ${val} and ${d} < ${val})`;
        else if (p.condition === 'kd_both_above') expr = `(${k} > ${val} and ${d} > ${val})`;
        else if (!p.condition || p.condition === 'k_below') expr = `${k} < ${val}`;
        else expr = 'false';
        break;
      }
      case 'ADX': expr = pineCompare(pineVars.adx(p), p.condition || '>', pineNum(p.value, 25)); break;
      case 'DMI':
        expr = p.direction === 'bearish'
          ? `${pineVars.diMinus(p)} > ${pineVars.diPlus(p)}`
          : `${pineVars.diPlus(p)} > ${pineVars.diMinus(p)}`;
        break;
      case 'SUPERTREND': {
        const d = pineVars.stDir(p);
        if (p.condition === 'bearish') expr = `${d} > 0`;
        else if (p.condition === 'flip_bullish') expr = `(${d} < 0 and ${d}[1] > 0)`;
        else if (p.condition === 'flip_bearish') expr = `(${d} > 0 and ${d}[1] < 0)`;
        else if (!p.condition || p.condition === 'bullish') expr = `${d} < 0`;
        else expr = 'false';
        break;
      }
      case 'ICHIMOKU': {
        const tenkan = pineVars.ichi(p, 'Tenkan');
        const kijun = pineVars.ichi(p, 'Kijun');
        const cloudA = pineVars.ichi(p, 'CloudA');
        const cloudB = pineVars.ichi(p, 'CloudB');
        if (p.condition === 'below_cloud') expr = `close < math.min(${cloudA}, ${cloudB})`;
        else if (p.condition === 'in_cloud') expr = `(close >= math.min(${cloudA}, ${cloudB}) and close <= math.max(${cloudA}, ${cloudB}))`;
        else if (p.condition === 'tk_cross_above') expr = `ta.crossover(${tenkan}, ${kijun})`;
        else if (p.condition === 'tk_cross_below') expr = `ta.crossunder(${tenkan}, ${kijun})`;
        else if (!p.condition || p.condition === 'above_cloud') expr = `close > math.max(${cloudA}, ${cloudB})`;
        else expr = 'false';
        break;
      }
      case 'VWAP': {
        const v = pineVars.vwap(p);
        if (p.condition === 'below') expr = `close < ${v}`;
        else if (p.condition === 'cross_above') expr = `ta.crossover(close, ${v})`;
        else if (p.condition === 'cross_below') expr = `ta.crossunder(close, ${v})`;
        else if (!p.condition || p.condition === 'above') expr = `close > ${v}`;
        else expr = 'false';
        break;
      }
      case 'STOCH_RSI': {
        const k = pineVars.stochRsiK(p);
        const d = pineVars.stochRsiD(p);
        const val = pineNum(p.value, 20);
        if (p.condition === 'k_cross_above_d') expr = `(${k}[1] < ${d}[1] and ${k} >= ${d})`;
        else if (p.condition === 'k_cross_below_d') expr = `(${k}[1] > ${d}[1] and ${k} <= ${d})`;
        else if (p.condition === 'k_above') expr = `${k} > ${val}`;
        else if (p.condition === 'kd_both_below') expr = `(${k} < ${val} and ${d} < ${val})`;
        else if (p.condition === 'kd_both_above') expr = `(${k} > ${val} and ${d} > ${val})`;
        else if (!p.condition || p.condition === 'k_below') expr = `${k} < ${val}`;
        else expr = 'false';
        break;
      }
      case 'CCI': {
        const v = pineVars.cci(p);
        const val = pineNum(p.value, 100);
        if (p.condition === 'below') expr = `${v} < ${val}`;
        else if (p.condition === 'cross_above') expr = `ta.crossover(${v}, ${val})`;
        else if (p.condition === 'cross_below') expr = `ta.crossunder(${v}, ${val})`;
        else if (!p.condition || p.condition === 'above') expr = `${v} > ${val}`;
        else expr = 'false';
        break;
      }
      case 'WILLIAMS_R':
        expr = p.condition === 'above'
          ? `${pineVars.wpr(p)} > ${pineNum(p.value, -20)}`
          : `${pineVars.wpr(p)} < ${pineNum(p.value, -80)}`;
        break;
      case 'MFI':
        expr = p.condition === 'below'
          ? `${pineVars.mfi(p)} < ${pineNum(p.value, 20)}`
          : `${pineVars.mfi(p)} > ${pineNum(p.value, 80)}`;
        break;
      case 'OBV': {
        if (p.condition === 'below_ema') expr = `obvVal < ${pineVars.obvEma(p)}`;
        else if (p.condition === 'rising') expr = `(not na(obvVal) and not na(obvVal[1]) and obvVal > obvVal[1])`;
        else if (p.condition === 'falling') expr = `(not na(obvVal) and not na(obvVal[1]) and obvVal < obvVal[1])`;
        else expr = `obvVal > ${pineVars.obvEma(p)}`;
        break;
      }
      case 'PSAR': {
        // Engine reads the PSAR trend state (reversal judged on low/high vs
        // SAR), not close-vs-SAR: psarUp = low above SAR.
        const up = pineVars.psarUp(p);
        if (p.condition === 'bearish') expr = `(bar_index >= 2 and not ${up})`;
        else if (p.condition === 'flip_bullish') expr = `(bar_index >= 2 and ${up} and not ${up}[1])`;
        else if (p.condition === 'flip_bearish') expr = `(bar_index >= 2 and not ${up} and ${up}[1])`;
        else if (!p.condition || p.condition === 'bullish') expr = `(bar_index >= 2 and ${up})`;
        else expr = 'false';
        break;
      }
      case 'CANDLE_PATTERN': {
        const pat = p.pattern || 'hammer';
        const body = 'math.abs(close - open)';
        if (pat === 'doji') expr = `(${body} <= math.max(high - low, 0.0001) * 0.1)`;
        else if (pat === 'hammer') expr = `(${body} > 0 and math.min(open, close) - low >= ${body} * 2 and high - math.max(open, close) <= ${body} * 0.5)`;
        else if (pat === 'shooting_star') expr = `(${body} > 0 and high - math.max(open, close) >= ${body} * 2 and math.min(open, close) - low <= ${body} * 0.5)`;
        else if (pat === 'bullish_engulfing') expr = `(close >= open and close[1] < open[1] and close > open[1] and open < close[1])`;
        else if (pat === 'bearish_engulfing') expr = `(close < open and close[1] >= open[1] and open > close[1] and close < open[1])`;
        else if (pat === 'pinbar' && p.direction === 'bullish') expr = `(${body} > 0 and math.min(open, close) - low >= ${body} * 2.5 and math.min(open, close) - low > high - math.max(open, close))`;
        else if (pat === 'pinbar' && p.direction === 'bearish') expr = `(${body} > 0 and high - math.max(open, close) >= ${body} * 2.5 and high - math.max(open, close) > math.min(open, close) - low)`;
        else if (pat === 'pinbar') expr = `(${body} > 0 and math.max(high - math.max(open, close), math.min(open, close) - low) >= ${body} * 2.5)`;
        else if (pat === 'morning_star') expr = `(close[2] < open[2] and math.abs(close[1] - open[1]) <= (high[1] - low[1]) * 0.4 and close >= open and close > (open[2] + close[2]) / 2)`;
        else if (pat === 'evening_star') expr = `(close[2] >= open[2] and math.abs(close[1] - open[1]) <= (high[1] - low[1]) * 0.4 and close < open and close < (open[2] + close[2]) / 2)`;
        else if (pat === 'engulfing') expr = `((close >= open and close[1] < open[1] and close > open[1] and open < close[1]) or (close < open and close[1] >= open[1] and open > close[1] and close < open[1]))`;
        else expr = `false // WARNING: candle pattern "${pat}" not exportable to Pine`;
        break;
      }
      case 'NEAR_SUPPORT': {
        const pct = pineNum(p.pct ?? p.tolerance, 1.5);
        expr = `(close >= ta.lowest(low, 50)[1] and close <= ta.lowest(low, 50)[1] * (1 + ${pct} / 100))`;
        break;
      }
      case 'NEAR_RESISTANCE': {
        const pct = pineNum(p.pct ?? p.tolerance, 1.5);
        expr = `(close <= ta.highest(high, 50)[1] and close >= ta.highest(high, 50)[1] * (1 - ${pct} / 100))`;
        break;
      }
      case 'HIGHER_HIGH': expr = 'hhFormed'; break;
      case 'LOWER_LOW': expr = 'llFormed'; break;
      case 'TREND_MTF': expr = mtfTrendPine(p.timeframe || '4h', p.direction || 'bullish'); break;
      case 'TREND_ALIGN': {
        // Direction-aware like the engine: alignment is judged against the
        // branch trade direction (position direction in exit contexts).
        const tfA = p.tfA || '1h';
        const tfB = p.tfB || '4h';
        const partial = (p.alignment || 'full') === 'partial';
        const alignFor = (dir) => (partial
          ? `(${mtfTrendPine(tfA, dir)} or ${mtfTrendPine(tfB, dir)})`
          : `(${mtfTrendPine(tfA, dir)} and ${mtfTrendPine(tfB, dir)})`);
        if (ctx.direction === 'position') {
          expr = `(strategy.position_size > 0 ? ${alignFor('bullish')} : strategy.position_size < 0 ? ${alignFor('bearish')} : false)`;
        } else {
          expr = alignFor(ctx.direction === 'bearish' ? 'bearish' : 'bullish');
        }
        break;
      }
      default: expr = `false // WARNING: UNSUPPORTED in Pine export: ${block.type}`;
    }
  }
  // Per-block timeframe: Pine conditions run on the chart timeframe, so a
  // block pinned to another timeframe only fires when the chart is set to
  // that timeframe (header WARNING explains); otherwise honest false.
  if (block.timeframe) {
    const period = TF_TO_PINE_PERIOD[block.timeframe] || TF_TO_PINE_PERIOD[String(block.timeframe).toLowerCase()];
    if (period) expr = `(timeframe.period == "${period}" ? (${expr}) : false)`;
    else expr = `false // WARNING: block timeframe "${block.timeframe}" not exportable to Pine`;
  }
  return expr;
}

// Scanr evaluates condition chains strictly left-to-right
// (A OR B AND C == (A or B) and C); parenthesise to match Pine precedence.
function condsToPine(blocks, direction) {
  if (!blocks.length) return 'false';
  let result = `(${blockToPine(blocks[0], { direction })})`;
  for (let i = 1; i < blocks.length; i += 1) {
    const op = blocks[i].operator === 'OR' ? 'or' : 'and';
    result = `(${result} ${op} (${blockToPine(blocks[i], { direction })}))`;
  }
  return result;
}

function collectAllCondBlocks(canvas) {
  const out = [...(canvas.filters || []), ...(canvas.exitConditions || [])];
  const walk = (chain) => {
    for (const b of chain || []) {
      out.push(...(b.conditions || []));
      walk(b.children || []);
    }
  };
  walk(canvas.ifBlocks || []);
  return out;
}

function generatePineScript(name, canvas) {
  const allCondBlocks = collectAllCondBlocks(canvas);
  const warnings = [];

  const unsupportedUsed = [...new Set(allCondBlocks.map((b) => b.type).filter((t) => PINE_UNSUPPORTED_BLOCKS.includes(t)))];
  if (unsupportedUsed.length) {
    warnings.push(`unsupported in Pine export (exported as false): ${unsupportedUsed.join(', ')}. This script will NOT match Scanr until those blocks are removed/replaced.`);
  }
  const customIds = [...new Set(allCondBlocks
    .filter((b) => String(b.type || '').startsWith(CUSTOM_BLOCK_PREFIX))
    .map((b) => b.type.slice(CUSTOM_BLOCK_PREFIX.length)))];
  for (const id of customIds) {
    const meta = customIndicatorMeta[id];
    if (!meta || meta.unsupported || !meta.bodyLines?.length) {
      warnings.push(`custom indicator "${meta?.name || id}" is not exportable to Pine (${meta?.unsupportedReason || 'Pine body unavailable'}); its conditions export as false.`);
    }
  }
  const branchTfs = new Set();
  const walkBranches = (chain) => {
    for (const b of chain || []) {
      if (b.timeframe) branchTfs.add(b.timeframe);
      walkBranches(b.children || []);
    }
  };
  walkBranches(canvas.ifBlocks || []);
  const blockTfs = new Set(allCondBlocks.map((b) => b.timeframe).filter(Boolean));
  if (branchTfs.size || blockTfs.size) {
    warnings.push(`branch/block timeframes (${[...new Set([...branchTfs, ...blockTfs])].join(', ')}) run on the chart timeframe in Pine: a branch/block only fires when the chart timeframe matches its timeframe, otherwise it exports false. Scanr fetches each timeframe separately, so multi-timeframe strategies cannot be reproduced exactly on one Pine chart.`);
  }
  if (allCondBlocks.some((b) => b.type === 'VWAP' && b.params?.vwapType === 'session')) {
    warnings.push('Session VWAP resets at UTC midnight in Scanr; ta.vwap resets at the exchange session, so values differ on non-UTC-session symbols.');
  }
  const mtfTfs = new Set();
  allCondBlocks.forEach((b) => {
    if (b.type === 'TREND_MTF') mtfTfs.add(b.params?.timeframe || '4h');
    if (b.type === 'TREND_ALIGN') {
      mtfTfs.add(b.params?.tfA || '1h');
      mtfTfs.add(b.params?.tfB || '4h');
    }
  });
  if (mtfTfs.size) {
    warnings.push('TREND_MTF/TREND_ALIGN use closed higher-timeframe candles (price vs EMA50, ±0.2% band, 100-bar warmup) like Scanr; the Pine EMA50 is seeded over full chart history while Scanr seeds over the last 200 HTF bars, so values can differ by a negligible amount far from the band edge.');
  }

  // Assign a stable sequence number to every branch (preorder) so entry,
  // protection and time-exit variables can be declared before use.
  const branchSeq = new Map();
  let seqCounter = 0;
  const assignSeq = (chain) => {
    for (const b of chain || []) {
      seqCounter += 1;
      branchSeq.set(b, seqCounter);
      assignSeq(b.children || []);
    }
  };
  assignSeq(canvas.ifBlocks || []);

  const L = [];
  L.push('//@version=5');
  for (const w of warnings) L.push(`// WARNING: ${w}`);
  L.push('// Entries fill at the next bar open (Pine default), matching Scanr closed-candle evaluation + next-open backtest fills.');
  L.push(`strategy(${pineStr(name)}, overlay=true, default_qty_type=strategy.percent_of_equity, default_qty_value=1)`);
  L.push('');
  L.push('// ── Indicators (one series per distinct parameter set) ──');

  for (const id of customIds) {
    const meta = customIndicatorMeta[id];
    if (!meta || meta.unsupported || !meta.bodyLines?.length) continue;
    L.push(`// Custom indicator: ${String(meta.name).replace(/[\r\n]+/g, ' ')}`);
    for (const line of meta.bodyLines) L.push(line);
  }

  const emitted = new Set();
  const emit = (key, lines) => {
    if (emitted.has(key)) return;
    emitted.add(key);
    for (const line of [].concat(lines)) L.push(line);
  };
  const seededEma = (src, period, outVar) => {
    const base = `${outVar}_seed`;
    const k = String(2 / (period + 1));
    return [
      `var float ${base}Sum = 0.0`,
      `var int ${base}Cnt = 0`,
      `var float ${base}Ema = na`,
      `if na(${base}Ema)`,
      `    if not na(${src})`,
      `        ${base}Sum += ${src}`,
      `        ${base}Cnt += 1`,
      `        if ${base}Cnt == ${period}`,
      `            ${base}Ema := ${base}Sum / ${period}`,
      `else if not na(${src})`,
      `    ${base}Ema := ${src} * ${k} + ${base}Ema * (1 - ${k})`,
      `${outVar} = na(${src}) ? na : ${base}Ema`,
    ];
  };

  for (const b of allCondBlocks) {
    const p = b.params || {};
    switch (b.type) {
      case 'RSI':
      case 'RSI_CROSS': {
        const period = pineInt(p.period, 14);
        emit(`rsi_${period}`, `${pineVars.rsi(p)} = ta.rsi(close, ${period})`);
        break;
      }
      case 'MACD_CROSS':
      case 'MACD_HIST': {
        const fast = pineInt(p.fastPeriod, 12);
        const slow = Math.max(2, pineInt(p.slowPeriod, 26));
        const signal = pineInt(p.signalPeriod, 9);
        const hist = pineVars.macdHist(p);
        const line = `${hist}_line`;
        const sig = `${hist}_sig`;
        const ef = `${hist}_ef`;
        const es = `${hist}_es`;
        emit(hist, [
          ...seededEma('close', fast, ef),
          ...seededEma('close', slow, es),
          `${line} = (na(${ef}) or na(${es})) ? na : ${ef} - ${es}`,
          ...seededEma(line, signal, sig),
          `${hist} = (na(${line}) or na(${sig})) ? na : ${line} - ${sig}`,
        ]);
        break;
      }
      case 'EMA_CROSS':
      case 'MA_CROSS': {
        const mt = p.maType === 'SMA' ? 'SMA' : 'EMA';
        for (const period of [p.fastPeriod ?? 12, p.slowPeriod ?? 26]) {
          const v = pineVars.ma(mt, period);
          const per = pineInt(period, 20);
          emit(v, mt === 'SMA'
            ? `${v} = bar_index >= ${per - 1} ? ta.sma(close, ${per}) : na`
            : `${v} = bar_index >= ${per - 1} ? ta.ema(close, ${per}) : na`);
        }
        break;
      }
      case 'PRICE_EMA':
      case 'PRICE_MA': {
        const mt = p.maType === 'SMA' ? 'SMA' : 'EMA';
        const v = pineVars.ma(mt, p.period ?? 200);
        const per = pineInt(p.period, 200);
        emit(v, mt === 'SMA'
          ? `${v} = bar_index >= ${per - 1} ? ta.sma(close, ${per}) : na`
          : `${v} = bar_index >= ${per - 1} ? ta.ema(close, ${per}) : na`);
        break;
      }
      case 'BB': {
        const period = pineInt(p.period, 20);
        const mult = pineNum(p.mult, 2);
        const up = pineVars.bbUpper(p);
        emit(up, [
          `${up}_mid = bar_index >= ${period - 1} ? ta.sma(close, ${period}) : na`,
          `${up}_sd = bar_index >= ${period - 1} ? ta.stdev(close, ${period}) : na`,
          `${up} = ${up}_mid + ${mult} * ${up}_sd`,
          `${pineVars.bbLower(p)} = ${up}_mid - ${mult} * ${up}_sd`,
        ]);
        break;
      }
      case 'VOLUME_SPIKE':
      case 'VOLUME':
        // Engine ratio = current volume / average of the previous 20 bars.
        emit('volRatio', 'volRatio = (bar_index >= 20 and ta.sma(volume, 20)[1] > 0) ? volume / ta.sma(volume, 20)[1] : na');
        break;
      case 'ATR':
      case 'ATR_FILTER': {
        const period = pineInt(p.period, 14);
        emit(`atr_${period}`, `${pineVars.atr(period)} = ta.atr(${period})`);
        break;
      }
      case 'STOCHASTIC': {
        const kPeriod = pineInt(p.kPeriod, 14);
        const dPeriod = pineInt(p.dPeriod, 3);
        const k = pineVars.stochK(p);
        emit(k, [
          `${k} = (bar_index < ${kPeriod - 1} or ta.highest(high, ${kPeriod}) == ta.lowest(low, ${kPeriod})) ? na : ta.stoch(close, high, low, ${kPeriod})`,
          `${pineVars.stochD(p)} = (math.sum(na(${k}) ? 0 : 1, ${dPeriod}) == ${dPeriod}) ? ta.sma(${k}, ${dPeriod}) : na`,
        ]);
        break;
      }
      case 'ADX':
      case 'DMI': {
        const period = pineInt(p.period, 14);
        const adx = pineVars.adx(p);
        emit(adx, [
          `[${adx}_pdi, ${adx}_mdi, ${adx}_raw] = ta.dmi(${period}, ${period})`,
          `${pineVars.diPlus(p)} = ta.atr(${period}) == 0 ? na : ${adx}_pdi`,
          `${pineVars.diMinus(p)} = ta.atr(${period}) == 0 ? na : ${adx}_mdi`,
          `${adx} = ta.atr(${period}) == 0 ? na : ${adx}_raw`,
        ]);
        break;
      }
      case 'SUPERTREND': {
        const period = pineInt(p.period, 10);
        const mult = pineNum(p.multiplier, 3);
        const d = pineVars.stDir(p);
        emit(d, `[${d}_val, ${d}] = ta.supertrend(${mult}, ${period})`);
        break;
      }
      case 'ICHIMOKU': {
        const tenkan = pineInt(p.tenkan, 9);
        const kijun = pineInt(p.kijun, 26);
        const senkouB = pineInt(p.senkouB, 52);
        const t = pineVars.ichi(p, 'Tenkan');
        emit(t, [
          `${t} = bar_index < ${tenkan - 1} ? na : (ta.highest(high, ${tenkan}) + ta.lowest(low, ${tenkan})) / 2`,
          `${pineVars.ichi(p, 'Kijun')} = bar_index < ${kijun - 1} ? na : (ta.highest(high, ${kijun}) + ta.lowest(low, ${kijun})) / 2`,
          `${pineVars.ichi(p, 'SenkouB')} = bar_index < ${senkouB - 1} ? na : (ta.highest(high, ${senkouB}) + ta.lowest(low, ${senkouB})) / 2`,
          `${pineVars.ichi(p, 'CloudA')} = ((${t} + ${pineVars.ichi(p, 'Kijun')}) / 2)[${kijun}]`,
          `${pineVars.ichi(p, 'CloudB')} = ${pineVars.ichi(p, 'SenkouB')}[${kijun}]`,
        ]);
        break;
      }
      case 'VWAP': {
        const v = pineVars.vwap(p);
        if (p.vwapType === 'session') {
          emit(v, `${v} = ta.vwap(hlc3)`);
        } else {
          const period = pineInt(p.period, 20);
          emit(v, `${v} = (bar_index >= ${period - 1} and math.sum(volume, ${period}) > 0) ? math.sum(hlc3 * volume, ${period}) / math.sum(volume, ${period}) : na`);
        }
        break;
      }
      case 'STOCH_RSI': {
        const rsiP = pineInt(p.rsiPeriod, 14);
        const stochP = pineInt(p.stochPeriod, 14);
        const kP = pineInt(p.kPeriod, 3);
        const dP = pineInt(p.dPeriod, 3);
        const k = pineVars.stochRsiK(p);
        emit(k, [
          `${k}_rsi = ta.rsi(close, ${rsiP})`,
          `${k}_raw = (math.sum(na(${k}_rsi) ? 0 : 1, ${stochP}) != ${stochP} or ta.highest(${k}_rsi, ${stochP}) == ta.lowest(${k}_rsi, ${stochP})) ? na : 100 * (${k}_rsi - ta.lowest(${k}_rsi, ${stochP})) / (ta.highest(${k}_rsi, ${stochP}) - ta.lowest(${k}_rsi, ${stochP}))`,
          `${k} = (math.sum(na(${k}_raw) ? 0 : 1, ${kP}) == ${kP}) ? ta.sma(${k}_raw, ${kP}) : na`,
          `${pineVars.stochRsiD(p)} = (math.sum(na(${k}) ? 0 : 1, ${dP}) == ${dP}) ? ta.sma(${k}, ${dP}) : na`,
        ]);
        break;
      }
      case 'CCI': {
        const period = pineInt(p.period, 20);
        emit(pineVars.cci(p), `${pineVars.cci(p)} = ta.dev(hlc3, ${period}) == 0 ? na : ta.cci(hlc3, ${period})`);
        break;
      }
      case 'WILLIAMS_R': {
        const period = pineInt(p.period, 14);
        emit(pineVars.wpr(p), `${pineVars.wpr(p)} = ta.wpr(${period})`);
        break;
      }
      case 'MFI': {
        const period = pineInt(p.period, 14);
        emit(pineVars.mfi(p), `${pineVars.mfi(p)} = ta.mfi(hlc3, ${period})`);
        break;
      }
      case 'OBV': {
        emit('obvVal', 'obvVal = ta.cum(nz(volume)) == 0 ? na : ta.obv');
        const period = pineInt(p.emaPeriod, 20);
        emit(pineVars.obvEma(p), seededEma('obvVal', period, pineVars.obvEma(p)));
        break;
      }
      case 'PSAR': {
        const step = pineNum(p.step, 0.02);
        const max = pineNum(p.max, 0.2);
        const v = pineVars.psar(p);
        emit(v, [
          `${v} = ta.sar(${step}, ${step}, ${max})`,
          `${pineVars.psarUp(p)} = low > ${v}`,
        ]);
        break;
      }
      case 'HIGHER_HIGH':
        emit('hhFormed', [
          'var float hhLastPivot = na',
          'var bool hhFormed = false',
          'hhFormed := false',
          'hhPivot = ta.pivothigh(high, 2, 2)',
          'if not na(hhPivot)',
          '    hhFormed := not na(hhLastPivot) and hhPivot > hhLastPivot',
          '    hhLastPivot := hhPivot',
        ]);
        break;
      case 'LOWER_LOW':
        emit('llFormed', [
          'var float llLastPivot = na',
          'var bool llFormed = false',
          'llFormed := false',
          'llPivot = ta.pivotlow(low, 2, 2)',
          'if not na(llPivot)',
          '    llFormed := not na(llLastPivot) and llPivot < llLastPivot',
          '    llLastPivot := llPivot',
        ]);
        break;
      default:
        break;
    }
  }

  if (mtfTfs.size > 0) {
    L.push('// ── Multi-timeframe trend (closed HTF candles) ──');
    for (const tf of mtfTfs) {
      const ptf = TF_TO_PINE_SECURITY[tf] || TF_TO_PINE_SECURITY[String(tf).toLowerCase()] || '60';
      const v = pineVars.mtf(tf);
      L.push(`[${v}Close, ${v}Ema50, ${v}Bars] = request.security(syminfo.tickerid, "${ptf}", [close[1], ta.ema(close, 50)[1], bar_index], lookahead=barmerge.lookahead_on)`);
    }
  }

  // Entry-state variables (ATR captured on the signal bar, entry bar for
  // time exits) must be declared before the entry logic assigns them.
  const ENTRY_TYPES = ['ENTER_POSITION', 'ENTER_LONG', 'ENTER_SHORT'];
  const branchEntry = (b) => (b.actions || []).find((a) => ENTRY_TYPES.includes(a.type)) || null;
  const walkAll = (chain, fn) => {
    for (const b of chain || []) {
      fn(b);
      walkAll(b.children || [], fn);
    }
  };
  walkAll(canvas.ifBlocks || [], (b) => {
    const entry = branchEntry(b);
    if (!entry) return;
    const seq = branchSeq.get(b);
    const p = entry.params || {};
    const needsAtr = entry.type === 'ENTER_POSITION'
      ? (p.stopMode === 'atr' || p.tpMode === 'atr' || (p.sizeType === 'risk_pct' && p.stopMode === 'atr'))
      : ((b.actions || []).some((a) => (a.type === 'STOP_LOSS' || a.type === 'TAKE_PROFIT') && a.params?.type === 'rr')
        && (b.actions || []).every((a) => !(a.type === 'STOP_LOSS' || a.type === 'TAKE_PROFIT') || a.params?.type === 'rr'));
    if (needsAtr) L.push(`var float atrEntry${seq} = na`);
    if (entry.type === 'ENTER_POSITION' && Number(p.timeExitBars) > 0) {
      L.push(`var int entryBar${seq} = na`);
    }
  });

  // Filters: TREND_ALIGN inside filters is direction-sensitive, so emit a
  // long and a short variant and gate each branch by its own direction.
  const filters = canvas.filters || [];
  const filtersHaveAlign = filters.some((b) => b.type === 'TREND_ALIGN');
  if (filters.length > 0) {
    L.push('');
    L.push('// ── Filters ──');
    if (filtersHaveAlign) {
      L.push(`filterPassLong = ${filters.map((b) => `(${blockToPine(b, { direction: 'bullish' })})`).join(' and ')}`);
      L.push(`filterPassShort = ${filters.map((b) => `(${blockToPine(b, { direction: 'bearish' })})`).join(' and ')}`);
    } else {
      L.push(`filterPass = ${filters.map((b) => `(${blockToPine(b, { direction: 'bullish' })})`).join(' and ')}`);
    }
  }
  const filterExprFor = (direction) => {
    if (!filters.length) return null;
    if (!filtersHaveAlign) return 'filterPass';
    if (direction === 'bearish') return 'filterPassShort';
    if (direction === 'position') return '(strategy.position_size < 0 ? filterPassShort : filterPassLong)';
    return 'filterPassLong';
  };

  L.push('');
  L.push('// ── Entry / exit logic ──');
  const protection = [];
  const timeExits = [];

  const branchHasAction = (b) => (b.actions || []).some((a) => (
    ENTRY_TYPES.includes(a.type) || a.type === 'EXIT_POSITION' || a.type === 'ALERT_ONLY'
  ));
  const chainHasAction = (chain) => (chain || []).some((b) => branchHasAction(b) || chainHasAction(b.children || []));
  const branchHasExit = (b) => (b.actions || []).some((a) => a.type === 'EXIT_POSITION');
  const chainHasExit = (chain) => (chain || []).some((b) => branchHasExit(b) || chainHasExit(b.children || []));

  const entryDirection = (entry, parentDir) => {
    if (!entry) return parentDir;
    if (entry.type === 'ENTER_POSITION') return entry.params?.direction === 'short' ? 'bearish' : 'bullish';
    return entry.type === 'ENTER_SHORT' ? 'bearish' : 'bullish';
  };

  // Translate one IF branch's actions. Returns raw (unindented) Pine lines.
  const actionLines = (ifBlock, seq, mode = 'entry') => {
    const actions = ifBlock.actions || [];
    const entry = branchEntry(ifBlock);
    const alertOnly = actions.some((b) => b.type === 'ALERT_ONLY');
    const exit = actions.some((b) => b.type === 'EXIT_POSITION');
    const lines = [];
    if (mode === 'exit') {
      if (exit) lines.push(`strategy.close_all(comment="Exit Block ${seq}", immediately=true)`);
      return lines;
    }
    if (entry) {
      const p = entry.params || {};
      const isShort = entry.type === 'ENTER_POSITION' ? p.direction === 'short' : entry.type === 'ENTER_SHORT';
      const entryName = isShort ? `"Short${seq}"` : `"Long${seq}"`;
      const stratDir = isShort ? 'strategy.short' : 'strategy.long';
      const qtyVar = `qty${seq}`;

      if (entry.type === 'ENTER_POSITION') {
        const leverage = Math.max(1, Math.min(125, Number(p.leverage) || 1));
        const sizeType = p.sizeType || 'pct_capital';
        const sizeValue = Math.max(0.01, Number(p.sizeValue) || 2);
        const stopMode = p.stopMode || 'pnl';
        const tpMode = p.tpMode || 'pnl';
        const slPct = Math.min(50, Math.max(0.01, Number(p.slPct) > 0 ? Number(p.slPct) : 1));
        const atrPeriod = pineInt(p.atrPeriod, 20);
        const atrMult = Math.max(0.1, Number(p.atrMult) || 2);
        const needsAtr = stopMode === 'atr' || tpMode === 'atr';
        if (needsAtr) lines.push(`atrEntry${seq} := ta.atr(${atrPeriod})`);

        let qtyExpr;
        if (sizeType === 'fixed_usdt') {
          qtyExpr = `(${pineNum(sizeValue)} * ${leverage}) / close`;
        } else if (sizeType === 'risk_pct') {
          const stopDist = stopMode === 'atr'
            ? `(ta.atr(${atrPeriod}) * ${pineNum(atrMult)})`
            : `(close * ${pineNum(slPct)} / 100)`;
          qtyExpr = `(${stopDist} > 0 ? math.min((strategy.equity * ${pineNum(sizeValue / 100)}) / ${stopDist}, (strategy.equity * ${leverage}) / close) : 0)`;
        } else {
          qtyExpr = `(strategy.equity * ${pineNum(Math.min(100, sizeValue) / 100)} * ${leverage}) / close`;
        }
        lines.push(`${qtyVar} = ${qtyExpr}`);
        lines.push(`strategy.entry(${entryName}, ${stratDir}, qty=${qtyVar})`);
        if (Number(p.timeExitBars) > 0) {
          lines.push(`entryBar${seq} := bar_index`);
          timeExits.push({ seq, bars: Math.round(Number(p.timeExitBars)), isShort });
        }
        const hasStop = stopMode === 'atr' || stopMode === 'percent' || sizeType === 'risk_pct' || Number(p.slPnl) > 0;
        const hasTp = tpMode === 'rr' || tpMode === 'atr' || Number(p.tpPnl) > 0;
        if (hasStop || hasTp) {
          protection.push({
            seq, entryName, isShort, kind: 'enter_position',
            stopMode, tpMode, sizeType, slPct, atrMult,
            tpAtrMult: Math.max(0.1, Number(p.tpAtrMult) || 2),
            tpRr: Math.max(0.1, Number(p.tpRr) || 2),
            slPnl: stopMode === 'pnl' && sizeType !== 'risk_pct' ? Math.max(0, Number(p.slPnl) || 0) : 0,
            tpPnl: tpMode === 'pnl' ? Math.max(0, Number(p.tpPnl) || 0) : 0,
            needsAtr,
          });
        }
      } else {
        // Legacy ENTER_LONG/SHORT + POSITION_SIZE / STOP_LOSS / TAKE_PROFIT.
        const sizeBlock = actions.find((b) => b.type === 'POSITION_SIZE');
        const slBlock = actions.find((b) => b.type === 'STOP_LOSS');
        const tpBlock = actions.find((b) => b.type === 'TAKE_PROFIT');
        let qtyExpr;
        if (sizeBlock && Number(sizeBlock.params?.value) > 0) {
          const value = Number(sizeBlock.params.value);
          qtyExpr = (sizeBlock.params.type === 'fixed_usdt' || sizeBlock.params.type === 'USDT')
            ? `math.min(${pineNum(value)} / close, strategy.equity / close)`
            : `(strategy.equity * ${pineNum(Math.min(100, value) / 100)}) / close`;
        } else {
          // Backtest legacy default: 10% of equity notional.
          qtyExpr = '(strategy.equity * 0.1) / close';
        }
        const bothRr = slBlock?.params?.type === 'rr' && tpBlock?.params?.type === 'rr';
        const anyRrNoAnchor = (slBlock?.params?.type === 'rr' && !tpBlock)
          || (tpBlock?.params?.type === 'rr' && !slBlock);
        if (bothRr || anyRrNoAnchor) lines.push(`atrEntry${seq} := ta.atr(14)`);
        lines.push(`${qtyVar} = ${qtyExpr}`);
        lines.push(`strategy.entry(${entryName}, ${stratDir}, qty=${qtyVar})`);
        if (slBlock || tpBlock) {
          protection.push({
            seq, entryName, isShort, kind: 'legacy',
            slType: slBlock?.params?.type || null,
            slValue: Number(slBlock?.params?.value) || 0,
            tpType: tpBlock?.params?.type || null,
            tpValue: Number(tpBlock?.params?.value) || 0,
            needsAtr: bothRr || anyRrNoAnchor,
          });
          if (slBlock?.params?.type === 'signal' || tpBlock?.params?.type === 'signal') {
            lines.push('// WARNING: signal-based legacy SL/TP needs a TradingView alert level; that level is omitted in Pine export.');
          }
        }
      }
    } else if (alertOnly) {
      lines.push('alert("Strategy signal triggered", alert.freq_once_per_bar)');
    }
    return lines;
  };

  const emitChain = (chain, indent, fallback = [], mode = 'entry', parentDir = 'bullish') => {
    const lines = [];
    const branches = chain || [];
    const hasOwn = mode === 'exit' ? branchHasExit : branchHasAction;
    const hasKids = mode === 'exit' ? chainHasExit : chainHasAction;
    const hasAny = branches.some((b) => hasOwn(b) || hasKids(b.children || []))
      || fallback.length > 0;
    if (!hasAny) return lines;

    let emitted = 0;
    let hasElse = false;
    for (const b of branches) {
      const seq = branchSeq.get(b);
      const dir = mode === 'exit' ? 'position' : entryDirection(branchEntry(b), parentDir);
      const own = actionLines(b, seq, mode);
      const kids = (b.children || []).length > 0 && hasKids(b.children);
      let body;
      if (kids) {
        const childFallback = own.length ? own : fallback;
        body = emitChain(b.children, `${indent}    `, childFallback, mode, dir);
        if (!body.length) {
          const raw = childFallback.length ? childFallback : [`noop${seq} = false`];
          body = raw.map((line) => `${indent}    ${line}`);
        }
      } else {
        const raw = own.length ? own : (fallback.length ? fallback : [`noop${seq} = false`]);
        body = raw.map((line) => `${indent}    ${line}`);
      }

      const condExpr = b.type === 'else'
        ? 'true'
        : (b.conditions?.length > 0 ? condsToPine(b.conditions, dir) : 'false');
      const branchGate = b.timeframe
        ? `(timeframe.period == "${TF_TO_PINE_PERIOD[b.timeframe] || TF_TO_PINE_PERIOD[String(b.timeframe).toLowerCase()] || ''}" ? (${condExpr}) : false)`
        : condExpr;
      const filterExpr = mode === 'entry' ? filterExprFor(dir) : null;
      const fullCond = filterExpr ? `(${filterExpr} and (${branchGate}))` : branchGate;

      let keyword;
      let condition = '';
      if (b.type === 'else' && emitted > 0 && !filterExpr && !b.timeframe) {
        keyword = 'else';
      } else if (emitted === 0) {
        keyword = 'if';
        condition = ` ${fullCond}`;
      } else {
        keyword = 'else if';
        condition = ` ${fullCond}`;
      }
      lines.push(`${indent}${keyword}${condition}`);
      lines.push(...body);
      emitted += 1;
      if (b.type === 'else') { hasElse = true; break; }
    }

    if (fallback.length && !hasElse) {
      lines.push(`${indent}else`);
      lines.push(...fallback.map((line) => `${indent}    ${line}`));
    }
    return lines;
  };

  // Exit actions first: they must run whether or not the entry filters pass.
  const exitLines = emitChain(canvas.ifBlocks, '', [], 'exit');
  if (exitLines.length) {
    L.push('// Exit actions (closures run even when the entry filters fail)');
    L.push('if strategy.position_size != 0');
    L.push(...exitLines.map((line) => `    ${line}`));
  }

  const entryLines = emitChain(canvas.ifBlocks, '');
  L.push(...entryLines);

  // SL/TP measured from the real fill price, issued once per trade. ATR
  // distances use the ATR captured on the signal bar, like Scanr.
  if (protection.length) {
    L.push('');
    L.push('// ── Stops and targets (from the real fill price, set once per trade) ──');
    for (const pr of protection) {
      const i = pr.seq;
      const side = pr.isShort ? 'strategy.position_size < 0' : 'strategy.position_size > 0';
      const qty = `posQty${i}`;
      const entryVar = `posEntry${i}`;
      L.push(`if ${side} and strategy.position_size[1] == 0`);
      L.push(`    ${entryVar} = strategy.position_avg_price`);
      L.push(`    ${qty} = math.abs(strategy.position_size)`);
      let slDist = null;
      let tpDist = null;
      if (pr.kind === 'enter_position') {
        if (pr.stopMode === 'atr') slDist = `(atrEntry${i} * ${pineNum(pr.atrMult)})`;
        else if (pr.stopMode === 'percent' || pr.sizeType === 'risk_pct') slDist = `(${entryVar} * ${pineNum(pr.slPct)} / 100)`;
        else if (pr.slPnl > 0) slDist = `(${pineNum(pr.slPnl)} / ${qty})`;
        if (pr.tpMode === 'rr') tpDist = slDist ? `(${slDist} * ${pineNum(pr.tpRr)})` : null;
        else if (pr.tpMode === 'atr') tpDist = `(atrEntry${i} * ${pineNum(pr.tpAtrMult)})`;
        else if (pr.tpPnl > 0) tpDist = `(${pineNum(pr.tpPnl)} / ${qty})`;
      } else {
        if (pr.slType === 'points') slDist = pineNum(pr.slValue || 0.5);
        if (pr.tpType === 'points') tpDist = pineNum(pr.tpValue || 1);
        if (pr.slType === 'rr' && tpDist) slDist = `(${tpDist} / ${pineNum(pr.slValue || 2)})`;
        if (pr.tpType === 'rr' && slDist) tpDist = `(${slDist} * ${pineNum(pr.tpValue || 2)})`;
        if (!slDist && pr.slType) slDist = pr.needsAtr ? `atrEntry${i}` : null;
        if (!tpDist && pr.tpType && slDist) tpDist = `(${slDist} * ${pineNum(pr.tpValue || 2)})`;
        if (pr.slType === 'signal') slDist = null;
        if (pr.tpType === 'signal') tpDist = null;
      }
      const exitArgs = [];
      if (slDist) exitArgs.push(pr.isShort ? `stop=${entryVar} + ${slDist}` : `stop=${entryVar} - ${slDist}`);
      if (tpDist) exitArgs.push(pr.isShort ? `limit=${entryVar} - ${tpDist}` : `limit=${entryVar} + ${tpDist}`);
      if (exitArgs.length) {
        L.push(`    strategy.exit("Exit${i}", from_entry=${pr.entryName}, ${exitArgs.join(', ')})`);
      } else {
        L.push(`    // WARNING: no exportable SL/TP level for entry ${i} (signal-based or missing); position relies on exit rules.`);
        L.push(`    noopExit${i} = false`);
      }
    }
  }

  if (timeExits.length) {
    L.push('');
    L.push('// ── Time exits (close after N bars; fills next bar open like Scanr) ──');
    for (const te of timeExits) {
      const side = te.isShort ? 'strategy.position_size < 0' : 'strategy.position_size > 0';
      L.push(`if ${side} and not na(entryBar${te.seq}) and bar_index - entryBar${te.seq} >= ${te.bars}`);
      L.push(`    strategy.close_all(comment="Time exit ${te.bars} bars")`);
    }
  }

  if (canvas.exitConditions?.length > 0) {
    L.push('');
    L.push('// ── Exit Conditions ──');
    L.push('if strategy.position_size != 0');
    L.push(`    if ${condsToPine(canvas.exitConditions, 'position')}`);
    L.push('        strategy.close_all(comment="Exit condition", immediately=true)');
  }

  return L.join('\n');
}
export default function Strategy() {
  return <StrategyContent />;
}

function BlockCard({ block, idx, zoneKey, onRemove, onToggleOp, onEdit }) {
  const def = BLOCK_DEFS[block.type];
  if (!def) return null;
  const isConditionZone = zoneKey === 'exit' || (zoneKey.startsWith('if:') && zoneKey.endsWith(':conditions'));
  const showOp = isConditionZone && idx > 0;
  const op = block.operator || 'AND';
  return (
    <div className="strat-block-card" onClick={() => onEdit(zoneKey, block.id)}>
      {showOp && (
        <button
          type="button"
          className={`bc-op ${op.toLowerCase()}`}
          title="Click to toggle"
          onClick={(e) => { e.stopPropagation(); onToggleOp(zoneKey, block.id); }}
        >
          {op}
        </button>
      )}
      <span className="bc-icon">{def.icon}</span>
      <span className="bc-label">{def.label}</span>
      {block.timeframe && (zoneKey === 'filters' || zoneKey === 'exit') && (
        <span className="bc-op" title="This block is evaluated on its own timeframe">{block.timeframe}</span>
      )}
      <span className="bc-params">{def.summary(block.params)}</span>
      <button type="button" className="bc-remove" title="Remove" onClick={(e) => { e.stopPropagation(); onRemove(zoneKey, block.id); }}>✕</button>
    </div>
  );
}

function IfBlockCard({
  ifb, idx, parentId, depth, canDelete, timeframes = STRAT_TIMEFRAMES,
  dragOverZone,
  onDragOverZone, onDragLeaveZone, onDropZone,
  onRemoveBlock, onToggleOperator, onEditBlock,
  onRemoveIf, onAddElseIf, onAddElse, onIfTimeframeChange,
}) {
  const typeLabel = ifb.type === 'if' ? '🔵 IF' : ifb.type === 'elseif' ? '🟡 ELSE IF' : '⚫ ELSE';
  const condZoneKey = `if:${ifb.id}:conditions`;
  const actZoneKey = `if:${ifb.id}:actions`;

  return (
    <div
      className={`strat-if-block if-type-${ifb.type}${depth > 1 ? ' nested-if' : ''}`}
      style={depth > 1 ? { marginLeft: '0.85rem' } : undefined}
    >
      <div className="strat-if-header">
        <span className="if-header-type">{typeLabel}</span>
        {ifb.type !== 'else' && (
          <select
            className="if-tf-sel"
            title="Timeframe for this IF block's conditions"
            value={ifb.timeframe || '5m'}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => onIfTimeframeChange(ifb.id, e.target.value)}
          >
            {timeframes.map((tf) => (
              <option key={tf} value={tf}>{tf === '1d' ? '1D' : tf}</option>
            ))}
          </select>
        )}
        <span className="if-depth-badge">L{depth}</span>
        {canDelete && (
          <button type="button" className="if-delete-btn" title="Delete block" onClick={() => onRemoveIf(ifb.id)}>✕</button>
        )}
      </div>

      <div className="strat-if-body">
        {ifb.type !== 'else' && (
          <>
            <div className="strat-if-sublabel">Conditions — drag here</div>
            <div
              data-zone-key={condZoneKey}
              className={`strat-zone-drop${dragOverZone === condZoneKey ? ' drag-over' : ''}`}
              onDragOver={(e) => onDragOverZone(e, condZoneKey)}
              onDragLeave={() => onDragLeaveZone(condZoneKey)}
              onDrop={(e) => onDropZone(e, condZoneKey)}
            >
              {ifb.conditions.length === 0
                ? <div className="strat-zone-empty">Drop condition blocks here</div>
                : ifb.conditions.map((blk, i) => (
                  <BlockCard
                    key={blk.id}
                    block={blk}
                    idx={i}
                    zoneKey={condZoneKey}
                    onRemove={onRemoveBlock}
                    onToggleOp={onToggleOperator}
                    onEdit={onEditBlock}
                  />
                ))}
            </div>
          </>
        )}

        <div className="strat-then-label">THEN</div>
        <div
          data-zone-key={actZoneKey}
          className={`strat-zone-drop${dragOverZone === actZoneKey ? ' drag-over' : ''}`}
          onDragOver={(e) => onDragOverZone(e, actZoneKey)}
          onDragLeave={() => onDragLeaveZone(actZoneKey)}
          onDrop={(e) => onDropZone(e, actZoneKey)}
        >
          {ifb.actions.length === 0 && (ifb.children || []).length === 0 && (
            <div className="strat-zone-empty">
              {depth >= 3
                ? 'Drop action blocks here (Enter Position, Exit, Alert)'
                : 'Drop actions or IF / ELSE blocks here (Enter Position, Exit, Alert)'}
            </div>
          )}

          {ifb.actions.map((blk, i) => (
            <BlockCard
              key={blk.id}
              block={blk}
              idx={i}
              zoneKey={actZoneKey}
              onRemove={onRemoveBlock}
              onToggleOp={onToggleOperator}
              onEdit={onEditBlock}
            />
          ))}

          {(ifb.children || []).length > 0 && (
            <IfChain
              blocks={ifb.children}
              parentId={ifb.id}
              depth={depth + 1}
              timeframes={timeframes}
              dragOverZone={dragOverZone}
              onDragOverZone={onDragOverZone}
              onDragLeaveZone={onDragLeaveZone}
              onDropZone={onDropZone}
              onRemoveBlock={onRemoveBlock}
              onToggleOperator={onToggleOperator}
              onEditBlock={onEditBlock}
              onRemoveIf={onRemoveIf}
              onAddElseIf={onAddElseIf}
              onAddElse={onAddElse}
              onIfTimeframeChange={onIfTimeframeChange}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function IfChain(props) {
  const {
    blocks, parentId, depth, timeframes = STRAT_TIMEFRAMES,
  } = props;
  const list = blocks || [];
  const nonElse = list.filter((block) => block.type !== 'else');
  const hasElse = list.some((block) => block.type === 'else');

  return list.map((ifb, idx) => (
    <Fragment key={ifb.id}>
      <IfBlockCard
        ifb={ifb}
        idx={idx}
        parentId={parentId}
        depth={depth}
        canDelete={!(depth === 1 && idx === 0)}
        timeframes={timeframes}
        dragOverZone={props.dragOverZone}
        onDragOverZone={props.onDragOverZone}
        onDragLeaveZone={props.onDragLeaveZone}
        onDropZone={props.onDropZone}
        onRemoveBlock={props.onRemoveBlock}
        onToggleOperator={props.onToggleOperator}
        onEditBlock={props.onEditBlock}
        onRemoveIf={props.onRemoveIf}
        onAddElseIf={props.onAddElseIf}
        onAddElse={props.onAddElse}
        onIfTimeframeChange={props.onIfTimeframeChange}
      />
      {ifb.type !== 'else' && (
        <div className="strat-add-btn-wrap" style={depth > 1 ? { marginLeft: '0.85rem' } : undefined}>
          <button type="button" className="strat-add-if-btn" onClick={() => props.onAddElseIf(parentId, idx)}>+ Add ELSE IF</button>
          {!hasElse && idx === nonElse.length - 1 && (
            <button type="button" className="strat-add-if-btn else" onClick={() => props.onAddElse(parentId)}>+ Add ELSE</button>
          )}
        </div>
      )}
    </Fragment>
  ));
}

function StrategyContent() {
  const navigate = useNavigate();
  const { confirm, alert: notify } = useConfirm();
  const { activeMode } = useAuth();
  const isForex = activeMode === 'forex';
  const defaultTf = isForex ? '15m' : '5m';
  const fxTimeframes = STRAT_TIMEFRAMES.filter((tf) => tf !== '3m');
  const freshCanvas = () => ({
    filters: [],
    ifBlocks: [{ ...emptyIfBlocks()[0], timeframe: defaultTf }],
    exitConditions: [],
  });
  // ── Strategy meta + canvas state ──
  const [stratName, setStratName] = useState('Untitled Strategy');
  const [coinsText, setCoinsText] = useState(() => (activeMode === 'forex' ? 'EUR_USD' : 'BTCUSDT'));
  const [timeframe, setTimeframe] = useState(defaultTf);
  const [scanInterval, setScanInterval] = useState('30');
  const [exchange, setExchange] = useState(isForex ? 'oanda' : 'binance');
  const [exchangeAccount, setExchangeAccount] = useState('');
  const [defaultExchange, setDefaultExchange] = useState(isForex ? 'oanda' : 'binance');
  const [maxTrades, setMaxTrades] = useState('3');
  const [drawdownLimit, setDrawdownLimit] = useState('50');
  // STRAT-05: risk/account fields set outside this builder (Deploy wizard)
  // are loaded and round-tripped verbatim; saving here must never erase them.
  const [maxDrawdownLimit, setMaxDrawdownLimit] = useState(0);
  const [maxConcurrentPositions, setMaxConcurrentPositions] = useState(1);
  const [extraTimeframes, setExtraTimeframes] = useState([]);
  const [tradingHours, setTradingHours] = useState({ from: '', to: '' });
  const [canvas, setCanvas] = useState(freshCanvas);
  const [legacyNotice, setLegacyNotice] = useState(false);
  const [legacyWarnings, setLegacyWarnings] = useState([]);
  const [currentStrategyId, setCurrentStrategyId] = useState(null);
  const [strategies, setStrategies] = useState([]);
  const [customIndicators, setCustomIndicators] = useState([]);

  // ── Block edit modal ──
  const [editingBlock, setEditingBlock] = useState(null); // { zoneKey, blockId, type }
  // BOT-28: optional timeframe for a single filter / exit condition block ('' = strategy timeframe).
  const [editTimeframe, setEditTimeframe] = useState('');
  const [editValues, setEditValues] = useState({});
  const [previewExpanded, setPreviewExpanded] = useState(false);

  // ── Overwrite modal ──
  const [overwrite, setOverwrite] = useState(null); // { name, existing, body }

  // ── Pine modal ──
  const [pineOpen, setPineOpen] = useState(false);

  // ── Misc UI ──
  const [dragOverZone, setDragOverZone] = useState(null);
  const [mobilePicker, setMobilePicker] = useState(null);
  const [touchDragType, setTouchDragType] = useState(null);
  const touchDragRef = useRef(null);
  const touchGhostRef = useRef(null);
  const suppressChipClickRef = useRef(false);
  const [collapsedCats, setCollapsedCats] = useState(() => new Set());
  const [mobileCat, setMobileCat] = useState('ALL');
  const [toast, setToast] = useState(null);
  const [blockSearch, setBlockSearch] = useState('');
  const [libCategory, setLibCategory] = useState('ALL');
  // Desktop block library stays open; the "All blocks" button in its heading
  // opens a quick-pick popup with search + category pills (same pattern as the
  // Indicator Builder's Add Step picker).
  const [libPopOpen, setLibPopOpen] = useState(false);
  const [libPopSearch, setLibPopSearch] = useState('');
  const [libPopCat, setLibPopCat] = useState('ALL');
  const libPopRef = useRef(null);
  useFocusTrap(libPopRef, libPopOpen);

  const toastTimerRef = useRef(null);
  const blockSearchRef = useRef(null);

  const showToast = useCallback((msg) => {
    setToast(msg);
    clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 2500);
  }, []);

  // ── Data loading ──
  const loadStrategies = useCallback(async () => {
    try {
      const d = await api.get('/api/strategy');
      if (!d.ok) return;
      setStrategies((d.strategies || []).filter((s) => (s.assetClass === 'forex') === isForex));
    } catch (e) { console.error('loadStrategies', e); }
  }, [isForex]);

  useEffect(() => {
    loadStrategies();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Saved custom indicators become a "CUSTOM" category in the block palette.
  useEffect(() => {
    let cancelled = false;
    api.get('/api/indicators')
      .then((d) => {
        if (cancelled) return;
        const list = d?.indicators || [];
        registerCustomIndicatorBlocks(list);
        setCustomIndicators(list);
      })
      .catch(() => { /* no custom indicators available */ });
    return () => { cancelled = true; };
  }, []);

  // ── Auto-scroll canvas while dragging a block near the viewport edge ──
  useEffect(() => {
    let scrollInterval = null;
    let dragClientY = 0;
    const ZONE = 100, SPEED = 8;
    function tick() {
      const wh = window.innerHeight;
      if (dragClientY > wh - ZONE) window.scrollBy(0, SPEED * ((dragClientY - (wh - ZONE)) / ZONE));
      else if (dragClientY < ZONE) window.scrollBy(0, -SPEED * ((ZONE - dragClientY) / ZONE));
    }
    function onDragOver(e) {
      dragClientY = e.clientY;
      if (!scrollInterval) scrollInterval = setInterval(tick, 16);
    }
    function stop() { if (scrollInterval) { clearInterval(scrollInterval); scrollInterval = null; } }
    document.addEventListener('dragover', onDragOver);
    document.addEventListener('dragend', stop);
    document.addEventListener('drop', stop);
    return () => {
      document.removeEventListener('dragover', onDragOver);
      document.removeEventListener('dragend', stop);
      document.removeEventListener('drop', stop);
      stop();
    };
  }, []);

  useEffect(() => {
    api.get('/api/settings')
      .then(() => setDefaultExchange('binance'))
      .catch(() => {});
  }, []);

  // ── Save / load / delete ──
  const applyStrategy = useCallback((s) => {
    const savedCoins = (s.coins || []).map((c) => String(c).trim().toUpperCase()).filter(Boolean);
    setCurrentStrategyId(s._id);
    setStratName(s.name || 'My Strategy');
    setCoinsText(savedCoins.join(', '));
    setTimeframe(s.timeframe || defaultTf);
    setScanInterval(String(s.scanInterval || 30));
    setExchange(isForex ? 'oanda' : 'binance');
    setExchangeAccount(s.exchangeAccount || '');
    setMaxDrawdownLimit(Number(s.maxDrawdownLimit) || 0);
    setMaxConcurrentPositions(Math.max(1, Number(s.maxConcurrentPositions) || 1));
    setExtraTimeframes(Array.isArray(s.extraTimeframes) ? s.extraTimeframes : []);
    setTradingHours({ from: s.tradingHoursFrom || '', to: s.tradingHoursTo || '' });
    setMaxTrades(String(s.maxTradesPerDay || 3));
    // BOT-33: preserve an explicit 0 (guardrail off) instead of replacing it with 50.
    setDrawdownLimit(s.dailyDrawdownLimit != null && s.dailyDrawdownLimit !== '' ? String(s.dailyDrawdownLimit) : '50');

    const blk = (s.blocks && typeof s.blocks === 'object' && !Array.isArray(s.blocks)) ? s.blocks : {};
    const asList = (value) => (Array.isArray(value) ? value : []);
    let nextCanvas;
    if (Array.isArray(blk.ifBlocks) && blk.ifBlocks.length > 0) {
      nextCanvas = {
        filters: asList(blk.filters).map(normalizeBlock),
        ifBlocks: asList(blk.ifBlocks).map(normalizeIfBlock),
        exitConditions: asList(blk.exitConditions).map(normalizeBlock),
      };
    } else {
      nextCanvas = {
        filters: asList(blk.filters).map(normalizeBlock),
        ifBlocks: [normalizeIfBlock({ id: 'if_main', type: 'if', conditions: asList(blk.conditions), actions: asList(blk.actions) })],
        exitConditions: [],
      };
    }
    if (nextCanvas.ifBlocks.length === 0) nextCanvas.ifBlocks = emptyIfBlocks();
    const migrated = migrateLegacyCanvas(nextCanvas);
    setCanvas(migrated.canvas);
    setLegacyNotice(migrated.migrated);
    setLegacyWarnings(migrated.warnings || []);
  }, [defaultTf, isForex]);

  const stratLoad = useCallback((id) => {
    if (!id) return;
    const s = strategies.find((s2) => s2._id === id);
    if (!s) return;
    applyStrategy(s);
  }, [strategies, applyStrategy]);

  // Deep link from the Strategies studio: /strategy?load=<id> opens that saved
  // strategy straight into the canvas (used by "Configure" / "Open builder").
  const deepLinkApplied = useRef(false);
  useEffect(() => {
    if (deepLinkApplied.current || !strategies.length) return;
    const id = new URLSearchParams(window.location.search).get('load');
    if (!id) return;
    deepLinkApplied.current = true;
    stratLoad(id);
    // Drop the query param so a later refresh doesn't re-apply a stale id.
    window.history.replaceState({}, '', window.location.pathname);
  }, [strategies, stratLoad]);

  const stratNew = useCallback(() => {
    setCurrentStrategyId(null);
    setCanvas({ filters: [], ifBlocks: [{ ...emptyIfBlocks()[0], timeframe: defaultTf }], exitConditions: [] });
    setLegacyNotice(false);
    setLegacyWarnings([]);
    setMaxDrawdownLimit(0);
    setMaxConcurrentPositions(1);
    setExtraTimeframes([]);
    setTradingHours({ from: '', to: '' });
    setStratName('Untitled Strategy');
    setCoinsText(isForex ? 'EUR_USD' : '');
    setTimeframe(defaultTf);
    setScanInterval('30');
    setExchange(isForex ? 'oanda' : defaultExchange);
    setExchangeAccount('');
    setMaxTrades('3');
    setDrawdownLimit('50');
  }, [defaultExchange, defaultTf, isForex]);

  const clearCanvas = useCallback(async () => {
    const ok = await confirm({
      title: 'Clear every block?',
      message: 'All filters, IF conditions and actions are removed. The strategy name and settings stay.',
      confirmLabel: 'Clear canvas',
      tone: 'danger',
    });
    if (!ok) return;
    setCanvas({ filters: [], ifBlocks: emptyIfBlocks(), exitConditions: [] });
    setLegacyNotice(false);
    showToast('Canvas cleared');
  }, [confirm, showToast]);

  const doPostStrategy = useCallback(async (body) => {
    try {
      const d = await api.post('/api/strategy', body);
      if (!d.ok) { notify({ title: 'Save failed', message: d.error || 'Unknown error' }); return null; }
      setCurrentStrategyId(d.strategy._id);
      setLegacyNotice(false);
      showToast('Strategy saved ✓');
      loadStrategies();
      return d.strategy._id;
    } catch (e) { notify({ title: 'Save failed', message: e.message }); return null; }
  }, [loadStrategies, notify, showToast]);

  const stratSave = useCallback(async () => {
    const name = stratName.trim() || 'Untitled Strategy';
    const pineScript = generatePineScript(name, canvas);
    const ifTimeframes = [...collectIfTimeframes(canvas.ifBlocks)];
    const parsedCoins = parseCoins(coinsText, isForex);
    const body = {
      name,
      blocks: canvas,
      pineScript,
      coins: parsedCoins,
      // The hidden primary is only a fallback for filters/exit conditions.
      timeframe: ifTimeframes[0] || timeframe || defaultTf,
      extraTimeframes,
      maxDrawdownLimit,
      maxConcurrentPositions,
      tradingHoursFrom: tradingHours.from,
      tradingHoursTo: tradingHours.to,
      scanInterval: parseInt(scanInterval, 10) || 30,
      exchange: isForex ? 'oanda' : exchange,
      venue: isForex ? 'oanda' : 'binance',
      assetClass: isForex ? 'forex' : 'crypto',
      exchangeAccount,
      maxTradesPerDay: parseInt(maxTrades, 10) || 3,
      // BOT-33: 0 means off and must round-trip; an empty/invalid field falls back to 50.
      dailyDrawdownLimit: String(drawdownLimit ?? '').trim() === '' ? 50 : Number(drawdownLimit),
    };
    try {
      if (!Number.isFinite(body.dailyDrawdownLimit) || body.dailyDrawdownLimit < 0) {
        notify({ title: 'Save failed', message: 'Daily drawdown limit must be 0 (off) or a positive number.' });
        return null;
      }
      if (currentStrategyId) {
        const d = await api.put(`/api/strategy/${currentStrategyId}`, body);
        if (!d.ok) { notify({ title: 'Save failed', message: d.error || 'Unknown error' }); return null; }
        setLegacyNotice(false);
        showToast('Strategy saved ✓');
        loadStrategies();
        return currentStrategyId;
      } else {
        const existing = strategies.find((s) => (s.assetClass === 'forex') === isForex && s.name.trim().toLowerCase() === name.toLowerCase());
        if (existing) { setOverwrite({ name, existing, body }); return null; }
        return await doPostStrategy(body);
      }
    } catch (e) { notify({ title: 'Save failed', message: e.message }); return null; }
  }, [stratName, canvas, coinsText, timeframe, scanInterval, exchange, exchangeAccount, maxTrades, drawdownLimit, maxDrawdownLimit, maxConcurrentPositions, extraTimeframes, tradingHours, currentStrategyId, strategies, doPostStrategy, loadStrategies, notify, showToast, isForex, defaultTf]);

  const openBacktest = useCallback(async () => {
    const id = await stratSave();
    if (id) navigate(`/backtest?mode=strategy&strategy=${id}`);
  }, [stratSave, navigate]);

  const confirmOverwrite = useCallback(async () => {
    if (!overwrite) return;
    const { existing, body } = overwrite;
    setOverwrite(null);
    try {
      const d = await api.put(`/api/strategy/${existing._id}`, body);
      if (!d.ok) { notify({ title: 'Save failed', message: d.error || 'Unknown' }); return; }
      setCurrentStrategyId(existing._id);
      setLegacyNotice(false);
      showToast('Strategy overwritten ✓');
      loadStrategies();
    } catch (e) { notify({ title: 'Could not save', message: e.message }); }
  }, [overwrite, loadStrategies, notify, showToast]);

  const saveOverwriteAsNew = useCallback(async () => {
    if (!overwrite) return;
    const { body } = overwrite;
    setOverwrite(null);
    await doPostStrategy(body);
  }, [overwrite, doPostStrategy]);

  const stratDelete = useCallback(async () => {
    if (!currentStrategyId) return;
    const ok = await confirm({
      title: `Delete "${stratName.trim() || 'this strategy'}"?`,
      message: 'The strategy and its saved rules are removed permanently. This cannot be undone.',
      confirmLabel: 'Delete strategy',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      const d = await api.del(`/api/strategy/${currentStrategyId}`);
      if (!d.ok) { notify({ title: 'Delete failed', message: d.error || 'Unknown' }); return; }
      showToast('Strategy deleted');
      const delId = currentStrategyId;
      const dList = await api.get('/api/strategy');
      const list = dList.strategies || [];
      setStrategies(list);
      const remaining = list.filter((s) => s._id !== delId);
      if (remaining.length > 0) stratLoad(remaining[0]._id);
      else stratNew();
    } catch (e) { notify({ title: 'Could not delete', message: e.message }); }
  }, [confirm, currentStrategyId, stratName, stratLoad, stratNew, showToast, notify]);

  // ── IF timeframe controls ──
  const setIfTimeframe = useCallback((id, value) => {
    const nextValue = value || '5m';
    const current = findIfInChain(canvas.ifBlocks, id);
    if (current?.timeframe === nextValue) return;

    const others = new Set();
    const walk = (chain) => {
      for (const block of chain || []) {
        if (block.id !== id && block.timeframe) others.add(block.timeframe);
        walk(block.children || []);
      }
    };
    walk(canvas.ifBlocks);
    if (!others.has(nextValue) && others.size >= 3) {
      showToast('Maximum 3 different timeframes per strategy');
      return;
    }

    setCanvas((prev) => ({
      ...prev,
      ifBlocks: updateIfInChain(prev.ifBlocks, id, (block) => ({
        ...block,
        timeframe: nextValue,
      })),
    }));
  }, [canvas, showToast]);

  // ── Canvas block CRUD ──
  const handleBlockDrop = useCallback((zoneKey, blockType) => {
    const def = BLOCK_DEFS[blockType];
    if (!def) return false;

    const isLogicBlock = ['IF', 'ELSE_IF', 'ELSE'].includes(blockType);
    if (isLogicBlock) {
      if (!zoneKey.startsWith('if:') || !zoneKey.endsWith(':actions')) return false;
      const parentId = zoneKey.split(':')[1];
      const parent = findIfInChain(canvas.ifBlocks, parentId);
      const depth = getIfDepth(canvas.ifBlocks, parentId);
      if (!parent || !depth || depth >= 3) return false;

      const type = blockType === 'ELSE_IF' ? 'elseif' : blockType === 'ELSE' ? 'else' : 'if';
      const child = {
        id: newId('if'), type, timeframe: parent.timeframe || '5m', conditions: [], actions: [], children: [],
      };
      const children = [...(parent.children || [])];
      if (type === 'else') {
        if (children.some((item) => item.type === 'else')) return false;
        children.push(child);
      } else {
        const elseIdx = children.findIndex((item) => item.type === 'else');
        children.splice(elseIdx >= 0 ? elseIdx : children.length, 0, child);
      }
      setCanvas((prev) => ({
        ...prev,
        ifBlocks: updateIfInChain(prev.ifBlocks, parentId, (block) => ({ ...block, children })),
      }));
      return true;
    }

    let zoneType = zoneKey;
    if (zoneKey.startsWith('if:')) zoneType = zoneKey.split(':')[2];
    else if (zoneKey === 'exit') zoneType = 'conditions';
    if (!def.zones.includes(zoneType)) return false;

    const block = { id: newId('blk'), type: blockType, params: { ...def.defaults }, operator: 'AND' };
    setCanvas((prev) => {
      const arr = getZoneArray(prev, zoneKey);
      if (!arr) return prev;
      return setZoneArray(prev, zoneKey, [...arr, block]);
    });
    return true;
  }, [canvas]);

  const removeBlock = useCallback((zoneKey, blockId) => {
    setCanvas((prev) => {
      const arr = getZoneArray(prev, zoneKey);
      if (!arr) return prev;
      return setZoneArray(prev, zoneKey, arr.filter((b) => b.id !== blockId));
    });
  }, []);

  const toggleOperator = useCallback((zoneKey, blockId) => {
    setCanvas((prev) => {
      const arr = getZoneArray(prev, zoneKey);
      if (!arr) return prev;
      return setZoneArray(prev, zoneKey, arr.map((b) => (b.id === blockId ? { ...b, operator: b.operator === 'AND' ? 'OR' : 'AND' } : b)));
    });
  }, []);

  const addElseIf = useCallback((parentId, afterIdx) => {
    const insert = (chain) => {
      const list = [...(chain || [])];
      const elseIdx = list.findIndex((b) => b.type === 'else');
      const insertAt = elseIdx >= 0 ? Math.min(afterIdx + 1, elseIdx) : afterIdx + 1;
      list.splice(insertAt, 0, {
        id: newId('if'), type: 'elseif', timeframe: list[0]?.timeframe || '5m', conditions: [], actions: [], children: [],
      });
      return list;
    };
    setCanvas((prev) => ({
      ...prev,
      ifBlocks: parentId
        ? updateIfInChain(prev.ifBlocks, parentId, (block) => ({
          ...block,
          children: insert(block.children || []),
        }))
        : insert(prev.ifBlocks),
    }));
  }, []);

  const addElse = useCallback((parentId) => {
    const append = (chain) => (chain || []).some((b) => b.type === 'else')
      ? chain
      : [...(chain || []), {
        id: newId('if_else'), type: 'else', timeframe: chain?.[0]?.timeframe || '5m', conditions: [], actions: [], children: [],
      }];
    setCanvas((prev) => ({
      ...prev,
      ifBlocks: parentId
        ? updateIfInChain(prev.ifBlocks, parentId, (block) => ({
          ...block,
          children: append(block.children || []),
        }))
        : append(prev.ifBlocks),
    }));
  }, []);

  const removeIfBlock = useCallback((id) => {
    setCanvas((prev) => {
      if (prev.ifBlocks[0]?.id === id) return prev;
      const remove = (chain) => (chain || [])
        .filter((b) => b.id !== id)
        .map((b) => ({ ...b, children: remove(b.children || []) }));
      return { ...prev, ifBlocks: remove(prev.ifBlocks) };
    });
  }, []);

  const openBlockEdit = useCallback((zoneKey, blockId) => {
    const found = findBlockInCanvas(canvas, blockId);
    if (!found) return;
    const def = BLOCK_DEFS[found.block.type];
    const ownTimeframeZone = zoneKey === 'filters' || zoneKey === 'exit';
    // Even a param-less block (e.g. Higher High) in Filters / Exit can carry a timeframe.
    if (!def || (def.params.length === 0 && !ownTimeframeZone)) return;
    setEditValues({ ...found.block.params });
    setEditTimeframe(ownTimeframeZone ? (found.block.timeframe || '') : '');
    setPreviewExpanded(false);
    setEditingBlock({ zoneKey, blockId, type: found.block.type });
  }, [canvas]);

  const applyBlockEdit = useCallback(() => {
    if (!editingBlock) return;
    const def = BLOCK_DEFS[editingBlock.type];
    const newParams = {};
    def.params.forEach((p) => {
      const raw = editValues[p.key];
      let value = p.type === 'number' ? parseFloat(raw) : raw;
      if (p.type === 'number') {
        if (!Number.isFinite(value)) value = p.min ?? 0;
        if (p.min != null) value = Math.max(p.min, value);
        if (p.max != null) value = Math.min(p.max, value);
      }
      newParams[p.key] = value;
    });

    if (editingBlock.type === 'ENTER_POSITION') {
      newParams.leverage = Math.max(1, Math.min(125, Math.round(Number(newParams.leverage) || 1)));
      newParams.sizeValue = Math.max(0.01, Number(newParams.sizeValue) || 0.01);
      newParams.slPnl = Math.max(0, Number(newParams.slPnl) || 0);
      newParams.tpPnl = Math.max(0, Number(newParams.tpPnl) || 0);
      if (newParams.slPnl === 0 && newParams.tpPnl === 0) {
        showToast('No SL/TP set — this position will only close on exit rules.');
      }
    }

    const ownTimeframeZone = editingBlock.zoneKey === 'filters' || editingBlock.zoneKey === 'exit';
    setCanvas((prev) => {
      const arr = getZoneArray(prev, editingBlock.zoneKey);
      if (!arr) return prev;
      const newArr = arr.map((b) => (b.id === editingBlock.blockId
        ? { ...b, params: newParams, ...(ownTimeframeZone ? { timeframe: editTimeframe || undefined } : {}) }
        : b));
      return setZoneArray(prev, editingBlock.zoneKey, newArr);
    });
    setEditingBlock(null);
  }, [editingBlock, editValues, editTimeframe, showToast]);

  const deleteEditingBlock = useCallback(() => {
    if (!editingBlock) return;
    removeBlock(editingBlock.zoneKey, editingBlock.blockId);
    setEditingBlock(null);
    showToast('Block removed');
  }, [editingBlock, removeBlock, showToast]);

  // ── Drag & drop handlers (native HTML5 DnD, no library) ──
  const onDropZone = useCallback((e, zoneKey) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverZone(null);
    const type = e.dataTransfer.getData('block-type');
    if (!type || !BLOCK_DEFS[type]) return;
    if (!handleBlockDrop(zoneKey, type)) notify({
      title: 'Block cannot go here',
      message: `"${BLOCK_DEFS[type].label}" does not fit this zone. Drop it into filters, IF conditions or actions.`,
    });
  }, [handleBlockDrop, notify]);

  const onDragOverZone = useCallback((e, zoneKey) => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    setDragOverZone(zoneKey);
  }, []);

  const onDragLeaveZone = useCallback((zoneKey) => {
    setDragOverZone((z) => (z === zoneKey ? null : z));
  }, []);

  // Touch / pen drag of the mobile block chips onto a canvas zone (filters,
  // IF / ELSE IF conditions and actions, exit conditions). HTML5 drag events
  // don't fire on touch screens, so this tracks the pointer directly.
  const startTouchBlockDrag = useCallback((event, type) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const el = event.currentTarget;
    touchDragRef.current = {
      type, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
      x: event.clientX, y: event.clientY, active: false, zoneKey: null, el,
    };
    try { el.setPointerCapture(event.pointerId); } catch { /* ignore */ }
  }, []);

  const moveTouchBlockDrag = useCallback((event) => {
    const s = touchDragRef.current;
    if (!s || s.pointerId !== event.pointerId) return;
    if (!s.active) {
      const dx = event.clientX - s.startX;
      const dy = event.clientY - s.startY;
      if (Math.hypot(dx, dy) < 9) return;
      // A clearly horizontal swipe scrolls the chip row; don't hijack it.
      if (Math.abs(dx) > Math.abs(dy) * 1.15) return;
      s.active = true;
      suppressChipClickRef.current = true;
      setTouchDragType(s.type);
    }
    if (event.cancelable) event.preventDefault();
    s.x = event.clientX;
    s.y = event.clientY;
    if (touchGhostRef.current) {
      touchGhostRef.current.style.transform = `translate3d(${event.clientX}px, ${event.clientY}px, 0) translate(-50%, -50%)`;
    }
    const under = document.elementFromPoint(event.clientX, event.clientY);
    const zoneEl = under && under.closest ? under.closest('[data-zone-key]') : null;
    const zoneKey = zoneEl ? zoneEl.getAttribute('data-zone-key') : null;
    if (zoneKey !== s.zoneKey) {
      s.zoneKey = zoneKey;
      setDragOverZone(zoneKey);
    }
    // Auto-scroll the page near the top / bottom edges while dragging.
    if (event.clientY < 90) window.scrollBy(0, -14);
    else if (event.clientY > window.innerHeight - 90) window.scrollBy(0, 14);
  }, []);

  const endTouchBlockDrag = useCallback((event) => {
    const s = touchDragRef.current;
    if (!s || s.pointerId !== event.pointerId) return;
    const wasActive = s.active;
    const zoneKey = s.zoneKey;
    const type = s.type;
    touchDragRef.current = null;
    try { s.el.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
    if (!wasActive) return;
    if (event.cancelable) event.preventDefault();
    setTouchDragType(null);
    setDragOverZone(null);
    if (zoneKey) {
      const placed = handleBlockDrop(zoneKey, type);
      if (!placed) showToast(`"${BLOCK_DEFS[type].label}" can't go there`);
    }
    window.setTimeout(() => { suppressChipClickRef.current = false; }, 80);
  }, [handleBlockDrop, showToast]);

  const cancelTouchBlockDrag = useCallback((event) => {
    const s = touchDragRef.current;
    if (!s || s.pointerId !== event.pointerId) return;
    touchDragRef.current = null;
    try { s.el.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
    suppressChipClickRef.current = false;
    setTouchDragType(null);
    setDragOverZone(null);
  }, []);

  // Keep dragging usable over long distances: while a block is being dragged,
  // auto-scroll whichever list (palette or canvas) the pointer is near.
  useEffect(() => {
    const EDGE = 120;
    let pointerX = 0;
    let pointerY = 0;
    let rafId = null;

    const findScroller = (start) => {
      let el = start;
      while (el && el !== document.body && el !== document.documentElement) {
        const style = window.getComputedStyle(el);
        if (/(auto|scroll|overlay)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 2) {
          return el;
        }
        el = el.parentElement;
      }
      return null;
    };

    const step = () => {
      rafId = null;
      const scroller = findScroller(document.elementFromPoint(pointerX, pointerY));
      if (scroller) {
        const rect = scroller.getBoundingClientRect();
        const fromTop = pointerY - rect.top;
        const fromBottom = rect.bottom - pointerY;
        if (fromTop < EDGE) {
          scroller.scrollTop -= Math.max(6, Math.round((EDGE - fromTop) / 5));
        } else if (fromBottom < EDGE) {
          scroller.scrollTop += Math.max(6, Math.round((EDGE - fromBottom) / 5));
        }
      } else if (pointerY < EDGE) {
        window.scrollBy(0, -Math.max(6, Math.round((EDGE - pointerY) / 5)));
      } else if (pointerY > window.innerHeight - EDGE) {
        window.scrollBy(0, Math.max(6, Math.round((EDGE - (window.innerHeight - pointerY)) / 5)));
      }
      rafId = window.requestAnimationFrame(step);
    };

    const isBlockDrag = (e) => {
      const types = e.dataTransfer?.types;
      return types ? Array.from(types).includes('block-type') : false;
    };

    const handleDragOver = (e) => {
      if (!isBlockDrag(e)) return;
      pointerX = e.clientX;
      pointerY = e.clientY;
      if (rafId == null) rafId = window.requestAnimationFrame(step);
    };

    const stop = () => {
      if (rafId != null) window.cancelAnimationFrame(rafId);
      rafId = null;
    };

    document.addEventListener('dragover', handleDragOver);
    document.addEventListener('dragend', stop, true);
    document.addEventListener('drop', stop, true);
    return () => {
      stop();
      document.removeEventListener('dragover', handleDragOver);
      document.removeEventListener('dragend', stop, true);
      document.removeEventListener('drop', stop, true);
    };
  }, []);

  // ── Mobile tap-to-add zone picker ──
  const openMobilePicker = useCallback((type) => {
    const zones = computeMobileZones(type, canvas);
    if (zones.length === 0) { showToast('No valid zones for this block'); return; }
    setMobilePicker(type);
  }, [canvas, showToast]);

  const pickMobileZone = useCallback((zoneKey) => {
    const type = mobilePicker;
    setMobilePicker(null);
    if (!type) return;
    if (!handleBlockDrop(zoneKey, type)) showToast(`"${BLOCK_DEFS[type].label}" can't go there`);
  }, [mobilePicker, handleBlockDrop, showToast]);

  const toggleCat = useCallback((cat) => {
    setCollapsedCats((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat); else next.add(cat);
      return next;
    });
  }, []);

  // ── Pine script ──
  const pineScript = useMemo(() => generatePineScript(stratName.trim() || 'My Strategy', canvas), [stratName, canvas]);

  const copyPine = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(pineScript);
      showToast('Copied ✓');
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = pineScript;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        showToast('Copied ✓');
      } catch { /* ignore */ }
    }
  }, [pineScript, showToast]);

  const blocksByCategory = useMemo(() => {
    const map = {};
    LIB_CATEGORIES.forEach((cat) => {
      map[cat] = Object.entries(BLOCK_DEFS).filter(([, def]) => def.category === cat);
    });
    return map;
    // customIndicators triggers recompute after registerCustomIndicatorBlocks()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customIndicators]);

  // Library search + category filter (mirrors the design-v3 block library).
  const visibleLibrary = useMemo(() => {
    const q = blockSearch.trim().toLowerCase();
    return LIB_CATEGORIES
      .map((cat) => ({
        cat,
        items: (blocksByCategory[cat] || []).filter(([, def]) => {
          if (libCategory !== 'ALL' && cat !== libCategory) return false;
          if (!q) return true;
          return def.label.toLowerCase().includes(q) || cat.toLowerCase().includes(q) || categoryLabel(cat).toLowerCase().includes(q);
        }),
      }))
      .filter((group) => group.items.length > 0);
  }, [blocksByCategory, blockSearch, libCategory]);

  // Flat list for the "All blocks" popup: search matches block label or category.
  const libPopBlocks = useMemo(() => {
    const q = libPopSearch.trim().toLowerCase();
    const list = [];
    for (const cat of LIB_CATEGORIES) {
      for (const [type, def] of (blocksByCategory[cat] || [])) {
        if (libPopCat !== 'ALL' && cat !== libPopCat) continue;
        if (q && !def.label.toLowerCase().includes(q) && !cat.toLowerCase().includes(q) && !categoryLabel(cat).toLowerCase().includes(q)) continue;
        list.push([type, def]);
      }
    }
    return list;
  }, [blocksByCategory, libPopSearch, libPopCat]);

  // Derived inspector data — read-only summaries of the canvas.
  const summary = useMemo(() => flattenCanvas(canvas), [canvas]);
  const entryBlock = useMemo(() => findEntryBlock(summary.actions), [summary]);

  const risk = useMemo(() => {
    if (!entryBlock) {
      return {
        direction: '—', margin: '—', leverage: '—', sl: '—', tp: '—', rr: '—',
      };
    }
    const p = entryBlock.params || {};
    const sl = Math.max(0, Number(p.slPnl) || 0);
    const tp = Math.max(0, Number(p.tpPnl) || 0);
    const atrStop = p.stopMode === 'atr';
    return {
      direction: p.direction === 'short' ? 'Short' : 'Long',
      margin: p.sizeType === 'fixed_usdt' ? `${p.sizeValue ?? 0} ${isForex ? 'acct ccy' : 'USDT'}` : `${p.sizeValue ?? 0}%`,
      leverage: `${Math.max(1, Number(p.leverage) || 1)}x`,
      sl: atrStop
        ? `${Number(p.atrMult) || 2}×ATR`
        : (sl > 0 ? `-${sl} ${isForex ? 'acct ccy' : 'USDT'}` : '—'),
      tp: tp > 0 ? `+${tp} ${isForex ? 'acct ccy' : 'USDT'}` : '—',
      rr: sl > 0 && tp > 0 ? `1 : ${(tp / sl).toFixed(1)}` : '—',
    };
  }, [entryBlock, isForex]);

  // Markets / pairs the strategy scans and backtests on (edited in the inspector).
  const marketList = useMemo(() => parseCoins(coinsText, isForex), [coinsText, isForex]);
  const marketPresets = isForex ? ['EUR_USD', 'GBP_USD', 'USD_JPY', 'XAU_USD'] : ['BTC', 'ETH', 'SOL', 'XRP'];
  const toggleMarket = useCallback((token) => {
    setCoinsText((prev) => {
      const cur = parseCoins(prev, isForex);
      const canonical = parseCoins(token, isForex)[0];
      if (!canonical) return prev;
      const next = cur.includes(canonical) ? cur.filter((c) => c !== canonical) : [...cur, canonical];
      return next.join(', ');
    });
  }, [isForex]);

  const health = useMemo(() => {
    const p = entryBlock?.params || {};
    const hasStop = Number(p.slPnl) > 0 || p.stopMode === 'atr';
    const marketCount = parseCoins(coinsText, isForex).length;
    const items = [
      {
        key: 'entry',
        label: 'Entry action',
        ok: Boolean(entryBlock),
        hint: entryBlock ? 'Enter Position is in a THEN zone.' : 'Add Enter Position to a THEN zone.',
      },
      {
        key: 'trigger',
        label: 'Entry trigger',
        ok: summary.conditions.length > 0,
        hint: summary.conditions.length > 0
          ? `${summary.conditions.length} condition${summary.conditions.length === 1 ? '' : 's'} set.`
          : 'Drop a condition into an IF block.',
      },
      {
        key: 'risk',
        label: 'Risk management',
        ok: hasStop || summary.exits.length > 0,
        hint: hasStop || summary.exits.length > 0
          ? 'Stop, target or exit rule defined.'
          : 'Set SL/TP or add an exit condition.',
      },
      {
        key: 'markets',
        label: 'Markets',
        ok: marketCount > 0,
        hint: marketCount > 0
          ? `${marketCount} ${isForex ? 'pair' : 'coin'}${marketCount === 1 ? '' : 's'} configured.`
          : `No ${isForex ? 'pairs' : 'coins'} configured for this strategy.`,
      },
    ];
    const passed = items.filter((item) => item.ok).length;
    const pct = Math.round((passed / items.length) * 100);
    let title = 'Ready to run';
    let text = 'Entry, risk and markets are configured. Save and backtest it.';
    if (passed === 0) {
      title = "Let's get started";
      text = 'Add an entry action to begin building your strategy.';
    } else if (passed < items.length) {
      title = 'Almost there';
      text = 'Finish the remaining checks before running this strategy.';
    }
    return { items, passed, total: items.length, pct, title, text };
  }, [entryBlock, summary, coinsText, isForex]);

  // "/" focuses the block search, like the prototype (opening the library first).
  useEffect(() => {
    function onKey(e) {
      if (e.key !== '/') return;
      const target = e.target;
      if (target instanceof HTMLElement
        && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA'
          || target.tagName === 'SELECT' || target.isContentEditable)) return;
      e.preventDefault();
      blockSearchRef.current?.focus();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // Move focus into the block picker's search field once it has rendered.
  useEffect(() => {
    if (!libPopOpen) return undefined;
    const id = window.setTimeout(() => {
      libPopRef.current?.querySelector('.slp-body input[type="search"]')?.focus();
    }, 30);
    return () => window.clearTimeout(id);
  }, [libPopOpen]);

  // Escape closes the block editor, like the design-v3 modal.
  useEffect(() => {
    if (!editingBlock) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') setEditingBlock(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [editingBlock]);

  // Escape also dismisses the block picker, the zone picker and the Pine export window.
  useEffect(() => {
    if (!libPopOpen && !mobilePicker && !pineOpen) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      if (libPopOpen) setLibPopOpen(false);
      else if (mobilePicker) setMobilePicker(null);
      else if (pineOpen) setPineOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [libPopOpen, mobilePicker, pineOpen]);

  useEffect(() => {
    if (!overwrite) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setOverwrite(null); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [overwrite]);

  function handleLibraryBlockClick(type) {
    // Tap/click is a fallback to dragging: pick the destination zone from a
    // list, so a block can be added even when the target is off-screen.
    openMobilePicker(type);
  }

  return (
    <div className="strat-page">
      <h1 className="visually-hidden">Strategy Builder — build rules visually</h1>
      {/* ── Toolbar ── */}
      <div className="strat-toolbar">
        <div className="strat-name-wrap">
          <span className="strat-eyebrow">STRATEGY</span>
          <div className="strat-name-line">
            <input
              className="strat-name-input"
              type="text"
              placeholder="Untitled Strategy"
              maxLength={60}
              aria-label="Strategy name"
              value={stratName}
              onChange={(e) => setStratName(e.target.value)}
            />
            <span className={`strat-draft-pill${currentStrategyId ? ' saved' : ''}`}>
              {currentStrategyId ? 'Saved' : 'Draft'}
            </span>
          </div>
        </div>
        <div className="strat-actions">
          <select
            className="strat-load-sel"
            aria-label="Switch strategy"
            value={currentStrategyId || ''}
            onChange={(e) => { if (e.target.value) stratLoad(e.target.value); }}
          >
            <option value="">Switch Strategy…</option>
            {strategies.map((s) => (
              <option key={s._id} value={s._id}>{s.name}</option>
            ))}
          </select>
          <button type="button" className="strat-btn ghost" onClick={stratNew}>
            <i className="fa-solid fa-plus" /> New
          </button>
          <button type="button" className="strat-btn ghost" onClick={openBacktest}>
            <i className="fa-solid fa-flask" /> Backtest
          </button>
          <button type="button" className="strat-btn ghost" onClick={() => setPineOpen(true)}>
            <i className="fa-solid fa-code" /> Pine
          </button>
          <button type="button" className="strat-btn primary" onClick={stratSave}>
            <i className="fa-solid fa-floppy-disk" /> Save
          </button>
          {currentStrategyId && (
            <button type="button" className="strat-btn danger-ghost" onClick={stratDelete}>
              <i className="fa-regular fa-trash-can" /> Delete
            </button>
          )}
        </div>
      </div>

      {legacyNotice && (
        <div className="strat-legacy-notice" role="status">
          <span>
            <strong>Block model updated — review before saving.</strong> Legacy entry / SL / TP / size blocks were merged into
            {' '}<b>Enter Position</b> without inventing risk values.
            {legacyWarnings.length > 0 && (
              <ul>{legacyWarnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
            )}
          </span>
          <button type="button" onClick={() => setLegacyNotice(false)} aria-label="Dismiss">✕</button>
        </div>
      )}
      {(() => {
        const known = new Set(customIndicators.map((ind) => `CUSTOM:${ind._id}`));
        const all = [...canvas.filters, ...canvas.exitConditions,
          ...canvas.ifBlocks.flatMap(function walk(b) { return [...(b.conditions || []), ...(b.children || []).flatMap(walk)]; })];
        const stale = [...new Set(all.map((b) => b.type).filter((t) => String(t).startsWith('CUSTOM:') && !known.has(t)))];
        return stale.length ? (
          <div className="strat-legacy-notice" role="alert">
            <span><strong>Missing custom indicator.</strong> {stale.length} condition(s) reference a deleted indicator and cannot fire. Remove or replace them before saving.</span>
          </div>
        ) : null;
      })()}

      {/* ── 3-column builder ── */}
      <div className="strat-builder">
        {/* LEFT: Block library */}
        <aside className="strat-lib-outer">
          <div className="strat-lib-heading">
            <span className="strat-lib-title">
              Block library
              <span className="strat-lib-count">{Object.keys(BLOCK_DEFS).length}</span>
            </span>
            <button
              type="button"
              className="strat-lib-toggle"
              onClick={() => { setLibPopSearch(''); setLibPopCat('ALL'); setLibPopOpen(true); }}
              aria-haspopup="dialog"
              aria-expanded={libPopOpen}
              title="Browse all blocks"
              aria-label="Browse all blocks"
            >
              <i className="fa-solid fa-table-cells-large" aria-hidden="true" />
              All blocks
            </button>
          </div>

          <div className="strat-lib-body" id="strat-block-library">

          <div className="strat-search">
            <i className="fa-solid fa-magnifying-glass" aria-hidden="true" />
            <input
              ref={blockSearchRef}
              type="search"
              placeholder="Search blocks…"
              aria-label="Search blocks"
              value={blockSearch}
              onChange={(e) => setBlockSearch(e.target.value)}
            />
            <kbd>/</kbd>
          </div>

          <div className="strat-cat-filter">
            {['ALL', ...LIB_CATEGORIES].map((cat) => (
              <button
                key={cat}
                type="button"
                className={`strat-cat-pill${libCategory === cat ? ' active' : ''}`}
                onClick={() => setLibCategory(cat)}
              >
                {cat === 'ALL' ? 'All' : categoryLabel(cat)}
              </button>
            ))}
          </div>

          <div className="strat-library">
            {visibleLibrary.length === 0 && (
              <div className="strat-lib-empty">No blocks match “{blockSearch}”.</div>
            )}
            {visibleLibrary.map(({ cat, items }) => {
              const collapsed = collapsedCats.has(cat) && !blockSearch.trim();
              return (
                <Fragment key={cat}>
                  <div className={`strat-lib-cat${collapsed ? ' collapsed' : ''}`} onClick={() => toggleCat(cat)}>
                    {categoryLabel(cat)}<span className="cat-arrow">▾</span>
                  </div>
                  {!collapsed && items.map(([type, def]) => (
                    <div
                      key={type}
                      className="strat-lib-block"
                      draggable
                      role="button"
                      tabIndex={0}
                      aria-label={`Add ${def.label} block`}
                      title="Drag into a zone, or click to choose one"
                      onDragStart={(e) => { e.dataTransfer.setData('block-type', type); e.dataTransfer.effectAllowed = 'copy'; }}
                      onClick={() => handleLibraryBlockClick(type)}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleLibraryBlockClick(type); } }}
                    >
                      <span className="blk-icon">{def.icon}</span>
                      <span className="blk-label">{def.label}</span>
                    </div>
                  ))}
                </Fragment>
              );
            })}
          </div>

          <div className="strat-lib-foot">
            <i className="fa-regular fa-lightbulb" aria-hidden="true" />
            <span>Drag onto the canvas, or click a block to choose a zone.</span>
          </div>
          </div>
        </aside>

        {/* CENTER: Canvas */}
        <section className="strat-canvas-panel">
          <div className="strat-canvas-toolbar">
            <div className="strat-canvas-title">
              <span className="strat-canvas-dot" aria-hidden="true" />
              <strong>Strategy logic</strong>
              <span>Filters → IF → Actions</span>
            </div>
            <div className="strat-canvas-tools">
              <button
                type="button"
                className="strat-tool-btn"
                title="Clear canvas"
                aria-label="Clear canvas"
                onClick={clearCanvas}
              >
                <i className="fa-regular fa-trash-can" />
              </button>
            </div>
          </div>

          <div className="strat-canvas">
            <div className="strat-zone strat-zone-filters">
              <div className="strat-zone-header">
                <span className="zh-emoji"><i className="fa-solid fa-filter" /></span> Filters
                <span className="strat-zone-hint">All must pass before IF blocks run · strategy timeframe unless a block sets its own</span>
              </div>
              <div
                data-zone-key="filters"
                className={`strat-zone-drop${dragOverZone === 'filters' ? ' drag-over' : ''}`}
                onDragOver={(e) => onDragOverZone(e, 'filters')}
                onDragLeave={() => onDragLeaveZone('filters')}
                onDrop={(e) => onDropZone(e, 'filters')}
              >
                {canvas.filters.length === 0
                  ? <div className="strat-zone-empty">Drag filter blocks here</div>
                  : canvas.filters.map((blk, idx) => (
                    <BlockCard key={blk.id} block={blk} idx={idx} zoneKey="filters" onRemove={removeBlock} onToggleOp={toggleOperator} onEdit={openBlockEdit} />
                  ))}
              </div>
            </div>

            <div className="strat-zone-arrow">↓</div>

            <IfChain
              blocks={canvas.ifBlocks}
              parentId={null}
              depth={1}
              timeframes={isForex ? fxTimeframes : STRAT_TIMEFRAMES}
              dragOverZone={dragOverZone}
              onDragOverZone={onDragOverZone}
              onDragLeaveZone={onDragLeaveZone}
              onDropZone={onDropZone}
              onRemoveBlock={removeBlock}
              onToggleOperator={toggleOperator}
              onEditBlock={openBlockEdit}
              onRemoveIf={removeIfBlock}
              onAddElseIf={addElseIf}
              onAddElse={addElse}
              onIfTimeframeChange={setIfTimeframe}
            />

            <div className="strat-zone strat-zone-exit">
              <div className="strat-zone-header">
                <span className="zh-emoji">🚪</span> Exit Conditions
                <span className="strat-zone-hint">Optional — closes the position when met · strategy timeframe unless a block sets its own</span>
              </div>
              <div
                data-zone-key="exit"
                className={`strat-zone-drop${dragOverZone === 'exit' ? ' drag-over' : ''}`}
                onDragOver={(e) => onDragOverZone(e, 'exit')}
                onDragLeave={() => onDragLeaveZone('exit')}
                onDrop={(e) => onDropZone(e, 'exit')}
              >
                {canvas.exitConditions.length === 0
                  ? <div className="strat-zone-empty">Drag condition blocks here</div>
                  : canvas.exitConditions.map((blk, idx) => (
                    <BlockCard key={blk.id} block={blk} idx={idx} zoneKey="exit" onRemove={removeBlock} onToggleOp={toggleOperator} onEdit={openBlockEdit} />
                  ))}
              </div>
            </div>
          </div>

          <div className="strat-canvas-status">
            <span>
              <i className="fa-solid fa-circle-check" />
              <strong>{health.passed === health.total ? 'All rules valid' : `${health.passed} of ${health.total} checks ready`}</strong>
            </span>
            <span><i className="fa-solid fa-keyboard" /> Drag to add · Click a block to edit</span>
          </div>
        </section>

        {/* RIGHT: Strategy inspector */}
        <aside className="strat-inspector">
          <div className="strat-inspector-head">
            <span className="strat-eyebrow">OVERVIEW</span>
            <h2>Strategy health</h2>
          </div>

          <div className="strat-health-card">
            <div className="strat-health-ring" style={{ '--pct': `${health.pct}` }}>
              <span>{health.pct}%</span>
            </div>
            <div className="strat-health-copy">
              <strong>{health.title}</strong>
              <p>{health.text}</p>
            </div>
          </div>

          <div className="strat-inspector-card strat-markets-card">
            <div className="strat-card-title">
              <span><i className={`fa-solid ${isForex ? 'fa-money-bill-transfer' : 'fa-coins'}`} /> {isForex ? 'Currency pairs' : 'Markets'}</span>
              <span className="strat-mini-pill">
                {marketList.length
                  ? `${marketList.length} ${isForex ? (marketList.length === 1 ? 'pair' : 'pairs') : (marketList.length === 1 ? 'coin' : 'coins')}`
                  : 'None'}
              </span>
            </div>
            <label className="strat-market-input">
              <span className="visually-hidden">{isForex ? 'Traded forex pairs' : 'Traded coins'}</span>
              <input
                type="text"
                value={coinsText}
                onChange={(e) => setCoinsText(e.target.value)}
                placeholder={isForex ? 'EUR_USD, GBP_USD, XAU_USD' : 'BTC, ETH, SOL'}
                aria-label={isForex ? 'Traded forex pairs' : 'Traded coins'}
                spellCheck={false}
                autoComplete="off"
              />
            </label>
            <div className="strat-market-chips" role="group" aria-label={isForex ? 'Quick add forex pair' : 'Quick add coin'}>
              {marketPresets.map((preset) => {
                const canonical = parseCoins(preset, isForex)[0];
                const on = marketList.includes(canonical);
                return (
                  <button
                    key={canonical}
                    type="button"
                    className={`strat-market-chip${on ? ' on' : ''}`}
                    aria-pressed={on}
                    onClick={() => toggleMarket(preset)}
                  >
                    {isForex ? preset.replace('_', '/') : preset}
                  </button>
                );
              })}
            </div>
            <p className="strat-market-help">
              {isForex
                ? 'OANDA format (EUR_USD) or EUR/USD, separated by commas. Used for scanning and backtests.'
                : 'Separate coins with commas — USDT is added automatically (BTC → BTCUSDT).'}
            </p>
            {marketList.length > 0 && (
              <div className="strat-market-canon" aria-label="Saved symbols">
                {marketList.map((sym) => <code key={sym}>{sym}</code>)}
              </div>
            )}
          </div>

          <div className="strat-inspector-card">
            <div className="strat-card-title">
              <span><i className="fa-solid fa-shield-halved" /> Risk preview</span>
              <span className="strat-mini-pill">Paper</span>
            </div>
            <div className="strat-risk-grid">
              <div><span>Direction</span><strong>{risk.direction}</strong></div>
              <div><span>Margin</span><strong>{risk.margin}</strong></div>
              <div><span>Leverage</span><strong>{risk.leverage}</strong></div>
              <div><span>Stop loss</span><strong>{risk.sl}</strong></div>
              <div><span>Take profit</span><strong>{risk.tp}</strong></div>
              <div><span>R : R</span><strong>{risk.rr}</strong></div>
            </div>
          </div>

          <div className="strat-inspector-card">
            <div className="strat-card-title">
              <span><i className="fa-solid fa-list-check" /> Validation</span>
              <span className="strat-mini-pill">{health.passed} / {health.total}</span>
            </div>
            <ul className="strat-checklist">
              {health.items.map((item) => (
                <li key={item.key} className={item.ok ? 'ok' : 'todo'}>
                  <i className={`fa-solid ${item.ok ? 'fa-circle-check' : 'fa-circle'}`} />
                  <div>
                    <strong>{item.label}</strong>
                    <span>{item.hint}</span>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </aside>

        {/* MOBILE block library */}
        <div className="mobile-lib-panel">
          <div className="mobile-lib-cats">
            {['ALL', ...LIB_CATEGORIES].map((cat) => (
              <button key={cat} type="button" className={`mobile-cat-pill${mobileCat === cat ? ' active' : ''}`} onClick={() => setMobileCat(cat)}>
                {cat === 'ALL' ? 'All Blocks' : categoryLabel(cat)}
              </button>
            ))}
          </div>
          <div className="mobile-lib-blocks">
            {Object.entries(BLOCK_DEFS).filter(([, def]) => mobileCat === 'ALL' || def.category === mobileCat).map(([type, def]) => (
              <button
                key={type}
                type="button"
                className="mobile-lib-chip"
                onPointerDown={(event) => startTouchBlockDrag(event, type)}
                onPointerMove={moveTouchBlockDrag}
                onPointerUp={endTouchBlockDrag}
                onPointerCancel={cancelTouchBlockDrag}
                onClick={() => {
                  if (suppressChipClickRef.current) { suppressChipClickRef.current = false; return; }
                  openMobilePicker(type);
                }}
                title="Drag onto a zone, or tap to choose one"
              >
                <span>{def.icon}</span>{def.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* ── Block Edit Modal ── */}
      {editingBlock && (() => {
        const def = BLOCK_DEFS[editingBlock.type];
        if (!def) return null;
        const isEntry = editingBlock.type === 'ENTER_POSITION';
        const sizeVal = Math.max(0, Number(editValues.sizeValue) || 0);
        const leverage = Math.max(1, Math.min(125, Number(editValues.leverage) || 1));
        const isPct = editValues.sizeType !== 'fixed_usdt';
        const slVal = Math.max(0, Number(editValues.slPnl) || 0);
        const tpVal = Math.max(0, Number(editValues.tpPnl) || 0);
        const notional = isPct ? null : sizeVal * leverage;
        const atrStop = editValues.stopMode === 'atr';
        const atrMult = Math.max(0.1, Number(editValues.atrMult) || 2);
        const atrPeriod = Math.max(1, Math.round(Number(editValues.atrPeriod) || 20));
        const stopPct = !atrStop && notional > 0 && slVal > 0 ? (slVal / notional) * 100 : null;
        const tone = CATEGORY_TONES[def.category] || 'blue';
        const categoryIcon = CATEGORY_ICONS[def.category] || 'fa-cube';
        const previewParams = { ...def.defaults, ...editValues };
        let previewSummary = def.label;
        try {
          previewSummary = def.summary(previewParams) || def.label;
        } catch { /* keep the label as a fallback */ }
        const previewStats = def.params.slice(0, 4).map((p) => {
          const raw = editValues[p.key];
          if (p.type === 'select') {
            const option = p.options.find((opt) => (typeof opt === 'object' ? opt.value : opt) === raw);
            return {
              label: p.label,
              value: option && typeof option === 'object' ? option.label : (raw ?? '—'),
            };
          }
          return { label: p.label, value: raw === '' || raw == null ? '—' : raw };
        });
        return (
          <div className="strat-modal-bg open">
            <div className="strat-modal strat-edit-modal" role="dialog" aria-modal="true" aria-labelledby="stratEditTitle">
              <header className="strat-modal-head">
                <div className="strat-modal-title">
                  <span className={`strat-modal-icon tone-${tone}`}>
                    <i className={`fa-solid ${categoryIcon}`} />
                  </span>
                  <div>
                    <span className="strat-eyebrow">{def.category}</span>
                    <h2 id="stratEditTitle">{def.label}</h2>
                  </div>
                </div>
                <button type="button" className="strat-modal-x" onClick={() => setEditingBlock(null)} aria-label="Close">
                  <i className="fa-solid fa-xmark" />
                </button>
              </header>

              <div className="strat-modal-body">
                <div className="strat-form-grid">
                  {isForex && editingBlock?.type === 'ENTER_POSITION' && (
                    <div className="strat-field-help" style={{ gridColumn: '1 / -1', marginBottom: 2, padding: '9px 11px', borderRadius: 9, background: 'rgba(43,182,115,.09)', border: '1px solid rgba(43,182,115,.22)', lineHeight: 1.55 }}>
                      <strong>Forex sizing (OANDA units):</strong> Risk % sizes units from account equity, stop distance and pip value; fixed-margin modes commit account-currency margin and OANDA&apos;s margin rate sets leverage. PnL-mode SL/TP amounts are in your account currency.
                    </div>
                  )}
                  {def.params.map((p, index) => (
                    <div className="strat-field" style={{ '--i': index }} key={p.key}>
                      <label>{isForex && editingBlock?.type === 'ENTER_POSITION' ? p.label.replace(/USDT/g, 'account ccy') : p.label}</label>
                      {p.type === 'select' ? (
                        <div className="strat-select-wrap">
                          <select
                            aria-label={p.label}
                            value={editValues[p.key] ?? ''}
                            autoFocus={index === 0}
                            onChange={(e) => setEditValues((v) => ({ ...v, [p.key]: e.target.value }))}
                          >
                            {p.options.map((opt) => {
                              const value = typeof opt === 'object' ? opt.value : opt;
                              let label = typeof opt === 'object' ? opt.label : opt;
                              if (isForex && editingBlock?.type === 'ENTER_POSITION') label = label.replace(/USDT/g, 'account ccy');
                              return <option key={value} value={value}>{label}</option>;
                            })}
                          </select>
                          <i className="fa-solid fa-chevron-down" aria-hidden="true" />
                        </div>
                      ) : (
                        <input
                          aria-label={p.label}
                          type={p.type || 'text'}
                          min={p.min}
                          max={p.max}
                          step={p.step}
                          placeholder={p.placeholder}
                          value={editValues[p.key] ?? ''}
                          autoFocus={index === 0}
                          onChange={(e) => setEditValues((v) => ({ ...v, [p.key]: e.target.value }))}
                        />
                      )}
                      {p.help && <div className="strat-field-help">{isForex && editingBlock?.type === 'ENTER_POSITION' ? p.help.replace(/USDT/g, 'account currency') : p.help}</div>}
                    </div>
                  ))}
                  {(editingBlock?.zoneKey === 'filters' || editingBlock?.zoneKey === 'exit') && (
                    <div className="strat-field">
                      <label>Timeframe (optional)</label>
                      <div className="strat-select-wrap">
                        <select
                          aria-label="Condition timeframe"
                          value={editTimeframe}
                          onChange={(e) => setEditTimeframe(e.target.value)}
                        >
                          <option value="">Strategy timeframe (default)</option>
                          {(isForex ? fxTimeframes : STRAT_TIMEFRAMES).map((tf) => (
                            <option key={tf} value={tf}>{tf}</option>
                          ))}
                        </select>
                        <i className="fa-solid fa-chevron-down" aria-hidden="true" />
                      </div>
                      <div className="strat-field-help">
                        Filters and exit conditions are evaluated on the strategy timeframe unless a timeframe is chosen here.
                      </div>
                    </div>
                  )}
                </div>

                {isEntry && (
                  <div className="strat-entry-note">
                    <i className="fa-solid fa-circle-info" />
                    <span>
                      {atrStop
                        ? `Stop distance = ${atrMult}×ATR(${atrPeriod}), recalculated on every signal.`
                        : 'SL/TP are converted to price levels from the final position size.'}
                    </span>
                  </div>
                )}
                {stopPct != null && stopPct < 0.15 && (
                  <div className="strat-entry-warning">
                    <i className="fa-solid fa-triangle-exclamation" />
                    <span>Very tight stop: {stopPct.toFixed(2)}% of notional. It can trigger inside a single candle — increase the SL or reduce leverage/size.</span>
                  </div>
                )}
              </div>

              <div className={`strat-modal-preview${previewExpanded ? ' is-expanded' : ''}`}>
                <div className="strat-preview-head">
                  <div className="strat-preview-label">
                    <i className="fa-solid fa-wand-magic-sparkles" /> Live preview
                  </div>
                  <button
                    type="button"
                    className="strat-preview-toggle"
                    aria-expanded={previewExpanded}
                    aria-controls="stratPreviewStats"
                    onClick={() => setPreviewExpanded((v) => !v)}
                  >
                    {previewExpanded ? 'Hide details' : 'Details'}
                    <i className={`fa-solid fa-chevron-${previewExpanded ? 'up' : 'down'}`} aria-hidden="true" />
                  </button>
                </div>
                <div className="strat-preview-rule">
                  <span className="strat-preview-chip">{def.label}</span>
                  <strong>{previewSummary}</strong>
                </div>
                <div className="strat-preview-stats" id="stratPreviewStats">
                  {isEntry ? (
                    <>
                      <div><span>Margin</span><strong>{isPct ? `${sizeVal}% of equity` : `${sizeVal} ${isForex ? 'acct ccy' : 'USDT'}`}</strong></div>
                      <div><span>Notional</span><strong>{isPct ? `${sizeVal}% × equity × ${leverage}x` : `${(sizeVal * leverage).toFixed(2)} ${isForex ? 'acct ccy' : 'USDT'}`}</strong></div>
                      <div><span>Stop loss</span><strong>{atrStop ? `${atrMult}×ATR` : (slVal > 0 ? `-${slVal} ${isForex ? 'acct ccy' : 'USDT'}` : 'None')}</strong></div>
                      <div><span>Take profit</span><strong>{tpVal > 0 ? `+${tpVal} ${isForex ? 'acct ccy' : 'USDT'}` : 'None'}</strong></div>
                    </>
                  ) : previewStats.map((stat) => (
                    <div key={stat.label}>
                      <span>{stat.label}</span>
                      <strong>{String(stat.value)}</strong>
                    </div>
                  ))}
                </div>
              </div>

              <footer className="strat-modal-foot">
                <button type="button" className="strat-btn danger-ghost" onClick={deleteEditingBlock}>
                  <i className="fa-regular fa-trash-can" /> Delete block
                </button>
                <div className="strat-modal-foot-right">
                  <button type="button" className="strat-btn ghost" onClick={() => setEditingBlock(null)}>Cancel</button>
                  <button type="button" className="strat-btn primary" onClick={applyBlockEdit}>
                    <i className="fa-solid fa-check" /> Apply changes
                  </button>
                </div>
              </footer>
            </div>
          </div>
        );
      })()}

      {/* ── Overwrite Conflict Modal ── */}
      {overwrite && (
        <div className="strat-modal-bg open">
          <div className="strat-modal" role="dialog" aria-modal="true" aria-labelledby="overwriteTitle">
            <h3 id="overwriteTitle">Strategy Already Exists</h3>
            <p style={{ color: '#9aa5b4', fontSize: '0.88rem', margin: '0 0 1rem' }}>
              Strategy &quot;{overwrite.name}&quot; already exists. Overwrite it or save as a new strategy?
            </p>
            <div className="strat-modal-btns">
              <button type="button" className="strat-btn danger" style={{ flex: 1 }} onClick={confirmOverwrite}>Overwrite</button>
              <button type="button" className="strat-btn" style={{ flex: 1 }} onClick={saveOverwriteAsNew}>Save as New</button>
              <button type="button" className="strat-btn" style={{ flex: 1 }} onClick={() => setOverwrite(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {/* ── Pine Script Modal ── */}
      {pineOpen && (
        <div className="strat-modal-bg open" id="pineModal">
          <div className="strat-modal" role="dialog" aria-modal="true" aria-labelledby="pineModalTitle">
            <div className="pine-modal-hdr">
              <span id="pineModalTitle">📜 Pine Script Export</span>
              <button type="button" onClick={() => setPineOpen(false)} aria-label="Close Pine Script export" autoFocus>✕</button>
            </div>
            <pre className="strat-pine-out">{pineScript}</pre>
            <div className="pine-modal-ftr">
              <button type="button" className="strat-btn" onClick={copyPine}>Copy</button>
              <button type="button" className="strat-btn" onClick={() => window.open('https://www.tradingview.com/chart/', '_blank')}>TradingView ↗</button>
              <button type="button" className="strat-btn" onClick={() => setPineOpen(false)}>Close</button>
            </div>
          </div>
        </div>
      )}

      {/* ── Destination picker (block click) ── */}
      {/* All blocks popup: search + category pills + grid (same pattern as the Indicator Builder picker) */}
      {libPopOpen && (
        <div className="strat-modal-bg open" onClick={(e) => { if (e.target === e.currentTarget) setLibPopOpen(false); }}>
          <div className="strat-modal slp-modal" ref={libPopRef} role="dialog" aria-modal="true" aria-labelledby="slpTitle">
            <header className="strat-modal-head">
              <div className="strat-modal-title">
                <span className="strat-modal-icon tone-blue"><i className="fa-solid fa-table-cells-large" /></span>
                <div>
                  <span className="strat-eyebrow">BLOCK LIBRARY</span>
                  <h2 id="slpTitle">Choose a block</h2>
                </div>
              </div>
              <button type="button" className="strat-modal-x" onClick={() => setLibPopOpen(false)} aria-label="Close">
                <i className="fa-solid fa-xmark" />
              </button>
            </header>
            <div className="strat-modal-body slp-body">
              <div className="strat-search">
                <i className="fa-solid fa-magnifying-glass" aria-hidden="true" />
                <input
                  type="search"
                  placeholder="Search blocks..."
                  aria-label="Search blocks"
                  value={libPopSearch}
                  onChange={(e) => setLibPopSearch(e.target.value)}
                />
              </div>
              <div className="slp-cats" role="group" aria-label="Block category">
                {['ALL', ...LIB_CATEGORIES].map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    className={`strat-cat-pill${libPopCat === cat ? ' active' : ''}`}
                    aria-pressed={libPopCat === cat}
                    onClick={() => setLibPopCat(cat)}
                  >
                    {cat === 'ALL' ? 'All' : categoryLabel(cat)}
                  </button>
                ))}
              </div>
              <div className="slp-grid">
                {libPopBlocks.length === 0 && (
                  <div className="slp-empty">
                    No blocks{libPopSearch.trim() ? ' match' : ' found'}{libPopSearch.trim() ? ` matching "${libPopSearch.trim()}"` : ''}{libPopCat !== 'ALL' ? ` in ${libPopCat}` : ''}.
                  </div>
                )}
                {libPopBlocks.map(([type, def]) => (
                  <button
                    key={type}
                    type="button"
                    className="slp-item"
                    onClick={() => { setLibPopOpen(false); handleLibraryBlockClick(type); }}
                  >
                    <span className="slp-ic" aria-hidden="true">{def.icon}</span>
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

      {mobilePicker && (
        <div className="mobile-zone-bg open" onClick={(e) => { if (e.target === e.currentTarget) setMobilePicker(null); }}>
          <div className="mobile-zone-sheet strat-picker-sheet" role="dialog" aria-modal="true" aria-labelledby="stratPickerTitle">
            <div className="mobile-zone-handle" />

            <header className="strat-picker-head">
              <div className="strat-modal-title">
                <span className="strat-modal-icon tone-blue">
                  <i className="fa-solid fa-arrow-down-wide-short" />
                </span>
                <div>
                  <span className="strat-eyebrow">ADD BLOCK</span>
                  <h2 id="stratPickerTitle">Where should this block go?</h2>
                </div>
              </div>
              <button type="button" className="strat-modal-x" onClick={() => setMobilePicker(null)} aria-label="Close">
                <i className="fa-solid fa-xmark" />
              </button>
            </header>

            <div className="strat-picker-body">
              <div className="strat-picker-block">
                <span className="blk-icon">{BLOCK_DEFS[mobilePicker]?.icon}</span>
                <div>
                  <strong>{BLOCK_DEFS[mobilePicker]?.label}</strong>
                  <small>{BLOCK_DEFS[mobilePicker]?.category}</small>
                </div>
              </div>
              <div className="strat-zone-options">
                {computeMobileZones(mobilePicker, canvas).map((z, index) => (
                  <button key={z.key} type="button" className="strat-zone-option" autoFocus={index === 0} onClick={() => pickMobileZone(z.key)}>
                    <span className={`strat-zone-option-icon tone-${z.tone}`}>
                      <i className={`fa-solid ${z.icon}`} />
                    </span>
                    <span className="strat-zone-option-copy">
                      <strong>{z.title}</strong>
                      <small>{z.desc}</small>
                    </span>
                    <i className="fa-solid fa-chevron-right strat-zone-option-arrow" />
                  </button>
                ))}
              </div>
            </div>

            <footer className="strat-picker-foot">
              <span className="strat-picker-hint">
                <i className="fa-regular fa-lightbulb" /> You can also drag the block onto a zone.
              </span>
              <button type="button" className="strat-btn ghost" onClick={() => setMobilePicker(null)}>Cancel</button>
            </footer>
          </div>
        </div>
      )}

      {toast && <div className="strat-toast">{toast}</div>}
      {touchDragType && createPortal(
        <div ref={touchGhostRef} className="strat-touch-ghost" aria-hidden="true">
          <span className="blk-icon">{BLOCK_DEFS[touchDragType]?.icon}</span>
          <span className="blk-label">{BLOCK_DEFS[touchDragType]?.label}</span>
        </div>,
        document.body,
      )}
    </div>
  );
}
