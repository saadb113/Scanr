import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { api } from '../api/client';
import CoinIcon, { coinBase } from '../components/CoinIcon';
import { useConfirm } from '../components/ConfirmDialog';
import ModifyPositionModal from '../components/trading/ModifyPositionModal';
import { fetchBinanceKlines, fetchBinanceTicker24hr } from '../utils/bybit';
import '../components/trading/trading.css';

// Dashboard — design-v5/dashboard.html, wired to the live account APIs.
// Every value is real: balances from the exchange summary, positions/orders
// from the trading endpoints, watchlist from the user's saved list, and the
// equity curve / win rate / daily P&L from the closed-trade calendar.

const STABLE_COINS = new Set(['USDT', 'USDC', 'FDUSD', 'DAI', 'TUSD']);
const ALLOC_COLORS = ['var(--iris)', 'var(--info)', 'var(--mint)', 'var(--warn)', '#4B4F66'];

const num = (v) => Number(v) || 0;

// Shimmer placeholder used while the below-fold account data is still loading.
// It reuses the same .stat-skel shimmer as the hero stat cards.
function Skel({ w, h, r, className = '' }) {
  const style = {};
  if (w != null) style.width = w;
  if (h != null) style.height = h;
  if (r != null) style.borderRadius = r;
  return <span className={`stat-skel${className ? ` ${className}` : ''}`} style={style} aria-hidden="true" />;
}

function ccyPrefix(cur) {
  const code = String(cur || 'USD').toUpperCase();
  return code === 'USD' ? '$' : `${code} `;
}
function fmtMoney(n, dec = 2, cur = 'USD') {
  if (n == null || Number.isNaN(Number(n))) return '—';
  return `${ccyPrefix(cur)}${Number(n).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec })}`;
}
function fmtCompact(n, cur = 'USD') {
  if (n == null || Number.isNaN(Number(n))) return '—';
  const v = Number(n);
  const abs = Math.abs(v);
  const pfx = ccyPrefix(cur);
  if (abs >= 1e12) return `${pfx}${(v / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${pfx}${(v / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${pfx}${(v / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${pfx}${(v / 1e3).toFixed(1)}K`;
  return fmtMoney(v, 2, cur);
}
function fmtPct(n, dec = 2) {
  if (n == null || Number.isNaN(Number(n))) return '—';
  const v = Number(n);
  return `${v >= 0 ? '+' : ''}${v.toFixed(dec)}%`;
}
function fmtPrice(p) {
  if (p == null || Number.isNaN(Number(p))) return '—';
  const v = Number(p);
  if (v >= 1000) return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (v >= 1) return v.toFixed(2);
  if (v >= 0.01) return v.toFixed(4);
  return v.toPrecision(4);
}
// OANDA-style precision for FX pairs / metals: 3 decimals on JPY quotes, 5 on
// the rest (1.06855, not 1.07) so bid/ask, entry and mark stay meaningful.
function fxPriceDigits(symbol) {
  const s = String(symbol || '').toUpperCase();
  if (/_JPY$/.test(s)) return 3;
  if (/^XAU_/.test(s)) return 2;
  if (/^XAG_/.test(s)) return 3;
  return 5;
}
function isFxSymbol(symbol) {
  return /^(?:[A-Z]{3}_[A-Z]{3}|XAU_[A-Z]{3}|XAG_[A-Z]{3})$/.test(String(symbol || '').toUpperCase());
}
function fmtFxPrice(p, symbol) {
  if (p == null || Number.isNaN(Number(p))) return '—';
  return Number(p).toFixed(fxPriceDigits(symbol));
}
function fmtPnl(n, cur = 'USD') {
  const v = num(n);
  return `${v >= 0 ? '+' : '-'}${ccyPrefix(cur)}${Math.abs(v).toFixed(2)}`;
}

function Clock() {
  const [text, setText] = useState('');
  useEffect(() => {
    const tick = () => setText(new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);
  return <span className="num">{text}</span>;
}

const dayKey = (d) => {
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
};

// Real equity window: today's equity is walked backwards using the daily P&L
// calendar (AgentTrade closed P&L). Days without closed trades carry the same
// equity, so a quiet account shows a flat line rather than invented movement.
function buildEquityWindow(calendar, total, range, openPnl = 0) {
  const days = { '1D': 2, '7D': 7, '30D': 30, '1Y': 365 }[range] || 30;
  const pnls = [];
  const dates = [];
  let rangePnl = 0;
  const today = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    const p = Number(calendar?.[dayKey(d)]?.pnl) || 0;
    pnls.push(p);
    dates.push(d);
    rangePnl += p;
  }
  // Open positions are already reflected in the live balance, so place their
  // unrealised P&L on today's point. This makes the curve move as soon as a
  // trade is opened, not only after it closes.
  if (openPnl) {
    pnls[pnls.length - 1] += openPnl;
    rangePnl += openPnl;
  }
  let eq = total - rangePnl;
  const values = pnls.map((p) => { eq += p; return eq; });
  if (values.length < 2) return { values: [total, total], dates: [today, today], pnl: rangePnl };
  return { values, dates, pnl: rangePnl };
}

// Monotone cubic interpolation (Fritsch–Carlson). Unlike Catmull-Rom it never
// overshoots a segment, so a price turning down after a rise cannot first draw
// a small bump in the opposite direction.
function smoothPath(pts) {
  if (!pts.length) return '';
  if (pts.length === 1) return `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  const n = pts.length;
  const dx = [];
  const slope = [];
  for (let i = 0; i < n - 1; i++) {
    const deltaX = pts[i + 1][0] - pts[i][0] || 1;
    dx.push(deltaX);
    slope.push((pts[i + 1][1] - pts[i][1]) / deltaX);
  }
  const tangent = new Array(n).fill(0);
  tangent[0] = slope[0];
  tangent[n - 1] = slope[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (slope[i - 1] * slope[i] <= 0) {
      tangent[i] = 0;
    } else {
      const average = (slope[i - 1] + slope[i]) / 2;
      const limit = 3 * Math.min(Math.abs(slope[i - 1]), Math.abs(slope[i]));
      tangent[i] = Math.sign(average) * Math.min(Math.abs(average), limit);
    }
  }
  let d = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const c1x = pts[i][0] + dx[i] / 3;
    const c1y = pts[i][1] + (tangent[i] * dx[i]) / 3;
    const c2x = pts[i + 1][0] - dx[i] / 3;
    const c2y = pts[i + 1][1] - (tangent[i + 1] * dx[i]) / 3;
    d += `C${c1x.toFixed(1)} ${c1y.toFixed(1)},${c2x.toFixed(1)} ${c2y.toFixed(1)},${pts[i + 1][0].toFixed(1)} ${pts[i + 1][1].toFixed(1)}`;
  }
  return d;
}

function EquityCurve({ values, dates = [], range = '30D', benchmark = null, benchmarkLoading = false, currency = 'USD' }) {
  const [hoverIndex, setHoverIndex] = useState(null);
  const width = 820;
  const height = 236;
  const n = Math.max(2, values.length);
  const hasBench = Array.isArray(benchmark) && benchmark.length === values.length;
  const seriesAll = hasBench ? [...values, ...benchmark] : values;
  const min = Math.min(...seriesAll);
  const max = Math.max(...seriesAll);
  const pad = (max - min) * 0.1 || Math.max(1, max * 0.002);
  const lo = min - pad;
  const hi = max + pad;
  const x = (i) => (i / (n - 1)) * width;
  const y = (v) => 8 + (1 - (v - lo) / (hi - lo)) * (height - 20);
  const pts = values.map((v, i) => [x(i), y(v)]);
  const line = smoothPath(pts);
  const benchPts = hasBench ? benchmark.map((v, i) => [x(i), y(v)]) : null;
  const benchLine = benchPts ? smoothPath(benchPts) : '';
  const area = `${line}L${width} ${height}L0 ${height}Z`;
  const activePoint = hoverIndex != null ? pts[hoverIndex] : null;
  const activeDate = hoverIndex != null ? dates[hoverIndex] : null;
  const activeValue = hoverIndex != null ? values[hoverIndex] : null;
  const activeBench = hoverIndex != null && hasBench ? benchmark[hoverIndex] : null;
  const prevValue = hoverIndex != null && hoverIndex > 0 ? values[hoverIndex - 1] : null;
  const dayChange = activeValue != null && prevValue != null ? activeValue - prevValue : null;
  const dayChangePct = dayChange != null && prevValue ? (dayChange / prevValue) * 100 : null;
  const benchReturnPct = activeBench != null && benchmark?.length ? ((activeBench / benchmark[0]) - 1) * 100 : null;

  const tickIndexes = [...new Set([0, Math.round((n - 1) / 3), Math.round(((n - 1) * 2) / 3), n - 1])];
  const tickLabel = (date) => {
    if (!date) return '';
    if (range === '1Y') return date.toLocaleDateString('en-US', { month: 'short' });
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  };

  function handleMove(event) {
    const box = event.currentTarget.getBoundingClientRect();
    if (!box.width) return;
    const ratio = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
    setHoverIndex(Math.round(ratio * (n - 1)));
  }

  return (
    <div className="chart-frame-v5">
      <div className="equity-chart-col">
        <div className="chart-v5 equity-chart-hover" onMouseMove={handleMove} onMouseLeave={() => setHoverIndex(null)}>
          <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
            <defs>
              <linearGradient id="equityFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--iris)" stopOpacity=".34" />
                <stop offset="62%" stopColor="var(--iris)" stopOpacity=".06" />
                <stop offset="100%" stopColor="var(--iris)" stopOpacity="0" />
              </linearGradient>
              <linearGradient id="equityStroke" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="var(--iris)" />
                <stop offset="55%" stopColor="var(--info)" />
                <stop offset="100%" stopColor="var(--cyan)" />
              </linearGradient>
            </defs>
            {[0.25, 0.5, 0.75].map((f) => (
              <line key={f} className="chart-grid-line" x1="0" y1={8 + f * (height - 20)} x2={width} y2={8 + f * (height - 20)} />
            ))}
            <path d={area} fill="url(#equityFill)" />
            {hasBench && (
              <path d={benchLine} fill="none" stroke="var(--text-tertiary)" strokeWidth="1.6" strokeDasharray="5 4" strokeOpacity=".8" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
            )}
            <path d={line} fill="none" stroke="url(#equityStroke)" strokeWidth="2.2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
            {activePoint && (
              <>
                <line className="equity-crosshair" x1={activePoint[0]} y1="0" x2={activePoint[0]} y2={height} />
                <circle cx={activePoint[0]} cy={activePoint[1]} r="5" fill="var(--cyan)" opacity=".2" />
                <circle cx={activePoint[0]} cy={activePoint[1]} r="2.8" fill="var(--cyan)" stroke="#fff" strokeWidth="1.2" />
              </>
            )}
          </svg>
          {activePoint && (
            <div
              className="equity-tooltip"
              style={{
                left: `${Math.min(70, Math.max(30, (activePoint[0] / width) * 100))}%`,
                top: `${(activePoint[1] / height) * 100}%`,
              }}
            >
              <strong>Equity {fmtMoney(activeValue, 2, currency)}</strong>
              <span>{activeDate ? activeDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: range === '1Y' ? 'numeric' : undefined }) : ''}{dayChange != null ? ` · ${fmtPnl(dayChange)}${dayChangePct != null ? ` (${fmtPct(dayChangePct)})` : ''}` : ''}</span>
              {hasBench && (
                <span className="equity-tip-bench">BTC buy &amp; hold {fmtMoney(activeBench, 2, currency)}{benchReturnPct != null ? ` · ${fmtPct(benchReturnPct)}` : ''}</span>
              )}
            </div>
          )}
        </div>
        <div className="equity-xaxis" aria-hidden="true">
          {tickIndexes.map((index, i) => (
            <span key={index} style={{ textAlign: i === 0 ? 'left' : i === tickIndexes.length - 1 ? 'right' : 'center' }}>
              {tickLabel(dates[index])}
            </span>
          ))}
        </div>
      </div>
      <div className="axis-y-v5" aria-hidden="true">
        <span>{fmtCompact(hi, currency)}</span>
        <span>{fmtCompact((hi + lo) / 2, currency)}</span>
        <span>{fmtCompact(lo, currency)}</span>
      </div>
    </div>
  );
}

// Decorative previews used when an account has nothing to show yet. They are
// clearly marked "Preview" and never present invented figures as real data.
function PreviewBalance({ fx = false }) {
  return (
    <div className="preview-card" aria-hidden="true">
      <div className="preview-head">
        <span>Total balance</span>
        <span className="preview-badge">Preview</span>
      </div>
      <div className="preview-value">$50,304.19 <small>USD</small></div>
      <div className="preview-delta up">+2,667.74 in last 30 days</div>
      <div className="preview-chart-wrap">
        <svg className="preview-chart" viewBox="0 0 320 72" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id="previewFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--iris)" stopOpacity=".34" />
              <stop offset="62%" stopColor="var(--iris)" stopOpacity=".06" />
              <stop offset="100%" stopColor="var(--iris)" stopOpacity="0" />
            </linearGradient>
            <linearGradient id="previewStroke" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="var(--iris)" />
              <stop offset="55%" stopColor="var(--info)" />
              <stop offset="100%" stopColor="var(--cyan)" />
            </linearGradient>
          </defs>
          {[0.25, 0.5, 0.75].map((f) => (
            <line key={f} className="chart-grid-line" x1="0" y1={4 + f * 62} x2="320" y2={4 + f * 62} />
          ))}
          <path d="M0 68 C18 67 30 63 44 64 S68 61 86 58 S112 55 132 51 S160 46 180 41 S208 34 228 28 S256 22 276 16 S302 10 320 6 L320 72 L0 72 Z" fill="url(#previewFill)" />
          <path d="M0 68 C18 67 30 63 44 64 S68 61 86 58 S112 55 132 51 S160 46 180 41 S208 34 228 28 S256 22 276 16 S302 10 320 6" fill="none" stroke="url(#previewStroke)" strokeWidth="2.2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          <circle cx="320" cy="6" r="3.2" fill="var(--cyan)" />
        </svg>
        <div className="preview-axis" aria-hidden="true"><span>5</span><span>4</span><span>3</span></div>
      </div>
      <div className="preview-rows">
        {fx ? (
          <>
            <div><span className="pr-ico">€</span><span>EUR/USD</span><span>1.0669</span><span>1.07</span><span className="up">+0.42%</span></div>
            <div><span className="pr-ico btc">Au</span><span>XAU/USD</span><span>3,677.90</span><span>$3,677.90</span><span className="up">+0.87%</span></div>
          </>
        ) : (
          <>
            <div><span className="pr-ico">₮</span><span>USDT</span><span>10,348.28</span><span>$10,348.28</span><span className="up">+2.54%</span></div>
            <div><span className="pr-ico btc">₿</span><span>BTC</span><span>0.0762</span><span>$7,969.82</span><span className="up">+1.57%</span></div>
          </>
        )}
      </div>
    </div>
  );
}

function PreviewPositions({ fx = false }) {
  return (
    <div className="preview-card preview-pos" aria-hidden="true">
      <div className="preview-head">
        <span>Open positions</span>
        <span className="preview-badge">Preview</span>
      </div>
      <div className="preview-pos-head"><span>Market</span><span>Side</span><span>Size</span><span>Unrealised</span></div>
      {(fx ? [
        { sym: 'EUR_USD', label: 'EUR/USD', side: 'LONG', size: '10,000', pnl: '+$124.80', up: true },
        { sym: 'GBP_USD', label: 'GBP/USD', side: 'SHORT', size: '5,000', pnl: '-$42.15', up: false },
        { sym: 'XAU_USD', label: 'XAU/USD', side: 'LONG', size: '25', pnl: '+$88.40', up: true },
      ] : [
        { sym: 'BTCUSDT', label: 'BTC', side: 'LONG', size: '0.042', pnl: '+$124.80', up: true },
        { sym: 'ETHUSDT', label: 'ETH', side: 'SHORT', size: '1.25', pnl: '-$42.15', up: false },
        { sym: 'SOLUSDT', label: 'SOL', side: 'LONG', size: '18.4', pnl: '+$88.40', up: true },
      ]).map((row) => (
        <div className="preview-pos-row" key={row.sym}>
          <span className="pr-sym"><CoinIcon symbol={row.sym} size={22} />{row.label}</span>
          <span className={`pr-side ${row.up ? 'long' : 'short'}`}>{row.side}</span>
          <span className="num">{row.size}</span>
          <span className={`num ${row.up ? 'up' : 'down'}`}>{row.pnl}</span>
        </div>
      ))}
    </div>
  );
}

function EmptySplit({ icon, title, text, cta, to, preview, compact }) {
  return (
    <div className={`empty-split${compact ? ' compact' : ''}`}>
      <div className="empty-copy">
        <span className="empty-ic"><i className={`fa-solid ${icon}`} /></span>
        <strong>{title}</strong>
        <p>{text}</p>
        {cta && <Link className="btn btn-sm btn-primary" to={to}>{cta}<i className="fa-solid fa-arrow-right" /></Link>}
      </div>
      <div className="empty-visual">{preview}</div>
    </div>
  );
}

function AllocationDonut({ rows, total, currency = 'USD' }) {
  const palette = ALLOC_COLORS;
  const r = 62;
  const c = 2 * Math.PI * r;
  let offset = 0;
  return (
    <div className="donut-wrap">
      <svg viewBox="0 0 168 168" width="168" height="168" aria-hidden="true">
        <circle cx="84" cy="84" r={r} fill="none" stroke="rgba(255,255,255,.07)" strokeWidth="13" />
        {rows.map((row, i) => {
          const len = Math.max(0, (row.pct / 100) * c - 3);
          const seg = (
            <circle
              key={row.name}
              cx="84" cy="84" r={r}
              fill="none"
              stroke={palette[i % palette.length]}
              strokeWidth="13"
              strokeLinecap="round"
              strokeDasharray={`${len} ${c}`}
              strokeDashoffset={-offset}
            />
          );
          offset += (row.pct / 100) * c;
          return seg;
        })}
      </svg>
      <div className="donut-center">
        <div className="k">Total</div>
        <div className="v num">{fmtCompact(total, currency)}</div>
        <div className="s">{String(currency || 'USD').toUpperCase()}</div>
      </div>
    </div>
  );
}

function DashboardDetailsInner() {
  const { user, activeMode } = useAuth();
  const navigate = useNavigate();
  const { confirm } = useConfirm();
  const isForex = activeMode === 'forex';
  const [activeAccountId, setActiveAccountId] = useState('');
  const [summary, setSummary] = useState(null);
  const [summaryError, setSummaryError] = useState('');
  const [summaryReady, setSummaryReady] = useState(false);
  const [futures, setFutures] = useState(null);
  const [orders, setOrders] = useState(null);
  const [binance, setBinance] = useState(null);
  const [binanceAssets, setBinanceAssets] = useState(null);
  const [binancePositions, setBinancePositions] = useState(null);
  const [binanceOrders, setBinanceOrders] = useState(null);
  const [oanda, setOanda] = useState(null);
  const [oandaAccount, setOandaAccount] = useState(null);
  const [oandaPositions, setOandaPositions] = useState(null);
  const [oandaOrders, setOandaOrders] = useState(null);
  const [fxTickers, setFxTickers] = useState([]);
  const [strategies, setStrategies] = useState([]);
  const [strategiesReady, setStrategiesReady] = useState(false);
  const [performance, setPerformance] = useState({ bot: {}, backtest: {} });
  const [performanceReady, setPerformanceReady] = useState(false);
  const [perfMode, setPerfMode] = useState('bot');
  const [allocMarket, setAllocMarket] = useState('all');
  const [calendar, setCalendar] = useState({});
  const [calendarReady, setCalendarReady] = useState(false);
  const [range, setRange] = useState('30D');
  const [compareBtc, setCompareBtc] = useState(false);
  const [btcBench, setBtcBench] = useState(null); // null = loading, { ok, values? }
  const [coinMode, setCoinMode] = useState('gainers');
  const [topCoins, setTopCoins] = useState([]);
  const [posPage, setPosPage] = useState(1);
  const [posView, setPosView] = useState('open');
  const [historyPage, setHistoryPage] = useState(1);
  const [botTrades, setBotTrades] = useState([]);
  const [exchangeTrades, setExchangeTrades] = useState([]);
  const [exchangeDaily, setExchangeDaily] = useState({});
  const [historyLoading, setHistoryLoading] = useState(false);
  const [positionMenu, setPositionMenu] = useState(null);
  const [editingPosition, setEditingPosition] = useState(null);
  const [closingPositions, setClosingPositions] = useState(false);
  const [positionMsg, setPositionMsg] = useState(null);
  // Account boot state: false until the active mode's account/store lookup has
  // finished, so nothing-looking-like "No account connected" flashes first.
  const [binanceReady, setBinanceReady] = useState(false);
  const [oandaReady, setOandaReady] = useState(false);
  // Key of the exchange-history snapshot currently loaded. Compared with the
  // active venue key so a stale snapshot is never treated as ready after a
  // mode/account switch (no empty-curve flash before the first history load).
  const [exchangeReadyKey, setExchangeReadyKey] = useState('');

  const loadSummary = useCallback(async () => {
    try {
      const d = await api.get('/api/dashboard/summary');
      setSummary(d);
      setSummaryError('');
    } catch (e) {
      setSummaryError(e.message);
    } finally {
      setSummaryReady(true);
    }
  }, []);
  const loadFutures = useCallback(async () => {
    try { setFutures(await api.get('/api/dashboard/futures-positions')); } catch { setFutures({ positions: [] }); }
  }, []);
  const loadOrders = useCallback(async () => {
    try { setOrders(await api.get('/api/dashboard/orders')); } catch { setOrders({ orders: [] }); }
  }, []);
  const loadStrategies = useCallback(async () => {
    try {
      const d = await api.get('/api/strategy');
      const list = Array.isArray(d) ? d : (d?.strategies || []);
      setStrategies(list.filter((s) => (s.assetClass === 'forex') === isForex));
    } catch { /* empty */ }
    finally { setStrategiesReady(true); }
  }, [isForex]);
  const loadPerformance = useCallback(async () => {
    try {
      const d = await api.get('/api/strategy/performance');
      setPerformance({ bot: d?.bot || {}, backtest: d?.backtest || {} });
    } catch { /* keep the last snapshot */ }
    finally { setPerformanceReady(true); }
  }, []);
  const loadCalendar = useCallback(async () => {
    try {
      const d = await api.get('/api/pnl-calendar');
      setCalendar(d?.data || {});
    } catch { setCalendar({}); }
    finally { setCalendarReady(true); }
  }, []);
  // Binance is a first-class connection: when it is linked, the dashboard
  // reads its real equity, assets, positions and orders directly.
  const loadBinance = useCallback(async (attempt = 0) => {
    try {
      const ctx = await api.get('/api/trading-accounts?mode=crypto');
      setActiveAccountId(ctx?.active || '');
      const active = (ctx?.accounts || []).find((account) => account.id === ctx.active);
      if (!ctx?.accounts?.length) { setBinance({ connected: false }); setBinanceReady(true); return; }
      const isDemoAcct = active?.kind === 'demo';
      if (isDemoAcct) setBinance({ connected: true, demo: true });
      else {
        const store = await api.get('/api/binance-store');
        if (!store?.connected) { setBinance({ connected: false }); setBinanceReady(true); return; }
        setBinance({ connected: true });
      }
      const base = isDemoAcct ? '/api/demo/terminal' : '/api/binance/terminal';
      const [assets, pos, ord] = await Promise.all([
        api.get(`${base}/assets${isDemoAcct ? '?market=futures' : ''}`).catch(() => null),
        api.get(`${base}/positions${isDemoAcct ? '?assetClass=crypto' : ''}`).catch(() => null),
        api.get(`${base}/orders${isDemoAcct ? '?assetClass=crypto' : ''}`).catch(() => null),
      ]);
      // Keep the last good account snapshot if one endpoint blips; a first
      // load retries briefly instead of showing a zeroed account.
      if (assets) setBinanceAssets(assets);
      if (pos) setBinancePositions(pos.positions || []);
      if (ord) setBinanceOrders(ord.orders || []);
      if (!assets && attempt < 2) setTimeout(() => loadBinance(attempt + 1), 1400);
      else setBinanceReady(true);
    } catch {
      if (attempt < 2) setTimeout(() => loadBinance(attempt + 1), 1400);
      else {
        setBinance((prev) => (prev?.connected ? prev : { connected: false }));
        setBinanceReady(true);
      }
    }
  }, []);

  // Forex mode reads the user's OANDA account (or the active Scanr demo
  // account): account currency summary, units-based positions and orders.
  const loadOanda = useCallback(async (attempt = 0) => {
    try {
      const ctx = await api.get('/api/trading-accounts?mode=forex');
      setActiveAccountId(ctx?.active || '');
      const active = (ctx?.accounts || []).find((account) => account.id === ctx.active);
      if (!ctx?.accounts?.length) { setOanda({ connected: false }); setOandaReady(true); return; }
      const isDemoAcct = active?.kind === 'demo';
      if (isDemoAcct) setOanda({ connected: true, demo: true });
      else {
        const store = await api.get('/api/oanda-store');
        if (!store?.connected) { setOanda({ connected: false }); setOandaReady(true); return; }
        setOanda({ connected: true });
      }
      const base = isDemoAcct ? '/api/demo/terminal' : '/api/oanda/terminal';
      const [acct, pos, ord] = await Promise.all([
        api.get(`${base}/account`).catch(() => null),
        api.get(`${base}/positions${isDemoAcct ? '?assetClass=forex' : ''}`).catch(() => null),
        api.get(`${base}/orders${isDemoAcct ? '?assetClass=forex' : ''}`).catch(() => null),
      ]);
      if (acct?.account) setOandaAccount(acct.account);
      if (pos) setOandaPositions(pos.positions || []);
      if (ord) setOandaOrders(ord.orders || []);
      if (!acct && attempt < 2) setTimeout(() => loadOanda(attempt + 1), 1400);
      else setOandaReady(true);
    } catch {
      if (attempt < 2) setTimeout(() => loadOanda(attempt + 1), 1400);
      else {
        setOanda((prev) => (prev?.connected ? prev : { connected: false }));
        setOandaReady(true);
      }
    }
  }, []);

  const refreshPositions = useCallback(async () => {
    await Promise.allSettled([loadSummary(), loadFutures(), loadOrders(), loadBinance(), loadOanda()]);
  }, [loadSummary, loadFutures, loadOrders, loadBinance, loadOanda]);

  useEffect(() => {
    // Reset venue-scoped state when the mode changes.
    setExchangeTrades([]);
    setExchangeDaily({});
    setOandaPositions(null);
    setOandaAccount(null);
    setOandaOrders(null);
    setBinancePositions(null);
    setBinanceAssets(null);
    setBinanceOrders(null);
    loadSummary(); loadFutures(); loadOrders(); loadStrategies(); loadPerformance(); loadCalendar();
    if (isForex) loadOanda(); else loadBinance();
    // Summary/futures/orders are legacy Bybit-only data; load once for shape.
    // Below-fold venue data refreshes slower than the hero cards to avoid
    // hitting the exchange twice from two mounted dashboard sections.
    const b = setInterval(loadCalendar, 60000);
    const c = setInterval(isForex ? loadOanda : loadBinance, 60000);
    const d = setInterval(loadPerformance, 60000);
    return () => { clearInterval(b); clearInterval(c); clearInterval(d); };
  }, [isForex, loadSummary, loadFutures, loadOrders, loadStrategies, loadPerformance, loadCalendar, loadOanda, loadBinance]);

  // Manual venue terminal trades + daily P&L, used by the history tab and
  // the equity curve. Loaded once, then refreshed every five minutes.
  useEffect(() => {
    const oandaConnected = isForex && Boolean(oanda?.connected);
    const binanceConnected = !isForex && Boolean(binance?.connected);
    const key = oandaConnected
      ? `forex:${oanda?.demo ? 'demo' : 'live'}`
      : (binanceConnected ? `crypto:${binance?.demo ? 'demo' : 'live'}` : '');
    if (!key) { setExchangeReadyKey(''); return undefined; }
    setExchangeReadyKey('');
    let cancelled = false;
    let timer = null;
    const demoActive = isForex ? Boolean(oanda?.demo) : Boolean(binance?.demo);
    const endpoint = demoActive
      ? `/api/demo/terminal/history?days=90&assetClass=${isForex ? 'forex' : 'crypto'}`
      : (oandaConnected ? '/api/oanda/terminal/history?days=90' : '/api/binance/terminal/history?days=90');
    const load = () => {
      api.get(endpoint)
        .then((data) => {
          if (cancelled || !data?.ok) return;
          setExchangeTrades(data.trades || []);
          setExchangeDaily(data.daily || {});
        })
        .catch(() => { /* keep the previous snapshot */ })
        .finally(() => { if (!cancelled) setExchangeReadyKey(key); });
    };
    load();
    // Trade history is slow (exchange income + fills); refresh every 5 minutes.
    timer = setInterval(load, 300000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [binance?.connected, binance?.demo, oanda?.connected, oanda?.demo, isForex]);

  // Top movers for the Coins panel. Public Binance futures ticker, filtered to
  // liquid USDT perpetuals so tiny symbols do not dominate the list. In forex
  // mode this panel shows live OANDA pair prices instead.
  useEffect(() => {
    if (isForex) return undefined;
    let cancelled = false;
    let timer = null;
    const loadCoins = async () => {
      try {
        const res = await fetch('https://fapi.binance.com/fapi/v1/ticker/24hr');
        if (!res.ok) return;
        const rows = await res.json();
        if (cancelled || !Array.isArray(rows)) return;
        const list = rows
          .filter((row) => /USDT$/.test(row.symbol))
          .filter((row) => !/(UP|DOWN|BULL|BEAR)USDT$/.test(row.symbol))
          .map((row) => ({
            symbol: row.symbol,
            price: num(row.lastPrice),
            change: num(row.priceChangePercent),
            volume: num(row.quoteVolume),
          }))
          .filter((row) => row.price > 0 && row.volume > 5_000_000);
        if (!cancelled) setTopCoins(list);
      } catch { /* keep the last good list */ }
    };
    loadCoins();
    timer = setInterval(loadCoins, 60000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [isForex]);

  useEffect(() => {
    // Free forex feed: live FX prices show in forex mode whether or not an
    // OANDA trading account is connected.
    if (!isForex) { setFxTickers([]); return undefined; }
    let cancelled = false;
    const loadFx = () => {
      const symbols = ['EUR_USD', 'GBP_USD', 'USD_JPY', 'AUD_USD', 'USD_CAD', 'USD_CHF', 'NZD_USD', 'EUR_GBP', 'EUR_JPY', 'GBP_JPY', 'EUR_CHF', 'XAU_USD', 'XAG_USD'];
      api.get(`/api/market/tickers?symbols=${symbols.join(',')}`)
        .then((d) => { if (!cancelled && Array.isArray(d?.tickers)) setFxTickers(d.tickers); })
        .catch(() => { /* keep previous prices */ });
    };
    loadFx();
    const timer = setInterval(() => { if (document.visibilityState !== 'hidden') loadFx(); }, 15000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [isForex]);

  const coinsShown = useMemo(() => {
    if (isForex) return fxTickers.slice(0, 12);
    const sorted = [...topCoins].sort((a, b) => (coinMode === 'gainers' ? b.change - a.change : a.change - b.change));
    return sorted.slice(0, 10);
  }, [topCoins, coinMode, isForex, fxTickers]);

  // Trade history for the positions card. BotTrade holds the strategy/agent
  // executions (open and closed) and is already exposed by the strategy API.
  useEffect(() => {
    if (posView !== 'history') return undefined;
    let cancelled = false;
    setHistoryLoading(true);
    api.get('/api/strategy/bot/trades')
      .then((data) => { if (!cancelled) setBotTrades(data?.trades || []); })
      .catch(() => { if (!cancelled) setBotTrades([]); })
      .finally(() => { if (!cancelled) setHistoryLoading(false); });
    return () => { cancelled = true; };
  }, [posView]);

  const name = user?.displayName || user?.firstName || user?.name || 'Trader';
  const binanceConnected = !isForex && Boolean(binance?.connected);
  const oandaConnected = isForex && Boolean(oanda?.connected);
  const isDemo = isForex ? Boolean(oanda?.demo) : Boolean(binance?.demo);
  const balance = summary?.balance;
  const bybitConnected = !isForex && Boolean(balance?.connected);
  const connected = oandaConnected || binanceConnected || bybitConnected;
  const exchangeName = isDemo ? 'Scanr Demo' : oandaConnected ? 'OANDA Live' : binanceConnected ? 'Binance Live' : bybitConnected ? 'Bybit' : '';
  // Don't paint any "no account / no equity history" state until the account
  // lookup, calendar and venue history for this mode have all settled.
  const accountBooting = isForex ? !oandaReady : (!binanceReady || !summaryReady);
  const exchangeKey = oandaConnected
    ? `forex:${oanda?.demo ? 'demo' : 'live'}`
    : (binanceConnected ? `crypto:${binance?.demo ? 'demo' : 'live'}` : '');
  const exchangeReady = !exchangeKey || exchangeReadyKey === exchangeKey;
  const portfolioBooting = accountBooting || !calendarReady || (Boolean(exchangeKey) && !exchangeReady);
  const historyWaiting = accountBooting || historyLoading || (Boolean(exchangeKey) && !exchangeReady);
  const strategiesLoading = !strategiesReady || !performanceReady;
  const positions = oandaConnected ? (oandaPositions || []) : (binanceConnected ? (binancePositions || []) : (futures?.positions || []));
  const ccy = oandaConnected ? String(oandaAccount?.currency || 'USD').toUpperCase() : 'USD';
  const fmtAcctMoney = (n, dec = 2) => fmtMoney(n, dec, ccy);
  const fmtAcctCompact = (n) => fmtCompact(n, ccy);
  const fmtAcctPnl = (n) => fmtPnl(n, ccy);

  function openPositionMenu(event, position) {
    event.preventDefault();
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    const menuWidth = 190;
    const menuHeight = 132;
    const left = Math.max(8, Math.min(window.innerWidth - menuWidth - 8, rect.right - menuWidth));
    const top = Math.min(window.innerHeight - menuHeight - 8, rect.bottom + 6);
    setPositionMenu({
      key: `${position.symbol}-${position.side}`,
      position,
      top,
      left,
    });
  }

  async function closeOnePosition(position) {
    if (!position || closingPositions) return;
    const ok = await confirm({
      title: `Close ${position.symbol}?`,
      message: `Send a market close for your ${position.symbol} position? This executes immediately and cannot be undone.`,
      confirmLabel: 'Close position',
      tone: 'danger',
    });
    if (!ok) return;
    setClosingPositions(true);
    setPositionMsg(null);
    try {
      // DASH-02: identify the exact leg, quantity and active account; the server
      // resolves the account and rejects a stale/mismatched accountId.
      const closeQty = Math.abs(num(position.size ?? position.qty ?? position.units ?? position.amount));
      const result = await api.post('/api/dashboard/close-position', {
        symbol: position.symbol,
        side: position.side,
        quantity: closeQty,
        accountId: activeAccountId || undefined,
        exchange: isDemo ? 'demo' : oandaConnected ? 'oanda' : binanceConnected ? 'binance' : 'bybit',
        venue: isDemo ? 'demo' : oandaConnected ? 'oanda' : undefined,
        assetClass: isDemo ? (oandaConnected ? 'forex' : 'crypto') : oandaConnected ? 'forex' : undefined,
      });
      if (result?.ok === false) throw new Error(result?.error || 'Close failed');
      setPositionMsg({ tone: 'ok', text: `${position.symbol} close order sent` });
      await refreshPositions();
    } catch (error) {
      setPositionMsg({ tone: 'bad', text: error.message || 'Close failed' });
    } finally {
      setClosingPositions(false);
    }
  }

  async function closeAllPositions() {
    if (!positions.length || closingPositions) return;
    const ok = await confirm({
      title: `Close all ${positions.length} position${positions.length === 1 ? '' : 's'}?`,
      message: 'Market close orders are sent for every open position at the current price. This cannot be undone.',
      confirmLabel: 'Close all',
      tone: 'danger',
    });
    if (!ok) return;
    setClosingPositions(true);
    setPositionMsg(null);
    // DASH-15: one server-side close-all over fresh positions with an exact
    // per-position report — no client loop over a stale snapshot.
    try {
      const result = await api.post('/api/dashboard/close-all', {
        accountId: activeAccountId || undefined,
        venue: isDemo ? 'demo' : oandaConnected ? 'oanda' : undefined,
        assetClass: isDemo ? (oandaConnected ? 'forex' : 'crypto') : oandaConnected ? 'forex' : undefined,
      });
      const rows = Array.isArray(result?.results) ? result.results : [];
      const problems = rows
        .filter((r) => r.status === 'failed' || r.status === 'partial')
        .map((r) => `${r.symbol} ${r.side}: ${r.error || r.status}`);
      const closed = result?.closed ?? rows.filter((r) => r.status === 'closed').length;
      const botNote = result?.skippedBotPositions
        ? ` ${result.skippedBotPositions} bot position${result.skippedBotPositions === 1 ? '' : 's'} left open (manual close-all does not close bot positions).`
        : '';
      if (problems.length) {
        setPositionMsg({ tone: 'bad', text: `Closed ${closed} of ${rows.length}. ${problems.join(' · ')}${botNote}` });
      } else if (result?.ok === false && !rows.length) {
        throw new Error(result?.error || 'Close-all failed');
      } else {
        setPositionMsg({ tone: 'ok', text: `Closed ${closed} position${closed === 1 ? '' : 's'}.${botNote}` });
      }
    } catch (error) {
      setPositionMsg({ tone: 'bad', text: error.message || 'Close-all failed' });
    } finally {
      setClosingPositions(false);
    }
    await refreshPositions();
  }

  useEffect(() => {
    if (!positionMenu) return undefined;
    const close = () => setPositionMenu(null);
    document.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [positionMenu]);

  const openPnl = useMemo(
    () => positions.reduce((sum, p) => sum + num(p.unrealisedPnl), 0),
    [positions],
  );
  const orderCount = oandaConnected ? (oandaOrders?.length || 0) : binanceConnected ? (binanceOrders?.length || 0) : (orders?.orders?.length || 0);
  const coins = oandaConnected
    ? (oandaAccount ? [{ coin: ccy, usdValue: num(oandaAccount.equity ?? oandaAccount.balance), walletBalance: num(oandaAccount.balance), markets: [] }] : [])
    : (binanceConnected ? (binanceAssets?.coins || []) : (balance?.coins || []));
  const totalPosPages = Math.max(1, Math.ceil(positions.length / 10));
  const posPageSafe = Math.min(posPage, totalPosPages);
  const pagePositions = positions.slice((posPageSafe - 1) * 10, posPageSafe * 10);
  // History starts with the live exchange positions (they are trades too), then
  // adds recorded strategy executions.
  const historyTrades = useMemo(() => {
    const openRows = positions.map((p) => ({
      ...p,
      status: 'open',
      size: p.size,
      price: p.avgPrice,
      pnl: p.unrealisedPnl,
      stamp: null,
    }));
    const exchangeRows = exchangeTrades.map((t) => ({
      ...t,
      status: 'closed',
      size: t.qty,
      price: t.price,
      pnl: t.pnl,
      stamp: t.time,
    }));
    const botRows = botTrades
      .filter((t) => !isForex || t.assetClass === 'forex' || t.exchange === 'oanda' || String(t.symbol || '').includes('_'))
      .map((t) => ({
        ...t,
        size: t.quantity,
        price: t.exitPrice || t.entryPrice,
        pnl: t.pnl,
        stamp: t.closedAt || t.openedAt,
      }));
    return [...openRows, ...exchangeRows, ...botRows]
      .sort((a, b) => (Number(b.stamp) || 0) - (Number(a.stamp) || 0));
  }, [positions, exchangeTrades, botTrades, isForex]);

  const totalHistoryPages = Math.max(1, Math.ceil(historyTrades.length / 10));
  const historyPageSafe = Math.min(historyPage, totalHistoryPages);
  const pageHistory = historyTrades.slice((historyPageSafe - 1) * 10, historyPageSafe * 10);

  useEffect(() => {
    if (posView === 'history') setHistoryPage(1);
    else setPosPage(1);
  }, [posView]);

  // Binance returns spot + futures balances together. The hero total stays
  // combined; the allocation card can switch between All / Spot / Futures.
  // Futures USDC/BTC can be shown by the wallet but are not part of Binance's
  // futures margin total, so fall back to the counted collateral (USDT) when
  // the asset values exceed the official equity.
  const total = oandaConnected ? num(oandaAccount?.equity) : binanceConnected ? num(binanceAssets?.equity) : num(balance?.total);
  const available = oandaConnected ? num(oandaAccount?.marginAvailable) : binanceConnected ? num(binanceAssets?.available) : num(balance?.available);

  const futuresRawCoins = binanceAssets?.futures?.coins || [];
  const futuresRawSum = futuresRawCoins.reduce((sum, coin) => sum + num(coin.usdValue), 0);
  const futuresEquity = num(binanceAssets?.futures?.equity);
  const futuresAllocCoins = futuresRawCoins.length && futuresRawSum > futuresEquity * 1.05
    ? futuresRawCoins.filter((coin) => coin.coin === 'USDT')
    : futuresRawCoins;
  const futuresExtraCoins = futuresRawCoins.filter((coin) => (
    num(coin.usdValue) > 0 && !futuresAllocCoins.some((kept) => kept.coin === coin.coin)
  ));

  const mergedAllocCoins = (() => {
    if (!binanceConnected) return coins || [];
    // Scanr Demo reports the same single USD wallet in both its spot and
    // futures buckets; merging them would double the allocation total.
    if (isDemo) return coins || [];
    const merged = new Map();
    for (const [market, list] of [
      ['spot', binanceAssets?.spot?.coins || []],
      ['futures', futuresAllocCoins],
    ]) {
      for (const coin of list) {
        const row = merged.get(coin.coin) || { coin: coin.coin, walletBalance: 0, usdValue: 0, markets: [] };
        row.walletBalance += num(coin.walletBalance);
        row.usdValue += num(coin.usdValue);
        if (!row.markets.includes(market)) row.markets.push(market);
        merged.set(coin.coin, row);
      }
    }
    return [...merged.values()];
  })();

  const allocCoins = !binanceConnected
    ? (coins || [])
    : allocMarket === 'spot'
      ? (binanceAssets?.spot?.coins || [])
      : allocMarket === 'futures'
        ? futuresAllocCoins
        : mergedAllocCoins;
  const displayCoins = allocCoins.filter((c) => num(c.usdValue) > 0);
  const allocationTotal = displayCoins.reduce((sum, coin) => sum + num(coin.usdValue), 0);

  const pnlCalendar = useMemo(() => {
    if (!exchangeDaily || !Object.keys(exchangeDaily).length) return calendar || {};
    const merged = { ...(calendar || {}) };
    Object.entries(exchangeDaily).forEach(([date, row]) => {
      const prev = merged[date] || {};
      merged[date] = {
        ...prev,
        pnl: (Number(prev.pnl) || 0) + (Number(row.pnl) || 0),
        trades: (Number(prev.trades) || 0) + (Number(row.trades) || 0),
        wins: (Number(prev.wins) || 0) + (Number(row.wins) || 0),
      };
    });
    return merged;
  }, [calendar, exchangeDaily]);

  const hasDaily = Object.values(pnlCalendar).some((day) => Number(day?.pnl));
  const equityWindow = useMemo(
    () => buildEquityWindow(pnlCalendar, total, range, openPnl),
    [pnlCalendar, total, range, openPnl],
  );
  const changeValue = equityWindow.pnl;
  const changeBase = total - changeValue;
  const changePct = changeBase > 0 ? (changeValue / changeBase) * 100 : 0;
  const showEquityCurve = hasDaily || (connected && (positions.length > 0 || Math.abs(openPnl) > 0));

  // Optional benchmark: the same starting equity if it had been put into BTC
  // buy-and-hold over the selected window. Uses public Binance candle data and
  // silently hides itself if the feed is unreachable.
  useEffect(() => {
    if (!compareBtc || !showEquityCurve) { setBtcBench(null); return undefined; }
    let cancelled = false;
    setBtcBench(null);
    (async () => {
      try {
        let closes = [];
        if (range === '1D') {
          const t = await fetchBinanceTicker24hr('BTCUSDT');
          const pct = Number(t?.priceChangePercent);
          if (Number.isFinite(pct)) closes = [1, 1 + pct / 100];
        } else {
          const days = range === '7D' ? 7 : range === '1Y' ? 365 : 30;
          const rows = await fetchBinanceKlines('BTCUSDT', '1d', Math.min(days + 2, 500));
          closes = (rows || []).map((r) => Number(r[4] ?? r.close)).filter((v) => v > 0);
          if (closes.length > days) closes = closes.slice(closes.length - days);
        }
        if (cancelled) return;
        if (closes.length < 2) { setBtcBench({ ok: false }); return; }
        const n = equityWindow.values.length;
        const sampled = [];
        for (let i = 0; i < n; i++) {
          const idx = Math.min(closes.length - 1, Math.round((i * (closes.length - 1)) / Math.max(1, n - 1)));
          sampled.push(closes[idx]);
        }
        const base = equityWindow.values[0];
        const start = sampled[0] || 1;
        setBtcBench({ ok: true, values: sampled.map((c) => base * (c / start)) });
      } catch {
        if (!cancelled) setBtcBench({ ok: false });
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compareBtc, range, showEquityCurve, equityWindow]);

  const last30 = useMemo(() => {
    let trades = 0; let wins = 0;
    const today = new Date();
    for (let i = 0; i < 30; i++) {
      const d = new Date(today);
      d.setDate(today.getDate() - i);
      const day = pnlCalendar?.[dayKey(d)];
      if (day) { trades += Number(day.trades) || 0; wins += Number(day.wins) || 0; }
    }
    return { trades, wins, rate: trades ? (wins / trades) * 100 : null };
  }, [pnlCalendar]);

  const allocation = useMemo(() => {
    const totalUsd = displayCoins.reduce((s, c) => s + num(c.usdValue), 0) || 1;
    const sorted = [...displayCoins].sort((a, b) => num(b.usdValue) - num(a.usdValue));
    const top = sorted.slice(0, 4);
    const rest = sorted.slice(4).reduce((s, c) => s + num(c.usdValue), 0);
    const rows = top.map((c) => ({
      name: c.coin,
      usd: num(c.usdValue),
      pct: (num(c.usdValue) / totalUsd) * 100,
      markets: c.markets || [],
    }));
    if (rest > 0) rows.push({ name: 'Other', usd: rest, pct: (rest / totalUsd) * 100 });
    return rows;
  }, [displayCoins]);

  const stablePct = (() => {
    const stable = displayCoins.filter((c) => STABLE_COINS.has(c.coin)).reduce((s, c) => s + num(c.usdValue), 0);
    return (stable / (displayCoins.reduce((s, c) => s + num(c.usdValue), 0) || 1)) * 100;
  })();

  const marginEquity = oandaConnected ? num(oandaAccount?.equity) : binanceConnected ? num(binanceAssets?.futures?.equity) : num(balance?.total);
  const marginAvailable = oandaConnected ? num(oandaAccount?.marginAvailable) : binanceConnected ? num(binanceAssets?.futures?.available) : num(balance?.available);
  const margins = oandaConnected
    ? {
      used: Math.max(0, num(oandaAccount?.marginUsed)),
      usedPct: num(oandaAccount?.equity) > 0 ? Math.min(100, (Math.max(0, num(oandaAccount?.marginUsed)) / num(oandaAccount.equity)) * 100) : 0,
    }
    : {
      used: Math.max(0, marginEquity - marginAvailable),
      usedPct: marginEquity > 0 ? (Math.max(0, marginEquity - marginAvailable) / marginEquity) * 100 : 0,
    };

  const daily = useMemo(() => {
    const out = [];
    const today = new Date();
    for (let i = 6; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(today.getDate() - i);
      out.push({
        d: d.toLocaleDateString('en-US', { weekday: 'short' }),
        key: dayKey(d),
        v: Number(pnlCalendar?.[dayKey(d)]?.pnl) || 0,
      });
    }
    if (openPnl) out[out.length - 1].v += openPnl;
    return out;
  }, [pnlCalendar, openPnl]);
  const maxAbs = Math.max(...daily.map((d) => Math.abs(d.v))) || 1;
  const bestDay = Math.max(...daily.map((d) => d.v));
  const worstDay = Math.min(...daily.map((d) => d.v));
  const greenDays = daily.filter((d) => d.v > 0).length;
  const dailyTotal = daily.reduce((s, d) => s + d.v, 0);
  const todayPnl = (Number(pnlCalendar?.[dayKey(new Date())]?.pnl) || 0) + openPnl;
  const hasPnlActivity = daily.some((d) => d.v !== 0);

  function exportCsv() {
    const rows = [['section', 'market', 'side', 'size', 'entry', 'mark', 'unrealised']];
    positions.forEach((p) => rows.push(['position', p.symbol, p.side, p.size, p.avgPrice, p.markPrice, p.unrealisedPnl]));
    if (!positions.length) {
      rows.push(['balance', connected ? (isDemo ? 'Demo account' : 'Live account') : 'No account', '', '', '', '', total]);
    }
    const csv = rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'scanr-dashboard.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  const greeting = (() => {
    const h = new Date().getHours();
    if (h < 12) return 'Good morning';
    if (h < 18) return 'Good afternoon';
    return 'Good evening';
  })();
  const today = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });

  return (
    <div className="page-shell v5-dashboard dashv2-details">

      {summaryError && (
        <div className="dash-banner">
          <i className="fa-solid fa-triangle-exclamation" /> Account data could not be refreshed: {summaryError}
        </div>
      )}

      <div className="grid g-12">
        <section className={`card ${connected || accountBooting ? 'col-8' : 'col-12'}`}>
          <div className="card-head">
            <div>
              <div className="card-title">Portfolio performance</div>
              <div className="card-sub">
                {portfolioBooting
                  ? 'Loading account data…'
                  : `Equity curve · ${hasDaily ? 'closed P&L' : positions.length ? 'open P&L' : 'no P&L history yet'}`}
              </div>
            </div>
            <div className="seg" role="group" aria-label="Range">
              {['1D', '7D', '30D', '1Y'].map((r) => (
                <button key={r} type="button" className={range === r ? 'active' : ''} aria-pressed={range === r} onClick={() => setRange(r)}>{r}</button>
              ))}
            </div>
          </div>
          <div className="card-body">
            <div className="perf-head">
              <div>
                <div className="perf-value num">
                  {portfolioBooting ? <Skel w={136} h={28} /> : connected ? fmtAcctMoney(total) : '—'}
                </div>
                <div className="perf-meta">
                  {portfolioBooting ? (
                    <>
                      <Skel w={68} h={19} r={99} />
                      <Skel w={46} h={19} r={99} />
                      <Skel w={52} h={11} />
                    </>
                  ) : (
                    <>
                      <span className={`delta ${changeValue >= 0 ? 'up' : 'down'}`}>
                        <i className={`fa-solid fa-arrow-${changeValue >= 0 ? 'up-right' : 'down-right'}`} />{fmtAcctPnl(changeValue)}
                      </span>
                      <span className="pill accent">{fmtPct(changePct)}</span>
                      <span>{range === '1D' ? 'today' : range === '7D' ? '7 days' : range === '1Y' ? '1 year' : '30 days'}</span>
                    </>
                  )}
                </div>
              </div>
              <div className="legend">
                <span style={{ color: 'var(--cyan)' }}><i />Equity</span>
                {compareBtc && btcBench?.ok && (
                  <span className="legend-bench"><i />BTC buy &amp; hold</span>
                )}
                {!isForex && (
                <button
                  type="button"
                  className={`legend-toggle${compareBtc ? ' active' : ''}`}
                  onClick={() => setCompareBtc((v) => !v)}
                  disabled={portfolioBooting || !showEquityCurve}
                  aria-pressed={compareBtc}
                  title="Compare this equity curve with simply buying and holding BTC over the same window"
                >
                  <i className="fa-brands fa-bitcoin" />
                  {compareBtc ? (btcBench === null ? 'Loading BTC…' : btcBench.ok ? 'Hide BTC' : 'BTC unavailable') : 'Compare BTC'}
                </button>
                )}
              </div>
            </div>
            {portfolioBooting ? (
              <div className="perf-loading" role="status" aria-label="Loading portfolio performance">
                <span className="stat-skel perf-loading-chart" aria-hidden="true" />
              </div>
            ) : showEquityCurve ? (
              <EquityCurve
                values={equityWindow.values}
                dates={equityWindow.dates}
                range={range}
                currency={ccy}
                benchmark={compareBtc && btcBench?.ok ? btcBench.values : null}
              />
            ) : (
              <EmptySplit
                compact
                icon="fa-chart-line"
                title={connected ? 'No closed trades yet' : 'No equity history yet'}
                text={connected
                  ? 'Your equity curve builds from real closed P&L. Close a trade to start it.'
                  : 'Connect an exchange account to see your real balance and closed-trade curve.'}
                cta={connected ? 'Open terminal' : 'Connect exchange account'}
                to={connected ? '/terminal' : '/settings'}
                preview={<PreviewBalance fx={isForex} />}
              />
            )}
            <div className="perf-foot">
              <div>
                <div className="k">Available</div>
                <div className="v">{portfolioBooting ? <Skel w={86} h={13} /> : connected ? fmtAcctMoney(available) : '—'}</div>
              </div>
              <div>
                <div className="k">Margin used</div>
                <div className="v">{portfolioBooting ? <Skel w={76} h={13} /> : connected ? fmtAcctMoney(margins.used) : '—'}</div>
              </div>
              <div>
                <div className="k">Margin usage</div>
                {portfolioBooting ? (
                  <div style={{ marginTop: 9 }}><Skel w={132} h={8} r={99} /></div>
                ) : (
                  <div className="row gap-8" style={{ marginTop: 7 }}>
                    <div className="progress grow" style={{ width: 100 }}><i style={{ width: `${Math.min(100, margins.usedPct)}%` }} /></div>
                    <span className="v" style={{ fontSize: 11 }}>{margins.usedPct.toFixed(1)}%</span>
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>

        {accountBooting ? (
        <section className="card col-4 alloc-loading-card" aria-hidden="true">
          <div className="card-head">
            <div>
              <div className="card-title">Allocation</div>
              <div className="card-sub">Loading account…</div>
            </div>
          </div>
          <div className="card-body">
            <div className="alloc-body">
              <Skel w={138} h={138} r={999} />
              <div className="alloc-loading-lines">
                <Skel w="100%" h={12} />
                <Skel w="82%" h={12} />
                <Skel w="64%" h={12} />
                <Skel w="90%" h={12} />
              </div>
            </div>
            <div className="alloc-loading-foot"><Skel w={118} h={20} r={99} /></div>
          </div>
        </section>
        ) : connected && (
        <section className="card col-4">
          <div className="card-head">
            <div>
              <div className="card-title">Allocation</div>
              <div className="card-sub">
                {allocation.length
                  ? (isDemo
                      ? `Scanr Demo · ${ccy}`
                      : oandaConnected
                      ? `Account currency · ${ccy}`
                      : binanceConnected
                        ? (allocMarket === 'spot' ? 'Spot assets' : allocMarket === 'futures' ? 'Futures collateral' : 'Spot + futures')
                        : `Across ${allocation.length} asset${allocation.length === 1 ? '' : 's'}`)
                  : 'No balance yet'}
              </div>
            </div>
            <Link className="card-link" to="/terminal">Manage<i className="fa-solid fa-chevron-right" /></Link>
          </div>
          <div className="card-body">
            {binanceConnected && (
              <div className="seg alloc-market" role="group" aria-label="Allocation market">
                <button type="button" className={allocMarket === 'all' ? 'active' : ''} aria-pressed={allocMarket === 'all'} onClick={() => setAllocMarket('all')}>All</button>
                <button type="button" className={allocMarket === 'spot' ? 'active' : ''} aria-pressed={allocMarket === 'spot'} onClick={() => setAllocMarket('spot')} disabled={!binanceAssets?.spot} title="Spot wallet assets">Spot</button>
                <button type="button" className={allocMarket === 'futures' ? 'active' : ''} aria-pressed={allocMarket === 'futures'} onClick={() => setAllocMarket('futures')} disabled={!binanceAssets?.futures} title="Futures margin assets">Futures</button>
              </div>
            )}
            <div className="alloc-body">
              <AllocationDonut rows={allocation} total={allocationTotal} currency={ccy} />
              <div className="alloc-legend">
                {allocation.map((row, i) => (
                  <div className="alloc-row" key={row.name}>
                    <i style={{ background: ALLOC_COLORS[i % ALLOC_COLORS.length] }} />
                    <span className="n">
                      {row.name}
                      {allocMarket === 'all' && row.markets?.length > 0 && (
                        <em className="alloc-mk">{row.markets.map((m) => (m === 'spot' ? 'S' : 'F')).join('+')}</em>
                      )}
                    </span>
                    <span className="p">{row.pct.toFixed(1)}%</span>
                    <span className="a">{fmtAcctCompact(row.usd)}</span>
                  </div>
                ))}
                {!allocation.length && <div className="tiny dim">No assets yet.</div>}
              </div>
            </div>
            {binanceConnected && allocMarket === 'futures' && futuresExtraCoins.length > 0 && (
              <div className="alloc-note">
                Futures wallet also holds {futuresExtraCoins.map((coin) => `${coin.coin} ${fmtAcctCompact(coin.usdValue)}`).join(' · ')} — not counted toward futures equity.
              </div>
            )}
            <div className="row-between" style={{ marginTop: 16, paddingTop: 12, borderTop: '1px solid var(--border-subtle)' }}>
              <span className="tiny dim">{oandaConnected ? 'Account balance' : 'Stablecoin buffer'}</span>
              {oandaConnected ? (
                <span className="pill dot up">{ccy} · {fmtAcctMoney(num(oandaAccount?.balance))}</span>
              ) : displayCoins.length
                ? <span className={`pill dot ${stablePct >= 15 ? 'up' : 'warn'}`}>{stablePct >= 15 ? 'Healthy' : 'Low'} · {stablePct.toFixed(1)}%</span>
                : <span className="tiny dim">No balance</span>}
            </div>
            <div className="row-between" style={{ marginTop: 12 }}>
              <div><div className="tiny dim">Unrealised P&amp;L</div><div className={`num ${openPnl >= 0 ? 'up' : 'down'}`} style={{ fontSize: 13, marginTop: 4 }}>{fmtAcctPnl(openPnl)}</div></div>
              <div className="ta-right"><div className="tiny dim">Today</div><div className="num" style={{ fontSize: 13, marginTop: 4 }}>{fmtAcctPnl(todayPnl)}</div></div>
            </div>
            <div style={{ marginTop: 12 }}>
              <div className="mini-stat" style={{ padding: '7px 0' }}><span className="k">Buying power</span><span className="v">{connected ? fmtAcctMoney(available) : '—'}</span></div>
              <div className="mini-stat" style={{ padding: '7px 0' }}><span className="k">Open orders</span><span className="v">{orderCount}</span></div>
            </div>
          </div>
        </section>
        )}
      </div>

      <div className="grid g-12">
        <section className="card col-8 positions-card">
          <div className="positions-head">
            <div>
              <div className="card-title">{posView === 'open' ? 'Open positions' : 'Trade history'}</div>
              <div className="card-sub">
                {accountBooting
                  ? (posView === 'open' ? 'Loading positions…' : 'Loading trade history…')
                  : posView === 'open'
                    ? `${positions.length} open · ${fmtAcctPnl(openPnl)} unrealised`
                    : `${historyTrades.length} recorded trades`}
              </div>
            </div>
            <div className="row gap-6">
              <div className="seg positions-view" role="group" aria-label="Trades view">
                <button type="button" className={posView === 'open' ? 'active' : ''} aria-pressed={posView === 'open'} onClick={() => setPosView('open')}>Open</button>
                <button type="button" className={posView === 'history' ? 'active' : ''} aria-pressed={posView === 'history'} onClick={() => setPosView('history')}>History</button>
              </div>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={closeAllPositions}
                disabled={!positions.length || closingPositions}
              >
                {closingPositions ? 'Closing…' : 'Close all'}
              </button>
              <Link className="btn btn-sm" to="/terminal">Manage<i className="fa-solid fa-chevron-right" /></Link>
            </div>
          </div>
          {positionMsg && <div className={`positions-msg ${positionMsg.tone}`}>{positionMsg.text}</div>}
          {posView === 'history' ? (
          <div className="table-wrap">
            {historyWaiting ? (
              <div className="dash-empty">Loading trade history…</div>
            ) : historyTrades.length ? (
              <table className="tbl history-table">
                <thead>
                  <tr>
                    <th>Market</th><th>Side</th><th className="r">Size</th><th className="r">Price</th>
                    <th className="r">P&amp;L</th><th>Status</th><th>Date</th>
                  </tr>
                </thead>
                <tbody>
                  {pageHistory.map((t, index) => {
                    const side = String(t.side || '').toUpperCase();
                    const isLong = side === 'LONG' || side === 'BUY';
                    const pnl = num(t.pnl);
                    const closed = t.status !== 'open';
                    const stamp = t.stamp || t.closedAt || t.openedAt;
                    const stampText = stamp
                      ? (Number.isFinite(Number(stamp)) ? new Date(Number(stamp)) : new Date(stamp)).toLocaleDateString()
                      : '—';
                    return (
                      <tr key={t._id || t.id || `${t.symbol}-${index}`}>
                        <td>
                          <div className="coin">
                            <CoinIcon symbol={t.symbol} />
                            <div>
                              <div className="coin-name">{coinBase(t.symbol)}</div>
                              <div className="coin-ticker">{t.symbol}</div>
                            </div>
                          </div>
                        </td>
                        <td>
                          <span className={`pos-side ${isLong ? 'long' : 'short'}`}>
                            {t.source === 'binance' || t.source === 'oanda' || t.exchange === 'oanda' ? side : (isLong ? 'LONG' : 'SHORT')}
                          </span>
                        </td>
                        <td className="r mono">{t.size != null ? Number(t.size).toLocaleString('en-US', { maximumFractionDigits: 3 }) : '—'}</td>
                        <td className="r mono">{(isFxSymbol(t.symbol) || t.source === 'oanda' || t.exchange === 'oanda') ? fmtFxPrice(t.price, t.symbol) : fmtPrice(t.price)}</td>
                        <td className={`r mono ${pnl >= 0 ? 'up' : 'down'}`}>{fmtAcctPnl(pnl)}</td>
                        <td><span className={`pill dot ${closed ? 'info' : 'up'}`}>{closed ? 'Closed' : 'Open'}</span></td>
                        <td className="mono dim">{stampText}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <div className="dash-empty">No trade history yet. Strategy trades appear here once they run.</div>
            )}
          </div>
          ) : accountBooting ? (
          <div className="positions-loading" role="status" aria-label="Loading open positions">
            {[0, 1, 2].map((row) => (
              <div className="positions-loading-row" key={row}>
                <span className="pl-market"><Skel w={30} h={30} r={999} /><span><Skel w={72} h={11} /><Skel w={96} h={9} /></span></span>
                <Skel w={54} h={20} r={99} />
                <Skel w={62} h={11} />
                <Skel w={68} h={11} />
                <Skel w={72} h={11} />
                <Skel w={76} h={20} r={8} />
              </div>
            ))}
          </div>
          ) : positions.length ? (
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Market</th><th>Side</th><th className="r">{oandaConnected ? 'Units' : 'Size'}</th><th className="r">Entry</th>
                  <th className="r">Mark</th><th className="r">Unrealised</th><th className="r">{oandaConnected ? 'SL / TP' : 'Liq.'}</th><th />
                </tr>
              </thead>
              <tbody>
                {pagePositions.map((p) => {
                  const pnl = num(p.unrealisedPnl);
                  const isLong = p.side === 'Buy' || p.side === 'LONG';
                  const isFxPos = oandaConnected || p.assetClass === 'forex';
                  const fxEntry = num(p.avgPrice);
                  const fxMark = num(p.markPrice);
                  // FX positions: OANDA reports P&L in account currency, so blending it with a
                  // quote-currency notional (avgPrice × units) is wrong on JPY/cross pairs.
                  // Show the return on the position's own price instead (e.g. USD/JPY short
                  // 161.50 → 161.20 = +0.19%), which is currency-consistent for every pair.
                  const pnlPct = p.pricingStale ? null : isFxPos
                    ? (fxEntry > 0 && fxMark > 0 ? (isLong ? 1 : -1) * ((fxMark - fxEntry) / fxEntry) * 100 : null)
                    : (p.pnlPercent != null
                      ? num(p.pnlPercent)
                      : (p.avgPrice && p.size ? (pnl / (num(p.avgPrice) * num(p.size))) * 100 : null));
                  return (
                    <tr key={`${p.symbol}-${p.side}`}>
                      <td>
                        <div className="coin">
                          <CoinIcon symbol={p.symbol} />
                          <div>
                            <div className="coin-name">{coinBase(p.symbol)}</div>
                            <div className="coin-ticker">{p.symbol} · {isFxPos
                              ? `${Number(p.size).toLocaleString('en-US', { maximumFractionDigits: 2 })} units`
                              : `${p.leverage || 1}x`}</div>
                          </div>
                        </div>
                      </td>
                      <td><span className={`pos-side ${isLong ? 'long' : 'short'}`}>{isLong ? 'LONG' : 'SHORT'}</span></td>
                      <td className="r mono">{isFxPos
                        ? Number(p.size).toLocaleString('en-US', { maximumFractionDigits: 2 })
                        : parseFloat(p.size).toFixed(3)}</td>
                      <td className="r mono muted">{isFxPos ? fmtFxPrice(p.avgPrice, p.symbol) : fmtPrice(p.avgPrice)}</td>
                      <td className="r mono">{p.pricingStale ? 'stale' : isFxPos ? fmtFxPrice(p.markPrice, p.symbol) : fmtPrice(p.markPrice)}</td>
                      <td className={`r mono ${pnl >= 0 ? 'up' : 'down'}`}>
                        {fmtAcctPnl(pnl)}
                        <span className={`delta ${pnl >= 0 ? 'up' : 'down'}`} style={{ display: 'block', fontSize: 10 }}>
                          {pnlPct == null ? '—' : fmtPct(pnlPct)}
                        </span>
                      </td>
                      <td className="r mono dim">{isFxPos
                        ? ((p.stopLoss || p.takeProfit || p.stopLossMixed || p.takeProfitMixed)
                          ? `${p.stopLossMixed ? 'Mixed' : p.stopLoss ? fmtFxPrice(p.stopLoss, p.symbol) : '—'} / ${p.takeProfitMixed ? 'Mixed' : p.takeProfit ? fmtFxPrice(p.takeProfit, p.symbol) : '—'}`
                          : '—')
                        : ((p.liquidationPrice || p.liqPrice) ? fmtPrice(p.liquidationPrice || p.liqPrice) : '—')}</td>
                      <td className="r">
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={`Actions for ${p.symbol}`}
                          onClick={(event) => openPositionMenu(event, p)}
                        >
                          <i className="fa-solid fa-ellipsis" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          ) : (
            <EmptySplit
              icon="fa-layer-group"
              title="No open positions"
              text="Trades you open in the terminal appear here with live size, entry, mark and unrealised P&L."
              cta="Open terminal"
              to="/terminal"
              preview={<PreviewPositions fx={isForex} />}
            />
          )}
          {posView === 'history' && historyTrades.length > 10 && (
            <div className="positions-pager">
              <span>
                {(historyPageSafe - 1) * 10 + 1}–{Math.min(historyPageSafe * 10, historyTrades.length)} of {historyTrades.length}
              </span>
              <div>
                <button type="button" disabled={historyPageSafe <= 1} onClick={() => setHistoryPage(historyPageSafe - 1)}>Prev</button>
                <span>Page {historyPageSafe} / {totalHistoryPages}</span>
                <button type="button" disabled={historyPageSafe >= totalHistoryPages} onClick={() => setHistoryPage(historyPageSafe + 1)}>Next</button>
              </div>
            </div>
          )}
          {posView === 'open' && positions.length > 10 && (
            <div className="positions-pager">
              <span>
                {(posPageSafe - 1) * 10 + 1}–{Math.min(posPageSafe * 10, positions.length)} of {positions.length}
              </span>
              <div>
                <button type="button" disabled={posPageSafe <= 1} onClick={() => setPosPage(posPageSafe - 1)}>Prev</button>
                <span>Page {posPageSafe} / {totalPosPages}</span>
                <button type="button" disabled={posPageSafe >= totalPosPages} onClick={() => setPosPage(posPageSafe + 1)}>Next</button>
              </div>
            </div>
          )}
        </section>

        <section className={`card col-4 coins-card${positions.length ? ' has-positions' : ' no-positions'}`}>
          <div className="card-head">
            <div>
              <div className="card-title">{isForex ? 'FX pairs' : 'Coins'}</div>
              <div className="card-sub">{isForex ? 'Free forex feed · estimated bid / ask' : 'Top 10 · 24h change'}</div>
            </div>
            {!isForex && (
            <div className="seg coins-seg" role="group" aria-label="Coin movers">
              <button type="button" className={coinMode === 'gainers' ? 'active' : ''} aria-pressed={coinMode === 'gainers'} onClick={() => setCoinMode('gainers')}>Gainers</button>
              <button type="button" className={coinMode === 'losers' ? 'active' : ''} aria-pressed={coinMode === 'losers'} onClick={() => setCoinMode('losers')}>Losers</button>
            </div>
            )}
          </div>
          <div className="card-body coins-body">
            {coinsShown.length ? coinsShown.map((row) => (
              <Link className="coin-row" to={`/terminal?symbol=${row.symbol}`} key={row.symbol}>
                <CoinIcon symbol={row.symbol} size={24} />
                <span className="coin-main">
                  <strong>{coinBase(row.symbol)}</strong>
                  <small>{isForex
                    ? `Est. bid/ask · ${fmtFxPrice(row.bid, row.symbol)} / ${fmtFxPrice(row.ask, row.symbol)}`
                    : `USDT · Vol ${fmtAcctCompact(row.volume)}`}</small>
                </span>
                <span className="coin-price">{isForex ? fmtFxPrice(row.price, row.symbol) : fmtPrice(row.price)}</span>
                {isForex
                  ? <span className="coin-chg">{row.spreadPips != null ? `${Number(row.spreadPips).toFixed(1)}p est.` : '—'}</span>
                  : <span className={`coin-chg ${row.change >= 0 ? 'up' : 'down'}`}>{fmtPct(row.change)}</span>}
              </Link>
            )) : (
              <div className="coin-loading">{isForex
                ? (fxTickers.length ? 'Loading…' : 'Forex pricing is unavailable right now.')
                : 'Loading market movers…'}</div>
            )}
          </div>
        </section>
      </div>

      <div className="grid g-12">
        <section className="card col-7">
          <div className="card-head">
            <div>
              <div className="card-title">Strategy performance</div>
              <div className="card-sub">Saved strategies · {strategiesLoading ? 'loading…' : perfMode === 'bot' ? 'bot results' : 'latest backtest'}</div>
            </div>
            <Link className="card-link" to="/strategies">All strategies<i className="fa-solid fa-chevron-right" /></Link>
          </div>
          <div className="card-body" style={{ paddingTop: 0 }}>
            <div className="strategy-perf-tabs">
              <div className="seg" role="group" aria-label="Strategy performance source">
                <button type="button" className={perfMode === 'bot' ? 'active' : ''} aria-pressed={perfMode === 'bot'} onClick={() => setPerfMode('bot')}>Bot</button>
                <button type="button" className={perfMode === 'backtest' ? 'active' : ''} aria-pressed={perfMode === 'backtest'} onClick={() => setPerfMode('backtest')}>Backtest</button>
              </div>
            </div>
            {strategiesLoading ? (
              [0, 1, 2].map((row) => (
                <div className="row-between strategy-perf-row" key={row} aria-hidden="true">
                  <div className="row gap-10">
                    <Skel w={54} h={20} r={99} />
                    <div><Skel w={118} h={12} /><div style={{ marginTop: 6 }}><Skel w={164} h={9} /></div></div>
                  </div>
                  <div className="ta-right"><Skel w={62} h={13} /><div style={{ marginTop: 5 }}><Skel w={84} h={9} /></div></div>
                </div>
              ))
            ) : (
            <>
            {strategies.slice(0, 4).map((s) => {
              const coins = Array.isArray(s.coins) ? s.coins : [];
              const tf = String(s.timeframe || '1d').toUpperCase();
              const source = perfMode === 'bot' ? performance.bot : performance.backtest;
              const stats = source[String(s._id)] || null;
              const trades = Number(stats?.trades) || 0;
              const net = Number(stats?.netPnl) || 0;
              const winRate = Number(stats?.winRate);
              const state = net > 0 ? 'up' : net < 0 ? 'down' : '';
              const hint = perfMode === 'bot'
                ? (stats?.lastClosedAt ? `Last closed ${new Date(stats.lastClosedAt).toLocaleDateString()}` : 'No closed bot trades yet')
                : (stats?.symbol ? `${stats.symbol} · ${String(stats.timeframe || '').toUpperCase()} · ${new Date(stats.createdAt).toLocaleDateString()}` : 'No completed backtest yet');
              const left = (
                <div className="row gap-10">
                  <span className={`pill dot ${s.isActive ? 'up' : 'info'}`}>{s.isActive ? 'Live' : 'Paper'}</span>
                  <div>
                    <div className="coin-name">{s.name}</div>
                    <div className="coin-ticker">{(coins.length ? coins.join(' · ') : 'BTC')} · {tf} · 1x</div>
                  </div>
                </div>
              );
              if (!trades) {
                return (
                  <div className="row-between strategy-perf-row is-empty" key={s._id || s.name} title={hint}>
                    {left}
                    <Link
                      className="strategy-perf-empty"
                      to={`/backtest?mode=strategy&strategy=${s._id || ''}`}
                      aria-label={`No trades yet for ${s.name} — open Backtest`}
                    >
                      <span className="spe-empty"><i className="fa-solid fa-chart-simple" /> No trades yet</span>
                      <span className="spe-cta">Backtest <i className="fa-solid fa-arrow-right" /></span>
                    </Link>
                  </div>
                );
              }
              return (
                <div className="row-between strategy-perf-row" key={s._id || s.name}>
                  {left}
                  <div className="ta-right" title={hint}>
                    <div className={`num ${state}`} style={{ fontSize: 13 }}>{fmtAcctPnl(net)}</div>
                    <div className="tiny dim">
                      {`${trades} trade${trades === 1 ? '' : 's'}${Number.isFinite(winRate) ? ` · ${winRate.toFixed(0)}% win` : ''}`}
                    </div>
                  </div>
                </div>
              );
            })}
            {!strategies.length && (
              <div className="dash-empty">
                No strategies saved yet. <Link to="/strategy">Build one →</Link>
              </div>
            )}
            </>
            )}
          </div>
        </section>

        <section className="card col-5">
          <div className="card-head">
            <div>
              <div className="card-title">Daily P&amp;L</div>
              <div className="card-sub">This week · {portfolioBooting ? 'loading…' : positions.length ? 'closed + open' : 'closed trades'}</div>
            </div>
            <div className="row gap-8" style={{ alignItems: 'center' }}>
              <Link className="card-link" to="/journal">Journal<i className="fa-solid fa-chevron-right" /></Link>
              {portfolioBooting
                ? <Skel w={68} h={20} r={99} />
                : <span className={`pill ${dailyTotal >= 0 ? 'up' : 'down'}`}>{fmtAcctPnl(dailyTotal)}</span>}
            </div>
          </div>
          <div className="card-body" style={{ paddingTop: 0 }}>
            {portfolioBooting ? (
            <div className="pnl-loading" role="status" aria-label="Loading daily P&amp;L">
              {[42, 68, 50, 82, 56, 90, 46].map((h, i) => (
                <span key={i} className="stat-skel" style={{ height: `${h}%`, width: '100%', maxWidth: 26, borderRadius: '8px 8px 3px 3px' }} aria-hidden="true" />
              ))}
            </div>
            ) : hasPnlActivity ? (
            <div className="pnl-bars" aria-label="Daily profit and loss bar chart">
              {daily.map((d) => {
                const from = `${d.key}T00:00`;
                const to = `${d.key}T23:59`;
                return (
                  <Link
                    className="pnl-col"
                    key={d.d}
                    to={`/journal?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&basis=closed`}
                    title={`${d.key}: ${fmtAcctPnl(d.v)} — open this day in Journal`}
                    aria-label={`${d.d} ${d.key}, ${fmtAcctPnl(d.v)} — open in Journal`}
                  >
                    <i className={d.v >= 0 ? 'up' : 'down'} style={{ height: `${(Math.abs(d.v) / maxAbs) * 42}%` }} />
                    <span>{d.d}</span>
                  </Link>
                );
              })}
            </div>
            ) : (
            <div className="pnl-empty">No closed trades or open P&L this week.</div>
            )}
            <div className="row-between" style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--border-subtle)' }}>
              <div><div className="tiny dim">Best day</div><div className="num up" style={{ fontSize: 12, marginTop: 3 }}>{portfolioBooting ? <Skel w={62} h={11} /> : fmtAcctPnl(bestDay)}</div></div>
              <div><div className="tiny dim">Worst day</div><div className="num down" style={{ fontSize: 12, marginTop: 3 }}>{portfolioBooting ? <Skel w={62} h={11} /> : fmtAcctPnl(worstDay)}</div></div>
              <div><div className="tiny dim">Green days</div><div className="num" style={{ fontSize: 12, marginTop: 3 }}>{portfolioBooting ? <Skel w={34} h={11} /> : `${greenDays} / 7`}</div></div>
            </div>
          </div>
        </section>
      </div>

      {positionMenu && createPortal(
        <div className="pos-menu-backdrop" onClick={() => setPositionMenu(null)}>
          <div
            className="pos-menu"
            style={{ top: positionMenu.top, left: positionMenu.left }}
            role="menu"
            onClick={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              className="dropdown-item"
              role="menuitem"
              onClick={() => { const p = positionMenu.position; setPositionMenu(null); setEditingPosition(p); }}
            >
              <i className="fa-solid fa-shield-halved" />Edit TP/SL
            </button>
            <button
              type="button"
              className="dropdown-item"
              role="menuitem"
              onClick={() => { const p = positionMenu.position; setPositionMenu(null); navigate(`/terminal?symbol=${p.symbol}`); }}
            >
              <i className="fa-solid fa-arrow-up-right-from-square" />Open terminal
            </button>
            <button
              type="button"
              className="dropdown-item danger"
              role="menuitem"
              onClick={() => { const p = positionMenu.position; setPositionMenu(null); closeOnePosition(p); }}
            >
              <i className="fa-solid fa-xmark" />Close position
            </button>
          </div>
        </div>,
        document.body,
      )}

      <ModifyPositionModal
        open={Boolean(editingPosition)}
        position={editingPosition}
        category="linear"
        exchange={oandaConnected ? 'oanda' : binanceConnected ? 'binance' : 'bybit'}
        demo={isDemo}
        accountId={activeAccountId}
        serverSide
        onClose={() => setEditingPosition(null)}
        onSaved={refreshPositions}
      />
    </div>
  );
}

// DASH-04/05: remount the whole details view when the user or market mode changes, so
// no state from the previous mode/account can render under the new label.
export default function DashboardDetails() {
  const { user, activeMode } = useAuth();
  const identity = `${user?._id || user?.id || 'anon'}:${activeMode || 'crypto'}`;
  return <DashboardDetailsInner key={identity} />;
}
