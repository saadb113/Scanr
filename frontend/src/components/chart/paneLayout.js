// Oscillator pane layout helpers (pure, DOM-free).
//
// Pane heights are persisted per indicator id as a FRACTION of the chart
// height (not px), so a user-dragged height survives reloads and chart
// resizes. balancePanes() in ScanrChart applies these shares; a pointer-up
// capture after a separator drag writes them back into prefs.

import { paneAllocation } from './overlayPosition.js';

export const PANE_MIN_SHARE = 0.05;
export const PANE_MAX_SHARE = 0.6;
// Price pane never starves below this share, however tall panes are dragged.
export const MAIN_MIN_SHARE = 0.35;

const ID_RE = /^[a-zA-Z0-9_:.-]{1,60}$/;

// { indicatorId: share } sanitized for local + server prefs round-trip.
export function normalizePaneHeights(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, v] of Object.entries(raw).slice(0, 40)) {
    const share = Number(v);
    if (!ID_RE.test(id) || !Number.isFinite(share)) continue;
    out[id] = Math.round(Math.max(PANE_MIN_SHARE, Math.min(PANE_MAX_SHARE, share)) * 10000) / 10000;
  }
  return out;
}

// Shares for the main pane + each oscillator pane (ids in pane order).
// Saved shares win; unsaved panes get the default allocation share. If the
// saved shares would starve the price pane they scale down proportionally.
export function paneShares(ids, saved = {}, { collapsed = false } = {}) {
  const list = Array.isArray(ids) ? ids.filter(Boolean) : [];
  if (!list.length) return { mainShare: 1, shares: [] };
  if (collapsed) {
    const alloc = paneAllocation(list.length, { collapsed: true });
    return { mainShare: alloc.mainShare, shares: list.map(() => alloc.eachShare) };
  }
  const fallback = paneAllocation(list.length, {}).eachShare;
  let shares = list.map((id) => {
    const s = Number(saved?.[id]);
    return Number.isFinite(s) && s > 0
      ? Math.max(PANE_MIN_SHARE, Math.min(PANE_MAX_SHARE, s))
      : fallback;
  });
  const total = shares.reduce((a, b) => a + b, 0);
  const maxTotal = 1 - MAIN_MIN_SHARE;
  if (total > maxTotal) shares = shares.map((s) => (s * maxTotal) / total);
  return { mainShare: 1 - shares.reduce((a, b) => a + b, 0), shares };
}

// Capture user-dragged pane heights (px, keyed by indicator id) as shares
// of the total chart height. Merges over previously saved heights so panes
// not currently mounted keep their saved height.
export function capturePaneHeights(pxById, chartHeight, prevSaved = {}) {
  const next = normalizePaneHeights(prevSaved);
  const total = Number(chartHeight);
  if (!Number.isFinite(total) || total <= 0 || !pxById) return next;
  for (const [id, px] of Object.entries(pxById)) {
    const h = Number(px);
    if (!ID_RE.test(id) || !Number.isFinite(h) || h <= 0) continue;
    next[id] = Math.round(Math.max(PANE_MIN_SHARE, Math.min(PANE_MAX_SHARE, h / total)) * 10000) / 10000;
  }
  return next;
}

// Top offset (px) of each pane given pane heights in order; separators are
// 1px. Used to position in-pane labels and the crosshair level label:
// lightweight-charts reports crosshair point.y RELATIVE TO THE HOVERED
// PANE, so stage coordinates are paneTop + point.y.
export function paneTops(heights, separator = 1) {
  const tops = [];
  let top = 0;
  for (const h of heights || []) {
    tops.push(top);
    top += (Number(h) || 0) + separator;
  }
  return tops;
}
