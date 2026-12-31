import { useCallback, useEffect, useState } from 'react';
import { api } from '../../../api/client';
import { useConfirm } from '../../../components/ConfirmDialog';

const fmtMoney = (value, currency = 'USD') => {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency || 'USD', maximumFractionDigits: 2 }).format(n); }
  catch { return `$${n.toFixed(2)}`; }
};

// Scanr Demo account manager: create the user's own paper account, see its
// virtual balance/equity, reset it to the starting balance or remove it.
export default function DemoModal({ open, onClose, onSaved }) {
  const { confirm } = useConfirm();
  const [demo, setDemo] = useState(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const d = await api.get('/api/demo-store');
      setDemo(d || { connected: false });
    } catch (e) {
      setMsg({ ok: false, text: e.message });
    } finally { setLoading(false); }
  }, []);

  useEffect(() => {
    if (!open) return;
    setMsg(null);
    load();
  }, [open, load]);

  async function create() {
    setBusy('create'); setMsg(null);
    try {
      const d = await api.post('/api/demo/account', {});
      setDemo(d?.demo || { connected: true });
      setMsg({ ok: true, text: '✓ Your Scanr Demo account is ready. You can start trading and running bots with virtual funds.' });
      onSaved?.();
    } catch (e) { setMsg({ ok: false, text: e.message }); }
    finally { setBusy(''); }
  }

  async function reset() {
    const ok = await confirm({
      title: 'Reset your demo account?',
      message: 'Every open demo position, pending order and demo trade history is cleared, and the balance goes back to $10,000. This cannot be undone.',
      confirmLabel: 'Reset demo account',
      tone: 'danger',
    });
    if (!ok) return;
    setBusy('reset'); setMsg(null);
    try {
      const d = await api.post('/api/demo/account', { reset: true });
      setDemo(d?.demo || { connected: true });
      setMsg({ ok: true, text: '✓ Demo account reset to $10,000.' });
      onSaved?.();
    } catch (e) { setMsg({ ok: false, text: e.message }); }
    finally { setBusy(''); }
  }

  async function remove() {
    const ok = await confirm({
      title: 'Delete your demo account?',
      message: 'The $10,000 virtual balance, all demo positions, orders and demo trade history are deleted. You can create a new demo account later.',
      confirmLabel: 'Delete demo account',
      tone: 'danger',
    });
    if (!ok) return;
    setBusy('remove'); setMsg(null);
    try {
      await api.del('/api/demo-store');
      setDemo({ connected: false });
      setMsg({ ok: true, text: 'Demo account deleted.' });
      onSaved?.();
    } catch (e) { setMsg({ ok: false, text: e.message }); }
    finally { setBusy(''); }
  }

  if (!open) return null;
  const connected = Boolean(demo?.connected);
  const currency = demo?.currency || 'USD';

  return (
    <div className="int-modal-bg open" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="int-modal binance-connect-modal demo-account-modal" role="dialog" aria-modal="true" aria-label="Scanr Demo account">
        <div className="binance-connect-head">
          <button type="button" className="binance-back" onClick={onClose} aria-label="Back">‹</button>
          <div className="binance-connect-title">Scanr Demo Account</div>
          <button type="button" className="int-modal-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="int-modal-body binance-connect-body">
          <div className="binance-exchange-row">
            <span className="binance-logo demo-logo" aria-hidden="true">◈</span>
            <span className="binance-exchange-name">Scanr Demo</span>
            <span className="binance-live-chip demo-chip">Virtual funds · no keys needed</span>
          </div>

          <div className="binance-api-panel demo-account-panel">
            <p className="demo-account-copy">
              Your own paper trading account with a <strong>$10,000 virtual balance</strong>. Trade crypto and forex with
              live market prices, place market and limit orders, set stop loss / take profit, and run strategy bots —
              all simulated inside Scanr. Only your account can see or use it.
            </p>
            <p className="demo-account-copy">
              Demo model: leveraged positions are stopped out at about 90% of posted margin (isolated);
              fills are simulated at sampled prices with modelled spread, fees and funding.
              Live liquidation prices and fills will differ.
            </p>

            {loading && !demo ? (
              <div className="binance-loading">Checking your demo account…</div>
            ) : connected ? (
              <>
                <div className="demo-account-stats">
                  <div><span>Virtual balance</span><strong>{fmtMoney(demo.balance, currency)}</strong></div>
                  <div><span>Equity</span><strong>{fmtMoney(demo.equity, currency)}</strong></div>
                  <div><span>Available margin</span><strong>{fmtMoney(demo.marginAvailable ?? demo.balance, currency)}</strong></div>
                  <div><span>Open positions</span><strong>{Number(demo.openPositions) || 0}</strong></div>
                  <div><span>Pending orders</span><strong>{Number(demo.openOrders) || 0}</strong></div>
                  <div><span>Starting balance</span><strong>{fmtMoney(demo.startingBalance ?? 10000, currency)}</strong></div>
                </div>
                <div className="demo-account-note">
                  <i className="fa-solid fa-circle-info" /> Pick <strong>Scanr Demo</strong> in the Terminal or Bots account selector to trade or deploy bots on it.
                  {demo.resetAt ? ` Last reset ${new Date(demo.resetAt).toLocaleString()}.` : ''}
                </div>
                <div className="demo-account-actions">
                  <button type="button" className="binance-secondary" onClick={reset} disabled={Boolean(busy)}>
                    {busy === 'reset' ? 'Resetting…' : 'Reset to $10,000'}
                  </button>
                  <button type="button" className="binance-disconnect" onClick={remove} disabled={Boolean(busy)}>
                    {busy === 'remove' ? 'Deleting…' : 'Delete demo account'}
                  </button>
                </div>
              </>
            ) : (
              <div className="demo-account-empty">
                <div className="demo-account-empty-icon"><i className="fa-solid fa-flask" /></div>
                <strong>No demo account yet</strong>
                <span>Create one free — $10,000 virtual balance, no exchange connection required.</span>
                <button type="button" className="binance-save demo-create-btn" onClick={create} disabled={Boolean(busy)}>
                  {busy === 'create' ? 'Creating…' : 'Create demo account'}
                </button>
              </div>
            )}
          </div>

          {msg && <div className={`binance-msg ${msg.ok ? 'ok' : 'fail'}`}>{msg.text}</div>}
        </div>
      </div>
    </div>
  );
}
