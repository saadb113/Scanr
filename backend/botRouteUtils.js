'use strict';

// Shared helpers for the DCA & Grid bot API routes.

const { User } = require('./models');

// Both engines are Pro-tier features, gated exactly like the existing Live
// Bots: the account needs an active licence (admins bypass).
// NEVER call this on kill switches (pause / stop / close / delete): the owner
// must always be able to stop a running bot, whatever their licence state.
async function requireProAccess(req, res, featureLabel) {
    try {
        const user = await User.findById(req.session.userId).select('licenseStatus role').lean();
        if (!user) { res.status(401).json({ ok: false, error: 'Not authenticated' }); return false; }
        if (user.role === 'admin' || user.licenseStatus === 'active') return true;
        res.status(402).json({ ok: false, error: `${featureLabel} is a Pro feature (Live Bots). Activate your Scanr licence to deploy one.` });
        return false;
    } catch (e) {
        console.error('[bots] Pro access check failed:', e.message);
        res.status(500).json({ ok: false, error: 'Could not verify your licence right now. Please try again.' });
        return false;
    }
}

function num(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
}
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function isObjectId(value) { return /^[a-f\d]{24}$/i.test(String(value || '')); }

// Strict venue/account resolution. Unknown, omitted or mismatched values throw
// instead of silently becoming a live account (or silently falling back to demo).
//   binance + binance:mainnet → live Binance USDⓈ-M
//   oanda   + oanda:live      → live OANDA v20
//   either venue + demo:paper → Scanr Demo paper wallet
// `defaultVenue` is only for legacy endpoints that never sent a venue at all.
function normalizeAccount(rawVenue, rawAccount, { defaultVenue = null } = {}) {
    const rawV = String(rawVenue == null ? '' : rawVenue).trim().toLowerCase();
    const venue = rawV || (defaultVenue ? String(defaultVenue).trim().toLowerCase() : '');
    if (venue !== 'binance' && venue !== 'oanda') {
        throw new Error('Choose a valid venue (binance or oanda).');
    }
    const account = String(rawAccount == null ? '' : rawAccount).trim().toLowerCase();
    if (!account) throw new Error('Choose an execution account (live or Scanr Demo paper).');
    if (account === 'demo:paper' || account === 'demo') return { venue, exchangeAccount: 'demo:paper' };
    if (venue === 'oanda') {
        if (account === 'oanda:live') return { venue, exchangeAccount: 'oanda:live' };
        throw new Error(`Account "${rawAccount}" is not a valid OANDA account for this bot.`);
    }
    if (account === 'binance:mainnet') return { venue, exchangeAccount: 'binance:mainnet' };
    throw new Error(`Account "${rawAccount}" is not a valid Binance account for this bot.`);
}

module.exports = { requireProAccess, num, clamp, isObjectId, normalizeAccount };
