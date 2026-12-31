'use strict';

/**
 * Scanr Influencer / Affiliate Programme (manually approved partners).
 *
 * - Public application → admin approves (or rejects) → slug, link (/r/<slug>),
 *   coupon code, private dashboard token are generated.
 * - Link clicks land in GET /r/:slug (cookie + 302 to /register?aff=<slug>);
 *   signup with that cookie creates an AffiliateAttribution (source "link").
 * - Entering an approved coupon code at checkout / pricing creates or switches
 *   the user's pending attribution to that affiliate (source "code", code wins).
 * - Every successful payment for an attributed user creates a commission on the
 *   NET amount collected after discount. Commissions start "pending", clear to
 *   "approved" after the refund window (scheduled maintenance), are paid out in
 *   admin-recorded batches ("paid"), or flip to "reversed" on refund/chargeback.
 *
 * Paid-plan billing is not live yet: `recordPayment()` / `recordRefund()` are
 * the single hooks the future payment webhook calls (today exposed through the
 * signed webhook + admin-only routes).
 */

const crypto = require('crypto');
const mongoose = require('mongoose');
const {
    Affiliate, AffiliateAttribution, AffiliateCommission, AffiliatePayout, User,
} = require('./models');
const credentials = require('./utils/credentials');
const secretHash = require('./utils/secretHash');

const AFFILIATE_COOKIE = 'scanr_aff';
const ATTRIBUTION_DAYS = clampInt(process.env.AFFILIATE_ATTRIBUTION_DAYS, 30, 1, 365);
const CLEARANCE_DAYS = clampInt(process.env.AFFILIATE_CLEARANCE_DAYS, 14, 0, 365);
const DEFAULT_COMMISSION_PCT = 20;
const DEFAULT_DISCOUNT_PCT = 20;
const MAX_COMMISSION_PCT = 80;
const MAX_DISCOUNT_PCT = 90;
const PAYOUT_METHODS = ['bank', 'jazzcash', 'easypaisa', 'paypal', 'crypto'];
const PLATFORMS = ['instagram', 'youtube', 'x', 'tiktok', 'telegram', 'facebook', 'website', 'other'];
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,28}[a-z0-9])$/;
const OBJECT_ID_RE = /^[a-f\d]{24}$/i;
const RESERVED_SLUGS = new Set([
    'admin', 'api', 'r', 's', 'register', 'login', 'logout', 'pricing', 'affiliate', 'affiliates', 'partners', 'partner',
    'dashboard', 'assets', 'models', 'payment', 'uploads', 'socket-io', 'socket', 'app', 'www', 'support', 'help', 'terms',
    'privacy', 'refund', 'features', 'setup-guide', 'copilot', 'home', 'index', 'share', 'static', 'public', 'cdn', 'blog',
    'docs', 'status', 'mail', 'auth', 'settings', 'terminal', 'scanner', 'journal', 'backtest', 'challenges', 'referrals',
    'chat', 'node_modules', 'favicon', 'aff', 'go', 'invite', 'promo', 'promos', 'coupon', 'about', 'contact', 'payout',
]);

function clampInt(raw, fallback, min, max) {
    const n = parseInt(raw, 10);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}
function round2(n) { return Math.round((Number(n) + Number.EPSILON) * 100) / 100; }
function addDays(date, days) { return new Date(date.getTime() + days * 24 * 3600 * 1000); }
function isEmail(s) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 254; }
function cleanText(raw, max = 200) {
    return String(raw ?? '')
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
        .trim()
        .slice(0, max);
}
function parseDate(v) {
    if (!v) return null;
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
}
function fail(status, error) { return { ok: false, status, error }; }

// ── Pure helpers (also unit-tested) ─────────────────────────────────────────

function normalizeSlug(raw) {
    return String(raw ?? '').trim().toLowerCase()
        .replace(/[\s_]+/g, '-')
        .replace(/[^a-z0-9-]/g, '')
        .replace(/-+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 30)
        .replace(/-+$/g, '');
}
function validateSlug(raw) {
    const slug = normalizeSlug(raw);
    if (!slug) return { ok: false, error: 'Choose your affiliate link name (lowercase letters, numbers and hyphens).' };
    if (slug.length < 3) return { ok: false, error: 'Link name must be at least 3 characters.' };
    if (!SLUG_RE.test(slug)) return { ok: false, error: 'Use lowercase letters, numbers and hyphens only.' };
    if (RESERVED_SLUGS.has(slug)) return { ok: false, error: 'That link name is reserved. Try another.' };
    return { ok: true, slug };
}
function normalizeCoupon(raw) { return String(raw ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, ''); }
function couponForSlug(slug, discountPct) {
    const base = String(slug ?? '').replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 24);
    const pct = Number.isFinite(Number(discountPct)) ? Math.round(Number(discountPct)) : DEFAULT_DISCOUNT_PCT;
    return `${base}${pct}`.slice(0, 30) || `SCANR${pct}`;
}
function referralPath(slug) { return `/r/${encodeURIComponent(String(slug || ''))}`; }
function maskName(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return 'Scanr partner';
    if (parts.length === 1) return parts[0];
    return `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`;
}
function maskEmail(email) {
    const s = String(email || '').trim().toLowerCase();
    const at = s.indexOf('@');
    if (at <= 0) return 'hidden';
    return `${s[0]}${'*'.repeat(Math.min(3, Math.max(1, at - 1)))}${s.slice(at)}`;
}
function computeNetAmount(grossAmount, discountPct) {
    return round2(Number(grossAmount) * (1 - Number(discountPct || 0) / 100));
}
function computeCommission(netAmountPaid, commissionPct) {
    return round2(Number(netAmountPaid) * Number(commissionPct || 0) / 100);
}
function parsePct(raw, fallback, min, max, label) {
    if (raw === undefined || raw === null || raw === '') return { ok: true, value: fallback };
    const n = Number(raw);
    if (!Number.isFinite(n) || n < min || n > max) return { ok: false, error: `${label} must be between ${min} and ${max}.` };
    return { ok: true, value: Math.round(n * 100) / 100 };
}
function cleanSocials(raw) {
    if (!Array.isArray(raw)) return null;
    const out = [];
    for (const item of raw.slice(0, 8)) {
        if (!item || typeof item !== 'object') continue;
        let platform = String(item.platform || 'other').trim().toLowerCase();
        if (platform === 'twitter') platform = 'x';
        if (!PLATFORMS.includes(platform)) platform = 'other';
        const handle = cleanText(item.handle, 100);
        if (!handle) continue;
        const followerCount = Math.max(0, Math.min(1e9, Math.round(Number(item.followerCount ?? item.followers) || 0)));
        out.push({ platform, handle, followerCount });
    }
    return out.length ? out : null;
}
function cookieValue(cookieHeader, name = AFFILIATE_COOKIE) {
    const raw = String(cookieHeader || '');
    for (const part of raw.split(';')) {
        const i = part.indexOf('=');
        if (i < 0) continue;
        if (part.slice(0, i).trim() === name) {
            try { return decodeURIComponent(part.slice(i + 1).trim()); } catch { return part.slice(i + 1).trim(); }
        }
    }
    return '';
}
function attributionCookie(slug, { secure = false } = {}) {
    return `${AFFILIATE_COOKIE}=${encodeURIComponent(slug)}; Path=/; Max-Age=${ATTRIBUTION_DAYS * 86400}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

// ── Serialisation helpers ────────────────────────────────────────────────────

function publicCommission(c) {
    if (!c) return null;
    return {
        id: String(c._id), affiliateId: String(c.affiliateId), referredUserId: c.referredUserId,
        subscriptionPaymentId: c.subscriptionPaymentId, plan: c.plan || 'pro', currency: c.currency || 'USD',
        grossAmountCharged: c.grossAmountCharged, discountPct: c.discountPct, netAmountPaid: c.netAmountPaid,
        commissionPct: c.commissionPct, commissionAmount: c.commissionAmount, status: c.status,
        periodStart: c.periodStart, periodEnd: c.periodEnd, note: c.note || '',
        payoutId: c.payoutId ? String(c.payoutId) : null,
        createdAt: c.createdAt, approvedAt: c.approvedAt, paidAt: c.paidAt, reversedAt: c.reversedAt, reversalReason: c.reversalReason || '',
    };
}
function publicPayout(p) {
    if (!p) return null;
    return {
        id: String(p._id), affiliateId: String(p.affiliateId),
        commissionIds: (p.commissionIds || []).map(String),
        totalAmount: p.totalAmount, currency: p.currency || 'USD', payoutMethod: p.payoutMethod,
        payoutReference: p.payoutReference, note: p.note || '', paidAt: p.paidAt, paidBy: p.paidBy || '',
    };
}
function publicAffiliateSummary(a, metrics) {
    return {
        id: String(a._id), name: a.name, email: a.email, status: a.status,
        slug: a.slug || '', requestedSlug: a.requestedSlug || '', couponCode: a.couponCode || '',
        referralPath: a.slug ? referralPath(a.slug) : '',
        discountPct: a.discountPct, commissionPct: a.commissionPct,
        payoutMethod: a.payoutMethod, socialHandles: a.socialHandles || [], promoPlan: a.promoPlan || '',
        notes: a.notes || '', clicks: a.clicks || 0, lastClickAt: a.lastClickAt || null,
        appliedAt: a.appliedAt, approvedAt: a.approvedAt, approvedBy: a.approvedBy || '',
        rejectedAt: a.rejectedAt || null, rejectedReason: a.rejectedReason || '',
        suspendedAt: a.suspendedAt || null, createdAt: a.createdAt,
        metrics: metrics || emptyMetrics(),
    };
}
function emptyMetrics() {
    return {
        clicks: 0, referred: 0, pendingAttributions: 0, conversions: 0, expired: 0,
        netRevenue: 0, pendingCommission: 0, approvedCommission: 0, paidCommission: 0, reversedCommission: 0,
        owed: 0, pendingCount: 0, approvedCount: 0, paidCount: 0, reversedCount: 0,
    };
}
function emptyRawMetrics() {
    return {
        referred: 0, pendingAttributions: 0, conversions: 0, expired: 0,
        netRevenue: 0, pendingCommission: 0, approvedCommission: 0, paidCommission: 0, reversedCommission: 0,
        pendingCount: 0, approvedCount: 0, paidCount: 0, reversedCount: 0,
    };
}
function finishMetrics(raw, clicks = 0) {
    const m = { ...emptyRawMetrics(), ...(raw || {}) };
    for (const k of Object.keys(m)) m[k] = typeof m[k] === 'number' ? round2(m[k]) : m[k];
    return { clicks: Number(clicks) || 0, ...m, owed: round2(m.pendingCommission + m.approvedCommission) };
}

async function metricsFor(affiliateIds) {
    const ids = affiliateIds.map((id) => (id instanceof mongoose.Types.ObjectId ? id : new mongoose.Types.ObjectId(String(id))));
    if (!ids.length) return new Map();
    const [attrAgg, commAgg] = await Promise.all([
        AffiliateAttribution.aggregate([
            { $match: { affiliateId: { $in: ids } } },
            { $group: {
                _id: '$affiliateId',
                referred: { $sum: 1 },
                pendingAttributions: { $sum: { $cond: [{ $eq: ['$status', 'pending'] }, 1, 0] } },
                conversions: { $sum: { $cond: [{ $eq: ['$status', 'converted'] }, 1, 0] } },
                expired: { $sum: { $cond: [{ $eq: ['$status', 'expired'] }, 1, 0] } },
            } },
        ]),
        AffiliateCommission.aggregate([
            { $match: { affiliateId: { $in: ids } } },
            { $group: {
                _id: '$affiliateId',
                netRevenue: { $sum: { $cond: [{ $ne: ['$status', 'reversed'] }, '$netAmountPaid', 0] } },
                pendingCommission: { $sum: { $cond: [{ $eq: ['$status', 'pending'] }, '$commissionAmount', 0] } },
                approvedCommission: { $sum: { $cond: [{ $eq: ['$status', 'approved'] }, '$commissionAmount', 0] } },
                paidCommission: { $sum: { $cond: [{ $eq: ['$status', 'paid'] }, '$commissionAmount', 0] } },
                reversedCommission: { $sum: { $cond: [{ $eq: ['$status', 'reversed'] }, '$commissionAmount', 0] } },
                pendingCount: { $sum: { $cond: [{ $eq: ['$status', 'pending'] }, 1, 0] } },
                approvedCount: { $sum: { $cond: [{ $eq: ['$status', 'approved'] }, 1, 0] } },
                paidCount: { $sum: { $cond: [{ $eq: ['$status', 'paid'] }, 1, 0] } },
                reversedCount: { $sum: { $cond: [{ $eq: ['$status', 'reversed'] }, 1, 0] } },
            } },
        ]),
    ]);
    const map = new Map();
    const merge = (arr) => {
        for (const row of arr) {
            const key = String(row._id);
            map.set(key, { ...(map.get(key) || {}), ...row });
        }
    };
    merge(attrAgg);
    merge(commAgg);
    return map;
}

// ── Public application / validation ──────────────────────────────────────────

async function applyAffiliate(input = {}) {
    const name = cleanText(input.name, 80);
    if (name.length < 2) return fail(400, 'Enter your full name.');
    const email = String(input.email || '').trim().toLowerCase();
    if (!isEmail(email)) return fail(400, 'Enter a valid email address.');
    const socialHandles = cleanSocials(input.socialHandles);
    if (!socialHandles) return fail(400, 'Add at least one social handle.');
    const promoPlan = cleanText(input.promoPlan, 800);
    if (promoPlan.length < 10) return fail(400, 'Tell us a little about how you plan to promote Scanr (at least 10 characters).');
    const slugCheck = validateSlug(input.preferredSlug);
    if (!slugCheck.ok) return fail(400, slugCheck.error);
    const slug = slugCheck.slug;

    const existing = await Affiliate.findOne({ email, status: { $in: ['pending', 'approved', 'suspended'] } }).lean();
    if (existing) return fail(409, 'You already have an affiliate application on file. We will email you about it.');
    const slugTaken = await Affiliate.exists({
        $or: [{ slug }, { requestedSlug: slug, status: { $in: ['pending', 'approved'] } }],
    });
    if (slugTaken) return fail(409, 'That link name is already taken. Try another.');

    const doc = await Affiliate.create({
        name, email, socialHandles, requestedSlug: slug, promoPlan,
        status: 'pending', discountPct: DEFAULT_DISCOUNT_PCT, commissionPct: DEFAULT_COMMISSION_PCT, payoutMethod: 'bank',
        appliedAt: new Date(),
    });
    return {
        ok: true,
        status: 201,
        application: {
            id: String(doc._id), name: doc.name, status: doc.status, appliedAt: doc.appliedAt,
            message: "Application received! We'll review it and email you within 3-5 business days.",
        },
    };
}

async function checkSlug(raw, excludeId = null) {
    const v = validateSlug(raw);
    if (!v.ok) return { ok: true, valid: false, available: false, slug: normalizeSlug(raw), error: v.error };
    const or = [{ slug: v.slug }, { requestedSlug: v.slug, status: { $in: ['pending', 'approved'] } }];
    const query = excludeId ? { $or: or, _id: { $ne: excludeId } } : { $or: or };
    const taken = await Affiliate.exists(query);
    return {
        ok: true, valid: !taken, available: !taken, slug: v.slug,
        error: taken ? 'That link name is already taken. Try another.' : '',
        linkPreview: taken ? '' : referralPath(v.slug),
    };
}

/** Public info about an approved affiliate's link (used on the register page). */
async function getPublicAffiliateBySlug(raw) {
    const slug = normalizeSlug(raw);
    if (!SLUG_RE.test(slug)) return { ok: true, valid: false };
    const a = await Affiliate.findOne({ slug, status: 'approved' }).select('name slug discountPct').lean();
    if (!a) return { ok: true, valid: false };
    return { ok: true, valid: true, slug: a.slug, name: maskName(a.name), discountPct: a.discountPct };
}

/** Public coupon lookup (display only — applying a code to an account needs sign-in). */
async function validateCouponPublic(raw) {
    const code = normalizeCoupon(raw);
    if (!code || code.length > 30) return { ok: true, valid: false, error: 'Enter a valid promo code.' };
    const a = await Affiliate.findOne({ couponCode: code, status: 'approved' }).select('name couponCode discountPct').lean();
    if (!a) return { ok: true, valid: false, error: 'That promo code is not valid.' };
    return { ok: true, valid: true, code: a.couponCode, discountPct: a.discountPct, affiliateName: maskName(a.name) };
}

// ── Link tracking + attribution ──────────────────────────────────────────────

async function trackLinkClick(rawSlug) {
    const slug = normalizeSlug(rawSlug);
    if (!SLUG_RE.test(slug)) return null;
    const doc = await Affiliate.findOneAndUpdate(
        { slug, status: 'approved' },
        { $inc: { clicks: 1 }, $set: { lastClickAt: new Date() } },
        { new: true }
    ).select('name slug discountPct').lean();
    if (!doc) return null;
    return { id: String(doc._id), slug: doc.slug, name: doc.name, discountPct: doc.discountPct };
}

/** Attribute a brand-new account to the affiliate slug from the link cookie. */
async function attributeSignupBySlug(user, rawSlug) {
    const slug = normalizeSlug(rawSlug);
    if (!slug || !SLUG_RE.test(slug)) return { applied: false, reason: 'no_link' };
    const affiliate = await Affiliate.findOne({ slug, status: 'approved' }).select('_id name slug discountPct').lean();
    if (!affiliate) return { applied: false, reason: 'invalid_affiliate' };
    const userId = String(user._id || user);
    const existing = await AffiliateAttribution.findOne({ userId }).lean();
    if (existing) return { applied: false, reason: 'already_attributed' };
    const now = new Date();
    try {
        await AffiliateAttribution.create({
            affiliateId: affiliate._id, userId, source: 'link',
            status: 'pending', attributedAt: now, expiresAt: addDays(now, ATTRIBUTION_DAYS),
        });
    } catch (e) {
        if (e && e.code === 11000) return { applied: false, reason: 'already_attributed' };
        throw e;
    }
    return { applied: true, affiliateName: maskName(affiliate.name), discountPct: affiliate.discountPct, slug: affiliate.slug, source: 'link' };
}

/**
 * Apply an affiliate coupon code for a signed-in user. The code wins over any
 * earlier link-click attribution. A converted (already-paid) account cannot
 * switch. Self-use of an affiliate's own code is refused.
 */
async function applyCoupon({ userId, code }) {
    const clean = normalizeCoupon(code);
    if (!clean || clean.length > 30) return fail(400, 'Enter a valid promo code.');
    const user = await User.findById(userId).select('_id email').lean().catch(() => null);
    if (!user) return fail(404, 'Account not found.');
    const affiliate = await Affiliate.findOne({ couponCode: clean, status: 'approved' });
    if (!affiliate) return fail(404, 'That promo code is not valid.');
    if (String(affiliate.email).toLowerCase() === String(user.email).toLowerCase()) {
        return fail(400, 'You cannot use your own affiliate code.');
    }
    const uid = String(user._id);
    const now = new Date();
    const existing = await AffiliateAttribution.findOne({ userId: uid });
    if (existing) {
        if (existing.status === 'converted') return fail(409, 'Your first-payment discount has already been used on this account.');
        existing.affiliateId = affiliate._id;
        existing.source = 'code';
        existing.code = affiliate.couponCode;
        existing.status = 'pending';
        existing.attributedAt = now;
        existing.expiresAt = addDays(now, ATTRIBUTION_DAYS);
        await existing.save();
    } else {
        try {
            await AffiliateAttribution.create({
                affiliateId: affiliate._id, userId: uid, source: 'code', code: affiliate.couponCode,
                status: 'pending', attributedAt: now, expiresAt: addDays(now, ATTRIBUTION_DAYS),
            });
        } catch (e) {
            if (e && e.code === 11000) {
                await AffiliateAttribution.updateOne({ userId: uid }, {
                    $set: {
                        affiliateId: affiliate._id, source: 'code', code: affiliate.couponCode, status: 'pending',
                        attributedAt: now, expiresAt: addDays(now, ATTRIBUTION_DAYS),
                    },
                });
            } else throw e;
        }
    }
    return {
        ok: true, code: affiliate.couponCode, discountPct: affiliate.discountPct,
        affiliateName: maskName(affiliate.name), source: 'code', expiresAt: addDays(now, ATTRIBUTION_DAYS),
    };
}

async function getMyAttribution(userId) {
    const attr = await AffiliateAttribution.findOne({ userId: String(userId) }).lean();
    if (!attr) return { ok: true, attributed: false };
    const affiliate = await Affiliate.findById(attr.affiliateId).select('name discountPct couponCode status').lean();
    return {
        ok: true, attributed: true, status: attr.status, source: attr.source,
        code: attr.code || '', attributedAt: attr.attributedAt, expiresAt: attr.expiresAt,
        firstPaymentAt: attr.firstPaymentAt || null,
        affiliateName: affiliate ? maskName(affiliate.name) : 'Scanr partner',
        discountPct: attr.status === 'pending' && affiliate ? affiliate.discountPct : 0,
    };
}

// ── Payments → commissions ───────────────────────────────────────────────────

/**
 * Record a successful payment for a user and accrue the affiliate commission.
 * Idempotent per paymentId. First payment converts a pending attribution and
 * applies the affiliate's first-payment discount unless explicit amounts are
 * supplied; every later payment accrues recurring commission on the net paid.
 */
async function recordPayment(input = {}) {
    let user = null;
    if (input.userId) user = await User.findById(String(input.userId)).select('_id email firstName lastName').lean().catch(() => null);
    if (!user && input.email) user = await User.findOne({ email: String(input.email).trim().toLowerCase() }).select('_id email firstName lastName').lean();
    if (!user) return fail(404, 'User not found.');
    const uid = String(user._id);

    const grossAmount = round2(Number(input.grossAmount ?? input.amount));
    if (!Number.isFinite(grossAmount) || grossAmount <= 0 || grossAmount > 1e8) return fail(400, 'Enter a valid gross payment amount.');
    const currency = cleanText(input.currency || 'USD', 3).toUpperCase() || 'USD';
    const plan = cleanText(input.plan || 'pro', 40).toLowerCase() || 'pro';
    const paymentId = cleanText(input.paymentId ?? input.subscriptionPaymentId, 120) || `manual_${crypto.randomUUID()}`;
    if (paymentId.length < 2) return fail(400, 'Enter a valid payment id.');
    const now = new Date();

    const seen = await AffiliateCommission.findOne({ subscriptionPaymentId: paymentId }).lean();
    if (seen) return { ok: true, duplicate: true, attributed: true, firstPayment: false, commission: publicCommission(seen), user: { id: uid, email: maskEmail(user.email) } };

    let attribution = await AffiliateAttribution.findOne({ userId: uid });
    if (!attribution) return { ok: true, attributed: false, reason: 'not_attributed', user: { id: uid, email: maskEmail(user.email) } };
    if (attribution.status === 'expired') return { ok: true, attributed: false, reason: 'attribution_expired', user: { id: uid, email: maskEmail(user.email) } };
    if (attribution.status === 'pending' && attribution.expiresAt && attribution.expiresAt.getTime() < now.getTime()) {
        await AffiliateAttribution.updateOne({ _id: attribution._id, status: 'pending' }, { $set: { status: 'expired' } });
        return { ok: true, attributed: false, reason: 'attribution_expired', user: { id: uid, email: maskEmail(user.email) } };
    }
    const affiliate = await Affiliate.findById(attribution.affiliateId);
    if (!affiliate) return { ok: true, attributed: false, reason: 'affiliate_not_found' };
    if (!['approved', 'suspended'].includes(affiliate.status)) return { ok: true, attributed: false, reason: 'affiliate_inactive' };

    // Convert pending → converted atomically; a lost race means treat as recurring.
    let isFirst = false;
    if (attribution.status === 'pending') {
        const claimed = await AffiliateAttribution.findOneAndUpdate(
            { _id: attribution._id, status: 'pending' },
            { $set: { status: 'converted', firstPaymentAt: now } },
            { new: true }
        );
        if (claimed) { isFirst = true; attribution = claimed; }
        else attribution = await AffiliateAttribution.findById(attribution._id);
        if (!attribution || attribution.status !== 'converted') return { ok: true, attributed: false, reason: 'attribution_not_active' };
    }

    const explicitDiscount = input.discountPct !== undefined && input.discountPct !== null && input.discountPct !== '';
    let discountPct;
    if (explicitDiscount) {
        const d = Number(input.discountPct);
        if (!Number.isFinite(d) || d < 0 || d > 100) return fail(400, 'Discount % must be between 0 and 100.');
        discountPct = round2(d);
    } else discountPct = isFirst ? Math.max(0, Number(affiliate.discountPct) || 0) : 0;

    const hasNet = input.netAmountPaid !== undefined && input.netAmountPaid !== null && input.netAmountPaid !== '';
    let netAmountPaid;
    if (hasNet) {
        netAmountPaid = round2(Number(input.netAmountPaid));
        if (!Number.isFinite(netAmountPaid) || netAmountPaid <= 0 || netAmountPaid > grossAmount + 0.005) {
            return fail(400, 'Net amount paid must be above zero and no more than the gross amount.');
        }
        if (!explicitDiscount) discountPct = round2(((grossAmount - netAmountPaid) / grossAmount) * 100);
    } else {
        netAmountPaid = computeNetAmount(grossAmount, discountPct);
    }
    if (netAmountPaid <= 0) return fail(400, 'Net amount paid must be above zero.');

    const commissionPct = Math.max(0, Number(affiliate.commissionPct) || 0);
    const commissionAmount = computeCommission(netAmountPaid, commissionPct);
    const periodStart = parseDate(input.periodStart) || now;
    const periodEnd = parseDate(input.periodEnd) || addDays(periodStart, 30);

    let commission;
    try {
        commission = await AffiliateCommission.create({
            affiliateId: affiliate._id, referredUserId: uid, subscriptionPaymentId: paymentId,
            plan, currency, grossAmountCharged: grossAmount, discountPct, netAmountPaid,
            commissionPct, commissionAmount, status: 'pending', periodStart, periodEnd,
            note: cleanText(input.note || '', 300), payoutId: null,
        });
    } catch (e) {
        if (e && e.code === 11000) {
            const dup = await AffiliateCommission.findOne({ subscriptionPaymentId: paymentId }).lean();
            return { ok: true, duplicate: true, attributed: true, firstPayment: false, commission: publicCommission(dup), user: { id: uid, email: maskEmail(user.email) } };
        }
        throw e;
    }
    return {
        ok: true, attributed: true, firstPayment: isFirst, duplicate: false,
        commission: publicCommission(commission),
        user: { id: uid, email: maskEmail(user.email) },
    };
}

/** Refund / chargeback: reverse every commission tied to a payment id. */
async function recordRefund({ paymentId, reason } = {}) {
    const cleanId = cleanText(paymentId, 120);
    if (!cleanId) return fail(400, 'paymentId is required.');
    const list = await AffiliateCommission.find({ subscriptionPaymentId: cleanId });
    if (!list.length) return { ok: true, reversed: 0, commissions: [] };
    const now = new Date();
    const why = cleanText(reason || 'Refund / chargeback', 300);
    let reversed = 0;
    for (const c of list) {
        if (c.status === 'reversed') continue;
        c.status = 'reversed';
        c.reversedAt = now;
        c.reversalReason = why;
        // eslint-disable-next-line no-await-in-loop
        await c.save();
        reversed += 1;
    }
    return { ok: true, reversed, commissions: list.map(publicCommission) };
}

// ── Admin: approval, edits, list, detail ─────────────────────────────────────

// SYS-33: the raw dashboard token is generated here, shown once, and only its
// SHA-256 digest (`tokenHash`) is ever stored.
async function uniqueToken() {
    for (let i = 0; i < 6; i += 1) {
        const token = crypto.randomBytes(24).toString('base64url');
        // eslint-disable-next-line no-await-in-loop
        if (!(await Affiliate.exists({ tokenHash: secretHash.hashAffiliateToken(token) }))) return token;
    }
    return crypto.randomBytes(32).toString('hex');
}

async function approveAffiliate(id, input = {}, admin = {}) {
    if (!OBJECT_ID_RE.test(String(id || ''))) return fail(404, 'Affiliate not found.');
    const doc = await Affiliate.findById(id);
    if (!doc) return fail(404, 'Affiliate not found.');
    if (doc.status !== 'pending') return fail(409, `Only pending applications can be approved (this one is ${doc.status}).`);
    const slugCheck = validateSlug(input.slug || doc.requestedSlug);
    if (!slugCheck.ok) return fail(400, slugCheck.error);
    const slug = slugCheck.slug;
    const taken = await Affiliate.exists({ slug, _id: { $ne: doc._id } });
    if (taken) return fail(409, 'That link name is already taken by another affiliate.');
    const cp = parsePct(input.commissionPct, DEFAULT_COMMISSION_PCT, 1, MAX_COMMISSION_PCT, 'Commission %');
    if (!cp.ok) return fail(400, cp.error);
    const dp = parsePct(input.discountPct, DEFAULT_DISCOUNT_PCT, 0, MAX_DISCOUNT_PCT, 'Discount %');
    if (!dp.ok) return fail(400, dp.error);
    const payoutMethod = String(input.payoutMethod || doc.payoutMethod || 'bank').toLowerCase();
    if (!PAYOUT_METHODS.includes(payoutMethod)) return fail(400, 'Choose a valid payout method.');

    let couponCode = couponForSlug(slug, dp.value);
    for (let i = 1; await Affiliate.exists({ couponCode, _id: { $ne: doc._id } }); i += 1) {
        couponCode = `${couponForSlug(slug, dp.value).slice(0, 26)}${i}`;
    }
    // SYS-33: approval generates a fresh private dashboard token; only its digest
    // is stored and the raw token is returned exactly once in this response.
    const token = await uniqueToken();

    doc.slug = slug;
    doc.couponCode = couponCode;
    doc.tokenHash = secretHash.hashAffiliateToken(token);
    doc.discountPct = dp.value;
    doc.commissionPct = cp.value;
    doc.payoutMethod = payoutMethod;
    if (typeof input.payoutDetails === 'string' && input.payoutDetails.trim()) {
        doc.payoutDetails = credentials.encrypt(input.payoutDetails.trim().slice(0, 1000), credentials.aadFor(doc._id, 'affiliate', 'payoutDetails'));
    }
    if (typeof input.notes === 'string') doc.notes = input.notes.trim().slice(0, 2000);
    doc.status = 'approved';
    doc.approvedAt = new Date();
    doc.approvedBy = String(admin.id || admin.email || 'admin');
    doc.rejectedAt = null;
    doc.rejectedReason = '';
    doc.suspendedAt = null;
    await doc.save();
    const detail = await getAdminDetail(doc._id);
    if (detail && detail.affiliate) {
        detail.affiliate.oneTimeToken = token;               // shown once — never stored or re-readable
        detail.affiliate.dashboardPath = `/affiliate/${token}`;
    }
    return detail;
}

// SYS-33: rotate the private dashboard token (old link stops working immediately).
// The new raw token is returned once; only its hash is stored.
async function rotateDashboardToken(id) {
    if (!OBJECT_ID_RE.test(String(id || ''))) return fail(404, 'Affiliate not found.');
    const doc = await Affiliate.findById(id);
    if (!doc) return fail(404, 'Affiliate not found.');
    if (!['approved', 'suspended'].includes(doc.status)) return fail(409, 'Only approved or suspended affiliates have a dashboard link.');
    const token = await uniqueToken();
    doc.tokenHash = secretHash.hashAffiliateToken(token);
    await doc.save();
    const detail = await getAdminDetail(doc._id);
    if (detail && detail.affiliate) {
        detail.affiliate.oneTimeToken = token;
        detail.affiliate.dashboardPath = `/affiliate/${token}`;
    }
    return detail;
}

async function rejectAffiliate(id, input = {}) {
    if (!OBJECT_ID_RE.test(String(id || ''))) return fail(404, 'Affiliate not found.');
    const doc = await Affiliate.findById(id);
    if (!doc) return fail(404, 'Affiliate not found.');
    if (doc.status !== 'pending') return fail(409, `Only pending applications can be rejected (this one is ${doc.status}).`);
    doc.status = 'rejected';
    doc.rejectedAt = new Date();
    doc.rejectedReason = cleanText(input.reason || 'Not a fit for the programme right now.', 300);
    await doc.save();
    return { ok: true, id: String(doc._id), affiliateStatus: doc.status, rejectedReason: doc.rejectedReason };
}

async function updateAffiliate(id, input = {}) {
    if (!OBJECT_ID_RE.test(String(id || ''))) return fail(404, 'Affiliate not found.');
    const doc = await Affiliate.findById(id);
    if (!doc) return fail(404, 'Affiliate not found.');
    if (!['approved', 'suspended'].includes(doc.status)) return fail(409, 'Only approved or suspended affiliates can be edited.');

    const update = {};
    if (input.slug !== undefined) {
        const sc = validateSlug(input.slug);
        if (!sc.ok) return fail(400, sc.error);
        const taken = await Affiliate.exists({ slug: sc.slug, _id: { $ne: doc._id } });
        if (taken) return fail(409, 'That link name is already taken by another affiliate.');
        update.slug = sc.slug;
    }
    if (input.commissionPct !== undefined) {
        const cp = parsePct(input.commissionPct, doc.commissionPct, 1, MAX_COMMISSION_PCT, 'Commission %');
        if (!cp.ok) return fail(400, cp.error);
        update.commissionPct = cp.value;
    }
    if (input.discountPct !== undefined) {
        const dp = parsePct(input.discountPct, doc.discountPct, 0, MAX_DISCOUNT_PCT, 'Discount %');
        if (!dp.ok) return fail(400, dp.error);
        update.discountPct = dp.value;
    }
    if (input.payoutMethod !== undefined) {
        const pm = String(input.payoutMethod || '').toLowerCase();
        if (!PAYOUT_METHODS.includes(pm)) return fail(400, 'Choose a valid payout method.');
        update.payoutMethod = pm;
    }
    if (typeof input.payoutDetails === 'string' && input.payoutDetails.trim()) {
        update.payoutDetails = credentials.encrypt(input.payoutDetails.trim().slice(0, 1000), credentials.aadFor(doc._id, 'affiliate', 'payoutDetails'));
    }
    if (typeof input.notes === 'string') update.notes = input.notes.trim().slice(0, 2000);
    if (input.status !== undefined) {
        const st = String(input.status);
        if (!['approved', 'suspended'].includes(st)) return fail(400, 'Status can only be set to approved or suspended.');
        update.status = st;
        update.suspendedAt = st === 'suspended' ? new Date() : null;
    }
    const nextSlug = update.slug || doc.slug;
    const nextDiscount = update.discountPct !== undefined ? update.discountPct : doc.discountPct;
    if (update.slug !== undefined || update.discountPct !== undefined) {
        let couponCode = couponForSlug(nextSlug, nextDiscount);
        for (let i = 1; await Affiliate.exists({ couponCode, _id: { $ne: doc._id } }); i += 1) {
            couponCode = `${couponForSlug(nextSlug, nextDiscount).slice(0, 26)}${i}`;
        }
        update.couponCode = couponCode;
    }
    Object.assign(doc, update);
    await doc.save();
    return getAdminDetail(doc._id);
}

async function listAdmin() {
    const docs = await Affiliate.find({}).sort({ appliedAt: -1 }).lean();
    const pending = docs.filter((a) => a.status === 'pending');
    const rejected = docs.filter((a) => a.status === 'rejected');
    const active = docs.filter((a) => ['approved', 'suspended'].includes(a.status));
    const metricMap = await metricsFor(active.map((a) => a._id));
    const decorate = (a) => publicAffiliateSummary(a, finishMetrics(metricMap.get(String(a._id)), a.clicks || 0));
    return {
        ok: true,
        pending: pending.map((a) => ({ ...publicAffiliateSummary(a), pending: true })),
        affiliates: active.map(decorate),
        rejected: rejected.map((a) => publicAffiliateSummary(a)),
        counts: { pending: pending.length, approved: docs.filter((a) => a.status === 'approved').length, suspended: docs.filter((a) => a.status === 'suspended').length, rejected: rejected.length },
    };
}

async function getAdminDetail(id) {
    if (!OBJECT_ID_RE.test(String(id || ''))) return fail(404, 'Affiliate not found.');
    const doc = await Affiliate.findById(id).lean();
    if (!doc) return fail(404, 'Affiliate not found.');
    const metricMap = await metricsFor([doc._id]);
    const metrics = finishMetrics(metricMap.get(String(doc._id)), doc.clicks || 0);
    const attrs = await AffiliateAttribution.find({ affiliateId: doc._id }).sort({ attributedAt: -1 }).lean();
    const userIds = attrs.map((a) => a.userId).filter((u) => OBJECT_ID_RE.test(String(u)));
    const users = userIds.length ? await User.find({ _id: { $in: userIds } }).select('firstName lastName email').lean() : [];
    const userMap = new Map(users.map((u) => [String(u._id), u]));
    const attributions = attrs.map((a) => {
        const u = userMap.get(String(a.userId));
        return {
            id: String(a._id), userId: a.userId,
            userName: u ? `${u.firstName || ''} ${u.lastName || ''}`.trim() : 'Deleted user',
            userEmail: u?.email || '',
            source: a.source, code: a.code || '', status: a.status,
            attributedAt: a.attributedAt, expiresAt: a.expiresAt, firstPaymentAt: a.firstPaymentAt || null,
        };
    });
    const commissions = (await AffiliateCommission.find({ affiliateId: doc._id }).sort({ createdAt: -1 }).lean()).map(publicCommission);
    const payouts = (await AffiliatePayout.find({ affiliateId: doc._id }).sort({ paidAt: -1 }).lean()).map(publicPayout);
    return {
        ok: true,
        affiliate: {
            ...publicAffiliateSummary(doc, metrics),
            // SYS-33: the dashboard token is never readable after creation — only
            // whether a link exists. A new link is revealed once by approve/rotate.
            token: '', tokenSet: Boolean(doc.tokenHash), referralLinkPath: doc.slug ? referralPath(doc.slug) : '',
            payoutDetails: doc.payoutDetails ? credentials.decrypt(doc.payoutDetails, credentials.aadFor(doc._id, 'affiliate', 'payoutDetails')) : '',
        },
        metrics, attributions, commissions, payouts,
    };
}

// ── Admin: commission approval, payouts, reversals ───────────────────────────

async function approveCommissions(affiliateId, input = {}) {
    if (!OBJECT_ID_RE.test(String(affiliateId || ''))) return fail(404, 'Affiliate not found.');
    const exists = await Affiliate.exists({ _id: affiliateId });
    if (!exists) return fail(404, 'Affiliate not found.');
    const filter = { affiliateId, status: 'pending' };
    if (Array.isArray(input.ids) && input.ids.length) {
        const ids = input.ids.map(String).filter((x) => OBJECT_ID_RE.test(x));
        if (!ids.length) return fail(400, 'Choose at least one pending commission.');
        filter._id = { $in: ids };
    }
    const res = await AffiliateCommission.updateMany(filter, { $set: { status: 'approved', approvedAt: new Date() } });
    return { ok: true, approved: res.modifiedCount || 0 };
}

async function recordPayout(affiliateId, input = {}, admin = {}) {
    if (!OBJECT_ID_RE.test(String(affiliateId || ''))) return fail(404, 'Affiliate not found.');
    const doc = await Affiliate.findById(affiliateId).lean();
    if (!doc) return fail(404, 'Affiliate not found.');
    const reference = cleanText(input.reference ?? input.payoutReference, 120);
    if (reference.length < 2) return fail(400, 'Enter the payout reference / transaction ID.');
    const method = String(input.payoutMethod || doc.payoutMethod || 'bank').toLowerCase();
    if (!PAYOUT_METHODS.includes(method)) return fail(400, 'Choose a valid payout method.');

    const filter = { affiliateId: doc._id, status: 'approved' };
    const asked = Array.isArray(input.commissionIds) && input.commissionIds.length ? input.commissionIds.map(String) : null;
    if (asked) {
        const valid = asked.filter((x) => OBJECT_ID_RE.test(x));
        if (valid.length !== asked.length) return fail(400, 'Invalid commission id.');
        filter._id = { $in: valid };
    }
    const list = await AffiliateCommission.find(filter).lean();
    if (asked && list.length !== asked.length) return fail(400, 'Only approved commissions can be paid out.');
    if (!list.length) return fail(400, 'No approved commissions are ready for payout.');
    const ids = list.map((c) => c._id);
    const totalAmount = round2(list.reduce((s, c) => s + (Number(c.commissionAmount) || 0), 0));
    if (!(totalAmount > 0)) return fail(400, 'Nothing to pay out.');
    const now = new Date();
    const payout = await AffiliatePayout.create({
        affiliateId: doc._id, commissionIds: ids, totalAmount, currency: list[0].currency || 'USD',
        payoutMethod: method, payoutReference: reference, note: cleanText(input.note || '', 300),
        paidAt: now, paidBy: String(admin.id || admin.email || 'admin'),
    });
    await AffiliateCommission.updateMany({ _id: { $in: ids }, status: 'approved' }, { $set: { status: 'paid', paidAt: now, payoutId: payout._id } });
    return { ok: true, payout: publicPayout(payout), paidCommissions: ids.length, totalAmount };
}

async function reverseCommission(commissionId, input = {}) {
    if (!OBJECT_ID_RE.test(String(commissionId || ''))) return fail(404, 'Commission not found.');
    const doc = await AffiliateCommission.findById(commissionId);
    if (!doc) return fail(404, 'Commission not found.');
    if (doc.status === 'reversed') return { ok: true, already: true, commission: publicCommission(doc) };
    doc.status = 'reversed';
    doc.reversedAt = new Date();
    doc.reversalReason = cleanText(input.reason || 'Reversed by admin', 300);
    await doc.save();
    return { ok: true, commission: publicCommission(doc) };
}

// ── Affiliate-facing read-only dashboard (token) ─────────────────────────────

async function getDashboardByToken(rawToken) {
    const token = String(rawToken || '').trim();
    if (token.length < 16 || token.length > 120) return fail(404, 'This affiliate dashboard link is not valid.');
    // SYS-33: look up by digest. A legacy plaintext token row is matched once and
    // upgraded in place so the raw value stops existing at rest.
    const tokenHash = secretHash.hashAffiliateToken(token);
    let doc = await Affiliate.findOne({ tokenHash }).lean();
    if (!doc) {
        const legacy = await Affiliate.findOne({ token }).lean();
        if (legacy) {
            await Affiliate.updateOne({ _id: legacy._id }, { $set: { tokenHash }, $unset: { token: 1 } }).catch(() => {});
            doc = legacy;
        }
    }
    if (!doc) return fail(404, 'This affiliate dashboard link is not valid.');
    if (!['approved', 'suspended'].includes(doc.status)) return fail(403, 'This affiliate account is not active yet.');
    const metricMap = await metricsFor([doc._id]);
    const metrics = finishMetrics(metricMap.get(String(doc._id)), doc.clicks || 0);
    const attrs = await AffiliateAttribution.find({ affiliateId: doc._id }).sort({ attributedAt: -1 }).limit(100).lean();
    const userIds = attrs.map((a) => a.userId).filter((u) => OBJECT_ID_RE.test(String(u)));
    const users = userIds.length ? await User.find({ _id: { $in: userIds } }).select('firstName lastName email').lean() : [];
    const userMap = new Map(users.map((u) => [String(u._id), u]));
    const attributions = attrs.map((a) => {
        const u = userMap.get(String(a.userId));
        const name = u ? `${u.firstName || ''} ${u.lastName || ''}`.trim() : '';
        return {
            name: name ? maskName(name) : 'Scanr user',
            email: u?.email ? maskEmail(u.email) : '',
            source: a.source, status: a.status, attributedAt: a.attributedAt, firstPaymentAt: a.firstPaymentAt || null,
        };
    });
    const commissions = (await AffiliateCommission.find({ affiliateId: doc._id }).sort({ createdAt: -1 }).limit(200).lean()).map(publicCommission);
    const payouts = (await AffiliatePayout.find({ affiliateId: doc._id }).sort({ paidAt: -1 }).lean()).map(publicPayout);
    return {
        ok: true,
        affiliate: {
            name: doc.name, status: doc.status, slug: doc.slug, couponCode: doc.couponCode,
            referralPath: referralPath(doc.slug), discountPct: doc.discountPct, commissionPct: doc.commissionPct,
            payoutMethod: doc.payoutMethod, clicks: doc.clicks || 0, appliedAt: doc.appliedAt, approvedAt: doc.approvedAt,
        },
        metrics, attributions, commissions, payouts,
        terms: { attributionDays: ATTRIBUTION_DAYS, clearanceDays: CLEARANCE_DAYS },
    };
}

// ── Scheduled maintenance ────────────────────────────────────────────────────

/** Approve aged pending commissions and expire stale pending attributions. */
async function runMaintenance(now = new Date()) {
    const cutoff = new Date(now.getTime() - CLEARANCE_DAYS * 24 * 3600 * 1000);
    const approved = await AffiliateCommission.updateMany(
        { status: 'pending', createdAt: { $lte: cutoff } },
        { $set: { status: 'approved', approvedAt: now } }
    );
    const expired = await AffiliateAttribution.updateMany(
        { status: 'pending', expiresAt: { $lt: now } },
        { $set: { status: 'expired' } }
    );
    return { ok: true, approvedCommissions: approved.modifiedCount || 0, expiredAttributions: expired.modifiedCount || 0 };
}

module.exports = {
    AFFILIATE_COOKIE, ATTRIBUTION_DAYS, CLEARANCE_DAYS, DEFAULT_COMMISSION_PCT, DEFAULT_DISCOUNT_PCT,
    MAX_COMMISSION_PCT, MAX_DISCOUNT_PCT, PAYOUT_METHODS, PLATFORMS, RESERVED_SLUGS, SLUG_RE,
    normalizeSlug, validateSlug, normalizeCoupon, couponForSlug, referralPath, maskName, maskEmail,
    computeNetAmount, computeCommission, cleanSocials, cookieValue, attributionCookie,
    applyAffiliate, checkSlug, getPublicAffiliateBySlug, validateCouponPublic,
    trackLinkClick, attributeSignupBySlug, applyCoupon, getMyAttribution,
    recordPayment, recordRefund,
    approveAffiliate, rotateDashboardToken, rejectAffiliate, updateAffiliate, listAdmin, getAdminDetail,
    approveCommissions, recordPayout, reverseCommission,
    getDashboardByToken, runMaintenance,
};
