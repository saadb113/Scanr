import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import './Referrals.css';

const fmtDate = (d) => {
  if (!d) return '-';
  try { return new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); } catch { return '-'; }
};
const initials = (name) => {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return parts.slice(0, 2).map((p) => p[0].toUpperCase()).join('');
};
const cap = (s) => (s ? String(s).charAt(0).toUpperCase() + String(s).slice(1) : '');

export default function Referrals() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [copied, setCopied] = useState('');

  const load = useCallback(async () => {
    try {
      const d = await api.get('/api/referrals/me');
      setData(d);
      setError('');
    } catch (e) {
      setError(e.message || 'Could not load your referrals.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!copied) return undefined;
    const id = setTimeout(() => setCopied(''), 2200);
    return () => clearTimeout(id);
  }, [copied]);

  const code = data?.code || '';
  const link = code ? `${window.location.origin}${data.linkPath || `/register?ref=${code}`}` : '';
  const stats = data?.stats || { clicks: 0, signups: 0, paidConversions: 0, rewardsEarned: 0, freeMonthsEarned: 0 };
  const referrals = data?.referrals || [];
  const rewards = data?.rewards || [];
  const discount = data?.discount || null;
  const quota = data?.quota || null;
  const program = data?.program || { discountPct: 20, rewardMonths: 1, maxReferralsPerYear: 12 };
  const maxPerYear = program.maxReferralsPerYear || 12;

  async function createLink() {
    if (creating) return;
    setCreating(true);
    setError('');
    try {
      await api.post('/api/referrals/link');
      await load();
    } catch (e) {
      setError(e.message || 'Could not create your referral link.');
    } finally {
      setCreating(false);
    }
  }

  async function copy(text, which) {
    if (!text) return;
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
      else throw new Error('no clipboard');
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      } catch { /* copying is best-effort */ }
    }
    setCopied(which);
  }

  const shareText = link ? `Join me on Scanr — the crypto trading workspace I use. Sign up with my link and get ${program.discountPct}% off your first paid plan: ${link}` : '';
  const waHref = link ? `https://wa.me/?text=${encodeURIComponent(shareText)}` : '#';

  return (
    <div className="page-shell rf-page">
      <div className="page-head rf-head">
        <div>
          <div className="eyebrow"><i className="fa-solid fa-user-plus" aria-hidden="true" /> Referrals</div>
          <h1 className="page-title">Invite friends. <em>Earn free months.</em></h1>
          <p className="rf-sub">Share your link — they get {program.discountPct}% off their first paid plan, you get {program.rewardMonths} month free every time they upgrade. Up to {maxPerYear} referrals a year.</p>
        </div>
        {code && (
          <div className="rf-head-actions">
            <a className="rf-btn outline" href={waHref} target="_blank" rel="noreferrer">
              <i className="fa-brands fa-whatsapp" aria-hidden="true" /> Share on WhatsApp
            </a>
            <button type="button" className="rf-btn primary" onClick={() => copy(link, 'link')}>
              <i className={`fa-solid ${copied === 'link' ? 'fa-check' : 'fa-link'}`} aria-hidden="true" /> {copied === 'link' ? 'Link copied' : 'Copy link'}
            </button>
          </div>
        )}
      </div>

      {error && <div className="rf-error" role="alert"><i className="fa-solid fa-circle-exclamation" aria-hidden="true" /> {error}</div>}

      {discount?.eligible && (
        <div className="rf-discount" role="status">
          <span className="rf-discount-icon"><i className="fa-solid fa-gift" aria-hidden="true" /></span>
          <div>
            <strong>You have {discount.pct}% off your first paid plan.</strong>
            <span>Invited by {discount.referrerName || 'a Scanr user'} — the discount is yours on any plan, and applies to your first purchase.</span>
          </div>
        </div>
      )}

      {loading ? (
        <div className="rf-card rf-state" role="status"><i className="fa-solid fa-circle-notch fa-spin" aria-hidden="true" /> Loading your referrals.</div>
      ) : (
        <>
          <div className="rf-top">
            <section className="rf-card rf-how" aria-label="How referrals work">
              <h2 className="rf-card-title">How it works</h2>
              <ol className="rf-steps">
                <li>
                  <span className="rf-step-n">1</span>
                  <div><strong>Share your link</strong><span>Send it to a friend or post it anywhere. Every sign-up through it is tracked to your account.</span></div>
                </li>
                <li>
                  <span className="rf-step-n">2</span>
                  <div><strong>They save {program.discountPct}%</strong><span>Your friend gets {program.discountPct}% off their first paid purchase on any plan.</span></div>
                </li>
                <li>
                  <span className="rf-step-n">3</span>
                  <div><strong>You earn {program.rewardMonths} month free</strong><span>When they buy a paid plan, {program.rewardMonths} month free on a paid plan is banked to your account.</span></div>
                </li>
              </ol>
              <p className="rf-fine">Rewards are saved as soon as a referred friend upgrades and are applied when paid plans go live. Each account can refer up to {maxPerYear} people per calendar year.</p>
            </section>

            <section className="rf-card rf-link-card" aria-label="Your referral link">
              <div className="rf-link-head">
                <h2 className="rf-card-title">Your referral link</h2>
                {code && <span className="rf-code-chip">Code <b>{code}</b></span>}
              </div>
              {!code ? (
                <div className="rf-link-empty">
                  <span className="rf-link-illustration"><i className="fa-solid fa-share-nodes" aria-hidden="true" /></span>
                  <strong>Create your personal referral link</strong>
                  <p>One link per account. It tracks who signs up with it and who upgrades to a paid plan.</p>
                  <button type="button" className="rf-btn primary lg" onClick={createLink} disabled={creating}>
                    <i className={`fa-solid ${creating ? 'fa-circle-notch fa-spin' : 'fa-wand-magic-sparkles'}`} aria-hidden="true" /> {creating ? 'Creating…' : 'Create my referral link'}
                  </button>
                </div>
              ) : (
                <>
                  <div className="rf-link-row">
                    <input className="rf-link-input" readOnly value={link} aria-label="Your referral link" onFocus={(e) => e.target.select()} />
                    <button type="button" className="rf-btn primary" onClick={() => copy(link, 'link')}>
                      <i className={`fa-solid ${copied === 'link' ? 'fa-check' : 'fa-copy'}`} aria-hidden="true" /> {copied === 'link' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <div className="rf-link-actions">
                    <button type="button" className="rf-btn outline sm" onClick={() => copy(code, 'code')}>
                      <i className={`fa-solid ${copied === 'code' ? 'fa-check' : 'fa-hashtag'}`} aria-hidden="true" /> {copied === 'code' ? 'Code copied' : 'Copy code'}
                    </button>
                    <a className="rf-btn outline sm" href={waHref} target="_blank" rel="noreferrer">
                      <i className="fa-brands fa-whatsapp" aria-hidden="true" /> WhatsApp
                    </a>
                    <span className="rf-share-hint">Friend signs up through this link → {program.discountPct}% off · you earn {program.rewardMonths} month free</span>
                  </div>
                  {quota && quota.remaining === 0 && (
                    <div className="rf-limit-note" role="status">
                      <i className="fa-solid fa-circle-exclamation" aria-hidden="true" /> Annual limit reached — new sign-ups through your link won&apos;t be attributed until 1 Jan {quota.year + 1}.
                    </div>
                  )}
                </>
              )}
              {copied && copied !== 'code' && <div className="rf-copied" role="status">Link copied to clipboard</div>}
            </section>
          </div>

          <div className="rf-stats" aria-label="Referral stats">
            <div className="rf-stat">
              <span className="rf-stat-icon"><i className="fa-solid fa-user-plus" aria-hidden="true" /></span>
              <div><small>Signed up</small><b>{stats.signups}</b></div>
            </div>
            <div className="rf-stat">
              <span className="rf-stat-icon paid"><i className="fa-solid fa-crown" aria-hidden="true" /></span>
              <div><small>Paid plans</small><b>{stats.paidConversions}</b></div>
            </div>
            <div className="rf-stat">
              <span className="rf-stat-icon gift"><i className="fa-solid fa-gift" aria-hidden="true" /></span>
              <div><small>Free months earned</small><b>{stats.freeMonthsEarned}</b></div>
            </div>
            <div className="rf-stat">
              <span className="rf-stat-icon click"><i className="fa-solid fa-arrow-pointer" aria-hidden="true" /></span>
              <div><small>Link clicks</small><b>{stats.clicks}</b></div>
            </div>
          </div>

          {quota && (
            <div className={`rf-quota${quota.remaining === 0 ? ' full' : ''}`} role="status">
              <div className="rf-quota-head">
                <span><i className="fa-solid fa-gauge-high" aria-hidden="true" /> Annual referral limit</span>
                <b>{quota.used} of {quota.max} used in {quota.year}</b>
              </div>
              <div className="rf-quota-bar" aria-hidden="true">
                <span style={{ width: `${Math.min(100, Math.round((quota.used / Math.max(1, quota.max)) * 100))}%` }} />
              </div>
              <small>
                {quota.remaining === 0
                  ? `Limit reached — your link accepts new referrals again from 1 Jan ${quota.year + 1}.`
                  : `${quota.remaining} referral${quota.remaining === 1 ? '' : 's'} left this year · resets 1 Jan ${quota.year + 1}.`}
              </small>
            </div>
          )}

          <div className="rf-grid">
            <section className="rf-card rf-people-card" aria-label="People who signed up with your link">
              <div className="rf-card-head">
                <h2 className="rf-card-title">People who joined with your link</h2>
                <span className="rf-count">{referrals.length}</span>
              </div>
              {referrals.length === 0 ? (
                <div className="rf-empty">
                  <i className="fa-solid fa-user-group" aria-hidden="true" />
                  <strong>No sign-ups yet</strong>
                  <span>{code ? 'Share your link to get your first referral.' : 'Create your referral link above to get started.'}</span>
                </div>
              ) : (
                <ul className="rf-people">
                  {referrals.map((r) => (
                    <li key={r.id} className="rf-person">
                      <span className={`rf-avatar${r.status === 'paid' ? ' paid' : ''}`} aria-hidden="true">{initials(r.name)}</span>
                      <div className="rf-person-main">
                        <strong>{r.name}</strong>
                        <small>{r.email}</small>
                      </div>
                      <div className="rf-person-meta">
                        {r.status === 'paid' ? (
                          <span className="rf-pill paid"><i className="fa-solid fa-circle-check" aria-hidden="true" /> Paid{cap(r.plan) ? ` · ${cap(r.plan)}` : ''}</span>
                        ) : (
                          <span className="rf-pill signed">Signed up</span>
                        )}
                        <small>Joined {fmtDate(r.signedUpAt)}{r.status === 'paid' && r.paidAt ? ` · paid ${fmtDate(r.paidAt)}` : ''}</small>
                      </div>
                      <div className="rf-person-reward">
                        {r.status === 'paid' ? (
                          <span className={`rf-pill reward${r.reward?.status === 'applied' ? ' applied' : ''}`}>
                            <i className="fa-solid fa-gift" aria-hidden="true" /> +{r.reward?.months || program.rewardMonths} month free
                          </span>
                        ) : (
                          <span className="rf-person-hint">{r.discountPct}% off waiting</span>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="rf-card rf-rewards-card" aria-label="Your referral rewards">
              <div className="rf-card-head">
                <h2 className="rf-card-title">Your rewards</h2>
                <span className="rf-count">{rewards.length}</span>
              </div>
              {rewards.length === 0 ? (
                <div className="rf-empty">
                  <i className="fa-solid fa-gift" aria-hidden="true" />
                  <strong>No rewards yet</strong>
                  <span>Every referred friend who buys a paid plan earns you {program.rewardMonths} month free on a paid plan.</span>
                </div>
              ) : (
                <ul className="rf-rewards">
                  {rewards.map((rw) => (
                    <li key={rw.id} className={`rf-reward${rw.status === 'applied' ? ' applied' : ''}`}>
                      <span className="rf-reward-icon"><i className="fa-solid fa-gift" aria-hidden="true" /></span>
                      <div className="rf-reward-main">
                        <strong>{rw.title || program.rewardTitle}</strong>
                        <small>{rw.referredName} upgraded{cap(rw.appliedPlan) ? ` · applied to ${cap(rw.appliedPlan)}` : ''} · {fmtDate(rw.status === 'applied' ? rw.appliedAt : rw.earnedAt)}</small>
                      </div>
                      <span className={`rf-pill ${rw.status === 'applied' ? 'paid' : 'earned'}`}>
                        {rw.status === 'applied' ? 'Applied' : rw.status === 'void' ? 'Void' : 'Earned'}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="rf-fine">Free-month rewards stay banked here until the paid-plan system applies them.</p>
            </section>
          </div>

          <p className="rf-foot">Referral discount: {program.discountPct}% off a new user&apos;s first paid purchase on any plan. Referrer reward: {program.rewardMonths} month free on a paid plan for each referral who upgrades. One reward per referred account.</p>
        </>
      )}
    </div>
  );
}
