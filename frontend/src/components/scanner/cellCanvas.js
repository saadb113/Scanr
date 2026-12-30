// Scanner grid-cell canvas drawing.
// Cards are intentionally minimal in the v2 design: the DOM owns the symbol,
// price, RSI tag and change, while the canvas only draws price + volume.
// No indicator panes, no canvas text labels.

function rgba(hex, alpha) {
  const value = String(hex || '').replace('#', '');
  if (value.length !== 6) return `rgba(74,134,240,${alpha})`;
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

export function drawPlaceholder(canvas) {
  if (!canvas) return;
  const pr = window.devicePixelRatio || 1;
  const W = canvas.offsetWidth;
  const H = canvas.offsetHeight;
  if (!W || !H) return;
  canvas.width = W * pr;
  canvas.height = H * pr;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.scale(pr, pr);
  ctx.clearRect(0, 0, W, H);

  ctx.strokeStyle = 'rgba(255,255,255,0.035)';
  ctx.lineWidth = 1;
  for (let i = 1; i < 3; i++) {
    const y = (H * 0.72 / 3) * i;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.05)';
  ctx.setLineDash([3, 5]);
  ctx.beginPath();
  ctx.moveTo(0, H * 0.6);
  ctx.lineTo(W, H * 0.6);
  ctx.stroke();
  ctx.setLineDash([]);
}

export function drawCell(canvas, data, colors = {}, priceType = 'candle', candles) {
  if (!canvas || !data?.ohlc || data.ohlc.length < 2) return;

  const pr = window.devicePixelRatio || 1;
  const W = canvas.offsetWidth;
  const H = canvas.offsetHeight;
  if (!W || !H) return;

  canvas.width = W * pr;
  canvas.height = H * pr;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.scale(pr, pr);
  ctx.clearRect(0, 0, W, H);

  // The scanner fetches 200 klines but only keeps 50 in `ohlc`. Zooming out
  // past 50 draws from the full series so the card can show the whole window.
  const fullOhlc = Array.isArray(data.ohlcFull) && data.ohlcFull.length > data.ohlc.length ? data.ohlcFull : data.ohlc;
  const fullVolumes = Array.isArray(data.volumeFull) && data.volumeFull.length >= fullOhlc.length ? data.volumeFull : null;
  const rawVolumes = fullVolumes || (Array.isArray(data.volume) ? data.volume : null);
  // Drop NaN/non-finite candles instead of poisoning min/max and blanking
  // the card silently; no usable data -> placeholder. [SCAN-20]
  const pairs = fullOhlc.map((c, i) => ({ c, v: rawVolumes ? Number(rawVolumes[i]) : null }))
    .filter(({ c }) => Array.isArray(c) && c.slice(0, 4).every(Number.isFinite));
  if (pairs.length < 2) { drawPlaceholder(canvas); return false; }
  const wanted = Number.isFinite(Number(candles)) ? Number(candles) : data.ohlc.length;
  const count = Math.max(2, Math.min(Math.round(wanted), pairs.length));
  const windowPairs = pairs.slice(-count);
  const ohlc = windowPairs.map(({ c }) => c);
  const n = ohlc.length;
  // No volume strip when volume is absent/all-zero (forex Yahoo ~0): a 1px
  // minimum bar fabricated a volume series. [SCAN-20]
  const rawVols = windowPairs.map(({ v }) => (Number.isFinite(v) && v > 0 ? v : 0));
  const volumes = rawVols.some((v) => v > 0) ? rawVols : null;
  const volH = volumes ? Math.max(16, H * 0.2) : 0;
  const gap = volumes ? 6 : 0;
  const priceH = H - volH - gap;
  const step = W / n;

  const closes = ohlc.map((c) => c[3]);
  const highs = ohlc.map((c) => c[1]);
  const lows = ohlc.map((c) => c[2]);
  const pMin = Math.min(...lows);
  const pMax = Math.max(...highs);
  const range = pMax - pMin || pMin * 0.001 || 1;
  const pad = range * 0.05;
  const lo = pMin - pad;
  const hi = pMax + pad;
  const toY = (value) => 6 + (1 - (value - lo) / (hi - lo)) * (priceH - 10);

  // Faint price gridlines.
  ctx.strokeStyle = 'rgba(255,255,255,0.035)';
  ctx.lineWidth = 1;
  for (let i = 1; i < 3; i++) {
    const y = 6 + ((priceH - 10) / 3) * i;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }

  const bull = colors.bull || '#22c585';
  const bear = colors.bear || '#f4495f';
  const trendUp = closes[n - 1] >= closes[0];
  const lineColor = trendUp ? bull : bear;

  if (priceType === 'line') {
    const points = closes.map((value, i) => [(i + 0.5) * step, toY(value)]);
    const fill = rgba(lineColor, 0.1);
    ctx.beginPath();
    ctx.moveTo(points[0][0], points[0][1]);
    points.forEach(([x, y]) => ctx.lineTo(x, y));
    ctx.lineTo(W, priceH);
    ctx.lineTo(0, priceH);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(points[0][0], points[0][1]);
    points.forEach(([x, y]) => ctx.lineTo(x, y));
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = Math.max(1.2, (colors.lw || 2) * 0.7);
    ctx.lineJoin = 'round';
    ctx.stroke();

    const [lastX, lastY] = points[points.length - 1];
    ctx.beginPath();
    ctx.arc(lastX, lastY, 2.2, 0, Math.PI * 2);
    ctx.fillStyle = lineColor;
    ctx.fill();
  } else {
    const bodyW = Math.max(1.5, step * 0.62);
    for (let i = 0; i < n; i++) {
      const [open, high, low, close] = ohlc[i];
      const up = close >= open;
      const color = up ? bull : bear;
      const x = (i + 0.5) * step;
      const top = toY(Math.max(open, close));
      const bottom = toY(Math.min(open, close));
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, toY(high));
      ctx.lineTo(x, toY(low));
      ctx.stroke();
      ctx.globalAlpha = 0.9;
      ctx.fillRect(x - bodyW / 2, top, bodyW, Math.max(1, bottom - top));
      ctx.globalAlpha = 1;
    }
  }

  if (volumes) {
    const volumeTop = priceH + gap;
    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, volumeTop - 2);
    ctx.lineTo(W, volumeTop - 2);
    ctx.stroke();

    const maxVol = Math.max(...volumes) || 1;
    const barW = Math.max(1, step * 0.6);
    for (let i = 0; i < n; i++) {
      const height = volumes[i] > 0 ? Math.max(1, (volumes[i] / maxVol) * (volH - 2)) : 0;
      const x = (i + 0.5) * step - barW / 2;
      ctx.globalAlpha = i === n - 1 ? 0.75 : 0.42;
      ctx.fillStyle = ohlc[i][3] >= ohlc[i][0] ? bull : bear;
      ctx.fillRect(x, H - height, barW, height);
    }
    ctx.globalAlpha = 1;
  }
  return true;
}
