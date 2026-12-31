import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { api } from '../api/client';
import { getDeviceFingerprint } from '../utils/fingerprint';
import './Auth.css';

export default function Register() {
  const { register, user, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();

  const plan = params.get('plan');
  const redirect = params.get('redirect');
  const refFromLink = (params.get('ref') || '').trim();
  const affFromLink = (params.get('aff') || '').trim().toLowerCase().slice(0, 30);
  const [affInfo, setAffInfo] = useState(null);
  const redirectUrl = plan && redirect === 'payment' ? `/payment?plan=${plan}` : '/dashboard';

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [refCode, setRefCode] = useState(refFromLink);
  const [refInfo, setRefInfo] = useState(null);
  const [refChecking, setRefChecking] = useState(false);
  const [showPw, setShowPw] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [msg, setMsg] = useState(null); // { text, ok }

  // Invite from an approved affiliate partner link (/r/<slug> → /register?aff=<slug>).
  useEffect(() => {
    if (!affFromLink) { setAffInfo(null); return undefined; }
    let alive = true;
    api.get(`/api/public/affiliate/slug/${encodeURIComponent(affFromLink)}`)
      .then((d) => { if (alive) setAffInfo(d?.valid ? d : null); })
      .catch(() => { if (alive) setAffInfo(null); });
    return () => { alive = false; };
  }, [affFromLink]);

  // Count the visit on the referrer's link once per browser session.
  useEffect(() => {
    if (!refFromLink) return;
    try {
      const key = `scanr_ref_seen_${refFromLink.toUpperCase()}`;
      if (!sessionStorage.getItem(key)) {
        sessionStorage.setItem(key, '1');
        api.post('/api/referrals/track', { code: refFromLink }).catch(() => {});
      }
    } catch { /* sessionStorage can be unavailable */ }
  }, [refFromLink]);

  // Live-validate the referral code (from the link or typed by the user).
  useEffect(() => {
    const c = refCode.trim();
    if (!c) { setRefInfo(null); setRefChecking(false); return undefined; }
    setRefChecking(true);
    let cancelled = false;
    const id = setTimeout(async () => {
      try {
        const d = await api.get(`/api/referrals/validate?code=${encodeURIComponent(c)}`);
        if (!cancelled) setRefInfo(d);
      } catch {
        if (!cancelled) setRefInfo({ valid: false });
      } finally {
        if (!cancelled) setRefChecking(false);
      }
    }, 350);
    return () => { cancelled = true; clearTimeout(id); };
  }, [refCode]);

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
    if (password.length < 12 || !/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/[0-9]/.test(password) || !/[^A-Za-z0-9]/.test(password)) {
      setMsg({ text: 'Password must be at least 12 characters with upper and lower case letters, a number and a symbol.', ok: false });
      return;
    }

    setSubmitting(true);
    setMsg(null);
    try {
      const res = await register({
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        email: email.trim(),
        password,
        deviceFingerprint: getDeviceFingerprint(),
        ref: refCode.trim() || undefined,
        aff: affFromLink || undefined,
      });
      const savedPct = res?.referral?.applied ? res.referral.discountPct : 0;
      const affPct = res?.affiliate?.applied ? res.affiliate.discountPct : 0;
      setMsg({ text: savedPct ? `Account created! Your ${savedPct}% referral discount is saved.` : affPct ? `Account created! Your ${affPct}% partner discount is saved.` : 'Account created! Redirecting...', ok: true });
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
          <div className="brand brand-lockup">Scanr<i className="brand-dot" aria-hidden="true" /></div>
          <h2>Start trading with an edge, free.</h2>
          <p>Create an account to unlock the live scanner, AI analysis, strategy tools and a live terminal — no card required.</p>
          <div className="auth-stat-list">
            <div className="auth-stat-item">
              <div className="icon"><i className="fa-solid fa-magnifying-glass-chart" /></div>
              <div><strong>100+ coin universe</strong><span>Live scanner board, watchlists and calendar badges</span></div>
            </div>
            <div className="auth-stat-item">
              <div className="icon"><i className="fa-solid fa-lock" /></div>
              <div><strong>Keys encrypted, never exposed</strong><span>Exchange requests are made server-side only</span></div>
            </div>
            <div className="auth-stat-item">
              <div className="icon"><i className="fa-solid fa-rocket" /></div>
              <div><strong>One-time payment to upgrade</strong><span>No subscription — lifetime access when you&apos;re ready</span></div>
            </div>
          </div>
        </div>
      </div>
      <div className="auth-form-side">
        <div className="auth-card">
          <div className="brand brand-lockup">Scanr<i className="brand-dot" aria-hidden="true" /></div>

          <h1>Create your account</h1>
          <p className="sub">Get started - it only takes a minute</p>

          {affFromLink && affInfo?.valid && (
            <div className="ref-invite ok" role="status" style={{ marginBottom: 14 }}>
              <i className="fa-solid fa-handshake" aria-hidden="true" />
              <span>Invited by <b>{affInfo.name}</b> — you&apos;ll get <b>{affInfo.discountPct}% off</b> your first paid plan.</span>
            </div>
          )}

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
              <label className="field-label" htmlFor="refCode"><i className="fa-solid fa-gift" aria-hidden="true" /> Referral code <span className="ref-optional">(optional)</span></label>
              <input
                id="refCode"
                className={`input ref-code-input${refInfo?.valid ? ' valid' : ''}`}
                type="text"
                placeholder="e.g. K7M2QX4P"
                autoComplete="off"
                spellCheck={false}
                maxLength={16}
                value={refCode}
                onChange={(e) => setRefCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
              />
              {refChecking && !refInfo && <div className="ref-invite checking"><i className="fa-solid fa-circle-notch fa-spin" aria-hidden="true" /> Checking referral code…</div>}
              {!refChecking && refInfo?.valid && (
                <div className="ref-invite ok" role="status">
                  <i className="fa-solid fa-circle-check" aria-hidden="true" />
                  <span>Invited by <b>{refInfo.referrerName}</b> — you&apos;ll get <b>{refInfo.discountPct}% off</b> your first paid plan.</span>
                </div>
              )}
              {!refChecking && refInfo && !refInfo.valid && (
                <div className="ref-invite bad" role="status">
                  <i className="fa-solid fa-circle-exclamation" aria-hidden="true" />{' '}
                  {refInfo.reason === 'annual_limit_reached'
                    ? `${refInfo.message || 'This referral link has reached its annual referral limit.'} You can still create an account without the 20% discount.`
                    : 'That referral code isn\'t valid — you can still create an account without it.'}
                </div>
              )}
            </div>

            <div className="field">
              <label className="field-label" htmlFor="password">Password</label>
              <div className="auth-pw-wrap">
                <input
                  id="password"
                  className="input"
                  style={{ paddingRight: 52 }}
                  type={showPw ? 'text' : 'password'}
                  placeholder="Min. 8 characters"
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
