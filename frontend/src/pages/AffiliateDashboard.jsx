import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import MarketingLayout from '../components/MarketingLayout';
import { api } from '../api/client';
import { formatMoney } from '../utils/affiliatePricing';
import './AffiliateDashboard.css';

const fmtDate = (d) => {
  if (!d) return '—';
  try { return new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }); } catch { return '—'; }
};
const money = (n, cur = 'USD') => formatMoney(n, cur);
const pct = (n) => `${Number(n || 0) % 1 === 0 ? Number(n || 0) : Number(n || 0).toFixed(2)}%`;
const cap = (s) => (s ? String(s).charAt(0).toUpperCase() + String(s).slice(1) : '');
const badgeClass = (s) => `afd-badge ${s || 'pending'}`;

async function copyText(text) {
  try { if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; } } catch { /* legacy fallback */ }
  try {
    const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok;
  } catch { return false; }
}

export default function AffiliateDashboard() {
  const { token } = useParams();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [rotating, setRotating] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const d = await api.get(`/api/public/affiliate-dashboard/${encodeURIComponent(token || '')}?page=${page}&pageSize=50`);
      setData(d);
    } catch (e) {
      setError(e.status === 404 ? 'This affiliate dashboard link is not valid. Check that you copied the full link.' : (e.message || 'Could not load your dashboard.'));
    } finally { setLoading(false); }
  }, [token, page]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!copied) return undefined;
    const id = setTimeout(() => setCopied(''), 2200);
    return () => clearTimeout(id);
  }, [copied]);

  async function copy(label, value) {
    if (!value) return;
    const ok = await copyText(value);
    setCopied(ok ? label : 'err');
  }

  if (loading) {
    return <MarketingLayout><div className="afd-root"><div className="afd-state"><i className="fa-solid fa-circle-notch fa-spin" aria-hidden="true" /> Loading your dashboard…</div></div></MarketingLayout>;
  }
  if (error || !data) {
    return (
      <MarketingLayout>
        <div className="afd-root">
          <div className="afd-state err" role="alert">
            <span className="afd-state-ico"><i className="fa-solid fa-link-slash" aria-hidden="true" /></span>
            <h1>Dashboard not available</h1>
            <p>{error || 'This affiliate dashboard link is not valid.'}</p>
            <Link className="afd-btn primary" to="/affiliates">Apply to the partner programme</Link>
          </div>
        </div>
      </MarketingLayout>
    );
  }

  const a = data.affiliate || {};
  const m = data.metrics || {};
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const link = `${origin}${a.referralPath || `/r/${a.slug || ''}`}`;
  const attrs = data.attributions || [];
  const commissions = data.commissions || [];
  const payouts = data.payouts || [];
  const terms = data.terms || { attributionDays: 30, clearanceDays: 14 };

  return (
    <MarketingLayout>
      <div className="afd-root">
        <header className="afd-head">
          <div>
            <span className="afd-chip"><i className="fa-solid fa-chart-pie" aria-hidden="true" /> Affiliate Dashboard</span>
            <h1>Welcome, {a.name || 'Partner'}</h1>
            <p>Your private stats page — bookmark this link and don&apos;t share it publicly.</p>
          </div>
          <div className="afd-head-side">
            <span className={badgeClass(a.status)}>{cap(a.status)}</span>
            <small>Partner since {fmtDate(a.approvedAt || a.appliedAt)}</small>
          </div>
        </header>

        {a.status === 'suspended' && (
          <div className="afd-warn" role="status"><i className="fa-solid fa-circle-pause" aria-hidden="true" /> Your affiliate account is suspended: no new attribution or commission accrual, your audience&apos;s pending discount is honoured, and approved commissions are payable after admin review. This dashboard is read-only.</div>
        )}

        <section className="afd-cards" aria-label="Your referral link and coupon code">
          <div className="afd-share-card">
            <span className="afd-card-label">Your referral link</span>
            <div className="afd-copy-row">
              <input className="afd-link-inp" type="text" readOnly value={link} aria-label="Your referral link" onFocus={(e) => e.target.select()} />
              <button type="button" className="afd-btn" onClick={() => copy('link', link)}>
                <i className={`fa-solid ${copied === 'link' ? 'fa-check' : 'fa-copy'}`} aria-hidden="true" /> {copied === 'link' ? 'Copied' : 'Copy link'}
              </button>
            </div>
            <p className="afd-card-hint">Anyone who opens this link and creates an account is attributed to you for {terms.attributionDays} days.</p>
          </div>
          <div className="afd-share-card code">
            <span className="afd-card-label">Your coupon code</span>
            <div className="afd-copy-row">
              <strong className="afd-code">{a.couponCode || '—'}</strong>
              <button type="button" className="afd-btn" onClick={() => copy('code', a.couponCode)}>
                <i className={`fa-solid ${copied === 'code' ? 'fa-check' : 'fa-copy'}`} aria-hidden="true" /> {copied === 'code' ? 'Copied' : 'Copy code'}
              </button>
            </div>
            <p className="afd-card-hint">Your audience gets <b>{pct(a.discountPct)} off</b> their first payment with this code at checkout. You earn <b>{pct(a.commissionPct)}</b> commission on net revenue.</p>
          </div>
        </section>

        <section className="afd-stats" aria-label="Performance summary">
          <div className="afd-stat"><span className="afd-stat-label">Link clicks</span><strong>{Number(m.clicks || 0).toLocaleString()}</strong><small>visits through your link</small></div>
          <div className="afd-stat"><span className="afd-stat-label">Signups</span><strong>{Number(m.referred || 0).toLocaleString()}</strong><small>{m.pendingAttributions || 0} pending · {m.expired || 0} expired</small></div>
          <div className="afd-stat"><span className="afd-stat-label">Conversions (net)</span><strong>{Number(m.conversions || 0).toLocaleString()}</strong><small>{m.refundedConversions || 0} refunded</small></div>
          <div className="afd-stat"><span className="afd-stat-label">Pending clearance</span><strong>{money(m.pendingCommission)}</strong><small>{m.pendingCount || 0} commission{m.pendingCount === 1 ? '' : 's'} in refund window</small></div>
          <div className="afd-stat"><span className="afd-stat-label">Ready to pay out</span><strong>{money(m.payableNow ?? m.approvedCommission)}</strong><small>{m.approvedCount || 0} approved{m.clawbackOutstanding ? ` · ${money(m.clawbackOutstanding)} clawback` : ''}</small></div>
          <div className="afd-stat highlight"><span className="afd-stat-label">Lifetime paid</span><strong>{money(m.paidCommission)}</strong><small>{m.reversedCommission ? `${money(m.reversedCommission)} reversed` : 'Total commission paid to you'}</small></div>
        </section>

        <p className="afd-method">
          <i className="fa-solid fa-circle-info" aria-hidden="true" /> Commission is {pct(a.commissionPct)} of the net amount your referred users actually pay (after discount), on payments collected. Pending commissions clear after {terms.clearanceDays} days with no refund or chargeback. Net revenue referred so far: <b>{money(m.netRevenue)}</b>.
        </p>

        <section className="afd-panel" aria-labelledby="afd-ref-h">
          <div className="afd-panel-head"><h2 id="afd-ref-h">Your referrals</h2><span>Showing {attrs.length} of {data.pagination?.attributions?.total ?? attrs.length}</span></div>
          {attrs.length === 0 ? (
            <div className="afd-empty"><i className="fa-solid fa-user-plus" aria-hidden="true" /><span>No signups yet — share your link or coupon code to get started.</span></div>
          ) : (
            <div className="afd-table-wrap">
              <table className="afd-table">
                <thead><tr><th>User</th><th>Source</th><th>Joined</th><th>Status</th><th>First payment</th></tr></thead>
                <tbody>
                  {attrs.map((r, i) => (
                    <tr key={i}>
                      <td><strong>{r.name || 'Scanr user'}</strong><small>{r.email}</small></td>
                      <td>{r.source === 'code' ? <span className="afd-pill">Coupon code</span> : <span className="afd-pill">Link</span>}</td>
                      <td>{fmtDate(r.attributedAt)}</td>
                      <td><span className={badgeClass(r.status)}>{cap(r.status)}</span></td>
                      <td>{r.firstPaymentAt ? fmtDate(r.firstPaymentAt) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="afd-panel" aria-labelledby="afd-com-h">
          <div className="afd-panel-head"><h2 id="afd-com-h">Commission ledger</h2><span>Showing {commissions.length} of {data.pagination?.commissions?.total ?? commissions.length}</span></div>
          {commissions.length === 0 ? (
            <div className="afd-empty"><i className="fa-solid fa-receipt" aria-hidden="true" /><span>No commissions yet. They appear here when someone you refer makes a payment.</span></div>
          ) : (
            <div className="afd-table-wrap">
              <table className="afd-table">
                <thead><tr><th>Date</th><th>Payment</th><th>Net paid</th><th>Your rate</th><th>Commission</th><th>Status</th></tr></thead>
                <tbody>
                  {commissions.map((c) => (
                    <tr key={c.id}>
                      <td>{fmtDate(c.createdAt)}</td>
                      <td><strong>{c.plan || 'pro'}</strong><small>{c.reference || ''}</small></td>
                      <td>{money(c.netAmountPaid, c.currency)}{Number(c.discountPct) > 0 ? <small>{pct(c.discountPct)} discount applied</small> : null}</td>
                      <td>{pct(c.commissionPct)}</td>
                      <td><strong>{money(c.commissionAmount, c.currency)}</strong></td>
                      <td><span className={badgeClass(c.status)}>{cap(c.status)}</span>{c.status === 'reversed' && c.reversalReason ? <small>{c.reversalReason}</small> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="afd-panel" aria-labelledby="afd-pay-h">
          <div className="afd-panel-head"><h2 id="afd-pay-h">Payout history</h2><span>Showing {payouts.length} of {data.pagination?.payouts?.total ?? payouts.length} · method: {cap(a.payoutMethod || 'bank')}</span></div>
          {payouts.length === 0 ? (
            <div className="afd-empty"><i className="fa-solid fa-wallet" aria-hidden="true" /><span>No payouts yet. Approved commissions are paid out by the Scanr team.</span></div>
          ) : (
            <div className="afd-table-wrap">
              <table className="afd-table">
                <thead><tr><th>Paid on</th><th>Method</th><th>Reference</th><th>Commissions</th><th>Amount</th></tr></thead>
                <tbody>
                  {payouts.map((p) => (
                    <tr key={p.id}>
                      <td>{fmtDate(p.paidAt)}</td>
                      <td>{cap(p.payoutMethod)}</td>
                      <td><strong>{p.payoutReference}</strong>{p.note ? <small>{p.note}</small> : null}</td>
                      <td>{(p.commissionIds || []).length}</td>
                      <td><strong>{money(p.totalAmount, p.currency)}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {(data.pagination?.commissions?.hasMore || page > 1) && (
          <div className="afd-panel-head">
            <button type="button" className="afd-btn" disabled={page <= 1} onClick={() => setPage((x) => Math.max(1, x - 1))}>Previous page</button>
            <span>Page {page}</span>
            <button type="button" className="afd-btn" disabled={!data.pagination?.commissions?.hasMore} onClick={() => setPage((x) => x + 1)}>Next page</button>
          </div>
        )}
        <footer className="afd-foot">
          <span><i className="fa-solid fa-shield-halved" aria-hidden="true" /> This page is read-only and private to your link — anyone with the URL can view these stats.</span>
          <span>Link expires {fmtDate(a.tokenExpiresAt)}.</span>
          <button type="button" className="afd-btn" disabled={rotating} onClick={async () => {
            setRotating(true);
            try {
              const r = await api.post(`/api/public/affiliate-dashboard/${encodeURIComponent(token || '')}/rotate`);
              window.location.href = r.dashboardPath;
            } catch { setRotating(false); }
          }}>{rotating ? 'Rotating…' : 'Rotate dashboard link'}</button>
          <Link to="/affiliates">Partner programme</Link>
        </footer>
      </div>
    </MarketingLayout>
  );
}
