'use strict';
// Frontend pure-logic regression tests (ESM modules via dynamic import).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const load = (rel) => import(path.join(__dirname, '..', '..', 'frontend', 'src', rel));

test('[SCAN-01/07] saved-board normalization reports loss instead of hiding it', async () => {
  const { normalizeSavedCards } = await load('components/scanner/scannerLogic.js');
  const raw = [
    { id: '1', symbol: 'BTCUSDT', timeframe: '15m' },
    { id: '2', symbol: 'BTCUSDT', timeframe: '15m' }, // duplicate
    { id: '3', symbol: 'ETHUSDT', timeframe: 'bogus' }, // invalid TF
    ...Array.from({ length: 40 }, (_, i) => ({ id: `x${i}`, symbol: `S${i}USDT`, timeframe: '1h' })),
  ];
  const out = normalizeSavedCards(raw, { validTimeframes: ['15m', '1h'], maxCards: 35 });
  assert.equal(out.cards.length, 35);
  assert.equal(out.duplicates, 1);
  assert.equal(out.dropped, 1);
  assert.ok(out.truncated > 0);
  assert.equal(out.lossy, true);
  const clean = normalizeSavedCards([{ id: '1', symbol: 'BTCUSDT', timeframe: '15m' }],
    { validTimeframes: ['15m'], maxCards: 35 });
  assert.equal(clean.lossy, false);
});

test('[SCAN-03] rolling 24h change needs a real 24h-old reference', async () => {
  const { rolling24hChange } = await load('components/scanner/scannerLogic.js');
  const now = Date.UTC(2026, 0, 20, 12);
  const candles = [
    { time: now - 25 * 3600000, close: 90 },
    { time: now - 24 * 3600000, close: 100 },
    { time: now - 3600000, close: 105 },
    { time: now, close: 110 },
  ];
  assert.ok(Math.abs(rolling24hChange(candles, now) - 10) < 1e-9);
  // Only intraday data (e.g. 1d timeframe first candle) -> null, not invented.
  assert.equal(rolling24hChange(candles.slice(2), now), null);
});

test('[SCAN-05] sort uses live quotes, missing last both directions', async () => {
  const { sortedCards } = await load('components/scanner/scannerLogic.js');
  const cards = [
    { id: 'a', symbol: 'AAAUSDT', timeframe: '15m' },
    { id: 'b', symbol: 'BBBUSDT', timeframe: '15m' },
    { id: 'c', symbol: 'CCCUSDT', timeframe: '15m' },
  ];
  const data = { 'AAAUSDT:15m': { price: 5 }, 'BBBUSDT:15m': { price: 1 } };
  const live = { AAAUSDT: { price: 2 }, BBBUSDT: { price: 9 } };
  assert.deepEqual(sortedCards(cards, 'price-lo', data, live).map((c) => c.id), ['a', 'b', 'c']);
  assert.deepEqual(sortedCards(cards, 'price-hi', data, live).map((c) => c.id), ['b', 'a', 'c']);
});

test('[SCAN-06] visible-only reorder keeps hidden slots', async () => {
  const { reorderVisible } = await load('components/scanner/scannerLogic.js');
  const cards = ['a', 'hidden', 'b', 'c'].map((id) => ({ id }));
  const out = reorderVisible(cards, ['a', 'b', 'c'], 'a', 'c');
  assert.deepEqual(out.map((c) => c.id), ['b', 'hidden', 'c', 'a']);
});

test('[SCAN-04/13/19] dead scanner layer is deleted, guide matches UI', () => {
  const root = path.join(__dirname, '..', '..', 'frontend', 'src');
  for (const rel of ['components/scanner/CoinModal.jsx', 'components/scanner/CoinRow.jsx',
    'components/scanner/modalCanvas.js', 'components/scanner/positionCalc.js', 'utils/scannerIndicators.js']) {
    assert.equal(fs.existsSync(path.join(root, rel)), false, rel);
  }
  const features = fs.readFileSync(path.join(root, 'pages/Features.jsx'), 'utf8');
  assert.ok(!/RSI, MACD, divergences/.test(features));
});

test('[SCAN-10] chart sanitize/bias/precision', async () => {
  const { sanitizeChartCandles, chartBias, formatScannerPrice } = await load('components/scanner/scannerLogic.js');
  const out = sanitizeChartCandles([
    { time: 2, open: 1, high: 2, low: 1, close: 2 },
    { time: 1, open: 1, high: 1, low: 1, close: 1 },
    { time: 2, open: 2, high: 3, low: 2, close: 3 }, // dup, last wins
    { time: 3, open: NaN, high: 1, low: 1, close: 1 },
  ]);
  assert.deepEqual(out.map((c) => [c.time, c.close]), [[1, 1], [2, 3]]);
  assert.equal(chartBias([]).tone, 'neutral');
  assert.equal(chartBias(Array(25).fill(100)).tone, 'neutral');
  assert.equal(chartBias([...Array(24).fill(100), 110]).tone, 'bull');
  assert.ok(formatScannerPrice(0.00001234).includes('0.0000123'));
});

test('[SCAN-11] coin symbol resolution', async () => {
  const { resolveCoinSymbol } = await load('components/scanner/scannerLogic.js');
  assert.deepEqual(resolveCoinSymbol('EUR_USD'), { symbol: 'EUR_USD', assetClass: 'forex', base: 'EUR', quote: 'USD' });
  assert.equal(resolveCoinSymbol('btc').symbol, 'BTCUSDT');
  assert.equal(resolveCoinSymbol('../../etc'), null);
});

test('[SCAN-12/14] AI indicators warmup, flat RSI, timeframe map', async () => {
  const ai = await load('utils/aiIndicators.js');
  assert.equal(ai.calcRSI(Array(40).fill(50)).at(-1), 50);
  const ema = ai.calcEMA(Array.from({ length: 30 }, (_, i) => i + 1), 12);
  assert.equal(ema[10], null);
  assert.ok(Math.abs(ema[11] - 6.5) < 1e-9); // SMA seed
  const { macd, signal } = ai.calcMACD(Array.from({ length: 80 }, (_, i) => 100 + Math.sin(i / 3) * 5 + i * 0.1));
  assert.equal(macd[24], null);
  assert.notEqual(macd[25], null);
  assert.equal(signal[32], null);
  assert.notEqual(signal[33], null);
  assert.equal(ai.mapAiTimeframe('60', 'forex'), '1h');
  assert.equal(ai.mapAiTimeframe('240', 'crypto'), '4h');
  assert.equal(ai.mapAiTimeframe('M', 'crypto'), '1M');
  assert.throws(() => ai.mapAiTimeframe('45', 'crypto'), /Unsupported/);
  assert.throws(() => ai.mapAiTimeframe('M', 'forex'), /not available/);
  assert.throws(() => ai.mapAiTimeframe('3', 'forex'), /not available/);
});

test('[SCAN-14/15] frontend indicator warmup honesty', async () => {
  const ind = await load('utils/indicators.js');
  const flat = Array(60).fill(100);
  assert.equal(ind.rsiSeries(flat).at(-1), 50);
  const ema = ind.emaSeries(flat, 20);
  assert.equal(ema[18], null); assert.equal(ema[19], 100);
  const m = ind.macdSeries(Array.from({ length: 80 }, (_, i) => 100 + i * 0.5));
  assert.equal(m.macd[0], null); assert.equal(m.hist[32], null); assert.notEqual(m.hist[33], null);
  const candles = Array.from({ length: 80 }, (_, i) => ({
    time: i, open: 100 + i, high: 101 + i, low: 99 + i, close: 100.5 + i, volume: 10,
  }));
  const adx = ind.adxSeries(candles, 14);
  assert.equal(adx.adx[26], null);
  assert.notEqual(adx.adx[27], null); // first value = average of 14 DX
  const ichi = ind.ichimokuSeries(candles, 9, 26, 52);
  assert.equal(ichi.senkouA[25], null); // displaced +26
  assert.notEqual(ichi.senkouA[51], null);
  const vwap = ind.vwapSeries(candles, 20);
  assert.equal(vwap[18], null); assert.notEqual(vwap[19], null);
});

test('[SCAN-21] search aliases and suffix handling', async () => {
  const { searchSymbols } = await load('components/scanner/scannerLogic.js');
  const fx = ['EUR_USD', 'XAU_USD', 'XAG_USD', 'GBP_USD'];
  assert.deepEqual(searchSymbols(fx, 'gold', { isForex: true }), ['XAU_USD']);
  assert.deepEqual(searchSymbols(fx, 'silver', { isForex: true }), ['XAG_USD']);
  assert.ok(searchSymbols(fx, 'EUR/USD', { isForex: true }).includes('EUR_USD'));
  const crypto = ['BTCUSDT', 'ETHUSDT', 'USDTUSDT'];
  assert.equal(searchSymbols(crypto, 'btc')[0], 'BTCUSDT');
  assert.equal(searchSymbols(crypto, 'ethereum')[0], 'ETHUSDT');
  assert.equal(searchSymbols(crypto, 'BTCUSDT')[0], 'BTCUSDT');
});

test('[SCAN-22/23] zoom merge/key and stepping from non-step values', async () => {
  const zoom = await load('components/scanner/zoom.js');
  assert.equal(zoom.stepCandles(60, 1), 72);
  assert.equal(zoom.stepCandles(60, -1), 50);
  assert.equal(zoom.stepCandles(50, 1), 72);
  assert.equal(zoom.stepCandles(72, -1), 50);
  assert.equal(zoom.stepCandles(50, -1), 36);
  const store = zoom.mergeZoomStore({ 'ETHUSDT:1h': 104 }, [{ id: 'new-id', symbol: 'BTCUSDT', timeframe: '15m', candles: 36 }]);
  assert.equal(store['ETHUSDT:1h'], 104); // other board retained
  assert.equal(zoom.zoomForCard(store, { id: 'recreated', symbol: 'BTCUSDT', timeframe: '15m' }), 36);
});

test('[SCAN-24] calendar badge picks soonest, notes higher later', async () => {
  const { pickCalendarEvent } = await load('components/scanner/scannerLogic.js');
  const now = Date.UTC(2026, 0, 20, 12);
  const picked = pickCalendarEvent([
    { title: 'High later', impact: 'high', startsAt: new Date(now + 23 * 3600000).toISOString() },
    { title: 'Low soon', impact: 'low', startsAt: new Date(now + 10 * 60000).toISOString() },
  ], now);
  assert.equal(picked.title, 'Low soon');
  assert.equal(picked.higherImpactLater.title, 'High later');
});
