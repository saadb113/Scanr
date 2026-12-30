import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import './Strategies.css';

const FAV_KEY = 'scanr-strategy-favorites';

const SAVED_SORTS = [
  { value: 'created-desc', label: 'Recently created' },
  { value: 'updated-desc', label: 'Recently updated' },
  { value: 'name-asc', label: 'Name · A to Z' },
];

function readFavorites() {
  try {
    const raw = localStorage.getItem(FAV_KEY);
    return new Set(raw ? JSON.parse(raw) : []);
  } catch {
    return new Set();
  }
}

function createdLabel(strategy) {
  const raw = strategy.createdAt || strategy.updatedAt;
  if (!raw) return 'Saved strategy';
  return `Created ${new Date(raw).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`;
}

export default function Strategies() {
  return <StrategiesContent />;
}

function StrategiesContent() {
  const navigate = useNavigate();
  const { activeMode } = useAuth();
  const isForex = activeMode === 'forex';
  const [saved, setSaved] = useState([]);
  const [savedLoading, setSavedLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('created-desc');
  const [favorites, setFavorites] = useState(readFavorites);
  const [createOpen, setCreateOpen] = useState(false);

  const loadSaved = useCallback(async () => {
    setSavedLoading(true);
    try {
      const d = await api.get('/api/strategy');
      if (d.ok) setSaved(d.strategies || []);
    } catch { /* keep the last loaded list */ }
    setSavedLoading(false);
  }, []);

  useEffect(() => { loadSaved(); }, [loadSaved]);

  useEffect(() => {
    document.body.classList.toggle('modal-open', createOpen);
    return () => document.body.classList.remove('modal-open');
  }, [createOpen]);

  useEffect(() => {
    function onKey(event) {
      if (event.key === 'Escape' && createOpen) setCreateOpen(false);
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [createOpen]);

  function toggleFavorite(id) {
    setFavorites((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      try { localStorage.setItem(FAV_KEY, JSON.stringify([...next])); } catch { /* ignore */ }
      return next;
    });
  }

  const myStrategies = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = saved
      .filter((s) => (s.assetClass === 'forex') === isForex)
      .filter((s) => !q || `${s.name || ''} ${(s.coins || []).join(' ')}`.toLowerCase().includes(q));
    const sorted = [...list];
    if (sort === 'name-asc') sorted.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    else if (sort === 'updated-desc') sorted.sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0));
    else sorted.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    return sorted;
  }, [saved, query, sort, isForex]);

  function chooseCreate(path) {
    setCreateOpen(false);
    navigate(path);
  }

  return (
    <div className="page-shell page-shell-wide strategies-page">
      {/* â”€â”€ Hero â”€â”€ */}
      <section className="strategy-hero">
        <div className="strategy-hero-copy">
          <span className="eyebrow"><i className="fa-solid fa-wand-magic-sparkles" /> SCANR STRATEGY STUDIO{isForex ? ' · FOREX' : ''}</span>
          <h1>Find your edge.<br /><em>Build your strategy.</em></h1>
          <p>
            {isForex
              ? 'Build OANDA forex strategies, test the rules against historical candles and spreads, and refine them before trading.'
              : 'Create a strategy, test the rules against history, and refine it before putting capital at risk.'}
          </p>
          <div className="strategy-hero-actions">
            <button type="button" className="btn btn-primary" onClick={() => navigate('/strategy')}>
              <i className="fa-solid fa-diagram-project" /> Build your own strategy
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => navigate('/copilot')}>
              <i className="fa-solid fa-wand-magic-sparkles" /> Build with AI
            </button>
          </div>
          <div className="strategy-hero-meta">
            <span><i className="fa-solid fa-shield-halved" /> Paper trading by default</span>
            <span><i className="fa-solid fa-chart-line" /> Backtest before you run</span>
          </div>
        </div>

        <div className="hero-visual">
          <div className="hero-glow" />
          <div className="hero-visual-card">
            <div className="hero-visual-top">
              <span><i className="fa-solid fa-circle-nodes" /> Strategy signal</span>
              <span className="hero-live"><i /> SIMULATED</span>
            </div>
            <div className="hero-pair">
              <div><small>{isForex ? 'EUR/USD · 15M' : 'SOLUSDT · 4H'}</small><strong>{isForex ? 'Session breakout' : 'Momentum pullback'}</strong></div>
              <span className="hero-score">92</span>
            </div>
            <svg viewBox="0 0 440 130" preserveAspectRatio="none" aria-label="Illustrative strategy performance chart">
              <defs>
                <linearGradient id="heroFill" x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0" stopColor="#2b7fff" stopOpacity=".28" />
                  <stop offset="1" stopColor="#2b7fff" stopOpacity="0" />
                </linearGradient>
              </defs>
              <path
                d="M0 104 C25 94 26 82 54 88 S90 104 112 80 S147 68 170 75 S200 50 223 63 S252 45 280 53 S312 70 336 43 S370 53 393 30 S420 37 440 12 L440 130 L0 130Z"
                fill="url(#heroFill)"
              />
              <path
                d="M0 104 C25 94 26 82 54 88 S90 104 112 80 S147 68 170 75 S200 50 223 63 S252 45 280 53 S312 70 336 43 S370 53 393 30 S420 37 440 12"
                fill="none" stroke="#1d6fee" strokeWidth="3"
              />
            </svg>
            <div className="hero-visual-bottom">
              <span><i /> Long signal</span>
              <span>Rules aligned · Risk protected</span>
            </div>
          </div>
          <div className="hero-floating-card">
            <span className="floating-icon"><i className="fa-solid fa-arrow-trend-up" /></span>
            <div><small>7D simulated ROI</small><strong>+8.42%</strong></div>
            <i className="fa-solid fa-arrow-up-right-from-square" />
          </div>
        </div>
      </section>

      {/* â”€â”€ Your strategies â”€â”€ */}
      <section className="strategy-catalog-head">
        <div>
          <span className="eyebrow">YOUR STRATEGIES</span>
          <h2>Recently created</h2>
          <p>Open, backtest, or edit a strategy you&apos;ve already built.</p>
        </div>
        <div className="strategy-catalog-actions">
          <label className="catalog-search">
            <i className="fa-solid fa-magnifying-glass" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search strategies…"
              aria-label="Search strategies"
            />
          </label>
          <button type="button" className="btn btn-primary" onClick={() => setCreateOpen(true)}>
            <i className="fa-solid fa-plus" /> Create new strategy
          </button>
        </div>
      </section>

      <div className="catalog-meta">
        <span>{myStrategies.length} strateg{myStrategies.length === 1 ? 'y' : 'ies'}</span>
        <div className="catalog-sort">
          <label htmlFor="strategySort">Sort by</label>
          <select id="strategySort" className="select" value={sort} onChange={(e) => setSort(e.target.value)}>
            {SAVED_SORTS.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </div>
      </div>

      {savedLoading ? (
        <div className="catalog-empty"><i className="fa-solid fa-circle-notch fa-spin" /><strong>Loading your strategies…</strong></div>
      ) : myStrategies.length === 0 ? (
        <div className="catalog-empty">
          <i className="fa-solid fa-diagram-project" />
          <strong>{query ? 'No strategies match that search' : 'No strategies yet'}</strong>
          <span>{query ? 'Try a different name or pair.' : 'Create your first strategy with the visual builder or the AI copilot.'}</span>
          {!query && (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setCreateOpen(true)}>
              <i className="fa-solid fa-plus" /> Create new strategy
            </button>
          )}
        </div>
      ) : (
        <section className="strategy-grid" aria-label="Your strategies">
          {myStrategies.map((strategy) => {
            const pairCount = (strategy.coins || []).length;
            return (
              <article className="strategy-card" key={strategy._id}>
                <div className="strategy-card-top">
                  <span className="strategy-type"><i className="fa-solid fa-floppy-disk" /> Saved strategy</span>
                  <button
                    type="button"
                    className={`favorite-btn${favorites.has(strategy._id) ? ' active' : ''}`}
                    aria-label={`${favorites.has(strategy._id) ? 'Remove' : 'Add'} ${strategy.name || 'strategy'} ${favorites.has(strategy._id) ? 'from' : 'to'} favorites`}
                    aria-pressed={favorites.has(strategy._id)}
                    onClick={() => toggleFavorite(strategy._id)}
                  >
                    <i className={`fa-${favorites.has(strategy._id) ? 'solid' : 'regular'} fa-star`} />
                  </button>
                </div>
                <div className="strategy-card-title">
                  <span className="strategy-icon icon-green"><i className="fa-solid fa-diagram-project" /></span>
                  <div>
                    <h3>{strategy.name || 'Untitled Strategy'}</h3>
                    <p>{createdLabel(strategy)} · {pairCount ? `${pairCount} pair${pairCount === 1 ? '' : 's'}` : 'No pairs'} · {strategy.timeframe || '—'}</p>
                  </div>
                </div>
                <button
                  type="button"
                  className="strategy-chart is-empty"
                  onClick={() => navigate(`/backtest?mode=strategy&strategy=${strategy._id}`)}
                  aria-label={`No performance data yet for ${strategy.name || 'strategy'} — run a backtest`}
                >
                  <span className="strategy-empty-label"><i className="fa-solid fa-chart-simple" /> No performance data yet</span>
                  <span className="strategy-empty-cta">Run backtest <i className="fa-solid fa-arrow-right" /></span>
                </button>
                <div className="strategy-stats">
                  <div><small>Pairs</small><strong>{pairCount || '—'}</strong></div>
                  <div><small>Timeframe</small><strong>{strategy.timeframe || '—'}</strong></div>
                  <div><small>Trades / day</small><strong>{strategy.maxTradesPerDay ?? '—'}</strong></div>
                  <div><small>Daily drawdown</small><strong>{strategy.dailyDrawdownLimit != null ? (Number(strategy.dailyDrawdownLimit) > 0 ? `$${strategy.dailyDrawdownLimit}` : 'Off') : '-'}</strong></div>
                </div>
                <div className="strategy-card-foot">
                  <span className="risk-tag">
                    <i /> Saved
                  </span>
                  <button
                    type="button"
                    className="run-strategy-btn"
                    onClick={() => navigate(`/strategy?load=${strategy._id}`)}
                  >
                    Open builder <i className="fa-solid fa-arrow-right" />
                  </button>
                  <button
                    type="button"
                    className="strategy-backtest-btn"
                    onClick={() => navigate(`/backtest?mode=strategy&strategy=${strategy._id}`)}
                  >
                    <i className="fa-solid fa-flask" /> Backtest
                  </button>
                </div>
              </article>
            );
          })}
        </section>
      )}

      <p className="strategy-disclaimer">
        Backtest performance is simulated and does not guarantee future results. {isForex
          ? 'Leveraged forex and metals trading carries a high level of risk and may not be suitable for all investors.'
          : 'Trading digital assets involves risk.'}
      </p>

      {/* â”€â”€ Create strategy modal â”€â”€ */}
      {createOpen && (
        <div
          className="modal-backdrop open"
          onClick={(e) => { if (e.target === e.currentTarget) setCreateOpen(false); }}
        >
          <section className="modal create-strategy-modal" role="dialog" aria-modal="true" aria-labelledby="createStrategyTitle">
            <div className="modal-header">
              <div>
                <span className="eyebrow">NEW STRATEGY</span>
                <h2 id="createStrategyTitle">How do you want to build?</h2>
              </div>
              <button type="button" className="modal-close" onClick={() => setCreateOpen(false)} aria-label="Close">
                <i className="fa-solid fa-xmark" />
              </button>
            </div>
            <div className="modal-body">
              <div className="create-strategy-options">
                <button type="button" className="create-option-card" autoFocus onClick={() => chooseCreate('/strategy')}>
                  <span className="create-option-icon icon-blue"><i className="fa-solid fa-diagram-project" /></span>
                  <strong>Strategy Builder</strong>
                  <p>Build rules visually with indicators, filters, entries, and exits.</p>
                  <span className="create-option-cta">Open builder <i className="fa-solid fa-arrow-right" /></span>
                </button>
                <button type="button" className="create-option-card" onClick={() => chooseCreate('/copilot')}>
                  <span className="create-option-icon icon-violet"><i className="fa-solid fa-wand-magic-sparkles" /></span>
                  <strong>Build with AI</strong>
                  <p>Describe your idea and let the copilot draft the strategy blocks.</p>
                  <span className="create-option-cta">Start with AI <i className="fa-solid fa-arrow-right" /></span>
                </button>
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
