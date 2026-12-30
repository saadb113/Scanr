'use strict';
// BOT-37: ONE signal-name normalization for both sides of the TradingView
// match — the webhook that stores the alert and the strategy block that
// looks for it. "My Signal!", "my signal" and "MY-SIGNAL" must agree.
function normalizeSignalName(value) {
    return String(value || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, '')
        .slice(0, 60) || 'default';
}
module.exports = { normalizeSignalName };
