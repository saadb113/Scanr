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
    case 'eye':
      return <svg {...common}><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="3" /></svg>;
    case 'eyeOff':
      return <svg {...common}><path d="M4 4l16 16" /><path d="M9.9 6.2A9.6 9.6 0 0 1 12 6c6 0 9.5 6 9.5 6a17.6 17.6 0 0 1-3 3.7M6.1 8A16.9 16.9 0 0 0 2.5 12S6 18 12 18c1.2 0 2.3-.3 3.3-.7" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /></svg>;
    case 'info':
      return <svg {...common}><circle cx="12" cy="12" r="9" /><path d="M12 11v5" /><circle cx="12" cy="8" r=".6" fill="currentColor" /></svg>;
    case 'gear':
      return <svg {...common}><circle cx="12" cy="12" r="3.2" /><path d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.5 5.5l2.1 2.1M16.4 16.4l2.1 2.1M18.5 5.5l-2.1 2.1M7.6 16.4l-2.1 2.1" /></svg>;
    case 'code':
      return <svg {...common}><path d="m8 7-5 5 5 5M16 7l5 5-5 5" /></svg>;
    case 'more':
      return <svg {...common}><circle cx="5" cy="12" r="1.1" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.1" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1.1" fill="currentColor" stroke="none" /></svg>;
    case 'minus':
      return <svg {...common}><path d="M5 12h14" /></svg>;
    case 'plus':
      return <svg {...common}><path d="M12 5v14M5 12h14" /></svg>;
    case 'reset':
      return <svg {...common}><path d="M4 12a8 8 0 1 0 2.6-5.9M4 4v4.5h4.5" /></svg>;
    case 'save':
      return <svg {...common}><path d="M5 4h11l3 3v13H5z" /><path d="M8 4v5h7V4M8 20v-6h8v6" /></svg>;
    case 'brush':
      return <svg {...common}><path d="M18.37 2.63 14 7l-1.59-1.59a2 2 0 0 0-2.82 0L8 7l9 9 1.59-1.59a2 2 0 0 0 0-2.82L17 10l4.37-4.37a2.12 2.12 0 1 0-3-3Z" /><path d="M9 8c-2 3-4 3.5-7 4l8 10c2-1 6-5 6-7" /><path d="m14.5 17.5-10-2" /></svg>;
    default:
      return <svg {...common}><circle cx="12" cy="12" r="7" /></svg>;
  }
}
