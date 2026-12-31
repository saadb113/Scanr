'use strict';

// Cross-timeframe drawing persistence: legacy per-timeframe stores merge
// into the symbol-wide "_all" list; client payloads are validated.

const test = require('node:test');
const assert = require('node:assert/strict');
const store = require('../drawingsStore');

const d = (id, extra = {}) => ({ id, type: 'trend', points: [{ time: 1, price: 2 }], ...extra });

test('legacy per-timeframe drawings merge, de-duplicated by id', () => {
  const merged = store.mergeSymbolDrawings({
    '1h': [d('a'), d('b')],
    '4h': [d('b', { color: '#f00' }), d('c')],
    '1d': [d('d')],
  });
  assert.deepEqual(merged.map((x) => x.id), ['a', 'b', 'c', 'd']);
});

test('canonical _all copy wins over a legacy copy of the same drawing', () => {
  const merged = store.mergeSymbolDrawings({
    '1h': [d('a', { color: '#111111' })],
    _all: [d('a', { color: '#222222' }), d('e')],
  });
  assert.deepEqual(merged.map((x) => x.id), ['a', 'e']);
  assert.equal(merged[0].color, '#222222');
});

test('canonical store drops empty symbols and legacy keys', () => {
  const out = store.canonicalDrawingStore({
    BTCUSDT: { '1h': [d('a')] },
    ETHUSDT: { '4h': [] },
    SOLUSDT: { _all: [d('s')] },
    BAD: null,
  });
  assert.deepEqual(Object.keys(out).sort(), ['BTCUSDT', 'SOLUSDT']);
  assert.deepEqual(Object.keys(out.BTCUSDT), ['_all']);
  assert.equal(store.storeNeedsMigration({ BTCUSDT: { '1h': [d('a')] } }), true);
  assert.equal(store.storeNeedsMigration(out), false);
  assert.deepEqual(store.canonicalDrawingStore(null), {});
  assert.deepEqual(store.canonicalDrawingStore([]), {});
});

test('validateDrawingList accepts well-formed drawings', () => {
  assert.equal(store.validateDrawingList([]).ok, true);
  assert.equal(store.validateDrawingList([d('a'), d('b')]).ok, true);
});

test('validateDrawingList rejects malformed payloads', () => {
  assert.equal(store.validateDrawingList('nope').ok, false);
  assert.equal(store.validateDrawingList([{ type: 'trend', points: [] }]).ok, false);
  assert.equal(store.validateDrawingList([{ id: 'a', points: [] }]).ok, false);
  assert.equal(store.validateDrawingList([{ id: 'a', type: 'trend', points: 'x' }]).ok, false);
  assert.equal(store.validateDrawingList([{ id: 'a', type: 'trend', points: [{ time: 'x', price: 1 }] }]).ok, false);
  assert.equal(store.validateDrawingList([{ id: '__proto__', type: 'trend', points: [] }]).ok, true);
  const many = Array.from({ length: store.MAX_DRAWINGS_PER_SYMBOL + 1 }, (_, i) => d(`d${i}`));
  assert.equal(store.validateDrawingList(many).ok, false);
});
