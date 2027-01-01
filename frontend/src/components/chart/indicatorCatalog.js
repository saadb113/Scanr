// Indicator popup catalogue (Altrady/TV "Indicator" modal semantics).
// Pure + DOM-free; categories/descriptions derived from indicator defs.
export const INDICATOR_FAVORITES_KEY = 'scanr-indicator-favorites';
export const INDICATOR_CATEGORIES = [
  'Moving Average', 'Trend', 'Momentum', 'Oscillator', 'Volume',
  'Volatility', 'Levels', 'Comparison', 'Altrady',
];

// Authoritative Altrady category per indicator id (live Altrady popup:
// Moving Average / Trend / Momentum / Oscillator / Volume / Volatility /
// Levels / Comparison / Scripts / Altrady). Every built-in belongs to
// exactly one; there is no catch-all "Scanr" category.
const CATEGORY_IDS = {
  'Moving Average': 'ema20 ema50 ema200 sma20 sma50 ma sma ema wma hma dema tema smma vwma lsma alma vidya guppy emaCross maRibbon maCross maEmaCross mcginley maAdaptive maChannel maDouble maHamming maMultiple maTriple alligator',
  Trend: 'supertrend ichimoku psar aroon choppiness chandeKrollStop volatilityStop chopZone adx dmi vortex linregSlope regressionTrendInd trendStrength rankCorrelation medianPrice typicalPrice averagePrice weightedClose volatilityIndex',
  Momentum: 'ao bop cci chande coppock dpo eom elderForce fisher kst momentum roc tsi ultimate bullBearPower ppo trix schaff',
  Oscillator: 'rsi stoch stochrsi willr macd mfi priceOsc relativeVigor accelerator chaikinOsc chandeForecast detrendedSyntheticPrice prettyGoodOsc connorsRsi rsiMa rsiDiv gator marketFacilitation',
  Volume: 'obv volratio volume cmf klinger pvt volumeOsc vwap vwapSession volumeProfileVisible volumeProfileFixed accumDist relativeVolume advanceDecline netVolume pvo tradeVolumeIndex twiggsMF volumeDelta accumulativeSwing swingIndex',
  Volatility: 'atr bb donchian envelope keltner linregChannel bbPercentB bbWidth histVol squeeze trueRange normalizedAtr stdDev chaikinVolatility massIndex rviVolatility stdError stdErrorBands volCloseClose volOHLC volZeroTrend priceChannel',
  Levels: 'zigzag pivotsStandard pivotsHL fractal highLow52w sessionsInd',
  Comparison: 'correlation comparisonRatio comparisonSpread comparisonBeta comparisonCorrelation',
  Altrady: 'adrProjection autoFib autoFibChannel autoSpeedFan autoGann autoSRZones autoTrendlines displacement equilibrium imbalances judasSwing keyLevels liquidity marketStructure orderBlocks powerOfThree smartMoney supplyDemand trendlineLiquidity vwSR divergenceInd effortVsResult rangeChop rsiStochObOs previousCandleOutliers orb continuationPatterns reversalPatterns harmonicPatterns ictSessions sessionLevels sessionProfile sessionStatistics fibTimeZonesInd confluenceScorer cryptoBaseScanner liquidationsProxy mtfStructure smtDivergence wyckoff',
};
export const INDICATOR_CATEGORY_BY_ID = Object.fromEntries(
  Object.entries(CATEGORY_IDS).flatMap(([cat, ids]) => ids.split(' ').map((id) => [id, cat])),
);
// Legacy def category names -> Altrady category (fallback for new defs).
const LEGACY_CATEGORY = {
  Oscillators: 'Oscillator', 'Trend & Momentum': 'Momentum',
  'Volatility & Bands': 'Volatility', 'Volume & Order Flow': 'Volume',
  'Support & Resistance': 'Levels', 'Pattern Recognition': 'Altrady',
  'Price Action': 'Altrady', Cycle: 'Oscillator', Sessions: 'Altrady',
  Liquidity: 'Altrady', 'Options & Derivatives': 'Altrady', Seasonality: 'Altrady',
};
export function indicatorCategoryFor(ind) {
  return INDICATOR_CATEGORY_BY_ID[ind.id]
    || LEGACY_CATEGORY[ind.category || ind.group]
    || (INDICATOR_CATEGORIES.includes(ind.category) ? ind.category : 'Trend');
}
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
  const [category, description] = INDICATOR_META[ind.id] || [indicatorCategoryFor(ind), ind.description || ind.label];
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

// Left nav entries with counts, Altrady order: Favorites, the indicator
// categories, Scripts (custom), Altrady (proprietary equivalents last).
// `id` is the filter key: 'favorites' | 'scripts' | category name.
export function indicatorNav(rows, favorites = []) {
  const favSet = new Set(favorites);
  const nav = [
    { id: 'favorites', label: 'Favorites', count: rows.filter((r) => favSet.has(r.id)).length },
  ];
  for (const category of INDICATOR_CATEGORIES) {
    if (category === 'Altrady') continue;
    const count = rows.filter((r) => r.category === category).length;
    if (count) nav.push({ id: category, label: category, count, category: true });
  }
  nav.push({ id: 'scripts', label: 'Scripts', count: rows.filter((r) => r.kind === 'custom').length });
  const altrady = rows.filter((r) => r.category === 'Altrady').length;
  if (altrady) nav.push({ id: 'Altrady', label: 'Altrady', count: altrady, category: true });
  return nav;
}

// Chip strip for the indicator sheet: All first (the default view that
// lists every indicator), then the category chips, Favorites and Scripts.
export function indicatorChips(rows, favorites = []) {
  const nav = indicatorNav(rows, favorites);
  return [
    { id: 'all', label: 'All', count: rows.length },
    ...nav.filter((n) => n.category),
    ...nav.filter((n) => n.id === 'favorites' || n.id === 'scripts'),
  ];
}

export function matchesIndicatorQuery(row, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  return [row.label, row.description, row.category, row.id]
    .some((v) => String(v || '').toLowerCase().includes(q));
}

// `navId` is 'all' (default: every indicator), 'favorites', 'scripts' or a
// category name. A search query always filters across ALL rows.
export function filterIndicatorRows(rows, { query = '', navId = 'all', favorites = [] } = {}) {
  if (String(query || '').trim()) return rows.filter((r) => matchesIndicatorQuery(r, query));
  if (!navId || navId === 'all') return rows;
  if (navId === 'favorites') {
    const favSet = new Set(favorites);
    return rows.filter((r) => favSet.has(r.id));
  }
  if (navId === 'scripts') return rows.filter((r) => r.kind === 'custom');
  if (navId === 'scanr') navId = 'Moving Average'; // legacy persisted nav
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

// Indicator-set templates ("Save as template" in the indicator sheet):
// a named snapshot of the indicators on the chart that can be re-applied.
export const INDICATOR_TEMPLATES_KEY = 'scanr-indicator-templates';
const MAX_INDICATOR_TEMPLATES = 20;
const MAX_TEMPLATE_NAME = 48;

export function normalizeIndicatorTemplates(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name || '').trim().slice(0, MAX_TEMPLATE_NAME);
    const indicators = normalizeIndicatorFavorites(item.indicators).slice(0, 40);
    if (!name || !indicators.length) continue;
    if (out.some((t) => t.name.toLowerCase() === name.toLowerCase())) continue;
    out.push({ name, indicators });
    if (out.length >= MAX_INDICATOR_TEMPLATES) break;
  }
  return out;
}

export function addIndicatorTemplate(list, name, indicators) {
  const clean = normalizeIndicatorTemplates([{ name, indicators }]);
  const rest = normalizeIndicatorTemplates(list)
    .filter((t) => !clean.length || t.name.toLowerCase() !== clean[0].name.toLowerCase());
  return normalizeIndicatorTemplates([...rest, ...clean]);
}

export function removeIndicatorTemplate(list, name) {
  return normalizeIndicatorTemplates(list).filter((t) => t.name !== name);
}

export function loadIndicatorTemplates(storage) {
  try {
    const raw = storage?.getItem(INDICATOR_TEMPLATES_KEY);
    return normalizeIndicatorTemplates(raw ? JSON.parse(raw) : []);
  } catch { return []; }
}

export function saveIndicatorTemplates(storage, templates) {
  const list = normalizeIndicatorTemplates(templates);
  try { storage?.setItem(INDICATOR_TEMPLATES_KEY, JSON.stringify(list)); } catch { /* storage unavailable */ }
  return list;
}
