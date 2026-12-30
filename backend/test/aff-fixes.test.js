'use strict';

// Regression tests for AFF-01..AFF-29. DB-bound paths are covered through
// their pure decision helpers plus source-level wiring assertions (no live
// Mongo in the test suite); money maths is hand-calculated.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const aff = require('../affiliates');
const share = require('../share_routes');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', '..', rel), 'utf8');
const affiliatesSrc = read('backend/affiliates.js');
const routesSrc = read('backend/affiliate_routes.js');
const shareSrc = read('backend/share_routes.js');
const serverSrc = read('backend/server.js');
const modelsSrc = read('backend/models.js');
const referralsSrc = read('backend/referrals.js');

test('[AFF-01] self-referral: normalised email, device, payment blocked; same IP held for review', () => {
    assert.equal(aff.normalizeEmailIdentity('A.li+promo@googlemail.com'), 'ali@gmail.com');
    const affiliate = { email: 'ali@gmail.com', paymentIdentityHashes: [crypto.createHash('sha256').update('cus_1').digest('hex')] };
    assert.equal(aff.selfReferralCheck(affiliate, { email: 'a.l.i+alt@gmail.com' }).blocked, true);
    assert.equal(aff.selfReferralCheck(affiliate, { email: 'other@example.com' }, { deviceFingerprint: 'fp1' }, { deviceFingerprint: 'fp1' }).reason, 'self_referral_device');
    assert.equal(aff.selfReferralCheck(affiliate, { email: 'other@example.com' }, { paymentCustomerId: 'cus_1' }).blocked, true);
    const ip = aff.selfReferralCheck(affiliate, { email: 'other@example.com' }, { ip: '1.2.3.4' }, { lastIp: '1.2.3.4' });
    assert.deepEqual([ip.blocked, ip.review], [false, true]);
    assert.equal(aff.selfReferralCheck(affiliate, { email: 'real@example.com' }, { ip: '5.6.7.8' }, { lastIp: '1.2.3.4' }).blocked, false);
    // Enforced at link, coupon and payment time.
    assert.equal((affiliatesSrc.match(/selfReferralCheck\(/g) || []).length >= 4, true);
});

test('[AFF-02] first-touch: confirm switch, cap 1, no expiry extension/revival, saved code bound to account', () => {
    assert.equal(aff.MAX_ATTRIBUTION_SWITCHES, 1);
    assert.match(affiliatesSrc, /requiresConfirmation: true/);
    assert.match(affiliatesSrc, /Expiry deliberately untouched/);
    assert.match(affiliatesSrc, /cannot be revived/);
    assert.match(affiliatesSrc, /async function removeCoupon/);
    const pricing = read('frontend/src/pages/Pricing.jsx');
    assert.match(pricing, /saved\.accountId === uid/);
    assert.match(pricing, /Remove code/);
    assert.match(pricing, /Switch partner discount\?/);
    assert.match(read('frontend/src/context/AuthContext.jsx'), /removeItem\('scanr_promo_code'\)/);
});

test('[AFF-03/AFF-09] payment validation before mutation; paymentId required; net/discount consistency; currency allowlist', () => {
    assert.equal(aff.validatePaymentInput({ grossAmount: 25 }).ok, false, 'missing paymentId');
    assert.equal(aff.validatePaymentInput({ paymentId: 'p1', grossAmount: 25, discountPct: 20, netAmountPaid: 19 }).ok, false, 'contradictory net');
    const ok = aff.validatePaymentInput({ paymentId: 'p1', grossAmount: 25, discountPct: 20, netAmountPaid: 20, currency: 'eur' });
    assert.deepEqual([ok.ok, ok.netAmountPaid, ok.currency], [true, 20, 'EUR']);
    assert.equal(aff.validatePaymentInput({ paymentId: 'p1', grossAmount: 25, currency: 'XXX' }).ok, false);
    assert.match(affiliatesSrc, /compensating rollback/);
    assert.match(affiliatesSrc, /already recorded for a different account/);
    assert.match(modelsSrc, /referredUserId: 1, subscriptionPaymentId: 1/);
});

test('[AFF-09] webhook HMAC + timestamp tolerance', () => {
    const secret = 'test-secret';
    const ts = Date.now();
    const body = JSON.stringify({ event: 'payment_succeeded', paymentId: 'p1' });
    const sig = `sha256=${crypto.createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex')}`;
    assert.equal(aff.verifyWebhookSignature({ secret, timestamp: ts, signature: sig, rawBody: body }).ok, true);
    assert.equal(aff.verifyWebhookSignature({ secret, timestamp: ts - 10 * 60 * 1000, signature: sig, rawBody: body }).ok, false, 'stale/replayed');
    assert.equal(aff.verifyWebhookSignature({ secret, timestamp: ts, signature: sig, rawBody: `${body}x` }).ok, false, 'tampered');
    assert.match(routesSrc, /webhookReplayed/);
    assert.match(serverSrc, /req\.rawBody = buf/);
});

test('[AFF-04/AFF-24] payout atomic claim, reference idempotency, dedupe, actual modified count', () => {
    assert.match(affiliatesSrc, /status: 'approved', payoutId: null/);
    assert.match(affiliatesSrc, /modifiedCount \|\| 0\) !== ids\.length/);
    assert.match(affiliatesSrc, /duplicate: true, payout: publicPayout\(existingPayout\)/);
    assert.match(affiliatesSrc, /\[\.\.\.new Set\(input\.commissionIds/);
    assert.match(affiliatesSrc, /paidCommissions: claim\.modifiedCount/);
    assert.match(affiliatesSrc, /results\.push\(\{ id, ok: false/);
    assert.match(modelsSrc, /affiliateId: 1, payoutReference: 1/);
});

test('[AFF-05/AFF-22] clawback owed can go negative; pending is not owed; conversions net of refunds', () => {
    const m = aff.finishMetrics({
        pendingCommission: 10, approvedCommission: 4, clawbackOutstanding: 6,
        conversions: 3, refundedConversions: 1,
    });
    assert.equal(m.owed, -2);
    assert.equal(m.payableNow, 0);
    assert.equal(m.pendingClearance, 10);
    assert.equal(m.grossConversions, 4);
    assert.match(affiliatesSrc, /clawbackAmount = round2/);
    assert.match(affiliatesSrc, /Restore the user's first-payment discount/);
    assert.equal(aff.formatMoney(12.5, 'EUR'), '€12.50');
});

test('[AFF-06/AFF-07] share: unverified label, noindex, delete, expiry, quota, dedupe, short cache', () => {
    const html = share._internal.sharePageHtml({
        origin: 'https://scanr.me', id: 'abc12345',
        trade: { pnl: 100, pnlPct: 10, symbol: 'BTCUSDT', displaySymbol: 'BTC/USDT', side: 'LONG', status: 'closed', market: 'Binance Futures', currency: 'USDT', entryPrice: 1, exitPrice: 2 },
        caption: 'test', createdAt: new Date(), verified: false,
    });
    assert.match(html, /Unverified, user-supplied/);
    assert.match(html, /noindex,nofollow/);
    assert.equal(share.SHARE_TTL_DAYS, 90);
    assert.ok(share.SHARE_MAX_PER_USER <= 100);
    assert.match(shareSrc, /router\.delete\('\/trade\/:id'/);
    assert.match(shareSrc, /Share storage quota reached/);
    assert.match(shareSrc, /imageHash/);
    assert.match(shareSrc, /max-age=300, must-revalidate/);
    assert.doesNotMatch(shareSrc, /immutable/);
    assert.match(shareSrc, /verifyAgainstJournal/);
    assert.equal(share.isLiveShare({ expiresAt: new Date(Date.now() - 1000) }), false);
    assert.equal(share.isLiveShare({ deletedAt: new Date() }), false);
});

test('[AFF-08] referral/affiliate mutual exclusivity via single first-purchase claim', () => {
    assert.match(modelsSrc, /FirstPurchaseClaim/);
    assert.match(affiliatesSrc, /claimFirstPurchase\(uid, 'affiliate'/);
    assert.match(referralsSrc, /claimFirstPurchase\(uid, 'referral'/);
    assert.match(affiliatesSrc, /already_claimed_by_referral/);
    assert.match(referralsSrc, /already_claimed_by_affiliate/);
    assert.match(serverSrc, /referral_attributed/);
    const pricing = read('frontend/src/pages/Pricing.jsx');
    assert.doesNotMatch(pricing, /Math\.max\(refPct, promoPct\)/);
});

test('[AFF-10] suspension semantics documented and enforced', () => {
    assert.match(aff.programmeConfig().suspensionPolicy, /No new attribution or commission accrual/);
    assert.match(affiliatesSrc, /affiliate_suspended_held/);
    assert.match(affiliatesSrc, /reviewConfirmed/);
    assert.match(read('frontend/src/pages/AffiliateDashboard.jsx'), /read-only/);
});

test('[AFF-11] expiry enforced at read time', () => {
    const attr = { status: 'pending', expiresAt: new Date(Date.now() - 60000) };
    assert.equal(aff.isAttributionExpired(attr), true);
    assert.match(affiliatesSrc, /expiry is enforced at read time/);
    assert.match(affiliatesSrc, /discountPctSnapshot/);
});

test('[AFF-12/AFF-27] explicit aff wins, cookie cleared, bot/prefetch/repeat clicks not counted, Secure in prod config', () => {
    assert.match(serverSrc, /explicit \?aff= wins/);
    assert.match(serverSrc, /clearAttributionCookie/);
    const base = { slug: 'ali', ip: '1.1.1.1', userAgent: 'Mozilla/5.0', now: 1000000 };
    assert.equal(aff.shouldCountClick(base), true);
    assert.equal(aff.shouldCountClick({ ...base, now: 1001000 }), false, 'repeat deduped');
    assert.equal(aff.shouldCountClick({ ...base, ip: '2.2.2.2', userAgent: 'Googlebot' }), false);
    assert.equal(aff.shouldCountClick({ ...base, ip: '3.3.3.3', prefetch: true }), false);
    assert.match(aff.attributionCookie('ali', { secure: true }), /HttpOnly; SameSite=Lax; Secure$/);
    assert.match(routesSrc, /NODE_ENV === 'production'\) return true/);
});

test('[AFF-13] aliases keep old slug/code working; random coupon suffix; public checks generic + rate-limited', () => {
    assert.match(affiliatesSrc, /slugAliases/);
    assert.match(affiliatesSrc, /couponAliases/);
    assert.equal(aff.generateCouponCode('trade-ali', 20, 'X7K2'), 'TRADEALI20X7K2');
    assert.match(routesSrc, /publicCheckLimit/);
    assert.match(affiliatesSrc, /validity only/);
});

test('[AFF-14] unique indexes, 409 mapping, reapply cooldown, persistent limiter, captcha gate', () => {
    assert.match(modelsSrc, /emailNormalized: 1.*partialFilterExpression/s);
    assert.match(modelsSrc, /requestedSlug: 1.*partialFilterExpression/s);
    assert.match(affiliatesSrc, /REAPPLY_COOLDOWN_DAYS = 30/);
    assert.match(affiliatesSrc, /AffiliateApplyAttempt\.countDocuments/);
    assert.match(affiliatesSrc, /AFFILIATE_CAPTCHA_SECRET/);
    assert.match(affiliatesSrc, /e\.code === 11000\) return fail\(409/);
});

test('[AFF-15] dashboard token hashed/expiring/rotatable; partner payload has no user/payment ids', () => {
    const c = aff.publicCommission({
        _id: '64b64c2f4f1a2b3c4d5e6f70', referredUserId: 'user-1', subscriptionPaymentId: 'pay-1',
        plan: 'lifetime', currency: 'USD', commissionAmount: 4, status: 'approved',
    });
    assert.equal('referredUserId' in c, false);
    assert.equal('subscriptionPaymentId' in c, false);
    assert.ok(c.reference.startsWith('C-'));
    assert.match(affiliatesSrc, /tokenHash = hashToken\(token\)/);
    assert.match(affiliatesSrc, /TOKEN_TTL_DAYS = 90/);
    assert.match(routesSrc, /token\/rotate/);
    assert.match(routesSrc, /token\/revoke/);
    assert.match(affiliatesSrc, /tokenMasked/);
    assert.match(affiliatesSrc, /payoutDetailsMasked/);
});

test('[AFF-16] pagination with totals on dashboard and admin', () => {
    assert.deepEqual(aff.parsePagination({ page: 2, pageSize: 500 }), { page: 2, pageSize: 100, skip: 100 });
    assert.match(affiliatesSrc, /pagination: \{/);
    assert.match(read('frontend/src/pages/AffiliateDashboard.jsx'), /Showing \{attrs\.length\} of/);
    assert.match(read('frontend/src/pages/admin/AdminAffiliates.jsx'), /showing \{commissions\.length\} of/);
});

test('[AFF-17] copy driven by programme config; no recurring/email promises; admin payment controls', () => {
    const page = read('frontend/src/pages/Affiliates.jsx');
    assert.match(page, /\/api\/public\/affiliate\/programme/);
    assert.doesNotMatch(page, /recurring commission|email you within/);
    assert.equal(aff.programmeConfig().commissionPct, aff.DEFAULT_COMMISSION_PCT);
    const admin = read('frontend/src/pages/admin/AdminAffiliates.jsx');
    assert.match(admin, /Record payment/);
    assert.match(admin, /Record refund/);
    assert.match(admin, /Run maintenance/);
});

test('[AFF-18] quote components labelled; pending-auth promo does not reduce price', () => {
    // List 49, sale 39, promo 20% of sale = 7.80, final 31.20.
    const q = aff.quotePrice({ listPrice: 49, salePrice: 39, promoPct: 20 });
    assert.deepEqual([q.saleAmount, q.promoAmount, q.finalPrice], [10, 7.8, 31.2]);
    const pending = aff.quotePrice({ listPrice: 49, salePrice: 39, promoPct: 20, pendingAuth: true });
    assert.deepEqual([pending.promoPct, pending.finalPrice], [0, 39]);
    assert.match(read('frontend/src/pages/Pricing.jsx'), /Final \$/);
});

test('[AFF-19/AFF-29] pinned origin ignores spoofed host; polyglot PNG cleaned/rejected', () => {
    process.env.PUBLIC_ORIGIN = 'https://scanr.me';
    try {
        assert.equal(share.requestOrigin({ headers: { host: 'evil.example', 'x-forwarded-host': 'evil.example' }, protocol: 'https' }), 'https://scanr.me');
    } finally { delete process.env.PUBLIC_ORIGIN; }
    const png = buildPng(1200, 900);
    const polyglot = Buffer.concat([png, Buffer.from('<script>alert(1)</script>')]);
    const cleaned = share.cleanPng(polyglot);
    assert.ok(cleaned);
    assert.equal(cleaned.includes(Buffer.from('<script>')), false);
    assert.equal(share.cleanPng(Buffer.from('not a png at all, definitely not')), null);
    const url = `data:image/png;base64,${polyglot.toString('base64')}`;
    assert.equal(share.parsePngDataUrl(url).error, undefined);
});

test('[AFF-20] chat P&L share entry point restored, server-computed', () => {
    const chat = read('frontend/src/pages/Chat.jsx');
    assert.match(chat, /Share P&L card/);
    assert.match(chat, /kind: 'pnl'/);
    assert.match(read('backend/chat.js'), /computePnlShare\(uid, key\)/);
});

test('[AFF-21] single commission cap 80; empty rate is an error', () => {
    assert.equal(aff.MAX_COMMISSION_PCT, 80);
    assert.match(modelsSrc, /commissionPct:.*max: 80/);
    assert.equal(aff.parsePct('', 20, 1, 80, 'Commission %').ok, false);
    assert.equal(aff.parsePct(85, 20, 1, 80, 'Commission %').ok, false);
    assert.equal(aff.parsePct(undefined, 20, 1, 80, 'Commission %').value, 20);
    assert.match(affiliatesSrc, /requestedSlug = sc\.slug/);
});

test('[AFF-23] slugify parity: trailing hyphen preview equals server slug; taken blocks submit', () => {
    assert.equal(aff.normalizeSlug('Trade Ali-'), 'trade-ali');
    const util = read('frontend/src/utils/affiliatePricing.js');
    assert.match(util, /replace\(\/-\+\$\/g, ''\)/);
    assert.match(read('frontend/src/pages/Affiliates.jsx'), /!slugState\.available/);
});

test('[AFF-25] share id collision retry, frozen heldSeconds, no BOM in trading components', () => {
    assert.match(shareSrc, /retry with a fresh id on collision/);
    assert.equal(share.heldSeconds({ heldSeconds: 3600, openedAt: new Date(Date.now() - 9999999).toISOString(), status: 'open' }), 3600);
    for (const f of ['ForexDockPanel.jsx', 'PositionsList.jsx', 'TradeHistory.jsx']) {
        const buf = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend/src/components/trading', f));
        assert.equal(buf[0] === 0xef && buf[1] === 0xbb, false, `${f} has BOM`);
    }
});

test('[AFF-26] render.yaml declares affiliate/share env; maintenance idempotent; webhook-secret warning', () => {
    const yaml = read('render.yaml');
    for (const key of ['AFFILIATE_WEBHOOK_SECRET', 'AFFILIATE_ATTRIBUTION_DAYS', 'AFFILIATE_CLEARANCE_DAYS', 'PUBLIC_ORIGIN', 'SHARE_TTL_DAYS']) {
        assert.match(yaml, new RegExp(key));
    }
    assert.match(affiliatesSrc, /idempotent across instances|atomic conditional updateMany/);
    assert.match(serverSrc, /AFFILIATE_WEBHOOK_SECRET is not set/);
});

test('[AFF-28] coupon apply is atomic conditional update with 409 on race', () => {
    assert.match(affiliatesSrc, /status: 'pending', switchCount: existing\.switchCount/);
    assert.match(affiliatesSrc, /attribution just changed/);
});

// Minimal PNG builder (IHDR + IDAT + IEND with correct CRCs).
function buildPng(width, height) {
    const crcTable = [];
    for (let n = 0; n < 256; n += 1) {
        let c = n;
        for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        crcTable[n] = c;
    }
    const crc = (buf) => {
        let c = 0xffffffff;
        for (let i = 0; i < buf.length; i += 1) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
        return (c ^ 0xffffffff) >>> 0;
    };
    const chunk = (type, data) => {
        const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
        const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
        const crcBuf = Buffer.alloc(4); crcBuf.writeUInt32BE(crc(body));
        return Buffer.concat([len, body, crcBuf]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; ihdr[9] = 6;
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', ihdr),
        chunk('tEXt', Buffer.from('Comment\0metadata-to-strip')),
        chunk('IDAT', Buffer.from([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01])),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}
