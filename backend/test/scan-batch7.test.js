'use strict';
// Batch 7 SCAN: SCAN-01/03/04/14/15/16/19.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const importFrontend = (rel) => import(pathToFileURL(path.join(root, rel)).href);

test('SCAN-01 persistence only after successful per-document load', async () => {
  const u = await importFrontend('frontend/src/components/scanner/scannerState.js');
  assert.equal(u.canPersistScannerDoc('ok'), true);
  assert.equal(u.canPersistScannerDoc('error'), false);
  assert.equal(u.canPersistScannerDoc('loading'), false);
  assert.equal(u.isValidSettingsDoc({}), true);
  assert.equal(u.isValidSettingsDoc([]), false);
  assert.equal(u.isValidSettingsDoc(null), false);
  assert.equal(u.isValidWatchlistDoc([]), true);
  assert.equal(u.isValidWatchlistDoc({}), false);
  const scanner = read('frontend/src/pages/Scanner.jsx');
  assert.ok(!scanner.includes("api.get('/api/settings').catch(() => ({}))"), 'settings failure not swallowed as empty');
  assert.ok(!scanner.includes("api.get('/api/watchlist').catch(() => [])"), 'watchlist failure not swallowed as empty');
  assert.match(scanner, /settingsLoadedRef\.current = settingsRes\.ok/);
  assert.match(scanner, /watchlistLoadedRef\.current = watchlistRes\.ok/);
  assert.match(scanner, /Retry load/);
  assert.match(scanner, /canPersistScannerDoc\(watchlistLoadedRef\.current/);
});

test('SCAN-03 % change bases are labelled; approx24h only TF<=1h vs price 24h ago', async () => {
  const u = await importFrontend('frontend/src/components/scanner/scannerState.js');
  assert.equal(u.changeBasisLabel('24h'), '24h');
  assert.equal(u.changeBasisLabel('session'), 'session');
  assert.equal(u.changeBasisLabel('24h-approx'), '24h≈');
  const now = 1700000000000;
  // hourly candles for 48h, close = 100 + hours-from-start; last close 147,
  // close 24h ago = 123 -> (147-123)/123*100 = 19.512...
  const candles = Array.from({ length: 48 }, (_, i) => ({ time: now - (47 - i) * 3600000, close: 100 + i }));
  const v = u.approx24hChange(candles, '1h', now);
  assert.ok(Math.abs(v - ((147 - 123) / 123) * 100) < 1e-9, `approx24h ${v}`);
  assert.equal(u.approx24hChange(candles, '1d', now), null, 'daily TF cannot claim 24h');
  assert.equal(u.approx24hChange(candles.slice(-10), '1h', now), null, 'history must reach 24h back');
  const cell = read('frontend/src/components/scanner/CoinCell.jsx');
  assert.ok(!cell.includes('closes[closes.length - 2]'), 'no previous-candle % fallback');
  assert.match(cell, /pctBasis/);
  const fx = read('backend/forexData.js');
  assert.ok(!fx.includes('change24h: changePct'), 'session change not aliased to change24h');
  assert.match(fx, /sessionChangePct: changePct/);
  assert.match(fx, /changeBasis: 'session'/);
  const terminal = read('frontend/src/pages/Terminal.jsx');
  assert.match(terminal, /isForex \? 'Session change' : '24h change'/);
});

test('SCAN-04/19 dead signal layer + calculator removed; marketing honest', () => {
  for (const rel of [
    'frontend/src/components/scanner/CoinModal.jsx',
    'frontend/src/components/scanner/CoinRow.jsx',
    'frontend/src/components/scanner/modalCanvas.js',
    'frontend/src/components/scanner/positionCalc.js',
    'frontend/src/utils/scannerIndicators.js',
    'frontend/src/pages/settings/tabs/FiltersTab.jsx',
    'frontend/src/pages/settings/tabs/AppearanceTab.jsx',
    'frontend/src/pages/settings/tabs/IndicatorsTab.jsx',
  ]) assert.equal(fs.existsSync(path.join(root, rel)), false, `${rel} deleted`);
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (
    e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  for (const file of walk(path.join(root, 'frontend/src'))) {
    if (!/\.(jsx|js)$/.test(file)) continue;
    const src = fs.readFileSync(file, 'utf8');
    assert.ok(!/from '[^']*(CoinModal|CoinRow|scannerIndicators|positionCalc|modalCanvas)'/.test(src), `no dead import in ${file}`);
  }
  for (const rel of ['frontend/src/pages/Features.jsx', 'frontend/src/pages/Home.jsx', 'frontend/src/pages/Register.jsx']) {
    assert.ok(!/divergence/i.test(read(rel)), `${rel} no divergence claim`);
  }
});

test('SCAN-14 flat RSI is null everywhere (never 100, never masked 0)', async () => {
  const ind = await importFrontend('frontend/src/utils/indicators.js');
  const flat = ind.rsiSeries(Array(40).fill(100), 14);
  assert.ok(flat.every((v) => v === null), `flat RSI null: ${flat.slice(-3)}`);
  const rising = ind.rsiSeries(Array.from({ length: 40 }, (_, i) => 100 + i), 14);
  assert.equal(rising.at(-1), 100, 'all-gains RSI is 100');
  const ctx = require('../aiMarketContext');
  assert.equal(ctx._internal.calcRSI(Array(40).fill(1.1), 14), null);
  assert.equal(ctx._internal.calcRSI(Array.from({ length: 40 }, (_, i) => 1 + i * 0.01), 14), 100);
  const hook = read('frontend/src/hooks/useAiAnalysis.js');
  assert.ok(!hook.includes('al === 0 ? 100'), 'hook flat RSI not 100');
  assert.ok(!hook.includes('.at(-1) || 0'), 'hook does not mask null indicator as 0');
  assert.ok(!read('backend/server.js').includes('function dashCalcRSI'), 'dead dashCalcRSI removed');
});

test('SCAN-15 EMA/MACD warmup nulls + frontend/backend MACD parity', async () => {
  const ind = await importFrontend('frontend/src/utils/indicators.js');
  const closes = Array.from({ length: 80 }, (_, i) => 100 + Math.sin(i / 3) * 5 + i * 0.1);
  const ema20 = ind.emaSeries(closes, 20);
  assert.ok(ema20.slice(0, 19).every((v) => v === null), 'EMA warmup null');
  assert.ok(Number.isFinite(ema20[19]));
  const m = ind.macdSeries(closes, 12, 26, 9);
  assert.ok(m.macd.slice(0, 25).every((v) => v === null), 'MACD null before slow seed');
  assert.ok(Number.isFinite(m.macd[25]));
  assert.ok(m.signal.slice(0, 33).every((v) => v === null), 'signal null before seed');
  assert.ok(Number.isFinite(m.signal[33]) && Number.isFinite(m.hist[33]));
  const backend = require('../utils/indicators');
  const b = backend.calcMACD(closes, 12, 26, 9);
  assert.ok(Math.abs(m.macd.at(-1) - b.macd) < 1e-9, 'macd parity');
  assert.ok(Math.abs(m.signal.at(-1) - b.signal) < 1e-9, 'signal parity');
  assert.ok(Math.abs(m.hist.at(-1) - b.hist) < 1e-9, 'hist parity');
  const chartInd = read('frontend/src/components/chart/chartIndicators.js');
  assert.match(chartInd, /v == null \|\| !Number\.isFinite\(v\)\) return \{ time: candles\[i\]\.time \}/, 'hist whitespace on warmup');
});

// ── SCAN-16 forexData with stubbed Yahoo ──────────────────────────────────
const forexData = require('../forexData');
function yahooChart(bars, meta = {}) {
  return {
    chart: {
      result: [{
        meta: { regularMarketPrice: bars.at(-1)?.close, chartPreviousClose: bars[0]?.close, regularMarketTime: Math.floor((bars.at(-1)?.time || Date.now()) / 1000), ...meta },
        timestamp: bars.map((b) => Math.floor(b.time / 1000)),
        indicators: { quote: [{ open: bars.map((b) => b.open), high: bars.map((b) => b.high), low: bars.map((b) => b.low), close: bars.map((b) => b.close), volume: bars.map((b) => b.volume || 0) }] },
      }],
    },
  };
}
function stubFetch(handler) {
  const orig = global.fetch;
  global.fetch = handler;
  return () => { global.fetch = orig; forexData.clearCache(); };
}
const jsonRes = (data, ok = true, status = 200) => ({ ok, status, text: async () => JSON.stringify(data) });

test('SCAN-16 weekend synthetic bar at current bucket, flagged stale/asOf', async () => {
  forexData.clearCache();
  const now = Date.now();
  const step = 3600000;
  const curBucket = Math.floor(now / step) * step;
  // last real bar 3 days ago (weekend), hourly
  const lastReal = curBucket - 72 * step;
  const bars = Array.from({ length: 50 }, (_, i) => {
    const t = lastReal - (49 - i) * step;
    return { time: t, open: 1.1, high: 1.101, low: 1.099, close: 1.1 + i * 0.0001, volume: 0 };
  });
  const restore = stubFetch(async () => jsonRes(yahooChart(bars)));
  try {
    const out = await forexData.getCandles('EUR_USD', '1h', { limit: 50 });
    const last = out.at(-1);
    assert.equal(last.synthetic, true);
    assert.equal(last.stale, true);
    assert.equal(last.time, curBucket, 'synthetic bar at current bucket, not Saturday');
    assert.equal(last.asOf, lastReal);
  } finally { restore(); }
});

test('SCAN-16 range truncation keeps newest + meta; partial not cached', async () => {
  forexData.clearCache();
  const step = 3600000;
  const end = Math.floor(Date.now() / step) * step;
  const start = end - 100 * step;
  const bars = Array.from({ length: 101 }, (_, i) => ({ time: start + i * step, open: 1.1, high: 1.101, low: 1.099, close: 1.1, volume: 0 }));
  let calls = 0;
  let meta = null;
  const restore = stubFetch(async () => { calls += 1; return jsonRes(yahooChart(bars)); });
  try {
    const out = await forexData.getCandlesRange('EUR_USD', '1h', start, end, { maxBars: 10, onMeta: (m) => { meta = m; } });
    assert.equal(out.length, 10);
    assert.equal(out.at(-1).time, end, 'newest retained');
    assert.equal(meta.truncated, true);
    assert.ok(meta.droppedBars >= 90);
    assert.equal(meta.bucketAlignment, 'UTC');
  } finally { restore(); }

  // partial: first chunk ok, later chunk fails -> partial meta, not cached
  forexData.clearCache();
  calls = 0; meta = null;
  const restore2 = stubFetch(async (url) => {
    calls += 1;
    if (calls === 1) return jsonRes(yahooChart(bars));
    return jsonRes({ chart: { error: { description: 'boom' } } }, false, 500);
  });
  try {
    // 1d chunks are 730 days with unlimited lookback; ~4y -> multiple chunks
    const out = await forexData.getCandlesRange('EUR_USD', '1d', end - 1500 * 86400000, end, { maxBars: 20000, onMeta: (m) => { meta = m; } });
    assert.ok(out.length > 0);
    assert.equal(meta.partial, true);
    assert.ok(meta.failedChunks >= 1);
    const callsAfterFirst = calls;
    await forexData.getCandlesRange('EUR_USD', '1d', end - 1500 * 86400000, end, { maxBars: 20000 });
    assert.ok(calls > callsAfterFirst, 'partial result re-fetched, not cached as complete');
  } finally { restore2(); }
});

test('SCAN-16 ticker session basis + stale-on-error only when opted in', async () => {
  forexData.clearCache();
  const spark = {
    spark: {
      result: [{
        symbol: 'EURUSD=X',
        response: [{ meta: { symbol: 'EURUSD=X', regularMarketPrice: 1.12, chartPreviousClose: 1.10, regularMarketTime: Math.floor(Date.now() / 1000), currency: 'USD' }, indicators: { quote: [{ close: [1.12] }] } }],
      }],
    },
  };
  let fail = false;
  const restore = stubFetch(async () => (fail ? jsonRes({}, false, 500) : jsonRes(spark)));
  try {
    const rows = await forexData.getTickers(['EUR_USD']);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].changeBasis, 'session');
    assert.ok(Math.abs(rows[0].sessionChangePct - ((1.12 - 1.10) / 1.10) * 100) < 1e-9);
    assert.equal(rows[0].change24h, undefined, 'no change24h alias');
    assert.equal(rows[0].spreadEstimated, true);
    fail = true;
    // expire TTL by waiting is slow; instead clear only via new symbol path:
    // getTicker must throw on failure for an uncached symbol
    await assert.rejects(() => forexData.getTicker('GBP_USD'));
    const staleRows = await forexData.getTickers(['EUR_USD'], { allowStale: true });
    assert.equal(staleRows.length, 1, 'display path may serve flagged stale');
  } finally { restore(); }
  const dash = read('frontend/src/pages/DashboardDetails.jsx');
  assert.ok(!dash.includes('Live OANDA pricing'), 'dashboard does not claim OANDA pricing for Yahoo estimates');
  assert.match(dash, /estimated bid \/ ask/);
});
