import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { getDeviceFingerprint } from '../utils/fingerprint';
import { api } from '../api/client';
import './Auth.css';

export default function Login() {
  const { login, user, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  // SYS-28: env-seeded admins must replace the bootstrap password before continuing.
  const [forcedChange, setForcedChange] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [mfaRequired, setMfaRequired] = useState(false);
  const [totpCode, setTotpCode] = useState('');

  const kicked = params.get('kicked') === 'true';
  const next = params.get('next');
  const redirectTarget = next && next.startsWith('/') && !next.startsWith('//') ? next : '/dashboard';

  // Already-logged-in users skip straight to the dashboard.
  useEffect(() => {
    if (!authLoading && user && !forcedChange) navigate(redirectTarget, { replace: true });
  }, [authLoading, user, navigate, redirectTarget, forcedChange]);

  async function handleSubmit(e) {
    e.preventDefault();
    if (!email.trim() || !password) {
      setError('Please enter email and password.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const result = await login(email.trim(), password, getDeviceFingerprint(), mfaRequired ? totpCode.trim() : undefined);
      if (result?.mustChangePassword) {
        setForcedChange(true);
        return;
      }
      if (result?.licenseStatus === 'suspended') {
        navigate('/suspended');
        return;
      }
      navigate(redirectTarget, { replace: true });
    } catch (err) {
      if (err.data?.mfaRequired) setMfaRequired(true);
      setError(err.message || 'Login failed.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleForcedChange(e) {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      setError('The two new passwords do not match.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await api.post('/api/auth/change-password', { currentPassword: password, newPassword });
      setForcedChange(false);
      navigate(redirectTarget, { replace: true });
    } catch (err) {
      setError(err.message || 'Could not change password.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="auth-shell">
      <div className="auth-visual">
        <div className="auth-visual-content">
          <div className="brand brand-lockup">Scanr<i className="brand-dot" aria-hidden="true" /></div>
          <h2>Everything your trading desk needs, in one login.</h2>
          <p>Scanner, AI analysis, strategy automation and a live terminal — all synced to one account.</p>
          <div className="auth-stat-list">
            <div className="auth-stat-item">
              <div className="icon"><i className="fa-solid fa-shield-halved" /></div>
              <div><strong>Device-locked sessions</strong><span>Single-session enforcement protects shared licenses</span></div>
            </div>
            <div className="auth-stat-item">
              <div className="icon"><i className="fa-solid fa-bolt" /></div>
              <div><strong>Resume where you left off</strong><span>Autopilot and strategy bots keep running server-side</span></div>
            </div>
            <div className="auth-stat-item">
              <div className="icon"><i className="fa-solid fa-chart-line" /></div>
              <div><strong>100+ coins, live</strong><span>Your scanner config and watchlist are waiting</span></div>
            </div>
          </div>
        </div>
      </div>
      <div className="auth-form-side">
        <div className="auth-card">
          <div className="brand brand-lockup">Scanr<i className="brand-dot" aria-hidden="true" /></div>

          {kicked && (
            <div className="auth-banner warn">
              <i className="fa-solid fa-triangle-exclamation" />
              Your previous session was ended because your account was accessed from another device or browser.
            </div>
          )}

          <h1>{forcedChange ? 'Choose a new password' : 'Welcome back'}</h1>
          <p className="sub">{forcedChange ? 'Your seeded admin password must be changed before you can continue.' : 'Sign in to your account'}</p>

          {forcedChange ? (
            <form className="auth-form" onSubmit={handleForcedChange}>
              <div className="field">
                <label className="field-label" htmlFor="new-password">New password</label>
                <input id="new-password" className="input" type="password" autoComplete="new-password" placeholder="At least 12 characters, mixed case, number and symbol" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="confirm-password">Confirm new password</label>
                <input id="confirm-password" className="input" type="password" autoComplete="new-password" placeholder="Repeat the new password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} />
              </div>
              <button className="btn btn-primary btn-lg btn-block" type="submit" disabled={submitting}>
                {submitting ? 'Saving.' : 'Change Password & Continue'}
              </button>
              {error && <div className="field-error" style={{ textAlign: 'center' }}>{error}</div>}
            </form>
          ) : (
          <form className="auth-form" onSubmit={handleSubmit}>
            <div className="field">
              <label className="field-label" htmlFor="email">Email</label>
              <input
                id="email"
                className="input"
                type="email"
                placeholder="you@example.com"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="password">Password</label>
              <div className="auth-pw-wrap">
                <input
                  id="password"
                  className="input"
                  style={{ paddingRight: 52 }}
                  type={showPw ? 'text' : 'password'}
                  placeholder="Your password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button type="button" className="auth-pw-toggle" onClick={() => setShowPw((v) => !v)}>
                  {showPw ? 'Hide' : 'Show'}
                </button>
              </div>
            </div>

            {mfaRequired && (
              <div className="field">
                <label className="field-label" htmlFor="totp-code">Authenticator code</label>
                <input id="totp-code" className="input" inputMode="numeric" autoComplete="one-time-code" placeholder="6-digit code or recovery code" value={totpCode} onChange={(e) => setTotpCode(e.target.value)} />
              </div>
            )}
            <button className="btn btn-primary btn-lg btn-block" type="submit" disabled={submitting}>
              {submitting ? 'Signing in…' : 'Sign In'}
            </button>
            {error && <div className="field-error" style={{ textAlign: 'center' }}>{error}</div>}
          </form>
          )}

          <div className="auth-footer-link">
            Forgot your password? <Link to="/forgot-password">Reset it</Link>
          </div>
          <div className="auth-footer-link">
            Don't have an account? <Link to="/register?plan=free">Register</Link>
          </div>
        </div>
      </div>
    </div>
  );
}
