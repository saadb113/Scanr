import { useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import useFocusTrap from '../../utils/useFocusTrap';

// Ported from bytOpenModify()/bytSubmitModify() (and coin-detail's
// cdOpenModify/cdSubmitModify, which is functionally identical).
export default function ModifyPositionModal({ open, position, exchange = 'bybit', demo = false, accountId = '', onClose, onSaved, serverSide = false }) {
  const [sl, setSl] = useState('');
  const [tp, setTp] = useState('');
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const boxRef = useRef(null);
  // DASH-35: success timer + instance guard — a stale timer must never
  // close a newly opened modal, and busy stays locked until close fires.
  const timerRef = useRef(null);
  const instanceRef = useRef(0);
  // Tab stays inside the dialog and focus returns to "Modify SL/TP" on close.
  useFocusTrap(boxRef, Boolean(open && position));

  useEffect(() => {
    if (open && position) {
      instanceRef.current += 1;
      if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
      setSl(parseFloat(position.stopLoss) > 0 ? parseFloat(position.stopLoss) : '');
      setTp(parseFloat(position.takeProfit) > 0 ? parseFloat(position.takeProfit) : '');
      setMsg(null);
      setBusy(false);
    }
    return () => {
      if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    };
  }, [open, position]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose?.(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose, busy]);

  if (!open || !position) return null;

  async function submit() {
    if (busy) return;
    if (!sl && !tp) { setMsg({ text: 'Enter SL or TP to update', color: 'var(--accent-amber)' }); return; }
    setBusy(true);
    try {
      // DASH-01/DASH-06: DEMO is checked FIRST so a demo position is never sent to live
      // OANDA/Binance when live credentials also exist. Side identifies the exact leg;
      // blank fields mean "keep current" on every venue.
      const endpoint = demo ? '/api/demo/terminal/protection'
        : (exchange === 'oanda' ? '/api/oanda/terminal/protection'
          : (exchange === 'binance' || serverSide ? '/api/binance/terminal/protection' : '/api/dashboard/protection'));
      // DASH-01: send the account this position belongs to. The backend verifies it is
      // still the active account for the market and rejects a stale/mismatched id (409).
      const payloadBody = { symbol: position.symbol, side: position.side, accountId, sl, tp };
      // C2: name the market explicitly so the demo route checks the active
      // account for THIS mode (DASH-29 per-mode accounts), not crypto's.
      payloadBody.assetClass = position.assetClass === 'forex' || position.assetClass === 'crypto'
        ? position.assetClass
        : (exchange === 'oanda' || String(position.symbol || '').includes('_') ? 'forex' : 'crypto');
      if (endpoint === '/api/dashboard/protection') {
        // Retired legacy path (Bybit) — kept only for old routes.
        const res = await api.post(endpoint, { symbol: position.symbol, sl, tp });
        if (!res?.ok) throw new Error(res?.error || 'Update failed');
      } else {
        const res = await api.post(endpoint, payloadBody);
        if (!res?.ok) throw new Error(res?.error || 'Update failed');
      }
      setMsg({ text: '✓ Updated!', color: 'var(--accent-bull)' });
      const instance = instanceRef.current;
      // Keep busy locked through the success window (no double-submit).
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        if (instanceRef.current !== instance) return; // reopened: not ours
        setBusy(false);
        onSaved?.();
        onClose();
      }, 900);
    } catch (e) {
      setMsg({ text: `✗ ${e.message}`, color: 'var(--accent-red)' });
      setBusy(false);
    }
  }

  return (
    <div className="trd-modal-overlay" onClick={() => { if (!busy) onClose?.(); }}>
      <div className="trd-modal-box" ref={boxRef} role="dialog" aria-modal="true" aria-labelledby="modify-position-title" onClick={(e) => e.stopPropagation()}>
        <div className="trd-modal-head">
          <div className="trd-modal-title" id="modify-position-title">Modify {position.symbol} {position.side === 'Buy' ? 'LONG' : 'SHORT'}</div>
          <button type="button" className="trd-modal-x" aria-label="Close" onClick={onClose}>&times;</button>
        </div>
        <div className="trd-field">
          <label htmlFor="modify-position-sl">Stop Loss</label>
          <input id="modify-position-sl" className="trd-input" type="number" step="any" placeholder="Leave blank to keep current" autoFocus value={sl} onChange={(e) => setSl(e.target.value)} />
        </div>
        <div className="trd-field">
          <label htmlFor="modify-position-tp">Take Profit</label>
          <input id="modify-position-tp" className="trd-input" type="number" step="any" placeholder="Leave blank to keep current" value={tp} onChange={(e) => setTp(e.target.value)} />
        </div>
        <button type="button" className="trd-modal-save" onClick={submit} disabled={busy}>{busy ? 'Updating…' : 'Update Position'}</button>
        {msg && <div className="trd-modal-msg" style={{ color: msg.color }}>{msg.text}</div>}
      </div>
    </div>
  );
}
