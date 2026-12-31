// Chart settings model (Altrady/TV Settings modal semantics).
//
// Pure + DOM-free: defaults, normalization of persisted prefs, the left-nav
// structure, field search, and the draft lifecycle the modal uses — edits
// live in a draft, Apply commits, Cancel discards, Restore Defaults resets
// the draft, Template saves/loads named drafts. ScanrChart.jsx renders the
// modal and wires the committed settings to lightweight-charts / legend /
// trading overlays.

import { normalizeTimezone, normalizeTimeFormat } from './chartTime.js';

const HEX_RE = /^#[0-9a-f]{6}$/i;
const clampNum = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export const CHART_SETTINGS_DEFAULTS = {
  // Symbol
  upColor: '#089981', downColor: '#F23645',
  borderUpColor: '#089981', borderDownColor: '#F23645',
  wickUpColor: '#089981', wickDownColor: '#F23645', wickSameAsBody: false,
  priceSource: 'close', precision: 'auto',
  adjustDividends: false, adjustSplits: false,
  priceLine: true, priceLineColor: '#faaf31', priceLineStyle: 'dashed', priceLabel: true,
  volumeUpColor: '#089981', volumeDownColor: '#F23645',
  session: 'regular',
  // Status Line
  statusSymbol: true, statusInterval: true, statusExchange: true,
  statusOhlc: true, statusChange: true, statusVolume: true,
  statusIndicators: true, statusIndicatorTitles: true, statusIndicatorArgs: true,
  statusBackground: false, statusFontSize: 12, statusTextColor: '#d1d4dc',
  // Scales
  scalePlacement: 'right', scaleAuto: true, scaleLog: false,
  scalePercent: false, scaleInvert: false, scaleBorders: true, scaleLabels: true,
  scaleRightOffset: 7, scaleBarSpacing: 7,
  dateFormat: 'yyyy-MM-dd', timeFormat: 'HH:mm', timezone: 'utc',
  // Canvas
  canvasBg: '#131722', grid: true, gridVert: true, gridHorz: true,
  gridColor: '#1e222d', gridStyle: 'solid',
  crosshairColor: '#758696', crosshairStyle: 'dashed', crosshairLabels: true,
  textColor: '#787b86', textSize: 12, watermark: true,
  marginTop: 8, marginBottom: 24,
  // Trading (wired to position / grid-order / closed-trade overlays)
  tradingOpenOrders: true, tradingOrderLabels: true, tradingClosedOrders: true,
  tradingPositions: true, tradingPositionColor: '#2b7fff', tradingAlerts: true,
};

const COLOR_KEYS = [
  'upColor', 'downColor', 'borderUpColor', 'borderDownColor',
  'wickUpColor', 'wickDownColor', 'priceLineColor', 'volumeUpColor',
  'volumeDownColor', 'statusTextColor', 'canvasBg', 'gridColor',
  'crosshairColor', 'textColor', 'tradingPositionColor',
];
const BOOL_KEYS = [
  'wickSameAsBody', 'adjustDividends', 'adjustSplits', 'priceLine', 'priceLabel',
  'statusSymbol', 'statusInterval', 'statusExchange', 'statusOhlc', 'statusChange',
  'statusVolume', 'statusIndicators', 'statusIndicatorTitles', 'statusIndicatorArgs',
  'statusBackground', 'scaleAuto', 'scaleLog', 'scalePercent', 'scaleInvert',
  'scaleBorders', 'scaleLabels', 'grid', 'gridVert', 'gridHorz', 'crosshairLabels',
  'watermark', 'tradingOpenOrders', 'tradingOrderLabels', 'tradingClosedOrders',
  'tradingPositions', 'tradingAlerts',
];
export const PRICE_SOURCES = ['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'ohlc4'];
export const PRECISION_OPTIONS = ['auto', 0, 1, 2, 3, 4, 5, 6, 7, 8];

export function normalizeChartSettings(raw) {
  const out = { ...CHART_SETTINGS_DEFAULTS };
  if (!raw || typeof raw !== 'object') return out;
  for (const k of Object.keys(out)) if (raw[k] !== undefined) out[k] = raw[k];
  for (const k of COLOR_KEYS) if (!HEX_RE.test(out[k] || '')) out[k] = CHART_SETTINGS_DEFAULTS[k];
  for (const k of BOOL_KEYS) out[k] = typeof out[k] === 'boolean' ? out[k] : CHART_SETTINGS_DEFAULTS[k];
  if (!PRICE_SOURCES.includes(out.priceSource)) out.priceSource = 'close';
  out.precision = out.precision === 'auto'
    ? 'auto'
    : (Number.isInteger(Number(out.precision)) && Number(out.precision) >= 0 && Number(out.precision) <= 8
      ? Number(out.precision) : 'auto');
  if (!['solid', 'dashed', 'dotted'].includes(out.priceLineStyle)) out.priceLineStyle = 'dashed';
  if (!['solid', 'dashed', 'dotted'].includes(out.gridStyle)) out.gridStyle = 'solid';
  if (!['solid', 'dashed', 'dotted'].includes(out.crosshairStyle)) out.crosshairStyle = 'dashed';
  if (!['right', 'left'].includes(out.scalePlacement)) out.scalePlacement = 'right';
  if (!['regular', 'extended'].includes(out.session)) out.session = 'regular';
  out.timezone = normalizeTimezone(out.timezone);
  if (typeof out.dateFormat !== 'string' || !out.dateFormat) out.dateFormat = 'yyyy-MM-dd';
  out.timeFormat = normalizeTimeFormat(out.timeFormat);
  out.textSize = clampNum(Math.round(Number(out.textSize) || 12), 8, 24);
  out.statusFontSize = clampNum(Math.round(Number(out.statusFontSize) || 12), 8, 24);
  out.marginTop = clampNum(Number(out.marginTop) || 0, 0, 60);
  out.marginBottom = clampNum(Number(out.marginBottom) || 0, 0, 80);
  out.scaleRightOffset = clampNum(Number(out.scaleRightOffset) || 0, 0, 50);
  out.scaleBarSpacing = clampNum(Number(out.scaleBarSpacing) || 7, 1, 40);
  // Log and percent are mutually exclusive scale modes.
  if (out.scaleLog && out.scalePercent) out.scalePercent = false;
  return out;
}

// Settings as applied to the chart: "Wick same as body" derives wick
// colours from the body colours without destroying the stored wick picks.
export function effectiveChartSettings(raw) {
  const cs = normalizeChartSettings(raw);
  if (cs.wickSameAsBody) {
    cs.wickUpColor = cs.upColor;
    cs.wickDownColor = cs.downColor;
  }
  return cs;
}

// Fixed-decimal price text for the precision setting (0–8); 'auto' defers
// to the caller's smart formatter.
export function formatPriceWithPrecision(value, precision) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '-';
  if (precision === 'auto' || precision == null) return null;
  const p = clampNum(Math.round(Number(precision)), 0, 8);
  return n.toLocaleString('en-US', { minimumFractionDigits: p, maximumFractionDigits: p });
}

// Left nav (owner screenshot / catalog). Altrady-only "Bases" is omitted —
// Scanr has no bases feature to map it to honestly.
export const SETTINGS_NAV = [
  {
    section: 'Chart',
    pages: [
      { id: 'symbol', label: 'Symbol' },
      { id: 'status', label: 'Status Line' },
      { id: 'scales', label: 'Scales' },
      { id: 'canvas', label: 'Canvas' },
    ],
  },
  {
    section: 'Trading',
    pages: [
      { id: 'openOrders', label: 'Open orders' },
      { id: 'orderLabels', label: 'Order labels' },
      { id: 'closedOrders', label: 'Closed orders' },
      { id: 'positions', label: 'Positions' },
      { id: 'alerts', label: 'Alerts' },
    ],
  },
  {
    section: 'Scanr tools',
    pages: [
      { id: 'preferences', label: 'Preferences' },
      { id: 'localization', label: 'Localization' },
      { id: 'themes', label: 'Themes' },
    ],
  },
];
export const SETTINGS_PAGES = SETTINGS_NAV.flatMap((s) => s.pages.map((p) => ({ ...p, section: s.section })));

// Search index: page -> field labels shown on it. The modal filters both
// the nav (pages with a matching field or label) and the rows on a page.
export const SETTINGS_FIELDS = {
  symbol: ['Candle Type', 'Body', 'Borders', 'Wick', 'Wick same as body', 'Price source',
    'Precision', 'Adjust for dividends', 'Adjust for splits', 'Price line', 'Price line colour',
    'Price line style', 'Price label', 'Volume', 'Volume up colour', 'Volume down colour', 'Session'],
  status: ['Symbol', 'Interval', 'Exchange', 'OHLC values', 'Bar change', 'Volume',
    'Indicator values', 'Indicator titles', 'Indicator arguments', 'Background',
    'Font size', 'Text colour'],
  scales: ['Price scale placement', 'Auto scale', 'Logarithmic scale', 'Percent scale',
    'Invert scale', 'Scale borders', 'Scale labels', 'Right offset', 'Bar spacing',
    'Date format', 'Time format'],
  canvas: ['Background', 'Grid lines', 'Vertical grid lines', 'Horizontal grid lines',
    'Grid colour', 'Grid style', 'Crosshair colour', 'Crosshair style', 'Crosshair labels',
    'Axis text colour', 'Axis text size', 'Watermark', 'Top margin', 'Bottom margin'],
  openOrders: ['Show open orders'],
  orderLabels: ['Show order labels'],
  closedOrders: ['Show closed orders'],
  positions: ['Show positions', 'Position line colour'],
  alerts: ['Show alerts'],
  preferences: ['Magnet', 'Stay in drawing mode'],
  localization: ['Timezone', 'Date format', 'Time format'],
  themes: ['Theme'],
};

export function settingsFieldMatches(label, query) {
  const q = String(query || '').trim().toLowerCase();
  return !q || String(label).toLowerCase().includes(q);
}

// Pages visible in the nav for a search query (all pages when not searching).
export function searchSettingsPages(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return SETTINGS_PAGES.map((p) => p.id);
  return SETTINGS_PAGES
    .filter((p) => p.label.toLowerCase().includes(q)
      || (SETTINGS_FIELDS[p.id] || []).some((f) => f.toLowerCase().includes(q)))
    .map((p) => p.id);
}

// ── draft lifecycle ──────────────────────────────────────────────────────────
// A draft carries the settings object plus the chart-level extras the modal
// also edits (candle type, volume visibility, magnet / stay-in-drawing).
export function createSettingsDraft(applied, extras = {}) {
  return {
    settings: normalizeChartSettings(applied),
    chartType: extras.chartType || 'candle_solid',
    volume: extras.volume !== false,
    magnetMode: ['off', 'weak', 'strong'].includes(extras.magnetMode) ? extras.magnetMode : 'off',
    stayInDrawing: extras.stayInDrawing === true,
  };
}

export function restoreDefaultsDraft(currentDraft) {
  return {
    settings: { ...CHART_SETTINGS_DEFAULTS },
    chartType: 'candle_solid',
    volume: true,
    magnetMode: 'off',
    stayInDrawing: false,
    // Keep identity fields so the modal does not lose its place.
    page: currentDraft?.page,
  };
}

// What Apply commits. Cancel simply drops the draft — applied state is
// never touched while the modal is open.
export function applySettingsDraft(draft) {
  return {
    settings: normalizeChartSettings(draft?.settings),
    chartType: draft?.chartType || 'candle_solid',
    volume: draft?.volume !== false,
    magnetMode: ['off', 'weak', 'strong'].includes(draft?.magnetMode) ? draft.magnetMode : 'off',
    stayInDrawing: draft?.stayInDrawing === true,
  };
}

// ── templates (footer Template ▾: Save as / Apply defaults / saved list) ────
export const SETTINGS_TEMPLATES_KEY = 'scanr-chart-settings-templates';

export function normalizeSettingsTemplates(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((t) => t && typeof t.name === 'string' && t.name.trim())
    .slice(0, 24)
    .map((t) => ({
      name: t.name.trim().slice(0, 48),
      settings: normalizeChartSettings(t.settings),
      chartType: typeof t.chartType === 'string' ? t.chartType : 'candle_solid',
      volume: t.volume !== false,
      magnetMode: ['off', 'weak', 'strong'].includes(t.magnetMode) ? t.magnetMode : 'off',
      stayInDrawing: t.stayInDrawing === true,
    }));
}

export function loadSettingsTemplates(storage) {
  try {
    const raw = storage?.getItem(SETTINGS_TEMPLATES_KEY);
    return normalizeSettingsTemplates(raw ? JSON.parse(raw) : []);
  } catch { return []; }
}

export function saveSettingsTemplate(storage, templates, name, draft) {
  const committed = applySettingsDraft(draft);
  const entry = { name: String(name || '').trim().slice(0, 48) || 'Template', ...committed };
  const next = normalizeSettingsTemplates([
    entry,
    ...normalizeSettingsTemplates(templates).filter((t) => t.name !== entry.name),
  ]);
  try { storage?.setItem(SETTINGS_TEMPLATES_KEY, JSON.stringify(next)); } catch { /* storage unavailable */ }
  return next;
}

export function draftFromTemplate(template) {
  const [tpl] = normalizeSettingsTemplates([template]);
  if (!tpl) return restoreDefaultsDraft(null);
  return {
    settings: tpl.settings, chartType: tpl.chartType, volume: tpl.volume,
    magnetMode: tpl.magnetMode, stayInDrawing: tpl.stayInDrawing,
  };
}
