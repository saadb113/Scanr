import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api/client';
import { useConfirm } from '../../components/ConfirmDialog';

const TYPES = [
  { value: 'token_unlock', label: 'Token Unlock' },
  { value: 'macro', label: 'Macro' },
  { value: 'exchange', label: 'Exchange Listing / Delisting' },
  { value: 'network_upgrade', label: 'Network Upgrade / Hard Fork' },
  { value: 'etf_regulatory', label: 'ETF / Regulatory' },
  { value: 'expiry', label: 'Futures / Options Expiry' },
  { value: 'governance', label: 'Governance Vote' },
];
const IMPACTS = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
];
const TYPE_LABELS = Object.fromEntries(TYPES.map((t) => [t.value, t.label]));

function toLocalInput(date) {
  if (!date) return '';
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fmtLocal(date) {
  if (!date) return '—';
  try {
    return new Date(date).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch { return '—'; }
}
function coinsToText(coins) {
  return Array.isArray(coins) ? coins.join(', ') : '';
}
function exchangesToText(exchanges) {
  if (Array.isArray(exchanges)) return exchanges.join(', ');
  return String(exchanges || '');
}

const EMPTY = {
  title: '', type: 'macro', impact: 'medium', startsAt: '', endsAt: '', allDay: false,
  coins: '', description: '', volatilityNote: '', sourceUrl: '', isActive: true,
  project: '', unlockAmount: '', percentOfCirculating: '', exchanges: '',
};

export default function AdminCalendar() {
  const { confirm } = useConfirm();
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState(null);
  const [search, setSearch] = useState('');
  const [syncStatus, setSyncStatus] = useState(null);
  const [syncBusy, setSyncBusy] = useState('');
  const [syncMsg, setSyncMsg] = useState(null);

  const loadStatus = useCallback(async () => {
    try {
      const d = await api.get('/api/calendar/admin/sync-status');
      setSyncStatus(d);
    } catch { /* status panel stays hidden/empty */ }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const d = await api.get('/api/calendar/admin/events');
      setEvents(d?.events || []);
      setError('');
    } catch (e) {
      setError(e.message || 'Could not load events.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); loadStatus(); }, [load, loadStatus]);

  async function runJob(kind) {
    setSyncBusy(kind);
    setSyncMsg(null);
    try {
      let d;
      if (kind === 'unlocks') d = await api.post('/api/calendar/admin/sync/unlocks', {});
      else if (kind === 'news') d = await api.post('/api/calendar/admin/sync/news', {});
      else d = await api.post('/api/calendar/admin/seed-macro', {});
      const r = d?.result || {};
      setSyncMsg({
        ok: Boolean(d?.ok),
        text: kind === 'unlocks'
          ? `Unlock sync ${d?.ok ? 'completed' : 'finished with issues'} — ${r.total ?? 0} rows across ${r.protocols ?? 0} protocol(s)${r.error ? ` · ${r.error}` : ''}`
          : kind === 'news'
            ? `News sync ${d?.ok ? 'completed' : 'finished with issues'} — ${r.total ?? 0} items${r.error ? ` · ${r.error}` : ''}`
            : `Macro schedule import — ${r.seeded ?? 0} new event(s)${r.skipped ? ' (already up to date)' : ''}${r.error ? ` · ${r.error}` : ''}`,
      });
      await load();
      await loadStatus();
    } catch (e) {
      setSyncMsg({ ok: false, text: e.message || 'Job failed.' });
    } finally {
      setSyncBusy('');
    }
  }

  function fmtStatusDate(v) {
    if (!v) return 'never';
    try { return new Date(v).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); } catch { return String(v); }
  }

  function update(field, value) {
    setForm((f) => ({ ...f, [field]: value }));
  }

  function openCreate() {
    setEditingId(null);
    setForm({ ...EMPTY, startsAt: toLocalInput(new Date(Date.now() + 60 * 60 * 1000)) });
    setMsg(null);
    setFormOpen(true);
  }

  function openEdit(ev) {
    setEditingId(ev.id);
    const d = ev.details || {};
    setForm({
      ...EMPTY,
      title: ev.title || '',
      type: ev.type || 'macro',
      impact: ev.impact || 'medium',
      startsAt: toLocalInput(ev.startsAt),
      endsAt: ev.endsAt ? toLocalInput(ev.endsAt) : '',
      allDay: Boolean(ev.allDay),
      coins: coinsToText(ev.coins),
      description: ev.description || '',
      volatilityNote: ev.volatilityNote || '',
      sourceUrl: ev.sourceUrl || '',
      isActive: ev.isActive !== false,
      project: d.project || '',
      unlockAmount: d.unlockAmount || '',
      percentOfCirculating: d.percentOfCirculating ?? '',
      exchanges: exchangesToText(d.exchanges),
    });
    setMsg(null);
    setFormOpen(true);
  }

  function closeForm() {
    setFormOpen(false);
    setEditingId(null);
    setForm(EMPTY);
    setMsg(null);
  }

  async function save() {
    if (!form.title.trim()) { setMsg({ ok: false, text: 'Title is required.' }); return; }
    if (!form.startsAt) { setMsg({ ok: false, text: 'Start date/time is required.' }); return; }
    const start = new Date(form.startsAt);
    if (Number.isNaN(start.getTime())) { setMsg({ ok: false, text: 'Start date/time is invalid.' }); return; }
    const body = {
      title: form.title.trim(),
      type: form.type,
      impact: form.impact,
      startsAt: start.toISOString(),
      endsAt: form.endsAt && !Number.isNaN(new Date(form.endsAt).getTime()) ? new Date(form.endsAt).toISOString() : null,
      allDay: Boolean(form.allDay),
      coins: form.coins.split(/[,\s]+/).map((c) => c.trim().toUpperCase()).filter(Boolean),
      description: form.description.trim(),
      volatilityNote: form.volatilityNote.trim(),
      sourceUrl: form.sourceUrl.trim(),
      source: 'manual',
      isActive: Boolean(form.isActive),
      details: {
        project: form.project.trim(),
        unlockAmount: form.unlockAmount.trim(),
        percentOfCirculating: form.percentOfCirculating === '' ? '' : Number(form.percentOfCirculating),
        exchanges: form.exchanges.split(',').map((x) => x.trim()).filter(Boolean),
      },
    };
    setSaving(true);
    setMsg(null);
    try {
      const d = editingId
        ? await api.put(`/api/calendar/admin/events/${editingId}`, body)
        : await api.post('/api/calendar/admin/events', body);
      if (d?.ok) {
        setMsg({ ok: true, text: editingId ? 'Event updated.' : 'Event created.' });
        await load();
        setTimeout(() => { closeForm(); setMsg(null); }, 700);
      }
    } catch (e) {
      setMsg({ ok: false, text: e.message || 'Could not save event.' });
    } finally {
      setSaving(false);
    }
  }

  async function remove(ev) {
    const ok = await confirm({
      title: 'Delete this event?',
      message: `"${ev.title}" will be removed from the Economic Calendar, Scanner badges and alerts.`,
      confirmLabel: 'Delete event',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await api.del(`/api/calendar/admin/events/${ev.id}`);
      await load();
    } catch (e) {
      setError(e.message || 'Could not delete event.');
    }
  }

  const filtered = events.filter((ev) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return ev.title.toLowerCase().includes(q)
      || (ev.coins || []).some((c) => c.toLowerCase().includes(q))
      || String(ev.typeLabel || '').toLowerCase().includes(q);
  });
  const now = Date.now();
  const upcoming = filtered.filter((ev) => new Date(ev.startsAt).getTime() >= now).sort((a, b) => new Date(a.startsAt) - new Date(b.startsAt));
  const past = filtered.filter((ev) => new Date(ev.startsAt).getTime() < now).sort((a, b) => new Date(b.startsAt) - new Date(a.startsAt));

  return (
    <div>
      <div className="adm-top-bar">
        <div>
          <div style={{ fontSize: 15, fontWeight: 700 }}>Crypto Economic Calendar</div>
          <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 3 }}>
            Manual curation for token unlocks, macro releases, listings, upgrades, ETF deadlines, expiries and governance.
          </div>
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <input
            className="adm-search-inp"
            type="search"
            placeholder="Search events, coins…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <button type="button" className="adm-create-btn" onClick={openCreate}>+ Add Event</button>
        </div>
      </div>

      {error && <div className="adm-form-msg err" style={{ marginBottom: 12 }}>{error}</div>}

      <div className="adm-card">
        <div className="adm-card-title" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
          <span>Data Pipelines — DefiLlama Unlocks · CryptoPanic News</span>
          <button type="button" className="adm-copy-btn" onClick={() => { loadStatus(); load(); }}>Refresh status</button>
        </div>
        {syncStatus ? (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12, marginBottom: 14 }}>
              <div style={{ padding: '10px 12px', border: '1px solid var(--border)', borderRadius: 10 }}>
                <div style={{ fontSize: 11, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 5 }}>DefiLlama Unlocks</div>
                <div style={{ fontSize: 13, fontWeight: 700 }}>{syncStatus.counts?.unlocks ?? 0} rows stored</div>
                <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 4 }}>Last success: {fmtStatusDate(syncStatus.unlocks?.lastSuccessAt)} · {syncStatus.config?.trackedSlugs?.length ?? 0} tracked protocols</div>
                <div style={{ fontSize: 10.5, color: 'var(--muted)', marginTop: 2 }}>Impact thresholds: ≥{syncStatus.config?.thresholds?.HIGH_PCT}% High · ≥{syncStatus.config?.thresholds?.MEDIUM_PCT}% Medium</div>
                {syncStatus.unlocks?.lastError && <div style={{ fontSize: 10.5, color: 'var(--warn)', marginTop: 5, lineHeight: 1.4 }}>Last error: {syncStatus.unlocks.lastError}</div>}
              </div>
              <div style={{ padding: '10px 12px', border: '1px solid var(--border)', borderRadius: 10 }}>
                <div style={{ fontSize: 11, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 5 }}>CryptoPanic News</div>
                <div style={{ fontSize: 13, fontWeight: 700 }}>{syncStatus.counts?.news ?? 0} rows stored</div>
                <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 4 }}>Last success: {fmtStatusDate(syncStatus.news?.lastSuccessAt)}</div>
                <div style={{ fontSize: 10.5, marginTop: 2, color: syncStatus.cryptopanConfigured ? 'var(--success)' : 'var(--warn)' }}>
                  {syncStatus.cryptopanConfigured ? 'CRYPTOPANIC_API_KEY configured' : 'CRYPTOPANIC_API_KEY missing on server'}
                </div>
                {syncStatus.news?.lastError && <div style={{ fontSize: 10.5, color: 'var(--warn)', marginTop: 5, lineHeight: 1.4 }}>Last error: {syncStatus.news.lastError}</div>}
              </div>
              <div style={{ padding: '10px 12px', border: '1px solid var(--border)', borderRadius: 10 }}>
                <div style={{ fontSize: 11, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 5 }}>Macro Schedule Seed</div>
                <div style={{ fontSize: 13, fontWeight: 700 }}>FOMC · CPI · US Jobs</div>
                <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 4 }}>Seeded version: {syncStatus.macroSeedVersion || 'not seeded'}</div>
                <div style={{ fontSize: 10.5, color: 'var(--muted)', marginTop: 2 }}>Seeded events are editable/deletable in the list below like any other event.</div>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <button type="button" className="adm-copy-btn" disabled={Boolean(syncBusy)} onClick={() => runJob('unlocks')}>{syncBusy === 'unlocks' ? 'Syncing…' : 'Sync Unlocks Now'}</button>
              <button type="button" className="adm-copy-btn" disabled={Boolean(syncBusy)} onClick={() => runJob('news')}>{syncBusy === 'news' ? 'Syncing…' : 'Sync News Now'}</button>
              <button type="button" className="adm-copy-btn" disabled={Boolean(syncBusy)} onClick={() => runJob('macro')}>{syncBusy === 'macro' ? 'Importing…' : 'Import Macro Schedule'}</button>
              {syncMsg && <span className={`adm-form-msg ${syncMsg.ok ? 'ok' : 'err'}`} style={{ marginTop: 0 }}>{syncMsg.text}</span>}
            </div>
          </>
        ) : <div style={{ fontSize: 12, color: 'var(--muted)' }}>Loading pipeline status…</div>}
      </div>

      {formOpen && (
        <div className="adm-card">
          <div className="adm-card-title">{editingId ? 'Edit Event' : 'Add Event'}</div>
          <div className="adm-form-field">
            <label>Event Title *</label>
            <input type="text" maxLength={180} placeholder="e.g. US CPI Release, Arbitrum Token Unlock" value={form.title} onChange={(e) => update('title', e.target.value)} />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 14 }}>
            <div className="adm-form-field">
              <label>Event Type *</label>
              <select value={form.type} onChange={(e) => update('type', e.target.value)} style={{ width: '100%', maxWidth: 420, background: 'var(--bg)', border: '1.5px solid var(--border)', borderRadius: 10, color: 'var(--text)', fontSize: 14, padding: '11px 14px', outline: 'none', fontFamily: 'inherit' }}>
                {TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
            </div>
            <div className="adm-form-field">
              <label>Impact *</label>
              <select value={form.impact} onChange={(e) => update('impact', e.target.value)} style={{ width: '100%', maxWidth: 420, background: 'var(--bg)', border: '1.5px solid var(--border)', borderRadius: 10, color: 'var(--text)', fontSize: 14, padding: '11px 14px', outline: 'none', fontFamily: 'inherit' }}>
                {IMPACTS.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
              </select>
            </div>
            <div className="adm-form-field">
              <label>Starts At (your local time) *</label>
              <input type="datetime-local" value={form.startsAt} onChange={(e) => update('startsAt', e.target.value)} />
            </div>
            <div className="adm-form-field">
              <label>Ends At (optional)</label>
              <input type="datetime-local" value={form.endsAt} onChange={(e) => update('endsAt', e.target.value)} />
            </div>
          </div>
          <div style={{ display: 'flex', gap: 20, alignItems: 'center', flexWrap: 'wrap', marginBottom: 18 }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 13, color: 'var(--text)', cursor: 'pointer' }}>
              <input type="checkbox" checked={form.allDay} onChange={(e) => update('allDay', e.target.checked)} /> All-day event
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 13, color: 'var(--text)', cursor: 'pointer' }}>
              <input type="checkbox" checked={form.isActive} onChange={(e) => update('isActive', e.target.checked)} /> Active / visible on calendar
            </label>
          </div>
          <div className="adm-form-field">
            <label>Affected Coins (comma separated base tickers — leave blank for market-wide)</label>
            <input type="text" placeholder="e.g. BTC, ETH, ARB" value={form.coins} onChange={(e) => update('coins', e.target.value)} />
          </div>

          {form.type === 'token_unlock' && (
            <div className="adm-card" style={{ background: 'rgba(255,255,255,0.025)', marginBottom: 18 }}>
              <div className="adm-card-title" style={{ fontSize: 13 }}>Token Unlock Details</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 14 }}>
                <div className="adm-form-field">
                  <label>Project</label>
                  <input type="text" placeholder="e.g. Arbitrum" value={form.project} onChange={(e) => update('project', e.target.value)} />
                </div>
                <div className="adm-form-field">
                  <label>Unlock Amount</label>
                  <input type="text" placeholder="e.g. 92,650,000 ARB" value={form.unlockAmount} onChange={(e) => update('unlockAmount', e.target.value)} />
                </div>
                <div className="adm-form-field">
                  <label>% of Circulating Supply</label>
                  <input type="number" step="0.01" min="0" max="100" placeholder="e.g. 3.2" value={form.percentOfCirculating} onChange={(e) => update('percentOfCirculating', e.target.value)} />
                </div>
              </div>
              <div className="adm-form-field" style={{ marginBottom: 0 }}>
                <label>Exchanges Listed On (comma separated)</label>
                <input type="text" placeholder="e.g. Binance, Coinbase, Bybit" value={form.exchanges} onChange={(e) => update('exchanges', e.target.value)} />
              </div>
            </div>
          )}

          <div className="adm-form-field">
            <label>Description</label>
            <textarea rows={3} placeholder="Short summary shown when the event is expanded on the calendar…" value={form.description} onChange={(e) => update('description', e.target.value)} />
          </div>
          <div className="adm-form-field">
            <label>Historical Volatility Note (optional)</label>
            <input type="text" maxLength={250} placeholder="e.g. Past 5 occurrences: avg ±6% move on BTC within 2h" value={form.volatilityNote} onChange={(e) => update('volatilityNote', e.target.value)} />
          </div>
          <div className="adm-form-field">
            <label>Source URL (optional)</label>
            <input type="url" placeholder="https://…" value={form.sourceUrl} onChange={(e) => update('sourceUrl', e.target.value)} />
          </div>

          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <button type="button" className="adm-save-btn" onClick={save} disabled={saving}>
              {saving ? 'Saving…' : editingId ? 'Update Event' : 'Create Event'}
            </button>
            <button type="button" className="adm-modal-btn-cancel" style={{ flex: '0 0 auto', padding: '11px 20px' }} onClick={closeForm}>Cancel</button>
            {msg && <span className={`adm-form-msg ${msg.ok ? 'ok' : 'err'}`} style={{ marginTop: 0 }}>{msg.text}</span>}
          </div>
        </div>
      )}

      {loading ? (
        <div className="adm-card">Loading events…</div>
      ) : (
        <>
          <div className="adm-card">
            <div className="adm-card-title">Upcoming Events ({upcoming.length})</div>
            {upcoming.length === 0 ? (
              <div style={{ color: 'var(--muted)', fontSize: 13 }}>No upcoming events. Add one to populate the Economic Calendar.</div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table className="adm-month-table">
                  <thead>
                    <tr><th>When</th><th>Event</th><th>Type</th><th>Impact</th><th>Coins</th><th>Actions</th></tr>
                  </thead>
                  <tbody>
                    {upcoming.map((ev) => (
                      <tr key={ev.id} style={{ opacity: ev.isActive ? 1 : 0.5 }}>
                        <td style={{ whiteSpace: 'nowrap', fontFamily: 'monospace', fontSize: 12 }}>{fmtLocal(ev.startsAt)}</td>
                        <td>
                          <strong>{ev.title}</strong>
                          {!ev.isActive && <span style={{ marginLeft: 6, fontSize: 10, color: 'var(--warn)' }}>Inactive</span>}
                          {ev.description && <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 3, maxWidth: 380, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{ev.description}</div>}
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>{TYPE_LABELS[ev.type] || ev.type}</td>
                        <td>
                          <span style={{ padding: '2px 8px', borderRadius: 99, fontSize: 11, fontWeight: 700, background: ev.impact === 'high' ? 'rgba(255,107,138,.14)' : ev.impact === 'medium' ? 'rgba(255,199,107,.14)' : 'rgba(61,223,164,.14)', color: ev.impact === 'high' ? 'var(--bear-500)' : ev.impact === 'medium' ? 'var(--warn-500)' : 'var(--bull-500)' }}>
                            {ev.impact.toUpperCase()}
                          </span>
                        </td>
                        <td style={{ fontFamily: 'monospace', fontSize: 11 }}>{ev.coins?.length ? ev.coins.join(', ') : 'Market-wide'}</td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <button type="button" className="adm-copy-btn" style={{ marginRight: 6 }} onClick={() => openEdit(ev)}>Edit</button>
                          <button type="button" className="adm-copy-btn" style={{ color: 'var(--bear-300)', borderColor: 'rgba(255,107,138,.35)' }} onClick={() => remove(ev)}>Delete</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="adm-card">
            <div className="adm-card-title">Past Events ({past.length})</div>
            {past.length === 0 ? (
              <div style={{ color: 'var(--muted)', fontSize: 13 }}>No past events.</div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table className="adm-month-table">
                  <thead>
                    <tr><th>When</th><th>Event</th><th>Type</th><th>Impact</th><th>Coins</th><th>Actions</th></tr>
                  </thead>
                  <tbody>
                    {past.slice(0, 100).map((ev) => (
                      <tr key={ev.id} style={{ opacity: ev.isActive ? 0.8 : 0.45 }}>
                        <td style={{ whiteSpace: 'nowrap', fontFamily: 'monospace', fontSize: 12 }}>{fmtLocal(ev.startsAt)}</td>
                        <td>{ev.title}</td>
                        <td style={{ whiteSpace: 'nowrap' }}>{TYPE_LABELS[ev.type] || ev.type}</td>
                        <td>{ev.impact}</td>
                        <td style={{ fontFamily: 'monospace', fontSize: 11 }}>{ev.coins?.length ? ev.coins.join(', ') : 'Market-wide'}</td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <button type="button" className="adm-copy-btn" style={{ marginRight: 6 }} onClick={() => openEdit(ev)}>Edit</button>
                          <button type="button" className="adm-copy-btn" style={{ color: 'var(--bear-300)', borderColor: 'rgba(255,107,138,.35)' }} onClick={() => remove(ev)}>Delete</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
