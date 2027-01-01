import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { fetchBinanceKlines } from '../utils/bybit';
import { UNIVERSE } from './settings/constants';
import CoinCell from '../components/scanner/CoinCell';
import { stepCandles } from '../components/scanner/zoom';
import { canPersistScannerDoc, isValidSettingsDoc, isValidWatchlistDoc, approx24hChange } from '../components/scanner/scannerState';
import './Scanner.css';

const CoinChartModal = lazy(() => import('../components/scanner/CoinChartModal'));
const Screener = lazy(() => import('../components/scanner/Screener'));

// Scanner — the core free+premium product page (not premium-gated, confirmed
// by the absence of data-premium-page/enforcePremiumAccess in the legacy
// public/index.html). Ported from public/index.html + the scanner-specific
// parts of public/js/app.js. Two large chunks of the legacy page are
// intentionally NOT ported here:
//   - A full duplicate "Settings" panel overlay — dead weight now that
//     Settings is its own React route (/settings).
//   - A full duplicate Bybit Trading Terminal overlay — Terminal is its own
//     React route (/terminal); the expanded chart links out to it instead.
//
// Backend-gap notes:
//   - GET /api/proxy/binance (klines/ticker/exchangeInfo proxy) does not
//     exist in server.js. The legacy page's entire grid silently showed
//     nothing but placeholders because every fetchAndDraw() call 404'd and
//     was swallowed by its try/catch. We fetch Binance's public futures API
//     directly from the browser instead (frontend/src/utils/bybit.js's
//     fetchBinanceKlines), the same fix already applied for Terminal/
//     Coin-Detail/Strategy — this actually RESTORES working data
//     instead of reproducing the (fully broken) production behavior.
//
// Scanner v2 layout: design-v2/scanner.html mirrored with the real data flow —
// `scn-toolbar`, `scn-filters`, a responsive `scn-grid`, and `.coin-cell`
// cards. Cards are candlestick/line price + volume only; the expanded coin
// modal is a backtesting-style chart window with a link to Terminal. Per-card
// timeframes, search add/remove, drag reorder and watchlist are all preserved.

const SCANNER_TF_OPTIONS = [
  { value: '1m', label: '1m' }, { value: '3m', label: '3m' }, { value: '5m', label: '5m' },
  { value: '15m', label: '15m' }, { value: '30m', label: '30m' }, { value: '1h', label: '1h' },
  { value: '2h', label: '2h' }, { value: '4h', label: '4h' }, { value: '1d', label: '1D' }, { value: '1w', label: '1W' },
];
const DEFAULT_ADD_TF = '15m';
const MAX_SCANNER_CARDS = 35;
const MAIN_SCANNER_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT', 'LINKUSDT'];
const FOREX_SCANNER_SYMBOLS = ['EUR_USD', 'GBP_USD', 'USD_JPY', 'AUD_USD', 'USD_CAD', 'USD_CHF', 'NZD_USD', 'EUR_JPY', 'XAU_USD'];
const DEFAULT_SCANNER_CARDS = MAIN_SCANNER_SYMBOLS.map((symbol, index) => ({
  id: `card_default_${symbol}_${index}`,
  symbol,
  timeframe: DEFAULT_ADD_TF,
}));
const DEFAULT_COLORS = { bull: '#22c585', bear: '#f4495f', lw: 2, price: '#e5e9f2' }; // SCAN-04: no RSI/MACD card colours (cards show price+volume)
const cardKey = (card) => `${card.symbol}:${card.timeframe}`;
const newCardId = () => `card_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

// Per-card chart zoom is a device view preference, so it lives in localStorage
// keyed by the saved card id. Without it the zoom reset on every reload.
const ZOOM_STORE_KEY = 'scanr.scanner.zoom.v1';
const SETTINGS_SAVE_DEBOUNCE_MS = 450;

function zoomStoreKey(isForex) {
  return isForex ? `${ZOOM_STORE_KEY}.forex` : ZOOM_STORE_KEY;
}

function readZoomStore(isForex = false) {
  try {
    const parsed = JSON.parse(localStorage.getItem(zoomStoreKey(isForex)) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}

function writeZoomStore(cards, isForex = false) {
  try {
    const map = {};
    cards.forEach((card) => { if (card.candles) map[card.id] = card.candles; });
    localStorage.setItem(zoomStoreKey(isForex), JSON.stringify(map));
  } catch { /* storage can be unavailable; zoom just falls back to the default */ }
}

const SCANNER_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'watchlist', label: 'Watchlist', star: true },
];

const SORTS = [
  { id: 'default', label: 'Default (manual)', short: 'Default' },
  { id: 'az', label: 'A → Z', short: 'A→Z' },
  { id: 'za', label: 'Z → A', short: 'Z→A' },
  { id: 'price-hi', label: 'Price High → Low', short: 'Price↓' },
  { id: 'price-lo', label: 'Price Low → High', short: 'Price↑' },
];

function getTimeframeLabel(v) {
  return SCANNER_TF_OPTIONS.find((o) => o.value === v)?.label || v;
}

function matchesFilter(card, activeFilter, watchlist) {
  if (activeFilter === 'watchlist') return watchlist.includes(card.symbol);
  return true;
}

function sortedCards(list, activeSort, dataMap) {
  if (activeSort === 'default') return list;
  return [...list].sort((a, b) => {
    const da = dataMap[cardKey(a)], db = dataMap[cardKey(b)];
    switch (activeSort) {
      case 'az': return a.symbol.localeCompare(b.symbol) || a.timeframe.localeCompare(b.timeframe);
      case 'za': return b.symbol.localeCompare(a.symbol) || b.timeframe.localeCompare(a.timeframe);
      case 'price-hi': return (db?.price || 0) - (da?.price || 0);
      case 'price-lo': return (da?.price || 0) - (db?.price || 0);
      default: return 0;
    }
  });
}

export default function Scanner() {
  const { activeMode } = useAuth();
  const mode = activeMode === 'forex' ? 'forex' : 'crypto';
  // One board component for both modes: market data, symbols, saved cards and
  // settings switch by mode; layout, zoom, drag, watchlist and modals are shared.
  return <ScannerBoard key={mode} isForex={mode === 'forex'} />;
}

function ScannerBoard({ isForex }) {
  const navigate = useNavigate();

  const TF_OPTIONS = useMemo(
    () => (isForex ? SCANNER_TF_OPTIONS.filter((tf) => tf.value !== '3m') : SCANNER_TF_OPTIONS),
    [],
  );
  const defaultCards = useMemo(() => {
    const symbols = isForex ? FOREX_SCANNER_SYMBOLS : MAIN_SCANNER_SYMBOLS;
    return symbols.map((symbol, index) => ({
      id: `${isForex ? 'fxcard' : 'card'}_default_${symbol}_${index}`,
      symbol,
      timeframe: DEFAULT_ADD_TF,
    }));
  }, []);
  const symLabel = useCallback((sym) => (
    isForex ? String(sym || '').replace('_', '/') : String(sym || '').replace('USDT', '')
  ), [isForex]);

  const [cards, setCards] = useState([]);
  const [dataMap, setDataMap] = useState({});
  const [liveQuotes, setLiveQuotes] = useState({});
  const [colors, setColors] = useState(DEFAULT_COLORS);
  const [priceType, setPriceType] = useState('line');
  const [activeFilter, setActiveFilter] = useState('all');
  const [activeSort, setActiveSort] = useState('default');
  const [watchlist, setWatchlist] = useState([]);
  const [openCard, setOpenCard] = useState(null);
  const [search, setSearch] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchActive, setSearchActive] = useState(0);
  const [addTf, setAddTf] = useState(DEFAULT_ADD_TF);
  const [searchUniverse, setSearchUniverse] = useState(() => (isForex ? FOREX_SCANNER_SYMBOLS : UNIVERSE));
  const [fxInstruments, setFxInstruments] = useState({});
  const [dataError, setDataError] = useState('');
  const [notice, setNotice] = useState(null);
  const [dragState, setDragState] = useState({ src: null, over: null });
  const [resizeTick, setResizeTick] = useState(0);
  const [loaded, setLoaded] = useState(false);
  // SCAN-01: per-document load status. A failed load must never be treated
  // as an empty board — persistence stays off until that document loads.
  const [loadStatus, setLoadStatus] = useState({ settings: 'loading', watchlist: 'loading' });
  const [reloadNonce, setReloadNonce] = useState(0);
  const [tab, setTab] = useState(() => {
    try { return localStorage.getItem('scanr.scanner.tab') === 'screener' ? 'screener' : 'charts'; }
    catch { return 'charts'; }
  });
  useEffect(() => {
    try { localStorage.setItem('scanr.scanner.tab', tab); } catch { /* ignore */ }
  }, [tab]);
  const [calendarEvents, setCalendarEvents] = useState([]);

  const cardsRef = useRef(cards);
  const settingsLoadedRef = useRef(false);
  const watchlistLoadedRef = useRef(false);
  const noticeTimerRef = useRef(null);
  const searchInputRef = useRef(null);
  const dragOriginRef = useRef(null);
  const inflightRef = useRef(new Set());
  const refreshRunningRef = useRef(false);
  const saveTimerRef = useRef(null);
  const pendingSettingsRef = useRef(null);

  useEffect(() => { cardsRef.current = cards; }, [cards]);
  useEffect(() => () => clearTimeout(noticeTimerRef.current), []);

  function showNotice(message) {
    setNotice(message);
    clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setNotice(null), 2600);
  }

  // ── Boot: load every scanner-related settings doc once ─────────────
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [settingsRes, watchlistRes, instRes] = await Promise.all([
        api.get('/api/settings').then((v) => ({ ok: isValidSettingsDoc(v), value: v })).catch(() => ({ ok: false, value: null })),
        api.get('/api/watchlist').then((v) => ({ ok: isValidWatchlistDoc(v), value: v })).catch(() => ({ ok: false, value: null })),
        isForex ? api.get('/api/instruments?assetClass=forex').catch(() => ({ instruments: [] })) : Promise.resolve(null),
      ]);
      if (cancelled) return;
      const s = settingsRes.ok ? settingsRes.value : {};
      const wl = watchlistRes.ok ? watchlistRes.value : null;
      const list = Array.isArray(instRes?.instruments) ? instRes.instruments : [];
      const bySymbol = Object.fromEntries(list.map((i) => [i.symbol, i]));
      if (isForex) {
        setFxInstruments(bySymbol);
        const symbols = list.map((i) => i.symbol).filter(Boolean);
        if (symbols.length) setSearchUniverse(symbols);
      }
      if (s.colors) setColors((c) => ({ ...c, ...s.colors }));
      if (s.priceType) setPriceType(s.priceType);
      if (s.activeSort) setActiveSort(s.activeSort);
      const rawSaved = isForex ? s.forexScannerCards : s.scannerCards;
      const savedCards = Array.isArray(rawSaved)
        ? rawSaved.filter((card) => (
          card && card.id && card.symbol
          && TF_OPTIONS.some((opt) => opt.value === card.timeframe)
          && (!isForex || !Object.keys(bySymbol).length || bySymbol[card.symbol])
        ))
        : [];
      const zoomStore = readZoomStore(isForex);
      const withSavedZoom = (card) => {
        const saved = Number(zoomStore[card.id]);
        return Number.isFinite(saved) && saved > 0 ? { ...card, candles: saved } : card;
      };
      setCards(savedCards.length
        ? savedCards.slice(0, MAX_SCANNER_CARDS).map(withSavedZoom)
        : defaultCards.map((card) => withSavedZoom({ ...card })));
      if (Array.isArray(wl)) setWatchlist(wl);

      // Only a successful settings load enables board persistence; only a
      // successful watchlist load enables star writes (SCAN-01).
      settingsLoadedRef.current = settingsRes.ok;
      watchlistLoadedRef.current = watchlistRes.ok;
      setLoadStatus({
        settings: settingsRes.ok ? 'ok' : 'error',
        watchlist: watchlistRes.ok ? 'ok' : 'error',
      });
      setLoaded(true);
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isForex, TF_OPTIONS, defaultCards, reloadNonce]);

  // ── Live prices ───────────────────────────────────────────────────
  // One lightweight 24h-ticker request every 3s, filtered to the symbols on
  // the board. Updating a small quote map does not redraw the card canvases,
  // so this stays cheap even with a full grid.
  const liveSymbolsKey = useMemo(
    () => [...new Set(cards.map((card) => card.symbol))].sort().join(','),
    [cards],
  );

  // Upcoming high/medium/low-impact calendar events for the next 24h, used
  // for the small calendar badge on matching coin cards.
  useEffect(() => {
    if (!liveSymbolsKey) return undefined;
    let cancelled = false;
    const load = () => {
      api.get(`/api/calendar/upcoming?hours=24&symbols=${encodeURIComponent(liveSymbolsKey)}${isForex ? '&assetClass=forex' : ''}`)
        .then((d) => { if (!cancelled) setCalendarEvents(Array.isArray(d?.events) ? d.events : []); })
        .catch(() => { /* calendar badges are optional */ });
    };
    load();
    const timer = setInterval(load, 60000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [liveSymbolsKey, isForex]);

  useEffect(() => {
    if (!liveSymbolsKey) return undefined;
    const symbols = liveSymbolsKey.split(',').filter(Boolean);
    if (!symbols.length) return undefined;
    const wanted = new Set(symbols);
    let cancelled = false;
    let timer = null;
    let controller = null;

    const tick = async () => {
      if (cancelled || document.hidden) return;
      if (isForex) {
        try {
          const res = await api.get(`/api/market/tickers?symbols=${encodeURIComponent(liveSymbolsKey)}`);
          if (cancelled) return;
          setDataError('');
          const rows = Array.isArray(res?.tickers) ? res.tickers : [];
          setLiveQuotes((prev) => {
            let changed = false;
            const next = { ...prev };
            rows.forEach((row) => {
              const price = Number(row.price);
              if (!row.symbol || !Number.isFinite(price)) return;
              const old = prev[row.symbol];
              const q = {
                price,
                bid: row.bid,
                ask: row.ask,
                spreadPips: row.spreadPips,
                // SCAN-03: forex ticker change is vs previous session close,
                // not rolling 24h — carry the basis, never alias to change24h.
                changePct: Number.isFinite(Number(row.sessionChangePct ?? row.changePct)) ? Number(row.sessionChangePct ?? row.changePct) : undefined,
                changeBasis: row.changeBasis || 'session',
              };
              if (!old || old.price !== q.price || old.changePct !== q.changePct || old.spreadPips !== q.spreadPips) {
                next[row.symbol] = q;
                changed = true;
              }
            });
            return changed ? next : prev;
          });
        } catch (e) {
          if (!cancelled) setDataError(e.message || 'Forex market data is unavailable right now.');
        }
        return;
      }
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      try {
        // Futures ticker/24hr only supports a single `symbol` (the `symbols`
        // filter is spot-only), so for a small board fetch just the symbols on
        // screen instead of the whole 70 KB market-wide payload every 3 s.
        // Larger boards fall back to the single full-market request.
        let rows;
        if (symbols.length <= 16) {
          const results = await Promise.all(symbols.map((symbol) => (
            fetch(`https://fapi.binance.com/fapi/v1/ticker/24hr?symbol=${encodeURIComponent(symbol)}`, { signal })
              .then((res) => (res.ok ? res.json() : null))
              .catch(() => null)
          )));
          rows = results.flatMap((row) => (Array.isArray(row) ? row : row && typeof row === 'object' ? [row] : []));
        } else {
          const response = await fetch('https://fapi.binance.com/fapi/v1/ticker/24hr', { signal });
          if (!response.ok) return;
          rows = await response.json();
        }
        if (cancelled || signal.aborted || !Array.isArray(rows)) return;
        setLiveQuotes((prev) => {
          let changed = false;
          const next = { ...prev };
          rows.forEach((row) => {
            if (!wanted.has(row.symbol)) return;
            const price = Number(row.lastPrice);
            const change24h = Number(row.priceChangePercent);
            if (!Number.isFinite(price)) return;
            const old = prev[row.symbol];
            if (old?.price !== price || old?.change24h !== change24h) {
              next[row.symbol] = {
                price,
                change24h: Number.isFinite(change24h) ? change24h : undefined,
                changeBasis: '24h',
              };
              changed = true;
            }
          });
          return changed ? next : prev;
        });
      } catch { /* the 20s kline poll still keeps the cards usable */ }
    };

    tick();
    timer = setInterval(tick, isForex ? 5000 : 3000);
    const onVisibility = () => { if (!document.hidden) tick(); };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      cancelled = true;
      clearInterval(timer);
      controller?.abort();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [liveSymbolsKey, isForex]);

  // Search the full venue universe: Binance USD-M perpetuals in crypto mode,
  // the OANDA instrument registry (already loaded at boot) in forex mode.
  useEffect(() => {
    if (isForex) return undefined;
    let cancelled = false;
    fetch('https://fapi.binance.com/fapi/v1/exchangeInfo')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !data?.symbols) return;
        const live = data.symbols
          .filter((item) => item.status === 'TRADING' && item.contractType === 'PERPETUAL' && item.quoteAsset === 'USDT')
          .map((item) => item.symbol);
        if (live.length) {
          // Once exchangeInfo is available, use the real USD-M perpetual
          // universe only. The bundled UNIVERSE includes spot symbols that
          // would 400 on the futures kline endpoint.
          setSearchUniverse([...new Set(live)].sort());
        }
      })
      .catch(() => { /* keep bundled universe */ });
    return () => { cancelled = true; };
  }, [isForex]);

  // ── Persist scanner settings (post-boot), debounced ────────────────
  // Drag reordering and quick toggles fire several state updates in a row;
  // coalesce them into one save 450 ms after the last change.
  useEffect(() => {
    if (!settingsLoadedRef.current) return undefined;
    let payload;
    if (isForex) {
      // Forex board lives in its own settings field so the crypto board and
      // symbols stay untouched.
      payload = { forexScannerCards: cards, colors, priceType, activeSort };
    } else {
      const uniqueSymbols = [...new Set(cards.map((card) => card.symbol))];
      payload = {
        symbols: uniqueSymbols,
        activeSymbols: uniqueSymbols,
        scannerCards: cards,
        colors, priceType, activeSort,
      };
    }
    pendingSettingsRef.current = payload;
    clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      const body = pendingSettingsRef.current;
      pendingSettingsRef.current = null;
      if (body) api.post('/api/settings', body).catch(() => {});
    }, SETTINGS_SAVE_DEBOUNCE_MS);
    return () => clearTimeout(saveTimerRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cards, colors, priceType, activeSort, isForex]);

  // Flush an unsaved change if the user leaves the page before the debounce fires.
  useEffect(() => () => {
    clearTimeout(saveTimerRef.current);
    const body = pendingSettingsRef.current;
    pendingSettingsRef.current = null;
    if (body) api.post('/api/settings', body).catch(() => {});
  }, []);

  // ── Data fetch loop ──────────────────────────────────────────────
  // Same board for both modes; only the candle source changes: Binance public
  // futures klines in crypto mode, the backend's free forex feed in forex mode.
  const fetchAndDraw = useCallback(async (sym, tf) => {
    const key = `${sym}:${tf}`;
    if (inflightRef.current.has(key)) return;
    inflightRef.current.add(key);
    try {
      let klines;
      let change24h;
      let staleInfo = null;
      if (isForex) {
        const res = await api.get(`/api/market/candles?assetClass=forex&symbol=${encodeURIComponent(sym)}&timeframe=${encodeURIComponent(tf)}&limit=200`);
        const rows = Array.isArray(res?.candles) ? res.candles : [];
        klines = rows.map((c) => [c.time, c.open, c.high, c.low, c.close, c.volume]);
        // SCAN-03: approximate rolling-24h from candles (TF <= 1h only,
        // labelled 24h≈); never a session/intraweek change in disguise.
        const approx = approx24hChange(rows, tf);
        if (approx != null) change24h = approx;
        if (rows.length) setDataError('');
        const lastRow = rows[rows.length - 1];
        if (lastRow?.stale) staleInfo = { stale: true, asOf: lastRow.asOf ?? null };
      } else {
        klines = await fetchBinanceKlines(sym, tf, 200);
      }
      if (!Array.isArray(klines) || klines.length < 10) return;
      const closes = klines.map((k) => parseFloat(k[4]));
      const volumes = klines.map((k) => parseFloat(k[5]));
      const times = klines.map((k) => Math.floor(Number(k[0]) / 1000));
      const price = closes[closes.length - 1];
      const N = 50;
      const ohlcFull = klines.map((k) => [parseFloat(k[1]), parseFloat(k[2]), parseFloat(k[3]), parseFloat(k[4])]);
      const entry = {
        price,
        ohlc: ohlcFull.slice(-N), volume: volumes.slice(-N), times: times.slice(-N),
        ohlcFull, volumeFull: volumes, timesFull: times,
      };
      if (Number.isFinite(change24h)) { entry.change24h = change24h; entry.changeBasis = '24h-approx'; }
      if (staleInfo) { entry.stale = true; entry.asOf = staleInfo.asOf; }
      setDataMap((prev) => ({ ...prev, [key]: entry }));
    } catch (e) {
      /* silent — the error banner (forex) or legacy catch-all (crypto) */
      if (isForex && e?.message) setDataError(e.message);
    }
    finally { inflightRef.current.delete(key); }
  }, [isForex]);

  useEffect(() => {
    if (!loaded) return;
    const run = async () => {
      if (document.hidden || refreshRunningRef.current) return;
      refreshRunningRef.current = true;
      try {
        const unique = [];
        const seen = new Set();
        cardsRef.current.forEach((card) => {
          const key = `${card.symbol}:${card.timeframe}`;
          if (seen.has(key)) return;
          seen.add(key);
          unique.push(card);
        });
        let index = 0;
        const worker = async () => {
          while (index < unique.length) {
            const card = unique[index];
            index += 1;
            await fetchAndDraw(card.symbol, card.timeframe);
          }
        };
        await Promise.all(Array.from({ length: Math.min(4, unique.length) }, worker));
      } finally {
        refreshRunningRef.current = false;
      }
    };
    run();
    const id = setInterval(run, 20000);
    const onVisibility = () => { if (!document.hidden) run(); };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [loaded, fetchAndDraw]);

  // Redraw cells on container resize (cell canvases read their own
  // offsetWidth/Height, which CSS — not this component — governs).
  useEffect(() => {
    const onResize = () => setResizeTick((t) => t + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // ── Card add/remove/timeframe (search box + per-card controls) ──
  function addCard(symbol, timeframe = addTf) {
    const tf = TF_OPTIONS.some((opt) => opt.value === timeframe) ? timeframe : DEFAULT_ADD_TF;
    if (cardsRef.current.some((item) => item.symbol === symbol && item.timeframe === tf)) {
      showNotice(`${symLabel(symbol)} ${tf} is already on the board`);
      return;
    }
    if (cardsRef.current.length >= MAX_SCANNER_CARDS) {
      showNotice(`Board limit reached · ${MAX_SCANNER_CARDS} cards max`);
      return;
    }
    const card = { id: newCardId(), symbol, timeframe: tf };
    setCards((prev) => [card, ...prev]);
    fetchAndDraw(symbol, tf);
    showNotice(`Added ${symLabel(symbol)} · ${getTimeframeLabel(tf)}`);
  }

  function removeCard(cardId) {
    setCards((prev) => {
      const next = prev.filter((card) => card.id !== cardId);
      writeZoomStore(next, isForex);
      return next;
    });
    setOpenCard((current) => (current?.id === cardId ? null : current));
  }

  function updateCardTimeframe(cardId, timeframe) {
    const card = cardsRef.current.find((item) => item.id === cardId);
    if (!card || card.timeframe === timeframe) return;
    if (cardsRef.current.some((item) => item.id !== cardId && item.symbol === card.symbol && item.timeframe === timeframe)) {
      showNotice(`${symLabel(card.symbol)} ${timeframe} is already on the board`);
      return;
    }
    setCards((prev) => prev.map((item) => (item.id === cardId ? { ...item, timeframe } : item)));
    setOpenCard((current) => (current?.id === cardId ? { ...current, timeframe } : current));
    fetchAndDraw(card.symbol, timeframe);
  }

  function zoomCard(cardId, direction) {
    setCards((prev) => {
      const next = prev.map((card) => (
        card.id === cardId ? { ...card, candles: stepCandles(card.candles, direction) } : card
      ));
      writeZoomStore(next, isForex);
      return next;
    });
  }

  function openModal(cardId) {
    const card = cardsRef.current.find((item) => item.id === cardId);
    if (!card) return;
    setOpenCard(card);
    if (!dataMap[cardKey(card)]) fetchAndDraw(card.symbol, card.timeframe);
  }

  function toggleWatchlist(sym) {
    // SCAN-01: never write a watchlist we failed to load — a 1-item list
    // would overwrite the saved one.
    if (!canPersistScannerDoc(watchlistLoadedRef.current ? 'ok' : loadStatus.watchlist)) {
      showNotice('Watchlist failed to load — retry before editing it');
      return;
    }
    const next = watchlist.includes(sym) ? watchlist.filter((s) => s !== sym) : [...watchlist, sym];
    setWatchlist(next);
    api.post('/api/watchlist', { symbols: next }).catch(() => {
      showNotice('Watchlist save failed');
    });
  }

  // ── Drag reorder (grid mode) ────────────────────────────────────
  // Reorder while the pointer is over a card so the dragged card visibly
  // takes that slot and the card that was there shifts to the next slot.
  function handleDragOver(dstId) {
    const src = dragState.src;
    if (!src) return;
    if (src === dstId) {
      setDragState((prev) => (prev.over === dstId ? prev : { ...prev, over: dstId }));
      return;
    }
    if (dragState.over === dstId) return;
    setDragState((prev) => ({ ...prev, over: dstId }));
    setCards((prev) => {
      const si = prev.findIndex((card) => card.id === src);
      const di = prev.findIndex((card) => card.id === dstId);
      if (si < 0 || di < 0 || si === di) return prev;
      const forward = si < di;
      const arr = [...prev];
      const [moved] = arr.splice(si, 1);
      const targetIndex = arr.findIndex((card) => card.id === dstId);
      if (targetIndex < 0) return prev;
      // Forward drags land the card at the hovered card's slot; backward
      // drags land it before the hovered card. Either way the hovered card
      // shifts one place to make room instead of the dragged card jumping
      // to the far side of it.
      arr.splice(forward ? targetIndex + 1 : targetIndex, 0, moved);
      return arr;
    });
  }

  function handleDrop() {
    // The grid has already been reordered during drag-over.
    dragOriginRef.current = null;
    setDragState({ src: null, over: null });
  }

  function handleDragStart(id) {
    dragOriginRef.current = cardsRef.current.map((card) => ({ ...card }));
    setDragState({ src: id, over: null });
  }

  function handleDragEnd() {
    // Dropping outside a card (or pressing Escape) restores the prior order.
    if (dragOriginRef.current) {
      setCards(dragOriginRef.current);
      dragOriginRef.current = null;
    }
    setDragState({ src: null, over: null });
  }

  // ── Derived: filtered + sorted card list, counts ────────────────
  const counts = useMemo(() => {
    const c = { all: 0, watchlist: 0 };
    cards.forEach((card) => {
      if (watchlist.includes(card.symbol)) c.watchlist++;
      c.all++;
    });
    return c;
  }, [cards, watchlist]);

  const visibleCards = useMemo(() => {
    const matching = cards.filter((card) => matchesFilter(card, activeFilter, watchlist));
    return activeSort === 'default' ? matching : sortedCards(matching, activeSort, dataMap);
  }, [cards, activeFilter, activeSort, dataMap, watchlist]);

  const calendarBySymbol = useMemo(() => {
    const impactRank = { high: 3, medium: 2, low: 1 };
    const map = {};
    const symbols = [...new Set(cards.map((card) => card.symbol))];
    symbols.forEach((sym) => {
      let hits;
      if (isForex) {
        const inst = fxInstruments[sym];
        const currencies = [inst?.base || sym.split('_')[0], inst?.quote || sym.split('_')[1]]
          .filter(Boolean).map((c) => String(c).toUpperCase());
        hits = calendarEvents.filter((ev) => Array.isArray(ev.coins) && ev.coins.some((c) => currencies.includes(String(c).toUpperCase())));
      } else {
        const base = sym.replace(/USDT$/i, '').toUpperCase();
        hits = calendarEvents.filter((ev) => {
          const coins = Array.isArray(ev.coins) ? ev.coins : [];
          // Coin-specific events (e.g. token unlocks) apply to their coin; a
          // generic macro event only earns a badge when it is high impact —
          // otherwise every card shows the same medium-impact data print.
          if (coins.length) return coins.some((c) => String(c).toUpperCase() === base);
          return String(ev.impact || '').toLowerCase() === 'high';
        });
      }
      hits.sort((a, b) => (impactRank[b.impact] || 0) - (impactRank[a.impact] || 0)
        || new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime());
      if (hits[0]) map[sym] = hits[0];
    });
    return map;
  }, [cards, calendarEvents, isForex, fxInstruments]);

  // ── Search dropdown ─────────────────────────────────────────────
  const searchResults = useMemo(() => {
    const raw = search.trim().toUpperCase();
    if (!raw) return [];
    if (isForex) {
      const q = raw.replace(/\s+/g, '');
      const compactQ = q.replace(/[^A-Z0-9]/g, '');
      return searchUniverse
        .map((symbol) => {
          const inst = fxInstruments[symbol];
          const display = String(inst?.displaySymbol || symbol.replace('_', '/')).toUpperCase();
          const compact = display.replace(/[^A-Z0-9]/g, '');
          const rank = display === q || compact === compactQ ? 0
            : (display.startsWith(q) || compact.startsWith(compactQ) ? 1
              : (display.includes(q) || compact.includes(compactQ) ? 2 : 99));
          return { symbol, rank };
        })
        .filter((item) => item.rank < 99)
        .sort((a, b) => a.rank - b.rank || a.symbol.localeCompare(b.symbol))
        .slice(0, 40)
        .map((item) => item.symbol);
    }
    const q = raw.replace('USDT', '');
    return searchUniverse
      .map((symbol) => {
        const base = symbol.replace('USDT', '');
        const rank = base === q ? 0 : base.startsWith(q) ? 1 : base.includes(q) ? 2 : 99;
        return { symbol, rank };
      })
      .filter((item) => item.rank < 99)
      .sort((a, b) => a.rank - b.rank || a.symbol.localeCompare(b.symbol))
      .slice(0, 40)
      .map((item) => item.symbol);
  }, [search, searchUniverse, isForex, fxInstruments]);

  const activeSearchIndex = searchResults.length ? Math.min(searchActive, searchResults.length - 1) : -1;

  function onSearchKeyDown(e) {
    if (e.key === 'Escape') { setSearchOpen(false); setSearchActive(0); e.target.blur(); return; }
    if (e.key === 'ArrowDown') {
      if (searchResults.length) { e.preventDefault(); setSearchActive((searchResults.length ? Math.min(searchActive, searchResults.length - 1) + 1 : 0) % searchResults.length); }
      return;
    }
    if (e.key === 'ArrowUp') {
      if (searchResults.length) {
        e.preventDefault();
        const current = Math.min(searchActive, searchResults.length - 1);
        setSearchActive(current <= 0 ? searchResults.length - 1 : current - 1);
      }
      return;
    }
    if (e.key === 'Enter') {
      const symbol = searchResults[activeSearchIndex] ?? searchResults[0];
      if (symbol) {
        addCard(symbol, addTf);
        setSearch(''); setSearchOpen(false); setSearchActive(0);
      }
    }
  }

  const modalData = openCard ? dataMap[cardKey(openCard)] : null;
  const atCardLimit = cards.length >= MAX_SCANNER_CARDS;

  return (
    <div className="page-shell page-shell-wide scn-page" onClick={() => setSearchOpen(false)}>
      <div className="page-head scn-page-head">
        <div>
          <div className="eyebrow"><i className="fa-solid fa-satellite-dish" />{isForex ? 'Forex scanner · live forex & metals' : 'Market scanner'}</div>
          <h1 className="page-title">Find the move <em>before</em> it happens.</h1>
          <div className="page-sub">
            <span>{loaded ? `${cards.length} charts on the board` : 'Loading board…'}</span><span className="dot" />
            <span>{isForex ? 'Live forex & metals · free Yahoo Finance data' : 'Live Binance futures universe'}</span><span className="dot" />
            <span className="mono">refreshed continuously</span>
          </div>
        </div>
        <div className="page-actions">
          <button className="btn" type="button" onClick={() => setActiveFilter(activeFilter === 'watchlist' ? 'all' : 'watchlist')}>
            <i className="fa-regular fa-star" /> {activeFilter === 'watchlist' ? 'Show all' : 'Watchlist'}
          </button>
          <button className="btn btn-primary" type="button" onClick={() => navigate('/terminal')}>
            Open terminal <i className="fa-solid fa-arrow-up-right-from-square" />
          </button>
        </div>
      </div>
      {isForex && dataError && (
        <div className="card" style={{ padding: '14px 18px', marginBottom: 14, display: 'flex', alignItems: 'center', gap: 12, justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <span><i className="fa-solid fa-triangle-exclamation" style={{ marginRight: 8, color: 'var(--warn-500, #f59e0b)' }} />{dataError}</span>
          <span className="tiny dim">Pairs, prices and charts use free forex data; OANDA is only needed for trading.</span>
        </div>
      )}
      {(loadStatus.settings === 'error' || loadStatus.watchlist === 'error') && (
        <div className="card" style={{ padding: '14px 18px', marginBottom: 14, display: 'flex', alignItems: 'center', gap: 12, justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <span>
            <i className="fa-solid fa-triangle-exclamation" style={{ marginRight: 8, color: 'var(--warn-500, #f59e0b)' }} />
            {loadStatus.settings === 'error' && loadStatus.watchlist === 'error'
              ? 'Your saved board and watchlist could not be loaded.'
              : loadStatus.settings === 'error'
                ? 'Your saved board could not be loaded.'
                : 'Your watchlist could not be loaded.'}
            {' '}Showing defaults locally — changes will not be saved until loading succeeds, so your saved data stays safe.
          </span>
          <button
            className="btn"
            type="button"
            onClick={() => {
              setLoadStatus({ settings: 'loading', watchlist: 'loading' });
              setReloadNonce((n) => n + 1);
            }}
          >
            Retry load
          </button>
        </div>
      )}
      <div className="scn-tabs" role="tablist" aria-label="Scanner views">
        <button type="button" role="tab" aria-selected={tab === 'charts'}
          className={`scn-tab${tab === 'charts' ? ' active' : ''}`} onClick={() => setTab('charts')}>
          <i className="fa-solid fa-chart-line" /> Charts
        </button>
        <button type="button" role="tab" aria-selected={tab === 'screener'}
          className={`scn-tab${tab === 'screener' ? ' active' : ''}`} onClick={() => setTab('screener')}>
          <i className="fa-solid fa-table-list" /> Screener
        </button>
      </div>
      {tab === 'screener' && (
        <Suspense fallback={<div className="scn-empty">Loading screener…</div>}>
          <Screener
            isForex={isForex}
            watchlist={watchlist}
            onToggleWatchlist={toggleWatchlist}
            onAddCard={(symbol, tf) => addCard(symbol, tf)}
          />
        </Suspense>
      )}
      {tab === 'charts' && (<>
      <div className="scn-toolbar">
        <div className="scn-search" onClick={(event) => event.stopPropagation()}>
          <i className="fa-solid fa-magnifying-glass" aria-hidden="true" />
          <input
            ref={searchInputRef}
            className="input"
            placeholder={isForex ? 'Search pair… (EUR/USD, gold)' : 'Search symbol…'}
            aria-label={isForex ? 'Search forex pairs' : 'Search symbols'}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={Boolean(searchOpen && search.trim())}
            aria-controls="scn-search-results"
            aria-activedescendant={searchOpen && search.trim() && activeSearchIndex >= 0 ? `scn-result-${activeSearchIndex}` : undefined}
            autoComplete="off"
            spellCheck="false"
            value={search}
            onChange={(event) => { setSearch(event.target.value); setSearchOpen(true); setSearchActive(0); }}
            onFocus={() => setSearchOpen(true)}
            onKeyDown={onSearchKeyDown}
          />
          {searchOpen && search.trim() && (
            <div className="scn-search-results" id="scn-search-results" role="listbox" aria-label="Search results">
              <div className="scn-add-tf" role="presentation">
                <span>Add at</span>
                {TF_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={`scn-tf-chip${addTf === option.value ? ' active' : ''}`}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => setAddTf(option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              {searchResults.length === 0 && <div className="scn-search-empty" role="presentation">No results for &quot;{search}&quot;</div>}
              {searchResults.map((symbol, index) => (
                <button
                  key={symbol}
                  id={`scn-result-${index}`}
                  type="button"
                  role="option"
                  aria-selected={index === activeSearchIndex}
                  className={`scn-result${index === activeSearchIndex ? ' active' : ''}`}
                  disabled={atCardLimit}
                  title={atCardLimit ? `Board full · ${MAX_SCANNER_CARDS} cards max` : `Add ${symLabel(symbol)} at ${getTimeframeLabel(addTf)}`}
                  onMouseEnter={() => setSearchActive(index)}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    addCard(symbol, addTf);
                    setSearch('');
                    setSearchOpen(false);
                    setSearchActive(0);
                  }}
                >
                  <span className="scn-result-sym">
                    {isForex
                      ? (fxInstruments[symbol]?.displaySymbol || symbol.replace('_', '/'))
                      : <>{symbol.replace('USDT', '')}<small>/USDT</small></>}
                  </span>
                  <span className="scn-result-add">{atCardLimit ? 'Board full' : `+ Add ${getTimeframeLabel(addTf)}`}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="divider-v" />

        <select
          className="select scn-sort"
          value={activeSort}
          aria-label="Sort scanner cards"
          onClick={(event) => event.stopPropagation()}
          onChange={(event) => setActiveSort(event.target.value)}
        >
          {SORTS.map((sort) => (
            <option key={sort.id} value={sort.id}>Sort: {sort.label}</option>
          ))}
        </select>

        <div className="scn-chart-mode" role="group" aria-label="Chart style">
          <button
            type="button"
            className={`scn-chart-mode-btn${priceType === 'line' ? ' active' : ''}`}
            data-chart-mode="line"
            aria-label="Line chart"
            aria-pressed={priceType === 'line'}
            title="Line chart"
            onClick={() => setPriceType('line')}
          >
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2.5 14.5 7 10l3 2.5 6.5-7" /><path d="M12.5 5.5h4v4" /></svg>
          </button>
          <button
            type="button"
            className={`scn-chart-mode-btn${priceType === 'candle' ? ' active' : ''}`}
            data-chart-mode="candlestick"
            aria-label="Candlestick chart"
            aria-pressed={priceType === 'candle'}
            title="Candlestick chart"
            onClick={() => setPriceType('candle')}
          >
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 2.5v15M10 2.5v15M15 2.5v15" /><path d="M3.5 6h3v5h-3zM8.5 9h3v5h-3zM13.5 4h3v6h-3z" /></svg>
          </button>
        </div>

        <div className="scn-legend">
          <span><span className="dot" style={{ background: 'var(--bull-500)' }} />Bullish</span>
          <span><span className="dot" style={{ background: 'var(--bear-500)' }} />Bearish</span>
        </div>
      </div>

      <div className="scn-filters">
        {SCANNER_FILTERS.map((filter) => {
          const modifier = filter.id === 'all' ? ' all' : filter.id === 'watchlist' ? ' wl' : ` ${filter.id}`;
          return (
            <button
              key={filter.id}
              type="button"
              className={`pill${modifier}${activeFilter === filter.id ? ' active' : ''}`}
              aria-pressed={activeFilter === filter.id}
              onClick={() => setActiveFilter(filter.id)}
            >
              {filter.star && <i className="fa-regular fa-star" aria-hidden="true" />}
              {filter.label} <span className="filter-count">{counts[filter.id]}</span>
            </button>
          );
        })}
        <span className="scn-board-count">
          <strong>{cards.length}</strong> / {MAX_SCANNER_CARDS} cards
        </span>
      </div>

      <div className="scn-grid" data-chart-mode={priceType}>
        {visibleCards.map((card) => (
          <CoinCell
            key={card.id}
            cardId={card.id}
            sym={card.symbol}
            timeframe={card.timeframe}
            timeframeOptions={TF_OPTIONS}
            instrument={isForex ? (fxInstruments[card.symbol] || { assetClass: 'forex', symbol: card.symbol }) : null}
            data={dataMap[cardKey(card)]}
            liveQuote={liveQuotes[card.symbol] || (isForex && dataMap[cardKey(card)]?.change24h != null ? { change24h: dataMap[cardKey(card)].change24h, changeBasis: dataMap[cardKey(card)].changeBasis } : undefined)}
            colors={colors}
            priceType={priceType}
            starred={watchlist.includes(card.symbol)}
            calendarEvent={calendarBySymbol[card.symbol] || null}
            candles={card.candles}
            resizeTick={resizeTick}
            onOpen={openModal}
            onToggleWatchlist={toggleWatchlist}
            onTimeframeChange={updateCardTimeframe}
            onRemove={removeCard}
            onZoom={zoomCard}
            onOpenTerminal={(symbol) => navigate(`/terminal?symbol=${encodeURIComponent(symbol)}`)}
            onDragStart={handleDragStart}
            onDragOver={handleDragOver}
            onDragLeave={(id) => setDragState((prev) => (prev.over === id ? { ...prev, over: null } : prev))}
            onDrop={handleDrop}
            onDragEnd={handleDragEnd}
            dragState={dragState}
          />
        ))}
        {loaded && !cards.length && (
          <div className="scn-empty">
            <i className="fa-regular fa-chart-bar" aria-hidden="true" />
            <strong>No charts on the board</strong>
            <span>Search for {isForex ? 'a pair' : 'a coin'} above and add it.</span>
          </div>
        )}
        {cards.length > 0 && visibleCards.length === 0 && (
          <div className="scn-empty">
            <i className="fa-solid fa-filter" aria-hidden="true" />
            <strong>No cards match this filter</strong>
            <span>Try another filter or add more charts.</span>
          </div>
        )}
      </div>

      </>)}
      {openCard && (
        <Suspense fallback={(
          <div className="modal-scrim">
            <div className="coin-chart-loading">Loading chart…</div>
          </div>
        )}
        >
          <CoinChartModal
            key={`${openCard.symbol}:${openCard.timeframe}`}
            sym={openCard.symbol}
            instrument={isForex ? (fxInstruments[openCard.symbol] || { assetClass: 'forex', symbol: openCard.symbol }) : null}
            data={modalData}
            timeframe={openCard.timeframe}
            timeframeOptions={TF_OPTIONS}
            onTimeframeChange={(timeframe) => updateCardTimeframe(openCard.id, timeframe)}
            onClose={() => setOpenCard(null)}
          />
        </Suspense>
      )}

      {notice && <div className="scn-toast">{notice}</div>}
    </div>
  );
}
