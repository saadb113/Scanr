import { useCallback, useEffect, useState } from 'react';
import { api } from '../../../api/client';
import PasswordField from '../PasswordField';
import { useConfirm } from '../../../components/ConfirmDialog';
import '../Settings.css';

const BINANCE_API_PAGE = 'https://www.binance.com/en/my/settings/api-management';

// Binance Live connection modal. Binance Demo Trading (testnet) was removed;
// risk-free trading uses the per-user Scanr Demo account instead.
export default function BinanceModal({ open, onClose, onSaved }) {
  const { confirm } = useConfirm();
  const [config, setConfig] = useState(null);
  const [loading, setLoading] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setMsg(null);
    try {
      const data = await api.get('/api/binance-store');
      setConfig(data || null);
    } catch (error) {
      setMsg({ ok: false, text: error.message });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setApiKey('');
    setApiSecret('');
    load();
  }, [open, load]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  async function testConnection() {
    setTesting(true);
    setMsg(null);
    try {
      const body = { scope: 'spot_futures' };
      if (apiKey || apiSecret) {
        body.apiKey = apiKey;
        body.apiSecret = apiSecret;
      }
      const data = await api.post('/api/settings/binance/test', body);
      setMsg({
        ok: Boolean(data.ok),
        text: `${data.ok ? '✓' : '✕'} ${data.message || 'Test complete'}`,
      });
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
        scope: 'spot_futures',
      });
      setConfig(data.binance || null);
      setApiKey('');
      setApiSecret('');
      setMsg({ ok: true, text: '✓ Binance Live credentials saved.' });
      onSaved?.();
    } catch (error) {
      setMsg({ ok: false, text: error.message });
    } finally {
      setSaving(false);
    }
  }

  async function disconnect() {
    const ok = await confirm({
      title: 'Disconnect Binance?',
      message: 'The saved API key is deleted from Scanr. Your Binance account and positions are not changed.',
      confirmLabel: 'Disconnect',
      tone: 'danger',
    });
    if (!ok) return;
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
      <div className="int-modal binance-connect-modal" role="dialog" aria-modal="true" aria-label="Connect Binance Live">
        <div className="binance-connect-head">
          <button type="button" className="binance-back" onClick={onClose} aria-label="Back">‹</button>
          <div className="binance-connect-title">Connect Binance Live</div>
          <button type="button" className="int-modal-close" onClick={onClose} aria-label="Close">✕</button>
        </div>

        <div className="int-modal-body binance-connect-body">
          <div className="binance-exchange-row">
            <span className="binance-logo" aria-hidden="true">◆</span>
            <span className="binance-exchange-name">Binance</span>
            <span className="binance-live-chip">Live account · real funds</span>
          </div>

          <div className="binance-api-panel">
            <div className="binance-steps">
              <div className="binance-step">
                <span className="binance-step-num">1</span>
                <span>Click “Open Binance API Management”.</span>
              </div>
              <div className="binance-step">
                <span className="binance-step-num">2</span>
                <span>Create a <strong>System generated</strong> key, enable <strong>Read</strong>, <strong>Spot</strong> and <strong>Futures</strong>, and leave <strong>Withdrawals off</strong>.</span>
              </div>
              <div className="binance-step">
                <span className="binance-step-num">3</span>
                <span>Paste the live key and secret below, test the connection, then save.</span>
              </div>
            </div>

            <button
              type="button"
              className="binance-cta"
              onClick={() => window.open(BINANCE_API_PAGE, '_blank', 'noopener,noreferrer')}
            >
              Open Binance API Management ↗
            </button>

            {connected && (
              <div className="binance-connected">
                <div>
                  <span className="binance-connected-dot" />
                  <strong>Connected</strong>
                  <span className="binance-connected-meta">
                    {config.apiKeyMasked || '••••••••'} · {config.scope === 'spot_futures' ? 'Spot + Futures' : config.scope === 'spot' ? 'Spot' : 'Futures'} · Live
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

            <div className="binance-key-form">
              <div className="s-row">
                <label htmlFor="bin-api-key">API Key</label>
                <PasswordField
                  ariaLabel="Binance API key"
                  value={apiKey}
                  onChange={setApiKey}
                  placeholder={connected ? `Saved: ${config.apiKeyMasked || '••••••••'}` : 'Binance live API key…'}
                />
              </div>
              <div className="s-row">
                <label htmlFor="bin-api-secret">API Secret</label>
                <PasswordField
                  ariaLabel="Binance API secret"
                  value={apiSecret}
                  onChange={setApiSecret}
                  placeholder={connected ? 'Leave blank to keep the saved secret' : 'Binance live API secret…'}
                />
              </div>
              <div className="binance-form-actions">
                <button type="button" className="binance-secondary" onClick={testConnection} disabled={testing || loading}>
                  {testing ? 'Testing…' : 'Test Connection'}
                </button>
                <button type="button" className="binance-save" onClick={save} disabled={saving || loading}>
                  {saving ? 'Saving…' : 'Save'}
                </button>
              </div>
            </div>

            <div className="binance-footnote">
              One API key/secret pair can trade <strong>Spot and Futures</strong> on your live Binance account. Enable Read and
              trading permissions for both markets; the terminal uses the same key. Never enable withdrawals.
              Live keys may also require the Scanr server IP to be whitelisted. Want to practise first? Create the
              free Scanr demo account from Settings instead.
            </div>
          </div>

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
