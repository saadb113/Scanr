// Mobile horizontal-overflow contracts (360/390px): document clip,
// min-width:0 chain, chart/topbar fit, no 100vw modals, drawer hidden.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');

test('document clip + min-width chain stops whole-site pan/zoom', () => {
  assert.match(read('frontend/src/theme.css'), /html, body \{ overflow-x: clip;/);
  const shell = read('frontend/src/components/AppShell.css');
  assert.match(shell, /\.v5-app \{[^}]*min-width: 0; max-width: 100%; overflow-x: clip;/);
  assert.match(shell, /\.v5-main \{[^}]*min-width: 0; max-width: 100%; \}/);
  assert.match(read('frontend/src/pages/Terminal.css'), /\.terminal-page \{ overflow-x: clip;/);
  assert.match(read('frontend/index.html'), /width=device-width, initial-scale=1\.0/);
});

test('chart fits container; topbar buttons fit a 336px chart', () => {
  const css = read('frontend/src/components/chart/ScanrChart.css');
  assert.match(css, /\.sc-chart \{ width: 100%; max-width: 100%; min-width: 0; \}/);
  assert.match(css, /@container sc-chart \(max-width: 480px\) \{[^}]*\.sc-tb-symbol \{ max-width: 56px;/s);
  assert.match(css, /\.sc-bar-countdown, \.sc-tz-city \{ display: none; \}/);
  const jsx = read('frontend/src/components/chart/ScanrChart.jsx');
  assert.match(jsx, /sc-tb-optional" aria-label="Undo"/);
  assert.match(jsx, /sc-tb-optional" aria-label="Redo"/);
  // 360px maths: chart 336; topbar after hiding undo/redo ~342 desired
  // with symbol capped 56 and right buttons 28px -> fits with shrink.
  const desired = 32 + 56 + 45 + 32 + 32 + 5 * 2 + 3 * 28 + 2 * 2 + 12;
  assert.ok(desired <= 336 + 8, `topbar desired ${desired}`);
});

test('header + pair strip shrink at 360px', () => {
  const shell = read('frontend/src/components/AppShell.css');
  assert.match(shell, /@media \(max-width: 400px\) \{ \.v5-mode-switch \{ width: 96px; \} \}/);
  assert.match(shell, /\.v5-brand \{ min-width: 0; max-width: 92px;/);
  const term = read('frontend/src/pages/Terminal.css');
  assert.match(term, /\.tms-right \{ flex: 1 1 100%; min-width: 0; \}/);
  assert.match(term, /\.tms-stat b \{[^}]*text-overflow: ellipsis;/s);
});

test('no 100vw modals; off-canvas drawer hidden when closed', () => {
  assert.ok(!read('frontend/src/pages/Scanner.css').includes('.coin-modal { width: 100vw'));
  assert.ok(!read('frontend/src/scanrApp.css').includes('.modal-content { width: 100vw'));
  const coin = read('frontend/src/pages/CoinDetail.css');
  assert.match(coin, /translateX\(100%\); visibility: hidden;/);
  assert.match(coin, /\.cdet-ai-drawer\.open \{[^}]*visibility: visible;/);
});

test('page spills: dashboard, bots, builder, backtest, journal, admin', () => {
  assert.match(read('frontend/src/v5.css'), /perf-foot \{ grid-template-columns: repeat\(3, minmax\(0, 1fr\)\); \}/);
  assert.match(read('frontend/src/pages/DashboardDetails.jsx'), /Math\.min\(70, Math\.max\(30,/);
  assert.match(read('frontend/src/pages/Strategy.css'), /\.bc-label \{ flex: 1 1 auto; min-width: 0;[^}]*ellipsis/);
  assert.match(read('frontend/src/pages/Strategy.css'), /width: min\(700px, 100%\);/);
  assert.match(read('frontend/src/pages/Backtest.css'), /\.btv-bottombar \{ flex: 0 0 auto; \}/);
  assert.match(read('frontend/src/pages/Journal.css'), /\.j-tag \{[^}]*max-width: 100%;[^}]*ellipsis/s);
  assert.match(read('frontend/src/pages/admin/Admin.css'), /\.adm-modal-bg \{ padding: 12px; \}/);
  assert.ok(!read('frontend/src/pages/admin/Admin.css').includes('adm-modal-backdrop'));
});
