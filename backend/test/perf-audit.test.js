'use strict';
// Performance audit fixes: behavior-preserving guards so the wins cannot
// silently regress (poll gating, payload dedupe, auth projection, tick
// write-skipping, batched journal sync, bounded DCA concurrency).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('screener metrics payload does not duplicate core', () => {
  const service = require(path.join(root, 'backend/utils/screenerService.js'));
  const payload = service.getMetricsPayload({ exchange: 'Binance', quote: 'USDT' }, '4h');
  assert.equal(payload.core, undefined);
  assert.ok(payload.coreByTf && typeof payload.coreByTf['4h'] === 'object');
  const fe = read('frontend/src/components/scanner/Screener.jsx');
  assert.match(fe, /core: res\.coreByTf\?\.\[candleSize\]/);
  assert.match(fe, /fastPolls > 100/); // fast-poll cap
  assert.match(fe, /document\.hidden/); // metrics visibility guard
});

test('auth middleware projects fields and is idempotent per request', () => {
  const server = read('backend/server.js');
  assert.match(server, /select\('role licenseStatus licenseExpiresAt licenseKey mustChangePassword activeSessionToken sessionVersion'\)/);
  assert.match(server, /if \(req\.appUser && String\(req\.appUserId\) === String\(req\.session\.userId\)\) return next\(\);/);
});

test('query-shaped indexes exist', () => {
  const models = read('backend/models.js');
  for (const idx of [
    'DcaDealSchema.index({ userId: 1, status: 1, closedAt: 1, _id: 1 })',
    'BotTradeSchema.index({ status: 1, userId: 1 })',
    'SmartOrderSchema.index({ userId: 1, status: 1, createdAt: -1 })',
    'ChallengeTradeSchema.index({ challengeId: 1, status: 1, closedAt: 1 })',
    'DemoOrderSchema.index({ status: 1, userId: 1 })',
    'partialFilterExpression',
  ]) assert.ok(models.includes(idx), idx);
});

test('smart tick skips no-op writes, bounded concurrency, throttled recovery', () => {
  const smart = read('backend/smartOrders.js');
  assert.match(smart, /materialStateKey\(state\) === before/);
  assert.match(smart, /Math\.min\(8, docs\.length\)/);
  assert.match(smart, /lastValidatingRecoveryAt >= 60000|now - lastValidatingRecoveryAt >= 60000/);
  // unrealizedPnl stays material: only lastPrice/updatedAt are excluded.
  assert.match(smart, /const \{ lastPrice, updatedAt, \.\.\.rest \} = state/);
});

test('journal derived sync batches existence checks', () => {
  const jb = read('backend/journal_bot.js');
  assert.match(jb, /preloadDerived/);
  assert.match(jb, /select\('-entryChart -exitChart -screenshots'\)/);
  // derived path batched; per-trade check only in BotTrade loop + fallback
  assert.equal((jb.match(/JournalDismissal\.exists/g) || []).length, 2); // BotTrade loop + preload-failure fallback
});

test('calendar alerts prefetch sent pairs', () => {
  const cal = read('backend/calendar_routes.js');
  assert.match(cal, /alreadySent/);
  assert.match(cal, /CalendarAlertSent\.find\(\{/);
});

test('dca pollAll bounded concurrency', () => {
  const dca = read('backend/dcaBot.js');
  assert.match(dca, /Math\.min\(16, bots\.length\)/);
});

test('frontend poll gating: scanner tab, journal light poll, chart clock, terminal hidden', () => {
  const scanner = read('frontend/src/pages/Scanner.jsx');
  assert.equal((scanner.match(/tab !== 'charts'/g) || []).length, 3);
  const journal = read('frontend/src/pages/Journal.jsx');
  assert.match(journal, /fullAnalytics: polls % 5 === 0/);
  assert.match(journal, /Promise\.all\(offsets\.map/);
  const chart = read('frontend/src/components/chart/ScanrChart.jsx');
  assert.match(chart, /function ChartClock/);
  assert.ok(!chart.includes('clockTick'));
  assert.match(chart, /export default memo\(ScanrChart\)/);
  assert.match(chart, /cancelled \|\| document\.hidden \|\| loadingOlderRef/);
  const terminal = read('frontend/src/pages/Terminal.jsx');
  assert.ok((terminal.match(/visibilitychange/g) || []).length >= 3);
});
