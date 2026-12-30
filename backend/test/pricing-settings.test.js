'use strict';

// SYS-25: pricing settings reject invalid offers (discounted >= original, non-positive
// values, markup/overlong labels) and only ever expose a valid discount + clean label.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const pricing = require('../utils/pricingSettings');

test('SYS-25: admin pricing validation accepts a real discount or no discount, and rejects invalid combinations with clear errors', () => {
    // Valid: discount below original.
    assert.deepEqual(pricing.validatePricingUpdate({ pricing_lifetime_original: '100', pricing_lifetime_discounted: '79' }, {}),
        { pricing_lifetime_original: '100', pricing_lifetime_discounted: '79' });
    // Valid: blank discount = no discount.
    assert.deepEqual(pricing.validatePricingUpdate({ pricing_lifetime_original: '100', pricing_lifetime_discounted: '' }, {}),
        { pricing_lifetime_original: '100', pricing_lifetime_discounted: '' });
    // Valid: patch of only the discount validates against the stored original.
    assert.deepEqual(pricing.validatePricingUpdate({ pricing_lifetime_discounted: '40' }, { pricing_lifetime_original: '60' }),
        { pricing_lifetime_discounted: '40' });

    // Discounted >= original → rejected (would be silently ignored before).
    assert.throws(() => pricing.validatePricingUpdate({ pricing_lifetime_original: '50', pricing_lifetime_discounted: '50' }, {}), /Discounted price must be lower than the original price \(50\)/);
    assert.throws(() => pricing.validatePricingUpdate({ pricing_lifetime_original: '50', pricing_lifetime_discounted: '80' }, {}), /Discounted price must be lower than the original price \(50\)/);
    // Patch discount against stored original still catches it.
    assert.throws(() => pricing.validatePricingUpdate({ pricing_lifetime_discounted: '70' }, { pricing_lifetime_original: '60' }), /lower than the original price \(60\)/);
    // Non-positive / non-numeric values rejected.
    assert.throws(() => pricing.validatePricingUpdate({ pricing_lifetime_original: '0' }, {}), /Original price must be a number greater than 0/);
    assert.throws(() => pricing.validatePricingUpdate({ pricing_lifetime_original: '-5' }, {}), /Original price must be a number greater than 0/);
    assert.throws(() => pricing.validatePricingUpdate({ pricing_lifetime_discounted: 'abc' }, {}), /Discounted price must be a number greater than 0/);
    assert.throws(() => pricing.validatePricingUpdate({ pricing_lifetime_discounted: '-1' }, {}), /Discounted price must be a number greater than 0/);
    // Discount with no stored original validates against the default 49: 49 is not a discount.
    assert.throws(() => pricing.validatePricingUpdate({ pricing_lifetime_discounted: '49' }, {}), /lower than the original price \(49\)/);
    assert.deepEqual(pricing.validatePricingUpdate({ pricing_lifetime_discounted: '30' }, {}), { pricing_lifetime_discounted: '30' });
});

test('SYS-25: discount label is plain text, whitespace-collapsed and capped at 60 chars', () => {
    assert.deepEqual(pricing.validatePricingUpdate({ pricing_discount_label: '  Spring   Sale  ' }, {}), { pricing_discount_label: 'Spring Sale' });
    assert.throws(() => pricing.validatePricingUpdate({ pricing_discount_label: '<script>alert(1)</script>' }, {}), /plain text without HTML/);
    assert.throws(() => pricing.validatePricingUpdate({ pricing_discount_label: 'Sale\nline' }, {}), /plain text without HTML/);
    assert.throws(() => pricing.validatePricingUpdate({ pricing_discount_label: 'x'.repeat(61) }, {}), /60 characters or fewer/);
    assert.equal(pricing.validatePricingUpdate({ pricing_discount_label: 'x'.repeat(60) }, {}).pricing_discount_label.length, 60);
});

test('SYS-25: public pricing resolution never exposes an invalid discount and sanitizes legacy labels', () => {
    // Invalid legacy discount (>= original) → no discount shown.
    const bad = pricing.resolvePricing({ pricing_lifetime_original: '50', pricing_lifetime_discounted: '60' });
    assert.equal(bad.lifetime.original, 50);
    assert.equal(bad.lifetime.discounted, null);
    assert.equal(bad.lifetime.displayPrice, 50);
    assert.equal(bad.lifetime.discountPct, null);
    // Valid discount.
    const good = pricing.resolvePricing({ pricing_lifetime_original: '100', pricing_lifetime_discounted: '75', pricing_discount_label: '  Winter <b>Deal</b>  ' });
    assert.equal(good.lifetime.discounted, 75);
    assert.equal(good.lifetime.displayPrice, 75);
    assert.equal(good.lifetime.discountPct, 25);
    assert.equal(good.discountLabel, 'Winter b Deal /b');
    assert.ok(!good.discountLabel.includes('<'));
    // Empty map → defaults.
    const def = pricing.resolvePricing({});
    assert.equal(def.lifetime.original, 49);
    assert.equal(def.lifetime.displayPrice, 49);
    assert.equal(def.discountLabel, 'Limited Time Offer');
});

test('SYS-25: admin save and public pricing routes delegate to the shared validator/resolver', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const adminStart = src.indexOf("app.post('/api/admin/settings'");
    const adminEnd = src.indexOf('// Public: fetch WhatsApp number', adminStart);
    const adminBlock = src.slice(adminStart, adminEnd);
    assert.match(adminBlock, /pricingSettings\.validatePricingUpdate\(updates, current\)/);
    assert.match(adminBlock, /return res\.status\(400\)\.json\(\{ ok: false, error: e\.message \}\)/, 'invalid pricing returns 400 with the clear message');
    const pubStart = src.indexOf("app.get('/api/settings/pricing'");
    const pubBlock = src.slice(pubStart, pubStart + 900);
    assert.match(pubBlock, /res\.json\(pricingSettings\.resolvePricing\(map\)\)/);
});
