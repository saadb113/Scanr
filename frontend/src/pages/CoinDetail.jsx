import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAiAnalysis } from '../hooks/useAiAnalysis';
import { aiResultAppliesTo } from '../utils/aiTradeLevels';
import { useTradingViewWidget } from '../hooks/useTradingViewWidget';
import CoinIcon from '../components/CoinIcon';
import { fetchBinanceTicker24hr, TF_LABELS } from '../utils/bybit';
import './CoinDetail.css';

const TV_CHARTS_KEY = 'SCANR_tv_charts_v1';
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
      const record = { ...data, id };
      const i = d.findIndex((c) => c.id === id);
      if (i >= 0) d[i] = record; else d.push(record);
      localStorage.setItem(TV_CHARTS_KEY, JSON.stringify(d));
      cb(id);
    } catch { cb(String(Date.now())); }
  },
  getChartContent(id, cb) {
    try {
      const d = JSON.parse(localStorage.getItem(TV_CHARTS_KEY) || '[]');
      const c = d.find((x) => x.id === id);
      cb(c ? c.content : null);
    } catch { cb(null); }
  },
};

const AI_TF_OPTIONS = ['1', '3', '5', '15', '30', '45', '60', '240', 'D', 'W', 'M'];

// Coin detail: single-symbol chart + AI analysis, with trading handed off to
// the Binance Terminal (Scanr now trades only on Binance).
export default function CoinDetail() {
  const [searchParams] = useSearchParams();
  const ai = useAiAnalysis();

  const symbol = (searchParams.get('sym') || 'BTCUSDT').toUpperCase();
  const symBase = symbol.replace('USDT', '');

  const [priceInfo, setPriceInfo] = useState({ price: null, pct: null });
  const [aiOpen, setAiOpen] = useState(false);
  const [aiTf, setAiTf] = useState('1');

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
        const d = await fetchBinanceTicker24hr(symbol);
        if (cancelled) return;
        setPriceInfo({ price: parseFloat(d?.lastPrice) || null, pct: parseFloat(d?.priceChangePercent) || 0 });
      } catch { /* ignore */ }
    }
    load();
    const id = setInterval(load, 10000);
    return () => { cancelled = true; clearInterval(id); };
  }, [symbol]);

  // AI-23: symbol/timeframe change invalidates prior AI levels.
  useEffect(() => { ai.clear(); }, [symbol, aiTf]); // eslint-disable-line react-hooks/exhaustive-deps

  async function runAI() {
    try {
      await ai.run(symbol, aiTf);
    } catch { /* error already captured on the hook */ }
  }

  return (
    <div className="coindetail-page">
      <div className="cdet-header">
        <Link to="/scanner" className="cdet-back"><i className="fa-solid fa-arrow-left" /> Scanner</Link>
        <span className="cdet-sym-badge"><CoinIcon symbol={symbol} size={20} />{symBase}/USDT</span>
        <span className="cdet-price-badge">{priceInfo.price != null ? `$${priceInfo.price.toFixed(4)}` : '—'}</span>
        {priceInfo.pct != null && (
          <span className="cdet-pct-badge" style={{ color: priceInfo.pct >= 0 ? 'var(--accent-bull)' : 'var(--accent-red)' }}>
            {priceInfo.pct >= 0 ? '+' : ''}{priceInfo.pct.toFixed(2)}%
          </span>
        )}
        <div className="cdet-nav-links">
          <button type="button" className="cdet-nav-btn ai" onClick={() => setAiOpen(true)}><i className="fa-solid fa-wand-magic-sparkles" /> Analyze</button>
          <Link to={`/terminal?symbol=${symbol}`} className="cdet-nav-btn"><i className="fa-solid fa-arrow-right-arrow-left" /> Trade on Binance</Link>
        </div>
      </div>

      <div className="cdet-body">
        <div className="cdet-chart-area">
          <div id="cdetTvContainer" ref={chartRef} className="cdet-tv-container" />
        </div>
        <div className="cdet-order-col">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '6px 4px' }}>
            <div style={{ fontSize: 11, letterSpacing: '.12em', textTransform: 'uppercase', color: 'var(--text-tertiary)', fontWeight: 700 }}>Binance Terminal</div>
            <div style={{ fontSize: 18, fontWeight: 650, color: 'var(--text-primary)', lineHeight: 1.25 }}>
              Trade {symBase}/USDT on Binance
            </div>
            <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.55, color: 'var(--text-secondary)' }}>
              Open the Terminal to place market or limit orders, set TP/SL and manage your Binance Live or Scanr Demo positions.
            </p>
            <Link
              to={`/terminal?symbol=${symbol}`}
              className="btn btn-primary"
              style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8, height: 38, textDecoration: 'none' }}
            >
              Open {symBase}/USDT in Terminal <i className="fa-solid fa-arrow-right" />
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
              {ai.result.direction !== 'NEUTRAL' && ai.result.entry && ai.result.sl
                && aiResultAppliesTo(ai.result, { symbol, timeframe: aiTf }) && (
                <Link
                  to={`/terminal?symbol=${symbol}`}
                  className="cdet-ai-apply-btn"
                  style={{ textAlign: 'center', textDecoration: 'none', display: 'block' }}
                  onClick={() => {
                    // AI-23: pass the validated levels explicitly via the
                    // Terminal prefill instead of silently dropping them.
                    try {
                      sessionStorage.setItem('bybit_prefill', JSON.stringify({
                        sym: symbol, entry: ai.result.entry, sl: ai.result.sl, tp: ai.result.tp, dir: ai.result.direction,
                      }));
                    } catch { /* Terminal opens without prefill */ }
                  }}
                >
                  ⚡ Open Terminal with these levels
                </Link>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
