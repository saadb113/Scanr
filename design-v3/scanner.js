/* ==========================================================================
   SCANR — MARKET SCANNER (design-v3 prototype)
   Dependency-free demo feed: deterministic candle series, simulated live
   ticks, per-card canvas charts, search/add, filters, sorting, drag reorder,
   watchlist and a full coin-detail modal.
   ========================================================================== */
(function () {
  'use strict';

  /* ------------------------------------------------------------------------
     Market metadata
     ------------------------------------------------------------------------ */
  const MARKETS = {
    BTCUSDT: { name: 'Bitcoin', price: 97240, vol: 2.8e9, mul: 0.8 },
    ETHUSDT: { name: 'Ethereum', price: 3650, vol: 1.6e9, mul: 1.0 },
    SOLUSDT: { name: 'Solana', price: 142.35, vol: 6.2e8, mul: 1.35 },
    BNBUSDT: { name: 'BNB', price: 692.4, vol: 2.4e8, mul: 0.9 },
    XRPUSDT: { name: 'XRP', price: 1.482, vol: 3.1e8, mul: 1.2 },
    DOGEUSDT: { name: 'Dogecoin', price: 0.1325, vol: 4.8e8, mul: 1.55 },
    ADAUSDT: { name: 'Cardano', price: 0.724, vol: 1.6e8, mul: 1.2 },
    LINKUSDT: { name: 'Chainlink', price: 18.42, vol: 1.9e8, mul: 1.15 },
    AVAXUSDT: { name: 'Avalanche', price: 32.7, vol: 1.2e8, mul: 1.3 },
    SUIUSDT: { name: 'Sui', price: 3.652, vol: 2.1e8, mul: 1.4 },
    TONUSDT: { name: 'Toncoin', price: 5.152, vol: 9.0e7, mul: 1.1 },
    NEARUSDT: { name: 'NEAR Protocol', price: 5.224, vol: 8.5e7, mul: 1.3 },
    APTUSDT: { name: 'Aptos', price: 8.94, vol: 7.0e7, mul: 1.25 },
    ARBUSDT: { name: 'Arbitrum', price: 0.5234, vol: 9.5e7, mul: 1.3 },
    OPUSDT: { name: 'Optimism', price: 1.248, vol: 6.0e7, mul: 1.3 },
    INJUSDT: { name: 'Injective', price: 22.4, vol: 5.5e7, mul: 1.35 },
    TIAUSDT: { name: 'Celestia', price: 4.82, vol: 4.8e7, mul: 1.45 },
    SEIUSDT: { name: 'Sei', price: 0.3824, vol: 5.2e7, mul: 1.4 },
    PEPEUSDT: { name: 'Pepe', price: 0.0000182, vol: 3.2e8, mul: 1.7 },
    WIFUSDT: { name: 'dogwifhat', price: 2.662, vol: 1.4e8, mul: 1.65 },
    RNDRUSDT: { name: 'Render', price: 6.812, vol: 4.5e7, mul: 1.35 },
    FETUSDT: { name: 'Artificial Superintelligence', price: 1.352, vol: 6.5e7, mul: 1.35 },
    AAVEUSDT: { name: 'Aave', price: 318.4, vol: 8.5e7, mul: 1.15 },
    UNIUSDT: { name: 'Uniswap', price: 12.42, vol: 7.0e7, mul: 1.2 },
    LTCUSDT: { name: 'Litecoin', price: 92.4, vol: 1.1e8, mul: 0.95 },
    BCHUSDT: { name: 'Bitcoin Cash', price: 458.2, vol: 8.0e7, mul: 1.1 },
    DOTUSDT: { name: 'Polkadot', price: 6.424, vol: 6.0e7, mul: 1.15 },
    TRXUSDT: { name: 'TRON', price: 0.2424, vol: 9.5e7, mul: 0.9 },
    SHIBUSDT: { name: 'Shiba Inu', price: 0.0000212, vol: 1.2e8, mul: 1.5 },
    FILUSDT: { name: 'Filecoin', price: 4.632, vol: 5.5e7, mul: 1.25 },
  };

  const TF = [
    { v: '1m', l: '1m' }, { v: '3m', l: '3m' }, { v: '5m', l: '5m' },
    { v: '15m', l: '15m' }, { v: '30m', l: '30m' }, { v: '1h', l: '1h' },
    { v: '2h', l: '2h' }, { v: '4h', l: '4h' }, { v: '1d', l: '1D' }, { v: '1w', l: '1W' },
  ];
  const TF_MIN = { '1m': 1, '3m': 3, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '2h': 120, '4h': 240, '1d': 1440, '1w': 10080 };
  const TF_VOL = { '1m': 0.0016, '3m': 0.0022, '5m': 0.003, '15m': 0.0045, '30m': 0.006, '1h': 0.008, '2h': 0.011, '4h': 0.015, '1d': 0.028, '1w': 0.05 };

  const COIN_TONES = {
    BTC: [247, 168, 60], ETH: [120, 150, 255], SOL: [86, 220, 190], BNB: [240, 190, 60],
    XRP: [110, 170, 250], DOGE: [220, 190, 90], ADA: [90, 160, 250], LINK: [100, 150, 255],
    AVAX: [235, 90, 90], SUI: [120, 200, 255], TON: [120, 190, 255], NEAR: [180, 180, 190],
    APT: [130, 210, 220], ARB: [120, 160, 250], OP: [240, 80, 90], INJ: [120, 170, 255],
    TIA: [165, 121, 245], SEI: [190, 120, 240], PEPE: [110, 200, 110], WIF: [220, 190, 120],
    RNDR: [240, 120, 120], FET: [120, 170, 250], AAVE: [120, 200, 230], UNI: [240, 120, 190],
    LTC: [180, 180, 190], BCH: [130, 200, 120], DOT: [230, 120, 160], TRX: [240, 120, 120],
    SHIB: [240, 150, 80], FIL: [120, 180, 240],
  };

  const DEFAULT_CARDS = [
    ['BTCUSDT', '15m'], ['ETHUSDT', '15m'], ['SOLUSDT', '5m'], ['BNBUSDT', '1h'],
    ['XRPUSDT', '15m'], ['DOGEUSDT', '5m'], ['ADAUSDT', '1h'], ['LINKUSDT', '15m'],
    ['SUIUSDT', '5m'], ['PEPEUSDT', '15m'], ['WIFUSDT', '5m'], ['AVAXUSDT', '4h'],
  ].map(([symbol, tf], index) => ({ id: `card_default_${index}_${symbol}`, symbol, tf }));

  const FILTERS = [
    { id: 'all', label: 'All markets', icon: 'fa-layer-group' },
    { id: 'watchlist', label: 'Watchlist', icon: 'fa-star' },
    { id: 'gainers', label: 'Gainers', icon: 'fa-arrow-trend-up' },
    { id: 'losers', label: 'Losers', icon: 'fa-arrow-trend-down' },
    { id: 'volatile', label: 'High volatility', icon: 'fa-wave-square' },
  ];

  const STORAGE_KEY = 'scanr.scanner.designv3';
  const MAX_CARDS = 35;
  const UNIVERSE = Object.keys(MARKETS);

  const state = {
    cards: [],
    watchlist: new Set(),
    density: '4',
    priceType: 'line',
    sort: 'manual',
    filter: 'all',
    addTf: '15m',
    data: new Map(),
    livePrices: new Map(),
    detail: null,
    scanning: false,
    toastTimer: null,
  };

  /* ------------------------------------------------------------------------
     Helpers
     ------------------------------------------------------------------------ */
  const $ = (selector, root) => (root || document).querySelector(selector);
  const baseOf = (symbol) => symbol.replace('USDT', '');
  const keyFor = (card) => `${card.symbol}:${card.tf}`;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const tfLabel = (tf) => (TF.find((t) => t.v === tf) || { l: tf }).l;

  const el = {
    page: $('.scn-page'),
    grid: $('#grid'),
    empty: $('#empty'),
    emptyNote: $('#emptyNote'),
    boardCount: $('#boardCount'),
    filters: $('#filters'),
    searchWrap: $('#searchWrap'),
    searchInput: $('#searchInput'),
    searchPop: $('#searchPop'),
    searchResults: $('#searchResults'),
    resultsLabel: $('#resultsLabel'),
    resultsCount: $('#resultsCount'),
    addTfRow: $('#addTfRow'),
    addTfLabel: $('#addTfLabel'),
    sortSelect: $('#sortSelect'),
    chartMode: $('#chartMode'),
    density: $('#density'),
    resetBtn: $('#resetBtn'),
    rescanBtn: $('#rescanBtn'),
    feedState: $('#feedState'),
    ovAdvance: $('#ovAdvance'),
    ovAdvanceNote: $('#ovAdvanceNote'),
    ovDecline: $('#ovDecline'),
    ovDeclineNote: $('#ovDeclineNote'),
    ovBreadth: $('#ovBreadth'),
    ovBreadthUp: $('#ovBreadthUp'),
    ovBreadthDown: $('#ovBreadthDown'),
    ovGainerSym: $('#ovGainerSym'),
    ovGainerChg: $('#ovGainerChg'),
    ovGainerPrice: $('#ovGainerPrice'),
    ovLoserSym: $('#ovLoserSym'),
    ovLoserChg: $('#ovLoserChg'),
    ovLoserPrice: $('#ovLoserPrice'),
    ovWatchlist: $('#ovWatchlist'),
    modal: $('#detailModal'),
    detailCoin: $('#detailCoin'),
    detailTitle: $('#detailTitle'),
    detailEyebrow: $('#detailEyebrow'),
    detailPrice: $('#detailPrice'),
    detailChange: $('#detailChange'),
    detailTfs: $('#detailTfs'),
    detailCanvas: $('#detailCanvas'),
    detailStats: $('#detailStats'),
    detailNote: $('#detailNote'),
    detailStar: $('#detailStar'),
    detailTerminal: $('#detailTerminal'),
    detailRemove: $('#detailRemove'),
    detailClose: $('#detailClose'),
    toast: $('#toast'),
  };

  function fmtPrice(value) {
    if (!Number.isFinite(value)) return '—';
    if (value >= 1000) return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (value >= 10) return value.toFixed(2);
    if (value >= 1) return value.toFixed(3);
    if (value >= 0.01) return value.toFixed(4);
    return value.toFixed(6);
  }

  function axisPrice(value) {
    if (value >= 1000) return value.toLocaleString('en-US', { maximumFractionDigits: 0 });
    if (value >= 10) return value.toFixed(1);
    if (value >= 1) return value.toFixed(2);
    if (value >= 0.01) return value.toFixed(4);
    return value.toFixed(6);
  }

  function fmtPct(value) {
    if (!Number.isFinite(value)) return '—';
    return `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`;
  }

  function fmtVol(value) {
    if (!Number.isFinite(value)) return '—';
    if (value >= 1e9) return `$${(value / 1e9).toFixed(2)}B`;
    if (value >= 1e6) return `$${(value / 1e6).toFixed(1)}M`;
    if (value >= 1e3) return `$${(value / 1e3).toFixed(1)}K`;
    return `$${value.toFixed(0)}`;
  }

  function chgClass(value) {
    return value >= 0 ? 'up' : 'down';
  }

  function scoreLevel(score) {
    if (score >= 80) return 'hot';
    if (score >= 65) return 'warm';
    return 'cool';
  }

  function toneFor(symbol) {
    const rgb = COIN_TONES[baseOf(symbol)] || [110, 162, 251];
    const text = rgb.map((c) => Math.min(255, Math.round(c * 0.55 + 120)));
    return { rgb: rgb.join(','), text: text.join(',') };
  }

  function coinImageHtml(symbol) {
    const base = baseOf(symbol);
    return `<span class="scn-coin-fallback" aria-hidden="true">${base.slice(0, 4)}</span><img src="icons/${base.toLowerCase()}.png" alt="" loading="lazy" onerror="this.remove()" />`;
  }

  function coinBadge(symbol, extraClass) {
    const tone = toneFor(symbol);
    return `<span class="scn-coin${extraClass ? ` ${extraClass}` : ''}" style="--coin-rgb:${tone.rgb};--coin-text-rgb:${tone.text}">${coinImageHtml(symbol)}</span>`;
  }

  function hash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function random() {
      a += 0x6d2b79f5;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* ------------------------------------------------------------------------
     Demo series
     ------------------------------------------------------------------------ */
  function emaSeries(values, period) {
    const k = 2 / (period + 1);
    const out = new Array(values.length);
    let value = values[0];
    for (let i = 0; i < values.length; i += 1) {
      value = i === 0 ? values[0] : values[i] * k + value * (1 - k);
      out[i] = value;
    }
    return out;
  }

  function rsiLast(closes, period) {
    if (closes.length <= period) return 50;
    let gain = 0;
    let loss = 0;
    for (let i = closes.length - period; i < closes.length; i += 1) {
      const diff = closes[i] - closes[i - 1];
      if (diff >= 0) gain += diff;
      else loss -= diff;
    }
    if (loss === 0) return gain === 0 ? 50 : 100;
    const rs = (gain / period) / (loss / period);
    return 100 - 100 / (1 + rs);
  }

  function atrPct(candles, period) {
    let sum = 0;
    let count = 0;
    for (let i = Math.max(1, candles.length - period); i < candles.length; i += 1) {
      const candle = candles[i];
      const prev = candles[i - 1].c;
      sum += Math.max(candle.h - candle.l, Math.abs(candle.h - prev), Math.abs(candle.l - prev));
      count += 1;
    }
    const last = candles[candles.length - 1].c;
    return count && last ? (sum / count) / last * 100 : 0;
  }

  function generateSeries(symbol, tf) {
    const meta = MARKETS[symbol] || MARKETS.BTCUSDT;
    const rand = mulberry32(hash(`${symbol}:${tf}`));
    const count = 200;
    const tfMin = TF_MIN[tf] || 15;
    const vol = (TF_VOL[tf] || 0.0045) * meta.mul;
    const drift = (rand() - 0.5) * 0.55;
    const startTime = Date.now() - (count - 1) * tfMin * 60000;
    let close = meta.price * (0.9 + rand() * 0.2);
    const candles = [];

    for (let i = 0; i < count; i += 1) {
      const shock = (rand() + rand() + rand() - 1.5) * vol;
      const ret = shock + drift * vol * 0.11;
      const open = close;
      close = Math.max(open * (1 + ret), 1e-9);
      const wick = Math.abs(ret) * 0.8 + vol * rand() * 0.9;
      const high = Math.max(open, close) * (1 + wick * rand());
      const low = Math.min(open, close) * (1 - wick * rand());
      const volume = meta.vol * Math.min(1, tfMin / 1440) * (0.35 + rand() * 1.65);
      candles.push({ t: startTime + i * tfMin * 60000, o: open, h: high, l: low, c: close, v: volume });
    }

    const target = meta.price;
    const scale = target / close;
    candles.forEach((candle) => {
      candle.o *= scale;
      candle.h *= scale;
      candle.l *= scale;
      candle.c *= scale;
    });

    const lookback = Math.min(count - 1, Math.max(6, Math.round(1440 / tfMin)));
    const closes = candles.map((candle) => candle.c);
    const data = {
      symbol,
      tf,
      price: candles[candles.length - 1].c,
      refClose: candles[count - 1 - lookback].c,
      candles,
      ema20: emaSeries(closes, 20),
      ema50: emaSeries(closes, 50),
      rsi: rsiLast(closes, 14),
      atr: atrPct(candles, 14),
      high24: Math.max.apply(null, candles.slice(-lookback).map((c) => c.h)),
      low24: Math.min.apply(null, candles.slice(-lookback).map((c) => c.l)),
      volume24: meta.vol,
      seed: rand() * 8,
      score: 50,
      signal: null,
    };
    data.change = (data.price - data.refClose) / data.refClose * 100;
    scoreData(data);
    data.signal = signalFor(data);
    return data;
  }

  function getData(card) {
    const key = keyFor(card);
    if (!state.data.has(key)) {
      const data = generateSeries(card.symbol, card.tf);
      const live = state.livePrices.get(card.symbol);
      if (live != null) applyPrice(data, live);
      state.data.set(key, data);
    }
    return state.data.get(key);
  }

  function scoreData(data) {
    const move = Math.min(Math.abs(data.change), 9);
    const rsiPush = Math.abs(data.rsi - 50);
    const e20 = data.ema20[data.ema20.length - 1];
    const e50 = data.ema50[data.ema50.length - 1];
    const trend = e20 > e50 ? 6 : -6;
    const score = 52 + move * 2.7 + rsiPush * 0.34 + trend + (data.seed || 0);
    data.score = Math.round(clamp(score, 42, 97));
  }

  function signalFor(data) {
    const e20 = data.ema20[data.ema20.length - 1];
    const e50 = data.ema50[data.ema50.length - 1];
    if (data.rsi <= 32) return { label: 'Oversold · bounce watch', tone: 'up', kind: 'oversold' };
    if (data.rsi >= 68) return { label: 'Overbought · fade watch', tone: 'down', kind: 'overbought' };
    if (e20 > e50 && data.price > e20) return { label: 'Momentum long', tone: 'up', kind: 'long' };
    if (e20 < e50 && data.price < e20) return { label: 'Momentum short', tone: 'down', kind: 'short' };
    return { label: 'Range · waiting', tone: 'neutral', kind: 'range' };
  }

  function recompute(data) {
    const closes = data.candles.map((candle) => candle.c);
    data.price = closes[closes.length - 1];
    data.change = (data.price - data.refClose) / data.refClose * 100;
    data.rsi = rsiLast(closes, 14);
    data.ema20 = emaSeries(closes, 20);
    data.ema50 = emaSeries(closes, 50);
    data.atr = atrPct(data.candles, 14);
    data.high24 = Math.max(data.high24, data.price);
    data.low24 = Math.min(data.low24, data.price);
    scoreData(data);
    data.signal = signalFor(data);
  }

  function applyPrice(data, price) {
    const last = data.candles[data.candles.length - 1];
    last.c = price;
    if (price > last.h) last.h = price;
    if (price < last.l) last.l = price;
    recompute(data);
  }

  function advanceMarket(symbol) {
    const meta = MARKETS[symbol];
    if (!meta) return;
    const current = state.livePrices.get(symbol) ?? meta.price;
    const step = (Math.random() - 0.5) * 2.4 * 0.0008 * (meta.mul || 1);
    state.livePrices.set(symbol, Math.max(current * (1 + step), 1e-9));
  }

  function applyLivePrices(symbols) {
    state.data.forEach((data) => {
      if (!symbols.has(data.symbol)) return;
      const price = state.livePrices.get(data.symbol);
      if (price != null) applyPrice(data, price);
    });
  }

  /* ------------------------------------------------------------------------
     Persistence
     ------------------------------------------------------------------------ */
  function boot() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        state.cards = DEFAULT_CARDS.map((card) => ({ ...card }));
        return;
      }
      const saved = JSON.parse(raw);
      if (Array.isArray(saved.cards)) {
        state.cards = saved.cards
          .filter((card) => card && card.id && MARKETS[card.symbol] && TF.some((t) => t.v === card.tf))
          .slice(0, MAX_CARDS);
      }
      if (Array.isArray(saved.watchlist)) {
        state.watchlist = new Set(saved.watchlist.filter((symbol) => MARKETS[symbol]));
      }
      if (['3', '4', '5'].includes(saved.density)) state.density = saved.density;
      if (saved.priceType === 'line' || saved.priceType === 'candle') state.priceType = saved.priceType;
      if (typeof saved.sort === 'string') state.sort = saved.sort;
    } catch (error) {
      /* storage unavailable — use defaults */
    }
    if (!state.cards.length) state.cards = DEFAULT_CARDS.map((card) => ({ ...card }));
  }

  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        cards: state.cards,
        watchlist: Array.from(state.watchlist),
        density: state.density,
        priceType: state.priceType,
        sort: state.sort,
      }));
    } catch (error) {
      /* ignore quota / privacy errors */
    }
  }

  /* ------------------------------------------------------------------------
     Filters + sorting
     ------------------------------------------------------------------------ */
  function matchesFilter(card) {
    const data = getData(card);
    switch (state.filter) {
      case 'watchlist': return state.watchlist.has(card.symbol);
      case 'gainers': return data.change > 0;
      case 'losers': return data.change < 0;
      case 'volatile': return Math.abs(data.change) >= 2.5;
      default: return true;
    }
  }

  function visibleCards() {
    const list = state.cards.filter(matchesFilter);
    if (state.sort === 'manual') return list;
    const sorted = list.slice();
    sorted.sort((a, b) => {
      const da = getData(a);
      const db = getData(b);
      switch (state.sort) {
        case 'az': return baseOf(a.symbol).localeCompare(baseOf(b.symbol)) || a.tf.localeCompare(b.tf);
        case 'za': return baseOf(b.symbol).localeCompare(baseOf(a.symbol)) || b.tf.localeCompare(a.tf);
        case 'change-desc': return db.change - da.change;
        case 'change-asc': return da.change - db.change;
        case 'price-desc': return db.price - da.price;
        case 'price-asc': return da.price - db.price;
        case 'score-desc': return db.score - da.score;
        default: return 0;
      }
    });
    return sorted;
  }

  function updateFilterCounts() {
    const counts = {
      all: state.cards.length,
      watchlist: state.cards.filter((card) => state.watchlist.has(card.symbol)).length,
      gainers: state.cards.filter((card) => getData(card).change > 0).length,
      losers: state.cards.filter((card) => getData(card).change < 0).length,
      volatile: state.cards.filter((card) => Math.abs(getData(card).change) >= 2.5).length,
    };
    el.filters.querySelectorAll('.scn-filter').forEach((button) => {
      const count = button.querySelector('b');
      if (count) count.textContent = counts[button.dataset.filter] ?? 0;
      button.classList.toggle('active', button.dataset.filter === state.filter);
    });
  }

  function renderFilters() {
    el.filters.innerHTML = FILTERS.map((filter) => (
      `<button class="scn-filter${filter.id === state.filter ? ' active' : ''}" type="button" data-filter="${filter.id}">
        <i class="fa-solid ${filter.icon}" aria-hidden="true"></i>${filter.label}<b>0</b>
      </button>`
    )).join('');
    updateFilterCounts();
  }

  /* ------------------------------------------------------------------------
     Card rendering
     ------------------------------------------------------------------------ */
  function tfOptions(selected) {
    return TF.map((tf) => `<option value="${tf.v}"${tf.v === selected ? ' selected' : ''}>${tf.l}</option>`).join('');
  }

  function cardHtml(card, index) {
    const data = getData(card);
    const base = baseOf(card.symbol);
    const tone = toneFor(card.symbol);
    const starred = state.watchlist.has(card.symbol);
    const draggable = state.sort === 'manual';

    return `<article class="scn-card" data-id="${card.id}" data-symbol="${card.symbol}" data-last-price="${data.price}"
        tabindex="0" draggable="${draggable}" aria-label="${base} ${tfLabel(card.tf)} chart"
        style="--i:${index};--coin-rgb:${tone.rgb};--coin-text-rgb:${tone.text}">
      <div class="scn-card-top">
        ${coinBadge(card.symbol)}
        <div class="scn-card-ident">
          <div class="scn-card-sym">${base}<small>/USDT</small></div>
          <div class="scn-card-meta">
            <span class="scn-tf-wrap">
              <select class="scn-tf-select" aria-label="${base} timeframe">${tfOptions(card.tf)}</select>
              <i class="fa-solid fa-chevron-down" aria-hidden="true"></i>
            </span>
            <span class="scn-venue">Perp</span>
          </div>
        </div>
        <span class="scn-score" data-level="${scoreLevel(data.score)}" title="Scan score"><i class="fa-solid fa-bolt" aria-hidden="true"></i><span data-score>${data.score}</span></span>
        <button class="scn-star${starred ? ' on' : ''}" type="button" data-act="star" title="${starred ? 'Remove from watchlist' : 'Add to watchlist'}" aria-label="${starred ? 'Remove from watchlist' : 'Add to watchlist'}" aria-pressed="${starred}">
          <i class="${starred ? 'fa-solid' : 'fa-regular'} fa-star" aria-hidden="true"></i>
        </button>
      </div>
      <div class="scn-card-price">
        <b class="scn-price" data-price>${fmtPrice(data.price)}</b>
        <span class="scn-chg ${chgClass(data.change)}" data-chg>${fmtPct(data.change)}</span>
        <span class="scn-price-vol" data-vol>${fmtVol(data.volume24)}</span>
      </div>
      <div class="scn-card-chart">
        <canvas data-chart="${card.id}"></canvas>
        <span class="scn-chart-mark">${tfLabel(card.tf)} · 24H</span>
        <div class="scn-card-hover">
          <button class="scn-hover-btn" type="button" data-act="terminal" title="Open in terminal"><i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i></button>
          <button class="scn-hover-btn" type="button" data-act="expand" title="View details"><i class="fa-solid fa-expand" aria-hidden="true"></i></button>
          <button class="scn-hover-btn danger" type="button" data-act="remove" title="Remove card"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
        </div>
      </div>
    </article>`;
  }

  function renderGrid() {
    const list = visibleCards();
    el.grid.dataset.density = state.density;
    el.grid.dataset.chartMode = state.priceType;
    el.grid.innerHTML = list.map((card, index) => cardHtml(card, index)).join('');
    el.grid.style.display = list.length ? '' : 'none';
    el.empty.hidden = list.length > 0;
    el.emptyNote.textContent = state.cards.length
      ? 'Try another filter, or add more markets from the search bar.'
      : 'Your board is empty. Search for a market above to add your first card.';
    el.boardCount.textContent = state.cards.length;
    updateFilterCounts();
    requestAnimationFrame(() => {
      list.forEach((card) => drawCard(card.id));
    });
  }

  function updateCardDom(cardEl) {
    const card = state.cards.find((item) => item.id === cardEl.dataset.id);
    if (!card) return;
    const data = getData(card);
    const price = cardEl.querySelector('[data-price]');
    const change = cardEl.querySelector('[data-chg]');
    const volume = cardEl.querySelector('[data-vol]');
    const score = cardEl.querySelector('[data-score]');
    const scoreWrap = cardEl.querySelector('.scn-score');

    const previous = Number(cardEl.dataset.lastPrice);
    if (Number.isFinite(previous) && previous !== data.price) {
      cardEl.classList.remove('tick-up', 'tick-down');
      void cardEl.offsetWidth;
      cardEl.classList.add(data.price > previous ? 'tick-up' : 'tick-down');
      setTimeout(() => cardEl.classList.remove('tick-up', 'tick-down'), 520);
    }
    cardEl.dataset.lastPrice = String(data.price);

    if (price) price.textContent = fmtPrice(data.price);
    if (change) {
      change.textContent = fmtPct(data.change);
      change.className = `scn-chg ${chgClass(data.change)}`;
    }
    if (volume) volume.textContent = fmtVol(data.volume24);
    if (score) score.textContent = data.score;
    if (scoreWrap) scoreWrap.dataset.level = scoreLevel(data.score);
    drawCard(card.id);
  }

  function updateCardsDom() {
    el.grid.querySelectorAll('.scn-card').forEach(updateCardDom);
  }

  /* ------------------------------------------------------------------------
     Canvas charts
     ------------------------------------------------------------------------ */
  function drawCard(id) {
    const cardEl = el.grid.querySelector(`.scn-card[data-id="${id}"]`);
    if (!cardEl) return;
    const card = state.cards.find((item) => item.id === id);
    if (!card) return;
    drawChart(cardEl.querySelector('canvas'), getData(card), false);
  }

  function drawAllCards() {
    el.grid.querySelectorAll('.scn-card').forEach((cardEl) => {
      const card = state.cards.find((item) => item.id === cardEl.dataset.id);
      if (card) drawChart(cardEl.querySelector('canvas'), getData(card), false);
    });
  }

  function timeLabel(timestamp, tf) {
    const date = new Date(timestamp);
    if ((TF_MIN[tf] || 0) >= 1440) {
      return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    }
    return date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
  }

  function drawChart(canvas, data, detail) {
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const width = Math.floor(rect.width);
    const height = Math.floor(rect.height);
    if (width < 4 || height < 8) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const limit = detail ? 150 : 76;
    const candles = data.candles.slice(-limit);
    const ema20 = data.ema20.slice(-limit);
    const ema50 = data.ema50.slice(-limit);
    const pad = detail ? { l: 4, r: 60, t: 14, b: 21 } : { l: 2, r: 2, t: 6, b: 4 };
    const volH = detail ? 46 : 0;
    const gap = detail ? 7 : 0;
    const plotW = width - pad.l - pad.r;
    const plotH = height - pad.t - pad.b - volH - gap;
    if (plotW < 6 || plotH < 10) return;

    let min = Infinity;
    let max = -Infinity;
    candles.forEach((candle) => {
      if (candle.l < min) min = candle.l;
      if (candle.h > max) max = candle.h;
    });
    if (!Number.isFinite(min) || !Number.isFinite(max)) return;
    if (max === min) {
      max *= 1.002;
      min *= 0.998;
    }
    const rangePad = (max - min) * 0.08;
    min -= rangePad;
    max += rangePad;

    const y = (value) => pad.t + (1 - (value - min) / (max - min)) * plotH;
    const step = plotW / Math.max(1, candles.length);
    const xLine = (index) => pad.l + (candles.length <= 1 ? plotW / 2 : (index / (candles.length - 1)) * plotW);
    const xCandle = (index) => pad.l + step * (index + 0.5);
    const up = data.change >= 0;
    const color = up ? '#22c585' : '#f4495f';
    const fillBase = up ? 'rgba(34,197,133,' : 'rgba(244,73,95,';
    const candleMode = state.priceType === 'candle';

    ctx.strokeStyle = 'rgba(255,255,255,0.045)';
    ctx.lineWidth = 1;
    ctx.setLineDash(detail ? [3, 4] : []);
    for (let i = 0; i <= 3; i += 1) {
      const gridY = pad.t + (plotH / 3) * i;
      ctx.beginPath();
      ctx.moveTo(pad.l, gridY);
      ctx.lineTo(pad.l + plotW, gridY);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    const drawPath = (values, colorValue, lineWidth, alpha) => {
      if (!values || values.length < 2) return;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = colorValue;
      ctx.lineWidth = lineWidth;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      values.forEach((value, index) => {
        const pointX = xLine(index);
        const pointY = y(value);
        if (index) ctx.lineTo(pointX, pointY);
        else ctx.moveTo(pointX, pointY);
      });
      ctx.stroke();
      ctx.restore();
    };

    if (candleMode) {
      const bodyWidth = Math.max(1, Math.min(detail ? 7 : 4, step * 0.62));
      candles.forEach((candle, index) => {
        const centerX = xCandle(index);
        const candleColor = candle.c >= candle.o ? '#22c585' : '#f4495f';
        ctx.strokeStyle = candleColor;
        ctx.lineWidth = Math.max(1, Math.min(2, step * 0.16));
        ctx.beginPath();
        ctx.moveTo(centerX, y(candle.h));
        ctx.lineTo(centerX, y(candle.l));
        ctx.stroke();
        const openY = y(candle.o);
        const closeY = y(candle.c);
        const top = Math.min(openY, closeY);
        const bodyHeight = Math.max(1, Math.abs(closeY - openY));
        ctx.fillStyle = candleColor;
        ctx.fillRect(centerX - bodyWidth / 2, top, bodyWidth, bodyHeight);
      });
      if (detail) {
        drawPath(ema20, '#6ea2fb', 1.1, 0.8);
        drawPath(ema50, '#a579f5', 1.1, 0.6);
      }
    } else {
      ctx.beginPath();
      candles.forEach((candle, index) => {
        const pointX = xLine(index);
        const pointY = y(candle.c);
        if (index) ctx.lineTo(pointX, pointY);
        else ctx.moveTo(pointX, pointY);
      });
      const lastPointX = xLine(candles.length - 1);
      ctx.lineTo(lastPointX, pad.t + plotH);
      ctx.lineTo(xLine(0), pad.t + plotH);
      ctx.closePath();
      const gradient = ctx.createLinearGradient(0, pad.t, 0, pad.t + plotH);
      gradient.addColorStop(0, `${fillBase}0.20)`);
      gradient.addColorStop(1, `${fillBase}0)`);
      ctx.fillStyle = gradient;
      ctx.fill();

      if (detail) {
        drawPath(ema50, '#a579f5', 1.1, 0.6);
        drawPath(ema20, '#6ea2fb', 1.1, 0.8);
      }
      drawPath(candles.map((candle) => candle.c), color, detail ? 1.7 : 1.4, 1);

      const lastX = xLine(candles.length - 1);
      const lastY = y(candles[candles.length - 1].c);
      ctx.save();
      ctx.shadowColor = color;
      ctx.shadowBlur = detail ? 10 : 6;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(lastX, lastY, detail ? 2.6 : 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    let maxVolume = 0;
    candles.forEach((candle) => { if (candle.v > maxVolume) maxVolume = candle.v; });
    if (detail && maxVolume > 0) {
      const volTop = pad.t + plotH + gap;
      const barWidth = Math.max(1, Math.min(detail ? 6 : 3, step * 0.6));
      candles.forEach((candle, index) => {
        const barHeight = (candle.v / maxVolume) * (volH - 2);
        const centerX = candleMode ? xCandle(index) : xLine(index);
        ctx.fillStyle = candle.c >= candle.o ? 'rgba(34,197,133,0.28)' : 'rgba(244,73,95,0.28)';
        ctx.fillRect(centerX - barWidth / 2, volTop + volH - barHeight, barWidth, barHeight);
      });
    }

    if (detail) {
      ctx.font = '500 9.5px "IBM Plex Mono", monospace';
      ctx.fillStyle = 'rgba(150,161,180,0.75)';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      for (let i = 0; i <= 3; i += 1) {
        const value = max - (max - min) * (i / 3);
        const gridY = pad.t + (plotH / 3) * i;
        ctx.fillText(axisPrice(value), pad.l + plotW + 8, gridY);
      }

      ctx.fillStyle = 'rgba(150,161,180,0.62)';
      ctx.textBaseline = 'top';
      const labelCount = 4;
      for (let i = 0; i < labelCount; i += 1) {
        const index = Math.round((candles.length - 1) * (i / (labelCount - 1)));
        const candle = candles[index];
        if (!candle) continue;
        const pointX = pad.l + plotW * (index / ((candles.length - 1) || 1));
        ctx.textAlign = i === 0 ? 'left' : i === labelCount - 1 ? 'right' : 'center';
        ctx.fillText(timeLabel(candle.t, data.tf), pointX, pad.t + plotH + gap + volH + 4);
      }

      const lastY = y(data.price);
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = 'rgba(255,255,255,0.2)';
      ctx.beginPath();
      ctx.moveTo(pad.l, lastY);
      ctx.lineTo(pad.l + plotW, lastY);
      ctx.stroke();
      ctx.restore();
    }
  }

  /* ------------------------------------------------------------------------
     Overview
     ------------------------------------------------------------------------ */
  function updateOverview() {
    const list = state.cards.map(getData);
    const total = list.length;
    const advancing = list.filter((data) => data.change > 0).length;
    const declining = list.filter((data) => data.change < 0).length;
    const breadth = total ? Math.round((advancing / total) * 100) : 0;

    el.ovAdvance.textContent = advancing;
    el.ovDecline.textContent = declining;
    el.ovAdvanceNote.textContent = `of ${total} market${total === 1 ? '' : 's'}`;
    el.ovDeclineNote.textContent = `of ${total} market${total === 1 ? '' : 's'}`;
    el.ovBreadth.textContent = `${breadth}%`;
    el.ovBreadthUp.style.width = total ? `${(advancing / total) * 100}%` : '0%';
    el.ovBreadthDown.style.width = total ? `${(declining / total) * 100}%` : '0%';

    const sorted = list.slice().sort((a, b) => b.change - a.change);
    const gainer = sorted[0];
    const loser = sorted[sorted.length - 1];
    if (gainer) {
      el.ovGainerSym.textContent = baseOf(gainer.symbol);
      el.ovGainerChg.textContent = fmtPct(gainer.change);
      el.ovGainerPrice.textContent = `${fmtPrice(gainer.price)} · ${tfLabel(gainer.tf)}`;
    }
    if (loser) {
      el.ovLoserSym.textContent = baseOf(loser.symbol);
      el.ovLoserChg.textContent = fmtPct(loser.change);
      el.ovLoserPrice.textContent = `${fmtPrice(loser.price)} · ${tfLabel(loser.tf)}`;
    }
    el.ovWatchlist.textContent = state.watchlist.size;
    updateFilterCounts();
  }

  /* ------------------------------------------------------------------------
     Search / add cards
     ------------------------------------------------------------------------ */
  function renderAddTf() {
    el.addTfRow.innerHTML = TF.map((tf) => (
      `<button class="scn-tf-chip${tf.v === state.addTf ? ' active' : ''}" type="button" data-tf="${tf.v}">${tf.l}</button>`
    )).join('');
    el.addTfLabel.textContent = tfLabel(state.addTf);
  }

  function quoteFor(symbol) {
    return getData({ symbol, tf: state.addTf });
  }

  function resultHtml(symbol) {
    const meta = MARKETS[symbol];
    const data = quoteFor(symbol);
    const base = baseOf(symbol);
    const tone = toneFor(symbol);
    return `<button class="scn-result" type="button" data-symbol="${symbol}" style="--coin-rgb:${tone.rgb};--coin-text-rgb:${tone.text}">
      ${coinBadge(symbol, 'scn-result-coin')}
      <span class="sym"><b>${base}<small>/USDT</small></b><small>${meta.name}</small></span>
      <span class="px">${fmtPrice(data.price)}<em class="${chgClass(data.change)}">${fmtPct(data.change)}</em></span>
    </button>`;
  }

  function renderSearch() {
    const query = el.searchInput.value.trim().toUpperCase().replace('USDT', '');
    let rows;
    if (!query) {
      rows = UNIVERSE.slice()
        .sort((a, b) => MARKETS[b].vol - MARKETS[a].vol)
        .slice(0, 12);
      el.resultsLabel.textContent = 'Top markets';
    } else {
      rows = UNIVERSE
        .map((symbol) => {
          const base = baseOf(symbol);
          const name = MARKETS[symbol].name.toUpperCase();
          const rank = base === query ? 0 : base.startsWith(query) ? 1 : base.includes(query) ? 2 : name.includes(query) ? 3 : 99;
          return { symbol, rank };
        })
        .filter((item) => item.rank < 99)
        .sort((a, b) => a.rank - b.rank || a.symbol.localeCompare(b.symbol))
        .slice(0, 40)
        .map((item) => item.symbol);
      el.resultsLabel.textContent = `Results for “${el.searchInput.value.trim()}”`;
    }
    el.resultsCount.textContent = rows.length ? `${rows.length} market${rows.length === 1 ? '' : 's'}` : '';
    el.searchResults.innerHTML = rows.length
      ? rows.map(resultHtml).join('')
      : `<div class="scn-search-empty">No markets match “${el.searchInput.value.trim()}”.</div>`;
  }

  function openSearch() {
    el.searchPop.hidden = false;
    renderAddTf();
    renderSearch();
  }

  function closeSearch() {
    el.searchPop.hidden = true;
  }

  function addCard(symbol, tf) {
    if (!MARKETS[symbol]) return;
    const base = baseOf(symbol);
    if (state.cards.some((card) => card.symbol === symbol && card.tf === tf)) {
      showToast(`${base} · ${tfLabel(tf)} is already on the board`);
      return;
    }
    if (state.cards.length >= MAX_CARDS) {
      showToast(`Board limit reached · ${MAX_CARDS} cards max`);
      return;
    }
    state.cards.unshift({
      id: `card_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      symbol,
      tf,
    });
    save();
    renderGrid();
    updateOverview();
    showToast(`Added ${base} · ${tfLabel(tf)}`);
  }

  function removeCard(id) {
    const card = state.cards.find((item) => item.id === id);
    if (!card) return;
    state.cards = state.cards.filter((item) => item.id !== id);
    if (state.detail && state.detail.id === id) closeDetail();
    save();
    renderGrid();
    updateOverview();
    showToast(`Removed ${baseOf(card.symbol)} · ${tfLabel(card.tf)}`);
  }

  function changeTimeframe(id, tf) {
    const card = state.cards.find((item) => item.id === id);
    if (!card || card.tf === tf) return;
    if (state.cards.some((item) => item.id !== id && item.symbol === card.symbol && item.tf === tf)) {
      showToast(`${baseOf(card.symbol)} · ${tfLabel(tf)} is already on the board`);
      renderGrid();
      return;
    }
    card.tf = tf;
    save();
    renderGrid();
    updateOverview();
    if (state.detail && state.detail.id === id) updateDetail();
  }

  function toggleWatchlist(symbol) {
    const base = baseOf(symbol);
    if (state.watchlist.has(symbol)) {
      state.watchlist.delete(symbol);
      showToast(`Removed ${base} from watchlist`);
    } else {
      state.watchlist.add(symbol);
      showToast(`Watching ${base}`);
    }
    save();
    el.grid.querySelectorAll(`.scn-card[data-symbol="${symbol}"]`).forEach((cardEl) => {
      const starred = state.watchlist.has(symbol);
      const button = cardEl.querySelector('.scn-star');
      if (!button) return;
      button.classList.toggle('on', starred);
      button.setAttribute('aria-pressed', String(starred));
      button.title = starred ? 'Remove from watchlist' : 'Add to watchlist';
      const icon = button.querySelector('i');
      if (icon) icon.className = `${starred ? 'fa-solid' : 'fa-regular'} fa-star`;
    });
    if (state.filter === 'watchlist') renderGrid();
    updateOverview();
    if (state.detail && state.detail.symbol === symbol) updateDetailStar();
  }

  function showToast(message) {
    el.toast.textContent = message;
    el.toast.classList.add('show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => el.toast.classList.remove('show'), 2400);
  }

  /* ------------------------------------------------------------------------
     Detail modal
     ------------------------------------------------------------------------ */
  function signalNote(data) {
    const rsi = data.rsi.toFixed(1);
    const e20 = fmtPrice(data.ema20[data.ema20.length - 1]);
    const e50 = fmtPrice(data.ema50[data.ema50.length - 1]);
    switch (data.signal.kind) {
      case 'oversold':
        return `<b>Oversold · bounce watch.</b> RSI is ${rsi}, below the 32 level, and price is stretched away from EMA 20 (${e20}). Mean-reversion scans look for a reclaim of that average as the first confirmation.`;
      case 'overbought':
        return `<b>Overbought · fade watch.</b> RSI is ${rsi}, above 68. Momentum is stretched; a close back under EMA 20 (${e20}) is the first sign the move is exhausting.`;
      case 'long':
        return `<b>Momentum long.</b> EMA 20 (${e20}) is above EMA 50 (${e50}) and price is holding above the fast average. Continuation scans stay with the trend while that structure holds.`;
      case 'short':
        return `<b>Momentum short.</b> EMA 20 (${e20}) is below EMA 50 (${e50}) and price is trading under the fast average. Trend scans watch for continuation while price stays below EMA 20.`;
      default:
        return `<b>Range · waiting.</b> Price is pinned between EMA 20 (${e20}) and EMA 50 (${e50}) with RSI at ${rsi}. There is no clean trend edge yet — wait for a break and retest.`;
    }
  }

  function updateDetailStar() {
    if (!state.detail) return;
    const watching = state.watchlist.has(state.detail.symbol);
    el.detailStar.innerHTML = watching
      ? '<i class="fa-solid fa-star" aria-hidden="true"></i> Watching'
      : '<i class="fa-regular fa-star" aria-hidden="true"></i> Watch';
    el.detailStar.classList.toggle('is-watching', watching);
  }

  function updateDetail() {
    if (!state.detail) return;
    const card = state.detail;
    const data = getData(card);
    const meta = MARKETS[card.symbol] || MARKETS.BTCUSDT;
    const base = baseOf(card.symbol);
    const tone = toneFor(card.symbol);

    if (el.detailCoin.dataset.symbol !== card.symbol) {
      el.detailCoin.dataset.symbol = card.symbol;
      el.detailCoin.innerHTML = coinImageHtml(card.symbol);
    }
    el.detailCoin.style.setProperty('--coin-rgb', tone.rgb);
    el.detailCoin.style.setProperty('--coin-text-rgb', tone.text);
    el.detailTitle.textContent = `${base}/USDT`;
    el.detailEyebrow.textContent = `${meta.name} · Perpetual · ${tfLabel(card.tf)}`;
    el.detailPrice.textContent = fmtPrice(data.price);
    el.detailChange.textContent = fmtPct(data.change);
    el.detailChange.className = `scn-chg ${chgClass(data.change)}`;

    el.detailTfs.innerHTML = TF.map((tf) => (
      `<button type="button" data-tf="${tf.v}" class="${tf.v === card.tf ? 'active' : ''}">${tf.l}</button>`
    )).join('');

    const rsiTone = data.rsi <= 32 ? 'up' : data.rsi >= 68 ? 'down' : '';
    const stats = [
      ['24h high', fmtPrice(data.high24), ''],
      ['24h low', fmtPrice(data.low24), ''],
      ['24h volume', fmtVol(data.volume24), ''],
      ['RSI (14)', data.rsi.toFixed(1), rsiTone],
      ['EMA 20', fmtPrice(data.ema20[data.ema20.length - 1]), ''],
      ['EMA 50', fmtPrice(data.ema50[data.ema50.length - 1]), ''],
      ['ATR (14)', `${data.atr.toFixed(2)}%`, ''],
      ['Scan score', String(data.score), ''],
    ];
    el.detailStats.innerHTML = stats.map(([label, value, toneClass]) => (
      `<div class="scn-stat"><span>${label}</span><b class="${toneClass}">${value}</b></div>`
    )).join('');

    el.detailNote.innerHTML = `<i class="fa-solid fa-bolt" aria-hidden="true"></i><span>${signalNote(data)}</span>`;
    updateDetailStar();
    el.detailTerminal.href = `trading-terminal.html?symbol=${encodeURIComponent(card.symbol)}`;
    requestAnimationFrame(() => drawChart(el.detailCanvas, data, true));
  }

  function openDetail(id) {
    const card = state.cards.find((item) => item.id === id);
    if (!card) return;
    state.detail = card;
    document.body.classList.add('modal-open');
    el.modal.classList.add('open');
    updateDetail();
  }

  function closeDetail() {
    state.detail = null;
    el.modal.classList.remove('open');
    document.body.classList.remove('modal-open');
  }

  /* ------------------------------------------------------------------------
     Live feed
     ------------------------------------------------------------------------ */
  function tick() {
    if (document.hidden) return;
    const symbols = new Set(state.cards.map((card) => card.symbol));
    symbols.forEach(advanceMarket);
    applyLivePrices(symbols);
    updateCardsDom();
    updateOverview();
    if (state.detail) updateDetail();
  }

  function rescan() {
    if (state.scanning) return;
    state.scanning = true;
    el.page.classList.add('is-scanning');
    el.rescanBtn.disabled = true;
    el.rescanBtn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin" aria-hidden="true"></i> Scanning…';
    const symbols = new Set(state.cards.map((card) => card.symbol));
    symbols.forEach(advanceMarket);
    applyLivePrices(symbols);
    updateCardsDom();
    updateOverview();
    if (state.detail) updateDetail();
    setTimeout(() => {
      el.page.classList.remove('is-scanning');
      el.rescanBtn.disabled = false;
      el.rescanBtn.innerHTML = '<i class="fa-solid fa-radar" aria-hidden="true"></i> Rescan now';
      state.scanning = false;
      showToast(`Rescanned ${state.cards.length} market${state.cards.length === 1 ? '' : 's'}`);
    }, 860);
  }

  /* ------------------------------------------------------------------------
     Drag + drop reorder
     ------------------------------------------------------------------------ */
  const drag = { id: null, overId: null };

  function endDrag() {
    const cardEl = el.grid.querySelector('.scn-card.dragging');
    if (cardEl) cardEl.classList.remove('dragging');
    if (drag.id) save();
    drag.id = null;
    drag.overId = null;
  }

  /* ------------------------------------------------------------------------
     Events
     ------------------------------------------------------------------------ */
  function bindEvents() {
    el.filters.addEventListener('click', (event) => {
      const button = event.target.closest('[data-filter]');
      if (!button) return;
      state.filter = button.dataset.filter;
      renderGrid();
    });

    el.grid.addEventListener('click', (event) => {
      const cardEl = event.target.closest('.scn-card');
      if (!cardEl) return;

      const actionEl = event.target.closest('[data-act]');
      if (actionEl) {
        event.stopPropagation();
        const action = actionEl.dataset.act;
        if (action === 'star') toggleWatchlist(cardEl.dataset.symbol);
        else if (action === 'terminal') window.location.href = `trading-terminal.html?symbol=${encodeURIComponent(cardEl.dataset.symbol)}`;
        else if (action === 'expand') openDetail(cardEl.dataset.id);
        else if (action === 'remove') removeCard(cardEl.dataset.id);
        return;
      }
      if (event.target.closest('.scn-tf-wrap')) return;
      openDetail(cardEl.dataset.id);
    });

    el.grid.addEventListener('change', (event) => {
      const select = event.target.closest('.scn-tf-select');
      if (!select) return;
      const cardEl = select.closest('.scn-card');
      if (cardEl) changeTimeframe(cardEl.dataset.id, select.value);
    });

    el.grid.addEventListener('keydown', (event) => {
      const cardEl = event.target.closest('.scn-card');
      if (!cardEl || event.target !== cardEl) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openDetail(cardEl.dataset.id);
      } else if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        removeCard(cardEl.dataset.id);
      }
    });

    el.grid.addEventListener('dragstart', (event) => {
      const cardEl = event.target.closest('.scn-card');
      if (!cardEl || state.sort !== 'manual') {
        event.preventDefault();
        return;
      }
      drag.id = cardEl.dataset.id;
      drag.overId = null;
      cardEl.classList.add('dragging');
      event.dataTransfer.effectAllowed = 'move';
      try { event.dataTransfer.setData('text/plain', drag.id); } catch (error) { /* noop */ }
    });

    el.grid.addEventListener('dragover', (event) => {
      const overEl = event.target.closest('.scn-card');
      if (!overEl || !drag.id) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      if (overEl.dataset.id === drag.id || drag.overId === overEl.dataset.id) return;
      drag.overId = overEl.dataset.id;

      const from = state.cards.findIndex((card) => card.id === drag.id);
      const to = state.cards.findIndex((card) => card.id === overEl.dataset.id);
      if (from < 0 || to < 0) return;
      const moved = state.cards.splice(from, 1)[0];
      state.cards.splice(to, 0, moved);

      const dragEl = el.grid.querySelector('.scn-card.dragging');
      if (!dragEl) return;
      const rect = overEl.getBoundingClientRect();
      const after = event.clientY > rect.top + rect.height / 2;
      el.grid.insertBefore(dragEl, after ? overEl.nextSibling : overEl);
    });

    el.grid.addEventListener('drop', (event) => {
      event.preventDefault();
      endDrag();
    });
    el.grid.addEventListener('dragend', endDrag);

    el.searchInput.addEventListener('focus', openSearch);
    el.searchInput.addEventListener('input', () => {
      openSearch();
      renderSearch();
    });
    el.searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        closeSearch();
        el.searchInput.blur();
      } else if (event.key === 'Enter') {
        const first = el.searchResults.querySelector('.scn-result');
        if (first) {
          addCard(first.dataset.symbol, state.addTf);
          el.searchInput.value = '';
          closeSearch();
        }
      }
    });

    el.addTfRow.addEventListener('click', (event) => {
      const chip = event.target.closest('[data-tf]');
      if (!chip) return;
      state.addTf = chip.dataset.tf;
      renderAddTf();
      renderSearch();
      el.searchInput.focus();
    });

    el.searchResults.addEventListener('click', (event) => {
      const result = event.target.closest('[data-symbol]');
      if (!result) return;
      addCard(result.dataset.symbol, state.addTf);
      el.searchInput.value = '';
      closeSearch();
    });

    document.addEventListener('click', (event) => {
      if (!el.searchWrap.contains(event.target)) closeSearch();
    });

    document.addEventListener('keydown', (event) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName);
      if (event.key === '/' && !typing && !el.modal.classList.contains('open')) {
        event.preventDefault();
        el.searchInput.focus();
        openSearch();
      }
      if (event.key === 'Escape') {
        if (!el.searchPop.hidden) closeSearch();
        else if (el.modal.classList.contains('open')) closeDetail();
      }
    });

    el.sortSelect.addEventListener('change', () => {
      state.sort = el.sortSelect.value;
      save();
      renderGrid();
    });

    el.chartMode.addEventListener('click', (event) => {
      const button = event.target.closest('[data-mode]');
      if (!button) return;
      state.priceType = button.dataset.mode;
      el.chartMode.querySelectorAll('button').forEach((item) => {
        const active = item.dataset.mode === state.priceType;
        item.classList.toggle('active', active);
        item.setAttribute('aria-pressed', String(active));
      });
      el.grid.dataset.chartMode = state.priceType;
      save();
      requestAnimationFrame(() => {
        drawAllCards();
        if (state.detail) drawChart(el.detailCanvas, getData(state.detail), true);
      });
    });

    el.density.addEventListener('click', (event) => {
      const button = event.target.closest('[data-density]');
      if (!button) return;
      state.density = button.dataset.density;
      el.density.querySelectorAll('button').forEach((item) => {
        item.classList.toggle('active', item.dataset.density === state.density);
      });
      el.grid.dataset.density = state.density;
      save();
      requestAnimationFrame(drawAllCards);
    });

    el.rescanBtn.addEventListener('click', rescan);

    el.resetBtn.addEventListener('click', () => {
      state.cards = DEFAULT_CARDS.map((card, index) => ({ ...card, id: `${card.id}_${index}_${Date.now()}` }));
      state.watchlist.clear();
      state.filter = 'all';
      state.sort = 'manual';
      el.sortSelect.value = 'manual';
      save();
      renderFilters();
      renderGrid();
      updateOverview();
      showToast('Board reset to the default 12 markets');
    });

    el.modal.addEventListener('click', (event) => {
      if (event.target === el.modal) closeDetail();
    });
    el.detailClose.addEventListener('click', closeDetail);

    el.detailTfs.addEventListener('click', (event) => {
      const button = event.target.closest('[data-tf]');
      if (!button || !state.detail) return;
      changeTimeframe(state.detail.id, button.dataset.tf);
    });

    el.detailStar.addEventListener('click', () => {
      if (state.detail) toggleWatchlist(state.detail.symbol);
    });

    el.detailRemove.addEventListener('click', () => {
      if (state.detail) removeCard(state.detail.id);
    });

    window.addEventListener('resize', () => {
      requestAnimationFrame(() => {
        drawAllCards();
        if (state.detail) drawChart(el.detailCanvas, getData(state.detail), true);
      });
    });
  }

  /* ------------------------------------------------------------------------
     Init
     ------------------------------------------------------------------------ */
  function init() {
    boot();
    el.sortSelect.value = state.sort;
    el.chartMode.querySelectorAll('button').forEach((button) => {
      const active = button.dataset.mode === state.priceType;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    el.density.querySelectorAll('button').forEach((button) => {
      button.classList.toggle('active', button.dataset.density === state.density);
    });
    renderFilters();
    renderAddTf();
    renderGrid();
    updateOverview();
    bindEvents();
    setInterval(tick, 3000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

