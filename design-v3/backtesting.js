/* ==========================================================================
   SCANR — BACKTESTING (design-v3 prototype)
   Session hub, create wizard, candle replay workspace with paper trading,
   and a strategy backtest form + result view. All local/demo data.
   ========================================================================== */
(function () {
  'use strict';

  const SYMBOLS = {
    BTCUSDT: { price: 97240, vol: 0.0032 },
    ETHUSDT: { price: 3650, vol: 0.004 },
    SOLUSDT: { price: 142.35, vol: 0.0055 },
    BNBUSDT: { price: 692.4, vol: 0.0035 },
    XRPUSDT: { price: 1.482, vol: 0.0046 },
    DOGEUSDT: { price: 0.1325, vol: 0.006 },
    ADAUSDT: { price: 0.724, vol: 0.0048 },
    LINKUSDT: { price: 18.42, vol: 0.0044 },
    AVAXUSDT: { price: 32.7, vol: 0.005 },
    SUIUSDT: { price: 3.652, vol: 0.0054 },
  };

  const TIMEFRAMES = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '1d'];
  const TF_MINUTES = { '1m': 1, '3m': 3, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '2h': 120, '4h': 240, '1d': 1440 };
  const INITIAL_REVEAL = 100;
  const CANDLE_COUNT = 240;

  const SESSIONS = [
    {
      id: 'btc-practice', name: 'BTC 15m practice', symbol: 'BTCUSDT', tf: '15m',
      status: 'in-progress', startDate: '2026-11-02', startBalance: 10000, net: 1284.5,
      trades: 18, wins: 11, created: '2026-11-02T09:10:00', updated: '2026-12-09T14:20:00',
    },
    {
      id: 'eth-breakdown', name: 'ETH breakdown drill', symbol: 'ETHUSDT', tf: '1h',
      status: 'completed', startDate: '2026-10-20', startBalance: 25000, net: -1160,
      trades: 24, wins: 9, created: '2026-10-20T10:00:00', updated: '2026-12-08T16:05:00',
    },
    {
      id: 'sol-momentum', name: 'SOL momentum replay', symbol: 'SOLUSDT', tf: '15m',
      status: 'completed', startDate: '2026-10-14', startBalance: 10000, net: 3420.75,
      trades: 31, wins: 19, created: '2026-10-14T08:30:00', updated: '2026-12-06T11:40:00',
    },
    {
      id: 'bnb-range', name: 'BNB range practice', symbol: 'BNBUSDT', tf: '30m',
      status: 'in-progress', startDate: '2026-11-21', startBalance: 15000, net: 284.2,
      trades: 9, wins: 6, created: '2026-11-21T13:15:00', updated: '2026-12-05T09:25:00',
    },
    {
      id: 'xrp-news', name: 'XRP news candles', symbol: 'XRPUSDT', tf: '1h',
      status: 'not-started', startDate: '2026-12-03', startBalance: 5000, net: 0,
      trades: 0, wins: 0, created: '2026-12-03T19:00:00', updated: '2026-12-03T19:00:00',
    },
    {
      id: 'doge-scalp', name: 'DOGE scalp session', symbol: 'DOGEUSDT', tf: '5m',
      status: 'completed', startDate: '2026-11-08', startBalance: 8000, net: -640.4,
      trades: 42, wins: 17, created: '2026-11-08T12:00:00', updated: '2026-12-01T15:30:00',
    },
  ];

  const STRATEGY_PRESETS = {
    rsi2: {
      key: 'rsi2', name: 'RSI2', net: 1248.5, roi: 12.49, win: 51.7, pf: 1.42,
      trades: 174, dd: 8.6, sharpe: 1.18, avg: 7.17, warning: true,
      diag: ['0.10%', '93', '4', '2'],
      rules: [
        ['Filter', '4H trend bullish · max 5 trades / day'],
        ['IF', '<b>RSI(2) &lt; 30</b> → ENTER LONG'],
        ['ELSE IF', '<b>RSI(2) &gt; 70</b> → ENTER SHORT'],
        ['Exit', 'RSI(2) crosses back through 50'],
        ['Risk', '5,000 USDT fixed · 10× leverage · SL $50 / TP $100'],
      ],
    },
    ema: {
      key: 'ema', name: 'EMA Momentum 15m', net: 1842, roi: 18.42, win: 46.2, pf: 1.61,
      trades: 96, dd: 11.3, sharpe: 1.34, avg: 19.19, warning: false,
      diag: ['0.62%', '0', '1', '0'],
      rules: [
        ['Filter', '4H trend bullish · hours 08:00–20:00'],
        ['IF', '<b>EMA(20) &gt; EMA(50)</b> AND <b>MACD</b> crosses up → ENTER LONG'],
        ['Exit', 'EMA(20) crosses down or swing-low stop'],
        ['Risk', '2,500 USDT fixed · 5× leverage · SL 1.2% / TP 2.4%'],
      ],
    },
    macd: {
      key: 'macd', name: 'MACD Trend Rider · ETH', net: 642.2, roi: 6.42, win: 55, pf: 1.28,
      trades: 62, dd: 7.2, sharpe: 0.94, avg: 10.36, warning: false,
      diag: ['0.84%', '0', '2', '1'],
      rules: [
        ['Filter', 'Price above EMA(200)'],
        ['IF', '4H trend bullish AND <b>MACD histogram</b> turns positive → ENTER LONG'],
        ['Exit', 'MACD histogram turns negative'],
        ['Risk', '3,000 USDT fixed · 5× leverage · SL 1.5% / TP 3%'],
      ],
    },
    rsiSol: {
      key: 'rsiSol', name: 'RSI Mean Reversion · SOL', net: 2140.4, roi: 21.4, win: 58.3, pf: 1.88,
      trades: 84, dd: 9.8, sharpe: 1.52, avg: 25.48, warning: false,
      diag: ['0.74%', '0', '3', '1'],
      rules: [
        ['Filter', 'Price above EMA(200) · max 3 trades / day'],
        ['IF', '<b>RSI(2) &lt; 30</b> AND price above EMA(200) → ENTER LONG'],
        ['Exit', 'RSI(2) &gt; 70 or −1.5% stop'],
        ['Risk', '2,000 USDT fixed · 5× leverage · SL 1.5% / TP 3%'],
      ],
    },
    qaShip: {
      key: 'qaShip', name: 'QA Ship Check 15m', net: 384.2, roi: 3.84, win: 44.4, pf: 1.12,
      trades: 45, dd: 6.1, sharpe: 0.71, avg: 8.54, warning: false,
      diag: ['0.38%', '2', '0', '0'],
      rules: [
        ['Filter', 'Trading hours 09:00–17:00'],
        ['IF', '<b>Bollinger</b> lower band touch AND RSI(14) &lt; 35 → ENTER LONG'],
        ['Exit', 'Middle band touch or −1% stop'],
        ['Risk', '1,500 USDT fixed · 3× leverage · SL 1% / TP 2%'],
      ],
    },
  };

  const state = {
    sessions: SESSIONS,
    status: 'all',
    pair: 'all',
    search: '',
    sort: 'updated',
    view: 'hub',
    replay: null,
    wizardStep: 1,
    wizardMode: 'manual',
    action: null,
    lastRun: null,
    history: [
      { key: 'rsi2', name: 'RSI2', symbol: 'BTCUSDT', tf: '5m', net: 1248.5, roi: 12.49, trades: 174, date: '9 Dec 2026' },
      { key: 'ema', name: 'EMA Momentum 15m', symbol: 'ETHUSDT', tf: '15m', net: 1842, roi: 18.42, trades: 96, date: '8 Dec 2026' },
      { key: 'macd', name: 'MACD Trend Rider · ETH', symbol: 'ETHUSDT', tf: '5m', net: 642.2, roi: 6.42, trades: 62, date: '5 Dec 2026' },
      { key: 'rsiSol', name: 'RSI Mean Reversion · SOL', symbol: 'SOLUSDT', tf: '5m', net: 2140.4, roi: 21.4, trades: 84, date: '28 Nov 2026' },
    ],
    runTimer: null,
    runTimeout: null,
    toastTimer: null,
  };

  const el = {
    hub: document.getElementById('hubView'),
    replay: document.getElementById('replayView'),
    strategy: document.getElementById('strategyView'),
    crumb: document.getElementById('crumb'),
    saveState: document.getElementById('saveState'),
    sumSessions: document.getElementById('sumSessions'),
    sumCompleted: document.getElementById('sumCompleted'),
    sumTrades: document.getElementById('sumTrades'),
    sumPnl: document.getElementById('sumPnl'),
    statusChips: document.getElementById('statusChips'),
    pairFilter: document.getElementById('pairFilter'),
    sessionSearch: document.getElementById('sessionSearch'),
    sortSelect: document.getElementById('sortSelect'),
    sessionGrid: document.getElementById('sessionGrid'),
    sessionEmpty: document.getElementById('sessionEmpty'),
    sessionCount: document.getElementById('sessionCount'),
    clearSessionFilters: document.getElementById('clearSessionFilters'),

    wsTitle: document.getElementById('wsTitle'),
    wsMeta: document.getElementById('wsMeta'),
    wsStatus: document.getElementById('wsStatus'),
    wsSymbol: document.getElementById('wsSymbol'),
    wsTf: document.getElementById('wsTf'),
    wsBalance: document.getElementById('wsBalance'),
    wsEquity: document.getElementById('wsEquity'),
    wsNet: document.getElementById('wsNet'),
    wsRoi: document.getElementById('wsRoi'),
    wsWin: document.getElementById('wsWin'),
    wsTrades: document.getElementById('wsTrades'),
    replayChart: document.getElementById('replayChart'),
    priceLegend: document.getElementById('priceLegend'),
    legendSym: document.getElementById('legendSym'),
    legendO: document.getElementById('legendO'),
    legendH: document.getElementById('legendH'),
    legendL: document.getElementById('legendL'),
    legendC: document.getElementById('legendC'),
    revealedLabel: document.getElementById('revealedLabel'),
    replayDate: document.getElementById('replayDate'),
    playDate: document.getElementById('playDate'),
    playProgress: document.getElementById('playProgress'),
    playRange: document.getElementById('playRange'),
    playBtn: document.getElementById('playBtn'),
    rewindBtn: document.getElementById('rewindBtn'),
    stepBackBtn: document.getElementById('stepBackBtn'),
    stepFwdBtn: document.getElementById('stepFwdBtn'),
    speedGroup: document.getElementById('speedGroup'),
    dockTradeCount: document.getElementById('dockTradeCount'),
    tradeBody: document.getElementById('tradeBody'),
    tradeEmpty: document.getElementById('tradeEmpty'),
    sessionInfo: document.getElementById('sessionInfo'),
    dockCandleInfo: document.getElementById('dockCandleInfo'),
    journalInput: document.getElementById('journalInput'),
    sideToggle: document.getElementById('sideToggle'),
    orderSize: document.getElementById('orderSize'),
    leverageGroup: document.getElementById('leverageGroup'),
    slPct: document.getElementById('slPct'),
    tpPct: document.getElementById('tpPct'),
    orderNotional: document.getElementById('orderNotional'),
    orderMargin: document.getElementById('orderMargin'),
    orderFee: document.getElementById('orderFee'),
    orderMaxLoss: document.getElementById('orderMaxLoss'),
    placeOrder: document.getElementById('placeOrder'),
    openPosition: document.getElementById('openPosition'),
    posSide: document.getElementById('posSide'),
    posPnl: document.getElementById('posPnl'),
    posEntry: document.getElementById('posEntry'),
    posMark: document.getElementById('posMark'),
    posSize: document.getElementById('posSize'),
    posLev: document.getElementById('posLev'),
    closePosition: document.getElementById('closePosition'),

    wizardModal: document.getElementById('wizardModal'),
    wizardStepper: document.getElementById('wizardStepper'),
    wizardBack: document.getElementById('wizardBack'),
    wizardNext: document.getElementById('wizardNext'),
    wizardHint: document.getElementById('wizardHint'),
    wizName: document.getElementById('wizName'),
    wizSymbol: document.getElementById('wizSymbol'),
    wizTf: document.getElementById('wizTf'),
    wizStart: document.getElementById('wizStart'),
    wizBalance: document.getElementById('wizBalance'),
    wizVirtual: document.getElementById('wizVirtual'),
    wizardReview: document.getElementById('wizardReview'),

    actionModal: document.getElementById('actionModal'),
    actionTitle: document.getElementById('actionTitle'),
    actionEyebrow: document.getElementById('actionEyebrow'),
    actionCopy: document.getElementById('actionCopy'),
    actionField: document.getElementById('actionField'),
    actionInput: document.getElementById('actionInput'),
    actionIcon: document.getElementById('actionIcon'),
    actionConfirm: document.getElementById('actionConfirm'),

    resRunning: document.getElementById('resRunning'),
    resBody: document.getElementById('resBody'),
    resName: document.getElementById('resName'),
    resMeta: document.getElementById('resMeta'),
    resStatus: document.getElementById('resStatus'),
    resNet: document.getElementById('resNet'),
    resDd: document.getElementById('resDd'),
    resStats: document.getElementById('resStats'),
    resDiag: document.getElementById('resDiag'),
    resWarning: document.getElementById('resWarning'),
    resRules: document.getElementById('resRules'),
    resTradeBody: document.getElementById('resTradeBody'),
    resTradeCount: document.getElementById('resTradeCount'),
    resOpenBuilder: document.getElementById('resOpenBuilder'),
    equityChart: document.getElementById('equityChart'),
    ddChart: document.getElementById('ddChart'),
    historyList: document.getElementById('historyList'),
    historyCount: document.getElementById('historyCount'),
    runProgressBar: document.getElementById('runProgressBar'),
    runProgressLabel: document.getElementById('runProgressLabel'),
    strategyForm: document.getElementById('strategyForm'),
    btStrategy: document.getElementById('btStrategy'),
    btSymbol: document.getElementById('btSymbol'),
    btTf: document.getElementById('btTf'),
    btStart: document.getElementById('btStart'),
    btEnd: document.getElementById('btEnd'),
    btBalance: document.getElementById('btBalance'),
    btSize: document.getElementById('btSize'),
    btLev: document.getElementById('btLev'),
    toast: document.getElementById('toast'),
  };

  /* ------------------------------------------------------------------------
     Utilities
     ------------------------------------------------------------------------ */
  const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));

  function hash(value) {
    let h = 2166136261;
    for (let i = 0; i < value.length; i += 1) {
      h ^= value.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function random(seed) {
    let a = seed >>> 0;
    return function next() {
      a += 0x6d2b79f5;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function fmtMoney(value, dec = 2) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    return `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec })}`;
  }

  function fmtSigned(value, dec = 2) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    return `${n >= 0 ? '+' : '-'}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec })}`;
  }

  function fmtPct(value, dec = 2) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    return `${n >= 0 ? '+' : ''}${n.toFixed(dec)}%`;
  }

  function fmtPrice(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    if (n >= 1000) return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (n >= 10) return n.toFixed(2);
    if (n >= 1) return n.toFixed(3);
    if (n >= 0.01) return n.toFixed(4);
    return n.toFixed(6);
  }

  function fmtAxisMoney(value) {
    if (Math.abs(value) >= 1000) return `$${(value / 1000).toFixed(1)}k`;
    return `$${value.toFixed(0)}`;
  }

  function fmtDate(value, short = false) {
    const date = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
      ? new Date(`${value}T00:00:00`)
      : new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    return date.toLocaleDateString('en-US', short
      ? { day: 'numeric', month: 'short' }
      : { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function fmtDateTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    return date.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }

  function showToast(message) {
    el.toast.textContent = message;
    el.toast.classList.add('show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => el.toast.classList.remove('show'), 2400);
  }

  function fmtClock(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    return date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
  }

  function tfMs(tf) {
    return (TF_MINUTES[tf] || 15) * 60 * 1000;
  }

  function buildCurve(key, target, count = 40) {
    const rand = random(hash(key));
    const values = [100];
    let value = 100;
    for (let i = 1; i < count; i += 1) {
      const progress = i / (count - 1);
      const wave = Math.sin(progress * Math.PI * (2.4 + rand() * 1.4)) * (0.22 + rand() * 0.5);
      value = Math.max(30, value + (rand() - 0.5) * 1.1 + wave + target / (count - 1));
      values.push(value);
    }
    const offset = 100 + target - values[values.length - 1];
    return values.map((point, index) => point + offset * (index / (count - 1)));
  }

  function maxDrawdown(values) {
    let peak = values[0];
    let worst = 0;
    values.forEach((value) => {
      if (value > peak) peak = value;
      const dd = peak ? ((peak - value) / peak) * 100 : 0;
      if (dd > worst) worst = dd;
    });
    return worst;
  }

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

  function statusMeta(status) {
    if (status === 'completed') return { key: 'completed', label: 'Completed' };
    if (status === 'not-started') return { key: 'not-started', label: 'Not started' };
    return { key: 'in-progress', label: 'In progress' };
  }

  function roiOf(session) {
    return session.startBalance ? (session.net / session.startBalance) * 100 : 0;
  }

  function winRateOf(session) {
    return session.trades ? (session.wins / session.trades) * 100 : null;
  }

  SESSIONS.forEach((session) => {
    session.balance = session.startBalance + session.net;
    session.curve = session.status === 'not-started'
      ? new Array(36).fill(100)
      : buildCurve(session.id, roiOf(session), 36);
  });

  /* ------------------------------------------------------------------------
     Session generation
     ------------------------------------------------------------------------ */
  function buildCandles(session) {
    const meta = SYMBOLS[session.symbol] || { price: 100, vol: 0.004 };
    const rand = random(hash(`${session.id}|${session.tf}`));
    const count = CANDLE_COUNT;
    const vol = meta.vol;
    const drift = (session.net >= 0 ? 1 : -1) * 0.00008;
    const step = tfMs(session.tf);
    const start = new Date(`${session.startDate}T00:00:00`).getTime();
    let close = meta.price * (0.9 + rand() * 0.2);
    const candles = [];
    for (let i = 0; i < count; i += 1) {
      const shock = (rand() + rand() + rand() - 1.5) * vol;
      const open = close;
      close = Math.max(open * (1 + shock + drift), 1e-9);
      const wick = Math.abs(shock) * 0.9 + vol * rand();
      candles.push({
        t: start + i * step,
        o: open,
        h: Math.max(open, close) * (1 + wick * rand()),
        l: Math.min(open, close) * (1 - wick * rand()),
        c: close,
        v: 500000 + rand() * 1500000,
      });
    }
    const scale = meta.price / candles[candles.length - 1].c;
    candles.forEach((candle) => {
      candle.o *= scale; candle.h *= scale; candle.l *= scale; candle.c *= scale;
    });
    return candles;
  }

  function buildSessionTrades(session, candles, cursor) {
    const count = session.trades || 0;
    if (!count) return [];
    const wins = clamp(session.wins || 0, 0, count);
    const rand = random(hash(`${session.id}|trades`));
    const gross = [];
    for (let i = 0; i < wins; i += 1) gross.push(session.startBalance * (0.0006 + rand() * 0.003));
    for (let i = 0; i < count - wins; i += 1) gross.push(-session.startBalance * (0.0004 + rand() * 0.002));
    const sum = gross.reduce((acc, value) => acc + value, 0) || 1;
    const scale = session.net / sum;
    const pnls = gross.map((value) => value * scale);
    const limit = clamp(cursor || candles.length, 2, candles.length);
    const trades = pnls.map((pnl, index) => {
      const side = rand() > 0.5 ? 'long' : 'short';
      const candleIndex = clamp(Math.round(((index + 1) / (count + 1)) * (limit - 1)), 0, limit - 1);
      const candle = candles[candleIndex];
      const entry = candle.c;
      const notional = clamp(Math.abs(pnl) / (0.002 + rand() * 0.012), 1000, 25000);
      const move = pnl / notional;
      return {
        time: candle.t,
        side,
        entry,
        exit: entry * (1 + (side === 'long' ? move : -move)),
        size: notional,
        pnl,
        r: pnl / Math.max(1, session.startBalance * 0.01),
        reason: pnl > 0
          ? (rand() > 0.5 ? 'Take profit' : 'Manual close')
          : (rand() > 0.45 ? 'Stop loss' : 'Manual close'),
      };
    });
    return trades.sort((a, b) => b.time - a.time);
  }

  function buildSampleTrades(preset, symbol, startDate) {
    const rand = random(hash(`${preset.key}|result|${symbol}`));
    const base = (SYMBOLS[symbol] || { price: 100 }).price;
    const step = 15 * 60 * 1000;
    const start = new Date(startDate).getTime();
    return Array.from({ length: 8 }, (_, index) => {
      const side = rand() > 0.45 ? 'long' : 'short';
      const entry = base * (0.97 + rand() * 0.07);
      const win = rand() > 0.38;
      const move = (win ? 1 : -1) * (0.0015 + rand() * 0.008);
      return {
        time: start + index * 31 * step,
        side,
        entry,
        exit: entry * (1 + (side === 'long' ? move : -move)),
        pnl: (win ? 1 : -1) * (40 + rand() * 260) * (preset.trades > 100 ? 2 : 1),
        reason: win ? (rand() > 0.45 ? 'Take profit' : 'Exit rule') : (rand() > 0.5 ? 'Stop loss' : 'Exit rule'),
      };
    });
  }

  /* ------------------------------------------------------------------------
     Hub
     ------------------------------------------------------------------------ */
  function visibleSessions() {
    const query = state.search.trim().toLowerCase();
    const list = state.sessions.filter((session) => {
      if (state.status !== 'all' && session.status !== state.status) return false;
      if (state.pair !== 'all' && session.symbol !== state.pair) return false;
      if (query && !`${session.name} ${session.symbol}`.toLowerCase().includes(query)) return false;
      return true;
    });
    const sorted = list.slice();
    switch (state.sort) {
      case 'created': sorted.sort((a, b) => new Date(b.created) - new Date(a.created)); break;
      case 'best': sorted.sort((a, b) => b.net - a.net); break;
      case 'worst': sorted.sort((a, b) => a.net - b.net); break;
      default: sorted.sort((a, b) => new Date(b.updated) - new Date(a.updated)); break;
    }
    return sorted;
  }

  function renderSummary() {
    const completed = state.sessions.filter((session) => session.status === 'completed').length;
    const trades = state.sessions.reduce((sum, session) => sum + (session.trades || 0), 0);
    const pnl = state.sessions.reduce((sum, session) => sum + (session.net || 0), 0);
    el.sumSessions.textContent = state.sessions.length;
    el.sumCompleted.textContent = completed;
    el.sumTrades.textContent = trades.toLocaleString('en-US');
    el.sumPnl.textContent = fmtSigned(pnl);
    el.sumPnl.className = pnl >= 0 ? 'up' : 'down';
  }

  function renderChips() {
    const statuses = [
      { id: 'all', label: 'All sessions' },
      { id: 'in-progress', label: 'In progress' },
      { id: 'completed', label: 'Completed' },
      { id: 'not-started', label: 'Not started' },
    ];
    el.statusChips.innerHTML = statuses.map((status) => {
      const count = status.id === 'all'
        ? state.sessions.length
        : state.sessions.filter((session) => session.status === status.id).length;
      return `<button class="btk-chip${state.status === status.id ? ' active' : ''}" type="button" data-status="${status.id}">${status.label}<b>${count}</b></button>`;
    }).join('');
  }

  function renderPairOptions() {
    const pairs = Array.from(new Set(state.sessions.map((session) => session.symbol))).sort();
    if (!pairs.includes(state.pair)) state.pair = 'all';
    el.pairFilter.innerHTML = `<option value="all">All pairs</option>${pairs.map((pair) => `<option value="${pair}"${state.pair === pair ? ' selected' : ''}>${pair}</option>`).join('')}`;
  }

  function sessionCard(session, index) {
    const status = statusMeta(session.status);
    const win = winRateOf(session);
    const roi = roiOf(session);
    return `<article class="btk-session-card" data-id="${session.id}" style="--i:${index}">
      <button class="btk-session-main" type="button" data-open="${session.id}">
        <div class="btk-card-topline">
          <span class="btk-mode-pill"><i class="fa-solid fa-hand-pointer" aria-hidden="true"></i> Manual replay</span>
          <span class="btk-status-pill ${status.key}"><i class="fa-solid fa-circle" aria-hidden="true"></i> ${status.label}</span>
        </div>
        <h3>${session.name}</h3>
        <div class="btk-card-market"><strong>${session.symbol}</strong><span>·</span><span>Binance</span><span>·</span><span>${session.tf}</span></div>
        <div class="btk-card-details">
          <div class="btk-card-detail"><span>Historical from</span><b>${fmtDate(session.startDate)}</b></div>
          <div class="btk-card-detail"><span>Balance · virtual</span><b>${fmtMoney(session.balance)}</b></div>
          <div class="btk-card-detail"><span>Net P&amp;L · ${session.trades || 0} trades</span><b class="${session.net > 0 ? 'up' : session.net < 0 ? 'down' : 'dim'}">${session.net === 0 ? fmtMoney(0) : fmtSigned(session.net)} USDT</b></div>
          <div class="btk-card-detail"><span>ROI · win rate</span><b class="${roi > 0 ? 'up' : roi < 0 ? 'down' : 'dim'}">${roi >= 0 ? '+' : ''}${roi.toFixed(2)}% <span class="dim">· ${win == null ? '—' : `${win.toFixed(0)}%`}</span></b></div>
        </div>
      </button>
      <div class="btk-card-chart"><canvas data-chart="${session.id}"></canvas></div>
      <div class="btk-session-foot">
        <span>Updated ${fmtDate(session.updated, true)}</span>
        <div class="btk-session-actions">
          <button type="button" data-act="open" data-id="${session.id}" title="Continue session"><i class="fa-solid fa-play" aria-hidden="true"></i></button>
          <button type="button" data-act="rename" data-id="${session.id}" title="Rename"><i class="fa-solid fa-pen" aria-hidden="true"></i></button>
          <button type="button" data-act="duplicate" data-id="${session.id}" title="Duplicate"><i class="fa-regular fa-copy" aria-hidden="true"></i></button>
          <button type="button" class="danger" data-act="delete" data-id="${session.id}" title="Delete"><i class="fa-regular fa-trash-can" aria-hidden="true"></i></button>
        </div>
      </div>
    </article>`;
  }

  function renderSessions() {
    const list = visibleSessions();
    el.sessionGrid.innerHTML = list.map((session, index) => sessionCard(session, index)).join('');
    el.sessionEmpty.hidden = list.length > 0;
    el.sessionGrid.style.display = list.length ? '' : 'none';
    el.sessionCount.textContent = list.length === state.sessions.length
      ? `${state.sessions.length} session${state.sessions.length === 1 ? '' : 's'}`
      : `${list.length} of ${state.sessions.length} sessions`;
    el.statusChips.querySelectorAll('.btk-chip').forEach((chip) => chip.classList.toggle('active', chip.dataset.status === state.status));
    requestAnimationFrame(() => {
      list.forEach((session) => {
        const card = el.sessionGrid.querySelector(`.btk-session-card[data-id="${session.id}"]`);
        if (card) drawMini(card.querySelector('canvas'), session.curve, session.net, session.status === 'not-started');
      });
    });
  }

  function renderHub() {
    renderSummary();
    renderChips();
    renderPairOptions();
    renderSessions();
  }

  /* ------------------------------------------------------------------------
     Mini equity curve
     ------------------------------------------------------------------------ */
  function drawMini(canvas, values, net, dim) {
    if (!canvas || !values || values.length < 2) return;
    const rect = canvas.getBoundingClientRect();
    const width = Math.floor(rect.width);
    const height = Math.floor(rect.height);
    if (width < 4 || height < 4) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    let min = Math.min(...values);
    let max = Math.max(...values);
    if (max === min) { max += 1; min -= 1; }
    const pad = 7;
    const x = (index) => pad + (index / (values.length - 1)) * (width - pad * 2);
    const y = (value) => pad + (1 - (value - min) / (max - min)) * (height - pad * 2);
    const positive = net >= 0;
    const color = dim ? '#8d98ab' : positive ? '#22c585' : '#f4495f';
    const rgb = dim ? '91,102,120' : positive ? '34,197,133' : '244,73,95';

    ctx.setLineDash([3, 4]);
    ctx.strokeStyle = 'rgba(255,255,255,0.1)';
    ctx.beginPath();
    ctx.moveTo(pad, y(values[0]));
    ctx.lineTo(width - pad, y(values[0]));
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.beginPath();
    values.forEach((value, index) => {
      if (index) ctx.lineTo(x(index), y(value));
      else ctx.moveTo(x(index), y(value));
    });
    ctx.lineTo(x(values.length - 1), height - pad);
    ctx.lineTo(x(0), height - pad);
    ctx.closePath();
    const gradient = ctx.createLinearGradient(0, pad, 0, height - pad);
    gradient.addColorStop(0, `rgba(${rgb},0.2)`);
    gradient.addColorStop(1, `rgba(${rgb},0)`);
    ctx.fillStyle = gradient;
    ctx.fill();

    ctx.beginPath();
    values.forEach((value, index) => {
      if (index) ctx.lineTo(x(index), y(value));
      else ctx.moveTo(x(index), y(value));
    });
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.35;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }

  /* ------------------------------------------------------------------------
     View switching
     ------------------------------------------------------------------------ */
  function showView(view) {
    state.view = view;
    el.hub.hidden = view !== 'hub';
    el.replay.hidden = view !== 'replay';
    el.strategy.hidden = view !== 'strategy';
    el.crumb.textContent = view === 'hub' ? 'Backtesting' : view === 'replay' ? 'Replay workspace' : 'Strategy backtest';
    window.scrollTo({ top: 0, behavior: 'instant' });
    if (view === 'hub') renderHub();
    if (view === 'strategy' && state.lastRun) {
      requestAnimationFrame(() => {
        const preset = STRATEGY_PRESETS[state.lastRun.key] || STRATEGY_PRESETS.rsi2;
        drawStrategyPerformance(state.lastRun, preset);
      });
    }
  }

  /* ------------------------------------------------------------------------
     Create wizard
     ------------------------------------------------------------------------ */
  function populateSelects() {
    const symbolOptions = Object.keys(SYMBOLS).map((symbol) => `<option value="${symbol}">${symbol}</option>`).join('');
    const tfOptions = TIMEFRAMES.map((tf) => `<option value="${tf}"${tf === '15m' ? ' selected' : ''}>${tf}</option>`).join('');
    el.wizSymbol.innerHTML = symbolOptions;
    el.wizTf.innerHTML = tfOptions;
    el.btSymbol.innerHTML = symbolOptions;
    el.btTf.innerHTML = tfOptions;
    el.btStrategy.innerHTML = Object.values(STRATEGY_PRESETS).map((preset, index) => `<option value="${preset.key}"${index === 0 ? ' selected' : ''}>${preset.name}</option>`).join('');
  }

  function setWizardStep(step) {
    state.wizardStep = step;
    document.querySelectorAll('.btk-wizard-step').forEach((panel) => panel.classList.toggle('active', Number(panel.dataset.step) === step));
    el.wizardStepper.querySelectorAll('span').forEach((item, index) => {
      item.classList.toggle('active', index + 1 === step);
      item.classList.toggle('done', index + 1 < step);
    });
    el.wizardBack.hidden = step === 1;
    el.wizardNext.innerHTML = step === 3
      ? '<i class="fa-solid fa-check" aria-hidden="true"></i> Create session'
      : 'Continue <i class="fa-solid fa-arrow-right" aria-hidden="true"></i>';
    el.wizardHint.innerHTML = step === 3
      ? '<i class="fa-solid fa-shield-halved" aria-hidden="true"></i> Paper trading by default'
      : '<i class="fa-solid fa-circle-info" aria-hidden="true"></i> Virtual funds only';
    if (step === 3) renderWizardReview();
  }

  function renderWizardReview() {
    const base = el.wizSymbol.value.replace('USDT', '');
    const rows = [
      ['Session', el.wizName.value.trim() || `${base} ${el.wizTf.value} practice`],
      ['Mode', 'Manual replay'],
      ['Market', `${el.wizSymbol.value} · Binance USDT-M`],
      ['Timeframe', el.wizTf.value],
      ['Historical from', fmtDate(el.wizStart.value)],
      ['Start balance', fmtMoney(Number(el.wizBalance.value) || 0)],
    ];
    el.wizardReview.innerHTML = rows.map(([label, value]) => `<div class="btk-review-row"><span>${label}</span><strong>${value}</strong></div>`).join('');
  }

  function openWizard() {
    el.wizName.value = '';
    el.wizSymbol.value = 'BTCUSDT';
    el.wizTf.value = '15m';
    el.wizStart.value = '2026-10-01';
    el.wizBalance.value = '10000';
    el.wizVirtual.checked = true;
    setWizardStep(1);
    document.body.classList.add('modal-open');
    el.wizardModal.classList.add('open');
    setTimeout(() => el.wizName.focus(), 80);
  }

  function closeWizard() {
    el.wizardModal.classList.remove('open');
    document.body.classList.remove('modal-open');
  }

  function createSessionFromWizard() {
    if (!el.wizVirtual.checked) {
      showToast('Confirm the session uses virtual funds only');
      return;
    }
    const symbol = el.wizSymbol.value;
    const tf = el.wizTf.value;
    const startBalance = Number(el.wizBalance.value) || 0;
    if (startBalance < 100) {
      showToast('Start balance must be at least $100');
      return;
    }
    const base = symbol.replace('USDT', '');
    const name = el.wizName.value.trim() || `${base} ${tf} practice`;
    const session = {
      id: `session-${Date.now()}`,
      name,
      symbol,
      tf,
      status: 'not-started',
      startDate: el.wizStart.value,
      startBalance,
      net: 0,
      balance: startBalance,
      trades: 0,
      wins: 0,
      created: new Date().toISOString(),
      updated: new Date().toISOString(),
      curve: new Array(36).fill(100),
    };
    state.sessions.unshift(session);
    closeWizard();
    renderHub();
    showToast(`Session “${name}” created`);
    markSaved();
  }

  /* ------------------------------------------------------------------------
     Session actions
     ------------------------------------------------------------------------ */
  function findSession(id) {
    return state.sessions.find((session) => session.id === id);
  }

  function openAction(kind, id) {
    const session = findSession(id);
    if (!session) return;
    state.action = { kind, session };
    const rename = kind === 'rename';
    el.actionEyebrow.textContent = rename ? 'SESSION' : 'DESTRUCTIVE ACTION';
    el.actionTitle.textContent = rename ? 'Rename session' : 'Delete session?';
    el.actionCopy.textContent = rename
      ? 'Choose a clear name for this replay.'
      : `Delete “${session.name}”? This removes its replay progress and simulated trades from your account.`;
    el.actionField.hidden = !rename;
    el.actionInput.value = rename ? session.name : '';
    el.actionIcon.className = `modal-icon ${rename ? 'tone-blue' : 'tone-amber'}`;
    el.actionIcon.innerHTML = `<i class="fa-solid ${rename ? 'fa-pen' : 'fa-trash-can'}" aria-hidden="true"></i>`;
    el.actionConfirm.textContent = rename ? 'Save name' : 'Delete session';
    el.actionConfirm.className = `btn ${rename ? 'primary' : 'danger'}`;
    document.body.classList.add('modal-open');
    el.actionModal.classList.add('open');
    if (rename) setTimeout(() => el.actionInput.focus(), 80);
  }

  function closeAction() {
    state.action = null;
    el.actionModal.classList.remove('open');
    document.body.classList.remove('modal-open');
  }

  function confirmAction() {
    if (!state.action) return;
    const { kind, session } = state.action;
    if (kind === 'rename') {
      const name = el.actionInput.value.trim();
      if (!name) { showToast('A session name is required'); return; }
      session.name = name;
      session.updated = new Date().toISOString();
      showToast('Session renamed');
      markSaved();
    } else {
      state.sessions = state.sessions.filter((item) => item.id !== session.id);
      showToast('Session deleted');
      markSaved();
    }
    closeAction();
    renderHub();
  }

  function duplicateSession(id) {
    const session = findSession(id);
    if (!session) return;
    const copy = {
      ...session,
      id: `${session.id}-copy-${Date.now()}`,
      name: `${session.name} (copy)`,
      status: 'not-started',
      net: 0,
      balance: session.startBalance,
      trades: 0,
      wins: 0,
      created: new Date().toISOString(),
      updated: new Date().toISOString(),
      curve: new Array(36).fill(100),
    };
    state.sessions.unshift(copy);
    renderHub();
    showToast('Session duplicated');
    markSaved();
  }

  function markSaved() {
    el.saveState.classList.remove('saving');
    void el.saveState.offsetWidth;
    el.saveState.classList.add('saving');
    el.saveState.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i> Saving…';
    setTimeout(() => {
      el.saveState.classList.remove('saving');
      el.saveState.innerHTML = '<i class="fa-solid fa-circle-check"></i> All changes saved';
    }, 650);
  }

  /* ------------------------------------------------------------------------
     Replay
     ------------------------------------------------------------------------ */
  function currentCandle() {
    if (!state.replay) return null;
    return state.replay.candles[Math.max(0, state.replay.cursor - 1)] || null;
  }

  function currentPrice() {
    const candle = currentCandle();
    return candle ? candle.c : 0;
  }

  function openReplay(id) {
    const session = findSession(id);
    if (!session) return;
    const wasNew = session.status === 'not-started';
    if (wasNew) session.status = 'in-progress';

    const candles = buildCandles(session);
    const closes = candles.map((candle) => candle.c);
    const ema = emaSeries(closes, 50);
    const cursor = session.status === 'completed'
      ? candles.length
      : wasNew
        ? INITIAL_REVEAL
        : Math.max(INITIAL_REVEAL, Math.min(150, candles.length - 30));
    const trades = buildSessionTrades(session, candles, cursor);
    const balance = trades.length ? session.startBalance + trades.reduce((sum, trade) => sum + trade.pnl, 0) : session.balance;

    state.replay = {
      session,
      candles,
      ema,
      trades,
      balance,
      startBalance: session.startBalance,
      cursor,
      speed: 1,
      playing: false,
      timer: null,
      position: null,
      completed: session.status === 'completed',
      hoverIndex: null,
      side: 'long',
      leverage: 5,
      initialCursor: INITIAL_REVEAL,
    };

    el.journalInput.value = '';
    el.wsTitle.textContent = session.name;
    el.wsSymbol.textContent = session.symbol;
    el.wsTf.textContent = session.tf;
    el.legendSym.textContent = `${session.symbol} · ${session.tf}`;
    updateStatusPill();
    renderReplayStats();
    renderTrades();
    renderSessionInfo();
    renderPosition();
    updateOrderSummary();
    renderPlaybar();
    showView('replay');
    requestAnimationFrame(drawReplayChart);
    showToast(session.status === 'completed' ? 'Reviewing completed replay' : 'Replay loaded — press play');
  }

  function updateStatusPill() {
    const replay = state.replay;
    if (!replay) return;
    const key = replay.completed ? 'completed' : 'in-progress';
    el.wsStatus.className = `btk-status-pill ${key}`;
    el.wsStatus.innerHTML = `<i class="fa-solid fa-circle" aria-hidden="true"></i> ${replay.completed ? 'Completed' : 'In progress'}`;
    el.wsMeta.textContent = `${replay.session.symbol} · Binance · ${replay.session.tf} · Historical from ${fmtDate(replay.session.startDate)}`;
  }

  function positionsPnl() {
    const replay = state.replay;
    if (!replay || !replay.position) return 0;
    const mark = currentPrice();
    const position = replay.position;
    return (mark - position.entry) * position.qty * (position.side === 'long' ? 1 : -1);
  }

  function replayMetrics() {
    const replay = state.replay;
    const openPnl = positionsPnl();
    const equity = replay.balance + openPnl;
    const net = equity - replay.startBalance;
    const wins = replay.trades.filter((trade) => trade.pnl > 0).length;
    const winRate = replay.trades.length ? (wins / replay.trades.length) * 100 : null;
    return { openPnl, equity, net, roi: replay.startBalance ? (net / replay.startBalance) * 100 : 0, wins, winRate };
  }

  function renderReplayStats() {
    const metrics = replayMetrics();
    el.wsBalance.textContent = fmtMoney(state.replay.balance);
    el.wsEquity.textContent = fmtMoney(metrics.equity);
    el.wsNet.textContent = fmtSigned(metrics.net);
    el.wsNet.className = metrics.net > 0 ? 'up' : metrics.net < 0 ? 'down' : '';
    el.wsRoi.textContent = fmtPct(metrics.roi);
    el.wsRoi.className = metrics.roi > 0 ? 'up' : metrics.roi < 0 ? 'down' : '';
    el.wsWin.textContent = metrics.winRate == null ? '—' : `${metrics.winRate.toFixed(1)}%`;
    el.wsTrades.textContent = state.replay.trades.length;
    el.dockTradeCount.textContent = state.replay.trades.length;
  }

  function renderPlaybar() {
    const replay = state.replay;
    const cursor = replay.cursor;
    const total = replay.candles.length;
    const candle = currentCandle();
    el.playDate.textContent = candle ? fmtDateTime(candle.t) : '—';
    el.replayDate.textContent = candle ? fmtDateTime(candle.t) : '—';
    el.playProgress.textContent = `${cursor} / ${total} candles`;
    el.revealedLabel.innerHTML = `<i class="fa-solid fa-eye" aria-hidden="true"></i> ${cursor} of ${total} candles revealed`;
    el.dockCandleInfo.textContent = `${replay.session.tf} · ${candle ? fmtClock(candle.t) : '—'}`;
    el.playRange.min = String(replay.initialCursor);
    el.playRange.max = String(total);
    el.playRange.value = String(cursor);
    el.playBtn.innerHTML = `<i class="fa-solid fa-${replay.playing ? 'pause' : 'play'}" aria-hidden="true"></i>`;
    el.playBtn.title = replay.playing ? 'Pause' : 'Play';
    el.playBtn.disabled = replay.completed;
    el.rewindBtn.disabled = cursor <= replay.initialCursor;
    el.stepBackBtn.disabled = cursor <= replay.initialCursor;
    el.stepFwdBtn.disabled = cursor >= total || replay.completed;
  }

  function renderTrades() {
    const trades = state.replay.trades;
    el.tradeBody.innerHTML = trades.map((trade) => {
      const positive = trade.pnl >= 0;
      return `<tr>
        <td>${fmtDateTime(trade.time)}</td>
        <td class="${trade.side}">${trade.side === 'long' ? 'LONG' : 'SHORT'}</td>
        <td>${fmtPrice(trade.entry)}</td>
        <td>${fmtPrice(trade.exit)}</td>
        <td>${fmtMoney(trade.size, 0)}</td>
        <td class="${positive ? 'up' : 'down'}">${fmtSigned(trade.pnl)}</td>
        <td>${Number.isFinite(trade.r) ? `${trade.r >= 0 ? '+' : ''}${trade.r.toFixed(2)}` : '—'}</td>
        <td>${trade.reason || 'Manual'}</td>
      </tr>`;
    }).join('');
    el.tradeEmpty.hidden = trades.length > 0;
    el.dockTradeCount.textContent = trades.length;
  }

  function renderSessionInfo() {
    const replay = state.replay;
    const session = replay.session;
    const rows = [
      ['Mode', 'Manual replay'],
      ['Market', 'Binance USDT-M'],
      ['Timeframe', session.tf],
      ['Historical from', fmtDate(session.startDate)],
      ['Start balance', fmtMoney(session.startBalance)],
      ['Current balance', fmtMoney(replay.balance)],
      ['Candles revealed', `${replay.cursor} / ${replay.candles.length}`],
      ['Status', replay.completed ? 'Completed' : 'In progress'],
    ];
    el.sessionInfo.innerHTML = rows.map(([label, value]) => `<div class="btk-info-cell"><span>${label}</span><b>${value}</b></div>`).join('');
  }

  function renderPosition() {
    const replay = state.replay;
    const position = replay.position;
    if (!position) {
      el.openPosition.hidden = true;
      el.placeOrder.hidden = false;
      el.placeOrder.disabled = replay.completed;
      el.placeOrder.innerHTML = replay.completed
        ? '<i class="fa-solid fa-flag-checkered" aria-hidden="true"></i> Replay complete — reset to trade'
        : `<i class="fa-solid fa-arrow-trend-${replay.side === 'long' ? 'up' : 'down'}" aria-hidden="true"></i> ${replay.side === 'long' ? 'Long' : 'Short'} ${replay.session.symbol}`;
      el.placeOrder.className = `btk-order-btn${replay.side === 'short' ? ' short' : ''}`;
      return;
    }
    const mark = currentPrice();
    const pnl = positionsPnl();
    el.openPosition.hidden = false;
    el.placeOrder.hidden = true;
    el.posSide.textContent = `${position.side === 'long' ? 'Long' : 'Short'} ${replay.session.symbol}`;
    el.posPnl.textContent = fmtSigned(pnl);
    el.posPnl.className = pnl > 0 ? 'up' : pnl < 0 ? 'down' : '';
    el.posEntry.textContent = fmtPrice(position.entry);
    el.posMark.textContent = fmtPrice(mark);
    el.posSize.textContent = fmtMoney(position.notional, 0);
    el.posLev.textContent = `${position.leverage}×`;
  }

  function updateOrderSummary() {
    const replay = state.replay;
    if (!replay) return;
    const size = Math.max(0, Number(el.orderSize.value) || 0);
    const notional = size * replay.leverage;
    const fee = notional * 0.0004;
    const sl = Math.max(0, Number(el.slPct.value) || 0);
    el.orderNotional.textContent = fmtMoney(notional);
    el.orderMargin.textContent = fmtMoney(size);
    el.orderFee.textContent = fmtMoney(fee);
    el.orderMaxLoss.textContent = sl ? fmtMoney(size * (sl / 100)) : fmtMoney(size);
  }

  function updateReplayUI() {
    renderReplayStats();
    renderPlaybar();
    renderSessionInfo();
    renderPosition();
    drawReplayChart();
  }

  function setCursor(next) {
    const replay = state.replay;
    if (!replay) return;
    replay.hoverIndex = null;
    replay.cursor = clamp(next, replay.initialCursor, replay.candles.length);
    if (replay.cursor >= replay.candles.length && !replay.completed) {
      replay.completed = true;
      replay.session.status = 'completed';
      updateStatusPill();
      renderPosition();
      showToast('Replay complete — review your trades');
    }
    updateReplayUI();
    updateLegend(currentCandle());
  }

  function advance(count) {
    const replay = state.replay;
    if (!replay) return;
    const from = replay.cursor;
    const to = Math.min(replay.candles.length, from + count);
    for (let index = from; index < to; index += 1) {
      const candle = replay.candles[index];
      if (!replay.position) break;
      const position = replay.position;
      if (position.side === 'long') {
        if (position.slPrice && candle.l <= position.slPrice) { closePosition(position.slPrice, 'Stop loss', candle.t); break; }
        if (position.tpPrice && candle.h >= position.tpPrice) { closePosition(position.tpPrice, 'Take profit', candle.t); break; }
      } else {
        if (position.slPrice && candle.h >= position.slPrice) { closePosition(position.slPrice, 'Stop loss', candle.t); break; }
        if (position.tpPrice && candle.l <= position.tpPrice) { closePosition(position.tpPrice, 'Take profit', candle.t); break; }
      }
    }
    replay.cursor = to;
    replay.hoverIndex = null;
    updateReplayUI();
    updateLegend(currentCandle());
    if (replay.cursor >= replay.candles.length) {
      stopPlayback();
      completeReplay();
    }
  }

  function startPlayback() {
    const replay = state.replay;
    if (!replay || replay.playing || replay.completed) return;
    if (replay.cursor >= replay.candles.length) {
      showToast('Replay is already at the end');
      return;
    }
    replay.playing = true;
    renderPlaybar();
    replay.timer = setInterval(() => {
      if (!state.replay || !state.replay.playing) return;
      advance(state.replay.speed);
    }, 720);
  }

  function stopPlayback() {
    const replay = state.replay;
    if (!replay) return;
    if (replay.timer) clearInterval(replay.timer);
    replay.timer = null;
    replay.playing = false;
    renderPlaybar();
  }

  function completeReplay() {
    const replay = state.replay;
    if (!replay || replay.completed) return;
    replay.completed = true;
    replay.session.status = 'completed';
    updateStatusPill();
    renderPlaybar();
    renderPosition();
    showToast('Replay complete — review your trades');
  }

  function resetReplay() {
    const replay = state.replay;
    if (!replay) return;
    stopPlayback();
    replay.cursor = replay.initialCursor;
    replay.balance = replay.startBalance;
    replay.trades = [];
    replay.position = null;
    replay.completed = false;
    replay.session.status = 'in-progress';
    el.journalInput.value = '';
    updateStatusPill();
    renderTrades();
    updateReplayUI();
    updateLegend(currentCandle());
    showToast('Replay reset to the start');
  }

  function persistReplay() {
    const replay = state.replay;
    if (!replay) return;
    if (replay.position) closePosition(currentPrice(), 'Session ended', currentCandle()?.t);
    const session = replay.session;
    const metrics = replayMetrics();
    session.balance = replay.balance;
    session.net = replay.balance - replay.startBalance;
    session.trades = replay.trades.length;
    session.wins = replay.trades.filter((trade) => trade.pnl > 0).length;
    session.updated = new Date().toISOString();
    session.status = replay.completed ? 'completed' : 'in-progress';
    session.curve = session.status === 'not-started'
      ? new Array(36).fill(100)
      : buildCurve(`${session.id}-${Math.round(session.net)}`, session.startBalance ? (session.net / session.startBalance) * 100 : 0, 36);
    markSaved();
  }

  function backToHub() {
    stopPlayback();
    persistReplay();
    state.replay = null;
    showView('hub');
    showToast('Replay progress saved');
  }

  function endSession() {
    const replay = state.replay;
    if (!replay) return;
    stopPlayback();
    replay.cursor = replay.candles.length;
    completeReplay();
    persistReplay();
    state.replay = null;
    showView('hub');
    showToast('Session completed');
  }

  function changeSide(side) {
    if (!state.replay) return;
    state.replay.side = side;
    el.sideToggle.querySelectorAll('button').forEach((button) => {
      button.classList.toggle('active', button.dataset.side === side);
      button.classList.toggle('long', button.dataset.side === 'long' && button.classList.contains('active'));
      button.classList.toggle('short', button.dataset.side === 'short' && button.classList.contains('active'));
    });
    renderPosition();
  }

  function placeOrder() {
    const replay = state.replay;
    if (!replay || replay.position || replay.completed) {
      if (replay && replay.completed) showToast('Reset the replay to keep trading');
      return;
    }
    const size = Math.max(10, Number(el.orderSize.value) || 0);
    const leverage = replay.leverage;
    const entry = currentPrice();
    if (!entry) return;
    const notional = size * leverage;
    const qty = notional / entry;
    const slPct = Math.max(0, Number(el.slPct.value) || 0);
    const tpPct = Math.max(0, Number(el.tpPct.value) || 0);
    const direction = replay.side === 'long' ? 1 : -1;
    replay.position = {
      side: replay.side,
      entry,
      qty,
      size,
      notional,
      leverage,
      slPrice: slPct ? entry * (1 - direction * slPct / 100) : null,
      tpPrice: tpPct ? entry * (1 + direction * tpPct / 100) : null,
      openedAt: currentCandle()?.t || Date.now(),
    };
    renderPosition();
    drawReplayChart();
    showToast(`Paper ${replay.side} opened at ${fmtPrice(entry)}`);
  }

  function closePosition(price, reason, time) {
    const replay = state.replay;
    if (!replay || !replay.position) return;
    const position = replay.position;
    const exit = Number(price) || currentPrice();
    const direction = position.side === 'long' ? 1 : -1;
    const gross = (exit - position.entry) * position.qty * direction;
    const fee = position.notional * 0.0008;
    const pnl = gross - fee;
    replay.balance += pnl;
    replay.trades.unshift({
      time: time || currentCandle()?.t || Date.now(),
      side: position.side,
      entry: position.entry,
      exit,
      size: position.notional,
      pnl,
      r: pnl / Math.max(1, position.size * 0.02),
      reason: reason || 'Manual close',
    });
    replay.position = null;
    renderTrades();
    renderPosition();
    renderReplayStats();
    drawReplayChart();
    showToast(`${reason || 'Position closed'} · ${fmtSigned(pnl)}`);
  }

  function renderReplayChart() {
    drawReplayChart();
  }

  /* ------------------------------------------------------------------------
     Replay canvas
     ------------------------------------------------------------------------ */
  function drawReplayChart() {
    const replay = state.replay;
    const canvas = el.replayChart;
    if (!replay || !canvas || el.replay.hidden) return;
    const rect = canvas.getBoundingClientRect();
    const width = Math.floor(rect.width);
    const height = Math.floor(rect.height);
    if (width < 20 || height < 40) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const end = replay.cursor;
    const start = Math.max(0, end - 120);
    const candles = replay.candles.slice(start, end);
    const ema = replay.ema.slice(start, end);
    if (!candles.length) return;

    const pad = { l: 8, r: 58, t: 13, b: 18 };
    const volH = 42;
    const gap = 6;
    const plotW = width - pad.l - pad.r;
    const plotH = height - pad.t - pad.b - volH - gap;
    if (plotW < 20 || plotH < 20) return;

    let min = Infinity;
    let max = -Infinity;
    candles.forEach((candle) => { min = Math.min(min, candle.l); max = Math.max(max, candle.h); });
    const range = max - min || 1;
    min -= range * 0.06;
    max += range * 0.06;
    const step = plotW / candles.length;
    const x = (index) => pad.l + step * (index + 0.5);
    const y = (value) => pad.t + (1 - (value - min) / (max - min)) * plotH;
    replay.geometry = { pad, plotW, plotH, step, start, end, count: candles.length };

    ctx.strokeStyle = 'rgba(255,255,255,0.045)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 4]);
    for (let i = 0; i <= 3; i += 1) {
      const gy = pad.t + (plotH / 3) * i;
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + plotW, gy);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    ctx.fillStyle = 'rgba(150,161,180,0.72)';
    ctx.font = '500 9.5px "IBM Plex Mono", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= 3; i += 1) {
      const value = max - (max - min) * (i / 3);
      ctx.fillText(fmtPrice(value), pad.l + plotW + 7, pad.t + (plotH / 3) * i);
    }

    const bodyW = Math.max(1, Math.min(6, step * 0.62));
    candles.forEach((candle, index) => {
      const cx = x(index);
      const color = candle.c >= candle.o ? '#22c585' : '#f4495f';
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1, Math.min(2, step * 0.14));
      ctx.beginPath();
      ctx.moveTo(cx, y(candle.h));
      ctx.lineTo(cx, y(candle.l));
      ctx.stroke();
      const openY = y(candle.o);
      const closeY = y(candle.c);
      ctx.fillStyle = color;
      ctx.fillRect(cx - bodyW / 2, Math.min(openY, closeY), bodyW, Math.max(1, Math.abs(closeY - openY)));
    });

    ctx.beginPath();
    ema.forEach((value, index) => {
      if (index) ctx.lineTo(x(index), y(value));
      else ctx.moveTo(x(index), y(value));
    });
    ctx.strokeStyle = '#a579f5';
    ctx.lineWidth = 1.1;
    ctx.globalAlpha = 0.78;
    ctx.stroke();
    ctx.globalAlpha = 1;

    let maxVolume = 0;
    candles.forEach((candle) => { maxVolume = Math.max(maxVolume, candle.v); });
    const volTop = pad.t + plotH + gap;
    candles.forEach((candle, index) => {
      const barH = maxVolume ? (candle.v / maxVolume) * (volH - 2) : 0;
      ctx.fillStyle = candle.c >= candle.o ? 'rgba(34,197,133,0.3)' : 'rgba(244,73,95,0.3)';
      ctx.fillRect(x(index) - bodyW / 2, volTop + volH - barH, bodyW, barH);
    });

    const last = candles[candles.length - 1];
    const lastY = y(last.c);
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = 'rgba(255,255,255,0.24)';
    ctx.beginPath();
    ctx.moveTo(pad.l, lastY);
    ctx.lineTo(pad.l + plotW, lastY);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = 'rgba(20,44,72,0.92)';
    ctx.fillRect(pad.l + plotW + 3, lastY - 7, pad.r - 7, 14);
    ctx.fillStyle = '#bcd7ff';
    ctx.font = '600 9.5px "IBM Plex Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillText(fmtPrice(last.c), pad.l + plotW + 7, lastY);

    if (replay.position) {
      const entryY = y(replay.position.entry);
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = replay.position.side === 'long' ? '#6ea2fb' : '#f4495f';
      ctx.beginPath();
      ctx.moveTo(pad.l, entryY);
      ctx.lineTo(pad.l + plotW, entryY);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = replay.position.side === 'long' ? '#1b3b66' : '#4a1c24';
      ctx.fillRect(pad.l + 2, entryY - 7, 42, 14);
      ctx.fillStyle = replay.position.side === 'long' ? '#9dc2ff' : '#ff9aa7';
      ctx.fillText('ENTRY', pad.l + 7, entryY);
    }

    if (replay.hoverIndex != null && replay.hoverIndex < candles.length) {
      const index = replay.hoverIndex;
      const candle = candles[index];
      ctx.save();
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.beginPath();
      ctx.moveTo(x(index), pad.t);
      ctx.lineTo(x(index), pad.t + plotH);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = '#f2f5fb';
      ctx.beginPath();
      ctx.arc(x(index), y(candle.c), 2, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = 'rgba(150,161,180,0.62)';
    ctx.font = '500 9.5px "IBM Plex Mono", monospace';
    ctx.textBaseline = 'top';
    const labelCandles = [candles[0], candles[Math.floor(candles.length / 2)], candles[candles.length - 1]];
    labelCandles.forEach((candle, i) => {
      const pointX = pad.l + (plotW * i) / 2;
      const label = replay.session.tf === '1d'
        ? fmtDate(candle.t, true)
        : `${fmtDate(candle.t, true)} ${fmtClock(candle.t)}`;
      ctx.textAlign = i === 0 ? 'left' : i === 2 ? 'right' : 'center';
      ctx.fillText(label, pointX, pad.t + plotH + gap + volH + 4);
    });

    if (replay.hoverIndex == null) updateLegend(last);
  }

  function updateLegend(candle) {
    if (!candle) return;
    el.legendO.textContent = fmtPrice(candle.o);
    el.legendH.textContent = fmtPrice(candle.h);
    el.legendL.textContent = fmtPrice(candle.l);
    el.legendC.textContent = fmtPrice(candle.c);
  }

  function bindReplayChart() {
    el.replayChart.addEventListener('mousemove', (event) => {
      const replay = state.replay;
      const geometry = replay && replay.geometry;
      if (!replay || !geometry) return;
      const rect = el.replayChart.getBoundingClientRect();
      const scaleX = el.replayChart.width / (window.devicePixelRatio || 1) / rect.width;
      const x = (event.clientX - rect.left) * scaleX;
      if (x < geometry.pad.l || x > geometry.pad.l + geometry.plotW) {
        replay.hoverIndex = null;
        drawReplayChart();
        return;
      }
      const index = clamp(Math.round((x - geometry.pad.l) / geometry.step - 0.5), 0, geometry.count - 1);
      const candle = replay.candles[geometry.start + index];
      if (!candle) return;
      replay.hoverIndex = index;
      updateLegend(candle);
      drawReplayChart();
    });
    el.replayChart.addEventListener('mouseleave', () => {
      if (!state.replay) return;
      state.replay.hoverIndex = null;
      drawReplayChart();
      updateLegend(currentCandle());
    });
  }

  /* ------------------------------------------------------------------------
     Strategy backtest
     ------------------------------------------------------------------------ */
  function buildEquity(startBalance, net, seed) {
    const target = startBalance ? (net / startBalance) * 100 : 0;
    const curve = buildCurve(`equity-${seed}`, target, 48);
    return curve.map((value) => (startBalance * value) / 100);
  }

  function drawStrategyPerformance(run, preset) {
    const equity = buildEquity(run.balance, preset.net, `${preset.key}-${run.symbol}`);
    drawLineChart(el.equityChart, equity, { kind: 'equity' });
    let peak = equity[0];
    const rawDd = equity.map((value) => {
      if (value > peak) peak = value;
      return peak ? ((value - peak) / peak) * 100 : 0;
    });
    const low = Math.min(...rawDd);
    const scale = low < 0 ? Math.abs(preset.dd / low) : 1;
    drawLineChart(el.ddChart, rawDd.map((value) => value * scale), { kind: 'drawdown' });
  }

  function drawLineChart(canvas, values, options) {
    if (!canvas || !values || values.length < 2) return;
    const rect = canvas.getBoundingClientRect();
    const width = Math.floor(rect.width);
    const height = Math.floor(rect.height);
    if (width < 20 || height < 20) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const opts = options || {};
    const drawdown = opts.kind === 'drawdown';
    const pad = { l: 8, r: 46, t: 10, b: 18 };
    const plotW = width - pad.l - pad.r;
    const plotH = height - pad.t - pad.b;
    let min = Math.min(...values);
    let max = Math.max(...values);
    if (drawdown) {
      max = 0;
      min = Math.min(min * 1.15, -0.5);
    } else {
      const range = max - min || 1;
      min -= range * 0.08;
      max += range * 0.08;
    }
    const x = (index) => pad.l + (index / (values.length - 1)) * plotW;
    const y = (value) => pad.t + (1 - (value - min) / (max - min)) * plotH;
    const color = drawdown ? '#f4495f' : (values[values.length - 1] >= values[0] ? '#22c585' : '#f4495f');
    const rgb = drawdown ? '244,73,95' : (values[values.length - 1] >= values[0] ? '34,197,133' : '244,73,95');

    ctx.strokeStyle = 'rgba(255,255,255,0.045)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 4]);
    for (let i = 0; i <= 3; i += 1) {
      const gy = pad.t + (plotH / 3) * i;
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + plotW, gy);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    ctx.fillStyle = 'rgba(150,161,180,0.72)';
    ctx.font = '500 9.5px "IBM Plex Mono", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= 3; i += 1) {
      const value = max - ((max - min) * i) / 3;
      ctx.fillText(drawdown ? `${value.toFixed(1)}%` : fmtAxisMoney(value), pad.l + plotW + 7, pad.t + (plotH / 3) * i);
    }

    const baseline = drawdown ? 0 : values[0];
    ctx.save();
    ctx.setLineDash([3, 4]);
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.beginPath();
    ctx.moveTo(pad.l, y(baseline));
    ctx.lineTo(pad.l + plotW, y(baseline));
    ctx.stroke();
    ctx.restore();

    ctx.beginPath();
    values.forEach((value, index) => {
      if (index) ctx.lineTo(x(index), y(value));
      else ctx.moveTo(x(index), y(value));
    });
    ctx.lineTo(x(values.length - 1), pad.t + plotH);
    ctx.lineTo(x(0), pad.t + plotH);
    ctx.closePath();
    const gradient = ctx.createLinearGradient(0, pad.t, 0, pad.t + plotH);
    gradient.addColorStop(0, `rgba(${rgb},0.22)`);
    gradient.addColorStop(1, `rgba(${rgb},0)`);
    ctx.fillStyle = gradient;
    ctx.fill();

    ctx.beginPath();
    values.forEach((value, index) => {
      if (index) ctx.lineTo(x(index), y(value));
      else ctx.moveTo(x(index), y(value));
    });
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.6;
    ctx.lineJoin = 'round';
    ctx.shadowColor = color;
    ctx.shadowBlur = 6;
    ctx.stroke();
    ctx.shadowBlur = 0;

    const endX = x(values.length - 1);
    const endY = y(values[values.length - 1]);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(endX, endY, 2.4, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = 'rgba(150,161,180,0.62)';
    ctx.textBaseline = 'top';
    ['Start', 'Mid', 'End'].forEach((label, i) => {
      const pointX = pad.l + (plotW * i) / 2;
      ctx.textAlign = i === 0 ? 'left' : i === 2 ? 'right' : 'center';
      ctx.fillText(label, pointX, pad.t + plotH + 4);
    });
  }

  function renderStrategyResult(run) {
    state.lastRun = run;
    const preset = STRATEGY_PRESETS[run.key] || STRATEGY_PRESETS.rsi2;
    el.resName.textContent = preset.name;
    el.resMeta.textContent = `${run.symbol} · ${run.tf} · ${fmtDate(run.start, true)} – ${fmtDate(run.end, true)}`;
    el.resNet.textContent = fmtSigned(preset.net);
    el.resNet.className = preset.net >= 0 ? 'up' : 'down';
    el.resDd.textContent = `-${preset.dd.toFixed(1)}%`;
    el.resOpenBuilder.href = `strategy-builder.html?strategy=${preset.key}`;

    const stats = [
      ['Net P&L', fmtSigned(preset.net), preset.net >= 0 ? 'up' : 'down'],
      ['ROI', fmtPct(preset.roi), preset.roi >= 0 ? 'up' : 'down'],
      ['Win rate', `${preset.win.toFixed(1)}%`, ''],
      ['Profit factor', preset.pf.toFixed(2), preset.pf >= 1 ? 'up' : 'down'],
      ['Trades', preset.trades, ''],
      ['Max drawdown', `${preset.dd.toFixed(1)}%`, 'down'],
      ['Sharpe', preset.sharpe.toFixed(2), preset.sharpe >= 1 ? 'up' : ''],
      ['Avg trade', `${preset.avg >= 0 ? '+' : ''}${preset.avg.toFixed(2)}%`, preset.avg >= 0 ? 'up' : 'down'],
    ];
    el.resStats.innerHTML = stats.map(([label, value, tone]) => `<div class="btk-res-stat"><span>${label}</span><b class="${tone}">${value}</b></div>`).join('');

    el.resDiag.innerHTML = [
      ['Avg stop distance', preset.diag[0]],
      ['Entry-bar stops', preset.diag[1]],
      ['Ambiguous exits', preset.diag[2]],
      ['Gap exits', preset.diag[3]],
    ].map(([label, value]) => `<div class="btk-diag-cell"><span>${label}</span><b>${value}</b></div>`).join('');

    el.resWarning.hidden = !preset.warning;

    el.resRules.innerHTML = preset.rules.map(([label, text]) => `<div class="btk-rule"><span>${label}</span><strong>${text}</strong></div>`).join('');

    const trades = buildSampleTrades(preset, run.symbol, run.start);
    el.resTradeBody.innerHTML = trades.map((trade) => `<tr>
      <td>${fmtDateTime(trade.time)}</td>
      <td class="${trade.side}">${trade.side === 'long' ? 'LONG' : 'SHORT'}</td>
      <td>${fmtPrice(trade.entry)}</td>
      <td>${fmtPrice(trade.exit)}</td>
      <td class="${trade.pnl >= 0 ? 'up' : 'down'}">${fmtSigned(trade.pnl)}</td>
      <td>${trade.reason}</td>
    </tr>`).join('');
    el.resTradeCount.textContent = `${preset.trades} trades · showing ${trades.length}`;

    renderHistory();

    requestAnimationFrame(() => {
      drawStrategyPerformance(run, preset);
    });
  }

  function renderHistory() {
    el.historyCount.textContent = `${state.history.length} run${state.history.length === 1 ? '' : 's'}`;
    el.historyList.innerHTML = state.history.map((run, index) => `<div class="btk-history-row" data-history="${index}">
      <span class="name">${run.name}</span>
      <strong>${run.symbol} · ${run.tf}</strong>
      <span>${run.trades.toLocaleString('en-US')} trades</span>
      <span class="${run.net >= 0 ? 'up' : 'down'}">${fmtSigned(run.net)}</span>
      <span>${run.date}</span>
    </div>`).join('');
  }

  function runStrategyBacktest(event) {
    if (event) event.preventDefault();
    const key = el.btStrategy.value;
    const preset = STRATEGY_PRESETS[key] || STRATEGY_PRESETS.rsi2;
    const symbol = el.btSymbol.value;
    const tf = el.btTf.value;
    const start = el.btStart.value;
    const end = el.btEnd.value;
    const balance = Math.max(100, Number(el.btBalance.value) || 10000);
    if (!start || !end || new Date(end) <= new Date(start)) {
      showToast('Pick a valid date range');
      return;
    }
    el.resRunning.hidden = false;
    el.resBody.hidden = true;
    el.resRunning.querySelector('h3').textContent = `Running ${preset.name} on ${symbol}`;
    el.runProgressBar.style.width = '0%';
    el.runProgressLabel.textContent = '0%';
    const runButton = document.getElementById('runBacktest');
    runButton.disabled = true;
    runButton.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i> Running…';
    let progress = 0;
    clearInterval(state.runTimer);
    state.runTimer = setInterval(() => {
      progress = Math.min(100, progress + 6 + Math.random() * 10);
      el.runProgressBar.style.width = `${progress}%`;
      el.runProgressLabel.textContent = `${Math.round(progress)}%`;
      if (progress >= 100) {
        clearInterval(state.runTimer);
        state.runTimer = null;
        state.runTimeout = setTimeout(() => {
          el.resRunning.hidden = true;
          el.resBody.hidden = false;
          runButton.disabled = false;
          runButton.innerHTML = '<i class="fa-solid fa-flask"></i> Run backtest';
          const run = {
            key,
            name: preset.name,
            symbol,
            tf,
            start,
            end,
            balance,
            net: preset.net,
            roi: preset.roi,
            trades: preset.trades,
            date: 'Just now',
          };
          renderStrategyResult(run);
          state.history.unshift(run);
          state.history = state.history.slice(0, 6);
          renderHistory();
          showToast(`Backtest complete · ${fmtSigned(preset.net)}`);
          markSaved();
        }, 250);
      }
    }, 70);
  }

  function loadHistoryRun(index) {
    const run = state.history[index];
    if (!run) return;
    const preset = STRATEGY_PRESETS[run.key] || STRATEGY_PRESETS.rsi2;
    const result = {
      ...run,
      start: el.btStart.value,
      end: el.btEnd.value,
      balance: Number(el.btBalance.value) || 10000,
      net: preset.net,
      roi: preset.roi,
      trades: preset.trades,
    };
    renderStrategyResult(result);
    document.querySelector('.btk-results').scrollIntoView({ behavior: 'smooth', block: 'start' });
    showToast(`Loaded ${run.name}`);
  }

  /* ------------------------------------------------------------------------
     Events
     ------------------------------------------------------------------------ */
  function bindEvents() {
    document.getElementById('newSessionBtn').addEventListener('click', openWizard);
    document.getElementById('manualModeBtn').addEventListener('click', openWizard);
    document.getElementById('strategyModeBtn').addEventListener('click', () => {
      showView('strategy');
      document.getElementById('strategyBack').hidden = false;
    });

    el.statusChips.addEventListener('click', (event) => {
      const chip = event.target.closest('[data-status]');
      if (!chip) return;
      state.status = chip.dataset.status;
      renderSessions();
    });
    el.pairFilter.addEventListener('change', () => { state.pair = el.pairFilter.value; renderSessions(); });
    el.sortSelect.addEventListener('change', () => { state.sort = el.sortSelect.value; renderSessions(); });
    el.sessionSearch.addEventListener('input', () => { state.search = el.sessionSearch.value; renderSessions(); });

    el.sessionGrid.addEventListener('click', (event) => {
      const action = event.target.closest('[data-act]');
      const open = event.target.closest('[data-open]');
      if (action) {
        const id = action.dataset.id;
        if (action.dataset.act === 'open') openReplay(id);
        else if (action.dataset.act === 'rename') openAction('rename', id);
        else if (action.dataset.act === 'delete') openAction('delete', id);
        else if (action.dataset.act === 'duplicate') duplicateSession(id);
        return;
      }
      if (open) openReplay(open.dataset.open);
    });
    el.clearSessionFilters.addEventListener('click', () => {
      state.status = 'all';
      state.pair = 'all';
      state.search = '';
      state.sort = 'updated';
      el.sessionSearch.value = '';
      el.sortSelect.value = 'updated';
      renderPairOptions();
      renderChips();
      renderSessions();
    });

    document.getElementById('wizardClose').addEventListener('click', closeWizard);
    document.getElementById('wizardCancel').addEventListener('click', closeWizard);
    el.wizardBack.addEventListener('click', () => setWizardStep(Math.max(1, state.wizardStep - 1)));
    el.wizardNext.addEventListener('click', () => {
      if (state.wizardStep < 3) {
        if (state.wizardStep === 2) {
          if (!el.wizName.value.trim()) el.wizName.value = `${el.wizSymbol.value.replace('USDT', '')} ${el.wizTf.value} practice`;
          if (Number(el.wizBalance.value) < 100) { showToast('Start balance must be at least $100'); return; }
        }
        setWizardStep(state.wizardStep + 1);
      } else {
        createSessionFromWizard();
      }
    });
    el.wizardModal.addEventListener('click', (event) => { if (event.target === el.wizardModal) closeWizard(); });
    document.querySelectorAll('[data-wizard-mode]').forEach((button) => {
      button.addEventListener('click', () => {
        if (button.dataset.wizardMode === 'strategy') {
          closeWizard();
          showView('strategy');
          showToast('Choose a saved strategy to replay');
          return;
        }
        state.wizardMode = 'manual';
        document.querySelectorAll('[data-wizard-mode]').forEach((item) => item.classList.toggle('selected', item.dataset.wizardMode === 'manual'));
      });
    });

    document.getElementById('actionClose').addEventListener('click', closeAction);
    document.getElementById('actionCancel').addEventListener('click', closeAction);
    el.actionConfirm.addEventListener('click', confirmAction);
    el.actionModal.addEventListener('click', (event) => { if (event.target === el.actionModal) closeAction(); });

    document.getElementById('backToHub').addEventListener('click', backToHub);
    document.getElementById('wsEndBtn').addEventListener('click', endSession);
    document.getElementById('wsResetBtn').addEventListener('click', resetReplay);

    el.playBtn.addEventListener('click', () => {
      if (!state.replay) return;
      if (state.replay.playing) stopPlayback();
      else startPlayback();
    });
    el.rewindBtn.addEventListener('click', () => {
      if (!state.replay) return;
      stopPlayback();
      setCursor(state.replay.initialCursor);
    });
    el.stepBackBtn.addEventListener('click', () => {
      if (!state.replay) return;
      stopPlayback();
      setCursor(state.replay.cursor - 1);
    });
    el.stepFwdBtn.addEventListener('click', () => {
      if (!state.replay) return;
      stopPlayback();
      advance(1);
    });
    el.playRange.addEventListener('input', () => {
      if (!state.replay) return;
      const next = Number(el.playRange.value);
      stopPlayback();
      setCursor(next);
    });
    el.speedGroup.addEventListener('click', (event) => {
      const button = event.target.closest('[data-speed]');
      if (!button || !state.replay) return;
      state.replay.speed = Number(button.dataset.speed);
      el.speedGroup.querySelectorAll('button').forEach((item) => item.classList.toggle('active', item === button));
    });

    document.querySelectorAll('.btk-dock-tabs button').forEach((button) => {
      button.addEventListener('click', () => {
        document.querySelectorAll('.btk-dock-tabs button').forEach((item) => item.classList.toggle('active', item === button));
        document.querySelectorAll('.btk-dock-panel').forEach((panel) => panel.classList.toggle('active', panel.dataset.panel === button.dataset.dock));
      });
    });

    el.sideToggle.addEventListener('click', (event) => {
      const button = event.target.closest('[data-side]');
      if (button) changeSide(button.dataset.side);
    });
    el.leverageGroup.addEventListener('click', (event) => {
      const button = event.target.closest('[data-lev]');
      if (!button || !state.replay) return;
      state.replay.leverage = Number(button.dataset.lev);
      el.leverageGroup.querySelectorAll('button').forEach((item) => item.classList.toggle('active', item === button));
      updateOrderSummary();
    });
    el.orderSize.addEventListener('input', updateOrderSummary);
    el.slPct.addEventListener('input', updateOrderSummary);
    el.tpPct.addEventListener('input', updateOrderSummary);
    el.placeOrder.addEventListener('click', placeOrder);
    el.closePosition.addEventListener('click', () => closePosition(currentPrice(), 'Manual close', currentCandle()?.t));

    el.strategyForm.addEventListener('submit', runStrategyBacktest);
    document.getElementById('strategyBack').addEventListener('click', () => showView('hub'));
    el.historyList.addEventListener('click', (event) => {
      const row = event.target.closest('[data-history]');
      if (row) loadHistoryRun(Number(row.dataset.history));
    });

    window.addEventListener('resize', () => {
      requestAnimationFrame(() => {
        if (state.view === 'replay') drawReplayChart();
        if (state.view === 'hub') {
          el.sessionGrid.querySelectorAll('.btk-session-card').forEach((card) => {
            const session = findSession(card.dataset.id);
            if (session) drawMini(card.querySelector('canvas'), session.curve, session.net, session.status === 'not-started');
          });
        }
        if (state.view === 'strategy' && state.lastRun) {
          const preset = STRATEGY_PRESETS[state.lastRun.key] || STRATEGY_PRESETS.rsi2;
          drawStrategyPerformance(state.lastRun, preset);
        }
      });
    });

    document.addEventListener('keydown', (event) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName);
      if (event.key === 'Escape') {
        if (el.wizardModal.classList.contains('open')) closeWizard();
        else if (el.actionModal.classList.contains('open')) closeAction();
      }
      if (event.key === ' ' && state.view === 'replay' && !typing) {
        event.preventDefault();
        if (state.replay?.playing) stopPlayback();
        else startPlayback();
      }
    });
  }

  /* ------------------------------------------------------------------------
     Init
     ------------------------------------------------------------------------ */
  function init() {
    populateSelects();
    bindEvents();
    bindReplayChart();
    renderHub();
    const initialRun = {
      key: 'rsi2',
      name: 'RSI2',
      symbol: 'BTCUSDT',
      tf: '5m',
      start: '2026-09-01',
      end: '2026-12-01',
      balance: 10000,
      net: 1248.5,
      roi: 12.49,
      trades: 174,
      date: '9 Dec 2026',
    };
    renderStrategyResult(initialRun);
    renderHistory();
    showView('hub');
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

