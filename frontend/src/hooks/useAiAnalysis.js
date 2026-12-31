import { useCallback, useRef, useState } from 'react';
import { validateAiLevels } from '../utils/aiTradeLevels';
import { api } from '../api/client';
import { fetchBinanceKlines, TF_TO_BINANCE, TF_LABELS } from '../utils/bybit';
import { macdSeries } from '../utils/indicators';

function calcRSI(arr, p = 14) {
  const out = new Array(arr.length).fill(null);
  if (arr.length < p + 1) return out;
  let g = 0, l = 0;
  for (let i = 1; i <= p; i++) { const d = arr[i] - arr[i - 1]; if (d > 0) g += d; else l -= d; }
  let ag = g / p, al = l / p;
  out[p] = al === 0 ? (ag === 0 ? null : 100) : 100 - 100 / (1 + ag / al); // SCAN-14 flat = null
  for (let i = p + 1; i < arr.length; i++) {
    const d = arr[i] - arr[i - 1];
    ag = (ag * (p - 1) + Math.max(d, 0)) / p;
    al = (al * (p - 1) + Math.max(-d, 0)) / p;
    out[i] = al === 0 ? (ag === 0 ? null : 100) : 100 - 100 / (1 + ag / al);
  }
  return out;
}
// TERM-39: MACD uses the shared SMA-seeded macdSeries (SCAN-15, matches
// backend) — no first-close seeding artefacts in the prompt indicators.
export function dropFormingCandles(rows, now = Date.now()) {
  // rows: {closeTime?, complete?} — drop bars that have not closed yet.
  return (rows || []).filter((c) => {
    if (c && c.complete === false) return false;
    const ct = Number(c?.closeTime);
    return !(ct > 0 && ct > now);
  });
}

// Shared AI-analysis logic for Terminal's sidebar panel and Coin-Detail's
// drawer. Ported from bytRunAI()/bytFetchAIUsage() (terminal.html) — nearly
// byte-identical to coin-detail.html's cdRunAI(), so unified here.
// All accounts have the same unrestricted AI access.
export function useAiAnalysis() {
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  // AI-23: sequence guard — a slow earlier run never overwrites a newer one.
  const runSeqRef = useRef(0);

  const clear = useCallback(() => {
    runSeqRef.current += 1;
    setResult(null);
    setError(null);
    setLoading(false);
  }, []);

  const run = useCallback(async (symbol, tf, opts = {}) => {
    const seq = ++runSeqRef.current;
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const isForex = opts.assetClass === 'forex' || String(symbol || '').includes('_');
      let ohlcv;
      if (isForex) {
        const fxTf = String(tf || '15m').toLowerCase() === '1d' ? '1d' : (String(tf || '15m').toLowerCase().endsWith('m') ? String(tf).toLowerCase() : String(tf || '15m').toLowerCase());
        const res = await api.get(`/api/market/candles?assetClass=forex&symbol=${encodeURIComponent(symbol)}&timeframe=${encodeURIComponent(fxTf)}&limit=250`);
        const rows = dropFormingCandles(Array.isArray(res?.candles) ? res.candles : []);
        if (!rows.length) throw new Error(`Failed to fetch candles for ${symbol}`);
        ohlcv = rows.map((c) => [Number(c.open), Number(c.high), Number(c.low), Number(c.close), Number(c.volume) || 0]);
      } else {
        const interval = TF_TO_BINANCE[tf] || tf;
        const klRaw = await fetchBinanceKlines(symbol, interval, 250);
        // TERM-39: closed candles only — drop the forming bar (close time
        // in the future) so prompt indicators match standard conventions.
        const klData = dropFormingCandles((Array.isArray(klRaw) ? klRaw : []).map((c) => ({ raw: c, closeTime: Number(c[6]) })))
          .map((x) => x.raw);
        if (!klData.length) throw new Error(`Failed to fetch klines for ${symbol}`);
        ohlcv = klData.map((c) => [+c[1], +c[2], +c[3], +c[4], +c[5]]);
      }
      const closes = ohlcv.map((c) => c[3]);
      const price = closes[closes.length - 1];
      const rsiAll = calcRSI(closes);
      const { macd: macdAll, signal: signalAll } = macdSeries(closes);
      const n = 50;
      const dp = isForex
        ? (price >= 1000 ? 2 : price >= 10 ? 3 : 5)
        : (price >= 1000 ? 2 : price >= 1 ? 4 : 6);
      const candleTable = ohlcv.slice(-n).map((c, i) => {
        const ri = rsiAll.length - n + i, mi = macdAll.length - n + i;
        return `${i + 1}\t${c[0].toFixed(dp)}\t${c[1].toFixed(dp)}\t${c[2].toFixed(dp)}\t${c[3].toFixed(dp)}\t${rsiAll[ri] != null ? rsiAll[ri].toFixed(2) : '-'}\t${macdAll[mi] != null ? macdAll[mi].toFixed(6) : '-'}\t${signalAll[mi] != null ? signalAll[mi].toFixed(6) : '-'}`;
      }).join('\n');
      // SCAN-14: unavailable/flat indicators are stated, never masked as 0.
      const lastRSI = rsiAll.filter((v) => v != null).at(-1) ?? null;
      const lastMACD = macdAll.filter((v) => v != null).at(-1) ?? null;
      const lastSig = signalAll.filter((v) => v != null).at(-1) ?? null;
      const fmtInd = (v, dp2) => (v == null ? 'unavailable (flat/insufficient data)' : v.toFixed(dp2));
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

      // AI-22: schema/side validation before the result can be displayed
      // as levels or applied to an order form. AI-23: bind to context.
      const validated = validateAiLevels(parsed, { currentPrice: price });
      if (!validated.ok) throw new Error(validated.error);
      const tagged = {
        ...validated.value,
        context: { symbol, timeframe: tf, at: Date.now(), price },
      };
      if (seq !== runSeqRef.current) return tagged; // superseded run: don't overwrite newer state
      setResult(tagged);
      return tagged;
    } catch (e) {
      if (seq === runSeqRef.current) setError(e);
      throw e;
    } finally {
      if (seq === runSeqRef.current) setLoading(false);
    }
  }, []);

  return { loading, result, error, run, setResult, clear };
}
