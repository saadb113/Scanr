import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import CoinIcon from '../components/CoinIcon';
import BotPerformance from '../components/bots/BotPerformance';
import DcaGridDetail from '../components/bots/DcaGridDetail';
import SpotGridDetail from '../components/bots/SpotGridDetail';
import './Bots.css';
import './BotDetail.css';

const PKT_OFFSET = 5 * 60 * 60 * 1000;

const LOG_FILTERS = [
  { value: 'key', label: 'Key events' },
  { value: 'all', label: 'All activity' },
];

const HISTORY_PAGE_SIZE = 20;
const LOG_HISTORY_PAGE_SIZE = 50;

function csvCell(value) {
  const text = value == null ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function tradeResult(trade) {
  const exit = Number(trade.exitPrice);
  const sl = Number(trade.sl);
  const tp = Number(trade.tp);
  const isLong = !/sell|short/i.test(String(trade.side || ''));
  if (!Number.isFinite(exit) || exit <= 0) return { label: 'Closed', tone: '' };
  if (sl > 0 && (isLong ? exit <= sl : exit >= sl)) return { label: 'SL', tone: 'neg' };
  if (tp > 0 && (isLong ? exit >= tp : exit <= tp)) return { label: 'TP', tone: 'pos' };
  return { label: 'Closed', tone: '' };
}

const POPULAR_COINS = [
  'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT',
  'AVAXUSDT', 'LINKUSDT', 'SUIUSDT', 'TONUSDT', 'TRXUSDT', 'DOTUSDT', 'LTCUSDT',
  'BCHUSDT', 'NEARUSDT', 'APTUSDT', 'ARBUSDT', 'OPUSDT', 'PEPEUSDT', 'WIFUSDT',
  'BONKUSDT', '1000SHIBUSDT', '1000PEPEUSDT', 'ENAUSDT', 'JUPUSDT', 'ONDOUSDT',
  'SEIUSDT', 'TIAUSDT', 'INJUSDT',
];

function formatScanInterval(seconds) {
  const value = Math.max(1, Math.min(86400, Math.round(Number(seconds) || 30)));
  if (value % 86400 === 0) return `${value / 86400}d`;
  if (value % 3600 === 0) return `${value / 3600}h`;
  if (value % 60 === 0) return `${value / 60}m`;
  return `${value}s`;
}

function parseScanInterval(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) return { seconds: null, error: 'Enter a scan interval like 30s, 1m, 1h or 1d.' };
  const match = raw.match(/^(\d+)([smhd])?$/);
  if (!match) {
    return {
      seconds: null,
      error: 'Use a number with s, m, h or d — for example 30s, 5m, 1h or 1d.',
    };
  }
  const amount = Number(match[1]);
  const unit = match[2] || 's';
  const factor = { s: 1, m: 60, h: 3600, d: 86400 }[unit];
  const seconds = amount * factor;
  if (!Number.isFinite(seconds) || amount < 1) {
    return { seconds: null, error: 'Interval must be at least 1 second.' };
  }
  if (seconds > 86400) {
    return { seconds: null, error: 'Maximum scan interval is 1 day (1d).' };
  }
  return { seconds, error: '' };
}

function parseIntegerField(value, min, max, label) {
  const raw = String(value || '').trim();
  if (!/^\d+$/.test(raw)) {
    return { value: null, error: `${label} must be a whole number.` };
  }
  const number = Number(raw);
  if (!Number.isFinite(number) || number < min || number > max) {
    return { value: null, error: `${label} must be between ${min} and ${max}.` };
  }
  return { value: number, error: '' };
}

function parseMoneyField(value, label) {
  const raw = String(value || '').trim();
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) {
    return { value: null, error: `${label} must be a dollar amount, e.g. 50 or 100.50.` };
  }
  const number = Number(raw);
  if (!Number.isFinite(number) || number < 0 || number > 10000000) {
    return { value: null, error: `${label} must be between $0 and $10,000,000.` };
  }
  return { value: number, error: '' };
}

function pktDayStart(now = Date.now()) {
  const pkt = new Date(now + PKT_OFFSET);
  return Date.UTC(pkt.getUTCFullYear(), pkt.getUTCMonth(), pkt.getUTCDate()) - PKT_OFFSET;
}

function timeAgo(value, now) {
  if (!value) return '—';
  const stamp = new Date(value).getTime();
  if (!Number.isFinite(stamp)) return '—';
  const seconds = Math.max(0, Math.floor((now - stamp) / 1000));
  if (seconds < 5) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function fmtClock(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });
}

function fmtDateTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });
}

function fmtPrice(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n === 0) return '—';
  if (n >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (n >= 1) return n.toLocaleString('en-US', { maximumFractionDigits: 4 });
  return n.toPrecision(4);
}

function fmtSignedMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n === 0) return '$0.00';
  const abs = Math.abs(n);
  const digits = abs < 1 ? 4 : 2;
  return `${n > 0 ? '+' : '-'}$${abs.toFixed(digits)}`;
}

function pnlClass(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n === 0) return '';
  return n > 0 ? 'pos' : 'neg';
}

function pairLabel(coins) {
  const list = Array.isArray(coins) ? coins.filter(Boolean) : [];
  if (!list.length) return 'Default pairs';
  if (list.length <= 2) return list.join(' · ');
  return `${list.slice(0, 2).join(' · ')} +${list.length - 2}`;
}

function parseCoins(text) {
  return [...new Set(
    String(text || '')
      .toUpperCase()
      .split(/[,\s]+/)
      .map((coin) => coin.trim())
      .filter(Boolean),
  )];
}

function collectActions(blocks, out = []) {
  for (const block of blocks || []) {
    out.push(...(block.actions || []));
    if (block.children?.length) collectActions(block.children, out);
  }
  return out;
}

function isForexTrade(trade) {
  const symbol = String(trade?.symbol || '');
  return trade?.assetClass === 'forex' || trade?.exchange === 'oanda' || symbol.includes('_');
}

function strategyMeta(strategy) {
  const ifBlocks = strategy?.blocks?.ifBlocks || [];
  let actions = collectActions(ifBlocks);
  if (!actions.length && Array.isArray(strategy?.blocks?.actions)) actions = strategy.blocks.actions;

  const entry = actions.find((block) => (
    block.type === 'ENTER_POSITION'
    || block.type === 'ENTER_LONG'
    || block.type === 'ENTER_SHORT'
  ));
  const short = entry?.type === 'ENTER_SHORT' || entry?.params?.direction === 'short';
  const direction = entry ? (short ? 'Short' : 'Long') : 'Rules';
  const leverage = entry?.type === 'ENTER_POSITION'
    ? Math.max(1, Number(entry.params?.leverage) || 1)
    : 1;
  const isFxMeta = strategy?.assetClass === 'forex' || strategy?.venue === 'oanda' || strategy?.exchange === 'oanda';
  const size = entry?.type === 'ENTER_POSITION'
    ? `${entry.params?.sizeValue ?? 2}${entry.params?.sizeType === 'fixed_usdt' ? (isFxMeta ? ' acct ccy' : ' USDT') : '%'}`
    : null;
  const timeframe = (ifBlocks[0]?.timeframe || strategy?.timeframe || '5m').toUpperCase();
  const maxTrades = Number(strategy?.maxTradesPerDay) || 3;
  const drawdown = Number(strategy?.dailyDrawdownLimit) || 0;
  const maxDrawdown = Number(strategy?.maxDrawdownLimit) || 0;
  const maxConcurrent = Math.max(1, Number(strategy?.maxConcurrentPositions) || 1);
  const scanSeconds = Math.max(1, Math.min(86400, Number(strategy?.scanInterval) || 30));

  return {
    entry,
    direction,
    short,
    leverage,
    size,
    timeframe,
    maxTrades,
    drawdown,
    maxDrawdown,
    maxConcurrent,
    scanSeconds,
    conditions: (ifBlocks[0]?.conditions || []).length,
  };
}

function buildAccounts(bybitStore, binanceStore, oandaStore = null, demoStore = null) {
  // Live execution accounts plus the user's own Scanr Demo (paper) account.
  // The page filters this list to the active market mode.
  const list = [];
  if (binanceStore?.connected) {
    list.push({
      id: 'binance:mainnet',
      exchange: 'binance',
      env: 'mainnet',
      kind: 'live',
      label: 'Binance Live',
    });
  }
  if (oandaStore?.connected) {
    list.push({
      id: 'oanda:live',
      exchange: 'oanda',
      env: 'live',
      kind: 'live',
      label: 'OANDA Live',
    });
  }
  if (demoStore?.connected) {
    list.push({
      id: 'demo:paper',
      exchange: 'demo',
      env: 'paper',
      kind: 'demo',
      label: 'Scanr Demo',
    });
  }
  return list;
}

function strategyAccountId(strategy, accounts, bybitStore) {
  if (!strategy) return '';
  const isFx = strategy.assetClass === 'forex' || strategy.venue === 'oanda' || strategy.exchange === 'oanda';
  const venueAccounts = accounts.filter((account) => account.exchange === (isFx ? 'oanda' : 'binance') || account.exchange === 'demo');
  const saved = String(strategy.exchangeAccount || '');
  const isDemo = saved.toLowerCase().startsWith('demo:');
  if (saved && (isDemo || saved.startsWith(isFx ? 'oanda:' : 'binance:'))) {
    const savedAccount = venueAccounts.find((account) => account.id === saved);
    return savedAccount ? savedAccount.id : '';
  }
  return venueAccounts[0]?.id || '';
}

function executionInfo(strategy, accounts, bybitStore) {
  const isFx = strategy?.assetClass === 'forex' || strategy?.venue === 'oanda' || strategy?.exchange === 'oanda'
    || accounts[0]?.exchange === 'oanda';
  const venueLabel = isFx ? 'OANDA' : 'Binance';
  if (!strategy) return { connected: false, exchange: venueLabel, label: 'Alert-only', accountId: '' };
  const accountId = strategyAccountId(strategy, accounts, bybitStore);
  const account = accounts.find((item) => item.id === accountId);
  if (!account) {
    return {
      connected: false,
      exchange: venueLabel,
      label: isFx ? 'Not connected' : 'Alert-only',
      accountId: '',
    };
  }
  return {
    connected: true,
    exchange: account.kind === 'demo' ? 'Scanr Demo' : venueLabel,
    label: account.label,
    accountId,
  };
}

function logMeta(level) {
  switch (level) {
    case 'trade': return { icon: 'fa-arrow-right-arrow-left', label: 'Trade' };
    case 'signal': return { icon: 'fa-satellite-dish', label: 'Signal' };
    case 'warn': return { icon: 'fa-triangle-exclamation', label: 'Warning' };
    case 'error': return { icon: 'fa-circle-exclamation', label: 'Error' };
    default: return { icon: 'fa-circle-info', label: 'Info' };
  }
}

const DETAIL_TABS = [
  { id: 'overview', label: 'Overview', icon: 'fa-gauge-high' },
  { id: 'positions', label: 'Positions', icon: 'fa-crosshairs' },
  { id: 'performance', label: 'Performance', icon: 'fa-chart-line' },
  { id: 'logs', label: 'Logs', icon: 'fa-list-ul' },
  { id: 'settings', label: 'Settings', icon: 'fa-sliders' },
];

// New Altrady-style spot grids (spotGrid: true) get the dedicated detail page;
// legacy futures/OANDA grids created before the spot engine keep the old view.
function GridDetailGate({ id }) {
  const [legacy, setLegacy] = useState(null);
  useEffect(() => {
    let alive = true;
    api.get('/api/grid').then((res) => {
      const found = (res?.bots || []).find((b) => String(b._id) === String(id));
      if (alive) setLegacy(!found || found.spotGrid !== true);
    }).catch(() => { if (alive) setLegacy(true); });
    return () => { alive = false; };
  }, [id]);
  if (legacy === null) return <div className="page-shell bd-page"><div className="bd-loading"><i className="fa-solid fa-circle-notch fa-spin" /> Loading grid bot…</div></div>;
  return legacy ? <DcaGridDetail kind="grid" id={id} /> : <SpotGridDetail id={id} />;
}

export default function Bots() {
  const params = useParams();
  const kind = String(params.kind || '').toLowerCase();
  if (kind === 'grid') return <GridDetailGate id={String(params.id || '')} />;
  if (kind === 'dca') return <DcaGridDetail kind="dca" id={String(params.id || '')} />;
  return <StrategyBotPage />;
}

function StrategyBotPage() {
  const navigate = useNavigate();
  const { activeMode, setActiveMode } = useAuth();
  const isForex = activeMode === 'forex';
  // /bots/strategy/:id  -> one strategy bot's details
  // /bots/new/strategy  -> the deploy modal, returning to the hub when closed
  const params = useParams();
  const newFlowKind = String(params.newKind || '').toLowerCase();
  const isNewFlow = Boolean(newFlowKind);
  const routeKind = isNewFlow ? '' : 'strategy';
  const routeId = isNewFlow ? '' : String(params.id || '');
  
  const [strategies, setStrategies] = useState([]);
  const [status, setStatus] = useState({ running: false });
  const [logs, setLogs] = useState([]);
  const [keyLogs, setKeyLogs] = useState([]);
  const [trades, setTrades] = useState([]);
  const [livePositions, setLivePositions] = useState([]);
  const [livePositionsError, setLivePositionsError] = useState('');
  const [livePositionsLoaded, setLivePositionsLoaded] = useState(false);
  const [bybitStore, setBybitStore] = useState({});
  const [binanceStore, setBinanceStore] = useState({});
  const [oandaStore, setOandaStore] = useState({});
  const [demoStore, setDemoStore] = useState({});
  
  const [coreLoading, setCoreLoading] = useState(true);
  const [logsLoading, setLogsLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [logFilter, setLogFilter] = useState('key');
  const [selectLogs, setSelectLogs] = useState(false);
  const [selectedLogIds, setSelectedLogIds] = useState(() => new Set());
  const [tradeTab, setTradeTab] = useState('open');
  const [now, setNow] = useState(() => Date.now());

  const [deployOpen, setDeployOpen] = useState(false);
  const [detailTab, setDetailTab] = useState('overview');
  const [deployId, setDeployId] = useState(null);
  const [deployAccountId, setDeployAccountId] = useState('');
  const [deployCoins, setDeployCoins] = useState('');
  const [deployScanInterval, setDeployScanInterval] = useState('30s');
  const [deployMaxTrades, setDeployMaxTrades] = useState('3');
  const [deployDailyDrawdown, setDeployDailyDrawdown] = useState('50');
  const [deployMaxDrawdown, setDeployMaxDrawdown] = useState('0');
  const [deployMaxPositions, setDeployMaxPositions] = useState('1');
  const [deployError, setDeployError] = useState('');
  const [coinUniverse, setCoinUniverse] = useState(POPULAR_COINS);
  const [coinQuery, setCoinQuery] = useState('');
  const [coinOpen, setCoinOpen] = useState(false);
  const [coinHighlight, setCoinHighlight] = useState(0);

  const coinBoxRef = useRef(null);
  const coinInputRef = useRef(null);
  const [confirm, setConfirm] = useState(null);
  const [confirmError, setConfirmError] = useState('');
  const [deleteBotOpen, setDeleteBotOpen] = useState(false);
  const [deleteBotBusy, setDeleteBotBusy] = useState(false);
  const [deleteBotError, setDeleteBotError] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [toast, setToast] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyQuery, setHistoryQuery] = useState('');
  const [historyPage, setHistoryPage] = useState(1);
  const [historyStrategyId, setHistoryStrategyId] = useState('all');
  const [historySide, setHistorySide] = useState('all');
  const [historyCoin, setHistoryCoin] = useState('all');
  const [historyFrom, setHistoryFrom] = useState('');
  const [historyTo, setHistoryTo] = useState('');
  const [historySort, setHistorySort] = useState('newest');
  const [historyFiltersOpen, setHistoryFiltersOpen] = useState(false);
  const [logHistoryOpen, setLogHistoryOpen] = useState(false);
  const [logQuery, setLogQuery] = useState('');
  const [logPage, setLogPage] = useState(1);

  const toastTimerRef = useRef(null);

  const showToast = useCallback((message) => {
    setToast(message);
    window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(''), 2800);
  }, []);

  useEffect(() => () => window.clearTimeout(toastTimerRef.current), []);

  const loadCore = useCallback(async () => {
    const [strategyRes, statusRes, tradesRes, binanceRes, oandaRes, demoRes] = await Promise.allSettled([
      api.get('/api/strategy'),
      api.get('/api/strategy/bot/status'),
      api.get('/api/strategy/bot/trades'),
      api.get('/api/binance-store'),
      api.get('/api/oanda-store'),
      api.get('/api/demo-store'),
    ]);

    if (strategyRes.status === 'fulfilled') {
      setStrategies((strategyRes.value?.strategies || []).filter((s) => (s.assetClass === 'forex') === isForex));
    }
    if (statusRes.status === 'fulfilled') setStatus(statusRes.value || { running: false });
    if (tradesRes.status === 'fulfilled') {
      // Bot trades belong to one market mode: forex (OANDA / BASE_QUOTE) or
      // crypto (Binance / *USDT). Never mix them across modes.
      setTrades((tradesRes.value?.trades || []).filter((t) => isForexTrade(t) === isForex));
    }

    if (binanceRes.status === 'fulfilled') {
      setBinanceStore(binanceRes.value && typeof binanceRes.value === 'object' ? binanceRes.value : {});
    }
    if (oandaRes.status === 'fulfilled') {
      setOandaStore(oandaRes.value && typeof oandaRes.value === 'object' ? oandaRes.value : {});
    }
    if (demoRes.status === 'fulfilled') {
      setDemoStore(demoRes.value && typeof demoRes.value === 'object' ? demoRes.value : {});
    }

    if (strategyRes.status === 'rejected' || statusRes.status === 'rejected') {
      setLoadError('Some bot data could not be loaded.');
    } else {
      setLoadError('');
    }
    setCoreLoading(false);
  }, [isForex]);

  const loadLogs = useCallback(async () => {
    try {
      // This bot's details only: fetch just the events of the strategy on screen.
      const scope = routeId
        ? `strategyId=${encodeURIComponent(routeId)}`
        : `assetClass=${isForex ? 'forex' : 'crypto'}`;
      const data = await api.get(`/api/strategy/bot/logs?limit=2000&${scope}`);
      const list = data?.logs || [];
      setLogs(list);
      setKeyLogs(list.filter((log) => ['trade', 'signal', 'warn', 'error'].includes(log.level)));
    } catch {
      /* keep the last good feed */
    } finally {
      setLogsLoading(false);
    }
  }, [isForex, routeId]);

  const refreshAll = useCallback(async () => {
    await Promise.all([loadCore(), loadLogs()]);
  }, [loadCore, loadLogs]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Coin combobox universe. Crypto pulls the Binance USD-M perpetual list;
  // forex uses the OANDA instrument registry (EUR_USD, GBP_USD, XAU_USD, ...).
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    if (isForex) {
      api.get('/api/instruments?assetClass=forex').then((d) => {
        if (cancelled) return;
        const list = (d?.instruments || []).map((i) => i.symbol).filter(Boolean);
        if (list.length) setCoinUniverse(list);
      }).catch(() => { /* keep the popular list */ });
      return () => { cancelled = true; };
    }
    fetch('https://fapi.binance.com/fapi/v1/exchangeInfo', { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (cancelled || !data?.symbols) return;
        const live = data.symbols
          .filter((item) => (
            item.status === 'TRADING'
            && item.contractType === 'PERPETUAL'
            && item.quoteAsset === 'USDT'
          ))
          .map((item) => item.symbol);
        if (live.length) {
          setCoinUniverse([...new Set([...POPULAR_COINS, ...live])].sort((a, b) => a.localeCompare(b)));
        }
      })
      .catch(() => { /* keep the popular list */ });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [isForex]);

  useEffect(() => {
    if (!coinOpen) return undefined;
    function onDoc(event) {
      if (coinBoxRef.current && !coinBoxRef.current.contains(event.target)) setCoinOpen(false);
    }
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [coinOpen]);

  useEffect(() => {
    if (!deployOpen) {
      setCoinOpen(false);
      setCoinQuery('');
    }
  }, [deployOpen]);

  const engineRunning = Boolean(status?.running);
  const activeId = status?.strategyId ? String(status.strategyId) : '';
  // The engine has one bot slot per account, not per market mode. Only treat
  // it as running on this page when its strategy belongs to the current mode;
  // a bot running in the other mode is surfaced as a switch-mode banner below.
  const runningStrategy = useMemo(() => {
    if (!engineRunning) return null;
    return strategies.find((s) => String(s._id) === activeId)
      || strategies.find((s) => s.isActive)
      || null;
  }, [engineRunning, strategies, activeId]);
  const otherModeRunning = engineRunning && !runningStrategy;
  const running = engineRunning && !otherModeRunning;
  const paused = running && Boolean(status?.paused);
  const accounts = useMemo(() => buildAccounts(bybitStore, binanceStore, oandaStore, demoStore)
    .filter((account) => account.exchange === (isForex ? 'oanda' : 'binance') || account.exchange === 'demo'), [bybitStore, binanceStore, oandaStore, demoStore, isForex]);
  // Everything on this page is scoped to the one strategy bot in the route.
  const botTrades = useMemo(
    () => trades.filter((trade) => String(trade.strategyId) === String(routeId)),
    [trades, routeId],
  );
  const hasOpenTrades = botTrades.some((trade) => trade.status === 'open');
  const bot = useMemo(
    () => strategies.find((s) => String(s._id) === String(routeId)) || null,
    [strategies, routeId],
  );
  const botMeta = useMemo(() => (bot ? strategyMeta(bot) : null), [bot]);
  const botExecution = useMemo(
    () => executionInfo(bot, accounts, bybitStore),
    [bot, accounts, bybitStore],
  );
  const botIsLive = Boolean(running && bot && String(runningStrategy?._id) === String(bot._id));
  const botPaused = botIsLive && Boolean(paused);
  const botStatusKey = !botIsLive ? 'stopped' : botPaused ? 'paused' : 'running';
  const botStatusLabel = botPaused ? 'Paused' : botIsLive ? 'Running' : 'Stopped';

  useEffect(() => {
    window.scrollTo(0, 0);
  }, []);

  useEffect(() => {
    setDetailTab('overview');
  }, [routeId]);

  // /bots/new/strategy opens the deploy modal once strategies + accounts are loaded.
  const routeHandledRef = useRef('');
  useEffect(() => {
    if (coreLoading || !isNewFlow) return;
    if (routeHandledRef.current === newFlowKind) return;
    routeHandledRef.current = newFlowKind;
    openDeploy();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coreLoading, isNewFlow, newFlowKind]);

  // Closing the deploy modal opened from /bots/new/strategy returns to the hub.
  const newFlowOpenedRef = useRef(false);
  useEffect(() => {
    if (!isNewFlow) return undefined;
    if (deployOpen) {
      newFlowOpenedRef.current = true;
      return undefined;
    }
    if (!newFlowOpenedRef.current) return undefined;
    const timer = window.setTimeout(() => navigate('/bots', { replace: true }), 80);
    return () => window.clearTimeout(timer);
  }, [isNewFlow, deployOpen, navigate]);

  useEffect(() => {
    if (!engineRunning && !hasOpenTrades) return undefined;
    let cancelled = false;
    const logScope = routeId
      ? `strategyId=${encodeURIComponent(routeId)}`
      : `assetClass=${isForex ? 'forex' : 'crypto'}`;
    const timer = window.setInterval(async () => {
      try {
        const [statusData, tradeData, logData] = await Promise.all([
          api.get('/api/strategy/bot/status'),
          api.get('/api/strategy/bot/trades'),
          api.get(`/api/strategy/bot/logs?limit=2000&${logScope}`),
        ]);
        if (cancelled) return;
        setStatus(statusData || { running: false });
        setTrades((tradeData?.trades || []).filter((t) => isForexTrade(t) === isForex));
        const list = logData?.logs || [];
        setLogs(list);
        setKeyLogs(list.filter((log) => ['trade', 'signal', 'warn', 'error'].includes(log.level)));
      } catch {
        /* next tick retries */
      }
    }, 7000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [engineRunning, hasOpenTrades, isForex, routeId]);

  useEffect(() => {
    const locked = deployOpen || Boolean(confirm) || historyOpen || logHistoryOpen;
    document.body.classList.toggle('modal-open', locked);
    return () => document.body.classList.remove('modal-open');
  }, [deployOpen, confirm, historyOpen, logHistoryOpen]);

  useEffect(() => {
    if (!deployOpen && !confirm && !historyOpen && !logHistoryOpen) return undefined;
    function onKey(event) {
      if (event.key !== 'Escape' || actionBusy) return;
      if (deployOpen) setDeployOpen(false);
      if (historyOpen) setHistoryOpen(false);
      if (logHistoryOpen) setLogHistoryOpen(false);
      if (confirm) {
        setConfirm(null);
        setConfirmError('');
      }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [deployOpen, confirm, historyOpen, logHistoryOpen, actionBusy]);

  const sortedStrategies = useMemo(() => {
    const list = [...strategies];
    list.sort((a, b) => {
      const aRunning = running && String(a._id) === activeId;
      const bRunning = running && String(b._id) === activeId;
      if (aRunning !== bRunning) return aRunning ? -1 : 1;
      return new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0);
    });
    return list;
  }, [strategies, running, activeId]);

  const runningMeta = useMemo(
    () => (runningStrategy ? strategyMeta(runningStrategy) : null),
    [runningStrategy],
  );

  const execution = useMemo(
    () => executionInfo(runningStrategy, accounts, bybitStore),
    [runningStrategy, accounts, bybitStore],
  );

  const dayStart = pktDayStart(now);

  const openTrades = useMemo(
    () => botTrades
      .filter((trade) => trade.status === 'open')
      .sort((a, b) => new Date(b.openedAt || 0) - new Date(a.openedAt || 0)),
    [botTrades],
  );

  const openSymbolsKey = openTrades.map((trade) => String(trade.symbol).toUpperCase()).join(',');
  const openStrategyId = openTrades[0]?.strategyId || activeId;

  const liveBySymbol = useMemo(() => {
    const map = new Map();
    for (const position of livePositions) {
      map.set(String(position.symbol).toUpperCase(), position);
    }
    return map;
  }, [livePositions]);

  // Live unrealised PnL comes from the exchange position, not the closed-trade
  // record. Poll it whenever a bot position is open, even if the bot is paused.
  useEffect(() => {
    if (!openSymbolsKey) {
      setLivePositions([]);
      setLivePositionsError('');
      setLivePositionsLoaded(false);
      return undefined;
    }
    let cancelled = false;
    const load = async () => {
      try {
        const query = openStrategyId ? `?strategyId=${openStrategyId}` : '';
        const data = await api.get(`/api/strategy/bot/positions${query}`);
        if (cancelled) return;
        setLivePositions(data?.positions || []);
        setLivePositionsError(
          data?.alertOnly
            ? 'Alert-only mode'
            : data?.liveError
              ? 'Live PnL unavailable'
              : '',
        );
        setLivePositionsLoaded(true);
      } catch {
        if (cancelled) return;
        setLivePositionsError('Live PnL unavailable');
        setLivePositionsLoaded(true);
      }
    };
    load();
    const timer = window.setInterval(load, 7000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [openSymbolsKey, openStrategyId]);

  const closedTrades = useMemo(
    () => botTrades
      .filter((trade) => trade.status !== 'open')
      .sort((a, b) => new Date(b.closedAt || 0) - new Date(a.closedAt || 0)),
    [botTrades],
  );

  const strategyName = useCallback((id) => (
    strategies.find((strategy) => String(strategy._id) === String(id))?.name || 'Deleted strategy'
  ), [strategies]);

  const historyCoins = useMemo(
    () => [...new Set(closedTrades.map((trade) => String(trade.symbol || '').toUpperCase()).filter(Boolean))].sort(),
    [closedTrades],
  );

  const historyStrategyOptions = useMemo(() => {
    const list = bot ? [{ id: String(bot._id), name: bot.name || 'Untitled Strategy' }] : [];
    return list;
  }, [bot]);

  const historyTrades = useMemo(() => {
    const query = historyQuery.trim().toLowerCase();
    const fromMs = historyFrom ? new Date(`${historyFrom}T00:00:00`).getTime() : null;
    const toMs = historyTo ? new Date(`${historyTo}T23:59:59.999`).getTime() : null;
    const filtered = closedTrades.filter((trade) => {
      if (historyStrategyId !== 'all' && String(trade.strategyId) !== historyStrategyId) return false;
      if (historySide !== 'all') {
        const isShort = /sell|short/i.test(String(trade.side || ''));
        if (historySide === 'short' ? !isShort : isShort) return false;
      }
      if (historyCoin !== 'all' && String(trade.symbol || '').toUpperCase() !== historyCoin) return false;
      if (fromMs != null || toMs != null) {
        const closedMs = new Date(trade.closedAt || 0).getTime();
        if (!Number.isFinite(closedMs)) return false;
        if (fromMs != null && closedMs < fromMs) return false;
        if (toMs != null && closedMs > toMs) return false;
      }
      if (!query) return true;
      const name = strategyName(trade.strategyId).toLowerCase();
      return String(trade.symbol || '').toLowerCase().includes(query)
        || name.includes(query)
        || String(trade.side || '').toLowerCase().includes(query)
        || String(trade.closedAt || '').slice(0, 10).includes(query);
    });
    const sorted = [...filtered];
    if (historySort === 'oldest') sorted.sort((a, b) => new Date(a.closedAt || 0) - new Date(b.closedAt || 0));
    else if (historySort === 'pnl_desc') sorted.sort((a, b) => (Number(b.pnl) || 0) - (Number(a.pnl) || 0));
    else if (historySort === 'pnl_asc') sorted.sort((a, b) => (Number(a.pnl) || 0) - (Number(b.pnl) || 0));
    else if (historySort === 'symbol') sorted.sort((a, b) => String(a.symbol || '').localeCompare(String(b.symbol || '')));
    else sorted.sort((a, b) => new Date(b.closedAt || 0) - new Date(a.closedAt || 0));
    return sorted;
  }, [closedTrades, historyQuery, historyStrategyId, historySide, historyCoin, historyFrom, historyTo, historySort, strategyName]);

  const historyFiltersActive = historyQuery.trim() !== '' || historyStrategyId !== 'all'
    || historySide !== 'all' || historyCoin !== 'all' || historyFrom !== '' || historyTo !== '' || historySort !== 'newest';
  const historyFilterCount = [
    historyStrategyId !== 'all',
    historySide !== 'all',
    historyCoin !== 'all',
    historyFrom !== '',
    historyTo !== '',
    historySort !== 'newest',
  ].filter(Boolean).length;

  const resetHistoryFilters = useCallback(() => {
    setHistoryQuery('');
    setHistoryStrategyId('all');
    setHistorySide('all');
    setHistoryCoin('all');
    setHistoryFrom('');
    setHistoryTo('');
    setHistorySort('newest');
    setHistoryPage(1);
  }, []);

  const historyPageCount = Math.max(1, Math.ceil(historyTrades.length / HISTORY_PAGE_SIZE));
  const historyPageRows = historyTrades.slice(
    (historyPage - 1) * HISTORY_PAGE_SIZE,
    historyPage * HISTORY_PAGE_SIZE,
  );
  const historyStats = useMemo(() => {
    const net = historyTrades.reduce((sum, trade) => sum + (Number(trade.pnl) || 0), 0);
    const fees = historyTrades.reduce((sum, trade) => sum + (Number(trade.fees) || 0), 0);
    const wins = historyTrades.filter((trade) => Number(trade.pnl) > 0).length;
    return { net, fees, wins, losses: historyTrades.length - wins };
  }, [historyTrades]);

  useEffect(() => {
    setHistoryPage(1);
  }, [historyQuery, historyStrategyId, historySide, historyCoin, historyFrom, historyTo, historySort]);

  useEffect(() => {
    if (historyPage > historyPageCount) setHistoryPage(historyPageCount);
  }, [historyPage, historyPageCount]);

  const tradesToday = useMemo(
    () => botTrades.filter((trade) => new Date(trade.openedAt || 0).getTime() >= dayStart).length,
    [botTrades, dayStart],
  );

  const closedToday = useMemo(
    () => closedTrades.filter((trade) => new Date(trade.closedAt || 0).getTime() >= dayStart),
    [closedTrades, dayStart],
  );

  const closedTodayPnl = useMemo(
    () => closedToday.reduce((sum, trade) => sum + (Number(trade.pnl) || 0), 0),
    [closedToday],
  );

  const winRate = useMemo(() => {
    if (!closedToday.length) return null;
    const wins = closedToday.filter((trade) => Number(trade.pnl) > 0).length;
    return Math.round((wins / closedToday.length) * 100);
  }, [closedToday]);

  // Single-bot view: today's counters and drawdown follow this bot only.
  const activeStrategyKey = String(routeId || '');
  const activeTradesToday = tradesToday;
  const activeClosedToday = closedToday;
  const activePnl = closedTodayPnl;

  // Max peak-to-trough drawdown of this bot's closed-trade P&L (oldest first).
  const botDrawdown = useMemo(() => {
    const closedAsc = [...closedTrades].sort((a, b) => (
      new Date(a.closedAt || a.openedAt || 0) - new Date(b.closedAt || b.openedAt || 0)
    ));
    let runningPnl = 0;
    let peak = 0;
    let maxDd = 0;
    for (const trade of closedAsc) {
      runningPnl += Number(trade.pnl) || 0;
      peak = Math.max(peak, runningPnl);
      maxDd = Math.max(maxDd, peak - runningPnl);
    }
    return { max: maxDd, current: peak - runningPnl };
  }, [closedTrades]);

  // All-time realized P&L of this bot (sum of its closed trades).
  const totalPnl = useMemo(
    () => closedTrades.reduce((sum, trade) => sum + (Number(trade.pnl) || 0), 0),
    [closedTrades],
  );
  const totalWins = useMemo(
    () => closedTrades.filter((trade) => (Number(trade.pnl) || 0) > 0).length,
    [closedTrades],
  );
  const totalWinRate = closedTrades.length ? Math.round((totalWins / closedTrades.length) * 100) : null;

  const filteredLogs = useMemo(() => {
    const list = logFilter === 'all' ? logs : keyLogs;
    return [...list]
      .sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0));
  }, [logs, keyLogs, logFilter]);

  const visibleLogs = useMemo(() => filteredLogs.slice(0, 80), [filteredLogs]);

  const logHistoryList = useMemo(() => {
    const query = logQuery.trim().toLowerCase();
    if (!query) return filteredLogs;
    return filteredLogs.filter((log) => (
      String(log.message || '').toLowerCase().includes(query)
      || String(log.level || '').toLowerCase().includes(query)
    ));
  }, [filteredLogs, logQuery]);

  const logHistoryPageCount = Math.max(1, Math.ceil(logHistoryList.length / LOG_HISTORY_PAGE_SIZE));
  const logHistoryRows = logHistoryList.slice(
    (logPage - 1) * LOG_HISTORY_PAGE_SIZE,
    logPage * LOG_HISTORY_PAGE_SIZE,
  );

  useEffect(() => {
    setLogPage(1);
  }, [logQuery]);

  useEffect(() => {
    if (logPage > logHistoryPageCount) setLogPage(logHistoryPageCount);
  }, [logPage, logHistoryPageCount]);

  const keyEventCount = keyLogs.length;

  const selectedStrategy = useMemo(
    () => strategies.find((s) => String(s._id) === String(deployId)) || null,
    [strategies, deployId],
  );

  const selectedMeta = selectedStrategy ? strategyMeta(selectedStrategy) : null;
  const selectedAccount = accounts.find((account) => account.id === deployAccountId) || null;
  const selectedExecution = selectedAccount
    ? {
      connected: true,
      exchange: selectedAccount.kind === 'demo' ? 'Scanr Demo' : (isForex ? 'OANDA Live' : 'Binance Live'),
      label: selectedAccount.label,
      accountId: selectedAccount.id,
    }
    : executionInfo(selectedStrategy, accounts, bybitStore);
  const selectedIsRunning = running && selectedStrategy && String(selectedStrategy._id) === activeId;
  const effectiveSelectedAccount = selectedStrategy
    ? strategyAccountId(selectedStrategy, accounts, bybitStore)
    : '';
  const selectedAccountChanged = Boolean(deployAccountId && deployAccountId !== effectiveSelectedAccount);
  const deployCoinList = parseCoins(deployCoins);
  const invalidCoin = deployCoinList.find((coin) => (isForex
    ? !/^[A-Z0-9]{2,6}_[A-Z0-9]{2,5}$/.test(coin)
    : !/^[A-Z0-9]{2,20}USDT$/.test(coin)));
  const scanParse = parseScanInterval(deployScanInterval);
  const maxTradesParse = parseIntegerField(deployMaxTrades, 1, 100, 'Max trades per day');
  const maxPositionsParse = parseIntegerField(deployMaxPositions, 1, 20, 'Max concurrent positions');
  const dailyDdParse = parseMoneyField(deployDailyDrawdown, 'Max daily drawdown');
  const maxDdParse = parseMoneyField(deployMaxDrawdown, 'Max drawdown');
  const coinsError = invalidCoin
    ? (isForex
      ? `"${invalidCoin}" is not an OANDA pair. Use BASE_QUOTE symbols like EUR_USD.`
      : `"${invalidCoin}" is not a USDT pair. Use symbols like BTCUSDT.`)
    : '';
  const deployValidation = {
    scanSeconds: scanParse.seconds,
    scanError: scanParse.error,
    maxTrades: maxTradesParse.value,
    maxTradesError: maxTradesParse.error,
    maxPositions: maxPositionsParse.value,
    maxPositionsError: maxPositionsParse.error,
    dailyDd: dailyDdParse.value,
    dailyDdError: dailyDdParse.error,
    maxDd: maxDdParse.value,
    maxDdError: maxDdParse.error,
    coinsError,
    valid: !scanParse.error
      && !maxTradesParse.error
      && !maxPositionsParse.error
      && !dailyDdParse.error
      && !maxDdParse.error
      && !coinsError,
  };
  const strategyCoins = (selectedStrategy?.coins || []).map((coin) => String(coin).toUpperCase());
  const deploySettingsChanged = Boolean(selectedStrategy && (
    deployCoinList.join(',') !== strategyCoins.join(',')
    || (deployValidation.scanSeconds ?? -1) !== (Number(selectedStrategy.scanInterval) || 30)
    || (deployValidation.maxTrades ?? -1) !== (Number(selectedStrategy.maxTradesPerDay) || 3)
    || (deployValidation.dailyDd ?? -1) !== (Number(selectedStrategy.dailyDrawdownLimit) || 0)
    || (deployValidation.maxDd ?? -1) !== (Number(selectedStrategy.maxDrawdownLimit) || 0)
    || (deployValidation.maxPositions ?? -1) !== (Number(selectedStrategy.maxConcurrentPositions) || 1)
  ));
  const deployNeedsRestart = Boolean(selectedIsRunning && (selectedAccountChanged || deploySettingsChanged));

  const coinSuggestions = useMemo(() => {
    const selectedCoins = new Set(parseCoins(deployCoins));
    const query = coinQuery.trim().toUpperCase().replace(/\s+/g, '');
    if (isForex) {
      const compactQuery = query.replace(/[\/_-]/g, '');
      if (!query) return coinUniverse.filter((coin) => !selectedCoins.has(coin)).slice(0, 12);
      const matches = coinUniverse
        .filter((coin) => !selectedCoins.has(coin))
        .map((symbol) => {
          const compact = symbol.replace(/_/g, '');
          let rank = 99;
          if (compact === compactQuery) rank = 0;
          else if (compact.startsWith(compactQuery)) rank = 1;
          else if (compact.includes(compactQuery)) rank = 3;
          return { symbol, rank };
        })
        .filter((item) => item.rank < 99)
        .sort((a, b) => a.rank - b.rank || a.symbol.localeCompare(b.symbol))
        .slice(0, 30)
        .map((item) => item.symbol);
      return matches;
    }
    if (!query) {
      return POPULAR_COINS.filter((coin) => !selectedCoins.has(coin)).slice(0, 12);
    }
    const baseQuery = query.replace(/USDT$/, '');
    const matches = coinUniverse
      .filter((coin) => !selectedCoins.has(coin))
      .map((symbol) => {
        const base = symbol.replace(/USDT$/, '');
        let rank = 99;
        if (base === baseQuery) rank = 0;
        else if (base.startsWith(baseQuery)) rank = 1;
        else if (symbol.startsWith(query)) rank = 2;
        else if (base.includes(baseQuery)) rank = 3;
        return { symbol, rank };
      })
      .filter((item) => item.rank < 99)
      .sort((a, b) => a.rank - b.rank || a.symbol.localeCompare(b.symbol))
      .slice(0, 30)
      .map((item) => item.symbol);

    if (/^[A-Z0-9]{2,20}USDT$/.test(query) && !selectedCoins.has(query) && !matches.includes(query)) {
      matches.unshift(query);
    }
    return matches.slice(0, 30);
  }, [coinUniverse, coinQuery, deployCoins, isForex]);

  function addCoin(symbol) {
    let coin = String(symbol || '').trim().toUpperCase();
    if (!coin) return;
    if (isForex) {
      coin = coin.replace(/^OANDA:/, '').replace(/[^A-Z0-9_]/g, '');
      if (/^[A-Z]{6}$/.test(coin)) coin = `${coin.slice(0, 3)}_${coin.slice(3)}`;
      if (!/^[A-Z0-9]{2,6}_[A-Z0-9]{2,5}$/.test(coin)) return;
    }
    setDeployCoins((current) => {
      const list = parseCoins(current);
      return list.includes(coin) ? current : [...list, coin].join(', ');
    });
    setCoinQuery('');
    setCoinOpen(false);
    setCoinHighlight(0);
    requestAnimationFrame(() => coinInputRef.current?.focus());
  }

  function removeCoin(symbol) {
    setDeployCoins((current) => parseCoins(current).filter((coin) => coin !== symbol).join(', '));
  }

  function onCoinKeyDown(event) {
    const query = coinQuery.trim().toUpperCase();
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setCoinOpen(true);
      setCoinHighlight((index) => Math.min(Math.max(0, coinSuggestions.length - 1), index + 1));
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setCoinHighlight((index) => Math.max(0, index - 1));
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const pick = coinSuggestions[coinHighlight];
      if (pick) addCoin(pick);
      else if (isForex && /^[A-Z]{6}$/.test(query.replace(/[^A-Z]/g, ''))) addCoin(query);
      else if (!isForex && /^[A-Z0-9]{2,20}USDT$/.test(query)) addCoin(query);
      return;
    }
    if (event.key === 'Backspace' && !coinQuery && deployCoinList.length) {
      event.preventDefault();
      removeCoin(deployCoinList[deployCoinList.length - 1]);
      return;
    }
    if (event.key === 'Escape') {
      setCoinOpen(false);
    }
  }

  const confirmExchange = isForex ? 'OANDA' : 'Binance';
  const confirmLogCount = confirm?.ids?.length || 0;
  const maxToday = botMeta?.maxTrades || 3;
  const tradeMeter = Math.min(100, Math.round((activeTradesToday / Math.max(1, maxToday)) * 100));
  const drawdownLabel = [
    botMeta?.drawdown ? `$${botMeta.drawdown} daily DD` : 'No daily DD',
    botMeta?.maxDrawdown ? `$${botMeta.maxDrawdown} max DD` : null,
  ].filter(Boolean).join(' · ');
  const lastScanLabel = status?.status === 'scanning'
    ? 'Scanning now'
    : status?.lastScan
      ? `Last scan ${timeAgo(status.lastScan, now)}`
      : 'Waiting for first scan';

  function applyStrategySettings(strategy) {
    setDeployCoins((strategy?.coins || []).join(', '));
    setDeployScanInterval(formatScanInterval(strategy?.scanInterval || 30));
    setDeployMaxTrades(String(strategy?.maxTradesPerDay ?? 3));
    setDeployDailyDrawdown(String(strategy?.dailyDrawdownLimit ?? 50));
    setDeployMaxDrawdown(String(strategy?.maxDrawdownLimit ?? 0));
    setDeployMaxPositions(String(strategy?.maxConcurrentPositions ?? 1));
    setCoinQuery('');
    setCoinOpen(false);
    setCoinHighlight(0);
  }

  function openDeploy(id) {
    setDeployError('');
    const fallback = running
      ? sortedStrategies.find((s) => String(s._id) !== activeId)
      : sortedStrategies[0];
    const target = (id ? strategies.find((s) => String(s._id) === String(id)) : null)
      || fallback
      || sortedStrategies[0]
      || null;
    setDeployId(target?._id || null);
    setDeployAccountId(
      target
        ? strategyAccountId(target, accounts, bybitStore) || accounts[0]?.id || ''
        : accounts[0]?.id || '',
    );
    applyStrategySettings(target);
    setDeployOpen(true);
  }

  function chooseDeployStrategy(id) {
    const strategy = strategies.find((s) => String(s._id) === String(id));
    if (!strategy) return;
    setDeployId(strategy._id);
    setDeployAccountId(strategyAccountId(strategy, accounts, bybitStore) || accounts[0]?.id || '');
    applyStrategySettings(strategy);
    setDeployError('');
  }

  function openStopConfirm() {
    setConfirmError('');
    setConfirm({ type: 'stop' });
  }

  function openCloseConfirm(trade) {
    setConfirmError('');
    setConfirm({ type: 'close', trade });
  }

  function openHistory(strategyId = 'all') {
    // Called from a click handler could pass the event; only a real id scopes it.
    setHistoryStrategyId(typeof strategyId === 'string' && strategyId ? strategyId : 'all');
    setHistoryQuery('');
    setHistorySide('all');
    setHistoryCoin('all');
    setHistoryFrom('');
    setHistoryTo('');
    setHistorySort('newest');
    setHistoryFiltersOpen(false);
    setHistoryPage(1);
    setHistoryOpen(true);
  }

  function openLogHistory() {
    setLogQuery('');
    setLogPage(1);
    setLogHistoryOpen(true);
  }

  function downloadHistoryCsv() {
    const header = [
      'Closed at', 'Opened at', 'Strategy', 'Symbol', 'Side',
      'Entry', 'Exit', 'SL', 'TP', 'Quantity', 'Leverage', 'Fees', 'Net PnL', 'Result',
    ];
    const rows = historyTrades.map((trade) => {
      const result = tradeResult(trade).label;
      return [
        trade.closedAt || '', trade.openedAt || '', strategyName(trade.strategyId),
        trade.symbol || '', trade.side || '', trade.entryPrice ?? '', trade.exitPrice ?? '',
        trade.sl ?? '', trade.tp ?? '', trade.quantity ?? '', trade.leverage ?? 1,
        trade.fees ?? 0, Number(trade.pnl) || 0, result,
      ].map(csvCell).join(',');
    });
    const blob = new Blob([`\uFEFF${[header.join(','), ...rows].join('\n')}`], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `scanr-trade-history-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function startLogSelection() {
    setSelectLogs(true);
    setSelectedLogIds(new Set());
  }

  function cancelLogSelection() {
    setSelectLogs(false);
    setSelectedLogIds(new Set());
  }

  function toggleLogSelection(id) {
    const key = String(id);
    setSelectedLogIds((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function selectAllVisibleLogs() {
    setSelectedLogIds(new Set(
      visibleLogs.map((log) => String(log._id)).filter(Boolean),
    ));
  }

  function openClearLogsConfirm() {
    setConfirmError('');
    setConfirm({ type: 'clearLogs' });
  }

  function openDeleteLogsConfirm(ids) {
    if (!ids?.length) return;
    setConfirmError('');
    setConfirm({ type: 'deleteLogs', ids: ids.map(String) });
  }

  async function confirmDeploy() {
    if (!deployId || actionBusy) return;
    if (selectedIsRunning && !deployNeedsRestart) {
      setDeployOpen(false);
      return;
    }
    if (!deployValidation.valid) {
      setDeployError('Fix the highlighted fields before saving.');
      return;
    }
    setActionBusy(true);
    setDeployError('');
    const restarting = deployNeedsRestart;
    try {
      if (selectedStrategy) {
        const payload = {
          coins: deployCoinList,
          scanInterval: deployValidation.scanSeconds,
          maxTradesPerDay: deployValidation.maxTrades,
          dailyDrawdownLimit: deployValidation.dailyDd,
          maxDrawdownLimit: deployValidation.maxDd,
          maxConcurrentPositions: deployValidation.maxPositions,
        };
        if (selectedAccount) {
          payload.exchange = isForex ? 'oanda' : 'binance';
          payload.exchangeAccount = selectedAccount.id;
        }
        const updated = await api.put(`/api/strategy/${selectedStrategy._id}`, payload);
        if (updated && updated.ok === false) {
          throw new Error(updated.error || 'Could not save the bot settings');
        }
      }
      const result = await api.post(`/api/strategy/${deployId}/activate`);
      if (result && result.ok === false) throw new Error(result.error || 'Could not start the bot');
      setDeployOpen(false);
      showToast(
        restarting
          ? `Bot restarted${selectedAccount ? ` on ${selectedAccount.label}` : ' with new settings'}`
          : `Bot deployed — ${selectedStrategy?.name || 'strategy'}`,
      );
      await refreshAll();
    } catch (error) {
      setDeployError(error.message || 'Could not start the bot');
    } finally {
      setActionBusy(false);
    }
  }

  async function stopRunningBot() {
    if (actionBusy) return;
    setActionBusy(true);
    setConfirmError('');
    try {
      const id = runningStrategy?._id || activeId;
      if (!id) throw new Error('No running bot was found.');
      const result = await api.post(`/api/strategy/${id}/stop`);
      if (result && result.ok === false) throw new Error(result.error || 'Could not stop the bot');
      setConfirm(null);
      showToast('Bot stopped');
      await refreshAll();
    } catch (error) {
      setConfirmError(error.message || 'Could not stop the bot');
    } finally {
      setActionBusy(false);
    }
  }

  function openDeleteBotConfirm() {
    setDeleteBotError('');
    setDeleteBotOpen(true);
  }

  async function confirmDeleteBot() {
    if (deleteBotBusy || !bot) return;
    setDeleteBotBusy(true);
    setDeleteBotError('');
    try {
      if (botIsLive) {
        const stopResult = await api.post(`/api/strategy/${bot._id}/stop`);
        if (stopResult && stopResult.ok === false) throw new Error(stopResult.error || 'Could not stop the bot');
      }
      const result = await api.del(`/api/strategy/${bot._id}`);
      if (result && result.ok === false) throw new Error(result.error || 'Could not delete the bot');
      setDeleteBotOpen(false);
      navigate('/bots', { replace: true });
    } catch (error) {
      setDeleteBotError(error.message || 'Could not delete the bot');
      setDeleteBotBusy(false);
    }
  }

  useEffect(() => {
    if (!deleteBotOpen) return undefined;
    document.body.classList.add('modal-open');
    function onKey(event) {
      if (event.key === 'Escape' && !deleteBotBusy) {
        setDeleteBotOpen(false);
        setDeleteBotError('');
      }
    }
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.classList.remove('modal-open');
      document.removeEventListener('keydown', onKey);
    };
  }, [deleteBotOpen, deleteBotBusy]);

  async function togglePause() {
    if (actionBusy || !running) return;
    setActionBusy(true);
    try {
      const id = runningStrategy?._id || activeId;
      if (!id) throw new Error('No running bot was found.');
      const result = await api.post(`/api/strategy/${id}/${paused ? 'resume' : 'pause'}`);
      if (result && result.ok === false) throw new Error(result.error || `Could not ${paused ? 'resume' : 'pause'} the bot`);
      showToast(paused ? 'Bot resumed — scanning continues' : 'Bot paused — new scans are on hold');
      await refreshAll();
    } catch (error) {
      showToast(error.message || 'Could not update the bot');
    } finally {
      setActionBusy(false);
    }
  }

  async function closePosition() {
    if (actionBusy || confirm?.type !== 'close') return;
    setActionBusy(true);
    setConfirmError('');
    try {
      const result = await api.post(`/api/strategy/close-trade/${confirm.trade._id}`);
      if (result && result.ok === false) throw new Error(result.error || 'Could not close the position');
      setConfirm(null);
      showToast(result?.alreadyClosed ? 'Position was already closed on the exchange' : 'Close order sent');
      await refreshAll();
    } catch (error) {
      setConfirmError(error.message || 'Could not close the position');
    } finally {
      setActionBusy(false);
    }
  }

  async function clearActivityLogs() {
    if (actionBusy) return;
    setActionBusy(true);
    setConfirmError('');
    try {
      const result = await api.del(`/api/strategy/bot/logs?strategyId=${encodeURIComponent(routeId)}`);
      if (result && result.ok === false) throw new Error(result.error || 'Could not clear logs');
      const deleted = Number(result?.deleted) || 0;
      setLogs([]);
      setSelectedLogIds(new Set());
      setSelectLogs(false);
      setConfirm(null);
      showToast(`Cleared ${deleted} log${deleted === 1 ? '' : 's'}`);
    } catch (error) {
      setConfirmError(error.message || 'Could not clear logs');
    } finally {
      setActionBusy(false);
    }
  }

  async function deleteSelectedLogs() {
    if (actionBusy || confirm?.type !== 'deleteLogs') return;
    const ids = (confirm.ids || []).map(String);
    if (!ids.length) return;
    setActionBusy(true);
    setConfirmError('');
    try {
      const result = await api.del(`/api/strategy/bot/logs?strategyId=${encodeURIComponent(routeId)}`, { ids });
      if (result && result.ok === false) throw new Error(result.error || 'Could not delete logs');
      const deleted = Number(result?.deleted) || 0;
      const deletedSet = new Set(ids);
      setLogs((current) => current.filter((log) => !deletedSet.has(String(log._id))));
      setSelectedLogIds(new Set());
      setSelectLogs(false);
      setConfirm(null);
      showToast(`Deleted ${deleted} log${deleted === 1 ? '' : 's'}`);
    } catch (error) {
      setConfirmError(error.message || 'Could not delete logs');
    } finally {
      setActionBusy(false);
    }
  }

  const detailTabIndex = DETAIL_TABS.findIndex((tab) => tab.id === detailTab);
  function onDetailTabKeyDown(event) {
    const keys = ['ArrowRight', 'ArrowLeft', 'Home', 'End'];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    let next = detailTabIndex < 0 ? 0 : detailTabIndex;
    if (event.key === 'ArrowRight') next = (next + 1) % DETAIL_TABS.length;
    else if (event.key === 'ArrowLeft') next = (next - 1 + DETAIL_TABS.length) % DETAIL_TABS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = DETAIL_TABS.length - 1;
    setDetailTab(DETAIL_TABS[next].id);
    const bar = event.currentTarget.parentElement;
    window.requestAnimationFrame(() => bar?.querySelectorAll('[role="tab"]')[next]?.focus());
  }

  const botName = bot?.name || 'Untitled strategy';
  const crumbLabel = isNewFlow ? 'New strategy bot' : botName;
  const botPairs = pairLabel(bot?.coins);
  const botTimeframe = botMeta?.timeframe || '5M';
  const botEntryDirection = botMeta?.direction && botMeta.direction !== 'Rules' ? botMeta.direction : 'Rule-based';
  const botDailyDd = Number(bot?.dailyDrawdownLimit) || 0;
  const botMaxDd = Number(bot?.maxDrawdownLimit) || 0;
  const botOpenMeta = openTrades.length
    ? `${openTrades[0]?.side && /sell|short/i.test(String(openTrades[0].side)) ? 'Short' : 'Long'} entries · ${openTrades[0]?.leverage || botMeta?.leverage || 1}×`
    : 'No open positions';
  const scanningLine = botPaused
    ? 'Paused — new scans are on hold. Open positions keep their exchange SL/TP.'
    : `Scanning ${pairLabel(bot?.coins)} on ${botTimeframe}`;

  return (
    <div className="page-shell page-shell-wide bots-page bot-detail">
      <nav className="bots-crumb" aria-label="Breadcrumb">
        <button type="button" className="bots-back" onClick={() => navigate('/bots')}>
          <i className="fa-solid fa-arrow-left" /> All bots
        </button>
        <span className="bots-crumb-sep" aria-hidden="true">/</span>
        <span className="bots-crumb-now" aria-current="page">{crumbLabel}</span>
      </nav>

      {isNewFlow ? (
        <div className="bd-loading" role="status">
          <i className="fa-solid fa-circle-notch bd-spin" />
          Preparing deployment…
        </div>
      ) : coreLoading ? (
        <div className="bd-loading" role="status">
          <i className="fa-solid fa-circle-notch bd-spin" />
          Loading bot details…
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
              <span className="bd-avatar"><i className="fa-solid fa-robot" /></span>
              <div className="bd-head-copy">
                <span className="bd-kicker">
                  Strategy bot
                  <i className="bd-kicker-dot" aria-hidden="true" />
                  <span className={`bd-state is-${botStatusKey}`}><i />{botStatusLabel}</span>
                </span>
                <h1>{botName}</h1>
                <p>
                  {botPairs} · {botTimeframe} · <strong>{botExecution.label}</strong>
                </p>
              </div>
            </div>
            <div className="bd-actions">
              <button type="button" className="btn bd-btn" onClick={() => setDetailTab('settings')}>
                <i className="fa-solid fa-sliders" /> Settings
              </button>
              {botIsLive ? (
                <button
                  type="button"
                  className="btn bd-btn bd-btn-stop"
                  onClick={openStopConfirm}
                  disabled={actionBusy}
                >
                  <i className="fa-solid fa-stop" /> Stop bot
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary bd-btn"
                  onClick={() => openDeploy(bot._id)}
                  disabled={actionBusy}
                >
                  <i className="fa-solid fa-play" /> Start bot
                </button>
              )}
              <button
                type="button"
                className="btn bd-btn bd-btn-delete"
                onClick={openDeleteBotConfirm}
                disabled={actionBusy}
              >
                <i className="fa-solid fa-trash" /> Delete bot
              </button>
            </div>
          </header>

          <div className="bd-tabs" role="tablist" aria-label="Bot sections">
            {DETAIL_TABS.map((tab) => {
              const selected = detailTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  id={`bd-tab-${tab.id}`}
                  aria-selected={selected}
                  aria-controls={`bd-panel-${tab.id}`}
                  tabIndex={selected ? 0 : -1}
                  className={`bd-tab${selected ? ' active' : ''}`}
                  onClick={() => setDetailTab(tab.id)}
                  onKeyDown={onDetailTabKeyDown}
                >
                  <i className={`fa-solid ${tab.icon}`} aria-hidden="true" />
                  {tab.label}
                  {tab.id === 'positions' && openTrades.length > 0 && (
                    <span className="bd-tab-count">{openTrades.length}</span>
                  )}
                </button>
              );
            })}
          </div>

          {detailTab === 'overview' && (
            <div className="bd-tabpanel" id="bd-panel-overview" role="tabpanel" aria-labelledby="bd-tab-overview">
              <section className="bots-metrics" aria-label="Bot overview">
                <div className="bots-metric">
                  <span className="bots-metric-label">Open positions</span>
                  <strong className="bots-metric-value">{openTrades.length}</strong>
                  <span className="bots-metric-meta">
                    <i className="fa-solid fa-crosshairs" />
                    {botOpenMeta}
                  </span>
                </div>
                <div className="bots-metric">
                  <span className="bots-metric-label">Drawdown</span>
                  <strong className={`bots-metric-value${botDrawdown.max > 0 ? ' neg' : ''}`}>
                    {botDrawdown.max > 0 ? fmtSignedMoney(-botDrawdown.max) : '$0.00'}
                  </strong>
                  <span className="bots-metric-meta">
                    <i className="fa-solid fa-arrow-trend-down" />
                    {botDrawdown.max > 0
                      ? `Max drawdown${botDrawdown.current > 0 ? ` · now −$${botDrawdown.current.toFixed(2)} from peak` : ' · recovered'}`
                      : 'No drawdown on closed trades'}
                  </span>
                </div>
                <div className="bots-metric">
                  <span className="bots-metric-label">Trades today</span>
                  <strong className="bots-metric-value">{tradesToday}</strong>
                  <span className="bots-metric-meta">
                    <i className="fa-solid fa-chart-line" />
                    {closedToday.length} closed today
                  </span>
                </div>
                <div className="bots-metric">
                  <span className="bots-metric-label">Total P&amp;L</span>
                  <strong className={`bots-metric-value ${pnlClass(totalPnl)}`}>{fmtSignedMoney(totalPnl)}</strong>
                  <span className="bots-metric-meta">
                    <i className="fa-solid fa-circle-check" />
                    {totalWinRate == null
                      ? 'No closed trades yet'
                      : `${totalWinRate}% win rate · ${closedTrades.length} closed trade${closedTrades.length === 1 ? '' : 's'}`}
                  </span>
                </div>
              </section>

              <div className="bd-overview-grid">
                <section className="bots-panel bd-run">
                  <div className="bd-card-head">
                    <div>
                      <h3>Run status</h3>
                      <p>
                        {botIsLive
                          ? 'Scanning your saved rules on the strategy timeframe'
                          : bot && bot.runStartedAt
                            ? 'Stopped — start the bot to resume scanning'
                            : 'Not deployed yet'}
                      </p>
                    </div>
                    {botIsLive && (
                      <div className="bd-card-head-actions">
                        <button
                          type="button"
                          className={`bots-btn${botPaused ? ' is-resume' : ''}`}
                          onClick={togglePause}
                          disabled={actionBusy}
                          title={botPaused ? 'Resume scanning for new setups' : 'Pause new scans; open positions keep their exchange SL/TP'}
                        >
                          <i className={`fa-solid ${botPaused ? 'fa-play' : 'fa-pause'}`} />{botPaused ? 'Resume scanning' : 'Pause scanning'}
                        </button>
                      </div>
                    )}
                  </div>

                  <div className={`bd-scanbar${botIsLive ? (botPaused ? ' is-paused' : '') : ' is-stopped'}`}>
                    <i className={`fa-solid ${botIsLive ? (botPaused ? 'fa-pause' : 'fa-satellite-dish') : 'fa-circle-stop'}`} />
                    {botIsLive ? (
                      <span>{scanningLine}</span>
                    ) : (
                      <span>{bot && bot.runStartedAt ? 'This bot is stopped. Its saved rules and settings are kept.' : 'Start this bot to deploy your saved strategy.'}</span>
                    )}
                    {botIsLive && <span className="bd-scanbar-time">{lastScanLabel}</span>}
                  </div>

                  {botIsLive ? (
                    <div className="bots-run-stats">
                      <div className="bots-run-stat">
                        <span>Last scan</span>
                        <strong>{timeAgo(status?.lastScan, now)}</strong>
                        <small>Every {formatScanInterval(botMeta?.scanSeconds || 30)}</small>
                      </div>
                      <div className="bots-run-stat">
                        <span>Trades today</span>
                        <strong>{activeTradesToday}<em> / {maxToday}</em></strong>
                        <div className="bots-meter" aria-hidden="true">
                          <span style={{ width: `${tradeMeter}%` }} />
                        </div>
                      </div>
                      <div className="bots-run-stat">
                        <span>Open positions</span>
                        <strong>{openTrades.length}</strong>
                        <small>{botOpenMeta}</small>
                      </div>
                      <div className="bots-run-stat">
                        <span>Today&apos;s P&amp;L</span>
                        <strong className={pnlClass(activePnl)}>{fmtSignedMoney(activePnl)}</strong>
                        <small>{activeClosedToday.length} closed trade{activeClosedToday.length === 1 ? '' : 's'} today</small>
                      </div>
                    </div>
                  ) : (
                    <div className="bots-run-stats">
                      <div className="bots-run-stat">
                        <span>Status</span>
                        <strong>{botStatusLabel}</strong>
                        <small>{bot?.runStartedAt ? 'Deployed earlier' : 'Never deployed'}</small>
                      </div>
                      <div className="bots-run-stat">
                        <span>Scan cadence</span>
                        <strong>{formatScanInterval(botMeta?.scanSeconds || 30)}</strong>
                        <small>On {botTimeframe} candles</small>
                      </div>
                      <div className="bots-run-stat">
                        <span>Open positions</span>
                        <strong>{openTrades.length}</strong>
                        <small>{botOpenMeta}</small>
                      </div>
                      <div className="bots-run-stat">
                        <span>Trades today</span>
                        <strong>{tradesToday}</strong>
                        <small>{closedToday.length} closed today</small>
                      </div>
                    </div>
                  )}

                  <div className="bd-guard">
                    <i className={`fa-solid ${botExecution.connected ? 'fa-shield-halved' : 'fa-plug'}`} />
                    <span className="bd-guard-chip"><b>{botExecution.connected ? botExecution.label : 'Alert-only mode'}</b></span>
                    <span className="bd-guard-chip">Max <b>{maxToday}/day</b></span>
                    <span className="bd-guard-chip">Max <b>{botMeta?.maxConcurrent || 1} pos</b></span>
                    <span className="bd-guard-chip">{botDailyDd > 0 ? `$${botDailyDd} daily DD` : 'No daily DD'}</span>
                    {botMaxDd > 0 && <span className="bd-guard-chip">${botMaxDd} max DD</span>}
                    {!botExecution.connected && botIsLive && (
                      <button
                        type="button"
                        className="bd-guard-link"
                        onClick={() => (accounts.length ? openDeploy(bot._id) : navigate('/settings'))}
                      >
                        {accounts.length ? 'Change account' : 'Connect keys'}
                      </button>
                    )}
                  </div>
                </section>

                <section className="bots-panel bd-rules">
                  <div className="bd-card-head">
                    <div>
                      <h3>Strategy rules</h3>
                      <p>The saved strategy this bot executes</p>
                    </div>
                    <div className="bd-card-head-actions">
                      <button
                        type="button"
                        className="bd-link-btn"
                        onClick={() => navigate(`/strategy?load=${bot._id}`)}
                      >
                        <i className="fa-solid fa-pen" /> Edit rules
                      </button>
                    </div>
                  </div>
                  <dl className="bd-kv">
                    <div><dt>Strategy</dt><dd>{botName}</dd></div>
                    <div><dt>Timeframe</dt><dd>{botTimeframe}</dd></div>
                    <div><dt>Direction</dt><dd>{botEntryDirection}</dd></div>
                    <div><dt>Leverage</dt><dd>{botMeta?.leverage || 1}×</dd></div>
                    <div><dt>Position size</dt><dd>{botMeta?.size || 'Rule-defined'}</dd></div>
                    <div><dt>Entry conditions</dt><dd>{botMeta?.conditions ?? 0}</dd></div>
                    <div><dt>Max trades / day</dt><dd>{maxToday}</dd></div>
                    <div><dt>Max open positions</dt><dd>{botMeta?.maxConcurrent || 1}</dd></div>
                  </dl>
                </section>
              </div>
            </div>
          )}

          {detailTab === 'positions' && (
            <div className="bd-tabpanel" id="bd-panel-positions" role="tabpanel" aria-labelledby="bd-tab-positions">
              <section className="bots-panel bots-positions bd-positions-panel">
                <div className="bots-panel-head">
                  <div>
                    <h3>Positions</h3>
                    <p>
                      {botIsLive
                        ? `This bot's trades on ${botExecution.exchange}${botExecution.connected ? '' : ' · alert-only'}`
                        : 'This bot is not running'}
                    </p>
                  </div>
                  <div className="bots-tabs" role="tablist" aria-label="Position view">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={tradeTab === 'open'}
                      className={tradeTab === 'open' ? 'active' : ''}
                      onClick={() => setTradeTab('open')}
                    >
                      Open <span>{openTrades.length}</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={tradeTab === 'closed'}
                      className={tradeTab === 'closed' ? 'active' : ''}
                      onClick={() => setTradeTab('closed')}
                    >
                      Closed <span>{closedTrades.length}</span>
                    </button>
                  </div>
                </div>

                {tradeTab === 'open' ? (
                  openTrades.length ? (
                    <div className="bots-trades bd-trade-grid">
                      {openTrades.map((trade) => {
                        const isShort = /sell|short/i.test(String(trade.side || ''));
                        const live = liveBySymbol.get(String(trade.symbol).toUpperCase());
                        return (
                          <article key={trade._id} className="bots-trade">
                            <div className="bots-trade-top">
                              <strong>{trade.symbol}</strong>
                              <span className={`bots-trade-side ${isShort ? 'short' : 'long'}`}>{isShort ? 'Short' : 'Long'}</span>
                              <span className="bots-trade-lev">{live?.leverage || Number(trade.leverage) || 1}×</span>
                              <div className="bots-trade-pnl-box">
                                {live ? (
                                  <>
                                    <strong className={pnlClass(live.unrealisedPnl)}>
                                      {fmtSignedMoney(live.unrealisedPnl)}
                                    </strong>
                                    {Number.isFinite(live.roePct) && (
                                      <small className={pnlClass(live.unrealisedPnl)}>
                                        {live.roePct >= 0 ? '+' : ''}{live.roePct.toFixed(2)}% ROE
                                      </small>
                                    )}
                                  </>
                                ) : (
                                  <span className="bots-trade-pnl-muted">
                                    {livePositionsError || (livePositionsLoaded ? 'Live PnL unavailable' : 'Fetching PnL…')}
                                  </span>
                                )}
                              </div>
                            </div>

                            <div className="bots-trade-stats">
                              <div className="bots-trade-stat">
                                <span>Entry</span>
                                <strong>${fmtPrice(trade.entryPrice)}</strong>
                              </div>
                              <div className="bots-trade-stat">
                                <span>Quantity</span>
                                <strong>{trade.quantity ?? '—'}</strong>
                              </div>
                              <div className="bots-trade-stat">
                                <span>Stop loss</span>
                                <strong className="neg">{Number(trade.sl) > 0 ? `${fmtPrice(trade.sl)}` : '—'}</strong>
                              </div>
                              <div className="bots-trade-stat">
                                <span>Take profit</span>
                                <strong className="pos">{Number(trade.tp) > 0 ? `${fmtPrice(trade.tp)}` : '—'}</strong>
                              </div>
                            </div>

                            <div className="bots-trade-foot">
                              <span className="bots-trade-live">
                                Opened {fmtDateTime(trade.openedAt)}
                                <span className="dot" />
                                <span>{timeAgo(trade.openedAt, now)}</span>
                                {live && live.markPrice > 0 && (
                                  <><span className="dot" /><span>Mark ${fmtPrice(live.markPrice)}</span></>
                                )}
                                {live && live.liquidationPrice > 0 && (
                                  <><span className="dot" /><span>Liq ${fmtPrice(live.liquidationPrice)}</span></>
                                )}
                              </span>
                              <button type="button" className="bots-trade-close" onClick={() => openCloseConfirm(trade)}>
                                Close position
                              </button>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="bots-empty compact">
                      <i className="fa-solid fa-crosshairs" />
                      <strong>No open positions</strong>
                      <span>{botIsLive ? 'The bot is flat and waiting for a setup.' : 'Start this bot to open positions when its rules trigger.'}</span>
                    </div>
                  )
                ) : (
                  closedTrades.length ? (
                    <>
                      <div className="bots-trades bd-trade-grid">
                        {closedTrades.slice(0, 12).map((trade) => {
                          const pnl = Number(trade.pnl) || 0;
                          return (
                            <article key={trade._id} className="bots-trade is-closed">
                              <div className="bots-trade-top">
                                <strong>{trade.symbol}</strong>
                                <span className={`bots-trade-side ${/sell|short/i.test(String(trade.side || '')) ? 'short' : 'long'}`}>
                                  {/sell|short/i.test(String(trade.side || '')) ? 'Short' : 'Long'}
                                </span>
                                <div className="bots-trade-pnl-box">
                                  <strong className={pnlClass(pnl)}>{fmtSignedMoney(pnl)}</strong>
                                </div>
                              </div>

                              <div className="bots-trade-meta">
                                <span>{fmtPrice(trade.entryPrice)} → {fmtPrice(trade.exitPrice)}</span>
                                <span>{fmtDateTime(trade.closedAt)}</span>
                              </div>
                            </article>
                          );
                        })}
                      </div>
                      <button type="button" className="bots-history-open" onClick={() => openHistory('all')}>
                        <i className="fa-solid fa-clock-rotate-left" />
                        View all {closedTrades.length} closed trade{closedTrades.length === 1 ? '' : 's'}
                        <i className="fa-solid fa-arrow-right" />
                      </button>
                    </>
                  ) : (
                    <div className="bots-empty compact">
                      <i className="fa-solid fa-clock-rotate-left" />
                      <strong>No closed trades yet</strong>
                      <span>This bot&apos;s finished trades will be listed here with their P&amp;L.</span>
                    </div>
                  )
                )}
              </section>
            </div>
          )}

          {detailTab === 'performance' && (
            <div className="bd-tabpanel" id="bd-panel-performance" role="tabpanel" aria-labelledby="bd-tab-performance">
              <BotPerformance
                trades={botTrades}
                strategies={bot ? [bot] : []}
                showFilter={false}
                onViewAll={() => openHistory('all')}
              />
            </div>
          )}

          {detailTab === 'logs' && (
            <div className="bd-tabpanel" id="bd-panel-logs" role="tabpanel" aria-labelledby="bd-tab-logs">
              <section className="bots-panel bots-activity bd-logs-panel">
                <div className="bots-panel-head">
                  <div>
                    <h3>Activity logs</h3>
                    <p>
                      {botIsLive
                        ? 'Signals, fills and guardrails from this bot'
                        : logs.length
                          ? 'Recent events from this bot’s runs'
                          : 'Start this bot to stream its events'}
                    </p>
                  </div>
                  <div className="bots-tabs" role="tablist" aria-label="Activity filter">
                    {LOG_FILTERS.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        role="tab"
                        aria-selected={logFilter === option.value}
                        className={logFilter === option.value ? 'active' : ''}
                        onClick={() => {
                          setLogFilter(option.value);
                          setSelectedLogIds(new Set());
                        }}
                      >
                        {option.value === 'key' ? 'Key' : 'All'}
                        {option.value === 'key' && keyEventCount > 0 && <span>{keyEventCount}</span>}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="bots-activity-tools">
                  {selectLogs ? (
                    <>
                      <span>{selectedLogIds.size} selected</span>
                      <div className="bots-activity-actions">
                        <button
                          type="button"
                          className="bots-log-action"
                          onClick={selectAllVisibleLogs}
                          disabled={!visibleLogs.length}
                        >
                          Select all
                        </button>
                        <button
                          type="button"
                          className="bots-log-action danger"
                          onClick={() => openDeleteLogsConfirm([...selectedLogIds])}
                          disabled={!selectedLogIds.size}
                        >
                          <i className="fa-solid fa-trash-can" />Delete
                        </button>
                        <button type="button" className="bots-log-action" onClick={cancelLogSelection}>
                          Cancel
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <span>{filteredLogs.length} event{filteredLogs.length === 1 ? '' : 's'}</span>
                      <div className="bots-activity-actions">
                        <button
                          type="button"
                          className="bots-log-action"
                          onClick={startLogSelection}
                          disabled={!visibleLogs.length}
                        >
                          <i className="fa-solid fa-list-check" />Select
                        </button>
                        <button
                          type="button"
                          className="bots-log-action danger"
                          onClick={openClearLogsConfirm}
                          disabled={!logs.length}
                        >
                          <i className="fa-solid fa-trash-can" />Clear
                        </button>
                      </div>
                    </>
                  )}
                </div>

                {logsLoading ? (
                  <div className="bots-loading"><i className="fa-solid fa-circle-notch bots-spin" /> Loading activity…</div>
                ) : visibleLogs.length === 0 ? (
                  <div className="bots-empty compact">
                    <i className="fa-solid fa-satellite-dish" />
                    <strong>{logFilter === 'key' ? 'No signals yet' : 'No activity yet'}</strong>
                    <span>
                      {logFilter === 'key'
                        ? 'Signals, fills and warnings for this bot will appear here as it scans.'
                        : 'Every scan message and order event for this bot will appear here.'}
                    </span>
                  </div>
                ) : (
                  <>
                    <div className="bots-feed">
                      {visibleLogs.map((log) => {
                        const meta = logMeta(log.level);
                        const logId = String(log._id || `${log.timestamp}-${log.message}`);
                        const selected = selectedLogIds.has(logId);
                        return (
                          <div
                            key={logId}
                            className={`bots-feed-row ${log.level}${selectLogs ? ' selecting' : ''}${selected ? ' selected' : ''}`}
                            onClick={selectLogs ? () => toggleLogSelection(logId) : undefined}
                            role={selectLogs ? 'button' : undefined}
                            tabIndex={selectLogs ? 0 : undefined}
                            aria-pressed={selectLogs ? selected : undefined}
                            onKeyDown={selectLogs ? (event) => {
                              if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();
                                toggleLogSelection(logId);
                              }
                            } : undefined}
                          >
                            <span className="bots-feed-icon"><i className={`fa-solid ${meta.icon}`} /></span>
                            <div className="bots-feed-copy">
                              <p title={log.message}>{log.message}</p>
                              <time>{fmtClock(log.timestamp)} · {meta.label}</time>
                            </div>
                            {selectLogs && (
                              <span className="bots-feed-check">
                                <i className={`${selected ? 'fa-solid fa-square-check' : 'fa-regular fa-square'}`} />
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                    <button type="button" className="bots-history-open" onClick={openLogHistory}>
                      <i className="fa-solid fa-list-ul" />
                      View all {filteredLogs.length} events
                      <i className="fa-solid fa-arrow-right" />
                    </button>
                  </>
                )}
              </section>
            </div>
          )}

          {detailTab === 'settings' && (
            <div className="bd-tabpanel" id="bd-panel-settings" role="tabpanel" aria-labelledby="bd-tab-settings">
              <div className="bd-settings-grid">
                <section className="bots-panel bd-settings-card">
                  <div className="bd-card-head">
                    <div>
                      <h3>Bot settings</h3>
                      <p>Scan cadence, limits and execution account saved to this bot</p>
                    </div>
                    <div className="bd-card-head-actions">
                      <button type="button" className="bd-link-btn" onClick={() => openDeploy(bot._id)} disabled={actionBusy}>
                        <i className="fa-solid fa-sliders" /> Edit settings
                      </button>
                    </div>
                  </div>
                  <dl className="bd-kv bd-kv-3">
                    <div><dt>Execution account</dt><dd>{botExecution.label}</dd></div>
                    <div><dt>Exchange</dt><dd>{isForex ? 'OANDA' : 'Binance'}</dd></div>
                    <div><dt>Scan every</dt><dd>{formatScanInterval(botMeta?.scanSeconds || 30)}</dd></div>
                    <div><dt>{isForex ? 'Pairs to run on' : 'Coins to run on'}</dt><dd>{botPairs}</dd></div>
                    <div><dt>Max trades / day</dt><dd>{maxToday}</dd></div>
                    <div><dt>Max concurrent positions</dt><dd>{botMeta?.maxConcurrent || 1}</dd></div>
                    <div><dt>Max daily drawdown</dt><dd>{botDailyDd > 0 ? `$${botDailyDd}` : 'Off'}</dd></div>
                    <div><dt>Max drawdown</dt><dd>{botMaxDd > 0 ? `$${botMaxDd}` : 'Off'}</dd></div>
                    <div><dt>State</dt><dd>{botStatusLabel}</dd></div>
                  </dl>
                </section>

                <section className="bots-panel bd-settings-card">
                  <div className="bd-card-head">
                    <div>
                      <h3>Strategy rules</h3>
                      <p>The saved strategy this bot executes</p>
                    </div>
                    <div className="bd-card-head-actions">
                      <button
                        type="button"
                        className="bd-link-btn"
                        onClick={() => navigate(`/strategy?load=${bot._id}`)}
                      >
                        <i className="fa-solid fa-pen" /> Edit rules
                      </button>
                    </div>
                  </div>
                  <dl className="bd-kv bd-kv-3">
                    <div><dt>Strategy</dt><dd>{botName}</dd></div>
                    <div><dt>Timeframe</dt><dd>{botTimeframe}</dd></div>
                    <div><dt>Direction</dt><dd>{botEntryDirection}</dd></div>
                    <div><dt>Leverage</dt><dd>{botMeta?.leverage || 1}×</dd></div>
                    <div><dt>Position size</dt><dd>{botMeta?.size || 'Rule-defined'}</dd></div>
                    <div><dt>Entry conditions</dt><dd>{botMeta?.conditions ?? 0}</dd></div>
                  </dl>
                  <p className="bd-settings-card-note">
                    Rules are edited in the Strategy Builder. Changes are saved to the same strategy; a running bot picks them up on its next settings save or restart.
                  </p>
                </section>
              </div>
            </div>
          )}
        </>
      )}

      <p className="bots-disclaimer">
        Bots execute your saved rules on the selected exchange account. Demo accounts use the venue&apos;s
        demo market feed, which can differ from live charts. Market conditions can change quickly and
        automation does not remove trading risk. Paper test before going live.
      </p>

      {deployOpen && (
        <div
          className="bots-modal-bg"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !actionBusy) setDeployOpen(false);
          }}
        >
          <div className="bots-modal" role="dialog" aria-modal="true" aria-labelledby="deployBotTitle">
            <div className="bots-modal-head">
              <span className="bots-modal-icon"><i className="fa-solid fa-bolt" /></span>
              <div>
                <span className="bots-modal-eyebrow">Deploy</span>
                <h3 id="deployBotTitle">{selectedIsRunning ? 'Bot settings' : 'Start a bot'}</h3>
              </div>
              <button
                type="button"
                className="bots-modal-close"
                aria-label="Close"
                onClick={() => setDeployOpen(false)}
                disabled={actionBusy}
              >
                <i className="fa-solid fa-xmark" />
              </button>
            </div>

            <div className="bots-modal-body">
              {(running || otherModeRunning) && !selectedIsRunning && (
                <div className="bots-modal-warn">
                  <i className="fa-solid fa-triangle-exclamation" />
                  <span>
                    Starting a new bot stops{' '}
                    <strong>
                      {running
                        ? (runningStrategy?.name || 'the running bot')
                        : `your ${isForex ? 'crypto' : 'forex'} bot`}
                    </strong>
                    {otherModeRunning ? ` running in ${isForex ? 'Crypto' : 'Forex'} mode` : ''}.
                    Only one bot runs at a time.
                  </span>
                </div>
              )}
              {selectedIsRunning && deployNeedsRestart && (
                <div className="bots-modal-warn">
                  <i className="fa-solid fa-rotate" />
                  <span>
                    Restarting applies the new settings to <strong>{selectedStrategy?.name || 'this bot'}</strong>
                    {selectedAccountChanged && selectedAccount ? ` and moves it to ${selectedAccount.label}` : ''}.
                    Open positions stay on the exchange.
                  </span>
                </div>
              )}

              {strategies.length === 0 ? (
                <div className="bots-empty">
                  <i className="fa-solid fa-diagram-project" />
                  <strong>No strategies to deploy</strong>
                  <span>Create a strategy first. You can build one manually or ask the Copilot.</span>
                  <div className="bots-empty-actions">
                    <button type="button" className="bots-btn primary" onClick={() => navigate('/strategy')}>
                      <i className="fa-solid fa-diagram-project" />Open builder
                    </button>
                    <button type="button" className="bots-btn" onClick={() => navigate('/copilot')}>
                      <i className="fa-solid fa-wand-magic-sparkles" />Build with Copilot
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="bots-deploy-form">
                    <label className="bots-field">
                      <span>Strategy</span>
                      <div className="bots-select-wrap">
                        <select
                          className="bots-select"
                          value={deployId || ''}
                          onChange={(event) => chooseDeployStrategy(event.target.value)}
                        >
                          {!deployId && <option value="">Choose a strategy…</option>}
                          {sortedStrategies.map((strategy) => (
                            <option key={strategy._id} value={strategy._id}>
                              {strategy.name || 'Untitled strategy'}
                              {running && String(strategy._id) === activeId ? ' — running' : ''}
                            </option>
                          ))}
                        </select>
                        <i className="fa-solid fa-chevron-down" />
                      </div>
                    </label>

                    <label className="bots-field">
                      <span>Execution account</span>
                      {accounts.length > 0 ? (
                        <div className="bots-select-wrap">
                          <select
                            className="bots-select"
                            value={deployAccountId}
                            onChange={(event) => {
                              setDeployAccountId(event.target.value);
                              setDeployError('');
                            }}
                          >
                            {!deployAccountId && <option value="">Choose an account…</option>}
                            {accounts.map((account) => (
                              <option key={account.id} value={account.id}>{account.label}</option>
                            ))}
                          </select>
                          <i className="fa-solid fa-chevron-down" />
                        </div>
                      ) : (
                        <div className="bots-modal-note compact">
                          <i className="fa-solid fa-plug" />
                          No live exchange connected.
                          <button type="button" onClick={() => navigate('/settings')}>Connect or create Demo</button>
                        </div>
                      )}
                    </label>
                  </div>

                  <div className="bots-settings">
                    <div className="bots-settings-head">
                      <strong>Bot settings</strong>
                      <small>Saved to this strategy when you deploy.</small>
                    </div>
                    <div className="bots-settings-grid">
                      <div className="bots-field wide">
                        <span>{isForex ? 'Pairs to run on' : 'Coins to run on'}</span>
                        <div className={`bots-coin-select${coinOpen ? ' is-open' : ''}`} ref={coinBoxRef}>
                          <div
                            className={`bots-coin-box${deployValidation.coinsError ? ' is-invalid' : ''}`}
                            onClick={() => coinInputRef.current?.focus()}
                            role="group"
                            aria-label={isForex ? 'Pairs the bot should run on' : 'Coins the bot should run on'}
                          >
                            {deployCoinList.map((coin) => (
                              <span key={coin} className="bots-coin-chip">
                                <CoinIcon symbol={coin} size={14} />
                                {coin}
                                <button
                                  type="button"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    removeCoin(coin);
                                  }}
                                  aria-label={`Remove ${coin}`}
                                >
                                  <i className="fa-solid fa-xmark" />
                                </button>
                              </span>
                            ))}
                            <input
                              ref={coinInputRef}
                              type="text"
                              value={coinQuery}
                              onChange={(event) => {
                                setCoinQuery(event.target.value);
                                setCoinOpen(true);
                                setCoinHighlight(0);
                              }}
                              onFocus={() => setCoinOpen(true)}
                              onKeyDown={onCoinKeyDown}
                              placeholder={deployCoinList.length ? (isForex ? 'Add another pair…' : 'Add another coin…') : (isForex ? 'Search pairs, e.g. EUR/USD' : 'Search coins, e.g. BTC')}
                              aria-label={isForex ? 'Search pairs to add' : 'Search coins to add'}
                              role="combobox"
                              aria-autocomplete="list"
                              aria-expanded={coinOpen}
                              aria-controls="botCoinMenu"
                              aria-activedescendant={
                                coinOpen && coinSuggestions[coinHighlight]
                                  ? `bot-coin-opt-${coinSuggestions[coinHighlight]}`
                                  : undefined
                              }
                              spellCheck={false}
                            />
                            <i className="fa-solid fa-chevron-down bots-coin-caret" aria-hidden="true" />
                          </div>
                          {coinOpen && (
                            <div id="botCoinMenu" className="bots-coin-menu" role="listbox" aria-label="Coin suggestions">
                              <div className="bots-coin-menu-head">
                                <span>{coinQuery.trim() ? 'Matches' : (isForex ? 'Popular OANDA pairs' : 'Popular USDT pairs')}</span>
                                <small>{coinSuggestions.length}</small>
                              </div>
                              {coinSuggestions.length > 0 ? (
                                coinSuggestions.map((symbol, index) => (
                                  <button
                                    key={symbol}
                                    id={`bot-coin-opt-${symbol}`}
                                    type="button"
                                    role="option"
                                    aria-selected={index === coinHighlight}
                                    className={`bots-coin-option${index === coinHighlight ? ' active' : ''}`}
                                    onMouseDown={(event) => event.preventDefault()}
                                    onMouseEnter={() => setCoinHighlight(index)}
                                    onClick={() => addCoin(symbol)}
                                  >
                                    {isForex ? (
                                      <span className="cell-fx-mark" aria-hidden="true" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 18, height: 18, borderRadius: 5, background: 'rgba(43,182,115,.18)', color: '#22c585', fontSize: 8, fontWeight: 800 }}>FX</span>
                                    ) : <CoinIcon symbol={symbol} size={18} />}
                                    <span>{isForex ? symbol.replace('_', '/') : symbol}</span>
                                    <small>{isForex ? 'OANDA · units' : `${symbol.replace(/USDT$/, '')} · USDT-M`}</small>
                                    <i className="fa-solid fa-plus" />
                                  </button>
                                ))
                              ) : (
                                <div className="bots-coin-empty">
                                  {coinQuery.trim()
                                    ? `No ${isForex ? 'OANDA pair' : 'USDT pair'} matches “${coinQuery.trim().toUpperCase()}”. Type the full symbol to add it.`
                                    : 'All popular pairs are already selected.'}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                        <small className={deployValidation.coinsError ? 'bots-field-error' : ''}>
                          {deployValidation.coinsError
                            || (deployCoinList.length
                              ? `${deployCoinList.length} pair${deployCoinList.length === 1 ? '' : 's'} selected`
                              : (isForex ? 'Empty uses the default pair, EUR_USD.' : 'Empty uses the default pairs, BTCUSDT and ETHUSDT.'))}
                        </small>
                      </div>

                      <label className="bots-field">
                        <span>Scan every</span>
                        <input
                          className={`bots-input${deployValidation.scanError ? ' is-invalid' : ''}`}
                          type="text"
                          value={deployScanInterval}
                          onChange={(event) => setDeployScanInterval(event.target.value)}
                          onBlur={() => {
                            const parsed = parseScanInterval(deployScanInterval);
                            if (!parsed.error) setDeployScanInterval(formatScanInterval(parsed.seconds));
                          }}
                          placeholder="30s"
                          spellCheck={false}
                          aria-invalid={Boolean(deployValidation.scanError)}
                        />
                        <small className={deployValidation.scanError ? 'bots-field-error' : ''}>
                          {deployValidation.scanError
                            || '30s · 1m · 1h · 1d — signals execute when the strategy timeframe closes.'}
                        </small>
                      </label>

                      <label className="bots-field">
                        <span>Max trades / day</span>
                        <input
                          className={`bots-input${deployValidation.maxTradesError ? ' is-invalid' : ''}`}
                          type="text"
                          inputMode="numeric"
                          value={deployMaxTrades}
                          onChange={(event) => setDeployMaxTrades(event.target.value)}
                          aria-invalid={Boolean(deployValidation.maxTradesError)}
                        />
                        <small className={deployValidation.maxTradesError ? 'bots-field-error' : ''}>
                          {deployValidation.maxTradesError || 'Whole number from 1 to 100.'}
                        </small>
                      </label>

                      <label className="bots-field">
                        <span>Max concurrent positions</span>
                        <input
                          className={`bots-input${deployValidation.maxPositionsError ? ' is-invalid' : ''}`}
                          type="text"
                          inputMode="numeric"
                          value={deployMaxPositions}
                          onChange={(event) => setDeployMaxPositions(event.target.value)}
                          aria-invalid={Boolean(deployValidation.maxPositionsError)}
                        />
                        <small className={deployValidation.maxPositionsError ? 'bots-field-error' : ''}>
                          {deployValidation.maxPositionsError
                            || 'One position per symbol. New setups wait for a free slot.'}
                        </small>
                      </label>

                      <label className="bots-field">
                        <span>Max daily drawdown</span>
                        <div className="bots-input-wrap">
                          <span>$</span>
                          <input
                            className={`bots-input${deployValidation.dailyDdError ? ' is-invalid' : ''}`}
                            type="text"
                            inputMode="decimal"
                            value={deployDailyDrawdown}
                            onChange={(event) => setDeployDailyDrawdown(event.target.value)}
                            aria-invalid={Boolean(deployValidation.dailyDdError)}
                          />
                        </div>
                        <small className={deployValidation.dailyDdError ? 'bots-field-error' : ''}>
                          {deployValidation.dailyDdError
                            || 'Stops the bot after this much loss in one PKT day. 0 turns it off.'}
                        </small>
                      </label>

                      <label className="bots-field">
                        <span>Max drawdown</span>
                        <div className="bots-input-wrap">
                          <span>$</span>
                          <input
                            className={`bots-input${deployValidation.maxDdError ? ' is-invalid' : ''}`}
                            type="text"
                            inputMode="decimal"
                            value={deployMaxDrawdown}
                            onChange={(event) => setDeployMaxDrawdown(event.target.value)}
                            aria-invalid={Boolean(deployValidation.maxDdError)}
                          />
                        </div>
                        <small className={deployValidation.maxDdError ? 'bots-field-error' : ''}>
                          {deployValidation.maxDdError
                            || 'Drawdown cap for this deployment. Redeploying resets it. 0 turns it off.'}
                        </small>
                      </label>

                      <div className="bots-field bots-field-note">
                        <span>Risk rules</span>
                        <small>Daily drawdown resets at midnight PKT. Max drawdown is per deployment and resets when you deploy again.</small>
                      </div>
                    </div>
                  </div>

                  {selectedStrategy && selectedMeta && (
                    <div className="bots-deploy-summary">
                      <div><span>Exchange</span><strong>{selectedExecution.exchange}</strong></div>
                      <div><span>Account</span><strong>{selectedExecution.connected ? selectedExecution.label : 'Alert-only'}</strong></div>
                      <div><span>Pairs</span><strong>{deployCoinList.length || 2}</strong></div>
                      <div><span>Guards</span><strong>{deployValidation.maxTrades ?? '—'}/day · {deployValidation.maxPositions ?? '—'} pos</strong></div>
                    </div>
                  )}

                  {selectedIsRunning && !deployNeedsRestart && (
                    <div className="bots-modal-note">
                      <i className="fa-solid fa-circle-info" />
                      This strategy is already running with these settings. Change an account or a
                      setting to restart it.
                    </div>
                  )}
                </>
              )}

              {!deployValidation.valid && (
                <div className="bots-modal-error">
                  <i className="fa-solid fa-circle-exclamation" /> Fix the highlighted fields before saving.
                </div>
              )}
              {deployError && <div className="bots-modal-error">{deployError}</div>}
            </div>

            <div className="bots-modal-foot">
              <button type="button" className="btn" onClick={() => setDeployOpen(false)} disabled={actionBusy}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={confirmDeploy}
                disabled={!deployId || actionBusy || strategies.length === 0 || !deployValidation.valid || (selectedIsRunning && !deployNeedsRestart)}
              >
                {actionBusy
                  ? 'Starting…'
                  : !deployValidation.valid
                    ? 'Fix errors'
                    : selectedIsRunning && !deployNeedsRestart
                      ? 'Already running'
                      : deployNeedsRestart
                        ? 'Restart bot'
                        : running
                          ? 'Switch bot'
                          : 'Deploy bot'}
              </button>
            </div>
          </div>
        </div>
      )}

      {historyOpen && (
        <div
          className="bots-modal-bg"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setHistoryOpen(false);
          }}
        >
          <div className="bots-modal history" role="dialog" aria-modal="true" aria-labelledby="tradeHistoryTitle">
            <div className="bots-modal-head">
              <span className="bots-modal-icon"><i className="fa-solid fa-clock-rotate-left" /></span>
              <div>
                <span className="bots-modal-eyebrow">
                  {botName}
                </span>
                <h3 id="tradeHistoryTitle">Trade history</h3>
              </div>
              <button
                type="button"
                className="bots-modal-close"
                aria-label="Close trade history"
                onClick={() => setHistoryOpen(false)}
              >
                <i className="fa-solid fa-xmark" />
              </button>
            </div>

            <div className="bots-modal-body bots-history-body">
              <div className="bots-history-tools">
                <label className="bots-history-search">
                  <i className="fa-solid fa-magnifying-glass" />
                  <input
                    type="search"
                    value={historyQuery}
                    onChange={(event) => setHistoryQuery(event.target.value)}
                    placeholder="Search symbol, strategy or date…"
                    aria-label="Search trade history"
                  />
                </label>
                <button
                  type="button"
                  className={`bots-history-filter-toggle${historyFiltersOpen ? ' is-open' : ''}${historyFilterCount > 0 ? ' has-active' : ''}`}
                  onClick={() => setHistoryFiltersOpen((open) => !open)}
                  aria-expanded={historyFiltersOpen}
                  aria-controls="botsHistoryFilters"
                >
                  <i className="fa-solid fa-sliders" aria-hidden="true" />
                  <span>Filters</span>
                  {historyFilterCount > 0 && <b className="bots-hfilter-count">{historyFilterCount}</b>}
                  <i className={`fa-solid fa-chevron-${historyFiltersOpen ? 'up' : 'down'}`} aria-hidden="true" />
                </button>
                <div className="bots-history-summary">
                  <span><strong>{historyTrades.length}</strong> trades</span>
                  <span><b className="pos">{historyStats.wins}</b> win</span>
                  <span><b className="neg">{historyStats.losses}</b> loss</span>
                  <span>Fees ${historyStats.fees.toFixed(2)}</span>
                  <span className={historyStats.net >= 0 ? 'pos' : 'neg'}>
                    Net {fmtSignedMoney(historyStats.net)}
                  </span>
                </div>
              </div>

              {historyFiltersOpen && (
              <div id="botsHistoryFilters" className="bots-history-filters" role="group" aria-label="Filter trade history">
                <label className="bots-hfilter">
                  <span>Side</span>
                  <select value={historySide} onChange={(event) => setHistorySide(event.target.value)} aria-label="Filter by buy or sell">
                    <option value="all">Buy &amp; Sell</option>
                    <option value="long">Buy (Long)</option>
                    <option value="short">Sell (Short)</option>
                  </select>
                </label>
                <label className="bots-hfilter">
                  <span>Coin</span>
                  <select value={historyCoin} onChange={(event) => setHistoryCoin(event.target.value)} aria-label="Filter by coin">
                    <option value="all">All coins</option>
                    {historyCoins.map((coin) => (
                      <option key={coin} value={coin}>{coin}</option>
                    ))}
                  </select>
                </label>
                <label className="bots-hfilter">
                  <span>Sort by</span>
                  <select value={historySort} onChange={(event) => setHistorySort(event.target.value)} aria-label="Sort trades">
                    <option value="newest">Newest first</option>
                    <option value="oldest">Oldest first</option>
                    <option value="pnl_desc">Highest P&amp;L</option>
                    <option value="pnl_asc">Lowest P&amp;L</option>
                    <option value="symbol">Coin A–Z</option>
                  </select>
                </label>
                <label className="bots-hfilter">
                  <span>From</span>
                  <input type="date" value={historyFrom} max={historyTo || undefined} onChange={(event) => setHistoryFrom(event.target.value)} aria-label="Closed from date" />
                </label>
                <label className="bots-hfilter">
                  <span>To</span>
                  <input type="date" value={historyTo} min={historyFrom || undefined} onChange={(event) => setHistoryTo(event.target.value)} aria-label="Closed to date" />
                </label>
                <button
                  type="button"
                  className="bots-hfilter-reset"
                  onClick={resetHistoryFilters}
                  disabled={!historyFiltersActive}
                >
                  <i className="fa-solid fa-rotate-left" aria-hidden="true" /> Reset
                </button>
              </div>
              )}

              {historyTrades.length ? (
                <>
                  <div className="bots-history-table-wrap">
                    <table className="bots-history-table">
                      <thead>
                        <tr>
                          <th>#</th>
                          <th>Closed</th>
                          <th>Strategy</th>
                          <th>Symbol</th>
                          <th>Side</th>
                          <th className="num">Entry</th>
                          <th className="num">Exit</th>
                          <th className="num">SL</th>
                          <th className="num">TP</th>
                          <th className="num">Fees</th>
                          <th className="num">Net P&amp;L</th>
                          <th>Result</th>
                        </tr>
                      </thead>
                      <tbody>
                        {historyPageRows.map((trade, index) => {
                          const pnl = Number(trade.pnl) || 0;
                          const isShort = /sell|short/i.test(String(trade.side || ''));
                          const result = tradeResult(trade);
                          return (
                            <tr key={trade._id}>
                              <td className="muted">{(historyPage - 1) * HISTORY_PAGE_SIZE + index + 1}</td>
                              <td className="muted">{fmtDateTime(trade.closedAt)}</td>
                              <td className="strategy">{strategyName(trade.strategyId)}</td>
                              <td className="symbol">{trade.symbol}</td>
                              <td>
                                <span className={`bots-trade-side ${isShort ? 'short' : 'long'}`}>
                                  {isShort ? 'Short' : 'Long'}
                                </span>
                              </td>
                              <td className="num">{fmtPrice(trade.entryPrice)}</td>
                              <td className="num">{fmtPrice(trade.exitPrice)}</td>
                              <td className="num neg">{Number(trade.sl) > 0 ? fmtPrice(trade.sl) : '—'}</td>
                              <td className="num pos">{Number(trade.tp) > 0 ? fmtPrice(trade.tp) : '—'}</td>
                              <td className="num muted">${(Number(trade.fees) || 0).toFixed(2)}</td>
                              <td className={`num ${pnl >= 0 ? 'pos' : 'neg'}`}>{fmtSignedMoney(pnl)}</td>
                              <td><span className={`bots-history-result ${result.tone}`}>{result.label}</span></td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  <div className="bots-history-pager">
                    <span>
                      Showing {(historyPage - 1) * HISTORY_PAGE_SIZE + 1}
                      {' '}–{Math.min(historyPage * HISTORY_PAGE_SIZE, historyTrades.length)}
                      {' '}of {historyTrades.length}
                    </span>
                    <div>
                      <button
                        type="button"
                        className="bots-log-action"
                        onClick={() => setHistoryPage((page) => Math.max(1, page - 1))}
                        disabled={historyPage <= 1}
                      >
                        <i className="fa-solid fa-chevron-left" />Prev
                      </button>
                      <span className="bots-history-page">Page {historyPage} of {historyPageCount}</span>
                      <button
                        type="button"
                        className="bots-log-action"
                        onClick={() => setHistoryPage((page) => Math.min(historyPageCount, page + 1))}
                        disabled={historyPage >= historyPageCount}
                      >
                        Next<i className="fa-solid fa-chevron-right" />
                      </button>
                    </div>
                  </div>
                </>
              ) : (
                <div className="bots-empty compact">
                  <i className="fa-solid fa-clock-rotate-left" />
                  <strong>No trades match</strong>
                  <span>Try a different symbol, strategy, side, coin or date range.</span>
                  {historyFiltersActive && (
                    <button type="button" className="btn btn-sm" onClick={resetHistoryFilters}>Clear filters</button>
                  )}
                </div>
              )}
            </div>

            <div className="bots-modal-foot">
              <button type="button" className="btn" onClick={() => setHistoryOpen(false)}>Close</button>
              <button
                type="button"
                className="bots-btn"
                onClick={downloadHistoryCsv}
                disabled={!historyTrades.length}
              >
                <i className="fa-solid fa-download" />Download CSV
              </button>
            </div>
          </div>
        </div>
      )}

      {logHistoryOpen && (
        <div
          className="bots-modal-bg"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setLogHistoryOpen(false);
          }}
        >
          <div className="bots-modal logs" role="dialog" aria-modal="true" aria-labelledby="logHistoryTitle">
            <div className="bots-modal-head">
              <span className="bots-modal-icon"><i className="fa-solid fa-list-ul" /></span>
              <div>
                <span className="bots-modal-eyebrow">
                  {logFilter === 'key' ? 'Key events' : 'All activity'}
                </span>
                <h3 id="logHistoryTitle">Activity history</h3>
              </div>
              <button
                type="button"
                className="bots-modal-close"
                aria-label="Close activity history"
                onClick={() => setLogHistoryOpen(false)}
              >
                <i className="fa-solid fa-xmark" />
              </button>
            </div>

            <div className="bots-modal-body bots-history-body">
              <div className="bots-history-tools">
                <label className="bots-history-search">
                  <i className="fa-solid fa-magnifying-glass" />
                  <input
                    type="search"
                    value={logQuery}
                    onChange={(event) => setLogQuery(event.target.value)}
                    placeholder="Search activity…"
                    aria-label="Search activity history"
                  />
                </label>
                <div className="bots-history-summary">
                  <span><strong>{logHistoryList.length}</strong> events</span>
                </div>
              </div>

              {logHistoryList.length ? (
                <>
                  <div className="bots-log-history">
                    {logHistoryRows.map((log) => {
                      const meta = logMeta(log.level);
                      return (
                        <div
                          className="bots-log-history-row"
                          key={String(log._id || `${log.timestamp}-${log.message}`)}
                        >
                          <time>{fmtDateTime(log.timestamp)}</time>
                          <span className={`bots-log-level ${log.level}`}>{meta.label}</span>
                          <p>{log.message}</p>
                        </div>
                      );
                    })}
                  </div>

                  <div className="bots-history-pager">
                    <span>
                      Showing {(logPage - 1) * LOG_HISTORY_PAGE_SIZE + 1}
                      {' '}–{Math.min(logPage * LOG_HISTORY_PAGE_SIZE, logHistoryList.length)}
                      {' '}of {logHistoryList.length}
                    </span>
                    <div>
                      <button
                        type="button"
                        className="bots-log-action"
                        onClick={() => setLogPage((page) => Math.max(1, page - 1))}
                        disabled={logPage <= 1}
                      >
                        <i className="fa-solid fa-chevron-left" />Prev
                      </button>
                      <span className="bots-history-page">Page {logPage} of {logHistoryPageCount}</span>
                      <button
                        type="button"
                        className="bots-log-action"
                        onClick={() => setLogPage((page) => Math.min(logHistoryPageCount, page + 1))}
                        disabled={logPage >= logHistoryPageCount}
                      >
                        Next<i className="fa-solid fa-chevron-right" />
                      </button>
                    </div>
                  </div>
                </>
              ) : (
                <div className="bots-empty compact">
                  <i className="fa-solid fa-list-ul" />
                  <strong>No events match</strong>
                  <span>Try a different search.</span>
                </div>
              )}
            </div>

            <div className="bots-modal-foot">
              <button type="button" className="btn" onClick={() => setLogHistoryOpen(false)}>Close</button>
            </div>
          </div>
        </div>
      )}

      {confirm && (
        <div
          className="bots-modal-bg"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !actionBusy) {
              setConfirm(null);
              setConfirmError('');
            }
          }}
        >
          <div className="bots-modal small" role="dialog" aria-modal="true" aria-labelledby="botConfirmTitle">
            <div className="bots-modal-head">
              <span className={`bots-modal-icon ${confirm.type === 'stop' ? 'warn' : 'danger'}`}>
                <i className={`fa-solid ${
                  confirm.type === 'close'
                    ? 'fa-xmark'
                    : confirm.type === 'stop'
                      ? 'fa-stop'
                      : 'fa-trash-can'
                }`} />
              </span>
              <div>
                <span className="bots-modal-eyebrow">
                  {confirm.type === 'close' ? 'Position' : confirm.type === 'stop' ? 'Bot control' : 'Activity'}
                </span>
                <h3 id="botConfirmTitle">
                  {confirm.type === 'close'
                    ? 'Close this position?'
                    : confirm.type === 'stop'
                      ? 'Stop this bot?'
                      : confirm.type === 'clearLogs'
                        ? 'Clear all activity logs?'
                        : `Delete ${confirmLogCount} selected log${confirmLogCount === 1 ? '' : 's'}?`}
                </h3>
              </div>
              <button
                type="button"
                className="bots-modal-close"
                aria-label="Close"
                onClick={() => {
                  setConfirm(null);
                  setConfirmError('');
                }}
                disabled={actionBusy}
              >
                <i className="fa-solid fa-xmark" />
              </button>
            </div>

            <div className="bots-modal-body">
              <p className="bots-confirm-copy">
                {confirm.type === 'close' ? (
                  <>
                    Send a market close for <strong>{confirm.trade?.symbol}</strong> on {confirmExchange}?
                    This executes immediately and cannot be undone.
                  </>
                ) : confirm.type === 'stop' ? (
                  <>
                    Scanr will stop scanning and no new positions will open. Any open position stays on
                    {' '}{execution.exchange} and can be managed from the terminal.
                  </>
                ) : confirm.type === 'clearLogs' ? (
                  <>
                    This permanently removes the activity history for {isForex ? 'Forex' : 'Crypto'} mode.
                    It does not stop the bot or close any open positions.
                  </>
                ) : (
                  <>
                    Delete <strong>{confirmLogCount}</strong> selected log{confirmLogCount === 1 ? '' : 's'}?
                    This cannot be undone.
                  </>
                )}
              </p>
              {confirmError && <div className="bots-modal-error">{confirmError}</div>}
            </div>

            <div className="bots-modal-foot">
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setConfirm(null);
                  setConfirmError('');
                }}
                disabled={actionBusy}
              >
                {confirm.type === 'close' ? 'Keep position' : confirm.type === 'stop' ? 'Keep running' : 'Cancel'}
              </button>
              <button
                type="button"
                className="bots-btn danger"
                onClick={
                  confirm.type === 'close'
                    ? closePosition
                    : confirm.type === 'stop'
                      ? stopRunningBot
                      : confirm.type === 'clearLogs'
                        ? clearActivityLogs
                        : deleteSelectedLogs
                }
                disabled={actionBusy || (confirm.type === 'deleteLogs' && !confirmLogCount)}
              >
                {actionBusy
                  ? 'Working…'
                  : confirm.type === 'close'
                    ? 'Close position'
                    : confirm.type === 'stop'
                      ? 'Stop bot'
                      : confirm.type === 'clearLogs'
                        ? 'Clear logs'
                        : 'Delete logs'}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteBotOpen && bot && (
        <div
          className="bots-modal-bg"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !deleteBotBusy) {
              setDeleteBotOpen(false);
              setDeleteBotError('');
            }
          }}
        >
          <div className="bots-modal small" role="alertdialog" aria-modal="true" aria-labelledby="deleteStrategyBotTitle">
            <div className="bots-modal-head">
              <span className="bots-modal-icon danger"><i className="fa-solid fa-trash-can" /></span>
              <div>
                <span className="bots-modal-eyebrow">Danger zone</span>
                <h3 id="deleteStrategyBotTitle">Delete this bot?</h3>
              </div>
              <button
                type="button"
                className="bots-modal-close"
                aria-label="Close"
                disabled={deleteBotBusy}
                onClick={() => { setDeleteBotOpen(false); setDeleteBotError(''); }}
              >
                <i className="fa-solid fa-xmark" />
              </button>
            </div>
            <div className="bots-modal-body">
              <p className="bots-confirm-copy">
                {botIsLive ? 'The bot is stopped first, then deleting ' : 'Deleting '}
                <strong>{botName}</strong> removes the saved strategy and its bot settings, and permanently deletes this
                bot&apos;s trade history. Journal entries already recorded stay in your Journal. This cannot be undone.
              </p>
              {deleteBotError && <div className="bots-modal-error">{deleteBotError}</div>}
            </div>
            <div className="bots-modal-foot">
              <button
                type="button"
                className="btn"
                disabled={deleteBotBusy}
                onClick={() => { setDeleteBotOpen(false); setDeleteBotError(''); }}
              >
                Keep bot
              </button>
              <button
                type="button"
                className="bots-btn danger"
                disabled={deleteBotBusy}
                onClick={confirmDeleteBot}
              >
                {deleteBotBusy ? 'Deleting…' : 'Delete bot'}
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className="bots-toast">{toast}</div>}
    </div>
  );
}
