import { useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import { bybitRequest } from '../../utils/bybit';
import useFocusTrap from '../../utils/useFocusTrap';

// Ported from bytOpenModify()/bytSubmitModify() (and coin-detail's
// cdOpenModify/cdSubmitModify, which is functionally identical).
export default function ModifyPositionModal({ open, position, category, exchange = 'bybit', demo = false, creds, clockOffset, onClose, onSaved, serverSide = false }) {
  const [sl, setSl] = useState('');
  const [tp, setTp] = useState('');
  const [msg, setMsg] = useState(null);
  const boxRef = useRef(null);
  // Tab stays inside the dialog and focus returns to "Modify SL/TP" on close.
  useFocusTrap(boxRef, Boolean(open && position));

  useEffect(() => {
    if (open && position) {
      setSl(parseFloat(position.stopLoss) > 0 ? parseFloat(position.stopLoss) : '');
      setTp(parseFloat(position.takeProfit) > 0 ? parseFloat(position.takeProfit) : '');
      setMsg(null);
    }
  }, [open, position]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open || !position) return null;

  async function submit() {
    if (!sl && !tp) { setMsg({ text: 'Enter SL or TP to update', color: 'var(--accent-amber)' }); return; }
    if (exchange === 'oanda') {
      try {
        const res = await api.post('/api/oanda/terminal/protection', {
          symbol: position.symbol,
          side: position.side,
          sl,
          tp,
        });
        if (res?.ok) {
          setMsg({ text: '✓ Updated!', color: 'var(--accent-bull)' });
          setTimeout(() => { onSaved?.(); onClose(); }, 900);
        } else {
          setMsg({ text: `✗ ${res?.error || 'Update failed'}`, color: 'var(--accent-red)' });
        }
      } catch (e) {
        setMsg({ text: `✗ ${e.message}`, color: 'var(--accent-red)' });
      }
      return;
    }
    if (serverSide) {
      try {
        const res = await api.post(
          demo ? '/api/demo/terminal/protection' : (exchange === 'binance' ? '/api/binance/terminal/protection' : '/api/dashboard/protection'),
          { symbol: position.symbol, sl, tp },
        );
        if (res?.ok) {
          setMsg({ text: '✓ Updated!', color: 'var(--accent-bull)' });
          setTimeout(() => { onSaved?.(); onClose(); }, 900);
        } else {
          setMsg({ text: `✗ ${res?.error || 'Update failed'}`, color: 'var(--accent-red)' });
        }
      } catch (e) {
        setMsg({ text: `✗ ${e.message}`, color: 'var(--accent-red)' });
      }
      return;
    }
    if (exchange === 'binance' || demo) {
      try {
        const res = await api.post(demo ? '/api/demo/terminal/protection' : '/api/binance/terminal/protection', { symbol: position.symbol, sl, tp });
        if (res?.ok) {
          setMsg({ text: '✓ Updated!', color: 'var(--accent-bull)' });
          setTimeout(() => { onSaved?.(); onClose(); }, 900);
        } else {
          setMsg({ text: `✗ ${res?.error || 'Update failed'}`, color: 'var(--accent-red)' });
        }
      } catch (e) {
        setMsg({ text: `✗ ${e.message}`, color: 'var(--accent-red)' });
      }
      return;
    }
    try {
      const body = { category, symbol: position.symbol, positionIdx: 0 };
      if (sl) { body.stopLoss = String(sl); body.slTriggerBy = 'MarkPrice'; }
      if (tp) { body.takeProfit = String(tp); body.tpTriggerBy = 'MarkPrice'; }
      const res = await bybitRequest(creds, 'POST', '/v5/position/trading-stop', null, body, clockOffset);
      if (res.retCode === 0) {
        setMsg({ text: '✓ Updated!', color: 'var(--accent-bull)' });
        setTimeout(() => { onSaved?.(); onClose(); }, 900);
      } else {
        setMsg({ text: `✗ ${res.retMsg}`, color: 'var(--accent-red)' });
      }
    } catch (e) {
      setMsg({ text: `✗ ${e.message}`, color: 'var(--accent-red)' });
    }
  }

  return (
    <div className="trd-modal-overlay" onClick={onClose}>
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
        <button type="button" className="trd-modal-save" onClick={submit}>Update Position</button>
        {msg && <div className="trd-modal-msg" style={{ color: msg.color }}>{msg.text}</div>}
      </div>
    </div>
  );
}
