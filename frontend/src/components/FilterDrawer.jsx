import { useEffect } from 'react';

export default function FilterDrawer({ open, onClose, title = 'Filters', subtitle = '', children }) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="ec-drawer-root">
      <button
        type="button"
        className="ec-drawer-backdrop"
        aria-label="Close filters"
        tabIndex={-1}
        onClick={onClose}
      />
      <aside className="ec-drawer" role="dialog" aria-modal="true" aria-label={title}>
        <div className="ec-drawer-head">
          <div className="ec-drawer-heading">
            <span className="ec-drawer-title"><i className="fa-solid fa-sliders" /> {title}</span>
            {subtitle && <span className="ec-drawer-sub">{subtitle}</span>}
          </div>
          <button type="button" className="ec-drawer-close" onClick={onClose} aria-label="Close filters">
            <i className="fa-solid fa-xmark" />
          </button>
        </div>
        <div className="ec-drawer-body">{children}</div>
      </aside>
    </div>
  );
}
