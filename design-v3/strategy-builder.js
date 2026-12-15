/* ==========================================================================
   SCANR — Strategy Builder prototype logic
   Vanilla JS. No build step.
   ========================================================================== */

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const uid = () => Math.random().toString(36).slice(2, 9);

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[ch]));

const fmt = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
};

const f = (key, label, type = 'text', opts = {}) => ({ key, label, type, ...opts });
const numberField = (key, label, opts = {}) => f(key, label, 'number', opts);
const selectField = (key, label, options, opts = {}) => f(key, label, 'select', { options, ...opts });
const segmentedField = (key, label, options, opts = {}) => f(key, label, 'segmented', { options, ...opts });
const sliderField = (key, label, opts = {}) => f(key, label, 'slider', opts);

/* ==========================================================================
   Block catalog
   ========================================================================== */
const BLOCKS = {
  rsi: {
    label: 'RSI Value', category: 'Indicators', icon: 'fa-chart-line', tone: 'indigo',
    desc: 'Momentum oscillator', zones: ['conditions', 'exit'],
    defaults: { period: 14, condition: '<', value: 30 },
    fields: [
      numberField('period', 'Period', { min: 2, max: 200, step: 1, suffix: 'bars' }),
      selectField('condition', 'Condition', ['<', '>', '<=', '>=']),
      sliderField('value', 'Threshold', { min: 0, max: 100, step: 1 }),
    ],
    summary: (p) => `RSI(${p.period}) ${p.condition} ${p.value}`,
  },
  rsi_cross: {
    label: 'RSI Cross', category: 'Indicators', icon: 'fa-arrow-right-arrow-left', tone: 'indigo',
    desc: 'RSI crossing a level', zones: ['conditions', 'exit'],
    defaults: { period: 14, level: 50, direction: 'cross_above' },
    fields: [
      numberField('period', 'Period', { min: 2, max: 200, step: 1 }),
      numberField('level', 'Level', { min: 0, max: 100, step: 1 }),
      segmentedField('direction', 'Direction', [
        { value: 'cross_above', label: 'Cross above', icon: 'fa-arrow-up' },
        { value: 'cross_below', label: 'Cross below', icon: 'fa-arrow-down' },
      ]),
    ],
    summary: (p) => `RSI(${p.period}) ${p.direction === 'cross_above' ? 'crosses above' : 'crosses below'} ${p.level}`,
  },
  macd_cross: {
    label: 'MACD Cross', category: 'Indicators', icon: 'fa-wave-square', tone: 'indigo',
    desc: 'MACD line crossover', zones: ['conditions', 'exit'],
    defaults: { direction: 'bullish' },
    fields: [
      segmentedField('direction', 'Direction', [
        { value: 'bullish', label: 'Bullish', icon: 'fa-arrow-trend-up' },
        { value: 'bearish', label: 'Bearish', icon: 'fa-arrow-trend-down' },
      ]),
    ],
    summary: (p) => `MACD ${p.direction} cross`,
  },
  macd_hist: {
    label: 'MACD Histogram', category: 'Indicators', icon: 'fa-chart-column', tone: 'indigo',
    desc: 'Momentum histogram', zones: ['conditions', 'exit'],
    defaults: { condition: 'above' },
    fields: [selectField('condition', 'Histogram', ['above', 'below'])],
    summary: (p) => `MACD histogram ${p.condition} zero`,
  },
  ma_cross: {
    label: 'MA Cross', category: 'Indicators', icon: 'fa-chart-area', tone: 'indigo',
    desc: 'Fast / slow moving average', zones: ['conditions', 'exit'],
    defaults: { maType: 'EMA', fastPeriod: 12, slowPeriod: 26, direction: 'above' },
    fields: [
      selectField('maType', 'MA type', ['EMA', 'SMA']),
      numberField('fastPeriod', 'Fast period', { min: 1, max: 500, step: 1 }),
      numberField('slowPeriod', 'Slow period', { min: 1, max: 500, step: 1 }),
      segmentedField('direction', 'Fast MA is', [
        { value: 'above', label: 'Above' },
        { value: 'below', label: 'Below' },
      ]),
    ],
    summary: (p) => `${p.maType}(${p.fastPeriod}) ${p.direction} ${p.maType}(${p.slowPeriod})`,
  },
  price_ma: {
    label: 'Price vs MA', category: 'Indicators', icon: 'fa-chart-simple', tone: 'indigo',
    desc: 'Price position versus MA', zones: ['conditions', 'exit'],
    defaults: { maType: 'EMA', period: 50, direction: 'above' },
    fields: [
      selectField('maType', 'MA type', ['EMA', 'SMA']),
      numberField('period', 'Period', { min: 1, max: 500, step: 1 }),
      segmentedField('direction', 'Price is', [
        { value: 'above', label: 'Above' },
        { value: 'below', label: 'Below' },
      ]),
    ],
    summary: (p) => `Price ${p.direction} ${p.maType}(${p.period})`,
  },
  bb: {
    label: 'Bollinger Bands', category: 'Indicators', icon: 'fa-bullseye', tone: 'indigo',
    desc: 'Volatility bands', zones: ['conditions', 'exit'],
    defaults: { period: 20, condition: 'below_lower' },
    fields: [
      numberField('period', 'Period', { min: 2, max: 200, step: 1 }),
      selectField('condition', 'Price', ['above_upper', 'below_lower']),
    ],
    summary: (p) => `Price ${p.condition.replace('_', ' ')} BB(${p.period})`,
  },
  volume_spike: {
    label: 'Volume Spike', category: 'Indicators', icon: 'fa-chart-column', tone: 'cyan',
    desc: 'Unusual volume activity', zones: ['conditions', 'exit'],
    defaults: { multiplier: 2 },
    fields: [numberField('multiplier', 'Times average', { min: 1, max: 20, step: 0.5, suffix: '×' })],
    summary: (p) => `Volume ≥ ${p.multiplier}× average`,
  },
  atr: {
    label: 'ATR Value', category: 'Indicators', icon: 'fa-ruler', tone: 'indigo',
    desc: 'Average true range', zones: ['conditions', 'exit'],
    defaults: { period: 14, condition: '>', value: 0.5 },
    fields: [
      numberField('period', 'Period', { min: 1, max: 100, step: 1 }),
      selectField('condition', 'Condition', ['>', '<', '>=', '<=']),
      numberField('value', 'Value', { min: 0, max: 100000, step: 0.01 }),
    ],
    summary: (p) => `ATR(${p.period}) ${p.condition} ${p.value}`,
  },
  stochastic: {
    label: 'Stochastic', category: 'Indicators', icon: 'fa-sliders', tone: 'indigo',
    desc: 'Overbought / oversold', zones: ['conditions', 'exit'],
    defaults: { kPeriod: 14, dPeriod: 3, condition: 'k_below', value: 20 },
    fields: [
      numberField('kPeriod', 'K period', { min: 2, max: 200, step: 1 }),
      numberField('dPeriod', 'D period', { min: 1, max: 50, step: 1 }),
      selectField('condition', 'Condition', ['k_cross_above_d', 'k_cross_below_d', 'k_below', 'k_above', 'kd_both_below', 'kd_both_above']),
      sliderField('value', 'Level', { min: 0, max: 100, step: 1 }),
    ],
    summary: (p) => `Stoch(${p.kPeriod},${p.dPeriod}) ${p.condition.replace(/_/g, ' ')} ${p.value}`,
  },
  adx: {
    label: 'ADX Trend Strength', category: 'Indicators', icon: 'fa-signal', tone: 'indigo',
    desc: 'Trend strength filter', zones: ['conditions', 'exit'],
    defaults: { period: 14, condition: '>', value: 25 },
    fields: [
      numberField('period', 'Period', { min: 2, max: 200, step: 1 }),
      selectField('condition', 'Condition', ['>', '<', '>=', '<=']),
      sliderField('value', 'ADX level', { min: 0, max: 100, step: 1 }),
    ],
    summary: (p) => `ADX(${p.period}) ${p.condition} ${p.value}`,
  },
  supertrend: {
    label: 'Supertrend', category: 'Indicators', icon: 'fa-arrow-trend-up', tone: 'indigo',
    desc: 'Trend direction filter', zones: ['conditions', 'exit'],
    defaults: { period: 10, multiplier: 3, condition: 'bullish' },
    fields: [
      numberField('period', 'ATR period', { min: 1, max: 100, step: 1 }),
      numberField('multiplier', 'Multiplier', { min: 0.5, max: 10, step: 0.1 }),
      selectField('condition', 'Condition', ['bullish', 'bearish', 'flip_bullish', 'flip_bearish']),
    ],
    summary: (p) => `Supertrend(${p.period}, ${p.multiplier}) ${p.condition.replace(/_/g, ' ')}`,
  },
  vwap: {
    label: 'VWAP', category: 'Indicators', icon: 'fa-water', tone: 'cyan',
    desc: 'Volume weighted price', zones: ['conditions', 'exit'],
    defaults: { period: 20, condition: 'above' },
    fields: [
      numberField('period', 'Period', { min: 2, max: 500, step: 1 }),
      selectField('condition', 'Price', ['above', 'below', 'cross_above', 'cross_below']),
    ],
    summary: (p) => `Price ${p.condition.replace(/_/g, ' ')} VWAP(${p.period})`,
  },
  stoch_rsi: {
    label: 'Stochastic RSI', category: 'Indicators', icon: 'fa-chart-line', tone: 'indigo',
    desc: 'RSI momentum oscillator', zones: ['conditions', 'exit'],
    defaults: { rsiPeriod: 14, stochPeriod: 14, kPeriod: 3, dPeriod: 3, condition: 'k_below', value: 20 },
    fields: [
      numberField('rsiPeriod', 'RSI period', { min: 2, max: 100, step: 1 }),
      numberField('stochPeriod', 'Stoch period', { min: 2, max: 100, step: 1 }),
      numberField('kPeriod', 'K smoothing', { min: 1, max: 50, step: 1 }),
      numberField('dPeriod', 'D smoothing', { min: 1, max: 50, step: 1 }),
      selectField('condition', 'Condition', ['k_cross_above_d', 'k_cross_below_d', 'k_below', 'k_above', 'kd_both_below', 'kd_both_above']),
      sliderField('value', 'Level', { min: 0, max: 100, step: 1 }),
    ],
    summary: (p) => `StochRSI ${p.condition.replace(/_/g, ' ')} ${p.value}`,
  },
  cci: {
    label: 'CCI', category: 'Indicators', icon: 'fa-wave-square', tone: 'indigo',
    desc: 'Commodity channel index', zones: ['conditions', 'exit'],
    defaults: { period: 20, condition: 'above', value: 100 },
    fields: [
      numberField('period', 'Period', { min: 2, max: 200, step: 1 }),
      selectField('condition', 'Condition', ['above', 'below', 'cross_above', 'cross_below']),
      numberField('value', 'Level', { min: -500, max: 500, step: 1 }),
    ],
    summary: (p) => `CCI(${p.period}) ${p.condition.replace(/_/g, ' ')} ${p.value}`,
  },
  williams: {
    label: 'Williams %R', category: 'Indicators', icon: 'fa-chart-line', tone: 'indigo',
    desc: 'Momentum reversal', zones: ['conditions', 'exit'],
    defaults: { period: 14, condition: 'below', value: -80 },
    fields: [
      numberField('period', 'Period', { min: 2, max: 200, step: 1 }),
      selectField('condition', 'Condition', ['above', 'below']),
      numberField('value', 'Level', { min: -100, max: 0, step: 1 }),
    ],
    summary: (p) => `W%R(${p.period}) ${p.condition} ${p.value}`,
  },
  mfi: {
    label: 'MFI Money Flow', category: 'Indicators', icon: 'fa-money-bill-trend-up', tone: 'indigo',
    desc: 'Volume-weighted momentum', zones: ['conditions', 'exit'],
    defaults: { period: 14, condition: 'above', value: 80 },
    fields: [
      numberField('period', 'Period', { min: 2, max: 200, step: 1 }),
      selectField('condition', 'Condition', ['above', 'below']),
      sliderField('value', 'Level', { min: 0, max: 100, step: 1 }),
    ],
    summary: (p) => `MFI(${p.period}) ${p.condition} ${p.value}`,
  },
  obv: {
    label: 'OBV', category: 'Indicators', icon: 'fa-chart-column', tone: 'indigo',
    desc: 'On-balance volume', zones: ['conditions', 'exit'],
    defaults: { emaPeriod: 20, condition: 'above_ema' },
    fields: [
      numberField('emaPeriod', 'EMA period', { min: 2, max: 200, step: 1 }),
      selectField('condition', 'Condition', ['above_ema', 'below_ema', 'rising', 'falling']),
    ],
    summary: (p) => `OBV ${p.condition.replace(/_/g, ' ')}`,
  },
  psar: {
    label: 'Parabolic SAR', category: 'Indicators', icon: 'fa-bullseye', tone: 'indigo',
    desc: 'Reversal / trend filter', zones: ['conditions', 'exit'],
    defaults: { step: 0.02, max: 0.2, condition: 'bullish' },
    fields: [
      numberField('step', 'Step', { min: 0.001, max: 1, step: 0.001 }),
      numberField('max', 'Max', { min: 0.01, max: 2, step: 0.01 }),
      selectField('condition', 'Condition', ['bullish', 'bearish', 'flip_bullish', 'flip_bearish']),
    ],
    summary: (p) => `PSAR ${p.condition.replace(/_/g, ' ')}`,
  },
  trend_4h: {
    label: '4H Trend', category: 'Filters', icon: 'fa-signal', tone: 'violet',
    desc: 'Higher timeframe bias', zones: ['filters', 'conditions', 'exit'],
    defaults: { direction: 'bullish' },
    fields: [segmentedField('direction', 'Direction', [
      { value: 'bullish', label: 'Bullish' },
      { value: 'bearish', label: 'Bearish' },
      { value: 'neutral', label: 'Neutral' },
    ])],
    summary: (p) => `4H trend ${p.direction}`,
  },
  trend_mtf: {
    label: 'Trend (Multi-TF)', category: 'Filters', icon: 'fa-tower-broadcast', tone: 'violet',
    desc: 'Any timeframe trend', zones: ['filters', 'conditions', 'exit'],
    defaults: { timeframe: '1h', direction: 'bullish' },
    fields: [
      selectField('timeframe', 'Timeframe', ['15m', '30m', '1h', '2h', '4h', '1D', '1W']),
      segmentedField('direction', 'Direction', [
        { value: 'bullish', label: 'Bullish' },
        { value: 'bearish', label: 'Bearish' },
        { value: 'any', label: 'Any' },
      ]),
    ],
    summary: (p) => `${p.timeframe} trend ${p.direction}`,
  },
  trading_hours: {
    label: 'Trading Hours', category: 'Filters', icon: 'fa-clock', tone: 'violet',
    desc: 'Time-of-day filter', zones: ['filters'],
    defaults: { timezone: 'UTC', startHour: 8, endHour: 18 },
    fields: [
      selectField('timezone', 'Timezone', [
        { value: 'UTC', label: 'UTC' },
        { value: 'Asia/Karachi', label: 'Karachi · PKT' },
        { value: 'Asia/Dubai', label: 'Dubai · GST' },
        { value: 'Asia/Kolkata', label: 'Kolkata · IST' },
        { value: 'Asia/Singapore', label: 'Singapore · SGT' },
        { value: 'Asia/Tokyo', label: 'Tokyo · JST' },
        { value: 'Europe/London', label: 'London · GMT/BST' },
        { value: 'Europe/Berlin', label: 'Berlin · CET' },
        { value: 'America/New_York', label: 'New York · ET' },
        { value: 'America/Chicago', label: 'Chicago · CT' },
        { value: 'America/Los_Angeles', label: 'Los Angeles · PT' },
        { value: 'Australia/Sydney', label: 'Sydney · AET' },
      ]),
      numberField('startHour', 'Start hour', { min: 0, max: 23, step: 1, suffix: ':00' }),
      numberField('endHour', 'End hour', { min: 0, max: 23, step: 1, suffix: ':00' }),
    ],
    summary: (p) => `${p.startHour}:00–${p.endHour}:00 · ${p.timezone.split('/').pop().replace('_', ' ')}`,
  },
  day_of_week: {
    label: 'Day of Week', category: 'Filters', icon: 'fa-calendar-days', tone: 'violet',
    desc: 'Weekday filter', zones: ['filters'],
    defaults: { days: 'Mon,Tue,Wed,Thu,Fri' },
    fields: [f('days', 'Days', 'text', { placeholder: 'Mon,Tue,Wed,Thu,Fri', help: 'Comma-separated weekday names.' })],
    summary: (p) => `Days: ${p.days}`,
  },
  candle_pattern: {
    label: 'Candle Pattern', category: 'Price Action', icon: 'fa-cubes-stacked', tone: 'amber',
    desc: 'Reversal / continuation pattern', zones: ['conditions', 'exit'],
    defaults: { pattern: 'hammer' },
    fields: [selectField('pattern', 'Pattern', ['hammer', 'shooting_star', 'doji', 'bullish_engulfing', 'bearish_engulfing', 'morning_star', 'evening_star', 'pinbar'])],
    summary: (p) => `Candle: ${p.pattern.replace(/_/g, ' ')}`,
  },
  near_support: {
    label: 'Near Support', category: 'Price Action', icon: 'fa-arrow-down', tone: 'amber',
    desc: 'Price near swing low', zones: ['conditions', 'exit'],
    defaults: { pct: 1.5 },
    fields: [numberField('pct', 'Within % of support', { min: 0.1, max: 20, step: 0.1, suffix: '%' })],
    summary: (p) => `Price within ${p.pct}% of support`,
  },
  near_resistance: {
    label: 'Near Resistance', category: 'Price Action', icon: 'fa-arrow-up', tone: 'amber',
    desc: 'Price near swing high', zones: ['conditions', 'exit'],
    defaults: { pct: 1.5 },
    fields: [numberField('pct', 'Within % of resistance', { min: 0.1, max: 20, step: 0.1, suffix: '%' })],
    summary: (p) => `Price within ${p.pct}% of resistance`,
  },
  higher_high: {
    label: 'Higher High', category: 'Price Action', icon: 'fa-arrow-trend-up', tone: 'amber',
    desc: 'Bullish market structure', zones: ['conditions', 'exit'],
    defaults: {},
    fields: [],
    summary: () => 'Higher high formed',
  },
  lower_low: {
    label: 'Lower Low', category: 'Price Action', icon: 'fa-arrow-trend-down', tone: 'amber',
    desc: 'Bearish market structure', zones: ['conditions', 'exit'],
    defaults: {},
    fields: [],
    summary: () => 'Lower low formed',
  },
  enter_position: {
    label: 'Enter Position', category: 'Actions', icon: 'fa-rocket', tone: 'blue',
    desc: 'Open a long or short', zones: ['actions'],
    defaults: { direction: 'long', sizeType: 'pct_capital', sizeValue: 2, leverage: 1, slPnl: 50, tpPnl: 100 },
    fields: [
      segmentedField('direction', 'Direction', [
        { value: 'long', label: 'Long', icon: 'fa-arrow-trend-up' },
        { value: 'short', label: 'Short', icon: 'fa-arrow-trend-down' },
      ]),
      segmentedField('sizeType', 'Position size mode', [
        { value: 'pct_capital', label: '% of equity' },
        { value: 'fixed_usdt', label: 'Fixed USDT' },
      ]),
      numberField('sizeValue', 'Position size', { min: 0.01, max: 1000000, step: 0.01, suffix: '%', help: 'Margin committed to the trade. Notional = margin × leverage.' }),
      sliderField('leverage', 'Leverage', { min: 1, max: 125, step: 1, suffix: 'x' }),
      numberField('slPnl', 'Stop loss', { min: 0, max: 1000000, step: 0.01, suffix: 'USDT', help: 'USDT loss at the stop. 0 disables it.' }),
      numberField('tpPnl', 'Take profit', { min: 0, max: 1000000, step: 0.01, suffix: 'USDT', help: 'USDT profit at the target. 0 disables it.' }),
    ],
    summary: (p) => {
      const dir = p.direction === 'short' ? 'SHORT' : 'LONG';
      const size = `${fmt(p.sizeValue)}${p.sizeType === 'fixed_usdt' ? ' USDT' : '%'}`;
      const lev = Number(p.leverage) > 1 ? ` · ${p.leverage}x` : '';
      return `${dir} · ${size}${lev} · SL $${fmt(p.slPnl)} / TP $${fmt(p.tpPnl)}`;
    },
  },
  exit_position: {
    label: 'Exit Position', category: 'Actions', icon: 'fa-right-from-bracket', tone: 'amber',
    desc: 'Close the open position', zones: ['actions'],
    defaults: {},
    fields: [],
    summary: () => 'Exit the open position',
  },
  alert_only: {
    label: 'Send Alert Only', category: 'Actions', icon: 'fa-bell', tone: 'violet',
    desc: 'Notify without trading', zones: ['actions'],
    defaults: {},
    fields: [],
    summary: () => 'Alert only — no order',
  },
  tradingview_signal: {
    label: 'TradingView Signal', category: 'Actions', icon: 'fa-tower-broadcast', tone: 'violet',
    desc: 'Webhook signal trigger', zones: ['filters', 'conditions', 'actions'],
    defaults: { signal: '', direction: 'buy', maxAge: 10 },
    fields: [
      f('signal', 'Alert name', 'text', { placeholder: 'e.g. squeeze', help: 'Leave blank to accept any alert name.' }),
      selectField('direction', 'Signal', ['buy', 'sell', 'close', 'any']),
      numberField('maxAge', 'Max age', { min: 1, max: 10, step: 1, suffix: 'min' }),
    ],
    summary: (p) => `TradingView ${p.direction.toUpperCase()} signal${p.signal ? ` · ${p.signal}` : ''}`,
  },
};

const CATEGORY_ORDER = ['Indicators', 'Filters', 'Price Action', 'Actions'];

/* ==========================================================================
   State
   ========================================================================== */
const makeBlock = (type, params = {}) => ({
  id: uid(),
  type,
  params: { ...BLOCKS[type].defaults, ...params },
  operator: 'AND',
});

const newBranch = (type = 'if', label = 'Long entry') => ({
  id: uid(),
  type,
  label,
  conditions: [],
  actions: [],
});

let state = {
  filters: [
    makeBlock('trading_hours', { timezone: 'UTC', startHour: 8, endHour: 18 }),
  ],
  branches: [
    {
      id: uid(),
      type: 'if',
      label: 'Long entry',
      conditions: [
        makeBlock('rsi', { period: 14, condition: '<', value: 30 }),
        makeBlock('price_ma', { maType: 'EMA', period: 50, direction: 'above' }),
      ],
      actions: [
        makeBlock('enter_position', { direction: 'long', sizeType: 'pct_capital', sizeValue: 2, leverage: 1, slPnl: 50, tpPnl: 100 }),
      ],
    },
    {
      id: uid(),
      type: 'elseif',
      label: 'Short entry',
      conditions: [
        makeBlock('rsi', { period: 14, condition: '>', value: 70 }),
        makeBlock('price_ma', { maType: 'EMA', period: 50, direction: 'below' }),
      ],
      actions: [
        makeBlock('enter_position', { direction: 'short', sizeType: 'pct_capital', sizeValue: 2, leverage: 1, slPnl: 50, tpPnl: 100 }),
      ],
    },
  ],
  exits: [],
};

let activeCategory = 'All';
let searchTerm = '';
let collapsedGroups = new Set();
let editing = null;
let zonePickerType = null;
let pickerTarget = null;
let newBlockId = null;
let newBranchId = null;

/* ==========================================================================
   DOM references
   ========================================================================== */
const flowEl = $('#flow');
const libraryBody = $('#libraryBody');
const categoryFilter = $('#categoryFilter');
const blockSearch = $('#blockSearch');
const libraryCount = $('#libraryCount');
const saveState = $('#saveState');const strategyName = $('#strategyName');
const editModal = $('#editModal');
const editModalBody = $('#editModalBody');
const editPreview = $('#editPreview');
const zoneModal = $('#zoneModal');
const zoneOptions = $('#zoneOptions');
const pickerModal = $('#pickerModal');
const pickerList = $('#pickerList');
const pickerSearch = $('#pickerSearch');
const previewModal = $('#previewModal');
const previewBody = $('#previewBody');

/* ==========================================================================
   Utilities
   ========================================================================== */
function findEntryBlock() {
  for (const branch of state.branches) {
    const entry = branch.actions.find((block) => block.type === 'enter_position');
    if (entry) return entry;
  }
  return null;
}

function findBlock(blockId) {
  let index = state.filters.findIndex((block) => block.id === blockId);
  if (index >= 0) return { block: state.filters[index], list: state.filters, index, zone: 'filters', branchId: null };
  for (const branch of state.branches) {
    index = branch.conditions.findIndex((block) => block.id === blockId);
    if (index >= 0) return { block: branch.conditions[index], list: branch.conditions, index, zone: 'conditions', branchId: branch.id };
    index = branch.actions.findIndex((block) => block.id === blockId);
    if (index >= 0) return { block: branch.actions[index], list: branch.actions, index, zone: 'actions', branchId: branch.id };
  }
  index = state.exits.findIndex((block) => block.id === blockId);
  if (index >= 0) return { block: state.exits[index], list: state.exits, index, zone: 'exit', branchId: null };
  return null;
}

function targetList(zone, branchId) {
  if (zone === 'filters') return state.filters;
  if (zone === 'exit') return state.exits;
  const branch = state.branches.find((item) => item.id === branchId);
  if (!branch) return null;
  if (zone === 'conditions') return branch.type === 'else' ? null : branch.conditions;
  if (zone === 'actions') return branch.actions;
  return null;
}

function markDirty() {
  saveState.classList.remove('saving');
  saveState.innerHTML = '<i class="fa-solid fa-pen"></i> Unsaved changes';
}

function openModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  modal.classList.add('open');
  modal.setAttribute('aria-hidden', 'false');
  document.body.classList.add('modal-open');
}

function closeModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  modal.classList.remove('open');
  modal.setAttribute('aria-hidden', 'true');
  if (!document.querySelector('.modal-backdrop.open')) document.body.classList.remove('modal-open');
}

function showToast(message, tone = 'success') {
  const stack = $('#toastStack');
  const toast = document.createElement('div');
  toast.className = `toast${tone === 'warn' ? ' warn' : tone === 'error' ? ' error' : ''}`;
  const icon = tone === 'warn' ? 'fa-triangle-exclamation' : tone === 'error' ? 'fa-circle-xmark' : 'fa-circle-check';
  toast.innerHTML = `<i class="fa-solid ${icon}"></i><span>${escapeHtml(message)}</span>`;
  stack.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add('show'));
  setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => toast.remove(), 250);
  }, 2600);
}

/* ==========================================================================
   Library
   ========================================================================== */
function renderCategoryFilter() {
  const categories = ['All', ...CATEGORY_ORDER];
  categoryFilter.innerHTML = categories.map((category) => `
    <button type="button" class="cat-pill${activeCategory === category ? ' active' : ''}" data-category="${escapeHtml(category)}">
      ${escapeHtml(category)}
    </button>
  `).join('');
}

function renderLibrary() {
  const q = searchTerm.trim().toLowerCase();
  const entries = Object.entries(BLOCKS).filter(([, def]) => {
    const categoryMatch = activeCategory === 'All' || def.category === activeCategory;
    const searchMatch = !q || `${def.label} ${def.desc} ${def.category}`.toLowerCase().includes(q);
    return categoryMatch && searchMatch;
  });

  if (!entries.length) {
    libraryBody.innerHTML = '<div class="picker-empty">No blocks match your search.</div>';
    libraryCount.textContent = String(Object.keys(BLOCKS).length);
    return;
  }

  const grouped = new Map();
  for (const [key, def] of entries) {
    if (!grouped.has(def.category)) grouped.set(def.category, []);
    grouped.get(def.category).push([key, def]);
  }

  libraryBody.innerHTML = [...grouped.entries()].map(([category, items]) => {
    const collapsed = collapsedGroups.has(category);
    return `
      <div class="block-group${collapsed ? ' collapsed' : ''}" data-group="${escapeHtml(category)}">
        <button type="button" class="block-group-head" data-toggle-group="${escapeHtml(category)}">
          <i class="fa-solid fa-chevron-down"></i>
          <span>${escapeHtml(category)}</span>
          <em>${items.length}</em>
        </button>
        <div class="block-group-items">
          ${items.map(([key, def]) => `
            <div class="block-chip" draggable="true" tabindex="0" role="button" data-type="${key}" title="Drag ${escapeHtml(def.label)} or click to choose a zone">
              <span class="block-icon tone-${def.tone}"><i class="fa-solid ${def.icon}"></i></span>
              <span class="block-copy"><strong>${escapeHtml(def.label)}</strong><small>${escapeHtml(def.desc)}</small></span>
              <button type="button" class="block-add" data-add-type="${key}" title="Add ${escapeHtml(def.label)}"><i class="fa-solid fa-plus"></i></button>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }).join('');

  libraryCount.textContent = String(Object.keys(BLOCKS).length);
}

/* ==========================================================================
   Canvas
   ========================================================================== */
function connector() {
  return '<div class="flow-connector"></div>';
}

function renderRow(block) {
  const def = BLOCKS[block.type];
  if (!def) return '';
  const summary = def.summary(block.params);
  const isNew = block.id === newBlockId;
  return `
    <div class="rule-row${isNew ? ' new' : ''}" draggable="true" data-block-id="${block.id}" tabindex="0">
      <span class="drag-handle"><i class="fa-solid fa-grip-vertical"></i></span>
      <span class="block-icon tone-${def.tone}"><i class="fa-solid ${def.icon}"></i></span>
      <span class="rule-copy">
        <strong>${escapeHtml(def.label)}</strong>
        <small>${escapeHtml(summary)}</small>
      </span>
      <span class="row-actions">
        <button type="button" class="row-btn edit" data-edit="${block.id}" title="Edit block"><i class="fa-solid fa-pen"></i></button>
        <button type="button" class="row-btn remove" data-remove="${block.id}" title="Remove block"><i class="fa-solid fa-xmark"></i></button>
      </span>
    </div>
  `;
}

function renderEmptyDrop(zone, branchId, title, subtitle, icon) {
  return `
    <div class="drop-empty" data-drop-zone="${zone}"${branchId ? ` data-branch-id="${branchId}"` : ''}>
      <span class="drop-icon"><i class="fa-solid ${icon}"></i></span>
      <strong>${escapeHtml(title)}</strong>
      <small>${escapeHtml(subtitle)} <button type="button" data-browse-zone="${zone}"${branchId ? ` data-branch-id="${branchId}"` : ''}>browse blocks</button></small>
    </div>
  `;
}

function renderStack(blocks, zone, branchId, emptyTitle, emptySubtitle, emptyIcon) {
  if (!blocks.length) return renderEmptyDrop(zone, branchId, emptyTitle, emptySubtitle, emptyIcon);
  const rows = blocks.map((block, index) => {
    const join = index > 0
      ? `<button type="button" class="join-btn" data-join="${branchId}:${index}">${escapeHtml(block.operator || 'AND')}</button>`
      : '';
    return `${join}${renderRow(block)}`;
  }).join('');
  return `<div class="block-stack" data-drop-zone="${zone}"${branchId ? ` data-branch-id="${branchId}"` : ''}>${rows}</div>`;
}

function renderFilterCard() {
  const body = renderStack(
    state.filters, 'filters', null,
    'Drop filter blocks here', 'They run before any IF branch.', 'fa-filter',
  );
  return `
    <article class="flow-card tone-filter">
      <header class="flow-card-head">
        <div class="flow-card-title">
          <span class="flow-card-icon tone-violet"><i class="fa-solid fa-filter"></i></span>
          <div><strong>Filters</strong><small>Run before any IF branch</small></div>
        </div>
        <div class="flow-card-head-right">
          <span class="count-pill">${state.filters.length}</span>
          <button type="button" class="card-menu" data-menu="filters" title="Filter options"><i class="fa-solid fa-ellipsis"></i></button>
        </div>
      </header>
      <div class="flow-card-body">
        ${body}
        <button type="button" class="add-inline" data-add-zone="filters"><i class="fa-solid fa-plus"></i> Add filter</button>
      </div>
    </article>
  `;
}

function renderBranch(branch, index) {
  const isElse = branch.type === 'else';
  const typeLabel = branch.type === 'if' ? 'IF' : branch.type === 'elseif' ? 'ELSE IF' : 'ELSE';
  const tone = branch.type === 'if' ? 'tone-if' : branch.type === 'elseif' ? 'tone-elseif' : 'tone-else';
  const iconTone = branch.type === 'if' ? 'tone-blue' : branch.type === 'elseif' ? 'tone-amber' : 'tone-cyan';
  const conditions = isElse
    ? '<div class="info-block"><i class="fa-solid fa-circle-info"></i><span>This branch runs when none of the previous branches match.</span></div>'
    : `${renderStack(branch.conditions, 'conditions', branch.id, 'Drop condition blocks here', 'All conditions must pass for this branch.', 'fa-circle-dot')}
       <button type="button" class="add-inline" data-add-zone="conditions" data-branch-id="${branch.id}"><i class="fa-solid fa-plus"></i> Add condition</button>`;

  return `
    <article class="flow-card ${tone}${branch.id === newBranchId ? ' enter' : ''}" data-branch-card="${branch.id}">
      <header class="flow-card-head">
        <div class="flow-card-title">
          <span class="flow-card-icon ${iconTone}"><i class="fa-solid ${branch.type === 'if' ? 'fa-code-branch' : branch.type === 'elseif' ? 'fa-code-fork' : 'fa-circle-half-stroke'}"></i></span>
          <div><strong>${typeLabel}</strong><small>${escapeHtml(branch.label)} · Branch ${index + 1}</small></div>
        </div>
        <div class="flow-card-head-right">
          <span class="count-pill">${branch.conditions.length + branch.actions.length}</span>
          ${index > 0
            ? `<button type="button" class="card-menu" data-remove-branch="${branch.id}" title="Remove branch"><i class="fa-regular fa-trash-can"></i></button>`
            : `<button type="button" class="card-menu" data-menu="branch" title="Branch options"><i class="fa-solid fa-ellipsis"></i></button>`}
        </div>
      </header>
      <div class="flow-card-body">
        ${isElse ? '' : `<div class="section-label">Conditions <span class="section-hint">All must pass</span></div>${conditions}`}
        ${isElse ? conditions : ''}
        <div class="section-label then-label" style="margin-top:14px">Then</div>
        ${renderStack(branch.actions, 'actions', branch.id, 'Drop action blocks here', 'Runs when the conditions pass.', 'fa-bolt')}
        <button type="button" class="add-inline" data-add-zone="actions" data-branch-id="${branch.id}"><i class="fa-solid fa-plus"></i> Add action</button>
      </div>
    </article>
  `;
}

function renderBranchActions() {
  return `
    <div class="branch-actions">
      <button type="button" class="add-inline" data-add-branch="elseif"><i class="fa-solid fa-plus"></i> Add ELSE IF</button>
      <button type="button" class="add-inline" data-add-branch="else"><i class="fa-solid fa-plus"></i> Add ELSE</button>
      <span class="branch-spacer"></span>
      <span class="branch-note">Branches are evaluated top to bottom.</span>
    </div>
  `;
}

function renderExitCard() {
  const body = renderStack(
    state.exits, 'exit', null,
    'Drop exit condition blocks here', 'Optional — closes the open position when met.', 'fa-right-from-bracket',
  );
  return `
    <article class="flow-card tone-exit">
      <header class="flow-card-head">
        <div class="flow-card-title">
          <span class="flow-card-icon tone-amber"><i class="fa-solid fa-right-from-bracket"></i></span>
          <div><strong>Exit conditions</strong><small>Optional — closes the open position</small></div>
        </div>
        <div class="flow-card-head-right">
          <span class="count-pill">${state.exits.length}</span>
          <button type="button" class="card-menu" data-menu="exit" title="Exit options"><i class="fa-solid fa-ellipsis"></i></button>
        </div>
      </header>
      <div class="flow-card-body">
        ${body}
        <button type="button" class="add-inline" data-add-zone="exit"><i class="fa-solid fa-plus"></i> Add exit condition</button>
      </div>
    </article>
  `;
}

function renderFlow({ animateAll = false } = {}) {
  const parts = [renderFilterCard()];
  state.branches.forEach((branch, index) => {
    parts.push(connector());
    parts.push(renderBranch(branch, index));
  });
  parts.push(renderBranchActions());
  parts.push(connector());
  parts.push(renderExitCard());
  flowEl.innerHTML = parts.join('');
  if (animateAll) {
    $$('.flow-card', flowEl).forEach((card) => card.classList.add('enter'));
  }
  bindDropZones();
  newBlockId = null;
  newBranchId = null;
  updateInspector();
}

/* ==========================================================================
   Inspector
   ========================================================================== */
function updateInspector() {
  const entry = findEntryBlock();
  const hasSl = entry && Number(entry.params.slPnl) > 0;
  const hasTp = entry && Number(entry.params.tpPnl) > 0;
  const hasExit = state.exits.length > 0 || state.branches.some((branch) => branch.actions.some((action) => action.type === 'exit_position'));
  const checks = [
    { label: 'Entry action added', done: Boolean(entry) },
    { label: 'Stop loss configured', done: Boolean(hasSl) },
    { label: 'Take profit configured', done: Boolean(hasTp) },
    { label: 'Exit rule added (optional)', done: Boolean(hasExit) },
  ];
  const done = checks.filter((check) => check.done).length;
  const pct = Math.round((done / checks.length) * 100);

  $('#healthRing').style.setProperty('--pct', String(pct));
  $('#healthPct').textContent = `${pct}%`;
  $('#validationPill').textContent = `${done} / ${checks.length}`;
  $('#checklist').innerHTML = checks.map((check) => `
    <li class="${check.done ? 'done' : 'missing'}">
      <i class="fa-solid ${check.done ? 'fa-check' : 'fa-minus'}"></i>
      <span>${escapeHtml(check.label)}</span>
    </li>
  `).join('');

  const titles = {
    4: ['Ready to backtest', 'Entry, protection, and an exit rule are in place.'],
    3: ['Almost ready', 'Add the missing check to complete the strategy.'],
    2: ['Needs a little work', 'Your entry is taking shape. Add risk controls next.'],
    1: ['Getting started', 'Add a stop loss and take profit to protect the trade.'],
    0: ["Let's get started", 'Add an entry action to begin building your strategy.'],
  };
  const [healthTitle, healthText] = titles[done];
  $('#healthTitle').textContent = healthTitle;
  $('#healthText').textContent = healthText;
  $('#canvasStatusText').textContent = done === 4 ? 'All rules valid' : `${checks.length - done} check${checks.length - done === 1 ? '' : 's'} remaining`;

  if (entry) {
    const p = entry.params;
    $('#riskDirection').textContent = p.direction === 'short' ? 'Short' : 'Long';
    $('#riskMargin').textContent = `${fmt(p.sizeValue)}${p.sizeType === 'fixed_usdt' ? ' USDT' : '%'}`;
    $('#riskLeverage').textContent = `${p.leverage}x`;
    $('#riskSl').textContent = Number(p.slPnl) > 0 ? `-$${fmt(p.slPnl)}` : 'None';
    $('#riskTp').textContent = Number(p.tpPnl) > 0 ? `+$${fmt(p.tpPnl)}` : 'None';
    $('#riskRr').textContent = Number(p.slPnl) > 0 && Number(p.tpPnl) > 0
      ? `1 : ${(Number(p.tpPnl) / Number(p.slPnl)).toFixed(1)}`
      : '—';
  } else {
    ['#riskDirection', '#riskMargin', '#riskLeverage', '#riskSl', '#riskTp', '#riskRr'].forEach((selector) => {
      $(selector).textContent = '—';
    });
  }
}

/* ==========================================================================
   Drag & drop
   ========================================================================== */
function bindDropZones() {
  $$('[data-drop-zone]', flowEl).forEach((zoneEl) => {
    zoneEl.addEventListener('dragover', (event) => {
      event.preventDefault();
      event.dataTransfer.dropEffect = event.dataTransfer.types.includes('application/x-scanr-block') ? 'move' : 'copy';
      zoneEl.classList.add('drag-over');
    });
    zoneEl.addEventListener('dragleave', (event) => {
      if (!zoneEl.contains(event.relatedTarget)) zoneEl.classList.remove('drag-over');
    });
    zoneEl.addEventListener('drop', (event) => {
      event.preventDefault();
      zoneEl.classList.remove('drag-over');
      const blockId = event.dataTransfer.getData('application/x-scanr-block');
      const type = event.dataTransfer.getData('text/plain');
      const zone = zoneEl.dataset.dropZone;
      const branchId = zoneEl.dataset.branchId || null;
      if (blockId) moveBlock(blockId, zone, branchId);
      else if (type) addBlock(type, zone, branchId);
    });
  });
}

/* ==========================================================================
   Mutations
   ========================================================================== */
function addBlock(type, zone, branchId = null) {
  const def = BLOCKS[type];
  if (!def) return;
  if (!def.zones.includes(zone)) {
    showToast(`${def.label} can't go there.`, 'warn');
    return;
  }
  const list = targetList(zone, branchId);
  if (!list) {
    showToast('That destination is not available.', 'warn');
    return;
  }
  const block = makeBlock(type);
  list.push(block);
  newBlockId = block.id;
  renderFlow();
  markDirty();
  showToast(`${def.label} added`);
  requestAnimationFrame(() => {
    const row = document.querySelector(`[data-block-id="${block.id}"]`);
    row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
}

function moveBlock(blockId, zone, branchId = null) {
  const found = findBlock(blockId);
  if (!found) return;
  const def = BLOCKS[found.block.type];
  if (!def.zones.includes(zone)) {
    showToast(`${def.label} can't go there.`, 'warn');
    return;
  }
  const list = targetList(zone, branchId);
  if (!list) return;
  found.list.splice(found.index, 1);
  list.push(found.block);
  renderFlow();
  markDirty();
  showToast(`${def.label} moved`);
}

function removeBlock(blockId) {
  const found = findBlock(blockId);
  if (!found) return;
  const row = document.querySelector(`[data-block-id="${blockId}"]`);
  row?.classList.add('removing');
  setTimeout(() => {
    found.list.splice(found.index, 1);
    renderFlow();
    markDirty();
    showToast(`${BLOCKS[found.block.type].label} removed`, 'warn');
  }, 160);
}

function toggleOperator(branchId, index) {
  const branch = state.branches.find((item) => item.id === branchId);
  const block = branch?.conditions[index];
  if (!block) return;
  block.operator = block.operator === 'OR' ? 'AND' : 'OR';
  renderFlow();
  markDirty();
}

function addBranch(type) {
  if (type === 'else' && state.branches.some((branch) => branch.type === 'else')) {
    showToast('An ELSE branch already exists.', 'warn');
    return;
  }
  const branch = newBranch(type, type === 'else' ? 'Fallback' : 'Short entry');
  newBranchId = branch.id;
  if (type === 'else') {
    state.branches.push(branch);
  } else {
    const elseIndex = state.branches.findIndex((item) => item.type === 'else');
    if (elseIndex >= 0) state.branches.splice(elseIndex, 0, branch);
    else state.branches.push(branch);
  }
  renderFlow();
  markDirty();
  showToast(type === 'else' ? 'ELSE branch added' : 'ELSE IF branch added');
}

function removeBranch(branchId) {
  if (state.branches.length <= 1) {
    showToast('Keep at least one IF branch.', 'warn');
    return;
  }
  const index = state.branches.findIndex((branch) => branch.id === branchId);
  if (index < 0) return;
  state.branches.splice(index, 1);
  renderFlow();
  markDirty();
  showToast('Branch removed', 'warn');
}

/* ==========================================================================
   Zone picker / block picker
   ========================================================================== */
function openZonePicker(type) {
  zonePickerType = type;
  const def = BLOCKS[type];
  if (!def) return;
  const options = [];

  if (def.zones.includes('filters')) {
    options.push({
      zone: 'filters', branchId: null, title: 'Filters', desc: 'Run before any IF branch', icon: 'fa-filter', tone: 'violet', count: state.filters.length,
    });
  }

  state.branches.forEach((branch, index) => {
    const label = branch.type === 'if' ? 'IF' : branch.type === 'elseif' ? 'ELSE IF' : 'ELSE';
    if (branch.type !== 'else' && def.zones.includes('conditions')) {
      options.push({
        zone: 'conditions', branchId: branch.id, title: `${label} ${index + 1} — Conditions`, desc: 'Must be true for this branch', icon: 'fa-circle-dot', tone: branch.type === 'if' ? 'blue' : 'amber', count: branch.conditions.length,
      });
    }
    if (def.zones.includes('actions')) {
      options.push({
        zone: 'actions', branchId: branch.id, title: `${label} ${index + 1} — THEN`, desc: 'Runs when the conditions pass', icon: 'fa-bolt', tone: 'blue', count: branch.actions.length,
      });
    }
  });

  if (def.zones.includes('exit')) {
    options.push({
      zone: 'exit', branchId: null, title: 'Exit conditions', desc: 'Optional — closes the open position', icon: 'fa-right-from-bracket', tone: 'amber', count: state.exits.length,
    });
  }

  $('#zoneModalTitle').textContent = `Where should “${def.label}” go?`;
  zoneOptions.innerHTML = options.length ? options.map((option) => `
    <button type="button" class="zone-option" data-zone="${option.zone}"${option.branchId ? ` data-branch-id="${option.branchId}"` : ''}>
      <span class="zone-option-icon tone-${option.tone}"><i class="fa-solid ${option.icon}"></i></span>
      <span>
        <strong>${escapeHtml(option.title)}</strong>
        <small>${escapeHtml(option.desc)}</small>
        <em>${option.count} block${option.count === 1 ? '' : 's'}</em>
      </span>
    </button>
  `).join('') : '<div class="picker-empty">This block cannot be placed yet.</div>';
  openModal('zoneModal');
}

function openBlockPicker(zone, branchId = null) {
  pickerTarget = { zone, branchId };
  const labels = { filters: 'filter', conditions: 'condition', actions: 'action', exit: 'exit condition' };
  $('#pickerTitle').textContent = `Add a ${labels[zone] || 'block'}`;
  pickerSearch.value = '';
  renderPickerList();
  openModal('pickerModal');
  setTimeout(() => pickerSearch.focus(), 80);
}

function renderPickerList() {
  if (!pickerTarget) return;
  const q = pickerSearch.value.trim().toLowerCase();
  const entries = Object.entries(BLOCKS).filter(([, def]) => {
    const zoneMatch = def.zones.includes(pickerTarget.zone);
    const searchMatch = !q || `${def.label} ${def.desc} ${def.category}`.toLowerCase().includes(q);
    return zoneMatch && searchMatch;
  });
  pickerList.innerHTML = entries.length ? entries.map(([key, def]) => `
    <button type="button" class="picker-item" data-pick="${key}">
      <span class="block-icon tone-${def.tone}"><i class="fa-solid ${def.icon}"></i></span>
      <span class="block-copy"><strong>${escapeHtml(def.label)}</strong><small>${escapeHtml(def.desc)}</small></span>
      <i class="fa-solid fa-plus"></i>
    </button>
  `).join('') : '<div class="picker-empty">No compatible blocks found.</div>';
}

/* ==========================================================================
   Edit modal
   ========================================================================== */
function optionValue(option) {
  return typeof option === 'object' ? option.value : option;
}

function optionLabel(option) {
  return typeof option === 'object' ? option.label : option;
}

function fieldValueLabel(field, value) {
  if (field.type === 'segmented') {
    const option = field.options.find((item) => optionValue(item) === value);
    return option ? optionLabel(option) : value;
  }
  if (field.type === 'select') {
    const option = field.options.find((item) => optionValue(item) === value);
    return option ? optionLabel(option) : value;
  }
  return `${value}${field.suffix ? ` ${field.suffix}` : ''}`;
}

function renderEditFields(def, params) {
  if (!def.fields?.length) {
    return '<div class="info-block"><i class="fa-solid fa-circle-info"></i><span>This block has no settings. It is used as a structural marker.</span></div>';
  }

  return `<div class="form-grid">${def.fields.map((field, index) => {
    const value = params[field.key] ?? '';
    const style = `style="--i:${index}"`;
    const full = field.full ? ' full' : '';
    if (field.type === 'info') {
      return `<div class="field full" ${style}><div class="info-block"><i class="fa-solid fa-circle-info"></i><span>${escapeHtml(field.help || '')}</span></div></div>`;
    }
    if (field.type === 'segmented') {
      return `
        <div class="field${full}" ${style}>
          <label>${escapeHtml(field.label)}</label>
          <div class="segmented" data-field="${field.key}" data-type="segmented">
            ${field.options.map((option) => {
              const val = optionValue(option);
              const active = String(value) === String(val);
              return `<button type="button" class="${active ? 'active' : ''}" data-value="${escapeHtml(val)}">
                ${option.icon ? `<i class="fa-solid ${option.icon}"></i>` : ''}${escapeHtml(optionLabel(option))}
              </button>`;
            }).join('')}
          </div>
          ${field.help ? `<div class="field-help">${escapeHtml(field.help)}</div>` : ''}
        </div>
      `;
    }
    if (field.type === 'select') {
      return `
        <div class="field${full}" ${style}>
          <label>${escapeHtml(field.label)}</label>
          <div class="select-wrap">
            <select data-field="${field.key}" data-type="select">
              ${field.options.map((option) => {
                const val = optionValue(option);
                return `<option value="${escapeHtml(val)}"${String(value) === String(val) ? ' selected' : ''}>${escapeHtml(optionLabel(option))}</option>`;
              }).join('')}
            </select>
          </div>
          ${field.help ? `<div class="field-help">${escapeHtml(field.help)}</div>` : ''}
        </div>
      `;
    }
    if (field.type === 'slider') {
      const min = field.min ?? 0;
      const max = field.max ?? 100;
      const step = field.step ?? 1;
      const pct = max > min ? ((Number(value) - min) / (max - min)) * 100 : 0;
      return `
        <div class="field${full}" ${style}>
          <label>${escapeHtml(field.label)}</label>
          <div class="slider-row">
            <input type="range" data-field="${field.key}" data-type="slider" data-suffix="${escapeHtml(field.suffix || '')}" min="${min}" max="${max}" step="${step}" value="${value}" style="--fill:${pct}%" />
            <span class="slider-value" data-value-for="${field.key}">${escapeHtml(value)}${field.suffix || ''}</span>
          </div>
          ${field.help ? `<div class="field-help">${escapeHtml(field.help)}</div>` : ''}
        </div>
      `;
    }
    if (field.type === 'number') {
      return `
        <div class="field${full}" ${style}>
          <label>${escapeHtml(field.label)}</label>
          <div class="input-wrap${field.suffix ? ' has-suffix' : ''}">
            <input type="number" data-field="${field.key}" data-type="number" min="${field.min ?? ''}" max="${field.max ?? ''}" step="${field.step ?? 'any'}" value="${escapeHtml(value)}" />
            ${field.suffix ? `<span class="input-suffix" data-suffix-for="${field.key}">${escapeHtml(field.suffix)}</span>` : ''}
          </div>
          ${field.help ? `<div class="field-help">${escapeHtml(field.help)}</div>` : ''}
        </div>
      `;
    }
    return `
      <div class="field${full}" ${style}>
        <label>${escapeHtml(field.label)}</label>
        <input type="text" data-field="${field.key}" data-type="text" value="${escapeHtml(value)}" placeholder="${escapeHtml(field.placeholder || '')}" />
        ${field.help ? `<div class="field-help">${escapeHtml(field.help)}</div>` : ''}
      </div>
    `;
  }).join('')}</div>`;
}

function readDraftParams() {
  const params = {};
  $$('[data-field]', editModalBody).forEach((el) => {
    const key = el.dataset.field;
    if (el.dataset.type === 'segmented') {
      const active = el.querySelector('button.active');
      params[key] = active?.dataset.value;
    } else if (el.type === 'checkbox') {
      params[key] = el.checked;
    } else if (el.type === 'range' || el.type === 'number') {
      params[key] = Number(el.value);
    } else {
      params[key] = el.value;
    }
  });
  return params;
}

function updateEditPreview() {
  if (!editing) return;
  const def = editing.def;
  const params = readDraftParams();
  const summary = def.summary(params);

  if (def.label === 'Enter Position') {
    const sizeSuffix = editModalBody.querySelector('[data-suffix-for="sizeValue"]');
    if (sizeSuffix) sizeSuffix.textContent = params.sizeType === 'fixed_usdt' ? 'USDT' : '%';
    const pct = params.sizeType === 'fixed_usdt' ? `${fmt(params.sizeValue)} USDT` : `${fmt(params.sizeValue)}% of equity`;
    const notional = params.sizeType === 'fixed_usdt'
      ? `${fmt(Number(params.sizeValue) * Number(params.leverage))} USDT`
      : `${fmt(params.sizeValue)}% × equity × ${params.leverage}x`;
    editPreview.innerHTML = `
      <div class="preview-label"><i class="fa-solid fa-wand-magic-sparkles"></i> Live preview</div>
      <div class="preview-rule"><span class="preview-chip">${escapeHtml(def.label)}</span><strong>${escapeHtml(summary)}</strong></div>
      <div class="preview-stats">
        <div><span>Margin</span><strong>${pct}</strong></div>
        <div><span>Notional</span><strong>${notional}</strong></div>
        <div><span>Stop loss</span><strong>${Number(params.slPnl) > 0 ? `-$${fmt(params.slPnl)}` : 'None'}</strong></div>
        <div><span>Take profit</span><strong>${Number(params.tpPnl) > 0 ? `+$${fmt(params.tpPnl)}` : 'None'}</strong></div>
      </div>
    `;
    return;
  }

  const stats = (def.fields || [])
    .filter((field) => field.type !== 'info')
    .slice(0, 3)
    .map((field) => `<div><span>${escapeHtml(field.label)}</span><strong>${escapeHtml(fieldValueLabel(field, params[field.key]))}</strong></div>`)
    .join('');

  editPreview.innerHTML = `
    <div class="preview-label"><i class="fa-solid fa-wand-magic-sparkles"></i> Live preview</div>
    <div class="preview-rule"><span class="preview-chip">${escapeHtml(def.label)}</span><strong>${escapeHtml(summary)}</strong></div>
    ${stats ? `<div class="preview-stats">${stats}</div>` : ''}
  `;
}

function openEdit(blockId) {
  const found = findBlock(blockId);
  if (!found) return;
  const def = BLOCKS[found.block.type];
  editing = { ...found, def };
  $('#editModalIcon').className = `modal-icon tone-${def.tone}`;
  $('#editModalIcon').innerHTML = `<i class="fa-solid ${def.icon}"></i>`;
  $('#editModalCategory').textContent = def.category.toUpperCase();
  $('#editModalTitle').textContent = def.label;
  editModalBody.innerHTML = renderEditFields(def, found.block.params);
  updateEditPreview();
  openModal('editModal');
  setTimeout(() => editModalBody.querySelector('input, select, button')?.focus(), 80);
}

function applyEdit() {
  if (!editing) return;
  const params = readDraftParams();
  editing.block.params = { ...editing.block.params, ...params };
  const label = editing.def.label;
  editing = null;
  closeModal('editModal');
  renderFlow();
  markDirty();
  showToast(`${label} updated`);
}

function deleteEditingBlock() {
  if (!editing) return;
  const blockId = editing.block.id;
  const label = editing.def.label;
  editing = null;
  closeModal('editModal');
  const found = findBlock(blockId);
  if (!found) return;
  found.list.splice(found.index, 1);
  renderFlow();
  markDirty();
  showToast(`${label} removed`, 'warn');
}

/* ==========================================================================
   Preview modal
   ========================================================================== */
function blockSummary(block) {
  return BLOCKS[block.type]?.summary(block.params) || block.type;
}

function branchConditionText(branch) {
  if (!branch.conditions.length) return 'No conditions yet';
  return branch.conditions.map((block, index) => {
    const prefix = index === 0 ? '' : ` ${block.operator || 'AND'} `;
    return `${prefix}${blockSummary(block)}`;
  }).join('');
}

function branchActionText(branch) {
  if (!branch.actions.length) return 'No actions yet';
  return branch.actions.map((block) => blockSummary(block)).join(' · ');
}

function openPreview() {
  const filterText = state.filters.length
    ? state.filters.map((block) => blockSummary(block)).join(' · ')
    : 'No filters — all market conditions are allowed.';
  const branches = state.branches.map((branch, index) => {
    const label = branch.type === 'if' ? 'IF' : branch.type === 'elseif' ? 'ELSE IF' : 'ELSE';
    return `
      <div class="preview-section">
        <div class="preview-section-head"><i class="fa-solid fa-code-branch"></i> ${label} ${index + 1} · ${escapeHtml(branch.label)}</div>
        <p><strong>When:</strong> ${escapeHtml(branchConditionText(branch))}</p>
        <p style="margin-top:5px"><strong>Then:</strong> ${escapeHtml(branchActionText(branch))}</p>
      </div>
    `;
  }).join('');
  const exitText = state.exits.length
    ? state.exits.map((block) => blockSummary(block)).join(' · ')
    : 'No exit conditions.';

  previewBody.innerHTML = `
    <div class="preview-strategy">
      <div class="preview-section">
        <div class="preview-section-head"><i class="fa-solid fa-filter"></i> Filters</div>
        <p>${escapeHtml(filterText)}</p>
      </div>
      ${branches}
      <div class="preview-section">
        <div class="preview-section-head"><i class="fa-solid fa-right-from-bracket"></i> Exit conditions</div>
        <p>${escapeHtml(exitText)}</p>
      </div>
    </div>
  `;
  openModal('previewModal');
}

/* ==========================================================================
   Save / reset
   ========================================================================== */
function saveStrategy() {
  saveState.classList.add('saving');
  saveState.innerHTML = '<i class="fa-solid fa-circle-notch spin"></i> Saving…';
  setTimeout(() => {
    saveState.classList.remove('saving');
    saveState.innerHTML = '<i class="fa-solid fa-cloud-check"></i> Saved';
    showToast('Strategy saved');
  }, 800);
}

function resetCanvas({ name = 'Untitled Strategy', toast = 'New strategy started' } = {}) {
  state = {
    filters: [],
    branches: [{ ...newBranch('if', 'Long entry') }],
    exits: [],
  };
  strategyName.value = name;
  newBlockId = null;
  newBranchId = null;
  renderFlow({ animateAll: true });
  markDirty();
  showToast(toast, 'warn');
}

/* ==========================================================================
   Event bindings
   ========================================================================== */
function bindEvents() {
  // Library category pills
  categoryFilter.addEventListener('click', (event) => {
    const button = event.target.closest('[data-category]');
    if (!button) return;
    activeCategory = button.dataset.category;
    renderCategoryFilter();
    renderLibrary();
  });

  // Library search
  blockSearch.addEventListener('input', () => {
    searchTerm = blockSearch.value;
    renderLibrary();
  });

  // Library groups / chips / add
  libraryBody.addEventListener('click', (event) => {
    const group = event.target.closest('[data-toggle-group]');
    if (group) {
      const category = group.dataset.toggleGroup;
      if (collapsedGroups.has(category)) collapsedGroups.delete(category);
      else collapsedGroups.add(category);
      renderLibrary();
      return;
    }
    const add = event.target.closest('[data-add-type]');
    if (add) {
      event.stopPropagation();
      openZonePicker(add.dataset.addType);
      return;
    }
    const chip = event.target.closest('[data-type]');
    if (chip) openZonePicker(chip.dataset.type);
  });

  // Library drag
  libraryBody.addEventListener('dragstart', (event) => {
    const chip = event.target.closest('.block-chip');
    if (!chip) return;
    event.dataTransfer.setData('text/plain', chip.dataset.type);
    event.dataTransfer.effectAllowed = 'copy';
    chip.classList.add('dragging');
  });
  libraryBody.addEventListener('dragend', (event) => {
    event.target.closest('.block-chip')?.classList.remove('dragging');
  });

  // Keyboard support for the library
  libraryBody.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const chip = event.target.closest('.block-chip');
    if (!chip) return;
    event.preventDefault();
    openZonePicker(chip.dataset.type);
  });

  // Canvas click delegation
  flowEl.addEventListener('click', (event) => {
    const edit = event.target.closest('[data-edit]');
    if (edit) {
      event.stopPropagation();
      openEdit(edit.dataset.edit);
      return;
    }
    const remove = event.target.closest('[data-remove]');
    if (remove) {
      event.stopPropagation();
      removeBlock(remove.dataset.remove);
      return;
    }
    const join = event.target.closest('[data-join]');
    if (join) {
      event.stopPropagation();
      const [branchId, index] = join.dataset.join.split(':');
      toggleOperator(branchId, Number(index));
      return;
    }
    const addZone = event.target.closest('[data-add-zone]');
    if (addZone) {
      event.stopPropagation();
      openBlockPicker(addZone.dataset.addZone, addZone.dataset.branchId || null);
      return;
    }
    const browse = event.target.closest('[data-browse-zone]');
    if (browse) {
      event.stopPropagation();
      openBlockPicker(browse.dataset.browseZone, browse.dataset.branchId || null);
      return;
    }
    const addBranchBtn = event.target.closest('[data-add-branch]');
    if (addBranchBtn) {
      event.stopPropagation();
      addBranch(addBranchBtn.dataset.addBranch);
      return;
    }
    const removeBranchBtn = event.target.closest('[data-remove-branch]');
    if (removeBranchBtn) {
      event.stopPropagation();
      removeBranch(removeBranchBtn.dataset.removeBranch);
      return;
    }
    const menu = event.target.closest('[data-menu]');
    if (menu) {
      event.stopPropagation();
      showToast('Branch options are coming next.', 'warn');
      return;
    }
    const row = event.target.closest('[data-block-id]');
    if (row) openEdit(row.dataset.blockId);
  });

  // Canvas row drag
  flowEl.addEventListener('dragstart', (event) => {
    const row = event.target.closest('[data-block-id]');
    if (!row) return;
    event.dataTransfer.setData('application/x-scanr-block', row.dataset.blockId);
    event.dataTransfer.effectAllowed = 'move';
    row.classList.add('dragging');
  });
  flowEl.addEventListener('dragend', (event) => {
    event.target.closest('[data-block-id]')?.classList.remove('dragging');
    $$('[data-drop-zone]', flowEl).forEach((zone) => zone.classList.remove('drag-over'));
  });

  // Keyboard support for canvas rows
  flowEl.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const row = event.target.closest('[data-block-id]');
    if (!row) return;
    event.preventDefault();
    openEdit(row.dataset.blockId);
  });

  // Zone modal
  zoneOptions.addEventListener('click', (event) => {
    const option = event.target.closest('[data-zone]');
    if (!option || !zonePickerType) return;
    const type = zonePickerType;
    zonePickerType = null;
    closeModal('zoneModal');
    addBlock(type, option.dataset.zone, option.dataset.branchId || null);
  });

  // Picker modal
  pickerSearch.addEventListener('input', renderPickerList);
  pickerList.addEventListener('click', (event) => {
    const item = event.target.closest('[data-pick]');
    if (!item || !pickerTarget) return;
    const type = item.dataset.pick;
    const target = pickerTarget;
    pickerTarget = null;
    closeModal('pickerModal');
    addBlock(type, target.zone, target.branchId);
  });

  // Edit modal fields
  editModalBody.addEventListener('click', (event) => {
    const button = event.target.closest('.segmented button');
    if (!button) return;
    const group = button.closest('.segmented');
    group.querySelectorAll('button').forEach((item) => item.classList.toggle('active', item === button));
    updateEditPreview();
  });
  editModalBody.addEventListener('input', (event) => {
    const range = event.target.closest('input[type="range"]');
    if (range) {
      const min = Number(range.min);
      const max = Number(range.max);
      const pct = max > min ? ((Number(range.value) - min) / (max - min)) * 100 : 0;
      range.style.setProperty('--fill', `${pct}%`);
      const valueEl = editModalBody.querySelector(`[data-value-for="${range.dataset.field}"]`);
      if (valueEl) valueEl.textContent = `${range.value}${range.dataset.suffix || ''}`;
    }
    updateEditPreview();
  });
  editModalBody.addEventListener('change', updateEditPreview);

  $('#applyEditBtn').addEventListener('click', applyEdit);
  $('#deleteBlockBtn').addEventListener('click', deleteEditingBlock);

  // Modal close buttons / backdrop
  document.addEventListener('click', (event) => {
    const close = event.target.closest('[data-close]');
    if (close) closeModal(close.dataset.close);
    if (event.target.classList.contains('modal-backdrop')) closeModal(event.target.id);
  });

  // Global keyboard
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      $$('.modal-backdrop.open').forEach((modal) => closeModal(modal.id));
    }
    if (event.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) {
      event.preventDefault();
      blockSearch.focus();
    }
  });

  // Topbar actions
  $('#saveBtn').addEventListener('click', saveStrategy);
  $('#newStrategy').addEventListener('click', () => resetCanvas());
  $('#previewStrategy').addEventListener('click', openPreview);
  $('#backtestBtn').addEventListener('click', () => showToast('Backtest workspace would open with this strategy.'));
  $('#pineBtn').addEventListener('click', () => showToast('Pine Script export preview is coming next.', 'warn'));
  $('#backBtn').addEventListener('click', () => showToast('Back to strategies.', 'warn'));

  // Canvas tools
  $('#fitBtn').addEventListener('click', () => {
    $('#canvas').scrollTo({ top: 0, behavior: 'smooth' });
    showToast('View fitted');
  });
  $('#autoLayoutBtn').addEventListener('click', () => {
    renderFlow({ animateAll: true });
    showToast('Layout optimized');
  });
  $('#clearBtn').addEventListener('click', () => resetCanvas({ name: 'Untitled Strategy', toast: 'Canvas cleared' }));

  // Strategy name edit
  $('.name-edit').addEventListener('click', () => strategyName.focus());
  strategyName.addEventListener('input', markDirty);
  $('#switchStrategy')?.addEventListener('change', (event) => {
    strategyName.value = event.target.value;
    showToast(`Switched to ${event.target.value}`, 'warn');
  });
}

/* ==========================================================================
   Init
   ========================================================================== */
renderCategoryFilter();
renderLibrary();
renderFlow({ animateAll: true });
bindEvents();
