import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useBybitCreds } from '../hooks/useBybitCreds';
import { fetchBinanceKlines } from '../utils/bybit';
import { calcRSI, calcMACD, detectSignals } from '../utils/scannerIndicators';
import { UNIVERSE } from './settings/constants';
import CoinCell from '../components/scanner/CoinCell';
import CoinRow from '../components/scanner/CoinRow';
import CoinModal from '../components/scanner/CoinModal';
import './Scanner.css';

// Scanner — the core free+premium product page (not premium-gated, confirmed
// by the absence of data-premium-page/enforcePremiumAccess in the legacy
// public/index.html). Ported from public/index.html + the scanner-specific
// parts of public/js/app.js. Two large chunks of the legacy page are
// intentionally NOT ported here:
//   - A full duplicate "Settings" panel overlay — dead weight now that
//     Settings is its own React route (/settings).
//   - A full duplicate Bybit Trading Terminal overlay — Terminal is its own
//     React route (/terminal); this page links out to it instead (see
//     CoinModal's "Trade on Bybit" and "More Details" buttons).
//
// Backend-gap notes (see CoinModal.jsx / useAiAnalysis.js for the same gap
// documented elsewhere in this migration):
//   - GET /api/proxy/binance (klines/ticker/exchangeInfo proxy) does not
//     exist in server.js. The legacy page's entire grid silently showed
//     nothing but placeholders because every fetchAndDraw() call 404'd and
//     was swallowed by its try/catch. We fetch Binance's public futures API
//     directly from the browser instead (frontend/src/utils/bybit.js's
//     fetchBinanceKlines), the same fix already applied for Terminal/
//     Coin-Detail/Setups/Strategy — this actually RESTORES working data
//     instead of reproducing the (fully broken) production behavior.
//   - GET /api/analysis/usage (daily free-tier AI usage counter) does not
//     exist either. We reproduce that exact (inert) behavior: the usage
//     fetch 404s, aiUsage stays null, and the "N/3" counter / limit block
//     never activate — same as production today.
//
// Known pre-existing dead control, preserved rather than "fixed": the
// Appearance "Card Size" slider (Settings page) has no visible effect
// anywhere — .cell and .grid-container in scanrApp.css fix height/columns
// with `!important` at every breakpoint (confirmed identical in
// public/css/styles.css), which always wins over the slider's inline style.
// Grid column/size layout is therefore left entirely to CSS; the dynamic
// updateGrid()/ResizeObserver column-count math from app.js was not ported
// since it would have zero visible effect.

const SCANNER_TF_OPTIONS = [
  { value: '1m', label: '1m' }, { value: '3m', label: '3m' }, { value: '5m', label: '5m' },
  { value: '15m', label: '15m' }, { value: '30m', label: '30m' }, { value: '1h', label: '1h' },
  { value: '2h', label: '2h' }, { value: '4h', label: '4h' }, { value: '1d', label: '1D' }, { value: '1w', label: '1W' },
];
const DEFAULT_ADD_TF = '15m';
const MAIN_SCANNER_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT', 'LINKUSDT'];
const DEFAULT_SCANNER_CARDS = MAIN_SCANNER_SYMBOLS.map((symbol, index) => ({
  id: `card_default_${symbol}_${index}`,
  symbol,
  timeframe: DEFAULT_ADD_TF,
}));
const DEFAULT_COLORS = { rsi: '#a600ff', rsiOB: '#f56565', rsiOS: '#48bb78', macd: '#63b3ed', signal: '#f6ad55', bull: '#48bb78', bear: '#f56565', lw: 2, price: '#e5e9f2' };
const cardKey = (card) => `${card.symbol}:${card.timeframe}`;
const newCardId = () => `card_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

const FILTERS = [
  { filter: 'all', fid: 'fAll', label: 'All' },
  { filter: 'ob', fid: 'fOB', label: 'RSI OB' },
  { filter: 'os', fid: 'fOS', label: 'RSI OS' },
  { filter: 'rdiv', fid: 'fRDiv', label: 'RSI Div' },
  { filter: 'mdiv', fid: 'fMDiv', label: 'MACD Div' },
  { filter: 'mxbull', fid: 'fMXBull', label: 'MACD Bull✕' },
  { filter: 'mxbear', fid: 'fMXBear', label: 'MACD Bear✕' },
  { filter: 'rsigolden', fid: 'fRsiGolden', label: 'RSI Golden✦' },
  { filter: 'rsideath', fid: 'fRsiDeath', label: 'RSI Death✦' },
];

const SORTS = [
  { id: 'default', label: 'Default (manual)', short: 'Default' },
  { id: 'az', label: 'A → Z', short: 'A→Z' },
  { id: 'za', label: 'Z → A', short: 'Z→A' },
  { id: 'price-hi', label: 'Price High → Low', short: 'Price↓' },
  { id: 'price-lo', label: 'Price Low → High', short: 'Price↑' },
  { id: 'rsi-hi', label: 'RSI High → Low', short: 'RSI↓' },
  { id: 'rsi-lo', label: 'RSI Low → High', short: 'RSI↑' },
  { id: 'macd-hi', label: 'MACD High → Low', short: 'MACD↓' },
  { id: 'macd-lo', label: 'MACD Low → High', short: 'MACD↑' },
  { id: 'div-age', label: 'Div Age (freshest)', short: 'Div Fresh' },
];

function getTimeframeLabel(v) {
  return SCANNER_TF_OPTIONS.find((o) => o.value === v)?.label || v;
}

function matchesFilter(card, activeFilter, dataMap, watchlist) {
  if (activeFilter === 'all') return true;
  if (activeFilter === 'watchlist') return watchlist.includes(card.symbol);
  const d = dataMap[cardKey(card)]; if (!d || !d.flags) return false;
  const f = d.flags;
  switch (activeFilter) {
    case 'ob': return f.ob;
    case 'os': return f.os;
    case 'rdiv': return f.rdivBull || f.rdivBear;
    case 'mxbull': return f.mxBull;
    case 'mxbear': return f.mxBear;
    case 'mdiv': return f.mdivBull || f.mdivBear;
    case 'rsigolden': return f.rsiGolden;
    case 'rsideath': return f.rsiDeath;
    default: return true;
  }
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
      case 'rsi-hi': return (db?.rsi?.at(-1) ?? -1) - (da?.rsi?.at(-1) ?? -1);
      case 'rsi-lo': return (da?.rsi?.at(-1) ?? 999) - (db?.rsi?.at(-1) ?? 999);
      case 'macd-hi': return (db?.macd?.at(-1) ?? -Infinity) - (da?.macd?.at(-1) ?? -Infinity);
      case 'macd-lo': return (da?.macd?.at(-1) ?? Infinity) - (db?.macd?.at(-1) ?? Infinity);
      case 'div-age': {
        const ageA = Math.min(da?.flags?.rdivAge ?? Infinity, da?.flags?.mdivAge ?? Infinity);
        const ageB = Math.min(db?.flags?.rdivAge ?? Infinity, db?.flags?.mdivAge ?? Infinity);
        return ageA - ageB;
      }
      default: return 0;
    }
  });
}

export default function Scanner() {
  const navigate = useNavigate();
  const { hasCreds } = useBybitCreds();

  const [cards, setCards] = useState([]);
  const [dataMap, setDataMap] = useState({});
  const [layout, setLayoutMode] = useState(() => { try { return localStorage.getItem('SCANR_layout') || 'grid'; } catch { return 'grid'; } });
  const [cellSize, setCellSize] = useState(160);
  const [colors, setColors] = useState(DEFAULT_COLORS);
  const [visibility, setVisibility] = useState({ price: true, rsi: true, macd: true });
  const [priceType, setPriceType] = useState('candle');
  const [rsiLen, setRsiLen] = useState(14);
  const [fastLen, setFastLen] = useState(12);
  const [slowLen, setSlowLen] = useState(26);
  const [signalLen, setSignalLen] = useState(9);
  const [activeFilter, setActiveFilter] = useState('all');
  const [activeSort, setActiveSort] = useState('default');
  const [watchlist, setWatchlist] = useState([]);
  const [filterVis, setFilterVis] = useState({});
  const [posSettings, setPosSettings] = useState({});
  const [drawings, setDrawings] = useState({});
  const [kimiCache, setKimiCache] = useState({});
  const [aiUsage, setAiUsage] = useState(null);
  const [openCard, setOpenCard] = useState(null);
  const [search, setSearch] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [addTf, setAddTf] = useState(DEFAULT_ADD_TF);
  const [searchUniverse, setSearchUniverse] = useState(UNIVERSE);
  const [notice, setNotice] = useState(null);
  const [sortDropdownOpen, setSortDropdownOpen] = useState(false);
  const [dragState, setDragState] = useState({ src: null, over: null });
  const [resizeTick, setResizeTick] = useState(0);
  const [loaded, setLoaded] = useState(false);

  const cardsRef = useRef(cards);
  const settingsLoadedRef = useRef(false);
  const noticeTimerRef = useRef(null);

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
      const [s, wl, fv, ps, dr, kc] = await Promise.all([
        api.get('/api/settings').catch(() => ({})),
        api.get('/api/watchlist').catch(() => []),
        api.get('/api/filter-vis').catch(() => ({})),
        api.get('/api/pos-settings').catch(() => ({})),
        api.get('/api/drawings').catch(() => ({})),
        api.get('/api/kimi-cache').catch(() => ({})),
      ]);
      if (cancelled) return;
      if (s.cellSize) setCellSize(s.cellSize);
      if (s.colors) setColors((c) => ({ ...c, ...s.colors }));
      if (s.visibility) setVisibility((v) => ({ ...v, ...s.visibility }));
      if (s.priceType) setPriceType(s.priceType);
      if (s.rsiLen) setRsiLen(s.rsiLen);
      if (s.fastLen) setFastLen(s.fastLen);
      if (s.slowLen) setSlowLen(s.slowLen);
      if (s.signalLen) setSignalLen(s.signalLen);
      if (s.activeSort) setActiveSort(s.activeSort);
      const hasSavedCards = Array.isArray(s.scannerCards);
      const savedCards = hasSavedCards
        ? s.scannerCards.filter((card) => card && card.id && card.symbol && SCANNER_TF_OPTIONS.some((opt) => opt.value === card.timeframe))
        : [];
      setCards(hasSavedCards ? savedCards : DEFAULT_SCANNER_CARDS.map((card) => ({ ...card })));
      if (Array.isArray(wl)) setWatchlist(wl);
      if (fv && typeof fv === 'object') setFilterVis(fv);
      if (ps && typeof ps === 'object') setPosSettings(ps);
      if (dr && typeof dr === 'object') setDrawings(dr);
      if (kc && typeof kc === 'object') setKimiCache(kc);

      settingsLoadedRef.current = true;
      setLoaded(true);
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Search the full Binance USD-M perpetual universe, not just the bundled list.
  useEffect(() => {
    let cancelled = false;
    fetch('https://fapi.binance.com/fapi/v1/exchangeInfo')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !data?.symbols) return;
        const live = data.symbols
          .filter((item) => item.status === 'TRADING' && item.contractType === 'PERPETUAL' && item.quoteAsset === 'USDT')
          .map((item) => item.symbol);
        if (live.length) {
          setSearchUniverse([...new Set([...UNIVERSE, ...live])].sort());
        }
      })
      .catch(() => { /* keep bundled universe */ });
    return () => { cancelled = true; };
  }, []);

  // AI daily-usage counter — dead endpoint upstream (see file header note);
  // fetch once and swallow the 404 so the button just never shows a counter.
  useEffect(() => {
    api.get('/api/analysis/usage').then(setAiUsage).catch(() => setAiUsage(null));
  }, []);

  // ── Persist scanner settings whenever they change (post-boot) ──────
  useEffect(() => {
    if (!settingsLoadedRef.current) return;
    const uniqueSymbols = [...new Set(cards.map((card) => card.symbol))];
    api.post('/api/settings', {
      rsiLen, fastLen, slowLen, signalLen, cellSize,
      symbols: uniqueSymbols,
      activeSymbols: uniqueSymbols,
      scannerCards: cards,
      colors, visibility, priceType, activeSort,
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cards, colors, visibility, priceType, cellSize, rsiLen, fastLen, slowLen, signalLen, activeSort]);

  // ── Data fetch loop ──────────────────────────────────────────────
  const fetchAndDraw = useCallback(async (sym, tf, rl, fa, slw, sig) => {
    try {
      const limit = Math.max(slw + sig + rl + 150, 200);
      const klines = await fetchBinanceKlines(sym, tf, limit);
      if (!Array.isArray(klines) || klines.length < 10) return;
      const highs = klines.map((k) => parseFloat(k[2]));
      const lows = klines.map((k) => parseFloat(k[3]));
      const closes = klines.map((k) => parseFloat(k[4]));
      const price = closes[closes.length - 1];
      const rsiArr = calcRSI(closes, rl);
      const { ml, sl2, hl } = calcMACD(closes, fa, slw, sig);
      const N = 50;
      const ohlcFull = klines.map((k) => [parseFloat(k[1]), parseFloat(k[2]), parseFloat(k[3]), parseFloat(k[4])]);
      const flags = detectSignals(highs, lows, closes, rsiArr, ml, sl2, hl);
      const entry = {
        price, ohlc: ohlcFull.slice(-N),
        rsi: rsiArr.slice(-N), macd: ml.slice(-N), signal: sl2.slice(-N), hist: hl.slice(-N),
        rsiFullLen: rsiArr.length, macdFullLen: ml.length, flags,
        ohlcFull, rsiArr, macdArr: ml, signalArr: sl2, histArr: hl,
      };
      setDataMap((prev) => ({ ...prev, [`${sym}:${tf}`]: entry }));
    } catch { /* silent — matches legacy fetchAndDraw's catch-all */ }
  }, []);

  useEffect(() => {
    if (!loaded) return;
    const run = () => {
      const seen = new Set();
      cardsRef.current.forEach((card) => {
        const key = `${card.symbol}:${card.timeframe}`;
        if (seen.has(key)) return;
        seen.add(key);
        fetchAndDraw(card.symbol, card.timeframe, rsiLen, fastLen, slowLen, signalLen);
      });
    };
    run();
    const id = setInterval(run, 20000);
    return () => clearInterval(id);
  }, [loaded, rsiLen, fastLen, slowLen, signalLen, fetchAndDraw]);

  // Redraw cells on container resize (cell canvases read their own
  // offsetWidth/Height, which CSS — not this component — governs).
  useEffect(() => {
    const onResize = () => setResizeTick((t) => t + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // ── Card add/remove/timeframe (search box + per-card controls) ──
  function addCard(symbol, timeframe = addTf) {
    const tf = SCANNER_TF_OPTIONS.some((opt) => opt.value === timeframe) ? timeframe : DEFAULT_ADD_TF;
    if (cardsRef.current.some((item) => item.symbol === symbol && item.timeframe === tf)) {
      showNotice(`${symbol.replace('USDT', '')} ${tf} is already on the board`);
      return;
    }
    const card = { id: newCardId(), symbol, timeframe: tf };
    setCards((prev) => [card, ...prev]);
    fetchAndDraw(symbol, tf, rsiLen, fastLen, slowLen, signalLen);
    showNotice(`Added ${symbol.replace('USDT', '')} · ${getTimeframeLabel(tf)}`);
  }

  function removeCard(cardId) {
    setCards((prev) => prev.filter((card) => card.id !== cardId));
    setOpenCard((current) => (current?.id === cardId ? null : current));
  }

  function updateCardTimeframe(cardId, timeframe) {
    const card = cardsRef.current.find((item) => item.id === cardId);
    if (!card || card.timeframe === timeframe) return;
    setCards((prev) => prev.map((item) => (item.id === cardId ? { ...item, timeframe } : item)));
    fetchAndDraw(card.symbol, timeframe, rsiLen, fastLen, slowLen, signalLen);
  }

  function openModal(cardId) {
    const card = cardsRef.current.find((item) => item.id === cardId);
    if (!card) return;
    setOpenCard(card);
    if (!dataMap[cardKey(card)]) fetchAndDraw(card.symbol, card.timeframe, rsiLen, fastLen, slowLen, signalLen);
  }

  function toggleWatchlist(sym) {
    setWatchlist((prev) => {
      const next = prev.includes(sym) ? prev.filter((s) => s !== sym) : [...prev, sym];
      api.post('/api/watchlist', { symbols: next }).catch(() => {});
      return next;
    });
  }

  // ── Drag reorder (grid mode) ────────────────────────────────────
  function handleDrop(dstId) {
    const src = dragState.src;
    setDragState({ src: null, over: null });
    if (!src || src === dstId) return;
    setCards((prev) => {
      const arr = [...prev];
      const si = arr.findIndex((card) => card.id === src);
      const di = arr.findIndex((card) => card.id === dstId);
      if (si < 0 || di < 0) return prev;
      arr.splice(si, 1);
      arr.splice(di, 0, src);
      return arr;
    });
  }

  // ── Drawings persistence ─────────────────────────────────────────
  function saveDrawing(sym, tf, objs) {
    setDrawings((prev) => {
      const next = { ...prev };
      if (objs && objs.length) next[sym] = { ...(next[sym] || {}), [tf]: objs };
      else if (next[sym]) {
        const symDrawings = { ...next[sym] };
        delete symDrawings[tf];
        if (Object.keys(symDrawings).length) next[sym] = symDrawings; else delete next[sym];
      }
      return next;
    });
    api.post(`/api/drawings/${sym}/${tf}`, { objs: objs || [] }).catch(() => {});
  }

  // ── AI result cache ──────────────────────────────────────────────
  function aiCacheKey(sym, tf) { return `${sym}:${tf}`; }
  function aiCacheSet(sym, tf, value) {
    setKimiCache((prev) => ({ ...prev, [aiCacheKey(sym, tf)]: value }));
    api.post('/api/kimi-cache', { key: aiCacheKey(sym, tf), value }).catch(() => {});
  }
  function aiCacheClear(sym, tf) {
    setKimiCache((prev) => { const next = { ...prev }; delete next[aiCacheKey(sym, tf)]; return next; });
    api.del('/api/kimi-cache', { key: aiCacheKey(sym, tf) }).catch(() => {});
  }

  // ── Derived: filtered + sorted card list, counts ────────────────
  const counts = useMemo(() => {
    const c = { all: 0, ob: 0, os: 0, rdiv: 0, mxbull: 0, mxbear: 0, mdiv: 0, rsigolden: 0, rsideath: 0, watchlist: 0 };
    cards.forEach((card) => {
      if (watchlist.includes(card.symbol)) c.watchlist++;
      const d = dataMap[cardKey(card)];
      c.all++;
      if (!d || !d.flags) return;
      const f = d.flags;
      if (f.ob) c.ob++;
      if (f.os) c.os++;
      if (f.rdivBull || f.rdivBear) c.rdiv++;
      if (f.mxBull) c.mxbull++;
      if (f.mxBear) c.mxbear++;
      if (f.mdivBull || f.mdivBear) c.mdiv++;
      if (f.rsiGolden) c.rsigolden++;
      if (f.rsiDeath) c.rsideath++;
    });
    return c;
  }, [cards, dataMap, watchlist]);

  const visibleCards = useMemo(() => {
    const matching = cards.filter((card) => matchesFilter(card, activeFilter, dataMap, watchlist));
    const isDivFilter = activeFilter === 'rdiv' || activeFilter === 'mdiv';
    if (activeSort !== 'default') return sortedCards(matching, activeSort, dataMap);
    if (isDivFilter) {
      const getAge = (card) => {
        const d = dataMap[cardKey(card)]; if (!d || !d.flags) return Infinity;
        return activeFilter === 'rdiv' ? (d.flags.rdivAge ?? Infinity) : (d.flags.mdivAge ?? Infinity);
      };
      return [...matching].sort((a, b) => getAge(a) - getAge(b));
    }
    return matching;
  }, [cards, activeFilter, activeSort, dataMap, watchlist]);

  // ── Search dropdown ─────────────────────────────────────────────
  const searchResults = useMemo(() => {
    const q = search.toUpperCase().replace('USDT', '').trim();
    if (!q) return [];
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
  }, [search, searchUniverse]);

  function onSearchKeyDown(e) {
    if (e.key === 'Escape') { setSearchOpen(false); e.target.blur(); return; }
    if (e.key === 'Enter') {
      if (searchResults.length) {
        addCard(searchResults[0], addTf);
        setSearch(''); setSearchOpen(false);
      }
    }
  }

  const layoutRows = layout === 'list';

  function setLayout(mode) {
    setLayoutMode(mode);
    try { localStorage.setItem('SCANR_layout', mode); } catch { /* ignore */ }
  }

  const modalData = openCard ? dataMap[cardKey(openCard)] : null;
  const modalInitialDrawObjs = openCard ? (drawings[openCard.symbol]?.[openCard.timeframe] || []) : [];
  const modalAiCached = openCard ? (kimiCache[aiCacheKey(openCard.symbol, openCard.timeframe)] || null) : null;

  return (
    <div className="wrap" onClick={() => { setSearchOpen(false); setSortDropdownOpen(false); }}>
      <div className="header-row" style={{ padding: '0.65rem 1rem', display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
        <div className="search-wrap scanner-search-wrap" onClick={(e) => e.stopPropagation()}>
          <svg className="search-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg>
          <input
            className="search-input" placeholder="Search coin to add…" autoComplete="off" spellCheck="false"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setSearchOpen(true); }}
            onFocus={() => setSearchOpen(true)}
            onKeyDown={onSearchKeyDown}
          />
          {searchOpen && search.trim() && (
            <div className="search-dropdown scanner-search-dropdown open">
              <div className="scanner-add-tf">
                <span>Add at</span>
                {SCANNER_TF_OPTIONS.map((opt) => (
                  <button
                    key={opt.value} type="button"
                    className={`scanner-add-tf-btn${addTf === opt.value ? ' active' : ''}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setAddTf(opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              {searchResults.length === 0 && <div className="sd-empty">No results for &quot;{search}&quot;</div>}
              {searchResults.map((sym) => (
                <div
                  key={sym} className="sd-item scanner-sd-item"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    addCard(sym, addTf);
                    setSearch('');
                    setSearchOpen(false);
                  }}
                >
                  <span className="sd-sym">{sym.replace('USDT', '')}<span className="sd-sub">/USDT</span></span>
                  <span className="scanner-sd-add">+ Add {getTimeframeLabel(addTf)}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="scanner-board-meta">
          <strong>{cards.length}</strong> chart{cards.length === 1 ? '' : 's'}
          <span>each card has its own timeframe</span>
        </div>

        <div className="legend">
          <div className="legend-item"><div className="leg-line" style={{ background: '#29ffb8' }} />RSI</div>
          <div className="legend-item"><div className="leg-line" style={{ background: '#63b3ed' }} />MACD</div>
          <div className="legend-item"><div className="leg-line" style={{ background: '#f6ad55' }} />Signal</div>
          <div className="legend-item"><div className="leg-dot" style={{ background: '#48bb78' }} />Bull</div>
          <div className="legend-item"><div className="leg-dot" style={{ background: '#f56565' }} />Bear</div>
        </div>
      </div>

      <div className="filter-bar">
        <span style={{ fontSize: '0.82rem', color: '#3a4560', textTransform: 'uppercase', letterSpacing: '.5px', marginRight: '.2rem' }}>Filter</span>
        {FILTERS.filter((f) => filterVis[f.fid] !== false).map((f) => (
          <button
            key={f.filter} type="button"
            className={`filter-btn f-${f.filter}${activeFilter === f.filter ? ' active' : ''}`}
            onClick={(e) => { e.stopPropagation(); setActiveFilter(f.filter); }}
          >{f.label} <span className="filter-count">{counts[f.filter]}</span></button>
        ))}
        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '0.5rem', flexShrink: 0 }}>
          <button
            type="button" className="filter-btn f-watchlist" title="Show Watchlist only"
            onClick={(e) => { e.stopPropagation(); setActiveFilter((f) => (f === 'watchlist' ? 'all' : 'watchlist')); }}
          >★ Watchlist <span className="filter-count">{counts.watchlist}</span></button>
          <button type="button" className="sort-btn" title="Toggle grid/list layout" onClick={(e) => { e.stopPropagation(); setLayout(layout === 'grid' ? 'list' : 'grid'); }}>
            {layout === 'list' ? '☰ List' : '⊞ Grid'}
          </button>
          <div className="sort-wrap" onClick={(e) => e.stopPropagation()}>
            <button type="button" className={`sort-btn${sortDropdownOpen ? ' active' : ''}`} onClick={() => setSortDropdownOpen((v) => !v)}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M3 6h18M7 12h10M11 18h2" /></svg>
              Sort <span>{SORTS.find((s) => s.id === activeSort)?.short}</span>
            </button>
            <div className={`sort-dropdown${sortDropdownOpen ? ' open' : ''}`}>
              {SORTS.map((s) => (
                <div key={s.id} className={`sort-item${activeSort === s.id ? ' active' : ''}`} onClick={() => { setActiveSort(s.id); setSortDropdownOpen(false); }}>{s.label}</div>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className={`grid-container${layoutRows ? ' list-mode' : ''}`}>
        {visibleCards.map((card) => (layoutRows ? (
          <CoinRow
            key={card.id}
            cardId={card.id}
            sym={card.symbol}
            timeframe={card.timeframe}
            timeframeOptions={SCANNER_TF_OPTIONS}
            data={dataMap[cardKey(card)]}
            starred={watchlist.includes(card.symbol)}
            onOpen={openModal}
            onToggleWatchlist={toggleWatchlist}
            onTimeframeChange={updateCardTimeframe}
            onRemove={removeCard}
          />
        ) : (
          <CoinCell
            key={card.id}
            cardId={card.id}
            sym={card.symbol}
            timeframe={card.timeframe}
            timeframeOptions={SCANNER_TF_OPTIONS}
            data={dataMap[cardKey(card)]}
            cellSize={cellSize}
            colors={colors}
            visibility={visibility}
            priceType={priceType}
            tfLabel={getTimeframeLabel(card.timeframe)}
            starred={watchlist.includes(card.symbol)}
            resizeTick={resizeTick}
            onOpen={openModal}
            onToggleWatchlist={toggleWatchlist}
            onTimeframeChange={updateCardTimeframe}
            onRemove={removeCard}
            onDragStart={(id) => setDragState({ src: id, over: null })}
            onDragOver={(id) => setDragState((prev) => (prev.src && prev.src !== id ? { ...prev, over: id } : prev))}
            onDragLeave={(id) => setDragState((prev) => (prev.over === id ? { ...prev, over: null } : prev))}
            onDrop={handleDrop}
            onDragEnd={() => setDragState({ src: null, over: null })}
            dragState={dragState}
          />
        )))}
        {!cards.length && (
          <div style={{ gridColumn: '1 / -1', textAlign: 'center', padding: '3rem', color: 'var(--text-muted)' }}>
            No charts on the board — search for a coin above and add it.
          </div>
        )}
        {cards.length > 0 && visibleCards.length === 0 && (
          <div style={{ gridColumn: '1 / -1', textAlign: 'center', padding: '3rem', color: 'var(--text-muted)' }}>
            No cards match this filter.
          </div>
        )}
      </div>

      {openCard && (
        <CoinModal
          key={`${openCard.symbol}:${openCard.timeframe}`}
          sym={openCard.symbol}
          data={modalData}
          timeframe={openCard.timeframe}
          tfLabel={getTimeframeLabel(openCard.timeframe)}
          colors={colors}
          priceType={priceType}
          rsiLen={rsiLen} fastLen={fastLen} slowLen={slowLen} signalLen={signalLen}
          posSettings={posSettings}
          starred={watchlist.includes(openCard.symbol)}
          onToggleWatchlist={toggleWatchlist}
          initialDrawObjs={modalInitialDrawObjs}
          onSaveDrawing={(objs) => saveDrawing(openCard.symbol, openCard.timeframe, objs)}
          aiUsage={aiUsage}
          onAiUsageChange={setAiUsage}
          aiCached={modalAiCached}
          onAiCacheSet={(value) => aiCacheSet(openCard.symbol, openCard.timeframe, value)}
          onAiCacheClear={() => aiCacheClear(openCard.symbol, openCard.timeframe)}
          hasBybitCreds={hasCreds}
          navigate={navigate}
          onClose={() => setOpenCard(null)}
        />
      )}

      {notice && <div className="scanner-notice">{notice}</div>}
    </div>
  );
}
