import { useEffect, useRef, useState } from 'react';
import { drawModalPrice, drawModalRSI, drawModalMACD, drawObj, segDist } from './modalCanvas';
import { calcPositionSize } from './positionCalc';
import { useConfirm } from '../ConfirmDialog';

const TOOLS = [
  { id: 'brush', key: 'b', title: 'Brush (B)', icon: 'fa-paintbrush' },
  { id: 'trendline', key: 't', title: 'Trendline (T)', icon: 'fa-slash' },
  { id: 'eraser', key: 'e', title: 'Eraser (E)', icon: 'fa-eraser' },
];

// Coin-detail modal: hand-rolled canvas price/RSI/MACD charts, a freehand
// drawing-tools layer (brush/trendline/eraser with undo/redo + PNG export,
// persisted per-symbol-per-timeframe via /api/drawings), and an AI-analyze
// panel. Ported from the #modal markup + its JS in public/index.html and
// public/js/app.js (openModal/setupModalCvs/drawModal*/drawing tools/
// runKimiAnalysis/renderAIResult). The duplicate Settings-panel and
// Bybit-terminal overlays that used to live in the same HTML file are NOT
// ported here — Settings and Terminal are already separate React routes;
// this modal links out to them instead (see "More Details" / "Trade on
// Bybit" below).
export default function CoinModal({
  sym, data, timeframe, tfLabel, timeframeOptions, onTimeframeChange, colors, priceType,
  rsiLen, fastLen, slowLen, signalLen,
  posSettings, starred, onToggleWatchlist,
  initialDrawObjs, onSaveDrawing,
  aiUsage, onAiUsageChange, aiCached, onAiCacheSet, onAiCacheClear,
  hasBybitCreds, navigate, onClose,
}) {
  const { confirm, alert: notify } = useConfirm();
  const priceRef = useRef(null);
  const rsiRef = useRef(null);
  const macdRef = useRef(null);
  const wrapRef = useRef(null);

  const drawObjsRef = useRef(initialDrawObjs || []);
  const [histIdx, setHistIdx] = useState(0);
  const historyRef = useRef([JSON.stringify(initialDrawObjs || [])]);

  const [tool, setTool] = useState('brush');
  const [color, setColor] = useState('#4a86f0');
  const [size, setSize] = useState(3);
  const isDrawingRef = useRef(false);
  const activeCanvasRef = useRef(null); // 'price' | 'rsi' | 'macd'
  const curDrawRef = useRef(null);

  const [aiOpen, setAiOpen] = useState(!!aiCached);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState(aiCached?.result || null);
  const [aiError, setAiError] = useState(null);
  const [aiLimitOpen, setAiLimitOpen] = useState(false);

  const canvasOf = (key) => (key === 'price' ? priceRef.current : key === 'rsi' ? rsiRef.current : macdRef.current);

  function redraw() {
    drawModalPrice(priceRef.current, data, colors, drawObjsRef.current);
    drawModalRSI(rsiRef.current, data, colors, drawObjsRef.current);
    drawModalMACD(macdRef.current, data, colors, drawObjsRef.current);
    if (curDrawRef.current) drawObj(canvasOf(curDrawRef.current.canvas)?.getContext('2d'), curDrawRef.current);
  }

  function sizeCanvases() {
    [priceRef.current, rsiRef.current, macdRef.current].forEach((c) => {
      if (!c) return;
      const rect = c.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const pr = window.devicePixelRatio || 1;
      c.width = Math.max(1, Math.round(rect.width * pr));
      c.height = Math.max(1, Math.round(rect.height * pr));
    });
  }

  useEffect(() => {
    sizeCanvases();
    redraw();
    const onResize = () => { sizeCanvases(); redraw(); };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, colors, priceType]);

  useEffect(() => {
    function onKey(e) {
      if (e.ctrlKey || e.metaKey) {
        if (e.key === 'z') { e.preventDefault(); undo(); }
        if (e.key === 'y') { e.preventDefault(); redo(); }
      } else {
        const m = { b: 'brush', t: 'trendline', e: 'eraser' };
        const t = m[e.key.toLowerCase()];
        if (t) setTool(t);
      }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [histIdx]);

  function saveDState() {
    const snapshot = JSON.stringify(drawObjsRef.current);
    historyRef.current = historyRef.current.slice(0, histIdx + 1);
    historyRef.current.push(snapshot);
    setHistIdx(historyRef.current.length - 1);
    onSaveDrawing(drawObjsRef.current);
  }
  function undo() {
    const idx = histIdx > 0 ? histIdx - 1 : 0;
    drawObjsRef.current = JSON.parse(historyRef.current[idx] || '[]');
    setHistIdx(idx);
    redraw();
    onSaveDrawing(drawObjsRef.current);
  }
  function redo() {
    if (histIdx >= historyRef.current.length - 1) return;
    const idx = histIdx + 1;
    drawObjsRef.current = JSON.parse(historyRef.current[idx]);
    setHistIdx(idx);
    redraw();
    onSaveDrawing(drawObjsRef.current);
  }
  function clearDraws() {
    confirm({
      title: 'Clear drawings?',
      message: 'All drawings on this chart will be removed.',
      confirmLabel: 'Clear drawings',
      tone: 'danger',
    }).then((ok) => {
      if (!ok) return;
      drawObjsRef.current = [];
      historyRef.current = [JSON.stringify([])];
      setHistIdx(0);
      redraw();
      onSaveDrawing([]);
    });
  }

  function coordsFromEvent(e, canvas) {
    const r = canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  function eraseAt(x, y, cid) {
    const arr = drawObjsRef.current;
    for (let i = arr.length - 1; i >= 0; i--) {
      const o = arr[i];
      if (o.canvas !== cid) continue;
      if (o.type === 'brush' && o.points.some(([px, py]) => Math.hypot(px - x, py - y) < o.size * 4)) {
        arr.splice(i, 1); redraw(); saveDState(); return;
      }
      if (o.type === 'trendline' && o.points.length === 2) {
        const [[x1, y1], [x2, y2]] = o.points;
        if (segDist(x, y, x1, y1, x2, y2) < o.size * 4) { arr.splice(i, 1); redraw(); saveDState(); return; }
      }
    }
  }

  function startDraw(cid, x, y) {
    isDrawingRef.current = true;
    activeCanvasRef.current = cid;
    if (tool === 'brush') curDrawRef.current = { type: 'brush', points: [[x, y]], color, size, canvas: cid };
    else if (tool === 'trendline') curDrawRef.current = { type: 'trendline', points: [[x, y], [x, y]], color, size, canvas: cid };
    else if (tool === 'eraser') eraseAt(x, y, cid);
  }
  function moveDraw(x, y) {
    if (!isDrawingRef.current || !curDrawRef.current) {
      if (tool === 'eraser' && isDrawingRef.current) eraseAt(x, y, activeCanvasRef.current);
      return;
    }
    if (tool === 'brush') curDrawRef.current.points.push([x, y]);
    else if (tool === 'trendline') curDrawRef.current.points[1] = [x, y];
    redraw();
  }
  function stopDraw() {
    if (isDrawingRef.current && curDrawRef.current) {
      drawObjsRef.current = [...drawObjsRef.current, curDrawRef.current];
      curDrawRef.current = null;
      saveDState();
    }
    isDrawingRef.current = false;
  }

  function canvasHandlers(cid) {
    return {
      onMouseDown: (e) => { const c = canvasOf(cid); const [x, y] = coordsFromEvent(e, c); startDraw(cid, x, y); },
      onMouseMove: (e) => { const c = canvasOf(cid); const [x, y] = coordsFromEvent(e, c); moveDraw(x, y); },
      onMouseUp: stopDraw,
      onMouseLeave: stopDraw,
      onTouchStart: (e) => { e.preventDefault(); const t = e.touches[0]; const c = canvasOf(cid); const [x, y] = coordsFromEvent(t, c); startDraw(cid, x, y); },
      onTouchMove: (e) => { e.preventDefault(); const t = e.touches[0]; const c = canvasOf(cid); const [x, y] = coordsFromEvent(t, c); moveDraw(x, y); },
      onTouchEnd: stopDraw,
    };
  }

  function exportBoth() {
    const priceCvs = priceRef.current, rsiCvs = rsiRef.current, macdCvs = macdRef.current;
    if (!priceCvs || !rsiCvs || !macdCvs) return;
    const pr = window.devicePixelRatio || 1;
    const W = priceCvs.width / pr, pH = priceCvs.height / pr, rH = rsiCvs.height / pr, mH = macdCvs.height / pr;
    const totalH = pH + rH + mH + 16;
    const cv = document.createElement('canvas');
    cv.width = W * pr; cv.height = totalH * pr;
    const ctx = cv.getContext('2d'); ctx.scale(pr, pr);
    ctx.fillStyle = '#0f1117'; ctx.fillRect(0, 0, W, totalH);
    ctx.drawImage(priceCvs, 0, 0, W, pH, 0, 0, W, pH);
    ctx.drawImage(rsiCvs, 0, 0, W, rH, 0, pH + 8, W, rH);
    ctx.drawImage(macdCvs, 0, 0, W, mH, 0, pH + rH + 16, W, mH);
    const a = document.createElement('a');
    a.download = `${sym}_Price_RSI_MACD.png`;
    a.href = cv.toDataURL();
    a.click();
  }

  // ── Infobar ──────────────────────────────────────────────────
  const rsiLast = data?.rsi?.length ? data.rsi[data.rsi.length - 1] : null;
  const histLast = data?.hist?.length ? data.hist[data.hist.length - 1] : null;
  const macdLast = data?.macd?.length ? data.macd[data.macd.length - 1] : null;
  const signalLast = data?.signal?.length ? data.signal[data.signal.length - 1] : null;
  const dp = macdLast != null ? (Math.abs(macdLast) > 10 ? 2 : Math.abs(macdLast) > 1 ? 4 : 6) : 4;
  const rsiColor = rsiLast != null ? (rsiLast >= 70 ? colors.rsiOB : rsiLast <= 30 ? colors.rsiOS : colors.rsi) : colors.rsi;

  const closes = data?.ohlc?.map((candle) => candle[3]) || [];
  const lastPrice = data?.price ?? closes[closes.length - 1] ?? null;
  const prevClose = closes.length > 1 ? closes[closes.length - 2] : null;
  const changePct = lastPrice != null && prevClose ? ((lastPrice - prevClose) / prevClose) * 100 : null;
  const formatPrice = (value) => {
    if (!Number.isFinite(value)) return '—';
    if (value >= 1000) return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
    if (value >= 1) return value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return value.toFixed(5);
  };
  const bias = aiResult?.direction === 'LONG' ? 'LONG bias'
    : aiResult?.direction === 'SHORT' ? 'SHORT bias'
      : data?.flags?.mxBull ? 'Bullish bias'
        : data?.flags?.mxBear ? 'Bearish bias' : 'Neutral bias';
  const biasClass = bias.startsWith('LONG') || bias.startsWith('Bullish') ? 'badge-bull'
    : bias.startsWith('SHORT') || bias.startsWith('Bearish') ? 'badge-bear' : 'badge-neutral';

  let posSizeStr = null;
  const capital = parseFloat(posSettings.capital) || 0;
  if (capital > 0 && data?.ohlcFull?.length >= 14 && data.price) {
    const recent = data.ohlcFull.slice(-14);
    const atr = recent.reduce((acc, c) => acc + (c[1] - c[2]), 0) / 14;
    if (atr > 0) {
      const riskPct = parseFloat(posSettings.riskPerTrade ?? posSettings.risk) || 1;
      const riskAmt = capital * (riskPct / 100);
      const qty = riskAmt / atr;
      const posValue = qty * data.price;
      posSizeStr = posValue >= 10000 ? `$${(posValue / 1000).toFixed(1)}K` : `$${posValue.toFixed(2)}`;
    }
  }

  // ── AI analyze ───────────────────────────────────────────────
  function buildPrompt() {
    const ohlcAll = data.ohlcFull || data.ohlc;
    const rsiAll = data.rsiArr || data.rsi;
    const macdAll = data.macdArr || data.macd;
    const signalAll = data.signalArr || data.signal;
    const histAll = data.histArr || data.hist;
    const price = data.price;
    const f = data.flags || {};

    const alignLen = Math.min(ohlcAll.length, rsiAll.length, macdAll.length);
    const ohlcAligned = ohlcAll.slice(-alignLen);
    const rsiAligned = rsiAll.slice(-alignLen);
    const macdAligned = macdAll.slice(-alignLen);
    const signalAligned = signalAll.slice(-alignLen);
    const histAligned = histAll.slice(-alignLen);
    const dpP = price >= 1000 ? 2 : price >= 1 ? 4 : 6;

    const candleTable = ohlcAligned.map((c, i) => {
      const r = rsiAligned[i] != null ? rsiAligned[i].toFixed(2) : '-';
      const m = macdAligned[i] != null ? macdAligned[i].toFixed(6) : '-';
      const sg = signalAligned[i] != null ? signalAligned[i].toFixed(6) : '-';
      const h = histAligned[i] != null ? histAligned[i].toFixed(6) : '-';
      return `${i + 1}\t${c[0].toFixed(dpP)}\t${c[1].toFixed(dpP)}\t${c[2].toFixed(dpP)}\t${c[3].toFixed(dpP)}\t${r}\t${m}\t${sg}\t${h}`;
    }).join('\n');

    const lastRSI = rsiAll[rsiAll.length - 1];
    const lastMACD = macdAll[macdAll.length - 1];
    const lastSignal = signalAll[signalAll.length - 1];
    const lastHist = histAll[histAll.length - 1];
    const allCloses = ohlcAll.map((c) => c[3]);
    const allHighs = ohlcAll.map((c) => c[1]);
    const allLows = ohlcAll.map((c) => c[2]);
    const highestPrice = Math.max(...allHighs);
    const lowestPrice = Math.min(...allLows);
    const avgClose = allCloses.reduce((a, b) => a + b, 0) / allCloses.length;
    const avgRSI = rsiAll.reduce((a, b) => a + b, 0) / rsiAll.length;
    const rsiTrend = rsiAll.slice(-5);
    const rsiTrendDir = rsiTrend[rsiTrend.length - 1] > rsiTrend[0] ? 'Rising' : 'Falling';
    const histLast5 = histAll.slice(-5);
    const histTrend = histLast5[histLast5.length - 1] > histLast5[0] ? 'Expanding Bullish'
      : histLast5[histLast5.length - 1] < histLast5[0] ? 'Expanding Bearish' : 'Flat';

    const signals = [];
    if (f.ob) signals.push('RSI Overbought (≥70)');
    if (f.os) signals.push('RSI Oversold (≤30)');
    if (f.mxBull) signals.push('MACD Bullish Histogram Cross');
    if (f.mxBear) signals.push('MACD Bearish Histogram Cross');
    if (f.rdivBull) signals.push('RSI Bullish Divergence (price made lower low, RSI made higher low)');
    if (f.rdivBear) signals.push('RSI Bearish Divergence (price made higher high, RSI made lower high)');
    if (f.mdivBull) signals.push('MACD Bullish Divergence');
    if (f.mdivBear) signals.push('MACD Bearish Divergence');
    if (f.rsiGolden) signals.push('RSI Golden Cross (RSI crossed above EMA-9)');
    if (f.rsiDeath) signals.push('RSI Death Cross (RSI crossed below EMA-9)');

    const dpFmt = (v) => v.toFixed(price >= 1000 ? 2 : price >= 1 ? 4 : 6);

    return `You are an expert crypto futures technical analyst. Analyze the complete dataset below for ${sym} on the ${tfLabel} timeframe and provide a precise, high-confidence trade recommendation.

═══ MARKET OVERVIEW ═══
Symbol: ${sym} | Timeframe: ${tfLabel} | Current Price: ${price} | Total Candles: ${alignLen}
Indicator Settings — RSI: ${rsiLen} | MACD Fast/Slow/Signal: ${fastLen}/${slowLen}/${signalLen}

═══ PRICE STATS (all ${alignLen} bars) ═══
Highest High: ${dpFmt(highestPrice)} | Lowest Low: ${dpFmt(lowestPrice)} | Average Close: ${dpFmt(avgClose)}

═══ CURRENT INDICATORS (latest bar) ═══
RSI(${rsiLen}): ${lastRSI.toFixed(2)} — last 5 bars: ${rsiTrendDir} | avg: ${avgRSI.toFixed(2)}
MACD: ${lastMACD.toFixed(6)} | Signal: ${lastSignal.toFixed(6)} | Hist: ${lastHist.toFixed(6)} — momentum: ${histTrend}
MACD vs Signal: ${lastMACD > lastSignal ? 'MACD ABOVE Signal (Bullish)' : 'MACD BELOW Signal (Bearish)'}

═══ ACTIVE SCANNER SIGNALS ═══
${signals.length ? signals.map((s) => `• ${s}`).join('\n') : '• No special signals detected'}

═══ FULL CANDLE DATA — ALL ${alignLen} BARS ═══
Format: #  Open  High  Low  Close  RSI  MACD  Signal  Histogram
${candleTable}

═══ YOUR TASK ═══
Using ALL the data above, identify key support/resistance levels and provide a trade recommendation.
Respond ONLY in this exact JSON format, no markdown, no extra text:
{
  "direction": "LONG" or "SHORT" or "NEUTRAL",
  "entry": <number>,
  "tp": <number>,
  "sl": <number>,
  "rr": "<string e.g. 1:2.3>",
  "confidence": "<LOW / MEDIUM / HIGH>",
  "reasoning": "<4-6 sentences>"
}`;
  }

  function getClientTimezone() {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
  }

  async function runAiAnalysis() {
    if (!data) { notify({ title: 'Chart still loading', message: 'No data loaded for this coin yet. Wait a moment and try again.' }); return; }
    setAiOpen(true);
    setAiLoading(true);
    setAiError(null);
    try {
      const prompt = buildPrompt();
      const res = await fetch('/api/ai/analyze', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, timezone: getClientTimezone() }),
      });
      const resData = await res.json();
      if (res.status === 429 || resData?.error === 'limit_reached') {
        if (resData?.usage) onAiUsageChange(resData.usage);
        setAiLimitOpen(true);
        throw new Error(resData.message || 'Daily AI limit reached');
      }
      if (!res.ok) throw new Error(resData.error || `Server error ${res.status}`);
      // /api/ai/analyze always responds HTTP 200, even on failure (e.g. no
      // API key configured) — it signals failure via `ok:false` in the body
      // instead (confirmed in server.js). Same gap useAiAnalysis.js already
      // handles for Terminal/Coin-Detail; without this check a missing key
      // would fall through to JSON.parse('') and show a confusing
      // "Unexpected end of JSON input" instead of the real reason.
      if (resData?.ok === false) throw new Error(resData.error || 'AI request failed');
      const cleaned = (resData.result || '').replace(/```json|```/gi, '').trim();
      const parsed = JSON.parse(cleaned);
      const analyzedAt = new Date().toLocaleString();
      setAiResult(parsed);
      onAiCacheSet({ result: parsed, price: data.price, analyzedAt });
      if (resData?.usage) {
        onAiUsageChange(resData.usage);
      } else if (aiUsage && !aiUsage.isPremium) {
        const used = Number(aiUsage.used || 0) + 1;
        const limit = Number(aiUsage.limit || 20);
        const remaining = Math.max(0, limit - used);
        onAiUsageChange({ ...aiUsage, used, remaining, percentRemaining: limit > 0 ? Math.round((remaining / limit) * 1000) / 10 : 0 });
      }
    } catch (e) {
      setAiError(e.message);
    } finally {
      setAiLoading(false);
    }
  }

  function closeAiPanel() {
    onAiCacheClear();
    setAiOpen(false);
    setAiResult(null);
    setAiError(null);
  }

  function tradeOnBybit(dir, entry, sl, tp, maxLev) {
    if (!hasBybitCreds) {
      try { sessionStorage.setItem('settings_tab', 'integrations'); } catch { /* ignore */ }
      navigate('/settings');
      return;
    }
    try { sessionStorage.setItem('bybit_prefill', JSON.stringify({ sym, dir, entry, sl, tp, maxLev })); } catch { /* ignore */ }
    navigate('/terminal');
  }

  function openCoinDetail() {
    onClose();
    navigate(`/coin-detail?sym=${encodeURIComponent(sym)}`);
  }

  function openTerminal() {
    onClose();
    navigate(`/terminal?symbol=${encodeURIComponent(sym)}`);
  }

  const usageLabel = aiUsage
    ? (aiUsage.isPremium ? 'AI ∞' : `${Math.max(0, Math.min(100, Number(aiUsage.percentRemaining) || 0))}% left`)
    : null;

  const coinMaxLev = 100; // live Bybit max-leverage lookup intentionally skipped — see positionCalc.js note
  const posCard = (aiResult && aiResult.direction !== 'NEUTRAL' && aiResult.entry && aiResult.sl)
    ? calcPositionSize(aiResult.entry, aiResult.sl, aiResult.tp, posSettings, coinMaxLev)
    : null;

  return (
    <>
      <div
        className="modal-scrim"
        onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
      >
        <div
          className="coin-modal"
          role="dialog"
          aria-modal="true"
          aria-label={`${sym} details`}
          ref={wrapRef}
          onClick={(event) => event.stopPropagation()}
        >
          <div className="coin-modal-head">
            <div className="coin-modal-title">
              <span className="sym">{sym.replace('USDT', '')}/USDT</span>
              <span className={`badge ${biasClass}`}>{bias}</span>
            </div>
            <div className="flex gap-2 items-center">
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => onToggleWatchlist(sym)}>
                <i className={starred ? 'fa-solid fa-star' : 'fa-regular fa-star'} /> {starred ? 'Watching' : 'Watch'}
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={openCoinDetail}>
                <i className="fa-solid fa-arrow-up-right-from-square" /> Details
              </button>
              <button type="button" className="modal-close" onClick={onClose} aria-label="Close">
                <i className="fa-solid fa-xmark" />
              </button>
            </div>
          </div>

          <div className="coin-modal-infobar">
            <div className="infobar-item">Price<b className="mono">{formatPrice(lastPrice)}</b></div>
            <div className="infobar-item">
              24h Change
              <b className={`mono ${changePct == null ? '' : changePct >= 0 ? 'text-bull' : 'text-bear'}`}>
                {changePct == null ? '—' : `${changePct >= 0 ? '+' : ''}${changePct.toFixed(2)}%`}
              </b>
            </div>
            <div className="infobar-item">RSI ({rsiLen})<b className="mono" style={{ color: rsiColor }}>{rsiLast != null ? rsiLast.toFixed(2) : '—'}</b></div>
            <div className="infobar-item">MACD<b className="mono">{macdLast != null ? macdLast.toFixed(dp) : '—'}</b></div>
            <div className="infobar-item">Signal<b className="mono">{signalLast != null ? signalLast.toFixed(dp) : '—'}</b></div>
            <div className="infobar-item">
              Histogram
              <b className="mono" style={{ color: histLast != null ? (histLast >= 0 ? colors.bull : colors.bear) : undefined }}>
                {histLast != null ? histLast.toFixed(dp) : '—'}
              </b>
            </div>
            {posSizeStr && <div className="infobar-item">Position Size<b className="mono text-warn">{posSizeStr}</b></div>}
          </div>

          <div className="coin-modal-toolbar">
            <div className="toolbar-group">
              {TOOLS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`toolbar-btn${tool === item.id ? ' active' : ''}`}
                  title={item.title}
                  onClick={() => setTool(item.id)}
                >
                  <i className={`fa-solid ${item.icon}`} />
                </button>
              ))}
            </div>
            <div className="divider-v" />
            <label className="toolbar-inline" title="Brush size">
              <span>Size</span>
              <input type="range" min="1" max="20" value={size} onChange={(event) => setSize(+event.target.value)} />
              <b className="mono">{size}</b>
            </label>
            <input
              type="color"
              className="toolbar-color"
              value={color}
              onChange={(event) => setColor(event.target.value)}
              title="Drawing color"
              aria-label="Drawing color"
            />
            <div className="divider-v" />
            <select
              className="select scn-modal-tf"
              value={timeframe}
              aria-label="Chart timeframe"
              onChange={(event) => onTimeframeChange?.(event.target.value)}
            >
              {(timeframeOptions || []).map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
            <div className="coin-modal-toolbar-right">
              <button type="button" className="toolbar-btn" title="Undo (Ctrl+Z)" disabled={histIdx <= 0} onClick={undo}>
                <i className="fa-solid fa-rotate-left" />
              </button>
              <button type="button" className="toolbar-btn" title="Redo (Ctrl+Y)" disabled={histIdx >= historyRef.current.length - 1} onClick={redo}>
                <i className="fa-solid fa-rotate-right" />
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={clearDraws}>Clear</button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={exportBoth}>Export</button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={runAiAnalysis}>
                <i className="fa-solid fa-wand-magic-sparkles" /> Analyze with AI
                {usageLabel && <span className="badge badge-neutral">{usageLabel}</span>}
              </button>
              <button type="button" className="btn btn-primary btn-sm" onClick={openTerminal}>
                Trade {sym.replace('USDT', '')}USDT →
              </button>
            </div>
          </div>

          <div className="coin-modal-charts">
            <div className="coin-chart-pane price">
              <span className="pane-label">Price</span>
              <canvas ref={priceRef} {...canvasHandlers('price')} />
            </div>
            <div className="coin-chart-pane rsi">
              <span className="pane-label">RSI ({rsiLen}){rsiLast != null ? ` · ${rsiLast.toFixed(1)}` : ''}</span>
              <canvas ref={rsiRef} {...canvasHandlers('rsi')} />
            </div>
            <div className="coin-chart-pane macd">
              <span className="pane-label">MACD ({fastLen}, {slowLen}, {signalLen})</span>
              <canvas ref={macdRef} {...canvasHandlers('macd')} />
            </div>
          </div>

          {(aiOpen || aiLoading || aiError || aiResult) && (
            <div className="ai-panel-box">
              <div className="ai-panel-head">
                <span className="label"><i className="fa-solid fa-wand-magic-sparkles" /> AI Analysis</span>
                <div className="flex gap-2 items-center">
                  {aiResult?.confidence && <span className="badge badge-ai">{aiResult.confidence} confidence</span>}
                  <button type="button" className="ai-close-panel" onClick={closeAiPanel} aria-label="Close AI panel">
                    <i className="fa-solid fa-xmark" />
                  </button>
                </div>
              </div>

              {aiLoading && <div className="ai-loading"><div className="ai-spinner" />AI is analyzing {sym} with full candle data…</div>}
              {!aiLoading && aiError && <div className="ai-error">⚠ {aiError}</div>}

              {!aiLoading && !aiError && aiResult && (
                <>
                  <div className="ai-metrics-row">
                    <div className="metric">
                      <div className="metric-label">Direction</div>
                      <div className={`metric-value ${aiResult.direction === 'LONG' ? 'bull' : aiResult.direction === 'SHORT' ? 'bear' : ''}`}>
                        {aiResult.direction}
                      </div>
                    </div>
                    <div className="metric"><div className="metric-label">Entry</div><div className="metric-value">{aiResult.entry ?? '—'}</div></div>
                    <div className="metric"><div className="metric-label">Stop Loss</div><div className="metric-value bear">{aiResult.sl ?? '—'}</div></div>
                    <div className="metric"><div className="metric-label">Take Profit</div><div className="metric-value bull">{aiResult.tp ?? '—'}</div></div>
                    <div className="metric"><div className="metric-label">R : R</div><div className="metric-value">{aiResult.rr || '—'}</div></div>
                  </div>

                  <p className="ai-reasoning-text">{aiResult.reasoning}</p>

                  {posCard && (
                    <div className="ai-position-card">
                      <div className="ai-position-head">
                        Position Sizing · {posCard.isSpot ? 'Spot' : `${posCard.leverage}x`} Leverage
                      </div>
                      <div className="ai-metrics-row">
                        <div className="metric"><div className="metric-label">Position Size</div><div className="metric-value bull">{posCard.fmtP(posCard.posValue)}</div></div>
                        <div className="metric"><div className="metric-label">Required Margin</div><div className="metric-value">{posCard.fmtP(posCard.margin)}</div></div>
                        <div className="metric"><div className="metric-label">Max Loss</div><div className="metric-value bear">-{posCard.fmtP(posCard.netRisk)}</div></div>
                        {posCard.profitRaw != null && (
                          <div className="metric"><div className="metric-label">Est. Profit</div><div className="metric-value bull">+{posCard.fmtP(posCard.profitRaw)}</div></div>
                        )}
                        <div className="metric"><div className="metric-label">Real R:R</div><div className="metric-value">1 : {posCard.rrActual}</div></div>
                      </div>
                      <div className="ai-note">${posCard.capital.toLocaleString()} capital · {posCard.riskPct}% risk per trade</div>
                    </div>
                  )}

                  {aiResult.direction !== 'NEUTRAL' && aiResult.entry && aiResult.sl && (
                    <button
                      type="button"
                      className="btn btn-primary ai-trade-btn"
                      onClick={() => tradeOnBybit(
                        aiResult.direction,
                        parseFloat(aiResult.entry) || 0,
                        parseFloat(aiResult.sl) || 0,
                        parseFloat(aiResult.tp) || 0,
                        coinMaxLev,
                      )}
                    >
                      <i className="fa-solid fa-rocket" /> Trade on Binance · {coinMaxLev}x Max Lev
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {aiLimitOpen && (
        <div className="modal-scrim ai-limit-scrim" onClick={() => setAiLimitOpen(false)}>
          <div className="ai-limit-modal" onClick={(event) => event.stopPropagation()}>
            <div className="ai-limit-head">
              <h3>Daily limit reached</h3>
              <button type="button" className="modal-close" onClick={() => setAiLimitOpen(false)} aria-label="Close">
                <i className="fa-solid fa-xmark" />
              </button>
            </div>
            <div className="ai-limit-body">
              <p className="ai-limit-copy">
                Free users get 3 AI analyses per day.<br /><br />
                Your limit resets at midnight (your timezone).<br /><br />
                Upgrade to Premium for unlimited AI analysis.
              </p>
            </div>
            <div className="ai-limit-foot">
              <button type="button" className="btn btn-secondary" onClick={() => setAiLimitOpen(false)}>Maybe later</button>
              <button type="button" className="btn btn-primary" onClick={() => navigate('/pricing')}>
                <i className="fa-solid fa-rocket" /> Upgrade to Premium
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
