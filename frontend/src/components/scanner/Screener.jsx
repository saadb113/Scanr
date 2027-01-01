import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api/client';
import {
  ALTRADY_PRESETS, RULE_FIELDS, RULE_OPS, applyScreenerFilters, candleMetrics,
  evalPreset, evalRule, formatCompact, formatPct, formatPrice, mergeBinanceRows,
  ratingScore, sectorOf, sortScreenerRows, technicalMetrics,
} from './screenerCore';
import { createLiveFeed } from '../chart/liveChartFeed';
import './Screener.css';

const SCREENER_FEED = createLiveFeed({ exchange: 'binance', category: 'linear', testnet: false, drawingsScope: 'SCR' });
const SCREENER_FX_FEED = createLiveFeed({ exchange: 'oanda', category: 'linear', testnet: false, drawingsScope: 'SCR' });

const ScanrChart = lazy(() => import('../chart/ScanrChart'));

// Market screener modelled on Altrady's market-explorer screener.
// Real data only: Binance USD-M futures (ticker/24hr, premiumIndex funding,
// klines, open interest, long/short ratio), Binance spot for non-USDT quotes,
// Bybit linear tickers, CoinGecko for market cap / ATH / performance, backend
// forex feed in forex mode. Unavailable metrics render "—", never invented.
// Exchanges without a public feed wired yet are listed disabled, honestly.

const EXCHANGES = ['Binance', 'Bybit', 'OKX', 'Bitget', 'KuCoin', 'Gate', 'MEXC', 'HTX',
  'BingX', 'CoinEx', 'Kraken', 'Coinbase', 'Bitstamp', 'Deribit', 'Phemex'];
const LIVE_EXCHANGES = new Set(['Binance', 'Bybit']);
const QUOTES = ['USDT', 'USDC', 'BTC', 'ETH', 'Any'];
const SECTOR_LIST = ['Any', 'Layer 1', 'Layer 0', 'Layer 2', 'Smart Contracts', 'DeFi', 'DEX',
  'CEX', 'Memes', 'AI', 'Oracles', 'DePIN', 'RWA', 'LSD', 'Privacy', 'Gaming', 'Payments'];
const MCAP_RANGES = [
  { id: 'any', label: 'Any', test: () => true },
  { id: '1b', label: '≥ $1B', test: (v) => v >= 1e9 },
  { id: '100m', label: '$100M–$1B', test: (v) => v >= 1e8 && v < 1e9 },
  { id: '10m', label: '$10M–$100M', test: (v) => v >= 1e7 && v < 1e8 },
  { id: '1m', label: '$1M–$10M', test: (v) => v >= 1e6 && v < 1e7 },
  { id: 'lt1m', label: '< $1M', test: (v) => v != null && v < 1e6 },
];
const VOL_RANGES = [
  { id: 'any', label: 'Any', test: () => true },
  { id: '100m', label: '≥ $100M', test: (v) => v >= 1e8 },
  { id: '10m', label: '$10M–$100M', test: (v) => v >= 1e7 && v < 1e8 },
  { id: '1m', label: '$1M–$10M', test: (v) => v >= 1e6 && v < 1e7 },
  { id: '100k', label: '$100K–$1M', test: (v) => v >= 1e5 && v < 1e6 },
  { id: 'lt100k', label: '< $100K', test: (v) => v != null && v < 1e5 },
];
const CANDLE_SIZES = ['15m', '1h', '4h', '12h', '1d', '1w'];
const RSI_DOT_TFS = ['15m', '1h', '4h', '12h', '1d', '1w'];
const METRIC_UNIVERSE = 100;
const PAGE = 100;
const STORE_KEY = 'scanr.screener.v2';

const COLUMN_SETS = [
  { id: 'overview', label: 'Overview', cols: ['market', 'price', 'change24h', 'quoteVolume', 'marketCap', 'rsi', 'rsiDots', 'rating', 'score'] },
  { id: 'mtf', label: 'Multi-timeframe', cols: ['market', 'price', 'change24h', 'rsiDots', 'emaTrend', 'rating', 'score'] },
  { id: 'technicals', label: 'Technicals', cols: ['market', 'price', 'btcDom', 'funding', 'rsi', 'stochRsi', 'macdHist', 'ema50vs200', 'sma50vs200', 'bbPctB', 'adx', 'atrPct', 'obvSlope', 'vwapDistPct', 'ichimokuTkPct', 'volSurge', 'breakout'] },
  { id: 'performance', label: 'Performance', cols: ['market', 'price', 'change1h', 'change24h', 'change7d', 'change30d', 'fromAthPct', 'rangePos', 'quoteVolume'] },
  { id: 'derivatives', label: 'Derivatives', cols: ['market', 'price', 'funding', 'openInterestUsd', 'oiChange1h', 'oiChange24h', 'longShort', 'change24h'] },
];
const COL_LABELS = {
  market: 'Market', price: 'Price', change24h: '24h %', quoteVolume: 'Vol 24h', marketCap: 'Mcap',
  rsi: 'RSI 14', rsiDots: 'RSI 15m–1W', rating: 'Rating', score: 'Score', emaTrend: 'EMA trend',
  btcDom: 'BTC dom', funding: 'Funding %', stochRsi: 'Stoch RSI', macdHist: 'MACD hist',
  ema50vs200: 'EMA 50/200', sma50vs200: 'SMA 50/200', bbPctB: 'BB %B', adx: 'ADX', atrPct: 'ATR %',
  obvSlope: 'OBV slope', vwapDistPct: 'VWAP dist', ichimokuTkPct: 'Ichimoku TK', volSurge: 'Vol ratio',
  breakout: 'Price action', change1h: '1h %', change7d: '7d %', change30d: '30d %',
  fromAthPct: 'From ATH', rangePos: '24h range', openInterestUsd: 'Open interest',
  oiChange1h: 'OI chg 1h', oiChange24h: 'OI chg 24h', longShort: 'Long/short',
};
const UNSORTABLE = new Set(['market', 'rsiDots', 'breakout']);

function loadStore() {
  try { const v = JSON.parse(localStorage.getItem(STORE_KEY) || '{}'); return v && typeof v === 'object' ? v : {}; }
  catch { return {}; }
}
async function mapLimit(items, limit, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const it = items[i]; i += 1; await fn(it); }
  }));
}
const dash = <span className="scr-dim">—</span>;
const pctCell = (v, digits = 2) => (v == null ? dash
  : <span className={`mono ${v > 0 ? 'scr-up' : v < 0 ? 'scr-down' : ''}`}>{formatPct(v, digits)}</span>);

export default function Screener({ isForex, watchlist, onToggleWatchlist, onAddCard }) {
  const navigate = useNavigate();
  const saved = useMemo(loadStore, []);
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [metricsLoading, setMetricsLoading] = useState(false);
  const [error, setError] = useState('');
  const [updatedAt, setUpdatedAt] = useState(null);
  const [search, setSearch] = useState('');
  const [exchange, setExchange] = useState(saved.exchange || 'Binance');
  const [quote, setQuote] = useState(saved.quote || 'USDT');
  const [sector, setSector] = useState(saved.sector || 'Any');
  const [mcapRange, setMcapRange] = useState(saved.mcapRange || 'any');
  const [volRange, setVolRange] = useState(saved.volRange || 'any');
  const [candleSize, setCandleSize] = useState(saved.candleSize || '4h');
  const [columnSet, setColumnSet] = useState(saved.columnSet || 'overview');
  const [rules, setRules] = useState(saved.rules || []);
  const [activePreset, setActivePreset] = useState(null);
  const [sort, setSort] = useState(saved.sort || { id: 'quoteVolume', dir: -1 });
  const [showCount, setShowCount] = useState(PAGE);
  const [ruleModal, setRuleModal] = useState(false);
  const [detail, setDetail] = useState(null);
  const [myScanners, setMyScanners] = useState(() => {
    try { return JSON.parse(localStorage.getItem('scanr.screener.my') || '[]'); } catch { return []; }
  });
  const metricsCache = useRef({}); // tf -> {symbol: metrics}
  const enrichRef = useRef({}); // symbol -> coingecko/derivatives fields
  const btcDomRef = useRef(null);

  useEffect(() => {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        exchange, quote, sector, mcapRange, volRange, candleSize, columnSet, rules, sort,
      }));
    } catch { /* ignore */ }
  }, [exchange, quote, sector, mcapRange, volRange, candleSize, columnSet, rules, sort]);

  // ── Base rows per exchange/quote/forex ──────────────────────────────
  const fetchBase = useCallback(async () => {
    if (isForex) {
      const inst = await api.get('/api/instruments?assetClass=forex').catch(() => ({ instruments: [] }));
      const list = Array.isArray(inst?.instruments) ? inst.instruments : [];
      const symbols = list.map((i) => i.symbol).filter(Boolean);
      if (!symbols.length) throw new Error('No forex instruments available right now.');
      const res = await api.get(`/api/market/tickers?symbols=${encodeURIComponent(symbols.join(','))}`);
      const bySym = new Map((res?.tickers || []).map((t) => [t.symbol, t]));
      return list.map((i) => {
        const t = bySym.get(i.symbol) || {};
        const price = Number(t.price);
        const ch = Number(t.sessionChangePct ?? t.changePct);
        return {
          symbol: i.symbol, base: i.displaySymbol || i.symbol.replace('_', '/'),
          price: Number.isFinite(price) ? price : null,
          change24h: Number.isFinite(ch) ? ch : null,
          quoteVolume: null, funding: null, marketCap: null, sector: 'Forex',
        };
      }).filter((r) => r.price != null);
    }
    if (exchange === 'Bybit') {
      const r = await fetch('https://api.bybit.com/v5/market/tickers?category=linear');
      if (!r.ok) throw new Error(`Bybit market data unavailable (${r.status})`);
      const data = await r.json();
      return (data?.result?.list || [])
        .filter((t) => t.symbol.endsWith(quote === 'Any' ? 'USDT' : quote))
        .map((t) => ({
          symbol: t.symbol, base: t.symbol.replace(/(USDT|USDC)$/, ''),
          price: Number(t.lastPrice), change24h: Number(t.price24hPcnt) * 100,
          quoteVolume: Number(t.turnover24h), funding: Number(t.fundingRate) * 100,
          openInterestUsd: Number(t.openInterestValue) || null,
          high24h: Number(t.highPrice24h), low24h: Number(t.lowPrice24h),
          rangePos: Number(t.highPrice24h) > Number(t.lowPrice24h)
            ? ((Number(t.lastPrice) - Number(t.lowPrice24h)) / (Number(t.highPrice24h) - Number(t.lowPrice24h))) * 100 : null,
        }))
        .filter((r2) => Number.isFinite(r2.price) && r2.price > 0);
    }
    // Binance
    if (quote === 'USDT' || quote === 'Any') {
      const [tickRes, premRes] = await Promise.all([
        fetch('https://fapi.binance.com/fapi/v1/ticker/24hr'),
        fetch('https://fapi.binance.com/fapi/v1/premiumIndex').catch(() => null),
      ]);
      if (!tickRes.ok) throw new Error(`Binance market data unavailable (${tickRes.status})`);
      const premium = premRes?.ok ? await premRes.json().catch(() => []) : [];
      return mergeBinanceRows(await tickRes.json(), premium);
    }
    const r = await fetch('https://api.binance.com/api/v3/ticker/24hr');
    if (!r.ok) throw new Error(`Binance spot data unavailable (${r.status})`);
    const all = await r.json();
    return all.filter((t) => t.symbol.endsWith(quote)).map((t) => ({
      symbol: t.symbol, base: t.symbol.slice(0, -quote.length),
      price: Number(t.lastPrice), change24h: Number(t.priceChangePercent),
      quoteVolume: Number(t.quoteVolume), funding: null,
      high24h: Number(t.highPrice), low24h: Number(t.lowPrice),
      rangePos: Number(t.highPrice) > Number(t.lowPrice)
        ? ((Number(t.lastPrice) - Number(t.lowPrice)) / (Number(t.highPrice) - Number(t.lowPrice))) * 100 : null,
    })).filter((r2) => Number.isFinite(r2.price) && r2.price > 0);
  }, [isForex, exchange, quote]);

  // CoinGecko enrichment: market cap, ATH distance, 1h/7d/30d performance, BTC dominance
  const fetchEnrichment = useCallback(async () => {
    if (isForex) return;
    try {
      const [markets, global] = await Promise.all([
        fetch('https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250&page=1&price_change_percentage=1h,24h,7d,30d')
          .then((r) => (r.ok ? r.json() : [])).catch(() => []),
        fetch('https://api.coingecko.com/api/v3/global')
          .then((r) => (r.ok ? r.json() : null)).catch(() => null),
      ]);
      btcDomRef.current = global?.data?.market_cap_percentage?.btc ?? btcDomRef.current;
      const out = { ...enrichRef.current };
      (Array.isArray(markets) ? markets : []).forEach((m) => {
        const base = String(m.symbol || '').toUpperCase();
        if (!base || out[base]?.marketCap) return;
        out[base] = {
          ...(out[base] || {}),
          marketCap: m.market_cap ?? null,
          fromAthPct: m.ath_change_percentage ?? null,
          change1h: m.price_change_percentage_1h_in_currency ?? null,
          change7d: m.price_change_percentage_7d_in_currency ?? null,
          change30d: m.price_change_percentage_30d_in_currency ?? null,
        };
      });
      enrichRef.current = out;
    } catch { /* enrichment optional; columns show — */ }
  }, [isForex]);

  const fetchCandles = useCallback(async (symbol, tf, limit = 220) => {
    if (isForex) {
      const res = await api.get(`/api/market/candles?assetClass=forex&symbol=${encodeURIComponent(symbol)}&timeframe=${encodeURIComponent(tf)}&limit=${limit}`);
      return (res?.candles || []).map((c) => ({
        open: +c.open, high: +c.high, low: +c.low, close: +c.close, volume: +c.volume || 0,
      }));
    }
    if (exchange === 'Bybit') {
      const iv = { '15m': '15', '1h': '60', '4h': '240', '12h': '720', '1d': 'D', '1w': 'W' }[tf] || '240';
      const r = await fetch(`https://api.bybit.com/v5/market/kline?category=linear&symbol=${symbol}&interval=${iv}&limit=${limit}`);
      if (!r.ok) return [];
      const d = await r.json();
      return (d?.result?.list || []).slice().reverse().map((k) => ({
        open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5],
      }));
    }
    const spot = quote !== 'USDT' && quote !== 'Any';
    const url = spot
      ? `https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${tf}&limit=${limit}`
      : `https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=${tf}&limit=${limit}`;
    const r = await fetch(url);
    if (!r.ok) return [];
    const kl = await r.json();
    return kl.map((k) => ({ open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5] }));
  }, [isForex, exchange, quote]);

  const applyEnrichment = useCallback((baseRows, tf) => baseRows.map((r) => {
    const m = metricsCache.current[tf]?.[r.symbol] || {};
    const e = enrichRef.current[r.base] || enrichRef.current[r.symbol] || {};
    const merged = {
      ...r, ...e, ...m,
      sector: r.sector || sectorOf(r.base),
      btcDom: btcDomRef.current,
      rsiDots: metricsCache.current.dots?.[r.symbol] || null,
    };
    const { score, rating } = ratingScore(merged);
    return { ...merged, score, rating };
  }), []);

  const fetchMetrics = useCallback(async (baseRows, tf) => {
    const targets = [...baseRows].sort((a, b) => (b.quoteVolume || 0) - (a.quoteVolume || 0))
      .slice(0, isForex ? baseRows.length : METRIC_UNIVERSE);
    setMetricsLoading(true);
    const cache = { ...(metricsCache.current[tf] || {}) };
    await mapLimit(targets, 8, async (row) => {
      try {
        const candles = await fetchCandles(row.symbol, tf);
        if (candles.length >= 20) cache[row.symbol] = { ...candleMetrics(candles), ...technicalMetrics(candles) };
      } catch { /* keep previous */ }
    });
    metricsCache.current[tf] = cache;
    // RSI dots across timeframes for top 50
    const dotTargets = targets.slice(0, 50);
    const dots = { ...(metricsCache.current.dots || {}) };
    await mapLimit(dotTargets, 10, async (row) => {
      const per = {};
      await Promise.all(RSI_DOT_TFS.map(async (dtf) => {
        try {
          const candles = dtf === tf ? null : await fetchCandles(row.symbol, dtf, 60);
          per[dtf] = dtf === tf ? (cache[row.symbol]?.rsi ?? null)
            : (candles?.length >= 20 ? candleMetrics(candles).rsi : null);
        } catch { per[dtf] = null; }
      }));
      dots[row.symbol] = per;
    });
    metricsCache.current.dots = dots;
    // Derivatives: OI + long/short for top 50 (Binance futures only)
    if (!isForex && exchange === 'Binance' && (quote === 'USDT' || quote === 'Any')) {
      await mapLimit(dotTargets, 8, async (row) => {
        try {
          const [oi, ls, oiHist] = await Promise.all([
            fetch(`https://fapi.binance.com/fapi/v1/openInterest?symbol=${row.symbol}`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
            fetch(`https://fapi.binance.com/futures/data/globalLongShortAccountRatio?symbol=${row.symbol}&period=1h&limit=1`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
            fetch(`https://fapi.binance.com/futures/data/openInterestHist?symbol=${row.symbol}&period=1h&limit=25`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
          ]);
          const e = { ...(enrichRef.current[row.base] || {}) };
          if (oi?.openInterest && row.price) e.openInterestUsd = Number(oi.openInterest) * row.price;
          if (Array.isArray(ls) && ls[0]) e.longShort = Number(ls[0].longShortRatio);
          if (Array.isArray(oiHist) && oiHist.length > 1) {
            const last = Number(oiHist[oiHist.length - 1].sumOpenInterestValue);
            const h1 = Number(oiHist[oiHist.length - 2].sumOpenInterestValue);
            const h24 = Number(oiHist[0].sumOpenInterestValue);
            if (h1) e.oiChange1h = ((last - h1) / h1) * 100;
            if (h24) e.oiChange24h = ((last - h24) / h24) * 100;
            if (last) e.openInterestUsd = last;
          }
          enrichRef.current[row.base] = e;
        } catch { /* optional */ }
      });
    }
    setMetricsLoading(false);
    setRows((prev) => applyEnrichment(prev, tf));
  }, [isForex, exchange, quote, fetchCandles, applyEnrichment]);

  const load = useCallback(async (withMetrics) => {
    try {
      const base = await fetchBase();
      setError('');
      setUpdatedAt(new Date());
      setRows(applyEnrichment(base, candleSize));
      setLoading(false);
      if (withMetrics) { await fetchEnrichment(); setRows(applyEnrichment(base, candleSize)); fetchMetrics(base, candleSize); }
    } catch (e) {
      setLoading(false);
      setError(e.message || 'Market data is unavailable right now.');
    }
  }, [fetchBase, fetchEnrichment, fetchMetrics, applyEnrichment, candleSize]);

  useEffect(() => { load(true); }, [load]);
  useEffect(() => {
    const id = setInterval(() => { if (!document.hidden) load(false); }, 15000);
    return () => clearInterval(id);
  }, [load]);

  // ── Filtering ───────────────────────────────────────────────────────
  const visible = useMemo(() => {
    let out = applyScreenerFilters(rows, { search });
    if (sector !== 'Any') out = out.filter((r) => r.sector === sector);
    const mc = MCAP_RANGES.find((x) => x.id === mcapRange);
    if (mc && mcapRange !== 'any') out = out.filter((r) => r.marketCap != null && mc.test(r.marketCap));
    const vr = VOL_RANGES.find((x) => x.id === volRange);
    if (vr && volRange !== 'any') out = out.filter((r) => r.quoteVolume != null && vr.test(r.quoteVolume));
    if (activePreset) {
      const p = ALTRADY_PRESETS.find((x) => x.id === activePreset);
      out = out.filter((r) => evalPreset(r, p));
    }
    rules.forEach((rule) => { out = out.filter((r) => evalRule(r, rule)); });
    return sortScreenerRows(out, sort.id, sort.dir);
  }, [rows, search, sector, mcapRange, volRange, activePreset, rules, sort]);

  const columns = COLUMN_SETS.find((c) => c.id === columnSet)?.cols || COLUMN_SETS[0].cols;

  function pickPreset(p) {
    setActivePreset(p.id);
    setCandleSize(p.tf);
    setRules(p.rules || []);
    setShowCount(PAGE);
    if (p.id === 'shorts-paying' || p.id === 'volume-waking') setColumnSet('derivatives');
    else if (p.id === 'near-high') setColumnSet('performance');
    else if (p.id === 'bullish-all') setColumnSet('mtf');
    else setColumnSet('overview');
  }

  function saveScanner() {
    const name = activePreset
      ? ALTRADY_PRESETS.find((p) => p.id === activePreset)?.label
      : `Scanner ${new Date().toLocaleTimeString()}`;
    const entry = {
      name, exchange, quote, sector, mcapRange, volRange, candleSize, columnSet, rules, activePreset,
    };
    const next = [...myScanners.filter((s) => s.name !== name), entry].slice(-20);
    setMyScanners(next);
    try { localStorage.setItem('scanr.screener.my', JSON.stringify(next)); } catch { /* ignore */ }
  }

  function applyScanner(s) {
    setExchange(s.exchange); setQuote(s.quote); setSector(s.sector);
    setMcapRange(s.mcapRange); setVolRange(s.volRange); setCandleSize(s.candleSize);
    setColumnSet(s.columnSet); setRules(s.rules || []); setActivePreset(s.activePreset || null);
  }

  function deleteScanner(name) {
    const next = myScanners.filter((s) => s.name !== name);
    setMyScanners(next);
    try { localStorage.setItem('scanr.screener.my', JSON.stringify(next)); } catch { /* ignore */ }
  }

  const cell = (row, col) => {
    const v = row[col];
    switch (col) {
      case 'market':
        return (
          <span className="scr-sym">
            <span className="scr-coin-ico">{String(row.base).slice(0, 1)}</span>
            <span className="scr-sym-text">
              <strong>{row.base}{!isForex && <small>/{quote === 'Any' ? 'USDT' : quote}</small>}</strong>
              <small className="scr-dim">{isForex ? 'Forex' : exchange}{row.sector ? ` · ${row.sector}` : ''}</small>
            </span>
          </span>
        );
      case 'price': return <span className="mono">{formatPrice(v)}</span>;
      case 'change24h': case 'change1h': case 'change7d': case 'change30d':
      case 'fromAthPct': case 'oiChange1h': case 'oiChange24h': return pctCell(v);
      case 'quoteVolume': case 'marketCap': case 'openInterestUsd':
        return v == null ? dash : <span className="mono">${formatCompact(v)}</span>;
      case 'funding': return v == null ? dash : pctCell(v, 4);
      case 'rsi': case 'stochRsi':
        return v == null ? dash : <span className={`mono scr-rsi${v < 30 ? ' low' : v > 70 ? ' high' : ''}`}>{v.toFixed(2)}</span>;
      case 'rsiDots': {
        if (!row.rsiDots) return dash;
        return (
          <span className="scr-dots" title={RSI_DOT_TFS.map((tf) => `${tf}: ${row.rsiDots[tf]?.toFixed(0) ?? '—'}`).join(' · ')}>
            {RSI_DOT_TFS.map((tf) => {
              const d = row.rsiDots[tf];
              return <span key={tf} className={`scr-dot${d == null ? ' na' : d < 30 ? ' low' : d > 70 ? ' high' : d >= 50 ? ' up' : ' down'}`} />;
            })}
          </span>
        );
      }
      case 'rating':
        return v ? <span className={`scr-rating ${v.toLowerCase()}`}>{v}</span> : dash;
      case 'score':
        return v == null ? dash : <span className={`mono ${v > 0 ? 'scr-up' : v < 0 ? 'scr-down' : ''}`}>{v > 0 ? '+' : ''}{v}</span>;
      case 'emaTrend': return v ? <span className={`scr-trend ${v}`}>{v}</span> : dash;
      case 'btcDom': return v == null ? dash : <span className="mono">{v.toFixed(2)}%</span>;
      case 'macdHist': return v == null ? dash : <span className={`mono ${v > 0 ? 'scr-up' : 'scr-down'}`}>{formatPrice(v)}</span>;
      case 'ema50vs200': case 'sma50vs200': case 'vwapDistPct': case 'ichimokuTkPct': return pctCell(v);
      case 'bbPctB': return v == null ? dash : <span className="mono">{v.toFixed(2)}</span>;
      case 'adx': return v == null ? dash : <span className="mono">{v.toFixed(1)}</span>;
      case 'atrPct': return v == null ? dash : <span className="mono">{v.toFixed(2)}%</span>;
      case 'obvSlope': return v == null ? dash : <span className={`mono ${v > 0 ? 'scr-up' : 'scr-down'}`}>{v.toFixed(2)}</span>;
      case 'volSurge': return v == null ? dash : <span className={`mono${v >= 2 ? ' scr-up' : ''}`}>{v.toFixed(2)}×</span>;
      case 'breakout': return v
        ? <span className={`scr-badge ${v}`}>{v === 'up' ? 'Breakout ↑' : 'Breakdown ↓'}</span>
        : <span className="scr-dim">—</span>;
      case 'rangePos':
        return v == null ? dash : (
          <span className="scr-range">
            <span className="scr-range-bar"><span style={{ left: `${Math.min(100, Math.max(0, v))}%` }} /></span>
            <span className="mono">{v.toFixed(0)}%</span>
          </span>
        );
      case 'longShort': return v == null ? dash : <span className="mono">{v.toFixed(2)}</span>;
      default: return dash;
    }
  };

  return (
    <div className="scr">
      <div className="scr-head">
        <div>
          <h2 className="scr-title">Screener</h2>
          <div className="scr-meta">
            <span><strong>{visible.length}</strong> of {rows.length} markets</span>
            {metricsLoading && <span>· loading {candleSize} indicators…</span>}
            {updatedAt && <span>· updated {updatedAt.toLocaleTimeString()}</span>}
          </div>
        </div>
        <div className="scr-search">
          <i className="fa-solid fa-magnifying-glass" aria-hidden="true" />
          <input className="input" placeholder="Search markets…" aria-label="Search screener"
            value={search} onChange={(e) => { setSearch(e.target.value); setShowCount(PAGE); }} />
        </div>
      </div>

      {!isForex && (
        <div className="scr-card">
          <div className="scr-card-head">
            <strong>My scanners</strong>
            <button type="button" className="btn" onClick={saveScanner}>
              <i className="fa-solid fa-plus" /> New
            </button>
          </div>
          {myScanners.length === 0
            ? <div className="scr-dim scr-my-empty">No saved scanners yet — set filters/rules, then Save as scanner.</div>
            : (
              <div className="scr-my-list">
                {myScanners.map((s) => (
                  <span key={s.name} className="scr-my-item">
                    <button type="button" onClick={() => applyScanner(s)}>{s.name}</button>
                    <button type="button" aria-label={`Delete ${s.name}`} onClick={() => deleteScanner(s.name)}>
                      <i className="fa-solid fa-xmark" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          <div className="scr-preset-grid">
            {ALTRADY_PRESETS.map((p) => (
              <button key={p.id} type="button"
                className={`scr-preset${activePreset === p.id ? ' active' : ''}`}
                onClick={() => pickPreset(p)}>
                {p.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="scr-card scr-filters">
        {!isForex && (
          <>
            <label className="scr-ctl">Exchange
              <select className="select" value={exchange} onChange={(e) => setExchange(e.target.value)}>
                {EXCHANGES.map((ex) => (
                  <option key={ex} value={ex} disabled={!LIVE_EXCHANGES.has(ex)}>
                    {ex}{LIVE_EXCHANGES.has(ex) ? '' : ' (soon)'}
                  </option>
                ))}
              </select>
            </label>
            <label className="scr-ctl">Quote
              <select className="select" value={quote} onChange={(e) => setQuote(e.target.value)}>
                {QUOTES.map((q) => <option key={q} value={q}>{q}</option>)}
              </select>
            </label>
            <label className="scr-ctl">Sector
              <select className="select" value={sector} onChange={(e) => setSector(e.target.value)}>
                {SECTOR_LIST.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
            <label className="scr-ctl">Market cap
              <select className="select" value={mcapRange} onChange={(e) => setMcapRange(e.target.value)}>
                {MCAP_RANGES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
              </select>
            </label>
            <label className="scr-ctl">Volume 24h
              <select className="select" value={volRange} onChange={(e) => setVolRange(e.target.value)}>
                {VOL_RANGES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
              </select>
            </label>
          </>
        )}
        <label className="scr-ctl">Candle size
          <select className="select" value={candleSize} onChange={(e) => setCandleSize(e.target.value)}>
            {CANDLE_SIZES.map((tf) => <option key={tf} value={tf}>{tf}</option>)}
          </select>
        </label>
        <button type="button" className="btn scr-add-rule" onClick={() => setRuleModal(true)}>
          <i className="fa-solid fa-plus" /> Add rule
        </button>
        {(rules.length > 0 || activePreset) && (
          <button type="button" className="btn" onClick={() => { setRules([]); setActivePreset(null); }}>
            Clear rules
          </button>
        )}
        <div className="scr-chips">
          {activePreset && (
            <span className="scr-chip">
              {ALTRADY_PRESETS.find((p) => p.id === activePreset)?.label}
              <button type="button" aria-label="Clear preset" onClick={() => setActivePreset(null)}>
                <i className="fa-solid fa-xmark" />
              </button>
            </span>
          )}
          {rules.map((rule, i) => (
            <span key={`${rule.field}-${i}`} className="scr-chip">
              {RULE_FIELDS.find((f) => f.id === rule.field)?.label}@{rule.tf} {rule.op} {rule.value}
              <button type="button" aria-label="Remove rule"
                onClick={() => setRules((rs) => rs.filter((_, j) => j !== i))}>
                <i className="fa-solid fa-xmark" />
              </button>
            </span>
          ))}
        </div>
      </div>

      <div className="scr-coltabs">
        <div className="scr-presets" role="tablist" aria-label="Column sets">
          {COLUMN_SETS.map((cs) => (
            <button key={cs.id} type="button" role="tab" aria-selected={columnSet === cs.id}
              className={`pill${columnSet === cs.id ? ' active' : ''}`}
              onClick={() => setColumnSet(cs.id)}>
              {cs.label}
            </button>
          ))}
        </div>
        <span className="scr-dim">{visible.length} markets</span>
        <button type="button" className="btn" disabled={!visible.length}
          onClick={() => navigate(`/terminal?symbol=${encodeURIComponent(visible[0].symbol)}`)}>
          Open in terminal
        </button>
        <button type="button" className="btn" onClick={saveScanner}>Save as scanner</button>
      </div>

      {error && <div className="scr-error"><i className="fa-solid fa-triangle-exclamation" /> {error}</div>}

      <div className="scr-table-wrap">
        <table className="scr-table">
          <thead>
            <tr>
              <th className="scr-th-num">#</th>
              {columns.map((col) => (
                <th key={col} className={col === 'market' ? 'scr-th-sym' : ''}>
                  {UNSORTABLE.has(col) ? COL_LABELS[col] : (
                    <button type="button" className="scr-th-btn"
                      onClick={() => setSort((s) => (s.id === col ? { id: col, dir: s.dir === 1 ? -1 : 1 } : { id: col, dir: -1 }))}>
                      {col === 'rsi' ? `RSI 14 ${candleSize}` : col === 'rating' ? `Rating ${candleSize}` : col === 'score' ? `Score ${candleSize}` : COL_LABELS[col]}
                      {sort.id === col && <span>{sort.dir === 1 ? ' ↑' : ' ↓'}</span>}
                    </button>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.slice(0, showCount).map((row, i) => (
              <tr key={row.symbol} onClick={() => setDetail(row)} title={`${row.base} details`}>
                <td className="scr-dim">{i + 1}</td>
                {columns.map((col) => (
                  <td key={col} className={col === 'market' ? 'scr-td-sym' : ''}>{cell(row, col)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {loading && <div className="scr-empty">Loading markets…</div>}
        {!loading && !visible.length && (
          <div className="scr-empty">No markets match. Clear rules/filters or try another preset.</div>
        )}
      </div>

      {visible.length > showCount && (
        <button type="button" className="btn scr-more" onClick={() => setShowCount((n) => n + PAGE)}>
          Show {Math.min(PAGE, visible.length - showCount)} more
        </button>
      )}

      {ruleModal && (
        <RuleModal
          rows={rows}
          defaultTf={candleSize}
          onClose={() => setRuleModal(false)}
          onAdd={(rule) => { setRules((rs) => [...rs, rule]); setRuleModal(false); setShowCount(PAGE); }}
        />
      )}

      {detail && (
        <DetailDialog
          row={detail} isForex={isForex} exchange={exchange} candleSize={candleSize}
          starred={watchlist.includes(detail.symbol)}
          onClose={() => setDetail(null)}
          onToggleWatchlist={onToggleWatchlist}
          onAddCard={onAddCard}
          navigate={navigate}
        />
      )}
    </div>
  );
}

function RuleModal({ rows, defaultTf, onClose, onAdd }) {
  const [field, setField] = useState('rsi');
  const [tf, setTf] = useState(defaultTf);
  const [op, setOp] = useState('<');
  const [value, setValue] = useState('30');
  const def = RULE_FIELDS.find((f) => f.id === field);
  const rule = { field, op, value: Number(value), tf };
  const matches = Number.isFinite(rule.value) ? rows.filter((r) => evalRule(r, rule)).length : 0;
  const tfMinutes = { '15m': 15, '1h': 60, '4h': 240, '12h': 720, '1d': 1440, '1w': 10080 }[tf];
  return (
    <div className="modal-scrim" onClick={onClose}>
      <div className="scr-modal" role="dialog" aria-label="Add rule" onClick={(e) => e.stopPropagation()}>
        <div className="scr-modal-head">
          <strong>Add rule</strong>
          <button type="button" className="scr-act" onClick={onClose} aria-label="Close">
            <i className="fa-solid fa-xmark" />
          </button>
        </div>
        <label className="scr-ctl">Field
          <select className="select" value={field} onChange={(e) => setField(e.target.value)}>
            {RULE_FIELDS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
          </select>
        </label>
        <p className="scr-dim scr-help">{def?.help}</p>
        {def?.tf && (
          <label className="scr-ctl">Candle size
            <select className="select" value={tf} onChange={(e) => setTf(e.target.value)}>
              {CANDLE_SIZES.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </label>
        )}
        <div className="scr-rule-row">
          <label className="scr-ctl">Operator
            <select className="select" value={op} onChange={(e) => setOp(e.target.value)}>
              {RULE_OPS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </select>
          </label>
          <label className="scr-ctl">Value
            <input className="input" type="number" step="any" value={value}
              onChange={(e) => setValue(e.target.value)} />
          </label>
        </div>
        <div className="scr-expr mono">
          {field}@{def?.tf ? tfMinutes : '24h'} {op} {value || '…'}
          <span className="scr-dim"> · {matches} of {rows.length} markets match</span>
        </div>
        <div className="scr-modal-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={!Number.isFinite(rule.value)}
            onClick={() => onAdd(rule)}>
            Add rule
          </button>
        </div>
      </div>
    </div>
  );
}

function DetailDialog({ row, isForex, exchange, candleSize, starred, onClose, onToggleWatchlist, onAddCard, navigate }) {
  const [alertMsg, setAlertMsg] = useState('');
  async function priceAlert() {
    try {
      await api.post('/api/alerts/price', {
        symbol: row.symbol, targetPrice: row.price * 1.01,
        direction: 'above', currentPriceWhenSet: row.price,
      });
      setAlertMsg(`Alert set at ${formatPrice(row.price * 1.01)} (+1%) — drag it on the chart to adjust.`);
    } catch (e) { setAlertMsg(e.message || 'Alert failed'); }
  }
  return (
    <div className="modal-scrim" onClick={onClose}>
      <div className="scr-modal scr-detail" role="dialog" aria-label={`${row.base} details`}
        onClick={(e) => e.stopPropagation()}>
        <div className="scr-modal-head">
          <div>
            <strong>{row.base}{!isForex && '/USDT'}</strong>
            <span className="scr-dim"> {isForex ? 'Forex' : exchange}{row.sector ? ` · ${row.sector}` : ''}</span>
            <div>
              <span className="mono scr-detail-price">{formatPrice(row.price)}</span>{' '}
              {pctCell(row.change24h)}
            </div>
          </div>
          <button type="button" className="scr-act" onClick={onClose} aria-label="Close">
            <i className="fa-solid fa-xmark" />
          </button>
        </div>
        <div className="scr-detail-chart">
          <Suspense fallback={<div className="scr-empty">Loading chart…</div>}>
            <ScanrChart
              symbol={row.symbol}
              feed={isForex ? SCREENER_FX_FEED : SCREENER_FEED}
              forcedTimeframe={candleSize === '12h' ? '4h' : candleSize}
            />
          </Suspense>
        </div>
        <div className="scr-tiles">
          <div className="scr-tile"><span>RSI 14 {candleSize}</span><strong>{row.rsi?.toFixed(2) ?? '—'}</strong></div>
          <div className="scr-tile"><span>Rating</span><strong>{row.rating || '—'}</strong></div>
          <div className="scr-tile"><span>Score</span><strong>{row.score ?? '—'}</strong></div>
          <div className="scr-tile"><span>Funding</span><strong>{row.funding == null ? '—' : `${row.funding.toFixed(4)}%`}</strong></div>
          <div className="scr-tile"><span>Vol 24h</span><strong>{row.quoteVolume == null ? '—' : `$${formatCompact(row.quoteVolume)}`}</strong></div>
          <div className="scr-tile"><span>Mcap</span><strong>{row.marketCap == null ? '—' : `$${formatCompact(row.marketCap)}`}</strong></div>
        </div>
        {alertMsg && <div className="scr-dim">{alertMsg}</div>}
        <div className="scr-detail-actions">
          <button type="button" className="btn" onClick={priceAlert}>
            <i className="fa-regular fa-bell" /> Price alert
          </button>
          <button type="button" className="btn" onClick={() => onToggleWatchlist(row.symbol)}>
            <i className={starred ? 'fa-solid fa-star' : 'fa-regular fa-star'} /> Watchlist
          </button>
          <button type="button" className="btn" onClick={() => navigate(`/bots?symbol=${encodeURIComponent(row.symbol)}`)}>
            Grid bot
          </button>
          <button type="button" className="btn" onClick={() => navigate('/strategies')}>
            Signal bot
          </button>
          <button type="button" className="btn" onClick={() => { onAddCard(row.symbol, '15m'); onClose(); }}>
            Add chart card
          </button>
          <button type="button" className="btn" onClick={() => navigate(`/coin-detail?sym=${encodeURIComponent(row.symbol)}`)}>
            Coin info
          </button>
          <button type="button" className="btn btn-primary"
            onClick={() => navigate(`/terminal?symbol=${encodeURIComponent(row.symbol)}`)}>
            Open chart
          </button>
        </div>
      </div>
    </div>
  );
}
