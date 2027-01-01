'use strict';

// Chart UI part 2: Indicators popup catalogue (item 4), chart Settings
// modal model (item 5), Gann Square Fixed geometry (item 7), plus final
// E2E-style regression checks (overlay clamping, long/short bounds).
//
// Method note: the repo has no jsdom and ScanrChart needs canvas /
// lightweight-charts mocks, so — like part 1 — this suite tests the pure
// modules the UI renders from (indicatorCatalog, chartSettings,
// drawingGeometry), the SVG renderer through a fake DOM, and source
// contracts for the JSX wiring. chartIndicators.js itself cannot be
// imported by Node (extensionless utils import), so its catalogue is
// parsed from source and cross-checked against the popup catalogue and
// the Strategy Builder's BLOCK_DEFS (which does import cleanly).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const CHART = path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'chart');
const SRC = path.join(__dirname, '..', '..', 'frontend', 'src');
const importFrontend = (file) => import(pathToFileURL(path.join(CHART, file)).href);
const readChart = (file) => fs.readFileSync(path.join(CHART, file), 'utf8');

let CAT; let SET; let G; let T; let O; let BLOCKS; let CI;
test.before(async () => {
  CAT = await importFrontend('indicatorCatalog.js');
  CI = await importFrontend('chartIndicators.js');
  SET = await importFrontend('chartSettings.js');
  G = await importFrontend('drawingGeometry.js');
  T = await importFrontend('drawingTemplates.js');
  O = await importFrontend('overlayPosition.js');
  BLOCKS = (await import(pathToFileURL(path.join(SRC, 'utils', 'strategyBlocks.js')).href)).BLOCK_DEFS;
});

// Built-in catalogue parsed from chartIndicators.js source.
function builtinCatalogue() {
  return CI.CHART_INDICATORS;
}
const CUSTOM = [
  { _id: 'a1', name: 'My RSI Cross', description: 'Custom momentum', output: { label: 'RSI X', color: '#ff9800' } },
  { _id: 'b2', name: 'SMC Zones', output: { label: 'SMC' } },
];
const rows = () => CAT.buildIndicatorRows({ builtins: builtinCatalogue(), customIndicators: CUSTOM });

// ── Item 4: indicators popup catalogue ──────────────────────────────────────

test('popup lists every built-in + custom indicator (count vs source catalogue)', () => {
  const builtins = builtinCatalogue();
  assert.ok(builtins.length >= 90, builtins.length);
  const all = rows();
  assert.equal(all.length, builtins.length + CUSTOM.length);
  assert.deepEqual(all.filter((r) => r.kind === 'builtin').map((r) => r.id), builtins.map((b) => b.id));
  assert.deepEqual(all.filter((r) => r.kind === 'custom').map((r) => r.id), ['custom:a1', 'custom:b2']);
  // Every row has an Altrady category + description (two-line row).
  for (const r of all) {
    assert.ok(r.description.length > 8, r.id);
    assert.ok(r.category === 'Scripts' || CAT.INDICATOR_CATEGORIES.includes(r.category), `${r.id} ${r.category}`);
  }
});

test('every Strategy Builder INDICATORS block is covered by a chart indicator', () => {
  const strategyIds = Object.keys(BLOCKS).filter((k) => BLOCKS[k].category === 'INDICATORS');
  assert.equal(strategyIds.length, 22);
  const chartIds = new Set(builtinCatalogue().map((b) => b.id));
  for (const id of strategyIds) {
    const covered = CAT.STRATEGY_INDICATOR_COVERAGE[id];
    assert.ok(covered?.length, `${id} has no chart indicator`);
    for (const cid of covered) assert.ok(chartIds.has(cid), `${id} -> ${cid} not in catalogue`);
  }
});

test('category nav: Favorites, Altrady categories, Scripts, Altrady; no Scanr category', () => {
  const nav = CAT.indicatorNav(rows(), ['rsi', 'custom:a1']);
  assert.deepEqual(nav.map((n) => n.id), ['favorites', 'Moving Average', 'Trend', 'Momentum',
    'Oscillator', 'Volume', 'Volatility', 'Levels', 'Comparison', 'scripts', 'Altrady']);
  assert.equal(nav[0].count, 2);
  assert.equal(nav.find((n) => n.id === 'scripts').count, 2);
  assert.equal(nav.filter((n) => n.category).reduce((a, n) => a + n.count, 0), builtinCatalogue().length);
  const ma = CAT.filterIndicatorRows(rows(), { navId: 'Moving Average' });
  assert.ok(ma.length >= 20, ma.length);
  for (const id of ['ema20', 'sma50', 'alma', 'guppy']) assert.ok(ma.some((r) => r.id === id), id);
  assert.equal(CAT.filterIndicatorRows(rows(), { navId: 'scripts' }).length, 2);
  assert.ok(CAT.filterIndicatorRows(rows(), { navId: 'Altrady' }).some((r) => r.id === 'orderBlocks'));
  assert.ok(CAT.filterIndicatorRows(rows(), { navId: 'Oscillator' }).some((r) => r.id === 'rsi'));
  assert.deepEqual(
    CAT.filterIndicatorRows(rows(), { navId: 'favorites', favorites: ['rsi', 'custom:a1'] }).map((r) => r.id),
    ['rsi', 'custom:a1'],
  );
});

test('search filters across all categories incl. custom; no match is empty', () => {
  const all = rows();
  const rsiHits = CAT.filterIndicatorRows(all, { query: 'rsi' }).map((r) => r.id);
  for (const id of ['rsi', 'stochrsi', 'custom:a1']) assert.ok(rsiHits.includes(id), id);
  assert.ok(CAT.filterIndicatorRows(all, { query: 'VOLUME' }).length >= 4);
  assert.deepEqual(CAT.filterIndicatorRows(all, { query: 'zzzz' }), []);
  // Search ignores the selected category.
  assert.equal(CAT.filterIndicatorRows(all, { query: 'ichimoku', navId: 'Volume' }).length, 1);
});

test('favourites toggle + persist through storage; corrupt storage reads empty', () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  let favs = CAT.loadIndicatorFavorites(storage);
  assert.deepEqual(favs, []);
  favs = CAT.toggleIndicatorFavorite(favs, 'rsi');
  favs = CAT.toggleIndicatorFavorite(favs, 'custom:a1');
  CAT.saveIndicatorFavorites(storage, favs);
  assert.deepEqual(CAT.loadIndicatorFavorites(storage), ['rsi', 'custom:a1']);
  favs = CAT.toggleIndicatorFavorite(favs, 'rsi');
  assert.deepEqual(favs, ['custom:a1']);
  store.set(CAT.INDICATOR_FAVORITES_KEY, '{not json');
  assert.deepEqual(CAT.loadIndicatorFavorites(storage), []);
  assert.deepEqual(CAT.normalizeIndicatorFavorites(['rsi', 'rsi', 42, '']), ['rsi']);
});

// ── Item 5: chart settings model ────────────────────────────────────────────

test('settings nav matches owner screenshot; Bases omitted', () => {
  assert.deepEqual(SET.SETTINGS_NAV.map((s) => [s.section, s.pages.map((p) => p.label)]), [
    ['Chart', ['Symbol', 'Status Line', 'Scales', 'Canvas']],
    ['Trading', ['Open orders', 'Order labels', 'Closed orders', 'Positions', 'Alerts']],
    ['Scanr tools', ['Preferences', 'Localization', 'Themes']],
  ]);
  assert.ok(!JSON.stringify(SET.SETTINGS_NAV).includes('Bases'));
});

test('normalize: defaults, validation, precision 0-8, log/percent exclusivity', () => {
  assert.deepEqual(SET.normalizeChartSettings(null), SET.CHART_SETTINGS_DEFAULTS);
  const cs = SET.normalizeChartSettings({
    upColor: 'red', precision: 7, scaleLog: true, scalePercent: true,
    priceSource: 'bogus', textSize: 99, marginTop: -5, statusOhlc: 'yes',
  });
  assert.equal(cs.upColor, '#089981');
  assert.equal(cs.precision, 7);
  assert.equal(cs.scalePercent, false);
  assert.equal(cs.priceSource, 'close');
  assert.equal(cs.textSize, 24);
  assert.equal(cs.marginTop, 0);
  assert.equal(cs.statusOhlc, true);
  assert.equal(SET.normalizeChartSettings({ precision: 9 }).precision, 'auto');
  assert.deepEqual(SET.PRECISION_OPTIONS, ['auto', 0, 1, 2, 3, 4, 5, 6, 7, 8]);
});

test('wick same as body derives wick colours without losing stored picks', () => {
  const cs = SET.effectiveChartSettings({
    upColor: '#00ff00', downColor: '#ff0000', wickUpColor: '#111111', wickDownColor: '#222222',
    wickSameAsBody: true,
  });
  assert.equal(cs.wickUpColor, '#00ff00');
  assert.equal(cs.wickDownColor, '#ff0000');
  const off = SET.effectiveChartSettings({ wickUpColor: '#111111', wickSameAsBody: false });
  assert.equal(off.wickUpColor, '#111111');
});

test('precision formatting 0-8; auto defers', () => {
  assert.equal(SET.formatPriceWithPrecision(1234.56789, 2), '1,234.57');
  assert.equal(SET.formatPriceWithPrecision(1.5, 0), '2');
  assert.equal(SET.formatPriceWithPrecision(0.123456789, 8), '0.12345679');
  assert.equal(SET.formatPriceWithPrecision(10, 'auto'), null);
});

test('draft lifecycle: apply commits, cancel discards, restore defaults resets', () => {
  const applied = SET.normalizeChartSettings({ upColor: '#00ff00', precision: 4 });
  const draft = SET.createSettingsDraft(applied, { chartType: 'line', volume: false, magnetMode: 'weak' });
  draft.settings.upColor = '#0000ff';
  draft.settings.precision = 2;
  // Cancel = drop draft: applied object untouched.
  assert.equal(applied.upColor, '#00ff00');
  assert.equal(applied.precision, 4);
  const committed = SET.applySettingsDraft(draft);
  assert.equal(committed.settings.upColor, '#0000ff');
  assert.equal(committed.settings.precision, 2);
  assert.equal(committed.chartType, 'line');
  assert.equal(committed.volume, false);
  assert.equal(committed.magnetMode, 'weak');
  const restored = SET.restoreDefaultsDraft(draft);
  assert.deepEqual(restored.settings, SET.CHART_SETTINGS_DEFAULTS);
  assert.equal(restored.chartType, 'candle_solid');
  assert.equal(restored.volume, true);
});

test('settings search filters nav pages by field label', () => {
  assert.deepEqual(SET.searchSettingsPages('precision'), ['symbol']);
  assert.deepEqual(SET.searchSettingsPages('wick'), ['symbol']);
  assert.ok(SET.searchSettingsPages('volume').includes('symbol'));
  assert.ok(SET.searchSettingsPages('volume').includes('status'));
  assert.deepEqual(SET.searchSettingsPages('zzzz'), []);
  assert.equal(SET.searchSettingsPages('').length, 12);
  assert.equal(SET.settingsFieldMatches('Wick same as body', 'wick'), true);
  assert.equal(SET.settingsFieldMatches('Body', 'wick'), false);
});

test('settings templates save/load round-trip through storage', () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  const draft = SET.createSettingsDraft({ canvasBg: '#0b0e14' }, { chartType: 'area' });
  const templates = SET.saveSettingsTemplate(storage, [], 'Night', draft);
  assert.equal(templates.length, 1);
  const loaded = SET.loadSettingsTemplates(storage);
  assert.equal(loaded[0].name, 'Night');
  assert.equal(loaded[0].settings.canvasBg, '#0b0e14');
  const back = SET.draftFromTemplate(loaded[0]);
  assert.equal(back.settings.canvasBg, '#0b0e14');
  assert.equal(back.chartType, 'area');
  store.set(SET.SETTINGS_TEMPLATES_KEY, 'nope');
  assert.deepEqual(SET.loadSettingsTemplates(storage), []);
});

// ── Item 7: Gann Square Fixed geometry ──────────────────────────────────────
// Hand-known values: anchor (100,100), drag 40x30 -> unit 40, side 120,
// far corner 120px into the drag quadrant, P2 inside at <=1/3 of side.

test('gann fixed: down-right quadrant (anchor top-left)', () => {
  const g = G.gannSquareFixedGeometry({ x: 100, y: 100 }, { x: 140, y: 130 });
  assert.equal(g.quadrant, 'down-right');
  assert.equal(g.anchorCorner, 'tl');
  assert.equal(g.unit, 40);
  assert.equal(g.side, 120);
  assert.deepEqual(g.far, { x: 220, y: 220 });
  assert.deepEqual([g.xL, g.xR, g.yT, g.yB], [100, 220, 100, 220]);
  assert.deepEqual(g.centre, { x: 160, y: 160 });
  // Square larger than drag box; P2 inside.
  assert.ok(g.side > 40 && g.side > 30);
  assert.ok(g.control.x > g.xL && g.control.x < g.xR && g.control.y > g.yT && g.control.y < g.yB);
  // Levels: 0 at anchor, .5 at centre, 1 at far edge, 2 beyond.
  const lv = Object.fromEntries(g.levels.map((l) => [l.ratio, l]));
  assert.deepEqual([lv[0].x, lv[0].y], [100, 100]);
  assert.deepEqual([lv[0.5].x, lv[0.5].y], [160, 160]);
  assert.deepEqual([lv[1].x, lv[1].y], [220, 220]);
  assert.deepEqual([lv[2].x, lv[2].y], [340, 340]);
  assert.equal(lv[1].inside, true);
  assert.equal(lv[1.25].inside, false);
  // Fans radiate from anchor; 1/1 ends at far corner, 8/1 steep, 1/8 shallow.
  const fan = Object.fromEntries(g.fans.map((f) => [f.label, f]));
  assert.deepEqual(fan['1/1'].end, { x: 220, y: 220 });
  assert.deepEqual(fan['8/1'].end, { x: 115, y: 220 });
  assert.deepEqual(fan['1/8'].end, { x: 220, y: 115 });
  // Arcs centred on anchor: radius = side*ratio, endpoints on anchor edges.
  assert.deepEqual(g.arcs.map((a) => a.radius), [30, 60, 90, 120]);
  assert.deepEqual(g.arcs[3].start, { x: 220, y: 100 });
  assert.deepEqual(g.arcs[3].end, { x: 100, y: 220 });
  // Exactly two handles: P1 anchor + P2 control.
  assert.deepEqual(g.handles, [
    { x: 100, y: 100, kind: 'gannFixed', index: 0 },
    { x: 140, y: 130, kind: 'gannFixed', index: 1 },
  ]);
});

test('gann fixed: all four drag directions mirror the square', () => {
  const cases = [
    // [P2, quadrant, anchorCorner, far, xL, xR, yT, yB]
    [{ x: 140, y: 130 }, 'down-right', 'tl', { x: 220, y: 220 }, 100, 220, 100, 220],
    [{ x: 140, y: 70 }, 'up-right', 'bl', { x: 220, y: -20 }, 100, 220, -20, 100],
    [{ x: 60, y: 130 }, 'down-left', 'tr', { x: -20, y: 220 }, -20, 100, 100, 220],
    [{ x: 60, y: 70 }, 'up-left', 'br', { x: -20, y: -20 }, -20, 100, -20, 100],
  ];
  for (const [p2, quadrant, corner, far, xL, xR, yT, yB] of cases) {
    const g = G.gannSquareFixedGeometry({ x: 100, y: 100 }, p2);
    assert.equal(g.quadrant, quadrant);
    assert.equal(g.anchorCorner, corner);
    assert.deepEqual(g.far, far, quadrant);
    assert.deepEqual([g.xL, g.xR, g.yT, g.yB], [xL, xR, yT, yB], quadrant);
    assert.equal(g.side, 120, quadrant);
    // P2 inside the square in every quadrant.
    assert.ok(p2.x >= xL && p2.x <= xR && p2.y >= yT && p2.y <= yB, quadrant);
    // Anchor is the named corner.
    assert.equal(g.anchor.x, corner.endsWith('l') ? xL : xR, quadrant);
    assert.equal(g.anchor.y, corner.startsWith('t') ? yT : yB, quadrant);
  }
  // Diagonal drag: P2 exactly at 1/3 of side on both axes (icon ratio).
  const diag = G.gannSquareFixedGeometry({ x: 0, y: 0 }, { x: 30, y: 30 });
  assert.equal(diag.side, 90);
  assert.equal(diag.control.x / diag.side, 1 / 3);
  // Reverse mirrors to the opposite quadrant of the anchor.
  const rev = G.gannSquareFixedGeometry({ x: 100, y: 100 }, { x: 140, y: 130 }, { reverse: true });
  assert.deepEqual(rev.far, { x: -20, y: -20 });
  // Degenerate drag has zero side (renderer skips).
  assert.equal(G.gannSquareFixedGeometry({ x: 5, y: 5 }, { x: 5, y: 5 }).side, 0);
});

test('gann fixed levels: catalog rows, extensions unchecked by default', () => {
  assert.deepEqual(G.GANN_FIXED_LEVELS.slice(0, 7), [0, 0.25, 0.382, 0.5, 0.618, 0.75, 1]);
  assert.equal(G.GANN_FIXED_LEVELS[G.GANN_FIXED_LEVELS.length - 1], 5);
  const defaults = G.defaultLevelsFor('gannSquareFixed');
  assert.equal(defaults.length, G.GANN_FIXED_LEVELS.length);
  assert.ok(defaults.filter((l) => l.ratio <= 1).every((l) => l.visible));
  assert.ok(defaults.filter((l) => l.ratio > 1).every((l) => !l.visible));
  const tool = G.toolDefaults('gannSquareFixed', {});
  assert.equal(tool.fillColor, '#795548'); // brown background
  assert.equal(tool.fillOpacity, 0.2);
  assert.equal(tool.fibLevels.length, defaults.length);
});

// Fake-DOM renderer (same pattern as drawing-geometry.test.js).
function fakeEl(tag, attrs = {}) {
  return {
    tag, attrs, children: [], textContent: '',
    appendChild(child) { this.children.push(child); return child; },
    setAttribute(k, v) { this.attrs[k] = v; },
  };
}
function renderCtx() {
  return {
    mk: fakeEl,
    line: (x1, y1, x2, y2, stroke, sw, dash) => fakeEl('line', { x1, y1, x2, y2, stroke, sw, dash }),
    addLabel: (g, x, y, text) => { const el = fakeEl('label'); el.textContent = text; g.appendChild(el); },
    px: (pt) => ({ x: pt.time / 30, y: 400 - pt.price * 2 }),
    hexToRgba: (hex, a) => `rgba(${hex},${a})`,
    pw: 900, ph: 500,
    fmt: (v) => Number(v).toFixed(2), fmtTime: (t) => String(t),
    intraday: true, preview: false, selected: true,
    rec: { segments: [], boxes: [], points: [] },
    series: null, candles: [], barSec: () => 300,
    xForTime: (t) => t / 30, yForPrice: (p) => 400 - p * 2,
    font: 'sans-serif',
  };
}
function renderTool(type, points, extra = {}) {
  const ctx = renderCtx();
  const g = fakeEl('g');
  T.renderDrawing(g, { id: 'g1', type, points, color: '#1677FF', width: 1, ...extra }, ctx);
  const texts = [];
  const walk = (el) => { if (el.textContent) texts.push(el.textContent); el.children.forEach(walk); };
  walk(g);
  return { g, ctx, texts };
}

test('gann fixed renders square beyond drag box with labels; square stays distinct', () => {
  // P1 px (20,200), P2 px (120,160): drag up-right, unit 100, side 300,
  // far (320,-100) — extends well beyond the release point.
  const pts = [{ time: 600, price: 100 }, { time: 3600, price: 120 }];
  const fixed = renderTool('gannSquareFixed', pts, G.toolDefaults('gannSquareFixed', {}));
  assert.ok(fixed.ctx.rec.boxes.some(([x, y, w, h]) => x === 20 && y === -100 && w === 300 && h === 300),
    JSON.stringify(fixed.ctx.rec.boxes.slice(0, 4)));
  for (const label of ['0', '0.25', '0.382', '0.5', '0.618', '0.75', '1']) {
    assert.ok(fixed.texts.includes(label), `label ${label}: ${fixed.texts.join('|')}`);
  }
  assert.ok(!fixed.texts.includes('1.25'), 'extension levels hidden by default');
  // Handles exactly P1+P2 at their anchors.
  const handles = T.handlePointsFor({ id: 'g1', type: 'gannSquareFixed', points: pts }, renderCtx());
  assert.deepEqual(handles, [
    { x: 20, y: 200, kind: 'gannFixed', index: 0 },
    { x: 120, y: 160, kind: 'gannFixed', index: 1 },
  ]);
  // Non-fixed Square: free rectangle between the anchors, no 300px square.
  const square = renderTool('gannSquare', pts);
  assert.ok(!square.ctx.rec.boxes.some(([, , w, h]) => w === 300 && h === 300));
  assert.notDeepEqual(square.ctx.rec.segments.slice(0, 4), fixed.ctx.rec.segments.slice(0, 4));
});

// ── Final E2E regression: part-1 clamping + long/short bounds ──────────────

test('overlay clamping regression: modal-size overlay caps inside small chart', () => {
  const bounds = { left: 0, top: 0, width: 480, height: 360 };
  const placed = O.placeOverlay({
    anchor: { left: 240, top: 180, width: 0, height: 0 },
    size: { width: 800, height: 760 }, bounds, placement: 'point', margin: 6,
  });
  assert.ok(placed.left >= 6 && placed.top >= 6);
  assert.ok(placed.maxWidth <= 480 - 12 && placed.maxHeight <= 360 - 12);
  const shift = O.shiftIntoBounds(
    { left: -100, top: 300, width: 800, height: 560 },
    { left: 0, top: 0, width: 900, height: 600 }, 6,
  );
  assert.ok(shift.dx > 0 && shift.dy < 0);
});

test('long/short position bounds regression: extreme levels stay in pane', () => {
  const lay = O.positionLayout({
    a: { x: 100, y: 250 }, b: { x: 300, y: -400 }, c: { x: 300, y: 900 }, pw: 500, ph: 500,
  });
  for (const h of lay.handles) {
    assert.ok(h.x >= 0 && h.x <= 500 && h.y >= 0 && h.y <= 500, JSON.stringify(h));
  }
});

// ── Source contracts: JSX wiring pure maths cannot prove ───────────────────

test('ScanrChart: indicator modal + settings modal wiring', () => {
  const src = readChart('ScanrChart.jsx');
  const css = readChart('ScanrChart.css');
  // Indicator sheet (memoised child component): title, search, category chips,
  // star, round add/remove actions, On the chart + Templates sections.
  const sheet = readChart('IndicatorSheet.jsx');
  for (const marker of [
    'sc-ind-modal', 'aria-label="Indicators"', 'placeholder="Search indicators"',
    'data-ind-category', 'sc-ind-chip', 'sc-ind-star', 'sc-ind-add', 'sc-ind-remove',
    'On the chart (', 'Save as template', 'sc-ind-info',
    'Script editor', 'createPortal(',
    'onToggle(row.id)', 'onToggleFavorite(row.id)',
  ]) assert.ok(sheet.includes(marker), marker);
  assert.ok(sheet.includes('export default memo(IndicatorSheet)'), 'sheet is memoised (chart ticks do not re-render rows)');
  // Wiring stays in ScanrChart: open/close, stable callbacks.
  for (const marker of [
    'openIndicators', "openIndicators('scripts')", '<IndicatorSheet',
    'onToggle={toggleIndicator}', 'onToggleFavorite={toggleIndicatorFavorite}',
    'const toggleIndicator = useCallback',
  ]) assert.ok(src.includes(marker), marker);
  assert.ok(src.includes("if (indicatorsOpen) { setIndicatorsOpen(false); return; }"), 'Esc closes indicators');
  assert.ok(css.includes('width: min(800px, calc(100% - 16px)); height: min(560px, calc(100% - 16px))'), 'indicator modal 800x560 capped');
  // Settings modal: nav, search, footer order Template/Restore/Cancel/Apply.
  for (const marker of [
    'sc-settings-modal', 'aria-label="Settings"', 'placeholder="Search settings"',
    'data-settings-page', 'Template ▾', 'Save as template', 'Apply defaults',
    'Restore Defaults', 'applyChartSettings', 'closeChartSettings',
    "'Candle Type'", "'Wick same as body'", "'Price source'", "'Precision'",
    "'Adjust for dividends'", "'Adjust for splits'",
  ]) assert.ok(src.includes(marker), marker);
  const foot = src.slice(src.indexOf('sc-settings-foot'));
  assert.ok(foot.indexOf('Template ▾') < foot.indexOf('Restore Defaults'));
  assert.ok(foot.indexOf('Restore Defaults') < foot.indexOf('>Cancel<'));
  assert.ok(foot.indexOf('>Cancel<') < foot.indexOf('>Apply<'));
  assert.ok(css.includes('width: min(800px, calc(100% - 16px)); height: min(760px, calc(100% - 16px))'), 'settings modal 800x760 capped');
  // Trading toggles wired to overlays; alerts honestly noted.
  for (const marker of [
    'chartSettings.tradingPositions', 'chartSettings.tradingOpenOrders',
    'chartSettings.tradingClosedOrders', 'chartSettings.tradingOrderLabels',
    'Alert markers are not drawn on this chart yet',
  ]) assert.ok(src.includes(marker), marker);
  // Draft-only editing: modal never writes applied settings directly.
  const modal = src.slice(src.indexOf('sc-settings-modal'), src.indexOf('sc-ind-modal'));
  assert.ok(!modal.includes('setChartSettings('), 'settings modal edits draft only');
  // Gann fixed drag: P2 reshapes via anchor index.
  const layer = readChart('useDrawingLayer.js');
  assert.ok(layer.includes("h.kind === 'gannFixed'"), 'gann handle drag');
  assert.ok(layer.includes('pts[i] = snapped'), 'P1/P2 drag sets its anchor');
});
