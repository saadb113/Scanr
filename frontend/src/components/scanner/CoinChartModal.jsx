import { useEffect, useRef, useState } from 'react';
import {
  createChart, CandlestickSeries, HistogramSeries,
  ColorType, CrosshairMode, LineStyle,
} from 'lightweight-charts';
import CoinIcon from '../CoinIcon';
import { sanitizeChartCandles, chartBias, pricePrecision } from './scannerLogic';

const MAX_CANDLES = 200;
const TF_SECONDS = { '1m': 60, '3m': 180, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '2h': 7200, '4h': 14400, '1d': 86400, '1w': 604800 };
const CHART_FONT = '"Geist Mono", ui-monospace, SFMono-Regular, Consolas, monospace';
const CHART_THEMES = {
  dark: {
    background: '#000000', textColor: '#8a94a6', grid: 'rgba(255,255,255,0.045)',
    crosshair: 'rgba(160,175,200,0.32)', crosshairLabel: '#14171f', border: '#14171f',
    up: '#22c585', down: '#f4495f', volUp: 'rgba(34,197,133,0.34)', volDown: 'rgba(244,73,95,0.34)',
  },
  light: {
    background: '#ffffff', textColor: '#5f5a76', grid: 'rgba(15, 23, 42, 0.07)',
    crosshair: 'rgba(15, 23, 42, 0.40)', crosshairLabel: '#1b1f2a', border: '#dde3ec',
    up: '#0b8a55', down: '#d93b57', volUp: 'rgba(11,138,85,0.28)', volDown: 'rgba(217,59,87,0.24)',
  },
};
const currentThemeName = () => (document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark');
function applyChartTheme(chart, theme) {
  chart.applyOptions({
    layout: { background: { type: ColorType.Solid, color: theme.background }, textColor: theme.textColor },
    grid: { vertLines: { color: theme.grid }, horzLines: { color: theme.grid } },
    crosshair: {
      vertLine: { color: theme.crosshair, labelBackgroundColor: theme.crosshairLabel },
      horzLine: { color: theme.crosshair, labelBackgroundColor: theme.crosshairLabel },
    },
    rightPriceScale: { borderColor: theme.border },
    timeScale: { borderColor: theme.border },
  });
}

function buildChartData(data, timeframe, theme = CHART_THEMES.dark) {
  const ohlc = data?.ohlcFull || data?.ohlc || [];
  if (ohlc.length < 2) return null;
  const volumes = data?.volumeFull || data?.volume || [];
  const times = data?.timesFull || data?.times || [];
  const count = Math.min(MAX_CANDLES, ohlc.length);
  const start = ohlc.length - count;
  const step = TF_SECONDS[timeframe] || 900;
  const now = Math.floor(Date.now() / 1000);

  const rawCandles = ohlc.slice(start).map((candle, index) => {
    const absoluteIndex = start + index;
    const time = Number.isFinite(times[absoluteIndex])
      ? times[absoluteIndex]
      : now - (count - index) * step;
    return {
      time,
      open: Number(candle[0]),
      high: Number(candle[1]),
      low: Number(candle[2]),
      close: Number(candle[3]),
      _volume: Number(volumes[absoluteIndex]) || 0,
    };
  });
  // Sort/dedupe/drop NaN before setData: duplicate or non-ascending times
  // make lightweight-charts throw. [SCAN-10]
  const volumeByTime = new Map(rawCandles.map((c) => [c.time, c._volume]));
  const candles = sanitizeChartCandles(rawCandles);
  if (candles.length < 2) return null;
  const volume = candles.map((candle) => ({
    time: candle.time,
    value: volumeByTime.get(candle.time) || 0,
    color: candle.close >= candle.open ? theme.volUp : theme.volDown,
  }));

  return { candles, volume };
}

export default function CoinChartModal({ sym, data, timeframe, timeframeOptions = [], instrument = null, onTimeframeChange, onClose }) {
  const isForex = instrument?.assetClass === 'forex';
  const containerRef = useRef(null);
  const chartRef = useRef(null);
  const candlesRef = useRef(null);
  const volumeRef = useRef(null);
  const fittedRef = useRef(false);
  const closeRef = useRef(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);
  const [chartThemeName, setChartThemeName] = useState(currentThemeName);
  const themeNameRef = useRef(chartThemeName);
  useEffect(() => {
    themeNameRef.current = chartThemeName;
    const observer = new MutationObserver(() => setChartThemeName(currentThemeName()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, [chartThemeName]);

  const base = isForex ? (instrument?.displaySymbol || sym.replace('_', '/')) : sym.replace(/USDT$/, '');
  // Defined bias (close vs SMA20), neutral without enough data. [SCAN-10]
  const closes = (data?.ohlcFull || data?.ohlc || []).map((c) => Number(c[3]));
  const biasInfo = chartBias(closes);
  const bias = biasInfo.label;
  const lastClose = data?.price ?? closes.at(-1);

  // Modal behaviour: close on Escape, lock background scroll, move focus into the
  // dialog and put it back on the card that opened the dialog when it closes.
  useEffect(() => {
    const previousFocus = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); onCloseRef.current?.(); }
    };
    document.addEventListener('keydown', onKey);
    const focusTimer = window.setTimeout(() => closeRef.current?.focus(), 0);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
      try { previousFocus?.focus?.(); } catch (_) { /* previous target may be gone */ }
    };
  }, []);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return undefined;

    const initialTheme = CHART_THEMES[themeNameRef.current];
    const chart = createChart(element, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: initialTheme.background },
        textColor: initialTheme.textColor,
        fontFamily: CHART_FONT,
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: initialTheme.grid },
        horzLines: { color: initialTheme.grid },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: initialTheme.crosshair, width: 1, style: LineStyle.Dashed, labelBackgroundColor: initialTheme.crosshairLabel },
        horzLine: { color: initialTheme.crosshair, width: 1, style: LineStyle.Dashed, labelBackgroundColor: initialTheme.crosshairLabel },
      },
      rightPriceScale: { borderColor: initialTheme.border, scaleMargins: { top: 0.08, bottom: 0.24 } },
      timeScale: { borderColor: initialTheme.border, timeVisible: true, secondsVisible: false, rightOffset: 5 },
    });

    candlesRef.current = chart.addSeries(CandlestickSeries, {
      priceFormat: { type: 'price', precision: 5, minMove: 0.00001 },
      upColor: initialTheme.up,
      downColor: initialTheme.down,
      borderUpColor: initialTheme.up,
      borderDownColor: initialTheme.down,
      wickUpColor: initialTheme.up,
      wickDownColor: initialTheme.down,
    });

    volumeRef.current = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: 'volume',
      lastValueVisible: false,
      priceLineVisible: false,
      crosshairMarkerVisible: false,
    });
    volumeRef.current.priceScale().applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });

    chartRef.current = chart;
    return () => {
      chart.remove();
      chartRef.current = null;
      candlesRef.current = null;
      volumeRef.current = null;
      fittedRef.current = false;
    };
  }, []);

  // Re-theme the chart live if the page switches between dark and light while the modal is open.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const theme = CHART_THEMES[chartThemeName] || CHART_THEMES.dark;
    applyChartTheme(chart, theme);
    candlesRef.current?.applyOptions({
      upColor: theme.up, downColor: theme.down,
      borderUpColor: theme.up, borderDownColor: theme.down,
      wickUpColor: theme.up, wickDownColor: theme.down,
    });
  }, [chartThemeName]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !candlesRef.current) return;
    const chartData = buildChartData(data, timeframe, CHART_THEMES[chartThemeName] || CHART_THEMES.dark);
    if (!chartData) {
      candlesRef.current.setData([]);
      volumeRef.current?.setData([]);
      return;
    }

    const dp = pricePrecision(lastClose, instrument);
    candlesRef.current.applyOptions({ priceFormat: { type: 'price', precision: dp, minMove: 10 ** -dp } });
    candlesRef.current.setData(chartData.candles);
    volumeRef.current?.setData(chartData.volume);
    if (!fittedRef.current) {
      fittedRef.current = true;
      chart.timeScale().fitContent();
    }
  }, [data, timeframe, chartThemeName]);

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
          {isForex ? (
            <span className="cell-fx-mark" aria-hidden="true" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 20, height: 20, borderRadius: 6, background: 'rgba(43,182,115,.18)', color: '#22c585', fontSize: 9, fontWeight: 800 }}>FX</span>
          ) : <CoinIcon symbol={sym} size={20} />}
            <span className="sym">{isForex ? base : `${base}/USDT`}</span>
            <span className={`badge ${biasInfo.tone === 'bull' ? 'badge-bull' : biasInfo.tone === 'bear' ? 'badge-bear' : ''}`}>{bias}</span>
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
            <button type="button" className="btn btn-primary btn-sm coin-chart-open" onClick={openTerminal} title="Open in Terminal" aria-label="Open in Terminal">
              <i className="fa-solid fa-arrow-up-right-from-square" aria-hidden="true" />
            </button>
            <button ref={closeRef} type="button" className="coin-chart-close" onClick={onClose} aria-label="Close chart">
              <i className="fa-solid fa-xmark" aria-hidden="true" />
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

