/* ==========================================================================
   SCANR — Strategy Builder V2
   Freeform node canvas with pan, zoom, drag, ports, wires and inspector.
   ========================================================================== */

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const uid = (prefix = 'n') => `${prefix}-${Math.random().toString(36).slice(2, 8)}`;
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[ch]));
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const f = (key, label, type = 'text', opts = {}) => ({ key, label, type, ...opts });
const numberField = (key, label, opts = {}) => f(key, label, 'number', opts);
const selectField = (key, label, options, opts = {}) => f(key, label, 'select', { options, ...opts });
const segmentedField = (key, label, options, opts = {}) => f(key, label, 'segmented', { options, ...opts });
const sliderField = (key, label, opts = {}) => f(key, label, 'slider', opts);

const CATEGORY_ORDER = ['Triggers', 'Indicators', 'Logic', 'Actions', 'Risk', 'Filters'];
const NODE_WIDTH = 220;

/* ==========================================================================
   Node catalog
   ========================================================================== */
const NODE_TYPES = {
  trigger: {
    label: 'Candle Close', category: 'Triggers', icon: 'fa-bolt', tone: 'violet',
    desc: 'Start on every closed candle', inputs: 0, outputs: 1,
    defaults: { symbol: 'SOLUSDT', timeframe: '5m' },
    fields: [
      f('symbol', 'Symbol', 'text', { placeholder: 'SOLUSDT' }),
      selectField('timeframe', 'Timeframe', ['1m', '3m', '5m', '15m', '1h', '4h', '1D']),
    ],
    summary: (p) => `${p.symbol} · ${p.timeframe}`,
  },
  rsi: {
    label: 'RSI', category: 'Indicators', icon: 'fa-chart-line', tone: 'indigo',
    desc: 'Relative strength index', inputs: 1, outputs: 1,
    defaults: { period: 14 },
    fields: [numberField('period', 'Period', { min: 2, max: 200, step: 1, suffix: 'bars' })],
    summary: (p) => `RSI(${p.period})`,
  },
  macd: {
    label: 'MACD', category: 'Indicators', icon: 'fa-wave-square', tone: 'indigo',
    desc: 'Moving average convergence', inputs: 1, outputs: 1,
    defaults: { fast: 12, slow: 26, signal: 9 },
    fields: [
      numberField('fast', 'Fast EMA', { min: 1, max: 100, step: 1 }),
      numberField('slow', 'Slow EMA', { min: 2, max: 200, step: 1 }),
      numberField('signal', 'Signal', { min: 1, max: 100, step: 1 }),
    ],
    summary: (p) => `MACD(${p.fast}, ${p.slow}, ${p.signal})`,
  },
  price_ma: {
    label: 'Price vs MA', category: 'Indicators', icon: 'fa-chart-area', tone: 'indigo',
    desc: 'Price position versus moving average', inputs: 1, outputs: 1,
    defaults: { maType: 'EMA', period: 50, direction: 'above' },
    fields: [
      selectField('maType', 'MA type', ['EMA', 'SMA']),
      numberField('period', 'Period', { min: 1, max: 500, step: 1 }),
      segmentedField('direction', 'Price is', [
        { value: 'above', label: 'Above' },
        { value: 'below', label: 'Below' },
      ]),
    ],
    summary: (p) => `Price ${p.direction} ${p.maType}(${p.period})`,
  },
  bb: {
    label: 'Bollinger Bands', category: 'Indicators', icon: 'fa-bullseye', tone: 'indigo',
    desc: 'Volatility bands', inputs: 1, outputs: 1,
    defaults: { period: 20, stdDev: 2 },
    fields: [
      numberField('period', 'Period', { min: 2, max: 200, step: 1 }),
      numberField('stdDev', 'Std dev', { min: 0.5, max: 5, step: 0.1 }),
    ],
    summary: (p) => `BB(${p.period}, ${p.stdDev})`,
  },
  atr: {
    label: 'ATR', category: 'Indicators', icon: 'fa-ruler', tone: 'indigo',
    desc: 'Average true range', inputs: 1, outputs: 1,
    defaults: { period: 14 },
    fields: [numberField('period', 'Period', { min: 1, max: 100, step: 1 })],
    summary: (p) => `ATR(${p.period})`,
  },
  volume: {
    label: 'Volume Ratio', category: 'Indicators', icon: 'fa-chart-column', tone: 'cyan',
    desc: 'Volume versus average', inputs: 1, outputs: 1,
    defaults: { period: 20 },
    fields: [numberField('period', 'Lookback', { min: 2, max: 200, step: 1 })],
    summary: (p) => `Volume / avg(${p.period})`,
  },
  compare: {
    label: 'Compare', category: 'Logic', icon: 'fa-code', tone: 'blue',
    desc: 'Compare a value to a threshold', inputs: 1, outputs: 1,
    defaults: { operator: '<', value: 30 },
    fields: [
      selectField('operator', 'Operator', ['<', '>', '<=', '>=', '=']),
      numberField('value', 'Value', { min: -1000000, max: 1000000, step: 0.01 }),
    ],
    summary: (p) => `${p.operator} ${p.value}`,
  },
  and: {
    label: 'AND', category: 'Logic', icon: 'fa-circle-nodes', tone: 'blue',
    desc: 'All inputs must pass', inputs: 2, outputs: 1,
    defaults: {},
    fields: [],
    summary: () => 'All inputs must pass',
  },
  or: {
    label: 'OR', category: 'Logic', icon: 'fa-circle-nodes', tone: 'blue',
    desc: 'Any input can pass', inputs: 2, outputs: 1,
    defaults: {},
    fields: [],
    summary: () => 'Any input can pass',
  },
  enter_long: {
    label: 'Enter Long', category: 'Actions', icon: 'fa-arrow-trend-up', tone: 'green',
    desc: 'Open a long position', inputs: 1, outputs: 1,
    defaults: { sizeType: 'pct_capital', sizeValue: 2, leverage: 1 },
    fields: [
      segmentedField('sizeType', 'Size mode', [
        { value: 'pct_capital', label: '% equity' },
        { value: 'fixed_usdt', label: 'USDT' },
      ]),
      numberField('sizeValue', 'Size', { min: 0.01, max: 1000000, step: 0.01, suffix: '%' }),
      sliderField('leverage', 'Leverage', { min: 1, max: 125, step: 1, suffix: 'x' }),
    ],
    summary: (p) => `LONG · ${p.sizeValue}${p.sizeType === 'fixed_usdt' ? ' USDT' : '%'}${Number(p.leverage) > 1 ? ` · ${p.leverage}x` : ''}`,
  },
  enter_short: {
    label: 'Enter Short', category: 'Actions', icon: 'fa-arrow-trend-down', tone: 'red',
    desc: 'Open a short position', inputs: 1, outputs: 1,
    defaults: { sizeType: 'pct_capital', sizeValue: 2, leverage: 1 },
    fields: [
      segmentedField('sizeType', 'Size mode', [
        { value: 'pct_capital', label: '% equity' },
        { value: 'fixed_usdt', label: 'USDT' },
      ]),
      numberField('sizeValue', 'Size', { min: 0.01, max: 1000000, step: 0.01, suffix: '%' }),
      sliderField('leverage', 'Leverage', { min: 1, max: 125, step: 1, suffix: 'x' }),
    ],
    summary: (p) => `SHORT · ${p.sizeValue}${p.sizeType === 'fixed_usdt' ? ' USDT' : '%'}${Number(p.leverage) > 1 ? ` · ${p.leverage}x` : ''}`,
  },
  stop_loss: {
    label: 'Stop Loss', category: 'Risk', icon: 'fa-shield-halved', tone: 'amber',
    desc: 'Protect the position', inputs: 1, outputs: 1,
    defaults: { type: 'USDT', value: 50 },
    fields: [
      selectField('type', 'Type', ['USDT', '%']),
      numberField('value', 'Value', { min: 0, max: 1000000, step: 0.01 }),
    ],
    summary: (p) => `${p.type === '%' ? p.value + '%' : '$' + p.value} stop`,
  },
  take_profit: {
    label: 'Take Profit', category: 'Risk', icon: 'fa-bullseye', tone: 'amber',
    desc: 'Close at a target', inputs: 1, outputs: 1,
    defaults: { type: 'USDT', value: 100 },
    fields: [
      selectField('type', 'Type', ['USDT', '%']),
      numberField('value', 'Value', { min: 0, max: 1000000, step: 0.01 }),
    ],
    summary: (p) => `${p.type === '%' ? p.value + '%' : '$' + p.value} target`,
  },
  exit_position: {
    label: 'Exit Position', category: 'Actions', icon: 'fa-right-from-bracket', tone: 'amber',
    desc: 'Close the open position', inputs: 1, outputs: 1,
    defaults: {},
    fields: [],
    summary: () => 'Close the position',
  },
  alert: {
    label: 'Send Alert', category: 'Actions', icon: 'fa-bell', tone: 'violet',
    desc: 'Notify without trading', inputs: 1, outputs: 1,
    defaults: { message: 'Strategy signal' },
    fields: [f('message', 'Message', 'text', { placeholder: 'Strategy signal' })],
    summary: (p) => p.message || 'Alert',
  },
  trading_hours: {
    label: 'Trading Hours', category: 'Filters', icon: 'fa-clock', tone: 'violet',
    desc: 'Only run during a window', inputs: 1, outputs: 1,
    defaults: { timezone: 'UTC', startHour: 8, endHour: 18 },
    fields: [
      selectField('timezone', 'Timezone', [
        { value: 'UTC', label: 'UTC' },
        { value: 'Asia/Karachi', label: 'Karachi · PKT' },
        { value: 'Asia/Dubai', label: 'Dubai · GST' },
        { value: 'Asia/Kolkata', label: 'Kolkata · IST' },
        { value: 'Asia/Singapore', label: 'Singapore · SGT' },
        { value: 'Asia/Tokyo', label: 'Tokyo · JST' },
        { value: 'Europe/London', label: 'London · GMT/BST' },
        { value: 'Europe/Berlin', label: 'Berlin · CET' },
        { value: 'America/New_York', label: 'New York · ET' },
        { value: 'America/Chicago', label: 'Chicago · CT' },
        { value: 'America/Los_Angeles', label: 'Los Angeles · PT' },
        { value: 'Australia/Sydney', label: 'Sydney · AET' },
      ]),
      numberField('startHour', 'Start hour', { min: 0, max: 23, step: 1, suffix: ':00' }),
      numberField('endHour', 'End hour', { min: 0, max: 23, step: 1, suffix: ':00' }),
    ],
    summary: (p) => `${p.startHour}:00–${p.endHour}:00 · ${String(p.timezone).split('/').pop().replace('_', ' ')}`,
  },
  trend_filter: {
    label: 'Trend Filter', category: 'Filters', icon: 'fa-signal', tone: 'violet',
    desc: 'Higher-timeframe bias', inputs: 1, outputs: 1,
    defaults: { timeframe: '4h', direction: 'bullish' },
    fields: [
      selectField('timeframe', 'Timeframe', ['15m', '30m', '1h', '2h', '4h', '1D']),
      segmentedField('direction', 'Direction', [
        { value: 'bullish', label: 'Bullish' },
        { value: 'bearish', label: 'Bearish' },
      ]),
    ],
    summary: (p) => `${p.timeframe} ${p.direction}`,
  },
};

/* ==========================================================================
   State
   ========================================================================== */
const initialNodes = [];
const initialEdges = [];
let nodeSeq = 1;
let edgeSeq = 1;

function createNode(type, x, y, params = {}) {
  const def = NODE_TYPES[type];
  return {
    id: `${type}-${nodeSeq++}`,
    type,
    x,
    y,
    params: { ...def.defaults, ...params },
    h: 94,
  };
}

function addInitialNode(type, x, y, params = {}) {
  const node = createNode(type, x, y, params);
  initialNodes.push(node);
  return node;
}

function addInitialEdge(from, fromPort, to, toPort) {
  initialEdges.push({ id: `edge-${edgeSeq++}`, from: { nodeId: from.id, port: fromPort }, to: { nodeId: to.id, port: toPort } });
}

const trigger = addInitialNode('trigger', 80, 280);
const rsi = addInitialNode('rsi', 360, 130);
const priceMa = addInitialNode('price_ma', 360, 410);
const compare = addInitialNode('compare', 640, 130);
const andNode = addInitialNode('and', 920, 270);
const enterLong = addInitialNode('enter_long', 1200, 120);
const stopLoss = addInitialNode('stop_loss', 1200, 360);
const takeProfit = addInitialNode('take_profit', 1480, 360);

addInitialEdge(trigger, 0, rsi, 0);
addInitialEdge(trigger, 0, priceMa, 0);
addInitialEdge(rsi, 0, compare, 0);
addInitialEdge(compare, 0, andNode, 0);
addInitialEdge(priceMa, 0, andNode, 1);
addInitialEdge(andNode, 0, enterLong, 0);
addInitialEdge(enterLong, 0, stopLoss, 0);
addInitialEdge(stopLoss, 0, takeProfit, 0);

let state = {
  nodes: initialNodes,
  edges: initialEdges,
  selectedId: null,
  pan: { x: 0, y: 0 },
  zoom: 1,
};

let activeCategory = 'All';
let searchTerm = '';
let dragging = null;
let panning = null;
let connecting = null;
let spaceDown = false;
let lastEdgeId = null;
let history = [];
let redoStack = [];

/* ==========================================================================
   DOM
   ========================================================================== */
const viewport = $('#canvasViewport');
const world = $('#canvasWorld');
const nodeLayer = $('#nodeLayer');
const edgeLayer = $('#edgeLayer');
const edgeGroup = $('#edgeGroup');
const tempEdge = $('#tempEdge');
const inspector = $('#nodeInspector');
const nodeLibrary = $('#nodeLibrary');
const nodeCategories = $('#nodeCategories');
const nodeSearch = $('#nodeSearch');
const libraryCount = $('#libraryCount');
const nodeCount = $('#nodeCount');
const edgeCount = $('#edgeCount');
const canvasStatusText = $('#canvasStatusText');
const saveState = $('#saveState');
const strategyName = $('#strategyName');
const emptyHint = $('#emptyHint');
const zoomLabel = $('#zoomLabel');
const minimap = $('#minimap');
const minimapInner = $('#minimapInner');
const nodePickerList = $('#nodePickerList');
const nodePickerSearch = $('#nodePickerSearch');

/* ==========================================================================
   Helpers
   ========================================================================== */
const getNode = (id) => state.nodes.find((node) => node.id === id);
const getDef = (node) => NODE_TYPES[node.type];

function markDirty() {
  saveState.classList.remove('saving');
  saveState.innerHTML = '<i class="fa-solid fa-pen"></i> Unsaved changes';
}

function showToast(message, tone = 'success') {
  const stack = $('#toastStack');
  const toast = document.createElement('div');
  toast.className = `toast${tone === 'warn' ? ' warn' : tone === 'error' ? ' error' : ''}`;
  const icon = tone === 'warn' ? 'fa-triangle-exclamation' : tone === 'error' ? 'fa-circle-xmark' : 'fa-circle-check';
  toast.innerHTML = `<i class="fa-solid ${icon}"></i><span>${escapeHtml(message)}</span>`;
  stack.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add('show'));
  setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => toast.remove(), 250);
  }, 2600);
}

function openModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  modal.classList.add('open');
  modal.setAttribute('aria-hidden', 'false');
  document.body.classList.add('modal-open');
}

function closeModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  modal.classList.remove('open');
  modal.setAttribute('aria-hidden', 'true');
  if (!document.querySelector('.modal-backdrop.open')) document.body.classList.remove('modal-open');
}

function snapshot() {
  return JSON.stringify({ nodes: state.nodes, edges: state.edges, selectedId: state.selectedId });
}

function restoreSnapshot(raw) {
  const parsed = JSON.parse(raw);
  state.nodes = parsed.nodes;
  state.edges = parsed.edges;
  state.selectedId = parsed.selectedId;
  renderNodes();
  renderInspector();
  updateCounts();
  applyTransform();
}

function pushHistory() {
  history.push(snapshot());
  if (history.length > 40) history.shift();
  redoStack = [];
  updateHistoryButtons();
}

function undo() {
  if (!history.length) return;
  redoStack.push(snapshot());
  restoreSnapshot(history.pop());
  updateHistoryButtons();
  showToast('Undo', 'warn');
}

function redo() {
  if (!redoStack.length) return;
  history.push(snapshot());
  restoreSnapshot(redoStack.pop());
  updateHistoryButtons();
  showToast('Redo', 'warn');
}

function updateHistoryButtons() {
  $('#undoBtn').disabled = history.length === 0;
  $('#redoBtn').disabled = redoStack.length === 0;
}

/* ==========================================================================
   Node library
   ========================================================================== */
function renderCategories() {
  const categories = ['All', ...CATEGORY_ORDER];
  nodeCategories.innerHTML = categories.map((category) => `
    <button type="button" class="cat-pill${activeCategory === category ? ' active' : ''}" data-category="${escapeHtml(category)}">${escapeHtml(category)}</button>
  `).join('');
}

function renderNodeLibrary() {
  const q = searchTerm.trim().toLowerCase();
  const entries = Object.entries(NODE_TYPES).filter(([, def]) => {
    const categoryMatch = activeCategory === 'All' || def.category === activeCategory;
    const searchMatch = !q || `${def.label} ${def.desc} ${def.category}`.toLowerCase().includes(q);
    return categoryMatch && searchMatch;
  });

  if (!entries.length) {
    nodeLibrary.innerHTML = '<div class="picker-empty">No nodes match your search.</div>';
    libraryCount.textContent = String(Object.keys(NODE_TYPES).length);
    return;
  }

  const grouped = new Map();
  entries.forEach(([key, def]) => {
    if (!grouped.has(def.category)) grouped.set(def.category, []);
    grouped.get(def.category).push([key, def]);
  });

  nodeLibrary.innerHTML = [...grouped.entries()].map(([category, items]) => `
    <div class="node-group">
      <div class="node-group-label"><span>${escapeHtml(category)}</span><em>${items.length}</em></div>
      ${items.map(([key, def]) => `
        <div class="node-item" draggable="true" data-type="${key}" tabindex="0" role="button" title="Drag ${escapeHtml(def.label)} or click to add">
          <span class="block-icon tone-${def.tone}"><i class="fa-solid ${def.icon}"></i></span>
          <span class="node-item-copy"><strong>${escapeHtml(def.label)}</strong><small>${escapeHtml(def.desc)}</small></span>
          <i class="fa-solid fa-grip-vertical node-item-grip"></i>
        </div>
      `).join('')}
    </div>
  `).join('');

  libraryCount.textContent = String(Object.keys(NODE_TYPES).length);
}

/* ==========================================================================
   Canvas transform / pan / zoom
   ========================================================================== */
function applyTransform() {
  world.style.transform = `translate(${state.pan.x}px, ${state.pan.y}px) scale(${state.zoom})`;
  zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;
  updateMinimap();
}

function screenToWorld(clientX, clientY) {
  const rect = viewport.getBoundingClientRect();
  return {
    x: (clientX - rect.left - state.pan.x) / state.zoom,
    y: (clientY - rect.top - state.pan.y) / state.zoom,
  };
}

function zoomAt(nextZoom, clientX, clientY) {
  const zoom = clamp(nextZoom, 0.35, 1.8);
  const rect = viewport.getBoundingClientRect();
  const px = clientX - rect.left;
  const py = clientY - rect.top;
  const worldX = (px - state.pan.x) / state.zoom;
  const worldY = (py - state.pan.y) / state.zoom;
  state.zoom = zoom;
  state.pan.x = px - worldX * zoom;
  state.pan.y = py - worldY * zoom;
  applyTransform();
}

function zoomBy(factor) {
  const rect = viewport.getBoundingClientRect();
  zoomAt(state.zoom * factor, rect.left + rect.width / 2, rect.top + rect.height / 2);
}

function fitView(force = false) {
  if (!state.nodes.length) {
    state.zoom = 1;
    state.pan = { x: viewport.clientWidth / 2 - 400, y: viewport.clientHeight / 2 - 300 };
    applyTransform();
    return;
  }
  const minX = Math.min(...state.nodes.map((node) => node.x));
  const minY = Math.min(...state.nodes.map((node) => node.y));
  const maxX = Math.max(...state.nodes.map((node) => node.x + NODE_WIDTH));
  const maxY = Math.max(...state.nodes.map((node) => node.y + (node.h || 94)));
  const pad = 90;
  const width = maxX - minX + pad * 2;
  const height = maxY - minY + pad * 2;
  const computed = Math.min(viewport.clientWidth / width, viewport.clientHeight / height);
  const zoom = clamp(computed, force ? 0.3 : 0.6, 1.15);
  state.zoom = zoom;
  if (computed < zoom) {
    // Keep the opening view readable and show the start of the flow.
    state.pan.x = 60 - minX * zoom;
    state.pan.y = (viewport.clientHeight - (maxY - minY) * zoom) / 2 - minY * zoom;
  } else {
    state.pan.x = (viewport.clientWidth - (maxX - minX) * zoom) / 2 - minX * zoom;
    state.pan.y = (viewport.clientHeight - (maxY - minY) * zoom) / 2 - minY * zoom;
  }
  applyTransform();
}

/* ==========================================================================
   Nodes
   ========================================================================== */
function portPosition(node, type, index) {
  const def = getDef(node);
  const count = type === 'input' ? def.inputs : def.outputs;
  const pct = count === 2 ? (index === 0 ? 0.36 : 0.64) : 0.5;
  return {
    x: type === 'input' ? node.x : node.x + NODE_WIDTH,
    y: node.y + (node.h || 94) * pct,
  };
}

function edgePath(p1, p2) {
  const curve = Math.max(70, Math.abs(p2.x - p1.x) * 0.55);
  return `M ${p1.x} ${p1.y} C ${p1.x + curve} ${p1.y}, ${p2.x - curve} ${p2.y}, ${p2.x} ${p2.y}`;
}

function renderNode(node, fresh = false) {
  const def = getDef(node);
  const selected = node.id === state.selectedId;
  const hasIncoming = state.edges.some((edge) => edge.to.nodeId === node.id);
  const needsInput = def.inputs > 0 && !hasIncoming;
  const inputPorts = Array.from({ length: def.inputs }, (_, index) => {
    const pct = def.inputs === 2 ? (index === 0 ? 36 : 64) : 50;
    return `<span class="node-port input" data-node-id="${node.id}" data-port="input" data-index="${index}" style="top:${pct}%"></span>`;
  }).join('');
  const outputPorts = Array.from({ length: def.outputs }, (_, index) => {
    const pct = def.outputs === 2 ? (index === 0 ? 36 : 64) : 50;
    return `<span class="node-port output" data-node-id="${node.id}" data-port="output" data-index="${index}" style="top:${pct}%"></span>`;
  }).join('');

  return `
    <div class="flow-node tone-${def.tone}${selected ? ' selected' : ''}${fresh ? ' fresh' : ''}" data-node-id="${node.id}" style="left:${node.x}px;top:${node.y}px">
      ${inputPorts}
      ${outputPorts}
      <div class="flow-node-head">
        <span class="block-icon tone-${def.tone}"><i class="fa-solid ${def.icon}"></i></span>
        <span class="flow-node-title"><strong>${escapeHtml(def.label)}</strong><small>${escapeHtml(def.category)}</small></span>
        <span class="node-status${needsInput ? ' warn' : ''}" title="${needsInput ? 'Needs an input connection' : 'Ready'}"></span>
      </div>
      <div class="flow-node-body">
        <span class="flow-node-summary">${escapeHtml(def.summary(node.params))}</span>
      </div>
      <div class="flow-node-foot">
        <span>${escapeHtml(def.category)}</span>
        <span class="node-id">${escapeHtml(node.id)}</span>
      </div>
    </div>
  `;
}

function renderNodes(freshIds = []) {
  nodeLayer.innerHTML = state.nodes.map((node) => renderNode(node, freshIds.includes(node.id))).join('');
  $$('.flow-node', nodeLayer).forEach((el) => {
    const node = getNode(el.dataset.nodeId);
    if (node) node.h = el.offsetHeight || 94;
  });
  renderEdges();
  updateCounts();
  updateEmptyHint();
  updateMinimap();
}

function renderEdges() {
  edgeGroup.innerHTML = state.edges.map((edge) => {
    const from = getNode(edge.from.nodeId);
    const to = getNode(edge.to.nodeId);
    if (!from || !to) return '';
    const p1 = portPosition(from, 'output', edge.from.port);
    const p2 = portPosition(to, 'input', edge.to.port);
    const d = edgePath(p1, p2);
    const tone = getDef(from).tone;
    return `
      <g class="edge-group tone-${tone}${edge.id === lastEdgeId ? ' draw' : ''}" data-edge-id="${edge.id}">
        <path class="edge-hit" d="${d}"></path>
        <path class="edge-line" d="${d}" marker-end="url(#arrow-${tone})"></path>
      </g>
    `;
  }).join('');
  lastEdgeId = null;
  updateCounts();
}

function updateNodeElementSummary(node) {
  const el = document.querySelector(`.flow-node[data-node-id="${node.id}"] .flow-node-summary`);
  if (el) el.textContent = getDef(node).summary(node.params);
  const status = document.querySelector(`.flow-node[data-node-id="${node.id}"] .node-status`);
  if (status) {
    const hasIncoming = state.edges.some((edge) => edge.to.nodeId === node.id);
    const needsInput = getDef(node).inputs > 0 && !hasIncoming;
    status.classList.toggle('warn', needsInput);
  }
}

function selectNode(id) {
  state.selectedId = id;
  $$('.flow-node', nodeLayer).forEach((el) => el.classList.toggle('selected', el.dataset.nodeId === id));
  renderInspector();
  inspector.classList.toggle('open', Boolean(id));
  updateMinimap();
}

/* ==========================================================================
   Connections
   ========================================================================== */
function createsCycle(fromId, toId) {
  const stack = [toId];
  const seen = new Set();
  while (stack.length) {
    const id = stack.pop();
    if (id === fromId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    state.edges.filter((edge) => edge.from.nodeId === id).forEach((edge) => stack.push(edge.to.nodeId));
  }
  return false;
}

function addEdge(fromId, fromPort, toId, toPort) {
  if (fromId === toId) {
    showToast('A node cannot connect to itself.', 'warn');
    return false;
  }
  if (createsCycle(fromId, toId)) {
    showToast('That connection would create a loop.', 'error');
    return false;
  }
  if (state.edges.some((edge) => edge.from.nodeId === fromId && edge.from.port === fromPort && edge.to.nodeId === toId && edge.to.port === toPort)) {
    showToast('Those ports are already connected.', 'warn');
    return false;
  }
  pushHistory();
  state.edges = state.edges.filter((edge) => !(edge.to.nodeId === toId && edge.to.port === toPort));
  const edge = { id: `edge-${edgeSeq++}`, from: { nodeId: fromId, port: fromPort }, to: { nodeId: toId, port: toPort } };
  state.edges.push(edge);
  lastEdgeId = edge.id;
  renderEdges();
  renderNodesStatus();
  markDirty();
  showToast('Nodes connected');
  return true;
}

function renderNodesStatus() {
  state.nodes.forEach(updateNodeElementSummary);
  updateCounts();
}

function removeEdge(id) {
  const edge = state.edges.find((item) => item.id === id);
  if (!edge) return;
  pushHistory();
  state.edges = state.edges.filter((item) => item.id !== id);
  renderEdges();
  renderNodesStatus();
  markDirty();
  showToast('Connection removed', 'warn');
}

/* ==========================================================================
   Add / delete nodes
   ========================================================================== */
function addNode(type, x, y) {
  const def = NODE_TYPES[type];
  if (!def) return;
  pushHistory();
  const node = createNode(type, Math.round(x), Math.round(y));
  state.nodes.push(node);
  state.selectedId = node.id;
  renderNodes([node.id]);
  renderInspector();
  markDirty();
  showToast(`${def.label} added`);
}

function addNodeAtCenter(type) {
  const rect = viewport.getBoundingClientRect();
  const center = screenToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2);
  const offset = (state.nodes.length % 5) * 24;
  addNode(type, center.x - NODE_WIDTH / 2 + offset, center.y - 47 + offset);
}

function removeNode(id) {
  const node = getNode(id);
  if (!node) return;
  pushHistory();
  state.nodes = state.nodes.filter((item) => item.id !== id);
  state.edges = state.edges.filter((edge) => edge.from.nodeId !== id && edge.to.nodeId !== id);
  if (state.selectedId === id) state.selectedId = null;
  renderNodes();
  renderInspector();
  markDirty();
  showToast(`${getDef(node).label} removed`, 'warn');
}

/* ==========================================================================
   Inspector
   ========================================================================== */
function optionValue(option) {
  return typeof option === 'object' ? option.value : option;
}
function optionLabel(option) {
  return typeof option === 'object' ? option.label : option;
}
function fieldValueLabel(field, value) {
  if (field.type === 'segmented' || field.type === 'select') {
    const option = field.options.find((item) => optionValue(item) === value);
    return option ? optionLabel(option) : value;
  }
  return `${value}${field.suffix ? ` ${field.suffix}` : ''}`;
}

function renderInspectorFields(def, params) {
  if (!def.fields.length) {
    return '<div class="info-block"><i class="fa-solid fa-circle-info"></i><span>This node has no settings. It passes data through.</span></div>';
  }
  return `<div class="form-grid">${def.fields.map((field, index) => {
    const value = params[field.key] ?? '';
    const style = `style="--i:${index}"`;
    if (field.type === 'segmented') {
      return `
        <div class="field" ${style}>
          <label>${escapeHtml(field.label)}</label>
          <div class="segmented" data-field="${field.key}" data-type="segmented">
            ${field.options.map((option) => {
              const val = optionValue(option);
              return `<button type="button" class="${String(value) === String(val) ? 'active' : ''}" data-value="${escapeHtml(val)}">${option.icon ? `<i class="fa-solid ${option.icon}"></i>` : ''}${escapeHtml(optionLabel(option))}</button>`;
            }).join('')}
          </div>
        </div>
      `;
    }
    if (field.type === 'select') {
      return `
        <div class="field" ${style}>
          <label>${escapeHtml(field.label)}</label>
          <div class="select-wrap">
            <select data-field="${field.key}" data-type="select">
              ${field.options.map((option) => {
                const val = optionValue(option);
                return `<option value="${escapeHtml(val)}"${String(value) === String(val) ? ' selected' : ''}>${escapeHtml(optionLabel(option))}</option>`;
              }).join('')}
            </select>
          </div>
        </div>
      `;
    }
    if (field.type === 'slider') {
      const min = field.min ?? 0;
      const max = field.max ?? 100;
      const step = field.step ?? 1;
      const pct = max > min ? ((Number(value) - min) / (max - min)) * 100 : 0;
      return `
        <div class="field" ${style}>
          <label>${escapeHtml(field.label)}</label>
          <div class="slider-row">
            <input type="range" data-field="${field.key}" data-type="slider" data-suffix="${escapeHtml(field.suffix || '')}" min="${min}" max="${max}" step="${step}" value="${value}" style="--fill:${pct}%" />
            <span class="slider-value" data-value-for="${field.key}">${escapeHtml(value)}${field.suffix || ''}</span>
          </div>
        </div>
      `;
    }
    if (field.type === 'number') {
      return `
        <div class="field" ${style}>
          <label>${escapeHtml(field.label)}</label>
          <div class="input-wrap${field.suffix ? ' has-suffix' : ''}">
            <input type="number" data-field="${field.key}" data-type="number" min="${field.min ?? ''}" max="${field.max ?? ''}" step="${field.step ?? 'any'}" value="${escapeHtml(value)}" />
            ${field.suffix ? `<span class="input-suffix">${escapeHtml(field.suffix)}</span>` : ''}
          </div>
        </div>
      `;
    }
    return `
      <div class="field" ${style}>
        <label>${escapeHtml(field.label)}</label>
        <input type="text" data-field="${field.key}" data-type="text" value="${escapeHtml(value)}" placeholder="${escapeHtml(field.placeholder || '')}" />
      </div>
    `;
  }).join('')}</div>`;
}

function renderInspector() {
  inspector.classList.toggle('open', Boolean(state.selectedId));
  document.body.classList.toggle('inspector-open', Boolean(state.selectedId));
  const node = getNode(state.selectedId);
  if (!node) {
    const hasTrigger = state.nodes.some((item) => item.type === 'trigger');
    const hasEntry = state.nodes.some((item) => item.type === 'enter_long' || item.type === 'enter_short');
    const hasSl = state.nodes.some((item) => item.type === 'stop_loss');
    const hasTp = state.nodes.some((item) => item.type === 'take_profit');
    const checks = [
      { label: 'Trigger node added', done: hasTrigger },
      { label: 'Entry action added', done: hasEntry },
      { label: 'Stop loss added', done: hasSl },
      { label: 'Take profit added', done: hasTp },
    ];
    inspector.innerHTML = `
      <div class="node-inspector-head">
        <div><span class="eyebrow">OVERVIEW</span><h2>Strategy health</h2></div>
        <span class="library-count">${checks.filter((item) => item.done).length}/4</span>
      </div>
      <div class="node-inspector-body">
        <div class="inspector-empty">
          <div class="inspector-stat-grid">
            <div class="inspector-stat"><span>Nodes</span><strong>${state.nodes.length}</strong></div>
            <div class="inspector-stat"><span>Connections</span><strong>${state.edges.length}</strong></div>
          </div>
          <ul class="inspector-list">
            ${checks.map((check) => `<li class="${check.done ? 'done' : ''}"><i class="fa-solid ${check.done ? 'fa-check' : 'fa-minus'}"></i><span>${escapeHtml(check.label)}</span></li>`).join('')}
          </ul>
          <div class="inspector-tip"><i class="fa-solid fa-wand-magic-sparkles"></i><span>Select a node to edit its settings. Drag from an output port to an input port to connect nodes.</span></div>
        </div>
      </div>
      <div class="node-inspector-foot">
        <button class="btn ghost strat-btn-full" type="button" id="inspectorAddBtn"><i class="fa-solid fa-plus"></i> Add a node</button>
      </div>
    `;
    $('#inspectorAddBtn')?.addEventListener('click', () => openModal('nodePickerModal'));
    return;
  }

  const def = getDef(node);
  inspector.innerHTML = `
    <div class="node-inspector-head">
      <div><span class="eyebrow">NODE SETTINGS</span><h2>Configure</h2></div>
      <button class="icon-btn" type="button" id="inspectorCloseBtn" title="Deselect node"><i class="fa-solid fa-xmark"></i></button>
    </div>
    <div class="node-inspector-body">
      <div class="inspector-node-title">
        <span class="block-icon tone-${def.tone}"><i class="fa-solid ${def.icon}"></i></span>
        <span><strong>${escapeHtml(def.label)}</strong><small>${escapeHtml(def.category)}</small></span>
      </div>
      <div class="inspector-summary" id="inspectorSummary">${escapeHtml(def.summary(node.params))}</div>
      ${renderInspectorFields(def, node.params)}
    </div>
    <div class="node-inspector-foot">
      <div class="inspector-actions">
        <button class="btn ghost" type="button" id="inspectorDeleteBtn"><i class="fa-regular fa-trash-can"></i> Delete node</button>
      </div>
    </div>
  `;
  $('#inspectorCloseBtn')?.addEventListener('click', () => selectNode(null));
  $('#inspectorDeleteBtn')?.addEventListener('click', () => removeNode(node.id));
  bindInspectorEvents(node);
  inspector.classList.toggle('open', true);
}

function bindInspectorEvents(node) {
  const body = inspector.querySelector('.node-inspector-body');
  if (!body) return;
  body.addEventListener('click', (event) => {
    const button = event.target.closest('.segmented button');
    if (!button) return;
    const group = button.closest('.segmented');
    group.querySelectorAll('button').forEach((item) => item.classList.toggle('active', item === button));
    updateNodeFromInspector(node, body);
  });
  body.addEventListener('input', (event) => {
    const range = event.target.closest('input[type="range"]');
    if (range) {
      const min = Number(range.min);
      const max = Number(range.max);
      const pct = max > min ? ((Number(range.value) - min) / (max - min)) * 100 : 0;
      range.style.setProperty('--fill', `${pct}%`);
      const valueEl = body.querySelector(`[data-value-for="${range.dataset.field}"]`);
      if (valueEl) valueEl.textContent = `${range.value}${range.dataset.suffix || ''}`;
    }
    updateNodeFromInspector(node, body);
  });
  body.addEventListener('change', () => updateNodeFromInspector(node, body));
}

function readInspectorParams(body) {
  const params = {};
  $$('[data-field]', body).forEach((el) => {
    const key = el.dataset.field;
    if (el.dataset.type === 'segmented') {
      params[key] = el.querySelector('button.active')?.dataset.value;
    } else if (el.type === 'range' || el.type === 'number') {
      params[key] = Number(el.value);
    } else {
      params[key] = el.value;
    }
  });
  return params;
}

function updateNodeFromInspector(node, body) {
  const params = readInspectorParams(body);
  node.params = { ...node.params, ...params };
  updateNodeElementSummary(node);
  const summary = $('#inspectorSummary');
  if (summary) summary.textContent = getDef(node).summary(node.params);
  markDirty();
}

/* ==========================================================================
   Counts / minimap
   ========================================================================== */
function updateCounts() {
  nodeCount.textContent = String(state.nodes.length);
  edgeCount.textContent = String(state.edges.length);
  const orphans = state.nodes.filter((node) => {
    const def = getDef(node);
    return def.inputs > 0 && !state.edges.some((edge) => edge.to.nodeId === node.id);
  });
  canvasStatusText.textContent = state.nodes.length === 0
    ? 'Canvas empty'
    : orphans.length
      ? `${orphans.length} node${orphans.length === 1 ? ' needs' : 's need'} a connection`
      : 'All nodes connected';
}

function updateEmptyHint() {
  emptyHint?.classList.toggle('hidden', state.nodes.length > 0);
}

function updateMinimap() {
  if (!minimapInner) return;
  if (!state.nodes.length) {
    minimapInner.innerHTML = '';
    minimap.classList.add('is-empty');
    return;
  }
  minimap.classList.remove('is-empty');
  const pad = 100;
  const minX = Math.min(...state.nodes.map((node) => node.x)) - pad;
  const minY = Math.min(...state.nodes.map((node) => node.y)) - pad;
  const maxX = Math.max(...state.nodes.map((node) => node.x + NODE_WIDTH)) + pad;
  const maxY = Math.max(...state.nodes.map((node) => node.y + (node.h || 94))) + pad;
  const width = maxX - minX;
  const height = maxY - minY;
  const scale = Math.min(minimap.clientWidth / width, minimap.clientHeight / height);
  const offsetX = (minimap.clientWidth - width * scale) / 2 - minX * scale;
  const offsetY = (minimap.clientHeight - height * scale) / 2 - minY * scale;

  const nodes = state.nodes.map((node) => {
    const left = offsetX + node.x * scale;
    const top = offsetY + node.y * scale;
    return `<div class="minimap-node${node.id === state.selectedId ? ' selected' : ''}" style="left:${left}px;top:${top}px;width:${Math.max(4, NODE_WIDTH * scale)}px;height:${Math.max(3, (node.h || 94) * scale)}px"></div>`;
  }).join('');

  const viewLeft = offsetX + (-state.pan.x / state.zoom) * scale;
  const viewTop = offsetY + (-state.pan.y / state.zoom) * scale;
  const viewWidth = (viewport.clientWidth / state.zoom) * scale;
  const viewHeight = (viewport.clientHeight / state.zoom) * scale;
  minimapInner.innerHTML = `${nodes}<div class="minimap-viewport" style="left:${viewLeft}px;top:${viewTop}px;width:${viewWidth}px;height:${viewHeight}px"></div>`;
}

/* ==========================================================================
   Drag / pan / connect
   ========================================================================== */
function startNodeDrag(event, node, nodeEl) {
  pushHistory();
  const start = { x: event.clientX, y: event.clientY, nodeX: node.x, nodeY: node.y };
  let moved = false;
  nodeEl.classList.add('dragging');
  selectNode(node.id);

  const onMove = (moveEvent) => {
    const dx = (moveEvent.clientX - start.x) / state.zoom;
    const dy = (moveEvent.clientY - start.y) / state.zoom;
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1) moved = true;
    node.x = Math.round(start.nodeX + dx);
    node.y = Math.round(start.nodeY + dy);
    nodeEl.style.left = `${node.x}px`;
    nodeEl.style.top = `${node.y}px`;
    renderEdges();
    updateMinimap();
  };
  const onUp = () => {
    nodeEl.classList.remove('dragging');
    document.removeEventListener('pointermove', onMove);
    document.removeEventListener('pointerup', onUp);
    if (moved) markDirty();
    else history.pop();
    updateHistoryButtons();
  };
  document.addEventListener('pointermove', onMove);
  document.addEventListener('pointerup', onUp);
}

function startPan(event) {
  panning = { startX: event.clientX, startY: event.clientY, panX: state.pan.x, panY: state.pan.y };
  viewport.classList.add('panning');
  const onMove = (moveEvent) => {
    state.pan.x = panning.panX + (moveEvent.clientX - panning.startX);
    state.pan.y = panning.panY + (moveEvent.clientY - panning.startY);
    applyTransform();
  };
  const onUp = () => {
    panning = null;
    viewport.classList.remove('panning');
    document.removeEventListener('pointermove', onMove);
    document.removeEventListener('pointerup', onUp);
  };
  document.addEventListener('pointermove', onMove);
  document.addEventListener('pointerup', onUp);
}

function startConnection(event, portEl) {
  const fromNode = getNode(portEl.dataset.nodeId);
  if (!fromNode) return;
  const fromPort = Number(portEl.dataset.index);
  const from = portPosition(fromNode, 'output', fromPort);
  connecting = { fromNodeId: fromNode.id, fromPort, from };
  portEl.classList.add('connecting');
  tempEdge.style.display = 'block';
  renderTempEdge(from, from);

  const onMove = (moveEvent) => {
    const p = screenToWorld(moveEvent.clientX, moveEvent.clientY);
    renderTempEdge(from, p);
    $$('.node-port.input.valid', nodeLayer).forEach((item) => item.classList.remove('valid'));
    const target = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY)?.closest('.node-port.input');
    if (target && target.dataset.nodeId !== fromNode.id) target.classList.add('valid');
  };
  const onUp = (upEvent) => {
    const target = document.elementFromPoint(upEvent.clientX, upEvent.clientY)?.closest('.node-port.input');
    portEl.classList.remove('connecting');
    tempEdge.style.display = 'none';
    tempEdge.setAttribute('d', '');
    $$('.node-port.input.valid', nodeLayer).forEach((item) => item.classList.remove('valid'));
    document.removeEventListener('pointermove', onMove);
    document.removeEventListener('pointerup', onUp);
    if (target) {
      addEdge(fromNode.id, fromPort, target.dataset.nodeId, Number(target.dataset.index));
    }
    connecting = null;
  };
  document.addEventListener('pointermove', onMove);
  document.addEventListener('pointerup', onUp);
}

function renderTempEdge(from, to) {
  tempEdge.setAttribute('d', edgePath(from, to));
}

/* ==========================================================================
   Auto layout / test run
   ========================================================================== */
function autoLayout() {
  if (!state.nodes.length) return;
  pushHistory();
  const incoming = new Map(state.nodes.map((node) => [node.id, 0]));
  state.edges.forEach((edge) => incoming.set(edge.to.nodeId, (incoming.get(edge.to.nodeId) || 0) + 1));
  const roots = state.nodes.filter((node) => incoming.get(node.id) === 0);
  const queue = roots.length ? roots.map((node) => ({ node, layer: 0 })) : [{ node: state.nodes[0], layer: 0 }];
  const layerMap = new Map();
  while (queue.length) {
    const { node, layer } = queue.shift();
    const current = layerMap.get(node.id);
    if (current != null && current >= layer) continue;
    layerMap.set(node.id, layer);
    state.edges.filter((edge) => edge.from.nodeId === node.id).forEach((edge) => {
      const target = getNode(edge.to.nodeId);
      if (target) queue.push({ node: target, layer: layer + 1 });
    });
  }
  const layers = new Map();
  state.nodes.forEach((node) => {
    const layer = layerMap.get(node.id) ?? 0;
    if (!layers.has(layer)) layers.set(layer, []);
    layers.get(layer).push(node);
  });
  const maxCount = Math.max(...[...layers.values()].map((items) => items.length), 1);
  [...layers.entries()].sort((a, b) => a[0] - b[0]).forEach(([layer, items]) => {
    items.forEach((node, index) => {
      node.x = 80 + layer * 320;
      node.y = 90 + index * 150 + Math.max(0, (maxCount - items.length) * 25);
    });
  });
  nodeLayer.classList.add('layout-anim');
  renderNodes();
  fitView(true);
  markDirty();
  setTimeout(() => nodeLayer.classList.remove('layout-anim'), 420);
  showToast('Layout optimized');
}

async function testRun() {
  if (!state.nodes.length) {
    showToast('Add some nodes first.', 'warn');
    return;
  }
  const button = $('#testRunBtn');
  button.disabled = true;
  button.innerHTML = '<i class="fa-solid fa-circle-notch spin"></i> Running';
  const incoming = new Map(state.nodes.map((node) => [node.id, 0]));
  state.edges.forEach((edge) => incoming.set(edge.to.nodeId, (incoming.get(edge.to.nodeId) || 0) + 1));
  const queue = state.nodes.filter((node) => incoming.get(node.id) === 0);
  const order = [];
  const seen = new Set();
  while (queue.length) {
    const node = queue.shift();
    if (seen.has(node.id)) continue;
    seen.add(node.id);
    order.push(node);
    state.edges.filter((edge) => edge.from.nodeId === node.id).forEach((edge) => {
      const target = getNode(edge.to.nodeId);
      if (target) queue.push(target);
    });
  }
  if (!order.length) order.push(...state.nodes);
  for (const node of order) {
    const el = document.querySelector(`.flow-node[data-node-id="${node.id}"]`);
    el?.classList.add('running');
    state.edges.filter((edge) => edge.from.nodeId === node.id).forEach((edge) => {
      document.querySelector(`.edge-group[data-edge-id="${edge.id}"]`)?.classList.add('active');
    });
    await sleep(320);
  }
  await sleep(260);
  $$('.flow-node.running', nodeLayer).forEach((el) => el.classList.remove('running'));
  $$('.edge-group.active', edgeGroup).forEach((el) => el.classList.remove('active'));
  button.disabled = false;
  button.innerHTML = '<i class="fa-solid fa-play"></i> Test run';
  showToast(`Test run complete · ${order.length} nodes passed`);
}

/* ==========================================================================
   Node picker
   ========================================================================== */
function renderNodePicker() {
  const q = nodePickerSearch.value.trim().toLowerCase();
  const entries = Object.entries(NODE_TYPES).filter(([, def]) => (
    !q || `${def.label} ${def.desc} ${def.category}`.toLowerCase().includes(q)
  ));
  nodePickerList.innerHTML = entries.length ? entries.map(([key, def]) => `
    <button type="button" class="picker-item" data-pick="${key}">
      <span class="block-icon tone-${def.tone}"><i class="fa-solid ${def.icon}"></i></span>
      <span class="block-copy"><strong>${escapeHtml(def.label)}</strong><small>${escapeHtml(def.desc)}</small></span>
      <i class="fa-solid fa-plus"></i>
    </button>
  `).join('') : '<div class="picker-empty">No nodes match your search.</div>';
}

/* ==========================================================================
   Event bindings
   ========================================================================== */
function bindEvents() {
  // Library
  nodeCategories.addEventListener('click', (event) => {
    const button = event.target.closest('[data-category]');
    if (!button) return;
    activeCategory = button.dataset.category;
    renderCategories();
    renderNodeLibrary();
  });
  nodeSearch.addEventListener('input', () => {
    searchTerm = nodeSearch.value;
    renderNodeLibrary();
  });
  nodeLibrary.addEventListener('click', (event) => {
    const item = event.target.closest('[data-type]');
    if (!item) return;
    addNodeAtCenter(item.dataset.type);
  });
  nodeLibrary.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const item = event.target.closest('[data-type]');
    if (!item) return;
    event.preventDefault();
    addNodeAtCenter(item.dataset.type);
  });
  nodeLibrary.addEventListener('dragstart', (event) => {
    const item = event.target.closest('[data-type]');
    if (!item) return;
    event.dataTransfer.setData('text/plain', item.dataset.type);
    event.dataTransfer.effectAllowed = 'copy';
    item.classList.add('dragging');
  });
  nodeLibrary.addEventListener('dragend', (event) => {
    event.target.closest('.node-item')?.classList.remove('dragging');
  });

  // Canvas drop from library
  viewport.addEventListener('dragover', (event) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  });
  viewport.addEventListener('drop', (event) => {
    event.preventDefault();
    const type = event.dataTransfer.getData('text/plain');
    if (!type || !NODE_TYPES[type]) return;
    const point = screenToWorld(event.clientX, event.clientY);
    addNode(type, point.x - NODE_WIDTH / 2, point.y - 47);
  });

  // Canvas pan / background click
  viewport.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 && event.button !== 1) return;
    if (event.target.closest('.flow-node, .node-port, .canvas-controls, .minimap')) return;
    if (event.button === 0 && !spaceDown && event.target.closest('.canvas-empty-hint')) {
      // allow panning from the hint area too
    }
    startPan(event);
    if (event.button === 0) selectNode(null);
  });

  // Node drag / port connect
  nodeLayer.addEventListener('pointerdown', (event) => {
    const port = event.target.closest('.node-port.output');
    if (port) {
      event.preventDefault();
      event.stopPropagation();
      startConnection(event, port);
      return;
    }
    const nodeEl = event.target.closest('.flow-node');
    if (!nodeEl) return;
    if (event.target.closest('.node-port')) return;
    if (event.button !== 0) return;
    if (spaceDown) {
      event.preventDefault();
      startPan(event);
      return;
    }
    event.preventDefault();
    const node = getNode(nodeEl.dataset.nodeId);
    if (node) startNodeDrag(event, node, nodeEl);
  });

  // Edge delete
  edgeGroup.addEventListener('click', (event) => {
    const group = event.target.closest('.edge-group');
    if (!group) return;
    removeEdge(group.dataset.edgeId);
  });

  // Zoom / pan
  viewport.addEventListener('wheel', (event) => {
    event.preventDefault();
    const factor = event.deltaY > 0 ? 0.9 : 1.1;
    zoomAt(state.zoom * factor, event.clientX, event.clientY);
  }, { passive: false });

  $('#zoomInBtn').addEventListener('click', () => zoomBy(1.15));
  $('#zoomOutBtn').addEventListener('click', () => zoomBy(1 / 1.15));
  $('#zoomLabel').addEventListener('click', () => {
    const rect = viewport.getBoundingClientRect();
    zoomAt(1, rect.left + rect.width / 2, rect.top + rect.height / 2);
  });
  $('#fitBtn').addEventListener('click', () => fitView(true));

  // Minimap navigation
  minimap.addEventListener('click', (event) => {
    const rect = minimap.getBoundingClientRect();
    const mx = event.clientX - rect.left;
    const my = event.clientY - rect.top;
    const pad = 100;
    const minX = Math.min(...state.nodes.map((node) => node.x)) - pad;
    const minY = Math.min(...state.nodes.map((node) => node.y)) - pad;
    const maxX = Math.max(...state.nodes.map((node) => node.x + NODE_WIDTH)) + pad;
    const maxY = Math.max(...state.nodes.map((node) => node.y + (node.h || 94))) + pad;
    const width = maxX - minX;
    const height = maxY - minY;
    const scale = Math.min(minimap.clientWidth / width, minimap.clientHeight / height);
    const offsetX = (minimap.clientWidth - width * scale) / 2 - minX * scale;
    const offsetY = (minimap.clientHeight - height * scale) / 2 - minY * scale;
    const worldX = (mx - offsetX) / scale;
    const worldY = (my - offsetY) / scale;
    state.pan.x = viewport.clientWidth / 2 - worldX * state.zoom;
    state.pan.y = viewport.clientHeight / 2 - worldY * state.zoom;
    applyTransform();
  });

  // Toolbar
  $('#saveBtn').addEventListener('click', () => {
    saveState.classList.add('saving');
    saveState.innerHTML = '<i class="fa-solid fa-circle-notch spin"></i> Saving…';
    setTimeout(() => {
      saveState.classList.remove('saving');
      saveState.innerHTML = '<i class="fa-solid fa-cloud-check"></i> Saved';
      showToast('Strategy saved');
    }, 700);
  });
  $('#testRunBtn').addEventListener('click', testRun);
  $('#autoLayoutBtn').addEventListener('click', autoLayout);
  $('#backtestBtn').addEventListener('click', () => showToast('Backtest workspace would open with this strategy.'));
  $('#addNodeBtn').addEventListener('click', () => {
    nodePickerSearch.value = '';
    renderNodePicker();
    openModal('nodePickerModal');
    setTimeout(() => nodePickerSearch.focus(), 80);
  });
  $('#undoBtn').addEventListener('click', undo);
  $('#redoBtn').addEventListener('click', redo);
  $('#clearBtn').addEventListener('click', () => {
    pushHistory();
    state.nodes = [];
    state.edges = [];
    state.selectedId = null;
    renderNodes();
    renderInspector();
    markDirty();
    showToast('Canvas cleared', 'warn');
  });
  $('#switchStrategy')?.addEventListener('change', (event) => {
    strategyName.value = event.target.value;
    showToast(`Switched to ${event.target.value}`, 'warn');
  });
  strategyName.addEventListener('input', markDirty);
  $('.name-edit').addEventListener('click', () => strategyName.focus());

  // Node picker
  nodePickerSearch.addEventListener('input', renderNodePicker);
  nodePickerList.addEventListener('click', (event) => {
    const item = event.target.closest('[data-pick]');
    if (!item) return;
    closeModal('nodePickerModal');
    addNodeAtCenter(item.dataset.pick);
  });

  // Modals / keyboard
  document.addEventListener('click', (event) => {
    const close = event.target.closest('[data-close]');
    if (close) closeModal(close.dataset.close);
    if (event.target.classList.contains('modal-backdrop')) closeModal(event.target.id);
  });
  document.addEventListener('keydown', (event) => {
    if (event.code === 'Space' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) {
      spaceDown = true;
      viewport.style.cursor = 'grab';
    }
    if (event.key === 'Escape') {
      $$('.modal-backdrop.open').forEach((modal) => closeModal(modal.id));
      if (connecting) {
        connecting = null;
        tempEdge.style.display = 'none';
        $$('.node-port.connecting', nodeLayer).forEach((port) => port.classList.remove('connecting'));
      } else {
        selectNode(null);
      }
    }
    if ((event.key === 'Delete' || event.key === 'Backspace') && state.selectedId && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) {
      event.preventDefault();
      removeNode(state.selectedId);
    }
    if (event.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) {
      event.preventDefault();
      nodeSearch.focus();
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
    }
  });
  document.addEventListener('keyup', (event) => {
    if (event.code === 'Space') {
      spaceDown = false;
      viewport.style.cursor = '';
    }
  });
  window.addEventListener('resize', () => {
    updateMinimap();
  });
}

/* ==========================================================================
   Init
   ========================================================================== */
renderCategories();
renderNodeLibrary();
renderNodePicker();
renderNodes(state.nodes.map((node) => node.id));
renderInspector();
updateHistoryButtons();
bindEvents();
requestAnimationFrame(() => {
  fitView();
  updateMinimap();
});

// Fonts can change node heights slightly; re-measure and redraw wires once loaded.
if (document.fonts?.ready) {
  document.fonts.ready.then(() => {
    let changed = false;
    $$('.flow-node', nodeLayer).forEach((el) => {
      const node = getNode(el.dataset.nodeId);
      const h = el.offsetHeight || 94;
      if (node && Math.abs((node.h || 94) - h) > 1) {
        node.h = h;
        changed = true;
      }
    });
    if (changed) {
      renderEdges();
      updateMinimap();
    }
  });
}
