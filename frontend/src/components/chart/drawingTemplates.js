// Scanr Chart drawing catalogue + SVG templates.
//
// Mirrors every drawing option in Altrady's sidebar flyouts (Trend line tools,
// Gann & Fibonacci, Patterns, Forecasting & measurement, Geometric shapes,
// Annotations, plus the Cursor modes). Each entry declares its anchor count
// (pts), whether it is freehand / editable text, and a renderer used by
// useDrawingLayer.js to paint + hit-test the drawing on the chart overlay.

import {
  TV_BLUE, TV_UP, TV_DOWN,
  FIB_RETRACE, FIB_EXTENSION, FIB_CHANNEL, FIB_TIME_COEFFS, FIB_TIME_TREND_COEFFS,
  SPEED_FAN_LEVELS, ARC_LEVELS, GANN_BOX_LEVELS, GANN_SQUARE_LEVELS,
  mid, dist, fibPriceLevels, parallelChannelCorners, pitchforkConstruction,
  regressionChannel, gannFanRays, patternRatios, threeDrivesRatios,
  ELLIOTT_LABELS, labelAbove, positionMaths, rangeMaths, durationText,
  forecastOutcome, anchoredVwapSeries, volumeProfile, rotatedRectCorners,
  spiralPoints, semicirclePoints, sectorSweep, arcPoints, barsPatternCopy,
  ghostSeed, seededRandom, DRAWING_DEFAULT_COLOR, TEXT_DEFAULT_COLOR,
  TEXT_DEFAULT_SIZE, RECT_DEFAULT_COLOR, fibLevelColor, defaultFibLevels,
  normalizeFibLevels, normalizeAnchors, wrapTextLines, positionSizing, fibLabelPlacement, defaultLevelsFor,
  gannSquareFixedGeometry,
} from './drawingGeometry.js';
import { pillLayout, positionLayout, positionDefaultPrices } from './overlayPosition.js';
export { DRAWING_DEFAULT_COLOR, TEXT_DEFAULT_COLOR, RECT_DEFAULT_COLOR };

export { TV_BLUE };

const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];

const t = (id, label, pts, group, section, extra = {}) => ({ id, label, pts, group, section, ...extra });
const T = (arr) => arr.map((x) => ({ id: x[0], label: x[1] }));

const EMOJI_TOOLS = [
  ['emojiThumbUp', 'Thumbs Up', '👍'], ['emojiThumbDown', 'Thumbs Down', '👎'], ['emojiStar', 'Star', '⭐'], ['emojiHeart', 'Heart', '❤️'],
  ['emojiIdea', 'Idea', '💡'], ['emojiWarning', 'Warning', '⚠️'], ['emojiRocket', 'Rocket', '🚀'], ['emojiFire', 'Fire', '🔥'],
];

// Full emoji picker catalogue (Altrady/TradingView tabbed picker): categories
// of glyphs; the chosen glyph is stored as the drawing's text.
export const EMOJI_CATEGORIES = [
  { id: 'smileys', label: 'Smileys & People', glyphs: ['😀','😁','😂','🤣','😊','😍','😎','🤔','😴','😱','🥳','😡','👍','👎','👏','🙏','💪','👀','🧠','🤝'] },
  { id: 'symbols', label: 'Symbols', glyphs: ['❤️','⭐','🔥','💡','⚠️','✅','❌','⬆️','⬇️','➡️','⬅️','🔴','🟢','🟡','🔵','💎','🎯','📌','🔔','💰'] },
  { id: 'objects', label: 'Objects', glyphs: ['🚀','📈','📉','💹','🏦','⚖️','🔍','🗓️','⏰','🧲','🛡️','⚔️','🏆','🎲','🔑','💣','🧨','📊','🪙','💵'] },
  { id: 'nature', label: 'Animals & Nature', glyphs: ['🐂','🐻','🦅','🦈','🐋','🦁','🐺','🌙','☀️','⚡','🌊','🍀','🌋','❄️','🌈','🦄','🐢','🦉','🌵','🍋'] },
  { id: 'flags', label: 'Flags', glyphs: ['🏁','🚩','🏳️','🏴','🇺🇸','🇬🇧','🇪🇺','🇯🇵','🇨🇳','🇮🇳','🇵🇰','🇦🇪','🇸🇦','🇧🇷','🇰🇷','🇦🇺','🇨🇦','🇨🇭','🇸🇬','🇹🇷'] },
];

export const ALT_DRAW_GROUPS = [
  {
    id: 'cursor', face: 'cursor', label: 'Cursor', defaultTool: 'cursor',
    sections: [{ title: '', tools: T([['cursor', 'Cross'], ['dot', 'Dot'], ['cursorArrow', 'Arrow'], ['eraser', 'Eraser']]) }],
  },
  {
    id: 'trendline', face: 'trendline', label: 'Trend line tools', defaultTool: 'trend',
    sections: [
      { title: 'Lines', tools: T([
        ['trend', 'Trend Line'], ['ray', 'Ray'], ['infoLine', 'Info Line'], ['extendedLine', 'Extended Line'], ['trendAngle', 'Trend Angle'],
      ]) },
      { title: 'Horizontal and Vertical Lines', tools: T([
        ['hline', 'Horizontal Line'], ['horizontalRayLine', 'Horizontal Ray'], ['vline', 'Vertical Line'], ['crossLine', 'Cross Line'],
        ['horizontalSegment', 'Horizontal Segment'], ['verticalRayLine', 'Vertical Ray'], ['verticalSegment', 'Vertical Segment'], ['priceLine', 'Price Line'],
      ]) },
      { title: 'Channels', tools: T([
        ['parallelChannel', 'Parallel Channel'], ['regressionTrend', 'Regression Trend'], ['flatBottom', 'Flat Top/Bottom'], ['disjointAngle', 'Disjoint Channel'],
        ['priceChannelLine', 'Price Channel Line'], ['parallelStraightLine', 'Parallel Line'],
      ]) },
      { title: 'Pitchforks', tools: T([
        ['pitchfork', 'Pitchfork'], ['schiffPitchfork', 'Schiff Pitchfork'], ['modifiedSchiffPitchfork', 'Modified Schiff Pitchfork'], ['insidePitchfork', 'Inside Pitchfork'],
      ]) },
    ],
  },
  {
    id: 'gannFib', face: 'gannFib', label: 'Gann and Fibonacci tools', defaultTool: 'fib',
    sections: [
      { title: 'Fibonacci', tools: T([
        ['fib', 'Fib Retracement'], ['fibonacciExtension', 'Trend-Based Fib Extension'], ['fibonacciLine', 'Fib Channel'], ['fibTimeZone', 'Fib Time Zone'],
        ['fibonacciSpeedResistanceFan', 'Fib Speed Resistance Fan'], ['trendBasedFibTime', 'Trend-Based Fib Time'], ['fibonacciCircle', 'Fibonacci Circle'],
        ['fibonacciSpiral', 'Fibonacci Spiral'], ['fibSpeedResistanceArcs', 'Fib Speed Resistance Arcs'], ['fibWedge', 'Fib Wedge'], ['pitchfan', 'Pitchfan'],
      ]) },
      { title: 'Gann', tools: T([
        ['tvGannBox', 'Gann Box'], ['gannSquareFixed', 'Gann Square Fixed'], ['gannSquare', 'Gann Square'], ['gannFan', 'Gann Fan'],
      ]) },
    ],
  },
  {
    id: 'patterns', face: 'patterns', label: 'Patterns', defaultTool: 'xabcd',
    sections: [
      { title: 'Patterns', tools: T([
        ['xabcd', 'XABCD Pattern'], ['cypherPattern', 'Cypher Pattern'], ['headAndShoulders', 'Head and Shoulders'], ['trianglePattern', 'Triangle Pattern'], ['threeDrives', 'Three Drives Pattern'], ['abcd', 'ABCD Pattern'],
      ]) },
      { title: 'Elliott waves', tools: T([
        ['fiveWaves', 'Elliott Impulse Wave (12345)'], ['threeWaves', 'Elliott Correction Wave (ABC)'], ['elliottTriangleWave', 'Elliott Triangle Wave (ABCDE)'], ['elliottDoubleCombo', 'Elliott Double Combo Wave (WXY)'], ['elliottTripleCombo', 'Elliott Triple Combo Wave (WXYXZ)'], ['eightWaves', 'Eight Waves'], ['anyWaves', 'Any Waves'],
      ]) },
      { title: 'Cycles', tools: T([
        ['cyclicLines', 'Cyclic Lines'], ['timeCycles', 'Time Cycles'], ['sineLine', 'Sine Line'],
      ]) },
    ],
  },
  {
    id: 'forecast', face: 'forecast', label: 'Forecasting and measurement', defaultTool: 'longPosition',
    sections: [
      { title: 'Projection', tools: T([
        ['longPosition', 'Long Position'], ['shortPosition', 'Short Position'], ['forecast', 'Forecast'], ['barsPattern', 'Bars Pattern'], ['ghostFeed', 'Ghost Feed'], ['projection', 'Projection'],
      ]) },
      { title: 'Volume-based', tools: T([['anchoredVwap', 'Anchored VWAP'], ['fixedRangeVolumeProfile', 'Fixed Range Volume Profile']]) },
      { title: 'Measurer', tools: T([['priceRange', 'Price Range'], ['dateRange', 'Date Range'], ['dateAndPriceRange', 'Date and Price Range']]) },
    ],
  },
  {
    id: 'shapes', face: 'shapes', label: 'Geometric shapes', defaultTool: 'brush',
    sections: [
      { title: 'Brushes', tools: T([['brush', 'Brush'], ['highlighter', 'Highlighter']]) },
      { title: 'Arrows', tools: T([
        ['arrowMarker', 'Arrow Marker'], ['arrow', 'Arrow'], ['arrowMarkUp', 'Arrow Mark Up'], ['arrowMarkDown', 'Arrow Mark Down'], ['arrowMarkLeft', 'Arrow Mark Left'], ['arrowMarkRight', 'Arrow Mark Right'],
      ]) },
      { title: 'Shapes', tools: T([
        ['rect', 'Rectangle'], ['rotatedRectangle', 'Rotated Rectangle'], ['path', 'Path'], ['circle', 'Circle'], ['ellipse', 'Ellipse'], ['polyline', 'Polyline'], ['triangle', 'Triangle'], ['arc', 'Arc'], ['curve', 'Curve'], ['doubleCurve', 'Double Curve'], ['parallelogram', 'Parallelogram'],
      ]) },
    ],
  },
  {
    id: 'annotations', face: 'annotations', label: 'Annotations', defaultTool: 'text',
    sections: [
      { title: 'Text & Notes', tools: T([
        ['text', 'Text'], ['anchoredText', 'Anchored Text'], ['note', 'Note'], ['anchoredNote', 'Anchored Note'], ['priceNote', 'Price Note'],
        ['pin', 'Pin'], ['table', 'Table'], ['callout', 'Callout'], ['balloon', 'Balloon'], ['priceLabel', 'Price Label'], ['signpost', 'Signpost'],
        ['flagMark', 'Flag Mark'], ['comment', 'Comment'],
      ]) },
      { title: 'Content', tools: T([['image', 'Image']]) },
    ],
  },
  {
    id: 'emoji', face: 'emoji', label: 'Emoji and icons', defaultTool: 'emoji',
    sections: [{ title: '', tools: [{ id: 'emoji', label: 'Emoji' }] }],
  },
];

const SECTIONS = [];
for (const g of ALT_DRAW_GROUPS) {
  for (const sec of g.sections) {
    for (const item of sec.tools) SECTIONS.push({ ...item, group: g.id, sectionTitle: sec.title || g.label, groupFace: g.face });
  }
}

// Tool specs. pts: number | 'multi' | 'free'.
const CUR = new Set(['cursor', 'dot', 'cursorArrow', 'eraser']);
const DEFS = [
  // Lines
  t('trend', 'Trend Line', 2, 'trendline', 'Lines', { hint: 'Trend Line · click two points or drag', shortcut: 'Alt+T' }),
  t('ray', 'Ray', 2, 'trendline', 'Lines', { shortcut: 'Alt+W' }),
  t('infoLine', 'Info Line', 2, 'trendline', 'Lines'),
  t('extendedLine', 'Extended Line', 2, 'trendline', 'Lines'),
  t('trendAngle', 'Trend Angle', 2, 'trendline', 'Lines'),
  t('hline', 'Horizontal Line', 1, 'trendline', 'Lines', { shortcut: 'Alt+H' }),
  t('horizontalRayLine', 'Horizontal Ray', 1, 'trendline', 'Lines', { shortcut: 'Alt+J' }),
  t('vline', 'Vertical Line', 1, 'trendline', 'Lines', { shortcut: 'Alt+V' }),
  t('crossLine', 'Cross Line', 1, 'trendline', 'Lines', { shortcut: 'Alt+C' }),
  t('horizontalSegment', 'Horizontal Segment', 2, 'trendline', 'Lines', { editable: true, noAutoEdit: true, defaultText: '' }),
  t('verticalRayLine', 'Vertical Ray', 2, 'trendline', 'Lines'),
  t('verticalSegment', 'Vertical Segment', 2, 'trendline', 'Lines'),
  t('priceLine', 'Price Line', 1, 'trendline', 'Lines'),
  t('parallelChannel', 'Parallel Channel', 3, 'trendline', 'Channels', { editable: true, noAutoEdit: true, defaultText: '' }),
  t('regressionTrend', 'Regression Trend', 2, 'trendline', 'Channels'),
  t('flatBottom', 'Flat Top/Bottom', 3, 'trendline', 'Channels', { editable: true, noAutoEdit: true, defaultText: '' }),
  // 3 clicks place it (line + offset point); stored as 4 anchors so each line edits independently.
  t('disjointAngle', 'Disjoint Channel', 4, 'trendline', 'Channels', { placementPts: 3, editable: true, noAutoEdit: true, defaultText: '' }),
  t('priceChannelLine', 'Price Channel Line', 3, 'trendline', 'Channels', { editable: true, noAutoEdit: true, defaultText: '' }),
  t('parallelStraightLine', 'Parallel Line', 3, 'trendline', 'Channels', { editable: true, noAutoEdit: true, defaultText: '' }),
  t('pitchfork', 'Pitchfork', 3, 'trendline', 'Pitchforks'),
  t('schiffPitchfork', 'Schiff Pitchfork', 3, 'trendline', 'Pitchforks'),
  t('modifiedSchiffPitchfork', 'Modified Schiff Pitchfork', 3, 'trendline', 'Pitchforks'),
  t('insidePitchfork', 'Inside Pitchfork', 3, 'trendline', 'Pitchforks'),
  // Fibonacci / Gann
  t('fib', 'Fib Retracement', 2, 'gannFib', 'Fibonacci', { shortcut: 'Alt+F' }),
  t('fibonacciExtension', 'Trend-Based Fib Extension', 3, 'gannFib', 'Fibonacci'),
  t('fibonacciLine', 'Fib Channel', 3, 'gannFib', 'Fibonacci'),
  t('fibTimeZone', 'Fib Time Zone', 2, 'gannFib', 'Fibonacci'),
  t('fibonacciSpeedResistanceFan', 'Fib Speed Resistance Fan', 2, 'gannFib', 'Fibonacci'),
  t('trendBasedFibTime', 'Trend-Based Fib Time', 3, 'gannFib', 'Fibonacci'),
  t('fibonacciCircle', 'Fibonacci Circle', 2, 'gannFib', 'Fibonacci'),
  t('fibonacciSpiral', 'Fibonacci Spiral', 2, 'gannFib', 'Fibonacci'),
  t('fibSpeedResistanceArcs', 'Fib Speed Resistance Arcs', 2, 'gannFib', 'Fibonacci'),
  t('fibWedge', 'Fib Wedge', 3, 'gannFib', 'Fibonacci'),
  t('pitchfan', 'Pitchfan', 3, 'gannFib', 'Fibonacci'),
  t('tvGannBox', 'Gann Box', 2, 'gannFib', 'Gann'),
  t('gannSquareFixed', 'Gann Square Fixed', 2, 'gannFib', 'Gann'),
  t('gannSquare', 'Gann Square', 2, 'gannFib', 'Gann'),
  t('gannFan', 'Gann Fan', 2, 'gannFib', 'Gann'),
  // Patterns
  t('xabcd', 'XABCD Pattern', 5, 'patterns', 'Patterns'),
  t('cypherPattern', 'Cypher Pattern', 5, 'patterns', 'Patterns'),
  t('headAndShoulders', 'Head and Shoulders', 7, 'patterns', 'Patterns'),
  t('abcd', 'ABCD Pattern', 4, 'patterns', 'Patterns'),
  t('trianglePattern', 'Triangle Pattern', 4, 'patterns', 'Patterns'),
  t('threeDrives', 'Three Drives Pattern', 7, 'patterns', 'Patterns'),
  t('fiveWaves', 'Elliott Impulse Wave (12345)', 6, 'patterns', 'Elliott waves'),
  t('threeWaves', 'Elliott Correction Wave (ABC)', 4, 'patterns', 'Elliott waves'),
  t('elliottTriangleWave', 'Elliott Triangle Wave (ABCDE)', 6, 'patterns', 'Elliott waves'),
  t('elliottDoubleCombo', 'Elliott Double Combo (WXY)', 4, 'patterns', 'Elliott waves'),
  t('elliottTripleCombo', 'Elliott Triple Combo (WXYZ)', 5, 'patterns', 'Elliott waves'),
  t('eightWaves', 'Eight Waves', 9, 'patterns', 'Elliott waves'),
  t('anyWaves', 'Any Waves', 'multi', 'patterns', 'Elliott waves', { hint: 'Any Waves · click points, double-click or Enter to finish' }),
  t('cyclicLines', 'Cyclic Lines', 2, 'patterns', 'Cycles'),
  t('timeCycles', 'Time Cycles', 2, 'patterns', 'Cycles'),
  t('sineLine', 'Sine Line', 2, 'patterns', 'Cycles'),
  // Forecast / measurement
  // 1 click places entry with default target/stop; stored as 3 anchors (entry, target, stop).
  t('longPosition', 'Long Position', 3, 'forecast', 'Projection', { placementPts: 1 }),
  t('shortPosition', 'Short Position', 3, 'forecast', 'Projection', { placementPts: 1 }),
  t('forecast', 'Forecast', 2, 'forecast', 'Projection'),
  t('barsPattern', 'Bars Pattern', 2, 'forecast', 'Projection'),
  t('ghostFeed', 'Ghost Feed', 'multi', 'forecast', 'Projection'),
  t('projection', 'Projection', 3, 'forecast', 'Projection'),
  t('anchoredVwap', 'Anchored VWAP', 1, 'forecast', 'Volume-based'),
  t('fixedRangeVolumeProfile', 'Fixed Range Volume Profile', 2, 'forecast', 'Volume-based'),
  t('priceRange', 'Price Range', 2, 'forecast', 'Measurer'),
  t('dateRange', 'Date Range', 2, 'forecast', 'Measurer'),
  t('dateAndPriceRange', 'Date and Price Range', 2, 'forecast', 'Measurer'),
  // Shapes
  t('brush', 'Brush', 'free', 'shapes', 'Brushes'),
  t('highlighter', 'Highlighter', 'free', 'shapes', 'Brushes'),
  t('arrowMarker', 'Arrow Marker', 2, 'shapes', 'Arrows'),
  t('arrow', 'Arrow', 2, 'shapes', 'Arrows'),
  t('arrowMarkUp', 'Arrow Mark Up', 1, 'shapes', 'Arrows'),
  t('arrowMarkDown', 'Arrow Mark Down', 1, 'shapes', 'Arrows'),
  t('arrowMarkLeft', 'Arrow Mark Left', 1, 'shapes', 'Arrows'),
  t('arrowMarkRight', 'Arrow Mark Right', 1, 'shapes', 'Arrows'),
  t('rect', 'Rectangle', 2, 'shapes', 'Shapes'),
  t('rotatedRectangle', 'Rotated Rectangle', 3, 'shapes', 'Shapes'),
  t('path', 'Path', 'multi', 'shapes', 'Shapes', { hint: 'Path · click points, double-click or Enter to finish' }),
  t('circle', 'Circle', 2, 'shapes', 'Shapes'),
  t('ellipse', 'Ellipse', 2, 'shapes', 'Shapes'),
  t('polyline', 'Polyline', 'multi', 'shapes', 'Shapes', { hint: 'Polyline · click points, double-click or Enter to finish' }),
  t('triangle', 'Triangle', 3, 'shapes', 'Shapes'),
  t('arc', 'Arc', 3, 'shapes', 'Shapes'),
  t('curve', 'Curve', 3, 'shapes', 'Shapes'),
  t('doubleCurve', 'Double Curve', 4, 'shapes', 'Shapes'),
  t('parallelogram', 'Parallelogram', 3, 'shapes', 'Shapes'),
  // Annotations
  t('text', 'Text', 1, 'annotations', 'Text & Notes', { editable: true, defaultText: 'Text' }),
  t('anchoredText', 'Anchored Text', 1, 'annotations', 'Text & Notes', { editable: true, defaultText: 'Anchored text' }),
  t('note', 'Note', 1, 'annotations', 'Text & Notes', { editable: true, defaultText: 'Note' }),
  t('anchoredNote', 'Anchored Note', 2, 'annotations', 'Text & Notes', { editable: true, defaultText: 'Anchored note' }),
  t('callout', 'Callout', 2, 'annotations', 'Text & Notes', { editable: true, defaultText: 'Callout' }),
  t('comment', 'Comment', 1, 'annotations', 'Text & Notes', { editable: true, defaultText: 'Comment' }),
  t('priceLabel', 'Price Label', 1, 'annotations', 'Text & Notes', { editable: true, defaultText: '' }),
  t('priceNote', 'Price Note', 2, 'annotations', 'Text & Notes', { editable: true, defaultText: '' }),
  t('signpost', 'Signpost', 2, 'annotations', 'Text & Notes', { editable: true, defaultText: 'Signpost' }),
  t('flagMark', 'Flag Mark', 1, 'annotations', 'Text & Notes', { editable: true, defaultText: 'Flag' }),
  t('balloon', 'Balloon', 2, 'annotations', 'Text & Notes', { editable: true, defaultText: 'Balloon' }),
  t('pin', 'Pin', 1, 'annotations', 'Text & Notes', { editable: true, defaultText: 'Pin' }),
  t('table', 'Table', 2, 'annotations', 'Text & Notes', { editable: true, defaultText: 'Title|Value|A|B' }),
  t('image', 'Image', 1, 'annotations', 'Content', { editable: true, defaultText: '', hint: 'Image · click to place, then paste an image URL' }),
];

export const TOOL_SPECS = {
  cursor: { id: 'cursor', label: 'Cross', pts: 0, cursor: 'cross', group: 'cursor' },
  dot: { id: 'dot', label: 'Dot', pts: 0, cursor: 'dot', group: 'cursor' },
  cursorArrow: { id: 'cursorArrow', label: 'Arrow', pts: 0, cursor: 'arrow', group: 'cursor' },
  eraser: { id: 'eraser', label: 'Eraser', pts: 0, cursor: 'eraser', group: 'cursor' },
  measure: { id: 'measure', label: 'Measure', pts: 2, group: 'tools', ephemeral: true },
  ...Object.fromEntries(DEFS.map((d) => [d.id, d])),
};
// Emoji markers (Altrady's "Emoji and icons" row).
for (const [id, label, glyph] of EMOJI_TOOLS) {
  TOOL_SPECS[id] = { id, label, pts: 1, group: 'emoji', glyph, defaultText: glyph };
}
// Generic emoji tool: glyph chosen in the picker, stored as drawing text.
TOOL_SPECS.emoji = { id: 'emoji', label: 'Emoji', pts: 1, group: 'emoji', glyph: '😀', defaultText: '😀' };

export const DRAW_TOOL_IDS = Object.keys(TOOL_SPECS);
export const isCursorTool = (id) => CUR.has(id);
export const isFreehand = (id) => TOOL_SPECS[id]?.pts === 'free';

// ── helpers ──────────────────────────────────────────────────────────────────
// mode: 'right' (a->edge through b, default), 'left' (edge->b through a,
// extend-left alone), 'both' (edge to edge). Boolean true = 'both'.
function rayEnd(a, b, pw, ph, both = false) {
  const mode = both === true ? 'both' : both === 'left' || both === 'both' ? both : 'right';
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) return { sx: a.x, sy: a.y, ex: b.x, ey: b.y };
  let kMax = mode === 'left' ? 1 : Infinity;
  let kMin = mode === 'right' ? 0 : -Infinity;
  if (Math.abs(dx) > 0.001) {
    const k1 = (pw - a.x) / dx; const k2 = (0 - a.x) / dx;
    kMax = Math.min(kMax, Math.max(k1, k2)); kMin = Math.max(kMin, Math.min(k1, k2));
  }
  if (Math.abs(dy) > 0.001) {
    const k1 = (ph - a.y) / dy; const k2 = (0 - a.y) / dy;
    kMax = Math.min(kMax, Math.max(k1, k2)); kMin = Math.max(kMin, Math.min(k1, k2));
  }
  if (!Number.isFinite(kMax)) kMax = 1;
  if (!Number.isFinite(kMin)) kMin = 0;
  if (mode === 'left') kMax = Math.min(kMax, 1);
  if (mode === 'right') kMin = Math.max(kMin, 0);
  return { sx: a.x + dx * kMin, sy: a.y + dy * kMin, ex: a.x + dx * kMax, ey: a.y + dy * kMax };
}

function touchRec(rec, key, val) { rec[key].push(val); }

function renderOne(g, d, ctx) {
  const { mk, line, addLabel, px, hexToRgba, pw, ph, fmt, fmtTime, intraday, preview, rec, series } = ctx;
  const color = d.color || TV_BLUE;
  const sw = Math.max(1, Math.min(4, Number(d.width) || 1));
  const dashRaw = d.lineStyle === 'dashed' ? '7 5' : d.lineStyle === 'dotted' ? '2 4' : '';
  const dash = preview ? '5 4' : dashRaw;
  const op = preview ? 0.85 : Math.max(0.05, Math.min(1, Number(d.opacity) || 1));
  const type = d.type;
  const A = (d.points || []).map(px);
  const PAL = ['#F23645', '#ff9800', '#fdc700', '#9ae600', '#089981', '#00bcd4', DRAWING_DEFAULT_COLOR, '#9c27b0', '#e91e63', '#00d5be'];
  const fibCol = (r) => fibLevelColor(r);
  const ratioTxt = (r) => (r === 0 ? '0' : r === 1 ? '1' : String(Number(r.toFixed(3))));
  // Extend-left/right (settings): stretch a segment's ends to the pane edge.
  const extSeg = (p1, p2) => {
    if (!d.extendLeft && !d.extendRight) return [p1, p2];
    const e = rayEnd(p1, p2, pw, ph, d.extendLeft && d.extendRight ? 'both' : d.extendLeft ? 'left' : 'right');
    return [
      d.extendLeft ? { x: e.sx, y: e.sy } : p1,
      d.extendRight ? { x: e.ex, y: e.ey } : p2,
    ];
  };
  const ok = (p) => p && p.x != null && p.y != null && Number.isFinite(p.x) && Number.isFinite(p.y);

  // primitive helpers (draw + record geometry) ────────────────────────────────
  const seg = (x1, y1, x2, y2, col = color, w = sw, extra = {}) => {
    if (![x1, y1, x2, y2].every(Number.isFinite)) return;
    g.appendChild(line(x1, y1, x2, y2, col, w, extra.dash ?? dash));
    touchRec(rec, 'segments', [x1, y1, x2, y2]);
    if (extra.dash) { /* explicit dash */ }
  };
  const segDash = (x1, y1, x2, y2, col = color, w = sw, dashArr = '4 3') => {
    if (![x1, y1, x2, y2].every(Number.isFinite)) return;
    g.appendChild(line(x1, y1, x2, y2, col, w, dashArr));
    touchRec(rec, 'segments', [x1, y1, x2, y2]);
  };
  const poly = (pts, { close = false, fill = null, col = color, w = sw, dashArr = null, opa = op, smooth = false } = {}) => {
    const usable = pts.filter(ok);
    if (usable.length < 2) return;
    let dAttr = '';
    if (smooth) {
      dAttr = `M${usable[0].x.toFixed(1)} ${usable[0].y.toFixed(1)}`;
      for (let i = 1; i < usable.length - 1; i += 1) {
        const mx = (usable[i].x + usable[i + 1].x) / 2; const my = (usable[i].y + usable[i + 1].y) / 2;
        dAttr += ` Q${usable[i].x.toFixed(1)} ${usable[i].y.toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)}`;
      }
      const lastP = usable[usable.length - 1];
      dAttr += ` L${lastP.x.toFixed(1)} ${lastP.y.toFixed(1)}`;
    } else {
      dAttr = usable.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
      if (close) dAttr += ' Z';
    }
    const el = mk('path', {
      d: dAttr, fill: fill || 'none', stroke: col, 'stroke-width': w, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', opacity: opa,
      ...((dashArr ?? dash) ? { 'stroke-dasharray': dashArr ?? dash } : {}),
    });
    g.appendChild(el);
    if (smooth && usable.length >= 3) {
      // Record the actual quadratic-bezier curve (sampled), not chords,
      // so curve/doubleCurve hit-testing follows the drawn bulge.
      let prev = usable[0];
      for (let i = 1; i < usable.length - 1; i += 1) {
        const ctrl = usable[i];
        const end = i === usable.length - 2 ? usable[usable.length - 1]
          : { x: (usable[i].x + usable[i + 1].x) / 2, y: (usable[i].y + usable[i + 1].y) / 2 };
        for (let sIdx = 1; sIdx <= 12; sIdx += 1) {
          const t = sIdx / 12; const u = 1 - t;
          const q = { x: u * u * prev.x + 2 * u * t * ctrl.x + t * t * end.x, y: u * u * prev.y + 2 * u * t * ctrl.y + t * t * end.y };
          touchRec(rec, 'segments', [prev.x, prev.y, q.x, q.y]);
          prev = q;
        }
      }
    } else {
      const loop = close ? usable.concat([usable[0]]) : usable;
      for (let i = 0; i < loop.length - 1; i += 1) touchRec(rec, 'segments', [loop[i].x, loop[i].y, loop[i + 1].x, loop[i + 1].y]);
    }
  };
  const rect = (x, y, w, h, { fill = null, stroke = color, sw: lw = sw, rx = 0, dashArr = null, opa = op } = {}) => {
    if (![x, y, w, h].every(Number.isFinite)) return;
    g.appendChild(mk('rect', { x, y, width: Math.max(0, w), height: Math.max(0, h), rx, fill: fill || 'none', stroke: stroke || 'none', 'stroke-width': lw, opacity: opa, ...((dashArr ?? dash) ? { 'stroke-dasharray': dashArr ?? dash } : {}) }));
    touchRec(rec, 'boxes', [x, y, w, h]);
  };
  const ellipse = (cx, cy, rx, ry, { fill = null, stroke = color, sw: lw = sw, opa = op, dashArr = null } = {}) => {
    if (![cx, cy, rx, ry].every(Number.isFinite) || rx <= 0 || ry <= 0) return;
    g.appendChild(mk('ellipse', { cx, cy, rx, ry, fill: fill || 'none', stroke: stroke || 'none', 'stroke-width': lw, opacity: opa, ...((dashArr ?? dash) ? { 'stroke-dasharray': dashArr ?? dash } : {}) }));
    touchRec(rec, 'boxes', [cx - rx, cy - ry, rx * 2, ry * 2]);
  };
  const arrowHead = (x1, y1, x2, y2, size = 9, col = color) => {
    const ang = Math.atan2(y2 - y1, x2 - x1);
    const p1 = { x: x2 - size * Math.cos(ang - 0.42), y: y2 - size * Math.sin(ang - 0.42) };
    const p2 = { x: x2 - size * Math.cos(ang + 0.42), y: y2 - size * Math.sin(ang + 0.42) };
    poly([{ x: x2, y: y2 }, p1, p2], { close: true, fill: col, col, w: 1 });
  };
  const arrowLine = (a, b, col = color, w = sw, size = 10) => {
    if (!ok(a) || !ok(b)) return;
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    const bx = b.x - size * 0.8 * Math.cos(ang); const by = b.y - size * 0.8 * Math.sin(ang);
    seg(a.x, a.y, bx, by, col, w);
    arrowHead(a.x, a.y, b.x, b.y, size, col);
  };
  const tag = (x, y, s, { col = color, align = 'right', bg = 'rgba(24,24,27,0.92)', size = 9.5, textCol = null } = {}) => {
    if (!s || d.showLabels === false) return;
    addLabel(g, x, y, String(s), { color: textCol || col, bg, align, size, pw, ph });
  };
  // Plain coloured text at the geometry (TradingView labels are not boxed).
  const fillRgba = (alpha) => hexToRgba(d.fillColor || color, alpha * (d.fillOpacity ?? 1));
  const plain = (x, y, s, { col = color, align = 'left', size = null, weight = 600 } = {}) => {
    if (preview || d.showLabels === false || s == null || s === '') return;
    const fs = d.fontSize ? Math.max(8, Math.min(48, Number(d.fontSize))) : (size || 11);
    // Keep labels inside the pane even when their anchor is off-screen.
    const estW = String(s).length * fs * 0.6;
    const cx = align === 'center' ? Math.max(estW / 2 + 2, Math.min(x, pw - estW / 2 - 2))
      : align === 'right' ? Math.max(estW + 2, Math.min(x, pw - 2))
        : Math.max(2, Math.min(x, pw - estW - 2));
    const cy = Math.max(fs, Math.min(y, ph - 2));
    const tx = mk('text', {
      x: cx, y: cy, fill: d.textColor || col, 'font-size': fs, 'font-family': ctx.font, 'font-weight': d.bold ? 700 : weight, opacity: d.textOpacity ?? 1,
      'text-anchor': align === 'right' ? 'end' : align === 'center' ? 'middle' : 'start',
      'paint-order': 'stroke', stroke: 'rgba(19,23,34,0.85)', 'stroke-width': 3, 'stroke-linejoin': 'round',
    });
    tx.textContent = String(s); g.appendChild(tx);
  };
  // "+ Add text" affordance / user text for channels and segments. The
  // affordance only shows while the drawing is selected (ctx.selected).
  const addTextAt = (x, y) => {
    if (preview) return;
    if (d.text && d.text.trim()) {
      pill(x, y, [d.text.trim()], { bg: 'rgba(19,23,34,0.85)', col: d.textColor || '#d1d4dc', align: 'center', size: 11, padX: 7, padY: 2, valign: 'bottom' });
    } else if (ctx.selected) {
      pill(x, y, ['+ Add text'], { bg: 'rgba(19,23,34,0.85)', col: '#d1d4dc', align: 'center', size: 11, padX: 7, padY: 2, valign: 'bottom' });
    }
  };
  const stats = (a, b) => {
    const diff = b.price - a.price;
    const pct = a.price ? (diff / a.price) * 100 : 0;
    const bars = Math.abs(Math.round((b.time - a.time) / Math.max(1, ctx.barSec())));
    const sign = diff >= 0 ? '+' : '-';
    return { diff, pct, bars, text: `${sign}${fmt(Math.abs(diff))} (${sign}${Math.abs(pct).toFixed(2)}%) · ${bars} bar${bars === 1 ? '' : 's'}` };
  };
  const badge = (cx, cy, label, { col = color, bg = col, textCol = '#fff', size = 10, minW = 0 } = {}) => {
    const w = Math.min(Math.max(0, pw - 4), Math.max(minW, String(label).length * (size * 0.62) + 12)); const h = size + 8;
    const x = Math.max(2, Math.min(cx - w / 2, pw - w - 2));
    const y = Math.max(2, Math.min(cy - h / 2, ph - h - 2));
    rect(x, y, w, h, { fill: bg, stroke: col, sw: 1, rx: 2, opa: 1 });
    const tx = mk('text', { x: x + w / 2, y: y + h / 2 + size * 0.36, fill: textCol, 'font-size': size, 'font-family': ctx.font, 'font-weight': 600, 'text-anchor': 'middle' });
    tx.textContent = String(label); g.appendChild(tx);
    return { x, y, w, h };
  };
  const pill = (x, y, lines, { bg = DRAWING_DEFAULT_COLOR, col = '#ffffff', align = 'center', size = 11.5, padX = 6, padY = 3, valign = 'middle', weight = 500, border = null, lh = 1.35 } = {}) => {
    if (d.showLabels === false) {
      return { bx: x, by: y, w: 0, h: 0 };
    }
    const arr = (Array.isArray(lines) ? lines : [lines]).map(String).filter((s) => s !== '');
    const tw = Math.max(10, ...arr.map((l) => l.length)) * size * 0.585;
    // Clamp the pill fully inside the pane (TV keeps labels visible at the
    // pane edge); on a pane narrower than the pill the text is squeezed to
    // fit via textLength instead of spilling outside the chart.
    const lay = pillLayout({ x, y, width: tw + padX * 2, height: arr.length * size * lh + padY * 2, align, valign, pw, ph, padX });
    const { bx, by, w, h } = lay;
    if (!preview) {
      g.appendChild(mk('rect', { x: bx, y: by, width: w, height: h, rx: 3, fill: bg, stroke: border || bg, 'stroke-width': border ? 1 : 0 }));
      arr.forEach((l, i) => {
        const tx = mk('text', {
          x: bx + w / 2, y: by + padY + size * lh * (i + 0.5) + size * 0.35, fill: col, 'font-size': size, 'font-family': ctx.font, 'font-weight': weight, 'text-anchor': 'middle',
          ...(lay.squeezed ? { textLength: lay.textWidth, lengthAdjust: 'spacingAndGlyphs' } : {}),
        });
        tx.textContent = l; g.appendChild(tx);
      });
    }
    touchRec(rec, 'boxes', [bx, by, w, h]);
    return { bx, by, w, h };
  };
  const noteBox = (x, y, text, { col = color, bg = hexToRgba(color, 0.18), align = 'left', size = 11.5, maxW = 190, fixedW = null, fixedH = null, fold = true } = {}) => {
    const lines = String(text || '').split('\n').slice(0, 8);
    const tw = Math.min(maxW, Math.max(34, ...lines.map((l) => l.length)) * (size * 0.58) + (fold ? 24 : 16));
    const lh = size + 4; const th = lines.length * lh + 12;
    const w = fixedW || tw; const h = fixedH || th;
    const bx = Math.max(2, Math.min(align === 'right' ? x - w : x, pw - w - 2));
    const by = Math.max(2, Math.min(y - h / 2, ph - h - 2));
    g.appendChild(mk('rect', { x: bx, y: by, width: w, height: h, rx: 4, fill: bg, stroke: col, 'stroke-width': 1, opacity: preview ? 0.85 : 1 }));
    touchRec(rec, 'boxes', [bx, by, w, h]);
    if (fold) g.appendChild(mk('path', { d: `M${bx + w - 12} ${by} L${bx + w} ${by + 12} L${bx + w} ${by} Z`, fill: col, opacity: 0.55 }));
    lines.forEach((ln, i) => {
      const fs = Math.max(9, Math.min(32, Math.round(Number(d.fontSize) || size)));
      const tx = mk('text', { x: bx + 8, y: by + 14 + i * lh, fill: d.textColor || '#f4f4f5', 'font-size': fs, 'font-family': ctx.font, 'font-weight': 500 });
      tx.textContent = ln; g.appendChild(tx);
    });
    return { x: bx, y: by, w, h };
  };

  // Text / anchored text block: light-gray 14px default, multi-line with
  // optional word wrap, background, border and alignment (settings Text tab).
  const drawTextBlock = (x, y, rawText) => {
    const fs = Math.max(8, Math.min(48, Number(d.fontSize) || TEXT_DEFAULT_SIZE));
    const lines = wrapTextLines(String(rawText || ''), { wrap: !!d.wordWrap, maxChars: 28 });
    const lh = fs * 1.3;
    const tw = Math.max(10, ...lines.map((l) => l.length)) * fs * 0.58;
    const align = d.textAlign || 'left';
    const bx = align === 'center' ? x - tw / 2 : align === 'right' ? x - tw : x;
    const by = y - fs;
    const pad = (d.showTextBg || d.showTextBorder) ? 6 : 0;
    if (d.showTextBg || d.showTextBorder) {
      g.appendChild(mk('rect', {
        x: bx - pad, y: by - pad, width: tw + pad * 2, height: lines.length * lh + pad * 2, rx: 4,
        fill: d.showTextBg ? hexToRgba(d.textBgColor || '#1e222d', 0.92) : 'none',
        stroke: d.showTextBorder ? (d.textBorderColor || TEXT_DEFAULT_COLOR) : 'none',
        'stroke-width': d.showTextBorder ? 1 : 0, opacity: op,
      }));
    }
    lines.forEach((ln, i) => {
      const tx = mk('text', {
        x: align === 'center' ? x : align === 'right' ? x : bx, y: by + fs + i * lh,
        fill: d.textColor || TEXT_DEFAULT_COLOR, 'font-size': fs,
        'font-weight': d.bold ? 700 : 500, 'font-style': d.italic ? 'italic' : 'normal',
        'font-family': ctx.font, 'text-anchor': align === 'center' ? 'middle' : align === 'right' ? 'end' : 'start',
        'paint-order': 'stroke', stroke: 'rgba(19,23,34,0.85)', 'stroke-width': 3, 'stroke-linejoin': 'round',
        opacity: op * (d.textOpacity ?? 1),
      });
      tx.textContent = ln; g.appendChild(tx);
    });
    touchRec(rec, 'boxes', [bx - pad, by - pad, tw + pad * 2, lines.length * lh + pad * 2]);
  };

  // Single-anchor line tools ───────────────────────────────────────────────────
  if (type === 'hline' || type === 'priceLine') {
    const p = A[0]; if (!ok(p)) return;
    g.appendChild(line(0, p.y, pw, p.y, color, sw, type === 'priceLine' && !d.lineStyle && !preview ? '4 4' : dash));
    touchRec(rec, 'segments', [0, p.y, pw, p.y]);
    // Axis label sits fully inside the pane: Price Line gets the blue label
    // with white text, Horizontal Line the grey TV label with white text.
    if (!preview) {
      const bg = type === 'priceLine' ? color : '#2a2e39';
      badge(pw - 30, p.y, fmt(d.points[0].price), { col: bg, bg, textCol: '#ffffff', minW: 56 });
    }
  } else if (type === 'horizontalRayLine') {
    const p = A[0]; if (!ok(p)) return;
    seg(p.x, p.y, pw, p.y);
  } else if (type === 'vline') {
    const p = A[0]; if (!ok(p)) return;
    seg(p.x, 0, p.x, ph);
    if (!preview) tag(Math.min(pw - 6, Math.max(64, p.x)), ph - 10, fmtTime(d.points[0].time, intraday), { align: 'right', size: 9.5 });
  } else if (type === 'crossLine') {
    const p = A[0]; if (!ok(p)) return;
    seg(0, p.y, pw, p.y); seg(p.x, 0, p.x, ph);
    if (!preview) badge(pw - 30, p.y, fmt(d.points[0].price), { col: '#2a2e39', bg: '#2a2e39', textCol: '#ffffff', minW: 56 });
  } else if (type === 'arrowMarkUp' || type === 'arrowMarkDown' || type === 'arrowMarkLeft' || type === 'arrowMarkRight') {
    const p = A[0]; if (!ok(p)) return;
    const L = 22 + sw * 4;
    const dir = type === 'arrowMarkUp' ? [0, -L] : type === 'arrowMarkDown' ? [0, L] : type === 'arrowMarkLeft' ? [-L, 0] : [L, 0];
    arrowLine({ x: p.x - dir[0] / 2, y: p.y - dir[1] / 2 }, { x: p.x + dir[0] / 2, y: p.y + dir[1] / 2 }, color, Math.max(2, sw), 11);
    touchRec(rec, 'points', [p.x, p.y]);
  } else if (type === 'flagMark') {
    const p = A[0]; if (!ok(p)) return;
    seg(p.x, p.y, p.x, p.y - 26, color, Math.max(1.5, sw));
    const w = Math.max(34, Math.min(110, String(d.text || 'Flag').length * 6.4 + 12));
    g.appendChild(mk('path', { d: `M${p.x} ${p.y - 26} L${p.x + w} ${p.y - 19} L${p.x} ${p.y - 11} Z`, fill: fillRgba( 0.9), stroke: color, 'stroke-width': 1 }));
    touchRec(rec, 'boxes', [p.x, p.y - 27, w, 16]);
    if (d.text) { const tx = mk('text', { x: p.x + 5, y: p.y - 16, fill: d.textColor || '#ffffff', 'font-size': Math.max(9, Math.min(16, Number(d.fontSize) || 10)), 'font-family': ctx.font, 'font-weight': 700 }); tx.textContent = d.text; g.appendChild(tx); }
  } else if (type === 'pin') {
    const p = A[0]; if (!ok(p)) return;
    g.appendChild(mk('path', { d: `M${p.x} ${p.y} C${p.x - 4} ${p.y - 10} ${p.x - 11} ${p.y - 15} ${p.x - 11} ${p.y - 24} A11 11 0 1 1 ${p.x + 11} ${p.y - 24} C${p.x + 11} ${p.y - 15} ${p.x + 4} ${p.y - 10} ${p.x} ${p.y} Z`, fill: fillRgba( 0.9), stroke: '#fff', 'stroke-width': 1.2 }));
    g.appendChild(mk('circle', { cx: p.x, cy: p.y - 24, r: 4, fill: '#fff' }));
    touchRec(rec, 'boxes', [p.x - 12, p.y - 36, 24, 36]);
    if (d.text) plain(p.x + 14, p.y - 30, d.text, { col: d.textColor || color, size: Number(d.fontSize) || 11 });
  } else if (type === 'comment') {
    const p = A[0]; if (!ok(p)) return;
    const b = noteBox(p.x, p.y - 10, d.text || 'Comment', { fold: false, maxW: 180 });
    g.appendChild(mk('path', { d: `M${p.x + 8} ${b.y + b.h} L${p.x + 14} ${b.y + b.h + 7} L${p.x + 20} ${b.y + b.h} Z`, fill: fillRgba( 0.18), stroke: color, 'stroke-width': 1 }));
    touchRec(rec, 'boxes', [b.x, b.y, b.w, b.h + 7]);
  } else if (type === 'priceLabel') {
    const p = A[0]; if (!ok(p)) return;
    const label = d.text && d.text.trim() ? d.text.trim() : fmt(d.points[0].price);
    segDash(0, p.y, pw, p.y, hexToRgba(color, 0.55), 1, '2 3');
    badge(pw - 30, p.y, label, { col: color, bg: color, textCol: '#fff', minW: 56 });
  } else if (type === 'table') {
    const p = A[0]; if (!ok(p)) return;
    const cells = String(d.text || 'Title|Value|A|B').split('|').map((s) => s.trim());
    const cols = 2; const rows = Math.max(1, Math.ceil(cells.length / cols));
    const q = A[1];
    const cw = q && ok(q) ? Math.max(44, Math.abs(q.x - p.x) / cols) : 78;
    const ch = q && ok(q) ? Math.max(18, Math.abs(q.y - p.y) / rows) : 24;
    const w = cw * cols; const h = ch * rows;
    rect(p.x, p.y, w, h, { fill: 'rgba(19,23,34,0.92)', stroke: color, sw: 1, rx: 4 });
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const x = p.x + c * cw; const y = p.y + r * ch;
        if (r > 0) { g.appendChild(line(x, y, x + cw, y, color, 0.7)); touchRec(rec, 'segments', [x, y, x + cw, y]); }
        if (c > 0) { g.appendChild(line(x, y, x, y + ch, color, 0.7)); touchRec(rec, 'segments', [x, y, x, y + ch]); }
        const tx = mk('text', { x: x + 6, y: y + ch / 2 + 4, fill: d.textColor || (r === 0 ? '#f4f4f5' : '#d1d4dc'), 'font-size': Math.max(9, Math.min(20, Number(d.fontSize) || 11)), 'font-family': ctx.font, 'font-weight': r === 0 ? 600 : 400 });
        tx.textContent = cells[r * cols + c] || ''; g.appendChild(tx);
      }
    }
  } else if (type === 'image') {
    const p = A[0]; if (!ok(p)) return;
    const url = String(d.text || '').trim();
    const w = 160; const h = 100;
    if (/^https?:\/\//i.test(url) || /^data:image\//i.test(url)) {
      const img = mk('image', { href: url, x: p.x - w / 2, y: p.y - h / 2, width: w, height: h, preserveAspectRatio: 'xMidYMid meet', opacity: preview ? 0.85 : 1 });
      g.appendChild(img);
      touchRec(rec, 'boxes', [p.x - w / 2, p.y - h / 2, w, h]);
      rect(p.x - w / 2, p.y - h / 2, w, h, { fill: 'none', stroke: hexToRgba(color, 0.5), sw: 1 });
    } else {
      rect(p.x - w / 2, p.y - h / 2, w, h, { fill: 'rgba(24,24,27,0.85)', stroke: color, sw: 1, rx: 4 });
      tag(p.x, p.y - 8, 'Image', { align: 'center', col: color });
      tag(p.x, p.y + 8, 'double-click to set URL', { align: 'center', col: '#a2a2aa', size: 8.5 });
      touchRec(rec, 'boxes', [p.x - w / 2, p.y - h / 2, w, h]);
    }
  } else if (type.startsWith('emoji')) {
    const p = A[0]; if (!ok(p)) return;
    const fs = Math.max(14, Math.min(64, (Number(d.fontSize) || 14) * 1.8));
    const tx = mk('text', { x: p.x, y: p.y + fs * 0.35, 'font-size': fs, 'text-anchor': 'middle', opacity: op });
    tx.textContent = d.text || TOOL_SPECS[type]?.glyph || '😀';
    g.appendChild(tx);
    touchRec(rec, 'boxes', [p.x - 14, p.y - 16, 28, 32]);
  } else if (type === 'anchoredText') {
    const p = A[0]; if (!ok(p)) return;
    g.appendChild(mk('circle', { cx: p.x, cy: p.y, r: 3, fill: d.textColor || TEXT_DEFAULT_COLOR }));
    drawTextBlock(p.x + 8, p.y - 8, d.text || 'Anchored text');
  } else if (type === 'note') {
    const p = A[0]; if (!ok(p)) return;
    noteBox(p.x + 6, p.y - 18, d.text || 'Note', { col: color });
  } else if (type === 'text') {
    const p = A[0]; if (!ok(p)) return;
    drawTextBlock(p.x, p.y, d.text || 'Text');
  } else if (type === 'anchoredVwap') {
    // Anchored VWAP from the anchor bar to the latest bar: hlc3
    // volume-weighted average with ±1σ (green) and ±2σ (faint) bands
    // tracking price; the anchor handle sits on the VWAP line itself.
    const p = A[0]; if (!ok(p)) return;
    const candles = ctx.candles || [];
    if (!candles.length) return;
    const seriesPts = anchoredVwapSeries(candles, d.points[0].time, { source: d.vwapSource || 'hlc3', offset: d.vwapOffset || 0 });
    if (!seriesPts.length) return;
    const bands = (Array.isArray(d.vwapBands) && d.vwapBands.length ? d.vwapBands
      : [1, 2, 3].map((mult) => ({ mult, visible: true }))).filter((b) => b.visible !== false);
    const bandPts = (mult, sign) => seriesPts.map((q) => px({ time: q.time, price: q.vwap + sign * mult * (q.sd || 0) })).filter(ok);
    const vwapPts = seriesPts.map((q) => px({ time: q.time, price: q.vwap })).filter(ok);
    const bandCols = [TV_UP, 'rgba(242, 54, 69, 0.55)', 'rgba(255, 152, 0, 0.55)'];
    bands.forEach((band, bi) => {
      const up = bandPts(band.mult, 1); const lo = bandPts(band.mult, -1);
      if (bi === 0 && up.length >= 2 && lo.length >= 2) {
        g.appendChild(mk('polygon', { points: up.concat(lo.slice().reverse()).map((q) => q.x.toFixed(1) + ',' + q.y.toFixed(1)).join(' '), fill: 'rgba(8, 153, 129, 0.07)' }));
        touchRec(rec, 'boxes', [up[0].x, Math.min(...up.map((q) => q.y)), up[up.length - 1].x - up[0].x, Math.max(...lo.map((q) => q.y)) - Math.min(...up.map((q) => q.y))]);
      }
      if (up.length >= 2) poly(up, { col: bandCols[bi] || bandCols[2], w: Math.max(1, sw - 0.3), opa: op });
      if (lo.length >= 2) poly(lo, { col: bandCols[bi] || bandCols[2], w: Math.max(1, sw - 0.3), opa: op });
    });
    if (vwapPts.length >= 2) poly(vwapPts, { col: color, w: Math.max(1.2, sw), opa: op });
    if (vwapPts.length) touchRec(rec, 'points', [vwapPts[0].x, vwapPts[0].y]);
    const lastV = vwapPts[vwapPts.length - 1];
    if (lastV && !preview) pill(pw - 4, lastV.y, [fmt(seriesPts[seriesPts.length - 1].vwap)], { bg: color, col: '#ffffff', align: 'right', size: 10.5, padX: 5, padY: 2 });
  } else if (type === 'anchoredText' || type === 'comment') {
    // handled above
  } else if (type === 'image') {
    // handled above
  }

  // Partial placement preview: multi-anchor tools whose renderer needs
  // every anchor (pitchforks, flatBottom, fib ext/channel/time, wedge,
  // pitchfan, rotated rect, triangle, arc/curve/doubleCurve,
  // parallelogram, patterns…) showed nothing after the first click.
  // Draw the placed anchors + hover as a dashed polyline until complete.
  if (preview) {
    const need = TOOL_SPECS[type]?.placementPts || TOOL_SPECS[type]?.pts;
    const have = A.filter(ok);
    if (typeof need === 'number' && need > 2 && have.length >= 2 && have.length < need) {
      poly(have, { col: color, w: Math.max(1.2, sw), dashArr: '5 4' });
      A.forEach((q) => { if (ok(q)) touchRec(rec, 'points', [q.x, q.y]); });
      return;
    }
  }

  // Two+ point tools ───────────────────────────────────────────────────────────
  const renderedSingle = type === 'hline' || type === 'priceLine' || type === 'horizontalRayLine' || type === 'vline' || type === 'crossLine'
    || type === 'arrowMarkUp' || type === 'arrowMarkDown' || type === 'arrowMarkLeft' || type === 'arrowMarkRight' || type === 'flagMark'
    || type === 'pin' || type === 'comment' || type === 'priceLabel' || type === 'table' || type === 'image' || type === 'anchoredText'
    || type === 'note' || type === 'text' || type === 'anchoredVwap' || type.startsWith('emoji');
  if (renderedSingle) {
    // already rendered in the single-anchor section above
  } else if (type === 'trend' || type === 'ray' || type === 'extendedLine' || type === 'infoLine' || type === 'trendAngle' || type === 'arrow' || type === 'arrowMarker' || type === 'horizontalSegment' || type === 'verticalRayLine' || type === 'verticalSegment') {
    if (!ok(A[0])) return;
    const a = A[0]; let b = A[1] || a;
    if (type === 'horizontalSegment') {
      b = { x: b.x, y: a.y }; seg(a.x, a.y, b.x, b.y, color, sw);
      addTextAt((a.x + b.x) / 2, a.y - 6);
    }
    else if (type === 'verticalSegment') { b = { x: a.x, y: b.y }; seg(a.x, a.y, b.x, b.y, color, sw); }
    else if (type === 'verticalRayLine') {
      const ey = b.y >= a.y ? ph : 0; seg(a.x, a.y, a.x, ey, color, sw);
    } else if (type === 'trend' || type === 'infoLine' || type === 'trendAngle') {
      if (type === 'trend' && (d.extendLeft || d.extendRight)) {
        const e = rayEnd(a, b, pw, ph, d.extendLeft && d.extendRight ? 'both' : d.extendLeft ? 'left' : 'right');
        const sx = d.extendLeft ? e.sx : a.x; const sy = d.extendLeft ? e.sy : a.y;
        const ex = d.extendRight ? e.ex : b.x; const ey = d.extendRight ? e.ey : b.y;
        seg(sx, sy, ex, ey, color, sw);
      } else seg(a.x, a.y, b.x, b.y, color, sw);
      if (type === 'trend' && !preview) {
        const mx = (a.x + b.x) / 2; const my = (a.y + b.y) / 2;
        if (d.middleLine) segDash(mx, 0, mx, ph, hexToRgba(color, 0.55), 1, '4 4');
        if (d.middlePoint) g.appendChild(mk('circle', { cx: mx, cy: my, r: 3.5, fill: '#131722', stroke: color, 'stroke-width': 1.5 }));
        if (d.priceLabels) {
          const alignRight = d.priceLabelAlign !== 'left';
          plain(alignRight ? b.x + 8 : a.x - 8, (alignRight ? b.y : a.y) - 6, fmt(d.points[alignRight ? 1 : 0].price), { col: color, size: 11, align: alignRight ? 'left' : 'right' });
          plain(alignRight ? a.x + 8 : b.x - 8, (alignRight ? a.y : b.y) - 6, fmt(d.points[alignRight ? 0 : 1].price), { col: color, size: 11, align: alignRight ? 'left' : 'right' });
        }
        if (d.showStats) tag(mx, Math.min(a.y, b.y) - 16, stats(d.points[0], d.points[1]).text, { align: 'center', col: color, size: 9.5 });
      }
      if (type === 'infoLine' && !preview) tag((a.x + b.x) / 2, Math.min(a.y, b.y) - 16, stats(d.points[0], d.points[1]).text, { align: 'center', col: color, size: 9.5 });
      if (type === 'trendAngle' && !preview) {
        const ang = Math.atan2(-(b.y - a.y), b.x - a.x) * 180 / Math.PI;
        // Horizontal reference + arc so the angle reads against the axis.
        segDash(a.x, a.y, a.x + Math.sign(b.x - a.x || 1) * 44, a.y, 'rgba(209,212,220,0.55)', 1, '3 3');
        const arcPts = [];
        const a0 = b.x >= a.x ? 0 : Math.PI;
        const a1 = Math.atan2(b.y - a.y, b.x - a.x);
        for (let i = 0; i <= 16; i += 1) { const t = a0 + ((a1 - a0) * i) / 16; arcPts.push({ x: a.x + 30 * Math.cos(t), y: a.y + 30 * Math.sin(t) }); }
        poly(arcPts, { col: color, w: 1, opa: op });
        plain(b.x + 8, b.y - 8, `${ang.toFixed(2)}°`, { col: color, size: 11 });
      }
    } else if (type === 'ray') {
      const e = rayEnd(a, b, pw, ph, !!d.extendLeft); seg(e.sx, e.sy, e.ex, e.ey, color, sw);
    } else if (type === 'extendedLine') {
      const e = rayEnd(a, b, pw, ph, true); seg(e.sx, e.sy, e.ex, e.ey, color, sw);
    } else if (type === 'arrowMarker') {
      const dx = b.x - a.x; const dy = b.y - a.y; const len = Math.hypot(dx, dy) || 1;
      const ux = dx / len; const uy = dy / len; const nx = -uy; const ny = ux;
      const hw = Math.max(5, sw * 3.2); const hl = Math.min(26, len * 0.45); const hh = Math.max(11, hw * 2.2);
      const bx = a.x + ux * (len - hl); const by = a.y + uy * (len - hl);
      poly([{ x: a.x + nx * hw, y: a.y + ny * hw }, { x: bx + nx * hw, y: by + ny * hw }, { x: bx + nx * hh, y: by + ny * hh }, b, { x: bx - nx * hh, y: by - ny * hh }, { x: bx - nx * hw, y: by - ny * hw }, { x: a.x - nx * hw, y: a.y - ny * hw }], { close: true, fill: color, col: color, w: 1 });
      if (!preview && d.text) tag(a.x - ux * 10, a.y - uy * 10, d.text, { align: ux >= 0 ? 'right' : 'left', col: color });
    } else if (type === 'arrow') {
      arrowLine(a, b, color, Math.max(1.5, sw), 12);
    }
  } else if (type === 'forecast') {
    // Forecast: curved (quarter-ellipse) arrow from source to target with
    // price+datetime labels (UTC, matching the chart clock), move/duration
    // label, and a SUCCESS/FAILURE pill once the deadline resolves.
    if (!ok(A[0]) || !ok(A[1]) || !d.points || !d.points[1]) return;
    const I = A[0]; const R = A[1];
    const BLUE = TV_BLUE; const fw = Math.max(1.6, sw);
    const arc = [];
    for (let i = 0; i <= 32; i += 1) { const ang = (i / 32) * (Math.PI / 2); arc.push({ x: I.x + (R.x - I.x) * Math.sin(ang), y: R.y + (I.y - R.y) * Math.cos(ang) }); }
    poly(arc, { col: BLUE, w: fw, opa: op });
    const pv = arc[arc.length - 2]; const angA = Math.atan2(R.y - pv.y, R.x - pv.x); const hs = Math.max(8, 4 * fw); const hw = hs * 0.42;
    const ax1 = R.x - hs * Math.cos(angA) + hw * Math.sin(angA); const ay1 = R.y - hs * Math.sin(angA) - hw * Math.cos(angA);
    const ax2 = R.x - hs * Math.cos(angA) - hw * Math.sin(angA); const ay2 = R.y - hs * Math.sin(angA) + hw * Math.cos(angA);
    g.appendChild(mk('polygon', { points: R.x + ',' + R.y + ' ' + ax1 + ',' + ay1 + ' ' + ax2 + ',' + ay2, fill: BLUE, stroke: BLUE, 'stroke-width': 1 }));
    ellipse(R.x, R.y, 3, 3, { fill: '#131722', stroke: BLUE, sw: 1.5 });
    const p0 = d.points[0]; const p1 = d.points[1];
    const dt = (t) => { const dd = new Date(t * 1000); const p2 = (n) => String(n).padStart(2, '0'); return dd.getUTCFullYear() + '-' + p2(dd.getUTCMonth() + 1) + '-' + p2(dd.getUTCDate()) + ' ' + p2(dd.getUTCHours()) + ':' + p2(dd.getUTCMinutes()); };
    const up = p1.price >= p0.price;
    if (!preview) {
      pill(I.x, I.y + (up ? 8 : -8), [fmt(p0.price), dt(p0.time)], { bg: 'rgba(22, 119, 255, 0.9)', col: '#ffffff', align: 'center', size: 11.5, padX: 6, padY: 3, valign: up ? 'top' : 'bottom', border: BLUE });
      const chg = p1.price - p0.price; const pct = p0.price ? (chg / p0.price) * 100 : 0;
      const lines = [(chg >= 0 ? '+' : '-') + fmt(Math.abs(chg)) + ' (' + (chg >= 0 ? '+' : '-') + Math.abs(pct).toFixed(2) + '%) in ' + durationText(p1.time - p0.time), fmt(p1.price) + ' ' + dt(p1.time)];
      const tb = pill(R.x, R.y + (up ? -8 : 8), lines, { bg: BLUE, col: '#ffffff', align: 'center', size: 11.5, padX: 6, padY: 3, valign: up ? 'bottom' : 'top', border: BLUE });
      const outcome = forecastOutcome(ctx.candles || [], p0, p1);
      if (outcome === 'success') pill(R.x, up ? tb.by - 4 : tb.by + tb.h + 4, ['✓ SUCCESS'], { bg: TV_UP, col: '#ffffff', align: 'center', size: 11.5, padX: 8, padY: 2, valign: up ? 'bottom' : 'top', weight: 700 });
      else if (outcome === 'failure') pill(R.x, up ? tb.by - 4 : tb.by + tb.h + 4, ['✕ FAILURE'], { bg: TV_DOWN, col: '#ffffff', align: 'center', size: 11.5, padX: 8, padY: 2, valign: up ? 'bottom' : 'top', weight: 700 });
    }
  } else if (type === 'projection') {
    // Altrady Projection: base line P0→P1 plus a circular sector of radius |P0P1| sweeping from P0→P1 to P0→P2,
    // filled with a blue→purple radial gradient and outlined along both sides and the arc.
    if (!ok(A[0]) || !ok(A[1])) return;
    const f = A[0]; const m = A[1];
    const PC = '#9598A1'; const pw2 = Math.max(1.6, sw);
    seg(f.x, f.y, m.x, m.y, PC, pw2, { dash: '' });
    if (!ok(A[2])) return;
    const c = A[2];
    const rad = Math.hypot(m.x - f.x, m.y - f.y);
    if (rad < 2) return;
    const a0 = Math.atan2(m.y - f.y, m.x - f.x);
    let da = Math.atan2(c.y - f.y, c.x - f.x) - a0;
    while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI;
    const arc = []; const steps = 32;
    for (let i = 0; i <= steps; i += 1) { const ang = a0 + (da * i) / steps; arc.push({ x: f.x + rad * Math.cos(ang), y: f.y + rad * Math.sin(ang) }); }
    const gid = 'proj-' + String(d.id || 'x').replace(/[^a-z0-9]/gi, '') + '-' + Math.round(f.x) + '-' + Math.round(f.y) + '-' + Math.round(rad);
    let grad = null;
    try {
      grad = mk('radialGradient', { id: gid, gradientUnits: 'userSpaceOnUse', cx: f.x, cy: f.y, r: rad });
      grad.appendChild(mk('stop', { offset: '0%', 'stop-color': DRAWING_DEFAULT_COLOR, 'stop-opacity': preview ? 0.14 : 0.24 }));
      grad.appendChild(mk('stop', { offset: '100%', 'stop-color': '#9c27b0', 'stop-opacity': preview ? 0.14 : 0.24 }));
    } catch { grad = null; }
    const pts = [f].concat(arc);
    g.appendChild(mk('polygon', { points: pts.map((q) => q.x.toFixed(1) + ',' + q.y.toFixed(1)).join(' '), fill: grad ? 'url(#' + gid + ')' : 'rgba(22, 119, 255, 0.2)' }));
    if (grad) g.appendChild(grad);
    const edge = arc[arc.length - 1];
    touchRec(rec, 'points', [edge.x, edge.y]);
    touchRec(rec, 'boxes', [Math.min(f.x, m.x, edge.x), Math.min(f.y, m.y, edge.y), Math.abs(Math.max(f.x, m.x, edge.x) - Math.min(f.x, m.x, edge.x)), Math.abs(Math.max(f.y, m.y, edge.y) - Math.min(f.y, m.y, edge.y))]);
    seg(f.x, f.y, edge.x, edge.y, PC, pw2, { dash: '' });
    poly(arc, { col: PC, w: pw2, opa: op });
    for (let i = 0; i < arc.length - 1; i += 1) touchRec(rec, 'segments', [arc[i].x, arc[i].y, arc[i + 1].x, arc[i + 1].y]);
  } else if (type === 'parallelChannel' || type === 'priceChannelLine' || type === 'parallelStraightLine') {
    // Three distinct channel tools (they used to share one renderer):
    //  - Parallel Channel: finite channel, tinted fill, dashed midline.
    //  - Price Channel Line: three parallels extended across the pane
    //    (upper/middle/lower), no fill, no closed ends.
    //  - Parallel Line: two extended parallels, no midline, no fill.
    // The third click sets the width: the far boundary is the base line
    // translated by the perpendicular offset through that point.
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    const c = ok(A[2]) ? A[2] : { x: b.x, y: b.y + 60 };
    const ch = parallelChannelCorners(a, b, c);
    const ext = (p1, p2) => rayEnd(p1, p2, pw, ph, true);
    if (type === 'parallelChannel') {
      const [ea, eb] = extSeg(ch.a, ch.b);
      const [ea2, eb2] = extSeg(ch.a2, ch.b2);
      const [emA, emB] = extSeg(ch.midA, ch.midB);
      g.appendChild(mk('polygon', { points: [ea, eb, eb2, ea2].map((q) => q.x + ',' + q.y).join(' '), fill: fillRgba( preview ? 0.08 : 0.16) }));
      touchRec(rec, 'boxes', [Math.min(ea.x, eb.x, ea2.x, eb2.x), Math.min(ea.y, eb.y, ea2.y, eb2.y), Math.abs(Math.max(ea.x, eb.x, ea2.x, eb2.x) - Math.min(ea.x, eb.x, ea2.x, eb2.x)), Math.abs(Math.max(ea.y, eb.y, ea2.y, eb2.y) - Math.min(ea.y, eb.y, ea2.y, eb2.y))]);
      seg(ea.x, ea.y, eb.x, eb.y, color, Math.max(1.5, sw));
      seg(ea2.x, ea2.y, eb2.x, eb2.y, color, Math.max(1.5, sw));
      segDash(emA.x, emA.y, emB.x, emB.y, hexToRgba(color, 0.85), 1, '5 4');
      addTextAt((ch.midA.x + ch.midB.x) / 2, (ch.midA.y + ch.midB.y) / 2 - 6);
    } else if (type === 'priceChannelLine') {
      const e1 = ext(ch.a, ch.b); seg(e1.sx, e1.sy, e1.ex, e1.ey, color, Math.max(1.5, sw));
      const e2 = ext(ch.a2, ch.b2); seg(e2.sx, e2.sy, e2.ex, e2.ey, color, Math.max(1.5, sw));
      const e3 = ext(ch.midA, ch.midB); seg(e3.sx, e3.sy, e3.ex, e3.ey, color, Math.max(1.2, sw));
      addTextAt((ch.midA.x + ch.midB.x) / 2, (ch.midA.y + ch.midB.y) / 2 - 6);
    } else {
      const e1 = ext(ch.a, ch.b); seg(e1.sx, e1.sy, e1.ex, e1.ey, color, Math.max(1.5, sw));
      const e2 = ext(ch.a2, ch.b2); seg(e2.sx, e2.sy, e2.ex, e2.ey, color, Math.max(1.5, sw));
      addTextAt((ch.a.x + ch.b2.x) / 2, (ch.a.y + ch.b2.y) / 2 - 6);
    }
  } else if (type === 'flatBottom') {
    // Flat Top/Bottom: one slanted boundary (a-b), one flat boundary at the
    // third point's price spanning the same x-range, fill between.
    if (!ok(A[0]) || !ok(A[1]) || !ok(A[2])) return;
    const a = A[0]; const b = A[1]; const c = A[2];
    const [ea, eb] = extSeg(a, b);
    const x1 = Math.min(ea.x, eb.x); const x2 = Math.max(ea.x, eb.x);
    g.appendChild(mk('polygon', { points: ea.x + ',' + ea.y + ' ' + eb.x + ',' + eb.y + ' ' + eb.x + ',' + c.y + ' ' + ea.x + ',' + c.y, fill: fillRgba( preview ? 0.07 : 0.16) }));
    touchRec(rec, 'boxes', [x1, Math.min(ea.y, eb.y, c.y), x2 - x1, Math.abs(Math.max(ea.y, eb.y, c.y) - Math.min(ea.y, eb.y, c.y))]);
    seg(ea.x, ea.y, eb.x, eb.y, color, Math.max(1.5, sw));
    seg(x1, c.y, x2, c.y, color, Math.max(1.5, sw));
    addTextAt((x1 + x2) / 2, Math.min(a.y, b.y, c.y) - 6);
  } else if (type === 'disjointAngle') {
    // Disjoint Channel: two independent trend lines (4 anchors), tinted fill
    // between them, ends not joined. Lines may converge/diverge freely.
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    const c = ok(A[2]) ? A[2] : { x: a.x, y: a.y + 60 };
    const dpt = ok(A[3]) ? A[3] : { x: c.x + (b.x - a.x), y: c.y + (b.y - a.y) };
    const [ea, eb] = extSeg(a, b);
    const [ec, ed] = extSeg(c, dpt);
    g.appendChild(mk('polygon', { points: [ea, eb, ed, ec].map((q) => q.x + ',' + q.y).join(' '), fill: fillRgba( preview ? 0.06 : 0.14) }));
    touchRec(rec, 'boxes', [Math.min(ea.x, eb.x, ec.x, ed.x), Math.min(ea.y, eb.y, ec.y, ed.y), Math.abs(Math.max(ea.x, eb.x, ec.x, ed.x) - Math.min(ea.x, eb.x, ec.x, ed.x)), Math.abs(Math.max(ea.y, eb.y, ec.y, ed.y) - Math.min(ea.y, eb.y, ec.y, ed.y))]);
    seg(ea.x, ea.y, eb.x, eb.y, color, Math.max(1.5, sw));
    seg(ec.x, ec.y, ed.x, ed.y, color, Math.max(1.5, sw));
    addTextAt((a.x + b.x + c.x + dpt.x) / 4, (a.y + b.y + c.y + dpt.y) / 4 - 6);
  } else if (type === 'regressionTrend') {
    // Regression Trend: least-squares line over the anchored bar range with
    // ±2σ bands (blue upper / red lower tint). Handles are tied to the
    // channel ends (see handlePointsFor) and resize the range.
    if (!ok(A[0]) || !ok(A[1])) return;
    const candles = ctx.candles || [];
    const t0 = Math.min(d.points[0].time, d.points[1].time); const t1 = Math.max(d.points[0].time, d.points[1].time);
    const inRange = candles.filter((c) => c.time >= t0 && c.time <= t1);
    const reg = inRange.length >= 3 ? regressionChannel(inRange, 2) : null;
    if (reg) {
      const midPts = reg.points.map((q) => px({ time: q.time, price: q.mid })).filter(ok);
      const upPts = reg.points.map((q) => px({ time: q.time, price: q.upper })).filter(ok);
      const dnPts = reg.points.map((q) => px({ time: q.time, price: q.lower })).filter(ok);
      if (midPts.length >= 2 && upPts.length >= 2 && dnPts.length >= 2) {
        g.appendChild(mk('polygon', { points: upPts.concat(midPts.slice().reverse()).map((q) => q.x + ',' + q.y).join(' '), fill: 'rgba(22, 119, 255, 0.10)' }));
        g.appendChild(mk('polygon', { points: midPts.concat(dnPts.slice().reverse()).map((q) => q.x + ',' + q.y).join(' '), fill: 'rgba(242, 54, 69, 0.10)' }));
        touchRec(rec, 'boxes', [midPts[0].x, Math.min(...upPts.map((q) => q.y)), midPts[midPts.length - 1].x - midPts[0].x, Math.max(...dnPts.map((q) => q.y)) - Math.min(...upPts.map((q) => q.y))]);
        poly(upPts, { col: TV_BLUE, w: Math.max(1.2, sw) });
        poly(dnPts, { col: TV_DOWN, w: Math.max(1.2, sw) });
        poly(midPts, { col: color, w: Math.max(1.5, sw) });
        touchRec(rec, 'points', [midPts[0].x, midPts[0].y]);
        touchRec(rec, 'points', [midPts[midPts.length - 1].x, midPts[midPts.length - 1].y]);
      }
    } else {
      seg(A[0].x, A[0].y, A[1].x, A[1].y, color, sw);
      if (!preview) plain((A[0].x + A[1].x) / 2, Math.min(A[0].y, A[1].y) - 8, 'Regression Trend · select at least 3 bars', { col: '#d1d4dc', align: 'center', size: 10.5 });
    }
  } else if (type === 'pitchfork' || type === 'schiffPitchfork' || type === 'modifiedSchiffPitchfork' || type === 'insidePitchfork') {
    // Andrews pitchfork family: red median, blue outer tines through the
    // tine pivots, green inner (warning) lines halfway to the median,
    // tinted bands, red connector between the tine pivots. The variants
    // differ only in median origin / tine placement (pitchforkConstruction).
    if (!ok(A[0]) || !ok(A[1]) || !ok(A[2])) return;
    const P0 = A[0]; const P1 = A[1]; const P2 = A[2];
    const { origin: O, medianEnd: M, tine1: S1, tine2: S2 } = pitchforkConstruction(type, P0, P1, P2);
    const dx = M.x - O.x; const dy = M.y - O.y;
    if (Math.hypot(dx, dy) < 2) return;
    const fwd = (start) => { const e = rayEnd(start, { x: start.x + dx, y: start.y + dy }, pw, ph, false); return { x: e.ex, y: e.ey }; };
    const eM = fwd(O); const e1 = fwd(S1); const e2 = fwd(S2);
    const inner1 = mid(S1, M); const inner2 = mid(S2, M);
    const ei1 = fwd(inner1); const ei2 = fwd(inner2);
    g.appendChild(mk('polygon', { points: [S1, e1, eM, M].map((q) => q.x + ',' + q.y).join(' '), fill: 'rgba(22, 119, 255, 0.08)' }));
    g.appendChild(mk('polygon', { points: [M, eM, e2, S2].map((q) => q.x + ',' + q.y).join(' '), fill: 'rgba(8, 153, 129, 0.08)' }));
    touchRec(rec, 'boxes', [Math.min(P0.x, P1.x, P2.x, e1.x, e2.x), Math.min(P0.y, P1.y, P2.y, e1.y, e2.y), Math.abs(Math.max(P0.x, P1.x, P2.x, e1.x, e2.x) - Math.min(P0.x, P1.x, P2.x, e1.x, e2.x)), Math.abs(Math.max(P0.y, P1.y, P2.y, e1.y, e2.y) - Math.min(P0.y, P1.y, P2.y, e1.y, e2.y))]);
    seg(inner1.x, inner1.y, ei1.x, ei1.y, TV_UP, Math.max(1, sw - 0.2));
    seg(inner2.x, inner2.y, ei2.x, ei2.y, TV_UP, Math.max(1, sw - 0.2));
    seg(S1.x, S1.y, e1.x, e1.y, TV_BLUE, Math.max(1.4, sw));
    seg(S2.x, S2.y, e2.x, e2.y, TV_BLUE, Math.max(1.4, sw));
    seg(P1.x, P1.y, P2.x, P2.y, TV_DOWN, Math.max(1.2, sw));
    seg(O.x, O.y, eM.x, eM.y, TV_DOWN, Math.max(1.6, sw));
    touchRec(rec, 'points', [O.x, O.y]);
  } else if (type === 'pitchfan') {
    // Pitchfan: rays from the handle pivot through the quartile/median/end
    // points of the tine-pivot chord, filled wedges, red median + connector.
    if (!ok(A[0]) || !ok(A[1]) || !ok(A[2])) return;
    const p0 = A[0]; const p1 = A[1]; const p2 = A[2];
    const mp = mid(p1, p2);
    const half = { x: (p2.x - p1.x) / 2, y: (p2.y - p1.y) / 2 };
    const lvl = (v, h) => ({ x: mp.x + half.x * v * h, y: mp.y + half.y * v * h });
    const ext = (pt) => { const e = rayEnd(p0, pt, pw, ph, false); return { x: e.ex, y: e.ey }; };
    [1, -1].forEach((h) => {
      let W = ext(mp);
      [[0.5, '#00bcd4'], [1, TV_BLUE]].forEach(([v, col]) => {
        const far = ext(lvl(v, h));
        g.appendChild(mk('polygon', { points: p0.x + ',' + p0.y + ' ' + W.x + ',' + W.y + ' ' + far.x + ',' + far.y, fill: hexToRgba(col, preview ? 0.06 : 0.16) }));
        touchRec(rec, 'segments', [p0.x, p0.y, far.x, far.y]);
        W = far;
      });
    });
    seg(p1.x, p1.y, p2.x, p2.y, TV_DOWN, Math.max(1.5, sw), { dash: '' });
    const med = ext(mp); seg(p0.x, p0.y, med.x, med.y, TV_DOWN, Math.max(1.5, sw), { dash: '' });
    [[0.5, '#00bcd4'], [1, TV_BLUE]].forEach(([v, col]) => {
      [1, -1].forEach((h) => { const far = ext(lvl(v, h)); seg(p0.x, p0.y, far.x, far.y, col, Math.max(1.4, sw), { dash: '' }); });
    });
  } else if (type === 'fib') {
    // Fib Retracement: Altrady defaults 0-1 + 1.618/2.618/3.618/4.236,
    // per-level colour/width/style/visibility/label-mode, translucent
    // bands, labels outside the left edge, extend L/R, reverse, trend line.
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    let x1 = Math.min(a.x, b.x); let x2 = Math.max(a.x, b.x);
    if (x2 - x1 < 2) return;
    if (d.fibExtend || d.fibExtendLeft) x1 = 0;
    if (d.fibExtend || d.fibExtendRight) x2 = pw;
    const levels = (normalizeFibLevels(d.fibLevels) || normalizeFibLevels(d.levels) || defaultFibLevels())
      .filter((l) => l.visible !== false);
    const p0 = d.fibReverse ? d.points[1].price : d.points[0].price;
    const p1 = d.fibReverse ? d.points[0].price : d.points[1].price;
    const y0 = d.fibReverse ? b.y : a.y; const y1 = d.fibReverse ? a.y : b.y;
    const lvls = levels.map((l) => ({ ...l, price: p0 + (p1 - p0) * l.ratio, y: y0 + (y1 - y0) * l.ratio }))
      .sort((u, v) => u.ratio - v.ratio);
    if (d.showBandBg !== false) {
      for (let i = 0; i < lvls.length - 1; i += 1) {
        const yy0 = lvls[i].y; const yy1 = lvls[i + 1].y;
        g.appendChild(mk('rect', { x: x1, y: Math.min(yy0, yy1), width: x2 - x1, height: Math.abs(yy1 - yy0), fill: hexToRgba(lvls[i + 1].color, preview ? 0.06 : 0.13) }));
        touchRec(rec, 'boxes', [x1, Math.min(yy0, yy1), x2 - x1, Math.abs(yy1 - yy0)]);
      }
    }
    const labelPos = d.labelsPosition || 'left';
    for (const lv of lvls) {
      const dashArr = preview ? dash : (lv.style === 'dashed' ? '7 5' : lv.style === 'dotted' ? '2 4' : '');
      seg(x1, lv.y, x2, lv.y, lv.color, lv.ratio === 0 || lv.ratio === 1 ? Math.max(1.4, lv.width) : Math.max(1, lv.width), { dash: dashArr });
      const mode = lv.labelMode || 'text';
      if (mode !== 'none' && (d.showLevels !== false || d.showPrices !== false)) {
        const parts = [];
        if (mode !== 'price' && d.showLevels !== false) parts.push(ratioTxt(lv.ratio));
        if (mode !== 'ratio' && d.showPrices !== false) parts.push(`(${fmt(lv.price)})`);
        if (parts.length) {
          const place = fibLabelPlacement(labelPos, x1, x2);
          // Keep outside labels on-canvas when the drawing hugs the edge.
          const lx = place.align === 'right' && place.x < 64 ? x1 + 4 : place.x;
          const align = place.align === 'right' && place.x < 64 ? 'left' : place.align;
          plain(lx, lv.y - 4, parts.join(' '), { col: d.textColor || lv.color, size: d.fontSize || 11, align });
        }
      }
    }
    if (d.showTrendLine !== false) {
      const ts = d.trendLineStyle || 'dashed';
      segDash(a.x, a.y, b.x, b.y, d.trendLineColor || '#787b86', d.trendLineWidth || 2,
        ts === 'solid' ? '' : ts === 'dotted' ? '2 4' : '7 5');
    }
  } else if (type === 'fibonacciLine') {
    // Fib Channel: diagonal parallels at fib offsets of the third point,
    // extended past the base edge, ratio + price labels, filled bands.
    if (!ok(A[0]) || !ok(A[1]) || !ok(A[2])) return;
    const a = A[0]; const b = A[1]; const c = A[2];
    const offx = c.x - a.x; const offy = c.y - a.y;
    const at = (r) => ({ p1: { x: a.x + offx * r, y: a.y + offy * r }, p2: { x: b.x + offx * r, y: b.y + offy * r } });
    const lvObjs = (normalizeFibLevels(d.fibLevels) || defaultLevelsFor(type)).filter((l) => l.visible !== false);
    const lv = lvObjs.map((l) => l.ratio);
    for (let i = 0; i < lv.length - 1; i += 1) {
      const L1 = at(lv[i]); const L2 = at(lv[i + 1]);
      g.appendChild(mk('polygon', { points: L1.p1.x + ',' + L1.p1.y + ' ' + L1.p2.x + ',' + L1.p2.y + ' ' + L2.p2.x + ',' + L2.p2.y + ' ' + L2.p1.x + ',' + L2.p1.y, fill: hexToRgba(fibCol(lv[i + 1]), preview ? 0.05 : 0.11) }));
      touchRec(rec, 'boxes', [Math.min(L1.p1.x, L2.p2.x), Math.min(L1.p1.y, L2.p2.y), Math.abs(L2.p2.x - L1.p1.x), Math.abs(L2.p2.y - L1.p1.y)]);
    }
    lv.forEach((r) => {
      const L = at(r); const col = lvObjs.find((l) => l.ratio === r)?.color || fibCol(r);
      const e = rayEnd(L.p1, L.p2, pw, ph, false);
      const lvObj = lvObjs.find((l) => l.ratio === r);
      seg(L.p1.x, L.p1.y, e.ex, e.ey, col, lvObj?.width || (r === 0 || r === 1 ? Math.max(1.5, sw) : Math.max(1, sw)),
        { dash: preview ? dash : lvObj?.style === 'dashed' ? '7 5' : lvObj?.style === 'dotted' ? '2 4' : '' });
      const price = d.points[0].price + (d.points[2].price - d.points[0].price) * r;
      const lm = lvObj?.labelMode || 'text';
      if (lm !== 'none' && d.showLabels !== false) {
        plain(L.p1.x - 6, L.p1.y - 4, lm === 'price' ? fmt(price) : lm === 'ratio' ? ratioTxt(r) : `${ratioTxt(r)} (${fmt(price)})`, { col, size: d.fontSize || 11, align: 'right' });
      }
    });
    segDash(a.x, a.y, c.x, c.y, 'rgba(209,212,220,0.5)', 1, '3 3');
  } else if (type === 'fibonacciExtension') {
    // Trend-Based Fib Extension: levels projected from the third point by
    // fib multiples of the first leg, extending right, ratio + price labels.
    if (!ok(A[0]) || !ok(A[1]) || !ok(A[2])) return;
    const a = A[0]; const b = A[1]; const c = A[2];
    segDash(a.x, a.y, b.x, b.y, 'rgba(209,212,220,0.7)', 1.2, '4 3');
    segDash(b.x, b.y, c.x, c.y, 'rgba(209,212,220,0.7)', 1.2, '4 3');
    const leg = d.points[1].price - d.points[0].price;
    const lvls = (normalizeFibLevels(d.fibLevels) || defaultLevelsFor(type)).filter((l) => l.visible !== false)
      .map((l) => ({ r: l.ratio, color: l.color, width: l.width, style: l.style, labelMode: l.labelMode, price: d.points[2].price + leg * l.ratio, y: c.y + (b.y - a.y) * l.ratio }));
    for (let i = 0; i < lvls.length - 1; i += 1) {
      const y0 = lvls[i].y; const y1 = lvls[i + 1].y;
      g.appendChild(mk('rect', { x: c.x, y: Math.min(y0, y1), width: Math.max(0, pw - c.x), height: Math.abs(y1 - y0), fill: hexToRgba(fibCol(lvls[i + 1].r), preview ? 0.05 : 0.11) }));
      touchRec(rec, 'boxes', [c.x, Math.min(y0, y1), Math.max(0, pw - c.x), Math.abs(y1 - y0)]);
    }
    lvls.forEach((lv) => {
      const col = lv.color || fibCol(lv.r);
      seg(c.x, lv.y, pw, lv.y, col, lv.width || (lv.r === 1 || lv.r === 0 ? Math.max(1.3, sw) : Math.max(1, sw)),
        { dash: preview ? dash : lv.style === 'dashed' ? '7 5' : lv.style === 'dotted' ? '2 4' : '' });
      const lm = lv.labelMode || 'text';
      if (lm !== 'none' && d.showLabels !== false) {
        plain(c.x - 6, lv.y - 4, lm === 'price' ? fmt(lv.price) : lm === 'ratio' ? ratioTxt(lv.r) : `${ratioTxt(lv.r)} (${fmt(lv.price)})`, { col, size: d.fontSize || 11, align: 'right' });
      }
    });
  } else if (type === 'fibTimeZone' || type === 'trendBasedFibTime') {
    // Fib Time Zone: verticals at fib multiples of the 0->1 interval,
    // labels along the bottom. Trend-Based Fib Time: fractional
    // coefficients measured from the third point (never rounded to whole
    // steps — that collapsed the lines onto each other).
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    const trend = type === 'trendBasedFibTime';
    let baseT = d.points[0].time;
    const stepT = d.points[1].time - d.points[0].time;
    if (trend) {
      if (!ok(A[2])) return;
      segDash(a.x, a.y, b.x, b.y, '#787b86', Math.max(1.3, sw), '5 3');
      segDash(b.x, b.y, A[2].x, A[2].y, '#787b86', Math.max(1.3, sw), '5 3');
      baseT = d.points[2].time;
    } else {
      segDash(a.x, a.y, b.x, b.y, '#787b86', 1, '4 3');
    }
    if (Math.abs(stepT) < 1) return;
    if (!trend) {
      FIB_TIME_COEFFS.forEach((v, i) => {
        const x = ctx.xForTime(baseT + v * stepT);
        if (x == null || !Number.isFinite(x) || x < -2 || x > pw + 2) return;
        const col = v === 0 ? '#787b86' : TV_BLUE;
        seg(x, 0, x, ph, col, Math.max(1.2, sw), { dash: '' });
        plain(x + 3, ph - 8, String(v), { col, size: 11 });
        void i;
      });
    } else {
      let prevX = null;
      FIB_TIME_TREND_COEFFS.forEach((cf, i) => {
        const x = ctx.xForTime(baseT + cf * stepT);
        if (x == null || !Number.isFinite(x)) return;
        const col = PAL[i % PAL.length];
        if (prevX != null) {
          const bx = Math.min(prevX, x); const bw = Math.abs(x - prevX);
          g.appendChild(mk('rect', { x: bx, y: 0, width: bw, height: ph, fill: hexToRgba(col, preview ? 0.03 : 0.09), opacity: op }));
          touchRec(rec, 'boxes', [bx, 0, bw, ph]);
        }
        prevX = x;
        if (x < -2 || x > pw + 2) return;
        seg(x, 0, x, ph, col, Math.max(1.2, sw), { dash: '' });
        plain(x + 3, ph - 8, String(cf), { col, size: 11 });
      });
    }
  } else if (type === 'fibonacciSpeedResistanceFan') {
    // Fib Speed Resistance Fan: rays from the origin through fib price
    // levels of the opposite corner, filled wedges, ratio labels where the
    // rays cross the corner's vertical.
    if (!ok(A[0]) || !ok(A[1])) return;
    const P0 = A[0]; const P1 = A[1];
    if (Math.abs(P1.x - P0.x) < 2 || Math.abs(P1.y - P0.y) < 2) return;
    const levelY = (v) => P0.y + (P1.y - P0.y) * v;
    const far = (v) => { const e = rayEnd(P0, { x: P1.x, y: levelY(v) }, pw, ph, false); return { x: e.ex, y: e.ey }; };
    for (let i = 0; i < SPEED_FAN_LEVELS.length - 1; i += 1) {
      const f1 = far(SPEED_FAN_LEVELS[i]); const f2 = far(SPEED_FAN_LEVELS[i + 1]);
      g.appendChild(mk('polygon', { points: P0.x + ',' + P0.y + ' ' + f1.x + ',' + f1.y + ' ' + f2.x + ',' + f2.y, fill: hexToRgba(PAL[(i + 1) % PAL.length], preview ? 0.05 : 0.16) }));
    }
    rect(Math.min(P0.x, P1.x), Math.min(P0.y, P1.y), Math.abs(P1.x - P0.x), Math.abs(P1.y - P0.y), { fill: 'none', stroke: 'rgba(120,123,134,0.55)', sw: 1, dashArr: '3 3' });
    SPEED_FAN_LEVELS.forEach((v, i) => {
      const col = v === 0 || v === 1 ? '#787b86' : PAL[i % PAL.length];
      const e = rayEnd(P0, { x: P1.x, y: levelY(v) }, pw, ph, false);
      seg(e.sx, e.sy, e.ex, e.ey, col, Math.max(1.3, sw), { dash: '' });
      seg(P0.x, levelY(v), P1.x, levelY(v), 'rgba(22,119,255,0.35)', 1, { dash: '' });
      plain(P1.x + 6, levelY(v) + 4, ratioTxt(v), { col, size: 11 });
    });
  } else if (type === 'fibonacciCircle') {
    // Fibonacci Circles: concentric ellipses (circles in bar/price space)
    // inscribed in the anchor bounding box, ratio labels, filled bands.
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    const cx = (a.x + b.x) / 2; const cy = (a.y + b.y) / 2;
    const rx = Math.abs(b.x - a.x) / 2; const ry = Math.abs(b.y - a.y) / 2;
    if (rx < 2 || ry < 2) return;
    const rs = FIB.slice(1);
    rs.forEach((r, i) => {
      const col = PAL[i % PAL.length];
      ellipse(cx, cy, rx * r, ry * r, { fill: hexToRgba(col, preview ? 0.03 : 0.06), stroke: col, sw: Math.max(1.2, sw) });
      plain(cx + rx * r * 0.72 + 3, cy - ry * r * 0.72, ratioTxt(r), { col, size: 10.5 });
    });
  } else if (type === 'fibSpeedResistanceArcs') {
    // Fib Speed Resistance Arcs: semicircular arcs centred on the first
    // anchor, radii at fib multiples of the anchor distance, bulging
    // toward the second anchor, filled bands, labels along the radius.
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    const baseR = dist(a, b);
    if (baseR < 2) return;
    const dir = Math.atan2(b.y - a.y, b.x - a.x);
    for (let i = ARC_LEVELS.length - 1; i >= 0; i -= 1) {
      const r = ARC_LEVELS[i];
      const col = PAL[i % PAL.length];
      const outer = semicirclePoints(a, baseR * r, dir);
      const innerR = i > 0 ? baseR * ARC_LEVELS[i - 1] : 0;
      if (innerR > 0) {
        const inner = semicirclePoints(a, innerR, dir).reverse();
        g.appendChild(mk('polygon', { points: outer.concat(inner).map((q) => q.x.toFixed(1) + ',' + q.y.toFixed(1)).join(' '), fill: hexToRgba(col, preview ? 0.04 : 0.12) }));
      }
      poly(outer, { col, w: Math.max(1.3, sw), opa: op });
      plain(a.x + baseR * r * Math.cos(dir) + 4, a.y + baseR * r * Math.sin(dir) - 4, ratioTxt(r), { col, size: 10.5 });
    }
    segDash(a.x, a.y, b.x, b.y, 'rgba(209,212,220,0.55)', 1, '3 3');
  } else if (type === 'fibonacciSpiral') {
    // Fibonacci Spiral: one continuous golden spiral centred on the first
    // anchor through the second, with a horizontal radius line.
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    const pts = spiralPoints(a, b, Math.hypot(pw, ph) * 1.6);
    if (pts.length < 2) return;
    poly(pts, { col: '#00bcd4', w: Math.max(1.4, sw), opa: op });
    seg(a.x, a.y, pw, a.y, 'rgba(0,188,212,0.55)', 1, { dash: '' });
    ellipse(a.x, a.y, 3, 3, { fill: '#00bcd4', stroke: '#00bcd4', sw: 1 });
  } else if (type === 'fibWedge') {
    // Fib Wedge: sector from the apex sweeping toward the third click,
    // concentric arc levels with filled annular bands and ratio labels.
    if (!ok(A[0]) || !ok(A[1]) || !ok(A[2])) return;
    const a = A[0]; const b = A[1]; const c = A[2];
    const dAB = dist(a, b);
    if (dAB < 2) return;
    const { from, to } = sectorSweep(a, b, c);
    const midAng = (from + to) / 2;
    seg(a.x, a.y, b.x, b.y, '#787b86', Math.max(1.6, sw), { dash: '' });
    seg(a.x, a.y, a.x + dAB * Math.cos(to), a.y + dAB * Math.sin(to), '#787b86', Math.max(1.6, sw), { dash: '' });
    const LV = FIB.slice(1);
    for (let i = LV.length - 1; i >= 0; i -= 1) {
      const r = LV[i];
      const col = fibCol(r);
      const R = dAB * r; const Rprev = i > 0 ? dAB * LV[i - 1] : 0;
      if (Rprev > 0) {
        const outer = arcPoints(a, R, from, to); const inner = arcPoints(a, Rprev, from, to).reverse();
        g.appendChild(mk('polygon', { points: outer.concat(inner).map((q) => q.x.toFixed(1) + ',' + q.y.toFixed(1)).join(' '), fill: hexToRgba(col, preview ? 0.05 : 0.15) }));
      }
      poly(arcPoints(a, R, from, to), { col, w: Math.max(1.5, sw), opa: op });
      plain(a.x + R * Math.cos(midAng), a.y + R * Math.sin(midAng) + 4, ratioTxt(r), { col, size: 11, align: 'center' });
    }
    touchRec(rec, 'points', [a.x + dAB * Math.cos(to), a.y + dAB * Math.sin(to)]);
  } else if (type === 'gannFan') {
    // Gann Fan: rays from the origin at Gann ratios of the 1x1 line.
    // 8/1 is steepest, 1/8 shallowest; labels sit where each ray crosses
    // the anchor box edge.
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    if (dist(a, b) < 2) return;
    const rays = gannFanRays(a, b);
    const cols = ['#F23645', '#e91e63', '#9c27b0', DRAWING_DEFAULT_COLOR, '#00bcd4', '#089981', '#4caf50', '#ff9800', '#F23645'];
    const far = (ray) => { const e = rayEnd(a, ray.end, pw, ph, false); return { x: e.ex, y: e.ey }; };
    rays.forEach((ray, i) => {
      if (i < rays.length - 1) {
        const f1 = far(ray); const f2 = far(rays[i + 1]);
        g.appendChild(mk('polygon', { points: a.x + ',' + a.y + ' ' + f1.x + ',' + f1.y + ' ' + f2.x + ',' + f2.y, fill: hexToRgba(cols[i], preview ? 0.04 : 0.1) }));
      }
    });
    rays.forEach((ray, i) => {
      const f = far(ray);
      seg(a.x, a.y, f.x, f.y, cols[i], ray.ratio === 1 ? Math.max(1.6, sw) : Math.max(1.2, sw), { dash: '' });
      plain(ray.end.x + 4, ray.end.y + 4, ray.label, { col: cols[i], size: 11 });
    });
  } else if (type === 'tvGannBox') {
    // Gann Box: horizontal + vertical levels labelled on all four sides,
    // filled cells, no diagonals.
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    const x1 = Math.min(a.x, b.x); const x2 = Math.max(a.x, b.x);
    const y1 = Math.min(a.y, b.y); const y2 = Math.max(a.y, b.y);
    const w = x2 - x1; const h = y2 - y1;
    if (w < 3 || h < 3) return;
    for (let i = 0; i < GANN_BOX_LEVELS.length - 1; i += 1) {
      for (let j = 0; j < GANN_BOX_LEVELS.length - 1; j += 1) {
        if ((i + j) % 2 === 0) continue;
        g.appendChild(mk('rect', {
          x: x1 + w * GANN_BOX_LEVELS[i], y: y1 + h * GANN_BOX_LEVELS[j],
          width: w * (GANN_BOX_LEVELS[i + 1] - GANN_BOX_LEVELS[i]),
          height: h * (GANN_BOX_LEVELS[j + 1] - GANN_BOX_LEVELS[j]),
          fill: fillRgba( preview ? 0.03 : 0.07),
        }));
      }
    }
    rect(x1, y1, w, h, { fill: 'none', stroke: '#787b86', sw: Math.max(1.2, sw) });
    GANN_BOX_LEVELS.forEach((r, i) => {
      const col = r === 0 || r === 1 ? '#787b86' : PAL[i % PAL.length];
      if (r > 0 && r < 1) {
        seg(x1, y1 + h * r, x2, y1 + h * r, col, Math.max(1.1, sw));
        seg(x1 + w * r, y1, x1 + w * r, y2, col, Math.max(1, sw - 0.2));
      }
      const txt = ratioTxt(r);
      plain(x1 - 4, y1 + h * r + 4, txt, { col, size: 10.5, align: 'right' });
      plain(x2 + 4, y1 + h * r + 4, txt, { col, size: 10.5, align: 'left' });
      plain(x1 + w * r, y1 - 5, txt, { col, size: 10.5, align: 'center' });
      plain(x1 + w * r, y2 + 14, txt, { col, size: 10.5, align: 'center' });
    });
  } else if (type === 'gannSquareFixed') {
    // Gann Square Fixed (catalog): P1 anchor corner, P2 inside controls
    // scale at the fixed 1/3 ratio, square far larger than the drag box
    // and mirrored into the drag quadrant. Brown anchor-side / teal
    // far-side fill, H/V level lines + ratio labels, orange centre cross
    // and concentric arcs concave to the anchor, fan diagonals from the
    // anchor. Level rows / reverse / background come from settings.
    if (!ok(A[0]) || !ok(A[1])) return;
    const geo = gannSquareFixedGeometry(A[0], A[1], { reverse: !!d.fibReverse });
    if (geo.side < 3) return;
    const { anchor, far, xL, xR, yT, yB, sx, sy } = geo;
    const bgAlpha = preview ? 0.08 : 0.2;
    if (d.showBandBg !== false) {
      const tri = (pts, fill) => {
        g.appendChild(mk('polygon', {
          points: pts.map((q) => q.x.toFixed(1) + ',' + q.y.toFixed(1)).join(' '), fill,
        }));
        touchRec(rec, 'boxes', [xL, yT, geo.side, geo.side]);
      };
      tri(geo.fillAnchor, hexToRgba(d.fillColor || '#795548', bgAlpha * (d.fillOpacity != null ? Math.min(1, (d.fillOpacity || 0.2) / 0.2) : 1)));
      tri(geo.fillFar, hexToRgba('#089981', preview ? 0.05 : 0.12));
    }
    rect(xL, yT, geo.side, geo.side, { fill: 'none', stroke: '#787b86', sw: 1.2 });
    const cid = 'gsf-' + String(d.id || 'x').replace(/[^a-z0-9]/gi, '') + '-' + Math.round(xL) + '-' + Math.round(yT);
    const cp = mk('clipPath', { id: cid }); cp.appendChild(mk('rect', { x: xL, y: yT, width: geo.side, height: geo.side })); g.appendChild(cp);
    const cg = mk('g', { 'clip-path': `url(#${cid})` }); g.appendChild(cg);
    const clipLine = (x1, y1, x2, y2, col, w, opacity = 0.9, dashArr = '') => {
      cg.appendChild(mk('line', {
        x1, y1, x2, y2, stroke: col, 'stroke-width': w, opacity,
        ...(dashArr ? { 'stroke-dasharray': dashArr } : {}),
      }));
      touchRec(rec, 'segments', [x1, y1, x2, y2]);
    };
    // Fan diagonals from the anchor (cyan/green/teal/red/yellow cycle).
    const fanCols = ['#00bcd4', '#4caf50', '#089981', '#F23645', '#fdc700'];
    geo.fans.forEach((ray, i) => {
      clipLine(anchor.x, anchor.y, ray.end.x, ray.end.y, fanCols[i % fanCols.length],
        ray.ratio === 1 ? Math.max(1.6, sw) : Math.max(1, sw), 0.85);
    });
    // Concentric orange arcs centred on the anchor (concave to it).
    geo.arcs.forEach((arc) => {
      const pts = [];
      for (let k = 0; k <= 24; k += 1) {
        const ang = (Math.PI / 2) * (k / 24);
        pts.push({ x: anchor.x + sx * arc.radius * Math.cos(ang), y: anchor.y + sy * arc.radius * Math.sin(ang) });
      }
      cg.appendChild(mk('path', {
        d: pts.map((q, k) => `${k === 0 ? 'M' : 'L'}${q.x.toFixed(1)} ${q.y.toFixed(1)}`).join(' '),
        fill: 'none', stroke: '#ff9800', 'stroke-width': Math.max(1.2, sw), opacity: 0.95,
      }));
      touchRec(rec, 'segments', [arc.start.x, arc.start.y, arc.end.x, arc.end.y]);
    });
    // H/V level lines + ratio labels; extension levels (>1) run beyond
    // the far edge across the pane when enabled in settings.
    const levelRows = normalizeFibLevels(d.fibLevels) || normalizeFibLevels(d.levels) || defaultLevelsFor(type);
    const dashFor = (style) => (style === 'dashed' ? '7 5' : style === 'dotted' ? '2 4' : '');
    for (const lv of levelRows) {
      if (lv.visible === false) continue;
      const r = lv.ratio;
      const lx = anchor.x + sx * geo.side * r;
      const ly = anchor.y + sy * geo.side * r;
      const centre = r === 0.5;
      const col = centre ? '#ff9800' : lv.color;
      const w = centre ? Math.max(1.6, sw) : Math.max(1, lv.width || 1);
      if (r <= 1) {
        clipLine(lx, yT, lx, yB, col, w, 0.9, dashFor(lv.style));
        clipLine(xL, ly, xR, ly, col, w, 0.9, dashFor(lv.style));
      } else {
        seg(lx, Math.min(anchor.y, ly), lx, Math.max(anchor.y, ly), col, w, { dash: dashFor(lv.style) });
        seg(Math.min(anchor.x, lx), ly, Math.max(anchor.x, lx), ly, col, w, { dash: dashFor(lv.style) });
      }
      if (lv.labelMode !== 'none') {
        plain(lx, anchor.y - sy * 6, ratioTxt(r), { col, size: 10.5, align: 'center' });
        plain(anchor.x - sx * 6, ly + 4, ratioTxt(r), { col, size: 10.5, align: sx > 0 ? 'right' : 'left' });
      }
    }
    // Orange centre cross (also the 0.5 level, drawn last so it reads).
    clipLine(geo.centre.x, yT, geo.centre.x, yB, '#ff9800', Math.max(1.6, sw), 0.95);
    clipLine(xL, geo.centre.y, xR, geo.centre.y, '#ff9800', Math.max(1.6, sw), 0.95);
    void far;
  } else if (type === 'gannSquare') {
    // Gann Square (non-fixed): freely resizable rectangle, handles at
    // opposite corners, arcs/fan/grid from the first-clicked corner.
    // Distinct from Square Fixed above (fixed ratio, P2 inside).
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    const xL = Math.min(a.x, b.x); const xR = Math.max(a.x, b.x);
    const yT = Math.min(a.y, b.y); const yB = Math.max(a.y, b.y);
    const w = xR - xL; const h = yB - yT;
    if (w < 3 || h < 3) return;
    const ox = a.x;
    const oy = a.y;
    const sx = ox === xL ? 1 : -1;
    const sy = oy === yT ? 1 : -1;
    rect(xL, yT, w, h, { fill: fillRgba( preview ? 0.03 : 0.05), stroke: '#787b86', sw: 1.2 });
    const cid = 'gsc-' + String(d.id || 'x').replace(/[^a-z0-9]/gi, '') + '-' + Math.round(xL) + '-' + Math.round(yT);
    const cp = mk('clipPath', { id: cid }); cp.appendChild(mk('rect', { x: xL, y: yT, width: w, height: h })); g.appendChild(cp);
    const cg = mk('g', { 'clip-path': `url(#${cid})` }); g.appendChild(cg);
    const maxR = Math.hypot(w, h);
    for (let i = 8; i >= 1; i -= 1) {
      const rr = (maxR * i) / 8;
      const col = PAL[i % PAL.length];
      const pts = [];
      for (let k = 0; k <= 24; k += 1) {
        const ang = (Math.PI / 2) * (k / 24);
        pts.push({ x: ox + sx * rr * Math.cos(ang), y: oy + sy * rr * Math.sin(ang) });
      }
      cg.appendChild(mk('path', {
        d: `M${ox} ${oy} ` + pts.map((q) => `L${q.x.toFixed(1)} ${q.y.toFixed(1)}`).join(' ') + ' Z',
        fill: hexToRgba(col, preview ? 0.03 : 0.07),
      }));
      cg.appendChild(mk('path', {
        d: pts.map((q, k) => `${k === 0 ? 'M' : 'L'}${q.x.toFixed(1)} ${q.y.toFixed(1)}`).join(' '),
        fill: 'none', stroke: col, 'stroke-width': Math.max(1.2, sw), opacity: 0.95,
      }));
      touchRec(rec, 'segments', [ox, oy, ox + sx * rr, oy]);
    }
    // Fan rays at Gann ratios from the origin corner.
    gannFanRays({ x: ox, y: oy }, { x: ox + sx * w, y: oy + sy * h }).forEach((ray, i) => {
      const col = PAL[i % PAL.length];
      cg.appendChild(mk('line', { x1: ox, y1: oy, x2: ray.end.x, y2: ray.end.y, stroke: col, 'stroke-width': Math.max(1, sw), opacity: 0.85 }));
      touchRec(rec, 'segments', [ox, oy, ray.end.x, ray.end.y]);
    });
    GANN_SQUARE_LEVELS.forEach((f, i) => {
      const col = PAL[i % PAL.length];
      cg.appendChild(mk('line', { x1: xL + w * f, y1: yT, x2: xL + w * f, y2: yB, stroke: col, 'stroke-width': 1, opacity: 0.8 }));
      cg.appendChild(mk('line', { x1: xL, y1: yT + h * f, x2: xR, y2: yT + h * f, stroke: col, 'stroke-width': 1, opacity: 0.8 }));
      touchRec(rec, 'segments', [xL + w * f, yT, xL + w * f, yB]);
      touchRec(rec, 'segments', [xL, yT + h * f, xR, yT + h * f]);
    });
    plain(xL, yT - 6, '0', { col: '#d1d4dc', size: 10.5 });
    plain(xR, yT - 6, '1', { col: '#d1d4dc', size: 10.5, align: 'right' });
    plain(xL, yB + 14, '1', { col: '#d1d4dc', size: 10.5 });
    plain(xR, yB + 14, '0', { col: '#d1d4dc', size: 10.5, align: 'right' });
    } else if (type === 'headAndShoulders') {
    // Altrady: 7 anchors — [start, Left Shoulder, trough1, Head, trough2, Right Shoulder, end].
    const P = A.filter(ok);
    if (P.length < 2) return;
    const col = '#089981';
    const fillCol = 'rgba(8, 153, 129, 0.15)';
    const inter = (p1, p2, p3, p4) => {
      const o = p2.x - p1.x; const i = p2.y - p1.y; const a = p4.x - p3.x; const s = p4.y - p3.y; const l = o * s - i * a;
      if (Math.abs(l) < 1e-6) return null;
      const c = ((p1.y - p3.y) * a - (p1.x - p3.x) * s) / l; const u = ((p1.y - p3.y) * o - (p1.x - p3.x) * i) / l;
      return u >= -1e-9 && u <= 1 + 1e-9 ? { x: p1.x + (p2.x - p1.x) * c, y: p1.y + (p2.y - p1.y) * c } : null;
    };
    const leftC = P.length >= 5 ? inter(P[2], P[4], P[0], P[1]) : null;
    const rightC = P.length >= 7 ? inter(P[2], P[4], P[5], P[6]) : null;
    const tris = [];
    if (P.length >= 5) tris.push([P[2], P[3], P[4]]);
    if (leftC) tris.push([leftC, P[1], P[2]]);
    if (rightC) tris.push([P[4], P[5], rightC]);
    tris.forEach((tri) => {
      g.appendChild(mk('polygon', { points: tri.map((q) => q.x + ',' + q.y).join(' '), fill: fillCol }));
      for (let i = 0; i < tri.length; i += 1) { const q = tri[i]; const n2 = tri[(i + 1) % tri.length]; touchRec(rec, 'segments', [q.x, q.y, n2.x, n2.y]); }
    });
    poly(P, { col, w: Math.max(1.6, sw), opa: op });
    if (P.length >= 5) {
      const yOn = (q1, q2, x) => (q1.x === q2.x ? q1.y : q1.y + ((q2.y - q1.y) * (x - q1.x)) / (q2.x - q1.x));
      const nL = leftC || { x: 0, y: yOn(P[2], P[4], 0) };
      const nR = rightC || { x: pw, y: yOn(P[2], P[4], pw) };
      segDash(nL.x, nL.y, nR.x, nR.y, col, Math.max(1, sw), preview ? '5 4' : '2 4');
    }
    if (!preview) {
      [[1, 'Left Shoulder'], [3, 'Head'], [5, 'Right Shoulder']].forEach(([idx, label]) => {
        if (!P[idx]) return;
        const above = labelAbove(P, idx);
        plain(P[idx].x, P[idx].y + (above ? -8 : 16), label, { col, size: 11.5, align: 'center' });
      });
    }
  } else if (type === 'threeDrives') {
    // Three Drives: 7 vertices (start + 3 drives with corrections), purple
    // zigzag, dotted connectors between drive extremes with extension
    // ratio labels, no numbered vertex labels.
    const P = A.filter(ok);
    if (P.length < 2) return;
    const col = '#9c27b0';
    poly(P, { col, w: Math.max(1.6, sw), opa: op });
    const prices = (d.points || []).map((q) => Number(q && q.price));
    threeDrivesRatios(prices).forEach(({ from, to, value }) => {
      if (!P[from] || !P[to]) return;
      segDash(P[from].x, P[from].y, P[to].x, P[to].y, col, 1, '2 4');
      if (!preview && Number.isFinite(value)) {
        pill((P[from].x + P[to].x) / 2, (P[from].y + P[to].y) / 2, [String(Math.round(value * 100) / 100)], { bg: col, col: '#ffffff', align: 'center', size: 11, padX: 6, padY: 3 });
      }
    });
  } else if (type === 'trianglePattern') {
    // Triangle Pattern: A-B-C-D zigzag with the converging A-C / B-D lines
    // projected to their apex; the dotted filled triangle sits between the
    // pattern edge and the apex on whichever side they converge.
    const P = A.filter(ok);
    if (P.length < 2) return;
    const col = '#9c27b0';
    let wedge = null;
    if (P.length === 4) {
      const [n, r, o, i] = P;
      if (Math.abs(o.x - n.x) >= 1 && Math.abs(i.x - r.x) >= 1) {
        const a1 = (o.y - n.y) / (o.x - n.x); const a2 = (i.y - r.y) / (i.x - r.x);
        if (Math.abs(a1 - a2) >= 1e-6) {
          const apexX = (r.y - n.y + (n.x * a1 - r.x * a2)) / (a1 - a2);
          const apex = { x: apexX, y: n.y + (apexX - n.x) * a1 };
          const maxX = Math.max(n.x, r.x, o.x, i.x);
          const minX = Math.min(n.x, r.x, o.x, i.x);
          if (apexX > maxX) wedge = [{ x: maxX, y: n.y + (maxX - n.x) * a1 }, { x: maxX, y: r.y + (maxX - r.x) * a2 }, apex];
          else if (apexX < minX) wedge = [{ x: minX, y: n.y + (minX - n.x) * a1 }, { x: minX, y: r.y + (minX - r.x) * a2 }, apex];
        }
      }
    }
    if (wedge) {
      g.appendChild(mk('polygon', { points: wedge.map((q) => q.x + ',' + q.y).join(' '), fill: 'rgba(156, 39, 176, 0.15)', stroke: col, 'stroke-width': Math.max(1.2, sw), 'stroke-dasharray': '2 3' }));
      for (let i = 0; i < 3; i += 1) { const q = wedge[i]; const n2 = wedge[(i + 1) % 3]; touchRec(rec, 'segments', [q.x, q.y, n2.x, n2.y]); }
      touchRec(rec, 'boxes', [Math.min(...wedge.map((q) => q.x)), Math.min(...wedge.map((q) => q.y)), Math.abs(Math.max(...wedge.map((q) => q.x)) - Math.min(...wedge.map((q) => q.x))), Math.abs(Math.max(...wedge.map((q) => q.y)) - Math.min(...wedge.map((q) => q.y)))]);
    }
    poly(P, { col, w: Math.max(1.6, sw), opa: op });
    if (!preview) P.forEach((q, i) => {
      const above = labelAbove(P, i);
      plain(q.x, q.y + (above ? -8 : 16), 'ABCD'[i] || '', { col, size: 12, align: 'center', weight: 700 });
    });
  } else if (type === 'xabcd' || type === 'cypherPattern' || type === 'abcd') {
    // Harmonic patterns — XABCD and Cypher are different constructions:
    //  - XABCD: filled triangles X-A-B and B-C-D, dotted X-D / A-C / B-D.
    //  - Cypher: filled bowtie X-A-C and X-C-D sharing the X-C diagonal,
    //    dotted X-D and A-C.
    //  - ABCD: green zigzag, dotted A-C / B-D, no fill.
    // Letter labels are plain text at the vertices; ratio pills sit on the
    // dotted connectors.
    const P = A.filter(ok);
    if (P.length < 2) return;
    const isX = type !== 'abcd';
    const col = isX ? TV_BLUE : TV_UP;
    const fillC = isX ? 'rgba(22, 119, 255, 0.15)' : null;
    const prices = (d.points || []).map((q) => Number(q && q.price));
    const tri = (idxs) => {
      if (!fillC || idxs.some((i) => !P[i])) return;
      g.appendChild(mk('polygon', { points: idxs.map((i) => P[i].x + ',' + P[i].y).join(' '), fill: fillC }));
      touchRec(rec, 'boxes', [Math.min(...idxs.map((i) => P[i].x)), Math.min(...idxs.map((i) => P[i].y)), Math.abs(Math.max(...idxs.map((i) => P[i].x)) - Math.min(...idxs.map((i) => P[i].x))), Math.abs(Math.max(...idxs.map((i) => P[i].y)) - Math.min(...idxs.map((i) => P[i].y)))]);
    };
    if (type === 'xabcd') { tri([0, 1, 2]); tri([2, 3, 4]); }
    else if (type === 'cypherPattern') { tri([0, 1, 3]); tri([0, 3, 4]); }
    poly(P, { col, w: Math.max(1.6, sw), opa: op });
    patternRatios(type, prices).forEach(({ from, to, value }) => {
      if (!P[from] || !P[to]) return;
      segDash(P[from].x, P[from].y, P[to].x, P[to].y, col, 1, '1.5 2.5');
      if (!preview && Number.isFinite(value)) {
        pill((P[from].x + P[to].x) / 2, (P[from].y + P[to].y) / 2, [String(Math.round(value * 1000) / 1000)], { bg: col, col: '#ffffff', align: 'center', size: 11, padX: 5, padY: 3 });
      }
    });
    const labels = isX ? ['X', 'A', 'B', 'C', 'D'] : ['A', 'B', 'C', 'D'];
    if (!preview) P.forEach((q, i) => {
      if (i >= labels.length) return;
      const above = labelAbove(P, i);
      plain(q.x, q.y + (above ? -8 : 16), labels[i], { col, size: 12, align: 'center', weight: 700 });
    });
  } else if (type === 'fiveWaves' || type === 'threeWaves' || type === 'elliottTriangleWave' || type === 'elliottDoubleCombo' || type === 'elliottTripleCombo' || type === 'eightWaves' || type === 'anyWaves') {
    // Elliott waves: plain zigzag + parenthesised labels at the wave
    // endpoints (start unlabelled), above peaks / below troughs. No boxes,
    // no fill, no extra labels.
    const P = A.filter(ok);
    if (P.length < 2) return;
    const col = color;
    const labels = type === 'anyWaves' ? P.slice(1).map((_, i) => String(i + 1)) : (ELLIOTT_LABELS[type] || []);
    poly(P, { col, w: Math.max(1.7, sw), opa: op });
    if (!preview) {
      P.forEach((q, i) => {
        if (i === 0) return;
        const txt = labels[i - 1]; if (!txt) return;
        const above = labelAbove(P, i);
        plain(q.x, q.y + (above ? -10 : 22), `(${txt})`, { col, size: 15, align: 'center', weight: 500 });
        touchRec(rec, 'boxes', [q.x - 18, q.y + (above ? -28 : 6), 36, 22]);
      });
    }
  } else if (type === 'cyclicLines') {
    // Altrady Cyclic Lines: vertical lines at every cycle-width step in bar-index space (default light blue), dashed guide between anchors.
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    const dt = d.points[1].time - d.points[0].time;
    if (Math.abs(dt) < 1) return;
    segDash(a.x, a.y, b.x, b.y, '#808080', 1, preview ? '5 4' : '5 2');
    for (let k = -400; k <= 400; k += 1) {
      const x = ctx.xForTime(d.points[0].time + k * dt);
      if (!Number.isFinite(x)) continue;
      if (x < -2 || x > pw + 2) { if ((dt > 0 && x > pw + 2) || (dt < 0 && x < -2)) break; continue; }
      seg(x, 0, x, ph, color, sw);
    }
  } else if (type === 'timeCycles') {
    // Altrady Time Cycles: a row of adjacent upward semicircles (domes) one cycle-width wide, baseline at the first anchor's level.
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    const xA = Math.min(a.x, b.x); const xB = Math.max(a.x, b.x);
    const w = xB - xA; if (w < 2) return;
    const r = w / 2;
    seg(0, a.y, pw, a.y, 'rgba(209,212,220,0.45)', 1, { dash: '' });
    const kMin = Math.floor(-xA / w) - 1; const kMax = Math.ceil((pw - xA) / w) + 1;
    for (let k = kMin; k <= kMax; k += 1) {
      const x0 = xA + k * w; const cx = x0 + r;
      const pts = [];
      for (let i = 0; i <= 32; i += 1) { const ang = Math.PI + (Math.PI * i) / 32; pts.push({ x: cx + r * Math.cos(ang), y: a.y + r * Math.sin(ang) }); }
      g.appendChild(mk('polygon', { points: pts.map((q) => q.x.toFixed(1) + ',' + q.y.toFixed(1)).join(' '), fill: 'rgba(8, 153, 129, 0.30)', stroke: '#089981', 'stroke-width': Math.max(1.2, sw), opacity: preview ? 0.7 : 1 }));
      for (let i = 0; i < pts.length - 1; i += 1) touchRec(rec, 'segments', [pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y]);
    }
  } else if (type === 'sineLine') {
    // Sine Line: repeating sine across the pane; A and B are adjacent
    // trough/peak (half a period apart), so period = 2|Δx| and the wave
    // passes through both anchors.
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    const u = Math.abs(b.x - a.x); if (u < 0.5) return;
    const dy = b.y - a.y; const p = 2 * u;
    const h = a.x - Math.ceil(a.x / p) * p;
    const pts = [];
    const stepPx = Math.max(1, u / 30);
    for (let x = h; x <= pw + stepPx; x += stepPx) {
      pts.push({ x, y: a.y + dy / 2 + Math.sin(((x - h) * Math.PI) / u - Math.PI / 2) * (dy / 2) });
    }
    poly(pts, { col: TV_UP, w: Math.max(1.5, sw), opa: op });
  } else if (type === 'longPosition' || type === 'shortPosition') {
    // Long/Short Position: entry/target/stop by click order (never
    // re-sorted), faint profit/risk zones, solid level lines and TV pills:
    // Target | diff (pct) ticks | Amount, LONG/SHORT qty @ entry | R:R |
    // PnL, Stop | diff (pct) ticks | Amount.
    if (!ok(A[0]) || !ok(A[1]) || !ok(A[2])) return;
    const a = A[0]; const b = A[1]; const c = A[2];
    const long = type === 'longPosition';
    const p = d.points || [];
    if (p.length < 3) return;
    const entry = Number(p[0].price); const target = Number(p[1].price); const stop = Number(p[2].price);
    if (![entry, target, stop].every(Number.isFinite)) return;
    const yT = b.y; const yS = c.y; const yE = a.y;
    // Clip zones/lines to the pane and clamp pills/handles inside it:
    // extreme target/stop distances put levels far off-screen, but the
    // zone must stop at the pane edge and the labels stay visible there.
    const lay = positionLayout({ a, b, c, pw, ph });
    if (!lay.visible) return;
    if (lay.profitZone) rect(lay.profitZone.x, lay.profitZone.y, lay.profitZone.width, lay.profitZone.height, { fill: hexToRgba(TV_UP, preview ? 0.08 : 0.16), stroke: 'none', sw: 0, dashArr: '' });
    if (lay.riskZone) rect(lay.riskZone.x, lay.riskZone.y, lay.riskZone.width, lay.riskZone.height, { fill: hexToRgba(TV_DOWN, preview ? 0.08 : 0.16), stroke: 'none', sw: 0, dashArr: '' });
    if (lay.lines.target) seg(lay.lines.target.x1, yT, lay.lines.target.x2, yT, TV_UP, Math.max(1.2, sw), { dash: '' });
    if (lay.lines.stop) seg(lay.lines.stop.x1, yS, lay.lines.stop.x2, yS, TV_DOWN, Math.max(1.2, sw), { dash: '' });
    if (lay.lines.entry) seg(lay.lines.entry.x1, yE, lay.lines.entry.x2, yE, '#d1d4dc', Math.max(1.2, sw), { dash: '' });
    lay.handles.forEach((hd) => touchRec(rec, 'points', [hd.x, hd.y]));
    if (!preview && (ctx.selected || ctx.hovered)) { // pills only when focused (hover/select)
      const dec = Math.max(0, Math.min(8, (String(fmt(entry)).split('.')[1] || '').replace(/[^0-9]/g, '').length));
      const sizing = positionSizing({ entry, stop, qty: d.qty, accountSize: d.accountSize, riskPct: d.riskPct, riskAmount: d.riskAmount, leverage: d.leverage || 1 });
      const m = positionMaths({ entry, target, stop, qty: sizing.qty, tickSize: 10 ** (-dec) });
      const signed = (v) => (v >= 0 ? '+' : '-') + fmt(Math.abs(v));
      const pctTxt = (v) => (v >= 0 ? '+' : '-') + Math.abs(v).toFixed(2) + '%';
      pill(lay.pillAnchors.target.x, lay.pillAnchors.target.y, [`Target | ${signed(m.targetDiff)} (${pctTxt(m.targetPct)}) ${m.targetTicks} | Amount ${fmt(m.targetAmount)}`],
        { bg: TV_UP, col: '#ffffff', align: 'left', size: 11.5, padX: 7, padY: 3, valign: yT <= yE ? 'bottom' : 'top' });
      pill(lay.pillAnchors.entry.x, lay.pillAnchors.entry.y, [`${long ? 'LONG' : 'SHORT'} ${Number(m.qty.toFixed(4))} @ ${fmt(entry)} | R:R ${m.rr.toFixed(2)} | PnL ${m.pnl.toFixed(2)}`],
        { bg: long ? TV_UP : TV_DOWN, col: '#ffffff', align: 'left', size: 11.5, padX: 7, padY: 3, valign: 'middle' });
      pill(lay.pillAnchors.stop.x, lay.pillAnchors.stop.y, [`Stop | ${signed(m.stopDiff)} (${pctTxt(m.stopPct)}) ${m.stopTicks} | Amount ${fmt(m.stopAmount)}`],
        { bg: TV_DOWN, col: '#ffffff', align: 'left', size: 11.5, padX: 7, padY: 3, valign: yS >= yE ? 'top' : 'bottom' });
    }
  } else if (type === 'barsPattern') {
    // Bars Pattern: the source bars between the anchors copied at their
    // original scale, shifted so the first close sits on the first anchor
    // price, with a dashed baseline. No stretching, no name tag.
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    const candles = ctx.candles || [];
    const t0 = Math.min(d.points[0].time, d.points[1].time); const t1 = Math.max(d.points[0].time, d.points[1].time);
    const src = candles.filter((c) => c.time >= t0 && c.time <= t1);
    if (src.length < 2) { seg(a.x, a.y, b.x, b.y, color, sw); return; }
    const copied = barsPatternCopy(src, d.points[0].price);
    segDash(Math.min(a.x, b.x), a.y, Math.max(a.x, b.x), a.y, 'rgba(209,212,220,0.55)', 1, '4 3');
    let barPx = 6;
    if (copied.length > 1) {
      const x0 = ctx.xForTime(copied[0].time); const x1 = ctx.xForTime(copied[1].time);
      if (x0 != null && x1 != null && Math.abs(x1 - x0) > 0.5) barPx = Math.abs(x1 - x0);
    }
    const bw = Math.max(1, barPx * 0.35);
    copied.forEach((c) => {
      const x = ctx.xForTime(c.time);
      const yo = ctx.yForPrice(c.open); const yh = ctx.yForPrice(c.high);
      const yl = ctx.yForPrice(c.low); const yc = ctx.yForPrice(c.close);
      if (![x, yo, yh, yl, yc].every(Number.isFinite) || x < -12 || x > pw + 12) return;
      const up = c.close >= c.open;
      g.appendChild(line(x, yh, x, yl, TV_BLUE, 1, ''));
      const top = Math.min(yo, yc); const bh = Math.max(1, Math.abs(yc - yo));
      g.appendChild(mk('rect', { x: x - bw, y: top, width: bw * 2, height: bh, fill: up ? TV_BLUE : 'rgba(22,119,255,0.35)', stroke: TV_BLUE, 'stroke-width': 1, opacity: preview ? 0.6 : 0.95 }));
      touchRec(rec, 'boxes', [x - bw, top, bw * 2, bh]);
    });
  } else if (type === 'ghostFeed') {
    // Ghost Feed: semi-transparent seeded random-walk candles riding the
    // anchor polyline. The seed comes from the anchors, so the pattern is
    // identical in preview and after commit.
    const P = A.filter(ok);
    if (P.length < 1 || !d.points || !d.points.length) return;
    const candles = ctx.candles || [];
    const barSec = Math.max(1, ctx.barSec());
    const baseT = d.points[0].time;
    const rnd = seededRandom(ghostSeed(d.points));
    if (P.length >= 2) poly(P, { col: '#787b86', w: 1, opa: op });
    let avgHL = 0;
    if (candles.length) avgHL = candles.reduce((sum, c) => sum + (c.high - c.low), 0) / candles.length;
    if (!(avgHL > 0)) return;
    const r = 0.5;
    let barPx = 6;
    const bx1 = ctx.xForTime(baseT); const bx2 = ctx.xForTime(baseT + barSec);
    if (bx1 != null && bx2 != null && Math.abs(bx2 - bx1) > 0.5) barPx = Math.abs(bx2 - bx1);
    const bw = Math.max(1, 0.35 * barPx);
    const aOp = preview ? 0.25 : 0.5;
    const maxCandles = 1400; let made = 0;
    const anchorIdx = (t) => Math.round((t - baseT) / barSec);
    for (let anchor = 0; anchor < d.points.length - 1 && made < maxCandles; anchor += 1) {
      const sIdx = anchorIdx(d.points[anchor].time); const eIdx = anchorIdx(d.points[anchor + 1].time);
      if (sIdx === eIdx) continue;
      const dir = Math.sign(eIdx - sIdx);
      const span = eIdx - sIdx;
      for (let u = anchor === 0 ? sIdx : sIdx + dir; u !== eIdx && made < maxCandles; u += dir) {
        const base = d.points[anchor].price + ((d.points[anchor + 1].price - d.points[anchor].price) * (u - sIdx)) / span;
        const o = avgHL * (1 - 2 * rnd()) * r; const ih = avgHL * (1 + (0.5 - rnd()) * r); const aa = o - ih / 2;
        const q = { low: aa, high: aa + ih, open: aa + rnd() * ih, close: aa + rnd() * ih };
        made += 1;
        const x = ctx.xForTime(baseT + u * barSec);
        const yo = ctx.yForPrice(base + q.open); const yh = ctx.yForPrice(base + q.high);
        const yl = ctx.yForPrice(base + q.low); const yc = ctx.yForPrice(base + q.close);
        if (![x, yo, yh, yl, yc].every(Number.isFinite) || x < -12 || x > pw + 12) continue;
        const up = yc <= yo;
        g.appendChild(line(x, yh, x, yl, hexToRgba('#787b86', aOp), 1, ''));
        const top = Math.min(yo, yc); const bh = Math.max(1, Math.abs(yc - yo));
        g.appendChild(mk('rect', {
          x: x - bw, y: top, width: bw * 2, height: bh,
          fill: hexToRgba(up ? TV_UP : TV_DOWN, aOp), stroke: hexToRgba(up ? TV_UP : TV_DOWN, aOp + 0.2), 'stroke-width': 1,
        }));
        touchRec(rec, 'boxes', [x - bw, top, bw * 2, bh]);
      }
    }
  } else if (type === 'fixedRangeVolumeProfile') {
    // Fixed Range Volume Profile: teal (buy/up) + red (sell/down)
    // stacked bars inside the selected range, red POC line across the
    // whole range, dashed value-area edges, shaded range background.
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    const candles = ctx.candles || [];
    const t0 = Math.min(d.points[0].time, d.points[1].time); const t1 = Math.max(d.points[0].time, d.points[1].time);
    const src = candles.filter((c) => c.time >= t0 && c.time <= t1);
    const xL = Math.min(a.x, b.x); const xR = Math.max(a.x, b.x);
    if (xR - xL < 2) return;
    const prof = volumeProfile(src, Math.max(1, Math.min(200, Math.round(Number(d.vpRows) || 24))), Math.max(1, Math.min(100, Number(d.vpValueArea) || 70)));
    if (!prof) {
      rect(xL, 0, xR - xL, ph, { fill: 'rgba(209,212,220,0.04)', stroke: 'rgba(209,212,220,0.35)', sw: 1, dashArr: '4 3' });
      if (!preview) plain((xL + xR) / 2, 20, 'No volume in range', { col: '#d1d4dc', align: 'center', size: 10.5 });
      return;
    }
    const yT = ctx.yForPrice(prof.maxHigh); const yB = ctx.yForPrice(prof.minLow);
    if (![yT, yB].every(Number.isFinite)) return;
    rect(xL, Math.min(yT, yB), xR - xL, Math.abs(yB - yT), { fill: 'rgba(209, 212, 220, 0.045)', stroke: '#787b86', sw: 1, dashArr: '4 3' });
    const maxW = Math.max(8, (xR - xL) * 0.85);
    const pocVol = prof.totals[prof.poc] || 1;
    prof.buckets.forEach((row, i) => {
      if (!(prof.totals[i] > 0)) return;
      const inVA = i >= prof.vaLo && i <= prof.vaHi;
      const wUp = (row.up / pocVol) * maxW; const wDn = (row.down / pocVol) * maxW;
      const yHigh = ctx.yForPrice(row.high); const yLow = ctx.yForPrice(row.low);
      if (![yHigh, yLow].every(Number.isFinite)) return;
      const yy = Math.min(yHigh, yLow); const hh = Math.max(1, Math.abs(yLow - yHigh) - 1);
      const fromRight = d.vpLayout === 'right';
      const bx = fromRight ? xR - wUp - wDn : xL;
      // Teal up-volume, red down-volume (Altrady/TV VP), brighter in value area.
      if (wUp > 0) rect(bx, yy, wUp, hh, { fill: inVA ? 'rgba(8, 153, 129, 0.9)' : 'rgba(8, 153, 129, 0.45)', stroke: 'none', sw: 0, dashArr: '' });
      if (wDn > 0) rect(bx + wUp, yy, wDn, hh, { fill: inVA ? 'rgba(242, 54, 69, 0.9)' : 'rgba(242, 54, 69, 0.45)', stroke: 'none', sw: 0, dashArr: '' });
    });
    const pocY = ctx.yForPrice(prof.pocPrice);
    const pocX1 = d.vpExtendPoc ? 0 : xL; const pocX2 = d.vpExtendPoc ? pw : xR;
    if (d.showPoc !== false && Number.isFinite(pocY)) seg(pocX1, pocY, pocX2, pocY, TV_DOWN, Math.max(1.4, sw), { dash: '' });
    const vahY = ctx.yForPrice(prof.vah); const valY = ctx.yForPrice(prof.val);
    const vaX1 = d.vpExtendVa ? 0 : xL; const vaX2 = d.vpExtendVa ? pw : xR;
    if (d.showVa !== false && Number.isFinite(vahY)) segDash(vaX1, vahY, vaX2, vahY, 'rgba(209,212,220,0.6)', 1, '4 3');
    if (d.showVa !== false && Number.isFinite(valY)) segDash(vaX1, valY, vaX2, valY, 'rgba(209,212,220,0.6)', 1, '4 3');
    if (!preview && d.showPoc !== false && Number.isFinite(pocY)) {
      pill(pocX2 - 4, pocY, ['POC ' + fmt(prof.pocPrice)], { bg: TV_DOWN, col: '#ffffff', align: 'right', size: 10.5, padX: 6, padY: 2 });
    }
  } else if (type === 'priceRange' || type === 'dateRange' || type === 'dateAndPriceRange') {
    // Measurers: blue shaded band, boundary lines on the measured axis
    // (both pairs for date+price), direction arrows following click order,
    // stats label below the band.
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    const BLUE = TV_BLUE;
    const x1 = Math.min(a.x, b.x); const x2 = Math.max(a.x, b.x);
    const y1 = Math.min(a.y, b.y); const y2 = Math.max(a.y, b.y);
    const cx = (a.x + b.x) / 2; const cy = (a.y + b.y) / 2;
    g.appendChild(mk('rect', { x: x1, y: y1, width: x2 - x1, height: y2 - y1, fill: 'rgba(22, 119, 255, 0.15)', opacity: op }));
    touchRec(rec, 'boxes', [x1, y1, x2 - x1, y2 - y1]);
    if (type !== 'dateRange') {
      seg(x1, a.y, x2, a.y, BLUE, 2, { dash: '' });
      seg(x1, b.y, x2, b.y, BLUE, 2, { dash: '' });
    }
    if (type !== 'priceRange') {
      seg(a.x, y1, a.x, y2, BLUE, 2, { dash: '' });
      seg(b.x, y1, b.x, y2, BLUE, 2, { dash: '' });
    }
    const vArrow = (from, to) => {
      const dx = to.x - from.x; const dy = to.y - from.y; const len = Math.hypot(dx, dy); if (len < 6) return;
      seg(from.x, from.y, to.x, to.y, BLUE, 1.5, { dash: '' });
      const ux = dx / len; const uy = dy / len; const f = Math.min(10, len * 0.45);
      const mx = to.x - ux * f; const my = to.y - uy * f;
      seg(mx - uy * f, my + ux * f, to.x, to.y, BLUE, 1.5, { dash: '' });
      seg(mx + uy * f, my - ux * f, to.x, to.y, BLUE, 1.5, { dash: '' });
    };
    if (type !== 'dateRange') vArrow({ x: cx, y: a.y }, { x: cx, y: b.y });
    if (type !== 'priceRange') vArrow({ x: a.x, y: cy }, { x: b.x, y: cy });
    if (!preview) {
      const p0 = d.points[0]; const p1 = d.points[1];
      const dec = Math.max(0, Math.min(8, (String(fmt(p0.price)).split('.')[1] || '').replace(/[^0-9]/g, '').length));
      const cds = ctx.candles || [];
      const bt0 = Math.min(p0.time, p1.time); const bt1 = Math.max(p0.time, p1.time);
      let vol = 0; let barCount = 0;
      cds.forEach((c) => { if (c.time >= bt0 && c.time <= bt1) { vol += Number(c.volume) || 0; barCount += 1; } });
      const m = rangeMaths(p0, p1, { barSec: ctx.barSec(), decimals: dec, volume: vol, barCount: barCount || null });
      const priceTxt = `${m.diff >= 0 ? '+' : '-'}${fmt(Math.abs(m.diff))} (${m.pct >= 0 ? '+' : '-'}${Math.abs(m.pct).toFixed(2)}%) ${m.ticks >= 0 ? '+' : '-'}${Math.abs(m.ticks)}`;
      const volTxt = (v) => (v >= 1e9 ? Number((v / 1e9).toFixed(3)) + ' B' : v >= 1e6 ? Number((v / 1e6).toFixed(3)) + ' M' : v >= 1e3 ? Number((v / 1e3).toFixed(3)) + ' K' : String(Number(v.toFixed(3))));
      const dateLines = [`${m.bars} bars, ${durationText(m.secs)}`];
      if (vol > 0) dateLines.push('Vol ' + volTxt(vol));
      const labelLines = type === 'priceRange' ? [priceTxt] : type === 'dateRange' ? dateLines : [priceTxt].concat(dateLines);
      pill(cx, y2 + 6, labelLines, { bg: 'rgba(42, 46, 57, 0.9)', col: '#ffffff', align: 'center', size: 11.5, padX: 8, padY: 4, valign: 'top' });
    }
  } else if (type === 'rotatedRectangle' || type === 'parallelogram' || type === 'triangle' || type === 'arc' || type === 'curve' || type === 'doubleCurve') {
    if (!ok(A[0]) || !ok(A[1])) return;
    if (type === 'rotatedRectangle') {
      // A-B is one edge; C sets the width. Corners a, b, b+n*d, a+n*d —
      // opposite sides stay parallel when rotating/resizing.
      if (!ok(A[2])) return;
      const { corners } = rotatedRectCorners(A[0], A[1], A[2]);
      poly(corners, { close: true, fill: fillRgba( preview ? 0.07 : 0.12), col: color, w: sw });
      touchRec(rec, 'boxes', [Math.min(...corners.map((q) => q.x)), Math.min(...corners.map((q) => q.y)), Math.abs(Math.max(...corners.map((q) => q.x)) - Math.min(...corners.map((q) => q.x))), Math.abs(Math.max(...corners.map((q) => q.y)) - Math.min(...corners.map((q) => q.y)))]);
    } else if (type === 'parallelogram') {
      if (!ok(A[2])) return;
      const a = A[0]; const b = A[1]; const c = A[2];
      const q = [a, b, c, { x: a.x + c.x - b.x, y: a.y + c.y - b.y }];
      poly(q, { close: true, fill: fillRgba( preview ? 0.07 : 0.12), col: color, w: sw });
      touchRec(rec, 'boxes', [Math.min(...q.map((v) => v.x)), Math.min(...q.map((v) => v.y)), Math.abs(Math.max(...q.map((v) => v.x)) - Math.min(...q.map((v) => v.x))), Math.abs(Math.max(...q.map((v) => v.y)) - Math.min(...q.map((v) => v.y)))]);
    } else if (type === 'triangle') {
      if (!ok(A[2])) return;
      poly([A[0], A[1], A[2]], { close: true, fill: fillRgba( preview ? 0.07 : 0.12), col: color, w: sw });
      touchRec(rec, 'boxes', [Math.min(A[0].x, A[1].x, A[2].x), Math.min(A[0].y, A[1].y, A[2].y), Math.abs(Math.max(A[0].x, A[1].x, A[2].x) - Math.min(A[0].x, A[1].x, A[2].x)), Math.abs(Math.max(A[0].y, A[1].y, A[2].y) - Math.min(A[0].y, A[1].y, A[2].y))]);
    } else if (type === 'curve') {
      if (!ok(A[2])) return;
      g.appendChild(mk('path', { d: `M${A[0].x} ${A[0].y} Q${A[1].x} ${A[1].y} ${A[2].x} ${A[2].y}`, fill: 'none', stroke: color, 'stroke-width': sw, 'stroke-linecap': 'round', opacity: op, ...(dash ? { 'stroke-dasharray': dash } : {}) }));
      // Hit-test the sampled quadratic bezier, not the control chords.
      { let prev = A[0];
        for (let i = 1; i <= 24; i += 1) { const t = i / 24; const u = 1 - t;
          const q = { x: u * u * A[0].x + 2 * u * t * A[1].x + t * t * A[2].x, y: u * u * A[0].y + 2 * u * t * A[1].y + t * t * A[2].y };
          touchRec(rec, 'segments', [prev.x, prev.y, q.x, q.y]); prev = q; } }
      segDash(A[0].x, A[0].y, A[1].x, A[1].y, 'rgba(209,212,220,0.4)', 1, '3 3');
      segDash(A[1].x, A[1].y, A[2].x, A[2].y, 'rgba(209,212,220,0.4)', 1, '3 3');
    } else if (type === 'doubleCurve') {
      if (!ok(A[2]) || !ok(A[3])) return;
      g.appendChild(mk('path', { d: `M${A[0].x} ${A[0].y} C${A[1].x} ${A[1].y} ${A[2].x} ${A[2].y} ${A[3].x} ${A[3].y}`, fill: 'none', stroke: color, 'stroke-width': sw, 'stroke-linecap': 'round', opacity: op, ...(dash ? { 'stroke-dasharray': dash } : {}) }));
      { let prev = A[0];
        for (let i = 1; i <= 32; i += 1) { const t = i / 32; const u = 1 - t;
          const q = { x: u ** 3 * A[0].x + 3 * u * u * t * A[1].x + 3 * u * t * t * A[2].x + t ** 3 * A[3].x,
            y: u ** 3 * A[0].y + 3 * u * u * t * A[1].y + 3 * u * t * t * A[2].y + t ** 3 * A[3].y };
          touchRec(rec, 'segments', [prev.x, prev.y, q.x, q.y]); prev = q; } }
      segDash(A[0].x, A[0].y, A[1].x, A[1].y, 'rgba(209,212,220,0.4)', 1, '3 3');
      segDash(A[3].x, A[3].y, A[2].x, A[2].y, 'rgba(209,212,220,0.4)', 1, '3 3');
    } else if (type === 'arc') {
      if (!ok(A[2])) return;
      const [p0, p1, p2] = [A[0], A[1], A[2]];
      const d = 2 * (p0.x * (p1.y - p2.y) + p1.x * (p2.y - p0.y) + p2.x * (p0.y - p1.y));
      if (Math.abs(d) < 1e-3) { poly([p0, p1, p2], { smooth: true }); return; }
      const ux = ((p0.x ** 2 + p0.y ** 2) * (p1.y - p2.y) + (p1.x ** 2 + p1.y ** 2) * (p2.y - p0.y) + (p2.x ** 2 + p2.y ** 2) * (p0.y - p1.y)) / d;
      const uy = ((p0.x ** 2 + p0.y ** 2) * (p2.x - p1.x) + (p1.x ** 2 + p1.y ** 2) * (p0.x - p2.x) + (p2.x ** 2 + p2.y ** 2) * (p1.x - p0.x)) / d;
      const R = Math.hypot(p0.x - ux, p0.y - uy);
      let a0 = Math.atan2(p0.y - uy, p0.x - ux); let a1 = Math.atan2(p1.y - uy, p1.x - ux); let a2 = Math.atan2(p2.y - uy, p2.x - ux);
      const norm = (v) => { while (v < 0) v += Math.PI * 2; while (v >= Math.PI * 2) v -= Math.PI * 2; return v; };
      let d1 = norm(a2 - a0); let dm = norm(a1 - a0);
      if (dm > d1) { d1 -= Math.PI * 2; }
      const pts = [];
      for (let i = 0; i <= 40; i += 1) { const ang = a0 + (d1 * i) / 40; pts.push({ x: ux + R * Math.cos(ang), y: uy + R * Math.sin(ang) }); }
      poly(pts, { col: color, w: Math.max(1.5, sw) });
    }
  } else if (type === 'ellipse') {
    if (!ok(A[0]) || !ok(A[1])) return;
    const cx0 = (A[0].x + A[1].x) / 2; const cy0 = (A[0].y + A[1].y) / 2;
    const rx0 = Math.abs(A[1].x - A[0].x) / 2; const ry0 = Math.abs(A[1].y - A[0].y) / 2;
    ellipse(cx0, cy0, rx0, ry0, { fill: fillRgba( preview ? 0.07 : 0.12), stroke: color, sw });
  } else if (type === 'circle') {
    if (!ok(A[0]) || !ok(A[1])) return;
    const r = dist(A[0], A[1]);
    ellipse(A[0].x, A[0].y, r, r, { fill: fillRgba( preview ? 0.07 : 0.12), stroke: color, sw });
    segDash(A[0].x, A[0].y, A[1].x, A[1].y, hexToRgba(color, 0.45), 1, '3 3');
  } else if (type === 'rect') {
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    const rectCol = d.color || RECT_DEFAULT_COLOR;
    rect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y), { fill: hexToRgba(d.fillColor || rectCol, preview ? 0.14 : (d.fillOpacity ?? 0.2)), stroke: rectCol, sw });
  } else if (type === 'path') {
    // Path: straight segments joining the handles exactly (no smoothing —
    // the old spline floated off its own points).
    const P = A.filter(ok);
    if (P.length >= 2) poly(P, { col: color, w: Math.max(1.5, sw) });
  } else if (type === 'polyline') {
    const P = A.filter(ok);
    if (P.length >= 2) poly(P, { col: color, w: Math.max(1.5, sw) });
  } else if (type === 'brush' || type === 'highlighter') {
    const P = A.filter(ok);
    if (P.length >= 2) {
      const hl = type === 'highlighter';
      poly(P, { col: color, w: hl ? Math.max(6, sw * 5) : Math.max(1.5, sw), dashArr: null });
      if (hl) { const lastEl = g.lastChild; if (lastEl) lastEl.setAttribute('opacity', preview ? 0.3 : 0.36); }
    }
  } else if (type === 'note') {
    // handled above
  } else if (type === 'priceNote' || type === 'signpost' || type === 'callout' || type === 'balloon' || type === 'anchoredNote') {
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    if (type === 'priceNote') {
      segDash(a.x, a.y, b.x, b.y, hexToRgba(color, 0.7), 1, '3 3');
      const label = d.text && d.text.trim() ? d.text.trim() : fmt(d.points[0].price);
      badge(b.x, b.y, label, { col: color, bg: color, textCol: '#fff', minW: 56 });
    } else if (type === 'signpost') {
      seg(a.x, a.y, b.x, b.y, color, Math.max(2, sw));
      const label = String(d.text || 'Signpost');
      const w = Math.max(60, label.length * 6.6 + 22);
      const bx = Math.max(4, Math.min(b.x + 2, pw - w - 4));
      rect(bx, b.y - 12, w, 24, { fill: fillRgba( 0.22), stroke: color, sw: 1.2, rx: 3 });
      const tx = mk('text', { x: bx + 10, y: b.y + 4, fill: d.textColor || '#f4f4f5', 'font-size': Math.max(9, Math.min(20, Number(d.fontSize) || 11)), 'font-family': ctx.font, 'font-weight': 600 }); tx.textContent = label; g.appendChild(tx);
    } else if (type === 'callout') {
      segDash(a.x, a.y, b.x, b.y, hexToRgba(color, 0.6), 1, '3 3');
      g.appendChild(mk('circle', { cx: a.x, cy: a.y, r: 3, fill: color }));
      const nbx = Math.max(4, Math.min(b.x, pw - 174));
      noteBox(nbx, b.y - 14, d.text || 'Callout', { col: color, fold: false, maxW: 170 });
    } else if (type === 'balloon') {
      segDash(a.x, a.y, b.x, b.y, hexToRgba(color, 0.6), 1, '3 3');
      const label = String(d.text || 'Balloon'); const rw = Math.max(54, label.length * 6.4 + 26);
      ellipse(b.x, b.y - 22, rw / 2, 18, { fill: fillRgba( 0.22), stroke: color, sw: 1.3 });
      g.appendChild(mk('path', { d: `M${b.x - 7} ${b.y - 7} L${b.x - 13} ${b.y + 6} L${b.x + 6} ${b.y - 6} Z`, fill: fillRgba( 0.22), stroke: color, 'stroke-width': 1 }));
      const tx = mk('text', { x: b.x, y: b.y - 18, fill: d.textColor || '#f4f4f5', 'font-size': Math.max(9, Math.min(20, Number(d.fontSize) || 11)), 'font-family': ctx.font, 'font-weight': 600, 'text-anchor': 'middle' }); tx.textContent = label; g.appendChild(tx);
      touchRec(rec, 'boxes', [b.x - rw / 2, b.y - 40, rw, 46]);
    } else if (type === 'anchoredNote') {
      segDash(a.x, a.y, b.x, b.y, hexToRgba(color, 0.6), 1, '3 3');
      g.appendChild(mk('circle', { cx: a.x, cy: a.y, r: 3, fill: color }));
      noteBox(b.x, b.y - 14, d.text || 'Anchored note', { col: color });
    }
  } else if (type === 'text' || type === 'note' || type === 'comment') {
    // handled above
  } else if (!CUR.has(type) && type !== 'measure') {
    // Unknown tool: draw the first two anchors as a simple segment so nothing is lost.
    if (ok(A[0]) && ok(A[1])) seg(A[0].x, A[0].y, A[1].x, A[1].y, color, sw);
    else if (ok(A[0])) ellipse(A[0].x, A[0].y, 4, 4, { fill: color, stroke: color, sw: 1 });
  }
  // record anchor points for hit testing / handles
  A.forEach((q) => { if (ok(q)) touchRec(rec, 'points', [q.x, q.y]); });
}

export function renderDrawing(g, d, ctx) {
  try { renderOne(g, d, ctx); } catch { /* never let one bad drawing break the overlay */ }
}

// Default text for editable tools that have no fixed label.
export function defaultTextFor(tool) {
  const spec = TOOL_SPECS[tool];
  return spec?.defaultText || '';
}

// ── handles ──────────────────────────────────────────────────────────────────
// Handle descriptors for the selected drawing: hollow circles ON the
// geometry. kind tells useDrawingLayer how a drag maps back to anchors:
//  anchor       -> points[index] follows the cursor (axis constraints by type)
//  channelCorner/channelMid -> parallel-channel corners / edge midpoints
//  regressionEnd-> resize the regression bar range (time only, tied to line)
//  position     -> entry/target/stop level (price; x extends the box)
//  arcEnd       -> angle-only handle on an arc (wedge/projection)
//  flatLevel    -> flat top/bottom level (price only)
//  vwapAnchor   -> anchored VWAP anchor bar (time only, on the VWAP line)
//  gannFixed    -> P1 anchor corner + P2 control inside the fixed square
//  rotated      -> rotated-rectangle corners / short-side midpoints
//  rectCorner   -> rectangle/ellipse bounding-box corners
export function handlePointsFor(d, ctx) {
  const spec = TOOL_SPECS[d.type];
  if (!spec || spec.pts === 'free') return [];
  const A = (d.points || []).map(ctx.px);
  const ok = (p) => p && Number.isFinite(p.x) && Number.isFinite(p.y);
  const anchors = () => A.map((p, i) => (ok(p) ? { x: p.x, y: p.y, kind: 'anchor', index: i } : null)).filter(Boolean);
  const type = d.type;

  if (type === 'parallelChannel' || type === 'priceChannelLine' || type === 'parallelStraightLine') {
    if (!ok(A[0]) || !ok(A[1])) return anchors();
    const c = ok(A[2]) ? A[2] : { x: A[1].x, y: A[1].y + 60 };
    const ch = parallelChannelCorners(A[0], A[1], c);
    const handles = [
      { ...ch.a, kind: 'channelCorner', corner: 'a' },
      { ...ch.b, kind: 'channelCorner', corner: 'b' },
      { ...ch.a2, kind: 'channelCorner', corner: 'a2' },
      { ...ch.b2, kind: 'channelCorner', corner: 'b2' },
      { ...ch.baseMid, kind: 'channelMid', edge: 'base' },
      { ...ch.farMid, kind: 'channelMid', edge: 'far' },
    ];
    if (type === 'priceChannelLine') handles.push({ ...ch.midA, kind: 'channelMid', edge: 'mid' }, { ...ch.midB, kind: 'channelMid', edge: 'mid' });
    return handles;
  }
  if (type === 'flatBottom') {
    if (!ok(A[0]) || !ok(A[1]) || !ok(A[2])) return anchors();
    return [
      { x: A[0].x, y: A[0].y, kind: 'anchor', index: 0 },
      { x: A[1].x, y: A[1].y, kind: 'anchor', index: 1 },
      { x: (A[0].x + A[1].x) / 2, y: A[2].y, kind: 'flatLevel', index: 2 },
    ];
  }
  if (type === 'regressionTrend') {
    const candles = ctx.candles || [];
    const t0 = Math.min(d.points[0].time, d.points[1].time);
    const t1 = Math.max(d.points[0].time, d.points[1].time);
    const inRange = candles.filter((c) => c.time >= t0 && c.time <= t1);
    const reg = inRange.length >= 3 ? regressionChannel(inRange, 2) : null;
    if (!reg) return anchors();
    const first = reg.points[0]; const last = reg.points[reg.points.length - 1];
    const pA = ctx.px({ time: first.time, price: first.mid });
    const pB = ctx.px({ time: last.time, price: last.mid });
    const out = [];
    if (ok(pA)) out.push({ x: pA.x, y: pA.y, kind: 'regressionEnd', index: d.points[0].time <= d.points[1].time ? 0 : 1 });
    if (ok(pB)) out.push({ x: pB.x, y: pB.y, kind: 'regressionEnd', index: d.points[0].time <= d.points[1].time ? 1 : 0 });
    return out;
  }
  if (type === 'longPosition' || type === 'shortPosition') {
    if (!ok(A[0]) || !ok(A[1]) || !ok(A[2])) return anchors();
    // Handles clamp to the pane edge when a level is off-screen so they
    // stay visible/reachable; the drag itself is delta-based (see
    // useDrawingLayer) so grabbing a clamped handle does not jump the level.
    return positionLayout({ a: A[0], b: A[1], c: A[2], pw: ctx.pw, ph: ctx.ph }).handles;
  }
  if (type === 'horizontalSegment') {
    if (!ok(A[0]) || !ok(A[1])) return anchors();
    return [
      { x: A[0].x, y: A[0].y, kind: 'anchor', index: 0 },
      { x: A[1].x, y: A[0].y, kind: 'anchor', index: 1 },
    ];
  }
  if (type === 'verticalSegment' || type === 'verticalRayLine') {
    if (!ok(A[0]) || !ok(A[1])) return anchors();
    return [
      { x: A[0].x, y: A[0].y, kind: 'anchor', index: 0 },
      { x: A[0].x, y: A[1].y, kind: 'anchor', index: 1 },
    ];
  }
  if (type === 'fibWedge' || type === 'projection') {
    if (!ok(A[0]) || !ok(A[1])) return anchors();
    const out = [
      { x: A[0].x, y: A[0].y, kind: 'anchor', index: 0 },
      { x: A[1].x, y: A[1].y, kind: 'anchor', index: 1 },
    ];
    if (ok(A[2])) {
      const r = dist(A[0], A[1]);
      const ang = Math.atan2(A[2].y - A[0].y, A[2].x - A[0].x);
      out.push({ x: A[0].x + r * Math.cos(ang), y: A[0].y + r * Math.sin(ang), kind: 'arcEnd', index: 2 });
    }
    return out;
  }
  if (type === 'timeCycles') {
    if (!ok(A[0]) || !ok(A[1])) return anchors();
    return [
      { x: A[0].x, y: A[0].y, kind: 'anchor', index: 0 },
      { x: A[1].x, y: A[0].y, kind: 'anchor', index: 1 },
    ];
  }
  if (type === 'anchoredVwap') {
    const candles = ctx.candles || [];
    if (!candles.length || !ok(A[0])) return anchors();
    const pts = anchoredVwapSeries(candles, d.points[0].time, { source: d.vwapSource || 'hlc3', offset: d.vwapOffset || 0 });
    if (!pts.length) return anchors();
    const q = ctx.px({ time: pts[0].time, price: pts[0].vwap });
    return ok(q) ? [{ x: q.x, y: q.y, kind: 'vwapAnchor', index: 0 }] : anchors();
  }
  if (type === 'gannSquareFixed') {
    // Exactly two handles: P1 anchor corner + P2 control inside.
    if (!ok(A[0]) || !ok(A[1])) return anchors();
    return gannSquareFixedGeometry(A[0], A[1], { reverse: !!d.fibReverse }).handles;
  }
  if (type === 'rotatedRectangle') {
    if (!ok(A[0]) || !ok(A[1]) || !ok(A[2])) return anchors();
    const { corners } = rotatedRectCorners(A[0], A[1], A[2]);
    return [
      ...corners.map((q, i) => ({ x: q.x, y: q.y, kind: 'rotated', corner: i })),
      { ...mid(corners[0], corners[3]), kind: 'rotated', corner: 'mid0' },
      { ...mid(corners[1], corners[2]), kind: 'rotated', corner: 'mid1' },
    ];
  }
  if (type === 'rect' || type === 'ellipse') {
    if (!ok(A[0]) || !ok(A[1])) return anchors();
    const x1 = Math.min(A[0].x, A[1].x); const x2 = Math.max(A[0].x, A[1].x);
    const y1 = Math.min(A[0].y, A[1].y); const y2 = Math.max(A[0].y, A[1].y);
    return [
      { x: x1, y: y1, kind: 'rectCorner', corner: 'tl' },
      { x: x2, y: y1, kind: 'rectCorner', corner: 'tr' },
      { x: x2, y: y2, kind: 'rectCorner', corner: 'br' },
      { x: x1, y: y2, kind: 'rectCorner', corner: 'bl' },
      { x: (x1 + x2) / 2, y: y1, kind: 'rectCorner', corner: 'tm' },
      { x: (x1 + x2) / 2, y: y2, kind: 'rectCorner', corner: 'bm' },
      { x: x1, y: (y1 + y2) / 2, kind: 'rectCorner', corner: 'lm' },
      { x: x2, y: (y1 + y2) / 2, kind: 'rectCorner', corner: 'rm' },
    ];
  }
  if ((d.points || []).length > 60) return [];
  return anchors();
}

// Expand a just-placed draft to its stored anchor count:
//  - disjointAngle: 3 clicks -> 4 anchors (second line starts parallel)
//  - long/short position: 1 click (entry) -> entry/target/stop defaults
export function expandPlacement(type, points, barSec = 300, opts = {}) {
  const pts = normalizeAnchors(type, points || []);
  if (type === 'disjointAngle' && pts.length === 3) {
    const [a, b, c] = pts;
    pts.push({ time: c.time + (b.time - a.time), price: c.price + (b.price - a.price) });
  }
  if ((type === 'longPosition' || type === 'shortPosition') && pts.length === 1) {
    const entry = pts[0];
    const dir = type === 'longPosition' ? 1 : -1;
    // Size from the visible price range so the whole drawing fits inside
    // the chart window (opts.visibleTop/visibleBottom from the pane).
    const { target, stop } = positionDefaultPrices({
      entry: entry.price, dir,
      visibleTop: opts.visibleTop, visibleBottom: opts.visibleBottom,
    });
    pts.push({ time: entry.time + barSec * 20, price: target });
    pts.push({ time: entry.time + barSec * 20, price: stop });
  }
  return pts;
}
