/* ==========================================================================
   SCANR — Trading Terminal (design-v3 prototype)
   Chart, order book, ticket math, positions, alerts and autopilot.
   All market data is simulated locally — nothing is sent anywhere.
   ========================================================================== */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (v, d = 2) => `${Number(v) < 0 ? '-' : ''}$${Math.abs(Number(v)).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
const signedMoney = (v) => `${Number(v) >= 0 ? '+' : '-'}$${Math.abs(Number(v)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pctText = (v, d = 2) => `${Number(v) >= 0 ? '+' : ''}${Number(v).toFixed(d)}%`;

const ACCOUNTS = {
  'bybit-main': { label: 'Bybit · Main', venue: 'Bybit', env: 'Live', balance: 12480.50 },
  'bybit-test': { label: 'Bybit · Testnet', venue: 'Bybit', env: 'Demo', balance: 50000.00 },
  'binance-main': { label: 'Binance · Futures', venue: 'Binance', env: 'Live', balance: 8320.25 },
};

const MARKETS = [
  { sym: 'SOLUSDT', base: 'SOL', name: 'Solana', price: 142.35, change: 3.42, high: 145.80, low: 136.12, vol: 248.6e6, dec: 2, score: 82, setup: 'Oversold bounce', dir: 'long', tags: ['RSI 27.8', 'Volume 2.4×', 'EMA reclaim', '4h bullish'], funding: 0.0100 },
  { sym: 'BTCUSDT', base: 'BTC', name: 'Bitcoin', price: 96420.5, change: 1.12, high: 97180.0, low: 94820.0, vol: 1.84e9, dec: 1, score: 71, setup: 'Range breakout', dir: 'long', tags: ['Above VWAP', 'OI rising', '4h breakout', 'Volume 1.3×'], funding: 0.0074 },
  { sym: 'ETHUSDT', base: 'ETH', name: 'Ethereum', price: 3488.20, change: -1.86, high: 3576.4, low: 3452.1, vol: 762.4e6, dec: 2, score: 76, setup: 'Lower-high fade', dir: 'short', tags: ['Rejected 50 EMA', 'Volume 1.8×', 'RSI 61', '4h bearish'], funding: -0.0042 },
  { sym: 'BNBUSDT', base: 'BNB', name: 'BNB', price: 612.40, change: 0.64, high: 619.8, low: 604.2, vol: 96.2e6, dec: 2, score: 64, setup: 'Trend pullback', dir: 'long', tags: ['EMA 20 hold', 'RSI 48', '4h neutral'], funding: 0.0100 },
  { sym: 'XRPUSDT', base: 'XRP', name: 'XRP', price: 2.3480, change: 4.28, high: 2.4120, low: 2.2140, vol: 188.4e6, dec: 3, score: 79, setup: 'Momentum squeeze', dir: 'long', tags: ['BB squeeze', 'Volume 2.1×', 'RSI 58', '4h bullish'], funding: 0.0051 },
  { sym: 'DOGEUSDT', base: 'DOGE', name: 'Dogecoin', price: 0.32410, change: 2.14, high: 0.33680, low: 0.31120, vol: 142.8e6, dec: 5, score: 73, setup: 'Volume spike', dir: 'long', tags: ['Volume 3.2×', 'Breakout', 'RSI 63'], funding: 0.0100 },
  { sym: 'AVAXUSDT', base: 'AVAX', name: 'Avalanche', price: 38.640, change: -0.92, high: 39.82, low: 37.94, vol: 58.1e6, dec: 3, score: 68, setup: 'Base breakout', dir: 'long', tags: ['Range compression', 'RSI 51', '4h neutral'], funding: 0.0088 },
  { sym: 'LINKUSDT', base: 'LINK', name: 'Chainlink', price: 22.415, change: 1.74, high: 22.960, low: 21.880, vol: 64.7e6, dec: 3, score: 74, setup: 'EMA reclaim', dir: 'long', tags: ['Reclaimed 20 EMA', 'Volume 1.6×', '4h bullish'], funding: 0.0079 },
  { sym: 'ARBUSDT', base: 'ARB', name: 'Arbitrum', price: 0.9214, change: -2.28, high: 0.9680, low: 0.9040, vol: 41.2e6, dec: 4, score: 61, setup: 'Oversold bounce', dir: 'long', tags: ['RSI 31', 'At support', '4h bearish'], funding: 0.0044 },
  { sym: 'SUIUSDT', base: 'SUI', name: 'Sui', price: 4.1280, change: 5.62, high: 4.2140, low: 3.9020, vol: 118.5e6, dec: 4, score: 81, setup: 'Trend continuation', dir: 'long', tags: ['Higher highs', 'Volume 2.7×', 'RSI 66', '4h bullish'], funding: 0.0126 },
  { sym: 'TIAUSDT', base: 'TIA', name: 'Celestia', price: 5.8420, change: -1.24, high: 6.0200, low: 5.7140, vol: 22.6e6, dec: 4, score: 58, setup: 'Range fade', dir: 'short', tags: ['Lower high', 'RSI 44', '4h bearish'], funding: -0.0036 },
  { sym: 'INJUSDT', base: 'INJ', name: 'Injective', price: 24.318, change: 3.86, high: 24.780, low: 23.120, vol: 34.9e6, dec: 3, score: 77, setup: 'Momentum ignition', dir: 'long', tags: ['Volume 2.2×', 'EMA cross', 'RSI 64'], funding: 0.0113 },
  { sym: 'WIFUSDT', base: 'WIF', name: 'dogwifhat', price: 2.4280, change: 6.14, high: 2.5120, low: 2.2140, vol: 72.3e6, dec: 4, score: 66, setup: 'Volatility expansion', dir: 'long', tags: ['ATR expansion', 'RSI 69', '4h bullish'], funding: 0.0150 },
  { sym: 'PEPEUSDT', base: 'PEPE', name: 'Pepe', price: 0.00001820, change: 1.92, high: 0.00001940, low: 0.00001710, vol: 96.8e6, dec: 7, score: 72, setup: 'Breakout retest', dir: 'long', tags: ['Retest hold', 'Volume 1.9×', 'RSI 57'], funding: 0.0081 },
];

const TF_MIN = { '1m': 1, '5m': 5, '15m': 15, '1h': 60, '4h': 240, '1D': 1440 };
const TF_CFG = {
  '1m': { n: 130, vol: 0.0022, drift: 0.00003 },
  '5m': { n: 118, vol: 0.0060, drift: 0.00008 },
  '15m': { n: 108, vol: 0.0095, drift: 0.00012 },
  '1h': { n: 96, vol: 0.0160, drift: 0.00020 },
  '4h': { n: 84, vol: 0.0260, drift: 0.00030 },
  '1D': { n: 74, vol: 0.0420, drift: 0.00035 },
};

const marketBySym = (sym) => MARKETS.find((m) => m.sym === sym) || MARKETS[0];
const activeMarket = () => marketBySym(state.symbol);

/* ==========================================================================
   State
   ========================================================================== */
const state = {
  symbol: 'SOLUSDT',
  accountId: 'bybit-main',
  tf: '5m',
  candles: [],
  ema: true,
  vol: true,
  side: 'long',
  orderType: 'limit',
  price: 142.35,
  cost: 1000,
  lev: 10,
  tp: 149.20,
  sl: 138.90,
  slMode: 'price',
  tpMode: 'price',
  reduceOnly: false,
  crosshair: null,
  alertDir: 'above',
  ticketTab: 'trade',
  dockPane: 'positions',
  dockCollapsed: true,
  chartExpanded: false,
  autoRunning: true,
  aiResult: null,
  closeTarget: null,
  modifyTarget: null,
  live: {},
  positions: [
    { id: 'p-sol', sym: 'SOLUSDT', side: 'long', cost: 2500, entry: 138.20, lev: 10, sl: 134.80, tp: 149.20, auto: true },
    { id: 'p-eth', sym: 'ETHUSDT', side: 'short', cost: 1800, entry: 3440.00, lev: 5, sl: 3560.00, tp: 3320.00, auto: false },
  ],
  orders: [
    { id: 'o-sol', sym: 'SOLUSDT', type: 'Limit', side: 'long', price: 139.50, cost: 1200, filled: 0, placed: '14:32' },
    { id: 'o-eth', sym: 'ETHUSDT', type: 'Stop', side: 'short', price: 3400.00, cost: 900, filled: 0, placed: '13:05' },
  ],
  history: [
    { sym: 'BTCUSDT', side: 'long', entry: 93240.0, exit: 94880.0, size: 1500, pnl: 86.40, closed: 'Yesterday' },
    { sym: 'SOLUSDT', side: 'short', entry: 147.80, exit: 144.10, size: 900, pnl: 22.54, closed: 'Yesterday' },
    { sym: 'LINKUSDT', side: 'long', entry: 21.10, exit: 20.62, size: 1200, pnl: -27.30, closed: 'Dec 05' },
  ],
  alerts: [
    { id: 'a-1', sym: 'SOLUSDT', price: 150.00, dir: 'above', time: '12:04' },
  ],
};
MARKETS.forEach((m) => { state.live[m.sym] = m.price; });

const livePrice = (sym) => state.live[sym] ?? marketBySym(sym).price;
const acct = () => ACCOUNTS[state.accountId];

/* ==========================================================================
   Formatting
   ========================================================================== */
function fmtPx(value, sym = state.symbol) {
  const m = marketBySym(sym);
  if (!Number.isFinite(value)) return '—';
  return Number(value).toLocaleString('en-US', {
    minimumFractionDigits: Math.min(m.dec, 2),
    maximumFractionDigits: m.dec,
  });
}
const fmtCompact = (v) => {
  if (!Number.isFinite(v) || v <= 0) return '—';
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(1)}K`;
  return `$${v.toFixed(0)}`;
};

/* ==========================================================================
   Candles
   ========================================================================== */
function hash32(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function mulberry32(seed) {
  return function rand() {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generateCandles(sym, tf) {
  const m = marketBySym(sym);
  const cfg = TF_CFG[tf] || TF_CFG['5m'];
  const rand = mulberry32(hash32(`${sym}-${tf}`));
  const now = Date.now();
  const stepMs = TF_MIN[tf] * 60000;
  const raw = [];
  let price = 100;
  const bias = ((hash32(sym) % 17) - 8) / 100000;
  const phase = ((hash32(sym) % 100) / 100) * Math.PI * 2;

  for (let i = 0; i < cfg.n; i += 1) {
    const open = price;
    const shock = (rand() - 0.5) * cfg.vol;
    const wave = Math.sin((i / cfg.n) * Math.PI * 2.4 + phase) * cfg.vol * 0.4;
    const regime = i > cfg.n * 0.62 ? (m.dir === 'short' ? -1 : 1) * cfg.drift * 8 : 0;
    const close = Math.max(0.0000001, open * (1 + cfg.drift + bias + shock + wave + regime));
    const high = Math.max(open, close) * (1 + rand() * cfg.vol * 0.7);
    const low = Math.min(open, close) * (1 - rand() * cfg.vol * 0.7);
    const volume = 600 * (0.35 + rand() * 1.5) * (1 + (Math.abs(shock) / cfg.vol) * 0.9);
    raw.push({ o: open, h: high, l: low, c: close, v: volume, t: now - (cfg.n - 1 - i) * stepMs });
    price = close;
  }

  const factor = livePrice(sym) / raw[raw.length - 1].c;
  return raw.map((c) => ({ o: c.o * factor, h: c.h * factor, l: c.l * factor, c: c.c * factor, v: c.v, t: c.t }));
}

function emaSeries(values, period) {
  const k = 2 / (period + 1);
  const out = [];
  values.forEach((v, i) => {
    if (i === 0) out.push(v);
    else out.push(v * k + out[i - 1] * (1 - k));
  });
  return out;
}

function signalLevels(m, dir = m.dir || 'long') {
  const entry = livePrice(m.sym);
  if (m.sym === 'SOLUSDT') {
    return { entry: 142.35, sl: 138.90, tp1: 146.80, tp2: 149.20, rr: 2.0 };
  }
  const risk = entry * 0.026;
  const reward = entry * 0.054;
  return dir === 'long'
    ? { entry, sl: entry - risk, tp1: entry + reward * 0.5, tp2: entry + reward, rr: 2.1 }
    : { entry, sl: entry + risk, tp1: entry - reward * 0.5, tp2: entry - reward, rr: 2.1 };
}

/* ==========================================================================
   Toast / modal helpers
   ========================================================================== */
function toast(message, tone = 'success') {
  const stack = $('#toastStack');
  const el = document.createElement('div');
  el.className = `toast${tone === 'warn' ? ' warn' : tone === 'error' ? ' error' : ''}`;
  const icon = tone === 'warn' ? 'fa-triangle-exclamation' : tone === 'error' ? 'fa-circle-xmark' : 'fa-circle-check';
  el.innerHTML = `<i class="fa-solid ${icon}"></i><span>${esc(message)}</span>`;
  stack.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 250);
  }, 2800);
}

function openModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  modal.classList.add('open');
  modal.setAttribute('aria-hidden', 'false');
  document.body.classList.add('modal-open');
}
function closeModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  modal.classList.remove('open');
  modal.setAttribute('aria-hidden', 'true');
  if (!document.querySelector('.modal-backdrop.open')) document.body.classList.remove('modal-open');
}
function closeAllModals() {
  $$('.modal-backdrop.open').forEach((m) => closeModal(m.id));
}

/* ==========================================================================
   Chart
   ========================================================================== */
const canvas = $('#priceChart');
const ctx = canvas.getContext('2d');
let chartGeom = null;

function resizeChart() {
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(rect.width * dpr);
  canvas.height = Math.round(rect.height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawChart();
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
  else {
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
}

function drawChart() {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h || !state.candles.length) return;

  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, w, h);

  const axisW = 58;
  const top = 12;
  const bottom = 20;
  const volH = state.vol ? clamp(h * 0.16, 30, 64) : 0;
  const gap = state.vol ? 8 : 0;
  const priceH = h - top - bottom - volH - gap;
  const plotL = 8;
  const plotR = w - axisW;
  const plotW = plotR - plotL;
  const barSpace = 4.7;
  const maxBars = Math.max(26, Math.floor(plotW / barSpace));
  const n = Math.min(state.candles.length, maxBars);
  const start = state.candles.length - n;
  const view = state.candles.slice(start);
  const closes = state.candles.map((c) => c.c);
  const ema20Full = emaSeries(closes, 20);
  const ema50Full = emaSeries(closes, 50);
  const ema20 = ema20Full.slice(start);
  const ema50 = ema50Full.slice(start);

  const rawHi = Math.max(...view.map((c) => c.h));
  const rawLo = Math.min(...view.map((c) => c.l));
  const pos = state.positions.find((p) => p.sym === state.symbol);
  const posLevels = pos
    ? [
        { value: pos.entry, color: '#6ea2fb', label: 'ENTRY' },
        { value: pos.sl, color: '#f4495f', label: 'SL' },
        { value: pos.tp, color: '#22c585', label: 'TP' },
      ].filter((l) => l.value > 0)
    : [];
  let hi = rawHi;
  let lo = rawLo;
  const edgeLevels = [];
  const allowance = (rawHi - rawLo) * 0.06;
  posLevels.forEach((level) => {
    if (level.value >= rawLo - allowance && level.value <= rawHi + allowance) {
      hi = Math.max(hi, level.value);
      lo = Math.min(lo, level.value);
    } else {
      edgeLevels.push({ ...level, above: level.value > rawHi });
    }
  });
  const pad = (hi - lo) * 0.07 || hi * 0.01;
  hi += pad;
  lo -= pad;

  const y = (p) => top + ((hi - p) / (hi - lo)) * priceH;
  const xStep = plotW / n;
  const x = (i) => plotL + (i + 0.5) * xStep;

  chartGeom = { plotL, plotR, top, priceH, xStep, n, start, hi, lo, y, w, h };

  // Grid + price axis
  ctx.font = '500 9.5px "IBM Plex Mono", monospace';
  ctx.textBaseline = 'middle';
  const rows = 4;
  for (let i = 0; i <= rows; i += 1) {
    const yy = top + (priceH / rows) * i;
    const price = hi - ((hi - lo) / rows) * i;
    ctx.strokeStyle = 'rgba(255,255,255,0.045)';
    ctx.beginPath();
    ctx.moveTo(plotL, Math.round(yy) + 0.5);
    ctx.lineTo(plotR, Math.round(yy) + 0.5);
    ctx.stroke();
    ctx.fillStyle = 'rgba(139,151,171,0.6)';
    ctx.textAlign = 'right';
    ctx.fillText(fmtPx(price), w - 6, yy);
  }

  // Position risk/reward zones (only when both levels are on-screen)
  if (pos) {
    const yE = y(pos.entry);
    const yS = pos.sl > 0 ? y(pos.sl) : null;
    const yT = pos.tp > 0 ? y(pos.tp) : null;
    const inPlot = (v) => v != null && v >= top && v <= top + priceH;
    if (inPlot(yE) && inPlot(yT)) {
      ctx.fillStyle = 'rgba(34,197,133,0.05)';
      ctx.fillRect(plotL, Math.min(yE, yT), plotW, Math.abs(yT - yE));
    }
    if (inPlot(yE) && inPlot(yS)) {
      ctx.fillStyle = 'rgba(244,73,95,0.05)';
      ctx.fillRect(plotL, Math.min(yE, yS), plotW, Math.abs(yS - yE));
    }
  }

  // Time axis labels
  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(150,161,180,0.75)';
  const ticks = 4;
  for (let i = 0; i <= ticks; i += 1) {
    const idx = Math.round((n - 1) * (i / ticks));
    const candle = view[idx];
    if (!candle) continue;
    const d = new Date(candle.t);
    const label = state.tf === '1D'
      ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
      : d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
    const tx = clamp(x(idx), 24, w - axisW - 20);
    ctx.fillText(label, tx, h - 8);
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(plotL, top, plotW, priceH + (state.vol ? gap + volH : 0));
  ctx.clip();

  // Volume
  if (state.vol) {
    const maxVol = Math.max(...view.map((c) => c.v));
    const volTop = top + priceH + gap;
    view.forEach((c, i) => {
      const bh = Math.max(1, (c.v / maxVol) * volH);
      ctx.fillStyle = c.c >= c.o ? 'rgba(34,197,133,0.42)' : 'rgba(244,73,95,0.42)';
      ctx.fillRect(x(i) - Math.max(1, xStep * 0.3), volTop + volH - bh, Math.max(1, xStep * 0.6), bh);
    });
  }

  // Candles
  view.forEach((c, i) => {
    const up = c.c >= c.o;
    const color = up ? '#22c585' : '#f4495f';
    const cx = x(i);
    const bodyW = Math.max(1, xStep * 0.62);
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(cx) + 0.5, y(c.h));
    ctx.lineTo(Math.round(cx) + 0.5, y(c.l));
    ctx.stroke();
    const yO = y(c.o);
    const yC = y(c.c);
    const bodyTop = Math.min(yO, yC);
    const bodyH = Math.max(1, Math.abs(yC - yO));
    ctx.fillRect(cx - bodyW / 2, bodyTop, bodyW, bodyH);
  });

  // EMAs
  if (state.ema) {
    const plotLine = (series, color) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      series.forEach((v, i) => {
        const yy = y(v);
        if (i === 0) ctx.moveTo(x(i), yy);
        else ctx.lineTo(x(i), yy);
      });
      ctx.stroke();
    };
    plotLine(ema20, 'rgba(110,162,251,0.8)');
    plotLine(ema50, 'rgba(165,121,245,0.72)');
  }
  ctx.restore();

  // Position levels
  if (posLevels.length) {
    const level = (value, color, label) => {
      if (!(value > 0)) return;
      const yy = y(value);
      if (yy < top || yy > top + priceH) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(plotL, Math.round(yy) + 0.5);
      ctx.lineTo(plotR, Math.round(yy) + 0.5);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = '700 9.5px "IBM Plex Mono", monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const text = `${label} ${fmtPx(value)}`;
      const tw = ctx.measureText(text).width + 10;
      const bx = plotR - tw - 4;
      const labelY = clamp(yy, top + 8, top + priceH - 8);
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.16;
      roundRect(bx, labelY - 7, tw, 14, 4);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.fillStyle = color;
      ctx.fillText(text, bx + 5, labelY);
    };
    posLevels.forEach((lvl) => level(lvl.value, lvl.color, lvl.label));

    // Levels outside the candle range become compact edge markers so the
    // candles keep the full height instead of being squashed.
    edgeLevels.forEach((lvl) => {
      const text = `${lvl.above ? '↑' : '↓'} ${lvl.label} ${fmtPx(lvl.value)}`;
      ctx.font = '700 9.5px "IBM Plex Mono", monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const tw = ctx.measureText(text).width + 10;
      const bx = plotR - tw - 4;
      const by = lvl.above ? top + 6 : top + priceH - 20;
      ctx.fillStyle = lvl.color;
      ctx.globalAlpha = 0.14;
      roundRect(bx, by, tw, 14, 4);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.fillStyle = lvl.color;
      ctx.fillText(text, bx + 5, by + 7);
    });
  }

  // Last price
  const last = view[n - 1];
  const lastY = clamp(y(last.c), top, top + priceH);
  ctx.strokeStyle = 'rgba(255,255,255,0.18)';
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(plotL, Math.round(lastY) + 0.5);
  ctx.lineTo(plotR, Math.round(lastY) + 0.5);
  ctx.stroke();
  ctx.setLineDash([]);
  const up = last.c >= last.o;
  ctx.fillStyle = up ? '#22c585' : '#f4495f';
  roundRect(plotR + 3, lastY - 8, axisW - 6, 16, 3);
  ctx.fill();
  ctx.fillStyle = up ? '#04150e' : '#ffffff';
  ctx.font = '700 9.5px "IBM Plex Mono", monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText(fmtPx(last.c), w - 6, lastY);

  // Crosshair
  if (state.crosshair && state.crosshair.idx != null) {
    const idx = clamp(state.crosshair.idx, 0, n - 1);
    const cx = x(idx);
    const cy = clamp(state.crosshair.y, top, top + priceH);
    const price = hi - ((cy - top) / priceH) * (hi - lo);
    ctx.strokeStyle = 'rgba(160,180,210,0.35)';
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(cx, top);
    ctx.lineTo(cx, top + priceH + volH + gap);
    ctx.moveTo(plotL, cy);
    ctx.lineTo(plotR, cy);
    ctx.stroke();
    ctx.setLineDash([]);
    // Price tag
    ctx.fillStyle = '#17171a';
    roundRect(plotR + 3, cy - 8, axisW - 6, 16, 3);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.stroke();
    ctx.fillStyle = '#cfe1ff';
    ctx.font = '600 9.5px "IBM Plex Mono", monospace';
    ctx.textAlign = 'right';
    ctx.fillText(fmtPx(price), w - 6, cy);
    // Time tag
    const d = new Date(view[idx].t);
    const label = state.tf === '1D'
      ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
      : d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
    ctx.font = '600 9.5px "IBM Plex Mono", monospace';
    const tw = ctx.measureText(label).width + 12;
    const tx = clamp(cx - tw / 2, plotL, plotR - tw);
    ctx.fillStyle = '#17171a';
    roundRect(tx, h - 17, tw, 14, 3);
    ctx.fill();
    ctx.fillStyle = '#cfe1ff';
    ctx.textAlign = 'center';
    ctx.fillText(label, tx + tw / 2, h - 10);
  }

  chartGeom = { ...chartGeom, hi, lo, lastY };
}

function updateLegend(index = null) {
  const viewStart = chartGeom?.start ?? 0;
  const idx = index == null ? state.candles.length - 1 : viewStart + index;
  const candle = state.candles[idx];
  if (!candle) return;
  const m = activeMarket();
  $('#legendSymbol').textContent = `${m.base}/USDT · ${state.tf}`;
  $('#legendO').textContent = fmtPx(candle.o);
  $('#legendH').textContent = fmtPx(candle.h);
  $('#legendL').textContent = fmtPx(candle.l);
  $('#legendC').textContent = fmtPx(candle.c);
  const legend = $('#chartLegend');
  legend.classList.toggle('legend-up', candle.c >= candle.o);
  legend.classList.toggle('legend-down', candle.c < candle.o);
}

function resetLegend() {
  updateLegend(null);
}

/* ==========================================================================
   Strip / watchlist
   ========================================================================== */
function renderStrip() {
  const m = activeMarket();
  const live = livePrice(m.sym);
  const drift = ((live - m.price) / m.price) * 100;
  const change = m.change + drift;
  $('#stripCoin').textContent = m.base;
  $('#stripCoin').style.fontSize = m.base.length > 3 ? '8px' : '10.5px';
  $('#stripSymbol').textContent = `${m.base}/USDT`;
  $('#stripVenue').textContent = `${acct().venue} · Perpetual`;
  $('#stripPrice').textContent = fmtPx(live);
  $('#stripChange').textContent = pctText(change);
  $('#stripChange').className = change >= 0 ? 'up' : 'down';
  $('#vol24').textContent = fmtCompact(m.vol);
  $('#markPrice').textContent = fmtPx(live * 0.9997);
  $('#fundingRate').textContent = `${m.funding >= 0 ? '+' : ''}${m.funding.toFixed(4)}%`;
  $('#fundingRate').className = m.funding >= 0 ? 'up' : 'down';
  $('#scanScore').textContent = m.score;
  $('#setupPill').textContent = m.setup;
  $('#scanChip').classList.toggle('dim', m.score < 70);
  $('#chartSymbol').textContent = `${m.base}/USDT`;
  $('#chartVenue').textContent = `${acct().venue} · Perp`;
  $('#chartScan').innerHTML = `<i class="fa-solid fa-bolt"></i> ${m.score}`;
}

function renderWatchlist() {
  const hitsOnly = state.watchTab === 'hits';
  const rows = MARKETS
    .filter((m) => (hitsOnly ? m.score >= 70 : true))
    .sort((a, b) => (hitsOnly ? b.score - a.score : 0));
  $('#watchCount').textContent = rows.length;
  $('#watchList').innerHTML = rows.map((m) => {
    const live = livePrice(m.sym);
    const drift = ((live - m.price) / m.price) * 100;
    const change = m.change + drift;
    return `
      <button type="button" class="tt-watch-row${m.sym === state.symbol ? ' active' : ''}" data-sym="${m.sym}">
        <span class="tt-watch-sym"><b>${m.base}</b><span>/USDT</span><span class="tt-watch-score${m.score < 70 ? ' cool' : ''}">${m.score}</span></span>
        <span class="tt-watch-px" data-watch-px="${m.sym}">${fmtPx(live, m.sym)}</span>
        <span></span>
        <span class="tt-watch-chg ${change >= 0 ? 'up' : 'down'}" data-watch-chg="${m.sym}">${pctText(change)}</span>
      </button>
    `;
  }).join('');
}

function renderSymbolList(query = '') {
  const q = query.trim().toLowerCase();
  const rows = MARKETS.filter((m) => !q || `${m.base} ${m.name} ${m.sym}`.toLowerCase().includes(q));
  $('#symbolList').innerHTML = rows.length ? rows.map((m) => {
    const live = livePrice(m.sym);
    return `
      <button type="button" class="tt-symbol-item${m.sym === state.symbol ? ' active' : ''}" data-sym="${m.sym}" role="option">
        <span class="sym"><b>${m.base}/USDT</b><small>${m.name} · ${m.score} score</small></span>
        <span class="px">${fmtPx(live, m.sym)}</span>
        <span class="chg ${m.change >= 0 ? 'up' : 'down'}">${pctText(m.change)}</span>
      </button>
    `;
  }).join('') : '<div class="tt-empty">No markets found.</div>';
}

function openSymbolPop() {
  const pop = $('#symbolPop');
  pop.hidden = false;
  $('#symbolBtn').setAttribute('aria-expanded', 'true');
  $('#symbolSearch').value = '';
  renderSymbolList('');
  setTimeout(() => $('#symbolSearch').focus(), 40);
}
function closeSymbolPop() {
  $('#symbolPop').hidden = true;
  $('#symbolBtn').setAttribute('aria-expanded', 'false');
}

/* ==========================================================================
   Order book / trades
   ========================================================================== */
function tickSize(m) {
  if (m.price >= 10000) return 1;
  if (m.price >= 1000) return 0.1;
  if (m.price >= 100) return 0.01;
  if (m.price >= 1) return 0.001;
  return 0.00001;
}

function buildBook() {
  const m = activeMarket();
  const mid = livePrice(m.sym);
  const tick = tickSize(m);
  const rand = mulberry32(hash32(`${m.sym}-book-${Math.floor(Date.now() / 6000)}`));
  const sizeFor = () => (0.4 + rand() * 14) * (m.price > 1000 ? 0.25 : 1);
  const asks = [];
  const bids = [];
  let askCum = 0;
  let bidCum = 0;
  for (let i = 1; i <= 9; i += 1) {
    const size = sizeFor();
    askCum += size;
    asks.push({ price: mid + tick * i, size, total: askCum });
    const bsize = sizeFor();
    bidCum += bsize;
    bids.push({ price: mid - tick * i, size: bsize, total: bidCum });
  }
  const maxTotal = Math.max(askCum, bidCum) || 1;
  return { asks, bids, mid, tick, maxTotal, spread: tick };
}

let bookState = null;
function renderBook() {
  const book = buildBook();
  bookState = book;
  const fmtSize = (v) => v.toFixed(v >= 100 ? 1 : 2);
  const row = (level, side) => {
    const depth = clamp((level.total / book.maxTotal) * 100, 8, 100);
    return `
      <button type="button" class="tt-book-row ${side}" data-book-price="${level.price}">
        <span class="depth" style="width:${depth}%"></span>
        <span>${fmtPx(level.price)}</span>
        <span>${fmtSize(level.size)}</span>
        <span>${fmtSize(level.total)}</span>
      </button>
    `;
  };
  $('#bookAsks').innerHTML = [...book.asks].reverse().map((l) => row(l, 'ask')).join('');
  $('#bookBids').innerHTML = book.bids.map((l) => row(l, 'bid')).join('');
  $('#bookLast').textContent = fmtPx(book.mid);
  $('#bookSpread').textContent = `Spread ${fmtPx(book.spread)}`;
  $('#bidTotal').textContent = fmtSize(book.bids.reduce((s, l) => s + l.size, 0));
  $('#askTotal').textContent = fmtSize(book.asks.reduce((s, l) => s + l.size, 0));
}

function renderTrades() {
  const m = activeMarket();
  const mid = livePrice(m.sym);
  const rand = mulberry32(hash32(`${m.sym}-trades`));
  const rows = [];
  const now = Date.now();
  for (let i = 0; i < 22; i += 1) {
    const buy = rand() > 0.48;
    const price = mid * (1 + (rand() - 0.5) * 0.0008);
    rows.push({ price, size: 0.05 + rand() * 8, buy, t: now - i * 4200 });
  }
  $('#tradesList').innerHTML = rows.map((r) => {
    const d = new Date(r.t);
    return `
      <div class="tt-trade-row ${r.buy ? 'buy' : 'sell'}">
        <span>${fmtPx(r.price)}</span>
        <span>${r.size.toFixed(2)}</span>
        <span>${d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}</span>
      </div>
    `;
  }).join('');
}

/* ==========================================================================
   Ticket
   ========================================================================== */
function contractQty() {
  const price = state.orderType === 'market' ? livePrice(state.symbol) : Number(state.price) || 0;
  return price > 0 ? (Number(state.cost) || 0) / price : 0;
}

function updateTicket() {
  const m = activeMarket();
  const price = state.orderType === 'market' ? livePrice(m.sym) : Number(state.price) || 0;
  const cost = Number(state.cost) || 0;
  const qty = price > 0 ? cost / price : 0;
  const margin = state.lev > 0 ? cost / state.lev : 0;
  const long = state.side === 'long';
  const liq = price > 0 ? price * (long ? 1 - 0.9 / state.lev : 1 + 0.9 / state.lev) : 0;
  const sl = Number(state.sl) || 0;
  const tp = Number(state.tp) || 0;
  const risk = price > 0 && sl > 0 ? Math.abs(price - sl) : 0;
  const reward = price > 0 && tp > 0 ? Math.abs(tp - price) : 0;
  const rr = risk > 0 && reward > 0 ? reward / risk : null;
  const maxLoss = risk > 0 && qty > 0 ? risk * qty : null;
  const profit = reward > 0 && qty > 0 ? reward * qty : null;

  const select = $('#ticketSymbolSelect');
  if (select && select.value !== m.sym) select.value = m.sym;
  $('#availableBalance').textContent = money(acct().balance);
  const env = $('#envBadge');
  if (env) {
    env.textContent = acct().env === 'Demo' ? 'DEMO' : 'LIVE';
    env.classList.toggle('demo', acct().env === 'Demo');
  }
  $('#qtyHint').textContent = qty > 0 ? qty.toFixed(qty < 1 ? 5 : 3) : '0.0000';
  $('#qtyUnit').textContent = m.base;
  $('#sumCost').textContent = cost > 0 ? money(cost) : '—';
  $('#sumMargin').textContent = margin > 0 ? money(margin) : '—';
  $('#sumLoss').textContent = maxLoss != null ? `-$${maxLoss.toFixed(2)}` : '—';
  $('#sumProfit').textContent = profit != null ? `+$${profit.toFixed(2)}` : '—';
  $('#sumRR').textContent = rr ? `1 : ${rr.toFixed(2)}` : '—';
  $('#sumLiq').textContent = liq > 0 ? fmtPx(liq) : '—';

  const tpEst = $('#tpEst');
  if (tp > 0 && qty > 0) {
    if (state.tpMode === 'pnl') {
      tpEst.textContent = `≈ ${fmtPx(tp)}`;
      tpEst.className = 'tt-bracket-est up';
    } else {
      const pnl = (long ? tp - price : price - tp) * qty;
      tpEst.textContent = `${pnl >= 0 ? '+' : '-'}$${Math.abs(pnl).toFixed(2)}`;
      tpEst.className = `tt-bracket-est ${pnl >= 0 ? 'up' : 'down'}`;
    }
  } else {
    tpEst.textContent = '—';
    tpEst.className = 'tt-bracket-est';
  }
  const slEst = $('#slEst');
  if (sl > 0 && qty > 0) {
    if (state.slMode === 'pnl') {
      slEst.textContent = `≈ ${fmtPx(sl)}`;
      slEst.className = 'tt-bracket-est down';
    } else {
      const pnl = (long ? sl - price : price - sl) * qty;
      slEst.textContent = `${pnl >= 0 ? '+' : '-'}$${Math.abs(pnl).toFixed(2)}`;
      slEst.className = `tt-bracket-est ${pnl >= 0 ? 'up' : 'down'}`;
    }
  } else {
    slEst.textContent = '—';
    slEst.className = 'tt-bracket-est';
  }

  const btn = $('#placeBtn');
  btn.textContent = `${long ? '▲ Place LONG Order' : '▼ Place SHORT Order'}${state.reduceOnly ? ' · Reduce' : ''}`;
  btn.className = `tt-submit ${long ? 'long' : 'short'}`;
  $('#priceLabel').textContent = state.orderType === 'market' ? 'Market price' : 'Price (USDT)';
  $('#priceInput').disabled = state.orderType === 'market';
  $('#priceInput').style.opacity = state.orderType === 'market' ? 0.55 : 1;
}

function setSide(side) {
  state.side = side;
  $$('#sideToggle button').forEach((b) => b.classList.toggle('active', b.dataset.side === side));
  updateTicket();
}

function setOrderType(type) {
  state.orderType = type;
  $$('#orderType button').forEach((b) => b.classList.toggle('active', b.dataset.type === type));
  if (type === 'market') state.price = livePrice(state.symbol);
  $('#priceInput').value = Number(state.price).toFixed(activeMarket().dec > 4 ? activeMarket().dec : 2);
  updateTicket();
}

function applyLevels(levels, side) {
  state.price = levels.entry;
  state.sl = levels.sl;
  state.tp = levels.tp2 || levels.tp;
  state.side = side;
  state.orderType = 'limit';
  state.slMode = 'price';
  state.tpMode = 'price';
  $$('.tt-mode-tog button').forEach((b) => b.classList.toggle('active', b.dataset.mode === 'price'));
  $('#priceInput').value = Number(state.price).toFixed(activeMarket().dec > 4 ? activeMarket().dec : 2);
  $('#slInput').value = Number(state.sl).toFixed(activeMarket().dec > 4 ? activeMarket().dec : 2);
  $('#tpInput').value = Number(state.tp).toFixed(activeMarket().dec > 4 ? activeMarket().dec : 2);
  $$('#sideToggle button').forEach((b) => b.classList.toggle('active', b.dataset.side === side));
  $$('#orderType button').forEach((b) => b.classList.toggle('active', b.dataset.type === 'limit'));
  updateTicket();
}

function bracketPriceFromInput(raw, kind) {
  const entry = state.orderType === 'market' ? livePrice(state.symbol) : Number(state.price) || 0;
  const qty = entry > 0 ? (Number(state.cost) || 0) / entry : 0;
  if (!(raw > 0) || !(qty > 0)) return 0;
  const long = state.side === 'long';
  const distance = raw / qty;
  if (kind === 'sl') return long ? Math.max(0, entry - distance) : entry + distance;
  return long ? entry + distance : Math.max(0, entry - distance);
}

function setBracketMode(kind, mode) {
  const long = state.side === 'long';
  const entry = state.orderType === 'market' ? livePrice(state.symbol) : Number(state.price) || 0;
  const qty = entry > 0 ? (Number(state.cost) || 0) / entry : 0;
  const price = Number(kind === 'sl' ? state.sl : state.tp) || 0;
  state[kind === 'sl' ? 'slMode' : 'tpMode'] = mode;
  const input = $(kind === 'sl' ? '#slInput' : '#tpInput');
  if (price > 0 && qty > 0 && entry > 0) {
    if (mode === 'pnl') {
      const pnl = (price - entry) * (long ? 1 : -1) * qty;
      input.value = pnl.toFixed(2);
    } else {
      input.value = fmtPx(price).replace(/,/g, '');
    }
  }
  $$(`.tt-mode-tog[data-mode-for="${kind}"] button`).forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  updateTicket();
}

function readTicketInputs() {
  state.price = $('#priceInput').value === '' ? 0 : Number($('#priceInput').value);
  state.cost = $('#costInput').value === '' ? 0 : Number($('#costInput').value);
  state.lev = clamp(Number($('#levInput').value) || 1, 1, 50);
  const rawTp = $('#tpInput').value === '' ? 0 : Number($('#tpInput').value);
  const rawSl = $('#slInput').value === '' ? 0 : Number($('#slInput').value);
  state.tp = state.tpMode === 'pnl' ? bracketPriceFromInput(Math.abs(rawTp), 'tp') : rawTp;
  state.sl = state.slMode === 'pnl' ? bracketPriceFromInput(Math.abs(rawSl), 'sl') : rawSl;
  state.reduceOnly = $('#reduceOnly').checked;
  updateTicket();
}

/* ==========================================================================
   Place orders
   ========================================================================== */
function bracketValid(price, sl, tp, long) {
  if (sl > 0 && (long ? sl >= price : sl <= price)) return false;
  if (tp > 0 && (long ? tp <= price : tp >= price)) return false;
  return true;
}

function placeOrder() {
  const m = activeMarket();
  const long = state.side === 'long';
  const price = state.orderType === 'market' ? livePrice(m.sym) : Number(state.price) || 0;
  const cost = Number(state.cost) || 0;

  if (!(price > 0)) return toast('Enter a valid price.', 'warn');
  if (cost < 5) return toast('Enter an amount of at least $5.', 'warn');

  if (state.reduceOnly && !state.positions.some((p) => p.sym === m.sym && p.side === state.side)) {
    return toast(`No ${long ? 'long' : 'short'} ${m.base} position to reduce.`, 'warn');
  }
  if (state.sl > 0 || state.tp > 0) {
    if (!bracketValid(price, state.sl, state.tp, long)) {
      return toast('TP / SL are on the wrong side of entry.', 'error');
    }
  }

  if (state.orderType === 'market') {
    const pos = {
      id: `p-${Date.now()}`,
      sym: m.sym,
      side: state.side,
      cost,
      entry: price,
      lev: state.lev,
      sl: state.sl || 0,
      tp: state.tp || 0,
      auto: false,
    };
    state.positions.unshift(pos);
    renderPositions();
    renderAutopilot();
    switchDock('positions');
    toast(`${m.base}/USDT ${long ? 'LONG' : 'SHORT'} opened · ${fmtPx(price)}`);
  } else {
    const order = {
      id: `o-${Date.now()}`,
      sym: m.sym,
      type: state.orderType === 'stop' ? 'Stop' : 'Limit',
      side: state.side,
      price,
      cost,
      filled: 0,
      placed: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false }),
    };
    state.orders.unshift(order);
    renderOrders();
    switchDock('orders');
    toast(`${order.type} ${long ? 'buy' : 'sell'} order placed · ${m.base}/USDT`);
  }
  drawChart();
}

/* ==========================================================================
   Positions / orders / history
   ========================================================================== */
function positionPnl(p) {
  const mark = livePrice(p.sym);
  const qty = p.cost / p.entry;
  return p.side === 'long' ? (mark - p.entry) * qty : (p.entry - mark) * qty;
}

function renderPositions() {
  const body = $('#positionsBody');
  $('#posCount').textContent = state.positions.length;
  $('#positionsEmpty').hidden = state.positions.length > 0;
  body.innerHTML = state.positions.map((p) => {
    const m = marketBySym(p.sym);
    const mark = livePrice(p.sym);
    const pnl = positionPnl(p);
    const roe = (pnl / (p.cost / p.lev)) * 100;
    const liq = p.entry * (p.side === 'long' ? 1 - 0.9 / p.lev : 1 + 0.9 / p.lev);
    return `
      <tr data-position="${p.id}">
        <td class="sym">${m.base}/USDT${p.auto && state.autoRunning ? '<span class="tt-ap-tag">Auto</span>' : ''}</td>
        <td><span class="side-pill ${p.side}">${p.side === 'long' ? '▲ Long' : '▼ Short'} ${p.lev}×</span></td>
        <td class="col-size">${money(p.cost)}</td>
        <td class="col-entry">${fmtPx(p.entry, p.sym)}</td>
        <td class="col-mark" data-cell="mark-${p.id}">${fmtPx(mark, p.sym)}</td>
        <td class="col-liq down">${fmtPx(liq, p.sym)}</td>
        <td class="${pnl >= 0 ? 'up' : 'down'}" data-cell="pnl-${p.id}">${signedMoney(pnl)} <small>${pctText(roe, 1)}</small></td>
        <td class="col-tpsl"><span class="up">${p.tp ? fmtPx(p.tp, p.sym) : '—'}</span> / <span class="down">${p.sl ? fmtPx(p.sl, p.sym) : '—'}</span></td>
        <td>
          <div class="tt-row-actions">
            <button type="button" class="tt-mini-btn" data-act="modify" data-id="${p.id}">Modify</button>
            <button type="button" class="tt-mini-btn danger" data-act="close" data-id="${p.id}">Close</button>
          </div>
        </td>
      </tr>
    `;
  }).join('');
  updateEquity();
}

function updatePositionCells() {
  state.positions.forEach((p) => {
    const pnl = positionPnl(p);
    const roe = (pnl / (p.cost / p.lev)) * 100;
    const markCell = document.querySelector(`[data-cell="mark-${p.id}"]`);
    const pnlCell = document.querySelector(`[data-cell="pnl-${p.id}"]`);
    if (markCell) markCell.textContent = fmtPx(livePrice(p.sym), p.sym);
    if (pnlCell) {
      pnlCell.className = pnl >= 0 ? 'up' : 'down';
      pnlCell.innerHTML = `${signedMoney(pnl)} <small>${pctText(roe, 1)}</small>`;
    }
  });
  updateEquity();
}

function updateEquity() {
  const auto = state.positions.find((p) => p.auto && state.autoRunning);
  if (auto) {
    const pnl = positionPnl(auto);
    const cell = $('#autoPnl');
    if (cell) {
      cell.textContent = signedMoney(pnl);
      cell.className = pnl >= 0 ? 'up' : 'down';
    }
  }
}

function renderAssets() {
  const grid = $('#assetsGrid');
  if (!grid) return;
  const solQty = 18.09;
  const ethQty = 0.52;
  const rows = [
    { coin: 'USDT', amount: acct().balance, usd: acct().balance, dec: 2, note: 'Available balance' },
    { coin: 'SOL', amount: solQty, usd: solQty * livePrice('SOLUSDT'), dec: 4, note: 'Spot wallet' },
    { coin: 'ETH', amount: ethQty, usd: ethQty * livePrice('ETHUSDT'), dec: 4, note: 'Spot wallet' },
  ];
  const total = rows.reduce((sum, r) => sum + r.usd, 0) || 1;
  grid.innerHTML = rows.map((r) => `
    <div class="tt-asset-card">
      <div class="tt-asset-head"><strong>${r.coin}</strong><span>${r.note}</span></div>
      <div class="tt-asset-amt">${r.amount.toLocaleString('en-US', { maximumFractionDigits: r.dec })}</div>
      <div class="tt-asset-sub">$${r.usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} · ${((r.usd / total) * 100).toFixed(1)}%</div>
      <div class="tt-asset-bar"><span style="width:${Math.max(4, (r.usd / total) * 100)}%"></span></div>
    </div>
  `).join('');
}

function renderOrders() {
  $('#ordCount').textContent = state.orders.length;
  $('#ordersEmpty').hidden = state.orders.length > 0;
  $('#ordersBody').innerHTML = state.orders.map((o) => {
    const m = marketBySym(o.sym);
    return `
      <tr>
        <td class="sym">${m.base}/USDT</td>
        <td>${o.type}</td>
        <td><span class="side-pill ${o.side}">${o.side === 'long' ? 'Buy' : 'Sell'}</span></td>
        <td>${fmtPx(o.price, o.sym)}</td>
        <td class="col-cost">${money(o.cost)}</td>
        <td>${o.filled}%</td>
        <td class="col-placed">${o.placed}</td>
        <td><button type="button" class="tt-mini-btn danger" data-act="cancel" data-id="${o.id}">Cancel</button></td>
      </tr>
    `;
  }).join('');
}

function renderHistory() {
  $('#historyBody').innerHTML = state.history.map((h) => {
    const m = marketBySym(h.sym);
    return `
      <tr>
        <td class="sym">${m.base}/USDT</td>
        <td><span class="side-pill ${h.side === 'long' ? 'long' : 'short'}">${h.side === 'long' ? 'Buy' : 'Sell'}</span></td>
        <td>${fmtPx(h.entry, h.sym)}</td>
        <td>${fmtPx(h.exit, h.sym)}</td>
        <td class="col-size">${money(h.size, 0)}</td>
        <td class="${h.pnl >= 0 ? 'up' : 'down'}">${signedMoney(h.pnl)}</td>
        <td class="col-closed">${h.closed}</td>
      </tr>
    `;
  }).join('');
}

/* ==========================================================================
   Alerts
   ========================================================================== */
function renderAlerts() {
  $('#alertCount').textContent = state.alerts.length;
  const list = $('#alertList');
  if (!state.alerts.length) {
    list.innerHTML = '<div class="tt-empty">No active price alerts.</div>';
    return;
  }
  list.innerHTML = state.alerts.map((a) => {
    const m = marketBySym(a.sym);
    return `
      <div class="tt-alert-row">
        <span class="sym">${m.base}/USDT</span>
        <span class="price">${fmtPx(a.price, a.sym)}</span>
        <span class="dir ${a.dir}">${a.dir === 'above' ? 'Above' : 'Below'}</span>
        <span class="time">${a.time}</span>
        <button type="button" class="del" data-act="del-alert" data-id="${a.id}" title="Delete alert"><i class="fa-solid fa-xmark"></i></button>
      </div>
    `;
  }).join('');
}

function addAlert() {
  const raw = $('#alertSymbol').value.trim().toUpperCase();
  const price = Number($('#alertPrice').value);
  if (!raw) return toast('Enter a symbol.', 'warn');
  if (!(price > 0)) return toast('Enter a target price.', 'warn');
  const sym = raw.endsWith('USDT') ? raw : `${raw}USDT`;
  const m = MARKETS.find((x) => x.sym === sym);
  if (!m) return toast(`No market found for ${raw}.`, 'error');
  state.alerts.unshift({
    id: `a-${Date.now()}`,
    sym,
    price,
    dir: state.alertDir,
    time: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false }),
  });
  $('#alertPrice').value = '';
  renderAlerts();
  toast(`Alert set · ${m.base}/USDT ${state.alertDir} ${fmtPx(price, sym)}`);
}

/* ==========================================================================
   Autopilot
   ========================================================================== */
function renderAutopilot() {
  const auto = state.positions.find((p) => p.auto) && state.autoRunning;
  const card = $('#autoCard');
  $('#autoEmpty').hidden = Boolean(auto);
  card.hidden = !auto;
  $('#autoBadge').textContent = state.autoRunning ? 'ON' : 'OFF';
  $('#autoBadge').classList.toggle('tt-badge-on', state.autoRunning);
  if (!auto) return;

  const p = state.positions.find((x) => x.auto);
  const m = marketBySym(p.sym);
  const mark = livePrice(p.sym);
  const pnl = positionPnl(p);
  const entry = p.entry;
  const sl = p.sl || entry * 0.97;
  const tp2 = p.tp || entry * 1.05;
  const tp1 = entry + (tp2 - entry) * 0.6;
  const fill = clamp(((mark - sl) / (tp2 - sl)) * 100, 0, 100);

  $('#autoTitle').textContent = `${m.base}/USDT · ${p.side === 'long' ? 'Long' : 'Short'} ${p.lev}×`;
  $('#autoEntry').textContent = fmtPx(entry);
  $('#autoSl').textContent = fmtPx(sl);
  $('#autoTp1').textContent = fmtPx(tp1);
  $('#autoTp2').textContent = fmtPx(tp2);
  $('#autoPnl').textContent = signedMoney(pnl);
  $('#autoPnl').className = pnl >= 0 ? 'up' : 'down';
  $('#autoFill').style.width = `${fill}%`;
  $('#autoStatus').textContent = 'Running';
}

/* ==========================================================================
   Signal pane
   ========================================================================== */
function renderSignal() {
  const m = activeMarket();
  const levels = signalLevels(m, m.dir);
  const rr = Math.abs(levels.tp2 - levels.entry) / Math.abs(levels.entry - levels.sl);
  $('#signalScore').textContent = m.score;
  $('#signalTitle').textContent = m.setup;
  $('#signalMeta').textContent = `${m.base}/USDT · ${state.tf} · 2 min ago`;
  $('#signalTags').innerHTML = m.tags.map((t) => `<span>${esc(t)}</span>`).join('');
  $('#sigEntry').textContent = fmtPx(levels.entry);
  $('#sigSl').textContent = fmtPx(levels.sl);
  $('#sigTp1').textContent = fmtPx(levels.tp1);
  $('#sigTp2').textContent = fmtPx(levels.tp2);
  $('#sigRR').textContent = `1 : ${rr.toFixed(1)}`;
  $('#signalRing').style.strokeDashoffset = `${119.4 * (1 - m.score / 100)}`;
  const riskPct = 100 / (1 + rr);
  const bar = document.querySelector('.tt-rr-bar');
  if (bar) {
    bar.querySelector('.risk').style.width = `${riskPct}%`;
    bar.querySelector('.reward').style.width = `${100 - riskPct}%`;
  }
}

/* ==========================================================================
   AI pane
   ========================================================================== */
function runAI() {
  const btn = $('#aiRunBtn');
  if (btn.classList.contains('loading')) return;
  btn.classList.add('loading');
  btn.innerHTML = '<i class="fa-solid fa-circle-notch"></i> Analyzing…';
  $('#aiResult').hidden = true;

  setTimeout(() => {
    btn.classList.remove('loading');
    btn.innerHTML = '<i class="fa-solid fa-wand-magic-sparkles"></i> Analyze with AI';
    const m = activeMarket();
    const levels = signalLevels(m, m.dir);
    const long = m.dir !== 'short';
    const result = {
      dir: long ? 'LONG' : 'SHORT',
      long,
      conf: 68 + (m.score % 13),
      entry: livePrice(m.sym),
      sl: levels.sl,
      tp: levels.tp2,
      rr: (Math.abs(levels.tp2 - levels.entry) / Math.abs(levels.entry - levels.sl)).toFixed(1),
      reason: long
        ? 'Momentum is turning up from oversold territory with expanding volume. The 20 EMA has been reclaimed and the higher-timeframe bias remains constructive, favouring a measured move toward the prior swing high.'
        : 'Price rejected the 50 EMA and printed a lower high with rising sell volume. Momentum favours a retest of the recent range low, with invalidation above the swing high.',
    };
    state.aiResult = result;
    $('#aiDir').textContent = `${long ? '▲' : '▼'} ${result.dir}`;
    $('#aiDir').className = `tt-ai-dir ${long ? 'long' : 'short'}`;
    $('#aiConf').textContent = `${result.conf}% confidence`;
    $('#aiEntry').textContent = fmtPx(result.entry);
    $('#aiSl').textContent = fmtPx(result.sl);
    $('#aiTp').textContent = fmtPx(result.tp);
    $('#aiRR').textContent = `1 : ${result.rr}`;
    $('#aiReason').textContent = result.reason;
    $('#aiResult').hidden = false;
    toast('AI analysis ready');
  }, 1300);
}

/* ==========================================================================
   Symbol switching
   ========================================================================== */
function selectSymbol(sym) {
  if (!MARKETS.some((m) => m.sym === sym)) return;
  state.symbol = sym;
  state.candles = generateCandles(sym, state.tf);
  const m = activeMarket();
  const levels = signalLevels(m, m.dir);
  state.price = levels.entry;
  state.sl = levels.sl;
  state.tp = levels.tp2;
  state.slMode = 'price';
  state.tpMode = 'price';
  state.side = m.dir;
  $$('#sideToggle button').forEach((b) => b.classList.toggle('active', b.dataset.side === m.dir));
  $$('.tt-mode-tog button').forEach((b) => b.classList.toggle('active', b.dataset.mode === 'price'));
  state.crosshair = null;
  state.aiResult = null;
  $('#aiResult').hidden = true;
  $('#priceInput').value = Number(state.price).toFixed(m.dec > 4 ? m.dec : 2);
  $('#slInput').value = Number(state.sl).toFixed(m.dec > 4 ? m.dec : 2);
  $('#tpInput').value = Number(state.tp).toFixed(m.dec > 4 ? m.dec : 2);
  $('#alertSymbol').value = m.base;
  closeSymbolPop();
  renderStrip();
  renderSignal();
  updateTicket();
  resetLegend();
  drawChart();
}

/* ==========================================================================
   Dock / tabs
   ========================================================================== */
function switchDock(pane) {
  state.dockPane = pane;
  $$('#dockTabs .tt-dock-tab').forEach((b) => b.classList.toggle('active', b.dataset.pane === pane));
  $$('.tt-dock-pane').forEach((p) => p.classList.toggle('active', p.dataset.pane === pane));
  state.dockCollapsed = false;
  $('#dock').classList.remove('collapsed');
  $('#dockToggle').innerHTML = '<i class="fa-solid fa-chevron-down"></i>';
  $('#dockToggle').title = 'Collapse panel';
  if (pane === 'autopilot') renderAutopilot();
  if (pane === 'assets') renderAssets();
  setTimeout(resizeChart, 240);
}
function switchTicket(tab) {
  state.ticketTab = tab;
  $$('#ticketTabs button').forEach((b) => b.classList.toggle('active', b.dataset.ticket === tab));
  $$('.tt-ticket-pane').forEach((p) => p.classList.toggle('active', p.dataset.pane === tab));
}

/* ==========================================================================
   Modals
   ========================================================================== */
function openCloseModal(id) {
  const p = state.positions.find((x) => x.id === id);
  if (!p) return;
  state.closeTarget = id;
  const m = marketBySym(p.sym);
  const pnl = positionPnl(p);
  $('#closeTitle').textContent = `Close ${m.base}/USDT ${p.side}?`;
  $('#closeCopy').innerHTML = `A market order will close <b>${money(p.cost)}</b> of ${m.base}/USDT at the best available price.`;
  $('#closeSize').textContent = money(p.cost);
  $('#closePnl').textContent = signedMoney(pnl);
  $('#closePnl').className = pnl >= 0 ? 'up' : 'down';
  openModal('closeModal');
}
function confirmClose() {
  const id = state.closeTarget;
  const p = state.positions.find((x) => x.id === id);
  if (!p) return closeModal('closeModal');
  state.positions = state.positions.filter((x) => x.id !== id);
  if (p.auto) state.autoRunning = false;
  state.closeTarget = null;
  closeModal('closeModal');
  renderPositions();
  renderAutopilot();
  drawChart();
  toast(`${marketBySym(p.sym).base}/USDT position closed`);
}

function openModifyModal(id) {
  const p = state.positions.find((x) => x.id === id);
  if (!p) return;
  state.modifyTarget = id;
  const m = marketBySym(p.sym);
  $('#modifyTitle').textContent = `Modify ${m.base}/USDT ${p.side}`;
  $('#modalSl').value = p.sl ? fmtPx(p.sl, p.sym).replace(/,/g, '') : '';
  $('#modalTp').value = p.tp ? fmtPx(p.tp, p.sym).replace(/,/g, '') : '';
  $('#modifyHint').textContent = p.side === 'long'
    ? 'Stop must sit below entry and take profit above entry.'
    : 'Stop must sit above entry and take profit below entry.';
  $('#modifyHint').style.color = '';
  openModal('modifyModal');
}
function saveModify() {
  const p = state.positions.find((x) => x.id === state.modifyTarget);
  if (!p) return closeModal('modifyModal');
  const sl = Number($('#modalSl').value) || 0;
  const tp = Number($('#modalTp').value) || 0;
  const long = p.side === 'long';
  if ((sl > 0 && (long ? sl >= p.entry : sl <= p.entry)) || (tp > 0 && (long ? tp <= p.entry : tp >= p.entry))) {
    $('#modifyHint').style.color = 'var(--red)';
    return;
  }
  p.sl = sl;
  p.tp = tp;
  closeModal('modifyModal');
  renderPositions();
  renderAutopilot();
  drawChart();
  toast('Stop / target updated');
}

/* ==========================================================================
   Account
   ========================================================================== */
function renderAccount() {
  const a = acct();
  $('#feedState').innerHTML = `<i class="fa-solid fa-circle-check"></i> ${a.env === 'Demo' ? 'Demo data' : 'Live data'}`;
  document.querySelector('.tt-account .tt-conn-dot').style.background = a.env === 'Demo' ? 'var(--amber)' : 'var(--green)';
  $('#stripVenue').textContent = `${a.venue} · Perpetual`;
  $('#chartVenue').textContent = `${a.venue} · Perp`;
  updateTicket();
  updateEquity();
  renderAssets();
}

/* ==========================================================================
   Funding countdown
   ========================================================================== */
function updateFundingTimer() {
  const now = new Date();
  const next = new Date(now);
  next.setUTCHours(Math.floor(now.getUTCHours() / 8) * 8 + 8, 0, 0, 0);
  if (next <= now) next.setUTCHours(next.getUTCHours() + 8);
  const diff = next - now;
  const hh = String(Math.floor(diff / 3600000)).padStart(2, '0');
  const mm = String(Math.floor((diff % 3600000) / 60000)).padStart(2, '0');
  const ss = String(Math.floor((diff % 60000) / 1000)).padStart(2, '0');
  $('#fundingTimer').textContent = `${hh}:${mm}:${ss}`;
}

/* ==========================================================================
   Live ticks
   ========================================================================== */
function tick() {
  const m = activeMarket();
  const sym = m.sym;
  const current = livePrice(sym);
  const delta = (Math.random() - 0.48) * current * 0.0009;
  const next = Math.max(current * 0.5, current + delta);
  state.live[sym] = next;

  const candle = state.candles[state.candles.length - 1];
  if (candle) {
    candle.c = next;
    candle.h = Math.max(candle.h, next);
    candle.l = Math.min(candle.l, next);
  }

  renderStrip();
  updateTicket();
  updatePositionCells();
  renderAutopilot();
  drawChart();
  if (!state.crosshair) resetLegend();
  if (!state.dockCollapsed && state.dockPane === 'assets') renderAssets();
}

/* ==========================================================================
   Event bindings
   ========================================================================== */
function bindEvents() {
  // Symbol picker
  $('#symbolBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    if ($('#symbolPop').hidden) openSymbolPop();
    else closeSymbolPop();
  });
  $('#symbolSearch').addEventListener('input', (e) => renderSymbolList(e.target.value));
  $('#symbolList').addEventListener('click', (e) => {
    const item = e.target.closest('[data-sym]');
    if (item) selectSymbol(item.dataset.sym);
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.tt-symbol-wrap')) closeSymbolPop();
  });

  // Chart toolbar
  $('#tfGroup').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tf]');
    if (!btn || btn.dataset.tf === state.tf) return;
    state.tf = btn.dataset.tf;
    state.candles = generateCandles(state.symbol, state.tf);
    $$('#tfGroup button').forEach((b) => b.classList.toggle('active', b === btn));
    state.crosshair = null;
    resetLegend();
    drawChart();
    renderSignal();
  });
  $('#emaToggle').addEventListener('click', () => {
    state.ema = !state.ema;
    $('#emaToggle').classList.toggle('active', state.ema);
    drawChart();
  });
  $('#volToggle').addEventListener('click', () => {
    state.vol = !state.vol;
    $('#volToggle').classList.toggle('active', state.vol);
    drawChart();
  });
  $('#expandChart').addEventListener('click', () => {
    state.chartExpanded = !state.chartExpanded;
    $('#chartPanel').classList.toggle('expanded', state.chartExpanded);
    $('#expandChart').innerHTML = state.chartExpanded
      ? '<i class="fa-solid fa-compress"></i>'
      : '<i class="fa-solid fa-expand"></i>';
    setTimeout(resizeChart, 240);
  });

  // Chart crosshair
  canvas.addEventListener('mousemove', (e) => {
    if (!chartGeom) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const g = chartGeom;
    if (x < g.plotL || x > g.plotR || y < g.top || y > g.top + g.priceH) {
      if (state.crosshair) {
        state.crosshair = null;
        resetLegend();
        drawChart();
      }
      return;
    }
    const idx = clamp(Math.floor((x - g.plotL) / g.xStep), 0, g.n - 1);
    state.crosshair = { idx, y };
    updateLegend(idx);
    drawChart();
  });
  canvas.addEventListener('mouseleave', () => {
    state.crosshair = null;
    resetLegend();
    drawChart();
  });
  new ResizeObserver(() => resizeChart()).observe($('#chartBody'));

  // Dock
  $('#dockTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pane]');
    if (btn) switchDock(btn.dataset.pane);
  });
  $('#dockToggle').addEventListener('click', () => {
    state.dockCollapsed = !state.dockCollapsed;
    $('#dock').classList.toggle('collapsed', state.dockCollapsed);
    $('#dockToggle').innerHTML = state.dockCollapsed
      ? '<i class="fa-solid fa-chevron-up"></i>'
      : '<i class="fa-solid fa-chevron-down"></i>';
    $('#dockToggle').title = state.dockCollapsed ? 'Expand panel' : 'Collapse panel';
    setTimeout(resizeChart, 240);
  });

  // Ticket tabs
  $('#ticketTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ticket]');
    if (btn) switchTicket(btn.dataset.ticket);
  });

  // Side / order type
  $('#sideToggle').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-side]');
    if (btn) setSide(btn.dataset.side);
  });
  $('#orderType').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-type]');
    if (btn) setOrderType(btn.dataset.type);
  });
  $('#priceInput').addEventListener('input', readTicketInputs);
  $('#costInput').addEventListener('input', readTicketInputs);
  $('#levInput').addEventListener('input', (e) => {
    state.lev = clamp(Number(e.target.value) || 1, 1, 50);
    $('#levRange').value = state.lev;
    updateTicket();
  });
  $('#levRange').addEventListener('input', (e) => {
    state.lev = clamp(Number(e.target.value) || 1, 1, 50);
    $('#levInput').value = state.lev;
    updateTicket();
  });
  $('#midBtn').addEventListener('click', () => {
    state.price = livePrice(state.symbol);
    $('#priceInput').value = Number(state.price).toFixed(activeMarket().dec > 4 ? activeMarket().dec : 2);
    if (state.orderType === 'market') setOrderType('limit');
    updateTicket();
  });
  $('#pctRow').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pct]');
    if (!btn) return;
    const value = acct().balance * Number(btn.dataset.pct);
    $('#costInput').value = value.toFixed(2);
    readTicketInputs();
  });
  $('#tpInput').addEventListener('input', readTicketInputs);
  $('#slInput').addEventListener('input', readTicketInputs);
  $('#reduceOnly').addEventListener('change', readTicketInputs);
  $('#placeBtn').addEventListener('click', placeOrder);

  // Positions / orders actions
  $('#positionsBody').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    if (btn.dataset.act === 'close') openCloseModal(btn.dataset.id);
    if (btn.dataset.act === 'modify') openModifyModal(btn.dataset.id);
  });
  $('#ordersBody').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act="cancel"]');
    if (!btn) return;
    const order = state.orders.find((o) => o.id === btn.dataset.id);
    state.orders = state.orders.filter((o) => o.id !== btn.dataset.id);
    renderOrders();
    if (order) toast(`${order.type} order cancelled`, 'warn');
  });

  // Alerts
  $('#alertDir').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-dir]');
    if (!btn) return;
    state.alertDir = btn.dataset.dir;
    $$('#alertDir button').forEach((b) => b.classList.toggle('active', b === btn));
  });
  $('#addAlertBtn').addEventListener('click', addAlert);
  $('#alertList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act="del-alert"]');
    if (!btn) return;
    state.alerts = state.alerts.filter((a) => a.id !== btn.dataset.id);
    renderAlerts();
    toast('Alert removed', 'warn');
  });
  // Ticket symbol + bracket modes
  $('#ticketSymbolSelect').addEventListener('change', (e) => selectSymbol(e.target.value));
  $$('.tt-mode-tog').forEach((tog) => {
    tog.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-mode]');
      if (btn && !btn.classList.contains('active')) setBracketMode(tog.dataset.modeFor, btn.dataset.mode);
    });
  });

  // Autopilot
  $('#stopAutoBtn').addEventListener('click', () => {
    const p = state.positions.find((x) => x.auto);
    if (p) p.auto = false;
    state.autoRunning = false;
    renderPositions();
    renderAutopilot();
    toast('Autopilot stopped', 'warn');
  });

  // Signal / AI apply
  $('#useSignalBtn').addEventListener('click', () => {
    const m = activeMarket();
    const levels = signalLevels(m, m.dir);
    applyLevels(levels, m.dir);
    switchTicket('trade');
    toast(`Signal applied · ${m.base}/USDT ${m.dir === 'long' ? 'long' : 'short'}`);
  });
  $('#aiApplyBtn').addEventListener('click', () => {
    if (!state.aiResult) return;
    applyLevels({ entry: state.aiResult.entry, sl: state.aiResult.sl, tp2: state.aiResult.tp }, state.aiResult.long ? 'long' : 'short');
    switchTicket('trade');
    toast('AI plan applied to ticket');
  });
  $('#aiRunBtn').addEventListener('click', runAI);

  // Modals
  $('#confirmCloseBtn').addEventListener('click', confirmClose);
  $('#saveModifyBtn').addEventListener('click', saveModify);
  document.addEventListener('click', (e) => {
    const close = e.target.closest('[data-close]');
    if (close) closeModal(close.dataset.close);
    if (e.target.classList.contains('modal-backdrop')) closeModal(e.target.id);
  });

  // Account
  $('#accountSelect').addEventListener('change', (e) => {
    state.accountId = e.target.value;
    renderAccount();
    toast(`Switched to ${acct().label}`);
  });

  // Keyboard
  document.addEventListener('keydown', (e) => {
    const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      if (state.ticketTab !== 'trade') switchTicket('trade');
      placeOrder();
      return;
    }
    if (e.key === 'Escape') {
      if (document.querySelector('.modal-backdrop.open')) closeAllModals();
      else if (!$('#symbolPop').hidden) closeSymbolPop();
      else if (state.chartExpanded) {
        state.chartExpanded = false;
        $('#chartPanel').classList.remove('expanded');
        $('#expandChart').innerHTML = '<i class="fa-solid fa-expand"></i>';
        setTimeout(resizeChart, 240);
      }
      return;
    }
    if (typing) return;
    if (e.key === '/') {
      e.preventDefault();
      openSymbolPop();
    }
    if (e.key.toLowerCase() === 'b') setSide('long');
    if (e.key.toLowerCase() === 's') setSide('short');
  });
}

function renderTicketSymbols() {
  const sel = $('#ticketSymbolSelect');
  if (!sel) return;
  sel.innerHTML = MARKETS.map((m) => `<option value="${m.sym}">${m.base}/USDT</option>`).join('');
  sel.value = state.symbol;
}

/* ==========================================================================
   Init
   ========================================================================== */
function init() {
  state.candles = generateCandles(state.symbol, state.tf);
  renderStrip();
  renderSymbolList();
  renderTicketSymbols();
  updateTicket();
  renderSignal();
  renderPositions();
  renderOrders();
  renderAlerts();
  renderAutopilot();
  renderAccount();
  resetLegend();
  updateFundingTimer();
  bindEvents();
  requestAnimationFrame(() => {
    resizeChart();
    resetLegend();
  });
  setInterval(tick, 2300);
  setInterval(updateFundingTimer, 1000);
}

init();

