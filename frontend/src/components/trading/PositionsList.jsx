import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api/client';
import CoinIcon from '../CoinIcon';
import { useConfirm } from '../ConfirmDialog';
import { bybitRequest } from '../../utils/bybit';
import { buildPositionTrade } from '../../utils/tradeShare';

// Renders live Bybit futures positions (or, in spot category, wallet coin
// holdings) and the modify/close/autopilot actions on each card. Ported from
// bytLoadPositions()/cdLoadPositions() in app.js / coin-detail.html — both
// pages' Positions tabs were nearly identical, so this is the single shared
// implementation. Polls every 5s while mounted (i.e. while its tab is
// active — the parent page conditionally renders this per-tab, same as the
// legacy bytSwitchTab()/bytStartRefresh() behavior of only refreshing the
// visible tab).
export default function PositionsList({
  creds,
  exchange = 'bybit',
  demo = false,
  demoClass = '',
  accountId = '',
  clockOffset,
  category,
  showAutopilotButton = false,
  autopilotActiveSymbol = null,
  onStartAutopilot,
  onStopAutopilot,
  onModify,
  onCountChange,
  onClosed,
  onBeforeClose,
  onShareTrade,
}) {
  const { confirm } = useConfirm();
  const [state, setState] = useState({ loading: true, error: null, positions: [], spotCoins: [] });

  const load = useCallback(async () => {
    if (demo) {
      try {
        const data = await api.get(`/api/demo/terminal/positions${demoClass ? `?assetClass=${demoClass}` : ''}`);
        const positions = data?.positions || [];
        setState({ loading: false, error: null, positions, spotCoins: [] });
        onCountChange?.(positions.length);
        return positions;
      } catch (e) {
        setState({ loading: false, error: e.message, positions: [], spotCoins: [] });
        return null;
      }
    }
    if (category === 'spot') {
      setState({ loading: false, error: null, positions: [], spotCoins: [] });
      onCountChange?.(0);
      return [];
    }
    if (exchange === 'binance') {
      try {
        const data = await api.get('/api/binance/terminal/positions');
        const positions = data?.positions || [];
        setState({ loading: false, error: null, positions, spotCoins: [] });
        onCountChange?.(positions.length);
        return positions;
      } catch (e) {
        setState({ loading: false, error: e.message, positions: [], spotCoins: [] });
        return null;
      }
    }
    if (!creds?.apiKey) {
      setState({ loading: false, error: null, positions: [], spotCoins: [] });
      onCountChange?.(0);
      return [];
    }
    try {
      const r = await bybitRequest(creds, 'GET', '/v5/position/list', { category: 'linear', settleCoin: 'USDT' }, null, clockOffset);
      if (r.retCode !== 0) { setState({ loading: false, error: r.retMsg, positions: [], spotCoins: [] }); return null; }
      const pos = (r.result?.list || []).filter((p) => parseFloat(p.size) > 0);
      setState({ loading: false, error: null, positions: pos, spotCoins: [] });
      onCountChange?.(pos.length);
      return pos;
    } catch (e) {
      setState({ loading: false, error: e.message, positions: [], spotCoins: [] });
      return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [creds?.apiKey, creds?.apiSecret, creds?.env, category, clockOffset, exchange, demo, demoClass]);

  useEffect(() => {
    load();
    const id = setInterval(load, 5000);
    return () => clearInterval(id);
  }, [load]);

  async function closePosition(sym, side, qty, label) {
    const ok = await confirm({
      title: `Close ${label === 'all' ? 'the entire' : '50% of the'} ${sym} position?`,
      message: demo ? 'A market order closes the demo position at the current price.' : 'A market order is sent to the exchange and the position is reduced right away.',
      confirmLabel: label === 'all' ? 'Close position' : 'Close 50%',
      tone: 'danger',
    });
    if (!ok) return;
    // TERM-34: refresh first so Close 50% / Close All act on the current
    // leg size, not a stale card snapshot. Fail closed if refresh fails
    // or the leg is gone.
    const fresh = await load();
    const leg = Array.isArray(fresh)
      ? fresh.find((p) => p.symbol === sym && String(p.side).toLowerCase() === String(side).toLowerCase())
      : null;
    if (!leg || !(parseFloat(leg.size) > 0)) {
      onClosed?.('Position changed or could not be refreshed — no close sent. Refresh and retry.', true);
      return;
    }
    qty = parseFloat(leg.size);
    // Let the terminal grab the chart for the journal's exit screenshot while
    // the position is still on screen.
    try { onBeforeClose?.({ symbol: sym, side, qty, label }); } catch { /* journaling is best-effort */ }
    if (exchange === 'binance' || demo) {
      try {
        // DASH-02: identify the exact leg and quantity so only the clicked position is closed.
        const closeQty = label === 'half' ? Math.max(0, Number(qty) / 2) : Number(qty);
        const res = await api.post(demo ? '/api/demo/terminal/close' : '/api/binance/terminal/close', { symbol: sym, side, units: closeQty, quantity: closeQty, accountId, assetClass: demoClass || 'crypto' });
        if (res?.ok) { onClosed?.('Close order placed'); setTimeout(load, 1200); }
        else onClosed?.(res?.error || 'Close failed', true);
      } catch (e) { onClosed?.(e.message, true); }
      return;
    }
    try {
      const closeSide = side === 'Buy' ? 'Sell' : 'Buy';
      // TERM-34: Bybit half-close previously sent the full size.
      const closeQty = label === 'half' ? Number(qty) / 2 : Number(qty);
      const res = await bybitRequest(creds, 'POST', '/v5/order/create', null, {
        category, symbol: sym, side: closeSide, orderType: 'Market', qty: String(closeQty), timeInForce: 'GTC', reduceOnly: true,
      }, clockOffset);
      if (res.retCode === 0) { onClosed?.('Close order placed'); setTimeout(load, 1200); }
      else onClosed?.(res.retMsg, true);
    } catch (e) { onClosed?.(e.message, true); }
  }

  if (exchange !== 'binance' && !demo && !creds?.apiKey) return <div className="trd-empty">No API credentials — add them in Settings → Bybit.</div>;
  if (state.loading) return <div className="trd-empty">Loading…</div>;
  if (state.error) return <div className="trd-empty trd-error">✗ {state.error}</div>;

  if (category === 'spot' && !demo) {
    return <div className="trd-empty">No open positions — spot holdings are in the Assets tab.</div>;
  }

  if (!state.positions.length) return <div className="trd-empty">No open positions</div>;

  return (
    <>
      {state.positions.map((p) => {
        const pnl = parseFloat(p.unrealisedPnl);
        const size = parseFloat(p.size);
        const avgPrice = parseFloat(p.avgPrice);
        const posVal = parseFloat(p.positionValue) > 0 ? parseFloat(p.positionValue) : size * avgPrice;
        const margin = parseFloat(p.positionIM) > 0 ? parseFloat(p.positionIM) : posVal / parseFloat(p.leverage);
        const pnlPct = margin > 0 ? (pnl / margin) * 100 : 0;
        const isLong = p.side === 'Buy';
        const underAutopilot = showAutopilotButton && autopilotActiveSymbol === p.symbol;
        return (
          <div key={p.id || `${p.symbol}-${p.side}-${p.entryPrice}`} className={`trd-pos-card ${isLong ? 'long-pos' : 'short-pos'}`}>
            {underAutopilot && <span className="trd-ap-badge">Autopilot Active</span>}
            <div className="trd-pos-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <CoinIcon symbol={p.symbol} size={22} />
                <span className="trd-pos-sym">{p.symbol}</span>
                <span className={`trd-pos-side ${isLong ? 'long' : 'short'}`}>{isLong ? '▲ LONG' : '▼ SHORT'}</span>
                <span className="trd-pos-lev">{p.leverage}x</span>
              </div>
              <div className={`trd-pos-pnl ${pnl >= 0 ? 'profit' : 'loss'}`}>
                {pnl >= 0 ? '+' : ''}${pnl.toFixed(2)} <span style={{ fontSize: '0.75em', opacity: 0.75 }}>({pnlPct >= 0 ? '+' : ''}{pnlPct.toFixed(2)}%)</span>
              </div>
            </div>
            <div className="trd-pos-grid">
              <div className="trd-pos-item"><div className="trd-pos-label">Cost (USDT)</div><div className="trd-pos-val">${posVal.toFixed(2)}</div></div>
              <div className="trd-pos-item"><div className="trd-pos-label">Margin Used</div><div className="trd-pos-val">${margin.toFixed(2)}</div></div>
              <div className="trd-pos-item"><div className="trd-pos-label">Avg Entry</div><div className="trd-pos-val">{avgPrice.toFixed(2)}</div></div>
              <div className="trd-pos-item"><div className="trd-pos-label">Mark Price</div><div className="trd-pos-val">{parseFloat(p.markPrice).toFixed(2)}</div></div>
              <div className="trd-pos-item"><div className="trd-pos-label">Stop Loss</div><div className="trd-pos-val" style={{ color: 'var(--accent-red)' }}>{parseFloat(p.stopLoss) > 0 ? parseFloat(p.stopLoss).toFixed(2) : '—'}</div></div>
              <div className="trd-pos-item"><div className="trd-pos-label">Take Profit</div><div className="trd-pos-val" style={{ color: 'var(--accent-bull)' }}>{parseFloat(p.takeProfit) > 0 ? parseFloat(p.takeProfit).toFixed(2) : '—'}</div></div>
            </div>
            <div className="trd-pos-actions">
              {onShareTrade && (
                <button
                  type="button"
                  className="trd-act-btn share"
                  title="Create a shareable P&L card"
                  onClick={() => {
                    const card = buildPositionTrade(p, { market: demo ? 'Scanr Demo Futures' : 'Binance Futures', currency: 'USDT' });
                    if (card) onShareTrade(card);
                  }}
                >
                  <i className="fa-solid fa-share-nodes" aria-hidden="true" /> Share
                </button>
              )}
              <button type="button" className="trd-act-btn modify" onClick={() => onModify?.(p)}>Modify SL/TP</button>
              {showAutopilotButton && exchange === 'bybit' && (
                underAutopilot ? (
                  <button type="button" className="trd-act-btn ap-stop" onClick={() => onStopAutopilot?.()}>Stop Autopilot</button>
                ) : (
                  <button
                    type="button"
                    className="trd-act-btn autopilot"
                    disabled={!(parseFloat(p.stopLoss) > 0 && parseFloat(p.takeProfit) > 0)}
                    title={!(parseFloat(p.stopLoss) > 0 && parseFloat(p.takeProfit) > 0) ? 'Set SL and TP before starting autopilot' : ''}
                    onClick={() => onStartAutopilot?.({
                      sym: p.symbol, side: p.side, entry: avgPrice, sl: parseFloat(p.stopLoss), tp: parseFloat(p.takeProfit), size,
                    })}
                  >
                    Autopilot
                  </button>
                )
              )}
              <button type="button" className="trd-act-btn half" onClick={() => closePosition(p.symbol, p.side, size, 'half')}>Close 50%</button>
              <button type="button" className="trd-act-btn close" onClick={() => closePosition(p.symbol, p.side, size, 'all')}>Close All</button>
            </div>
          </div>
        );
      })}
    </>
  );
}
