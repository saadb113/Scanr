'use strict';
// Screener core: metrics hand-checked, filters/presets/sort, wiring contracts.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');
const src = fs.readFileSync(path.join(root, 'frontend/src/components/scanner/screenerCore.js'), 'utf8')
  .replace(/^export const /gm, 'const ').replace(/^export function /gm, 'function ');
const mod = { exports: {} };
new Function('module', 'exports', `${src}\nmodule.exports={emaLast,rsiLast,macdHistLast,atrPctLast,candleMetrics,mergeBinanceRows,applyScreenerFilters,sortScreenerRows,SCREENER_PRESETS,formatPrice,technicalMetrics,ratingScore,evalRule,evalPreset,ALTRADY_PRESETS,RULE_FIELDS,sectorOf};`)(mod, mod.exports);
const S = mod.exports;

const candles = (closes, vol = 100) => closes.map((c, i) => ({
  open: i ? closes[i - 1] : c, high: c * 1.01, low: c * 0.99, close: c, volume: vol,
}));

test('indicator maths: EMA/RSI/MACD/ATR on known series', () => {
  assert.equal(S.emaLast([1, 2, 3, 4, 5], 5), 3);
  assert.equal(S.rsiLast(Array.from({ length: 30 }, (_, i) => 100 + i)), 100);
  assert.equal(S.rsiLast(Array.from({ length: 30 }, (_, i) => 200 - i)), 0);
  const flat = S.candleMetrics(candles(Array(60).fill(100)));
  assert.equal(flat.rsi, 50); // flat series is neutral, not overbought
  assert.ok(Math.abs(flat.atrPct - 2) < 0.01, `atr% ${flat.atrPct}`);
  const up = S.candleMetrics(candles(Array.from({ length: 80 }, (_, i) => 100 * Math.pow(1.02, i))));
  assert.equal(up.emaTrend, 'bullish');
  assert.ok(up.macdHist > 0);
  assert.equal(up.breakout, 'up');
  const down = S.candleMetrics(candles(Array.from({ length: 80 }, (_, i) => 300 - i * 2)));
  assert.equal(down.emaTrend, 'bearish');
  assert.equal(down.breakout, 'down');
});

test('mergeBinanceRows: funding/range, non-USDT dropped', () => {
  const rows = S.mergeBinanceRows([
    { symbol: 'BTCUSDT', lastPrice: '50000', priceChangePercent: '2.5', highPrice: '51000', lowPrice: '49000', quoteVolume: '1e9', volume: '20000', count: 123 },
    { symbol: 'ETHBTC', lastPrice: '0.05', priceChangePercent: '1', highPrice: '0.06', lowPrice: '0.04', quoteVolume: '5', volume: '5', count: 1 },
  ], [{ symbol: 'BTCUSDT', lastFundingRate: '0.0001', markPrice: '50010', indexPrice: '49990' }]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].funding, 0.01);
  assert.equal(rows[0].rangePos, 50);
  assert.equal(rows[0].base, 'BTC');
});

test('filters, presets, sort nulls-last', () => {
  const rows = [
    { symbol: 'AAAUSDT', base: 'AAA', price: 1, change24h: 10, quoteVolume: 5e7, rsi: 25, emaTrend: 'bullish', funding: 0.1, volSurge: 3, breakout: 'up' },
    { symbol: 'BBBUSDT', base: 'BBB', price: 2, change24h: -5, quoteVolume: 1e6, rsi: 80, emaTrend: 'bearish', funding: -0.1, volSurge: 0.5, breakout: null },
    { symbol: 'CCCUSDT', base: 'CCC', price: 3, change24h: 1, quoteVolume: 2e7, rsi: null, emaTrend: null, funding: null, volSurge: null, breakout: null },
  ];
  assert.deepEqual(S.applyScreenerFilters(rows, { preset: 'oversold' }).map((r) => r.base), ['AAA']);
  assert.deepEqual(S.applyScreenerFilters(rows, { preset: 'breakout' }).map((r) => r.base), ['AAA']);
  assert.deepEqual(S.applyScreenerFilters(rows, { preset: 'watchlist', watchlist: ['BBBUSDT'] }).map((r) => r.base), ['BBB']);
  assert.deepEqual(S.applyScreenerFilters(rows, { search: 'bb' }).map((r) => r.base), ['BBB']);
  assert.deepEqual(S.applyScreenerFilters(rows, { minVolume: 1e7, trend: 'bullish' }).map((r) => r.base), ['AAA']);
  assert.deepEqual(S.applyScreenerFilters(rows, { rsiMax: 30 }).map((r) => r.base), ['AAA']);
  assert.deepEqual(S.sortScreenerRows(rows, 'rsi', -1).map((r) => r.base), ['BBB', 'AAA', 'CCC']);
  assert.deepEqual(S.sortScreenerRows(rows, 'change24h', 1).map((r) => r.base), ['BBB', 'CCC', 'AAA']);
  assert.ok(S.SCREENER_PRESETS.length >= 12);
  assert.equal(S.formatPrice(null), '—');
});

test('wiring: screener uses the shared backend cache, real endpoints, no invented forex funding', () => {
  const scanner = fs.readFileSync(path.join(root, 'frontend/src/pages/Scanner.jsx'), 'utf8');
  const screener = fs.readFileSync(path.join(root, 'frontend/src/components/scanner/Screener.jsx'), 'utf8');
  const service = fs.readFileSync(path.join(root, 'backend/utils/screenerService.js'), 'utf8');
  const routes = fs.readFileSync(path.join(root, 'backend/screener_routes.js'), 'utf8');
  const server = fs.readFileSync(path.join(root, 'backend/server.js'), 'utf8');
  assert.match(scanner, /scn-tabs/);
  assert.match(scanner, /> Charts/);
  assert.match(scanner, /> Screener/);
  // Browser only talks to our own cached endpoints (no ~500 direct API calls).
  assert.match(screener, /\/api\/screener\/market\?/);
  assert.match(screener, /\/api\/screener\/metrics\?/);
  assert.ok(!screener.includes('fapi.binance.com'), 'screener no longer calls Binance directly');
  assert.ok(!screener.includes('api.bybit.com'), 'screener no longer calls Bybit directly');
  assert.ok(!screener.includes('api.coingecko.com'), 'screener no longer calls CoinGecko directly');
  assert.match(server, /app\.use\('\/api\/screener', screenerRoutes\)/);
  assert.match(routes, /router\.get\('\/market'/);
  assert.match(routes, /router\.get\('\/metrics'/);
  // Upstream APIs live in the shared service (cached + paced).
  assert.match(service, /fapi\.binance\.com/);
  assert.match(service, /\/fapi\/v1\/ticker\/24hr/);
  assert.match(service, /premiumIndex/);
  assert.match(service, /\/fapi\/v1\/klines/);
  assert.match(service, /api\.binance\.com/);
  assert.match(service, /\/api\/v3\/klines/);
  assert.match(service, /api\.bybit\.com/);
  assert.match(service, /\/v5\/market\/kline/);
  assert.match(service, /forexData\.getTickers/);
  assert.match(service, /funding: null/, 'spot/forex rows carry null funding, never invented');
  assert.match(screener, /My scanners/);
  assert.match(screener, /Add rule/);
  assert.match(screener, /Save as scanner/);
  assert.match(screener, /Show \{Math\.min\(PAGE/);
  assert.match(service, /globalLongShortAccountRatio/);
  assert.match(service, /openInterestHist/);
  assert.match(service, /coingecko/);
  assert.match(screener, /Price alert/);
  assert.match(screener, /Grid bot/);
  assert.match(screener, /\/terminal\?symbol=/);
});

test('altrady presets, rules, rating, technicals', () => {
  assert.equal(S.ALTRADY_PRESETS.length, 9);
  assert.equal(S.RULE_FIELDS.length, 18);
  assert.equal(S.sectorOf('BTC'), 'Layer 1');
  assert.equal(S.evalRule({ rsi: 25 }, { field: 'rsi', op: '<', value: 30 }), true);
  assert.equal(S.evalRule({ rsi: null }, { field: 'rsi', op: '<', value: 30 }), false);
  const over = S.ALTRADY_PRESETS.find((p) => p.id === 'oversold-4h');
  assert.equal(S.evalPreset({ rsi: 20 }, over), true);
  assert.equal(S.evalPreset({ rsi: 50 }, over), false);
  const shorts = S.ALTRADY_PRESETS.find((p) => p.id === 'shorts-paying');
  assert.equal(S.evalPreset({ funding: -0.05 }, shorts), true);
  const grid = S.ALTRADY_PRESETS.find((p) => p.id === 'grid-ranging');
  assert.equal(S.evalPreset({ adx: 12, atrPct: 2 }, grid), true);
  const bull = S.ratingScore({ emaTrend: 'bullish', rsi: 65, price: 100, macdHist: 1, ema50vs200: 4 });
  assert.equal(bull.rating, 'Buy'); assert.ok(bull.score >= 20);
  const bear = S.ratingScore({ emaTrend: 'bearish', rsi: 35, price: 100, macdHist: -1, ema50vs200: -4 });
  assert.equal(bear.rating, 'Sell');
  const tech = S.technicalMetrics(candles(Array.from({ length: 220 }, (_, i) => 100 * Math.pow(1.005, i))));
  assert.ok(tech.ema50vs200 > 0 && tech.sma50vs200 > 0);
  assert.ok(tech.bbPctB > 0.5 && tech.adx > 20);
  assert.ok(tech.ichimokuTkPct > 0);
});
