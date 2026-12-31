// Indicator popup catalogue (Altrady/TV "Indicator" modal semantics).
//
// Pure + DOM-free so backend/test/chart-ui-part2.test.js can pin the
// catalogue: every built-in chart indicator (which together cover every
// Strategy Builder INDICATORS block) mapped into Altrady's category names,
// custom Indicator Builder indicators under "Scripts", favourites and
// search. ScanrChart.jsx renders this; selecting a row toggles the id in
// the existing activeIndicators machinery (custom ids are `custom:<_id>`).

export const INDICATOR_FAVORITES_KEY = 'scanr-indicator-favorites';

// Altrady left-nav order (live catalog). Only categories that actually
// contain Scanr indicators are shown, in this order; Favorites / Scripts /
// Scanr (Altrady's own-brand slot) always show.
export const INDICATOR_CATEGORIES = [
  'Moving Average', 'Oscillators', 'Trend', 'Volatility', 'Volume', 'Cycle',
  'Support & Resistance', 'Pattern Recognition', 'Trend & Momentum',
  'Price Action', 'Volatility & Bands', 'Volume & Order Flow',
  'Options & Derivatives', 'Seasonality', 'Liquidity',
];

// id -> Altrady category + one-line description (second row line).
export const INDICATOR_META = {
  ema20: ['Moving Average', 'Exponential moving average of close, 20 bars'],
  ema50: ['Moving Average', 'Exponential moving average of close, 50 bars'],
  ema200: ['Moving Average', 'Exponential moving average of close, 200 bars'],
  sma20: ['Moving Average', 'Simple moving average of close, 20 bars'],
  sma50: ['Moving Average', 'Simple moving average of close, 50 bars'],
  bb: ['Volatility & Bands', 'Bollinger Bands: 20-bar mean ± 2 standard deviations'],
  donchian: ['Support & Resistance', 'Donchian Channels: highest high / lowest low of 20 bars'],
  vwap: ['Volume & Order Flow', 'Volume-weighted average price, rolling 20 bars'],
  supertrend: ['Trend', 'Supertrend trailing stop from ATR (10, 3)'],
  ichimoku: ['Trend', 'Ichimoku Cloud: Tenkan, Kijun and Senkou spans (9, 26, 52)'],
  psar: ['Trend', 'Parabolic SAR trailing dots (0.02, 0.2)'],
  rsi: ['Oscillators', 'Relative Strength Index, 14 bars'],
  macd: ['Trend & Momentum', 'MACD line, signal and histogram (12, 26, 9)'],
  stoch: ['Oscillators', 'Stochastic %K / %D (14, 3)'],
  stochrsi: ['Oscillators', 'Stochastic RSI %K / %D (14, 14, 3, 3)'],
  adx: ['Trend & Momentum', 'Average Directional Index with +DI / -DI, 14 bars'],
  dmi: ['Trend & Momentum', 'Directional Movement Index +DI / -DI, 14 bars'],
  atr: ['Volatility', 'Average True Range, 14 bars'],
  cci: ['Oscillators', 'Commodity Channel Index, 20 bars'],
  willr: ['Oscillators', 'Williams %R momentum oscillator, 14 bars'],
  mfi: ['Volume & Order Flow', 'Money Flow Index: volume-weighted RSI, 14 bars'],
  obv: ['Volume & Order Flow', 'On-Balance Volume with 20-bar EMA'],
  volratio: ['Volume', 'Volume versus its 20-bar average'],
  volume: ['Volume', 'Traded volume per bar'],
};

// Strategy Builder INDICATORS block -> chart indicator id(s) that plot it.
// The popup must list every strategy-builder indicator type; variants
// (EMA/SMA lengths, RSI value/cross) share one plotted series.
export const STRATEGY_INDICATOR_COVERAGE = {
  RSI: ['rsi'], RSI_CROSS: ['rsi'],
  MACD_CROSS: ['macd'], MACD_HIST: ['macd'],
  EMA_CROSS: ['ema20', 'ema50', 'ema200', 'sma20', 'sma50'],
  PRICE_EMA: ['ema20', 'ema50', 'ema200', 'sma20', 'sma50'],
  BB: ['bb'], DONCHIAN: ['donchian'], VOLUME_SPIKE: ['volratio', 'volume'],
  ATR: ['atr'], STOCHASTIC: ['stoch'], ADX: ['adx'], DMI: ['dmi'],
  SUPERTREND: ['supertrend'], ICHIMOKU: ['ichimoku'], VWAP: ['vwap'],
  STOCH_RSI: ['stochrsi'], CCI: ['cci'], WILLIAMS_R: ['willr'],
  MFI: ['mfi'], OBV: ['obv'], PSAR: ['psar'],
};

export function indicatorRowForBuiltin(ind) {
  const [category, description] = INDICATOR_META[ind.id] || ['Trend', ind.label];
  return {
    id: ind.id, label: ind.label, description, category,
    color: ind.color || '#2962FF', kind: 'builtin',
  };
}

export function indicatorRowForCustom(ind, label) {
  return {
    id: `custom:${ind._id}`,
    label: label || ind.output?.label || ind.name || 'Custom indicator',
    description: ind.description || 'Custom indicator from the Indicator Builder',
    category: 'Scripts',
    color: ind.output?.color || '#2b7fff', kind: 'custom',
  };
}

// All rows: every built-in first (catalogue order), then custom scripts.
export function buildIndicatorRows({ builtins = [], customIndicators = [], customLabel = null } = {}) {
  return [
    ...builtins.map(indicatorRowForBuiltin),
    ...customIndicators.map((ind) => indicatorRowForCustom(ind, customLabel ? customLabel(ind) : null)),
  ];
}

// Left nav entries with counts. `id` is the filter key used by
// filterIndicatorRows: 'favorites' | 'scripts' | 'scanr' | category name.
export function indicatorNav(rows, favorites = []) {
  const favSet = new Set(favorites);
  const nav = [
    { id: 'favorites', label: 'Favorites', count: rows.filter((r) => favSet.has(r.id)).length },
    { id: 'scripts', label: 'Scripts', count: rows.filter((r) => r.kind === 'custom').length },
    { id: 'scanr', label: 'Scanr', count: rows.filter((r) => r.kind === 'builtin').length },
  ];
  for (const category of INDICATOR_CATEGORIES) {
    const count = rows.filter((r) => r.category === category).length;
    if (count) nav.push({ id: category, label: category, count, category: true });
  }
  return nav;
}

export function matchesIndicatorQuery(row, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  return [row.label, row.description, row.category, row.id]
    .some((v) => String(v || '').toLowerCase().includes(q));
}

// Search filters across ALL rows (nav hides while searching, per catalog);
// otherwise the selected nav entry scopes the list.
export function filterIndicatorRows(rows, { query = '', navId = 'Moving Average', favorites = [] } = {}) {
  if (String(query || '').trim()) return rows.filter((r) => matchesIndicatorQuery(r, query));
  if (navId === 'favorites') {
    const favSet = new Set(favorites);
    return rows.filter((r) => favSet.has(r.id));
  }
  if (navId === 'scripts') return rows.filter((r) => r.kind === 'custom');
  if (navId === 'scanr') return rows.filter((r) => r.kind === 'builtin');
  return rows.filter((r) => r.category === navId);
}

export function normalizeIndicatorFavorites(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((id) => typeof id === 'string' && id).map((id) => id.slice(0, 80)))].slice(0, 100);
}

export function toggleIndicatorFavorite(favorites, id) {
  const list = normalizeIndicatorFavorites(favorites);
  return list.includes(id) ? list.filter((v) => v !== id) : [...list, id];
}

// Favourites persist in localStorage (and ride along in chart prefs).
// Storage is injectable for tests; corrupt/unavailable storage reads empty.
export function loadIndicatorFavorites(storage) {
  try {
    const raw = storage?.getItem(INDICATOR_FAVORITES_KEY);
    return normalizeIndicatorFavorites(raw ? JSON.parse(raw) : []);
  } catch { return []; }
}

export function saveIndicatorFavorites(storage, favorites) {
  const list = normalizeIndicatorFavorites(favorites);
  try { storage?.setItem(INDICATOR_FAVORITES_KEY, JSON.stringify(list)); } catch { /* storage unavailable */ }
  return list;
}
