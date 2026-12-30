import { useCallback, useRef, useState } from 'react';
import { api } from '../api/client';
import { fetchBinanceKlines, TF_LABELS } from '../utils/bybit';
import { calcRSI, calcMACD, mapAiTimeframe } from '../utils/aiIndicators';

// Shared AI-analysis logic for Terminal's sidebar panel and Coin-Detail's
// drawer. Ported from bytRunAI()/bytFetchAIUsage() (terminal.html) — nearly
// byte-identical to coin-detail.html's cdRunAI(), so unified here.
// All accounts have the same unrestricted AI access.
export function useAiAnalysis() {
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const runSeqRef = useRef(0);

  const reset = useCallback(() => {
    runSeqRef.current += 1; // invalidate any in-flight run [SCAN-11/12]
    setResult(null);
    setError(null);
    setLoading(false);
  }, []);

  const run = useCallback(async (symbol, tf, opts = {}) => {
    const seq = ++runSeqRef.current;
    const isCurrent = () => runSeqRef.current === seq;
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const isForex = opts.assetClass === 'forex' || String(symbol || '').includes('_');
      const mappedTf = mapAiTimeframe(tf || '15m', isForex ? 'forex' : 'crypto');
      let ohlcv;
      if (isForex) {
        // 200 candles so the 50-candle prompt is past indicator warmup.
        const res = await api.get(`/api/market/candles?assetClass=forex&symbol=${encodeURIComponent(symbol)}&timeframe=${encodeURIComponent(mappedTf)}&limit=200`);
        const rows = Array.isArray(res?.candles) ? res.candles : [];
        if (!rows.length) throw new Error(`Failed to fetch candles for ${symbol}`);
        ohlcv = rows.map((c) => [Number(c.open), Number(c.high), Number(c.low), Number(c.close), Number(c.volume) || 0]);
      } else {
        const klData = await fetchBinanceKlines(symbol, mappedTf, 200);
        if (!Array.isArray(klData) || !klData.length) throw new Error(`Failed to fetch klines for ${symbol}`);
        ohlcv = klData.map((c) => [+c[1], +c[2], +c[3], +c[4], +c[5]]);
      }
      const closes = ohlcv.map((c) => c[3]);
      const price = closes[closes.length - 1];
      const rsiAll = calcRSI(closes);
      const { macd: macdAll, signal: signalAll } = calcMACD(closes);
      const n = 50;
      const dp = isForex
        ? (price >= 1000 ? 2 : price >= 10 ? 3 : 5)
        : (price >= 1000 ? 2 : price >= 1 ? 4 : 6);
      const candleTable = ohlcv.slice(-n).map((c, i) => {
        const ri = rsiAll.length - n + i, mi = macdAll.length - n + i;
        return `${i + 1}\t${c[0].toFixed(dp)}\t${c[1].toFixed(dp)}\t${c[2].toFixed(dp)}\t${c[3].toFixed(dp)}\t${rsiAll[ri] != null ? rsiAll[ri].toFixed(2) : '-'}\t${macdAll[mi] != null ? macdAll[mi].toFixed(6) : '-'}\t${signalAll[mi] != null ? signalAll[mi].toFixed(6) : '-'}`;
      }).join('\n');
      const lastRSI = rsiAll.filter((v) => v != null).at(-1) ?? null;
      const lastMACD = macdAll.filter((v) => v != null).at(-1) ?? null;
      const lastSig = signalAll.filter((v) => v != null).at(-1) ?? null;
      const fmtInd = (v, dp) => (v == null ? '—' : v.toFixed(dp));
      const tfLabel = TF_LABELS[tf] || tf;

      const prompt = `You are an expert ${isForex ? 'forex spot and metals' : 'crypto futures'} technical analyst. Analyze ${symbol} on the ${tfLabel} timeframe.
Symbol: ${symbol} | TF: ${tfLabel} | Price: ${price} | RSI(14): ${fmtInd(lastRSI, 2)} | MACD: ${fmtInd(lastMACD, 6)} | Signal: ${fmtInd(lastSig, 6)}${isForex ? ` | Quote currency prices; give entry, take-profit and stop-loss as prices in the same quote currency.` : ''}

Last ${n} candles (# Open High Low Close RSI MACD Signal):
${candleTable}

Respond ONLY in this exact JSON (no markdown):
{"direction":"LONG or SHORT or NEUTRAL","entry":<number>,"tp":<number>,"sl":<number>,"rr":"<e.g. 1:2.3>","confidence":"LOW or MEDIUM or HIGH","reasoning":"<3-5 sentences>"}`;

      const aiData = await api.post('/api/ai/analyze', { prompt });
      if (aiData?.ok === false) throw new Error(aiData.error || 'AI request failed');

      const raw = aiData.result || '';
      let parsed;
      try { parsed = JSON.parse(raw.replace(/```json|```/gi, '').trim()); } catch { throw new Error('Could not parse AI response'); }

      if (isCurrent()) setResult(parsed); // latest run wins [SCAN-12]
      return parsed;
    } catch (e) {
      if (isCurrent()) setError(e);
      throw e;
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, []);

  return { loading, result, error, run, setResult, reset };
}
