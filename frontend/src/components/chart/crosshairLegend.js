// Crosshair legend helpers (pure, DOM-free).
//
// TradingView behaviour: hovering any pane (price or oscillator) shows the
// indicator values AT the hovered bar in the legend, and a level label on
// the hovered pane's right axis at the mouse height. These helpers resolve
// "value at time" from a series' data points and format axis levels.

// Value of a series at unix time t. Exact bar wins; otherwise the latest
// point at-or-before t (indicators with warmup / sparse points still read
// sensibly); null before the first point.
export function valueAtTime(data, t) {
  if (!Array.isArray(data) || !data.length || !Number.isFinite(t)) return null;
  let lo = 0; let hi = data.length - 1; let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const mt = Number(data[mid]?.time);
    if (!Number.isFinite(mt)) { lo = mid + 1; continue; }
    if (mt <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (ans < 0) return null;
  // Walk back over whitespace / non-finite points at-or-before t.
  for (let i = ans; i >= 0; i -= 1) {
    const v = Number(data[i]?.value);
    if (Number.isFinite(v)) return v;
    if (Number(data[i]?.time) < t) return null;
  }
  return null;
}

// Legend rows with values swapped to the hovered bar. `dataById` maps
// indicator id -> array of series data arrays (one per legend value).
// Rows without stored data keep their last-value readout.
export function legendRowsAtTime(rows, dataById, t, fmt) {
  if (!Number.isFinite(t)) return rows;
  return (rows || []).map((row) => {
    const seriesList = dataById?.get ? dataById.get(row.id) : dataById?.[row.id];
    if (!seriesList?.length) return row;
    return {
      ...row,
      values: row.values.map((v, i) => ({
        ...v,
        text: fmt(valueAtTime(seriesList[i], t)),
      })),
    };
  });
}

// Right-axis level label formatting for the hovered pane: oscillators
// (0-100, -100..100) read 2dp like TradingView; price-like magnitudes keep
// 2dp; tiny values keep enough decimals to stay meaningful.
export function formatAxisLevel(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  const abs = Math.abs(n);
  const dec = abs >= 1000 ? 2 : abs >= 1 ? 2 : abs >= 0.01 ? 4 : 6;
  return n.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}

// Keep the floating level label inside the stage vertically.
export function clampLabelTop(y, stageHeight, labelHeight = 20) {
  if (!Number.isFinite(y)) return 0;
  const max = Math.max(0, (Number(stageHeight) || 0) - labelHeight);
  return Math.max(0, Math.min(max, y - labelHeight / 2));
}
