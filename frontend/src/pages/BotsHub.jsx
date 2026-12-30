import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import DeployBotWizard from '../components/bots/DeployBotWizard';
import GridSetupPage from '../components/bots/GridSetupPage';
import ForexGridSetupPage from '../components/bots/ForexGridSetupPage';
import './Bots.css';
import './Strategies.css';
import './BotsHub.css';

// ---------------------------------------------------------------------------
// Bots hub (/bots)
// Landing page for automation: a hero to deploy a bot, then every bot this
// user has created (strategy bots, DCA ladders, grid bots). Clicking a bot
// opens the runtime control room at /bots/:kind/:id.
// ---------------------------------------------------------------------------

const SORTS = [
  { value: 'newest', label: 'Recently created' },
  { value: 'name', label: 'Name A–Z' },
  { value: 'pnl_desc', label: 'Highest P&L' },
  { value: 'pnl_asc', label: 'Lowest P&L' },
];

const TYPE_META = {
  strategy: { label: 'Strategy bot', icon: 'fa-robot' },
  dca: { label: 'DCA bot', icon: 'fa-arrow-trend-down' },
  grid: { label: 'Grid bot', icon: 'fa-border-all' },
};

function isForexTrade(trade) {
  const symbol = String(trade?.symbol || '');
  return trade?.assetClass === 'forex' || trade?.exchange === 'oanda' || symbol.includes('_');
}

function fmtScan(seconds) {
  const value = Math.max(1, Math.min(86400, Math.round(Number(seconds) || 30)));
  if (value % 86400 === 0) return `${value / 86400}d`;
  if (value % 3600 === 0) return `${value / 3600}h`;
  if (value % 60 === 0) return `${value / 60}m`;
  return `${value}s`;
}

function fmtSignedUsd(value) {
  const n = Number(value) || 0;
  const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${n > 0 ? '+' : n < 0 ? '-' : ''}$${abs}`;
}

function fmtUsd(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
}

function fmtPx(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (n >= 1) return n.toLocaleString('en-US', { maximumFractionDigits: 4 });
  return n.toLocaleString('en-US', { maximumFractionDigits: 6 });
}

function pnlTone(value) {
  const n = Number(value) || 0;
  if (n > 0) return 'is-pos';
  if (n < 0) return 'is-neg';
  return '';
}

function cap(value) {
  const text = String(value || '');
  return text ? text[0].toUpperCase() + text.slice(1) : '';
}

function accountLabel(accountId, fallback) {
  const id = String(accountId || '').toLowerCase();
  if (id.startsWith('demo:')) return 'Scanr Demo';
  if (id.startsWith('oanda')) return 'OANDA Live';
  if (id.startsWith('binance')) return 'Binance Live';
  return fallback;
}

function normalizeStatus(status) {
  if (status === 'running' || status === 'paused') return status;
  return 'stopped';
}

function BotCard({ bot, onOpen }) {
  const meta = TYPE_META[bot.type];
  return (
    <button
      type="button"
      className={`bh-card bh-card-${bot.type} is-${bot.statusKey}`}
      onClick={onOpen}
      aria-label={`Open ${bot.name} — ${meta.label}, ${bot.statusLabel}`}
    >
      <span className="bh-card-top">
        <span className={`bh-kind ${bot.type}`}>
          <i className={`fa-solid ${meta.icon}`} />
          {meta.label}
        </span>
        <span className={`bh-status ${bot.statusKey}`}>
          <i />
          {bot.statusLabel}
        </span>
      </span>

      <span className="bh-card-title">
        <span className={`bh-icon ${bot.type}`}><i className={`fa-solid ${meta.icon}`} /></span>
        <span className="bh-title-copy">
          <strong title={bot.name}>{bot.name}</strong>
          <small title={bot.subtitle}>{bot.subtitle}</small>
        </span>
      </span>

      <span className="bh-stats">
        {bot.stats.map((stat) => (
          <span key={stat.label} className="bh-stat">
            <small>{stat.label}</small>
            <b className={stat.tone || ''} title={stat.value}>{stat.value}</b>
          </span>
        ))}
      </span>

      <span className="bh-tags">
        {bot.tags.map((tag) => (
          <span key={tag} className="bh-tag">{tag}</span>
        ))}
      </span>

      <span className="bh-card-foot">
        <span className="bh-account" title={bot.account}>
          <i className="fa-solid fa-plug" />
          {bot.account}
        </span>
        <span className="bh-open">
          Open bot <i className="fa-solid fa-arrow-right" />
        </span>
      </span>
    </button>
  );
}

export default function BotsHub() {
  const navigate = useNavigate();
  const location = useLocation();
  const params = useParams();
  const { activeMode } = useAuth();
  const isForex = activeMode === 'forex';

  // Deploy wizard: opened in place from the hub buttons, or straight away on
  // /bots/new (type chooser) and /bots/new/strategy|dca|grid (that type's steps).
  const isNewRoute = location.pathname === '/bots/new' || location.pathname.startsWith('/bots/new/');
  const requestedNew = isNewRoute ? String(params.newKind || '').toLowerCase() : '';
  const [deployKind, setDeployKind] = useState(() => {
    if (!isNewRoute) return undefined;
    if (requestedNew === 'grid' && isForex) return undefined;
    return ['strategy', 'dca', 'grid'].includes(requestedNew) ? requestedNew : null;
  });
  // OANDA forex grids use the same full Altrady-style setup flow as crypto,
  // wired to OANDA prices/account and the forex grid engine.
  const [fxGridOpen, setFxGridOpen] = useState(() => isNewRoute && requestedNew === 'grid' && isForex);
  useEffect(() => {
    if (!isNewRoute) { setDeployKind((current) => (current === undefined ? current : undefined)); setFxGridOpen(false); return; }
    // Keep the overlay in sync when navigating from the hub to /bots/new/:kind while staying on the same route component.
    const wanted = ['strategy', 'dca', 'grid'].includes(requestedNew) ? requestedNew : null;
    if (wanted === 'grid' && isForex) {
      setDeployKind(undefined);
      setFxGridOpen(true);
      return;
    }
    setFxGridOpen(false);
    setDeployKind((current) => (current === wanted ? current : wanted));
  }, [isNewRoute, requestedNew, isForex]);

  function openDeploy(kind = null) {
    // Forex grids run on OANDA through the forex grid ticket; crypto grids use the
    // Altrady-style Binance Spot full setup flow (Select market → Configure → Review).
    if (kind === 'grid') {
      setDeployKind(undefined);
      if (location.pathname !== '/bots/new/grid') navigate('/bots/new/grid');
      else setFxGridOpen(isForex);
      return;
    }
    setDeployKind(kind);
  }
  function closeFxGrid() {
    setFxGridOpen(false);
    if (isNewRoute) navigate('/bots', { replace: true });
  }
  function closeDeploy() {
    setDeployKind(undefined);
    if (isNewRoute) navigate('/bots', { replace: true });
  }
  function handleDeployed(kind, id) {
    if (id) navigate(`/bots/${kind}/${id}`);
    else closeDeploy();
  }

  const [strategies, setStrategies] = useState([]);
  const [status, setStatus] = useState({ running: false });
  const [dcaBots, setDcaBots] = useState([]);
  const [gridBots, setGridBots] = useState([]);
  const [trades, setTrades] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [sort, setSort] = useState('newest');

  const aliveRef = useRef(true);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, []);

  const load = useCallback(async () => {
    try {
      const [sRes, stRes, dRes, gRes, tRes] = await Promise.allSettled([
        api.get('/api/strategy'),
        api.get('/api/strategy/bot/status'),
        api.get('/api/dca'),
        api.get('/api/grid'),
        api.get('/api/strategy/bot/trades'),
      ]);
      if (!aliveRef.current) return;
      if (sRes.status === 'fulfilled') setStrategies(sRes.value?.strategies || []);
      if (stRes.status === 'fulfilled') setStatus(stRes.value || { running: false });
      if (dRes.status === 'fulfilled') setDcaBots(dRes.value?.bots || []);
      if (gRes.status === 'fulfilled') setGridBots(gRes.value?.bots || []);
      if (tRes.status === 'fulfilled') setTrades(tRes.value?.trades || []);
      const allFailed = sRes.status === 'rejected' && dRes.status === 'rejected' && gRes.status === 'rejected';
      if (allFailed) setLoadError('Could not load your bots.');
      else if (sRes.status === 'rejected' || stRes.status === 'rejected') setLoadError('Some bot data could not be loaded.');
      else setLoadError('');
    } catch (error) {
      if (aliveRef.current) setLoadError(error.message || 'Could not load your bots.');
    } finally {
      if (aliveRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    load();
    const timer = window.setInterval(() => {
      if (!document.hidden) load();
    }, 15000);
    const onVisible = () => { if (!document.hidden) load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      aliveRef.current = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  const bots = useMemo(() => {
    const list = [];
    const modeTrades = trades.filter((trade) => isForexTrade(trade) === isForex);
    const agg = new Map();
    for (const trade of modeTrades) {
      const id = String(trade.strategyId || '');
      if (!id) continue;
      const entry = agg.get(id) || { realized: 0, closed: 0, open: 0 };
      if (trade.status === 'open') entry.open += 1;
      else {
        entry.closed += 1;
        entry.realized += Number(trade.pnl) || 0;
      }
      agg.set(id, entry);
    }

    const runningId = status?.running && status?.strategyId ? String(status.strategyId) : '';
    const venueFallback = isForex ? 'OANDA' : 'Binance';

    for (const s of strategies) {
      if ((s.assetClass === 'forex') !== isForex) continue;
      // A saved strategy becomes a bot once it has been deployed. Stopping a
      // bot clears isActive but keeps runStartedAt, so stopped bots stay listed.
      if (!(s.isActive || s.runStartedAt)) continue;
      const id = String(s._id);
      const stats = agg.get(id) || { realized: 0, closed: 0, open: 0 };
      const isRunning = Boolean(status?.running) && (runningId ? runningId === id : Boolean(s.isActive));
      const paused = isRunning && Boolean(status?.paused);
      const statusKey = paused ? 'paused' : isRunning ? 'running' : 'stopped';
      const name = s.name || 'Untitled strategy';
      const timeframe = String(s.timeframe || '5m').toUpperCase();
      const pairs = (s.coins?.length ? s.coins : (isForex ? ['EUR_USD'] : ['BTCUSDT', 'ETHUSDT'])).map(String);
      const tags = pairs.slice(0, 3);
      if (pairs.length > 3) tags.push(`+${pairs.length - 3} more`);
      list.push({
        key: `strategy:${id}`,
        type: 'strategy',
        id,
        name,
        statusKey,
        statusLabel: paused ? 'Paused' : isRunning ? 'Running' : 'Stopped',
        subtitle: `${pairs.length} pair${pairs.length === 1 ? '' : 's'} · ${timeframe} · Scan ${fmtScan(s.scanInterval || 30)}`,
        stats: [
          { label: 'Realized P&L', value: fmtSignedUsd(stats.realized), tone: pnlTone(stats.realized) },
          { label: 'Closed trades', value: String(stats.closed) },
          { label: 'Open positions', value: String(stats.open) },
        ],
        tags,
        pnl: stats.realized,
        account: accountLabel(s.exchangeAccount, venueFallback),
        createdAt: s.createdAt || s.runStartedAt || s.updatedAt || null,
        search: [name, 'strategy', 'strategy bot', ...pairs].join(' ').toLowerCase(),
      });
    }

    for (const b of dcaBots) {
      const venue = b.venue === 'oanda' ? 'oanda' : 'binance';
      if ((venue === 'oanda') !== isForex) continue;
      const id = String(b._id);
      const statusKey = normalizeStatus(b.status);
      const name = b.name || 'DCA bot';
      const deal = b.activeDeal;
      const filled = deal ? (Number(deal.safetyOrdersFilled) || (deal.safetyOrders?.length || 0)) : null;
      const pnl = Number(b.realizedPnl) || 0;
      const direction = String(b.direction || 'long').toUpperCase();
      const venueLabel = venue === 'oanda' ? 'OANDA' : 'Binance';
      list.push({
        key: `dca:${id}`,
        type: 'dca',
        id,
        name,
        statusKey,
        statusLabel: cap(statusKey),
        subtitle: venue === 'oanda' ? `${b.symbol} · ${direction} · ${venueLabel}` : `${b.symbol} · ${direction} · ${b.leverage || 1}× · ${venueLabel}`,
        stats: [
          { label: 'Realized P&L', value: fmtSignedUsd(pnl), tone: pnlTone(pnl) },
          { label: 'Closed deals', value: String(b.closedDeals || 0) },
          { label: 'Safety filled', value: filled == null ? '—' : `${filled} / ${b.maxSafetyOrders}` },
        ],
        tags: [
          `TP ${Number(b.takeProfitPct) || 0}%`,
          `Max SO ${b.maxSafetyOrders}`,
          `Base ${fmtUsd(b.baseOrderSize)}`,
          Number(b.stopLossPct) > 0 ? `SL ${Number(b.stopLossPct)}%` : 'SL off',
        ],
        pnl,
        account: accountLabel(b.exchangeAccount, `${venueLabel} Live`),
        createdAt: b.createdAt || b.startedAt || null,
        search: [name, 'dca', 'dca bot', b.symbol, venueLabel].join(' ').toLowerCase(),
      });
    }

    for (const b of gridBots) {
      const venue = b.venue === 'oanda' ? 'oanda' : 'binance';
      if ((venue === 'oanda') !== isForex) continue;
      const id = String(b._id);
      const statusKey = normalizeStatus(b.status);
      const name = b.name || 'Grid bot';
      const pnl = Number(b.realizedProfit) || 0;
      const venueLabel = venue === 'oanda' ? 'OANDA' : 'Binance';
      const tags = [
        `Range ${fmtPx(b.lowerPrice)} – ${fmtPx(b.upperPrice)}`,
        `Capital ${fmtUsd(b.investmentAmount)}`,
        cap(b.gridMode || 'arithmetic'),
      ];
      if (b.trailingUp) tags.push('Trail ↑');
      if (b.trailingDown) tags.push('Trail ↓');
      list.push({
        key: `grid:${id}`,
        type: 'grid',
        id,
        name,
        statusKey,
        statusLabel: cap(statusKey),
        subtitle: venue === 'oanda' ? `${b.symbol} · ${cap(b.direction || 'neutral')} grid · ${venueLabel}` : `${b.symbol} · ${cap(b.direction || 'neutral')} grid · ${b.leverage || 1}× · ${venueLabel}`,
        stats: [
          { label: 'Realized P&L', value: fmtSignedUsd(pnl), tone: pnlTone(pnl) },
          { label: 'Grid cycles', value: String(b.completedCycles || 0) },
          { label: 'Grid levels', value: String(b.gridCount ?? '—') },
        ],
        tags,
        pnl,
        account: accountLabel(b.exchangeAccount, `${venueLabel} Live`),
        createdAt: b.createdAt || b.startedAt || null,
        search: [name, 'grid', 'grid bot', b.symbol, venueLabel].join(' ').toLowerCase(),
      });
    }

    return list;
  }, [strategies, dcaBots, gridBots, trades, status, isForex]);

  const counts = useMemo(() => ({
    all: bots.length,
    strategy: bots.filter((bot) => bot.type === 'strategy').length,
    dca: bots.filter((bot) => bot.type === 'dca').length,
    grid: bots.filter((bot) => bot.type === 'grid').length,
  }), [bots]);

  const runningCount = bots.filter((bot) => bot.statusKey === 'running').length;
  const pausedCount = bots.filter((bot) => bot.statusKey === 'paused').length;

  const filters = useMemo(() => [
    { value: 'all', label: 'All bots', icon: 'fa-layer-group' },
    { value: 'strategy', label: 'Strategy', icon: TYPE_META.strategy.icon },
    { value: 'dca', label: 'DCA', icon: TYPE_META.dca.icon },
    { value: 'grid', label: 'Grid', icon: TYPE_META.grid.icon },
  ], []);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const timeOf = (bot) => {
      const t = new Date(bot.createdAt || 0).getTime();
      return Number.isFinite(t) ? t : 0;
    };
    return bots
      .filter((bot) => (typeFilter === 'all' || bot.type === typeFilter)
        && (!q || bot.search.includes(q)))
      .sort((a, b) => {
        if (sort === 'name') return a.name.localeCompare(b.name);
        if (sort === 'pnl_desc') return b.pnl - a.pnl;
        if (sort === 'pnl_asc') return a.pnl - b.pnl;
        return timeOf(b) - timeOf(a);
      });
  }, [bots, typeFilter, query, sort]);

  const hasActiveFilters = typeFilter !== 'all' || query.trim() !== '';

  function clearFilters() {
    setQuery('');
    setTypeFilter('all');
  }

  // Grid bots get their own full-page Altrady-style flow instead of the modal wizard.
  if (deployKind === 'grid' && !isForex) {
    return (
      <GridSetupPage
        onClose={closeDeploy}
        onDeployed={handleDeployed}
      />
    );
  }
  if (isForex && fxGridOpen) {
    return (
      <ForexGridSetupPage
        onClose={closeFxGrid}
        onDeployed={(id) => {
          setFxGridOpen(false);
          if (id) navigate(`/bots/grid/${id}`);
          else navigate('/bots');
        }}
      />
    );
  }

  return (
    <div className="page-shell page-shell-wide strategies-page bots-hub">
      <section className="strategy-hero bh-hero">
        <div className="strategy-hero-copy">
          <span className="eyebrow">
            <i className="fa-solid fa-robot" /> SCANR AUTOMATION{isForex ? ' · FOREX' : ''}
          </span>
          <h1>Always on.<br /><em>Bots that never sleep.</em></h1>
          <p>
            Deploy a saved strategy, a DCA ladder or a range grid. Scanr watches the market and reacts to
            signals and fills around the clock, with your risk limits attached to every order.
          </p>
          <div className="strategy-hero-actions">
            <button type="button" className="btn btn-primary" onClick={() => openDeploy(null)}>
              <i className="fa-solid fa-bolt" /> Deploy a bot
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => openDeploy('dca')}>
              <i className="fa-solid fa-arrow-trend-down" /> DCA Bot
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => openDeploy('grid')}>
              <i className="fa-solid fa-border-all" /> Grid Bot
            </button>
          </div>
          <div className="strategy-hero-meta">
            <span>
              <i className={`fa-solid ${runningCount ? 'fa-circle-play' : 'fa-circle-pause'}`} />
              {runningCount
                ? `${runningCount} bot${runningCount === 1 ? '' : 's'} running now${pausedCount ? ` · ${pausedCount} paused` : ''}`
                : pausedCount ? `${pausedCount} paused · none scanning` : 'No bots running right now'}
            </span>
            <span><i className="fa-solid fa-shield-halved" /> Risk guards on every bot</span>
          </div>
        </div>

        <div className="hero-visual bh-hero-visual" aria-hidden="true">
          <div className="hero-glow" />
          <div className="hero-visual-card">
            <div className="hero-visual-top">
              <span><i className="fa-solid fa-robot" /> Bot runtime</span>
              <span className="hero-live"><i /> LIVE</span>
            </div>
            <div className="hero-pair">
              <div>
                <small>{isForex ? 'EUR/USD · 5M · OANDA' : 'BTC/USDT · 5M · BINANCE'}</small>
                <strong>{isForex ? 'Session breakout' : 'Momentum pullback'}</strong>
              </div>
              <span className="hero-score"><i className="fa-solid fa-bolt" /></span>
            </div>
            <svg viewBox="0 0 440 130" preserveAspectRatio="none">
              <defs>
                <linearGradient id="bhHeroFill" x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0" stopColor="#2b7fff" stopOpacity=".28" />
                  <stop offset="1" stopColor="#2b7fff" stopOpacity="0" />
                </linearGradient>
              </defs>
              <path
                d="M0 108 C22 100 30 86 52 92 S82 106 104 82 S140 64 164 76 S196 96 218 70 S246 44 272 58 S302 78 326 48 S360 40 384 24 S418 34 440 10 L440 130 L0 130Z"
                fill="url(#bhHeroFill)"
              />
              <path
                d="M0 108 C22 100 30 86 52 92 S82 106 104 82 S140 64 164 76 S196 96 218 70 S246 44 272 58 S302 78 326 48 S360 40 384 24 S418 34 440 10"
                fill="none" stroke="#2b7fff" strokeWidth="3"
                strokeLinecap="round" strokeLinejoin="round"
              />
            </svg>
            <div className="hero-visual-bottom">
              <span><i /> Scanning · Signals → orders → journal</span>
            </div>
          </div>
          <div className="hero-floating-card">
            <span className="floating-icon"><i className="fa-solid fa-satellite-dish" /></span>
            <div>
              <small>Bots running now</small>
              <strong>{runningCount} online</strong>
            </div>
            <i className="fa-solid fa-arrow-right" />
          </div>
        </div>
      </section>

      <section className="strategy-catalog-head bh-catalog-head">
        <div>
          <span className="eyebrow">YOUR BOTS</span>
          <h2>Created bots</h2>
          <p>Open any bot to see its live runtime, open positions, orders and activity.</p>
        </div>
        <div className="strategy-catalog-actions">
          <label className="catalog-search">
            <i className="fa-solid fa-magnifying-glass" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search bots…"
              aria-label="Search bots"
            />
          </label>
          <button type="button" className="btn btn-primary" onClick={() => openDeploy(null)}>
            <i className="fa-solid fa-plus" /> Deploy a bot
          </button>
        </div>
      </section>

      <div className="catalog-meta bh-meta">
        <div className="bh-filters" role="group" aria-label="Filter bots by type">
          {filters.map((filter) => (
            <button
              key={filter.value}
              type="button"
              className={`bh-filter${typeFilter === filter.value ? ' active' : ''}`}
              aria-pressed={typeFilter === filter.value}
              onClick={() => setTypeFilter(filter.value)}
            >
              <i className={`fa-solid ${filter.icon}`} />
              {filter.label}
              <span>{counts[filter.value]}</span>
            </button>
          ))}
        </div>
        <div className="catalog-sort">
          <label htmlFor="botHubSort">Sort by</label>
          <select
            id="botHubSort"
            className="select"
            value={sort}
            onChange={(event) => setSort(event.target.value)}
          >
            {SORTS.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </div>
      </div>

      {loadError && (
        <div className="bh-error" role="alert">
          <i className="fa-solid fa-triangle-exclamation" />
          <span>{loadError}</span>
          <button type="button" onClick={load}>Retry</button>
        </div>
      )}

      {loading ? (
        <div className="bh-empty bh-loading" role="status">
          <i className="fa-solid fa-circle-notch fa-spin" />
          <strong>Loading your bots…</strong>
        </div>
      ) : bots.length === 0 ? (
        <div className="bh-empty">
          <i className="fa-solid fa-robot" />
          <strong>No bots yet</strong>
          <p>
            Deploy a strategy bot to scan your saved rules, a DCA bot to average into a position, or a grid
            bot to earn from range cycles. Every bot you create shows up here.
          </p>
          <div className="bh-empty-actions">
            <button type="button" className="btn btn-primary" onClick={() => openDeploy(null)}>
              <i className="fa-solid fa-bolt" /> Deploy a bot
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => openDeploy('strategy')}>
              <i className="fa-solid fa-robot" /> Strategy bot
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => openDeploy('dca')}>
              <i className="fa-solid fa-arrow-trend-down" /> DCA bot
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => openDeploy('grid')}>
              <i className="fa-solid fa-border-all" /> Grid bot
            </button>
          </div>
        </div>
      ) : visible.length === 0 ? (
        <div className="bh-empty">
          <i className="fa-solid fa-filter-circle-xmark" />
          <strong>No bots match these filters</strong>
          <p>Try a different name, pair or bot type.</p>
          <div className="bh-empty-actions">
            <button type="button" className="btn btn-secondary" onClick={clearFilters}>Clear filters</button>
          </div>
        </div>
      ) : (
        <section className="bh-grid" aria-label="Your bots">
          {visible.map((bot) => (
            <BotCard key={bot.key} bot={bot} onOpen={() => navigate(`/bots/${bot.type}/${bot.id}`)} />
          ))}
        </section>
      )}

      <p className="strategy-disclaimer">
        Bots execute your saved rules on the selected exchange account. Market conditions can change quickly
        and automation does not remove trading risk. Paper test with Scanr Demo before going live.
      </p>

      {deployKind !== undefined && (
        <DeployBotWizard
          initialKind={deployKind}
          onClose={closeDeploy}
          onDeployed={handleDeployed}
          onGrid={() => navigate('/bots/new/grid')}
        />
      )}
    </div>
  );
}
