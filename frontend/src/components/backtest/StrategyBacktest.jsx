import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import { useConfirm } from '../ConfirmDialog';
import { FUTURES_UNIVERSE } from '../../utils/futuresUniverse';
import './StrategyBacktest.css';

const TIMEFRAMES = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '1d', '1w'];

const TF_MINUTES = { '1m': 1, '3m': 3, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '2h': 120, '4h': 240, '1d': 1440, '1w': 10080 };

const fmtMoney = (v, dec = 2) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    return `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec })}`;
};
const fmtPct = (v, dec = 2) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    return `${n >= 0 ? '+' : ''}${n.toFixed(dec)}%`;
};
const fmtNum = (v, dec = 2) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    return n.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
};
const fmtDate = (value) => {
    if (!value) return '—';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
};
const fmtDateTime = (value) => {
    if (!value) return '—';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
};
const toDateInput = (d) => new Date(d).toISOString().slice(0, 10);
const daysAgo = (n) => toDateInput(new Date(Date.now() - n * 86400000));
const TODAY_ISO = toDateInput(new Date());
const normalizeSymbol = (value) => {
    const v = String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!v) return 'BTCUSDT';
    return v.endsWith('USDT') ? v : `${v}USDT`;
};
const normalizeTf = (value) => {
    const v = String(value || '').toLowerCase();
    return TIMEFRAMES.includes(v) ? v : '15m';
};
const reasonLabel = (reason) => ({
    sl: 'Stop loss',
    tp: 'Take profit',
    'exit-conditions': 'Exit rule',
    'exit-action': 'Exit action',
    'time-exit': 'Time exit',
    end: 'End of data',
}[reason] || reason || 'Closed');
const plural = (n, one, many = `${one}s`) => `${n} ${Number(n) === 1 ? one : many}`;
const fmtPrice = (v) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    if (n >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
    if (n >= 1) return n.toFixed(4);
    if (n >= 0.01) return n.toFixed(6);
    return n.toPrecision(6);
};

function RulesSummary({ strategy }) {
    if (!strategy) return null;
    const ifBlocks = strategy.blocks?.ifBlocks || (strategy.blocks?.conditions?.length ? [{ conditions: strategy.blocks.conditions }] : []);
    const filters = strategy.blocks?.filters || [];
    const exits = strategy.blocks?.exitConditions || [];
    const coins = (strategy.coins || []).slice(0, 4);
    const conditionText = (block) => {
        const p = block.params || {};
        switch (block.type) {
            case 'RSI': return `RSI(${p.period ?? 14}) ${p.condition ?? '<'} ${p.value ?? 30}`;
            case 'RSI_CROSS': return `RSI(${p.period ?? 14}) ${p.direction === 'cross_below' ? 'crosses below' : 'crosses above'} ${p.level ?? 50}`;
            case 'MACD_CROSS': return `MACD ${p.direction || 'bullish'} cross`;
            case 'MACD_HIST': return `MACD histogram ${p.condition || 'above'} 0`;
            case 'PRICE_EMA': return `Price ${p.direction || 'above'} ${p.maType || 'EMA'}(${p.period ?? 200})`;
            case 'EMA_CROSS':
            case 'MA_CROSS': return `${p.fastPeriod ?? 12}/${p.slowPeriod ?? 26} ${p.maType || 'EMA'} ${String(p.direction || 'cross').replace(/_/g, ' ')}`;
            case 'TREND_4H': return `4H trend ${p.direction || 'bullish'}`;
            case 'TRADING_HOURS': return `Hours ${p.startHour ?? 0}:00–${p.endHour ?? 23}:00`;
            case 'BB': return `Bollinger ${p.condition || 'touch'}`;
            case 'VOLUME': return `Volume ${p.condition || '>' } ${p.value ?? 'avg'}`;
            default: return String(block.type || 'condition').replaceAll('_', ' ').toLowerCase();
        }
    };
    const actionText = (block) => {
        const p = block.params || {};
        if (block.type === 'ENTER_POSITION') {
            const size = `${p.sizeValue ?? 0}${p.sizeType === 'fixed_usdt' ? (strategy.assetClass === 'forex' || strategy.venue === 'oanda' || strategy.exchange === 'oanda' ? ' acct ccy' : ' USDT') : '%'}`;
            const lev = Number(p.leverage) > 1 ? ` ×${p.leverage}` : '';
            const stopPct = p.sizeType === 'fixed_usdt' && Number(p.sizeValue) > 0 && Number(p.leverage) > 0 && Number(p.slPnl) > 0
                ? ` · ${((Number(p.slPnl) / (Number(p.sizeValue) * Number(p.leverage))) * 100).toFixed(2)}% stop`
                : '';
            return `ENTER ${p.direction === 'short' ? 'SHORT' : 'LONG'} · ${size}${lev} · SL $${p.slPnl ?? 0} / TP $${p.tpPnl ?? 0}${stopPct}`;
        }
        if (block.type === 'EXIT_POSITION') return 'EXIT position';
        if (block.type === 'ALERT_ONLY') return 'Alert only';
        return String(block.type || 'action').replaceAll('_', ' ').toLowerCase();
    };
    const branchRule = (block) => {
        const conditions = (block.conditions || []).map((condition, index) => {
            const text = conditionText(condition);
            return index ? `${condition.operator || 'AND'} ${text}` : text;
        });
        const actions = (block.actions || []).map(actionText);
        return `${conditions.length ? conditions.join(' ') : 'always'} → ${actions.length ? actions.join(' · ') : 'no action'}`;
    };
    return (
        <div className="sbt-strategy-summary">
            <div className="sbt-summary-row">
                <span>Strategy</span>
                <strong>{strategy.name || 'Untitled Strategy'}</strong>
            </div>
            <div className="sbt-summary-row">
                <span>Rules</span>
                <strong>{plural(filters.length, 'filter')} · {plural(ifBlocks.length, 'IF branch', 'IF branches')} · {plural(exits.length, 'exit rule')}</strong>
            </div>
            <div className="sbt-summary-row">
                <span>Default timeframe</span>
                <strong>{String(strategy.timeframe || '5m').toUpperCase()}</strong>
            </div>
            <div className="sbt-summary-row">
                <span>Coins</span>
                <strong>{coins.length ? coins.join(', ') : 'Any symbol'}{strategy.coins?.length > 4 ? ` +${strategy.coins.length - 4}` : ''}</strong>
            </div>
            <div className="sbt-rule-list">
                {filters.length > 0 && (
                    <div className="sbt-rule">
                        <span>Filters</span>
                        <strong>{filters.map(conditionText).join(' · ')}</strong>
                    </div>
                )}
                {ifBlocks.map((block, index) => (
                    <div className="sbt-rule" key={block.id || `if-${index}`}>
                        <span>{block.type === 'else' ? 'ELSE' : block.type === 'elseif' ? 'ELSE IF' : 'IF'}</span>
                        <strong>{branchRule(block)}</strong>
                    </div>
                ))}
                {exits.length > 0 && (
                    <div className="sbt-rule">
                        <span>Exit</span>
                        <strong>{exits.map(conditionText).join(' · ')}</strong>
                    </div>
                )}
            </div>
        </div>
    );
}

function equityPath(points, width, height, pad) {
    if (!points?.length) return { line: '', area: '', min: 0, max: 0 };
    const values = points.map((p) => Number(p.e) || 0);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || 1;
    const coords = points.map((p, index) => {
        const x = pad + (index / Math.max(1, points.length - 1)) * (width - pad * 2);
        const y = pad + (1 - ((Number(p.e) || 0) - min) / span) * (height - pad * 2);
        return [x, y];
    });
    const line = coords.map((c, i) => `${i ? 'L' : 'M'}${c[0].toFixed(2)},${c[1].toFixed(2)}`).join(' ');
    const area = `${line} L${width - pad},${height - pad} L${pad},${height - pad} Z`;
    return { line, area, min, max };
}

function EquityChart({ points }) {
    const width = 900;
    const height = 220;
    const pad = 10;
    const { line, area, min, max } = equityPath(points, width, height, pad);
    if (!line) return <div className="sbt-chart-empty">No equity data for this run.</div>;
    const up = (points[points.length - 1]?.e || 0) >= (points[0]?.e || 0);
    const stroke = up ? '#22c585' : '#f4495f';
    return (
        <div className="sbt-chart">
            <div className="sbt-chart-head">
                <span>Equity curve</span>
                <small>{fmtMoney(min)} — {fmtMoney(max)}</small>
            </div>
            <svg className="sbt-equity-svg" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label="Equity curve">
                <defs>
                    <linearGradient id="sbt-eq-fill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor={stroke} stopOpacity="0.28" />
                        <stop offset="100%" stopColor={stroke} stopOpacity="0" />
                    </linearGradient>
                </defs>
                <path d={area} fill="url(#sbt-eq-fill)" />
                <path d={line} fill="none" stroke={stroke} strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" />
            </svg>
        </div>
    );
}

function DrawdownChart({ points }) {
    const width = 900;
    const height = 90;
    const pad = 8;
    const values = (points || []).map((p) => Math.max(0, Number(p.d) || 0));
    if (!values.length) return null;
    // Keep 0 as the reported peak (a run with no drawdown used to fall back
    // to `|| 1` and display "Max 1.00%"); the scale only borrows 1 to divide.
    const peak = Math.max(0, ...values);
    const scale = peak || 1;
    const coords = values.map((value, index) => {
        const x = pad + (index / Math.max(1, values.length - 1)) * (width - pad * 2);
        const y = pad + (value / scale) * (height - pad * 2);
        return [x, y];
    });
    const line = coords.map((c, i) => `${i ? 'L' : 'M'}${c[0].toFixed(2)},${c[1].toFixed(2)}`).join(' ');
    const area = `${line} L${width - pad},${pad} L${pad},${pad} Z`;
    return (
        <div className="sbt-chart sbt-dd-chart">
            <div className="sbt-chart-head">
                <span>Drawdown</span>
                <small>Max {peak.toFixed(2)}%</small>
            </div>
            <svg className="sbt-dd-svg" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label="Drawdown curve">
                <path d={area} fill="rgba(244,73,95,0.14)" />
                <path d={line} fill="none" stroke="#f4495f" strokeWidth="1.8" />
            </svg>
        </div>
    );
}

function StatCard({ label, value, tone = '', hint }) {
    return (
        <div className="sbt-stat">
            <span>{label}</span>
            <strong className={tone}>{value}</strong>
            {hint && <small>{hint}</small>}
        </div>
    );
}

const TRADES_PER_PAGE = 25;

function RunResults({ run, onDelete, onOpenChart }) {
    const [tradePage, setTradePage] = useState(1);
    useEffect(() => {
        setTradePage(1);
    }, [run?._id]);

    if (!run) {
        return (
            <div className="sbt-empty">
                <i className="fa-solid fa-chart-line" />
                <strong>No backtest selected</strong>
                <p>Configure a saved strategy and run it to see stats, equity and every simulated trade here.</p>
            </div>
        );
    }

    if (run.status === 'queued' || run.status === 'running') {
        const progress = Math.max(0, Math.min(100, Number(run.progress) || 0));
        return (
            <div className="sbt-running">
                <div className="sbt-running-head">
                    <div>
                        <span className="bt-eyebrow"><i className="fa-solid fa-circle-notch fa-spin" /> RUNNING</span>
                        <h2>{run.strategyName || 'Strategy backtest'}</h2>
                        <p>{run.symbol} · {run.timeframe} · {fmtDate(run.dateFrom)} → {fmtDate(run.dateTo)}</p>
                    </div>
                    <strong>{Math.round(progress)}%</strong>
                </div>
                <div className="sbt-progress"><span style={{ width: `${progress}%` }} /></div>
                <p className="sbt-running-msg">{run.message || 'Fetching candles and simulating rules…'}</p>
                <div className="sbt-running-note">
                    <i className="fa-solid fa-shield-halved" /> This can take a few seconds on larger date ranges. You can leave this page and come back; the run continues on the server.
                </div>
            </div>
        );
    }

    if (run.status === 'error') {
        return (
            <div className="sbt-error">
                <i className="fa-solid fa-triangle-exclamation" />
                <div>
                    <strong>Backtest failed</strong>
                    <p>{run.error || run.message || 'Unknown error.'}</p>
                </div>
                {run._id && <button type="button" className="btn btn-ghost btn-sm" onClick={() => onDelete(run._id)}>Delete</button>}
            </div>
        );
    }

    const stats = run.stats || {};
    const trades = run.trades || [];
    const totalTradePages = Math.max(1, Math.ceil(trades.length / TRADES_PER_PAGE));
    const tradePageSafe = Math.min(tradePage, totalTradePages);
    const tradeStart = (tradePageSafe - 1) * TRADES_PER_PAGE;
    const visibleTrades = trades.slice(tradeStart, tradeStart + TRADES_PER_PAGE);
    const positive = Number(stats.netPnl) >= 0;
    const derivedStopPcts = trades
        .filter((trade) => trade.sl != null && Number(trade.entryPrice) > 0)
        .map((trade) => (Math.abs(Number(trade.entryPrice) - Number(trade.sl)) / Number(trade.entryPrice)) * 100);
    const avgStopDistancePct = stats.avgStopDistancePct
        ?? (derivedStopPcts.length ? derivedStopPcts.reduce((sum, value) => sum + value, 0) / derivedStopPcts.length : null);
    const entryBarExits = stats.entryBarExits
        ?? trades.filter((trade) => trade.entryBar === trade.exitBar).length;
    const entryBarStops = stats.entryBarStops
        ?? trades.filter((trade) => trade.entryBar === trade.exitBar && trade.closeReason === 'sl').length;
    const ambiguousExits = stats.ambiguousExits
        ?? trades.filter((trade) => trade.ambiguousExit).length;

    return (
        <div className="sbt-result">
            <div className="sbt-result-head">
                <div>
                    <span className="bt-eyebrow"><i className="fa-solid fa-flask" /> BACKTEST RESULT</span>
                    <h2>{run.strategyName || 'Strategy backtest'}</h2>
                    <p>
                        {run.symbol} · {String(run.timeframe || '').toUpperCase()} · {fmtDate(run.dateFrom)} → {fmtDate(run.dateTo)}
                        {run.truncated ? ' · capped range' : ''}
                    </p>
                </div>
                <div className="sbt-result-actions">
                    <span className={`sbt-status ${run.status}`}>{run.status}</span>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => onDelete(run._id)}>
                        <i className="fa-solid fa-trash" /> Delete
                    </button>
                </div>
            </div>

            <div className="sbt-stats">
                <StatCard label="Net P&L" value={fmtMoney(stats.netPnl)} tone={positive ? 'up' : 'down'} hint={`${fmtMoney(stats.startBalance)} start`} />
                <StatCard label="Return" value={fmtPct(stats.returnPct)} tone={positive ? 'up' : 'down'} />
                <StatCard label="Win rate" value={`${fmtNum(stats.winRate, 1)}%`} hint={`${stats.wins || 0}W / ${stats.losses || 0}L`} />
                <StatCard
                    label="Profit factor"
                    value={stats.profitFactor == null ? (stats.totalTrades ? '∞' : '—') : fmtNum(stats.profitFactor)}
                />
                <StatCard label="Max drawdown" value={`${fmtNum(stats.maxDrawdownPct, 2)}%`} tone="down" />
                <StatCard label="Trades" value={stats.totalTrades || 0} hint={`${stats.longTrades || 0} long · ${stats.shortTrades || 0} short`} />
                <StatCard label="Avg R" value={stats.avgR == null ? '—' : fmtNum(stats.avgR)} />
                <StatCard label="Fees" value={fmtMoney(stats.totalFees)} hint="both sides" />
            </div>

            {trades.length > 0 && (
                <div className="sbt-chart-cta">
                    <div>
                        <strong>See every trade on the chart</strong>
                        <span>Open the replay chart with all {plural(trades.length, 'trade')}, entries and exits marked.</span>
                    </div>
                    <button type="button" className="btn btn-primary" onClick={() => onOpenChart(run)}>
                        <i className="fa-solid fa-chart-line" /> View on chart
                    </button>
                </div>
            )}

            <EquityChart points={run.equityCurve || []} />
            <DrawdownChart points={run.drawdownCurve || []} />

            {(run.warnings || []).length > 0 && (
                <div className="sbt-warnings">
                    {(run.warnings || []).map((warning, index) => (
                        <div key={`${warning}-${index}`}><i className="fa-solid fa-circle-info" /> {warning}</div>
                    ))}
                </div>
            )}

            {stats.entryBarStops == null && entryBarStops > 0 && (
                <div className="sbt-warnings">
                    <div>
                        <i className="fa-solid fa-circle-info" /> This run predates the new diagnostics. {entryBarStops} of its trades stopped on their entry candle; re-run to capture the rules snapshot and the full warning.
                    </div>
                </div>
            )}

            <div className="sbt-trades">
                <div className="sbt-trades-head">
                    <h3>Simulated trades</h3>
                    <span>{visibleTrades.length < trades.length ? `Showing ${tradeStart + 1}–${tradeStart + visibleTrades.length} of ${trades.length}` : plural(trades.length, 'trade')}</span>
                </div>
                {trades.length ? (
                    <div className="sbt-table-scroll">
                        <table className="sbt-table">
                            <thead>
                                <tr>
                                    <th>#</th>
                                    <th>Side</th>
                                    <th>Entry</th>
                                    <th>Exit</th>
                                    <th className="num">Entry price</th>
                                    <th className="num">Exit price</th>
                                    <th className="num">Size</th>
                                    <th className="num">P&L</th>
                                    <th className="num">R</th>
                                    <th>Exit reason</th>
                                </tr>
                            </thead>
                            <tbody>
                                {visibleTrades.map((trade, index) => (
                                    <tr
                                        key={`${trade.entryTime}-${index}`}
                                        className="sbt-row-clickable"
                                        title="Open this trade on the chart"
                                        onClick={() => onOpenChart(run, tradeStart + index)}
                                    >
                                        <td className="sbt-muted">{tradeStart + index + 1}</td>
                                        <td><span className={`sbt-side ${trade.direction === 'LONG' ? 'long' : 'short'}`}>{trade.direction}</span></td>
                                        <td>{fmtDateTime(trade.entryTime)}</td>
                                        <td>{fmtDateTime(trade.exitTime)}</td>
                                        <td className="num mono">{fmtPrice(trade.entryPrice)}</td>
                                        <td className="num mono">{fmtPrice(trade.exitPrice)}</td>
                                        <td className="num mono">{fmtNum(trade.size, Math.abs(Number(trade.size)) >= 100 ? 0 : 6)}</td>
                                        <td className={`num mono ${trade.pnl >= 0 ? 'up' : 'down'}`}>{fmtMoney(trade.pnl)}</td>
                                        <td className={`num mono ${trade.rMultiple >= 0 ? 'up' : 'down'}`}>{trade.rMultiple == null ? '—' : fmtNum(trade.rMultiple)}</td>
                                        <td className="sbt-muted">{reasonLabel(trade.closeReason)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                ) : (
                    <div className="sbt-no-trades">
                        <i className="fa-solid fa-magnifying-glass" />
                        <strong>No trades were triggered</strong>
                        <p>Try a longer range, a different symbol, or a different timeframe. Check the warnings above for rule-specific notes.</p>
                    </div>
                )}
                {trades.length > TRADES_PER_PAGE && (
                    <div className="sbt-trades-pager">
                        <button type="button" className="btn btn-ghost btn-sm" disabled={tradePageSafe <= 1} onClick={() => setTradePage(tradePageSafe - 1)}>
                            Prev
                        </button>
                        <span>Page {tradePageSafe} of {totalTradePages}</span>
                        <button type="button" className="btn btn-ghost btn-sm" disabled={tradePageSafe >= totalTradePages} onClick={() => setTradePage(tradePageSafe + 1)}>
                            Next
                        </button>
                    </div>
                )}
            </div>
        </div>
    );
}

function RunHistory({
    runs, loading, error, onRetry, onOpen, onDelete, activeId,
    selected, onToggleSelect, onSelectAll, onClearSelection, onDeleteSelected, bulkDeleting,
    selectMode, onToggleSelectMode, notice,
}) {
    const selectedCount = selected?.size || 0;
    const allSelected = runs.length > 0 && selectedCount === runs.length;
    return (
        <section className="sbt-history">
            <div className={`sbt-history-head${selectMode ? ' is-selecting' : ''}`}>
                <div>
                    <h2>Run history</h2>
                    <p>{loading
                        ? 'Checking for earlier runs…'
                        : error
                            ? 'Could not load your saved runs.'
                            : selectMode
                                ? 'Tick the runs you want to remove, then delete them together.'
                                : `${runs.length} saved ${runs.length === 1 ? 'run' : 'runs'} — open one to compare its results.`}</p>
                </div>
                {!!runs.length && (
                    <div className="sbt-history-bulk">
                        {notice && <span className={`sbt-bulk-note ${notice.tone || ''}`}>{notice.text}</span>}
                        {!selectMode ? (
                            <button type="button" className="btn btn-ghost btn-sm" onClick={onToggleSelectMode}>Select</button>
                        ) : (
                            <>
                                <span className="sbt-bulk-count">{selectedCount} selected</span>
                                <button type="button" className="btn btn-ghost btn-sm" onClick={allSelected ? onClearSelection : onSelectAll}>
                                    {allSelected ? 'Clear selection' : 'Select all'}
                                </button>
                                <button type="button" className="btn btn-danger btn-sm" onClick={onDeleteSelected} disabled={!selectedCount || bulkDeleting}>
                                    {bulkDeleting ? 'Deleting…' : 'Delete selected'}
                                </button>
                                <button type="button" className="btn btn-ghost btn-sm" onClick={onToggleSelectMode}>Done</button>
                            </>
                        )}
                    </div>
                )}
            </div>
            {loading ? (
                <div className="sbt-history-empty">Loading runs…</div>
            ) : error ? (
                <div className="sbt-history-empty sbt-history-error" role="alert">
                    <i className="fa-solid fa-triangle-exclamation" aria-hidden="true" />
                    <span><strong>Couldn’t load run history</strong>{error}</span>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>
                        <i className="fa-solid fa-rotate-right" aria-hidden="true" /> Try again
                    </button>
                </div>
            ) : !runs.length ? (
                <div className="sbt-history-empty">No strategy backtests yet. Run your first one above.</div>
            ) : (
                <div className="sbt-history-list">
                    {runs.map((run) => {
                        const stats = run.stats || {};
                        const isActive = run._id === activeId;
                        const running = run.status === 'running' || run.status === 'queued';
                        const isSelected = !!selectMode && selected?.has(run._id);
                        return (
                            <div
                                key={run._id}
                                className={`sbt-history-item${isActive ? ' active' : ''}${isSelected ? ' selected' : ''}${selectMode ? ' selecting' : ''}`}
                                onClick={() => onOpen(run._id)}
                            >
                                {selectMode && (
                                    <label className="sbt-history-check" onClick={(event) => event.stopPropagation()}>
                                        <input
                                            type="checkbox"
                                            checked={!!isSelected}
                                            onChange={() => onToggleSelect(run._id)}
                                            aria-label={`Select ${run.strategyName || 'backtest run'}`}
                                        />
                                    </label>
                                )}
                                <span className={`sbt-history-status ${run.status}`} />
                                {/* The keyboard/focus target is the text block, not the whole row, so the
                                    delete button below is not nested inside a role="button" element. */}
                                <span
                                    className="sbt-history-main"
                                    role="button"
                                    tabIndex={0}
                                    aria-current={isActive ? 'true' : undefined}
                                    onKeyDown={(event) => {
                                        if (event.target !== event.currentTarget) return;
                                        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen(run._id); }
                                    }}
                                >
                                    <strong>{run.strategyName || 'Strategy backtest'}</strong>
                                    <small>{run.symbol} · {String(run.timeframe || '').toUpperCase()} · {fmtDate(run.dateFrom)} → {fmtDate(run.dateTo)}</small>
                                </span>
                                <span className="sbt-history-stats">
                                    {running ? (
                                        <small>{Math.round(run.progress || 0)}% running</small>
                                    ) : run.status === 'error' ? (
                                        <small className="down">Failed</small>
                                    ) : (
                                        <>
                                            <strong className={Number(stats.returnPct) >= 0 ? 'up' : 'down'}>{fmtPct(stats.returnPct)}</strong>
                                            <small>{fmtNum(stats.winRate, 1)}% win · {plural(stats.totalTrades || 0, 'trade')}</small>
                                        </>
                                    )}
                                </span>
                                <button
                                    type="button"
                                    className="sbt-history-delete"
                                    title="Delete run"
                                    aria-label="Delete run"
                                    onClick={(event) => { event.stopPropagation(); onDelete(run._id); }}
                                >
                                    <i className="fa-solid fa-xmark" />
                                </button>
                            </div>
                        );
                    })}
                </div>
            )}
        </section>
    );
}

const FOREX_BACKTEST_SYMBOLS = [
    'EUR_USD', 'GBP_USD', 'USD_JPY', 'AUD_USD', 'USD_CAD', 'USD_CHF', 'NZD_USD',
    'EUR_GBP', 'EUR_JPY', 'GBP_JPY', 'AUD_JPY', 'EUR_CHF', 'EUR_AUD', 'EUR_CAD', 'GBP_CHF', 'XAU_USD', 'XAG_USD',
];
const normalizeFxSymbol = (value) => {
    let s = String(value || '').toUpperCase().trim().replace(/^OANDA:/, '').replace(/[^A-Z0-9]/g, '');
    if (/^[A-Z]{6}$/.test(s)) s = `${s.slice(0, 3)}_${s.slice(3)}`;
    return s || 'EUR_USD';
};

export default function StrategyBacktest({ initialStrategyId = '', onManualReplay }) {
    const navigate = useNavigate();
    const { confirm } = useConfirm();
    const { activeMode } = useAuth();
    const isForex = activeMode === 'forex';
    const fxSymbol = (v) => (isForex ? normalizeFxSymbol(v) : normalizeSymbol(v));
    const [strategies, setStrategies] = useState([]);
    const [strategiesLoading, setStrategiesLoading] = useState(true);
    const [strategiesError, setStrategiesError] = useState('');
    const [strategiesTick, setStrategiesTick] = useState(0);
    const [strategyId, setStrategyId] = useState(initialStrategyId || '');
    const [timeframe, setTimeframe] = useState('');
    const [runs, setRuns] = useState([]);
    const [runsLoading, setRunsLoading] = useState(true);
    const [runsError, setRunsError] = useState('');
    const [activeRun, setActiveRun] = useState(null);
    const [error, setError] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [selectedRuns, setSelectedRuns] = useState(() => new Set());
    const [bulkDeleting, setBulkDeleting] = useState(false);
    const [selectMode, setSelectMode] = useState(false);
    const [historyNotice, setHistoryNotice] = useState(null);
    const noticeTimer = useRef(null);
    const pollRef = useRef(null);
    const autoLoadedRef = useRef(false);
    const skipStrategyDefaults = useRef(false);

    const [form, setForm] = useState({
        symbol: isForex ? 'EUR_USD' : 'BTCUSDT',
        from: daysAgo(90),
        to: TODAY_ISO,
        startBalance: 10000,
        feePct: isForex ? 0 : 0.05,
        slippagePct: isForex ? 0 : 0.02,
        spreadPips: 1.0,
        maxTradesPerDay: 3,
        dailyDrawdownLimit: 50,
    });

    const selectedStrategy = useMemo(
        () => strategies.find((s) => s._id === strategyId) || null,
        [strategies, strategyId],
    );

    // History now comes back complete (the API no longer hides older runs
    // behind a 60-row window), so a deleted run cannot be replaced by an older
    // one on reload.
    const loadRuns = useCallback(async () => {
        setRunsLoading(true);
        try {
            const data = await api.get('/api/backtest/strategy');
            setRunsError('');
            setRuns((data.runs || []).filter((r) => {
                const fxRun = r.settings?.assetClass === 'forex' || r.venue === 'oanda';
                return fxRun === isForex;
            }));
        } catch (err) {
            // Surface this as its own error state — an unreachable server must
            // not look like "you have never run a backtest".
            setRuns([]);
            setRunsError(err?.message || 'Could not load your run history.');
        } finally {
            setRunsLoading(false);
        }
    }, [isForex]);

    useEffect(() => {
        let cancelled = false;
        setStrategiesLoading(true);
        setStrategiesError('');
        (async () => {
            try {
                const data = await api.get('/api/strategy');
                if (cancelled) return;
                const list = (data.strategies || []).filter((s) => (s.assetClass === 'forex') === isForex);
                setStrategies(list);
                setStrategyId((current) => {
                    if (current && list.some((s) => s._id === current)) return current;
                    if (initialStrategyId && list.some((s) => s._id === initialStrategyId)) return initialStrategyId;
                    return list[0]?._id || '';
                });
            } catch (err) {
                if (!cancelled) {
                    setStrategies([]);
                    setStrategiesError(err?.message || 'Could not load your saved strategies.');
                }
            } finally {
                if (!cancelled) {
                    setStrategiesLoading(false);
                    loadRuns();
                }
            }
        })();
        return () => { cancelled = true; };
    }, [initialStrategyId, loadRuns, isForex, strategiesTick]);

    useEffect(() => {
        if (!selectedStrategy) return;
        if (skipStrategyDefaults.current) {
            skipStrategyDefaults.current = false;
            return;
        }
        setActiveRun(null);
        setError('');
        // Each strategy starts from its own default timeframe; the picker below
        // lets the user test the same rules on another timeframe before running.
        setTimeframe(normalizeTf(selectedStrategy.timeframe || '5m'));
        setForm((current) => ({
            ...current,
            symbol: isForex
                ? normalizeFxSymbol((selectedStrategy.coins || [])[0] || current.symbol)
                : normalizeSymbol((selectedStrategy.coins || [])[0] || current.symbol),
            maxTradesPerDay: selectedStrategy.maxTradesPerDay || 3,
            dailyDrawdownLimit: selectedStrategy.dailyDrawdownLimit ?? 50,
        }));
    }, [selectedStrategy]);

    const applyRunSettings = useCallback((run) => {
        if (!run) return;
        if (run.strategyId && run.strategyId !== strategyId) {
            skipStrategyDefaults.current = true;
            setStrategyId(run.strategyId);
        }
        const settings = run.settings || {};
        const runTf = normalizeTf(run.timeframe || settings.timeframe || '5m');
        setTimeframe(runTf);
        setForm((current) => {
            const fxRun = settings.assetClass === 'forex' || run.venue === 'oanda';
            return {
                ...current,
                symbol: fxRun ? normalizeFxSymbol(run.symbol || current.symbol) : normalizeSymbol(run.symbol || current.symbol),
                from: run.dateFrom ? toDateInput(run.dateFrom) : current.from,
                to: run.dateTo ? toDateInput(run.dateTo) : current.to,
                startBalance: settings.startBalance ?? current.startBalance,
                feePct: settings.feeRate != null ? Number((Number(settings.feeRate) * 100).toFixed(4)) : current.feePct,
                slippagePct: settings.slippageRate != null ? Number((Number(settings.slippageRate) * 100).toFixed(4)) : current.slippagePct,
                spreadPips: settings.spreadPips != null ? settings.spreadPips : current.spreadPips,
                maxTradesPerDay: settings.maxTradesPerDay ?? current.maxTradesPerDay,
                dailyDrawdownLimit: settings.dailyDrawdownLimit ?? current.dailyDrawdownLimit,
            };
        });
    }, [strategyId]);

    useEffect(() => {
        if (autoLoadedRef.current || !initialStrategyId || runsLoading) return;
        const latest = runs.find((run) => run.strategyId === initialStrategyId);
        if (!latest) return;
        autoLoadedRef.current = true;
        api.get(`/api/backtest/strategy/${latest._id}`)
            .then((data) => {
                if (data?.run) {
                    setActiveRun(data.run);
                    applyRunSettings(data.run);
                }
            })
            .catch(() => {});
    }, [initialStrategyId, runs, runsLoading, applyRunSettings]);

    useEffect(() => () => {
        if (pollRef.current) clearInterval(pollRef.current);
    }, []);

    useEffect(() => {
        if (!activeRun || !['queued', 'running'].includes(activeRun.status)) return undefined;
        if (pollRef.current) clearInterval(pollRef.current);
        const runId = activeRun._id;
        pollRef.current = setInterval(async () => {
            try {
                const data = await api.get(`/api/backtest/strategy/${runId}`);
                if (data?.run) {
                    setActiveRun(data.run);
                    setRuns((current) => current.map((item) => (
                        item._id === data.run._id
                            ? {
                                ...item,
                                status: data.run.status,
                                progress: data.run.progress,
                                message: data.run.message,
                                stats: data.run.stats,
                                dateFrom: data.run.dateFrom,
                                dateTo: data.run.dateTo,
                            }
                            : item
                    )));
                    if (['complete', 'error'].includes(data.run.status)) {
                        clearInterval(pollRef.current);
                        pollRef.current = null;
                        loadRuns();
                    }
                }
            } catch {
                // Keep polling through a transient network error.
            }
        }, 900);
        return () => {
            if (pollRef.current) clearInterval(pollRef.current);
            pollRef.current = null;
        };
    }, [activeRun?._id, activeRun?.status, loadRuns]);

    const tfOptions = useMemo(
        () => (isForex ? TIMEFRAMES.filter((tf) => tf !== '3m') : TIMEFRAMES),
        [isForex],
    );
    const symbolOptions = useMemo(() => {
        let list;
        if (isForex) {
            const fromStrategy = (selectedStrategy?.coins || []).map(normalizeFxSymbol);
            list = [...new Set([...fromStrategy, ...FOREX_BACKTEST_SYMBOLS])];
        } else {
            const fromStrategy = (selectedStrategy?.coins || []).map(normalizeSymbol);
            list = [...new Set([...fromStrategy, ...FUTURES_UNIVERSE])].sort();
        }
        // A run opened from history can carry a symbol outside the default list
        // (custom tickers). Keep it selectable instead of letting the <select>
        // silently fall back to the first option.
        const current = form.symbol;
        return current && !list.includes(current) ? [current, ...list] : list;
    }, [selectedStrategy, isForex, form.symbol]);

    // The timeframe starts at the strategy's default but is a normal field of
    // the run: the same rules can be tested on another timeframe.
    const runTimeframe = tfOptions.includes(timeframe) ? timeframe : normalizeTf(selectedStrategy?.timeframe || '5m');
    const capDays = Math.max(1, Math.floor((20000 * TF_MINUTES[runTimeframe]) / 1440));
    const strategyCoins = useMemo(() => {
        const seen = new Set();
        const out = [];
        (selectedStrategy?.coins || []).forEach((coin) => {
            const sym = isForex ? normalizeFxSymbol(coin) : normalizeSymbol(coin);
            if (sym && !seen.has(sym)) { seen.add(sym); out.push(sym); }
        });
        return out;
    }, [selectedStrategy, isForex]);
    const runSymbol = isForex ? normalizeFxSymbol(form.symbol) : normalizeSymbol(form.symbol);

    function update(field, value) {
        setForm((current) => ({ ...current, [field]: value }));
    }

    async function handleRun(event) {
        event.preventDefault();
        setError('');
        if (!strategyId || !selectedStrategy) {
            setError('Choose a saved strategy first.');
            return;
        }
        // The form is noValidate so these checks (and their styled message)
        // always run — including "start date is after end date", which the
        // browser used to block with a native tooltip before React saw it.
        if (!form.from || !form.to || form.to <= form.from) {
            setError('Choose a valid date range — the start date must be on or before the end date.');
            return;
        }
        if (form.to > TODAY_ISO) {
            setError('The end date cannot be in the future.');
            return;
        }
        const balance = Number(form.startBalance);
        if (form.startBalance === '' || !Number.isFinite(balance) || balance < 100) {
            setError('Starting balance must be at least 100.');
            return;
        }
        if (balance > 10000000) {
            setError('Starting balance cannot be more than 10,000,000.');
            return;
        }
        if (!isForex) {
            const fee = Number(form.feePct);
            const slip = Number(form.slippagePct);
            if (form.feePct === '' || !Number.isFinite(fee) || fee < 0 || fee > 2) {
                setError('Fee must be between 0 and 2% per side.');
                return;
            }
            if (form.slippagePct === '' || !Number.isFinite(slip) || slip < 0 || slip > 2) {
                setError('Slippage must be between 0 and 2% per side.');
                return;
            }
        } else if (form.spreadPips !== '') {
            const spread = Number(form.spreadPips);
            if (!Number.isFinite(spread) || spread < 0 || spread > 1000) {
                setError('Spread must be between 0 and 1000 pips.');
                return;
            }
        }
        setSubmitting(true);
        try {
            const payload = {
                strategyId,
                symbol: runSymbol,
                timeframe: runTimeframe,
                from: `${form.from}T00:00:00.000Z`,
                to: `${form.to}T23:59:59.999Z`,
                startBalance: balance,
                feeRate: isForex ? 0 : Number((Number(form.feePct) / 100).toFixed(6)),
                slippageRate: isForex ? 0 : Number((Number(form.slippagePct) / 100).toFixed(6)),
                spreadPips: isForex ? Math.max(0, Number(form.spreadPips) || 0) : undefined,
                maxTradesPerDay: Number(form.maxTradesPerDay),
                dailyDrawdownLimit: Number(form.dailyDrawdownLimit),
            };
            const data = await api.post('/api/backtest/strategy', payload);
            setActiveRun(data.run);
            loadRuns();
        } catch (err) {
            const runId = err?.data?.runId;
            if (runId) {
                try {
                    const data = await api.get(`/api/backtest/strategy/${runId}`);
                    setActiveRun(data.run);
                } catch { /* keep the error visible */ }
            }
            setError(err?.message || 'Could not start the backtest.');
        } finally {
            setSubmitting(false);
        }
    }

    async function openRun(runId) {
        try {
            const data = await api.get(`/api/backtest/strategy/${runId}`);
            if (data?.run) {
                setActiveRun(data.run);
                applyRunSettings(data.run);
            }
        } catch (err) {
            setError(err?.message || 'Could not load that run.');
        }
    }

    function showHistoryNotice(text, tone = 'ok') {
        setHistoryNotice({ text, tone });
        if (noticeTimer.current) clearTimeout(noticeTimer.current);
        noticeTimer.current = setTimeout(() => setHistoryNotice(null), 4000);
    }

    function exitSelectMode() {
        setSelectMode(false);
        setSelectedRuns(new Set());
    }

    async function deleteRun(runId) {
        if (!runId) return;
        const run = runs.find((item) => item._id === runId);
        const ok = await confirm({
            title: 'Delete this backtest run?',
            message: run
                ? `${run.strategyName || 'Strategy backtest'} · ${run.symbol} · ${fmtDate(run.dateFrom)} → ${fmtDate(run.dateTo)}. This cannot be undone.`
                : 'This run and its trades will be removed permanently.',
            confirmLabel: 'Delete run',
            tone: 'danger',
        });
        if (!ok) return;
        try {
            await api.del(`/api/backtest/strategy/${runId}`);
            if (activeRun?._id === runId) setActiveRun(null);
            // Remove it locally instead of refetching: the history is capped at
            // 60 rows, so a refetch refills the gap with older runs and looks
            // like nothing was deleted.
            setRuns((prev) => prev.filter((item) => item._id !== runId));
            setSelectedRuns((prev) => {
                if (!prev.has(runId)) return prev;
                const next = new Set(prev);
                next.delete(runId);
                return next;
            });
            showHistoryNotice('Run deleted.');
        } catch (err) {
            showHistoryNotice(`Could not delete: ${err?.message || 'unknown error'}`, 'err');
            setError(err?.message || 'Could not delete that run.');
        }
    }

    function toggleRunSelected(runId) {
        setSelectedRuns((prev) => {
            const next = new Set(prev);
            if (next.has(runId)) next.delete(runId); else next.add(runId);
            return next;
        });
    }

    async function deleteSelectedRuns() {
        const ids = [...selectedRuns];
        if (!ids.length) return;
        const ok = await confirm({
            title: `Delete ${ids.length} backtest ${ids.length === 1 ? 'run' : 'runs'}?`,
            message: 'The selected runs and all of their simulated trades will be removed permanently. This cannot be undone.',
            confirmLabel: ids.length === 1 ? 'Delete run' : `Delete ${ids.length} runs`,
            tone: 'danger',
        });
        if (!ok) return;
        setBulkDeleting(true);
        const results = await Promise.allSettled(ids.map((id) => api.del(`/api/backtest/strategy/${id}`)));
        const removed = new Set(ids.filter((_, index) => results[index].status === 'fulfilled'));
        const failed = ids.filter((_, index) => results[index].status === 'rejected');
        setBulkDeleting(false);
        if (removed.size) {
            setRuns((prev) => prev.filter((item) => !removed.has(item._id)));
            if (activeRun?._id && removed.has(activeRun._id)) setActiveRun(null);
        }
        setSelectedRuns((prev) => {
            const next = new Set(prev);
            removed.forEach((id) => next.delete(id));
            return next;
        });
        if (failed.length) {
            showHistoryNotice(`${failed.length} of ${ids.length} could not be deleted`, 'err');
            setError('Some runs could not be deleted. Try again.');
        } else {
            showHistoryNotice(`${removed.size} ${removed.size === 1 ? 'run' : 'runs'} deleted.`);
            if (removed.size === ids.length) exitSelectMode();
        }
    }

    function openChart(run, tradeIndex = null) {
        if (!run?._id) return;
        const params = new URLSearchParams({ mode: 'strategy', run: run._id });
        if (run.strategyId) params.set('strategy', run.strategyId);
        if (tradeIndex != null) params.set('trade', String(tradeIndex));
        navigate(`/backtest?${params.toString()}`);
    }

    return (
        <div className="bt-page sbt-page">
            <div className="bt-page-heading">
                <div>
                    <span className="bt-eyebrow"><i className="fa-solid fa-flask" /> STRATEGY BACKTEST</span>
                    <h1>Test a saved strategy</h1>
                    <p>Replay historical candles and let the same rule engine trade automatically—no exchange keys, no real orders.</p>
                </div>
                <button type="button" className="btn btn-secondary" onClick={onManualReplay}>
                    <i className="fa-solid fa-hand-pointer" /> Manual replay
                </button>
            </div>

            {strategiesLoading ? (
                <div className="sbt-empty"><i className="fa-solid fa-circle-notch fa-spin" /><strong>Loading strategies…</strong></div>
            ) : strategiesError ? (
                <div className="sbt-empty sbt-empty-large sbt-error-state" role="alert">
                    <i className="fa-solid fa-triangle-exclamation" />
                    <strong>Couldn’t load your strategies</strong>
                    <p>{strategiesError} Your saved strategies are untouched — this is only a loading problem.</p>
                    <button type="button" className="btn btn-secondary" onClick={() => setStrategiesTick((n) => n + 1)}>
                        <i className="fa-solid fa-rotate-right" /> Try again
                    </button>
                </div>
            ) : !strategies.length ? (
                <div className="sbt-empty sbt-empty-large">
                    <i className="fa-solid fa-diagram-project" />
                    <strong>No saved strategies yet</strong>
                    <p>Build and save a strategy first, then come back here to test it against historical candles.</p>
                    <Link className="btn btn-primary" to="/strategy">Open strategy builder</Link>
                </div>
            ) : (
                <>
                    <div className="sbt-layout">
                        <form className="sbt-config" onSubmit={handleRun} noValidate>
                            <div className="sbt-config-head">
                                <h2>Configuration</h2>
                                <span>Saved strategy</span>
                            </div>

                            <label className="field sbt-full">
                                <span className="field-label">Strategy</span>
                                <select className="select" value={strategyId} onChange={(event) => setStrategyId(event.target.value)}>
                                    {strategies.map((strategy) => (
                                        <option key={strategy._id} value={strategy._id}>{strategy.name || 'Untitled Strategy'}</option>
                                    ))}
                                </select>
                            </label>

                            <RulesSummary strategy={selectedStrategy} />

                            {strategyCoins.length > 1 && (
                                <div className="sbt-coin-picks">
                                    <span className="sbt-coin-picks-label" id="sbtCoinPicksLabel">Coins in this strategy — pick one to test</span>
                                    <div className="sbt-coin-picks-row" role="group" aria-labelledby="sbtCoinPicksLabel">
                                        {strategyCoins.map((sym) => (
                                            <button
                                                key={sym}
                                                type="button"
                                                className={`sbt-coin-chip${runSymbol === sym ? ' active' : ''}`}
                                                aria-pressed={runSymbol === sym}
                                                onClick={() => update('symbol', sym)}
                                            >
                                                {isForex ? sym.replace('_', '/') : sym.replace('USDT', '')}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            )}

                            <div className="sbt-grid">
                                <label className="field">
                                    <span className="field-label">Symbol</span>
                                    <select className="select" value={form.symbol} onChange={(event) => update('symbol', event.target.value)}>
                                        {symbolOptions.map((symbol) => <option key={symbol} value={symbol}>{symbol}</option>)}
                                    </select>
                                </label>
                                <label className="field">
                                    <span className="field-label">Timeframe</span>
                                    <select
                                        className="select"
                                        value={runTimeframe}
                                        onChange={(event) => setTimeframe(event.target.value)}
                                        aria-label="Backtest timeframe"
                                    >
                                        {tfOptions.map((tf) => <option key={tf} value={tf}>{tf}</option>)}
                                    </select>
                                </label>
                                <label className="field">
                                    <span className="field-label">From</span>
                                    <input className="input" type="date" value={form.from} max={form.to} onChange={(event) => update('from', event.target.value)} />
                                </label>
                                <label className="field">
                                    <span className="field-label">To</span>
                                    <input className="input" type="date" value={form.to} max={TODAY_ISO} onChange={(event) => update('to', event.target.value)} />
                                </label>
                                <label className="field">
                                    <span className="field-label">Starting balance</span>
                                    <input className="input input-mono" type="number" min="100" max="10000000" step="any" value={form.startBalance} onChange={(event) => update('startBalance', event.target.value)} />
                                </label>
                                {isForex ? (
                                    <label className="field">
                                        <span className="field-label">Spread (pips)</span>
                                        <input className="input input-mono" type="number" min="0" max="1000" step="0.1" value={form.spreadPips} onChange={(event) => update('spreadPips', event.target.value)} />
                                    </label>
                                ) : (
                                    <>
                                        <label className="field">
                                            <span className="field-label">Fee (% per side)</span>
                                            <input className="input input-mono" type="number" min="0" max="2" step="any" value={form.feePct} onChange={(event) => update('feePct', event.target.value)} />
                                        </label>
                                        <label className="field sbt-field-full">
                                            <span className="field-label">Slippage (% per side)</span>
                                            <input className="input input-mono" type="number" min="0" max="2" step="any" value={form.slippagePct} onChange={(event) => update('slippagePct', event.target.value)} />
                                        </label>
                                    </>
                                )}
                            </div>

                            <details className="sbt-advanced">
                                <summary>Advanced guardrails</summary>
                                <div className="sbt-grid">
                                <label className="field">
                                    <span className="field-label">Max trades / day</span>
                                    <input className="input input-mono" type="number" min="1" max="100" step="any" value={form.maxTradesPerDay} onChange={(event) => update('maxTradesPerDay', event.target.value)} />
                                </label>
                                <label className="field sbt-field-full">
                                    <span className="field-label">Daily drawdown limit ($)</span>
                                    <input className="input input-mono" type="number" min="0" step="any" value={form.dailyDrawdownLimit} onChange={(event) => update('dailyDrawdownLimit', event.target.value)} />
                                </label>
                            </div>
                            <p className="sbt-hint">A limit of 0 disables the daily drawdown guardrail. When hit, the run skips new entries for the rest of that day.</p>
                        </details>

                            <div className="sbt-cap-note">
                                <i className="fa-solid fa-circle-info" />
                                <span>Runs are capped at 20,000 {runTimeframe.toUpperCase()} candles (~{capDays.toLocaleString('en-US')} days on this timeframe). The server will trim longer ranges and warn you.</span>
                            </div>

                            {error && <div className="sbt-form-error"><i className="fa-solid fa-triangle-exclamation" /> {error}</div>}

                            <button className="btn btn-primary sbt-run-btn" type="submit" disabled={submitting || !selectedStrategy}>
                                {submitting ? <><i className="fa-solid fa-circle-notch fa-spin" /> Starting…</> : <><i className="fa-solid fa-play" /> Run backtest</>}
                            </button>
                            <p className="sbt-hint">
                                {isForex
                                    ? 'Simulated results only. Historical forex candles from Yahoo Finance with spread-based fills (buy at ask, sell at bid) and session gaps preserved. Intraday data covers roughly the last 60 days.'
                                    : 'Simulated results only. Historical data comes from Binance USDT-M futures.'}
                            </p>
                        </form>

                        <section className="sbt-results">
                            <RunResults run={activeRun} onDelete={deleteRun} onOpenChart={openChart} />
                        </section>
                    </div>

                    <RunHistory
                        runs={runs}
                        loading={runsLoading}
                        error={runsError}
                        onRetry={loadRuns}
                        onOpen={openRun}
                        onDelete={deleteRun}
                        activeId={activeRun?._id}
                        selected={selectedRuns}
                        onToggleSelect={toggleRunSelected}
                        onSelectAll={() => setSelectedRuns(new Set(runs.map((run) => run._id)))}
                        onClearSelection={() => setSelectedRuns(new Set())}
                        onDeleteSelected={deleteSelectedRuns}
                        bulkDeleting={bulkDeleting}
                        selectMode={selectMode}
                        onToggleSelectMode={() => { if (selectMode) exitSelectMode(); else setSelectMode(true); }}
                        notice={historyNotice}
                    />
                </>
            )}
        </div>
    );
}
