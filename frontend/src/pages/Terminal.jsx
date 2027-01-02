import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import OrderForm from '../components/trading/OrderForm';
import ScanrChart from '../components/chart/ScanrChart';
import { createLiveFeed } from '../components/chart/liveChartFeed';
import PositionsList from '../components/trading/PositionsList';
import OrdersList from '../components/trading/OrdersList';
import AssetsList from '../components/trading/AssetsList';
import TradeHistory from '../components/trading/TradeHistory';
import ModifyPositionModal from '../components/trading/ModifyPositionModal';
import ModifyOrderModal from '../components/trading/ModifyOrderModal';
import TradeShareModal from '../components/trading/TradeShareModal';
import { useExchangeAccounts } from '../hooks/useExchangeAccounts';
import { useAiAnalysis } from '../hooks/useAiAnalysis';
import { validateAiLevels, aiResultAppliesTo } from '../utils/aiTradeLevels';
import { api, API_BASE } from '../api/client';
import { useAuth } from '../context/AuthContext';
import ForexOrderForm from '../components/trading/ForexOrderForm';
import ForexDockPanel from '../components/trading/ForexDockPanel';
import TerminalSmartOrdersPanel from '../components/trading/TerminalSmartOrdersPanel';
import CoinIcon from '../components/CoinIcon';
import { FUTURES_UNIVERSE } from '../utils/futuresUniverse';
import { TF_LABELS, fetchBinanceTicker24hr, fetchBybitTicker, bybitRequest } from '../utils/bybit';
import {
  activeTerminalTimeframe, captureLiveTerminalChartPng, fetchSnapshotCandles, renderChartSnapshotPng,
} from '../utils/journalChart';
import '../components/trading/trading.css';
import './Terminal.css';

export default function Terminal() {
  const { activeMode } = useAuth();
  const mode = activeMode === 'forex' ? 'forex' : 'crypto';
  // One Terminal page for both modes; the market data, venue and ticket logic
  // switch on `isForex` instead of rendering a separate forex page.
  return <TerminalContent key={mode} isForex={mode === 'forex'} />;
}

const AI_TF_OPTIONS = ['1', '3', '5', '15', '30', '45', '60', '240', 'D', 'W', 'M'];
const AI_TF_OPTIONS_FX = ['5m', '15m', '1h', '4h', '1d'];

function TerminalContent({ isForex = false }) {
  const [searchParams] = useSearchParams();
  const exchangeAccounts = useExchangeAccounts(isForex ? 'forex' : 'crypto');
  const {
    accounts, selectedAccountId, selectAccount, connections, needsSelection: accountNeedsSelection,
    binanceTestnet, clockOffset, bybitCreds: creds,
    switching: accountSwitching, switchError: accountSwitchError, loading: accountsLoading,
  } = exchangeAccounts;
  const [oandaStore, setOandaStore] = useState(null);
  const [fxAccount, setFxAccount] = useState(null);
  const [fxInstruments, setFxInstruments] = useState([]);
  useEffect(() => {
    if (!isForex) return undefined;
    let cancelled = false;
    const loadStore = () => api.get('/api/oanda-store')
      .then((s) => { if (!cancelled) setOandaStore(s || { connected: false }); })
      .catch(() => { if (!cancelled) setOandaStore({ connected: false }); });
    loadStore();
    api.get('/api/instruments?assetClass=forex').then((d) => { if (!cancelled) setFxInstruments(d?.instruments || []); }).catch(() => {});
    const timer = setInterval(() => { if (!document.hidden) loadStore(); }, 30000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [isForex]);
  // TERM-18: never fall back to accounts[0] when a selection exists but is
  // not in the list — that silently retargets orders to another account.
  // DASH-29: no accounts[0] fallback — live is never selected implicitly.
  const activeAccount = accounts.find((account) => account.id === selectedAccountId) || null;
  const demo = activeAccount?.kind === 'demo';
  const exchange = isForex ? 'oanda' : 'binance';
  const binanceConnected = isForex ? false : (Boolean(connections?.binance) || demo);
  const oandaConnected = isForex ? (Boolean(connections?.oanda) || demo) : false;
  const fxStore = demo
    ? { connected: true, demo: true, currency: 'USD' }
    : (oandaStore || { connected: false });
  // `/api/oanda/terminal/*` and `/api/binance/terminal/*` are used for live
  // accounts; the demo account talks to `/api/demo/terminal/*` everywhere.
  const activeAccountId = activeAccount?.id || '';
  // TERM-32: ForexOrderForm margin check needs the real account summary.
  useEffect(() => {
    if (!isForex || !activeAccountId) { setFxAccount(null); return undefined; }
    let cancelled = false;
    const loadAccount = () => api.get(demo ? '/api/demo/terminal/account' : '/api/oanda/terminal/account')
      .then((d) => { if (!cancelled) setFxAccount(d?.account || null); })
      .catch(() => { if (!cancelled) setFxAccount(null); });
    loadAccount();
    const timer = setInterval(() => { if (!document.hidden) loadAccount(); }, 15000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [isForex, activeAccountId, demo]);
  const ai = useAiAnalysis();

  // One-time bootstrap: a symbol in the URL (?symbol=SOL) or a prefill left
  // in sessionStorage by the AI "Trade on Bybit" button elsewhere, or by
  // Coin-Detail's autopilot redirect. Ported from terminal.html's
  // DOMContentLoaded handler + app.js's bybit_prefill handling.
  const bootRef = useRef(null);
  if (bootRef.current === null) {
    const requested = (searchParams.get('symbol') || '').trim().toUpperCase();
    let prefill = null;
    try { prefill = JSON.parse(sessionStorage.getItem('bybit_prefill')); } catch { prefill = null; }
    sessionStorage.removeItem('bybit_prefill');
    let startSym;
    if (isForex) {
      const fx = requested.replace(/[^A-Z0-9_]/g, '');
      startSym = fx.includes('_') ? fx : (fx.length === 6 ? `${fx.slice(0, 3)}_${fx.slice(3)}` : 'EUR_USD');
    } else {
      startSym = prefill?.sym
        ? prefill.sym.toUpperCase()
        : (requested ? (requested.endsWith('USDT') ? requested : `${requested}USDT`) : 'BTCUSDT');
    }
    bootRef.current = { startSym, prefill };
  }

  const [symbol, setSymbol] = useState(bootRef.current.startSym);
  const [category, setCategory] = useState('linear');
  const smartOrderLink = (searchParams.get('smartOrder') || '').trim();
  const [activeTab, setActiveTab] = useState(() => (smartOrderLink ? 'orders' : 'positions'));
  const [smartOrderFocus, setSmartOrderFocus] = useState(smartOrderLink);
  const [smartCount, setSmartCount] = useState(0);
  const [posCount, setPosCount] = useState(0);
  const [ordCount, setOrdCount] = useState(0);
  const [alertCount, setAlertCount] = useState(0);
  const [toast, setToast] = useState(null);
  const [modifyPosition, setModifyPosition] = useState(null);
  const [shareTrade, setShareTrade] = useState(null);
  const [modifyOrder, setModifyOrder] = useState(null);
  const [applySignal, setApplySignal] = useState(null);
  const [aiTf, setAiTf] = useState(isForex ? '15m' : '1');
  const [ticker, setTicker] = useState(null);
  const [tickerLoaded, setTickerLoaded] = useState(false);
  const [livePositions, setLivePositions] = useState([]);
  const [liveRefresh, setLiveRefresh] = useState(0);
  const [sideTab, setSideTab] = useState('trade');
  const [mobileTradeOpen, setMobileTradeOpen] = useState(false);
  const [mobileDetailsOpen, setMobileDetailsOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 760px)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 760px)');
    const onChange = (e) => setIsMobile(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  useEffect(() => {
    if (!mobileDetailsOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setMobileDetailsOpen(false); };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = prevOverflow; };
  }, [mobileDetailsOpen]);
  const [bottomOpen, setBottomOpen] = useState(() => !!smartOrderLink);
  const [coinPickerOpen, setCoinPickerOpen] = useState(false);
  const [coinQuery, setCoinQuery] = useState('');

  // Altrady-style Open Orders badge: working Smart Order plans + resting limit orders.
  useEffect(() => {
    let cancelled = false;
    const asset = isForex ? 'forex' : 'crypto';
    api.get(`/api/smart-orders?view=all&assetClass=${asset}&limit=150`)
      .then((res) => {
        if (cancelled) return;
        const rows = Array.isArray(res.orders) ? res.orders : [];
        setSmartCount(rows.filter((o) => !['closed', 'cancelled', 'expired', 'failed'].includes(o.status)).length);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [isForex, liveRefresh, activeTab]);

  // Price alerts
  const [alerts, setAlerts] = useState([]);
  const [paSymbol, setPaSymbol] = useState('');
  const [paPrice, setPaPrice] = useState('');
  const [paDir, setPaDir] = useState('above');
  const [paErr, setPaErr] = useState(null);

  const coinPickerRef = useRef(null);

  const coinMatches = useMemo(() => {
    const raw = coinQuery.toUpperCase().trim();
    if (isForex) {
      const q = raw.replace(/[^A-Z0-9]/g, '');
      return fxInstruments
        .filter((item) => {
          if (!q) return true;
          const compact = String(item.symbol || '').replace(/[^A-Z0-9]/g, '');
          const disp = String(item.displaySymbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
          return compact.includes(q) || disp.includes(q);
        })
        .slice(0, 40)
        .map((item) => item.symbol);
    }
    const q = raw.replace('USDT', '').trim();
    return FUTURES_UNIVERSE
      .filter((item) => !q || item.includes(q))
      .slice(0, 40);
  }, [coinQuery, isForex, fxInstruments]);

  useEffect(() => {
    if (!coinPickerOpen) return undefined;
    const close = (e) => {
      if (coinPickerRef.current && !coinPickerRef.current.contains(e.target)) setCoinPickerOpen(false);
    };
    const onKey = (e) => { if (e.key === 'Escape') setCoinPickerOpen(false); };
    document.addEventListener('click', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('click', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [coinPickerOpen]);

  useEffect(() => {
    let cancelled = false;
    setTicker(null);
    setTickerLoaded(false);
    if (isForex) {
      const loadFxTicker = async () => {
        try {
          const res = await api.get(`/api/market/tickers?symbols=${encodeURIComponent(symbol)}`);
          const t = (res?.tickers || [])[0];
          if (!cancelled && t) {
            setTicker({
              lastPrice: t.price,
              price: t.price, // ForexOrderForm prices its previews / limits from ticker.price
              priceChangePercent: Number(t.sessionChangePct ?? t.changePct) || 0, // session change (SCAN-03), labelled below
              quoteVolume: null,
              spreadPips: t.spreadPips,
              bid: t.bid,
              ask: t.ask,
              fetchedAt: Date.now(),
            });
          }
        } catch { /* strip falls back to a dash */ }
        finally { if (!cancelled) setTickerLoaded(true); }
      };
      loadFxTicker();
      // Perf: pause polling in a hidden tab, refresh immediately on return.
      const fxTick = () => { if (!document.hidden) loadFxTicker(); };
      const fxId = setInterval(fxTick, 5000);
      const fxVis = () => { if (!document.hidden) loadFxTicker(); };
      document.addEventListener('visibilitychange', fxVis);
      return () => { cancelled = true; clearInterval(fxId); document.removeEventListener('visibilitychange', fxVis); };
    }
    async function loadTicker() {
      try {
        if (exchange === 'bybit') {
          const d = await fetchBybitTicker(symbol, creds?.env === 'testnet');
          if (!cancelled && d) {
            setTicker({
              lastPrice: d.lastPrice,
              priceChangePercent: Number(d.price24hPcnt) * 100,
              quoteVolume: Number(d.turnover24h),
            });
          }
        } else {
          const d = await fetchBinanceTicker24hr(symbol, binanceTestnet);
          if (!cancelled && d) setTicker({ ...d, fetchedAt: Date.now() });
        }
      } catch { /* strip falls back to a dash */ }
      finally { if (!cancelled) setTickerLoaded(true); }
    }
    loadTicker();
    const tickGuarded = () => { if (!document.hidden) loadTicker(); };
    const id = setInterval(tickGuarded, 5000);
    const onVis = () => { if (!document.hidden) loadTicker(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { cancelled = true; clearInterval(id); document.removeEventListener('visibilitychange', onVis); };
  }, [symbol, exchange, binanceTestnet, creds?.env, isForex]);

  // The chart's position overlay needs the live position list even when the
  // Positions tab is not mounted (PositionsList owns its own polling there).
  useEffect(() => {
    if (category !== 'linear' && !demo) { setLivePositions([]); return undefined; }
    if (isForex && !oandaConnected) { setLivePositions([]); return undefined; }
    if (!isForex && exchange === 'binance' && !binanceConnected) { setLivePositions([]); return undefined; }
    if (!isForex && exchange === 'bybit' && !creds?.apiKey) { setLivePositions([]); return undefined; }

    let cancelled = false;
    const load = async () => {
      try {
        let positions = [];
        if (isForex) {
          const data = await api.get(demo ? '/api/demo/terminal/positions?assetClass=forex' : '/api/oanda/terminal/positions');
          positions = (data?.positions || []).map((p) => ({
            ...p,
            avgPrice: Number(p.avgPrice ?? p.entryPrice) || 0,
            unrealisedPnl: Number(p.unrealisedPnl ?? p.unrealizedPnl) || 0,
            positionIM: Number(p.marginUsed) || 0,
            leverage: Number(p.leverage) || 1,
          }));
        } else if (exchange === 'binance') {
          const data = await api.get(demo ? '/api/demo/terminal/positions?assetClass=crypto' : '/api/binance/terminal/positions');
          positions = data?.positions || [];
        } else {
          const r = await bybitRequest(
            creds, 'GET', '/v5/position/list',
            { category: 'linear', settleCoin: 'USDT' }, null, clockOffset,
          );
          if (r.retCode === 0) {
            positions = (r.result?.list || []).filter((p) => parseFloat(p.size) > 0);
          }
        }
        if (!cancelled) setLivePositions(positions);
      } catch {
        if (!cancelled) setLivePositions([]);
      }
    };
    load();
    const loadGuarded = () => { if (!document.hidden) load(); };
    const id = setInterval(loadGuarded, isForex ? 8000 : 5000);
    const onVis = () => { if (!document.hidden) load(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { cancelled = true; clearInterval(id); document.removeEventListener('visibilitychange', onVis); };
  }, [exchange, category, binanceConnected, creds?.apiKey, creds?.apiSecret, creds?.env, clockOffset, liveRefresh, isForex, oandaConnected, demo, activeAccountId]);

  useEffect(() => {
    const refresh = () => setLiveRefresh((value) => value + 1);
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);

  // Reusable chart, live candle feed (venue follows account/mode).
  const chartFeed = useMemo(
    () => createLiveFeed({ exchange, category, testnet: false }),
    [exchange, category],
  );

  const chartPosition = useMemo(() => {
    const current = String(symbol || '').toUpperCase();
    const legs = livePositions.filter((p) => String(p.symbol).toUpperCase() === current);
    // TERM-06: with both hedge legs open the chart overlay cannot identify
    // one leg by symbol alone — show none and edit protection per-leg in
    // the Positions tab instead of silently targeting the first leg.
    if (legs.length !== 1) return null;
    return legs[0];
  }, [livePositions, symbol]);

  async function updateChartProtection({ sl, tp }) {
    // TERM-38: only the dragged leg is sent; absent leg = keep current.
    if (!chartPosition) throw new Error('No single open position on this symbol (both hedge legs may be open — edit SL/TP per leg in the Positions tab).');
    if (isForex) {
      const body = { symbol: chartPosition.symbol, side: chartPosition.side, assetClass: 'forex', accountId: activeAccountId };
      if (sl !== undefined) body.sl = sl;
      if (tp !== undefined) body.tp = tp;
      const result = await api.post(demo ? '/api/demo/terminal/protection' : '/api/oanda/terminal/protection', body);
      if (!result?.ok) throw new Error(result?.error || 'Could not update SL/TP');
    } else if (exchange === 'binance') {
      const body = { symbol: chartPosition.symbol, side: chartPosition.side, assetClass: 'crypto', accountId: activeAccountId };
      if (sl !== undefined) body.sl = sl;
      if (tp !== undefined) body.tp = tp;
      const result = await api.post(demo ? '/api/demo/terminal/protection' : '/api/binance/terminal/protection', body);
      if (!result?.ok) throw new Error(result?.error || 'Could not update SL/TP');
    } else {
      const body = { category: 'linear', symbol: chartPosition.symbol, positionIdx: 0 };
      if (sl === null) { body.stopLoss = '0'; body.slTriggerBy = 'MarkPrice'; }
      else if (Number(sl) > 0) { body.stopLoss = String(sl); body.slTriggerBy = 'MarkPrice'; }
      if (tp === null) { body.takeProfit = '0'; body.tpTriggerBy = 'MarkPrice'; }
      else if (Number(tp) > 0) { body.takeProfit = String(tp); body.tpTriggerBy = 'MarkPrice'; }
      const result = await bybitRequest(creds, 'POST', '/v5/position/trading-stop', null, body, clockOffset);
      if (result.retCode !== 0) throw new Error(result.retMsg || 'Could not update SL/TP');
    }
    setLiveRefresh((value) => value + 1);
    showToast('SL/TP updated');
    api.post('/api/journal/sync', { symbol: chartPosition.symbol }).catch(() => {});
  }

  // ENTRY pill x: close the whole chart position. chartPosition is the
  // single leg on this symbol (null with both hedge legs open), and the
  // venue calls mirror PositionsList / ForexDockPanel exactly.
  async function closeChartPosition() {
    if (!chartPosition) throw new Error('No single open position on this symbol — close per leg in the Positions tab.');
    const qty = parseFloat(chartPosition.size);
    if (!isForex && !(qty > 0)) throw new Error('Position size unknown — no close sent. Refresh and retry.');
    handlePositionClosing({ symbol: chartPosition.symbol, side: chartPosition.side, qty, label: 'all' });
    if (isForex) {
      const res = await api.post(demo ? '/api/demo/terminal/close' : '/api/oanda/terminal/close', {
        symbol: chartPosition.symbol, side: chartPosition.side, units: 'ALL',
        accountId: activeAccountId, assetClass: 'forex',
      });
      if (!res?.ok) throw new Error(res?.error || 'Close failed');
    } else if (exchange === 'binance' || demo) {
      const res = await api.post(demo ? '/api/demo/terminal/close' : '/api/binance/terminal/close', {
        symbol: chartPosition.symbol, side: chartPosition.side, units: qty, quantity: qty,
        accountId: activeAccountId, assetClass: 'crypto',
      });
      if (!res?.ok) throw new Error(res?.error || 'Close failed');
    } else {
      const closeSide = chartPosition.side === 'Buy' ? 'Sell' : 'Buy';
      const res = await bybitRequest(creds, 'POST', '/v5/order/create', null, {
        category, symbol: chartPosition.symbol, side: closeSide, orderType: 'Market',
        qty: String(qty), timeInForce: 'GTC', reduceOnly: true,
      }, clockOffset);
      if (res.retCode !== 0) throw new Error(res.retMsg || 'Close failed');
    }
    showToast('Close order placed');
    setLiveRefresh((value) => value + 1);
    syncJournalSoon();
  }

  function openMobileTrade(tab) {
    setSideTab(tab);
    setMobileTradeOpen(true);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function closeMobileTrade() {
    setMobileTradeOpen(false);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function openTab(tab) {
    setActiveTab(tab);
    setBottomOpen(true);
    // The whole terminal is one scroller now, so bring the dock (and its new
    // tab's rows) into view instead of leaving it below the tall chart.
    setTimeout(() => {
      const page = document.querySelector('.terminal-page');
      const body = document.querySelector('.term-bottom-body');
      if (!page || !body) return;
      const delta = body.getBoundingClientRect().top - page.getBoundingClientRect().top - 54;
      if (delta > 8) page.scrollBy({ top: delta, behavior: 'auto' });
    }, 220);
  }

  function focusSmartOrder(order) {
if (order?.id) setSmartOrderFocus(order.id);
openTab('orders');
}

const lastPrice = Number(ticker?.lastPrice);
  const changePct = Number(ticker?.priceChangePercent);
  const quoteVol = Number(ticker?.quoteVolume);
  const fmtPrice = (n) => Number.isFinite(n) && n > 0
    ? n.toLocaleString('en-US', { maximumFractionDigits: n >= 100 ? 2 : 4 })
    : '—';
  const fmtVol = (n) => {
    if (!Number.isFinite(n) || n <= 0) return '—';
    if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
    if (n >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
    if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
    return `$${n.toFixed(0)}`;
  };

  function showToast(text) {
    setToast(text);
    setTimeout(() => setToast((t) => (t === text ? null : t)), 5000);
  }

  // Chart screenshot for a new journal entry. The live Scanr chart is grabbed
  // straight from its canvases; when the terminal is on the TradingView chart
  // (an iframe browser security keeps us out of) we draw a candle snapshot for
  // the same symbol and timeframe instead, so every order still gets a picture.
  async function chartPngForOrder(result, chartInfo) {
    const live = captureLiveTerminalChartPng();
    if (live) return live;
    try {
      const candles = await fetchSnapshotCandles({
        exchange: chartInfo.exchange,
        market: chartInfo.market,
        testnet: chartInfo.testnet,
        symbol: result.symbol,
        timeframe: chartInfo.timeframe,
        limit: 160,
      });
      if (!candles.length) return '';
      return renderChartSnapshotPng({
        kind: 'entry',
        symbol: result.symbol,
        side: result.side === 'Sell' ? 'SHORT' : 'LONG',
        exchange: chartInfo.exchange,
        venue: chartInfo.venue,
        market: chartInfo.market,
        timeframe: chartInfo.timeframe,
        candles,
        entryPrice: Number(result.price) || 0,
        stopLoss: Number(result.sl) || 0,
        takeProfit: Number(result.tp) || 0,
        entryTime: new Date().toISOString(),
        capturedAt: new Date().toISOString(),
      });
    } catch {
      return '';
    }
  }

  // Auto-journal: every order placed from the terminal becomes a journal entry
  // with its details and a chart screenshot. Failing to journal never blocks
  // or fails the order itself.
  async function autoJournalOrder(result) {
    if (!result?.ok) return;
    try {
      const timeframe = activeTerminalTimeframe();
      const market = result.market === 'spot' || result.category === 'spot' ? 'spot' : 'futures';
      // Demo orders are journaled as venue "demo"; their chart snapshot still
      // uses live public market data (Scanr Demo prices are live).
      const journalVenue = demo ? 'demo' : 'live';
      const chartInfo = {
        exchange,
        market,
        testnet: false,
        venue: 'live',
        timeframe,
      };
      // A limit order is journaled as "pending" until it fills — its entry
      // chart and screenshot belong to the fill, not to the moment it was
      // placed, so nothing is captured now. Market orders get their entry
      // chart picture right away.
      const isLimit = String(result.orderType || '').toLowerCase() === 'limit';
      const screenshotDataUrl = isLimit ? '' : await chartPngForOrder(result, chartInfo);
      const res = await api.post('/api/journal/auto', {
        symbol: result.symbol,
        side: result.side === 'Sell' ? 'SHORT' : 'LONG',
        market,
        exchange,
        venue: journalVenue,
        timeframe,
        orderType: result.orderType || '',
        status: isLimit || !(Number(result.executedQty ?? result.qty) > 0) ? 'pending' : 'open',
        entryPrice: Number(result.price) || 0,
        quantity: Number(result.qty) || 0,
        leverage: Number(result.leverage) || 1,
        stopLoss: Number(result.sl) || 0,
        takeProfit: Number(result.tp) || 0,
        openedAt: new Date().toISOString(),
        orderId: result.orderId || '',
        setup: demo ? 'Demo terminal order' : 'Terminal order',
        notes: isLimit
          ? 'Auto-journaled when the limit order was placed. Entry details and chart are saved when it fills.'
          : 'Auto-journaled when the order was placed in the terminal.',
        screenshotDataUrl,
      });
      if (res?.ok) {
        showToast(isLimit
          ? `Journaled ${result.symbol} limit order — waiting for fill`
          : `Journaled ${result.symbol}${screenshotDataUrl ? ' with chart screenshot' : ''}`);
      }
    } catch { /* journaling is best-effort */ }
  }

  // Ask the server to reconcile the journal with the exchange right away; the
  // 15s background pass does the same thing on its own.
  function syncJournalSoon(symbolToSync) {
    const run = () => { api.post('/api/journal/sync', symbolToSync ? { symbol: symbolToSync } : {}).catch(() => {}); };
    setTimeout(run, 1600);
    setTimeout(run, 5000);
  }

  // A position that was live a moment ago is gone (or flipped): SL, TP,
  // liquidation or a manual close on the exchange closed it. Grab the chart
  // as it looks right now for the exit screenshot, attach it, then sync.
  async function handlePositionClosed(sym, prevSide) {
    try {
      const side = /buy|long/i.test(String(prevSide)) ? 'LONG' : 'SHORT';
      let screenshotDataUrl = '';
      if (String(sym).toUpperCase() === String(symbol).toUpperCase()) {
        screenshotDataUrl = captureLiveTerminalChartPng();
      }
      if (screenshotDataUrl) {
        await api.post('/api/journal/attach-exit-shot', {
          symbol: sym,
          side,
          screenshotDataUrl,
          timeframe: activeTerminalTimeframe(),
          caption: 'Chart at close',
        }).catch(() => {});
      }
      const res = await api.post('/api/journal/sync', { symbol: sym }).catch(() => null);
      if (res?.updated?.length) showToast(`Journal updated: ${sym} closed`);
    } catch { /* best effort — the journal page backfills the exit chart */ }
  }

  // For a manual "Close All": capture the chart while the position is still
  // open on screen, then hand it to the journal entry as its exit screenshot.
  function handlePositionClosing(info) {
    if (!info || info.label !== 'all') return;
    if (String(info.symbol).toUpperCase() !== String(symbol).toUpperCase()) return;
    const screenshotDataUrl = captureLiveTerminalChartPng();
    if (!screenshotDataUrl) return;
    api.post('/api/journal/attach-exit-shot', {
      symbol: info.symbol,
      side: /buy|long/i.test(String(info.side)) ? 'LONG' : 'SHORT',
      screenshotDataUrl,
      timeframe: activeTerminalTimeframe(),
      caption: 'Chart at close',
    }).catch(() => {});
  }

  // Watch the live position list (polled every 5s above) for positions that
  // disappear between polls — that is a stop-loss, take-profit or liquidation.
  const prevPositionsRef = useRef(new Map());
  const positionContextRef = useRef('');
  useEffect(() => {
    const context = `${exchange}|${activeAccountId}|${category}|${demo ? 'demo' : 'live'}|${creds?.apiKey || ''}`;
    const prev = prevPositionsRef.current;
    if (positionContextRef.current && positionContextRef.current !== context) {
      prev.clear(); // account / market switched — not a close
      positionContextRef.current = context;
      return;
    }
    positionContextRef.current = context;

    const next = new Map();
    const sideNow = new Map();
    for (const p of livePositions || []) {
      const sym = String(p.symbol).toUpperCase();
      next.set(`${sym}:${p.side}`, p);
      sideNow.set(sym, p.side);
    }
    const closed = [];
    for (const [, p] of prev) {
      const sym = String(p.symbol).toUpperCase();
      const now = sideNow.get(sym);
      if (now === undefined || String(now) !== String(p.side)) closed.push(p);
    }
    prev.clear();
    for (const [k, v] of next) prev.set(k, v);
    for (const p of closed) handlePositionClosed(p.symbol, p.side);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [livePositions]);

  async function changeAccount(id) {
    const account = accounts.find((item) => item.id === id);
    if (!account) return;
    const switched = await selectAccount(id);
    if (!switched) {
      showToast('✗ Account switch failed — your previous account is still active.');
      return;
    }
    setLivePositions([]);
    setLiveRefresh((value) => value + 1);
    setActiveTab('positions');
  }

  function changeCategory(next) {
    setCategory(next);
  }

  // Apply any entry/sl/tp that came along with a cross-page prefill.
  useEffect(() => {
    if (bootRef.current.prefill) {
      const p = bootRef.current.prefill;
      // AI-22: prefill levels are untrusted (sessionStorage) — validate
      // schema/sides before they reach the order form.
      const checked = validateAiLevels({ direction: p.dir, entry: p.entry, sl: p.sl, tp: p.tp });
      if (checked.ok && checked.value.direction !== 'NEUTRAL') {
        setApplySignal({ nonce: Date.now(), entry: checked.value.entry, sl: checked.value.sl, tp: checked.value.tp, dir: checked.value.direction });
        setSideTab('trade');
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Cross-tab notice from Coin-Detail after it places an order (BroadcastChannel('orders')).
  useEffect(() => {
    let channel;
    try {
      channel = new BroadcastChannel('orders');
      channel.onmessage = (e) => {
        if (e.data?.type === 'position:new') {
          openTab('positions');
          showToast(`✓ Position opened: ${e.data.symbol || ''}`);
        }
      };
    } catch { /* BroadcastChannel unsupported in this browser — ignore */ }
    return () => channel?.close();
  }, []);

  // Price-alert trigger notifications via socket.io.
  useEffect(() => {
    if (typeof window.io !== 'function') return;
    const sock = window.io(API_BASE || undefined, { withCredentials: true });
    sock.on('price_alert:triggered', (data) => {
      loadAlerts();
      showToast(`Price alert: ${data.symbol} hit ${data.targetPrice}`);
    });
    return () => sock.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadAlerts = useCallback(async () => {
    try {
      const list = await api.get('/api/alerts/price');
      const mine = (Array.isArray(list) ? list : []).filter((a) => String(a.symbol || '').includes('_') === isForex);
      setAlerts(mine);
      setAlertCount(mine.length);
    } catch { /* ignore */ }
  }, [isForex]);

  useEffect(() => { if (activeTab === 'pricealerts') loadAlerts(); }, [activeTab, loadAlerts]);

  async function submitAlert() {
    setPaErr(null);
    let s = paSymbol.trim().toUpperCase().replace(/[^A-Z0-9_/]/g, '');
    if (isForex) {
      s = s.replace(/\//g, '_');
      if (/^[A-Z]{6}$/.test(s)) s = `${s.slice(0, 3)}_${s.slice(3)}`;
      if (!/^[A-Z0-9]{2,6}_[A-Z0-9]{2,5}$/.test(s)) { setPaErr('Enter a forex pair such as EUR_USD.'); return; }
    }
    const price = parseFloat(paPrice);
    if (!s) { setPaErr('Enter a symbol.'); return; }
    if (Number.isNaN(price) || price <= 0) { setPaErr('Enter a valid price.'); return; }
    // Reject targets already on the wrong side of the live price — those would
    // fire on the very next price-alert poll and look like a glitch.
    const livePrice = Number(ticker?.price ?? ticker?.lastPrice) || 0;
    if (livePrice > 0 && s === String(symbol || '').toUpperCase().replace(/\//g, '_')) {
      if (paDir === 'above' && price <= livePrice) { setPaErr(`Target must be above the current price (${livePrice}).`); return; }
      if (paDir === 'below' && price >= livePrice) { setPaErr(`Target must be below the current price (${livePrice}).`); return; }
    }
    try {
      await api.post('/api/alerts/price', { symbol: s, targetPrice: price, direction: paDir, currentPriceWhenSet: livePrice || 0 });
      setPaSymbol(''); setPaPrice('');
      loadAlerts();
    } catch (e) {
      setPaErr(e.data?.error || e.message);
    }
  }

  async function deleteAlert(id) {
    try { await api.del(`/api/alerts/price/${id}`); loadAlerts(); } catch { /* ignore */ }
  }

  // AI-23: switching symbol/timeframe invalidates prior AI levels.
  useEffect(() => { ai.clear(); }, [symbol, aiTf]); // eslint-disable-line react-hooks/exhaustive-deps

  async function runAI() {
    try {
      await ai.run(symbol, aiTf, { assetClass: isForex ? 'forex' : 'crypto' });
    } catch { /* error is rendered in the AI panel */ }
  }

  function applyAiToForm() {
    if (!ai.result) return;
    // AI-22/23: re-validate against live price + exact context at apply time.
    if (!aiResultAppliesTo(ai.result, { symbol, timeframe: aiTf })) {
      showToast('✗ AI result is stale or for a different symbol/timeframe — re-run analysis.');
      ai.clear();
      return;
    }
    const checked = validateAiLevels(ai.result, { currentPrice: Number(ticker?.lastPrice) || ai.result.context?.price });
    if (!checked.ok) {
      showToast(`✗ ${checked.error}`);
      return;
    }
    const r = checked.value;
    if (r.direction === 'NEUTRAL') return;
    setApplySignal({ nonce: Date.now(), entry: r.entry, sl: r.sl, tp: r.tp, dir: r.direction });
    setSideTab('trade');
    if (r.warnings?.length) showToast(`⚠ ${r.warnings.join(' ')}`);
  }

  const fxInst = isForex ? fxInstruments.find((i) => i.symbol === symbol) : null;
  const symBase = isForex
    ? (fxInst?.displaySymbol || symbol.replace('_', '/'))
    : symbol.replace('USDT', '');
  const symbolSub = demo
    ? (isForex ? 'Scanr Demo · Forex' : `Scanr Demo · ${category === 'linear' ? 'Perp' : 'Spot'}`)
    : isForex
      ? `OANDA${oandaConnected ? ' Live' : ''} · Forex`
      : `${exchange === 'binance' ? 'Binance' : 'Bybit'} · ${category === 'linear' ? 'Perp' : 'Spot'}`;
  const displayPairHdr = isForex
    ? symBase
    : `${symBase}/USDT`;

  return (
    <div className={`terminal-page${mobileTradeOpen ? ' mobile-trade-open' : ''}`}>
      <h1 className="visually-hidden">Trading terminal - {displayPairHdr} on {demo ? 'Scanr Demo' : isForex ? 'OANDA Live' : 'Binance'}</h1>
      {toast && <div className="term-toast">{toast}</div>}

      <div className="term-market-strip">
        <div className="tms-ident" ref={coinPickerRef}>
          <button
            type="button"
            className="tms-coin-btn"
            onClick={(e) => { e.stopPropagation(); setCoinPickerOpen((v) => !v); setCoinQuery(''); }}
            aria-haspopup="listbox"
            aria-expanded={coinPickerOpen}
            title={isForex ? 'Switch chart and trading pair' : 'Switch chart and trading coin'}
          >
            {isForex ? <span className="fx-flag" aria-hidden="true">FX</span> : <CoinIcon symbol={symbol} size={26} />}
            <span className="tms-coin-text">
              <span className="tms-sym">{displayPairHdr}</span>
              <span className="tms-exch">{symbolSub}</span>
            </span>
            <i className="fa-solid fa-chevron-down" aria-hidden="true" />
          </button>
          {coinPickerOpen && (
            <div className="tms-coin-menu" onClick={(e) => e.stopPropagation()}>
              <input
                className="tms-coin-search"
                placeholder={isForex ? 'Search pair…' : 'Search coin…'}
                aria-label={isForex ? 'Search currency pair' : 'Search coin'}
                autoFocus
                value={coinQuery}
                onChange={(e) => setCoinQuery(e.target.value)}
              />
              <div className="tms-coin-list" role="listbox" aria-label={isForex ? 'Currency pairs' : 'Coins'}>
                {coinMatches.map((item) => (
                  <button
                    type="button"
                    key={item}
                    role="option"
                    aria-selected={item === symbol}
                    className={item === symbol ? 'active' : ''}
                    onClick={() => { setSymbol(item); setCoinPickerOpen(false); setCoinQuery(''); }}
                  >
                    {isForex ? (
                      <>
                        <span className="fx-flag" style={{ width: 18, height: 18, fontSize: 8, borderRadius: 5 }}>FX</span>
                        <span>{fxInstruments.find((i) => i.symbol === item)?.displaySymbol || item.replace('_', '/')}<small>{item}</small></span>
                      </>
                    ) : (
                      <>
                        <CoinIcon symbol={item} size={18} />
                        <span>{item.replace('USDT', '')}<small>/USDT</small></span>
                      </>
                    )}
                  </button>
                ))}
                {!coinMatches.length && <div className="tms-coin-empty">No match</div>}
              </div>
            </div>
          )}
        </div>
        <div className="tms-stat">
          <span>Last price</span>
          {!tickerLoaded ? <b className="tms-skel" aria-label="Loading last price" /> : <b>{fmtPrice(lastPrice)}</b>}
        </div>
        <div className="tms-stat">
          <span>{isForex ? 'Session change' : '24h change'}</span>
          {!tickerLoaded ? <b className="tms-skel tms-skel-sm" aria-label={isForex ? 'Loading session change' : 'Loading 24h change'} /> : <b className={changePct >= 0 ? 'up' : 'down'}>{Number.isFinite(changePct) ? `${changePct >= 0 ? '+' : ''}${changePct.toFixed(2)}%` : '—'}</b>}
        </div>
        <div className="tms-stat">
          <span>{isForex ? 'Spread (est.)' : '24h volume'}</span>
          {!tickerLoaded ? (
            <b className="tms-skel" aria-label={isForex ? 'Loading spread' : 'Loading 24h volume'} />
          ) : isForex ? (
            <b>{Number.isFinite(Number(ticker?.spreadPips)) ? `${Number(ticker.spreadPips).toFixed(2)} pips` : '—'}</b>
          ) : <b>{fmtVol(quoteVol)}</b>}
        </div>
        <div className="tms-right">
          {accounts.length ? (
            <select className="tms-account" value={selectedAccountId || ''} onChange={(e) => changeAccount(e.target.value)} aria-label="Trading account">
              {accountNeedsSelection && <option value="" disabled>Choose account…</option>}
              {accounts.map((account) => <option key={account.id} value={account.id}>{account.label}</option>)}
            </select>
          ) : <a className="tms-connect" href="/settings">Connect account</a>}
          <a className="tms-manage" href="/settings">Manage</a>
        </div>
        <button type="button" className="tms-more-btn" onClick={() => setMobileDetailsOpen(true)} aria-label="Market details, positions and orders" aria-haspopup="dialog">
          <i className="fa-solid fa-ellipsis-vertical" aria-hidden="true" />
        </button>
      </div>

      {isMobile && mobileDetailsOpen && (
        <div className="term-mobile-details" role="dialog" aria-modal="true" aria-label={`${displayPairHdr} market details`}>
          <div className="tmd-head">
            <span className="tmd-head-pair">
              {isForex ? <span className="fx-flag" aria-hidden="true">FX</span> : <CoinIcon symbol={symbol} size={24} />}
              <span className="tms-coin-text"><span className="tms-sym">{displayPairHdr}</span><span className="tms-exch">{symbolSub}</span></span>
            </span>
            <button type="button" className="tmd-close" onClick={() => setMobileDetailsOpen(false)} aria-label="Close market details">
              <i className="fa-solid fa-xmark" aria-hidden="true" />
            </button>
          </div>
          <h2 className="tmd-title">Market info</h2>
          <div className="tmd-cards">
            <div className="tmd-card"><span>Last price</span><b>{tickerLoaded ? fmtPrice(lastPrice) : '—'}</b></div>
            <div className="tmd-card"><span>{isForex ? 'Session change' : '24h change'}</span><b className={changePct >= 0 ? 'up' : 'down'}>{Number.isFinite(changePct) ? `${changePct >= 0 ? '+' : ''}${changePct.toFixed(2)}%` : '—'}</b></div>
            <div className="tmd-card"><span>{isForex ? 'Spread (est.)' : '24h volume'}</span><b>{isForex ? (Number.isFinite(Number(ticker?.spreadPips)) ? `${Number(ticker.spreadPips).toFixed(2)} pips` : '—') : fmtVol(quoteVol)}</b></div>
            <div className="tmd-card"><span>Account</span><b>{activeAccount?.label || 'Not connected'}</b></div>
          </div>
          <div className="tmd-account-row">
            {accounts.length ? (
              <select className="tms-account" value={selectedAccountId || ''} onChange={(e) => changeAccount(e.target.value)} aria-label="Trading account">
                {accountNeedsSelection && <option value="" disabled>Choose account…</option>}
                {accounts.map((account) => <option key={account.id} value={account.id}>{account.label}</option>)}
              </select>
            ) : <a className="tms-connect" href="/settings">Connect account</a>}
            <a className="tms-manage" href="/settings">Manage</a>
          </div>
          <h2 className="tmd-title">Widgets</h2>
          <div className="tmd-widgets">
            {[['positions', 'Positions', posCount], ['orders', 'Open orders', ordCount + (demo ? smartCount : 0)], ['assets', 'Assets', 0], ['history', 'History', 0], ['pricealerts', 'Price alerts', alertCount]].map(([tab, label, count]) => (
              <button key={tab} type="button" className={activeTab === tab ? 'active' : ''} onClick={() => { setMobileDetailsOpen(false); openTab(tab); }}>
                {label}{count > 0 && <span className="tmd-badge">{count}</span>}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="term-top-layout">
        <div className="term-chart-col sc-host">
          <ScanrChart
            symbol={symbol}
            feed={chartFeed}
            position={chartPosition}
            onUpdateProtection={updateChartProtection}
            onClosePosition={closeChartPosition}
            onProtectionNotice={(message, isError) => showToast((isError ? '✗ ' : '⚠ ') + message)}
          />
          {demo ? (
            <div className="term-demo-note">
              <i className="fa-solid fa-circle-info" />
              Live market data on a Scanr Demo account - orders are simulated with virtual funds.
            </div>
          ) : isForex && (
            <div className="term-demo-note">
              <i className="fa-solid fa-circle-info" />
              Charts and prices use free forex data (Yahoo Finance). Orders execute on your OANDA live account.
            </div>
          )}
        </div>

        <div className="term-bottom-section">
          <div className="trd-tabs">
            <button type="button" className={`trd-tab ${activeTab === 'positions' ? 'active' : ''}`} onClick={() => openTab('positions')}>Positions <span className="trd-tab-badge">{posCount}</span></button>
            <button type="button" className={`trd-tab ${activeTab === 'orders' ? 'active' : ''}`} onClick={() => openTab('orders')}>Open Orders <span className="trd-tab-badge">{ordCount + (demo ? smartCount : 0)}</span></button>
            <button type="button" className={`trd-tab ${activeTab === 'assets' ? 'active' : ''}`} onClick={() => openTab('assets')}>Assets</button>
            <button type="button" className={`trd-tab ${activeTab === 'history' ? 'active' : ''}`} onClick={() => openTab('history')}>History</button>
            <button type="button" className={`trd-tab ${activeTab === 'pricealerts' ? 'active' : ''}`} onClick={() => openTab('pricealerts')}>Price Alerts <span className="trd-tab-badge">{alertCount}</span></button>
            <button type="button" className="term-bottom-toggle" onClick={() => setBottomOpen((v) => !v)} title={bottomOpen ? 'Collapse panel' : 'Expand panel'}>
              <i className={`fa-solid fa-chevron-${bottomOpen ? 'down' : 'up'}`} />
            </button>
          </div>

          {bottomOpen && (
          <div className="term-bottom-body">

          {isForex ? (
            <>
              {activeTab === 'orders' && (
                <TerminalSmartOrdersPanel
                  mode="working"
                  assetClass="forex"
                  symbol={symbol}
                  focusOrderId={smartOrderFocus}
                  onCountChange={({ active }) => setSmartCount(Number(active) || 0)}
                />
              )}
              {activeTab === 'history' && (
                <TerminalSmartOrdersPanel mode="history" assetClass="forex" symbol={symbol} />
              )}
            <ForexDockPanel
              key={`${activeAccountId}-forex-dock`}
              tab={activeTab}
              store={fxStore}
              demo={demo}
              accountId={activeAccountId}
              symbol={symbol}
              price={Number(ticker?.price) || 0}
              instruments={fxInstruments}
              refreshKey={liveRefresh}
              onToast={(text, ok) => showToast((ok === 'err' ? '✗ ' : '✓ ') + text)}
              onCounts={({ positions: p, orders: o, alerts: a }) => {
                if (p != null) setPosCount(p);
                if (o != null) setOrdCount(o);
                if (a != null) setAlertCount(a);
              }}
              onShareTrade={setShareTrade}
            />
            </>
          ) : (
          <>
          {activeTab === 'positions' && (
            <div className="trd-page">
              <div className="term-page-head"><span>{demo ? 'Demo positions' : 'Live positions'} · auto-refreshes every 5s</span></div>
              <PositionsList
                key={`${activeAccountId}-${exchange}-${category}-positions`}
                exchange={exchange}
                demo={demo}
                demoClass={isForex ? 'forex' : 'crypto'}
                accountId={activeAccountId}
                creds={creds} clockOffset={clockOffset} category={category}
                onModify={(p) => setModifyPosition(p)}
                onShareTrade={setShareTrade}
                onCountChange={setPosCount}
                onBeforeClose={handlePositionClosing}
                onClosed={(text, isErr) => {
                  showToast((isErr ? '✗ ' : '✓ ') + text);
                  setLiveRefresh((value) => value + 1);
                  if (!isErr) syncJournalSoon();
                }}
              />
            </div>
          )}
          {activeTab === 'orders' && (
            <>
            <TerminalSmartOrdersPanel
              mode="working"
              assetClass="crypto"
              symbol={symbol}
              focusOrderId={smartOrderFocus}
              onCountChange={({ active }) => setSmartCount(Number(active) || 0)}
            />
            <div className="trd-page">
              <div className="term-page-head"><span>Pending limit orders</span></div>
              <OrdersList
                key={`${activeAccountId}-${exchange}-${category}-orders`}
                exchange={exchange}
                demo={demo}
                demoClass={isForex ? 'forex' : 'crypto'}
                accountId={activeAccountId}
                creds={creds} clockOffset={clockOffset} category={category} allowModify={exchange === 'bybit'}
                onModify={(o) => setModifyOrder(o)}
                onCountChange={setOrdCount}
                onCancelled={(text, isErr) => showToast((isErr ? '✗ ' : '✓ ') + text)}
              />
            </div>
            </>
          )}
          {activeTab === 'assets' && (
            <div className="trd-page">
              <div className="term-page-head"><span>{demo ? 'Scanr Demo · virtual balance' : exchange === 'binance' ? `Binance ${category === 'spot' ? 'spot' : 'futures'} balances` : 'Bybit wallet balances'}</span></div>
              <AssetsList key={`${activeAccountId}-${exchange}-${category}-assets`} exchange={exchange} demo={demo} creds={creds} clockOffset={clockOffset} category={category} />
            </div>
          )}
          {activeTab === 'history' && (
            <>
            <TerminalSmartOrdersPanel mode="history" assetClass="crypto" symbol={symbol} />
            <div className="trd-page trd-page-history">
              <div className="term-page-head"><span>Closed trades · last 90 days</span></div>
              <TradeHistory
                key={`${activeAccountId}-${exchange}-${category}-history`}
                exchange={exchange}
                demo={demo}
                demoClass={isForex ? 'forex' : 'crypto'}
                creds={creds}
                clockOffset={clockOffset}
                category={category}
                onShareTrade={setShareTrade}
              />
            </div>
            </>
          )}
          {activeTab === 'pricealerts' && (
            <div className="trd-page">
              <div className="term-alert-form">
                <div className="trd-field">
                  <label>Symbol</label>
                  <input className="trd-input" style={{ textTransform: 'uppercase' }} placeholder="e.g. BTCUSDT" value={paSymbol} onChange={(e) => setPaSymbol(e.target.value)} />
                </div>
                <div className="trd-field">
                  <label>Target Price</label>
                  <input className="trd-input" type="number" step="any" placeholder="0.00" value={paPrice} onChange={(e) => setPaPrice(e.target.value)} />
                </div>
                <div className="trd-field">
                  <label>Direction</label>
                  <div className="term-dir-row">
                    <button type="button" className={`term-dir-pill above ${paDir === 'above' ? 'active' : ''}`} onClick={() => setPaDir('above')}><i className="fa-solid fa-arrow-up" aria-hidden="true" /> Above</button>
                    <button type="button" className={`term-dir-pill below ${paDir === 'below' ? 'active' : ''}`} onClick={() => setPaDir('below')}><i className="fa-solid fa-arrow-down" aria-hidden="true" /> Below</button>
                  </div>
                </div>
                <button type="button" className="term-set-alert-btn" onClick={submitAlert}>Set Alert</button>
              </div>
              {paErr && <div style={{ fontSize: 11, color: 'var(--accent-red)', marginBottom: '0.5rem', fontWeight: 600 }}>{paErr}</div>}
              {alerts.length === 0 ? <div className="trd-empty">No active price alerts</div> : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                  {alerts.map((a) => (
                    <div key={a._id} className="term-alert-row">
                      <span className="term-alert-sym">{a.symbol}</span>
                      <span className="term-alert-price">{a.targetPrice}</span>
                      <span className={`term-alert-dir ${a.direction}`}><i className={`fa-solid ${a.direction === 'above' ? 'fa-arrow-up' : 'fa-arrow-down'}`} aria-hidden="true" /> {a.direction === 'above' ? 'Above' : 'Below'}</span>
                      <span className="term-alert-date">{new Date(a.createdAt).toLocaleString()}</span>
                      <button type="button" className="term-alert-del" onClick={() => deleteAlert(a._id)} aria-label={`Delete ${a.symbol} alert`} title="Delete alert"><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
          </>
          )}
          </div>
          )}
        </div>
      </div>

      <div className="term-order-sidebar">
        <div className="term-mobile-trade-head">
          <button type="button" className="term-mobile-back" onClick={closeMobileTrade}>
            <i className="fa-solid fa-chevron-left" aria-hidden="true" /> Chart
          </button>
          <strong>{sideTab === 'ai' ? 'AI Analysis' : 'Place order'}</strong>
          <span className="term-mobile-trade-pair">{displayPairHdr}</span>
        </div>
        <div className="term-side-tabs">
          <button type="button" className={sideTab === 'trade' ? 'active' : ''} onClick={() => setSideTab('trade')}>Trade</button>
          <button type="button" className={sideTab === 'ai' ? 'active' : ''} onClick={() => setSideTab('ai')}>AI Analysis</button>
        </div>

        {sideTab === 'trade' ? (
        isForex ? (
        <ForexOrderForm
          accountId={activeAccountId}
          switching={accountSwitching || accountsLoading}
          symbol={symbol}
          instruments={fxInstruments}
          ticker={ticker}
          store={fxStore}
          demo={demo}
          account={fxAccount}
          applySignal={applySignal}
          onPlaceOrder={(result) => {
            setLiveRefresh((v) => v + 1);
            openTab(result?.orderType === 'Limit' ? 'orders' : 'positions');
          }}
          onSmartOrderCreated={focusSmartOrder}
          onToast={(text, ok) => showToast((ok === false ? '✗ ' : '✓ ') + text)}
        />
        ) : (
        <OrderForm
          accountId={activeAccountId}
          switching={accountSwitching || accountsLoading}
          symbol={symbol}
          onSymbolChange={setSymbol}
          category={category}
          onCategoryChange={changeCategory}
          creds={creds}
          exchange={exchange}
          binanceConnected={binanceConnected}
          binanceTestnet={false}
          demo={demo}
          clockOffset={clockOffset}
          qtyModes={['cost']}
          notifyDiscordOnOrder
          onPlaceOrder={(result) => {
            openTab(result?.orderType === 'Limit' ? 'orders' : 'positions');
            autoJournalOrder(result);
          }}
          applySignal={applySignal}
          advancedCollapsible
          enableSmartOrders
          onSmartOrderCreated={focusSmartOrder}
        />
        )
        ) : (
        <div className="term-ai-panel">
          <div className="term-ai-head">🤖 AI Analysis</div>
          <select className="trd-input" value={aiTf} onChange={(e) => setAiTf(e.target.value)}>
            {(isForex ? AI_TF_OPTIONS_FX : AI_TF_OPTIONS).map((tf) => <option key={tf} value={tf}>{isForex ? tf.toUpperCase() : TF_LABELS[tf]}</option>)}
          </select>
          <button type="button" className="term-ai-btn" disabled={ai.loading} onClick={runAI}>
            {ai.loading ? '⏳ Analyzing…' : '🤖 Analyze with AI'}
          </button>
          <div className="term-ai-info">{symBase} · {isForex ? aiTf.toUpperCase() : TF_LABELS[aiTf]}</div>
          {ai.error && !ai.loading && <div style={{ color: 'var(--accent-red)', fontSize: 12, padding: '0.5rem' }}>✗ {ai.error.message}</div>}
          {ai.result && !ai.loading && (
            <div className="term-ai-result">
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.4rem' }}>
                <span style={{ fontWeight: 800, color: ai.result.direction === 'LONG' ? 'var(--accent-bull)' : ai.result.direction === 'SHORT' ? 'var(--accent-red)' : 'var(--text-muted)' }}>
                  {ai.result.direction === 'LONG' ? '▲' : ai.result.direction === 'SHORT' ? '▼' : '◆'} {ai.result.direction}
                </span>
                <span style={{ fontSize: 10, fontWeight: 700 }}>{ai.result.confidence}</span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.25rem', marginBottom: '0.4rem' }}>
                {[['Entry', ai.result.entry], ['SL', ai.result.sl], ['TP', ai.result.tp], ['R:R', ai.result.rr]].map(([l, v]) => (
                  <div key={l} className="term-ai-metric"><div>{l}</div><div>{v != null ? v : '—'}</div></div>
                ))}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.55, marginBottom: '0.4rem', maxHeight: 80, overflowY: 'auto' }}>{ai.result.reasoning}</div>
              {ai.result.direction !== 'NEUTRAL' && ai.result.entry && ai.result.sl && (
                <button type="button" className="term-ai-apply" onClick={applyAiToForm}>⚡ Apply to Order Form</button>
              )}
            </div>
          )}
        </div>
        )}
      </div>

      {/* Phones: chart and order ticket are separate pages, like a mobile
          exchange app. Hidden on desktop via CSS. */}
      <div className="term-mobile-tradebar">
        <button type="button" className="term-mobile-tradebtn primary" onClick={() => openMobileTrade('trade')}>
          <i className="fa-solid fa-right-left" aria-hidden="true" /> Trade
        </button>
        <button type="button" className={`term-mobile-tradebtn${sideTab === 'ai' ? ' active' : ''}`} onClick={() => openMobileTrade('ai')}>
          <i className="fa-solid fa-wand-magic-sparkles" aria-hidden="true" /> AI Analysis
        </button>
      </div>

      <ModifyPositionModal
        open={!!modifyPosition} position={modifyPosition} exchange={exchange} demo={demo} accountId={activeAccountId}
        onClose={() => setModifyPosition(null)} onSaved={() => { setLiveRefresh((v) => v + 1); }}
      />
      <ModifyOrderModal
        open={!!modifyOrder} order={modifyOrder} category={category} exchange={exchange} creds={creds} clockOffset={clockOffset}
        onClose={() => setModifyOrder(null)} onSaved={() => {}}
      />
      {shareTrade && (
        <TradeShareModal
          trade={shareTrade}
          onClose={() => setShareTrade(null)}
          onToast={(text, isErr) => showToast((isErr ? '✗ ' : '✓ ') + text)}
        />
      )}
    </div>
  );
}
