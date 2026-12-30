'use strict';

/**
 * Scanr user referral (affiliate) programme.
 *
 * Rules
 *  - Every user can create one referral link (/register?ref=CODE).
 *  - A brand-new account that signs up with that link is attributed once and
 *    gets 20% off its first paid purchase on any plan.
 *  - Annual cap: at most 12 referred sign-ups per referrer per calendar year
 *    (counted in PKT). Once 12 people have signed up through a link in a year,
 *    further sign-ups through it are not attributed (no 20% discount, no
 *    reward) until the cap resets on 1 January.
 *  - When that referred user buys a paid plan, the referrer earns 1 month free
 *    on a paid plan (ReferralReward, status "earned").
 *
 * Paid plans are not built yet: `recordPurchase()` is the single hook the
 * future payment verification route calls, and `applyReward()` is the hook the
 * paid-plan system calls when it grants a reward. Until then an admin-only
 * route can record a purchase / apply a reward for testing.
 */

const crypto = require('crypto');
const { Referral, ReferralSignup, ReferralReward, AffiliateAttribution, User } = require('./models');
const { claimFirstPurchase, getFirstPurchaseClaim, releaseFirstPurchaseClaim } = require('./firstPurchaseClaim');

const DISCOUNT_PCT = 20;          // referred user: % off first paid purchase
const REWARD_MONTHS = 1;          // referrer: free paid-plan months per paid referral
const REWARD_TITLE = '1 month free paid plan';
const REWARD_TYPE = 'free_month';
// Annual cap per referrer: at most 12 people can sign up through one link (and
// qualify for the discount / earn the referrer a reward) in a calendar year.
const MAX_REFERRALS_PER_YEAR = 12;
const REFERRAL_TZ_OFFSET_MS = 5 * 60 * 60 * 1000; // calendar year counted in PKT (UTC+5)

// No 0/O/1/I to keep codes easy to read out loud.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;
const CODE_RE = /^[A-Z0-9]{8}$/;
const ORDER_ID_MAX = 120;
const PLAN_MAX = 40;

function normalizeCode(raw) {
    return String(raw ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function generateCode() {
    let out = '';
    for (let i = 0; i < CODE_LENGTH; i++) out += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
    return out;
}

function linkPath(code) {
    return `/register?ref=${encodeURIComponent(normalizeCode(code))}`;
}

function round2(n) { return Math.round((Number(n) + Number.EPSILON) * 100) / 100; }

/** Calendar year of a moment in Pakistan time (the programme's reset boundary). */
function referralYear(date = new Date()) {
    return new Date(date.getTime() + REFERRAL_TZ_OFFSET_MS).getUTCFullYear();
}

/** UTC instants bounding a referral year (1 Jan 00:00 PKT to next 1 Jan 00:00 PKT). */
function yearBounds(year) {
    return {
        start: new Date(Date.UTC(year, 0, 1) - REFERRAL_TZ_OFFSET_MS),
        end: new Date(Date.UTC(year + 1, 0, 1) - REFERRAL_TZ_OFFSET_MS),
    };
}

/**
 * How many attributed referrals the user has left this calendar year.
 * Counts every ReferralSignup created through their link in the current year
 * (signed up within the cap) — paid or not.
 */
async function getAnnualQuota(userId, now = new Date()) {
    const year = referralYear(now);
    const { start, end } = yearBounds(year);
    const used = await ReferralSignup.countDocuments({
        referrerUserId: String(userId),
        signedUpAt: { $gte: start, $lt: end },
    });
    return {
        year,
        used,
        max: MAX_REFERRALS_PER_YEAR,
        remaining: Math.max(0, MAX_REFERRALS_PER_YEAR - used),
        resetsAt: end,
    };
}

/** "Saad B." — enough for the referred signup screen without exposing a full name. */
function publicName(user) {
    const first = String(user?.firstName || '').trim();
    const last = String(user?.lastName || '').trim();
    if (!first) return 'A Scanr user';
    return `${first}${last ? ` ${last[0].toUpperCase()}.` : ''}`;
}

/** "s***@example.com" — what a referrer sees for the people they invited. */
function maskEmail(email) {
    const s = String(email || '').trim();
    const at = s.indexOf('@');
    if (at <= 0) return '';
    const local = s.slice(0, at);
    const domain = s.slice(at + 1);
    return `${local.slice(0, 1)}${'*'.repeat(Math.min(5, Math.max(2, local.length - 1)))}@${domain}`;
}

function publicReferral(ref) {
    if (!ref) return null;
    return {
        code: ref.code,
        linkPath: linkPath(ref.code),
        clicks: ref.clicks || 0,
        signups: ref.signups || 0,
        paidConversions: ref.paidConversions || 0,
        rewardsEarned: ref.rewardsEarned || 0,
        createdAt: ref.createdAt,
    };
}

/** The caller's referral link; creates the code on first call (idempotent). */
async function getOrCreateReferral(userId) {
    const uid = String(userId);
    const existing = await Referral.findOne({ userId: uid });
    if (existing) return existing;
    for (let attempt = 0; attempt < 10; attempt++) {
        try {
            return await Referral.create({ userId: uid, code: generateCode() });
        } catch (e) {
            // Duplicate code (or a racing first call for the same user): retry,
            // and prefer the existing row for this user if one appeared.
            if (e && e.code === 11000) {
                const raced = await Referral.findOne({ userId: uid });
                if (raced) return raced;
                continue;
            }
            throw e;
        }
    }
    throw new Error('Could not allocate a referral code. Try again.');
}

async function findReferralByCode(rawCode) {
    const code = normalizeCode(rawCode);
    if (!CODE_RE.test(code)) return null;
    return Referral.findOne({ code });
}

/** Public check used by the register page. Never exposes full name or email. */
async function validateCode(rawCode) {
    const ref = await findReferralByCode(rawCode);
    if (!ref) return { valid: false, reason: 'invalid_code', code: normalizeCode(rawCode) };
    const owner = await User.findById(ref.userId).select('firstName lastName').lean();
    if (!owner) return { valid: false, reason: 'invalid_code', code: ref.code };
    const quota = await getAnnualQuota(ref.userId);
    if (quota.remaining <= 0) {
        return {
            valid: false,
            reason: 'annual_limit_reached',
            code: ref.code,
            message: `This referral link has reached its annual limit of ${MAX_REFERRALS_PER_YEAR} referrals for ${quota.year}.`,
        };
    }
    return { valid: true, code: ref.code, referrerName: publicName(owner), discountPct: DISCOUNT_PCT };
}

/** A click on a shared link (deduped client-side per browser session). */
async function trackClick(rawCode) {
    const ref = await findReferralByCode(rawCode);
    if (!ref) return { tracked: false };
    await Referral.updateOne({ _id: ref._id }, { $inc: { clicks: 1 } });
    return { tracked: true, code: ref.code };
}

/**
 * Attach a new account to the referral code it signed up with.
 * Never throws for a bad code; returns { applied: false, reason } instead.
 */
async function attributeSignup(newUser, rawCode) {
    const code = normalizeCode(rawCode);
    if (!code) return { applied: false, reason: 'no_code' };
    const ref = await findReferralByCode(code);
    if (!ref) return { applied: false, reason: 'invalid_code' };
    const uid = String(newUser._id);
    if (String(ref.userId) === uid) return { applied: false, reason: 'self_referral' };
    const referrer = await User.findById(ref.userId).select('firstName lastName email').lean();
    if (!referrer) return { applied: false, reason: 'invalid_code' };
    if (String(referrer.email || '').toLowerCase() === String(newUser.email || '').toLowerCase()) {
        return { applied: false, reason: 'self_referral' };
    }
    // Annual cap: only the first 12 referrals in a calendar year are attributed
    // (get the 20% discount and count toward the referrer's rewards). Further
    // sign-ups through the link still create a normal account, without referral.
    const quota = await getAnnualQuota(ref.userId);
    if (quota.remaining <= 0) return { applied: false, reason: 'annual_limit_reached' };
    try {
        await ReferralSignup.create({
            referralId: ref._id,
            referrerUserId: String(ref.userId),
            referredUserId: uid,
            code: ref.code,
            discountPct: DISCOUNT_PCT,
            status: 'signed_up',
        });
    } catch (e) {
        if (e && e.code === 11000) return { applied: false, reason: 'already_attributed' };
        throw e;
    }
    await Promise.all([
        Referral.updateOne({ _id: ref._id }, { $inc: { signups: 1 } }),
        User.updateOne({ _id: newUser._id }, { $set: { referredBy: String(ref.userId) } }),
    ]);
    return { applied: true, code: ref.code, referrerName: publicName(referrer), discountPct: DISCOUNT_PCT };
}

/** The welcome discount as seen by the referred user (for pricing / checkout). */
async function getDiscountForUser(userId) {
    const signup = await ReferralSignup.findOne({ referredUserId: String(userId) }).lean();
    if (!signup) return { eligible: false, pct: 0, used: false, referrerName: '' };
    const claim = await getFirstPurchaseClaim(String(userId)).catch(() => null);
    if (claim && claim.programme !== 'referral') {
        return { eligible: false, pct: 0, used: true, referrerName: '', reason: 'already_claimed_by_affiliate' };
    }
    const owner = await User.findById(signup.referrerUserId).select('firstName lastName').lean();
    return {
        eligible: !signup.discountUsed,
        pct: signup.discountPct || DISCOUNT_PCT,
        used: !!signup.discountUsed,
        referrerName: publicName(owner),
        referredAt: signup.signedUpAt,
    };
}

/**
 * Record that a user bought a paid plan. Called by the payment verification
 * route once payments exist (today: the admin-only POST /api/admin/referrals/purchase).
 *
 * - First purchase of a referred user: applies their welcome discount
 *   (`amount` is the plan list price; discounted results are returned), marks the
 *   referral as converted and earns the referrer their free month.
 * - Repeat purchases: recorded as already converted — no second discount and no
 *   second reward.
 * - Users who were not referred: nothing to do (`converted: false`).
 */
async function recordPurchase({ userId, email, plan, amount, currency = 'USD', orderId = '', paymentId = '' }) {
    const cleanPlan = String(plan ?? '').trim().toLowerCase();
    if (!cleanPlan || cleanPlan.length > PLAN_MAX) return { ok: false, error: 'Enter a plan name.' };
    const original = round2(amount);
    if (!Number.isFinite(original) || original <= 0) return { ok: false, error: 'Enter a valid amount above zero.' };
    const cleanCurrency = String(currency || 'USD').trim().toUpperCase().slice(0, 3) || 'USD';
    // AFF-08: unified idempotency key with the affiliate hook (paymentId).
    const cleanOrder = String(orderId || paymentId || '').trim().slice(0, ORDER_ID_MAX) || `manual_${crypto.randomUUID()}`;

    let user = null;
    if (userId) user = await User.findById(userId).select('_id email firstName lastName').lean().catch(() => null);
    if (!user && email) user = await User.findOne({ email: String(email).trim().toLowerCase() }).select('_id email firstName lastName').lean();
    if (!user) return { ok: false, status: 404, error: 'User not found.' };

    const uid = String(user._id);
    const signup = await ReferralSignup.findOne({ referredUserId: uid });
    if (!signup) return { ok: true, converted: false, reason: 'not_referred', user: { id: uid, email: maskEmail(user.email) } };
    if (signup.status === 'paid' || signup.discountUsed) {
        return {
            ok: true, converted: false, reason: 'already_converted', alreadyConverted: true,
            signupId: String(signup._id), convertedAt: signup.convertedAt,
        };
    }

    // AFF-08 first-touch: an earlier pending affiliate attribution wins.
    const affAttr = await AffiliateAttribution.findOne({ userId: uid }).select('attributedAt status').lean().catch(() => null);
    if (affAttr && affAttr.status === 'pending'
        && new Date(affAttr.attributedAt).getTime() < new Date(signup.signedUpAt).getTime()) {
        return { ok: true, converted: false, reason: 'already_claimed_by_affiliate', alreadyConverted: true, signupId: String(signup._id) };
    }
    // AFF-08: affiliate programme may already have claimed this first purchase.
    const existingClaim = await getFirstPurchaseClaim(uid);
    if (existingClaim && existingClaim.programme !== 'referral') {
        return { ok: true, converted: false, reason: 'already_claimed_by_affiliate', alreadyConverted: true, signupId: String(signup._id) };
    }
    const pct = Number(signup.discountPct) || DISCOUNT_PCT;
    const discountAmount = round2(original * pct / 100);
    const chargedAmount = round2(original - discountAmount);
    const now = new Date();

    const claim = await claimFirstPurchase(uid, 'referral', cleanOrder);
    if (!claim.claimed) {
        return { ok: true, converted: false, reason: 'already_claimed_by_affiliate', alreadyConverted: true, signupId: String(signup._id) };
    }
    // Atomic claim: only one concurrent purchase can flip signed_up -> paid.
    const claimed = await ReferralSignup.findOneAndUpdate(
        { _id: signup._id, status: 'signed_up', discountUsed: false },
        {
            $set: {
                status: 'paid',
                discountUsed: true,
                convertedAt: now,
                firstPurchase: {
                    plan: cleanPlan,
                    originalAmount: original,
                    discountAmount,
                    chargedAmount,
                    currency: cleanCurrency,
                    orderId: cleanOrder,
                    purchasedAt: now,
                },
            },
        },
        { new: true }
    );
    if (!claimed) {
        if (!claim.alreadyOurs) await releaseFirstPurchaseClaim(uid, 'referral', cleanOrder).catch(() => {});
        return { ok: true, converted: false, reason: 'already_converted', alreadyConverted: true };
    }

    // Earn the referrer's reward (one per referred signup; signupId is unique).
    let reward = null;
    try {
        reward = await ReferralReward.create({
            userId: signup.referrerUserId,
            signupId: claimed._id,
            referredUserId: uid,
            type: REWARD_TYPE,
            title: REWARD_TITLE,
            months: REWARD_MONTHS,
            status: 'earned',
            orderId: cleanOrder,
            earnedAt: now,
            note: `Earned when ${maskEmail(user.email)} bought the ${cleanPlan} plan.`,
        });
    } catch (e) {
        if (e && e.code === 11000) reward = await ReferralReward.findOne({ signupId: claimed._id });
        else {
            // Roll back conversion + claim so a retry can succeed cleanly.
            await ReferralSignup.updateOne({ _id: claimed._id }, { $set: { status: 'signed_up', discountUsed: false, convertedAt: null } }).catch(() => {});
            if (!claim.alreadyOurs) await releaseFirstPurchaseClaim(uid, 'referral', cleanOrder).catch(() => {});
            throw e;
        }
    }
    await Promise.all([
        ReferralSignup.updateOne({ _id: claimed._id }, { $set: { rewardId: reward?._id || null } }),
        Referral.updateOne({ _id: claimed.referralId }, { $inc: { paidConversions: 1, rewardsEarned: 1 } }),
    ]);

    return {
        ok: true,
        converted: true,
        signupId: String(claimed._id),
        referrerUserId: signup.referrerUserId,
        discount: { pct, originalAmount: original, discountAmount, chargedAmount, currency: cleanCurrency },
        purchase: { plan: cleanPlan, orderId: cleanOrder, purchasedAt: now },
        reward: reward ? publicReward(reward) : null,
    };
}

function publicReward(r) {
    if (!r) return null;
    return {
        id: String(r._id),
        type: r.type,
        title: r.title,
        months: r.months,
        status: r.status,
        earnedAt: r.earnedAt,
        appliedAt: r.appliedAt || null,
        appliedPlan: r.appliedPlan || '',
        orderId: r.orderId || '',
        referredUserId: String(r.referredUserId || ''),
    };
}

/**
 * Paid-plan hook: mark an earned reward as applied (the free month was granted)
 * or void. Idempotent for repeat calls with the same state.
 */
async function applyReward(rewardId, { plan = '' } = {}) {
    let reward;
    try { reward = await ReferralReward.findById(rewardId); } catch { return { ok: false, status: 404, error: 'Reward not found.' }; }
    if (!reward) return { ok: false, status: 404, error: 'Reward not found.' };
    if (reward.status === 'applied') return { ok: true, alreadyApplied: true, reward: publicReward(reward) };
    if (reward.status === 'void') return { ok: false, status: 400, error: 'This reward was voided.' };
    reward.status = 'applied';
    reward.appliedAt = new Date();
    reward.appliedPlan = String(plan || '').trim().slice(0, PLAN_MAX);
    await reward.save();
    return { ok: true, alreadyApplied: false, reward: publicReward(reward) };
}

async function voidReward(rewardId, { note = '' } = {}) {
    let reward;
    try { reward = await ReferralReward.findById(rewardId); } catch { return { ok: false, status: 404, error: 'Reward not found.' }; }
    if (!reward) return { ok: false, status: 404, error: 'Reward not found.' };
    if (reward.status === 'applied') return { ok: false, status: 400, error: 'Applied rewards cannot be voided.' };
    reward.status = 'void';
    reward.note = String(note || reward.note || '').slice(0, 300);
    await reward.save();
    return { ok: true, reward: publicReward(reward) };
}

/** Everything the Referrals page needs for one user. */
async function getSummary(userId) {
    const uid = String(userId);
    const [ref, signups, rewards, discount, quota] = await Promise.all([
        Referral.findOne({ userId: uid }).lean(),
        ReferralSignup.find({ referrerUserId: uid }).sort({ signedUpAt: -1 }).limit(200).lean(),
        ReferralReward.find({ userId: uid }).sort({ earnedAt: -1 }).limit(200).lean(),
        getDiscountForUser(uid),
        getAnnualQuota(uid),
    ]);

    const referredIds = signups.map((s) => s.referredUserId);
    const people = referredIds.length ? await User.find({ _id: { $in: referredIds } }).select('firstName lastName email').lean() : [];
    const personById = new Map(people.map((p) => [String(p._id), p]));
    const rewardBySignup = new Map(rewards.filter((r) => r.signupId).map((r) => [String(r.signupId), r]));

    const referrals = signups.map((s) => {
        const person = personById.get(String(s.referredUserId));
        const reward = rewardBySignup.get(String(s._id));
        return {
            id: String(s._id),
            name: person ? publicName(person) : 'Scanr user',
            email: person ? maskEmail(person.email) : '',
            status: s.status,
            discountPct: s.discountPct || DISCOUNT_PCT,
            discountUsed: !!s.discountUsed,
            signedUpAt: s.signedUpAt,
            plan: s.firstPurchase?.plan || '',
            paidAt: s.convertedAt || null,
            reward: reward ? { status: reward.status, months: reward.months, title: reward.title } : null,
        };
    });

    const rewardList = rewards.map((r) => {
        const s = signups.find((x) => String(x._id) === String(r.signupId));
        const person = s ? personById.get(String(s.referredUserId)) : null;
        return {
            ...publicReward(r),
            referredName: person ? publicName(person) : 'Scanr user',
        };
    });

    const earned = rewardList.filter((r) => r.status === 'earned');
    const applied = rewardList.filter((r) => r.status === 'applied');
    const stats = {
        clicks: ref?.clicks || 0,
        signups: referrals.length,
        paidConversions: referrals.filter((r) => r.status === 'paid').length,
        rewardsEarned: earned.length + applied.length,
        rewardsApplied: applied.length,
        freeMonthsEarned: [...earned, ...applied].reduce((sum, r) => sum + (Number(r.months) || 0), 0),
        freeMonthsPending: earned.reduce((sum, r) => sum + (Number(r.months) || 0), 0),
    };

    return {
        ok: true,
        code: ref?.code || null,
        linkPath: ref ? linkPath(ref.code) : null,
        stats,
        quota,
        referrals,
        rewards: rewardList,
        discount,
        program: {
            discountPct: DISCOUNT_PCT,
            rewardMonths: REWARD_MONTHS,
            rewardTitle: REWARD_TITLE,
            maxReferralsPerYear: MAX_REFERRALS_PER_YEAR,
            payoutLive: false,
        },
    };
}

module.exports = {
    DISCOUNT_PCT,
    REWARD_MONTHS,
    REWARD_TITLE,
    MAX_REFERRALS_PER_YEAR,
    REFERRAL_TZ_OFFSET_MS,
    CODE_RE,
    referralYear,
    yearBounds,
    getAnnualQuota,
    normalizeCode,
    generateCode,
    linkPath,
    publicName,
    maskEmail,
    publicReferral,
    getOrCreateReferral,
    findReferralByCode,
    validateCode,
    trackClick,
    attributeSignup,
    getDiscountForUser,
    recordPurchase,
    applyReward,
    voidReward,
    getSummary,
};
