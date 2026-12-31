import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import { BLOCK_DEFS } from '../../utils/strategyBlocks';
import { ALERT_ONLY_ID, buildAccounts, accountsForVenue, strategyAccountOptions, resolveDcaAccount, executionModeLabel } from '../../utils/wizardAccounts';
import { validateDcaConfig, validateGridConfig } from '../../utils/wizardValidation';
import { deployOutcomeMessage, priceIsStale, symbolValidForVenue } from '../../utils/dcaDeploy';
import { getOrCreateIntentKey, clearIntentKey, intentFingerprint, isUnknownOutcome } from '../../utils/orderIntent';
import { dcaPreview, gridPreviewCalc, fetchTickerPrice, fetchRecentKlines, GridSpark } from './DcaGridBots';
import './DcaGridBots.css';
import './DeployBotWizard.css';

// ---------------------------------------------------------------------------
// DeployBotWizard — the "Deploy a bot" popup used from the Bots hub.
//   Screen 1: choose Strategy bot / DCA bot / Grid bot.
//   Then a short multi-step setup per type with Back / Next and a final
//   Review → Deploy step, so options are grouped and never overwhelming.
// ---------------------------------------------------------------------------

const BOT_TYPES = [
  {
    id: 'strategy',
    name: 'Strategy bot',
    icon: 'fa-robot',
    blurb: 'Runs one of your saved strategies on every candle and places entries, stop-loss and take-profit automatically.',
    tags: ['Candle scans', 'Saved rules', 'Alert-only or live'],
  },
  {
    id: 'dca',
    name: 'DCA bot',
    icon: 'fa-arrow-trend-down',
    blurb: 'Opens a base order, adds scaled safety orders as price moves against you, and exits at profit from the blended average.',
    tags: ['Safety ladder', 'Blended take-profit', 'Pro'],
  },
  {
    id: 'grid',
    name: 'Grid bot',
    icon: 'fa-border-all',
    blurb: 'Places a ladder of buy and sell orders across a price range and earns from every completed cycle.',
    tags: ['Range ladder', 'Auto cycles', 'Pro'],
  },
];

const TYPE_META = Object.fromEntries(BOT_TYPES.map((t) => [t.id, t]));

const STRATEGY_STEPS = [
  { id: 'strategy', label: 'Strategy' },
  { id: 'account', label: 'Account & pairs' },
  { id: 'limits', label: 'Risk & limits' },
  { id: 'review', label: 'Review' },
];
const DCA_STEPS = [
  { id: 'basics', label: 'Basics' },
  { id: 'trigger', label: 'Entry trigger' },
  { id: 'base', label: 'Base order' },
  { id: 'safety', label: 'Safety ladder' },
  { id: 'exit', label: 'Take profit & risk' },
  { id: 'review', label: 'Review' },
];

const TRIGGER_TIMEFRAMES = [
  { value: '1m', label: '1 minute' }, { value: '3m', label: '3 minutes' }, { value: '5m', label: '5 minutes' },
  { value: '15m', label: '15 minutes' }, { value: '30m', label: '30 minutes' }, { value: '1h', label: '1 hour' },
  { value: '2h', label: '2 hours' }, { value: '4h', label: '4 hours' }, { value: '1d', label: '1 day' },
];
// Strategy Builder categories that are usable as DCA entry conditions (plus the user's custom indicators).
const CONDITION_CATEGORIES = [
  { id: 'INDICATORS', label: 'Indicators' },
  { id: 'PRICE ACTION', label: 'Price action' },
  { id: 'TREND', label: 'Trend' },
  { id: 'SMC', label: 'Smart Money Concepts' },
];
const CUSTOM_CONDITION_CATEGORY = { id: 'CUSTOM', label: 'Custom indicators' };
const OPERATOR_LABELS = {
  '<': 'is below (<)', '>': 'is above (>)', '<=': 'is at or below (≤)', '>=': 'is at or above (≥)', '=': 'is equal to (=)',
  'above': 'Above', 'below': 'Below', 'above_upper': 'Above upper band', 'below_lower': 'Below lower band',
  'cross_above': 'Crosses above', 'cross_below': 'Crosses below', 'rising': 'Is rising', 'falling': 'Is falling',
  'bullish': 'Bullish', 'bearish': 'Bearish', 'flip_bullish': 'Flips bullish', 'flip_bearish': 'Flips bearish',
  'neutral': 'Neutral', 'any': 'Any', 'cross': 'Cross', 'above_cloud': 'Above the cloud', 'below_cloud': 'Below the cloud',
  'in_cloud': 'Inside the cloud', 'tk_cross_above': 'Tenkan crosses above Kijun', 'tk_cross_below': 'Tenkan crosses below Kijun',
  'above_ema': 'Above its EMA', 'below_ema': 'Below its EMA', 'above_ema_rising': 'Above EMA and rising',
  'k_below': 'K is below level', 'k_above': 'K is above level', 'k_cross_above_d': 'K crosses above D',
  'k_cross_below_d': 'K crosses below D', 'kd_both_below': 'K and D both below level', 'kd_both_above': 'K and D both above level',
  'breakout_high': 'Breaks above N-bar high', 'breakout_low': 'Breaks below N-bar low', 'touch_upper': 'Touches upper band',
  'touch_lower': 'Touches lower band', 'bullish_engulfing': 'Bullish engulfing', 'bearish_engulfing': 'Bearish engulfing',
  'hammer': 'Hammer', 'shooting_star': 'Shooting star', 'doji': 'Doji', 'morning_star': 'Morning star', 'evening_star': 'Evening star',
  'pinbar': 'Pin bar', 'demo': 'Demo', 'full': 'Full alignment', 'partial': 'Partial alignment',
};
const isComparisonKey = (param) => param?.key === 'condition' && Array.isArray(param.options) && param.options.some((o) => ['<', '>', '<=', '>='].includes(typeof o === 'object' ? o.value : o));
const optionText = (option) => {
  if (option && typeof option === 'object') return option.label;
  const raw = String(option);
  if (OPERATOR_LABELS[raw]) return OPERATOR_LABELS[raw];
  if (raw === raw.toUpperCase()) return raw; // EMA, SMA, ATR, RSI…
  return raw.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
};
const paramTitle = (def, param) => {
  if (def.type === 'CUSTOM:' || String(def.type).startsWith('CUSTOM:')) return param.key === 'condition' ? 'Is' : param.label;
  if (isComparisonKey(param) && ['RSI', 'ATR', 'ADX', 'CCI', 'RSI_CROSS', 'STOCH_RSI'].includes(def.type)) return 'Is';
  return param.label;
};
const friendlyConditionSummary = (def, params) => {
  let text = '';
  try { text = def.summary ? String(def.summary(params) || '') : `${def.label} ${params.condition || ''} ${params.value ?? ''}`; } catch (_) { text = `${def.label}`; }
  return text
    .replace(/ <= /g, ' is at or below ').replace(/ >= /g, ' is at or above ')
    .replace(/ < /g, ' is below ').replace(/ > /g, ' is above ').replace(/ = /g, ' is equal to ')
    .replace(/\s+/g, ' ').trim();
};
const cloneParams = (def) => JSON.parse(JSON.stringify(def?.defaults || {}));

// Built-in condition indicators = Strategy Builder categories usable as entry conditions.
const BUILTIN_CONDITION_DEFS = Object.entries(BLOCK_DEFS)
  .filter(([type, def]) => !type.startsWith('CUSTOM:') && CONDITION_CATEGORIES.some((c) => c.id === def.category) && Array.isArray(def.params))
  .map(([type, def]) => ({ ...def, type }));

function customConditionDef(indicator) {
  const label = indicator?.name || 'Custom Indicator';
  const id = String(indicator?._id || '');
  return {
    type: `CUSTOM:${id}`,
    label,
    category: 'CUSTOM',
    defaults: { condition: '>', value: 0 },
    params: [
      {
        key: 'condition', label: 'Is', type: 'select',
        options: [
          { value: '>', label: 'is above (>)' }, { value: '<', label: 'is below (<)' },
          { value: '>=', label: 'is at or above (≥)' }, { value: '<=', label: 'is at or below (≤)' },
          { value: '=', label: 'is equal to (=)' }, { value: 'cross_above', label: 'crosses above' },
          { value: 'cross_below', label: 'crosses below' }, { value: 'rising', label: 'is rising' }, { value: 'falling', label: 'is falling' },
        ],
      },
      { key: 'value', label: 'Compare value', type: 'number', min: -1000000000, max: 1000000000, step: 'any' },
    ],
    summary: (p) => `${label} ${(OPERATOR_LABELS[p?.condition] || p?.condition || '>')} ${p?.value ?? 0}`,
  };
}
const GRID_STEPS = [
  { id: 'basics', label: 'Basics' },
  { id: 'range', label: 'Price range' },
  { id: 'capital', label: 'Capital & grid' },
  { id: 'review', label: 'Review' },
];

const POPULAR_COINS = [
  'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT',
  'AVAXUSDT', 'LINKUSDT', 'SUIUSDT', 'TONUSDT', 'TRXUSDT', 'DOTUSDT', 'LTCUSDT',
  'BCHUSDT', 'NEARUSDT', 'APTUSDT', 'ARBUSDT', 'OPUSDT', 'PEPEUSDT', 'WIFUSDT',
  'BONKUSDT', '1000SHIBUSDT', '1000PEPEUSDT', 'ENAUSDT', 'JUPUSDT', 'ONDOUSDT',
];
const FOREX_FALLBACK = ['EUR_USD', 'GBP_USD', 'USD_JPY', 'AUD_USD', 'USD_CAD', 'USD_CHF', 'NZD_USD', 'EUR_GBP', 'XAU_USD', 'XAG_USD'];

const n = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const fmtNum = (v, d = 2) => (Number.isFinite(Number(v)) ? Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—');
const fmtPx = (v) => {
  const x = Number(v);
  if (!Number.isFinite(x) || x <= 0) return '—';
  return x.toLocaleString('en-US', { maximumFractionDigits: x >= 100 ? 2 : x >= 1 ? 4 : 6 });
};
const fmtUsd = (v) => `${n(v) >= 0 ? '' : '-'}$${Math.abs(n(v)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtSignedUsd = (v) => `${n(v) >= 0 ? '+' : '-'}$${Math.abs(n(v)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pctSign = (v, d = 2) => `${n(v) >= 0 ? '+' : ''}${n(v).toFixed(d)}%`;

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
  if (!match) return { seconds: null, error: 'Use a number with s, m, h or d — for example 30s, 5m, 1h or 1d.' };
  const amount = Number(match[1]);
  const unit = match[2] || 's';
  const factor = { s: 1, m: 60, h: 3600, d: 86400 }[unit];
  const seconds = amount * factor;
  if (!Number.isFinite(seconds) || amount < 1) return { seconds: null, error: 'Interval must be at least 1 second.' };
  if (seconds > 86400) return { seconds: null, error: 'Maximum scan interval is 1 day (1d).' };
  return { seconds, error: '' };
}
function parseIntegerField(value, min, max, label) {
  const raw = String(value ?? '').trim();
  if (!/^\d+$/.test(raw)) return { value: null, error: `${label} must be a whole number.` };
  const number = Number(raw);
  if (!Number.isFinite(number) || number < min || number > max) return { value: null, error: `${label} must be between ${min} and ${max}.` };
  return { value: number, error: '' };
}
function parseMoneyField(value, label) {
  const raw = String(value ?? '').trim();
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) return { value: null, error: `${label} must be a dollar amount, e.g. 50 or 100.50.` };
  const number = Number(raw);
  if (!Number.isFinite(number) || number < 0 || number > 10000000) return { value: null, error: `${label} must be between $0 and $10,000,000.` };
  return { value: number, error: '' };
}
function isValidCryptoCoin(symbol) { return symbolValidForVenue(symbol, 'binance'); }
function isValidForexCoin(symbol) { return symbolValidForVenue(symbol, 'oanda'); }
function normalizeCoinInput(raw, isForex) {
  let text = String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!text) return '';
  if (isForex) {
    text = text.replace(/^OANDA:/, '').replace(/[^A-Z0-9_]/g, '');
    if (/^[A-Z]{6}$/.test(text)) text = `${text.slice(0, 3)}_${text.slice(3)}`;
  } else {
    text = text.replace(/[^A-Z0-9]/g, '');
  }
  return text;
}
function pairText(coins, isForex) {
  const list = Array.isArray(coins) && coins.length ? coins : (isForex ? ['EUR_USD'] : ['BTCUSDT', 'ETHUSDT']);
  if (list.length <= 2) return list.join(' · ');
  return `${list.slice(0, 2).join(' · ')} +${list.length - 2}`;
}

function strategyAccountId(strategy, accounts) {
  if (!strategy) return '';
  const isFx = strategy.assetClass === 'forex' || strategy.venue === 'oanda' || strategy.exchange === 'oanda';
  const venueAccounts = accountsForVenue(accounts, isFx ? 'oanda' : 'binance');
  const saved = String(strategy.exchangeAccount || '').trim().toLowerCase();
  if (saved === ALERT_ONLY_ID || saved === 'alert') return ALERT_ONLY_ID;
  if (saved) {
    const found = venueAccounts.find((a) => a.id === saved);
    // BOT-48: a saved cross-venue/unknown account must never silently become
    // a live deployment — surface it as alert-only so the user re-picks.
    return found ? found.id : ALERT_ONLY_ID;
  }
  // No saved account: paper first, live only as a deliberate pick.
  return venueAccounts.find((a) => a.kind === 'demo')?.id || venueAccounts[0]?.id || ALERT_ONLY_ID;
}

export default function DeployBotWizard({ initialKind = null, onClose, onDeployed, onGrid }) {
  const navigate = useNavigate();
  const { activeMode } = useAuth();
  const isForex = activeMode === 'forex';
  const validInitial = ['strategy', 'dca', 'grid'].includes(initialKind) ? initialKind : null;

  const aliveRef = useRef(true);
  const dialogRef = useRef(null);
  const bodyRef = useRef(null);
  const toastlessTimer = useRef(null);

  const [botType, setBotType] = useState(validInitial);
  const [selectedType, setSelectedType] = useState(validInitial);
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});

  // Shared data for the strategy flow
  const [dataLoading, setDataLoading] = useState(true);
  const [dataError, setDataError] = useState('');
  const [strategies, setStrategies] = useState([]);
  const [botStatus, setBotStatus] = useState({ running: false });
  const [accounts, setAccounts] = useState([]);
  const [connections, setConnections] = useState({ binance: false, oanda: false });
  const [coinUniverse, setCoinUniverse] = useState(isForex ? FOREX_FALLBACK : POPULAR_COINS);

  // Strategy bot settings
  const [sId, setSId] = useState('');
  const [sCoins, setSCoins] = useState([]);
  const [sCoinQuery, setSCoinQuery] = useState('');
  const [sCoinOpen, setSCoinOpen] = useState(false);
  const [sAccountId, setSAccountId] = useState('');
  const [sScan, setSScan] = useState('30s');
  const [sMaxTrades, setSMaxTrades] = useState('3');
  const [sMaxPositions, setSMaxPositions] = useState('1');
  const [sDailyDd, setSDailyDd] = useState('50');
  const [sMaxDd, setSMaxDd] = useState('0');
  const sCoinBoxRef = useRef(null);
  const sCoinInputRef = useRef(null);

  // DCA bot settings
  const [dca, setDca] = useState({
    name: '', symbol: isForex ? 'EUR_USD' : 'BTCUSDT', venue: isForex ? 'oanda' : 'binance', direction: 'long',
    baseOrderSize: 100, safetyOrderSize: 50, safetyOrderSizeScale: 1.5, maxSafetyOrders: 5,
    priceDeviationPct: 1.5, priceDeviationScale: 1.2, takeProfitPct: 1.5, stopLossPct: 0,
    cooldownAfterCloseMinutes: 15, leverage: 1, netTakeProfit: true, allowUnderfunded: false,
    entryTrigger: 'immediate', entryTimeframe: '15m', entryConditions: [],
  });
  const [dcaAccountId, setDcaAccountId] = useState('');
  const [dcaPrice, setDcaPrice] = useState(0);
  const [dcaPriceLoading, setDcaPriceLoading] = useState(false);
  const [dcaPriceAt, setDcaPriceAt] = useState(0);
  const [dcaPriceManual, setDcaPriceManual] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const dcaPriceTouchedRef = useRef(false);
  const dcaLastSymRef = useRef('');
  const dcaLastVenueRef = useRef('');
  const [customIndicators, setCustomIndicators] = useState([]);
  const [editingCond, setEditingCond] = useState(null); // { index: number|null, id?, type, params }
  const [condError, setCondError] = useState('');

  // Grid bot settings
  const [grid, setGrid] = useState({
    name: '', symbol: 'BTCUSDT', venue: 'binance', direction: 'neutral',
    lowerPrice: '', upperPrice: '', gridCount: 20, investmentAmount: 500,
    gridMode: 'arithmetic', leverage: 1, trailingUp: false, trailingDown: false,
  });
  const [gridAccountId, setGridAccountId] = useState('');
  const [gridPrice, setGridPrice] = useState(0);
  const [gridCandles, setGridCandles] = useState([]);
  const [suggestBusy, setSuggestBusy] = useState(false);
  const [suggestNote, setSuggestNote] = useState('');

  // ── lifecycle: scroll lock, focus, Escape ───────────────────────────────
  useEffect(() => {
    aliveRef.current = true;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      aliveRef.current = false;
      document.body.style.overflow = prevOverflow;
      if (toastlessTimer.current) clearTimeout(toastlessTimer.current);
    };
  }, []);
  useEffect(() => { dialogRef.current?.focus(); }, []);
  // Grid bots open the dedicated Altrady-style setup page (Select market → Configure → Review).
  useEffect(() => { if (botType === 'grid' && onGrid) onGrid(); }, [botType, onGrid]);
  useEffect(() => {
    function onKey(e) {
      if (e.key !== 'Escape' || busy) return;
      if (sCoinOpen) { setSCoinOpen(false); return; }
      onClose?.();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onClose, sCoinOpen]);
  useEffect(() => { if (bodyRef.current) bodyRef.current.scrollTop = 0; }, [step, botType]);
  useEffect(() => {
    if (!sCoinOpen) return undefined;
    function onDoc(e) { if (sCoinBoxRef.current && !sCoinBoxRef.current.contains(e.target)) setSCoinOpen(false); }
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [sCoinOpen]);

  // ── load strategies, accounts, status ───────────────────────────────────
  const applyStrategyToForm = useCallback((strategy, accs) => {
    if (!strategy) return;
    setSScan(formatScanInterval(strategy.scanInterval || 30));
    setSMaxTrades(String(strategy.maxTradesPerDay ?? 3));
    setSDailyDd(String(strategy.dailyDrawdownLimit ?? 50));
    setSMaxDd(String(strategy.maxDrawdownLimit ?? 0));
    setSMaxPositions(String(strategy.maxConcurrentPositions ?? 1));
    setSCoins(Array.isArray(strategy.coins) ? [...strategy.coins] : []);
    setSAccountId(strategyAccountId(strategy, accs) || ALERT_ONLY_ID);
    setSCoinQuery('');
    setSCoinOpen(false);
  }, []);

  const loadData = useCallback(async () => {
    setDataLoading(true);
    setDataError('');
    try {
      const [sRes, stRes, bRes, oRes, dRes] = await Promise.allSettled([
        api.get('/api/strategy'),
        api.get('/api/strategy/bot/status'),
        api.get('/api/binance-store'),
        api.get('/api/oanda-store'),
        api.get('/api/demo-store'),
      ]);
      if (!aliveRef.current) return;
      const all = sRes.status === 'fulfilled' ? (sRes.value?.strategies || []) : [];
      const list = all.filter((s) => (s.assetClass === 'forex') === isForex);
      const binance = bRes.status === 'fulfilled' ? bRes.value : null;
      const oanda = oRes.status === 'fulfilled' ? oRes.value : null;
      const demo = dRes.status === 'fulfilled' ? dRes.value : null;
      // BOT-48: keep every connected account; each flow filters by its own
      // venue (strategy mode / DCA venue) so a cross-venue account is never offered.
      const accs = buildAccounts(binance, oanda, demo);
      const st = stRes.status === 'fulfilled' ? (stRes.value || { running: false }) : { running: false };
      setStrategies(list);
      setBotStatus(st);
      setAccounts(accs);
      setConnections({ binance: Boolean(binance?.connected), oanda: Boolean(oanda?.connected), demo: Boolean(demo?.connected) });
      const runningId = st?.running && st?.strategyId ? String(st.strategyId) : '';
      const preferred = list.find((s) => String(s._id) !== runningId) || list[0] || null;
      setSId(preferred ? String(preferred._id) : '');
      if (preferred) applyStrategyToForm(preferred, accs);
      if (sRes.status === 'rejected') setDataError('Could not load your saved strategies. Check your connection and try again.');
    } catch (e) {
      if (aliveRef.current) setDataError(e.message || 'Could not load your saved strategies.');
    } finally {
      if (aliveRef.current) setDataLoading(false);
    }
  }, [applyStrategyToForm, isForex]);

  useEffect(() => { loadData(); }, [loadData]);

  // The user's own Indicator Builder indicators are also selectable as entry conditions.
  useEffect(() => {
    let cancelled = false;
    api.get('/api/indicators').then((d) => {
      if (cancelled) return;
      setCustomIndicators(Array.isArray(d?.indicators) ? d.indicators : []);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // Coin universe (crypto: Binance perpetuals, forex: OANDA instruments)
  useEffect(() => {
    let cancelled = false;
    if (isForex) {
      api.get('/api/instruments?assetClass=forex').then((d) => {
        if (cancelled) return;
        const list = (d?.instruments || []).map((i) => i.symbol).filter(Boolean);
        if (list.length) setCoinUniverse(list);
      }).catch(() => {});
      return () => { cancelled = true; };
    }
    fetch('https://fapi.binance.com/fapi/v1/exchangeInfo')
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (cancelled || !data?.symbols) return;
        const live = data.symbols
          .filter((item) => item.status === 'TRADING' && item.contractType === 'PERPETUAL' && item.quoteAsset === 'USDT')
          .map((item) => item.symbol);
        if (live.length) setCoinUniverse([...new Set([...POPULAR_COINS, ...live])].sort((a, b) => a.localeCompare(b)));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [isForex]);

  // DCA preview price (live for Binance futures or OANDA forex symbols, auto-filled)
  useEffect(() => {
    if (botType !== 'dca') return undefined;
    let alive = true;
    const sym = String(dca.symbol || '').trim().toUpperCase();
    if (dcaLastSymRef.current !== sym || dcaLastVenueRef.current !== dca.venue) { dcaLastSymRef.current = sym; dcaLastVenueRef.current = dca.venue; dcaPriceTouchedRef.current = false; setDcaPriceManual(false); setDcaPriceAt(0); }
    if (!sym) { setDcaPrice(0); return undefined; }
    // DCA-25: refresh the preview price every 10s and timestamp it so a
    // stale/manual price is visible instead of silently powering the preview.
    const load = async () => {
      setDcaPriceLoading(true);
      try {
        let p = 0;
        if (dca.venue === 'oanda') {
          if (!/^[A-Z]{3}_[A-Z]{3}$/.test(sym)) { if (alive) setDcaPrice(0); return; }
          const d = await api.get(`/api/market/tickers?symbols=${encodeURIComponent(sym)}`);
          p = n(d?.tickers?.[0]?.price);
        } else if (dca.venue === 'binance') {
          p = await fetchTickerPrice(sym);
        } else { if (alive) setDcaPrice(0); return; }
        if (alive && p > 0 && !dcaPriceTouchedRef.current) { setDcaPrice(p); setDcaPriceAt(Date.now()); }
      } catch { /* staleness label covers failures */ }
      if (alive) setDcaPriceLoading(false);
    };
    load();
    const id = setInterval(load, 10000);
    const tickId = setInterval(() => setNowMs(Date.now()), 5000);
    return () => { alive = false; clearInterval(id); clearInterval(tickId); };
  }, [dca.symbol, dca.venue, botType]);

  // Grid preview price + recent candles
  useEffect(() => {
    if (botType !== 'grid') return undefined;
    let alive = true;
    const sym = String(grid.symbol || '').trim().toUpperCase();
    if (grid.venue !== 'binance' || !sym) return undefined;
    (async () => {
      const [p, k] = await Promise.all([fetchTickerPrice(sym), fetchRecentKlines(sym)]);
      if (!alive) return;
      if (p > 0) setGridPrice(p);
      if (k.length) setGridCandles(k);
    })();
    return () => { alive = false; };
  }, [grid.symbol, grid.venue, botType]);
  useEffect(() => {
    if (botType !== 'grid') return;
    if (!(gridPrice > 0) || n(grid.lowerPrice) > 0 || n(grid.upperPrice) > 0) return;
    setGrid((p) => ({ ...p, lowerPrice: Number((gridPrice * 0.93).toPrecision(8)), upperPrice: Number((gridPrice * 1.07).toPrecision(8)) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gridPrice, botType]);

  // ── derived: strategy ───────────────────────────────────────────────────
  const selectedStrategy = useMemo(() => strategies.find((s) => String(s._id) === sId) || null, [strategies, sId]);
  const runningId = botStatus?.running && botStatus?.strategyId ? String(botStatus.strategyId) : '';
  const runningStrategyObj = strategies.find((s) => String(s._id) === runningId) || null;
  const selectedIsRunning = Boolean(botStatus?.running) && Boolean(sId) && (runningId ? runningId === sId : Boolean(selectedStrategy?.isActive));
  const otherBotRunning = Boolean(botStatus?.running) && !selectedIsRunning;
  const strategyAccounts = strategyAccountOptions(accounts, isForex);
  const selectedAccount = strategyAccounts.find((a) => a.id === sAccountId && a.kind !== 'alert') || null;
  const strategyAlertOnly = !selectedAccount;
  const coinSuggestions = useMemo(() => {
    const selected = new Set(sCoins);
    const q = normalizeCoinInput(sCoinQuery, isForex);
    const pool = coinUniverse.filter((c) => !selected.has(c));
    if (!q) return pool.slice(0, 8);
    if (isForex) {
      const qCompact = q.replace(/_/g, '');
      return pool.filter((c) => c.replace(/_/g, '').includes(qCompact)).slice(0, 10);
    }
    const baseQ = q.replace(/USDT$/, '');
    const scored = pool.map((symbol) => {
      const base = symbol.replace(/USDT$/, '');
      let rank = 99;
      if (base === baseQ) rank = 0;
      else if (base.startsWith(baseQ)) rank = 1;
      else if (symbol.startsWith(q)) rank = 2;
      else if (base.includes(baseQ)) rank = 3;
      return { symbol, rank };
    }).filter((x) => x.rank < 99).sort((a, b) => a.rank - b.rank || a.symbol.localeCompare(b.symbol));
    return scored.slice(0, 10).map((x) => x.symbol);
  }, [coinUniverse, sCoins, sCoinQuery, isForex]);

  function addCoin(symbol) {
    const coin = String(symbol || '').trim().toUpperCase();
    if (!coin) return;
    const valid = isForex ? isValidForexCoin(coin) : isValidCryptoCoin(coin);
    if (!valid) {
      setFieldErrors((p) => ({ ...p, coins: isForex ? `"${coin}" is not an OANDA pair. Use symbols like EUR_USD.` : `"${coin}" is not a USDT pair. Use symbols like BTCUSDT.` }));
      return;
    }
    setSCoins((prev) => (prev.includes(coin) ? prev : [...prev, coin]));
    setSCoinQuery('');
    setFieldErrors((p) => ({ ...p, coins: '' }));
    setSCoinOpen(true);
    requestAnimationFrame(() => sCoinInputRef.current?.focus());
  }
  function removeCoin(symbol) { setSCoins((prev) => prev.filter((c) => c !== symbol)); }
  function onCoinKeyDown(event) {
    if (event.key === 'Enter') {
      event.preventDefault();
      const typed = normalizeCoinInput(sCoinQuery, isForex);
      const valid = typed && (isForex ? isValidForexCoin(typed) : isValidCryptoCoin(typed));
      if (valid) { addCoin(typed); return; }
      if (coinSuggestions[0]) { addCoin(coinSuggestions[0]); return; }
      if (typed) addCoin(typed);
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      setSCoinOpen(false);
    } else if (event.key === 'Backspace' && !sCoinQuery && sCoins.length) {
      setSCoins((prev) => prev.slice(0, -1));
    }
  }
  function chooseStrategy(strategy) {
    setSId(String(strategy._id));
    applyStrategyToForm(strategy, accounts);
    setError('');
    setFieldErrors({});
  }

  // ── derived: DCA / Grid previews ────────────────────────────────────────
  const dcaPrev = useMemo(() => dcaPreview(dca, dcaPrice), [dca, dcaPrice]);
  const dcaCapitalMultiple = n(dca.baseOrderSize) > 0 ? dcaPrev.totalCapital / n(dca.baseOrderSize) : 0;
  // BOT-49: explicit DCA account picker, paper-first default. Live is only
  // ever chosen deliberately; a stale/cross-venue pick falls back to paper.
  const dcaAccounts = accountsForVenue(accounts, dca.venue);
  const dcaExecAccount = resolveDcaAccount(accounts, dca.venue, dcaAccountId);
  const gridPrev = useMemo(() => gridPreviewCalc(grid, gridPrice), [grid, gridPrice]);
  const gridVenueConnected = grid.venue === 'oanda' ? connections.oanda : connections.binance;
  // BOT-61: even the fallback wizard grid path carries an explicit,
  // venue-matched, paper-first execution account — never a live default.
  const gridAccounts = accountsForVenue(accounts, grid.venue);
  const gridExecAccount = resolveDcaAccount(accounts, grid.venue, gridAccountId);
  const gridRangeInvalid = !(n(grid.lowerPrice) > 0) || !(n(grid.upperPrice) > n(grid.lowerPrice));
  const gridOutOfRange = !gridRangeInvalid && gridPrice > 0 && !gridPrev.inRange;

  const setDcaField = (key) => (event) => setDca((p) => ({ ...p, [key]: event.target.value }));
  const changeDcaVenue = (venue) => {
    const v = venue === 'oanda' ? 'oanda' : 'binance';
    dcaPriceTouchedRef.current = false; dcaLastSymRef.current = '';
    setDcaPrice(0); setError(''); setDcaAccountId('');
    setDca((p) => ({ ...p, venue: v, symbol: v === 'oanda' ? 'EUR_USD' : 'BTCUSDT' }));
  };
  const setGridField = (key) => (event) => {
    if (key === 'venue') setGridAccountId('');
    setGrid((p) => ({ ...p, [key]: event.target.type === 'checkbox' ? event.target.checked : event.target.value }));
  };

  // ── DCA entry trigger: indicator catalog + inline condition editor ──────
  const customConditionDefs = useMemo(() => customIndicators.map(customConditionDef), [customIndicators]);
  const indicatorDefMap = useMemo(() => {
    const map = {};
    for (const def of [...BUILTIN_CONDITION_DEFS, ...customConditionDefs]) map[def.type] = def;
    return map;
  }, [customConditionDefs]);
  const entryConditions = Array.isArray(dca.entryConditions) ? dca.entryConditions : [];
  const editingDef = editingCond ? indicatorDefMap[editingCond.type] || null : null;
  const editingCanSave = Boolean(editingDef);

  function startAddCondition() {
    const first = BUILTIN_CONDITION_DEFS.find((d) => d.type === 'RSI') || BUILTIN_CONDITION_DEFS[0] || customConditionDefs[0];
    if (!first) return;
    setEditingCond({ index: null, type: first.type, params: cloneParams(first) });
    setCondError('');
    setFieldErrors((p) => ({ ...p, trigger: '' }));
  }
  function startEditCondition(index) {
    const cond = entryConditions[index];
    if (!cond) return;
    const def = indicatorDefMap[cond.type];
    setEditingCond({ index, id: cond.id, type: cond.type, params: { ...cloneParams(def || { defaults: {} }), ...(cond.params || {}) } });
    setCondError('');
    setFieldErrors((p) => ({ ...p, trigger: '' }));
  }
  function changeEditingIndicator(type) {
    const def = indicatorDefMap[type];
    if (!def) return;
    setEditingCond((prev) => ({ ...(prev || {}), type, params: cloneParams(def) }));
    setCondError('');
  }
  function changeEditingParam(key, rawValue, param) {
    setEditingCond((prev) => (prev ? { ...prev, params: { ...prev.params, [key]: rawValue } } : prev));
    setCondError('');
  }
  function cancelEditingCondition() { setEditingCond(null); setCondError(''); }
  function removeCondition(index) {
    setDca((p) => ({ ...p, entryConditions: (p.entryConditions || []).filter((_, i) => i !== index) }));
    if (editingCond && editingCond.index === index) cancelEditingCondition();
    setFieldErrors((p) => ({ ...p, trigger: '' }));
  }
  function saveEditingCondition() {
    if (!editingCond || !editingDef) return;
    const def = editingDef;
    const clean = { ...(def.defaults || {}) };
    for (const param of def.params || []) {
      const raw = editingCond.params?.[param.key];
      if (param.type === 'number') {
        const text = String(raw ?? '').trim();
        const value = Number(text);
        if (!text || !Number.isFinite(value)) { setCondError(`${param.label} must be a number.`); return; }
        if (param.min != null && value < param.min) { setCondError(`${param.label} must be at least ${param.min}.`); return; }
        if (param.max != null && value > param.max) { setCondError(`${param.label} must be at most ${param.max}.`); return; }
        clean[param.key] = value;
      } else if (param.type === 'select') {
        const allowed = (param.options || []).map((o) => (o && typeof o === 'object' ? o.value : o));
        const value = allowed.includes(raw) ? raw : (def.defaults?.[param.key] ?? allowed[0]);
        clean[param.key] = value;
      } else {
        clean[param.key] = String(raw ?? '');
      }
    }
    const entry = {
      id: editingCond.id || `cond_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      type: editingCond.type,
      params: clean,
      label: def.label,
      summary: friendlyConditionSummary(def, clean),
    };
    setDca((p) => {
      const list = [...(p.entryConditions || [])];
      if (editingCond.index == null) list.push(entry); else list[editingCond.index] = entry;
      return { ...p, entryTrigger: 'indicator', entryConditions: list };
    });
    setEditingCond(null);
    setCondError('');
    setFieldErrors((p) => ({ ...p, trigger: '' }));
  }
  const triggerSummaryText = dca.entryTrigger === 'indicator'
    ? entryConditions.map((c) => c.summary || c.label || c.type).join(' AND ')
    : 'Immediate';

  async function suggestGridRange() {
    if (suggestBusy) return;
    setSuggestBusy(true); setSuggestNote(''); setError('');
    try {
      const res = await api.post('/api/grid/suggest-range', { symbol: String(grid.symbol || '').trim().toUpperCase(), days: 30 });
      setGrid((p) => ({ ...p, lowerPrice: res.lowerPrice, upperPrice: res.upperPrice }));
      setSuggestNote(`30-day low ${fmtPx(res.low)} · high ${fmtPx(res.high)} — padded range applied.`);
      setFieldErrors((p) => ({ ...p, range: '' }));
    } catch (e) {
      setError(e.message || 'Could not fetch the 30-day range.');
    } finally { setSuggestBusy(false); }
  }

  // ── steps & navigation ──────────────────────────────────────────────────
  const steps = botType === 'strategy' ? STRATEGY_STEPS : botType === 'dca' ? DCA_STEPS : botType === 'grid' ? GRID_STEPS : [];
  const currentStep = steps[step] || null;
  const isLastStep = Boolean(botType) && step === steps.length - 1;
  const typeMeta = botType ? TYPE_META[botType] : null;

  // BOT-61: validation is per-step for navigation and re-run for ALL steps
  // at deploy, so tampered/stale step state cannot deploy an invalid bot.
  function validateStep(stepId) {
    const errs = {};
    if (botType === 'strategy') {
      if (!stepId) return errs;
      if (stepId === 'strategy') {
        if (!selectedStrategy) errs.strategy = 'Choose a strategy to continue.';
      } else if (stepId === 'account') {
        const invalid = sCoins.find((c) => !(isForex ? isValidForexCoin(c) : isValidCryptoCoin(c)));
        if (invalid) errs.coins = isForex ? `"${invalid}" is not an OANDA pair.` : `"${invalid}" is not a USDT pair.`;
      } else if (stepId === 'limits') {
        const scan = parseScanInterval(sScan);
        const maxTrades = parseIntegerField(sMaxTrades, 1, 100, 'Max trades per day');
        const maxPositions = parseIntegerField(sMaxPositions, 1, 20, 'Max concurrent positions');
        const dailyDd = parseMoneyField(sDailyDd, 'Max daily drawdown');
        const maxDd = parseMoneyField(sMaxDd, 'Max drawdown');
        if (scan.error) errs.scan = scan.error;
        if (maxTrades.error) errs.maxTrades = maxTrades.error;
        if (maxPositions.error) errs.maxPositions = maxPositions.error;
        if (dailyDd.error) errs.dailyDd = dailyDd.error;
        if (maxDd.error) errs.maxDd = maxDd.error;
      }
    } else if (botType === 'dca') {
      if (!stepId) return errs;
      const sym = String(dca.symbol || '').trim().toUpperCase();
      if (stepId === 'basics') {
        if (!sym) errs.symbol = 'Enter a symbol, e.g. BTCUSDT.';
        else if (dca.venue === 'oanda' && !isValidForexCoin(sym)) errs.symbol = 'OANDA symbols look like EUR_USD.';
        else if (dca.venue === 'oanda' && !/_USD$/.test(sym)) errs.symbol = 'OANDA bots support USD-quoted pairs like EUR_USD, GBP_USD or XAU_USD.';
        else if (dca.venue !== 'oanda' && !isValidCryptoCoin(sym)) errs.symbol = 'Use a USDT pair like BTCUSDT.';
      } else if (stepId === 'trigger') {
        if (dca.entryTrigger === 'indicator') {
          if (editingCond) errs.trigger = 'Finish editing the condition (press Done) or cancel it before continuing.';
          else if (!(dca.entryConditions || []).length) errs.trigger = 'Add at least one indicator condition, or choose Immediate.';
        }
      } else if (stepId === 'base' || stepId === 'safety' || stepId === 'exit') {
        Object.assign(errs, validateDcaConfig(dca));
      }
    } else if (botType === 'grid') {
      if (!stepId) return errs;
      const sym = String(grid.symbol || '').trim().toUpperCase();
      if (stepId === 'basics') {
        if (!sym) errs.symbol = 'Enter a symbol, e.g. BTCUSDT.';
        else if (grid.venue === 'oanda' && !isValidForexCoin(sym)) errs.symbol = 'OANDA symbols look like EUR_USD.';
        else if (grid.venue !== 'oanda' && !isValidCryptoCoin(sym)) errs.symbol = 'Use a USDT pair like BTCUSDT.';
      } else if (stepId === 'range' || stepId === 'capital') {
        Object.assign(errs, validateGridConfig(grid));
        if (stepId === 'range' && !errs.lowerPrice && !errs.upperPrice && gridOutOfRange) {
          errs.range = `Current price ${fmtPx(gridPrice)} is outside ${fmtPx(grid.lowerPrice)} – ${fmtPx(grid.upperPrice)}. Widen the range or use the 30-day suggestion.`;
        }
      }
    }
    return errs;
  }

  function validateCurrentStep() {
    const errs = validateStep(currentStep?.id);
    setFieldErrors(errs);
    return Object.keys(errs).length === 0;
  }

  function validateAllSteps() {
    const errs = {};
    for (const st of steps) Object.assign(errs, validateStep(st.id));
    if (botType === 'dca' && !dcaExecAccount) errs.account = 'Choose an execution account (Scanr Demo paper or live) before deploying.';
    if (botType === 'grid' && !gridExecAccount) errs.account = 'Choose an execution account (Scanr Demo paper or live) before deploying.';
    setFieldErrors(errs);
    return errs;
  }

  async function handleDeploy() {
    if (busy) return;
    // BOT-61: re-validate every step at deploy, not just the current one.
    const deployErrs = validateAllSteps();
    if (Object.keys(deployErrs).length) {
      setError(`Please fix: ${Object.values(deployErrs)[0]}`);
      return;
    }
    setBusy(true);
    setError('');
    let gridIntentFp = '';
    try {
      if (botType === 'strategy') {
        if (!selectedStrategy) throw new Error('Choose a strategy first.');
        const scan = parseScanInterval(sScan);
        const maxTrades = parseIntegerField(sMaxTrades, 1, 100, 'Max trades per day');
        const maxPositions = parseIntegerField(sMaxPositions, 1, 20, 'Max concurrent positions');
        const dailyDd = parseMoneyField(sDailyDd, 'Max daily drawdown');
        const maxDd = parseMoneyField(sMaxDd, 'Max drawdown');
        const payload = {
          coins: sCoins,
          scanInterval: scan.seconds,
          maxTradesPerDay: maxTrades.value,
          dailyDrawdownLimit: dailyDd.value,
          maxDrawdownLimit: maxDd.value,
          maxConcurrentPositions: maxPositions.value,
        };
        // BOT-48: always send the execution account explicitly — including
        // alert-only, which must not fall back to a connected live account.
        payload.exchange = isForex ? 'oanda' : 'binance';
        payload.exchangeAccount = selectedAccount ? selectedAccount.id : ALERT_ONLY_ID;
        const updated = await api.put(`/api/strategy/${selectedStrategy._id}`, payload);
        if (updated && updated.ok === false) throw new Error(updated.error || 'Could not save the bot settings');
        const result = await api.post(`/api/strategy/${selectedStrategy._id}/activate`);
        if (result && result.ok === false) throw new Error(result.error || 'Could not start the bot');
        onDeployed?.('strategy', String(selectedStrategy._id));
      } else if (botType === 'dca') {
        const payload = {
          ...dca,
          symbol: String(dca.symbol || '').trim().toUpperCase(),
          baseOrderSize: n(dca.baseOrderSize), safetyOrderSize: n(dca.safetyOrderSize), safetyOrderSizeScale: n(dca.safetyOrderSizeScale),
          maxSafetyOrders: Math.round(n(dca.maxSafetyOrders)), priceDeviationPct: n(dca.priceDeviationPct), priceDeviationScale: n(dca.priceDeviationScale),
          takeProfitPct: n(dca.takeProfitPct), stopLossPct: n(dca.stopLossPct), cooldownAfterCloseMinutes: Math.round(n(dca.cooldownAfterCloseMinutes)),
          leverage: dca.venue === 'oanda' ? 1 : Math.max(1, Math.round(n(dca.leverage) || 1)), maxActiveDeals: 1,
          netTakeProfit: dca.netTakeProfit !== false, allowUnderfunded: dca.allowUnderfunded === true,
          exchangeAccount: dcaExecAccount ? dcaExecAccount.id : (() => { throw new Error('Choose an execution account (Scanr Demo paper or live) before deploying.'); })(),
        };
        const res = await api.post('/api/dca', payload);
        if (res && res.ok === false) throw new Error(res.error || 'Could not deploy the DCA bot.');
        onDeployed?.('dca', res?.bot?._id ? String(res.bot._id) : '', deployOutcomeMessage(res, payload.exchangeAccount));
      } else if (botType === 'grid') {
        const payload = {
          ...grid,
          direction: grid.direction === 'short' ? 'short' : 'long',
          symbol: String(grid.symbol || '').trim().toUpperCase(),
          lowerPrice: n(grid.lowerPrice), upperPrice: n(grid.upperPrice), gridCount: Math.round(n(grid.gridCount)),
          investmentAmount: n(grid.investmentAmount), leverage: Math.max(1, Math.round(n(grid.leverage) || 1)),
          trailingUp: !!grid.trailingUp, trailingDown: !!grid.trailingDown,
          exchangeAccount: gridExecAccount ? gridExecAccount.id : (() => { throw new Error('Choose an execution account (Scanr Demo paper or live) before deploying.'); })(),
        };
        gridIntentFp = intentFingerprint(payload);
        payload.idempotencyKey = getOrCreateIntentKey('grid-create', gridIntentFp);
        const res = await api.post('/api/grid', payload);
        clearIntentKey('grid-create', gridIntentFp);
        if (res && res.ok === false) throw new Error(res.error || 'Could not deploy the grid bot.');
        onDeployed?.('grid', res?.bot?._id ? String(res.bot._id) : '');
      }
    } catch (e) {
      if (gridIntentFp && !isUnknownOutcome(e)) clearIntentKey('grid-create', gridIntentFp);
      if (aliveRef.current) setError(e.message || 'Could not deploy the bot.');
    } finally {
      // BOT-61: busy always resets — a failed (or successful) deploy must
      // never leave the button stuck on "Deploying…".
      if (aliveRef.current) setBusy(false);
    }
  }

  function goNext() {
    if (busy) return;
    setError('');
    if (!botType) {
      if (!selectedType) return;
      setBotType(selectedType);
      setStep(0);
      setFieldErrors({});
      return;
    }
    if (isLastStep) { handleDeploy(); return; }
    if (!validateCurrentStep()) return;
    setStep((s) => Math.min(steps.length - 1, s + 1));
  }

  function goBack() {
    if (busy) return;
    setError('');
    setFieldErrors({});
    if (step === 0) { setBotType(null); setSelectedType(null); setStep(0); return; }
    setStep((s) => Math.max(0, s - 1));
  }

  const deployLabel = botType === 'strategy'
    ? (selectedIsRunning ? 'Save & restart bot' : strategyAlertOnly ? 'Deploy alert-only bot' : selectedAccount?.kind === 'live' ? 'Deploy LIVE strategy bot' : 'Deploy paper strategy bot')
    : botType === 'dca' ? (dcaExecAccount?.kind === 'live' ? 'Deploy LIVE DCA bot' : 'Deploy paper DCA bot') : botType === 'grid' ? (gridExecAccount?.kind === 'live' ? 'Deploy LIVE Grid bot' : 'Deploy paper Grid bot') : 'Deploy bot';

  const footerPrimaryLabel = !botType ? 'Next' : isLastStep ? deployLabel : 'Next';
  const primaryDisabled = busy || (!botType && !selectedType);

  // ── helper: strategy step content ───────────────────────────────────────
  const stepTitle = (title, text) => (
    <div className="dw-step-intro">
      <h3 className="dw-step-title">{title}</h3>
      {text && <p>{text}</p>}
    </div>
  );

  const renderTypeChooser = () => (
    <>
      <div className="dw-step-intro">
        <h3 className="dw-step-title">What do you want to automate?</h3>
        <p>Pick a bot type. You&apos;ll set it up in a few short steps — Next to continue, Back to change your mind.</p>
      </div>
      <div className="dw-types" role="radiogroup" aria-label="Bot type">
        {BOT_TYPES.map((type) => {
          const active = selectedType === type.id;
          return (
            <button
              key={type.id}
              type="button"
              role="radio"
              aria-checked={active}
              className={`dw-type${active ? ' is-selected' : ''}`}
              onClick={() => { setSelectedType(type.id); setError(''); }}
              onDoubleClick={() => { setSelectedType(type.id); setBotType(type.id); setStep(0); setError(''); }}
            >
              <span className={`dw-type-icon kind-${type.id}`}><i className={`fa-solid ${type.icon}`} /></span>
              <span className="dw-type-copy">
                <strong>{type.name}</strong>
                <span className="dw-type-blurb">{type.blurb}</span>
                <span className="dw-type-tags">
                  {type.tags.map((tag) => <span key={tag} className="dw-tag">{tag}</span>)}
                </span>
              </span>
              <span className={`dw-type-check${active ? ' is-on' : ''}`} aria-hidden="true">
                <i className="fa-solid fa-check" />
              </span>
            </button>
          );
        })}
      </div>
    </>
  );

  const renderStrategyStep = () => {
    if (!currentStep) return null;
    if (currentStep.id === 'strategy') {
      return (
        <>
          {stepTitle('Which strategy should this bot run?', 'The bot executes your saved rules — entries, exits, stop-loss and take-profit. You can change the rules later in Strategy Builder.')}
          {dataLoading ? (
            <div className="dw-loading" role="status"><i className="fa-solid fa-circle-notch fa-spin" /> Loading your strategies…</div>
          ) : dataError && !strategies.length ? (
            <div className="dw-warn" role="alert">
              <i className="fa-solid fa-triangle-exclamation" />
              <span>{dataError} <button type="button" className="dw-inline-link" onClick={loadData}>Try again</button></span>
            </div>
          ) : strategies.length === 0 ? (
            <div className="dw-empty">
              <i className="fa-solid fa-diagram-project" />
              <strong>No saved strategies yet</strong>
              <p>Build a strategy first — then come back here and deploy it as a bot.</p>
              <div className="dw-empty-actions">
                <button type="button" className="dw-btn primary" onClick={() => { onClose?.(); navigate('/strategy'); }}>Open Strategy Builder</button>
                <button type="button" className="dw-btn" onClick={() => { onClose?.(); navigate('/copilot'); }}>Build with Copilot</button>
              </div>
            </div>
          ) : (
            <>
              <div className="dw-list" role="radiogroup" aria-label="Saved strategies">
                {strategies.map((strategy) => {
                  const active = String(strategy._id) === sId;
                  const live = runningId ? runningId === String(strategy._id) : Boolean(strategy.isActive) && Boolean(botStatus?.running);
                  return (
                    <button
                      key={strategy._id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={`dw-option${active ? ' is-selected' : ''}`}
                      onClick={() => chooseStrategy(strategy)}
                      onDoubleClick={() => { chooseStrategy(strategy); }}
                    >
                      <span className="dw-radio" aria-hidden="true"><i className="fa-solid fa-check" /></span>
                      <span className="dw-option-icon"><i className="fa-solid fa-diagram-project" /></span>
                      <span className="dw-option-copy">
                        <strong>{strategy.name || 'Untitled strategy'}</strong>
                        <small>{pairText(strategy.coins, isForex)} · {String(strategy.timeframe || '5m').toUpperCase()} · Max {strategy.maxTradesPerDay ?? 3} trades/day</small>
                      </span>
                      {live && <span className="dw-tag is-live"><i /> Running</span>}
                    </button>
                  );
                })}
              </div>
              {otherBotRunning && (
                <div className="dw-warn">
                  <i className="fa-solid fa-triangle-exclamation" />
                  <span>Another strategy bot is running{botStatus?.strategyId && runningStrategyObj ? ` (${runningStrategyObj.name})` : ''}. Deploying this one will stop it — Scanr runs one strategy bot at a time.</span>
                </div>
              )}
              {selectedIsRunning && (
                <div className="dw-info">
                  <i className="fa-solid fa-circle-info" />
                  <span>This strategy is already running. Continuing saves any changes and restarts the bot; open positions stay on the exchange.</span>
                </div>
              )}
            </>
          )}
        </>
      );
    }
    if (currentStep.id === 'account') {
      return (
        <>
          {stepTitle('Where should it trade, and on what?', 'Choose the account the bot places orders on and the pairs it should watch.')}
          <div className="dw-block">
            <div className="dw-label">Execution account</div>
            {strategyAccounts.length > 0 ? (
              <div className="dw-options-grid" role="radiogroup" aria-label="Execution account">
                {strategyAccounts.map((account) => {
                  const active = sAccountId === account.id;
                  return (
                    <button
                      key={account.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={`dw-account${active ? ' is-selected' : ''}`}
                      onClick={() => { setSAccountId(account.id); setError(''); }}
                    >
                      <span className="dw-radio" aria-hidden="true"><i className="fa-solid fa-check" /></span>
                      <span className="dw-account-copy">
                        <strong>{account.label}</strong>
                        <small>{account.hint}</small>
                      </span>
                      {account.kind === 'demo' && <span className="dw-tag">Paper</span>}
                      {account.kind === 'live' && <span className="dw-tag is-live">Live</span>}
                      {account.kind === 'alert' && <span className="dw-tag">No orders</span>}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="dw-warn">
                <i className="fa-solid fa-plug" />
                <span>No live or demo account is connected. You can still continue — the bot will run in alert-only mode and log signals without placing orders. <button type="button" className="dw-inline-link" onClick={() => { onClose?.(); navigate('/settings'); }}>Open Settings</button></span>
              </div>
            )}
          </div>
          <div className="dw-block">
            <label className="dw-label" htmlFor="dwCoinInput">{isForex ? 'Pairs to run on' : 'Coins to run on'}</label>
            <p className="dw-help dw-block-help">Leave empty to use the default {isForex ? 'pair (EUR_USD)' : 'pairs (BTCUSDT and ETHUSDT)'}. Pick from the list or type a symbol and press Enter.</p>
            <div className={`dw-coin-box${fieldErrors.coins ? ' is-invalid' : ''}`} ref={sCoinBoxRef}>
              <div className="dw-coin-field" onClick={() => sCoinInputRef.current?.focus()}>
                {sCoins.map((coin) => (
                  <span key={coin} className="dw-coin-chip">
                    {coin}
                    <button type="button" aria-label={`Remove ${coin}`} onClick={(e) => { e.stopPropagation(); removeCoin(coin); }}>
                      <i className="fa-solid fa-xmark" />
                    </button>
                  </span>
                ))}
                <input
                  id="dwCoinInput"
                  ref={sCoinInputRef}
                  type="text"
                  value={sCoinQuery}
                  onChange={(e) => { setSCoinQuery(e.target.value); setSCoinOpen(true); }}
                  onFocus={() => setSCoinOpen(true)}
                  onKeyDown={onCoinKeyDown}
                  placeholder={sCoins.length ? 'Add another…' : (isForex ? 'Search pairs, e.g. EUR/USD' : 'Search coins, e.g. BTCUSDT')}
                  aria-label={isForex ? 'Search pairs to add' : 'Search coins to add'}
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>
              {sCoinOpen && coinSuggestions.length > 0 && (
                <div className="dw-coin-menu" role="listbox" aria-label="Coin suggestions">
                  {coinSuggestions.map((symbol) => (
                    <button
                      key={symbol}
                      type="button"
                      role="option"
                      aria-selected="false"
                      className="dw-coin-opt"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => addCoin(symbol)}
                    >
                      <span>{isForex ? symbol.replace('_', '/') : symbol}</span>
                      <small>{isForex ? 'OANDA' : 'USDT-M'}</small>
                      <i className="fa-solid fa-plus" />
                    </button>
                  ))}
                </div>
              )}
            </div>
            {fieldErrors.coins ? (
              <small className="dw-err">{fieldErrors.coins}</small>
            ) : (
              <small className="dw-help">{sCoins.length ? `${sCoins.length} pair${sCoins.length === 1 ? '' : 's'} selected` : 'Using the default pairs'}</small>
            )}
          </div>
        </>
      );
    }
    if (currentStep.id === 'limits') {
      return (
        <>
          {stepTitle('How much should it trade, and when should it stop?', 'Defaults are prefilled from your strategy. Adjust only what you need — every limit is optional protection.')}
          <div className="dw-group-title"><i className="fa-solid fa-satellite-dish" /> Scanning &amp; trade limits</div>
          <div className="dw-grid cols-3">
            <label className="dw-field">
              <span className="dw-label">Scan every</span>
              <input type="text" value={sScan} onChange={(e) => { setSScan(e.target.value); setFieldErrors((p) => ({ ...p, scan: '' })); }} onBlur={() => { const parsed = parseScanInterval(sScan); if (!parsed.error) setSScan(formatScanInterval(parsed.seconds)); }} placeholder="30s" spellCheck={false} className={fieldErrors.scan ? 'is-invalid' : ''} aria-invalid={Boolean(fieldErrors.scan)} />
              {fieldErrors.scan ? <small className="dw-err">{fieldErrors.scan}</small> : <small className="dw-help">30s · 1m · 1h · 1d. Entries still wait for the strategy candle to close.</small>}
            </label>
            <label className="dw-field">
              <span className="dw-label">Max trades / day</span>
              <input type="text" inputMode="numeric" value={sMaxTrades} onChange={(e) => { setSMaxTrades(e.target.value); setFieldErrors((p) => ({ ...p, maxTrades: '' })); }} className={fieldErrors.maxTrades ? 'is-invalid' : ''} aria-invalid={Boolean(fieldErrors.maxTrades)} />
              {fieldErrors.maxTrades ? <small className="dw-err">{fieldErrors.maxTrades}</small> : <small className="dw-help">Daily cap on new entries. Whole number 1–100.</small>}
            </label>
            <label className="dw-field">
              <span className="dw-label">Max concurrent positions</span>
              <input type="text" inputMode="numeric" value={sMaxPositions} onChange={(e) => { setSMaxPositions(e.target.value); setFieldErrors((p) => ({ ...p, maxPositions: '' })); }} className={fieldErrors.maxPositions ? 'is-invalid' : ''} aria-invalid={Boolean(fieldErrors.maxPositions)} />
              {fieldErrors.maxPositions ? <small className="dw-err">{fieldErrors.maxPositions}</small> : <small className="dw-help">How many coins it may hold at once. Whole number 1–20.</small>}
            </label>
          </div>
          <div className="dw-group-title"><i className="fa-solid fa-shield-halved" /> Drawdown protection</div>
          <div className="dw-grid">
            <label className="dw-field">
              <span className="dw-label">Max daily drawdown ($)</span>
              <input type="text" inputMode="decimal" value={sDailyDd} onChange={(e) => { setSDailyDd(e.target.value); setFieldErrors((p) => ({ ...p, dailyDd: '' })); }} className={fieldErrors.dailyDd ? 'is-invalid' : ''} aria-invalid={Boolean(fieldErrors.dailyDd)} />
              {fieldErrors.dailyDd ? <small className="dw-err">{fieldErrors.dailyDd}</small> : <small className="dw-help">Pauses the bot for the rest of the day after this much loss. 0 turns it off.</small>}
            </label>
            <label className="dw-field">
              <span className="dw-label">Max drawdown ($)</span>
              <input type="text" inputMode="decimal" value={sMaxDd} onChange={(e) => { setSMaxDd(e.target.value); setFieldErrors((p) => ({ ...p, maxDd: '' })); }} className={fieldErrors.maxDd ? 'is-invalid' : ''} aria-invalid={Boolean(fieldErrors.maxDd)} />
              {fieldErrors.maxDd ? <small className="dw-err">{fieldErrors.maxDd}</small> : <small className="dw-help">Stops the bot after this much closed-trade loss since deployment. 0 turns it off.</small>}
            </label>
          </div>
        </>
      );
    }
    if (currentStep.id === 'review') {
      const scan = parseScanInterval(sScan);
      const dailyDd = parseMoneyField(sDailyDd, 'Max daily drawdown');
      const maxDd = parseMoneyField(sMaxDd, 'Max drawdown');
      return (
        <>
          {stepTitle('Ready to deploy?', 'Review the setup below. Deploy saves these settings to the strategy and starts scanning.')}
          <div className="dw-summary-grid">
            <div><span>Strategy</span><strong>{selectedStrategy?.name || '—'}</strong><small>{selectedStrategy ? `${pairText(selectedStrategy.coins, isForex)} · ${String(selectedStrategy.timeframe || '5m').toUpperCase()}` : ''}</small></div>
            <div><span>Execution mode</span><strong>{executionModeLabel(selectedAccount)}</strong><small>{selectedAccount ? selectedAccount.hint : 'Signals are logged, no orders are placed'}</small></div>
            <div><span>Coins to run on</span><strong>{pairText(sCoins, isForex)}</strong><small>{sCoins.length ? `${sCoins.length} pair${sCoins.length === 1 ? '' : 's'} selected` : `Default pairs ${isForex ? 'EUR_USD' : 'BTCUSDT and ETHUSDT'} will be used`}</small></div>
            <div><span>Scan every</span><strong>{scan.seconds ? formatScanInterval(scan.seconds) : sScan}</strong><small>On {String(selectedStrategy?.timeframe || '5m').toUpperCase()} candles</small></div>
            <div><span>Trade limits</span><strong>Max {sMaxTrades}/day · {sMaxPositions} position{sMaxPositions === '1' ? '' : 's'}</strong><small>Concurrent open positions</small></div>
            <div><span>Drawdown protection</span><strong>{n(dailyDd.value) > 0 ? `$${dailyDd.value} daily` : 'Daily off'} · {n(maxDd.value) > 0 ? `$${maxDd.value} max` : 'max off'}</strong><small>Automatic pause / stop guards</small></div>
          </div>
          {otherBotRunning && (
            <div className="dw-warn">
              <i className="fa-solid fa-triangle-exclamation" />
              <span>Starting this bot stops {runningStrategyObj?.name ? <strong>{runningStrategyObj.name}</strong> : 'the bot that is currently running'}. Open positions stay on the exchange. Only one strategy bot runs at a time.</span>
            </div>
          )}
          {selectedIsRunning && (
            <div className="dw-info">
              <i className="fa-solid fa-rotate" />
              <span>Restarting applies these settings to <strong>{selectedStrategy?.name}</strong>. Open positions stay on the exchange.</span>
            </div>
          )}
          {!selectedAccount && (
            <div className="dw-warn">
              <i className="fa-solid fa-plug" />
              <span>Alert-only mode: no execution account is selected, so the bot will scan and log signals without placing orders.</span>
            </div>
          )}
          {selectedAccount?.kind === 'live' && (
            <div className="dw-warn">
              <i className="fa-solid fa-triangle-exclamation" />
              <span><strong>LIVE trading:</strong> this bot will place real orders with real funds on {selectedAccount.label}. Choose Scanr Demo or Alert only if you are still testing.</span>
            </div>
          )}
          <p className="dw-note"><i className="fa-solid fa-circle-info" /> Strategy rules (entry conditions, stop-loss and take-profit) are managed in Strategy Builder. You can edit them any time from the bot page.</p>
        </>
      );
    }
    return null;
  };

  const renderDcaStep = () => {
    if (!currentStep) return null;
    if (currentStep.id === 'basics') {
      return (
        <>
          {stepTitle('Name and market', 'Tell Scanr what to call this DCA bot and which market it trades.')}
          <div className="dg-form-grid">
            <label className="dg-field"><span>Bot name</span><input value={dca.name} onChange={setDcaField('name')} placeholder={`${String(dca.symbol || '').toUpperCase()} DCA`} /></label>
            <label className="dg-field"><span>Symbol</span><input value={dca.symbol} onChange={(e) => setDca((p) => ({ ...p, symbol: String(e.target.value || '').toUpperCase() }))} placeholder={dca.venue === 'oanda' ? 'EUR_USD' : 'BTCUSDT'} list="dw-dg-symbols" /></label>
            <label className="dg-field"><span>Venue</span><select value={dca.venue} onChange={(e) => changeDcaVenue(e.target.value)}><option value="binance">Binance Futures</option><option value="oanda">OANDA (forex)</option></select></label>
            <div className="dg-field"><span>Direction</span>
              <div className="dg-toggle-row">
                <button type="button" className={`dg-toggle${dca.direction === 'long' ? ' on long' : ''}`} onClick={() => setDca((p) => ({ ...p, direction: 'long' }))}>Long</button>
                <button type="button" className={`dg-toggle${dca.direction === 'short' ? ' on short' : ''}`} onClick={() => setDca((p) => ({ ...p, direction: 'short' }))}>Short</button>
              </div>
            </div>
          </div>
          {fieldErrors.symbol && <div className="dw-err dw-err-block">{fieldErrors.symbol}</div>}
          <div className="dw-block">
            <div className="dw-label">Execution account</div>
            {dcaAccounts.length > 0 ? (
              <div className="dw-options-grid" role="radiogroup" aria-label="DCA execution account">
                {dcaAccounts.map((account) => {
                  const active = dcaExecAccount?.id === account.id;
                  return (
                    <button
                      key={account.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={`dw-account${active ? ' is-selected' : ''}`}
                      onClick={() => { setDcaAccountId(account.id); setError(''); }}
                    >
                      <span className="dw-radio" aria-hidden="true"><i className="fa-solid fa-check" /></span>
                      <span className="dw-account-copy">
                        <strong>{account.label}</strong>
                        <small>{account.hint}</small>
                      </span>
                      {account.kind === 'demo' && <span className="dw-tag">Paper · default</span>}
                      {account.kind === 'live' && <span className="dw-tag is-live">Live</span>}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="dw-warn"><i className="fa-solid fa-plug" /><span>No {dca.venue === 'oanda' ? 'OANDA' : 'Binance'} live account or Scanr Demo account is connected. Connect one in Settings → Integrations before deploying.</span></div>
            )}
          </div>
          {dcaExecAccount?.kind === 'demo' && (
            <div className="dw-info"><i className="fa-solid fa-flask" /><span>Paper trading is selected — this DCA bot will trade on your <strong>Scanr Demo</strong> account with live {dca.venue === 'oanda' ? 'forex' : 'market'} prices. No real funds are used. Pick the live account above only when you deliberately want real orders.</span></div>
          )}
          {dcaExecAccount?.kind === 'live' && (
            <div className="dw-warn"><i className="fa-solid fa-triangle-exclamation" /><span><strong>LIVE trading selected:</strong> this DCA bot will place real orders with real funds on {dcaExecAccount.label}.</span></div>
          )}
          {!dataLoading && !dcaExecAccount && (
            <div className="dw-warn"><i className="fa-solid fa-triangle-exclamation" /><span>No {dca.venue === 'oanda' ? 'OANDA' : 'Binance'} account is connected. Connect one in Settings → Integrations before deploying; you can still finish the preview.</span></div>
          )}
          <p className="dw-note"><i className="fa-solid fa-circle-info" /> Long profits when price rises; short profits when price falls. The bot trades one symbol.</p>
        </>
      );
    }
    if (currentStep.id === 'trigger') {
      const chooseMode = (mode) => {
        setDca((p) => ({ ...p, entryTrigger: mode }));
        setCondError('');
        setFieldErrors((p) => ({ ...p, trigger: '' }));
      };
      return (
        <>
          {stepTitle('When should the bot open a deal?', 'Open as soon as the bot is idle, or wait for your indicator conditions to become true.')}
          <div className="dw-trigger-modes" role="radiogroup" aria-label="Entry trigger">
            <button
              type="button"
              role="radio"
              aria-checked={dca.entryTrigger !== 'indicator'}
              className={`dw-trigger-mode${dca.entryTrigger !== 'indicator' ? ' is-selected' : ''}`}
              onClick={() => chooseMode('immediate')}
            >
              <span className="dw-trigger-mode-icon"><i className="fa-solid fa-bolt" /></span>
              <span className="dw-trigger-mode-copy">
                <strong>Immediate</strong>
                <small>Open the base order as soon as the bot starts (and after every close + cooldown). Classic DCA.</small>
              </span>
              <span className="dw-radio" aria-hidden="true"><i className="fa-solid fa-check" /></span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={dca.entryTrigger === 'indicator'}
              className={`dw-trigger-mode${dca.entryTrigger === 'indicator' ? ' is-selected' : ''}`}
              onClick={() => chooseMode('indicator')}
            >
              <span className="dw-trigger-mode-icon"><i className="fa-solid fa-chart-line" /></span>
              <span className="dw-trigger-mode-copy">
                <strong>Indicator</strong>
                <small>Wait until your indicator conditions become true, then open the deal.</small>
              </span>
              <span className="dw-radio" aria-hidden="true"><i className="fa-solid fa-check" /></span>
            </button>
          </div>

          {dca.entryTrigger === 'indicator' && (
            <>
              <div className="dw-cond-builder">
                <div className="dw-cond-top">
                  <div className="dw-field">
                    <span className="dw-label">Side</span>
                    <div className="dg-toggle-row dw-cond-side" role="group" aria-label="Side">
                      <button type="button" className={`dg-toggle${dca.direction === 'long' ? ' on long' : ''}`} aria-pressed={dca.direction === 'long'} onClick={() => setDca((p) => ({ ...p, direction: 'long' }))}>Long</button>
                      <button type="button" className={`dg-toggle${dca.direction === 'short' ? ' on short' : ''}`} aria-pressed={dca.direction === 'short'} onClick={() => setDca((p) => ({ ...p, direction: 'short' }))}>Short</button>
                    </div>
                  </div>
                  <label className="dw-field">
                    <span className="dw-label">Timeframe</span>
                    <select value={dca.entryTimeframe} onChange={(e) => setDca((p) => ({ ...p, entryTimeframe: e.target.value }))}>
                      {TRIGGER_TIMEFRAMES.map((tf) => <option key={tf.value} value={tf.value}>{tf.label}</option>)}
                    </select>
                  </label>
                </div>

                <div className="dw-cond-card">
                  <div className="dw-cond-card-head">
                    <strong>Entry condition</strong>
                    <span>{entryConditions.length ? `${entryConditions.length} condition${entryConditions.length === 1 ? '' : 's'} · all must be true` : 'No conditions yet'}</span>
                  </div>

                  {editingCond && editingDef ? (
                    <div className="dw-cond-editor" role="group" aria-label="Edit entry condition">
                      <div className="dw-cond-fields">
                        <label className="dw-cond-field" htmlFor="dw-cond-indicator">
                          <span>Indicator</span>
                          <select id="dw-cond-indicator" value={editingCond.type} onChange={(e) => changeEditingIndicator(e.target.value)}>
                            {CONDITION_CATEGORIES.map((cat) => {
                              const defs = BUILTIN_CONDITION_DEFS.filter((d) => d.category === cat.id);
                              if (!defs.length) return null;
                              return (
                                <optgroup key={cat.id} label={cat.label}>
                                  {defs.map((d) => <option key={d.type} value={d.type}>{d.label}</option>)}
                                </optgroup>
                              );
                            })}
                            {customConditionDefs.length > 0 && (
                              <optgroup label={CUSTOM_CONDITION_CATEGORY.label}>
                                {customConditionDefs.map((d) => <option key={d.type} value={d.type}>{d.label}</option>)}
                              </optgroup>
                            )}
                          </select>
                        </label>
                        {(editingDef.params || []).map((param) => {
                          const value = editingCond.params?.[param.key] ?? '';
                          const id = `dw-cond-${param.key}`;
                          const title = paramTitle(editingDef, param);
                          if (param.type === 'select') {
                            return (
                              <label key={param.key} className="dw-cond-field" htmlFor={id}>
                                <span>{title}</span>
                                <select id={id} value={String(value)} onChange={(e) => changeEditingParam(param.key, e.target.value, param)}>
                                  {(param.options || []).map((option) => {
                                    const val = option && typeof option === 'object' ? option.value : option;
                                    return <option key={String(val)} value={val}>{optionText(option)}</option>;
                                  })}
                                </select>
                              </label>
                            );
                          }
                          return (
                            <label key={param.key} className="dw-cond-field" htmlFor={id}>
                              <span>{title}</span>
                              <input
                                id={id}
                                type={param.type === 'number' ? 'number' : 'text'}
                                value={value}
                                min={param.min}
                                max={param.max}
                                step={param.step ?? (param.type === 'number' ? 'any' : undefined)}
                                placeholder={param.placeholder || ''}
                                onChange={(e) => changeEditingParam(param.key, e.target.value, param)}
                              />
                            </label>
                          );
                        })}
                      </div>
                      {condError && <div className="dw-err dw-err-block" role="alert">{condError}</div>}
                      <div className="dw-cond-editor-foot">
                        <button type="button" className="dw-btn primary dw-cond-done" onClick={saveEditingCondition} disabled={!editingCanSave}>
                          <i className="fa-solid fa-check" /> Done
                        </button>
                        <button type="button" className="dw-cond-cancel" onClick={cancelEditingCondition}>Cancel</button>
                      </div>
                    </div>
                  ) : (
                    <>
                      {entryConditions.length > 0 && (
                        <div className="dw-cond-list">
                          {entryConditions.map((cond, index) => (
                            <div key={cond.id || index} className="dw-cond-row">
                              <span className="dw-cond-row-icon"><i className="fa-solid fa-chart-line" /></span>
                              <span className="dw-cond-row-copy">
                                <strong>{cond.summary || cond.label || cond.type}</strong>
                                <small>{indicatorDefMap[cond.type]?.label || cond.label || 'Indicator'}</small>
                              </span>
                              <button type="button" className="dw-cond-icon" aria-label={`Edit condition ${index + 1}`} title="Edit condition" onClick={() => startEditCondition(index)}>
                                <i className="fa-solid fa-pen" />
                              </button>
                              <button type="button" className="dw-cond-icon is-danger" aria-label={`Remove condition ${index + 1}`} title="Remove condition" onClick={() => removeCondition(index)}>
                                <i className="fa-solid fa-trash-can" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                      <button type="button" className="dw-add-cond" onClick={startAddCondition}>
                        <i className="fa-solid fa-plus" /> Add condition
                      </button>
                    </>
                  )}
                  {editingCond && !editingDef && <div className="dw-err dw-err-block">Pick an indicator for this condition.</div>}
                </div>
              </div>
              <p className="dw-cond-hint">
                <i className="fa-solid fa-circle-info" /> The bot opens when the condition becomes true, not while it stays true. A market that already
                matches when you start the bot is skipped, and waits for the next time it becomes true. Checked once per closed candle on the selected
                timeframe; all conditions must be true together.
              </p>
            </>
          )}

          {fieldErrors.trigger && <div className="dw-err dw-err-block" role="alert">{fieldErrors.trigger}</div>}
          {dca.entryTrigger !== 'indicator' && (
            <p className="dw-note"><i className="fa-solid fa-circle-info" /> Immediate is classic DCA: the first deal opens as soon as the bot starts, then again after each take-profit / stop-loss close and cooldown.</p>
          )}
        </>
      );
    }
    if (currentStep.id === 'base') {
      return (
        <>
          {stepTitle(dca.venue === 'oanda' ? 'Base order' : 'Base order and leverage', dca.venue === 'oanda' ? 'The base order opens the deal at market in base-currency units.' : 'The base order opens the deal at market. Leverage multiplies buying power — keep it modest while you learn.')}
          <div className="dg-form-grid dg-grid-3">
            <label className="dg-field"><span>Base order size ({dca.venue === 'oanda' ? 'USD' : 'USDT'})</span><input type="number" min="1" step="any" value={dca.baseOrderSize} onChange={setDcaField('baseOrderSize')} /></label>
            {dca.venue === 'oanda'
              ? <div className="dg-field dg-static"><span>Leverage</span><strong>OANDA account leverage <small>(set at broker)</small></strong></div>
              : <label className="dg-field"><span>Leverage (1–125)</span><input type="number" min="1" max="125" step="1" value={dca.leverage} onChange={setDcaField('leverage')} /></label>}
            <label className="dg-field"><span>Preview price {dcaPriceLoading ? '…' : dcaPriceManual ? '(manual)' : priceIsStale(dcaPriceAt, nowMs, dcaPriceManual) && dcaPrice > 0 ? '(stale)' : '(live)'}</span><input type="number" min="0" step="any" value={dcaPrice || ''} placeholder="live price" onChange={(e) => { dcaPriceTouchedRef.current = true; setDcaPriceManual(true); setDcaPrice(n(e.target.value)); }} /></label>
          </div>
          {(fieldErrors.baseOrderSize || fieldErrors.leverage) && <div className="dw-err dw-err-block">{fieldErrors.baseOrderSize || fieldErrors.leverage}</div>}
          <p className="dw-note"><i className="fa-solid fa-circle-info" /> The preview price refreshes from the live market every 10 seconds and only powers the calculator on the review screen — the bot always trades at market price.{dcaPriceManual ? ' You edited it manually, so auto-refresh is paused.' : ''}{!dcaPriceManual && dcaPrice > 0 && priceIsStale(dcaPriceAt, nowMs, false) ? ' The current preview price is stale.' : ''}</p>
        </>
      );
    }
    if (currentStep.id === 'safety') {
      return (
        <>
          {stepTitle('Safety ladder', 'If price moves against you, the bot adds safety orders at wider gaps and larger sizes to lower your average entry.')}
          <div className="dg-form-grid dg-grid-3">
            <label className="dg-field"><span>Max safety orders (0–20)</span><input type="number" min="0" max="20" step="1" value={dca.maxSafetyOrders} onChange={setDcaField('maxSafetyOrders')} /></label>
            <label className="dg-field"><span>First safety size ({dca.venue === 'oanda' ? 'USD' : 'USDT'})</span><input type="number" min="0" step="any" value={dca.safetyOrderSize} onChange={setDcaField('safetyOrderSize')} /></label>
            <label className="dg-field"><span>Size scale (× per level)</span><input type="number" min="1" max="20" step="0.1" value={dca.safetyOrderSizeScale} onChange={setDcaField('safetyOrderSizeScale')} /></label>
            <label className="dg-field"><span>Price deviation (%)</span><input type="number" min="0" max="90" step="0.1" value={dca.priceDeviationPct} onChange={setDcaField('priceDeviationPct')} /></label>
            <label className="dg-field"><span>Deviation scale (× per level)</span><input type="number" min="1" max="20" step="0.05" value={dca.priceDeviationScale} onChange={setDcaField('priceDeviationScale')} /></label>
            <label className="dg-field"><span>Cooldown after close (min)</span><input type="number" min="0" max="10080" step="1" value={dca.cooldownAfterCloseMinutes} onChange={setDcaField('cooldownAfterCloseMinutes')} /></label>
          </div>
          {Object.values(fieldErrors).some(Boolean) && <div className="dw-err dw-err-block">{Object.values(fieldErrors).find(Boolean)}</div>}
          <p className="dw-note"><i className="fa-solid fa-circle-info" /> Example: a 1.5% deviation with a 1.2× scale puts safety order 1 at 1.5% from the last fill, safety order 2 at 1.8%, and so on. A size scale above 1 makes each add larger than the last. You&apos;ll see the full ladder and worst-case capital on the review screen.</p>
        </>
      );
    }
    if (currentStep.id === 'exit') {
      return (
        <>
          {stepTitle('Take profit and risk', 'Decide when the deal is closed. Both targets are measured from the blended average entry, not the first order.')}
          <div className="dg-form-grid dg-grid-3">
            <label className="dg-field"><span>Take profit (% from blended avg)</span><input type="number" min="0.1" step="0.1" value={dca.takeProfitPct} onChange={setDcaField('takeProfitPct')} /></label>
            <label className="dg-field"><span>Stop loss (% from blended avg, 0 = off)</span><input type="number" min="0" max="90" step="0.1" value={dca.stopLossPct} onChange={setDcaField('stopLossPct')} /></label>
            <div className="dg-field dg-static"><span>Max concurrent deals</span><strong>1 <small>(single-pair bot)</small></strong></div>
          </div>
          {(fieldErrors.takeProfitPct || fieldErrors.stopLossPct) && <div className="dw-err dw-err-block">{fieldErrors.takeProfitPct || fieldErrors.stopLossPct}</div>}
          <p className="dw-note"><i className="fa-solid fa-circle-info" /> Take profit closes the whole position once price reaches the target. A stop loss (optional) caps the loss if price keeps falling through the whole ladder.</p>
        </>
      );
    }
    // DCA review
    return (
      <>
        {stepTitle('Review and check the capital', 'If every order fills, this is what the full ladder looks like. Size it so you are comfortable with the worst-case exposure.')}
        <div className="dw-summary-grid">
          <div><span>Bot</span><strong>{dca.name || `${String(dca.symbol || '').toUpperCase()} DCA`}</strong><small>{String(dca.symbol || '').toUpperCase()} · {String(dca.direction || 'long').toUpperCase()} · {dca.venue === 'oanda' ? 'OANDA' : `Binance Futures · ${dca.leverage || 1}×`}</small></div>
          <div>
            <span>Entry trigger</span>
            <strong>{dca.entryTrigger === 'indicator' ? `Indicator · ${dca.entryTimeframe}` : 'Immediate'}</strong>
            <small>{dca.entryTrigger === 'indicator' ? triggerSummaryText : 'Opens as soon as the bot is idle'}</small>
          </div>
          <div><span>Execution mode</span><strong>{dcaExecAccount ? executionModeLabel(dcaExecAccount) : `${dca.venue === 'oanda' ? 'OANDA' : 'Binance Futures'} · not connected`}</strong><small>{dcaExecAccount ? dcaExecAccount.hint : 'Connect an account before deploying'}</small></div>
          <div><span>Entry</span><strong>Base {fmtUsd(dca.baseOrderSize)}</strong><small>Then up to {dca.maxSafetyOrders} safety orders</small></div>
          <div><span>Take profit</span><strong>{fmtNum(dca.takeProfitPct, 2)}%</strong><small>From blended average</small></div>
          <div><span>Stop loss</span><strong>{n(dca.stopLossPct) > 0 ? `${fmtNum(dca.stopLossPct, 2)}%` : 'Off'}</strong><small>{n(dca.stopLossPct) > 0 ? 'Caps the loss on all fills' : 'No hard stop — use with care'}</small></div>
        </div>
        {!dataLoading && !dcaExecAccount && (
          <div className="dw-warn"><i className="fa-solid fa-triangle-exclamation" /><span>No {dca.venue === 'oanda' ? 'OANDA' : 'Binance'} account is connected. Deploying now will fail until one is connected in Settings → Integrations.</span></div>
        )}
        {dcaExecAccount?.kind === 'demo' && (
          <div className="dw-info"><i className="fa-solid fa-flask" /><span>Paper trading on <strong>Scanr Demo</strong> — base order, safety fills and take-profit are simulated with virtual funds at live market prices.</span></div>
        )}
        {dcaExecAccount?.kind === 'live' && (
          <div className="dw-warn"><i className="fa-solid fa-triangle-exclamation" /><span><strong>LIVE trading:</strong> deploying will place real orders with real funds on {dcaExecAccount.label}, starting with the base order. Switch to Scanr Demo on the first step if you are still testing.</span></div>
        )}
        <div className="dg-preview">
          <div className="dg-preview-head">
            <strong><i className="fa-solid fa-calculator" /> If every order fills</strong>
            <span className="dg-chip warn">Capital needed {fmtUsd(dcaPrev.totalCapital)} ({dcaCapitalMultiple.toFixed(2)}× base)</span>
          </div>
          <div className="dg-preview-stats">
            <div><span>Blended average entry</span><strong>{fmtPx(dcaPrev.avgAll)}</strong></div>
            <div><span>Take profit target</span><strong className="up">{fmtPx(dcaPrev.tpAll)} ({pctSign(dca.direction === 'short' ? -n(dca.takeProfitPct) : n(dca.takeProfitPct))})</strong></div>
            <div><span>Stop loss {n(dca.stopLossPct) > 0 ? `(−${fmtNum(dca.stopLossPct, 1)}%)` : ''}</span><strong className={n(dca.stopLossPct) > 0 ? 'down' : ''}>{n(dca.stopLossPct) > 0 ? fmtPx(dcaPrev.slAll) : 'Off'}</strong></div>
            <div><span>Max loss at stop (all fills, incl. est. fees)</span><strong className="down">{n(dca.stopLossPct) > 0 ? fmtSignedUsd(dcaPrev.maxLoss) : 'UNBOUNDED'}</strong></div>
            <div><span>Total quantity if all fill</span><strong>{fmtNum(dcaPrev.totalQty, 6)}</strong></div>
            <div><span>TP at base price only</span><strong>{fmtPx(dcaPrev.tpBase)}</strong></div>
            <div><span>Margin required (incl. est. fees)</span><strong>{fmtUsd(dcaPrev.marginRequired)}</strong></div>
            <div><span>Est. fees · funding/day · spread+slippage</span><strong>{fmtUsd(dcaPrev.estimatedFees)} · {fmtUsd(dcaPrev.estimatedFundingPerDay)} · {fmtUsd(dcaPrev.estimatedSpreadSlippage)}</strong></div>
            <div><span>Liquidation estimate</span><strong>{dcaPrev.liquidationEstimate > 0 ? fmtPx(dcaPrev.liquidationEstimate) : '—'}</strong></div>
          </div>
          {dcaPrev.unboundedLoss && <div className="dw-warn"><i className="fa-solid fa-triangle-exclamation" /><span>No stop loss: worst-case loss is <strong>UNBOUNDED</strong> (liquidation only). Price basis: {dcaPrev.priceBasis}.</span></div>}
          <div className="dg-plan-wrap">
            <table className="dg-plan-table">
              <thead><tr><th>Order</th><th>Trigger price</th><th>Gap from previous</th><th>Size (USDT)</th><th>Est. qty</th><th>Cumulative capital</th></tr></thead>
              <tbody>
                <tr><td>Base (market)</td><td>{fmtPx(dcaPrev.price)}</td><td>—</td><td>{fmtUsd(dca.baseOrderSize)}</td><td>{fmtNum(dcaPrev.baseQty, 6)}</td><td>{fmtUsd(dca.baseOrderSize)}</td></tr>
                {dcaPrev.plan.map((s, idx) => {
                  const prevPrice = idx === 0 ? dcaPrev.price : dcaPrev.plan[idx - 1].triggerPrice;
                  const cum = n(dca.baseOrderSize) + dcaPrev.plan.slice(0, idx + 1).reduce((a, x) => a + x.size, 0);
                  return (
                    <tr key={s.level}>
                      <td>Safety {s.level}</td><td>{fmtPx(s.triggerPrice)}</td>
                      <td className={dca.direction === 'short' ? 'down' : 'up'}>{dca.direction === 'short' ? '+' : '−'}{fmtNum(Math.abs((s.triggerPrice / prevPrice - 1) * 100), 2)}%</td>
                      <td>{fmtUsd(s.size)}</td><td>{fmtNum(s.qty, 6)}</td><td>{fmtUsd(cum)}</td>
                    </tr>
                  );
                })}
                {!dcaPrev.plan.length && <tr><td colSpan={6} className="dg-empty-row">No safety orders — the bot will only open the base order and wait for take-profit / stop-loss.</td></tr>}
              </tbody>
            </table>
          </div>
          <p className="dg-preview-note"><i className="fa-solid fa-circle-info" /> With size scale {fmtNum(dca.safetyOrderSizeScale, 2)}× each safety order is larger than the last. Worst-case exposure is the full capital column — size the ladder so you are comfortable if price moves all the way through it.</p>
        </div>
      </>
    );
  };

  const renderGridStep = () => {
    if (!currentStep) return null;
    if (currentStep.id === 'basics') {
      return (
        <>
          {stepTitle('Name and market', 'Tell Scanr what to call this grid bot and which market it trades.')}
          <div className="dg-form-grid">
            <label className="dg-field"><span>Bot name</span><input value={grid.name} onChange={setGridField('name')} placeholder={`${String(grid.symbol || '').toUpperCase()} Grid`} /></label>
            <label className="dg-field"><span>Symbol</span><input value={grid.symbol} onChange={(e) => setGrid((p) => ({ ...p, symbol: String(e.target.value || '').toUpperCase() }))} placeholder="BTCUSDT" list="dw-dg-symbols" /></label>
            <label className="dg-field"><span>Venue</span><select value={grid.venue} onChange={setGridField('venue')}><option value="binance">Binance Futures</option><option value="oanda">OANDA (forex)</option></select></label>
            <label className="dg-field"><span>Grid direction</span>
              <select value={grid.direction} onChange={setGridField('direction')}>
                <option value="long">Long — spot-style grid (formerly Neutral)</option>
                <option value="long">Long — buy the dips, sell the bounce</option>
                <option value="short">Short — sell the rallies, buy back lower</option>
              </select>
            </label>
          </div>
          {fieldErrors.symbol && <div className="dw-err dw-err-block">{fieldErrors.symbol}</div>}
          <div className="dw-block">
            <div className="dw-label">Execution account</div>
            {gridAccounts.length > 0 ? (
              <div className="dw-options-grid" role="radiogroup" aria-label="Grid execution account">
                {gridAccounts.map((account) => {
                  const active = gridExecAccount?.id === account.id;
                  return (
                    <button
                      key={account.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={`dw-account${active ? ' is-selected' : ''}`}
                      onClick={() => { setGridAccountId(account.id); setError(''); }}
                    >
                      <span className="dw-radio" aria-hidden="true"><i className="fa-solid fa-check" /></span>
                      <span className="dw-account-copy">
                        <strong>{account.label}</strong>
                        <small>{account.hint}</small>
                      </span>
                      {account.kind === 'demo' && <span className="dw-tag">Paper · default</span>}
                      {account.kind === 'live' && <span className="dw-tag is-live">Live</span>}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="dw-warn"><i className="fa-solid fa-plug" /><span>No {grid.venue === 'oanda' ? 'OANDA' : 'Binance'} live account or Scanr Demo account is connected. Connect one in Settings → Integrations before deploying.</span></div>
            )}
          </div>
          {gridExecAccount?.kind === 'live' && (
            <div className="dw-warn"><i className="fa-solid fa-triangle-exclamation" /><span><strong>LIVE trading selected:</strong> this grid bot will place real orders with real funds on {gridExecAccount.label}.</span></div>
          )}
          <p className="dw-note"><i className="fa-solid fa-circle-info" /> Long grids (formerly labelled Neutral) place buy orders below the market; short grids place sell orders above it. The bot trades one symbol per grid.</p>
        </>
      );
    }
    if (currentStep.id === 'range') {
      return (
        <>
          {stepTitle('Choose the price range', 'The grid only works inside this range. For a long or neutral grid, price should sit between the bounds and the range should cover where you expect it to move.')}
          <div className="dg-form-grid dg-grid-3">
            <label className="dg-field"><span>Lower price</span><input type="number" min="0" step="any" value={grid.lowerPrice} onChange={setGridField('lowerPrice')} /></label>
            <label className="dg-field"><span>Upper price</span><input type="number" min="0" step="any" value={grid.upperPrice} onChange={setGridField('upperPrice')} /></label>
            <div className="dg-field dg-static">
              <span>30-day range suggestion</span>
              <button type="button" className="bots-btn dg-suggest-btn" onClick={suggestGridRange} disabled={suggestBusy || grid.venue !== 'binance'}>
                <i className={`fa-solid ${suggestBusy ? 'fa-circle-notch fa-spin' : 'fa-wand-magic-sparkles'}`} /> {suggestBusy ? 'Fetching…' : 'Fetch 30-day range'}
              </button>
            </div>
          </div>
          {suggestNote && <div className="dg-inline-note"><i className="fa-solid fa-check" /> {suggestNote}</div>}
          {gridPrice > 0 && (
            <div className="dw-info"><i className="fa-solid fa-chart-line" /><span>Live {String(grid.symbol || '').toUpperCase()} price is <strong>{fmtPx(gridPrice)}</strong>. {gridRangeInvalid ? 'Enter both bounds to see if it sits inside.' : gridOutOfRange ? 'It is outside your range right now — widen the range or use the suggestion.' : 'It sits inside your range.'}</span></div>
          )}
          {(fieldErrors.lowerPrice || fieldErrors.upperPrice || fieldErrors.range) && (
            <div className="dw-err dw-err-block">{fieldErrors.lowerPrice || fieldErrors.upperPrice || fieldErrors.range}</div>
          )}
          <p className="dw-note"><i className="fa-solid fa-circle-info" /> Too narrow and price escapes quickly; too wide and grids are large with small profit per cycle. The 30-day range uses recent highs and lows with a small buffer.</p>
        </>
      );
    }
    if (currentStep.id === 'capital') {
      return (
        <>
          {stepTitle('Grid size and capital', 'More levels means more, smaller cycles. The investment is split across the whole ladder and locked while the grid runs.')}
          <div className="dg-form-grid dg-grid-3">
            <label className="dg-field"><span>Grid levels (2–200)</span><input type="number" min="2" max="200" step="1" value={grid.gridCount} onChange={setGridField('gridCount')} /></label>
            <label className="dg-field"><span>Investment amount (USDT)</span><input type="number" min="1" step="any" value={grid.investmentAmount} onChange={setGridField('investmentAmount')} /></label>
            <label className="dg-field"><span>Leverage (1–125)</span><input type="number" min="1" max="125" step="1" value={grid.leverage} onChange={setGridField('leverage')} /></label>
            <div className="dg-field"><span>Grid mode</span>
              <div className="dg-toggle-row">
                <button type="button" className={`dg-toggle${grid.gridMode === 'arithmetic' ? ' on' : ''}`} onClick={() => setGrid((p) => ({ ...p, gridMode: 'arithmetic' }))}>Arithmetic ($)</button>
                <button type="button" className={`dg-toggle${grid.gridMode === 'geometric' ? ' on' : ''}`} onClick={() => setGrid((p) => ({ ...p, gridMode: 'geometric' }))}>Geometric (%)</button>
              </div>
            </div>
            <label className="dg-field dg-check"><input type="checkbox" checked={grid.trailingUp} onChange={setGridField('trailingUp')} /><span>Trail up when price breaks above the upper bound</span></label>
            <label className="dg-field dg-check"><input type="checkbox" checked={grid.trailingDown} onChange={setGridField('trailingDown')} /><span>Trail down when price breaks below the lower bound</span></label>
          </div>
          {(fieldErrors.gridCount || fieldErrors.investmentAmount || fieldErrors.leverage) && (
            <div className="dw-err dw-err-block">{fieldErrors.gridCount || fieldErrors.investmentAmount || fieldErrors.leverage}</div>
          )}
          <p className="dw-note"><i className="fa-solid fa-circle-info" /> Arithmetic uses equal price steps; geometric uses equal percentage steps. Trailing shifts the whole ladder when price leaves the range — optional.</p>
        </>
      );
    }
    // Grid review
    return (
      <>
        {stepTitle('Review the grid', 'This is the ladder Scanr will place and what each completed cycle earns on average.')}
        <div className="dw-summary-grid">
          <div><span>Bot</span><strong>{grid.name || `${String(grid.symbol || '').toUpperCase()} Grid`}</strong><small>{String(grid.symbol || '').toUpperCase()} · {grid.direction === 'short' ? 'Short' : 'Long'} grid · {grid.venue === 'oanda' ? 'OANDA' : 'Binance Futures'}</small></div>
          <div><span>Price range</span><strong>{fmtPx(grid.lowerPrice)} – {fmtPx(grid.upperPrice)}</strong><small>{gridRangeInvalid ? 'Range incomplete' : gridOutOfRange ? 'Live price outside range' : 'Live price sits inside'}</small></div>
          <div><span>Capital</span><strong>{fmtUsd(grid.investmentAmount)}</strong><small>{grid.gridCount} levels · margin {fmtUsd(n(grid.investmentAmount) / Math.max(1, n(grid.leverage) || 1))} at {grid.leverage || 1}×</small></div>
          <div><span>Grid mode</span><strong>{grid.gridMode === 'geometric' ? 'Geometric (%)' : 'Arithmetic ($)'}</strong><small>{grid.trailingUp || grid.trailingDown ? `Trailing ${grid.trailingUp && grid.trailingDown ? 'up & down' : grid.trailingUp ? 'up' : 'down'} on` : 'Trailing off'}</small></div>
          <div><span>Execution mode</span><strong>{gridExecAccount ? executionModeLabel(gridExecAccount) : 'No account connected'}</strong><small>{gridExecAccount ? gridExecAccount.hint : 'Connect an account before deploying'}</small></div>
        </div>
        {gridExecAccount?.kind === 'live' && (
          <div className="dw-warn"><i className="fa-solid fa-triangle-exclamation" /><span><strong>LIVE trading:</strong> deploying will place real grid orders with real funds on {gridExecAccount.label}. Switch to Scanr Demo on the first step if you are still testing.</span></div>
        )}
        {!gridVenueConnected && (
          <div className="dw-warn"><i className="fa-solid fa-triangle-exclamation" /><span>No {grid.venue === 'oanda' ? 'OANDA' : 'Binance'} account is connected. Deploying now will fail until one is connected in Settings → Integrations.</span></div>
        )}
        {gridOutOfRange && (
          <div className="dw-warn"><i className="fa-solid fa-triangle-exclamation" /><span>Current price {fmtPx(gridPrice)} is outside {fmtPx(grid.lowerPrice)}–{fmtPx(grid.upperPrice)}. Go back and widen the range (or use the 30-day suggestion) before deploying.</span></div>
        )}
        <div className="dg-preview dg-preview-grid">
          <div className="dg-preview-head">
            <strong><i className="fa-solid fa-chart-line" /> Grid preview {gridPrice > 0 ? <small>· live {fmtPx(gridPrice)}</small> : null}</strong>
            <span className={`dg-chip${gridOutOfRange ? ' warn' : ''}`}>{gridRangeInvalid ? 'Range needed' : `${gridPrev.count} levels · ${gridPrev.initialOrders} initial ${grid.direction === 'short' ? 'sell' : 'buy'} orders`}</span>
          </div>
          <div className="dg-grid-layout">
            <div className="dg-grid-visual">
              <GridSpark candles={gridCandles} levels={gridPrev.levels} price={gridPrice} mode={grid.gridMode} />
              <div className="dg-preview-stats dg-grid-stats">
                <div><span>{grid.gridMode === 'geometric' ? 'Step (% per level)' : 'Spacing ($ per level)'}</span><strong>{grid.gridMode === 'geometric' ? `${fmtNum(gridPrev.ratioPct, 3)}%` : fmtPx(gridPrev.spacing)}</strong></div>
                <div><span>Net profit / completed cycle (avg, after est. fees)</span><strong className="up">{fmtUsd(gridPrev.profitPerCycle)} ({fmtNum(gridPrev.profitPct, 2)}% of level)</strong></div>
                <div><span>Capital allocated</span><strong>{fmtUsd(gridPrev.totalCapital)}</strong></div>
                <div><span>Margin needed at {Math.max(1, n(grid.leverage) || 1)}×</span><strong>{fmtUsd(gridPrev.margin)}</strong></div>
                <div><span>Per-level order value</span><strong>{fmtUsd(gridPrev.perLevelQuote)}</strong></div>
                <div><span>Qty per level (range)</span><strong>{fmtNum(gridPrev.qtyMin, 6)}–{fmtNum(gridPrev.qtyMax, 6)}</strong></div>
              </div>
            </div>
            <div className="dg-plan-wrap dg-levels-wrap">
              <table className="dg-plan-table dg-levels-table">
                <thead><tr><th>#</th><th>Price</th><th>Side</th><th>Approx. qty</th></tr></thead>
                <tbody>
                  {[...gridPrev.levels].reverse().map((l) => (
                    <tr key={l.i}><td>{l.i + 1}</td><td>{fmtPx(l.price)}</td><td className={l.side === 'buy' ? 'up' : l.side === 'sell' ? 'down' : 'muted'}>{l.side ? l.side.toUpperCase() : '—'}</td><td>{fmtNum(l.qty, 6)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <p className="dg-preview-note"><i className="fa-solid fa-circle-info" /> Fresh grids place {grid.direction === 'short' ? 'sell' : 'buy'} orders {grid.direction === 'short' ? 'above' : 'below'} the market; every fill immediately places its paired {grid.direction === 'short' ? 'buy' : 'sell'} one level {grid.direction === 'short' ? 'below' : 'above'} at the next grid line. Visible capital is locked across the full ladder.</p>
        </div>
      </>
    );
  };

  return (
    <div
      className="dw-bg"
      onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose?.(); }}
    >
      <div
        className={`dw-modal${botType === 'grid' ? ' is-wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="deployWizardTitle"
        tabIndex={-1}
        ref={dialogRef}
      >
        <datalist id="dw-dg-symbols"><option value="BTCUSDT" /><option value="ETHUSDT" /><option value="SOLUSDT" /><option value="BNBUSDT" /><option value="XRPUSDT" /><option value="DOGEUSDT" /><option value="EUR_USD" /><option value="GBP_USD" /><option value="XAU_USD" /></datalist>

        <div className="dw-head">
          <div className="dw-head-id">
            <span className={`dw-head-icon ${botType ? `kind-${botType}` : selectedType ? `kind-${selectedType}` : 'kind-pick'}`}>
              <i className={`fa-solid ${botType ? typeMeta?.icon : selectedType ? TYPE_META[selectedType].icon : 'fa-wand-magic-sparkles'}`} />
            </span>
            <div className="dw-head-copy">
              <span className="dw-eyebrow">{botType ? `New bot · ${steps.length} short steps` : 'Deploy a bot'}</span>
              <h2 id="deployWizardTitle">{botType ? typeMeta?.name : 'Deploy a bot'}</h2>
            </div>
          </div>
          <button type="button" className="dw-close" aria-label="Close" onClick={onClose} disabled={busy}>
            <i className="fa-solid fa-xmark" />
          </button>
        </div>

        {botType && (
          <div className="dw-steps" role="list" aria-label="Setup steps">
            {steps.map((s, index) => {
              const done = index < step;
              const current = index === step;
              return (
                <span key={s.id} role="listitem" className={`dw-step${current ? ' current' : ''}${done ? ' done' : ''}`} aria-current={current ? 'step' : undefined}>
                  <b>{done ? <i className="fa-solid fa-check" /> : index + 1}</b>
                  {s.label}
                </span>
              );
            })}
          </div>
        )}

        <div className="dw-body" ref={bodyRef}>
          {!botType && renderTypeChooser()}
          {botType === 'strategy' && renderStrategyStep()}
          {botType === 'dca' && renderDcaStep()}
          {botType === 'grid' && renderGridStep()}
          {error && <div className="dw-error" role="alert"><i className="fa-solid fa-triangle-exclamation" /> {error}</div>}
          {!botType && fieldErrors.type && <div className="dw-error" role="alert">{fieldErrors.type}</div>}
        </div>

        <div className="dw-foot">
          <span className="dw-foot-progress">
            {botType ? `Step ${step + 1} of ${steps.length}` : 'Choose a bot type to get started'}
          </span>
          <div className="dw-foot-actions">
            {botType ? (
              <button type="button" className="dw-btn" onClick={goBack} disabled={busy}>
                <i className="fa-solid fa-arrow-left" /> Back
              </button>
            ) : (
              <button type="button" className="dw-btn" onClick={onClose} disabled={busy}>Cancel</button>
            )}
            <button type="button" className="dw-btn primary" onClick={goNext} disabled={primaryDisabled}>
              {busy ? (
                <><i className="fa-solid fa-circle-notch fa-spin" /> Deploying…</>
              ) : isLastStep ? (
                <><i className="fa-solid fa-bolt" /> {footerPrimaryLabel}</>
              ) : (
                <>{footerPrimaryLabel} <i className="fa-solid fa-arrow-right" /></>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
