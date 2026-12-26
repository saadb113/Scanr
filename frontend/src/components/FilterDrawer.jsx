import { useEffect, useRef } from 'react';
import useFocusTrap from '../utils/useFocusTrap';

export default function FilterDrawer({ open, onClose, title = 'Filters', subtitle = '', children }) {
  const drawerRef = useRef(null);
  // Tab / Shift+Tab stay inside the drawer; closing returns focus to whatever
  // opened it (the Filters button) when that trigger is still on the page.
  useFocusTrap(drawerRef, Boolean(open));

  useEffect(() => {
    if (!open) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return undefined;
    // Move focus into the drawer once, when it opens, so keyboard and
    // screen-reader users land on its close button instead of staying on the
    // page behind the backdrop.
    const id = window.setTimeout(() => {
      const root = drawerRef.current;
      if (!root) return;
      if (root.contains(document.activeElement) && document.activeElement !== document.body) return;
      const target = root.querySelector('.ec-drawer-close') || root;
      target.focus?.();
    }, 0);
    return () => window.clearTimeout(id);
  }, [open]);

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
      <aside className="ec-drawer" ref={drawerRef} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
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
