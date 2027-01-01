import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client';
import CoinIcon from '../CoinIcon';
import ScanrChart from '../chart/ScanrChart';
import { createLiveFeed } from '../chart/liveChartFeed';
import {
  n, fmtNum, fmtUsdt, fmtSignedPct, fmtPrice, roundTick, defaultTpSl, previewSpot, FEE_RATE,
} from '../../utils/spotGridMath';
import { getOrCreateIntentKey, clearIntentKey, intentFingerprint, isUnknownOutcome } from '../../utils/orderIntent';
import './GridSetupPage.css';

const MARKETS = ['SOLUSDT', 'BTCUSDT', 'ETHUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT', 'LINKUSDT', 'AVAXUSDT', 'SUIUSDT', 'LTCUSDT', 'DOTUSDT', 'NEARUSDT', 'APTUSDT', 'ARBUSDT', 'OPUSDT', 'PEPEUSDT', 'WIFUSDT', 'TONUSDT', 'TRXUSDT'];
const splitSym = (s) => {
  const u = String(s || '').toUpperCase();
  for (const q of ['USDT', 'USDC', 'FDUSD', 'BUSD', 'BTC', 'ETH', 'BNB', 'TRY', 'EUR']) if (u.length > q.length && u.endsWith(q)) return { base: u.slice(0, -q.length), quote: q, pair: `${u.slice(0, -q.length)}/${q}` };
  return { base: u.slice(0, -4), quote: u.slice(-4), pair: u };
};
const fmtDate = (ms) => { try { return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); } catch { return ''; } };

const INFO = {
  priceRange: 'Lower and upper bounds of the grid. The bot places buy orders below the current price and sell orders above, in this range.',
  grids: 'How many buy/sell orders are spread across the price range. More grids = smaller per-step profit but more fills.',
  takeProfit: 'Closes the entire grid bot at this price for a profit, regardless of which grid levels filled.',
  stopLoss: 'Closes the entire grid bot at this price to cap losses if the market breaks below the range.',
  autoClose: 'Force-closes the grid bot after this duration regardless of P&L.',
  feeTopUp: 'Exchanges take trading fees from the coin you buy, so after many buys the bot holds slightly less than its sell orders need. When enabled, the bot buys a small extra amount at market price whenever it runs low, instead of only warning you.',
  investment: 'Total amount allocated to the bot. For grid bots, this is split between base and quote currency at start.',
  investCoin: 'Whether to fund the bot from the quote currency only, the base currency only, or split between both. "Both" lets the bot start trading immediately in either direction.',
  scaleType: 'Arithmetic: grid levels are evenly spaced in price. Geometric: levels are evenly spaced by percentage — better for volatile markets.',
  behaviorTp: 'What to do with the bot\'s holdings when take profit triggers. Convert to quote sells everything; Convert to base keeps the asset.',
  behaviorSl: 'What to do with holdings when stop loss triggers.',
  trailing: 'Lets the grid range shift up (trailing up) or down (trailing down) as price moves outside the range, so the bot doesn\'t stop trading when the market breaks out.',
  allocation: 'The split between base and quote currency the bot will set up before placing grid orders. Reflects your invest-coin choice and the current price within the range.',
  risk: 'Which backtested grid suggestions to show. Low: narrower price ranges, on markets whose price moved less during the backtest. High: wider price ranges, on markets whose price moved more. Medium sits in between.',
};

function InfoDot({ text }) { return <span className="gs-info" title={text} aria-label={text}><i className="fa-solid fa-info" /></span>; }

const SPOT_LIVE_FEED = createLiveFeed({ exchange: 'binance', category: 'spot', testnet: false });

export default function GridSetupPage({ onClose, onDeployed }) {
  const [step, setStep] = useState('market'); // market | configure | live
  const [review, setReview] = useState(false);
  const [editing, setEditing] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [acctOpen, setAcctOpen] = useState(false);

  // account / context
  const [account, setAccount] = useState({ connected: false, balances: null });
  const [ctx, setCtx] = useState({ price: 0, filters: null, connected: false, balances: null });

  // Select market
  const [marketTab, setMarketTab] = useState('picks');
  const [risk, setRisk] = useState('medium');
  const [picks, setPicks] = useState(null); const [picksLoading, setPicksLoading] = useState(false); const [picksErr, setPicksErr] = useState('');
  const [manualSymbol, setManualSymbol] = useState('SOLUSDT');
  const [marketOpen, setMarketOpen] = useState(false); const [marketQuery, setMarketQuery] = useState('');
  const [days, setDays] = useState(14);
  const [presets, setPresets] = useState(null); const [presetsLoading, setPresetsLoading] = useState(false); const [presetsErr, setPresetsErr] = useState(''); const [showAllPresets, setShowAllPresets] = useState(false);

  // chart + config
  const [symbol, setSymbol] = useState('');
  const [cfg, setCfg] = useState(null);
  const [pickTarget, setPickTarget] = useState(null);
  const [loadingSymbol, setLoadingSymbol] = useState(false);

  // backtest modal
  const [btOpen, setBtOpen] = useState(false); const [btDays, setBtDays] = useState(7); const [btRes, setBtRes] = useState(null); const [btLoading, setBtLoading] = useState(false); const [btErr, setBtErr] = useState('');
  // The backtest period a preset / pick was generated for (the modal opens on
  // the same window so its numbers match the card the user just clicked).
  const [cfgDays, setCfgDays] = useState(14);

  // deploy
  const [deploying, setDeploying] = useState(false); const [deployErr, setDeployErr] = useState('');
  const [liveBot, setLiveBot] = useState(null);
  const aliveRef = useRef(true);
  const picksReqRef = useRef(0);
  const presetsReqRef = useRef(0);
  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false; }; }, []);

  useEffect(() => {
    let alive = true;
    api.get('/api/grid/spot/context?symbol=SOLUSDT').then((d) => { if (alive) setAccount(d); }).catch(() => {});
    return () => { alive = false; };
  }, []);

  const loadPicks = useCallback((r = risk) => {
    const seq = ++picksReqRef.current;
    setPicksLoading(true); setPicksErr('');
    api.get(`/api/grid/spot/picks?risk=${r}`)
      .then((d) => { if (aliveRef.current && seq === picksReqRef.current) setPicks(d.picks || []); })
      .catch((e) => { if (aliveRef.current && seq === picksReqRef.current) { setPicks([]); setPicksErr(e.message || 'Could not load Grid picks.'); } })
      .finally(() => { if (aliveRef.current && seq === picksReqRef.current) setPicksLoading(false); });
  }, [risk]);
  useEffect(() => { if (step === 'market' && marketTab === 'picks') { setPicks(null); loadPicks(risk); } }, [step, marketTab, risk, loadPicks]);

  const loadPresets = useCallback((sym = manualSymbol, d = days) => {
    const seq = ++presetsReqRef.current;
    setPresetsLoading(true); setPresetsErr('');
    api.get(`/api/grid/spot/presets?symbol=${encodeURIComponent(sym)}&days=${d}`)
      .then((res) => { if (aliveRef.current && seq === presetsReqRef.current) { setPresets(res.presets || []); setShowAllPresets(false); } })
      .catch((e) => { if (aliveRef.current && seq === presetsReqRef.current) { setPresets([]); setPresetsErr(e.message || 'Could not load backtest results.'); } })
      .finally(() => { if (aliveRef.current && seq === presetsReqRef.current) setPresetsLoading(false); });
  }, [manualSymbol, days]);
  useEffect(() => { if (step === 'market' && marketTab === 'manual') { setPresets(null); loadPresets(manualSymbol, days); } }, [step, marketTab, manualSymbol, days, loadPresets]);

  const viewSymbol = step === 'market' ? (marketTab === 'manual' ? manualSymbol : '') : symbol;

  async function fetchSymbolContext(sym) {
    const ctxRes = await api.get(`/api/grid/spot/context?symbol=${encodeURIComponent(sym)}`);
    setCtx(ctxRes); setAccount(ctxRes);
    return ctxRes;
  }

  function cfgFromPreset(p, c) {
    const tick = n(c?.filters?.tickSize) || 0.01;
    const price = n(c?.price);
    const d = defaultTpSl({ lowerPrice: p.lowerPrice, upperPrice: p.upperPrice, price: price || p.price, tickSize: tick });
    return {
      lowerPrice: p.lowerPrice, upperPrice: p.upperPrice, gridCount: p.gridCount || 15, gridMode: p.gridMode || 'arithmetic',
      takeProfitEnabled: p.takeProfitEnabled === true, takeProfitPrice: p.takeProfitEnabled === true ? (p.takeProfitPrice || d.takeProfitPrice) : 0,
      stopLossEnabled: p.stopLossEnabled === true, stopLossPrice: p.stopLossEnabled === true ? (p.stopLossPrice || d.stopLossPrice) : 0,
      autoCloseEnabled: false, autoCloseHours: 24, autoTopUpFees: false, trailingUp: false, trailingDown: false,
      behaviorOnTp: 'convert_quote', behaviorOnSl: 'convert_quote', behaviorOnAutoClose: 'convert_quote',
      fundingMode: 'quote', investmentAmount: 0,
      interval: p.interval || null, lowerExit: n(p.lowerExit) || 0, upperExit: n(p.upperExit) || 0,
    };
  }
  function defaultCfg(c) {
    const price = n(c?.price); const tick = n(c?.filters?.tickSize) || 0.01;
    // Manual / Clear all defaults: a tight ±4% range around the live price
    // (presets are volatility-sized and capped by the backend).
    const lowerPrice = roundTick(price * 0.96, tick); const upperPrice = roundTick(price * 1.04, tick);
    const d = defaultTpSl({ lowerPrice, upperPrice, price, tickSize: tick });
    return {
      lowerPrice, upperPrice, gridCount: 15, gridMode: 'arithmetic',
      takeProfitEnabled: false, takeProfitPrice: 0, stopLossEnabled: false, stopLossPrice: 0,
      autoCloseEnabled: false, autoCloseHours: 24, autoTopUpFees: false, trailingUp: false, trailingDown: false,
      behaviorOnTp: 'convert_quote', behaviorOnSl: 'convert_quote', behaviorOnAutoClose: 'convert_quote',
      fundingMode: 'quote', investmentAmount: 0, interval: null, lowerExit: 0, upperExit: 0,
    };
  }

  async function choosePreset(p, symOverride) {
    const sym = symOverride || p.symbol || manualSymbol;
    setLoadingSymbol(true);
    try {
      const c = await fetchSymbolContext(sym);
      setSymbol(sym); setCfg(p._manual ? defaultCfg(c) : cfgFromPreset(p, c)); setCfgDays(p._manual ? days : (n(p.days) || days)); setReview(false); setEditing(!!p._manual); setStep('configure'); setAdvancedOpen(false); setDeployErr(''); setPickTarget(null); setAcctOpen(false); window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) { setPresetsErr(e.message || 'Could not load this market.'); }
    setLoadingSymbol(false);
  }
  const choosePick = (pick) => choosePreset(pick, pick.symbol);
  const startManual = () => choosePreset({ _manual: true, gridCount: 15, gridMode: 'arithmetic', takeProfitEnabled: false, stopLossEnabled: false }, manualSymbol);

  const price = n(ctx.price);
  const tick = n(ctx.filters?.tickSize) || 0.01;
  const prev = useMemo(() => (cfg ? previewSpot(cfg, price, ctx.filters || {}) : null), [cfg, price, ctx.filters]);
  const fmtT = useCallback((v) => fmtPrice(roundTick(v, tick)), [tick]);

  function setC(field, value) { setCfg((p) => ({ ...p, [field]: value })); setDeployErr(''); }
  function toggleField(field) { setCfg((p) => { const next = !p[field]; const q = { ...p, [field]: next }; if (field === 'autoCloseEnabled' && next && !(n(q.autoCloseHours) > 0)) q.autoCloseHours = 24; if (next && (field === 'trailingUp' || field === 'trailingDown') && n(q.lowerPrice) > 0 && n(q.upperPrice) > 0 && n(ctx.price) > 0 && (n(q.takeProfitPrice) === 0 || n(q.stopLossPrice) === 0)) { const d = defaultTpSl({ lowerPrice: q.lowerPrice, upperPrice: q.upperPrice, price: n(ctx.price), tickSize: tick }); if (n(q.takeProfitPrice) === 0) q.takeProfitPrice = d.takeProfitPrice; if (n(q.stopLossPrice) === 0) q.stopLossPrice = d.stopLossPrice; } return q; }); setDeployErr(''); }
  function clearAllParams() { if (!cfg) return; const d = defaultCfg(ctx); setCfg((p) => ({ ...d, investmentAmount: p.investmentAmount, fundingMode: p.fundingMode })); setDeployErr(''); setPickTarget(null); }
  function onToggleTp() { setCfg((p) => { if (p.takeProfitEnabled) return { ...p, takeProfitEnabled: false }; const d0 = defaultTpSl({ lowerPrice: p.lowerPrice, upperPrice: p.upperPrice, price, tickSize: tick }); return { ...p, takeProfitEnabled: true, takeProfitPrice: n(p.takeProfitPrice) > 0 ? p.takeProfitPrice : d0.takeProfitPrice }; }); }
  function onToggleSl() { setCfg((p) => { if (p.stopLossEnabled) return { ...p, stopLossEnabled: false }; const d0 = defaultTpSl({ lowerPrice: p.lowerPrice, upperPrice: p.upperPrice, price, tickSize: tick }); return { ...p, stopLossEnabled: true, stopLossPrice: n(p.stopLossPrice) > 0 ? p.stopLossPrice : d0.stopLossPrice }; }); }

  useEffect(() => {
    if (!pickTarget) return undefined;
    const h = (e) => { if (e.key === 'Escape') setPickTarget(null); };
    window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h);
  }, [pickTarget]);
  function handlePickPrice(v) {
    if (!pickTarget || !cfg) return;
    let val = roundTick(v, tick);
    setC(pickTarget, val); setPickTarget(null);
  }
  function handleGridLevelChange(kind, value) {
    if (!cfg || !(Number.isFinite(value) && value > 0)) return;
    const v = roundTick(value, tick);
    if (!(v > 0)) return;
    setCfg((p) => {
      if (kind === 'upper') return v > n(p.lowerPrice) ? { ...p, upperPrice: v } : p;
      if (kind === 'lower') return v < n(p.upperPrice) ? { ...p, lowerPrice: v } : p;
      if (kind === 'tp') return v > n(p.upperPrice) ? { ...p, takeProfitPrice: v, takeProfitEnabled: true } : p;
      if (kind === 'sl') return v < n(p.lowerPrice) ? { ...p, stopLossPrice: v, stopLossEnabled: true } : p;
      return p;
    });
    setDeployErr('');
  }

  const errors = useMemo(() => {
    const out = []; if (!cfg) return out;
    const lo = n(cfg.lowerPrice); const hi = n(cfg.upperPrice); const N = n(cfg.gridCount); const inv = n(cfg.investmentAmount);
    if (!(lo > 0) || !(hi > lo)) out.push('Grid range is invalid: lower price must be positive and below upper price.');
    else if (price > 0 && !(price > lo && price < hi)) out.push(`Current ${splitSym(symbol).pair} price ${fmtT(price)} is outside the grid range ${fmtT(lo)}–${fmtT(hi)}. Widen the range so it covers the market.`);
    if (!(Number.isFinite(N) && N >= 2 && N <= 100)) out.push('Grid quantity must be between 2 and 100.');
    if (cfg.takeProfitEnabled) {
      if (!(n(cfg.takeProfitPrice) > hi)) out.push('Take profit price must be higher than the upper price.');
    }
    if (cfg.stopLossEnabled) {
      if (!(n(cfg.stopLossPrice) > 0 && n(cfg.stopLossPrice) < lo)) out.push('Stop loss price must be lower than the lower price.');
    }
    if (cfg.takeProfitEnabled && cfg.stopLossEnabled && n(cfg.takeProfitPrice) > 0 && n(cfg.stopLossPrice) > 0 && n(cfg.takeProfitPrice) <= n(cfg.stopLossPrice)) out.push('Take profit must be above stop loss.');
    if (cfg.autoCloseEnabled && !(n(cfg.autoCloseHours) >= 1)) out.push('Auto-close hours must be at least 1.');
    if (!ctx.filters || prev?.specsMissing) out.push('Market filters are unavailable for this symbol — deployment is blocked until tick/lot/minimum specs load.');
    if (prev?.duplicateLevels) out.push('Grid levels collapse to the same tick-rounded price. Widen the range or reduce the grid quantity.');
    if (prev && lo > 0 && hi > lo && N >= 2 && N <= 100) {
      if (inv > 0 && inv < prev.minInvestment - 1e-9) out.push(`Investment below minimum — this grid needs at least ${fmtNum(prev.minInvestment)} USDT with ${Math.round(N)} grids, but your investment is ${fmtNum(inv)} USDT.`);
      // GRID-11: final tick-rounded levels must not collapse (backend rejects too).
      const rounded = prev.levels.map((l) => Math.round(n(l.price) / tick) * tick);
      for (let i = 1; i < rounded.length; i += 1) {
        if (!(rounded[i] > rounded[i - 1])) { out.push('Grid levels collapse to the same tick-rounded price. Widen the range or reduce the grid quantity.'); break; }
      }
    }
    // GRID-12/45: an execution account is required and the quote side must be funded.
    const acctModeNow = account.activeKind || (account.connected ? 'live' : (account.demoAvailable ? 'demo' : 'none'));
    if (acctModeNow === 'none') out.push('Connect Binance or create a Scanr Demo account before deploying — no execution account is selected.');
    else if (!account.balances) out.push('Could not verify your account balance — deployment is blocked until balances load.');
    else if (prev) {
      const needQuote = cfg.fundingMode === 'both' ? n(prev.quoteBudget) : inv;
      if (needQuote > n(account.balances.quoteFree) + 0.01) out.push(`Not enough available quote balance: this grid needs ${fmtNum(needQuote, 2)} USDT for the buy side, but ${fmtNum(n(account.balances.quoteFree), 2)} USDT is available.`);
      if (cfg.fundingMode === 'both' && n(prev.baseQty) > n(account.balances.baseFree) + 1e-9) out.push(`This grid needs ${fmtNum(n(prev.baseQty), 4)} ${splitSym(symbol).base} already in your wallet for the sell side, but only ${fmtNum(n(account.balances.baseFree), 4)} is available.`);
    }
    return out;
  }, [cfg, price, prev, symbol, tick, account, ctx.filters, fmtT]);
  const valid = !!cfg && price > 0 && n(cfg.investmentAmount) > 0 && errors.length === 0 && prev && n(cfg.lowerPrice) < n(cfg.upperPrice);

  async function runBt(d = btDays) {
    if (!cfg) return; setBtDays(d); setBtLoading(true); setBtErr('');
    try {
      const res = await api.post('/api/grid/spot/backtest', {
        symbol, lowerPrice: n(cfg.lowerPrice), upperPrice: n(cfg.upperPrice), gridCount: Math.round(n(cfg.gridCount)), gridMode: cfg.gridMode,
        investmentAmount: n(cfg.investmentAmount), days: d, feeRate: FEE_RATE, fundingMode: cfg.fundingMode,
        interval: d === cfgDays ? (cfg.interval || undefined) : undefined,
        lowerExit: n(cfg.lowerExit) || 0, upperExit: n(cfg.upperExit) || 0, tickSize: tick, lotSize: n(ctx.filters?.stepSize) || undefined,
        takeProfitEnabled: !!cfg.takeProfitEnabled, takeProfitPrice: cfg.takeProfitEnabled ? n(cfg.takeProfitPrice) : 0,
        stopLossEnabled: !!cfg.stopLossEnabled, stopLossPrice: cfg.stopLossEnabled ? n(cfg.stopLossPrice) : 0,
        behaviorOnTp: cfg.behaviorOnTp, behaviorOnSl: cfg.behaviorOnSl, behaviorOnAutoClose: cfg.behaviorOnAutoClose,
        trailingUp: !!cfg.trailingUp, trailingDown: !!cfg.trailingDown, autoCloseEnabled: !!cfg.autoCloseEnabled, autoCloseHours: n(cfg.autoCloseHours) || 24,
      });
      if (aliveRef.current) setBtRes(res);
    } catch (e) { if (aliveRef.current) { setBtErr(e.message || 'Backtest failed.'); setBtRes(null); } }
    if (aliveRef.current) setBtLoading(false);
  }
  function openBacktest() { setBtOpen(true); setBtRes(null); setBtErr(''); runBt(cfgDays || 7); }
  const closeBt = () => { setBtOpen(false); };
  useEffect(() => { if (!btOpen) return undefined; const h = (e) => { if (e.key === 'Escape') setBtOpen(false); }; window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [btOpen]);

  async function confirmStart() {
    if (deploying || !cfg) return; setDeploying(true); setDeployErr('');
    let intentFp = '';
    try {
      // GRID-67: re-fetch price/filters/balances and re-validate at confirm.
      const fresh = await fetchSymbolContext(symbol);
      const freshPrice = n(fresh?.price);
      const freshPrev = previewSpot(cfg, freshPrice, fresh?.filters || {});
      const freshMode = fresh?.activeKind || (fresh?.connected ? 'live' : (fresh?.demoAvailable ? 'demo' : 'none'));
      if (!(freshPrice > 0) || !(freshPrice > n(cfg.lowerPrice) && freshPrice < n(cfg.upperPrice))) throw new Error('Price moved outside the grid range — review the range before deploying.');
      if (!fresh?.filters || freshPrev.specsMissing || freshPrev.duplicateLevels) throw new Error('Market filters are unavailable or levels collapse at the current tick — deployment blocked.');
      if (freshMode === 'none' || !fresh?.balances) throw new Error('Could not verify your execution account balance — deployment blocked.');
      const needQuote = cfg.fundingMode === 'both' ? n(freshPrev.quoteBudget) : n(cfg.investmentAmount);
      if (needQuote > n(fresh.balances.quoteFree) + 0.01) throw new Error('Available quote balance changed and no longer covers this grid.');
      if (cfg.fundingMode === 'both' && n(freshPrev.baseQty) > n(fresh.balances.baseFree) + 1e-9) throw new Error('Available base balance changed and no longer covers the sell side.');
      const payload = {
        spotGrid: true, symbol, lowerPrice: n(cfg.lowerPrice), upperPrice: n(cfg.upperPrice), gridCount: Math.round(n(cfg.gridCount)), gridMode: cfg.gridMode,
        investmentAmount: n(cfg.investmentAmount), feeRate: FEE_RATE, fundingMode: cfg.fundingMode,
        takeProfitEnabled: !!cfg.takeProfitEnabled, takeProfitPrice: cfg.takeProfitEnabled ? n(cfg.takeProfitPrice) : 0,
        stopLossEnabled: !!cfg.stopLossEnabled, stopLossPrice: cfg.stopLossEnabled ? n(cfg.stopLossPrice) : 0,
        autoCloseEnabled: !!cfg.autoCloseEnabled, autoCloseHours: n(cfg.autoCloseHours) || 24, autoTopUpFees: !!cfg.autoTopUpFees,
        trailingUp: !!cfg.trailingUp, trailingDown: !!cfg.trailingDown,
        behaviorOnTp: cfg.behaviorOnTp, behaviorOnSl: cfg.behaviorOnSl, behaviorOnAutoClose: cfg.behaviorOnAutoClose,
        exchangeAccount: freshMode === 'demo' ? 'demo:paper' : 'binance:mainnet',
      };
      intentFp = intentFingerprint(payload);
      payload.idempotencyKey = getOrCreateIntentKey('grid-create', intentFp);
      const res = await api.post('/api/grid', payload);
      clearIntentKey('grid-create', intentFp);
      if (aliveRef.current) { setLiveBot(res.bot || null); setStep('live'); window.scrollTo({ top: 0, behavior: 'smooth' }); }
    } catch (e) { if (intentFp && !isUnknownOutcome(e)) clearIntentKey('grid-create', intentFp); if (aliveRef.current) setDeployErr(e.message || 'Could not start the grid bot.'); }
    if (aliveRef.current) setDeploying(false);
  }
  function goBackFromConfigure() { if (review) { setReview(false); return; } if (editing) { setEditing(false); setPickTarget(null); return; } setStep('market'); setDeployErr(''); }

  const cs = splitSym(symbol || manualSymbol);
  const showGrids = step === 'configure' && prev && prev.levels.length > 0;
  const chartLevels = showGrids ? prev.levels : [];
  const chartTp = showGrids && cfg.takeProfitEnabled ? n(cfg.takeProfitPrice) : 0;
  const chartSl = showGrids && cfg.stopLossEnabled ? n(cfg.stopLossPrice) : 0;
  const gridOverlay = showGrids ? { levels: chartLevels, tp: chartTp, sl: chartSl, upper: n(cfg.upperPrice), lower: n(cfg.lowerPrice), price: n(ctx.price), tickSize: n(ctx.filters?.tickSize) || 0.01, showGrids: true } : null;

  // Account state comes from /api/grid/spot/context: a connected live Binance
  // account is the only selectable account; otherwise an existing Scanr Demo
  // account is the current, enabled account.
  const acctMode = account.activeKind || (account.connected ? 'live' : (account.demoAvailable ? 'demo' : 'none'));
  const isLiveAcct = acctMode === 'live'; const isDemoAcct = acctMode === 'demo';
  const hasAcctBalance = isLiveAcct || isDemoAcct;
  const acctLabel = isDemoAcct ? 'Scanr Demo' : 'Binance Spot';
  const acctSub = isDemoAcct ? 'Paper trading · virtual balance' : 'Binance';
  const acctQuote = account.balances?.quoteAsset || cs.quote;
  const availableQuote = account.balances ? n(account.balances.quoteFree) : 0;
  const chips = [500, 1000, 2000]; const availChip = hasAcctBalance && availableQuote > 0 ? Math.floor(availableQuote) : 0;
  if (availChip > 0 && !chips.includes(availChip)) chips.push(availChip);

  const tpPct = price > 0 && n(cfg?.takeProfitPrice) > 0 ? (n(cfg.takeProfitPrice) / price - 1) * 100 : 0;
  const slPct = price > 0 && n(cfg?.stopLossPrice) > 0 ? (n(cfg.stopLossPrice) / price - 1) * 100 : 0;

  function renderAccountPop() {
    if (!acctOpen) return null;
    const liveActive = isLiveAcct || acctMode === 'none';
    return (
      <div className="gs-acct-pop" role="dialog" aria-label="Choose account">
        <div className="gs-acct-tabs">
          <button type="button" className={liveActive ? 'is-active' : ''} disabled={!isLiveAcct} title={!isLiveAcct && isDemoAcct ? 'Live account is not connected' : undefined}>Live</button>
          <button type="button" className={isDemoAcct ? 'is-active' : ''} disabled={!isDemoAcct} title={!isDemoAcct ? (isLiveAcct ? 'Demo is disabled while a live account is connected' : 'No Scanr Demo account connected') : undefined}>Demo</button>
        </div>
        <div className="gs-acct-row" aria-current="true">
          <i className="fa-solid fa-check gs-acct-check" />
          <CoinIcon symbol={isDemoAcct ? 'USDT' : 'BTC'} size={34} />
          <div><strong>{acctLabel}</strong><small>{acctSub}</small></div>
          <span className="gs-acct-bal">{hasAcctBalance ? `≈ ${fmtNum(availableQuote, 2)} ${acctQuote}` : 'Not connected'}</span>
        </div>
        <div className="gs-acct-note">{isDemoAcct ? 'Paper trading on live market prices with your Scanr Demo virtual balance — no real funds are used.' : isLiveAcct ? 'Live Binance Spot balances are used for this grid. Only one grid per market per account is allowed.' : 'Connect Binance in Settings → Integrations to run a live spot grid. You can still build and backtest it now.'}</div>
      </div>
    );
  }

  function renderMarketStep() {
    const q = marketQuery.trim().toUpperCase();
    const filtered = MARKETS.filter((m) => !q || m.includes(q) || splitSym(m).pair.includes(q));
    const shownPresets = presets ? (showAllPresets ? presets : presets.slice(0, 6)) : [];
    return (
      <>
        <div className="gs-panel-title"><button type="button" className="gs-back" onClick={onClose} aria-label="Back to bots"><i className="fa-solid fa-chevron-left" /></button>Select market</div>
        <div className="gs-account-wrap">
          <button type="button" className="gs-account-card" onClick={() => setAcctOpen((v) => !v)} aria-expanded={acctOpen}>
            <CoinIcon symbol={isDemoAcct ? 'USDT' : 'BTC'} size={42} />
            <span className="gs-acct-main"><strong>{acctLabel}</strong><small>{acctSub}</small></span>
            <span className="gs-acct-val">{hasAcctBalance ? `${fmtNum(availableQuote, 2)} ${acctQuote}` : 'Not connected'}</span>
          </button>
          {renderAccountPop()}
        </div>
        <div className="gs-seg gs-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={marketTab === 'picks'} className={marketTab === 'picks' ? 'is-active' : ''} onClick={() => setMarketTab('picks')}>Grid picks</button>
          <button type="button" role="tab" aria-selected={marketTab === 'manual'} className={marketTab === 'manual' ? 'is-active' : ''} onClick={() => setMarketTab('manual')}>Choose manually</button>
        </div>
        {marketTab === 'picks' ? (
          <>
            <div className="gs-label">Backtest risk level <InfoDot text={INFO.risk} /></div>
            <div className="gs-risk-row" role="radiogroup" aria-label="Backtest risk level">
              {[['low', '1', 'Low'], ['medium', '2', 'Medium'], ['high', '3', 'High']].map(([id, numText, label]) => (
                <button key={id} type="button" role="radio" aria-checked={risk === id} className={`gs-risk${risk === id ? ' is-active' : ''}`} onClick={() => setRisk(id)}>
                  <span className="gs-risk-num">{numText}</span><span className="gs-risk-label">{label}</span>
                </button>
              ))}
            </div>
            <div className="gs-label gs-results-label">BACKTEST RESULTS</div>
            {picksLoading && <div className="gs-loading"><i className="fa-solid fa-circle-notch fa-spin" /> Loading suggestions…</div>}
            {!picksLoading && picksErr && <div className="gs-err-box">{picksErr} <button type="button" className="gs-link" onClick={() => loadPicks(risk)}>Retry</button></div>}
            {!picksLoading && !picksErr && picks && picks.length === 0 && <div className="gs-empty">No suggestions found for these criteria.</div>}
            {!picksLoading && picks && picks.length > 0 && (
              <div className="gs-list">
                {picks.map((p) => (
                  <button key={p.symbol} type="button" className="gs-list-card" onClick={() => choosePick(p)}>
                    <CoinIcon symbol={p.symbol} size={34} />
                    <span className="gs-list-main"><strong>{splitSym(p.symbol).pair}</strong><small>{fmtPrice(p.price)} USDT · {p.gridCount} grids</small></span>
                    <span className="gs-list-right"><small>Median PnL</small><strong className={p.medianPnl >= 0 ? 'up' : 'down'}>{fmtSignedPct(p.medianPnl)}</strong><em>4 × 7d · {p.windowsHeld}/{p.windowsTotal} held</em></span>
                  </button>
                ))}
              </div>
            )}
          </>
        ) : (
          <>
            <div className="gs-label">Pick a market</div>
            <div className="gs-market-wrap">
              <button type="button" className="gs-select" onClick={() => { setMarketOpen((v) => !v); setMarketQuery(''); }} aria-expanded={marketOpen}>
                <CoinIcon symbol={manualSymbol} size={24} /><strong>{splitSym(manualSymbol).pair}</strong><i className="fa-solid fa-chevron-down gs-select-caret" />
              </button>
              {marketOpen && (
                <div className="gs-market-pop" role="dialog" aria-label="Search markets">
                  <div className="gs-search"><i className="fa-solid fa-magnifying-glass" /><input autoFocus value={marketQuery} onChange={(e) => setMarketQuery(e.target.value)} placeholder="Search markets" /></div>
                  <div className="gs-market-list">
                    {filtered.map((m) => (
                      <button key={m} type="button" className={`gs-market-row${m === manualSymbol ? ' is-sel' : ''}`} onClick={() => { setManualSymbol(m); setMarketOpen(false); }}>
                        <i className="fa-solid fa-check gs-market-check" /><CoinIcon symbol={m} size={24} /><span>{splitSym(m).pair}</span>
                      </button>
                    ))}
                    {filtered.length === 0 && <div className="gs-empty">No spot market matches “{marketQuery}”.</div>}
                  </div>
                </div>
              )}
            </div>
            <button type="button" className="gs-btn-outline gs-wide" onClick={startManual} disabled={loadingSymbol}>{loadingSymbol ? 'Loading market…' : 'Setup manually'}</button>
            <div className="gs-label">Backtest period</div>
            <div className="gs-seg">
              {[[7, '7 days'], [14, '14 days'], [30, '30 days']].map(([d, label]) => (
                <button key={d} type="button" className={days === d ? 'is-active' : ''} onClick={() => setDays(d)}>{label}</button>
              ))}
            </div>
            <div className="gs-label gs-results-label">BACKTEST RESULTS</div>
            {presetsLoading && <div className="gs-loading"><i className="fa-solid fa-circle-notch fa-spin" /> Running backtests on {splitSym(manualSymbol).pair}…</div>}
            {!presetsLoading && presetsErr && <div className="gs-err-box">{presetsErr} <button type="button" className="gs-link" onClick={() => loadPresets(manualSymbol, days)}>Retry</button></div>}
            {!presetsLoading && !presetsErr && presets && presets.length === 0 && <div className="gs-empty">No backtest setups found for this market right now.</div>}
            {!presetsLoading && presets && presets.length > 0 && (
              <div className="gs-list">
                {shownPresets.map((p) => (
                  <button key={p.id} type="button" className="gs-list-card gs-preset-card" onClick={() => choosePreset(p, manualSymbol)}>
                    <span className="gs-list-main"><strong>{p.strategy}</strong><small>Grids: {p.gridCount} <span className="gs-dot">·</span> Grid PnL: <b className={p.gridPnlPct >= 0 ? 'up' : 'down'}>{fmtSignedPct(p.gridPnlPct)}</b></small></span>
                    <span className="gs-list-right"><small>Net PnL</small><strong className={p.netPnlPct >= 0 ? 'up' : 'down'}>{fmtSignedPct(p.netPnlPct)}</strong></span>
                  </button>
                ))}
                {presets.length > 6 && !showAllPresets && <button type="button" className="gs-link gs-show-more" onClick={() => setShowAllPresets(true)}>Show more</button>}
                {presets.length > 6 && showAllPresets && <button type="button" className="gs-link gs-show-more" onClick={() => setShowAllPresets(false)}>Show less</button>}
              </div>
            )}
          </>
        )}
      </>
    );
  }

  function settingRows() {
    if (!cfg || !prev) return null;
    return (
      <>
        <div className="gs-kv"><span>Price range</span><strong>{fmtT(cfg.lowerPrice)} <i className="fa-solid fa-arrow-right gs-arrow" /> {fmtT(cfg.upperPrice)}</strong></div>
        <div className="gs-kv"><span>Grids</span><strong>{Math.round(n(cfg.gridCount))} <small>({prev.stepPct.toFixed(2)}% per step after fees)</small></strong></div>
        {cfg.takeProfitEnabled && <div className="gs-kv"><span><i className="fa-solid fa-arrow-up-right-from-square gs-tp-ic" /> Take profit</span><strong>{fmtPrice(n(cfg.takeProfitPrice))}</strong></div>}
        {cfg.stopLossEnabled && <div className="gs-kv"><span><i className="fa-solid fa-arrow-down-right-from-square gs-sl-ic" /> Stop loss</span><strong>{fmtPrice(n(cfg.stopLossPrice))}</strong></div>}
        {cfg.autoCloseEnabled && <div className="gs-kv"><span><i className="fa-regular fa-clock gs-muted-ic" /> Auto-close</span><strong>{Math.round(n(cfg.autoCloseHours))}h</strong></div>}
        {cfg.autoTopUpFees && <div className="gs-kv"><span><i className="fa-solid fa-coins gs-gold-ic" /> Auto top-up for fees</span><strong>Yes</strong></div>}
        <div className="gs-kv"><span>Mode</span><strong>{cfg.trailingUp || cfg.trailingDown ? `${cfg.gridMode === 'arithmetic' ? 'Arithmetic' : 'Geometric'} · Trailing ${cfg.trailingUp && cfg.trailingDown ? 'up & down' : cfg.trailingUp ? 'up' : 'down'}` : (cfg.gridMode === 'arithmetic' ? 'Arithmetic' : 'Geometric')}</strong></div>
        {cfg.fundingMode === 'both' && <div className="gs-kv"><span>Fund with</span><strong>{cs.quote} + {cs.base} (both)</strong></div>}
      </>
    );
  }

  function renderFundingCard() {
    const inv = n(cfg.investmentAmount);
    return (
      <div className="gs-card gs-fund-card">
        <div className="gs-fund-top">
          <div className="gs-fund-label">Fund with <InfoDot text={INFO.investCoin} /></div>
          <div className="gs-seg gs-fund-seg">
            <button type="button" className={cfg.fundingMode === 'quote' ? 'is-active' : ''} onClick={() => setC('fundingMode', 'quote')}>{cs.quote}</button>
            <button type="button" className={cfg.fundingMode === 'both' ? 'is-active' : ''} onClick={() => setC('fundingMode', 'both')}>{cs.quote} + {cs.base}</button>
          </div>
        </div>
        <div className="gs-fund-head"><div className="gs-fund-label">Investment <InfoDot text={INFO.investment} /></div><div className="gs-avail"><small>Available: <b>{hasAcctBalance ? `≈ ${fmtNum(availableQuote, 2)} ${acctQuote}` : 'connect Binance'}</b></small>{hasAcctBalance && account.balances && cfg.fundingMode === 'both' && <small className="gs-avail-sub">{fmtNum(availableQuote, 3)} {acctQuote} + {fmtNum(account.balances.baseFree, 4)} {cs.base}</small>}</div></div>
        <label className="gs-invest-row"><input type="text" inputMode="decimal" value={cfg.investmentAmount === 0 || cfg.investmentAmount === '0' ? '' : cfg.investmentAmount} placeholder="0" onChange={(e) => { const v = e.target.value.replace(/[^0-9.]/g, ''); setC('investmentAmount', v === '' ? 0 : v); }} aria-label="Investment amount" /><span>{cs.quote}</span></label>
        <div className="gs-chips">
          {chips.map((c) => <button key={c} type="button" className={inv === c ? 'is-active' : ''} onClick={() => setC('investmentAmount', c)}>{c.toLocaleString('en-US')}</button>)}
        </div>
        {cfg.fundingMode === 'both' && <p className="gs-fund-hint">Your {cs.base} counts toward the investment — the bot places sell orders from it right away instead of buying first.</p>}
        <div className="gs-min-row"><span>Min. size: {fmtNum(prev?.minInvestment || 0)} {cs.quote}</span></div>
        {errors.length > 0 && <div className="gs-err-box" role="alert">{errors.map((e, i) => <div key={i}>{e}</div>)}</div>}
      </div>
    );
  }

  function renderEditParams() {
    const selStyle = (field) => ({ onChange: () => {}, value: '' });
    return (
      <div className="gs-card gs-param-card">
        <div className="gs-card-head"><strong>Parameters</strong><button type="button" className="gs-clear" onClick={clearAllParams}><i className="fa-solid fa-eraser" /> Clear all</button></div>
        <div className="gs-field-label">Price range <InfoDot text={INFO.priceRange} /></div>
        <div className="gs-range-row">
          <div className={`gs-input-box${pickTarget === 'lowerPrice' ? ' is-picking' : ''}`}>
            <button type="button" className="gs-eye" aria-label="Pick lower price from chart" title="Pick lower price from chart" onClick={() => setPickTarget(pickTarget === 'lowerPrice' ? null : 'lowerPrice')}><i className="fa-solid fa-eye-dropper" /></button>
            <input inputMode="decimal" value={cfg.lowerPrice} onChange={(e) => setC('lowerPrice', e.target.value.replace(/[^0-9.]/g, ''))} aria-label="Lower price" />
          </div>
          <span className="gs-range-dash">–</span>
          <div className={`gs-input-box${pickTarget === 'upperPrice' ? ' is-picking' : ''}`}>
            <button type="button" className="gs-eye" aria-label="Pick upper price from chart" title="Pick upper price from chart" onClick={() => setPickTarget(pickTarget === 'upperPrice' ? null : 'upperPrice')}><i className="fa-solid fa-eye-dropper" /></button>
            <input inputMode="decimal" value={cfg.upperPrice} onChange={(e) => setC('upperPrice', e.target.value.replace(/[^0-9.]/g, ''))} aria-label="Upper price" />
          </div>
        </div>
        <div className="gs-field-label">Grid quantity (2-100) <InfoDot text={INFO.grids} /></div>
        <div className="gs-input-box gs-grid-qty"><input inputMode="numeric" value={cfg.gridCount} onChange={(e) => setC('gridCount', e.target.value.replace(/[^0-9]/g, ''))} aria-label="Grid quantity" /><small>{prev ? prev.stepPct.toFixed(2) : '0.00'}% per grid after fees</small></div>

        <div className="gs-toggle-row">
          <button type="button" role="switch" aria-checked={!!cfg.takeProfitEnabled} aria-label="Take profit" className={`gs-switch${cfg.takeProfitEnabled ? ' is-on' : ''}`} onClick={onToggleTp}><span /></button>
          <i className="fa-solid fa-arrow-up-right-from-square gs-tp-ic" /><span className="gs-toggle-text">Take profit</span><InfoDot text={INFO.takeProfit} />
        </div>
        {cfg.takeProfitEnabled && (
          <div className={`gs-input-box gs-level-input${pickTarget === 'takeProfitPrice' ? ' is-picking' : ''}`}>
            <button type="button" className="gs-eye" aria-label="Pick take profit from chart" onClick={() => setPickTarget(pickTarget === 'takeProfitPrice' ? null : 'takeProfitPrice')}><i className="fa-solid fa-eye-dropper" /></button>
            <input inputMode="decimal" value={cfg.takeProfitPrice} onChange={(e) => setC('takeProfitPrice', e.target.value.replace(/[^0-9.]/g, ''))} aria-label="Take profit price" />
            <small className={tpPct >= 0 ? 'up' : 'down'}>{fmtSignedPct(tpPct)}</small>
          </div>
        )}
        <div className="gs-toggle-row">
          <button type="button" role="switch" aria-checked={!!cfg.stopLossEnabled} aria-label="Stop loss" className={`gs-switch${cfg.stopLossEnabled ? ' is-on' : ''}`} onClick={onToggleSl}><span /></button>
          <i className="fa-solid fa-arrow-down-right-from-square gs-sl-ic" /><span className="gs-toggle-text">Stop loss</span><InfoDot text={INFO.stopLoss} />
        </div>
        {cfg.stopLossEnabled && (
          <div className={`gs-input-box gs-level-input${pickTarget === 'stopLossPrice' ? ' is-picking' : ''}`}>
            <button type="button" className="gs-eye" aria-label="Pick stop loss from chart" onClick={() => setPickTarget(pickTarget === 'stopLossPrice' ? null : 'stopLossPrice')}><i className="fa-solid fa-eye-dropper" /></button>
            <input inputMode="decimal" value={cfg.stopLossPrice} onChange={(e) => setC('stopLossPrice', e.target.value.replace(/[^0-9.]/g, ''))} aria-label="Stop loss price" />
            <small className={slPct >= 0 ? 'up' : 'down'}>{fmtSignedPct(slPct)}</small>
          </div>
        )}
        <div className="gs-toggle-row">
          <button type="button" role="switch" aria-checked={!!cfg.autoCloseEnabled} aria-label="Auto-close" className={`gs-switch${cfg.autoCloseEnabled ? ' is-on' : ''}`} onClick={() => toggleField('autoCloseEnabled')}><span /></button>
          <i className="fa-regular fa-clock gs-muted-ic" /><span className="gs-toggle-text">Auto-close</span><InfoDot text={INFO.autoClose} />
        </div>
        {cfg.autoCloseEnabled && (
          <div className="gs-input-box gs-level-input gs-autoclose-box">
            <i className="fa-regular fa-clock gs-muted-ic" />
            <input inputMode="decimal" value={cfg.autoCloseHours} onChange={(e) => setC('autoCloseHours', e.target.value.replace(/[^0-9.]/g, ''))} aria-label="Auto-close hours" />
            <small>hours after start</small>
          </div>
        )}
        <div className="gs-toggle-row">
          <button type="button" role="switch" aria-checked={!!cfg.autoTopUpFees} aria-label="Auto top-up for fees" className={`gs-switch${cfg.autoTopUpFees ? ' is-on' : ''}`} onClick={() => toggleField('autoTopUpFees')}><span /></button>
          <i className="fa-solid fa-coins gs-gold-ic" /><span className="gs-toggle-text">Auto top-up for fees</span><InfoDot text={INFO.feeTopUp} />
        </div>
        {cfg.autoTopUpFees && <p className="gs-inline-hint">Whenever trading fees leave a sell order short of {cs.base}, the bot buys the small shortfall at market automatically.</p>}
        <div className="gs-adv-head">
          <button type="button" className={`gs-adv-toggle${advancedOpen ? ' is-open' : ''}`} onClick={() => setAdvancedOpen((v) => !v)} aria-expanded={advancedOpen}>Advanced settings <i className="fa-solid fa-chevron-down" /></button>
          <span className="gs-min-inline">Min. size: {fmtNum(prev?.minInvestment || 0)} {cs.quote}</span>
        </div>
        {advancedOpen && (
          <div className="gs-adv-panel">
            <div className="gs-toggle-row">
              <button type="button" role="switch" aria-checked={!!cfg.trailingUp} aria-label="Trailing up" className={`gs-switch${cfg.trailingUp ? ' is-on' : ''}`} onClick={() => toggleField('trailingUp')}><span /></button>
              <i className="fa-solid fa-arrow-trend-up gs-gold-ic" /><span className="gs-toggle-text">Trailing up</span><InfoDot text={INFO.trailing} />
            </div>
            <div className="gs-toggle-row">
              <button type="button" role="switch" aria-checked={!!cfg.trailingDown} aria-label="Trailing down" className={`gs-switch${cfg.trailingDown ? ' is-on' : ''}`} onClick={() => toggleField('trailingDown')}><span /></button>
              <i className="fa-solid fa-arrow-trend-down gs-gold-ic" /><span className="gs-toggle-text">Trailing down</span><InfoDot text={INFO.trailing} />
            </div>
            <label className="gs-select-row"><span>Scale type <InfoDot text={INFO.scaleType} /></span>
              <select value={cfg.gridMode} onChange={(e) => setC('gridMode', e.target.value)} aria-label="Scale type"><option value="geometric">Geometric</option><option value="arithmetic">Arithmetic</option></select>
            </label>
            <label className="gs-select-row"><span>Behavior on TP <InfoDot text={INFO.behaviorTp} /></span>
              <select value={cfg.behaviorOnTp} onChange={(e) => setC('behaviorOnTp', e.target.value)} aria-label="Behavior on TP"><option value="convert_quote">Convert to {cs.quote}</option><option value="convert_base">Convert to {cs.base}</option><option value="cancel">Cancel all orders</option></select>
            </label>
            <label className="gs-select-row"><span>Behavior on SL <InfoDot text={INFO.behaviorSl} /></span>
              <select value={cfg.behaviorOnSl} onChange={(e) => setC('behaviorOnSl', e.target.value)} aria-label="Behavior on SL"><option value="convert_quote">Convert to {cs.quote}</option><option value="convert_base">Convert to {cs.base}</option><option value="cancel">Cancel all orders</option></select>
            </label>
            {cfg.autoCloseEnabled && (
              <label className="gs-select-row"><span>Behavior on Auto close</span>
                <select value={cfg.behaviorOnAutoClose} onChange={(e) => setC('behaviorOnAutoClose', e.target.value)} aria-label="Behavior on Auto close"><option value="convert_quote">Convert to {cs.quote}</option><option value="convert_base">Convert to {cs.base}</option><option value="cancel">Cancel all orders</option></select>
              </label>
            )}
            {[cfg.behaviorOnTp, cfg.behaviorOnSl, cfg.behaviorOnAutoClose].some((b) => b === 'convert_base' || b === 'cancel') && (
              <p className="gs-inline-hint"><i className="fa-solid fa-triangle-exclamation" /> Kept base inventory becomes unmanaged after the bot stops; restarting or deleting may be blocked until you sell or move it.</p>
            )}
          </div>
        )}
      </div>
    );
  }

  function renderReviewCard() {
    const alloc = prev;
    return (
      <div className="gs-card gs-review-card">
        <div className="gs-config-acct gs-review-acct"><CoinIcon symbol={cs.base} size={34} /><div className="gs-config-acct-main"><strong>{isDemoAcct ? 'Scanr Demo' : 'Binance'} {cs.pair}</strong><small>{isDemoAcct ? 'Scanr Demo · Paper trading' : isLiveAcct ? 'Binance Spot · Live' : 'Binance Spot · Preview'}</small></div></div>
        {settingRows()}
        <div className="gs-kv"><span>Investment <InfoDot text={INFO.investment} /></span><strong>{fmtUsdt(n(cfg.investmentAmount))}</strong></div>
        <div className="gs-alloc">
          <div className="gs-fund-label">Estimated initial allocation <InfoDot text={INFO.allocation} /></div>
          <div className="gs-alloc-bar" role="img" aria-label={`${cs.base} ${alloc ? alloc.baseAllocationPct.toFixed(2) : 0}% and ${cs.quote} ${alloc ? alloc.quoteAllocationPct.toFixed(2) : 0}%`}>
            <span className="gs-alloc-base" style={{ width: `${Math.max(0, Math.min(100, alloc ? alloc.baseAllocationPct : 0))}%` }} />
            <span className="gs-alloc-quote" style={{ width: `${Math.max(0, Math.min(100, alloc ? alloc.quoteAllocationPct : 0))}%` }} />
          </div>
          <div className="gs-alloc-legend"><span><i className="gs-dot-base" /> {cs.base} <b>{alloc ? alloc.baseAllocationPct.toFixed(2) : '0.00'}%</b></span><span><i className="gs-dot-quote" /> {cs.quote} <b>{alloc ? alloc.quoteAllocationPct.toFixed(2) : '0.00'}%</b></span></div>
        </div>
        {alloc && alloc.initialBuyQty > 0 && (
          <div className="gs-alloc-buy">To start, the grid bot will buy <b>{fmtNum(alloc.initialBuyQty, 6)} {cs.base}</b> at market price.</div>
        )}
        {deployErr && <div className="gs-err-box" role="alert">{deployErr}</div>}
      </div>
    );
  }

  function renderConfigureStep() {
    if (!cfg || !prev) return null;
    return (
      <>
        <div className="gs-panel-title"><button type="button" className="gs-back" onClick={goBackFromConfigure} aria-label="Back"><i className="fa-solid fa-chevron-left" /></button>{review ? 'Configure bot' : 'Configure bot'}</div>
        {!review && (
          <div className="gs-account-wrap">
            <div className="gs-config-acct">
              <CoinIcon symbol={cs.base} size={34} />
              <div className="gs-config-acct-main"><strong>{isDemoAcct ? 'Scanr Demo' : 'Binance'} {cs.pair}</strong><span className={`gs-spot-badge${isDemoAcct ? ' is-demo' : ''}`}>{isDemoAcct ? 'PAPER' : isLiveAcct ? 'SPOT' : 'PREVIEW'}</span><small>{isDemoAcct ? 'Scanr Demo · virtual balance' : 'Binance Spot'}</small></div>
              <button type="button" className="gs-change-acct" onClick={() => setAcctOpen((v) => !v)}>Change account</button>
            </div>
            {renderAccountPop()}
          </div>
        )}
        {review ? renderReviewCard() : (editing ? renderEditParams() : (
          <div className="gs-card gs-view-card">
            <div className="gs-card-head"><strong><i className="fa-solid fa-gear" /> Settings</strong></div>
            {settingRows()}
            <button type="button" className="gs-adjust" onClick={() => { setEditing(true); setPickTarget(null); }}><i className="fa-solid fa-pen" /> Adjust parameters</button>
          </div>
        ))}
        {!review && renderFundingCard()}
      </>
    );
  }

  function renderBtModal() {
    if (!btOpen) return null;
    const m = btRes?.metrics;
    const curve = btRes?.curve || [];
    let path = ''; let minV = 0; let maxV = 0;
    if (curve.length > 1) {
      const vals = curve.map((p) => Number(p.v)); minV = Math.min(...vals, 0); maxV = Math.max(...vals, 0);
      const span = maxV - minV || 1; const W = 720; const H = 140;
      path = curve.map((p, i) => `${i === 0 ? 'M' : 'L'}${((i / (curve.length - 1)) * W).toFixed(1)} ${(H - ((p.v - minV) / span) * H).toFixed(1)}`).join(' ');
    }
    const daysLabel = { 7: 'Last 7 days', 14: 'Last 14 days', 30: 'Last 30 days' };
    const rangeText = btRes ? `${fmtDate(btRes.from)} – ${fmtDate(btRes.to)}` : '';
    return (
      <div className="gs-modal-bg" onMouseDown={(e) => { if (e.target === e.currentTarget) closeBt(); }}>
        <div className="gs-modal" role="dialog" aria-modal="true" aria-label="Backtest this setup">
          <button type="button" className="gs-modal-x" onClick={closeBt} aria-label="Close backtest"><i className="fa-solid fa-xmark" /></button>
          <h3>Backtest this setup</h3>
          <div className="gs-modal-sub">{symbol}</div>
          <p className="gs-modal-copy">Run your current price range, grid count and investment against past prices before the bot goes live.</p>
          <div className="gs-bt-summary">
            <div><small>Range</small><strong>{fmtT(cfg.lowerPrice)} <i className="fa-solid fa-arrow-right gs-arrow" /> {fmtT(cfg.upperPrice)}</strong></div>
            <div><small>Grids</small><strong>{Math.round(n(cfg.gridCount))}</strong></div>
            <div><small>Investment</small><strong>{fmtNum(n(cfg.investmentAmount))} {cs.quote}</strong></div>
          </div>
          <div className="gs-label">Test period</div>
          <div className="gs-seg">
            {[7, 14, 30].map((d) => <button key={d} type="button" className={btDays === d ? 'is-active' : ''} onClick={() => runBt(d)} disabled={btLoading}>{daysLabel[d]}</button>)}
          </div>
          {btLoading && <div className="gs-loading gs-bt-loading"><i className="fa-solid fa-circle-notch fa-spin" /> Running backtest on {symbol}…</div>}
          {!btLoading && btErr && <div className="gs-err-box">{btErr}</div>}
          {!btLoading && btRes && m && (
            <>
              <div className="gs-bt-result-head"><strong>Result</strong><span>{rangeText}</span></div>
              <div className="gs-bt-metrics">
                <div><small>Net PnL</small><strong className={m.netPnl >= 0 ? 'up' : 'down'}>{fmtNum(m.netPnl)} {cs.quote}</strong><em className={m.netPnlPct >= 0 ? 'up' : 'down'}>{fmtSignedPct(m.netPnlPct)}</em></div>
                <div><small>Grid profit</small><strong className={m.gridProfit >= 0 ? 'up' : 'down'}>{fmtNum(m.gridProfit)} {cs.quote}</strong></div>
                <div><small>Initial position profit</small><strong className={m.initialPositionProfit >= 0 ? 'up' : 'down'}>{fmtNum(m.initialPositionProfit)} {cs.quote}</strong></div>
                <div><small>Floating P&amp;L</small><strong className={m.floatingPnl >= 0 ? 'up' : 'down'}>{fmtNum(m.floatingPnl)} {cs.quote}</strong></div>
                <div><small>Max drawdown</small><strong className="down">-{fmtNum(Math.abs(m.maxDrawdownPct))}%</strong></div>
                <div><small>Buy / sell fills</small><strong>{m.buys} <span className="gs-muted">/</span> {m.sells}</strong></div>
                <div><small>Fees paid</small><strong>{fmtNum(m.feesPaid)} {cs.quote}</strong></div>
                {m.closedReason && m.closedReason !== 'period_end' && <div><small>Closed by</small><strong>{m.closedReason === 'take_profit' ? 'Take profit' : 'Stop loss'}</strong></div>}
              </div>
              {curve.length > 1 && (
                <div className="gs-bt-curve">
                  <small>Equity curve</small>
                  <svg viewBox="0 0 720 150" preserveAspectRatio="none" role="img" aria-label="Net P&L equity curve">
                    <line x1="0" x2="720" y1={140 - ((0 - minV) / (maxV - minV || 1)) * 140} y2={140 - ((0 - minV) / (maxV - minV || 1)) * 140} stroke="rgba(255,255,255,0.18)" strokeDasharray="3 4" />
                    <path d={path} fill="none" stroke={m.netPnl >= 0 ? '#45d5a2' : '#ff6d80'} strokeWidth="2" />
                  </svg>
                  <div className="gs-bt-curve-foot"><span>{fmtDate(btRes.from)}</span><span>Net P&amp;L across the tested window — <b className={m.netPnl >= 0 ? 'up' : 'down'}>{fmtNum(m.netPnl)} {cs.quote}</b></span><span>{fmtDate(btRes.to)}</span></div>
                </div>
              )}
            </>
          )}
          <div className="gs-modal-foot"><button type="button" className="gs-btn-ghost" onClick={closeBt}>Close</button></div>
        </div>
      </div>
    );
  }

  function renderLive() {
    return (
      <div className="gs-live">
        <div className="gs-live-check"><i className="fa-solid fa-check" /></div>
        <h2>Grid bot is live</h2>
        <p>Your grid bot is up and running. Orders will be placed automatically as the market moves through your range.</p>
        <div className="gs-live-btns">
          <button type="button" className="gs-btn-ghost" onClick={onClose}>Back to bots</button>
          <button type="button" className="gs-btn-primary gs-open-bot" onClick={() => onDeployed?.('grid', liveBot?._id ? String(liveBot._id) : '')}>Open bot</button>
        </div>
      </div>
    );
  }

  return (
    <div className="gs-page">
      <div className="gs-head">
        <button type="button" className="gs-head-back" onClick={onClose}><i className="fa-solid fa-arrow-left" /> Bots</button>
        <div className="gs-head-title"><span className="gs-head-ic"><i className="fa-solid fa-border-all" /></span><strong>Grid bot</strong><span className="gs-head-pill">{isDemoAcct ? 'Scanr Demo' : 'Binance Spot'}</span><span className="gs-head-sub">Buy low, sell high in ranging markets</span></div>
      </div>
      <div className="gs-layout">
        <section className="gs-chart-card" aria-label="Market chart">
          {viewSymbol ? (
            <div className="gs-term-chart">
              <ScanrChart
                symbol={viewSymbol}
                feed={SPOT_LIVE_FEED}
                forcedTimeframe="1h"
                gridOverlay={gridOverlay}
                onGridLevelChange={showGrids ? handleGridLevelChange : null}
                pickPrice={!!pickTarget}
                onPickPrice={handlePickPrice}
              />
              {pickTarget && <div className="sgc-pick-hint" role="status"><i className="fa-solid fa-crosshairs" /> Click the Terminal chart to pick the {pickTarget === 'lowerPrice' ? 'lower price' : pickTarget === 'upperPrice' ? 'upper price' : pickTarget === 'takeProfitPrice' ? 'take profit' : 'stop loss'} · Esc to cancel</div>}
            </div>
          ) : (
            <div className="sgc-empty gs-empty-chart">
              <div className="sgc-empty-art" aria-hidden="true"><i className="fa-solid fa-chart-column" /></div>
              <p className="sgc-empty-no">No market selected</p>
              <p className="sgc-empty-sub">Select a market to view the candlestick chart and start building your grid bot.</p>
            </div>
          )}
          {step === 'configure' && showGrids && (
            <div className="gs-chart-legend">
              <span><i className="gs-lg buy" /> Buy orders {prev.buys}</span>
              <span><i className="gs-lg sell" /> Sell orders {prev.sells}</span>
              {cfg.takeProfitEnabled && <span><i className="gs-lg tp" /> Take profit {fmtPrice(n(cfg.takeProfitPrice))}</span>}
              {cfg.stopLossEnabled && <span><i className="gs-lg sl" /> Stop loss {fmtPrice(n(cfg.stopLossPrice))}</span>}
              <span><i className="gs-lg price" /> Last {fmtPrice(price)}</span>
            </div>
          )}
        </section>
        <section className="gs-panel" aria-live="polite">
          {step === 'market' && renderMarketStep()}
          {step === 'configure' && renderConfigureStep()}
          {step === 'live' && renderLive()}
          {step === 'configure' && cfg && (
            <div className="gs-foot">
              {review ? (
                <button type="button" className="gs-btn-primary gs-wide gs-confirm" onClick={confirmStart} disabled={deploying || !valid}>{deploying ? <><i className="fa-solid fa-circle-notch fa-spin" /> Starting grid…</> : 'Confirm and start'}</button>
              ) : (
                <>
                  <button type="button" className="gs-btn-text gs-run-bt" onClick={openBacktest} disabled={!valid}><i className="fa-solid fa-flask" /> Run Backtest</button>
                  <button type="button" className="gs-btn-primary gs-continue" onClick={() => { if (!valid) return; setReview(true); setEditing(false); setPickTarget(null); }} disabled={!valid}>Continue</button>
                </>
              )}
            </div>
          )}
          {step === 'configure' && !review && deployErr && <div className="gs-err-box gs-foot-err" role="alert">{deployErr}</div>}
        </section>
      </div>
      {renderBtModal()}
    </div>
  );
}
