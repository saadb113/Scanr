'use strict';
// Journal insights: analytics maths + tab wiring (Overview / Positions / Reports / Strategies).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const loadAnalytics = () => import(pathToFileURL(path.join(root, 'frontend/src/utils/journalAnalytics.js')).href);

const trade = (over = {}) => ({
  _id: over._id || Math.random().toString(36).slice(2),
  symbol: 'BTCUSDT', side: 'LONG', source: 'manual', status: 'closed',
  entryPrice: 100, exitPrice: 110, quantity: 1, leverage: 2, stopLoss: 95, takeProfit: 110,
  openedAt: '2027-01-01T10:00:00.000Z', closedAt: '2027-01-01T12:00:00.000Z',
  pnl: 10, fees: 1, rMultiple: 2, setup: 'Breakout', emotion: 'calm', rating: 4, tags: ['trend'],
  notes: 'ok', mistakes: '', screenshots: [{ id: 's1', url: '/x.png', kind: 'entry' }],
  ...over,
});

test('range filter: keeps trades inside the window, all for all', async () => {
  const A = await loadAnalytics();
  const now = Date.now();
  const recent = trade({ closedAt: new Date(now - 2 * 86400000).toISOString() });
  const older = trade({ closedAt: new Date(now - 45 * 86400000).toISOString() });
  assert.equal(A.filterTradesByRange([recent, older], 'all').length, 2);
  assert.equal(A.filterTradesByRange([recent, older], '7d').length, 1);
  assert.equal(A.filterTradesByRange([recent, older], '30d').length, 1);
  assert.equal(A.filterTradesByRange([recent, older], '90d').length, 2);
});

test('analytics: P&L, win rate, PF, expectancy, drawdown, streaks, hold time', async () => {
  const A = await loadAnalytics();
  const trades = [
    trade({ _id: 'a', pnl: 20, rMultiple: 2, closedAt: '2027-01-01T12:00:00.000Z', openedAt: '2027-01-01T10:00:00.000Z' }),
    trade({ _id: 'b', pnl: -10, rMultiple: -1, side: 'SHORT', closedAt: '2027-01-02T12:00:00.000Z', openedAt: '2027-01-02T11:00:00.000Z' }),
    trade({ _id: 'c', pnl: 30, rMultiple: 3, closedAt: '2027-01-03T12:00:00.000Z', openedAt: '2027-01-03T09:00:00.000Z' }),
    trade({ _id: 'd', pnl: -5, rMultiple: -0.5, closedAt: '2027-01-04T12:00:00.000Z', openedAt: '2027-01-04T11:30:00.000Z' }),
    trade({ _id: 'o', status: 'open', pnl: 0, closedAt: null, openedAt: '2027-01-05T10:00:00.000Z', screenshots: [], notes: '', setup: '' }),
    trade({ _id: 'x', status: 'cancelled', pnl: 0 }),
  ];
  const a = A.computeJournalAnalytics(trades);
  assert.equal(a.total, 5, 'cancelled entries are ignored');
  assert.equal(a.closed, 4);
  assert.equal(a.open, 1);
  assert.equal(a.wins, 2);
  assert.equal(a.losses, 2);
  assert.equal(a.netPnl, 35);
  assert.equal(a.winRate, 50);
  assert.equal(a.grossProfit, 50);
  assert.equal(a.grossLoss, 15);
  assert.equal(a.profitFactor, 3.33);
  assert.equal(a.avgWin, 25);
  assert.equal(a.avgLoss, 7.5);
  assert.equal(a.expectancy, 8.75);
  assert.equal(a.avgR, 0.88);
  assert.equal(a.totalR, 3.5);
  assert.equal(a.bestTrade, 30);
  assert.equal(a.worstTrade, -10);
  assert.equal(a.maxDrawdown, 10);
  assert.equal(a.bestWinStreak, 1);
  assert.equal(a.bestLossStreak, 1);
  assert.equal(a.equityCurve.length, 5);
  assert.equal(a.equityCurve[a.equityCurve.length - 1].equity, 35);
  assert.equal(a.equityCurve[2].equity, 10); // 20 - 10
  // durations: 2h, 1h, 3h, 0.5h -> avg 1.625h
  assert.equal(Math.round(a.avgHoldMs / 60000), 98);
  assert.equal(a.bySource.find((s) => s.key === 'manual').trades, 4);
  assert.equal(a.bySetup[0].key, 'Breakout');
  assert.equal(a.bySymbol[0].trades, 4);
  assert.equal(a.byTag[0].key, 'trend');
  assert.equal(a.byGrade[0].key, '4\u2605');
  assert.equal(a.coverage.withScreenshots, 4);
  assert.equal(a.coverage.withNotes, 4);
  assert.equal(a.sideStats.LONG.trades, 3);
  assert.equal(a.sideStats.SHORT.trades, 1);
  assert.equal(a.sideStats.SHORT.netPnl, -10);
});

test('analytics: groups by setup and handles empty journal', async () => {
  const A = await loadAnalytics();
  const empty = A.computeJournalAnalytics([]);
  assert.equal(empty.total, 0);
  assert.equal(empty.winRate, null);
  assert.deepEqual(empty.bySetup, []);
  const trades = [
    trade({ setup: 'Breakout', pnl: 15, rMultiple: 1.5 }),
    trade({ setup: 'Breakout', pnl: -5, rMultiple: -0.5 }),
    trade({ setup: '', pnl: 8, rMultiple: 1 }),
    trade({ setup: 'Reversal', pnl: 12, rMultiple: 2 }),
  ];
  const a = A.computeJournalAnalytics(trades);
  const byName = Object.fromEntries(a.bySetup.map((s) => [s.key, s]));
  assert.equal(byName.Breakout.trades, 2);
  assert.equal(byName.Breakout.netPnl, 10);
  assert.equal(byName.Breakout.winRate, 50);
  assert.equal(byName.Unlabelled.trades, 1);
  assert.equal(byName.Reversal.netPnl, 12);
  assert.equal(a.bySetup[0].key, 'Reversal'); // highest net P&L first
  assert.equal(A.fmtDuration(95 * 60000), '1h 35m');
  assert.equal(A.fmtDuration(2 * 86400000 + 3600000), '2d 1h');
});

test('journal page wiring: Altrady-style tabs without the skipped tabs', () => {
  const page = read('frontend/src/pages/Journal.jsx');
  const insights = read('frontend/src/components/journal/JournalInsights.jsx');
  const css = read('frontend/src/pages/Journal.css');
  const analytics = read('frontend/src/utils/journalAnalytics.js');
  assert.match(page, /JOURNAL_TABS/);
  for (const tab of ['Overview', 'Positions', 'Reports', 'Strategies']) {
    assert.ok(page.includes(`label: '${tab}'`), `tab ${tab}`);
  }
  // The four tabs the user asked to skip must not be rendered.
  for (const skipped of ['Risk management', 'AI Reviews', 'Backtesting']) {
    assert.ok(!page.includes(`label: '${skipped}'`) && !insights.includes(`>${skipped}<`), `skipped tab ${skipped}`);
  }
  assert.ok(insights.includes('export function OverviewTab'));
  assert.ok(insights.includes('export function ReportsTab'));
  assert.ok(insights.includes('export function StrategiesTab'));
  assert.ok(insights.includes('EquityCurve') && insights.includes('WinLossDonut') && insights.includes('BarChart'));
  assert.ok(page.includes('computeJournalAnalytics') && page.includes('filterTradesByRange'));
  assert.ok(page.includes('api.get(`/api/journal?${allParams}`)'), 'analytics uses the full journal list');
  assert.ok(css.includes('.jv-tabs') && css.includes('.jv-kpis') && css.includes('.jv-strat-grid'));
  assert.ok(analytics.includes('maxDrawdown') && analytics.includes('bySetup') && analytics.includes('byWeekday'));
});
