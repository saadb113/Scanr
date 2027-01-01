'use strict';
// Drawing tools sheet (replaces the left drawing rail): every drawing tool
// reachable via tabs/search, favourites, chart switches, topbar button, portal.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const ROOT = path.join(__dirname, '..', '..');
const CHART = path.join(ROOT, 'frontend', 'src', 'components', 'chart');
const imp = (f) => import(pathToFileURL(path.join(CHART, f)).href);
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let T; let D;
test.before(async () => {
  T = await imp('drawingTemplates.js');
  D = await imp('drawingToolCatalog.js');
});

test('drawing tabs cover every tool in the drawing catalogue exactly once', () => {
  assert.deepEqual(D.DRAW_TOOL_TABS.map((t) => t.id),
    ['favourites', 'trendline', 'gannFib', 'patterns', 'forecast', 'shapes', 'annotations', 'emoji', 'cursor']);
  const seen = new Map();
  for (const tab of D.DRAW_TOOL_TABS) {
    if (tab.id === 'favourites' || tab.id === 'emoji') continue;
    for (const sec of D.drawingSectionsForTab(tab.id)) {
      for (const tl of sec.tools) seen.set(tl.id, (seen.get(tl.id) || 0) + 1);
    }
  }
  const expected = new Set();
  for (const g of T.ALT_DRAW_GROUPS) {
    for (const sec of g.sections) for (const tl of sec.tools) if (tl.id !== 'emoji') expected.add(tl.id);
  }
  expected.add('measure');
  for (const id of expected) assert.equal(seen.get(id), 1, `${id} must appear in exactly one tab`);
  for (const id of seen.keys()) assert.ok(expected.has(id), `${id} is not a drawing tool`);
  assert.ok(seen.get('measure') === 1 && seen.get('trend') === 1 && seen.get('cursor') === 1 && seen.get('eraser') === 1);
});

test('favourites tab maps pinned tool ids; unknown ids ignored; empty when none', () => {
  assert.deepEqual(D.drawingSectionsForTab('favourites', []), []);
  const secs = D.drawingSectionsForTab('favourites', ['trend', 'nope', 'measure', 'ray']);
  assert.equal(secs.length, 1);
  assert.deepEqual(secs[0].tools.map((t) => t.id), ['trend', 'measure', 'ray']);
});

test('search spans every tab; empty query has no results', () => {
  assert.deepEqual(D.searchDrawingTools('   '), []);
  const trendHits = D.searchDrawingTools('trend').map((t) => t.id);
  for (const id of ['trend', 'trendAngle', 'regressionTrend', 'trendBasedFibTime']) assert.ok(trendHits.includes(id), id);
  assert.ok(D.searchDrawingTools('FIB').some((t) => t.id === 'fib'));
  assert.ok(D.searchDrawingTools('rectangle').some((t) => t.id === 'rect'));
  assert.ok(D.searchDrawingTools('measure').some((t) => t.id === 'measure'));
  assert.equal(D.searchDrawingTools('zzzz').length, 0);
});

test('desktop keeps the left drawing sidebar; phones use the header button + sheet', () => {
  const chart = read('frontend/src/components/chart/ScanrChart.jsx');
  const css = read('frontend/src/components/chart/ScanrChart.css');
  // Desktop: the original left rail is back (tools, flyouts, favourites, toggles).
  assert.ok(chart.includes('<aside className="sc-side ds-root"'), 'desktop drawing sidebar rail present');
  assert.ok(chart.includes('aria-label="Toggle drawing toolbar"'), 'sidebar show/hide button back');
  assert.ok(chart.includes('function toggleRailMenu(id, event)'), 'rail flyouts back');
  assert.ok(chart.includes('data-group='), 'rail groups back');
  assert.ok(chart.includes('sc-rail-toggle-btn'), 'rail toggle hidden on phones only');
  // Phone: Draw button directly right of Indicators opens the full-screen sheet.
  const indIdx = chart.indexOf('aria-label="Indicator"');
  const drawIdx = chart.indexOf('aria-label="Drawing tools"');
  assert.ok(indIdx > 0 && drawIdx > indIdx, 'drawing tools button after indicators');
  assert.ok(drawIdx - indIdx < 600, 'directly right of the indicator button');
  assert.ok(chart.slice(indIdx, drawIdx).includes('Indicators'), 'indicator button closes before the draw button');
  assert.ok(chart.includes('<DrawingToolsSheet'), 'sheet rendered by the chart');
  assert.ok(chart.includes('className="sc-fav-bar"'), 'floating favourites bar for phones');
  // The header button shows a paintbrush, not the old sidebar-toggle glyph.
  const drawBtnStart = chart.lastIndexOf('<button', drawIdx);
  const drawBtn = chart.slice(drawBtnStart, chart.indexOf('</button>', drawIdx) + 9);
  assert.ok(drawBtn.includes('ChartIcon name="brush"'), 'draw button uses the paintbrush icon');
  assert.ok(!drawBtn.includes('toggleToolbar'), 'old sidebar icon gone from the draw button');
  assert.ok(read('frontend/src/components/chart/ChartIcons.jsx').includes("case 'brush':"), 'brush icon defined');
  // CSS split at the 760px phone breakpoint (same as the Terminal isMobile breakpoint).
  assert.match(css, /@media \(min-width: 761px\) \{[\s\S]*\.sc-chart \.sc-topbar \.sc-draw-tools-btn \{ display: none; \}[\s\S]*\.sc-chart \.sc-fav-bar \{ display: none; \}/);
  assert.match(css, /@media \(max-width: 760px\) \{[\s\S]*\.sc-chart \.sc-side \{ display: none !important; \}[\s\S]*\.sc-chart \.sc-topbar \.sc-rail-toggle-btn \{ display: none; \}[\s\S]*\.sc-chart \.sc-topbar \.sc-draw-tools-btn \{ display: inline-flex; \}/);
});

test('sheet: portalled, memoised, tabs/cards/search/emoji, switches in the footer', () => {
  const jsx = read('frontend/src/components/chart/DrawingToolsSheet.jsx');
  const css = read('frontend/src/components/chart/ScanrChart.css');
  for (const marker of ['createPortal(', 'className="sc-chart sc-draw-portal"', 'aria-label="Drawing tools"',
    'placeholder={emojiTab ? \'Search emoji\' : \'Search tools\'}', 'role="tablist"', 'sc-draw-tab',
    'data-tool-card={id}', 'sc-dcard-star', 'sc-dcard-pick', 'Show favourites on chart', 'Lock all drawings',
    'role="switch"', 'aria-checked={favBarVisible}', 'aria-checked={drawingsLocked}',
    'onDeleteAll()', 'sc-draw-confirm', 'EMOJI_CATEGORIES', 'magnetMode', 'stayInDrawing', 'drawingsHidden',
    'onOpenObjectTree']) {
    assert.ok(jsx.includes(marker), marker);
  }
  assert.match(jsx, /export default memo\(DrawingToolsSheet\)/);
  assert.match(jsx, /function ToolCard[\s\S]{0,80}|const ToolCard = memo\(/);
  // Portal + desktop dialog + phone full-screen popup.
  assert.match(css, /\.sc-chart\.sc-draw-portal \{[\s\S]{0,120}position: fixed; inset: 0; z-index: 250/);
  assert.match(css, /\.sc-chart \.sc-draw-modal \{[\s\S]{0,260}width: min\(760px, calc\(100% - 16px\)\); height: min\(700px, calc\(100% - 16px\)\)/);
  assert.match(css, /@media \(max-width: 760px\) \{[\s\S]*\.sc-chart \.sc-draw-modal \{[\s\S]{0,160}width: 100%; height: 100%; max-height: 100%;[\s\S]{0,120}border-radius: 0;/);
  assert.match(css, /\.sc-chart \.sc-dgrid \{[\s\S]{0,160}display: grid; grid-template-columns: repeat\(auto-fill, minmax\(104px, 1fr\)\)/);
  assert.match(css, /\.sc-chart \.sc-dswitch\.on \{[^}]*background:/);
  assert.match(css, /\.sc-chart \.sc-fav-bar \{[\s\S]{0,200}position: absolute/);
});
