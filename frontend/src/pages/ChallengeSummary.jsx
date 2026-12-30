import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api } from '../api/client';
import PnlChart from '../components/challenge/PnlChart';
import {
  CHALLENGE_STATUS_META,
  DAILY_DD_LABEL,
  TOTAL_DD_LABEL,
  challengeLimits,
  challengeStatus,
  daysLeftFor,
  fmtMoney,
  fmtPrice,
  fmtSignedMoney,
  formatDateKey,
  isChallengeExpired,
  rulesLocked,
  unrealisedPnl,
} from '../utils/challenge';
import './Backtest.css';
import './ChallengeDetail.css';
import './ChallengeSummary.css';

const RECENT_LIMIT = 10;

function pctOf(value, limit) {
  return limit > 0 ? Math.min(100, Math.max(0, (value / limit) * 100)) : 0;
}

function sideLabel(side) {
  return side === 'long' ? 'LONG' : 'SHORT';
}

export default function ChallengeSummary() {
  const { id } = useParams();
  const navigate = useNavigate();

  const [challenge, setChallenge] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [trades, setTrades] = useState([]);
  const [openTrades, setOpenTrades] = useState([]);
  const [pendingTrades, setPendingTrades] = useState([]);
  const [prices, setPrices] = useState({});
  const [daily, setDaily] = useState(null);
  const [dailyError, setDailyError] = useState('');
  const [extraError, setExtraError] = useState('');

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    setError('');
    try {
      const d = await api.get(`/api/challenge/${id}`);
      if (!d.ok) throw new Error(d.error || 'Failed to load challenge');
      setChallenge(d.challenge);
    } catch (e) {
      setError(e.message || 'Failed to load challenge.');
      setLoading(false);
      return;
    }
    if (!silent) setLoading(false);
    // Supporting data must never block the summary — load it in parallel and
    // surface a quiet note if any one of the requests fails.
    const [tradesRes, openRes, dailyRes] = await Promise.allSettled([
      api.get(`/api/challenge/${id}/trades`),
      api.get(`/api/challenge/${id}/trades/open`),
      api.get(`/api/challenge/${id}/daily-pnl`),
    ]);
    const failures = [];
    if (tradesRes.status === 'fulfilled' && tradesRes.value?.ok) {
      setTrades(tradesRes.value.trades || []);
    } else failures.push('trades');
    if (openRes.status === 'fulfilled' && openRes.value?.ok) {
      setOpenTrades(openRes.value.trades || []);
      setPendingTrades(openRes.value.pending || []);
      setPrices(openRes.value.prices || {});
    } else failures.push('positions');
    if (dailyRes.status === 'fulfilled' && dailyRes.value?.ok) {
      setDaily(dailyRes.value.data || []);
      setDailyError('');
    } else {
      setDaily(null);
      setDailyError(dailyRes.status === 'rejected' ? (dailyRes.reason?.message || 'Failed to load daily P&L.') : 'Failed to load daily P&L.');
      failures.push('daily P&L');
    }
    setExtraError(failures.length ? `Could not load ${failures.join(', ')} right now.` : '');
  }, [id]);

  useEffect(() => { load(); }, [load]);

  // Keep status/metrics/positions fresh; the backend checker can end the
  // challenge at any moment (CHAL-14/15).
  useEffect(() => {
    const timer = setInterval(() => { load({ silent: true }); }, 15000);
    return () => clearInterval(timer);
  }, [load]);

  // Opening a challenge card from a scrolled hub should start at the top.
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  const closed = useMemo(
    () => [...trades]
      .filter((t) => t.status === 'closed')
      .sort((a, b) => new Date(b.closedAt || 0) - new Date(a.closedAt || 0)),
    [trades],
  );

  const stats = useMemo(() => {
    const wins = closed.filter((t) => (Number(t.pnl) || 0) > 0);
    const losses = closed.filter((t) => (Number(t.pnl) || 0) < 0);
    const grossWin = wins.reduce((s, t) => s + (Number(t.pnl) || 0), 0);
    const grossLoss = Math.abs(losses.reduce((s, t) => s + (Number(t.pnl) || 0), 0));
    const avgWin = wins.length ? grossWin / wins.length : 0;
    const avgLoss = losses.length ? grossLoss / losses.length : 0;
    const totalPnl = closed.reduce((s, t) => s + (Number(t.pnl) || 0), 0);
    return {
      wins: wins.length,
      losses: losses.length,
      total: closed.length,
      totalPnl,
      winRate: closed.length ? (wins.length / closed.length) * 100 : null,
      avgWin,
      avgLoss,
      riskReward: avgLoss > 0 && avgWin > 0 ? avgWin / avgLoss : null,
    };
  }, [closed]);

  // Null when any open position has no price: never present missing data as $0.
  const openPnl = useMemo(() => {
    let sum = 0;
    for (const t of openTrades) {
      const value = unrealisedPnl(t, prices[t.symbol]);
      if (value == null) return null;
      sum += value;
    }
    return sum;
  }, [openTrades, prices]);

  if (loading) {
    return (
      <div className="bts-page ch-summary">
        <div className="ch-summary-state" role="status"><i className="fa-solid fa-circle-notch fa-spin" /> Loading challenge summary…</div>
      </div>
    );
  }

  if (error || !challenge) {
    return (
      <div className="bts-page ch-summary">
        <div className="ch-summary-state ch-summary-error" role="alert">
          <i className="fa-solid fa-triangle-exclamation" />
          <strong>Could not load this challenge</strong>
          <span>{error || 'Challenge not found.'}</span>
          <div className="ch-summary-state-actions">
            <button type="button" className="bts-back" onClick={() => navigate('/challenge')}><i className="fa-solid fa-arrow-left" /> All challenges</button>
            <button type="button" className="bts-btn primary" onClick={load}><i className="fa-solid fa-rotate-right" /> Try again</button>
          </div>
        </div>
      </div>
    );
  }

  const status = challengeStatus(challenge);
  const statusMeta = CHALLENGE_STATUS_META[status] || CHALLENGE_STATUS_META['on-track'];
  const { size, target, maxDailyDD, maxTotalDD } = challengeLimits(challenge);
  const pnl = Number(challenge.totalPnl) || 0;
  const balance = size + pnl;
  const roi = size > 0 ? (pnl / size) * 100 : 0;
  const profitPct = pctOf(pnl, target);
  const totalUsed = pctOf(-Math.min(0, Number(challenge.totalDrawdown) || 0), maxTotalDD);
  const dailyUsed = pctOf(-Math.min(0, Number(challenge.dailyDrawdown) || 0), maxDailyDD);
  const daysLeft = daysLeftFor(challenge);
  const duration = Number(challenge.durationDays) || 30;
  const canTrade = challenge.status === 'active' && !isChallengeExpired(challenge);
  const profitColor = profitPct >= 100 ? '#3ddfa4' : '#2b7fff';
  const ddColor = (used) => (used > 70 ? '#ff6b8a' : used > 40 ? '#f0a93d' : '#5f6e82');

  const statCards = [
    { label: 'Total P&L', value: fmtSignedMoney(pnl), tone: pnl >= 0 ? 'pos' : 'neg' },
    { label: 'Win rate', value: stats.winRate == null ? '—' : `${stats.winRate.toFixed(1)}%` },
    { label: 'Risk / reward', value: stats.riskReward == null ? '—' : stats.riskReward.toFixed(2) },
    { label: 'Wins', value: challenge.wins ?? stats.wins, tone: 'pos' },
    { label: 'Losses', value: challenge.losses ?? stats.losses, tone: 'neg' },
    { label: 'ROI', value: `${roi >= 0 ? '+' : ''}${roi.toFixed(2)}%`, tone: roi >= 0 ? 'pos' : 'neg' },
  ];

  const openChart = () => navigate(`/challenge/${challenge._id}/chart`);
  const goToChart = (
    <button type="button" className="bts-btn primary" onClick={openChart}>
      Go to chart <i className="fa-solid fa-arrow-right" />
    </button>
  );

  const recentTrades = closed.slice(0, RECENT_LIMIT);
  const previewTrades = openTrades.slice(0, 3);

  return (
    <div className="bts-page ch-summary">
      <div className="bts-topbar">
        <button type="button" className="bts-back" onClick={() => navigate('/challenge')}>
          <i className="fa-solid fa-arrow-left" /> All challenges
        </button>
        <div className="bts-topbar-actions">
          <span className={`bt-status-pill ${statusMeta.pill}`}><i className={`fa-solid ${statusMeta.icon}`} /> {statusMeta.label}</span>
          {rulesLocked(challenge) ? (
            <span className="ch-locked-chip" title="Rules lock once trading starts or the challenge ends">
              <i className="fa-solid fa-lock" /> Rules locked
            </span>
          ) : (
            <button type="button" className="bts-btn" onClick={() => navigate(`/challenge?edit=${challenge._id}`)}>
              <i className="fa-solid fa-pen" /> Edit rules
            </button>
          )}
          {goToChart}
        </div>
      </div>

      <div className="bts-heading">
        <div>
          <span className="bts-eyebrow">CHALLENGE SUMMARY</span>
          <h1>{challenge.title || 'Challenge'}</h1>
          <p>
            {fmtMoney(size)} account · {Number(challenge.profitTargetPct) || 0}% profit target · Started {formatDateKey(challenge.startDate)} · {daysLeft} day{daysLeft === 1 ? '' : 's'} left
          </p>
        </div>
      </div>

      {extraError && (
        <div className="ch-summary-note" role="status">
          <i className="fa-solid fa-circle-info" /> {extraError}{' '}
          <button type="button" onClick={load}>Refresh</button>
        </div>
      )}

      <div className="bts-hero">
        <section className="bts-card bts-session-card">
          <span className="bts-eyebrow">FUNDED ACCOUNT CHALLENGE</span>
          <h2>{challenge.title || 'Challenge'}</h2>
          <div className="bts-meta-line">{fmtMoney(size)} account · {Number(challenge.profitTargetPct) || 0}% target</div>
          <div className="bts-meta-line">Started {formatDateKey(challenge.startDate)} · {duration}-day challenge</div>
          <div className="bts-meta-line">
            {challenge.tradesCount || 0} closed trade{challenge.tradesCount === 1 ? '' : 's'} · {challenge.wins || 0}W / {challenge.losses || 0}L
          </div>
          <div className="bts-meta-line">
            {openTrades.length} open position{openTrades.length === 1 ? '' : 's'} · {pendingTrades.length} pending order{pendingTrades.length === 1 ? '' : 's'}
          </div>
          <div className="bts-go-wrap">
            {canTrade ? goToChart : <span className="ch-locked-chip"><i className="fa-solid fa-lock" /> Trading locked — challenge ended</span>}
          </div>
        </section>

        <section className="bts-card bts-balance-card">
          <span className="bts-label">Account balance · virtual</span>
          <strong className="bts-balance-value">{fmtMoney(balance, 2)}</strong>
          <div className="bts-balance-sub">Starting balance <strong>{fmtMoney(size, 2)}</strong></div>
          <div className="bts-balance-sub">Total P&amp;L <strong className={pnl >= 0 ? 'pos' : 'neg'}>{fmtSignedMoney(pnl)}</strong></div>
          <div className="bts-balance-sub">Open P&amp;L <strong className={openPnl == null ? '' : openPnl >= 0 ? 'pos' : 'neg'}>{openPnl == null ? 'No price' : fmtSignedMoney(openPnl)}</strong></div>
          <div className="bts-balance-sub">ROI <strong className={roi >= 0 ? 'pos' : 'neg'}>{roi >= 0 ? '+' : ''}{roi.toFixed(2)}%</strong></div>
        </section>

        <section className="bts-card bts-details-card">
          <span className="bts-label">Challenge rules</span>
          <div className="bts-detail-row"><span>Profit target</span><strong>{Number(challenge.profitTargetPct) || 0}% · {fmtMoney(target)}</strong></div>
          <div className="bts-detail-row"><span>{DAILY_DD_LABEL}</span><strong>{Number(challenge.maxDailyDrawdownPct) || 0}% · {fmtMoney(maxDailyDD)}</strong></div>
          <div className="bts-detail-row"><span>{TOTAL_DD_LABEL}</span><strong>{Number(challenge.maxTotalDrawdownPct) || 0}% · {fmtMoney(maxTotalDD)}</strong></div>
          <div className="bts-detail-row"><span>Duration</span><strong>{duration} days</strong></div>
          <div className="bts-detail-row"><span>Days left</span><strong>{daysLeft} of {duration}</strong></div>
        </section>
      </div>

      <div className="bts-chart-grid">
        <section className="bts-card ch-progress-card">
          <div className="bts-card-head"><h3>Progress</h3><span>Target {fmtMoney(target)}</span></div>
          <div className="ch-meter">
            <div className="ch-meter-head">
              <span>Profit progress</span>
              <strong style={{ color: profitColor }}>{fmtSignedMoney(pnl)} / {fmtMoney(target)}</strong>
            </div>
            <div className="ch-meter-track"><i style={{ width: `${profitPct}%`, background: profitColor }} /></div>
            <div className="ch-meter-foot">{profitPct.toFixed(1)}% of {Number(challenge.profitTargetPct) || 0}% target</div>
          </div>
          <div className="ch-meter">
            <div className="ch-meter-head">
              <span>Daily drawdown (equity, from day-start UTC)</span>
              <strong style={{ color: ddColor(dailyUsed) }}>{dailyUsed.toFixed(1)}% used</strong>
            </div>
            <div className="ch-meter-track"><i style={{ width: `${dailyUsed}%`, background: ddColor(dailyUsed) }} /></div>
            <div className="ch-meter-foot">{fmtMoney(-Math.min(0, Number(challenge.dailyDrawdown) || 0), 2)} of {fmtMoney(maxDailyDD)} daily limit</div>
          </div>
          <div className="ch-meter">
            <div className="ch-meter-head">
              <span>Total drawdown (static, from starting balance)</span>
              <strong style={{ color: ddColor(totalUsed) }}>{totalUsed.toFixed(1)}% used</strong>
            </div>
            <div className="ch-meter-track"><i style={{ width: `${totalUsed}%`, background: ddColor(totalUsed) }} /></div>
            <div className="ch-meter-foot">{fmtMoney(-Math.min(0, Number(challenge.totalDrawdown) || 0), 2)} of {fmtMoney(maxTotalDD)} max limit</div>
          </div>
        </section>

        <section className="bts-card ch-daily-card">
          <div className="bts-card-head"><h3>Daily P&amp;L</h3><span>{daily ? `${daily.length} day${daily.length === 1 ? '' : 's'}` : ''}</span></div>
          {dailyError ? (
            <div className="ch-card-empty"><i className="fa-solid fa-triangle-exclamation" /> {dailyError}</div>
          ) : !daily || !daily.length || (!daily.some((d) => d.pnl !== 0) && stats.total === 0) ? (
            <div className="ch-card-empty"><i className="fa-regular fa-chart-bar" /> No daily P&amp;L yet. Closed trades appear here.</div>
          ) : (
            <PnlChart data={daily} className="ch-summary-pnl" />
          )}
        </section>

        <section className="bts-card ch-open-card">
          <div className="bts-card-head">
            <h3>Open positions</h3>
            <span>{openTrades.length} open · {pendingTrades.length} pending</span>
          </div>
          {previewTrades.length === 0 && pendingTrades.length === 0 ? (
            <div className="ch-card-empty ch-card-empty-col">
              <i className="fa-regular fa-folder-open" />
              <span>No open positions or pending orders.</span>
              <small>{canTrade ? 'Open the chart to place your first challenge trade.' : 'Trading is locked for this challenge.'}</small>
            </div>
          ) : (
            <>
              <div className="ch-open-list">
                {previewTrades.map((t) => {
                  const entry = Number(t.entryPrice) || 0;
                  const upnl = unrealisedPnl(t, prices[t.symbol]);
                  return (
                    <div className="ch-open-row" key={t._id}>
                      <div className="ch-open-main">
                        <strong>{t.symbol}</strong>
                        <span className={`cd-side-pill ${t.side}`}>{sideLabel(t.side)}</span>
                        <small>{t.leverage || 1}x · entry ${fmtPrice(entry)}</small>
                      </div>
                      <b className={upnl == null ? '' : upnl >= 0 ? 'pos' : 'neg'}>{upnl == null ? 'No price' : fmtSignedMoney(upnl)}</b>
                    </div>
                  );
                })}
                {openTrades.length > previewTrades.length && (
                  <div className="ch-open-more">+{openTrades.length - previewTrades.length} more open position{openTrades.length - previewTrades.length === 1 ? '' : 's'}</div>
                )}
                {pendingTrades.length > 0 && (
                  <div className="ch-open-more"><i className="fa-regular fa-clock" /> {pendingTrades.length} pending limit order{pendingTrades.length === 1 ? '' : 's'}</div>
                )}
              </div>
              <div className="ch-open-foot">
                <span>Unrealized <strong className={openPnl == null ? '' : openPnl >= 0 ? 'pos' : 'neg'}>{openPnl == null ? 'No price' : fmtSignedMoney(openPnl)}</strong></span>
                <button type="button" className="bts-btn" onClick={openChart}>Open in chart <i className="fa-solid fa-arrow-right" /></button>
              </div>
            </>
          )}
        </section>
      </div>

      <div className="bts-stat-grid">
        {statCards.map((card) => (
          <div className="bts-stat-card" key={card.label}>
            <span>{card.label}</span>
            <strong className={card.tone || ''}>{card.value}</strong>
          </div>
        ))}
      </div>

      <section className="bts-card bts-trades-card">
        <div className="bts-card-head">
          <h3>Recent trades</h3>
          <span>{stats.total} closed trade{stats.total === 1 ? '' : 's'}</span>
        </div>
        <div className="bts-table-wrap">
          <table className="bts-table">
            <thead>
              <tr>
                <th>Closed</th><th>Symbol</th><th>Side</th><th>Margin</th><th>Entry</th><th>Exit</th><th>P&amp;L</th><th>R</th><th>Result</th>
              </tr>
            </thead>
            <tbody>
              {recentTrades.length === 0 ? (
                <tr>
                  <td className="bts-empty-row" colSpan={9}>
                    {canTrade ? 'No closed trades yet. Go to the chart and place your first challenge trade.' : 'No closed trades in this challenge.'}
                  </td>
                </tr>
              ) : recentTrades.map((t) => {
                const tradePnl = Number(t.pnl) || 0;
                const rr = t.rrAchieved == null ? null : Number(t.rrAchieved);
                const when = t.closedAt
                  ? `${new Date(t.closedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })} UTC`
                  : '—';
                const result = tradePnl > 0 ? 'Win' : tradePnl < 0 ? 'Loss' : 'Break-even';
                return (
                  <tr key={t._id}>
                    <td>{when}</td>
                    <td>{t.symbol}</td>
                    <td className={t.side === 'long' ? 'bts-long' : 'bts-short'}>{sideLabel(t.side)}</td>
                    <td>{fmtMoney(t.quantity, 0)} · {t.leverage || 1}x</td>
                    <td>{fmtPrice(t.entryPrice)}</td>
                    <td>{t.exitPrice ? fmtPrice(t.exitPrice) : '—'}</td>
                    <td className={tradePnl >= 0 ? 'pos' : 'neg'}>{fmtSignedMoney(tradePnl)}</td>
                    <td className={rr == null ? '' : rr >= 0 ? 'pos' : 'neg'}>{rr != null && Number.isFinite(rr) ? `${rr >= 0 ? '+' : ''}${rr.toFixed(2)}R` : '—'}</td>
                    <td className={result === 'Win' ? 'pos' : result === 'Loss' ? 'neg' : ''}>{result}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <p className="bt-footnote ch-summary-foot">
        <i className="fa-solid fa-circle-info" /> Challenge trading is simulated with virtual funds at live market prices — no real order is ever placed.
      </p>
    </div>
  );
}
