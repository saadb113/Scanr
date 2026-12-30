import { useEffect, useMemo, useState } from 'react';

const fmtSigned = (value) => {
  const n = Number(value) || 0;
  return `${n >= 0 ? '+' : '-'}$${Math.abs(n).toFixed(2)}`;
};
const fmtPrice = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '—';
  return n.toLocaleString('en-US', { maximumFractionDigits: n >= 100 ? 2 : 4 });
};
const fmtWhen = (value) => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-US', {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
};

export default function BotPerformance({ trades = [], strategies = [], onViewAll = null, showFilter = true }) {
  const [selectedId, setSelectedId] = useState('all');

  const strategyMap = useMemo(() => {
    const map = new Map();
    for (const strategy of strategies) {
      map.set(String(strategy._id), strategy.name || 'Untitled strategy');
    }
    for (const trade of trades) {
      const id = String(trade.strategyId || '');
      if (id && !map.has(id)) map.set(id, 'Deleted strategy');
    }
    return map;
  }, [strategies, trades]);

  const options = useMemo(() => {
    const counts = new Map();
    for (const trade of trades) {
      if (trade.status === 'open') continue;
      const id = String(trade.strategyId || '');
      if (id) counts.set(id, (counts.get(id) || 0) + 1);
    }
    return [...strategyMap.entries()]
      .map(([id, name]) => ({
        id,
        name,
        count: counts.get(id) || 0,
      }))
      .filter((option) => option.count > 0);
  }, [strategyMap, trades]);

  const closedTradeCount = useMemo(
    () => trades.filter((trade) => trade.status !== 'open').length,
    [trades],
  );

  useEffect(() => {
    if (selectedId !== 'all' && !options.some((option) => option.id === selectedId)) {
      setSelectedId('all');
    }
  }, [options, selectedId]);

  const filtered = useMemo(() => {
    const list = selectedId === 'all'
      ? trades
      : trades.filter((trade) => String(trade.strategyId) === selectedId);
    return [...list].sort((a, b) => (
      new Date(b.openedAt || b.closedAt || 0) - new Date(a.openedAt || a.closedAt || 0)
    ));
  }, [trades, selectedId]);

  const closed = useMemo(() => (
    filtered
      .filter((trade) => trade.status !== 'open')
      .sort((a, b) => (
        new Date(a.closedAt || a.openedAt || 0) - new Date(b.closedAt || b.openedAt || 0)
      ))
  ), [filtered]);

  const stats = useMemo(() => {
    const pnls = closed.map((trade) => Number(trade.pnl) || 0);
    const wins = pnls.filter((pnl) => pnl > 0);
    const losses = pnls.filter((pnl) => pnl < 0);
    const net = pnls.reduce((sum, pnl) => sum + pnl, 0);
    const grossProfit = wins.reduce((sum, pnl) => sum + pnl, 0);
    const grossLoss = Math.abs(losses.reduce((sum, pnl) => sum + pnl, 0));
    let running = 0;
    let peak = 0;
    let maxDD = 0;
    for (const pnl of pnls) {
      running += pnl;
      peak = Math.max(peak, running);
      maxDD = Math.max(maxDD, peak - running);
    }
    return {
      trades: closed.length,
      open: filtered.filter((trade) => trade.status === 'open').length,
      net,
      wins: wins.length,
      losses: losses.length,
      winRate: closed.length ? (wins.length / closed.length) * 100 : null,
      profitFactor: grossLoss > 0 ? grossProfit / grossLoss : null,
      avg: closed.length ? net / closed.length : null,
      maxDD,
      peak,
    };
  }, [closed, filtered]);

  const curve = useMemo(() => {
    if (!closed.length) return null;
    const firstTime = new Date(closed[0].openedAt || closed[0].closedAt || Date.now()).getTime() - 1;
    const points = [{ t: firstTime, v: 0 }];
    let cumulative = 0;
    for (const trade of closed) {
      cumulative += Number(trade.pnl) || 0;
      points.push({
        t: new Date(trade.closedAt || trade.openedAt || Date.now()).getTime(),
        v: cumulative,
      });
    }
    const values = points.map((point) => point.v);
    const minT = points[0].t;
    const maxT = Math.max(points[points.length - 1].t, minT + 1);
    const minV = Math.min(0, ...values);
    const maxV = Math.max(0, ...values);
    const width = 620;
    const height = 170;
    const pad = 10;
    const tSpan = maxT - minT || 1;
    const vSpan = maxV - minV || 1;
    const x = (t) => pad + ((t - minT) / tSpan) * (width - pad * 2);
    const y = (v) => pad + ((maxV - v) / vSpan) * (height - pad * 2);
    const line = points.map((point, index) => (
      `${index === 0 ? 'M' : 'L'}${x(point.t).toFixed(1)} ${y(point.v).toFixed(1)}`
    )).join(' ');
    const zeroY = y(0);
    const area = `${line} L${x(maxT).toFixed(1)} ${zeroY.toFixed(1)} L${x(minT).toFixed(1)} ${zeroY.toFixed(1)} Z`;
    return { line, area, zeroY, minV, maxV, width, height, pad, peak: Math.max(0, ...values) };
  }, [closed]);

  const positive = stats.net >= 0;
  const isAll = showFilter && selectedId === 'all';
  const selectedName = showFilter
    ? (isAll ? 'All strategies' : (strategyMap.get(selectedId) || 'Strategy'))
    : (strategies[0]?.name || 'This bot');

  return (
    <section className="bots-panel bots-performance">
      <div className="bots-panel-head bots-perf-head">
        <div>
          <h3>Bot performance</h3>
          <p>{selectedName} · {stats.trades} closed trade{stats.trades === 1 ? '' : 's'} · {fmtSigned(stats.net)}</p>
        </div>
        {showFilter && (
          <div className="bots-select-wrap bots-perf-select">
            <select
              className="bots-select"
              value={selectedId}
              onChange={(event) => setSelectedId(event.target.value)}
              aria-label="Bot performance strategy"
            >
              <option value="all">All strategies ({closedTradeCount})</option>
              {options.map((option) => (
                <option key={option.id} value={option.id}>{option.name} ({option.count})</option>
              ))}
            </select>
            <i className="fa-solid fa-chevron-down" />
          </div>
        )}
      </div>

      {filtered.length ? (
        <>
          <div className="bots-perf-stats">
            <div className="bots-perf-metric">
              <span>Closed trades</span>
              <strong>{stats.trades}</strong>
              <small>{stats.open} open</small>
            </div>
            <div className="bots-perf-metric">
              <span>Net P&amp;L</span>
              <strong className={positive ? 'pos' : 'neg'}>{fmtSigned(stats.net)}</strong>
              <small>{stats.wins} win · {stats.losses} loss</small>
            </div>
            <div className="bots-perf-metric">
              <span>Win rate</span>
              <strong>{stats.winRate == null ? '—' : `${stats.winRate.toFixed(1)}%`}</strong>
              <small>{stats.trades} settled</small>
            </div>
            <div className="bots-perf-metric">
              <span>Profit factor</span>
              <strong>{stats.profitFactor == null ? '—' : stats.profitFactor.toFixed(2)}</strong>
              <small>gross win / loss</small>
            </div>
            <div className="bots-perf-metric">
              <span>Avg trade</span>
              <strong className={stats.avg == null ? '' : stats.avg >= 0 ? 'pos' : 'neg'}>
                {stats.avg == null ? '—' : fmtSigned(stats.avg)}
              </strong>
              <small>per closed trade</small>
            </div>
            <div className="bots-perf-metric">
              <span>Max drawdown</span>
              <strong className="neg">{stats.maxDD > 0 ? `-$${stats.maxDD.toFixed(2)}` : '—'}</strong>
              <small>closed-trade basis</small>
            </div>
          </div>

          <div className="bots-perf-body">
            <div className="bots-perf-chart-card">
              <div className="bots-perf-chart-head">
                <span>Cumulative P&amp;L</span>
                <strong className={positive ? 'pos' : 'neg'}>{fmtSigned(stats.net)}</strong>
              </div>
              {curve ? (
                <svg
                  className="bots-perf-chart"
                  viewBox={`0 0 ${curve.width} ${curve.height}`}
                  preserveAspectRatio="none"
                  aria-label="Bot cumulative profit and loss"
                >
                  <defs>
                    <linearGradient id="botsPerfArea" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={positive ? '#22c585' : '#f4495f'} stopOpacity="0.22" />
                      <stop offset="100%" stopColor={positive ? '#22c585' : '#f4495f'} stopOpacity="0" />
                    </linearGradient>
                  </defs>
                  <line
                    x1={curve.pad}
                    x2={curve.width - curve.pad}
                    y1={curve.zeroY}
                    y2={curve.zeroY}
                    className="bots-perf-zero"
                    vectorEffect="non-scaling-stroke"
                  />
                  <path d={curve.area} fill="url(#botsPerfArea)" />
                  <path
                    d={curve.line}
                    fill="none"
                    stroke={positive ? '#22c585' : '#f4495f'}
                    strokeWidth="1.6"
                    vectorEffect="non-scaling-stroke"
                  />
                </svg>
              ) : (
                <div className="bots-perf-chart-empty">No closed trades yet</div>
              )}
              <div className="bots-perf-chart-foot">
                <span>Peak <b className="pos">{fmtSigned(curve?.peak || 0)}</b></span>
                <span>Max DD <b className="neg">{stats.maxDD > 0 ? `-$${stats.maxDD.toFixed(2)}` : '$0.00'}</b></span>
              </div>
            </div>

            <div className="bots-perf-trades">
              <div className="bots-perf-trades-head">
                <span>Recent trades</span>
                <div className="bots-perf-trades-head-right">
                  <span>{filtered.length}</span>
                  {onViewAll && (
                    <button type="button" className="bots-perf-viewall" onClick={() => onViewAll(selectedId)}>
                      View all
                    </button>
                  )}
                </div>
              </div>
              <div className="bots-perf-trade-list">
                {filtered.slice(0, 8).map((trade) => {
                  const isShort = /sell|short/i.test(String(trade.side || ''));
                  const isOpen = trade.status === 'open';
                  const pnl = Number(trade.pnl) || 0;
                  const when = isOpen ? trade.openedAt : trade.closedAt;
                  return (
                    <div className="bots-perf-trade" key={trade._id}>
                      <div className="bots-perf-trade-main">
                        <strong>{trade.symbol}</strong>
                        <span className={`bots-trade-side ${isShort ? 'short' : 'long'}`}>
                          {isShort ? 'Short' : 'Long'}
                        </span>
                        {isAll && (
                          <span className="bots-perf-trade-strategy">
                            {strategyMap.get(String(trade.strategyId)) || '—'}
                          </span>
                        )}
                        <span className={`bots-perf-trade-pnl ${isOpen ? 'muted' : pnl >= 0 ? 'pos' : 'neg'}`}>
                          {isOpen ? 'Open' : fmtSigned(pnl)}
                        </span>
                      </div>
                      <div className="bots-perf-trade-meta">
                        <span>{fmtPrice(trade.entryPrice)} → {isOpen ? '—' : fmtPrice(trade.exitPrice)}</span>
                        <span>{fmtWhen(when)}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
              {filtered.length > 8 && (
                onViewAll ? (
                  <button type="button" className="bots-perf-trades-more is-link" onClick={() => onViewAll(selectedId)}>
                    View all {filtered.length} trades
                    <i className="fa-solid fa-arrow-right" />
                  </button>
                ) : (
                  <div className="bots-perf-trades-more">+{filtered.length - 8} more in Positions</div>
                )
              )}
            </div>
          </div>
        </>
      ) : (
        <div className="bots-empty compact">
          <i className="fa-solid fa-chart-simple" />
          <strong>No closed trades yet</strong>
          <span>{showFilter ? 'Deploy a strategy and its closed trades will build this performance view.' : 'Closed trades will build this performance view.'}</span>
        </div>
      )}
    </section>
  );
}
