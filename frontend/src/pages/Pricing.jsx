import { useEffect, useRef, useState } from 'react';
import MarketingLayout from '../components/MarketingLayout';
import FadeIn from '../components/FadeIn';
import { useLifetimePrice } from '../hooks/useLifetimePrice';
import { api } from '../api/client';
import { quotePrice } from '../utils/affiliatePricing';
import './Pricing.css';

export default function Pricing() {
  const { lifetime, discountLabel } = useLifetimePrice();
  const [refDiscount, setRefDiscount] = useState(null);
  const [promoInput, setPromoInput] = useState('');
  const [promo, setPromo] = useState(null); // { code, discountPct, affiliateName, pendingAuth? }
  const [promoBusy, setPromoBusy] = useState(false);
  const [promoMsg, setPromoMsg] = useState(null); // { kind: 'ok'|'err', text }
  const autoTried = useRef(false);
  const [accountId, setAccountId] = useState(null);
  const [switchPrompt, setSwitchPrompt] = useState(null); // { current, next, code }
  const [savedPrompt, setSavedPrompt] = useState(null); // saved code awaiting explicit apply

  // AFF-02/AFF-18: sequence attribution load before any saved-code action.
  // A saved code is bound to the account that saved it; it is never
  // auto-applied to a different account on a shared browser, and a code
  // saved while signed out needs an explicit apply after sign-in.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      let me = null;
      try { me = await api.get('/api/auth/me'); } catch { /* signed out */ }
      if (cancelled) return;
      const uid = me?._id ? String(me._id) : null;
      setAccountId(uid);
      const [ref, mine] = await Promise.allSettled([
        api.get('/api/referrals/discount'),
        api.get('/api/affiliates/me'),
      ]);
      if (cancelled) return;
      const refD = ref.status === 'fulfilled' ? ref.value : null;
      const affD = mine.status === 'fulfilled' ? mine.value : null;
      // AFF-08: first-touch wins — show only the programme that will apply.
      const refAt = refD?.referredAt ? new Date(refD.referredAt).getTime() : Infinity;
      const affAt = affD?.attributedAt ? new Date(affD.attributedAt).getTime() : Infinity;
      const affActive = affD?.attributed && affD.status === 'pending' && affD.discountPct > 0;
      const refActive = refD?.eligible && refD.pct > 0;
      if (refActive && (!affActive || refAt <= affAt)) setRefDiscount(refD);
      if (affActive && (!refActive || affAt < refAt)) {
        setPromo({ code: affD.code || '', discountPct: affD.discountPct, affiliateName: affD.affiliateName, source: affD.source });
        if (affD.code) setPromoInput(affD.code);
      }
      let saved = null;
      try { saved = JSON.parse(localStorage.getItem('scanr_promo_code') || 'null'); } catch { saved = null; }
      if (saved?.code && !autoTried.current) {
        autoTried.current = true;
        if (uid && saved.accountId === uid) {
          setPromoInput(saved.code);
          applyPromo(saved.code);
        } else if (uid) {
          // Saved by someone else / while signed out: explicit apply only.
          setSavedPrompt(saved.code);
        }
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function savePromo(code) {
    try { localStorage.setItem('scanr_promo_code', JSON.stringify({ code, accountId })); } catch { /* ignore */ }
  }
  function clearSavedPromo() {
    try { localStorage.removeItem('scanr_promo_code'); } catch { /* ignore */ }
  }

  async function applyPromo(raw, confirmSwitch = false) {
    const code = String(raw ?? promoInput).trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!code || promoBusy) return;
    setPromoBusy(true); setPromoMsg(null);
    try {
      const res = await api.post('/api/affiliates/coupon/apply', { code, confirmSwitch });
      setPromo({ code: res.code, discountPct: res.discountPct, affiliateName: res.affiliateName });
      setPromoInput(res.code);
      setSwitchPrompt(null); setSavedPrompt(null);
      clearSavedPromo();
      setPromoMsg({ kind: 'ok', text: res.reviewRequired ? 'Code saved — it is under review before the discount activates.' : `${res.discountPct}% off applied with code ${res.code}.` });
    } catch (e) {
      if (e.status === 409 && e.data?.requiresConfirmation) {
        setSwitchPrompt({ current: e.data.current, next: e.data.next, code });
      } else if (e.status === 401) {
        try {
          const v = await api.get(`/api/public/affiliate/coupon?code=${encodeURIComponent(code)}`);
          if (v.valid) {
            // AFF-13/AFF-18: validity only; price is not reduced until the
            // code is applied to a signed-in account.
            setPromo({ code: v.code, discountPct: 0, pendingAuth: true });
            setPromoInput(v.code);
            savePromo(v.code);
            setPromoMsg({ kind: 'ok', text: `Code ${v.code} is valid. Sign in or create an account, then apply it to lock in your discount.` });
          } else {
            setPromoMsg({ kind: 'err', text: v.error || 'That promo code is not valid.' });
          }
        } catch { setPromoMsg({ kind: 'err', text: 'Could not check that promo code.' }); }
      } else {
        setPromoMsg({ kind: 'err', text: e.message || 'Could not apply that promo code.' });
      }
    } finally { setPromoBusy(false); }
  }

  async function removePromo() {
    try { await api.del('/api/affiliates/coupon'); } catch { /* may already be gone */ }
    setPromo(null); setPromoInput(''); setSwitchPrompt(null); setSavedPrompt(null);
    clearSavedPromo();
    setPromoMsg({ kind: 'ok', text: 'Promo code removed.' });
  }

  function handlePromoSignIn() {
    if (promo?.code) savePromo(promo.code);
    window.location.href = '/login';
  }

  async function handleUpgradeClick() {
    try {
      const res = await fetch('/api/auth/me', { credentials: 'include' });
      if (res.ok) {
        window.location.href = '/payment?plan=lifetime'; // not migrated yet
      } else {
        window.location.href = '/register?plan=free';
      }
    } catch {
      window.location.href = '/register?plan=free';
    }
  }

  const listPrice = Number(lifetime.original || 49);
  const salePrice = Number(lifetime.displayPrice || lifetime.original || 49);
  const hasDiscount = salePrice < listPrice;
  // AFF-08/AFF-18: exactly one first-purchase programme applies (first
  // touch, chosen above); quote components are labelled list/sale/promo/final.
  const refPct = refDiscount?.pct > 0 ? refDiscount.pct : 0;
  const promoPct = promo?.discountPct > 0 ? promo.discountPct : 0;
  const effectivePct = promoPct > 0 ? promoPct : refPct;
  const quote = quotePrice({ listPrice, salePrice, promoPct: effectivePct, pendingAuth: !!promo?.pendingAuth });
  const hasEffective = quote.promoPct > 0;
  const finalDisplay = quote.finalPrice;
  const priceText = Number.isInteger(finalDisplay) ? String(finalDisplay) : finalDisplay.toFixed(2);
  const saleBadgePct = hasEffective ? quote.promoPct : lifetime.discountPct;
  const display = salePrice;

  return (
    <MarketingLayout>
      <FadeIn as="section" className="pricing-hero">
        <div className="lp-chip">✦ Transparent Pricing</div>
        <h1>Simple Pricing.<br />No Surprises.</h1>
        <p>One payment. Lifetime access to every feature and every future update — no subscriptions, ever.</p>
      </FadeIn>

      <div className="pricing-wrap">
        {refDiscount && (
          <div className="pc-ref-banner" role="status">
            <span className="pc-ref-icon"><i className="fa-solid fa-gift" aria-hidden="true" /></span>
            <div>
              <strong>You have {refDiscount.pct}% off your first paid plan</strong>
              <span>Invited by {refDiscount.referrerName || 'a Scanr user'} - your price: <b>${quote.finalPrice.toFixed(2)}</b> instead of ${display}. Applies to any plan on your first purchase.</span>
            </div>
          </div>
        )}

        <div className="pc-promo" aria-label="Promo code">
          {savedPrompt && (
            <div className="pc-promo-active" role="status">
              <div><strong>Saved code {savedPrompt}</strong><span>Apply it to this account? It was saved on this browser earlier.</span></div>
              <button type="button" className="pc-promo-signin" onClick={() => applyPromo(savedPrompt)}>Apply to my account</button>
              <button type="button" className="pc-promo-signin" onClick={() => { setSavedPrompt(null); clearSavedPromo(); }}>Discard</button>
            </div>
          )}
          {switchPrompt && (
            <div className="pc-promo-active" role="alertdialog" aria-label="Confirm partner switch">
              <div>
                <strong>Switch partner discount?</strong>
                <span>Current: {switchPrompt.current.affiliateName} ({switchPrompt.current.discountPct}% off). New: {switchPrompt.next.affiliateName} ({switchPrompt.next.discountPct}% off, code {switchPrompt.next.code}). You can switch only once and your discount window does not extend.</span>
              </div>
              <button type="button" className="pc-promo-signin" onClick={() => applyPromo(switchPrompt.code, true)}>Switch</button>
              <button type="button" className="pc-promo-signin" onClick={() => setSwitchPrompt(null)}>Keep current</button>
            </div>
          )}
          {promo && (promoPct > 0 || promo.pendingAuth) && (
            <div className="pc-promo-active" role="status">
              <span className="pc-promo-ico"><i className="fa-solid fa-ticket" aria-hidden="true" /></span>
              <div>
                <strong>{promo.pendingAuth ? `Code ${promo.code} is valid — apply after sign-in` : promo.code ? `${promo.discountPct}% off applied — code ${promo.code}` : `Partner discount active — ${promo.discountPct}% off`}</strong>
                <span>
                  {promo.code ? `Partner: ${promo.affiliateName}. ` : ''}
                  {promo.pendingAuth ? 'Sign in or create an account to lock this discount to your account.' : 'Saved to your account for your first paid plan.'}
                </span>
              </div>
              {promo.pendingAuth
                ? <button type="button" className="pc-promo-signin" onClick={handlePromoSignIn}>Sign in to apply</button>
                : <button type="button" className="pc-promo-signin" onClick={removePromo}>Remove code</button>}
            </div>
          )}
          <form className="pc-promo-form" onSubmit={(e) => { e.preventDefault(); applyPromo(); }}>
            <label htmlFor="pc-promo-input"><i className="fa-solid fa-ticket" aria-hidden="true" /> Promo code</label>
            <div className="pc-promo-row">
              <input
                id="pc-promo-input"
                type="text"
                value={promoInput}
                onChange={(e) => setPromoInput(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
                placeholder="e.g. TRADEWITHALI20"
                maxLength={30}
                autoComplete="off"
                spellCheck={false}
              />
              <button type="submit" disabled={promoBusy || !promoInput.trim()}>{promoBusy ? 'Checking…' : 'Apply code'}</button>
            </div>
          </form>
          {promoMsg && <div className={`pc-promo-msg ${promoMsg.kind}`} role="status">{promoMsg.text}</div>}
        </div>

        <div className="pricing-grid">
          {/* FREE TIER */}
          <FadeIn className="pricing-card free">
            <div className="pc-badge free">Free</div>
            <div className="pc-free-amount">$0</div>
            <p className="pc-period">forever</p>
            <hr className="pc-divider" />
            <ul className="pc-features dim">
              <li><span className="pc-check">✓</span>Coin scanner</li>
              <li><span className="pc-check">✓</span>Price alerts &amp; Discord alerts</li>
              <li><span className="pc-check">✓</span>Challenge tracker</li>
              <li><span className="pc-check">✓</span>3 Free AI Analysis/Day</li>
              <li className="excluded">✗ Live trading terminal (Spot &amp; Futures)</li>
              <li className="excluded">✗ Strategy builder</li>
              <li className="excluded">✗ Strategy automation bot</li>
              <li className="excluded">✗ Apex Setup Scanner</li>
            </ul>
            <a className="lp-wa-btn" href="/register?plan=free">Get Started Free</a>
          </FadeIn>

          {/* PREMIUM TIER */}
          <FadeIn className="pricing-card premium">
            <div className="pc-popular">★ POPULAR</div>
            <div className="pc-badge">Lifetime Access</div>
            {(hasEffective || hasDiscount) && <div className="pc-discount-badge">{saleBadgePct}% OFF</div>}
            {(hasEffective || hasDiscount) && <div className="pc-original">List ${quote.listPrice.toFixed(2)}</div>}
            <div className="pc-price-row">
              <span className="pc-currency">$</span>
              <span className="pc-amount">{hasEffective ? priceText : display}</span>
            </div>
            {(hasDiscount || hasEffective) && (
              <div className="pc-sale-label">
                {hasDiscount ? `Sale price $${quote.salePrice.toFixed(2)} (−$${quote.saleAmount.toFixed(2)}). ` : ''}
                {hasEffective ? `${promoPct > 0 ? 'Promo' : 'Referral'} discount ${quote.promoPct}% (−$${quote.promoAmount.toFixed(2)}). Final $${quote.finalPrice.toFixed(2)}.` : discountLabel}
              </div>
            )}
            <p className="pc-period">one time payment</p>
            <hr className="pc-divider" />
            <ul className="pc-features">
              <li><span className="pc-check">✓</span>Coin scanner</li>
              <li><span className="pc-check">✓</span>Price alerts &amp; Discord alerts</li>
              <li><span className="pc-check">✓</span>Challenge tracker</li>
              <li><span className="pc-check">✓</span>Unlimited AI Analysis</li>
              <li><span className="pc-check">✓</span>Live trading terminal (Spot &amp; Futures)</li>
              <li><span className="pc-check">✓</span>Strategy builder</li>
              <li><span className="pc-check">✓</span>Strategy automation bot</li>
              <li><span className="pc-check">✓</span>Apex Setup Scanner</li>
              <li><span className="pc-check">✓</span>All future updates</li>
            </ul>
            <button className="lp-wa-btn premium" onClick={handleUpgradeClick}>🚀 Upgrade to Premium</button>
          </FadeIn>
        </div>

        <FadeIn className="pricing-below">
          <div className="pc-note pc-aff-note">Are you a creator or educator? <a href="/affiliates">Join the Scanr Affiliate Program</a> — share Scanr with your audience and earn commission on payments your audience makes.</div>
          <p className="pc-signin">Already have a license key? <a href="/login">Sign in →</a></p>
          <div className="pc-note">Have questions before purchasing? Email us at support@scanr.me — we're happy to help.</div>
        </FadeIn>
      </div>

      <div className="trust-section">
        <FadeIn as="p" className="trust-heading">Why Traders Choose <span className="lp-logo-text">Scanr</span></FadeIn>
        <FadeIn as="p" className="trust-sub">No tiers, no limits, no surprises.</FadeIn>
        <div className="trust-grid">
          <FadeIn className="trust-item">
            <div className="trust-icon">∞</div>
            <h4>Lifetime Access</h4>
            <p>Pay once and use the platform forever. All future features included at no extra cost.</p>
          </FadeIn>
          <FadeIn className="trust-item">
            <div className="trust-icon">🚀</div>
            <h4>Always Updated</h4>
            <p>New features ship regularly. Your license gives access to every update automatically.</p>
          </FadeIn>
          <FadeIn className="trust-item">
            <div className="trust-icon">🔒</div>
            <h4>Secure by Design</h4>
            <p>Device fingerprinting, single-session enforcement, and encrypted API keys protect you.</p>
          </FadeIn>
          <FadeIn className="trust-item">
            <div className="trust-icon">📧</div>
            <h4>Direct Support</h4>
            <p>Email support from the team. Fast responses, hands-on help through setup and beyond.</p>
          </FadeIn>
        </div>
      </div>
    </MarketingLayout>
  );
}
