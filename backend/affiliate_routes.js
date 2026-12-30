'use strict';

const express = require('express');
const crypto = require('crypto');
const { User } = require('./models');
const affiliates = require('./affiliates');
const { createRateLimiter } = require('./utils/security');

const publicRouter = express.Router(); // /api/public/affiliate* (no login)
const redirectRouter = express.Router(); // /r/:slug (no login)
const router = express.Router();         // /api/affiliates (signed in)
const adminRouter = express.Router();    // /api/admin/affiliates (admin)

const OBJECT_ID_RE = /^[a-f\d]{24}$/i;
const APPLY_RATE_MAX = Math.max(1, parseInt(process.env.AFFILIATE_APPLY_MAX, 10) || 5);
const applyRateLimit = createRateLimiter({
    windowMs: 60 * 60 * 1000,
    max: APPLY_RATE_MAX,
    message: 'Too many applications from this address. Try again in an hour.',
})();
// AFF-13: public slug/coupon checks are rate-limited (enumeration defence).
const publicCheckLimit = createRateLimiter({ windowMs: 60 * 1000, max: 30, message: 'Too many checks. Try again in a minute.' })();
// AFF-09/AFF-12: webhook and link-redirect throttles.
const webhookLimit = createRateLimiter({ windowMs: 60 * 1000, max: 60, message: 'Too many webhook calls.' })();
const redirectLimit = createRateLimiter({ windowMs: 60 * 1000, max: 120, message: 'Too many requests.' })();
// AFF-09 replay cache for webhook signatures (bounded, 10-min TTL).
const webhookSeen = new Map();
function webhookReplayed(sig) {
    const now = Date.now();
    for (const [k, t] of webhookSeen) if (now - t > 10 * 60 * 1000) webhookSeen.delete(k);
    if (webhookSeen.has(sig)) return true;
    webhookSeen.set(sig, now);
    if (webhookSeen.size > 5000) webhookSeen.clear();
    return false;
}

function uid(req) {
    return String(req.appUserId || req.session?.userId || '');
}
function sendResult(res, out) {
    if (!out) return res.status(500).json({ error: 'Something went wrong.' });
    if (out.ok === false) return res.status(Number(out.status) || 400).json({ error: out.error || 'Request failed.' });
    if (typeof out.status === 'number' && out.status !== 200) return res.status(out.status).json(out);
    return res.json(out);
}
function adminActor(req) {
    return { id: String(req.session?.userId || ''), email: String(req.session?.email || '') };
}
function isSecureRequest(req) {
    // AFF-27: Secure whenever the configured public origin is HTTPS or in
    // production, regardless of proxy headers surviving the hop.
    if (/^https:/i.test(String(process.env.FRONTEND_URL || process.env.PUBLIC_ORIGIN || ''))) return true;
    if (process.env.NODE_ENV === 'production') return true;
    return req.secure || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}
function requestContext(req) {
    return {
        ip: req.ip || req.socket?.remoteAddress || '',
        userAgent: String(req.headers['user-agent'] || '').slice(0, 300),
        deviceFingerprint: String(req.body?.deviceFingerprint || req.headers['x-device-fingerprint'] || '').slice(0, 200),
        prefetch: /prefetch|prerender/i.test(String(req.headers.purpose || req.headers['sec-purpose'] || req.headers['x-purpose'] || '')),
    };
}

// ── Public helpers (before the login gate) ───────────────────────────────────

publicRouter.get('/affiliate/programme', (req, res) => res.json(affiliates.programmeConfig()));

publicRouter.get('/affiliate/slug/:slug', publicCheckLimit, async (req, res) => {
    try { res.json(await affiliates.getPublicAffiliateBySlug(req.params.slug)); }
    catch (e) { res.status(500).json({ error: 'Could not check that link.' }); }
});

publicRouter.get('/affiliate/slug-check', publicCheckLimit, async (req, res) => {
    try { res.json(await affiliates.checkSlug(req.query?.slug)); }
    catch (e) { res.status(500).json({ error: 'Could not check that link name.' }); }
});

publicRouter.get('/affiliate/coupon', publicCheckLimit, async (req, res) => {
    try { res.json(await affiliates.validateCouponPublic(req.query?.code)); }
    catch (e) { res.status(500).json({ error: 'Could not check that promo code.' }); }
});

publicRouter.post('/affiliate-apply', applyRateLimit, async (req, res) => {
    try {
        const out = await affiliates.applyAffiliate(req.body || {}, requestContext(req));
        return sendResult(res, out);
    } catch (e) {
        console.error('[affiliate-apply]', e.message);
        return res.status(500).json({ error: 'Could not submit your application. Try again.' });
    }
});

publicRouter.get('/affiliate-dashboard/:token', publicCheckLimit, async (req, res) => {
    try { return sendResult(res, await affiliates.getDashboardByToken(req.params.token, req.query || {})); }
    catch (e) { return res.status(500).json({ error: 'Could not load this dashboard.' }); }
});

// Signed webhook (AFF-09): sign with AFFILIATE_WEBHOOK_SECRET as
//   x-affiliate-timestamp: <unix ms>
//   x-affiliate-signature: sha256=HMAC_SHA256(secret, "<timestamp>.<rawBody>")
// Stale (>5 min) and replayed signatures are rejected. paymentId is required.
publicRouter.post('/affiliate-webhook', webhookLimit, async (req, res) => {
    const secret = String(process.env.AFFILIATE_WEBHOOK_SECRET || '');
    if (!secret) return res.status(503).json({ error: 'Affiliate webhook is not configured.' });
    const rawBody = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(req.body || {});
    const signature = String(req.headers['x-affiliate-signature'] || '');
    const verdict = affiliates.verifyWebhookSignature({ secret, timestamp: req.headers['x-affiliate-timestamp'], signature, rawBody });
    if (!verdict.ok) return res.status(401).json({ error: 'Invalid or stale webhook signature.' });
    if (webhookReplayed(signature)) return res.status(409).json({ error: 'Webhook already processed.' });
    try {
        const body = req.body || {};
        const event = String(body.event || '').trim().toLowerCase();
        if (event === 'payment_succeeded' || event === 'payment.paid' || event === 'invoice.paid') {
            const out = await affiliates.recordPayment(body);
            return sendResult(res, out);
        }
        if (event === 'refund' || event === 'chargeback' || event === 'payment.refunded') {
            const out = await affiliates.recordRefund({ paymentId: body.paymentId || body.subscriptionPaymentId, userId: body.userId, reason: body.reason });
            return sendResult(res, out);
        }
        return res.status(400).json({ error: 'Unknown event. Use payment_succeeded or refund.' });
    } catch (e) {
        console.error('[affiliate-webhook]', e.message);
        return res.status(500).json({ error: 'Could not process the webhook event.' });
    }
});

publicRouter.post('/affiliate-dashboard/:token/rotate', publicCheckLimit, async (req, res) => {
    try { return sendResult(res, await affiliates.rotateDashboardTokenByToken(req.params.token)); }
    catch (e) { return res.status(500).json({ error: 'Could not rotate this dashboard link.' }); }
});

// ── Affiliate link: /r/:slug → sets cookie, redirects to signup ──────────────

redirectRouter.get('/:slug', redirectLimit, async (req, res) => {
    try {
        const info = await affiliates.trackLinkClick(req.params.slug, requestContext(req));
        res.setHeader('Cache-Control', 'no-store');
        if (!info) return res.redirect(302, '/affiliates?invalid=1');
        res.setHeader('Set-Cookie', affiliates.attributionCookie(info.slug, { secure: isSecureRequest(req) }));
        return res.redirect(302, `/register?aff=${encodeURIComponent(info.slug)}`);
    } catch (e) {
        console.error('[affiliate-link]', e.message);
        return res.redirect(302, '/');
    }
});

// ── Signed-in user: apply coupon code / read own attribution ─────────────────

router.post('/coupon/apply', async (req, res) => {
    try {
        return sendResult(res, await affiliates.applyCoupon({
            userId: uid(req), code: req.body?.code,
            confirmSwitch: req.body?.confirmSwitch === true,
            context: requestContext(req),
        }));
    } catch (e) { return res.status(500).json({ error: 'Could not apply that promo code.' }); }
});

router.delete('/coupon', async (req, res) => {
    try { return sendResult(res, await affiliates.removeCoupon(uid(req))); }
    catch (e) { return res.status(500).json({ error: 'Could not remove that promo code.' }); }
});

router.get('/me', async (req, res) => {
    try { return res.json(await affiliates.getMyAttribution(uid(req))); }
    catch (e) { return res.status(500).json({ error: 'Could not load your discount.' }); }
});

// ── Admin only ───────────────────────────────────────────────────────────────

function adminOnly(req, res, next) {
    if (!req.session?.userId) return res.status(403).json({ error: 'Admin only' });
    User.findById(req.session.userId).select('role email').lean()
        .then((user) => {
            if (user && user.role === 'admin') {
                req.session.role = 'admin';
                req.session.email = user.email || '';
                return next();
            }
            return res.status(403).json({ error: 'Admin only' });
        })
        .catch(() => res.status(500).json({ error: 'Authorization check failed' }));
}
adminRouter.use(adminOnly);

adminRouter.get('/', async (req, res) => {
    try { return res.json(await affiliates.listAdmin(req.query || {})); }
    catch (e) { return res.status(500).json({ error: 'Could not load affiliates.' }); }
});

adminRouter.post('/record-payment', async (req, res) => {
    try {
        const b = req.body || {};
        if (!b.userId && !b.email) return res.status(400).json({ error: 'Provide the user email or userId.' });
        return sendResult(res, await affiliates.recordPayment(b));
    } catch (e) { return res.status(500).json({ error: 'Could not record the payment.' }); }
});

adminRouter.post('/payments/refund', async (req, res) => {
    try { return sendResult(res, await affiliates.recordRefund({ paymentId: req.body?.paymentId, userId: req.body?.userId, reason: req.body?.reason })); }
    catch (e) { return res.status(500).json({ error: 'Could not record the refund.' }); }
});

adminRouter.post('/run-maintenance', async (req, res) => {
    try { return res.json(await affiliates.runMaintenance()); }
    catch (e) { return res.status(500).json({ error: 'Could not run maintenance.' }); }
});

adminRouter.post('/commissions/:cid/reverse', async (req, res) => {
    try {
        if (!OBJECT_ID_RE.test(String(req.params.cid || ''))) return res.status(404).json({ error: 'Commission not found.' });
        return sendResult(res, await affiliates.reverseCommission(req.params.cid, { reason: req.body?.reason }));
    } catch (e) { return res.status(500).json({ error: 'Could not reverse this commission.' }); }
});

adminRouter.post('/:id/token/rotate', async (req, res) => {
    try { return sendResult(res, await affiliates.rotateDashboardToken(req.params.id)); }
    catch (e) { return res.status(500).json({ error: 'Could not rotate the dashboard link.' }); }
});

adminRouter.post('/:id/token/revoke', async (req, res) => {
    try { return sendResult(res, await affiliates.revokeDashboardToken(req.params.id)); }
    catch (e) { return res.status(500).json({ error: 'Could not revoke the dashboard link.' }); }
});

adminRouter.get('/:id', async (req, res) => {
    try {
        if (!OBJECT_ID_RE.test(String(req.params.id || ''))) return res.status(404).json({ error: 'Affiliate not found.' });
        return sendResult(res, await affiliates.getAdminDetail(req.params.id, { ...(req.query || {}), revealPayoutDetails: req.query?.revealPayoutDetails === '1' }));
    } catch (e) { return res.status(500).json({ error: 'Could not load this affiliate.' }); }
});

adminRouter.post('/:id/approve', async (req, res) => {
    try {
        if (!OBJECT_ID_RE.test(String(req.params.id || ''))) return res.status(404).json({ error: 'Affiliate not found.' });
        return sendResult(res, await affiliates.approveAffiliate(req.params.id, req.body || {}, adminActor(req)));
    } catch (e) { return res.status(500).json({ error: 'Could not approve this application.' }); }
});

adminRouter.post('/:id/reject', async (req, res) => {
    try {
        if (!OBJECT_ID_RE.test(String(req.params.id || ''))) return res.status(404).json({ error: 'Affiliate not found.' });
        return sendResult(res, await affiliates.rejectAffiliate(req.params.id, { reason: req.body?.reason }));
    } catch (e) {
        console.error('[affiliate-reject]', e.message);
        return res.status(500).json({ error: 'Could not reject this application.' });
    }
});

adminRouter.put('/:id', async (req, res) => {
    try {
        if (!OBJECT_ID_RE.test(String(req.params.id || ''))) return res.status(404).json({ error: 'Affiliate not found.' });
        return sendResult(res, await affiliates.updateAffiliate(req.params.id, req.body || {}));
    } catch (e) { return res.status(500).json({ error: 'Could not update this affiliate.' }); }
});

adminRouter.post('/:id/commissions/approve', async (req, res) => {
    try {
        if (!OBJECT_ID_RE.test(String(req.params.id || ''))) return res.status(404).json({ error: 'Affiliate not found.' });
        return sendResult(res, await affiliates.approveCommissions(req.params.id, { ids: req.body?.commissionIds || req.body?.ids }));
    } catch (e) { return res.status(500).json({ error: 'Could not approve commissions.' }); }
});

adminRouter.post('/:id/payouts', async (req, res) => {
    try {
        if (!OBJECT_ID_RE.test(String(req.params.id || ''))) return res.status(404).json({ error: 'Affiliate not found.' });
        return sendResult(res, await affiliates.recordPayout(req.params.id, req.body || {}, adminActor(req)));
    } catch (e) { return res.status(500).json({ error: 'Could not record this payout.' }); }
});

module.exports = { publicRouter, redirectRouter, router, adminRouter };
