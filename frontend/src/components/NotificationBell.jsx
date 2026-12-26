import { useCallback, useEffect, useRef, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { NOTIFICATION_TYPE_MAP, timeAgo } from '../utils/notificationTypes';
import './NotificationBell.css';

export default function NotificationBell() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const wrapRef = useRef(null);

  const loadSummary = useCallback(async () => {
    try {
      const d = await api.get('/api/notifications/summary');
      if (typeof d?.unread === 'number') setUnread(d.unread);
    } catch { /* silent — the badge just stays as it was */ }
  }, []);

  const loadRecent = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const d = await api.get('/api/notifications?limit=8&page=1');
      setItems(Array.isArray(d?.notifications) ? d.notifications : []);
      if (typeof d?.unread === 'number') setUnread(d.unread);
    } catch (e) {
      setError(e.message || 'Could not load notifications.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSummary();
    const timer = setInterval(() => { if (!document.hidden) loadSummary(); }, 25000);
    const onFocus = () => loadSummary();
    const onChanged = () => loadSummary();
    window.addEventListener('focus', onFocus);
    window.addEventListener('scanr-notifications-changed', onChanged);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('scanr-notifications-changed', onChanged);
    };
  }, [loadSummary]);

  useEffect(() => {
    if (open) loadRecent();
  }, [open, loadRecent]);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  async function markAllRead() {
    if (busy || unread <= 0) return;
    setBusy(true);
    try {
      const d = await api.post('/api/notifications/read-all', {});
      setUnread(typeof d?.unread === 'number' ? d.unread : 0);
      setItems((list) => list.map((it) => (it.readAt ? it : { ...it, readAt: new Date().toISOString() })));
    } catch { /* keep state */ } finally { setBusy(false); }
  }

  function openItem(item) {
    if (!item) return;
    if (!item.readAt) {
      setItems((list) => list.map((it) => (it._id === item._id ? { ...it, readAt: new Date().toISOString() } : it)));
      setUnread((u) => Math.max(0, u - 1));
      api.post(`/api/notifications/${item._id}/read`).catch(() => {});
    }
    if (item.link) {
      setOpen(false);
      navigate(item.link);
    } else if (item.data?.url && /^https?:\/\//i.test(String(item.data.url))) {
      setOpen(false);
      window.open(item.data.url, '_blank', 'noopener,noreferrer');
    }
  }

  return (
    <div className="v5-bell" ref={wrapRef}>
      <button
        type="button"
        className="v5-icon-btn v5-bell-btn"
        aria-label={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Notifications"
        onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}
      >
        <i className="fa-solid fa-bell" aria-hidden="true" />
        {unread > 0 && <span className="v5-bell-badge" aria-hidden="true">{unread > 99 ? '99+' : unread}</span>}
      </button>

      {open && (
        <div className="v5-bell-panel" role="dialog" aria-label="Notifications">
          <div className="v5-bell-head">
            <strong>Notifications</strong>
            {unread > 0 && (
              <button type="button" className="v5-bell-markall" onClick={markAllRead} disabled={busy}>
                {busy ? 'Marking…' : 'Mark all read'}
              </button>
            )}
          </div>

          <div className="v5-bell-list">
            {loading ? (
              <div className="v5-bell-state"><i className="fa-solid fa-circle-notch fa-spin" aria-hidden="true" /> Loading…</div>
            ) : error ? (
              <div className="v5-bell-state err">
                <span>{error}</span>
                <button type="button" className="v5-bell-retry" onClick={loadRecent}>Try again</button>
              </div>
            ) : items.length === 0 ? (
              <div className="v5-bell-state">
                <i className="fa-regular fa-bell" aria-hidden="true" />
                <span>You're all caught up. New alerts will show up here.</span>
              </div>
            ) : items.map((item) => {
              const meta = NOTIFICATION_TYPE_MAP[item.type] || { label: 'Notification', icon: 'fa-circle-info' };
              return (
                <button
                  key={item._id}
                  type="button"
                  className={`v5-bell-item${item.readAt ? '' : ' unread'}`}
                  onClick={() => openItem(item)}
                >
                  <span className={`v5-bell-ic nt-${item.type}`} aria-hidden="true"><i className={`fa-solid ${meta.icon}`} /></span>
                  <span className="v5-bell-txt">
                    <strong>{item.title}</strong>
                    {item.body && <small>{item.body}</small>}
                    <em>{meta.label} · {timeAgo(item.createdAt)}</em>
                  </span>
                  {!item.readAt && <span className="v5-bell-dot" aria-label="Unread" />}
                </button>
              );
            })}
          </div>

          <div className="v5-bell-foot">
            <NavLink to="/notifications" onClick={() => setOpen(false)}>View all notifications</NavLink>
            <NavLink to="/notifications?prefs=1" onClick={() => setOpen(false)}>Preferences</NavLink>
          </div>
        </div>
      )}
    </div>
  );
}
