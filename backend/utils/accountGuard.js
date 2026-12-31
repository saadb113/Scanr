'use strict';

// DASH-01: protection edits (and terminal close/cancel) must target the
// account whose position/order is displayed.
// Resolves the active trading account server-side for the market, requires an explicit
// accountId from the client, rejects a stale/mismatched id (409) and refuses when the
// active account is not the kind the endpoint serves (e.g. demo active but live route).
async function verifyProtectionAccount(req, res, { mode = 'crypto', allowed = [] } = {}) {
    const userId = String(req.appUserId || req.session?.userId || '');
    if (!userId) { res.status(401).json({ ok: false, error: 'Not authenticated' }); return null; }
    let ctx;
    try { ctx = await require('../demo_routes').resolveTradingAccounts(userId, mode); } catch (e) {
        res.status(503).json({ ok: false, error: 'Could not verify your active trading account. Try again.' });
        return null;
    }
    const active = String(ctx?.active || '').trim();
    const requested = String(req.body?.accountId || '').trim().toLowerCase();
    if (!active) { res.status(400).json({ ok: false, error: 'No active trading account for this market. Choose an account first.' }); return null; }
    if (!requested) {
        res.status(400).json({ ok: false, error: 'accountId is required — refresh the terminal and retry.' });
        return null;
    }
    if (requested !== active.toLowerCase()) {
        res.status(409).json({ ok: false, error: 'The active trading account changed since this position was shown. Refresh the page and try again.' });
        return null;
    }
    if (allowed.length && !allowed.some((id) => active.toLowerCase() === id)) {
        const msg = active.toLowerCase().startsWith('demo')
            ? 'The active account is Scanr Demo — this live endpoint cannot touch it. Refresh the terminal.'
            : 'The active account is not a live account for this venue. Refresh the terminal.';
        res.status(409).json({ ok: false, error: msg });
        return null;
    }
    return { active };
}

module.exports = { verifyProtectionAccount };
