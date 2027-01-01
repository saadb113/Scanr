// Drawing tools sheet: replaces the old left drawing rail. A portalled popup
// (centred dialog on desktop, full-screen on phones) with search, category
// tabs, tool cards (pick a tool / star a favourite), the emoji picker and the
// chart toggles (favourites bar, drawing mode, magnet, hide, lock, object
// tree, delete all). Memoised so chart ticks never re-render its cards.
import { memo, useCallback, useDeferredValue, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import ChartIcon, { AdcIcon, ToolIcon } from './ChartIcons';
import { TOOL_SPECS, EMOJI_CATEGORIES } from './drawingTemplates';
import { DRAW_TOOL_TABS as TABS, drawingSectionsForTab, searchDrawingTools } from './drawingToolCatalog';

function StarGlyph({ filled }) {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3.5l2.6 5.3 5.9.85-4.25 4.15 1 5.85L12 16.9l-5.25 2.75 1-5.85L3.5 9.65l5.9-.85z" />
    </svg>
  );
}

const ToolCard = memo(function ToolCard({ id, label, active, fav, onPick, onToggleFav }) {
  const spec = TOOL_SPECS[id] || {};
  return (
    <div className={`sc-dcard${active ? ' active' : ''}`} data-tool-card={id}>
      <button
        type="button"
        className="sc-dcard-pick"
        aria-label={label}
        aria-pressed={active}
        title={spec.hint || label}
        onClick={() => onPick(id)}
      >
        <span className="sc-dcard-ico" aria-hidden="true">
          {id === 'measure' ? <AdcIcon name="measure" /> : <ToolIcon id={id} />}
        </span>
        <span className="sc-dcard-label">{label}</span>
      </button>
      <button
        type="button"
        className={`sc-dcard-star${fav ? ' on' : ''}`}
        aria-label={`${fav ? 'Remove' : 'Add'} ${label} ${fav ? 'from' : 'to'} favourites`}
        aria-pressed={fav}
        title={fav ? 'Remove from favourites' : 'Add to favourites'}
        onClick={(e) => { e.stopPropagation(); onToggleFav(id); }}
      >
        <StarGlyph filled={fav} />
      </button>
    </div>
  );
});

function DrawingToolsSheet({
  drawTool, toolFavorites, favBarVisible, drawingsLocked, drawingsHidden,
  magnetMode, stayInDrawing, drawingCount, emojiGlyph, recentEmojis,
  onPickTool, onToggleFavorite, onToggleFavBar, onToggleLock, onToggleHidden,
  onSetMagnet, onToggleStay, onOpenObjectTree, onDeleteAll, onPickEmoji, onClose,
}) {
  const [tab, setTab] = useState('trendline');
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [confirmDel, setConfirmDel] = useState(false);
  const searching = !!deferredQuery.trim();
  const emojiTab = tab === 'emoji';

  const favSet = useMemo(() => new Set(toolFavorites), [toolFavorites]);
  const sections = useMemo(() => drawingSectionsForTab(tab, toolFavorites), [tab, toolFavorites]);
  const results = useMemo(() => (searching ? searchDrawingTools(deferredQuery) : []), [searching, deferredQuery]);
  const queryText = deferredQuery.trim().toLowerCase();
  const emojiMatchCount = useMemo(() => {
    if (!queryText) return EMOJI_CATEGORIES.reduce((n, c) => n + c.glyphs.length, 0);
    return EMOJI_CATEGORIES.reduce((n, c) => n + (c.label.toLowerCase().includes(queryText)
      ? c.glyphs.length
      : c.glyphs.filter((g) => g.includes(queryText)).length), 0);
  }, [queryText]);

  const grid = (tools) => (
    <div className="sc-dgrid">
      {tools.map((tl) => (
        <ToolCard
          key={tl.id}
          id={tl.id}
          label={tl.label}
          active={drawTool === tl.id}
          fav={favSet.has(tl.id)}
          onPick={onPickTool}
          onToggleFav={onToggleFavorite}
        />
      ))}
    </div>
  );

  if (typeof document === 'undefined') return null;
  return createPortal(
    <div className="sc-chart sc-draw-portal">
      <div
        className="sc-dialog-backdrop sc-draw-backdrop"
        onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
      >
        <div
          className="sc-dialog sc-draw-modal"
          role="dialog" aria-modal="true" aria-label="Drawing tools"
        >
          <span className="sc-draw-grip" aria-hidden="true" />
          <div className="sc-dialog-head sc-draw-head">
            <span className="sc-draw-title">Drawing tools</span>
            <button type="button" className="sc-draw-close" aria-label="Close drawing tools" onClick={onClose}>
              <ChartIcon name="close" size={18} />
            </button>
          </div>
          <div className="sc-draw-search-wrap">
            <ChartIcon name="search" size={16} />
            <input
              className="sc-draw-search"
              type="search"
              placeholder={emojiTab ? 'Search emoji' : 'Search tools'}
              aria-label={emojiTab ? 'Search emoji' : 'Search tools'}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="sc-draw-tabs" role="tablist" aria-label="Drawing tool categories">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                data-draw-tab={t.id}
                className={`sc-draw-tab${tab === t.id ? ' active' : ''}`}
                onClick={() => setTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div className="sc-draw-body">
            {emojiTab ? (
              <div className="sc-draw-emoji">
                {recentEmojis.length > 0 && !queryText && (
                  <div className="sc-draw-sec">
                    <div className="sc-draw-sec-title">Recently used</div>
                    <div className="sc-emoji-grid">
                      {recentEmojis.map((glyph) => (
                        <button key={glyph} type="button" className="sc-emoji-cell" aria-label={`Emoji ${glyph}`} onClick={() => onPickEmoji(glyph)}>{glyph}</button>
                      ))}
                    </div>
                  </div>
                )}
                {EMOJI_CATEGORIES.map((cat) => {
                  const glyphs = queryText
                    ? cat.glyphs.filter((glyph) => cat.label.toLowerCase().includes(queryText) || glyph.includes(queryText))
                    : cat.glyphs;
                  if (!glyphs.length) return null;
                  return (
                    <div key={cat.id} className="sc-draw-sec">
                      <div className="sc-draw-sec-title">{cat.label}</div>
                      <div className="sc-emoji-grid">
                        {glyphs.map((glyph) => (
                          <button
                            key={glyph}
                            type="button"
                            className={`sc-emoji-cell${emojiGlyph === glyph ? ' active' : ''}`}
                            aria-label={`Emoji ${glyph}`}
                            aria-pressed={emojiGlyph === glyph}
                            onClick={() => onPickEmoji(glyph)}
                          >{glyph}</button>
                        ))}
                      </div>
                    </div>
                  );
                })}
                {emojiMatchCount === 0 && (
                  <div className="sc-draw-empty">No emoji match “{query}”</div>
                )}
              </div>
            ) : searching ? (
              <>
                <div className="sc-draw-sec-title sc-draw-results-title">Results ({results.length})</div>
                {results.length > 0 ? grid(results) : <div className="sc-draw-empty">No tools match “{query}”</div>}
              </>
            ) : tab === 'favourites' ? (
              sections.length > 0 ? (
                <div className="sc-draw-sec">
                  <div className="sc-draw-sec-title">Favourites</div>
                  {grid(sections[0].tools)}
                </div>
              ) : (
                <div className="sc-draw-empty">No favourites yet — tap the star on a tool to pin it here.</div>
              )
            ) : (
              sections.map((sec) => (
                <div key={sec.title || tab} className="sc-draw-sec">
                  {sec.title && <div className="sc-draw-sec-title">{sec.title}</div>}
                  {grid(sec.tools)}
                </div>
              ))
            )}
          </div>
          <div className="sc-draw-foot">
            {confirmDel ? (
              <div className="sc-draw-confirm" role="alertdialog" aria-label="Delete all drawings">
                <span>Delete all {drawingCount} drawing{drawingCount === 1 ? '' : 's'} on this symbol &amp; timeframe?</span>
                <span className="sc-draw-confirm-actions">
                  <button type="button" onClick={() => setConfirmDel(false)}>Cancel</button>
                  <button type="button" className="sc-draw-confirm-del" onClick={() => { setConfirmDel(false); onDeleteAll(); }}>Delete all</button>
                </span>
              </div>
            ) : (
              <div className="sc-draw-chips">
                <button
                  type="button"
                  className={`sc-dchip${magnetMode !== 'off' ? ' active' : ''}`}
                  title="Magnet — click to cycle Off → Weak → Strong"
                  aria-label={`Magnet: ${magnetMode}`}
                  onClick={() => onSetMagnet(magnetMode === 'off' ? 'weak' : magnetMode === 'weak' ? 'strong' : 'off')}
                >
                  <AdcIcon name="magnet" />
                  <span>Magnet {magnetMode === 'off' ? 'off' : magnetMode === 'weak' ? 'weak' : 'strong'}</span>
                </button>
                <button
                  type="button"
                  className={`sc-dchip${stayInDrawing ? ' active' : ''}`}
                  aria-pressed={stayInDrawing}
                  title="Stay in drawing mode — keep the tool active after placing a drawing"
                  onClick={onToggleStay}
                >
                  <AdcIcon name="stayDrawing" />
                  <span>Stay in mode</span>
                </button>
                <button
                  type="button"
                  className={`sc-dchip${drawingsHidden ? ' active' : ''}`}
                  aria-pressed={drawingsHidden}
                  onClick={onToggleHidden}
                >
                  <AdcIcon name="hideAll" />
                  <span>{drawingsHidden ? 'Show drawings' : 'Hide drawings'}</span>
                </button>
                <button type="button" className="sc-dchip" onClick={onOpenObjectTree}>
                  <AdcIcon name="objectTree" />
                  <span>Object tree</span>
                </button>
                <button
                  type="button"
                  className="sc-dchip sc-dchip-danger"
                  disabled={!drawingCount}
                  onClick={() => setConfirmDel(true)}
                >
                  <AdcIcon name="deleteAll" />
                  <span>Delete all</span>
                </button>
              </div>
            )}
            <div className="sc-draw-row">
              <button
                type="button"
                role="switch"
                aria-checked={favBarVisible}
                aria-label="Show favourites on chart"
                className={`sc-dswitch${favBarVisible ? ' on' : ''}`}
                onClick={onToggleFavBar}
              >
                <span className="sc-dswitch-knob" />
              </button>
              <span>Show favourites on chart</span>
            </div>
            <div className="sc-draw-row">
              <button
                type="button"
                role="switch"
                aria-checked={drawingsLocked}
                aria-label="Lock all drawings"
                className={`sc-dswitch${drawingsLocked ? ' on' : ''}`}
                onClick={onToggleLock}
              >
                <span className="sc-dswitch-knob" />
              </button>
              <span>Lock all drawings</span>
              <span className="sc-draw-row-end" aria-hidden="true"><AdcIcon name="lockAll" /></span>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export default memo(DrawingToolsSheet);
