import { fmtDuration, fmtPrice, fmtPct, fmtSignedMoney, heldSeconds, sideLabel, sparkSeries } from '../../utils/tradeShare';
import './TradeShareCard.css';

/** The P&L share card shown in chat messages and in the terminal share modal. */
export default function TradeShareCard({ trade, className = '' }) {
  if (!trade) return null;
  const up = Number(trade.pnl) >= 0;
  const series = sparkSeries(trade, 32);
  const pts = series.map((v, i) => `${((i / (series.length - 1)) * 100).toFixed(2)},${(100 - v * 100).toFixed(2)}`).join(' ');
  const area = `0,100 ${pts} 100,100`;
  const held = fmtDuration(heldSeconds(trade));
  const when = new Date(trade.status === 'open' ? Date.now() : (trade.closedAt || Date.now()));
  const dateLabel = (Number.isNaN(when.getTime()) ? new Date() : when)
    .toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).toUpperCase();
  return (
    <div className={`tsc-card ${up ? 'up' : 'down'} ${trade.status === 'open' ? 'is-open' : 'is-closed'} ${className}`.trim()}>
      <svg className="tsc-spark" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <polygon points={area} className="tsc-spark-area" />
        <polyline points={pts} className="tsc-spark-line" fill="none" />
      </svg>
      <div className="tsc-top">
        <span className="tsc-brand"><i aria-hidden="true">S</i>Scanr</span>
        <span className="tsc-venue">{String(trade.market || 'Binance Futures').toUpperCase()} · {dateLabel}</span>
      </div>
      <div className="tsc-mid">
        <div className="tsc-sym">
          {trade.displaySymbol || trade.symbol}
          <span>·</span>{sideLabel(trade.side)}
          <span>·</span>{trade.status === 'open' ? `Open ${held}` : held}
          {trade.leverage > 1 && <em>{trade.leverage}x</em>}
        </div>
        <div className="tsc-pct">{fmtPct(trade.pnlPct)}</div>
        <div className="tsc-pnl">
          {trade.status === 'open' ? 'Unrealized' : 'Net'} P&amp;L <b>{fmtSignedMoney(trade.pnl, trade.currency)}</b>
        </div>
      </div>
      <div className="tsc-stats">
        <div><small>Avg. entry</small><b>{fmtPrice(trade.entryPrice)}</b></div>
        <div><small>{trade.status === 'open' ? 'Mark price' : 'Exit price'}</small><b>{fmtPrice(trade.status === 'open' ? trade.markPrice : trade.exitPrice)}</b></div>
        <div><small>{trade.status === 'open' ? 'Open for' : 'Held'}</small><b>{held}</b></div>
      </div>
    </div>
  );
}
