'use strict';

/**
 * Scanr Influencer / Affiliate Programme (manually approved partners).
 *
 * Policies (AFF audit):
 * - First-touch attribution: a coupon may replace link attribution only with
 *   explicit user confirmation, at most once, and never extends/revives the
 *   original expiry window (AFF-02).
 * - Self-referral is blocked on normalised email, device fingerprint and
 *   payment identity at attribution, coupon and payment time; same-IP signups
 *   are held for admin review instead of auto-commissioning (AFF-01).
 * - Suspension: no new attribution/coupon, no new commission accrual
 *   (commissions are recorded "held"), pending audience discount is honoured,
 *   existing approved commissions are payable only after admin review
 *   confirmation, dashboard is read-only with a suspended banner (AFF-10).
 * - Refund of a paid commission creates a clawback balance deducted from the
 *   next payout (owed may go negative); refund of the first payment restores
 *   the attribution to pending with a fresh window and releases the
 *   first-purchase claim (AFF-05).
 * - Affiliate vs referral are mutually exclusive on first purchase; both
 *   hooks atomically claim FirstPurchaseClaim (AFF-08).
 * - Dashboard tokens are hashed at rest, expire after 90 days, and can be
 *   rotated/revoked; plaintext is shown once on issue/rotation (AFF-15).
 */

const crypto = require('crypto');
const mongoose = require('mongoose');
const {
    Affiliate, AffiliateAttribution, AffiliateCommission, AffiliatePayout, AffiliateApplyAttempt, ReferralSignup, User,
} = require('./models');
const credentials = require('./utils/credentials');
const { claimFirstPurchase, getFirstPurchaseClaim, releaseFirstPurchaseClaim } = require('./firstPurchaseClaim');

const AFFILIATE_COOKIE = 'scanr_aff';
const ATTRIBUTION_DAYS = clampInt(process.env.AFFILIATE_ATTRIBUTION_DAYS, 30, 1, 365);
const CLEARANCE_DAYS = clampInt(process.env.AFFILIATE_CLEARANCE_DAYS, 14, 0, 365);
const DEFAULT_COMMISSION_PCT = clampInt(process.env.AFFILIATE_DEFAULT_COMMISSION_PCT, 20, 1, 80);
const DEFAULT_DISCOUNT_PCT = clampInt(process.env.AFFILIATE_DEFAULT_DISCOUNT_PCT, 20, 0, 90);
const MAX_COMMISSION_PCT = 80;
const MAX_DISCOUNT_PCT = 90;
const MAX_ATTRIBUTION_SWITCHES = 1;
const TOKEN_TTL_DAYS = 90;
const REAPPLY_COOLDOWN_DAYS = 30;
const SUPPORTED_CURRENCIES = ['USD', 'EUR', 'GBP', 'PKR', 'AED', 'INR', 'AUD', 'CAD'];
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
function fail(status, error, extra = {}) { return { ok: false, status, error, ...extra }; }
function sha256(v) { return crypto.createHash('sha256').update(String(v)).digest('hex'); }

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
/** AFF-13: issued coupons carry a random suffix so codes are not predictable. */
function generateCouponCode(slug, discountPct, randomSuffix) {
    const suffix = String(randomSuffix || crypto.randomBytes(3).toString('hex').toUpperCase().replace(/[^A-Z0-9]/g, '')).slice(0, 4) || 'X7K2';
    return `${couponForSlug(slug, discountPct).slice(0, 26)}${suffix}`.slice(0, 30);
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
/** AFF-21: an explicitly cleared rate is an error, never silently keep-old. */
function parsePct(raw, fallback, min, max, label) {
    if (raw === undefined || raw === null) return { ok: true, value: fallback };
    if (raw === '') return { ok: false, error: `${label} is required — enter a value between ${min} and ${max}.` };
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
function clearAttributionCookie({ secure = false } = {}) {
    return `${AFFILIATE_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

/** AFF-01: identity-normalised email (plus-tags everywhere; dots for Gmail). */
function normalizeEmailIdentity(raw) {
    const s = String(raw || '').trim().toLowerCase();
    const at = s.lastIndexOf('@');
    if (at <= 0) return s;
    let local = s.slice(0, at);
    let domain = s.slice(at + 1);
    if (domain === 'googlemail.com') domain = 'gmail.com';
    local = local.split('+')[0];
    if (domain === 'gmail.com') local = local.replace(/\./g, '');
    return `${local}@${domain}`;
}

/**
 * AFF-01 self-referral decision. context: { deviceFingerprint, ip,
 * paymentCustomerId, paymentInstrumentId }; affiliateUser is the Scanr
 * account matching the affiliate email, when one exists.
 * Returns { blocked, review, reason }.
 */
function selfReferralCheck(affiliate, user, context = {}, affiliateUser = null) {
    if (affiliate?.email && user?.email
        && normalizeEmailIdentity(affiliate.email) === normalizeEmailIdentity(user.email)) {
        return { blocked: true, review: false, reason: 'self_referral_email' };
    }
    const fp = cleanText(context.deviceFingerprint || user?.deviceFingerprint || '', 200);
    if (fp && affiliateUser?.deviceFingerprint && fp === String(affiliateUser.deviceFingerprint)) {
        return { blocked: true, review: false, reason: 'self_referral_device' };
    }
    const paymentIds = [context.paymentCustomerId, context.paymentInstrumentId, context.paymentIdentity]
        .map((v) => cleanText(v || '', 200)).filter(Boolean);
    const known = new Set(affiliate?.paymentIdentityHashes || []);
    if (paymentIds.some((id) => known.has(sha256(id)))) {
        return { blocked: true, review: false, reason: 'self_referral_payment' };
    }
    const ip = cleanText(context.ip || '', 64);
    if (ip && affiliateUser?.lastIp && ip === String(affiliateUser.lastIp)) {
        return { blocked: false, review: true, reason: 'same_ip_review' };
    }
    return { blocked: false, review: false, reason: '' };
}

function isAttributionExpired(attr, now = new Date()) {
    if (!attr) return false;
    if (attr.status === 'expired') return true;
    return attr.status === 'pending' && attr.expiresAt && new Date(attr.expiresAt).getTime() <= now.getTime();
}

function parsePagination(opts = {}, defaultPageSize = 50) {
    const page = Math.max(1, parseInt(opts.page, 10) || 1);
    const pageSize = Math.max(1, Math.min(100, parseInt(opts.pageSize, 10) || defaultPageSize));
    return { page, pageSize, skip: (page - 1) * pageSize };
}
function pageMeta({ page, pageSize }, total, shown) {
    return { page, pageSize, total, shown, hasMore: page * pageSize < total };
}

function formatMoney(amount, currency = 'USD') {
    const cur = SUPPORTED_CURRENCIES.includes(String(currency).toUpperCase()) ? String(currency).toUpperCase() : 'USD';
    try {
        return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur }).format(Number(amount) || 0);
    } catch {
        return `${cur} ${(Number(amount) || 0).toFixed(2)}`;
    }
}

/** AFF-18: single pricing quote shared by display and (future) checkout. */
function quotePrice({ listPrice, salePrice = null, promoPct = 0, pendingAuth = false } = {}) {
    const list = round2(Math.max(0, Number(listPrice) || 0));
    const sale = salePrice === null || salePrice === undefined ? list : round2(Math.max(0, Math.min(list, Number(salePrice) || 0)));
    const pct = pendingAuth ? 0 : Math.max(0, Math.min(90, Number(promoPct) || 0));
    const promoAmount = round2(sale * pct / 100);
    return {
        listPrice: list,
        salePrice: sale,
        saleAmount: round2(list - sale),
        promoPct: pct,
        promoAmount,
        pendingPromoPct: pendingAuth ? Math.max(0, Math.min(90, Number(promoPct) || 0)) : 0,
        finalPrice: round2(sale - promoAmount),
    };
}

/** AFF-09: validate a payment before ANY state mutation (AFF-03). */
function validatePaymentInput(input = {}, { defaultDiscountPct = 0 } = {}) {
    const paymentId = cleanText(input.paymentId ?? input.subscriptionPaymentId ?? input.orderId, 120);
    if (paymentId.length < 2) return fail(400, 'paymentId is required.');
    const grossAmount = round2(Number(input.grossAmount ?? input.amount));
    if (!Number.isFinite(grossAmount) || grossAmount <= 0 || grossAmount > 1e8) return fail(400, 'Enter a valid gross payment amount.');
    const currency = cleanText(input.currency || 'USD', 3).toUpperCase() || 'USD';
    if (!SUPPORTED_CURRENCIES.includes(currency)) return fail(400, `Unsupported currency ${currency}.`);
    const plan = cleanText(input.plan || 'pro', 40).toLowerCase() || 'pro';
    const provider = cleanText(input.provider || '', 40).toLowerCase();
    const explicitDiscount = input.discountPct !== undefined && input.discountPct !== null && input.discountPct !== '';
    let discountPct;
    if (explicitDiscount) {
        const d = Number(input.discountPct);
        if (!Number.isFinite(d) || d < 0 || d > MAX_DISCOUNT_PCT) return fail(400, `Discount % must be between 0 and ${MAX_DISCOUNT_PCT}.`);
        discountPct = round2(d);
    } else discountPct = round2(Math.max(0, Math.min(MAX_DISCOUNT_PCT, Number(defaultDiscountPct) || 0)));
    const hasNet = input.netAmountPaid !== undefined && input.netAmountPaid !== null && input.netAmountPaid !== '';
    let netAmountPaid;
    if (hasNet) {
        netAmountPaid = round2(Number(input.netAmountPaid));
        if (!Number.isFinite(netAmountPaid) || netAmountPaid <= 0 || netAmountPaid > grossAmount + 0.005) {
            return fail(400, 'Net amount paid must be above zero and no more than the gross amount.');
        }
        if (explicitDiscount) {
            const expected = computeNetAmount(grossAmount, discountPct);
            if (Math.abs(expected - netAmountPaid) > 0.01) {
                return fail(400, `Net amount paid (${netAmountPaid}) does not match gross minus ${discountPct}% discount (${expected}).`);
            }
        } else {
            discountPct = round2(((grossAmount - netAmountPaid) / grossAmount) * 100);
            if (discountPct > MAX_DISCOUNT_PCT) return fail(400, 'Discount implied by net amount exceeds the maximum.');
        }
    } else {
        netAmountPaid = computeNetAmount(grossAmount, discountPct);
    }
    if (!(netAmountPaid > 0)) return fail(400, 'Net amount paid must be above zero.');
    return { ok: true, paymentId, grossAmount, currency, plan, provider, discountPct, netAmountPaid };
}

/** AFF-09 webhook: HMAC-SHA256 over "<timestamp>.<rawBody>", 5-min tolerance. */
function verifyWebhookSignature({ secret, timestamp, signature, rawBody, now = Date.now(), toleranceMs = 5 * 60 * 1000 } = {}) {
    if (!secret) return { ok: false, error: 'not_configured' };
    const ts = Number(timestamp);
    if (!Number.isFinite(ts) || Math.abs(now - ts) > toleranceMs) return { ok: false, error: 'stale_timestamp' };
    const given = String(signature || '').replace(/^sha256=/i, '').trim().toLowerCase();
    if (!/^[a-f\d]{64}$/.test(given)) return { ok: false, error: 'bad_signature' };
    const expected = crypto.createHmac('sha256', String(secret)).update(`${ts}.${String(rawBody ?? '')}`).digest('hex');
    const ok = crypto.timingSafeEqual(Buffer.from(given, 'hex'), Buffer.from(expected, 'hex'));
    return ok ? { ok: true } : { ok: false, error: 'bad_signature' };
}

/** AFF-12: bot/prefetch filtering + per-IP/UA click dedupe (10-min window). */
const BOT_UA_RE = /bot|crawler|spider|preview|facebookexternalhit|slackbot|discordbot|telegrambot|whatsapp|headless|pingdom|uptime/i;
const clickSeen = new Map();
function shouldCountClick({ slug, ip = '', userAgent = '', prefetch = false, now = Date.now() } = {}) {
    if (prefetch || BOT_UA_RE.test(String(userAgent))) return false;
    const key = `${slug}|${ip}|${String(userAgent).slice(0, 80)}`;
    const last = clickSeen.get(key) || 0;
    if (now - last < 10 * 60 * 1000) return false;
    clickSeen.set(key, now);
    if (clickSeen.size > 10000) clickSeen.clear();
    return true;
}

function programmeConfig() {
    return {
        ok: true,
        commissionPct: DEFAULT_COMMISSION_PCT,
        discountPct: DEFAULT_DISCOUNT_PCT,
        attributionDays: ATTRIBUTION_DAYS,
        clearanceDays: CLEARANCE_DAYS,
        maxCommissionPct: MAX_COMMISSION_PCT,
        maxDiscountPct: MAX_DISCOUNT_PCT,
        suspensionPolicy: 'No new attribution or commission accrual while suspended; pending audience discount honoured; approved commissions payable after admin review.',
        exclusivityPolicy: 'Affiliate and referral discounts are mutually exclusive on first purchase; first touch wins.',
    };
}

// ── Serialisation helpers ────────────────────────────────────────────────────

/** AFF-15: partner payload carries no referred-user or payment identifiers. */
function publicCommission(c) {
    if (!c) return null;
    return {
        id: String(c._id), reference: `C-${String(c._id).slice(-8).toUpperCase()}`,
        plan: c.plan || 'pro', currency: c.currency || 'USD',
        grossAmountCharged: c.grossAmountCharged, discountPct: c.discountPct, netAmountPaid: c.netAmountPaid,
        commissionPct: c.commissionPct, commissionAmount: c.commissionAmount, status: c.status,
        isFirstPayment: !!c.isFirstPayment,
        clawbackAmount: c.clawbackAmount || 0,
        periodStart: c.periodStart, periodEnd: c.periodEnd, note: c.note || '',
        createdAt: c.createdAt, approvedAt: c.approvedAt, paidAt: c.paidAt, reversedAt: c.reversedAt, reversalReason: c.reversalReason || '',
    };
}
function adminCommission(c) {
    if (!c) return null;
    return {
        ...publicCommission(c),
        affiliateId: String(c.affiliateId), referredUserId: c.referredUserId,
        subscriptionPaymentId: c.subscriptionPaymentId, provider: c.provider || '',
        payoutId: c.payoutId ? String(c.payoutId) : null,
        wasPaid: !!c.wasPaid, clawbackSettledAmount: c.clawbackSettledAmount || 0,
    };
}
function publicPayout(p) {
    if (!p) return null;
    return {
        id: String(p._id), affiliateId: String(p.affiliateId),
        commissionIds: (p.commissionIds || []).map(String),
        totalAmount: p.totalAmount, grossTotalAmount: p.grossTotalAmount ?? p.totalAmount,
        clawbackDeducted: p.clawbackDeducted || 0, clawbackNote: p.clawbackNote || '',
        currency: p.currency || 'USD', payoutMethod: p.payoutMethod,
        payoutReference: p.payoutReference, note: p.note || '', paidAt: p.paidAt, paidBy: p.paidBy || '',
    };
}
function publicAffiliateSummary(a, metrics) {
    return {
        id: String(a._id), name: a.name, email: a.email, status: a.status,
        slug: a.slug || '', requestedSlug: a.requestedSlug || '', couponCode: a.couponCode || '',
        slugAliases: a.slugAliases || [], couponAliases: a.couponAliases || [],
        referralPath: a.slug ? referralPath(a.slug) : '',
        discountPct: a.discountPct, commissionPct: a.commissionPct,
        payoutMethod: a.payoutMethod, socialHandles: a.socialHandles || [], promoPlan: a.promoPlan || '',
        notes: a.notes || '', clicks: a.clicks || 0, lastClickAt: a.lastClickAt || null,
        appliedAt: a.appliedAt, approvedAt: a.approvedAt, approvedBy: a.approvedBy || '',
        rejectedAt: a.rejectedAt || null, rejectedReason: a.rejectedReason || '',
        suspendedAt: a.suspendedAt || null, createdAt: a.createdAt,
        tokenExpiresAt: a.tokenExpiresAt || null, tokenRevokedAt: a.tokenRevokedAt || null,
        metrics: metrics || emptyMetrics(),
    };
}
function emptyMetrics() {
    return {
        clicks: 0, referred: 0, pendingAttributions: 0, conversions: 0, grossConversions: 0,
        refundedConversions: 0, expired: 0,
        netRevenue: 0, pendingCommission: 0, approvedCommission: 0, paidCommission: 0,
        reversedCommission: 0, heldCommission: 0, clawbackOutstanding: 0,
        owed: 0, payableNow: 0, pendingClearance: 0,
        pendingCount: 0, approvedCount: 0, paidCount: 0, reversedCount: 0, heldCount: 0,
        byCurrency: {},
    };
}
function finishMetrics(raw, clicks = 0) {
    const m = { ...emptyMetrics(), ...(raw || {}) };
    for (const k of Object.keys(m)) {
        if (typeof m[k] === 'number') m[k] = round2(m[k]);
    }
    // AFF-22/AFF-05: owed is approved-payable minus clawback (may go
    // negative); pending clearance is reported separately, never as owed.
    m.pendingClearance = round2(m.pendingCommission);
    m.owed = round2(m.approvedCommission - (m.clawbackOutstanding || 0));
    m.payableNow = Math.max(0, m.owed);
    m.grossConversions = (m.conversions || 0) + (m.refundedConversions || 0);
    m.clicks = Number(clicks) || 0;
    return m;
}

async function metricsFor(affiliateIds) {
    const ids = affiliateIds.map((id) => (id instanceof mongoose.Types.ObjectId ? id : new mongoose.Types.ObjectId(String(id))));
    if (!ids.length) return new Map();
    const [attrAgg, commAgg, curAgg] = await Promise.all([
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
                netRevenue: { $sum: { $cond: [{ $nin: ['$status', ['reversed', 'held']] }, '$netAmountPaid', 0] } },
                pendingCommission: { $sum: { $cond: [{ $eq: ['$status', 'pending'] }, '$commissionAmount', 0] } },
                approvedCommission: { $sum: { $cond: [{ $eq: ['$status', 'approved'] }, '$commissionAmount', 0] } },
                paidCommission: { $sum: { $cond: [{ $eq: ['$status', 'paid'] }, '$commissionAmount', 0] } },
                reversedCommission: { $sum: { $cond: [{ $eq: ['$status', 'reversed'] }, '$commissionAmount', 0] } },
                heldCommission: { $sum: { $cond: [{ $eq: ['$status', 'held'] }, '$commissionAmount', 0] } },
                clawbackOutstanding: { $sum: { $subtract: [{ $ifNull: ['$clawbackAmount', 0] }, { $ifNull: ['$clawbackSettledAmount', 0] }] } },
                refundedConversions: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'reversed'] }, { $eq: ['$isFirstPayment', true] }] }, 1, 0] } },
                pendingCount: { $sum: { $cond: [{ $eq: ['$status', 'pending'] }, 1, 0] } },
                approvedCount: { $sum: { $cond: [{ $eq: ['$status', 'approved'] }, 1, 0] } },
                paidCount: { $sum: { $cond: [{ $eq: ['$status', 'paid'] }, 1, 0] } },
                reversedCount: { $sum: { $cond: [{ $eq: ['$status', 'reversed'] }, 1, 0] } },
                heldCount: { $sum: { $cond: [{ $eq: ['$status', 'held'] }, 1, 0] } },
            } },
        ]),
        // AFF-09/AFF-22: money is totalled per currency, never summed across.
        AffiliateCommission.aggregate([
            { $match: { affiliateId: { $in: ids } } },
            { $group: {
                _id: { affiliateId: '$affiliateId', currency: '$currency' },
                netRevenue: { $sum: { $cond: [{ $nin: ['$status', ['reversed', 'held']] }, '$netAmountPaid', 0] } },
                pendingCommission: { $sum: { $cond: [{ $eq: ['$status', 'pending'] }, '$commissionAmount', 0] } },
                approvedCommission: { $sum: { $cond: [{ $eq: ['$status', 'approved'] }, '$commissionAmount', 0] } },
                paidCommission: { $sum: { $cond: [{ $eq: ['$status', 'paid'] }, '$commissionAmount', 0] } },
                clawbackOutstanding: { $sum: { $subtract: [{ $ifNull: ['$clawbackAmount', 0] }, { $ifNull: ['$clawbackSettledAmount', 0] }] } },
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
    for (const row of curAgg) {
        const key = String(row._id.affiliateId);
        const cur = row._id.currency || 'USD';
        const entry = map.get(key) || {};
        entry.byCurrency = entry.byCurrency || {};
        const { _id, ...rest } = row;
        for (const k of Object.keys(rest)) rest[k] = round2(rest[k]);
        rest.owed = round2(rest.approvedCommission - rest.clawbackOutstanding);
        entry.byCurrency[cur] = rest;
        map.set(key, entry);
    }
    return map;
}

// ── Lookup helpers (aliases, AFF-13) ─────────────────────────────────────────

function findAffiliateBySlug(slug, statuses = ['approved']) {
    return Affiliate.findOne({
        status: { $in: statuses },
        $or: [{ slug }, { slugAliases: slug }],
    });
}
function findAffiliateByCoupon(code, statuses = ['approved']) {
    return Affiliate.findOne({
        status: { $in: statuses },
        $or: [{ couponCode: code }, { couponAliases: code }],
    });
}
async function affiliateAccountUser(affiliate) {
    if (!affiliate?.email) return null;
    return User.findOne({ email: String(affiliate.email).toLowerCase() })
        .select('_id email deviceFingerprint lastIp').lean().catch(() => null);
}
function logBlocked(kind, affiliate, reason) {
    // AFF-01: audit blocked self-referral attempts without personal data.
    console.warn(`[affiliates] blocked ${kind}: affiliate=${affiliate?._id || '?'} reason=${reason}`);
}

// ── Public application / validation ──────────────────────────────────────────

async function applyAffiliate(input = {}, context = {}) {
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
    const emailNormalized = normalizeEmailIdentity(email);

    // AFF-14: persistent rate limit (survives restart / multiple instances).
    const ip = cleanText(context.ip || input.ip || '', 64);
    if (ip) {
        const keyHash = sha256(`apply|${ip}|${emailNormalized}`);
        const since = new Date(Date.now() - 60 * 60 * 1000);
        const recent = await AffiliateApplyAttempt.countDocuments({ keyHash, createdAt: { $gte: since } });
        const max = Math.max(1, parseInt(process.env.AFFILIATE_APPLY_MAX, 10) || 5);
        if (recent >= max) return fail(429, 'Too many applications from this address. Try again in an hour.');
        await AffiliateApplyAttempt.create({ keyHash }).catch(() => {});
    }
    // AFF-14: captcha when configured (Turnstile-compatible siteverify).
    if (process.env.AFFILIATE_CAPTCHA_SECRET) {
        const token = cleanText(input.captchaToken || '', 2000);
        if (!token) return fail(400, 'Please complete the captcha.');
        try {
            const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
                method: 'POST',
                headers: { 'content-type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({ secret: process.env.AFFILIATE_CAPTCHA_SECRET, response: token, remoteip: ip }),
            });
            const data = await r.json().catch(() => ({}));
            if (!data.success) return fail(400, 'Captcha verification failed. Try again.');
        } catch {
            return fail(503, 'Captcha verification is unavailable. Try again shortly.');
        }
    }

    const existing = await Affiliate.findOne({
        status: { $in: ['pending', 'approved', 'suspended'] },
        $or: [{ email }, { emailNormalized }],
    }).lean();
    if (existing) return fail(409, 'You already have an affiliate application on file.');
    const rejected = await Affiliate.findOne({ status: 'rejected', $or: [{ email }, { emailNormalized }] })
        .sort({ rejectedAt: -1 }).lean();
    if (rejected?.rejectedAt && Date.now() - new Date(rejected.rejectedAt).getTime() < REAPPLY_COOLDOWN_DAYS * 86400000) {
        return fail(429, `You can reapply ${REAPPLY_COOLDOWN_DAYS} days after a rejection.`);
    }
    const slugTaken = await Affiliate.exists({
        $or: [{ slug }, { slugAliases: slug }, { requestedSlug: slug, status: { $in: ['pending', 'approved'] } }],
    });
    if (slugTaken) return fail(409, 'That link name is already taken. Try another.');

    try {
        const doc = await Affiliate.create({
            name, email, emailNormalized, socialHandles, requestedSlug: slug, promoPlan,
            status: 'pending', discountPct: DEFAULT_DISCOUNT_PCT, commissionPct: DEFAULT_COMMISSION_PCT, payoutMethod: 'bank',
            appliedAt: new Date(),
        });
        return {
            ok: true,
            status: 201,
            application: {
                id: String(doc._id), name: doc.name, status: doc.status, appliedAt: doc.appliedAt,
                // AFF-17: no email is promised — none is sent.
                message: 'Application received! Applications are reviewed manually; check back here or contact support for the outcome.',
            },
        };
    } catch (e) {
        if (e && e.code === 11000) return fail(409, 'That email or link name already has an application on file.');
        throw e;
    }
}

async function checkSlug(raw, excludeId = null) {
    const v = validateSlug(raw);
    if (!v.ok) return { ok: true, valid: false, available: false, slug: normalizeSlug(raw), error: v.error };
    const or = [{ slug: v.slug }, { slugAliases: v.slug }, { requestedSlug: v.slug, status: { $in: ['pending', 'approved'] } }];
    const query = excludeId ? { $or: or, _id: { $ne: excludeId } } : { $or: or };
    const taken = await Affiliate.exists(query);
    return {
        ok: true, valid: !taken, available: !taken, slug: v.slug,
        error: taken ? 'That link name is already taken. Try another.' : '',
        linkPreview: taken ? '' : referralPath(v.slug),
    };
}

/** AFF-13: public checks reveal validity only — no partner name or rate. */
async function getPublicAffiliateBySlug(raw) {
    const slug = normalizeSlug(raw);
    if (!SLUG_RE.test(slug)) return { ok: true, valid: false };
    const a = await findAffiliateBySlug(slug).select('slug').lean();
    if (!a) return { ok: true, valid: false };
    return { ok: true, valid: true, slug: a.slug };
}
async function validateCouponPublic(raw) {
    const code = normalizeCoupon(raw);
    if (!code || code.length > 30) return { ok: true, valid: false, error: 'Enter a valid promo code.' };
    const a = await findAffiliateByCoupon(code).select('couponCode').lean();
    if (!a) return { ok: true, valid: false, error: 'That promo code is not valid.' };
    return { ok: true, valid: true, code };
}

// ── Link tracking + attribution ──────────────────────────────────────────────

async function trackLinkClick(rawSlug, context = {}) {
    const slug = normalizeSlug(rawSlug);
    if (!SLUG_RE.test(slug)) return null;
    const affiliate = await findAffiliateBySlug(slug).select('_id slug discountPct').lean();
    if (!affiliate) return null;
    // AFF-12: crawlers/prefetch/repeat hits never inflate click metrics.
    const count = shouldCountClick({ slug: affiliate.slug, ip: context.ip, userAgent: context.userAgent, prefetch: context.prefetch });
    if (count) {
        await Affiliate.updateOne({ _id: affiliate._id }, { $inc: { clicks: 1 }, $set: { lastClickAt: new Date() } });
    }
    return { id: String(affiliate._id), slug: affiliate.slug, discountPct: affiliate.discountPct, counted: count };
}

/** Attribute a brand-new account to the affiliate slug from the link cookie. */
async function attributeSignupBySlug(user, rawSlug, context = {}) {
    const slug = normalizeSlug(rawSlug);
    if (!slug || !SLUG_RE.test(slug)) return { applied: false, reason: 'no_link' };
    const affiliate = await findAffiliateBySlug(slug).select('_id name email slug discountPct paymentIdentityHashes').lean();
    if (!affiliate) return { applied: false, reason: 'invalid_affiliate' };
    const userId = String(user._id || user);
    const check = selfReferralCheck(affiliate, user, context, await affiliateAccountUser(affiliate));
    if (check.blocked) {
        logBlocked('link attribution', affiliate, check.reason);
        return { applied: false, reason: check.reason };
    }
    const existing = await AffiliateAttribution.findOne({ userId }).lean();
    if (existing) return { applied: false, reason: 'already_attributed' };
    const now = new Date();
    const expiresAt = addDays(now, ATTRIBUTION_DAYS);
    try {
        await AffiliateAttribution.create({
            affiliateId: affiliate._id, userId, source: 'link',
            status: 'pending', attributedAt: now, expiresAt, originalExpiresAt: expiresAt,
            discountPctSnapshot: affiliate.discountPct, attributionDaysSnapshot: ATTRIBUTION_DAYS,
            reviewRequired: check.review, reviewReason: check.review ? check.reason : '',
            signupIpHash: context.ip ? sha256(context.ip) : '',
            deviceFingerprintHash: context.deviceFingerprint ? sha256(context.deviceFingerprint) : '',
        });
    } catch (e) {
        if (e && e.code === 11000) return { applied: false, reason: 'already_attributed' };
        throw e;
    }
    return {
        applied: true, affiliateName: maskName(affiliate.name),
        discountPct: check.review ? 0 : affiliate.discountPct,
        slug: affiliate.slug, source: 'link', reviewRequired: check.review,
    };
}

/**
 * Apply an affiliate coupon code for a signed-in user (AFF-02 first-touch):
 * replacing an existing attribution needs explicit confirmation, is capped
 * at one switch, never extends expiry, and never revives an expired or
 * converted attribution. Updates are atomic conditional writes (AFF-28).
 */
async function applyCoupon({ userId, code, confirmSwitch = false, context = {} }) {
    const clean = normalizeCoupon(code);
    if (!clean || clean.length > 30) return fail(400, 'Enter a valid promo code.');
    const user = await User.findById(userId).select('_id email deviceFingerprint lastIp').lean().catch(() => null);
    if (!user) return fail(404, 'Account not found.');
    const affiliate = await findAffiliateByCoupon(clean);
    if (!affiliate) return fail(404, 'That promo code is not valid.');
    const check = selfReferralCheck(affiliate, user, context, await affiliateAccountUser(affiliate));
    if (check.blocked) {
        logBlocked('coupon', affiliate, check.reason);
        return fail(400, 'You cannot use your own affiliate code.');
    }
    const uid = String(user._id);
    const now = new Date();
    const existing = await AffiliateAttribution.findOne({ userId: uid }).lean();
    if (existing) {
        if (existing.status === 'converted') return fail(409, 'Your first-payment discount has already been used on this account.');
        if (isAttributionExpired(existing, now)) return fail(409, 'Your partner discount window has expired and cannot be revived.');
        const sameAffiliate = String(existing.affiliateId) === String(affiliate._id);
        if (!sameAffiliate) {
            if ((existing.switchCount || 0) >= MAX_ATTRIBUTION_SWITCHES) {
                return fail(409, 'You have already switched partner codes once; the current attribution stands.');
            }
            if (!confirmSwitch) {
                const current = await Affiliate.findById(existing.affiliateId).select('name discountPct').lean();
                return fail(409, 'A different partner discount is already active on your account. Confirm to switch.', {
                    requiresConfirmation: true,
                    current: { affiliateName: current ? maskName(current.name) : 'Scanr partner', discountPct: existing.discountPctSnapshot ?? current?.discountPct ?? 0 },
                    next: { affiliateName: maskName(affiliate.name), discountPct: affiliate.discountPct, code: clean },
                });
            }
        }
        const res = await AffiliateAttribution.updateOne(
            { _id: existing._id, status: 'pending', switchCount: existing.switchCount || 0, affiliateId: existing.affiliateId },
            {
                $set: {
                    affiliateId: affiliate._id, source: 'code', code: clean,
                    discountPctSnapshot: affiliate.discountPct,
                    reviewRequired: check.review, reviewReason: check.review ? check.reason : '',
                    // Expiry deliberately untouched: switches never extend it.
                },
                $inc: { switchCount: sameAffiliate ? 0 : 1 },
            }
        );
        if (!res.matchedCount) return fail(409, 'Your attribution just changed (it may have converted). Reload and try again.');
        return {
            ok: true, code: clean, discountPct: check.review ? 0 : affiliate.discountPct,
            affiliateName: maskName(affiliate.name), source: 'code', expiresAt: existing.expiresAt,
            reviewRequired: check.review,
        };
    }
    const expiresAt = addDays(now, ATTRIBUTION_DAYS);
    try {
        await AffiliateAttribution.create({
            affiliateId: affiliate._id, userId: uid, source: 'code', code: clean,
            status: 'pending', attributedAt: now, expiresAt, originalExpiresAt: expiresAt,
            discountPctSnapshot: affiliate.discountPct, attributionDaysSnapshot: ATTRIBUTION_DAYS,
            reviewRequired: check.review, reviewReason: check.review ? check.reason : '',
            signupIpHash: context.ip ? sha256(context.ip) : '',
            deviceFingerprintHash: context.deviceFingerprint ? sha256(context.deviceFingerprint) : '',
        });
    } catch (e) {
        if (e && e.code === 11000) return fail(409, 'Your attribution just changed. Reload and try again.');
        throw e;
    }
    return {
        ok: true, code: clean, discountPct: check.review ? 0 : affiliate.discountPct,
        affiliateName: maskName(affiliate.name), source: 'code', expiresAt, reviewRequired: check.review,
    };
}

/** AFF-02: user can remove a pending partner code/attribution. */
async function removeCoupon(userId) {
    const res = await AffiliateAttribution.deleteOne({ userId: String(userId), status: 'pending' });
    if (!res.deletedCount) return fail(404, 'No pending partner discount to remove.');
    return { ok: true, removed: true };
}

async function getMyAttribution(userId) {
    const attr = await AffiliateAttribution.findOne({ userId: String(userId) }).lean();
    if (!attr) return { ok: true, attributed: false };
    const now = new Date();
    // AFF-11: expiry is enforced at read time, not only by maintenance.
    const expired = isAttributionExpired(attr, now);
    if (expired && attr.status === 'pending') {
        await AffiliateAttribution.updateOne({ _id: attr._id, status: 'pending' }, { $set: { status: 'expired' } });
    }
    const affiliate = await Affiliate.findById(attr.affiliateId).select('name discountPct couponCode status').lean();
    const status = expired ? 'expired' : attr.status;
    const discountPct = status === 'pending' && !attr.reviewRequired
        ? (attr.discountPctSnapshot ?? affiliate?.discountPct ?? 0)
        : 0;
    return {
        ok: true, attributed: true, status, source: attr.source,
        code: attr.code || '', attributedAt: attr.attributedAt, expiresAt: attr.expiresAt,
        firstPaymentAt: attr.firstPaymentAt || null,
        affiliateName: affiliate ? maskName(affiliate.name) : 'Scanr partner',
        affiliateStatus: affiliate?.status || '',
        reviewRequired: !!attr.reviewRequired,
        // AFF-10: pending discount is honoured even if partner is suspended.
        discountPct,
    };
}

// ── Payments → commissions ───────────────────────────────────────────────────

/**
 * Record a successful payment and accrue commission. All inputs are
 * validated before any mutation (AFF-03/AFF-09); paymentId is required and
 * idempotency is scoped to user+paymentId; conversion/claim are rolled back
 * if commission creation fails.
 */
async function recordPayment(input = {}) {
    const preliminary = validatePaymentInput(input, { defaultDiscountPct: 0 });
    if (!preliminary.ok) return preliminary;
    let user = null;
    if (input.userId) user = await User.findById(String(input.userId)).select('_id email firstName lastName deviceFingerprint lastIp').lean().catch(() => null);
    if (!user && input.email) user = await User.findOne({ email: String(input.email).trim().toLowerCase() }).select('_id email firstName lastName deviceFingerprint lastIp').lean();
    if (!user) return fail(404, 'User not found.');
    const uid = String(user._id);
    const { paymentId } = preliminary;
    const now = new Date();

    const seen = await AffiliateCommission.findOne({ referredUserId: uid, subscriptionPaymentId: paymentId }).lean();
    if (seen) return { ok: true, duplicate: true, attributed: true, firstPayment: false, commission: publicCommission(seen), user: { id: uid, email: maskEmail(user.email) } };
    const otherUsers = await AffiliateCommission.exists({ subscriptionPaymentId: paymentId, referredUserId: { $ne: uid } });
    if (otherUsers) return fail(409, 'That paymentId is already recorded for a different account.');

    const attribution = await AffiliateAttribution.findOne({ userId: uid }).lean();
    if (!attribution) return { ok: true, attributed: false, reason: 'not_attributed', user: { id: uid, email: maskEmail(user.email) } };
    if (isAttributionExpired(attribution, now)) {
        if (attribution.status === 'pending') {
            await AffiliateAttribution.updateOne({ _id: attribution._id, status: 'pending' }, { $set: { status: 'expired' } });
        }
        return { ok: true, attributed: false, reason: 'attribution_expired', user: { id: uid, email: maskEmail(user.email) } };
    }
    const affiliate = await Affiliate.findById(attribution.affiliateId);
    if (!affiliate) return { ok: true, attributed: false, reason: 'affiliate_not_found' };
    if (!['approved', 'suspended'].includes(affiliate.status)) return { ok: true, attributed: false, reason: 'affiliate_inactive' };

    const context = {
        ip: input.ip, deviceFingerprint: input.deviceFingerprint,
        paymentCustomerId: input.paymentCustomerId || input.customerId,
        paymentInstrumentId: input.paymentInstrumentId,
    };
    const selfCheck = selfReferralCheck(affiliate, user, context, await affiliateAccountUser(affiliate));
    if (selfCheck.blocked) {
        logBlocked('payment commission', affiliate, selfCheck.reason);
        return { ok: true, attributed: false, reason: selfCheck.reason, user: { id: uid, email: maskEmail(user.email) } };
    }

    const isFirst = attribution.status === 'pending';
    const snapshotDiscount = attribution.discountPctSnapshot ?? affiliate.discountPct;
    // Full validation with the correct default discount, still pre-mutation.
    const v = validatePaymentInput(input, { defaultDiscountPct: isFirst ? snapshotDiscount : 0 });
    if (!v.ok) return v;

    // AFF-08 first-touch: an earlier unused referral attribution wins even
    // if this hook is called first.
    if (isFirst) {
        const refSignup = await ReferralSignup.findOne({ referredUserId: uid }).select('signedUpAt discountUsed status').lean().catch(() => null);
        if (refSignup && !refSignup.discountUsed && refSignup.status !== 'paid'
            && new Date(refSignup.signedUpAt).getTime() < new Date(attribution.attributedAt).getTime()) {
            return { ok: true, attributed: false, reason: 'already_claimed_by_referral', user: { id: uid, email: maskEmail(user.email) } };
        }
    }
    // AFF-08: referral already claimed this user's first purchase.
    const existingClaim = await getFirstPurchaseClaim(uid);
    if (existingClaim && existingClaim.programme !== 'affiliate') {
        return { ok: true, attributed: false, reason: 'already_claimed_by_referral', user: { id: uid, email: maskEmail(user.email) } };
    }

    const held = affiliate.status === 'suspended' || attribution.reviewRequired || selfCheck.review;
    const commissionPct = Math.max(0, Number(affiliate.commissionPct) || 0);
    const commissionAmount = computeCommission(v.netAmountPaid, commissionPct);
    const periodStart = parseDate(input.periodStart) || now;
    const periodEnd = parseDate(input.periodEnd) || addDays(periodStart, 30);

    let claimedHere = false;
    let convertedHere = false;
    try {
        if (isFirst) {
            const claim = await claimFirstPurchase(uid, 'affiliate', paymentId);
            if (!claim.claimed) {
                return { ok: true, attributed: false, reason: 'already_claimed_by_referral', user: { id: uid, email: maskEmail(user.email) } };
            }
            claimedHere = !claim.alreadyOurs;
            const converted = await AffiliateAttribution.findOneAndUpdate(
                { _id: attribution._id, status: 'pending' },
                { $set: { status: 'converted', firstPaymentAt: now } },
                { new: true }
            );
            if (!converted) {
                if (claimedHere) await releaseFirstPurchaseClaim(uid, 'affiliate', paymentId);
                return { ok: true, attributed: false, reason: 'attribution_not_active', user: { id: uid, email: maskEmail(user.email) } };
            }
            convertedHere = true;
        }
        const commission = await AffiliateCommission.create({
            affiliateId: affiliate._id, referredUserId: uid, subscriptionPaymentId: paymentId,
            plan: v.plan, currency: v.currency, provider: v.provider,
            grossAmountCharged: v.grossAmount, discountPct: v.discountPct, netAmountPaid: v.netAmountPaid,
            commissionPct, commissionAmount, status: held ? 'held' : 'pending',
            isFirstPayment: isFirst, periodStart, periodEnd,
            note: cleanText(input.note || '', 300), payoutId: null,
        });
        return {
            ok: true, attributed: true, firstPayment: isFirst, duplicate: false, held,
            reason: held ? (affiliate.status === 'suspended' ? 'affiliate_suspended_held' : 'under_review_held') : undefined,
            commission: publicCommission(commission),
            user: { id: uid, email: maskEmail(user.email) },
        };
    } catch (e) {
        // AFF-03 compensating rollback: a failed payment changes no state.
        if (convertedHere) {
            await AffiliateAttribution.updateOne(
                { _id: attribution._id, status: 'converted' },
                { $set: { status: 'pending', firstPaymentAt: null } }
            ).catch(() => {});
        }
        if (claimedHere) await releaseFirstPurchaseClaim(uid, 'affiliate', paymentId).catch(() => {});
        if (e && e.code === 11000) {
            const dup = await AffiliateCommission.findOne({ referredUserId: uid, subscriptionPaymentId: paymentId }).lean();
            if (dup) return { ok: true, duplicate: true, attributed: true, firstPayment: false, commission: publicCommission(dup), user: { id: uid, email: maskEmail(user.email) } };
            return fail(409, 'That paymentId is already recorded.');
        }
        throw e;
    }
}

/** Reverse one commission with clawback + discount restoration (AFF-05). */
async function reverseOneCommission(c, reason, now = new Date()) {
    if (c.status === 'reversed') return false;
    const wasPaid = c.status === 'paid' || !!c.payoutId;
    c.wasPaid = wasPaid;
    if (wasPaid) {
        c.clawbackAmount = round2((c.clawbackAmount || 0) + (Number(c.commissionAmount) || 0));
        if (c.payoutId) {
            await AffiliatePayout.updateOne(
                { _id: c.payoutId },
                { $set: { clawbackNote: `Commission ${c._id} reversed after payout; ${formatMoney(c.commissionAmount, c.currency)} clawed back from future payouts.` } }
            ).catch(() => {});
        }
    }
    c.status = 'reversed';
    c.reversedAt = now;
    c.reversalReason = reason;
    await c.save();
    if (c.isFirstPayment) {
        // Restore the user's first-payment discount with a fresh window.
        const expiresAt = addDays(now, ATTRIBUTION_DAYS);
        await AffiliateAttribution.updateOne(
            { userId: c.referredUserId, affiliateId: c.affiliateId, status: 'converted' },
            { $set: { status: 'pending', firstPaymentAt: null, expiresAt, originalExpiresAt: expiresAt, attributedAt: now } }
        ).catch(() => {});
        await releaseFirstPurchaseClaim(c.referredUserId, 'affiliate', c.subscriptionPaymentId).catch(() => {});
    }
    return true;
}

/** Refund / chargeback: reverse commissions tied to a payment id. */
async function recordRefund({ paymentId, reason, userId } = {}) {
    const cleanId = cleanText(paymentId, 120);
    if (!cleanId) return fail(400, 'paymentId is required.');
    const filter = { subscriptionPaymentId: cleanId };
    if (userId) filter.referredUserId = String(userId);
    const list = await AffiliateCommission.find(filter);
    if (!list.length) return { ok: true, reversed: 0, commissions: [] };
    if (!userId && new Set(list.map((c) => c.referredUserId)).size > 1) {
        return fail(409, 'That paymentId matches multiple accounts; include userId to refund.');
    }
    const now = new Date();
    const why = cleanText(reason || 'Refund / chargeback', 300);
    let reversed = 0;
    for (const c of list) {
        // eslint-disable-next-line no-await-in-loop
        if (await reverseOneCommission(c, why, now)) reversed += 1;
    }
    return { ok: true, reversed, commissions: list.map(publicCommission) };
}

// ── Dashboard tokens (AFF-15) ────────────────────────────────────────────────

function hashToken(token) { return sha256(String(token)); }
function issueToken(doc, now = new Date()) {
    const token = crypto.randomBytes(24).toString('base64url');
    doc.token = null; // plaintext never stored
    doc.tokenHash = hashToken(token);
    doc.tokenExpiresAt = addDays(now, TOKEN_TTL_DAYS);
    doc.tokenRevokedAt = null;
    return token;
}
async function rotateDashboardToken(id) {
    if (!OBJECT_ID_RE.test(String(id || ''))) return fail(404, 'Affiliate not found.');
    const doc = await Affiliate.findById(id);
    if (!doc) return fail(404, 'Affiliate not found.');
    const token = issueToken(doc);
    await doc.save();
    return { ok: true, dashboardToken: token, dashboardPath: `/affiliate/${token}`, tokenExpiresAt: doc.tokenExpiresAt };
}
async function revokeDashboardToken(id) {
    if (!OBJECT_ID_RE.test(String(id || ''))) return fail(404, 'Affiliate not found.');
    const res = await Affiliate.updateOne(
        { _id: id },
        { $set: { token: null, tokenHash: '', tokenRevokedAt: new Date() } }
    );
    if (!res.matchedCount) return fail(404, 'Affiliate not found.');
    return { ok: true, revoked: true };
}
async function findAffiliateByToken(rawToken) {
    const token = String(rawToken || '').trim();
    if (token.length < 16 || token.length > 120) return null;
    let doc = await Affiliate.findOne({ tokenHash: hashToken(token) });
    if (!doc) {
        // Legacy plaintext token: accept once, upgrade to hashed + expiry.
        doc = await Affiliate.findOne({ token });
        if (doc) {
            doc.tokenHash = hashToken(token);
            doc.token = null;
            if (!doc.tokenExpiresAt) doc.tokenExpiresAt = addDays(new Date(), TOKEN_TTL_DAYS);
            await doc.save().catch(() => {});
        }
    }
    if (!doc || doc.tokenRevokedAt) return null;
    if (doc.tokenExpiresAt && new Date(doc.tokenExpiresAt).getTime() <= Date.now()) return null;
    return doc;
}
async function rotateDashboardTokenByToken(rawToken) {
    const doc = await findAffiliateByToken(rawToken);
    if (!doc) return fail(404, 'This affiliate dashboard link is not valid.');
    const token = issueToken(doc);
    await doc.save();
    return { ok: true, dashboardToken: token, dashboardPath: `/affiliate/${token}`, tokenExpiresAt: doc.tokenExpiresAt };
}

// ── Admin: approval, edits, list, detail ─────────────────────────────────────

async function uniqueCoupon(slug, discountPct, excludeId) {
    for (let i = 0; i < 20; i += 1) {
        const code = generateCouponCode(slug, discountPct);
        // eslint-disable-next-line no-await-in-loop
        const taken = await Affiliate.exists({
            _id: { $ne: excludeId },
            $or: [{ couponCode: code }, { couponAliases: code }],
        });
        if (!taken) return code;
    }
    throw new Error('Could not allocate a coupon code.');
}

async function approveAffiliate(id, input = {}, admin = {}) {
    if (!OBJECT_ID_RE.test(String(id || ''))) return fail(404, 'Affiliate not found.');
    const doc = await Affiliate.findById(id);
    if (!doc) return fail(404, 'Affiliate not found.');
    if (doc.status !== 'pending') return fail(409, `Only pending applications can be approved (this one is ${doc.status}).`);
    const slugCheck = validateSlug(input.slug || doc.requestedSlug);
    if (!slugCheck.ok) return fail(400, slugCheck.error);
    const slug = slugCheck.slug;
    const taken = await Affiliate.exists({
        _id: { $ne: doc._id },
        $or: [{ slug }, { slugAliases: slug }, { requestedSlug: slug, status: { $in: ['pending', 'approved'] } }],
    });
    if (taken) return fail(409, 'That link name is already taken by another affiliate.');
    const cp = parsePct(input.commissionPct, DEFAULT_COMMISSION_PCT, 1, MAX_COMMISSION_PCT, 'Commission %');
    if (!cp.ok) return fail(400, cp.error);
    const dp = parsePct(input.discountPct, DEFAULT_DISCOUNT_PCT, 0, MAX_DISCOUNT_PCT, 'Discount %');
    if (!dp.ok) return fail(400, dp.error);
    const payoutMethod = String(input.payoutMethod || doc.payoutMethod || 'bank').toLowerCase();
    if (!PAYOUT_METHODS.includes(payoutMethod)) return fail(400, 'Choose a valid payout method.');

    doc.slug = slug;
    doc.requestedSlug = slug;
    doc.couponCode = await uniqueCoupon(slug, dp.value, doc._id);
    const dashboardToken = issueToken(doc);
    doc.discountPct = dp.value;
    doc.commissionPct = cp.value;
    doc.payoutMethod = payoutMethod;
    if (!doc.emailNormalized) doc.emailNormalized = normalizeEmailIdentity(doc.email);
    if (typeof input.payoutDetails === 'string' && input.payoutDetails.trim()) {
        doc.payoutDetails = credentials.encrypt(input.payoutDetails.trim().slice(0, 1000));
    }
    if (typeof input.notes === 'string') doc.notes = input.notes.trim().slice(0, 2000);
    doc.status = 'approved';
    doc.approvedAt = new Date();
    doc.approvedBy = String(admin.id || admin.email || 'admin');
    doc.rejectedAt = null;
    doc.rejectedReason = '';
    doc.suspendedAt = null;
    try {
        await doc.save();
    } catch (e) {
        if (e && e.code === 11000) return fail(409, 'That link name, code or email is already taken.');
        throw e;
    }
    const detail = await getAdminDetail(doc._id);
    // Plaintext token is returned exactly once, here.
    return { ...detail, dashboardToken, dashboardPath: `/affiliate/${dashboardToken}` };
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
        const taken = await Affiliate.exists({
            _id: { $ne: doc._id },
            $or: [{ slug: sc.slug }, { slugAliases: sc.slug }],
        });
        if (taken) return fail(409, 'That link name is already taken by another affiliate.');
        if (sc.slug !== doc.slug) {
            // AFF-13: old slug keeps resolving as an alias.
            update.slugAliases = [...new Set([...(doc.slugAliases || []), doc.slug].filter(Boolean))];
            update.slug = sc.slug;
            update.requestedSlug = sc.slug; // AFF-21: keep in sync
        }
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
        update.payoutDetails = credentials.encrypt(input.payoutDetails.trim().slice(0, 1000));
    }
    if (typeof input.notes === 'string') update.notes = input.notes.trim().slice(0, 2000);
    if (input.status !== undefined) {
        const st = String(input.status);
        if (!['approved', 'suspended'].includes(st)) return fail(400, 'Status can only be set to approved or suspended.');
        update.status = st;
        update.suspendedAt = st === 'suspended' ? new Date() : null;
    }
    if (update.discountPct !== undefined && update.discountPct !== doc.discountPct) {
        const nextSlug = update.slug || doc.slug;
        update.couponAliases = [...new Set([...(doc.couponAliases || []), doc.couponCode].filter(Boolean))];
        update.couponCode = await uniqueCoupon(nextSlug, update.discountPct, doc._id);
    }
    Object.assign(doc, update);
    try {
        await doc.save();
    } catch (e) {
        if (e && e.code === 11000) return fail(409, 'That link name or code is already taken.');
        throw e;
    }
    return getAdminDetail(doc._id);
}

async function listAdmin(opts = {}) {
    const pg = parsePagination(opts, 50);
    const [total, docs, countsAgg] = await Promise.all([
        Affiliate.countDocuments({}),
        Affiliate.find({}).sort({ appliedAt: -1 }).skip(pg.skip).limit(pg.pageSize).lean(),
        Affiliate.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    ]);
    const pending = docs.filter((a) => a.status === 'pending');
    const rejected = docs.filter((a) => a.status === 'rejected');
    const active = docs.filter((a) => ['approved', 'suspended'].includes(a.status));
    const metricMap = await metricsFor(active.map((a) => a._id));
    const decorate = (a) => publicAffiliateSummary(a, finishMetrics(metricMap.get(String(a._id)), a.clicks || 0));
    const counts = { pending: 0, approved: 0, suspended: 0, rejected: 0 };
    for (const row of countsAgg) if (row._id in counts) counts[row._id] = row.n;
    return {
        ok: true,
        pending: pending.map((a) => ({ ...publicAffiliateSummary(a), pending: true })),
        affiliates: active.map(decorate),
        rejected: rejected.map((a) => publicAffiliateSummary(a)),
        counts,
        pagination: pageMeta(pg, total, docs.length),
    };
}

async function getAdminDetail(id, opts = {}) {
    if (!OBJECT_ID_RE.test(String(id || ''))) return fail(404, 'Affiliate not found.');
    const doc = await Affiliate.findById(id).lean();
    if (!doc) return fail(404, 'Affiliate not found.');
    const pg = parsePagination(opts, 50);
    const metricMap = await metricsFor([doc._id]);
    const metrics = finishMetrics(metricMap.get(String(doc._id)), doc.clicks || 0);
    const [attrTotal, commTotal, payoutTotal, attrs, commissions, payouts] = await Promise.all([
        AffiliateAttribution.countDocuments({ affiliateId: doc._id }),
        AffiliateCommission.countDocuments({ affiliateId: doc._id }),
        AffiliatePayout.countDocuments({ affiliateId: doc._id }),
        AffiliateAttribution.find({ affiliateId: doc._id }).sort({ attributedAt: -1 }).skip(pg.skip).limit(pg.pageSize).lean(),
        AffiliateCommission.find({ affiliateId: doc._id }).sort({ createdAt: -1 }).skip(pg.skip).limit(pg.pageSize).lean(),
        AffiliatePayout.find({ affiliateId: doc._id }).sort({ paidAt: -1 }).skip(pg.skip).limit(pg.pageSize).lean(),
    ]);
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
            reviewRequired: !!a.reviewRequired, reviewReason: a.reviewReason || '',
            attributedAt: a.attributedAt, expiresAt: a.expiresAt, firstPaymentAt: a.firstPaymentAt || null,
        };
    });
    const payoutDetailsPlain = doc.payoutDetails ? credentials.decrypt(doc.payoutDetails) : '';
    return {
        ok: true,
        affiliate: {
            ...publicAffiliateSummary(doc, metrics),
            // AFF-15: token and payout details are masked by default.
            token: '',
            tokenMasked: doc.tokenHash ? '••••••••' : '',
            referralLinkPath: doc.slug ? referralPath(doc.slug) : '',
            payoutDetails: opts.revealPayoutDetails ? payoutDetailsPlain
                : (payoutDetailsPlain ? `••••${payoutDetailsPlain.slice(-4)}` : ''),
            payoutDetailsMasked: !opts.revealPayoutDetails,
        },
        metrics,
        attributions,
        commissions: commissions.map(adminCommission),
        payouts: payouts.map(publicPayout),
        pagination: {
            attributions: pageMeta(pg, attrTotal, attributions.length),
            commissions: pageMeta(pg, commTotal, commissions.length),
            payouts: pageMeta(pg, payoutTotal, payouts.length),
        },
    };
}

// ── Admin: commission approval, payouts, reversals ───────────────────────────

async function approveCommissions(affiliateId, input = {}) {
    if (!OBJECT_ID_RE.test(String(affiliateId || ''))) return fail(404, 'Affiliate not found.');
    const exists = await Affiliate.exists({ _id: affiliateId });
    if (!exists) return fail(404, 'Affiliate not found.');
    const asked = Array.isArray(input.ids) && input.ids.length ? [...new Set(input.ids.map(String))] : null;
    if (!asked) {
        const res = await AffiliateCommission.updateMany(
            { affiliateId, status: 'pending' },
            { $set: { status: 'approved', approvedAt: new Date() } }
        );
        return { ok: true, approved: res.modifiedCount || 0, results: [] };
    }
    // AFF-24: per-id outcomes, no silent subset.
    const results = [];
    let approved = 0;
    for (const id of asked) {
        if (!OBJECT_ID_RE.test(id)) { results.push({ id, ok: false, error: 'invalid_id' }); continue; }
        // eslint-disable-next-line no-await-in-loop
        const doc = await AffiliateCommission.findById(id).select('affiliateId status').lean();
        if (!doc || String(doc.affiliateId) !== String(affiliateId)) { results.push({ id, ok: false, error: 'not_found_for_affiliate' }); continue; }
        if (!['pending', 'held'].includes(doc.status)) { results.push({ id, ok: false, error: `status_${doc.status}` }); continue; }
        // eslint-disable-next-line no-await-in-loop
        const res = await AffiliateCommission.updateOne(
            { _id: id, affiliateId, status: doc.status },
            { $set: { status: 'approved', approvedAt: new Date() } }
        );
        if (res.modifiedCount) { approved += 1; results.push({ id, ok: true }); }
        else results.push({ id, ok: false, error: 'changed_concurrently' });
    }
    return { ok: true, approved, results };
}

async function recordPayout(affiliateId, input = {}, admin = {}) {
    if (!OBJECT_ID_RE.test(String(affiliateId || ''))) return fail(404, 'Affiliate not found.');
    const doc = await Affiliate.findById(affiliateId).lean();
    if (!doc) return fail(404, 'Affiliate not found.');
    const reference = cleanText(input.reference ?? input.payoutReference, 120);
    if (reference.length < 2) return fail(400, 'Enter the payout reference / transaction ID.');
    const method = String(input.payoutMethod || doc.payoutMethod || 'bank').toLowerCase();
    if (!PAYOUT_METHODS.includes(method)) return fail(400, 'Choose a valid payout method.');
    if (doc.status === 'suspended' && input.reviewConfirmed !== true) {
        return fail(409, 'This affiliate is suspended. Confirm admin review (reviewConfirmed) before paying approved commissions.');
    }
    // AFF-04 idempotency: same reference returns the original payout.
    const existingPayout = await AffiliatePayout.findOne({ affiliateId: doc._id, payoutReference: reference }).lean();
    if (existingPayout) {
        return { ok: true, duplicate: true, payout: publicPayout(existingPayout), paidCommissions: (existingPayout.commissionIds || []).length, totalAmount: existingPayout.totalAmount };
    }

    const asked = Array.isArray(input.commissionIds) && input.commissionIds.length
        ? [...new Set(input.commissionIds.map(String))] : null; // AFF-24 dedupe
    const filter = { affiliateId: doc._id, status: 'approved', payoutId: null };
    if (asked) {
        if (asked.some((x) => !OBJECT_ID_RE.test(x))) return fail(400, 'Invalid commission id.');
        filter._id = { $in: asked };
    }
    const list = await AffiliateCommission.find(filter).lean();
    if (asked && list.length !== asked.length) {
        const found = new Set(list.map((c) => String(c._id)));
        return fail(409, 'Only approved, unpaid commissions can be paid out.', {
            results: asked.map((id) => ({ id, ok: found.has(id), error: found.has(id) ? '' : 'not_approved_or_not_found' })),
        });
    }
    if (!list.length) return fail(400, 'No approved commissions are ready for payout.');
    const currencies = [...new Set(list.map((c) => c.currency || 'USD'))];
    if (currencies.length > 1) return fail(400, 'Pay out one currency at a time; selected commissions span multiple currencies.');
    const currency = currencies[0];
    const grossTotal = round2(list.reduce((s, c) => s + (Number(c.commissionAmount) || 0), 0));
    if (!(grossTotal > 0)) return fail(400, 'Nothing to pay out.');

    // AFF-05: deduct outstanding clawback in this currency.
    const clawbacks = await AffiliateCommission.find({
        affiliateId: doc._id, currency, clawbackAmount: { $gt: 0 },
    }).select('clawbackAmount clawbackSettledAmount').lean();
    const clawbackOutstanding = round2(clawbacks.reduce(
        (s, c) => s + Math.max(0, (c.clawbackAmount || 0) - (c.clawbackSettledAmount || 0)), 0
    ));
    const clawbackDeducted = Math.min(clawbackOutstanding, grossTotal);
    const totalAmount = round2(grossTotal - clawbackDeducted);
    if (!(totalAmount > 0)) {
        return fail(409, `Payout blocked: clawback balance ${formatMoney(clawbackOutstanding, currency)} covers the approved total.`);
    }

    // AFF-04 atomic claim: flip approved+unpaid → paid under a fresh payout
    // id; a concurrent request claims 0/fewer and aborts with 409.
    const payoutId = new mongoose.Types.ObjectId();
    const now = new Date();
    const ids = list.map((c) => c._id);
    const claim = await AffiliateCommission.updateMany(
        { _id: { $in: ids }, affiliateId: doc._id, status: 'approved', payoutId: null },
        { $set: { status: 'paid', paidAt: now, payoutId } }
    );
    if ((claim.modifiedCount || 0) !== ids.length) {
        await AffiliateCommission.updateMany(
            { _id: { $in: ids }, payoutId },
            { $set: { status: 'approved', paidAt: null, payoutId: null } }
        ).catch(() => {});
        return fail(409, 'Some commissions were just paid by another payout. Reload and retry.');
    }
    let payout;
    try {
        payout = await AffiliatePayout.create({
            _id: payoutId,
            affiliateId: doc._id, commissionIds: ids, totalAmount, grossTotalAmount: grossTotal,
            clawbackDeducted, currency, payoutMethod: method, payoutReference: reference,
            note: cleanText(input.note || '', 300),
            paidAt: now, paidBy: String(admin.id || admin.email || 'admin'),
        });
    } catch (e) {
        await AffiliateCommission.updateMany(
            { _id: { $in: ids }, payoutId },
            { $set: { status: 'approved', paidAt: null, payoutId: null } }
        ).catch(() => {});
        if (e && e.code === 11000) {
            const dup = await AffiliatePayout.findOne({ affiliateId: doc._id, payoutReference: reference }).lean();
            if (dup) return { ok: true, duplicate: true, payout: publicPayout(dup), paidCommissions: (dup.commissionIds || []).length, totalAmount: dup.totalAmount };
            return fail(409, 'That payout reference is already used.');
        }
        throw e;
    }
    // Settle clawback ledger entries up to the deducted amount.
    let remaining = clawbackDeducted;
    for (const c of clawbacks) {
        if (remaining <= 0) break;
        const open = Math.max(0, (c.clawbackAmount || 0) - (c.clawbackSettledAmount || 0));
        const settle = Math.min(open, remaining);
        if (settle > 0) {
            // eslint-disable-next-line no-await-in-loop
            await AffiliateCommission.updateOne({ _id: c._id }, { $inc: { clawbackSettledAmount: settle } }).catch(() => {});
            remaining = round2(remaining - settle);
        }
    }
    return { ok: true, payout: publicPayout(payout), paidCommissions: claim.modifiedCount, totalAmount, grossTotalAmount: grossTotal, clawbackDeducted };
}

async function reverseCommission(commissionId, input = {}) {
    if (!OBJECT_ID_RE.test(String(commissionId || ''))) return fail(404, 'Commission not found.');
    const doc = await AffiliateCommission.findById(commissionId);
    if (!doc) return fail(404, 'Commission not found.');
    if (doc.status === 'reversed') return { ok: true, already: true, commission: adminCommission(doc) };
    await reverseOneCommission(doc, cleanText(input.reason || 'Reversed by admin', 300));
    return { ok: true, commission: adminCommission(doc) };
}

// ── Affiliate-facing read-only dashboard (token) ─────────────────────────────

async function getDashboardByToken(rawToken, opts = {}) {
    const doc = await findAffiliateByToken(rawToken);
    if (!doc) return fail(404, 'This affiliate dashboard link is not valid or has expired.');
    if (!['approved', 'suspended'].includes(doc.status)) return fail(403, 'This affiliate account is not active yet.');
    await Affiliate.updateOne({ _id: doc._id }, { $set: { dashboardLastAccessAt: new Date() } }).catch(() => {});
    const pg = parsePagination(opts, 50);
    const metricMap = await metricsFor([doc._id]);
    const metrics = finishMetrics(metricMap.get(String(doc._id)), doc.clicks || 0);
    const [attrTotal, commTotal, payoutTotal, attrs, commissions, payouts] = await Promise.all([
        AffiliateAttribution.countDocuments({ affiliateId: doc._id }),
        AffiliateCommission.countDocuments({ affiliateId: doc._id }),
        AffiliatePayout.countDocuments({ affiliateId: doc._id }),
        AffiliateAttribution.find({ affiliateId: doc._id }).sort({ attributedAt: -1 }).skip(pg.skip).limit(pg.pageSize).lean(),
        AffiliateCommission.find({ affiliateId: doc._id }).sort({ createdAt: -1 }).skip(pg.skip).limit(pg.pageSize).lean(),
        AffiliatePayout.find({ affiliateId: doc._id }).sort({ paidAt: -1 }).skip(pg.skip).limit(pg.pageSize).lean(),
    ]);
    const userIds = attrs.map((a) => a.userId).filter((u) => OBJECT_ID_RE.test(String(u)));
    const users = userIds.length ? await User.find({ _id: { $in: userIds } }).select('firstName lastName email').lean() : [];
    const userMap = new Map(users.map((u) => [String(u._id), u]));
    const attributions = attrs.map((a) => {
        const u = userMap.get(String(a.userId));
        const name = u ? `${u.firstName || ''} ${u.lastName || ''}`.trim() : '';
        return {
            name: name ? maskName(name) : 'Scanr user',
            email: u?.email ? maskEmail(u.email) : '',
            source: a.source, status: isAttributionExpired(a) ? 'expired' : a.status,
            attributedAt: a.attributedAt, firstPaymentAt: a.firstPaymentAt || null,
        };
    });
    return {
        ok: true,
        affiliate: {
            name: doc.name, status: doc.status, slug: doc.slug, couponCode: doc.couponCode,
            referralPath: referralPath(doc.slug), discountPct: doc.discountPct, commissionPct: doc.commissionPct,
            payoutMethod: doc.payoutMethod, clicks: doc.clicks || 0, appliedAt: doc.appliedAt, approvedAt: doc.approvedAt,
            tokenExpiresAt: doc.tokenExpiresAt || null,
            suspended: doc.status === 'suspended',
        },
        metrics,
        attributions,
        commissions: commissions.map(publicCommission),
        payouts: payouts.map(publicPayout),
        pagination: {
            attributions: pageMeta(pg, attrTotal, attributions.length),
            commissions: pageMeta(pg, commTotal, commissions.length),
            payouts: pageMeta(pg, payoutTotal, payouts.length),
        },
        terms: { attributionDays: ATTRIBUTION_DAYS, clearanceDays: CLEARANCE_DAYS },
    };
}

// ── Scheduled maintenance ────────────────────────────────────────────────────

/**
 * Approve aged pending commissions and expire stale pending attributions.
 * AFF-26: both writes are atomic conditional updateMany calls, so running
 * this hourly in every instance is idempotent (no double-approve); a leader
 * lock is unnecessary. Held commissions are never auto-approved.
 */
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
    MAX_COMMISSION_PCT, MAX_DISCOUNT_PCT, MAX_ATTRIBUTION_SWITCHES, TOKEN_TTL_DAYS,
    SUPPORTED_CURRENCIES, PAYOUT_METHODS, PLATFORMS, RESERVED_SLUGS, SLUG_RE,
    normalizeSlug, validateSlug, normalizeCoupon, couponForSlug, generateCouponCode, referralPath,
    maskName, maskEmail, normalizeEmailIdentity, selfReferralCheck, isAttributionExpired,
    computeNetAmount, computeCommission, parsePct, cleanSocials, cookieValue,
    attributionCookie, clearAttributionCookie, parsePagination, formatMoney, quotePrice,
    validatePaymentInput, verifyWebhookSignature, shouldCountClick, programmeConfig,
    publicCommission, adminCommission, finishMetrics, emptyMetrics,
    applyAffiliate, checkSlug, getPublicAffiliateBySlug, validateCouponPublic,
    trackLinkClick, attributeSignupBySlug, applyCoupon, removeCoupon, getMyAttribution,
    recordPayment, recordRefund,
    approveAffiliate, rejectAffiliate, updateAffiliate, listAdmin, getAdminDetail,
    approveCommissions, recordPayout, reverseCommission,
    getDashboardByToken, rotateDashboardToken, revokeDashboardToken, rotateDashboardTokenByToken,
    runMaintenance,
};
