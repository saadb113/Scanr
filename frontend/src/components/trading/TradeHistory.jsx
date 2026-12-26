import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api/client';
import { bybitRequest } from '../../utils/bybit';
import CoinIcon from '../CoinIcon';
import { buildHistoryTrade } from '../../utils/tradeShare';

const PER_PAGE = 8;

// Closed trades from the connected exchange, paged. Binance reads the same
// server-side income/userTrades merge the dashboard uses; Bybit reads
// /v5/position/closed-pnl directly with the account's API credentials.
export default function TradeHistory({ exchange, creds, demo = false, demoClass = '', clockOffset, category = 'linear', onShareTrade }) {
  const [state, setState] = useState({ loading: true, error: null, trades: [] });
  const [page, setPage] = useState(1);

  const load = useCallback(async () => {
    if (exchange === 'binance' || demo) {
      try {
        const data = await api.get(demo ? `/api/demo/terminal/history?days=90${demoClass ? `&assetClass=${demoClass}` : ''}` : '/api/binance/terminal/history?days=90');
        if (data?.ok === false) throw new Error(data.error || 'Could not load history');
        const trades = (data?.trades || []).map((t) => ({
          id: `b-${t.symbol}-${t.id}-${t.time}`,
          symbol: t.symbol,
          side: t.side === 'SELL' ? 'SELL' : 'BUY',
          qty: Number(t.qty) || 0,
          price: Number(t.price) || 0,
          pnl: Number(t.pnl) || 0,
          time: Number(t.time) || 0,
          entryPrice: Number(t.entryPrice) || 0,
          exitPrice: Number(t.exitPrice ?? t.price) || 0,
          pnlPct: t.pnlPct == null ? null : Number(t.pnlPct),
          leverage: Number(t.leverage) || 1,
          openedAt: t.openedAt || null,
          closedAt: t.closedAt || null,
          fees: Number(t.fees ?? t.fee) || 0,
          currency: t.currency || (demoClass === 'forex' ? 'USD' : 'USDT'),
          closeReason: t.closeReason || '',
        }));
        setState({ loading: false, error: null, trades });
      } catch (e) {
        setState({ loading: false, error: e.message || 'Could not load history', trades: [] });
      }
      return;
    }

    if (!creds?.apiKey) {
      setState({ loading: false, error: null, trades: [] });
      return;
    }
    try {
      const res = await bybitRequest(creds, 'GET', '/v5/position/closed-pnl', { category, limit: 100 }, null, clockOffset);
      if (res?.retCode !== 0) throw new Error(res?.retMsg || 'Could not load history');
      const trades = (res?.result?.list || []).map((item) => ({
        id: `y-${item.orderId || item.symbol}-${item.updatedTime}`,
        symbol: item.symbol,
        side: item.side === 'Sell' ? 'SELL' : 'BUY',
        qty: Number(item.qty) || 0,
        price: Number(item.avgExitPrice) || 0,
        pnl: Number(item.closedPnl) || 0,
        time: Number(item.updatedTime) || 0,
      }));
      setState({ loading: false, error: null, trades });
    } catch (e) {
      setState({ loading: false, error: e.message || 'Could not load history', trades: [] });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exchange, creds?.apiKey, creds?.apiSecret, creds?.env, category, clockOffset, demo, demoClass]);

  useEffect(() => {
    setPage(1);
    load();
    const id = setInterval(load, 30000);
    return () => clearInterval(id);
  }, [load]);

  const trades = [...state.trades].sort((a, b) => b.time - a.time);
  const totalPages = Math.max(1, Math.ceil(trades.length / PER_PAGE));
  const pageSafe = Math.min(page, totalPages);
  const start = (pageSafe - 1) * PER_PAGE;
  const visible = trades.slice(start, start + PER_PAGE);

  const fmtTime = (ms) => (ms
    ? new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
    : '—');
  const fmtPrice = (n) => n.toLocaleString('en-US', { maximumFractionDigits: n >= 100 ? 2 : 4 });
  const fmtQty = (n) => n.toLocaleString('en-US', { maximumFractionDigits: n >= 1 ? 4 : 6 });

  if (exchange !== 'binance' && !demo && !creds?.apiKey) {
    return <div className="trd-empty">No API credentials — add them in Settings → Bybit.</div>;
  }
  if (state.loading) return <div className="trd-empty">Loading trade history…</div>;
  if (state.error) return <div className="trd-empty trd-error">✗ {state.error}</div>;
  if (!trades.length) return <div className="trd-empty">No closed trades in the last 90 days.</div>;

  return (
    <div className="trd-history">
      <div className="trd-history-table-wrap">
        <table className="trd-history-table">
          <thead>
            <tr>
              <th>Time</th>
              <th>Symbol</th>
              <th>Side</th>
              <th className="num">Size</th>
              <th className="num">Price</th>
              <th className="num">P&amp;L</th>
              {onShareTrade && <th className="trd-history-share-col">Share</th>}
            </tr>
          </thead>
          <tbody>
            {visible.map((t) => (
              <tr key={t.id}>
                <td className="trd-history-time">{fmtTime(t.time)}</td>
                <td>
                  <span className="trd-history-sym">
                    <CoinIcon symbol={t.symbol} size={16} />
                    {t.symbol.replace('USDT', '')}<small>/USDT</small>
                  </span>
                </td>
                <td><span className={`trd-history-side ${t.side === 'BUY' ? 'buy' : 'sell'}`}>{t.side}</span></td>
                <td className="num mono">{fmtQty(t.qty)}</td>
                <td className="num mono">{fmtPrice(t.price)}</td>
                <td className={`num mono ${t.pnl > 0 ? 'up' : t.pnl < 0 ? 'down' : 'flat'}`}>
                  {t.pnl > 0 ? '+' : ''}{t.pnl.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </td>
                {onShareTrade && (
                  <td className="trd-history-share-cell">
                    <button
                      type="button"
                      className="trd-share-btn"
                      title="Share this trade as a P&L card"
                      onClick={() => {
                        const card = buildHistoryTrade(t, {
                          market: demo ? (demoClass === 'forex' ? 'Scanr Demo Forex' : 'Scanr Demo Futures') : 'Binance Futures',
                          currency: t.currency || (demoClass === 'forex' ? 'USD' : 'USDT'),
                          assetClass: demoClass || 'crypto',
                        });
                        if (card) onShareTrade(card);
                      }}
                    >
                      <i className="fa-solid fa-share-nodes" aria-hidden="true" /> Share P&amp;L
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="trd-history-pager">
        <span>{`${start + 1}–${start + visible.length} of ${trades.length}`}</span>
        <div className="trd-history-pager-btns">
          <button type="button" disabled={pageSafe <= 1} onClick={() => setPage(pageSafe - 1)}>Prev</button>
          <span>Page {pageSafe} of {totalPages}</span>
          <button type="button" disabled={pageSafe >= totalPages} onClick={() => setPage(pageSafe + 1)}>Next</button>
        </div>
      </div>
    </div>
  );
}
