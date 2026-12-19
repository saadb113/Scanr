import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { api } from '../api/client';
import './DashboardV2.css';

// Load the three.js scene in its own chunk only after the dashboard paints.
const GarageScene = lazy(() => import('../components/dashboard/GarageScene'));
// The sections below the hero (equity curve, allocation, positions, coin
// details…) are a separate chunk, fetched only when the hero is about to scroll
// out of view — the first screen needs neither their code nor their requests.
const DashboardDetails = lazy(() => import('./DashboardDetails'));

// Mounts its children when the placeholder is scrolled near — or after a short
// idle delay — so the hero paints and its data requests go out first, while the
// sections below the fold are still ready by the time the user scrolls to them.
function BelowFold({ children, minHeight = 640 }) {
  const ref = useRef(null);
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (show) return undefined;
    const node = ref.current;
    // Load the below-the-fold dashboard only when the user actually scrolls
    // toward it (with a 300px head start). No idle auto-mount: previously the
    // heavy details/charts chunk fetched and rendered while the 3D hero was
    // still animating, making the first screen feel sluggish.
    if (!node || typeof IntersectionObserver === 'undefined') {
      setShow(true);
      return undefined;
    }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { setShow(true); io.disconnect(); }
    }, { rootMargin: '300px 0px', threshold: 0 });
    io.observe(node);
    return () => io.disconnect();
  }, [show]);
  return (
    <div ref={ref} style={show ? undefined : { minHeight }}>
      {show ? children : null}
    </div>
  );
}

// Dashboard — fullscreen "Trader's Garage" hero section (kept inside one viewport)
// followed by the rest of the dashboard sections (equity curve, allocation,
// open positions, coins, strategy performance, daily P&L) below the fold.

const CAR_PRICE = 164500; // 2026 Porsche 911 Carrera 4S Coupe — US MSRP (excl. delivery)
const PAINTS = [
  { name: 'GT Silver', hex: '#b7bcc4' },
  { name: 'Gentian Blue', hex: '#1e4385' },
  { name: 'Carmine Red', hex: '#b0172a' },
  { name: 'Racing Yellow', hex: '#f2c232' },
  { name: 'Jet Black', hex: '#171a21' },
];

// Last dashboard snapshot, kept per signed-in user for this browser tab. It
// lets the stat cards paint immediately on a return visit (then refresh in the
// background) instead of flashing dashes and "Loading balance…".
const DASH_CACHE_PREFIX = 'scanr.dashboard.snapshot.v1';
let dashMemSnapshot = null;
function readDashCache(key) {
  if (dashMemSnapshot && dashMemSnapshot.key === key) return dashMemSnapshot.data;
  try {
    const raw = window.sessionStorage.getItem(key);
    if (raw) {
      const data = JSON.parse(raw);
      if (data && typeof data === 'object') {
        dashMemSnapshot = { key, data };
        return data;
      }
    }
  } catch { /* storage unavailable or corrupt */ }
  return null;
}
function saveDashCache(key, data) {
  dashMemSnapshot = { key, data };
  try { window.sessionStorage.setItem(key, JSON.stringify(data)); } catch { /* quota */ }
}

function DashSkel({ width = 72, height = 14, className = '' }) {
  return <span className={`stat-skel ${className}`} style={{ width, height }} aria-hidden="true" />;
}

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

export default function Dashboard() {
  const { user } = useAuth();
  const cacheKey = `${DASH_CACHE_PREFIX}:${user?.id || user?._id || user?.email || 'me'}`;
  const cachedRef = useRef(undefined);
  if (cachedRef.current === undefined) cachedRef.current = readDashCache(cacheKey);
  const cached = cachedRef.current || {};
  const [summary, setSummary] = useState(() => cached.summary ?? null);
  const [futures, setFutures] = useState(() => cached.futures ?? null);
  const [binance, setBinance] = useState(() => cached.binance ?? null);
  const [binanceAssets, setBinanceAssets] = useState(() => cached.binanceAssets ?? null);
  const [binancePositions, setBinancePositions] = useState(() => cached.binancePositions ?? null);
  const [calendar, setCalendar] = useState(() => cached.calendar ?? {});
  const [calendarReady, setCalendarReady] = useState(() => Boolean(cached.calendarReady));
  const [exchangeDaily, setExchangeDaily] = useState(() => cached.exchangeDaily ?? {});
  const [botTrades, setBotTrades] = useState(() => cached.botTrades ?? null);
  const [tradesReady, setTradesReady] = useState(() => Boolean(cached.tradesReady));
  const [paint, setPaint] = useState('#b0172a');
  const [sceneReady, setSceneReady] = useState(() => Boolean(cached.cachedAt));

  // Don't let WebGL / model loading block first paint + data fetches: warm up
  // the 3D scene only after the first account snapshot has arrived (or 1.5s at
  // the latest), then in browser idle time.
  const sceneStartedRef = useRef(false);
  const hasSummary = summary !== null;
  const hasFutures = futures !== null;
  const hasBinance = binance !== null;
  useEffect(() => {
    if (sceneReady || sceneStartedRef.current) return undefined;
    let idleId = null;
    let timerId = null;
    let capId = null;
    const start = () => {
      if (sceneStartedRef.current) return;
      sceneStartedRef.current = true;
      setSceneReady(true);
    };
    const schedule = () => {
      if ('requestIdleCallback' in window) idleId = window.requestIdleCallback(start, { timeout: 500 });
      else timerId = window.setTimeout(start, 60);
    };
    if (hasSummary || hasFutures || hasBinance) schedule();
    else capId = window.setTimeout(schedule, 1500);
    return () => {
      if (idleId != null && 'cancelIdleCallback' in window) window.cancelIdleCallback(idleId);
      if (timerId != null) window.clearTimeout(timerId);
      if (capId != null) window.clearTimeout(capId);
    };
  }, [hasSummary, hasFutures, hasBinance, sceneReady]);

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
    } catch { /* keep last snapshot */ }
    finally { setCalendarReady(true); }
  }, []);
  const loadBotTrades = useCallback(async () => {
    try {
      const d = await api.get('/api/strategy/bot/trades');
      setBotTrades(d?.trades || []);
    } catch { setBotTrades((prev) => prev || []); }
    finally { setTradesReady(true); }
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
    const visible = () => document.visibilityState !== 'hidden';
    // All feeds start together on mount; polling pauses while the tab is hidden
    // (no wasted requests/CPU in the background) and refreshes on return.
    loadSummary(); loadFutures(); loadCalendar(); loadBotTrades(); loadBinance();
    const every = (fn, ms) => setInterval(() => { if (visible()) fn(); }, ms);
    const timers = [
      every(loadSummary, 15000),
      every(loadFutures, 15000),
      every(loadCalendar, 60000),
      every(loadBotTrades, 60000),
      every(loadBinance, 20000),
    ];
    const onVisible = () => { if (visible()) { loadSummary(); loadFutures(); } };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      timers.forEach(clearInterval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [loadSummary, loadFutures, loadCalendar, loadBotTrades, loadBinance]);

  // Persist the latest snapshot so the next visit paints real numbers at once.
  useEffect(() => {
    if (summary === null && futures === null && binance === null) return undefined;
    const id = window.setTimeout(() => {
      saveDashCache(cacheKey, {
        summary, futures, binance, binanceAssets, binancePositions,
        calendar, calendarReady, exchangeDaily, botTrades, tradesReady, cachedAt: Date.now(),
      });
    }, 150);
    return () => window.clearTimeout(id);
  }, [cacheKey, summary, futures, binance, binanceAssets, binancePositions, calendar, calendarReady, exchangeDaily, botTrades, tradesReady]);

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
    timer = setInterval(() => { if (document.visibilityState !== 'hidden') load(); }, 60000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [binance?.connected]);

  const name = user?.firstName || user?.name || 'Trader';
  const binanceConnected = Boolean(binance?.connected);
  const balance = summary?.balance;
  const bybitConnected = Boolean(balance?.connected);
  const connected = binanceConnected || bybitConnected;
  const booting = summary === null && futures === null && binance === null;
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
        {sceneReady ? (
          <Suspense fallback={<div className="dashv2-scene" aria-hidden="true" />}>
            <GarageScene paint={paint} />
          </Suspense>
        ) : (
          <div className="dashv2-scene" aria-hidden="true" />
        )}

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
                  <span className="stat-tag">{connected ? (modeLabel === 'Testnet' ? 'TESTNET' : 'LIVE') : booting ? 'SYNCING' : 'OFFLINE'}</span>
                </div>
                <div className="stat-value">{showTotal ? fmtMoney(total) : (connected || booting) ? <DashSkel width={112} height={24} className="stat-skel-value" /> : '—'}</div>
                <div className="stat-meta">
                  {showTotal ? (
                    <>
                      <span className={`delta${changeValue < 0 ? ' down' : ''}`}>
                        <i className={`fa-solid fa-arrow-${changeValue >= 0 ? 'up-right' : 'down-right'}`} />{fmtPct(changePct)}
                      </span>
                      <span>this month</span>
                    </>
                  ) : (connected || booting) ? (
                    <DashSkel width={136} height={12} />
                  ) : (
                    <span>No account connected</span>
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
                  {positionsReady ? fmtPnl(openPnl) : booting ? <DashSkel width={96} height={24} className="stat-skel-value" /> : '—'}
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
                <div className="stat-value">{(booting || !calendarReady) ? <DashSkel width={86} height={24} className="stat-skel-value" /> : last30.rate == null ? '—' : `${last30.rate.toFixed(1)}%`}</div>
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
                    <span>{exchangeName ? `${exchangeName} account` : booting ? 'Checking account…' : 'No exchange connected'}</span><span className="dot" />
                    <span>{connected ? modeLabel : booting ? 'Syncing…' : 'Connect in Settings'}</span><span className="dot" />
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
                  {hasPnl ? signedMoney(activePnl) : <DashSkel width={108} height={24} className="stat-skel-value" />}
                </div>
                <div className="stat-viz">
                  <div className="mini-track"><i style={{ width: `${pct.toFixed(1)}%` }} /></div>
                  <div className="mini-scale"><span>{hasPnl ? `${pct.toFixed(1)}% funded` : <DashSkel width={64} height={10} />}</span><span>$164.5k goal</span></div>
                </div>
                <div className="stat-meta">
                  {hasPnl ? (
                    <>
                      <span>{closedTrades.length} closed bot trade{closedTrades.length === 1 ? '' : 's'}</span>
                      <span>·</span><span>fees included</span>
                    </>
                  ) : <DashSkel width={150} height={12} />}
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
                    {!hasPnl ? 'SYNCING' : remaining <= 0 ? 'UNLOCKED' : `${remainingPct.toFixed(1)}% TO GO`}
                  </span>
                </div>
                <div className={`stat-value ${remaining <= 0 && hasPnl ? 'up' : 'accent'}`}>
                  {hasPnl ? money(remaining) : <DashSkel width={116} height={24} className="stat-skel-value" />}
                </div>
                <div className="stat-viz">
                  <div className="mini-track"><i style={{ width: `${remainingPct.toFixed(1)}%` }} /></div>
                  <div className="mini-scale"><span>Remaining to unlock</span><span>$164,500</span></div>
                </div>
                <div className="stat-meta">
                  {hasPnl ? <span>{remaining <= 0 ? 'The keys are yours' : 'Keep the bots green'}</span> : <DashSkel width={128} height={12} />}
                </div>
              </article>
            </div>
          </div>
        </div>
      </section>

      <BelowFold minHeight={640}>
        <Suspense fallback={<div style={{ minHeight: 420 }} />}>
          <DashboardDetails />
        </Suspense>
      </BelowFold>
    </div>
  );
}
