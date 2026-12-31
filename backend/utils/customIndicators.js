'use strict';

/**
 * Custom Indicator pipeline engine.
 *
 * A custom indicator is a vertical chain of steps. Every step references one
 * or two earlier steps by id, so the graph is always acyclic by construction.
 * The last step must be an OUTPUT block that describes how the indicator is
 * rendered on charts / read by the Strategy Builder.
 *
 * Exports:
 *   BLOCK_DEFS / BLOCK_CATEGORIES / LIMITS  — palette metadata (also sent to UI)
 *   validateSteps(steps)                    — rules + inline issues/warnings
 *   computeIndicator(def, candles, opts)    — full evaluation (aligned values + plot series)
 *   computeForCondition(def, candles, opts) — just aligned output values (for bots/backtests)
 *   generatePine(def)                       — Pine Script v5 export
 *   attachCustomIndicators(ind, defs, opts) — attach series to a strategy indicator snapshot
 *   isCustomBlockType / customIdFromBlock
 *   clearCache / cacheStats
 */

// Smart Money Concepts (stateful zone / structure detectors) — see utils/smc.js.
const crypto = require('crypto');
const smc = require('./smc');
// Shared Supertrend series — single source of truth used by the Strategy
// Builder's native SUPERTREND block as well (TradingView ta.supertrend rules).
const { calcSupertrendSeries } = require('./indicators');

const LIMITS = {
  MAX_STEPS: 20,
  WARN_STEPS: 15,
  MAX_PERIOD: 500,
  COMPUTE_TIMEOUT_MS: 2000,
  CACHE_TTL_MS: 60_000,
  CACHE_MAX_ENTRIES: 400,
};

const BUILTIN_INDICATORS = [
  'RSI', 'MACD', 'EMA', 'SMA', 'ATR', 'BB', 'Stochastic', 'ADX',
  'Supertrend', 'Ichimoku', 'VWAP', 'CCI', 'MFI', 'OBV',
  'PSAR', 'Williams %R', 'Stoch RSI', 'DMI', 'Session VWAP',
];

const PRICE_SOURCES = [
  { value: 'open', label: 'Open' },
  { value: 'high', label: 'High' },
  { value: 'low', label: 'Low' },
  { value: 'close', label: 'Close' },
  { value: 'volume', label: 'Volume' },
  { value: 'hl2', label: 'HL2 — (High+Low)/2' },
  { value: 'hlc3', label: 'HLC3 — (High+Low+Close)/3' },
  { value: 'ohlc4', label: 'OHLC4 — (Open+High+Low+Close)/4' },
];

const BLOCK_CATEGORIES = [
  'INPUT', 'SMOOTHING', 'ROLLING', 'MATH', 'SHIFT', 'SCALING', 'MOMENTUM', 'SMC', 'LOGIC', 'OUTPUT',
];

const numParam = (key, label, opts = {}) => ({
  key, label, type: opts.int ? 'int' : 'number',
  default: opts.default ?? 14,
  min: opts.min ?? 1,
  max: opts.max ?? LIMITS.MAX_PERIOD,
  step: opts.step ?? (opts.int ? 1 : 'any'),
  ...(opts.showFor ? { showFor: opts.showFor } : {}),
  ...(opts.help ? { help: opts.help } : {}),
});

const BLOCK_DEFS = {
  // ── A. Inputs ────────────────────────────────────────────────────────
  INPUT: {
    label: 'Price / Volume', icon: 'fa-solid fa-chart-simple', category: 'INPUT',
    inputs: [],
    defaults: { source: 'close' },
    params: [{
      key: 'source', label: 'Source', type: 'select', default: 'close',
      options: PRICE_SOURCES,
    }],
    summary: (p) => `Input · ${PRICE_SOURCES.find((o) => o.value === (p?.source || 'close'))?.label || 'Close'}`,
  },
  BUILTIN: {
    label: 'Built-in Indicator', icon: 'fa-solid fa-wave-square', category: 'INPUT',
    inputs: [],
    defaults: {
      indicator: 'RSI', period: 14, fast: 12, slow: 26, signal: 9,
      mult: 2, k: 14, d: 3, tenkan: 9, kijun: 26, senkouB: 52,
      step: 0.02, max: 0.2, rsiPeriod: 14, stochPeriod: 14,
      ichimokuLine: 'tenkan', dmiLine: 'plus',
      // Output selectors (IND-04/05/06/07). Defaults preserve the historical
      // single-output behaviour for saved indicators: BB upper, MACD
      // histogram, Stochastic %D, Stoch RSI %D.
      bbOutput: 'upper', macdOutput: 'histogram', stochOutput: 'd',
      kSmooth: 1, stochRsiOutput: 'd',
    },
    params: [
      { key: 'indicator', label: 'Indicator', type: 'select', default: 'RSI', options: BUILTIN_INDICATORS },
      numParam('period', 'Period', { default: 14, min: 1, max: LIMITS.MAX_PERIOD, int: true, showFor: ['RSI', 'EMA', 'SMA', 'ATR', 'BB', 'ADX', 'VWAP', 'CCI', 'MFI', 'Williams %R', 'DMI', 'Supertrend'] }),
      numParam('fast', 'Fast Period', { default: 12, min: 1, max: LIMITS.MAX_PERIOD, int: true, showFor: ['MACD'] }),
      numParam('slow', 'Slow Period', { default: 26, min: 2, max: LIMITS.MAX_PERIOD, int: true, showFor: ['MACD'] }),
      numParam('signal', 'Signal Period', { default: 9, min: 1, max: 100, int: true, showFor: ['MACD'] }),
      numParam('mult', 'Multiplier / StdDev', { default: 2, min: 0.1, max: 20, step: 0.1, showFor: ['BB', 'Supertrend'] }),
      // IND-06: for Stochastic, `k` has always been the lookback (saved
      // indicators store it as such); label it honestly and add a real
      // %K smoothing param (default 1 = historical output unchanged).
      numParam('k', 'Lookback (%K period)', { default: 14, min: 1, max: LIMITS.MAX_PERIOD, int: true, showFor: ['Stochastic'] }),
      numParam('k', '%K Smoothing', { default: 14, min: 1, max: LIMITS.MAX_PERIOD, int: true, showFor: ['Stoch RSI'] }),
      numParam('kSmooth', '%K Smoothing', { default: 1, min: 1, max: 100, int: true, showFor: ['Stochastic'] }),
      { key: 'bbOutput', label: 'BB Output', type: 'select', default: 'upper', showFor: ['BB'], options: [{ value: 'upper', label: 'Upper band' }, { value: 'middle', label: 'Middle (SMA)' }, { value: 'lower', label: 'Lower band' }, { value: 'percentB', label: '%B' }, { value: 'bandwidth', label: 'Bandwidth' }] },
      { key: 'macdOutput', label: 'MACD Output', type: 'select', default: 'histogram', showFor: ['MACD'], options: [{ value: 'histogram', label: 'Histogram' }, { value: 'line', label: 'MACD line' }, { value: 'signal', label: 'Signal line' }] },
      { key: 'stochOutput', label: 'Stochastic Output', type: 'select', default: 'd', showFor: ['Stochastic'], options: [{ value: 'k', label: '%K' }, { value: 'd', label: '%D' }] },
      { key: 'stochRsiOutput', label: 'Stoch RSI Output', type: 'select', default: 'd', showFor: ['Stoch RSI'], options: [{ value: 'k', label: '%K' }, { value: 'd', label: '%D' }] },
      numParam('d', '%D Smoothing', { default: 3, min: 1, max: 100, int: true, showFor: ['Stochastic', 'Stoch RSI'] }),
      numParam('tenkan', 'Tenkan Period', { default: 9, min: 1, max: 200, int: true, showFor: ['Ichimoku'] }),
      numParam('kijun', 'Kijun Period', { default: 26, min: 1, max: 200, int: true, showFor: ['Ichimoku'] }),
      numParam('senkouB', 'Senkou B Period', { default: 52, min: 1, max: 300, int: true, showFor: ['Ichimoku'] }),
      numParam('step', 'PSAR Step', { default: 0.02, min: 0.001, max: 1, step: 0.001, showFor: ['PSAR'] }),
      numParam('max', 'PSAR Max', { default: 0.2, min: 0.01, max: 2, step: 0.01, showFor: ['PSAR'] }),
      numParam('rsiPeriod', 'Stoch RSI RSI Period', { default: 14, min: 2, max: 200, int: true, showFor: ['Stoch RSI'] }),
      numParam('stochPeriod', 'Stoch RSI Stochastic Period', { default: 14, min: 2, max: 200, int: true, showFor: ['Stoch RSI'] }),
      { key: 'ichimokuLine', label: 'Ichimoku Line', type: 'select', default: 'tenkan', options: [{ value: 'tenkan', label: 'Tenkan-sen' }, { value: 'kijun', label: 'Kijun-sen' }, { value: 'senkouA', label: 'Senkou Span A' }, { value: 'senkouB', label: 'Senkou Span B' }], showFor: ['Ichimoku'] },
      { key: 'dmiLine', label: 'DMI Line', type: 'select', default: 'plus', options: [{ value: 'plus', label: '+DI (bullish)' }, { value: 'minus', label: '−DI (bearish)' }], showFor: ['DMI'] },
    ],
    summary: (p) => {
      const ind = p?.indicator || 'RSI';
      if (ind === 'MACD') return `MACD ${p?.macdOutput || 'histogram'}(${p?.fast ?? 12},${p?.slow ?? 26},${p?.signal ?? 9})`;
      if (ind === 'BB') return `BB ${p?.bbOutput || 'upper'}(${p?.period ?? 14},${p?.mult ?? 2})`;
      if (ind === 'Stochastic') return `Stochastic %${(p?.stochOutput || 'd').toUpperCase()}(lookback ${p?.k ?? 14}, %K smooth ${p?.kSmooth ?? 1}, %D ${p?.d ?? 3})`;
      if (ind === 'Supertrend') return `Supertrend(${p?.period ?? 14},${p?.mult ?? 2})`;
      if (ind === 'Ichimoku') {
        const line = p?.ichimokuLine || 'tenkan';
        const label = { tenkan: `Tenkan ${p?.tenkan ?? 9}`, kijun: `Kijun ${p?.kijun ?? 26}`, senkouA: 'Senkou A', senkouB: `Senkou B ${p?.senkouB ?? 52}` }[line] || line;
        return `Ichimoku ${label}`;
      }
      if (ind === 'PSAR') return `PSAR(${p?.step ?? 0.02}, ${p?.max ?? 0.2})`;
      if (ind === 'Stoch RSI') return `StochRSI %${(p?.stochRsiOutput || 'd').toUpperCase()}(${p?.rsiPeriod ?? 14}, ${p?.stochPeriod ?? 14}, ${p?.k ?? 14}, ${p?.d ?? 3})`;
      if (ind === 'DMI') return `DMI ${p?.dmiLine === 'minus' ? '−DI' : '+DI'}(${p?.period ?? 14})`;
      if (ind === 'OBV') return 'OBV';
      return `${ind}(${p?.period ?? 14})`;
    },
  },
  CONSTANT: {
    label: 'Constant Value', icon: 'fa-solid fa-hashtag', category: 'INPUT',
    inputs: [],
    defaults: { value: 1 },
    params: [{ key: 'value', label: 'Value', type: 'number', default: 1, min: -1000000000, max: 1000000000, step: 'any' }],
    summary: (p) => `Constant ${p?.value ?? 1}`,
  },

  // ── B. Moving average / smoothing ────────────────────────────────────
  SMA: {
    label: 'Simple Moving Average', icon: 'fa-solid fa-chart-line', category: 'SMOOTHING',
    inputs: ['input'], defaults: { period: 14 },
    params: [numParam('period', 'Period', { default: 14, int: true })],
    summary: (p) => `SMA(${p?.period ?? 14})`,
  },
  EMA: {
    label: 'Exponential Moving Average', icon: 'fa-solid fa-chart-line', category: 'SMOOTHING',
    inputs: ['input'], defaults: { period: 14 },
    params: [numParam('period', 'Period', { default: 14, int: true })],
    summary: (p) => `EMA(${p?.period ?? 14})`,
  },
  WMA: {
    label: 'Weighted Moving Average', icon: 'fa-solid fa-chart-line', category: 'SMOOTHING',
    inputs: ['input'], defaults: { period: 14 },
    params: [numParam('period', 'Period', { default: 14, int: true })],
    summary: (p) => `WMA(${p?.period ?? 14})`,
  },
  HMA: {
    label: 'Hull Moving Average', icon: 'fa-solid fa-chart-line', category: 'SMOOTHING',
    inputs: ['input'], defaults: { period: 9 },
    params: [numParam('period', 'Period', { default: 9, int: true, min: 2 })],
    summary: (p) => `HMA(${p?.period ?? 9})`,
  },
  SMOOTH: {
    label: 'Smoothing / Lag Filter', icon: 'fa-solid fa-water', category: 'SMOOTHING',
    inputs: ['input'], defaults: { alpha: 0.2 },
    params: [{ key: 'alpha', label: 'Smoothing factor (α)', type: 'number', default: 0.2, min: 0.01, max: 1, step: 0.01, help: '0.01 = very smooth / slow, 1 = no smoothing.' }],
    summary: (p) => `Smooth(α=${p?.alpha ?? 0.2})`,
  },

  // ── C. Rolling window / statistics ───────────────────────────────────
  HIGHEST: {
    label: 'Highest over N bars', icon: 'fa-solid fa-arrow-up', category: 'ROLLING',
    inputs: ['input'], defaults: { period: 14 },
    params: [numParam('period', 'Period', { default: 14, int: true })],
    summary: (p) => `Highest(${p?.period ?? 14})`,
  },
  LOWEST: {
    label: 'Lowest over N bars', icon: 'fa-solid fa-arrow-down', category: 'ROLLING',
    inputs: ['input'], defaults: { period: 14 },
    params: [numParam('period', 'Period', { default: 14, int: true })],
    summary: (p) => `Lowest(${p?.period ?? 14})`,
  },
  SUM: {
    label: 'Sum over N bars', icon: 'fa-solid fa-sigma', category: 'ROLLING',
    inputs: ['input'], defaults: { period: 14 },
    params: [numParam('period', 'Period', { default: 14, int: true })],
    summary: (p) => `Sum(${p?.period ?? 14})`,
  },
  STDDEV: {
    label: 'Standard Deviation', icon: 'fa-solid fa-chart-area', category: 'ROLLING',
    inputs: ['input'], defaults: { period: 20 },
    params: [numParam('period', 'Period', { default: 20, int: true })],
    summary: (p) => `StdDev(${p?.period ?? 20})`,
  },
  VARIANCE: {
    label: 'Variance over N bars', icon: 'fa-solid fa-chart-area', category: 'ROLLING',
    inputs: ['input'], defaults: { period: 20 },
    params: [numParam('period', 'Period', { default: 20, int: true })],
    summary: (p) => `Variance(${p?.period ?? 20})`,
  },
  AVG: {
    label: 'Rolling Average', icon: 'fa-solid fa-divide', category: 'ROLLING',
    inputs: ['input'], defaults: { period: 14 },
    params: [numParam('period', 'Period', { default: 14, int: true })],
    summary: (p) => `RollingAvg(${p?.period ?? 14})`,
  },

  // ── D. Math / operators ──────────────────────────────────────────────
  ADD: {
    label: 'Add (+)', icon: 'fa-solid fa-plus', category: 'MATH',
    inputs: ['a', 'b'], defaults: {},
    params: [], summary: () => 'A + B',
  },
  SUBTRACT: {
    label: 'Subtract (−)', icon: 'fa-solid fa-minus', category: 'MATH',
    inputs: ['a', 'b'], defaults: {},
    params: [], summary: () => 'A − B',
  },
  MULTIPLY: {
    label: 'Multiply (×)', icon: 'fa-solid fa-xmark', category: 'MATH',
    inputs: ['a', 'b'], defaults: {},
    params: [], summary: () => 'A × B',
  },
  DIVIDE: {
    label: 'Divide (÷)', icon: 'fa-solid fa-divide', category: 'MATH',
    inputs: ['a', 'b'], defaults: {},
    params: [], summary: () => 'A ÷ B',
  },
  ABS: {
    label: 'Absolute Value', icon: 'fa-solid fa-font', category: 'MATH',
    inputs: ['input'], defaults: {},
    params: [], summary: () => '|A|',
  },
  MIN: {
    label: 'Min of two values', icon: 'fa-solid fa-arrow-down-short-wide', category: 'MATH',
    inputs: ['a', 'b'], defaults: {},
    params: [], summary: () => 'Min(A, B)',
  },
  MAX: {
    label: 'Max of two values', icon: 'fa-solid fa-arrow-up-wide-short', category: 'MATH',
    inputs: ['a', 'b'], defaults: {},
    params: [], summary: () => 'Max(A, B)',
  },
  PCT_CHANGE: {
    label: 'Percentage Change ((A−B)/B×100)', icon: 'fa-solid fa-percent', category: 'MATH',
    inputs: ['a', 'b'], defaults: {},
    params: [], summary: () => '(A − B) / B × 100',
  },

  // ── E. Time shift ────────────────────────────────────────────────────
  SHIFT: {
    label: 'Value N bars ago (Lag)', icon: 'fa-solid fa-clock-rotate-left', category: 'SHIFT',
    inputs: ['input'], defaults: { offset: 1 },
    params: [numParam('offset', 'Offset (bars)', { default: 1, int: true, min: 1, max: 500 })],
    summary: (p) => `Lag(${p?.offset ?? 1})`,
  },
  SHIFT_AHEAD: {
    label: 'Value N bars ahead (Research only)', icon: 'fa-solid fa-forward', category: 'SHIFT',
    inputs: ['input'], defaults: { offset: 1 }, researchOnly: true,
    params: [numParam('offset', 'Offset (bars)', { default: 1, int: true, min: 1, max: 500, help: 'Look-ahead is for research/backtesting only and is disabled in live strategies and scans.' })],
    summary: (p) => `Lead(${p?.offset ?? 1})`,
  },

  // ── F. Normalization / scaling ───────────────────────────────────────
  NORMALIZE: {
    label: 'Normalize to 0–100 (min-max)', icon: 'fa-solid fa-sliders', category: 'SCALING',
    inputs: ['input'], defaults: { period: 14 },
    params: [numParam('period', 'Lookback window', { default: 14, int: true })],
    summary: (p) => `Normalize(${p?.period ?? 14}) → 0–100`,
  },
  ZSCORE: {
    label: 'Z-Score Normalization', icon: 'fa-solid fa-sliders', category: 'SCALING',
    inputs: ['input'], defaults: { period: 20 },
    params: [numParam('period', 'Lookback window', { default: 20, int: true })],
    summary: (p) => `Z-Score(${p?.period ?? 20})`,
  },
  CLAMP: {
    label: 'Clamp (min / max)', icon: 'fa-solid fa-compress', category: 'SCALING',
    inputs: ['input'], defaults: { min: 0, max: 100 },
    params: [
      { key: 'min', label: 'Min', type: 'number', default: 0, min: -1000000000, max: 1000000000, step: 'any' },
      { key: 'max', label: 'Max', type: 'number', default: 100, min: -1000000000, max: 1000000000, step: 'any' },
    ],
    summary: (p) => `Clamp(${p?.min ?? 0}, ${p?.max ?? 100})`,
  },

  // ── G. Rate / momentum ───────────────────────────────────────────────
  ROC: {
    label: 'Rate of Change (%)', icon: 'fa-solid fa-gauge-high', category: 'MOMENTUM',
    inputs: ['input'], defaults: { period: 10 },
    params: [numParam('period', 'Period', { default: 10, int: true })],
    summary: (p) => `ROC(${p?.period ?? 10})`,
  },
  MOMENTUM: {
    label: 'Momentum (value − N ago)', icon: 'fa-solid fa-bolt', category: 'MOMENTUM',
    inputs: ['input'], defaults: { period: 10 },
    params: [numParam('period', 'Period', { default: 10, int: true })],
    summary: (p) => `Momentum(${p?.period ?? 10})`,
  },
  SLOPE: {
    label: 'Derivative / Slope over N bars', icon: 'fa-solid fa-arrow-trend-up', category: 'MOMENTUM',
    inputs: ['input'], defaults: { period: 5 },
    params: [numParam('period', 'Period', { default: 5, int: true, min: 2 })],
    summary: (p) => `Slope(${p?.period ?? 5})`,
  },

  // ── G2. Regression / correlation ─────────────────────────────────────
  LINREG: {
    label: 'Linear Regression (fitted value)', icon: 'fa-solid fa-chart-line', category: 'ROLLING',
    inputs: ['input'], defaults: { period: 14 },
    params: [numParam('period', 'Period', { default: 14, int: true })],
    summary: (p) => `LinReg(${p?.period ?? 14})`,
  },
  CORRELATION: {
    label: 'Correlation (A vs B)', icon: 'fa-solid fa-link', category: 'ROLLING',
    inputs: ['a', 'b'], defaults: { period: 20 },
    params: [numParam('period', 'Period', { default: 20, int: true })],
    summary: (p) => `Correlation(${p?.period ?? 20})`,
  },

  // ── H. Logic / comparison ────────────────────────────────────────────
  // SMC — Smart Money Concepts: stateful zone + market-structure detectors.
  // These scan the candle stream bar by bar and keep state (active zones, last
  // swings, structure bias), always using only bars up to the current one.
  SMC_FVG: {
    label: 'Fair Value Gap (FVG)', icon: 'fa-solid fa-layer-group', category: 'SMC',
    inputs: [], produces: 'zone', zoneKind: 'fvg',
    defaults: { minGapMode: 'atr', minGap: 0.1, atrPeriod: 14, fillPct: 100, maxZones: 20 },
    params: [
      {
        key: 'minGapMode', label: 'Measure min gap as', type: 'select', default: 'atr',
        options: [{ value: 'atr', label: 'ATR multiple' }, { value: 'percent', label: '% of price' }],
      },
      numParam('minGap', 'Min gap size', { default: 0.1, min: 0, max: 50, step: 0.05, help: 'Gaps smaller than this are ignored. Uses the setting above: ATR multiple, or % of the detection candle close. 0 = keep every gap.' }),
      numParam('atrPeriod', 'ATR Period', { default: 14, min: 2, max: 100, int: true }),
      numParam('fillPct', 'Fill threshold %', { default: 100, min: 1, max: 100, step: 5, help: 'How far price must retrace into the gap to count as mitigated. 100% = full fill (default); 50% = the common midpoint-fill interpretation.' }),
      numParam('maxZones', 'Max active zones', { default: 20, min: 1, max: 200, int: true, help: 'The oldest active zone expires when this cap is reached, which bounds memory on long-running bots.' }),
    ],
    summary: (p) => `FVG(${p?.minGapMode === 'percent' ? `${p?.minGap ?? 0.1}% of price` : `${p?.minGap ?? 0.1}× ATR`}, fill ${p?.fillPct ?? 100}%)`,
  },
  SMC_OB: {
    label: 'Order Block (OB)', icon: 'fa-solid fa-cubes-stacked', category: 'SMC',
    inputs: [], produces: 'zone', zoneKind: 'ob',
    defaults: { impulseMult: 1.5, lookaheadBars: 2, atrPeriod: 14, mitigationMode: 'wick', maxZones: 20 },
    params: [
      numParam('impulseMult', 'Impulse multiplier (ATR ×)', { default: 1.5, min: 0.1, max: 20, step: 0.1, help: 'A candle becomes an order block only if the move over the confirmation window is at least ATR × this multiplier.' }),
      numParam('lookaheadBars', 'Confirmation bars', { default: 2, min: 1, max: 10, int: true, help: 'The candle is validated this many closed bars later, once the impulse is visible. The zone only becomes usable at that confirmation bar — never earlier (no look-ahead).' }),
      numParam('atrPeriod', 'ATR Period', { default: 14, min: 2, max: 100, int: true }),
      {
        key: 'mitigationMode', label: 'Mitigation mode', type: 'select', default: 'wick',
        options: [{ value: 'wick', label: 'Wick touch' }, { value: 'close', label: 'Close through zone' }],
        help: 'Wick touch: any wick entering the zone mitigates it. Close through zone: a candle must close past the far side of the zone.',
      },
      numParam('maxZones', 'Max active zones', { default: 20, min: 1, max: 200, int: true }),
    ],
    summary: (p) => `OB(${p?.impulseMult ?? 1.5}× ATR, confirm ${p?.lookaheadBars ?? 2} bars, ${p?.mitigationMode === 'close' ? 'close-through' : 'wick'})`,
  },
  SMC_SWING: {
    label: 'Swing Structure (BOS / CHoCH)', icon: 'fa-solid fa-mountain-sun', category: 'SMC',
    inputs: [], produces: 'structure',
    defaults: { strength: 2, structureLookback: 5 },
    params: [
      numParam('strength', 'Swing strength (bars each side)', { default: 2, min: 1, max: 10, int: true, help: 'A swing high/low needs this many higher-highs/lower-lows on each side and is confirmed that many bars later. Scanr interpretation: BOS = close breaks the last confirmed swing in the trend direction; CHoCH = close breaks it against the current bias and flips the bias.' }),
      numParam('structureLookback', 'Swing points to remember', { default: 5, min: 1, max: 50, int: true }),
    ],
    summary: (p) => `Swing structure(strength ${p?.strength ?? 2})`,
  },
  SMC_SWEEP: {
    label: 'Liquidity Sweep', icon: 'fa-solid fa-water', category: 'SMC',
    inputs: ['structure'], inputRoles: { structure: 'structure' }, outputKind: 'bool',
    defaults: { direction: 'both' },
    params: [{
      key: 'direction', label: 'Sweep direction', type: 'select', default: 'both',
      options: [{ value: 'both', label: 'Both directions' }, { value: 'bullish', label: 'Bullish sweep (below swing low)' }, { value: 'bearish', label: 'Bearish sweep (above swing high)' }],
    }],
    summary: (p) => `Liquidity sweep (${p?.direction ?? 'both'})`,
  },
  SMC_BOS: {
    label: 'BOS / CHoCH Event', icon: 'fa-solid fa-arrows-turn-to-dots', category: 'SMC',
    inputs: ['structure'], inputRoles: { structure: 'structure' }, outputKind: 'bool',
    defaults: { event: 'bos', direction: 'bullish' },
    params: [
      {
        key: 'event', label: 'Event', type: 'select', default: 'bos',
        options: [{ value: 'bos', label: 'BOS — break of structure' }, { value: 'choch', label: 'CHoCH — change of character' }, { value: 'any', label: 'BOS or CHoCH' }],
      },
      { key: 'direction', label: 'Direction', type: 'select', default: 'bullish', options: ['bullish', 'bearish'] },
    ],
    summary: (p) => `${(p?.event || 'bos').toUpperCase()} ${p?.direction || 'bullish'}`,
  },
  SMC_BIAS: {
    label: 'Structure Bias', icon: 'fa-solid fa-compass', category: 'SMC',
    inputs: ['structure'], inputRoles: { structure: 'structure' }, outputKind: 'bool',
    defaults: { bias: 'bullish' },
    params: [{ key: 'bias', label: 'Bias is', type: 'select', default: 'bullish', options: ['bullish', 'bearish', 'neutral'] }],
    summary: (p) => `Structure bias ${p?.bias || 'bullish'}`,
  },
  SMC_PREMIUM_DISCOUNT: {
    label: 'Premium / Discount Zone', icon: 'fa-solid fa-scale-balanced', category: 'SMC',
    inputs: ['structure'], inputRoles: { structure: 'structure' }, outputKind: 'bool',
    defaults: { zone: 'premium', equilibriumBand: 5 },
    params: [
      {
        key: 'zone', label: 'Price in zone', type: 'select', default: 'premium',
        options: [{ value: 'premium', label: 'Premium (upper half of range)' }, { value: 'discount', label: 'Discount (lower half of range)' }, { value: 'equilibrium', label: 'Equilibrium (midpoint band)' }],
      },
      numParam('equilibriumBand', 'Equilibrium band (% of range)', { default: 5, min: 0, max: 50, step: 0.5, help: 'For the Equilibrium choice: total width of the zone centred on the 50% midpoint, as % of the last swing range (5% = 47.5%–52.5%).' }),
    ],
    summary: (p) => `Price in ${p?.zone || 'premium'} zone`,
  },
  SMC_ZONE_ENTER: {
    label: 'Price in Active Zone', icon: 'fa-solid fa-crosshairs', category: 'SMC',
    inputs: ['zone'], inputRoles: { zone: 'zone' }, outputKind: 'bool',
    defaults: { direction: 'both' },
    params: [{
      key: 'direction', label: 'Zone direction', type: 'select', default: 'both',
      options: [{ value: 'both', label: 'Both' }, { value: 'bullish', label: 'Bullish zone only' }, { value: 'bearish', label: 'Bearish zone only' }],
    }],
    summary: (p) => `Price enters ${p?.direction === 'bullish' ? 'bullish' : p?.direction === 'bearish' ? 'bearish' : 'an'} active zone`,
  },
  SMC_ZONE_MITIGATED: {
    label: 'Zone Mitigated (event)', icon: 'fa-solid fa-flag-checkered', category: 'SMC',
    inputs: ['zone'], inputRoles: { zone: 'zone' }, outputKind: 'bool',
    defaults: { direction: 'both' },
    params: [{
      key: 'direction', label: 'Zone direction', type: 'select', default: 'both',
      options: [{ value: 'both', label: 'Both' }, { value: 'bullish', label: 'Bullish zone only' }, { value: 'bearish', label: 'Bearish zone only' }],
    }],
    summary: (p) => `Zone mitigated fires (${p?.direction || 'both'})`,
  },
  SMC_ZONE_COUNT: {
    label: 'Active Zone Count', icon: 'fa-solid fa-calculator', category: 'SMC',
    inputs: ['zone'], inputRoles: { zone: 'zone' }, outputKind: 'bool',
    defaults: { direction: 'both', condition: '>=', count: 1 },
    params: [
      {
        key: 'direction', label: 'Zone direction', type: 'select', default: 'both',
        options: [{ value: 'both', label: 'Both directions' }, { value: 'bullish', label: 'Bullish zones only' }, { value: 'bearish', label: 'Bearish zones only' }],
      },
      { key: 'condition', label: 'Condition', type: 'select', default: '>=', options: ['>=', '>', '<=', '<', '='] },
      numParam('count', 'Count', { default: 1, min: 0, max: 100, int: true }),
    ],
    summary: (p) => `Active zones (${p?.direction || 'both'}) ${p?.condition || '>='} ${p?.count ?? 1}`,
  },

  CROSS_ABOVE: {
    label: 'Crosses Above', icon: 'fa-solid fa-arrow-trend-up', category: 'LOGIC',
    inputs: ['a', 'b'], defaults: {}, outputKind: 'bool',
    params: [], summary: () => 'A crosses above B',
  },
  CROSS_BELOW: {
    label: 'Crosses Below', icon: 'fa-solid fa-arrow-trend-down', category: 'LOGIC',
    inputs: ['a', 'b'], defaults: {}, outputKind: 'bool',
    params: [], summary: () => 'A crosses below B',
  },
  GREATER_THAN: {
    label: 'Greater Than (A > B)', icon: 'fa-solid fa-greater-than', category: 'LOGIC',
    inputs: ['a', 'b'], defaults: {}, outputKind: 'bool',
    params: [], summary: () => 'A > B',
  },
  LESS_THAN: {
    label: 'Less Than (A < B)', icon: 'fa-solid fa-less-than', category: 'LOGIC',
    inputs: ['a', 'b'], defaults: {}, outputKind: 'bool',
    params: [], summary: () => 'A < B',
  },
  EQUALS: {
    label: 'Equals (within tolerance)', icon: 'fa-solid fa-equals', category: 'LOGIC',
    inputs: ['a', 'b'], defaults: { tolerance: 0.0001 }, outputKind: 'bool',
    params: [{ key: 'tolerance', label: 'Tolerance (fraction)', type: 'number', default: 0.0001, min: 0, max: 1, step: 0.0001, help: 'Example: 0.001 = within 0.1% of B.' }],
    summary: (p) => `A ≈ B (±${p?.tolerance ?? 0.0001})`,
  },
  AND: {
    label: 'AND (both true)', icon: 'fa-solid fa-square-check', category: 'LOGIC',
    inputs: ['a', 'b'], defaults: {}, outputKind: 'bool',
    params: [], summary: () => 'A AND B',
  },
  OR: {
    label: 'OR (either true)', icon: 'fa-solid fa-code-branch', category: 'LOGIC',
    inputs: ['a', 'b'], defaults: {}, outputKind: 'bool',
    params: [], summary: () => 'A OR B',
  },
  NOT: {
    label: 'NOT (invert)', icon: 'fa-solid fa-ban', category: 'LOGIC',
    inputs: ['input'], defaults: {}, outputKind: 'bool',
    params: [], summary: () => 'NOT A',
  },

  // ── I. Output ────────────────────────────────────────────────────────
  OUTPUT: {
    label: 'Output', icon: 'fa-solid fa-bullseye', category: 'OUTPUT',
    inputs: ['input'], specialInputs: true, outputKind: 'output',
    defaults: {
      style: 'line', label: '', color: '#8b7cff', thickness: 2,
      projection: 'none', bandRead: 'upper',
      lineStyle: 'solid', fillOpacity: 0.15, min: 0, max: 100,
    },
    params: [
      { key: 'label', label: 'Display name (legend)', type: 'text', default: '', placeholder: 'Shown on chart & Strategy Builder' },
      {
        key: 'style', label: 'Render as', type: 'select', default: 'line',
        options: [
          { value: 'line', label: 'Line — overlay on price chart' },
          { value: 'oscillator', label: 'Oscillator — separate pane (bounded)' },
          { value: 'histogram', label: 'Histogram — bar plot' },
          { value: 'band', label: 'Band / Channel — upper + lower' },
          { value: 'zone', label: 'Zone — FVG / Order Block rectangles (Smart Money Concepts)' },
        ],
      },
      { key: 'color', label: 'Color', type: 'color', default: '#8b7cff' },
      { key: 'thickness', label: 'Line thickness', type: 'int', default: 2, min: 1, max: 4, step: 1 },
      {
        key: 'lineStyle', label: 'Line style', type: 'select', default: 'solid',
        options: [
          { value: 'solid', label: 'Solid' },
          { value: 'dashed', label: 'Dashed' },
          { value: 'dotted', label: 'Dotted' },
        ],
      },
      { key: 'min', label: 'Oscillator min', type: 'number', default: 0, min: -1000000, max: 1000000, step: 'any' },
      { key: 'max', label: 'Oscillator max', type: 'number', default: 100, min: -1000000, max: 1000000, step: 'any' },
      {
        key: 'projection', label: 'Strategy projection (zone output)', type: 'select', default: 'none',
        options: [
          { value: 'none', label: 'None — chart only (cannot drive a strategy)' },
          { value: 'inZone', label: 'Price in active zone (1/0)' },
          { value: 'activeCount', label: 'Active zone count' },
        ],
        help: 'IND-13: a zone output has no scalar series; choose a projection so strategy conditions read a real value instead of silently never firing.',
      },
      {
        key: 'bandRead', label: 'Strategy reads (band output)', type: 'select', default: 'upper',
        options: [
          { value: 'upper', label: 'Upper edge' },
          { value: 'lower', label: 'Lower edge' },
          { value: 'midpoint', label: 'Midpoint' },
          { value: 'percentB', label: '%B position in band' },
        ],
        help: 'IND-14: which band value a strategy condition compares against.',
      },
      { key: 'fillOpacity', label: 'Band fill opacity', type: 'number', default: 0.15, min: 0, max: 1, step: 0.05, help: 'Used by Band and Zone outputs: how opaque the filled rectangle is.' },
    ],
    summary: (p) => `Output · ${p?.style || 'line'}${p?.label ? ` · ${p.label}` : ''}`,
  },
};

// ── Helpers ────────────────────────────────────────────────────────────

function blockDef(type) { return BLOCK_DEFS[type] || null; }
function defaultsFor(type) {
  const def = blockDef(type);
  if (!def) return {};
  return { ...(def.defaults || {}) };
}
function isCustomBlockType(type) {
  return typeof type === 'string' && type.startsWith('CUSTOM:');
}
function customIdFromBlock(block) {
  return isCustomBlockType(block?.type) ? block.type.slice(7) : null;
}

function activeParams(step) {
  return { ...defaultsFor(step?.type), ...(step?.params || {}) };
}

function stepLabel(index, step) {
  const def = blockDef(step?.type);
  return `Step ${index + 1}${def ? ` (${def.label})` : ''}`;
}

function requiredInputKeys(step) {
  const def = blockDef(step?.type);
  if (!def) return [];
  if (step.type === 'OUTPUT') {
    const style = step.params?.style || def.defaults.style;
    return style === 'band' ? ['upper', 'lower'] : ['input'];
  }
  return def.inputs || [];
}

// Steps that actually feed the OUTPUT (ancestors). Dead steps must not break
// live compute/export (IND-16); they are pruned at compute time.
function reachableStepIds(steps) {
  const list = Array.isArray(steps) ? steps : [];
  const byId = new Map(list.map((st) => [st?.id, st]));
  const out = [...list].reverse().find((st) => st?.type === 'OUTPUT');
  const seen = new Set();
  const visit = (step) => {
    if (!step || seen.has(step.id)) return;
    seen.add(step.id);
    for (const ref of Object.values(step.inputs || {})) visit(byId.get(ref));
  };
  visit(out);
  return seen;
}
function hasReachableLookAhead(steps) {
  const reach = reachableStepIds(steps);
  return (steps || []).some((st) => st?.type === 'SHIFT_AHEAD' && reach.has(st.id));
}

function validateSteps(steps) {
  const errors = [];
  const issues = [];
  const warnings = [];
  const list = Array.isArray(steps) ? steps : [];
  const addIssue = (stepId, field, message) => {
    issues.push({ stepId, field, message });
    errors.push(message);
  };

  if (!list.length) {
    addIssue(null, null, 'Add at least one step and an Output block.');
    return { ok: false, errors, issues, warnings };
  }
  if (list.length > LIMITS.MAX_STEPS) {
    addIssue(null, null, `Maximum chain depth is ${LIMITS.MAX_STEPS} steps (currently ${list.length}).`);
  } else if (list.length > LIMITS.WARN_STEPS) {
    warnings.push(`Complex indicators may slow down scans across multiple coins (${list.length} steps).`);
  }

  const ids = new Map();
  list.forEach((step, index) => {
    if (!step || typeof step !== 'object') {
      addIssue(null, null, `Step ${index + 1} is malformed.`);
      return;
    }
    if (!step.id) addIssue(null, null, `Step ${index + 1} is missing an id.`);
    if (ids.has(step.id)) addIssue(step.id, null, `Duplicate step id in Step ${index + 1}.`);
    ids.set(step.id, index);
    if (!blockDef(step.type)) addIssue(step.id, 'type', `Step ${index + 1}: unknown block type "${step.type}".`);
  });

  let outputCount = 0;
  let outputIndex = -1;
  list.forEach((step, index) => {
    if (step?.type === 'OUTPUT') { outputCount += 1; outputIndex = index; }
  });
  if (outputCount === 0) addIssue(null, null, 'Every indicator must end with exactly one Output block.');
  if (outputCount > 1) addIssue(null, null, `Exactly one Output block is allowed (found ${outputCount}).`);
  const last = list[list.length - 1];
  if (last && last.type !== 'OUTPUT') {
    addIssue(last.id || null, null, 'The Output block must be the final step.');
  }

  list.forEach((step, index) => {
    if (!step || typeof step !== 'object') return;
    const def = blockDef(step.type);
    if (!def) return;
    const params = activeParams(step);
    // Parameters
    for (const p of def.params || []) {
      // IND-11: validate every param, shown or not — a hidden-but-effective
      // value set via API must not bypass range checks.
      const v = params[p.key];
      if (p.type === 'int' || p.type === 'number') {
        const okNum = Number.isFinite(Number(v));
        if (!okNum) {
          addIssue(step.id, p.key, `${stepLabel(index, step)}: "${p.label}" must be a number.`);
          continue;
        }
        const n = Number(v);
        if (p.type === 'int' && !Number.isInteger(n)) {
          addIssue(step.id, p.key, `${stepLabel(index, step)}: "${p.label}" must be a whole number.`);
        } else if (p.min != null && n < p.min) {
          addIssue(step.id, p.key, `${stepLabel(index, step)}: "${p.label}" must be ≥ ${p.min}.`);
        } else if (p.max != null && n > p.max) {
          addIssue(step.id, p.key, `${stepLabel(index, step)}: "${p.label}" must be ≤ ${p.max}.`);
        }
      } else if (p.type === 'select') {
        const allowed = (p.options || []).map((o) => (typeof o === 'object' ? o.value : o));
        if (!allowed.includes(v)) addIssue(step.id, p.key, `${stepLabel(index, step)}: invalid choice for "${p.label}".`);
      }
    }
    // IND-31 cross-parameter rules (JS previously clamped silently, Pine did not).
    if (step.type === 'BUILTIN' && params.indicator === 'MACD' && Number(params.fast) >= Number(params.slow)) {
      addIssue(step.id, 'fast', `${stepLabel(index, step)}: MACD "Fast Period" must be less than "Slow Period".`);
    }
    if (step.type === 'BUILTIN' && params.indicator === 'Ichimoku'
      && !(Number(params.tenkan) < Number(params.kijun) && Number(params.kijun) < Number(params.senkouB))) {
      addIssue(step.id, 'tenkan', `${stepLabel(index, step)}: Ichimoku periods must satisfy Tenkan < Kijun < Senkou B.`);
    }
    if (step.type === 'BUILTIN' && params.indicator === 'PSAR' && Number(params.step) > Number(params.max)) {
      addIssue(step.id, 'step', `${stepLabel(index, step)}: PSAR "Step" must be ≤ "Max".`);
    }
    if (step.type === 'OUTPUT' && Number(params.min) >= Number(params.max)) {
      addIssue(step.id, 'min', `${stepLabel(index, step)}: oscillator "Min" must be less than "Max".`);
    }
    if (step.type === 'OUTPUT' && params.style === 'zone' && (params.projection || 'none') === 'none') {
      warnings.push('Zone output has no strategy projection: it will draw on charts but cannot drive a strategy condition. Choose a projection in the Output block to use it in strategies.');
    }
    if (step.type === 'CLAMP') {
      const lo = Number(params.min);
      const hi = Number(params.max);
      if (Number.isFinite(lo) && Number.isFinite(hi) && lo > hi) {
        addIssue(step.id, 'min', `${stepLabel(index, step)}: "Min" must be ≤ "Max".`);
      }
    }
    // References
    const inputs = step.inputs || {};
    const req = requiredInputKeys(step);
    for (const key of req) {
      const ref = inputs[key];
      if (!ref) {
        addIssue(step.id, key, `${stepLabel(index, step)}: choose an input reference${req.length > 1 ? ` for "${key}"` : ''}.`);
        continue;
      }
      if (ref === step.id) {
        addIssue(step.id, key, `${stepLabel(index, step)} cannot reference itself (circular reference).`);
        continue;
      }
      if (!ids.has(ref)) {
        addIssue(step.id, key, `${stepLabel(index, step)}: referenced step does not exist.`);
        continue;
      }
      const refIndex = ids.get(ref);
      if (refIndex >= index) {
        addIssue(step.id, key, `${stepLabel(index, step)} cannot reference a later step (circular reference).`);
      } else if (list[refIndex]?.type === 'OUTPUT') {
        addIssue(step.id, key, `${stepLabel(index, step)} cannot reference the Output block.`);
      } else {
        // Role check: zone producers feed zone-aware steps / Zone output only;
        // structure steps feed SMC structure blocks (and the bias line can be Output).
        const wantRole = step.type === 'OUTPUT'
          ? ((params.style || 'line') === 'zone' ? 'zone' : 'series')
          : (def.inputRoles?.[key] || 'series');
        const refRole = blockDef(list[refIndex]?.type)?.produces || 'series';
        if (wantRole === 'zone' && refRole !== 'zone') {
          addIssue(step.id, key, `${stepLabel(index, step)}: "${key}" needs a zone-producing step (Fair Value Gap or Order Block).`);
        } else if (wantRole === 'structure' && refRole !== 'structure') {
          addIssue(step.id, key, `${stepLabel(index, step)}: "${key}" needs a Swing Structure step first.`);
        } else if (wantRole === 'series' && (refRole === 'zone' || (refRole === 'structure' && step.type !== 'OUTPUT'))) {
          addIssue(step.id, key, `${stepLabel(index, step)}: "${key}" needs a numeric step — zone and structure steps feed their matching SMC blocks or the Output.`);
        }
      }
    }
    if (step.type === 'OUTPUT' && params.style !== 'band') {
      if (inputs.upper || inputs.lower) {
        // harmless leftovers; ignore
      }
    }
    if (step.type === 'OUTPUT' && params.style === 'band' && req.every((k) => inputs[k])) {
      if (inputs.upper === inputs.lower) {
        warnings.push('Band upper and lower reference the same step — the channel will have zero width.');
      }
    }
    if (def.researchOnly && reachableStepIds(list).has(step.id)) {
      warnings.push(`${stepLabel(index, step)} uses look-ahead; it cannot be saved for live use (preview/research only).`);
    }
  });

  // output must not be referenced by later steps (already caught refIndex >= index)
  return { ok: errors.length === 0, errors, issues, warnings };
}

// ── Math helpers (all return number|null arrays aligned to input length) ──

function toNum(v) { return Number.isFinite(v) ? v : null; }
// IND-18/24 convention: "unknown" (warmup, flat-market undefined, non-finite
// input) is null everywhere — never a sentinel (50/100/0) and never NaN.
// Flat-market table: RSI/Stochastic/Williams/CCI/MFI/StochRSI/NORMALIZE/
// ZSCORE/CORRELATION are null when their denominator is zero.
const isVal = (v) => v != null && Number.isFinite(v);
function mapUnary(a, fn) {
  const out = new Array(a.length);
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    out[i] = isVal(x) ? toNum(fn(x, i)) : null;
  }
  return out;
}
function mapBinary(a, b, fn) {
  const n = Math.max(a.length, b.length);
  const out = new Array(n);
  for (let i = 0; i < n; i += 1) {
    const x = a[i];
    const y = b[i];
    out[i] = isVal(x) && isVal(y) ? toNum(fn(x, y, i)) : null;
  }
  return out;
}

function smaSeries(values, period) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  let count = 0;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (isVal(v)) { sum += v; count += 1; }
    if (i >= period) {
      const old = values[i - period];
      if (isVal(old)) { sum -= old; count -= 1; }
    }
    if (i >= period - 1 && count === period) out[i] = sum / period;
  }
  return out;
}

// EMA recursion seeded from the first valid value (alpha = 2/(length+1)),
// matching chart/backend EMA values — but VERIFY (indicator C7): output is
// masked null until `period` valid inputs have been seen, exactly like the
// chart EMA warmup, so a custom EMA cannot signal on seed artefacts the
// chart does not show. na inputs are skipped (average carries across them,
// the na bar itself stays null).
function emaSeries(values, period) {
  const out = new Array(values.length).fill(null);
  const p = Math.max(1, Math.round(Number(period) || 14));
  if (p === 1) {
    for (let i = 0; i < values.length; i += 1) out[i] = isVal(values[i]) ? values[i] : null;
    return out;
  }
  const k = 2 / (p + 1);
  let prev = null;
  let seen = 0;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (!isVal(v)) { out[i] = null; continue; }
    seen += 1;
    prev = prev == null ? v : v * k + prev * (1 - k);
    out[i] = seen >= p ? prev : null;
  }
  return out;
}

// SMA-seeded EMA, identical to backend calcEMASeededSeries / chart MACD:
// seed = SMA of the first `period` valid values, null until the seed
// completes; na inputs after seeding stay null and carry the average.
function emaSeededSeries(values, period) {
  const out = new Array(values.length).fill(null);
  const p = Math.max(1, Math.round(Number(period) || 14));
  const k = 2 / (p + 1);
  let ema = null;
  let seedSum = 0;
  let seedCount = 0;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (!isVal(v)) { out[i] = null; continue; }
    if (ema == null) {
      seedSum += v;
      seedCount += 1;
      if (seedCount === p) {
        ema = seedSum / p;
        out[i] = ema;
      }
    } else {
      ema = v * k + ema * (1 - k);
      out[i] = ema;
    }
  }
  return out;
}

// Pine Script ta.rma semantics (Wilder's smoothing, alpha = 1 / length):
// the average is seeded with the SMA of the first `length` non-na values and
// na values are ignored (the previous average carries on, na bars stay null).
function rmaSeries(values, period) {
  const out = new Array(values.length).fill(null);
  const p = Math.max(1, Math.round(Number(period) || 14));
  const alpha = 1 / p;
  let prev = null;
  let count = 0;
  let seedSum = 0;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (!isVal(v)) { out[i] = null; continue; }
    if (prev == null) {
      seedSum += v;
      count += 1;
      if (count === p) {
        prev = seedSum / p;
        out[i] = prev;
      }
    } else {
      prev = alpha * v + (1 - alpha) * prev;
      out[i] = prev;
    }
  }
  return out;
}

function wmaSeries(values, period) {
  const out = new Array(values.length).fill(null);
  const denom = (period * (period + 1)) / 2;
  for (let i = period - 1; i < values.length; i += 1) {
    let sum = 0;
    let ok = true;
    let weight = 1;
    for (let j = i - period + 1; j <= i; j += 1) {
      const v = values[j];
      if (!isVal(v)) { ok = false; break; }
      sum += v * weight;
      weight += 1;
    }
    if (ok) out[i] = sum / denom;
  }
  return out;
}

function hmaSeries(values, period) {
  // Pine's ta.hma uses integer division for the half length (9 -> 4) and
  // math.round for the square-root length.
  const p = Math.max(2, Math.round(Number(period) || 9));
  const half = Math.max(1, Math.floor(p / 2));
  const sqrtP = Math.max(1, Math.round(Math.sqrt(p)));
  const wmaHalf = wmaSeries(values, half);
  const wmaFull = wmaSeries(values, p);
  const raw = new Array(values.length).fill(null);
  for (let i = 0; i < values.length; i += 1) {
    if (wmaHalf[i] != null && wmaFull[i] != null) raw[i] = 2 * wmaHalf[i] - wmaFull[i];
  }
  return wmaSeries(raw, sqrtP);
}

function rollingWindow(values, period, reducer) {
  const out = new Array(values.length).fill(null);
  for (let i = period - 1; i < values.length; i += 1) {
    let ok = true;
    const slice = [];
    for (let j = i - period + 1; j <= i; j += 1) {
      if (!isVal(values[j])) { ok = false; break; }
      slice.push(values[j]);
    }
    if (ok) out[i] = toNum(reducer(slice));
  }
  return out;
}

// Wilder's RSI exactly as Pine's ta.rsi: rma(gain) / rma(loss) where the
// changes are measured against the previous valid value.
function rsiSeries(values, period) {
  const out = new Array(values.length).fill(null);
  const p = Math.max(1, Math.round(Number(period) || 14));
  const gains = new Array(values.length).fill(null);
  const losses = new Array(values.length).fill(null);
  for (let i = 1; i < values.length; i += 1) {
    if (!isVal(values[i]) || !isVal(values[i - 1])) continue;
    const diff = values[i] - values[i - 1];
    gains[i] = diff > 0 ? diff : 0;
    losses[i] = diff < 0 ? -diff : 0;
  }
  const avgGain = rmaSeries(gains, p);
  const avgLoss = rmaSeries(losses, p);
  for (let i = 0; i < values.length; i += 1) {
    const g = avgGain[i];
    const l = avgLoss[i];
    if (g == null || l == null) continue;
    if (l < 1e-12) out[i] = g < 1e-12 ? null : 100;
    else out[i] = 100 - 100 / (1 + g / l);
  }
  return out;
}

function trueRangeSeries(candles) {
  const out = new Array(candles.length).fill(null);
  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    if (!c) continue;
    if (i === 0) { out[i] = null; continue; } // IND-17: TR needs a previous close
    const p = candles[i - 1];
    out[i] = Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
  }
  return out;
}

function psarSeries(candles, step = 0.02, max = 0.2) {
  const n = candles.length;
  const out = new Array(n).fill(null);
  if (n < 2) return out;
  const stepV = Math.max(0.001, Number(step) || 0.02);
  const maxV = Math.max(stepV, Number(max) || 0.2);
  let trendUp = true;
  let accel = stepV;
  let extreme = candles[0].high;
  let sar = candles[0].low;
  out[0] = sar;
  for (let i = 1; i < n; i += 1) {
    const curr = candles[i];
    const prev = candles[i - 1];
    const furthest = i >= 2 ? candles[i - 2] : prev;
    sar = sar + accel * (extreme - sar);
    if (trendUp) sar = Math.min(sar, furthest.low, prev.low);
    else sar = Math.max(sar, furthest.high, prev.high);
    // IND-34: reversal is judged against the prior extreme point; updating
    // EP/AF with the current bar first would move the reversal SAR.
    if ((trendUp && curr.low < sar) || (!trendUp && curr.high > sar)) {
      sar = extreme;
      accel = stepV;
      trendUp = !trendUp;
      extreme = trendUp ? curr.high : curr.low;
    } else if (trendUp) {
      if (curr.high > extreme) { extreme = curr.high; accel = Math.min(accel + stepV, maxV); }
    } else if (curr.low < extreme) { extreme = curr.low; accel = Math.min(accel + stepV, maxV); }
    out[i] = sar;
  }
  return out;
}

function williamsRSeries(candles, period = 14) {
  const n = candles.length;
  const out = new Array(n).fill(null);
  const p = Math.max(1, Math.round(Number(period) || 14));
  for (let i = p - 1; i < n; i += 1) {
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = i - p + 1; j <= i; j += 1) { hi = Math.max(hi, candles[j].high); lo = Math.min(lo, candles[j].low); }
    out[i] = hi === lo ? null : ((hi - candles[i].close) / (hi - lo)) * -100;
  }
  return out;
}

function stochRsiSeries(closes, rsiP = 14, stochP = 14, kP = 14, dP = 3, output = 'd') {
  const n = closes.length;
  const rsi = rsiSeries(closes, rsiP);
  const raw = new Array(n).fill(null);
  for (let i = 0; i < n; i += 1) {
    if (rsi[i] == null) continue;
    let lo = Infinity;
    let hi = -Infinity;
    let ok = true;
    for (let j = i - stochP + 1; j <= i; j += 1) {
      if (j < 0 || rsi[j] == null) { ok = false; break; }
      lo = Math.min(lo, rsi[j]);
      hi = Math.max(hi, rsi[j]);
    }
    if (!ok) continue;
    raw[i] = hi === lo ? null : ((rsi[i] - lo) / (hi - lo)) * 100;
  }
  const kSeries = smaSeries(raw, kP);
  return output === 'k' ? kSeries : smaSeries(kSeries, dP);
}

function sessionVwapSeries(candles) {
  const out = new Array(candles.length).fill(null);
  let dayKey = '';
  let pv = 0;
  let vol = 0;
  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    const ms = Number(c.time);
    const dt = Number.isFinite(ms) ? new Date(ms) : null;
    const key = dt && !Number.isNaN(dt.getTime())
      ? `${dt.getUTCFullYear()}-${dt.getUTCMonth()}-${dt.getUTCDate()}`
      : dayKey;
    if (key !== dayKey) { dayKey = key; pv = 0; vol = 0; }
    const tp = (Number(c.high) + Number(c.low) + Number(c.close)) / 3;
    const v = Number(c.volume) || 0;
    pv += tp * v;
    vol += v;
    out[i] = vol > 0 ? pv / vol : null;
  }
  return out;
}

function dmiSeries(candles, period = 14, line = 'plus') {
  const n = candles.length;
  const highs = candles.map((c) => c.high);
  const lows = candles.map((c) => c.low);
  const atr = rmaSeries(trueRangeSeries(candles), period);
  const plusDM = new Array(n).fill(null);
  const minusDM = new Array(n).fill(null);
  for (let i = 1; i < n; i += 1) {
    const up = highs[i] - highs[i - 1];
    const down = lows[i - 1] - lows[i];
    plusDM[i] = up > down && up > 0 ? up : 0;
    minusDM[i] = down > up && down > 0 ? down : 0;
  }
  const sp = rmaSeries(plusDM, period);
  const sm = rmaSeries(minusDM, period);
  return atr.map((a, i) => {
    if (a == null || !(a > 0) || sp[i] == null || sm[i] == null) return null;
    return line === 'minus' ? (sm[i] / a) * 100 : (sp[i] / a) * 100;
  });
}

function linregSeries(values, period) {
  const n = values.length;
  const out = new Array(n).fill(null);
  const p = Math.max(2, Math.round(Number(period) || 14));
  const xbar = (p - 1) / 2;
  let denom = 0;
  for (let k = 0; k < p; k += 1) denom += (k - xbar) ** 2;
  for (let i = p - 1; i < n; i += 1) {
    let ok = true;
    let ybar = 0;
    for (let j = i - p + 1; j <= i; j += 1) {
      if (!isVal(values[j])) { ok = false; break; }
      ybar += values[j];
    }
    if (!ok) continue;
    ybar /= p;
    let num = 0;
    for (let k = 0; k < p; k += 1) num += (k - xbar) * (values[i - p + 1 + k] - ybar);
    const slope = denom ? num / denom : 0;
    out[i] = ybar + slope * xbar;
  }
  return out;
}

function correlationSeries(A, B, period) {
  const n = Math.max(A.length, B.length);
  const out = new Array(n).fill(null);
  const p = Math.max(2, Math.round(Number(period) || 20));
  for (let i = p - 1; i < n; i += 1) {
    let sa = 0; let sb = 0; let ok = true;
    for (let j = i - p + 1; j <= i; j += 1) {
      if (A[j] == null || B[j] == null) { ok = false; break; }
      sa += A[j]; sb += B[j];
    }
    if (!ok) continue;
    const ma = sa / p; const mb = sb / p;
    let cov = 0; let va = 0; let vb = 0;
    for (let j = i - p + 1; j <= i; j += 1) {
      const da = A[j] - ma; const db = B[j] - mb;
      cov += da * db; va += da * da; vb += db * db;
    }
    const den = Math.sqrt(va * vb);
    out[i] = den < 1e-12 ? null : Math.max(-1, Math.min(1, cov / den));
  }
  return out;
}

function builtInSeries(indicator, candles, params) {
  const n = candles.length;
  const closes = candles.map((c) => c.close);
  const highs = candles.map((c) => c.high);
  const lows = candles.map((c) => c.low);
  const volumes = candles.map((c) => c.volume || 0);
  const period = Math.max(1, Math.round(Number(params.period) || 14));
  switch (indicator) {
    case 'RSI': return rsiSeries(closes, period);
    case 'SMA': return smaSeries(closes, period);
    case 'EMA': return emaSeries(closes, period);
    case 'ATR': {
      // ta.atr = RMA (Wilder, alpha 1/length, SMA-seeded) of true range.
      return rmaSeries(trueRangeSeries(candles), period);
    }
    case 'MACD': {
      const fast = Math.max(1, Math.round(Number(params.fast) || 12));
      const slow = Math.max(2, Math.round(Number(params.slow) || 26));
      const signalP = Math.max(1, Math.round(Number(params.signal) || 9));
      // VERIFY (indicator C7): SMA-seeded EMAs exactly like backend
      // calcMACD / chart MACD — null until slow+signal seeds complete
      // (bar slow+signal-2), no bar-0 histogram artefacts.
      const ef = emaSeededSeries(closes, fast);
      const es = emaSeededSeries(closes, slow);
      const macd = closes.map((_, i) => (ef[i] != null && es[i] != null ? ef[i] - es[i] : null));
      // histogram = macd - signal (most useful as a single input series)
      const sig = emaSeededSeries(macd, signalP);
      if (params.macdOutput === 'line') return macd;
      if (params.macdOutput === 'signal') return sig;
      return macd.map((v, i) => (v != null && sig[i] != null ? v - sig[i] : null));
    }
    case 'BB': {
      const mult = Number(params.mult) || 2;
      const mid = smaSeries(closes, period);
      const sd = rollingWindow(closes, period, (w) => {
        const m = w.reduce((s, x) => s + x, 0) / w.length;
        return Math.sqrt(w.reduce((s, x) => s + (x - m) ** 2, 0) / w.length);
      });
      const out = params.bbOutput || 'upper';
      return mid.map((m, i) => {
        if (m == null || sd[i] == null) return null;
        const upper = m + mult * sd[i];
        const lower = m - mult * sd[i];
        if (out === 'lower') return lower;
        if (out === 'middle') return m;
        if (out === 'percentB') return upper === lower ? null : ((closes[i] - lower) / (upper - lower)) * 100;
        if (out === 'bandwidth') return m === 0 ? null : ((upper - lower) / Math.abs(m)) * 100;
        return upper;
      });
    }
    case 'Stochastic': {
      const kP = Math.max(1, Math.round(Number(params.k) || 14));
      const dP = Math.max(1, Math.round(Number(params.d) || 3));
      const raw = new Array(n).fill(null);
      for (let i = kP - 1; i < n; i += 1) {
        let hi = -Infinity;
        let lo = Infinity;
        for (let j = i - kP + 1; j <= i; j += 1) { hi = Math.max(hi, highs[j]); lo = Math.min(lo, lows[j]); }
        // STRAT-01: flat window is null (no signal), matching calcStochastic;
        // a neutral 50 sentinel could satisfy real conditions.
        raw[i] = hi === lo ? null : ((closes[i] - lo) / (hi - lo)) * 100;
      }
      const kSeries = smaSeries(raw, Math.max(1, Math.round(Number(params.kSmooth) || 1)));
      return params.stochOutput === 'k' ? kSeries : smaSeries(kSeries, dP);
    }
    case 'ADX': {
      // Same algorithm as Pine's ta.dmi(period, period).get(2) (ADX output):
      // RMA-smoothed +DM / -DM divided by RMA-smoothed true range gives DI+/DI-,
      // then DX is RMA-smoothed for the ADX line.
      const atr = rmaSeries(trueRangeSeries(candles), period);
      const plusDM = new Array(n).fill(null);
      const minusDM = new Array(n).fill(null);
      for (let i = 1; i < n; i += 1) {
        const up = highs[i] - highs[i - 1];
        const down = lows[i - 1] - lows[i];
        plusDM[i] = up > down && up > 0 ? up : 0;
        minusDM[i] = down > up && down > 0 ? down : 0;
      }
      const smoothPlus = rmaSeries(plusDM, period);
      const smoothMinus = rmaSeries(minusDM, period);
      const dx = new Array(n).fill(null);
      for (let i = 0; i < n; i += 1) {
        if (atr[i] == null || !(atr[i] > 0) || smoothPlus[i] == null || smoothMinus[i] == null) continue;
        const pdi = (smoothPlus[i] / atr[i]) * 100;
        const mdi = (smoothMinus[i] / atr[i]) * 100;
        const sum = pdi + mdi;
        dx[i] = sum === 0 ? 0 : (Math.abs(pdi - mdi) / sum) * 100;
      }
      return rmaSeries(dx, period);
    }
    case 'Supertrend': {
      // Shared TradingView-exact implementation (utils/indicators.js →
      // calcSupertrendSeries): RMA ATR, ratcheting bands, trend flips on the
      // opposite band. The strategy SUPERTREND block reads the same series.
      const mult = Number(params.mult) || 3;
      return calcSupertrendSeries(candles, period, mult).values;
    }
    case 'Ichimoku': {
      const tenkan = Math.max(1, Math.round(Number(params.tenkan) || 9));
      const kijunP = Math.max(1, Math.round(Number(params.kijun) || 26));
      const senkouBP = Math.max(1, Math.round(Number(params.senkouB) || 52));
      const midRange = (p) => rollingWindow(closes.map((_, i) => i), p, (w) => {
        let hi = -Infinity; let lo = Infinity;
        for (const idx of w) { hi = Math.max(hi, highs[idx]); lo = Math.min(lo, lows[idx]); }
        return (hi + lo) / 2;
      });
      const tLine = midRange(tenkan);
      const kLine = midRange(kijunP);
      const line = params.ichimokuLine || 'tenkan';
      if (line === 'kijun') return kLine;
      // IND-08: senkou spans are displaced kijun bars ahead — the value at
      // bar i is the raw span computed at i-kijun (null before that).
      const displaced = (raw) => raw.map((_, i) => (i - kijunP >= 0 ? raw[i - kijunP] : null));
      if (line === 'senkouA') return displaced(tLine.map((v, i) => (v != null && kLine[i] != null ? (v + kLine[i]) / 2 : null)));
      if (line === 'senkouB') return displaced(midRange(senkouBP));
      return tLine;
    }
    case 'VWAP': {
      // Rolling VWAP over the last `period` bars (0 until a full window exists).
      const p = Math.max(1, Math.round(Number(params.period) || 20));
      const out = new Array(n).fill(null);
      let pv = 0; let vol = 0;
      for (let i = 0; i < n; i += 1) {
        const tp = (highs[i] + lows[i] + closes[i]) / 3;
        pv += tp * volumes[i];
        vol += volumes[i];
        if (i >= p) { const j = i - p; const tpJ = (highs[j] + lows[j] + closes[j]) / 3; pv -= tpJ * volumes[j]; vol -= volumes[j]; }
        if (i >= p - 1 && vol > 0) out[i] = pv / vol;
      }
      return out;
    }
    case 'CCI': {
      const tp = candles.map((c) => (c.high + c.low + c.close) / 3);
      const ma = smaSeries(tp, period);
      return tp.map((v, i) => {
        if (ma[i] == null) return null;
        let dev = 0;
        for (let j = i - period + 1; j <= i; j += 1) dev += Math.abs(tp[j] - ma[i]);
        const meanDev = dev / period;
        return meanDev === 0 ? null : (v - ma[i]) / (0.015 * meanDev);
      });
    }
    case 'MFI': {
      const tp = candles.map((c) => (c.high + c.low + c.close) / 3);
      const out = new Array(n).fill(null);
      for (let i = period; i < n; i += 1) {
        let pos = 0; let neg = 0;
        for (let j = i - period + 1; j <= i; j += 1) {
          const flow = tp[j] * volumes[j];
          // Matches ta.mfi: unchanged typical price counts toward neither side.
          if (tp[j] > tp[j - 1]) pos += flow; else if (tp[j] < tp[j - 1]) neg += flow;
        }
        // STRAT-01: flat market (no flow either way) is null, matching calcMFI.
        if (neg === 0) out[i] = pos === 0 ? null : 100;
        else out[i] = 100 - 100 / (1 + pos / neg);
      }
      return out;
    }
    case 'OBV': {
      // IND-26: a feed with no volume (forex Yahoo) must not emit a flat fake series.
      if (!volumes.some((v) => v > 0)) return new Array(n).fill(null);
      const out = new Array(n).fill(null);
      let acc = 0;
      for (let i = 0; i < n; i += 1) {
        if (i > 0) acc += closes[i] > closes[i - 1] ? volumes[i] : closes[i] < closes[i - 1] ? -volumes[i] : 0;
        out[i] = acc;
      }
      return out;
    }
    case 'PSAR': return psarSeries(candles, params.step ?? 0.02, params.max ?? 0.2);
    case 'Williams %R': return williamsRSeries(candles, period);
    case 'Stoch RSI': {
      const rsiP = Math.max(2, Math.round(Number(params.rsiPeriod) || 14));
      const stochP = Math.max(2, Math.round(Number(params.stochPeriod) || 14));
      const kP = Math.max(1, Math.round(Number(params.k) || 14));
      const dP = Math.max(1, Math.round(Number(params.d) || 3));
      return stochRsiSeries(closes, rsiP, stochP, kP, dP, params.stochRsiOutput === 'k' ? 'k' : 'd');
    }
    case 'Session VWAP': return sessionVwapSeries(candles);
    case 'DMI': return dmiSeries(candles, period, params.dmiLine === 'minus' ? 'minus' : 'plus');
    default:
      return new Array(n).fill(null);
  }
}

// ── Engine ─────────────────────────────────────────────────────────────

function sourceSeries(candles, source) {
  const out = new Array(candles.length);
  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    switch (source) {
      case 'open': out[i] = Number(c.open); break;
      case 'high': out[i] = Number(c.high); break;
      case 'low': out[i] = Number(c.low); break;
      case 'volume': out[i] = Number(c.volume) || 0; break;
      case 'hl2': out[i] = (Number(c.high) + Number(c.low)) / 2; break;
      case 'hlc3': out[i] = (Number(c.high) + Number(c.low) + Number(c.close)) / 3; break;
      case 'ohlc4': out[i] = (Number(c.open) + Number(c.high) + Number(c.low) + Number(c.close)) / 4; break;
      case 'close':
      default: out[i] = Number(c.close); break;
    }
  }
  return out;
}

// Built-in indicators whose values live on the candle price scale. Everything
// else (RSI 0–100, MACD, ATR, OBV, ADX, Stochastic, DMI…) belongs in its own
// pane, no matter what the instrument's price level happens to be.
const PRICE_SCALE_BUILTINS = new Set(['SMA', 'EMA', 'BB', 'VWAP', 'Supertrend', 'PSAR', 'Ichimoku', 'Session VWAP']);

// True when a step's output is known to be non-price (oscillator / momentum /
// normalized / derived from a non-price source). Used by the preview + chart
// pane routing so an RSI stays in its own pane even when the instrument trades
// inside the 0–100 range. Pure price-scale lines (SMA, EMA, bands, VWAP…) stay false.
function isNonPriceBlock(step, params, results) {
  const refNonPrice = (key) => Boolean(results.get(step?.inputs?.[key])?.nonPrice);
  switch (step?.type) {
    case 'INPUT':
    case 'CONSTANT':
      return false;
    case 'BUILTIN':
      return !PRICE_SCALE_BUILTINS.has(params?.indicator);
    case 'SMA': case 'AVG': case 'EMA': case 'WMA': case 'HMA': case 'SMOOTH':
    case 'HIGHEST': case 'LOWEST': case 'ABS': case 'CLAMP': case 'SHIFT':
    case 'SHIFT_AHEAD': case 'LINREG':
      return refNonPrice('input');
    case 'ADD': case 'SUBTRACT': case 'MULTIPLY': case 'DIVIDE': case 'MIN': case 'MAX':
      return refNonPrice('a') || refNonPrice('b');
    case 'SUM': case 'STDDEV': case 'VARIANCE': case 'NORMALIZE': case 'ZSCORE':
    case 'ROC': case 'PCT_CHANGE': case 'MOMENTUM': case 'SLOPE': case 'CORRELATION':
      return true;
    case 'OUTPUT':
      if (params?.style === 'zone') return false;
      return params?.style === 'band'
        ? (refNonPrice('upper') || refNonPrice('lower'))
        : refNonPrice('input');
    case 'SMC_FVG':
    case 'SMC_OB':
      return false; // zone producers (rendered on the price pane)
    case 'SMC_SWING':
    case 'SMC_SWEEP':
    case 'SMC_BOS':
    case 'SMC_BIAS':
    case 'SMC_PREMIUM_DISCOUNT':
    case 'SMC_ZONE_ENTER':
    case 'SMC_ZONE_MITIGATED':
    case 'SMC_ZONE_COUNT':
      return true;
    default:
      return false;
  }
}

// ── Smart Money Concepts helpers for the indicator pipeline ────────────

function combineBool(a, b) {
  const n = Math.max(a.length, b.length);
  const out = new Array(n).fill(null);
  for (let i = 0; i < n; i += 1) {
    if (a[i] === 1 || b[i] === 1) out[i] = 1;
    else if (a[i] == null || b[i] == null) out[i] = null;
    else out[i] = 0;
  }
  return out;
}

function pickDirSeries(series, direction, bullKey, bearKey) {
  const bull = series?.[bullKey] || [];
  const bear = series?.[bearKey] || [];
  if (direction === 'bearish') return bear.slice();
  if (direction === 'bullish') return bull.slice();
  if (direction === 'both' || direction == null) return combineBool(bull, bear);
  throw new Error(`Invalid SMC direction "${direction}".`);
}

function countCompare(value, condition, count) {
  switch (condition) {
    case '>=': return value >= count;
    case '>': return value > count;
    case '<=': return value <= count;
    case '<': return value < count;
    case '=': return value === count;
    default: return value >= count;
  }
}

// Compute one SMC step. Returns { values, isBoolean, smc } or throws.
function computeSmcStep(step, params, candles, getResult) {
  const n = candles.length;
  const type = step.type;
  if (type === 'SMC_FVG') {
    const d = smc.detectFVG(candles, {
      minGapMode: params.minGapMode, minGap: params.minGap, atrPeriod: params.atrPeriod,
      fillPct: params.fillPct, maxZones: params.maxZones,
    });
    return { values: new Array(n).fill(null), isBoolean: false, smc: { kind: 'fvg', zones: d.zones, series: d.series, knownFrom: d.knownFrom } };
  }
  if (type === 'SMC_OB') {
    const d = smc.detectOrderBlocks(candles, {
      impulseMult: params.impulseMult, lookaheadBars: params.lookaheadBars, atrPeriod: params.atrPeriod,
      mitigationMode: params.mitigationMode, maxZones: params.maxZones,
    });
    return { values: new Array(n).fill(null), isBoolean: false, smc: { kind: 'ob', zones: d.zones, series: d.series, knownFrom: d.knownFrom } };
  }
  if (type === 'SMC_SWING') {
    const d = smc.detectSwingStructure(candles, { strength: params.strength, structureLookback: params.structureLookback });
    return { values: d.series.biasValue.map((v, i) => (d.series.biasKnown?.[i] ? v : null)), isBoolean: false, smc: { kind: 'structure', series: d.series } };
  }
  const src = getResult(step, type.startsWith('SMC_ZONE_') ? 'zone' : 'structure');
  const sd = src?.smc;
  if (!sd) throw new Error(`${type} references a step that has no SMC state.`);
  if (type.startsWith('SMC_ZONE_')) {
    if (!sd.zones || !sd.series) throw new Error(`${type} needs a zone-producing step (Fair Value Gap or Order Block).`);
    const dir = params.direction || 'both';
    const knownFrom = sd.knownFrom ?? 0;
    const maskWarmup = (vals) => vals.map((v, i) => (i < knownFrom ? null : v));
    if (type === 'SMC_ZONE_ENTER') {
      return { values: maskWarmup(pickDirSeries(sd.series, dir, 'enterBull', 'enterBear')), isBoolean: true, smc: null };
    }
    if (type === 'SMC_ZONE_MITIGATED') {
      return { values: maskWarmup(pickDirSeries(sd.series, dir, 'mitigatedBull', 'mitigatedBear')), isBoolean: true, smc: null };
    }
    const bull = sd.series.activeBull || [];
    const bear = sd.series.activeBear || [];
    const out = new Array(n).fill(null);
    const want = Math.max(0, Math.round(Number(params.count ?? 1)));
    for (let i = knownFrom; i < n; i += 1) {
      const count = dir === 'both' ? (bull[i] || 0) + (bear[i] || 0) : dir === 'bearish' ? (bear[i] || 0) : (bull[i] || 0);
      out[i] = countCompare(count, params.condition || '>=', want) ? 1 : 0;
    }
    return { values: out, isBoolean: true, smc: null };
  }
  // Structure-referencing blocks.
  if (!sd.series) throw new Error(`${type} needs a Swing Structure step first.`);
  const ss = sd.series;
  if (type === 'SMC_SWEEP') {
    // IND-03: honour direction (previously always combined both).
    const sweep = smc.detectLiquiditySweep(candles, { series: ss }, { direction: params.direction }).series;
    return { values: pickDirSeries(sweep, params.direction || 'both', 'sweepBull', 'sweepBear'), isBoolean: true, smc: null };
  }
  if (type === 'SMC_BOS') {
    const dir = params.direction === 'bearish' ? 'bearish' : 'bullish';
    const ev = params.event || 'bos';
    const bull = ev === 'choch' ? ss.chochBull : ev === 'any' ? combineBool(ss.bosBull, ss.chochBull) : ss.bosBull;
    const bear = ev === 'choch' ? ss.chochBear : ev === 'any' ? combineBool(ss.bosBear, ss.chochBear) : ss.bosBear;
    const evSeries = (dir === 'bearish' ? bear : bull).slice();
    // IND-02: null until the first swing is confirmed (structure unknown).
    return { values: evSeries.map((v, i) => (ss.lastHigh?.[i] == null && ss.lastLow?.[i] == null && !ss.biasKnown?.[i] ? null : v)), isBoolean: true, smc: null };
  }
  if (type === 'SMC_BIAS') {
    const want = ['bullish', 'bearish', 'neutral'].includes(params.bias) ? params.bias : 'bullish';
    const out = new Array(n).fill(null);
    for (let i = 0; i < n; i += 1) out[i] = ss.biasKnown?.[i] ? ((ss.bias?.[i] || 'neutral') === want ? 1 : 0) : null;
    return { values: out, isBoolean: true, smc: null };
  }
  if (type === 'SMC_PREMIUM_DISCOUNT') {
    const pd = smc.detectPremiumDiscount(candles, { series: ss }, { zone: params.zone, equilibriumBand: params.equilibriumBand });
    return { values: pd.series.match.map((v, i) => (pd.series.zone[i] === 'none' ? null : v)), isBoolean: true, smc: null };
  }
  throw new Error(`Unsupported SMC block type: ${type}`);
}

function computeIndicator(def, candles, options = {}) {
  const startedAt = Date.now();
  const timeoutMs = Math.max(50, Number(options.timeoutMs) || LIMITS.COMPUTE_TIMEOUT_MS);
  const steps = Array.isArray(def?.steps) ? def.steps : [];
  const validation = validateSteps(steps);
  if (!validation.ok) {
    const err = new Error(validation.errors[0] || 'Invalid indicator definition.');
    err.code = 'INVALID_INDICATOR';
    err.errors = validation.errors;
    throw err;
  }
  if (!Array.isArray(candles) || candles.length < 2) {
    const err = new Error('Not enough candles to evaluate this indicator.');
    err.code = 'NO_DATA';
    throw err;
  }
  const checkTimeout = () => {
    if (Date.now() - startedAt > timeoutMs) {
      const err = new Error('Indicator computation timed out.');
      err.code = 'TIMEOUT';
      throw err;
    }
  };
  const list = candles.map((c) => ({
    time: Number(c.time),
    open: Number(c.open), high: Number(c.high), low: Number(c.low),
    close: Number(c.close), volume: Number(c.volume) || 0,
  }));
  // IND-23: reject bad candles instead of filter-and-shift misalignment.
  for (let i = 0; i < list.length; i += 1) {
    const c = list[i];
    const eps = 1e-9 * Math.max(1, Math.abs(c.close || 0));
    if (![c.time, c.open, c.high, c.low, c.close].every(Number.isFinite)
      || c.high < Math.max(c.open, c.close) - eps
      || c.low > Math.min(c.open, c.close) + eps
      || !(c.volume >= 0)
      || (i > 0 && !(c.time > list[i - 1].time))) {
      const err = new Error(`Invalid candle at index ${i}: finite OHLC, sane high/low, non-negative volume and strictly increasing unique times are required.`);
      err.code = 'BAD_CANDLES';
      err.candleIndex = i;
      throw err;
    }
  }
  const reachable = reachableStepIds(steps);
  const n = list.length;
  const results = new Map();
  const getResult = (step, key) => {
    const ref = step.inputs?.[key];
    const res = results.get(ref);
    if (!res) throw new Error(`Step references missing input "${key}".`);
    return res;
  };
  let outputMeta = null;
  let outputValues = null;
  let outputIsBoolean = false;
  let outputNonPrice = false;
  let outputUpper = null;
  let outputLower = null;
  let outputZones = null;

  for (let si = 0; si < steps.length; si += 1) {
    checkTimeout();
    const step = steps[si];
    if (!reachable.has(step.id)) continue; // IND-16: dead steps never break live compute
    const params = activeParams(step);
    let values = null;
    let isBoolean = false;
    let smcOut = null;

    switch (step.type) {
      case 'INPUT':
        values = sourceSeries(list, params.source);
        break;
      case 'CONSTANT': {
        const v = Number(params.value);
        if (!Number.isFinite(v)) throw new Error('Constant value must be a number.');
        values = new Array(n).fill(v);
        break;
      }
      case 'BUILTIN':
        values = builtInSeries(params.indicator, list, params);
        break;
      case 'SMA': values = smaSeries(getResult(step, 'input').values, Math.round(Number(params.period) || 14)); break;
      case 'AVG': values = smaSeries(getResult(step, 'input').values, Math.round(Number(params.period) || 14)); break;
      case 'EMA': values = emaSeries(getResult(step, 'input').values, Math.round(Number(params.period) || 14)); break;
      case 'WMA': values = wmaSeries(getResult(step, 'input').values, Math.round(Number(params.period) || 14)); break;
      case 'HMA': values = hmaSeries(getResult(step, 'input').values, Math.round(Number(params.period) || 9)); break;
      case 'SMOOTH': {
        const alpha = Math.min(1, Math.max(0.01, Number(params.alpha) || 0.2));
        const src = getResult(step, 'input').values;
        values = new Array(n).fill(null);
        let prev = null;
        for (let i = 0; i < n; i += 1) {
          if (src[i] == null) continue;
          prev = prev == null ? src[i] : alpha * src[i] + (1 - alpha) * prev;
          values[i] = prev;
        }
        break;
      }
      case 'HIGHEST': values = rollingWindow(getResult(step, 'input').values, Math.round(Number(params.period) || 14), (w) => Math.max(...w)); break;
      case 'LOWEST': values = rollingWindow(getResult(step, 'input').values, Math.round(Number(params.period) || 14), (w) => Math.min(...w)); break;
      case 'SUM': values = rollingWindow(getResult(step, 'input').values, Math.round(Number(params.period) || 14), (w) => w.reduce((s, x) => s + x, 0)); break;
      case 'STDDEV': values = rollingWindow(getResult(step, 'input').values, Math.round(Number(params.period) || 20), (w) => {
        const m = w.reduce((s, x) => s + x, 0) / w.length;
        return Math.sqrt(w.reduce((s, x) => s + (x - m) ** 2, 0) / w.length);
      }); break;
      case 'VARIANCE': values = rollingWindow(getResult(step, 'input').values, Math.round(Number(params.period) || 20), (w) => {
        const m = w.reduce((s, x) => s + x, 0) / w.length;
        return w.reduce((s, x) => s + (x - m) ** 2, 0) / w.length;
      }); break;
      case 'ADD': values = mapBinary(getResult(step, 'a').values, getResult(step, 'b').values, (x, y) => x + y); break;
      case 'SUBTRACT': values = mapBinary(getResult(step, 'a').values, getResult(step, 'b').values, (x, y) => x - y); break;
      case 'MULTIPLY': values = mapBinary(getResult(step, 'a').values, getResult(step, 'b').values, (x, y) => x * y); break;
      case 'DIVIDE': values = mapBinary(getResult(step, 'a').values, getResult(step, 'b').values, (x, y) => (Math.abs(y) < 1e-12 ? null : x / y)); break;
      case 'ABS': values = mapUnary(getResult(step, 'input').values, (x) => Math.abs(x)); break;
      case 'MIN': values = mapBinary(getResult(step, 'a').values, getResult(step, 'b').values, (x, y) => Math.min(x, y)); break;
      case 'MAX': values = mapBinary(getResult(step, 'a').values, getResult(step, 'b').values, (x, y) => Math.max(x, y)); break;
      case 'PCT_CHANGE': values = mapBinary(getResult(step, 'a').values, getResult(step, 'b').values, (x, y) => (Math.abs(y) < 1e-12 ? null : ((x - y) / y) * 100)); break;
      case 'SHIFT': {
        const offset = Math.round(Number(params.offset) || 1);
        const src = getResult(step, 'input').values;
        values = new Array(n).fill(null);
        for (let i = offset; i < n; i += 1) values[i] = src[i - offset];
        break;
      }
      case 'SHIFT_AHEAD': {
        if (!options.allowLookAhead) {
          const err = new Error('Look-ahead blocks are not usable in live indicators.');
          err.code = 'LOOKAHEAD_DISABLED';
          throw err;
        }
        const offset = Math.round(Number(params.offset) || 1);
        const src = getResult(step, 'input').values;
        values = new Array(n).fill(null);
        for (let i = 0; i + offset < n; i += 1) values[i] = src[i + offset];
        break;
      }
      case 'NORMALIZE': {
        const p = Math.max(1, Math.round(Number(params.period) || 14));
        const src = getResult(step, 'input').values;
        values = new Array(n).fill(null);
        for (let i = p - 1; i < n; i += 1) {
          let lo = Infinity; let hi = -Infinity; let ok = true;
          for (let j = i - p + 1; j <= i; j += 1) {
            if (src[j] == null) { ok = false; break; }
            lo = Math.min(lo, src[j]); hi = Math.max(hi, src[j]);
          }
          if (ok) values[i] = hi === lo ? null : ((src[i] - lo) / (hi - lo)) * 100;
        }
        break;
      }
      case 'ZSCORE': {
        const p = Math.max(1, Math.round(Number(params.period) || 20));
        const src = getResult(step, 'input').values;
        values = new Array(n).fill(null);
        for (let i = p - 1; i < n; i += 1) {
          let sum = 0; let ok = true;
          for (let j = i - p + 1; j <= i; j += 1) {
            if (src[j] == null) { ok = false; break; }
            sum += src[j];
          }
          if (!ok) continue;
          const mean = sum / p;
          let vsum = 0;
          for (let j = i - p + 1; j <= i; j += 1) vsum += (src[j] - mean) ** 2;
          const sd = Math.sqrt(vsum / p);
          values[i] = sd < 1e-12 ? null : (src[i] - mean) / sd;
        }
        break;
      }
      case 'CLAMP': {
        const lo = Number(params.min); const hi = Number(params.max);
        values = mapUnary(getResult(step, 'input').values, (x) => Math.min(hi, Math.max(lo, x)));
        break;
      }
      case 'ROC': {
        const p = Math.max(1, Math.round(Number(params.period) || 10));
        const src = getResult(step, 'input').values;
        values = new Array(n).fill(null);
        for (let i = p; i < n; i += 1) {
          if (src[i] != null && src[i - p] != null && Math.abs(src[i - p]) > 1e-12) {
            values[i] = ((src[i] - src[i - p]) / src[i - p]) * 100;
          }
        }
        break;
      }
      case 'MOMENTUM': {
        const p = Math.max(1, Math.round(Number(params.period) || 10));
        const src = getResult(step, 'input').values;
        values = new Array(n).fill(null);
        for (let i = p; i < n; i += 1) {
          if (src[i] != null && src[i - p] != null) values[i] = src[i] - src[i - p];
        }
        break;
      }
      case 'LINREG': {
        const p = Math.max(2, Math.round(Number(params.period) || 14));
        values = linregSeries(getResult(step, 'input').values, p);
        break;
      }
      case 'CORRELATION': {
        const p = Math.max(2, Math.round(Number(params.period) || 20));
        values = correlationSeries(getResult(step, 'a').values, getResult(step, 'b').values, p);
        break;
      }
      case 'SLOPE': {
        const p = Math.max(2, Math.round(Number(params.period) || 5));
        const src = getResult(step, 'input').values;
        values = new Array(n).fill(null);
        const xbar = (p - 1) / 2;
        let denom = 0;
        for (let k = 0; k < p; k += 1) denom += (k - xbar) ** 2;
        for (let i = p - 1; i < n; i += 1) {
          let ok = true; let ybar = 0;
          for (let j = i - p + 1; j <= i; j += 1) { if (src[j] == null) { ok = false; break; } ybar += src[j]; }
          if (!ok) continue;
          ybar /= p;
          let num = 0;
          for (let k = 0; k < p; k += 1) {
            const x = k - xbar;
            num += x * (src[i - p + 1 + k] - ybar);
          }
          values[i] = denom === 0 ? 0 : num / denom;
        }
        break;
      }
      case 'CROSS_ABOVE':
      case 'CROSS_BELOW':
      case 'GREATER_THAN':
      case 'LESS_THAN':
      case 'EQUALS': {
        const A = getResult(step, 'a').values;
        const B = getResult(step, 'b').values;
        values = new Array(n).fill(null);
        isBoolean = true;
        const tol = Number(params.tolerance ?? 0.0001);
        for (let i = 0; i < n; i += 1) {
          const a = A[i]; const b = B[i];
          const pa = i > 0 ? A[i - 1] : null;
          const pb = i > 0 ? B[i - 1] : null;
          if (!isVal(a) || !isVal(b)) { values[i] = null; continue; }
          if ((step.type === 'CROSS_ABOVE' || step.type === 'CROSS_BELOW') && (!isVal(pa) || !isVal(pb))) { values[i] = null; continue; }
          let r = false;
          if (step.type === 'GREATER_THAN') r = a > b;
          else if (step.type === 'LESS_THAN') r = a < b;
          else if (step.type === 'EQUALS') r = Math.abs(a - b) <= Math.max(1e-12, Math.abs(b) * tol);
          else if (step.type === 'CROSS_ABOVE') r = pa != null && pb != null && pa <= pb && a > b;
          else if (step.type === 'CROSS_BELOW') r = pa != null && pb != null && pa >= pb && a < b;
          values[i] = r ? 1 : 0;
        }
        break;
      }
      case 'AND':
      case 'OR': {
        const A = getResult(step, 'a').values;
        const B = getResult(step, 'b').values;
        const len = Math.max(A.length, B.length);
        values = new Array(len).fill(null);
        isBoolean = true;
        for (let i = 0; i < len; i += 1) {
          if (!isVal(A[i]) || !isVal(B[i])) { values[i] = null; continue; }
          const a = Number(A[i]);
          const b = Number(B[i]);
          const r = step.type === 'AND' ? (a !== 0 && b !== 0) : (a !== 0 || b !== 0);
          values[i] = r ? 1 : 0;
        }
        break;
      }
      case 'NOT': {
        const src = getResult(step, 'input').values;
        values = src.map((v) => (isVal(v) ? (Number(v) === 0 ? 1 : 0) : null));
        isBoolean = true;
        break;
      }
      case 'SMC_FVG':
      case 'SMC_OB':
      case 'SMC_SWING':
      case 'SMC_SWEEP':
      case 'SMC_BOS':
      case 'SMC_BIAS':
      case 'SMC_PREMIUM_DISCOUNT':
      case 'SMC_ZONE_ENTER':
      case 'SMC_ZONE_MITIGATED':
      case 'SMC_ZONE_COUNT': {
        const r = computeSmcStep(step, params, list, getResult);
        values = r.values;
        isBoolean = r.isBoolean;
        smcOut = r.smc;
        break;
      }
      case 'OUTPUT': {
        const style = params.style || 'line';
        const meta = {
          style,
          label: String(params.label || def?.name || 'Custom Indicator'),
          color: String(params.color || '#8b7cff'),
          thickness: Math.min(4, Math.max(1, Math.round(Number(params.thickness) || 2))),
          lineStyle: ['solid', 'dashed', 'dotted'].includes(params.lineStyle) ? params.lineStyle : 'solid',
          fillOpacity: Math.min(1, Math.max(0, Number(params.fillOpacity ?? 0.15))),
          min: Number(params.min ?? 0),
          max: Number(params.max ?? 100),
          isBoolean: false,
        };
        if (style === 'zone') {
          const src = getResult(step, 'input');
          if (!src.smc || !Array.isArray(src.smc.zones)) {
            const err = new Error('Zone output needs a Fair Value Gap or Order Block step as its input.');
            err.code = 'INVALID_INDICATOR';
            throw err;
          }
          outputZones = src.smc.zones;
          meta.projection = params.projection || 'none';
          const zs = src.smc.series || {};
          const knownFrom = src.smc.knownFrom ?? 0;
          if (meta.projection === 'inZone') {
            outputValues = combineBool(zs.enterBull || [], zs.enterBear || []).map((v, i) => (i < knownFrom ? null : v));
            outputIsBoolean = true;
          } else if (meta.projection === 'activeCount') {
            outputValues = Array.from({ length: n }, (_, i) => (i < knownFrom ? null : (zs.activeBull?.[i] || 0) + (zs.activeBear?.[i] || 0)));
            outputIsBoolean = false;
          } else {
            outputValues = new Array(n).fill(null);
            outputIsBoolean = false;
          }
          meta.isBoolean = outputIsBoolean;
          meta.zoneKind = src.smc.kind || null;
        } else if (style === 'band') {
          const upper = getResult(step, 'upper');
          const lower = getResult(step, 'lower');
          outputUpper = upper.values;
          outputLower = lower.values;
          meta.bandRead = params.bandRead || 'upper';
          if (meta.bandRead === 'lower') outputValues = lower.values;
          else if (meta.bandRead === 'midpoint') outputValues = upper.values.map((v, i) => (isVal(v) && isVal(lower.values[i]) ? (v + lower.values[i]) / 2 : null));
          else if (meta.bandRead === 'percentB') outputValues = upper.values.map((v, i) => (isVal(v) && isVal(lower.values[i]) && v !== lower.values[i] ? ((list[i].close - lower.values[i]) / (v - lower.values[i])) * 100 : null));
          else outputValues = upper.values;
          outputIsBoolean = false;
          meta.isBoolean = false;
        } else {
          const src = getResult(step, 'input');
          outputValues = src.values;
          outputIsBoolean = Boolean(src.isBoolean);
          meta.isBoolean = outputIsBoolean;
        }
        outputMeta = meta;
        values = outputValues;
        isBoolean = outputIsBoolean;
        break;
      }
      default:
        throw new Error(`Unsupported block type: ${step.type}`);
    }

    const stepNonPrice = isNonPriceBlock(step, params, results);
    if (step.type === 'OUTPUT') outputNonPrice = stepNonPrice;
    results.set(step.id, { values: values || new Array(n).fill(null), isBoolean, nonPrice: stepNonPrice, smc: smcOut });
    checkTimeout();
  }

  if (!outputMeta || !outputValues) {
    const err = new Error('Indicator has no Output block.');
    err.code = 'INVALID_INDICATOR';
    throw err;
  }

  const toPoints = (vals) => {
    const out = [];
    for (let i = 0; i < n; i += 1) {
      const v = vals[i];
      if (v != null && Number.isFinite(v)) out.push({ time: list[i].time, value: Number(v.toFixed(10)) });
    }
    return out;
  };
  const trimmedOutput = outputValues.map((v) => (v != null && Number.isFinite(v) ? v : null));

  return {
    style: outputMeta.style,
    meta: outputMeta,
    values: trimmedOutput,
    isBoolean: outputIsBoolean,
    nonPrice: outputNonPrice,
    series: toPoints(trimmedOutput),
    band: outputMeta.style === 'band' ? {
      upper: { values: outputUpper, series: toPoints(outputUpper) },
      lower: { values: outputLower, series: toPoints(outputLower) },
    } : null,
    zones: outputZones,
    validation,
    elapsedMs: Date.now() - startedAt,
  };
}

// ── Cache + live helpers ───────────────────────────────────────────────

const cache = new Map();

function fingerprintParts(parts) {
  let h = 2166136261;
  for (const part of parts) {
    const s = String(part ?? '');
    for (let i = 0; i < s.length; i += 1) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    h ^= 31;
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function cacheKey(def, candles, suffix = '') {
  const stamp = def?._id ? `${def._id}:${def.updatedAt || ''}` : 'inline';
  // IND-09: strong hash of the FULL candle array (time + OHLCV) and the
  // definition — sampled closes/sums collided across symbols and ignored
  // wick-only changes to the forming candle.
  const hash = crypto.createHash('sha256');
  hash.update(JSON.stringify(def?.steps || []));
  for (const c of candles || []) {
    hash.update(`|${c?.time},${c?.open},${c?.high},${c?.low},${c?.close},${c?.volume}`);
  }
  return `${stamp}|${hash.digest('hex')}|${suffix}`;
}

function computeIndicatorCached(def, candles, options = {}) {
  const key = cacheKey(def, candles, options.allowLookAhead ? 'look' : 'live');
  const hit = cache.get(key);
  // Clone on the way out/in: cached zones/arrays must not be shared mutable refs.
  if (hit && Date.now() - hit.at < LIMITS.CACHE_TTL_MS) return { ...structuredClone(hit.value), cached: true };
  const value = computeIndicator(def, candles, options);
  cache.set(key, { at: Date.now(), value: structuredClone(value) });
  if (cache.size > LIMITS.CACHE_MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    cache.delete(oldestKey);
  }
  return value;
}

function clearCache() { cache.clear(); }
function cacheStats() { return { size: cache.size, limits: LIMITS }; }

/**
 * Compute just the aligned output values for a custom indicator definition.
 * Returns { values, isBoolean, style } or throws. Never throws when soft=true.
 */
function computeForCondition(def, candles, options = {}) {
  const res = computeIndicatorCached(def, candles, { ...options, allowLookAhead: Boolean(options.allowLookAhead) });
  return { values: res.values, isBoolean: res.isBoolean, style: res.style, meta: res.meta };
}

/** Attach custom indicator values to a strategy indicator snapshot object. */
function attachCustomIndicators(ind, defs, options = {}) {
  if (!ind || !defs?.length) return;
  // IND-25: callers may pass the snapshot's own candles explicitly; the
  // legacy candles5m field holds the snapshot timeframe's candles.
  const candles = Array.isArray(options.candles) ? options.candles
    : Array.isArray(ind.candles5m) ? ind.candles5m : null;
  if (!candles || candles.length < 2) { ind.customIndicators = {}; return; }
  const map = {};
  for (const def of defs) {
    try {
      const computed = computeForCondition(def, candles, options);
      map[String(def._id)] = { values: computed.values, isBoolean: computed.isBoolean, meta: computed.meta, label: def.name };
    } catch (err) {
      map[String(def._id)] = { values: null, error: err.message, label: def.name };
    }
  }
  ind.customIndicators = map;
}

// ── Pine Script export ─────────────────────────────────────────────────

function pineSeriesVar(id, index, prefix = '') {
  return `${prefix}s${index + 1}_${String(id || 'x').replace(/[^a-zA-Z0-9_]/g, '')}`;
}

// VERIFY (indicator C9): JS null semantics are full-window — any null inside
// the window makes the output null. Pine ta.*/math.* window functions use
// partial windows and ignore na, so windowed expressions are guarded by an
// explicit validity count over the same window.
function pineValidWindow(x, period) {
  return `(math.sum(na(${x}) ? 0 : 1, ${period}) == ${period})`;
}
function pineGuardWindow(expr, x, period) {
  return `(${pineValidWindow(x, period)} ? ${expr} : na)`;
}
// SMA-seeded EMA in Pine (stateful), matching emaSeededSeries/calcMACD.
function pineSeededEmaLines(body, tmpName, src, period, outVar) {
  const base = tmpName('seedema');
  const k = String(2 / (period + 1));
  body.push(`var float ${base}_sum = 0.0`);
  body.push(`var int ${base}_cnt = 0`);
  body.push(`var float ${base}_ema = na`);
  body.push(`if na(${base}_ema)`);
  body.push(`    if not na(${src})`);
  body.push(`        ${base}_sum += ${src}`);
  body.push(`        ${base}_cnt += 1`);
  body.push(`        if ${base}_cnt == ${period}`);
  body.push(`            ${base}_ema := ${base}_sum / ${period}`);
  body.push(`else if not na(${src})`);
  body.push(`    ${base}_ema := ${src} * ${k} + ${base}_ema * (1 - ${k})`);
  body.push(`${outVar} = na(${src}) ? na : ${base}_ema`);
}

function pineStr(value) {
  return `"${String(value ?? '').replace(/[\r\n]+/g, ' ').replace(/\\/g, '/').replace(/"/g, "'")}"`;
}

function pineNumber(value, fallback = 0) {
  const n = Number(value);
  return String(Number.isFinite(n) ? n : fallback);
}

function pineColor(value, fallback = '#8b7cff') {
  const m = String(value || '').trim().match(/^#([0-9a-fA-F]{6})$/);
  return `#${(m ? m[1] : fallback.slice(1)).toLowerCase()}`;
}

// opts.overlay (optional): callers that have candles can pass false when a
// "line"/"band" series holds non-price values (RSI 0–100, ATR, OBV…). Without
// it the Output block's style decides: line/band = overlay, oscillator/histogram
// = own pane, logic signals always in their own pane.
function generatePineInternal(def, opts = {}) {
  const prefix = String(opts.varPrefix || '').replace(/[^a-zA-Z0-9_]/g, '');
  const name = String(def?.name || 'Custom Indicator').replace(/[\r\n]+/g, ' ').replace(/"/g, "'");
  const steps = Array.isArray(def?.steps) ? def.steps : [];
  const validation = validateSteps(steps);
  if (!validation.ok) {
    return {
      text: `// Invalid indicator definition:\n// ${validation.errors.join('\n// ')}`,
      unsupported: true, reason: 'invalid indicator definition', body: [], outputExpr: 'na',
    };
  }

  // Shift-ahead reads future bars. Pine Script cannot reference future bars on
  // the same timeframe, so this research-only block cannot be exported.
  const lookAhead = steps.find((s) => s.type === 'SHIFT_AHEAD' && reachableStepIds(steps).has(s.id));
  if (lookAhead) {
    return { unsupported: true, reason: 'look-ahead block is research-only and not exportable in Pine', body: [], outputExpr: 'na', text: [
      '//@version=6',
      `indicator(${pineStr(name)}, overlay=true)`,
      `// Scanr note: this pipeline uses "Value N bars ahead (Research only)" (Step ${steps.indexOf(lookAhead) + 1}).`,
      '// Pine Script cannot read future bars, so this research-only pipeline is preview-only in Scanr',
      '// and cannot be exported to TradingView. Remove the look-ahead block to export it.',
      'plot(na, "Look-ahead block is research-only and not exportable")',
    ].join('\n') };
  }

  // Zone-based pipelines (Smart Money Concepts) need stateful scanr-side
  // execution; Pine Script export for them is not available yet.
  const hasSmc = steps.some((s) => typeof s?.type === 'string' && s.type.startsWith('SMC_') && reachableStepIds(steps).has(s.id));
  const zoneOut = steps.some((s) => s?.type === 'OUTPUT' && (s.params?.style || 'line') === 'zone');
  if (hasSmc || zoneOut) {
    return { unsupported: true, reason: 'Smart Money Concepts blocks are Scanr-only and cannot be exported to Pine', body: [], outputExpr: 'na', text: [
      '//@version=6',
      `indicator(${pineStr(name)}, overlay=true)`,
      '// Scanr note: this pipeline uses Smart Money Concepts blocks (Fair Value Gap, Order Block,',
      '// Swing Structure, Liquidity Sweep or Premium / Discount). They keep stateful zone memory',
      '// across bars that Scanr computes itself; TradingView export is not available for them yet.',
      '// Remove the SMC blocks and use a non-Zone output to export this pipeline.',
      'plot(na, "Smart Money Concepts blocks are Scanr-only for now")',
    ].join('\n') };
  }

  const outputStep = steps[steps.length - 1];
  const outParams = activeParams(outputStep);
  const varOf = new Map();
  const boolOf = new Map();
  const refVar = (id) => varOf.get(id) || 'na';
  const body = [];
  let tmpSeq = 0;
  const tmpName = (name) => `${prefix}${name}_${(tmpSeq += 1)}`;
  if (steps.some((st) => st.type === 'BUILTIN' && activeParams(st).indicator === 'Session VWAP' && reachableStepIds(steps).has(st.id))) {
    body.push('// WARNING: Scanr Session VWAP resets at UTC midnight; ta.vwap resets at the exchange session, so values differ on non-UTC-session symbols.');
  }

  // Each step becomes one numeric Pine series. Logic blocks are stored as
  // 1.0 / 0.0 so they can feed math blocks, comparisons and plots exactly the
  // way the Scanr engine treats booleans.
  const pineReachable = reachableStepIds(steps);
  steps.forEach((step, i) => {
    if (step.type === 'OUTPUT' || !pineReachable.has(step.id)) return;
    const p = activeParams(step);
    const v = pineSeriesVar(step.id, i, prefix);
    varOf.set(step.id, v);
    const a = refVar(step.inputs?.a);
    const b = refVar(step.inputs?.b);
    const x = refVar(step.inputs?.input);
    const period = Math.max(1, Math.round(Number(p.period) || 14));
    let boolResult = false;
    let expr = null;
    switch (step.type) {
      case 'INPUT': {
        const src = ({
          open: 'open', high: 'high', low: 'low', close: 'close', volume: 'nz(volume)',
          hl2: 'hl2', hlc3: 'hlc3', ohlc4: 'ohlc4',
        })[p.source] || 'close';
        body.push(`${v} = ${src}`);
        boolOf.set(step.id, false);
        return;
      }
      case 'BUILTIN': {
        const ind = p.indicator || 'RSI';
        if (ind === 'RSI') expr = `ta.rsi(close, ${period})`;
        else if (ind === 'SMA') expr = `ta.sma(close, ${period})`;
        else if (ind === 'EMA') expr = `(ta.cum(na(close) ? 0 : 1) >= ${period} ? ta.ema(close, ${period}) : na)`;
        else if (ind === 'ATR') expr = `ta.atr(${period})`;
        else if (ind === 'MACD') {
          const fast = Math.max(1, Math.round(Number(p.fast) || 12));
          const slow = Math.max(2, Math.round(Number(p.slow) || 26));
          const sig = Math.max(1, Math.round(Number(p.signal) || 9));
          const m = tmpName('macd');
          const sg = tmpName('macdsig');
          const ef = tmpName('macdef');
          const es = tmpName('macdes');
          pineSeededEmaLines(body, tmpName, 'close', fast, ef);
          pineSeededEmaLines(body, tmpName, 'close', slow, es);
          body.push(`${m} = (na(${ef}) or na(${es})) ? na : ${ef} - ${es}`);
          pineSeededEmaLines(body, tmpName, m, sig, sg);
          expr = p.macdOutput === 'line' ? m : p.macdOutput === 'signal' ? sg : `(${m} - ${sg})`;
        } else if (ind === 'BB') {
          const bbMid = tmpName('bbmid');
          const bbSd = tmpName('bbsd');
          body.push(`${bbMid} = ${pineGuardWindow(`ta.sma(close, ${period})`, 'close', period)}`);
          body.push(`${bbSd} = ${pineGuardWindow(`ta.stdev(close, ${period})`, 'close', period)}`);
          const bbUp = `(${bbMid} + ${pineNumber(p.mult, 2)} * ${bbSd})`;
          const bbLo = `(${bbMid} - ${pineNumber(p.mult, 2)} * ${bbSd})`;
          expr = p.bbOutput === 'lower' ? bbLo
            : p.bbOutput === 'middle' ? bbMid
              : p.bbOutput === 'percentB' ? `((${bbUp} - ${bbLo}) == 0 ? na : (close - ${bbLo}) / (${bbUp} - ${bbLo}) * 100)`
                : p.bbOutput === 'bandwidth' ? `(${bbMid} == 0 ? na : (${bbUp} - ${bbLo}) / math.abs(${bbMid}) * 100)`
                  : bbUp;
        } else if (ind === 'Stochastic') {
          const k = Math.max(1, Math.round(Number(p.k) || 14));
          const d = Math.max(1, Math.round(Number(p.d) || 3));
          const rawK = tmpName('stochk');
          const kSmooth = Math.max(1, Math.round(Number(p.kSmooth) || 1));
          const rawStoch = tmpName('stochraw');
          body.push(`${rawStoch} = (bar_index < ${k - 1} or ta.highest(high, ${k}) == ta.lowest(low, ${k})) ? na : ta.stoch(close, high, low, ${k})`);
          body.push(`${rawK} = ${pineGuardWindow(`ta.sma(${rawStoch}, ${kSmooth})`, rawStoch, kSmooth)}`);
          expr = p.stochOutput === 'k' ? rawK : pineGuardWindow(`ta.sma(${rawK}, ${d})`, rawK, d);
        } else if (ind === 'ADX') {
          body.push(`[_, _, ${v}] = ta.dmi(${period}, ${period})`);
          boolOf.set(step.id, false);
          return;
        } else if (ind === 'Supertrend') {
          body.push(`[${v}, _] = ta.supertrend(${pineNumber(p.mult, 2)}, ${period})`);
          boolOf.set(step.id, false);
          return;
        } else if (ind === 'Ichimoku') {
          const t = Math.max(1, Math.round(Number(p.tenkan) || 9));
          const k = Math.max(1, Math.round(Number(p.kijun) || 26));
          const sb = Math.max(1, Math.round(Number(p.senkouB) || 52));
          const tExpr = `(bar_index < ${t - 1} ? na : (ta.highest(high, ${t}) + ta.lowest(low, ${t})) / 2)`;
          const kExpr = `(bar_index < ${k - 1} ? na : (ta.highest(high, ${k}) + ta.lowest(low, ${k})) / 2)`;
          const line = p.ichimokuLine || 'tenkan';
          if (line === 'kijun') expr = kExpr;
          // IND-08: displaced kijun bars ahead, matching the JS engine.
          else if (line === 'senkouA') expr = `((${tExpr} + ${kExpr}) / 2)[${k}]`;
          else if (line === 'senkouB') expr = `(bar_index < ${sb - 1} ? na : (ta.highest(high, ${sb}) + ta.lowest(low, ${sb})) / 2)[${k}]`;
          else expr = tExpr;
        } else if (ind === 'VWAP') {
          expr = `(${pineValidWindow('hlc3', period)} and ${pineValidWindow('volume', period)} and math.sum(volume, ${period}) > 0 ? math.sum(hlc3 * volume, ${period}) / math.sum(volume, ${period}) : na)`;
        } else if (ind === 'CCI') {
          expr = `ta.cci(hlc3, ${period})`;
        } else if (ind === 'MFI') {
          expr = `ta.mfi(hlc3, ${period})`;
        } else if (ind === 'OBV') {
          expr = '(ta.cum(nz(volume)) == 0 ? na : ta.obv)';
        } else if (ind === 'PSAR') {
          expr = `ta.sar(${pineNumber(p.step ?? 0.02, 0.02)}, ${pineNumber(p.step ?? 0.02, 0.02)}, ${pineNumber(p.max ?? 0.2, 0.2)})`;
        } else if (ind === 'Williams %R') {
          expr = `ta.wpr(${period})`;
        } else if (ind === 'Stoch RSI') {
          const rsiP = Math.max(2, Math.round(Number(p.rsiPeriod) || 14));
          const stochP = Math.max(2, Math.round(Number(p.stochPeriod) || 14));
          const kP = Math.max(1, Math.round(Number(p.k) || 14));
          const dP = Math.max(1, Math.round(Number(p.d) || 3));
          const rVar = tmpName('srsi');
          const rawVar = tmpName('sraw');
          const kVar = tmpName('sk');
          body.push(`${rVar} = ta.rsi(close, ${rsiP})`);
          body.push(`${rawVar} = (not ${pineValidWindow(rVar, stochP)} or (ta.highest(${rVar}, ${stochP}) - ta.lowest(${rVar}, ${stochP})) == 0) ? na : 100 * (${rVar} - ta.lowest(${rVar}, ${stochP})) / (ta.highest(${rVar}, ${stochP}) - ta.lowest(${rVar}, ${stochP}))`);
          body.push(`${kVar} = ${pineGuardWindow(`ta.sma(${rawVar}, ${kP})`, rawVar, kP)}`);
          expr = p.stochRsiOutput === 'k' ? kVar : pineGuardWindow(`ta.sma(${kVar}, ${dP})`, kVar, dP);
        } else if (ind === 'Session VWAP') {
          expr = 'ta.vwap(hlc3)';
        } else if (ind === 'DMI') {
          const plusVar = tmpName('pdi');
          const minusVar = tmpName('mdi');
          body.push(`[${plusVar}, ${minusVar}, _] = ta.dmi(${period}, ${period})`);
          expr = p.dmiLine === 'minus' ? minusVar : plusVar;
        }
        break;
      }
      case 'CONSTANT':
        body.push(`${v} = ${pineNumber(p.value, 0)}`);
        boolOf.set(step.id, false);
        return;
      case 'SMA': case 'AVG': expr = pineGuardWindow(`ta.sma(${x}, ${period})`, x, period); break;
      case 'EMA': expr = `(ta.cum(na(${x}) ? 0 : 1) >= ${period} ? ta.ema(${x}, ${period}) : na)`; break;
      case 'WMA': expr = pineGuardWindow(`ta.wma(${x}, ${period})`, x, period); break;
      case 'HMA': { const hp = Math.max(2, Math.round(Number(p.period) || 9)); expr = pineGuardWindow(`ta.hma(${x}, ${hp})`, x, hp); break; }
      case 'SMOOTH': {
        const alpha = pineNumber(Math.min(1, Math.max(0.01, Number(p.alpha) || 0.2)), 0.2);
        const carry = tmpName('smooth');
        body.push(`var float ${carry} = na`);
        body.push(`${carry} := na(${x}) ? ${carry} : (na(${carry}) ? ${x} : ${alpha} * ${x} + (1 - ${alpha}) * ${carry})`);
        expr = `(na(${x}) ? na : ${carry})`;
        break;
      }
      case 'HIGHEST': expr = pineGuardWindow(`ta.highest(${x}, ${period})`, x, period); break;
      case 'LOWEST': expr = pineGuardWindow(`ta.lowest(${x}, ${period})`, x, period); break;
      case 'SUM': expr = pineGuardWindow(`math.sum(${x}, ${period})`, x, period); break;
      case 'STDDEV': expr = pineGuardWindow(`ta.stdev(${x}, ${period})`, x, period); break;
      case 'VARIANCE': expr = pineGuardWindow(`math.pow(ta.stdev(${x}, ${period}), 2)`, x, period); break;
      case 'ADD': expr = `(${a} + ${b})`; break;
      case 'SUBTRACT': expr = `(${a} - ${b})`; break;
      case 'MULTIPLY': expr = `(${a} * ${b})`; break;
      case 'DIVIDE': expr = `((na(${a}) or na(${b}) or math.abs(${b}) < 1e-12) ? na : ${a} / ${b})`; break;
      case 'ABS': expr = `math.abs(${x})`; break;
      case 'MIN': expr = `((na(${a}) or na(${b})) ? na : math.min(${a}, ${b}))`; break;
      case 'MAX': expr = `((na(${a}) or na(${b})) ? na : math.max(${a}, ${b}))`; break;
      case 'PCT_CHANGE': expr = `((na(${a}) or na(${b}) or math.abs(${b}) < 1e-12) ? na : (${a} - ${b}) / ${b} * 100)`; break;
      case 'SHIFT': {
        const off = Math.max(1, Math.round(Number(p.offset) || 1));
        expr = `${x}[${off}]`;
        boolOf.set(step.id, Boolean(boolOf.get(step.inputs?.input)));
        break;
      }
      case 'NORMALIZE': {
        const w = tmpName('range');
        body.push(`${w} = ta.highest(${x}, ${period}) - ta.lowest(${x}, ${period})`);
        expr = `(not ${pineValidWindow(x, period)} or ${w} == 0 ? na : (${x} - ta.lowest(${x}, ${period})) / ${w} * 100)`;
        break;
      }
      case 'ZSCORE': {
        const m = tmpName('zmean');
        const s = tmpName('zsd');
        body.push(`${m} = ta.sma(${x}, ${period})`);
        body.push(`${s} = ta.stdev(${x}, ${period})`);
        expr = `(not ${pineValidWindow(x, period)} or ${s} < 1e-12 ? na : (${x} - ${m}) / ${s})`;
        break;
      }
      case 'CLAMP': expr = `(na(${x}) ? na : math.max(${pineNumber(p.min, 0)}, math.min(${pineNumber(p.max, 100)}, ${x})))`; break;
      case 'ROC': {
        const prev = `${x}[${period}]`;
        expr = `((na(${x}) or na(${prev}) or math.abs(${prev}) <= 1e-12) ? na : (${x} - ${prev}) / ${prev} * 100)`;
        break;
      }
      case 'MOMENTUM': expr = `(${x} - ${x}[${period}])`; break;
      case 'SLOPE': {
        const sp = Math.max(2, Math.round(Number(p.period) || 5));
        expr = pineGuardWindow(`(ta.linreg(${x}, ${sp}, 0) - ta.linreg(${x}, ${sp}, 1))`, x, sp);
        break;
      }
      case 'LINREG': {
        const lp = Math.max(2, Math.round(Number(p.period) || 14));
        expr = pineGuardWindow(`ta.linreg(${x}, ${lp}, 0)`, x, lp);
        break;
      }
      case 'CORRELATION': {
        const cp = Math.max(2, Math.round(Number(p.period) || 20));
        expr = `(${pineValidWindow(a, cp)} and ${pineValidWindow(b, cp)} ? ta.correlation(${a}, ${b}, ${cp}) : na)`;
        break;
      }
      case 'CROSS_ABOVE': expr = `((na(${a}) or na(${b}) or na(${a}[1]) or na(${b}[1])) ? na : (ta.crossover(${a}, ${b}) ? 1.0 : 0.0))`; boolResult = true; break;
      case 'CROSS_BELOW': expr = `((na(${a}) or na(${b}) or na(${a}[1]) or na(${b}[1])) ? na : (ta.crossunder(${a}, ${b}) ? 1.0 : 0.0))`; boolResult = true; break;
      case 'GREATER_THAN': expr = `((na(${a}) or na(${b})) ? na : (${a} > ${b} ? 1.0 : 0.0))`; boolResult = true; break;
      case 'LESS_THAN': expr = `((na(${a}) or na(${b})) ? na : (${a} < ${b} ? 1.0 : 0.0))`; boolResult = true; break;
      case 'EQUALS': expr = `((na(${a}) or na(${b})) ? na : (math.abs(${a} - ${b}) <= math.max(1e-12, math.abs(${b}) * ${pineNumber(p.tolerance, 0.0001)}) ? 1.0 : 0.0))`; boolResult = true; break;
      case 'AND': expr = `((na(${a}) or na(${b})) ? na : ((${a} != 0 and ${b} != 0) ? 1.0 : 0.0))`; boolResult = true; break;
      case 'OR': expr = `((na(${a}) or na(${b})) ? na : ((${a} != 0 or ${b} != 0) ? 1.0 : 0.0))`; boolResult = true; break;
      case 'NOT': expr = `(na(${x}) ? na : ((${x} == 0) ? 1.0 : 0.0))`; boolResult = true; break;
      default: break;
    }
    boolOf.set(step.id, boolResult);
    body.push(expr ? `${v} = ${expr}` : `${v} = na // unsupported block ${step.type}`);
  });

  const style = ['line', 'oscillator', 'histogram', 'band'].includes(outParams.style) ? outParams.style : 'line';
  const band = style === 'band';
  const outBool = !band && Boolean(boolOf.get(outputStep.inputs?.input));
  const overlayByStyle = !outBool && (style === 'line' || style === 'band');
  // Semantic pane routing even without a caller hint: an RSI-as-line export
  // belongs in its own pane, not on the price scale.
  const nonPriceOf = new Map();
  for (const step of steps) {
    if (!pineReachable.has(step.id) && step.type !== 'OUTPUT') continue;
    nonPriceOf.set(step.id, { nonPrice: isNonPriceBlock(step, activeParams(step), nonPriceOf) });
  }
  const semanticNonPrice = Boolean(nonPriceOf.get(outputStep.id)?.nonPrice);
  const overlay = overlayByStyle && (opts.overlay === undefined ? !semanticNonPrice : Boolean(opts.overlay));
  const color = pineColor(outParams.color);
  const lw = Math.min(4, Math.max(1, Math.round(Number(outParams.thickness) || 2)));
  const lineStyle = ['solid', 'dashed', 'dotted'].includes(outParams.lineStyle) ? outParams.lineStyle : 'solid';
  const pineLineStyle = `plot.linestyle_${lineStyle}`;
  const label = String(outParams.label || name);

  const plotLines = [];
  if (band) {
    const upper = refVar(outputStep.inputs?.upper);
    const lower = refVar(outputStep.inputs?.lower);
    const fill = Math.min(1, Math.max(0, Number(outParams.fillOpacity ?? 0.15)));
    const transp = Math.round((1 - fill) * 100);
    plotLines.push(`${prefix}p_up = plot(${upper}, title=${pineStr(`${label} Upper`)}, color=${color}, linewidth=${lw}, style=plot.style_line, linestyle=${pineLineStyle})`);
    plotLines.push(`${prefix}p_dn = plot(${lower}, title=${pineStr(`${label} Lower`)}, color=${color}, linewidth=${lw}, style=plot.style_line, linestyle=${pineLineStyle})`);
    plotLines.push(`fill(${prefix}p_up, ${prefix}p_dn, color=color.new(${color}, ${transp}))`);
  } else {
    const src = refVar(outputStep.inputs?.input);
    const plotStyle = style === 'histogram' ? 'plot.style_histogram' : 'plot.style_line';
    const lsArg = style === 'histogram' ? '' : `, linestyle=${pineLineStyle}`;
    plotLines.push(`plot(${src}, title=${pineStr(label)}, color=${color}, linewidth=${lw}, style=${plotStyle}${lsArg})`);
    if (style === 'oscillator' || outBool) {
      const hi = outBool ? '1' : pineNumber(outParams.max, 100);
      const lo = outBool ? '0' : pineNumber(outParams.min, 0);
      plotLines.push(`hline(${hi}, "Max", color=color.new(color.gray, 70), linestyle=hline.style_dotted)`);
      plotLines.push(`hline(${lo}, "Min", color=color.new(color.gray, 70), linestyle=hline.style_dotted)`);
    }
  }

  // The value a strategy condition reads: bandRead projection for bands,
  // otherwise the output step's input series.
  let outputExpr;
  if (band) {
    const upper = refVar(outputStep.inputs?.upper);
    const lower = refVar(outputStep.inputs?.lower);
    const bandRead = outParams.bandRead || 'upper';
    if (bandRead === 'lower') outputExpr = lower;
    else if (bandRead === 'midpoint') outputExpr = `((na(${upper}) or na(${lower})) ? na : (${upper} + ${lower}) / 2)`;
    else if (bandRead === 'percentB') outputExpr = `((na(${upper}) or na(${lower}) or ${upper} == ${lower}) ? na : (close - ${lower}) / (${upper} - ${lower}) * 100)`;
    else outputExpr = upper;
  } else {
    outputExpr = refVar(outputStep.inputs?.input);
  }

  return {
    text: [
      '//@version=6',
      `indicator(${pineStr(name)}, overlay=${overlay ? 'true' : 'false'})`,
      ...body,
      ...plotLines,
    ].join('\n'),
    unsupported: false,
    reason: '',
    body,
    outputExpr,
  };
}

function generatePine(def, opts = {}) {
  return generatePineInternal(def, opts).text;
}

// Embeddable Pine for the strategy export: namespaced body lines plus a
// single output variable holding exactly what a strategy condition reads
// (bandRead honoured). Unsupported pipelines (SMC/zone/look-ahead/invalid)
// return an honest na stub + reason instead of an undeclared variable.
function pineEmbed(def, varPrefix = '') {
  const prefix = String(varPrefix || '').replace(/[^a-zA-Z0-9_]/g, '');
  const outVar = `${prefix}out`;
  const built = generatePineInternal(def, { varPrefix: prefix });
  if (built.unsupported) {
    return {
      unsupported: true,
      reason: built.reason,
      outputVar: outVar,
      lines: [`${outVar} = na // WARNING: ${built.reason} — exported as false in strategy Pine`],
    };
  }
  return {
    unsupported: false,
    reason: '',
    outputVar: outVar,
    lines: [...built.body, `${outVar} = ${built.outputExpr}`],
  };
}

function pineOutputVariable(def, varPrefix = '') {
  const steps = Array.isArray(def?.steps) ? def.steps : [];
  const out = steps[steps.length - 1];
  if (!out || out.type !== 'OUTPUT') return null;
  const idx = new Map(steps.map((s, i) => [s.id, i]));
  const style = out.params?.style || 'line';
  const prefix = String(varPrefix || '').replace(/[^a-zA-Z0-9_]/g, '');
  if (style === 'band') {
    const upperRef = out.inputs?.upper;
    const lowerRef = out.inputs?.lower;
    if (!upperRef || !idx.has(upperRef) || !lowerRef || !idx.has(lowerRef)) return null;
    const upper = pineSeriesVar(upperRef, idx.get(upperRef), prefix);
    const lower = pineSeriesVar(lowerRef, idx.get(lowerRef), prefix);
    const bandRead = out.params?.bandRead || 'upper';
    if (bandRead === 'lower') return lower;
    if (bandRead === 'midpoint') return `((na(${upper}) or na(${lower})) ? na : (${upper} + ${lower}) / 2)`;
    if (bandRead === 'percentB') return `((na(${upper}) or na(${lower}) or ${upper} == ${lower}) ? na : (close - ${lower}) / (${upper} - ${lower}) * 100)`;
    return upper;
  }
  const ref = out.inputs?.input;
  if (!ref || !idx.has(ref)) return null;
  return pineSeriesVar(ref, idx.get(ref), prefix);
}

module.exports = {
  BLOCK_DEFS,
  BLOCK_CATEGORIES,
  BUILTIN_INDICATORS,
  PRICE_SOURCES,
  LIMITS,
  defaultsFor,
  activeParams,
  validateSteps,
  computeIndicator,
  computeIndicatorCached,
  computeForCondition,
  attachCustomIndicators,
  generatePine,
  pineEmbed,
  pineOutputVariable,
  isCustomBlockType,
  customIdFromBlock,
  reachableStepIds,
  hasReachableLookAhead,
  stepSummaryText: (step) => {
    const def = blockDef(step?.type);
    if (!def) return step?.type || '';
    try { return def.summary ? def.summary(activeParams(step)) : def.label; } catch { return def.label; }
  },
  clearCache,
  cacheStats,
};
