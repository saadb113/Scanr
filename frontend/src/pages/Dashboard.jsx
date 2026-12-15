import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { api } from '../api/client';
import GarageScene from '../components/dashboard/GarageScene';
import DashboardDetails from './DashboardDetails';
import './DashboardV2.css';

// Dashboard — fullscreen "Trader's Garage" hero section (kept inside one viewport)
// followed by the rest of the dashboard sections (equity curve, allocation,
// open positions, coins, strategy performance, daily P&L) below the fold.

const CAR_PRICE = 164500; // 2026 Porsche 911 Carrera 4S Coupe — US MSRP (excl. delivery)
const PAINTS = [
  { name: 'GT Silver', hex: '#b9bdc7' },
  { name: 'Gentian Blue', hex: '#173a8a' },
  { name: 'Carmine Red', hex: '#a80f24' },
  { name: 'Racing Yellow', hex: '#e3b23c' },
  { name: 'Jet Black', hex: '#101218' },
];

const num = (v) => Number(v) || 0;
const dayKey = (d) => {
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
};

function fmtMoney(n, dec = 2) {
  if (n == null || Number.isNaN(Number(n))) return '—';
  return `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec })}`;
}
function money(n) {
  return `$${Math.round(Math.abs(Number(n) || 0)).toLocaleString('en-US')}`;
}
function signedMoney(n) {
  const v = Number(n) || 0;
  return `${v >= 0 ? '+$' : '-$'}${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
function fmtPct(n, dec = 2) {
  if (n == null || Number.isNaN(Number(n))) return '—';
  const v = Number(n);
  return `${v >= 0 ? '+' : ''}${v.toFixed(dec)}%`;
}
function fmtPnl(n) {
  const v = num(n);
  return (v >= 0 ? '+$' : '-$') + Math.abs(v).toFixed(2);
}

function Clock() {
  const [text, setText] = useState('');
  useEffect(() => {
    const tick = () => setText(new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: true }));
    tick();
    const id = setInterval(tick, 30000);
    return () => clearInterval(id);
  }, []);
  return <span className="num">{text} PKT</span>;
}

// Real equity window: today's equity is walked backwards using the daily P&L
// calendar. Days without closed trades carry the same equity, so a quiet
// account shows a flat line rather than invented movement.
function buildEquityWindow(calendar, total, daysCount, openPnl = 0) {
  const pnls = [];
  let rangePnl = 0;
  const today = new Date();
  for (let i = daysCount - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    const p = Number(calendar?.[dayKey(d)]?.pnl) || 0;
    pnls.push(p);
    rangePnl += p;
  }
  if (openPnl) {
    pnls[pnls.length - 1] += openPnl;
    rangePnl += openPnl;
  }
  let eq = total - rangePnl;
  const values = pnls.map((p) => { eq += p; return eq; });
  return { values, pnl: rangePnl };
}

function EquitySpark({ values, dim = false }) {
  const W = 220;
  const H = 34;
  const top = 3;
  const bot = 3;
  const vals = Array.isArray(values) && values.length ? values : [0, 0];
  const n = Math.max(2, vals.length);
  let min = Math.min(...vals);
  let max = Math.max(...vals);
  if (!Number.isFinite(min) || !Number.isFinite(max)) { min = 0; max = 0; }
  if (max - min < 1e-9) {
    const pad = Math.max(1, Math.abs(max) * 0.001);
    min -= pad; max += pad;
  } else {
    const pad = (max - min) * 0.12;
    min -= pad; max += pad;
  }
  const pts = Array.from({ length: n }, (_, i) => {
    const v = vals[Math.min(i, vals.length - 1)] ?? min;
    const x = (i / (n - 1)) * W;
    const y = top + (1 - (v - min) / (max - min)) * (H - top - bot);
    return [x, y];
  });
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ');
  const area = `${line} L${W} ${H} L0 ${H} Z`;
  const last = pts[pts.length - 1];
  return (
    <svg className="spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true" style={dim ? { opacity: 0.35 } : undefined}>
      <defs>
        <linearGradient id="dv2SparkFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#8B7CFF" stopOpacity=".32" />
          <stop offset="100%" stopColor="#8B7CFF" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="dv2SparkLine" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#8B7CFF" />
          <stop offset="100%" stopColor="#63E6FF" />
        </linearGradient>
      </defs>
      <path d={area} fill="url(#dv2SparkFill)" />
      <path d={line} fill="none" stroke="url(#dv2SparkLine)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={last[0]} cy={last[1]} r="2.6" fill="#63E6FF" />
    </svg>
  );
}

export default function Dashboard() {
  const { user } = useAuth();
  const [summary, setSummary] = useState(null);
  const [futures, setFutures] = useState(null);
  const [binance, setBinance] = useState(null);
  const [binanceAssets, setBinanceAssets] = useState(null);
  const [binancePositions, setBinancePositions] = useState(null);
  const [calendar, setCalendar] = useState({});
  const [exchangeDaily, setExchangeDaily] = useState({});
  const [botTrades, setBotTrades] = useState(null);
  const [paint, setPaint] = useState('#a80f24');

  const loadSummary = useCallback(async () => {
    try { setSummary(await api.get('/api/dashboard/summary')); } catch { /* keep last snapshot */ }
  }, []);
  const loadFutures = useCallback(async () => {
    try { setFutures(await api.get('/api/dashboard/futures-positions')); } catch { setFutures({ positions: [] }); }
  }, []);
  const loadCalendar = useCallback(async () => {
    try {
      const d = await api.get('/api/pnl-calendar');
      setCalendar(d?.data || {});
    } catch { setCalendar({}); }
  }, []);
  const loadBotTrades = useCallback(async () => {
    try {
      const d = await api.get('/api/strategy/bot/trades');
      setBotTrades(d?.trades || []);
    } catch { setBotTrades((prev) => prev || []); }
  }, []);
  const loadBinance = useCallback(async (attempt = 0) => {
    try {
      const store = await api.get('/api/binance-store');
      if (!store?.connected) { setBinance({ connected: false }); return; }
      setBinance({ connected: true, testnet: Boolean(store.testnet) });
      const [assets, pos] = await Promise.all([
        api.get('/api/binance/terminal/assets').catch(() => null),
        api.get('/api/binance/terminal/positions').catch(() => null),
      ]);
      if (assets) setBinanceAssets(assets);
      if (pos) setBinancePositions(pos.positions || []);
      if (!assets && attempt < 2) setTimeout(() => loadBinance(attempt + 1), 1400);
    } catch {
      if (attempt < 2) setTimeout(() => loadBinance(attempt + 1), 1400);
      else setBinance((prev) => (prev?.connected ? prev : { connected: false }));
    }
  }, []);

  useEffect(() => {
    loadSummary(); loadFutures(); loadCalendar(); loadBotTrades(); loadBinance();
    const timers = [
      setInterval(loadSummary, 15000),
      setInterval(loadFutures, 15000),
      setInterval(loadCalendar, 60000),
      setInterval(loadBotTrades, 60000),
      setInterval(loadBinance, 20000),
    ];
    return () => timers.forEach(clearInterval);
  }, [loadSummary, loadFutures, loadCalendar, loadBotTrades, loadBinance]);

  // Manual Binance terminal trades feed the daily P&L calendar too.
  useEffect(() => {
    if (!binance?.connected) return undefined;
    let cancelled = false;
    let timer = null;
    const load = () => {
      api.get('/api/binance/terminal/history?days=90')
        .then((data) => {
          if (cancelled || !data?.ok) return;
          setExchangeDaily(data.daily || {});
        })
        .catch(() => { /* keep previous snapshot */ });
    };
    load();
    timer = setInterval(load, 60000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [binance?.connected]);

  const name = user?.firstName || user?.name || 'Trader';
  const binanceConnected = Boolean(binance?.connected);
  const balance = summary?.balance;
  const bybitConnected = Boolean(balance?.connected);
  const connected = binanceConnected || bybitConnected;
  const exchangeName = binanceConnected ? 'Binance' : bybitConnected ? 'Bybit' : '';
  const positions = binanceConnected ? (binancePositions || []) : (futures?.positions || []);
  const positionsReady = binanceConnected ? binancePositions !== null : futures !== null;

  const total = binanceConnected ? num(binanceAssets?.equity) : num(balance?.total);
  const totalReady = binanceConnected ? Boolean(binanceAssets) : Boolean(summary);
  const showTotal = connected && totalReady;

  const openPnl = useMemo(
    () => positions.reduce((sum, p) => sum + num(p.unrealisedPnl), 0),
    [positions],
  );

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

  const equityWindow = useMemo(
    () => buildEquityWindow(pnlCalendar, total, 30, openPnl),
    [pnlCalendar, total, openPnl],
  );
  const changeValue = equityWindow.pnl;
  const changeBase = total - changeValue;
  const changePct = changeBase > 0 ? (changeValue / changeBase) * 100 : 0;

  const last30 = useMemo(() => {
    let trades = 0;
    let wins = 0;
    const today = new Date();
    for (let i = 0; i < 30; i++) {
      const d = new Date(today);
      d.setDate(today.getDate() - i);
      const day = pnlCalendar?.[dayKey(d)];
      if (day) { trades += Number(day.trades) || 0; wins += Number(day.wins) || 0; }
    }
    return { trades, wins, losses: Math.max(0, trades - wins), rate: trades ? (wins / trades) * 100 : null };
  }, [pnlCalendar]);

  const openPnlBars = useMemo(() => {
    const out = [];
    const today = new Date();
    for (let i = 7; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(today.getDate() - i);
      let v = Number(pnlCalendar?.[dayKey(d)]?.pnl) || 0;
      if (i === 0) v += openPnl;
      out.push(v);
    }
    return out;
  }, [pnlCalendar, openPnl]);
  const maxBar = Math.max(...openPnlBars.map((v) => Math.abs(v)), 1);

  // Trader's Garage goal — net realized P&L across closed bot trades.
  const closedTrades = useMemo(
    () => (botTrades || []).filter((t) => t.status !== 'open'),
    [botTrades],
  );
  const closedPnl = useMemo(
    () => closedTrades.reduce((sum, t) => sum + num(t.pnl), 0),
    [closedTrades],
  );
  const hasPnl = botTrades !== null;
  const activePnl = hasPnl ? closedPnl : 0;

  const progress = Math.max(0, Math.min(1, activePnl / CAR_PRICE));
  const pct = progress * 100;
  const remaining = Math.max(0, CAR_PRICE - Math.max(0, activePnl));
  const remainingPct = Math.max(0, 100 - pct);
  const red = activePnl < 0;

  let headline;
  if (activePnl >= CAR_PRICE) {
    headline = <>You&apos;ve made it — <em>the keys are yours.</em></>;
  } else if (activePnl <= 0) {
    headline = <>You need <em>{money(CAR_PRICE)}</em> to get this 911. Let&apos;s get back to green.</>;
  } else {
    headline = <>You&apos;re <em>{money(remaining)}</em> away from the keys.</>;
  }

  const greeting = (() => {
    const h = new Date().getHours();
    if (h < 12) return 'Good morning';
    if (h < 18) return 'Good afternoon';
    return 'Good evening';
  })();
  const todayLabel = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
  const modeLabel = binanceConnected
    ? (binance?.testnet ? 'Testnet' : 'Live')
    : (balance?.mode === 'testnet' ? 'Testnet' : 'Live');

  return (
    <div className="dashv2-page dashv2">
      <section className="dashv2-hero-section" aria-label="Account overview">
        <GarageScene paint={paint} />

        <div className="dashv2-overlay">
          <div className="dashv2-hero">

            {/* Left rail */}
            <div className="dashv2-rail dashv2-rail-left">
              <article className="stat-card">
                <div className="stat-top">
                  <div className="stat-id">
                    <span className="stat-icon"><i className="fa-solid fa-wallet" /></span>
                    <span className="stat-label">Total Equity</span>
                  </div>
                  <span className="stat-tag">{connected ? (modeLabel === 'Testnet' ? 'TESTNET' : 'LIVE') : 'OFFLINE'}</span>
                </div>
                <div className="stat-value">{showTotal ? fmtMoney(total) : '—'}</div>
                <div className="stat-viz">
                  <EquitySpark values={showTotal ? equityWindow.values : [0, 0]} dim={!showTotal} />
                </div>
                <div className="stat-meta">
                  {showTotal ? (
                    <>
                      <span className={`delta${changeValue < 0 ? ' down' : ''}`}>
                        <i className={`fa-solid fa-arrow-${changeValue >= 0 ? 'up-right' : 'down-right'}`} />{fmtPct(changePct)}
                      </span>
                      <span>this month</span>
                    </>
                  ) : (
                    <span>{connected ? 'Loading balance…' : 'No account connected'}</span>
                  )}
                </div>
              </article>

              <article className="stat-card">
                <div className="stat-top">
                  <div className="stat-id">
                    <span className={`stat-icon ${red ? 'bear' : 'bull'}`}><i className="fa-solid fa-arrow-trend-up" /></span>
                    <span className="stat-label">Open PnL</span>
                  </div>
                  <span className="stat-tag">{positions.length} POS</span>
                </div>
                <div className={`stat-value${openPnl > 0 ? ' up' : openPnl < 0 ? ' down' : ''}`}>
                  {positionsReady ? fmtPnl(openPnl) : '—'}
                </div>
                <div className="stat-viz">
                  <div className="mini-bars" aria-hidden="true">
                    {openPnlBars.map((v, i) => {
                      const cls = v > 0 ? 'hot' : v < 0 ? 'down hot' : '';
                      const h = Math.max(8, (Math.abs(v) / maxBar) * 100);
                      return <span key={i} className={cls} style={{ '--h': `${h}%` }} />;
                    })}
                  </div>
                </div>
                <div className="stat-meta">
                  <span>{positions.length} position{positions.length === 1 ? '' : 's'}</span><span>·</span><span>mark-to-market</span>
                </div>
              </article>

              <article className="stat-card">
                <div className="stat-top">
                  <div className="stat-id">
                    <span className="stat-icon"><i className="fa-solid fa-bullseye" /></span>
                    <span className="stat-label">Winrate</span>
                  </div>
                  <span className="stat-tag">30D</span>
                </div>
                <div className="stat-value">{last30.rate == null ? '—' : `${last30.rate.toFixed(1)}%`}</div>
                <div className="stat-viz">
                  <div className={`mini-track ${last30.rate != null && last30.rate < 50 ? 'bear' : 'bull'}`}>
                    <i style={{ width: `${Math.min(100, last30.rate || 0)}%` }} />
                  </div>
                  <div className="mini-scale">
                    <span>{last30.wins} win{last30.wins === 1 ? '' : 's'}</span><span>·</span><span>{last30.losses} loss{last30.losses === 1 ? '' : 'es'}</span>
                  </div>
                </div>
                <div className="stat-meta">
                  <span>{last30.trades ? `${last30.trades} closed trade${last30.trades === 1 ? '' : 's'}` : 'No closed trades yet'}</span><span>·</span><span>last 30 days</span>
                </div>
              </article>
            </div>

            {/* Center column: greeting + paint at top, car visible through, goal panel bottom */}
            <div className="dashv2-center">
              <div className="dashv2-center-top">
                <div className="dashv2-greeting">
                  <div className="eyebrow"><i className="fa-solid fa-circle" />Overview <span>·</span> <span>{todayLabel}</span></div>
                  <h1 className="page-title">{greeting}, <em>{name}.</em></h1>
                  <div className="page-sub">
                    <span>{exchangeName ? `${exchangeName} account` : 'No exchange connected'}</span><span className="dot" />
                    <span>{connected ? modeLabel : 'Connect in Settings'}</span><span className="dot" />
                    <Clock />
                  </div>
                </div>
                <div className="dashv2-paint" role="group" aria-label="Paint colour">
                  <span>Paint</span>
                  {PAINTS.map((p) => (
                    <button
                      key={p.hex}
                      type="button"
                      className={`dashv2-swatch${paint === p.hex ? ' active' : ''}`}
                      style={{ background: p.hex }}
                      aria-label={p.name}
                      title={p.name}
                      onClick={() => setPaint(p.hex)}
                    />
                  ))}
                </div>
              </div>

              <div className="dashv2-spacer" aria-hidden="true" />

              <div className="dashv2-center-bottom">
                <div className="dashv2-drag-hint"><i className="fa-solid fa-arrows-rotate" />Drag to rotate</div>
                <div className="dashv2-garage-info">
                  <div className="dashv2-garage-eyebrow">
                    <span>2026 Porsche 911 Carrera 4S</span><span className="sep" /><span className="muted">Trader&apos;s Garage</span>
                  </div>
                  <h3 className="dashv2-garage-headline">{hasPnl ? headline : 'Calculating your P&L…'}</h3>
                  <div
                    className="dashv2-progress"
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Number(pct.toFixed(1))}
                    aria-label="Realized profit toward the car"
                  >
                    <i style={{ width: `${pct.toFixed(2)}%` }} />
                  </div>
                  <div className="dashv2-garage-meta">
                    <span>Realized profit toward the car · <b>{hasPnl ? `${pct.toFixed(1)}%` : '—'}</b></span>
                    <span>Goal · <b>$164,500</b></span>
                  </div>
                </div>
              </div>
            </div>

            {/* Right rail */}
            <div className="dashv2-rail dashv2-rail-right">
              <article className="stat-card right-accent">
                <div className="stat-top">
                  <div className="stat-id">
                    <span className={`stat-icon ${activePnl < 0 ? 'bear' : 'bull'}`}><i className="fa-solid fa-check" /></span>
                    <span className="stat-label">Closed PnL</span>
                  </div>
                  <span className="stat-tag">ALL TIME</span>
                </div>
                <div className={`stat-value${activePnl > 0 ? ' up' : activePnl < 0 ? ' down' : ''}`}>
                  {hasPnl ? signedMoney(activePnl) : '—'}
                </div>
                <div className="stat-viz">
                  <div className="mini-track"><i style={{ width: `${pct.toFixed(1)}%` }} /></div>
                  <div className="mini-scale"><span>{pct.toFixed(1)}% funded</span><span>$164.5k goal</span></div>
                </div>
                <div className="stat-meta">
                  <span>{hasPnl ? `${closedTrades.length} closed bot trade${closedTrades.length === 1 ? '' : 's'}` : 'Loading…'}</span>
                  <span>·</span><span>fees included</span>
                </div>
              </article>

              <article className="stat-card right-accent">
                <div className="stat-top">
                  <div className="stat-id">
                    <span className="stat-icon cyan"><i className="fa-solid fa-car-side" /></span>
                    <span className="stat-label">911 Carrera 4S Price</span>
                  </div>
                  <span className="stat-tag">MSRP</span>
                </div>
                <div className="stat-value">$164,500</div>
                <div className="stat-meta">
                  <span>2026 Carrera 4S Coupe</span><span>·</span><span>before taxes &amp; options</span>
                </div>
              </article>

              <article className="stat-card right-accent">
                <div className="stat-top">
                  <div className="stat-id">
                    <span className="stat-icon"><i className="fa-solid fa-flag-checkered" /></span>
                    <span className="stat-label">Still Need</span>
                  </div>
                  <span className="stat-tag">
                    {!hasPnl ? '—' : remaining <= 0 ? 'UNLOCKED' : `${remainingPct.toFixed(1)}% TO GO`}
                  </span>
                </div>
                <div className={`stat-value ${remaining <= 0 && hasPnl ? 'up' : 'accent'}`}>
                  {hasPnl ? money(remaining) : '—'}
                </div>
                <div className="stat-viz">
                  <div className="mini-track"><i style={{ width: `${remainingPct.toFixed(1)}%` }} /></div>
                  <div className="mini-scale"><span>Remaining to unlock</span><span>$164,500</span></div>
                </div>
                <div className="stat-meta">
                  <span>{remaining <= 0 && hasPnl ? 'The keys are yours' : 'Keep the bots green'}</span>
                </div>
              </article>
            </div>
          </div>
        </div>
      </section>

      <DashboardDetails />
    </div>
  );
}
