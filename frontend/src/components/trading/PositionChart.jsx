import { useEffect, useRef, useState } from 'react';
import {
  createChart, CandlestickSeries, ColorType, CrosshairMode, LineStyle,
} from 'lightweight-charts';
import { fetchBinanceKlines, fetchBybitKlines } from '../../utils/bybit';

const fmt2 = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '—';
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

// A compact chart of the live position with the same Entry / SL / TP price
// lines the backtest chart draws. The TradingView embed has no drawing API,
// so this sits directly below it and gives the position its own levels.
export default function PositionChart({ position, exchange = 'bybit', testnet = false }) {
  const containerRef = useRef(null);
  const chartRef = useRef(null);
  const seriesRef = useRef(null);
  const linesRef = useRef([]);
  const fittedRef = useRef(false);
  const [chartError, setChartError] = useState('');

  const symbol = String(position?.symbol || '').toUpperCase();
  const entry = Number(position?.avgPrice ?? position?.entryPrice) || 0;
  const sl = Number(position?.stopLoss ?? position?.sl) || 0;
  const tp = Number(position?.takeProfit ?? position?.tp) || 0;
  const leverage = Number(position?.leverage) || 1;
  const side = String(position?.side || '').toUpperCase();
  const isLong = side === 'BUY' || side === 'LONG';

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
      rightPriceScale: { borderColor: '#1b2230', scaleMargins: { top: 0.14, bottom: 0.14 } },
      timeScale: { borderColor: '#1b2230', timeVisible: true, secondsVisible: false, rightOffset: 4 },
    });

    const series = chart.addSeries(CandlestickSeries, {
      upColor: '#22c585',
      downColor: '#f4495f',
      borderUpColor: '#22c585',
      borderDownColor: '#f4495f',
      wickUpColor: '#22c585',
      wickDownColor: '#f4495f',
      priceLineVisible: false,
      lastValueVisible: true,
    });

    chartRef.current = chart;
    seriesRef.current = series;
    linesRef.current = [];
    fittedRef.current = false;

    return () => {
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      linesRef.current = [];
      fittedRef.current = false;
    };
  }, [symbol]);

  useEffect(() => {
    if (!symbol) return undefined;
    let cancelled = false;

    const load = async () => {
      try {
        let candles;
        if (exchange === 'binance') {
          const rows = await fetchBinanceKlines(symbol, '5m', 160, Boolean(testnet));
          candles = (rows || []).map((row) => ({
            time: Math.floor(Number(row[0]) / 1000),
            open: Number(row[1]),
            high: Number(row[2]),
            low: Number(row[3]),
            close: Number(row[4]),
          }));
        } else {
          candles = await fetchBybitKlines(symbol, '5', 160, Boolean(testnet));
        }
        if (cancelled || !seriesRef.current) return;
        seriesRef.current.setData(candles);
        if (!fittedRef.current && candles.length) {
          fittedRef.current = true;
          chartRef.current?.timeScale().fitContent();
        }
        setChartError('');
      } catch (error) {
        if (!cancelled) setChartError(error.message || 'Chart unavailable');
      }
    };

    load();
    const timer = setInterval(load, 15000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [symbol, exchange, testnet]);

  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
    for (const line of linesRef.current) {
      try { series.removePriceLine(line); } catch { /* already gone */ }
    }
    linesRef.current = [];
    if (entry > 0) {
      linesRef.current.push(series.createPriceLine({
        price: entry, color: '#a855f7', lineWidth: 1, lineStyle: LineStyle.Solid,
        axisLabelVisible: true, title: 'ENTRY',
      }));
    }
    if (sl > 0) {
      linesRef.current.push(series.createPriceLine({
        price: sl, color: '#f4495f', lineWidth: 1, lineStyle: LineStyle.Dashed,
        axisLabelVisible: true, title: 'SL',
      }));
    }
    if (tp > 0) {
      linesRef.current.push(series.createPriceLine({
        price: tp, color: '#22c585', lineWidth: 1, lineStyle: LineStyle.Dashed,
        axisLabelVisible: true, title: 'TP',
      }));
    }
  }, [entry, sl, tp, symbol]);

  return (
    <div className="term-pos-chart">
      <div className="term-pos-chart-head">
        <span className="term-pos-chart-title"><i className="fa-solid fa-crosshairs" /> Active position</span>
        <strong>{symbol}</strong>
        <span className={`term-pos-chart-side ${isLong ? 'long' : 'short'}`}>
          {isLong ? 'LONG' : 'SHORT'} · {leverage}x
        </span>
        <span className="term-pos-chart-levels">
          <span>Entry <b>{fmt2(entry)}</b></span>
          {sl > 0 && <span>SL <b className="neg">{fmt2(sl)}</b></span>}
          {tp > 0 && <span>TP <b className="pos">{fmt2(tp)}</b></span>}
        </span>
      </div>
      <div ref={containerRef} className="term-pos-chart-canvas" />
      {chartError && <div className="term-pos-chart-error">Position chart unavailable — {chartError}</div>}
    </div>
  );
}
