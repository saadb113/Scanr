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

function fmtMoney(n, dec = 2) {
  if (n == null || Number.isNaN(Number(n))) return '—';
  return `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec })}`;
}
function fmtCompact(n) {
  if (n == null || Number.isNaN(Number(n))) return '—';
  const v = Number(n);
  const abs = Math.abs(v);
  if (abs >= 1e12) return `$${(v / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `$${(v / 1e3).toFixed(1)}K`;
  return fmtMoney(v);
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
function fmtPnl(n) {
  const v = num(n);
  return (v >= 0 ? '+$' : '-$') + Math.abs(v).toFixed(2);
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

function EquityCurve({ values, dates = [], range = '30D', benchmark = null, benchmarkLoading = false }) {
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
                left: `${Math.min(94, Math.max(6, (activePoint[0] / width) * 100))}%`,
                top: `${(activePoint[1] / height) * 100}%`,
              }}
            >
              <strong>Equity {fmtMoney(activeValue)}</strong>
              <span>{activeDate ? activeDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: range === '1Y' ? 'numeric' : undefined }) : ''}{dayChange != null ? ` · ${fmtPnl(dayChange)}${dayChangePct != null ? ` (${fmtPct(dayChangePct)})` : ''}` : ''}</span>
              {hasBench && (
                <span className="equity-tip-bench">BTC buy &amp; hold {fmtMoney(activeBench)}{benchReturnPct != null ? ` · ${fmtPct(benchReturnPct)}` : ''}</span>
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
        <span>{fmtCompact(hi)}</span>
        <span>{fmtCompact((hi + lo) / 2)}</span>
        <span>{fmtCompact(lo)}</span>
      </div>
    </div>
  );
}

// Decorative previews used when an account has nothing to show yet. They are
// clearly marked "Preview" and never present invented figures as real data.
function PreviewBalance() {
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
        <div><span className="pr-ico">₮</span><span>USDT</span><span>10,348.28</span><span>$10,348.28</span><span className="up">+2.54%</span></div>
        <div><span className="pr-ico btc">₿</span><span>BTC</span><span>0.0762</span><span>$7,969.82</span><span className="up">+1.57%</span></div>
      </div>
    </div>
  );
}

function PreviewPositions() {
  return (
    <div className="preview-card preview-pos" aria-hidden="true">
      <div className="preview-head">
        <span>Open positions</span>
        <span className="preview-badge">Preview</span>
      </div>
      <div className="preview-pos-head"><span>Market</span><span>Side</span><span>Size</span><span>Unrealised</span></div>
      {[
        { sym: 'BTC', side: 'LONG', size: '0.042', pnl: '+$124.80', up: true },
        { sym: 'ETH', side: 'SHORT', size: '1.25', pnl: '-$42.15', up: false },
        { sym: 'SOL', side: 'LONG', size: '18.4', pnl: '+$88.40', up: true },
      ].map((row) => (
        <div className="preview-pos-row" key={row.sym}>
          <span className="pr-sym"><CoinIcon symbol={`${row.sym}USDT`} size={22} />{row.sym}</span>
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

function AllocationDonut({ rows, total }) {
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
        <div className="v num">{fmtCompact(total)}</div>
        <div className="s">USD</div>
      </div>
    </div>
  );
}

export default function DashboardDetails() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { confirm } = useConfirm();
  const [summary, setSummary] = useState(null);
  const [summaryError, setSummaryError] = useState('');
  const [futures, setFutures] = useState(null);
  const [orders, setOrders] = useState(null);
  const [binance, setBinance] = useState(null);
  const [binanceAssets, setBinanceAssets] = useState(null);
  const [binancePositions, setBinancePositions] = useState(null);
  const [binanceOrders, setBinanceOrders] = useState(null);
  const [strategies, setStrategies] = useState([]);
  const [performance, setPerformance] = useState({ bot: {}, backtest: {} });
  const [perfMode, setPerfMode] = useState('bot');
  const [allocMarket, setAllocMarket] = useState('all');
  const [calendar, setCalendar] = useState({});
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

  const loadSummary = useCallback(async () => {
    try {
      const d = await api.get('/api/dashboard/summary');
      setSummary(d);
      setSummaryError('');
    } catch (e) {
      setSummaryError(e.message);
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
      setStrategies(list);
    } catch { /* empty */ }
  }, []);
  const loadPerformance = useCallback(async () => {
    try {
      const d = await api.get('/api/strategy/performance');
      setPerformance({ bot: d?.bot || {}, backtest: d?.backtest || {} });
    } catch { /* keep the last snapshot */ }
  }, []);
  const loadCalendar = useCallback(async () => {
    try {
      const d = await api.get('/api/pnl-calendar');
      setCalendar(d?.data || {});
    } catch { setCalendar({}); }
  }, []);
  // Binance is a first-class connection: when it is linked, the dashboard
  // reads its real equity, assets, positions and orders directly.
  const loadBinance = useCallback(async (attempt = 0) => {
    try {
      const store = await api.get('/api/binance-store');
      if (!store?.connected) { setBinance({ connected: false }); return; }
      setBinance({ connected: true, testnet: Boolean(store.testnet) });
      const [assets, pos, ord] = await Promise.all([
        api.get('/api/binance/terminal/assets').catch(() => null),
        api.get('/api/binance/terminal/positions').catch(() => null),
        api.get('/api/binance/terminal/orders').catch(() => null),
      ]);
      // Keep the last good account snapshot if one endpoint blips; a first
      // load retries briefly instead of showing a zeroed account.
      if (assets) setBinanceAssets(assets);
      if (pos) setBinancePositions(pos.positions || []);
      if (ord) setBinanceOrders(ord.orders || []);
      if (!assets && attempt < 2) setTimeout(() => loadBinance(attempt + 1), 1400);
    } catch {
      if (attempt < 2) setTimeout(() => loadBinance(attempt + 1), 1400);
      else setBinance((prev) => (prev?.connected ? prev : { connected: false }));
    }
  }, []);

  const refreshPositions = useCallback(async () => {
    await Promise.allSettled([loadSummary(), loadFutures(), loadOrders(), loadBinance()]);
  }, [loadSummary, loadFutures, loadOrders, loadBinance]);

  useEffect(() => {
    loadSummary(); loadFutures(); loadOrders(); loadStrategies(); loadPerformance(); loadCalendar(); loadBinance();
    const a = setInterval(loadSummary, 15000);
    const b = setInterval(loadCalendar, 60000);
    const c = setInterval(loadBinance, 20000);
    const d = setInterval(loadPerformance, 60000);
    return () => { clearInterval(a); clearInterval(b); clearInterval(c); clearInterval(d); };
  }, [loadSummary, loadFutures, loadOrders, loadStrategies, loadPerformance, loadCalendar, loadBinance]);

  // Manual Binance terminal trades + daily P&L, used by the history tab and
  // the equity curve. Loaded once, then refreshed every minute.
  useEffect(() => {
    if (!binance?.connected) return undefined;
    let cancelled = false;
    let timer = null;
    const load = () => {
      api.get('/api/binance/terminal/history?days=90')
        .then((data) => {
          if (cancelled || !data?.ok) return;
          setExchangeTrades(data.trades || []);
          setExchangeDaily(data.daily || {});
        })
        .catch(() => { /* keep the previous snapshot */ });
    };
    load();
    timer = setInterval(load, 60000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [binance?.connected]);

  // Top movers for the Coins panel. Public Binance futures ticker, filtered to
  // liquid USDT perpetuals so tiny symbols do not dominate the list.
  useEffect(() => {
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
  }, []);

  const coinsShown = useMemo(() => {
    const sorted = [...topCoins].sort((a, b) => (coinMode === 'gainers' ? b.change - a.change : a.change - b.change));
    return sorted.slice(0, 10);
  }, [topCoins, coinMode]);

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

  const name = user?.firstName || user?.name || 'Trader';
  const binanceConnected = Boolean(binance?.connected);
  const balance = summary?.balance;
  const bybitConnected = Boolean(balance?.connected);
  const connected = binanceConnected || bybitConnected;
  const exchangeName = binanceConnected ? 'Binance' : bybitConnected ? 'Bybit' : '';
  const positions = binanceConnected ? (binancePositions || []) : (futures?.positions || []);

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
      const result = await api.post('/api/dashboard/close-position', {
        symbol: position.symbol,
        exchange: binanceConnected ? 'binance' : 'bybit',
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
    let closed = 0;
    const errors = [];
    for (const position of positions) {
      try {
        const result = await api.post('/api/dashboard/close-position', {
          symbol: position.symbol,
          exchange: binanceConnected ? 'binance' : 'bybit',
        });
        if (result?.ok === false) throw new Error(result?.error || 'Close failed');
        closed += 1;
      } catch (error) {
        errors.push(`${position.symbol}: ${error.message}`);
      }
    }
    setClosingPositions(false);
    setPositionMsg(errors.length
      ? { tone: 'bad', text: `Closed ${closed}. ${errors.join(' · ')}` }
      : { tone: 'ok', text: `Close orders sent for ${closed} position${closed === 1 ? '' : 's'}` });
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
  const orderCount = binanceConnected ? (binanceOrders?.length || 0) : (orders?.orders?.length || 0);
  const coins = binanceConnected ? (binanceAssets?.coins || []) : (balance?.coins || []);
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
    const botRows = botTrades.map((t) => ({
      ...t,
      size: t.quantity,
      price: t.exitPrice || t.entryPrice,
      pnl: t.pnl,
      stamp: t.closedAt || t.openedAt,
    }));
    return [...openRows, ...exchangeRows, ...botRows]
      .sort((a, b) => (Number(b.stamp) || 0) - (Number(a.stamp) || 0));
  }, [positions, exchangeTrades, botTrades]);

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
  const total = binanceConnected ? num(binanceAssets?.equity) : num(balance?.total);
  const available = binanceConnected ? num(binanceAssets?.available) : num(balance?.available);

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

  const marginEquity = binanceConnected ? num(binanceAssets?.futures?.equity) : num(balance?.total);
  const marginAvailable = binanceConnected ? num(binanceAssets?.futures?.available) : num(balance?.available);
  const margins = {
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
      rows.push(['balance', connected ? 'Live account' : 'No account', '', '', '', '', total]);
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

      {!connected && (
        <section className="card balance-empty-card">
          <EmptySplit
            icon="fa-wallet"
            title="No balance yet"
            text="Connect your exchange account to see your balance, allocation and live equity in one place."
            cta="Connect exchange account"
            to="/settings"
            preview={<PreviewBalance />}
          />
        </section>
      )}

      <div className="grid g-12">
        <section className={`card ${connected ? 'col-8' : 'col-12'}`}>
          <div className="card-head">
            <div>
              <div className="card-title">Portfolio performance</div>
              <div className="card-sub">Equity curve · {hasDaily ? 'closed P&L' : positions.length ? 'open P&L' : 'no P&L history yet'}</div>
            </div>
            <div className="seg" role="group" aria-label="Range">
              {['1D', '7D', '30D', '1Y'].map((r) => (
                <button key={r} type="button" className={range === r ? 'active' : ''} onClick={() => setRange(r)}>{r}</button>
              ))}
            </div>
          </div>
          <div className="card-body">
            <div className="perf-head">
              <div>
                <div className="perf-value num">{connected ? fmtMoney(total) : '—'}</div>
                <div className="perf-meta">
                  <span className={`delta ${changeValue >= 0 ? 'up' : 'down'}`}>
                    <i className={`fa-solid fa-arrow-${changeValue >= 0 ? 'up-right' : 'down-right'}`} />{fmtPnl(changeValue)}
                  </span>
                  <span className="pill accent">{fmtPct(changePct)}</span>
                  <span>{range === '1D' ? 'today' : range === '7D' ? '7 days' : range === '1Y' ? '1 year' : '30 days'}</span>
                </div>
              </div>
              <div className="legend">
                <span style={{ color: 'var(--cyan)' }}><i />Equity</span>
                {compareBtc && btcBench?.ok && (
                  <span className="legend-bench"><i />BTC buy &amp; hold</span>
                )}
                <button
                  type="button"
                  className={`legend-toggle${compareBtc ? ' active' : ''}`}
                  onClick={() => setCompareBtc((v) => !v)}
                  disabled={!showEquityCurve}
                  aria-pressed={compareBtc}
                  title="Compare this equity curve with simply buying and holding BTC over the same window"
                >
                  <i className="fa-brands fa-bitcoin" />
                  {compareBtc ? (btcBench === null ? 'Loading BTC…' : btcBench.ok ? 'Hide BTC' : 'BTC unavailable') : 'Compare BTC'}
                </button>
              </div>
            </div>
            {showEquityCurve ? (
              <EquityCurve
                values={equityWindow.values}
                dates={equityWindow.dates}
                range={range}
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
                preview={<PreviewBalance />}
              />
            )}
            <div className="perf-foot">
              <div><div className="k">Available</div><div className="v">{connected ? fmtMoney(available) : '—'}</div></div>
              <div><div className="k">Margin used</div><div className="v">{connected ? fmtMoney(margins.used) : '—'}</div></div>
              <div>
                <div className="k">Margin usage</div>
                <div className="row gap-8" style={{ marginTop: 7 }}>
                  <div className="progress grow" style={{ width: 100 }}><i style={{ width: `${Math.min(100, margins.usedPct)}%` }} /></div>
                  <span className="v" style={{ fontSize: 11 }}>{margins.usedPct.toFixed(1)}%</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        {connected && (
        <section className="card col-4">
          <div className="card-head">
            <div>
              <div className="card-title">Allocation</div>
              <div className="card-sub">
                {allocation.length
                  ? (binanceConnected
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
                <button type="button" className={allocMarket === 'all' ? 'active' : ''} onClick={() => setAllocMarket('all')}>All</button>
                <button type="button" className={allocMarket === 'spot' ? 'active' : ''} onClick={() => setAllocMarket('spot')} disabled={!binanceAssets?.spot} title="Spot wallet assets">Spot</button>
                <button type="button" className={allocMarket === 'futures' ? 'active' : ''} onClick={() => setAllocMarket('futures')} disabled={!binanceAssets?.futures} title="Futures margin assets">Futures</button>
              </div>
            )}
            <div className="alloc-body">
              <AllocationDonut rows={allocation} total={allocationTotal} />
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
                    <span className="a">{fmtCompact(row.usd)}</span>
                  </div>
                ))}
                {!allocation.length && <div className="tiny dim">No assets yet.</div>}
              </div>
            </div>
            {binanceConnected && allocMarket === 'futures' && futuresExtraCoins.length > 0 && (
              <div className="alloc-note">
                Futures wallet also holds {futuresExtraCoins.map((coin) => `${coin.coin} ${fmtCompact(coin.usdValue)}`).join(' · ')} — not counted toward futures equity.
              </div>
            )}
            <div className="row-between" style={{ marginTop: 16, paddingTop: 12, borderTop: '1px solid var(--border-subtle)' }}>
              <span className="tiny dim">Stablecoin buffer</span>
              {displayCoins.length
                ? <span className={`pill dot ${stablePct >= 15 ? 'up' : 'warn'}`}>{stablePct >= 15 ? 'Healthy' : 'Low'} · {stablePct.toFixed(1)}%</span>
                : <span className="tiny dim">No balance</span>}
            </div>
            <div className="row-between" style={{ marginTop: 12 }}>
              <div><div className="tiny dim">Unrealised P&amp;L</div><div className={`num ${openPnl >= 0 ? 'up' : 'down'}`} style={{ fontSize: 13, marginTop: 4 }}>{fmtPnl(openPnl)}</div></div>
              <div className="ta-right"><div className="tiny dim">Today</div><div className="num" style={{ fontSize: 13, marginTop: 4 }}>{fmtPnl(todayPnl)}</div></div>
            </div>
            <div style={{ marginTop: 12 }}>
              <div className="mini-stat" style={{ padding: '7px 0' }}><span className="k">Buying power</span><span className="v">{connected ? fmtMoney(available) : '—'}</span></div>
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
                {posView === 'open'
                  ? `${positions.length} open · ${fmtPnl(openPnl)} unrealised`
                  : `${historyTrades.length} recorded trades`}
              </div>
            </div>
            <div className="row gap-6">
              <div className="seg positions-view" role="group" aria-label="Trades view">
                <button type="button" className={posView === 'open' ? 'active' : ''} onClick={() => setPosView('open')}>Open</button>
                <button type="button" className={posView === 'history' ? 'active' : ''} onClick={() => setPosView('history')}>History</button>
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
          <div className="table-wrap" style={{ paddingBottom: 8 }}>
            {historyLoading ? (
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
                            {t.source === 'binance' ? side : (isLong ? 'LONG' : 'SHORT')}
                          </span>
                        </td>
                        <td className="r mono">{t.size != null ? Number(t.size).toFixed(4) : '—'}</td>
                        <td className="r mono">{fmtPrice(t.price)}</td>
                        <td className={`r mono ${pnl >= 0 ? 'up' : 'down'}`}>{fmtPnl(pnl)}</td>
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
          ) : positions.length ? (
          <div className="table-wrap" style={{ paddingBottom: 8 }}>
            <table className="tbl">
              <thead>
                <tr>
                  <th>Market</th><th>Side</th><th className="r">Size</th><th className="r">Entry</th>
                  <th className="r">Mark</th><th className="r">Unrealised</th><th className="r">Liq.</th><th />
                </tr>
              </thead>
              <tbody>
                {pagePositions.map((p) => {
                  const pnl = num(p.unrealisedPnl);
                  const isLong = p.side === 'Buy' || p.side === 'LONG';
                  const pnlPct = p.pnlPercent != null
                    ? num(p.pnlPercent)
                    : (p.avgPrice && p.size ? (pnl / (num(p.avgPrice) * num(p.size))) * 100 : null);
                  return (
                    <tr key={`${p.symbol}-${p.side}`}>
                      <td>
                        <div className="coin">
                          <CoinIcon symbol={p.symbol} />
                          <div>
                            <div className="coin-name">{coinBase(p.symbol)}</div>
                            <div className="coin-ticker">{p.symbol} · {p.leverage || 1}x</div>
                          </div>
                        </div>
                      </td>
                      <td><span className={`pos-side ${isLong ? 'long' : 'short'}`}>{isLong ? 'LONG' : 'SHORT'}</span></td>
                      <td className="r mono">{parseFloat(p.size).toFixed(3)}</td>
                      <td className="r mono muted">{fmtPrice(p.avgPrice)}</td>
                      <td className="r mono">{fmtPrice(p.markPrice)}</td>
                      <td className={`r mono ${pnl >= 0 ? 'up' : 'down'}`}>
                        {fmtPnl(pnl)}
                        <span className={`delta ${pnl >= 0 ? 'up' : 'down'}`} style={{ display: 'block', fontSize: 10 }}>
                          {pnlPct == null ? '—' : fmtPct(pnlPct)}
                        </span>
                      </td>
                      <td className="r mono dim">{p.liqPrice ? fmtPrice(p.liqPrice) : '—'}</td>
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
              preview={<PreviewPositions />}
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
              <div className="card-title">Coins</div>
              <div className="card-sub">Top 10 · 24h change</div>
            </div>
            <div className="seg coins-seg" role="group" aria-label="Coin movers">
              <button type="button" className={coinMode === 'gainers' ? 'active' : ''} onClick={() => setCoinMode('gainers')}>Gainers</button>
              <button type="button" className={coinMode === 'losers' ? 'active' : ''} onClick={() => setCoinMode('losers')}>Losers</button>
            </div>
          </div>
          <div className="card-body coins-body">
            {coinsShown.length ? coinsShown.map((row) => (
              <Link className="coin-row" to={`/terminal?symbol=${row.symbol}`} key={row.symbol}>
                <CoinIcon symbol={row.symbol} size={24} />
                <span className="coin-main">
                  <strong>{coinBase(row.symbol)}</strong>
                  <small>USDT · Vol {fmtCompact(row.volume)}</small>
                </span>
                <span className="coin-price">{fmtPrice(row.price)}</span>
                <span className={`coin-chg ${row.change >= 0 ? 'up' : 'down'}`}>{fmtPct(row.change)}</span>
              </Link>
            )) : (
              <div className="coin-loading">Loading market movers…</div>
            )}
          </div>
        </section>
      </div>

      <div className="grid g-12">
        <section className="card col-7">
          <div className="card-head">
            <div>
              <div className="card-title">Strategy performance</div>
              <div className="card-sub">Saved strategies · {perfMode === 'bot' ? 'bot results' : 'latest backtest'}</div>
            </div>
            <Link className="card-link" to="/strategies">All strategies<i className="fa-solid fa-chevron-right" /></Link>
          </div>
          <div className="card-body" style={{ paddingTop: 10 }}>
            <div className="strategy-perf-tabs">
              <div className="seg" role="group" aria-label="Strategy performance source">
                <button type="button" className={perfMode === 'bot' ? 'active' : ''} onClick={() => setPerfMode('bot')}>Bot</button>
                <button type="button" className={perfMode === 'backtest' ? 'active' : ''} onClick={() => setPerfMode('backtest')}>Backtest</button>
              </div>
            </div>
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
                    <div className={`num ${state}`} style={{ fontSize: 13 }}>{fmtPnl(net)}</div>
                    <div className="tiny dim">
                      {`${trades} trade${trades === 1 ? '' : 's'}${Number.isFinite(winRate) ? ` · ${winRate.toFixed(0)}% win` : ''}`}
                    </div>
                  </div>
                </div>
              );
            })}
            {!strategies.length && (
              <div className="dash-empty" style={{ padding: '30px 6px' }}>
                No strategies saved yet. <Link to="/strategy">Build one →</Link>
              </div>
            )}
          </div>
        </section>

        <section className="card col-5">
          <div className="card-head">
            <div>
              <div className="card-title">Daily P&amp;L</div>
              <div className="card-sub">This week · {positions.length ? 'closed + open' : 'closed trades'}</div>
            </div>
            <div className="row gap-8" style={{ alignItems: 'center' }}>
              <Link className="card-link" to="/journal">Journal<i className="fa-solid fa-chevron-right" /></Link>
              <span className={`pill ${dailyTotal >= 0 ? 'up' : 'down'}`}>{fmtPnl(dailyTotal)}</span>
            </div>
          </div>
          <div className="card-body" style={{ paddingTop: 22 }}>
            {hasPnlActivity ? (
            <div className="pnl-bars" aria-label="Daily profit and loss bar chart">
              {daily.map((d) => {
                const from = `${d.key}T00:00`;
                const to = `${d.key}T23:59`;
                return (
                  <Link
                    className="pnl-col"
                    key={d.d}
                    to={`/journal?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&basis=closed`}
                    title={`${d.key}: ${fmtPnl(d.v)} — open this day in Journal`}
                    aria-label={`${d.d} ${d.key}, ${fmtPnl(d.v)} — open in Journal`}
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
              <div><div className="tiny dim">Best day</div><div className="num up" style={{ fontSize: 12, marginTop: 3 }}>{fmtPnl(bestDay)}</div></div>
              <div><div className="tiny dim">Worst day</div><div className="num down" style={{ fontSize: 12, marginTop: 3 }}>{fmtPnl(worstDay)}</div></div>
              <div><div className="tiny dim">Green days</div><div className="num" style={{ fontSize: 12, marginTop: 3 }}>{greenDays} / 7</div></div>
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
        exchange={binanceConnected ? 'binance' : 'bybit'}
        creds={null}
        clockOffset={0}
        serverSide
        onClose={() => setEditingPosition(null)}
        onSaved={refreshPositions}
      />
    </div>
  );
}
