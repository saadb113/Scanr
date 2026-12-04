import { useEffect, useRef } from 'react';
import {
  createChart, CandlestickSeries, HistogramSeries, LineSeries,
  ColorType, CrosshairMode, LineStyle,
} from 'lightweight-charts';

const MAX_CANDLES = 200;
const TF_SECONDS = { '1m': 60, '3m': 180, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '2h': 7200, '4h': 14400, '1d': 86400, '1w': 604800 };

function emaData(candles, period) {
  if (!candles.length) return [];
  const k = 2 / (period + 1);
  let value = candles[0].close;
  return candles.map((candle, index) => {
    value = index === 0 ? candle.close : candle.close * k + value * (1 - k);
    return { time: candle.time, value };
  });
}

function buildChartData(data, timeframe) {
  const ohlc = data?.ohlcFull || data?.ohlc || [];
  if (ohlc.length < 2) return null;
  const volumes = data?.volumeFull || data?.volume || [];
  const times = data?.timesFull || data?.times || [];
  const count = Math.min(MAX_CANDLES, ohlc.length);
  const start = ohlc.length - count;
  const step = TF_SECONDS[timeframe] || 900;
  const now = Math.floor(Date.now() / 1000);

  const candles = ohlc.slice(start).map((candle, index) => {
    const absoluteIndex = start + index;
    const time = Number.isFinite(times[absoluteIndex])
      ? times[absoluteIndex]
      : now - (count - index) * step;
    return {
      time,
      open: candle[0],
      high: candle[1],
      low: candle[2],
      close: candle[3],
    };
  });

  const volume = candles.map((candle, index) => {
    const absoluteIndex = start + index;
    const value = Number(volumes[absoluteIndex]) || 0;
    return {
      time: candle.time,
      value,
      color: candle.close >= candle.open ? 'rgba(34,197,133,0.34)' : 'rgba(244,73,95,0.34)',
    };
  });

  return { candles, volume, ema9: emaData(candles, 9), ema21: emaData(candles, 21) };
}

export default function CoinChartModal({ sym, data, timeframe, timeframeOptions = [], onTimeframeChange, onClose }) {
  const containerRef = useRef(null);
  const chartRef = useRef(null);
  const candlesRef = useRef(null);
  const volumeRef = useRef(null);
  const ema9Ref = useRef(null);
  const ema21Ref = useRef(null);
  const fittedRef = useRef(false);

  const base = sym.replace('USDT', '');
  const firstClose = data?.ohlcFull?.[0]?.[3] ?? data?.ohlc?.[0]?.[3];
  const lastClose = data?.price ?? data?.ohlcFull?.at(-1)?.[3] ?? data?.ohlc?.at(-1)?.[3];
  const bullish = lastClose != null && firstClose != null ? lastClose >= firstClose : true;
  const bias = bullish ? 'Bullish bias' : 'Bearish bias';

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return undefined;

    const chart = createChart(element, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: '#000000' },
        textColor: '#8a94a6',
        fontFamily: 'JetBrains Mono, monospace',
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: 'rgba(255,255,255,0.045)' },
        horzLines: { color: 'rgba(255,255,255,0.045)' },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: 'rgba(160,175,200,0.32)', width: 1, style: LineStyle.Dashed, labelBackgroundColor: '#1b2432' },
        horzLine: { color: 'rgba(160,175,200,0.32)', width: 1, style: LineStyle.Dashed, labelBackgroundColor: '#1b2432' },
      },
      rightPriceScale: { borderColor: '#1b2230', scaleMargins: { top: 0.08, bottom: 0.24 } },
      timeScale: { borderColor: '#1b2230', timeVisible: true, secondsVisible: false, rightOffset: 5 },
    });

    candlesRef.current = chart.addSeries(CandlestickSeries, {
      upColor: '#22c585',
      downColor: '#f4495f',
      borderUpColor: '#22c585',
      borderDownColor: '#f4495f',
      wickUpColor: '#22c585',
      wickDownColor: '#f4495f',
    });

    volumeRef.current = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: 'volume',
      lastValueVisible: false,
      priceLineVisible: false,
      crosshairMarkerVisible: false,
    });
    volumeRef.current.priceScale().applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });

    ema9Ref.current = chart.addSeries(LineSeries, {
      color: '#f6ad55',
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
    });
    ema21Ref.current = chart.addSeries(LineSeries, {
      color: '#a78bfa',
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
    });

    chartRef.current = chart;
    return () => {
      chart.remove();
      chartRef.current = null;
      candlesRef.current = null;
      volumeRef.current = null;
      ema9Ref.current = null;
      ema21Ref.current = null;
      fittedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !candlesRef.current) return;
    const chartData = buildChartData(data, timeframe);
    if (!chartData) {
      candlesRef.current.setData([]);
      volumeRef.current?.setData([]);
      ema9Ref.current?.setData([]);
      ema21Ref.current?.setData([]);
      return;
    }

    candlesRef.current.setData(chartData.candles);
    volumeRef.current?.setData(chartData.volume);
    ema9Ref.current?.setData(chartData.ema9);
    ema21Ref.current?.setData(chartData.ema21);
    if (!fittedRef.current) {
      fittedRef.current = true;
      chart.timeScale().fitContent();
    }
  }, [data, timeframe]);

  function openTerminal(event) {
    event.preventDefault();
    window.open(`/terminal?symbol=${encodeURIComponent(sym)}`, '_blank', 'noopener,noreferrer');
  }

  return (
    <div
      className="modal-scrim"
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div className="coin-chart-modal" role="dialog" aria-modal="true" aria-label={`${base} chart`}>
        <div className="coin-chart-head">
          <div className="coin-chart-title">
            <span className="sym">{base}/USDT</span>
            <span className={`badge ${bullish ? 'badge-bull' : 'badge-bear'}`}>{bias}</span>
          </div>
          <div className="coin-chart-actions">
            <select
              className="select coin-chart-tf"
              value={timeframe}
              aria-label="Chart timeframe"
              onChange={(event) => onTimeframeChange?.(event.target.value)}
            >
              {timeframeOptions.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
            <button type="button" className="btn btn-secondary btn-sm" onClick={openTerminal}>
              <i className="fa-solid fa-arrow-up-right-from-square" /> Open in Terminal
            </button>
            <button type="button" className="modal-close" onClick={onClose} aria-label="Close chart">
              <i className="fa-solid fa-xmark" />
            </button>
          </div>
        </div>
        <div className="coin-chart-window" ref={containerRef}>
          {!data && <div className="coin-chart-empty">Loading chart…</div>}
        </div>
      </div>
    </div>
  );
}
