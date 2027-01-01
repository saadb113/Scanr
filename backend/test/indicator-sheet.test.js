'use strict';
// Indicator sheet (redesigned indicators popup): the default "All" chip lists
// every built-in + custom indicator, category chips scope the list, templates
// save/apply/remove, and the sheet layout (bottom sheet on phones).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const ROOT = path.join(__dirname, '..', '..');
const CHART = path.join(ROOT, 'frontend', 'src', 'components', 'chart');
const imp = (f) => import(pathToFileURL(path.join(CHART, f)).href);
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let CI; let CAT;
test.before(async () => {
  CI = await imp('chartIndicators.js');
  CAT = await imp('indicatorCatalog.js');
});

const rows = () => CAT.buildIndicatorRows({
  builtins: CI.CHART_INDICATORS,
  customIndicators: [{ _id: 'x', name: 'Mine' }],
});

test('default "all" view lists every indicator, built-ins first then custom', () => {
  const all = rows();
  assert.equal(all.length, CI.CHART_INDICATORS.length + 1);
  assert.ok(CI.CHART_INDICATORS.length >= 180, CI.CHART_INDICATORS.length);
  assert.deepEqual(CAT.filterIndicatorRows(all, {}).map((r) => r.id), all.map((r) => r.id));
  assert.deepEqual(CAT.filterIndicatorRows(all, { navId: 'all' }).map((r) => r.id), all.map((r) => r.id));
  const chips = CAT.indicatorChips(all, ['rsi']);
  assert.equal(chips[0].id, 'all');
  assert.equal(chips[0].label, 'All');
  assert.equal(chips[0].count, all.length);
  assert.ok(chips.some((c) => c.id === 'Moving Average' && c.count > 0));
  assert.ok(chips.some((c) => c.id === 'favorites' && c.count === 1));
  assert.ok(chips.some((c) => c.id === 'scripts' && c.count === 1));
  const summed = chips.filter((c) => c.category).reduce((n, c) => n + c.count, 0);
  assert.equal(summed, CI.CHART_INDICATORS.length, 'every built-in sits in exactly one category chip');
});

test('search still spans all categories; category chips scope the list', () => {
  const all = rows();
  assert.equal(CAT.filterIndicatorRows(all, { query: 'ichimoku', navId: 'Volume' }).length, 1);
  const ma = CAT.filterIndicatorRows(all, { navId: 'Moving Average' });
  assert.ok(ma.length >= 20);
  assert.ok(ma.every((r) => r.category === 'Moving Average'));
  assert.deepEqual(CAT.filterIndicatorRows(all, { navId: 'scripts' }).map((r) => r.id), ['custom:x']);
});

test('indicator templates: save, replace by name, remove, persist, sanitize', () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  let list = CAT.loadIndicatorTemplates(storage);
  assert.deepEqual(list, []);
  list = CAT.addIndicatorTemplate(list, ' Scalp ', ['rsi', 'ema20', 'rsi']);
  assert.deepEqual(list, [{ name: 'Scalp', indicators: ['rsi', 'ema20'] }]);
  list = CAT.addIndicatorTemplate(list, 'Swing', ['macd']);
  list = CAT.addIndicatorTemplate(list, 'scalp', ['bb']);
  assert.equal(list.length, 2, 'same name replaces');
  assert.deepEqual(list.find((t) => t.name.toLowerCase() === 'scalp').indicators, ['bb']);
  CAT.saveIndicatorTemplates(storage, list);
  assert.deepEqual(CAT.loadIndicatorTemplates(storage), list);
  list = CAT.removeIndicatorTemplate(list, 'Swing');
  assert.equal(list.length, 1);
  store.set(CAT.INDICATOR_TEMPLATES_KEY, '{bad json');
  assert.deepEqual(CAT.loadIndicatorTemplates(storage), []);
  assert.deepEqual(CAT.normalizeIndicatorTemplates([
    { name: '', indicators: ['rsi'] }, { name: 'x', indicators: [] }, null,
  ]), []);
});

test('sheet wiring: All chip default, On the chart / Templates / All sections, round actions', () => {
  const chart = read('frontend/src/components/chart/ScanrChart.jsx');
  const jsx = read('frontend/src/components/chart/IndicatorSheet.jsx');
  const css = read('frontend/src/components/chart/ScanrChart.css');
  assert.match(jsx, /useState\(\(\) => initialCategory \|\| 'all'\)/, 'default chip is All');
  assert.match(chart, /openIndicators\(category = 'all'\)/);
  for (const marker of ['sc-ind-chips', 'sc-ind-chip', 'sc-ind-grip', 'sc-ind-title',
    'On the chart (', '<span>Save as template</span>', 'sc-ind-tpl-form', 'sc-ind-remove',
    'applyTemplate(tpl)', 'deleteTemplate(tpl.name)', 'sc-ind-info', 'onToggle(row.id)',
    'onToggleFavorite(row.id)', 'aria-label="Indicators"', 'placeholder="Search indicators"']) {
    assert.ok(jsx.includes(marker), marker);
  }
  const iChart = jsx.indexOf('aria-label="On the chart"');
  const iTpl = jsx.indexOf('aria-label="Templates"');
  const iAll = jsx.indexOf('aria-label="All indicators"');
  assert.ok(iChart > 0 && iChart < iTpl && iTpl < iAll, 'sections ordered: On the chart, Templates, All');
  assert.match(css, /\.sc-ind-chips \{[\s\S]{0,200}overflow-x: auto/);
  assert.match(css, /\.sc-ind-chip\.active \{[\s\S]{0,140}border-color: rgba\(41, 98, 255/);
  assert.match(css, /\.sc-chart \.sc-ind-add \{[\s\S]{0,220}border-radius: 50%/);
  assert.match(css, /\.sc-chart \.sc-ind-remove \{[\s\S]{0,220}border-radius: 50%/);
  assert.match(css, /\.sc-chart\.sc-ind-portal \{[\s\S]{0,200}position: fixed; inset: 0; z-index: 250/);
  assert.ok(jsx.includes('createPortal('), 'sheet portalled to <body> so it can cover the whole screen');
  // Phones (<=760px): true full-screen popup like the 3-dots market-details popup.
  assert.match(css, /@media \(max-width: 760px\) \{[\s\S]*\.sc-chart \.sc-ind-backdrop \{ align-items: stretch; justify-content: stretch; padding: 0;/);
  assert.match(css, /@media \(max-width: 760px\) \{[\s\S]*\.sc-chart \.sc-ind-modal \{[\s\S]{0,200}width: 100%; height: 100%; max-height: 100%;[\s\S]{0,140}border-radius: 0;/);
  assert.match(css, /@media \(max-width: 760px\) \{[\s\S]*\.sc-chart \.sc-ind-close \{[\s\S]{0,180}border: 1px solid var\(--sc-border\); border-radius: 11px;/);
  assert.match(css, /\.sc-chart \.sc-ind-grip \{ display: none; \}/);
});

test('chart settings popup is portalled and full-screen on phones', () => {
  const chart = read('frontend/src/components/chart/ScanrChart.jsx');
  const css = read('frontend/src/components/chart/ScanrChart.css');
  assert.match(chart, /import \{ createPortal \} from 'react-dom'/);
  assert.match(chart, /return createPortal\(/);
  assert.ok(chart.includes('className="sc-chart sc-settings-portal"'));
  assert.ok(chart.includes('className="sc-dialog sc-settings-modal"'));
  assert.match(css, /\.sc-chart\.sc-settings-portal \{[\s\S]{0,200}position: fixed; inset: 0; z-index: 250/);
  assert.match(css, /@media \(max-width: 760px\) \{[\s\S]*\.sc-chart\.sc-settings-portal \.sc-dialog-backdrop \{[\s\S]{0,140}background: var\(--sc-bg\)/);
  assert.match(css, /@media \(max-width: 760px\) \{[\s\S]*\.sc-chart \.sc-settings-modal \{[\s\S]{0,200}width: 100%; height: 100%; max-height: 100%;[\s\S]{0,140}border-radius: 0;/);
  assert.match(css, /@media \(max-width: 760px\) \{[\s\S]*\.sc-chart \.sc-settings-modal \.sc-dialog-head button \{[\s\S]{0,180}border: 1px solid var\(--sc-border\); border-radius: 11px;/);
});

test('sheet is smooth: memoised off the chart tick, paged rows, deferred search, CSS skipping', () => {
  const chart = read('frontend/src/components/chart/ScanrChart.jsx');
  const jsx = read('frontend/src/components/chart/IndicatorSheet.jsx');
  const css = read('frontend/src/components/chart/ScanrChart.css');
  // Own component wrapped in memo; rows memoised as well.
  assert.match(jsx, /export default memo\(IndicatorSheet\)/);
  assert.match(jsx, /const IndicatorRow = memo\(/);
  assert.match(jsx, /const ActiveRow = memo\(/);
  // Chart passes stable props so parent re-renders (clock tick, price, hover) skip the sheet.
  assert.match(chart, /const toggleIndicator = useCallback\(/);
  assert.match(chart, /const toggleIndicatorFavorite = useCallback\(/);
  assert.match(chart, /const closeIndicators = useCallback\(/);
  assert.match(chart, /const customMenuLabel = useMemo\(/);
  // Heavy catalogue work no longer runs on every chart render.
  assert.ok(!chart.includes('buildIndicatorRows('), 'catalogue build lives in the sheet');
  assert.ok(!chart.includes('filterIndicatorRows('), 'filtering lives in the sheet');
  assert.match(jsx, /useMemo\(/, 'rows/chips/filter memoised per change');
  // Typing is deferred; list renders 60 rows first and pages in on scroll.
  assert.match(jsx, /useDeferredValue\(query\)/);
  assert.match(jsx, /const PAGE = 60;/);
  assert.match(jsx, /visibleRows\.slice\(0, limit\)/);
  assert.match(jsx, /IntersectionObserver/);
  // Off-screen rows are NOT skipped with content-visibility: inside the
  // portalled full-screen sheet Chromium skipped even in-view rows, leaving
  // the list blank on phones. Paging (60 rows) keeps the DOM small instead.
  assert.ok(!/\.sc-ind-row \{[^}]*content-visibility/.test(css), 'indicator rows must stay painted in the portalled sheet');
  assert.ok(!css.includes('content-visibility: auto'), 'no content-visibility skip on indicator rows');
  assert.match(css, /\.sc-ind-row \{[\s\S]{0,160}display: flex/);
  assert.match(css, /\.sc-ind-more \{/);
});

test('mobile tab strips are unified across Indicators, Chart settings and Drawing tools', () => {
  const css = read('frontend/src/components/chart/ScanrChart.css');
  // Same shared tab rule for indicator chips + drawing tabs (36px, 13.5px/500,
  // filled active pill 600, radius 9, padding 0 14, no border/underline).
  assert.match(css, /\.sc-chart \.sc-ind-chip,\s*\.sc-chart \.sc-draw-tab \{[\s\S]{0,260}height: 36px; min-height: 36px; margin: 0; padding: 0 14px;[\s\S]{0,120}border-radius: 9px;[\s\S]{0,160}font: 500 13\.5px\/1 var\(--sc-font\);/);
  assert.match(css, /\.sc-chart \.sc-ind-chip\.active,\s*\.sc-chart \.sc-draw-tab\.active \{[\s\S]{0,160}background: var\(--sc-active\); color: var\(--sc-text\); font-weight: 600;/);
  // Settings nav uses the same metrics and active fill on phones.
  assert.match(css, /\.sc-chart \.sc-settings-modal \.sc-settings-nav button \{[\s\S]{0,260}width: auto; height: 36px; min-height: 36px; padding: 0 14px;[\s\S]{0,220}border-radius: 9px;[\s\S]{0,160}font: 500 13\.5px\/1 var\(--sc-font\);/);
  assert.match(css, /\.sc-chart \.sc-settings-modal \.sc-settings-nav button\.active \{\s*background: var\(--sc-active\); color: var\(--sc-text\); font-weight: 600;/);
  assert.match(css, /\.sc-chart \.sc-settings-modal \.sc-settings-nav button \{[\s\S]{0,120}white-space: nowrap;/);
  // Section captions hidden on phones; drawing tabs lose the underline divider.
  assert.match(css, /\.sc-chart \.sc-settings-modal \.sc-settings-nav-sec \{ display: none; \}/);
  assert.match(css, /\.sc-chart \.sc-ind-chips,\s*\.sc-chart \.sc-draw-tabs \{[\s\S]{0,200}border-bottom: 0;/);
});
