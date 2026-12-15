/* ==========================================================================
   SCANR — DASHBOARD (design-v3 prototype)
   Portfolio chart, allocation, live market pulse, positions/orders, clock
   and quick actions. All data is local and simulated.
   ========================================================================== */
(function () {
  'use strict';

  const TOTAL = 50304.19;
  const AVAILABLE = 18240.55;
  const MARGIN_USED = 32063.64;
  const BASE_PNL = 527.7;

  const RANGES = {
    '1D': { start: 49761.89, label: 'last 24 hours' },
    '7D': { start: 47636.45, label: 'last 7 days' },
    '30D': { start: 46000.0, label: 'last 30 days' },
    '1Y': { start: 36500.0, label: 'last year' },
  };

  const MARKETS = {
    majors: [
      { symbol: 'BTCUSDT', base: 'BTC', name: 'Bitcoin', price: 97240, chg: 2.76 },
      { symbol: 'ETHUSDT', base: 'ETH', name: 'Ethereum', price: 3650, chg: -3.01 },
      { symbol: 'SOLUSDT', base: 'SOL', name: 'Solana', price: 142.35, chg: 1.75 },
      { symbol: 'BNBUSDT', base: 'BNB', name: 'BNB', price: 692.4, chg: -0.24 },
      { symbol: 'XRPUSDT', base: 'XRP', name: 'XRP', price: 1.482, chg: 1.05 },
    ],
    gainers: [
      { symbol: 'SUIUSDT', base: 'SUI', name: 'Sui', price: 3.652, chg: 8.42 },
      { symbol: 'PEPEUSDT', base: 'PEPE', name: 'Pepe', price: 0.0000182, chg: 11.28 },
      { symbol: 'WIFUSDT', base: 'WIF', name: 'dogwifhat', price: 2.662, chg: 9.14 },
      { symbol: 'AVAXUSDT', base: 'AVAX', name: 'Avalanche', price: 32.7, chg: 6.31 },
      { symbol: 'LINKUSDT', base: 'LINK', name: 'Chainlink', price: 18.42, chg: 5.08 },
    ],
  };

  const POSITIONS = [
    { symbol: 'BTCUSDT', base: 'BTC', name: 'Bitcoin', side: 'long', lev: 5, qty: 0.168, entry: 95840.2, size: 16101.12, mark: 97240 },
    { symbol: 'ETHUSDT', base: 'ETH', name: 'Ethereum', side: 'short', lev: 3, qty: 1.8, entry: 3742.5, size: 6736.5, mark: 3650 },
    { symbol: 'SOLUSDT', base: 'SOL', name: 'Solana', side: 'long', lev: 5, qty: 40, entry: 139.2, size: 5568, mark: 142.35 },
  ];

  const ORDERS = [
    { symbol: 'ETHUSDT', base: 'ETH', name: 'Ethereum', side: 'buy', type: 'Limit', price: 3520, size: 4000, status: 'Working' },
    { symbol: 'BTCUSDT', base: 'BTC', name: 'Bitcoin', side: 'sell', type: 'Stop', price: 94100, size: 8000, status: 'Working' },
  ];

  const SPOT = [
    { symbol: 'BTCUSDT', base: 'BTC', name: 'Bitcoin', amount: '0.0942', value: 9159.97, chg: 1.57 },
    { symbol: 'ETHUSDT', base: 'ETH', name: 'Ethereum', amount: '1.2400', value: 4526, chg: 3.2 },
    { symbol: 'USDT', base: 'USDT', name: 'Tether', amount: '10,348.28', value: 10348.28, chg: 0 },
    { symbol: 'SOLUSDT', base: 'SOL', name: 'Solana', amount: '18.4000', value: 2619, chg: 5.4 },
  ];

  const state = {
    range: '7D',
    positionTab: 'futures',
    marketTab: 'majors',
    tick: 0,
    toastTimer: null,
  };

  const el = {
    clock: document.getElementById('dashClock'),
    chart: document.getElementById('portfolioChart'),
    portfolioValue: document.getElementById('portfolioValue'),
    portfolioChange: document.getElementById('portfolioChange'),
    donutTotal: document.getElementById('donutTotal'),
    rangeGroup: document.getElementById('rangeGroup'),
    positionTabs: document.getElementById('positionTabs'),
    positionTable: document.getElementById('positionTable'),
    marketTabs: document.getElementById('marketTabs'),
    marketList: document.getElementById('marketList'),
    metricPnl: document.getElementById('metricPnl'),
    metricEquity: document.getElementById('metricEquity'),
    metricEquityPct: document.getElementById('metricEquityPct'),
    metricAvailable: document.getElementById('metricAvailable'),
    refresh: document.getElementById('refreshBtn'),
    toast: document.getElementById('toast'),
  };

  /* ------------------------------------------------------------------------
     Helpers
     ------------------------------------------------------------------------ */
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

  function buildCurve(key, target, count = 56) {
    const rand = random(hash(key));
    const values = [100];
    let value = 100;
    for (let i = 1; i < count; i += 1) {
      const progress = i / (count - 1);
      const wave = Math.sin(progress * Math.PI * (2.2 + rand() * 1.2)) * (0.2 + rand() * 0.45);
      value = Math.max(30, value + (rand() - 0.5) * 0.95 + wave + target / (count - 1));
      values.push(value);
    }
    const offset = 100 + target - values[values.length - 1];
    return values.map((point, index) => point + offset * (index / (count - 1)));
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

  function fmtPrice(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    if (n >= 1000) return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (n >= 10) return n.toFixed(2);
    if (n >= 1) return n.toFixed(3);
    if (n >= 0.01) return n.toFixed(4);
    return n.toFixed(6);
  }

  function fmtPct(value, dec = 2) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    return `${n >= 0 ? '+' : ''}${n.toFixed(dec)}%`;
  }

  function fmtAxisMoney(value) {
    if (value >= 1000) return `$${(value / 1000).toFixed(1)}K`;
    return `$${value.toFixed(0)}`;
  }

  function fmtCompact(value) {
    if (value >= 1000) return `$${(value / 1000).toFixed(1)}K`;
    return `$${value.toFixed(0)}`;
  }

  function showToast(message) {
    el.toast.textContent = message;
    el.toast.classList.add('show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => el.toast.classList.remove('show'), 2300);
  }

  /* ------------------------------------------------------------------------
     Portfolio chart
     ------------------------------------------------------------------------ */
  function rangeValues(key) {
    const range = RANGES[key];
    const pct = ((TOTAL - range.start) / range.start) * 100;
    return buildCurve(`portfolio-${key}`, pct, 56).map((value) => (range.start * value) / 100);
  }

  function rangeLabels(key) {
    const now = new Date();
    const days = key === '1D' ? [0.75, 0.5, 0.25, 0] : key === '7D' ? [6, 4, 2, 0] : key === '30D' ? [30, 20, 10, 0] : [365, 243, 121, 0];
    return days.map((offset) => {
      const date = new Date(now.getTime() - offset * 86400000);
      if (key === '1D') return date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
      if (key === '1Y') return date.toLocaleDateString('en-US', { month: 'short' });
      return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    });
  }

  function drawPortfolio() {
    const canvas = el.chart;
    if (!canvas) return;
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

    const values = rangeValues(state.range);
    const pad = { l: 4, r: 58, t: 15, b: 21 };
    const plotW = width - pad.l - pad.r;
    const plotH = height - pad.t - pad.b;
    let min = Math.min(...values);
    let max = Math.max(...values);
    const span = max - min || 1;
    min -= span * 0.09;
    max += span * 0.09;
    const x = (index) => pad.l + (index / (values.length - 1)) * plotW;
    const y = (value) => pad.t + (1 - (value - min) / (max - min)) * plotH;
    const color = '#22c585';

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

    ctx.fillStyle = 'rgba(150,161,180,0.7)';
    ctx.font = '500 9.5px "IBM Plex Mono", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= 3; i += 1) {
      const value = max - ((max - min) * i) / 3;
      ctx.fillText(fmtAxisMoney(value), pad.l + plotW + 8, pad.t + (plotH / 3) * i);
    }

    ctx.save();
    ctx.setLineDash([3, 4]);
    ctx.strokeStyle = 'rgba(255,255,255,0.13)';
    ctx.beginPath();
    ctx.moveTo(pad.l, y(values[0]));
    ctx.lineTo(pad.l + plotW, y(values[0]));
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
    gradient.addColorStop(0, 'rgba(34,197,133,0.24)');
    gradient.addColorStop(1, 'rgba(34,197,133,0)');
    ctx.fillStyle = gradient;
    ctx.fill();

    ctx.beginPath();
    values.forEach((value, index) => {
      if (index) ctx.lineTo(x(index), y(value));
      else ctx.moveTo(x(index), y(value));
    });
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.7;
    ctx.lineJoin = 'round';
    ctx.shadowColor = color;
    ctx.shadowBlur = 7;
    ctx.stroke();
    ctx.shadowBlur = 0;

    const endX = x(values.length - 1);
    const endY = y(values[values.length - 1]);
    ctx.save();
    ctx.shadowColor = color;
    ctx.shadowBlur = 10;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(endX, endY, 2.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.fillStyle = 'rgba(150,161,180,0.65)';
    ctx.font = '500 9.5px "IBM Plex Mono", monospace';
    ctx.textBaseline = 'top';
    rangeLabels(state.range).forEach((label, i) => {
      const pointX = pad.l + (plotW * i) / 3;
      ctx.textAlign = i === 0 ? 'left' : i === 3 ? 'right' : 'center';
      ctx.fillText(label, pointX, pad.t + plotH + 5);
    });
  }

  function setRange(key) {
    state.range = key;
    const range = RANGES[key];
    const change = TOTAL - range.start;
    const pct = (change / range.start) * 100;
    el.portfolioChange.className = change >= 0 ? 'up' : 'down';
    el.portfolioChange.innerHTML = `${fmtSigned(change)} &middot; ${fmtPct(pct)} <span class="dsh-range-label">${range.label}</span>`;
    el.rangeGroup.querySelectorAll('button').forEach((button) => button.classList.toggle('active', button.dataset.range === key));
    drawPortfolio();
  }

  /* ------------------------------------------------------------------------
     Positions / orders
     ------------------------------------------------------------------------ */
  function positionPnl(position) {
    return (position.mark - position.entry) * position.qty * (position.side === 'long' ? 1 : -1);
  }

  function totalPnl() {
    return POSITIONS.reduce((sum, position) => sum + positionPnl(position), 0);
  }

  function syncMarks() {
    const all = [...MARKETS.majors, ...MARKETS.gainers];
    POSITIONS.forEach((position) => {
      const market = all.find((item) => item.symbol === position.symbol);
      if (market) position.mark = market.price;
    });
  }

  function updatePnlMetric() {
    const pnl = totalPnl();
    el.metricPnl.textContent = fmtSigned(pnl);
    el.metricPnl.className = pnl >= 0 ? 'up' : 'down';
  }

  function coinCell(symbol, base, name, sub) {
    const pair = symbol === 'USDT'
      ? 'USDT'
      : symbol.endsWith('USDT') ? symbol.replace('USDT', '/USDT') : symbol;
    return `<div class="dsh-coin-cell"><img src="icons/${base.toLowerCase()}.png" alt="" /><span><b>${pair}</b><small>${sub || name}</small></span></div>`;
  }

  function renderPositions() {
    if (state.positionTab === 'futures') {
      el.positionTable.innerHTML = `<table class="dsh-table">
        <thead><tr><th>Market</th><th>Side</th><th>Size</th><th>Entry</th><th>Mark</th><th>P&amp;L</th></tr></thead>
        <tbody>${POSITIONS.map((position) => {
          const pnl = positionPnl(position);
          const pct = (pnl / position.size) * 100;
          return `<tr>
            <td>${coinCell(position.symbol, position.base, position.name, `${position.lev}× ${position.name}`)}</td>
            <td><span class="dsh-side ${position.side}">${position.side === 'long' ? 'LONG' : 'SHORT'}</span></td>
            <td>${fmtMoney(position.size, 0)}</td>
            <td>${fmtPrice(position.entry)}</td>
            <td>${fmtPrice(position.mark)}</td>
            <td><span class="dsh-pnl"><b class="${pnl < 0 ? 'down' : ''}">${fmtSigned(pnl)}</b><small class="${pnl < 0 ? 'down' : 'up'}">${fmtPct(pct)}</small></span></td>
          </tr>`;
        }).join('')}</tbody>
      </table>`;
      return;
    }
    if (state.positionTab === 'orders') {
      el.positionTable.innerHTML = `<table class="dsh-table">
        <thead><tr><th>Market</th><th>Side</th><th>Type</th><th>Price</th><th>Size</th><th>Status</th></tr></thead>
        <tbody>${ORDERS.map((order) => `<tr>
          <td>${coinCell(order.symbol, order.base, order.name)}</td>
          <td><span class="dsh-side ${order.side}">${order.side === 'buy' ? 'BUY' : 'SELL'}</span></td>
          <td>${order.type}</td>
          <td>${fmtPrice(order.price)}</td>
          <td>${fmtMoney(order.size, 0)}</td>
          <td><span class="tag">${order.status}</span></td>
        </tr>`).join('')}</tbody>
      </table>`;
      return;
    }
    el.positionTable.innerHTML = `<table class="dsh-table">
      <thead><tr><th>Market</th><th>Amount</th><th>Value</th><th>7D</th></tr></thead>
      <tbody>${SPOT.map((asset) => `<tr>
        <td>${coinCell(asset.symbol, asset.base, asset.name)}</td>
        <td>${asset.amount}</td>
        <td>${fmtMoney(asset.value)}</td>
        <td class="${asset.chg > 0 ? 'up' : asset.chg < 0 ? 'down' : ''}">${asset.chg === 0 ? '—' : fmtPct(asset.chg)}</td>
      </tr>`).join('')}</tbody>
    </table>`;
  }

  /* ------------------------------------------------------------------------
     Markets
     ------------------------------------------------------------------------ */
  function sparkline(canvas, symbol, positive) {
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
    const rand = random(hash(`${symbol}-${state.tick}`));
    let value = 50;
    const points = [];
    for (let i = 0; i < 16; i += 1) {
      value = Math.max(8, Math.min(92, value + (rand() - 0.48) * 11 + (positive ? 0.7 : -0.7)));
      points.push(value);
    }
    const x = (index) => 1 + (index / (points.length - 1)) * (width - 2);
    const y = (point) => 2 + (1 - point / 100) * (height - 4);
    ctx.beginPath();
    points.forEach((point, index) => {
      if (index) ctx.lineTo(x(index), y(point));
      else ctx.moveTo(x(index), y(point));
    });
    ctx.strokeStyle = positive ? '#22c585' : '#f4495f';
    ctx.lineWidth = 1.1;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }

  function renderMarkets() {
    const list = MARKETS[state.marketTab];
    el.marketList.innerHTML = list.map((market) => `<div class="dsh-market-row" data-symbol="${market.symbol}">
      <img src="icons/${market.base.toLowerCase()}.png" alt="" />
      <span class="dsh-market-id"><b>${market.base}/USDT</b><small>${market.name}</small></span>
      <span class="dsh-market-price">${fmtPrice(market.price)}</span>
      <span class="dsh-market-chg ${market.chg >= 0 ? 'up' : 'down'}">${fmtPct(market.chg)}</span>
      <canvas data-spark="${market.symbol}"></canvas>
    </div>`).join('');
    requestAnimationFrame(() => {
      el.marketList.querySelectorAll('canvas[data-spark]').forEach((canvas) => {
        const market = list.find((item) => item.symbol === canvas.dataset.spark);
        if (market) sparkline(canvas, market.symbol, market.chg >= 0);
      });
    });
  }

  /* ------------------------------------------------------------------------
     Clock + live tick
     ------------------------------------------------------------------------ */
  function updateClock() {
    const now = new Date();
    el.clock.innerHTML = `<i class="fa-regular fa-clock" aria-hidden="true"></i> ${now.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })} &middot; ${now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}`;
  }

  function tickMarkets() {
    if (document.hidden) return;
    state.tick += 1;
    [...MARKETS.majors, ...MARKETS.gainers].forEach((market) => {
      const move = (Math.random() - 0.5) * 0.0012;
      market.price = Math.max(0.0000001, market.price * (1 + move));
      market.chg += (Math.random() - 0.5) * 0.08;
    });
    syncMarks();
    updatePnlMetric();
    renderMarkets();
    if (state.positionTab === 'futures') renderPositions();
  }

  /* ------------------------------------------------------------------------
     Events
     ------------------------------------------------------------------------ */
  function bind() {
    el.rangeGroup.addEventListener('click', (event) => {
      const button = event.target.closest('[data-range]');
      if (!button) return;
      setRange(button.dataset.range);
    });

    el.positionTabs.addEventListener('click', (event) => {
      const button = event.target.closest('[data-pos]');
      if (!button) return;
      state.positionTab = button.dataset.pos;
      el.positionTabs.querySelectorAll('button').forEach((item) => item.classList.toggle('active', item === button));
      renderPositions();
    });

    el.marketTabs.addEventListener('click', (event) => {
      const button = event.target.closest('[data-market]');
      if (!button) return;
      state.marketTab = button.dataset.market;
      el.marketTabs.querySelectorAll('button').forEach((item) => item.classList.toggle('active', item === button));
      renderMarkets();
    });

    el.refresh.addEventListener('click', () => {
      el.refresh.classList.remove('spinning');
      void el.refresh.offsetWidth;
      el.refresh.classList.add('spinning');
      setTimeout(() => {
        tickMarkets();
        drawPortfolio();
        showToast('Dashboard refreshed');
      }, 650);
    });

    window.addEventListener('resize', () => {
      requestAnimationFrame(drawPortfolio);
    });
  }

  function init() {
    el.metricEquity.textContent = fmtMoney(TOTAL);
    el.metricAvailable.textContent = fmtMoney(AVAILABLE);
    el.donutTotal.textContent = fmtCompact(TOTAL);
    el.portfolioValue.textContent = fmtMoney(TOTAL);
    syncMarks();
    updatePnlMetric();
    setRange(state.range);
    renderPositions();
    renderMarkets();
    updateClock();
    bind();
    setInterval(updateClock, 1000);
    setInterval(tickMarkets, 6000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
