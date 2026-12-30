// Chart icons.
// AdcIcon renders the Altrady Charts icon set captured from the live Altrady
// chart (toolbar, drawing rail, bottom bar, pane controls) so the Scanr chart
// toolbar matches Altrady pixel-for-pixel. ChartIcon keeps a few generic
// stroke icons used by Scanr's own menus and popovers.

import { getAdcIcon } from './altradyIcons';
import { getToolIcon } from './toolIcons';
import { getChartTypeIcon } from './chartTypeIcons';

export function AdcIcon({ name, className = '' }) {
  const svg = getAdcIcon(name);
  if (!svg) return null;
  return (
    <span
      className={`sc-adc-ico${className ? ` ${className}` : ''}`}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

// Unique per-tool icon shown in the drawing flyouts (captured from Altrady).
export function ToolIcon({ id, className = '' }) {
  const svg = getToolIcon(id);
  if (!svg) return null;
  return (
    <span
      className={`sc-adc-ico sc-tool-ico${className ? ` ${className}` : ''}`}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

// Altrady chart-type icon (Bars, Candles, Hollow candles, Line, Area, …) for the
// chart-type selector button and its menu.
export function ChartTypeIcon({ id, className = '' }) {
  const svg = getChartTypeIcon(id);
  if (!svg) return null;
  return (
    <span
      className={`sc-adc-ico sc-tool-ico sc-ct-type-ico${className ? ` ${className}` : ''}`}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

export default function ChartIcon({ name, size = 16, strokeWidth = 1.7, className = '' }) {
  const common = {
    width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    strokeWidth, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', className: `sc-ico ${className}`.trim(),
  };
  switch (name) {
    case 'search':
      return <svg {...common}><circle cx="10.8" cy="10.8" r="6.2" /><path d="m15.4 15.4 4.6 4.6" /></svg>;
    case 'check':
      return <svg {...common}><path d="m5 12.6 4.6 4.6L19 7.4" /></svg>;
    case 'close':
      return <svg {...common}><path d="M6 6l12 12M18 6 6 18" /></svg>;
    case 'chevron':
      return <svg {...common}><path d="m6 9 6 6 6-6" /></svg>;
    case 'chevronLeft':
      return <svg {...common}><path d="m14.5 6-6 6 6 6" /></svg>;
    case 'trash':
      return <svg {...common}><path d="M4.5 7h15M9.5 7V4.8h5V7M6.5 7l.8 12h9.4l.8-12M10 11v5M14 11v5" /></svg>;
    case 'minus':
      return <svg {...common}><path d="M5 12h14" /></svg>;
    case 'plus':
      return <svg {...common}><path d="M12 5v14M5 12h14" /></svg>;
    case 'reset':
      return <svg {...common}><path d="M4 12a8 8 0 1 0 2.6-5.9M4 4v4.5h4.5" /></svg>;
    default:
      return <svg {...common}><circle cx="12" cy="12" r="7" /></svg>;
  }
}
