import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../../api/client';

const TYPE_LABELS = {
  token_unlock: 'Token Unlock',
  macro: 'Macro',
  exchange: 'Exchange Listing / Delisting',
  network_upgrade: 'Network Upgrade / Hard Fork',
  etf_regulatory: 'ETF / Regulatory',
  expiry: 'Futures / Options Expiry',
  governance: 'Governance Vote',
};

function fmtLocal(date) {
  if (!date) return '—';
  try {
    return new Date(date).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch { return '—'; }
}

function fmtInterval(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n < 60 * 60 * 1000) return `${Math.round(n / 60000)} min`;
  return `${Math.round(n / 3600000)} h`;
}

export default function AdminCalendar() {
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [syncStatus, setSyncStatus] = useState(null);
  const [syncBusy, setSyncBusy] = useState('');
  const [syncMsg, setSyncMsg] = useState(null);

  const loadStatus = useCallback(async () => {
    try {
      const d = await api.get('/api/calendar/admin/sync-status');
      setSyncStatus(d);
    } catch { /* status panel stays empty */ }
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
      else d = await api.post('/api/calendar/admin/sync/macro', {});
      const r = d?.result || {};
      setSyncMsg({
        ok: Boolean(d?.ok),
        text: kind === 'unlocks'
          ? `Unlock sync ${d?.ok ? 'completed' : 'finished with issues'} — ${r.total ?? 0} rows across ${r.protocols ?? 0} protocol(s)${r.error ? ` · ${r.error}` : ''}`
          : kind === 'news'
            ? `News sync ${d?.ok ? 'completed' : 'finished with issues'} — ${r.total ?? 0} items${r.error ? ` · ${r.error}` : ''}`
            : `Events sync ${d?.ok ? 'completed' : 'finished with issues'} — ${r.total ?? 0} event(s) stored${r.error ? ` · ${r.error}` : ''}`,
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

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return events;
    return events.filter((ev) => (
      ev.title.toLowerCase().includes(q)
      || (ev.coins || []).some((c) => c.toLowerCase().includes(q))
      || String(ev.details?.country || '').toLowerCase().includes(q)
      || String(ev.details?.currency || '').toLowerCase().includes(q)
      || String(ev.typeLabel || TYPE_LABELS[ev.type] || '').toLowerCase().includes(q)
    ));
  }, [events, search]);

  const now = Date.now();
  const upcoming = useMemo(
    () => filtered.filter((ev) => new Date(ev.startsAt).getTime() >= now).sort((a, b) => new Date(a.startsAt) - new Date(b.startsAt)),
    [filtered, now],
  );
  const past = useMemo(
    () => filtered.filter((ev) => new Date(ev.startsAt).getTime() < now).sort((a, b) => new Date(b.startsAt) - new Date(a.startsAt)),
    [filtered, now],
  );
  const upcomingShown = upcoming.slice(0, 200);
  const pastShown = past.slice(0, 100);

  function renderRows(list) {
    return list.map((ev) => {
      const d = ev.details || {};
      const scope = (ev.coins || []).length
        ? ev.coins.join(', ')
        : (d.currency ? `${d.country || ''}${d.country && d.currency ? ' · ' : ''}${d.currency}` : 'Market-wide');
      const metrics = ev.type === 'macro' && d.forecast !== undefined
        ? `${d.forecast && d.forecast !== '—' ? `Forecast ${d.forecast}` : ''}${d.previous && d.previous !== '—' ? `${d.forecast && d.forecast !== '—' ? ' · ' : ''}Previous ${d.previous}` : ''}${d.actual && d.actual !== '—' ? ` · Actual ${d.actual}` : ''}`
        : '';
      return (
        <tr key={ev.id} style={{ opacity: ev.isActive ? 1 : 0.5 }}>
          <td style={{ whiteSpace: 'nowrap', fontFamily: 'monospace', fontSize: 12 }}>{fmtLocal(ev.startsAt)}</td>
          <td>
            <strong>{ev.title}</strong>
            {!ev.isActive && <span style={{ marginLeft: 6, fontSize: 10, color: 'var(--warn)' }}>Inactive</span>}
            {metrics && <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 3 }}>{metrics}</div>}
            {ev.description && <div title={ev.description} style={{ fontSize: 11, color: 'var(--muted)', marginTop: 3, maxWidth: 460, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{ev.description}</div>}
          </td>
          <td style={{ whiteSpace: 'nowrap' }}>{TYPE_LABELS[ev.type] || ev.type}</td>
          <td>
            <span style={{ padding: '2px 8px', borderRadius: 99, fontSize: 11, fontWeight: 700, background: ev.impact === 'high' ? 'rgba(255,107,138,.14)' : ev.impact === 'medium' ? 'rgba(255,199,107,.14)' : 'rgba(61,223,164,.14)', color: ev.impact === 'high' ? 'var(--bear-500)' : ev.impact === 'medium' ? 'var(--warn-500)' : 'var(--bull-500)' }}>
              {String(ev.impact || '').toUpperCase()}
            </span>
          </td>
          <td style={{ fontFamily: 'monospace', fontSize: 11 }}>{scope}</td>
          <td style={{ fontSize: 11, color: 'var(--muted)', whiteSpace: 'nowrap' }}>{ev.source === 'tradingview' ? 'TradingView' : (ev.source || 'Auto')}</td>
        </tr>
      );
    });
  }

  return (
    <div>
      <div className="adm-top-bar">
        <div>
          <h1 style={{ fontSize: 15, fontWeight: 700, margin: 0 }}>Crypto Economic Calendar</h1>
          <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 3 }}>
            Automatic sync from TradingView&apos;s economic calendar, DefiLlama token unlocks and RSS news — no manual entries needed.
          </div>
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <input
            className="adm-search-inp"
            type="search"
            aria-label="Search calendar events"
            placeholder="Search events, economy, currency…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      {error && <div className="adm-form-msg err" style={{ marginBottom: 12 }}>{error}</div>}

      <div className={`adm-card adm-pipeline-card${syncStatus ? '' : ' is-loading'}`}>
        <h2 className="adm-card-title" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 16 }}>
          <span>Data Pipelines — TradingView Macro · DefiLlama Unlocks · RSS News</span>
          <button type="button" className="adm-copy-btn" onClick={() => { loadStatus(); load(); }}>Refresh status</button>
        </h2>
        {syncStatus ? (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12, marginBottom: 14 }}>
              <div style={{ padding: '10px 12px', border: '1px solid var(--border)', borderRadius: 10 }}>
                <div style={{ fontSize: 11, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 5 }}>TradingView Economic Calendar</div>
                <div style={{ fontSize: 13, fontWeight: 700 }}>{syncStatus.counts?.macro ?? 0} events stored</div>
                <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 4 }}>Last success: {fmtStatusDate(syncStatus.macro?.lastSuccessAt)} · Auto-sync every {fmtInterval(syncStatus.config?.intervals?.macroMs)}</div>
                <div style={{ fontSize: 10.5, color: 'var(--muted)', marginTop: 2 }}>
                  {syncStatus.config?.macroCountries?.length ?? 0} economies · FOMC, CPI, jobs, GDP, PMIs &amp; more
                </div>
                {syncStatus.macro?.lastError && <div style={{ fontSize: 10.5, color: 'var(--warn)', marginTop: 5, lineHeight: 1.4 }}>Last error: {syncStatus.macro.lastError}</div>}
              </div>
              <div style={{ padding: '10px 12px', border: '1px solid var(--border)', borderRadius: 10 }}>
                <div style={{ fontSize: 11, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 5 }}>DefiLlama Unlocks</div>
                <div style={{ fontSize: 13, fontWeight: 700 }}>{syncStatus.counts?.unlocks ?? 0} rows stored</div>
                <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 4 }}>Last success: {fmtStatusDate(syncStatus.unlocks?.lastSuccessAt)} · {syncStatus.config?.trackedSlugs?.length ?? 0} tracked protocols</div>
                <div style={{ fontSize: 10.5, color: 'var(--muted)', marginTop: 2 }}>Impact thresholds: ≥{syncStatus.config?.thresholds?.HIGH_PCT}% High · ≥{syncStatus.config?.thresholds?.MEDIUM_PCT}% Medium</div>
                {syncStatus.unlocks?.lastError && <div style={{ fontSize: 10.5, color: 'var(--warn)', marginTop: 5, lineHeight: 1.4 }}>Last error: {syncStatus.unlocks.lastError}</div>}
              </div>
              <div style={{ padding: '10px 12px', border: '1px solid var(--border)', borderRadius: 10 }}>
                <div style={{ fontSize: 11, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 5 }}>RSS News Feed</div>
                <div style={{ fontSize: 13, fontWeight: 700 }}>{syncStatus.counts?.news ?? 0} rows stored</div>
                <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 4 }}>Last success: {fmtStatusDate(syncStatus.news?.lastSuccessAt)} · Auto-sync every {fmtInterval(syncStatus.config?.intervals?.newsMs)}</div>
                <div style={{ fontSize: 10.5, marginTop: 2, color: syncStatus.cryptopanConfigured ? 'var(--success)' : 'var(--warn)' }}>
                  {syncStatus.cryptopanConfigured ? 'Free RSS feeds active' : 'RSS feeds not run yet'}
                </div>
                {syncStatus.news?.lastError && <div style={{ fontSize: 10.5, color: 'var(--warn)', marginTop: 5, lineHeight: 1.4 }}>Last error: {syncStatus.news.lastError}</div>}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <button type="button" className="adm-copy-btn" disabled={Boolean(syncBusy)} onClick={() => runJob('macro')}>{syncBusy === 'macro' ? 'Syncing…' : 'Sync Events Now'}</button>
              <button type="button" className="adm-copy-btn" disabled={Boolean(syncBusy)} onClick={() => runJob('unlocks')}>{syncBusy === 'unlocks' ? 'Syncing…' : 'Sync Unlocks Now'}</button>
              <button type="button" className="adm-copy-btn" disabled={Boolean(syncBusy)} onClick={() => runJob('news')}>{syncBusy === 'news' ? 'Syncing…' : 'Sync News Now'}</button>
              {syncMsg && <span className={`adm-form-msg ${syncMsg.ok ? 'ok' : 'err'}`} style={{ marginTop: 0 }}>{syncMsg.text}</span>}
            </div>
          </>
        ) : <div style={{ fontSize: 12, color: 'var(--muted)' }}>Loading pipeline status…</div>}
      </div>

      {loading ? (
        <div className="adm-card">Loading events…</div>
      ) : (
        <>
          <div className="adm-card">
            <h2 className="adm-card-title">Upcoming Events ({upcoming.length}){upcoming.length > upcomingShown.length ? ` · showing first ${upcomingShown.length}` : ''}</h2>
            {upcoming.length === 0 ? (
              <div style={{ color: 'var(--muted)', fontSize: 13 }}>
                {search.trim()
                  ? `No upcoming events match “${search.trim()}”.`
                  : events.length
                    ? 'No upcoming events in the synced window.'
                    : 'No synced events yet. Run Sync Events Now or wait for the automatic sync.'}
              </div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table className="adm-month-table">
                  <thead>
                    <tr><th scope="col">When</th><th scope="col">Event</th><th scope="col">Type</th><th scope="col">Impact</th><th scope="col">Scope</th><th scope="col">Source</th></tr>
                  </thead>
                  <tbody>{renderRows(upcomingShown)}</tbody>
                </table>
              </div>
            )}
          </div>

          <div className="adm-card">
            <h2 className="adm-card-title">Past Events ({past.length}){past.length > pastShown.length ? ` · showing latest ${pastShown.length}` : ''}</h2>
            {past.length === 0 ? (
              <div style={{ color: 'var(--muted)', fontSize: 13 }}>
                {search.trim()
                  ? `No past events match “${search.trim()}”.`
                  : events.length ? 'No past events in the synced window.' : 'No synced events yet. Run Sync Events Now or wait for the automatic sync.'}
              </div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table className="adm-month-table">
                  <thead>
                    <tr><th scope="col">When</th><th scope="col">Event</th><th scope="col">Type</th><th scope="col">Impact</th><th scope="col">Scope</th><th scope="col">Source</th></tr>
                  </thead>
                  <tbody>{renderRows(pastShown)}</tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
