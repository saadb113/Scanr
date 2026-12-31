// Responsive audit contracts: static CSS/JSX guarantees for mobile
// (360/390), tablet (768) and desktop. Headless browser is blocked in
// the VM, so these pin the breakpoints/clamps the audit relied on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');

test('chart legend: SVG icons, no emoji, no indicator alert button', () => {
  const chart = read('frontend/src/components/chart/ScanrChart.jsx');
  const legend = chart.slice(chart.indexOf('function legendActions'), chart.indexOf('// Indicator modal'));
  for (const emoji of ['🔔', '👁', '⚙', '🗑', 'ⓘ', '◌']) assert.ok(!legend.includes(emoji), emoji);
  assert.ok(!/Add alert/.test(legend), 'alert button removed from legend');
  for (const icon of ['eye', 'eyeOff', 'info', 'gear', 'trash', 'more']) {
    assert.ok(legend.includes(`'${icon}'`) || legend.includes(`"${icon}"`), icon);
  }
  const icons = read('frontend/src/components/chart/ChartIcons.jsx');
  for (const name of ['eye', 'eyeOff', 'info', 'gear', 'code', 'more']) {
    assert.ok(icons.includes(`case '${name}'`), name);
  }
});

test('indicators popup: no Scanr category, Altrady categories only', async () => {
  const cat = await import('../../frontend/src/components/chart/indicatorCatalog.js');
  const ci = await import('../../frontend/src/components/chart/chartIndicators.js');
  const rows = cat.buildIndicatorRows({ builtins: ci.CHART_INDICATORS, customIndicators: [{ _id: 'x', name: 'Mine' }] });
  const nav = cat.indicatorNav(rows, []);
  assert.deepEqual(nav.map((n) => n.id), ['favorites', 'Moving Average', 'Trend', 'Momentum',
    'Oscillator', 'Volume', 'Volatility', 'Levels', 'Comparison', 'scripts', 'Altrady']);
  assert.equal(nav.filter((n) => n.category).reduce((a, n) => a + n.count, 0), ci.CHART_INDICATORS.length);
  for (const ind of ci.CHART_INDICATORS) assert.ok(cat.INDICATOR_CATEGORY_BY_ID[ind.id], ind.id);
  assert.ok(cat.filterIndicatorRows(rows, { query: 'order blocks' }).length >= 1, 'global search');
});

test('app header fits 360px; marketing header collapses by 960px', () => {
  const shell = read('frontend/src/components/AppShell.css');
  assert.match(shell, /@media \(max-width: 760px\)[\s\S]*\.v5-mode-switch \{ width: 112px/);
  assert.match(shell, /@media \(max-width: 400px\)/);
  const mkt = read('frontend/src/components/MarketingLayout.css');
  assert.match(mkt, /@media \(max-width: 960px\)[\s\S]*\.lp-nav \{ display: none/);
});

test('CoinDetail header wraps; auth form usable + 16px touch inputs', () => {
  assert.match(read('frontend/src/pages/CoinDetail.css'), /\.cdet-header \{ flex-wrap: wrap/);
  const auth = read('frontend/src/pages/Auth.css');
  assert.match(auth, /@media \(max-width: 560px\)[\s\S]*\.auth-row-2 \{ grid-template-columns: 1fr/);
  assert.match(auth, /100dvh/);
  const shared = read('frontend/src/components.css');
  assert.match(shared, /@media \(pointer: coarse\)[\s\S]*input, select, textarea \{ font-size: 16px/);
  assert.match(shared, /\.toast[^{]*\{[^}]*max-width: calc\(100vw - 32px\)/);
  assert.match(shared, /\.modal \{[^}]*max-height: calc\(100dvh - 24px\)/);
});

test('chart touch: legend actions hidden until row tapped, indicator nav becomes top strip', () => {
  const css = read('frontend/src/components/chart/ScanrChart.css');
  // Owner screenshot: always-visible actions overlapped the chart on
  // mobile. Hidden by default on touch; .is-active (tap) reveals.
  assert.match(css, /@media \(hover: none\), \(pointer: coarse\)[\s\S]*\.sc-legend-row \.sc-legend-actions \{ display: none; \}/);
  assert.match(css, /\.sc-legend-row\.is-active \.sc-legend-actions/);
  assert.match(css, /@media \(max-width: 640px\)[\s\S]*\.sc-ind-modal-body \{ flex-direction: column/);
});

test('every routed page stylesheet has a mobile breakpoint or shared guard', () => {
  const pages = [
    'Home', 'Features', 'Pricing', 'Scanner', 'Journal', 'EconomicCalendar',
    'Chat', 'Notifications', 'DashboardV2', 'Bots', 'BotDetail', 'Strategy',
    'IndicatorBuilder', 'Backtest', 'Terminal', 'StrategyAI', 'Strategies',
    'BotsHub', 'ChallengeDetail', 'Referrals', 'Affiliates',
  ];
  for (const page of pages) {
    const rel = `frontend/src/pages/${page}.css`;
    assert.ok(existsSync(path.join(root, rel)), rel);
    assert.match(read(rel), /@media \(max-width: (4[0-9]{2}|5[0-9]{2}|6[0-9]{2}|7[0-9]{2}|8[0-9]{2}|9[0-9]{2})px\)/, page);
  }
});

test('round 2: inspector reachable, backtest bar/menu, dashboard scroll, modal rows', () => {
  assert.match(read('frontend/src/pages/Strategy.css'),
    /@media \(max-width: 1140px\)[\s\S]*\.strat-inspector \{\s*display: flex/);
  const bt = read('frontend/src/pages/Backtest.css');
  assert.match(bt, /\.btv-bottombar \{ flex-wrap: wrap/);
  assert.match(bt, /\.btv-ind-menu \{ width: min\(262px, calc\(100vw - 16px\)\)/);
  assert.match(bt, /@media \(max-width: 560px\) \{\s*\.bt-form-grid \{ grid-template-columns: 1fr/);
  assert.match(read('frontend/src/pages/DashboardV2.css'), /\.dashv2-canvas \{ touch-action: pan-y/);
  assert.match(read('frontend/src/pages/settings/Settings.css'),
    /\.binance-exchange-row, \.binance-connected \{ flex-wrap: wrap/);
  assert.match(read('frontend/src/components/ConfirmDialog.css'), /max-height: calc\(100dvh - 40px\)/);
  assert.match(read('frontend/src/pages/admin/Admin.css'), /\.adm-detail-kv \{ grid-template-columns: 96px/);
  assert.match(read('frontend/src/components/chart/ScanrChart.css'),
    /@media \(hover: none\) \{\s*\.sc-ct-star, \.sc-rail-star, \.sc-ind-info/);
});
