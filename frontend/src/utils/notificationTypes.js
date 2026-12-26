// Shared metadata for the in-app notification centre.

export const NOTIFICATION_TYPES = [
  { key: 'trade', label: 'Trades', icon: 'fa-arrow-right-arrow-left', description: 'Bot entries and exits, plus terminal order fills.' },
  { key: 'price_alert', label: 'Price alerts', icon: 'fa-bell', description: 'When a coin or pair reaches a price target you set.' },
  { key: 'news', label: 'Market news', icon: 'fa-newspaper', description: 'Fresh headlines from the Scanr news feed.' },
  { key: 'announcement', label: 'Announcements', icon: 'fa-bullhorn', description: 'Product updates and messages from the Scanr team.' },
  { key: 'calendar', label: 'Economic events', icon: 'fa-calendar-days', description: 'High-impact events from your calendar alert subscription.' },
];

export const NOTIFICATION_TYPE_MAP = Object.fromEntries(NOTIFICATION_TYPES.map((t) => [t.key, t]));

export function notificationType(type) {
  return NOTIFICATION_TYPE_MAP[type] || { key: type || 'other', label: 'Notification', icon: 'fa-circle-info', description: '' };
}

export function timeAgo(value) {
  if (!value) return '';
  const t = new Date(value).getTime();
  if (!Number.isFinite(t)) return '';
  const diff = Math.max(0, Date.now() - t);
  const m = Math.floor(diff / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d ago`;
  return new Date(t).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
}

export function fullTime(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}
