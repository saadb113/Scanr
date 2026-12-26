import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import useFocusTrap from '../utils/useFocusTrap';
import './ConfirmDialog.css';

// One styled confirm/notice dialog for the whole app. Native window.confirm
// and window.alert freeze the page and look nothing like the product, so
// every destructive action goes through this instead.
const ConfirmContext = createContext(null);

export function useConfirm() {
  const ctx = useContext(ConfirmContext);
  if (!ctx) throw new Error('useConfirm must be used inside ConfirmProvider');
  return ctx;
}

export function ConfirmProvider({ children }) {
  const [dialog, setDialog] = useState(null);
  const resolver = useRef(null);
  const confirmButtonRef = useRef(null);
  const cardRef = useRef(null);
  // Tab / Shift+Tab stay inside the confirm card; focus returns to the control
  // that opened it when the dialog closes (unless that control is gone).
  useFocusTrap(cardRef, Boolean(dialog));

  useEffect(() => {
    if (!dialog) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); close(false); }
      if (event.key === 'Enter') { event.preventDefault(); close(true); }
    };
    document.addEventListener('keydown', onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const id = setTimeout(() => confirmButtonRef.current?.focus(), 40);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
      clearTimeout(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dialog]);

  const close = useCallback((result) => {
    resolver.current?.(result);
    resolver.current = null;
    setDialog(null);
  }, []);

  const open = useCallback((options) => new Promise((resolve) => {
    resolver.current?.(false);
    resolver.current = resolve;
    const opts = typeof options === 'string' ? { message: options } : (options || {});
    setDialog({
      title: 'Are you sure?',
      message: '',
      confirmLabel: 'Confirm',
      cancelLabel: 'Cancel',
      tone: 'default',
      alertOnly: false,
      ...opts,
    });
  }), []);

  const confirm = useCallback((options) => open(options), [open]);
  const alert = useCallback((options) => open({
    confirmLabel: 'OK',
    cancelLabel: null,
    tone: 'default',
    ...(typeof options === 'string' ? { message: options } : options),
    alertOnly: true,
  }), [open]);

  const value = { confirm, alert };

  return (
    <ConfirmContext.Provider value={value}>
      {children}
      {dialog && (
        <div className={`cfd-overlay${dialog.alertOnly ? ' alert-only' : ''}`} onMouseDown={(event) => { if (event.target === event.currentTarget) close(false); }}>
          <div className="cfd-card" ref={cardRef} role="dialog" aria-modal="true" aria-labelledby="cfd-title">
            <div className={`cfd-icon ${dialog.tone}`}>
              <i className={`fa-solid ${dialog.tone === 'danger' ? 'fa-triangle-exclamation' : dialog.alertOnly ? 'fa-circle-info' : 'fa-circle-question'}`} aria-hidden="true" />
            </div>
            <div className="cfd-body">
              <h2 id="cfd-title">{dialog.title}</h2>
              {dialog.message && <p>{dialog.message}</p>}
            </div>
            <div className="cfd-actions">
              {!dialog.alertOnly && (
                <button type="button" className="cfd-btn ghost" onClick={() => close(false)}>{dialog.cancelLabel}</button>
              )}
              <button
                ref={confirmButtonRef}
                type="button"
                className={`cfd-btn ${dialog.tone === 'danger' ? 'danger' : 'primary'}`}
                onClick={() => close(true)}
              >
                {dialog.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </ConfirmContext.Provider>
  );
}
