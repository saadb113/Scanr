import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import MarketingLayout from '../components/MarketingLayout';
import { api } from '../api/client';
import { slugify } from '../utils/affiliatePricing';
import './Affiliates.css';

const PLATFORM_OPTIONS = [
  { value: 'instagram', label: 'Instagram' },
  { value: 'youtube', label: 'YouTube' },
  { value: 'x', label: 'X (Twitter)' },
  { value: 'tiktok', label: 'TikTok' },
  { value: 'telegram', label: 'Telegram' },
  { value: 'facebook', label: 'Facebook' },
  { value: 'website', label: 'Website / Blog' },
  { value: 'other', label: 'Other' },
];

const FALLBACK_PROGRAMME = { discountPct: 20, commissionPct: 20, attributionDays: 30, clearanceDays: 14 };

const emptyHandle = () => ({ platform: 'instagram', handle: '', followerCount: '' });

export default function Affiliates() {
  const [params] = useSearchParams();
  const invalidLink = params.get('invalid') === '1';
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [handles, setHandles] = useState([emptyHandle()]);
  const [slug, setSlug] = useState('');
  const [slugState, setSlugState] = useState({ loading: false, checked: '', valid: false, available: false, error: '', linkPreview: '' });
  const [promoPlan, setPromoPlan] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [done, setDone] = useState(null);
  const slugReq = useRef(0);
  const [programme, setProgramme] = useState(FALLBACK_PROGRAMME);
  useEffect(() => {
    api.get('/api/public/affiliate/programme')
      .then((d) => { if (d?.ok) setProgramme({ ...FALLBACK_PROGRAMME, ...d }); })
      .catch(() => {});
  }, []);
  const DEFAULT_DISCOUNT_PCT = programme.discountPct;
  const DEFAULT_COMMISSION_PCT = programme.commissionPct;
  const ATTRIBUTION_DAYS = programme.attributionDays;
  const CLEARANCE_DAYS = programme.clearanceDays;

  // Live slug availability check (debounced).
  useEffect(() => {
    const s = slugify(slug);
    if (!s) { setSlugState({ loading: false, checked: '', valid: false, available: false, error: '', linkPreview: '' }); return undefined; }
    const seq = ++slugReq.current;
    setSlugState((prev) => ({ ...prev, loading: true, checked: s, error: '' }));
    const id = setTimeout(async () => {
      try {
        const d = await api.get(`/api/public/affiliate/slug-check?slug=${encodeURIComponent(s)}`);
        if (seq !== slugReq.current) return;
        setSlugState({ loading: false, checked: s, valid: !!d.valid, available: !!d.available, error: d.error || '', linkPreview: d.linkPreview || '' });
      } catch {
        if (seq === slugReq.current) setSlugState({ loading: false, checked: s, valid: false, available: false, error: 'Could not check that name right now.', linkPreview: '' });
      }
    }, 350);
    return () => clearTimeout(id);
  }, [slug]);

  const cleanedHandles = useMemo(() => handles
    .filter((h) => h.handle.trim())
    .map((h) => ({ platform: h.platform, handle: h.handle.trim(), followerCount: Math.max(0, Math.round(Number(h.followerCount) || 0)) })), [handles]);

  function updateHandle(i, patch) { setHandles((prev) => prev.map((h, idx) => (idx === i ? { ...h, ...patch } : h))); }
  function addHandle() { setHandles((prev) => (prev.length >= 6 ? prev : [...prev, emptyHandle()])); }
  function removeHandle(i) { setHandles((prev) => (prev.length <= 1 ? prev : prev.filter((_, idx) => idx !== i))); }

  async function submit(e) {
    e.preventDefault();
    if (submitting) return;
    setFormError('');
    if (name.trim().length < 2) { setFormError('Enter your full name.'); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setFormError('Enter a valid email address.'); return; }
    if (!cleanedHandles.length) { setFormError('Add at least one social handle so we can review your channels.'); return; }
    if (!slug.trim()) { setFormError('Choose your preferred link name.'); return; }
    if (slugState.checked === slugify(slug) && !slugState.available) { setFormError(slugState.error || 'That link name is already taken. Try another.'); return; }
    if (promoPlan.trim().length < 10) { setFormError('Tell us a little about how you plan to promote Scanr (at least 10 characters).'); return; }
    setSubmitting(true);
    try {
      const res = await api.post('/api/public/affiliate-apply', {
        name: name.trim(), email: email.trim(), socialHandles: cleanedHandles, preferredSlug: slugify(slug), promoPlan: promoPlan.trim(),
      });
      setDone(res.application || { status: 'pending', message: "Application received! Applications are reviewed manually." });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      setFormError(err.message || 'Could not submit your application. Try again.');
    } finally {
      setSubmitting(false);
    }
  }

  function resetForm() {
    setDone(null); setName(''); setEmail(''); setHandles([emptyHandle()]); setSlug(''); setPromoPlan(''); setFormError('');
    setSlugState({ loading: false, checked: '', valid: false, available: false, error: '', linkPreview: '' });
  }

  const slugPreview = slugState.linkPreview || (slugify(slug) ? `/r/${slugify(slug)}` : '/r/your-name');
  const slugTone = !slug.trim() ? '' : slugState.loading ? 'checking' : slugState.available ? 'ok' : slugState.checked === slugify(slug) && slugState.error ? 'bad' : '';

  return (
    <MarketingLayout>
      <div className="afp-root">
        {invalidLink && (
          <div className="afp-notice" role="status">
            <i className="fa-solid fa-circle-info" aria-hidden="true" /> That affiliate link isn&apos;t active. Apply below to get your own.
          </div>
        )}

        <section className="afp-hero">
          <span className="afp-chip"><i className="fa-solid fa-handshake" aria-hidden="true" /> Partner Program</span>
          <h1>Earn with <span className="afp-grad">Scanr.</span></h1>
          <p>Share the trading workspace you already use. Your audience gets a discount, and you earn commission on the payments they make.</p>
          <div className="afp-hero-cta">
            <a className="afp-btn primary" href="#apply">Apply to become an affiliate <i className="fa-solid fa-arrow-right" aria-hidden="true" /></a>
            <Link className="afp-btn ghost" to="/pricing">See pricing</Link>
          </div>
          <div className="afp-hero-stats">
            <div className="afp-hero-stat"><strong>{DEFAULT_COMMISSION_PCT}%</strong><span>commission on net revenue</span></div>
            <div className="afp-hero-stat"><strong>{DEFAULT_DISCOUNT_PCT}% off</strong><span>for your audience&apos;s first payment</span></div>
            <div className="afp-hero-stat"><strong>{ATTRIBUTION_DAYS} days</strong><span>link attribution window</span></div>
          </div>
        </section>

        <section className="afp-section" aria-labelledby="afp-how">
          <h2 id="afp-how">How the programme works</h2>
          <p className="afp-section-sub">A simple, transparent partnership. Approved partners get everything they need in one private dashboard.</p>
          <div className="afp-steps">
            <div className="afp-step"><span className="afp-step-ico"><i className="fa-solid fa-paper-plane" aria-hidden="true" /></span><em>01</em><h3>Apply</h3><p>Tell us about your channels and the link name you want. Applications are reviewed manually.</p></div>
            <div className="afp-step"><span className="afp-step-ico"><i className="fa-solid fa-link" aria-hidden="true" /></span><em>02</em><h3>Get your link &amp; code</h3><p>Once approved you get a personal link (scanr /r/yourname) and a coupon code your audience can use at checkout.</p></div>
            <div className="afp-step"><span className="afp-step-ico"><i className="fa-solid fa-users" aria-hidden="true" /></span><em>03</em><h3>Share Scanr</h3><p>Post a review, tutorial, or trade breakdown. Anyone who signs up through your link or code is attributed to you for {ATTRIBUTION_DAYS} days.</p></div>
            <div className="afp-step"><span className="afp-step-ico"><i className="fa-solid fa-sack-dollar" aria-hidden="true" /></span><em>04</em><h3>Earn on payments</h3><p>You earn commission on the amount your referred users actually pay — after their discount.</p></div>
          </div>
        </section>

        <section className="afp-section afp-split" aria-labelledby="afp-who">
          <div className="afp-pitch">
            <h2 id="afp-who">Who is it for?</h2>
            <p>Creators, educators and traders who help people trade smarter.</p>
            <ul className="afp-ticks">
              <li><i className="fa-solid fa-check" aria-hidden="true" /><span><b>Commission on net collected.</b> Paid on the amount actually collected after your audience discount.</span></li>
              <li><i className="fa-solid fa-check" aria-hidden="true" /><span><b>First touch wins.</b> Attribution is set by the first partner link or code; switching needs the user&apos;s explicit confirmation and is capped.</span></li>
              <li><i className="fa-solid fa-check" aria-hidden="true" /><span><b>Clear refund rules.</b> Commissions clear after the {CLEARANCE_DAYS}-day refund window; refunds and chargebacks are reversed automatically.</span></li>
              <li><i className="fa-solid fa-check" aria-hidden="true" /><span><b>Private dashboard.</b> An unguessable link shows your clicks, signups, conversions, earnings and payouts — no extra login to remember.</span></li>
            </ul>
            <div className="afp-payout-note">
              <i className="fa-solid fa-wallet" aria-hidden="true" />
              <div><strong>Payouts on request</strong><span>Bank transfer, JazzCash, Easypaisa, PayPal or crypto — recorded with a reference for every payout.</span></div>
            </div>
          </div>

          <div className="afp-form-card" id="apply">
            {done ? (
              <div className="afp-done" role="status">
                <span className="afp-done-ico"><i className="fa-solid fa-circle-check" aria-hidden="true" /></span>
                <h2>Application received!</h2>
                <p>{done.message || "Thanks for applying. Applications are reviewed manually."}</p>
                <div className="afp-done-meta">
                  <span><i className="fa-solid fa-hourglass-half" aria-hidden="true" /> Status: Pending review</span>
                  <span><i className="fa-solid fa-link" aria-hidden="true" /> Requested link: /r/{slugify(slug)}</span>
                </div>
                <div className="afp-done-actions">
                  <Link className="afp-btn primary" to="/pricing">Explore Scanr</Link>
                  <button type="button" className="afp-btn ghost" onClick={resetForm}>Submit another application</button>
                </div>
              </div>
            ) : (
              <>
                <div className="afp-form-head">
                  <span className="afp-form-kicker">Affiliate application</span>
                  <h2>Become a Scanr partner</h2>
                  <p>We review every application by hand. Approved partners get a link, a coupon code and a private dashboard.</p>
                </div>
                {formError && <div className="afp-alert err" role="alert"><i className="fa-solid fa-circle-exclamation" aria-hidden="true" /><span>{formError}</span></div>}
                <form className="afp-form" onSubmit={submit} noValidate>
                  <div className="afp-row2">
                    <label className="afp-field">
                      <span>Full name</span>
                      <input type="text" name="name" autoComplete="name" placeholder="e.g. Ali Raza" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />
                    </label>
                    <label className="afp-field">
                      <span>Email address</span>
                      <input type="email" name="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={254} required />
                    </label>
                  </div>

                  <div className="afp-field">
                    <span>Social channels</span>
                    <div className="afp-handles">
                      {handles.map((h, i) => (
                        <div className="afp-handle-row" key={i}>
                          <select aria-label={`Channel ${i + 1} platform`} value={h.platform} onChange={(e) => updateHandle(i, { platform: e.target.value })}>
                            {PLATFORM_OPTIONS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
                          </select>
                          <input type="text" aria-label={`Channel ${i + 1} handle`} placeholder="@handle or channel URL" value={h.handle} onChange={(e) => updateHandle(i, { handle: e.target.value })} maxLength={100} />
                          <input type="number" aria-label={`Channel ${i + 1} followers`} placeholder="Followers" min="0" step="100" value={h.followerCount} onChange={(e) => updateHandle(i, { followerCount: e.target.value })} />
                          {handles.length > 1 && (
                            <button type="button" className="afp-handle-del" onClick={() => removeHandle(i)} aria-label={`Remove channel ${i + 1}`}><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
                          )}
                        </div>
                      ))}
                    </div>
                    {handles.length < 6 && (
                      <button type="button" className="afp-add-handle" onClick={addHandle}><i className="fa-solid fa-plus" aria-hidden="true" /> Add another channel</button>
                    )}
                  </div>

                  <label className={`afp-field afp-slug-field ${slugTone}`}>
                    <span>Preferred link name</span>
                    <div className="afp-slug-box">
                      <span className="afp-slug-prefix">{origin.replace(/^https?:\/\//, '')}/r/</span>
                      <input type="text" name="preferredSlug" inputMode="url" autoCapitalize="none" spellCheck={false} placeholder="yourname" value={slug} onChange={(e) => setSlug(slugify(e.target.value))} maxLength={30} required />
                      <span className="afp-slug-ico" aria-hidden="true">
                        {slugState.loading ? <i className="fa-solid fa-circle-notch fa-spin" /> : slugState.available ? <i className="fa-solid fa-circle-check" /> : (slug && slugState.checked === slugify(slug) && slugState.error ? <i className="fa-solid fa-circle-xmark" /> : null)}
                      </span>
                    </div>
                    <small className="afp-hint">
                      {slugState.loading ? 'Checking availability…'
                        : slugState.available ? <>Available — your link will be <b>{origin}{slugPreview}</b></>
                          : (slug && slugState.checked === slugify(slug) && slugState.error) ? slugState.error
                            : 'Lowercase letters, numbers and hyphens (3–30 characters).'}
                    </small>
                  </label>

                  <label className="afp-field">
                    <span>How do you plan to promote Scanr?</span>
                    <textarea name="promoPlan" rows={4} placeholder="Tell us about your content, audience and how you'd introduce Scanr (tutorials, reviews, live streams…)" value={promoPlan} onChange={(e) => setPromoPlan(e.target.value)} maxLength={800} required />
                  </label>

                  <div className="afp-terms">By applying you agree to promote Scanr honestly and disclose your affiliate relationship where required.</div>
                  <button type="submit" className="afp-btn primary afp-submit" disabled={submitting}>
                    {submitting ? <><i className="fa-solid fa-circle-notch fa-spin" aria-hidden="true" /> Submitting…</> : <>Submit application <i className="fa-solid fa-arrow-right" aria-hidden="true" /></>}
                  </button>
                </form>
              </>
            )}
          </div>
        </section>

        <section className="afp-faq" aria-label="Programme questions">
          <div className="afp-faq-item"><h3>How is commission calculated?</h3><p>Commission is a percentage of the net amount your referred user actually pays — after their discount. If they pay $20 on a $25 plan, a {DEFAULT_COMMISSION_PCT}% partner earns ${(20 * DEFAULT_COMMISSION_PCT / 100).toFixed(2)}.</p></div>
          <div className="afp-faq-item"><h3>What payments earn commission?</h3><p>Commission is earned on payments collected from users attributed to you. Scanr lifetime access is a one-time payment, so commission applies to that purchase.</p></div>
          <div className="afp-faq-item"><h3>When do commissions get paid?</h3><p>Commissions stay pending through the {CLEARANCE_DAYS}-day refund window, then become available for payout. Refunds or chargebacks reverse the matching commission.</p></div>
        </section>
      </div>
    </MarketingLayout>
  );
}
