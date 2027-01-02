'use strict';

// SYS-06 prep / BOT-59 invariant: kill switches are never gated. A suspended
// or expired licence must not block pausing/stopping/closing/deleting bots
// or closing positions — the engines keep running server-side regardless of
// licence state, so blocking the stop button only traps the user in risk.
// This is correct under both licensing models (free or paid); the product
// decision itself remains the owner's.
const KILL_SWITCH_PATTERNS = [
    // DCA / grid bot controls
    { method: 'POST', re: /^\/api\/(dca|grid)\/[^/]+\/(pause|stop|close-deal|close-all)$/ },
    { method: 'DELETE', re: /^\/api\/(dca|grid)\/[^/]+$/ },
    // Strategy bot controls
    { method: 'POST', re: /^\/api\/strategy\/[^/]+\/(pause|stop)$/ },
    { method: 'POST', re: /^\/api\/strategy\/close-trade\/[^/]+$/ },
    { method: 'DELETE', re: /^\/api\/strategy\/[^/]+$/ },
    // Manual position closes / order cancels (all venues)
    { method: 'POST', re: /^\/api\/(binance|oanda|demo)\/terminal\/(close|cancel)$/ },
    { method: 'POST', re: /^\/api\/dashboard\/(close-position|close-all)$/ },
    // Smart Order controls (paper engine keeps ticking regardless of licence)
    { method: 'POST', re: /^\/api\/smart-orders\/[^/]+\/(pause|cancel|close)$/ },
    { method: 'DELETE', re: /^\/api\/smart-orders\/[^/]+$/ },
];

function isKillSwitchRequest(method, originalUrl) {
    const m = String(method || '').toUpperCase();
    const path = String(originalUrl || '').split('?')[0];
    return KILL_SWITCH_PATTERNS.some((p) => p.method === m && p.re.test(path));
}

module.exports = { isKillSwitchRequest, KILL_SWITCH_PATTERNS };
