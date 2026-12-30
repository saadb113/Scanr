'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const aff = require('../affiliates');

test('affiliate programme defaults: 20% commission, 20% audience discount, 30-day attribution, 14-day clearance', () => {
    assert.equal(aff.DEFAULT_COMMISSION_PCT, 20);
    assert.equal(aff.DEFAULT_DISCOUNT_PCT, 20);
    assert.equal(aff.ATTRIBUTION_DAYS, 30);
    assert.equal(aff.CLEARANCE_DAYS, 14);
    assert.deepEqual(aff.PAYOUT_METHODS, ['bank', 'jazzcash', 'easypaisa', 'paypal', 'crypto']);
});

test('slug normalisation and validation: lowercase letters, numbers and hyphens; reserved names refused', () => {
    assert.equal(aff.normalizeSlug('  Trade With Ali! '), 'trade-with-ali');
    assert.equal(aff.normalizeSlug('trade__with--ali'), 'trade-with-ali');
    assert.equal(aff.normalizeSlug('---Ali---'), 'ali');
    assert.equal(aff.validateSlug('tradewithali').slug, 'tradewithali');
    assert.equal(aff.validateSlug('Trade-With-Ali').ok, true);
    assert.equal(aff.validateSlug('al').ok, false, 'too short');
    assert.equal(aff.validateSlug('').ok, false);
    assert.equal(aff.validateSlug('admin').ok, false, 'reserved');
    assert.equal(aff.validateSlug('pricing').ok, false, 'reserved');
    assert.equal(aff.validateSlug('affiliate').ok, false, 'reserved');
    assert.equal(aff.validateSlug('-ali-').slug, 'ali');
    assert.equal(aff.SLUG_RE.test('trade-with-ali'), true);
    assert.equal(aff.referralPath('tradewithali'), '/r/tradewithali');
});

test('coupon code is generated from slug + discount percent', () => {
    assert.equal(aff.couponForSlug('tradewithali', 20), 'TRADEWITHALI20');
    assert.equal(aff.couponForSlug('trade-with-ali', 20), 'TRADEWITHALI20');
    assert.equal(aff.couponForSlug('ali', 25), 'ALI25');
    assert.equal(aff.normalizeCoupon(' tradewithali20 '), 'TRADEWITHALI20');
    assert.equal(aff.normalizeCoupon('trade-with.ali 20'), 'TRADEWITHALI20');
    assert.ok(aff.couponForSlug('a-very-long-slug-for-a-partner', 20).length <= 30);
});

test('commission is calculated on the net amount actually paid (after discount), not list price', () => {
    // $25 plan, 20% audience discount → $20 collected, 20% partner commission → $4 (not $5).
    const net = aff.computeNetAmount(25, 20);
    assert.equal(net, 20);
    assert.equal(aff.computeCommission(net, 20), 4);
    assert.notEqual(aff.computeCommission(25, 20), 4);
    // Recurring cycle with no discount: $25 collected → $5.
    assert.equal(aff.computeCommission(25, 20), 5);
    // Larger negotiated discounts scale the payout automatically.
    assert.equal(aff.computeNetAmount(25, 30), 17.5);
    assert.equal(aff.computeCommission(aff.computeNetAmount(25, 30), 20), 3.5);
    // Different per-affiliate rate.
    assert.equal(aff.computeCommission(20, 35), 7);
    // Rounding to cents.
    assert.equal(aff.computeCommission(19.99, 15), 3);
});

test('names and emails are masked for public/affiliate views', () => {
    assert.equal(aff.maskName('Ali Raza'), 'Ali R.');
    assert.equal(aff.maskName('Ali'), 'Ali');
    assert.equal(aff.maskName(''), 'Scanr partner');
    assert.equal(aff.maskEmail('Ali@Example.com'), 'a**@example.com');
    assert.equal(aff.maskEmail('saadb@example.com'), 's***@example.com');
    assert.equal(aff.maskEmail('not-an-email'), 'hidden');
});

test('social handles are cleaned, platforms validated and follower counts clamped', () => {
    const out = aff.cleanSocials([
        { platform: 'twitter', handle: ' @ali ', followerCount: '12000' },
        { platform: 'instagram', handle: '', followerCount: 50 },
        { platform: 'unknown', handle: 'ali-site', followerCount: -5 },
        { platform: 'youtube', handle: 'Ali Tube', followers: 999999999999 },
    ]);
    assert.deepEqual(out, [
        { platform: 'x', handle: '@ali', followerCount: 12000 },
        { platform: 'other', handle: 'ali-site', followerCount: 0 },
        { platform: 'youtube', handle: 'Ali Tube', followerCount: 1e9 },
    ]);
    assert.equal(aff.cleanSocials([]), null);
    assert.equal(aff.cleanSocials('nope'), null);
    const many = Array.from({ length: 20 }, (_, i) => ({ platform: 'x', handle: `h${i}` }));
    assert.equal(aff.cleanSocials(many).length, 8);
});

test('affiliate attribution cookie parsing and attributes', () => {
    assert.equal(aff.AFFILIATE_COOKIE, 'scanr_aff');
    const cookie = aff.attributionCookie('tradewithali', { secure: true });
    assert.match(cookie, /^scanr_aff=tradewithali; Path=\/; Max-Age=2592000; HttpOnly; SameSite=Lax; Secure$/);
    assert.match(aff.attributionCookie('tradewithali'), /HttpOnly; SameSite=Lax$/);
    assert.equal(aff.cookieValue('foo=1; scanr_aff=tradewithali; bar=2'), 'tradewithali');
    assert.equal(aff.cookieValue('scanr_aff=trade%20with'), 'trade with');
    assert.equal(aff.cookieValue('other=1'), '');
    assert.equal(aff.cookieValue(''), '');
});
