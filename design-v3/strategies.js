/* ==========================================================================
   SCANR — STRATEGY STUDIO (design-v3 prototype)
   Saved strategies, favourites, search/filter/sort, deterministic equity
   previews, backtest modal and AI draft modal. No backend required.
   ========================================================================== */
(function () {
  'use strict';

  const FAV_KEY = 'scanr.strategies.designv3.favorites';

  const STRATEGIES = [
    { id: 'qa-ship', name: 'QA Ship Check 15m', created: '9 Dec 2026', pairs: 2, tf: '15m', trades: 5, dd: 46, target: 6.4 },
    { id: 'qa-tight', name: 'QA Tight Stop', created: '9 Dec 2026', pairs: 1, tf: '15m', trades: 10, dd: 586, target: null },
    { id: 'qa-builder', name: 'QA Builder Check 15m', created: '9 Dec 2026', pairs: null, tf: '15m', trades: 3, dd: 56, target: null },
    { id: 'ema-momentum', name: 'EMA Momentum 15m', created: '9 Dec 2026', pairs: null, tf: '15m', trades: 200, dd: 0, target: 18.2 },
    { id: 'rsi2-a', name: 'RSI2', created: '9 Dec 2026', pairs: null, tf: '5m', trades: 3, dd: 50, target: -4.8 },
    { id: 'rsi2-b', name: 'RSI 2', created: '8 Dec 2026', pairs: null, tf: '5m', trades: 3, dd: 50, target: null },
    { id: 'untitled-1', name: 'Untitled Strategy', created: '8 Dec 2026', pairs: null, tf: '5m', trades: 3, dd: 50, target: null },
    { id: 'untitled-2', name: 'Untitled Strategy', created: '8 Dec 2026', pairs: null, tf: '5m', trades: 3, dd: 50, target: null },
    { id: 'macd-eth', name: 'MACD Trend Rider · ETH', created: '26 Nov 2026', pairs: 1, tf: '5m', trades: 3, dd: 9, target: 9.6 },
    { id: 'rsi-sol', name: 'RSI Mean Reversion · SOL', created: '26 Nov 2026', pairs: 1, tf: '5m', trades: 3, dd: 7, target: 12.8 },
  ];

  const FILTERS = [
    { id: 'all', label: 'All strategies', icon: 'fa-layer-group' },
    { id: 'favorites', label: 'Favorites', icon: 'fa-star' },
    { id: 'tested', label: 'Backtested', icon: 'fa-chart-line' },
    { id: 'untested', label: 'Needs backtest', icon: 'fa-flask' },
  ];

  const state = {
    favorites: new Set(),
    filter: 'all',
    search: '',
    sort: 'recent',
    backtest: null,
    aiReady: false,
    toastTimer: null,
  };

  const el = {
    grid: document.getElementById('grid'),
    empty: document.getElementById('empty'),
    filters: document.getElementById('filters'),
    search: document.getElementById('searchInput'),
    sort: document.getElementById('sortSelect'),
    showing: document.getElementById('showing'),
    count: document.getElementById('strategyCount'),
    clear: document.getElementById('clearFilters'),
    saveState: document.getElementById('saveState'),
    heroChart: document.getElementById('heroChart'),
    aiBtn: document.getElementById('aiBtn'),
    aiModal: document.getElementById('aiModal'),
    aiClose: document.getElementById('aiClose'),
    aiCancel: document.getElementById('aiCancel'),
    aiPrompt: document.getElementById('aiPrompt'),
    aiResult: document.getElementById('aiResult'),
    aiGenerate: document.getElementById('aiGenerate'),
    suggestions: document.querySelector('.stg-suggestions'),
    btModal: document.getElementById('btModal'),
    btClose: document.getElementById('btClose'),
    btCancel: document.getElementById('btCancel'),
    btTitle: document.getElementById('btTitle'),
    btNet: document.getElementById('btNet'),
    btMeta: document.getElementById('btMeta'),
    btStats: document.getElementById('btStats'),
    btChart: document.getElementById('btChart'),
    btOpen: document.getElementById('btOpen'),
    toast: document.getElementById('toast'),
  };

  /* ------------------------------------------------------------------------
     Deterministic demo data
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

  function buildCurve(key, target, count = 42) {
    const rand = random(hash(key));
    const values = [100];
    let value = 100;
    for (let i = 1; i < count; i += 1) {
      const progress = i / (count - 1);
      const wave = Math.sin(progress * Math.PI * (2.4 + rand() * 1.6)) * (0.28 + rand() * 0.55);
      const shock = (rand() - 0.5) * 1.3 + wave;
      value = Math.max(35, value + shock + target / (count - 1));
      values.push(value);
    }
    const end = 100 + target;
    const offset = end - values[values.length - 1];
    return values.map((point, index) => point + offset * (index / (count - 1)));
  }

  function maxDrawdown(values) {
    let peak = values[0];
    let worst = 0;
    values.forEach((value) => {
      if (value > peak) peak = value;
      const drawdown = peak ? ((peak - value) / peak) * 100 : 0;
      if (drawdown > worst) worst = drawdown;
    });
    return worst;
  }

  STRATEGIES.forEach((strategy) => {
    if (strategy.target == null) {
      strategy.curve = null;
      strategy.ddValue = strategy.dd;
    } else {
      strategy.curve = buildCurve(strategy.id, strategy.target);
      strategy.ddValue = maxDrawdown(strategy.curve);
    }
  });

  const total = STRATEGIES.length;

  /* ------------------------------------------------------------------------
     Helpers
     ------------------------------------------------------------------------ */
  function fmtPct(value) {
    if (!Number.isFinite(value)) return '—';
    return `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`;
  }

  function fmtNum(value) {
    return Number(value).toLocaleString('en-US');
  }

  function esc(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function countFor(filter) {
    if (filter === 'favorites') return STRATEGIES.filter((strategy) => state.favorites.has(strategy.id)).length;
    if (filter === 'tested') return STRATEGIES.filter((strategy) => strategy.curve).length;
    if (filter === 'untested') return STRATEGIES.filter((strategy) => !strategy.curve).length;
    return total;
  }

  function matches(strategy) {
    if (state.filter === 'favorites' && !state.favorites.has(strategy.id)) return false;
    if (state.filter === 'tested' && !strategy.curve) return false;
    if (state.filter === 'untested' && strategy.curve) return false;
    const query = state.search.trim().toLowerCase();
    if (!query) return true;
    return [
      strategy.name,
      strategy.created,
      strategy.tf,
      strategy.pairs ? `${strategy.pairs} pairs` : '',
    ].join(' ').toLowerCase().includes(query);
  }

  function visibleStrategies() {
    const list = STRATEGIES.filter(matches);
    const sorted = list.slice();
    switch (state.sort) {
      case 'az': sorted.sort((a, b) => a.name.localeCompare(b.name)); break;
      case 'za': sorted.sort((a, b) => b.name.localeCompare(a.name)); break;
      case 'drawdown': sorted.sort((a, b) => a.ddValue - b.ddValue); break;
      case 'trades': sorted.sort((a, b) => b.trades - a.trades); break;
      default: break;
    }
    return sorted;
  }

  function showToast(message) {
    el.toast.textContent = message;
    el.toast.classList.add('show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => el.toast.classList.remove('show'), 2400);
  }

  function markSaved() {
    el.saveState.classList.remove('saving');
    void el.saveState.offsetWidth;
    el.saveState.classList.add('saving');
    el.saveState.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i> Saving…';
    setTimeout(() => {
      el.saveState.classList.remove('saving');
      el.saveState.innerHTML = '<i class="fa-solid fa-circle-check"></i> All changes saved';
    }, 700);
  }

  /* ------------------------------------------------------------------------
     Rendering
     ------------------------------------------------------------------------ */
  function renderChips() {
    el.filters.innerHTML = FILTERS.map((filter) => (
      `<button class="stg-chip${filter.id === state.filter ? ' active' : ''}" type="button" data-filter="${filter.id}">
        <i class="fa-solid ${filter.icon}" aria-hidden="true"></i>${filter.label}<b data-count="${filter.id}">0</b>
      </button>`
    )).join('');
    updateCounts();
  }

  function updateCounts() {
    el.filters.querySelectorAll('.stg-chip').forEach((chip) => {
      const count = chip.querySelector('b');
      if (count) count.textContent = countFor(chip.dataset.filter);
      chip.classList.toggle('active', chip.dataset.filter === state.filter);
    });
  }

  function cardHtml(strategy, index) {
    const favorite = state.favorites.has(strategy.id);
    const pairs = strategy.pairs ? `${strategy.pairs} pair${strategy.pairs > 1 ? 's' : ''}` : null;
    const meta = [`Created ${strategy.created}`, pairs, strategy.tf].filter(Boolean).join('<span> · </span>');
    const drawdown = strategy.curve ? `${strategy.ddValue.toFixed(1)}%` : `${strategy.dd}%`;
    const net = strategy.curve ? strategy.curve[strategy.curve.length - 1] - 100 : 0;

    const perf = strategy.curve
      ? `<div class="stg-perf" data-act="backtest" title="Open backtest preview">
          <span class="stg-perf-label">30D SIM</span>
          <span class="stg-perf-tag${net < 0 ? ' down' : ''}">${fmtPct(net)}</span>
          <canvas data-chart="${strategy.id}"></canvas>
        </div>`
      : `<div class="stg-perf" data-act="backtest" title="Run a backtest preview">
          <div class="stg-perf-empty"><i class="fa-solid fa-flask" aria-hidden="true"></i><span>No performance data yet</span></div>
        </div>`;

    return `<article class="stg-card" data-id="${strategy.id}" style="--i:${index}">
      <div class="stg-card-head">
        <span class="stg-card-icon"><i class="fa-solid fa-diagram-project" aria-hidden="true"></i></span>
        <span class="stg-kicker">Saved strategy</span>
        <button class="stg-star${favorite ? ' on' : ''}" type="button" data-act="favorite" aria-pressed="${favorite}" title="${favorite ? 'Remove from favorites' : 'Add to favorites'}">
          <i class="${favorite ? 'fa-solid' : 'fa-regular'} fa-star" aria-hidden="true"></i>
        </button>
      </div>
      <h3>${esc(strategy.name)}</h3>
      <div class="stg-card-meta">${meta}</div>
      ${perf}
      <dl class="stg-stats">
        <div><dt>Pairs</dt><dd class="${strategy.pairs ? '' : 'dim'}">${strategy.pairs || '—'}</dd></div>
        <div><dt>Timeframe</dt><dd>${strategy.tf}</dd></div>
        <div><dt>Trades / day</dt><dd>${strategy.trades}</dd></div>
        <div><dt>Max drawdown</dt><dd class="${strategy.ddValue > 0 ? 'down' : ''}">${drawdown}</dd></div>
      </dl>
      <div class="stg-card-foot">
        <span class="stg-status"><i aria-hidden="true"></i> Saved</span>
        <div class="stg-card-actions">
          <a class="btn soft" href="strategy-builder.html?strategy=${strategy.id}"><i class="fa-solid fa-pen" aria-hidden="true"></i> Open builder</a>
          <button class="btn ghost" type="button" data-act="backtest"><i class="fa-solid fa-flask" aria-hidden="true"></i> Backtest</button>
        </div>
      </div>
    </article>`;
  }

  function renderGrid() {
    const list = visibleStrategies();
    el.grid.innerHTML = list.map((strategy, index) => cardHtml(strategy, index)).join('');
    el.grid.style.display = list.length ? '' : 'none';
    el.empty.hidden = list.length > 0;
    el.showing.textContent = list.length === total ? `Showing ${total}` : `Showing ${list.length} of ${total}`;
    el.count.textContent = `${total} strateg${total === 1 ? 'y' : 'ies'}`;
    updateCounts();
    requestAnimationFrame(() => list.forEach((strategy) => {
      if (!strategy.curve) return;
      const card = el.grid.querySelector(`.stg-card[data-id="${strategy.id}"]`);
      if (card) drawCurve(card.querySelector('canvas'), strategy.curve, { mode: 'card' });
    }));
  }

  function drawCards() {
    el.grid.querySelectorAll('.stg-card').forEach((card) => {
      const strategy = STRATEGIES.find((item) => item.id === card.dataset.id);
      if (!strategy || !strategy.curve) return;
      drawCurve(card.querySelector('canvas'), strategy.curve, { mode: 'card' });
    });
  }

  /* ------------------------------------------------------------------------
     Canvas equity curves
     ------------------------------------------------------------------------ */
  function drawCurve(canvas, values, options) {
    if (!canvas || !values || values.length < 2) return;
    const opts = options || {};
    const mode = opts.mode || 'card';
    const rect = canvas.getBoundingClientRect();
    const width = Math.floor(rect.width);
    const height = Math.floor(rect.height);
    if (width < 4 || height < 4) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const detail = mode === 'detail';
    const hero = mode === 'hero';
    const pad = detail
      ? { l: 8, r: 48, t: 12, b: 18 }
      : hero
        ? { l: 4, r: 4, t: 6, b: 5 }
        : { l: 7, r: 7, t: 17, b: 7 };
    const plotW = width - pad.l - pad.r;
    const plotH = height - pad.t - pad.b;
    if (plotW < 6 || plotH < 6) return;

    let min = Math.min(...values);
    let max = Math.max(...values);
    if (max === min) { max += 1; min -= 1; }
    const range = max - min;
    min -= range * 0.12;
    max += range * 0.12;

    const x = (index) => pad.l + (index / (values.length - 1)) * plotW;
    const y = (value) => pad.t + (1 - (value - min) / (max - min)) * plotH;
    const positive = values[values.length - 1] >= values[0];
    const color = opts.color || (hero ? '#4a86f0' : positive ? '#22c585' : '#f4495f');
    const rgb = hero ? '74,134,240' : positive ? '34,197,133' : '244,73,95';

    if (detail) {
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
        const value = max - (max - min) * (i / 3);
        ctx.fillText(`${value.toFixed(1)}`, pad.l + plotW + 8, pad.t + (plotH / 3) * i);
      }
      ctx.textBaseline = 'top';
      ctx.fillStyle = 'rgba(150,161,180,0.6)';
      ['Day 0', 'Day 15', 'Day 30'].forEach((label, i) => {
        const position = i === 0 ? 0 : i === 1 ? 0.5 : 1;
        const pointX = pad.l + plotW * position - (i === 2 ? 6 : 0);
        ctx.textAlign = i === 0 ? 'left' : i === 2 ? 'right' : 'center';
        ctx.fillText(label, pointX, pad.t + plotH + 6);
      });
    }

    const baseline = values[0];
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
      const px = x(index);
      const py = y(value);
      if (index) ctx.lineTo(px, py);
      else ctx.moveTo(px, py);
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
      const px = x(index);
      const py = y(value);
      if (index) ctx.lineTo(px, py);
      else ctx.moveTo(px, py);
    });
    ctx.strokeStyle = color;
    ctx.lineWidth = detail ? 1.7 : hero ? 1.6 : 1.35;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.shadowColor = color;
    ctx.shadowBlur = detail ? 8 : hero ? 7 : 5;
    ctx.stroke();
    ctx.shadowBlur = 0;

    const endX = x(values.length - 1);
    const endY = y(values[values.length - 1]);
    ctx.save();
    ctx.shadowColor = color;
    ctx.shadowBlur = detail ? 10 : 7;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(endX, endY, detail ? 2.6 : 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawHero() {
    drawCurve(el.heroChart, buildCurve('hero-signal', 8.42, 48), { mode: 'hero', color: '#4a86f0' });
  }

  /* ------------------------------------------------------------------------
     Favourites
     ------------------------------------------------------------------------ */
  function loadFavorites() {
    try {
      const raw = localStorage.getItem(FAV_KEY);
      const list = raw ? JSON.parse(raw) : [];
      if (Array.isArray(list)) state.favorites = new Set(list);
    } catch (error) {
      state.favorites = new Set();
    }
  }

  function saveFavorites() {
    try {
      localStorage.setItem(FAV_KEY, JSON.stringify(Array.from(state.favorites)));
    } catch (error) {
      /* ignore */
    }
  }

  function toggleFavorite(id) {
    const strategy = STRATEGIES.find((item) => item.id === id);
    if (!strategy) return;
    if (state.favorites.has(id)) {
      state.favorites.delete(id);
      showToast(`Removed ${strategy.name} from favorites`);
    } else {
      state.favorites.add(id);
      showToast(`Added ${strategy.name} to favorites`);
    }
    saveFavorites();
    markSaved();
    if (state.filter === 'favorites') {
      renderGrid();
      return;
    }
    const card = el.grid.querySelector(`.stg-card[data-id="${id}"]`);
    if (card) {
      const button = card.querySelector('.stg-star');
      const favorite = state.favorites.has(id);
      button.classList.toggle('on', favorite);
      button.setAttribute('aria-pressed', String(favorite));
      button.title = favorite ? 'Remove from favorites' : 'Add to favorites';
      const icon = button.querySelector('i');
      if (icon) icon.className = `${favorite ? 'fa-solid' : 'fa-regular'} fa-star`;
    }
    updateCounts();
  }

  /* ------------------------------------------------------------------------
     Backtest modal
     ------------------------------------------------------------------------ */
  function backtestData(strategy) {
    const values = strategy.curve || buildCurve(`sample-${strategy.id}`, 2 + (hash(strategy.id) % 150) / 10);
    const net = values[values.length - 1] - 100;
    const trades = Math.max(12, Math.round(strategy.trades * 30));
    const rand = random(hash(`stats-${strategy.id}`));
    const winRate = 44 + Math.round(rand() * 22);
    const profitFactor = 1.05 + rand() * 1.1;
    const drawdown = maxDrawdown(values);
    const avg = net / Math.max(1, trades);
    const sharpe = 0.6 + rand() * 1.8;
    return { values, net, trades, winRate, profitFactor, drawdown, avg, sharpe };
  }

  function openBacktest(id) {
    const strategy = STRATEGIES.find((item) => item.id === id);
    if (!strategy) return;
    closeAi();
    const data = backtestData(strategy);
    state.backtest = { strategy, data };

    el.btTitle.textContent = strategy.name;
    el.btNet.textContent = fmtPct(data.net);
    el.btNet.className = data.net >= 0 ? 'up' : 'down';
    el.btMeta.textContent = `30 days · ${strategy.tf} · ${fmtNum(data.trades)} trades`;
    el.btStats.innerHTML = [
      ['Trades', fmtNum(data.trades), ''],
      ['Win rate', `${data.winRate}%`, data.winRate >= 50 ? 'up' : ''],
      ['Profit factor', data.profitFactor.toFixed(2), data.profitFactor >= 1 ? 'up' : 'down'],
      ['Max drawdown', `${data.drawdown.toFixed(1)}%`, 'down'],
      ['Avg trade', `${data.avg >= 0 ? '+' : ''}${data.avg.toFixed(2)}%`, data.avg >= 0 ? 'up' : 'down'],
      ['Sharpe', data.sharpe.toFixed(2), data.sharpe >= 1 ? 'up' : ''],
    ].map(([label, value, tone]) => (
      `<div class="stg-bt-stat"><span>${label}</span><b class="${tone}">${value}</b></div>`
    )).join('');
    el.btOpen.href = `strategy-builder.html?strategy=${strategy.id}`;

    document.body.classList.add('modal-open');
    el.btModal.classList.add('open');
    requestAnimationFrame(() => drawCurve(el.btChart, data.values, { mode: 'detail' }));
  }

  function closeBacktest() {
    el.btModal.classList.remove('open');
    state.backtest = null;
    if (!el.aiModal.classList.contains('open')) document.body.classList.remove('modal-open');
  }

  /* ------------------------------------------------------------------------
     AI modal
     ------------------------------------------------------------------------ */
  function resetAi() {
    state.aiReady = false;
    el.aiResult.hidden = true;
    el.aiGenerate.disabled = false;
    el.aiGenerate.innerHTML = '<i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> Generate draft';
  }

  function openAi() {
    closeBacktest();
    resetAi();
    document.body.classList.add('modal-open');
    el.aiModal.classList.add('open');
    setTimeout(() => el.aiPrompt.focus(), 80);
  }

  function closeAi() {
    if (!el.aiModal.classList.contains('open')) return;
    el.aiModal.classList.remove('open');
    resetAi();
    if (!el.btModal.classList.contains('open')) document.body.classList.remove('modal-open');
  }

  function draftRules(prompt) {
    const text = prompt.toLowerCase();
    let rules;
    if (text.includes('break') || text.includes('volume')) {
      rules = [
        '<b>IF</b> price breaks a 20-bar high <em>AND</em> volume &gt; average &rarr; <strong>ENTER LONG</strong>',
        '<b>EXIT</b> 10-bar low or &minus;1.5% stop',
        '<b>RISK</b> 2% of equity per trade &middot; max 2 trades / day',
      ];
    } else if (text.includes('ema') && !text.includes('rsi')) {
      rules = [
        '<b>IF</b> price &gt; EMA(20) <em>AND</em> EMA(20) &gt; EMA(50) <em>AND</em> MACD crosses up &rarr; <strong>ENTER LONG</strong>',
        '<b>EXIT</b> close below EMA(20) or swing-low stop',
        '<b>RISK</b> 3% of equity per trade &middot; max 3 trades / day',
      ];
    } else {
      rules = [
        '<b>IF</b> RSI(2) &lt; 10 <em>AND</em> price &gt; EMA(200) &rarr; <strong>ENTER LONG</strong>',
        '<b>EXIT</b> RSI(2) &gt; 70 or &minus;1.5% stop',
        '<b>RISK</b> 5% of equity per trade &middot; max 3 trades / day',
      ];
    }
    return `<span class="stg-ai-label"><i class="fa-solid fa-check" aria-hidden="true"></i> DRAFT RULES</span>${rules.map((rule) => `<div class="stg-ai-rule">${rule}</div>`).join('')}`;
  }

  function generateDraft() {
    if (state.aiReady) {
      window.location.href = 'strategy-builder.html';
      return;
    }
    if (!el.aiPrompt.value.trim()) {
      showToast('Describe the setup you want to build first');
      el.aiPrompt.focus();
      return;
    }
    el.aiGenerate.disabled = true;
    el.aiGenerate.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin" aria-hidden="true"></i> Drafting…';
    setTimeout(() => {
      el.aiGenerate.disabled = false;
      el.aiGenerate.innerHTML = '<i class="fa-solid fa-arrow-right" aria-hidden="true"></i> Open in builder';
      el.aiResult.innerHTML = draftRules(el.aiPrompt.value);
      el.aiResult.hidden = false;
      state.aiReady = true;
      showToast('Draft rules ready to review');
    }, 750);
  }

  /* ------------------------------------------------------------------------
     Events
     ------------------------------------------------------------------------ */
  function bind() {
    el.filters.addEventListener('click', (event) => {
      const chip = event.target.closest('[data-filter]');
      if (!chip) return;
      state.filter = chip.dataset.filter;
      renderGrid();
    });

    el.search.addEventListener('input', () => {
      state.search = el.search.value;
      renderGrid();
    });

    el.sort.addEventListener('change', () => {
      state.sort = el.sort.value;
      renderGrid();
    });

    el.clear.addEventListener('click', () => {
      state.search = '';
      state.filter = 'all';
      state.sort = 'recent';
      el.search.value = '';
      el.sort.value = 'recent';
      renderGrid();
      el.search.focus();
    });

    el.grid.addEventListener('click', (event) => {
      const action = event.target.closest('[data-act]');
      const card = event.target.closest('.stg-card');
      if (!card) return;
      if (action) {
        const act = action.dataset.act;
        if (act === 'favorite') toggleFavorite(card.dataset.id);
        else if (act === 'backtest') openBacktest(card.dataset.id);
        return;
      }
      if (event.target.closest('a')) return;
      openBacktest(card.dataset.id);
    });

    el.aiBtn.addEventListener('click', openAi);
    el.aiClose.addEventListener('click', closeAi);
    el.aiCancel.addEventListener('click', closeAi);
    el.aiGenerate.addEventListener('click', generateDraft);
    el.aiModal.addEventListener('click', (event) => {
      if (event.target === el.aiModal) closeAi();
    });

    el.suggestions.addEventListener('click', (event) => {
      const suggestion = event.target.closest('[data-prompt]');
      if (!suggestion) return;
      el.aiPrompt.value = suggestion.dataset.prompt;
      el.aiPrompt.focus();
    });

    el.btClose.addEventListener('click', closeBacktest);
    el.btCancel.addEventListener('click', closeBacktest);
    el.btModal.addEventListener('click', (event) => {
      if (event.target === el.btModal) closeBacktest();
    });

    document.addEventListener('keydown', (event) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName);
      if (event.key === '/' && !typing && !el.aiModal.classList.contains('open') && !el.btModal.classList.contains('open')) {
        event.preventDefault();
        el.search.focus();
      }
      if (event.key === 'Escape') {
        if (el.aiModal.classList.contains('open')) closeAi();
        else if (el.btModal.classList.contains('open')) closeBacktest();
      }
    });

    window.addEventListener('resize', () => {
      requestAnimationFrame(() => {
        drawHero();
        drawCards();
        if (state.backtest) drawCurve(el.btChart, state.backtest.data.values, { mode: 'detail' });
      });
    });
  }

  function init() {
    loadFavorites();
    renderChips();
    renderGrid();
    drawHero();
    bind();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

