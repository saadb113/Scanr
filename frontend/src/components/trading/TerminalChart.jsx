import { useEffect, useRef, useState } from 'react';
import {
  createChart, CandlestickSeries, HistogramSeries, LineSeries,
  ColorType, CrosshairMode, LineStyle,
} from 'lightweight-charts';
import { fetchBinanceKlines, fetchBinanceSpotKlines, fetchBybitKlines } from '../../utils/bybit';

const TF_OPTIONS = [
  { label: '1m', binance: '1m', bybit: '1' },
  { label: '5m', binance: '5m', bybit: '5' },
  { label: '15m', binance: '15m', bybit: '15' },
  { label: '1h', binance: '1h', bybit: '60' },
  { label: '4h', binance: '4h', bybit: '240' },
  { label: '1d', binance: '1d', bybit: 'D' },
];

const fmt2 = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '—';
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};
const fmtSigned = (value) => {
  const n = Number(value) || 0;
  return `${n >= 0 ? '+' : '-'}$${Math.abs(n).toFixed(2)}`;
};

function normaliseBinance(rows) {
  return (rows || [])
    .map((row) => ({
      time: Math.floor(Number(row[0]) / 1000),
      open: Number(row[1]),
      high: Number(row[2]),
      low: Number(row[3]),
      close: Number(row[4]),
      volume: Number(row[5]),
    }))
    .filter((candle) => candle.time > 0 && Number.isFinite(candle.close));
}

function dedupeCandles(candles) {
  const out = [];
  for (const candle of [...candles].sort((a, b) => a.time - b.time)) {
    if (!out.length || out[out.length - 1].time !== candle.time) out.push(candle);
    else out[out.length - 1] = candle;
  }
  return out;
}

function calcEma(candles, period) {
  if (candles.length < period) return [];
  const k = 2 / (period + 1);
  let ema = null;
  const out = [];
  for (let i = 0; i < candles.length; i += 1) {
    if (ema == null) {
      if (i >= period - 1) {
        const seed = candles.slice(i - period + 1, i + 1);
        ema = seed.reduce((sum, candle) => sum + candle.close, 0) / period;
        out.push({ time: candles[i].time, value: ema });
      }
    } else {
      ema = candles[i].close * k + ema * (1 - k);
      out.push({ time: candles[i].time, value: ema });
    }
  }
  return out;
}

export default function TerminalChart({
  symbol,
  exchange = 'bybit',
  category = 'linear',
  testnet = false,
  position = null,
}) {
  const containerRef = useRef(null);
  const chartRef = useRef(null);
  const candlesRef = useRef(null);
  const volumeRef = useRef(null);
  const ema20Ref = useRef(null);
  const ema50Ref = useRef(null);
  const priceLinesRef = useRef([]);
  const fittedRef = useRef(false);

  const [timeframe, setTimeframe] = useState('5m');
  const [loading, setLoading] = useState(true);
  const [chartError, setChartError] = useState('');

  const venue = exchange === 'binance'
    ? (testnet ? 'Binance Demo' : 'Binance')
    : (testnet ? 'Bybit Demo' : 'Bybit');

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return undefined;

    const chart = createChart(element, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: '#070708' },
        textColor: '#8a94a6',
        fontFamily: 'IBM Plex Mono, monospace',
        fontSize: 10,
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: 'rgba(255,255,255,0.035)' },
        horzLines: { color: 'rgba(255,255,255,0.035)' },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: 'rgba(160,175,200,0.28)', width: 1, style: LineStyle.Dashed },
        horzLine: { color: 'rgba(160,175,200,0.28)', width: 1, style: LineStyle.Dashed },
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
      priceLineColor: '#8a94a6',
      priceLineStyle: LineStyle.Dotted,
      priceLineVisible: true,
      lastValueVisible: true,
    });

    volumeRef.current = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: 'volume',
      lastValueVisible: false,
      priceLineVisible: false,
      crosshairMarkerVisible: false,
    });
    volumeRef.current.priceScale().applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });

    ema20Ref.current = chart.addSeries(LineSeries, {
      color: '#63e6ff',
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
    });
    ema50Ref.current = chart.addSeries(LineSeries, {
      color: '#a855f7',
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
      ema20Ref.current = null;
      ema50Ref.current = null;
      priceLinesRef.current = [];
      fittedRef.current = false;
    };
  }, []);

  useEffect(() => {
    fittedRef.current = false;
    setLoading(true);
    setChartError('');
  }, [symbol, exchange, category, testnet, timeframe]);

  useEffect(() => {
    if (!symbol) return undefined;
    let cancelled = false;
    const tf = TF_OPTIONS.find((option) => option.label === timeframe) || TF_OPTIONS[1];

    const load = async () => {
      try {
        let rows;
        if (exchange === 'binance') {
          if (category === 'spot') {
            try {
              rows = normaliseBinance(await fetchBinanceSpotKlines(symbol, tf.binance, 300, Boolean(testnet)));
            } catch {
              // Demo Spot can be blocked by CORS; futures prices are the same market.
              rows = normaliseBinance(await fetchBinanceKlines(symbol, tf.binance, 300, Boolean(testnet)));
            }
          } else {
            rows = normaliseBinance(await fetchBinanceKlines(symbol, tf.binance, 300, Boolean(testnet)));
          }
        } else {
          rows = await fetchBybitKlines(symbol, tf.bybit, 300, Boolean(testnet));
        }
        if (cancelled || !candlesRef.current) return;
        const candles = dedupeCandles(rows || []);
        candlesRef.current.setData(candles);
        volumeRef.current?.setData(candles.map((candle) => ({
          time: candle.time,
          value: Number(candle.volume) || 0,
          color: candle.close >= candle.open ? 'rgba(34,197,133,0.32)' : 'rgba(244,73,95,0.32)',
        })));
        ema20Ref.current?.setData(calcEma(candles, 20));
        ema50Ref.current?.setData(calcEma(candles, 50));
        if (!fittedRef.current && candles.length) {
          fittedRef.current = true;
          chartRef.current?.timeScale().fitContent();
        }
        setLoading(false);
        setChartError('');
      } catch (error) {
        if (!cancelled) {
          setLoading(false);
          setChartError(error.message || 'Chart unavailable');
        }
      }
    };

    load();
    const timer = setInterval(load, 10000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [symbol, exchange, category, testnet, timeframe]);

  useEffect(() => {
    const series = candlesRef.current;
    if (!series) return;
    for (const line of priceLinesRef.current) {
      try { series.removePriceLine(line); } catch { /* already removed */ }
    }
    priceLinesRef.current = [];

    const entry = Number(position?.avgPrice ?? position?.entryPrice) || 0;
    const sl = Number(position?.stopLoss ?? position?.sl) || 0;
    const tp = Number(position?.takeProfit ?? position?.tp) || 0;
    const addLine = (price, color, title, style) => {
      if (!(price > 0)) return;
      priceLinesRef.current.push(series.createPriceLine({
        price,
        color,
        lineWidth: 1,
        lineStyle: style,
        axisLabelVisible: false,
        title,
      }));
    };
    addLine(entry, '#a855f7', 'ENTRY', LineStyle.Solid);
    addLine(sl, '#f4495f', 'SL', LineStyle.Dashed);
    addLine(tp, '#22c585', 'TP', LineStyle.Dashed);
  }, [
    position?.avgPrice, position?.entryPrice,
    position?.stopLoss, position?.sl,
    position?.takeProfit, position?.tp,
  ]);

  const entry = Number(position?.avgPrice ?? position?.entryPrice) || 0;
  const sl = Number(position?.stopLoss ?? position?.sl) || 0;
  const tp = Number(position?.takeProfit ?? position?.tp) || 0;
  const pnl = Number(position?.unrealisedPnl) || 0;
  const size = Number(position?.size) || 0;
  const leverage = Number(position?.leverage) || 1;
  const margin = Number(position?.positionIM) || (entry * size / leverage) || 0;
  const roe = margin > 0 ? (pnl / margin) * 100 : null;
  const isLong = /buy|long/i.test(String(position?.side || ''));

  return (
    <div className="term-chart">
      <div className="term-chart-toolbar">
        <div className="term-chart-tfs" role="group" aria-label="Chart timeframe">
          {TF_OPTIONS.map((option) => (
            <button
              key={option.label}
              type="button"
              className={timeframe === option.label ? 'active' : ''}
              onClick={() => setTimeframe(option.label)}
            >
              {option.label}
            </button>
          ))}
        </div>
        <div className="term-chart-legend">
          <span className="ema20">EMA 20</span>
          <span className="ema50">EMA 50</span>
          <span className="term-chart-venue">{venue} · {timeframe}</span>
          <button
            type="button"
            className="term-chart-reset"
            title="Reset zoom"
            onClick={() => chartRef.current?.timeScale().fitContent()}
          >
            <i className="fa-solid fa-expand" />
          </button>
        </div>
      </div>

      <div className="term-chart-stage">
        <div ref={containerRef} className="term-chart-canvas" />
        {position && (
          <div className="term-chart-position">
            <div className="term-chart-position-top">
              <span className={`term-chart-side ${isLong ? 'long' : 'short'}`}>
                {isLong ? 'LONG' : 'SHORT'} · {leverage}×
              </span>
              <strong>{symbol}</strong>
              <span className={`term-chart-pos-pnl ${pnl >= 0 ? 'up' : 'down'}`}>
                {fmtSigned(pnl)}
                {roe != null && <small>{roe >= 0 ? '+' : ''}{roe.toFixed(2)}%</small>}
              </span>
            </div>
            <div className="term-chart-levels">
              <span className="entry">Entry <b>{fmt2(entry)}</b></span>
              {sl > 0 && <span className="sl">SL <b>{fmt2(sl)}</b></span>}
              {tp > 0 && <span className="tp">TP <b>{fmt2(tp)}</b></span>}
            </div>
          </div>
        )}
        {loading && <div className="term-chart-status">Loading chart…</div>}
        {chartError && !loading && <div className="term-chart-error">{chartError}</div>}
      </div>
    </div>
  );
}
