'use strict';

// Validation/merge helpers for scanner persistence endpoints. [SCAN-18]

const MAX_DRAWING_OBJS = 500;
const MAX_DRAWING_BYTES = 256 * 1024;
const MAX_WATCHLIST = 200;

function isPlainObject(v) {
    return v != null && typeof v === 'object' && !Array.isArray(v);
}

// Returns { ok, objs } or { ok:false, error }.
function validateDrawings(objs) {
    if (!Array.isArray(objs)) return { ok: false, error: 'objs must be an array' };
    if (objs.length > MAX_DRAWING_OBJS) return { ok: false, error: `Too many drawing objects (max ${MAX_DRAWING_OBJS})` };
    if (!objs.every(isPlainObject)) return { ok: false, error: 'Each drawing must be an object' };
    let bytes;
    try { bytes = Buffer.byteLength(JSON.stringify(objs)); } catch (_) { return { ok: false, error: 'Drawings are not serializable' }; }
    if (bytes > MAX_DRAWING_BYTES) return { ok: false, error: `Drawings too large (max ${MAX_DRAWING_BYTES} bytes)` };
    return { ok: true, objs };
}

// Returns { ok, symbols } or { ok:false, error }. Missing field is an error,
// never an implicit wipe; over-cap is an error, never silent truncation.
function validateWatchlist(body) {
    if (!body || !Object.prototype.hasOwnProperty.call(body, 'symbols')) {
        return { ok: false, error: 'symbols is required' };
    }
    if (!Array.isArray(body.symbols)) return { ok: false, error: 'symbols must be an array' };
    const symbols = [...new Set(body.symbols
        .filter((s) => typeof s === 'string')
        .map((s) => s.trim().toUpperCase())
        .filter((s) => /^[A-Z0-9_]{2,24}$/.test(s)))];
    if (symbols.length > MAX_WATCHLIST) {
        return { ok: false, error: `Watchlist is limited to ${MAX_WATCHLIST} symbols` };
    }
    return { ok: true, symbols };
}

// Deep-merge plain-object settings fields one level so a partial update
// from one tab cannot clobber sibling fields saved by another. Arrays and
// scalars replace (they are whole values, e.g. scannerCards).
function mergeSettings(current, update) {
    const out = { ...(current || {}) };
    for (const [key, value] of Object.entries(update || {})) {
        if (isPlainObject(value) && isPlainObject(out[key])) {
            out[key] = { ...out[key], ...value };
        } else {
            out[key] = value;
        }
    }
    return out;
}

module.exports = {
    MAX_DRAWING_OBJS, MAX_DRAWING_BYTES, MAX_WATCHLIST,
    isPlainObject, validateDrawings, validateWatchlist, mergeSettings,
};
