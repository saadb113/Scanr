// Chart market-data helpers for the Scanr chart module.
//
// Altrady's chart (checked live) pulls candles from Coinray's paid market-data
// API: REST `api.coinray.eu/api/v2/candles/open?symbol=BIFU_USDT_BTC&resolution=240`
// for history plus a Coinray WebSocket stream for the live bar. Scanr uses its
// own free feed instead: Binance public klines (futures + spot), Bybit public
// klines and the backend Yahoo feed for forex. Binance caps one response at
// 1000 bars, so deeper history is pulled by walking backwards with endTime.

import { api } from '../../api/client';

export const CHART_TIMEFRAMES = [
  { label: '1m', binance: '1m', bybit: '1', minutes: 1 },
  { label: '3m', binance: '3m', bybit: '3', minutes: 3 },
  { label: '5m', binance: '5m', bybit: '5', minutes: 5 },
  { label: '15m', binance: '15m', bybit: '15', minutes: 15 },
  { label: '30m', binance: '30m', bybit: '30', minutes: 30 },
  { label: '1h', binance: '1h', bybit: '60', minutes: 60 },
  { label: '2h', binance: '2h', bybit: '120', minutes: 120 },
  { label: '4h', binance: '4h', bybit: '240', minutes: 240 },
  { label: '1d', binance: '1d', bybit: 'D', minutes: 1440 },
  { label: '1w', binance: '1w', bybit: 'W', minutes: 10080 },
];

export const INITIAL_HISTORY = 1500;
export const OLDER_PAGE = 1000;
export const MAX_HISTORY = 20000;
export const LIVE_POLL_LIMIT = 300;

const BINANCE_FAPI = 'https://fapi.binance.com';
const BINANCE_SPOT = 'https://api.binance.com';
const BINANCE_DEMO_FAPI = 'https://demo-fapi.binance.com';
const BINANCE_DEMO_SPOT = 'https://demo-api.binance.com';
const BYBIT_MAIN = 'https://api.bybit.com';
const BYBIT_DEMO = 'https://api-demo.bybit.com';
const PAGE = 1000;

export function timeframeSpec(label) {
  return CHART_TIMEFRAMES.find((t) => t.label === label) || CHART_TIMEFRAMES[1];
}

export function barSecondsFor(label) {
  return timeframeSpec(label).minutes * 60;
}

export function normaliseBinanceRows(rows) {
  return (rows || [])
    .map((row) => ({
      time: Math.floor(Number(row[0]) / 1000),
      open: Number(row[1]),
      high: Number(row[2]),
      low: Number(row[3]),
      close: Number(row[4]),
      volume: Number(row[5]),
    }))
    .filter((c) => Number.isFinite(c.time) && c.time > 0 && Number.isFinite(c.close) && c.close > 0);
}

export function dedupeCandles(candles) {
  const out = [];
  for (const candle of [...candles].sort((a, b) => a.time - b.time)) {
    if (!out.length || out[out.length - 1].time !== candle.time) out.push(candle);
    else out[out.length - 1] = candle;
  }
  return out;
}

export function mergeCandleSets(base, incoming) {
  const byTime = new Map();
  for (const c of base || []) byTime.set(c.time, c);
  for (const c of incoming || []) byTime.set(c.time, c);
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

function binanceBase(spot, testnet) {
  if (spot) return testnet ? BINANCE_DEMO_SPOT : BINANCE_SPOT;
  return testnet ? BINANCE_DEMO_FAPI : BINANCE_FAPI;
}

async function fetchCryptoPage({ exchange, category, testnet, symbol, timeframe, limit, endTimeMs }) {
  const tf = timeframeSpec(timeframe);
  const sym = String(symbol || '').toUpperCase();
  const ask = Math.max(1, Math.min(PAGE, Math.floor(limit || PAGE)));

  if (exchange === 'binance') {
    const spot = category === 'spot';
    const q = new URLSearchParams({ symbol: sym, interval: tf.binance, limit: String(ask) });
    if (endTimeMs) q.set('endTime', String(Math.max(0, Math.floor(endTimeMs))));
    const request = async (isSpot) => {
      const r = await fetch(`${binanceBase(isSpot, testnet)}${isSpot ? '/api/v3/klines' : '/fapi/v1/klines'}?${q.toString()}`);
      if (!r.ok) throw new Error(`klines fetch failed (${r.status})`);
      return r.json();
    };
    // CHART-07: never silently substitute futures data for a spot chart —
    // the label must match the data. Spot failure is a loud error.
    const data = await request(spot);
    const rows = normaliseBinanceRows(data);
    return { rows, rawCount: Array.isArray(data) ? data.length : 0 };
  }

  if (exchange !== 'bybit') {
    throw new Error(`Unknown exchange "${exchange}" — expected binance, bybit, oanda or forex.`);
  }
  // CHART-07: honour the requested Bybit category; unsupported categories
  // error explicitly instead of silently substituting linear.
  const bybitCategory = ['linear', 'spot', 'inverse'].includes(category) ? category : null;
  if (!bybitCategory) throw new Error(`Unsupported Bybit category "${category}" — expected linear, spot or inverse.`);
  const base = testnet ? BYBIT_DEMO : BYBIT_MAIN;
  const q = new URLSearchParams({ category: bybitCategory, symbol: sym, interval: tf.bybit, limit: String(ask) });
  if (endTimeMs) q.set('end', String(Math.max(0, Math.floor(endTimeMs))));
  const r = await fetch(`${base}/v5/market/kline?${q.toString()}`);
  if (!r.ok) throw new Error(`Bybit klines fetch failed (${r.status})`);
  const data = await r.json();
  if (data?.retCode !== 0) throw new Error(data?.retMsg || 'Bybit klines failed');
  const list = data?.result?.list || [];
  const rows = list
    .map((row) => ({
      time: Math.floor(Number(row[0]) / 1000),
      open: Number(row[1]), high: Number(row[2]), low: Number(row[3]), close: Number(row[4]), volume: Number(row[5]),
    }))
    .filter((c) => Number.isFinite(c.time) && c.time > 0 && Number.isFinite(c.close) && c.close > 0)
    .sort((a, b) => a.time - b.time);
  return { rows, rawCount: list.length };
}

async function fetchForexRows({ symbol, timeframe, limit, before }) {
  const tf = timeframeSpec(timeframe);
  let url = `/api/market/candles?assetClass=forex&symbol=${encodeURIComponent(symbol)}&timeframe=${encodeURIComponent(timeframe)}&limit=${Math.min(5000, limit)}`;
  if (before) {
    const spanMs = Math.min(5000, limit) * tf.minutes * 60 * 1000;
    const toMs = before * 1000;
    const fromMs = toMs - spanMs;
    url += `&from=${encodeURIComponent(new Date(fromMs).toISOString())}&to=${encodeURIComponent(new Date(toMs).toISOString())}`;
  }
  const res = await api.get(url);
  return (res?.candles || [])
    .map((c) => {
      const raw = Number(c.time);
      const sec = raw > 1e11 ? Math.floor(raw / 1000) : Math.floor(raw);
      return { time: sec, open: Number(c.open), high: Number(c.high), low: Number(c.low), close: Number(c.close), volume: Number(c.volume) || 0 };
    })
    .filter((c) => Number.isFinite(c.time) && c.time > 0 && Number.isFinite(c.close) && c.close > 0 && (!before || c.time < before));
}

/**
 * Load a deep block of candles. `before` (unix seconds) asks for the block
 * immediately older than that timestamp (used by "load older history" / scroll-left).
 * Returns { candles, hasMore } sorted oldest → newest.
 */
export async function fetchInitialCandles({
  exchange, category = 'linear', testnet = false, symbol, timeframe, count = INITIAL_HISTORY, before = null,
}) {
  const want = Math.max(1, Math.min(MAX_HISTORY, Math.floor(Number(count) || INITIAL_HISTORY)));
  const isForex = exchange === 'oanda' || exchange === 'forex';
  if (!symbol) return { candles: [], hasMore: false };

  if (isForex) {
    const rows = dedupeCandles(await fetchForexRows({ symbol, timeframe, limit: want, before }));
    const candles = rows.slice(-want);
    const hasMore = before ? candles.length > 0 : candles.length >= Math.min(want, 200);
    return { candles, hasMore };
  }

  let remaining = want;
  let endTimeMs = before ? before * 1000 - 1 : null;
  const byTime = new Map();
  let exhausted = false;
  const maxPages = Math.ceil(want / PAGE) + 1;
  for (let page = 0; page < maxPages && remaining > 0; page += 1) {
    const ask = Math.min(PAGE, remaining);
    // eslint-disable-next-line no-await-in-loop
    const { rows } = await fetchCryptoPage({ exchange, category, testnet, symbol, timeframe, limit: ask, endTimeMs });
    if (!rows.length) { exhausted = true; break; }
    for (const c of rows) byTime.set(c.time, c);
    remaining = want - byTime.size;
    if (rows.length < ask) { exhausted = true; break; }
    const oldest = rows[0].time;
    endTimeMs = oldest * 1000 - 1;
  }
  let candles = dedupeCandles([...byTime.values()]);
  if (before) candles = candles.filter((c) => c.time < before);
  candles = candles.slice(-want);
  // If fewer than asked for came back we've reached the venue's earliest bar.
  const hasMore = !exhausted && candles.length >= Math.min(want, 50);
  return { candles, hasMore };
}

/** Latest candles only (for the live refresh poll). */
export async function pollLatestCandles({
  exchange, category = 'linear', testnet = false, symbol, timeframe, limit = LIVE_POLL_LIMIT,
}) {
  const isForex = exchange === 'oanda' || exchange === 'forex';
  if (!symbol) return [];
  if (isForex) return dedupeCandles(await fetchForexRows({ symbol, timeframe, limit, before: null }));
  const { rows } = await fetchCryptoPage({ exchange, category, testnet, symbol, timeframe, limit, endTimeMs: null });
  return dedupeCandles(rows);
}
