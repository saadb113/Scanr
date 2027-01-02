'use strict';
// Shared backend screener cache: math parity with the frontend core, dedupe,
// upstream call budget, progressive metrics build and per-timeframe caching.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..', '..');
const math = require(path.join(root, 'backend/utils/screenerMath.js'));
const service = require(path.join(root, 'backend/utils/screenerService.js'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const jsonRes = (data) => ({ ok: true, status: 200, json: async () => data });

function makeKlines(limit = 220) {
  const out = [];
  for (let i = 0; i < limit; i += 1) {
    const base = 100 + i * 0.35 + Math.sin(i / 6) * 1.8;
    out.push([
      1700000000000 + i * 3600000,
      String(base), String(base + 1.2), String(base - 0.9), String(base + 0.45), String(100 + (i % 17) * 9),
    ]);
  }
  return out;
}

let calls = [];
function installMockFetch() {
  global.fetch = async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.includes('/fapi/v1/ticker/24hr')) {
      return jsonRes([
        { symbol: 'BTCUSDT', lastPrice: '50000', priceChangePercent: '2.5', highPrice: '51000', lowPrice: '49000', quoteVolume: '900000000', volume: '20000', count: '1200' },
        { symbol: 'ETHUSDT', lastPrice: '3000', priceChangePercent: '-1.2', highPrice: '3100', lowPrice: '2950', quoteVolume: '400000000', volume: '150000', count: '900' },
        { symbol: 'SOLUSDT', lastPrice: '150', priceChangePercent: '4.1', highPrice: '155', lowPrice: '141', quoteVolume: '100000000', volume: '700000', count: '800' },
        { symbol: 'DEADBTC', lastPrice: '0.1', priceChangePercent: '0', highPrice: '1', lowPrice: '1', quoteVolume: '1', volume: '1', count: '1' },
      ]);
    }
    if (u.includes('/fapi/v1/premiumIndex')) {
      return jsonRes([
        { symbol: 'BTCUSDT', lastFundingRate: '0.0001', markPrice: '50010', indexPrice: '49995', nextFundingTime: 1800000000000 },
        { symbol: 'ETHUSDT', lastFundingRate: '-0.0002', markPrice: '3001', indexPrice: '2999', nextFundingTime: 1800000000000 },
        { symbol: 'SOLUSDT', lastFundingRate: '0.00005', markPrice: '150.1', indexPrice: '150', nextFundingTime: 1800000000000 },
      ]);
    }
    if (u.includes('coinGecko'.toLowerCase()) || u.includes('api.coingecko.com')) {
      if (u.includes('/coins/markets')) {
        return jsonRes([
          { symbol: 'btc', market_cap: 1e12, ath_change_percentage: -12.5, price_change_percentage_1h_in_currency: 0.4, price_change_percentage_7d_in_currency: 5.1, price_change_percentage_30d_in_currency: 11.2 },
          { symbol: 'eth', market_cap: 3.6e11, ath_change_percentage: -30, price_change_percentage_1h_in_currency: -0.2, price_change_percentage_7d_in_currency: 2.2, price_change_percentage_30d_in_currency: 4.4 },
        ]);
      }
      return jsonRes({ data: { market_cap_percentage: { btc: 55.5 } } });
    }
    if (u.includes('/fapi/v1/openInterest?')) return jsonRes({ openInterest: '1200' });
    if (u.includes('globalLongShortAccountRatio')) return jsonRes([{ longShortRatio: '1.85' }]);
    if (u.includes('openInterestHist')) {
      const rows = Array.from({ length: 25 }, (_, i) => ({ sumOpenInterestValue: String(1000 + i * 10) }));
      return jsonRes(rows);
    }
    if (u.includes('/fapi/v1/klines') || u.includes('/api/v3/klines')) {
      const m = u.match(/limit=(\d+)/);
      return jsonRes(makeKlines(Number(m?.[1] || 220)));
    }
    if (u.includes('/api/v3/ticker/24hr')) {
      return jsonRes([
        { symbol: 'BTCUSDC', lastPrice: '50001', priceChangePercent: '2.4', highPrice: '51000', lowPrice: '49000', quoteVolume: '5000000' },
      ]);
    }
    const err = new Error('unmocked ' + u);
    throw err;
  };
}

test('backend screener maths mirror frontend screenerCore', async () => {
  const core = await import(pathToFileURL(path.join(root, 'frontend/src/components/scanner/screenerCore.js')).href);
  const candles = Array.from({ length: 220 }, (_, i) => {
    const base = 100 + Math.sin(i / 7) * 6 + i * 0.15;
    return { open: base - 0.4, high: base + 1.3, low: base - 1.1, close: base + 0.3, volume: 1000 + (i % 13) * 37 };
  });
  const a = { ...math.candleMetrics(candles), ...math.technicalMetrics(candles) };
  const b = { ...core.candleMetrics(candles), ...core.technicalMetrics(candles) };
  assert.deepEqual(a, b);
  for (const row of [
    { emaTrend: 'bullish', rsi: 65, price: 100, macdHist: 1, ema50vs200: 4 },
    { emaTrend: 'bearish', rsi: 35, price: 100, macdHist: -1, ema50vs200: -4 },
    { rsi: 50 },
  ]) {
    assert.deepEqual(math.ratingScore(row), core.ratingScore(row));
  }
  const tickers = [{ symbol: 'BTCUSDT', lastPrice: '50000', priceChangePercent: '2.5', highPrice: '51000', lowPrice: '49000', quoteVolume: '900000000', volume: '20000', count: '1200' }];
  const premium = [{ symbol: 'BTCUSDT', lastFundingRate: '0.0001', markPrice: '50010', indexPrice: '49995' }];
  assert.deepEqual(math.mergeBinanceRows(tickers, premium), core.mergeBinanceRows(tickers, premium));
});

test('market endpoint: shared base rows + enrichment, in-flight dedupe', async () => {
  installMockFetch();
  calls = [];
  service._configureLimiter({ maxActive: 24, minGapMs: 0 });
  service._resetCaches();

  // Two simultaneous first requests share one upstream fetch.
  const [a, b] = await Promise.all([
    service.getMarketPayload({ exchange: 'Binance', quote: 'USDT' }),
    service.getMarketPayload({ exchange: 'Binance', quote: 'USDT' }),
  ]);
  assert.equal(a.rows.length, 3, 'USDT futures rows only');
  assert.equal(b.rows.length, 3);
  const btc = a.rows.find((r) => r.symbol === 'BTCUSDT');
  assert.equal(btc.marketCap, 1e12);
  assert.equal(btc.btcDom, 55.5);
  assert.equal(btc.sector, 'Layer 1');
  assert.equal(btc.fromAthPct, -12.5);
  assert.equal(btc.funding, 0.01);
  assert.equal(calls.filter((u) => u.includes('/fapi/v1/ticker/24hr')).length, 1, 'ticker fetched once');
  assert.equal(calls.filter((u) => u.includes('/fapi/v1/premiumIndex')).length, 1, 'premium fetched once');
  assert.equal(calls.filter((u) => u.includes('api.coingecko.com') && !u.includes('category=')).length, 2, 'CoinGecko enrichment cached once (sector categories fetch in background)');

  // Cached: another call adds zero upstream calls.
  const before = calls.length;
  const again = await service.getMarketPayload({ exchange: 'Binance', quote: 'USDT' });
  assert.equal(again.rows.length, 3);
  assert.equal(calls.length, before, 'served from cache');

  // Quote switch uses the spot path and never invents funding.
  const spot = await service.getMarketPayload({ exchange: 'Binance', quote: 'USDC' });
  assert.equal(spot.rows.length, 1);
  assert.equal(spot.rows[0].funding, null);

  await assert.rejects(() => service.getMarketPayload({ exchange: 'HTX', quote: 'USDT' }), /Unsupported exchange/);
});

test('metrics endpoint: progressive shared build, dedupe, per-timeframe cache', async () => {
  installMockFetch();
  calls = [];
  service._configureLimiter({ maxActive: 24, minGapMs: 0 });
  service._resetCaches();

  // Warm the base rows (as the market call would).
  await service.getMarketPayload({ exchange: 'Binance', quote: 'USDT' });
  const afterMarket = calls.length;
  let payload = service.getMetricsPayload({ exchange: 'Binance', quote: 'USDT' }, '4h');
  assert.equal(payload.ok, true);
  assert.equal(payload.tf, '4h');
  assert.equal(payload.pending, true, 'first call returns immediately while building');

  // Concurrent poll returns the same in-flight build (no duplicate requests).
  service.getMetricsPayload({ exchange: 'Binance', quote: 'USDT' }, '4h');

  let guard = 0;
  while (payload.pending && guard < 300) { await sleep(15); guard += 1; payload = service.getMetricsPayload({ exchange: 'Binance', quote: 'USDT' }, '4h'); }
  assert.equal(payload.pending, false, 'build finished');
  assert.equal(payload.coreReady, true);
  assert.equal(payload.dotsReady, true);
  assert.equal(payload.derivReady, true);
  const btc = payload.coreByTf['4h'].BTCUSDT;
  assert.ok(btc && typeof btc.rsi === 'number');
  assert.ok(typeof btc.emaTrend === 'string' || btc.emaTrend === null);
  assert.ok(typeof btc.adx === 'number' || btc.adx === null);
  assert.equal(typeof payload.dots.BTCUSDT['4h'], 'number');
  for (const tf of ['15m', '1h', '4h', '12h', '1d', '1w']) assert.ok(tf in payload.dots.BTCUSDT, `dot ${tf}`);
  assert.equal(payload.deriv.BTCUSDT.longShort, 1.85);
  assert.ok(payload.deriv.BTCUSDT.oiChange1h > 0);

  const built = calls.slice(afterMarket);
  const klines = built.filter((u) => u.includes('/fapi/v1/klines'));
  // 3 symbols core + 3 symbols × 6 dot timeframes.
  assert.equal(klines.length, 3 + 18);
  assert.equal(built.filter((u) => u.includes('/fapi/v1/openInterest?')).length, 3);
  assert.equal(built.filter((u) => u.includes('globalLongShortAccountRatio')).length, 3);
  assert.equal(built.filter((u) => u.includes('openInterestHist')).length, 3);

  // Fresh cache: no more upstream calls.
  const countBefore = calls.length;
  const cached = service.getMetricsPayload({ exchange: 'Binance', quote: 'USDT' }, '4h');
  assert.equal(cached.pending, false);
  assert.equal(calls.length, countBefore, 'cached metrics add zero upstream calls');

  // New timeframe builds only its own core klines; dots + derivatives are shared.
  const before1d = calls.length;
  let p1d = service.getMetricsPayload({ exchange: 'Binance', quote: 'USDT' }, '1d');
  guard = 0;
  while (p1d.pending && guard < 300) { await sleep(15); guard += 1; p1d = service.getMetricsPayload({ exchange: 'Binance', quote: 'USDT' }, '1d'); }
  assert.equal(p1d.pending, false);
  const added = calls.slice(before1d);
  assert.equal(added.length, 3, '1d only fetches the 3 core klines');
  assert.ok(added.every((u) => u.includes('/fapi/v1/klines') && u.includes('interval=1d')));

  // Non-futures quote never builds derivatives (not applicable), so that part is ready immediately.
  const spot = service.getMetricsPayload({ exchange: 'Binance', quote: 'USDC' }, '4h');
  assert.equal(spot.derivReady, true);
  assert.deepEqual(spot.deriv, {});
  service._resetCaches();
});
