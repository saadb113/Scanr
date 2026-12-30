import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client';
import { formatMoney } from '../../utils/affiliatePricing';
import './AdminAffiliates.css';

const fmtDate = (d) => {
  if (!d) return '—';
  try { return new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }); } catch { return '—'; }
};
const fmtDT = (d) => {
  if (!d) return '—';
  try { const x = new Date(d); return `${x.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })} ${x.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`; } catch { return '—'; }
};
const money = (n, cur = 'USD') => formatMoney(n, cur);
const cap = (s) => (s ? String(s).charAt(0).toUpperCase() + String(s).slice(1) : '—');
const pct = (n) => `${Number(n || 0)}%`;
const PAYOUT_METHODS = ['bank', 'jazzcash', 'easypaisa', 'paypal', 'crypto'];
const PLATFORM_ICONS = { instagram: 'fa-instagram', youtube: 'fa-youtube', x: 'fa-x-twitter', tiktok: 'fa-tiktok', telegram: 'fa-telegram', facebook: 'fa-facebook-f', website: 'fa-globe', other: 'fa-link' };
const statusBadge = (s) => (s === 'approved' || s === 'converted' || s === 'paid' || s === 'active' ? 'active' : (s === 'suspended' || s === 'reversed' || s === 'expired' || s === 'rejected' ? 'suspended' : 'warn'));

const emptyApprove = { slug: '', commissionPct: 20, discountPct: 20, payoutMethod: 'bank', payoutDetails: '', notes: '' };
const emptyEdit = { slug: '', commissionPct: 20, discountPct: 20, payoutMethod: 'bank', payoutDetails: '', notes: '' };
const emptyPayout = { payoutMethod: 'bank', reference: '', note: '' };

export default function AdminAffiliates() {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(null); // { kind, text }
  const [busyId, setBusyId] = useState('');

  const [approveFor, setApproveFor] = useState(null);
  const [approveForm, setApproveForm] = useState(emptyApprove);
  const [approveBusy, setApproveBusy] = useState(false);
  const [approveError, setApproveError] = useState('');

  const [rejectFor, setRejectFor] = useState(null);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectBusy, setRejectBusy] = useState(false);

  const [editFor, setEditFor] = useState(null);
  const [editForm, setEditForm] = useState(emptyEdit);
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState('');

  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [sel, setSel] = useState(() => new Set());

  const [payoutOpen, setPayoutOpen] = useState(false);
  const [payoutForm, setPayoutForm] = useState(emptyPayout);
  const [payoutBusy, setPayoutBusy] = useState(false);
  const [payoutError, setPayoutError] = useState('');

  const [reverseFor, setReverseFor] = useState(null);
  const [reverseReason, setReverseReason] = useState('');
  const [reverseBusy, setReverseBusy] = useState(false);
  const [oneTimeToken, setOneTimeToken] = useState('');
  const [detailPage, setDetailPage] = useState(1);
  const [payForm, setPayForm] = useState({ email: '', grossAmount: '', currency: 'USD', paymentId: '', plan: 'lifetime' });
  const [refundForm, setRefundForm] = useState({ paymentId: '', reason: '' });

  useEffect(() => {
    if (!notice) return undefined;
    const id = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(id);
  }, [notice]);

  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    try {
      // Cache-buster: api.get shares in-flight GETs, and a list fetch started
      // before a write could otherwise resolve stale after the write finishes.
      const d = await api.get(`/api/admin/affiliates?_=${Date.now()}`);
      if (seq !== loadSeq.current) return; // a newer refresh superseded this response
      setData(d); setError('');
    } catch (e) {
      if (seq === loadSeq.current) setError(e.message || 'Could not load affiliates.');
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const refreshDetail = useCallback(async (id, page = 1) => {
    if (!id) return null;
    try {
      const d = await api.get(`/api/admin/affiliates/${id}?page=${page}&pageSize=50`);
      setDetail(d);
      return d;
    } catch (e) { setNotice({ kind: 'err', text: e.message || 'Could not refresh affiliate.' }); return null; }
  }, []);

  async function openDetail(id) {
    setDetailLoading(true); setDetail(null); setSel(new Set()); setNotice(null); setDetailPage(1);
    await refreshDetail(id, 1);
    setDetailLoading(false);
  }
  function closeDetail() { setDetail(null); setSel(new Set()); setPayoutOpen(false); setReverseFor(null); load(); }

  async function toggleSuspend(a) {
    const next = a.status === 'suspended' ? 'approved' : 'suspended';
    setBusyId(a.id);
    try {
      await api.put(`/api/admin/affiliates/${a.id}`, { status: next });
      setNotice({ kind: 'ok', text: next === 'suspended' ? `${a.name} suspended — link and coupon are now inactive.` : `${a.name} reactivated.` });
      await load();
      if (detail?.affiliate?.id === a.id) await refreshDetail(a.id);
    } catch (e) { setNotice({ kind: 'err', text: e.message || 'Could not update status.' }); }
    finally { setBusyId(''); }
  }

  // ---- approve / reject / edit modals ----
  function openApprove(a) {
    setApproveFor(a);
    setApproveForm({ ...emptyApprove, slug: a.requestedSlug || a.slug || '', commissionPct: a.commissionPct ?? 20, discountPct: a.discountPct ?? 20, payoutMethod: a.payoutMethod || 'bank' });
    setApproveError('');
  }
  async function submitApprove(e) {
    e?.preventDefault();
    if (approveBusy || !approveFor) return;
    setApproveBusy(true); setApproveError('');
    try {
      const res = await api.post(`/api/admin/affiliates/${approveFor.id}/approve`, approveForm);
      const aff = res.affiliate;
      if (res.dashboardPath) setOneTimeToken(`${origin}${res.dashboardPath}`);
      setApproveFor(null);
      setDetail(res);       // open the new affiliate right away; list refresh runs in background
      setNotice({ kind: 'ok', text: `Approved — link /r/${aff.slug} and code ${aff.couponCode} are live.` });
      load();
    } catch (err) { setApproveError(err.message || 'Could not approve this application.'); }
    finally { setApproveBusy(false); }
  }
  async function submitReject(e) {
    e?.preventDefault();
    if (rejectBusy || !rejectFor) return;
    setRejectBusy(true);
    try {
      await api.post(`/api/admin/affiliates/${rejectFor.id}/reject`, { reason: rejectReason });
      setNotice({ kind: 'ok', text: `${rejectFor.name}'s application was rejected.` });
      setRejectFor(null); setRejectReason('');
      await load();
    } catch (err) { setNotice({ kind: 'err', text: err.message || 'Could not reject this application.' }); }
    finally { setRejectBusy(false); }
  }
  function openEdit(a) {
    setEditFor(a);
    setEditForm({ slug: a.slug || a.requestedSlug || '', commissionPct: a.commissionPct ?? 20, discountPct: a.discountPct ?? 20, payoutMethod: a.payoutMethod || 'bank', payoutDetails: '', notes: a.notes || '' });
    setEditError('');
  }
  async function submitEdit(e) {
    e?.preventDefault();
    if (editBusy || !editFor) return;
    setEditBusy(true); setEditError('');
    try {
      if (editForm.commissionPct === '' || editForm.discountPct === '') { setEditError('Commission % and discount % are required — clearing a rate does not keep the old value.'); return; }
      const payload = { slug: editForm.slug, commissionPct: Number(editForm.commissionPct), discountPct: Number(editForm.discountPct), payoutMethod: editForm.payoutMethod, notes: editForm.notes };
      if (editForm.payoutDetails.trim()) payload.payoutDetails = editForm.payoutDetails.trim();
      const res = await api.put(`/api/admin/affiliates/${editFor.id}`, payload);
      setEditFor(null);
      if (detail?.affiliate?.id === res.affiliate.id) setDetail(res);
      setNotice({ kind: 'ok', text: `Saved ${res.affiliate.name} — link /r/${res.affiliate.slug}, code ${res.affiliate.couponCode}.` });
      load();
    } catch (err) { setEditError(err.message || 'Could not update this affiliate.'); }
    finally { setEditBusy(false); }
  }

  // ---- detail: commissions & payouts ----
  const commissions = detail?.commissions || [];
  const pendingIds = useMemo(() => commissions.filter((c) => c.status === 'pending' || c.status === 'held').map((c) => c.id), [commissions]);
  const approvedIds = useMemo(() => commissions.filter((c) => c.status === 'approved').map((c) => c.id), [commissions]);
  const selectedPending = pendingIds.filter((id) => sel.has(id));
  const selectedApproved = approvedIds.filter((id) => sel.has(id));
  const selectable = [...pendingIds, ...approvedIds];
  const allSelected = selectable.length > 0 && selectable.every((id) => sel.has(id));

  function toggleSel(id) {
    setSel((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  }
  function toggleAll() {
    setSel(allSelected ? new Set() : new Set(selectable));
  }

  async function approveSelected() {
    if (!detail || !selectedPending.length) return;
    setBusyId('approve');
    try {
      const res = await api.post(`/api/admin/affiliates/${detail.affiliate.id}/commissions/approve`, { commissionIds: selectedPending });
      await refreshDetail(detail.affiliate.id);
      setNotice({ kind: 'ok', text: `${res.approved} commission${res.approved === 1 ? '' : 's'} approved for payout.` });
      load();
    } catch (e) { setNotice({ kind: 'err', text: e.message || 'Could not approve commissions.' }); }
    finally { setBusyId(''); }
  }
  function openPayout() {
    if (!detail || !selectedApproved.length) return;
    setPayoutForm({ ...emptyPayout, payoutMethod: detail.affiliate.payoutMethod || 'bank' });
    setPayoutError(''); setPayoutOpen(true);
  }
  async function submitPayout(e) {
    e?.preventDefault();
    if (payoutBusy || !detail) return;
    setPayoutBusy(true); setPayoutError('');
    try {
      const res = await api.post(`/api/admin/affiliates/${detail.affiliate.id}/payouts`, { commissionIds: selectedApproved, ...payoutForm, reviewConfirmed: detail.affiliate.status === 'suspended' });
      setPayoutOpen(false); setSel(new Set());
      await refreshDetail(detail.affiliate.id);
      setNotice({ kind: 'ok', text: `Payout recorded: ${money(res.totalAmount)} for ${res.paidCommissions} commission${res.paidCommissions === 1 ? '' : 's'} (ref ${res.payout.payoutReference}).` });
      load();
    } catch (err) { setPayoutError(err.message || 'Could not record this payout.'); }
    finally { setPayoutBusy(false); }
  }
  async function submitReverse(e) {
    e?.preventDefault();
    if (reverseBusy || !reverseFor) return;
    setReverseBusy(true);
    try {
      await api.post(`/api/admin/affiliates/commissions/${reverseFor.id}/reverse`, { reason: reverseReason || 'Reversed by admin' });
      setNotice({ kind: 'ok', text: 'Commission reversed — excluded from future payouts.' });
      setReverseFor(null); setReverseReason(''); setSel(new Set());
      if (detail) { await refreshDetail(detail.affiliate.id); await load(); }
    } catch (err) { setNotice({ kind: 'err', text: err.message || 'Could not reverse this commission.' }); }
    finally { setReverseBusy(false); }
  }

  if (error) return <div className="adm-empty-row" style={{ color: 'var(--danger)' }}>{error}</div>;
  if (loading && !data) return <div className="adm-empty-row">Loading affiliates...</div>;

  const counts = data?.counts || { pending: 0, approved: 0, suspended: 0, rejected: 0 };
  const pending = data?.pending || [];
  const list = data?.affiliates || [];
  const rejected = data?.rejected || [];

  const approvePreviewSlug = String(approveForm.slug || '').toLowerCase().replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
  const approvePreviewCode = `${(approvePreviewSlug || '').replace(/-/g, '').toUpperCase().slice(0, 24)}${Math.round(Number(approveForm.discountPct) || 0)}`;

  // ======================= DETAIL VIEW =======================
  if (detail) {
    const a = detail.affiliate; const m = detail.metrics || {};
    const attrs = detail.attributions || [];
    const payouts = detail.payouts || [];
    const selectedApprovedTotal = commissions.filter((c) => selectedApproved.includes(c.id)).reduce((s, c) => s + Number(c.commissionAmount || 0), 0);
    return (
      <div className="ada-root">
        {notice && <div className={`adm-form-msg ${notice.kind}`} role="status" style={{ marginBottom: 14 }}>{notice.text}</div>}
        <div className="adm-top-bar">
          <div className="ada-detail-head">
            <button type="button" className="adm-act-btn" onClick={closeDetail}><i className="fa-solid fa-arrow-left" aria-hidden="true" /> Back to affiliates</button>
            <div>
              <div className="ada-detail-name">{a.name} <span className={`adm-badge adm-badge-${statusBadge(a.status)}`}>{cap(a.status)}</span></div>
              <div className="ada-detail-sub">{a.email} · {a.socialHandles.map((h) => `${cap(h.platform)} ${h.handle}${h.followerCount ? ` (${Number(h.followerCount).toLocaleString()})` : ''}`).join(' · ')}</div>
            </div>
          </div>
          <div className="adm-acts">
            <button type="button" className="adm-act-btn info" onClick={() => refreshDetail(a.id)}><i className="fa-solid fa-rotate" aria-hidden="true" /> Refresh</button>
            <button type="button" className="adm-act-btn" onClick={() => openEdit(a)}><i className="fa-solid fa-pen" aria-hidden="true" /> Edit</button>
            <button type="button" className={`adm-act-btn ${a.status === 'suspended' ? 'reactivate' : 'suspend'}`} disabled={busyId === a.id} onClick={() => toggleSuspend(a)}>{a.status === 'suspended' ? 'Reactivate' : 'Suspend'}</button>
          </div>
        </div>

        <div className="adm-stats-grid ada-stats">
          <div className="adm-stat-card"><div className="adm-stat-label">Link clicks</div><div className="adm-stat-value">{Number(m.clicks || 0).toLocaleString()}</div></div>
          <div className="adm-stat-card"><div className="adm-stat-label">Referred users</div><div className="adm-stat-value">{m.referred || 0} <small>/ {m.conversions || 0} paid</small></div></div>
          <div className="adm-stat-card"><div className="adm-stat-label">Net revenue</div><div className="adm-stat-value">{money(m.netRevenue)}</div></div>
          <div className="adm-stat-card"><div className="adm-stat-label">Pending clearance</div><div className="adm-stat-value yellow">{money(m.pendingCommission)}</div></div>
          <div className="adm-stat-card"><div className="adm-stat-label">Approved (ready)</div><div className="adm-stat-value green">{money(m.approvedCommission)}</div></div>
          <div className="adm-stat-card"><div className="adm-stat-label">Paid lifetime</div><div className="adm-stat-value">{money(m.paidCommission)}</div></div>
          <div className="adm-stat-card"><div className="adm-stat-label">Owed (approved − clawback)</div><div className="adm-stat-value">{money(m.owed)}</div></div>
        </div>

        <div className="ada-grid2">
          <div className="adm-card">
            <div className="adm-card-title">Partner account</div>
            <div className="ada-kv">
              <span>Referral link</span><strong><a href={`${origin}${a.referralPath}`} target="_blank" rel="noopener noreferrer">{origin}{a.referralPath}</a></strong>
              <span>Coupon code</span><strong><code>{a.couponCode}</code></strong>
              <span>Commission / discount</span><strong>{pct(a.commissionPct)} of net paid / {pct(a.discountPct)} off first payment</strong>
              <span>Payout method</span><strong>{cap(a.payoutMethod)}{a.payoutDetails ? ` — ${a.payoutDetails}` : ' (no details on file)'}
                {a.payoutDetailsMasked && a.payoutDetails ? <button type="button" className="adm-act-btn info" style={{ marginLeft: 8 }} onClick={async () => {
                  try { const d = await api.get(`/api/admin/affiliates/${a.id}?revealPayoutDetails=1`); setDetail(d); } catch { /* ignore */ }
                }}>Reveal</button> : null}
              </strong>
              <span>Applied / approved</span><strong>{fmtDate(a.appliedAt)} / {fmtDate(a.approvedAt)}</strong>
              <span>Notes</span><strong>{a.notes || '—'}</strong>
              <span>Promotion plan</span><strong className="ada-pre">{a.promoPlan || '—'}</strong>
            </div>
            <div className="ada-token-row">
              <span className="ada-token-label">Private dashboard link (masked, expires {fmtDate(a.tokenExpiresAt)})</span>
              <code className="ada-token">{oneTimeToken || `${origin}/affiliate/${a.tokenMasked || '••••••••'}`}</code>
              {oneTimeToken && <button type="button" className="adm-act-btn info" onClick={() => { navigator.clipboard?.writeText(oneTimeToken).then(() => setNotice({ kind: 'ok', text: 'Dashboard link copied — it is shown only once.' })).catch(() => {}); }}>Copy once</button>}
              <button type="button" className="adm-act-btn info" onClick={async () => {
                try { const r = await api.post(`/api/admin/affiliates/${a.id}/token/rotate`); setOneTimeToken(`${origin}${r.dashboardPath}`); setNotice({ kind: 'ok', text: 'Dashboard link rotated — old link no longer works. Copy the new link now; it is shown once.' }); refreshDetail(a.id); }
                catch (e) { setNotice({ kind: 'err', text: e.message || 'Could not rotate link.' }); }
              }}>Rotate</button>
              <button type="button" className="adm-act-btn suspend" onClick={async () => {
                try { await api.post(`/api/admin/affiliates/${a.id}/token/revoke`); setOneTimeToken(''); setNotice({ kind: 'ok', text: 'Dashboard link revoked.' }); refreshDetail(a.id); }
                catch (e) { setNotice({ kind: 'err', text: e.message || 'Could not revoke link.' }); }
              }}>Revoke</button>
            </div>
          </div>
          <div className="adm-card">
            <div className="adm-card-title">Attributions (showing {attrs.length} of {detail.pagination?.attributions?.total ?? attrs.length})</div>
            {attrs.length === 0 ? <div className="ada-empty">No signups attributed yet.</div> : (
              <div className="adm-tbl-wrap ada-scroll">
                <table>
                  <thead><tr><th>User</th><th>Source</th><th>Attributed</th><th>Expires</th><th>First payment</th><th>Status</th></tr></thead>
                  <tbody>
                    {attrs.map((r) => (
                      <tr key={r.id}>
                        <td><strong>{r.userName}</strong><br /><small style={{ color: 'var(--muted)' }}>{r.userEmail}</small></td>
                        <td>{r.source === 'code' ? `Code ${r.code || ''}` : 'Link'}</td>
                        <td>{fmtDate(r.attributedAt)}</td>
                        <td>{fmtDate(r.expiresAt)}</td>
                        <td>{r.firstPaymentAt ? fmtDate(r.firstPaymentAt) : '—'}</td>
                        <td><span className={`adm-badge adm-badge-${statusBadge(r.status)}`}>{cap(r.status)}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        <div className="adm-card">
          <div className="adm-top-bar" style={{ marginBottom: 10 }}>
            <div className="adm-card-title" style={{ margin: 0 }}>Commission ledger (showing {commissions.length} of {detail.pagination?.commissions?.total ?? commissions.length})</div>
            <div className="adm-acts">
              <button type="button" className="adm-act-btn info" disabled={!selectedPending.length || busyId === 'approve'} onClick={approveSelected} title="Mark selected pending commissions as approved for payout">
                <i className="fa-solid fa-check" aria-hidden="true" /> Approve selected{selectedPending.length ? ` (${selectedPending.length})` : ''}
              </button>
              <button type="button" className="adm-create-btn ada-payout-btn" disabled={!selectedApproved.length} onClick={openPayout}>
                <i className="fa-solid fa-money-bill-transfer" aria-hidden="true" /> Record payout{selectedApproved.length ? ` — ${money(selectedApprovedTotal)}` : ''}
              </button>
            </div>
          </div>
          {commissions.length === 0 ? <div className="ada-empty">No commissions yet. They appear when a referred user makes a payment.</div> : (
            <div className="adm-tbl-wrap">
              <table>
                <thead>
                  <tr>
                    <th style={{ width: 30 }}><input type="checkbox" aria-label="Select all selectable commissions" checked={allSelected} onChange={toggleAll} disabled={!selectable.length} /></th>
                    <th>Date</th><th>Payment</th><th>Gross</th><th>Discount</th><th>Net paid</th><th>Rate</th><th>Commission</th><th>Status</th><th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {commissions.map((c) => {
                    const canPick = c.status === 'pending' || c.status === 'held' || c.status === 'approved';
                    return (
                      <tr key={c.id} style={sel.has(c.id) ? { background: 'rgba(43,127,255,.07)' } : undefined}>
                        <td>{canPick ? <input type="checkbox" aria-label={`Select commission ${c.subscriptionPaymentId}`} checked={sel.has(c.id)} onChange={() => toggleSel(c.id)} /> : null}</td>
                        <td style={{ whiteSpace: 'nowrap' }}>{fmtDT(c.createdAt)}</td>
                        <td><strong>{c.subscriptionPaymentId}</strong><br /><small style={{ color: 'var(--muted)' }}>{c.plan} · {fmtDate(c.periodStart)} → {fmtDate(c.periodEnd)}</small></td>
                        <td>{money(c.grossAmountCharged, c.currency)}</td>
                        <td>{pct(c.discountPct)}</td>
                        <td>{money(c.netAmountPaid, c.currency)}</td>
                        <td>{pct(c.commissionPct)}</td>
                        <td><strong>{money(c.commissionAmount, c.currency)}</strong></td>
                        <td><span className={`adm-badge adm-badge-${statusBadge(c.status)}`}>{cap(c.status)}</span>{c.status === 'reversed' && c.reversalReason ? <><br /><small style={{ color: 'var(--muted)' }}>{c.reversalReason}</small></> : null}</td>
                        <td>{(c.status === 'pending' || c.status === 'held' || c.status === 'approved' || c.status === 'paid') ? <button type="button" className="adm-act-btn suspend" onClick={() => { setReverseFor(c); setReverseReason(''); }}>Reverse</button> : (c.status === 'paid' ? <small style={{ color: 'var(--muted)' }}>Paid {fmtDate(c.paidAt)}</small> : null)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="ada-hint"><i className="fa-solid fa-circle-info" aria-hidden="true" /> New commissions stay <b>Pending</b> during the refund window and auto-approve after 14 days. Only <b>Approved</b> commissions can be included in a payout. Reversing marks a refund/chargeback and excludes it from payouts.</p>
        </div>

        <div className="adm-card">
          <div className="adm-card-title">Payout history (showing {payouts.length} of {detail.pagination?.payouts?.total ?? payouts.length})</div>
          {payouts.length === 0 ? <div className="ada-empty">No payouts recorded yet.</div> : (
            <div className="adm-tbl-wrap">
              <table>
                <thead><tr><th>Paid on</th><th>Method</th><th>Reference</th><th>Note</th><th>Commissions</th><th>Amount</th><th>Recorded by</th></tr></thead>
                <tbody>
                  {payouts.map((p) => (
                    <tr key={p.id}>
                      <td>{fmtDate(p.paidAt)}</td><td>{cap(p.payoutMethod)}</td><td><strong>{p.payoutReference}</strong></td><td>{p.note || '—'}</td><td>{p.commissionIds.length}</td><td><strong>{money(p.totalAmount, p.currency)}</strong></td><td><small>{String(p.paidBy || '').slice(0, 12)}</small></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {(detail.pagination?.commissions?.hasMore || detailPage > 1) && (
          <div className="adm-acts" style={{ marginBottom: 10 }}>
            <button type="button" className="adm-act-btn info" disabled={detailPage <= 1} onClick={() => { const pg = detailPage - 1; setDetailPage(pg); refreshDetail(a.id, pg); }}>Previous page</button>
            <span>Page {detailPage} of {Math.max(1, Math.ceil((detail.pagination?.commissions?.total || 0) / 50))}</span>
            <button type="button" className="adm-act-btn info" disabled={!detail.pagination?.commissions?.hasMore} onClick={() => { const pg = detailPage + 1; setDetailPage(pg); refreshDetail(a.id, pg); }}>Next page</button>
          </div>
        )}
        <div className="adm-card">
          <div className="adm-card-title">Record payment / refund / maintenance</div>
          <p className="ada-hint">Billing webhook is the normal path; these controls use the same validated hooks. Payment ID is required and idempotent.</p>
          <form onSubmit={async (e) => {
            e.preventDefault();
            try {
              const paymentId = payForm.paymentId.trim() || (window.crypto?.randomUUID ? window.crypto.randomUUID() : `manual_${Date.now()}`);
              const r = await api.post('/api/admin/affiliates/record-payment', { email: payForm.email.trim(), grossAmount: Number(payForm.grossAmount), currency: payForm.currency, paymentId, plan: payForm.plan });
              setNotice({ kind: 'ok', text: r.attributed ? `Payment recorded (${paymentId})${r.held ? ' — commission held' : ''}.` : `Payment recorded; no commission (${r.reason || 'not attributed'}).` });
              refreshDetail(a.id); load();
            } catch (err) { setNotice({ kind: 'err', text: err.message || 'Could not record payment.' }); }
          }} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
            <input aria-label="User email" placeholder="User email" value={payForm.email} onChange={(e) => setPayForm((f) => ({ ...f, email: e.target.value }))} required />
            <input aria-label="Gross amount" placeholder="Gross amount" type="number" min="0" step="0.01" value={payForm.grossAmount} onChange={(e) => setPayForm((f) => ({ ...f, grossAmount: e.target.value }))} required />
            <input aria-label="Currency" value={payForm.currency} onChange={(e) => setPayForm((f) => ({ ...f, currency: e.target.value.toUpperCase() }))} maxLength={3} style={{ width: 70 }} />
            <input aria-label="Payment ID" placeholder="Payment ID (blank = generate)" value={payForm.paymentId} onChange={(e) => setPayForm((f) => ({ ...f, paymentId: e.target.value }))} />
            <button type="submit" className="adm-act-btn info">Record payment</button>
          </form>
          <form onSubmit={async (e) => {
            e.preventDefault();
            try {
              const r = await api.post('/api/admin/affiliates/payments/refund', { paymentId: refundForm.paymentId.trim(), reason: refundForm.reason.trim() });
              setNotice({ kind: 'ok', text: `Refund recorded: ${r.reversed} commission(s) reversed.` });
              refreshDetail(a.id); load();
            } catch (err) { setNotice({ kind: 'err', text: err.message || 'Could not record refund.' }); }
          }} style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input aria-label="Refund payment ID" placeholder="Payment ID to refund" value={refundForm.paymentId} onChange={(e) => setRefundForm((f) => ({ ...f, paymentId: e.target.value }))} required />
            <input aria-label="Refund reason" placeholder="Reason" value={refundForm.reason} onChange={(e) => setRefundForm((f) => ({ ...f, reason: e.target.value }))} />
            <button type="submit" className="adm-act-btn suspend">Record refund</button>
            <button type="button" className="adm-act-btn info" onClick={async () => {
              try { const r = await api.post('/api/admin/affiliates/run-maintenance'); setNotice({ kind: 'ok', text: `Maintenance: ${r.approvedCommissions} approved, ${r.expiredAttributions} expired.` }); refreshDetail(a.id); }
              catch (err) { setNotice({ kind: 'err', text: err.message || 'Maintenance failed.' }); }
            }}>Run maintenance</button>
          </form>
        </div>

        {/* payout modal */}
        {payoutOpen && (
          <div className="adm-modal-bg open" onClick={(e) => { if (e.target === e.currentTarget) setPayoutOpen(false); }}>
            <form className="adm-modal" onSubmit={submitPayout} role="dialog" aria-modal="true" aria-label="Record payout">
              <div className="adm-modal-title">Record payout · {money(selectedApprovedTotal)}</div>
              <p className="ada-modal-sub">Paying {selectedApproved.length} approved commission{selectedApproved.length === 1 ? '' : 's'} to {a.name}.</p>
              {payoutError && <div className="adm-modal-msg err" role="alert">{payoutError}</div>}
              <div className="adm-modal-field"><label htmlFor="ada-pay-method">Payout method</label>
                <select id="ada-pay-method" value={payoutForm.payoutMethod} onChange={(e) => setPayoutForm((f) => ({ ...f, payoutMethod: e.target.value }))}>
                  {PAYOUT_METHODS.map((mth) => <option key={mth} value={mth}>{cap(mth)}</option>)}
                </select>
              </div>
              <div className="adm-modal-field"><label htmlFor="ada-pay-ref">Payout reference / transaction ID</label>
                <input id="ada-pay-ref" type="text" placeholder="e.g. Bank txn 8831 / PayPal ID / Tx hash" value={payoutForm.reference} onChange={(e) => setPayoutForm((f) => ({ ...f, reference: e.target.value }))} maxLength={120} required />
              </div>
              <div className="adm-modal-field"><label htmlFor="ada-pay-note">Note (optional)</label>
                <input id="ada-pay-note" type="text" value={payoutForm.note} onChange={(e) => setPayoutForm((f) => ({ ...f, note: e.target.value }))} maxLength={300} />
              </div>
              <div className="adm-modal-btns">
                <button type="button" className="adm-modal-btn-cancel" onClick={() => setPayoutOpen(false)}>Cancel</button>
                <button type="submit" className="adm-modal-btn-ok" disabled={payoutBusy}>{payoutBusy ? 'Recording…' : 'Record payout'}</button>
              </div>
            </form>
          </div>
        )}

        {/* reverse modal */}
        {reverseFor && (
          <div className="adm-modal-bg open" onClick={(e) => { if (e.target === e.currentTarget) setReverseFor(null); }}>
            <form className="adm-modal" onSubmit={submitReverse} role="dialog" aria-modal="true" aria-label="Reverse commission">
              <div className="adm-modal-title">Reverse commission · {money(reverseFor.commissionAmount, reverseFor.currency)}</div>
              <p className="ada-modal-sub">Use this for a refund or chargeback on payment <b>{reverseFor.subscriptionPaymentId}</b>. The commission is marked reversed and excluded from payouts.</p>
              <div className="adm-modal-field"><label htmlFor="ada-rev-reason">Reason</label>
                <input id="ada-rev-reason" type="text" placeholder="Refund / chargeback / other" value={reverseReason} onChange={(e) => setReverseReason(e.target.value)} maxLength={300} autoFocus />
              </div>
              <div className="adm-modal-btns">
                <button type="button" className="adm-modal-btn-cancel" onClick={() => setReverseFor(null)}>Cancel</button>
                <button type="submit" className="adm-modal-btn-ok danger" disabled={reverseBusy}>{reverseBusy ? 'Reversing…' : 'Reverse commission'}</button>
              </div>
            </form>
          </div>
        )}

        {editFor && renderEditModal()}
      </div>
    );
  }

  // ======================= LIST VIEW =======================
  return (
    <div className="ada-root">
      {notice && <div className={`adm-form-msg ${notice.kind}`} role="status" style={{ marginBottom: 14 }}>{notice.text}</div>}
      <div className="adm-top-bar">
        <div>
          <div style={{ fontSize: 15, fontWeight: 700 }}>Influencer &amp; Affiliate Programme</div>
          <div style={{ fontSize: 12.5, color: 'var(--muted)', marginTop: 3 }}>Approve creators, issue link + coupon codes, clear commissions and record payouts.</div>
        </div>
        <button type="button" className="adm-act-btn info" onClick={() => { setLoading(true); load(); }}><i className="fa-solid fa-rotate" aria-hidden="true" /> Refresh</button>
      </div>

      <div className="adm-stats-grid">
        <div className="adm-stat-card"><div className="adm-stat-label">Pending applications</div><div className="adm-stat-value yellow">{counts.pending}</div></div>
        <div className="adm-stat-card"><div className="adm-stat-label">Approved affiliates</div><div className="adm-stat-value green">{counts.approved}</div></div>
        <div className="adm-stat-card"><div className="adm-stat-label">Suspended</div><div className="adm-stat-value red">{counts.suspended}</div></div>
        <div className="adm-stat-card"><div className="adm-stat-label">Rejected</div><div className="adm-stat-value">{counts.rejected}</div></div>
      </div>

      <div className="adm-card" style={{ padding: 0 }}>
        <div className="ada-card-head"><div className="adm-card-title" style={{ margin: 0 }}>Pending applications ({pending.length})</div></div>
        {pending.length === 0 ? <div className="ada-empty">No pending applications. New applications from <code>/affiliates</code> show up here.</div> : (
          <div className="adm-tbl-wrap">
            <table>
              <thead><tr><th>Applicant</th><th>Social channels</th><th>Preferred link</th><th>Promotion plan</th><th>Applied</th><th>Actions</th></tr></thead>
              <tbody>
                {pending.map((a) => (
                  <tr key={a.id}>
                    <td><strong>{a.name}</strong><br /><a href={`mailto:${a.email}`} style={{ color: 'var(--accent-500)', textDecoration: 'none', fontSize: 12 }}>{a.email}</a></td>
                    <td>
                      <div className="ada-socials">
                        {(a.socialHandles || []).map((h, i) => (
                          <span key={i} className="ada-social-chip"><i className={`fa-brands ${PLATFORM_ICONS[h.platform] || 'fa-link'}`} aria-hidden="true" /> {h.handle}{h.followerCount ? ` · ${Number(h.followerCount).toLocaleString()}` : ''}</span>
                        ))}
                      </div>
                    </td>
                    <td><code>/r/{a.requestedSlug || '—'}</code></td>
                    <td><div className="ada-plan" title={a.promoPlan}>{a.promoPlan || '—'}</div></td>
                    <td style={{ whiteSpace: 'nowrap' }}>{fmtDate(a.appliedAt)}</td>
                    <td>
                      <div className="adm-acts">
                        <button type="button" className="adm-act-btn reactivate" onClick={() => openApprove(a)}><i className="fa-solid fa-check" aria-hidden="true" /> Review &amp; approve</button>
                        <button type="button" className="adm-act-btn suspend" onClick={() => { setRejectFor(a); setRejectReason(''); }}>Reject</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="adm-card" style={{ padding: 0 }}>
        <div className="ada-card-head"><div className="adm-card-title" style={{ margin: 0 }}>Approved affiliates ({list.length})</div></div>
        {list.length === 0 ? <div className="ada-empty">No approved affiliates yet. Approve an application to generate its link and coupon code.</div> : (
          <div className="adm-tbl-wrap">
            <table>
              <thead><tr><th>Affiliate</th><th>Link &amp; code</th><th>Rates</th><th>Referred</th><th>Net revenue</th><th>Commission owed</th><th>Paid lifetime</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody>
                {list.map((a) => (
                  <tr key={a.id}>
                    <td><strong>{a.name}</strong><br /><small style={{ color: 'var(--muted)' }}>{a.email}</small></td>
                    <td><code>/r/{a.slug}</code><br /><small style={{ color: 'var(--muted)' }}>Code <b>{a.couponCode}</b></small></td>
                    <td>{pct(a.commissionPct)} comm.<br /><small style={{ color: 'var(--muted)' }}>{pct(a.discountPct)} discount</small></td>
                    <td>{a.metrics.referred} <small style={{ color: 'var(--muted)' }}>({a.metrics.conversions} paid)</small></td>
                    <td>{money(a.metrics.netRevenue)}</td>
                    <td><strong>{money(a.metrics.owed)}</strong><br /><small style={{ color: 'var(--muted)' }}>{money(a.metrics.pendingCommission)} pending · {money(a.metrics.approvedCommission)} ready</small></td>
                    <td>{money(a.metrics.paidCommission)}</td>
                    <td><span className={`adm-badge adm-badge-${statusBadge(a.status)}`}>{cap(a.status)}</span></td>
                    <td>
                      <div className="adm-acts">
                        <button type="button" className="adm-act-btn info" onClick={() => openDetail(a.id)}>View</button>
                        <button type="button" className="adm-act-btn" onClick={() => openEdit(a)}>Edit</button>
                        <button type="button" className={`adm-act-btn ${a.status === 'suspended' ? 'reactivate' : 'suspend'}`} disabled={busyId === a.id} onClick={() => toggleSuspend(a)}>{a.status === 'suspended' ? 'Reactivate' : 'Suspend'}</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {rejected.length > 0 && (
        <div className="adm-card" style={{ padding: 0 }}>
          <details className="ada-rejected">
            <summary>Rejected applications ({rejected.length})</summary>
            <div className="adm-tbl-wrap">
              <table>
                <thead><tr><th>Applicant</th><th>Preferred link</th><th>Rejected</th><th>Reason</th></tr></thead>
                <tbody>
                  {rejected.map((a) => (
                    <tr key={a.id}><td><strong>{a.name}</strong><br /><small style={{ color: 'var(--muted)' }}>{a.email}</small></td><td>/r/{a.requestedSlug}</td><td>{fmtDate(a.rejectedAt)}</td><td>{a.rejectedReason || '—'}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </div>
      )}

      {/* approve modal */}
      {approveFor && (
        <div className="adm-modal-bg open" onClick={(e) => { if (e.target === e.currentTarget) setApproveFor(null); }}>
          <form className="adm-modal adm-modal-wide" onSubmit={submitApprove} role="dialog" aria-modal="true" aria-label="Approve affiliate application">
            <div className="adm-modal-title">Approve {approveFor.name}</div>
            <div className="ada-modal-applicant">
              <div><span>Email</span><strong>{approveFor.email}</strong></div>
              <div><span>Channels</span><strong>{approveFor.socialHandles.map((h) => `${cap(h.platform)} ${h.handle}`).join(' · ')}</strong></div>
              <div><span>Promotion plan</span><strong>{approveFor.promoPlan || '—'}</strong></div>
            </div>
            {approveError && <div className="adm-modal-msg err" role="alert">{approveError}</div>}
            <div className="adm-modal-row2">
              <div className="adm-modal-field"><label htmlFor="ada-app-slug">Link name (slug)</label>
                <div className="ada-inline-prefix"><span>{origin.replace(/^https?:\/\//, '')}/r/</span><input id="ada-app-slug" type="text" value={approveForm.slug} onChange={(e) => setApproveForm((f) => ({ ...f, slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') }))} maxLength={30} required /></div>
                <small className="ada-field-hint">Link: <b>{origin}/r/{approvePreviewSlug || '…'}</b> · Code: <b>{approvePreviewCode || '…'} + random suffix</b></small>
              </div>
              <div className="adm-modal-field"><label htmlFor="ada-app-payout">Payout method</label>
                <select id="ada-app-payout" value={approveForm.payoutMethod} onChange={(e) => setApproveForm((f) => ({ ...f, payoutMethod: e.target.value }))}>
                  {PAYOUT_METHODS.map((mth) => <option key={mth} value={mth}>{cap(mth)}</option>)}
                </select>
              </div>
            </div>
            <div className="adm-modal-row2">
              <div className="adm-modal-field"><label htmlFor="ada-app-comm">Commission % (of net paid)</label><input id="ada-app-comm" type="number" min="1" max="80" step="0.5" value={approveForm.commissionPct} onChange={(e) => setApproveForm((f) => ({ ...f, commissionPct: e.target.value }))} required /></div>
              <div className="adm-modal-field"><label htmlFor="ada-app-disc">Discount % (audience first payment)</label><input id="ada-app-disc" type="number" min="0" max="90" step="0.5" value={approveForm.discountPct} onChange={(e) => setApproveForm((f) => ({ ...f, discountPct: e.target.value }))} required /></div>
            </div>
            <div className="adm-modal-field"><label htmlFor="ada-app-details">Payout details (optional — encrypted at rest)</label><textarea id="ada-app-details" rows={2} placeholder="Bank / JazzCash / Easypaisa / PayPal / crypto wallet details" value={approveForm.payoutDetails} onChange={(e) => setApproveForm((f) => ({ ...f, payoutDetails: e.target.value }))} maxLength={1000} /></div>
            <div className="adm-modal-field"><label htmlFor="ada-app-notes">Internal notes (optional)</label><textarea id="ada-app-notes" rows={2} placeholder="Deal terms, how they were sourced…" value={approveForm.notes} onChange={(e) => setApproveForm((f) => ({ ...f, notes: e.target.value }))} maxLength={2000} /></div>
            <div className="adm-modal-btns">
              <button type="button" className="adm-modal-btn-cancel" onClick={() => setApproveFor(null)}>Cancel</button>
              <button type="submit" className="adm-modal-btn-ok" disabled={approveBusy}>{approveBusy ? 'Approving…' : 'Approve & generate link'}</button>
            </div>
          </form>
        </div>
      )}

      {/* reject modal */}
      {rejectFor && (
        <div className="adm-modal-bg open" onClick={(e) => { if (e.target === e.currentTarget) setRejectFor(null); }}>
          <form className="adm-modal" onSubmit={submitReject} role="dialog" aria-modal="true" aria-label="Reject application">
            <div className="adm-modal-title">Reject {rejectFor.name}&apos;s application?</div>
            <p className="ada-modal-sub">No link or coupon code will be generated. They can apply again later.</p>
            <div className="adm-modal-field"><label htmlFor="ada-rej-reason">Reason (optional, internal)</label><input id="ada-rej-reason" type="text" placeholder="Not a fit right now" value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} maxLength={300} autoFocus /></div>
            <div className="adm-modal-btns">
              <button type="button" className="adm-modal-btn-cancel" onClick={() => setRejectFor(null)}>Cancel</button>
              <button type="submit" className="adm-modal-btn-ok danger" disabled={rejectBusy}>{rejectBusy ? 'Rejecting…' : 'Reject application'}</button>
            </div>
          </form>
        </div>
      )}

      {editFor && renderEditModal()}
    </div>
  );

  function renderEditModal() {
    return (
      <div className="adm-modal-bg open" onClick={(e) => { if (e.target === e.currentTarget) setEditFor(null); }}>
        <form className="adm-modal adm-modal-wide" onSubmit={submitEdit} role="dialog" aria-modal="true" aria-label="Edit affiliate">
          <div className="adm-modal-title">Edit {editFor.name}</div>
          {editError && <div className="adm-modal-msg err" role="alert">{editError}</div>}
          <div className="adm-modal-row2">
            <div className="adm-modal-field"><label htmlFor="ada-edit-slug">Link name (slug)</label><input id="ada-edit-slug" type="text" value={editForm.slug} onChange={(e) => setEditForm((f) => ({ ...f, slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') }))} maxLength={30} required /></div>
            <div className="adm-modal-field"><label htmlFor="ada-edit-payout">Payout method</label>
              <select id="ada-edit-payout" value={editForm.payoutMethod} onChange={(e) => setEditForm((f) => ({ ...f, payoutMethod: e.target.value }))}>
                {PAYOUT_METHODS.map((mth) => <option key={mth} value={mth}>{cap(mth)}</option>)}
              </select>
            </div>
          </div>
          <div className="adm-modal-row2">
            <div className="adm-modal-field"><label htmlFor="ada-edit-comm">Commission % (future payments)</label><input id="ada-edit-comm" type="number" min="1" max="80" step="0.5" value={editForm.commissionPct} onChange={(e) => setEditForm((f) => ({ ...f, commissionPct: e.target.value }))} required /></div>
            <div className="adm-modal-field"><label htmlFor="ada-edit-disc">Discount % (first payment)</label><input id="ada-edit-disc" type="number" min="0" max="90" step="0.5" value={editForm.discountPct} onChange={(e) => setEditForm((f) => ({ ...f, discountPct: e.target.value }))} required /></div>
          </div>
          <div className="adm-modal-field"><label htmlFor="ada-edit-details">New payout details (leave blank to keep current)</label><textarea id="ada-edit-details" rows={2} placeholder="Only fill to replace the stored details" value={editForm.payoutDetails} onChange={(e) => setEditForm((f) => ({ ...f, payoutDetails: e.target.value }))} maxLength={1000} /></div>
          <div className="adm-modal-field"><label htmlFor="ada-edit-notes">Internal notes</label><textarea id="ada-edit-notes" rows={2} value={editForm.notes} onChange={(e) => setEditForm((f) => ({ ...f, notes: e.target.value }))} maxLength={2000} /></div>
          <p className="ada-field-hint" style={{ marginTop: -6, marginBottom: 12 }}>Changing the slug or discount regenerates the coupon code. Existing commissions keep the rate they were earned at.</p>
          <div className="adm-modal-btns">
            <button type="button" className="adm-modal-btn-cancel" onClick={() => setEditFor(null)}>Cancel</button>
            <button type="submit" className="adm-modal-btn-ok" disabled={editBusy}>{editBusy ? 'Saving…' : 'Save changes'}</button>
          </div>
        </form>
      </div>
    );
  }
}
