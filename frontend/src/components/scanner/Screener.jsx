import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api/client';
import {
  ALTRADY_PRESETS, RULE_FIELDS, RULE_OPS, applyScreenerFilters,
  evalPreset, evalRule, formatCompact, formatPct, formatPrice,
  ratingScore, sortScreenerRows,
} from './screenerCore';
import { createLiveFeed } from '../chart/liveChartFeed';
import './Screener.css';

const SCREENER_FEED = createLiveFeed({ exchange: 'binance', category: 'linear', testnet: false, drawingsScope: 'SCR' });
const SCREENER_FX_FEED = createLiveFeed({ exchange: 'oanda', category: 'linear', testnet: false, drawingsScope: 'SCR' });
const SCREENER_BYBIT_FEED = createLiveFeed({ exchange: 'bybit', category: 'linear', testnet: false, drawingsScope: 'SCR' });
const SCREENER_SPOT_FEED = createLiveFeed({ exchange: 'binance', category: 'spot', testnet: false, drawingsScope: 'SCR' });

const ScanrChart = lazy(() => import('../chart/ScanrChart'));

// Market screener modelled on Altrady's market-explorer screener.
// Real data only: Binance USD-M futures (ticker/24hr, premiumIndex funding,
// klines, open interest, long/short ratio), Binance spot for non-USDT quotes,
// Bybit linear tickers, CoinGecko for market cap / ATH / performance, backend
// forex feed in forex mode. Unavailable metrics render "—", never invented.
// Exchanges without a public feed wired yet are listed disabled, honestly.

const EXCHANGES = ['Binance', 'Bybit', 'OKX', 'Bitget', 'KuCoin', 'Gate', 'MEXC', 'HTX',
  'BingX', 'CoinEx', 'Kraken', 'Coinbase', 'Bitstamp', 'Deribit', 'Phemex'];
const LIVE_EXCHANGES = new Set(['Binance', 'Bybit', 'OKX', 'Bitget', 'KuCoin', 'Gate', 'MEXC']);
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
const dash = <span className="scr-dim">—</span>;
const coinHue = (s) => {
  let h = 0;
  for (const ch of String(s || '').toUpperCase()) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
};
function ruleLabel(rule) {
  const def = RULE_FIELDS.find((f) => f.id === rule.field);
  return `${def?.label || rule.field}${def?.tf ? ` (${rule.tf})` : ''} ${rule.op} ${rule.value}`;
}
const pctCell = (v, digits = 2) => (v == null ? dash
  : <span className={`mono scr-chg ${v > 0 ? 'scr-up' : v < 0 ? 'scr-down' : ''}`}>{formatPct(v, digits)}</span>);

export default function Screener({ isForex, watchlist, onToggleWatchlist, onAddCard }) {
  const navigate = useNavigate();
  const saved = useMemo(loadStore, []);
  const [openSections, setOpenSections] = useState(() => {
    try {
      const v = JSON.parse(localStorage.getItem('scanr.screener.sections') || '{}');
      return { scanners: v.scanners !== false, presets: v.presets !== false, filters: v.filters !== false };
    } catch { return { scanners: true, presets: true, filters: true }; }
  });
  const toggleSection = useCallback((key) => setOpenSections((o) => ({ ...o, [key]: !o[key] })), []);
  useEffect(() => {
    try { localStorage.setItem('scanr.screener.sections', JSON.stringify(openSections)); } catch { /* ignore */ }
  }, [openSections]);
  const [marketRows, setMarketRows] = useState([]);
  const [metricMaps, setMetricMaps] = useState({ core: {}, dots: {}, deriv: {}, coreByTf: {}, coreReadyByTf: {} });
  const [loading, setLoading] = useState(true);
  const [metricsLoading, setMetricsLoading] = useState(false);
  const [error, setError] = useState('');
  const [updatedAt, setUpdatedAt] = useState(null);
  const [stale, setStale] = useState(false);
  const marketSeq = useRef(0);
  const metricsSeq = useRef(0);
  const [search, setSearch] = useState('');
  const [exchange, setExchange] = useState(LIVE_EXCHANGES.has(saved.exchange) ? saved.exchange : 'Binance');
  const [quote, setQuote] = useState(QUOTES.includes(saved.quote) ? saved.quote : 'USDT');
  const [sector, setSector] = useState(saved.sector || 'Any');
  const [mcapRange, setMcapRange] = useState(saved.mcapRange || 'any');
  const [volRange, setVolRange] = useState(saved.volRange || 'any');
  const [candleSize, setCandleSize] = useState(CANDLE_SIZES.includes(saved.candleSize) ? saved.candleSize : '4h');
  const [columnSet, setColumnSet] = useState(COLUMN_SETS.some((c) => c.id === saved.columnSet) ? saved.columnSet : 'overview');
  const [rules, setRules] = useState(saved.rules || []);
  const [activePreset, setActivePreset] = useState(null);
  const [sort, setSort] = useState(saved.sort || { id: 'quoteVolume', dir: -1 });
  const [showCount, setShowCount] = useState(PAGE);
  const [ruleModal, setRuleModal] = useState(false);
  const [detail, setDetail] = useState(null);
  const [myScanners, setMyScanners] = useState(() => {
    try { return JSON.parse(localStorage.getItem('scanr.screener.my') || '[]'); } catch { return []; }
  });
  // Raw rows + cached metric maps come from our backend screener service; the
  // browser makes 2 requests to Scanr instead of ~500 calls to public APIs.
  const rows = useMemo(() => marketRows.map((r) => {
    const m = metricMaps.core?.[r.symbol] || {};
    const d = metricMaps.deriv?.[r.symbol] || {};
    const merged = {
      ...r,
      ...d,
      ...m,
      openInterestUsd: d.openInterestUsd ?? r.openInterestUsd ?? null,
      rsiDots: metricMaps.dots?.[r.symbol] || null,
    };
    const { score, rating } = ratingScore(merged);
    return { ...merged, score, rating };
  }), [marketRows, metricMaps]);

  useEffect(() => {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        exchange, quote, sector, mcapRange, volRange, candleSize, columnSet, rules, sort,
      }));
    } catch { /* ignore */ }
  }, [exchange, quote, sector, mcapRange, volRange, candleSize, columnSet, rules, sort]);

  const fetchMarket = useCallback(async () => {
    const seq = ++marketSeq.current;
    const query = `exchange=${encodeURIComponent(exchange)}&quote=${encodeURIComponent(quote)}${isForex ? '&assetClass=forex' : ''}`;
    try {
      const res = await api.get(`/api/screener/market?${query}`);
      if (seq !== marketSeq.current) return;
      if (!res?.ok) throw new Error(res?.error || 'Market data is unavailable right now.');
      setMarketRows(res.rows || []);
      setUpdatedAt(res.updatedAt ? new Date(res.updatedAt) : new Date());
      setStale(Boolean(res.stale));
      setError('');
      setLoading(false);
    } catch (e) {
      if (seq !== marketSeq.current) return;
      setLoading(false);
      setError(e?.message || 'Market data is unavailable right now.');
    }
  }, [isForex, exchange, quote]);

  useEffect(() => {
    setLoading(true);
    setMarketRows([]);
    setMetricMaps({ core: {}, dots: {}, deriv: {}, coreByTf: {}, coreReadyByTf: {} });
    fetchMarket();
    const id = setInterval(() => { if (!document.hidden) fetchMarket(); }, 5000); // backend cache + Binance WS overlay: cheap, fresher prices
    return () => clearInterval(id);
  }, [fetchMarket]);

  const ruleTfs = useMemo(() => [...new Set(rules.map((r) => r.tf).filter((t) => t && t !== candleSize))].sort(), [rules, candleSize]);
  const fetchMetricsOnce = useCallback(async () => {
    const seq = ++metricsSeq.current;
    const tfs = ruleTfs.length ? `&tfs=${encodeURIComponent(ruleTfs.join(','))}` : '';
    const query = `exchange=${encodeURIComponent(exchange)}&quote=${encodeURIComponent(quote)}&tf=${encodeURIComponent(candleSize)}${tfs}${isForex ? '&assetClass=forex' : ''}`;
    const res = await api.get(`/api/screener/metrics?${query}`);
    if (seq !== metricsSeq.current) return { coreReady: false, allReady: false, stale: true };
    if (!res?.ok) throw new Error(res?.error || 'Indicators are unavailable right now.');
    setMetricMaps({
      core: res.coreByTf?.[candleSize] || res.core || {}, dots: res.dots || {}, deriv: res.deriv || {},
      coreByTf: res.coreByTf || {}, coreReadyByTf: res.coreReadyByTf || {},
    });
    const ruleTfsReady = ruleTfs.every((t) => res.coreReadyByTf?.[t]);
    return {
      coreReady: Boolean(res.coreReady),
      allReady: Boolean(res.coreReady && res.dotsReady && res.derivReady && ruleTfsReady),
    };
  }, [isForex, exchange, quote, candleSize, ruleTfs]);

  useEffect(() => {
    let cancelled = false;
    let timer = null;
    setMetricsLoading(true);
    setMetricMaps({ core: {}, dots: {}, deriv: {}, coreByTf: {}, coreReadyByTf: {} });
    let fastPolls = 0;
    const tick = async () => {
      if (cancelled) return;
      // Perf: don't fast-poll a hidden tab; resume on the next timer tick
      // after it becomes visible again.
      if (document.hidden) { timer = setTimeout(tick, 5000); return; }
      let status = { coreReady: false, allReady: false };
      try { status = await fetchMetricsOnce(); } catch { status = { coreReady: false, allReady: false }; }
      if (cancelled) return;
      // The pill tracks the main timeframe indicators; RSI dots and options
      // data keep filling in via the fast poll without holding the table back.
      setMetricsLoading(!status.coreReady);
      // Fast poll while the shared build fills in; once complete, refresh
      // every minute to pick up the cache's stale-while-revalidate updates.
      // Cap the fast phase (~3 min) so an upstream outage cannot pin the
      // client at 33 req/min forever; the 60s cadence still recovers.
      fastPolls = status.allReady ? 0 : fastPolls + 1;
      timer = setTimeout(tick, status.allReady || fastPolls > 100 ? 60000 : 1800);
    };
    tick();
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [fetchMetricsOnce]);

  // ── Filtering ───────────────────────────────────────────────────────
  const visible = useMemo(() => {
    let out = applyScreenerFilters(rows, { search });
    if (!isForex && sector !== 'Any') out = out.filter((r) => r.sector === sector);
    const mc = MCAP_RANGES.find((x) => x.id === mcapRange);
    if (!isForex && mc && mcapRange !== 'any') out = out.filter((r) => r.marketCap != null && mc.test(r.marketCap));
    const vr = VOL_RANGES.find((x) => x.id === volRange);
    if (!isForex && vr && volRange !== 'any') out = out.filter((r) => r.quoteVolume != null && vr.test(r.quoteVolume));
    if (activePreset) {
      const p = ALTRADY_PRESETS.find((x) => x.id === activePreset);
      out = out.filter((r) => evalPreset(r, p));
    }
    rules.forEach((rule) => {
      out = out.filter((r) => {
        // A rule evaluates on ITS timeframe's metrics, not the table's.
        if (rule.tf && rule.tf !== candleSize) {
          const m = metricMaps.coreByTf?.[rule.tf]?.[r.symbol];
          return m ? evalRule({ ...r, ...m }, rule) : false;
        }
        return evalRule(r, rule);
      });
    });
    return sortScreenerRows(out, sort.id, sort.dir);
  }, [rows, search, sector, mcapRange, volRange, activePreset, rules, sort, isForex, candleSize, metricMaps.coreByTf]);

  // On-demand indicators: rows on screen outside the top-200 universe get
  // computed by the backend (capped/deduped) and merged on the next poll.
  const onDemandAsked = useRef(new Set());
  useEffect(() => {
    const missing = visible.slice(0, showCount)
      .filter((r) => r.rsi == null && !onDemandAsked.current.has(`${exchange}:${candleSize}:${r.symbol}`))
      .map((r) => r.symbol)
      .slice(0, 50);
    if (!missing.length) return undefined;
    missing.forEach((sym) => onDemandAsked.current.add(`${exchange}:${candleSize}:${sym}`));
    const timer = setTimeout(() => {
      const query = `exchange=${encodeURIComponent(exchange)}&quote=${encodeURIComponent(quote)}&tf=${encodeURIComponent(candleSize)}&symbols=${encodeURIComponent(missing.join(','))}${isForex ? '&assetClass=forex' : ''}`;
      api.get(`/api/screener/metrics?${query}`)
        .then((res) => {
          if (!res?.ok) return;
          setMetricMaps((prev) => ({
            ...prev,
            core: { ...prev.core, ...(res.coreByTf?.[candleSize] || {}) },
            coreByTf: { ...prev.coreByTf, [candleSize]: { ...(prev.coreByTf?.[candleSize] || {}), ...(res.coreByTf?.[candleSize] || {}) } },
          }));
          // One follow-up fetch picks up symbols that finished after this
          // response was built.
          setTimeout(() => {
            api.get(`/api/screener/metrics?${query}`).then((res2) => {
              if (!res2?.ok) return;
              setMetricMaps((prev) => ({
                ...prev,
                core: { ...prev.core, ...(res2.coreByTf?.[candleSize] || {}) },
                coreByTf: { ...prev.coreByTf, [candleSize]: { ...(prev.coreByTf?.[candleSize] || {}), ...(res2.coreByTf?.[candleSize] || {}) } },
              }));
            }).catch(() => {});
          }, 2500);
        })
        .catch(() => {});
    }, 600);
    return () => clearTimeout(timer);
  }, [visible, showCount, exchange, quote, candleSize, isForex]);

  const columns = COLUMN_SETS.find((c) => c.id === columnSet)?.cols || COLUMN_SETS[0].cols;
  const activeRuleCount = rules.length + (activePreset ? 1 : 0);
  const filterSummary = useMemo(() => {
    const parts = [];
    if (!isForex) {
      parts.push(exchange, quote);
      if (sector !== 'Any') parts.push(sector);
      const mc = MCAP_RANGES.find((x) => x.id === mcapRange);
      if (mc && mcapRange !== 'any') parts.push(mc.label);
      const vr = VOL_RANGES.find((x) => x.id === volRange);
      if (vr && volRange !== 'any') parts.push(vr.label);
    }
    parts.push(`${candleSize} candles`);
    parts.push(activeRuleCount ? `${activeRuleCount} rule${activeRuleCount === 1 ? '' : 's'}` : 'no rules');
    return parts.join(' · ');
  }, [isForex, exchange, quote, sector, mcapRange, volRange, candleSize, activeRuleCount]);

  function pickPreset(p) {
    setShowCount(PAGE);
    if (activePreset === p.id) {
      setActivePreset(null);
      setRules([]);
      return;
    }
    setActivePreset(p.id);
    setCandleSize(p.tf);
    setRules(p.rules || []);
    if (p.id === 'shorts-paying' || p.id === 'volume-waking') setColumnSet('derivatives');
    else if (p.id === 'near-high') setColumnSet('performance');
    else if (p.id === 'bullish-all') setColumnSet('mtf');
    else setColumnSet('overview');
  }

  // Saved scanners live on the server (sync across devices); localStorage
  // is only an offline fallback + one-time migration source.
  const scannersSynced = useRef(false);
  useEffect(() => {
    if (scannersSynced.current) return;
    scannersSynced.current = true;
    (async () => {
      try {
        const res = await api.get('/api/screener/scanners');
        let serverList = Array.isArray(res?.scanners) ? res.scanners : [];
        const local = (() => {
          try { return JSON.parse(localStorage.getItem('scanr.screener.my') || '[]'); } catch { return []; }
        })();
        const serverNames = new Set(serverList.map((x) => x.name));
        for (const entry of Array.isArray(local) ? local : []) {
          if (entry?.name && !serverNames.has(entry.name)) {
            const savedRes = await api.post('/api/screener/scanners', entry).catch(() => null);
            if (Array.isArray(savedRes?.scanners)) serverList = savedRes.scanners;
          }
        }
        if (serverList.length) {
          setMyScanners(serverList);
          try { localStorage.setItem('scanr.screener.my', JSON.stringify(serverList)); } catch { /* ignore */ }
        }
      } catch { /* offline: keep local list */ }
    })();
  }, []);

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
    api.post('/api/screener/scanners', entry)
      .then((res) => { if (Array.isArray(res?.scanners)) setMyScanners(res.scanners); })
      .catch(() => { /* local copy kept; next load migrates it */ });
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
    api.del('/api/screener/scanners', { name })
      .then((res) => { if (Array.isArray(res?.scanners)) setMyScanners(res.scanners); })
      .catch(() => { /* local copy already removed */ });
  }

  const cell = (row, col) => {
    const v = row[col];
    switch (col) {
      case 'market':
        return (
          <span className="scr-sym">
            <span className="scr-coin-ico" style={{ '--coin-h': coinHue(row.base) }} aria-hidden="true">{String(row.base).slice(0, 1)}</span>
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

  const ruleText = (rule) => ruleLabel(rule);

  return (
    <div className="scr">
      <div className="scr-head">
        <div className="scr-status">
          <span className="scr-status-dot" aria-hidden="true" />
          <span><strong>{visible.length}</strong> of {rows.length} markets</span>
          {updatedAt && <span className="scr-status-sep" aria-hidden="true">·</span>}
          {updatedAt && <span>Updated {updatedAt.toLocaleTimeString()}{stale ? ' (stale — upstream unavailable)' : ''}</span>}
          {!isForex && <span className="scr-dim">· indicators: top 200 by volume + on demand</span>}
          {metricsLoading && (
            <span className="scr-loading-pill">
              <i className="fa-solid fa-circle-notch fa-spin" aria-hidden="true" /> Loading {candleSize} indicators
            </span>
          )}
        </div>
        <div className="scr-search">
          <i className="fa-solid fa-magnifying-glass" aria-hidden="true" />
          <input className="input" placeholder="Search markets…" aria-label="Search screener"
            value={search} onChange={(e) => { setSearch(e.target.value); setShowCount(PAGE); }} />
        </div>
      </div>

      <section className="scr-panel" aria-label="Screener setup">
        <div className="scr-panel-row scr-myscanners">
          <button type="button" className="scr-row-toggle" aria-expanded={openSections.scanners}
            onClick={() => toggleSection('scanners')}>
            <i className={`fa-solid fa-chevron-${openSections.scanners ? 'down' : 'right'}`} aria-hidden="true" />
            <span className="scr-row-label">My scanners</span>
          </button>
          {openSections.scanners ? (
            <div className="scr-my-list">
              {myScanners.length === 0
                ? <span className="scr-hint">None yet — set filters or pick a preset, then save it as a scanner.</span>
                : myScanners.map((s) => (
                  <span key={s.name} className="scr-my-item">
                    <button type="button" className="scr-my-name" onClick={() => applyScanner(s)}>
                      <i className="fa-regular fa-bookmark" aria-hidden="true" /> {s.name}
                    </button>
                    <button type="button" className="scr-my-del" aria-label={`Delete ${s.name}`} onClick={() => deleteScanner(s.name)}>
                      <i className="fa-solid fa-xmark" />
                    </button>
                  </span>
                ))}
            </div>
          ) : (
            <span className="scr-hint scr-summary">{myScanners.length ? `${myScanners.length} saved scanner${myScanners.length === 1 ? '' : 's'}` : 'No saved scanners'}</span>
          )}
          <button type="button" className="scr-new-btn" onClick={saveScanner}>
            <i className="fa-solid fa-plus" aria-hidden="true" /> New
          </button>
        </div>

        {!isForex && (
          <div className="scr-panel-row scr-preset-row">
            <button type="button" className="scr-row-toggle" aria-expanded={openSections.presets}
              onClick={() => toggleSection('presets')}>
              <i className={`fa-solid fa-chevron-${openSections.presets ? 'down' : 'right'}`} aria-hidden="true" />
              <span className="scr-row-label">Presets</span>
            </button>
            {openSections.presets ? (
              <div className="scr-presets" role="group" aria-label="Screener presets">
                {ALTRADY_PRESETS.map((p) => (
                  <button key={p.id} type="button"
                    className={`scr-preset${activePreset === p.id ? ' active' : ''}`}
                    aria-pressed={activePreset === p.id}
                    onClick={() => pickPreset(p)}>
                    {p.label}
                  </button>
                ))}
              </div>
            ) : (
              <span className="scr-hint scr-summary">{activePreset ? ALTRADY_PRESETS.find((p) => p.id === activePreset)?.label : `${ALTRADY_PRESETS.length} presets`}</span>
            )}
          </div>
        )}

        <div className="scr-panel-row scr-filter-row">
          <button type="button" className="scr-row-toggle" aria-expanded={openSections.filters}
            onClick={() => toggleSection('filters')}>
            <i className={`fa-solid fa-chevron-${openSections.filters ? 'down' : 'right'}`} aria-hidden="true" />
            <span className="scr-row-label">Filters &amp; rules</span>
          </button>
          {openSections.filters ? (
            <div className="scr-filter-content">
              {!isForex && (
                <>
                  <label className="scr-field">
                    <span className="scr-field-k">Exchange</span>
                    <select className="scr-field-v" value={exchange} onChange={(e) => setExchange(e.target.value)}>
                      {EXCHANGES.map((ex) => (
                        <option key={ex} value={ex} disabled={!LIVE_EXCHANGES.has(ex)}>
                          {ex}{LIVE_EXCHANGES.has(ex) ? '' : ' (soon)'}
                        </option>
                      ))}
                    </select>
                    <i className="fa-solid fa-chevron-down scr-field-caret" aria-hidden="true" />
                  </label>
                  <label className="scr-field">
                    <span className="scr-field-k">Quote</span>
                    <select className="scr-field-v" value={quote} onChange={(e) => setQuote(e.target.value)}>
                      {QUOTES.map((q) => <option key={q} value={q}>{q}</option>)}
                    </select>
                    <i className="fa-solid fa-chevron-down scr-field-caret" aria-hidden="true" />
                  </label>
                  <label className="scr-field">
                    <span className="scr-field-k">Sector</span>
                    <select className="scr-field-v" value={sector} onChange={(e) => setSector(e.target.value)}>
                      {SECTOR_LIST.map((s) => <option key={s} value={s}>{s}</option>)}
                    </select>
                    <i className="fa-solid fa-chevron-down scr-field-caret" aria-hidden="true" />
                  </label>
                  <label className="scr-field">
                    <span className="scr-field-k">Market cap</span>
                    <select className="scr-field-v" value={mcapRange} onChange={(e) => setMcapRange(e.target.value)}>
                      {MCAP_RANGES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
                    </select>
                    <i className="fa-solid fa-chevron-down scr-field-caret" aria-hidden="true" />
                  </label>
                  <label className="scr-field">
                    <span className="scr-field-k">Volume 24h</span>
                    <select className="scr-field-v" value={volRange} onChange={(e) => setVolRange(e.target.value)}>
                      {VOL_RANGES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
                    </select>
                    <i className="fa-solid fa-chevron-down scr-field-caret" aria-hidden="true" />
                  </label>
                </>
              )}
              <label className="scr-field scr-field-sm">
                <span className="scr-field-k">Candle size</span>
                <select className="scr-field-v" value={candleSize} onChange={(e) => setCandleSize(e.target.value)}>
                  {CANDLE_SIZES.map((tf) => <option key={tf} value={tf}>{tf}</option>)}
                </select>
                <i className="fa-solid fa-chevron-down scr-field-caret" aria-hidden="true" />
              </label>
            </div>
          ) : (
            <span className="scr-hint scr-summary">{filterSummary}</span>
          )}
        </div>

        {openSections.filters && (
          <div className="scr-panel-row scr-rules-row">
            <div className="scr-chips">
              {activePreset && (
                <span className="scr-chip">
                  <i className="fa-solid fa-wand-magic-sparkles scr-chip-ic" aria-hidden="true" />
                  {ALTRADY_PRESETS.find((p) => p.id === activePreset)?.label}
                  <button type="button" aria-label="Clear preset" onClick={() => setActivePreset(null)}>
                    <i className="fa-solid fa-xmark" />
                  </button>
                </span>
              )}
              {rules.map((rule, i) => (
                <span key={`${rule.field}-${i}`} className="scr-chip">
                  {ruleText(rule)}
                  <button type="button" aria-label="Remove rule"
                    onClick={() => setRules((rs) => rs.filter((_, j) => j !== i))}>
                    <i className="fa-solid fa-xmark" />
                  </button>
                </span>
              ))}
            </div>
            <button type="button" className="scr-add-rule" onClick={() => setRuleModal(true)}>
              <i className="fa-solid fa-plus" aria-hidden="true" /> Add rule
            </button>
            {(rules.length > 0 || activePreset) && (
              <button type="button" className="scr-clear-rules" onClick={() => { setRules([]); setActivePreset(null); }}>
                Clear rules
              </button>
            )}
            {!rules.length && !activePreset && (
              <span className="scr-hint scr-rules-hint">No rules yet — pick a preset or add your own condition.</span>
            )}
          </div>
        )}
      </section>

      <div className="scr-toolbar">
        <div className="scr-viewtabs" role="tablist" aria-label="Column sets">
          {COLUMN_SETS.map((cs) => (
            <button key={cs.id} type="button" role="tab" aria-selected={columnSet === cs.id}
              className={`scr-viewtab${columnSet === cs.id ? ' active' : ''}`}
              onClick={() => setColumnSet(cs.id)}>
              {cs.label}
            </button>
          ))}
        </div>
        <div className="scr-toolbar-right">
          <span className="scr-count"><strong>{visible.length}</strong> markets</span>
          <button type="button" className="btn btn-sm scr-tool-btn" disabled={!visible.length}
            onClick={() => navigate(`/terminal?symbol=${encodeURIComponent(visible[0].symbol)}`)}>
            <i className="fa-solid fa-chart-line" aria-hidden="true" /> Open in terminal
          </button>
          <button type="button" className="btn btn-sm btn-primary scr-tool-btn" onClick={saveScanner}>
            <i className="fa-regular fa-bookmark" aria-hidden="true" /> Save as scanner
          </button>
        </div>
      </div>

      {error && <div className="scr-error"><i className="fa-solid fa-triangle-exclamation" aria-hidden="true" /> {error}</div>}

      <div className="scr-table-wrap">
        <table className="scr-table">
          <thead>
            <tr>
              <th className="scr-th-num">#</th>
              {columns.map((col) => (
                <th key={col} className={col === 'market' ? 'scr-th-sym' : ''}
                  aria-sort={sort.id === col ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
                  {UNSORTABLE.has(col) ? COL_LABELS[col] : (
                    <button type="button" className={`scr-th-btn${sort.id === col ? ' on' : ''}`}
                      onClick={() => setSort((s) => (s.id === col ? { id: col, dir: s.dir === 1 ? -1 : 1 } : { id: col, dir: -1 }))}>
                      <span>{col === 'rsi' ? `RSI 14 ${candleSize}` : col === 'rating' ? `Rating ${candleSize}` : col === 'score' ? `Score ${candleSize}` : COL_LABELS[col]}</span>
                      <i className={`fa-solid ${sort.id === col ? (sort.dir === 1 ? 'fa-arrow-up-short-wide' : 'fa-arrow-down-wide-short') : 'fa-sort'} scr-sort-ic`} aria-hidden="true" />
                    </button>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading && !rows.length ? Array.from({ length: 10 }).map((_, r) => (
              <tr key={`sk-${r}`} className="scr-skel-row" aria-hidden="true">
                {Array.from({ length: columns.length + 1 }).map((__, c) => (
                  <td key={c}><span className={`scr-skel${c === 1 ? ' scr-skel-sym' : ''}`} /></td>
                ))}
              </tr>
            )) : visible.slice(0, showCount).map((row, i) => (
              <tr key={row.symbol} onClick={() => setDetail(row)} title={`${row.base} details`}
                tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setDetail(row); } }}>
                <td className="scr-td-num">{i + 1}</td>
                {columns.map((col) => (
                  <td key={col} className={col === 'market' ? 'scr-td-sym' : 'scr-td-val'}>{cell(row, col)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {loading && rows.length > 0 && <div className="scr-empty scr-empty-inline"><i className="fa-solid fa-circle-notch fa-spin" /> Refreshing markets…</div>}
        {!loading && !visible.length && (
          <div className="scr-empty">
            <i className="fa-regular fa-face-frown" aria-hidden="true" />
            <strong>No markets match</strong>
            <span>Clear some rules or filters, or try another preset.</span>
          </div>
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
          coreByTf={metricMaps.coreByTf}
          candleSize={candleSize}
          defaultTf={candleSize}
          onClose={() => setRuleModal(false)}
          onAdd={(rule) => { setRules((rs) => [...rs, rule]); setRuleModal(false); setShowCount(PAGE); }}
        />
      )}

      {detail && (
        <DetailDialog
          row={detail} isForex={isForex} exchange={exchange} quote={quote} candleSize={candleSize}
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

function RuleModal({ rows, coreByTf, candleSize, defaultTf, onClose, onAdd }) {
  const [field, setField] = useState('rsi');
  const [tf, setTf] = useState(defaultTf);
  const [op, setOp] = useState('<');
  const [value, setValue] = useState('30');
  const def = RULE_FIELDS.find((f) => f.id === field);
  const rule = { field, op, value: Number(value), tf };
  const valueValid = value.trim() !== '' && Number.isFinite(rule.value);
  const tfReady = !def?.tf || tf === candleSize || Boolean(coreByTf?.[tf] && Object.keys(coreByTf[tf]).length);
  const matches = valueValid ? rows.filter((r) => {
    if (def?.tf && tf !== candleSize) {
      const m = coreByTf?.[tf]?.[r.symbol];
      return m ? evalRule({ ...r, ...m }, rule) : false;
    }
    return evalRule(r, rule);
  }).length : 0;
  const preview = `${def?.label || field}${def?.tf ? ` (${tf})` : ''} ${op} ${value || '…'}`;
  return (
    <div className="modal-scrim" onClick={onClose}>
      <div className="scr-modal" role="dialog" aria-modal="true" aria-label="Add rule" onClick={(e) => e.stopPropagation()}>
        <div className="scr-modal-head">
          <div>
            <strong className="scr-modal-title">Add rule</strong>
            <span className="scr-modal-sub">Match markets with a live indicator condition.</span>
          </div>
          <button type="button" className="scr-icon-btn" onClick={onClose} aria-label="Close">
            <i className="fa-solid fa-xmark" />
          </button>
        </div>
        <div className="scr-modal-body">
          <div className="scr-modal-grid">
            <label className={`scr-form-field${def?.tf ? '' : ' scr-span-2'}`}>
              <span>Indicator</span>
              <select className="select" value={field} onChange={(e) => setField(e.target.value)}>
                {RULE_FIELDS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
              </select>
            </label>
            {def?.tf && (
              <label className="scr-form-field">
                <span>Candle size</span>
                <select className="select" value={tf} onChange={(e) => setTf(e.target.value)}>
                  {CANDLE_SIZES.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </label>
            )}
            <label className="scr-form-field">
              <span>Condition</span>
              <select className="select" value={op} onChange={(e) => setOp(e.target.value)}>
                {RULE_OPS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </select>
            </label>
            <label className="scr-form-field">
              <span>Value</span>
              <input className="input" type="number" step="any" value={value}
                onChange={(e) => setValue(e.target.value)} />
            </label>
          </div>
          {def?.help && <p className="scr-help">{def.help}</p>}
          <div className="scr-expr">
            <span className="mono">{preview}</span>
            <span className="scr-expr-count">{tfReady ? <><strong>{matches}</strong> of {rows.length} markets match</> : `Loading ${tf} indicators…`}</span>
          </div>
        </div>
        <div className="scr-modal-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={!valueValid}
            onClick={() => onAdd(rule)}>
            <i className="fa-solid fa-plus" aria-hidden="true" /> Add rule
          </button>
        </div>
      </div>
    </div>
  );
}

function DetailDialog({ row, isForex, exchange, quote, candleSize, starred, onClose, onToggleWatchlist, onAddCard, navigate }) {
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
      <div className="scr-modal scr-detail" role="dialog" aria-modal="true" aria-label={`${row.base} details`}
        onClick={(e) => e.stopPropagation()}>
        <div className="scr-modal-head scr-detail-head">
          <div className="scr-detail-id">
            <span className="scr-coin-ico scr-coin-ico-lg" style={{ '--coin-h': coinHue(row.base) }} aria-hidden="true">{String(row.base).slice(0, 1)}</span>
            <div>
              <div className="scr-detail-title">
                <strong>{row.base}{!isForex && `/${quote === 'Any' ? 'USDT' : quote}`}</strong>
                <span className="scr-dim">{isForex ? 'Forex' : exchange}{row.sector ? ` · ${row.sector}` : ''}</span>
              </div>
              <div className="scr-detail-quote">
                <span className="mono scr-detail-price">{formatPrice(row.price)}</span>
                {pctCell(row.change24h)}
              </div>
            </div>
          </div>
          <button type="button" className="scr-icon-btn" onClick={onClose} aria-label="Close">
            <i className="fa-solid fa-xmark" />
          </button>
        </div>
        <div className="scr-detail-body">
          <div className="scr-detail-chart">
            <Suspense fallback={<div className="scr-empty">Loading chart…</div>}>
              <ScanrChart
                symbol={row.symbol}
                feed={isForex ? SCREENER_FX_FEED : exchange === 'Bybit' ? SCREENER_BYBIT_FEED : (exchange !== 'Binance' || (quote !== 'USDT' && quote !== 'Any') ? SCREENER_SPOT_FEED : SCREENER_FEED)}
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
          {alertMsg && <div className="scr-alert-msg"><i className="fa-regular fa-bell" aria-hidden="true" /> {alertMsg}</div>}
          <div className="scr-detail-actions">
            <button type="button" className="btn btn-sm" onClick={priceAlert}>
              <i className="fa-regular fa-bell" aria-hidden="true" /> Price alert
            </button>
            <button type="button" className="btn btn-sm" onClick={() => onToggleWatchlist(row.symbol)}>
              <i className={starred ? 'fa-solid fa-star' : 'fa-regular fa-star'} aria-hidden="true" /> Watchlist
            </button>
            <button type="button" className="btn btn-sm" onClick={() => navigate(`/bots?symbol=${encodeURIComponent(row.symbol)}`)}>
              <i className="fa-solid fa-robot" aria-hidden="true" /> Grid bot
            </button>
            <button type="button" className="btn btn-sm" onClick={() => navigate('/strategies')}>
              <i className="fa-solid fa-bolt" aria-hidden="true" /> Signal bot
            </button>
            <button type="button" className="btn btn-sm" onClick={() => { onAddCard(row.symbol, '15m'); onClose(); }}>
              <i className="fa-solid fa-plus" aria-hidden="true" /> Add chart card
            </button>
            <button type="button" className="btn btn-sm" onClick={() => navigate(`/coin-detail?sym=${encodeURIComponent(row.symbol)}`)}>
              <i className="fa-regular fa-circle-question" aria-hidden="true" /> Coin info
            </button>
            <button type="button" className="btn btn-sm btn-primary"
              onClick={() => navigate(`/terminal?symbol=${encodeURIComponent(row.symbol)}`)}>
              <i className="fa-solid fa-chart-line" aria-hidden="true" /> Open chart
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
