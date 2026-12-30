import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import { useConfirm } from '../components/ConfirmDialog';
import useFocusTrap from '../utils/useFocusTrap';
import {
  CHALLENGE_STATUS_META,
  DAILY_DD_LABEL,
  TOTAL_DD_LABEL,
  challengeLimits,
  challengeStatus,
  daysLeftFor,
  emptyChallengeForm,
  fmtMoney,
  fmtSignedMoney,
  formatDateKey,
  formFromChallenge,
  rulesLocked,
  validateChallengeForm,
} from '../utils/challenge';
import './Backtest.css';
import './ChallengeList.css';

const ACCOUNT_PRESETS = [5000, 10000, 25000, 50000, 100000];

function defaultForm() {
  return { ...emptyChallengeForm(), title: '', accountSize: '10000' };
}

function ChallengeProgress({ challenge }) {
  const { target, maxDailyDD, maxTotalDD } = challengeLimits(challenge);
  const pnl = Number(challenge.totalPnl) || 0;
  const totalDD = Math.min(0, Number(challenge.totalDrawdown) || 0);
  const dailyDD = Math.min(0, Number(challenge.dailyDrawdown) || 0);
  const profitPct = target > 0 ? Math.min(100, Math.max(0, (pnl / target) * 100)) : 0;
  const totalPct = maxTotalDD > 0 ? Math.min(100, Math.max(0, (-totalDD / maxTotalDD) * 100)) : 0;
  const dailyPct = maxDailyDD > 0 ? Math.min(100, Math.max(0, (-dailyDD / maxDailyDD) * 100)) : 0;
  const profitColor = profitPct >= 100 ? '#3ddfa4' : '#2b7fff';
  const tone = (pct) => (pct > 70 ? '#ff6b8a' : pct > 40 ? '#f0a93d' : '#5f6e82');
  const rows = [
    { key: 'profit', label: 'Profit', pct: profitPct, color: profitColor },
    { key: 'daily', label: 'Daily DD', pct: dailyPct, color: tone(dailyPct) },
    { key: 'total', label: 'Total DD', pct: totalPct, color: tone(totalPct) },
  ];
  return (
    <div className="bt-card-chart ch-card-progress" aria-hidden="true">
      {rows.map((row) => (
        <div className="ch-mini-row" key={row.key}>
          <span>{row.label}</span>
          <div className="ch-mini-track"><i style={{ width: `${row.pct}%`, background: row.color }} /></div>
          <b style={{ color: row.color }}>{row.pct.toFixed(0)}%</b>
        </div>
      ))}
    </div>
  );
}

function ChallengeCard({ c, onDelete, onEdit, onOpen, busy }) {
  const status = challengeStatus(c);
  const meta = CHALLENGE_STATUS_META[status] || CHALLENGE_STATUS_META['on-track'];
  const { target } = challengeLimits(c);
  const pnl = Number(c.totalPnl) || 0;
  const balance = (Number(c.accountSize) || 0) + pnl;
  const profitPct = target > 0 ? (pnl / target) * 100 : 0;
  const daysLeft = daysLeftFor(c);
  const title = c.title || 'Challenge';
  return (
    <article className={`bt-session-card ch-card status-${status}`}>
      <button
        type="button"
        className="bt-session-card-main"
        onClick={() => onOpen(c._id)}
        aria-label={`Open summary for ${title}`}
      >
        <div className="bt-card-topline">
          <span className="bt-mode-pill manual"><i className="fa-solid fa-trophy" /> Funded challenge</span>
          <span className={`bt-status-pill ${meta.pill}`}><i className={`fa-solid ${meta.icon}`} /> {meta.label}</span>
        </div>
        <h3>{title}</h3>
        <div className="bt-card-market">
          <strong>{fmtMoney(c.accountSize)}</strong><span>·</span><span>{Number(c.profitTargetPct) || 0}% target</span><span>·</span><span>{(c.durationDays || 30)}-day challenge</span>
        </div>
        <div className="bt-card-detail-grid">
          <div className="bt-card-detail">
            <span>Net P&amp;L</span>
            <strong className={pnl >= 0 ? 'positive' : 'negative'}>{fmtSignedMoney(pnl)}</strong>
          </div>
          <div className="bt-card-detail">
            <span>Balance · virtual</span>
            <strong>{fmtMoney(balance, 2)}</strong>
          </div>
          <div className="bt-card-detail">
            <span>Target progress</span>
            <strong className={profitPct >= 100 ? 'positive' : ''}>{profitPct.toFixed(1)}% <span className="ch-dim">of {fmtMoney(target)}</span></strong>
          </div>
          <div className="bt-card-detail">
            <span>Days left</span>
            <strong>{daysLeft} <span className="ch-dim">of {c.durationDays || 30}</span></strong>
          </div>
        </div>
      </button>
      <ChallengeProgress challenge={c} />
      <div className="bt-card-foot">
        <span>Started {formatDateKey(c.startDate)}</span>
        <div className="bt-card-actions">
          <button type="button" title="Open summary" aria-label={`Open summary for ${title}`} onClick={() => onOpen(c._id)}>
            <i className="fa-solid fa-arrow-right" />
          </button>
          <button
            type="button"
            title={rulesLocked(c) ? 'Rules locked — trading has started or the challenge has ended' : 'Edit challenge'}
            aria-label={`Edit ${title}`}
            disabled={rulesLocked(c)}
            onClick={() => onEdit(c)}
          >
            <i className={`fa-solid ${rulesLocked(c) ? 'fa-lock' : 'fa-pen'}`} />
          </button>
          <button type="button" className="bt-danger-action" title="Delete challenge" aria-label={`Delete ${title}`} disabled={busy} onClick={() => onDelete(c._id)}>
            <i className={`fa-${busy ? 'solid fa-spinner fa-spin' : 'regular fa-trash-can'}`} />
          </button>
        </div>
      </div>
    </article>
  );
}

// Create / edit challenge wizard — same three-step modal pattern as the
// backtest session wizard: Account → Rules → Review.
function ChallengeWizard({ open, editing, initial, onClose, onSaved }) {
  const modalRef = useRef(null);
  const [step, setStep] = useState(1);
  const [form, setForm] = useState(() => defaultForm());
  const [error, setError] = useState('');
  const [serverError, setServerError] = useState('');
  const [saving, setSaving] = useState(false);

  useFocusTrap(modalRef, open);

  useEffect(() => {
    if (!open) return;
    setStep(1);
    setForm(initial ? formFromChallenge(initial) : defaultForm());
    setError('');
    setServerError('');
    setSaving(false);
    document.body.classList.add('bt-modal-open');
    return () => document.body.classList.remove('bt-modal-open');
  }, [open, initial]);

  useEffect(() => {
    if (!open) return undefined;
    function onKey(e) { if (e.key === 'Escape' && !saving) onClose(); }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose, saving]);

  // Move focus into the dialog on open and follow the active step.
  useEffect(() => {
    if (!open) return;
    const root = modalRef.current;
    if (!root) return;
    const target = step === 1
      ? root.querySelector('.ch-wizard-title')
      : step === 2
        ? root.querySelector('.bt-form-grid input')
        : root.querySelector('.bt-modal-foot .btn-primary');
    target?.focus();
  }, [open, step]);

  function set(patch) {
    setForm((prev) => ({ ...prev, ...patch }));
    setError('');
    setServerError('');
  }

  function validateStep(nextStep) {
    if (nextStep >= 2) {
      if (!form.title.trim()) return 'Add a name for this challenge.';
      const size = Number(form.accountSize);
      if (!Number.isFinite(size) || size <= 0) return 'Enter a valid account size.';
    }
    if (nextStep >= 3) {
      const problem = validateChallengeForm({ ...form, title: form.title.trim() || 'My Challenge' });
      if (problem) return problem;
    }
    return '';
  }

  function next() {
    const problem = validateStep(step + 1);
    if (problem) { setError(problem); return; }
    setError('');
    setStep((s) => Math.min(3, s + 1));
  }

  function back() {
    setError('');
    setServerError('');
    setStep((s) => Math.max(1, s - 1));
  }

  async function save() {
    const problem = validateStep(3);
    if (problem) { setError(problem); return; }
    setSaving(true);
    setError('');
    setServerError('');
    const payload = {
      title: form.title.trim() || 'My Challenge',
      accountSize: Number(form.accountSize),
      profitTargetPct: Number(form.profitTargetPct),
      maxDailyDrawdownPct: Number(form.maxDailyDrawdownPct),
      maxTotalDrawdownPct: Number(form.maxTotalDrawdownPct),
      startDate: form.startDate,
      durationDays: Number(form.durationDays),
    };
    try {
      const d = editing
        ? await api.put(`/api/challenge/${editing._id}`, payload)
        : await api.post('/api/challenge', payload);
      if (!d.ok || !d.challenge) throw new Error(d.error || 'Could not save the challenge.');
      await onSaved?.(d.challenge, Boolean(editing));
    } catch (e) {
      setServerError(e.message || 'Could not save the challenge.');
    } finally {
      setSaving(false);
    }
  }

  const { target, maxDailyDD, maxTotalDD } = challengeLimits(form);
  const size = Number(form.accountSize) || 0;
  const targetPct = Number(form.profitTargetPct) || 0;
  const dailyPct = Number(form.maxDailyDrawdownPct) || 0;
  const totalPct = Number(form.maxTotalDrawdownPct) || 0;
  const reviewRows = [
    ['Challenge name', form.title.trim() || 'My Challenge'],
    ['Account size', fmtMoney(size)],
    ['Profit target', `${targetPct}% · ${fmtMoney(target)}`],
    [DAILY_DD_LABEL, `${dailyPct}% · ${fmtMoney(maxDailyDD)}`],
    [TOTAL_DD_LABEL, `${totalPct}% · ${fmtMoney(maxTotalDD)}`],
    ['Duration', `${Number(form.durationDays) || 0} day${Number(form.durationDays) === 1 ? '' : 's'}`],
    ['Start date', formatDateKey(form.startDate)],
    ['Balance when target is hit', fmtMoney(size + target, 2)],
  ];

  return (
    <div
      className={`bt-modal-backdrop${open ? ' open' : ''}`}
      aria-hidden={open ? 'false' : 'true'}
      onClick={(e) => { if (e.target === e.currentTarget && !saving) onClose(); }}
    >
      <section className="bt-modal bt-create-modal ch-wizard" ref={modalRef} role="dialog" aria-modal="true" aria-labelledby="chWizardTitle">
        <div className="bt-modal-head">
          <div>
            <span className="bt-eyebrow">CHALLENGE SETUP</span>
            <h2 id="chWizardTitle">{editing ? 'Edit challenge' : 'Create a challenge'}</h2>
          </div>
          <button type="button" className="bt-icon-btn" onClick={onClose} disabled={saving} aria-label="Close">
            <i className="fa-solid fa-xmark" />
          </button>
        </div>

        <div className="bt-stepper">
          {[['1', 'Account'], ['2', 'Rules'], ['3', 'Review']].map(([n, label]) => (
            <span key={n} className={Number(n) === step ? 'active' : Number(n) < step ? 'done' : ''}>
              <i>{n}</i> {label}
            </span>
          ))}
        </div>

        <div className="bt-modal-content">
          {(error || serverError) && <div className="bt-form-error" role="alert">{error || serverError}</div>}

          {step === 1 && (
            <div className="bt-wizard-step active">
              <h3>Choose your account</h3>
              <p>Mirror the account your prop firm gives you. Rules lock once trading starts or the challenge ends.</p>
              <div className="bt-form-grid">
                <label className="field bt-full">
                  <span className="field-label">Challenge name</span>
                  <input
                    className="input ch-wizard-title" maxLength={80} value={form.title}
                    placeholder="e.g. FTMO Phase 1" onChange={(e) => set({ title: e.target.value })}
                  />
                </label>
                <label className="field bt-full">
                  <span className="field-label">Account size (USD)</span>
                  <input
                    className="input input-mono" type="number" min="100" step="any" inputMode="decimal"
                    value={form.accountSize} placeholder="10000"
                    onChange={(e) => set({ accountSize: e.target.value })}
                  />
                </label>
              </div>
              <div className="ch-preset-row" role="group" aria-label="Account size presets">
                {ACCOUNT_PRESETS.map((v) => (
                  <button
                    key={v}
                    type="button"
                    className={`ch-preset${Number(form.accountSize) === v ? ' on' : ''}`}
                    aria-pressed={Number(form.accountSize) === v}
                    onClick={() => set({ accountSize: String(v) })}
                  >
                    {fmtMoney(v)}
                  </button>
                ))}
              </div>
              <div className="bt-data-availability">
                <i className="fa-solid fa-circle-info" />
                <span>Challenges are <strong>simulated funded accounts</strong>. Trades you place on the challenge chart use live market prices but virtual funds — no real order is sent.</span>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="bt-wizard-step active">
              <h3>Set the rules</h3>
              <p>Use the same profit target and drawdown limits as your prop firm evaluation.</p>
              <div className="bt-form-grid">
                <label className="field">
                  <span className="field-label">Profit target (%)</span>
                  <input className="input input-mono" type="number" min="0.1" step="0.1" value={form.profitTargetPct} onChange={(e) => set({ profitTargetPct: e.target.value })} />
                </label>
                <label className="field">
                  <span className="field-label">Duration (days)</span>
                  <input className="input input-mono" type="number" min="1" max="3650" step="1" value={form.durationDays} onChange={(e) => set({ durationDays: e.target.value })} />
                </label>
                <label className="field">
                  <span className="field-label">{DAILY_DD_LABEL} (%)</span>
                  <input className="input input-mono" type="number" min="0.1" max="100" step="0.1" value={form.maxDailyDrawdownPct} onChange={(e) => set({ maxDailyDrawdownPct: e.target.value })} />
                </label>
                <label className="field">
                  <span className="field-label">{TOTAL_DD_LABEL} (%)</span>
                  <input className="input input-mono" type="number" min="0.1" max="100" step="0.1" value={form.maxTotalDrawdownPct} onChange={(e) => set({ maxTotalDrawdownPct: e.target.value })} />
                </label>
                <label className="field bt-full">
                  <span className="field-label">Start date</span>
                  <input className="input" type="date" value={form.startDate} onChange={(e) => set({ startDate: e.target.value })} />
                </label>
              </div>
              <div className="bt-review-summary ch-rule-preview">
                <div className="bt-review-row"><span>Profit target</span><strong>{targetPct}% · {fmtMoney(target)}</strong></div>
                <div className="bt-review-row"><span>{DAILY_DD_LABEL}</span><strong>{dailyPct}% · {fmtMoney(maxDailyDD)}</strong></div>
                <div className="bt-review-row"><span>{TOTAL_DD_LABEL}</span><strong>{totalPct}% · {fmtMoney(maxTotalDD)}</strong></div>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="bt-wizard-step active">
              <h3>Review challenge</h3>
              <p>Check the configuration before {editing ? 'saving your changes' : 'creating the challenge'}.</p>
              <div className="bt-review-summary">
                {reviewRows.map(([label, value]) => (
                  <div className="bt-review-row" key={label}>
                    <span>{label}</span>
                    <strong>{value}</strong>
                  </div>
                ))}
              </div>
              <div className="bt-review-note">
                <i className="fa-solid fa-scale-balanced" />
                <span>Reaching the profit target passes the challenge. Equity dropping to or beyond the daily (from day-start UTC) or static total drawdown limit, or running out of time, fails it — even if it later recovers.</span>
              </div>
            </div>
          )}
        </div>

        <div className="bt-modal-foot">
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose} disabled={saving}>Cancel</button>
          <div>
            {step > 1 && (
              <button type="button" className="btn btn-secondary btn-sm" onClick={back} disabled={saving}>
                <i className="fa-solid fa-arrow-left" /> Back
              </button>
            )}
            {step < 3 && (
              <button type="button" className="btn btn-primary btn-sm" onClick={next}>
                Continue <i className="fa-solid fa-arrow-right" />
              </button>
            )}
            {step === 3 && (
              <button type="button" className="btn btn-primary btn-sm" disabled={saving} onClick={save}>
                {saving
                  ? <><i className="fa-solid fa-circle-notch fa-spin" /> {editing ? 'Saving…' : 'Creating…'}</>
                  : editing
                    ? <><i className="fa-solid fa-check" /> Save changes</>
                    : <><i className="fa-solid fa-trophy" /> Create challenge</>}
              </button>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

export default function ChallengeList() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { confirm } = useConfirm();

  const [challenges, setChallenges] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [wizardOpen, setWizardOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [deletingId, setDeletingId] = useState('');
  const [toast, setToast] = useState(null);
  const toastTimer = useRef(null);

  const [q, setQ] = useState('');
  const [filterStatus, setFilterStatus] = useState('all');
  const [sort, setSort] = useState('recent');

  const notify = useCallback((msg) => {
    setToast(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2600);
  }, []);
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const load = useCallback(async () => {
    try {
      const d = await api.get('/api/challenge');
      if (!d.ok) throw new Error(d.error || 'Failed to load challenges.');
      const list = d.challenges || [];
      setChallenges(list);
      setLoadError('');
      return list;
    } catch (e) {
      setLoadError(e.message || 'Failed to load challenges.');
      setChallenges((prev) => prev ?? []);
      return [];
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // /challenge?edit=<id> (from a card or the summary page) opens the wizard prefilled.
  useEffect(() => {
    const editId = searchParams.get('edit');
    if (!editId || !challenges) return;
    const target = challenges.find((c) => c._id === editId);
    if (target && !rulesLocked(target)) {
      setEditing(target);
      setWizardOpen(true);
    }
    const next = new URLSearchParams(searchParams);
    next.delete('edit');
    setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [challenges, searchParams]);

  const stats = useMemo(() => challenges ? challenges.reduce((acc, c) => {
    const s = challengeStatus(c);
    if (s === 'passed') acc.passed += 1;
    else if (s === 'failed') acc.failed += 1;
    else {
      acc.active += 1;
      if (s === 'at-risk') acc.atRisk += 1;
    }
    acc.pnl += Number(c.totalPnl) || 0;
    return acc;
  }, { active: 0, atRisk: 0, passed: 0, failed: 0, pnl: 0 }) : { active: 0, atRisk: 0, passed: 0, failed: 0, pnl: 0 }, [challenges]);

  const visible = useMemo(() => {
    const query = q.trim().toLowerCase();
    const list = (challenges || []).filter((c) => {
      const status = challengeStatus(c);
      return (!query || String(c.title || '').toLowerCase().includes(query))
        && (filterStatus === 'all' || status === filterStatus);
    });
    const progress = (c) => {
      const { target } = challengeLimits(c);
      return target > 0 ? (Number(c.totalPnl) || 0) / target : 0;
    };
    if (sort === 'oldest') list.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
    else if (sort === 'pnl') list.sort((a, b) => (Number(b.totalPnl) || 0) - (Number(a.totalPnl) || 0));
    else if (sort === 'progress') list.sort((a, b) => progress(b) - progress(a));
    else if (sort === 'days') list.sort((a, b) => daysLeftFor(a) - daysLeftFor(b));
    else list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return list;
  }, [challenges, q, filterStatus, sort]);

  function clearFilters() {
    setQ('');
    setFilterStatus('all');
    setSort('recent');
  }

  function openCreate() {
    setEditing(null);
    setWizardOpen(true);
  }

  function openEdit(challenge) {
    setEditing(challenge);
    setWizardOpen(true);
  }

  function closeWizard() {
    setWizardOpen(false);
    setEditing(null);
  }

  async function handleSaved(challenge, wasEdit) {
    setWizardOpen(false);
    setEditing(null);
    notify(wasEdit ? 'Challenge updated.' : 'Challenge created.');
    await load();
    if (challenge?._id) navigate(`/challenge/${challenge._id}`);
  }

  async function handleDelete(id) {
    const target = challenges?.find((c) => c._id === id);
    const ok = await confirm({
      title: 'Delete this challenge?',
      message: `${target?.title || 'This challenge'} and all of its trades and progress will be removed permanently. This cannot be undone.`,
      confirmLabel: 'Delete challenge',
      tone: 'danger',
    });
    if (!ok) return;
    setDeletingId(id);
    try {
      const d = await api.del(`/api/challenge/${id}`);
      if (!d.ok) throw new Error(d.error || 'Could not delete challenge.');
      setChallenges((prev) => (prev || []).filter((c) => c._id !== id));
      notify('Challenge deleted.');
    } catch (e) {
      notify(e.message || 'Could not delete challenge.');
    } finally {
      setDeletingId('');
    }
  }

  const hasChallenges = Array.isArray(challenges) && challenges.length > 0;
  const total = challenges?.length || 0;

  return (
    <div className="bt-page ch-hub">
      <div className="bt-page-heading">
        <div>
          <span className="bt-eyebrow"><i className="fa-solid fa-trophy" /> PROP FIRM TRACKER</span>
          <h1>Pass your <em>funded</em> account.</h1>
          <p>Create a challenge, track profit targets and drawdown limits, then trade it on a live chart.</p>
        </div>
        <button type="button" className="btn btn-primary" onClick={openCreate}>
          <i className="fa-solid fa-plus" /> New challenge
        </button>
      </div>

      <section className="bt-summary-grid" aria-label="Challenge overview">
        <article className="bt-summary-card">
          <span><i className="fa-solid fa-layer-group" /> Active challenges</span>
          <strong>{stats.active}</strong>
          <small>{stats.atRisk > 0 ? `${stats.atRisk} at risk` : 'In progress'}</small>
        </article>
        <article className="bt-summary-card">
          <span><i className="fa-solid fa-trophy" /> Passed</span>
          <strong className={stats.passed > 0 ? 'positive' : ''}>{stats.passed}</strong>
          <small>Profit target reached</small>
        </article>
        <article className="bt-summary-card">
          <span><i className="fa-solid fa-flag-checkered" /> Total challenges</span>
          <strong>{total}</strong>
          <small>{stats.failed > 0 ? `${stats.failed} failed` : 'All attempts'}</small>
        </article>
        <article className="bt-summary-card">
          <span><i className="fa-solid fa-chart-line" /> Combined P&amp;L</span>
          <strong className={stats.pnl >= 0 ? 'positive' : 'negative'}>{fmtSignedMoney(stats.pnl)}</strong>
          <small>Closed trades across all challenges</small>
        </article>
      </section>

      <section className="bt-sessions-section" id="challenges">
        <div className="bt-sessions-heading">
          <div>
            <h2>Your challenges</h2>
            <p>Open a challenge to see its summary, rules and progress — or jump straight to the chart to trade.</p>
          </div>
          <div className="bt-sessions-head-right">
            <div className="bt-session-count">
              {challenges === null ? 'Loading…' : loadError && total === 0 ? 'Challenges unavailable' : `${visible.length} of ${total} challenges`}
            </div>
          </div>
        </div>

        {hasChallenges && (
          <div className="bt-filter-bar">
            <label className="bt-search">
              <i className="fa-solid fa-magnifying-glass" />
              <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search challenge name…" aria-label="Search challenges" />
            </label>
            <select className="select" value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)} aria-label="Filter by status">
              <option value="all">All statuses</option>
              <option value="on-track">On Track</option>
              <option value="at-risk">At Risk</option>
              <option value="passed">Passed</option>
              <option value="failed">Failed</option>
            </select>
            <select className="select bt-sort-select" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort challenges">
              <option value="recent">Recently created</option>
              <option value="oldest">Oldest first</option>
              <option value="pnl">Highest P&amp;L</option>
              <option value="progress">Closest to target</option>
              <option value="days">Ending soonest</option>
            </select>
          </div>
        )}

        {challenges === null ? (
          <div className="bt-empty-state"><span><i className="fa-solid fa-circle-notch fa-spin" /></span><h3>Loading challenges…</h3></div>
        ) : loadError && total === 0 ? (
          <div className="bt-empty-state bt-error-state" role="alert">
            <span><i className="fa-solid fa-triangle-exclamation" /></span>
            <h3>Couldn&apos;t load your challenges</h3>
            <p>{loadError} Nothing was lost — your challenges are still saved on your account.</p>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => load()}>
              <i className="fa-solid fa-rotate-right" /> Try again
            </button>
          </div>
        ) : total === 0 ? (
          <div className="bt-empty-state">
            <span><i className="fa-solid fa-trophy" /></span>
            <h3>No challenges yet</h3>
            <p>Create your first funded account challenge to start tracking drawdown and profit targets.</p>
            <button type="button" className="btn btn-primary btn-sm" onClick={openCreate}>
              <i className="fa-solid fa-plus" /> Create your first challenge
            </button>
          </div>
        ) : visible.length === 0 ? (
          <div className="bt-empty-state bt-no-results">
            <span><i className="fa-solid fa-filter-circle-xmark" /></span>
            <h3>No challenges match these filters</h3>
            <p>Try clearing a filter or searching for a different name.</p>
            <button type="button" className="btn btn-secondary btn-sm" onClick={clearFilters}>Clear filters</button>
          </div>
        ) : (
          <div className="bt-session-grid">
            {visible.map((c) => (
              <ChallengeCard
                key={c._id}
                c={c}
                busy={deletingId === c._id}
                onDelete={handleDelete}
                onEdit={openEdit}
                onOpen={(id) => navigate(`/challenge/${id}`)}
              />
            ))}
          </div>
        )}
      </section>

      <p className="bt-footnote">
        <i className="fa-solid fa-circle-info" /> Challenge trading is simulated with virtual funds at live market prices — no real order is ever placed.
      </p>

      <ChallengeWizard
        open={wizardOpen}
        editing={editing}
        initial={editing}
        onClose={closeWizard}
        onSaved={handleSaved}
      />

      <div className={`bt-toast${toast ? ' visible' : ''}`} role="status">{toast || ''}</div>
    </div>
  );
}
