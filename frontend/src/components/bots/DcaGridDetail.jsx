import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import BotPerformance from './BotPerformance';
import CoinIcon from '../CoinIcon';
import { DcaDeployModal, GridDeployModal } from './DcaGridBots';

// ---------------------------------------------------------------------------
// Dedicated DCA / Grid bot detail page (/bots/dca/:id, /bots/grid/:id).
// Shows only the selected bot: its own status, positions / history, P&L and
// performance, logs and settings. Same tab layout as the strategy bot page.
// ---------------------------------------------------------------------------

const TABS = [
  { id: 'overview', label: 'Overview', icon: 'fa-gauge-high' },
  { id: 'positions', label: 'Positions', icon: 'fa-crosshairs' },
  { id: 'performance', label: 'Performance', icon: 'fa-chart-line' },
  { id: 'logs', label: 'Logs', icon: 'fa-list-ul' },
  { id: 'settings', label: 'Settings', icon: 'fa-sliders' },
];

const n = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const fmtNum = (v, d = 2) => (Number.isFinite(Number(v)) ? Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—');
const fmtPx = (v) => {
  const x = Number(v);
  if (!Number.isFinite(x) || x <= 0) return '—';
  return x.toLocaleString('en-US', { maximumFractionDigits: x >= 100 ? 2 : x >= 1 ? 4 : 6 });
};
const fmtUsd = (v) => `${n(v) >= 0 ? '' : '-'}$${Math.abs(n(v)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtSignedUsd = (v) => `${n(v) >= 0 ? '+' : '-'}$${Math.abs(n(v)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtTime = (v) => {
  if (!v) return '—';
  try { return new Date(v).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); } catch { return '—'; }
};
const pnlCls = (v) => (n(v) > 0 ? 'is-pos' : n(v) < 0 ? 'is-neg' : 'is-muted');
const pnlClass = (v) => (n(v) > 0 ? 'pos' : n(v) < 0 ? 'neg' : '');
const cap = (v) => { const s = String(v || ''); return s ? s[0].toUpperCase() + s.slice(1) : ''; };

function logMeta(level) {
  switch (level) {
    case 'trade': return { icon: 'fa-arrow-right-arrow-left', label: 'Trade' };
    case 'signal': return { icon: 'fa-satellite-dish', label: 'Signal' };
    case 'warn': return { icon: 'fa-triangle-exclamation', label: 'Warning' };
    case 'error': return { icon: 'fa-circle-exclamation', label: 'Error' };
    default: return { icon: 'fa-circle-info', label: 'Info' };
  }
}

function pktDayStart(ts = Date.now()) {
  const offset = 5 * 60 * 60 * 1000;
  const d = new Date(ts + offset);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - offset;
}

async function fetchTickerPrice(symbol) {
  try {
    const sym = String(symbol || '').toUpperCase();
    if (sym.includes('_')) {
      const r = await fetch(`/api/market/tickers?symbols=${encodeURIComponent(sym)}`);
      if (!r.ok) return 0;
      const j = await r.json();
      return n(j?.tickers?.[0]?.price);
    }
    const r = await fetch(`https://fapi.binance.com/fapi/v1/ticker/price?symbol=${encodeURIComponent(sym)}`);
    if (!r.ok) return 0;
    const j = await r.json();
    return n(j.price);
  } catch { return 0; }
}

export default function DcaGridDetail({ kind, id, isNew = false }) {
  const navigate = useNavigate();
  const { activeMode } = useAuth();
  const isForex = activeMode === 'forex';
  const isDca = kind === 'dca';
  const typeLabel = isDca ? 'DCA bot' : 'Grid bot';
  const avatarIcon = isDca ? 'fa-arrow-trend-down' : 'fa-border-all';

  const [bot, setBot] = useState(null);
  const [deals, setDeals] = useState([]);
  const [levels, setLevels] = useState([]);
  const [fills, setFills] = useState([]);
  const [logs, setLogs] = useState([]);
  const [price, setPrice] = useState(0);
  const [loading, setLoading] = useState(!isNew);
  const [loadError, setLoadError] = useState('');
  const [connections, setConnections] = useState({ binance: false, oanda: false, demo: false });
  const [tab, setTab] = useState('overview');
  const [posView, setPosView] = useState('open');
  const [confirm, setConfirm] = useState(null);
  const [actionBusy, setActionBusy] = useState('');
  const [toast, setToast] = useState('');
  const aliveRef = useRef(true);
  const toastTimer = useRef(null);

  const showToast = useCallback((msg) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 3600);
  }, []);

  const load = useCallback(async () => {
    if (isNew || !id) return;
    try {
      const listRes = await api.get(isDca ? '/api/dca' : '/api/grid');
      if (!aliveRef.current) return;
      const found = (listRes?.bots || []).find((b) => String(b._id) === String(id)) || null;
      setBot(found);
      if (found) {
        if (isDca) {
          const [dRes, lRes, pRes] = await Promise.allSettled([
            api.get(`/api/dca/${encodeURIComponent(id)}/deals?limit=200`),
            api.get(`/api/dca/logs?botId=${encodeURIComponent(id)}&limit=500`),
            fetchTickerPrice(found.symbol),
          ]);
          if (!aliveRef.current) return;
          setDeals(dRes.status === 'fulfilled' ? (dRes.value?.deals || []) : []);
          setLogs(lRes.status === 'fulfilled' ? (lRes.value?.logs || []) : []);
          if (pRes.status === 'fulfilled' && pRes.value > 0) setPrice(pRes.value);
        } else {
          const [lvRes, fRes, lRes, pRes] = await Promise.allSettled([
            api.get(`/api/grid/${encodeURIComponent(id)}/levels`),
            api.get(`/api/grid/${encodeURIComponent(id)}/fills?limit=500`),
            api.get(`/api/grid/logs?botId=${encodeURIComponent(id)}&limit=500`),
            fetchTickerPrice(found.symbol),
          ]);
          if (!aliveRef.current) return;
          setLevels(lvRes.status === 'fulfilled' ? (lvRes.value?.levels || []) : []);
          setFills(fRes.status === 'fulfilled' ? (fRes.value?.fills || []) : []);
          setLogs(lRes.status === 'fulfilled' ? (lRes.value?.logs || []) : []);
          if (pRes.status === 'fulfilled' && pRes.value > 0) setPrice(pRes.value);
        }
      }
      setLoadError('');
    } catch (e) {
      if (aliveRef.current) setLoadError(e.message || 'Could not load this bot.');
    } finally {
      if (aliveRef.current) setLoading(false);
    }
  }, [id, isDca, isNew]);

  useEffect(() => {
    aliveRef.current = true;
    if (isNew) {
      Promise.allSettled([api.get('/api/binance-store'), api.get('/api/oanda-store'), api.get('/api/demo-store')]).then(([b, o, d]) => {
        if (!aliveRef.current) return;
        setConnections({
          binance: b.status === 'fulfilled' && !!b.value?.connected,
          oanda: o.status === 'fulfilled' && !!o.value?.connected,
          demo: d.status === 'fulfilled' && !!d.value?.connected,
        });
      });
      return () => { aliveRef.current = false; };
    }
    load();
    const timer = window.setInterval(() => { if (!document.hidden) load(); }, 5000);
    return () => {
      aliveRef.current = false;
      window.clearInterval(timer);
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, [load, isNew]);

  useEffect(() => { window.scrollTo(0, 0); }, [id]);
  useEffect(() => { setTab('overview'); setPosView('open'); }, [id]);

  const status = bot?.status === 'running' || bot?.status === 'paused' ? bot.status : 'stopped';
  const statusLabel = cap(status);
  const updatedAt = bot?.updatedAt || bot?.lastPollAt || Date.now();
  const isDemoBot = bot?.exchangeAccount === 'demo:paper';
  const venueLabel = isDemoBot ? 'Scanr Demo' : (bot?.venue === 'oanda' ? 'OANDA' : 'Binance');

  const activeDeal = useMemo(
    () => bot?.activeDeal || deals.find((d) => d.status === 'active') || null,
    [bot, deals],
  );
  const closedDeals = useMemo(
    () => deals
      .filter((d) => d.status !== 'active')
      .sort((a, b) => new Date(b.closedAt || b.openedAt || 0) - new Date(a.closedAt || a.openedAt || 0)),
    [deals],
  );
  const lots = useMemo(() => levels.filter((l) => n(l.lotQty) > 0), [levels]);
  const lotsN = lots.length;
  const pendingN = levels.filter((l) => l.status === 'pending').length;

  // ── DCA live deal math ──────────────────────────────────────────────────
  const dcaLong = (activeDeal?.direction || bot?.direction) !== 'short';
  const dcaAvg = n(activeDeal?.averageEntryPrice);
  const dcaQty = n(activeDeal?.totalQty);
  const dcaPnl = activeDeal && price > 0 && dcaQty > 0 ? (dcaLong ? price - dcaAvg : dcaAvg - price) * dcaQty : null;
  const dcaTp = n(activeDeal?.takeProfitPrice);
  const dcaDistTp = dcaTp > 0 && price > 0 ? ((dcaLong ? dcaTp - price : price - dcaTp) / price) * 100 : null;
  const dcaNext = n(activeDeal?.pendingSafety?.price);
  const dcaDistNext = dcaNext > 0 && price > 0 ? ((dcaLong ? price - dcaNext : dcaNext - price) / price) * 100 : null;
  const dcaFilled = activeDeal ? (Number(activeDeal.safetyOrdersFilled) || activeDeal.safetyOrders?.length || 0) : 0;

  // ── Grid live math ──────────────────────────────────────────────────────
  const inv = n(bot?.inventoryQty);
  const avgInv = n(bot?.avgInventoryCost);
  const gridUnreal = inv !== 0 && price > 0 && avgInv > 0 ? (inv > 0 ? price - avgInv : avgInv - price) * Math.abs(inv) : 0;
  const lotShort = bot?.direction === 'short';

  // Closed deals / completed cycles as trade-shaped rows for the shared
  // performance panel and cumulative P&L chart.
  const perfTrades = useMemo(() => {
    if (isDca) {
      return closedDeals.map((d) => ({
        _id: String(d._id),
        status: 'closed',
        symbol: d.symbol || bot?.symbol || '',
        side: d.direction === 'short' ? 'sell' : 'buy',
        entryPrice: n(d.averageEntryPrice) || n(d.baseOrderPrice),
        exitPrice: n(d.exitPrice),
        pnl: n(d.realizedPnl),
        openedAt: d.openedAt,
        closedAt: d.closedAt || d.updatedAt || d.openedAt,
      }));
    }
    return fills.map((f) => ({
      _id: String(f._id),
      status: 'closed',
      symbol: f.symbol || bot?.symbol || '',
      side: f.side === 'short' ? 'sell' : 'buy',
      entryPrice: n(f.buyPrice),
      exitPrice: n(f.sellPrice),
      pnl: n(f.profit),
      openedAt: f.filledAt,
      closedAt: f.filledAt,
    }));
  }, [isDca, closedDeals, fills, bot]);

  const drawdown = useMemo(() => {
    const asc = [...perfTrades].sort((a, b) => new Date(a.closedAt || 0) - new Date(b.closedAt || 0));
    let run = 0; let peak = 0; let maxDd = 0;
    for (const t of asc) {
      run += Number(t.pnl) || 0;
      peak = Math.max(peak, run);
      maxDd = Math.max(maxDd, peak - run);
    }
    return { max: maxDd, current: peak - run };
  }, [perfTrades]);

  const dayStart = pktDayStart();
  const closedTodayPerf = useMemo(
    () => perfTrades.filter((t) => new Date(t.closedAt || 0).getTime() >= dayStart),
    [perfTrades, dayStart],
  );
  const todayCount = closedTodayPerf.length;
  const todayPnl = closedTodayPerf.reduce((sum, t) => sum + (Number(t.pnl) || 0), 0);
  const todayWins = closedTodayPerf.filter((t) => (Number(t.pnl) || 0) > 0).length;
  // All-time realized P&L of this bot (every closed deal / completed cycle).
  const totalPnl = perfTrades.reduce((sum, t) => sum + (Number(t.pnl) || 0), 0);
  const totalWins = perfTrades.filter((t) => (Number(t.pnl) || 0) > 0).length;
  const totalCount = perfTrades.length;

  const sortedLogs = useMemo(
    () => [...logs].sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0)),
    [logs],
  );

  // ── actions ─────────────────────────────────────────────────────────────
  async function runAction(label, fn, doneMsg) {
    if (actionBusy) return;
    setActionBusy(label);
    try {
      await fn();
      setConfirm(null);
      await load();
      showToast(doneMsg);
    } catch (e) {
      setConfirm(null);
      showToast(e.message || 'Action failed');
      await load();
    } finally {
      setActionBusy('');
    }
  }

  function runConfirmAction(action) {
    if (!action || actionBusy) return;
    runAction(action.label, action.run, action.done);
  }

  const base = `/api/${isDca ? 'dca' : 'grid'}/${encodeURIComponent(id || '')}`;

  function pauseOrResume() {
    if (status === 'running') {
      runAction('pause', () => api.post(`${base}/pause`, {}), isDca ? 'DCA bot paused — pending safety order cancelled.' : 'Grid paused — resting orders cancelled.');
    } else if (status === 'paused') {
      runAction('resume', () => api.post(`${base}/resume`, {}), isDca ? 'DCA bot resumed — safety order re-armed.' : 'Grid resumed — ladder re-placed.');
    }
  }

  function openStopConfirm() {
    if (status === 'stopped') return;
    if (isDca) {
      setConfirm({
        title: 'Stop this DCA bot?',
        text: activeDeal
          ? 'The pending safety order is cancelled. The open deal keeps its take-profit / stop-loss resting on the exchange; use Close deal now to flatten it.'
          : 'The bot stops and will not open new deals.',
        actions: [{ label: 'Stop bot', tone: 'stop', run: () => api.post(`${base}/stop`, {}), done: 'DCA bot stopped.' }],
      });
      return;
    }
    if (inv !== 0) {
      setConfirm({
        title: 'Stop this Grid bot?',
        text: `Orders are cancelled. Do you also want to close the open ${fmtNum(Math.abs(inv), 5)} ${bot?.symbol || ''} inventory at market?`,
        actions: [
          { label: 'Cancel orders only', tone: 'stop', run: () => api.post(`${base}/stop`, { closePosition: false }), done: 'Grid bot stopped.' },
          { label: 'Cancel & close position', tone: 'danger', run: () => api.post(`${base}/stop`, { closePosition: true }), done: 'Grid bot stopped and inventory closed.' },
        ],
      });
    } else {
      setConfirm({
        title: 'Stop this Grid bot?',
        text: 'All resting orders are cancelled and the bot stops.',
        actions: [{ label: 'Stop bot', tone: 'stop', run: () => api.post(`${base}/stop`, {}), done: 'Grid bot stopped.' }],
      });
    }
  }

  function openDeleteConfirm() {
    if (status !== 'stopped') return;
    if (isDca) {
      if (activeDeal) return;
      setConfirm({
        title: 'Delete this DCA bot?',
        text: 'Its configuration is removed. Closed deal history stays in the journal.',
        actions: [{
          label: 'Delete bot',
          tone: 'danger',
          run: async () => { await api.del(base); navigate('/bots', { replace: true }); },
          done: 'DCA bot deleted.',
        }],
      });
    } else {
      setConfirm({
        title: 'Delete this Grid bot?',
        text: 'Its configuration and level records are removed. Completed grid cycles stay in the journal.',
        actions: [{
          label: 'Delete bot',
          tone: 'danger',
          run: async () => { await api.del(base); navigate('/bots', { replace: true }); },
          done: 'Grid bot deleted.',
        }],
      });
    }
  }

  function onTabKeyDown(event) {
    const keys = ['ArrowRight', 'ArrowLeft', 'Home', 'End'];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    let idx = TABS.findIndex((t) => t.id === tab);
    if (idx < 0) idx = 0;
    if (event.key === 'ArrowRight') idx = (idx + 1) % TABS.length;
    else if (event.key === 'ArrowLeft') idx = (idx - 1 + TABS.length) % TABS.length;
    else if (event.key === 'Home') idx = 0;
    else if (event.key === 'End') idx = TABS.length - 1;
    setTab(TABS[idx].id);
    const bar = event.currentTarget.parentElement;
    window.requestAnimationFrame(() => bar?.querySelectorAll('[role="tab"]')[idx]?.focus());
  }

  // ── new deploy routes (/bots/new/dca, /bots/new/grid) ───────────────────
  if (isNew) {
    return (
      <div className="page-shell page-shell-wide bots-page bot-detail">
        <nav className="bots-crumb" aria-label="Breadcrumb">
          <button type="button" className="bots-back" onClick={() => navigate('/bots')}>
            <i className="fa-solid fa-arrow-left" /> All bots
          </button>
          <span className="bots-crumb-sep" aria-hidden="true">/</span>
          <span className="bots-crumb-now" aria-current="page">New {typeLabel}</span>
        </nav>
        <div className="bd-loading" role="status">
          <i className="fa-solid fa-circle-notch bd-spin" />
          Preparing deployment…
        </div>
        {isDca ? (
          <DcaDeployModal connections={connections} onClose={() => navigate('/bots')} onDeployed={() => navigate('/bots')} />
        ) : (
          <GridDeployModal connections={connections} onClose={() => navigate('/bots')} onDeployed={() => navigate('/bots')} />
        )}
      </div>
    );
  }

  const botName = bot?.name || typeLabel;
  const openCount = isDca ? (activeDeal ? 1 : 0) : lotsN;
  const closedCount = isDca ? closedDeals.length : fills.length;

  const openMeta = isDca
    ? (activeDeal ? `${String(activeDeal.direction || bot?.direction || 'long').toUpperCase()} · ${fmtNum(dcaQty, 5)} ${bot?.symbol || ''}` : 'No active deal')
    : (inv !== 0 ? `${inv > 0 ? 'Long' : 'Short'} ${fmtNum(Math.abs(inv), 5)} ${bot?.symbol || ''}` : (pendingN ? `${pendingN} resting orders · flat` : 'Flat · no resting orders'));

  const statusLead = status === 'running'
    ? (isDca ? `Running — managing the ${bot?.symbol || ''} DCA ladder` : `Running — managing ${bot?.gridCount ?? 0} ${bot?.symbol || ''} grid levels`)
    : status === 'paused'
      ? (isDca ? 'Paused — resume to continue the ladder' : 'Paused — resume to re-place the ladder')
      : (isDca ? 'Stopped — deploy again to start a new deal' : 'Stopped — no resting orders');

  const subLine = isDca
    ? (bot?.venue === 'oanda' ? `${bot?.symbol || ''} · ${String(bot?.direction || 'long').toUpperCase()} · ${venueLabel}` : `${bot?.symbol || ''} · ${String(bot?.direction || 'long').toUpperCase()} · ${bot?.leverage || 1}× · ${venueLabel}`)
    : (bot?.venue === 'oanda'
      ? `${bot?.symbol || ''} · ${cap(bot?.direction || 'neutral')} grid · ${cap(bot?.gridMode || 'arithmetic')} · ${venueLabel}`
      : `${bot?.symbol || ''} · ${cap(bot?.direction || 'neutral')} grid · ${cap(bot?.gridMode || 'arithmetic')} · ${bot?.leverage || 1}× · ${venueLabel}`);

  // DCA entry trigger (Immediate vs Indicator conditions)
  const triggerMode = bot?.entryTrigger === 'indicator' ? 'indicator' : 'immediate';
  const triggerTimeframe = bot?.entryTimeframe || '15m';
  const triggerState = bot?.triggerState && typeof bot.triggerState === 'object' ? bot.triggerState : null;
  const triggerConditionText = (bot?.entryConditions || []).map((c) => c.summary || c.label || c.type).join(' AND ');
  const triggerModeText = triggerMode === 'indicator'
    ? `Indicator · ${triggerTimeframe}`
    : 'Immediate';
  const waitingForTriggerText = (() => {
    if (status !== 'running') return '';
    if (triggerMode !== 'indicator') return 'Waiting for the next deal — no active deal right now';
    if (!triggerState || typeof triggerState.lastResult !== 'boolean') {
      return `Waiting for the first condition check on closed ${triggerTimeframe} candles${triggerConditionText ? ` — ${triggerConditionText}` : ''}.`;
    }
    if (triggerState.lastResult === true) {
      return `Entry condition is currently true — waiting for it to reset and become true again. Last check: ${triggerState.detail || triggerConditionText}`;
    }
    return `Waiting for the entry condition to become true${triggerConditionText ? ` (${triggerConditionText})` : ''} — last check: ${triggerState.detail || 'not met yet'}`;
  })();

  function openDeleteConfirm() {
    if (!bot) return;
    const isRunning = status !== 'stopped';
    if (isDca) {
      const hasDeal = Boolean(activeDeal);
      const text = hasDeal
        ? `The active ${bot.symbol} deal will be closed at market, its resting orders cancelled, and the bot deleted. Closed history stays in the Journal. This cannot be undone.`
        : isRunning
          ? 'The bot will be stopped, its resting orders cancelled, and the bot deleted. Closed history stays in the Journal. This cannot be undone.'
          : 'This removes the bot and its ladder configuration. Closed deal history stays in the Journal. This cannot be undone.';
      setConfirm({
        title: 'Delete this DCA bot?',
        text,
        actions: [{
          label: hasDeal ? 'Close deal & delete' : isRunning ? 'Stop & delete' : 'Delete bot',
          tone: 'danger',
          run: async () => {
            if (hasDeal) {
              const closed = await api.post(`${base}/close-deal`, {});
              if (closed && closed.ok === false) throw new Error(closed.error || 'Could not close the active deal');
            }
            if (isRunning) {
              const stopped = await api.post(`${base}/stop`, {});
              if (stopped && stopped.ok === false) throw new Error(stopped.error || 'Could not stop the bot');
            }
            const removed = await api.del(base);
            if (removed && removed.ok === false) throw new Error(removed.error || 'Could not delete the bot');
            navigate('/bots', { replace: true });
          },
          done: 'DCA bot deleted.',
        }],
      });
      return;
    }
    const hasInventory = inv !== 0;
    const text = hasInventory
      ? `The open ${fmtNum(Math.abs(inv), 5)} ${bot.symbol} inventory will be closed at market, resting orders cancelled, and the bot deleted. Closed cycle history stays in the Journal. This cannot be undone.`
      : isRunning
        ? 'The bot will be stopped, its resting orders cancelled, and the bot deleted. Closed cycle history stays in the Journal. This cannot be undone.'
        : 'This removes the bot and its ladder configuration. Closed cycle history stays in the Journal. This cannot be undone.';
    setConfirm({
      title: 'Delete this Grid bot?',
      text,
      actions: [{
        label: hasInventory ? 'Close position & delete' : isRunning ? 'Stop & delete' : 'Delete bot',
        tone: 'danger',
        run: async () => {
          if (isRunning || hasInventory) {
            const stopped = await api.post(`${base}/stop`, { closePosition: hasInventory });
            if (stopped && stopped.ok === false) throw new Error(stopped.error || 'Could not stop the bot');
          }
          const removed = await api.del(base);
          if (removed && removed.ok === false) throw new Error(removed.error || 'Could not delete the bot');
          navigate('/bots', { replace: true });
        },
        done: 'Grid bot deleted.',
      }],
    });
  }

  const dcaDealBlock = (deal) => {
    if (!deal) return null;
    const dirShort = deal.direction === 'short';
    const long = !dirShort;
    const px = price;
    const avg = n(deal.averageEntryPrice);
    const qty = n(deal.totalQty);
    const unreal = px > 0 && qty > 0 ? (long ? px - avg : avg - px) * qty : null;
    const tp = n(deal.takeProfitPrice);
    const distTp = tp > 0 && px > 0 ? ((long ? tp - px : px - tp) / px) * 100 : null;
    const next = n(deal.pendingSafety?.price);
    const distNext = next > 0 && px > 0 ? ((long ? px - next : next - px) / px) * 100 : null;
    return (
      <div className="bd-deal">
        <div className="bd-deal-head">
          <span className="bd-deal-kicker"><i className="fa-solid fa-circle" /> Active deal · {String(deal.direction || 'long').toUpperCase()}</span>
          <span className="bd-deal-meta">opened {fmtTime(deal.openedAt)}{px > 0 ? ` · live ${fmtPx(px)}` : ''}</span>
        </div>
        <div className="bd-deal-stats">
          <div className="bd-deal-stat"><span>Average entry</span><strong>{fmtPx(avg)}</strong></div>
          <div className="bd-deal-stat"><span>Total qty</span><strong>{fmtNum(qty, 6)}</strong></div>
          <div className="bd-deal-stat"><span>Safety orders filled</span><strong>{deal.safetyOrdersFilled ?? deal.safetyOrders?.length ?? 0} / {bot?.maxSafetyOrders ?? '—'}</strong></div>
          <div className="bd-deal-stat"><span>Take profit</span><strong className="up">{deal.protectionDisabledByUser ? 'Off by you' : fmtPx(tp)}</strong><small>{deal.protectionDisabledByUser ? 'TP/SL removed — will not be re-armed' : distTp != null ? `${distTp >= 0 ? '+' : ''}${distTp.toFixed(2)}% away` : '—'}</small></div>
          <div className="bd-deal-stat"><span>Protection</span><strong className={deal.protectionDisabledByUser ? 'down' : ''}>{deal.protectionDisabledByUser ? 'Off by user' : (deal.tpOrderId || deal.slOrderId ? 'Armed' : 'Arming…')}</strong><small>{deal.protectionDisabledByUser ? 'self-heal will not fight this' : `TP ${deal.tpOrderId ? 'resting' : '—'} · SL ${deal.slOrderId ? 'resting' : '—'}`}</small></div>
          <div className="bd-deal-stat">
            <span>Next safety trigger</span>
            <strong>{deal.pendingSafety ? fmtPx(next) : ((deal.safetyOrdersFilled || 0) >= (bot?.maxSafetyOrders || 0) ? 'Ladder complete' : '—')}</strong>
            <small>{distNext != null ? `${distNext.toFixed(2)}% ${distNext >= 0 ? 'above trigger' : 'past trigger'}` : '—'}</small>
          </div>
          <div className="bd-deal-stat">
            <span>Unrealized P&amp;L</span>
            <strong className={unreal == null ? '' : unreal >= 0 ? 'up' : 'down'}>{unreal == null ? '—' : fmtSignedUsd(unreal)}</strong>
            <small>{px > 0 ? 'at live price' : 'price unavailable'}</small>
          </div>
        </div>
        {deal.safetyOrders?.length > 0 && (
          <div className="bd-fill-row">
            {deal.safetyOrders.map((s) => (
              <span key={`${s.level}-${s.orderId}`} className="bd-fill-chip">SO{s.level} @ {fmtPx(s.price)} · {fmtNum(s.qty, 5)}</span>
            ))}
          </div>
        )}
      </div>
    );
  };

  const gridLadderBlock = () => (
    <div className="bd-ladder" aria-label="Grid levels">
      <div className="bd-ladder-head">
        <span>Grid state</span>
        <small>{pendingN} resting · {lotsN} holding inventory</small>
      </div>
      {levels.length > 0 ? (
        <div className="bd-levels">
          {[...levels].reverse().map((l) => {
            const cls = n(l.lotQty) > 0 ? 'lot' : l.status === 'pending' ? (l.side === 'buy' ? 'buy' : 'sell') : '';
            return (
              <span
                key={l.levelIndex}
                className={`bd-lv ${cls}`}
                title={`Level ${l.levelIndex + 1} · ${fmtPx(l.price)} · ${n(l.lotQty) > 0 ? `holding ${fmtNum(l.lotQty, 5)} @ ${fmtPx(l.lotPrice)}` : l.status === 'pending' ? `resting ${String(l.side || '').toUpperCase()} ${fmtNum(l.qty, 5)}` : 'empty'}`}
              >
                {fmtPx(l.price)}
              </span>
            );
          })}
        </div>
      ) : (
        <span className="bd-note-count">No ladder levels yet — start the grid to place its orders.</span>
      )}
    </div>
  );

  const configTiles = isDca ? (
    <>
      <div>
        <dt>Entry trigger</dt>
        <dd>
          {triggerModeText}
          <small>{triggerMode === 'indicator' ? (triggerConditionText || 'No conditions') : 'Opens as soon as the bot is idle'}</small>
        </dd>
      </div>
      <div><dt>Base order</dt><dd>{fmtUsd(bot?.baseOrderSize)}</dd></div>
      <div><dt>Safety orders</dt><dd>{bot?.maxSafetyOrders ?? 0} max</dd></div>
      <div><dt>First safety size</dt><dd>{fmtUsd(bot?.safetyOrderSize)} <small>scale ×{fmtNum(bot?.safetyOrderSizeScale, 2)} per level</small></dd></div>
      <div><dt>First gap</dt><dd>{fmtNum(bot?.priceDeviationPct, 2)}% <small>scale ×{fmtNum(bot?.priceDeviationScale, 2)} per level</small></dd></div>
      <div><dt>Take profit</dt><dd>{fmtNum(bot?.takeProfitPct, 2)}% <small>from blended average</small></dd></div>
      <div><dt>Stop loss</dt><dd>{n(bot?.stopLossPct) > 0 ? `${fmtNum(bot?.stopLossPct, 2)}%` : 'Off'}</dd></div>
      <div><dt>Cooldown after close</dt><dd>{bot?.cooldownAfterCloseMinutes ?? 0} min</dd></div>
      <div><dt>Leverage</dt><dd>{bot?.venue === 'oanda' ? (isDemoBot ? '1× virtual (Scanr Demo paper)' : 'OANDA account') : `${bot?.leverage || 1}×`}</dd></div>
      <div><dt>Direction</dt><dd>{String(bot?.direction || 'long').toUpperCase()}</dd></div>
    </>
  ) : (
    <>
      <div><dt>Price range</dt><dd>{fmtPx(bot?.lowerPrice)} – {fmtPx(bot?.upperPrice)}</dd></div>
      <div><dt>Grid levels</dt><dd>{bot?.gridCount ?? '—'}</dd></div>
      <div><dt>Grid mode</dt><dd>{cap(bot?.gridMode || 'arithmetic')}</dd></div>
      <div><dt>Grid direction</dt><dd>{cap(bot?.direction || 'neutral')}</dd></div>
      <div><dt>Take profit</dt><dd>{bot?.takeProfitEnabled && n(bot?.takeProfitPrice) > 0 ? fmtPx(bot.takeProfitPrice) : 'Off'}</dd></div>
      <div><dt>Stop loss</dt><dd>{bot?.stopLossEnabled && n(bot?.stopLossPrice) > 0 ? fmtPx(bot.stopLossPrice) : 'Off'}</dd></div>
      <div><dt>Auto-close</dt><dd>{bot?.autoCloseEnabled ? `${Math.round(n(bot?.autoCloseHours) || 24)}h` : 'Off'}</dd></div>
      <div><dt>Investment</dt><dd>{fmtUsd(bot?.investmentAmount)}</dd></div>
      {bot?.venue !== 'oanda' && <div><dt>Margin at {bot?.leverage || 1}×</dt><dd>{fmtUsd(n(bot?.investmentAmount) / Math.max(1, n(bot?.leverage) || 1))}</dd></div>}
      <div><dt>Trailing up</dt><dd>{bot?.trailingUp ? 'On' : 'Off'}</dd></div>
      <div><dt>Trailing down</dt><dd>{bot?.trailingDown ? 'On' : 'Off'}</dd></div>
      <div><dt>Leverage</dt><dd>{bot?.venue === 'oanda' ? (isDemoBot ? '1× virtual (Scanr Demo paper)' : 'OANDA account') : `${bot?.leverage || 1}×`}</dd></div>
    </>
  );

  const toastEl = toast ? <div className="bots-toast" role="status">{toast}</div> : null;

  const confirmEl = confirm ? (
    <div
      className="bots-modal-bg dg-modal-bg"
      onMouseDown={(e) => { if (e.target === e.currentTarget && !actionBusy) setConfirm(null); }}
    >
      <div className="bots-modal small" role="alertdialog" aria-modal="true" aria-label={confirm.title}>
        <div className="bots-modal-head">
          <div className={`bots-modal-icon ${confirm.tone === 'danger' ? 'danger' : confirm.tone === 'warn' ? 'warn' : ''}`}>
            <i className="fa-solid fa-triangle-exclamation" />
          </div>
          <div><span className="bots-modal-eyebrow">{bot?.symbol || typeLabel}</span><h3>{confirm.title}</h3></div>
          <button type="button" className="bots-modal-close" aria-label="Close" disabled={!!actionBusy} onClick={() => setConfirm(null)}>
            <i className="fa-solid fa-xmark" />
          </button>
        </div>
        <div className="bots-modal-body"><p className="bots-confirm-copy">{confirm.text}</p></div>
        <div className="bots-modal-foot">
          <button type="button" className="btn" disabled={!!actionBusy} onClick={() => setConfirm(null)}>Cancel</button>
          {confirm.actions.map((action) => (
            <button
              key={action.label}
              type="button"
              className={`bots-btn ${action.tone || ''}`}
              disabled={!!actionBusy}
              onClick={() => runConfirmAction(action)}
            >
              {actionBusy ? 'Working…' : action.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  ) : null;

  return (
    <div className="page-shell page-shell-wide bots-page bot-detail">
      <nav className="bots-crumb" aria-label="Breadcrumb">
        <button type="button" className="bots-back" onClick={() => navigate('/bots')}>
          <i className="fa-solid fa-arrow-left" /> All bots
        </button>
        <span className="bots-crumb-sep" aria-hidden="true">/</span>
        <span className="bots-crumb-now" aria-current="page">{botName}</span>
      </nav>

      {loading ? (
        <div className="bd-loading" role="status">
          <i className="fa-solid fa-circle-notch bd-spin" />
          Loading bot details…
        </div>
      ) : loadError && !bot ? (
        <div className="bd-empty" role="alert">
          <i className="fa-solid fa-triangle-exclamation" />
          <strong>Couldn&apos;t load this bot</strong>
          <p>{loadError}</p>
          <div className="bd-empty-actions">
            <button type="button" className="btn btn-primary" onClick={load}>Try again</button>
            <button type="button" className="btn" onClick={() => navigate('/bots')}>All bots</button>
          </div>
        </div>
      ) : !bot ? (
        <div className="bd-empty">
          <i className="fa-solid fa-robot" />
          <strong>Bot not found</strong>
          <p>This bot may have been deleted, or it belongs to your other market mode. Switch market mode from the header and open it again.</p>
          <div className="bd-empty-actions">
            <button type="button" className="btn btn-primary" onClick={() => navigate('/bots')}>
              <i className="fa-solid fa-arrow-left" /> Back to all bots
            </button>
          </div>
        </div>
      ) : (
        <>
          <header className="bd-head">
            <div className="bd-head-id">
              <span className={`bd-avatar kind-${kind} sgd-avatar-coin`}><CoinIcon symbol={bot.symbol} size={42} /></span>
              <div className="bd-head-copy">
                <span className="bd-kicker">
                  {typeLabel}
                  <i className="bd-kicker-dot" aria-hidden="true" />
                  <span className={`bd-state is-${status}`}><i />{statusLabel}</span>
                </span>
                <h1>{botName}</h1>
                <p>{subLine}</p>
              </div>
            </div>
            <div className="bd-actions">
              <button type="button" className="btn bd-btn" onClick={() => setTab('settings')}>
                <i className="fa-solid fa-sliders" /> Settings
              </button>
              {status !== 'stopped' && (
                <button type="button" className="btn bd-btn bd-btn-stop" onClick={openStopConfirm} disabled={!!actionBusy}>
                  <i className="fa-solid fa-stop" /> Stop bot
                </button>
              )}
              <button type="button" className="btn bd-btn bd-btn-delete" onClick={openDeleteConfirm} disabled={!!actionBusy}>
                <i className="fa-solid fa-trash" /> Delete bot
              </button>
            </div>
          </header>

          <div className="bd-tabs" role="tablist" aria-label="Bot sections">
            {TABS.map((t) => {
              const selected = tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  id={`bd-tab-${t.id}`}
                  aria-selected={selected}
                  aria-controls={`bd-panel-${t.id}`}
                  tabIndex={selected ? 0 : -1}
                  className={`bd-tab${selected ? ' active' : ''}`}
                  onClick={() => setTab(t.id)}
                  onKeyDown={onTabKeyDown}
                >
                  <i className={`fa-solid ${t.icon}`} aria-hidden="true" />
                  {t.label}
                  {t.id === 'positions' && openCount > 0 && <span className="bd-tab-count">{openCount}</span>}
                </button>
              );
            })}
          </div>

          {tab === 'overview' && (
            <div className="bd-tabpanel" id="bd-panel-overview" role="tabpanel" aria-labelledby="bd-tab-overview">
              <section className="bots-metrics" aria-label="Bot overview">
                <div className="bots-metric">
                  <span className="bots-metric-label">Open positions</span>
                  <strong className="bots-metric-value">{openCount}</strong>
                  <span className="bots-metric-meta">
                    <i className="fa-solid fa-crosshairs" />
                    {openMeta}
                  </span>
                </div>
                <div className="bots-metric">
                  <span className="bots-metric-label">Drawdown</span>
                  <strong className={`bots-metric-value${drawdown.max > 0 ? ' neg' : ''}`}>
                    {drawdown.max > 0 ? fmtSignedUsd(-drawdown.max) : '$0.00'}
                  </strong>
                  <span className="bots-metric-meta">
                    <i className="fa-solid fa-arrow-trend-down" />
                    {drawdown.max > 0
                      ? `Max drawdown${drawdown.current > 0 ? ` · now −$${drawdown.current.toFixed(2)} from peak` : ' · recovered'}`
                      : `No drawdown on closed ${isDca ? 'deals' : 'cycles'}`}
                  </span>
                </div>
                <div className="bots-metric">
                  <span className="bots-metric-label">Trades today</span>
                  <strong className="bots-metric-value">{todayCount}</strong>
                  <span className="bots-metric-meta">
                    <i className="fa-solid fa-chart-line" />
                    {isDca ? 'Closed deals today' : 'Completed cycles today'}
                  </span>
                </div>
                <div className="bots-metric">
                  <span className="bots-metric-label">Total P&amp;L</span>
                  <strong className={`bots-metric-value ${pnlClass(totalPnl)}`}>{fmtSignedUsd(totalPnl)}</strong>
                  <span className="bots-metric-meta">
                    <i className="fa-solid fa-circle-check" />
                    {totalCount
                      ? `${totalWins} of ${totalCount} ${isDca ? 'deals' : 'cycles'} in profit`
                      : `No closed ${isDca ? 'deals' : 'cycles'} yet`}
                  </span>
                </div>
              </section>

              <div className="bd-overview-grid">
                <section className="bots-panel bd-run">
                  <div className="bd-card-head">
                    <div>
                      <h3>Run status</h3>
                      <p>{isDca ? 'Live deal, ladder progress and unrealized P&L' : 'Live inventory, ladder and realized results'}</p>
                    </div>
                    <div className="bd-card-head-actions">
                      {(status === 'running' || status === 'paused') && (
                        <button type="button" className="bots-btn" onClick={pauseOrResume} disabled={!!actionBusy}>
                          <i className={`fa-solid ${status === 'paused' ? 'fa-play' : 'fa-pause'}`} />{status === 'paused' ? 'Resume' : 'Pause'}
                        </button>
                      )}
                      {isDca && status !== 'stopped' && activeDeal && (
                        <button
                          type="button"
                          className="bots-btn"
                          disabled={!!actionBusy}
                          onClick={() => setConfirm(activeDeal.protectionDisabledByUser ? {
                            title: 'Re-enable TP/SL protection?',
                            text: 'Take-profit and stop-loss orders will be re-armed for the open deal at the configured levels.',
                            actions: [{ label: 'Re-enable protection', tone: 'stop', run: () => api.post(`${base}/protection`, { disabled: false }), done: 'TP/SL protection re-enabled.' }],
                          } : {
                            title: 'Remove TP/SL protection?',
                            text: 'The resting take-profit and stop-loss orders will be cancelled and will NOT be re-armed by self-heal until you re-enable protection. The deal stays open unprotected.',
                            actions: [{ label: 'Remove protection', tone: 'danger', run: () => api.post(`${base}/protection`, { disabled: true }), done: 'TP/SL protection removed — it will not be re-armed.' }],
                          })}
                        >
                          <i className={`fa-solid ${activeDeal.protectionDisabledByUser ? 'fa-shield-halved' : 'fa-shield'}`} /> {activeDeal.protectionDisabledByUser ? 'Re-enable TP/SL' : 'Remove TP/SL'}
                        </button>
                      )}
                      {isDca && status !== 'stopped' && activeDeal && (
                        <button
                          type="button"
                          className="bots-btn danger"
                          disabled={!!actionBusy}
                          onClick={() => setConfirm({
                            title: 'Close the deal now?',
                            text: `This cancels the resting take-profit / safety orders and sends a market ${dcaLong ? 'sell' : 'buy'} to close ${fmtNum(dcaQty, 6)} ${bot.symbol} at the live price.`,
                            actions: [{ label: 'Close at market', tone: 'danger', run: () => api.post(`${base}/close-deal`, {}), done: 'Deal closed at market.' }],
                          })}
                        >
                          <i className="fa-solid fa-xmark" /> Close deal now
                        </button>
                      )}
                      {!isDca && (status === 'running' || inv !== 0) && (
                        <button
                          type="button"
                          className="bots-btn danger"
                          disabled={!!actionBusy}
                          onClick={() => setConfirm({
                            title: 'Close all inventory at market?',
                            text: inv !== 0
                              ? `Closes ${fmtNum(Math.abs(inv), 6)} ${bot.symbol} at market, cancels resting orders${status === 'running' ? ' and re-arms the ladder around the live price.' : '.'}`
                              : 'No inventory is open — this only cancels the resting orders and re-places the ladder.',
                            actions: [{ label: 'Close all', tone: 'danger', run: () => api.post(`${base}/close-all`, {}), done: 'Grid inventory closed.' }],
                          })}
                        >
                          <i className="fa-solid fa-xmark" /> Close all
                        </button>
                      )}
                    </div>
                  </div>

                  <div className={`bd-scanbar${status === 'running' ? '' : status === 'paused' ? ' is-paused' : ' is-stopped'}`}>
                    <i className={`fa-solid ${status === 'paused' ? 'fa-pause' : status === 'stopped' ? 'fa-circle-stop' : isDca ? 'fa-arrow-trend-down' : 'fa-border-all'}`} />
                    <span>{statusLead}</span>
                    {status !== 'stopped' && <span className="bd-scanbar-time">{status === 'paused' ? 'On hold' : 'Active'}</span>}
                  </div>

                  {status === 'running' && bot.nextDealAt && !activeDeal && isDca && (
                    <div className="bd-idle-note"><i className="fa-solid fa-hourglass-half" /> Cooldown — next deal eligible from {fmtTime(bot.nextDealAt)}</div>
                  )}

                  {isDca ? (
                    activeDeal ? dcaDealBlock(activeDeal) : (
                      <div className="bd-idle-note">
                        <i className={`fa-solid ${status === 'running' ? (triggerMode === 'indicator' ? 'fa-chart-line' : 'fa-hourglass-half') : status === 'paused' ? 'fa-pause' : 'fa-circle-stop'}`} />
                        {status === 'running' ? waitingForTriggerText : status === 'paused' ? 'Paused — resume to continue the ladder' : 'Stopped — deploy again to start a new deal'}
                      </div>
                    )
                  ) : (
                    <>
                      <div className="bd-deal-stats is-quad">
                        <div className="bd-deal-stat">
                          <span>Realized grid profit</span>
                          <strong className={n(bot.realizedProfit) >= 0 ? 'up' : 'down'}>{fmtSignedUsd(bot.realizedProfit)}</strong>
                          <small>{bot.completedCycles || 0} cycle{bot.completedCycles === 1 ? '' : 's'} · fees {fmtUsd(bot.totalFees)}</small>
                        </div>
                        <div className="bd-deal-stat">
                          <span>Inventory{price > 0 ? ` @ ${fmtPx(price)}` : ''}</span>
                          <strong>{inv === 0 ? 'Flat' : `${fmtNum(Math.abs(inv), 5)} ${inv > 0 ? 'long' : 'short'}`}</strong>
                          <small>{inv !== 0 ? `avg cost ${fmtPx(avgInv)}` : 'no open inventory'}</small>
                        </div>
                        <div className="bd-deal-stat">
                          <span>Unrealized P&amp;L</span>
                          <strong className={gridUnreal >= 0 ? 'up' : 'down'}>{inv !== 0 && price > 0 ? fmtSignedUsd(gridUnreal) : '—'}</strong>
                          <small>{inv !== 0 ? (price > 0 ? 'on held inventory' : 'price unavailable') : 'flat'}</small>
                        </div>
                        <div className="bd-deal-stat">
                          <span>Range / trailing shifts</span>
                          <strong>{fmtPx(bot.lowerPrice)} – {fmtPx(bot.upperPrice)}</strong>
                          <small>{bot.gridShiftCount || 0} trailing shift{bot.gridShiftCount === 1 ? '' : 's'}</small>
                        </div>
                      </div>
                      {gridLadderBlock()}
                    </>
                  )}
                  {bot.health && bot.health.state && bot.health.state !== 'ok' && (
                    <div className="dg-error-line"><i className="fa-solid fa-heart-pulse" /> Health: {bot.health.state}{bot.health.reason ? ` — ${bot.health.reason}` : ''}</div>
                  )}
                  {bot.lastError && (
                    <div className="dg-error-line"><i className="fa-solid fa-triangle-exclamation" /> {bot.lastError}</div>
                  )}
                </section>

                <section className="bots-panel bd-rules">
                  <div className="bd-card-head">
                    <div>
                      <h3>Configuration</h3>
                      <p>{isDca ? 'DCA ladder parameters saved to this bot' : 'Range, sizing and trailing saved to this bot'}</p>
                    </div>
                    <div className="bd-card-head-actions">
                      <button type="button" className="bd-link-btn" onClick={() => setTab('settings')}>
                        <i className="fa-solid fa-sliders" /> View settings
                      </button>
                    </div>
                  </div>
                  <dl className="bd-kv">
                    {configTiles}
                  </dl>
                </section>
              </div>
            </div>
          )}

          {tab === 'positions' && (
            <div className="bd-tabpanel" id="bd-panel-positions" role="tabpanel" aria-labelledby="bd-tab-positions">
              <section className="bots-panel bots-positions bd-positions-panel">
                <div className="bots-panel-head">
                  <div>
                    <h3>Positions</h3>
                    <p>{isDca ? 'Active deal and closed deal history for this bot' : 'Held inventory and completed grid cycles for this bot'}</p>
                  </div>
                  <div className="bots-tabs" role="tablist" aria-label="Position view">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={posView === 'open'}
                      className={posView === 'open' ? 'active' : ''}
                      onClick={() => setPosView('open')}
                    >
                      {isDca ? 'Active deal' : 'Inventory'} <span>{openCount}</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={posView === 'closed'}
                      className={posView === 'closed' ? 'active' : ''}
                      onClick={() => setPosView('closed')}
                    >
                      {isDca ? 'Closed deals' : 'Completed cycles'} <span>{closedCount}</span>
                    </button>
                  </div>
                </div>

                {posView === 'open' ? (
                  isDca ? (
                    activeDeal ? dcaDealBlock(activeDeal) : (
                      <div className="bots-empty compact">
                        <i className="fa-solid fa-crosshairs" />
                        <strong>No active deal</strong>
                        <span>{status === 'running' ? 'The bot is waiting to open its next DCA deal.' : 'Start this DCA bot to open a deal.'}</span>
                      </div>
                    )
                  ) : (
                    lotsN ? (
                      <>
                        <p className="bd-note-count">{pendingN} resting order{pendingN === 1 ? '' : 's'} on the ladder · {lotsN} lot{lotsN === 1 ? '' : 's'} holding inventory{price > 0 ? ` · live ${fmtPx(price)}` : ''}</p>
                        <div className="bd-table-wrap">
                          <table className="bd-table">
                            <thead>
                              <tr><th scope="col">Level</th><th scope="col">Side</th><th scope="col">Entry price</th><th scope="col">Quantity</th><th scope="col">Live price</th><th scope="col">Unrealized P&amp;L</th></tr>
                            </thead>
                            <tbody>
                              {lots.map((l) => {
                                const lotPnl = price > 0 && n(l.lotPrice) > 0 ? (lotShort ? n(l.lotPrice) - price : price - n(l.lotPrice)) * Math.abs(n(l.lotQty)) : null;
                                return (
                                  <tr key={l._id || l.levelIndex}>
                                    <td className="is-strong">L{(Number(l.levelIndex) || 0) + 1}</td>
                                    <td><span className={`bd-side ${lotShort ? 'short' : 'long'}`}>{lotShort ? 'Short' : 'Long'}</span></td>
                                    <td>{fmtPx(l.lotPrice)}</td>
                                    <td>{fmtNum(l.lotQty, 5)}</td>
                                    <td>{price > 0 ? fmtPx(price) : '—'}</td>
                                    <td className={lotPnl == null ? 'is-muted' : pnlCls(lotPnl)}>{lotPnl == null ? '—' : fmtSignedUsd(lotPnl)}</td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                        {gridLadderBlock()}
                      </>
                    ) : (
                      <div className="bots-empty compact">
                        <i className="fa-solid fa-crosshairs" />
                        <strong>No open inventory</strong>
                        <span>{pendingN ? `${pendingN} resting order${pendingN === 1 ? '' : 's'} waiting on the ladder.` : status === 'running' ? 'The grid is flat and waiting for price to reach its levels.' : 'Start this grid bot to place its ladder.'}</span>
                      </div>
                    )
                  )
                ) : isDca ? (
                  closedDeals.length ? (
                    <>
                      <p className="bd-note-count">{closedDeals.length} closed deal{closedDeals.length === 1 ? '' : 's'} · realized {fmtSignedUsd(closedDeals.reduce((sum, d) => sum + n(d.realizedPnl), 0))}</p>
                      <div className="bd-table-wrap">
                        <table className="bd-table">
                          <thead>
                            <tr><th scope="col">Closed</th><th scope="col">Direction</th><th scope="col">Avg entry</th><th scope="col">Exit</th><th scope="col">Quantity</th><th scope="col">Safety filled</th><th scope="col">Realized P&amp;L</th><th scope="col">Reason</th></tr>
                          </thead>
                          <tbody>
                            {closedDeals.map((d) => (
                              <tr key={d._id}>
                                <td className="is-muted">{fmtTime(d.closedAt || d.openedAt)}</td>
                                <td><span className={`bd-side ${d.direction === 'short' ? 'short' : 'long'}`}>{String(d.direction || 'long').toUpperCase()}</span></td>
                                <td>{fmtPx(d.averageEntryPrice)}</td>
                                <td>{fmtPx(d.exitPrice)}</td>
                                <td>{fmtNum(d.totalQty, 5)}</td>
                                <td>{d.safetyOrdersFilled ?? d.safetyOrders?.length ?? 0}</td>
                                <td className={pnlCls(d.realizedPnl)}>{fmtSignedUsd(d.realizedPnl)}</td>
                                <td className="is-muted">{cap(d.closeReason || d.status || 'closed')}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  ) : (
                    <div className="bots-empty compact">
                      <i className="fa-solid fa-clock-rotate-left" />
                      <strong>No closed deals yet</strong>
                      <span>Finished deals for this DCA bot will be listed here with their realized P&amp;L.</span>
                    </div>
                  )
                ) : (
                  fills.length ? (
                    <>
                      <p className="bd-note-count">{fills.length} completed cycle{fills.length === 1 ? '' : 's'} · realized {fmtSignedUsd(fills.reduce((sum, f) => sum + n(f.profit), 0))}</p>
                      <div className="bd-table-wrap">
                        <table className="bd-table">
                          <thead>
                            <tr><th scope="col">Completed</th><th scope="col">Cycle</th><th scope="col">Buy price</th><th scope="col">Sell price</th><th scope="col">Quantity</th><th scope="col">Net profit</th><th scope="col">Fees</th></tr>
                          </thead>
                          <tbody>
                            {fills.map((f) => (
                              <tr key={f._id}>
                                <td className="is-muted">{fmtTime(f.filledAt || f.createdAt)}</td>
                                <td><span className={`bd-side ${f.side === 'short' ? 'short' : 'long'}`}>{f.side === 'short' ? 'SELL → BUY' : 'BUY → SELL'}</span></td>
                                <td>{fmtPx(f.buyPrice)}</td>
                                <td>{fmtPx(f.sellPrice)}</td>
                                <td>{fmtNum(f.qty, 5)}</td>
                                <td className={pnlCls(f.profit)}>{fmtSignedUsd(f.profit)}</td>
                                <td className="is-muted">{fmtUsd(f.fees)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  ) : (
                    <div className="bots-empty compact">
                      <i className="fa-solid fa-clock-rotate-left" />
                      <strong>No completed cycles yet</strong>
                      <span>Every completed buy → sell cycle on this grid bot will be listed here with its profit.</span>
                    </div>
                  )
                )}
              </section>
            </div>
          )}

          {tab === 'performance' && (
            <div className="bd-tabpanel" id="bd-panel-performance" role="tabpanel" aria-labelledby="bd-tab-performance">
              <BotPerformance
                trades={perfTrades}
                strategies={[{ _id: '__bot__', name: botName }]}
                showFilter={false}
              />
            </div>
          )}

          {tab === 'logs' && (
            <div className="bd-tabpanel" id="bd-panel-logs" role="tabpanel" aria-labelledby="bd-tab-logs">
              <section className="bots-panel bots-activity bd-logs-panel">
                <div className="bots-panel-head">
                  <div>
                    <h3>Activity logs</h3>
                    <p>{status === 'stopped' && !logs.length ? 'Start this bot to stream its events' : `Order events, fills and engine notes for this ${isDca ? 'DCA' : 'Grid'} bot`}</p>
                  </div>
                  <span className="bd-note-count">{sortedLogs.length} event{sortedLogs.length === 1 ? '' : 's'}</span>
                </div>
                {sortedLogs.length === 0 ? (
                  <div className="bots-empty compact">
                    <i className="fa-solid fa-satellite-dish" />
                    <strong>No activity yet</strong>
                    <span>Every order, fill, pause and engine note for this bot will appear here.</span>
                  </div>
                ) : (
                  <div className="bots-feed">
                    {sortedLogs.slice(0, 300).map((log) => {
                      const meta = logMeta(log.level);
                      return (
                        <div key={String(log._id || `${log.timestamp}-${log.message}`)} className={`bots-feed-row ${log.level}`}>
                          <span className="bots-feed-icon"><i className={`fa-solid ${meta.icon}`} /></span>
                          <div className="bots-feed-copy">
                            <p title={log.message}>{log.message}</p>
                            <time>{fmtTime(log.timestamp)} · {meta.label}</time>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          )}

          {tab === 'settings' && (
            <div className="bd-tabpanel" id="bd-panel-settings" role="tabpanel" aria-labelledby="bd-tab-settings">
              <div className="bd-settings-grid">
                <section className="bots-panel bd-settings-card">
                  <div className="bd-card-head">
                    <div>
                      <h3>{isDca ? 'DCA bot settings' : 'Grid bot settings'}</h3>
                      <p>{isDca ? 'Ladder, take-profit and risk parameters for this bot' : 'Range, ladder and capital parameters for this bot'}</p>
                    </div>
                  </div>
                  <dl className="bd-kv bd-kv-3">
                    <div><dt>Entry engine</dt><dd>{isDca ? 'DCA ladder' : 'Grid ladder'}</dd></div>
                    <div><dt>Execution account</dt><dd>{isDemoBot ? 'Scanr Demo · Paper' : `${venueLabel} Live`}</dd></div>
                    <div><dt>State</dt><dd>{statusLabel}</dd></div>
                    {isDca && <div><dt>Entry trigger</dt><dd>{triggerModeText}<small>{triggerMode === 'indicator' ? (triggerConditionText || 'No conditions') : 'Immediate'}</small></dd></div>}
                    {configTiles}
                  </dl>
                  <p className="bd-settings-card-note">
                    These parameters are saved when the bot is deployed. To run with different values, stop and delete this bot, then deploy a new one from the Bots page.
                  </p>
                </section>

                <section className="bots-panel bd-settings-card">
                  <div className="bd-card-head">
                    <div>
                      <h3>Danger zone</h3>
                      <p>Delete removes this bot&apos;s configuration</p>
                    </div>
                  </div>
                  <div className="bd-danger-row">
                    <p>
                      Deleting stops the bot if it is still active, cancels its resting orders and closes any open
                      {isDca ? ' deal' : ' inventory'} at market when needed. Closed history stays in the Journal. This cannot be undone.
                    </p>
                    <button
                      type="button"
                      className="bd-danger-btn"
                      onClick={openDeleteConfirm}
                      disabled={!!actionBusy}
                    >
                      <i className="fa-solid fa-trash" /> Delete bot
                    </button>
                  </div>
                </section>
              </div>
            </div>
          )}
        </>
      )}

      {toastEl}
      {confirmEl}
    </div>
  );
}
