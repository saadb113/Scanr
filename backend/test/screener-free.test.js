'use strict';
// Free screener improvements: spot venue parsers, sector categories,
// miniTicker overlay, on-demand universe, rate limiting, saved scanners.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');
const service = require(path.join(root, 'backend/utils/screenerService.js'));
const routes = require(path.join(root, 'backend/screener_routes.js'));
const P = service._parsers;

test('spot venue ticker parsers normalise rows and change units', () => {
  const okx = P.parseOkxTickers({ data: [{ instId: 'BTC-USDT', last: '110', open24h: '100', volCcy24h: '5000', high24h: '115', low24h: '95' }, { instId: 'ETH-BTC', last: '0.03', open24h: '0.03', volCcy24h: '1' }] }, 'USDT');
  assert.equal(okx.length, 1);
  assert.equal(okx[0].symbol, 'BTCUSDT');
  assert.ok(Math.abs(okx[0].change24h - 10) < 1e-9);
  assert.equal(okx[0].quoteVolume, 5000);

  const ku = P.parseKucoinTickers({ data: { ticker: [{ symbol: 'SOL-USDT', last: '150', changeRate: '0.041', volValue: '900', high: '155', low: '141' }] } }, 'USDT');
  assert.ok(Math.abs(ku[0].change24h - 4.1) < 1e-9, 'KuCoin fraction -> percent');

  const gate = P.parseGateTickers([{ currency_pair: 'DOGE_USDT', last: '0.2', change_percentage: '-3.5', quote_volume: '700', high_24h: '0.21', low_24h: '0.19' }], 'USDT');
  assert.equal(gate[0].change24h, -3.5, 'Gate already percent');

  const mexc = P.parseMexcTickers([{ symbol: 'XRPUSDT', lastPrice: '2', priceChangePercent: '0.025', quoteVolume: '800', highPrice: '2.1', lowPrice: '1.9' }], 'USDT');
  assert.ok(Math.abs(mexc[0].change24h - 2.5) < 1e-9, 'MEXC fraction -> percent');

  const bitget = P.parseBitgetTickers({ data: [{ symbol: 'ADAUSDT', lastPr: '1', change24h: '-0.01', quoteVolume: '600', high24h: '1.05', low24h: '0.95' }] }, 'USDT');
  assert.ok(Math.abs(bitget[0].change24h + 1) < 1e-9, 'Bitget fraction -> percent');
  assert.equal(bitget[0].funding, null, 'spot venues have no funding');
});

test('spot candle parsers handle venue field order and sorting', () => {
  // KuCoin: [ts, open, close, high, low, vol] newest first
  const ku = P.parseSpotCandles('KuCoin', { data: [[2000, '10', '12', '13', '9', '5'], [1000, '9', '10', '11', '8', '4']] }, 220);
  assert.deepEqual(ku.map((c) => c.close), [10, 12]);
  assert.equal(ku[1].open, 10);
  // Gate: [ts, quoteVol, close, high, low, open, baseVol]
  const gate = P.parseSpotCandles('Gate', [[1000, '999', '12', '13', '9', '10', '7']], 220);
  assert.deepEqual(gate[0], { open: 10, high: 13, low: 9, close: 12, volume: 7 });
  // OKX newest first
  const okx = P.parseSpotCandles('OKX', { data: [['2000', '10', '13', '9', '12', '5'], ['1000', '9', '11', '8', '10', '4']] }, 220);
  assert.deepEqual(okx.map((c) => c.close), [10, 12]);
  assert.equal(P.spotVenueSymbol('OKX', 'BTCUSDT', 'USDT'), 'BTC-USDT');
  assert.equal(P.spotVenueSymbol('Gate', 'BTCUSDT', 'USDT'), 'BTC_USDT');
  assert.equal(P.spotVenueSymbol('MEXC', 'BTCUSDT', 'USDT'), 'BTCUSDT');
  const agg = P.aggregateCandles([
    { open: 1, high: 3, low: 0.5, close: 2, volume: 10 },
    { open: 2, high: 4, low: 1.5, close: 3, volume: 20 },
    { open: 3, high: 5, low: 2.5, close: 4, volume: 30 },
  ], 3);
  assert.deepEqual(agg, [{ open: 1, high: 5, low: 0.5, close: 4, volume: 60 }]);
});

test('sector category merge: priority + ticker collision guard', () => {
  const map = P.mergeSectorCategories([
    { sector: 'Layer 1', coins: [{ symbol: 'sol', market_cap: 1e11 }, { symbol: 'abc', market_cap: 1e6 }] },
    { sector: 'Memes', coins: [{ symbol: 'sol', market_cap: 1e11 }, { symbol: 'abc', market_cap: 5e8 }, { symbol: 'pepe', market_cap: 4e9 }] },
  ]);
  assert.equal(map.SOL, 'Layer 1', 'earlier category wins on equal cap');
  assert.equal(map.ABC, 'Memes', 'much larger cap coin wins collision');
  assert.equal(map.PEPE, 'Memes');
});

test('miniTicker overlay freshens price/change, stale map ignored', () => {
  const rows = [{ symbol: 'BTCUSDT', price: 100, change24h: 1, quoteVolume: 10, high24h: 105, low24h: 95, rangePos: 50 }];
  const map = new Map([['BTCUSDT', { price: 110, open: 100, high: 115, low: 95, quoteVolume: 20 }]]);
  const now = Date.now();
  const fresh = P.applyMiniTickers(rows, map, now, now);
  assert.equal(fresh[0].price, 110);
  assert.ok(Math.abs(fresh[0].change24h - 10) < 1e-9);
  const stale = P.applyMiniTickers(rows, map, now - 60000, now);
  assert.equal(stale[0].price, 100);
});

test('universe expanded and exchanges enabled', () => {
  assert.equal(service.METRIC_UNIVERSE, 200);
  assert.equal(service.DOT_UNIVERSE, 100);
  for (const ex of ['OKX', 'KuCoin', 'Gate', 'MEXC', 'Bitget']) {
    assert.ok(service.ALLOWED_EXCHANGES.has(ex), ex);
    assert.equal(service.normalizeParams({ exchange: ex, quote: 'USDT' }).exchange, ex);
  }
  assert.throws(() => service.normalizeParams({ exchange: 'HTX', quote: 'USDT' }), /Unsupported exchange/);
});

test('rate limiter blocks after limit with 429', () => {
  routes._test.rateBuckets.clear();
  const mw = routes._test.rateLimit('write');
  let status = null;
  const req = { appUserId: 'u1' };
  const res = { setHeader() {}, status(c) { status = c; return this; }, json() { return this; } };
  let passed = 0;
  for (let i = 0; i < routes._test.RATE_LIMITS.write + 5; i += 1) {
    status = null;
    mw(req, res, () => { passed += 1; });
  }
  assert.equal(passed, routes._test.RATE_LIMITS.write);
  assert.equal(status, 429);
  // Different user unaffected
  let other = 0;
  mw({ appUserId: 'u2' }, res, () => { other += 1; });
  assert.equal(other, 1);
});

test('saved scanner sanitize caps and validates', () => {
  const clean = routes._test.sanitizeScanner({
    name: '  My scan  ',
    exchange: 'OKX', quote: 'USDT', candleSize: '4h', evil: 'x',
    rules: [{ field: 'rsi', op: 'DROP', value: '30', tf: '4h' }, { field: '', value: 1 }, { field: 'adx', op: '>', value: 'NaN' }],
  });
  assert.equal(clean.name, 'My scan');
  assert.equal(clean.config.exchange, 'OKX');
  assert.equal(clean.config.evil, undefined);
  assert.deepEqual(clean.config.rules, [{ field: 'rsi', op: '<', value: 30, tf: '4h' }]);
  assert.equal(routes._test.sanitizeScanner({ name: ' ' }), null);
});
