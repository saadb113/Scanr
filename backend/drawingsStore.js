'use strict';

// Chart drawings persistence helpers.
//
// Drawings are keyed by symbol only (TradingView/Altrady behaviour): the
// canonical store is { SYMBOL: { _all: [...drawings] } } so a drawing shows
// on every timeframe. Legacy stores keyed drawings per timeframe
// { SYMBOL: { '1h': [...], '4h': [...] } }; canonicalizing unions every
// timeframe list, de-duplicated by drawing id, with the canonical _all copy
// winning over a legacy copy of the same drawing.

const ALL_KEY = '_all';
const MAX_DRAWINGS_PER_SYMBOL = 500;
const MAX_POINTS_PER_DRAWING = 2000;

function mergeSymbolDrawings(symMap) {
  if (!symMap || typeof symMap !== 'object') return [];
  if (Array.isArray(symMap)) return symMap.slice();
  const byId = new Map();
  const order = [];
  const eat = (list, canonical) => {
    if (!Array.isArray(list)) return;
    for (const d of list) {
      if (!d || typeof d !== 'object') continue;
      const id = String(d.id || '');
      if (!id) { order.push(d); continue; }
      if (!byId.has(id)) { byId.set(id, d); order.push(id); }
      else if (canonical) byId.set(id, d);
    }
  };
  for (const [tf, list] of Object.entries(symMap)) {
    if (tf !== ALL_KEY) eat(list, false);
  }
  eat(symMap[ALL_KEY], true);
  return order.map((k) => (typeof k === 'string' ? byId.get(k) : k)).filter(Boolean);
}

function canonicalDrawingStore(store) {
  const out = {};
  if (!store || typeof store !== 'object' || Array.isArray(store)) return out;
  for (const [sym, symMap] of Object.entries(store)) {
    const list = mergeSymbolDrawings(symMap);
    if (list.length) out[sym] = { [ALL_KEY]: list };
  }
  return out;
}

function storeNeedsMigration(store) {
  if (!store || typeof store !== 'object') return false;
  return Object.values(store).some((symMap) => symMap && typeof symMap === 'object'
    && !Array.isArray(symMap)
    && Object.keys(symMap).some((k) => k !== ALL_KEY));
}

// Validate a client-supplied drawing list before it is persisted. Returns
// { ok: true, objs } or { ok: false, error }. Shape-only: the frontend
// normalizes per-tool fields on load.
function validateDrawingList(objs) {
  if (!Array.isArray(objs)) return { ok: false, error: 'objs must be an array' };
  if (objs.length > MAX_DRAWINGS_PER_SYMBOL) {
    return { ok: false, error: `Too many drawings (max ${MAX_DRAWINGS_PER_SYMBOL} per symbol)` };
  }
  for (const d of objs) {
    if (!d || typeof d !== 'object' || Array.isArray(d)) {
      return { ok: false, error: 'Each drawing must be an object' };
    }
    if (typeof d.id !== 'string' || !d.id || d.id.length > 64) {
      return { ok: false, error: 'Each drawing needs a string id' };
    }
    if (typeof d.type !== 'string' || !/^[A-Za-z][A-Za-z0-9]{0,40}$/.test(d.type)) {
      return { ok: false, error: 'Each drawing needs a valid type' };
    }
    if (!Array.isArray(d.points) || d.points.length > MAX_POINTS_PER_DRAWING) {
      return { ok: false, error: 'Each drawing needs a points array' };
    }
    for (const pt of d.points) {
      if (!pt || !Number.isFinite(Number(pt.time)) || !Number.isFinite(Number(pt.price))) {
        return { ok: false, error: 'Drawing points need numeric time and price' };
      }
    }
  }
  return { ok: true, objs };
}

module.exports = {
  ALL_KEY,
  MAX_DRAWINGS_PER_SYMBOL,
  mergeSymbolDrawings,
  canonicalDrawingStore,
  storeNeedsMigration,
  validateDrawingList,
};
