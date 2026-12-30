import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAiAnalysis } from '../hooks/useAiAnalysis';
import { useTradingViewWidget } from '../hooks/useTradingViewWidget';
import CoinIcon from '../components/CoinIcon';
import { fetchBinanceTicker24hr, TF_LABELS } from '../utils/bybit';
import { api } from '../api/client';
import { resolveCoinSymbol, formatScannerPrice } from '../components/scanner/scannerLogic';
import './CoinDetail.css';

const TV_CHARTS_KEY = 'SCANR_tv_charts_v1';
const TV_CHARTS_MAX = 20;
let tvSaveErrorListener = null; // component surfaces save failures [SCAN-11]
const tvSaveLoadAdapter = {
  getAllCharts(cb) {
    try {
      const d = JSON.parse(localStorage.getItem(TV_CHARTS_KEY) || '[]');
      cb(d.map((c) => ({ id: c.id, name: c.name, symbol: c.symbol, resolution: c.resolution, timestamp: c.timestamp })));
    } catch { cb([]); }
  },
  removeChart(id, cb) {
    try {
      const d = JSON.parse(localStorage.getItem(TV_CHARTS_KEY) || '[]');
      localStorage.setItem(TV_CHARTS_KEY, JSON.stringify(d.filter((c) => c.id !== id)));
      cb();
    } catch { cb(); }
  },
  saveChart(data, cb) {
    try {
      const d = JSON.parse(localStorage.getItem(TV_CHARTS_KEY) || '[]');
      const id = (data.id != null && data.id !== '') ? String(data.id) : String(Date.now());
      const record = { ...data, id, timestamp: Date.now() };
      const i = d.findIndex((c) => c.id === id);
      if (i >= 0) d[i] = record; else d.push(record);
      // Cap the stored list, evicting oldest, and say so. [SCAN-11]
      let evicted = 0;
      while (d.length > TV_CHARTS_MAX) { d.shift(); evicted += 1; }
      localStorage.setItem(TV_CHARTS_KEY, JSON.stringify(d));
      if (evicted) tvSaveErrorListener?.(`Chart list full: removed ${evicted} oldest saved chart(s).`);
      cb(id);
    } catch (e) {
      // Never report fake success: surface the failure and pass no id.
      tvSaveErrorListener?.(`Could not save chart layout: ${e.message || 'storage unavailable'}`);
      cb(null);
    }
  },
  getChartContent(id, cb) {
    try {
      const d = JSON.parse(localStorage.getItem(TV_CHARTS_KEY) || '[]');
      const c = d.find((x) => x.id === id);
      cb(c ? c.content : null);
    } catch { cb(null); }
  },
};

const AI_TF_OPTIONS = ['1', '3', '5', '15', '30', '60', '240', 'D', 'W', 'M']; // no 45m: unsupported by both venues [SCAN-12]

// Coin detail: single-symbol chart + AI analysis, with trading handed off to
// the Binance Terminal (Scanr now trades only on Binance).
export default function CoinDetail() {
  const [searchParams] = useSearchParams();
  const ai = useAiAnalysis();

  const resolved = resolveCoinSymbol(searchParams.get('sym') || 'BTCUSDT');
  const symbol = resolved?.symbol || 'BTCUSDT';
  const isForex = resolved?.assetClass === 'forex';
  const symBase = resolved?.base || 'BTC';
  const quoteLabel = resolved?.quote || 'USDT';

  const [priceInfo, setPriceInfo] = useState({ price: null, pct: null });
  const [aiOpen, setAiOpen] = useState(false);
  const [aiTf, setAiTf] = useState('15'); // sensible default, not 1m [SCAN-11]
  const [saveError, setSaveError] = useState('');
  useEffect(() => {
    tvSaveErrorListener = setSaveError;
    return () => { tvSaveErrorListener = null; };
  }, []);
  // AI result belongs to one symbol/timeframe only. [SCAN-11]
  useEffect(() => { ai.reset(); }, [symbol, aiTf]); // eslint-disable-line react-hooks/exhaustive-deps

  const chartRef = useRef(null);
  const tvOptions = useMemo(() => ({
    autosize: true,
    enable_publishing: false,
    save_load_adapter: tvSaveLoadAdapter,
    auto_save_delay: 5,
    charts_storage_api_version: '1.1',
    interval: '60',
  }), []);
  useTradingViewWidget(chartRef, symbol, tvOptions);

  useEffect(() => { document.title = `${symBase} — Coin Detail`; }, [symBase]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        if (isForex) {
          const res = await api.get(`/api/market/tickers?symbols=${encodeURIComponent(symbol)}`);
          const t = res?.tickers?.[0];
          if (cancelled) return;
          const pct = Number(t?.sessionChangePct);
          setPriceInfo({
            price: Number(t?.price) > 0 ? Number(t.price) : null,
            pct: Number.isFinite(pct) ? pct : null, // missing shows —, never 0.00% [SCAN-11]
          });
          return;
        }
        const d = await fetchBinanceTicker24hr(symbol);
        if (cancelled) return;
        const pct = parseFloat(d?.priceChangePercent);
        setPriceInfo({
          price: parseFloat(d?.lastPrice) || null,
          pct: Number.isFinite(pct) ? pct : null,
        });
      } catch {
        if (!cancelled) setPriceInfo({ price: null, pct: null });
      }
    }
    load();
    const id = setInterval(load, 10000);
    return () => { cancelled = true; clearInterval(id); };
  }, [symbol, isForex]);

  async function runAI() {
    try {
      await ai.run(symbol, aiTf, { assetClass: isForex ? 'forex' : 'crypto' });
    } catch { /* error already captured on the hook */ }
  }

  return (
    <div className="coindetail-page">
      <div className="cdet-header">
        <Link to="/scanner" className="cdet-back"><i className="fa-solid fa-arrow-left" /> Scanner</Link>
        <span className="cdet-sym-badge"><CoinIcon symbol={symbol} size={20} />{symBase}/{quoteLabel}</span>
        <span className="cdet-price-badge">{priceInfo.price != null ? formatScannerPrice(priceInfo.price, { isForex, symbol }) : '—'}</span>
        {priceInfo.pct == null ? (
          <span className="cdet-pct-badge" title={isForex ? 'Session change unavailable' : '24h change unavailable'}>—</span>
        ) : (
          <span className="cdet-pct-badge" style={{ color: priceInfo.pct >= 0 ? 'var(--accent-bull)' : 'var(--accent-red)' }}>
            {priceInfo.pct >= 0 ? '+' : ''}{priceInfo.pct.toFixed(2)}%
          </span>
        )}
        <div className="cdet-nav-links">
          <button type="button" className="cdet-nav-btn ai" onClick={() => setAiOpen(true)}><i className="fa-solid fa-wand-magic-sparkles" /> Analyze</button>
          <Link to={`/terminal?symbol=${symbol}`} className="cdet-nav-btn"><i className="fa-solid fa-arrow-right-arrow-left" /> Trade on Binance</Link>
        </div>
      </div>

      {!resolved && <div className="cdet-ai-error" role="alert">Unknown symbol “{searchParams.get('sym')}” — showing BTCUSDT.</div>}
      {saveError && <div className="cdet-ai-error" role="alert">{saveError}</div>}
      <div className="cdet-body">
        <div className="cdet-chart-area">
          <div id="cdetTvContainer" ref={chartRef} className="cdet-tv-container" />
        </div>
        <div className="cdet-order-col">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '6px 4px' }}>
            <div style={{ fontSize: 11, letterSpacing: '.12em', textTransform: 'uppercase', color: 'var(--text-tertiary)', fontWeight: 700 }}>Binance Terminal</div>
            <div style={{ fontSize: 18, fontWeight: 650, color: 'var(--text-primary)', lineHeight: 1.25 }}>
              Trade {symBase}/{quoteLabel} on Binance
            </div>
            <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.55, color: 'var(--text-secondary)' }}>
              Open the Terminal to place market or limit orders, set TP/SL and manage your Binance Live or Scanr Demo positions.
            </p>
            <Link
              to={`/terminal?symbol=${symbol}`}
              className="btn btn-primary"
              style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8, height: 38, textDecoration: 'none' }}
            >
              Open {symBase}/{quoteLabel} in Terminal <i className="fa-solid fa-arrow-right" />
            </Link>
            <Link to="/settings" style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>
              Binance keys are managed in Settings → Integrations
            </Link>
          </div>
        </div>
      </div>

      {/* AI Analyze drawer */}
      <div className={`cdet-ai-overlay ${aiOpen ? 'open' : ''}`} onClick={() => setAiOpen(false)} />
      <div className={`cdet-ai-drawer ${aiOpen ? 'open' : ''}`}>
        <div className="cdet-ai-drawer-hd">
          <span className="cdet-ai-drawer-title"><i className="fa-solid fa-wand-magic-sparkles" /> AI Analysis</span>
          <select className="cdet-ai-tf-sel" value={aiTf} onChange={(e) => setAiTf(e.target.value)}>
            {AI_TF_OPTIONS.map((tf) => <option key={tf} value={tf}>{TF_LABELS[tf] || tf}</option>)}
          </select>
          <button type="button" className="cdet-ai-close-x" onClick={() => setAiOpen(false)}>✕</button>
        </div>
        <button type="button" className="cdet-ai-run-btn" disabled={ai.loading} onClick={runAI}>
          {ai.loading ? 'Analyzing…' : 'Analyze with AI'}
        </button>
        <div className="cdet-ai-body">
          {!ai.result && !ai.loading && !ai.error && <div className="cdet-ai-placeholder">Select a timeframe and click Analyze</div>}
          {ai.loading && <div className="cdet-ai-placeholder">Fetching candle data…</div>}
          {ai.error && !ai.loading && <div className="cdet-ai-error">Error: {ai.error.message}</div>}
          {ai.result && !ai.loading && (
            <>
              <div className="cdet-ai-result-card">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.4rem' }}>
                  <span style={{ fontSize: '1.05rem', fontWeight: 900, color: ai.result.direction === 'LONG' ? 'var(--accent-bull)' : ai.result.direction === 'SHORT' ? 'var(--accent-red)' : 'var(--accent-amber)' }}>{ai.result.direction}</span>
                  <span className="cdet-ai-conf">{ai.result.confidence} CONFIDENCE</span>
                </div>
                <div className="cdet-ai-grid">
                  <div className="cdet-ai-cell"><div>ENTRY</div><div>{ai.result.entry ?? '—'}</div></div>
                  <div className="cdet-ai-cell"><div>R:R</div><div style={{ color: 'var(--accent-amber)' }}>{ai.result.rr ?? '—'}</div></div>
                  <div className="cdet-ai-cell"><div>TAKE PROFIT</div><div style={{ color: 'var(--accent-bull)' }}>{ai.result.tp ?? '—'}</div></div>
                  <div className="cdet-ai-cell"><div>STOP LOSS</div><div style={{ color: 'var(--accent-red)' }}>{ai.result.sl ?? '—'}</div></div>
                </div>
              </div>
              <div className="cdet-ai-reasoning"><div className="cdet-ai-reasoning-head">Reasoning</div>{ai.result.reasoning}</div>
              {ai.result.direction !== 'NEUTRAL' && ai.result.entry && ai.result.sl && (
                <Link to={`/terminal?symbol=${symbol}`} className="cdet-ai-apply-btn" style={{ textAlign: 'center', textDecoration: 'none', display: 'block' }}>
                  ⚡ Open Terminal to trade
                </Link>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
