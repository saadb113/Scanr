import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import CoinIcon from '../components/CoinIcon';
import BotPerformance from '../components/bots/BotPerformance';
import PremiumGate from '../components/PremiumGate';
import './Bots.css';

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
  const size = entry?.type === 'ENTER_POSITION'
    ? `${entry.params?.sizeValue ?? 2}${entry.params?.sizeType === 'fixed_usdt' ? ' USDT' : '%'}`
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

function buildAccounts(bybitStore, binanceStore) {
  // Scanr trades only on Binance now.
  const list = [];
  if (binanceStore?.connected) {
    const env = binanceStore.testnet === false ? 'mainnet' : 'testnet';
    list.push({
      id: `binance:${env}`,
      exchange: 'binance',
      env,
      label: `Binance · ${env === 'testnet' ? 'Demo' : 'Live'}`,
    });
  }
  return list;
}

function strategyAccountId(strategy, accounts, bybitStore) {
  if (!strategy) return '';
  const binanceAccounts = accounts.filter((account) => account.exchange === 'binance');
  const saved = String(strategy.exchangeAccount || '');
  if (saved && saved.startsWith('binance:')) {
    const savedAccount = binanceAccounts.find((account) => account.id === saved);
    return savedAccount ? savedAccount.id : '';
  }
  return binanceAccounts[0]?.id || '';
}

function executionInfo(strategy, accounts, bybitStore) {
  if (!strategy) return { connected: false, exchange: 'Binance', label: 'Alert-only', accountId: '' };
  const accountId = strategyAccountId(strategy, accounts, bybitStore);
  const account = accounts.find((item) => item.id === accountId);
  if (!account) {
    return {
      connected: false,
      exchange: 'Binance',
      label: 'Alert-only',
      accountId: '',
    };
  }
  return {
    connected: true,
    exchange: 'Binance',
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

export default function Bots() {
  return (
    <PremiumGate>
      <BotsContent />
    </PremiumGate>
  );
}

function BotsContent() {
  const navigate = useNavigate();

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

  const [coreLoading, setCoreLoading] = useState(true);
  const [logsLoading, setLogsLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [logFilter, setLogFilter] = useState('key');
  const [selectLogs, setSelectLogs] = useState(false);
  const [selectedLogIds, setSelectedLogIds] = useState(() => new Set());
  const [tradeTab, setTradeTab] = useState('open');
  const [now, setNow] = useState(() => Date.now());

  const [deployOpen, setDeployOpen] = useState(false);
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
  const [actionBusy, setActionBusy] = useState(false);
  const [toast, setToast] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyQuery, setHistoryQuery] = useState('');
  const [historyPage, setHistoryPage] = useState(1);
  const [historyStrategyId, setHistoryStrategyId] = useState('all');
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
    const [strategyRes, statusRes, tradesRes, binanceRes] = await Promise.allSettled([
      api.get('/api/strategy'),
      api.get('/api/strategy/bot/status'),
      api.get('/api/strategy/bot/trades'),
      api.get('/api/binance-store'),
    ]);

    if (strategyRes.status === 'fulfilled') setStrategies(strategyRes.value?.strategies || []);
    if (statusRes.status === 'fulfilled') setStatus(statusRes.value || { running: false });
    if (tradesRes.status === 'fulfilled') setTrades(tradesRes.value?.trades || []);

    if (binanceRes.status === 'fulfilled') {
      setBinanceStore(binanceRes.value && typeof binanceRes.value === 'object' ? binanceRes.value : {});
    }

    if (strategyRes.status === 'rejected' || statusRes.status === 'rejected') {
      setLoadError('Some bot data could not be loaded.');
    } else {
      setLoadError('');
    }
    setCoreLoading(false);
  }, []);

  const loadLogs = useCallback(async () => {
    try {
      const data = await api.get('/api/strategy/bot/logs?limit=2000');
      const list = data?.logs || [];
      setLogs(list);
      setKeyLogs(list.filter((log) => ['trade', 'signal', 'warn', 'error'].includes(log.level)));
    } catch {
      /* keep the last good feed */
    } finally {
      setLogsLoading(false);
    }
  }, []);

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

  // Full Binance USD-M perpetual universe for the coin combobox. The bundled
  // popular list stays usable if the public endpoint is unreachable.
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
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
  }, []);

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

  const running = Boolean(status?.running);
  const paused = running && Boolean(status?.paused);
  const activeId = status?.strategyId ? String(status.strategyId) : '';
  const accounts = useMemo(() => buildAccounts(bybitStore, binanceStore), [bybitStore, binanceStore]);
  const hasOpenTrades = trades.some((trade) => trade.status === 'open');

  useEffect(() => {
    if (!running && !hasOpenTrades) return undefined;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      try {
        const [statusData, tradeData, logData] = await Promise.all([
          api.get('/api/strategy/bot/status'),
          api.get('/api/strategy/bot/trades'),
          api.get('/api/strategy/bot/logs?limit=2000'),
        ]);
        if (cancelled) return;
        setStatus(statusData || { running: false });
        setTrades(tradeData?.trades || []);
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
  }, [running, hasOpenTrades]);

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

  const runningStrategy = useMemo(() => {
    if (!running) return null;
    return strategies.find((s) => String(s._id) === activeId)
      || strategies.find((s) => s.isActive)
      || null;
  }, [running, strategies, activeId]);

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
    () => trades
      .filter((trade) => trade.status === 'open')
      .sort((a, b) => new Date(b.openedAt || 0) - new Date(a.openedAt || 0)),
    [trades],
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
    () => trades
      .filter((trade) => trade.status !== 'open')
      .sort((a, b) => new Date(b.closedAt || 0) - new Date(a.closedAt || 0)),
    [trades],
  );

  const strategyName = useCallback((id) => (
    strategies.find((strategy) => String(strategy._id) === String(id))?.name || 'Deleted strategy'
  ), [strategies]);

  const historyTrades = useMemo(() => {
    const scoped = historyStrategyId === 'all'
      ? closedTrades
      : closedTrades.filter((trade) => String(trade.strategyId) === historyStrategyId);
    const query = historyQuery.trim().toLowerCase();
    if (!query) return scoped;
    return scoped.filter((trade) => {
      const name = strategyName(trade.strategyId).toLowerCase();
      return String(trade.symbol || '').toLowerCase().includes(query)
        || name.includes(query)
        || String(trade.side || '').toLowerCase().includes(query)
        || String(trade.closedAt || '').slice(0, 10).includes(query);
    });
  }, [closedTrades, historyQuery, historyStrategyId, strategyName]);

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
  }, [historyQuery]);

  useEffect(() => {
    if (historyPage > historyPageCount) setHistoryPage(historyPageCount);
  }, [historyPage, historyPageCount]);

  const tradesToday = useMemo(
    () => trades.filter((trade) => new Date(trade.openedAt || 0).getTime() >= dayStart).length,
    [trades, dayStart],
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

  // The live-bot card is about the running strategy, not every strategy on the
  // account. The overview strip above stays account-wide.
  const activeStrategyKey = String(activeId || runningStrategy?._id || '');
  const activeTradesToday = useMemo(
    () => (activeStrategyKey
      ? trades.filter((trade) => (
        String(trade.strategyId) === activeStrategyKey
        && new Date(trade.openedAt || 0).getTime() >= dayStart
      )).length
      : 0),
    [trades, activeStrategyKey, dayStart],
  );
  const activeClosedToday = useMemo(
    () => (activeStrategyKey
      ? closedToday.filter((trade) => String(trade.strategyId) === activeStrategyKey)
      : []),
    [closedToday, activeStrategyKey],
  );
  const activePnl = useMemo(
    () => activeClosedToday.reduce((sum, trade) => sum + (Number(trade.pnl) || 0), 0),
    [activeClosedToday],
  );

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
      exchange: 'Binance',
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
  const invalidCoin = deployCoinList.find((coin) => !/^[A-Z0-9]{2,20}USDT$/.test(coin));
  const scanParse = parseScanInterval(deployScanInterval);
  const maxTradesParse = parseIntegerField(deployMaxTrades, 1, 100, 'Max trades per day');
  const maxPositionsParse = parseIntegerField(deployMaxPositions, 1, 20, 'Max concurrent positions');
  const dailyDdParse = parseMoneyField(deployDailyDrawdown, 'Max daily drawdown');
  const maxDdParse = parseMoneyField(deployMaxDrawdown, 'Max drawdown');
  const coinsError = invalidCoin
    ? `"${invalidCoin}" is not a USDT pair. Use symbols like BTCUSDT.`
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
  }, [coinUniverse, coinQuery, deployCoins]);

  function addCoin(symbol) {
    const coin = String(symbol || '').trim().toUpperCase();
    if (!coin) return;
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
      else if (/^[A-Z0-9]{2,20}USDT$/.test(query)) addCoin(query);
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

  const confirmExchange = confirm?.type === 'close' ? 'Binance' : execution.exchange;
  const confirmLogCount = confirm?.ids?.length || 0;
  const maxToday = runningMeta?.maxTrades || 3;
  const tradeMeter = Math.min(100, Math.round((activeTradesToday / Math.max(1, maxToday)) * 100));
  const drawdownLabel = [
    runningMeta?.drawdown ? `$${runningMeta.drawdown} daily DD` : 'No daily DD',
    runningMeta?.maxDrawdown ? `$${runningMeta.maxDrawdown} max DD` : null,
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
          payload.exchange = selectedAccount.exchange;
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
      const result = await api.del('/api/strategy/bot/logs');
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
      const result = await api.del('/api/strategy/bot/logs', { ids });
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

  return (
    <div className="page-shell page-shell-wide bots-page">
      <div className="page-head bots-head">
        <div>
          <div className="eyebrow"><i className="fa-solid fa-robot" />Automation</div>
          <h1 className="page-title">Bots that never <em>sleep.</em></h1>
          <div className="page-sub">
            <span className={`bots-engine${running ? ' is-on' : ''}`}><i />{running ? (paused ? 'Engine paused' : 'Engine online') : 'Engine idle'}</span>
            <span className="dot" />
            <span>{running ? (paused ? 'Bot paused — new scans are on hold' : 'Scanning the market 24/7') : 'Deploy a saved strategy to start scanning'}</span>
          </div>
        </div>
        <div className="page-actions">
          <button className="btn" type="button" onClick={() => navigate('/strategies')}>
            <i className="fa-solid fa-layer-group" />Strategies
          </button>
          <button className="btn btn-primary" type="button" onClick={() => openDeploy()}>
            <i className="fa-solid fa-bolt" />Deploy a bot
          </button>
        </div>
      </div>

      {loadError && (
        <div className="bots-banner">
          <i className="fa-solid fa-triangle-exclamation" />
          <span>{loadError}</span>
          <button type="button" onClick={refreshAll}>Retry</button>
        </div>
      )}

      <section className="bots-metrics" aria-label="Bot overview">
        <div className="bots-metric">
          <span className="bots-metric-label">Active bots</span>
          <strong className="bots-metric-value">{running ? 1 : 0}<small> / 1 slot</small></strong>
          <span className="bots-metric-meta">
            <i className={`bots-dot${running ? ' is-on' : ''}`} />
            {running ? 'Running 24/7' : 'No bot running'}
          </span>
        </div>
        <div className="bots-metric">
          <span className="bots-metric-label">Strategies</span>
          <strong className="bots-metric-value">{strategies.length}<small> saved</small></strong>
          <span className="bots-metric-meta">
            <i className="fa-solid fa-layer-group" />
            {running ? '1 armed' : strategies.length ? 'Ready to deploy' : 'None created yet'}
          </span>
        </div>
        <div className="bots-metric">
          <span className="bots-metric-label">Trades today</span>
          <strong className="bots-metric-value">{tradesToday}</strong>
          <span className="bots-metric-meta">
            <i className="fa-solid fa-chart-line" />
            {openTrades.length} open position{openTrades.length === 1 ? '' : 's'}
          </span>
        </div>
        <div className="bots-metric">
          <span className="bots-metric-label">Today&apos;s P&amp;L</span>
          <strong className={`bots-metric-value ${pnlClass(closedTodayPnl)}`}>{fmtSignedMoney(closedTodayPnl)}</strong>
          <span className="bots-metric-meta">
            <i className="fa-solid fa-circle-check" />
            {winRate == null ? 'No closed trades yet' : `${winRate}% win rate`}
          </span>
        </div>
      </section>

      <div className="bots-grid">
        <div className="bots-main">
          {coreLoading ? (
            <section className="bots-runtime bots-runtime-loading">
              <span className="bots-loading"><i className="fa-solid fa-circle-notch bots-spin" /> Loading bot runtime…</span>
            </section>
          ) : (
            <section className={`bots-runtime${running ? (paused ? ' is-paused' : ' is-live') : ' is-idle'}`}>
              <div className="bots-runtime-top">
                <div className="bots-runtime-id">
                  <span className={`bots-runtime-icon${running ? (paused ? ' is-paused' : ' is-live') : ''}`}>
                    <i className={`fa-solid ${paused ? 'fa-pause' : 'fa-robot'}`} />
                  </span>
                  <div className="bots-runtime-copy">
                    <span className="bots-runtime-kicker">
                      {paused ? 'Paused bot' : running ? 'Live bot' : 'Bot runtime'}
                      {running && !paused && <i className="bots-live-dot" />}
                    </span>
                    <h2>{runningStrategy?.name || (running ? 'Bot running' : 'No bot deployed yet')}</h2>
                    <p>
                      {running && runningStrategy
                        ? `${pairLabel(runningStrategy.coins)} · ${runningMeta?.timeframe} · ${execution.label}`
                        : 'Choose a saved strategy and Scanr will monitor the market around the clock.'}
                    </p>
                  </div>
                </div>
                <span className={`bots-state${running ? (paused ? ' is-paused' : ' is-live') : ' is-idle'}`}>
                  <i />{paused ? 'Paused' : running ? 'Running' : 'Idle'}
                </span>
              </div>

              {running ? (
                <>
                  <div className={`bots-scan${paused ? ' is-paused' : ''}`}>
                    <i className={`fa-solid ${paused ? 'fa-pause' : 'fa-satellite-dish'}`} />
                    <span className="bots-scan-main">
                      {paused
                        ? <>Paused — new scans are on hold. Open positions keep their exchange SL/TP.</>
                        : <>Scanning <strong>{pairLabel(runningStrategy?.coins)}</strong> on {runningMeta?.timeframe || '5m'}</>}
                    </span>
                    <span className="bots-scan-time">{lastScanLabel}</span>
                  </div>

                  <div className="bots-run-stats">
                    <div className="bots-run-stat">
                      <span>Last scan</span>
                      <strong>{timeAgo(status?.lastScan, now)}</strong>
                      <small>Every {formatScanInterval(runningMeta?.scanSeconds || 30)}</small>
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
                      <small>
                        {runningMeta?.entry
                          ? `${openTrades.length && openTrades[0]?.side ? (openTrades[0].side === 'SHORT' ? 'Short' : 'Long') : runningMeta.direction} entries · ${runningMeta.leverage || 1}×`
                          : 'No entry action'}
                      </small>
                    </div>
                    <div className="bots-run-stat">
                      <span>Today&apos;s P&amp;L</span>
                      <strong className={pnlClass(activePnl)}>{fmtSignedMoney(activePnl)}</strong>
                      <small>{activeClosedToday.length} closed trade{activeClosedToday.length === 1 ? '' : 's'} today</small>
                    </div>
                  </div>

                  <div className="bots-runtime-foot">
                    <div className="bots-guard">
                      <i className={`fa-solid ${execution.connected ? 'fa-shield-halved' : 'fa-plug'}`} />
                      <span>{execution.connected ? execution.label : 'Alert-only mode'}</span>
                      <span className="dot" />
                      <span>Max {maxToday}/day</span>
                      <span className="dot" />
                      <span>Max {runningMeta?.maxConcurrent || 1} pos</span>
                      <span className="dot" />
                      <span>{drawdownLabel}</span>
                      {!execution.connected && (
                        <button
                          type="button"
                          className="bots-guard-link"
                          onClick={() => (accounts.length ? openDeploy(runningStrategy?._id) : navigate('/settings'))}
                        >
                          {accounts.length ? 'Change account' : 'Connect keys'}
                        </button>
                      )}
                    </div>
                    <div className="bots-runtime-actions">
                      <button
                        type="button"
                        className={`bots-btn${paused ? ' is-resume' : ''}`}
                        onClick={togglePause}
                        disabled={actionBusy}
                        title={paused ? 'Resume scanning for new setups' : 'Pause new scans; open positions keep their exchange SL/TP'}
                      >
                        <i className={`fa-solid ${paused ? 'fa-play' : 'fa-pause'}`} />{paused ? 'Resume' : 'Pause'}
                      </button>
                      <button
                        type="button"
                        className="bots-btn"
                        onClick={() => openDeploy(runningStrategy?._id)}
                        disabled={!runningStrategy}
                      >
                        <i className="fa-solid fa-sliders" />Settings
                      </button>
                      <button
                        type="button"
                        className="bots-btn"
                        onClick={() => runningStrategy && navigate(`/strategy?load=${runningStrategy._id}`)}
                        disabled={!runningStrategy}
                      >
                        <i className="fa-solid fa-pen" />Edit rules
                      </button>
                      <button type="button" className="bots-btn danger" onClick={openStopConfirm}>
                        <i className="fa-solid fa-stop" />Stop bot
                      </button>
                    </div>
                  </div>
                </>
              ) : (
                <div className="bots-idle">
                  <div className="bots-pipeline" aria-label="How a bot runs">
                    <button type="button" className="bots-pipeline-step" onClick={() => navigate('/strategies')} title="Choose a saved strategy">
                      <span><i className="fa-solid fa-layer-group" /></span>
                      <strong>Strategy</strong>
                      <small>Your saved rules</small>
                    </button>
                    <i className="fa-solid fa-chevron-right bots-pipeline-arrow" />
                    <button type="button" className="bots-pipeline-step" onClick={() => openDeploy()} title="Deploy a bot to start monitoring">
                      <span><i className="fa-solid fa-satellite-dish" /></span>
                      <strong>Monitor</strong>
                      <small>24/7 candle scans</small>
                    </button>
                    <i className="fa-solid fa-chevron-right bots-pipeline-arrow" />
                    <button type="button" className="bots-pipeline-step" onClick={() => openDeploy()} title="Review orders and guardrails while deploying">
                      <span><i className="fa-solid fa-bolt" /></span>
                      <strong>Execute</strong>
                      <small>Orders + guardrails</small>
                    </button>
                  </div>
                  <p className="bots-pipeline-hint">Pick any step to set up your bot.</p>
                  <div className="bots-idle-actions">
                    <button type="button" className="btn btn-primary" onClick={() => openDeploy()}>
                      <i className="fa-solid fa-play" />Deploy a strategy
                    </button>
                    <button type="button" className="btn" onClick={() => navigate('/copilot')}>
                      <i className="fa-solid fa-wand-magic-sparkles" />Build with Copilot
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}

          <BotPerformance
            trades={trades}
            strategies={strategies}
            onViewAll={openHistory}
          />
        </div>

        <aside className="bots-side">
          <section className="bots-panel bots-positions">
            <div className="bots-panel-head">
              <div>
                <h3>Positions</h3>
                <p>{running ? `Bot trades on ${execution.exchange}` : 'No bot is running'}</p>
              </div>
              <div className="bots-tabs" role="tablist" aria-label="Bot positions">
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
                <div className="bots-trades">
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
                  <span>{running ? 'The bot is flat and waiting for a setup.' : 'Deploy a bot to start watching for setups.'}</span>
                </div>
              )
            ) : (
              closedTrades.length ? (
                <>
                <div className="bots-trades">
                  {closedTrades.slice(0, 6).map((trade) => {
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
                  View all {closedTrades.length} closed trades
                  <i className="fa-solid fa-arrow-right" />
                </button>
                </>
              ) : (
                <div className="bots-empty compact">
                  <i className="fa-solid fa-clock-rotate-left" />
                  <strong>No closed trades</strong>
                  <span>Finished bot trades will be listed here with their P&amp;L.</span>
                </div>
              )
            )}
          </section>

          <section className="bots-panel bots-activity">
            <div className="bots-panel-head">
              <div>
                <h3>Live activity</h3>
                <p>
                  {running
                    ? 'Signals, fills and guardrails'
                    : logs.length
                      ? 'Recent events from your last run'
                      : 'Start a bot to stream events'}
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
                    ? 'Signals, fills and warnings will appear here as the bot scans.'
                    : 'Every scan message and order event will appear here.'}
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
        </aside>
      </div>

      <p className="bots-disclaimer">
        Bots execute your saved rules on the selected exchange account. Demo accounts use the venue's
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
              {running && !selectedIsRunning && (
                <div className="bots-modal-warn">
                  <i className="fa-solid fa-triangle-exclamation" />
                  <span>
                    Starting a new bot stops <strong>{runningStrategy?.name || 'the running bot'}</strong>.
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
                          No exchange account connected.
                          <button type="button" onClick={() => navigate('/settings')}>Connect</button>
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
                        <span>Coins to run on</span>
                        <div className={`bots-coin-select${coinOpen ? ' is-open' : ''}`} ref={coinBoxRef}>
                          <div
                            className={`bots-coin-box${deployValidation.coinsError ? ' is-invalid' : ''}`}
                            onClick={() => coinInputRef.current?.focus()}
                            role="group"
                            aria-label="Coins the bot should run on"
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
                              placeholder={deployCoinList.length ? 'Add another coin…' : 'Search coins, e.g. BTC'}
                              aria-label="Search coins to add"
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
                                <span>{coinQuery.trim() ? 'Matches' : 'Popular USDT pairs'}</span>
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
                                    <CoinIcon symbol={symbol} size={18} />
                                    <span>{symbol}</span>
                                    <small>{symbol.replace(/USDT$/, '')} · USDT-M</small>
                                    <i className="fa-solid fa-plus" />
                                  </button>
                                ))
                              ) : (
                                <div className="bots-coin-empty">
                                  {coinQuery.trim()
                                    ? `No USDT pair matches “${coinQuery.trim().toUpperCase()}”. Type the full symbol to add it.`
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
                              : 'Empty uses the default pairs, BTCUSDT and ETHUSDT.')}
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
                  {historyStrategyId === 'all' ? 'All strategies' : strategyName(historyStrategyId)}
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
                  <span>Try a different symbol, strategy or date.</span>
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
                    This permanently removes the activity history for this account. It does not stop the
                    bot or close any open positions.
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

      {toast && <div className="bots-toast">{toast}</div>}
    </div>
  );
}
