import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { getDeviceFingerprint } from '../utils/fingerprint';
import './Auth.css';

export default function Register() {
  const { register, user, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();

  const plan = params.get('plan');
  const redirect = params.get('redirect');
  const redirectUrl = plan && redirect === 'payment' ? `/payment?plan=${plan}` : '/dashboard';

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [msg, setMsg] = useState(null); // { text, ok }

  // Already-logged-in users skip straight through.
  useEffect(() => {
    if (!authLoading && user) {
      if (redirectUrl.startsWith('/payment')) window.location.replace(redirectUrl); // not migrated yet
      else navigate(redirectUrl, { replace: true });
    }
  }, [authLoading, user, navigate, redirectUrl]);

  async function handleSubmit(e) {
    e.preventDefault();
    if (!firstName.trim() || !lastName.trim() || !email.trim() || !password || !confirm) {
      setMsg({ text: 'All fields are required.', ok: false });
      return;
    }
    if (password !== confirm) {
      setMsg({ text: 'Passwords do not match.', ok: false });
      return;
    }
    if (password.length < 6) {
      setMsg({ text: 'Password must be at least 6 characters.', ok: false });
      return;
    }

    setSubmitting(true);
    setMsg(null);
    try {
      await register({
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        email: email.trim(),
        password,
        deviceFingerprint: getDeviceFingerprint(),
      });
      setMsg({ text: 'Account created! Redirecting...', ok: true });
      setTimeout(() => {
        if (redirectUrl.startsWith('/payment')) window.location.href = redirectUrl; // not migrated yet
        else navigate(redirectUrl, { replace: true });
      }, 900);
    } catch (err) {
      setMsg({ text: err.message || 'Registration failed.', ok: false });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="auth-shell">
      <div className="auth-visual">
        <div className="auth-visual-content">
          <div className="brand">Scanr<span className="brand-dot">.</span></div>
          <h2>Start trading with an edge, free.</h2>
          <p>Create an account to unlock the live scanner, AI trade analysis and Discord alerts — no card required.</p>
          <div className="auth-stat-list">
            <div className="auth-stat-item">
              <div className="icon"><i className="fa-solid fa-magnifying-glass-chart" /></div>
              <div><strong>100+ coins scanned live</strong><span>RSI, MACD, divergence and setup detection</span></div>
            </div>
            <div className="auth-stat-item">
              <div className="icon"><i className="fa-solid fa-lock" /></div>
              <div><strong>Keys encrypted, never exposed</strong><span>Exchange requests are made server-side only</span></div>
            </div>
            <div className="auth-stat-item">
              <div className="icon"><i className="fa-solid fa-rocket" /></div>
              <div><strong>One-time payment to upgrade</strong><span>No subscription — lifetime access when you're ready</span></div>
            </div>
          </div>
        </div>
      </div>
      <div className="auth-form-side">
        <div className="auth-card">
          <div className="brand">Scanr<span className="brand-dot">.</span></div>

          <h1>Create your account</h1>
          <p className="sub">Get started — it only takes a minute</p>

          <form className="auth-form" onSubmit={handleSubmit}>
            <div className="auth-row-2">
              <div className="field">
                <label className="field-label" htmlFor="firstName">First Name</label>
                <input id="firstName" className="input" type="text" placeholder="John" autoComplete="given-name" value={firstName} onChange={(e) => setFirstName(e.target.value)} />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="lastName">Last Name</label>
                <input id="lastName" className="input" type="text" placeholder="Doe" autoComplete="family-name" value={lastName} onChange={(e) => setLastName(e.target.value)} />
              </div>
            </div>

            <div className="field">
              <label className="field-label" htmlFor="email">Email</label>
              <input id="email" className="input" type="email" placeholder="you@example.com" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>

            <div className="field">
              <label className="field-label" htmlFor="password">Password</label>
              <div className="auth-pw-wrap">
                <input
                  id="password"
                  className="input"
                  style={{ paddingRight: 52 }}
                  type={showPw ? 'text' : 'password'}
                  placeholder="Min. 6 characters"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button type="button" className="auth-pw-toggle" onClick={() => setShowPw((v) => !v)}>{showPw ? 'Hide' : 'Show'}</button>
              </div>
            </div>

            <div className="field">
              <label className="field-label" htmlFor="confirm">Confirm Password</label>
              <div className="auth-pw-wrap">
                <input
                  id="confirm"
                  className="input"
                  style={{ paddingRight: 52 }}
                  type={showConfirm ? 'text' : 'password'}
                  placeholder="Repeat password"
                  autoComplete="new-password"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                />
                <button type="button" className="auth-pw-toggle" onClick={() => setShowConfirm((v) => !v)}>{showConfirm ? 'Hide' : 'Show'}</button>
              </div>
            </div>

            <button className="btn btn-primary btn-lg btn-block" type="submit" disabled={submitting}>
              {submitting ? 'Creating account…' : 'Create Account'}
            </button>
            {msg && (
              <div className={msg.ok ? 'auth-banner ok' : 'field-error'} style={msg.ok ? undefined : { textAlign: 'center' }}>
                {msg.text}
              </div>
            )}
          </form>

          <div className="auth-footer-link">Already have an account? <Link to="/login">Sign in</Link></div>
        </div>
      </div>
    </div>
  );
}
