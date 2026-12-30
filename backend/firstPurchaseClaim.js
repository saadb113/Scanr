'use strict';

// AFF-08: affiliate and referral programmes are mutually exclusive for a
// user's first purchase — first touch (first hook to claim) wins. Both
// recordPayment (affiliates) and recordPurchase (referrals) must atomically
// claim this single record before granting any discount/reward/commission,
// so one payment can never grant double discount/reward. The unified
// idempotency key is the payment/order id stored on the claim.
const { FirstPurchaseClaim } = require('./models');

async function claimFirstPurchase(userId, programme, paymentId = '') {
    const uid = String(userId);
    try {
        const doc = await FirstPurchaseClaim.create({ userId: uid, programme, paymentId: String(paymentId || '') });
        return { claimed: true, programme, paymentId: doc.paymentId, alreadyOurs: false };
    } catch (e) {
        if (!e || e.code !== 11000) throw e;
        const existing = await FirstPurchaseClaim.findOne({ userId: uid }).lean();
        if (!existing) throw e;
        return {
            claimed: existing.programme === programme,
            programme: existing.programme,
            paymentId: existing.paymentId || '',
            alreadyOurs: existing.programme === programme,
        };
    }
}

async function getFirstPurchaseClaim(userId) {
    return FirstPurchaseClaim.findOne({ userId: String(userId) }).lean();
}

/** Release only our own claim (refund of first payment / failed payment). */
async function releaseFirstPurchaseClaim(userId, programme, paymentId = '') {
    const filter = { userId: String(userId), programme };
    if (paymentId) filter.paymentId = String(paymentId);
    const res = await FirstPurchaseClaim.deleteOne(filter);
    return (res.deletedCount || 0) > 0;
}

module.exports = { claimFirstPurchase, getFirstPurchaseClaim, releaseFirstPurchaseClaim };
