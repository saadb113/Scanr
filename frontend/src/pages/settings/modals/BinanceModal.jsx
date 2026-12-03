import { useCallback, useEffect, useState } from 'react';
import { api } from '../../../api/client';
import PasswordField from '../PasswordField';

const BINANCE_API_PAGE = 'https://www.binance.com/en/my/settings/api-management';
const BINANCE_DEMO_PAGE = 'https://demo.binance.com/en/futures';

const SCOPES = [
  { id: 'spot_futures', label: 'Spot + Futures' },
  { id: 'spot', label: 'Spot' },
  { id: 'futures', label: 'Futures', recommended: true },
];

function scopeLabel(id) {
  return SCOPES.find((scope) => scope.id === id)?.label || 'Futures';
}

export default function BinanceModal({ open, onClose, onSaved }) {
  const [config, setConfig] = useState(null);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState('api');
  const [scope, setScope] = useState('futures');
  const [testnet, setTestnet] = useState(true);
  const [apiKey, setApiKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [showKeys, setShowKeys] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setMsg(null);
    try {
      const data = await api.get('/api/binance-store');
      setConfig(data || null);
      setScope(data?.scope || 'futures');
      setTestnet(data ? data.testnet !== false : true);
    } catch (error) {
      setMsg({ ok: false, text: error.message });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setTab('api');
    setShowKeys(false);
    setApiKey('');
    setApiSecret('');
    load();
  }, [open, load]);

  async function testConnection() {
    setTesting(true);
    setMsg(null);
    try {
      const body = { testnet, scope };
      if (apiKey || apiSecret) {
        body.apiKey = apiKey;
        body.apiSecret = apiSecret;
      }
      const data = await api.post('/api/settings/binance/test', body);
      const parts = [];
      if (data.spot) parts.push(`Spot: ${data.spot.ok ? 'OK' : data.spot.error}`);
      if (data.futures) parts.push(`Futures: ${data.futures.ok ? 'OK' : data.futures.error}`);
      setMsg({
        ok: Boolean(data.ok),
        text: `${data.ok ? '✓' : '✗'} ${data.message || parts.join(' · ') || 'Test complete'}`,
      });
      if (data.ok) setShowKeys(true);
    } catch (error) {
      setMsg({ ok: false, text: error.message });
    } finally {
      setTesting(false);
    }
  }

  async function save() {
    setSaving(true);
    setMsg(null);
    try {
      const data = await api.post('/api/settings/binance/save', {
        apiKey,
        apiSecret,
        testnet,
        scope,
      });
      setConfig(data.binance || null);
      setApiKey('');
      setApiSecret('');
      setMsg({ ok: true, text: '✓ Binance credentials saved.' });
      onSaved?.();
    } catch (error) {
      setMsg({ ok: false, text: error.message });
    } finally {
      setSaving(false);
    }
  }

  async function disconnect() {
    if (!window.confirm('Disconnect Binance and delete the saved API key?')) return;
    setSaving(true);
    setMsg(null);
    try {
      await api.del('/api/binance-store');
      setConfig(null);
      setApiKey('');
      setApiSecret('');
      setMsg({ ok: true, text: 'Binance disconnected.' });
      onSaved?.();
    } catch (error) {
      setMsg({ ok: false, text: error.message });
    } finally {
      setSaving(false);
    }
  }

  if (!open) return null;

  const connected = Boolean(config?.connected);

  return (
    <div className="int-modal-bg open" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="int-modal binance-connect-modal">
        <div className="binance-connect-head">
          <button type="button" className="binance-back" onClick={onClose} aria-label="Back">‹</button>
          <div className="binance-connect-title">Connect exchange</div>
          <button type="button" className="int-modal-close" onClick={onClose} aria-label="Close">✕</button>
        </div>

        <div className="int-modal-body binance-connect-body">
          <div className="binance-exchange-row">
            <span className="binance-logo" aria-hidden="true">◆</span>
            <span className="binance-exchange-name">Binance</span>
            <span className="binance-chevron" aria-hidden="true">⌄</span>
          </div>

          <div className="binance-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'fast'}
              className={`binance-tab${tab === 'fast' ? ' active' : ''}`}
              onClick={() => setTab('fast')}
            >
              ⚡ Fast connect
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'api'}
              className={`binance-tab${tab === 'api' ? ' active' : ''}`}
              onClick={() => setTab('api')}
            >
              API key
            </button>
          </div>

          {tab === 'fast' ? (
            <div className="binance-fast-panel">
              <div className="binance-steps">
                <div className="binance-step">
                  <span className="binance-step-num">1</span>
                  <span>Click “Connect with Binance”.</span>
                </div>
                <div className="binance-step">
                  <span className="binance-step-num">2</span>
                  <span>Log in to your Binance account and confirm access.</span>
                </div>
                <div className="binance-step">
                  <span className="binance-step-num">3</span>
                  <span>Scanr receives a read + trade key automatically.</span>
                </div>
              </div>
              <div className="binance-fast-note">
                Fast connect uses Binance’s <strong>Link &amp; Trade Fast API</strong>. It requires Binance
                partner approval (entity KYB, OAuth security review and a Client ID). Scanr is not approved
                for that program yet, so use <strong>API key</strong> below.
              </div>
              <button type="button" className="binance-cta" disabled>
                Fast connect requires Binance approval
              </button>
            </div>
          ) : (
            <div className="binance-api-panel">
              <div className="binance-field-label">Accounts to connect</div>
              <div className="binance-scope">
                {SCOPES.map((item) => (
                  <button
                    type="button"
                    key={item.id}
                    className={`binance-scope-btn${scope === item.id ? ' active' : ''}`}
                    onClick={() => setScope(item.id)}
                  >
                    {item.label}
                    {item.recommended && <span className="binance-recommended">Recommended</span>}
                  </button>
                ))}
              </div>

              <div className="binance-scope-hint">
                Futures is required for strategy trading. Spot can be connected for future features.
              </div>

              <div className="binance-steps">
                <div className="binance-step">
                  <span className="binance-step-num">1</span>
                  <span>
                    Click “Open Binance {testnet ? 'Demo Trading' : 'API Management'}”.
                  </span>
                </div>
                <div className="binance-step">
                  <span className="binance-step-num">2</span>
                  <span>
                    {testnet
                      ? <>Open your profile → <strong>Demo Trading API</strong> → <strong>Create API</strong>.</>
                      : <>Create a <strong>System generated</strong> key, enable <strong>Read</strong> and the permissions you selected, and leave <strong>Withdrawals off</strong>.</>}
                  </span>
                </div>
                <div className="binance-step">
                  <span className="binance-step-num">3</span>
                  <span>Paste the key and secret below, test the connection, then save.</span>
                </div>
              </div>

              <button
                type="button"
                className="binance-cta"
                onClick={() => window.open(testnet ? BINANCE_DEMO_PAGE : BINANCE_API_PAGE, '_blank', 'noopener,noreferrer')}
              >
                Open Binance {testnet ? 'Demo Trading' : 'API Management'} ↗
              </button>

              {connected && (
                <div className="binance-connected">
                  <div>
                    <span className="binance-connected-dot" />
                    <strong>Connected</strong>
                    <span className="binance-connected-meta">
                      {config.apiKeyMasked || '••••'} · {scopeLabel(config.scope)} · {config.testnet !== false ? 'Testnet' : 'Mainnet'}
                    </span>
                  </div>
                  <button type="button" className="binance-disconnect" onClick={disconnect} disabled={saving}>
                    Disconnect
                  </button>
                </div>
              )}

              {config?.lastTestedAt && (
                <div className={`binance-last-test ${config.lastTestOk ? 'ok' : 'fail'}`}>
                  Last test: {config.lastTestOk ? 'OK' : 'Failed'}
                  {config.lastTestMessage ? ` — ${config.lastTestMessage}` : ''}
                </div>
              )}

              <button type="button" className="binance-replace" onClick={() => setShowKeys((value) => !value)}>
                {showKeys ? 'Hide API fields' : connected ? 'Replace API key' : 'Enter API key'}
              </button>

              {(showKeys || !connected) && (
                <div className="binance-key-form">
                  <div className="s-row">
                    <label>API Key</label>
                    <PasswordField
                      value={apiKey}
                      onChange={setApiKey}
                      placeholder={connected ? `Saved: ${config.apiKeyMasked || '••••'}` : 'Binance API key…'}
                    />
                  </div>
                  <div className="s-row">
                    <label>API Secret</label>
                    <PasswordField
                      value={apiSecret}
                      onChange={setApiSecret}
                      placeholder={connected ? 'Leave blank to keep the saved secret' : 'Binance API secret…'}
                    />
                  </div>
                  <div className="filter-toggle-row" style={{ margin: '0.25rem 0 0.6rem 0' }}>
                    <span className="filter-toggle-label">
                      <span className="fdot" style={{ background: '#f59e0b' }} />
                      Use Testnet / Demo
                    </span>
                    <label className="toggle-switch">
                      <input
                        type="checkbox"
                        checked={testnet}
                        onChange={(e) => setTestnet(e.target.checked)}
                      />
                      <span className="slider" />
                    </label>
                  </div>
                  <div className="binance-form-actions">
                    <button type="button" className="binance-secondary" onClick={testConnection} disabled={testing || loading}>
                      {testing ? 'Testing…' : '🔌 Test Connection'}
                    </button>
                    <button type="button" className="binance-save" onClick={save} disabled={saving || loading}>
                      {saving ? 'Saving…' : '💾 Save'}
                    </button>
                  </div>
                </div>
              )}

              {connected && !showKeys && (
                <div className="binance-save-scope">
                  <button type="button" className="binance-save" onClick={save} disabled={saving || loading}>
                    {saving ? 'Saving…' : 'Save account scope'}
                  </button>
                </div>
              )}

              <div className="binance-footnote">
                {testnet
                  ? <>Futures testnet is now <strong>Binance Demo Trading</strong> at demo.binance.com.
                    Create the key under <strong>Profile → Demo Trading API</strong>. Live Binance keys
                    do not work in Demo Trading.</>
                  : <>Scanr only needs <strong>Read</strong> and <strong>Trade</strong> permissions. Never
                    enable withdrawals. Futures keys may also require the Scanr server IP to be whitelisted.</>}
              </div>
            </div>
          )}

          {loading && <div className="binance-loading">Loading Binance settings…</div>}
          {msg && (
            <div className={`binance-msg ${msg.ok ? 'ok' : 'fail'}`}>
              {msg.text}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
