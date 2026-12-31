'use strict';

// Deterministic client order IDs that FIT the 36-char venue limit with the
// uniqueness-bearing suffix intact. The previous scheme embedded the full
// 24-char ObjectId and then truncated at 36 chars, which cut off the
// generation/attempt suffix entirely (spot/DCA) or partially (classic grid
// seq >= 10) — distinct placement intents collided on one client ID and
// idempotent-adoption returned a prior (often cancelled/filled) order for a
// brand-new intent. Hashing the owner id to 12 hex chars keeps the ID
// deterministic (same intent -> same ID, so timeout retries still dedupe)
// while leaving room for level/side/generation. Sequence numbers are base36
// so even millions of generations stay short.
const crypto = require('crypto');

function shortOwnerId(id) {
    return crypto.createHash('sha256').update(String(id || '')).digest('hex').slice(0, 12);
}

function seq36(n) {
    const v = Math.max(0, Math.floor(Number(n) || 0));
    return v.toString(36);
}

// e.g. grid-0123abcd4567-L200-b-zzzzz  (<= 36 chars for any realistic seq)
function gridClientId(prefix, botId, levelIndex, side, seq) {
    const id = `${prefix}-${shortOwnerId(botId)}-L${Math.max(0, Math.floor(Number(levelIndex) || 0))}-${side === 'buy' ? 'b' : 's'}-${seq36(seq)}`;
    return id.slice(0, 36);
}

// kind: 'base' | 'tp' | 'sl' | 's<level>' | 's<level>c' (catch-up) | 'm' (manual close)
// n: attempt counter, or for manual close the already-closed qty in 1e-8 units
// (monotonic, so a repeat close after a recorded partial gets a fresh ID while
// a retry of an unrecorded close reuses the same ID and adopts the prior fill).
function dcaClientId(dealId, kind, n) {
    const suffix = n == null ? '' : `-${seq36(n)}`;
    return `dca-${shortOwnerId(dealId)}-${kind}${suffix}`.slice(0, 36);
}

module.exports = { shortOwnerId, gridClientId, dcaClientId };
