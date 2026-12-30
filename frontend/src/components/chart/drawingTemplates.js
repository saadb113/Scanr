// Scanr Chart drawing catalogue + SVG templates.
//
// Mirrors every drawing option in Altrady's sidebar flyouts (Trend line tools,
// Gann & Fibonacci, Patterns, Forecasting & measurement, Geometric shapes,
// Annotations, plus the Cursor modes). Each entry declares its anchor count
// (pts), whether it is freehand / editable text, and a renderer used by
// useDrawingLayer.js to paint + hit-test the drawing on the chart overlay.

const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const FIB_EXT = [0, 0.618, 1, 1.272, 1.618, 2, 2.618];
const FIB_SEQ = [1, 2, 3, 5, 8, 13, 21, 34, 55, 89];

const t = (id, label, pts, group, section, extra = {}) => ({ id, label, pts, group, section, ...extra });
const T = (arr) => arr.map((x) => ({ id: x[0], label: x[1] }));

const EMOJI_TOOLS = [
  ['emojiThumbUp', 'Thumbs Up', '👍'], ['emojiThumbDown', 'Thumbs Down', '👎'], ['emojiStar', 'Star', '⭐'], ['emojiHeart', 'Heart', '❤️'],
  ['emojiIdea', 'Idea', '💡'], ['emojiWarning', 'Warning', '⚠️'], ['emojiRocket', 'Rocket', '🚀'], ['emojiFire', 'Fire', '🔥'],
];

export const ALT_DRAW_GROUPS = [
  {
    id: 'cursor', face: 'cursor', label: 'Cursor', defaultTool: 'cursor',
    sections: [{ title: '', tools: T([['cursor', 'Crosshair'], ['dot', 'Dot'], ['cursorArrow', 'Arrow'], ['eraser', 'Eraser']]) }],
  },
  {
    id: 'trendline', face: 'trendline', label: 'Trend line tools', defaultTool: 'trend',
    sections: [
      { title: 'Lines', tools: T([
        ['trend', 'Trend Line'], ['ray', 'Ray'], ['infoLine', 'Info Line'], ['extendedLine', 'Extended Line'], ['trendAngle', 'Trend Angle'],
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
        ['xabcd', 'XABCD Pattern'], ['cypherPattern', 'Cypher Pattern'], ['headAndShoulders', 'Head and Shoulders'], ['abcd', 'ABCD Pattern'], ['trianglePattern', 'Triangle Pattern'], ['threeDrives', 'Three Drives Pattern'],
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
        ['text', 'Text'], ['anchoredText', 'Anchored Text'], ['note', 'Note'], ['anchoredNote', 'Anchored Note'], ['callout', 'Callout'], ['comment', 'Comment'], ['priceLabel', 'Price Label'], ['priceNote', 'Price Note'], ['signpost', 'Signpost'], ['flagMark', 'Flag Mark'], ['balloon', 'Balloon'], ['pin', 'Pin'], ['table', 'Table'],
      ]) },
      { title: 'Content', tools: T([['image', 'Image']]) },
    ],
  },
  {
    id: 'emoji', face: 'emoji', label: 'Emoji and icons', defaultTool: 'emojiThumbUp',
    sections: [{ title: '', tools: EMOJI_TOOLS.map(([id, label]) => ({ id, label })) }],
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
  t('trend', 'Trend Line', 2, 'trendline', 'Lines', { hint: 'Trend Line · click two points or drag' }),
  t('ray', 'Ray', 2, 'trendline', 'Lines'),
  t('infoLine', 'Info Line', 2, 'trendline', 'Lines'),
  t('extendedLine', 'Extended Line', 2, 'trendline', 'Lines'),
  t('trendAngle', 'Trend Angle', 2, 'trendline', 'Lines'),
  t('hline', 'Horizontal Line', 1, 'trendline', 'Lines'),
  t('horizontalRayLine', 'Horizontal Ray', 1, 'trendline', 'Lines'),
  t('vline', 'Vertical Line', 1, 'trendline', 'Lines'),
  t('crossLine', 'Cross Line', 1, 'trendline', 'Lines'),
  t('horizontalSegment', 'Horizontal Segment', 2, 'trendline', 'Lines', { editable: true, defaultText: '+ Add text' }),
  t('verticalRayLine', 'Vertical Ray', 2, 'trendline', 'Lines'),
  t('verticalSegment', 'Vertical Segment', 2, 'trendline', 'Lines'),
  t('priceLine', 'Price Line', 1, 'trendline', 'Lines'),
  t('parallelChannel', 'Parallel Channel', 3, 'trendline', 'Channels'),
  t('regressionTrend', 'Regression Trend', 2, 'trendline', 'Channels'),
  t('flatBottom', 'Flat Top/Bottom', 3, 'trendline', 'Channels'),
  t('disjointAngle', 'Disjoint Channel', 3, 'trendline', 'Channels'),
  t('priceChannelLine', 'Price Channel Line', 3, 'trendline', 'Channels'),
  t('parallelStraightLine', 'Parallel Line', 3, 'trendline', 'Channels'),
  t('pitchfork', 'Pitchfork', 3, 'trendline', 'Pitchforks'),
  t('schiffPitchfork', 'Schiff Pitchfork', 3, 'trendline', 'Pitchforks'),
  t('modifiedSchiffPitchfork', 'Modified Schiff Pitchfork', 3, 'trendline', 'Pitchforks'),
  t('insidePitchfork', 'Inside Pitchfork', 3, 'trendline', 'Pitchforks'),
  // Fibonacci / Gann
  t('fib', 'Fib Retracement', 2, 'gannFib', 'Fibonacci'),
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
  t('elliottTripleCombo', 'Elliott Triple Combo', 6, 'patterns', 'Elliott waves'),
  t('eightWaves', 'Eight Waves', 9, 'patterns', 'Elliott waves'),
  t('anyWaves', 'Any Waves', 'multi', 'patterns', 'Elliott waves', { hint: 'Any Waves · click points, double-click or Enter to finish' }),
  t('cyclicLines', 'Cyclic Lines', 2, 'patterns', 'Cycles'),
  t('timeCycles', 'Time Cycles', 2, 'patterns', 'Cycles'),
  t('sineLine', 'Sine Line', 2, 'patterns', 'Cycles'),
  // Forecast / measurement
  t('longPosition', 'Long Position', 3, 'forecast', 'Projection'),
  t('shortPosition', 'Short Position', 3, 'forecast', 'Projection'),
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
  t('image', 'Image', 1, 'annotations', 'Content', { editable: true, defaultText: '', hint: 'Image · click to place, then paste a same-origin path or data image (external URLs blocked)' }),
];

export const TOOL_SPECS = {
  cursor: { id: 'cursor', label: 'Crosshair', pts: 0, cursor: 'cross', group: 'cursor' },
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

export const DRAW_TOOL_IDS = Object.keys(TOOL_SPECS);
export const isCursorTool = (id) => CUR.has(id);
export const isFreehand = (id) => TOOL_SPECS[id]?.pts === 'free';

// ── helpers ──────────────────────────────────────────────────────────────────
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const dist = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);

function rayEnd(a, b, pw, ph, both = false) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) return { sx: a.x, sy: a.y, ex: b.x, ey: b.y };
  let kMax = Infinity; let kMin = both ? -Infinity : 0;
  if (Math.abs(dx) > 0.001) {
    const k1 = (pw - a.x) / dx; const k2 = (0 - a.x) / dx;
    kMax = Math.min(kMax, Math.max(k1, k2)); kMin = Math.max(kMin, Math.min(k1, k2));
  }
  if (Math.abs(dy) > 0.001) {
    const k1 = (ph - a.y) / dy; const k2 = (0 - a.y) / dy;
    kMax = Math.min(kMax, Math.max(k1, k2)); kMin = Math.max(kMin, Math.min(k1, k2));
  }
  if (!Number.isFinite(kMax)) kMax = 1;
  if (!Number.isFinite(kMin)) kMin = both ? 0 : 0;
  return { sx: a.x + dx * kMin, sy: a.y + dy * kMin, ex: a.x + dx * kMax, ey: a.y + dy * kMax };
}

function fibLevels(p1, p2, ratios = FIB) {
  return ratios.map((r) => ({ r, price: p1.price + (p2.price - p1.price) * r, y: p1.y + (p2.y - p1.y) * r }));
}

function touchRec(rec, key, val) { rec[key].push(val); }

function renderOne(g, d, ctx) {
  const { mk, line, addLabel, px, hexToRgba, pw, ph, fmt, fmtTime, intraday, preview, rec, series } = ctx;
  const color = d.color || '#155dfc';
  const sw = Math.max(1, Math.min(6, Number(d.width) || 1.5));
  const dashRaw = d.lineStyle === 'dashed' ? '7 5' : d.lineStyle === 'dotted' ? '2 4' : '';
  const dash = preview ? '5 4' : dashRaw;
  const op = preview ? 0.85 : 1;
  const type = d.type;
  const A = (d.points || []).map(px);
  const PAL = ['#ff637e', '#ff8904', '#fdc700', '#9ae600', '#05df72', '#00d3f3', '#155dfc', '#9810fa', '#fb64b6', '#00d5be'];
  const FIBCOL = { 0: '#7a7a85', 0.236: '#ff637e', 0.382: '#ff8904', 0.5: '#fdc700', 0.618: '#05df72', 0.786: '#00d3f3', 1: '#155dfc' };
  const fibCol = (r) => FIBCOL[r] || PAL[Math.abs(Math.round(r * 10)) % PAL.length];
  const ratioTxt = (r) => (r === 0 ? '0' : r === 1 ? '1' : String(Number(r.toFixed(3))));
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
      ...(dashArr ? { 'stroke-dasharray': dashArr } : (dash && !preview ? {} : {})),
      ...(preview ? { 'stroke-dasharray': '5 4' } : {}),
    });
    g.appendChild(el);
    const loop = close ? usable.concat([usable[0]]) : usable;
    for (let i = 0; i < loop.length - 1; i += 1) touchRec(rec, 'segments', [loop[i].x, loop[i].y, loop[i + 1].x, loop[i + 1].y]);
  };
  const rect = (x, y, w, h, { fill = null, stroke = color, sw: lw = sw, rx = 0, dashArr = null, opa = op } = {}) => {
    if (![x, y, w, h].every(Number.isFinite)) return;
    g.appendChild(mk('rect', { x, y, width: Math.max(0, w), height: Math.max(0, h), rx, fill: fill || 'none', stroke: stroke || 'none', 'stroke-width': lw, opacity: opa, ...(dashArr ? { 'stroke-dasharray': dashArr } : {}), ...(preview ? { 'stroke-dasharray': '5 4' } : {}) }));
    touchRec(rec, 'boxes', [x, y, w, h]);
  };
  const ellipse = (cx, cy, rx, ry, { fill = null, stroke = color, sw: lw = sw, opa = op, dashArr = null } = {}) => {
    if (![cx, cy, rx, ry].every(Number.isFinite) || rx <= 0 || ry <= 0) return;
    g.appendChild(mk('ellipse', { cx, cy, rx, ry, fill: fill || 'none', stroke: stroke || 'none', 'stroke-width': lw, opacity: opa, ...(dashArr ? { 'stroke-dasharray': dashArr } : {}), ...(preview ? { 'stroke-dasharray': '5 4' } : {}) }));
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
    if (!s) return;
    addLabel(g, x, y, String(s), { color: textCol || col, bg, align, size });
  };
  const stats = (a, b) => {
    const diff = b.price - a.price;
    const pct = a.price ? (diff / a.price) * 100 : 0;
    const bars = Math.abs(Math.round((b.time - a.time) / Math.max(1, ctx.barSec())));
    const sign = diff >= 0 ? '+' : '-';
    return { diff, pct, bars, text: `${sign}${fmt(Math.abs(diff))} (${sign}${Math.abs(pct).toFixed(2)}%) · ${bars} bar${bars === 1 ? '' : 's'}` };
  };
  const badge = (cx, cy, label, { col = color, bg = col, textCol = '#fff', size = 10, minW = 0 } = {}) => {
    const w = Math.max(minW, String(label).length * (size * 0.62) + 12); const h = size + 8;
    const x = cx - w / 2; const y = cy - h / 2;
    rect(x, y, w, h, { fill: bg, stroke: col, sw: 1, rx: 2, opa: 1 });
    const tx = mk('text', { x: cx, y: cy + size * 0.36, fill: textCol, 'font-size': size, 'font-family': ctx.font, 'font-weight': 600, 'text-anchor': 'middle' });
    tx.textContent = String(label); g.appendChild(tx);
    return { x, y, w, h };
  };
  const pill = (x, y, lines, { bg = '#2962ff', col = '#ffffff', align = 'center', size = 11.5, padX = 6, padY = 3, valign = 'middle', weight = 500, border = null, lh = 1.35 } = {}) => {
    const arr = (Array.isArray(lines) ? lines : [lines]).map(String).filter((s) => s !== '');
    const tw = Math.max(10, ...arr.map((l) => l.length)) * size * 0.585;
    const w = tw + padX * 2; const h = arr.length * size * lh + padY * 2;
    const bx = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
    const by = valign === 'middle' ? y - h / 2 : valign === 'bottom' ? y - h : y;
    if (!preview) {
      g.appendChild(mk('rect', { x: bx, y: by, width: w, height: h, rx: 3, fill: bg, stroke: border || bg, 'stroke-width': border ? 1 : 0 }));
      arr.forEach((l, i) => {
        const tx = mk('text', { x: bx + w / 2, y: by + padY + size * lh * (i + 0.5) + size * 0.35, fill: col, 'font-size': size, 'font-family': ctx.font, 'font-weight': weight, 'text-anchor': 'middle' });
        tx.textContent = l; g.appendChild(tx);
      });
    }
    touchRec(rec, 'boxes', [bx, by, w, h]);
    return { bx, by, w, h };
  };
  const smoothThrough = (P, col, w) => {
    // Catmull-Rom spline converted to cubic Béziers: passes through every anchor (Altrady Path style).
    if (P.length < 2) return;
    let dAttr = 'M' + P[0].x.toFixed(1) + ' ' + P[0].y.toFixed(1);
    for (let i = 0; i < P.length - 1; i += 1) {
      const p0 = P[i - 1] || P[i]; const p1 = P[i]; const p2 = P[i + 1]; const p3 = P[i + 2] || P[i + 1];
      const c1x = p1.x + (p2.x - p0.x) / 6; const c1y = p1.y + (p2.y - p0.y) / 6;
      const c2x = p2.x - (p3.x - p1.x) / 6; const c2y = p2.y - (p3.y - p1.y) / 6;
      dAttr += ' C' + c1x.toFixed(1) + ' ' + c1y.toFixed(1) + ' ' + c2x.toFixed(1) + ' ' + c2y.toFixed(1) + ' ' + p2.x.toFixed(1) + ' ' + p2.y.toFixed(1);
    }
    g.appendChild(mk('path', { d: dAttr, fill: 'none', stroke: col, 'stroke-width': w, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', opacity: op, ...(preview ? { 'stroke-dasharray': '5 4' } : {}) }));
    for (let i = 0; i < P.length - 1; i += 1) touchRec(rec, 'segments', [P[i].x, P[i].y, P[i + 1].x, P[i + 1].y]);
  };
  const noteBox = (x, y, text, { col = color, bg = hexToRgba(color, 0.18), align = 'left', size = 11.5, maxW = 190, fixedW = null, fixedH = null, fold = true } = {}) => {
    const lines = String(text || '').split('\n').slice(0, 8);
    const tw = Math.min(maxW, Math.max(34, ...lines.map((l) => l.length)) * (size * 0.58) + (fold ? 24 : 16));
    const lh = size + 4; const th = lines.length * lh + 12;
    const w = fixedW || tw; const h = fixedH || th;
    const bx = align === 'right' ? x - w : x; const by = y - h / 2;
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

  // Single-anchor line tools ───────────────────────────────────────────────────
  if (type === 'hline' || type === 'priceLine') {
    const p = A[0]; if (!ok(p)) return;
    g.appendChild(line(0, p.y, pw, p.y, color, sw, type === 'priceLine' ? '4 4' : dash));
    touchRec(rec, 'segments', [0, p.y, pw, p.y]);
    if (!preview) badge(pw - 1, p.y, fmt(d.points[0].price), { col: type === 'priceLine' ? color : '#303036', bg: type === 'priceLine' ? color : '#303036', textCol: '#0c0c0d', minW: 56 });
    // keep the badge inside the pane (right aligned near price scale)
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
    if (!preview) tag(pw - 6, p.y - 9, fmt(d.points[0].price), { align: 'right' });
  } else if (type === 'arrowMarkUp' || type === 'arrowMarkDown' || type === 'arrowMarkLeft' || type === 'arrowMarkRight') {
    const p = A[0]; if (!ok(p)) return;
    const L = 26;
    const dir = type === 'arrowMarkUp' ? [0, -L] : type === 'arrowMarkDown' ? [0, L] : type === 'arrowMarkLeft' ? [-L, 0] : [L, 0];
    arrowLine({ x: p.x - dir[0] / 2, y: p.y - dir[1] / 2 }, { x: p.x + dir[0] / 2, y: p.y + dir[1] / 2 }, color, Math.max(2, sw), 11);
    touchRec(rec, 'points', [p.x, p.y]);
  } else if (type === 'flagMark') {
    const p = A[0]; if (!ok(p)) return;
    seg(p.x, p.y, p.x, p.y - 26, color, Math.max(1.5, sw));
    const w = Math.max(34, Math.min(110, String(d.text || 'Flag').length * 6.4 + 12));
    g.appendChild(mk('path', { d: `M${p.x} ${p.y - 26} L${p.x + w} ${p.y - 19} L${p.x} ${p.y - 11} Z`, fill: hexToRgba(color, 0.9), stroke: color, 'stroke-width': 1 }));
    touchRec(rec, 'boxes', [p.x, p.y - 27, w, 16]);
    if (d.text) { const tx = mk('text', { x: p.x + 5, y: p.y - 16, fill: '#0c0c0d', 'font-size': 9.5, 'font-family': ctx.font, 'font-weight': 700 }); tx.textContent = d.text; g.appendChild(tx); }
  } else if (type === 'pin') {
    const p = A[0]; if (!ok(p)) return;
    g.appendChild(mk('path', { d: `M${p.x} ${p.y} C${p.x - 4} ${p.y - 10} ${p.x - 11} ${p.y - 15} ${p.x - 11} ${p.y - 24} A11 11 0 1 1 ${p.x + 11} ${p.y - 24} C${p.x + 11} ${p.y - 15} ${p.x + 4} ${p.y - 10} ${p.x} ${p.y} Z`, fill: hexToRgba(color, 0.9), stroke: '#fff', 'stroke-width': 1.2 }));
    g.appendChild(mk('circle', { cx: p.x, cy: p.y - 24, r: 4, fill: '#fff' }));
    touchRec(rec, 'boxes', [p.x - 12, p.y - 36, 24, 36]);
    if (d.text) tag(p.x + 10, p.y - 34, d.text, { align: 'left', col: color });
  } else if (type === 'comment') {
    const p = A[0]; if (!ok(p)) return;
    const b = noteBox(p.x, p.y - 10, d.text || 'Comment', { fold: false, maxW: 180 });
    g.appendChild(mk('path', { d: `M${p.x + 8} ${b.y + b.h} L${p.x + 14} ${b.y + b.h + 7} L${p.x + 20} ${b.y + b.h} Z`, fill: hexToRgba(color, 0.18), stroke: color, 'stroke-width': 1 }));
    touchRec(rec, 'boxes', [b.x, b.y, b.w, b.h + 7]);
  } else if (type === 'priceLabel') {
    const p = A[0]; if (!ok(p)) return;
    const label = d.text && d.text.trim() ? d.text.trim() : fmt(d.points[0].price);
    segDash(0, p.y, pw, p.y, hexToRgba(color, 0.55), 1, '2 3');
    badge(pw - 1, p.y, label, { col: color, bg: color, textCol: '#fff', minW: 56 });
  } else if (type === 'table') {
    const p = A[0]; if (!ok(p)) return;
    let cells = String(d.text || 'Title|Value|A|B').split('|').map((s) => s.trim());
    let cols = 2;
    const cm = /^cols:(\d+)$/i.exec(cells[0] || '');
    if (cm) { cols = Math.max(1, Math.min(8, Number(cm[1]))); cells = cells.slice(1); }
    const rows = Math.max(1, Math.ceil(cells.length / cols));
    const cw = 78; const ch = 24; const w = cw * cols; const h = ch * rows;
    rect(p.x, p.y, w, h, { fill: 'rgba(24,24,27,0.92)', stroke: color, sw: 1, rx: 4 });
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const x = p.x + c * cw; const y = p.y + r * ch;
        if (r > 0) { g.appendChild(line(x, y, x + cw, y, color, 0.7)); touchRec(rec, 'segments', [x, y, x + cw, y]); }
        if (c > 0) { g.appendChild(line(x, y, x, y + ch, color, 0.7)); touchRec(rec, 'segments', [x, y, x, y + ch]); }
        const tx = mk('text', { x: x + 6, y: y + 16, fill: r === 0 ? '#f4f4f5' : '#cacace', 'font-size': 10.5, 'font-family': ctx.font, 'font-weight': r === 0 ? 600 : 400 });
        tx.textContent = cells[r * cols + c] || ''; g.appendChild(tx);
      }
    }
  } else if (type === 'image') {
    const p = A[0]; if (!ok(p)) return;
    const url = String(d.text || '').trim();
    const scale = ctx.annotationScale || 1;
    const w = 160 * scale; const h = 100 * scale;
    const allowed = (url.startsWith('/') && !url.startsWith('//'))
      || (/^data:image\/(png|jpe?g|gif|webp);base64,/i.test(url) && url.length <= 256 * 1024);
    if (allowed) {
      const img = mk('image', { href: url, x: p.x - w / 2, y: p.y - h / 2, width: w, height: h, preserveAspectRatio: 'xMidYMid meet', opacity: preview ? 0.85 : 1 });
      g.appendChild(img);
      touchRec(rec, 'boxes', [p.x - w / 2, p.y - h / 2, w, h]);
      rect(p.x - w / 2, p.y - h / 2, w, h, { fill: 'none', stroke: hexToRgba(color, 0.5), sw: 1 });
    } else {
      rect(p.x - w / 2, p.y - h / 2, w, h, { fill: 'rgba(24,24,27,0.85)', stroke: color, sw: 1, rx: 4 });
      tag(p.x, p.y - 8, 'Image', { align: 'center', col: color });
      tag(p.x, p.y + 8, url ? 'external image blocked' : 'double-click to set image', { align: 'center', col: '#a2a2aa', size: 8.5 });
      touchRec(rec, 'boxes', [p.x - w / 2, p.y - h / 2, w, h]);
    }
  } else if (type.startsWith('emoji')) {
    const p = A[0]; if (!ok(p)) return;
    const tx = mk('text', { x: p.x, y: p.y + 7, 'font-size': 22, 'text-anchor': 'middle', opacity: op });
    tx.textContent = d.text || '👍';
    g.appendChild(tx);
    touchRec(rec, 'boxes', [p.x - 14, p.y - 16, 28, 32]);
  } else if (type === 'anchoredText') {
    const p = A[0]; if (!ok(p)) return;
    g.appendChild(mk('circle', { cx: p.x, cy: p.y, r: 3, fill: color }));
    const tx = mk('text', { x: p.x + 8, y: p.y - 8, fill: color, 'font-size': 13, 'font-weight': 600, 'font-family': ctx.font, 'paint-order': 'stroke', stroke: 'rgba(12,12,13,0.85)', 'stroke-width': 3, opacity: op });
    tx.textContent = String(d.text || 'Anchored text'); g.appendChild(tx);
    touchRec(rec, 'boxes', [p.x + 4, p.y - 24, Math.max(40, String(d.text || '').length * 7.4), 24]);
  } else if (type === 'note') {
    const p = A[0]; if (!ok(p)) return;
    noteBox(p.x + 6, p.y - 18, d.text || 'Note', { col: color });
  } else if (type === 'text') {
    const p = A[0]; if (!ok(p)) return;
    const tx = mk('text', { x: p.x, y: p.y, fill: d.textColor || color, 'font-size': Number(d.fontSize) || 13, 'font-weight': 600, 'font-family': ctx.font, 'paint-order': 'stroke', stroke: 'rgba(12,12,13,0.85)', 'stroke-width': 3, 'stroke-linejoin': 'round', opacity: op });
    tx.textContent = String(d.text || 'Text'); g.appendChild(tx);
    touchRec(rec, 'boxes', [p.x - 4, p.y - 16, Math.max(30, String(d.text || '').length * 7.6), 22]);
  } else if (type === 'anchoredVwap') {
    // Altrady Anchored VWAP: from the anchor bar to the latest bar, hlc3 volume-weighted average with ±1 standard-deviation bands
    // (#1e88e5 line, #4caf50 bands, soft green band fill) and a right-hand price pill.
    const p = A[0]; if (!ok(p)) return;
    const candles = ctx.candles || [];
    if (!candles.length) return;
    const idx = candles.findIndex((c) => c.time >= d.points[0].time);
    if (idx < 0) { if (!preview) tag(p.x, p.y - 10, 'Anchored VWAP unavailable: anchor in future', { align: 'left', col: '#f59e0b', size: 10 }); return; }
    if (!candles.slice(idx).some((c) => Number(c.volume) > 0)) {
      if (!preview) tag(p.x, p.y - 10, 'Anchored VWAP unavailable: no volume', { align: 'left', col: '#f59e0b', size: 10 });
      return;
    }
    let c1 = 0; let c2 = 0; let c3 = 0; let lastVw = 0;
    const vwapPts = []; const upPts = []; const loPts = [];
    for (let i = idx; i < candles.length; i += 1) {
      const c = candles[i]; const vol = Math.max(0, Number(c.volume) || 0); const tp = (c.high + c.low + c.close) / 3;
      c1 += tp * vol; c2 += tp * tp * vol; c3 += vol;
      const vw = c3 > 0 ? c1 / c3 : tp; const sd = c3 > 0 ? Math.sqrt(Math.max(0, c2 / c3 - vw * vw)) : 0;
      lastVw = vw;
      const q = px({ time: c.time, price: vw }); const qu = px({ time: c.time, price: vw + sd }); const ql = px({ time: c.time, price: vw - sd });
      if (ok(q)) vwapPts.push(q); if (ok(qu)) upPts.push(qu); if (ok(ql)) loPts.push(ql);
    }
    if (upPts.length >= 2 && loPts.length >= 2) {
      g.appendChild(mk('polygon', { points: upPts.concat(loPts.slice().reverse()).map((q) => q.x.toFixed(1) + ',' + q.y.toFixed(1)).join(' '), fill: 'rgba(76, 175, 80, 0.07)' }));
    }
    if (upPts.length >= 2) poly(upPts, { col: '#4caf50', w: Math.max(1, sw - 0.3), opa: op });
    if (loPts.length >= 2) poly(loPts, { col: '#4caf50', w: Math.max(1, sw - 0.3), opa: op });
    if (vwapPts.length >= 2) poly(vwapPts, { col: '#1e88e5', w: Math.max(1.2, sw - 0.2), opa: op });
    const lastV = vwapPts[vwapPts.length - 1];
    if (lastV && !preview) pill(pw - 4, lastV.y, [fmt(lastVw)], { bg: '#1e88e5', col: '#ffffff', align: 'right', size: 10.5, padX: 5, padY: 2 });
  } else if (type === 'anchoredText' || type === 'comment') {
    // handled above
  } else if (type === 'image') {
    // handled above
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
      if (d.text && !preview) pill((a.x + b.x) / 2, a.y - 6, [d.text], { bg: 'rgba(24,24,27,0.85)', col: '#d1d4dc', align: 'center', size: 10.5, padX: 7, padY: 2, valign: 'bottom' });
    }
    else if (type === 'verticalSegment') { b = { x: a.x, y: b.y }; seg(a.x, a.y, b.x, b.y, color, sw); }
    else if (type === 'verticalRayLine') {
      const ey = b.y >= a.y ? ph : 0; seg(a.x, a.y, a.x, ey, color, sw);
    } else if (type === 'trend' || type === 'infoLine' || type === 'trendAngle') {
      seg(a.x, a.y, b.x, b.y, color, sw);
      if (type === 'infoLine' && !preview) tag((a.x + b.x) / 2, Math.min(a.y, b.y) - 16, stats(d.points[0], d.points[1]).text, { align: 'center', col: color, size: 9.5 });
      if (type === 'trendAngle' && !preview) {
        const ang = Math.atan2(-(b.y - a.y), b.x - a.x) * 180 / Math.PI;
        tag(b.x + 8, b.y - 10, `${ang.toFixed(2)}°`, { align: 'left', col: color, size: 9.5 });
      }
    } else if (type === 'ray') {
      const e = rayEnd(a, b, pw, ph, false); seg(e.sx, e.sy, e.ex, e.ey, color, sw);
    } else if (type === 'extendedLine') {
      const e = rayEnd(a, b, pw, ph, true); seg(e.sx, e.sy, e.ex, e.ey, color, sw);
    } else if (type === 'arrowMarker') {
      const dx = b.x - a.x; const dy = b.y - a.y; const len = Math.hypot(dx, dy) || 1;
      const ux = dx / len; const uy = dy / len; const nx = -uy; const ny = ux;
      const hw = Math.max(3, sw * 2.2); const hl = Math.min(18, len * 0.42); const hh = Math.max(7, hw * 2.4);
      const bx = a.x + ux * (len - hl); const by = a.y + uy * (len - hl);
      poly([{ x: a.x + nx * hw, y: a.y + ny * hw }, { x: bx + nx * hw, y: by + ny * hw }, { x: bx + nx * hh, y: by + ny * hh }, b, { x: bx - nx * hh, y: by - ny * hh }, { x: bx - nx * hw, y: by - ny * hw }, { x: a.x - nx * hw, y: a.y - ny * hw }], { close: true, fill: color, col: color, w: 1 });
      if (!preview && d.text) tag(a.x - ux * 10, a.y - uy * 10, d.text, { align: ux >= 0 ? 'right' : 'left', col: color });
    } else if (type === 'arrow') {
      arrowLine(a, b, color, Math.max(1.5, sw), 12);
    }
  } else if (type === 'forecast') {
    // Altrady Forecast: quarter-ellipse from the source anchor to the target anchor with a filled arrowhead, target dot,
    // blue source/target label pills (price + date, move % and duration) and a ✓ SUCCESS / ✕ FAILURE status pill.
    if (!ok(A[0]) || !ok(A[1]) || !d.points || !d.points[1]) return;
    const I = A[0]; const R = A[1];
    const BLUE = '#2962FF'; const fw = Math.max(1.6, sw);
    const arc = [];
    for (let i = 0; i <= 32; i += 1) { const ang = (i / 32) * (Math.PI / 2); arc.push({ x: I.x + (R.x - I.x) * Math.sin(ang), y: R.y + (I.y - R.y) * Math.cos(ang) }); }
    poly(arc, { col: BLUE, w: fw, opa: op });
    const pv = arc[arc.length - 2]; const angA = Math.atan2(R.y - pv.y, R.x - pv.x); const hs = Math.max(8, 4 * fw); const hw = hs * 0.42;
    const ax1 = R.x - hs * Math.cos(angA) + hw * Math.sin(angA); const ay1 = R.y - hs * Math.sin(angA) - hw * Math.cos(angA);
    const ax2 = R.x - hs * Math.cos(angA) - hw * Math.sin(angA); const ay2 = R.y - hs * Math.sin(angA) + hw * Math.cos(angA);
    g.appendChild(mk('polygon', { points: R.x + ',' + R.y + ' ' + ax1 + ',' + ay1 + ' ' + ax2 + ',' + ay2, fill: BLUE, stroke: BLUE, 'stroke-width': 1 }));
    ellipse(R.x, R.y, 3, 3, { fill: '#202020', stroke: '#202020', sw: 0 });
    const p0 = d.points[0]; const p1 = d.points[1];
    const pDec = (v) => { const t = String(fmt(v)).replace(/[^0-9.]/g, ''); return (t.split('.')[1] || '').length; };
    const digits = Math.max(2, Math.min(6, Math.max(pDec(p0.price), pDec(p1.price))));
    const nf = (v, dd) => Number(v).toLocaleString('en-US', { minimumFractionDigits: dd, maximumFractionDigits: dd });
    const dt = (t) => { const dd = new Date(t * 1000); const p2 = (n) => String(n).padStart(2, '0'); return dd.getFullYear() + '-' + p2(dd.getMonth() + 1) + '-' + p2(dd.getDate()) + ' ' + p2(dd.getHours()) + ':' + p2(dd.getMinutes()); };
    const durTxt = (ms) => { const t = Math.floor(Math.abs(ms) / 1000); const parts = [[Math.floor(t / 86400), 'd'], [Math.floor(t / 3600) % 24, 'h'], [Math.floor(t / 60) % 60, 'm'], [t % 60, 's']].filter(([v]) => v !== 0); return parts.length === 0 ? '0s' : parts.slice(0, 2).map(([v, u]) => v + u).join(' '); };
    const up = R.y <= I.y;
    if (!preview) {
      pill(I.x, I.y + (up ? 8 : -8), [nf(p0.price, digits), dt(p0.time)], { bg: 'rgba(41, 98, 255, 0.9)', col: '#ffffff', align: 'center', size: 11.5, padX: 6, padY: 3, valign: up ? 'top' : 'bottom', border: BLUE });
      const chg = p1.price - p0.price; const pct = p0.price ? (chg / p0.price) * 100 : 0;
      const lines = [(chg >= 0 ? '+' : '-') + nf(Math.abs(chg), digits) + ' (' + Math.abs(pct).toFixed(2) + '%) in ' + durTxt((p1.time - p0.time) * 1000), nf(p1.price, digits) + ' ' + dt(p1.time)];
      const tb = pill(R.x, R.y + (up ? -8 : 8), lines, { bg: BLUE, col: '#ffffff', align: 'center', size: 11.5, padX: 6, padY: 3, valign: up ? 'bottom' : 'top', border: BLUE });
      const candles = ctx.candles || [];
      // Deadline first; only candles at/after creation count [CHART-18].
      const createdAt = Number(d.createdAt) || p0.time;
      let hit = false; let passed = false;
      for (const c of candles) {
        if (c.time < createdAt) continue;
        if (c.time > p1.time) { passed = true; break; }
        if (up ? c.high >= p1.price : c.low <= p1.price) { hit = true; break; }
      }
      if (!hit && candles.length && candles[candles.length - 1].time > p1.time) passed = true;
      if (hit) pill(R.x, up ? tb.by - 4 : tb.by + tb.h + 4, ['✓ SUCCESS'], { bg: '#4caf50', col: '#ffffff', align: 'center', size: 11.5, padX: 8, padY: 2, valign: up ? 'bottom' : 'top', weight: 700 });
      else if (passed) pill(R.x, up ? tb.by - 4 : tb.by + tb.h + 4, ['✕ FAILURE'], { bg: '#F23645', col: '#ffffff', align: 'center', size: 11.5, padX: 8, padY: 2, valign: up ? 'bottom' : 'top', weight: 700 });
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
      grad.appendChild(mk('stop', { offset: '0%', 'stop-color': '#2962ff', 'stop-opacity': preview ? 0.14 : 0.24 }));
      grad.appendChild(mk('stop', { offset: '100%', 'stop-color': '#9c27b0', 'stop-opacity': preview ? 0.14 : 0.24 }));
    } catch { grad = null; }
    const pts = [f].concat(arc);
    g.appendChild(mk('polygon', { points: pts.map((q) => q.x.toFixed(1) + ',' + q.y.toFixed(1)).join(' '), fill: grad ? 'url(#' + gid + ')' : 'rgba(41, 98, 255, 0.2)' }));
    if (grad) g.appendChild(grad);
    const edge = arc[arc.length - 1];
    seg(f.x, f.y, edge.x, edge.y, PC, pw2, { dash: '' });
    poly(arc, { col: PC, w: pw2, opa: op });
    for (let i = 0; i < arc.length - 1; i += 1) touchRec(rec, 'segments', [arc[i].x, arc[i].y, arc[i + 1].x, arc[i + 1].y]);
  } else if (type === 'parallelChannel' || type === 'priceChannelLine' || type === 'parallelStraightLine') {
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    const x1 = Math.min(a.x, b.x); const x2 = Math.max(a.x, b.x);
    if (x2 - x1 < 2) return;
    const yAt = (x) => a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x);
    const baseL = { x: x1, y: yAt(x1) }; const baseR = { x: x2, y: yAt(x2) };
    let off = (b.y - a.y) >= 0 ? Math.max(40, Math.abs(b.x - a.x) * 0.35) : -Math.max(40, Math.abs(b.x - a.x) * 0.35);
    if (ok(A[2])) off = A[2].y - yAt(A[2].x);
    const l2 = { x: x1, y: baseL.y + off }; const r2 = { x: x2, y: baseR.y + off };
    g.appendChild(mk('polygon', { points: baseL.x + ',' + baseL.y + ' ' + baseR.x + ',' + baseR.y + ' ' + r2.x + ',' + r2.y + ' ' + l2.x + ',' + l2.y, fill: hexToRgba(color, preview ? 0.08 : 0.2) }));
    seg(baseL.x, baseL.y, baseR.x, baseR.y, color, Math.max(1.5, sw));
    seg(l2.x, l2.y, r2.x, r2.y, color, Math.max(1.5, sw));
    segDash(baseL.x, baseL.y + off / 2, baseR.x, baseR.y + off / 2, hexToRgba(color, 0.85), 1, '5 4');
    seg(baseL.x, baseL.y, l2.x, l2.y, hexToRgba(color, 0.45), 1, '3 3');
    seg(baseR.x, baseR.y, r2.x, r2.y, hexToRgba(color, 0.45), 1, '3 3');
    touchRec(rec, 'points', [(baseL.x + baseR.x) / 2, (baseL.y + baseR.y) / 2]);
    touchRec(rec, 'points', [(l2.x + r2.x) / 2, (l2.y + r2.y) / 2]);
  } else if (type === 'flatBottom') {
    if (!ok(A[0]) || !ok(A[1]) || !ok(A[2])) return;
    const a = A[0]; const b = A[1]; const c = A[2];
    seg(a.x, a.y, b.x, b.y, color, Math.max(1.5, sw));
    seg(0, c.y, pw, c.y, color, Math.max(1.5, sw));
    g.appendChild(mk('polygon', { points: a.x + ',' + a.y + ' ' + b.x + ',' + b.y + ' ' + b.x + ',' + c.y + ' ' + a.x + ',' + c.y, fill: hexToRgba(color, preview ? 0.07 : 0.16) }));
    segDash(a.x, a.y, a.x, c.y, hexToRgba(color, 0.45), 1, '3 3');
    segDash(b.x, b.y, b.x, c.y, hexToRgba(color, 0.45), 1, '3 3');
    touchRec(rec, 'points', [c.x, c.y]);
  } else if (type === 'disjointAngle') {
    if (!ok(A[0]) || !ok(A[1]) || !ok(A[2])) return;
    const a = A[0]; const b = A[1]; const c = A[2];
    const dx = b.x - a.x; const dy = b.y - a.y;
    if (Math.hypot(dx, dy) < 2) return;
    const e1 = rayEnd(a, b, pw, ph, false);
    const e2 = rayEnd(c, { x: c.x + dx, y: c.y + dy }, pw, ph, false);
    seg(e1.sx, e1.sy, e1.ex, e1.ey, color, Math.max(1.5, sw));
    seg(e2.sx, e2.sy, e2.ex, e2.ey, color, Math.max(1.5, sw));
    const cEnd = { x: c.x + dx, y: c.y + dy };
    g.appendChild(mk('polygon', { points: a.x + ',' + a.y + ' ' + b.x + ',' + b.y + ' ' + cEnd.x + ',' + cEnd.y + ' ' + c.x + ',' + c.y, fill: hexToRgba(color, preview ? 0.06 : 0.14) }));
    segDash(a.x, a.y, c.x, c.y, hexToRgba(color, 0.4), 1, '3 3');
    segDash(b.x, b.y, cEnd.x, cEnd.y, hexToRgba(color, 0.4), 1, '3 3');
  } else if (type === 'regressionTrend') {
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    const candles = ctx.candles || [];
    const t0 = Math.min(d.points[0].time, d.points[1].time); const t1 = Math.max(d.points[0].time, d.points[1].time);
    const seg0 = candles.filter((c) => c.time >= t0 && c.time <= t1);
    if (seg0.length >= 3) {
      // linear regression of close vs bar index → convert to screen
      const n = seg0.length; let sx = 0; let sy = 0; let sxx = 0; let sxy = 0;
      for (let i = 0; i < n; i += 1) { sx += i; sy += seg0[i].close; sxx += i * i; sxy += i * seg0[i].close; }
      const denom = n * sxx - sx * sx; const m = denom ? (n * sxy - sx * sy) / denom : 0; const c0 = (sy - m * sx) / n;
      const pts = seg0.map((c, i) => px({ time: c.time, price: c0 + m * i })).filter(ok);
      let sd = 0; seg0.forEach((c, i) => { sd += (c.close - (c0 + m * i)) ** 2; }); sd = Math.sqrt(sd / n);
      const upPts = seg0.map((c, i) => px({ time: c.time, price: c0 + m * i + sd })).filter(ok);
      const dnPts = seg0.map((c, i) => px({ time: c.time, price: c0 + m * i - sd })).filter(ok);
      if (pts.length >= 2) {
        poly(pts, { col: color, w: Math.max(1.5, sw) });
        poly(upPts, { col: hexToRgba(color, 0.55), w: 1, dashArr: '4 3' });
        poly(dnPts, { col: hexToRgba(color, 0.55), w: 1, dashArr: '4 3' });
        const fillPts = upPts.concat(dnPts.slice().reverse());
        if (fillPts.length >= 4) { g.appendChild(mk('polygon', { points: fillPts.map((q) => `${q.x},${q.y}`).join(' '), fill: hexToRgba(color, preview ? 0.05 : 0.09) })); }
        const pEndA = pts[0]; const pEndB = pts[pts.length - 1];
        touchRec(rec, 'points', [pEndA.x, pEndA.y]); touchRec(rec, 'points', [pEndB.x, pEndB.y]);
      }
    } else {
      seg(a.x, a.y, b.x, b.y, color, sw);
      seg(a.x, a.y + 14, b.x, b.y + 14, color, sw);
      seg(a.x, a.y - 14, b.x, b.y - 14, color, sw);
    }
  } else if (type === 'pitchfork' || type === 'schiffPitchfork' || type === 'modifiedSchiffPitchfork' || type === 'insidePitchfork') {
    if (!ok(A[0]) || !ok(A[1]) || !ok(A[2])) return;
    const P0 = A[0]; const P1 = A[1]; const P2 = A[2];
    let O; let M; let S1 = P1; let S2 = P2;
    if (type === 'pitchfork') { O = P0; M = mid(P1, P2); }
    else if (type === 'schiffPitchfork') { O = mid(P0, P1); M = mid(P1, P2); }
    else if (type === 'modifiedSchiffPitchfork') { const mm = mid(P1, P2); O = { x: (P0.x + mm.x) / 2, y: (P0.y + mm.y) / 2 }; M = mm; S1 = mid(P1, P2); S2 = P2; }
    else { O = mid(P0, P1); M = mid(P1, P1) ; M = mid(mid(P0, P1), P2); S1 = mid(P1, P2); S2 = P2; }
    const dx = M.x - O.x; const dy = M.y - O.y;
    const fwd = (start) => rayEnd(start, { x: start.x + dx, y: start.y + dy }, pw, ph, false);
    const e0 = fwd(O); seg(O.x, O.y, e0.ex, e0.ey, color, Math.max(1.6, sw));
    const e1 = fwd(S1); const e2 = fwd(S2);
    seg(S1.x, S1.y, e1.ex, e1.ey, color, sw); seg(S2.x, S2.y, e2.ex, e2.ey, color, sw);
    g.appendChild(mk('polygon', { points: S1.x + ',' + S1.y + ' ' + e1.ex + ',' + e1.ey + ' ' + e2.ex + ',' + e2.ey + ' ' + S2.x + ',' + S2.y, fill: hexToRgba(color, preview ? 0.05 : 0.1) }));
    segDash(P1.x, P1.y, P2.x, P2.y, hexToRgba(color, 0.5), 1, '3 3');
    touchRec(rec, 'points', [S1.x, S1.y]); touchRec(rec, 'points', [S2.x, S2.y]);
  } else if (type === 'fib') {
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    const x1 = Math.min(a.x, b.x); const x2 = Math.max(a.x, b.x);
    if (x2 - x1 < 2) return;
    const lvls = fibLevels(a, b);
    for (let i = 0; i < lvls.length - 1; i += 1) {
      const y0 = lvls[i].y; const y1 = lvls[i + 1].y;
      g.appendChild(mk('rect', { x: x1, y: Math.min(y0, y1), width: x2 - x1, height: Math.abs(y1 - y0), fill: hexToRgba(fibCol(lvls[i + 1].r), preview ? 0.07 : 0.15) }));
      touchRec(rec, 'boxes', [x1, Math.min(y0, y1), x2 - x1, Math.abs(y1 - y0)]);
    }
    for (const lv of lvls) {
      const col = fibCol(lv.r);
      seg(x1, lv.y, x2, lv.y, col, lv.r === 0 || lv.r === 1 ? Math.max(1.4, sw) : Math.max(1, sw));
      if (!preview) tag(x2, lv.y - 9, ratioTxt(lv.r), { align: 'right', col, size: 9.5 });
    }
    segDash(a.x, a.y, b.x, b.y, 'rgba(202,202,206,0.6)', 1, '2 4');
  } else if (type === 'fibonacciLine') {
    if (!ok(A[0]) || !ok(A[1]) || !ok(A[2])) return;
    const a = A[0]; const b = A[1]; const c = A[2];
    const offx = c.x - a.x; const offy = c.y - a.y;
    const at = (r) => ({ p1: { x: a.x + offx * r, y: a.y + offy * r }, p2: { x: b.x + offx * r, y: b.y + offy * r } });
    const lv = FIB;
    for (let i = 0; i < lv.length - 1; i += 1) {
      const L1 = at(lv[i]); const L2 = at(lv[i + 1]);
      g.appendChild(mk('polygon', { points: L1.p1.x + ',' + L1.p1.y + ' ' + L1.p2.x + ',' + L1.p2.y + ' ' + L2.p2.x + ',' + L2.p2.y + ' ' + L2.p1.x + ',' + L2.p1.y, fill: hexToRgba(fibCol(lv[i + 1]), preview ? 0.06 : 0.13) }));
    }
    lv.forEach((r) => {
      const L = at(r); const col = fibCol(r);
      seg(L.p1.x, L.p1.y, L.p2.x, L.p2.y, col, r === 0 || r === 1 ? Math.max(1.5, sw) : Math.max(1, sw));
      if (!preview) tag(L.p2.x + 4, L.p2.y - 8, ratioTxt(r), { align: 'left', col, size: 9 });
    });
    segDash(a.x, a.y, c.x, c.y, 'rgba(202,202,206,0.5)', 1, '3 3');
    segDash(b.x, b.y, c.x + (b.x - a.x), c.y + (b.y - a.y), 'rgba(202,202,206,0.5)', 1, '3 3');
  } else if (type === 'fibonacciExtension') {
    if (!ok(A[0]) || !ok(A[1]) || !ok(A[2])) return;
    const a = A[0]; const b = A[1]; const c = A[2];
    segDash(a.x, a.y, b.x, b.y, 'rgba(202,202,206,0.7)', 1.2, '4 3'); segDash(b.x, b.y, c.x, c.y, 'rgba(202,202,206,0.7)', 1.2, '4 3');
    const x1 = Math.min(b.x, c.x); const x2 = Math.max(b.x, c.x);
    FIB_EXT.forEach((r, i) => {
      const y = c.y + (b.y - a.y) * r;
      if (!Number.isFinite(y)) return;
      const col = r === 1 ? '#05df72' : PAL[(i + 1) % PAL.length];
      seg(x1, y, x2, y, col, r === 1 || r === 0 ? Math.max(1.3, sw) : Math.max(1, sw));
      if (!preview) tag(x1, y - 9, ratioTxt(r), { align: 'left', col, size: 9.5 });
    });
  } else if (type === 'fibTimeZone' || type === 'trendBasedFibTime') {
    // Altrady Fib Time Zone: vertical lines on rounded data indexes A + (B−A)·coeff (1,2,3,5,8…), top pills with the coefficient.
    // Trend-Based Fib Time: wedge A→B→C, lines measured from C in (B−A) steps at 0/.382/.618/1/1.382/1.618/2/2.382/2.618/3 with tinted bands.
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    let baseT = d.points[0].time; let stepT = d.points[1].time - d.points[0].time;
    const trend = type === 'trendBasedFibTime';
    if (trend) {
      if (!ok(A[2])) return;
      segDash(a.x, a.y, b.x, b.y, '#787b86', Math.max(1.3, sw), preview ? '5 4' : '5 3');
      segDash(b.x, b.y, A[2].x, A[2].y, '#787b86', Math.max(1.3, sw), preview ? '5 4' : '5 3');
      baseT = d.points[2].time; stepT = d.points[1].time - d.points[0].time;
    } else {
      segDash(a.x, a.y, b.x, b.y, '#787b86', 1, preview ? '5 4' : '4 3');
    }
    if (Math.abs(stepT) < 1) return;
    const anchorX = ctx.xForTime(baseT);
    const stepX = ctx.xForTime(baseT + stepT) - anchorX;
    if (!Number.isFinite(anchorX) || !Number.isFinite(stepX) || Math.abs(stepX) < 0.01) return;
    if (!trend) {
      const FC = ['#787b86', '#fdc700', '#9ae600', '#05df72', '#05df72', '#00d3f3', '#00d3f3', '#155dfc', '#9810fa', '#fb64b6', '#ff8904'];
      const cf = [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89];
      cf.forEach((v, i) => {
        const x = anchorX + stepX * Math.round(v);
        if (x < -2 || x > pw + 2) return;
        const col = FC[i] || '#155dfc';
        seg(x, 0, x, ph, col, Math.max(1.2, sw), { dash: '' });
        if (!preview) {
          const txt = String(v); const bw = Math.max(18, txt.length * 7 + 10);
          const bx = Math.min(Math.max(2, x - bw / 2), pw - bw - 2);
          g.appendChild(mk('rect', { x: bx, y: 4, width: bw, height: 18, rx: 3, fill: col, opacity: 0.95 }));
          const tx = mk('text', { x: bx + bw / 2, y: 17, fill: '#0c0c0d', 'font-size': 10, 'font-family': ctx.font, 'font-weight': 700, 'text-anchor': 'middle' }); tx.textContent = txt; g.appendChild(tx);
          touchRec(rec, 'boxes', [bx, 4, bw, 18]);
        }
      });
    } else {
      const TL = [[0, '#787b86'], [0.382, '#f23645'], [0.618, '#4caf50'], [1, '#089981'], [1.382, '#00bcd4'], [1.618, '#787b86'], [2, '#2962ff'], [2.382, '#e91e63'], [2.618, '#9c27b0'], [3, '#673ab7']];
      let prevX = null;
      TL.forEach(([cf, col]) => {
        const x = anchorX + stepX * Math.round(cf);
        if (!Number.isFinite(x)) return;
        if (prevX != null && x >= -2 && x <= pw + 2) {
          g.appendChild(mk('rect', { x: Math.min(prevX, x), y: 0, width: Math.abs(x - prevX), height: ph, fill: hexToRgba(col, preview ? 0.03 : 0.1), opacity: op }));
          touchRec(rec, 'boxes', [Math.min(prevX, x), 0, Math.abs(x - prevX), ph]);
        }
        prevX = x;
        if (x < -2 || x > pw + 2) return;
        seg(x, 0, x, ph, col, Math.max(1.2, sw), { dash: '' });
        if (!preview) tag(x + 3, ph - 12, String(cf), { align: 'left', col, size: 9.5, bg: 'rgba(12,12,13,0.72)' });
      });
    }
  } else if (type === 'pitchfan') {
    // Altrady Pitchfan: Andrews pitchfork "fan" variant — median P0→mid(P1,P2), rays through ±25% and ±50%… of the P1→P2 chord,
    // cyan inner bands, blue outer bands, red median + channel segment.
    if (!ok(A[0]) || !ok(A[1]) || !ok(A[2])) return;
    const p0 = A[0]; const p1 = A[1]; const p2 = A[2];
    const mp = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
    const half = { x: (p2.x - p1.x) / 2, y: (p2.y - p1.y) / 2 };
    const lvl = (v, h) => ({ x: mp.x + half.x * v * h, y: mp.y + half.y * v * h });
    const ext = (pt) => { const e = rayEnd(p0, pt, pw, ph, false); return { x: e.ex, y: e.ey }; };
    const MID = '#f23645';
    [1, -1].forEach((h) => {
      let W = ext(mp);
      [[0.5, '#00bcd4'], [1, '#2962ff']].forEach(([v, col]) => {
        const far = ext(lvl(v, h));
        g.appendChild(mk('polygon', { points: p0.x + ',' + p0.y + ' ' + W.x + ',' + W.y + ' ' + far.x + ',' + far.y, fill: hexToRgba(col, preview ? 0.06 : 0.18) }));
        touchRec(rec, 'segments', [p0.x, p0.y, far.x, far.y]);
        W = far;
      });
    });
    seg(p1.x, p1.y, p2.x, p2.y, MID, Math.max(1.5, sw), { dash: '' });
    const med = ext(mp); seg(p0.x, p0.y, med.x, med.y, MID, Math.max(1.5, sw), { dash: '' });
    [[0.5, '#00bcd4'], [1, '#2962ff']].forEach(([v, col]) => {
      [1, -1].forEach((h) => { const far = ext(lvl(v, h)); seg(p0.x, p0.y, far.x, far.y, col, Math.max(1.4, sw), { dash: '' }); });
    });
  } else if (type === 'fibonacciSpeedResistanceFan') {
    // Altrady Fib Speed Resistance Fan: origin P0 and opposite corner P1 define a grid.
    // Price levels fan from P0 to x=P1.x (y between P0.y and P1.y); time levels fan from P0 to y=P1.y (x between P0.x and P1.x).
    // Filled wedges between adjacent rays, grid lines, clipped rays, labels on the four sides.
    if (!ok(A[0]) || !ok(A[1])) return;
    const P0 = A[0]; const P1 = A[1];
    const I = P1.x - P0.x; const R = P1.y - P0.y;
    if (Math.abs(I) < 2 || Math.abs(R) < 2) return;
    const D = Math.min(P0.x, P1.x); const N = Math.max(P0.x, P1.x); const Bt = Math.min(P0.y, P1.y); const F = Math.max(P0.y, P1.y);
    const PL = [[0, '#787b86'], [0.25, '#ff9800'], [0.382, '#00bcd4'], [0.5, '#4caf50'], [0.618, '#089981'], [0.75, '#2962ff'], [1, '#787b86']];
    const TL = PL;
    const rev = (v) => 1 - v;
    const pY = (v) => P0.y + R * rev(v);
    const pX = (v) => P0.x + I * rev(v);
    // far intersection of the price ray P0 → (P1.x, pY(v)) with the pane's right/left edge
    const farPrice = (v) => {
      const tx = P1.x; const ty = pY(v); const dx = tx - P0.x; const dy = ty - P0.y;
      if (dx === 0) return { x: P0.x, y: dy > 0 ? ph : 0 };
      const t = ((dx > 0 ? pw : 0) - P0.x) / dx;
      return { x: P0.x + dx * t, y: P0.y + dy * t };
    };
    const farTime = (v) => {
      const tx = pX(v); const ty = P1.y; const dx = tx - P0.x; const dy = ty - P0.y;
      if (dy === 0) return { x: dx > 0 ? pw : 0, y: P0.y };
      const t = ((dy > 0 ? ph : 0) - P0.y) / dy;
      return { x: P0.x + dx * t, y: P0.y + dy * t };
    };
    // background wedges (colour of the outer / next level, 20% alpha)
    for (let i = 0; i < PL.length - 1; i += 1) {
      const f1 = farPrice(PL[i][0]); const f2 = farPrice(PL[i + 1][0]);
      g.appendChild(mk('polygon', { points: P0.x + ',' + P0.y + ' ' + f1.x + ',' + f1.y + ' ' + f2.x + ',' + f2.y, fill: hexToRgba(PL[i + 1][1], preview ? 0.06 : 0.2) }));
    }
    for (let i = 0; i < TL.length - 1; i += 1) {
      const f1 = farTime(TL[i][0]); const f2 = farTime(TL[i + 1][0]);
      g.appendChild(mk('polygon', { points: P0.x + ',' + P0.y + ' ' + f1.x + ',' + f1.y + ' ' + f2.x + ',' + f2.y, fill: hexToRgba(TL[i + 1][1], preview ? 0.06 : 0.2) }));
    }
    // grid rectangle lines
    const GRID = 'rgba(21, 56, 153, 0.8)';
    PL.forEach(([v]) => { const y = pY(v); seg(P0.x, y, P1.x, y, GRID, 1, { dash: '' }); });
    TL.forEach(([v]) => { const x = pX(v); seg(x, P0.y, x, P1.y, GRID, 1, { dash: '' }); });
    // price rays (clipped to the pane) through y = pY(v) at x = P1.x
    PL.forEach(([v, col]) => {
      const e = rayEnd(P0, { x: P1.x, y: pY(v) }, pw, ph, false);
      seg(e.sx, e.sy, e.ex, e.ey, col, Math.max(1.3, sw), { dash: '' });
      if (!preview) {
        const txt = String(Number(v.toFixed(3)));
        const txL = mk('text', { x: D - 8, y: pY(v), fill: col, 'font-size': 11.5, 'font-family': ctx.font, 'font-weight': 600, 'text-anchor': 'end', 'dominant-baseline': 'middle' }); txL.textContent = txt; g.appendChild(txL);
        const txR = mk('text', { x: N + 8, y: pY(v), fill: col, 'font-size': 11.5, 'font-family': ctx.font, 'font-weight': 600, 'text-anchor': 'start', 'dominant-baseline': 'middle' }); txR.textContent = txt; g.appendChild(txR);
      }
    });
    // time rays through x = pX(v) at y = P1.y
    TL.forEach(([v, col]) => {
      const e = rayEnd(P0, { x: pX(v), y: P1.y }, pw, ph, false);
      seg(e.sx, e.sy, e.ex, e.ey, col, Math.max(1.3, sw), { dash: '' });
      if (!preview) {
        const txt = String(Number(v.toFixed(3)));
        const txT = mk('text', { x: pX(v), y: Bt - 8, fill: col, 'font-size': 11.5, 'font-family': ctx.font, 'font-weight': 600, 'text-anchor': 'middle' }); txT.textContent = txt; g.appendChild(txT);
        const txB = mk('text', { x: pX(v), y: F + 16, fill: col, 'font-size': 11.5, 'font-family': ctx.font, 'font-weight': 600, 'text-anchor': 'middle' }); txB.textContent = txt; g.appendChild(txB);
      }
    });
  } else if (type === 'fibonacciCircle' || type === 'fibSpeedResistanceArcs') {
    // Altrady: circles are ellipses inscribed in the bounding box of the two anchors (centre = midpoint).
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    const cx = (a.x + b.x) / 2; const cy = (a.y + b.y) / 2;
    const rx = Math.abs(b.x - a.x) / 2; const ry = Math.abs(b.y - a.y) / 2;
    if (rx < 2 || ry < 2) return;
    const rs = FIB.slice(1);
    // outer bounding frame
    rect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y), { fill: 'none', stroke: 'rgba(122,122,133,0.55)', sw: 1, dashArr: '3 3' });
    rs.forEach((r, i) => {
      const col = PAL[i % PAL.length];
      ellipse(cx, cy, rx * r, ry * r, { fill: hexToRgba(col, preview ? 0.035 : 0.065), stroke: col, sw: Math.max(1.2, sw) });
      const lx = cx + rx * r * 0.72; const ly = cy - ry * r * 0.72;
      if (!preview) tag(lx + 3, ly - 5, ratioTxt(r), { align: 'left', col, size: 8.5 });
    });
    ellipse(cx, cy, rx, ry, { stroke: '#155dfc', sw: Math.max(1.4, sw) });
    // radial spokes
    for (let i = 0; i < 12; i += 1) {
      const ang = (i / 12) * Math.PI * 2;
      const col = PAL[i % PAL.length];
      seg(cx, cy, cx + Math.cos(ang) * rx, cy + Math.sin(ang) * ry, hexToRgba(col, 0.8), 1);
    }
    if (type === 'fibSpeedResistanceArcs') {
      // quarter arcs emphasise the speed-resistance look
      rs.forEach((r, i) => {
        const col = PAL[(i + 3) % PAL.length];
        const pts = [];
        for (let k = 0; k <= 16; k += 1) { const ang = -Math.PI / 2 + (Math.PI / 2) * (k / 16); pts.push({ x: cx + rx * r * Math.cos(ang), y: cy + ry * r * Math.sin(ang) }); }
        poly(pts, { col, w: Math.max(1, sw - 0.2) });
      });
    }
  } else if (type === 'fibonacciSpiral') {
    // Golden (logarithmic) spiral from anchor A through anchor B, like Altrady's Fibonacci Spiral.
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    const dx = b.x - a.x; const dy = b.y - a.y; const f0 = Math.hypot(dx, dy);
    if (f0 < 2) return;
    const th0 = Math.atan2(dy, dx);
    const growth = Math.log((1 + Math.sqrt(5)) / 2) / (Math.PI / 2);
    const maxR = Math.hypot(pw, ph) * 1.6;
    const pts = [];
    for (let i = -120; i <= 120; i += 1) {
      const th = th0 + i * (Math.PI / 60);
      const r = f0 * Math.exp(growth * (th - th0));
      if (r > maxR) break;
      pts.push({ x: a.x + r * Math.cos(th), y: a.y + r * Math.sin(th), seg: Math.floor((th - th0) / (Math.PI / 2)) });
    }
    let cur = null; let curSeg = null; let buf = [];
    const flush = () => { if (buf.length >= 2) poly(buf, { col: PAL[((curSeg % PAL.length) + PAL.length) % PAL.length], w: Math.max(1.3, sw) }); buf = []; };
    pts.forEach((p) => {
      if (curSeg !== null && p.seg !== curSeg) { buf.push(p); flush(); curSeg = p.seg; buf.push(p); } else { if (curSeg === null) curSeg = p.seg; buf.push(p); }
      cur = p;
    });
    flush();
    segDash(a.x, a.y, b.x, b.y, 'rgba(202,202,206,0.65)', 1, '3 3');
    ellipse(a.x, a.y, 3, 3, { fill: '#cacace', stroke: '#cacace', sw: 1 });
    if (!preview) tag(b.x + 6, b.y - 8, '1', { align: 'left', col: '#00d3f3', size: 8.5 });
  } else if (type === 'fibWedge') {
    // Altrady Fib Wedge: two solid grey rays from A at radius |AB| (towards B and towards C's direction), concentric arcs at
    // 0.236/0.382/0.5/0.618/0.786/1 × |AB| sweeping the ≤180° angle between them, tinted annular bands and ratio labels.
    if (!ok(A[0]) || !ok(A[1]) || !ok(A[2])) return;
    const a = A[0]; const b = A[1]; const c = A[2];
    const dAB = Math.hypot(b.x - a.x, b.y - a.y);
    if (dAB < 2) return;
    const ang = (p, q) => { let r = Math.atan2(q.y - p.y, q.x - p.x); if (r < 0) r += Math.PI * 2; return r; };
    let from = ang(a, b); let to = ang(a, c);
    if (to < from) { const sw2 = from; from = to; to = sw2; }
    if (to - from > Math.PI) { const oldFrom = from; from = to; to = oldFrom + Math.PI * 2; }
    const midAng = (from + to) / 2;
    const vAng = ang(a, c);
    const arcPts = (r, a0, a1) => {
      const steps = Math.max(2, Math.ceil((48 * Math.abs(a1 - a0)) / Math.PI));
      const out = [];
      for (let i = 0; i <= steps; i += 1) { const t = a0 + ((a1 - a0) * i) / steps; out.push({ x: a.x + r * Math.cos(t), y: a.y + r * Math.sin(t) }); }
      return out;
    };
    // grey outer rays
    seg(a.x, a.y, b.x, b.y, '#808080', Math.max(1.6, sw), { dash: '' });
    seg(a.x, a.y, a.x + dAB * Math.cos(vAng), a.y + dAB * Math.sin(vAng), '#808080', Math.max(1.6, sw), { dash: '' });
    const LV = [[0.236, '#f23645'], [0.382, '#ff9800'], [0.5, '#4caf50'], [0.618, '#089981'], [0.786, '#00bcd4'], [1, '#787b86']];
    for (let i = LV.length - 1; i >= 0; i -= 1) {
      const [cf, col] = LV[i];
      const R = dAB * cf; const Rprev = i > 0 ? dAB * LV[i - 1][0] : 0;
      if (Rprev > 0) {
        const outer = arcPts(R, from, to); const inner = arcPts(Rprev, from, to).reverse();
        g.appendChild(mk('polygon', { points: outer.concat(inner).map((q) => q.x.toFixed(1) + ',' + q.y.toFixed(1)).join(' '), fill: hexToRgba(col, preview ? 0.05 : 0.16) }));
      }
      const arc = arcPts(R, from, to);
      poly(arc, { col, w: Math.max(1.6, sw), opa: op });
      if (!preview) {
        const lx = a.x + R * Math.cos(midAng); const ly = a.y + R * Math.sin(midAng);
        const tx = mk('text', { x: lx, y: ly + 4, fill: col, 'font-size': 12, 'font-family': ctx.font, 'font-weight': 600, 'text-anchor': 'middle' }); tx.textContent = String(cf); g.appendChild(tx);
      }
    }
  } else if (type === 'gannFan') {
    // Altrady Gann Fan: 9 rays from A through the 1×1 anchor B at ratios 1/8,1/4,1/3,1/2,1,2,3,4,8 with Altrady colours,
    // shaded bands between each ray and its neighbour toward the 1×1 ray, and ratio labels at the ray ends.
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    const dx = b.x - a.x; const dy = b.y - a.y;
    if (Math.hypot(dx, dy) < 2) return;
    const LV = [[1 / 8, '#ff9800'], [1 / 4, '#089981'], [1 / 3, '#4caf50'], [0.5, '#089981'], [1, '#00bcd4'], [2, '#2962ff'], [3, '#9c27b0'], [4, '#e91e63'], [8, '#f23645']];
    const endPt = (v) => (v > 1 ? { x: b.x, y: a.y + dy / v } : { x: a.x + dx * v, y: b.y });
    const far = (pt) => { const e = rayEnd(a, pt, pw, ph, false); return { x: e.ex, y: e.ey }; };
    const ends = LV.map(([v]) => far(endPt(v)));
    LV.forEach(([v, col], t) => {
      const idx = t + 1; let nb = -1;
      if (idx < 4) nb = t + 1; else if (idx > 4 && t > 0) nb = t - 1;
      if (nb < 0) return;
      g.appendChild(mk('polygon', { points: a.x + ',' + a.y + ' ' + ends[t].x + ',' + ends[t].y + ' ' + ends[nb].x + ',' + ends[nb].y, fill: hexToRgba(col, preview ? 0.06 : 0.2) }));
    });
    LV.forEach(([v, col], t) => {
      seg(a.x, a.y, ends[t].x, ends[t].y, col, Math.max(1.3, sw), { dash: '' });
      if (!preview) {
        const ep = endPt(v); const txt = v < 1 ? '1/' + Math.round(1 / v) : Math.round(v) + '/1';
        const tx = mk('text', { x: ep.x + 4, y: ep.y + 5, fill: col, 'font-size': 11.5, 'font-family': ctx.font, 'font-weight': 600 }); tx.textContent = txt; g.appendChild(tx);
      }
    });
  } else if (type === 'gannSquare' || type === 'gannSquareFixed') {
    // Altrady's Gann Square: a boxed Gann wheel — quarter arcs + fan rays + ratio grid from the bottom-left origin.
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    const xL = Math.min(a.x, b.x); const xR = Math.max(a.x, b.x); const yT = Math.min(a.y, b.y); const yB = Math.max(a.y, b.y);
    const w = xR - xL; const h = yB - yT; if (w < 3 || h < 3) return;
    const ox = xL; const oy = yB;
    const arcCols = ['#155dfc', '#00d3f3', '#05df72', '#9ae600', '#fdc700', '#ff8904', '#ff637e', '#a684ff'];
    const gcols = ['#ff9800', '#00bcd4', '#4caf50', '#089981', '#3179f5'];
    rect(xL, yT, w, h, { fill: 'rgba(21,93,252,0.05)', stroke: '#7a7a85', sw: 1.2 });
    const cid = 'gsc-' + String(d.id || 'x').replace(/[^a-z0-9]/gi, '');
    const cp = mk('clipPath', { id: cid }); cp.appendChild(mk('rect', { x: xL, y: yT, width: w, height: h })); g.appendChild(cp);
    const cg = mk('g', { 'clip-path': `url(#${cid})` }); g.appendChild(cg);
    const maxR = Math.hypot(w, h);
    const N = 9;
    for (let i = N; i >= 1; i -= 1) {
      const rr = (maxR * i) / N;
      const col = arcCols[i % arcCols.length];
      const pts = [];
      for (let k = 0; k <= 24; k += 1) { const ang = -Math.PI / 2 + (Math.PI / 2) * (k / 24); pts.push(`${(ox + rr * Math.cos(ang)).toFixed(1)},${(oy + rr * Math.sin(ang)).toFixed(1)}`); }
      cg.appendChild(mk('path', { d: `M${ox} ${oy} L${pts[0]} ${pts.slice(1).map((p) => 'L' + p).join(' ')} Z`, fill: hexToRgba(col, preview ? 0.035 : 0.075) }));
      cg.appendChild(mk('path', { d: `M${pts[0]} ${pts.slice(1).map((p) => 'L' + p).join(' ')}`, fill: 'none', stroke: col, 'stroke-width': Math.max(1.3, sw), opacity: 0.95 }));
      touchRec(rec, 'segments', [ox, oy, ox + rr, oy]);
    }
    // Gann fan rays from the origin through top/right ratios
    const fanCols = ['#00d3f3', '#05df72', '#9ae600', '#fdc700', '#ff8904', '#ff637e', '#a684ff', '#155dfc'];
    let fi = 0;
    [0.146, 0.25, 0.382, 0.5, 0.618, 0.75, 1].forEach((f) => {
      [[ox + w * f, yT], [xR, oy - h * f]].forEach((pt) => {
        const e = rayEnd({ x: ox, y: oy }, pt, xR + w, yT - h, false);
        const col = fanCols[fi % fanCols.length]; fi += 1;
        cg.appendChild(mk('line', { x1: ox, y1: oy, x2: e.ex, y2: e.ey, stroke: col, 'stroke-width': Math.max(1, sw), opacity: 0.9 }));
        touchRec(rec, 'segments', [ox, oy, e.ex, e.ey]);
      });
    });
    // ratio grid
    [0.25, 0.382, 0.5, 0.618, 0.75].forEach((f, i) => {
      const col = gcols[i % gcols.length];
      cg.appendChild(mk('line', { x1: xL + w * f, y1: yT, x2: xL + w * f, y2: yB, stroke: col, 'stroke-width': 1.1, opacity: 0.95 }));
      cg.appendChild(mk('line', { x1: xL, y1: yT + h * f, x2: xR, y2: yT + h * f, stroke: col, 'stroke-width': 1.1, opacity: 0.95 }));
      touchRec(rec, 'segments', [xL + w * f, yT, xL + w * f, yB]);
      touchRec(rec, 'segments', [xL, yT + h * f, xR, yT + h * f]);
    });
    // main diagonal
    cg.appendChild(mk('line', { x1: ox, y1: oy, x2: xR, y2: yT, stroke: '#3179f5', 'stroke-width': Math.max(1.6, sw), 'stroke-dasharray': '5 3' }));
    touchRec(rec, 'segments', [ox, oy, xR, yT]);
    if (!preview) {
      tag(xR, yT - 9, '1', { align: 'right', col: '#cacace', size: 8.5 });
      tag(xL, yT - 9, '1', { align: 'left', col: '#cacace', size: 8.5 });
      tag(xR + 4, yT + 2, type === 'gannSquareFixed' ? 'Gann Square Fixed' : 'Gann Square', { align: 'left', col: '#a684ff', size: 8.5 });
    }
  } else if (type === 'tvGannBox') {
    // Altrady Gann Box: horizontal + vertical Gann levels in the Altrady level colours with a translucent fill.
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    const x1 = Math.min(a.x, b.x); const x2 = Math.max(a.x, b.x); const y1 = Math.min(a.y, b.y); const y2 = Math.max(a.y, b.y);
    const w = x2 - x1; const h = y2 - y1;
    const lv = [[0.25, '#ff9800'], [0.382, '#00bcd4'], [0.5, '#4caf50'], [0.618, '#089981'], [0.75, '#3179f5']];
    g.appendChild(mk('rect', { x: x1, y: y1, width: w, height: h, fill: hexToRgba(color, preview ? 0.03 : 0.06) }));
    rect(x1, y1, w, h, { fill: 'none', stroke: '#787b86', sw: Math.max(1.2, sw) });
    lv.forEach(([r, col]) => {
      seg(x1, y1 + h * r, x2, y1 + h * r, col, Math.max(1.1, sw));
      seg(x1 + w * r, y1, x1 + w * r, y2, col, Math.max(1, sw - 0.2));
      if (!preview) {
        tag(x1 - 4, y1 + h * r - 8, ratioTxt(r), { align: 'right', col, size: 8.5 });
        tag(x1 + w * r + 2, y2 + 12, ratioTxt(r), { align: 'left', col, size: 8.5 });
      }
    });
    segDash(x1, y1, x2, y2, hexToRgba('#cacace', 0.45), 1, '5 4');
    segDash(x2, y1, x1, y2, hexToRgba('#cacace', 0.45), 1, '5 4');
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
        const peak = idx > 0 && P[idx].y < P[idx - 1].y;
        pill(P[idx].x, P[idx].y + (peak ? -4 : 4), [label], { bg: col, col: '#ffffff', align: 'center', size: 11.5, padX: 6, padY: 3, valign: peak ? 'bottom' : 'top' });
      });
    }
  } else if (type === 'threeDrives') {
    // Altrady: purple zig-zag, dotted 1→3 and 3→5 connectors with retracement-ratio pills at their midpoints.
    const P = A.filter(ok);
    if (P.length < 2) return;
    const col = '#673AB7';
    poly(P, { col, w: Math.max(1.6, sw), opa: op });
    const ratio = (i, j, k) => {
      const pr = d.points || []; const a = pr[i] && pr[i].price; const b = pr[j] && pr[j].price; const c = pr[k] && pr[k].price;
      return (a != null && b != null && c != null && b !== a) ? Math.round(Math.abs((c - b) / (b - a)) * 100) / 100 : null;
    };
    const links = [];
    if (P.length >= 4) links.push([1, 3, ratio(1, 2, 3)]);
    if (P.length >= 6) links.push([3, 5, ratio(3, 4, 5)]);
    links.forEach(([i, j, r]) => {
      segDash(P[i].x, P[i].y, P[j].x, P[j].y, col, 1, preview ? '5 4' : '2 4');
      if (!preview && r != null) pill((P[i].x + P[j].x) / 2, (P[i].y + P[j].y) / 2, [String(r)], { bg: col, col: '#ffffff', align: 'center', size: 11, padX: 6, padY: 3 });
    });
  } else if (type === 'trianglePattern') {
    // Altrady: converging A→C and B→D trendlines, wedge triangle filled to the far vertical edge, dashed wedge border, A-D badges.
    const P = A.filter(ok);
    if (P.length < 2) return;
    const col = '#2962FF';
    let wedge = null;
    if (P.length === 4) {
      const n = P[0]; const r = P[1]; const o = P[2]; const i = P[3];
      if (Math.abs(o.x - n.x) >= 1 && Math.abs(i.x - r.x) >= 1) {
        const a = (o.y - n.y) / (o.x - n.x); const s = (i.y - r.y) / (i.x - r.x);
        if (Math.abs(a - s) >= 1e-6) {
          const l = (r.y - n.y + (n.x * a - r.x * s)) / (a - s);
          const c = { x: l, y: n.y + (l - n.x) * a };
          let u = Math.min(n.x, r.x, o.x, i.x);
          if (l < u) u = Math.max(n.x, r.x, o.x, i.x);
          wedge = [{ x: u, y: n.y + (u - n.x) * a }, { x: u, y: r.y + (u - r.x) * s }, c];
        }
      }
    }
    if (wedge) {
      g.appendChild(mk('polygon', { points: wedge.map((q) => q.x + ',' + q.y).join(' '), fill: 'rgba(41, 98, 255, 0.15)', stroke: col, 'stroke-width': Math.max(1.2, sw), 'stroke-dasharray': preview ? '5 4' : (Math.max(1.2, sw) + ' ' + Math.max(1.2, sw) * 2) }));
      for (let i = 0; i < 3; i += 1) { const q = wedge[i]; const n2 = wedge[(i + 1) % 3]; touchRec(rec, 'segments', [q.x, q.y, n2.x, n2.y]); }
    }
    poly(P, { col, w: Math.max(1.6, sw), opa: op });
    if (!preview) P.forEach((q, i) => {
      const peak = i > 0 && P[i].y < P[i - 1].y;
      pill(q.x, q.y + (peak ? -4 : 4), ['ABCD'[i] || ''], { bg: col, col: '#ffffff', align: 'center', size: 11.5, padX: 6, padY: 3, valign: peak ? 'bottom' : 'top' });
    });
  } else if (type === 'xabcd' || type === 'cypherPattern' || type === 'abcd') {
    // Altrady harmonic patterns: zig-zag, dotted ratio connectors, blue/green fills (XABCD, Cypher) or none (ABCD),
    // white-on-colour letter pills above peaks / below valleys and ratio pills at connector midpoints.
    const P = A.filter(ok);
    if (P.length < 2) return;
    const isX = type !== 'abcd';
    const col = isX ? '#2962FF' : '#089981';
    const fillC = isX ? 'rgba(41, 98, 255, 0.15)' : null;
    const prices = (d.points || []).map((p) => Number(p && p.price));
    const r3 = (v) => Math.round(v * 1000) / 1000;
    const links = [];
    if (P.length >= 3) links.push([0, 2, r3(Math.abs((prices[2] - prices[1]) / (prices[1] - prices[0])))]);
    if (P.length >= 4) links.push([1, 3, r3(Math.abs((prices[3] - prices[2]) / (prices[2] - prices[1])))]);
    if (isX && P.length >= 5) {
      links.push([2, 4, r3(Math.abs((prices[4] - prices[3]) / (prices[3] - prices[2])))]);
      // XABCD: |D−B|/|X−B|; Cypher: |D−C|/|X−C|
      const last = type === 'xabcd' ? r3(Math.abs((prices[4] - prices[1]) / (prices[0] - prices[1]))) : r3(Math.abs((prices[4] - prices[3]) / (prices[0] - prices[3])));
      links.push([0, 4, last]);
    }
    if (fillC) {
      if (P.length >= 3) { g.appendChild(mk('polygon', { points: [P[0], P[1], P[2]].map((q) => q.x + ',' + q.y).join(' '), fill: fillC })); touchRec(rec, 'segments', [P[0].x, P[0].y, P[1].x, P[1].y, P[2].x, P[2].y, P[0].x, P[0].y]); }
      if (P.length >= 5) { g.appendChild(mk('polygon', { points: [P[2], P[3], P[4]].map((q) => q.x + ',' + q.y).join(' '), fill: fillC })); touchRec(rec, 'segments', [P[2].x, P[2].y, P[3].x, P[3].y, P[4].x, P[4].y, P[2].x, P[2].y]); }
    }
    poly(P, { col, w: Math.max(1.6, sw), opa: op });
    links.forEach(([i, j, r]) => {
      if (!P[i] || !P[j]) return;
      segDash(P[i].x, P[i].y, P[j].x, P[j].y, col, 1, preview ? '5 4' : '1.5 2');
      if (!preview && Number.isFinite(r)) pill((P[i].x + P[j].x) / 2, (P[i].y + P[j].y) / 2, [String(r)], { bg: col, col: '#ffffff', align: 'center', size: 11, padX: 5, padY: 3 });
    });
    const labels = isX ? ['X', 'A', 'B', 'C', 'D'] : ['A', 'B', 'C', 'D'];
    if (!preview) P.forEach((q, i) => {
      if (i >= labels.length) return;
      const peak = i > 0 && P[i].y < P[i - 1].y;
      pill(q.x, q.y + (peak ? -4 : 4), [labels[i]], { bg: col, col: '#ffffff', align: 'center', size: 11.5, padX: 6, padY: 3, valign: peak ? 'bottom' : 'top' });
    });
  } else if (type === 'fiveWaves' || type === 'threeWaves' || type === 'elliottTriangleWave' || type === 'elliottDoubleCombo' || type === 'elliottTripleCombo' || type === 'eightWaves' || type === 'anyWaves') {
    // Altrady Elliott waves: zig-zag in the wave's colour + parenthesised labels ((1) (2) … / (A) (B) …) placed above peaks / below troughs.
    const P = A.filter(ok);
    if (P.length < 2) return;
    const labelsFor = {
      fiveWaves: ['1', '2', '3', '4', '5'], threeWaves: ['A', 'B', 'C'], elliottTriangleWave: ['A', 'B', 'C', 'D', 'E'],
      elliottDoubleCombo: ['W', 'X', 'Y'], elliottTripleCombo: ['W', 'X', 'Y', 'X', 'Z'], eightWaves: ['1', '2', '3', '4', '5', 'a', 'b', 'c'],
    };
    const col = type === 'elliottTriangleWave' ? '#FF9800' : (type === 'elliottDoubleCombo' || type === 'elliottTripleCombo') ? '#6AA84F' : '#3D85C6';
    const labels = type === 'anyWaves' ? P.slice(1).map((_, i) => String(i + 1)) : (labelsFor[type] || []);
    poly(P, { col, w: Math.max(1.7, sw), opa: op });
    if (!preview) {
      const upFirst = P.length > 2 && P[2].y < P[1].y;
      P.forEach((q, i) => {
        if (i === 0) return;
        const txt = labels[i - 1]; if (!txt) return;
        const below = (i % 2 === 0) !== upFirst;
        const cy = q.y + (below ? 21 : -21);
        const tx = mk('text', { x: q.x, y: cy + 6, fill: col, 'font-size': 18, 'font-family': ctx.font, 'font-weight': 400, 'text-anchor': 'middle' });
        tx.textContent = '(' + txt + ')'; g.appendChild(tx);
        touchRec(rec, 'boxes', [q.x - 18, cy - 11, 36, 22]);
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
      seg(x, 0, x, ph, '#80ccdb', 1, { dash: '' });
    }
  } else if (type === 'timeCycles') {
    // Altrady Time Cycles: a row of adjacent upward semicircles (domes) one cycle-width wide, baseline at the first anchor's level.
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    const xA = Math.min(a.x, b.x); const xB = Math.max(a.x, b.x);
    const w = xB - xA; if (w < 2) return;
    const r = w / 2;
    const kMin = Math.floor(-xA / w) - 1; const kMax = Math.ceil((pw - xA) / w) + 1;
    for (let k = kMin; k <= kMax; k += 1) {
      const x0 = xA + k * w; const cx = x0 + r;
      const pts = [];
      for (let i = 0; i <= 32; i += 1) { const ang = Math.PI + (Math.PI * i) / 32; pts.push({ x: cx + r * Math.cos(ang), y: a.y + r * Math.sin(ang) }); }
      g.appendChild(mk('polygon', { points: pts.map((q) => q.x.toFixed(1) + ',' + q.y.toFixed(1)).join(' '), fill: 'rgba(106, 168, 79, 0.35)', stroke: '#159980', 'stroke-width': Math.max(1.2, sw), opacity: preview ? 0.7 : 1 }));
      for (let i = 0; i < pts.length - 1; i += 1) touchRec(rec, 'segments', [pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y]);
    }
  } else if (type === 'sineLine') {
    // Altrady Sine Line: a full-pane sine wave with period |Δx|; it starts on anchor A and reaches anchor B after one period.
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
    poly(pts, { col: '#159980', w: Math.max(1.5, sw), opa: op });
  } else if (type === 'longPosition' || type === 'shortPosition') {
    // Altrady Long/Short Position: green profit zone (entry→target), red risk zone (entry→stop), entry line,
    // right-aligned % / price badges inside each zone and a Risk/Reward pill above the entry line.
    if (!ok(A[0]) || !ok(A[1]) || !ok(A[2])) return;
    const a = A[0]; const b = A[1]; const c = A[2];
    const long = type === 'longPosition';
    const p = d.points || [];
    if (p.length < 3) return;
    const entry = Number(p[0].price); const p1 = Number(p[1].price); const p2 = Number(p[2].price);
    if (![entry, p1, p2].every(Number.isFinite)) return;
    // Click order: first level = target, second = stop [CHART-18].
    const target = p1; const stop = p2;
    const sidesValid = long ? (target > entry && stop < entry) : (target < entry && stop > entry);
    const yT = ctx.yForPrice(target); const yS = ctx.yForPrice(stop); const yE = a.y;
    if (![yT, yS, yE].every(Number.isFinite)) return;
    const xL = Math.min(a.x, b.x, c.x);
    const xR = Math.max(b.x, c.x, xL + 60);
    const w = xR - xL;
    const GREEN = '#05df72'; const RED = '#ff637e';
    // frame
    g.appendChild(mk('rect', { x: xL, y: Math.min(yE, yT, yS), width: w, height: Math.max(yE, yT, yS) - Math.min(yE, yT, yS), rx: 4, fill: 'none', stroke: 'rgba(120, 124, 140, 0.3)', 'stroke-width': 1 }));
    // profit + risk zones
    rect(xL, Math.min(yE, yT), w, Math.abs(yT - yE), { fill: hexToRgba('#089981', preview ? 0.1 : 0.2), stroke: GREEN, sw: 1.2, dashArr: preview ? '5 4' : '4 3' });
    rect(xL, Math.min(yE, yS), w, Math.abs(yS - yE), { fill: hexToRgba('#f23645', preview ? 0.1 : 0.2), stroke: RED, sw: 1.2, dashArr: preview ? '5 4' : '4 3' });
    seg(xL, yE, xR, yE, '#d1d4dc', 1.2, { dash: '' });
    if (!preview) {
      const pPct = entry ? ((target - entry) / entry) * 100 : 0; const sPct = entry ? ((stop - entry) / entry) * 100 : 0;
      const rr = Math.abs(target - entry) / Math.max(1e-9, Math.abs(stop - entry));
      pill(xR - 6, yT + (yT <= yE ? 5 : -5), [(pPct >= 0 ? '+' : '') + pPct.toFixed(2) + '%  +' + fmt(Math.abs(target - entry))], { bg: 'rgba(8, 153, 129, 0.95)', col: '#ffffff', align: 'right', size: 11.5, padX: 7, padY: 3, valign: yT <= yE ? 'top' : 'bottom' });
      pill(xR - 6, yS + (yS >= yE ? -5 : 5), [sPct.toFixed(2) + '%  ' + (sPct >= 0 ? '+' : '-') + fmt(Math.abs(stop - entry))], { bg: 'rgba(242, 54, 69, 0.95)', col: '#ffffff', align: 'right', size: 11.5, padX: 7, padY: 3, valign: yS >= yE ? 'bottom' : 'top' });
      if (!sidesValid) pill(xL + 5, yE + 18, ['Target/stop on wrong side for ' + (long ? 'long' : 'short')], { bg: '#b45309', col: '#ffffff', align: 'left', size: 11, padX: 7, padY: 3, valign: 'top' });
      pill(xL + 5, yE - 5, ['Risk/Reward 1:' + rr.toFixed(2)], { bg: 'rgba(44, 47, 56, 0.95)', col: '#f4f4f5', align: 'left', size: 11.5, padX: 7, padY: 3, valign: 'bottom' });
    }
  } else if (type === 'barsPattern') {
    // Altrady Bars Pattern: thin OHLC bars copied from the source range between the two anchor prices across the anchor x-span.
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    const candles = ctx.candles || [];
    if (!candles.length || !d.points || d.points.length < 2) { seg(a.x, a.y, b.x, b.y, color, sw); return; }
    const t0 = Math.min(d.points[0].time, d.points[1].time); const t1 = Math.max(d.points[0].time, d.points[1].time);
    const src = candles.filter((c) => c.time >= t0 && c.time <= t1);
    if (src.length < 2) { seg(a.x, a.y, b.x, b.y, color, sw); return; }
    const first = src[0]; const last = src[src.length - 1];
    const p0 = d.points[0].time <= d.points[1].time ? d.points[0].price : d.points[1].price;
    const p1 = d.points[0].time <= d.points[1].time ? d.points[1].price : d.points[0].price;
    const C = first.high; const S = last.low;
    const T = S !== C ? (p1 - p0) / (S - C) : 1;
    const yOf = (v) => ctx.yForPrice(p0 + (v - C) * T);
    const xL = a.x; const xR = b.x; const n = src.length;
    const col = color === '#155dfc' ? '#2962FF' : color;
    let any = false;
    src.forEach((c, i) => {
      const x = n > 1 ? xL + ((xR - xL) * i) / (n - 1) : xL;
      const yh = yOf(c.high); const yl = yOf(c.low);
      if (![x, yh, yl].every(Number.isFinite) || x < -10 || x > pw + 10) return;
      any = true;
      const top = Math.min(yh, yl); const h = Math.max(1, Math.abs(yl - yh));
      g.appendChild(mk('rect', { x: Math.round(x) - 1, y: top, width: 2, height: h, fill: col, opacity: preview ? 0.5 : 0.9 }));
      touchRec(rec, 'boxes', [x - 1, top, 3, h]);
    });
    if (!any) seg(a.x, a.y, b.x, b.y, color, sw);
    if (!preview) tag(Math.max(40, Math.min(pw - 70, b.x + 8)), Math.max(16, b.y - 8), 'Bars pattern', { align: 'left', col: '#f4f4f5', bg: 'rgba(24,24,27,0.85)', size: 9.5 });
  } else if (type === 'ghostFeed') {
    // Altrady Ghost Feed: seeded random-walk candles riding along the anchor polyline (one random candle per bar).
    const P = A.filter(ok);
    if (P.length < 1 || !d.points || !d.points.length) return;
    const candles = ctx.candles || [];
    const barSec = Math.max(1, ctx.barSec());
    const baseT = d.points[0].time;
    let seed = 2166136261;
    const idStr = String(d.id || 'ghost');
    for (let i = 0; i < idStr.length; i += 1) { seed ^= idStr.charCodeAt(i); seed = Math.imul(seed, 16777619); }
    let st = seed >>> 0;
    const rnd = () => { st = (st + 0x6D2B79F5) >>> 0; let t = st; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    if (P.length >= 2) poly(P, { col: '#787B86', w: 1, opa: op });
    else ellipse(P[0].x, P[0].y, 3, 3, { fill: '#787B86', stroke: '#787B86', sw: 1 });
    let avgHL = 0;
    if (candles.length) avgHL = candles.reduce((s, c) => s + (c.high - c.low), 0) / candles.length;
    if (!(avgHL > 0)) return;
    const variance = 50; const r = variance / 100;
    let barPx = 6;
    try { const x1 = ctx.xForTime(baseT); const x2 = ctx.xForTime(baseT + barSec); if (Number.isFinite(x1) && Number.isFinite(x2) && Math.abs(x2 - x1) > 0.5) barPx = Math.abs(x2 - x1); } catch { /* default */ }
    const bw = Math.max(1, 0.35 * barPx);
    const aOp = preview ? 0.25 : 0.5;
    const upFill = hexToRgba('#ACE5DC', aOp); const dnFill = hexToRgba('#FAA1A4', aOp);
    const upBord = hexToRgba('#089981', aOp); const dnBord = hexToRgba('#F23645', aOp);
    const wickCol = hexToRgba('#787B86', aOp);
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
        const yo = ctx.yForPrice(base + q.open); const yh = ctx.yForPrice(base + q.high); const yl = ctx.yForPrice(base + q.low); const yc = ctx.yForPrice(base + q.close);
        if (![x, yo, yh, yl, yc].every(Number.isFinite) || x < -12 || x > pw + 12) continue;
        const up = yc <= yo;
        g.appendChild(line(x, yh, x, yl, wickCol, 1, ''));
        const top = Math.min(yo, yc); const bh = Math.max(1, Math.abs(yc - yo));
        g.appendChild(mk('rect', { x: x - bw, y: top, width: bw * 2, height: bh, fill: up ? upFill : dnFill, stroke: up ? upBord : dnBord, 'stroke-width': 1, opacity: 1 }));
        touchRec(rec, 'boxes', [x - bw, top, bw * 2, bh]);
      }
    }
  } else if (type === 'fixedRangeVolumeProfile') {
    // Altrady Fixed Range Volume Profile: 24 price rows from the real high/low of the anchored range, volume split across rows
    // (up/down by candle), 70% value area brightened, POC row highlighted, POC price pill.
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    const candles = ctx.candles || [];
    const t0 = Math.min(d.points[0].time, d.points[1].time); const t1 = Math.max(d.points[0].time, d.points[1].time);
    const src = candles.filter((c) => c.time >= t0 && c.time <= t1);
    const xL = Math.min(a.x, b.x); const xR = Math.max(a.x, b.x);
    if (xR - xL < 2) return;
    const H = 24; const vaPct = 70;
    let minLow = Infinity; let maxHigh = -Infinity;
    src.forEach((c) => { if (c.low < minLow) minLow = c.low; if (c.high > maxHigh) maxHigh = c.high; });
    if (!(maxHigh > minLow)) { rect(xL, 0, xR - xL, ph, { fill: 'rgba(240,240,245,0.05)', stroke: 'rgba(240,240,245,0.35)', sw: 1, dashArr: '4 3' }); return; }
    const step = (maxHigh - minLow) / H;
    const rows = Array.from({ length: H }, (_, i) => ({ low: minLow + i * step, high: minLow + (i + 1) * step, up: 0, down: 0 }));
    src.forEach((c) => {
      const w = Math.max(0, Number(c.volume) || 0); if (w <= 0) return;
      const key = c.close >= c.open ? 'up' : 'down';
      const x = Math.max(0, Math.min(H - 1, Math.floor((c.low - minLow) / step + 1e-9)));
      const k = Math.max(x, Math.min(H - 1, Math.ceil((c.high - minLow) / step - 1e-9) - 1));
      if (c.high !== c.low) {
        const ch = c.high - c.low;
        for (let S = x; S <= k; S += 1) { const ov = Math.min(c.high, rows[S].high) - Math.max(c.low, rows[S].low); if (ov > 0) rows[S][key] += (w * ov) / ch; }
      } else rows[x][key] += w;
    });
    const tot = rows.map((q) => q.up + q.down); const maxV = Math.max.apply(null, tot);
    if (!(maxV > 0)) return;
    const midP = (minLow + maxHigh) / 2;
    let poc = -1;
    for (let i = H - 1; i >= 0; i -= 1) {
      if (tot[i] === maxV && (poc === -1 || Math.abs((rows[i].low + rows[i].high) / 2 - midP) <= Math.abs((rows[poc].low + rows[poc].high) / 2 - midP))) poc = i;
    }
    let I = poc - 1; let R = poc + 1; let D = tot[poc] || 0; let N = 0; let B = null;
    const targetVA = (tot.reduce((s, v) => s + v, 0) * vaPct) / 100;
    while ((I !== -1 || R !== H) && D + N <= targetVA) {
      D += N;
      if (B === 'below') I -= 1; else if (B === 'above') R += 1;
      if (I > -1 && (R >= H || tot[I] > tot[R] || (tot[I] === tot[R] && poc - I < R - poc))) { N = tot[I]; B = 'below'; }
      else if (R < H) { N = tot[R]; B = 'above'; } else break;
    }
    const vaFrom = I + 1; const vaTo = R - 1;
    const yT = ctx.yForPrice(maxHigh); const yB = ctx.yForPrice(minLow);
    if (![yT, yB].every(Number.isFinite)) return;
    rect(xL, Math.min(yT, yB), xR - xL, Math.abs(yB - yT), { fill: 'rgba(220, 224, 235, 0.045)', stroke: '#787b86', sw: 1, dashArr: preview ? '5 4' : '4 3' });
    const maxW = Math.max(8, ((xR - xL) * 30) / 100);
    const pocVol = tot[poc] || 1;
    rows.forEach((row, i) => {
      const total = tot[i]; if (!(total > 0)) return;
      const inVA = i >= vaFrom && i <= vaTo;
      const wUp = (row.up / pocVol) * maxW; const wDn = (row.down / pocVol) * maxW;
      const yHigh = ctx.yForPrice(row.high); const yLow = ctx.yForPrice(row.low);
      if (![yHigh, yLow].every(Number.isFinite)) return;
      const yy = Math.min(yHigh, yLow); const hh = Math.max(1, Math.abs(yLow - yHigh) - 1);
      if (i === poc) {
        rect(xL, yy, Math.max(wUp + wDn, 2), hh, { fill: 'rgba(250,250,252,0.82)', stroke: null, sw: 0 });
      } else {
        if (wUp > 0) rect(xL, yy, wUp, hh, { fill: inVA ? 'rgba(244,244,245,0.58)' : 'rgba(244,244,245,0.32)', stroke: null, sw: 0 });
        if (wDn > 0) rect(xL + wUp, yy, wDn, hh, { fill: inVA ? 'rgba(244,244,245,0.44)' : 'rgba(244,244,245,0.24)', stroke: null, sw: 0 });
      }
    });
    if (!preview) {
      const pocY = (ctx.yForPrice(rows[poc].high) + ctx.yForPrice(rows[poc].low)) / 2;
      pill(xL + maxW + 6, pocY, ['POC ' + fmt((rows[poc].low + rows[poc].high) / 2)], { bg: 'rgba(30, 32, 38, 0.92)', col: '#f4f4f5', align: 'left', size: 11, padX: 6, padY: 3 });
    }
  } else if (type === 'priceRange' || type === 'dateRange' || type === 'dateAndPriceRange') {
    // Altrady measures: translucent blue box + open-V arrows. Price range = top/bottom lines + vertical arrow;
    // Date range = left/right lines + horizontal arrow; Date & price = both arrows. Dark label pill with the stats.
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    const BLUE = '#2962FF';
    const x1 = Math.min(a.x, b.x); const x2 = Math.max(a.x, b.x); const y1 = Math.min(a.y, b.y); const y2 = Math.max(a.y, b.y);
    const cx = (a.x + b.x) / 2; const cy = (a.y + b.y) / 2;
    g.appendChild(mk('rect', { x: x1, y: y1, width: x2 - x1, height: y2 - y1, fill: 'rgba(41, 98, 255, 0.15)', opacity: op }));
    touchRec(rec, 'boxes', [x1, y1, x2 - x1, y2 - y1]);
    if (type === 'priceRange') {
      seg(x1, a.y, x2, a.y, BLUE, 2, { dash: '' });
      seg(x1, b.y, x2, b.y, BLUE, 2, { dash: '' });
    } else if (type === 'dateRange') {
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
    if (type !== 'dateRange') vArrow({ x: cx, y: y1 }, { x: cx, y: y2 });
    if (type !== 'priceRange') vArrow({ x: x1, y: cy }, { x: x2, y: cy });
    if (!preview) {
      const p0 = d.points[0]; const p1 = d.points[1];
      const pDec = (v) => { const t = String(fmt(v)).replace(/[^0-9.]/g, ''); return (t.split('.')[1] || '').length; };
      const dec = Math.max(2, Math.min(6, Math.max(pDec(p0.price), pDec(p1.price))));
      const diff = p1.price - p0.price; const pct = p0.price ? (diff / p0.price) * 100 : 0;
      const nf = (v, dd) => Number(v).toLocaleString('en-US', { minimumFractionDigits: dd, maximumFractionDigits: dd });
      const tickSize = Number(ctx.tickSize) || 0;
      const tickTxt = tickSize > 0 ? ' ' + nf(Math.abs(diff) / tickSize, 0) + ' ticks' : '';
      const priceTxt = (diff >= 0 ? '+' : '-') + nf(Math.abs(diff), dec) + ' (' + Math.abs(pct).toFixed(2) + '%)' + tickTxt;
      const secs = Math.round(Math.abs(p1.time - p0.time));
      const durTxt = (ms) => { const t = Math.floor(Math.abs(ms) / 1000); const parts = [[Math.floor(t / 86400), 'd'], [Math.floor(t / 3600) % 24, 'h'], [Math.floor(t / 60) % 60, 'm'], [t % 60, 's']].filter(([v]) => v !== 0); return parts.length === 0 ? '0s' : parts.slice(0, 2).map(([v, u]) => v + u).join(' '); };
      let vol = 0; const cds = ctx.candles || []; const bt0 = Math.min(p0.time, p1.time); const bt1 = Math.max(p0.time, p1.time);
      cds.forEach((c) => { if (c.time >= bt0 && c.time <= bt1) vol += Number(c.volume) || 0; });
      const bars = cds.filter((c) => c.time >= bt0 && c.time <= bt1).length; // candle count, not elapsed [CHART-16]
      const volTxt = (v) => (v >= 1e9 ? Number((v / 1e9).toFixed(3)) + ' B' : v >= 1e6 ? Number((v / 1e6).toFixed(3)) + ' M' : v >= 1e3 ? Number((v / 1e3).toFixed(3)) + ' K' : String(Number(v.toFixed(3))));
      const dateLines = [bars + ' bars, ' + durTxt(secs * 1000)];
      if (vol > 0) dateLines.push('Vol ' + volTxt(vol));
      const labelLines = type === 'priceRange' ? [priceTxt] : type === 'dateRange' ? dateLines : [priceTxt].concat(dateLines);
      const above = b.y <= a.y;
      pill(cx, above ? y1 - 6 : y2 + 6, labelLines, { bg: 'rgba(42, 46, 57, 0.78)', col: '#ffffff', align: 'center', size: 11.5, padX: 8, padY: 4, valign: above ? 'bottom' : 'top' });
    }
  } else if (type === 'rotatedRectangle' || type === 'parallelogram' || type === 'triangle' || type === 'arc' || type === 'curve' || type === 'doubleCurve') {
    if (!ok(A[0]) || !ok(A[1])) return;
    if (type === 'rotatedRectangle') {
      if (!ok(A[2])) return;
      const a = A[0]; const b = A[1]; const c = A[2];
      const vx = b.x - a.x; const vy = b.y - a.y; const len = Math.hypot(vx, vy) || 1;
      const nx = -vy / len; const ny = vx / len;
      const d = (c.x - a.x) * nx + (c.y - a.y) * ny;
      const q = [{ x: a.x + nx * d, y: a.y + ny * d }, { x: b.x + nx * d, y: b.y + ny * d }, { x: b.x - nx * d, y: b.y - ny * d }, { x: a.x - nx * d, y: a.y - ny * d }];
      poly(q, { close: true, fill: hexToRgba(color, preview ? 0.07 : 0.12), col: color, w: sw });
    } else if (type === 'parallelogram') {
      if (!ok(A[2])) return;
      const a = A[0]; const b = A[1]; const c = A[2];
      poly([a, b, c, { x: a.x + c.x - b.x, y: a.y + c.y - b.y }], { close: true, fill: hexToRgba(color, preview ? 0.07 : 0.12), col: color, w: sw });
    } else if (type === 'triangle') {
      if (!ok(A[2])) return;
      poly([A[0], A[1], A[2]], { close: true, fill: hexToRgba(color, preview ? 0.07 : 0.12), col: color, w: sw });
    } else if (type === 'curve') {
      if (!ok(A[2])) return;
      g.appendChild(mk('path', { d: `M${A[0].x} ${A[0].y} Q${A[1].x} ${A[1].y} ${A[2].x} ${A[2].y}`, fill: 'none', stroke: color, 'stroke-width': sw, 'stroke-linecap': 'round' }));
      touchRec(rec, 'segments', [A[0].x, A[0].y, A[1].x, A[1].y]); touchRec(rec, 'segments', [A[1].x, A[1].y, A[2].x, A[2].y]);
    } else if (type === 'doubleCurve') {
      if (!ok(A[2]) || !ok(A[3])) return;
      g.appendChild(mk('path', { d: `M${A[0].x} ${A[0].y} C${A[1].x} ${A[1].y} ${A[2].x} ${A[2].y} ${A[3].x} ${A[3].y}`, fill: 'none', stroke: color, 'stroke-width': sw, 'stroke-linecap': 'round' }));
      touchRec(rec, 'segments', [A[0].x, A[0].y, A[1].x, A[1].y]); touchRec(rec, 'segments', [A[1].x, A[1].y, A[2].x, A[2].y]); touchRec(rec, 'segments', [A[2].x, A[2].y, A[3].x, A[3].y]);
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
    ellipse(cx0, cy0, rx0, ry0, { fill: hexToRgba(color, preview ? 0.07 : 0.12), stroke: color, sw });
    segDash(A[0].x, cy0, A[1].x, cy0, hexToRgba(color, 0.4), 1, '3 3');
    segDash(cx0, A[0].y, cx0, A[1].y, hexToRgba(color, 0.4), 1, '3 3');
  } else if (type === 'circle') {
    if (!ok(A[0]) || !ok(A[1])) return;
    const r = dist(A[0], A[1]);
    ellipse(A[0].x, A[0].y, r, r, { fill: hexToRgba(color, preview ? 0.07 : 0.12), stroke: color, sw });
    segDash(A[0].x, A[0].y, A[1].x, A[1].y, hexToRgba(color, 0.45), 1, '3 3');
  } else if (type === 'rect') {
    if (!ok(A[0]) || !ok(A[1])) return;
    const a = A[0]; const b = A[1];
    rect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y), { fill: hexToRgba(color, preview ? 0.07 : 0.12), stroke: color, sw });
  } else if (type === 'path') {
    const P = A.filter(ok);
    if (P.length >= 2) smoothThrough(P, color, Math.max(1.5, sw));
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
      rect(b.x + 2, b.y - 12, w, 24, { fill: hexToRgba(color, 0.22), stroke: color, sw: 1.2, rx: 3 });
      const tx = mk('text', { x: b.x + 12, y: b.y + 4, fill: '#f4f4f5', 'font-size': 11, 'font-family': ctx.font, 'font-weight': 600 }); tx.textContent = label; g.appendChild(tx);
    } else if (type === 'callout') {
      segDash(a.x, a.y, b.x, b.y, hexToRgba(color, 0.6), 1, '3 3');
      g.appendChild(mk('circle', { cx: a.x, cy: a.y, r: 3, fill: color }));
      const nbx = Math.min(b.x, a.x >= b.x ? pw - 170 : 0);
      noteBox(nbx, b.y - 14, d.text || 'Callout', { col: color, fold: false, maxW: 170 });
    } else if (type === 'balloon') {
      segDash(a.x, a.y, b.x, b.y, hexToRgba(color, 0.6), 1, '3 3');
      const label = String(d.text || 'Balloon'); const rw = Math.max(54, label.length * 6.4 + 26);
      ellipse(b.x, b.y - 22, rw / 2, 18, { fill: hexToRgba(color, 0.22), stroke: color, sw: 1.3 });
      g.appendChild(mk('path', { d: `M${b.x - 7} ${b.y - 7} L${b.x - 13} ${b.y + 6} L${b.x + 6} ${b.y - 6} Z`, fill: hexToRgba(color, 0.22), stroke: color, 'stroke-width': 1 }));
      const tx = mk('text', { x: b.x, y: b.y - 18, fill: '#f4f4f5', 'font-size': 11, 'font-family': ctx.font, 'font-weight': 600, 'text-anchor': 'middle' }); tx.textContent = label; g.appendChild(tx);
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

function xForTimeSafe(ctx, time) {
  try { const x = ctx.xForTime(time); return Number.isFinite(x) ? x : 0; } catch { return 0; }
}

export function renderDrawing(g, d, ctx) {
  try { renderOne(g, d, ctx); } catch { /* never let one bad drawing break the overlay */ }
}

// Default text for editable tools that have no fixed label.
export function defaultTextFor(tool) {
  const spec = TOOL_SPECS[tool];
  return spec?.defaultText || '';
}
