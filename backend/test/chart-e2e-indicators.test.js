'use strict';
// E2E audit fix round — indicators/UI regression tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const CHART = path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'chart');
const imp = (f) => import(pathToFileURL(path.join(CHART, f)).href);
const src = (f) => fs.readFileSync(path.join(CHART, f), 'utf8');
const { cleanPrefs } = require('../chart_routes');

test('P1-2 server prefs whitelist parity + caps align 40/80', () => {
  const out = cleanPrefs({
    indicators: Array.from({ length: 60 }, (_, i) => `ind${i}`),
    hiddenIndicators: Array.from({ length: 100 }, (_, i) => `h${i}`),
    chartSettings: { upColor: '#089981', scaleLog: true, evil: '<script>', nested: { x: 1 } },
    magnetMode: 'strong', stayInDrawing: true, favBarVisible: false,
    toolFavorites: ['trend', 'ray'], emojiGlyph: '🚀', recentEmojis: ['🚀'],
    recentColors: ['#ff0000', 'red'], drawingGroups: [{ id: 'g1', name: 'G' }, { id: 'bad id!' }],
    drawColorMigrated: true, unknownKey: 'drop-me',
  });
  assert.equal(out.indicators.length, 40);
  assert.equal(out.hiddenIndicators.length, 80);
  assert.equal(out.chartSettings.upColor, '#089981');
  assert.equal(out.chartSettings.scaleLog, true);
  assert.equal(out.chartSettings.evil, undefined);
  assert.equal(out.chartSettings.nested, undefined);
  assert.equal(out.magnetMode, 'strong');
  assert.equal(out.stayInDrawing, true);
  assert.deepEqual(out.toolFavorites, ['trend', 'ray']);
  assert.equal(out.emojiGlyph, '🚀');
  assert.deepEqual(out.recentColors, ['#ff0000']);
  assert.deepEqual(out.drawingGroups, [{ id: 'g1', name: 'G' }]);
  assert.equal(out.unknownKey, undefined);
});

test('P1-5 collapsed pane maths clamped', async () => {
  const O = await imp('overlayPosition.js');
  for (const n of [1, 8, 20, 40]) {
    const a = O.paneAllocation(n, { collapsed: true });
    assert.ok(a.mainShare >= 0.34, `n=${n} mainShare ${a.mainShare}`);
    assert.ok(a.eachShare * n <= 0.66);
  }
  const P = await imp('paneLayout.js');
  const shares = P.paneShares(Array.from({ length: 20 }, (_, i) => `p${i}`), {}, { collapsed: true });
  assert.ok(shares.mainShare >= 0.34);
});

test('P1-1/P1-3/P1-4/P2 source contracts', () => {
  const jsx = src('ScanrChart.jsx');
  assert.match(jsx, /effectiveVisible\(id, s\.visible !== false\)/);
  assert.match(jsx, /effectiveVisible\('volume'\)/);
  assert.match(jsx, /zoneAttached/);
  assert.match(jsx, /compareCandlesRef\.current\.get\(cmpSym\)/);
  assert.match(jsx, /Comparison data unavailable/);
  assert.match(jsx, /slice\(-2000\)/); // custom payload trim
  assert.match(jsx, /Update in place when shape is unchanged/);
  assert.match(jsx, /text: 'error'/);
  assert.match(jsx, /setActiveIndicators\(\[\]\)/); // remove-all
  assert.doesNotMatch(jsx, /setActiveIndicators\(\['volume'\]\)/);
  assert.match(jsx, /Indicator limit reached \(40/);
  assert.match(jsx, /Oscillator pane limit reached \(8\)/);
  assert.match(jsx, /prefsDirtyRef/);
  assert.match(jsx, /capture every mounted oscillator/); // separator drag resizes neighbour too
  assert.match(jsx, /indSettingsId\) \{ setIndSettingsId\(null\)/);
  assert.match(jsx, /confirmDeleteAll\) \{ setConfirmDeleteAll\(false\)/);
  assert.match(jsx, /no data/);
});

test('P2-4/5/9/10 CSS contracts', () => {
  const css = src('ScanrChart.css');
  assert.match(css, /\.sc-chart \{ container-type: inline-size; container-name: sc-chart; \}/);
  assert.match(css, /\.sc-legend-rows \{ max-height:/);
  assert.match(css, /overflow-y: auto; overscroll-behavior: contain/);
  assert.match(css, /\.sc-settings-body, \.sc-ind-modal-body \{ flex-direction: column; \}/);
  assert.match(css, /submenu flips left/);
  assert.match(css, /min-width: 40px; min-height: 40px/);
  assert.match(css, /\.sc-color-picker \{ max-width: min\(264px/);
});
