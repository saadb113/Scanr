// Indicator sheet (the Indicators popup).
// Kept as its own memoised component so chart ticks, price updates and hover
// moves never re-render its (up to 180+) rows. Rows are memoised too and the
// list renders in pages of 60 as you scroll, with CSS content-visibility on
// off-screen rows, so opening and scrolling the sheet stays smooth on phones.
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import ChartIcon from './ChartIcons';
import {
  buildIndicatorRows, indicatorChips, filterIndicatorRows,
  loadIndicatorTemplates, saveIndicatorTemplates, addIndicatorTemplate, removeIndicatorTemplate,
} from './indicatorCatalog.js';

const PAGE = 60;

function StarGlyph({ filled }) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3.5l2.6 5.3 5.9.85-4.25 4.15 1 5.85L12 16.9l-5.25 2.75 1-5.85L3.5 9.65l5.9-.85z" />
    </svg>
  );
}

const IndicatorRow = memo(function IndicatorRow({ row, on, fav, onToggle, onToggleFavorite, onToast }) {
  return (
    <div className={`sc-ind-row${on ? ' active' : ''}`} data-ind-id={row.id}>
      <span className="sc-ind-row-text">
        <span className="sc-ind-label">{row.label}</span>
        <span className="sc-ind-desc">{row.description}</span>
      </span>
      <button
        type="button"
        className={`sc-ind-star${fav ? ' on' : ''}`}
        aria-label={`${fav ? 'Remove' : 'Add'} ${row.label} ${fav ? 'from' : 'to'} favourites`}
        aria-pressed={fav}
        title={fav ? 'Remove from favourites' : 'Add to favourites'}
        onClick={() => onToggleFavorite(row.id)}
      >
        <StarGlyph filled={fav} />
      </button>
      <button
        type="button"
        className="sc-ind-info"
        title={`${row.label} — ${row.description} (${row.category})`}
        aria-label={`About ${row.label}`}
        onClick={() => onToast(`${row.label} — ${row.description}`)}
      >
        <ChartIcon name="info" size={18} />
      </button>
      <button
        type="button"
        className={`sc-ind-add${on ? ' added' : ''}`}
        aria-pressed={on}
        aria-label={on ? `Remove ${row.label} from chart` : `Add ${row.label} to chart`}
        title={on ? 'Added to chart' : 'Add to chart'}
        onClick={() => onToggle(row.id)}
      >
        <ChartIcon name={on ? 'check' : 'plus'} size={18} />
      </button>
    </div>
  );
});

const ActiveRow = memo(function ActiveRow({ row, onToggle, onToast }) {
  return (
    <div className="sc-ind-row is-active" data-ind-id={row.id}>
      <span className="sc-ind-row-text">
        <span className="sc-ind-label">{row.label}</span>
        <span className="sc-ind-desc">{row.description}</span>
      </span>
      <button
        type="button"
        className="sc-ind-info"
        title={`${row.label} — ${row.description} (${row.category})`}
        aria-label={`About ${row.label}`}
        onClick={() => onToast(`${row.label} — ${row.description}`)}
      >
        <ChartIcon name="info" size={18} />
      </button>
      <button
        type="button"
        className="sc-ind-remove"
        aria-label={`Remove ${row.label} from chart`}
        title="Remove from chart"
        onClick={() => onToggle(row.id)}
      >
        <ChartIcon name="close" size={17} />
      </button>
    </div>
  );
});

function IndicatorSheet({
  initialCategory = 'all', builtins, customIndicators, customLabel,
  activeIndicators, favorites, onToggle, onToggleFavorite, onRemoveAll, onApplyIndicators,
  onClose, onToast,
}) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState(() => initialCategory || 'all');
  // Typing stays instant: the list catches up on the deferred query.
  const deferredQuery = useDeferredValue(query);
  const [limit, setLimit] = useState(PAGE);
  const [templates, setTemplates] = useState(() => (
    loadIndicatorTemplates(typeof localStorage !== 'undefined' ? localStorage : null)
  ));
  const [tplSaving, setTplSaving] = useState(false);
  const [tplName, setTplName] = useState('');
  const scrollRef = useRef(null);
  const sentinelRef = useRef(null);

  const rows = useMemo(
    () => buildIndicatorRows({ builtins, customIndicators, customLabel }),
    [builtins, customIndicators, customLabel],
  );
  const chips = useMemo(() => indicatorChips(rows, favorites), [rows, favorites]);
  const searching = !!deferredQuery.trim();
  const visibleRows = useMemo(
    () => filterIndicatorRows(rows, { query: deferredQuery, navId: category, favorites }),
    [rows, deferredQuery, category, favorites],
  );
  const rowById = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const builtinIds = useMemo(() => new Set(builtins.map((b) => b.id)), [builtins]);
  const activeRows = useMemo(
    () => activeIndicators.map((id) => rowById.get(id)).filter(Boolean),
    [activeIndicators, rowById],
  );
  const activeSet = useMemo(() => new Set(activeIndicators), [activeIndicators]);
  const favSet = useMemo(() => new Set(favorites), [favorites]);
  const categoryLabel = chips.find((c) => c.id === category)?.label || 'All';
  const shown = visibleRows.slice(0, limit);
  const hasMore = shown.length < visibleRows.length;

  // New filter → start from the first page again.
  useEffect(() => { setLimit(PAGE); }, [category, deferredQuery]);

  // Load the next page as the bottom sentinel comes into view.
  useEffect(() => {
    const root = scrollRef.current;
    const target = sentinelRef.current;
    if (!root || !target || !hasMore || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setLimit((n) => n + PAGE);
    }, { root, rootMargin: '360px 0px' });
    io.observe(target);
    return () => io.disconnect();
  }, [hasMore, visibleRows.length, category, deferredQuery]);

  const saveTemplate = useCallback((event) => {
    event?.preventDefault?.();
    const name = tplName.trim();
    if (!name) return;
    if (!activeIndicators.length) { onToast('Add an indicator to the chart first'); return; }
    setTemplates((prev) => {
      const next = addIndicatorTemplate(prev, name, activeIndicators);
      saveIndicatorTemplates(typeof localStorage !== 'undefined' ? localStorage : null, next);
      return next;
    });
    setTplName('');
    setTplSaving(false);
    onToast(`Template "${name}" saved`);
  }, [tplName, activeIndicators, onToast]);

  const applyTemplate = useCallback((tpl) => {
    const ids = tpl.indicators
      .filter((id) => builtinIds.has(id) || (String(id).startsWith('custom:') && (customIndicators || []).some((c) => `custom:${c.id || c._id}` === id)))
      .slice(0, 40);
    if (!ids.length) { onToast('That template has no indicators available on this chart'); return; }
    onApplyIndicators(ids);
    onToast(`Applied "${tpl.name}" (${ids.length} indicator${ids.length === 1 ? '' : 's'})`);
  }, [builtinIds, customIndicators, onApplyIndicators, onToast]);

  const deleteTemplate = useCallback((name) => {
    setTemplates((prev) => {
      const next = removeIndicatorTemplate(prev, name);
      saveIndicatorTemplates(typeof localStorage !== 'undefined' ? localStorage : null, next);
      return next;
    });
  }, []);

  if (typeof document === 'undefined') return null;
  // Portalled to <body> so the chart's overflow/containment can't clip it:
  // on phones this becomes a true full-screen popup (fixed inset 0, above the
  // floating nav) like the market-details popup opened from the 3-dots button.
  return createPortal(
    <div className="sc-chart sc-ind-portal">
      <div
        className="sc-dialog-backdrop sc-ind-backdrop"
        onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
      >
        <div
          className="sc-dialog sc-ind-modal"
          role="dialog" aria-modal="true" aria-label="Indicators"
        >
        <span className="sc-ind-grip" aria-hidden="true" />
        <div className="sc-dialog-head sc-ind-head">
          <span className="sc-ind-title">Indicators</span>
          <span className="sc-ind-head-actions">
            <a className="sc-ind-head-link" href="/indicators">Script editor</a>
            <button type="button" className="sc-ind-close" aria-label="Close indicators" onClick={onClose}>
              <ChartIcon name="close" size={18} />
            </button>
          </span>
        </div>
        <div className="sc-ind-search-wrap">
          <ChartIcon name="search" size={16} />
          <input
            className="sc-ind-search"
            type="search"
            placeholder="Search indicators"
            aria-label="Search indicators"
            value={query}
            autoFocus
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="sc-ind-chips" role="group" aria-label="Indicator categories">
          {chips.map((item) => (
            <button
              key={item.id}
              type="button"
              data-ind-category={item.id}
              aria-pressed={category === item.id}
              className={`sc-ind-chip${category === item.id ? ' active' : ''}`}
              onClick={() => setCategory(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="sc-ind-modal-body">
          <div className="sc-ind-scroll sc-ind-rows" aria-label="Indicators" ref={scrollRef}>
            {!searching && activeRows.length > 0 && (
              <section className="sc-ind-sec" aria-label="On the chart">
                <div className="sc-ind-sec-title">On the chart ({activeRows.length})</div>
                {activeRows.map((row) => (
                  <ActiveRow key={`active-${row.id}`} row={row} onToggle={onToggle} onToast={onToast} />
                ))}
              </section>
            )}
            {!searching && category === 'all' && (
              <section className="sc-ind-sec" aria-label="Templates">
                <div className="sc-ind-sec-title">Templates</div>
                {templates.map((tpl) => (
                  <div key={tpl.name} className="sc-ind-tpl-row">
                    <button
                      type="button"
                      className="sc-ind-tpl-item"
                      title={`Apply template "${tpl.name}"`}
                      onClick={() => applyTemplate(tpl)}
                    >
                      <ChartIcon name="save" size={16} />
                      <span className="sc-ind-tpl-item-main">
                        <b>{tpl.name}</b>
                        <span>{tpl.indicators.length} indicator{tpl.indicators.length === 1 ? '' : 's'}</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="sc-ind-tpl-del"
                      aria-label={`Delete template ${tpl.name}`}
                      title="Delete template"
                      onClick={() => deleteTemplate(tpl.name)}
                    >
                      <ChartIcon name="close" size={15} />
                    </button>
                  </div>
                ))}
                {tplSaving ? (
                  <form className="sc-ind-tpl-form" onSubmit={saveTemplate}>
                    <input
                      type="text"
                      placeholder="Template name"
                      aria-label="Template name"
                      maxLength={48}
                      value={tplName}
                      autoFocus
                      onChange={(e) => setTplName(e.target.value)}
                    />
                    <button type="submit" className="sc-ind-tpl-form-save" disabled={!tplName.trim()}>Save</button>
                    <button type="button" className="sc-ind-tpl-form-cancel" onClick={() => { setTplSaving(false); setTplName(''); }}>Cancel</button>
                  </form>
                ) : (
                  <button
                    type="button"
                    className="sc-ind-tpl-save"
                    onClick={() => { setTplSaving(true); setTplName(''); }}
                  >
                    <ChartIcon name="save" size={16} />
                    <span>Save as template</span>
                  </button>
                )}
              </section>
            )}
            <section className="sc-ind-sec" aria-label="All indicators">
              <div className="sc-ind-sec-title">
                {searching
                  ? `Results (${visibleRows.length})`
                  : `${categoryLabel} (${visibleRows.length})`}
              </div>
              {shown.map((row) => (
                <IndicatorRow
                  key={row.id}
                  row={row}
                  on={activeSet.has(row.id)}
                  fav={favSet.has(row.id)}
                  onToggle={onToggle}
                  onToggleFavorite={onToggleFavorite}
                  onToast={onToast}
                />
              ))}
              {hasMore && (
                <div ref={sentinelRef} className="sc-ind-more" aria-hidden="true">
                  Loading more… ({shown.length} of {visibleRows.length})
                </div>
              )}
              {visibleRows.length === 0 && (
                <div className="sc-ind-none">
                  {query.trim()
                    ? `No indicators match “${query}”`
                    : category === 'favorites'
                      ? 'No favourites yet — star an indicator to pin it here.'
                      : category === 'scripts'
                        ? 'No custom indicators yet — build one in the Indicator Builder.'
                        : 'No indicators in this category.'}
                </div>
              )}
            </section>
          </div>
        </div>
        <div className="sc-ind-foot">
          <span className="sc-ind-foot-count">
            {activeIndicators.length} on chart · {rows.length} available
          </span>
          <button type="button" onClick={onRemoveAll}>Remove all</button>
        </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export default memo(IndicatorSheet);
