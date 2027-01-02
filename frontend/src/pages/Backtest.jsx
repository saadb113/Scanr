import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useConfirm } from '../components/ConfirmDialog';
import StrategyBacktest from '../components/backtest/StrategyBacktest';
import ScanrChart from '../components/chart/ScanrChart';
import { createReplayFeed } from '../components/chart/chartFeed';
import { fetchBinanceKlinesRange } from '../utils/bybit';
import { FUTURES_UNIVERSE } from '../utils/futuresUniverse';
import useFocusTrap from '../utils/useFocusTrap';
import './Backtest.css';

// Binance's own interval strings — this page fetches klines straight from
// Binance's public futures REST API, so these are used as-is (no translation
// table needed, unlike the Bybit numeric-timeframe convention used elsewhere).
const TIMEFRAMES = [
  { value: '1m', label: '1m' },
  { value: '3m', label: '3m' },
  { value: '5m', label: '5m' },
  { value: '15m', label: '15m' },
  { value: '30m', label: '30m' },
  { value: '1h', label: '1h' },
  { value: '2h', label: '2h' },
  { value: '4h', label: '4h' },
  { value: '1d', label: '1D' },
  { value: '1w', label: '1W' },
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
  '3m': 3 * 60 * 1000,
  '5m': 5 * 60 * 1000,
  '15m': 15 * 60 * 1000,
  '30m': 30 * 60 * 1000,
  '1h': 60 * 60 * 1000,
  '2h': 2 * 60 * 60 * 1000,
  '4h': 4 * 60 * 60 * 1000,
  '1d': 24 * 60 * 60 * 1000,
  '1w': 7 * 24 * 60 * 60 * 1000,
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

const FX_REPLAY_SYMBOLS = ['EUR_USD', 'GBP_USD', 'USD_JPY', 'AUD_USD', 'USD_CAD', 'USD_CHF', 'NZD_USD', 'EUR_GBP', 'EUR_JPY', 'GBP_JPY', 'AUD_JPY', 'EUR_CHF', 'EUR_AUD', 'EUR_CAD', 'GBP_CHF', 'XAU_USD', 'XAG_USD'];
const normalizeFxReplay = (v) => {
  let s = String(v || '').toUpperCase().trim().replace(/^OANDA:/, '').replace(/[^A-Z0-9_]/g, '');
  if (/^[A-Z]{6}$/.test(s)) s = `${s.slice(0, 3)}_${s.slice(3)}`;
  return /^[A-Z0-9]{2,6}_[A-Z0-9]{2,5}$/.test(s) ? s : 'EUR_USD';
};
async function fetchReplayCandlesRange(symbol, timeframe, fromMs, toMs, assetClass = 'crypto', onPage) {
  if (assetClass === 'forex') {
    const res = await api.get(`/api/market/candles?assetClass=forex&symbol=${encodeURIComponent(symbol)}&timeframe=${encodeURIComponent(timeframe)}&from=${encodeURIComponent(new Date(fromMs).toISOString())}&to=${encodeURIComponent(new Date(toMs).toISOString())}&limit=20000`);
    const rows = Array.isArray(res?.candles) ? res.candles : [];
    onPage?.(rows.length);
    return rows.map((c) => ({
      time: Math.floor(Number(c.time) / 1000), open: Number(c.open), high: Number(c.high), low: Number(c.low), close: Number(c.close), volume: Number(c.volume) || 0,
    })).filter((c) => Number.isFinite(c.time) && c.close > 0);
  }
  return fetchBinanceKlinesRange(symbol, timeframe, fromMs, toMs, onPage);
}
async function fetchReplayCandles(symbol, startDate, timeframe, assetClass = 'crypto') {
  const cacheKey = `${assetClass}|${symbol}|${String(startDate).slice(0, 10)}|${timeframe}`;
  if (REPLAY_CANDLE_CACHE.has(cacheKey)) return REPLAY_CANDLE_CACHE.get(cacheKey);
  const sinceMs = new Date(startDate).getTime();
  if (Number.isNaN(sinceMs)) throw new Error('Pick a valid replay date.');
  const candles = await fetchReplayCandlesRange(symbol, timeframe, sinceMs, Date.now(), assetClass === 'forex' ? 'forex' : 'crypto');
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
function money(value, dec = 2, cur = 'USDT') {
  const v = Number(value) || 0;
  return `${v < 0 ? '−' : ''}${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec })} ${cur}`;
}

function currencyOf(session) {
  return session?.assetClass === 'forex' ? 'USD' : 'USDT';
}

function venueLabelOf(session) {
  return session?.assetClass === 'forex' ? 'Yahoo Finance · forex' : 'Binance';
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
function sessionRoi(session) {
  return session?.startBalance ? ((session.totalPnl || 0) / session.startBalance) * 100 : 0;
}
function sessionWinRate(session) {
  return session?.tradeCount ? Math.round(((session.winCount ?? 0) / session.tradeCount) * 100) : null;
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
function emptyConfig(isForex = false) {
  return {
    name: '',
    symbol: isForex ? 'EUR_USD' : 'BTCUSDT',
    timeframe: '',
    startDate: isoDaysAgo(90),
    balance: '10000',
    virtual: true,
    assetClass: isForex ? 'forex' : 'crypto',
  };
}

function CreateWizard({ open, onClose, onCreate, busy, serverError, onStrategyBacktest }) {
  const { activeMode } = useAuth();
  const isForex = activeMode === 'forex';
  const [fxSymbols, setFxSymbols] = useState(FX_REPLAY_SYMBOLS);
  const [step, setStep] = useState(1);
  const [mode, setMode] = useState('');
  const [cfg, setCfg] = useState(() => emptyConfig(isForex));
  const [error, setError] = useState('');
  const modalRef = useRef(null);
  // Keep Tab / Shift+Tab inside the wizard and hand focus back to the opener.
  useFocusTrap(modalRef, open);

  useEffect(() => {
    if (!open || !isForex) return undefined;
    let cancelled = false;
    api.get('/api/instruments?assetClass=forex').then((d) => {
      if (cancelled) return;
      const list = (d?.instruments || []).map((i) => i.symbol).filter(Boolean);
      if (list.length) setFxSymbols(list);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [open, isForex]);

  useEffect(() => {
    if (!open) return;
    setStep(1);
    setMode('');
    setCfg(emptyConfig(isForex));
    setError('');
    document.body.classList.add('bt-modal-open');
    return () => document.body.classList.remove('bt-modal-open');
  }, [open, isForex]);

  useEffect(() => {
    if (!open) return undefined;
    function onKey(e) { if (e.key === 'Escape') onClose(); }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // Move focus into the wizard on open and follow the active step, so
  // keyboard and screen-reader users are not left behind on the page.
  useEffect(() => {
    if (!open) return;
    const root = modalRef.current;
    if (!root) return;
    const target = step === 1
      ? root.querySelector('.bt-mode-option')
      : step === 2
        ? root.querySelector('.bt-form-grid input.input')
        : root.querySelector('.bt-modal-foot .btn-primary');
    target?.focus();
  }, [open, step]);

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
    if (cfg.startDate < EARLIEST_REPLAY) return `${isForex ? 'Forex' : 'Binance futures'} candles only go back to ${fmtDate(EARLIEST_REPLAY)}. Pick a later date.`;
    const balance = Number(cfg.balance);
    if (!Number.isFinite(balance) || balance < 100) return `Starting virtual balance must be at least 100 ${isForex ? '(account currency)' : 'USDT'}.`;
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
    ['Pair / market', isForex ? `${cfg.symbol.replace('_', '/')} · forex · Yahoo Finance` : `${cfg.symbol} · USDT perpetual · Binance`],
    ['Timeframe', cfg.timeframe || 'Choose in session'],
    ['Historical start', fmtDate(cfg.startDate)],
    ['Starting virtual balance', isForex ? `${money(Number(cfg.balance) || 0)} (account currency)` : money(Number(cfg.balance) || 0)],
  ];

  return (
    <div
      className={`bt-modal-backdrop${open ? ' open' : ''}`}
      aria-hidden={open ? 'false' : 'true'}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <section className="bt-modal bt-create-modal" ref={modalRef} role="dialog" aria-modal="true" aria-labelledby="createTitle">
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
                <button
                  type="button"
                  className="bt-mode-option"
                  onClick={() => { onClose(); onStrategyBacktest?.(); }}
                >
                  <span><i className="fa-solid fa-diagram-project" /></span>
                  <strong>Strategy Backtesting</strong>
                  <small>Pick a saved Scanr strategy. It evaluates only revealed candles and places simulated trades automatically.</small>
                  <em><i className="fa-solid fa-sliders" /> Configure a strategy run</em>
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
                    {(isForex ? fxSymbols : FUTURES_UNIVERSE).map((s) => <option key={s} value={s}>{isForex ? s.replace('_', '/') : s}</option>)}
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">Market source</span>
                  <select className="select" value={isForex ? 'yahoo' : 'binance'} disabled>
                    <option value={isForex ? 'yahoo' : 'binance'}>{isForex ? 'Yahoo Finance · forex / metals (free)' : 'Binance · USDT-M futures'}</option>
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">Timeframe <span className="text-tertiary">(optional)</span></span>
                  <select className="select" value={cfg.timeframe} onChange={(e) => set({ timeframe: e.target.value })}>
                    <option value="">Choose in session</option>
                    {TIMEFRAMES.filter((t) => !isForex || t.value !== '3m').map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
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
                    <span>{isForex ? 'acct ccy' : 'USDT'}</span>
                  </div>
                </label>
              </div>

              <div className="bt-data-availability">
                <i className="fa-solid fa-database" />
                <span>
                  {isForex
                    ? <>Forex candles are streamed from Yahoo Finance from <strong>{fmtDate(cfg.startDate)}</strong> to now; weekend/session gaps are preserved. Intraday timeframes cover roughly the last 60 days.</>
                    : <>Candles are streamed from Binance from <strong>{fmtDate(cfg.startDate)}</strong> to now, so the replay always ends on the latest available bar.</>}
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
                onClick={() => onCreate({
                  ...cfg,
                  symbol: isForex ? normalizeFxReplay(cfg.symbol) : cfg.symbol,
                  name: cfg.name.trim() || `${isForex ? cfg.symbol.replace('_', '/') : cfg.symbol} manual replay`,
                  balance: Number(cfg.balance),
                  assetClass: isForex ? 'forex' : 'crypto',
                })}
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
function Landing({ onViewSession, onCreate, creating, createError, onClearCreateError, onStrategyBacktest }) {
  const { activeMode } = useAuth();
  const isForex = activeMode === 'forex';
  const [sessions, setSessions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [q, setQ] = useState('');
  const [filterMode, setFilterMode] = useState('all');
  const [filterStatus, setFilterStatus] = useState('all');
  const [filterPair, setFilterPair] = useState('all');
  const [filterDate, setFilterDate] = useState('');
  const [sort, setSort] = useState('updated');
  const [wizardOpen, setWizardOpen] = useState(false);
  const [action, setAction] = useState(null); // { kind: 'rename' | 'delete', session, value }
  const [actionBusy, setActionBusy] = useState(false);
  const [compareMode, setCompareMode] = useState(false);
  const [compareIds, setCompareIds] = useState([]);
  const [compareOpen, setCompareOpen] = useState(false);
  const [toast, setToast] = useState(null);
  const toastTimer = useRef(null);
  const actionInputRef = useRef(null);
  const actionConfirmRef = useRef(null);
  const actionModalRef = useRef(null);
  const compareModalRef = useRef(null);

  const notify = useCallback((msg) => {
    setToast(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2600);
  }, []);
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const loadSessions = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const d = await api.get('/api/backtest');
      if (d.ok) setSessions((d.sessions || []).filter((s) => (s.assetClass === 'forex') === isForex));
    } catch (e) {
      // Keep this separate from the empty state: "could not load" is not the
      // same thing as "you have no sessions yet".
      setLoadError(e?.message || 'Could not load your sessions.');
    }
    setLoading(false);
  }, [isForex]);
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
    const roi = (s) => (s.startBalance ? ((s.totalPnl || 0) / s.startBalance) * 100 : 0);
    const win = (s) => (s.tradeCount ? (s.winCount ?? 0) / s.tradeCount : -1);
    if (sort === 'created') list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    else if (sort === 'best') list.sort((a, b) => (b.totalPnl || 0) - (a.totalPnl || 0));
    else if (sort === 'worst') list.sort((a, b) => (a.totalPnl || 0) - (b.totalPnl || 0));
    else if (sort === 'roi') list.sort((a, b) => roi(b) - roi(a));
    else if (sort === 'winrate') list.sort((a, b) => win(b) - win(a) || (b.tradeCount || 0) - (a.tradeCount || 0));
    else list.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
    return list;
  }, [sessions, q, filterMode, filterStatus, filterPair, filterDate, sort]);

  const compareSessions = useMemo(
    () => compareIds.map((id) => sessions.find((s) => s._id === id)).filter(Boolean),
    [compareIds, sessions],
  );

  function clearFilters() {
    setQ(''); setFilterMode('all'); setFilterStatus('all'); setFilterPair('all'); setFilterDate(''); setSort('updated');
  }

  function toggleCompareMode() {
    setCompareMode((v) => {
      if (v) setCompareIds([]);
      return !v;
    });
  }

  function toggleCompare(id) {
    setCompareIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 4) { notify('You can compare up to 4 sessions at a time.'); return prev; }
      return [...prev, id];
    });
  }

  useEffect(() => {
    if (!compareOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setCompareOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [compareOpen]);

  // Rename / delete dialog: Esc closes it, and focus moves into the dialog
  // when it opens (the modal stays mounted, so autoFocus alone never fired).
  const actionKind = action?.kind || '';
  const actionSessionId = action?.session?._id || '';
  useEffect(() => {
    if (!actionKind) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setAction(null); };
    window.addEventListener('keydown', onKey);
    if (actionKind === 'rename') {
      actionInputRef.current?.focus();
      actionInputRef.current?.select();
    } else {
      actionConfirmRef.current?.focus();
    }
    return () => window.removeEventListener('keydown', onKey);
  }, [actionKind, actionSessionId]);

  // Tab / Shift+Tab stay inside the open dialog; closing hands focus back to
  // the button that opened it (Compare selected / Rename / Delete …).
  useFocusTrap(compareModalRef, compareOpen && compareSessions.length >= 2);
  useFocusTrap(actionModalRef, Boolean(actionKind));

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
        setCompareIds((prev) => prev.filter((id) => id !== session._id));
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
        // Keep the market class: without it a forex replay was duplicated as a
        // crypto session (and landed in the other mode's list).
        assetClass: session.assetClass === 'forex' || session.venue === 'oanda' ? 'forex' : 'crypto',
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
          <h1>Backtest <em>the past</em>.</h1>
          <p>Practice trades and evaluate your strategies against revealed historical candles—without risking real funds.</p>
        </div>
        <button type="button" className="btn btn-primary" onClick={openWizard}>
          <i className="fa-solid fa-plus" /> New backtest session
        </button>
      </div>

      <section className="bt-summary-grid" aria-label="Backtesting activity">
        <article className="bt-summary-card">
          <span><i className="fa-solid fa-layer-group" /> Total sessions</span>
          <strong>{sessions.length}</strong>
          <small>{isForex ? 'In forex mode' : 'In crypto mode'}</small>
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
          <small>All closed sessions · {isForex ? 'USD' : 'USDT'}</small>
        </article>
      </section>

      <section className="bt-sessions-section" id="sessions">
        <div className="bt-sessions-heading">
          <div>
            <h2>Your sessions</h2>
            <p>Pick up where you left off or review a completed replay.</p>
          </div>
          <div className="bt-sessions-head-right">
            <div className="bt-session-count">
              {loading ? 'Loading…' : loadError && sessions.length === 0 ? 'Sessions unavailable' : `${visible.length} of ${sessions.length} sessions`}
            </div>
            {!loading && sessions.length > 1 && (
              <button
                type="button"
                className={`btn btn-sm bt-compare-toggle${compareMode ? ' active' : ''}`}
                onClick={toggleCompareMode}
                aria-pressed={compareMode}
              >
                <i className="fa-solid fa-code-compare" /> {compareMode ? 'Done' : 'Compare'}
              </button>
            )}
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
            <option value="best">Highest P&amp;L</option>
            <option value="worst">Lowest P&amp;L</option>
            <option value="roi">Highest ROI</option>
            <option value="winrate">Highest win rate</option>
          </select>
        </div>

        {compareMode && (
          <div className="bt-compare-bar" role="status">
            <span><i className="fa-solid fa-code-compare" /> <b>{compareIds.length}</b> selected{compareIds.length < 2 ? ' — pick at least 2 sessions to compare' : ' — ready to compare'}</span>
            <div className="bt-compare-bar-actions">
              {compareIds.length > 0 && (
                <button type="button" className="btn btn-sm" onClick={() => setCompareIds([])}>Clear</button>
              )}
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={compareIds.length < 2}
                onClick={() => setCompareOpen(true)}
              >
                Compare selected
              </button>
            </div>
          </div>
        )}

        {loading ? (
          <div className="bt-empty-state"><span><i className="fa-solid fa-circle-notch fa-spin" /></span><h3>Loading sessions…</h3></div>
        ) : loadError && sessions.length === 0 ? (
          <div className="bt-empty-state bt-error-state" role="alert">
            <span><i className="fa-solid fa-triangle-exclamation" /></span>
            <h3>Couldn’t load your sessions</h3>
            <p>{loadError} Nothing was lost — your replays are still saved on your account.</p>
            <button type="button" className="btn btn-secondary btn-sm" onClick={loadSessions}>
              <i className="fa-solid fa-rotate-right" /> Try again
            </button>
          </div>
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
              const comparing = compareMode;
              const selectedForCompare = compareIds.includes(s._id);
              return (
                <article className={`bt-session-card${comparing ? ' comparing' : ''}${selectedForCompare ? ' selected' : ''}`} key={s._id}>
                  <button
                    type="button"
                    className="bt-session-card-main"
                    onClick={() => (comparing ? toggleCompare(s._id) : openCard(s._id))}
                    aria-pressed={comparing ? selectedForCompare : undefined}
                    title={comparing ? (selectedForCompare ? 'Remove from comparison' : 'Add to comparison') : undefined}
                  >
                    <div className="bt-card-topline">
                      <span className="bt-mode-pill manual"><i className="fa-solid fa-hand-pointer" /> Manual replay</span>
                      <span className={`bt-status-pill ${status.key}`}><i className="fa-solid fa-circle" /> {status.label}</span>
                    </div>
                    <h3>{sessionTitle(s)}</h3>
                    <div className="bt-card-market">
                      <strong>{s.symbol}</strong><span>·</span><span>{s.assetClass === 'forex' ? 'Yahoo Finance' : 'Binance'}</span><span>·</span><span>{s.timeframe}</span>
                    </div>
                    <div className="bt-card-detail-grid">
                      <div className="bt-card-detail">
                        <span>Historical from</span>
                        <strong className="bt-detail-name">{fmtDate(s.startDate)}</strong>
                      </div>
                      <div className="bt-card-detail">
                        <span>Balance · virtual</span>
                        <strong>{money(s.currentEquity ?? s.startBalance, 2, currencyOf(s))}</strong>
                      </div>
                      <div className="bt-card-detail">
                        <span>Net P&amp;L · {s.tradeCount || 0} trades</span>
                        <strong className={net >= 0 ? 'positive' : 'negative'}>{signed(net)} {currencyOf(s)}</strong>
                      </div>
                      <div className="bt-card-detail">
                        <span>ROI · win rate</span>
                        <strong className={roi >= 0 ? 'positive' : 'negative'}>
                          {roi >= 0 ? '+' : ''}{roi.toFixed(2)}% <span style={{ color: 'var(--text-tertiary)' }}>· {won == null ? '—' : `${won}%`}</span>
                        </strong>
                      </div>
                    </div>
                  </button>
                  <div className="bt-card-chart"><MiniEquity points={trace} up={net >= 0} /></div>
                  <div className="bt-card-foot">
                    <span>Updated {s.updatedAt ? new Date(s.updatedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '—'}</span>
                    {comparing ? (
                      <span className={`bt-compare-mark${selectedForCompare ? ' on' : ''}`}>
                        <i className={`fa-${selectedForCompare ? 'solid fa-square-check' : 'regular fa-square'}`} />
                        {selectedForCompare ? 'Selected' : 'Compare'}
                      </span>
                    ) : (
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
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <p className="bt-footnote">
        <i className="fa-solid fa-circle-info" /> All activity here is simulated. Historical candles come from {isForex ? 'Yahoo Finance' : 'Binance'} and no live order is ever placed.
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
        onStrategyBacktest={onStrategyBacktest}
      />

      {/* Compare sessions */}
      {compareOpen && compareSessions.length >= 2 && (() => {
        const bestPnl = Math.max(...compareSessions.map((s) => s.totalPnl || 0));
        const bestRoi = Math.max(...compareSessions.map(sessionRoi));
        const rates = compareSessions.map(sessionWinRate).filter((v) => v != null);
        const bestWin = rates.length ? Math.max(...rates) : null;
        const rows = [
          { label: 'Status', value: (s) => sessionStatus(s).label },
          { label: 'Symbol', value: (s) => `${s.symbol} · ${s.timeframe}`, mono: true },
          { label: 'Started', value: (s) => fmtDate(s.startDate) },
          { label: 'Starting balance', value: (s) => money(s.startBalance), mono: true },
          { label: 'Current equity', value: (s) => money(s.currentEquity ?? s.startBalance), mono: true },
          { label: 'Net P&L', value: (s) => `${signed(s.totalPnl || 0)} ${currencyOf(s)}`, tone: (s) => ((s.totalPnl || 0) >= 0 ? 'positive' : 'negative'), best: (s) => (s.totalPnl || 0) === bestPnl && compareSessions.length > 1 },
          { label: 'ROI', value: (s) => `${sessionRoi(s) >= 0 ? '+' : ''}${sessionRoi(s).toFixed(2)}%`, tone: (s) => (sessionRoi(s) >= 0 ? 'positive' : 'negative'), best: (s) => sessionRoi(s) === bestRoi && compareSessions.length > 1 },
          { label: 'Win rate', value: (s) => { const r = sessionWinRate(s); return r == null ? '—' : `${r}%`; }, best: (s) => bestWin != null && sessionWinRate(s) === bestWin && compareSessions.length > 1 },
          { label: 'Trades closed', value: (s) => String(s.tradeCount || 0), mono: true },
          { label: 'Updated', value: (s) => (s.updatedAt ? new Date(s.updatedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—') },
        ];
        return (
          <div className="bt-modal-backdrop open" onClick={(e) => { if (e.target === e.currentTarget) setCompareOpen(false); }}>
            <section className="bt-modal bt-compare-modal" ref={compareModalRef} role="dialog" aria-modal="true" aria-label="Compare backtest sessions">
              <div className="bt-modal-head">
                <div>
                  <h2>Compare sessions</h2>
                  <p className="bt-compare-sub">Side-by-side results for {compareSessions.length} simulations · best value in each row is highlighted</p>
                </div>
                <button type="button" className="bt-icon-btn" onClick={() => setCompareOpen(false)} aria-label="Close comparison" autoFocus>
                  <i className="fa-solid fa-xmark" />
                </button>
              </div>
              <div className="bt-compare-scroll">
                <table className="bt-compare-table">
                  <thead>
                    <tr>
                      <th>Metric</th>
                      {compareSessions.map((s) => (
                        <th key={s._id}>
                          <span>{sessionTitle(s)}</span>
                          <small>{fmtDate(s.updatedAt || s.createdAt)}</small>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr key={row.label}>
                        <th scope="row">{row.label}</th>
                        {compareSessions.map((s) => (
                          <td key={s._id} className={`${row.mono ? 'mono ' : ''}${row.tone ? `${row.tone(s)} ` : ''}${row.best && row.best(s) ? 'best' : ''}`}>
                            {row.value(s)}
                            {row.best && row.best(s) && <i className="fa-solid fa-trophy bt-best-icon" aria-label="Best" />}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="bt-modal-foot">
                <span className="bt-compare-hint"><i className="fa-solid fa-circle-info" /> All figures are simulated · {isForex ? 'USD' : 'USDT'}</span>
                <div>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setCompareOpen(false); setCompareIds([]); }}>Clear selection</button>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => setCompareOpen(false)}>Done</button>
                </div>
              </div>
            </section>
          </div>
        );
      })()}

      {/* Rename / delete confirmation */}
      <div
        className={`bt-modal-backdrop${action ? ' open' : ''}`}
        aria-hidden={action ? 'false' : 'true'}
        onClick={(e) => { if (e.target === e.currentTarget) setAction(null); }}
      >
        <section className="bt-modal bt-action-modal" ref={actionModalRef} role="dialog" aria-modal="true" aria-labelledby="btActionTitle">
          <div className="bt-modal-head">
            <h2 id="btActionTitle">{action?.kind === 'delete' ? 'Delete session?' : 'Rename session'}</h2>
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
                    className="input" maxLength={60} ref={actionInputRef} value={action?.value || ''}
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
              ref={actionConfirmRef}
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

function PerformanceBars({ data, emptyText, unit = 'USDT' }) {
  if (!data.length) return <div className="bts-empty-chart">{emptyText}</div>;
  const max = Math.max(...data.map((item) => Math.abs(item.value)), 1);
  return (
    <div className="bts-bars">
      {data.map((item) => {
        const height = Math.max(3, (Math.abs(item.value) / max) * 46);
        return (
          <div className="bts-bar-col" key={item.key} title={`${item.label}: ${signed(item.value)} ${unit}`}>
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
  const unit = currencyOf(session);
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
    { label: 'Total P&L', value: `${signed(metrics.totalPnl)} ${unit}`, tone: metrics.totalPnl >= 0 ? 'pos' : 'neg' },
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
          <p>{session.symbol} · {session.assetClass === 'forex' ? 'Yahoo Finance · forex / metals' : 'Binance USDT-M futures'} · {session.timeframe} · Historical from {fmtDate(session.startDate)}</p>
        </div>
      </div>

      <div className="bts-hero">
        <section className="bts-card bts-session-card">
          <span className="bts-eyebrow">MANUAL REPLAY</span>
          <h2>{sessionTitle(session)}</h2>
          <div className="bts-meta-line">{session.symbol} · {session.assetClass === 'forex' ? 'Yahoo Finance' : 'Binance'} · {session.timeframe}</div>
          <div className="bts-meta-line">Started {fmtDate(session.startDate)}</div>
          <div className="bts-meta-line">
            {lastTrade ? `Last trade ${fmtTime(lastTrade.exitTime)}` : 'No closed trades yet'}
          </div>
          <div className="bts-go-wrap">{goToChart}</div>
        </section>

        <section className="bts-card bts-balance-card">
          <span className="bts-label">Account balance</span>
          <strong className="bts-balance-value">{money(balance, 2, unit)}</strong>
          <div className="bts-balance-sub">Starting balance <strong>{money(session.startBalance, 2, unit)}</strong></div>
          <div className="bts-balance-sub">
            Total P&L
            <strong className={metrics.totalPnl >= 0 ? 'pos' : 'neg'}>{signed(metrics.totalPnl)} {unit}</strong>
          </div>
          <div className="bts-balance-sub">
            ROI
            <strong className={metrics.roi >= 0 ? 'pos' : 'neg'}>{metrics.roi >= 0 ? '+' : ''}{metrics.roi.toFixed(2)}%</strong>
          </div>
        </section>

        <section className="bts-card bts-details-card">
          <span className="bts-label">Session details</span>
          <div className="bts-detail-row"><span>Mode</span><strong>Manual replay</strong></div>
          <div className="bts-detail-row"><span>Market</span><strong>{session.assetClass === 'forex' ? 'Yahoo Finance · forex' : 'Binance USDT-M'}</strong></div>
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
            <span>Start <strong>{money(equityPoints[0], 2, unit)}</strong></span>
            <span>Now <strong className={balance >= equityPoints[0] ? 'pos' : 'neg'}>{money(balance, 2, unit)}</strong></span>
          </div>
        </section>
        <section className="bts-card">
          <div className="bts-card-head"><h3>Monthly performance</h3></div>
          <PerformanceBars data={monthly} emptyText="No closed trades yet." unit={unit} />
        </section>
        <section className="bts-card">
          <div className="bts-card-head"><h3>Daily performance</h3></div>
          <PerformanceBars data={daily} emptyText="No closed trades yet." unit={unit} />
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
                    <td>{session.assetClass === 'forex' ? `${Number(trade.size || 0).toFixed(2)} lots` : Number(trade.size || 0).toFixed(4)}</td>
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

// ── Replay P&L math: crypto qty vs forex lots ──────────────────────────────
// Crypto positions are sized in coin units (PnL = price move × qty).
// Forex positions are sized in lots: 1 lot = 100,000 units for FX pairs
// (100 oz for gold, 5,000 oz for silver). PnL is realised in the quote
// currency and converted to USD: quote USD ×1, USD-base pairs ÷ exit price;
// for other crosses the quote-currency amount is used as-is.
function replayFxInfo(symbol) {
  const parts = String(symbol || '').toUpperCase().split('_');
  const base = parts[0] || '';
  const quote = parts[1] || 'USD';
  const unitsPerLot = base === 'XAU' ? 100 : base === 'XAG' ? 5000 : 100000;
  const precision = quote === 'JPY' ? 3 : base === 'XAU' ? 2 : base === 'XAG' ? 3 : 5;
  return {
    base,
    quote,
    unitsPerLot,
    precision,
    toUsd: (price) => (quote === 'USD' ? 1 : (base === 'USD' && Number(price) > 0 ? 1 / Number(price) : 1)),
  };
}

function replayPnl(isFx, fxInfo, direction, entryPrice, exitPrice, size) {
  const dir = direction === 'long' ? 1 : -1;
  if (!isFx) return (Number(exitPrice) - Number(entryPrice)) * Number(size) * dir;
  const rawQuote = (Number(exitPrice) - Number(entryPrice)) * Number(size) * fxInfo.unitsPerLot * dir;
  return rawQuote * fxInfo.toUsd(exitPrice);
}

function replayRisk(isFx, fxInfo, entryPrice, stopPrice, size) {
  const dist = Math.abs(Number(entryPrice) - Number(stopPrice));
  if (!isFx) return dist * Number(size);
  return dist * Number(size) * fxInfo.unitsPerLot * fxInfo.toUsd(stopPrice);
}

// Lots needed to risk `riskAmount` USD with a stop `dist` away (1 lot = fxInfo.unitsPerLot units).
function replayFxLotsForRisk(fxInfo, riskAmount, dist, price) {
  const riskPerLot = dist * fxInfo.unitsPerLot * fxInfo.toUsd(price);
  return riskPerLot > 0 ? riskAmount / riskPerLot : 0;
}

// Strategy replay opens like a normal chart — a readable window of bars
// starting at the run's first trade (or the first candle when there are no
// trades) instead of squeezing the whole backtest period into one view.
function initialStrategyView(candles, trades) {
  const total = Array.isArray(candles) ? candles.length : 0;
  if (!total) return null;
  const width = typeof window !== 'undefined' && Number(window.innerWidth) > 0 ? Number(window.innerWidth) : 1280;
  const bars = Math.max(70, Math.min(190, Math.round((width - 140) / 7.2)));
  const entries = (trades || [])
    .map((t) => Number(t.entryTime))
    .filter((v) => Number.isFinite(v) && v > 0)
    .sort((a, b) => a - b);
  let firstIdx = entries.length ? candles.findIndex((c) => c.time >= entries[0]) : -1;
  if (firstIdx < 0) firstIdx = 0;
  const lead = Math.min(16, Math.max(4, Math.round(bars * 0.12)));
  const from = Math.max(0, firstIdx - lead);
  const to = Math.min(total + 2, from + bars + 2);
  return { from, to, key: 'initial-start' };
}

function ReplayScreen({ session, initialCandles, initialRevealIndex, initialCursorTime, initialTrades, initialOpenPositions, onExit, strategyMode = false, initialTradeIndex = null }) {

  // ── Timeframe is switchable inside the session. `candleData` is the candle
  //    series for the *currently selected* timeframe; it is re-fetched from
  //    the same symbol + replay-start date when the user changes it. ──
  const [timeframe, setTimeframeState] = useState(() => normalizeTimeframe(session.timeframe));
  const timeframeRef = useRef(normalizeTimeframe(session.timeframe));
  const setTimeframe = useCallback((tf) => { timeframeRef.current = tf; setTimeframeState(tf); }, []);
  const [candleData, setCandleData] = useState(initialCandles);
  const [tfLoading, setTfLoading] = useState(false);
  const [pendingTf, setPendingTf] = useState(null);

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
  const [selectedStrategyTrade, setSelectedStrategyTrade] = useState(
    initialTradeIndex != null && Number.isFinite(Number(initialTradeIndex)) ? Number(initialTradeIndex) : null,
  );
  const [toast, setToast] = useState(null);
  const toastTimer = useRef(null);

  // ── Full-screen terminal UI state ──
  const pageRef = useRef(null);
  const checkpointTimerRef = useRef(null);
  const checkpointChainRef = useRef(null);
  const lastCheckpointRef = useRef('');
  const checkpointDirtyRef = useRef(false);
  const wasPlayingRef = useRef(false);

  const [sidePanel, setSidePanel] = useState(null); // 'order' | 'objects'
  const [quickQty, setQuickQty] = useState('0.01');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [hideBalance, setHideBalance] = useState(false);
  // The Terminal ScanrChart owns indicators, drawings and chart settings;
  // zoom-to-trade / fit-all are passed as a visible-range override. Strategy
  // replay opens in a normal-width view at the first trade (not the squeezed
  // whole-period view) so the first trade is readable right away.
  const [chartRangeOverride, setChartRangeOverride] = useState(() => (
    strategyMode ? initialStrategyView(candleData, trades) : null
  ));

  // ── Trade ticket form state ──
  const [direction, setDirection] = useState('long');
  const [sizeMode, setSizeMode] = useState('risk'); // 'risk' | 'qty'
  const [riskPct, setRiskPct] = useState('1');
  const [qty, setQty] = useState('');
  const [slInput, setSlInput] = useState('');
  const [tpInput, setTpInput] = useState('');

  const equityRef = useRef(session.startBalance);

  // Forex replays are sized in lots and priced to pip precision.
  const isFxSession = session.assetClass === 'forex' || session.venue === 'oanda';
  const fxInfo = useMemo(() => replayFxInfo(session.symbol), [session.symbol]);
  const fxFmtPrice = (v) => (v == null || !Number.isFinite(Number(v)) ? '—' : Number(v).toFixed(fxInfo.precision));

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
      const pnl = replayPnl(isFxSession, fxInfo, position.direction, position.entryPrice, lastPrice, position.size);
      return sum + pnl;
    }, 0);
  }, [openPositions, lastPrice, isFxSession, fxInfo]);
  const equity = session.startBalance + realizedPnl + unrealizedPnl;
  useEffect(() => { equityRef.current = equity; }, [equity]);

  // ── Reusable Terminal ScanrChart overlays (manual + strategy replay) ──
  const revealedCandles = useMemo(() => candleData.slice(0, revealIndex), [candleData, revealIndex]);
  // Same reusable Terminal chart as Terminal/Strategy replay; the replay feed
  // carries backtest-period candles only (no live fetch/poll/alerts, drawings
  // scoped away from Terminal).
  const replayChartFeed = useMemo(
    () => createReplayFeed(revealedCandles, { exchange: isFxSession ? 'oanda' : 'binance', drawingsScope: 'BT' }),
    [revealedCandles, isFxSession],
  );
  const snapToBar = useCallback((time) => {
    let snapped = null;
    for (const c of revealedCandles) { if (c.time <= time) snapped = c.time; else break; }
    return snapped;
  }, [revealedCandles]);
  const strategyMarkers = useMemo(() => {
    if (!strategyMode) return null;
    const lastTime = revealedCandles[revealedCandles.length - 1]?.time ?? 0;
    const next = [];
    trades.forEach((trade, index) => {
      const entry = Number(trade.entryTime);
      const exit = Number(trade.exitTime);
      if (!Number.isFinite(entry) || entry <= 0 || entry > lastTime) return;
      const entryBar = snapToBar(entry);
      if (entryBar == null) return;
      const long = trade.direction === 'long';
      const selected = selectedStrategyTrade === index;
      const reason = String(trade.closeReason || 'manual').toLowerCase();
      const exitColor = reason === 'tp' ? '#22c585' : reason === 'sl' ? '#f4495f' : '#9aa3b5';
      const exitPosition = reason === 'tp' ? (long ? 'aboveBar' : 'belowBar')
        : reason === 'sl' ? (long ? 'belowBar' : 'aboveBar') : 'inBar';
      const exitText = selected ? (reason === 'tp' ? 'TP' : reason === 'sl' ? 'SL' : 'EXIT') : '';
      if (Number.isFinite(exit) && exit === entry) {
        next.push({ time: entryBar, position: exitPosition, color: exitColor, shape: 'circle',
          text: selected ? `${long ? 'LONG' : 'SHORT'}→${exitText || 'EXIT'}` : '', size: selected ? 1.4 : 0.75 });
        return;
      }
      next.push({ time: entryBar, position: long ? 'belowBar' : 'aboveBar',
        color: long ? '#2b7fff' : '#f4495f', shape: long ? 'arrowUp' : 'arrowDown',
        text: selected ? (long ? 'LONG' : 'SHORT') : '', size: selected ? 1.4 : 0.8 });
      if (Number.isFinite(exit) && exit <= lastTime) {
        const exitBar = snapToBar(exit);
        if (exitBar != null) {
          next.push({ time: exitBar, position: exitPosition, color: exitColor,
            shape: reason === 'tp' || reason === 'sl' ? 'circle' : 'square',
            text: exitText, size: selected ? 1.3 : 0.7 });
        }
      }
    });
    return next.sort((a, b) => a.time - b.time);
  }, [strategyMode, trades, revealedCandles, selectedStrategyTrade, snapToBar]);
  // Manual replay: buy/sell arrows at paper-trade entries and exits.
  const manualMarkers = useMemo(() => {
    if (strategyMode) return null;
    const lastTime = revealedCandles[revealedCandles.length - 1]?.time ?? 0;
    const actions = [];
    const pushAction = (time, action) => {
      const snapped = snapToBar(Number(time));
      if (snapped != null && snapped <= lastTime) actions.push({ time: snapped, action });
    };
    trades.forEach((trade) => {
      pushAction(trade.entryTime, trade.direction === 'long' ? 'buy' : 'sell');
      pushAction(trade.exitTime, trade.direction === 'long' ? 'sell' : 'buy');
    });
    openPositions.forEach((position) => {
      pushAction(position.entryTime, position.direction === 'long' ? 'buy' : 'sell');
    });
    const seen = new Set();
    const next = [];
    actions.sort((a, b) => a.time - b.time).forEach(({ time, action }) => {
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
    return next;
  }, [strategyMode, trades, openPositions, revealedCandles, snapToBar]);
  const chartMarkers = strategyMode ? strategyMarkers : manualMarkers;
  const strategyPriceLines = useMemo(() => {
    if (!strategyMode || selectedStrategyTrade == null) return null;
    const trade = trades[selectedStrategyTrade];
    if (!trade) return null;
    const lines = [{ price: trade.entryPrice, color: '#2b7fff', lineStyle: 'solid', title: 'Entry' }];
    if (trade.sl != null) lines.push({ price: trade.sl, color: '#f4495f', lineStyle: 'dashed', title: 'SL' });
    if (trade.tp != null) lines.push({ price: trade.tp, color: '#22c585', lineStyle: 'dashed', title: 'TP' });
    if (trade.exitPrice != null) lines.push({ price: trade.exitPrice, color: '#aacaff', lineStyle: 'dotted', title: 'Exit' });
    return lines;
  }, [strategyMode, selectedStrategyTrade, trades]);
  // Manual replay: the latest open position is drawn by ScanrChart itself
  // (Entry pill with close x + draggable SL/TP + +SL/+TP buttons); any other
  // open legs stay visible as plain price lines.
  const primaryPositionRaw = strategyMode ? null : (openPositions[openPositions.length - 1] || null);
  const primaryPosition = useMemo(() => {
    if (!primaryPositionRaw) return null;
    const pos = primaryPositionRaw;
    return {
      symbol: session.symbol,
      side: pos.direction === 'long' ? 'Buy' : 'Sell',
      avgPrice: pos.entryPrice,
      entryPrice: pos.entryPrice,
      size: isFxSession ? pos.size * fxInfo.unitsPerLot : pos.size,
      stopLoss: pos.sl ?? null,
      takeProfit: pos.tp ?? null,
      markPrice: lastPrice || pos.entryPrice,
      quoteToAccountRate: isFxSession ? fxInfo.toUsd(lastPrice || pos.entryPrice) : 1,
    };
  }, [primaryPositionRaw, session.symbol, isFxSession, fxInfo, lastPrice]);
  const manualPriceLines = useMemo(() => {
    if (strategyMode) return null;
    const primaryId = primaryPositionRaw?.positionId;
    const lines = [];
    openPositions.forEach((pos) => {
      if (pos.positionId === primaryId) return;
      lines.push({ price: pos.entryPrice, color: '#2b7fff', lineStyle: 'solid', title: pos.direction === 'long' ? 'Long' : 'Short', axisLabelVisible: false });
      if (pos.sl != null) lines.push({ price: pos.sl, color: '#f59e0b', lineStyle: 'dashed', title: 'SL' });
      if (pos.tp != null) lines.push({ price: pos.tp, color: '#22c585', lineStyle: 'dashed', title: 'TP' });
    });
    return lines;
  }, [strategyMode, openPositions, primaryPositionRaw]);
  const chartPriceLines = strategyMode ? strategyPriceLines : manualPriceLines;

  // Strategy replay: selecting a trade zooms the chart around it so its
  // Entry/SL/TP/Exit lines and marker are in view; "All trades" fits the run.
  useEffect(() => {
    if (!strategyMode || selectedStrategyTrade == null) return;
    const trade = trades[selectedStrategyTrade];
    if (!trade) return;
    const entryIndex = candleData.findIndex((c) => c.time >= trade.entryTime);
    const exitIndex = candleData.findIndex((c) => c.time >= trade.exitTime);
    if (entryIndex < 0 && exitIndex < 0) return;
    const start = Math.max(0, (entryIndex >= 0 ? entryIndex : exitIndex) - 14);
    const end = Math.min(candleData.length - 1, (exitIndex >= 0 ? exitIndex : entryIndex) + 14);
    setChartRangeOverride({ from: start, to: end + 1, key: `trade-${selectedStrategyTrade}-${Date.now()}` });
  }, [strategyMode, selectedStrategyTrade, trades, candleData, timeframe]);

  // ── Persist a checkpoint (resume cursor + visible chart range + equity) ──
  const saveCheckpoint = useCallback((status) => {
    if (strategyMode) return;
    const payload = {
      cursorIndex: revealIndexRef.current,
      cursorTime: anchorSecRef.current,
      timeframe: timeframeRef.current,
      currentEquity: equityRef.current,
      openPosition: null,
      openPositions: openPositionsRef.current,
      ...(status ? { status } : {}),
    };
    // Several triggers fire together (mount, chart fit, pause effect, unmount).
    // Skip a save whose payload matches the last one that went out, so opening
    // a replay no longer sends a burst of identical PUTs.
    const signature = JSON.stringify(payload);
    if (signature === lastCheckpointRef.current) return;
    lastCheckpointRef.current = signature;
    checkpointDirtyRef.current = false;
    // keepalive lets the PUT finish when the user signs out, closes the tab,
    // or navigates away in the middle of a replay.
    // Serialize checkpoint writes so an earlier (larger) openPositions list
    // can never land after a later close and resurrect closed positions.
    const prev = checkpointChainRef.current || Promise.resolve();
    checkpointChainRef.current = prev.catch(() => {}).then(() =>
      api.put(`/api/backtest/${session._id}`, payload, { keepalive: true })
        .catch(() => {
          if (lastCheckpointRef.current === signature) lastCheckpointRef.current = '';
        }));
  }, [session._id, strategyMode]);

  // Throttled checkpoint while the replay is running. A full save happens on
  // pause, exit, tab hide, and unmount.
  const scheduleCheckpoint = useCallback(() => {
    checkpointDirtyRef.current = true;
    if (checkpointTimerRef.current) return;
    checkpointTimerRef.current = window.setTimeout(() => {
      checkpointTimerRef.current = null;
      saveCheckpoint();
    }, 1200);
  }, [saveCheckpoint]);

  // Browser fullscreen state for the top-bar button.
  useEffect(() => {
    const onFullscreen = () => setIsFullscreen(document.fullscreenElement === pageRef.current);
    document.addEventListener('fullscreenchange', onFullscreen);
    return () => document.removeEventListener('fullscreenchange', onFullscreen);
  }, []);

  // Escape closes transient replay panels.
  useEffect(() => {
    const onKey = (event) => {
      if (event.key !== 'Escape') return;
      setSidePanel(null);
      if (isFullscreen && !document.fullscreenElement) setIsFullscreen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isFullscreen]);

  // ── Switch the replay's timeframe in place ──────────────────────────────
  // Re-fetches the same symbol + replay-start date on the new interval, then
  // maps the saved close-time anchor to that interval, so the replay stays at
  // the same moment in history instead of the same bar count.
  const changeTimeframe = useCallback(async (nextTf) => {
    if (nextTf === timeframeRef.current || tfLoading) return;
    setPlaying(false);
    setTfLoading(true);
    setPendingTf(nextTf);
    try {
      const next = await fetchReplayCandles(session.symbol, session.startDate, nextTf, session.assetClass);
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
    const pnl = replayPnl(isFxSession, fxInfo, pos.direction, pos.entryPrice, exitPrice, pos.size);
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
    persistTrade(localId, tradeRecord);
    saveCheckpoint();
    if (!silent) {
      showToast(`${pos.direction.toUpperCase()} closed ${reason === 'sl' ? 'at stop-loss' : reason === 'tp' ? 'at take-profit' : 'manually'} — ${signed(pnl)} ${currencyOf(session)}`);
    }
    return pnl;
  }

  // ── The core replay reveal step ──
  const revealOne = useCallback(() => {
    const idx = revealIndexRef.current;
    if (idx >= candleData.length) { setPlaying(false); return false; }
    const candle = candleData[idx];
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

  // Checkpoint when playback pauses — not on the initial mount, and not on
  // unmount unless something changed since the last save (see the flush below).
  useEffect(() => {
    if (playing) { wasPlayingRef.current = true; return; }
    if (!wasPlayingRef.current) return;
    wasPlayingRef.current = false;
    saveCheckpoint();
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

  // Final flush on unmount — only if a change has not been saved yet.
  useEffect(() => () => {
    if (checkpointTimerRef.current) {
      clearTimeout(checkpointTimerRef.current);
      checkpointTimerRef.current = null;
    }
    if (checkpointDirtyRef.current) saveCheckpoint();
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
      // Crypto: qty = risk / price distance. Forex: lots = risk / (distance × units per lot × quote→USD).
      size = isFxSession ? replayFxLotsForRisk(fxInfo, riskAmt, dist, entryPrice) : riskAmt / dist;
    } else {
      size = parseFloat(qty);
      if (!size || size <= 0) { showToast(isFxSession ? 'Enter a valid lot size.' : 'Enter a valid quantity.'); return false; }
    }
    if (!Number.isFinite(size) || size <= 0) { showToast(isFxSession ? 'Enter a valid lot size.' : 'Enter a valid quantity.'); return false; }

    const initialRisk = sl != null ? replayRisk(isFxSession, fxInfo, entryPrice, sl, size) : null;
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
    saveCheckpoint();
    showToast(isFxSession
      ? `${dir.toUpperCase()} opened @ ${fxFmtPrice(entryPrice)} — ${size.toFixed(2)} lots`
      : `${dir.toUpperCase()} opened @ ${fmtPrice(entryPrice)} — size ${size.toFixed(4)}`);
    return true;
  }

  // The bottom bar is a fast market-order ticket: side + lot/qty only.
  function placeQuickOrder(dir) {
    if (revealIndexRef.current < 1 || lastPrice == null) { showToast('Press Play or Step first — no candle revealed yet.'); return false; }
    if (atEnd) { showToast('Replay is complete — no more candles to trade.'); return false; }
    const size = parseFloat(quickQty);
    if (!Number.isFinite(size) || size <= 0) { showToast(isFxSession ? 'Enter a valid lot size.' : 'Enter a valid quantity.'); return false; }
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
    saveCheckpoint();
    showToast(isFxSession
      ? `${dir.toUpperCase()} opened @ ${fxFmtPrice(lastPrice)} — ${size} lots`
      : `${dir.toUpperCase()} opened @ ${fmtPrice(lastPrice)} — size ${size}`);
    return true;
  }

  function adjustQuickQty(delta) {
    const current = parseFloat(quickQty) || 0;
    const next = Math.max(0.01, Math.round((current + delta) * 1000) / 1000);
    setQuickQty(String(next));
  }

  function resetZoom() {
    if (strategyMode) {
      const range = initialStrategyView(candleData, trades);
      if (range) setChartRangeOverride({ ...range, key: `start-${Date.now()}` });
      return;
    }
    const count = revealIndexRef.current;
    if (!count) return;
    setChartRangeOverride({ from: 0, to: count + 2, key: `fit-${Date.now()}` });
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
    if (isFxSession) {
      // Lots whose notional value equals `fraction` of equity (USD notional = lots × unitsPerLot × price × quote→USD).
      const perLot = fxInfo.unitsPerLot * lastPrice * fxInfo.toUsd(lastPrice);
      setQty(String(Math.max(0.01, Math.round((notional / (perLot || 1)) * 100) / 100)));
      return;
    }
    setQty((notional / lastPrice).toFixed(4));
  }

  function pnlForPosition(position, price = lastPrice) {
    if (!position || price == null) return 0;
    return replayPnl(isFxSession, fxInfo, position.direction, position.entryPrice, price, position.size);
  }

  function handleManualClose(positionId) {
    if (!positionId || lastPrice == null) return;
    closePositionById(positionId, lastPrice, candleData[revealIndexRef.current - 1].time, 'manual');
  }

  // Drag-and-drop SL/TP + Entry-x from the Terminal chart target the latest
  // open replay position (the one whose pills are drawn on the chart).
  async function updatePrimaryProtection({ sl, tp }) {
    const current = openPositionsRef.current;
    const pos = current[current.length - 1];
    if (!pos) throw new Error('No open position to protect.');
    const next = { ...pos };
    if (sl !== undefined) next.sl = sl;
    if (tp !== undefined) next.tp = tp;
    if (sl !== undefined) next.initialRisk = next.sl != null ? replayRisk(isFxSession, fxInfo, next.entryPrice, next.sl, next.size) : null;
    const nextPositions = current.map((position) => (position.positionId === pos.positionId ? next : position));
    setOpenPositions(nextPositions);
    saveCheckpoint();
  }

  async function closePrimaryPosition() {
    const current = openPositionsRef.current;
    const pos = current[current.length - 1];
    if (pos) handleManualClose(pos.positionId);
  }

  function handleCloseAll() {
    const positions = [...openPositionsRef.current];
    if (!positions.length || lastPrice == null) return;
    const exitTime = candleData[revealIndexRef.current - 1]?.time;
    let total = 0;
    positions.forEach((position) => {
      total += closePositionById(position.positionId, lastPrice, exitTime, 'manual', true);
    });
    showToast(`${positions.length} position${positions.length === 1 ? '' : 's'} closed manually — ${signed(total)} ${currencyOf(session)}`);
  }

  function bracketPrice(pos, type) {
    // Place a new bracket near the current replay price so it is visible and
    // draggable right away.
    const ref = Number(lastPrice) || Number(pos.entryPrice) || 0;
    const distance = Math.max(Math.abs(ref) * 0.006, Math.abs(pos.entryPrice) * 0.0005);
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
      initialRisk: replayRisk(isFxSession, fxInfo, pos.entryPrice, sl, pos.size),
    };
  }

  function setDefaultBrackets(positionId) {
    const current = openPositionsRef.current;
    const pos = current.find((position) => position.positionId === positionId);
    if (!pos) return;
    const nextPositions = current.map((position) => (position.positionId === positionId ? bracketPosition(position) : position));
    setOpenPositions(nextPositions);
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
      ...(type === 'sl' ? { initialRisk: replayRisk(isFxSession, fxInfo, pos.entryPrice, price, pos.size) } : {}),
    };
    const nextPositions = current.map((position) => (position.positionId === positionId ? next : position));
    setOpenPositions(nextPositions);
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
    if (!strategyMode) {
      saveCheckpoint(revealIndexRef.current >= candleData.length ? 'finished' : undefined);
    }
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
      const riskAmt = equity * (pct / 100);
      return isFxSession ? replayFxLotsForRisk(fxInfo, riskAmt, Math.abs(lastPrice - sl), lastPrice) : riskAmt / Math.abs(lastPrice - sl);
    }
    const q = parseFloat(qty);
    return Number.isFinite(q) ? q : 0;
  })();
  const previewRisk = previewSize && slInput !== '' && lastPrice != null && Number.isFinite(parseFloat(slInput))
    ? replayRisk(isFxSession, fxInfo, lastPrice, parseFloat(slInput), previewSize)
    : 0;
  const quickDisabled = atEnd || revealIndex < 1;
  const directionUp = direction === 'long';
  const sessionPnl = equity - (Number(session.startBalance) || 0);
  const balanceText = hideBalance ? '••••••' : fmtUsd(equity);
  const pnlText = hideBalance ? '••••' : `${sessionPnl >= 0 ? '+' : '-'}$${Math.abs(sessionPnl).toFixed(2)}`;

  return (
    <div className={`btv-page${isFullscreen ? ' is-fullscreen' : ''}`} ref={pageRef}>
      <h1 className="visually-hidden">{strategyMode ? 'Strategy replay' : 'Manual replay'} — {sessionTitle(session)}</h1>
      <div className="btv-mobile-balance">
        <div className="btv-balance-pill" title="Account balance and session P&L">
          <i className="fa-solid fa-wallet" />
          <span className="btv-balance-label">Equity</span>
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
      </div>

      <div className="btv-body">
        <section className="btv-chart-shell">
          <div className="btv-scanr-chart sc-host">
            <ScanrChart
              symbol={session.symbol}
              feed={replayChartFeed}
              forcedTimeframe={timeframe}
              chartMarkers={chartMarkers}
              chartPriceLines={chartPriceLines}
              chartVisibleRange={chartRangeOverride}
              position={primaryPosition}
              onUpdateProtection={strategyMode ? null : updatePrimaryProtection}
              onClosePosition={strategyMode ? null : closePrimaryPosition}
              onProtectionNotice={(message, isError) => showToast(`${isError ? '⚠ ' : ''}${message}`)}
              onTimeframeRequest={strategyMode ? null : changeTimeframe}
            />
          </div>

          {tfLoading && (
            <div className="btv-chart-loading" role="status">
              <div><i className="fa-solid fa-circle-notch fa-spin" /> Loading {pendingTf} candles…</div>
            </div>
          )}

          {atEnd && <div className="btv-done-chip"><i className="fa-solid fa-circle-check" /> Replay complete</div>}

          {!strategyMode && sidePanel === 'order' && (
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
                            <strong>{isFxSession ? `${position.size.toFixed(2)} lots @ ${fxFmtPrice(position.entryPrice)}` : `${position.size.toFixed(4)} @ ${fmtPrice(position.entryPrice)}`}</strong>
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
                  <button type="button" className={sizeMode === 'qty' ? 'active' : ''} onClick={() => setSizeMode('qty')}>{isFxSession ? 'Lots' : 'Fixed qty'}</button>
                </div>

                <label className="btv-field">
                  <span>
                    {sizeMode === 'risk' ? 'Risk % of equity' : (isFxSession ? 'Position size (lots)' : 'Position size')}
                    <small>
                      {sizeMode === 'risk'
                        ? fmtUsd(equity * ((parseFloat(riskPct) || 0) / 100))
                        : (session.assetClass === 'forex' ? session.symbol.replace('_', '/') : session.symbol.replace('USDT', ''))}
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
                  <strong>{previewSize ? `${isFxSession ? `${previewSize.toFixed(2)} lots` : previewSize.toFixed(4)} · ${fmtUsd(previewRisk)}` : '—'}</strong>
                </div>

                <button
                  type="button"
                  className={`btv-place ${directionUp ? 'buy' : 'sell'}`}
                  disabled={atEnd || revealIndex < 1}
                  onClick={() => { if (openTradeTicket(direction)) setSidePanel(null); }}
                >
                  {directionUp ? 'Buy / Long' : 'Sell / Short'} · Virtual
                </button>
                <p className="btv-last-price">Last {isFxSession ? fxFmtPrice(lastPrice) : fmtPrice(lastPrice)}</p>
              </div>
            </aside>
          )}

          {!strategyMode && sidePanel === 'objects' && (
            <aside className="btv-side-panel">
              <header className="btv-panel-head">
                <div><strong>Object tree</strong><span>Open positions</span></div>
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
                    <span className={position.direction}>{position.direction.toUpperCase()} {isFxSession ? `${position.size.toFixed(2)} lots` : position.size.toFixed(4)}</span>
                    <div className="btv-object-actions">
                      {(position.sl == null || position.tp == null) && (
                        <button type="button" onClick={() => setDefaultBrackets(position.positionId)}>+ SL/TP</button>
                      )}
                      <button type="button" onClick={() => handleManualClose(position.positionId)}>Close</button>
                    </div>
                  </div>
                ))}
              </div>
            </aside>
          )}

        </section>

        <aside className="btv-right-rail" aria-label="Chart panels">
          <button
            type="button"
            className="btv-rail-btn"
            onClick={handleExit}
            title={strategyMode ? 'Back to strategy results' : 'Back to session summary'}
          >
            <i className="fa-solid fa-arrow-left" /><span>Back</span>
          </button>
          {!strategyMode && (
            <>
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
            </>
          )}
          <div className="btv-rail-spacer" />
          <button type="button" className="btv-rail-btn" onClick={toggleFullscreen} title="Toggle fullscreen">
            <i className={`fa-solid ${isFullscreen ? 'fa-compress' : 'fa-expand'}`} /><span>{isFullscreen ? 'Exit' : 'Full'}</span>
          </button>
        </aside>
      </div>

      <footer className="btv-bottombar">
        {!strategyMode && (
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
              <span>{isFxSession ? 'Lots' : 'Qty'}</span>
              <div>
                <button type="button" onClick={() => adjustQuickQty(-0.01)} aria-label={isFxSession ? 'Decrease lot size' : 'Decrease quantity'}>−</button>
                <input
                  type="number" min="0.01" step="0.01" value={quickQty}
                  onChange={(e) => setQuickQty(e.target.value)}
                  aria-label={isFxSession ? 'Lot size' : 'Quantity'}
                />
                <button type="button" onClick={() => adjustQuickQty(0.01)} aria-label={isFxSession ? 'Increase lot size' : 'Increase quantity'}>+</button>
              </div>
            </label>
          </div>
        )}

        {strategyMode && (
          <div className="btv-strategy-bar">
            <div className="btv-strategy-legend" aria-label="Trade markers">
              <span className="entry">▲▼ Entry</span>
              <span className="tp">● TP</span>
              <span className="sl">● SL</span>
              <span className="rule">■ Rule</span>
            </div>
            <select
              className="btv-strategy-select"
              value={selectedStrategyTrade == null ? '' : String(selectedStrategyTrade)}
              onChange={(event) => {
                const value = event.target.value;
                if (value === '') {
                  setSelectedStrategyTrade(null);
                  resetZoom();
                } else {
                  setSelectedStrategyTrade(Number(value));
                }
              }}
              aria-label="Strategy trade"
              title="Select a strategy trade"
            >
              <option value="">All trades · {trades.length}</option>
              {trades.map((trade, index) => (
                <option key={index} value={index}>
                  #{index + 1} {trade.direction.toUpperCase()} · {fmtDate(new Date(trade.entryTime * 1000))} · {signed(trade.pnl)}
                </option>
              ))}
            </select>
          </div>
        )}

        {!strategyMode && (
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
        )}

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
          {!strategyMode && (
            <button
              type="button"
              className="btv-meta-btn"
              onClick={() => setSidePanel(sidePanel === 'objects' ? null : 'objects')}
              title="Open positions"
              aria-label="Open positions"
            >
              <i className="fa-solid fa-list-ul" />
            </button>
          )}
        </div>
      </footer>

      <div className={`bt-toast${toast ? ' visible' : ''}`} role="status">{toast || ''}</div>
    </div>
  );
}


// ═══════════════════════════════════════════════════════════════════════
function StrategyReplayLoader({ runId, initialTradeIndex, onBack }) {
  const [state, setState] = useState({ loading: true, error: null, run: null, candles: null, trades: [] });

  useEffect(() => {
    let cancelled = false;
    setState({ loading: true, error: null, run: null, candles: null, trades: [] });
    (async () => {
      try {
        const data = await api.get(`/api/backtest/strategy/${runId}`);
        if (!data?.run) throw new Error('Backtest run not found.');
        const run = data.run;
        if (run.status !== 'complete') throw new Error('This backtest run is not complete yet.');
        const runSettings = run.settings || {};
        const isFxRun = runSettings.assetClass === 'forex' || run.venue === 'oanda';
        const candles = await fetchReplayCandlesRange(
          run.symbol,
          run.timeframe,
          new Date(run.dateFrom).getTime(),
          new Date(run.dateTo).getTime(),
          isFxRun ? 'forex' : 'crypto',
        );
        if (!Array.isArray(candles) || candles.length < 2) {
          throw new Error('No historical candles were returned for this run.');
        }
        const trades = (run.trades || []).map((trade) => ({
          ...trade,
          direction: String(trade.direction || '').toLowerCase() === 'short' ? 'short' : 'long',
          entryTime: Math.floor(Number(trade.entryTime) / 1000),
          exitTime: Math.floor(Number(trade.exitTime) / 1000),
          entryPrice: Number(trade.entryPrice),
          exitPrice: Number(trade.exitPrice),
          size: Number(trade.size),
          sl: trade.sl == null ? null : Number(trade.sl),
          tp: trade.tp == null ? null : Number(trade.tp),
          pnl: Number(trade.pnl) || 0,
          rMultiple: trade.rMultiple == null ? null : Number(trade.rMultiple),
          closeReason: trade.closeReason || 'manual',
        }));
        if (cancelled) return;
        setState({ loading: false, error: null, run, candles, trades });
      } catch (err) {
        if (!cancelled) {
          setState({
            loading: false,
            error: err?.message || 'Could not load the strategy replay.',
            run: null,
            candles: null,
            trades: [],
          });
        }
      }
    })();
    return () => { cancelled = true; };
  }, [runId]);

  if (state.loading) {
    return (
      <div className="bt-loading-overlay" role="status">
        <div className="bt-loading-card">
          <i className="fa-solid fa-circle-notch fa-spin" />
          <div>
            <strong>Preparing strategy replay…</strong>
            <span>Loading the run's candles and preloading every trade</span>
          </div>
        </div>
      </div>
    );
  }

  if (state.error || !state.run) {
    return (
      <div className="bt-loading-overlay">
        <div className="bt-loading-card" style={{ flexDirection: 'column', textAlign: 'center' }}>
          <i className="fa-solid fa-triangle-exclamation" style={{ color: '#ff9fae' }} />
          <div>
            <strong>Could not open the strategy chart</strong>
            <span>{state.error || 'Backtest run not found.'}</span>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => onBack?.()}>Back to results</button>
        </div>
      </div>
    );
  }

  const { run, candles, trades } = state;
  const startBalance = Number(run.settings?.startBalance) > 0 ? Number(run.settings.startBalance) : 10000;
  const session = {
    _id: run._id,
    name: run.strategyName || 'Strategy replay',
    assetClass: run.settings?.assetClass || (run.venue === 'oanda' ? 'forex' : 'crypto'),
    venue: run.venue,
    symbol: run.symbol,
    timeframe: run.timeframe,
    startDate: run.dateFrom,
    startBalance,
    currentEquity: Number(run.stats?.endBalance) || startBalance,
    status: 'finished',
    viewFrom: null,
    viewTo: null,
    trades: [],
    openPositions: [],
  };
  const lastCandle = candles[candles.length - 1];
  const cursorTime = lastCandle ? barCloseSec(lastCandle, run.timeframe) : null;

  return (
    <ReplayScreen
      key={run._id}
      session={session}
      initialCandles={candles}
      initialRevealIndex={candles.length}
      initialCursorTime={cursorTime}
      initialTrades={trades}
      initialOpenPositions={[]}
      strategyMode
      initialTradeIndex={initialTradeIndex}
      onExit={() => onBack?.(run.strategyId)}
    />
  );
}

export default function Backtest() {
  return <BacktestContent />;
}

function BacktestContent() {
  const { alert: notify } = useConfirm();
  const [searchParams, setSearchParams] = useSearchParams();
  const viewMode = searchParams.get('mode');
  const initialStrategyId = searchParams.get('strategy') || '';
  const strategyRunId = searchParams.get('run') || '';
  const initialTradeIndex = searchParams.get('trade');
  const [mode, setMode] = useState('setup'); // 'setup' | 'session' | 'replay'
  const [sessionDetail, setSessionDetail] = useState(null);
  const [replayData, setReplayData] = useState(null); // { session, candles, initialRevealIndex, ... }
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState(null);
  const [openingId, setOpeningId] = useState(null);
  const [refreshingSummary, setRefreshingSummary] = useState(false);

  // Clicking a session card loads the session summary first. The chart is only
  // loaded (and candles fetched) after the explicit "Go to chart" action.
  const viewSession = useCallback(async (sessionId) => {
    setOpeningId(sessionId);
    try {
      const d = await api.get(`/api/backtest/${sessionId}`);
      if (!d.ok) throw new Error(d.error || 'Could not load session');
      setSessionDetail(d.session);
      setMode('session');
      window.scrollTo({ top: 0, behavior: 'auto' });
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
      const candles = await fetchReplayCandles(session.symbol, session.startDate, tf, session.assetClass);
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
      window.scrollTo({ top: 0, behavior: 'auto' });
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
      notify({ title: 'Could not open chart', message: e.message });
    }
  }, [openSession]);

  const backToLibrary = useCallback(() => {
    setSessionDetail(null);
    setMode('setup');
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  // Leaving the chart returns to the updated session summary, not the library.
  const handleExit = useCallback(async () => {
    const sessionId = replayData?.session?._id || sessionDetail?._id || null;
    setReplayData(null);
    window.scrollTo({ top: 0, behavior: 'auto' });
    if (!sessionId) {
      setMode('setup');
      return;
    }
    // Keep the summary frame mounted (no library flash) and cover it with the
    // loading card until the fresh numbers arrive — the old snapshot (pre-replay
    // balance, no new trades) used to be visible for a beat after leaving the chart.
    setMode('session');
    setRefreshingSummary(true);
    // Trade POSTs and the checkpoint PUT are fire-and-forget; give them a
    // moment to land before re-reading the summary.
    await new Promise((resolve) => setTimeout(resolve, 400));
    try {
      const d = await api.get(`/api/backtest/${sessionId}`);
      if (d.ok) setSessionDetail(d.session);
      setMode('session');
    } catch {
      setMode('setup');
    } finally {
      setRefreshingSummary(false);
    }
  }, [replayData, sessionDetail]);

  if (strategyRunId) {
    return (
      <StrategyReplayLoader
        runId={strategyRunId}
        initialTradeIndex={initialTradeIndex}
        onBack={(strategyId) => {
          const params = { mode: 'strategy' };
          if (strategyId) params.strategy = strategyId;
          setSearchParams(params);
        }}
      />
    );
  }

  if (viewMode === 'strategy') {
    return (
      <StrategyBacktest
        initialStrategyId={initialStrategyId}
        onManualReplay={() => setSearchParams({})}
      />
    );
  }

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
          onStrategyBacktest={() => setSearchParams({ mode: 'strategy' })}
        />
      )}

      {(openingId || refreshingSummary) && (
        <div className="bt-loading-overlay" role="status">
          <div className="bt-loading-card">
            <i className="fa-solid fa-circle-notch fa-spin" />
            <div>
              <strong>{refreshingSummary ? 'Updating session summary…' : mode === 'session' ? 'Loading chart…' : 'Loading session…'}</strong>
              <span>{refreshingSummary ? 'Applying your latest trades and balance' : mode === 'session' ? 'Fetching candles and restoring your replay position' : 'Getting your session summary'}</span>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
