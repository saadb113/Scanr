import { useCallback, useEffect, useState } from 'react';
import { api } from '../../../api/client';
import TradingViewWebhookCard from './TradingViewWebhookCard';

const CARDS = [
  { id: 'bybit', icon: '⚡', name: 'Bybit' },
  { id: 'binance', name: 'Binance Futures', icon: '🟡' },
  { id: 'discord', icon: '💬', name: 'Discord' },
  { id: 'telegram', icon: '✈️', name: 'Telegram' },
  { id: 'tradingview', icon: '📡', name: 'TradingView Webhook' },
];

export default function IntegrationsTab({ onOpenModal, onEditProvider }) {
  const [status, setStatus] = useState({});
  const [providers, setProviders] = useState([]);
  const [providersLoading, setProvidersLoading] = useState(true);
  const [providerMsg, setProviderMsg] = useState(null);
  const [testingId, setTestingId] = useState(null);
  const [exchange, setExchange] = useState('bybit');
  const [exchangeMsg, setExchangeMsg] = useState(null);

  const loadProviders = useCallback(async () => {
    setProvidersLoading(true);
    try {
      const j = await api.get('/api/ai/providers');
      if (j.ok) setProviders(j.providers || []);
    } catch { /* the section just stays empty */ }
    setProvidersLoading(false);
  }, []);

  const loadStatuses = useCallback(async () => {
    try {
      const [bybitJ, binanceJ, discJ, tgJ, tvJ] = await Promise.all([
        api.get('/api/bybit-store').catch(() => ({})),
        api.get('/api/binance-store').catch(() => ({})),
        api.get('/api/discord/config').catch(() => ({})),
        api.get('/api/telegram/config').catch(() => ({})),
        api.get('/api/tradingview/webhook').catch(() => ({})),
      ]);
      setStatus({
        bybit: !!(bybitJ?.mainnet?.apiKey || bybitJ?.testnet?.apiKey),
        binance: !!binanceJ?.connected,
        discord: !!discJ?.webhookUrl,
        telegram: !!(tgJ?.telegram?.chatId),
        tradingview: !!tvJ?.webhook?.enabled,
      });
    } catch (e) { console.warn('loadIntegrationStatuses', e); }

    api.get('/api/settings').then((s) => setExchange(s?.defaultExchange === 'binance' ? 'binance' : 'bybit')).catch(() => {});
  }, []);

  useEffect(() => { loadStatuses(); loadProviders(); }, [loadStatuses, loadProviders]);

  async function saveExchange(value) {
    setExchange(value);
    try {
      await api.post('/api/settings', { defaultExchange: value });
      setExchangeMsg({ ok: true, text: `✓ Saved (${value})` });
    } catch {
      setExchangeMsg({ ok: false, text: '✗ Save failed' });
    }
    setTimeout(() => setExchangeMsg(null), 2000);
  }

  function flash(msg) {
    setProviderMsg(msg);
    setTimeout(() => setProviderMsg(null), 4000);
  }

  async function makeDefault(id) {
    try {
      const j = await api.post(`/api/ai/providers/${id}/default`);
      if (!j.ok) throw new Error(j.error || 'Failed');
      await loadProviders();
      flash({ ok: true, text: 'Default provider updated.' });
    } catch (e) { flash({ ok: false, text: e.message }); }
  }

  async function testProvider(id) {
    setTestingId(id);
    try {
      const j = await api.post('/api/ai/providers/test', { _id: id });
      flash(j.ok
        ? { ok: true, text: `✓ ${j.message}${j.latencyMs ? ` · ${j.latencyMs}ms` : ''}` }
        : { ok: false, text: `✗ ${j.error || 'Test failed'}` });
      await loadProviders();
    } catch (e) {
      flash({ ok: false, text: `✗ ${e.message}` });
    } finally { setTestingId(null); }
  }

  async function removeProvider(p) {
    if (!window.confirm(`Remove the AI connection "${p.label}"?`)) return;
    try {
      const j = await api.del(`/api/ai/providers/${p._id}`);
      if (!j.ok) throw new Error(j.error || 'Delete failed');
      await loadProviders();
      flash({ ok: true, text: 'Provider removed.' });
    } catch (e) { flash({ ok: false, text: e.message }); }
  }

  return (
    <div>
      <div style={{ fontSize: '0.82rem', color: '#6b7897', marginBottom: '1.1rem' }}>Connect external services to unlock notifications and AI analysis.</div>
      <div className="int-grid">
        {CARDS.map((c) => (
          <div className="int-card" key={c.id}>
            <div className="int-icon">{c.icon}</div>
            <div className="int-name">{c.name}</div>
            <div className={`int-status ${status[c.id] ? 'connected' : 'not-set'}`}>
              {status[c.id] ? 'Connected ✅' : (c.id === 'discord' || c.id === 'telegram' || c.id === 'tradingview' ? 'Not set ⚪' : 'Not configured ⚪')}
            </div>
            <button
              className="int-cfg-btn"
              onClick={() => {
                if (c.id === 'tradingview') {
                  document.getElementById('tradingview-webhook-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                } else {
                  onOpenModal(c.id);
                }
              }}
            >
              Configure
            </button>
          </div>
        ))}
      </div>

      {/* ── AI providers ── */}
      <div className="sp-card" style={{ marginTop: '1.2rem' }}>
        <div className="sp-card-title" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.6rem' }}>
          <span>🤖 AI Providers</span>
          <button
            className="aip-add-btn"
            onClick={() => onEditProvider?.(null)}
            type="button"
          >
            + Connect provider
          </button>
        </div>

        <div style={{ fontSize: 12, color: '#6b7897', lineHeight: 1.6, margin: '0.35rem 0 0.75rem' }}>
          Connect any AI model with an API key and base URL — OpenAI, OpenRouter, Groq, DeepSeek, Kimi, GLM,
          Claude, a local Ollama server, or anything else that speaks the same API. The default one is used by
          <strong style={{ color: '#9aa3b5' }}> Build with AI</strong> and the scanner's AI analysis.
        </div>

        {providersLoading ? (
          <div style={{ fontSize: 12, color: '#6b7897', padding: '0.6rem 0' }}>Loading providers…</div>
        ) : providers.length === 0 ? (
          <div className="aip-empty">
            <div style={{ fontSize: 22, marginBottom: 4 }}>🤖</div>
            <div style={{ color: '#9aa3b5', fontWeight: 600, fontSize: 13 }}>No AI model connected</div>
            <div style={{ fontSize: 12, color: '#6b7897', marginTop: 2 }}>
              Add a provider to start chatting with the strategy copilot.
            </div>
            <button className="aip-add-btn" style={{ marginTop: '0.6rem' }} onClick={() => onEditProvider?.(null)} type="button">
              + Connect your first provider
            </button>
          </div>
        ) : (
          <div className="aip-list">
            {providers.map((p) => (
              <div className="aip-row" key={p._id}>
                <div className="aip-row-main">
                  <div className="aip-row-title">
                    <strong>{p.label}</strong>
                    {p.isDefault && <span className="aip-badge default">Default</span>}
                    {p.lastTestOk === true && <span className="aip-badge ok">Verified</span>}
                    {p.lastTestOk === false && <span className="aip-badge bad">Test failed</span>}
                  </div>
                  <div className="aip-row-sub">
                    <code>{p.model}</code>
                    <span>·</span>
                    <span>{p.baseUrl}</span>
                    <span>·</span>
                    <span>{p.apiStyle === 'anthropic' ? 'Anthropic API' : 'OpenAI-compatible'}</span>
                    {p.hasKey && <><span>·</span><span className="mono">{p.apiKeyMasked}</span></>}
                  </div>
                  {p.lastTestOk === false && p.lastTestMessage && (
                    <div className="aip-row-err">{p.lastTestMessage}</div>
                  )}
                </div>
                <div className="aip-row-actions">
                  <button type="button" className="aip-btn" onClick={() => testProvider(p._id)} disabled={testingId === p._id}>
                    {testingId === p._id ? '…' : 'Test'}
                  </button>
                  {!p.isDefault && (
                    <button type="button" className="aip-btn" onClick={() => makeDefault(p._id)}>Default</button>
                  )}
                  <button type="button" className="aip-btn" onClick={() => onEditProvider?.(p)}>Edit</button>
                  <button type="button" className="aip-btn danger" onClick={() => removeProvider(p)}>Remove</button>
                </div>
              </div>
            ))}
          </div>
        )}

        {providerMsg && (
          <span style={{ fontSize: '0.82rem', color: providerMsg.ok ? '#48bb78' : '#f87171', fontWeight: 600, marginTop: '0.5rem', display: 'inline-block' }}>
            {providerMsg.text}
          </span>
        )}
      </div>

      <TradingViewWebhookCard />

      <div className="sp-card" style={{ marginTop: '1.2rem', maxWidth: 520 }}>
        <div className="sp-card-title">Default Trading Exchange</div>
        <div className="s-row">
          <label>Preferred Exchange</label>
          <select className="s-input-full" style={{ maxWidth: 260 }} value={exchange} onChange={(e) => saveExchange(e.target.value)}>
            <option value="bybit">Bybit</option>
            <option value="binance" disabled>Binance Futures (execution coming next)</option>
          </select>
        </div>
        <div style={{ fontSize: 11, color: '#6b7897', lineHeight: 1.6, marginTop: 8 }}>
          Binance keys can be connected and tested now. Live Binance order execution is wired separately;
          strategies continue to execute on Bybit until that adapter is enabled.
        </div>
        {exchangeMsg && <span style={{ fontSize: '0.82rem', color: exchangeMsg.ok ? '#48bb78' : '#f87171', fontWeight: 600, marginTop: '0.4rem', display: 'inline-block' }}>{exchangeMsg.text}</span>}
      </div>
    </div>
  );
}
