import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client';
import './smartOrders.css';
import './terminalSmartOrdersPanel.css';
import OrderDetail from '../smartOrders/OrderDetail';
import OrderBuilder from '../smartOrders/OrderBuilder';
import {
  ENTRY_TYPE_LABEL, displaySymbol, fmtPct, fmtPx, fmtQty, fmtSigned, newActionKey, statusOf, stopDistancePct, timeAgo, toneClass,
} from '../smartOrders/smartOrderUi';

const TERMINAL = new Set(['closed', 'cancelled', 'expired', 'failed']);

function protPill(order) {
  if (order.protectionStatus === 'rejected') return { text: 'STOP REJECTED - UNPROTECTED', cls: 'bad' };
  if (order.status === 'draft') return { text: 'Draft - not armed', cls: 'muted' };
  if (TERMINAL.has(order.status)) return { text: order.status === 'failed' ? 'Failed - no working orders' : 'Finished', cls: 'muted' };
  if (order.protectionStatus === 'active' && order.stopLoss?.enabled && order.stopLoss?.active !== false && !order.stopLoss?.triggered) return { text: 'Stop loss active', cls: 'ok' };
  if (order.unprotectedAcknowledged && order.stopLoss?.enabled === false) return { text: 'Unprotected (acknowledged)', cls: 'warn' };
  if (order.protectionStatus === 'pending') return { text: 'Protection pending', cls: 'warn' };
  if (order.status === 'paused') return { text: 'Paused - fixed protection only', cls: 'warn' };
  if (order.status === 'pending_entry') return { text: 'Waiting for entry', cls: 'warn' };
  return { text: 'Protection pending', cls: 'warn' };
}

function ConfirmCard({ title, tone = 'warn', icon = 'fa-ban', children, confirmLabel, confirmTone = 'primary', busy, disabled, onCancel, onConfirm }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onCancel?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onCancel]);
  return (
    <div className="so-confirm-root" role="alertdialog" aria-modal="true" aria-label={title}>
      <button type="button" className="so-modal-backdrop" aria-label="Close" onClick={() => !busy && onCancel?.()} />
      <div className="so-confirm-card">
        <div className={`so-confirm-icon tone-${tone}`}><i className={`fa-solid ${icon}`} aria-hidden="true" /></div>
        <h3>{title}</h3>
        <div className="so-confirm-body">{children}</div>
        <div className="so-confirm-actions">
          <button type="button" className="so-btn quiet" onClick={onCancel} disabled={busy}>Back</button>
          <button type="button" className={`so-btn ${confirmTone}`} onClick={onConfirm} disabled={busy || disabled}>
            {busy ? <><i className="fa-solid fa-spinner fa-spin" aria-hidden="true" /> Working...</> : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function TerminalSmartOrdersPanel({ assetClass = 'crypto', symbol = '', focusOrderId = '', mode = 'working', onCountChange }) {
  const [symbolOnly, setSymbolOnly] = useState(false);
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(null);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);
  const [builder, setBuilder] = useState(null);
  const [cancelDialog, setCancelDialog] = useState(null);
  const [cancelChoice, setCancelChoice] = useState('cancel_automation');
  const [closeDialog, setCloseDialog] = useState(null);
  const [deleteDialog, setDeleteDialog] = useState(null);
  const listSeq = useRef(0);
  const detailSeq = useRef(0);

  const showNotice = useCallback((text, type = 'success') => setNotice({ text, type }), []);

  useEffect(() => {
    if (!notice || notice.type === 'error') return undefined;
    const timer = setTimeout(() => setNotice(null), 7000);
    return () => clearTimeout(timer);
  }, [notice]);

  const loadList = useCallback(async (silent = false) => {
    const seq = ++listSeq.current;
    if (!silent) setLoading(true);
    try {
      const params = new URLSearchParams({ view: mode === 'history' ? 'history' : 'all', assetClass, limit: '150' });
      const res = await api.get(`/api/smart-orders?${params.toString()}`);
      if (seq !== listSeq.current) return;
      const all = Array.isArray(res.orders) ? res.orders : [];
      const scoped = all.filter((o) => (mode === 'history' ? TERMINAL.has(o.status) : !TERMINAL.has(o.status)));
      setOrders(scoped);
      if (mode === 'working') onCountChange?.({ active: scoped.length });
    } catch (e) {
      if (!silent && seq === listSeq.current) showNotice(e.message || 'Could not load Smart Orders.', 'error');
    } finally {
      if (seq === listSeq.current) setLoading(false);
    }
  }, [mode, assetClass, onCountChange, showNotice]);

  useEffect(() => {
    loadList(false);
    const timer = setInterval(() => { if (document.visibilityState === 'visible') loadList(true); }, 5000);
    return () => clearInterval(timer);
  }, [loadList]);

  const loadDetail = useCallback(async (id, silent = false) => {
    if (!id) return;
    const seq = ++detailSeq.current;
    try {
      const res = await api.get(`/api/smart-orders/${id}`);
      if (seq === detailSeq.current) setSelected(res.order);
      return res.order;
    } catch (e) {
      if (!silent && seq === detailSeq.current) showNotice(e.message || 'Could not load this Smart Order.', 'error');
    }
  }, [showNotice]);

  // Open the notification target (?smartOrder=id) or a freshly created plan.
  useEffect(() => {
    if (!focusOrderId) return;
    detailSeq.current += 1;
    setSelected(null);
    loadDetail(focusOrderId, false);
  }, [focusOrderId, loadDetail]);

  useEffect(() => {
    if (!selected?.id) return undefined;
    const timer = setInterval(() => { if (document.visibilityState === 'visible') loadDetail(selected.id, true); }, 5000);
    return () => clearInterval(timer);
  }, [selected?.id, loadDetail]);

  const closeDetail = () => {
    detailSeq.current += 1;
    setSelected(null);
  };

  const filtered = useMemo(() => {
    if (!symbolOnly) return orders;
    return orders.filter((o) => String(o.symbol).toUpperCase() === String(symbol).toUpperCase());
  }, [orders, symbolOnly, symbol]);

  const authHeaders = () => ({ 'Content-Type': 'application/json', 'Idempotency-Key': newActionKey('action') });

  const runAction = useCallback(async (fn, successText) => {
    setBusy(true);
    try {
      const res = await fn();
      if (res?.order) setSelected(res.order);
      await loadList(true);
      const text = typeof successText === 'function' ? successText(res) : successText;
      if (text) showNotice(text, 'success');
      return res;
    } catch (e) {
      showNotice(e.message || 'The action failed.', 'error');
      if (e.data?.order) setSelected(e.data.order);
      await loadList(true);
      return null;
    } finally {
      setBusy(false);
    }
  }, [loadList, showNotice]);

  const pause = () => selected && runAction(() => api.post(`/api/smart-orders/${selected.id}/pause`, {}, { headers: authHeaders() }), 'Smart Order paused. Fixed protection stays active.');
  const resume = () => selected && runAction(() => api.post(`/api/smart-orders/${selected.id}/resume`, {}, { headers: authHeaders() }), 'Smart Order resumed and protection re-submitted.');
  const activate = () => selected && runAction(() => api.post(`/api/smart-orders/${selected.id}/activate`, {}, { headers: authHeaders() }), 'Draft activated. The engine is now working the plan.');
  const reconcile = () => selected && runAction(() => api.post(`/api/smart-orders/${selected.id}/reconcile`, {}, { headers: authHeaders() }), (r) => (r?.changed ? 'Venue mismatch detected and handled.' : 'Venue position matches the Smart Order.'));

  const openCancel = () => {
    const o = selected;
    if (!o) return;
    const hasPosition = (Number(o.filledQty) || 0) > 0 && (Number(o.remainingQty) || 0) > 0;
    const fixed = o.protectionStatus === 'active' && ((o.stopLoss?.enabled && o.stopLoss?.active !== false) || (o.takeProfits || []).some((tp) => tp.status === 'pending' || tp.status === 'partial'));
    setCancelChoice(hasPosition && fixed ? 'cancel_automation' : 'close_market');
    setCancelDialog(o);
  };
  const cancelHasPosition = (Number(cancelDialog?.filledQty) || 0) > 0 && (Number(cancelDialog?.remainingQty) || 0) > 0;
  const cancelFixedAvailable = cancelDialog?.protectionStatus === 'active' && ((cancelDialog?.stopLoss?.enabled && cancelDialog?.stopLoss?.active !== false) || (cancelDialog?.takeProfits || []).some((tp) => tp.status === 'pending' || tp.status === 'partial'));

  const confirmCancel = async () => {
    const o = cancelDialog;
    if (!o) return;
    if (cancelHasPosition && cancelChoice === 'keep') {
      setCancelDialog(null);
      showNotice('Smart Order left active. Nothing changed.', 'info');
      return;
    }
    setBusy(true);
    try {
      const body = cancelHasPosition ? { action: cancelChoice } : {};
      const res = await api.post(`/api/smart-orders/${o.id}/cancel`, body, { headers: authHeaders() });
      if (res?.order) setSelected(res.order);
      setCancelDialog(null);
      await loadList(true);
      showNotice(cancelHasPosition && cancelChoice === 'close_market' ? 'Cancelled and remaining position closed at market.' : cancelHasPosition && cancelChoice === 'cancel_automation' ? 'Automation cancelled. Fixed stop loss and take profits stay active.' : 'Smart Order cancelled. Unfilled entries were cancelled.', 'success');
    } catch (e) {
      showNotice(e.message || 'Could not cancel the Smart Order.', 'error');
      if (e.data?.order) setSelected(e.data.order);
    } finally { setBusy(false); }
  };

  const confirmClose = async () => {
    const o = closeDialog;
    if (!o) return;
    setBusy(true);
    try {
      const res = await api.post(`/api/smart-orders/${o.id}/close`, {}, { headers: authHeaders() });
      if (res?.order) setSelected(res.order);
      setCloseDialog(null);
      await loadList(true);
      showNotice('Remaining position closed at market. All working orders were cancelled.', 'success');
    } catch (e) {
      showNotice(e.message || 'Could not close the position at market.', 'error');
    } finally { setBusy(false); }
  };

  const confirmDelete = async () => {
    const o = deleteDialog;
    if (!o) return;
    setBusy(true);
    try {
      await api.del(`/api/smart-orders/${o.id}`);
      setDeleteDialog(null);
      closeDetail();
      await loadList(true);
      showNotice('Smart Order deleted.', 'success');
    } catch (e) {
      showNotice(e.message || 'Could not delete the Smart Order.', 'error');
    } finally { setBusy(false); }
  };

  const onEditSaved = (order) => {
    setBuilder(null);
    if (order?.id) { setSelected(order); detailSeq.current += 1; loadDetail(order.id, true); }
    showNotice('Smart Order updated. Old and new values were written to the timeline.', 'success');
    loadList(true);
  };

  return (
    <div className="tso-panel trd-page">
      <div className="tso-panel-head">
        <div>
          <strong><i className="fa-solid fa-diagram-successor" aria-hidden="true" /> {mode === 'history' ? 'Closed Smart Orders' : 'Working Smart Orders'}</strong>
          <small>{mode === 'history' ? 'Closed, cancelled, expired and failed plans with closure reason, P&L and fees.' : 'Active and draft trade plans for this market - click a plan to manage its protection.'}</small>
        </div>
        <div className="tso-panel-tools">
          <button type="button" className={`tso-pair-filter${symbolOnly ? ' active' : ''}`} onClick={() => setSymbolOnly((v) => !v)} title={`Show only ${displaySymbol(symbol)}`}>
            <i className="fa-solid fa-crosshairs" aria-hidden="true" /> {symbolOnly ? displaySymbol(symbol) : 'All pairs'}
          </button>
          <button type="button" className="so-icon-btn" onClick={() => loadList(true)} aria-label="Refresh Smart Orders" title="Refresh"><i className="fa-solid fa-rotate" aria-hidden="true" /></button>
        </div>
      </div>

      {notice && (
        <div className={`so-notice ${notice.type || 'info'}`} role="status">
          <i className={`fa-solid ${notice.type === 'error' ? 'fa-circle-exclamation' : notice.type === 'info' ? 'fa-circle-info' : 'fa-circle-check'}`} aria-hidden="true" />
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss"><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
        </div>
      )}

      {loading ? (
        <div className="tso-panel-empty"><i className="fa-solid fa-spinner fa-spin" aria-hidden="true" /> Loading Smart Orders...</div>
      ) : filtered.length === 0 ? (
        <div className="tso-panel-empty">
          <span className="tso-panel-empty-icon"><i className="fa-solid fa-diagram-successor" aria-hidden="true" /></span>
          <b>{mode === 'history' ? 'No finished Smart Orders yet' : 'No working Smart Orders for this market'}</b>
          <p>{mode === 'history' ? 'Closed, cancelled, expired and failed plans will be kept here with their closure reason and realized P&L.' : 'Use the order form above - its Limit, Market and Ladder tickets include take profit, trailing exits, stop loss and OCO protection.'}{symbolOnly ? ' Turn off the pair filter to see other symbols.' : ''}</p>
        </div>
      ) : (
        <div className="tso-list">
          {filtered.map((o) => {
            const meta = statusOf(o);
            const prot = protPill(o);
            const planned = Number(o.plannedQty) || 0;
            const filled = Number(o.filledQty) || 0;
            const fillPct = planned > 0 ? Math.min(100, (filled / planned) * 100) : 0;
            const tps = o.takeProfits || [];
            const tpsFilled = tps.filter((tp) => tp.status === 'filled').length;
            return (
              <button type="button" key={o.id} className={`tso-row-card${selected?.id === o.id ? ' is-open' : ''}`} onClick={() => { detailSeq.current += 1; setSelected(o); loadDetail(o.id, true); }} aria-label={`Open Smart Order ${displaySymbol(o.symbol)} - ${meta.label}`}>
                <span className="tso-rc-main">
                  <span className={`tso-rc-side ${o.side === 'short' ? 'short' : 'long'}`}><i className={`fa-solid ${o.side === 'short' ? 'fa-arrow-trend-down' : 'fa-arrow-trend-up'}`} aria-hidden="true" /></span>
                  <span className="tso-rc-title"><b>{displaySymbol(o.symbol)}</b><small>{o.name || `${ENTRY_TYPE_LABEL[o.entry?.type] || 'Smart'} plan`}</small></span>
                  <span className={`so-status-badge tone-${meta.tone}`}><i className={`fa-solid ${meta.icon}`} aria-hidden="true" /> {meta.label}</span>
                </span>
                <span className="tso-rc-mid">
                  <span><small>Entry</small><b>{Number(o.avgEntryPrice) > 0 ? fmtPx(o.avgEntryPrice) : (o.entry?.price ? fmtPx(o.entry.price) : 'Market')}</b></span>
                  <span><small>Filled / planned</small><b>{fmtQty(filled)} / {fmtQty(planned)}</b></span>
                  <span><small>Stop</small><b>{o.stopLoss?.enabled && o.stopLoss?.price ? fmtPx(o.stopLoss.price) : 'None'}{stopDistancePct(o) != null ? ` (${fmtPct(stopDistancePct(o), 2)})` : ''}</b></span>
                  <span><small>Open size</small><b>{fmtQty(o.remainingQty || 0)}</b></span>
                  <span><small>Unrealized</small><b className={toneClass(o.unrealizedPnl)}>{fmtSigned(o.unrealizedPnl)}</b></span>
                  <span><small>Realized</small><b className={toneClass(o.realizedPnl)}>{fmtSigned(o.realizedPnl)}</b></span>
                </span>
                <span className="tso-rc-bottom">
                  <span className={`tso-rc-prot ${prot.cls}`}><i className="fa-solid fa-shield-halved" aria-hidden="true" /> {prot.text}</span>
                  {tps.length > 0 && <span className="tso-rc-tag">{tpsFilled}/{tps.length} TP filled</span>}
                  {o.breakEven?.enabled && <span className={`tso-rc-tag${o.breakEven.active ? ' on' : ''}`}>BE {o.breakEven.active ? 'active' : 'armed'}</span>}
                  {o.trailingStop?.enabled && <span className={`tso-rc-tag${o.trailingStop.active ? ' on' : ''}`}>Trail SL {o.trailingStop.active ? 'active' : 'armed'}</span>}
                  {o.trailingTakeProfit?.enabled && <span className={`tso-rc-tag${o.trailingTakeProfit.activated ? ' on' : ''}`}>Trail TP</span>}
                  <span className="tso-rc-progress" aria-hidden="true"><i style={{ width: `${fillPct}%` }} /></span>
                  <span className="tso-rc-open">Manage <i className="fa-solid fa-arrow-right" aria-hidden="true" /></span>
                </span>
                <span className="tso-rc-next"><i className="fa-solid fa-satellite-dish" aria-hidden="true" /> {o.nextAction || 'Waiting for the engine.'}<time>{o.updatedAt ? timeAgo(o.updatedAt) : ''}</time></span>
              </button>
            );
          })}
        </div>
      )}

      {selected && (
        <OrderDetail
          order={selected}
          busy={busy}
          notice={notice}
          onDismissNotice={() => setNotice(null)}
          onClose={closeDetail}
          onPause={pause}
          onResume={resume}
          onCancel={openCancel}
          onCloseAtMarket={() => setCloseDialog(selected)}
          onEdit={() => setBuilder({ order: selected })}
          onActivate={activate}
          onDelete={() => setDeleteDialog(selected)}
          onReconcile={reconcile}
        />
      )}

      {builder && <OrderBuilder mode="edit" initialOrder={builder.order} defaultAssetClass={assetClass} onClose={() => setBuilder(null)} onSaved={onEditSaved} />}

      {cancelDialog && (
        <ConfirmCard
          title="Cancel this Smart Order?"
          icon="fa-ban"
          tone="warn"
          busy={busy}
          onCancel={() => !busy && setCancelDialog(null)}
          onConfirm={confirmCancel}
          confirmLabel={cancelHasPosition ? (cancelChoice === 'keep' ? 'Keep active' : cancelChoice === 'close_market' ? 'Cancel and close at market' : 'Cancel automation, keep protection') : 'Cancel unfilled orders'}
          confirmTone={cancelHasPosition && cancelChoice === 'close_market' ? 'danger' : 'warn'}
        >
          {cancelHasPosition ? (
            <>
              <p className="so-confirm-lead">A position is open on {displaySymbol(cancelDialog.symbol)} ({fmtQty(cancelDialog.remainingQty)} remaining). Choose exactly what happens:</p>
              <div className="so-choice-list">
                <label className={`so-choice${cancelChoice === 'cancel_automation' ? ' active' : ''}${!cancelFixedAvailable ? ' is-disabled' : ''}`}>
                  <input type="radio" name="tso-cancel" checked={cancelChoice === 'cancel_automation'} onChange={() => setCancelChoice('cancel_automation')} disabled={!cancelFixedAvailable} />
                  <span><b><i className="fa-solid fa-shield-halved" aria-hidden="true" /> Cancel automation, keep fixed protection</b><small>Trailing, break-even and trailing take-profit stop. Accepted fixed stop loss and take-profit orders stay active. {!cancelFixedAvailable ? 'Not available: no accepted fixed protection remains.' : ''}</small></span>
                </label>
                <label className={`so-choice danger${cancelChoice === 'close_market' ? ' active' : ''}`}>
                  <input type="radio" name="tso-cancel" checked={cancelChoice === 'close_market'} onChange={() => setCancelChoice('close_market')} />
                  <span><b><i className="fa-solid fa-arrow-right-from-bracket" aria-hidden="true" /> Cancel and close at market</b><small>Closes the remaining {fmtQty(cancelDialog.remainingQty)} at the live mark and cancels every working order. This is final.</small></span>
                </label>
                <label className={`so-choice${cancelChoice === 'keep' ? ' active' : ''}`}>
                  <input type="radio" name="tso-cancel" checked={cancelChoice === 'keep'} onChange={() => setCancelChoice('keep')} />
                  <span><b><i className="fa-solid fa-play" aria-hidden="true" /> Keep the Smart Order active</b><small>Change nothing and return to the plan.</small></span>
                </label>
              </div>
            </>
          ) : <p className="so-confirm-lead">No position is open yet. Cancelling removes every unfilled entry and dependent take-profit order, so nothing works at the venue.</p>}
        </ConfirmCard>
      )}

      {closeDialog && (
        <ConfirmCard title="Close the remaining position at market?" icon="fa-arrow-right-from-bracket" tone="danger" busy={busy} confirmTone="danger" confirmLabel="Close position at market" onCancel={() => !busy && setCloseDialog(null)} onConfirm={confirmClose}>
          <p className="so-confirm-lead">This closes <b>{fmtQty(closeDialog.remainingQty)}</b> of {displaySymbol(closeDialog.symbol)} at the live market price. Every pending entry, take-profit and stop order is cancelled and the plan finishes as closed manually.</p>
          <div className="so-confirm-warning"><i className="fa-solid fa-triangle-exclamation" aria-hidden="true" /> Realized P&L and exit fees are recorded immediately. This cannot be undone.</div>
        </ConfirmCard>
      )}

      {deleteDialog && (
        <ConfirmCard title={deleteDialog.status === 'draft' ? 'Delete this draft?' : 'Delete this finished Smart Order?'} icon="fa-trash-can" tone="danger" busy={busy} confirmTone="danger" confirmLabel="Delete permanently" onCancel={() => !busy && setDeleteDialog(null)} onConfirm={confirmDelete}>
          <p className="so-confirm-lead">This removes {displaySymbol(deleteDialog.symbol)} {deleteDialog.status === 'draft' ? 'draft' : `history entry (${statusOf(deleteDialog).label})`} from Smart Orders. Any Journal entry already created is kept separately.</p>
        </ConfirmCard>
      )}
    </div>
  );
}
