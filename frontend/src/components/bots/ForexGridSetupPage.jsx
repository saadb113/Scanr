import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client';
import CoinIcon from '../CoinIcon';
import ScanrChart from '../chart/ScanrChart';
import { createLiveFeed } from '../chart/liveChartFeed';
import { n, roundTick, defaultTpSl } from '../../utils/spotGridMath';
import {
  previewForex, fmtFxPrice, fmtMoney, fmtUsd, fmtSignedPct,
} from '../../utils/forexGridMath';
import { getOrCreateIntentKey, clearIntentKey, intentFingerprint, isUnknownOutcome } from '../../utils/orderIntent';
import './GridSetupPage.css';

const FX_MARKETS = ['EUR_USD', 'GBP_USD', 'AUD_USD', 'NZD_USD', 'XAU_USD', 'XAG_USD'];
const pairOf = (s) => {
  const u = String(s || '').toUpperCase();
  const [b, q] = u.split('_');
  if (b && q) return { base: b, quote: q, pair: `${b}/${q}` };
  return { base: u.slice(0, 3), quote: u.slice(3) || 'USD', pair: u };
};
const dpFor = (s) => {
  const u = String(s || '').toUpperCase();
  if (/^XAU_/.test(u)) return 2;
  if (/^XAG_/.test(u)) return 3;
  return 5;
};
const fxPrice = (v, s) => {
  const x = Number(v);
  if (!Number.isFinite(x) || x <= 0) return '—';
  const d = dpFor(s);
  return x.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
};
const fmtDate = (ms) => { try { return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); } catch { return ''; } };

const INFO = {
  account: 'OANDA Live is the execution account for forex grids. Build and backtest without it; connect OANDA in Settings → Integrations to deploy.',
  priceRange: 'Lower and upper bounds of the grid. The bot places buy orders below the current price and paired sell orders above, in this range.',
  grids: 'How many price levels sit across the range. More grids = smaller per-step profit but more fills. Each level trades whole units of the base currency.',
  takeProfit: 'Closes every open position at market and stops the bot when price reaches this level.',
  stopLoss: 'Closes every open position at market and stops the bot if price falls to this level.',
  autoClose: 'Stops the grid after this many hours regardless of profit or loss.',
  investment: 'Total USD capital allocated to the grid. Each level sizes its order from investment ÷ grids ÷ level price, rounded down to whole OANDA units.',
  direction: 'Long (formerly labelled Neutral) rests buy orders below the market and sells each fill one level higher. Short sells above the market and buys back one level lower.',
  scaleType: 'Arithmetic: grid levels are evenly spaced in price. Geometric: levels are evenly spaced by percentage.',
  behaviorTp: 'What happens to the open position when take profit triggers.',
  behaviorSl: 'What happens to the open position when stop loss triggers.',
  trailing: 'Lets the grid range move with price when the market breaks out of the range.',
  risk: 'Which backtested grid suggestions to show. Low: more grids, tuned to recent volatility. High: fewer grids and wider ranges. Each of the four 7-day windows is tested with the range volatility fitted just before that week started; the card shows the median Net PnL after spread on the investment needed for that setup.',
  capitalFx: 'Capital used if every initial entry order fills. The reserve stays free in your OANDA account.',
  spread: 'OANDA charges no commission on standard forex accounts; the cost is in the bid/ask spread. Backtests deduct half of the reference spread on every fill.',
};

function InfoDot({ text }) { return <span className="gs-info" title={text} aria-label={text}><i className="fa-solid fa-info" /></span>; }

const FOREX_LIVE_FEED = createLiveFeed({ exchange: 'oanda', category: 'forex', testnet: false });

export default function ForexGridSetupPage({ onClose, onDeployed }) {
  const [step, setStep] = useState('market'); // market | configure | live
  const [review, setReview] = useState(false);
  const [editing, setEditing] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [acctOpen, setAcctOpen] = useState(false);

  // OANDA context: live reference price, tick/min-size specs, account + USD balance
  const [ctx, setCtx] = useState({
    price: 0, filters: null, connected: false, balances: null, loading: true,
  });
  const [ctxErr, setCtxErr] = useState('');

  const [marketTab, setMarketTab] = useState('picks');
  const [risk, setRisk] = useState('medium');
  const [picks, setPicks] = useState(null); const [picksLoading, setPicksLoading] = useState(false); const [picksErr, setPicksErr] = useState('');
  const [manualSymbol, setManualSymbol] = useState('EUR_USD');
  const [marketOpen, setMarketOpen] = useState(false); const [marketQuery, setMarketQuery] = useState('');
  const [days, setDays] = useState(14);
  const [presets, setPresets] = useState(null); const [presetsLoading, setPresetsLoading] = useState(false); const [presetsErr, setPresetsErr] = useState(''); const [showAllPresets, setShowAllPresets] = useState(false);

  const [symbol, setSymbol] = useState('');
  const [cfg, setCfg] = useState(null);
  const [pickTarget, setPickTarget] = useState(null);
  const [loadingSymbol, setLoadingSymbol] = useState(false);
  const [marketErr, setMarketErr] = useState('');

  const [btOpen, setBtOpen] = useState(false); const [btDays, setBtDays] = useState(7); const [btRes, setBtRes] = useState(null); const [btLoading, setBtLoading] = useState(false); const [btErr, setBtErr] = useState('');
  const [cfgDays, setCfgDays] = useState(14);

  const [deploying, setDeploying] = useState(false); const [deployErr, setDeployErr] = useState('');
  const [liveBot, setLiveBot] = useState(null);
  const aliveRef = useRef(true);
  const picksReqRef = useRef(0);
  const presetsReqRef = useRef(0);
  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false; }; }, []);

  useEffect(() => {
    let alive = true;
    api.get('/api/grid/forex/context?symbol=EUR_USD')
      .then((d) => { if (alive) { setCtx(d); setCtxErr(''); } })
      .catch((e) => { if (alive) setCtxErr(e.message || 'Could not load the OANDA market.'); })
      .finally(() => { if (alive) setCtx((p) => ({ ...p, loading: false })); });
    return () => { alive = false; };
  }, []);

  const loadPicks = useCallback((r = risk) => {
    const seq = ++picksReqRef.current;
    setPicksLoading(true); setPicksErr('');
    api.get(`/api/grid/forex/picks?risk=${r}`)
      .then((d) => { if (aliveRef.current && seq === picksReqRef.current) setPicks(d.picks || []); })
      .catch((e) => { if (aliveRef.current && seq === picksReqRef.current) { setPicks([]); setPicksErr(e.message || 'Could not load Grid picks.'); } })
      .finally(() => { if (aliveRef.current && seq === picksReqRef.current) setPicksLoading(false); });
  }, [risk]);
  useEffect(() => { if (step === 'market' && marketTab === 'picks') { setPicks(null); loadPicks(risk); } }, [step, marketTab, risk, loadPicks]);

  const loadPresets = useCallback((sym = manualSymbol, d = days) => {
    const seq = ++presetsReqRef.current;
    setPresetsLoading(true); setPresetsErr('');
    api.get(`/api/grid/forex/presets?symbol=${encodeURIComponent(sym)}&days=${d}`)
      .then((res) => { if (aliveRef.current && seq === presetsReqRef.current) { setPresets(res.presets || []); setShowAllPresets(false); } })
      .catch((e) => { if (aliveRef.current && seq === presetsReqRef.current) { setPresets([]); setPresetsErr(e.message || 'Could not load backtest results.'); } })
      .finally(() => { if (aliveRef.current && seq === presetsReqRef.current) setPresetsLoading(false); });
  }, [manualSymbol, days]);
  useEffect(() => { if (step === 'market' && marketTab === 'manual') { setPresets(null); loadPresets(manualSymbol, days); } }, [step, marketTab, manualSymbol, days, loadPresets]);

  const viewSymbol = step === 'market' ? (marketTab === 'manual' ? manualSymbol : '') : symbol;

  async function fetchSymbolContext(sym) {
    const ctxRes = await api.get(`/api/grid/forex/context?symbol=${encodeURIComponent(sym)}`);
    setCtx(ctxRes); setCtxErr('');
    return ctxRes;
  }

  function cfgFromPreset(p, c) {
    const tick = n(c?.filters?.tickSize) || 0.00001;
    const price = n(c?.price);
    const d = defaultTpSl({ lowerPrice: p.lowerPrice, upperPrice: p.upperPrice, price: price || p.price, tickSize: tick });
    return {
      lowerPrice: p.lowerPrice, upperPrice: p.upperPrice, gridCount: p.gridCount || 15, gridMode: p.gridMode || 'arithmetic',
      takeProfitEnabled: p.takeProfitEnabled === true, takeProfitPrice: p.takeProfitEnabled === true ? (p.takeProfitPrice || d.takeProfitPrice) : 0,
      stopLossEnabled: p.stopLossEnabled === true, stopLossPrice: p.stopLossEnabled === true ? (p.stopLossPrice || d.stopLossPrice) : 0,
      autoCloseEnabled: false, autoCloseHours: 24, autoTopUpFees: false, trailingUp: false, trailingDown: false,
      behaviorOnTp: 'convert_quote', behaviorOnSl: 'convert_quote', behaviorOnAutoClose: 'convert_quote',
      fundingMode: 'quote', investmentAmount: n(p.investment) || 0, direction: 'long',
      interval: p.interval || null, lowerExit: n(p.lowerExit) || 0, upperExit: n(p.upperExit) || 0,
    };
  }
  function defaultCfg(c) {
    const price = n(c?.price); const tick = n(c?.filters?.tickSize) || 0.00001;
    const lowerPrice = roundTick(price * 0.96, tick); const upperPrice = roundTick(price * 1.04, tick);
    return {
      lowerPrice, upperPrice, gridCount: 15, gridMode: 'arithmetic',
      takeProfitEnabled: false, takeProfitPrice: 0, stopLossEnabled: false, stopLossPrice: 0,
      autoCloseEnabled: false, autoCloseHours: 24, autoTopUpFees: false, trailingUp: false, trailingDown: false,
      behaviorOnTp: 'convert_quote', behaviorOnSl: 'convert_quote', behaviorOnAutoClose: 'convert_quote',
      fundingMode: 'quote', investmentAmount: 0, direction: 'long', interval: null, lowerExit: 0, upperExit: 0,
    };
  }

  async function choosePreset(p, symOverride) {
    const sym = symOverride || p.symbol || manualSymbol;
    setLoadingSymbol(true); setMarketErr('');
    try {
      const c = await fetchSymbolContext(sym);
      if (!(n(c?.price) > 0)) throw new Error(`No live OANDA price for ${pairOf(sym).pair} right now. Try again in a moment.`);
      setSymbol(sym); setCfg(p._manual ? defaultCfg(c) : cfgFromPreset(p, c)); setCfgDays(p._manual ? days : (n(p.days) || days));
      setReview(false); setEditing(!!p._manual); setStep('configure'); setAdvancedOpen(false); setDeployErr(''); setPickTarget(null); setAcctOpen(false);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) {
      setMarketErr(e.message || 'Could not load this market.');
      if (marketTab === 'picks') setPicksErr(e.message || 'Could not load this market.'); else setPresetsErr(e.message || 'Could not load this market.');
    }
    setLoadingSymbol(false);
  }
  const choosePick = (pick) => choosePreset(pick, pick.symbol);
  const startManual = () => choosePreset({ _manual: true, gridCount: 15, gridMode: 'arithmetic', takeProfitEnabled: false, stopLossEnabled: false }, manualSymbol);

  const price = n(ctx.price);
  const tick = n(ctx.filters?.tickSize) || 0.00001;
  const prev = useMemo(() => (cfg ? previewForex(cfg, price, ctx.filters || {}) : null), [cfg, price, ctx.filters]);
  const fmtT = (v) => fmtFxPrice(roundTick(v, tick), tick);

  function setC(field, value) { setCfg((p) => ({ ...p, [field]: value })); setDeployErr(''); }
  function toggleField(field) {
    setCfg((p) => {
      const next = !p[field]; const q = { ...p, [field]: next };
      if (field === 'autoCloseEnabled' && next && !(n(q.autoCloseHours) > 0)) q.autoCloseHours = 24;
      return q;
    });
    setDeployErr('');
  }
  function clearAllParams() {
    if (!cfg) return;
    const d = defaultCfg(ctx);
    setCfg((p) => ({ ...d, investmentAmount: p.investmentAmount, direction: p.direction, gridMode: p.gridMode }));
    setDeployErr(''); setPickTarget(null);
  }
  // Direction-aware default exits: long/neutral take profit above the range and stop
  // loss below it; a short grid is mirrored (TP below the lower price, SL above the upper).
  function tpSlDefaults(p) {
    const d = defaultTpSl({ lowerPrice: p.lowerPrice, upperPrice: p.upperPrice, price, tickSize: tick });
    if (p.direction !== 'short') return d;
    const span = Math.max(n(p.upperPrice) - n(p.lowerPrice), tick);
    const pad = Math.max(span * 0.25, tick);
    return {
      takeProfitPrice: roundTick(Math.max(tick, n(p.lowerPrice) - pad), tick),
      stopLossPrice: roundTick(n(p.upperPrice) + pad, tick),
    };
  }
  function onToggleTp() {
    setCfg((p) => {
      if (p.takeProfitEnabled) return { ...p, takeProfitEnabled: false };
      const d0 = tpSlDefaults(p);
      return { ...p, takeProfitEnabled: true, takeProfitPrice: n(p.takeProfitPrice) > 0 ? p.takeProfitPrice : d0.takeProfitPrice };
    });
    setDeployErr('');
  }
  function onToggleSl() {
    setCfg((p) => {
      if (p.stopLossEnabled) return { ...p, stopLossEnabled: false };
      const d0 = tpSlDefaults(p);
      return { ...p, stopLossEnabled: true, stopLossPrice: n(p.stopLossPrice) > 0 ? p.stopLossPrice : d0.stopLossPrice };
    });
    setDeployErr('');
  }

  useEffect(() => {
    if (!pickTarget) return undefined;
    const h = (e) => { if (e.key === 'Escape') setPickTarget(null); };
    window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h);
  }, [pickTarget]);
  function handlePickPrice(v) {
    if (!pickTarget || !cfg) return;
    setC(pickTarget, roundTick(v, tick)); setPickTarget(null);
  }
  function handleGridLevelChange(kind, value) {
    if (!cfg || !(Number.isFinite(value) && value > 0)) return;
    const v = roundTick(value, tick);
    if (!(v > 0)) return;
    setCfg((p) => {
      const shortDir = p.direction === 'short';
      if (kind === 'upper') return v > n(p.lowerPrice) ? { ...p, upperPrice: v } : p;
      if (kind === 'lower') return v < n(p.upperPrice) ? { ...p, lowerPrice: v } : p;
      if (kind === 'tp') {
        const ok = shortDir ? (v > 0 && v < n(p.lowerPrice)) : (v > n(p.upperPrice));
        return ok ? { ...p, takeProfitPrice: v, takeProfitEnabled: true } : p;
      }
      if (kind === 'sl') {
        const ok = shortDir ? (v > n(p.upperPrice)) : (v < n(p.lowerPrice));
        return ok ? { ...p, stopLossPrice: v, stopLossEnabled: true } : p;
      }
      return p;
    });
    setDeployErr('');
  }

  const ps = pairOf(symbol || manualSymbol);

  const errors = useMemo(() => {
    const out = []; if (!cfg) return out;
    const lo = n(cfg.lowerPrice); const hi = n(cfg.upperPrice); const N = n(cfg.gridCount); const inv = n(cfg.investmentAmount);
    if (!(price > 0)) out.push(`Live price for ${ps.pair} is unavailable right now. Check your connection and try again.`);
    if (!(lo > 0) || !(hi > lo)) out.push('Grid range is invalid: lower price must be positive and below upper price.');
    else if (price > 0 && !(price > lo && price < hi)) out.push(`Current ${ps.pair} price ${fmtT(price)} is outside the grid range ${fmtT(lo)}–${fmtT(hi)}. Widen the range so it covers the market.`);
    if (!(Number.isFinite(N) && N >= 2 && N <= 100)) out.push('Grid quantity must be between 2 and 100.');
    const shortDir = cfg.direction === 'short';
    if (cfg.takeProfitEnabled) {
      if (shortDir) { if (!(n(cfg.takeProfitPrice) > 0 && n(cfg.takeProfitPrice) < lo)) out.push('For a short grid, take profit must be below the lower price.'); }
      else if (!(n(cfg.takeProfitPrice) > hi)) out.push('Take profit price must be higher than the upper price.');
    }
    if (cfg.stopLossEnabled) {
      if (shortDir) { if (!(n(cfg.stopLossPrice) > hi)) out.push('For a short grid, stop loss must be above the upper price.'); }
      else if (!(n(cfg.stopLossPrice) > 0 && n(cfg.stopLossPrice) < lo)) out.push('Stop loss price must be lower than the lower price.');
    }
    if (cfg.takeProfitEnabled && cfg.stopLossEnabled && n(cfg.takeProfitPrice) > 0 && n(cfg.stopLossPrice) > 0) {
      if (shortDir ? !(n(cfg.stopLossPrice) > n(cfg.takeProfitPrice)) : !(n(cfg.takeProfitPrice) > n(cfg.stopLossPrice))) {
        out.push(shortDir ? 'Stop loss must be above take profit.' : 'Take profit must be above stop loss.');
      }
    }
    if (cfg.autoCloseEnabled && !(n(cfg.autoCloseHours) >= 1)) out.push('Auto-close hours must be at least 1.');
    if (!ctx.filters || prev?.specsMissing) out.push('Instrument specs are unavailable for this pair — deployment is blocked until tick/lot/minimum specs load.');
    if (prev?.duplicateLevels) out.push('Grid levels collapse to the same tick-rounded price. Widen the range or reduce the grid quantity.');
    if (prev && lo > 0 && hi > lo && N >= 2 && N <= 100) {
      if (inv > 0 && inv < prev.minInvestment - 1e-9) out.push(`Investment below minimum — this grid needs at least ${fmtMoney(prev.minInvestment)} USD with ${Math.round(N)} grids, but your investment is ${fmtMoney(inv)} USD.`);
      const rounded = prev.levels.map((l) => Math.round(n(l.price) / tick) * tick);
      for (let i = 1; i < rounded.length; i += 1) {
        if (!(rounded[i] > rounded[i - 1])) { out.push('Grid levels collapse to the same tick-rounded price. Widen the range or reduce the grid quantity.'); break; }
      }
    }
    // GRID-12/45: execution account required; investment must fit available margin.
    const acctModeNow = ctx.activeKind || (ctx.connected ? 'live' : 'none');
    if (acctModeNow === 'none') out.push('Connect OANDA Live or create a Scanr Demo account before deploying — no execution account is selected.');
    else if (!ctx.balances) out.push('Could not verify your account balance — deployment is blocked until balances load.');
    else {
      const avail = n(ctx.balances.marginAvailable ?? ctx.balances.balance ?? 0);
      if (inv > avail + 0.01) out.push(`Not enough available balance: this grid needs ${fmtMoney(inv, 2)} USD, but ${fmtMoney(avail, 2)} USD is available. Lower the investment.`);
    }
    return out;
  }, [cfg, price, prev, ps.pair, tick, ctx]);
  const valid = !!cfg && price > 0 && n(cfg.investmentAmount) > 0 && errors.length === 0 && prev && n(cfg.lowerPrice) < n(cfg.upperPrice);

  async function runBt(d = btDays) {
    if (!cfg) return; setBtDays(d); setBtLoading(true); setBtErr('');
    try {
      const res = await api.post('/api/grid/forex/backtest', {
        symbol, direction: cfg.direction === 'short' ? 'short' : 'long',
        lowerPrice: n(cfg.lowerPrice), upperPrice: n(cfg.upperPrice), gridCount: Math.round(n(cfg.gridCount)), gridMode: cfg.gridMode,
        investmentAmount: n(cfg.investmentAmount), days: d, feeRate: n(ctx.filters?.feeRate),
        lowerExit: n(cfg.lowerExit) || 0, upperExit: n(cfg.upperExit) || 0,
        tickSize: tick, lotSize: n(ctx.filters?.lotSize) || 1,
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
  const closeBt = () => setBtOpen(false);
  useEffect(() => { if (!btOpen) return undefined; const h = (e) => { if (e.key === 'Escape') setBtOpen(false); }; window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [btOpen]);

  async function confirmStart() {
    if (deploying || !cfg) return; setDeploying(true); setDeployErr('');
    let intentFp = '';
    try {
      // GRID-67: re-fetch price/specs/balances and re-validate at confirm.
      const fresh = await fetchSymbolContext(symbol);
      const freshPrice = n(fresh?.price);
      const freshPrev = previewForex(cfg, freshPrice, fresh?.filters || {});
      const freshMode = fresh?.activeKind || (fresh?.connected ? 'live' : 'none');
      if (!(freshPrice > 0) || !(freshPrice > n(cfg.lowerPrice) && freshPrice < n(cfg.upperPrice))) throw new Error('Price moved outside the grid range — review the range before deploying.');
      if (!fresh?.filters || !freshPrev || freshPrev.specsMissing || freshPrev.duplicateLevels) throw new Error('Instrument specs are unavailable or levels collapse at the current tick — deployment blocked.');
      if (freshMode === 'none' || !fresh?.balances) throw new Error('Could not verify your execution account balance — deployment blocked.');
      const avail = n(fresh.balances.marginAvailable ?? fresh.balances.balance ?? 0);
      if (n(cfg.investmentAmount) > avail + 0.01) throw new Error('Available balance changed and no longer covers this grid investment.');
      const payload = {
        venue: 'oanda', exchangeAccount: freshMode === 'demo' ? 'demo:paper' : 'oanda:live', symbol, direction: cfg.direction === 'short' ? 'short' : 'long',
        lowerPrice: n(cfg.lowerPrice), upperPrice: n(cfg.upperPrice), gridCount: Math.round(n(cfg.gridCount)), gridMode: cfg.gridMode,
        investmentAmount: n(cfg.investmentAmount), feeRate: n(fresh.filters?.feeRate),
        takeProfitEnabled: !!cfg.takeProfitEnabled, takeProfitPrice: cfg.takeProfitEnabled ? n(cfg.takeProfitPrice) : 0,
        stopLossEnabled: !!cfg.stopLossEnabled, stopLossPrice: cfg.stopLossEnabled ? n(cfg.stopLossPrice) : 0,
        autoCloseEnabled: !!cfg.autoCloseEnabled, autoCloseHours: n(cfg.autoCloseHours) || 24,
        trailingUp: !!cfg.trailingUp, trailingDown: !!cfg.trailingDown,
        behaviorOnTp: cfg.behaviorOnTp, behaviorOnSl: cfg.behaviorOnSl, behaviorOnAutoClose: cfg.behaviorOnAutoClose,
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

  const cs = pairOf(symbol || manualSymbol);
  const showGrids = step === 'configure' && prev && prev.levels.length > 0;
  const chartLevels = showGrids ? prev.levels : [];
  const chartTp = showGrids && cfg.takeProfitEnabled ? n(cfg.takeProfitPrice) : 0;
  const chartSl = showGrids && cfg.stopLossEnabled ? n(cfg.stopLossPrice) : 0;
  const gridOverlay = showGrids ? {
    levels: chartLevels, tp: chartTp, sl: chartSl, upper: n(cfg.upperPrice), lower: n(cfg.lowerPrice), price: n(ctx.price), tickSize: tick, showGrids: true,
  } : null;

  // Same account rule as the crypto grid: a connected live account wins; otherwise
  // an existing Scanr Demo account is used for OANDA-style paper trading.
  const isLiveAcct = ctx.activeKind ? ctx.activeKind === 'live' : !!ctx.connected;
  const isDemoAcct = ctx.activeKind === 'demo';
  const hasAcctBalance = isLiveAcct || isDemoAcct;
  const available = n(ctx.balances?.marginAvailable ?? ctx.balances?.balance ?? 0);
  const acctLabel = isLiveAcct ? 'OANDA Live' : isDemoAcct ? 'Scanr Demo' : 'OANDA';
  const acctSub = isLiveAcct ? 'OANDA · USD account' : isDemoAcct ? 'OANDA-style paper · virtual USD' : 'Not connected · preview';
  const chips = [500, 1000, 2000]; const availChip = hasAcctBalance && available > 0 ? Math.floor(available) : 0;
  if (availChip > 0 && !chips.includes(availChip)) chips.push(availChip);

  const tpPct = price > 0 && n(cfg?.takeProfitPrice) > 0 ? (n(cfg.takeProfitPrice) / price - 1) * 100 : 0;
  const slPct = price > 0 && n(cfg?.stopLossPrice) > 0 ? (n(cfg.stopLossPrice) / price - 1) * 100 : 0;

  function renderAccountPop() {
    if (!acctOpen) return null;
    return (
      <div className="gs-acct-pop" role="dialog" aria-label="Trading account">
        <div className="gs-acct-row" aria-current="true">
          <i className="fa-solid fa-check gs-acct-check" />
          <CoinIcon symbol="EUR_USD" size={34} />
          <div><strong>{isLiveAcct ? 'OANDA Live' : isDemoAcct ? 'Scanr Demo' : 'OANDA Forex'}</strong><small>{isLiveAcct ? 'USD account' : isDemoAcct ? 'Paper trading · virtual USD' : 'Not connected'}</small></div>
          <span className="gs-acct-bal">{hasAcctBalance ? `≈ ${fmtMoney(available, 2)} USD` : 'Not connected'}</span>
        </div>
        <div className="gs-acct-note">
          {isLiveAcct
            ? 'OANDA Live is used for this forex grid. Orders are placed in base-currency units for USD-quoted pairs (EUR_USD, GBP_USD, XAU_USD…).'
            : isDemoAcct
              ? 'Scanr Demo paper-trades this forex grid with live forex prices and virtual USD — whole base-currency units, 1× (no leverage) and half-spread cost per fill. No real funds are used.'
              : 'Connect OANDA in Settings → Integrations, or create a Scanr Demo account, to run this forex grid. You can still build and backtest it now.'}
        </div>
      </div>
    );
  }

  function renderMarketStep() {
    const q = marketQuery.trim().toUpperCase().replace('/', '_');
    const filtered = FX_MARKETS.filter((m) => !q || m.includes(q) || pairOf(m).pair.includes(q));
    const shownPresets = presets ? (showAllPresets ? presets : presets.slice(0, 6)) : [];
    return (
      <>
        <div className="gs-panel-title"><button type="button" className="gs-back" onClick={onClose} aria-label="Back to bots"><i className="fa-solid fa-chevron-left" /></button>Select market</div>
        <div className="gs-account-wrap">
          <button type="button" className="gs-account-card" onClick={() => setAcctOpen((v) => !v)} aria-expanded={acctOpen} data-account="oanda">
            <CoinIcon symbol={marketTab === 'manual' ? manualSymbol : 'EUR_USD'} size={42} />
            <span className="gs-acct-main"><strong>{acctLabel}</strong><small>{acctSub}</small></span>
            <span className="gs-acct-val">{hasAcctBalance ? `${fmtMoney(available, 2)} USD` : 'Not connected'}</span>
          </button>
          {renderAccountPop()}
        </div>
        <div className="gs-seg gs-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={marketTab === 'picks'} className={marketTab === 'picks' ? 'is-active' : ''} onClick={() => { setMarketTab('picks'); setMarketErr(''); }}>Grid picks</button>
          <button type="button" role="tab" aria-selected={marketTab === 'manual'} className={marketTab === 'manual' ? 'is-active' : ''} onClick={() => { setMarketTab('manual'); setMarketErr(''); }}>Choose manually</button>
        </div>
        {marketErr && <div className="gs-err-box" role="alert">{marketErr}</div>}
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
            <div className="gs-label gs-results-label">BACKTEST RESULTS <InfoDot text="Median Net PnL of four walk-forward 7-day windows. Each week is backtested with its own volatility-fitted range and the grid count for the selected risk level, after spread, on the capital needed for that setup. Picking a card loads today's suggested range." /></div>
            {picksLoading && <div className="gs-loading"><i className="fa-solid fa-circle-notch fa-spin" /> Running 7-day forex grid backtests…</div>}
            {!picksLoading && picksErr && <div className="gs-err-box">{picksErr} <button type="button" className="gs-link" onClick={() => loadPicks(risk)}>Retry</button></div>}
            {!picksLoading && !picksErr && picks && picks.length === 0 && <div className="gs-empty">No suggestions found for these criteria.</div>}
            {!picksLoading && picks && picks.length > 0 && (
              <div className="gs-list">
                {picks.map((p) => (
                  <button key={p.symbol} type="button" className="gs-list-card" onClick={() => choosePick(p)} disabled={loadingSymbol}>
                    <CoinIcon symbol={p.symbol} size={34} />
                    <span className="gs-list-main"><strong>{pairOf(p.symbol).pair}</strong><small>{fxPrice(p.price, p.symbol)} USD · {p.gridCount} grids · {p.gridMode}</small></span>
                    <span className="gs-list-right"><small>Median PnL</small><strong className={p.medianPnl >= 0 ? 'up' : 'down'}>{fmtSignedPct(p.medianPnl)}</strong><em>4 × 7d · {p.windowsHeld}/{p.windowsTotal} held</em></span>
                  </button>
                ))}
              </div>
            )}
          </>
        ) : (
          <>
            <div className="gs-label">Pick a forex pair <InfoDot text="OANDA forex grids run on USD-quoted pairs so profit, spread and margin are all in USD." /></div>
            <div className="gs-market-wrap">
              <button type="button" className="gs-select" onClick={() => { setMarketOpen((v) => !v); setMarketQuery(''); }} aria-expanded={marketOpen}>
                <CoinIcon symbol={manualSymbol} size={24} /><strong>{pairOf(manualSymbol).pair}</strong><i className="fa-solid fa-chevron-down gs-select-caret" />
              </button>
              {marketOpen && (
                <div className="gs-market-pop" role="dialog" aria-label="Search forex pairs">
                  <div className="gs-search"><i className="fa-solid fa-magnifying-glass" /><input autoFocus value={marketQuery} onChange={(e) => setMarketQuery(e.target.value)} placeholder="Search pairs, e.g. EUR/USD" /></div>
                  <div className="gs-market-list">
                    {filtered.map((m) => (
                      <button key={m} type="button" className={`gs-market-row${m === manualSymbol ? ' is-sel' : ''}`} onClick={() => { setManualSymbol(m); setMarketOpen(false); }}>
                        <i className="fa-solid fa-check gs-market-check" /><CoinIcon symbol={m} size={24} /><span>{pairOf(m).pair}</span>
                      </button>
                    ))}
                    {filtered.length === 0 && <div className="gs-empty">No USD-quoted pair matches “{marketQuery}”.</div>}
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
            {presetsLoading && <div className="gs-loading"><i className="fa-solid fa-circle-notch fa-spin" /> Running backtests on {pairOf(manualSymbol).pair}…</div>}
            {!presetsLoading && presetsErr && <div className="gs-err-box">{presetsErr} <button type="button" className="gs-link" onClick={() => loadPresets(manualSymbol, days)}>Retry</button></div>}
            {!presetsLoading && !presetsErr && presets && presets.length === 0 && <div className="gs-empty">No backtest setups found for this pair right now.</div>}
            {!presetsLoading && presets && presets.length > 0 && (
              <div className="gs-list">
                {shownPresets.map((p) => (
                  <button key={p.id} type="button" className="gs-list-card gs-preset-card" onClick={() => choosePreset(p, manualSymbol)} disabled={loadingSymbol}>
                    <span className="gs-list-main"><strong>{p.strategy}</strong><small>Grids: {p.gridCount} <span className="gs-dot">·</span> Grid PnL: <b className={p.gridPnlPct >= 0 ? 'up' : 'down'}>{fmtSignedPct(p.gridPnlPct)}</b></small></span>
                    <span className="gs-list-right"><small>Net PnL</small><strong className={p.netPnlPct >= 0 ? 'up' : 'down'}>{fmtSignedPct(p.netPnlPct)}</strong></span>
                  </button>
                ))}
                {presets.length > 6 && !showAllPresets && <button type="button" className="gs-link gs-show-more" onClick={() => setShowAllPresets(true)}>Show more</button>}
                {presets.length > 6 && showAllPresets && <button type="button" className="gs-link gs-show-more" onClick={() => setShowAllPresets(false)}>Show less</button>}
              </div>
            )}
            <p className="gs-fund-hint gs-fx-note"><i className="fa-solid fa-circle-info" /> USD-quoted pairs only: EUR/USD, GBP/USD, AUD/USD, NZD/USD, XAU/USD, XAG/USD. Backtests use 15-minute candles and OANDA’s reference spread.</p>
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
        <div className="gs-kv"><span>Grids</span><strong>{Math.round(n(cfg.gridCount))} <small>({prev.stepPct.toFixed(2)}% per step after spread)</small></strong></div>
        <div className="gs-kv"><span>Direction</span><strong>{cfg.direction === 'short' ? 'Short — sell rallies' : cfg.direction === 'long' ? 'Long — buy dips' : 'Long — buy low, sell high (formerly Neutral)'}</strong></div>
        <div className="gs-kv"><span>Order size</span><strong>≈ {fmtMoney(prev.qtyAtPrice, 0)} {cs.base} per level <small>({fmtMoney(prev.perLevelQuote, 2)} USD)</small></strong></div>
        {cfg.takeProfitEnabled && <div className="gs-kv"><span><i className="fa-solid fa-arrow-up-right-from-square gs-tp-ic" /> Take profit</span><strong>{fmtT(n(cfg.takeProfitPrice))}</strong></div>}
        {cfg.stopLossEnabled && <div className="gs-kv"><span><i className="fa-solid fa-arrow-down-right-from-square gs-sl-ic" /> Stop loss</span><strong>{fmtT(n(cfg.stopLossPrice))}</strong></div>}
        {cfg.autoCloseEnabled && <div className="gs-kv"><span><i className="fa-regular fa-clock gs-muted-ic" /> Auto-close</span><strong>{Math.round(n(cfg.autoCloseHours))}h</strong></div>}
        <div className="gs-kv"><span>Mode</span><strong>{cfg.trailingUp || cfg.trailingDown ? `${cfg.gridMode === 'arithmetic' ? 'Arithmetic' : 'Geometric'} · Trailing ${cfg.trailingUp && cfg.trailingDown ? 'up & down' : cfg.trailingUp ? 'up' : 'down'}` : (cfg.gridMode === 'arithmetic' ? 'Arithmetic' : 'Geometric')}</strong></div>
        <div className="gs-kv"><span>Leverage</span><strong>{isDemoAcct ? '1× virtual' : 'OANDA account leverage'} <small>({isDemoAcct ? 'Scanr Demo paper' : 'set at broker'})</small></strong></div>
      </>
    );
  }

  function renderFundingCard() {
    const inv = n(cfg.investmentAmount);
    return (
      <div className="gs-card gs-fund-card">
        <div className="gs-fund-top">
          <div className="gs-fund-label">Fund with <InfoDot text={INFO.investment} /></div>
          <div className="gs-seg gs-fund-seg">
            <button type="button" className="is-active" onClick={() => {}}>USD · {isLiveAcct ? 'OANDA' : isDemoAcct ? 'Scanr Demo' : 'OANDA'}</button>
          </div>
        </div>
        <div className="gs-fund-head"><div className="gs-fund-label">Investment <InfoDot text={INFO.investment} /></div><div className="gs-avail"><small>Available: <b>{hasAcctBalance ? `≈ ${fmtMoney(available, 2)} USD` : 'no account'}</b></small></div></div>
        <label className="gs-invest-row"><input type="text" inputMode="decimal" value={cfg.investmentAmount === 0 || cfg.investmentAmount === '0' ? '' : cfg.investmentAmount} placeholder="0" onChange={(e) => { const v = e.target.value.replace(/[^0-9.]/g, ''); setC('investmentAmount', v === '' ? 0 : v); }} aria-label="Investment amount" /><span>USD</span></label>
        <div className="gs-chips">
          {chips.map((c) => <button key={c} type="button" className={inv === c ? 'is-active' : ''} onClick={() => setC('investmentAmount', c)}>{c.toLocaleString('en-US')}</button>)}
        </div>
        <p className="gs-fund-hint">Each level sizes its order as investment ÷ grids ÷ level price in whole {cs.base} units. {isLiveAcct ? `${fmtMoney(n(ctx.balances?.marginAvailable ?? ctx.balances?.balance ?? 0), 2)} USD is available on OANDA Live.` : isDemoAcct ? `${fmtMoney(available, 2)} USD of virtual balance is available on Scanr Demo (paper, no leverage).` : 'Connect OANDA Live or create a Scanr Demo account to deploy.'}</p>
        <div className="gs-min-row"><span>Min. size: {fmtMoney(prev?.minInvestment || 0)} USD</span></div>
        {errors.length > 0 && <div className="gs-err-box" role="alert">{errors.map((e, i) => <div key={i}>{e}</div>)}</div>}
      </div>
    );
  }

  function renderEditParams() {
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
        <div className="gs-input-box gs-grid-qty"><input inputMode="numeric" value={cfg.gridCount} onChange={(e) => setC('gridCount', e.target.value.replace(/[^0-9]/g, ''))} aria-label="Grid quantity" /><small>{prev ? prev.stepPct.toFixed(2) : '0.00'}% per grid after spread</small></div>
        <label className="gs-select-row"><span>Grid direction <InfoDot text={INFO.direction} /></span>
          <select value={cfg.direction} onChange={(e) => {
            const nd = e.target.value;
            // Flipping direction keeps TP/SL switched on but mirrors them to the correct side:
            // short → TP below the lower price, SL above the upper; neutral/long → TP above, SL below.
            setCfg((p) => {
              const d = tpSlDefaults({ ...p, direction: nd });
              return { ...p, direction: nd, takeProfitPrice: p.takeProfitEnabled ? d.takeProfitPrice : p.takeProfitPrice, stopLossPrice: p.stopLossEnabled ? d.stopLossPrice : p.stopLossPrice };
            });
            setDeployErr('');
          }} aria-label="Grid direction">
            <option value="long">Long — buy low, sell high (formerly Neutral)</option>
            <option value="long">Long — buy the dips</option>
            <option value="short">Short — sell the rallies</option>
          </select>
        </label>
        {cfg.direction === 'short' && <p className="gs-inline-hint"><i className="fa-solid fa-circle-info" /> Short grid: take profit is placed below the lower price and stop loss above the upper price (profit when price falls).</p>}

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
        <div className="gs-adv-head">
          <button type="button" className={`gs-adv-toggle${advancedOpen ? ' is-open' : ''}`} onClick={() => setAdvancedOpen((v) => !v)} aria-expanded={advancedOpen}>Advanced settings <i className="fa-solid fa-chevron-down" /></button>
          <span className="gs-min-inline">Min. size: {fmtMoney(prev?.minInvestment || 0)} USD</span>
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
              <select value={cfg.behaviorOnTp} onChange={(e) => setC('behaviorOnTp', e.target.value)} aria-label="Behavior on TP"><option value="convert_quote">Close position at market</option><option value="convert_base">Keep position open</option><option value="cancel">Cancel orders only</option></select>
            </label>
            <label className="gs-select-row"><span>Behavior on SL <InfoDot text={INFO.behaviorSl} /></span>
              <select value={cfg.behaviorOnSl} onChange={(e) => setC('behaviorOnSl', e.target.value)} aria-label="Behavior on SL"><option value="convert_quote">Close position at market</option><option value="convert_base">Keep position open</option><option value="cancel">Cancel orders only</option></select>
            </label>
            {cfg.autoCloseEnabled && (
              <label className="gs-select-row"><span>Behavior on Auto close</span>
                <select value={cfg.behaviorOnAutoClose} onChange={(e) => setC('behaviorOnAutoClose', e.target.value)} aria-label="Behavior on Auto close"><option value="convert_quote">Close position at market</option><option value="convert_base">Keep position open</option><option value="cancel">Cancel orders only</option></select>
              </label>
            )}
            <p className="gs-inline-hint"><InfoDot text={INFO.spread} /> OANDA commission is $0 on standard accounts — {n(ctx.filters?.spreadPips).toFixed(1)} pip reference spread is included in backtests (≈ {((n(ctx.filters?.feeRate) * 200)).toFixed(3)}% per round trip).</p>
            {[cfg.behaviorOnTp, cfg.behaviorOnSl, cfg.behaviorOnAutoClose].some((b) => b === 'convert_base' || b === 'cancel') && (
              <p className="gs-inline-hint"><i className="fa-solid fa-triangle-exclamation" /> Keeping the position open or cancelling orders only leaves an unmanaged leveraged position; restarting may be blocked until it is closed.</p>
            )}
          </div>
        )}
      </div>
    );
  }

  function renderReviewCard() {
    const inv = n(cfg.investmentAmount);
    const usedPct = inv > 0 && prev ? Math.max(0, Math.min(100, (prev.capitalInitialEntries / inv) * 100)) : 0;
    return (
      <div className="gs-card gs-review-card">
        <div className="gs-config-acct gs-review-acct"><CoinIcon symbol={symbol} size={34} /><div className="gs-config-acct-main"><strong>{isLiveAcct ? 'OANDA Live' : isDemoAcct ? 'Scanr Demo' : 'OANDA'} {cs.pair}</strong><small>{isLiveAcct ? 'OANDA · Live · USD' : isDemoAcct ? 'Scanr Demo · Paper · USD' : 'OANDA · Preview · USD'}</small></div></div>
        {settingRows()}
        <div className="gs-kv"><span>Investment <InfoDot text={INFO.investment} /></span><strong>{fmtUsd(inv)}</strong></div>
        <div className="gs-alloc">
          <div className="gs-fund-label">Capital for initial entries <InfoDot text={INFO.capitalFx} /></div>
          <div className="gs-alloc-bar" role="img" aria-label={`Orders at fill ${usedPct.toFixed(2)}% and reserve ${(100 - usedPct).toFixed(2)}%`}>
            <span className="gs-alloc-base" style={{ width: `${usedPct}%` }} />
            <span className="gs-alloc-quote" style={{ width: `${100 - usedPct}%` }} />
          </div>
          <div className="gs-alloc-legend"><span><i className="gs-dot-base" /> Initial entries at fill <b>{fmtUsd(prev ? prev.capitalInitialEntries : 0)}</b></span><span><i className="gs-dot-quote" /> Reserve <b>{fmtUsd(Math.max(0, inv - (prev ? prev.capitalInitialEntries : 0)))}</b></span></div>
        </div>
        {prev && (
          <div className="gs-alloc-buy">To start, the bot places <b>{prev.initialOrders} {prev.ordersSide} limit {prev.initialOrders === 1 ? 'order' : 'orders'}</b> for up to <b>{fmtMoney(prev.initialUnits, 0)} {cs.base} units</b> (≈ {fmtUsd(prev.capitalInitialEntries)} if every order fills).</div>
        )}
        {deployErr && <div className="gs-err-box" role="alert">{deployErr}</div>}
      </div>
    );
  }

  function renderConfigureStep() {
    if (!cfg || !prev) return null;
    return (
      <>
        <div className="gs-panel-title"><button type="button" className="gs-back" onClick={goBackFromConfigure} aria-label="Back"><i className="fa-solid fa-chevron-left" /></button>Configure bot</div>
        {!review && (
          <div className="gs-account-wrap">
            <div className="gs-config-acct">
              <CoinIcon symbol={symbol} size={34} />
              <div className="gs-config-acct-main"><strong>{isLiveAcct ? 'OANDA Live' : isDemoAcct ? 'Scanr Demo' : 'OANDA'} {cs.pair}</strong><span className={`gs-spot-badge${isLiveAcct ? '' : ' is-demo'}`}>{isLiveAcct ? 'LIVE' : isDemoAcct ? 'PAPER' : 'PREVIEW'}</span><small>{isLiveAcct ? 'OANDA · USD account' : isDemoAcct ? 'OANDA · paper trading · virtual USD' : 'OANDA · build & backtest, connect to deploy'}</small></div>
              <button type="button" className="gs-change-acct" onClick={() => setAcctOpen((v) => !v)}>Account</button>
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
    const reasonLabel = { take_profit: 'Take profit', stop_loss: 'Stop loss', auto_close: 'Auto-close', range_exit: 'Range exit' }[m?.closedReason] || '';
    return (
      <div className="gs-modal-bg" onMouseDown={(e) => { if (e.target === e.currentTarget) closeBt(); }}>
        <div className="gs-modal" role="dialog" aria-modal="true" aria-label="Backtest this setup">
          <button type="button" className="gs-modal-x" onClick={closeBt} aria-label="Close backtest"><i className="fa-solid fa-xmark" /></button>
          <h3>Backtest this setup</h3>
          <div className="gs-modal-sub">{symbol} <span className="gs-bt-venue">· OANDA · 15m candles</span></div>
          <p className="gs-modal-copy">Run your current price range, grid count and investment against past forex prices before the bot goes live. Costs include half of OANDA’s reference spread on every fill.</p>
          <div className="gs-bt-summary">
            <div><small>Range</small><strong>{fmtT(cfg.lowerPrice)} <i className="fa-solid fa-arrow-right gs-arrow" /> {fmtT(cfg.upperPrice)}</strong></div>
            <div><small>Grids</small><strong>{Math.round(n(cfg.gridCount))}</strong></div>
            <div><small>Investment</small><strong>{fmtMoney(n(cfg.investmentAmount))} USD</strong></div>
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
                <div><small>Net PnL</small><strong className={m.netPnl >= 0 ? 'up' : 'down'}>{fmtMoney(m.netPnl)} USD</strong><em className={m.netPnl >= 0 ? 'up' : 'down'}>{fmtSignedPct(m.netPnlPct)}</em></div>
                <div><small>Grid profit</small><strong className={m.gridProfit >= 0 ? 'up' : 'down'}>{fmtMoney(m.gridProfit)} USD</strong></div>
                <div><small>Floating P&amp;L</small><strong className={m.floatingPnl >= 0 ? 'up' : 'down'}>{fmtMoney(m.floatingPnl)} USD</strong></div>
                <div><small>Max drawdown</small><strong className="down">-{fmtMoney(Math.abs(m.maxDrawdownPct))}%</strong></div>
                <div><small>Buy / sell fills</small><strong>{m.buys} <span className="gs-muted">/</span> {m.sells}</strong></div>
                <div><small>Completed cycles</small><strong>{m.completedCycles}</strong></div>
                <div><small>Est. spread cost</small><strong>{fmtMoney(m.feesPaid)} USD</strong></div>
                <div><small>Open units at end</small><strong>{fmtMoney(Math.abs(m.inventoryQty), 0)}</strong></div>
                {reasonLabel && <div><small>Closed by</small><strong>{reasonLabel}</strong></div>}
              </div>
              {curve.length > 1 && (
                <div className="gs-bt-curve">
                  <small>Equity curve</small>
                  <svg viewBox="0 0 720 150" preserveAspectRatio="none" role="img" aria-label="Net P&L equity curve">
                    <line x1="0" x2="720" y1={140 - ((0 - minV) / (maxV - minV || 1)) * 140} y2={140 - ((0 - minV) / (maxV - minV || 1)) * 140} stroke="rgba(255,255,255,0.18)" strokeDasharray="3 4" />
                    <path d={path} fill="none" stroke={m.netPnl >= 0 ? '#45d5a2' : '#ff6d80'} strokeWidth="2" />
                  </svg>
                  <div className="gs-bt-curve-foot"><span>{fmtDate(btRes.from)}</span><span>Net P&amp;L across the tested window — <b className={m.netPnl >= 0 ? 'up' : 'down'}>{fmtMoney(m.netPnl)} USD</b></span><span>{fmtDate(btRes.to)}</span></div>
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
        <p>{isDemoAcct
          ? 'Your Scanr Demo grid bot is up and running. Resting paper orders are placed as whole base-currency units and managed automatically at live forex prices. No real funds are used.'
          : 'Your OANDA grid bot is up and running. Resting orders are placed as whole base-currency units and managed automatically as price moves through your range.'}</p>
        <div className="gs-live-btns">
          <button type="button" className="gs-btn-ghost" onClick={onClose}>Back to bots</button>
          <button type="button" className="gs-btn-primary gs-open-bot" onClick={() => onDeployed?.(liveBot?._id ? String(liveBot._id) : '')}>Open bot</button>
        </div>
      </div>
    );
  }

  return (
    <div className="gs-page" data-venue="oanda">
      <div className="gs-head">
        <button type="button" className="gs-head-back" onClick={onClose}><i className="fa-solid fa-arrow-left" /> Bots</button>
        <div className="gs-head-title"><span className="gs-head-ic"><i className="fa-solid fa-border-all" /></span><strong>Grid bot</strong><span className="gs-head-pill">{isLiveAcct ? 'OANDA Live' : isDemoAcct ? 'Scanr Demo · Paper' : 'OANDA Forex'}</span><span className="gs-head-sub">Buy low, sell high in ranging FX markets</span></div>
      </div>
      <div className="gs-layout">
        <section className="gs-chart-card" aria-label="Market chart">
          {viewSymbol ? (
            <div className="gs-term-chart">
              <ScanrChart
                symbol={viewSymbol}
                feed={FOREX_LIVE_FEED}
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
              <p className="sgc-empty-sub">Select a forex pair to view the candlestick chart and start building your OANDA grid bot.</p>
            </div>
          )}
          {step === 'configure' && showGrids && (
            <div className="gs-chart-legend">
              <span><i className="gs-lg buy" /> Buy levels {prev.buys}</span>
              <span><i className="gs-lg sell" /> Sell levels {prev.sells}</span>
              {cfg.takeProfitEnabled && <span><i className="gs-lg tp" /> Take profit {fmtT(n(cfg.takeProfitPrice))}</span>}
              {cfg.stopLossEnabled && <span><i className="gs-lg sl" /> Stop loss {fmtT(n(cfg.stopLossPrice))}</span>}
              <span><i className="gs-lg price" /> Last {fmtT(price)}</span>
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
