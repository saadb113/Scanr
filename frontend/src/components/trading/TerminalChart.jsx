import { useEffect, useRef, useState } from 'react';
import {
  createChart, CandlestickSeries, HistogramSeries, LineSeries,
  ColorType, CrosshairMode, LineStyle,
} from 'lightweight-charts';
import { fetchBinanceKlines, fetchBinanceSpotKlines, fetchBybitKlines } from '../../utils/bybit';
import { api } from '../../api/client';

const TF_OPTIONS = [
  { label: '1m', binance: '1m', bybit: '1' },
  { label: '5m', binance: '5m', bybit: '5' },
  { label: '15m', binance: '15m', bybit: '15' },
  { label: '1h', binance: '1h', bybit: '60' },
  { label: '4h', binance: '4h', bybit: '240' },
  { label: '1d', binance: '1d', bybit: 'D' },
];

const INDICATOR_OPTIONS = [
  { id: 'ema20', label: 'EMA 20', color: '#63e6ff' },
  { id: 'ema50', label: 'EMA 50', color: '#a855f7' },
  { id: 'bb', label: 'Bollinger Bands', color: '#8b7cff' },
  { id: 'vwap', label: 'VWAP', color: '#f0b90b' },
  { id: 'volume', label: 'Volume', color: '#8a94a6' },
];

const LW_LINE_STYLE = { solid: LineStyle.Solid, dashed: LineStyle.Dashed, dotted: LineStyle.Dotted };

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

function calcBollinger(candles, period = 20, mult = 2) {
  if (candles.length < period) return { upper: [], middle: [], lower: [] };
  const upper = [];
  const middle = [];
  const lower = [];
  for (let i = period - 1; i < candles.length; i += 1) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j += 1) sum += candles[j].close;
    const mean = sum / period;
    let variance = 0;
    for (let j = i - period + 1; j <= i; j += 1) variance += (candles[j].close - mean) ** 2;
    const sd = Math.sqrt(variance / period);
    upper.push({ time: candles[i].time, value: mean + mult * sd });
    middle.push({ time: candles[i].time, value: mean });
    lower.push({ time: candles[i].time, value: mean - mult * sd });
  }
  return { upper, middle, lower };
}

function calcVwap(candles) {
  let pv = 0;
  let volume = 0;
  return candles.map((candle) => {
    const typical = (candle.high + candle.low + candle.close) / 3;
    const size = Number(candle.volume) || 0;
    pv += typical * size;
    volume += size;
    return { time: candle.time, value: volume > 0 ? pv / volume : candle.close };
  });
}

export default function TerminalChart({
  symbol,
  exchange = 'bybit',
  category = 'linear',
  testnet = false,
  position = null,
  onUpdateProtection = null,
}) {
  const containerRef = useRef(null);
  const stageRef = useRef(null);
  const chartRef = useRef(null);
  const candlesRef = useRef(null);
  const volumeRef = useRef(null);
  const ema20Ref = useRef(null);
  const ema50Ref = useRef(null);
  const bollUpperRef = useRef(null);
  const bollMiddleRef = useRef(null);
  const bollLowerRef = useRef(null);
  const vwapRef = useRef(null);
  const priceLinesRef = useRef([]);
  const drawingsRef = useRef([]);
  const slRowRef = useRef(null);
  const tpRowRef = useRef(null);
  const dragRef = useRef(null);
  const fittedRef = useRef(false);
  const indicatorMenuRef = useRef(null);
  const customSeriesRef = useRef(new Map());
  const customCandlesRef = useRef([]);
  const customReqRef = useRef(0);

  const [timeframe, setTimeframe] = useState('5m');
  const [loading, setLoading] = useState(true);
  const [chartError, setChartError] = useState('');
  const [activeIndicators, setActiveIndicators] = useState(['ema20', 'ema50', 'volume']);
  const [indicatorsOpen, setIndicatorsOpen] = useState(false);
  const [customIndicators, setCustomIndicators] = useState([]);
  const [candlesRev, setCandlesRev] = useState(0);
  const [drawTool, setDrawTool] = useState('cursor');
  const [drawingCount, setDrawingCount] = useState(0);
  const [levels, setLevels] = useState({ sl: 0, tp: 0 });
  const [savingProtection, setSavingProtection] = useState(false);
  const levelsRef = useRef(levels);
  levelsRef.current = levels;

  const venue = exchange === 'binance'
    ? (testnet ? 'Binance Demo' : 'Binance')
    : (testnet ? 'Bybit Demo' : 'Bybit');

  useEffect(() => {
    setLevels({
      sl: Number(position?.stopLoss ?? position?.sl) || 0,
      tp: Number(position?.takeProfit ?? position?.tp) || 0,
    });
  }, [position?.symbol, position?.stopLoss, position?.sl, position?.takeProfit, position?.tp]);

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
      color: '#63e6ff', lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
    });
    ema50Ref.current = chart.addSeries(LineSeries, {
      color: '#a855f7', lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
    });
    bollUpperRef.current = chart.addSeries(LineSeries, {
      color: '#8b7cff', lineWidth: 1, lineStyle: LineStyle.Dashed,
      priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, visible: false,
    });
    bollMiddleRef.current = chart.addSeries(LineSeries, {
      color: 'rgba(139,124,255,.65)', lineWidth: 1,
      priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, visible: false,
    });
    bollLowerRef.current = chart.addSeries(LineSeries, {
      color: '#8b7cff', lineWidth: 1, lineStyle: LineStyle.Dashed,
      priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, visible: false,
    });
    vwapRef.current = chart.addSeries(LineSeries, {
      color: '#f0b90b', lineWidth: 1,
      priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, visible: false,
    });

    chartRef.current = chart;
    return () => {
      chart.remove();
      chartRef.current = null;
      candlesRef.current = null;
      volumeRef.current = null;
      ema20Ref.current = null;
      ema50Ref.current = null;
      bollUpperRef.current = null;
      bollMiddleRef.current = null;
      bollLowerRef.current = null;
      vwapRef.current = null;
      customSeriesRef.current = new Map();
      priceLinesRef.current = [];
      drawingsRef.current = [];
      fittedRef.current = false;
    };
  }, []);

  // Saved custom indicators from the Indicator Builder
  useEffect(() => {
    let cancelled = false;
    api.get('/api/indicators')
      .then((d) => { if (!cancelled) setCustomIndicators(d?.indicators || []); })
      .catch(() => { /* no custom indicators */ });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    fittedRef.current = false;
    setLoading(true);
    setChartError('');
  }, [symbol, exchange, category, testnet, timeframe]);

  useEffect(() => {
    const show = (id) => activeIndicators.includes(id);
    volumeRef.current?.applyOptions({ visible: show('volume') });
    ema20Ref.current?.applyOptions({ visible: show('ema20') });
    ema50Ref.current?.applyOptions({ visible: show('ema50') });
    bollUpperRef.current?.applyOptions({ visible: show('bb') });
    bollMiddleRef.current?.applyOptions({ visible: show('bb') });
    bollLowerRef.current?.applyOptions({ visible: show('bb') });
    vwapRef.current?.applyOptions({ visible: show('vwap') });
  }, [activeIndicators]);

  useEffect(() => {
    if (!indicatorsOpen) return undefined;
    const onDown = (event) => {
      if (indicatorMenuRef.current && !indicatorMenuRef.current.contains(event.target)) {
        setIndicatorsOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [indicatorsOpen]);

  // ── Custom indicators (Indicator Builder) drawn on the chart ─────────
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return undefined;
    const activeIds = activeIndicators
      .filter((id) => typeof id === 'string' && id.startsWith('custom:'))
      .map((id) => id.slice(7));
    const removeEntry = (id) => {
      const old = customSeriesRef.current.get(id);
      if (!old) return;
      old.series.forEach((s) => { try { chart.removeSeries(s); } catch { /* already gone */ } });
      customSeriesRef.current.delete(id);
    };
    for (const [id] of [...customSeriesRef.current.entries()]) {
      if (!activeIds.includes(id) || !customIndicators.some((x) => String(x._id) === id)) removeEntry(id);
    }
    if (!activeIds.length) return undefined;
    const candles = customCandlesRef.current;
    if (!candles?.length) return undefined;
    const list = customIndicators.filter((ind) => activeIds.includes(String(ind._id)));
    if (!list.length) return undefined;
    let cancelled = false;
    const req = ++customReqRef.current;

    const draw = (ind, result) => {
      const id = String(ind._id);
      removeEntry(id);
      const meta = result.meta || {};
      const color = meta.color || ind.output?.color || '#8b7cff';
      const lineWidth = Math.max(1, Math.min(4, Number(meta.thickness) || 2));
      const lineStyle = LW_LINE_STYLE[meta.lineStyle] || LineStyle.Solid;
      const style = result.style || 'line';
      const series = [];
      const baseOpts = {
        color, lineWidth, lineStyle,
        priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
      };
      if (style === 'band') {
        const upper = chart.addSeries(LineSeries, baseOpts);
        upper.setData((result.band?.upper?.series || []).map((p) => ({ time: p.time, value: p.value })));
        const lower = chart.addSeries(LineSeries, baseOpts);
        lower.setData((result.band?.lower?.series || []).map((p) => ({ time: p.time, value: p.value })));
        series.push(upper, lower);
      } else if (style === 'oscillator') {
        const scaleId = `ci_osc_${id}`;
        const s = chart.addSeries(LineSeries, { ...baseOpts, priceScaleId: scaleId });
        try {
          chart.priceScale(scaleId).applyOptions({ scaleMargins: { top: 0.7, bottom: 0.02 }, borderVisible: false });
        } catch { /* scale options unavailable */ }
        s.setData(result.series || []);
        try {
          const min = Number(meta.min);
          const max = Number(meta.max);
          if (Number.isFinite(min)) s.createPriceLine({ price: min, color: 'rgba(255,255,255,0.18)', lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false, title: '' });
          if (Number.isFinite(max)) s.createPriceLine({ price: max, color: 'rgba(255,255,255,0.18)', lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false, title: '' });
        } catch { /* ignore price lines */ }
        series.push(s);
      } else if (style === 'histogram') {
        const scaleId = `ci_hist_${id}`;
        const s = chart.addSeries(HistogramSeries, {
          priceScaleId: scaleId, priceLineVisible: false, lastValueVisible: false, base: 0,
        });
        try {
          chart.priceScale(scaleId).applyOptions({ scaleMargins: { top: 0.7, bottom: 0.02 }, borderVisible: false });
        } catch { /* scale options unavailable */ }
        s.setData((result.series || []).map((p) => ({
          time: p.time, value: p.value,
          color: p.value >= 0 ? 'rgba(34,197,133,0.85)' : 'rgba(244,73,95,0.85)',
        })));
        series.push(s);
      } else {
        const s = chart.addSeries(LineSeries, baseOpts);
        s.setData(result.series || []);
        series.push(s);
      }
      customSeriesRef.current.set(id, { series, style, meta });
    };

    (async () => {
      for (const ind of list) {
        try {
          const d = await api.post('/api/indicators/preview', {
            name: ind.name,
            steps: ind.steps,
            candles,
            allowLookAhead: false,
          });
          if (cancelled || req !== customReqRef.current) return;
          if (d?.result) draw(ind, d.result);
        } catch { /* skip this custom indicator */ }
      }
    })();

    return () => { cancelled = true; };
  }, [activeIndicators, customIndicators, candlesRev]);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key !== 'Escape') return;
      setIndicatorsOpen(false);
      setDrawTool('cursor');
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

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
        customCandlesRef.current = candles;
        setCandlesRev((v) => v + 1);
        candlesRef.current.setData(candles);
        volumeRef.current?.setData(candles.map((candle) => ({
          time: candle.time,
          value: Number(candle.volume) || 0,
          color: candle.close >= candle.open ? 'rgba(34,197,133,0.32)' : 'rgba(244,73,95,0.32)',
        })));
        ema20Ref.current?.setData(calcEma(candles, 20));
        ema50Ref.current?.setData(calcEma(candles, 50));
        const boll = calcBollinger(candles);
        bollUpperRef.current?.setData(boll.upper);
        bollMiddleRef.current?.setData(boll.middle);
        bollLowerRef.current?.setData(boll.lower);
        vwapRef.current?.setData(calcVwap(candles));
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
    const addLine = (price, color, title, style) => {
      if (!(price > 0)) return;
      priceLinesRef.current.push(series.createPriceLine({
        price, color, lineWidth: 1, lineStyle: style, axisLabelVisible: false, title,
      }));
    };
    addLine(entry, '#a855f7', 'ENTRY', LineStyle.Solid);
    addLine(levels.sl, '#f4495f', 'SL', LineStyle.Dashed);
    addLine(levels.tp, '#22c585', 'TP', LineStyle.Dashed);
  }, [position?.avgPrice, position?.entryPrice, levels.sl, levels.tp]);

  useEffect(() => {
    let frame = 0;
    const place = () => {
      const series = seriesRef();
      const drag = dragRef.current;
      const rows = [
        { type: 'sl', price: levels.sl, node: slRowRef.current },
        { type: 'tp', price: levels.tp, node: tpRowRef.current },
      ];
      for (const { type, price, node } of rows) {
        if (!node) continue;
        if (!(price > 0) || drag?.type === type) continue;
        const y = series?.priceToCoordinate(price);
        if (y == null) { node.style.display = 'none'; continue; }
        node.style.display = 'block';
        node.style.transform = `translateY(${Math.round(y - node.offsetHeight / 2)}px)`;
      }
      frame = window.requestAnimationFrame(place);
    };
    frame = window.requestAnimationFrame(place);
    return () => window.cancelAnimationFrame(frame);
  }, [levels, position]);

  function seriesRef() {
    return candlesRef.current;
  }

  function toggleIndicator(id) {
    setActiveIndicators((current) => (
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id]
    ));
  }

  function beginDrag(type, event) {
    event.preventDefault();
    event.stopPropagation();
    const node = type === 'sl' ? slRowRef.current : tpRowRef.current;
    const rect = stageRef.current?.getBoundingClientRect();
    const price = levelsRef.current[type];
    if (!node || !rect || !(price > 0) || !position) return;
    dragRef.current = { type, node, price, rect };
    node.classList.add('dragging');
    try { node.setPointerCapture(event.pointerId); } catch { /* ignore */ }
  }

  function moveDrag(event) {
    const drag = dragRef.current;
    if (!drag) return;
    event.preventDefault();
    const series = candlesRef.current;
    if (!series || !position) return;
    const y = Math.max(0, Math.min(drag.rect.height - 28, event.clientY - drag.rect.top));
    let price = series.coordinateToPrice(y);
    if (price == null) return;
    const entry = Number(position.avgPrice ?? position.entryPrice) || 0;
    const long = /buy|long/i.test(String(position.side || ''));
    const eps = Math.max(Math.abs(entry) * 0.000005, 0.000001);
    if (drag.type === 'sl') {
      price = long ? Math.min(price, entry - eps) : Math.max(price, entry + eps);
    } else {
      price = long ? Math.max(price, entry + eps) : Math.min(price, entry - eps);
    }
    drag.price = price;
    drag.node.style.transform = `translateY(${Math.round(y - drag.node.offsetHeight / 2)}px)`;
    setLevels((current) => ({ ...current, [drag.type]: price }));
  }

  async function endDrag(event) {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    drag.node.classList.remove('dragging');
    try { drag.node.releasePointerCapture(event.pointerId); } catch { /* ignore */ }

    const next = {
      sl: drag.type === 'sl' ? drag.price : levelsRef.current.sl,
      tp: drag.type === 'tp' ? drag.price : levelsRef.current.tp,
    };
    if (!(next.sl > 0) && !(next.tp > 0)) return;
    if (!onUpdateProtection) return;
    setSavingProtection(true);
    try {
      await onUpdateProtection(next);
    } catch {
      setLevels({
        sl: Number(position?.stopLoss ?? position?.sl) || 0,
        tp: Number(position?.takeProfit ?? position?.tp) || 0,
      });
    } finally {
      setSavingProtection(false);
    }
  }

  function cancelDrag(event) {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    drag.node.classList.remove('dragging');
    try { drag.node.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
    setLevels({
      sl: Number(position?.stopLoss ?? position?.sl) || 0,
      tp: Number(position?.takeProfit ?? position?.tp) || 0,
    });
  }

  function handleStageClick(event) {
    if (drawTool !== 'hline') return;
    const series = candlesRef.current;
    const stage = stageRef.current;
    if (!series || !stage) return;
    const rect = stage.getBoundingClientRect();
    const price = series.coordinateToPrice(event.clientY - rect.top);
    if (price == null) return;
    const line = series.createPriceLine({
      price, color: '#f0b90b', lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: 'Line',
    });
    drawingsRef.current.push(line);
    setDrawingCount(drawingsRef.current.length);
    setDrawTool('cursor');
  }

  function clearDrawings() {
    const series = candlesRef.current;
    for (const line of drawingsRef.current) {
      try { series?.removePriceLine(line); } catch { /* already gone */ }
    }
    drawingsRef.current = [];
    setDrawingCount(0);
  }

  const entry = Number(position?.avgPrice ?? position?.entryPrice) || 0;
  const pnl = Number(position?.unrealisedPnl) || 0;
  const size = Number(position?.size) || 0;
  const leverage = Number(position?.leverage) || 1;
  const margin = Number(position?.positionIM) || (entry * size / leverage) || 0;
  const roe = margin > 0 ? (pnl / margin) * 100 : null;
  const isLong = /buy|long/i.test(String(position?.side || ''));
  const pnlAt = (price) => (isLong ? (price - entry) : (entry - price)) * size;
  const legend = INDICATOR_OPTIONS.filter((item) => item.id !== 'volume' && activeIndicators.includes(item.id));
  const customLegend = customIndicators
    .filter((ind) => activeIndicators.includes(`custom:${ind._id}`))
    .map((ind) => ({
      id: `custom:${ind._id}`,
      label: ind.output?.label || ind.name,
      color: ind.output?.color || '#8b7cff',
    }));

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

        <div className="term-chart-ind-wrap" ref={indicatorMenuRef}>
          <button
            type="button"
            className={`term-chart-tool${indicatorsOpen ? ' active' : ''}`}
            onClick={() => setIndicatorsOpen((open) => !open)}
            aria-expanded={indicatorsOpen}
          >
            <i className="fa-solid fa-chart-line" />Indicators
          </button>
          {indicatorsOpen && (
            <div className="term-chart-ind-menu">
              <div className="term-chart-ind-head">
                <strong>Indicators</strong>
                <button type="button" onClick={() => setActiveIndicators([])}>Clear</button>
              </div>
              {INDICATOR_OPTIONS.map((option) => {
                const on = activeIndicators.includes(option.id);
                return (
                  <button
                    key={option.id}
                    type="button"
                    className={on ? 'active' : ''}
                    onClick={() => toggleIndicator(option.id)}
                  >
                    <span className="dot" style={{ background: option.color }} />
                    {option.label}
                    {on && <i className="fa-solid fa-check" />}
                  </button>
                );
              })}
              {customIndicators.length > 0 && (
                <>
                  <div className="term-chart-ind-head term-chart-ind-custom-head">
                    <strong>Custom</strong>
                    <span>Indicator Builder</span>
                  </div>
                  {customIndicators.map((ind) => {
                    const id = `custom:${ind._id}`;
                    const on = activeIndicators.includes(id);
                    return (
                      <button
                        key={id}
                        type="button"
                        className={on ? 'active' : ''}
                        onClick={() => toggleIndicator(id)}
                        title={ind.description || ind.name}
                      >
                        <span className="dot" style={{ background: ind.output?.color || '#8b7cff' }} />
                        {ind.output?.label || ind.name}
                        {on && <i className="fa-solid fa-check" />}
                      </button>
                    );
                  })}
                </>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          className={`term-chart-tool${drawTool === 'hline' ? ' active' : ''}`}
          title="Draw a horizontal line"
          onClick={() => setDrawTool((tool) => (tool === 'hline' ? 'cursor' : 'hline'))}
        >
          <i className="fa-solid fa-minus" />Line
        </button>
        {drawingCount > 0 && (
          <button type="button" className="term-chart-tool" title="Clear drawings" onClick={clearDrawings}>
            <i className="fa-solid fa-trash-can" />
          </button>
        )}

        <div className="term-chart-legend">
          {legend.map((item) => (
            <span key={item.id} className="ind" style={{ '--ind': item.color }}>{item.label}</span>
          ))}
          {customLegend.map((item) => (
            <span key={item.id} className="ind" style={{ '--ind': item.color }}>{item.label}</span>
          ))}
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

      <div
        ref={stageRef}
        className={`term-chart-stage${drawTool === 'hline' ? ' draw-line' : ''}`}
        onClick={handleStageClick}
      >
        <div ref={containerRef} className="term-chart-canvas" />

        {position && levels.sl > 0 && (
          <div
            ref={slRowRef}
            className="term-level-row sl"
            title="Drag to move stop loss"
            onPointerDown={(event) => beginDrag('sl', event)}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={cancelDrag}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="term-level-pill sl">
              <span className="k">SL</span>
              <b>{fmt2(levels.sl)}</b>
              <small className={pnlAt(levels.sl) >= 0 ? 'up' : 'down'}>{fmtSigned(pnlAt(levels.sl))}</small>
            </div>
          </div>
        )}
        {position && levels.tp > 0 && (
          <div
            ref={tpRowRef}
            className="term-level-row tp"
            title="Drag to move take profit"
            onPointerDown={(event) => beginDrag('tp', event)}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={cancelDrag}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="term-level-pill tp">
              <span className="k">TP</span>
              <b>{fmt2(levels.tp)}</b>
              <small className={pnlAt(levels.tp) >= 0 ? 'up' : 'down'}>{fmtSigned(pnlAt(levels.tp))}</small>
            </div>
          </div>
        )}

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
              {levels.sl > 0 && <span className="sl">SL <b>{fmt2(levels.sl)}</b></span>}
              {levels.tp > 0 && <span className="tp">TP <b>{fmt2(levels.tp)}</b></span>}
              <span className="term-chart-drag-hint">{savingProtection ? 'Saving…' : 'drag SL/TP'}</span>
            </div>
          </div>
        )}

        {loading && <div className="term-chart-status">Loading chart…</div>}
        {chartError && !loading && <div className="term-chart-error">{chartError}</div>}
      </div>
    </div>
  );
}
