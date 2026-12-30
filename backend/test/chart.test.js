'use strict';
// CHART section regression tests: pure frontend logic (ESM via dynamic
// import), backend validation, indicator maths, block-catalog contract.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const v = require('../chart_validation');

const candle = (time, o = 100, h = 110, l = 90, c = 105, vol = 10) => ({
  time, open: o, high: h, low: l, close: c, volume: vol,
});

test('CHART-05/17 drawings validation: caps, types, points, image URLs', () => {
  assert.ok(v.validateDrawings([{ type: 'trend', points: [{ time: 1, price: 2 }] }]).ok);
  assert.match(v.validateDrawings('nope').error, /array/);
  assert.match(v.validateDrawings(Array(501).fill({ type: 'trend', points: [{ time: 1, price: 2 }] })).error, /too many/);
  assert.match(v.validateDrawings([{ type: 'evil', points: [{ time: 1, price: 2 }] }]).error, /unknown/);
  assert.match(v.validateDrawings([{ type: 'trend', points: [{ time: NaN, price: 2 }] }]).error, /time/);
  assert.match(v.validateDrawings([{ type: 'trend', points: [{ time: 1, price: -2 }] }]).error, /price/);
  assert.match(v.validateDrawings([{ type: 'text', points: [{ time: 1, price: 2 }], text: 'x'.repeat(501) }]).error, /text/);
  assert.match(v.validateDrawings([{ type: 'image', points: [{ time: 1, price: 2 }], text: 'https://tracker.example/x.png' }]).error, /external|image/);
  assert.ok(v.validateDrawings([{ type: 'image', points: [{ time: 1, price: 2 }], text: '/uploads/x.png' }]).ok);
  assert.ok(v.validateDrawings([{ legacy: true, original: { type: 'trendline', points: [[1, 2]] } }]).ok);
});

test('CHART-05 venue key + optimistic concurrency', () => {
  assert.equal(v.drawingVenueKey({ exchange: 'binance', category: 'spot', testnet: false }), 'binance:spot:live');
  assert.notEqual(
    v.drawingStoreKey('BTCUSDT', 'binance:spot:live'),
    v.drawingStoreKey('BTCUSDT', 'binance:linear:live'),
  );
  assert.equal(v.checkVersion({ objs: [], version: 3 }, 3).ok, true);
  assert.equal(v.checkVersion({ objs: [], version: 3 }, 2).conflict, true);
  assert.equal(v.checkVersion([{ type: 'trend' }], 0).version, 0);
});

test('CHART-19 prefs: null/invalid rejected, colours exact, merge patch only', () => {
  assert.match(v.validatePrefsPatch({ drawWidth: null }).error, /drawWidth/);
  assert.match(v.validatePrefsPatch({ historyCandles: null }).error, /historyCandles/);
  assert.match(v.validatePrefsPatch({ drawColor: '#12345' }).error, /drawColor/);
  assert.match(v.validatePrefsPatch({ drawColor: '#1234567' }).error, /drawColor/);
  assert.deepEqual(v.validatePrefsPatch({ drawColor: '#abc', historyCandles: 5000 }).prefs,
    { drawColor: '#abc', historyCandles: 5000 });
  assert.deepEqual(v.validatePrefsPatch({ futureField: 1 }).prefs, {});
});

test('chart pure logic: validation, signature, generation, ranges, tools', async () => {
  const L = await import('../../frontend/src/components/chart/chartLogic.js');
  // CHART-12 invalid candles dropped
  const { candles, dropped } = L.validateCandles([
    candle(2), candle(1), candle(2, 100, 90, 110, 105), // high<low
    candle(3, 100, NaN, 90, 105), candle(4, 100, 110, 90, 105, -1),
  ]);
  assert.deepEqual(candles.map((c) => c.time), [1, 2]);
  assert.equal(dropped, 3);
  // CHART-11 OHLCV-only changes change signature
  const base = [candle(1), candle(2)];
  for (const patch of [{ open: 101 }, { high: 111 }, { low: 89 }, { volume: 11 }]) {
    assert.notEqual(L.candlesSignature(base), L.candlesSignature([candle(1), { ...candle(2), ...patch }]));
    assert.equal(L.sameLastCandle(candle(2), { ...candle(2), ...patch }), false);
  }
  // CHART-01/02 generation guard
  const g = L.createGenerationGuard();
  const g1 = g.next(); const g2 = g.next();
  assert.equal(g.isCurrent(g1), false); assert.equal(g.isCurrent(g2), true);
  // CHART-20 range by candle time across a weekend gap
  const fri = Date.UTC(2026, 0, 2) / 1000; const mon = fri + 3 * 86400;
  const fx = [candle(fri - 86400), candle(fri), candle(mon)];
  const frame = L.rangeFrame(fx, '5D');
  assert.equal(frame.toTime, mon); assert.ok(frame.label.includes('→'));
  assert.equal(L.rangeFrame(fx, 'ALL').from, 0);
  // CHART-15/19 filename + precision
  assert.equal(L.sanitizeFilename('EUR/USD'), 'EUR-USD');
  assert.ok(L.pricePrecision(1.2345) >= 4);
  assert.equal(L.pricePrecision(100, 0.01), 2);
  // CHART-09 tail
  assert.equal(L.tailCandles(Array(20000).fill(candle(1)), 1000).length, 1000);
  // CHART-06 legacy classify/wrap
  const known = new Set(['trend', 'brush']);
  assert.equal(L.classifyDrawing({ type: 'trendline', points: [[1, 2]] }, known), 'legacy');
  assert.equal(L.wrapLegacy({ type: 'trendline', points: [[1, 2]] }).legacy, true);
  // CHART-16 magnet weak vs strong, bars by candle count, translate
  const hovered = candle(10, 100, 110, 90, 105);
  const nearby = [candle(9, 50, 55, 45, 52), hovered];
  const y = (val) => val;
  assert.equal(L.magnetSnap({ mode: 'weak', price: 109, y: 109, hovered, nearby, priceToY: y }), 110);
  assert.equal(L.magnetSnap({ mode: 'weak', price: 54, y: 54, hovered, nearby, priceToY: y }), 54);
  assert.equal(L.magnetSnap({ mode: 'strong', price: 54, y: 54, hovered, nearby, priceToY: y }), 55);
  assert.equal(L.barsBetween(fx, fri, mon), 1); // weekend counts as 1 bar step
  const moved = L.translatePoints([{ time: fri, price: 100 }], { indexDelta: 1, times: fx.map((c) => c.time), priceDelta: 5 });
  assert.deepEqual(moved, [{ time: mon, price: 105 }]);
  // CHART-18 forecast deadline-first + createdAt, VWAP, regression, position, ticks
  const fc = [candle(100, 100, 200, 90, 150), candle(200, 100, 200, 90, 150)];
  assert.equal(L.evaluateForecast({ candles: fc, targetPrice: 150, deadline: 150, createdAt: 150 }).status, 'FAILED');
  assert.equal(L.evaluateForecast({ candles: fc, targetPrice: 150, deadline: 250, createdAt: 50 }).status, 'SUCCESS');
  assert.equal(L.anchoredVwap(fx, mon + 9999).available, false);
  assert.equal(L.anchoredVwap([candle(1, 100, 110, 90, 105, 0)], 1).available, false);
  const reg1 = L.regressionWindow(fx, fri, mon);
  const reg2 = L.regressionWindow([candle(fri - 99999), ...fx], fri, mon);
  assert.equal(reg1.slope, reg2.slope);
  assert.deepEqual(L.positionLevels('short', 100, 90, 110), { entry: 100, target: 90, stop: 110, valid: true });
  assert.equal(L.tickCount(1.5, 0), null);
  assert.equal(L.tickCount(1.5, 0.5), 3);
  assert.equal(L.isAllowedImageSrc('https://x.example/a.png'), false);
  assert.equal(L.volumeUnreliable(fx, true), true);
});

test('CHART-13 indicator warmup / flat RSI / Ichimoku shift / rolling VWAP', async () => {
  const I = await import('../../frontend/src/utils/indicators.js');
  const flat = Array(80).fill(100);
  assert.equal(I.emaSeries(flat, 20)[18], null);
  assert.equal(I.emaSeries(flat, 20)[19], 100);
  assert.equal(I.rsiSeries(flat, 14)[20], 50);
  const m = I.macdSeries(flat);
  assert.equal(m.macd[24], null); assert.notEqual(m.macd[25], null);
  assert.equal(m.signal[32], null); assert.notEqual(m.signal[33], null);
  const candles = Array.from({ length: 120 }, (_, i) => candle(i * 60, 100 + i, 102 + i, 98 + i, 101 + i, 10));
  const ic = I.ichimokuSeries(candles);
  assert.equal(ic.senkouA[25], null); // shifted ahead
  assert.notEqual(ic.senkouA[51], null);
  assert.notEqual(ic.chikou[0], null);
  assert.equal(I.vwapSeries(candles, 20)[18], null);
  assert.notEqual(I.vwapSeries(candles, 20)[19], null);
  const adx = I.adxSeries(candles, 14);
  assert.equal(adx.adx[14], null);
});

test('CHART-21/26 social targets carry link; telegram never empty url', async () => {
  const T = await import('../../frontend/src/utils/tradeShare.js');
  assert.match(T.socialTarget('telegram', 'hi', 'https://scanr.example/s/abc'), /url=https%3A/);
  assert.equal(T.socialTarget('telegram', 'hi', ''), null);
  for (const k of ['x', 'facebook', 'linkedin', 'whatsapp', 'reddit']) {
    assert.ok(T.socialTarget(k, 'hi', 'https://scanr.example/s/abc').includes(encodeURIComponent('https://scanr.example/s/abc')), k);
  }
});

test('CHART-28 catalog: AI spec/params cover 51/51 and backend knows blocks', async () => {
  const B = await import('../../frontend/src/utils/strategyBlocks.js');
  const keys = Object.keys(B.BLOCK_DEFS);
  assert.equal(keys.length, 51);
  const spec = B.buildBlockSpec();
  const params = B.buildBlockParams();
  for (const k of keys) {
    assert.ok(spec.includes(k), `spec missing ${k}`);
    assert.ok(k in params, `params missing ${k}`);
    for (const p of B.BLOCK_DEFS[k].params || []) assert.ok(p.key in params[k], `${k}.${p.key}`);
  }
  assert.ok(spec.includes('SMC_FVG_PRICE') && spec.includes('ELSE_IF'));
  const backend = fs.readFileSync(path.join(__dirname, '..', 'strategyBot.js'), 'utf8');
  // Logic branches are structural (ifBlocks), not evaluator cases.
  for (const k of keys.filter((x) => !['IF', 'ELSE_IF', 'ELSE'].includes(x))) {
    assert.ok(backend.includes(`'${k}'`), `backend evaluator missing ${k}`);
  }
});
