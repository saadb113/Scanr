'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const math = require('../utils/screenerMath');

function loadJournalAnalytics() {
  const src = fs.readFileSync(path.join(__dirname, '../../frontend/src/utils/journalAnalytics.js'), 'utf8')
    .replace(/^export /gm, '');
  const mod = { exports: {} };
  new Function('module', 'exports', `${src}\nmodule.exports={computeJournalAnalytics,filterTradesByRange};`)(mod, mod.exports);
  return mod.exports;
}

test('screener sort is numeric for every column id, ranks rating/trend, NaN last', () => {
  const rows = [
    { symbol: 'A', marketCap: 900e6, score: 9, adx: 9, rating: 'Buy', emaTrend: 'bullish' },
    { symbol: 'B', marketCap: 1e9, score: 20, adx: 100, rating: 'Sell', emaTrend: 'bearish' },
    { symbol: 'C', marketCap: 200e6, score: -5, adx: 20, rating: 'Neutral', emaTrend: 'mixed' },
    { symbol: 'D', marketCap: NaN, score: NaN, adx: null, rating: null, emaTrend: null },
  ];
  assert.deepEqual(math.sortScreenerRows(rows, 'marketCap', -1).map((r) => r.symbol), ['B', 'A', 'C', 'D']);
  assert.deepEqual(math.sortScreenerRows(rows, 'score', -1).map((r) => r.symbol), ['B', 'A', 'C', 'D']);
  assert.deepEqual(math.sortScreenerRows(rows, 'adx', 1).map((r) => r.symbol), ['A', 'C', 'B', 'D']);
  assert.deepEqual(math.sortScreenerRows(rows, 'rating', -1).map((r) => r.symbol), ['A', 'C', 'B', 'D']);
  assert.deepEqual(math.sortScreenerRows(rows, 'emaTrend', -1).map((r) => r.symbol), ['A', 'C', 'B', 'D']);
});

test('flat RSI neutral; bullish-all needs all 6 dots', () => {
  assert.equal(math.rsiLast(Array(60).fill(100)), 50);
  const preset = math.ALTRADY_PRESETS.find((p) => p.id === 'bullish-all');
  assert.equal(math.evalPreset({ emaTrend: 'bullish', rsiDots: { '15m': 60, '1h': 60, '4h': 60 } }, preset), false);
  assert.equal(math.evalPreset({ emaTrend: 'bullish', rsiDots: { a: 60, b: 60, c: 60, d: 60, e: 60, f: 60 } }, preset), true);
});

test('journal PF infinity, drawdown pct edges, totalR null, BE breaks streak, grade order', () => {
  const J = loadJournalAnalytics();
  const mk = (pnl, i, extra = {}) => ({ status: 'closed', pnl, symbol: 'BTCUSDT', side: 'LONG', openedAt: new Date(2027, 0, i + 1), closedAt: new Date(2027, 0, i + 1, 1), ...extra });
  const allWin = J.computeJournalAnalytics([mk(10, 0), mk(20, 1)]);
  assert.equal(allWin.profitFactor, Infinity);
  assert.equal(allWin.totalR, null);
  assert.equal(allWin.rCount, 0);
  const lossesFirst = J.computeJournalAnalytics([mk(-100, 0), mk(-50, 1), mk(10, 2)]);
  assert.equal(lossesFirst.maxDrawdown, 150);
  assert.equal(lossesFirst.maxDrawdownPct, null);
  const smallPeak = J.computeJournalAnalytics([mk(10, 0), mk(-100, 1)]);
  assert.ok(smallPeak.maxDrawdownPct <= 100);
  const streak = J.computeJournalAnalytics([mk(10, 0), mk(0, 1), mk(10, 2)]);
  assert.equal(streak.bestWinStreak, 1);
  const grades = J.computeJournalAnalytics([mk(10, 0, { rating: 5 }), mk(10, 1), mk(10, 2, { rating: 3 })]);
  assert.deepEqual(grades.byGrade.map((g) => g.key), ['5★', '3★', 'Unrated']);
});

test('screener/journal wiring contracts', () => {
  const scr = fs.readFileSync(path.join(__dirname, '../../frontend/src/components/scanner/Screener.jsx'), 'utf8');
  assert.match(scr, /coreByTf/);
  assert.match(scr, /rule\.tf !== candleSize/);
  assert.match(scr, /!isForex && sector !== 'Any'/);
  assert.match(scr, /marketSeq/);
  const svc = fs.readFileSync(path.join(__dirname, '../utils/screenerService.js'), 'utf8');
  assert.match(svc, /coreByTf/);
  assert.match(svc, /Unsupported quote \$\{quote\} on Bybit/);
  const jr = fs.readFileSync(path.join(__dirname, '../journal_routes.js'), 'utf8');
  assert.match(jr, /offset/);
  assert.match(jr, /profitFactorInfinite/);
});

test('smart orders: ladder qty sum, strict enums, trailing guard, liquidation, FOK, forex conversion', () => {
  const engine = require('../smartOrderEngine');
  const base = {
    assetClass: 'crypto', market: 'futures', symbol: 'BTCUSDT', side: 'long', leverage: 1,
    entry: { type: 'limit', price: 100 }, size: { mode: 'qty', quantity: 1 },
    stopLoss: { enabled: true, price: 95 }, takeProfits: [{ price: 110, pct: 100 }],
  };
  const ctx = { mark: 100, balance: 10000, feeRate: 0.001 };
  // Ladder quantities must match planned size
  const badLadder = engine.planOrder({ ...base, entry: { type: 'ladder', levels: [{ price: 100, qty: 10 }, { price: 90, qty: 10 }] } }, ctx);
  assert.equal(badLadder.ok, false);
  assert.ok(badLadder.errors.some((e) => /must match/.test(e)));
  // Unknown enums rejected, not coerced
  const badEnum = engine.planOrder({ ...base, assetClass: 'stocks', entry: { type: 'stop_market' }, stopLoss: { enabled: true, price: 95, confirmation: { mode: 'banana' } } }, ctx);
  assert.equal(badEnum.ok, false);
  assert.ok(badEnum.errors.length >= 3);
  // Trailing stop never loosens existing stop
  const trail = engine.buildOrder({ ...base, entry: { type: 'market' }, trailingStop: { enabled: true, distanceType: 'percent', distancePct: 10, activationType: 'immediate' } }, ctx, Date.now());
  engine.advanceOrder(trail, { price: 100, now: Date.now() + 1000 });
  assert.equal(trail.stopLoss.price, 95, 'trailing candidate 90 must not loosen SL 95');
  // Liquidation enforced at 50x
  const liq = engine.buildOrder({ ...base, leverage: 50, entry: { type: 'market' }, stopLoss: { enabled: false }, unprotectedAcknowledged: true, takeProfits: [] }, ctx, Date.now());
  engine.advanceOrder(liq, { price: 100, now: Date.now() + 1000 });
  engine.advanceOrder(liq, { price: 90, now: Date.now() + 2000 });
  assert.equal(liq.status, 'closed');
  assert.equal(liq.closeReason, 'liquidation');
  assert.ok(liq.realizedPnl > -250, `loss capped near margin, got ${liq.realizedPnl}`);
  // FOK never partially fills
  const fok = engine.buildOrder({ ...base, stopLoss: { enabled: true, price: 85 }, takeProfits: [{ price: 110, pct: 100 }], entry: { type: 'ladder', timeInForce: 'FOK', levels: [{ price: 100, pct: 50 }, { price: 90, pct: 50 }] } }, ctx, Date.now());
  engine.advanceOrder(fok, { price: 99, now: Date.now() + 1000 });
  assert.equal(fok.filledQty, 0);
  assert.equal(fok.status, 'expired');
  // Forex conversion: USD_JPY 10000 units @150, rate 1/150 -> margin at 10x = $1000
  const fx = engine.previewOrder({
    assetClass: 'forex', market: 'forex', symbol: 'USD_JPY', side: 'long', leverage: 10,
    entry: { type: 'limit', price: 150 }, size: { mode: 'qty', quantity: 10000 },
    stopLoss: { enabled: true, price: 149 }, takeProfits: [{ price: 151, pct: 100 }],
  }, { mark: 150, balance: 10000, feeRate: 0.001, quoteToAccountRate: 1 / 150 });
  assert.equal(fx.ok, true, fx.errors.join('; '));
  assert.equal(fx.preview.marginRequired, 1000);
  assert.ok(Math.abs(fx.preview.tpLines[0].reward - 66.67) < 0.01);
  // Pause freezes entry fills
  const paused = engine.buildOrder({ ...base, entry: { type: 'limit', price: 100 } }, ctx, Date.now());
  engine.pauseOrder(paused, Date.now());
  engine.advanceOrder(paused, { price: 99, now: Date.now() + 1000 });
  assert.equal(paused.filledQty, 0);
});
