'use strict';

// Owner screenshot fixes: A/L overlapping oscillators, cramped
// Crypto/Forex toggle, More dropdown hidden behind chart, bot-type
// buttons removed (Deploy only), legend scrollbar on hover, and the
// legend "..." dropdown clipped by the legend scroll container.
// CSS/JSX contracts (no headless browser in VM).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const chartCss = read('frontend/src/components/chart/ScanrChart.css');
const chartJsx = read('frontend/src/components/chart/ScanrChart.jsx');
const shellCss = read('frontend/src/components/AppShell.css');
const botsHub = read('frontend/src/pages/BotsHub.jsx');

test('A/L anchor to price-pane bottom, not stage bottom over oscillators', () => {
  // Anchor helper (unit-tested in chart-pane-layout): price-pane bottom
  // inside the axis gutter, null until measured.
  assert.match(chartJsx, /const scaleAnchor = scaleControlsAnchor\(paneBoxList, axisW\);/);
  assert.match(chartJsx, /right: scaleAnchor\.right,\s*\n\s*top: scaleAnchor\.top, bottom: 'auto', transform: 'translateY\(-100%\)',/);
  // Unmeasured: hidden — no stage-bottom fallback over oscillators.
  assert.match(chartJsx, /\} : \{ visibility: 'hidden' \}\}>/);
  assert.doesNotMatch(chartJsx, /paneBoxList\.length > 1 && paneBoxList\[0\]\?\.height > 60/);
  // Single price pane still measured (balancePanes no longer clears boxes).
  assert.match(chartJsx, /if \(panes\.length <= 1\) \{ schedulePaneTops\(\); return; \}/);
});

test('Crypto/Forex toggle widened desktop + mobile', () => {
  assert.match(shellCss, /\.v5-mode-switch \{[^}]*width: 140px;/s);
  assert.match(shellCss, /@media \(max-width: 760px\)[\s\S]*\.v5-mode-switch \{ width: 112px;/);
  assert.match(shellCss, /@media \(max-width: 400px\)[\s\S]*\.v5-mode-switch \{ width: 104px;/);
});

test('More/account nav dropdowns sit above chart overlays', () => {
  // Nav wrap (sticky) must beat chart dialog z-120 inside the stage.
  assert.match(shellCss, /\.v5-nav-wrap \{[^}]*z-index: 200;/s);
  assert.match(shellCss, /\.v5-more-menu \{[^}]*z-index: 70;/s);
  // Palette + route loader still above the nav.
  assert.match(shellCss, /\.v5-palette-backdrop \{\s*position: fixed; inset: 0; z-index: 300;/);
  assert.match(shellCss, /\.v5-route-loader \{[^}]*z-index: 210;/s);
});

test('bots hero + empty state keep only Deploy a bot', () => {
  assert.doesNotMatch(botsHub, /openDeploy\('strategy'\)|openDeploy\('dca'\)|openDeploy\('grid'\)/);
  assert.doesNotMatch(botsHub, /> Strategy bot|> DCA [Bb]ot|> Grid [Bb]ot/);
  // Deploy buttons remain (hero, catalog head, empty state).
  assert.ok((botsHub.match(/Deploy a bot/g) || []).length >= 3);
});

test('legend rows scroll without a visible scrollbar', () => {
  assert.match(chartCss, /\.sc-legend-rows \{[^}]*scrollbar-width: none; -ms-overflow-style: none; \}/);
  assert.match(chartCss, /\.sc-legend-rows::-webkit-scrollbar \{ width: 0; height: 0; display: none; \}/);
  assert.doesNotMatch(chartCss, /\.sc-legend-rows \{[^}]*scrollbar-width: thin/);
});

test('legend "..." menu escapes the scroll container, clamped, toggles', () => {
  // Container stops clipping while a menu is open.
  assert.match(chartJsx, /sc-legend-rows\$\{legendMoreId \? ' is-menu-open' : ''\}/);
  assert.match(chartCss, /\.sc-legend-rows\.is-menu-open \{ overflow: visible; max-height: none; \}/);
  assert.match(chartCss, /\.sc-legend\.sc-legend-menu-open \{ overflow: visible;/);
  // Menu clamped inside stage; button toggles; outside click closes.
  assert.match(chartJsx, /sc-legend-more" role="menu" ref=\{overlayRef\}/);
  assert.match(chartJsx, /aria-expanded=\{legendMoreId === id\}/);
  assert.match(chartJsx, /setLegendMoreId\(\(v\) => \(v === id \? null : id\)\)/);
  assert.match(chartJsx, /closest\('\.sc-legend-more-wrap'\)/);
});
