import { useEffect, useRef } from 'react';

// Deterministic PRNG seeded from a string — same approach as
// design-v2/js/charts.js's hashSeed, so re-renders of the same symbol produce
// a stable (not jittering-on-every-render) line.
function hashSeed(str) {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

// The real app has no intraday price-history endpoint to drive a true
// sparkline (only a current price + 24h % change snapshot), so — unlike
// design-v2's fully-mocked seeded series — this generates a short synthetic
// walk whose SEED and DIRECTION/DRIFT are derived from the real symbol and
// real 24h change passed in, landing the line's net slope on the real
// change%. The per-tick wiggle is illustrative; the trend direction and
// overall shape are not.
function buildSeries(symbol, changePct) {
  const rand = hashSeed(symbol);
  const n = 24;
  const drift = (changePct || 0) / n;
  let v = 50;
  const out = [v];
  for (let i = 1; i < n; i++) {
    v += (rand() - 0.5) * 3 + drift;
    v = Math.max(5, Math.min(95, v));
    out.push(v);
  }
  return out;
}

function cssVar(name, el) {
  return getComputedStyle(el || document.documentElement).getPropertyValue(name).trim();
}

export default function Sparkline({ symbol, bullish = true, changePct = 0, className, height = 32 }) {
  const ref = useRef(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ratio = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = rect.width || canvas.parentElement?.clientWidth || 100;
    const h = rect.height || height;
    canvas.width = Math.max(1, w * ratio);
    canvas.height = Math.max(1, h * ratio);
    const ctx = canvas.getContext('2d');
    ctx.scale(ratio, ratio);
    ctx.clearRect(0, 0, w, h);

    const data = buildSeries(symbol || 'X', bullish ? Math.abs(changePct) || 1 : -(Math.abs(changePct) || 1));
    const color = bullish ? cssVar('--bull-500', canvas) : cssVar('--bear-500', canvas);
    const min = Math.min(...data), max = Math.max(...data), range = max - min || 1;
    const pad = 2;
    const pts = data.map((v, i) => [(i / (data.length - 1)) * w, pad + (1 - (v - min) / range) * (h - pad * 2)]);

    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, color + '35');
    grad.addColorStop(1, color + '00');
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    pts.forEach((p) => ctx.lineTo(p[0], p[1]));
    ctx.lineTo(w, h); ctx.lineTo(0, h); ctx.closePath();
    ctx.fillStyle = grad; ctx.fill();

    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    pts.forEach((p) => ctx.lineTo(p[0], p[1]));
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = color;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }, [symbol, bullish, changePct, height]);

  return <canvas ref={ref} className={className} style={{ display: 'block', width: '100%', height }} />;
}
