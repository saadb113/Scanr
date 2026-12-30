import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import OnboardingModal from '../components/onboarding/OnboardingModal';
import GuidedTour from '../components/onboarding/GuidedTour';
import { api } from '../api/client';
import './DashboardV2.css';

// Load the three.js scene in its own chunk only after the dashboard paints.
const GarageScene = lazy(() => import('../components/dashboard/GarageScene'));
// The sections below the hero (equity curve, allocation, positions, coin
// details…) are a separate chunk, fetched only when the hero is about to scroll
// out of view — the first screen needs neither their code nor their requests.
const DashboardDetails = lazy(() => import('./DashboardDetails'));

// On phones/tablets the 3D car is a 680px sticky layer behind the scrolling
// cards. Its visual bottom is the bottom of the circular stage the car sits on,
// which depends on the camera's vertical FOV (the worker widens FOV on narrow
// canvases). Project the stage rim to find that line in CSS pixels so the car
// only starts moving up once the last card row reaches it.
const CAR_SCENE_HEIGHT = 680;
function computeCarBottom(width) {
  const H = CAR_SCENE_HEIGHT;
  const W = Math.max(1, Number(width) || 390);
  const aspect = W / H;
  const fov = (aspect < 1.4 ? Math.min(60, 30 * (1.4 / aspect)) : 30) * Math.PI / 180;
  const cx = 7.75, cy = 3.45, cz = 9.6;
  const tx = 0, ty = 0.62, tz = 0;
  let fx = tx - cx, fy = ty - cy, fz = tz - cz;
  const fl = Math.hypot(fx, fy, fz) || 1;
  fx /= fl; fy /= fl; fz /= fl;
  let rx = -fz, rz = fx;
  const rl = Math.hypot(rx, rz) || 1;
  rx /= rl; rz /= rl;
  const ux = -rz * fy, uy = rz * fx - rx * fz, uz = rx * fy;
  const tanHalf = Math.tan(fov / 2);
  let maxY = 0;
  for (let i = 0; i < 240; i++) {
    const a = (i / 240) * Math.PI * 2;
    const dx = Math.cos(a) * 3.2 - cx;
    const dy = 0.008 - cy;
    const dz = Math.sin(a) * 3.2 - cz;
    const zc = dx * fx + dy * fy + dz * fz;
    const yc = dx * ux + dy * uy + dz * uz;
    const sy = (1 - yc / (zc * tanHalf)) * 0.5 * H;
    if (sy > maxY) maxY = sy;
  }
  return Math.ceil(maxY) + 6;
}

// Mounts its children when the placeholder is scrolled near — or after a short
// idle delay — so the hero paints and its data requests go out first, while the
// sections below the fold are still ready by the time the user scrolls to them.
function BelowFold({ children, minHeight = 640 }) {
  const ref = useRef(null);
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (show) return undefined;
    const node = ref.current;
    // Load the below-the-fold dashboard only when it actually enters the
    // viewport (the hero is one full screen tall, so this is the first scroll).
    // A positive rootMargin here would preload the heavy details chunk and its
    // API calls during the hero's first paint.
    if (!node || typeof IntersectionObserver === 'undefined') {
      setShow(true);
      return undefined;
    }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { setShow(true); io.disconnect(); }
    }, { rootMargin: '0px', threshold: 0 });
    io.observe(node);
    return () => io.disconnect();
  }, [show]);
  return (
    <div ref={ref} className="dashv2-below" style={show ? undefined : { minHeight }}>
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
  { name: 'Gentian Blue', hex: '#1657c4' },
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

function fmtMoney(n, dec = 2, cur = 'USD') {
  if (n == null || Number.isNaN(Number(n))) return '—';
  const code = String(cur || 'USD').toUpperCase();
  const sym = code === 'USD' ? '$' : `${code} `;
  return `${sym}${Number(n).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec })}`;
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
function fmtPnl(n, cur = 'USD') {
  const v = num(n);
  const code = String(cur || 'USD').toUpperCase();
  const sym = code === 'USD' ? '$' : `${code} `;
  return `${v >= 0 ? '+' : '-'}${sym}${Math.abs(v).toFixed(2)}`;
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

function DashboardInner() {
  const { user, activeMode, refreshUser } = useAuth();
  const isForex = activeMode === 'forex';
  const showOnboarding = Boolean(user?.onboarding?.required && !user?.onboarding?.completed);
  const [tourDismissed, setTourDismissed] = useState(false);
  const showTour = Boolean(!tourDismissed && !showOnboarding && user?.onboarding?.tourRequired && !user?.onboarding?.tourCompleted);
  // DASH-04/05: snapshot identity includes the resolved account, and every account
  // change clears the previous account's money before the new one loads.
  const [accountKey, setAccountKey] = useState('');
  const accountKeyRef = useRef('');
  const cacheKey = `${DASH_CACHE_PREFIX}:${user?.id || user?._id || user?.email || 'me'}:${activeMode || 'crypto'}:${accountKey || 'pending'}`;
  const cachedRef = useRef(undefined);
  if (cachedRef.current === undefined) cachedRef.current = readDashCache(cacheKey);
  const cached = cachedRef.current || {};
  const [summary, setSummary] = useState(() => cached.summary ?? null);
  const [futures, setFutures] = useState(() => cached.futures ?? null);
  const [binance, setBinance] = useState(() => cached.binance ?? null);
  const [binanceAssets, setBinanceAssets] = useState(() => cached.binanceAssets ?? null);
  const [binancePositions, setBinancePositions] = useState(() => cached.binancePositions ?? null);
  const [oanda, setOanda] = useState(() => cached.oanda ?? null);
  const [oandaAccount, setOandaAccount] = useState(() => cached.oandaAccount ?? null);
  const [oandaPositions, setOandaPositions] = useState(() => cached.oandaPositions ?? null);
  const [calendar, setCalendar] = useState(() => cached.calendar ?? {});
  const [calendarReady, setCalendarReady] = useState(() => Boolean(cached.calendarReady));
  const [exchangeDaily, setExchangeDaily] = useState(() => cached.exchangeDaily ?? {});
  const [botTrades, setBotTrades] = useState(() => cached.botTrades ?? null);
  const [tradesReady, setTradesReady] = useState(() => Boolean(cached.tradesReady));
  const [paint, setPaint] = useState('#b0172a');
  const [sceneReady, setSceneReady] = useState(() => Boolean(cached.cachedAt));
  const [carBottom, setCarBottom] = useState(() => (
    typeof window === 'undefined' ? 426 : computeCarBottom(document.documentElement.clientWidth || window.innerWidth)
  ));
  useEffect(() => {
    const update = () => setCarBottom(computeCarBottom(document.documentElement.clientWidth || window.innerWidth));
    update();
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, []);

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
      const list = (d?.trades || []).filter((t) => {
        const fx = t?.assetClass === 'forex' || t?.exchange === 'oanda' || String(t?.symbol || '').includes('_');
        return fx === isForex;
      });
      setBotTrades(list);
    } catch { setBotTrades((prev) => prev || []); }
    finally { setTradesReady(true); }
  }, [isForex]);
  const loadBinance = useCallback(async (attempt = 0) => {
    try {
      const ctx = await api.get('/api/trading-accounts?mode=crypto');
      const nextKey = String(ctx?.active || '');
      if (accountKeyRef.current && accountKeyRef.current !== nextKey) {
        // Account switched: never paint the previous account's assets/positions under the new one.
        setBinance(null); setBinanceAssets(null); setBinancePositions(null);
      }
      accountKeyRef.current = nextKey; setAccountKey(nextKey);
      const active = (ctx?.accounts || []).find((account) => account.id === ctx.active);
      if (!ctx?.accounts?.length) { setBinance({ connected: false }); return; }
      if (active?.kind === 'demo') {
        setBinance({ connected: true, demo: true });
        const [assets, pos] = await Promise.all([
          api.get('/api/demo/terminal/assets?market=futures').catch(() => null),
          api.get('/api/demo/terminal/positions?assetClass=crypto').catch(() => null),
        ]);
        if (assets) setBinanceAssets(assets);
        if (pos) setBinancePositions(pos.positions || []);
        if (!assets && attempt < 2) setTimeout(() => loadBinance(attempt + 1), 1400);
        return;
      }
      const store = await api.get('/api/binance-store');
      if (!store?.connected) { setBinance({ connected: false }); return; }
      setBinance({ connected: true });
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
  // Forex mode reads the user's OANDA account (or the active Scanr demo
  // account) instead of Binance. Same pattern: resolve the active account
  // first, then load its balances + positions in parallel.
  const loadOanda = useCallback(async (attempt = 0) => {
    try {
      const ctx = await api.get('/api/trading-accounts?mode=forex');
      const nextKey = String(ctx?.active || '');
      if (accountKeyRef.current && accountKeyRef.current !== nextKey) {
        // Account switched: clear the previous account's balances/positions before loading.
        setOanda(null); setOandaAccount(null); setOandaPositions(null);
      }
      accountKeyRef.current = nextKey; setAccountKey(nextKey);
      const active = (ctx?.accounts || []).find((account) => account.id === ctx.active);
      if (!ctx?.accounts?.length) { setOanda({ connected: false }); return; }
      if (active?.kind === 'demo') {
        setOanda({ connected: true, demo: true });
        const [acct, pos] = await Promise.all([
          api.get('/api/demo/terminal/account').catch(() => null),
          api.get('/api/demo/terminal/positions?assetClass=forex').catch(() => null),
        ]);
        if (acct?.account) setOandaAccount(acct.account);
        if (pos) setOandaPositions(pos.positions || []);
        if (!acct && attempt < 2) setTimeout(() => loadOanda(attempt + 1), 1400);
        return;
      }
      const store = await api.get('/api/oanda-store');
      if (!store?.connected) { setOanda({ connected: false }); return; }
      setOanda({ connected: true });
      const [acct, pos] = await Promise.all([
        api.get('/api/oanda/terminal/account').catch(() => null),
        api.get('/api/oanda/terminal/positions').catch(() => null),
      ]);
      if (acct?.account) setOandaAccount(acct.account);
      if (pos) setOandaPositions(pos.positions || []);
      if (!acct && attempt < 2) setTimeout(() => loadOanda(attempt + 1), 1400);
    } catch {
      if (attempt < 2) setTimeout(() => loadOanda(attempt + 1), 1400);
      else setOanda((prev) => (prev?.connected ? prev : { connected: false }));
    }
  }, []);

  useEffect(() => {
    const visible = () => document.visibilityState !== 'hidden';
    const loadVenue = isForex ? loadOanda : loadBinance;
    // All feeds start together on mount; polling pauses while the tab is hidden
    // (no wasted requests/CPU in the background) and refreshes on return.
    loadSummary(); loadFutures(); loadCalendar(); loadBotTrades(); loadVenue();
    const every = (fn, ms) => setInterval(() => { if (visible()) fn(); }, ms);
    // Legacy Bybit summary/futures are only needed for the initial boot state;
    // polling them every 15s wasted work now that the app is Binance/OANDA.
    const timers = [
      every(loadCalendar, 60000),
      every(loadBotTrades, 60000),
      every(loadVenue, 30000),
    ];
    const onVisible = () => { if (visible()) { loadSummary(); loadFutures(); } };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      timers.forEach(clearInterval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [isForex, loadSummary, loadFutures, loadCalendar, loadBotTrades, loadBinance, loadOanda]);

  // Persist the latest snapshot so the next visit paints real numbers at once.
  useEffect(() => {
    if (summary === null && futures === null && binance === null && oanda === null) return undefined;
    const id = window.setTimeout(() => {
      saveDashCache(cacheKey, {
        summary, futures, binance, binanceAssets, binancePositions,
        oanda, oandaAccount, oandaPositions,
        calendar, calendarReady, exchangeDaily, botTrades, tradesReady, cachedAt: Date.now(),
      });
    }, 150);
    return () => window.clearTimeout(id);
  }, [cacheKey, accountKey, summary, futures, binance, binanceAssets, binancePositions, oanda, oandaAccount, oandaPositions, calendar, calendarReady, exchangeDaily, botTrades, tradesReady]);

  // Manual terminal trades feed the daily P&L calendar too.
  useEffect(() => {
    const fxConnected = isForex && Boolean(oanda?.connected);
    const cxConnected = !isForex && Boolean(binance?.connected);
    if (!fxConnected && !cxConnected) return undefined;
    let cancelled = false;
    let timer = null;
    const demoActive = isForex ? Boolean(oanda?.demo) : Boolean(binance?.demo);
    const endpoint = demoActive
      ? `/api/demo/terminal/history?days=90&assetClass=${isForex ? 'forex' : 'crypto'}`
      : (fxConnected ? '/api/oanda/terminal/history?days=90' : '/api/binance/terminal/history?days=90');
    setExchangeDaily({});
    const load = () => {
      api.get(endpoint)
        .then((data) => {
          if (cancelled || !data?.ok) return;
          setExchangeDaily(data.daily || {});
        })
        .catch(() => { /* keep previous snapshot */ });
    };
    load();
    // Trade history is slow (exchange income + fills); refresh every 5 minutes.
    timer = setInterval(() => { if (document.visibilityState !== 'hidden') load(); }, 300000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [binance?.connected, binance?.demo, oanda?.connected, oanda?.demo, isForex]);

  const name = user?.displayName || user?.firstName || user?.name || 'Trader';
  const binanceConnected = Boolean(binance?.connected);
  const oandaConnected = Boolean(oanda?.connected);
  const isDemo = isForex ? Boolean(oanda?.demo) : Boolean(binance?.demo);
  const balance = summary?.balance;
  const bybitConnected = Boolean(balance?.connected);
  const connected = isForex ? oandaConnected : (binanceConnected || bybitConnected);
  const booting = summary === null && futures === null && binance === null && oanda === null;
  const exchangeName = isDemo
    ? 'Scanr Demo'
    : isForex ? (oandaConnected ? 'OANDA Live' : '') : (binanceConnected ? 'Binance Live' : bybitConnected ? 'Bybit' : '');
  const positions = isForex ? (oandaPositions || []) : (binanceConnected ? (binancePositions || []) : (futures?.positions || []));
  const positionsReady = isForex ? oandaPositions !== null : (binanceConnected ? binancePositions !== null : futures !== null);

  const total = isForex ? num(oandaAccount?.equity) : (binanceConnected ? num(binanceAssets?.equity) : num(balance?.total));
  const totalReady = isForex ? Boolean(oandaAccount) : (binanceConnected ? Boolean(binanceAssets) : Boolean(summary));
  const showTotal = connected && totalReady;
  const ccy = isForex ? String(oandaAccount?.currency || 'USD').toUpperCase() : 'USD';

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
  const modeLabel = isDemo
    ? 'Demo'
    : isForex
      ? 'Live'
      : binanceConnected
        ? 'Live'
        : 'Live';

  return (
    <div className="dashv2-page dashv2" style={{ '--dashv2-car-bottom': `${carBottom}px` }}>
      <section className="dashv2-hero-section" aria-label="Account overview">
        {/* The scene wrapper is inert on desktop (display: contents). On
            phones/tablets it is the sticky layer: the car stays parked at the
            top of the viewport while the hero cards scroll up over it, and it
            rides up with the section once the section's bottom is reached. */}
        <div className="dashv2-scene-wrap">
          {sceneReady ? (
            <Suspense fallback={<div className="dashv2-scene" aria-hidden="true" />}>
              <GarageScene paint={paint} />
            </Suspense>
          ) : (
            <div className="dashv2-scene" aria-hidden="true" />
          )}
        </div>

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
                  <span className="stat-tag">{connected ? (isDemo ? 'DEMO' : 'LIVE') : booting ? 'SYNCING' : 'OFFLINE'}</span>
                </div>
                <div className="stat-value">{showTotal ? fmtMoney(total, 2, ccy) : (connected || booting) ? <DashSkel width={112} height={24} className="stat-skel-value" /> : '—'}</div>
                <div className="stat-meta">
                  {showTotal ? (
                    <>
                      <span className={`delta${changeValue < 0 ? ' down' : ''}`}>
                        <i className={`fa-solid fa-arrow-${changeValue >= 0 ? 'up-right' : 'down-right'}`} />{fmtPct(changePct)}
                      </span>
                      <span>last 30 days</span>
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
                  {positionsReady ? fmtPnl(openPnl, ccy) : booting ? <DashSkel width={96} height={24} className="stat-skel-value" /> : '—'}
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
                    <span>{exchangeName ? `${exchangeName} account` : booting ? 'Checking account…' : (isForex ? 'No OANDA account connected' : 'No exchange connected')}</span><span className="dot" />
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
                      aria-pressed={paint === p.hex}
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
          <DashboardDetails key={activeMode} />
        </Suspense>
      </BelowFold>

      {showOnboarding && (
        <OnboardingModal
          onDone={async () => {
            try { await refreshUser(); } catch { /* reload will refetch */ }
            window.location.reload();
          }}
        />
      )}

      {showTour && (
        <GuidedTour
          user={user}
          onDone={() => {
            setTourDismissed(true);
            refreshUser().catch(() => {});
          }}
        />
      )}
    </div>
  );
}

// DASH-04/05: user or mode change remounts the dashboard, resetting every state
// variable and the cache reference so old-mode money can never paint as the new mode.
export default function Dashboard() {
  const { user, activeMode } = useAuth();
  const identity = `${user?._id || user?.id || user?.email || 'anon'}:${activeMode || 'crypto'}`;
  return <DashboardInner key={identity} />;
}
