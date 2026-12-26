import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import { NOTIFICATION_TYPES, NOTIFICATION_TYPE_MAP, timeAgo, fullTime } from '../utils/notificationTypes';
import './Notifications.css';

const PAGE_SIZE = 15;

export default function Notifications() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const prefsRef = useRef(null);
  const loadSeqRef = useRef(0);

  const [type, setType] = useState('all');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [tick, setTick] = useState(0);
  const [data, setData] = useState({ notifications: [], total: 0, page: 1, pages: 1, unread: 0, counts: {} });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [acting, setActing] = useState('');

  const [prefs, setPrefs] = useState(null);
  const [prefBusy, setPrefBusy] = useState('');
  const [prefError, setPrefError] = useState('');

  const reload = useCallback(() => setTick((t) => t + 1), []);
  const notifyChanged = () => {
    try { window.dispatchEvent(new Event('scanr-notifications-changed')); } catch { /* ignore */ }
  };

  useEffect(() => {
    let cancelled = false;
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError('');
    const qs = new URLSearchParams();
    qs.set('page', String(page));
    qs.set('limit', String(PAGE_SIZE));
    if (type !== 'all') qs.set('type', type);
    if (unreadOnly) qs.set('unread', '1');
    api.get(`/api/notifications?${qs.toString()}`)
      .then((d) => {
        // Ignore a stale response when a newer reload/filter has started since.
        if (cancelled || seq !== loadSeqRef.current) return;
        setData({
          notifications: Array.isArray(d?.notifications) ? d.notifications : [],
          total: d?.total || 0,
          page: d?.page || 1,
          pages: d?.pages || 1,
          unread: d?.unread || 0,
          counts: d?.counts || {},
        });
      })
      .catch((e) => { if (!cancelled && seq === loadSeqRef.current) setError(e.message || 'Could not load notifications.'); })
      .finally(() => { if (!cancelled && seq === loadSeqRef.current) setLoading(false); });
    return () => { cancelled = true; };
  }, [type, unreadOnly, page, tick]);

  useEffect(() => {
    let cancelled = false;
    api.get('/api/notifications/preferences')
      .then((d) => { if (!cancelled && d?.preferences) setPrefs(d.preferences); })
      .catch((e) => { if (!cancelled) setPrefError(e.message || 'Could not load preferences.'); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (searchParams.get('prefs') && prefs && prefsRef.current) {
      const t = setTimeout(() => prefsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 120);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [searchParams, prefs]);

  function pickType(next) {
    setType(next);
    setPage(1);
  }

  function toggleUnread() {
    setUnreadOnly((v) => !v);
    setPage(1);
  }

  async function markAllRead() {
    if (acting) return;
    setActing('read-all');
    try {
      const d = await api.post('/api/notifications/read-all', type === 'all' ? {} : { type });
      setData((prev) => ({
        ...prev,
        unread: typeof d?.unread === 'number' ? d.unread : 0,
        notifications: prev.notifications.map((it) => (it.readAt || (type !== 'all' && it.type !== type) ? it : { ...it, readAt: new Date().toISOString() })),
      }));
      notifyChanged();
      reload();
    } catch (e) {
      setError(e.message || 'Could not mark notifications read.');
    } finally { setActing(''); }
  }

  async function clearRead() {
    if (acting) return;
    setActing('clear-read');
    try {
      await api.del('/api/notifications/read');
      setPage(1);
      notifyChanged();
      reload();
    } catch (e) {
      setError(e.message || 'Could not clear read notifications.');
    } finally { setActing(''); }
  }

  function openItem(item) {
    if (!item) return;
    if (!item.readAt) {
      setData((prev) => {
        const counts = { ...prev.counts };
        if (counts[item.type]) counts[item.type] = { ...counts[item.type], unread: Math.max(0, (counts[item.type].unread || 0) - 1) };
        return {
          ...prev,
          unread: Math.max(0, prev.unread - 1),
          counts,
          notifications: prev.notifications.map((it) => (it._id === item._id ? { ...it, readAt: new Date().toISOString() } : it)),
        };
      });
      api.post(`/api/notifications/${item._id}/read`).catch(() => {});
      notifyChanged();
    }
    if (item.link) navigate(item.link);
    else if (item.data?.url && /^https?:\/\//i.test(String(item.data.url))) window.open(item.data.url, '_blank', 'noopener,noreferrer');
  }

  async function deleteItem(item) {
    setData((prev) => ({
      ...prev,
      total: Math.max(0, prev.total - 1),
      unread: item.readAt ? prev.unread : Math.max(0, prev.unread - 1),
      notifications: prev.notifications.filter((it) => it._id !== item._id),
    }));
    try {
      await api.del(`/api/notifications/${item._id}`);
      notifyChanged();
      reload();
    } catch (e) {
      setError(e.message || 'Could not delete the notification.');
      reload();
    }
  }

  async function togglePref(key, next) {
    setPrefError('');
    const before = prefs;
    setPrefs((p) => ({ ...p, [key]: next }));
    setPrefBusy(key);
    try {
      const d = await api.put('/api/notifications/preferences', { [key]: next });
      if (d?.preferences) setPrefs(d.preferences);
    } catch (e) {
      setPrefs(before);
      setPrefError(e.message || 'Could not save the preference.');
    } finally { setPrefBusy(''); }
  }

  const counts = data.counts || {};
  const totalUnread = data.unread || 0;
  const unreadFor = (key) => (key === 'all' ? totalUnread : (counts[key]?.unread || 0));

  return (
    <div className="page-shell ntf-page">
      <div className="page-head ntf-head">
        <div>
          <div className="eyebrow"><i className="fa-solid fa-bell" aria-hidden="true" /> Inbox</div>
          <h1 className="page-title">Your <em>notifications.</em></h1>
          <p className="ntf-sub">Trades, price alerts, news, announcements and economic events — all in one place.</p>
        </div>
        <div className="ntf-head-actions">
          <button type="button" className="ntf-btn" onClick={markAllRead} disabled={!!acting || totalUnread === 0}>
            <i className="fa-solid fa-check-double" aria-hidden="true" /> {acting === 'read-all' ? 'Marking…' : 'Mark all read'}
          </button>
          <button type="button" className="ntf-btn ghost" onClick={clearRead} disabled={!!acting}>
            <i className="fa-solid fa-broom" aria-hidden="true" /> {acting === 'clear-read' ? 'Clearing…' : 'Clear read'}
          </button>
        </div>
      </div>

      <div className="ntf-layout">
        <section className="ntf-main" aria-label="Notification list">
          <div className="ntf-chips" role="group" aria-label="Filter notifications by type">
            <button
              type="button"
              className={`ntf-chip${type === 'all' ? ' active' : ''}`}
              aria-pressed={type === 'all'}
              onClick={() => pickType('all')}
            >
              All
              {totalUnread > 0 && <em>{totalUnread > 99 ? '99+' : totalUnread}</em>}
            </button>
            {NOTIFICATION_TYPES.map((t) => (
              <button
                key={t.key}
                type="button"
                className={`ntf-chip${type === t.key ? ' active' : ''}`}
                aria-pressed={type === t.key}
                onClick={() => pickType(t.key)}
              >
                <i className={`fa-solid ${t.icon}`} aria-hidden="true" />
                {t.label}
                {unreadFor(t.key) > 0 && <em>{unreadFor(t.key) > 99 ? '99+' : unreadFor(t.key)}</em>}
              </button>
            ))}
          </div>

          <div className="ntf-toolbar">
            <span className="ntf-count">
              {loading ? 'Loading…' : `${data.total} notification${data.total === 1 ? '' : 's'}${type !== 'all' ? ` in ${NOTIFICATION_TYPE_MAP[type]?.label || type}` : ''}${unreadOnly ? ' · unread only' : ''}`}
            </span>
            <button
              type="button"
              className={`ntf-unread-toggle${unreadOnly ? ' active' : ''}`}
              aria-pressed={unreadOnly}
              onClick={toggleUnread}
            >
              <i className={`fa-${unreadOnly ? 'solid' : 'regular'} fa-circle-dot`} aria-hidden="true" /> Unread only
            </button>
          </div>

          {loading ? (
            <div className="ntf-card ntf-state" role="status"><i className="fa-solid fa-circle-notch fa-spin" aria-hidden="true" /> Loading notifications…</div>
          ) : error ? (
            <div className="ntf-card ntf-state err" role="alert">
              <i className="fa-solid fa-triangle-exclamation" aria-hidden="true" />
              <span>{error}</span>
              <button type="button" className="ntf-btn" onClick={reload}>Try again</button>
            </div>
          ) : data.notifications.length === 0 ? (
            <div className="ntf-card ntf-state">
              <i className="fa-regular fa-bell" aria-hidden="true" />
              <strong>{unreadOnly ? 'No unread notifications' : type === 'all' ? 'No notifications yet' : `No ${NOTIFICATION_TYPE_MAP[type]?.label?.toLowerCase() || ''} notifications`}</strong>
              <span>{unreadOnly ? 'You’re all caught up. Turn off “Unread only” to see everything.' : 'New alerts, trades, news and announcements will appear here.'}</span>
            </div>
          ) : (
            <div className="ntf-list">
              {data.notifications.map((item) => {
                const meta = NOTIFICATION_TYPE_MAP[item.type] || { label: 'Notification', icon: 'fa-circle-info' };
                const unread = !item.readAt;
                return (
                  <article key={item._id} className={`ntf-item${unread ? ' unread' : ''}`}>
                    <button
                      type="button"
                      className="ntf-item-main"
                      onClick={() => openItem(item)}
                      aria-label={`${unread ? 'Unread: ' : ''}${item.title}${item.link ? ' (open)' : ''}`}
                    >
                      <span className={`ntf-item-ic nt-${item.type}`} aria-hidden="true"><i className={`fa-solid ${meta.icon}`} /></span>
                      <span className="ntf-item-txt">
                        <strong>{item.title}</strong>
                        {item.body && <p>{item.body}</p>}
                        <span className="ntf-item-meta">
                          <em>{meta.label}</em>
                          <span aria-hidden="true">·</span>
                          <time dateTime={item.createdAt || undefined} title={fullTime(item.createdAt)}>{timeAgo(item.createdAt)}</time>
                          {item.link && <><span aria-hidden="true">·</span><span className="ntf-open-hint">Open</span></>}
                        </span>
                      </span>
                      {unread && <span className="ntf-dot" aria-hidden="true" />}
                    </button>
                    <button
                      type="button"
                      className="ntf-item-del"
                      aria-label={`Delete notification: ${item.title}`}
                      title="Delete"
                      onClick={() => deleteItem(item)}
                    >
                      <i className="fa-solid fa-trash-can" aria-hidden="true" />
                    </button>
                  </article>
                );
              })}
            </div>
          )}

          {!loading && !error && data.pages > 1 && (
            <div className="ntf-pager">
              <button type="button" className="ntf-btn ghost" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                <i className="fa-solid fa-chevron-left" aria-hidden="true" /> Previous
              </button>
              <span>Page {data.page} of {data.pages}</span>
              <button type="button" className="ntf-btn ghost" disabled={page >= data.pages} onClick={() => setPage((p) => Math.min(data.pages, p + 1))}>
                Next <i className="fa-solid fa-chevron-right" aria-hidden="true" />
              </button>
            </div>
          )}
        </section>

        <aside className="ntf-prefs" id="ntf-prefs" ref={prefsRef} aria-label="Notification preferences">
          <div className="ntf-card ntf-pref-card">
            <div className="ntf-pref-head">
              <span className="ntf-pref-eyebrow"><i className="fa-solid fa-sliders" aria-hidden="true" /> Preferences</span>
              <h2>Which notifications do you want?</h2>
              <p>Choose the types you want to receive. Changes save instantly.</p>
            </div>
            {prefError && <div className="ntf-inline-err" role="alert"><i className="fa-solid fa-triangle-exclamation" aria-hidden="true" /> {prefError}</div>}
            {!prefs ? (
              <div className="ntf-pref-loading"><i className="fa-solid fa-circle-notch fa-spin" aria-hidden="true" /> Loading preferences…</div>
            ) : (
              <div className="ntf-pref-list">
                {NOTIFICATION_TYPES.map((t) => {
                  const on = prefs[t.key] !== false;
                  return (
                    <label key={t.key} className="ntf-pref-row">
                      <span className={`ntf-pref-ic nt-${t.key}`} aria-hidden="true"><i className={`fa-solid ${t.icon}`} /></span>
                      <span className="ntf-pref-txt">
                        <strong>{t.label}</strong>
                        <small>{t.description}</small>
                      </span>
                      <span className="ntf-switch-wrap">
                        <input
                          type="checkbox"
                          role="switch"
                          checked={on}
                          disabled={prefBusy === t.key}
                          onChange={(e) => togglePref(t.key, e.target.checked)}
                          aria-label={`Receive ${t.label} notifications`}
                        />
                        <span className="ntf-switch" aria-hidden="true" />
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
            <p className="ntf-pref-note">Turning a type off stops new notifications of that type. Notifications you already received stay in your list.</p>
          </div>
        </aside>
      </div>
    </div>
  );
}
