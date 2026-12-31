// Shared overlay positioning for the Scanr chart.
//
// Every popup the chart shows — rail flyouts, the floating drawing toolbar
// and its popovers, colour pickers, context menus (+ submenu), the object
// tree, settings dialogs, the delete-all confirm, indicators / timeframe /
// chart-type menus, bottom-bar popovers — must stay inside the chart window
// (intersected with the viewport). These helpers are pure (no DOM) so the
// flip/clamp maths is unit-tested in backend/test/chart-overlay-position
// .test.js; ScanrChart.jsx measures real elements and feeds the rects here.
//
// Rects are {left, top, right, bottom, width, height} (getBoundingClientRect
// shape). Bounds are the same shape. All returned positions are in the same
// coordinate space as the inputs.

export const clampNum = (v, lo, hi) => (hi < lo ? lo : Math.max(lo, Math.min(hi, v)));

const finite = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback);

export function normalizeRect(r = {}) {
  const left = finite(r.left ?? r.x);
  const top = finite(r.top ?? r.y);
  const width = Math.max(0, finite(r.width, finite(r.right, left) - left));
  const height = Math.max(0, finite(r.height, finite(r.bottom, top) - top));
  return { left, top, width, height, right: left + width, bottom: top + height };
}

// Intersection of two rects (e.g. chart window ∩ viewport). Never negative:
// a fully off-screen chart collapses to a zero-size rect at the clamp point.
export function intersectBounds(a, b) {
  const A = normalizeRect(a);
  const B = normalizeRect(b);
  const left = Math.max(A.left, B.left);
  const top = Math.max(A.top, B.top);
  const right = Math.max(left, Math.min(A.right, B.right));
  const bottom = Math.max(top, Math.min(A.bottom, B.bottom));
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

// Shift needed to bring `rect` inside `bounds` (with margin), plus the
// max size the element may take before it must scroll internally instead.
// When the element is larger than the available space it is pinned to the
// top/left margin and maxWidth/maxHeight cap it (caller sets overflow:auto).
export function shiftIntoBounds(rect, bounds, margin = 6) {
  const r = normalizeRect(rect);
  const b = normalizeRect(bounds);
  const m = Math.max(0, finite(margin, 6));
  const availW = Math.max(0, b.width - m * 2);
  const availH = Math.max(0, b.height - m * 2);
  const w = Math.min(r.width, availW);
  const h = Math.min(r.height, availH);
  const left = clampNum(r.left, b.left + m, b.right - m - w);
  const top = clampNum(r.top, b.top + m, b.bottom - m - h);
  return {
    dx: left - r.left,
    dy: top - r.top,
    left,
    top,
    maxWidth: availW,
    maxHeight: availH,
    overflowX: r.width > availW,
    overflowY: r.height > availH,
  };
}

// Place an overlay of `size` next to `anchor` inside `bounds`.
// placement: 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end' |
//            'right-start' | 'left-start' | 'point'
// 'point' is the context-menu case: the overlay's top-left starts at the
// anchor point and flips to the other side of the point when it would
// overflow (menu clicked low flips up, clicked right flips left), then
// clamps. Anchored placements flip to the opposite side when the preferred
// side overflows and the other side fits (or has more room), then clamp.
export function placeOverlay({ anchor, size, bounds, placement = 'bottom-start', gap = 6, margin = 6 } = {}) {
  const a = normalizeRect(anchor);
  const b = normalizeRect(bounds);
  const m = Math.max(0, finite(margin, 6));
  const g = Math.max(0, finite(gap, 0));
  const availW = Math.max(0, b.width - m * 2);
  const availH = Math.max(0, b.height - m * 2);
  const w = Math.min(Math.max(0, finite(size?.width)), availW || Math.max(0, finite(size?.width)));
  const h = Math.min(Math.max(0, finite(size?.height)), availH || Math.max(0, finite(size?.height)));
  let left;
  let top;
  let flippedX = false;
  let flippedY = false;

  if (placement === 'point') {
    left = a.left;
    top = a.top;
    if (left + w > b.right - m && a.left - w >= b.left + m) { left = a.left - w; flippedX = true; }
    if (top + h > b.bottom - m && a.top - h >= b.top + m) { top = a.top - h; flippedY = true; }
  } else if (placement.startsWith('right') || placement.startsWith('left')) {
    const wantRight = placement.startsWith('right');
    const spaceRight = b.right - m - (a.right + g);
    const spaceLeft = (a.left - g) - (b.left + m);
    const goRight = wantRight
      ? (w <= spaceRight || spaceRight >= spaceLeft)
      : !(w <= spaceLeft || spaceLeft > spaceRight);
    flippedX = goRight !== wantRight;
    left = goRight ? a.right + g : a.left - g - w;
    top = a.top;
    if (top + h > b.bottom - m && a.bottom - h >= b.top + m) { top = a.bottom - h; flippedY = true; }
  } else {
    const wantBottom = !placement.startsWith('top');
    const spaceBelow = b.bottom - m - (a.bottom + g);
    const spaceAbove = (a.top - g) - (b.top + m);
    const goBottom = wantBottom
      ? (h <= spaceBelow || spaceBelow >= spaceAbove)
      : !(h <= spaceAbove || spaceAbove > spaceBelow);
    flippedY = goBottom !== wantBottom;
    top = goBottom ? a.bottom + g : a.top - g - h;
    left = placement.endsWith('end') ? a.right - w : a.left;
    if (left + w > b.right - m && a.right - w >= b.left + m && !placement.endsWith('end')) {
      left = a.right - w;
      flippedX = true;
    }
  }

  left = clampNum(left, b.left + m, b.right - m - w);
  top = clampNum(top, b.top + m, b.bottom - m - h);
  return {
    left,
    top,
    width: w,
    height: h,
    maxWidth: availW,
    maxHeight: availH,
    flippedX,
    flippedY,
    overflowX: finite(size?.width) > availW,
    overflowY: finite(size?.height) > availH,
  };
}

// Dialog sizing: the dialog never exceeds the bounds (minus margin); the
// body scrolls internally and header/footer stay pinned (CSS flex column).
// Returns the box plus the body max-height once chrome (header+tabs+footer)
// is subtracted, so callers/tests can assert the footer is always visible.
export function dialogLayout({ bounds, desiredWidth = 440, desiredHeight = 0, chromeHeight = 0, margin = 8 } = {}) {
  const b = normalizeRect(bounds);
  const m = Math.max(0, finite(margin, 8));
  const maxWidth = Math.max(0, b.width - m * 2);
  const maxHeight = Math.max(0, b.height - m * 2);
  const width = Math.min(Math.max(0, finite(desiredWidth, 440)), maxWidth || Math.max(0, finite(desiredWidth, 440)));
  const height = desiredHeight > 0 ? Math.min(finite(desiredHeight), maxHeight || finite(desiredHeight)) : maxHeight;
  const bodyMaxHeight = Math.max(0, height - Math.max(0, finite(chromeHeight)));
  return { width, height, maxWidth, maxHeight, bodyMaxHeight, scrolls: finite(desiredHeight) > maxHeight };
}

// ── drawing-pane clamping (long/short position zones, pills, handles) ──────

// Clamp a point into the pane with an inset (handles stay reachable).
export function clampPointToPane(p, pw, ph, inset = 0) {
  const w = finite(pw, Infinity);
  const h = finite(ph, Infinity);
  return {
    x: clampNum(finite(p?.x), inset, Math.max(inset, w - inset)),
    y: clampNum(finite(p?.y), inset, Math.max(inset, h - inset)),
  };
}

// Intersect an axis-aligned rect {x, y, width, height} with the pane.
// Returns null when the rect does not intersect the pane at all.
export function clipRectToPane(rect, pw, ph) {
  const x = finite(rect?.x);
  const y = finite(rect?.y);
  const w = finite(rect?.width);
  const h = finite(rect?.height);
  const x1 = Math.max(0, Math.min(x, x + w));
  const x2 = Math.min(finite(pw, Infinity), Math.max(x, x + w));
  const y1 = Math.max(0, Math.min(y, y + h));
  const y2 = Math.min(finite(ph, Infinity), Math.max(y, y + h));
  if (x2 <= x1 || y2 <= y1) return null;
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

// Pill/label box placement inside the pane: the box is clamped fully inside
// (margin), and when the natural width exceeds the pane the box caps at the
// pane width and `textWidth` tells the renderer to squeeze the text to fit
// (SVG textLength) instead of spilling outside.
export function pillLayout({ x, y, width, height, align = 'center', valign = 'middle', pw, ph, margin = 2, padX = 6 } = {}) {
  const paneW = finite(pw, Infinity);
  const paneH = finite(ph, Infinity);
  const m = Math.max(0, finite(margin, 2));
  const maxW = Math.max(0, paneW - m * 2);
  const maxH = Math.max(0, paneH - m * 2);
  const w = Math.min(Math.max(0, finite(width)), maxW || Math.max(0, finite(width)));
  const h = Math.min(Math.max(0, finite(height)), maxH || Math.max(0, finite(height)));
  const rawBx = align === 'center' ? finite(x) - finite(width) / 2
    : align === 'right' ? finite(x) - finite(width)
      : finite(x);
  const rawBy = valign === 'middle' ? finite(y) - finite(height) / 2
    : valign === 'bottom' ? finite(y) - finite(height)
      : finite(y);
  const bx = clampNum(rawBx, m, paneW - m - w);
  const by = clampNum(rawBy, m, paneH - m - h);
  return {
    bx,
    by,
    w,
    h,
    squeezed: finite(width) > w,
    textWidth: Math.max(0, w - Math.max(0, finite(padX, 6)) * 2),
  };
}

// Long/short position drawing layout in pane pixels.
// a/b/c are the entry/target/stop anchor pixels (may be far outside the
// pane for extreme target/stop distances). Zones and level lines are
// clipped to the pane, pill anchors and handles are clamped inside so the
// labels stay visible and the handles stay reachable (TradingView keeps
// the label at the pane edge when the level itself is off-screen).
// `visible` is false only when the whole box misses the pane horizontally
// or vertically — then nothing (not even a clamped label) should paint.
export function positionLayout({ a, b, c, pw, ph } = {}) {
  const paneW = finite(pw, Infinity);
  const paneH = finite(ph, Infinity);
  const xL0 = Math.min(a.x, b.x, c.x);
  const xR0 = Math.max(b.x, c.x, xL0 + 80);
  const yTop0 = Math.min(a.y, b.y, c.y);
  const yBot0 = Math.max(a.y, b.y, c.y);
  const visible = xR0 > 0 && xL0 < paneW && yBot0 > 0 && yTop0 < paneH;
  const xL = clampNum(xL0, 0, paneW);
  const xR = clampNum(xR0, 0, paneW);
  const zone = (y1, y2) => clipRectToPane(
    { x: xL0, y: Math.min(y1, y2), width: xR0 - xL0, height: Math.abs(y2 - y1) },
    paneW,
    paneH,
  );
  const line = (y) => (y >= 0 && y <= paneH && xR > xL ? { x1: xL, x2: xR, y } : null);
  const pillY = (y) => clampNum(y, 0, paneH);
  const handle = (x, y, index) => {
    const p = clampPointToPane({ x, y }, paneW, paneH, 7);
    return { x: p.x, y: p.y, kind: 'position', index, clamped: p.x !== x || p.y !== y };
  };
  return {
    visible,
    xL,
    xR,
    profitZone: zone(a.y, b.y),
    riskZone: zone(a.y, c.y),
    lines: { entry: line(a.y), target: line(b.y), stop: line(c.y) },
    // Pill anchor x: just inside the box's left edge, but never so far
    // right that the (clamped) pill starts off-pane on a narrow pane.
    pillX: clampNum(xL + 14, 2, Math.max(2, paneW - 2)),
    pillAnchors: {
      target: { x: clampNum(xL + 14, 2, Math.max(2, paneW - 2)), y: pillY(b.y) },
      entry: { x: clampNum(xL + 14, 2, Math.max(2, paneW - 2)), y: pillY(a.y) },
      stop: { x: clampNum(xL + 14, 2, Math.max(2, paneW - 2)), y: pillY(c.y) },
    },
    handles: [handle(xL0, a.y, 0), handle(xL0, b.y, 1), handle(xL0, c.y, 2)], // drag dots on LEFT (owner)
  };
}

// Indicator modal layout inside the chart window: width caps at 800px and
// always leaves a 16px gutter; the category nav shrinks on narrow charts
// but the indicator list pane always keeps the remaining width (it must
// never collapse to zero — that was the round-3 owner screenshot bug).
export function indicatorModalLayout(chartWidth, chartHeight) {
  const cw = Math.max(0, finite(chartWidth));
  const ch = Math.max(0, finite(chartHeight));
  const width = Math.min(800, Math.max(0, cw - 16));
  const height = Math.min(560, Math.max(0, ch - 16));
  const navWidth = width >= 640 ? 190 : width >= 420 ? 150 : Math.min(118, Math.max(0, width - 140));
  return { width, height, navWidth, listWidth: Math.max(0, width - navWidth) };
}

// Default target/stop prices for a 1-click long/short position placement.
// Sized from the VISIBLE price range (not an absolute/percentage-of-price
// span — the old max(1, 2% of price) put EUR/USD target a full 1.0 away,
// far off-chart). Reward = 18% of the visible range, risk = reward/1.5
// (RR 1.5), both clamped so target and stop stay inside the visible
// range with a 2% margin even when entry is clicked near an edge; if the
// reward side is squeezed by the edge, risk shrinks to keep RR.
export function positionDefaultPrices({ entry, dir = 1, visibleTop, visibleBottom } = {}) {
  const e = finite(entry);
  const d = dir < 0 ? -1 : 1;
  const top = finite(visibleTop, NaN);
  const bottom = finite(visibleBottom, NaN);
  const range = Number.isFinite(top) && Number.isFinite(bottom) ? Math.abs(top - bottom) : 0;
  if (!(range > 0)) {
    const span = Math.max(Math.abs(e) * 0.02, 1e-8);
    return { target: e + d * span, stop: e - d * (span / 1.5), reward: span, risk: span / 1.5 };
  }
  const hi = Math.max(top, bottom);
  const lo = Math.min(top, bottom);
  const margin = range * 0.02;
  const roomReward = Math.max(0, d > 0 ? hi - margin - e : e - (lo + margin));
  const roomRisk = Math.max(0, d > 0 ? e - (lo + margin) : hi - margin - e);
  let reward = Math.min(range * 0.18, roomReward);
  let risk = Math.min(reward / 1.5, roomRisk);
  reward = Math.min(reward, risk * 1.5);
  // Entry hard against an edge: keep a minimal visible drawing rather
  // than a zero-height one (still inside the range).
  const minStep = range * 0.01;
  if (reward < minStep) reward = Math.min(minStep, roomReward || minStep);
  if (risk < minStep / 1.5) risk = Math.min(minStep / 1.5, roomRisk || minStep / 1.5);
  return { target: e + d * reward, stop: e - d * risk, reward, risk };
}

// Oscillator pane allocation. Each extra pane (RSI/MACD/…) gets ~22-25%
// of the chart height (min ~96px when the chart is tall enough), the
// price pane keeps at least ~45% no matter how many panes stack, and
// collapsed panes shrink to a sliver. Returns stretch factors for
// lightweight-charts panes plus target pixel heights when chartHeight
// is known (pane.setHeight). Previously main=4/osc=1 with the volume
// overlay eating the main pane bottom left RSI squashed/flat-looking.
export function paneAllocation(extraPanes, { collapsed = false, chartHeight = 0 } = {}) {
  const extra = Math.max(0, Math.floor(finite(extraPanes)));
  if (!extra) return { main: 1, each: 0, mainShare: 1, eachShare: 0, mainHeight: chartHeight || 0, eachHeight: 0 };
  if (collapsed) {
    // Clamp: many collapsed panes must not starve/negate the main pane.
    const eachShare = Math.min(0.03, 0.65 / extra);
    return {
      main: 14, each: 0.32, mainShare: 1 - eachShare * extra, eachShare,
      mainHeight: chartHeight ? Math.round(chartHeight * (1 - eachShare * extra)) : 0,
      eachHeight: chartHeight ? Math.max(18, Math.round(chartHeight * eachShare)) : 0,
    };
  }
  // 1 pane -> 25%, 2 -> 20% each, 3+ -> share capped so main >= 45%.
  let eachShare = extra === 1 ? 0.25 : extra === 2 ? 0.2 : Math.min(0.18, 0.55 / extra);
  if (chartHeight > 0) {
    // Honour a readable minimum pane height without starving the price pane.
    const minShare = Math.min(0.3, 96 / chartHeight);
    eachShare = Math.max(eachShare, Math.min(minShare, 0.55 / extra));
  }
  const mainShare = Math.max(0.45, 1 - eachShare * extra);
  eachShare = (1 - mainShare) / extra;
  return {
    main: mainShare / eachShare,
    each: 1,
    mainShare,
    eachShare,
    mainHeight: chartHeight ? Math.round(chartHeight * mainShare) : 0,
    eachHeight: chartHeight ? Math.round(chartHeight * eachShare) : 0,
  };
}
