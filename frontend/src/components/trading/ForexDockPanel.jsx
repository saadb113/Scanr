import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import { useConfirm } from '../ConfirmDialog';
import { buildHistoryTrade, buildPositionTrade } from '../../utils/tradeShare';
import './ForexTerminal.css';
import { halfCloseQty } from '../../utils/orderSizing';

const fmtMoney = (v, cur = 'USD') => {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: /^[A-Z]{3}$/.test(cur) ? cur : 'USD', maximumFractionDigits: 2 }).format(n); } catch { return `${n.toFixed(2)} ${cur}`; }
};
const fmtPrice = (v, inst) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return '—';
  const d = Number.isFinite(Number(inst?.displayPrecision)) ? Number(inst.displayPrecision) : (n >= 1000 ? 2 : n >= 10 ? 3 : 5);
  return n.toFixed(d);
};
const fmtNum = (v, dec = 2) => (Number.isFinite(Number(v)) ? Number(v).toLocaleString('en-US', { maximumFractionDigits: dec }) : '—');
const isFxAlert = (a) => String(a?.symbol || '').includes('_');

// OANDA-backed content for the shared Terminal bottom dock (Positions, Open
// Orders, Assets, History, Price Alerts). The dock, tabs and styles are the
// same component tree used in crypto mode.
export default function ForexDockPanel({ tab, store, demo = false, accountId = '', symbol, price = 0, instruments = [], refreshKey = 0, onToast, onCounts, onAccount, onShareTrade }) {
  const { confirm } = useConfirm();
  const [account, setAccount] = useState(null);
  const [positions, setPositions] = useState([]);
  const [orders, setOrders] = useState([]);
  const [history, setHistory] = useState({ trades: [], daily: {} });
  const [historyLoadedFor, setHistoryLoadedFor] = useState('');
  const [alerts, setAlerts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [editProtection, setEditProtection] = useState(null);
  const [alertPrice, setAlertPrice] = useState('');
  const [alertDir, setAlertDir] = useState('above');

  const instBySymbol = useRef(new Map());
  instBySymbol.current = new Map(instruments.map((i) => [i.symbol, i]));
  const toast = (text, ok = true) => onToast?.(text, ok === false ? 'err' : 'ok');
  const instFor = (sym) => instBySymbol.current.get(sym) || null;

  const base = demo ? '/api/demo/terminal' : '/api/oanda/terminal';

  const loadAccountData = useCallback(async () => {
    if (!store?.connected) { setPositions([]); setOrders([]); setAccount(null); setLoading(false); return; }
    const [acc, pos, ord] = await Promise.all([
      api.get(`${base}/account`).catch(() => null),
      api.get(`${base}/positions${demo ? '?assetClass=forex' : ''}`).catch(() => null),
      api.get(`${base}/orders${demo ? '?assetClass=forex' : ''}`).catch(() => null),
    ]);
    if (acc?.ok) { setAccount(acc.account); onAccount?.(acc.account); }
    if (pos?.ok) setPositions(pos.positions || []);
    if (ord?.ok) setOrders(ord.orders || []);
    setLoading(false);
  }, [store?.connected, base, onAccount]);

  useEffect(() => {
    loadAccountData();
    if (!store?.connected) return undefined;
    const id = setInterval(() => { if (!document.hidden) loadAccountData(); }, 8500);
    return () => clearInterval(id);
  }, [loadAccountData, store?.connected, refreshKey]);

  const loadAlerts = useCallback(async () => {
    try {
      const d = await api.get('/api/alerts/price');
      setAlerts(Array.isArray(d) ? d.filter(isFxAlert) : []);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => { loadAlerts(); }, [loadAlerts, refreshKey]);

  const loadHistory = useCallback(async () => {
    if (!store?.connected) { setHistory({ trades: [], daily: {} }); return; }
    try {
      const d = await api.get(`${base}/history?days=90${demo ? '&assetClass=forex' : ''}`);
      setHistory({ trades: d?.trades || [], daily: d?.daily || {} });
    } catch { /* ignore */ }
  }, [store?.connected, base]);

  useEffect(() => {
    if (tab !== 'history') return;
    if (historyLoadedFor === 'history') { loadHistory(); return; }
    setHistoryLoadedFor('history');
    loadHistory();
  }, [tab, loadHistory, historyLoadedFor]);

  useEffect(() => {
    onCounts?.({ positions: positions.length, orders: orders.length, alerts: alerts.length });
  }, [positions, orders, alerts, onCounts]);

  async function closePosition(posIn, partial = false) {
    if (busy) return;
    // TERM-34: refresh size immediately before close — the rendered
    // snapshot can be 5s stale.
    await loadAccountData().catch(() => {});
    const pos = positions.find((x) => x.symbol === posIn.symbol && x.side === posIn.side) || posIn;
    if (partial && halfCloseQty(pos.size, 1) == null) {
      toast('Position is minimum size — use Close to close it all (50% would close 100%).', false);
      return;
    }
    const label = `${partial ? '50% of ' : ''}${pos.symbol} ${pos.side}`;
    const ok = await confirm({
      title: partial ? 'Close half of this position?' : 'Close this position?',
      message: demo ? `Close ${label} on your Scanr Demo account at market?` : `Close ${label} at market? The position is closed on your OANDA account at the current price.`,
      confirmLabel: partial ? 'Close 50%' : 'Close position',
      tone: 'danger',
    });
    if (!ok) return;
    setBusy(`close:${pos.symbol}:${pos.side}:${partial ? '50' : 'all'}`);
    try {
      const units = partial ? halfCloseQty(pos.size, 1) : 'ALL';
      const res = await api.post(`${base}/close`, { symbol: pos.symbol, side: pos.side, units, accountId, assetClass: 'forex' });
      if (!res?.ok) throw new Error(res?.error || 'Close failed.');
      toast(`Closed ${label}${res.result?.price ? ` at ${fmtPrice(res.result.price, instFor(pos.symbol))}` : ''}${Number.isFinite(Number(res.result?.pnl)) ? ` · P&L ${fmtMoney(res.result.pnl, account?.currency || 'USD')}` : ''}`);
      await loadAccountData();
      api.post('/api/journal/sync', { symbol: pos.symbol }).catch(() => {});
    } catch (e) { toast(e.message || 'Close failed.', false); } finally { setBusy(''); }
  }

  async function cancelOrder(o) {
    if (busy) return;
    let confirmProtection = false;
    if (o.isProtection) {
      const ok = await confirm({
        title: 'Cancel protection?',
        message: `This is dependent ${o.orderType} protection for trade ${o.tradeID || ''}. Cancelling it leaves the position unprotected.`,
        confirmLabel: 'Cancel protection',
        tone: 'danger',
      });
      if (!ok) return;
      confirmProtection = true;
    }
    setBusy(`cancel:${o.orderId}`);
    try {
      const res = await api.post(`${base}/cancel`, { orderId: o.orderId, confirmProtection, accountId, assetClass: 'forex' });
      if (!res?.ok) throw new Error(res?.error || 'Cancel failed.');
      toast(`Cancelled order ${o.orderId}.`);
      await loadAccountData();
    } catch (e) { toast(e.message || 'Cancel failed.', false); } finally { setBusy(''); }
  }

  async function saveProtection() {
    if (!editProtection || busy) return;
    // C1: both protection routes require the accountId the position belongs
    // to (backend 400s without it / 409s on a stale id) — never send without.
    if (!accountId) { toast('No active trading account selected. Choose an account first.', false); return; }
    setBusy('protection');
    try {
      const body = { symbol: editProtection.symbol, side: editProtection.side, accountId, assetClass: 'forex' };
      if (editProtection.sl !== '') body.sl = Number(editProtection.sl);
      if (editProtection.tp !== '') body.tp = Number(editProtection.tp);
      const res = await api.post(`${base}/protection`, body);
      if (!res?.ok) throw new Error(res?.error || 'Could not update protection.');
      toast('Stop loss / take profit updated.');
      setEditProtection(null);
      await loadAccountData();
    } catch (e) { toast(e.message || 'Could not update protection.', false); } finally { setBusy(''); }
  }

  async function addAlert() {
    const target = Number(alertPrice);
    if (!(target > 0)) { toast('Enter a target price.', false); return; }
    // Reject targets already on the wrong side of the live price — those would
    // fire on the very next price-alert poll and look like a glitch.
    const livePrice = Number(price) || 0;
    if (livePrice > 0) {
      if (alertDir === 'above' && target <= livePrice) { toast(`Target must be above the current price (${fmtPrice(livePrice, instFor(symbol))}).`, false); return; }
      if (alertDir === 'below' && target >= livePrice) { toast(`Target must be below the current price (${fmtPrice(livePrice, instFor(symbol))}).`, false); return; }
    }
    try {
      const res = await api.post('/api/alerts/price', { symbol, targetPrice: target, direction: alertDir, currentPriceWhenSet: livePrice });
      if (!res?.ok) throw new Error(res?.error || 'Could not set alert.');
      setAlertPrice('');
      toast(`Alert set: ${symbol.replace('_', '/')} ${alertDir} ${fmtPrice(target, instFor(symbol))}`);
      loadAlerts();
    } catch (e) { toast(e.message || 'Could not set alert.', false); }
  }

  async function deleteAlert(id) {
    try { await api.del(`/api/alerts/price/${id}`); loadAlerts(); } catch { /* ignore */ }
  }

  const cur = account?.currency || store?.currency || 'USD';
  const displayPair = instFor(symbol)?.displaySymbol || symbol.replace('_', '/');
  const quote = instFor(symbol)?.quote || symbol.split('_')[1] || '';

  if (tab === 'positions') {
    return (
      <div className="trd-page">
        <div className="term-page-head"><span>{demo ? 'Demo positions · auto-refreshes' : 'Live positions · auto-refreshes'}</span></div>
        <div className="fx-table-wrap">
          {loading ? <div className="fx-empty">{demo ? 'Loading demo positions…' : 'Loading OANDA positions…'}</div> : !positions.length ? <div className="fx-empty">{store && !store.connected && !demo ? 'Connect OANDA to view and manage positions.' : (demo ? 'Your Scanr Demo account has no open positions. Place an order on the ticket to open one.' : 'No open positions. Place an order on the ticket to open one.')}</div> : (
            <table className="fx-table">
              <thead><tr><th>Symbol</th><th>Side</th><th>Units</th><th>Entry</th><th>Mark</th><th>Unrealised P&amp;L</th><th>SL / TP</th><th>Actions</th></tr></thead>
              <tbody>
                {positions.map((p) => {
                  const key = `${p.symbol}:${p.side}`;
                  return (
                    <tr key={key}>
                      <td><strong>{instFor(p.symbol)?.displaySymbol || p.symbol.replace('_', '/')}</strong><small className="fx-sym-sub">{p.symbol}</small></td>
                      <td><span className={`fx-side-pill ${p.side === 'Buy' ? 'buy' : 'sell'}`}>{p.side === 'Buy' ? 'LONG' : 'SHORT'}</span></td>
                      <td className="mono">{fmtNum(p.size, 0)}</td>
                      <td className="mono">{fmtPrice(p.entryPrice, instFor(p.symbol))}</td>
                      <td className="mono">{p.pricingStale ? 'stale' : fmtPrice(p.markPrice, instFor(p.symbol))}</td>
                      <td className={`mono ${Number(p.unrealizedPnl) >= 0 ? 'up' : 'down'}`}>{Number(p.unrealizedPnl) >= 0 ? '+' : ''}{fmtMoney(p.unrealizedPnl, cur)}</td>
                      <td className="mono">
                        {editProtection && editProtection.symbol === p.symbol && editProtection.side === p.side ? (
                          <div className="fx-prot-edit">
                            <input className="fx-input" type="number" step="any" placeholder="SL price" value={editProtection.sl} onChange={(e) => setEditProtection({ ...editProtection, sl: e.target.value })} />
                            <input className="fx-input" type="number" step="any" placeholder="TP price" value={editProtection.tp} onChange={(e) => setEditProtection({ ...editProtection, tp: e.target.value })} />
                            <button type="button" className="fx-mini primary" onClick={saveProtection} disabled={busy === 'protection'}>Save</button>
                            <button type="button" className="fx-mini" onClick={() => setEditProtection(null)}>Cancel</button>
                          </div>
                        ) : (
                          <span>{p.stopLossMixed ? 'Mixed' : p.stopLoss ? fmtPrice(p.stopLoss, instFor(p.symbol)) : '—'} <span className="fx-muted">/</span> {p.takeProfitMixed ? 'Mixed' : p.takeProfit ? fmtPrice(p.takeProfit, instFor(p.symbol)) : '—'}</span>
                        )}
                      </td>
                      <td>
                        <div className="fx-row-actions">
                          {onShareTrade && (
                            <button
                              type="button"
                              className="fx-mini"
                              title="Share this position's P&L card"
                              onClick={() => {
                                const card = buildPositionTrade(p, { market: demo ? 'Scanr Demo Forex' : 'OANDA Forex', currency: cur });
                                if (card) onShareTrade(card);
                              }}
                            >
                              <i className="fa-solid fa-share-nodes" aria-hidden="true" /> Share
                            </button>
                          )}
                          <button type="button" className="fx-mini" onClick={() => setEditProtection({ symbol: p.symbol, side: p.side, sl: p.stopLoss ? String(p.stopLoss) : '', tp: p.takeProfit ? String(p.takeProfit) : '' })}>SL/TP</button>
                          <button type="button" className="fx-mini" disabled={busy.startsWith('close:') || halfCloseQty(p.size, 1) == null} title={halfCloseQty(p.size, 1) == null ? 'Minimum size — 50% would close 100%' : ''} onClick={() => closePosition(p, true)}>Close 50%</button>
                          <button type="button" className="fx-mini danger" disabled={busy.startsWith('close:')} onClick={() => closePosition(p, false)}>Close</button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    );
  }

  if (tab === 'orders') {
    return (
      <div className="trd-page">
        <div className="term-page-head"><span>Pending orders &amp; protection</span></div>
        <div className="fx-table-wrap">
          {!orders.length ? <div className="fx-empty">{store && !store.connected && !demo ? 'Connect OANDA to view pending orders.' : (demo ? 'No pending demo orders.' : 'No pending OANDA orders.')}</div> : (
            <table className="fx-table">
              <thead><tr><th>Order</th><th>Symbol</th><th>Side</th><th>Type</th><th>Units</th><th>Price</th><th>SL / TP</th><th>Placed</th><th /></tr></thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o.orderId}>
                    <td className="mono">{o.orderId}</td><td><strong>{instFor(o.symbol)?.displaySymbol || o.symbol.replace('_', '/')}</strong></td>
                    <td>{o.isProtection ? <span className="fx-side-pill">PROTECTION</span> : <span className={`fx-side-pill ${o.side === 'Buy' ? 'buy' : 'sell'}`}>{o.side === 'Buy' ? 'BUY' : 'SELL'}</span>}</td>
                    <td>{o.orderType}{o.isProtection && o.tradeID ? ` · trade ${o.tradeID}` : ''}</td><td className="mono">{fmtNum(o.units, 0)}</td><td className="mono">{fmtPrice(o.price, instFor(o.symbol))}</td>
                    <td className="mono">{o.stopLoss ? fmtPrice(o.stopLoss, instFor(o.symbol)) : '—'} / {o.takeProfit ? fmtPrice(o.takeProfit, instFor(o.symbol)) : '—'}</td>
                    <td>{o.createdTime ? new Date(o.createdTime).toLocaleString() : '—'}</td>
                    <td><button type="button" className="fx-mini danger" disabled={busy === `cancel:${o.orderId}`} onClick={() => cancelOrder(o)}>Cancel</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    );
  }

  if (tab === 'assets') {
    return (
      <div className="trd-page">
        <div className="term-page-head"><span>{demo ? `Scanr Demo account · ${cur}` : store?.connected ? `OANDA Live account · ${cur}` : 'OANDA account'}</span></div>
        <div className="fx-account-grid">
          <div><span>Currency</span><strong>{cur}</strong></div>
          <div><span>Balance</span><strong>{fmtMoney(account?.balance, cur)}</strong></div>
          <div><span>Equity (NAV)</span><strong>{fmtMoney(account?.equity, cur)}</strong></div>
          <div><span>Margin used</span><strong>{fmtMoney(account?.marginUsed, cur)}</strong></div>
          <div><span>Margin available</span><strong>{fmtMoney(account?.marginAvailable, cur)}</strong></div>
          <div><span>Unrealised P&amp;L</span><strong className={Number(account?.unrealizedPnl) >= 0 ? 'up' : 'down'}>{fmtMoney(account?.unrealizedPnl, cur)}</strong></div>
          <div><span>Open trades</span><strong>{account?.openTradeCount ?? '—'}</strong></div>
          <div><span>Pending orders</span><strong>{account?.pendingOrderCount ?? orders.length}</strong></div>
          <div className="fx-account-note">
            {demo
              ? 'Scanr Demo is a virtual USD account. Equity includes unrealised P&L on your demo positions; only your account can see it.'
              : store?.connected
              ? `Account data comes from OANDA /v3/accounts/${store?.accountId || '…'}/summary. Forex accounts hold one currency (${cur}); no crypto balances are mixed in.`
              : 'Connect OANDA Live in Settings to see your account balance, margin and equity here. Charts, pairs and prices stay live without it.'}
          </div>
        </div>
      </div>
    );
  }

  if (tab === 'history') {
    return (
      <div className="trd-page">
        <div className="term-page-head"><span>Closed trades · last 90 days</span></div>
        <div className="fx-table-wrap">
          {!history.trades.length ? <div className="fx-empty">{store && !store.connected && !demo ? 'Connect OANDA to view trade history.' : (demo ? 'Your demo account has no trades yet.' : 'No OANDA fills found in the last 90 days.')}</div> : (
            <table className="fx-table">
              <thead><tr><th>Time</th><th>Symbol</th><th>Side</th><th>Units</th><th>Fill price</th><th>Net P&amp;L ({cur})</th>{onShareTrade && <th>Share</th>}</tr></thead>
              <tbody>
                {history.trades.map((t) => (
                  <tr key={`${t.id}:${t.time}:${t.price}`}>
                    <td>{new Date(t.time).toLocaleString()}</td><td><strong>{t.symbol.replace('_', '/')}</strong></td>
                    <td><span className={`fx-side-pill ${t.side === 'BUY' ? 'buy' : 'sell'}`}>{t.side}</span></td>
                    <td className="mono">{fmtNum(t.qty, 0)}</td><td className="mono">{fmtPrice(t.price, instFor(t.symbol))}</td>
                    <td className={`mono ${Number(t.pnl) >= 0 ? 'up' : 'down'}`}>{Number(t.pnl) >= 0 ? '+' : ''}{fmtMoney(t.pnl, cur)}</td>
                    {onShareTrade && (
                      <td>
                        <button
                          type="button"
                          className="fx-mini"
                          title="Share this trade as a P&L card"
                          onClick={() => {
                            const card = buildHistoryTrade(t, { market: demo ? 'Scanr Demo Forex' : 'OANDA Forex', currency: cur, assetClass: 'forex' });
                            if (card) onShareTrade(card);
                          }}
                        >
                          <i className="fa-solid fa-share-nodes" aria-hidden="true" /> Share
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    );
  }

  if (tab === 'pricealerts') {
    return (
      <div className="trd-page">
        <div className="term-alert-form">
          <div className="trd-field">
            <label>Symbol</label>
            <input className="trd-input" value={displayPair} readOnly aria-label="Alert symbol" />
          </div>
          <div className="trd-field">
            <label>Target Price ({quote})</label>
            <input className="trd-input" type="number" step="any" placeholder="0.00" value={alertPrice} onChange={(e) => setAlertPrice(e.target.value)} />
          </div>
          <div className="trd-field">
            <label>Direction</label>
            <div className="term-dir-row">
              <button type="button" className={`term-dir-pill above ${alertDir === 'above' ? 'active' : ''}`} onClick={() => setAlertDir('above')}><i className="fa-solid fa-arrow-up" aria-hidden="true" /> Above</button>
              <button type="button" className={`term-dir-pill below ${alertDir === 'below' ? 'active' : ''}`} onClick={() => setAlertDir('below')}><i className="fa-solid fa-arrow-down" aria-hidden="true" /> Below</button>
            </div>
          </div>
          <button type="button" className="term-set-alert-btn" onClick={addAlert}>Set Alert</button>
        </div>
        {alerts.length === 0 ? <div className="trd-empty">No active forex price alerts</div> : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
            {alerts.map((a) => (
              <div key={a._id} className="term-alert-row">
                <span className="term-alert-sym">{a.symbol.replace('_', '/')}</span>
                <span className="term-alert-price">{a.targetPrice}</span>
                <span className={`term-alert-dir ${a.direction}`}><i className={`fa-solid ${a.direction === 'above' ? 'fa-arrow-up' : 'fa-arrow-down'}`} aria-hidden="true" /> {a.direction === 'above' ? 'Above' : 'Below'}</span>
                <span className="term-alert-date">{new Date(a.createdAt).toLocaleString()}</span>
                <button type="button" className="term-alert-del" onClick={() => deleteAlert(a._id)} aria-label={`Delete ${a.symbol} alert`} title="Delete alert"><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  return null;
}
