import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { api } from '../api/client';
import { getDeviceFingerprint } from '../utils/fingerprint';
import './Auth.css';

export default function LicenseActivate() {
  const { logout, refreshUser } = useAuth();
  const navigate = useNavigate();
  const [key, setKey] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [msg, setMsg] = useState(null); // { text, ok }

  async function handleActivate() {
    const trimmed = key.trim().toUpperCase();
    if (!trimmed) {
      setMsg({ text: 'Please enter your license key.', ok: false });
      return;
    }
    setSubmitting(true);
    setMsg(null);
    try {
      await api.post('/api/license/activate', { key: trimmed, deviceFingerprint: getDeviceFingerprint() });
      setMsg({ text: 'License activated! Redirecting...', ok: true });
      await refreshUser();
      setTimeout(() => { window.location.href = '/'; }, 1000); // '/' not migrated yet
    } catch (err) {
      setMsg({ text: err.message || 'Activation failed.', ok: false });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSignOut() {
    await logout();
    navigate('/login');
  }

  return (
    <div className="license-shell">
      <div className="license-card">
        <div className="license-icon"><i className="fa-solid fa-key" /></div>
        <h1>Activate Your License</h1>
        <p className="sub">Enter the license key you received after purchase to unlock full access.</p>

        <div className="field" style={{ marginTop: 'var(--space-5)' }}>
          <label className="field-label">License Key</label>
          <input
            className="input license-key-input"
            type="text"
            placeholder="SCAN-XXXX-XXXX-XXXX-XXXX"
            maxLength={24}
            autoComplete="off"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') handleActivate(); }}
          />
        </div>
        <button className="btn btn-primary btn-lg btn-block" style={{ marginTop: 'var(--space-4)' }} disabled={submitting} onClick={handleActivate}>
          {submitting ? 'Activating…' : 'Activate'}
        </button>
        {msg && (
          <div className={msg.ok ? 'auth-banner ok' : 'auth-banner err'} style={{ marginTop: 'var(--space-4)', marginBottom: 0 }}>
            {msg.text}
          </div>
        )}

        <hr className="hr" style={{ margin: 'var(--space-6) 0' }} />
        <p className="sub" style={{ marginBottom: 'var(--space-3)' }}>Don't have a license key? Email us at support@scanr.me.</p>
        <a className="btn btn-secondary btn-block" href="mailto:support@scanr.me?subject=License%20Activation%20Help">
          <i className="fa-solid fa-envelope" /> Contact via Email
        </a>
        <button className="btn btn-ghost btn-block" style={{ marginTop: 'var(--space-3)' }} onClick={handleSignOut}>
          <i className="fa-solid fa-right-from-bracket" /> Sign Out
        </button>
        <div className="auth-footer-link">Already have an account? <Link to="/login">Sign in</Link></div>
      </div>
    </div>
  );
}
