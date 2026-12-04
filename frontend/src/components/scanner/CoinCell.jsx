import { useEffect, useRef } from 'react';
import { drawCell, drawPlaceholder } from './cellCanvas';

function formatPrice(value) {
  if (!Number.isFinite(value)) return '—';
  if (value >= 1000) return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
  if (value >= 1) return value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return value.toFixed(5);
}

// Scanner grid card — design-v2 `.coin-cell`: symbol/timeframe, change, price,
// RSI tag, price + volume canvas, signal badges, and hover actions.
export default function CoinCell({
  cardId, sym, timeframe, timeframeOptions, data, colors, priceType, resizeTick, starred,
  onOpen, onToggleWatchlist, onTimeframeChange, onRemove, onOpenTerminal,
  onDragStart, onDragOver, onDragLeave, onDrop, onDragEnd, dragState,
}) {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (data) drawCell(canvas, data, colors, priceType);
    else drawPlaceholder(canvas);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, colors, priceType, resizeTick]);

  const closes = data?.ohlc?.map((candle) => candle[3]) || [];
  const price = data?.price ?? closes[closes.length - 1] ?? null;
  const prev = closes.length > 1 ? closes[closes.length - 2] : null;
  const pct = price != null && prev ? ((price - prev) / prev) * 100 : null;
  const rsi = data?.rsi?.length ? data.rsi[data.rsi.length - 1] : null;
  const rsiClass = rsi == null ? 'mid' : rsi >= 70 ? 'high' : rsi <= 30 ? 'low' : 'mid';
  const flags = data?.flags || {};

  const badges = [];
  if (flags.ob) badges.push({ label: 'Overbought', cls: 'badge-bear' });
  if (flags.os) badges.push({ label: 'Oversold', cls: 'badge-bull' });
  if (flags.rdivBull || flags.mdivBull) badges.push({ label: 'Bull Div', cls: 'badge-warn' });
  else if (flags.rdivBear || flags.mdivBear) badges.push({ label: 'Bear Div', cls: 'badge-warn' });
  if (flags.rsiGolden) badges.push({ label: 'Golden Cross', cls: 'badge-warn' });
  if (flags.rsiDeath) badges.push({ label: 'Death Cross', cls: 'badge-bear' });
  if (flags.mxBull) badges.push({ label: 'MACD ▲', cls: 'badge-info' });
  if (flags.mxBear) badges.push({ label: 'MACD ▼', cls: 'badge-bear' });
  const visibleBadges = badges.slice(0, 3);
  const isFlagged = Boolean(flags.ob || flags.os);

  const isDragSrc = dragState?.src === cardId;
  const isDragOver = dragState?.over === cardId;

  function openCard() {
    onOpen(cardId);
  }

  function handleDragStart(event) {
    event.stopPropagation();
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', cardId);

    // Use the card header as the drag image. Using the whole card captures the
    // canvas and Chrome paints it as a large black rectangle; using the header
    // keeps the preview small, visible and attached to the cursor.
    if (typeof event.dataTransfer.setDragImage === 'function') {
      const dragImage = event.currentTarget.querySelector('.cell-head')
        || event.currentTarget.querySelector('.cell-sym')
        || event.currentTarget;
      event.dataTransfer.setDragImage(dragImage, 12, 10);
    }

    onDragStart(cardId);
  }

  function handleDragEnd() {
    onDragEnd();
  }

  return (
    <div
      className={`coin-cell${isFlagged ? ' flagged' : ''}${isDragSrc ? ' is-dragging' : ''}${isDragOver ? ' drag-over' : ''}`}
      data-symbol={sym}
      data-card-id={cardId}
      role="button"
      tabIndex={0}
      aria-label={`${sym.replace('USDT', '')} ${timeframe} chart`}
      draggable
      onClick={openCard}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openCard(); }
      }}
      onDragStart={handleDragStart}
      onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; onDragOver(cardId); }}
      onDragLeave={() => onDragLeave(cardId)}
      onDrop={(event) => { event.preventDefault(); onDrop(cardId); }}
      onDragEnd={handleDragEnd}
    >
      <div className="cell-head">
        <span className="cell-sym">
          {sym.replace('USDT', '')}<small>USDT</small>
          <select
            className="cell-tf"
            value={timeframe}
            title="Chart timeframe"
            aria-label={`${sym.replace('USDT', '')} timeframe`}
            draggable={false}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            onChange={(event) => onTimeframeChange(cardId, event.target.value)}
          >
            {timeframeOptions.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </span>
        <span className={`cell-chg ${pct == null ? '' : pct >= 0 ? 'text-bull' : 'text-bear'}`}>
          {pct == null ? '—' : `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`}
        </span>
      </div>

      <div className="cell-price-row">
        <span className="cell-price mono">{formatPrice(price)}</span>
        <span className={`cell-rsi-tag ${rsiClass}`}>RSI {rsi == null ? '—' : Math.round(rsi)}</span>
      </div>

      <canvas ref={canvasRef} data-symbol={sym} data-card-id={cardId} />

      <div className="cell-flags">
        {visibleBadges.map((badge) => (
          <span key={badge.label} className={`badge ${badge.cls}`}>{badge.label}</span>
        ))}
      </div>

      <div className="cell-actions" aria-label={`${sym.replace('USDT', '')} actions`} onDragStart={(event) => event.stopPropagation()}>
        <button
          type="button"
          className={`cell-action watchlist${starred ? ' active' : ''}`}
          title={starred ? 'Remove from watchlist' : 'Add to watchlist'}
          aria-label={starred ? 'Remove from watchlist' : 'Add to watchlist'}
          aria-pressed={starred}
          onClick={(event) => { event.stopPropagation(); onToggleWatchlist(sym); }}
        >
          <i className={starred ? 'fa-solid fa-star' : 'fa-regular fa-star'} />
        </button>
        <button
          type="button"
          className="cell-action terminal"
          title="Open in terminal"
          aria-label="Open in terminal"
          onClick={(event) => { event.stopPropagation(); onOpenTerminal(sym); }}
        >
          <i className="fa-solid fa-arrow-up-right-from-square" />
        </button>
        <button
          type="button"
          className="cell-action remove"
          title="Remove card"
          aria-label="Remove card"
          onClick={(event) => { event.stopPropagation(); onRemove(cardId); }}
        >
          <i className="fa-solid fa-xmark" />
        </button>
        <button
          type="button"
          className="cell-action info"
          title="View details"
          aria-label="View details"
          onClick={(event) => { event.stopPropagation(); onOpen(cardId); }}
        >
          <i className="fa-solid fa-circle-info" />
        </button>
      </div>
    </div>
  );
}
