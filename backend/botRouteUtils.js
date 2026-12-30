'use strict';

// Shared helpers for the DCA & Grid bot API routes.

const { User } = require('./models');

// Both engines are Pro-tier features, gated exactly like the existing Live
// Bots: the account needs an active licence (admins bypass).
async function requireProAccess(req, res, featureLabel) {
    try {
        const user = await User.findById(req.session.userId).select('licenseStatus role').lean();
        if (!user) { res.status(401).json({ ok: false, error: 'Not authenticated' }); return false; }
        if (user.role === 'admin' || user.licenseStatus === 'active') return true;
        res.status(402).json({ ok: false, error: `${featureLabel} is a Pro feature (Live Bots). Activate your Scanr licence to deploy one.` });
        return false;
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
        return false;
    }
}

function num(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
}
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function isObjectId(value) { return /^[a-f\d]{24}$/i.test(String(value || '')); }

function normalizeAccount(rawVenue, rawAccount) {
    const venue = rawVenue === 'oanda' ? 'oanda' : 'binance';
    const account = String(rawAccount || '').trim().toLowerCase();
    // Scanr Demo (paper) accounts are addressed as demo:paper and kept for the
    // bot engines that support paper trading (spot grid, DCA).
    if (account === 'demo:paper' || account === 'demo') return { venue, exchangeAccount: 'demo:paper' };
    if (venue === 'oanda') return { venue, exchangeAccount: 'oanda:live' };
    return { venue, exchangeAccount: 'binance:mainnet' };
}

module.exports = { requireProAccess, num, clamp, isObjectId, normalizeAccount };
