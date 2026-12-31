// Oscillator pane layout helpers (pure, DOM-free).
//
// Pane heights are persisted per indicator id as a FRACTION of the total
// PANE height (main + oscillators, excluding separators and the time
// axis), so a user-dragged height survives reloads and chart resizes.
// balancePanes() in ScanrChart applies these shares as stretch factors
// ONLY: LW distributes the pane area by stretch, whereas pane.setHeight()
// steals the difference from the other panes — calling it per pane (with
// the full chart height, time axis included) distorted every height and
// made reload restore / drag capture non-deterministic. A pointer-up
// capture after a separator drag writes the shares back into prefs.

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

// Stretch factors for [main, ...oscillators] from saved shares. LW
// distributes (chartHeight - separators - timeAxis) by stretch, so these
// reproduce the saved shares exactly at any chart size.
export function paneStretchFactors(ids, saved = {}, opts = {}) {
  const { mainShare, shares } = paneShares(ids, saved, opts);
  return [mainShare, ...shares].map((s) => Math.max(1, Math.round(s * 1000)));
}

// Deterministic pane heights (px) the stretch factors produce for a given
// total pane height: heights sum to the total, main keeps its share.
export function heightsFromShares(ids, saved, totalPaneHeight, opts = {}) {
  const total = Number(totalPaneHeight);
  if (!Number.isFinite(total) || total <= 0) return [];
  const { mainShare, shares } = paneShares(ids, saved, opts);
  const heights = [mainShare, ...shares].map((s) => Math.round(s * total));
  heights[heights.length - 1] += total - heights.reduce((a, b) => a + b, 0);
  return heights;
}

// Capture user-dragged pane heights (px, keyed by indicator id) as shares
// of the total PANE height (sum of all pane heights — not the chart
// height, which also contains separators + time axis and would shrink
// every share on each save/reload cycle). Merges over previously saved
// heights so panes not currently mounted keep their saved height.
export function capturePaneHeights(pxById, totalPaneHeight, prevSaved = {}) {
  const next = normalizePaneHeights(prevSaved);
  const total = Number(totalPaneHeight);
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

// Which separator (pane index >= 1, i.e. the boundary above that pane) a
// stage-relative Y is grabbing, or null. Used to tell a real separator
// drag apart from drawing/chart drags (only separator drags may capture
// pane heights or block rebalancing).
export function separatorIndexAtY(y, tops, tolerance = 8) {
  const yy = Number(y);
  if (!Number.isFinite(yy) || !Array.isArray(tops)) return null;
  for (let i = 1; i < tops.length; i += 1) {
    if (Math.abs(yy - tops[i]) <= tolerance) return i;
  }
  return null;
}

// A/L price-scale controls anchor (Altrady/TradingView): bottom-right of
// the PRICE pane, inside the price-axis gutter, above any oscillator
// panes — never at the stage bottom (which is inside the lowest
// oscillator). Returns null until the price pane has been measured, so
// the controls stay hidden rather than flashing over an oscillator
// during load / pane changes. `top` is the price pane's bottom edge
// minus a 2px inset; the element is translateY(-100%) so it sits fully
// inside the price pane at any button height (22px desktop, 40px touch).
export function scaleControlsAnchor(paneBoxes, axisWidth) {
  const box = Array.isArray(paneBoxes) ? paneBoxes[0] : null;
  const top = Number(box?.top);
  const height = Number(box?.height);
  if (!Number.isFinite(top) || !Number.isFinite(height) || height < 40) return null;
  // Flush with the right edge of the axis gutter (Altrady exact): the
  // ~50px pair sits inside the gutter whenever it is >=52px wide.
  void axisWidth;
  return { top: Math.round(top + height - 2), right: 2 };
}

// Sanity-check DOM-measured pane boxes against LW's own pane heights.
// Stale/overlapping rects (read mid-layout) once parked overlays at the
// stage bottom; when the DOM boxes disagree with the heights, fall back
// to deterministic height arithmetic.
export function reconcilePaneBoxes(domBoxes, heights, separator = 1) {
  const hs = (heights || []).map((h) => Math.round(Number(h) || 0));
  const arithmetic = paneTops(hs, separator).map((top, i) => ({ top, height: hs[i] }));
  if (!Array.isArray(domBoxes) || domBoxes.length !== hs.length || !hs.length) return arithmetic;
  for (let i = 0; i < hs.length; i += 1) {
    const b = domBoxes[i];
    if (!b || !Number.isFinite(Number(b.top)) || !Number.isFinite(Number(b.height))) return arithmetic;
    if (Math.abs(Number(b.height) - hs[i]) > 3) return arithmetic;
    if (i > 0) {
      const expectedTop = Number(domBoxes[i - 1].top) + Number(domBoxes[i - 1].height) + separator;
      if (Math.abs(Number(b.top) - expectedTop) > 3) return arithmetic;
    }
  }
  return domBoxes.map((b) => ({ top: Math.round(Number(b.top)), height: Math.round(Number(b.height)) }));
}

// Prefs freshness: local mirror is written immediately on every change,
// the server copy is debounced — a reload inside the debounce window (or
// a failed PUT) left the server stale, and applying it on next load
// reset pane heights (and other prefs) to the older copy. Timestamped
// saves let the newer copy win; legacy copies without a timestamp keep
// the old server-wins behaviour.
export function shouldApplyServerPrefs(localPrefs, serverPrefs) {
  const localTs = Number(localPrefs?.prefsUpdatedAt);
  const serverTs = Number(serverPrefs?.prefsUpdatedAt);
  if (Number.isFinite(localTs) && localTs > 0
    && (!Number.isFinite(serverTs) || localTs > serverTs)) return false;
  return true;
}

// In-pane label top: 4px below the pane top, but never below the pane's
// own bottom (minus label height) and never negative — a stale/oversized
// top can no longer park the label on the time axis.
export function paneLabelTop(paneTop, paneHeight, labelHeight = 20) {
  if (paneTop == null || paneTop === '') return null;
  const top = Number(paneTop);
  if (!Number.isFinite(top)) return null;
  const h = Number(paneHeight);
  let y = Math.max(0, top + 4);
  if (Number.isFinite(h) && h >= labelHeight + 4) {
    y = Math.min(y, top + h - labelHeight - 2);
  }
  return Math.round(y);
}
