const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('price alert helpers: direction, crossing, copy format, bracket suggestion', async () => {
  const m = await import(path.join(root, 'frontend/src/components/chart/priceAlerts.js'));
  assert.equal(m.alertDirection(110, 100), 'above');
  assert.equal(m.alertDirection(90, 100), 'below');
  assert.equal(m.alertDirection(100, 100), null);
  assert.equal(m.alertCrossed({ targetPrice: 110, direction: 'above' }, 109, 110.5), true);
  assert.equal(m.alertCrossed({ targetPrice: 110, direction: 'above' }, 111, 112), false);
  assert.equal(m.alertCrossed({ targetPrice: 90, direction: 'below' }, 91, 89), true);
  assert.equal(m.alertCrossed({ targetPrice: 90, direction: 'below' }, 89, 88), false);
  assert.equal(m.formatCopyPrice(50435.6, 2), '50435.60');
  assert.equal(m.formatCopyPrice(1.05916, 5), '1.05916');
  assert.equal(m.formatCopyPrice(0, 2), '');
  assert.ok(Math.abs(m.suggestedBracketPrice({ type: 'tp', side: 'Buy', entry: 100 }) - 101) < 1e-9);
  assert.ok(Math.abs(m.suggestedBracketPrice({ type: 'sl', side: 'Buy', entry: 100 }) - 99) < 1e-9);
  assert.ok(Math.abs(m.suggestedBracketPrice({ type: 'tp', side: 'Sell', entry: 100 }) - 99) < 1e-9);
  assert.ok(Math.abs(m.suggestedBracketPrice({ type: 'sl', side: 'short', entry: 100 }) - 101) < 1e-9);
  assert.equal(m.normalizeAlertSymbol('EURUSD', true), 'EUR_USD');
  assert.equal(m.normalizeAlertSymbol('btcusdt', false), 'BTCUSDT');
});

test('chart wiring: chip removed, bracket buttons, copy price, alerts, no Indicators menu item', () => {
  const chart = read('frontend/src/components/chart/ScanrChart.jsx');
  assert.ok(!chart.includes('term-chart-position sc-position-chip'), 'position chip removed');
  assert.ok(chart.includes('startBracketDrag'), 'bracket press-drag exists');
  assert.ok(chart.includes('+ TP') && chart.includes('+ SL'), 'TP/SL buttons when unset');
  assert.ok(chart.includes('onUpdateProtection(type === \'sl\' ? { sl: drag.price } : { tp: drag.price })'), 'amend save on release');
  assert.ok(chart.includes('Copy price'), 'copy price menu item');
  assert.ok(chart.includes("api.post('/api/alerts/price'"), 'alerts persisted server-side');
  assert.ok(chart.includes('alertCrossed'), 'trigger detection wired');
  assert.ok(chart.includes('sc-alerts-panel'), 'alerts list/manage panel');
  assert.ok(!chart.includes("item('Indicators…'"), 'Indicators removed from context menu');
});

test('green delta pill centred, no icon slot', () => {
  const css = read('frontend/src/pages/DashboardV2.css');
  assert.match(css, /\.dashv2 \.delta \{[^}]*justify-content: center/);
  const dash = read('frontend/src/pages/DashboardDetails.jsx');
  assert.ok(!dash.includes('fa-arrow-${changeValue'), 'icon slot removed');
});

test('no TDZ: isForex/displaySymbol/fxPrecision declared before render-time alert use', () => {
  const chart = read('frontend/src/components/chart/ScanrChart.jsx');
  const decl = chart.indexOf('const isForex =');
  const use = chart.indexOf('const alertSymbol = normalizeAlertSymbol(symbol, isForex)');
  assert.ok(decl > -1 && use > -1 && decl < use, 'isForex must be declared before alertSymbol reads it during render');
  assert.ok(chart.indexOf('const displaySymbol =') < chart.indexOf('const createPriceAlert'));
  assert.ok(chart.indexOf('const fxPrecision =') < chart.indexOf('const createPriceAlert'));
  assert.equal((chart.match(/const isForex =/g) || []).length, 1);
  assert.equal((chart.match(/const displaySymbol =/g) || []).length, 1);
  assert.equal((chart.match(/const fxPrecision =/g) || []).length, 1);
});

test('mobile tradebar reserve, TP/SL x remove, alert lines with x', () => {
  const chart = read('frontend/src/components/chart/ScanrChart.jsx');
  const css = read('frontend/src/components/chart/ScanrChart.css');
  const termCss = read('frontend/src/pages/Terminal.css');
  const term = read('frontend/src/pages/Terminal.jsx');
  // 1. mobile: chart height reserves strip+tradebar, safe-area padding
  assert.match(termCss, /padding-bottom: calc\(92px \+ env\(safe-area-inset-bottom/);
  assert.match(termCss, /bottom: calc\(10px \+ env\(safe-area-inset-bottom/);
  assert.match(termCss, /height: calc\(100dvh - 212px - env\(safe-area-inset-bottom, 0px\)\)/);
  // 2. TP/SL x: confirm, clear via null, restore on failure; Bybit clears with '0'
  assert.match(chart, /aria-label="Remove stop loss"/);
  assert.match(chart, /aria-label="Remove take profit"/);
  assert.match(chart, /title: `Remove \$\{label\}\?`/);
  assert.match(chart, /onUpdateProtection\(type === 'sl' \? \{ sl: null \} : \{ tp: null \}\)/);
  assert.match(chart, /setLevels\(\(cur\) => \(\{ \.\.\.cur, \[type\]: prev \}\)\)/);
  assert.match(term, /body\.stopLoss = '0'/);
  assert.match(term, /body\.takeProfit = '0'/);
  assert.match(css, /\.term-level-pill \.term-level-x \{[^}]*pointer-events: auto/);
  // 3. alert lines + x, persist via server list, delete helper
  assert.match(chart, /alertLinesRef\.current\.push\(line\)/);
  assert.match(chart, /title: 'ALERT'/);
  assert.match(chart, /className="sc-alert-line-x"/);
  assert.match(chart, /deletePriceAlert = useCallback/);
  assert.match(chart, /api\.del\(`\/api\/alerts\/price\/\$\{a\._id\}`\)/);
  assert.match(css, /\.term-level-pill \.term-level-x, \.sc-alert-line-x, \.sc-entry-x \{\n    width: 24px/);
});

test('entry x close + live PnL, draggable alert, smooth rAF drags', async () => {
  const m = await import(path.join(root, 'frontend/src/components/chart/priceAlerts.js'));
  assert.deepEqual(m.alertMovePayload(110, 100), { targetPrice: 110, direction: 'above', currentPriceWhenSet: 100 });
  assert.deepEqual(m.alertMovePayload(90, 100), { targetPrice: 90, direction: 'below', currentPriceWhenSet: 100 });
  assert.equal(m.alertMovePayload(100, 100), null);
  assert.equal(m.alertMovePayload(0, 100), null);
  const chart = read('frontend/src/components/chart/ScanrChart.jsx');
  const css = read('frontend/src/components/chart/ScanrChart.css');
  const term = read('frontend/src/pages/Terminal.jsx');
  const server = read('backend/server.js');
  // ENTRY pill: price + live PnL $/% green-red + x close with confirm
  assert.match(chart, /className="sc-entry-pill"/);
  assert.match(chart, /entryPnl = size > 0 && liveForPnl > 0/);
  assert.match(chart, /entryPnlPct/);
  assert.match(chart, /aria-label="Close position"/);
  assert.match(chart, /title: 'Close position\?'/);
  assert.match(term, /onClosePosition=\{closeChartPosition\}/);
  assert.match(term, /reduceOnly: true/);
  assert.match(term, /units: 'ALL'/);
  assert.match(term, /No single open position on this symbol — close per leg/);
  assert.match(css, /\.sc-entry-pill small\.up \{ color: #22c585; \}/);
  assert.match(css, /\.term-level-x, \.sc-alert-line-x, \.sc-entry-x/);
  // alert pill no axis-tag collision + draggable with server move
  assert.match(chart, /axisLabelVisible: false, title: 'ALERT'/);
  assert.match(chart, /className="sc-alert-line-row" style=\{\{ display: 'none', right: axisW \+ 8 \}\}/);
  assert.match(chart, /beginAlertDrag\(a, event\)/);
  assert.match(chart, /api\.patch\(`\/api\/alerts\/price\/\$\{drag\.id\}`, payload\)/);
  assert.match(chart, /a\._id !== alertDragRef\.current\?\.id && alertCrossed/);
  assert.match(server, /app\.patch\('\/api\/alerts\/price\/:id'/);
  assert.match(server, /\$set: \{ targetPrice: price, direction: dir/);
  // smoothness: rAF-coalesced DOM-only drags, no setLevels per move
  assert.match(chart, /function scheduleDragFrame\(drag, clientY, apply\)/);
  assert.match(chart, /levelLineRefs\.current\[type\]\?\.applyOptions\(\{ price \}\)/);
  assert.match(chart, /alertLineMapRef\.current\.get\(drag\.id\)\?\.applyOptions\(\{ price \}\)/);
  const moveDrag = chart.slice(chart.indexOf('function moveDrag'), chart.indexOf('async function endDrag'));
  assert.ok(!moveDrag.includes('setLevels'), 'no React state during TP/SL drag');
  assert.match(chart, /if \(levelDragRef\.current\) return; \/\/ poll must not fight/);
  assert.match(css, /\.sc-alert-line-row \{ pointer-events: auto; cursor: ns-resize; touch-action: none; will-change: transform; \}/);
  assert.match(css, /\.term-level-pill \.term-level-price \{ display: none; \}/);
  assert.match(css, /\.sc-entry-price \{ display: none; \}/);
  assert.match(css, /\.sc-bracket-btns \{ right: calc\(var\(--sc-axis-w, 56px\) \+ 132px\); \}/);
});

test('styled confirm popups, mobile name-only collapsed labels, tradebar stacking', () => {
  const chart = read('frontend/src/components/chart/ScanrChart.jsx');
  const css = read('frontend/src/components/chart/ScanrChart.css');
  const termCss = read('frontend/src/pages/Terminal.css');
  // 1. No native confirm/alert in chart; website ConfirmDialog for all x buttons
  assert.ok(!/window\.(confirm|alert)\s*\(/.test(chart), 'no native popup calls');
  assert.match(chart, /import \{ useConfirm \} from '\.\.\/ConfirmDialog';/);
  assert.match(chart, /const \{ confirm \} = useConfirm\(\);/);
  assert.match(chart, /title: `Remove \$\{label\}\?`/);
  assert.match(chart, /confirmLabel: `Remove \$\{type\.toUpperCase\(\)\}`/);
  assert.match(chart, /title: 'Close position\?'/);
  assert.match(chart, /title: 'Delete price alert\?'/);
  // 2. Mobile: name only, tight gap, labels collapsed by default (arrow expands,
  //    arrow present even with only oscillator pane labels)
  assert.match(css, /@media \(max-width: 760px\) \{\n  \.sc-legend-vals \{ display: none; \}/);
  assert.match(css, /\.sc-legend-name em \{ display: none; \}/);
  assert.match(css, /\.sc-legend-rows \{ gap: 1px; \}/);
  assert.match(chart, /useState\(\(\) => \(\n    typeof window !== 'undefined'.*matchMedia\('\(max-width: 760px\)'\)\.matches/s);
  assert.match(chart, /!legendCollapsed && paneLabelRows\.map/);
  assert.match(chart, /paneLabelRows\.length > 0\) && \(\n                  <button/);
  // 3+4. Full-height mobile chart reaching the Trade/AI bar, demo note hidden
  // on phones, no gap above the dock, tradebar above range row (z 90)
  assert.match(termCss, /height: calc\(100dvh - 212px - env\(safe-area-inset-bottom, 0px\)\)/);
  assert.match(termCss, /\.term-demo-note \{ display: none; \}/);
  assert.ok(!/margin-bottom: calc\(84px/.test(termCss), 'chart must not reserve a bottom margin above the dock');
  assert.match(termCss, /\.terminal-page \{ padding-bottom: calc\(92px \+ env\(safe-area-inset-bottom, 0px\)\); \}/);
  assert.match(termCss, /z-index: 200;/);
});
