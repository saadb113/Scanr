import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useBybitCreds } from '../hooks/useBybitCreds';
import { fetchBinanceKlines } from '../utils/bybit';
import { calcRSI, calcMACD, detectSignals } from '../utils/scannerIndicators';
import { UNIVERSE } from './settings/constants';
import CoinCell from '../components/scanner/CoinCell';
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
// Scanner v2 layout: design-v2/scanner.html mirrored with the real data flow —
// `scn-toolbar`, `scn-filters`, a responsive `scn-grid`, and `.coin-cell`
// cards. Cards are candlestick/line price + volume only; RSI/MACD live in the
// expanded coin modal, matching the v2 direction. Per-card timeframes, search
// add/remove, drag reorder and watchlist are all preserved.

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
const DEFAULT_COLORS = { rsi: '#4a86f0', rsiOB: '#f4495f', rsiOS: '#22c585', macd: '#6ea2fb', signal: '#f0a93d', bull: '#22c585', bear: '#f4495f', volume: '#4a86f0', lw: 2, price: '#e5e9f2' };
const cardKey = (card) => `${card.symbol}:${card.timeframe}`;
const newCardId = () => `card_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

const QUICK_TFS = ['5m', '15m', '1h', '4h'];
const SCANNER_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'ob', label: 'Overbought' },
  { id: 'os', label: 'Oversold' },
  { id: 'div', label: 'Divergence' },
  { id: 'gold', label: 'Golden Cross' },
  { id: 'watchlist', label: 'Watchlist', star: true },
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
    case 'div': return f.rdivBull || f.rdivBear || f.mdivBull || f.mdivBear;
    case 'gold': return f.rsiGolden;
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
  const [colors, setColors] = useState(DEFAULT_COLORS);
  const [priceType, setPriceType] = useState('line');
  const [rsiLen, setRsiLen] = useState(14);
  const [fastLen, setFastLen] = useState(12);
  const [slowLen, setSlowLen] = useState(26);
  const [signalLen, setSignalLen] = useState(9);
  const [activeFilter, setActiveFilter] = useState('all');
  const [activeSort, setActiveSort] = useState('default');
  const [watchlist, setWatchlist] = useState([]);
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
  const [dragState, setDragState] = useState({ src: null, over: null });
  const [resizeTick, setResizeTick] = useState(0);
  const [loaded, setLoaded] = useState(false);

  const cardsRef = useRef(cards);
  const settingsLoadedRef = useRef(false);
  const noticeTimerRef = useRef(null);
  const searchInputRef = useRef(null);
  const dragOriginRef = useRef(null);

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
      const [s, wl, ps, dr, kc] = await Promise.all([
        api.get('/api/settings').catch(() => ({})),
        api.get('/api/watchlist').catch(() => []),
        api.get('/api/pos-settings').catch(() => ({})),
        api.get('/api/drawings').catch(() => ({})),
        api.get('/api/kimi-cache').catch(() => ({})),
      ]);
      if (cancelled) return;
      if (s.colors) setColors((c) => ({ ...c, ...s.colors }));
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
      rsiLen, fastLen, slowLen, signalLen,
      symbols: uniqueSymbols,
      activeSymbols: uniqueSymbols,
      scannerCards: cards,
      colors, priceType, activeSort,
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cards, colors, priceType, rsiLen, fastLen, slowLen, signalLen, activeSort]);

  // ── Data fetch loop ──────────────────────────────────────────────
  const fetchAndDraw = useCallback(async (sym, tf, rl, fa, slw, sig) => {
    try {
      const limit = Math.max(slw + sig + rl + 150, 200);
      const klines = await fetchBinanceKlines(sym, tf, limit);
      if (!Array.isArray(klines) || klines.length < 10) return;
      const highs = klines.map((k) => parseFloat(k[2]));
      const lows = klines.map((k) => parseFloat(k[3]));
      const closes = klines.map((k) => parseFloat(k[4]));
      const volumes = klines.map((k) => parseFloat(k[5]));
      const price = closes[closes.length - 1];
      const rsiArr = calcRSI(closes, rl);
      const { ml, sl2, hl } = calcMACD(closes, fa, slw, sig);
      const N = 50;
      const ohlcFull = klines.map((k) => [parseFloat(k[1]), parseFloat(k[2]), parseFloat(k[3]), parseFloat(k[4])]);
      const flags = detectSignals(highs, lows, closes, rsiArr, ml, sl2, hl);
      const entry = {
        price, ohlc: ohlcFull.slice(-N), volume: volumes.slice(-N),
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
    setOpenCard((current) => (current?.id === cardId ? { ...current, timeframe } : current));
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
    const c = { all: 0, ob: 0, os: 0, div: 0, gold: 0, watchlist: 0 };
    cards.forEach((card) => {
      if (watchlist.includes(card.symbol)) c.watchlist++;
      const d = dataMap[cardKey(card)];
      c.all++;
      if (!d || !d.flags) return;
      const f = d.flags;
      if (f.ob) c.ob++;
      if (f.os) c.os++;
      if (f.rdivBull || f.rdivBear || f.mdivBull || f.mdivBear) c.div++;
      if (f.rsiGolden) c.gold++;
    });
    return c;
  }, [cards, dataMap, watchlist]);

  const visibleCards = useMemo(() => {
    const matching = cards.filter((card) => matchesFilter(card, activeFilter, dataMap, watchlist));
    if (activeSort !== 'default') return sortedCards(matching, activeSort, dataMap);
    if (activeFilter === 'div') {
      const getAge = (card) => {
        const d = dataMap[cardKey(card)]; if (!d || !d.flags) return Infinity;
        return Math.min(d.flags.rdivAge ?? Infinity, d.flags.mdivAge ?? Infinity);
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

  const modalData = openCard ? dataMap[cardKey(openCard)] : null;
  const modalInitialDrawObjs = openCard ? (drawings[openCard.symbol]?.[openCard.timeframe] || []) : [];
  const modalAiCached = openCard ? (kimiCache[aiCacheKey(openCard.symbol, openCard.timeframe)] || null) : null;

  return (
    <div className="page-shell page-shell-wide scn-page" onClick={() => setSearchOpen(false)}>
      <div className="scn-toolbar">
        <div className="scn-search" onClick={(event) => event.stopPropagation()}>
          <i className="fa-solid fa-magnifying-glass" aria-hidden="true" />
          <input
            ref={searchInputRef}
            className="input"
            placeholder="Search symbol…"
            autoComplete="off"
            spellCheck="false"
            value={search}
            onChange={(event) => { setSearch(event.target.value); setSearchOpen(true); }}
            onFocus={() => setSearchOpen(true)}
            onKeyDown={onSearchKeyDown}
          />
          {searchOpen && search.trim() && (
            <div className="scn-search-results">
              <div className="scn-add-tf">
                <span>Add at</span>
                {SCANNER_TF_OPTIONS.map((option) => (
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
              {searchResults.length === 0 && <div className="scn-search-empty">No results for &quot;{search}&quot;</div>}
              {searchResults.map((symbol) => (
                <button
                  key={symbol}
                  type="button"
                  className="scn-result"
                  onMouseDown={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    addCard(symbol, addTf);
                    setSearch('');
                    setSearchOpen(false);
                  }}
                >
                  <span className="scn-result-sym">{symbol.replace('USDT', '')}<small>/USDT</small></span>
                  <span className="scn-result-add">+ Add {getTimeframeLabel(addTf)}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="divider-v" />

        <div className="scn-tf-group" aria-label="Timeframe for newly added cards">
          {QUICK_TFS.map((timeframe) => (
            <button
              key={timeframe}
              type="button"
              className={`pill${addTf === timeframe ? ' active' : ''}`}
              title={`Add new cards at ${timeframe}`}
              onClick={() => setAddTf(timeframe)}
            >
              {timeframe}
            </button>
          ))}
          <button type="button" className="pill" style={{ borderStyle: 'dashed' }} onClick={() => searchInputRef.current?.focus()}>
            + Add
          </button>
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
          <span><span className="dot" style={{ background: 'var(--signal-500)' }} />Volume</span>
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
              onClick={() => setActiveFilter(filter.id)}
            >
              {filter.star && <i className="fa-regular fa-star" aria-hidden="true" />}
              {filter.label} <span className="filter-count">{counts[filter.id]}</span>
            </button>
          );
        })}
      </div>

      <div className="scn-grid" data-chart-mode={priceType}>
        {visibleCards.map((card) => (
          <CoinCell
            key={card.id}
            cardId={card.id}
            sym={card.symbol}
            timeframe={card.timeframe}
            timeframeOptions={SCANNER_TF_OPTIONS}
            data={dataMap[cardKey(card)]}
            colors={colors}
            priceType={priceType}
            starred={watchlist.includes(card.symbol)}
            resizeTick={resizeTick}
            onOpen={openModal}
            onToggleWatchlist={toggleWatchlist}
            onTimeframeChange={updateCardTimeframe}
            onRemove={removeCard}
            onOpenTerminal={(symbol) => navigate(`/terminal?symbol=${encodeURIComponent(symbol)}`)}
            onDragStart={handleDragStart}
            onDragOver={handleDragOver}
            onDragLeave={(id) => setDragState((prev) => (prev.over === id ? { ...prev, over: null } : prev))}
            onDrop={handleDrop}
            onDragEnd={handleDragEnd}
            dragState={dragState}
          />
        ))}
        {!cards.length && (
          <div className="scn-empty">
            <i className="fa-regular fa-chart-bar" aria-hidden="true" />
            <strong>No charts on the board</strong>
            <span>Search for a coin above and add it.</span>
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
        <CoinModal
          key={`${openCard.symbol}:${openCard.timeframe}`}
          sym={openCard.symbol}
          data={modalData}
          timeframe={openCard.timeframe}
          tfLabel={getTimeframeLabel(openCard.timeframe)}
          timeframeOptions={SCANNER_TF_OPTIONS}
          onTimeframeChange={(timeframe) => updateCardTimeframe(openCard.id, timeframe)}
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

      {notice && <div className="scn-toast">{notice}</div>}
    </div>
  );
}
