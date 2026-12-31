// Indicator popup catalogue (Altrady/TV "Indicator" modal semantics).
// Pure + DOM-free; categories/descriptions derived from indicator defs.
export const INDICATOR_FAVORITES_KEY = 'scanr-indicator-favorites';
export const INDICATOR_CATEGORIES = [
  'Moving Average', 'Oscillators', 'Trend', 'Volatility', 'Volume', 'Cycle',
  'Support & Resistance', 'Pattern Recognition', 'Trend & Momentum',
  'Price Action', 'Volatility & Bands', 'Volume & Order Flow',
  'Options & Derivatives', 'Seasonality', 'Liquidity', 'Sessions', 'Comparison', 'Levels',
];
// Category/description travel on CHART_INDICATORS entries (from defs);
// kept for backwards-compatible lookups in tests.
export const INDICATOR_META = {};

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
  const [category, description] = INDICATOR_META[ind.id] || [ind.category || ind.group || 'Trend', ind.description || ind.label];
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
