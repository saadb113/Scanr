import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { getDeviceFingerprint } from '../utils/fingerprint';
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

  const kicked = params.get('kicked') === 'true';
  const next = params.get('next');
  const redirectTarget = next && next.startsWith('/') && !next.startsWith('//') ? next : '/dashboard';

  // Already-logged-in users skip straight to the dashboard.
  useEffect(() => {
    if (!authLoading && user) navigate(redirectTarget, { replace: true });
  }, [authLoading, user, navigate, redirectTarget]);

  async function handleSubmit(e) {
    e.preventDefault();
    if (!email.trim() || !password) {
      setError('Please enter email and password.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const result = await login(email.trim(), password, getDeviceFingerprint());
      if (result?.licenseStatus === 'suspended') {
        navigate('/suspended');
        return;
      }
      navigate(redirectTarget, { replace: true });
    } catch (err) {
      setError(err.message || 'Login failed.');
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

          <h1>Welcome back</h1>
          <p className="sub">Sign in to your account</p>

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

            <button className="btn btn-primary btn-lg btn-block" type="submit" disabled={submitting}>
              {submitting ? 'Signing in…' : 'Sign In'}
            </button>
            {error && <div className="field-error" style={{ textAlign: 'center' }}>{error}</div>}
          </form>

          <div className="auth-footer-link">
            Don't have an account? <Link to="/register?plan=free">Register</Link>
          </div>
        </div>
      </div>
    </div>
  );
}
