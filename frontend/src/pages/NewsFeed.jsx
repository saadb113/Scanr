import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client';
import FilterDrawer from '../components/FilterDrawer';

const NEWS_FILTERS = [
  { id: 'latest', label: 'Latest' },
  { id: 'rising', label: 'Rising' },
  { id: 'hot', label: 'Hot' },
  { id: 'bullish', label: 'Bullish' },
  { id: 'bearish', label: 'Bearish' },
  { id: 'important', label: 'Important' },
];

const SENTIMENT_LABELS = { bullish: 'Bullish', bearish: 'Bearish', neutral: 'Neutral / mixed' };

function relativeTime(iso) {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '';
  const diff = Date.now() - t;
  if (diff < 60000) return 'just now';
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  try {
    return new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
}

function itemSentiment(item) {
  if (item.sentiment) return item.sentiment;
  const v = item.sentiment_votes || {};
  const bull = Number(v.bullish) || 0;
  const bear = Number(v.bearish) || 0;
  if (bull > bear) return 'bullish';
  if (bear > bull) return 'bearish';
  return 'neutral';
}

export default function NewsFeed() {
  const [filter, setFilter] = useState('latest');
  const [coin, setCoin] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState({
    items: [], total: 0, page: 1, pageSize: 20, hasMore: false, availableCoins: [], configured: true,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [coinMenuOpen, setCoinMenuOpen] = useState(false);
  const [coinSearch, setCoinSearch] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const reqSeqRef = useRef(0);
  const coinMenuRef = useRef(null);

  const loadNews = useCallback(async (opts = {}) => {
    const nextFilter = opts.filter ?? filter;
    const nextCoin = opts.coin ?? coin;
    const nextPage = opts.page ?? page;
    const seq = (reqSeqRef.current += 1);
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      params.set('filter', nextFilter);
      params.set('page', String(nextPage));
      if (nextCoin) params.set('coin', nextCoin);
      const d = await api.get(`/api/calendar/news?${params.toString()}`);
      if (seq !== reqSeqRef.current) return;
      setData({
        items: d?.items || [],
        total: Number(d?.total) || 0,
        page: Number(d?.page) || nextPage,
        pageSize: Number(d?.pageSize) || 20,
        hasMore: Boolean(d?.hasMore),
        availableCoins: Array.isArray(d?.availableCoins) ? d.availableCoins : [],
        configured: d?.configured !== false,
      });
    } catch (e) {
      if (seq !== reqSeqRef.current) return;
      setError(e.message || 'Could not load the news feed.');
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }, [filter, coin, page]);

  useEffect(() => { loadNews(); }, [loadNews]);

  useEffect(() => {
    if (!coinMenuOpen) return undefined;
    const onDown = (e) => {
      if (coinMenuRef.current && !coinMenuRef.current.contains(e.target)) setCoinMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [coinMenuOpen]);

  const coinOptions = useMemo(() => {
    const set = new Set(data.availableCoins || []);
    data.items.forEach((item) => (item.coins || []).forEach((c) => set.add(String(c).toUpperCase())));
    return [...set].sort();
  }, [data.availableCoins, data.items]);

  const filteredCoins = useMemo(() => {
    const q = coinSearch.trim().toUpperCase();
    return coinOptions.filter((c) => !q || c.includes(q)).slice(0, 80);
  }, [coinOptions, coinSearch]);

  const searchCode = coinSearch.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');

  function chooseFilter(id) {
    if (id === filter) return;
    setFilter(id);
    setPage(1);
    loadNews({ filter: id, page: 1 });
  }

  function pickCoin(code) {
    setCoin(code);
    setPage(1);
    setCoinMenuOpen(false);
    setCoinSearch('');
    loadNews({ coin: code, page: 1 });
  }

  function goPage(next) {
    setPage(next);
    loadNews({ page: next });
  }

  function resetFilters() {
    setFilter('latest');
    setCoin('');
    setPage(1);
    setCoinSearch('');
    setCoinMenuOpen(false);
    loadNews({ filter: 'latest', coin: '', page: 1 });
  }

  const activeFilterCount = (filter !== 'latest' ? 1 : 0) + (coin ? 1 : 0);
  const totalPages = Math.max(1, Math.ceil((data.total || 0) / (data.pageSize || 20)));

  return (
    <div className="ec-layout ec-news-layout">
      <div className="ec-main">
        <div className="ec-news-topbar">
          <button
            type="button"
            className={`ec-filter-toggle${filtersOpen ? ' open' : ''}${activeFilterCount ? ' has-active' : ''}`}
            onClick={() => setFiltersOpen((v) => !v)}
            aria-expanded={filtersOpen}
            aria-label="Toggle news filters"
          >
            <i className="fa-solid fa-sliders" aria-hidden="true" />
            Filters
            {activeFilterCount > 0 && <span className="ec-filter-badge">{activeFilterCount}</span>}
          </button>
          {/* Required CryptoPanic attribution — always visible at the top of the News feed */}
          <div className="ec-news-attribution">
            <span className="ec-news-powered">
              <i className="fa-solid fa-bolt" /> Powered by{' '}
              <a href="https://cryptopanic.com" target="_blank" rel="noreferrer">CryptoPanic</a>
            </span>
            <span className="ec-news-refresh-note">Server-cached feed · refreshed every ~10 minutes</span>
          </div>
          <span className="ec-filter-summary">
            <strong>{data.total}</strong> stories{coin ? ` tagged ${coin}` : ''}
          </span>
        </div>

        <FilterDrawer
          open={filtersOpen}
          onClose={() => { setFiltersOpen(false); setCoinMenuOpen(false); }}
          title="News Filters"
          subtitle="Filter headlines by momentum and coin"
        >
          <div className="ec-drawer-section">
            <span className="ec-drawer-label">Filter</span>
            <div className="scn-filters ec-chips">
              {NEWS_FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className={`pill all${filter === f.id ? ' active' : ''}`}
                  onClick={() => chooseFilter(f.id)}
                  aria-pressed={filter === f.id}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>
          <div className="ec-drawer-section">
            <span className="ec-drawer-label">Coin</span>
            <div className="ec-news-coin-filter" ref={coinMenuRef}>
              <button
                type="button"
                className={`pill all ec-coin-trigger${coin ? ' active' : ''}`}
                onClick={() => setCoinMenuOpen((v) => !v)}
                aria-expanded={coinMenuOpen}
              >
                <i className="fa-solid fa-coins" aria-hidden="true" />
                {coin || 'All coins'}
                <i className="fa-solid fa-chevron-down" aria-hidden="true" />
              </button>
              {coin && (
                <button type="button" className="ec-coin-clear" onClick={() => pickCoin('')} title="Clear coin filter">
                  <i className="fa-solid fa-xmark" />
                </button>
              )}
              {coinMenuOpen && (
                <div className="ec-coin-menu" role="listbox" aria-label="Filter news by coin">
                  <div className="ec-coin-menu-search">
                    <i className="fa-solid fa-magnifying-glass" aria-hidden="true" />
                    <input
                      type="search"
                      placeholder="Search coin (BTC, ETH…)"
                      autoFocus
                      value={coinSearch}
                      onChange={(e) => setCoinSearch(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && searchCode) {
                          e.preventDefault();
                          pickCoin(searchCode);
                        }
                      }}
                    />
                  </div>
                  <div className="ec-coin-menu-list">
                    <button type="button" className={!coin ? 'active' : ''} onClick={() => pickCoin('')}>
                      All coins
                    </button>
                    {filteredCoins.map((c) => (
                      <button
                        key={c}
                        type="button"
                        className={coin === c ? 'active' : ''}
                        onClick={() => pickCoin(c)}
                      >
                        {c}
                      </button>
                    ))}
                    {searchCode && !coinOptions.includes(searchCode) && (
                      <button type="button" className="apply-search" onClick={() => pickCoin(searchCode)}>
                        Filter by "{searchCode}" (press Enter)
                      </button>
                    )}
                    {!filteredCoins.length && !searchCode && (
                      <span className="ec-coin-menu-empty">No tagged coins yet</span>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
          {activeFilterCount > 0 && (
            <button type="button" className="ec-drawer-reset" onClick={resetFilters}>
              <i className="fa-solid fa-rotate-left" /> Reset filters
            </button>
          )}
        </FilterDrawer>

        {error && (
          <div className="ec-error-banner">
            <i className="fa-solid fa-triangle-exclamation" /> {error}
            <button type="button" className="ec-inline-retry" onClick={() => loadNews()}>Retry</button>
          </div>
        )}

        {!data.configured && !data.items.length && !loading && (
          <div className="card ec-news-config-note">
            <i className="fa-solid fa-key" />
            <div>
              <strong>News feed is waiting for a CryptoPanic API token</strong>
              <span>
                Add <code>CRYPTOPANIC_API_KEY</code> to the server environment to enable the scheduled CryptoPanic news sync.
                Once configured, headlines appear here automatically.
              </span>
            </div>
          </div>
        )}

        {loading && !data.items.length ? (
          <div className="card ec-empty"><i className="fa-solid fa-spinner fa-spin" /><strong>Loading crypto news…</strong></div>
        ) : !data.items.length ? (
          <div className="card ec-empty">
            <i className="fa-regular fa-newspaper" />
            <strong>No news stories match these filters</strong>
            <span>
              {data.configured
                ? 'Try another CryptoPanic filter or clear the coin filter. The feed refreshes every 10 minutes.'
                : 'Configure CRYPTOPANIC_API_KEY on the server to start syncing headlines.'}
            </span>
          </div>
        ) : (
          <div className={`ec-news-list${loading ? ' is-loading' : ''}`}>
            {data.items.map((item) => {
              const sentiment = itemSentiment(item);
              const votes = item.sentiment_votes || {};
              const sourceUrl = item.source_url || '#';
              return (
                <article className="card ec-news-card" key={item.id}>
                  <div className="ec-news-card-head">
                    <span className="ec-news-source">
                      <i className="fa-regular fa-newspaper" aria-hidden="true" />
                      {item.source_title || item.source_domain || 'CryptoPanic'}
                      {item.source_domain && item.source_title !== item.source_domain && (
                        <em>{item.source_domain}</em>
                      )}
                    </span>
                    <span className="ec-news-time">{relativeTime(item.published_at)}</span>
                  </div>
                  <h3 className="ec-news-headline">
                    <a href={sourceUrl} target="_blank" rel="noreferrer">{item.headline}</a>
                  </h3>
                  <div className="ec-news-meta">
                    <span
                      className={`ec-sentiment-dot ${sentiment}`}
                      title={`Bullish ${votes.bullish ?? 0} · Bearish ${votes.bearish ?? 0} · Important ${votes.important ?? 0}`}
                    />
                    <span className={`ec-sentiment-label ${sentiment}`}>{SENTIMENT_LABELS[sentiment] || 'Neutral / mixed'}</span>
                    {(votes.bullish || votes.bearish || votes.important) ? (
                      <span className="ec-sentiment-votes">
                        {votes.bullish ? `▲${votes.bullish}` : ''}{votes.bearish ? ` ▼${votes.bearish}` : ''}{votes.important ? ` ★${votes.important}` : ''}
                      </span>
                    ) : null}
                    <span className="ec-news-meta-sep" />
                    {(item.coins || []).map((c) => (
                      <Link
                        key={c}
                        to={`/terminal?symbol=${encodeURIComponent(`${c}USDT`)}`}
                        className="ec-coin-chip"
                        title={`Open ${c} in Terminal`}
                      >
                        {c}
                      </Link>
                    ))}
                    <a className="ec-news-view" href={sourceUrl} target="_blank" rel="noreferrer">
                      View Source <i className="fa-solid fa-arrow-up-right-from-square" />
                    </a>
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {data.total > 0 && (
          <div className="ec-news-pager">
            <button
              type="button"
              className="btn btn-sm"
              disabled={page <= 1 || loading}
              onClick={() => goPage(Math.max(1, page - 1))}
            >
              <i className="fa-solid fa-chevron-left" /> Prev
            </button>
            <span className="ec-pager-info">
              Page <b>{data.page}</b> of <b>{totalPages}</b> · {data.total} stories
            </span>
            <button
              type="button"
              className="btn btn-sm"
              disabled={!data.hasMore || loading}
              onClick={() => goPage(page + 1)}
            >
              Next <i className="fa-solid fa-chevron-right" />
            </button>
          </div>
        )}
      </div>

      <aside className="ec-side">
        <section className="card ec-side-card">
          <div className="ec-side-title"><span><i className="fa-solid fa-newspaper" /> News Feed</span></div>
          <p className="ec-side-copy">
            Crypto and macro headlines are pulled server-side from CryptoPanic every ~10 minutes and served from Scanr's own cache.
          </p>
          <div className="ec-news-about-list">
            <div><i className="fa-solid fa-filter" /><span><b>Filters</b> map directly to CryptoPanic's native filters (Latest, Rising, Hot, Bullish, Bearish, Important).</span></div>
            <div><i className="fa-solid fa-circle" /><span><b>Sentiment</b> dot reflects whether bullish or bearish community votes dominate the story.</span></div>
            <div><i className="fa-solid fa-circle-info" /><span><b>Attribution</b> — "Powered by CryptoPanic" is required by their free API terms.</span></div>
          </div>
          <a
            className="ec-side-link"
            href="https://cryptopanic.com"
            target="_blank"
            rel="noreferrer"
          >
            Powered by CryptoPanic <i className="fa-solid fa-arrow-up-right-from-square" />
          </a>
        </section>
      </aside>
    </div>
  );
}
