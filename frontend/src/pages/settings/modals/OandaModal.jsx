import { useEffect, useState } from 'react';
import { api } from '../../../api/client';
import PasswordField from '../PasswordField';
import '../Settings.css';

// OANDA Live connection modal. OANDA Practice was removed; for risk-free
// forex trading use the per-user Scanr Demo account instead.
export default function OandaModal({ open, onClose, onSaved }) {
    const [config, setConfig] = useState(null);
    const [accountId, setAccountId] = useState('');
    const [apiToken, setApiToken] = useState('');
    const [confirmLive, setConfirmLive] = useState(false);
    const [loading, setLoading] = useState(false);
    const [saving, setSaving] = useState(false);
    const [testing, setTesting] = useState(false);
    const [msg, setMsg] = useState(null);

    useEffect(() => {
        if (!open) return;
        setMsg(null);
        setApiToken('');
        setConfirmLive(false);
        setLoading(true);
        api.get('/api/oanda-store').then((d) => {
            setConfig(d || {});
            setAccountId(d?.accountId || '');
        }).catch(() => setConfig({})).finally(() => setLoading(false));
    }, [open]);

    useEffect(() => {
        if (!open) return;
        const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [open, onClose]);

    if (!open) return null;
    const connected = Boolean(config?.connected);

    async function save() {
        if (saving) return;
        setSaving(true);
        setMsg(null);
        try {
            if (!confirmLive) throw new Error('Tick the Live confirmation before connecting a live OANDA account.');
            const body = { accountId: accountId.trim(), confirmLive: true };
            if (apiToken.trim()) body.apiToken = apiToken.trim();
            const saved = await api.post('/api/settings/oanda/save', body);
            if (!saved?.ok) throw new Error(saved?.error || 'Could not save OANDA settings.');
            setConfig(saved.oanda || {});
            setApiToken('');
            // Validate immediately with the same credentials (form token or saved token).
            const testBody = { accountId: body.accountId };
            if (body.apiToken) testBody.apiToken = body.apiToken;
            const tested = await api.post('/api/settings/oanda/test', testBody);
            const fresh = await api.get('/api/oanda-store').catch(() => saved.oanda);
            setConfig(fresh || saved.oanda || {});
            setMsg(tested?.ok
                ? { ok: true, text: `${tested.message || 'Connected to OANDA Live.'} Instruments synced.` }
                : { ok: false, text: tested?.error || 'Saved, but OANDA did not answer the test. Check the account ID/token.' });
            onSaved?.();
        } catch (e) {
            setMsg({ ok: false, text: e.message || 'Could not save OANDA settings.' });
        } finally {
            setSaving(false);
        }
    }

    async function testConnection() {
        if (testing) return;
        setTesting(true);
        setMsg(null);
        try {
            const body = { accountId: accountId.trim() };
            if (apiToken.trim()) body.apiToken = apiToken.trim();
            const tested = await api.post('/api/settings/oanda/test', body);
            if (tested?.ok) {
                const fresh = await api.get('/api/oanda-store').catch(() => null);
                if (fresh) setConfig(fresh);
                setMsg({ ok: true, text: `${tested.message || 'Connection OK.'} Instruments synced.` });
                // Only announce a saved connection to parents (onboarding opens
                // this modal); a successful test of an unsaved token must not
                // close it before the user presses Save & Test.
                if (fresh?.connected) onSaved?.();
            } else {
                setMsg({ ok: false, text: tested?.error || 'OANDA connection failed.' });
            }
        } catch (e) {
            setMsg({ ok: false, text: e.message || 'OANDA connection failed.' });
        } finally {
            setTesting(false);
        }
    }

    async function disconnect() {
        if (saving) return;
        setSaving(true);
        setMsg(null);
        try {
            const res = await api.del('/api/oanda-store');
            if (!res?.ok) throw new Error(res?.error || 'Could not disconnect OANDA.');
            setConfig(res.oanda || {});
            setAccountId('');
            setApiToken('');
            setConfirmLive(false);
            setMsg({ ok: true, text: 'OANDA disconnected.' });
            onSaved?.();
        } catch (e) {
            setMsg({ ok: false, text: e.message || 'Could not disconnect OANDA.' });
        } finally {
            setSaving(false);
        }
    }

    return (
        <div className="int-modal-bg open" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
            <div className="int-modal binance-connect-modal" role="dialog" aria-modal="true" aria-label="Connect OANDA Live (Forex)">
                <div className="binance-connect-head">
                    <button type="button" className="binance-back" onClick={onClose} aria-label="Back">‹</button>
                    <div className="binance-connect-title">Connect OANDA Live (Forex)</div>
                    <button type="button" className="int-modal-close" onClick={onClose} aria-label="Close">✕</button>
                </div>
                <div className="int-modal-body binance-connect-body">
                    <div className="binance-exchange-row">
                        <span className="binance-logo" aria-hidden="true">FX</span>
                        <span className="binance-exchange-name">OANDA v20</span>
                        <span className="binance-live-chip">Live account · real funds</span>
                    </div>
                    <div className="binance-api-panel">
                        <div className="binance-steps">
                            <div className="binance-step">
                                <span className="binance-step-num">1</span>
                                <span>Open OANDA <strong>Manage API Access</strong> in your live account and generate a <strong>Personal Access Token</strong>.</span>
                            </div>
                            <div className="binance-step">
                                <span className="binance-step-num">2</span>
                                <span>Copy your live <strong>Account ID</strong> (format 101-004-1234567-001) and paste both values below.</span>
                            </div>
                            <div className="binance-step">
                                <span className="binance-step-num">3</span>
                                <span>Tick the Live confirmation, test the connection, then save.</span>
                            </div>
                        </div>

                        {connected && (
                            <div className="binance-connected">
                                <div>
                                    <span className="binance-connected-dot" />
                                    <strong>Connected</strong>
                                    <span className="binance-connected-meta">
                                        {config.accountId || 'OANDA account'} · Live
                                        {config.currency ? ` · ${config.currency}` : ''}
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
                                <label htmlFor="oanda-account-id">OANDA Account ID</label>
                                <input
                                    id="oanda-account-id"
                                    className="s-input-full"
                                    type="text"
                                    value={accountId}
                                    onChange={(e) => setAccountId(e.target.value)}
                                    placeholder="101-004-1234567-001"
                                    autoComplete="off"
                                />
                            </div>
                            <div className="s-row">
                                <label htmlFor="oanda-api-token">OANDA API Token</label>
                                <PasswordField
                                    id="oanda-api-token"
                                    ariaLabel="OANDA API token"
                                    value={apiToken}
                                    onChange={setApiToken}
                                    placeholder={connected ? 'Saved — leave blank to keep' : 'Paste your OANDA v20 personal access token…'}
                                />
                            </div>
                            <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12, lineHeight: 1.45, margin: '0.35rem 0 0.5rem', color: 'var(--text-secondary)' }}>
                                <input type="checkbox" checked={confirmLive} onChange={(e) => setConfirmLive(e.target.checked)} style={{ marginTop: 2 }} />
                                <span>I understand this is a <strong>LIVE OANDA account</strong> with real money. Orders placed here are sent to the live market.</span>
                            </label>
                            <div className="binance-form-actions">
                                <button type="button" className="binance-secondary" onClick={testConnection} disabled={testing || loading || saving}>
                                    {testing ? 'Testing…' : 'Test Connection'}
                                </button>
                                <button type="button" className="binance-save" onClick={save} disabled={saving || loading}>
                                    {saving ? 'Saving…' : 'Save & Test'}
                                </button>
                            </div>
                        </div>

                        <div className="binance-footnote">
                            OANDA v20 REST is used for trading (accounts, orders, positions, protection and history) on your live OANDA account. Pairs, prices and charts come from a free forex market-data feed (Yahoo Finance), so charts work without an OANDA connection. Your token is encrypted at rest and only sent from the Scanr backend. Want to practise risk-free? Create the Scanr Demo account instead.
                        </div>
                    </div>

                    {loading && <div className="binance-loading">Loading OANDA settings…</div>}
                    {msg && <div className={`binance-msg ${msg.ok ? 'ok' : 'fail'}`}>{msg.text}</div>}
                </div>
            </div>
        </div>
    );
}
