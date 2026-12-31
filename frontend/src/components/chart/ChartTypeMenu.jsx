import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ALT_CHART_TYPES } from './chartTypes';
import { ChartTypeIcon } from './ChartIcons';

// Altrady-style "Chart type" menu: 220px rounded panel, one row per chart type
// with its Altrady icon, grouped separators, the active row highlighted, and a
// star on the right to add/remove a type from favourites (starred types pin to
// the chart header). The list is sized to the real space under the chart's top
// bar so every entry (including Heikin Ashi and Volume footprint) is visible
// without scrolling whenever the chart is tall enough; on very short windows a
// visible scrollbar + bottom fade signal more rows.
export default function ChartTypeMenu({ value, favorites, onSelect, onToggleFavorite, overlayRef = null }) {
  const menuRef = useRef(null);
  const scrollRef = useRef(null);
  const [maxH, setMaxH] = useState(null);
  const [canScroll, setCanScroll] = useState(false);

  const measure = useCallback(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const chart = menu.closest('.sc-chart');
    const cr = chart ? chart.getBoundingClientRect() : null;
    const bottom = cr ? Math.min(cr.bottom, window.innerHeight) : window.innerHeight;
    const top = menu.getBoundingClientRect().top;
    setMaxH(Math.max(120, Math.floor(bottom - top - 6)));
  }, []);

  useLayoutEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    const chart = menuRef.current?.closest('.sc-chart');
    let ro = null;
    if (chart && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(measure);
      ro.observe(chart);
    }
    return () => { window.removeEventListener('resize', measure); if (ro) ro.disconnect(); };
  }, [measure]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    const update = () => setCanScroll(el.scrollHeight - el.clientHeight > 2 && el.scrollTop + el.clientHeight < el.scrollHeight - 2);
    update();
    el.addEventListener('scroll', update, { passive: true });
    return () => el.removeEventListener('scroll', update);
  }, [maxH]);

  return (
    <div className="sc-ct-menu" role="menu" aria-label="Chart type" ref={(el) => { menuRef.current = el; return overlayRef ? overlayRef(el) : undefined; }}>
      <div className="sc-ct-scroll" ref={scrollRef} style={maxH != null ? { maxHeight: Math.max(80, maxH - 6) } : undefined}>
        {ALT_CHART_TYPES.map((t, i) => {
          const active = t.value === value;
          const fav = favorites.includes(t.value);
          const disabled = !!t.disabledReason;
          return (
            <Fragment key={t.value}>
              {i > 0 && ALT_CHART_TYPES[i - 1].group !== t.group && <div className="sc-ct-sep" role="separator" />}
              <div className={`sc-ct-row${active ? ' active' : ''}${disabled ? ' disabled' : ''}`} data-chart-type={t.value}>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  aria-disabled={disabled || undefined}
                  title={t.disabledReason || t.label}
                  className="sc-ct-pick"
                  onClick={() => { if (!disabled) onSelect(t.value); }}
                >
                  <span className="sc-ct-ico"><ChartTypeIcon id={t.value} /></span>
                  <span className="sc-ct-label">{t.label}</span>
                </button>
                {!disabled && (
                  <button
                    type="button"
                    className={`sc-ct-star${fav ? ' on' : ''}`}
                    aria-label={`${fav ? 'Remove' : 'Add'} ${t.label} ${fav ? 'from' : 'to'} favourites`}
                    aria-pressed={fav}
                    title={fav ? `Remove ${t.label} from favourites` : `Pin ${t.label} to the header`}
                    onClick={(e) => { e.stopPropagation(); onToggleFavorite(t.value); }}
                  >
                    <svg viewBox="0 0 24 24" width="15" height="15" fill={fav ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 3.5l2.6 5.3 5.9.85-4.25 4.15 1 5.85L12 16.9l-5.25 2.75 1-5.85L3.5 9.65l5.9-.85z" />
                    </svg>
                  </button>
                )}
              </div>
            </Fragment>
          );
        })}
      </div>
      {canScroll && <div className="sc-ct-fade" aria-hidden="true"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg></div>}
    </div>
  );
}
