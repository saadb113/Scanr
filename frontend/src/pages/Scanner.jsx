import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { fetchBinanceKlines } from '../utils/bybit';
import { UNIVERSE } from './settings/constants';
import CoinCell from '../components/scanner/CoinCell';
import { stepCandles, mergeZoomStore, zoomForCard } from '../components/scanner/zoom';
import {
  normalizeSavedCards, sortedCards, reorderVisible, searchSymbols,
  pickCalendarEvent, rolling24hChange,
} from '../components/scanner/scannerLogic';
import './Scanner.css';

const CoinChartModal = lazy(() => import('../components/scanner/CoinChartModal'));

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
const DEFAULT_COLORS = { bull: '#22c585', bear: '#f4495f', lw: 2, price: '#e5e9f2' }; // [SCAN-04] no dead RSI/MACD colours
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
    // Merge by symbol+timeframe; never whole-store replace, so removing a
    // card cannot discard other boards' zoom. [SCAN-22]
    const map = mergeZoomStore(readZoomStore(isForex), cards);
    localStorage.setItem(zoomStoreKey(isForex), JSON.stringify(map));
  } catch { /* storage can be unavailable; zoom just falls back to the default */ }
}

const SCANNER_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'watchlist', label: 'Watchlist', star: true },
];

// Forex sorts by % change: raw price across quote currencies (JPY crosses
// vs EUR pairs) is meaningless. [SCAN-05]
const SORTS_CRYPTO = [
  { id: 'default', label: 'Default (manual)', short: 'Default' },
  { id: 'az', label: 'A → Z', short: 'A→Z' },
  { id: 'za', label: 'Z → A', short: 'Z→A' },
  { id: 'price-hi', label: 'Price High → Low', short: 'Price↓' },
  { id: 'price-lo', label: 'Price Low → High', short: 'Price↑' },
  { id: 'change-hi', label: '24h Change High → Low', short: '24h↓' },
  { id: 'change-lo', label: '24h Change Low → High', short: '24h↑' },
];
const SORTS_FOREX = [
  { id: 'default', label: 'Default (manual)', short: 'Default' },
  { id: 'az', label: 'A → Z', short: 'A→Z' },
  { id: 'za', label: 'Z → A', short: 'Z→A' },
  { id: 'change-hi', label: 'Session Change High → Low', short: 'Session↓' },
  { id: 'change-lo', label: 'Session Change Low → High', short: 'Session↑' },
];

function getTimeframeLabel(v) {
  return SCANNER_TF_OPTIONS.find((o) => o.value === v)?.label || v;
}

function matchesFilter(card, activeFilter, watchlist) {
  if (activeFilter === 'watchlist') return watchlist.includes(card.symbol);
  return true;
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
    isForex ? String(sym || '').replace('_', '/') : String(sym || '').replace(/USDT$/, '')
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
  const [calendarEvents, setCalendarEvents] = useState([]);
  const [loadError, setLoadError] = useState('');
  const [watchlistOk, setWatchlistOk] = useState(false);
  const [boardWarning, setBoardWarning] = useState(null);
  const [boardConfirmed, setBoardConfirmed] = useState(false);
  const [bootAttempt, setBootAttempt] = useState(0);
  const [staleSymbols, setStaleSymbols] = useState(() => new Set());

  const cardsRef = useRef(cards);
  const settingsLoadedRef = useRef(false);
  const noticeTimerRef = useRef(null);
  const searchInputRef = useRef(null);
  const dragOriginRef = useRef(null);
  const inflightRef = useRef(new Map()); // key -> sequence token [SCAN-09]
  const fetchSeqRef = useRef(0);
  const generationRef = useRef(0);
  const draggingRef = useRef(false);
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
  // A failed load is NOT an empty board: persistence and watchlist writes
  // stay disabled until that document loads successfully, so defaults can
  // never overwrite saved state. [SCAN-01]
  useEffect(() => {
    let cancelled = false;
    generationRef.current += 1;
    (async () => {
      let settingsOk = false;
      let wlOk = false;
      const [s, wl, instRes] = await Promise.all([
        api.get('/api/settings').then((v) => { settingsOk = true; return v; }).catch(() => ({})),
        api.get('/api/watchlist').then((v) => { wlOk = true; return v; }).catch(() => []),
        isForex ? api.get('/api/instruments?assetClass=forex').catch(() => ({ instruments: [] })) : Promise.resolve(null),
      ]);
      if (cancelled) return;
      const list = Array.isArray(instRes?.instruments) ? instRes.instruments : [];
      const bySymbol = Object.fromEntries(list.map((i) => [i.symbol, i]));
      if (isForex) {
        setFxInstruments(bySymbol);
        const symbols = list.map((i) => i.symbol).filter(Boolean);
        if (symbols.length) setSearchUniverse(symbols);
      }
      if (settingsOk) {
        if (s.colors) setColors((c) => ({ ...c, ...s.colors }));
        if (s.priceType) setPriceType(s.priceType);
        const sorts = isForex ? SORTS_FOREX : SORTS_CRYPTO;
        if (s.activeSort && sorts.some((o) => o.id === s.activeSort)) setActiveSort(s.activeSort);
      }
      const rawSaved = settingsOk ? (isForex ? s.forexScannerCards : s.scannerCards) : null;
      const normalized = normalizeSavedCards(rawSaved, {
        validTimeframes: TF_OPTIONS.map((o) => o.value),
        maxCards: MAX_SCANNER_CARDS,
        isKnownSymbol: (symbol) => !isForex || !Object.keys(bySymbol).length || Boolean(bySymbol[symbol]),
      });
      const zoomStore = readZoomStore(isForex);
      const withSavedZoom = (card) => {
        const saved = zoomForCard(zoomStore, card);
        return saved ? { ...card, candles: saved } : card;
      };
      setCards(normalized.cards.length
        ? normalized.cards.map(withSavedZoom)
        : defaultCards.map((card) => withSavedZoom({ ...card })));
      // Lossy load (invalid/dup/truncated): warn and withhold persistence
      // until the user confirms the shown board. [SCAN-07]
      setBoardWarning(settingsOk && normalized.lossy ? normalized : null);
      setBoardConfirmed(false);
      if (wlOk && Array.isArray(wl)) setWatchlist(wl);
      setWatchlistOk(wlOk);
      settingsLoadedRef.current = settingsOk;
      const errors = [
        !settingsOk && 'saved board',
        !wlOk && 'watchlist',
      ].filter(Boolean);
      setLoadError(errors.length
        ? `Could not load your ${errors.join(' and ')}. Showing defaults locally — nothing will be saved over your account until loading succeeds.`
        : '');
      setLoaded(true);
    })();
    return () => { cancelled = true; generationRef.current += 1; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isForex, TF_OPTIONS, defaultCards, bootAttempt]);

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
    let failures = 0;
    const baseDelay = isForex ? 5000 : 3000;

    const schedule = () => {
      if (cancelled) return;
      // Exponential backoff on failure / rate limit, capped at 30s. [SCAN-08]
      const delay = Math.min(30000, baseDelay * (2 ** Math.min(failures, 4)));
      timer = setTimeout(tick, delay);
    };
    const markStale = () => setStaleSymbols(new Set(symbols));

    const tick = async () => {
      if (cancelled) return;
      if (document.hidden) { schedule(); return; }
      try {
        if (isForex) {
          const res = await api.get(`/api/market/tickers?symbols=${encodeURIComponent(liveSymbolsKey)}`);
          if (cancelled) return;
          const rows = Array.isArray(res?.tickers) ? res.tickers : [];
          const seen = new Set();
          setLiveQuotes((prev) => {
            const next = { ...prev };
            rows.forEach((row) => {
              const price = Number(row.price);
              if (!row.symbol || !Number.isFinite(price)) return;
              seen.add(row.symbol);
              next[row.symbol] = {
                price,
                bid: row.bid,
                ask: row.ask,
                spreadPips: row.spreadPips,
                spreadEstimated: Boolean(row.spreadEstimated),
                stale: Boolean(row.stale),
                // Session change vs previous close — never aliased to 24h. [SCAN-03]
                sessionChangePct: Number.isFinite(Number(row.sessionChangePct)) ? Number(row.sessionChangePct) : undefined,
              };
            });
            return next;
          });
          const missing = symbols.filter((sym) => !seen.has(sym));
          setStaleSymbols(new Set(missing));
          if (missing.length) setDataError(`No live quote for ${missing.map((x) => x.replace('_', '/')).join(', ')} — showing last known prices.`);
          else setDataError('');
        } else {
          controller?.abort();
          controller = new AbortController();
          const { signal } = controller;
          // ONE batched full-market request per tick (20/min), never one
          // request per symbol. [SCAN-08]
          const response = await fetch('https://fapi.binance.com/fapi/v1/ticker/24hr', { signal });
          if (!response.ok) throw new Error(`Binance ticker HTTP ${response.status}`);
          const rows = await response.json();
          if (cancelled || signal.aborted || !Array.isArray(rows)) { schedule(); return; }
          const seen = new Set();
          setLiveQuotes((prev) => {
            const next = { ...prev };
            rows.forEach((row) => {
              if (!wanted.has(row.symbol)) return;
              const price = Number(row.lastPrice);
              const change24h = Number(row.priceChangePercent);
              if (!Number.isFinite(price)) return;
              seen.add(row.symbol);
              next[row.symbol] = {
                price,
                change24h: Number.isFinite(change24h) ? change24h : undefined,
              };
            });
            return next;
          });
          const missing = symbols.filter((sym) => !seen.has(sym));
          setStaleSymbols(new Set(missing));
          setDataError(missing.length ? `No live quote for ${missing.join(', ')} — showing last known prices.` : '');
        }
        failures = 0;
      } catch (e) {
        if (cancelled || e?.name === 'AbortError') { schedule(); return; }
        failures += 1;
        markStale();
        setDataError(e.message || 'Live quotes are unavailable right now — prices shown may be stale.');
      }
      schedule();
    };

    tick();
    const onVisibility = () => { if (!document.hidden) { clearTimeout(timer); tick(); } };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      clearTimeout(timer);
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
  const persistBlocked = () => !settingsLoadedRef.current
    || (boardWarning && !boardConfirmed) // [SCAN-01/07]
    || draggingRef.current; // persist on drop, not drag-over [SCAN-06]
  useEffect(() => {
    if (persistBlocked()) return undefined;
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
  }, [cards, colors, priceType, activeSort, isForex, boardWarning, boardConfirmed]);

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
  const fetchAndDraw = useCallback(async (sym, tf, { force = false } = {}) => {
    const key = `${sym}:${tf}`;
    // Sequence token per key + board generation: a slow older response can
    // never overwrite a newer one, and nothing writes after unmount/mode
    // switch. [SCAN-09]
    if (!force && inflightRef.current.has(key)) return;
    const seq = ++fetchSeqRef.current;
    const generation = generationRef.current;
    inflightRef.current.set(key, seq);
    const isCurrent = () => inflightRef.current.get(key) === seq && generationRef.current === generation;
    try {
      let klines;
      let change24h;
      let stale = false;
      if (isForex) {
        const res = await api.get(`/api/market/candles?assetClass=forex&symbol=${encodeURIComponent(sym)}&timeframe=${encodeURIComponent(tf)}&limit=200`);
        const rows = Array.isArray(res?.candles) ? res.candles : [];
        klines = rows.map((c) => [c.time, c.open, c.high, c.low, c.close, c.volume]);
        stale = Boolean(rows.at(-1)?.stale || rows.at(-1)?.marketClosed);
        if (rows.length && isCurrent()) setDataError('');
        // No candle-derived % for forex: the ticker's labelled session
        // change is the one definition shown. [SCAN-03]
      } else {
        klines = await fetchBinanceKlines(sym, tf, 200);
        if (Array.isArray(klines)) {
          change24h = rolling24hChange(klines.map((k) => ({ time: Number(k[0]), close: parseFloat(k[4]) })));
        }
      }
      if (!isCurrent()) return;
      if (!Array.isArray(klines) || klines.length < 10) return;
      const closes = klines.map((k) => parseFloat(k[4]));
      const volumes = klines.map((k) => parseFloat(k[5]));
      const times = klines.map((k) => Math.floor(Number(k[0]) / 1000));
      const price = closes[closes.length - 1];
      const N = 50;
      const ohlcFull = klines.map((k) => [parseFloat(k[1]), parseFloat(k[2]), parseFloat(k[3]), parseFloat(k[4])]);
      const entry = {
        price, stale,
        ohlc: ohlcFull.slice(-N), volume: volumes.slice(-N), times: times.slice(-N),
        ohlcFull, volumeFull: volumes, timesFull: times,
      };
      if (Number.isFinite(change24h)) entry.change24h = change24h;
      setDataMap((prev) => ({ ...prev, [key]: entry }));
    } catch (e) {
      if (!isCurrent()) return;
      setDataError(e?.message || 'Candle data is unavailable right now — charts may be stale.');
    } finally {
      if (inflightRef.current.get(key) === seq) inflightRef.current.delete(key);
    }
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
    const next = cardsRef.current.filter((card) => card.id !== cardId);
    setCards(next);
    writeZoomStore(next, isForex); // side effect outside updater [SCAN-06]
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
    fetchAndDraw(card.symbol, timeframe, { force: true });
  }

  function zoomCard(cardId, direction) {
    const next = cardsRef.current.map((card) => (
      card.id === cardId ? { ...card, candles: stepCandles(card.candles, direction) } : card
    ));
    setCards(next);
    writeZoomStore(next, isForex);
  }

  function openModal(cardId) {
    const card = cardsRef.current.find((item) => item.id === cardId);
    if (!card) return;
    setOpenCard(card);
    if (!dataMap[cardKey(card)]) fetchAndDraw(card.symbol, card.timeframe);
  }

  function toggleWatchlist(sym) {
    // Blocked until the watchlist loaded successfully: posting a 1-item
    // list over the real one is exactly the data loss being fixed. [SCAN-01]
    if (!watchlistOk) {
      showNotice('Watchlist has not loaded yet — retry loading before starring.');
      return;
    }
    const prev = watchlist;
    const next = prev.includes(sym) ? prev.filter((x) => x !== sym) : [...prev, sym];
    setWatchlist(next);
    api.post('/api/watchlist', { symbols: next }).catch(() => {
      setWatchlist(prev);
      showNotice('Could not save watchlist — change reverted.');
    });
  }

  // ── Drag reorder (grid mode) ────────────────────────────────────
  // Reorder while the pointer is over a card so the dragged card visibly
  // takes that slot and the card that was there shifts to the next slot.
  const dragDisabled = activeSort !== 'default';
  function handleDragOver(dstId) {
    const src = dragState.src;
    if (!src || dragDisabled) return;
    if (dragState.over === dstId) return;
    setDragState((prev) => ({ ...prev, over: dstId }));
    if (src === dstId) return;
    // Visible-only reorder: hidden (filtered-out) cards keep their slots.
    setCards((prev) => reorderVisible(prev, visibleCards.map((c) => c.id), src, dstId));
  }

  function handleDrop() {
    dragOriginRef.current = null;
    draggingRef.current = false;
    setDragState({ src: null, over: null });
    // Persist once, on drop: nudge the persist effect with the final order.
    setCards((prev) => [...prev]);
  }

  function handleDragStart(id) {
    if (dragDisabled) { showNotice('Drag reorder works in Default (manual) sort'); return; }
    dragOriginRef.current = cardsRef.current.map((card) => ({ ...card }));
    draggingRef.current = true;
    setDragState({ src: id, over: null });
  }

  function handleDragEnd() {
    // Dropping outside a card (or pressing Escape) restores the prior order.
    if (dragOriginRef.current) {
      setCards(dragOriginRef.current);
      dragOriginRef.current = null;
    }
    draggingRef.current = false;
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
    return activeSort === 'default' ? matching : sortedCards(matching, activeSort, dataMap, liveQuotes);
  }, [cards, activeFilter, activeSort, dataMap, watchlist, liveQuotes]);

  const calendarBySymbol = useMemo(() => {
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
          if (coins.length) return coins.some((c) => String(c).toUpperCase() === base);
          return String(ev.impact || '').toLowerCase() === 'high';
        });
      }
      // Soonest event badges; higher-impact-later noted in tooltip. [SCAN-24]
      const picked = pickCalendarEvent(hits);
      if (picked) map[sym] = picked;
    });
    return map;
  }, [cards, calendarEvents, isForex, fxInstruments]);

  // ── Search dropdown ─────────────────────────────────────────────
  const searchResults = useMemo(() => searchSymbols(searchUniverse, search, {
    isForex,
    displayOf: (symbol) => fxInstruments[symbol]?.displaySymbol || symbol.replace('_', '/'),
  }), [search, searchUniverse, isForex, fxInstruments]);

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
      {loadError && (
        <div className="card" role="alert" style={{ padding: '14px 18px', marginBottom: 14, display: 'flex', alignItems: 'center', gap: 12, justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <span><i className="fa-solid fa-triangle-exclamation" style={{ marginRight: 8, color: 'var(--warn-500, #f59e0b)' }} />{loadError}</span>
          <button type="button" className="btn" onClick={() => setBootAttempt((n) => n + 1)}>Retry loading</button>
        </div>
      )}
      {boardWarning && !boardConfirmed && (
        <div className="card" role="alert" style={{ padding: '14px 18px', marginBottom: 14, display: 'flex', alignItems: 'center', gap: 12, justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <span>
            Your saved board needed cleanup ({[
              boardWarning.dropped && `${boardWarning.dropped} invalid`,
              boardWarning.duplicates && `${boardWarning.duplicates} duplicate`,
              boardWarning.truncated && `${boardWarning.truncated} over the ${MAX_SCANNER_CARDS}-card limit`,
            ].filter(Boolean).join(', ')}). Nothing has been saved back yet.
          </span>
          <button type="button" className="btn" onClick={() => setBoardConfirmed(true)}>Keep shown board</button>
        </div>
      )}
      {dataError && (
        <div className="card" style={{ padding: '14px 18px', marginBottom: 14, display: 'flex', alignItems: 'center', gap: 12, justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <span><i className="fa-solid fa-triangle-exclamation" style={{ marginRight: 8, color: 'var(--warn-500, #f59e0b)' }} />{dataError}</span>
          <span className="tiny dim">{isForex ? 'Pairs, prices and charts use free forex data; OANDA is only needed for trading.' : 'Prices shown may be stale until quotes recover.'}</span>
        </div>
      )}
      <div className="scn-toolbar">
        <div className="scn-search" onClick={(event) => event.stopPropagation()}>
          <i className="fa-solid fa-magnifying-glass" aria-hidden="true" />
          <input
            ref={searchInputRef}
            className="input"
            placeholder={isForex ? 'Search pair… (EUR/USD, gold, silver)' : 'Search symbol… (BTC, ethereum)'}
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
                      : <>{symbol.replace(/USDT$/, '')}<small>/USDT</small></>}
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
          {(isForex ? SORTS_FOREX : SORTS_CRYPTO).map((sort) => (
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
            liveQuote={liveQuotes[card.symbol]}
            quoteStale={staleSymbols.has(card.symbol) || Boolean(dataMap[cardKey(card)]?.stale)}
            dragDisabled={dragDisabled}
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
