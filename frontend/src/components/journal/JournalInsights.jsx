import { useState } from 'react';
import {
  JOURNAL_RANGES, fmtDuration, tradeDate,
} from '../../utils/journalAnalytics';

const DASH = '\u2014';
const DOT = ' \u00b7 ';
const money = (v, digits = 2) => {
  if (v == null || !Number.isFinite(Number(v))) return DASH;
  const n = Number(v);
  return `${n > 0 ? '+' : n < 0 ? '\u2212' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
};
const absMoney = (v, digits = 2) => (v == null || !Number.isFinite(Number(v)) ? DASH
  : `$${Math.abs(Number(v)).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`);
const pct = (v, digits = 1) => (v == null || !Number.isFinite(Number(v)) ? DASH : `${Number(v).toFixed(digits)}%`);
const factor = (v) => {
  if (v == null) return DASH;
  if (v === Infinity) return '\u221e';
  return Number(v).toFixed(2);
};
const rr = (v) => (v == null || !Number.isFinite(Number(v)) ? DASH : `${Number(v) > 0 ? '+' : ''}${Number(v).toFixed(2)}R`);
const shortDate = (ts) => {
  if (!ts) return DASH;
  const d = new Date(ts);
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
};

export function RangeTabs({ range, onChange }) {
  return (
    <div className="jv-range" role="group" aria-label="Date range">
      {JOURNAL_RANGES.map((r) => (
        <button
          key={r.id}
          type="button"
          className={`jv-range-btn${range === r.id ? ' active' : ''}`}
          aria-pressed={range === r.id}
          onClick={() => onChange(r.id)}
        >
          {r.label}
        </button>
      ))}
    </div>
  );
}

function StatTile({ label, value, sub, tone = '', icon = 'chart-line' }) {
  const longValue = String(value ?? '').length > 15;
  return (
    <div className="jv-kpi">
      <span className="jv-kpi-k"><i className={`fa-solid fa-${icon}`} aria-hidden="true" /> {label}</span>
      <strong className={`jv-kpi-v ${tone}${longValue ? ' long' : ''}`}>{value}</strong>
      {sub && <small className="jv-kpi-s">{sub}</small>}
    </div>
  );
}

function CardHead({ title, sub, children }) {
  return (
    <header className="jv-card-head">
      <div>
        <h3>{title}</h3>
        {sub && <span>{sub}</span>}
      </div>
      {children}
    </header>
  );
}

function EmptyChart({ text }) {
  return <div className="jv-chart-empty"><i className="fa-solid fa-chart-column" aria-hidden="true" /> <span>{text}</span></div>;
}

// Equity curve (cumulative net P&L) with interactive points.
function EquityCurve({ points, height = 232, onOpenTrade }) {
  const [hover, setHover] = useState(null);
  if (!points || points.length < 2) return <EmptyChart text="Close a few trades to see your equity curve." />;
  const W = 680;
  const H = height;
  const pad = { l: 10, r: 54, t: 16, b: 26 };
  const vals = points.map((p) => p.equity);
  const min = Math.min(0, ...vals);
  const max = Math.max(0, ...vals);
  const span = (max - min) || 1;
  const x = (i) => pad.l + (i / (points.length - 1)) * (W - pad.l - pad.r);
  const y = (v) => pad.t + (1 - (v - min) / span) * (H - pad.t - pad.b);
  const line = points.map((pt, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(pt.equity).toFixed(1)}`).join(' ');
  const area = `${line} L${x(points.length - 1).toFixed(1)},${y(min).toFixed(1)} L${x(0).toFixed(1)},${y(min).toFixed(1)} Z`;
  const zeroY = y(0);
  const last = points[points.length - 1];
  const up = last.equity >= 0;
  const stroke = up ? '#2b7fff' : '#ff6d80';
  const ticks = [max, (max + min) / 2, min];
  // At most six evenly spaced date labels (always incl. the newest trade)
  // so the axis never turns into a wall of overlapping text.
  const total = points.length - 1;
  const labelStep = Math.max(1, Math.ceil(total / 6));
  const labelIdx = new Set();
  for (let i = 1; i <= total; i += labelStep) labelIdx.add(i);
  labelIdx.add(total);
  const hp = hover != null ? points[hover] : null;
  const hx = hover != null ? x(hover) : 0;
  return (
    <div className="jv-chart jv-equity" style={{ minHeight: height }}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Equity curve, cumulative net P&L ${money(last.equity)} over ${points.length - 1} closed trades`}>
        <defs>
          <linearGradient id="jvEquityFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={stroke} stopOpacity="0.28" />
            <stop offset="100%" stopColor={stroke} stopOpacity="0" />
          </linearGradient>
        </defs>
        {ticks.map((t, i) => (
          <g key={i}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="var(--border-subtle)" strokeWidth="1" />
            <text x={W - pad.r + 6} y={y(t) + 3} fill="var(--text-tertiary)" fontSize="10" fontFamily="var(--font-mono)">{money(t, 0).replace('+', '')}</text>
          </g>
        ))}
        <line x1={pad.l} x2={W - pad.r} y1={zeroY} y2={zeroY} stroke="var(--border-strong)" strokeWidth="1" strokeDasharray="3 4" />
        <path d={area} fill="url(#jvEquityFill)" />
        <path d={line} fill="none" stroke={stroke} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
        {hp && (
          <line x1={hx} x2={hx} y1={pad.t} y2={H - pad.b} stroke="var(--border-strong)" strokeWidth="1" strokeDasharray="3 4" pointerEvents="none" />
        )}
        {points.slice(1).map((pt, idx) => {
          const i = idx + 1;
          const cx = x(i);
          const cy = y(pt.equity);
          const active = hover === i;
          return (
            <g key={pt.id || i}>
              {total <= 120 && (
                <circle cx={cx} cy={cy} r={active ? 4.4 : 2.6} fill={active ? '#ffffff' : stroke} stroke={active ? stroke : 'none'} strokeWidth={active ? 2 : 0} pointerEvents="none" />
              )}
              <circle
                cx={cx}
                cy={cy}
                r={active ? 11 : 9}
                fill="transparent"
                pointerEvents="all"
                style={{ cursor: onOpenTrade && pt.id ? 'pointer' : 'default', outline: 'none' }}
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover((cur) => (cur === i ? null : cur))}
                onFocus={() => setHover(i)}
                onBlur={() => setHover((cur) => (cur === i ? null : cur))}
                onClick={() => { if (onOpenTrade && pt.id) onOpenTrade(pt.id); }}
                onKeyDown={(e) => {
                  if (onOpenTrade && pt.id && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onOpenTrade(pt.id); }
                }}
                tabIndex={pt.id ? 0 : -1}
                role={pt.id ? 'button' : undefined}
                aria-label={pt.id ? `${pt.symbol} ${pt.side} closed ${money(pt.pnl)}, equity ${money(pt.equity)}. Open trade` : undefined}
              />
            </g>
          );
        })}
        {[...labelIdx].sort((a, b) => a - b).map((i) => (
          <text key={i} x={x(i)} y={H - 7} fill="var(--text-tertiary)" fontSize="9.5" textAnchor="middle" pointerEvents="none">
            {shortDate(points[i].t)}
          </text>
        ))}
      </svg>
      {hp && (
        <div
          className={`jv-eq-tip${hx > W * 0.78 ? ' right' : hx < W * 0.2 ? ' left' : ''}`}
          style={{ left: `${(hx / W) * 100}%`, top: `${(y(hp.equity) / H) * 100}%` }}
          role="status"
        >
          <div className="jv-eq-tip-head">
            <strong>{hp.symbol || 'Trade'}</strong>
            <span className={`jv-side-tag ${hp.side === 'SHORT' ? 'short' : 'long'}`}>{hp.side === 'SHORT' ? 'SHORT' : 'LONG'}</span>
            {hp.reason && <small>{String(hp.reason).toUpperCase()}</small>}
          </div>
          <div className="jv-eq-tip-date">
            {hp.t ? new Date(hp.t).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : DASH}
          </div>
          <div className="jv-eq-tip-row"><span>Trade P&amp;L</span><b className={hp.pnl > 0 ? 'pos' : hp.pnl < 0 ? 'neg' : ''}>{money(hp.pnl)}</b></div>
          <div className="jv-eq-tip-row"><span>Equity</span><b>{money(hp.equity)}</b></div>
          {hp.setup && <div className="jv-eq-tip-row"><span>Setup</span><b>{hp.setup}</b></div>}
          {onOpenTrade && hp.id && <div className="jv-eq-tip-hint">Click to open trade</div>}
        </div>
      )}
    </div>
  );
}

// Generic signed bar chart (SVG)
function BarChart({ data, height = 176, labelEvery = 1, ariaLabel = 'Bar chart', moneyFmt = money }) {
  if (!data || !data.length) return <EmptyChart text="No closed trades in this period." />;
  const W = 680;
  const H = height;
  const pad = { l: 8, r: 48, t: 14, b: 24 };
  const vals = data.map((d) => Number(d.value) || 0);
  const maxV = Math.max(0, ...vals);
  const minV = Math.min(0, ...vals);
  const span = (maxV - minV) || 1;
  const zeroY = pad.t + (1 - (0 - minV) / span) * (H - pad.t - pad.b);
  const slot = (W - pad.l - pad.r) / data.length;
  const barW = Math.max(3, Math.min(26, slot * 0.62));
  const y = (v) => pad.t + (1 - (v - minV) / span) * (H - pad.t - pad.b);
  return (
    <div className="jv-chart" style={{ minHeight: height }}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={ariaLabel}>
        <line x1={pad.l} x2={W - pad.r} y1={zeroY} y2={zeroY} stroke="var(--border-strong)" strokeWidth="1" />
        {[maxV, minV].filter((v, i, a) => a.indexOf(v) === i && v !== 0).map((v, i) => (
          <g key={i}>
            <line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} stroke="var(--border-subtle)" strokeWidth="1" />
            <text x={W - pad.r + 5} y={y(v) + 3} fill="var(--text-tertiary)" fontSize="9.5" fontFamily="var(--font-mono)">{moneyFmt(v)}</text>
          </g>
        ))}
        {data.map((d, i) => {
          const v = Number(d.value) || 0;
          const cx = pad.l + slot * (i + 0.5);
          const top = Math.min(y(v), zeroY);
          const h = Math.max(1.5, Math.abs(y(v) - zeroY));
          const pos = v >= 0;
          return (
            <g key={`${d.label}-${i}`}>
              <rect x={cx - barW / 2} y={top} width={barW} height={h} rx="2.5" fill={pos ? '#2b7fff' : '#ff6d80'} opacity={v === 0 ? 0.25 : 0.88}>
                <title>{`${d.label}: ${money(v)}${d.sub ? `${DOT}${d.sub}` : ''}`}</title>
              </rect>
              {i % labelEvery === 0 && (
                <text x={cx} y={H - 7} fill="var(--text-tertiary)" fontSize="9.5" textAnchor="middle">{d.label}</text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

// Win/loss donut
function WinLossDonut({ analytics }) {
  const { wins, losses, breakeven, closed, winRate } = analytics;
  if (!closed) return <EmptyChart text="No closed trades yet." />;
  const r = 46;
  const C = 2 * Math.PI * r;
  const total = closed || 1;
  const winLen = (wins / total) * C;
  const lossLen = (losses / total) * C;
  const beLen = (breakeven / total) * C;
  return (
    <div className="jv-donut-wrap">
      <svg className="jv-donut" viewBox="0 0 120 120" role="img" aria-label={`${pct(winRate)} win rate, ${wins} wins, ${losses} losses`}>
        <circle cx="60" cy="60" r={r} fill="none" stroke="var(--border-subtle)" strokeWidth="12" />
        <g transform="rotate(-90 60 60)">
          {wins > 0 && (
            <circle cx="60" cy="60" r={r} fill="none" stroke="#45d5a2" strokeWidth="12" strokeDasharray={`${winLen} ${C - winLen}`} strokeDashoffset="0" />
          )}
          {losses > 0 && (
            <circle cx="60" cy="60" r={r} fill="none" stroke="#ff6d80" strokeWidth="12" strokeDasharray={`${lossLen} ${C - lossLen}`} strokeDashoffset={-winLen} />
          )}
          {breakeven > 0 && (
            <circle cx="60" cy="60" r={r} fill="none" stroke="#8a95a8" strokeWidth="12" strokeDasharray={`${beLen} ${C - beLen}`} strokeDashoffset={-(winLen + lossLen)} />
          )}
        </g>
        <text x="60" y="57" textAnchor="middle" fill="var(--text-primary)" fontSize="19" fontWeight="650">{pct(winRate)}</text>
        <text x="60" y="72" textAnchor="middle" fill="var(--text-tertiary)" fontSize="9.5">WIN RATE</text>
      </svg>
      <div className="jv-donut-legend">
        <div><span className="dot win" /> Wins <b>{wins}</b><small>{money(analytics.grossProfit)}</small></div>
        <div><span className="dot loss" /> Losses <b>{losses}</b><small>{money(-analytics.grossLoss)}</small></div>
        <div><span className="dot be" /> Breakeven <b>{breakeven}</b><small>{DASH}</small></div>
      </div>
    </div>
  );
}

function SideSplit({ analytics }) {
  const L = analytics.sideStats.LONG;
  const S = analytics.sideStats.SHORT;
  const rows = [{ label: 'Long', s: L, tone: 'long' }, { label: 'Short', s: S, tone: 'short' }];
  return (
    <div className="jv-sides">
      {rows.map(({ label, s, tone }) => (
        <div className="jv-side-row" key={label}>
          <div className="jv-side-top">
            <span className={`jv-side-tag ${tone}`}>{label}</span>
            <span className="jv-side-count">{s.trades} trade{s.trades === 1 ? '' : 's'}{DOT}{pct(s.winRate)} win</span>
            <strong className={s.netPnl > 0 ? 'pos' : s.netPnl < 0 ? 'neg' : ''}>{money(s.netPnl)}</strong>
          </div>
          <div className="jv-mini-track"><span className={tone} style={{ width: `${Math.max(0, Math.min(100, s.winRate || 0))}%` }} /></div>
        </div>
      ))}
    </div>
  );
}

function TradeRow({ trade, onClick, showSetup = true }) {
  const win = Number(trade.pnl) > 0;
  const closed = trade.status === 'closed';
  const d = tradeDate(trade);
  return (
    <button type="button" className="jv-trade-row" onClick={() => onClick?.(trade)}>
      <span className={`jv-trade-side ${trade.side === 'SHORT' ? 'short' : 'long'}`}>{trade.side === 'SHORT' ? 'S' : 'L'}</span>
      <span className="jv-trade-main">
        <strong>{trade.symbol}{trade.leverage > 1 ? ` \u00b7 ${trade.leverage}\u00d7` : ''}</strong>
        <small>{showSetup ? (trade.setup || 'Unlabelled') : (trade.source || 'manual')}{DOT}{d ? d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }) : DASH}</small>
      </span>
      <span className="jv-trade-right">
        {closed
          ? <b className={win ? 'pos' : Number(trade.pnl) < 0 ? 'neg' : ''}>{money(trade.pnl)}</b>
          : <em className="jv-open-chip">{trade.status === 'pending' ? 'Limit' : 'Open'}</em>}
        {trade.rMultiple != null && <small>{rr(trade.rMultiple)}</small>}
      </span>
    </button>
  );
}

function CoverageBar({ label, value, total }) {
  const p = total ? Math.round((value / total) * 100) : 0;
  return (
    <div className="jv-cov-row">
      <span>{label}</span>
      <div className="jv-mini-track"><span style={{ width: `${p}%` }} /></div>
      <b>{value}<small>/{total}</small></b>
    </div>
  );
}

// Overview tab
export function OverviewTab({ analytics, range, onRangeChange, onOpenTrade, onViewPositions, onNewEntry }) {
  const recent = [...analytics.closedTrades, ...analytics.openTrades]
    .sort((a, b) => (tradeDate(b)?.getTime() || 0) - (tradeDate(a)?.getTime() || 0))
    .slice(0, 6);
  const daily14 = analytics.dailyPnl.slice(-14).map((d) => ({ label: d.date.slice(5), value: d.pnl, sub: `${d.trades} trades` }));
  const hasClosed = analytics.closed > 0;
  if (!analytics.total) {
    return (
      <div className="jv">
        <section className="jv-card jv-welcome">
          <i className="fa-solid fa-book-open" aria-hidden="true" />
          <h3>Start your trading journal</h3>
          <p>Journal a trade by hand, or place one in Terminal or a bot {DASH} it lands here automatically with its chart screenshot. Then this page turns your entries into an equity curve, win rate, drawdown and strategy reports.</p>
          <button type="button" className="j-btn primary" onClick={onNewEntry}><i className="fa-solid fa-plus" /> Journal a trade</button>
        </section>
      </div>
    );
  }
  return (
    <div className="jv">
      <div className="jv-top">
        <RangeTabs range={range} onChange={onRangeChange} />
        <span className="jv-top-meta">{analytics.total} entries{DOT}{analytics.closed} closed{DOT}{analytics.open} open</span>
      </div>

      <div className="jv-kpis">
        <StatTile label="Net P&L" icon="chart-line" tone={analytics.netPnl > 0 ? 'pos' : analytics.netPnl < 0 ? 'neg' : ''} value={money(analytics.netPnl)} sub={`${analytics.wins}W / ${analytics.losses}L${analytics.breakeven ? ` / ${analytics.breakeven}BE` : ''}`} />
        <StatTile label="Win rate" icon="bullseye" value={pct(analytics.winRate)} sub={`${analytics.wins} of ${analytics.closed} closed`} />
        <StatTile label="Profit factor" icon="scale-balanced" value={factor(analytics.profitFactor)} sub={`${absMoney(analytics.grossProfit)} won / ${absMoney(analytics.grossLoss)} lost`} />
        <StatTile label="Expectancy / trade" icon="calculator" tone={analytics.expectancy > 0 ? 'pos' : analytics.expectancy < 0 ? 'neg' : ''} value={money(analytics.expectancy)} sub={`avg win ${absMoney(analytics.avgWin)}${DOT}avg loss ${absMoney(analytics.avgLoss)}`} />
        <StatTile label="Avg R" icon="crosshairs" tone={analytics.avgR > 0 ? 'pos' : analytics.avgR < 0 ? 'neg' : ''} value={analytics.avgR == null ? DASH : `${analytics.avgR > 0 ? '+' : ''}${analytics.avgR}R`} sub={analytics.totalR == null ? 'no R data (add stop losses)' : `total ${analytics.totalR > 0 ? '+' : ''}${analytics.totalR}R · n=${analytics.rCount}`} />
        <StatTile label="Max drawdown" icon="arrow-trend-down" tone={analytics.maxDrawdown > 0 ? 'neg' : ''} value={analytics.maxDrawdown ? `\u2212${absMoney(analytics.maxDrawdown)}` : '$0.00'} sub={analytics.maxDrawdown ? (analytics.maxDrawdownPct == null ? 'from start (no profit peak)' : `${pct(analytics.maxDrawdownPct)} of peak profit`) : 'No drawdown'} />
      </div>

      <div className="jv-grid jv-grid-main">
        <section className="jv-card jv-span-2">
          <CardHead title="Equity curve" sub="Cumulative net P&L, oldest to newest closed trade" />
          <EquityCurve
            points={analytics.equityCurve}
            onOpenTrade={(id) => {
              const trade = analytics.closedTrades.find((t) => t._id === id);
              if (trade) onOpenTrade(trade);
            }}
          />
        </section>
        <section className="jv-card">
          <CardHead title="Win / loss" sub="Closed trades" />
          <WinLossDonut analytics={analytics} />
          <SideSplit analytics={analytics} />
        </section>
      </div>

      <div className="jv-grid jv-grid-2">
        <section className="jv-card">
          <CardHead title="Daily P&L" sub="Last 14 trading days" />
          <BarChart data={daily14} ariaLabel="Daily profit and loss" height={190} />
        </section>
        <section className="jv-card">
          <CardHead title="Open positions" sub={`${analytics.open} running${DOT}${analytics.pending} waiting`}>
            {analytics.open > 0 && <button type="button" className="jv-link-btn" onClick={onViewPositions}>View positions</button>}
          </CardHead>
          {analytics.openTrades.length === 0 ? (
            <div className="jv-card-empty"><i className="fa-regular fa-circle-check" aria-hidden="true" /> No open positions. Trades placed in Terminal appear here automatically.</div>
          ) : (
            <div className="jv-trade-list">
              {analytics.openTrades.slice(0, 5).map((t) => <TradeRow key={t._id} trade={t} onClick={onOpenTrade} />)}
            </div>
          )}
        </section>
      </div>

      <div className="jv-grid jv-grid-2">
        <section className="jv-card">
          <CardHead title="Recent trades" sub="Latest journal entries">
            <button type="button" className="jv-link-btn" onClick={onViewPositions}>View all</button>
          </CardHead>
          <div className="jv-trade-list">
            {recent.map((t) => <TradeRow key={t._id} trade={t} onClick={onOpenTrade} />)}
          </div>
        </section>
        <section className="jv-card">
          <CardHead title="Journal habits" sub="How completely your entries are filled in" />
          <div className="jv-cov">
            <CoverageBar label="Notes" value={analytics.coverage.withNotes} total={analytics.coverage.total} />
            <CoverageBar label="Screenshots" value={analytics.coverage.withScreenshots} total={analytics.coverage.total} />
            <CoverageBar label="Setup / strategy" value={analytics.coverage.withSetup} total={analytics.coverage.total} />
            <CoverageBar label="Emotion" value={analytics.coverage.withEmotion} total={analytics.coverage.total} />
            <CoverageBar label="Stop loss" value={analytics.coverage.withStop} total={analytics.coverage.total} />
            <CoverageBar label="Tags" value={analytics.coverage.withTags} total={analytics.coverage.total} />
          </div>
          <div className="jv-mini-facts">
            <div><span>Avg hold</span><b>{fmtDuration(analytics.avgHoldMs)}</b></div>
            <div><span>Fees paid</span><b>{absMoney(analytics.totalFees)}</b></div>
            <div><span>Best streak</span><b>{analytics.bestWinStreak}W</b></div>
            <div><span>Worst streak</span><b>{analytics.bestLossStreak}L</b></div>
            <div><span>Best trade</span><b className="pos">{money(analytics.bestTrade)}</b></div>
            <div><span>Worst trade</span><b className="neg">{money(analytics.worstTrade)}</b></div>
          </div>
        </section>
      </div>
      {!hasClosed && (
        <div className="jv-note"><i className="fa-solid fa-circle-info" aria-hidden="true" /> Win rate, equity curve and reports fill in once your first trade closes.</div>
      )}
    </div>
  );
}

// Reports tab
function BreakdownTable({ rows, label = 'Name', onView, emptyText = 'No closed trades in this period.' }) {
  if (!rows || !rows.length) return <div className="jv-card-empty">{emptyText}</div>;
  return (
    <div className="jv-table-wrap">
      <table className="jv-table">
        <thead>
          <tr>
            <th>{label}</th>
            <th className="num">Trades</th>
            <th>Win rate</th>
            <th className="num">Net P&amp;L</th>
            <th className="num">Avg P&amp;L</th>
            <th className="num">Avg R</th>
            <th className="num">PF</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} onClick={onView ? () => onView(r.key) : undefined} className={onView ? 'clickable' : ''}>
              <td><strong>{r.key}</strong></td>
              <td className="num">{r.trades}</td>
              <td>
                <span className="jv-win-cell">
                  <span className="jv-mini-track"><span style={{ width: `${Math.max(0, Math.min(100, r.winRate || 0))}%` }} /></span>
                  <b>{pct(r.winRate, 0)}</b>
                </span>
              </td>
              <td className={`num ${r.netPnl > 0 ? 'pos' : r.netPnl < 0 ? 'neg' : ''}`}><b>{money(r.netPnl)}</b></td>
              <td className={`num ${r.avgPnl > 0 ? 'pos' : r.avgPnl < 0 ? 'neg' : ''}`}>{money(r.avgPnl)}</td>
              <td className="num">{rr(r.avgR)}</td>
              <td className="num">{factor(r.profitFactor)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ReportsTab({ analytics, range, onRangeChange, onViewSymbol }) {
  const monthly = analytics.monthlyPnl.map((m) => ({ label: m.month.slice(2), value: m.pnl, sub: `${m.trades} trades` }));
  const dow = analytics.byWeekday.map((d) => ({ label: d.key, value: d.pnl, sub: `${d.trades} trades${DOT}${pct(d.winRate, 0)} win` }));
  const hours = analytics.byHour.map((h) => ({ label: h.key, value: h.pnl, sub: `${h.trades} trades` }));
  const duration = analytics.durationBuckets.map((b) => ({ label: b.key, value: b.netPnl, sub: `${b.trades} trades` }));
  const hasClosed = analytics.closed > 0;
  if (!hasClosed) {
    return (
      <div className="jv">
        <div className="jv-top"><RangeTabs range={range} onChange={onRangeChange} /></div>
        <div className="jv-card jv-empty-card"><i className="fa-solid fa-chart-column" aria-hidden="true" /><h3>No closed trades in this period</h3><p>Close a trade or switch the date range to build your performance report.</p></div>
      </div>
    );
  }
  return (
    <div className="jv">
      <div className="jv-top">
        <RangeTabs range={range} onChange={onRangeChange} />
        <span className="jv-top-meta">Based on {analytics.closed} closed trade{analytics.closed === 1 ? '' : 's'}</span>
      </div>

      <div className="jv-kpis">
        <StatTile label="Gross profit" icon="arrow-trend-up" tone="pos" value={absMoney(analytics.grossProfit)} sub={`${analytics.wins} winning trades`} />
        <StatTile label="Gross loss" icon="arrow-trend-down" tone="neg" value={absMoney(analytics.grossLoss)} sub={`${analytics.losses} losing trades`} />
        <StatTile label="Avg win / avg loss" icon="scale-balanced" value={`${absMoney(analytics.avgWin)} / ${absMoney(analytics.avgLoss)}`} sub={`payoff ratio ${factor(analytics.payoff)}`} />
        <StatTile label="Expectancy" icon="calculator" tone={analytics.expectancy > 0 ? 'pos' : analytics.expectancy < 0 ? 'neg' : ''} value={money(analytics.expectancy)} sub="average result per closed trade" />
        <StatTile label="Fees paid" icon="receipt" value={absMoney(analytics.totalFees)} sub={`avg leverage ${analytics.avgLeverage == null ? DASH : `${analytics.avgLeverage}\u00d7`}`} />
        <StatTile label="Avg holding time" icon="clock" value={fmtDuration(analytics.avgHoldMs)} sub={`${analytics.open} trade${analytics.open === 1 ? '' : 's'} still open`} />
      </div>

      <div className="jv-grid jv-grid-2">
        <section className="jv-card">
          <CardHead title="P&L by month" sub="Net result per calendar month" />
          <BarChart data={monthly} ariaLabel="Monthly net profit and loss" height={200} />
        </section>
        <section className="jv-card">
          <CardHead title="P&L by day of week" sub="When your trades make money (by close time, local)" />
          <BarChart data={dow} ariaLabel="Profit and loss by day of week" height={200} />
        </section>
      </div>

      <div className="jv-grid jv-grid-2">
        <section className="jv-card">
          <CardHead title="P&L by hour of day" sub="Local time the trade was closed" />
          <BarChart data={hours} ariaLabel="Profit and loss by hour of day" height={196} labelEvery={3} />
        </section>
        <section className="jv-card">
          <CardHead title="Holding time" sub="Result by time in trade" />
          <BarChart data={duration} ariaLabel="Profit and loss by holding time" height={196} />
        </section>
      </div>

      <div className="jv-grid jv-grid-3">
        <section className="jv-card">
          <CardHead title="Long vs short" sub="Directional performance" />
          <div className="jv-side-cards">
            {[{ key: 'LONG', s: analytics.sideStats.LONG }, { key: 'SHORT', s: analytics.sideStats.SHORT }].map(({ key, s }) => (
              <div key={key} className="jv-side-card">
                <div className="jv-side-card-head"><span className={`jv-side-tag ${key === 'LONG' ? 'long' : 'short'}`}>{key}</span><strong className={s.netPnl > 0 ? 'pos' : s.netPnl < 0 ? 'neg' : ''}>{money(s.netPnl)}</strong></div>
                <div className="jv-side-card-stats">
                  <div><span>Trades</span><b>{s.trades}</b></div>
                  <div><span>Win rate</span><b>{pct(s.winRate)}</b></div>
                  <div><span>Avg R</span><b>{rr(s.avgR)}</b></div>
                  <div><span>PF</span><b>{factor(s.profitFactor)}</b></div>
                </div>
              </div>
            ))}
          </div>
        </section>
        <section className="jv-card">
          <CardHead title="By source" sub="Manual vs automatic journal entries" />
          <div className="jv-source-list">
            {analytics.bySource.map((s) => (
              <div key={s.key} className="jv-source-row">
                <div><strong>{s.key === 'manual' ? 'Manual' : s.key === 'terminal' ? 'Auto \u00b7 terminal' : s.key === 'smart_order' ? 'Auto \u00b7 Smart Order' : 'Auto \u00b7 bot'}</strong><small>{s.trades} closed{s.openCount ? ` \u00b7 ${s.openCount} open` : ''}</small></div>
                <div className="jv-source-nums"><span>{pct(s.winRate, 0)} win</span><b className={s.netPnl > 0 ? 'pos' : s.netPnl < 0 ? 'neg' : ''}>{money(s.netPnl)}</b></div>
              </div>
            ))}
          </div>
        </section>
        <section className="jv-card">
          <CardHead title="By execution grade" sub="Self-rated quality vs result" />
          {analytics.byGrade.length === 0 ? <div className="jv-card-empty">No graded trades yet.</div> : (
            <div className="jv-grade-list">
              {analytics.byGrade.map((g) => (
                <div key={g.key} className="jv-grade-row">
                  <strong>{g.key}</strong>
                  <span className="jv-grade-trades">{g.trades} trade{g.trades === 1 ? '' : 's'}</span>
                  <span className="jv-win-cell"><span className="jv-mini-track"><span style={{ width: `${Math.max(0, Math.min(100, g.winRate || 0))}%` }} /></span><b>{pct(g.winRate, 0)}</b></span>
                  <b className={g.netPnl > 0 ? 'pos' : g.netPnl < 0 ? 'neg' : ''}>{money(g.netPnl)}</b>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <section className="jv-card">
        <CardHead title="Performance by symbol" sub="Click a symbol to open its journal entries" />
        <BreakdownTable rows={analytics.bySymbol.slice(0, 15)} label="Symbol" onView={onViewSymbol} />
      </section>

      <div className="jv-grid jv-grid-2">
        <section className="jv-card">
          <CardHead title="Performance by tag" sub="Trades can carry more than one tag" />
          <BreakdownTable rows={analytics.byTag} label="Tag" emptyText="No tagged trades yet." />
        </section>
        <section className="jv-card">
          <CardHead title="Performance by emotion" sub="How your state of mind affected results" />
          <BreakdownTable rows={analytics.byEmotion} label="Emotion" emptyText="No emotions logged yet." />
        </section>
      </div>
    </div>
  );
}

// Strategies tab
export function StrategiesTab({ analytics, range, onRangeChange, onViewStrategy }) {
  const list = analytics.bySetup;
  const best = list.find((r) => r.netPnl > 0) || list[0] || null;
  const most = [...list].sort((a, b) => b.trades - a.trades)[0] || null;
  if (!list.length) {
    return (
      <div className="jv">
        <div className="jv-top"><RangeTabs range={range} onChange={onRangeChange} /></div>
        <div className="jv-card jv-empty-card">
          <i className="fa-solid fa-chess-knight" aria-hidden="true" />
          <h3>No strategy results yet</h3>
          <p>Add a Setup / strategy name when journaling a trade {DASH} bot and terminal entries are named automatically. Your strategies&apos; win rate and P&amp;L will appear here.</p>
        </div>
      </div>
    );
  }
  const maxAbs = Math.max(1, ...list.map((r) => Math.abs(r.netPnl)));
  return (
    <div className="jv">
      <div className="jv-top">
        <RangeTabs range={range} onChange={onRangeChange} />
        <span className="jv-top-meta">{list.length} strateg{list.length === 1 ? 'y' : 'ies'}{DOT}{analytics.closed} closed trades</span>
      </div>

      <div className="jv-kpis">
        <StatTile label="Strategies tracked" icon="chess-knight" value={String(list.length)} sub={`${analytics.coverage.withSetup} of ${analytics.coverage.total} entries labelled`} />
        <StatTile label="Best by net P&L" icon="trophy" tone={best && best.netPnl > 0 ? 'pos' : best && best.netPnl < 0 ? 'neg' : ''} value={best ? best.key : DASH} sub={best ? `${money(best.netPnl)}${DOT}${pct(best.winRate)} win${DOT}${best.trades} trades` : DASH} />
        <StatTile label="Most traded" icon="fire" value={most ? most.key : DASH} sub={most ? `${most.trades} trades${DOT}${money(most.netPnl)}` : DASH} />
        <StatTile label="Open positions" icon="layer-group" value={String(analytics.open)} sub="running or waiting for fill" />
      </div>

      <div className="jv-strat-grid">
        {list.map((s) => {
          const win = s.netPnl > 0;
          const barW = Math.max(4, Math.round((Math.abs(s.netPnl) / maxAbs) * 100));
          return (
            <article key={s.key} className="jv-card jv-strat">
              <header className="jv-strat-head">
                <div>
                  <h3>{s.key}</h3>
                  <span>{s.trades} closed trade{s.trades === 1 ? '' : 's'}{s.openCount ? `${DOT}${s.openCount} open` : ''}{s.lastTradeAt ? `${DOT}last ${shortDate(s.lastTradeAt)}` : ''}</span>
                </div>
                <strong className={`jv-strat-pnl ${win ? 'pos' : s.netPnl < 0 ? 'neg' : ''}`}>{money(s.netPnl)}</strong>
              </header>
              <div className="jv-strat-bar"><span className={win ? 'pos' : 'neg'} style={{ width: `${barW}%` }} /></div>
              <div className="jv-strat-stats">
                <div><span>Win rate</span><b>{pct(s.winRate)}</b><small>{s.wins}W / {s.losses}L</small></div>
                <div><span>Trades</span><b>{s.trades}</b><small>avg {money(s.avgPnl)}</small></div>
                <div><span>Avg R</span><b>{rr(s.avgR)}</b><small>PF {factor(s.profitFactor)}</small></div>
                <div><span>Best / worst</span><b className={s.bestTrade > 0 ? 'pos' : ''}>{money(s.bestTrade)}</b><small className="neg">{money(s.worstTrade)}</small></div>
              </div>
              <div className="jv-strat-foot">
                <span className="jv-win-cell jv-strat-win"><span className="jv-mini-track"><span style={{ width: `${Math.max(0, Math.min(100, s.winRate || 0))}%` }} /></span><b>{pct(s.winRate, 0)} win rate</b></span>
                <button type="button" className="j-btn j-btn-sm" onClick={() => onViewStrategy(s.key)}>View trades <i className="fa-solid fa-arrow-right" aria-hidden="true" /></button>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
