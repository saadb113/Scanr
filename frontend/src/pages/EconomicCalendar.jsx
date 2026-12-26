import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import NewsFeed from './NewsFeed';
import FilterDrawer from '../components/FilterDrawer';
import './Scanner.css';
import './EconomicCalendar.css';

const IMPACTS = [
  { id: 'all', label: 'All' },
  { id: 'high', label: 'High' },
  { id: 'medium', label: 'Medium' },
  { id: 'low', label: 'Low' },
];

const EVENT_TYPES = [
  { id: 'all', label: 'All' },
  { id: 'token_unlock', label: 'Token Unlock' },
  { id: 'macro', label: 'Macro' },
  { id: 'exchange', label: 'Exchange' },
  { id: 'network_upgrade', label: 'Network Upgrade' },
  { id: 'etf_regulatory', label: 'ETF/Regulatory' },
  { id: 'expiry', label: 'Expiry' },
  { id: 'governance', label: 'Governance' },
];

const TYPE_LABELS = Object.fromEntries(EVENT_TYPES.map((t) => [t.id, t.label]));
const IMPACT_LABELS = { low: 'Low', medium: 'Medium', high: 'High' };

const TIME_GROUPS = [
  { id: 'allday', label: 'All day', range: '', from: 0, to: 24, allDay: true },
  { id: 'overnight', label: 'Overnight', range: '00:00 – 05:59', from: 0, to: 6 },
  { id: 'morning', label: 'Morning', range: '06:00 – 11:59', from: 6, to: 12 },
  { id: 'afternoon', label: 'Afternoon', range: '12:00 – 17:59', from: 12, to: 18 },
  { id: 'evening', label: 'Evening', range: '18:00 – 23:59', from: 18, to: 24 },
];

function localDayKey(date) {
  const d = date instanceof Date ? date : new Date(date);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}
function parseDayKey(key) {
  const [y, m, d] = String(key).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0, 0);
}
function addDays(key, days) {
  const d = parseDayKey(key);
  d.setDate(d.getDate() + days);
  return localDayKey(d);
}
function formatTime(iso) {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '—';
  }
}
function formatCountdown(iso, nowMs, endsAt) {
  const start = new Date(iso).getTime();
  if (!Number.isFinite(start)) return '';
  const diff = start - nowMs;
  if (diff <= 0) {
    const end = endsAt ? new Date(endsAt).getTime() : NaN;
    return Number.isFinite(end) && end > nowMs ? 'Ongoing' : 'Passed';
  }
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `in ${Math.max(1, mins)}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `in ${hrs}h ${mins % 60 ? `${mins % 60}m` : ''}`.trim();
  const days = Math.floor(hrs / 24);
  return `in ${days}d ${hrs % 24 ? `${hrs % 24}h` : ''}`.trim();
}

function localTimezoneLabel() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local time';
  } catch {
    return 'Local time';
  }
}

export default function EconomicCalendar() {
  const { activeMode } = useAuth();
  const isForex = activeMode === 'forex';
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activeTab, setActiveTab] = useState(() => {
    const param = new URLSearchParams(window.location.search).get('tab');
    return param === 'news' && !isForex ? 'news' : 'calendar';
  });
  const [selectedDay, setSelectedDay] = useState(() => {
    const param = new URLSearchParams(window.location.search).get('date');
    if (param && /^\d{4}-\d{2}-\d{2}$/.test(param)) return param;
    return localDayKey(new Date());
  });
  const [impactFilter, setImpactFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [expandedId, setExpandedId] = useState(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [alertSettings, setAlertSettings] = useState(null);
  const [alertSaving, setAlertSaving] = useState(false);
  const [alertMsg, setAlertMsg] = useState(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const stripRef = useRef(null);
  const timezone = useMemo(() => localTimezoneLabel(), []);

  const loadData = useCallback(async () => {
    try {
      const [ev, alerts] = await Promise.all([
        api.get(`/api/calendar/events${isForex ? '?type=macro' : ''}`),
        api.get('/api/calendar/alert-settings').catch(() => null),
      ]);
      setEvents(ev?.events || []);
      if (alerts?.ok) setAlertSettings(alerts);
      setError('');
    } catch (e) {
      setError(e.message || 'Could not load calendar events.');
    } finally {
      setLoading(false);
    }
  }, [isForex]);

  useEffect(() => {
    loadData();
    const t = setInterval(loadData, 60000);
    return () => clearInterval(t);
  }, [loadData]);

  useEffect(() => {
    if (isForex && activeTab === 'news') setActiveTab('calendar');
  }, [isForex, activeTab]);

  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 60000);
    return () => clearInterval(t);
  }, []);

  const todayKey = localDayKey(new Date());
  const stripDays = useMemo(() => {
    const list = [];
    for (let i = -15; i <= 15; i += 1) list.push(addDays(selectedDay, i));
    return list;
  }, [selectedDay]);

  const eventsByDay = useMemo(() => {
    const map = {};
    events.forEach((ev) => {
      const key = localDayKey(new Date(ev.startsAt));
      if (!map[key]) map[key] = [];
      map[key].push(ev);
    });
    return map;
  }, [events]);

  // Center the active day chip in the strip whenever the day changes.
  // The strip itself is not user-scrollable; this is the only movement.
  // Runs again after layout settles (rAF) because the strip can be freshly
  // mounted (e.g. returning from the News tab) before it has its final width.
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return undefined;
    let raf2 = 0;
    const center = () => {
      const active = strip.querySelector('.ec-day-chip.active');
      if (!active || !strip.clientWidth) return;
      const stripRect = strip.getBoundingClientRect();
      const activeRect = active.getBoundingClientRect();
      const relativeLeft = activeRect.left - stripRect.left;
      const target = strip.scrollLeft + relativeLeft - (strip.clientWidth - active.offsetWidth) / 2;
      strip.scrollTo({ left: Math.max(0, target), behavior: 'auto' });
    };
    center();
    const raf1 = requestAnimationFrame(() => {
      center();
      raf2 = requestAnimationFrame(center);
    });
    return () => { cancelAnimationFrame(raf1); cancelAnimationFrame(raf2); };
  }, [selectedDay, activeTab, stripDays.length]);

  const dayEventsAll = useMemo(
    () => (eventsByDay[selectedDay] || []).slice().sort((a, b) => new Date(a.startsAt) - new Date(b.startsAt)),
    [eventsByDay, selectedDay],
  );

  const filteredEvents = useMemo(() => dayEventsAll.filter((ev) => {
    if (impactFilter !== 'all' && ev.impact !== impactFilter) return false;
    if (typeFilter !== 'all' && ev.type !== typeFilter) return false;
    return true;
  }), [dayEventsAll, impactFilter, typeFilter]);

  const activeFilterCount = (impactFilter !== 'all' ? 1 : 0) + (typeFilter !== 'all' ? 1 : 0);

  const impactCounts = useMemo(() => {
    const base = { all: dayEventsAll.length, high: 0, medium: 0, low: 0 };
    dayEventsAll.forEach((ev) => {
      if (base[ev.impact] != null) base[ev.impact] += 1;
    });
    return base;
  }, [dayEventsAll]);

  const typeCounts = useMemo(() => {
    const counts = { all: dayEventsAll.length };
    dayEventsAll.forEach((ev) => { counts[ev.type] = (counts[ev.type] || 0) + 1; });
    return counts;
  }, [dayEventsAll]);

  const grouped = useMemo(() => {
    const buckets = {};
    filteredEvents.forEach((ev) => {
      const d = new Date(ev.startsAt);
      let group = TIME_GROUPS[0];
      if (!ev.allDay) {
        const hour = d.getHours();
        group = TIME_GROUPS.find((g) => !g.allDay && hour >= g.from && hour < g.to) || TIME_GROUPS[TIME_GROUPS.length - 1];
      }
      if (!buckets[group.id]) buckets[group.id] = [];
      buckets[group.id].push(ev);
    });
    return TIME_GROUPS
      .map((g) => ({ group: g, items: buckets[g.id] || [] }))
      .filter((x) => x.items.length > 0);
  }, [filteredEvents]);

  const selectedDateLabel = useMemo(() => {
    try {
      return parseDayKey(selectedDay).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
    } catch {
      return selectedDay;
    }
  }, [selectedDay]);

  async function saveAlertSettings(next) {
    setAlertSaving(true);
    setAlertMsg(null);
    try {
      const d = await api.post('/api/calendar/alert-settings', next);
      if (d?.ok) {
        setAlertSettings(d);
        setAlertMsg({ ok: true, text: 'Alert preferences saved.' });
      }
    } catch (e) {
      setAlertMsg({ ok: false, text: e.message || 'Could not save alert preferences.' });
    } finally {
      setAlertSaving(false);
      setTimeout(() => setAlertMsg(null), 3500);
    }
  }

  const alertsOn = Boolean(alertSettings?.enabled);
  const channelsReady = Boolean(alertSettings?.discordConfigured || alertSettings?.telegramConfigured);

  return (
    <div className="page-shell ec-page">
      <div className="page-head ec-head">
        <div>
          <div className="eyebrow"><i className="fa-solid fa-calendar-days" /> Market Calendar · {timezone}</div>
          <h1 className="page-title">{isForex ? 'Forex' : 'Crypto'} <em>Economic Calendar.</em></h1>
          <div className="page-sub">
            <span>{isForex
              ? 'Macro releases & central-bank decisions for the FX sessions — synced automatically'
              : 'Macro releases, central-bank decisions & token unlocks — synced automatically'}</span>
            <span className="dot" />
            <span>Times shown in your local timezone ({timezone})</span>
          </div>
        </div>
      </div>

      <div className="ec-tabs-row">
        <div className="ec-tabs-left">
          <div className="seg ec-tabs" role="tablist" aria-label="Market awareness">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'calendar'}
              className={activeTab === 'calendar' ? 'active' : ''}
              onClick={() => setActiveTab('calendar')}
            >
              <i className="fa-regular fa-calendar" /> Calendar
            </button>
            {!isForex && (
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'news'}
                className={activeTab === 'news' ? 'active' : ''}
                onClick={() => setActiveTab('news')}
              >
                <i className="fa-regular fa-newspaper" /> News
              </button>
            )}
          </div>
          <button
            type="button"
            className="btn ec-refresh-btn"
            onClick={() => { setLoading(true); loadData(); }}
            title="Refresh events"
            aria-label="Refresh events"
          >
            <i className="fa-solid fa-rotate" aria-hidden="true" />
          </button>
        </div>
        <span className="ec-tabs-note">
          {isForex ? 'Forex mode · macro releases only' : (activeTab === 'calendar' ? 'Scheduled market-moving events' : 'Crypto & macro headlines')}
        </span>
      </div>

      {activeTab === 'news' ? (
        <NewsFeed />
      ) : (
        <>

      {/* Date navigation strip */}
      <section className="card ec-date-card" aria-label="Event date navigation">
        <div className="ec-date-toolbar">
          <div className="ec-date-controls">
            <button type="button" className="ec-date-btn" onClick={() => setSelectedDay((d) => addDays(d, -7))} title="Previous week">
              <i className="fa-solid fa-angles-left" /><span>Week</span>
            </button>
            <button type="button" className="ec-date-btn" onClick={() => setSelectedDay((d) => addDays(d, -1))} title="Previous day" aria-label="Previous day">
              <i className="fa-solid fa-chevron-left" />
            </button>
            <button type="button" className="ec-date-today" onClick={() => setSelectedDay(todayKey)} title="Jump to today">
              Today
            </button>
            <button type="button" className="ec-date-btn" onClick={() => setSelectedDay((d) => addDays(d, 1))} title="Next day" aria-label="Next day">
              <i className="fa-solid fa-chevron-right" />
            </button>
            <button type="button" className="ec-date-btn" onClick={() => setSelectedDay((d) => addDays(d, 7))} title="Next week">
              <span>Week</span><i className="fa-solid fa-angles-right" />
            </button>
          </div>
          <div className="ec-date-selected">
            <i className="fa-regular fa-calendar" /> {selectedDateLabel}
          </div>
        </div>

        <div className="ec-day-strip" ref={stripRef}>
          {stripDays.map((dayKey) => {
            const d = parseDayKey(dayKey);
            const dayEvents = eventsByDay[dayKey] || [];
            const highCount = dayEvents.filter((e) => e.impact === 'high').length;
            const mediumCount = dayEvents.filter((e) => e.impact === 'medium').length;
            const active = dayKey === selectedDay;
            const isToday = dayKey === todayKey;
            return (
              <button
                key={dayKey}
                type="button"
                className={`ec-day-chip${active ? ' active' : ''}${isToday ? ' today' : ''}`}
                onClick={() => setSelectedDay(dayKey)}
                aria-pressed={active}
                title={`${d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })} · ${dayEvents.length} event${dayEvents.length === 1 ? '' : 's'}`}
              >
                <span className="ec-day-wd">{d.toLocaleDateString('en-US', { weekday: 'short' })}</span>
                <span className="ec-day-num">{d.getDate()}</span>
                <span className="ec-day-mon">{d.toLocaleDateString('en-US', { month: 'short' })}</span>
                <span className="ec-day-events" aria-hidden="true">
                  {dayEvents.length > 0 ? (
                    <>
                      {highCount > 0 && <i className="dot impact-high" />}
                      {mediumCount > 0 && <i className="dot impact-medium" />}
                      {highCount === 0 && mediumCount === 0 && <i className="dot impact-low" />}
                      <b>{dayEvents.length}</b>
                    </>
                  ) : <i className="dot empty" />}
                </span>
                {isToday && <span className="ec-day-today-tag">Today</span>}
              </button>
            );
          })}
        </div>
      </section>

      <div className="ec-layout">
        <div className="ec-main">
          {/* Compact filter toggle — opens the filter panel from the left */}
          <div className="ec-cal-toolbar">
            <button
              type="button"
              className={`ec-filter-toggle${filtersOpen ? ' open' : ''}${activeFilterCount ? ' has-active' : ''}`}
              onClick={() => setFiltersOpen((v) => !v)}
              aria-expanded={filtersOpen}
              aria-label="Toggle event filters"
            >
              <i className="fa-solid fa-sliders" aria-hidden="true" />
              Filters
              {activeFilterCount > 0 && <span className="ec-filter-badge">{activeFilterCount}</span>}
            </button>
            {activeFilterCount > 0 && (
              <span className="ec-filter-active-labels">
                {impactFilter !== 'all' && (
                  <span className="ec-filter-active-tag">
                    <i className={`ec-impact-dot impact-${impactFilter}`} aria-hidden="true" />
                    {IMPACTS.find((f) => f.id === impactFilter)?.label}
                  </span>
                )}
                {typeFilter !== 'all' && (
                  <span className="ec-filter-active-tag">
                    {EVENT_TYPES.find((f) => f.id === typeFilter)?.label}
                  </span>
                )}
              </span>
            )}
            <span className="ec-filter-summary">
              <strong>{filteredEvents.length}</strong> event{filteredEvents.length === 1 ? '' : 's'} on {parseDayKey(selectedDay).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
            </span>
          </div>

          <FilterDrawer
            open={filtersOpen}
            onClose={() => setFiltersOpen(false)}
            title="Calendar Filters"
            subtitle="Narrow events by impact and type"
          >
            <div className="ec-drawer-section">
              <span className="ec-drawer-label">Impact</span>
              <div className="scn-filters ec-chips">
                {IMPACTS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    className={`pill ${f.id === 'all' ? 'all' : ''}${impactFilter === f.id ? ' active' : ''}`}
                    onClick={() => setImpactFilter(f.id)}
                  >
                    {f.id !== 'all' && <i className={`ec-impact-dot impact-${f.id}`} aria-hidden="true" />}
                    {f.label}
                    <span className="filter-count">{impactCounts[f.id] ?? 0}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="ec-drawer-section">
              <span className="ec-drawer-label">Event Type</span>
              <div className="scn-filters ec-chips">
                {EVENT_TYPES.filter((f) => !isForex || f.id === 'all' || f.id === 'macro').map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    className={`pill ${f.id === 'all' ? 'all' : ''}${typeFilter === f.id ? ' active' : ''}`}
                    onClick={() => setTypeFilter(f.id)}
                  >
                    {f.label}
                    <span className="filter-count">{typeCounts[f.id] ?? 0}</span>
                  </button>
                ))}
              </div>
            </div>
            {activeFilterCount > 0 && (
              <button
                type="button"
                className="ec-drawer-reset"
                onClick={() => { setImpactFilter('all'); setTypeFilter('all'); }}
              >
                <i className="fa-solid fa-rotate-left" /> Reset filters
              </button>
            )}
          </FilterDrawer>

          {error && (
            <div className="ec-error-banner"><i className="fa-solid fa-triangle-exclamation" /> {error}</div>
          )}

          {/* Event list grouped by time of day */}
          {loading ? (
            <div className="card ec-empty"><i className="fa-solid fa-spinner fa-spin" /><strong>Loading calendar events…</strong></div>
          ) : grouped.length === 0 ? (
            <div className="card ec-empty">
              <i className="fa-regular fa-calendar-xmark" />
              <strong>No matching events on this day</strong>
              <span>
                {dayEventsAll.length
                  ? 'Try clearing an impact or type filter.'
                  : 'Pick another day from the strip to see upcoming events.'}
              </span>
            </div>
          ) : (
            <div className="ec-groups">
              {grouped.map(({ group, items }) => (
                <section className="ec-time-group" key={group.id} aria-label={`${group.label} events`}>
                  <div className="ec-group-head">
                    <span className="ec-group-label">{group.label}</span>
                    {group.range && <span className="ec-group-range">{group.range}</span>}
                    <span className="ec-group-count">{items.length}</span>
                  </div>
                  <div className="ec-group-list">
                    {items.map((ev) => {
                      const isOpen = expandedId === ev.id;
                      const details = ev.details || {};
                      const exchanges = Array.isArray(details.exchanges)
                        ? details.exchanges.join(', ')
                        : (details.exchanges || '');
                      const coinList = Array.isArray(ev.coins) ? ev.coins : [];
                      return (
                        <article className={`card ec-event impact-${ev.impact}${isOpen ? ' open' : ''}`} key={ev.id}>
                          <button
                            type="button"
                            className="ec-event-head"
                            onClick={() => setExpandedId(isOpen ? null : ev.id)}
                            aria-expanded={isOpen}
                          >
                            <span className="ec-event-time">{ev.allDay ? 'All day' : formatTime(ev.startsAt)}</span>
                            <span className={`ec-impact-dot impact-${ev.impact}`} title={`${IMPACT_LABELS[ev.impact]} impact`} />
                            <span className="ec-event-main">
                              <span className="ec-event-title">{ev.title}</span>
                              <span className="ec-event-meta">
                                <span className={`ec-type-tag type-${ev.type}`}>{TYPE_LABELS[ev.type] || ev.type}</span>
                                {coinList.length ? coinList.map((coin) => (
                                  isForex ? (
                                    <span
                                      key={coin}
                                      className="ec-coin-chip"
                                      title={`${coin} macro event`}
                                    >
                                      {coin}
                                    </span>
                                  ) : (
                                    <Link
                                      key={coin}
                                      to={`/terminal?symbol=${encodeURIComponent(`${coin}USDT`)}`}
                                      className="ec-coin-chip"
                                      onClick={(e) => e.stopPropagation()}
                                      title={`Open ${coin} in Terminal`}
                                    >
                                      {coin}
                                    </Link>
                                  )
                                )) : (
                                  <span className="ec-coin-chip market" title="Broad market event">Market-wide</span>
                                )}
                                <span className="ec-event-when">{formatCountdown(ev.startsAt, nowMs, ev.endsAt)}</span>
                              </span>
                            </span>
                            <span className={`ec-impact-badge impact-${ev.impact}`}>{IMPACT_LABELS[ev.impact]}</span>
                            <i className={`fa-solid fa-chevron-down ec-event-chev${isOpen ? ' open' : ''}`} aria-hidden="true" />
                          </button>
                          <div className={`ec-event-collapse${isOpen ? ' open' : ''}`}>
                            <div className="ec-event-collapse-inner">
                              <div className="ec-event-details">
                                {ev.description && <p className="ec-event-desc">{ev.description}</p>}
                                {ev.type === 'macro' && (details.forecast || details.previous || details.actual) && (
                                  <div className="ec-unlock-grid">
                                    {details.country && <div><span>Economy</span><strong>{details.country}{details.currency ? ` · ${details.currency}` : ''}</strong></div>}
                                    <div><span>Forecast</span><strong>{details.forecast || '—'}</strong></div>
                                    <div><span>Previous</span><strong>{details.previous || '—'}</strong></div>
                                    {details.actual && details.actual !== '—' && <div><span>Actual</span><strong>{details.actual}</strong></div>}
                                  </div>
                                )}
                                {ev.type === 'token_unlock' && (details.project || details.unlockAmount || details.percentOfCirculating || exchanges) && (
                                  <div className="ec-unlock-grid">
                                    {details.project && <div><span>Project</span><strong>{details.project}</strong></div>}
                                    {details.unlockAmount && <div><span>Unlock amount</span><strong>{details.unlockAmount}</strong></div>}
                                    {details.percentOfCirculating != null && <div><span>% of circulating</span><strong>{details.percentOfCirculating}%</strong></div>}
                                    {exchanges && <div className="wide"><span>Listed on</span><strong>{exchanges}</strong></div>}
                                  </div>
                                )}
                                {ev.volatilityNote && (
                                  <div className="ec-vol-note">
                                    <i className="fa-solid fa-chart-line" />
                                    <span><b>Historical volatility:</b> {ev.volatilityNote}</span>
                                  </div>
                                )}
                                <div className="ec-event-foot">
                                  <span><i className="fa-regular fa-clock" /> {new Date(ev.startsAt).toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'short' })} ({timezone})</span>
                                  {ev.sourceUrl && (
                                    <a href={ev.sourceUrl} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
                                      <i className="fa-solid fa-arrow-up-right-from-square" /> Source
                                    </a>
                                  )}
                                </div>
                              </div>
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>

        {/* Right rail: alert subscription + legend + data note */}
        <aside className="ec-side">
          <section className="card ec-side-card">
            <div className="ec-side-title">
              <span><i className="fa-solid fa-bell" /> Event Alerts</span>
              <span className={`ec-alert-state ${alertsOn ? 'on' : ''}`}>{alertsOn ? 'On' : 'Off'}</span>
            </div>
            <p className="ec-side-copy">
              Get notified for high-impact calendar events — sent through your connected Discord / Telegram.
            </p>
            <label className="ec-toggle-row">
              <span>
                <strong>Alert me before events</strong>
                <small>Uses your existing Discord / Telegram setup</small>
              </span>
              <span className="ec-switch">
                <input
                  type="checkbox"
                  checked={alertsOn}
                  disabled={!alertSettings || alertSaving}
                  onChange={(e) => saveAlertSettings({ enabled: e.target.checked })}
                />
                <i />
              </span>
            </label>
            <label className="ec-select-row">
              <span>Alert window</span>
              <select
                value={alertSettings?.windowHours || 24}
                disabled={!alertSettings || alertSaving}
                onChange={(e) => saveAlertSettings({ windowHours: Number(e.target.value) })}
              >
                {[1, 4, 6, 12, 24].map((h) => <option key={h} value={h}>{h} hour{h === 1 ? '' : 's'} before</option>)}
              </select>
            </label>
            <div className="ec-channel-status">
              <span className={alertSettings?.discordConfigured ? 'ok' : 'off'}>
                <i className={`fa-brands fa-discord`} /> Discord {alertSettings?.discordConfigured ? 'connected' : 'not connected'}
              </span>
              <span className={alertSettings?.telegramConfigured ? 'ok' : 'off'}>
                <i className={`fa-brands fa-telegram`} /> Telegram {alertSettings?.telegramConfigured ? 'connected' : 'not connected'}
              </span>
            </div>
            {alertsOn && !channelsReady && (
              <div className="ec-alert-hint">
                <i className="fa-solid fa-circle-info" /> Connect Discord or Telegram in Settings to receive alerts.
              </div>
            )}
            {alertMsg && <div className={`ec-alert-msg ${alertMsg.ok ? 'ok' : 'err'}`}>{alertMsg.text}</div>}
            <Link to="/settings" className="ec-side-link">
              Manage alert channels <i className="fa-solid fa-chevron-right" />
            </Link>
          </section>

          <section className="card ec-side-card">
            <div className="ec-side-title"><span><i className="fa-solid fa-circle-half-stroke" /> Impact &amp; Types</span></div>
            <div className="ec-legend">
              <span><i className="ec-impact-dot impact-high" /> High — red alert risk</span>
              <span><i className="ec-impact-dot impact-medium" /> Medium — elevated volatility</span>
              <span><i className="ec-impact-dot impact-low" /> Low — informational</span>
            </div>
          </section>
        </aside>
      </div>
        </>
      )}
    </div>
  );
}
