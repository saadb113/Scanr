import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api/client';
import CoinIcon from '../CoinIcon';
import ScanrChart from '../chart/ScanrChart';
import { createLiveFeed } from '../chart/liveChartFeed';
import {
  n, fmtNum, fmtUsdt, fmtPrice, fmtSignedPct, defaultTpSl, previewSpot, roundTick, FEE_RATE,
} from '../../utils/spotGridMath';
import './GridSetupPage.css';
import './SpotGridDetail.css';

const TABS = [
  { id: 'overview', label: 'Overview', icon: 'fa-gauge-high' },
  { id: 'levels', label: 'Levels', icon: 'fa-layer-group' },
  { id: 'analytics', label: 'Analytics', icon: 'fa-chart-line' },
  { id: 'settings', label: 'Settings', icon: 'fa-sliders' },
];
const splitSym = (s) => {
  const u = String(s || '').toUpperCase();
  for (const q of ['USDT', 'USDC', 'FDUSD', 'BUSD', 'BTC', 'ETH', 'BNB', 'TRY', 'EUR']) if (u.length > q.length && u.endsWith(q)) return { base: u.slice(0, -q.length), quote: q, pair: `${u.slice(0, -q.length)}/${q}` };
  return { base: u.slice(0, -4), quote: u.slice(-4), pair: u };
};
const cap = (s) => String(s || '').charAt(0).toUpperCase() + String(s || '').slice(1);
const fmtDate = (v) => { if (!v) return '—'; try { return new Date(v).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); } catch { return '—'; } };
const fmtTime = (v) => { if (!v) return '—'; try { return new Date(v).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); } catch { return '—'; } };
function fmtRuntime(start, end) {
  if (!start) return '—';
  const ms = Math.max(0, (end ? new Date(end).getTime() : Date.now()) - new Date(start).getTime());
  const d = Math.floor(ms / 86400000); const h = Math.floor((ms % 86400000) / 3600000); const m = Math.floor((ms % 3600000) / 60000);
  return `${d}D ${h}H ${m}M`;
}
const reasonLabel = { take_profit: 'Take profit hit', stop_loss: 'Stop loss hit', auto_close: 'Auto-closed', stop_sell: 'Stopped — inventory sold', stop_keep: 'Stopped — base kept', '': '' };
function upDown(v) { return n(v) >= 0 ? 'up' : 'down'; }
function initForm(b) {
  return {
    name: b.name || '', lowerPrice: b.lowerPrice ?? '', upperPrice: b.upperPrice ?? '', gridCount: b.gridCount ?? 15, gridMode: b.gridMode || 'geometric',
    takeProfitEnabled: b.takeProfitEnabled !== false, takeProfitPrice: b.takeProfitPrice ?? '', stopLossEnabled: b.stopLossEnabled !== false, stopLossPrice: b.stopLossPrice ?? '',
    autoCloseEnabled: !!b.autoCloseEnabled, autoCloseHours: b.autoCloseHours ?? 24, autoTopUpFees: !!b.autoTopUpFees,
    trailingUp: !!b.trailingUp, trailingDown: !!b.trailingDown, behaviorOnTp: b.behaviorOnTp || 'convert_quote', behaviorOnSl: b.behaviorOnSl || 'convert_quote', behaviorOnAutoClose: b.behaviorOnAutoClose || 'convert_quote',
    fundingMode: b.fundingMode === 'both' ? 'both' : 'quote', investmentAmount: b.investmentAmount ?? 0,
  };
}

const SPOT_LIVE_FEED = createLiveFeed({ exchange: 'binance', category: 'spot', testnet: false });

export default function SpotGridDetail({ id }) {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [bot, setBot] = useState(null);
  const [levels, setLevels] = useState([]);
  const [fills, setFills] = useState([]);
  const [entries, setEntries] = useState([]);
  const [logs, setLogs] = useState([]);
  const [ctx, setCtx] = useState({ price: 0, filters: { tickSize: 0.01, minNotional: 5, minimumnQty: 0.001 }, connected: false });
  const [tab, setTab] = useState('overview');
  const [hideGrids, setHideGrids] = useState(false);
  const [hideTrades, setHideTrades] = useState(false);
  const [toast, setToast] = useState('');
  const [modal, setModal] = useState(null); // 'stop' | 'delete' | null
  const [opt, setOpt] = useState('sell');
  const [modalBusy, setModalBusy] = useState(false);
  const [modalErr, setModalErr] = useState('');
  const [form, setForm] = useState(null); const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false); const [saveErr, setSaveErr] = useState('');
  const [advOpen, setAdvOpen] = useState(false);
  const [nowTick, setNowTick] = useState(Date.now());
  const aliveRef = useRef(true);
  useEffect(() => { aliveRef.current = true; if (toast) { const t = setTimeout(() => setToast(''), 3800); return () => clearTimeout(t); } return () => { aliveRef.current = false; }; }, [toast]);
  useEffect(() => { const t = setInterval(() => setNowTick(Date.now()), 20000); return () => clearInterval(t); }, []);

  const refresh = useCallback(async (silent = false) => {
    try {
      const list = await api.get('/api/grid');
      const found = (list?.bots || []).find((b) => String(b._id) === String(id));
      if (!found) { if (aliveRef.current) { setBot(null); setLoading(false); } return; }
      const [lvs, fls, lgs, cx] = await Promise.all([
        api.get(`/api/grid/${encodeURIComponent(id)}/levels`).catch(() => ({ levels: [] })),
        api.get(`/api/grid/${encodeURIComponent(id)}/fills?limit=500`).catch(() => ({ fills: [] })),
        api.get(`/api/grid/logs?botId=${encodeURIComponent(id)}&limit=100`).catch(() => ({ logs: [] })),
        api.get(`/api/grid/spot/context?symbol=${encodeURIComponent(found.symbol)}`).catch(() => null),
      ]);
      if (!aliveRef.current) return;
      setBot(found); setLevels(lvs?.levels || []); setFills(fls?.fills || []); setEntries(Array.isArray(fls?.entries) ? fls.entries : []); setLogs(lgs?.logs || []);
      if (cx) setCtx(cx);
    } catch (e) { if (!silent && aliveRef.current) { setBot(null); } } finally { if (aliveRef.current) setLoading(false); }
  }, [id]);
  useEffect(() => { setLoading(true); setTab('overview'); setDirty(false); refresh(); }, [refresh]);
  useEffect(() => { if (bot && !dirty) setForm(initForm(bot)); }, [bot, dirty]);
  useEffect(() => {
    if (!bot || bot.status !== 'running') return undefined;
    const t = setInterval(() => { refresh(true); }, 6000);
    return () => clearInterval(t);
  }, [bot?.status, refresh]);

  const price = n(ctx?.price); const tick = n(ctx?.filters?.tickSize) || 0.01; const base = splitSym(bot?.symbol).base; const quote = splitSym(bot?.symbol).quote; const pair = splitSym(bot?.symbol).pair;
  const status = bot?.status || 'stopped';
  const inv = useMemo(() => {
    let qty = 0; let cost = 0;
    for (const l of levels) { const q = n(l.lotQty); if (q > 0) { qty += q; cost += q * n(l.lotPrice); } }
    return { qty, cost, avg: qty > 0 ? cost / qty : 0 };
  }, [levels]);
  // Lots the bot currently holds: each is coins already bought, waiting for its paired sell order.
  const openLots = useMemo(() => (levels || []).map((l) => {
    const qty = n(l.lotQty);
    if (!(qty > 0)) return null;
    const entry = n(l.lotPrice);
    const mark = price > 0 ? price : entry;
    return {
      levelIndex: l.levelIndex, qty, entry, value: qty * mark, pnl: qty * (mark - entry),
      sellPrice: n(l.price), hasSellOrder: !!l.orderId, openedAt: l.lotAt || null,
    };
  }).filter(Boolean).sort((a, b) => a.levelIndex - b.levelIndex), [levels, price]);
  const st = useMemo(() => {
    const floating = price > 0 ? inv.qty * (price - inv.avg) : 0;
    const realized = n(bot?.realizedProfit);
    const net = realized + floating;
    const investment = n(bot?.investmentAmount);
    return {
      invQty: inv.qty, avgCost: inv.avg, floating, realized, gridProfit: realized, net,
      netPct: investment > 0 ? (net / investment) * 100 : 0, investment, currentValue: investment + net,
      fees: n(bot?.totalFees), cycles: n(bot?.completedCycles), cyclesToday: fills.filter((f) => new Date(f.filledAt).toDateString() === new Date().toDateString()).length,
      buysOpen: levels.filter((l) => l.orderId && l.side === 'buy').length, sellsOpen: levels.filter((l) => l.orderId && l.side === 'sell').length,
    };
  }, [inv, price, bot, fills]);
  const chartLevels = useMemo(() => levels.map((l) => ({ levelIndex: l.levelIndex, price: n(l.price), side: l.orderId ? l.side : (n(l.price) < price ? 'buy' : 'sell'), qty: n(l.qty) })), [levels, price]);
  const gridOverlayFor = (tpPrice, slPrice, upperPrice, lowerPrice) => {
    const tradeList = [];
    if (!hideTrades) {
      // One arrow per moment/side: green up for every entry (initial market buy,
      // grid buy fills, paired buys of closed cycles), red down for every sell.
      const seen = new Set();
      const add = (tSec, side, price) => {
        if (!(tSec > 0)) return;
        const key = `${side}:${tSec}`;
        if (seen.has(key)) return;
        seen.add(key);
        tradeList.push({ time: tSec, side, price: Number(price) || 0 });
      };
      const sec = (v) => Math.floor(new Date(v || 0).getTime() / 1000);
      for (const f of (fills || []).slice(-150)) {
        add(sec(f.filledAt || f.createdAt), 'sell', n(f.sellPrice));
        add(sec(f.buyAt || f.filledAt || f.createdAt), 'buy', n(f.buyPrice));
      }
      const recorded = Array.isArray(entries) ? entries : [];
      for (const e of recorded.slice(-300)) add(Math.floor(n(e.t) / 1000), 'buy', n(e.price));
      // Older bots started before entry history existed: recover the initial market buy
      // and any earlier grid buy fills that the DB still holds.
      if (!recorded.some((e) => e.kind === 'initial') && bot?.fundingMode === 'quote' && n(bot?.initialBaseQty) > 0 && (bot?.startedAt || bot?.createdAt)) add(sec(bot.startedAt || bot.createdAt), 'buy', n(bot.initialPrice));
      for (const l of (levels || [])) {
        if (l.side === 'buy' && l.filledAt && n(l.filledQty) > 0 && n(l.fillPrice) > 0) add(sec(l.filledAt), 'buy', n(l.fillPrice));
      }
      tradeList.sort((a, b) => a.time - b.time);
    }
    return {
      levels: chartLevels, tp: n(tpPrice), sl: n(slPrice), upper: n(upperPrice), lower: n(lowerPrice), price, tickSize: tick,
      showGrids: !hideGrids,
      trades: tradeList,
    };
  };
  const runtime = fmtRuntime(bot?.startedAt, status === 'running' ? null : (bot?.stoppedAt || null));
  // eslint-disable-next-line no-unused-vars
  const _tick = nowTick;

  function onTabKeyDown(e) {
    let idx = TABS.findIndex((t) => t.id === tab);
    if (e.key === 'ArrowRight') idx = (idx + 1) % TABS.length; else if (e.key === 'ArrowLeft') idx = (idx - 1 + TABS.length) % TABS.length; else if (e.key === 'Home') idx = 0; else if (e.key === 'End') idx = TABS.length - 1; else return;
    e.preventDefault(); setTab(TABS[idx].id); document.getElementById(`bd-tab-${TABS[idx].id}`)?.focus();
  }
  useEffect(() => { if (!modal) return undefined; const h = (e) => { if (e.key === 'Escape' && !modalBusy) setModal(null); }; window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [modal, modalBusy]);
  useEffect(() => { if (!modal) return undefined; const prev = document.body.style.overflow; document.body.style.overflow = 'hidden'; return () => { document.body.style.overflow = prev; }; }, [modal]);

  function openStop() { setModal('stop'); setOpt('sell'); setModalErr(''); }
  function openDelete() { setModal('delete'); setOpt('sell'); setModalErr(''); }
  const baseUrl = `/api/grid/${encodeURIComponent(id)}`;

  async function confirmStop() {
    if (modalBusy) return; setModalBusy(true); setModalErr('');
    try {
      const res = await api.post(`${baseUrl}/stop`, { closePosition: opt === 'sell' });
      if (res && res.ok === false) throw new Error(res.error || 'Could not stop the bot.');
      setModal(null); setToast(opt === 'sell' ? `Grid stopped and ${base} sold at market.` : `Grid stopped — ${base} stays in your account.`); await refresh(true);
    } catch (e) { setModalErr(e.message || 'Could not stop the bot.'); }
    setModalBusy(false);
  }
  async function confirmDelete() {
    if (modalBusy) return; setModalBusy(true); setModalErr('');
    try {
      if (status !== 'stopped') {
        const res = await api.post(`${baseUrl}/stop`, { closePosition: opt === 'sell' });
        if (res && res.ok === false) throw new Error(res.error || 'Could not stop the bot.');
      }
      const removed = await api.del(baseUrl);
      if (removed && removed.ok === false) throw new Error(removed.error || 'Could not delete the bot.');
      navigate('/bots', { replace: true });
    } catch (e) { setModalErr(e.message || 'Could not delete the bot.'); setModalBusy(false); }
  }

  // ── settings form ──
  const prev = useMemo(() => (form ? previewSpot(form, price, ctx.filters || {}) : null), [form, price, ctx.filters]);
  const formErrors = useMemo(() => {
    const out = []; if (!form) return out;
    const lo = n(form.lowerPrice); const hi = n(form.upperPrice); const N = n(form.gridCount); const invAmt = n(form.investmentAmount);
    if (!(lo > 0) || !(hi > lo)) out.push('Grid range is invalid: lower price must be positive and below upper price.');
    else if (price > 0 && !(price > lo && price < hi)) out.push(`Current ${pair} price ${fmtPrice(price)} is outside the grid range ${fmtPrice(lo)}–${fmtPrice(hi)}. Widen the range so it covers the market.`);
    if (!(N >= 2 && N <= 100)) out.push('Grid quantity must be between 2 and 100.');
    if (form.takeProfitEnabled && !(n(form.takeProfitPrice) > hi)) out.push('Take profit price must be higher than the upper price.');
    if (form.stopLossEnabled && !(n(form.stopLossPrice) > 0 && n(form.stopLossPrice) < lo)) out.push('Stop loss price must be lower than the lower price.');
    if (form.autoCloseEnabled && !(n(form.autoCloseHours) >= 1)) out.push('Auto-close hours must be at least 1.');
    if (!(invAmt > 0)) out.push('Investment amount must be greater than 0.');
    else if (prev && invAmt < prev.minInvestment - 1e-9) out.push(`Investment below minimum — this grid needs at least ${fmtNum(prev.minInvestment)} ${quote} with ${Math.round(N)} grids.`);
    return out;
  }, [form, price, ctx.filters, prev, pair, quote]);
  function setF(field, value) { setForm((p) => ({ ...p, [field]: value })); setDirty(true); setSaveErr(''); }
  function toggleF(field) { setForm((p) => ({ ...p, [field]: !p[field] })); setDirty(true); setSaveErr(''); }
  async function saveSettings() {
    if (!form || formErrors.length || saving) return; setSaving(true); setSaveErr('');
    try {
      const payload = {
        name: String(form.name || '').trim(), lowerPrice: n(form.lowerPrice), upperPrice: n(form.upperPrice), gridCount: Math.round(n(form.gridCount)), gridMode: form.gridMode,
        investmentAmount: n(form.investmentAmount), fundingMode: form.fundingMode,
        takeProfitEnabled: !!form.takeProfitEnabled, takeProfitPrice: form.takeProfitEnabled ? n(form.takeProfitPrice) : 0,
        stopLossEnabled: !!form.stopLossEnabled, stopLossPrice: form.stopLossEnabled ? n(form.stopLossPrice) : 0,
        autoCloseEnabled: !!form.autoCloseEnabled, autoCloseHours: n(form.autoCloseHours) || 24, autoTopUpFees: !!form.autoTopUpFees,
        trailingUp: !!form.trailingUp, trailingDown: !!form.trailingDown, behaviorOnTp: form.behaviorOnTp, behaviorOnSl: form.behaviorOnSl, behaviorOnAutoClose: form.behaviorOnAutoClose,
      };
      await api.put(baseUrl, payload); setDirty(false); await refresh(true); setToast('Settings saved.');
    } catch (e) { setSaveErr(e.message || 'Could not save settings.'); }
    setSaving(false);
  }
  async function restartBot() {
    if (saving) return; setSaving(true); setSaveErr('');
    try {
      const res = await api.post(`${baseUrl}/start`, {});
      if (res && res.ok === false) throw new Error(res.error || 'Could not start the grid.');
      setToast('Grid bot restarted.'); await refresh(true);
    } catch (e) { setSaveErr(e.message || 'Could not start the grid.'); }
    setSaving(false);
  }
  const formPctTp = price > 0 && n(form?.takeProfitPrice) > 0 ? (n(form.takeProfitPrice) / price - 1) * 100 : 0;
  const formPctSl = price > 0 && n(form?.stopLossPrice) > 0 ? (n(form.stopLossPrice) / price - 1) * 100 : 0;

  if (loading) return <div className="page-shell bd-page sgd-page"><div className="bd-loading"><i className="fa-solid fa-circle-notch fa-spin" /> Loading grid bot…</div></div>;
  if (!bot) return (
    <div className="page-shell bd-page sgd-page"><div className="bd-empty"><strong>Bot not found</strong><p>This grid bot may have been deleted, or it belongs to another account.</p><div className="bd-empty-actions"><button type="button" className="btn btn-primary" onClick={() => navigate('/bots')}><i className="fa-solid fa-arrow-left" /> Back to all bots</button></div></div></div>
  );

  const isRunning = status === 'running';
  const isDemoBot = bot.exchangeAccount === 'demo:paper';
  const venueText = isDemoBot ? 'Scanr Demo · Paper' : 'Binance Spot';
  const statusLabel = cap(status);
  const enough = st.invQty > 0.00000001;
  const sellReturn = st.invQty * price * (1 - FEE_RATE);
  const quoteLeft = bot.quoteBudget !== undefined && bot.quoteBudget !== null ? Math.max(0, n(bot.quoteBudget)) : Math.max(0, n(bot.investmentAmount) - n(bot.initialBaseBudget));
  const gridRows = [];

  function renderModal() {
    if (!modal) return null;
    const deleting = modal === 'delete';
    const running = status !== 'stopped';
    if (deleting && !running) {
      return (
        <div className="sgd-modal-bg" onMouseDown={(e) => { if (e.target === e.currentTarget && !modalBusy) setModal(null); }}>
          <div className="sgd-modal narrow" role="alertdialog" aria-modal="true" aria-label="Delete Grid bot">
            <div className="sgd-modal-head"><h3>Delete Grid bot</h3><button type="button" className="sgd-modal-x" onClick={() => setModal(null)} aria-label="Close"><i className="fa-solid fa-xmark" /></button></div>
            <div className="sgd-modal-body"><p className="sgd-modal-center">Are you sure you want to delete your grid bot?</p></div>
            {modalErr && <div className="gs-err-box">{modalErr}</div>}
            <div className="sgd-modal-foot"><button type="button" className="gs-btn-ghost" onClick={() => setModal(null)} disabled={modalBusy}>Cancel</button><button type="button" className="sgd-btn-blue" onClick={confirmDelete} disabled={modalBusy}>{modalBusy ? 'Deleting…' : 'Yes'}</button></div>
          </div>
        </div>
      );
    }
    const title = deleting ? `Delete ${pair} grid bot` : `Stop ${pair} grid bot`;
    const intro = deleting ? (running ? 'This bot is currently running. It will be stopped first, then deleted.' : '') : '';
    const sellLabel = deleting ? `Stop, sell the ${base} and delete` : `Stop and sell the ${base}`;
    const keepLabel = deleting ? `Stop without selling the ${base} and delete` : `Stop without selling the ${base}`;
    const sellSub = enough ? `Sell: ${fmtNum(st.invQty, 3)} ${base}` : `No ${base} inventory held`;
    const sellEst = enough ? `Estimated return: ${fmtNum(sellReturn, 2)} ${quote}` : `Estimated return: 0 ${quote}`;
    const keepEst = `Estimated return: ${fmtNum(st.invQty, 3)} ${base}${quoteLeft > 0 ? ` + ${fmtNum(quoteLeft, 2)} ${quote}` : ''}`;
    const footNote = opt === 'sell'
      ? (deleting ? 'The bot will be stopped, all pending orders cancelled, and then permanently deleted.' : `When you stop the bot, the system will cancel all pending orders and sell your ${base} at market price.`)
      : (deleting ? 'The bot will be stopped, all pending orders cancelled, and then permanently deleted.' : `When you stop the bot, the system will cancel all pending orders. Your ${base} stays in your account.`);
    return (
      <div className="sgd-modal-bg" onMouseDown={(e) => { if (e.target === e.currentTarget && !modalBusy) setModal(null); }}>
        <div className="sgd-modal" role="dialog" aria-modal="true" aria-label={title}>
          <div className="sgd-modal-head"><h3>{title}</h3><button type="button" className="sgd-modal-x" onClick={() => setModal(null)} aria-label="Close"><i className="fa-solid fa-xmark" /></button></div>
          {intro && <div className="sgd-modal-intro">{intro}</div>}
          <div className="sgd-modal-body">
            <button type="button" className={`sgd-opt${opt === 'sell' ? ' is-active' : ''}`} aria-pressed={opt === 'sell'} onClick={() => setOpt('sell')}>
              <strong>{sellLabel}</strong><span>{sellSub}</span><span>{sellEst}</span>
            </button>
            <button type="button" className={`sgd-opt${opt === 'keep' ? ' is-active' : ''}`} aria-pressed={opt === 'keep'} onClick={() => setOpt('keep')}>
              <strong>{keepLabel}</strong><span>{keepEst}</span>
            </button>
            <p className="sgd-modal-note">{footNote}</p>
            {modalErr && <div className="gs-err-box">{modalErr}</div>}
          </div>
          <div className="sgd-modal-foot"><button type="button" className="gs-btn-ghost" onClick={() => setModal(null)} disabled={modalBusy}>Cancel</button><button type="button" className={deleting ? 'sgd-btn-danger' : 'sgd-btn-blue'} onClick={deleting ? confirmDelete : confirmStop} disabled={modalBusy}>{modalBusy ? 'Working…' : 'Confirm'}</button></div>
        </div>
      </div>
    );
  }

  function renderStats(compact = false) {
    return (
      <div className={`sgd-stats-grid${compact ? ' compact' : ''}`}>
        <div className="sgd-stat big" title="Net PnL = Grid profit (realized) + Floating P&L (unrealized on coins the bot still holds). Floating P&L moves with the live price."><span>Net PnL</span><strong className={upDown(st.net)}>{fmtNum(st.net, 4)} {quote}</strong><small className={upDown(st.net)}>{fmtSignedPct(st.netPct)} <i>·</i> {st.net >= 0 ? '+' : '-'}{fmtNum(Math.abs(st.net), 2)} {quote === 'USDT' ? 'USD' : quote}</small></div>
        <div className="sgd-stat big"><span>Invested</span><strong>{fmtNum(st.investment, 2)} {quote}</strong><small>{fmtNum(st.currentValue, 2)} {quote === 'USDT' ? 'USD' : quote}</small></div>
        <div className="sgd-stat"><span>Grid profit</span><strong>{fmtNum(st.gridProfit, 2)} {quote}</strong><small>{fmtSignedPct(st.investment > 0 ? (st.gridProfit / st.investment) * 100 : 0)}</small></div>
        <div className="sgd-stat"><span>Floating P&amp;L</span><strong className={upDown(st.floating)}>{fmtNum(st.floating, 4)} {quote}</strong><small className={upDown(st.floating)}>{fmtSignedPct(st.investment > 0 ? (st.floating / st.investment) * 100 : 0)}</small></div>
        <div className="sgd-stat wide"><span>Fees paid</span><strong>{fmtNum(st.fees, 2)} {quote}</strong></div>
        <div className="sgd-stat wide"><span>Cycles today / Total</span><strong>{st.cyclesToday} <i>({st.cycles})</i></strong></div>
        <div className="sgd-stat wide"><span>Runtime / Created on</span><strong>{runtime} <i className="sgd-created">{fmtDate(bot.createdAt)}</i></strong></div>
        <div className="sgd-pnl-formula" title="Net PnL = Grid profit (realized) + Floating P&L (unrealized on coins the bot still holds). Floating P&L moves with the live price.">Net PnL = Grid profit <b className={upDown(st.gridProfit)}>{st.gridProfit >= 0 ? '+' : ''}{fmtNum(st.gridProfit, 4)}</b> + Floating P&amp;L <b className={upDown(st.floating)}>{st.floating >= 0 ? '+' : ''}{fmtNum(st.floating, 4)}</b> = <b className={upDown(st.net)}>{st.net >= 0 ? '+' : ''}{fmtNum(st.net, 4)} {quote}</b></div>
      </div>
    );
  }

  function renderSettingsTab() {
    if (!form || !prev) return null;
    const tickR = tick;
    return (
      <div className="sgd-settings-layout">
        <div className="sgd-chart-card">
          <div className="sgd-chart-card-head"><h3>Chart</h3><div className="sgd-toggles"><button type="button" className="sgd-text-toggle" onClick={() => setHideGrids((v) => !v)}>{hideGrids ? 'Show grids' : 'Hide grids'}</button><button type="button" className="sgd-text-toggle" onClick={() => setHideTrades((v) => !v)}>{hideTrades ? 'Show trades' : 'Hide trades'}</button></div></div>
          <div className="sgd-term-chart">
            <ScanrChart symbol={bot.symbol} feed={SPOT_LIVE_FEED} forcedTimeframe="1h"
              gridOverlay={gridOverlayFor(form.takeProfitEnabled ? form.takeProfitPrice : 0, form.stopLossEnabled ? form.stopLossPrice : 0, form.upperPrice, form.lowerPrice)} />
          </div>
        </div>
        <div className="gs-page sgd-settings-pane">
          <h2 className="sgd-pane-title">Parameters</h2>
          {isRunning && <div className="sgd-note"><i className="fa-solid fa-circle-info" /> This bot is running. Stop it to change its settings, then restart it.</div>}
          <fieldset className="sgd-fieldset" disabled={isRunning || saving}>
            <label className="gs-field-label" htmlFor="sgd-bot-name">Bot name</label>
            <div className="gs-input-box"><input id="sgd-bot-name" value={form.name} onChange={(e) => setF('name', e.target.value)} maxLength={80} /></div>
            <div className="gs-card-head" style={{ marginTop: 14 }}><strong>Parameters</strong><button type="button" className="gs-clear" onClick={() => { const d = defaultTpSl({ lowerPrice: price * 0.9, upperPrice: price * 1.1, price, tickSize: tickR }); setForm((p) => ({ ...p, lowerPrice: roundTick(price * 0.9, tickR), upperPrice: roundTick(price * 1.1, tickR), takeProfitPrice: d.takeProfitPrice, stopLossPrice: d.stopLossPrice })); setDirty(true); }}><i className="fa-solid fa-eraser" /> Reset TP / SL</button></div>
            <div className="gs-field-label">Price range</div>
            <div className="gs-range-row">
              <div className="gs-input-box"><input aria-label="Lower price" inputMode="decimal" value={form.lowerPrice} onChange={(e) => setF('lowerPrice', e.target.value.replace(/[^0-9.]/g, ''))} /></div>
              <span className="gs-range-dash">–</span>
              <div className="gs-input-box"><input aria-label="Upper price" inputMode="decimal" value={form.upperPrice} onChange={(e) => setF('upperPrice', e.target.value.replace(/[^0-9.]/g, ''))} /></div>
            </div>
            <div className="gs-field-label">Grid quantity (2-100)</div>
            <div className="gs-input-box gs-grid-qty"><input aria-label="Grid quantity" inputMode="numeric" value={form.gridCount} onChange={(e) => setF('gridCount', e.target.value.replace(/[^0-9]/g, ''))} /><small>{prev.stepPct.toFixed(2)}% per grid after fees</small></div>
            <div className="gs-toggle-row"><button type="button" role="switch" aria-checked={!!form.takeProfitEnabled} aria-label="Take profit" className={`gs-switch${form.takeProfitEnabled ? ' is-on' : ''}`} onClick={() => toggleF('takeProfitEnabled')}><span /></button><i className="fa-solid fa-arrow-up-right-from-square gs-tp-ic" /><span className="gs-toggle-text">Take profit</span></div>
            {form.takeProfitEnabled && <div className="gs-input-box gs-level-input"><input aria-label="Take profit price" inputMode="decimal" value={form.takeProfitPrice} onChange={(e) => setF('takeProfitPrice', e.target.value.replace(/[^0-9.]/g, ''))} /><small className={formPctTp >= 0 ? 'up' : 'down'}>{fmtSignedPct(formPctTp)}</small></div>}
            <div className="gs-toggle-row"><button type="button" role="switch" aria-checked={!!form.stopLossEnabled} aria-label="Stop loss" className={`gs-switch${form.stopLossEnabled ? ' is-on' : ''}`} onClick={() => toggleF('stopLossEnabled')}><span /></button><i className="fa-solid fa-arrow-down-right-from-square gs-sl-ic" /><span className="gs-toggle-text">Stop loss</span></div>
            {form.stopLossEnabled && <div className="gs-input-box gs-level-input"><input aria-label="Stop loss price" inputMode="decimal" value={form.stopLossPrice} onChange={(e) => setF('stopLossPrice', e.target.value.replace(/[^0-9.]/g, ''))} /><small className={formPctSl >= 0 ? 'up' : 'down'}>{fmtSignedPct(formPctSl)}</small></div>}
            <div className="gs-toggle-row"><button type="button" role="switch" aria-checked={!!form.autoCloseEnabled} aria-label="Auto-close" className={`gs-switch${form.autoCloseEnabled ? ' is-on' : ''}`} onClick={() => toggleF('autoCloseEnabled')}><span /></button><i className="fa-regular fa-clock gs-muted-ic" /><span className="gs-toggle-text">Auto-close</span></div>
            {form.autoCloseEnabled && <div className="gs-input-box gs-level-input gs-autoclose-box"><i className="fa-regular fa-clock gs-muted-ic" /><input aria-label="Auto-close hours" inputMode="decimal" value={form.autoCloseHours} onChange={(e) => setF('autoCloseHours', e.target.value.replace(/[^0-9.]/g, ''))} /><small>hours after start</small></div>}
            <div className="gs-toggle-row"><button type="button" role="switch" aria-checked={!!form.autoTopUpFees} aria-label="Auto top-up for fees" className={`gs-switch${form.autoTopUpFees ? ' is-on' : ''}`} onClick={() => toggleF('autoTopUpFees')}><span /></button><i className="fa-solid fa-coins gs-gold-ic" /><span className="gs-toggle-text">Auto top-up for fees</span></div>
            <div className="gs-fund-top" style={{ marginTop: 14 }}><div className="gs-fund-label">Fund with</div><div className="gs-seg gs-fund-seg"><button type="button" className={form.fundingMode === 'quote' ? 'is-active' : ''} onClick={() => setF('fundingMode', 'quote')}>{quote}</button><button type="button" className={form.fundingMode === 'both' ? 'is-active' : ''} onClick={() => setF('fundingMode', 'both')}>{quote} + {base}</button></div></div>
            <div className="gs-fund-head"><div className="gs-fund-label">Investment</div><div className="gs-avail"><small>Invested: <b>{fmtNum(st.investment, 2)} {quote}</b></small></div></div>
            <div className="gs-invest-row"><input aria-label="Investment" inputMode="decimal" value={form.investmentAmount === 0 || form.investmentAmount === '0' ? '' : form.investmentAmount} onChange={(e) => setF('investmentAmount', e.target.value.replace(/[^0-9.]/g, ''))} placeholder="0" /><span>{quote}</span></div>
            <div className="gs-chips">{[...new Set([500, 1000, 2000, Math.max(0, Math.floor(Number(bot.investmentAmount) || 0))])].slice(0, 4).map((c) => <button key={c} type="button" className={n(form.investmentAmount) === c ? 'is-active' : ''} onClick={() => setF('investmentAmount', c)}>{c.toLocaleString('en-US')}</button>)}</div>
            <div className="gs-min-row">Min. size: {fmtNum(prev.minInvestment)} {quote}</div>
            <div className="gs-adv-head"><button type="button" className={`gs-adv-toggle${advOpen ? ' is-open' : ''}`} onClick={() => setAdvOpen((v) => !v)} aria-expanded={advOpen}>Advanced settings <i className="fa-solid fa-chevron-down" /></button></div>
            {advOpen && (
              <div className="gs-adv-panel">
                <div className="gs-toggle-row"><button type="button" role="switch" aria-checked={!!form.trailingUp} aria-label="Trailing up" className={`gs-switch${form.trailingUp ? ' is-on' : ''}`} onClick={() => toggleF('trailingUp')}><span /></button><i className="fa-solid fa-arrow-trend-up gs-gold-ic" /><span className="gs-toggle-text">Trailing up</span></div>
                <div className="gs-toggle-row"><button type="button" role="switch" aria-checked={!!form.trailingDown} aria-label="Trailing down" className={`gs-switch${form.trailingDown ? ' is-on' : ''}`} onClick={() => toggleF('trailingDown')}><span /></button><i className="fa-solid fa-arrow-trend-down gs-gold-ic" /><span className="gs-toggle-text">Trailing down</span></div>
                <label className="gs-select-row"><span>Scale type</span><select aria-label="Scale type" value={form.gridMode} onChange={(e) => setF('gridMode', e.target.value)}><option value="geometric">Geometric</option><option value="arithmetic">Arithmetic</option></select></label>
                <label className="gs-select-row"><span>Behavior on TP</span><select aria-label="Behavior on TP" value={form.behaviorOnTp} onChange={(e) => setF('behaviorOnTp', e.target.value)}><option value="convert_quote">Convert to {quote}</option><option value="convert_base">Convert to {base}</option><option value="cancel">Cancel all orders</option></select></label>
                <label className="gs-select-row"><span>Behavior on SL</span><select aria-label="Behavior on SL" value={form.behaviorOnSl} onChange={(e) => setF('behaviorOnSl', e.target.value)}><option value="convert_quote">Convert to {quote}</option><option value="convert_base">Convert to {base}</option><option value="cancel">Cancel all orders</option></select></label>
                {form.autoCloseEnabled && <label className="gs-select-row"><span>Behavior on Auto close</span><select aria-label="Behavior on Auto close" value={form.behaviorOnAutoClose} onChange={(e) => setF('behaviorOnAutoClose', e.target.value)}><option value="convert_quote">Convert to {quote}</option><option value="convert_base">Convert to {base}</option><option value="cancel">Cancel all orders</option></select></label>}
              </div>
            )}
            {formErrors.length > 0 && <div className="gs-err-box">{formErrors.map((e, i) => <div key={i}>{e}</div>)}</div>}
            {saveErr && <div className="gs-err-box" role="alert">{saveErr}</div>}
            <div className="sgd-settings-foot">
              <button type="button" className="gs-btn-text sgd-run-bt" onClick={async () => { try { const res = await api.post('/api/grid/spot/backtest', { symbol: bot.symbol, lowerPrice: n(form.lowerPrice), upperPrice: n(form.upperPrice), gridCount: Math.round(n(form.gridCount)), gridMode: form.gridMode, investmentAmount: n(form.investmentAmount), days: 7, feeRate: FEE_RATE, takeProfitEnabled: !!form.takeProfitEnabled, takeProfitPrice: n(form.takeProfitPrice), stopLossEnabled: !!form.stopLossEnabled, stopLossPrice: n(form.stopLossPrice) }); setToast(`7-day backtest: Net PnL ${fmtSignedPct(res.metrics.netPnlPct)} · ${res.metrics.buys} buys / ${res.metrics.sells} sells.`); } catch (e) { setSaveErr(e.message || 'Backtest failed.'); } }} disabled={formErrors.length > 0}><i className="fa-solid fa-flask" /> Run Backtest</button>
              {status === 'stopped' ? (
                <div className="sgd-foot-btns"><button type="button" className="gs-btn-outline" onClick={saveSettings} disabled={!dirty || saving || formErrors.length > 0}>{saving ? 'Saving…' : 'Save'}</button><button type="button" className="gs-btn-primary sgd-restart-btn" onClick={restartBot} disabled={saving || dirty || formErrors.length > 0}><i className="fa-solid fa-play" /> Restart</button></div>
              ) : <button type="button" className="gs-btn-primary" disabled title="Stop the bot to change settings">Save</button>}
            </div>
          </fieldset>
        </div>
      </div>
    );
  }

  function renderAnalytics() {
    const raw = Array.isArray(bot.pnlHistory) ? bot.pnlHistory.slice() : [];
    const hist = raw.map((p) => ({ t: n(p?.t), v: n(p?.v) })).filter((p) => Number.isFinite(p.t) && p.t > 0).sort((a, b) => a.t - b.t);
    if (hist.length < 2) { hist.length = 0; hist.push({ t: new Date(bot.startedAt || bot.createdAt || Date.now()).getTime(), v: 0 }, { t: Date.now(), v: st.net }); }
    // Daily chart: one open→close segment per local calendar day. Open = first cumulative
    // PnL recorded that day, close = last recorded value (today's close is the live value).
    const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
    const days = [];
    for (const p of hist) {
      const k = dayKey(p.t); const last = days[days.length - 1];
      if (last && last.key === k) { last.close = p.v; last.closeT = p.t; }
      else days.push({ key: k, day: new Date(p.t), open: p.v, close: p.v, closeT: p.t });
    }
    const vals = days.flatMap((d) => [d.open, d.close]);
    const minV = Math.min(...vals, 0); const maxV = Math.max(...vals, 0); const span = maxV - minV || 1;
    const W = 820; const H = 360; const padL = 56; const padR = 18; const padT = 16; const padB = 28;
    const dayW = (W - padL - padR) / days.length;
    const px = (i, edge) => padL + (i + edge) * dayW;
    const py = (v) => padT + ((maxV - v) / span) * (H - padT - padB);
    const pts = days.flatMap((d, i) => [
      { x: px(i, 0), y: py(d.open) },
      { x: px(i, 1), y: py(d.close) },
    ]);
    const path = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
    const ticks = [maxV, (maxV + 0) / 2, 0, minV / 2, minV].filter((v, i, a) => a.indexOf(v) === i);
    const lastDay = days[days.length - 1];
    const lastPnl = lastDay.close;
    const pnlColor = lastPnl < 0 ? '#ff6d80' : '#45d5a2';
    const labelStep = Math.max(1, Math.ceil(days.length / 7));
    const xTicks = days.map((d, i) => ({ d, i })).filter(({ i }) => i % labelStep === 0 || i === days.length - 1);
    const xLabel = (d) => d.day.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
    return (
      <div className="sgd-analytics">
        <div className="sgd-analytics-chart sgd-chart-card">
          <div className="sgd-chart-card-head"><h3>Cumulative PnL</h3><span className="sgd-pnl-gran">Daily</span></div>
          <div className="sgd-pnl-chart">
            <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`Daily cumulative PnL, ${days.length} day${days.length === 1 ? '' : 's'}`} data-days={days.length}>
              {ticks.map((v, i) => <g key={i}><line x1={padL} x2={W - padR} y1={py(v)} y2={py(v)} stroke="rgba(255,255,255,0.08)" strokeDasharray={v === 0 ? '' : '3 5'} /><text x={padL - 8} y={py(v) + 4} textAnchor="end" fontSize="11" fill="#8b93a5">{Number(v).toFixed(2)}</text></g>)}
              <path d={path} fill="none" stroke={pnlColor} strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" />
              <circle cx={px(days.length - 1, 1)} cy={py(lastPnl)} r="4" fill={pnlColor} />
              <line x1={padL} x2={padL} y1={padT} y2={H - padB} stroke="rgba(255,255,255,0.14)" />
              <text x={16} y={H / 2} transform={`rotate(-90 16 ${H / 2})`} textAnchor="middle" fontSize="11" fill="#8b93a5">{quote}</text>
              {xTicks.map(({ d, i }) => <text key={d.key} className="sgd-pnl-xlabel" x={px(i, 0.5)} y={H - 8} textAnchor="middle" fontSize="11" fill="#8b93a5">{xLabel(d)}</text>)}
            </svg>
          </div>
        </div>
        <aside className="sgd-analytics-details">
          <h2 className="sgd-pane-title">Details</h2>
          <div className="sgd-details-card">{renderStats(true)}</div>
        </aside>
      </div>
    );
  }

  function renderLevels() {
    const closed = [...fills].sort((a, b) => new Date(b.filledAt).getTime() - new Date(a.filledAt).getTime());
    return (
      <div className="sgd-levels">
        <h2 className="sgd-tab-title">Grid Levels</h2>
        {closed.length === 0 ? (
          <div className="sgd-levels-empty">
            <div className="sgd-empty-ic"><i className="fa-solid fa-ban" /></div>
            <strong>No closed levels yet</strong>
            <p>Closed levels will appear here once the bot completes a buy→sell cycle.</p>
            <button type="button" className="sgd-btn-blue" onClick={() => setTab('settings')}><i className="fa-solid fa-gear" /> Bot Settings</button>
          </div>
        ) : (
          <div className="sgd-levels-filled">
            <div className="sgd-levels-sum"><span><b>{closed.length}</b> closed cycle{closed.length === 1 ? '' : 's'}</span><span>Grid profit <b className={upDown(st.gridProfit)}>{fmtNum(st.gridProfit, 4)} {quote}</b></span><span>Fees paid <b>{fmtNum(st.fees, 4)} {quote}</b></span></div>
            <div className="sgd-table-wrap">
              <table className="sgd-table">
                <thead><tr><th>#</th><th>Buy price</th><th>Sell price</th><th>Qty ({base})</th><th>Fees ({quote})</th><th>Profit ({quote})</th><th>Closed</th></tr></thead>
                <tbody>
                  {closed.map((f, i) => (
                    <tr key={f._id || i}><td>{closed.length - i}</td><td>{fmtPrice(f.buyPrice)}</td><td>{fmtPrice(f.sellPrice)}</td><td>{fmtNum(f.qty, 6)}</td><td>{fmtNum(f.fees, 4)}</td><td className={upDown(f.profit)}>{n(f.profit) >= 0 ? '+' : ''}{fmtNum(f.profit, 4)}</td><td>{fmtTime(f.filledAt)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    );
  }

  function renderOverview() {
    return (
      <div className="sgd-overview">
        <div className="sgd-chart-card sgd-ov-chart">
          <div className="sgd-chart-card-head"><h3>Chart</h3><div className="sgd-toggles"><button type="button" className="sgd-text-toggle" onClick={() => setHideGrids((v) => !v)}>{hideGrids ? 'Show grids' : 'Hide grids'}</button><button type="button" className="sgd-text-toggle" onClick={() => setHideTrades((v) => !v)}>{hideTrades ? 'Show trades' : 'Hide trades'}</button></div></div>
          <div className="sgd-term-chart">
            <ScanrChart symbol={bot.symbol} feed={SPOT_LIVE_FEED} forcedTimeframe="1h"
              gridOverlay={gridOverlayFor(bot.takeProfitEnabled ? bot.takeProfitPrice : 0, bot.stopLossEnabled ? bot.stopLossPrice : 0, bot.upperPrice, bot.lowerPrice)} />
          </div>
        </div>
        <aside className="sgd-stats-card">
          <div className="sgd-stats-head"><h3>Stats</h3><button type="button" className="sgd-analytics-link" onClick={() => setTab('analytics')}><i className="fa-solid fa-chart-pie" /> Analytics</button></div>
          {renderStats()}
        </aside>
        <section className="sgd-open-card" aria-label="Open positions" data-open-lots={openLots.length}>
          <div className="sgd-settings-head">
            <h3>Open positions</h3>
            <span className="sgd-open-count">{openLots.length === 0 ? `No ${base} held` : `${openLots.length} lot${openLots.length === 1 ? '' : 's'} · ${fmtNum(inv.qty, 6)} ${base} held`}</span>
          </div>
          {openLots.length === 0 ? (
            <div className="sgd-open-empty"><i className="fa-solid fa-circle-info" /> No open position — the bot holds {quote} only and is waiting for a buy order to fill.</div>
          ) : (
            <>
              <div className="sgd-open-tiles">
                <div><span>Quantity held</span><strong>{fmtNum(inv.qty, 6)} {base}</strong><small>in {openLots.length} open lot{openLots.length === 1 ? '' : 's'}</small></div>
                <div><span>Average entry</span><strong>{fmtPrice(inv.avg)} {quote}</strong><small>includes buy fees</small></div>
                <div><span>Current price</span><strong>{fmtPrice(price)} {quote}</strong><small>live market</small></div>
                <div><span>Position value</span><strong>{fmtNum(inv.qty * price, 2)} {quote}</strong><small>at current price</small></div>
                <div><span>Unrealized P&amp;L</span><strong className={upDown(st.floating)}>{st.floating >= 0 ? '+' : ''}{fmtNum(st.floating, 4)} {quote}</strong><small className={upDown(st.floating)}>{fmtSignedPct(n(inv.cost) > 0 ? (st.floating / n(inv.cost)) * 100 : 0)}</small></div>
              </div>
              <div className="sgd-table-wrap">
                <table className="sgd-table sgd-open-table">
                  <thead><tr><th>Sell level</th><th>Entry price ({quote})</th><th>Qty ({base})</th><th>Sell target ({quote})</th><th>Value ({quote})</th><th>Unrealized P&amp;L ({quote})</th><th>Opened</th></tr></thead>
                  <tbody>
                    {openLots.map((l) => (
                      <tr key={l.levelIndex}>
                        <td>Level {l.levelIndex}</td>
                        <td>{fmtPrice(l.entry)}</td>
                        <td>{fmtNum(l.qty, 6)}</td>
                        <td>{fmtPrice(l.sellPrice)} <span className="sgd-lot-sell">{l.hasSellOrder ? 'Sell' : 'No order'}</span></td>
                        <td>{fmtNum(l.value, 2)}</td>
                        <td className={upDown(l.pnl)}>{l.pnl >= 0 ? '+' : ''}{fmtNum(l.pnl, 4)}</td>
                        <td>{fmtTime(l.openedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="sgd-open-note"><i className="fa-solid fa-circle-info" /> Each lot is {base} the bot already bought. It stays open until the paired sell order fills at that level’s target price; unrealized P&amp;L moves with the live price.</p>
            </>
          )}
        </section>
        <section className="sgd-settings-card">
          <div className="sgd-settings-head"><h3>Settings</h3><button type="button" className="sgd-adjust-link" onClick={() => setTab('settings')}><i className="fa-solid fa-gear" /> Adjust Settings</button></div>
          <div className="sgd-setting-rows">
            <div className="sgd-srow"><span><i className={`fa-solid fa-circle sgd-dot-${status}`} /> Status</span><strong>{statusLabel}{bot.closeReason ? ` · ${reasonLabel[bot.closeReason] || bot.closeReason}` : ''}</strong></div>
            <div className="sgd-srow"><span><i className="fa-solid fa-arrows-up-down gs-muted-ic" /> Price range</span><strong>{fmtPrice(bot.lowerPrice)} <i className="gs-arrow fa-solid fa-minus" /> {fmtPrice(bot.upperPrice)}</strong></div>
            <div className="sgd-srow"><span><i className="fa-solid fa-list gs-muted-ic" /> Grids</span><strong>{bot.gridCount} <b className="sgd-buys">{st.buysOpen}</b> <i className="gs-arrow fa-solid fa-minus" /> <b className="sgd-sells">{st.sellsOpen}</b></strong></div>
            {bot.takeProfitEnabled && <div className="sgd-srow"><span><i className="fa-solid fa-arrow-up-right-from-square gs-tp-ic" /> Take Profit</span><strong>{fmtPrice(bot.takeProfitPrice)}</strong></div>}
            {bot.stopLossEnabled && <div className="sgd-srow"><span><i className="fa-solid fa-arrow-down-right-from-square gs-sl-ic" /> Stop Loss</span><strong>{fmtPrice(bot.stopLossPrice)}</strong></div>}
            <div className="sgd-srow"><span><i className="fa-solid fa-scale-balanced gs-muted-ic" /> Mode</span><strong>{cap(bot.gridMode)} · {bot.fundingMode === 'both' ? `${quote} + ${base}` : `${quote} only`}</strong></div>
            <div className="sgd-srow"><span><i className="fa-solid fa-coins gs-gold-ic" /> Auto top-up for fees</span><strong>{bot.autoTopUpFees ? 'On' : 'Off'}{bot.autoCloseEnabled ? ` · Auto-close ${Math.round(n(bot.autoCloseHours))}h` : ''}</strong></div>
          </div>
          {status === 'stopped' && (
            <div className="sgd-stopped-cta">
              <span>{reasonLabel[bot.closeReason] || 'This grid bot is stopped.'}</span>
              <button type="button" className="sgd-btn-blue" onClick={() => setTab('settings')}><i className="fa-solid fa-rotate-right" /> Open Settings to restart</button>
            </div>
          )}
        </section>
      </div>
    );
  }

  return (
    <div className="page-shell bd-page sgd-page">
      {toast && <div className="sgd-toast" role="status"><i className="fa-solid fa-circle-check" /> {toast}</div>}
      <header className="bd-head">
        <div className="bd-head-id">
          <button type="button" className="sgd-back" onClick={() => navigate('/bots')} aria-label="Back to bots"><i className="fa-solid fa-arrow-left" /></button>
          <span className="bd-avatar sgd-avatar sgd-avatar-coin"><CoinIcon symbol={base} size={46} /></span>
          <div className="bd-head-copy">
            <span className="bd-kicker">Grid bot <i className="bd-kicker-dot" aria-hidden="true" /><span>{venueText}</span><i className="bd-kicker-dot" aria-hidden="true" /><span className={`bd-state is-${status}`}><i />{statusLabel}</span></span>
            <h1>{bot.name}</h1>
            <p><strong>{pair}</strong> · {fmtPrice(bot.lowerPrice)}–{fmtPrice(bot.upperPrice)} · {bot.gridCount} grids · {cap(bot.gridMode)} · {bot.fundingMode === 'both' ? `${quote} + ${base}` : quote} · {isDemoBot ? 'Scanr Demo' : 'Binance Spot'}</p>
          </div>
        </div>
        <div className="bd-actions">
          <button type="button" className="btn bd-btn" onClick={() => setTab('settings')}><i className="fa-solid fa-sliders" /> Settings</button>
          {isRunning && <button type="button" className="btn bd-btn bd-btn-stop" onClick={openStop}><i className="fa-solid fa-stop" /> Stop bot</button>}
          <button type="button" className="btn bd-btn bd-btn-delete" onClick={openDelete}><i className="fa-solid fa-trash" /> Delete bot</button>
        </div>
      </header>

      <div className="bd-tabs sgd-tabs" role="tablist" aria-label="Bot sections">
        {TABS.map((t) => {
          const selected = tab === t.id;
          return (
            <button key={t.id} type="button" role="tab" id={`bd-tab-${t.id}`} aria-selected={selected} aria-controls={`bd-panel-${t.id}`} tabIndex={selected ? 0 : -1} className={`bd-tab${selected ? ' active' : ''}`} onClick={() => setTab(t.id)} onKeyDown={onTabKeyDown}>
              <i className={`fa-solid ${t.icon}`} aria-hidden="true" />{t.label}
              {t.id === 'levels' && fills.length > 0 && <span className="bd-tab-count">{fills.length}</span>}
            </button>
          );
        })}
      </div>

      {tab === 'overview' && <div className="bd-tabpanel" id="bd-panel-overview" role="tabpanel" aria-labelledby="bd-tab-overview">{renderOverview()}</div>}
      {tab === 'levels' && <div className="bd-tabpanel" id="bd-panel-levels" role="tabpanel" aria-labelledby="bd-tab-levels">{renderLevels()}</div>}
      {tab === 'analytics' && <div className="bd-tabpanel" id="bd-panel-analytics" role="tabpanel" aria-labelledby="bd-tab-analytics">{renderAnalytics()}</div>}
      {tab === 'settings' && <div className="bd-tabpanel" id="bd-panel-settings" role="tabpanel" aria-labelledby="bd-tab-settings">{renderSettingsTab()}</div>}

      {renderModal()}
      {logs.length > 0 && <span className="sgd-log-count" hidden>{logs.length}</span>}
      <span hidden>{gridRows.length}{_tick}</span>
    </div>
  );
}
