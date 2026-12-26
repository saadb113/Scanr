'use strict';

const express = require('express');
const { User } = require('./models');
const referrals = require('./referrals');

const publicRouter = express.Router(); // /api/referrals (public: validate + click tracking)
const router = express.Router();       // /api/referrals (signed-in user)
const adminRouter = express.Router();  // /api/admin/referrals

const OBJECT_ID_RE = /^[a-f\d]{24}$/i;

function uid(req) {
    return String(req.appUserId || req.session?.userId || '');
}

// ── Public routes (mounted before the active-auth gate) ────────────────

// Validate a referral code on the register page before the account is created.
publicRouter.get('/validate', async (req, res) => {
    try {
        const out = await referrals.validateCode(req.query.code);
        res.json({ ok: true, ...out, discountPct: out.discountPct || referrals.DISCOUNT_PCT });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// A visit to a referral link (/register?ref=CODE). Deduped per browser by the client.
publicRouter.post('/track', async (req, res) => {
    try {
        const out = await referrals.trackClick(req.body?.code);
        res.json({ ok: true, ...out });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Signed-in user routes ──────────────────────────────────────────────

router.get('/me', async (req, res) => {
    try {
        res.json(await referrals.getSummary(uid(req)));
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// Create (or fetch) the caller's referral link. Idempotent.
router.post('/link', async (req, res) => {
    try {
        const ref = await referrals.getOrCreateReferral(uid(req));
        res.json({ ok: true, referral: referrals.publicReferral(ref) });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// The caller's own welcome discount (if they signed up with someone's link).
router.get('/discount', async (req, res) => {
    try {
        const discount = await referrals.getDiscountForUser(uid(req));
        res.json({ ok: true, ...discount });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Admin routes ───────────────────────────────────────────────────────

function adminOnly(req, res, next) {
    if (!req.session?.userId) return res.status(403).json({ error: 'Admin only' });
    User.findById(req.session.userId).select('role').lean()
        .then((user) => {
            if (user && user.role === 'admin') { req.session.role = 'admin'; return next(); }
            return res.status(403).json({ error: 'Admin only' });
        })
        .catch(() => res.status(500).json({ error: 'Authorization check failed' }));
}
adminRouter.use(adminOnly);

// Structural hook until payment verification exists: mark that a user bought a
// paid plan. The future payment route calls referrals.recordPurchase() directly.
adminRouter.post('/purchase', async (req, res) => {
    try {
        const { userId, email, plan, amount, currency, orderId } = req.body || {};
        if (!userId && !email) return res.status(400).json({ error: 'Provide the user email or userId.' });
        const out = await referrals.recordPurchase({
            userId: userId ? String(userId) : '',
            email: email ? String(email) : '',
            plan,
            amount: typeof amount === 'number' ? amount : Number(amount),
            currency,
            orderId,
        });
        if (!out.ok) return res.status(out.status || 400).json({ error: out.error });
        res.json(out);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// Paid-plan hook: mark an earned free-month reward as applied when granted.
adminRouter.post('/rewards/:id/apply', async (req, res) => {
    try {
        const id = String(req.params.id || '');
        if (!OBJECT_ID_RE.test(id)) return res.status(400).json({ error: 'Enter a valid reward id.' });
        const out = await referrals.applyReward(id, { plan: req.body?.plan });
        if (!out.ok) return res.status(out.status || 400).json({ error: out.error });
        res.json(out);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

adminRouter.post('/rewards/:id/void', async (req, res) => {
    try {
        const id = String(req.params.id || '');
        if (!OBJECT_ID_RE.test(id)) return res.status(400).json({ error: 'Enter a valid reward id.' });
        const out = await referrals.voidReward(id, { note: req.body?.note });
        if (!out.ok) return res.status(out.status || 400).json({ error: out.error });
        res.json(out);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

module.exports = { publicRouter, router, adminRouter };
