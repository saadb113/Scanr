import { useCallback, useEffect, useState } from 'react';
import { api } from '../../../api/client';
import { useConfirm } from '../../../components/ConfirmDialog';

const EXAMPLE_BUY = `{
  "action": "buy",
  "symbol": "{{ticker}}",
  "signal": "squeeze"
}`;

const EXAMPLE_CLOSE = `{
  "action": "close",
  "symbol": "{{ticker}}",
  "signal": "squeeze-exit"
}`;

export default function TradingViewWebhookCard() {
  const { confirm } = useConfirm();
  const [config, setConfig] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.get('/api/tradingview/webhook');
      setConfig(data.webhook || null);
    } catch (error) {
      setMsg({ ok: false, text: error.message });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  function update(key, value) {
    setConfig((current) => (current ? { ...current, [key]: value } : current));
  }

  async function save() {
    if (!config) return;
    setSaving(true);
    setMsg(null);
    try {
      const data = await api.post('/api/tradingview/webhook', {
        enabled: config.enabled,
        mode: config.mode,
        defaultSymbol: config.defaultSymbol,
        defaultQty: config.defaultQty,
        maxQty: config.maxQty,
      });
      setConfig(data.webhook || config);
      setMsg({ ok: true, text: 'Webhook settings saved.' });
    } catch (error) {
      setMsg({ ok: false, text: error.message });
    } finally {
      setSaving(false);
    }
  }

  async function rotate() {
    const ok = await confirm({
      title: 'Rotate the webhook token?',
      message: 'Every TradingView alert using the old URL stops working until you paste the new URL there.',
      confirmLabel: 'Rotate token',
      tone: 'danger',
    });
    if (!ok) return;
    setSaving(true);
    setMsg(null);
    try {
      const data = await api.post('/api/tradingview/webhook/rotate');
      setConfig(data.webhook || config);
      setMsg({ ok: true, text: 'New webhook URL generated. Update your TradingView alerts.' });
    } catch (error) {
      setMsg({ ok: false, text: error.message });
    } finally {
      setSaving(false);
    }
  }

  async function copyUrl() {
    if (!config?.url) return;
    try {
      await navigator.clipboard.writeText(config.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setMsg({ ok: false, text: 'Could not copy. Select the URL manually.' });
    }
  }

  if (loading) {
    return <div className="int-panel"><div className="int-panel-title"><i className="fa-solid fa-satellite-dish" /> TradingView webhook</div><div style={{ fontSize: 12, color: 'var(--text-tertiary)', padding: '0.5rem 0' }}>Loading…</div></div>;
  }

  if (!config) {
    return <div className="int-panel"><div className="int-panel-title"><i className="fa-solid fa-satellite-dish" /> TradingView webhook</div><div style={{ fontSize: 12, color: 'var(--bear-500)' }}>{msg?.text || 'Could not load webhook settings.'}</div></div>;
  }

  return (
    <div className="int-panel tv-webhook-card" id="tradingview-webhook-card" style={{ scrollMarginTop: '150px' }}>
      <div className="int-panel-head">
        <div>
          <div className="int-panel-title"><i className="fa-solid fa-satellite-dish" /> TradingView webhook</div>
          <div className="int-panel-sub">Send alerts from any TradingView indicator into Scanr.</div>
        </div>
        <span className={`int-status ${config.enabled ? 'connected' : 'not-set'}`} style={{ fontSize: 11 }}>
          {config.enabled ? 'Enabled' : 'Disabled'}
        </span>
      </div>

      <p style={{ fontSize: 12, color: 'var(--tv-muted)', lineHeight: 1.65, margin: '0.35rem 0 0.9rem' }}>
        Use any TradingView indicator that Scanr doesn&apos;t have a block for. Create a TradingView alert,
        paste the webhook URL below, and send a JSON message such as <code>{'{"action":"buy","symbol":"BTCUSDT","signal":"squeeze"}'}</code>.
        In <strong>Use in strategy</strong> mode the alert is stored for the matching
        <strong> TradingView Signal</strong> block in your strategy; the strategy&apos;s own filters and sizing apply.
        If the alert JSON includes <code>sl</code>/<code>tp</code> prices they are used as the position&apos;s
        stop-loss/take-profit (validated against the entry); alert <code>qty</code>/<code>price</code> are ignored —
        strategy sizing and the live entry price always win.
        Leave the mode on <strong>Alert only</strong> until you have tested the signal.
      </p>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', marginBottom: 14 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13 }}>
          <input
            type="checkbox"
            aria-label="Enable TradingView webhook"
            checked={Boolean(config.enabled)}
            onChange={(e) => update('enabled', e.target.checked)}
          />
          Enabled
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13 }}>
          Mode
          <select
            className="s-input-full"
            aria-label="Webhook mode"
            style={{ width: 150 }}
            value={config.mode}
            onChange={(e) => update('mode', e.target.value)}
          >
            <option value="alert">Alert only</option>
            <option value="strategy">Use in strategy</option>
          </select>
        </label>
      </div>

      <div className="s-row" style={{ marginBottom: 10 }}>
        <label>Webhook URL</label>
        <div style={{ display: 'flex', gap: 8, flex: 1, minWidth: 260 }}>
          <input
            className="s-input-full"
            readOnly
            aria-label="Webhook URL"
            value={config.url || 'Token is stored securely and cannot be shown again — rotate the token to get a new URL.'}
            onFocus={(e) => e.target.select()}
            style={{ fontFamily: 'monospace', fontSize: 11 }}
          />
          <button type="button" className="aip-btn" onClick={copyUrl} disabled={!config.url}>{copied ? 'Copied ✓' : 'Copy'}</button>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, marginBottom: 12 }}>
        <label style={{ fontSize: 12, color: 'var(--tv-label)' }}>
          Default symbol
          <input
            className="s-input-full"
            aria-label="Default symbol"
            value={config.defaultSymbol || ''}
            onChange={(e) => update('defaultSymbol', e.target.value.toUpperCase())}
            placeholder="BTCUSDT"
            style={{ marginTop: 4 }}
          />
        </label>
        <label style={{ fontSize: 12, color: 'var(--tv-label)' }}>
          Default quantity (base)
          <input
            className="s-input-full"
            type="number"
            aria-label="Default quantity (base)"
            min="0"
            step="0.0001"
            value={config.defaultQty ?? 0}
            onChange={(e) => update('defaultQty', e.target.value)}
            style={{ marginTop: 4 }}
          />
        </label>
        <label style={{ fontSize: 12, color: 'var(--tv-label)' }}>
          Max quantity (0 = no cap)
          <input
            className="s-input-full"
            type="number"
            aria-label="Max quantity (0 = no cap)"
            min="0"
            step="0.0001"
            value={config.maxQty ?? 0}
            onChange={(e) => update('maxQty', e.target.value)}
            style={{ marginTop: 4 }}
          />
        </label>
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        <button type="button" className="aip-btn" onClick={save} disabled={saving}>
          {saving ? 'Saving…' : 'Save settings'}
        </button>
        <button type="button" className="aip-btn danger" onClick={rotate} disabled={saving}>Rotate token</button>
      </div>

      {config.mode === 'strategy' && (
        <div style={{ fontSize: 12, color: 'var(--tv-label)', marginBottom: 10, lineHeight: 1.6 }}>
          Add a <strong>TradingView Signal</strong> block in the Strategy Builder and use the same alert
          name. A signal expires after 10 minutes and is used once. Set the alert name to
          <code> squeeze</code> here and in the block, or leave the block name blank to accept any signal.
        </div>
      )}

      {config.lastAlertAt && (
        <div style={{ fontSize: 11, color: 'var(--tv-muted)', marginBottom: 8 }}>
          Last alert: {new Date(config.lastAlertAt).toLocaleString()} · {config.lastAction} {config.lastSymbol}
          {config.lastSignalName ? ` · "${config.lastSignalName}"` : ''} · total {config.alertCount || 0}
          {config.lastError ? <span style={{ color: 'var(--bear-500)' }}> · {config.lastError}</span> : null}
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
        <div>
          <div style={{ fontSize: 11, color: 'var(--tv-muted)', marginBottom: 4 }}>Entry alert message</div>
          <pre style={{ margin: 0, padding: 10, borderRadius: 8, background: 'var(--tv-code-bg)', border: '1px solid var(--tv-code-border)', color: 'var(--tv-code-fg)', fontSize: 11, overflow: 'auto' }}>{EXAMPLE_BUY}</pre>
        </div>
        <div>
          <div style={{ fontSize: 11, color: 'var(--tv-muted)', marginBottom: 4 }}>Exit alert message</div>
          <pre style={{ margin: 0, padding: 10, borderRadius: 8, background: 'var(--tv-code-bg)', border: '1px solid var(--tv-code-border)', color: 'var(--tv-code-fg)', fontSize: 11, overflow: 'auto' }}>{EXAMPLE_CLOSE}</pre>
        </div>
      </div>

      <div style={{ fontSize: 11, color: 'var(--tv-muted)', lineHeight: 1.6, marginTop: 8 }}>
        Optional fields: <code>signal</code> (alert name), <code>price</code>, <code>sl</code>, <code>tp</code>, <code>message</code>.
        Set the stop-loss / take-profit block type to <strong>signal</strong> to use the alert&apos;s <code>sl</code>/<code>tp</code> levels.
        Use <code>{'{{ticker}}'}</code> in TradingView and it will be normalized to the Binance symbol.
      </div>

      {msg && (
        <div style={{ fontSize: 12, color: msg.ok ? 'var(--bull-500)' : 'var(--bear-500)', fontWeight: 600, marginTop: 8 }}>
          {msg.text}
        </div>
      )}
    </div>
  );
}
