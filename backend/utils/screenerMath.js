'use strict';
// Mirror of frontend/src/components/scanner/screenerCore.js for the backend
// screener service (CommonJS). Parity is checked by
// backend/test/screener-cache.test.js — keep both copies in sync.

// Screener core — pure metrics/filter/sort logic (unit-tested from backend).
// Data sources are real public market APIs (Binance USD-M futures ticker/24hr
// + premiumIndex + klines; backend forex tickers/candles). Metrics that a
// venue does not provide stay null and render as "—", never invented.

const SCREENER_TIMEFRAMES = ['5m', '15m', '30m', '1h', '2h', '4h', '1d', '1w'];

const SCREENER_COLUMNS = [
  { id: 'symbol', label: 'Symbol', sortable: true },
  { id: 'price', label: 'Price', sortable: true, numeric: true },
  { id: 'change24h', label: '24h %', sortable: true, numeric: true },
  { id: 'changeTf', label: 'TF %', sortable: true, numeric: true },
  { id: 'quoteVolume', label: 'Volume 24h', sortable: true, numeric: true },
  { id: 'trades', label: 'Trades 24h', sortable: true, numeric: true },
  { id: 'funding', label: 'Funding %', sortable: true, numeric: true },
  { id: 'rsi', label: 'RSI 14', sortable: true, numeric: true },
  { id: 'emaTrend', label: 'EMA trend', sortable: true },
  { id: 'macdHist', label: 'MACD hist', sortable: true, numeric: true },
  { id: 'atrPct', label: 'ATR %', sortable: true, numeric: true },
  { id: 'volSurge', label: 'Vol surge', sortable: true, numeric: true },
  { id: 'rangePos', label: '24h range', sortable: true, numeric: true },
  { id: 'spark', label: 'Trend', sortable: false },
];

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

// ── Indicator maths on closes/candles (candles: {open,high,low,close,volume}) ──
function emaLast(values, period) {
  if (!values.length || values.length < period) return null;
  const k = 2 / (period + 1);
  let e = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < values.length; i += 1) e = values[i] * k + e * (1 - k);
  return e;
}

function rsiLast(closes, period = 14) {
  if (closes.length < period + 1) return null;
  let gain = 0; let loss = 0;
  for (let i = 1; i <= period; i += 1) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gain += d; else loss -= d;
  }
  gain /= period; loss /= period;
  for (let i = period + 1; i < closes.length; i += 1) {
    const d = closes[i] - closes[i - 1];
    gain = (gain * (period - 1) + Math.max(d, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-d, 0)) / period;
  }
  if (loss === 0) return gain === 0 ? 50 : 100;
  return 100 - 100 / (1 + gain / loss);
}

function macdHistLast(closes) {
  if (closes.length < 35) return null;
  const emaSeries = (period) => {
    const k = 2 / (period + 1);
    const out = new Array(closes.length).fill(null);
    let e = closes.slice(0, period).reduce((a, b) => a + b, 0) / period;
    out[period - 1] = e;
    for (let i = period; i < closes.length; i += 1) { e = closes[i] * k + e * (1 - k); out[i] = e; }
    return out;
  };
  const fast = emaSeries(12); const slow = emaSeries(26);
  const macd = closes.map((_, i) => (fast[i] == null || slow[i] == null ? null : fast[i] - slow[i]))
    .filter((v) => v != null);
  const signal = emaLast(macd, 9);
  if (signal == null || !macd.length) return null;
  return macd[macd.length - 1] - signal;
}

function atrPctLast(candles, period = 14) {
  if (candles.length < period + 1) return null;
  const trs = [];
  for (let i = 1; i < candles.length; i += 1) {
    const c = candles[i]; const p = candles[i - 1];
    trs.push(Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close)));
  }
  let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < trs.length; i += 1) atr = (atr * (period - 1) + trs[i]) / period;
  const close = candles[candles.length - 1].close;
  return close > 0 ? (atr / close) * 100 : null;
}

// Metrics from one symbol's candles at the selected timeframe.
function candleMetrics(candles) {
  if (!Array.isArray(candles) || candles.length < 20) return {};
  const closes = candles.map((c) => c.close);
  const last = closes[closes.length - 1];
  const prev = closes[closes.length - 2];
  const ema20 = emaLast(closes, 20);
  const ema50 = emaLast(closes, 50);
  const ema200 = emaLast(closes, 200);
  const vols = candles.map((c) => c.volume || 0);
  const avgVol = vols.slice(-21, -1).reduce((a, b) => a + b, 0) / Math.max(1, Math.min(20, vols.length - 1));
  const priorHigh = Math.max(...candles.slice(-21, -1).map((c) => c.high));
  const priorLow = Math.min(...candles.slice(-21, -1).map((c) => c.low));
  let emaTrend = null;
  if (ema20 != null && ema50 != null) {
    if (last > ema20 && ema20 > ema50 && (ema200 == null || ema50 > ema200)) emaTrend = 'bullish';
    else if (last < ema20 && ema20 < ema50 && (ema200 == null || ema50 < ema200)) emaTrend = 'bearish';
    else emaTrend = 'mixed';
  }
  return {
    changeTf: prev > 0 ? ((last - prev) / prev) * 100 : null,
    rsi: rsiLast(closes),
    ema20, ema50, ema200, emaTrend,
    distEma50Pct: ema50 > 0 ? ((last - ema50) / ema50) * 100 : null,
    macdHist: macdHistLast(closes),
    atrPct: atrPctLast(candles),
    volSurge: avgVol > 0 ? vols[vols.length - 1] / avgVol : null,
    breakout: last > priorHigh ? 'up' : last < priorLow ? 'down' : null,
    spark: closes.slice(-30).map((v) => Number(Number(v).toPrecision(6))), // perf: trim float payload
  };
}

// Merge Binance ticker/24hr + premiumIndex rows into screener rows.
function mergeBinanceRows(tickers, premium) {
  const prem = new Map((premium || []).map((p) => [p.symbol, p]));
  return (tickers || [])
    .filter((t) => t && typeof t.symbol === 'string' && t.symbol.endsWith('USDT'))
    .map((t) => {
      const p = prem.get(t.symbol) || {};
      const price = num(t.lastPrice);
      const high = num(t.highPrice); const low = num(t.lowPrice);
      return {
        symbol: t.symbol,
        base: t.symbol.replace(/USDT$/, ''),
        price,
        change24h: num(t.priceChangePercent),
        high24h: high,
        low24h: low,
        quoteVolume: num(t.quoteVolume),
        baseVolume: num(t.volume),
        trades: num(t.count),
        funding: num(p.lastFundingRate) != null ? num(p.lastFundingRate) * 100 : null,
        markPrice: num(p.markPrice),
        indexPrice: num(p.indexPrice),
        nextFundingTime: num(p.nextFundingTime),
        rangePos: price != null && high != null && low != null && high > low
          ? ((price - low) / (high - low)) * 100 : null,
      };
    })
    .filter((r) => r.price != null && r.price > 0);
}

const SCREENER_PRESETS = [
  { id: 'all', label: 'All markets' },
  { id: 'gainers', label: 'Top gainers', sort: { id: 'change24h', dir: -1 } },
  { id: 'losers', label: 'Top losers', sort: { id: 'change24h', dir: 1 } },
  { id: 'volume', label: 'Highest volume', sort: { id: 'quoteVolume', dir: -1 } },
  { id: 'oversold', label: 'Oversold RSI', filter: (r) => r.rsi != null && r.rsi < 30, sort: { id: 'rsi', dir: 1 } },
  { id: 'overbought', label: 'Overbought RSI', filter: (r) => r.rsi != null && r.rsi > 70, sort: { id: 'rsi', dir: -1 } },
  { id: 'bullish', label: 'Bullish trend', filter: (r) => r.emaTrend === 'bullish', sort: { id: 'change24h', dir: -1 } },
  { id: 'bearish', label: 'Bearish trend', filter: (r) => r.emaTrend === 'bearish', sort: { id: 'change24h', dir: 1 } },
  { id: 'breakout', label: 'Breakouts', filter: (r) => r.breakout != null, sort: { id: 'volSurge', dir: -1 } },
  { id: 'volsurge', label: 'Volume surge', filter: (r) => r.volSurge != null && r.volSurge >= 2, sort: { id: 'volSurge', dir: -1 } },
  { id: 'volatile', label: 'Most volatile', sort: { id: 'atrPct', dir: -1 } },
  { id: 'funding-pos', label: 'Funding +', filter: (r) => r.funding != null && r.funding > 0.05, sort: { id: 'funding', dir: -1 } },
  { id: 'funding-neg', label: 'Funding −', filter: (r) => r.funding != null && r.funding < -0.05, sort: { id: 'funding', dir: 1 } },
  { id: 'watchlist', label: 'Watchlist' },
];

function applyScreenerFilters(rows, filters = {}) {
  const {
    search = '', preset = 'all', watchlist = [],
    minVolume = null, minChange = null, maxChange = null,
    rsiMin = null, rsiMax = null, trend = 'any',
    minFunding = null, maxFunding = null,
  } = filters;
  const q = String(search).trim().toUpperCase().replace(/\/USDT$/, '');
  const presetDef = SCREENER_PRESETS.find((p) => p.id === preset);
  return rows.filter((r) => {
    if (q && !r.symbol.includes(q) && !(r.base || '').includes(q)) return false;
    if (preset === 'watchlist' && !watchlist.includes(r.symbol)) return false;
    if (presetDef?.filter && !presetDef.filter(r)) return false;
    if (minVolume != null && !(r.quoteVolume != null && r.quoteVolume >= minVolume)) return false;
    if (minChange != null && !(r.change24h != null && r.change24h >= minChange)) return false;
    if (maxChange != null && !(r.change24h != null && r.change24h <= maxChange)) return false;
    if (rsiMin != null && !(r.rsi != null && r.rsi >= rsiMin)) return false;
    if (rsiMax != null && !(r.rsi != null && r.rsi <= rsiMax)) return false;
    if (trend !== 'any' && r.emaTrend !== trend) return false;
    if (minFunding != null && !(r.funding != null && r.funding >= minFunding)) return false;
    if (maxFunding != null && !(r.funding != null && r.funding <= maxFunding)) return false;
    return true;
  });
}

const SORT_RANKS = {
  rating: { Sell: 0, Neutral: 1, Buy: 2 },
  emaTrend: { bearish: 0, mixed: 1, bullish: 2 },
  breakout: { down: 0, up: 1 },
};
function sortScreenerRows(rows, sortId, dir = -1) {
  const rank = SORT_RANKS[sortId];
  const clean = (v) => (typeof v === 'number' && !Number.isFinite(v) ? null : v);
  return [...rows].sort((a, b) => {
    const av = clean(a[sortId]); const bv = clean(b[sortId]);
    if (av == null && bv == null) return a.symbol.localeCompare(b.symbol);
    if (av == null) return 1; // nulls/NaN last either direction
    if (bv == null) return -1;
    const mul = dir === 1 ? 1 : -1;
    if (rank && av in rank && bv in rank) return (rank[av] - rank[bv]) * mul || a.symbol.localeCompare(b.symbol);
    if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * mul || a.symbol.localeCompare(b.symbol);
    return String(av).localeCompare(String(bv)) * mul || a.symbol.localeCompare(b.symbol);
  });
}

function formatPrice(v) {
  if (v == null || !Number.isFinite(v)) return '—';
  if (v >= 1000) return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (v >= 1) return v.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
  if (v >= 0.01) return v.toFixed(5).replace(/0+$/, '').replace(/\.$/, '');
  return v.toPrecision(4);
}

function formatCompact(v) {
  if (v == null || !Number.isFinite(v)) return '—';
  return Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(v);
}

function formatPct(v, digits = 2) {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${v > 0 ? '+' : ''}${v.toFixed(digits)}%`;
}

// ── Altrady-parity additions ──────────────────────────────────────────────
const SECTORS = {
  BTC: 'Layer 1', ETH: 'Smart Contracts', SOL: 'Layer 1', BNB: 'CEX', XRP: 'Payments',
  DOGE: 'Memes', ADA: 'Smart Contracts', TRX: 'Layer 1', LINK: 'Oracles', AVAX: 'Layer 1',
  XLM: 'Payments', SUI: 'Layer 1', HBAR: 'Layer 1', LTC: 'Payments', SHIB: 'Memes',
  TON: 'Layer 1', DOT: 'Layer 0', UNI: 'DEX', NEAR: 'Layer 1', APT: 'Layer 1',
  ICP: 'Layer 1', ETC: 'Layer 1', XMR: 'Privacy', ATOM: 'Layer 0', FIL: 'DePIN',
  ARB: 'Layer 2', OP: 'Layer 2', INJ: 'DeFi', AAVE: 'DeFi', MKR: 'DeFi', LDO: 'LSD',
  RENDER: 'AI', FET: 'AI', TAO: 'AI', WLD: 'AI', PEPE: 'Memes', WIF: 'Memes', BONK: 'Memes',
  FLOKI: 'Memes', ORDI: 'Memes', IMX: 'Gaming', GALA: 'Gaming', SAND: 'Gaming', MANA: 'Gaming',
  AXS: 'Gaming', THETA: 'DePIN', HNT: 'DePIN', AKT: 'DePIN', AR: 'DePIN', ONDO: 'RWA',
  PENDLE: 'DeFi', ENA: 'DeFi', JUP: 'DEX', PYTH: 'Oracles', TIA: 'Layer 1', SEI: 'Layer 1',
  STX: 'Layer 2', KAS: 'Layer 1', VET: 'RWA', ALGO: 'Layer 1', FTM: 'Layer 1', '1000PEPE': 'Memes',
  '1000SHIB': 'Memes', '1000BONK': 'Memes', '1000FLOKI': 'Memes',
};
const sectorOf = (base) => SECTORS[String(base || '').toUpperCase()] || null;

function smaLast(values, period) {
  if (values.length < period) return null;
  return values.slice(-period).reduce((a, b) => a + b, 0) / period;
}

function stochRsiLast(closes) {
  if (closes.length < 30) return null;
  const rsis = [];
  for (let i = 14; i < closes.length; i += 1) rsis.push(rsiLast(closes.slice(0, i + 1)));
  const win = rsis.slice(-14).filter((v) => v != null);
  if (win.length < 14) return null;
  const min = Math.min(...win); const max = Math.max(...win);
  return max > min ? ((win[win.length - 1] - min) / (max - min)) * 100 : 50;
}

function adxLast(candles, period = 14) {
  if (candles.length < period * 2 + 1) return null;
  let tr = 0; let pdm = 0; let mdm = 0;
  const dxs = [];
  for (let i = 1; i < candles.length; i += 1) {
    const c = candles[i]; const p = candles[i - 1];
    const up = c.high - p.high; const down = p.low - c.low;
    const trI = Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
    const pdmI = up > down && up > 0 ? up : 0;
    const mdmI = down > up && down > 0 ? down : 0;
    if (i <= period) { tr += trI; pdm += pdmI; mdm += mdmI; if (i < period) continue; }
    else { tr = tr - tr / period + trI; pdm = pdm - pdm / period + pdmI; mdm = mdm - mdm / period + mdmI; }
    if (tr === 0) continue;
    const pdi = (pdm / tr) * 100; const mdi = (mdm / tr) * 100;
    dxs.push(pdi + mdi === 0 ? 0 : (Math.abs(pdi - mdi) / (pdi + mdi)) * 100);
  }
  if (dxs.length < period) return null;
  let adx = dxs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < dxs.length; i += 1) adx = (adx * (period - 1) + dxs[i]) / period;
  return adx;
}

// Extended technicals merged into candleMetrics output by caller.
function technicalMetrics(candles) {
  if (!Array.isArray(candles) || candles.length < 30) return {};
  const closes = candles.map((c) => c.close);
  const last = closes[closes.length - 1];
  const ema50 = emaLast(closes, 50); const ema200 = emaLast(closes, 200);
  const sma50 = smaLast(closes, 50); const sma200 = smaLast(closes, 200);
  const bbMid = smaLast(closes, 20);
  let bbPctB = null; let bbWidthPct = null;
  if (bbMid != null) {
    const win = closes.slice(-20);
    const sd = Math.sqrt(win.reduce((a, v) => a + (v - bbMid) ** 2, 0) / 20);
    const upper = bbMid + 2 * sd; const lower = bbMid - 2 * sd;
    bbPctB = upper > lower ? (last - lower) / (upper - lower) : 0.5;
    bbWidthPct = bbMid > 0 ? ((upper - lower) / bbMid) * 100 : null;
  }
  // OBV slope: % change of OBV over last 20 bars, normalised by avg volume
  let obv = 0; const obvSeries = [0];
  for (let i = 1; i < candles.length; i += 1) {
    obv += Math.sign(closes[i] - closes[i - 1]) * (candles[i].volume || 0);
    obvSeries.push(obv);
  }
  const avgVol = candles.slice(-20).reduce((a, c) => a + (c.volume || 0), 0) / 20;
  const obvSlope = avgVol > 0 && obvSeries.length > 20
    ? (obvSeries[obvSeries.length - 1] - obvSeries[obvSeries.length - 21]) / (avgVol * 20) : null;
  // Rolling VWAP distance (last 20 bars)
  let pv = 0; let vv = 0;
  candles.slice(-20).forEach((c) => { const tp = (c.high + c.low + c.close) / 3; pv += tp * (c.volume || 0); vv += c.volume || 0; });
  const vwap = vv > 0 ? pv / vv : null;
  // Ichimoku TK: tenkan vs kijun % spread
  const mid = (n) => {
    const w = candles.slice(-n);
    return (Math.max(...w.map((c) => c.high)) + Math.min(...w.map((c) => c.low))) / 2;
  };
  const tenkan = candles.length >= 9 ? mid(9) : null;
  const kijun = candles.length >= 26 ? mid(26) : null;
  return {
    stochRsi: stochRsiLast(closes),
    adx: adxLast(candles),
    ema50vs200: ema50 != null && ema200 ? ((ema50 - ema200) / ema200) * 100 : null,
    sma50vs200: sma50 != null && sma200 ? ((sma50 - sma200) / sma200) * 100 : null,
    bbPctB, bbWidthPct, obvSlope,
    vwapDistPct: vwap ? ((last - vwap) / vwap) * 100 : null,
    ichimokuTkPct: tenkan != null && kijun ? ((tenkan - kijun) / kijun) * 100 : null,
  };
}

// Rating/score from available technicals: -100 (strong sell) .. +100.
function ratingScore(row) {
  let score = 0; let weight = 0;
  const add = (v, w) => { if (v != null && Number.isFinite(v)) { score += v * w; weight += w; } };
  if (row.emaTrend === 'bullish') add(1, 3); else if (row.emaTrend === 'bearish') add(-1, 3);
  else if (row.emaTrend === 'mixed') add(0, 3);
  if (row.rsi != null) add(Math.max(-1, Math.min(1, (row.rsi - 50) / 25)), 2);
  if (row.macdHist != null && row.price) add(Math.max(-1, Math.min(1, (row.macdHist / row.price) * 200)), 2);
  if (row.stochRsi != null) add(Math.max(-1, Math.min(1, (row.stochRsi - 50) / 30)), 1);
  if (row.ema50vs200 != null) add(Math.max(-1, Math.min(1, row.ema50vs200 / 5)), 2);
  if (row.bbPctB != null) add(Math.max(-1, Math.min(1, (row.bbPctB - 0.5) * 2)), 1);
  if (!weight) return { score: null, rating: null };
  const s = Math.round((score / weight) * 100);
  return { score: s, rating: s >= 20 ? 'Buy' : s <= -20 ? 'Sell' : 'Neutral' };
}

const RULE_FIELDS = [
  { id: 'rsi', label: 'RSI 14', help: 'Relative strength index (0–100). Below 30 oversold, above 70 overbought.', tf: true },
  { id: 'stochRsi', label: 'Stochastic RSI', help: 'Stochastic of RSI (0–100).', tf: true },
  { id: 'macdHist', label: 'MACD histogram', help: 'MACD 12/26/9 histogram value.', tf: true },
  { id: 'ema50vs200', label: 'EMA 50 vs 200 %', help: 'EMA50 distance above EMA200 in %. Positive = golden-cross side.', tf: true },
  { id: 'sma50vs200', label: 'SMA 50 vs 200 %', help: 'SMA50 distance above SMA200 in %.', tf: true },
  { id: 'bbPctB', label: 'Bollinger %B', help: 'Position inside Bollinger Bands (0 lower, 1 upper).', tf: true },
  { id: 'adx', label: 'ADX 14', help: 'Trend strength. Above 25 strong trend, below 20 ranging.', tf: true },
  { id: 'atrPct', label: 'ATR %', help: 'Average true range as % of price (volatility).', tf: true },
  { id: 'obvSlope', label: 'OBV slope', help: 'On-balance volume slope, normalised. Positive = accumulation.', tf: true },
  { id: 'vwapDistPct', label: 'VWAP distance %', help: 'Price distance from rolling VWAP in %.', tf: true },
  { id: 'ichimokuTkPct', label: 'Ichimoku TK %', help: 'Tenkan vs Kijun spread in %.', tf: true },
  { id: 'volSurge', label: 'Volume ratio', help: 'Last candle volume vs 20-candle average (×).', tf: true },
  { id: 'change24h', label: 'Price change 24h %', help: '24h price change in %.', tf: false },
  { id: 'marketCap', label: 'Market cap $', help: 'Market capitalisation in USD (CoinGecko).', tf: false },
  { id: 'quoteVolume', label: 'Volume 24h $', help: '24h quote volume in USD.', tf: false },
  { id: 'funding', label: 'Funding %', help: 'Perpetual funding rate in % per interval.', tf: false },
  { id: 'oiChange24h', label: 'OI change 24h %', help: 'Open interest change over 24h in %.', tf: false },
  { id: 'longShort', label: 'Long/short ratio', help: 'Global long/short account ratio. Above 1 = more longs.', tf: false },
];

const RULE_OPS = [
  { id: '<', label: 'below' }, { id: '>', label: 'above' },
  { id: '<=', label: 'at most' }, { id: '>=', label: 'at least' },
];

function evalRule(row, rule) {
  const v = row[rule.field];
  if (v == null || !Number.isFinite(v)) return false;
  switch (rule.op) {
    case '<': return v < rule.value;
    case '>': return v > rule.value;
    case '<=': return v <= rule.value;
    case '>=': return v >= rule.value;
    default: return false;
  }
}

const ALTRADY_PRESETS = [
  { id: 'oversold-4h', label: 'Oversold on 4h', tf: '4h', rules: [{ field: 'rsi', op: '<', value: 30, tf: '4h' }] },
  { id: 'bullish-all', label: 'Bullish on every timeframe', tf: '4h', custom: 'bullishAll' },
  { id: 'daily-dip', label: 'Daily dip in a trend', tf: '1d', custom: 'dailyDip' },
  { id: 'volume-waking', label: 'Volume waking up', tf: '1h', rules: [{ field: 'volSurge', op: '>=', value: 1.5, tf: '1h' }] },
  { id: 'bb-squeeze', label: 'Bollinger squeeze', tf: '4h', custom: 'bbSqueeze' },
  { id: 'near-high', label: 'Near 30d high', tf: '1d', custom: 'nearHigh' },
  { id: 'grid-ranging', label: 'Grid-friendly ranging', tf: '4h', custom: 'gridRanging' },
  { id: 'moving-now', label: 'Moving right now', tf: '15m', custom: 'movingNow' },
  { id: 'shorts-paying', label: 'Shorts paying', tf: '4h', rules: [{ field: 'funding', op: '<', value: -0.01, tf: '4h' }] },
];

function evalPreset(row, preset) {
  if (!preset) return true;
  if (preset.rules) return preset.rules.every((r) => evalRule(row, r));
  switch (preset.custom) {
    case 'bullishAll': {
      const dots = row.rsiDots ? Object.values(row.rsiDots).filter((v) => v != null) : [];
      return row.emaTrend === 'bullish' && dots.length >= 6 && dots.every((v) => v > 50);
    }
    case 'dailyDip': return row.emaTrend === 'bullish' && row.change24h != null && row.change24h < 0
      && row.rsi != null && row.rsi >= 35 && row.rsi <= 60;
    case 'bbSqueeze': return row.bbWidthPct != null && row.bbWidthPct < 4;
    case 'nearHigh': return (row.fromAthPct != null && row.fromAthPct > -10)
      || (row.rangePos != null && row.rangePos > 90);
    case 'gridRanging': return row.adx != null && row.adx < 20
      && row.atrPct != null && row.atrPct >= 0.5 && row.atrPct <= 5;
    case 'movingNow': return (row.volSurge != null && row.volSurge >= 2)
      || (row.changeTf != null && Math.abs(row.changeTf) >= 1);
    default: return true;
  }
}

module.exports = { SCREENER_TIMEFRAMES, SCREENER_COLUMNS, emaLast, rsiLast, macdHistLast, atrPctLast, candleMetrics, mergeBinanceRows, SCREENER_PRESETS, applyScreenerFilters, sortScreenerRows, formatPrice, formatCompact, formatPct, SECTORS, sectorOf, smaLast, stochRsiLast, adxLast, technicalMetrics, ratingScore, RULE_FIELDS, RULE_OPS, evalRule, ALTRADY_PRESETS, evalPreset };
