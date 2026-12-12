import { useCallback, useEffect, useState } from 'react';
import { api } from '../../../api/client';
import TradingViewWebhookCard from './TradingViewWebhookCard';
import { useConfirm } from '../../../components/ConfirmDialog';

const CARDS = [
  { id: 'bybit', icon: 'fa-bolt', name: 'Bybit', group: 'Exchanges', desc: 'Derivatives trading' },
  { id: 'binance', icon: 'fa-coins', name: 'Binance Futures', group: 'Exchanges', desc: 'USDⓈ-M futures' },
  { id: 'discord', icon: 'fa-comment-dots', name: 'Discord', group: 'Alerts', desc: 'Trade alerts in a channel' },
  { id: 'telegram', icon: 'fa-paper-plane', name: 'Telegram', group: 'Alerts', desc: 'Alerts in your chat' },
  { id: 'tradingview', icon: 'fa-satellite-dish', name: 'TradingView', group: 'Automation', desc: 'Webhook signals' },
];
const GROUPS = ['Exchanges', 'Alerts', 'Automation'];

export default function IntegrationsTab({ onOpenModal, onEditProvider }) {
  const { confirm } = useConfirm();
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
    const ok = await confirm({
      title: `Remove "${p.label}"?`,
      message: 'Scanr forgets this AI connection. You can add it again later.',
      confirmLabel: 'Remove connection',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      const j = await api.del(`/api/ai/providers/${p._id}`);
      if (!j.ok) throw new Error(j.error || 'Delete failed');
      await loadProviders();
      flash({ ok: true, text: 'Provider removed.' });
    } catch (e) { flash({ ok: false, text: e.message }); }
  }

  const connectedCount = CARDS.filter((card) => status[card.id]).length;

  return (
    <div className="int-page">
      <section className="int-hero">
        <div>
          <div className="int-eyebrow">Connections</div>
          <h2 className="int-title">Wire Scanr to your stack.</h2>
          <p className="int-sub">Connect exchanges for live data and orders, then route alerts and AI through one place.</p>
        </div>
        <div className="int-score">
          <strong>{connectedCount}<span>/{CARDS.length}</span></strong>
          <span>connected</span>
        </div>
      </section>

      <div className="int-groups">
        {GROUPS.map((group) => {
          const items = CARDS.filter((card) => card.group === group);
          const live = items.filter((card) => status[card.id]).length;
          return (
            <section className="int-group" key={group}>
              <div className="int-group-head">
                <span className="int-group-title">{group}</span>
                <span className="int-group-count">{live}/{items.length}</span>
              </div>
              <div className="int-rows">
                {items.map((c) => (
                  <button
                    type="button"
                    className="int-row"
                    key={c.id}
                    onClick={() => {
                      if (c.id === 'tradingview') {
                        document.getElementById('tradingview-webhook-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                      } else {
                        onOpenModal(c.id);
                      }
                    }}
                  >
                    <span className="int-row-icon"><i className={`fa-solid ${c.icon}`} /></span>
                    <span className="int-row-body">
                      <strong>{c.name}</strong>
                      <small>{c.desc}</small>
                    </span>
                    <span className={`int-status ${status[c.id] ? 'connected' : 'not-set'}`}>
                      {status[c.id] ? 'Connected' : 'Not set'}
                    </span>
                    <i className="fa-solid fa-chevron-right int-row-chevron" aria-hidden="true" />
                  </button>
                ))}
              </div>
            </section>
          );
        })}
      </div>

      {/* ── AI providers ── */}
      <section className="int-panel">
        <div className="int-panel-head">
          <div>
            <div className="int-panel-title"><i className="fa-solid fa-microchip" /> AI providers</div>
            <div className="int-panel-sub">The default model powers Build with AI and the scanner's analysis.</div>
          </div>
          <button
            className="aip-add-btn"
            onClick={() => onEditProvider?.(null)}
            type="button"
          >
            <i className="fa-solid fa-plus" /> Connect provider
          </button>
        </div>

        {providersLoading ? (
          <div style={{ fontSize: 12, color: '#94a0b4', padding: '0.6rem 0' }}>Loading providers…</div>
        ) : providers.length === 0 ? (
          <div className="aip-empty">
            <div style={{ fontSize: 18, marginBottom: 6, color: 'var(--accent-300)' }}><i className="fa-solid fa-microchip" /></div>
            <div style={{ color: '#9aa3b5', fontWeight: 600, fontSize: 13 }}>No AI model connected</div>
            <div style={{ fontSize: 12, color: '#94a0b4', marginTop: 2 }}>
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
                    {p.isManaged && <span className="aip-badge free">Free</span>}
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
                {p.isManaged ? (
                  <span className="aip-managed"><i className="fa-solid fa-lock" /> Included</span>
                ) : (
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
                )}
              </div>
            ))}
          </div>
        )}

        {providerMsg && (
          <span style={{ fontSize: '0.82rem', color: providerMsg.ok ? '#48bb78' : '#f87171', fontWeight: 600, marginTop: '0.5rem', display: 'inline-block' }}>
            {providerMsg.text}
          </span>
        )}
      </section>

      <TradingViewWebhookCard />

      <section className="int-panel int-panel-sm">
        <div className="int-panel-head">
          <div>
            <div className="int-panel-title"><i className="fa-solid fa-arrow-right-arrow-left" /> Default trading exchange</div>
            <div className="int-panel-sub">New strategies start on this exchange; each strategy can override it.</div>
          </div>
        </div>
        <div className="int-exchange-row">
          <select className="int-select" value={exchange} onChange={(e) => saveExchange(e.target.value)}>
            <option value="bybit">Bybit</option>
            <option value="binance">Binance Futures</option>
          </select>
          {exchangeMsg && <span className={`int-inline-msg ${exchangeMsg.ok ? 'ok' : 'bad'}`}>{exchangeMsg.text}</span>}
        </div>
      </section>
    </div>
  );
}
