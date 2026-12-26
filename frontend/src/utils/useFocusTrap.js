import { useEffect, useRef } from 'react';

const FOCUSABLE = [
  'a[href]', 'area[href]', 'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])', 'select:not([disabled])',
  'textarea:not([disabled])', '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
].join(',');

const TRIGGER_SELECTOR = 'button, [role="button"], a[href], input, select, textarea, [tabindex]';

function focusableIn(root) {
  if (!root) return [];
  return [...root.querySelectorAll(FOCUSABLE)].filter((el) => (
    el.getAttribute('aria-hidden') !== 'true'
    && el.getClientRects().length > 0
    && getComputedStyle(el).visibility !== 'hidden'
  ));
}

/**
 * Keeps Tab / Shift+Tab inside `containerRef` while `active` is true, and gives
 * focus back to whatever opened the dialog once it closes (only if that trigger
 * still exists and nothing else — such as a newer dialog — has taken focus).
 *
 * The opener is remembered while the trap is idle, two ways:
 *  - capture-phase `click`: recorded synchronously before the button's own
 *    handler opens the dialog (a programmatic focus()+click() in one task can
 *    otherwise open the dialog before the queued focusin event is delivered);
 *  - `focusin`: covers keyboard activation (Tab to a button, then Enter), where
 *    nothing is clicked before the dialog opens.
 * Callers remain responsible for choosing the dialog's initial focus.
 */
export default function useFocusTrap(containerRef, active) {
  const openerRef = useRef(null);

  useEffect(() => {
    if (active) return undefined;
    const remember = (target) => {
      if (!(target instanceof HTMLElement)) return;
      const root = containerRef.current;
      if (root && root.contains(target)) return;
      // Focus/click target inside another dialog is still a valid opener when
      // this trap belongs to a dialog nested on top of it (ConfirmDialog over
      // a detail view), so only this trap's own root is excluded.
      openerRef.current = target;
    };
    const onFocusIn = (event) => remember(event.target);
    const onClick = (event) => {
      const target = event.target instanceof Element ? event.target.closest(TRIGGER_SELECTOR) : null;
      if (target) remember(target);
    };
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('click', onClick, true);
    return () => {
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('click', onClick, true);
    };
  }, [active, containerRef]);

  useEffect(() => {
    if (!active) return undefined;
    const root = containerRef.current;
    if (!root) return undefined;
    const opener = openerRef.current;

    const onKeyDown = (event) => {
      if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;
      const current = document.activeElement;
      // A dialog opened on top of this one (for example a delete confirmation)
      // owns the keyboard as long as focus is inside it — leave Tab alone.
      if (current && !root.contains(current) && current.closest?.('[role="dialog"]')) return;
      const items = focusableIn(root);
      if (!items.length) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const inside = root.contains(current);
      if (event.shiftKey) {
        if (!inside || current === first) {
          event.preventDefault();
          last.focus();
        }
      } else if (!inside || current === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      // Wait for the closing render to commit before deciding where focus goes.
      window.setTimeout(() => {
        if (!opener || !opener.isConnected || opener.hasAttribute('disabled')) return;
        const now = document.activeElement;
        if (now && now !== document.body && now !== opener && now.isConnected && now.getClientRects().length > 0) {
          // Focus is visibly held somewhere else (for example a dialog that
          // opened straight after this one closed) — leave it alone.
          return;
        }
        opener.focus?.();
      }, 0);
    };
  }, [active, containerRef]);
}
