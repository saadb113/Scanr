import { useEffect, useRef } from 'react';
import { drawCell, drawPlaceholder } from './cellCanvas';

// Grid-mode coin tile — canvas mini chart + watchlist star + drag handle.
// Ported from makeCell()/drawCell() in public/js/app.js.
export default function CoinCell({
  cardId, sym, timeframe, timeframeOptions, data, cellSize, colors, visibility, priceType, tfLabel, starred, resizeTick,
  onOpen, onToggleWatchlist, onTimeframeChange, onRemove,
  onDragStart, onDragOver, onDragLeave, onDrop, onDragEnd,
  dragState,
}) {
  const canvasRef = useRef(null);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    if (data) drawCell(c, data, sym, { cellSize, colors, visibility, priceType, tfLabel });
    else drawPlaceholder(c, sym, cellSize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, cellSize, colors, visibility, priceType, tfLabel, resizeTick]);

  const isDragSrc = dragState?.src === cardId;
  const isDragOver = dragState?.over === cardId;
  const stop = (e) => { e.stopPropagation(); };

  return (
    <div
      className={`cell${isDragSrc ? ' is-dragging' : ''}${isDragOver ? ' drag-over' : ''}${starred ? ' in-watchlist' : ''}`}
      data-symbol={sym}
      data-card-id={cardId}
      draggable
      onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', cardId); onDragStart(cardId); }}
      onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; onDragOver(cardId); }}
      onDragLeave={() => onDragLeave(cardId)}
      onDrop={(e) => { e.preventDefault(); onDrop(cardId); }}
      onDragEnd={onDragEnd}
      onClick={(e) => {
        if (!e.target.closest('.drag-handle') && !e.target.closest('.wl-star') && !e.target.closest('.scanner-card-footer')) {
          onOpen(cardId);
        }
      }}
    >
      <div className="drag-handle">
        <svg width="11" height="11" viewBox="0 0 12 12" fill="currentColor">
          <circle cx="3.5" cy="2" r="1.1" /><circle cx="8.5" cy="2" r="1.1" />
          <circle cx="3.5" cy="6" r="1.1" /><circle cx="8.5" cy="6" r="1.1" />
          <circle cx="3.5" cy="10" r="1.1" /><circle cx="8.5" cy="10" r="1.1" />
        </svg>
      </div>
      <canvas ref={canvasRef} data-symbol={sym} />
      <button
        type="button"
        className={`wl-star${starred ? ' starred' : ''}`}
        title={starred ? 'Remove from Watchlist' : 'Add to Watchlist'}
        onClick={(e) => { stop(e); onToggleWatchlist(sym); }}
      >★</button>
      <div className="scanner-card-footer" onClick={stop} onMouseDown={stop}>
        <select
          className="scanner-card-tf"
          value={timeframe}
          title="Timeframe for this card"
          draggable={false}
          onChange={(e) => onTimeframeChange(cardId, e.target.value)}
          onMouseDown={stop}
          onClick={stop}
          onDragStart={(e) => { e.preventDefault(); e.stopPropagation(); }}
        >
          {timeframeOptions.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
        </select>
        <button
          type="button"
          className="scanner-card-remove"
          title="Remove card"
          aria-label={`Remove ${sym} ${tfLabel} card`}
          onClick={(e) => { stop(e); onRemove(cardId); }}
        >
          ×
        </button>
      </div>
    </div>
  );
}
