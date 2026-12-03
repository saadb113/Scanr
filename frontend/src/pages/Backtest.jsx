import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createChart, CandlestickSeries, HistogramSeries, LineSeries,
  ColorType, CrosshairMode, LineStyle, createSeriesMarkers,
} from 'lightweight-charts';
import { api } from '../api/client';
import PremiumGate from '../components/PremiumGate';
import { fetchBinanceKlinesRange } from '../utils/bybit';
import { FUTURES_UNIVERSE } from '../utils/futuresUniverse';
import './Backtest.css';

// Binance's own interval strings — this page fetches klines straight from
// Binance's public futures REST API, so these are used as-is (no translation
// table needed, unlike the Bybit numeric-timeframe convention used elsewhere).
const TIMEFRAMES = [
  { value: '1m', label: '1m' },
  { value: '5m', label: '5m' },
  { value: '15m', label: '15m' },
  { value: '1h', label: '1h' },
  { value: '4h', label: '4h' },
  { value: '1d', label: '1D' },
];

const SPEEDS = [1, 2, 5, 10];
const BASE_TICK_MS = 900; // reveal interval at 1x
const INITIAL_VISIBLE_CANDLES = 100; // bars of history shown before replay starts revealing new ones
const DEFAULT_TIMEFRAME = '15m';
// Binance USDT-M futures klines effectively start here; the wizard rejects
// dates before this instead of creating a session with no data.
const EARLIEST_REPLAY = '2019-09-08';

// Milliseconds per candle for every replay timeframe. Used to translate a
// replay position across timeframes (the session's saved cursor is a *close
// time*, not a candle count, so 1h→15m lands on the same moment in history).
const TF_MS = {
  '1m': 60 * 1000,
  '5m': 5 * 60 * 1000,
  '15m': 15 * 60 * 1000,
  '1h': 60 * 60 * 1000,
  '4h': 4 * 60 * 60 * 1000,
  '1d': 24 * 60 * 60 * 1000,
};

const tfSec = (timeframe) => (TF_MS[timeframe] || TF_MS[DEFAULT_TIMEFRAME]) / 1000;

// Any stored timeframe that isn't one of ours (older session records, a
// hand-edited value) falls back to the default instead of asking Binance for
// an interval it will reject.
const normalizeTimeframe = (tf) => (TIMEFRAMES.some((t) => t.value === tf) ? tf : DEFAULT_TIMEFRAME);

// Close time (unix seconds) of a candle — the moment the bar finished.
function barCloseSec(candle, timeframe) {
  return candle ? candle.time + tfSec(timeframe) : null;
}

// How many candles of `timeframe` are fully closed at/before `anchorSec`.
// Candles are sorted by open time, so we can stop at the first one that
// closes after the anchor. This is what makes switching timeframe keep the
// replay at the same point in history instead of the same bar index.
function countClosedBy(candles, anchorSec, timeframe) {
  const sec = tfSec(timeframe);
  let n = 0;
  for (let i = 0; i < candles.length; i++) {
    if (candles[i].time + sec <= anchorSec + 0.5) n = i + 1;
    else break;
  }
  return n;
}

// Resolve where a stored session should resume: the saved close-time anchor
// if present, otherwise the legacy candle-count cursor (sessions created
// before cursorTime existed).
function resolveResume(session, candles, timeframe) {
  let anchor = Number.isFinite(session?.cursorTime) ? session.cursorTime : null;
  if (anchor == null && session?.cursorIndex > 0) {
    const i = Math.min(session.cursorIndex, candles.length) - 1;
    if (i >= 0) anchor = barCloseSec(candles[i], timeframe);
  }
  const idx = anchor != null
    ? countClosedBy(candles, anchor, timeframe)
    : Math.min(INITIAL_VISIBLE_CANDLES, Math.max(0, candles.length - 1));
  // A brand-new session has no stored anchor — anchor it to the close of the
  // last initially-visible candle so a later timeframe switch has a reference.
  if (anchor == null) anchor = barCloseSec(candles[idx - 1], timeframe);
  return { idx, anchor };
}

// Candles for a session/timeframe never change, so keep them in memory. This
// makes switching back to an already-loaded timeframe instant and also speeds
// up reopening a session during the same browser session.
const REPLAY_CANDLE_CACHE = new Map();
const REPLAY_CACHE_LIMIT = 18;

async function fetchReplayCandles(symbol, startDate, timeframe) {
  const cacheKey = `${symbol}|${String(startDate).slice(0, 10)}|${timeframe}`;
  if (REPLAY_CANDLE_CACHE.has(cacheKey)) return REPLAY_CANDLE_CACHE.get(cacheKey);
  const sinceMs = new Date(startDate).getTime();
  if (Number.isNaN(sinceMs)) throw new Error('Pick a valid replay date.');
  const candles = await fetchBinanceKlinesRange(symbol, timeframe, sinceMs);
  if (REPLAY_CANDLE_CACHE.size >= REPLAY_CACHE_LIMIT) {
    const oldest = REPLAY_CANDLE_CACHE.keys().next().value;
    REPLAY_CANDLE_CACHE.delete(oldest);
  }
  REPLAY_CANDLE_CACHE.set(cacheKey, candles);
  return candles;
}

function isoDaysAgo(days) {
  return new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
}

function randomIsoDate() {
  // Binance USDT-M futures history realistically starts ~2019-2020 for majors;
  // keep the random window comfortably inside that and leave enough trailing
  // room (45d) for higher timeframes to have bars to replay.
  const earliest = new Date('2020-06-01').getTime();
  const latest = Date.now() - 45 * 86400000;
  const t = earliest + Math.random() * (latest - earliest);
  return new Date(t).toISOString().slice(0, 10);
}

function fmtUsd(n, dec = 2) {
  const v = Number(n) || 0;
  return `${v < 0 ? '-' : ''}$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec })}`;
}

// Design's money() — plain grouped number + currency, no symbol.
function money(value, dec = 2) {
  const v = Number(value) || 0;
  return `${v < 0 ? '−' : ''}${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec })} USDT`;
}

function signed(n, dec = 2) {
  const v = Number(n) || 0;
  return `${v >= 0 ? '+' : '−'}${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec })}`;
}

function fmtPrice(n) {
  if (n == null || Number.isNaN(n)) return '—';
  const v = Number(n);
  const dec = v >= 1000 ? 2 : v >= 1 ? 4 : 6;
  return v.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}

function fmtTime(sec) {
  if (!sec) return '—';
  return new Date(sec * 1000).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
}

function fmtDate(value) {
  if (!value) return '—';
  return new Date(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

// Session display name. The design titles every card with a session name; old
// sessions created before the name field existed get one derived from the pair.
function sessionTitle(session) {
  if (session?.name) return session.name;
  if (!session) return 'Backtest session';
  return `${session.symbol} ${session.timeframe} replay`;
}

// Our two stored statuses ('active' | 'finished') map onto the four labels the
// design shows on a session card.
function sessionStatus(session) {
  if (session.status === 'finished') return { key: 'completed', label: 'Completed' };
  if (session.cursorIndex > 0) return { key: 'in-progress', label: 'In Progress' };
  return { key: 'not-started', label: 'Not Started' };
}

// ── Equity curve — a tiny hand-rolled SVG line (no second chart-library
// instance needed; the stats panel just needs a shape, not an interactive
// chart). points[0] is the starting balance, each subsequent point is equity
// right after a trade closes. ──
function EquityCurve({ points }) {
  if (!points || points.length < 2) {
    return <div className="bt-eq-empty">Equity curve appears after your first closed trade.</div>;
  }
  const w = 300, h = 64;
  const min = Math.min(...points), max = Math.max(...points);
  const range = max - min || 1;
  const stepX = w / (points.length - 1);
  const path = points
    .map((v, i) => `${i === 0 ? 'M' : 'L'} ${(i * stepX).toFixed(2)} ${(h - ((v - min) / range) * (h - 4) - 2).toFixed(2)}`)
    .join(' ');
  const up = points[points.length - 1] >= points[0];
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="bt-eq-svg">
      <path d={path} fill="none" stroke={up ? 'var(--bull-500)' : 'var(--bear-500)'} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

// Session-card sparkline (design-v2/js/backtesting.js drawMini) — painted on a
// canvas so it stays crisp and re-flows with the card width.
function MiniEquity({ points, up }) {
  const ref = useRef(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return undefined;
    const draw = () => {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const ratio = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.round(rect.width * ratio));
      canvas.height = Math.max(1, Math.round(rect.height * ratio));
      const ctx = canvas.getContext('2d');
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, rect.width, rect.height);
      const series = points && points.length > 1 ? points : [1, 1];
      const min = Math.min(...series), max = Math.max(...series), pad = 4;
      ctx.beginPath();
      series.forEach((v, i) => {
        const x = pad + (i / Math.max(1, series.length - 1)) * (rect.width - pad * 2);
        const y = rect.height - pad - ((v - min) / ((max - min) || 1)) * (rect.height - pad * 2);
        if (!i) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = up ? '#2b7fff' : '#f4495f';
      ctx.lineWidth = 1.7;
      ctx.stroke();
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [points, up]);
  return <canvas ref={ref} />;
}

// ═══════════════════════════════════════════════════════════════════════
//  Create wizard — 3 steps, ported from design-v2/backtesting.html
// ═══════════════════════════════════════════════════════════════════════
function emptyConfig() {
  return {
    name: '',
    symbol: 'BTCUSDT',
    timeframe: '',
    startDate: isoDaysAgo(90),
    balance: '10000',
    virtual: true,
  };
}

function CreateWizard({ open, onClose, onCreate, busy, serverError }) {
  const [step, setStep] = useState(1);
  const [mode, setMode] = useState('');
  const [cfg, setCfg] = useState(emptyConfig);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setStep(1);
    setMode('');
    setCfg(emptyConfig());
    setError('');
    document.body.classList.add('bt-modal-open');
    return () => document.body.classList.remove('bt-modal-open');
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    function onKey(e) { if (e.key === 'Escape') onClose(); }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  function set(patch) {
    setCfg((prev) => ({ ...prev, ...patch }));
    setError('');
  }

  function validate() {
    if (!cfg.name.trim()) return 'Add a name for this session.';
    if (!cfg.symbol) return 'Select a trading pair.';
    if (!cfg.startDate) return 'Choose a historical start date.';
    const start = new Date(`${cfg.startDate}T00:00:00`).getTime();
    if (Number.isNaN(start)) return 'That start date is not valid.';
    if (start > Date.now()) return 'The start date has to be in the past.';
    if (cfg.startDate < EARLIEST_REPLAY) return `Binance futures candles only go back to ${fmtDate(EARLIEST_REPLAY)}. Pick a later date.`;
    const balance = Number(cfg.balance);
    if (!Number.isFinite(balance) || balance < 100) return 'Starting virtual balance must be at least 100 USDT.';
    if (!cfg.virtual) return 'Confirm that this session uses virtual funds only before continuing.';
    return '';
  }

  function next() {
    if (step === 1) {
      if (!mode) { setError('Choose Manual replay to continue.'); return; }
      if (!cfg.name.trim()) set({ name: `${cfg.symbol} manual replay` });
      setError('');
      setStep(2);
      return;
    }
    if (step === 2) {
      const problem = validate();
      if (problem) { setError(problem); return; }
      setStep(3);
    }
  }

  const reviewRows = [
    ['Mode', 'Manual replay'],
    ['Session', cfg.name || '—'],
    ['Pair / market', `${cfg.symbol} · USDT perpetual · Binance`],
    ['Timeframe', cfg.timeframe || 'Choose in session'],
    ['Historical start', fmtDate(cfg.startDate)],
    ['Starting virtual balance', money(Number(cfg.balance) || 0)],
  ];

  return (
    <div
      className={`bt-modal-backdrop${open ? ' open' : ''}`}
      aria-hidden={open ? 'false' : 'true'}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <section className="bt-modal bt-create-modal" role="dialog" aria-modal="true" aria-labelledby="createTitle">
        <div className="bt-modal-head">
          <div>
            <span className="bt-eyebrow">SESSION SETUP</span>
            <h2 id="createTitle">Create a backtest</h2>
          </div>
          <button type="button" className="bt-icon-btn" onClick={onClose} aria-label="Close">
            <i className="fa-solid fa-xmark" />
          </button>
        </div>

        <div className="bt-stepper">
          {[['1', 'Mode'], ['2', 'Configure'], ['3', 'Review']].map(([n, label]) => (
            <span key={n} className={Number(n) === step ? 'active' : Number(n) < step ? 'done' : ''}>
              <i>{n}</i> {label}
            </span>
          ))}
        </div>

        <div className="bt-modal-content">
          {(error || serverError) && <div className="bt-form-error">{error || serverError}</div>}

          {step === 1 && (
            <div className="bt-wizard-step active">
              <h3>Choose how you want to test</h3>
              <p>Select the replay style. Both use the same saved session and candle-by-candle playback.</p>
              <div className="bt-mode-options">
                <button
                  type="button"
                  className={`bt-mode-option${mode === 'manual' ? ' selected' : ''}`}
                  onClick={() => { setMode('manual'); setError(''); }}
                >
                  <span><i className="fa-solid fa-hand-pointer" /></span>
                  <strong>Manual Backtesting</strong>
                  <small>Replay past candles and place virtual trades yourself. Ideal for practicing entries, exits, and trade management.</small>
                  <em><i className="fa-solid fa-circle-check" /> You control every trade</em>
                </button>
                <button type="button" className="bt-mode-option" disabled title="Automated strategy replay is coming soon">
                  <span><i className="fa-solid fa-diagram-project" /></span>
                  <strong>Strategy Backtesting</strong>
                  <small>Pick a saved Scanr strategy. It evaluates only revealed candles and places simulated trades automatically.</small>
                  <em><i className="fa-solid fa-clock" /> Coming soon</em>
                </button>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="bt-wizard-step active">
              <h3>Configure your replay</h3>
              <p>Set up the market and historical data for this session.</p>
              <div className="bt-form-grid">
                <label className="field bt-full">
                  <span className="field-label">Session name</span>
                  <input
                    className="input" maxLength={60} value={cfg.name} placeholder="e.g. SOL breakout practice"
                    onChange={(e) => set({ name: e.target.value })}
                  />
                </label>
                <label className="field">
                  <span className="field-label">Trading pair</span>
                  <select className="select" value={cfg.symbol} onChange={(e) => set({ symbol: e.target.value })}>
                    {FUTURES_UNIVERSE.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">Market source</span>
                  <select className="select" value="binance" disabled>
                    <option value="binance">Binance · USDT-M futures</option>
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">Timeframe <span className="text-tertiary">(optional)</span></span>
                  <select className="select" value={cfg.timeframe} onChange={(e) => set({ timeframe: e.target.value })}>
                    <option value="">Choose in session</option>
                    {TIMEFRAMES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">Historical start</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="input" type="date" value={cfg.startDate} max={isoDaysAgo(0)}
                      onChange={(e) => set({ startDate: e.target.value })}
                    />
                    <button
                      type="button" className="btn btn-ghost btn-sm" title="Jump to a random historical date"
                      onClick={() => set({ startDate: randomIsoDate() })}
                    >
                      <i className="fa-solid fa-dice" />
                    </button>
                  </div>
                </label>
                <label className="field">
                  <span className="field-label">Starting virtual balance</span>
                  <div className="bt-input-affix">
                    <input
                      className="input input-mono" type="number" min="100" step="100" value={cfg.balance}
                      onChange={(e) => set({ balance: e.target.value })}
                    />
                    <span>USDT</span>
                  </div>
                </label>
              </div>

              <div className="bt-data-availability">
                <i className="fa-solid fa-database" />
                <span>
                  Candles are streamed from Binance from <strong>{fmtDate(cfg.startDate)}</strong> to now,
                  so the replay always ends on the latest available bar.
                </span>
              </div>

              <label className="bt-virtual-disclaimer">
                <input type="checkbox" checked={cfg.virtual} onChange={(e) => set({ virtual: e.target.checked })} />
                <span>
                  <strong>Virtual funds only</strong>
                  <small>This replay never places a live order.</small>
                </span>
              </label>
            </div>
          )}

          {step === 3 && (
            <div className="bt-wizard-step active">
              <h3>Review session</h3>
              <p>Check the configuration before creating your replay.</p>
              <div className="bt-review-summary">
                {reviewRows.map(([label, value]) => (
                  <div className="bt-review-row" key={label}>
                    <span>{label}</span>
                    <strong>{value}</strong>
                  </div>
                ))}
              </div>
              <div className="bt-review-note">
                <i className="fa-solid fa-eye" />
                <span>Only candles up to the replay cursor are used for decisions. Future candles stay hidden until you advance.</span>
              </div>
            </div>
          )}
        </div>

        <div className="bt-modal-foot">
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>Cancel</button>
          <div>
            {step > 1 && (
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setError(''); setStep(step - 1); }}>
                <i className="fa-solid fa-arrow-left" /> Back
              </button>
            )}
            {step < 3 && (
              <button type="button" className="btn btn-primary btn-sm" onClick={next}>
                Continue <i className="fa-solid fa-arrow-right" />
              </button>
            )}
            {step === 3 && (
              <button
                type="button" className="btn btn-primary btn-sm" disabled={busy}
                onClick={() => onCreate({ ...cfg, name: cfg.name.trim() || `${cfg.symbol} manual replay`, balance: Number(cfg.balance) })}
              >
                {busy
                  ? <><i className="fa-solid fa-circle-notch fa-spin" /> Preparing replay…</>
                  : <><i className="fa-solid fa-play" /> Create &amp; open replay</>}
              </button>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════
//  Session library — the backtesting landing page
// ═══════════════════════════════════════════════════════════════════════
function Landing({ onViewSession, onCreate, creating, createError, onClearCreateError }) {
  const [sessions, setSessions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [filterMode, setFilterMode] = useState('all');
  const [filterStatus, setFilterStatus] = useState('all');
  const [filterPair, setFilterPair] = useState('all');
  const [filterDate, setFilterDate] = useState('');
  const [sort, setSort] = useState('updated');
  const [wizardOpen, setWizardOpen] = useState(false);
  const [action, setAction] = useState(null); // { kind: 'rename' | 'delete', session, value }
  const [actionBusy, setActionBusy] = useState(false);
  const [toast, setToast] = useState(null);
  const toastTimer = useRef(null);

  const notify = useCallback((msg) => {
    setToast(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2600);
  }, []);
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const loadSessions = useCallback(async () => {
    setLoading(true);
    try {
      const d = await api.get('/api/backtest');
      if (d.ok) setSessions(d.sessions || []);
    } catch { /* the list is best-effort */ }
    setLoading(false);
  }, []);
  useEffect(() => { loadSessions(); }, [loadSessions]);

  const pairs = useMemo(() => [...new Set(sessions.map((s) => s.symbol))].sort(), [sessions]);

  const stats = useMemo(() => sessions.reduce((acc, s) => {
    acc.trades += s.tradeCount || 0;
    if (s.status === 'finished') acc.completed += 1;
    acc.pnl += s.totalPnl || 0;
    return acc;
  }, { trades: 0, completed: 0, pnl: 0 }), [sessions]);

  const visible = useMemo(() => {
    const query = q.trim().toLowerCase();
    const list = sessions.filter((s) => {
      const haystack = `${sessionTitle(s)} ${s.symbol}`.toLowerCase();
      const status = sessionStatus(s).label;
      return (!query || haystack.includes(query))
        && (filterMode === 'all' || filterMode === 'manual')
        && (filterStatus === 'all' || status === filterStatus)
        && (filterPair === 'all' || s.symbol === filterPair)
        && (!filterDate || (s.updatedAt || '').slice(0, 10) >= filterDate);
    });
    if (sort === 'created') list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    else if (sort === 'best') list.sort((a, b) => (b.totalPnl || 0) - (a.totalPnl || 0));
    else list.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
    return list;
  }, [sessions, q, filterMode, filterStatus, filterPair, filterDate, sort]);

  function clearFilters() {
    setQ(''); setFilterMode('all'); setFilterStatus('all'); setFilterPair('all'); setFilterDate(''); setSort('updated');
  }

  function openWizard() {
    onClearCreateError?.();
    setWizardOpen(true);
  }

  // Card / "continue" click — surface a failed load as a toast instead of an
  // unhandled rejection.
  function openCard(id) {
    Promise.resolve(onViewSession(id)).catch((e) => notify(e?.message || 'Could not open the session.'));
  }

  async function confirmAction() {
    if (!action) return;
    const { kind, session, value } = action;
    setActionBusy(true);
    try {
      if (kind === 'rename') {
        const next = (value || '').trim();
        if (!next) { notify('A session name is required.'); setActionBusy(false); return; }
        const d = await api.put(`/api/backtest/${session._id}`, { name: next });
        if (!d.ok) throw new Error(d.error || 'Rename failed');
        setSessions((prev) => prev.map((s) => (s._id === session._id ? { ...s, name: next } : s)));
        notify('Session renamed.');
      } else if (kind === 'delete') {
        const d = await api.del(`/api/backtest/${session._id}`);
        if (!d.ok) throw new Error(d.error || 'Delete failed');
        setSessions((prev) => prev.filter((s) => s._id !== session._id));
        notify('Session deleted.');
      }
      setAction(null);
    } catch (e) {
      notify(e.message);
    } finally {
      setActionBusy(false);
    }
  }

  async function duplicateSession(session) {
    try {
      const d = await api.post('/api/backtest', {
        name: `${sessionTitle(session)} (copy)`,
        symbol: session.symbol,
        timeframe: session.timeframe,
        startDate: session.startDate,
        startBalance: session.startBalance,
      });
      if (!d.ok) throw new Error(d.error || 'Duplicate failed');
      notify('Session duplicated.');
      loadSessions();
    } catch (e) {
      notify(e.message);
    }
  }

  return (
    <div className="bt-page">
      <div className="bt-page-heading">
        <div>
          <span className="bt-eyebrow"><i className="fa-solid fa-flask" /> REPLAY THE MARKET</span>
          <h1>Backtesting</h1>
          <p>Practice trades and evaluate your strategies against revealed historical candles—without risking real funds.</p>
        </div>
        <button type="button" className="btn btn-primary" onClick={openWizard}>
          <i className="fa-solid fa-plus" /> New backtest session
        </button>
      </div>

      <div className="bt-mode-intro">
        <button type="button" className="bt-mode-callout" onClick={openWizard}>
          <span><i className="fa-solid fa-hand-pointer" /></span>
          <div><strong>Manual replay</strong><small>You decide when to enter and exit.</small></div>
          <i className="fa-solid fa-arrow-right" />
        </button>
        <button type="button" className="bt-mode-callout" disabled title="Automated strategy replay is coming soon">
          <span><i className="fa-solid fa-diagram-project" /></span>
          <div><strong>Strategy replay</strong><small>Scanr rules trade automatically candle by candle.</small></div>
          <span className="bt-soon">Soon</span>
        </button>
        <div className="bt-simulation-note">
          <i className="fa-solid fa-shield-halved" />
          <span>Virtual balances only · No real orders</span>
        </div>
      </div>

      <section className="bt-summary-grid" aria-label="Backtesting activity">
        <article className="bt-summary-card">
          <span><i className="fa-solid fa-layer-group" /> Total sessions</span>
          <strong>{sessions.length}</strong>
          <small>Across both modes</small>
        </article>
        <article className="bt-summary-card">
          <span><i className="fa-solid fa-circle-check" /> Completed</span>
          <strong>{stats.completed}</strong>
          <small>Available for review</small>
        </article>
        <article className="bt-summary-card">
          <span><i className="fa-solid fa-arrow-right-arrow-left" /> Simulated trades</span>
          <strong>{stats.trades}</strong>
          <small>Closed positions</small>
        </article>
        <article className="bt-summary-card">
          <span><i className="fa-solid fa-chart-line" /> Aggregate P&amp;L</span>
          <strong className={stats.pnl >= 0 ? 'positive' : 'negative'}>{signed(stats.pnl)}</strong>
          <small>All closed sessions · USDT</small>
        </article>
      </section>

      <section className="bt-sessions-section" id="sessions">
        <div className="bt-sessions-heading">
          <div>
            <h2>Your sessions</h2>
            <p>Pick up where you left off or review a completed replay.</p>
          </div>
          <div className="bt-session-count">
            {loading ? 'Loading…' : `${visible.length} of ${sessions.length} sessions`}
          </div>
        </div>

        <div className="bt-filter-bar">
          <label className="bt-search">
            <i className="fa-solid fa-magnifying-glass" />
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or pair…" aria-label="Search sessions" />
          </label>
          <select className="select" value={filterMode} onChange={(e) => setFilterMode(e.target.value)} aria-label="Filter by mode">
            <option value="all">All modes</option>
            <option value="manual">Manual</option>
            <option value="strategy" disabled>Strategy (soon)</option>
          </select>
          <select className="select" value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)} aria-label="Filter by status">
            <option value="all">All statuses</option>
            <option>Not Started</option>
            <option>In Progress</option>
            <option>Completed</option>
          </select>
          <select className="select" value={filterPair} onChange={(e) => setFilterPair(e.target.value)} aria-label="Filter by pair">
            <option value="all">All pairs</option>
            {pairs.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
          <input className="input bt-date-filter" type="date" value={filterDate} onChange={(e) => setFilterDate(e.target.value)} aria-label="Updated on or after" />
          <select className="select bt-sort-select" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort sessions">
            <option value="updated">Recently updated</option>
            <option value="created">Recently created</option>
            <option value="best">Best performing</option>
          </select>
        </div>

        {loading ? (
          <div className="bt-empty-state"><span><i className="fa-solid fa-circle-notch fa-spin" /></span><h3>Loading sessions…</h3></div>
        ) : sessions.length === 0 ? (
          <div className="bt-empty-state">
            <span><i className="fa-solid fa-flask" /></span>
            <h3>No backtest sessions yet</h3>
            <p>Create a manual replay or let one of your saved strategies trade through history.</p>
            <button type="button" className="btn btn-primary btn-sm" onClick={openWizard}>
              <i className="fa-solid fa-plus" /> Create your first session
            </button>
          </div>
        ) : visible.length === 0 ? (
          <div className="bt-empty-state bt-no-results">
            <span><i className="fa-solid fa-filter-circle-xmark" /></span>
            <h3>No sessions match these filters</h3>
            <p>Try clearing a filter or searching for a different pair.</p>
            <button type="button" className="btn btn-secondary btn-sm" onClick={clearFilters}>Clear filters</button>
          </div>
        ) : (
          <div className="bt-session-grid">
            {visible.map((s) => {
              const status = sessionStatus(s);
              const trace = s.equityCurve && s.equityCurve.length > 1 ? s.equityCurve : [s.startBalance, s.currentEquity];
              const net = s.totalPnl || 0;
              const roi = s.startBalance ? (net / s.startBalance) * 100 : 0;
              const won = s.tradeCount ? Math.round(((s.winCount ?? 0) / s.tradeCount) * 100) : null;
              return (
                <article className="bt-session-card" key={s._id}>
                  <button type="button" className="bt-session-card-main" onClick={() => openCard(s._id)}>
                    <div className="bt-card-topline">
                      <span className="bt-mode-pill manual"><i className="fa-solid fa-hand-pointer" /> Manual replay</span>
                      <span className={`bt-status-pill ${status.key}`}><i className="fa-solid fa-circle" /> {status.label}</span>
                    </div>
                    <h3>{sessionTitle(s)}</h3>
                    <div className="bt-card-market">
                      <strong>{s.symbol}</strong><span>·</span><span>Binance</span><span>·</span><span>{s.timeframe}</span>
                    </div>
                    <div className="bt-card-detail-grid">
                      <div className="bt-card-detail">
                        <span>Historical from</span>
                        <strong className="bt-detail-name">{fmtDate(s.startDate)}</strong>
                      </div>
                      <div className="bt-card-detail">
                        <span>Balance · virtual</span>
                        <strong>{money(s.currentEquity ?? s.startBalance)}</strong>
                      </div>
                      <div className="bt-card-detail">
                        <span>Net P&amp;L · {s.tradeCount || 0} trades</span>
                        <strong className={net >= 0 ? 'positive' : 'negative'}>{signed(net)} USDT</strong>
                      </div>
                      <div className="bt-card-detail">
                        <span>ROI · win rate</span>
                        <strong className={roi >= 0 ? 'positive' : 'negative'}>
                          {roi >= 0 ? '+' : ''}{roi.toFixed(2)}% <span style={{ color: 'var(--text-disabled)' }}>· {won == null ? '—' : `${won}%`}</span>
                        </strong>
                      </div>
                    </div>
                  </button>
                  <div className="bt-card-chart"><MiniEquity points={trace} up={net >= 0} /></div>
                  <div className="bt-card-foot">
                    <span>Updated {s.updatedAt ? new Date(s.updatedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '—'}</span>
                    <div className="bt-card-actions">
                      <button type="button" title="Continue session" aria-label={`Continue ${sessionTitle(s)}`} onClick={() => openCard(s._id)}>
                        <i className="fa-solid fa-play" />
                      </button>
                      <button type="button" title="Rename" aria-label={`Rename ${sessionTitle(s)}`} onClick={() => setAction({ kind: 'rename', session: s, value: sessionTitle(s) })}>
                        <i className="fa-solid fa-pen" />
                      </button>
                      <button type="button" title="Duplicate" aria-label={`Duplicate ${sessionTitle(s)}`} onClick={() => duplicateSession(s)}>
                        <i className="fa-regular fa-copy" />
                      </button>
                      <button type="button" className="bt-danger-action" title="Delete" aria-label={`Delete ${sessionTitle(s)}`} onClick={() => setAction({ kind: 'delete', session: s })}>
                        <i className="fa-regular fa-trash-can" />
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <p className="bt-footnote">
        <i className="fa-solid fa-circle-info" /> All activity here is simulated. Historical candles come from Binance and no live order is ever placed.
      </p>

      <CreateWizard
        open={wizardOpen}
        onClose={() => setWizardOpen(false)}
        onCreate={async (cfg) => {
          const ok = await onCreate(cfg);
          if (ok) setWizardOpen(false);
        }}
        busy={creating}
        serverError={createError}
      />

      {/* Rename / delete confirmation */}
      <div
        className={`bt-modal-backdrop${action ? ' open' : ''}`}
        aria-hidden={action ? 'false' : 'true'}
        onClick={(e) => { if (e.target === e.currentTarget) setAction(null); }}
      >
        <section className="bt-modal bt-action-modal" role="dialog" aria-modal="true">
          <div className="bt-modal-head">
            <h2>{action?.kind === 'delete' ? 'Delete session?' : 'Rename session'}</h2>
            <button type="button" className="bt-icon-btn" onClick={() => setAction(null)} aria-label="Close">
              <i className="fa-solid fa-xmark" />
            </button>
          </div>
          <div className="bt-modal-content">
            {action?.kind === 'delete' ? (
              <p>
                Delete <strong>{sessionTitle(action.session)}</strong>? This removes its saved replay progress and
                simulated trade history from your account.
              </p>
            ) : (
              <>
                <p>Choose a clear name for this replay.</p>
                <label className="field">
                  <span className="field-label">Session name</span>
                  <input
                    className="input" maxLength={60} autoFocus value={action?.value || ''}
                    onChange={(e) => setAction((prev) => ({ ...prev, value: e.target.value }))}
                  />
                </label>
              </>
            )}
          </div>
          <div className="bt-modal-foot">
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAction(null)}>Cancel</button>
            <button
              type="button"
              className={`btn btn-sm ${action?.kind === 'delete' ? 'btn-danger' : 'btn-primary'}`}
              disabled={actionBusy}
              onClick={confirmAction}
            >
              {action?.kind === 'delete' ? 'Delete session' : 'Save name'}
            </button>
          </div>
        </section>
      </div>

      <div className={`bt-toast${toast ? ' visible' : ''}`} role="status">{toast || ''}</div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════
//  Session summary
// ═══════════════════════════════════════════════════════════════════════
function buildMonthlyBuckets(trades) {
  const map = new Map();
  trades.forEach((trade) => {
    if (trade.exitTime == null || trade.pnl == null) return;
    const date = new Date(trade.exitTime * 1000);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
    map.set(key, (map.get(key) || 0) + trade.pnl);
  });
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-6)
    .map(([key, value]) => {
      const [year, month] = key.split('-').map(Number);
      return {
        key,
        label: new Date(year, month - 1, 1).toLocaleDateString('en-US', { month: 'short' }),
        value,
      };
    });
}

function buildDailyBuckets(trades) {
  const map = new Map();
  trades.forEach((trade) => {
    if (trade.exitTime == null || trade.pnl == null) return;
    const date = new Date(trade.exitTime * 1000);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    map.set(key, (map.get(key) || 0) + trade.pnl);
  });
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-7)
    .map(([key, value]) => {
      const [year, month, day] = key.split('-').map(Number);
      return {
        key,
        label: new Date(year, month - 1, day).toLocaleDateString('en-US', { weekday: 'short' }),
        value,
      };
    });
}

function PerformanceBars({ data, emptyText }) {
  if (!data.length) return <div className="bts-empty-chart">{emptyText}</div>;
  const max = Math.max(...data.map((item) => Math.abs(item.value)), 1);
  return (
    <div className="bts-bars">
      {data.map((item) => {
        const height = Math.max(3, (Math.abs(item.value) / max) * 46);
        return (
          <div className="bts-bar-col" key={item.key} title={`${item.label}: ${signed(item.value)} USDT`}>
            <span className="bts-bar-value">{item.value ? signed(item.value, 0) : ''}</span>
            <div className="bts-bar-track">
              <div
                className={`bts-bar ${item.value >= 0 ? 'pos' : 'neg'}`}
                style={{ height: `${height}%` }}
              />
            </div>
            <span className="bts-bar-label">{item.label}</span>
          </div>
        );
      })}
    </div>
  );
}

function SessionDetail({ session, onBack, onOpenChart, opening }) {
  const trades = session.trades || [];
  const status = sessionStatus(session);

  const closedTrades = useMemo(
    () => [...trades]
      .filter((trade) => trade.pnl != null)
      .sort((a, b) => (b.exitTime || 0) - (a.exitTime || 0)),
    [trades],
  );

  const metrics = useMemo(() => {
    const wins = closedTrades.filter((trade) => trade.pnl > 0);
    const losses = closedTrades.filter((trade) => trade.pnl < 0);
    const totalPnl = closedTrades.reduce((sum, trade) => sum + (trade.pnl || 0), 0);
    const grossWin = wins.reduce((sum, trade) => sum + trade.pnl, 0);
    const grossLoss = Math.abs(losses.reduce((sum, trade) => sum + trade.pnl, 0));
    const avgWin = wins.length ? grossWin / wins.length : 0;
    const avgLoss = losses.length ? grossLoss / losses.length : 0;
    const rVals = closedTrades.map((trade) => trade.rMultiple).filter((value) => value != null && Number.isFinite(value));
    return {
      wins: wins.length,
      losses: losses.length,
      total: closedTrades.length,
      totalPnl,
      winRate: closedTrades.length ? (wins.length / closedTrades.length) * 100 : 0,
      riskReward: avgLoss > 0 ? avgWin / avgLoss : (avgWin > 0 ? Infinity : 0),
      avgR: rVals.length ? rVals.reduce((sum, value) => sum + value, 0) / rVals.length : null,
      roi: session.startBalance ? (totalPnl / session.startBalance) * 100 : 0,
    };
  }, [closedTrades, session.startBalance]);

  const equityPoints = useMemo(() => {
    let running = Number(session.startBalance) || 0;
    const points = [running];
    [...closedTrades].reverse().forEach((trade) => {
      running += trade.pnl || 0;
      points.push(running);
    });
    return points;
  }, [closedTrades, session.startBalance]);

  const balance = equityPoints[equityPoints.length - 1]
    ?? (Number(session.currentEquity) || Number(session.startBalance) || 0);
  const monthly = useMemo(() => buildMonthlyBuckets(closedTrades), [closedTrades]);
  const daily = useMemo(() => buildDailyBuckets(closedTrades), [closedTrades]);
  const lastTrade = closedTrades[0] || null;

  const statCards = [
    { label: 'Total P&L', value: `${signed(metrics.totalPnl)} USDT`, tone: metrics.totalPnl >= 0 ? 'pos' : 'neg' },
    { label: 'Win rate', value: `${metrics.winRate.toFixed(1)}%` },
    { label: 'Risk / reward', value: metrics.riskReward === Infinity ? '∞' : metrics.riskReward.toFixed(2) },
    { label: 'Wins', value: metrics.wins, tone: 'pos' },
    { label: 'Losses', value: metrics.losses, tone: 'neg' },
    { label: 'ROI', value: `${metrics.roi >= 0 ? '+' : ''}${metrics.roi.toFixed(2)}%`, tone: metrics.roi >= 0 ? 'pos' : 'neg' },
  ];

  const goToChart = (
    <button type="button" className="bts-btn primary" onClick={onOpenChart} disabled={opening}>
      {opening
        ? <><i className="fa-solid fa-circle-notch fa-spin" /> Loading chart…</>
        : <>Go to chart <i className="fa-solid fa-arrow-right" /></>}
    </button>
  );

  return (
    <div className="bts-page">
      <div className="bts-topbar">
        <button type="button" className="bts-back" onClick={onBack}>
          <i className="fa-solid fa-arrow-left" /> All sessions
        </button>
        <div className="bts-topbar-actions">
          <span className={`bt-status-pill ${status.key}`}><i className="fa-solid fa-circle" /> {status.label}</span>
          {goToChart}
        </div>
      </div>

      <div className="bts-heading">
        <div>
          <span className="bts-eyebrow">SESSION SUMMARY</span>
          <h1>{sessionTitle(session)}</h1>
          <p>{session.symbol} · Binance USDT-M futures · {session.timeframe} · Historical from {fmtDate(session.startDate)}</p>
        </div>
      </div>

      <div className="bts-hero">
        <section className="bts-card bts-session-card">
          <span className="bts-eyebrow">MANUAL REPLAY</span>
          <h2>{sessionTitle(session)}</h2>
          <div className="bts-meta-line">{session.symbol} · Binance · {session.timeframe}</div>
          <div className="bts-meta-line">Started {fmtDate(session.startDate)}</div>
          <div className="bts-meta-line">
            {lastTrade ? `Last trade ${fmtTime(lastTrade.exitTime)}` : 'No closed trades yet'}
          </div>
          <div className="bts-go-wrap">{goToChart}</div>
        </section>

        <section className="bts-card bts-balance-card">
          <span className="bts-label">Account balance</span>
          <strong className="bts-balance-value">{money(balance)}</strong>
          <div className="bts-balance-sub">Starting balance <strong>{money(session.startBalance)}</strong></div>
          <div className="bts-balance-sub">
            Total P&L
            <strong className={metrics.totalPnl >= 0 ? 'pos' : 'neg'}>{signed(metrics.totalPnl)} USDT</strong>
          </div>
          <div className="bts-balance-sub">
            ROI
            <strong className={metrics.roi >= 0 ? 'pos' : 'neg'}>{metrics.roi >= 0 ? '+' : ''}{metrics.roi.toFixed(2)}%</strong>
          </div>
        </section>

        <section className="bts-card bts-details-card">
          <span className="bts-label">Session details</span>
          <div className="bts-detail-row"><span>Mode</span><strong>Manual replay</strong></div>
          <div className="bts-detail-row"><span>Market</span><strong>Binance USDT-M</strong></div>
          <div className="bts-detail-row"><span>Timeframe</span><strong>{session.timeframe}</strong></div>
          <div className="bts-detail-row"><span>Closed trades</span><strong>{metrics.total}</strong></div>
          <div className="bts-detail-row"><span>Win rate</span><strong>{metrics.winRate.toFixed(1)}%</strong></div>
        </section>
      </div>

      <div className="bts-chart-grid">
        <section className="bts-card">
          <div className="bts-card-head"><h3>Equity</h3><span>{metrics.total} closed trades</span></div>
          <EquityCurve points={equityPoints} />
          <div className="bts-equity-meta">
            <span>Start <strong>{money(equityPoints[0])}</strong></span>
            <span>Now <strong className={balance >= equityPoints[0] ? 'pos' : 'neg'}>{money(balance)}</strong></span>
          </div>
        </section>
        <section className="bts-card">
          <div className="bts-card-head"><h3>Monthly performance</h3></div>
          <PerformanceBars data={monthly} emptyText="No closed trades yet." />
        </section>
        <section className="bts-card">
          <div className="bts-card-head"><h3>Daily performance</h3></div>
          <PerformanceBars data={daily} emptyText="No closed trades yet." />
        </section>
      </div>

      <div className="bts-stat-grid">
        {statCards.map((card) => (
          <div className="bts-stat-card" key={card.label}>
            <span>{card.label}</span>
            <strong className={card.tone ? card.tone : ''}>{card.value}</strong>
          </div>
        ))}
      </div>

      <section className="bts-card bts-trades-card">
        <div className="bts-card-head">
          <h3>Recent trades</h3>
          <span>{closedTrades.length} {closedTrades.length === 1 ? 'trade' : 'trades'}</span>
        </div>
        <div className="bts-table-wrap">
          <table className="bts-table">
            <thead>
              <tr>
                <th>Date</th><th>Side</th><th>Entry</th><th>Exit</th>
                <th>Size</th><th>P&amp;L</th><th>R</th><th>Result</th>
              </tr>
            </thead>
            <tbody>
              {closedTrades.length === 0 ? (
                <tr>
                  <td className="bts-empty-row" colSpan={8}>No closed trades yet. Go to the chart and place your first replay trade.</td>
                </tr>
              ) : closedTrades.map((trade, index) => {
                const result = trade.pnl > 0 ? 'Win' : trade.pnl < 0 ? 'Loss' : 'Break-even';
                return (
                  <tr key={trade._id || trade._localId || `${trade.exitTime}-${index}`}>
                    <td>{fmtTime(trade.exitTime)}</td>
                    <td className={trade.direction === 'long' ? 'bts-long' : 'bts-short'}>{trade.direction.toUpperCase()}</td>
                    <td>{fmtPrice(trade.entryPrice)}</td>
                    <td>{fmtPrice(trade.exitPrice)}</td>
                    <td>{Number(trade.size || 0).toFixed(4)}</td>
                    <td className={trade.pnl >= 0 ? 'pos' : 'neg'}>{signed(trade.pnl)}</td>
                    <td>{trade.rMultiple != null ? `${trade.rMultiple >= 0 ? '+' : ''}${trade.rMultiple.toFixed(2)}` : '—'}</td>
                    <td className={result === 'Win' ? 'pos' : result === 'Loss' ? 'neg' : ''}>{result}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════
//  Chart indicators
// ═══════════════════════════════════════════════════════════════════════
const INDICATOR_DEFS = {
  volume: { label: 'Volume', short: 'Volume', kind: 'volume', color: '#64748b' },
  ema20: { label: 'EMA 20', short: 'EMA 20', kind: 'ema', period: 20, color: '#f59e0b' },
  ema50: { label: 'EMA 50', short: 'EMA 50', kind: 'ema', period: 50, color: '#4f8cff' },
  ema200: { label: 'EMA 200', short: 'EMA 200', kind: 'ema', period: 200, color: '#a78bfa' },
  sma20: { label: 'SMA 20', short: 'SMA 20', kind: 'sma', period: 20, color: '#22c55e' },
  sma50: { label: 'SMA 50', short: 'SMA 50', kind: 'sma', period: 50, color: '#fb923c' },
  vwap: { label: 'VWAP', short: 'VWAP', kind: 'vwap', color: '#14b8a6' },
  bb20: { label: 'Bollinger Bands 20, 2', short: 'BB 20', kind: 'bb', period: 20, multiplier: 2, color: '#38bdf8' },
};
const DEFAULT_INDICATORS = ['volume', 'ema50'];

function calcEmaData(candles, period) {
  const out = [];
  if (candles.length < period) return out;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i += 1) sum += candles[i].close;
  let ema = sum / period;
  out.push({ time: candles[period - 1].time, value: ema });
  for (let i = period; i < candles.length; i += 1) {
    ema = candles[i].close * k + ema * (1 - k);
    out.push({ time: candles[i].time, value: ema });
  }
  return out;
}

function calcSmaData(candles, period) {
  const out = [];
  if (candles.length < period) return out;
  let sum = 0;
  for (let i = 0; i < candles.length; i += 1) {
    sum += candles[i].close;
    if (i >= period) sum -= candles[i - period].close;
    if (i >= period - 1) out.push({ time: candles[i].time, value: sum / period });
  }
  return out;
}

function calcVwapData(candles) {
  const out = [];
  let cumulativePV = 0;
  let cumulativeVolume = 0;
  for (const c of candles) {
    const typical = (c.high + c.low + c.close) / 3;
    cumulativePV += typical * c.volume;
    cumulativeVolume += c.volume;
    if (cumulativeVolume > 0) out.push({ time: c.time, value: cumulativePV / cumulativeVolume });
  }
  return out;
}

function calcBollingerData(candles, period, multiplier) {
  const middle = [];
  const upper = [];
  const lower = [];
  if (candles.length < period) return { middle, upper, lower };
  let sum = 0;
  let sumSq = 0;
  for (let i = 0; i < candles.length; i += 1) {
    const close = candles[i].close;
    sum += close;
    sumSq += close * close;
    if (i >= period) {
      const old = candles[i - period].close;
      sum -= old;
      sumSq -= old * old;
    }
    if (i >= period - 1) {
      const mean = sum / period;
      const variance = Math.max(0, sumSq / period - mean * mean);
      const sd = Math.sqrt(variance);
      middle.push({ time: candles[i].time, value: mean });
      upper.push({ time: candles[i].time, value: mean + multiplier * sd });
      lower.push({ time: candles[i].time, value: mean - multiplier * sd });
    }
  }
  return { middle, upper, lower };
}

function indicatorDataFor(id, candles) {
  const def = INDICATOR_DEFS[id];
  if (!def) return null;
  if (def.kind === 'ema') return calcEmaData(candles, def.period);
  if (def.kind === 'sma') return calcSmaData(candles, def.period);
  if (def.kind === 'vwap') return calcVwapData(candles);
  if (def.kind === 'bb') return calcBollingerData(candles, def.period, def.multiplier);
  return null;
}

function fmtVolume(value) {
  const v = Number(value);
  if (!Number.isFinite(v)) return '—';
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(2)}K`;
  return v.toFixed(2);
}

// ═══════════════════════════════════════════════════════════════════════
//  Draggable SL / TP handles
// ═══════════════════════════════════════════════════════════════════════
function PositionLevelHandles({
  position, lastPrice, seriesRef, containerRef, priceLinesRef,
  onCommit, onAddBracket, onRemoveBracket, onClose,
}) {
  const entryRef = useRef(null);
  const slRef = useRef(null);
  const tpRef = useRef(null);
  const dragRef = useRef(null);
  const buttonDragRef = useRef(null);
  const positionRef = useRef(position);
  positionRef.current = position;

  const fmtSize = (value) => Number(value).toLocaleString('en-US', { maximumFractionDigits: 4 });
  const fmtMoney = (value) => `${value >= 0 ? '+' : '-'}$${Math.abs(value).toFixed(2)}`;
  const pnlAt = (price) => (
    position.direction === 'long'
      ? (price - position.entryPrice) * position.size
      : (position.entryPrice - price) * position.size
  );

  // The chart can pan/zoom underneath the lines, so their Y position is
  // updated directly in a rAF loop instead of forcing a React re-render.
  useEffect(() => {
    let frame = 0;
    const place = () => {
      const series = seriesRef.current;
      const pos = positionRef.current;
      if (series && pos) {
        const drag = dragRef.current || buttonDragRef.current;
        const levels = [
          { type: 'entry', price: pos.entryPrice, node: entryRef.current },
          { type: 'sl', price: pos.sl, node: slRef.current },
          { type: 'tp', price: pos.tp, node: tpRef.current },
        ];
        levels.forEach(({ type, price, node }) => {
          if (!node) return;
          if (price == null) { node.style.display = 'none'; return; }
          if (drag?.type === type) return;
          const y = series.priceToCoordinate(price);
          if (y == null) { node.style.display = 'none'; return; }
          node.style.display = 'block';
          node.style.transform = `translateY(${Math.round(y - node.offsetHeight / 2)}px)`;
        });
      }
      frame = window.requestAnimationFrame(place);
    };
    frame = window.requestAnimationFrame(place);
    return () => window.cancelAnimationFrame(frame);
  }, [position, seriesRef, containerRef]);

  if (!position) return null;

  function beginDrag(type, event) {
    event.preventDefault();
    event.stopPropagation();
    const node = type === 'sl' ? slRef.current : tpRef.current;
    const pos = positionRef.current;
    const series = seriesRef.current;
    if (!node || !pos || !series) return;
    const price = type === 'sl' ? pos.sl : pos.tp;
    if (price == null) return;
    dragRef.current = {
      type,
      node,
      price,
      rect: containerRef.current?.getBoundingClientRect() || null,
    };
    node.classList.add('dragging');
    try { node.setPointerCapture(event.pointerId); } catch { /* ignore */ }
  }

  function moveDrag(event) {
    const drag = dragRef.current;
    if (!drag) return;
    event.preventDefault();
    const series = seriesRef.current;
    const pos = positionRef.current;
    if (!series || !pos || !drag.rect) return;
    const y = Math.max(0, Math.min(drag.rect.height - 28, event.clientY - drag.rect.top));
    let price = series.coordinateToPrice(y);
    if (price == null) return;
    const eps = Math.max(Math.abs(pos.entryPrice) * 0.000005, 0.000001);
    if (drag.type === 'sl') {
      price = pos.direction === 'long'
        ? Math.min(price, pos.entryPrice - eps)
        : Math.max(price, pos.entryPrice + eps);
    } else {
      price = pos.direction === 'long'
        ? Math.max(price, pos.entryPrice + eps)
        : Math.min(price, pos.entryPrice - eps);
    }
    drag.price = price;
    const node = drag.node;
    node.style.transform = `translateY(${Math.round(y - node.offsetHeight / 2)}px)`;
    const pnlEl = node.querySelector('[data-pnl]');
    if (pnlEl) {
      const pnl = pos.direction === 'long'
        ? (price - pos.entryPrice) * pos.size
        : (pos.entryPrice - price) * pos.size;
      pnlEl.textContent = `${pnl >= 0 ? '+' : '-'}$${Math.abs(pnl).toFixed(2)}`;
      pnlEl.className = `btv-line-pnl ${pnl >= 0 ? 'up' : 'down'}`;
    }
    const line = priceLinesRef.current?.[position.positionId]?.[drag.type];
    if (line) {
      try { line.applyOptions({ price }); } catch { /* line removed */ }
    }
  }

  function endDrag(event) {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    drag.node.classList.remove('dragging');
    try { drag.node.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
    if (drag.price != null) onCommit(position.positionId, drag.type, drag.price);
  }

  function cancelDrag(event) {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    drag.node.classList.remove('dragging');
    try { drag.node.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
    const pos = positionRef.current;
    if (pos) onCommit(position.positionId, drag.type, drag.type === 'sl' ? pos.sl : pos.tp);
  }

  // Pressing the TP/SL button starts a drag in one gesture. If the level does
  // not exist yet it is created immediately, then follows the pointer.
  function startButtonDrag(type, event) {
    event.preventDefault();
    event.stopPropagation();
    if (buttonDragRef.current) return;
    if (position[type] != null) {
      beginDrag(type, event);
      return;
    }
    onAddBracket(position.positionId, type);
    const rect = containerRef.current?.getBoundingClientRect();
    const series = seriesRef.current;
    if (!rect || !series) return;
    const drag = { type, rect, price: null };
    buttonDragRef.current = drag;

    const onMove = (moveEvent) => {
      const pos = positionRef.current;
      if (!pos) return;
      const y = Math.max(0, Math.min(drag.rect.height - 28, moveEvent.clientY - drag.rect.top));
      let price = series.coordinateToPrice(y);
      if (price == null) return;
      const eps = Math.max(Math.abs(pos.entryPrice) * 0.000005, 0.000001);
      if (type === 'sl') {
        price = pos.direction === 'long'
          ? Math.min(price, pos.entryPrice - eps)
          : Math.max(price, pos.entryPrice + eps);
      } else {
        price = pos.direction === 'long'
          ? Math.max(price, pos.entryPrice + eps)
          : Math.min(price, pos.entryPrice - eps);
      }
      drag.price = price;
      const line = priceLinesRef.current?.[position.positionId]?.[type];
      if (line) {
        try { line.applyOptions({ price }); } catch { /* line not ready */ }
      }
      const row = document.querySelector(
        `.btv-level-row[data-position-id="${position.positionId}"][data-level="${type}"]`,
      );
      if (row) {
        row.style.transform = `translateY(${Math.round(y - row.offsetHeight / 2)}px)`;
        const pnlEl = row.querySelector('[data-pnl]');
        if (pnlEl) {
          const pnl = pos.direction === 'long'
            ? (price - pos.entryPrice) * pos.size
            : (pos.entryPrice - price) * pos.size;
          pnlEl.textContent = `${pnl >= 0 ? '+' : '-'}$${Math.abs(pnl).toFixed(2)}`;
          pnlEl.className = `btv-line-pnl ${pnl >= 0 ? 'up' : 'down'}`;
        }
      }
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (buttonDragRef.current === drag) buttonDragRef.current = null;
    };
    const onUp = () => {
      const finalPrice = drag.price;
      cleanup();
      if (finalPrice != null) onCommit(position.positionId, type, finalPrice);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  const stopPointer = (event) => { event.stopPropagation(); };

  const entryPnl = lastPrice == null ? 0 : pnlAt(lastPrice);
  const level = (type) => {
    const price = type === 'sl' ? position.sl : position.tp;
    if (price == null) return null;
    const pnl = pnlAt(price);
    return (
      <div
        ref={type === 'sl' ? slRef : tpRef}
        className={`btv-level-row ${type}`}
        data-position-id={position.positionId}
        data-level={type}
        onPointerDown={(event) => beginDrag(type, event)}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={cancelDrag}
        title={`Drag the ${type.toUpperCase()} line to move it`}
      >
        <div className={`btv-level-pill ${type}`}>
          <span className="btv-line-size">{fmtSize(position.size)}</span>
          <span data-pnl className={`btv-line-pnl ${pnl >= 0 ? 'up' : 'down'}`}>{fmtMoney(pnl)}</span>
          <button
            type="button"
            className="btv-line-close"
            onPointerDown={stopPointer}
            onClick={(event) => { event.stopPropagation(); onRemoveBracket(position.positionId, type); }}
            title={`Remove ${type.toUpperCase()}`}
            aria-label={`Remove ${type.toUpperCase()}`}
          >
            ×
          </button>
        </div>
      </div>
    );
  };

  return (
    <>
      <div ref={entryRef} className={`btv-entry-row ${position.direction}`}>
        <div className={`btv-entry-pill ${position.direction}`}>
          <button
            type="button"
            className={`btv-bracket-btn tp${position.tp != null ? ' active' : ''}`}
            onPointerDown={(event) => startButtonDrag('tp', event)}
            title={position.tp == null ? 'Press and drag to place take profit' : 'Press and drag to move take profit'}
          >
            {position.tp == null ? '+TP' : 'TP'}
          </button>
          <button
            type="button"
            className={`btv-bracket-btn sl${position.sl != null ? ' active' : ''}`}
            onPointerDown={(event) => startButtonDrag('sl', event)}
            title={position.sl == null ? 'Press and drag to place stop loss' : 'Press and drag to move stop loss'}
          >
            {position.sl == null ? '+SL' : 'SL'}
          </button>
          <span className="btv-line-size">{fmtSize(position.size)}</span>
          <span className={`btv-line-pnl ${entryPnl >= 0 ? 'up' : 'down'}`}>{fmtMoney(entryPnl)}</span>
          <button
            type="button"
            className="btv-line-close"
            onPointerDown={stopPointer}
            onClick={() => onClose(position.positionId)}
            title="Close position"
            aria-label="Close position"
          >
            ×
          </button>
        </div>
      </div>
      {level('sl')}
      {level('tp')}
    </>
  );
}

// ═══════════════════════════════════════════════════════════════════════
//  Replay screen — the actual chart-replay + simulation loop
// ═══════════════════════════════════════════════════════════════════════
function normalizeOpenPositions(session) {
  const list = Array.isArray(session?.openPositions) && session.openPositions.length
    ? session.openPositions
    : (session?.openPosition ? [session.openPosition] : []);
  return list.map((position, index) => ({
    ...position,
    positionId: position.positionId || `legacy_${session?._id || 'session'}_${index}_${position.entryTime || 0}`,
  }));
}

function newPositionId() {
  return `pos_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function ReplayScreen({ session, initialCandles, initialRevealIndex, initialCursorTime, initialTrades, initialOpenPositions, onExit }) {
  const containerRef = useRef(null);
  const chartRef = useRef(null);
  const seriesRef = useRef(null);
  const priceLinesRef = useRef({});
  const colorsRef = useRef({ bull: '#22c585', bear: '#f4495f', grey: '#9aa3b5' });

  // ── Timeframe is switchable inside the session. `candleData` is the candle
  //    series for the *currently selected* timeframe; it is re-fetched from
  //    the same symbol + replay-start date when the user changes it. ──
  const [timeframe, setTimeframeState] = useState(() => normalizeTimeframe(session.timeframe));
  const timeframeRef = useRef(normalizeTimeframe(session.timeframe));
  const setTimeframe = useCallback((tf) => { timeframeRef.current = tf; setTimeframeState(tf); }, []);
  const [candleData, setCandleData] = useState(initialCandles);
  const [tfLoading, setTfLoading] = useState(false);
  const [pendingTf, setPendingTf] = useState(null);
  const pendingScrollRef = useRef(false);
  const initialFrameRef = useRef(true);

  // ── The replay position as a *time* (close time of the last revealed bar,
  //    unix seconds). This is timeframe-independent: switching 15m→1h keeps
  //    the same moment in history, revealing only the 1h bars already closed
  //    at that time. ──
  const anchorSecRef = useRef(initialCursorTime ?? null);

  const [revealIndex, setRevealIndexState] = useState(initialRevealIndex);
  const revealIndexRef = useRef(initialRevealIndex);
  const setRevealIndex = useCallback((n) => { revealIndexRef.current = n; setRevealIndexState(n); }, []);

  const [playing, setPlayingState] = useState(false);
  const playingRef = useRef(false);
  const setPlaying = useCallback((v) => { playingRef.current = v; setPlayingState(v); }, []);

  const [speed, setSpeed] = useState(1);

  const [openPositions, setOpenPositionsState] = useState(() => initialOpenPositions || []);
  const openPositionsRef = useRef(initialOpenPositions || []);
  const setOpenPositions = useCallback((nextOrUpdater) => {
    const next = typeof nextOrUpdater === 'function'
      ? nextOrUpdater(openPositionsRef.current)
      : nextOrUpdater;
    openPositionsRef.current = next;
    setOpenPositionsState(next);
  }, []);

  const [trades, setTrades] = useState(initialTrades);
  const [toast, setToast] = useState(null);
  const toastTimer = useRef(null);

  // ── Full-screen terminal UI state ──
  const pageRef = useRef(null);
  const indMenuRef = useRef(null);
  const drawingsRef = useRef([]);
  const lineSeriesRef = useRef({});
  const volumeSeriesRef = useRef(null);
  const markersRef = useRef(null);
  const candleMapRef = useRef(new Map());
  const chartToolRef = useRef('cursor');
  const checkpointTimerRef = useRef(null);
  const viewRangeRef = useRef({
    from: session.viewFrom != null && Number.isFinite(Number(session.viewFrom)) ? Number(session.viewFrom) : null,
    to: session.viewTo != null && Number.isFinite(Number(session.viewTo)) ? Number(session.viewTo) : null,
  });

  const [sidePanel, setSidePanel] = useState(null); // 'order' | 'objects' | 'settings'
  const [indicatorsOpen, setIndicatorsOpen] = useState(false);
  const [activeIndicators, setActiveIndicators] = useState(DEFAULT_INDICATORS);
  const [chartTool, setChartToolState] = useState('cursor');
  const [drawingCount, setDrawingCount] = useState(0);
  const [hoverCandle, setHoverCandle] = useState(null);
  const [quickQty, setQuickQty] = useState('0.01');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showGrid, setShowGrid] = useState(true);
  const [hideBalance, setHideBalance] = useState(false);

  const setChartTool = useCallback((tool) => {
    chartToolRef.current = tool;
    setChartToolState(tool);
  }, []);

  const toggleIndicator = useCallback((id) => {
    setActiveIndicators((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  }, []);

  // ── Trade ticket form state ──
  const [direction, setDirection] = useState('long');
  const [sizeMode, setSizeMode] = useState('risk'); // 'risk' | 'qty'
  const [riskPct, setRiskPct] = useState('1');
  const [qty, setQty] = useState('');
  const [slInput, setSlInput] = useState('');
  const [tpInput, setTpInput] = useState('');

  const equityRef = useRef(session.startBalance);

  const showToast = useCallback((msg) => {
    setToast(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3000);
  }, []);
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const lastCandle = revealIndex > 0 ? candleData[revealIndex - 1] : null;
  const lastPrice = lastCandle?.close ?? null;
  const atEnd = revealIndex >= candleData.length;

  // ── Derived numbers (equity, stats) — always recomputed from trades + the
  //    live open position, never stored as separate state that could drift. ──
  const realizedPnl = useMemo(() => trades.reduce((sum, t) => sum + (t.pnl || 0), 0), [trades]);
  const unrealizedPnl = useMemo(() => {
    if (lastPrice == null) return 0;
    return openPositions.reduce((sum, position) => {
      const pnl = position.direction === 'long'
        ? (lastPrice - position.entryPrice) * position.size
        : (position.entryPrice - lastPrice) * position.size;
      return sum + pnl;
    }, 0);
  }, [openPositions, lastPrice]);
  const equity = session.startBalance + realizedPnl + unrealizedPnl;
  useEffect(() => { equityRef.current = equity; }, [equity]);

  // Last values shown next to indicator names in the chart legend.
  const legendIndicators = useMemo(() => {
    const candles = candleData.slice(0, revealIndex);
    return activeIndicators
      .filter((id) => id !== 'volume')
      .map((id) => {
        const def = INDICATOR_DEFS[id];
        const data = indicatorDataFor(id, candles);
        let value = null;
        if (def?.kind === 'bb') value = data?.middle?.[data.middle.length - 1]?.value ?? null;
        else value = data?.[data.length - 1]?.value ?? null;
        return { id, ...def, value };
      })
      .filter(Boolean);
  }, [activeIndicators, candleData, revealIndex]);

  const displayCandle = hoverCandle || lastCandle;
  const displayIndex = displayCandle ? candleData.findIndex((c) => c.time === displayCandle.time) : -1;
  const previousCandle = displayIndex > 0 ? candleData[displayIndex - 1] : null;
  const displayChange = displayCandle && previousCandle ? displayCandle.close - previousCandle.close : 0;
  const displayChangePct = previousCandle?.close ? (displayChange / previousCandle.close) * 100 : 0;

  // ── Persist a checkpoint (resume cursor + visible chart range + equity) ──
  const saveCheckpoint = useCallback((status) => {
    const view = viewRangeRef.current;
    const payload = {
      cursorIndex: revealIndexRef.current,
      cursorTime: anchorSecRef.current,
      timeframe: timeframeRef.current,
      currentEquity: equityRef.current,
      openPosition: null,
      openPositions: openPositionsRef.current,
      ...(status ? { status } : {}),
    };
    if (view?.from != null && view?.to != null && view.to > view.from) {
      payload.viewFrom = Math.round(view.from);
      payload.viewTo = Math.round(view.to);
    }
    // keepalive lets the PUT finish when the user signs out, closes the tab,
    // or navigates away in the middle of a replay.
    api.put(`/api/backtest/${session._id}`, payload, { keepalive: true })
      .catch(() => { /* best-effort — replay state stays correct locally either way */ });
  }, [session._id]);

  // Throttled checkpoint while the replay is running. A full save happens on
  // pause, exit, tab hide, and unmount.
  const scheduleCheckpoint = useCallback(() => {
    if (checkpointTimerRef.current) return;
    checkpointTimerRef.current = window.setTimeout(() => {
      checkpointTimerRef.current = null;
      saveCheckpoint();
    }, 1200);
  }, [saveCheckpoint]);

  // ── Chart setup — created once per session, destroyed on unmount ──
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return undefined;
    const gridColor = 'rgba(255,255,255,0.045)';

    const chart = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: '#000000' },
        textColor: '#8a94a6',
        fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--font-mono') || 'monospace',
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: gridColor },
        horzLines: { color: gridColor },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: 'rgba(160,175,200,0.32)', width: 1, style: LineStyle.Dashed, labelBackgroundColor: '#1b2432' },
        horzLine: { color: 'rgba(160,175,200,0.32)', width: 1, style: LineStyle.Dashed, labelBackgroundColor: '#1b2432' },
      },
      rightPriceScale: { borderColor: '#1b2230', scaleMargins: { top: 0.08, bottom: 0.24 } },
      timeScale: { borderColor: '#1b2230', timeVisible: true, secondsVisible: false, rightOffset: 5 },
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: '#22c585',
      downColor: '#f4495f',
      borderUpColor: '#22c585',
      borderDownColor: '#f4495f',
      wickUpColor: '#22c585',
      wickDownColor: '#f4495f',
    });
    const volume = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: 'volume',
      lastValueVisible: false,
      priceLineVisible: false,
      crosshairMarkerVisible: false,
    });
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });

    chartRef.current = chart;
    seriesRef.current = series;
    volumeSeriesRef.current = volume;
    lineSeriesRef.current = {};
    markersRef.current = createSeriesMarkers(series, []);

    // Remember the user's last pan/zoom. The time range is stored in the
    // session so it survives sign-out, navigation and a full reload.
    const onVisibleRange = (range) => {
      if (!range || typeof range.from !== 'number' || typeof range.to !== 'number') return;
      viewRangeRef.current = { from: Math.round(range.from), to: Math.round(range.to) };
      scheduleCheckpoint();
    };
    chart.timeScale().subscribeVisibleTimeRangeChange(onVisibleRange);

    return () => {
      chart.timeScale().unsubscribeVisibleTimeRangeChange(onVisibleRange);
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      volumeSeriesRef.current = null;
      lineSeriesRef.current = {};
      markersRef.current = null;
      drawingsRef.current = [];
      priceLinesRef.current = {};
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session._id]);

  // Keep the candle map used by the crosshair legend in sync.
  useEffect(() => {
    const map = new Map();
    candleData.forEach((candle) => map.set(candle.time, candle));
    candleMapRef.current = map;
  }, [candleData]);

  // ── (Re)load the series whenever the timeframe's candle set changes: on
  //    first mount and after every timeframe switch. Keeps the price lines
  //    (they're attached to the series, not the data) intact. ──
  useEffect(() => {
    const s = seriesRef.current;
    if (!s) return;
    s.setData(candleData.slice(0, revealIndexRef.current).map(({ time, open, high, low, close }) => ({ time, open, high, low, close })));
    if (pendingScrollRef.current) {
      pendingScrollRef.current = false;
      initialFrameRef.current = false;
      // Re-frame the view for the new interval. The time scale keeps the old
      // interval's bar spacing otherwise, which leaves a 1h/1d chart looking
      // like a thin strip of candles against a wall of empty space.
      try {
        const ts = chartRef.current?.timeScale();
        const n = revealIndexRef.current;
        if (ts) {
          if (n > INITIAL_VISIBLE_CANDLES) ts.setVisibleLogicalRange({ from: n - INITIAL_VISIBLE_CANDLES, to: n + 2 });
          else ts.fitContent();
        }
      } catch { /* chart gone */ }
    } else if (initialFrameRef.current) {
      initialFrameRef.current = false;
      try {
        const ts = chartRef.current?.timeScale();
        const n = revealIndexRef.current;
        const lastRevealed = candleData[n - 1];
        const saved = viewRangeRef.current;
        if (ts && saved?.from != null && saved?.to != null && lastRevealed) {
          const dataEnd = lastRevealed.time + tfSec(timeframeRef.current);
          const from = Math.max(saved.from, candleData[0].time);
          const to = Math.min(saved.to, dataEnd);
          if (to > from) ts.setVisibleRange({ from, to });
          else if (n > INITIAL_VISIBLE_CANDLES) ts.setVisibleLogicalRange({ from: n - INITIAL_VISIBLE_CANDLES, to: n + 2 });
          else ts.fitContent();
        } else if (ts) {
          // Never fit the entire revealed history on resume - that makes a
          // 5,000-candle replay look like it restarted at the first candle.
          if (n > INITIAL_VISIBLE_CANDLES) ts.setVisibleLogicalRange({ from: n - INITIAL_VISIBLE_CANDLES, to: n + 2 });
          else ts.fitContent();
        }
      } catch { /* chart gone */ }
    }
  }, [candleData]);

  // Indicator overlays and the volume bars are rebuilt from revealed candles
  // only, so the chart never leaks future data.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const candles = candleData.slice(0, revealIndex);

    const volume = volumeSeriesRef.current;
    if (volume) {
      volume.applyOptions({ visible: activeIndicators.includes('volume') });
      volume.setData(candles.map((c) => ({
        time: c.time,
        value: c.volume,
        color: c.close >= c.open ? 'rgba(34,197,133,0.36)' : 'rgba(244,73,95,0.36)',
      })));
    }

    const specs = [];
    for (const id of activeIndicators) {
      const def = INDICATOR_DEFS[id];
      if (!def || def.kind === 'volume') continue;
      if (def.kind === 'bb') {
        const bands = calcBollingerData(candles, def.period, def.multiplier);
        specs.push({ key: `${id}:middle`, color: def.color, width: 2, style: LineStyle.Solid, data: bands.middle });
        specs.push({ key: `${id}:upper`, color: 'rgba(56,189,248,0.7)', width: 1, style: LineStyle.Dashed, data: bands.upper });
        specs.push({ key: `${id}:lower`, color: 'rgba(56,189,248,0.7)', width: 1, style: LineStyle.Dashed, data: bands.lower });
      } else {
        specs.push({ key: id, color: def.color, width: 2, style: LineStyle.Solid, data: indicatorDataFor(id, candles) || [] });
      }
    }

    const existing = lineSeriesRef.current;
    const wanted = new Set(specs.map((spec) => spec.key));
    Object.keys(existing).forEach((key) => {
      if (!wanted.has(key)) {
        try { chart.removeSeries(existing[key]); } catch { /* already removed */ }
        delete existing[key];
      }
    });
    specs.forEach((spec) => {
      let line = existing[spec.key];
      if (!line) {
        line = chart.addSeries(LineSeries, {
          color: spec.color,
          lineWidth: spec.width,
          lineStyle: spec.style,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        });
        existing[spec.key] = line;
      }
      line.applyOptions({ color: spec.color, lineWidth: spec.width, lineStyle: spec.style });
      line.setData(spec.data);
    });
  }, [candleData, revealIndex, activeIndicators]);

  // Buy = green up arrow, sell = red down arrow. Open positions are marked
  // immediately, and closing a trade produces the opposite arrow at the exit.
  useEffect(() => {
    const markers = markersRef.current;
    if (!markers) return;
    const lastTime = candleData[revealIndex - 1]?.time ?? 0;
    const actions = [];
    const pushAction = (time, action) => {
      if (time && time <= lastTime) actions.push({ time, action });
    };

    trades.forEach((trade) => {
      // Entering a long is a buy; entering a short is a sell.
      pushAction(trade.entryTime, trade.direction === 'long' ? 'buy' : 'sell');
      // Closing flips the action: long exit is a sell, short exit is a buy.
      pushAction(trade.exitTime, trade.direction === 'long' ? 'sell' : 'buy');
    });
    openPositions.forEach((position) => {
      pushAction(position.entryTime, position.direction === 'long' ? 'buy' : 'sell');
    });

    const seen = new Set();
    const next = [];
    actions
      .sort((a, b) => a.time - b.time)
      .forEach(({ time, action }) => {
        const key = `${time}:${action}`;
        if (seen.has(key)) return;
        seen.add(key);
        const buy = action === 'buy';
        next.push({
          time,
          position: buy ? 'belowBar' : 'aboveBar',
          color: buy ? '#22c585' : '#f4495f',
          shape: buy ? 'arrowUp' : 'arrowDown',
        });
      });
    markers.setMarkers(next);
  }, [trades, openPositions, candleData, revealIndex]);

  // Hovered OHLC readout.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return undefined;
    const onMove = (param) => {
      if (!param?.time) { setHoverCandle(null); return; }
      const bar = param.seriesData?.get(seriesRef.current);
      if (!bar || bar.open == null) { setHoverCandle(null); return; }
      const full = candleMapRef.current.get(param.time);
      setHoverCandle({ ...bar, volume: full?.volume });
    };
    chart.subscribeCrosshairMove(onMove);
    return () => chart.unsubscribeCrosshairMove(onMove);
  }, []);

  // Grid toggle from chart settings.
  useEffect(() => {
    chartRef.current?.applyOptions({
      grid: {
        vertLines: { color: showGrid ? 'rgba(255,255,255,0.045)' : 'transparent' },
        horzLines: { color: showGrid ? 'rgba(255,255,255,0.045)' : 'transparent' },
      },
    });
  }, [showGrid]);

  // Browser fullscreen state for the top-bar button.
  useEffect(() => {
    const onFullscreen = () => setIsFullscreen(document.fullscreenElement === pageRef.current);
    document.addEventListener('fullscreenchange', onFullscreen);
    return () => document.removeEventListener('fullscreenchange', onFullscreen);
  }, []);

  // Close the indicators popover when clicking elsewhere.
  useEffect(() => {
    if (!indicatorsOpen) return undefined;
    const onDown = (event) => {
      if (indMenuRef.current && !indMenuRef.current.contains(event.target)) setIndicatorsOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [indicatorsOpen]);

  // Escape cancels drawing mode and closes transient panels.
  useEffect(() => {
    const onKey = (event) => {
      if (event.key !== 'Escape') return;
      if (chartToolRef.current !== 'cursor') setChartTool('cursor');
      setSidePanel(null);
      setIndicatorsOpen(false);
      if (isFullscreen && !document.fullscreenElement) setIsFullscreen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [setChartTool, isFullscreen]);

  // Re-draw price lines for resumed open positions once the chart exists.
  useEffect(() => {
    if (openPositionsRef.current.length && seriesRef.current) syncPositionLines(openPositionsRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function placePriceLines(position) {
    const s = seriesRef.current;
    if (!s || !position?.positionId) return;
    const entryColor = '#2b7fff';
    const lines = {};
    lines.entry = s.createPriceLine({
      price: position.entryPrice,
      color: entryColor,
      lineWidth: 1,
      lineStyle: LineStyle.Solid,
      axisLabelVisible: false,
      title: position.direction === 'long' ? 'Long' : 'Short',
    });
    // SL/TP get their own draggable labels, so the built-in axis labels stay
    // hidden to avoid drawing two tags on the price scale.
    if (position.sl != null) lines.sl = s.createPriceLine({ price: position.sl, color: '#f59e0b', lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: 'SL' });
    if (position.tp != null) lines.tp = s.createPriceLine({ price: position.tp, color: '#22c585', lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: 'TP' });
    priceLinesRef.current[position.positionId] = lines;
  }

  function syncPositionLines(positions) {
    removePriceLines();
    (positions || []).forEach(placePriceLines);
  }

  function updatePositionLevel(positionId, type, price) {
    const current = openPositionsRef.current;
    const pos = current.find((position) => position.positionId === positionId);
    if (!pos || price == null) return;
    if (type === 'sl' && pos.sl == null) return;
    if (type === 'tp' && pos.tp == null) return;
    const next = { ...pos, [type]: price };
    next.initialRisk = next.sl != null ? Math.abs(next.entryPrice - next.sl) * next.size : null;
    const nextPositions = current.map((position) => (position.positionId === positionId ? next : position));
    setOpenPositions(nextPositions);
    syncPositionLines(nextPositions);
    saveCheckpoint();
  }

  function removePriceLines() {
    const s = seriesRef.current;
    Object.values(priceLinesRef.current || {}).forEach((lines) => {
      Object.values(lines || {}).forEach((line) => {
        if (line) {
          try { s.removePriceLine(line); } catch { /* already gone */ }
        }
      });
    });
    priceLinesRef.current = {};
  }

  // ── Switch the replay's timeframe in place ──────────────────────────────
  // Re-fetches the same symbol + replay-start date on the new interval, then
  // maps the saved close-time anchor to that interval, so the replay stays at
  // the same moment in history instead of the same bar count.
  const changeTimeframe = useCallback(async (nextTf) => {
    if (nextTf === timeframeRef.current || tfLoading) return;
    viewRangeRef.current = { from: null, to: null };
    setPlaying(false);
    setTfLoading(true);
    setPendingTf(nextTf);
    try {
      const next = await fetchReplayCandles(session.symbol, session.startDate, nextTf);
      if (next.length < 2) throw new Error(`no ${nextTf} history from this replay date`);

      let anchor = anchorSecRef.current;
      let idx = anchor != null
        ? countClosedBy(next, anchor, nextTf)
        : Math.min(INITIAL_VISIBLE_CANDLES, next.length - 1);
      idx = Math.min(idx, next.length);
      if (anchor == null && idx > 0) {
        anchor = barCloseSec(next[idx - 1], nextTf);
        anchorSecRef.current = anchor;
      }

      // Very old replay dates on a low timeframe exceed Binance's paginated
      // history window — be explicit instead of silently showing a stale spot.
      if (anchor != null && anchor > barCloseSec(next[next.length - 1], nextTf)) {
        showToast(`Only ${next.length.toLocaleString()} ${nextTf} candles are available from this replay date — replay moved to the end of that data.`);
      }

      setTimeframe(nextTf);
      pendingScrollRef.current = true;
      setCandleData(next);
      setRevealIndex(idx);
      // Persist immediately so a refresh reopens on this timeframe + position.
      api.put(`/api/backtest/${session._id}`, {
        timeframe: nextTf,
        cursorIndex: idx,
        cursorTime: anchor,
        viewFrom: null,
        viewTo: null,
      }, { keepalive: true }).catch(() => { /* best-effort */ });
    } catch (e) {
      showToast(`Could not load ${nextTf} candles: ${e.message}`);
    } finally {
      setTfLoading(false);
      setPendingTf(null);
    }
  }, [session.symbol, session.startDate, session._id, tfLoading, setPlaying, setRevealIndex, setTimeframe, showToast]);

  // ── Persist a closed trade (fire-and-forget; local journal state is the
  //    source of truth for the UI, the backend call is best-effort sync) ──
  function persistTrade(localId, payload) {
    api.post(`/api/backtest/${session._id}/trades`, payload)
      .then((d) => {
        if (d?.trade?._id) setTrades((prev) => prev.map((t) => (t._localId === localId ? { ...t, _id: d.trade._id } : t)));
      })
      .catch(() => showToast('Trade saved locally, but syncing to your account failed.'));
  }

  // ── Intrabar SL/TP fill check, run against every newly revealed candle.
  //    Known limitation of candle-close backtesting: if a single candle's
  //    high/low range contains BOTH the SL and TP price, OHLC data alone
  //    can't tell us which was actually touched first intrabar. We assume
  //    the worse case for the trader — SL fills first — rather than
  //    optimistically assuming the TP. ──
  function checkFillAndClose(candle) {
    const snapshot = [...openPositionsRef.current];
    snapshot.forEach((pos) => {
      let slHit = false, tpHit = false;
      if (pos.direction === 'long') {
        slHit = pos.sl != null && candle.low <= pos.sl;
        tpHit = pos.tp != null && candle.high >= pos.tp;
      } else {
        slHit = pos.sl != null && candle.high >= pos.sl;
        tpHit = pos.tp != null && candle.low <= pos.tp;
      }
      if (!slHit && !tpHit) return;
      const reason = slHit ? 'sl' : 'tp'; // ambiguous same-candle case resolves to SL (worse case) — see comment above
      const exitPrice = slHit ? pos.sl : pos.tp;
      closePositionById(pos.positionId, exitPrice, candle.time, reason);
    });
  }

  function closePositionById(positionId, exitPrice, exitTime, reason, silent = false) {
    const pos = openPositionsRef.current.find((position) => position.positionId === positionId);
    if (!pos) return 0;
    const pnl = pos.direction === 'long' ? (exitPrice - pos.entryPrice) * pos.size : (pos.entryPrice - exitPrice) * pos.size;
    const rMultiple = pos.initialRisk ? pnl / pos.initialRisk : null;
    const localId = `local_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const tradeRecord = {
      _localId: localId,
      direction: pos.direction, entryPrice: pos.entryPrice, entryTime: pos.entryTime,
      exitPrice, exitTime, size: pos.size, sl: pos.sl, tp: pos.tp, pnl, rMultiple,
      closeReason: reason, notes: '',
    };
    const nextPositions = openPositionsRef.current.filter((position) => position.positionId !== positionId);
    setTrades((prev) => [...prev, tradeRecord]);
    setOpenPositions(nextPositions);
    syncPositionLines(nextPositions);
    persistTrade(localId, tradeRecord);
    saveCheckpoint();
    if (!silent) {
      showToast(`${pos.direction.toUpperCase()} closed ${reason === 'sl' ? 'at stop-loss' : reason === 'tp' ? 'at take-profit' : 'manually'} — ${signed(pnl)} USDT`);
    }
    return pnl;
  }

  // ── The core replay reveal step ──
  const revealOne = useCallback(() => {
    const idx = revealIndexRef.current;
    if (idx >= candleData.length) { setPlaying(false); return false; }
    const candle = candleData[idx];
    seriesRef.current?.update({ time: candle.time, open: candle.open, high: candle.high, low: candle.low, close: candle.close });
    checkFillAndClose(candle);
    setRevealIndex(idx + 1);
    anchorSecRef.current = barCloseSec(candle, timeframeRef.current);
    scheduleCheckpoint();
    if (idx + 1 >= candleData.length) {
      setPlaying(false);
      if (checkpointTimerRef.current) {
        clearTimeout(checkpointTimerRef.current);
        checkpointTimerRef.current = null;
      }
      saveCheckpoint('finished');
    }
    return true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candleData, setPlaying, setRevealIndex, saveCheckpoint, scheduleCheckpoint]);

  useEffect(() => {
    if (!playing) return undefined;
    const ms = BASE_TICK_MS / speed;
    const id = setInterval(() => { if (!revealOne()) clearInterval(id); }, ms);
    return () => clearInterval(id);
  }, [playing, speed, revealOne]);

  // Checkpoint on pause and on leaving the page.
  useEffect(() => {
    if (!playing) saveCheckpoint();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing]);

  // Flush immediately when the tab is hidden or the page is unloaded.
  useEffect(() => {
    const flush = () => {
      if (checkpointTimerRef.current) {
        clearTimeout(checkpointTimerRef.current);
        checkpointTimerRef.current = null;
      }
      saveCheckpoint();
    };
    const onVisibility = () => { if (document.visibilityState === 'hidden') flush(); };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [saveCheckpoint]);

  // Final flush on unmount.
  useEffect(() => () => {
    if (checkpointTimerRef.current) {
      clearTimeout(checkpointTimerRef.current);
      checkpointTimerRef.current = null;
    }
    saveCheckpoint();
  }, [saveCheckpoint]);

  function handleStepForward() {
    if (playing) return;
    revealOne();
  }

  function openTradeTicket(dir) {
    if (revealIndexRef.current < 1) { showToast('Press Play or Step first — no candle revealed yet.'); return false; }
    const entryPrice = lastPrice;
    const sl = slInput !== '' ? parseFloat(slInput) : null;
    const tp = tpInput !== '' ? parseFloat(tpInput) : null;
    if (sl != null && Number.isNaN(sl)) { showToast('Invalid stop-loss price.'); return false; }
    if (tp != null && Number.isNaN(tp)) { showToast('Invalid take-profit price.'); return false; }

    // Stops and targets have to sit on the correct side of entry — otherwise
    // the fill check closes the trade on the very next candle at a "take
    // profit" that is actually a loss.
    if (sl != null && ((dir === 'long' && sl >= entryPrice) || (dir === 'short' && sl <= entryPrice))) {
      showToast(`Stop-loss must be ${dir === 'long' ? 'below' : 'above'} entry for a ${dir}.`);
      return false;
    }
    if (tp != null && ((dir === 'long' && tp <= entryPrice) || (dir === 'short' && tp >= entryPrice))) {
      showToast(`Take-profit must be ${dir === 'long' ? 'above' : 'below'} entry for a ${dir}.`);
      return false;
    }

    let size;
    if (sizeMode === 'risk') {
      if (sl == null) { showToast('Risk-% sizing needs a stop-loss price to size off.'); return false; }
      const pct = parseFloat(riskPct);
      if (!Number.isFinite(pct) || pct <= 0) { showToast('Risk % must be greater than 0.'); return false; }
      if (pct > 100) { showToast('Risk % cannot be more than 100% of equity.'); return false; }
      const riskAmt = equityRef.current * (pct / 100);
      const dist = Math.abs(entryPrice - sl);
      if (dist <= 0) { showToast('Stop-loss must be different from entry price.'); return false; }
      size = riskAmt / dist;
    } else {
      size = parseFloat(qty);
      if (!size || size <= 0) { showToast('Enter a valid quantity.'); return false; }
    }
    if (!Number.isFinite(size) || size <= 0) { showToast('Enter a valid quantity.'); return false; }

    const initialRisk = sl != null ? Math.abs(entryPrice - sl) * size : null;
    const position = {
      positionId: newPositionId(),
      direction: dir,
      entryPrice,
      entryTime: candleData[revealIndexRef.current - 1].time,
      size,
      sl,
      tp,
      initialRisk,
    };
    const nextPositions = [...openPositionsRef.current, position];
    setOpenPositions(nextPositions);
    syncPositionLines(nextPositions);
    saveCheckpoint();
    showToast(`${dir.toUpperCase()} opened @ ${fmtPrice(entryPrice)} — size ${size.toFixed(4)}`);
    return true;
  }

  // The bottom bar is a fast market-order ticket: side + lot size only.
  function placeQuickOrder(dir) {
    if (revealIndexRef.current < 1 || lastPrice == null) { showToast('Press Play or Step first — no candle revealed yet.'); return false; }
    if (atEnd) { showToast('Replay is complete — no more candles to trade.'); return false; }
    const size = parseFloat(quickQty);
    if (!Number.isFinite(size) || size <= 0) { showToast('Enter a valid lot size.'); return false; }
    const position = {
      positionId: newPositionId(),
      direction: dir,
      entryPrice: lastPrice,
      entryTime: candleData[revealIndexRef.current - 1].time,
      size,
      sl: null,
      tp: null,
      initialRisk: null,
    };
    const nextPositions = [...openPositionsRef.current, position];
    setOpenPositions(nextPositions);
    syncPositionLines(nextPositions);
    saveCheckpoint();
    showToast(`${dir.toUpperCase()} opened @ ${fmtPrice(lastPrice)} — ${size} lots`);
    return true;
  }

  function adjustQuickQty(delta) {
    const current = parseFloat(quickQty) || 0;
    const next = Math.max(0.01, Math.round((current + delta) * 1000) / 1000);
    setQuickQty(String(next));
  }

  function clearDrawings() {
    const series = seriesRef.current;
    drawingsRef.current.forEach((line) => {
      try { series?.removePriceLine(line); } catch { /* already gone */ }
    });
    drawingsRef.current = [];
    setDrawingCount(0);
  }

  // The drawing layer only exists while the horizontal-line tool is active.
  function handleChartDraw(event) {
    if (chartToolRef.current !== 'hline') return;
    const series = seriesRef.current;
    const chartEl = containerRef.current;
    if (!series || !chartEl) return;
    const rect = chartEl.getBoundingClientRect();
    const price = series.coordinateToPrice(event.clientY - rect.top);
    if (price == null) return;
    const line = series.createPriceLine({
      price,
      color: '#f0b90b',
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      axisLabelVisible: true,
      title: 'Line',
    });
    drawingsRef.current.push(line);
    setDrawingCount(drawingsRef.current.length);
    setChartTool('cursor');
    showToast(`Horizontal line at ${fmtPrice(price)}`);
  }

  function zoomChart(factor) {
    const timeScale = chartRef.current?.timeScale();
    const range = timeScale?.getVisibleLogicalRange();
    if (!range) return;
    const mid = (range.from + range.to) / 2;
    const half = Math.max(8, ((range.to - range.from) / 2) * factor);
    timeScale.setVisibleLogicalRange({ from: mid - half, to: mid + half });
  }

  function resetZoom() {
    try { chartRef.current?.timeScale().fitContent(); } catch { /* chart gone */ }
  }

  async function toggleFullscreen() {
    if (isFullscreen) {
      setIsFullscreen(false);
      try { if (document.fullscreenElement) await document.exitFullscreen(); } catch { /* already out */ }
      return;
    }
    // Set the CSS expansion immediately so the chart still fills the screen
    // when the browser blocks the Fullscreen API (embedded/webview contexts).
    setIsFullscreen(true);
    try { await pageRef.current?.requestFullscreen?.(); } catch { /* CSS expansion is enough */ }
  }

  function applyPreset(fraction) {
    if (sizeMode === 'risk') {
      // Risk-% mode: the preset expresses how much of the preset scale to
      // risk (10% of the scale → 1% risk, Max → 10%).
      setRiskPct(String(Math.min(100, Math.max(0.1, fraction * 10))));
      return;
    }
    if (!lastPrice) return;
    const notional = equity * fraction;
    setQty((notional / lastPrice).toFixed(4));
  }

  function pnlForPosition(position, price = lastPrice) {
    if (!position || price == null) return 0;
    return position.direction === 'long'
      ? (price - position.entryPrice) * position.size
      : (position.entryPrice - price) * position.size;
  }

  function handleManualClose(positionId) {
    if (!positionId || lastPrice == null) return;
    closePositionById(positionId, lastPrice, candleData[revealIndexRef.current - 1].time, 'manual');
  }

  function handleCloseAll() {
    const positions = [...openPositionsRef.current];
    if (!positions.length || lastPrice == null) return;
    const exitTime = candleData[revealIndexRef.current - 1]?.time;
    let total = 0;
    positions.forEach((position) => {
      total += closePositionById(position.positionId, lastPrice, exitTime, 'manual', true);
    });
    showToast(`${positions.length} position${positions.length === 1 ? '' : 's'} closed manually — ${signed(total)} USDT`);
  }

  function bracketPrice(pos, type) {
    // Keep a new bracket inside the currently visible price range so the user
    // can immediately see and drag the line instead of it appearing off-screen.
    const visible = seriesRef.current?.priceScale('right')?.getVisibleRange();
    const span = visible ? Math.abs(visible.to - visible.from) : Math.abs(pos.entryPrice) * 0.01;
    const distance = Math.min(
      Math.max(span * 0.18, Math.abs(pos.entryPrice) * 0.0005),
      Math.abs(pos.entryPrice) * 0.01,
    );
    if (type === 'sl') {
      return pos.direction === 'long' ? pos.entryPrice - distance : pos.entryPrice + distance;
    }
    return pos.direction === 'long' ? pos.entryPrice + distance : pos.entryPrice - distance;
  }

  function bracketPosition(pos) {
    const sl = pos.sl ?? bracketPrice(pos, 'sl');
    const tp = pos.tp ?? bracketPrice(pos, 'tp');
    return {
      ...pos,
      sl,
      tp,
      initialRisk: Math.abs(pos.entryPrice - sl) * pos.size,
    };
  }

  function setDefaultBrackets(positionId) {
    const current = openPositionsRef.current;
    const pos = current.find((position) => position.positionId === positionId);
    if (!pos) return;
    const nextPositions = current.map((position) => (position.positionId === positionId ? bracketPosition(position) : position));
    setOpenPositions(nextPositions);
    syncPositionLines(nextPositions);
    saveCheckpoint();
    showToast('SL/TP added — drag the lines on the chart to adjust');
  }

  function addBracket(positionId, type) {
    const current = openPositionsRef.current;
    const pos = current.find((position) => position.positionId === positionId);
    if (!pos) return;
    if (pos[type] != null) {
      showToast(`${type.toUpperCase()} is already set — drag its line to adjust`);
      return;
    }
    const price = bracketPrice(pos, type);
    const next = {
      ...pos,
      [type]: price,
      ...(type === 'sl' ? { initialRisk: Math.abs(pos.entryPrice - price) * pos.size } : {}),
    };
    const nextPositions = current.map((position) => (position.positionId === positionId ? next : position));
    setOpenPositions(nextPositions);
    syncPositionLines(nextPositions);
    saveCheckpoint();
    showToast(`${type.toUpperCase()} added — drag the line to adjust`);
  }

  function removeBracket(positionId, type) {
    const current = openPositionsRef.current;
    const pos = current.find((position) => position.positionId === positionId);
    if (!pos || pos[type] == null) return;
    const next = { ...pos, [type]: null };
    if (type === 'sl') next.initialRisk = null;
    const nextPositions = current.map((position) => (position.positionId === positionId ? next : position));
    setOpenPositions(nextPositions);
    syncPositionLines(nextPositions);
    saveCheckpoint();
    showToast(`${type.toUpperCase()} removed`);
  }

  function updateTradeNotes(localKey, notes) {
    setTrades((prev) => prev.map((t) => ((t._localId || t._id) === localKey ? { ...t, notes } : t)));
    const trade = trades.find((t) => (t._localId || t._id) === localKey);
    if (trade?._id) {
      api.put(`/api/backtest/${session._id}/trades/${trade._id}`, { notes }).catch(() => showToast('Note failed to sync.'));
    }
  }

  async function handleExit() {
    saveCheckpoint(revealIndexRef.current >= candleData.length ? 'finished' : undefined);
    onExit();
  }

  const progressPct = candleData.length ? Math.min(100, (revealIndex / candleData.length) * 100) : 0;

  // Ticket preview — what the current form would actually open.
  const previewSize = (() => {
    if (lastPrice == null) return 0;
    const sl = slInput !== '' ? parseFloat(slInput) : null;
    if (sizeMode === 'risk') {
      const pct = parseFloat(riskPct);
      if (!sl || !Number.isFinite(pct) || pct <= 0 || Math.abs(lastPrice - sl) === 0) return 0;
      return (equity * (pct / 100)) / Math.abs(lastPrice - sl);
    }
    const q = parseFloat(qty);
    return Number.isFinite(q) ? q : 0;
  })();
  const previewRisk = previewSize && slInput !== '' && lastPrice != null
    ? Math.abs(lastPrice - parseFloat(slInput)) * previewSize
    : 0;
  const quickDisabled = atEnd || revealIndex < 1;
  const directionUp = direction === 'long';
  const sessionPnl = equity - (Number(session.startBalance) || 0);
  const balanceText = hideBalance ? '••••••' : fmtUsd(equity);
  const pnlText = hideBalance ? '••••' : `${sessionPnl >= 0 ? '+' : '-'}$${Math.abs(sessionPnl).toFixed(2)}`;

  return (
    <div className={`btv-page${isFullscreen ? ' is-fullscreen' : ''}`} ref={pageRef}>
      <header className="btv-topbar">
        <button type="button" className="btv-icon-btn" onClick={handleExit} title="Back to session summary" aria-label="Back to session summary">
          <i className="fa-solid fa-arrow-left" />
        </button>

        <div className="btv-symbol-block">
          <strong>{session.symbol.replace('USDT', '')}<span>/USDT</span></strong>
          <small>Binance Futures</small>
        </div>

        <select
          className="btv-tf-select"
          value={timeframe}
          onChange={(e) => changeTimeframe(e.target.value)}
          disabled={tfLoading}
          aria-label="Chart timeframe"
          title="Switch replay timeframe"
        >
          {TIMEFRAMES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
        </select>

        {tfLoading && (
          <span className="btv-loading"><i className="fa-solid fa-circle-notch fa-spin" /> {pendingTf}</span>
        )}

        <div className="btv-ind-wrap" ref={indMenuRef}>
          <button
            type="button"
            className={`btv-top-btn${indicatorsOpen ? ' active' : ''}`}
            onClick={() => setIndicatorsOpen((open) => !open)}
            aria-expanded={indicatorsOpen}
          >
            <i className="fa-solid fa-chart-line" /> Indicators
            <i className={`fa-solid fa-chevron-${indicatorsOpen ? 'up' : 'down'} btv-chev`} />
          </button>

          {indicatorsOpen && (
            <div className="btv-ind-menu">
              <div className="btv-ind-menu-head">
                <strong>Indicators</strong>
                <button type="button" onClick={() => setIndicatorsOpen(false)} aria-label="Close indicators">
                  <i className="fa-solid fa-xmark" />
                </button>
              </div>
              <div className="btv-ind-menu-body">
                <span className="btv-ind-group">Overlays</span>
                {Object.entries(INDICATOR_DEFS).map(([id, def]) => {
                  const on = activeIndicators.includes(id);
                  return (
                    <button
                      key={id}
                      type="button"
                      className={`btv-ind-item${on ? ' active' : ''}`}
                      onClick={() => toggleIndicator(id)}
                    >
                      <span className="btv-dot" style={{ background: def.color }} />
                      <span>{def.label}</span>
                      <i className={`fa-solid ${on ? 'fa-check' : 'fa-plus'}`} />
                    </button>
                  );
                })}
              </div>
              <div className="btv-ind-menu-foot">Calculated from revealed candles only.</div>
            </div>
          )}
        </div>

        <span className="btv-replay-pill"><i /> Replay</span>
        <div className="btv-topbar-spacer" />

        <div className="btv-session-chip">
          <strong>{sessionTitle(session)}</strong>
          <small>{fmtDate(session.startDate)} · {timeframe}</small>
        </div>

        <button type="button" className="btv-icon-btn" onClick={resetZoom} title="Fit chart to data" aria-label="Fit chart to data">
          <i className="fa-solid fa-arrows-left-right-to-line" />
        </button>
        <button type="button" className="btv-icon-btn" onClick={toggleFullscreen} title="Toggle fullscreen" aria-label="Toggle fullscreen">
          <i className={`fa-solid ${isFullscreen ? 'fa-compress' : 'fa-expand'}`} />
        </button>
      </header>

      <div className="btv-body">
        <aside className="btv-left-rail" aria-label="Chart tools">
          <button
            type="button"
            className={`btv-tool${chartTool === 'cursor' ? ' active' : ''}`}
            onClick={() => setChartTool('cursor')}
            title="Cursor"
          >
            <i className="fa-solid fa-arrow-pointer" />
          </button>
          <button
            type="button"
            className={`btv-tool${chartTool === 'hline' ? ' active' : ''}`}
            onClick={() => setChartTool(chartTool === 'hline' ? 'cursor' : 'hline')}
            title="Horizontal line — click the chart to place"
          >
            <i className="fa-solid fa-minus" />
          </button>
          <button
            type="button"
            className="btv-tool"
            onClick={clearDrawings}
            disabled={!drawingCount}
            title="Clear drawings"
          >
            <i className="fa-solid fa-trash-can" />
          </button>
          <span className="btv-rail-sep" />
          <button type="button" className="btv-tool" onClick={() => zoomChart(0.8)} title="Zoom in">
            <i className="fa-solid fa-magnifying-glass-plus" />
          </button>
          <button type="button" className="btv-tool" onClick={() => zoomChart(1.25)} title="Zoom out">
            <i className="fa-solid fa-magnifying-glass-minus" />
          </button>
          <button type="button" className="btv-tool" onClick={resetZoom} title="Reset zoom">
            <i className="fa-solid fa-compress" />
          </button>
        </aside>

        <section className="btv-chart-shell">
          <div className="btv-chart" ref={containerRef} />

          {tfLoading && (
            <div className="btv-chart-loading" role="status">
              <div><i className="fa-solid fa-circle-notch fa-spin" /> Loading {pendingTf} candles…</div>
            </div>
          )}

          {openPositions.map((position) => (
            <PositionLevelHandles
              key={position.positionId}
              position={position}
              lastPrice={lastPrice}
              seriesRef={seriesRef}
              containerRef={containerRef}
              priceLinesRef={priceLinesRef}
              onCommit={updatePositionLevel}
              onAddBracket={addBracket}
              onRemoveBracket={removeBracket}
              onClose={handleManualClose}
            />
          ))}

          {chartTool === 'hline' && (
            <div className="btv-draw-layer" onClick={handleChartDraw} role="presentation" />
          )}

          <div className="btv-legend">
            <div className="btv-legend-head">
              <strong>{session.symbol}</strong>
              <span>{timeframe}</span>
              <span className="btv-legend-muted">Binance · USDT-M</span>
            </div>
            {displayCandle ? (
              <>
                <div className="btv-legend-ohlc">
                  <span>O <b>{fmtPrice(displayCandle.open)}</b></span>
                  <span>H <b>{fmtPrice(displayCandle.high)}</b></span>
                  <span>L <b>{fmtPrice(displayCandle.low)}</b></span>
                  <span>C <b>{fmtPrice(displayCandle.close)}</b></span>
                  <span className={displayChange >= 0 ? 'up' : 'down'}>
                    {displayChange >= 0 ? '+' : ''}{displayChange.toFixed(2)} ({displayChangePct >= 0 ? '+' : ''}{displayChangePct.toFixed(2)}%)
                  </span>
                  <span>Vol <b>{fmtVolume(displayCandle.volume)}</b></span>
                </div>
                {legendIndicators.length > 0 && (
                  <div className="btv-legend-indicators">
                    {legendIndicators.map((ind) => (
                      <button
                        key={ind.id}
                        type="button"
                        className="btv-ind-chip"
                        onClick={() => toggleIndicator(ind.id)}
                        title="Remove indicator"
                      >
                        <span className="btv-dot" style={{ background: ind.color }} />
                        {ind.short}
                        {ind.value != null && <b>{fmtPrice(ind.value)}</b>}
                        <i className="fa-solid fa-xmark" />
                      </button>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <div className="btv-legend-ohlc"><span>Press play or step to start the replay.</span></div>
            )}
          </div>

          {chartTool === 'hline' && (
            <div className="btv-draw-hint">
              Click the chart to place a horizontal line · Esc to cancel
            </div>
          )}

          {atEnd && <div className="btv-done-chip"><i className="fa-solid fa-circle-check" /> Replay complete</div>}

          {sidePanel === 'order' && (
            <aside className="btv-side-panel">
              <header className="btv-panel-head">
                <div>
                  <strong>Order ticket</strong>
                  <span>Paper trading · {session.symbol}</span>
                </div>
                <button type="button" className="btv-panel-close" onClick={() => setSidePanel(null)} aria-label="Close order panel">
                  <i className="fa-solid fa-xmark" />
                </button>
              </header>

              <div className="btv-panel-body">
                {openPositions.length > 0 && (
                  <div className="btv-open-positions">
                    <div className="btv-open-head">
                      <span>Open positions ({openPositions.length})</span>
                      <button type="button" onClick={handleCloseAll}>Close all</button>
                    </div>
                    {openPositions.map((position) => {
                      const pnl = pnlForPosition(position);
                      return (
                        <div className="btv-open-row" key={position.positionId}>
                          <div className="btv-open-row-main">
                            <span className={position.direction}>{position.direction.toUpperCase()}</span>
                            <strong>{position.size.toFixed(4)} @ {fmtPrice(position.entryPrice)}</strong>
                            <small className={pnl >= 0 ? 'up' : 'down'}>{signed(pnl)}</small>
                          </div>
                          <div className="btv-open-row-actions">
                            {(position.sl == null || position.tp == null) && (
                              <button type="button" onClick={() => setDefaultBrackets(position.positionId)}>+ SL/TP</button>
                            )}
                            <button type="button" onClick={() => handleManualClose(position.positionId)}>Close</button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="btv-new-order-label">
                  <span>{openPositions.length ? 'New position' : 'Order ticket'}</span>
                  <small>Paper · {session.symbol}</small>
                </div>

                <div className="btv-seg btv-dir-seg">
                  <button type="button" className={direction === 'long' ? 'active buy' : ''} onClick={() => setDirection('long')}>
                    Buy / Long
                  </button>
                  <button type="button" className={direction === 'short' ? 'active sell' : ''} onClick={() => setDirection('short')}>
                    Sell / Short
                  </button>
                </div>

                <div className="btv-seg">
                  <button type="button" className={sizeMode === 'risk' ? 'active' : ''} onClick={() => setSizeMode('risk')}>Risk %</button>
                  <button type="button" className={sizeMode === 'qty' ? 'active' : ''} onClick={() => setSizeMode('qty')}>Fixed qty</button>
                </div>

                <label className="btv-field">
                  <span>
                    {sizeMode === 'risk' ? 'Risk % of equity' : 'Position size'}
                    <small>
                      {sizeMode === 'risk'
                        ? fmtUsd(equity * ((parseFloat(riskPct) || 0) / 100))
                        : session.symbol.replace('USDT', '')}
                    </small>
                  </span>
                  {sizeMode === 'risk' ? (
                    <input
                      className="btv-input" type="number" step="0.1" min="0.1" max="100"
                      value={riskPct} onChange={(e) => setRiskPct(e.target.value)}
                    />
                  ) : (
                    <input
                      className="btv-input" type="number" step="any" min="0" placeholder="0.00"
                      value={qty} onChange={(e) => setQty(e.target.value)}
                    />
                  )}
                </label>

                <div className="btv-presets">
                  {(sizeMode === 'risk'
                    ? [[0.1, '1%'], [0.25, '2.5%'], [0.5, '5%'], [1, 'Max']]
                    : [[0.1, '10%'], [0.25, '25%'], [0.5, '50%'], [1, 'Max']]
                  ).map(([fraction, label]) => (
                    <button key={label} type="button" onClick={() => applyPreset(fraction)}>{label}</button>
                  ))}
                </div>

                <div className="btv-field-grid">
                  <label className="btv-field">
                    <span>Stop loss {sizeMode === 'risk' && <em>*</em>}</span>
                    <input
                      className="btv-input" type="number" step="any" placeholder="price"
                      value={slInput} onChange={(e) => setSlInput(e.target.value)}
                    />
                  </label>
                  <label className="btv-field">
                    <span>Take profit</span>
                    <input
                      className="btv-input" type="number" step="any" placeholder="optional"
                      value={tpInput} onChange={(e) => setTpInput(e.target.value)}
                    />
                  </label>
                </div>

                <div className="btv-summary">
                  <span>Est. size / risk</span>
                  <strong>{previewSize ? `${previewSize.toFixed(4)} · ${fmtUsd(previewRisk)}` : '—'}</strong>
                </div>

                <button
                  type="button"
                  className={`btv-place ${directionUp ? 'buy' : 'sell'}`}
                  disabled={atEnd || revealIndex < 1}
                  onClick={() => { if (openTradeTicket(direction)) setSidePanel(null); }}
                >
                  {directionUp ? 'Buy / Long' : 'Sell / Short'} · Virtual
                </button>
                <p className="btv-last-price">Last {fmtPrice(lastPrice)}</p>
              </div>
            </aside>
          )}

          {sidePanel === 'objects' && (
            <aside className="btv-side-panel">
              <header className="btv-panel-head">
                <div><strong>Object tree</strong><span>Positions and drawings</span></div>
                <button type="button" className="btv-panel-close" onClick={() => setSidePanel(null)} aria-label="Close object tree">
                  <i className="fa-solid fa-xmark" />
                </button>
              </header>
              <div className="btv-panel-body">
                <span className="btv-panel-sub">Positions</span>
                {openPositions.length === 0 ? (
                  <p className="btv-empty-text">No open positions.</p>
                ) : openPositions.map((position) => (
                  <div className="btv-object-row" key={position.positionId}>
                    <span className={position.direction}>{position.direction.toUpperCase()} {position.size.toFixed(4)}</span>
                    <div className="btv-object-actions">
                      {(position.sl == null || position.tp == null) && (
                        <button type="button" onClick={() => setDefaultBrackets(position.positionId)}>+ SL/TP</button>
                      )}
                      <button type="button" onClick={() => handleManualClose(position.positionId)}>Close</button>
                    </div>
                  </div>
                ))}
                <span className="btv-panel-sub">Drawings</span>
                <div className="btv-object-row"><span>Horizontal lines</span><strong>{drawingCount}</strong></div>
                {drawingCount > 0 && <button type="button" className="btv-text-btn" onClick={clearDrawings}>Clear drawings</button>}
              </div>
            </aside>
          )}

          {sidePanel === 'settings' && (
            <aside className="btv-side-panel">
              <header className="btv-panel-head">
                <div><strong>Chart settings</strong><span>Replay workspace</span></div>
                <button type="button" className="btv-panel-close" onClick={() => setSidePanel(null)} aria-label="Close settings">
                  <i className="fa-solid fa-xmark" />
                </button>
              </header>
              <div className="btv-panel-body">
                <label className="btv-toggle-row">
                  <span>Grid lines</span>
                  <input type="checkbox" checked={showGrid} onChange={(e) => setShowGrid(e.target.checked)} />
                </label>
                <label className="btv-toggle-row">
                  <span>Volume</span>
                  <input type="checkbox" checked={activeIndicators.includes('volume')} onChange={() => toggleIndicator('volume')} />
                </label>
                <button type="button" className="btv-text-btn" onClick={resetZoom}>Fit chart to data</button>
                <button type="button" className="btv-text-btn" onClick={toggleFullscreen}>{isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}</button>
                <div className="btv-settings-meta">
                  <span>Session</span><strong>{sessionTitle(session)}</strong>
                  <span>Replay</span><strong>{revealIndex} / {candleData.length} candles</strong>
                  <span>Started</span><strong>{fmtDate(session.startDate)}</strong>
                </div>
              </div>
            </aside>
          )}
        </section>

        <aside className="btv-right-rail" aria-label="Chart panels">
          <button
            type="button"
            className={`btv-rail-btn${sidePanel === 'order' ? ' active' : ''}`}
            onClick={() => setSidePanel(sidePanel === 'order' ? null : 'order')}
            title="Order ticket"
          >
            <i className="fa-solid fa-right-left" /><span>Order</span>
          </button>
          <button
            type="button"
            className={`btv-rail-btn${sidePanel === 'objects' ? ' active' : ''}`}
            onClick={() => setSidePanel(sidePanel === 'objects' ? null : 'objects')}
            title="Object tree"
          >
            <i className="fa-solid fa-layer-group" /><span>Objects</span>
          </button>
          <button
            type="button"
            className={`btv-rail-btn${sidePanel === 'settings' ? ' active' : ''}`}
            onClick={() => setSidePanel(sidePanel === 'settings' ? null : 'settings')}
            title="Chart settings"
          >
            <i className="fa-solid fa-sliders" /><span>Settings</span>
          </button>
          <div className="btv-rail-spacer" />
          <button type="button" className="btv-rail-btn" onClick={toggleFullscreen} title="Toggle fullscreen">
            <i className={`fa-solid ${isFullscreen ? 'fa-compress' : 'fa-expand'}`} /><span>{isFullscreen ? 'Exit' : 'Full'}</span>
          </button>
        </aside>
      </div>

      <footer className="btv-bottombar">
        <div className="btv-quick-trade">
          <button
            type="button"
            className="btv-trade-btn buy"
            onClick={() => placeQuickOrder('long')}
            disabled={quickDisabled}
            title="Market buy at the current replay candle"
          >
            Buy
          </button>
          <button
            type="button"
            className="btv-trade-btn sell"
            onClick={() => placeQuickOrder('short')}
            disabled={quickDisabled}
            title="Market sell at the current replay candle"
          >
            Sell
          </button>
          <label className="btv-lot">
            <span>Lots</span>
            <div>
              <button type="button" onClick={() => adjustQuickQty(-0.01)} aria-label="Decrease lot size">−</button>
              <input
                type="number" min="0.01" step="0.01" value={quickQty}
                onChange={(e) => setQuickQty(e.target.value)}
                aria-label="Lot size"
              />
              <button type="button" onClick={() => adjustQuickQty(0.01)} aria-label="Increase lot size">+</button>
            </div>
          </label>
          {openPositions.length > 0 && (
            <button type="button" className="btv-bottom-close" onClick={handleCloseAll}>
              {openPositions.length === 1
                ? `Close ${openPositions[0].direction.toUpperCase()}`
                : `Close all (${openPositions.length})`}
              <strong className={unrealizedPnl >= 0 ? 'up' : 'down'}>{signed(unrealizedPnl)}</strong>
            </button>
          )}
        </div>

        <div className="btv-playback">
          <button
            type="button"
            className={`btv-play${playing ? ' active' : ''}`}
            onClick={() => setPlaying(!playing)}
            disabled={atEnd}
            title={playing ? 'Pause replay' : 'Play replay'}
            aria-label={playing ? 'Pause replay' : 'Play replay'}
          >
            <i className={`fa-solid ${playing ? 'fa-pause' : 'fa-play'}`} />
          </button>
          <button
            type="button"
            className="btv-step"
            onClick={handleStepForward}
            disabled={playing || atEnd}
            title="Step forward one candle"
            aria-label="Step forward one candle"
          >
            <i className="fa-solid fa-forward-step" />
          </button>
          <div className="btv-progress">
            <div className="btv-progress-track"><div style={{ width: `${progressPct}%` }} /></div>
            <span>{revealIndex} / {candleData.length}</span>
          </div>
          <select
            className="btv-speed"
            value={speed}
            onChange={(e) => setSpeed(Number(e.target.value))}
            aria-label="Replay speed"
          >
            {SPEEDS.map((s) => <option key={s} value={s}>{s}x</option>)}
          </select>
        </div>

        <div className="btv-bottom-meta">
          <div className="btv-balance-pill" title="Account balance and session P&L">
            <i className="fa-solid fa-wallet" />
            <strong>{balanceText}</strong>
            <span className={`btv-balance-dot ${sessionPnl >= 0 ? 'up' : 'down'}`} />
            <span className={`btv-balance-pnl ${sessionPnl >= 0 ? 'up' : 'down'}`}>{pnlText}</span>
          </div>
          <button
            type="button"
            className="btv-meta-btn"
            onClick={() => setHideBalance((hidden) => !hidden)}
            title={hideBalance ? 'Show balance' : 'Hide balance'}
            aria-label={hideBalance ? 'Show balance' : 'Hide balance'}
          >
            <i className={`fa-solid ${hideBalance ? 'fa-eye-slash' : 'fa-eye'}`} />
          </button>
          <button
            type="button"
            className="btv-meta-btn"
            onClick={() => setSidePanel(sidePanel === 'objects' ? null : 'objects')}
            title="Open positions"
            aria-label="Open positions"
          >
            <i className="fa-solid fa-list-ul" />
          </button>
        </div>
      </footer>

      <div className={`bt-toast${toast ? ' visible' : ''}`} role="status">{toast || ''}</div>
    </div>
  );
}


// ═══════════════════════════════════════════════════════════════════════
export default function Backtest() {
  return (
    <PremiumGate>
      <BacktestContent />
    </PremiumGate>
  );
}

function BacktestContent() {
  const [mode, setMode] = useState('setup'); // 'setup' | 'session' | 'replay'
  const [sessionDetail, setSessionDetail] = useState(null);
  const [replayData, setReplayData] = useState(null); // { session, candles, initialRevealIndex, ... }
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState(null);
  const [openingId, setOpeningId] = useState(null);

  // Clicking a session card loads the session summary first. The chart is only
  // loaded (and candles fetched) after the explicit "Go to chart" action.
  const viewSession = useCallback(async (sessionId) => {
    setOpeningId(sessionId);
    try {
      const d = await api.get(`/api/backtest/${sessionId}`);
      if (!d.ok) throw new Error(d.error || 'Could not load session');
      setSessionDetail(d.session);
      setMode('session');
      return true;
    } finally {
      setOpeningId(null);
    }
  }, []);

  // Load an existing session and open its replay. Throws on failure so callers
  // can surface the reason (the summary page and the create wizard both use it).
  const openSession = useCallback(async (sessionId) => {
    setOpeningId(sessionId);
    try {
      const d = await api.get(`/api/backtest/${sessionId}`);
      if (!d.ok) throw new Error(d.error || 'Could not load session');
      const session = d.session;
      const tf = normalizeTimeframe(session.timeframe);
      const candles = await fetchReplayCandles(session.symbol, session.startDate, tf);
      if (candles.length < 10) {
        throw new Error('Not enough historical data for that symbol/date — try a more recent date or a different symbol.');
      }
      const { idx: initialRevealIndex, anchor: initialCursorTime } = resolveResume(session, candles, tf);
      setSessionDetail(session);
      setReplayData({
        session,
        candles,
        initialRevealIndex,
        initialCursorTime,
        initialTrades: (session.trades || []).map((t) => ({ ...t })),
      });
      setMode('replay');
      return true;
    } finally {
      setOpeningId(null);
    }
  }, []);

  // Create a session from the wizard, then immediately open it.
  const createSession = useCallback(async (cfg) => {
    setCreating(true);
    setCreateError(null);
    try {
      const d = await api.post('/api/backtest', cfg);
      if (!d.ok) throw new Error(d.error || 'Could not create session');
      await openSession(d.session._id);
      return true;
    } catch (e) {
      setCreateError(e.message || 'Failed to create the session.');
      return false;
    } finally {
      setCreating(false);
    }
  }, [openSession]);

  const openChart = useCallback(async (sessionId) => {
    try {
      await openSession(sessionId);
    } catch (e) {
      window.alert(`Could not open chart: ${e.message}`);
    }
  }, [openSession]);

  const backToLibrary = useCallback(() => {
    setSessionDetail(null);
    setMode('setup');
  }, []);

  // Leaving the chart returns to the updated session summary, not the library.
  const handleExit = useCallback(async () => {
    const sessionId = replayData?.session?._id || sessionDetail?._id || null;
    setReplayData(null);
    if (!sessionId) {
      setMode('setup');
      return;
    }
    // Avoid flashing the session library while the fresh summary is fetched.
    if (sessionDetail) setMode('session');
    // Trade POSTs and the checkpoint PUT are fire-and-forget; give them a
    // moment to land before re-reading the summary.
    await new Promise((resolve) => setTimeout(resolve, 250));
    try {
      const d = await api.get(`/api/backtest/${sessionId}`);
      if (d.ok) setSessionDetail(d.session);
      setMode('session');
    } catch {
      setMode('setup');
    }
  }, [replayData, sessionDetail]);

  return (
    <>
      {mode === 'replay' && replayData ? (
        <ReplayScreen
          key={replayData.session._id}
          session={replayData.session}
          initialCandles={replayData.candles}
          initialRevealIndex={replayData.initialRevealIndex}
          initialCursorTime={replayData.initialCursorTime}
          initialTrades={replayData.initialTrades}
          initialOpenPositions={normalizeOpenPositions(replayData.session)}
          onExit={handleExit}
        />
      ) : mode === 'session' && sessionDetail ? (
        <SessionDetail
          session={sessionDetail}
          onBack={backToLibrary}
          onOpenChart={() => openChart(sessionDetail._id)}
          opening={Boolean(openingId)}
        />
      ) : (
        <Landing
          onViewSession={viewSession}
          onCreate={createSession}
          creating={creating || Boolean(openingId)}
          createError={createError}
          onClearCreateError={() => setCreateError(null)}
        />
      )}

      {openingId && (
        <div className="bt-loading-overlay" role="status">
          <div className="bt-loading-card">
            <i className="fa-solid fa-circle-notch fa-spin" />
            <div>
              <strong>{mode === 'session' ? 'Loading chart…' : 'Loading session…'}</strong>
              <span>{mode === 'session' ? 'Fetching candles and restoring your replay position' : 'Getting your session summary'}</span>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
