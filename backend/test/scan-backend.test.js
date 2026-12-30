'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const calendar = require('../calendar_routes');
const forexData = require('../forexData');
const instruments = require('../instruments');
const { BinanceMarketDataProvider } = require('../marketData');
const persistence = require('../utils/scannerPersistence');
const indicators = require('../utils/indicators');

test('[SCAN-02] forex symbol matches base and quote currency events', () => {
  assert.deepEqual(calendar.symbolCurrencies('EUR_USD', true), ['EUR', 'USD']);
  assert.deepEqual(calendar.symbolCurrencies('BTCUSDT'), ['BTC']);
  assert.equal(calendar.eventAffectsSymbol({ coins: ['EUR'] }, 'EUR_USD', true), true);
  assert.equal(calendar.eventAffectsSymbol({ coins: ['USD'] }, 'EUR_USD', true), true);
  assert.equal(calendar.eventAffectsSymbol({ coins: ['GBP'] }, 'EUR_USD', true), false);
  assert.equal(calendar.eventAffectsSymbol({ coins: [] }, 'EUR_USD', true), true);
  // Filter is in the Mongo query (before limit), incl. market-wide events.
  const q = calendar.coinScopeQuery(['EUR', 'USD']);
  assert.ok(JSON.stringify(q).includes('EUR') && JSON.stringify(q).includes('$size'));
});

test('[SCAN-03/16] forex ticker is session change with estimated spread, no change24h alias', async () => {
  const row = await forexData._internal.mapSparkRow('EUR_USD', {
    meta: { regularMarketPrice: 1.10, chartPreviousClose: 1.00, regularMarketTime: 1700000000 },
    indicators: { quote: [{ close: [1.10] }] },
  });
  assert.ok(Math.abs(row.sessionChangePct - 10) < 1e-9);
  assert.equal(row.changeBasis, 'session');
  assert.equal('change24h' in row, false);
  assert.equal('changePct' in row, false);
  assert.equal(row.spreadEstimated, true);
});

test('[SCAN-16] 4h/1d buckets anchor to NY 17:00 (DST aware)', () => {
  const { bucketStart } = forexData._internal;
  // Winter: 17:00 EST = 22:00 UTC. A 4h bucket containing 23:30Z starts 22:00Z.
  assert.equal(new Date(bucketStart(Date.UTC(2026, 0, 15, 23, 30), 4 * 3600000, '4h')).toISOString(), '2026-01-15T22:00:00.000Z');
  // Summer: 17:00 EDT = 21:00 UTC.
  assert.equal(new Date(bucketStart(Date.UTC(2026, 6, 15, 22, 30), 4 * 3600000, '4h')).toISOString(), '2026-07-15T21:00:00.000Z');
  assert.equal(new Date(bucketStart(Date.UTC(2026, 0, 15, 12, 0), 86400000, '1d')).toISOString(), '2026-01-14T22:00:00.000Z');
});

test('[SCAN-17] FX market open follows NY clock across DST', () => {
  const eur = instruments.FOREX_SEED.find((i) => i.symbol === 'EUR_USD');
  // Winter Friday 21:30 UTC = 16:30 EST -> still open (old fixed 21:00 UTC said closed).
  assert.equal(instruments.isMarketOpen(eur, new Date('2026-01-16T21:30:00Z')), true);
  assert.equal(instruments.isMarketOpen(eur, new Date('2026-01-16T22:30:00Z')), false);
  // Summer Friday 21:30 UTC = 17:30 EDT -> closed.
  assert.equal(instruments.isMarketOpen(eur, new Date('2026-07-17T20:30:00Z')), true);
  assert.equal(instruments.isMarketOpen(eur, new Date('2026-07-17T21:30:00Z')), false);
  // Winter Sunday open 22:00 UTC, summer 21:00 UTC.
  assert.equal(instruments.isMarketOpen(eur, new Date('2026-01-18T21:30:00Z')), false);
  assert.equal(instruments.isMarketOpen(eur, new Date('2026-07-19T21:30:00Z')), true);
});

test('[SCAN-17] crypto seed does not fabricate metadata; exchangeInfo mapper is venue-true', () => {
  const pepe = instruments.cryptoSeed().find((i) => i.symbol === 'PEPEUSDT');
  const btc = instruments.cryptoSeed().find((i) => i.symbol === 'BTCUSDT');
  assert.equal(pepe.tickSize, null); assert.equal(btc.maxLeverage, null); assert.equal(pepe.displayPrecision, null);
  const meta = instruments.cryptoMetadataFromExchangeInfo({ symbols: [
    { symbol: 'BTCUSDT', status: 'TRADING', pricePrecision: 2, quantityPrecision: 3, filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.10' }, { filterType: 'LOT_SIZE', stepSize: '0.001', minQty: '0.001' }] },
    { symbol: 'PEPEUSDT', status: 'TRADING', pricePrecision: 8, quantityPrecision: 0, filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.00000001' }, { filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' }] },
  ] });
  assert.notEqual(meta.get('BTCUSDT').tickSize, meta.get('PEPEUSDT').tickSize);
  assert.equal(meta.get('PEPEUSDT').displayPrecision, 8);
});

test('[SCAN-25] invalid timeframe rejected before upstream call; timeout signal passed', async () => {
  let calls = 0; let seenSignal = null;
  const provider = new BinanceMarketDataProvider({ fetchImpl: async (url, opts) => { calls += 1; seenSignal = opts?.signal; return { ok: true, json: async () => [] }; } });
  await assert.rejects(() => provider.getCandlesRange('BTCUSDT', '45m', 0, 1000), /Unsupported timeframe/);
  await assert.rejects(() => provider.getCandles('BTCUSDT', 'bogus'), /Unsupported timeframe/);
  assert.equal(calls, 0);
  await provider.getCandles('BTCUSDT', '15m');
  assert.ok(seenSignal instanceof AbortSignal);
});

test('[SCAN-25] range cap is flagged truncated, not silent', async () => {
  const rows = Array.from({ length: 1500 }, (_, i) => [i * 60000, '1', '1', '1', '1', '1']);
  const provider = new BinanceMarketDataProvider({ fetchImpl: async () => ({ ok: true, json: async () => rows }) });
  const meta = await provider.getCandlesRangeMeta('BTCUSDT', '1m', 0, 10 ** 12, { maxBars: 10 });
  assert.equal(meta.candles.length, 10);
  assert.equal(meta.truncated, true);
});

test('[SCAN-18] watchlist/drawings validation and settings merge', () => {
  assert.equal(persistence.validateWatchlist({}).ok, false);
  assert.equal(persistence.validateWatchlist({ symbols: 'BTCUSDT' }).ok, false);
  assert.equal(persistence.validateWatchlist({ symbols: Array.from({ length: 201 }, (_, i) => `S${i}USDT`) }).ok, false);
  assert.deepEqual(persistence.validateWatchlist({ symbols: ['btcusdt', 'BTCUSDT'] }).symbols, ['BTCUSDT']);
  assert.equal(persistence.validateDrawings({ length: 3 }).ok, false);
  assert.equal(persistence.validateDrawings([{ x: 1 }]).ok, true);
  assert.equal(persistence.validateDrawings(Array.from({ length: 501 }, () => ({}))).ok, false);
  const merged = persistence.mergeSettings({ colors: { bull: '#0f0', bear: '#f00' }, priceType: 'line' }, { colors: { bull: '#0a0' } });
  assert.deepEqual(merged.colors, { bull: '#0a0', bear: '#f00' });
  assert.equal(merged.priceType, 'line');
});

test('[SCAN-14] flat series RSI is 50 in backend', () => {
  const flat = Array(40).fill(100);
  assert.equal(indicators.calcRSI(flat), 50);
  assert.equal(indicators.calcRSISeries(flat).at(-1), 50);
  assert.equal(indicators.calcRSI(Array.from({ length: 40 }, (_, i) => 100 + i)), 100);
});
