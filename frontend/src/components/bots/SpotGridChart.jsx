import { useMemo } from 'react';

// Lightweight SVG candlestick chart with the grid ladder, live price, TP/SL and
// optional closed-trade markers. Shared by the Grid setup flow and Grid detail.
export default function SpotGridChart({
  candles = [], levels = [], price = 0, tp = 0, sl = 0, showGrids = true,
  fills = [], height = 420, picking = null, onPickPrice = null, className = '',
}) {
  const W = 900; const H = 460; const padL = 14; const padR = 70; const padT = 16; const padB = 26;
  const priceVals = [...candles.map((c) => c.c), ...(showGrids ? levels.map((l) => Number(l.price)).filter((v) => v > 0) : []), price, tp, sl].filter((v) => Number(v) > 0);
  const rawLo = priceVals.length ? Math.min(...priceVals) : 0; const rawHi = priceVals.length ? Math.max(...priceVals) : 1;
  const span = rawHi - rawLo || Math.max(1, rawHi * 0.02);
  const lo = rawLo - span * 0.04; const hi = rawHi + span * 0.04;
  const y = (v) => padT + ((hi - v) / (hi - lo)) * (H - padT - padB);
  const plotW = W - padL - padR;
  const n = Math.max(1, candles.length);
  const cw = plotW / n;
  const bw = Math.max(1.2, Math.min(9, cw * 0.62));
  const x = (i) => padL + (i + 0.5) * cw;
  const priceFromEvent = (e) => {
    if (!onPickPrice) return;
    const svg = e.currentTarget; const rect = svg.getBoundingClientRect();
    const py = ((e.clientY - rect.top) / rect.height) * H;
    const v = hi - ((py - padT) / (H - padT - padB)) * (hi - lo);
    if (Number.isFinite(v) && v > 0) onPickPrice(v);
  };
  const ticks = useMemo(() => {
    const out = []; const count = 5;
    for (let i = 0; i <= count; i += 1) out.push(lo + ((hi - lo) * i) / count);
    return out;
  }, [lo, hi]);
  const dateLabels = useMemo(() => {
    if (candles.length < 2) return [];
    const idx = [0, Math.floor(candles.length * 0.25), Math.floor(candles.length * 0.5), Math.floor(candles.length * 0.75), candles.length - 1].filter((v, i, a) => a.indexOf(v) === i);
    return idx.map((i) => {
      const d = new Date(candles[i].t || candles[i].time || Date.now());
      return { i, label: d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }) + ' ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) };
    });
  }, [candles]);
  // map fills (buy/sell cycles) onto the chart near their time
  const fillMarkers = useMemo(() => {
    if (!fills.length || !candles.length) return [];
    const t0 = candles[0].t || candles[0].time; const t1 = candles[candles.length - 1].t || candles[candles.length - 1].time;
    return fills.slice(0, 60).map((f) => {
      const ft = new Date(f.filledAt || f.createdAt || Date.now()).getTime();
      const ratio = Math.max(0, Math.min(1, (ft - t0) / Math.max(1, t1 - t0)));
      return { x: padL + ratio * plotW, buy: y(Number(f.buyPrice)), sell: y(Number(f.sellPrice)), profit: Number(f.profit) >= 0 };
    }).filter((m) => Number.isFinite(m.buy) && Number.isFinite(m.sell));
  }, [fills, candles, lo, hi]);

  if (!candles.length) {
    return (
      <div className={`sgc-empty ${className}`} style={{ minHeight: Math.min(height, 380) }}>
        <div className="sgc-empty-art" aria-hidden="true"><i className="fa-solid fa-chart-column" /></div>
        <p className="sgc-empty-no">No market selected</p>
        <p className="sgc-empty-sub">Select a market to view the candlestick chart and start building your grid bot.</p>
      </div>
    );
  }
  return (
    <div className={`sgc-wrap ${picking ? 'is-picking' : ''} ${className}`}>
      <svg viewBox={`0 0 ${W} ${H}`} className="sgc-svg" role="img" aria-label="Price candlestick chart with grid levels" onClick={picking ? priceFromEvent : undefined} preserveAspectRatio="none" style={{ height: '100%' }}>
        <defs>
          <linearGradient id="sgcBg" x1="0" x2="1" y1="0" y2="1"><stop offset="0%" stopColor="rgba(28,43,38,0.55)" /><stop offset="100%" stopColor="rgba(22,26,42,0.6)" /></linearGradient>
        </defs>
        <rect x="0" y="0" width={W} height={H} rx="10" fill="url(#sgcBg)" />
        {ticks.map((v, i) => (
          <g key={i}>
            <line x1={padL} x2={W - padR} y1={y(v)} y2={y(v)} stroke="rgba(255,255,255,0.055)" strokeDasharray="2 5" />
            <text x={W - padR + 6} y={y(v) + 3.5} fontSize="11" fill="#8b93a5">{v >= 1000 ? v.toLocaleString('en-US', { maximumFractionDigits: 0 }) : v.toFixed(v >= 10 ? 2 : 4)}</text>
          </g>
        ))}
        {showGrids && levels.map((l) => {
          const ly = y(Number(l.price)); if (!(ly >= padT - 1 && ly <= H - padB + 1)) return null;
          const col = l.side === 'buy' ? 'rgba(69,213,162,0.62)' : 'rgba(255,109,128,0.62)';
          return (
            <g key={`g${l.levelIndex ?? l.i ?? l.price}`}>
              <line x1={padL} x2={W - padR} y1={ly} y2={ly} stroke={col} strokeWidth="1" />
              {Number(l.qty) > 0 && cw > 12 && <text x={padL + 4} y={ly - 2.5} fontSize="8.5" fill={l.side === 'buy' ? '#45d5a2' : '#ff6d80'} opacity="0.85">{l.side === 'buy' ? 'BUY' : 'SELL'} {Number(l.price).toFixed(Number(l.price) >= 100 ? 1 : 2)}</text>}
            </g>
          );
        })}
        {tp > 0 && <g><line x1={padL} x2={W - padR} y1={y(tp)} y2={y(tp)} stroke="#45d5a2" strokeWidth="1.2" strokeDasharray="5 3" /><rect x={W - padR + 1} y={y(tp) - 9} width={64} height={18} rx="3" fill="#45d5a2" /><text x={W - padR + 6} y={y(tp) + 4} fontSize="10.5" fontWeight="700" fill="#06231a">TP {tp >= 1 ? tp.toFixed(2) : tp.toFixed(4)}</text></g>}
        {sl > 0 && <g><line x1={padL} x2={W - padR} y1={y(sl)} y2={y(sl)} stroke="#ff6d80" strokeWidth="1.2" strokeDasharray="5 3" /><rect x={W - padR + 1} y={y(sl) - 9} width={64} height={18} rx="3" fill="#ff6d80" /><text x={W - padR + 6} y={y(sl) + 4} fontSize="10.5" fontWeight="700" fill="#2b060d">SL {sl >= 1 ? sl.toFixed(2) : sl.toFixed(4)}</text></g>}
        {candles.map((c, i) => {
          const up = c.c >= c.o; const col = up ? '#45d5a2' : '#ff6d80';
          const cx = x(i); const top = y(Math.max(c.o, c.c)); const bot = y(Math.min(c.o, c.c));
          return (
            <g key={c.t || i}>
              <line x1={cx} x2={cx} y1={y(c.h)} y2={y(c.l)} stroke={col} strokeWidth="1" opacity="0.9" />
              <rect x={cx - bw / 2} y={top} width={bw} height={Math.max(1.1, bot - top)} fill={col} rx="0.6" />
            </g>
          );
        })}
        {fillMarkers.map((m, i) => (
          <g key={`f${i}`} opacity="0.9"><circle cx={m.x} cy={m.buy} r="3.2" fill="#2b7fff" /><circle cx={m.x} cy={m.sell} r="3.2" fill={m.profit ? '#45d5a2' : '#ff6d80'} /></g>
        ))}
        {price > 0 && <g><line x1={padL} x2={W - padR} y1={y(price)} y2={y(price)} stroke="#f6b94a" strokeWidth="1.1" strokeDasharray="6 4" /><rect x={W - padR + 1} y={y(price) - 9} width={64} height={18} rx="3" fill="#f6b94a" /><text x={W - padR + 6} y={y(price) + 4} fontSize="10.5" fontWeight="700" fill="#2b1a00">{price >= 1000 ? price.toLocaleString('en-US', { maximumFractionDigits: 1 }) : price.toFixed(price >= 100 ? 2 : 3)}</text></g>}
        {dateLabels.map((d) => (<text key={d.i} x={Math.min(W - padR - 40, Math.max(padL, x(d.i)))} y={H - 8} fontSize="10.5" fill="#8b93a5">{d.label}</text>))}
      </svg>
      {picking && <div className="sgc-pick-hint"><i className="fa-solid fa-crosshairs" /> Click the chart to pick the {picking === 'lowerPrice' ? 'lower price' : picking === 'upperPrice' ? 'upper price' : picking === 'takeProfitPrice' ? 'take profit' : 'stop loss'} · Esc to cancel</div>}
    </div>
  );
}
