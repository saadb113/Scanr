import { useEffect, useRef, useState } from 'react';
import Chart from 'chart.js/auto';
import { fmtSignedMoney, formatDateKey } from '../../utils/challenge';

// Daily P&L bars plus the running total line, shared by the challenge summary
// page and the challenge chart view. Palette follows the app theme live.
export default function PnlChart({ data, className = '' }) {
  const canvasRef = useRef(null);
  const chartRef = useRef(null);
  const [themeTick, setThemeTick] = useState(0);

  // Re-render the chart palette when the app switches between dark and light.
  useEffect(() => {
    const obs = new MutationObserver(() => setThemeTick((n) => n + 1));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    if (!canvasRef.current || !Array.isArray(data)) return undefined;
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const labels = data.map((d) => formatDateKey(d.date, { year: 'numeric' })); // full date incl. year, UTC
    const vals = data.map((d) => d.pnl);
    const running = data.map((d) => d.running);
    const colors = vals.map((v) => (v >= 0
      ? (isLight ? 'rgba(14, 159, 98, 0.62)' : 'rgba(61, 223, 164, 0.72)')
      : (isLight ? 'rgba(217, 59, 87, 0.62)' : 'rgba(255, 107, 138, 0.72)')));
    const borderC = vals.map((v) => (v >= 0 ? (isLight ? '#0E9F62' : '#3ddfa4') : (isLight ? '#D93B57' : '#ff6b8a')));
    const legendColor = isLight ? '#3a4356' : '#9aa3b5';
    const tickColor = isLight ? '#5b5570' : '#9aa3b5';
    const xTickColor = isLight ? '#5b5570' : '#8b96a9';
    const gridColor = isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(255, 255, 255, 0.05)';
    const yGridColor = isLight ? 'rgba(15, 23, 42, 0.09)' : 'rgba(255, 255, 255, 0.06)';

    if (chartRef.current) chartRef.current.destroy();
    chartRef.current = new Chart(canvasRef.current.getContext('2d'), {
      data: {
        labels,
        datasets: [
          { type: 'bar', label: 'Daily PnL', data: vals, backgroundColor: colors, borderColor: borderC, borderWidth: 1, borderRadius: 4, maxBarThickness: 46, barPercentage: 0.62, yAxisID: 'y' },
          { type: 'line', label: 'Running Total', data: running, borderColor: '#5598ff', backgroundColor: 'rgba(43, 127, 255, 0.1)', borderWidth: 2, pointRadius: 2, pointHoverRadius: 4, fill: true, tension: 0.3, yAxisID: 'y' },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 250 },
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { labels: { color: legendColor, boxWidth: 10, font: { size: 11 } } },
          tooltip: { callbacks: { label: (ctx) => `${ctx.dataset.label}: ${fmtSignedMoney(ctx.parsed.y)}` } },
        },
        scales: {
          x: { ticks: { color: xTickColor, font: { size: 10 }, maxTicksLimit: 10 }, grid: { color: gridColor } },
          y: { ticks: { color: tickColor, font: { size: 10 }, callback: (v) => { const n = Number(v); const abs = Math.abs(n); return `${n < 0 ? '-' : ''}$${abs < 10 && !Number.isInteger(abs) ? abs.toFixed(2) : abs.toFixed(0)}`; } }, grid: { color: yGridColor } },
        },
      },
    });
    return () => {
      if (chartRef.current) {
        chartRef.current.destroy();
        chartRef.current = null;
      }
    };
  }, [data, themeTick]);

  return <div className={`cd-pnl-chart ${className}`.trim()}><canvas ref={canvasRef} /></div>;
}
