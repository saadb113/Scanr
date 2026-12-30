import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import CoinIcon from '../CoinIcon';
import { drawCell, drawPlaceholder } from './cellCanvas';
import { SCAN_CANDLE_STEPS, clampCandles } from './zoom';
import { formatScannerPrice } from './scannerLogic';

function formatPrice(value, isForex = false, symbol = '', instrument = null) {
  return formatScannerPrice(value, { isForex, symbol, instrument });
}

// Scanner grid card — design-v2 `.coin-cell`: symbol/timeframe, change,
// price, price + volume canvas, and hover actions. No indicator UI.
export default function CoinCell({
  cardId, sym, timeframe, timeframeOptions, data, liveQuote, colors, priceType, resizeTick, starred, candles, calendarEvent, instrument = null,
  onOpen, onToggleWatchlist, onTimeframeChange, onRemove, onOpenTerminal, onZoom,
  onDragStart, onDragOver, onDragLeave, onDrop, onDragEnd, dragState, dragDisabled = false, quoteStale = false,
}) {
  const navigate = useNavigate();
  const isForex = instrument?.assetClass === 'forex';
  const fxBase = instrument?.base || String(sym).split('_')[0] || sym;
  const fxQuote = instrument?.quote || String(sym).split('_')[1] || '';
  const displayName = instrument?.displaySymbol || (isForex ? `${fxBase}/${fxQuote}` : sym.replace(/USDT$/, ''));
  const canvasRef = useRef(null);
  const visibleCandles = clampCandles(candles);
  const atZoomIn = visibleCandles <= SCAN_CANDLE_STEPS[0];
  const atZoomOut = visibleCandles >= SCAN_CANDLE_STEPS[SCAN_CANDLE_STEPS.length - 1];

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const draw = () => {
      if (data) drawCell(canvas, data, colors, priceType, visibleCandles);
      else drawPlaceholder(canvas);
    };
    draw();
    // Container/grid resize and DPR changes redraw, not just window resize.
    let observer = null;
    if (typeof ResizeObserver !== 'undefined' && canvas.parentElement) {
      observer = new ResizeObserver(draw);
      observer.observe(canvas.parentElement);
    }
    const mq = window.matchMedia?.(`(resolution: ${window.devicePixelRatio}dppx)`);
    mq?.addEventListener?.('change', draw);
    return () => { observer?.disconnect(); mq?.removeEventListener?.('change', draw); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, colors, priceType, resizeTick, visibleCandles]);

  const closes = data?.ohlc?.map((candle) => candle[3]) || [];
  const price = liveQuote?.price ?? data?.price ?? closes[closes.length - 1] ?? null;
  // One labelled definition per venue, no previous-candle fallback:
  // crypto = rolling 24h (Binance ticker / 24h-old candle), forex =
  // session change vs previous close. [SCAN-03]
  const pct = isForex
    ? (Number.isFinite(liveQuote?.sessionChangePct) ? liveQuote.sessionChangePct
      : Number.isFinite(data?.sessionChangePct) ? data.sessionChangePct : null)
    : (Number.isFinite(liveQuote?.change24h) ? liveQuote.change24h
      : Number.isFinite(data?.change24h) ? data.change24h : null);
  const pctLabel = isForex ? 'session' : '24h';
  const stale = quoteStale || liveQuote?.stale;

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
      className={`coin-cell${isDragSrc ? ' is-dragging' : ''}${isDragOver ? ' drag-over' : ''}`}
      data-symbol={sym}
      data-card-id={cardId}
      aria-label={`${displayName} ${timeframe} chart`}
      draggable={!dragDisabled}
      title={dragDisabled ? 'Drag reorder is available in Default (manual) sort' : undefined}
      onClick={openCard}
      onDragStart={handleDragStart}
      onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; onDragOver(cardId); }}
      onDragLeave={() => onDragLeave(cardId)}
      onDrop={(event) => { event.preventDefault(); onDrop(cardId); }}
      onDragEnd={handleDragEnd}
    >
      <div className="cell-head">
        <span className="cell-sym">
          {isForex ? (
            <span className="cell-fx-mark" aria-hidden="true" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 17, height: 17, borderRadius: 5, background: 'rgba(43,182,115,.18)', color: 'var(--bull-500, #22c585)', fontSize: 9, fontWeight: 800 }}>
              FX
            </span>
          ) : <CoinIcon symbol={sym} size={17} />}
          {isForex ? (
            <span>{fxBase}<small>/{fxQuote}</small></span>
          ) : (
            <span>{sym.replace(/USDT$/, '')}<small>USDT</small></span>
          )}
          <select
            className="cell-tf"
            value={timeframe}
            title="Chart timeframe"
            aria-label={`${displayName} timeframe`}
            draggable={false}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            onChange={(event) => onTimeframeChange(cardId, event.target.value)}
          >
            {timeframeOptions.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
          {calendarEvent && (
            <button
              type="button"
              className={`cell-econ-badge impact-${calendarEvent.impact}`}
              title={`Next event · ${String(calendarEvent.impact || '').toUpperCase()} impact · ${calendarEvent.title} · ${new Date(calendarEvent.startsAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}${calendarEvent.higherImpactLater ? ` · Higher impact later: ${calendarEvent.higherImpactLater.title}` : ''}`}
              aria-label={`Economic calendar event: ${calendarEvent.title}`}
              onClick={(event) => {
                event.stopPropagation();
                const d = new Date(calendarEvent.startsAt);
                const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                navigate(`/economic-calendar?date=${key}`);
              }}
            >
              <i className="fa-regular fa-calendar-days" />
            </button>
          )}
        </span>
        <span
          className={`cell-chg ${pct == null ? '' : pct >= 0 ? 'text-bull' : 'text-bear'}`}
          title={isForex ? 'Session change vs previous close' : 'Rolling 24h change'}
        >
          {pct == null ? '—' : `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`}
          <small style={{ opacity: 0.65, marginLeft: 3 }}>{pctLabel}</small>
        </span>
      </div>

      <div className="cell-price-row">
        <span className="cell-price mono">{formatPrice(price, isForex, sym, instrument)}</span>
        {stale && <span className="tiny" style={{ color: 'var(--warn-500, #f59e0b)', marginLeft: 6 }} title="Quote may be stale">stale</span>}
        {isForex && liveQuote?.spreadEstimated && Number.isFinite(liveQuote?.spreadPips) && (
          <span className="tiny dim" style={{ marginLeft: 6 }} title="Estimated spread (free feed has no bid/ask)">spread ~{liveQuote.spreadPips}p est.</span>
        )}
      </div>

      <canvas ref={canvasRef} data-symbol={sym} data-card-id={cardId} />

      <div className="cell-actions" aria-label={`${displayName} actions`} onDragStart={(event) => event.stopPropagation()}>
        <button
          type="button"
          className="cell-action zoom"
          title={`Zoom out · ${visibleCandles} candles`}
          aria-label="Zoom chart out"
          disabled={atZoomOut}
          onClick={(event) => { event.stopPropagation(); onZoom(cardId, 1); }}
        >
          <i className="fa-solid fa-magnifying-glass-minus" />
        </button>
        <button
          type="button"
          className="cell-action zoom"
          title={`Zoom in · ${visibleCandles} candles`}
          aria-label="Zoom chart in"
          disabled={atZoomIn}
          onClick={(event) => { event.stopPropagation(); onZoom(cardId, -1); }}
        >
          <i className="fa-solid fa-magnifying-glass-plus" />
        </button>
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
