import { useEffect, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import './Auth.css';

// SYS-05: forgot-password / reset-password / verify-email landing pages.
export default function AuthRecovery() {
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const mode = pathname.includes('reset') ? 'reset' : pathname.includes('verify') ? 'verify' : 'forgot';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [msg, setMsg] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (mode !== 'verify') return;
    if (!token) { setMsg({ text: 'Verification link is invalid or expired.', ok: false }); return; }
    api.post('/api/auth/verify-email', { token })
      .then((r) => setMsg({ text: r.message || 'Email verified.', ok: true }))
      .catch((e) => setMsg({ text: e.message || 'Verification link is invalid or expired.', ok: false }));
  }, [mode, token]);

  async function submit(e) {
    e.preventDefault();
    setSubmitting(true);
    setMsg(null);
    try {
      if (mode === 'forgot') {
        const r = await api.post('/api/auth/forgot-password', { email: email.trim() });
        setMsg({ text: r.message, ok: true });
      } else if (mode === 'reset') {
        if (password !== confirm) throw new Error('Passwords do not match.');
        const r = await api.post('/api/auth/reset-password', { token, newPassword: password });
        setMsg({ text: r.message, ok: true });
      }
    } catch (err) {
      setMsg({ text: err.message || 'Something went wrong.', ok: false });
    } finally {
      setSubmitting(false);
    }
  }

  const titles = { forgot: 'Reset your password', reset: 'Choose a new password', verify: 'Verify your email' };
  return (
    <div className="auth-shell">
      <div className="auth-form-side" style={{ margin: '0 auto' }}>
        <div className="auth-card">
          <div className="brand brand-lockup">Scanr<i className="brand-dot" aria-hidden="true" /></div>
          <h1>{titles[mode]}</h1>
          {mode === 'verify' ? (
            <p className="sub">{msg ? msg.text : 'Verifying…'}</p>
          ) : (
            <form className="auth-form" onSubmit={submit}>
              {mode === 'forgot' && (
                <div className="field">
                  <label className="field-label" htmlFor="recovery-email">Email</label>
                  <input id="recovery-email" className="input" type="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
                </div>
              )}
              {mode === 'reset' && (
                <>
                  <div className="field">
                    <label className="field-label" htmlFor="recovery-password">New password</label>
                    <input id="recovery-password" className="input" type="password" autoComplete="new-password" placeholder="At least 12 characters, mixed case, number and symbol" value={password} onChange={(e) => setPassword(e.target.value)} />
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="recovery-confirm">Confirm new password</label>
                    <input id="recovery-confirm" className="input" type="password" autoComplete="new-password" placeholder="Repeat the new password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
                  </div>
                </>
              )}
              <button className="btn btn-primary btn-lg btn-block" type="submit" disabled={submitting}>
                {submitting ? 'Working…' : mode === 'forgot' ? 'Send reset link' : 'Reset password'}
              </button>
              {msg && <div className={msg.ok ? 'auth-banner' : 'field-error'} style={{ textAlign: 'center' }}>{msg.text}</div>}
            </form>
          )}
          <div className="auth-footer-link"><Link to="/login">Back to sign in</Link></div>
        </div>
      </div>
    </div>
  );
}
